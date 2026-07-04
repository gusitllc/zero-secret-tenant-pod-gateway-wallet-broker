- # Reference implementation — clean-room, illustrative

**This directory is a clean-room, illustrative reference.** It demonstrates the *mechanism* described in [`../DEFENSIVE-PUBLICATION.md`](../DEFENSIVE-PUBLICATION.md). It is **not** the production code, contains **no** proprietary source, **no** real credentials, and **no** production constants. Every empirically-tuned value (per-model pricing, token-estimation ratio, output-cap, rate limits) is an illustrative placeholder standing in for a value marked **[WITHHELD — trade secret]** in the disclosure.

It is written from the published description alone, depends on nothing outside the Node.js standard library (`node:crypto`), runs fully offline, and involves no real AI provider or network — `runChatCompletion` is an injected local stub.

## Run it

```bash
node example.js       # Node 18+; no install step, no dependencies
```

You should see the happy path plus the twelve-vector adversary matrix and a dual-key check: **15 passed, 0 failed**, ending with the tenant wallet floored at ≥ 0 EUR.

## Files

| File | Purpose |
|---|---|
| `token.js` | Triple-bound pod token: `deriveKey` (fail-closed when the secret is unset), `signPodToken` (mint + store-hash), `verifyPodToken` (recomputed HMAC + version kill-switch), constant-time hex compare, and the dual-key separation demonstrated in the example. |
| `store.js` | In-memory transactional store standing in for PostgreSQL: a per-account serialized critical section (models `SELECT … FOR UPDATE`), an idempotent usage insert that **gates** the debit on `(accountId, sourceEventId)`, and a fail-closed debit that never crosses zero. No "set balance" method exists. |
| `core.js` | The gateway wallet-broker: the three bindings, liveness gates, server-side model coercion, per-model fail-closed route selection, the worst-case pre-debit guard, and the same-transaction exactly-once debit. Injectable deps: `store`, `runChatCompletion`, `tokenKey`, `podTokenVersion`, `config`. |
| `example.js` | Provisions one tenant, mints a token, and drives the happy path plus the full adversary matrix (V1–V12 + dual-key), asserting each attack is structurally blocked. |
| `schema.sql` | Clean-room datastore: `accounts`, `seats` (unique `pod_token_hash`), `wallets` (`CHECK balance >= 0`), append-only `wallet_ledger` (`actor ∈ {customer,system}`), and `metered_usage` (unique `(account_id, source_event_id)` — the exactly-once key), with the atomic-debit SQL sketched in comments. |

## Design notes

- **Injectable everything.** The provider call, the store, and the token key are all injected — there is nothing to configure with a real secret and nothing that reaches a network.
- **Structure over trust.** Each adversary-matrix check passes because of a *structure* (a crypto verify, a unique index, a transaction boundary, a status gate), not because the simulated pod behaves.

## License

AGPL-3.0-or-later + commercial (Gus IT LLC, gus@gusit.de). See the repository root.