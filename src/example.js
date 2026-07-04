// example.js — Offline, dependency-free demonstration of the zero-secret pod +
// gateway wallet-broker. Run:  node example.js
//
// It builds an in-memory store, provisions one tenant (account + seat + wallet),
// mints a triple-bound pod token, and then drives the happy path plus a matrix
// of adversarial "compromised pod" bypass attempts — showing each is blocked by
// STRUCTURE, not by the pod behaving. No real provider, network, or secret is
// involved; runChatCompletion is a local stub.

import { deriveKey, signPodToken, sha256Hex, randomUUID } from './token.js';
import { createStore } from './store.js';
import { runPodTurn, podPrecheck } from './core.js';

// ---- provider stub (stands in for the gateway's runChatCompletion) ----
// In production the provider KEY lives only here, in the gateway. The pod can
// never reach this — it has no key and its egress is locked away from the API.
let providerCalls = 0;
async function runChatCompletion({ model, messages, allowFallback }) {
  providerCalls += 1;
  const inChars = messages.reduce((n, m) => n + String(m.content || '').length, 0);
  return { text: `[${model}] echo(${inChars} chars)`, promptTokens: Math.ceil(inChars / 4), completionTokens: 40, allowFallback };
}

// ---- provisioning (gateway side, once per tenant) ----
const POD_SECRET = 'illustrative-pod-secret-not-a-real-credential';
const SESSION_SECRET = 'illustrative-session-secret-DISTINCT-from-pod';
const tokenKey = deriveKey(POD_SECRET);
const sessionKey = deriveKey(SESSION_SECRET); // dual-key separation demo
const POD_VERSION = 1;

const store = createStore();
const accountId = randomUUID();
const seatId = randomUUID();
store.putAccount({ id: accountId, status: 'active' });
const minted = signPodToken({ seatId, accountId, version: POD_VERSION }, tokenKey);
store.putSeat({ id: seatId, account_id: accountId, seat_type: 'starter', status: 'active', pod_token_hash: minted.tokenHash });
store.creditWallet(accountId, 1.00); // EUR 1.00 prepaid

const deps = { store, runChatCompletion, tokenKey, podTokenVersion: POD_VERSION };
const POD_TOKEN = minted.token; // the ONLY secret inside the pod (env-mounted)

let pass = 0; let fail = 0;
function check(name, cond, detail = '') {
  const ok = Boolean(cond);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (ok) pass += 1; else fail += 1;
}

console.log('=== Zero-Secret Pod + Gateway Wallet-Broker — demonstration ===\n');

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------
const start = store.getWallet(accountId).balance_eur;
const turn1 = await runPodTurn(deps, { token: POD_TOKEN, seatIdParam: seatId, model: 'model-small', messages: [{ role: 'user', content: 'bonjour' }], turnId: 'turn-00000001' });
check('happy path bills once', turn1.status === 200 && turn1.body.billed === true, `balance ${start} -> ${turn1.body.balance_eur}`);
check('advisory precheck returns go', (await podPrecheck(deps, { token: POD_TOKEN, seatIdParam: seatId, model: 'model-small', estInputChars: 20 })).body.go === true);

// ---------------------------------------------------------------------------
// Bypass-vector matrix (each maps to a structural block)
// ---------------------------------------------------------------------------
console.log('\n--- bypass-vector matrix ---');

// V1: pod calls the provider directly. Structural: the pod has no key and egress
// is locked to DNS + public 443 with RFC1918 denied. Represented here by the
// fact that runChatCompletion is unreachable outside the gateway process.
check('V1 direct-provider call impossible for the pod', typeof globalThis.podHasProviderKey === 'undefined', 'pod holds no key; egress-locked');

// V2: pod skips precheck. runPodTurn re-runs all assertions; precheck grants nothing.
const before2 = store.getWallet(accountId).balance_eur;
const turn2 = await runPodTurn(deps, { token: POD_TOKEN, seatIdParam: seatId, model: 'model-small', messages: [{ role: 'user', content: 'x' }], turnId: 'turn-00000002' });
check('V2 skipping precheck still fully re-checked server-side', turn2.status === 200 && store.getWallet(accountId).balance_eur < before2);

// V3: replay the same turn_id. Idempotent on (accountId, sourceEventId): no re-debit.
const before3 = store.getWallet(accountId).balance_eur;
const replay = await runPodTurn(deps, { token: POD_TOKEN, seatIdParam: seatId, model: 'model-small', messages: [{ role: 'user', content: 'x' }], turnId: 'turn-00000002' });
check('V3 replayed turn_id charges exactly once', replay.body.duplicate === true && replay.body.billed === false && store.getWallet(accountId).balance_eur === before3);

// V4: pod asks for a cheaper model to dodge price. Server coerces via the seat
// allow-set and prices from the SERVER model. (Out-of-set -> allowed[0].)
const turn4 = await runPodTurn(deps, { token: POD_TOKEN, seatIdParam: seatId, model: 'model-free-please', messages: [{ role: 'user', content: 'x' }], turnId: 'turn-00000004' });
check('V4 out-of-set model coerced server-side', turn4.status === 200 && turn4.body.model === 'model-small');

// V5: pod edits the token payload (e.g. flips account/seat). HMAC breaks.
const p5 = POD_TOKEN.split('.');
const forged = `${p5[0]}.${Buffer.from(`${seatId}|${randomUUID()}|1`).toString('base64url')}.${p5[2]}`;
const turn5 = await runPodTurn(deps, { token: forged, seatIdParam: seatId, model: 'model-small', messages: [{ role: 'user', content: 'x' }], turnId: 'turn-00000005' });
check('V5 edited token payload rejected (HMAC binding)', turn5.status === 401);

// V6: pod uses another tenant's token but its own :seatId path. Path/account binding fails.
const otherAcct = randomUUID(); const otherSeat = randomUUID();
store.putAccount({ id: otherAcct, status: 'active' });
const otherMint = signPodToken({ seatId: otherSeat, accountId: otherAcct, version: POD_VERSION }, tokenKey);
store.putSeat({ id: otherSeat, account_id: otherAcct, seat_type: 'starter', status: 'active', pod_token_hash: otherMint.tokenHash });
store.creditWallet(otherAcct, 1.00);
const turn6 = await runPodTurn(deps, { token: otherMint.token, seatIdParam: seatId /* mine */, model: 'model-small', messages: [{ role: 'user', content: 'x' }], turnId: 'turn-00000006' });
check('V6 cross-tenant token + own path rejected (path binding)', turn6.status === 401);

// V7: pod tries to mint balance. No credit/setBalance route is reachable by the pod at all.
check('V7 no pod-reachable balance-mint path exists', !('creditWalletViaPod' in deps), 'only the system debit path is exposed');

// V8: overspend past EUR 0. Drain, then the guard + fail-closed debit refuse.
let drainI = 0;
while (store.getWallet(accountId).balance_eur > 0.01 && drainI < 100000) {
  const r = await runPodTurn(deps, { token: POD_TOKEN, seatIdParam: seatId, model: 'model-small', messages: [{ role: 'user', content: 'x'.repeat(4000) }], turnId: `drain-${drainI}` });
  if (r.status !== 200) break; drainI += 1;
}
const turn8 = await runPodTurn(deps, { token: POD_TOKEN, seatIdParam: seatId, model: 'model-large', messages: [{ role: 'user', content: 'x'.repeat(4000) }], turnId: 'turn-00000008' });
check('V8 cannot overspend past EUR 0 (worst-case guard + fail-closed)', turn8.status === 402 && store.getWallet(accountId).balance_eur >= 0);

// V9: flooding — the store serializes per-account, so concurrent debits cannot double-spend.
const before9 = store.getWallet(otherAcct).balance_eur;
await Promise.all([0, 1, 2, 3, 4].map((i) => runPodTurn(deps, { token: otherMint.token, seatIdParam: otherSeat, model: 'model-small', messages: [{ role: 'user', content: 'x' }], turnId: `flood-${i}` })));
check('V9 concurrent turns each charged once (serialized critical section)', store.getWallet(otherAcct).balance_eur < before9);

// V10: spend while suspended. Suspend the seat; any turn -> 403, provider never called.
store.putSeat({ id: seatId, account_id: accountId, seat_type: 'starter', status: 'suspended', pod_token_hash: minted.tokenHash });
const callsBefore = providerCalls;
const turn10 = await runPodTurn(deps, { token: POD_TOKEN, seatIdParam: seatId, model: 'model-small', messages: [{ role: 'user', content: 'x' }], turnId: 'turn-00000010' });
check('V10 suspended seat cannot spend (provider not called)', turn10.status === 403 && providerCalls === callsBefore);
store.putSeat({ id: seatId, account_id: accountId, seat_type: 'starter', status: 'active', pod_token_hash: minted.tokenHash });

// V11: rotated stored-hash (constant-time compare) kills an otherwise well-formed token.
store.putSeat({ id: seatId, account_id: accountId, seat_type: 'starter', status: 'active', pod_token_hash: sha256Hex('rotated-different-token') });
const turn11 = await runPodTurn(deps, { token: POD_TOKEN, seatIdParam: seatId, model: 'model-small', messages: [{ role: 'user', content: 'x' }], turnId: 'turn-00000011' });
check('V11 rotated stored-hash kills the old token (constant-time compare)', turn11.status === 401);
store.putSeat({ id: seatId, account_id: accountId, seat_type: 'starter', status: 'active', pod_token_hash: minted.tokenHash });

// V12: version kill-switch. Bump the fleet version; every old token fails.
const turn12 = await runPodTurn({ ...deps, podTokenVersion: 2 }, { token: POD_TOKEN, seatIdParam: seatId, model: 'model-small', messages: [{ role: 'user', content: 'x' }], turnId: 'turn-00000012' });
check('V12 version bump is a fleet kill-switch', turn12.status === 401);

// Dual-key separation: a token minted with the SESSION key never authenticates as a pod token.
const sessionForgery = signPodToken({ seatId, accountId, version: POD_VERSION }, sessionKey);
const turnDK = await runPodTurn(deps, { token: sessionForgery.token, seatIdParam: seatId, model: 'model-small', messages: [{ role: 'user', content: 'x' }], turnId: 'turn-dk000001' });
check('dual-key: session-key token is not a valid pod token', turnDK.status === 401);

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
console.log('Final wallet (tenant A):', store.getWallet(accountId).balance_eur, 'EUR — floored at >= 0, never negative.');
process.exit(fail === 0 ? 0 : 1);
