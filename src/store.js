// store.js — In-memory transactional wallet store (clean-room reference).
//
// Stands in for the real PostgreSQL rwexpres schema (accounts, seats, wallets,
// wallet_ledger, metered_usage). It models the two invariants the disclosure
// turns on:
//
//   (a) A single serialized critical section per account — the analogue of
//       SELECT ... FOR UPDATE — so a wallet read, an idempotent usage insert,
//       the balance UPDATE, and the ledger append are ONE atomic transaction.
//   (b) Exactly-once debit keyed on (accountId, sourceEventId): the usage
//       insert is attempted FIRST and GATES the debit; a duplicate turn id
//       conflicts, yields no row, and the debit is skipped.
//
// The store never exposes a "set balance" method — balance moves only through
// creditWallet (system/customer top-ups) and debitTerminalTurn (system debit).
// This mirrors the admin-immutable-ledger property of the production system.

export function createStore() {
  const accounts = new Map();   // accountId -> { id, status }
  const seats = new Map();      // seatId    -> { id, account_id, seat_type, status, pod_token_hash }
  const wallets = new Map();    // accountId -> { balance_eur }
  const ledger = [];            // append-only
  const usageByKey = new Map(); // `${accountId}|${sourceEventId}` -> usage row
  const usage = [];

  // Per-account mutex to serialize the critical section (models row locking).
  const locks = new Map();
  async function withAccountLock(accountId, fn) {
    const prev = locks.get(accountId) || Promise.resolve();
    let release;
    const next = new Promise((r) => { release = r; });
    locks.set(accountId, prev.then(() => next));
    await prev;
    try { return await fn(); }
    finally { release(); if (locks.get(accountId) === next) locks.delete(accountId); }
  }

  return {
    // ---- seeding helpers (provisioning-time; not a customer surface) ----
    putAccount(a) { accounts.set(a.id, { status: 'active', ...a }); },
    putSeat(s) { seats.set(s.id, { status: 'active', ...s }); },
    creditWallet(accountId, eur) {
      const w = wallets.get(accountId) || { balance_eur: 0 };
      w.balance_eur = Number((w.balance_eur + Number(eur)).toFixed(4));
      wallets.set(accountId, w);
      ledger.push({ account_id: accountId, kind: 'topup', amount_eur: eur, actor: 'system' });
      return { ok: true, balance_eur: w.balance_eur };
    },

    // ---- reads ----
    getAccount(accountId) { return accounts.get(accountId) || null; },
    getSeat(seatId) { return seats.get(seatId) || null; },
    getWallet(accountId) { return wallets.get(accountId) || null; },
    ledgerRows() { return ledger.slice(); },
    usageRows() { return usage.slice(); },

    // ---- the money path: atomic, idempotent, fail-closed at EUR 0 ----
    // Mirrors production debitTerminalTurn. The usage insert (idempotent on the
    // REQUEST-supplied sourceEventId) happens FIRST and gates the debit; a retry
    // with the same turn id finds the row already present, debits nothing, and
    // reports duplicate. If the balance cannot cover the (already-computed) charge
    // the whole transaction rolls back — no half-charge, no usage row.
    async debitTerminalTurn({ accountId, seatId, model, tokensIn, tokensOut, billedEur, sourceEventId }) {
      if (!accountId || !seatId || !sourceEventId) return { ok: false, error: 'bad_request' };
      const billed = Number(billedEur);
      if (!(billed > 0)) return { ok: false, error: 'amount_invalid' };
      return withAccountLock(accountId, () => {
        const w = wallets.get(accountId);
        if (!w) return { ok: false, error: 'no_wallet' };
        const key = `${accountId}|${sourceEventId}`;
        if (usageByKey.has(key)) {
          // Idempotent no-op: this turn was already charged on a prior attempt.
          return { ok: true, duplicate: true, billed: false, balance_eur: w.balance_eur };
        }
        if (w.balance_eur < billed) {
          // Fail-closed: refuse before the balance can cross zero. Nothing written.
          return { ok: false, error: 'insufficient_funds', balance_eur: w.balance_eur };
        }
        // Commit: usage row + balance update + ledger append, all together.
        const after = Number((w.balance_eur - billed).toFixed(4));
        const row = { account_id: accountId, seat_id: seatId, model, tokens_in: tokensIn,
          tokens_out: tokensOut, billed_eur: billed, source_event_id: sourceEventId };
        usageByKey.set(key, row); usage.push(row);
        w.balance_eur = after;
        ledger.push({ account_id: accountId, kind: 'debit', amount_eur: -billed,
          balance_after_eur: after, actor: 'system', surface: 'terminal' });
        return { ok: true, duplicate: false, billed: true, balance_eur: after };
      });
    },
  };
}
