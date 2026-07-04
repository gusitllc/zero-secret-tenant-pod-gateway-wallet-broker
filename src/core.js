// core.js — Gateway wallet-broker (clean-room reference).
//
// The trust boundary. The pod is UNTRUSTED and holds no provider key, no DB
// credential, and no wallet access; its only credential is the triple-bound pod
// token. Every metered turn originates as a pod request but the provider call
// and the wallet debit execute HERE, server-side. The broker:
//
//   1. verifies the pod token against THREE independent bindings,
//   2. asserts the account is active and the seat is live,
//   3. COERCES the model into the seat's allow-set (server chooses, never trusts
//      the pod's requested model),
//   4. maps the SERVER-chosen model to a per-model fail-closed route (a paid tier
//      never silently degrades to a cheaper provider/model),
//   5. applies a worst-case pre-debit balance guard,
//   6. calls the provider via an injected broker, then
//   7. debits EXACTLY ONCE in the same transaction as the usage row.
//
// runChatCompletion, the store, and the token key are all INJECTED — there is no
// real provider, credential, or network here. Empirically-tuned constants
// (EUR/1k rates, max output, char->token ratio, markup) are illustrative
// placeholders; the production values are withheld.

import { verifyPodToken, timingSafeEqualHex, randomUUID } from './token.js';

// --- Illustrative config. Real values are [WITHHELD — trade secret]. ---
export const ILLUSTRATIVE_CONFIG = Object.freeze({
  // Per-model EUR/1k tokens (placeholder numbers — NOT production pricing).
  eurPer1kByModel: { 'model-small': 0.004, 'model-large': 0.012 },
  // Server-side route table: model -> fail-closed route. allowFallback:false
  // guarantees a paid model is served or the call fails — never a silent degrade.
  routeByModel: {
    'model-small': { routeKey: 'route-small', provider: 'anthropic', model: 'model-small', allowFallback: false },
    'model-large': { routeKey: 'route-large', provider: 'anthropic', model: 'model-large', allowFallback: false },
  },
  maxOutTokens: 1024,        // worst-case output assumption for the guard
  charsPerToken: 4,          // rough input estimate (placeholder ratio)
  minBilledEur: 0.0001,      // a metered call is never free
});

// Models each seat type may run. Server-authoritative; the pod's choice is only
// a suggestion. (Production sets are config-driven; these are illustrative.)
const MODELS_BY_SEAT_TYPE = {
  starter: ['model-small', 'model-large'],
  pro: ['model-small', 'model-large'],
};
export function allowedTerminalModels(seatType) {
  return MODELS_BY_SEAT_TYPE[seatType] || ['model-small'];
}

/** Server picks the model: the requested model is honored ONLY if it is in the
 *  seat's allow-set; otherwise it is coerced to the safe default allowed[0]. The
 *  price and route are then derived from THIS server-chosen model, so a pod that
 *  asks for a cheap model to dodge the large-model price gets the large model's
 *  price if that is what its seat is entitled to (and vice-versa). */
export function coerceModel(requested, seatType) {
  const allowed = allowedTerminalModels(seatType);
  return allowed.includes(requested) ? requested : allowed[0];
}

function estTokens(chars, cfg) { return Math.ceil(Math.max(0, chars) / cfg.charsPerToken); }
function worstCaseEur(inputChars, model, cfg) {
  const per1k = cfg.eurPer1kByModel[model] || 0;
  return ((estTokens(inputChars, cfg) + cfg.maxOutTokens) / 1000) * per1k;
}

function sumChars(messages) {
  if (!Array.isArray(messages)) return 0;
  return messages.reduce((n, m) => n + String((m && m.content) || '').length, 0);
}

/**
 * runPodTurn — the single server-authoritative metered entry point.
 *
 * @param deps.store          injected transactional store (store.js)
 * @param deps.runChatCompletion injected provider broker: async ({routeKey, model, messages, maxTokens}) -> { text, promptTokens, completionTokens }
 * @param deps.tokenKey       derived pod-token key (deriveKey(secret))
 * @param deps.podTokenVersion the current fleet version (kill switch)
 * @param deps.config         config (defaults to ILLUSTRATIVE_CONFIG)
 * @param req  { token, seatIdParam, model, messages, turnId }
 * @returns    { status, body }
 */
export async function runPodTurn(deps, req) {
  const cfg = deps.config || ILLUSTRATIVE_CONFIG;
  const { store, runChatCompletion, tokenKey, podTokenVersion } = deps;
  const { token, seatIdParam, model: requestedModel, messages, turnId } = req || {};

  // --- Binding #1: recomputed HMAC + version (stateless). ---
  const v = verifyPodToken(token, tokenKey, podTokenVersion);
  if (!v) return { status: 401, body: { ok: false, error: 'unauthorized' } };

  // --- Binding #2: path/account equality. The :seatId path param and the seat's
  // account_id must equal the token's own claims — a token cannot address any
  // seat or account other than the exact pair it was minted for. ---
  if (String(seatIdParam) !== String(v.seatId)) {
    return { status: 401, body: { ok: false, error: 'seat_mismatch' } };
  }
  const seat = store.getSeat(v.seatId);
  if (!seat || String(seat.account_id) !== String(v.accountId)) {
    return { status: 401, body: { ok: false, error: 'seat_account_mismatch' } };
  }

  // --- Binding #3: stored hash. The sha256 of the presented token must match the
  // hash persisted on the seat row, compared in constant time. Rotating the
  // seat's hash (or bumping the fleet version) instantly kills an old token even
  // if it is otherwise well-formed. ---
  if (!timingSafeEqualHex(seat.pod_token_hash || '', v.tokenHash)) {
    return { status: 401, body: { ok: false, error: 'token_revoked' } };
  }

  // --- Liveness gates: seat + account must both be live. ---
  if (['deleted', 'suspended'].includes(seat.status)) {
    return { status: 403, body: { ok: false, error: 'seat_not_active' } };
  }
  const account = store.getAccount(v.accountId);
  if (!account || account.status !== 'active') {
    return { status: 403, body: { ok: false, error: 'account_not_active' } };
  }

  // --- Server-coerced model + fail-closed route (never trust the pod). ---
  const model = coerceModel(requestedModel, seat.seat_type);
  const route = cfg.routeByModel[model];
  if (!route) return { status: 500, body: { ok: false, error: 'no_route_for_model' } };

  // --- Worst-case pre-debit guard against the LIVE balance. ---
  const wallet = store.getWallet(v.accountId);
  if (!wallet) return { status: 402, body: { ok: false, error: 'no_wallet' } };
  const inputChars = sumChars(messages);
  const worstEur = worstCaseEur(inputChars, model, cfg);
  if (wallet.balance_eur < worstEur) {
    return { status: 402, body: { ok: false, error: 'insufficient_funds', balance_eur: wallet.balance_eur } };
  }

  // --- Provider call via the injected broker (key never leaves the gateway). ---
  let r;
  try {
    r = await runChatCompletion({ routeKey: route.routeKey, model, messages, maxTokens: cfg.maxOutTokens, allowFallback: route.allowFallback });
  } catch (e) {
    return { status: 502, body: { ok: false, error: 'provider_error', detail: String(e && e.message || e) } };
  }

  // --- Bill exactly once, same transaction as the usage row, fail-closed. ---
  const tin = Math.max(0, Number(r.promptTokens) || estTokens(inputChars, cfg));
  const tout = Math.max(0, Number(r.completionTokens) || estTokens(String(r.text || '').length, cfg));
  const per1k = cfg.eurPer1kByModel[model] || 0;
  const billedEur = Math.max(cfg.minBilledEur, ((tin + tout) / 1000) * per1k);
  const sourceEventId = (typeof turnId === 'string' && turnId.length >= 8 && turnId.length <= 80)
    ? turnId : randomUUID();

  const d = await store.debitTerminalTurn({
    accountId: v.accountId, seatId: seat.id, model, tokensIn: tin, tokensOut: tout,
    billedEur, sourceEventId,
  });
  if (!d.ok) {
    if (d.error === 'insufficient_funds') {
      return { status: 402, body: { ok: false, error: 'insufficient_funds', balance_eur: d.balance_eur } };
    }
    return { status: 500, body: { ok: false, error: d.error } };
  }
  return {
    status: 200,
    body: {
      ok: true, reply: r.text, model, tokens_in: tin, tokens_out: tout,
      cost_eur: billedEur, balance_eur: d.balance_eur,
      billed: Boolean(d.billed), duplicate: Boolean(d.duplicate),
    },
  };
}

/** podPrecheck — advisory go/no-go. Grants NOTHING; runPodTurn re-runs every
 *  assertion at debit time. Exists only so a pod can show the user a balance
 *  warning before spending. */
export async function podPrecheck(deps, req) {
  const cfg = deps.config || ILLUSTRATIVE_CONFIG;
  const { store, tokenKey, podTokenVersion } = deps;
  const { token, seatIdParam, model: requestedModel, estInputChars = 0 } = req || {};
  const v = verifyPodToken(token, tokenKey, podTokenVersion);
  if (!v || String(seatIdParam) !== String(v.seatId)) return { status: 401, body: { ok: false, error: 'unauthorized' } };
  const seat = store.getSeat(v.seatId);
  if (!seat || String(seat.account_id) !== String(v.accountId)) return { status: 401, body: { ok: false, error: 'unauthorized' } };
  if (!timingSafeEqualHex(seat.pod_token_hash || '', v.tokenHash)) return { status: 401, body: { ok: false, error: 'token_revoked' } };
  const account = store.getAccount(v.accountId);
  if (['deleted', 'suspended'].includes(seat.status) || !account || account.status !== 'active') {
    return { status: 403, body: { ok: false, error: 'not_active' } };
  }
  const model = coerceModel(requestedModel, seat.seat_type);
  const wallet = store.getWallet(v.accountId);
  const worstEur = worstCaseEur(estInputChars, model, cfg);
  const go = Boolean(wallet && wallet.balance_eur >= worstEur);
  return { status: 200, body: { ok: true, go, model, balance_eur: wallet ? wallet.balance_eur : 0, worst_case_eur: worstEur } };
}
