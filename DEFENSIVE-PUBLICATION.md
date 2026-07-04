# Zero-Secret Tenant Pod with Gateway Wallet-Broker

### Trust-boundary inversion for metered AI compute: a triple-bound pod token, server-coerced model/route selection, and same-transaction exactly-once wallet debit

| | |
|---|---|
| **Document type** | Technical Defensive Publication (public prior art) |
| **Title** | Zero-Secret Tenant Pod with Gateway Wallet-Broker |
| **Author** | Gustavo Assuncao, PhD |
| **Publisher** | Gus IT LLC (Florida, USA) |
| **Publication date** | 2026-07-03 |
| **Version** | 1.0 |
| **Classification** | Public |
| **License** | AGPL-3.0-or-later + commercial (Gus IT LLC) |
| **Deposit channel** | Public Git repository; timestamped release; mirrored to a defensive-publication registry |
| **Field** | Multi-tenant AI SaaS substrate — per-tenant metered LLM compute (RW Exprès per-pod) |

## Abstract

We disclose a mechanism, and an enabling reference implementation, for safely metering third-party AI (LLM) compute in a multi-tenant SaaS substrate in which each paying tenant runs its own isolated compute pod. The design inverts the conventional trust boundary: rather than giving the tenant pod a provider API key and trusting it to report usage honestly, the pod is stripped of every high-value secret — no provider key, no database credential, no wallet-mutation capability — and its network egress is locked so the provider endpoint and the billing database are structurally unreachable. The pod's only credential is an HMAC bearer token bound to exactly one seat. A trusted gateway broker holds the sole provider key and the sole wallet access; it verifies the pod token against three independent bindings, coerces the requested model into a per-seat allow-set, maps the server-chosen model to a fail-closed route, applies a worst-case pre-debit guard, and debits the tenant wallet exactly once — keyed on the account and a pod-supplied turn identifier — inside the same serialized transaction that records the usage row, failing closed at a hard zero balance floor. The net security property is a bounded blast radius: a fully compromised tenant pod can, at worst, spend its own prepaid balance down to zero. This document is published to establish dated, enabling public prior art.

---

## 1. Executive Summary

### 1.1 Thesis

Metering third-party AI compute per tenant is a money-handling problem wearing an inference costume. The industry default — issue each tenant (or each tenant workload) a scoped provider key, or a virtual key in front of the provider, and reconcile usage after the fact — leaves the spend authority *inside* the tenant's blast radius. If the tenant workload is compromised, or simply adversarial, the attacker holds a credential that can call the metered provider. Rate limits and virtual-key budgets narrow the damage but do not change its nature: spend originates on the untrusted side of the boundary and is *reported* to the trusted side.

The mechanism disclosed here performs a **trust-boundary inversion**. Spend cannot originate in the pod at all, because:

1. **The pod holds no provider key.** The only process that can call the provider is the gateway. The pod's network egress is locked so it cannot reach the provider endpoint even if it somehow obtained a key.
2. **The pod holds no wallet access and no database credential.** There is no code path — reachable by the pod or by any operator — that sets a balance to an arbitrary value. Balance moves only through a debit that is *coupled* to a usage record in one transaction.
3. **The pod's single credential is an identity claim, not a capability.** A triple-bound HMAC token proves "I am seat *S* of account *A*, at fleet version *V*" and nothing else. It authorizes the gateway to spend *that account's own prepaid balance*, and only to a hard zero floor.

The consequence is a security property that is *structural* rather than *behavioural*: it does not depend on the pod behaving. A fully compromised pod can, at absolute worst, cause the gateway to spend the compromised tenant's own prepaid balance to zero — no cross-tenant spend, no provider-key theft, no negative balance, no unmetered call.

### 1.2 Contributions

- **C1 — Zero-secret pod.** A per-tenant pod that runs the tenant's interactive AI workload while holding none of: provider key, datastore credential, wallet-mutation capability, orchestrator token.
- **C2 — Egress-lock as an isolation primitive for billing integrity.** A NetworkPolicy that default-denies ingress and restricts egress to name resolution and public TLS while denying all private address ranges, making the provider endpoint *and* the billing datastore unreachable from the pod — so the pod cannot bypass metering by calling the provider directly, and cannot reach another tenant's namespace or internal services.
- **C3 — Triple-bound pod token with version kill-switch and dual-key separation.** A bearer token verified constant-time against a recomputed MAC, a stored token-hash, and path/account equality; a fleet version bump invalidates every issued token at once; the pod-token key is cryptographically distinct from the customer-session key.
- **C4 — Server-coerced model and fail-closed route selection.** The gateway, not the pod, selects the model from a per-seat allow-set and maps the *server-chosen* model to a per-model fail-closed provider route, so a paid tier is served or fails — never silently degraded to a cheaper model or provider — and pricing is always derived from the server model.
- **C5 — Same-transaction exactly-once debit with a zero floor.** A worst-case pre-debit guard plus an idempotent usage insert that *gates* the debit, both inside one serialized transaction, so a turn is charged exactly once across retries and the balance can never cross zero.
- **C6 — A twelve-entry bypass-vector matrix, each mapped to a structural block.** An enumerated adversary model in which every "compromised pod" attack is answered by structure, not by trust.

### 1.3 What is claimed vs. reused

The append-only, tamper-evident wallet ledger is treated here as a **reused primitive**, not a claimed sub-mechanism — it is prior art in its own right and is consumed as a building block. The novelty asserted is the *composition*: the inversion (C1–C2) combined with the identity-only credential (C3), the server-authoritative model/route selection (C4), and the coupling of spend to a same-transaction usage row with a zero floor (C5). Sub-mechanisms C3, C4, and C5 are individually claimable.

---

## 2. Problem and the inadequacy of prior art

### 2.1 The setting

A SaaS vendor offers each customer a private, isolated AI workspace: a small interactive pod (a browser-served terminal / IDE with an AI chat surface) that runs the customer's session and stores the customer's private content on a per-tenant volume. The workspace's value proposition is *demonstrable tenant isolation*. The AI capability is metered: each turn consumes provider tokens that cost the vendor real money, and the customer pre-pays into a wallet, from which the vendor debits per turn with a margin.

Two hard requirements collide:

- **R-ISO** — a fully compromised pod must not be able to read the billing database, reach another tenant, or steal a provider key.
- **R-BILL** — every metered turn must be charged exactly once, must never drive a balance negative, and must be immune to a pod that lies about which model it used, replays a turn, or skips a pre-check.

### 2.2 Why the common patterns are inadequate

**Pattern A — provider key in the tenant workload.** Simplest, and squarely fails R-ISO and R-BILL: the tenant holds a spend credential; compromise = provider-key theft and unbounded spend (bounded only by whatever provider-side cap exists, which is shared or coarse).

**Pattern B — per-tenant virtual key in a proxy.** A gateway issues each tenant a virtual key with a budget; the tenant calls the gateway; the gateway calls the provider. This is a real improvement and is the closest prior art. But the virtual key is still a *spend credential held by the untrusted side*: possession lets the tenant spend up to its budget through the proxy, and the proxy's budget accounting is typically a post-hoc counter, not a debit coupled atomically to a shared wallet transaction. Model/route selection is usually trusted from the caller (the caller names the model). Isolation of the tenant *workload's network* from the provider is out of scope of the proxy.

**Pattern C — sandbox isolation (gVisor/Firecracker/NetworkPolicy).** Strong workload isolation, but orthogonal to billing integrity: a sandbox says nothing about how spend is authorized or metered.

The disclosed mechanism is the *composition* that makes all three requirements hold at once: it takes the network isolation of Pattern C, removes the spend credential entirely (unlike A and B), replaces it with an identity-only token, and moves model selection, route selection, the guard, and the debit to the trusted side where the debit is *structurally coupled* to a usage row. The delta over the nearest art (Pattern B) is examined in §6 and in `docs/PRIOR-ART.md`.

---

## 3. The mechanism in detail

### 3.1 Trust topology

```mermaid
flowchart LR
  subgraph UNTRUST["tenant namespace — UNTRUSTED"]
    POD["per-tenant pod\nchat/terminal UI + private volume\nholds ONLY the pod token\nNO provider key · NO DB creds · NO wallet access"]
  end
  subgraph EDGE["ingress"]
    TUN["tunnel\n(each slug -> its own Service)"]
  end
  subgraph TRUST["gateway — TRUSTED broker"]
    BR["wallet-broker\nverify token · coerce model · pick route\nworst-case guard · exactly-once debit"]
    KEY["provider key\n(sole copy)"]
  end
  subgraph DATA["private datastore — UNREACHABLE from pod"]
    DB[("wallets · ledger\nseats · metered_usage")]
  end
  PROV["AI provider\n(public 443)"]
  POD -- "pod token over 443" --> TUN --> BR
  BR --> KEY --> PROV
  BR --> DB
  POD -. "egress-locked: cannot reach" .-> PROV
  POD -. "egress-locked: cannot reach" .-> DB
```

The pod reaches exactly one thing: the gateway, over the tunnel, presenting its pod token. Everything of value — the provider key, the wallet, the ledger, the seat table — lives on the trusted side. The dotted edges are the two structural impossibilities the NetworkPolicy enforces.

### 3.2 The zero-secret pod and the egress lock

At provisioning, the gateway creates a tenant *namespace* (never a new cluster) and applies:

- a **default-deny ingress** NetworkPolicy (`podSelector: {}`, `policyTypes: [Ingress]`, no ingress rules) — nothing may connect *to* the pod except through the tunnel-fronted Service;
- an **egress-lock** NetworkPolicy allowing only (i) DNS on UDP/TCP 53 and (ii) TCP 443 to `0.0.0.0/0` **except** `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, and `169.254.0.0/16`.

The exception list is the load-bearing detail. By denying all RFC1918 ranges and the link-local range (which covers cloud instance-metadata endpoints), the pod cannot reach: other tenant namespaces, internal cluster services, the billing database, or the metadata service — while still reaching the *public* provider API on 443 if it ever obtained a key (which it does not) and, more importantly, reaching the gateway's own public-facing route. Lateral movement and metering-bypass-by-direct-call are both cut at the network layer.

The pod additionally runs with `automountServiceAccountToken: false`, no RBAC, non-root, read-only root filesystem, and all capabilities dropped. It holds a per-tenant ReadWriteOnce volume mounted only in that pod. The one secret it carries is the pod token, mounted as an environment value from a Secret — never written into page JavaScript or browser storage.

### 3.3 The triple-bound pod token

The token is an opaque bearer string:

```
rwxp.<base64url( seatId | accountId | version )>.<hmacHex>
```

- **Key derivation.** The MAC key is `sha256(POD_TOKEN_SECRET)`, where `POD_TOKEN_SECRET` is **distinct** from the customer-session master key. This *dual-key separation* means a leaked pod token can never forge a customer session, and the two credentials rotate independently. If the secret is unset, key derivation returns null and **every** verify fails closed — no secret, no pod may authenticate.
- **Issuance (once, at provisioning, gateway-side).** Mint the token; store `pod_token_hash = sha256hex(token)` on the seat row; mount the *raw* token into the pod Secret. The raw token is **never persisted** in the database — only its hash is.

Verification proceeds against **three independent bindings**; all must pass before a single cent is spent:

```mermaid
flowchart TD
  T["presented pod token"] --> P{"shape: rwxp . payload . sig ?"}
  P -- no --> X1["401"]
  P -- yes --> B1{"Binding #1\nHMAC(payload) == sig ?\n(constant-time)"}
  B1 -- no --> X1
  B1 -- yes --> V{"version == fleet version ?\n(kill-switch)"}
  V -- no --> X1
  V -- yes --> B2{"Binding #2\n:seatId path == token seat\nAND seat.account_id == token account ?"}
  B2 -- no --> X1
  B2 -- yes --> B3{"Binding #3\nsha256(token) == seat.pod_token_hash ?\n(constant-time)"}
  B3 -- no --> X2["401 (revoked/rotated)"]
  B3 -- yes --> OK["identity established:\nseat S of account A"]
```

- **Binding #1 — recomputed MAC.** Recompute `HMAC(key, payload)` and compare constant-time to the presented signature. Any edit to `seatId`, `accountId`, or `version` breaks it. Folded into this step is the **version kill-switch**: the token's version segment must equal the current fleet version; incrementing the fleet version invalidates every issued token at once.
- **Binding #2 — path/account equality.** The request-path `:seatId` must equal the token's seat claim, *and* the loaded seat's `account_id` must equal the token's account claim. A token therefore cannot address any seat or account other than the exact pair it was minted for — even by guessing UUIDs.
- **Binding #3 — stored-hash equality.** `sha256(presented token)` must match the `pod_token_hash` stored on the seat row, compared constant-time. Rotating that hash (per seat) revokes a single pod; this is independent of the fleet-wide version bump.

The token carries **no capability and no balance**. It is an identity claim that the gateway *interprets* into an authorization to spend one specific account's own prepaid balance.

### 3.4 Server-coerced model and fail-closed route

The pod may *request* a model, but the gateway *chooses* it:

```
model  = coerceModel(requested, seat.seat_type)
       = allowedTerminalModels(seat.seat_type).includes(requested)
           ? requested
           : allowedTerminalModels(seat.seat_type)[0]
```

`allowedTerminalModels(seat_type)` is the server-authoritative allow-set. An out-of-set request (including an attempt to name a "free" or cheaper model the seat is not entitled to) is coerced to the safe default. Crucially, **price and route are derived from the server-chosen model**, never from the pod's claim — so a pod cannot pay the cheap price for an expensive model, nor force a cheaper model than its tier if the tier guarantees the expensive one.

The server-chosen model is then mapped to a **per-model fail-closed route**:

```mermaid
flowchart LR
  M["server-chosen model"] --> R{"route table"}
  R --> RS["route: small-model\nprovider fixed\nallowFallback = FALSE"]
  R --> RL["route: large-model\nprovider fixed\nallowFallback = FALSE"]
  RS --> C["provider call\nserved-or-fail"]
  RL --> C
  C -. "no silent degrade to a\ncheaper model/provider" .- C
```

`allowFallback = false` is the guarantee that a customer paying for a premium model gets that model or an explicit failure — never a silent degrade to a cheaper model or a different provider. This matters for billing integrity as much as for quality: the price the customer is charged always corresponds to the model actually served.

### 3.5 The worst-case pre-debit guard and the same-transaction exactly-once debit

Before the provider is called, a **worst-case guard** estimates the maximum possible cost of the turn and refuses if the live balance cannot cover it:

```
worstEur = ( estTokens(inputChars) + MAX_OUT ) / 1000 * eurPer1k(model)
if balance < worstEur -> 402 insufficient_funds   (provider never called)
```

`estTokens(·)`, `MAX_OUT`, and `eurPer1k(·)` are empirically tuned; their values are **[WITHHELD — trade secret]** here. The guard is a *pre-flight* check; it does not itself move money.

After the provider returns, the actual debit executes. This is the crux of R-BILL. The debit and the usage record happen in **one serialized transaction**, and the usage insert is attempted **first** and **gates** the debit:

```mermaid
sequenceDiagram
  participant G as gateway broker
  participant DB as wallet DB (one tx)
  G->>DB: BEGIN
  G->>DB: SELECT balance FOR UPDATE (account)
  G->>DB: INSERT usage (account, turn_id) ON CONFLICT DO NOTHING RETURNING id
  alt no row returned (duplicate turn_id)
    DB-->>G: duplicate -> skip debit
    G->>DB: COMMIT (nothing charged)
  else row inserted
    alt balance < billed
      G->>DB: ROLLBACK (fail-closed; usage row rolled back too)
      DB-->>G: 402 insufficient_funds
    else balance >= billed
      G->>DB: UPDATE balance = balance - billed
      G->>DB: INSERT ledger (kind=debit, actor=system)
      G->>DB: COMMIT
      DB-->>G: charged exactly once
    end
  end
```

Three properties fall out of this shape:

- **Exactly-once.** The usage table has a unique constraint on `(account_id, source_event_id)` where `source_event_id` is the pod-supplied `turn_id`. A replayed turn conflicts, returns no row, and the debit is skipped — the second attempt reports `duplicate: true, billed: false` and the balance is unchanged. There is no window in which a retry can double-charge, because the *gate* is the insert, not a post-hoc check.
- **Fail-closed at zero.** If the balance cannot cover the (already-computed) charge, the transaction rolls back — including the usage row — so there is never a half-charge and the balance can never cross zero. The storage layer additionally enforces `balance_eur >= 0` as a CHECK constraint: the zero floor is defended twice.
- **Spend requires a usage row.** Because the balance UPDATE and the ledger append are in the same transaction as the usage insert, *there is no way to spend without recording exactly what was spent on*. Money and metering are inseparable.

### 3.6 Advisory precheck

The pod may call a precheck endpoint for a go/no-go before spending, so it can warn the user about a low balance. The precheck **grants nothing**: `runPodTurn` re-runs every assertion (all three bindings, both liveness gates, the model coercion, and the guard) at debit time against the live balance. A captured "go" is worthless.

---

## 4. Data model

The private datastore (unreachable from the pod) holds four load-bearing tables. A clean-room schema is provided as `src/schema.sql`; the essentials:

- **accounts** — one tenant; `status` gates every metered call (must be `active`).
- **seats** — one seat per pod; `seat_type` drives the model allow-set; `pod_token_hash` is the stored `sha256` of the issued token under a **unique partial index** (a token maps to at most one seat); `status` (`active`/`suspended`/`deleted`) is a liveness gate; a per-seat version tracks the fleet kill-switch.
- **wallets** — `balance_eur NUMERIC CHECK (balance_eur >= 0)`; **admin-immutable** (no statement sets it to an arbitrary value; it moves only via the credit/debit paths).
- **wallet_ledger** — append-only, tamper-evident; `actor ∈ {customer, system}` (**never** `admin`); an UPDATE/DELETE-rejecting trigger.
- **metered_usage** — per-turn detail; **unique partial index on `(account_id, source_event_id)`** is the exactly-once key; `model` records the *server-chosen* model, never the pod's claim.

The invariant worth restating: **there is no "set balance" operation anywhere** — not for the pod, not for an operator, not for an admin key. Credits enter only through customer payment or a system pre-load; debits leave only through the same-transaction path in §3.5. Operator actions (suspend/resume/refund) are recorded in a *separate* audit table and never touch `balance_eur`.

---

## 5. Worked example

`src/example.js` is an offline, dependency-free program (Node.js ESM, `node:crypto` only) that provisions one tenant, mints a triple-bound token, credits EUR 1.00, and drives the happy path plus the full adversary matrix. Its output (verbatim):

```
=== Zero-Secret Pod + Gateway Wallet-Broker — demonstration ===

PASS  happy path bills once  — balance 1 -> 0.9998
PASS  advisory precheck returns go
--- bypass-vector matrix ---
PASS  V1 direct-provider call impossible for the pod  — pod holds no key; egress-locked
PASS  V2 skipping precheck still fully re-checked server-side
PASS  V3 replayed turn_id charges exactly once
PASS  V4 out-of-set model coerced server-side
PASS  V5 edited token payload rejected (HMAC binding)
PASS  V6 cross-tenant token + own path rejected (path binding)
PASS  V7 no pod-reachable balance-mint path exists  — only the system debit path is exposed
PASS  V8 cannot overspend past EUR 0 (worst-case guard + fail-closed)
PASS  V9 concurrent turns each charged once (serialized critical section)
PASS  V10 suspended seat cannot spend (provider not called)
PASS  V11 rotated stored-hash kills the old token (constant-time compare)
PASS  V12 version bump is a fleet kill-switch
PASS  dual-key: session-key token is not a valid pod token

=== 15 passed, 0 failed ===
Final wallet (tenant A): 0.0082 EUR — floored at >= 0, never negative.
```

### 5.1 Bypass-vector matrix

| # | Attack by a compromised/adversarial pod | Structural block |
|---|---|---|
| 1 | Call the provider directly | Pod holds no key; egress-locked to DNS + public 443 with RFC1918/link-local denied — provider host unreachable |
| 2 | Skip the precheck | Chat re-runs every assertion server-side; precheck is advisory and grants nothing |
| 3 | Replay a `turn_id` | Idempotent on `(account_id, turn_id)`; second call is a no-op (`duplicate`, `billed:false`) |
| 4 | Claim a cheaper model to dodge price | Model resolved server-side from the seat allow-set; out-of-set coerces to the default; price + route derive from the *server* model |
| 5 | Edit the token payload | HMAC breaks on any edit (Binding #1) |
| 6 | Use another tenant's token | Path/account equality (Binding #2) + stored-hash (Binding #3) fail; never reaches holder data (on the volume, not in the DB) |
| 7 | Mint balance | No balance-mutation route exists for anyone; debit only *decreases*; credits only via payment webhook; pod has no DB creds |
| 8 | Overspend past zero | Worst-case guard before the call + fail-closed debit in the same tx + `CHECK (balance >= 0)` |
| 9 | Flood | Per-account rate discipline + single serialized critical section + wallet cap |
| 10 | Spend while suspended/parked/purged | `account.status == active` **and** seat live required before any provider call → 403; provider never invoked |
| 11 | Timing attack on the compares | Constant-time comparison with length pre-check on both the MAC and the hash |
| 12 | Replay a captured precheck "go" | Precheck grants nothing; the debit re-guards the live balance inside the transaction |

Each row is a *structure*, not a *policy that could be misconfigured off*: the network layer, the cryptographic verify, the unique index, the transaction boundary, and the CHECK constraint each independently enforce their row.

---

## 6. Prior-art delta

The nearest art is the **virtual-key gateway** (a proxy that fronts the provider and issues each tenant a budgeted virtual key) combined with **HMAC request authentication** and **sandbox/NetworkPolicy workload isolation**. Each exists; the mechanism's contribution is their *specific composition* plus three sub-mechanisms that, to the author's knowledge, are not disclosed together:

| Dimension | Virtual-key gateway | HMAC-authed API | Sandbox isolation | **This disclosure** |
|---|---|---|---|---|
| Spend credential location | Untrusted side (virtual key) | n/a | n/a | **Trusted side only; pod holds none** |
| Pod → provider network path | Open (to proxy/provider) | Open | Restricted | **Denied to provider + DB (egress-lock)** |
| Model/route selection | Caller-named | Caller-named | n/a | **Server-coerced + fail-closed route** |
| Debit ↔ usage coupling | Post-hoc counter | n/a | n/a | **Same transaction; usage insert gates debit** |
| Replay safety | Depends | Depends | n/a | **Exactly-once on `(account, turn_id)`** |
| Overspend floor | Budget counter | n/a | n/a | **Fail-closed at 0 + CHECK ≥ 0** |
| Credential revocation | Rotate virtual key | Rotate key | n/a | **Per-seat hash rotate + fleet version kill-switch + dual-key** |
| Blast radius if pod owned | Up to virtual-key budget via proxy | Depends | Escape-bounded | **Own prepaid balance to zero; nothing else** |

The **honest novelty nub**: *spend cannot originate in the pod, because the pod possesses no spend credential and cannot reach the provider; and spend cannot exist without a same-transaction usage row; therefore a fully compromised pod's worst case is spending its own prepaid balance to a hard zero floor.* The triple-bound token (with fleet version kill-switch and dual-key separation), the server-coerced model→fail-closed-route mapping, and the usage-insert-gates-debit exactly-once pattern are the individually claimable sub-mechanisms. A fuller treatment with citations is in `docs/PRIOR-ART.md`.

---

## 7. Claims

The following are stated in patent-style prose to delineate the disclosed subject matter for prior-art purposes. They are **not** patent claims and grant no rights; they are published so that the subject matter enters the public domain as of the publication date.

**Independent claim 1.** A method for metering third-party compute in a multi-tenant computing substrate, comprising: operating, for each tenant, an isolated compute pod that holds no provider credential, no datastore credential, and no capability to mutate a tenant balance; applying a network policy that default-denies ingress to the pod and restricts the pod's egress to name resolution and public transport-layer-secured traffic while denying private and link-local address ranges, such that a metered-provider endpoint and a billing datastore are unreachable from the pod; operating a gateway broker that holds a sole provider credential and sole access to the billing datastore; authenticating the pod to the gateway solely by a bearer token bound to a seat identity, an account identity, and a version; verifying the token, at the gateway, against three independent bindings comprising (i) a recomputed keyed message-authentication code over the token payload, (ii) a constant-time comparison of a stored hash of the token to a hash of the presented token, and (iii) equality of a request-path seat identifier and an account identity to the token's respective claims, and refusing service unless all three bindings pass; selecting, at the gateway, a model from an allow-set determined by the seat identity; mapping the selected model to a fail-closed provider route that forbids substitution; applying a worst-case pre-debit balance guard; invoking the provider using the sole provider credential; and debiting the tenant balance exactly once, keyed on the account identity and a request-supplied turn identifier, within a single serialized database transaction that also records a usage row, the debit failing closed at a zero balance floor.

**2.** The method of claim 1, wherein incrementing the version invalidates every previously issued token of the fleet (a version kill-switch).

**3.** The method of claim 1, wherein the key used to compute the token's message-authentication code is cryptographically distinct from a key used to authenticate customer sessions, such that a disclosed token cannot forge a session and the two credentials rotate independently.

**4.** The method of claim 1, wherein the stored hash is a cryptographic hash of the issued token persisted on a seat record under a uniqueness constraint, and the raw token is never persisted in the datastore.

**5.** The method of claim 1, wherein absence of the token secret causes key derivation to yield a null key and every verification to fail closed.

**6.** The method of claim 1, wherein the denied egress ranges comprise the RFC1918 private ranges and the link-local range covering an instance-metadata endpoint, thereby preventing both lateral movement and metadata-credential exfiltration from the pod.

**7.** The method of claim 1, wherein a model requested by the pod that is outside the seat's allow-set is coerced to a default member of the allow-set, and a price and route are derived from the server-selected model rather than the requested model.

**8.** The method of claim 1, wherein the fail-closed provider route disables provider and model fallback, so that a paid model is served or the request fails without silent degradation.

**9.** The method of claim 1, wherein the usage row is inserted before the debit within the transaction and a uniqueness conflict on the account identity and turn identifier causes the debit to be skipped, thereby charging a retried turn exactly once.

**10.** The method of claim 1, wherein an insufficient balance causes the entire transaction, including the usage row, to roll back, so that no partial charge occurs and the balance never crosses zero.

**11.** The method of claim 1, wherein the tenant balance additionally carries a non-negativity constraint enforced by the datastore, defending the zero floor independently of application logic.

**12.** The method of claim 1, further comprising asserting, before invoking the provider, that the account is in an active state and the seat is not suspended or deleted, and refusing the provider call otherwise.

**13.** The method of claim 1, further comprising an advisory precheck endpoint that returns a go/no-go decision but grants no authorization, wherein the debit path re-evaluates all bindings, liveness assertions, and the balance guard against live state.

**14.** The method of claim 1, wherein both the message-authentication-code comparison and the stored-hash comparison are performed in constant time with a length pre-check.

**15.** The method of claim 1, wherein a billing ledger is append-only with an actor value constrained to a non-administrative set, such that no administrative operation can alter a recorded balance movement.

**16.** The method of claim 1, wherein a compromise of the pod bounds the maximum adverse economic effect to expenditure of the compromised tenant's own prepaid balance down to the zero floor, without cross-tenant expenditure, provider-credential disclosure, or unmetered provider invocation.

**17.** A system comprising one or more processors and storage configured to carry out the method of any of claims 1–16, wherein the pod additionally runs without an automounted service-account token, without role-based access grants, as a non-root process with a read-only root filesystem and all Linux capabilities dropped.

---

## Appendix A — Reference implementation

`src/` contains an enabling, clean-room, dependency-free Node.js (ESM) reference: `token.js` (triple-bound token mint/verify, dual-key, constant-time compares), `store.js` (a serialized transactional store modelling `SELECT … FOR UPDATE`, idempotent usage insert, fail-closed debit), `core.js` (the gateway broker: verify → coerce → route → guard → same-transaction exactly-once debit), `example.js` (the runnable demonstration and adversary matrix), and `schema.sql` (the clean-room datastore). It runs offline with `node example.js` and no external dependencies. No real provider, credential, or network is involved; `runChatCompletion` is an injected local stub.

## Appendix B — Withheld constants

The following are empirically tuned and are withheld as trade secrets; they are not necessary to practice the mechanism and are replaced by illustrative placeholders in the reference: per-model EUR-per-1k-token rates; the character-to-token estimation ratio; the worst-case maximum-output-tokens constant; the per-account rate-limit thresholds; and any weekly usage-normalization multipliers. Marked **[WITHHELD — trade secret]** throughout.

## Appendix C — Deposit and licensing

This document and the reference implementation are published under **AGPL-3.0-or-later**, with a **commercial license** available from Gus IT LLC (contact: gus@gusit.de). Publication establishes dated public prior art as of 2026-07-03. The work is deposited to a public Git repository with a timestamped release and mirrored to a defensive-publication registry.

*Author: Gustavo Assuncao, PhD — Publisher: Gus IT LLC (Florida, USA) — 2026-07-03 — v1.0.*