-- schema.sql — clean-room illustrative schema for the zero-secret pod +
-- gateway wallet-broker. Names/structure are illustrative, not the production
-- migration. The load-bearing properties are annotated inline.
--
-- Trust model: the per-tenant POD can reach NONE of these tables. They live in a
-- private database the gateway alone can read/write. The pod's only credential
-- is a triple-bound bearer token whose sha256 hash is stored on the seat row.

CREATE SCHEMA IF NOT EXISTS wallet;

-- One tenant. status gates every metered call (must be 'active').
CREATE TABLE IF NOT EXISTS wallet.accounts (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  status      TEXT NOT NULL DEFAULT 'pending',   -- pending|active|suspended|parked|purged
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One seat = one pod. pod_token_hash is the STORED sha256 of the issued token
-- (never the raw token). The UNIQUE partial index makes the hash a lookup key
-- and forbids two seats sharing a token. Binding #3 compares this to the hash of
-- the presented token in constant time.
CREATE TABLE IF NOT EXISTS wallet.seats (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL REFERENCES wallet.accounts(id) ON DELETE CASCADE,
  seat_type          TEXT NOT NULL,                 -- drives allowedTerminalModels()
  status             TEXT NOT NULL DEFAULT 'pending',-- pending|active|suspended|deleted
  pod_token_hash     TEXT,                           -- sha256hex(issued token)
  pod_token_version  INTEGER NOT NULL DEFAULT 1,     -- per-seat view of the fleet version
  namespace          TEXT,
  deployment_name    TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_seats_pod_token
  ON wallet.seats(pod_token_hash) WHERE pod_token_hash IS NOT NULL;

-- The wallet. balance_eur is ADMIN-IMMUTABLE: no statement anywhere sets it to
-- an arbitrary value; it only moves through the credit/debit code paths. The
-- CHECK forbids a negative balance at the storage layer — the fail-closed floor.
CREATE TABLE IF NOT EXISTS wallet.wallets (
  account_id   UUID PRIMARY KEY REFERENCES wallet.accounts(id) ON DELETE CASCADE,
  balance_eur  NUMERIC(12,4) NOT NULL DEFAULT 0 CHECK (balance_eur >= 0),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Append-only ledger. actor ∈ {customer, system} — NEVER 'admin'. A trigger (not
-- shown) rejects UPDATE/DELETE, making it tamper-evident.
CREATE TABLE IF NOT EXISTS wallet.wallet_ledger (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL REFERENCES wallet.accounts(id) ON DELETE CASCADE,
  kind               TEXT NOT NULL CHECK (kind IN ('topup','auto_recharge','debit')),
  amount_eur         NUMERIC(12,4) NOT NULL,
  balance_after_eur  NUMERIC(12,4) NOT NULL CHECK (balance_after_eur >= 0),
  ref                TEXT,
  actor              TEXT NOT NULL CHECK (actor IN ('customer','system')),
  surface            TEXT CHECK (surface IS NULL OR surface IN ('terminal','voice')),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Per-turn usage. The UNIQUE partial index on (account_id, source_event_id) is
-- the EXACTLY-ONCE key: the broker inserts here FIRST inside the debit
-- transaction; a replayed turn id conflicts, yields no row, and the debit is
-- skipped. source_event_id is the pod-supplied turn_id.
CREATE TABLE IF NOT EXISTS wallet.metered_usage (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES wallet.accounts(id) ON DELETE CASCADE,
  seat_id         UUID NOT NULL REFERENCES wallet.seats(id) ON DELETE CASCADE,
  surface         TEXT NOT NULL CHECK (surface IN ('terminal','voice')),
  model           TEXT NOT NULL,     -- the SERVER-chosen model (never the pod's claim)
  tokens_in       BIGINT NOT NULL DEFAULT 0,
  tokens_out      BIGINT NOT NULL DEFAULT 0,
  billed_eur      NUMERIC(12,4) NOT NULL DEFAULT 0,
  ledger_id       UUID REFERENCES wallet.wallet_ledger(id) ON DELETE SET NULL,
  source_event_id TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_usage_source_event
  ON wallet.metered_usage(account_id, source_event_id)
  WHERE source_event_id IS NOT NULL;

-- The atomic debit (pseudocode of the same-transaction, exactly-once path):
--
--   BEGIN;
--     SELECT balance_eur FROM wallet.wallets WHERE account_id = $1 FOR UPDATE;
--     INSERT INTO wallet.metered_usage (... , source_event_id)
--       VALUES (...) ON CONFLICT (account_id, source_event_id) DO NOTHING
--       RETURNING id;                       -- no row => duplicate turn => skip debit
--     -- if balance < billed_eur: ROLLBACK (fail-closed; no half-charge)
--     UPDATE wallet.wallets SET balance_eur = balance_eur - $billed WHERE account_id = $1;
--     INSERT INTO wallet.wallet_ledger (kind, actor, ...) VALUES ('debit','system',...);
--   COMMIT;
