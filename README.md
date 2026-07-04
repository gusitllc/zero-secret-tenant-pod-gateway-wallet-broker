# Zero-Secret Tenant Pod with Gateway Wallet-Broker

**A defensive publication** — dated, enabling public prior art for a mechanism that meters third-party AI (LLM) compute per tenant while holding the tenant's compute pod at *zero secrets*, so that a fully compromised pod can at worst spend its own prepaid balance down to a hard zero floor.

> **Author:** Gustavo Assuncao, PhD · **Publisher:** Gus IT LLC (Florida, USA) · **Published:** 2026-07-03 · **Version:** 1.0

---

## What this is

This repository is a **technical defensive publication**. Its purpose is to place a specific mechanism into the public domain, as of the publication date, so that the mechanism — and its enabling details — become prior art that bars others from patenting it against the field.

The mechanism, in one sentence: *invert the trust boundary for metered AI compute — strip the tenant pod of every secret and lock its network so it cannot reach the provider or the billing database, give it only an identity token, and move model selection, route selection, the spend guard, and an exactly-once same-transaction debit to a trusted gateway broker.*

The security property it establishes is **structural, not behavioural**: it does not depend on the tenant pod behaving. A fully compromised pod:

- cannot steal a provider key (it has none, and cannot reach the provider);
- cannot read the billing database or reach another tenant (egress-locked);
- cannot mint or edit a balance (no such operation exists for anyone);
- cannot double-charge or drive a balance negative (exactly-once, fail-closed at zero);
- cannot lie about the model it used (the server chooses and prices the model);
- can, at worst, spend **its own prepaid balance to zero** — nothing else.

## Why publish it

The prior-art density here is **moderate-to-high**: virtual-key LLM gateways, HMAC request auth, Kubernetes egress policies, sandbox isolation, and idempotency-keyed billing all exist and are combinable. That is exactly why this is a *defensive* publication rather than a broad patent play — we establish public prior art over the specific composition and its three defensible sub-mechanisms (triple-bound token, server-coerced model/route, usage-gates-debit exactly-once), reserving a narrow patent track only if the product becomes strategically central. See [`docs/PRIOR-ART.md`](docs/PRIOR-ART.md) for the honest delta.

## The core mechanism

1. **Zero-secret pod.** No provider key, no DB credential, no wallet access, no orchestrator token. Runs non-root, read-only rootfs, all caps dropped, no automounted service-account token.
2. **Egress lock.** NetworkPolicy default-denies ingress; egress is restricted to DNS + public 443 with **RFC1918 and link-local denied** — the provider endpoint, the billing database, other tenants, and the metadata service are all unreachable.
3. **Triple-bound pod token.** `rwxp.<b64url(seatId|accountId|version)>.<hmac>` verified constant-time against (i) a recomputed HMAC, (ii) a server-stored token hash on the seat, and (iii) path/account equality — plus a fleet **version kill-switch** and a pod key **distinct** from the session key.
4. **Server-coerced model + fail-closed route.** The gateway picks the model from a per-seat allow-set and maps the *server* model to a per-model fail-closed route (no silent degrade); price derives from the server model.
5. **Same-transaction exactly-once debit.** A worst-case pre-debit guard, then an idempotent usage insert that **gates** the debit, all in one `SELECT … FOR UPDATE` transaction, **fail-closed at zero**.
6. **Twelve-vector adversary matrix.** Every "compromised pod" attack mapped to a structural block.

## Repository layout

| Path | Contents |
|---|---|
| [`DEFENSIVE-PUBLICATION.md`](DEFENSIVE-PUBLICATION.md) | The full disclosure (~5,000 words): mechanism, data model, worked example, prior-art delta, claims, appendices. |
| [`docs/FIGURES.md`](docs/FIGURES.md) | The Mermaid diagrams with captions. |
| [`docs/PRIOR-ART.md`](docs/PRIOR-ART.md) | Real references, the delta table, and the novelty nub. |
| [`docs/OPEN-SOURCE-APP.md`](docs/OPEN-SOURCE-APP.md) | How the reference maps to a deployable open-source app + an AKS/Kubernetes sketch. |
| [`src/`](src/) | Clean-room, dependency-free, offline Node.js (ESM) reference implementation. |

## Run the reference

```bash
cd src
node example.js       # no dependencies; Node 18+ (uses node:crypto only)
```

Expected: the happy path plus a 12-vector adversary matrix, **15 passed, 0 failed**, ending with the tenant wallet floored at ≥ 0. See [`src/README.md`](src/README.md).

## Not included

No real provider, credential, secret, or production constant appears anywhere in this repository. Empirically-tuned values (per-model pricing, token-estimation ratios, rate limits) are **[WITHHELD — trade secret]** and replaced by illustrative placeholders. The reference is clean-room and illustrative; it is not the production code.

## License

Dual-licensed: **AGPL-3.0-or-later** (see `LICENSE`) **+ a commercial license** available from **Gus IT LLC**. If AGPL does not suit your deployment, or you want a warranty/support/relicensing arrangement, contact **gus@gusit.de**.

Publishing this establishes dated public prior art as of **2026-07-03**. You are free to read, run, and learn from it under the AGPL; you may not patent the disclosed mechanism.

---

*Gus IT LLC · Florida, USA · gus@gusit.de*