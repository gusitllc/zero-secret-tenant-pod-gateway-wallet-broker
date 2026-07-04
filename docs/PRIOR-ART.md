- # Prior art and novelty delta

This note situates the disclosed mechanism against real, citable prior art and states, plainly, the narrow thing that is new. The overall assessment is **moderate-to-high** prior-art density: the ingredients exist and are combinable, which is precisely why this is published defensively rather than pursued as a broad patent.

## Real references

- **LiteLLM Proxy — virtual keys and budgets.** An open-source LLM gateway that fronts multiple providers and issues per-key/per-team virtual keys with spend budgets, rate limits, and usage tracking. This is the closest art: a broker holding the real provider keys, with the tenant holding a scoped virtual key. Docs: the LiteLLM proxy "virtual keys", "budgets & rate limits", and "spend tracking" pages.
- **Cloudflare AI Gateway; Kong AI Gateway; Portkey; Helicone.** Commercial/OSS gateways that centralize provider keys, meter usage, and enforce caps in front of LLM providers. They establish "provider key stays in the gateway; caller is authenticated and metered" as known practice.
- **AWS Signature V4 / HMAC request signing; RFC 2104 (HMAC).** Keyed-MAC request authentication with constant-time verification is long-standing, well-known practice.
- **Kubernetes NetworkPolicy; the `networking.k8s.io/v1` egress model.** Default-deny ingress and CIDR-scoped egress (including the `except` clause to carve out private ranges) are documented Kubernetes primitives. Cloud metadata-endpoint hardening by denying `169.254.169.254` is a well-known SSRF/credential-exfiltration mitigation.
- **gVisor / Firecracker / Kata Containers.** Strong per-workload sandbox isolation; establishes "run untrusted tenant code with a tight blast radius" as known.
- **Idempotency keys for exactly-once billing (e.g. Stripe's `Idempotency-Key`).** Charging a payment operation exactly once by keying on a client-supplied identifier is standard; the `INSERT … ON CONFLICT DO NOTHING` idempotency pattern is common database practice.
- **`SELECT … FOR UPDATE` pessimistic locking; append-only / tamper-evident ledgers.** Standard transactional and audit patterns.
- **OAuth token binding / DPoP (RFC 9449); sender-constrained tokens.** Binding a token to additional context so a stolen bearer is less useful is an established direction, though DPoP binds to a client key rather than to a seat/account/path triple with a server-stored hash.

## The delta table

| Property | Nearest prior art | This disclosure |
|---|---|---|
| Provider key held by tenant | Virtual key (LiteLLM/Portkey) — tenant holds a spend credential | Tenant holds **no** spend credential at all; only an identity token |
| Pod → provider network | Not addressed by the gateway; typically open | **Egress-locked**: provider host and DB unreachable from the pod |
| Model / route chosen by | Caller names the model | **Server** coerces to a seat allow-set; route is fail-closed (no degrade) |
| Debit ↔ usage coupling | Post-hoc spend counter | **Same transaction**; usage insert *gates* the debit |
| Exactly-once | Idempotency keys (payments) | Same idea, applied as the **gate** on the metered debit keyed on `(account, turn_id)` |
| Token binding | DPoP binds to a client key | Bound to **seat + account + path**, verified against a **server-stored token hash**, plus a **fleet version kill-switch** and **dual-key** separation |
| Overspend floor | Budget counter | **Fail-closed at 0** + storage `CHECK (balance >= 0)` |
| Blast radius if pod owned | Up to virtual-key budget via the proxy | **Own prepaid balance to zero; nothing else** |

## The honest novelty nub

Every ingredient above is prior art. What is not, to the author's knowledge, disclosed *as a single composition* is the **trust-boundary inversion for metered AI compute**: removing the spend credential from the tenant entirely (not merely scoping it), making the provider *and* the billing datastore network-unreachable from the tenant, and coupling every unit of spend to a same-transaction usage row with a zero floor — so that the *worst case of a fully compromised tenant pod is spending its own prepaid balance to zero*, provably, by structure. The three sub-mechanisms — (a) the triple-bound token with version kill-switch and dual-key separation, (b) server-coerced model with a fail-closed per-model route, and (c) the usage-insert-gates-debit exactly-once pattern — are individually the most defensible.

Because the combination is reachable by a skilled practitioner assembling known parts, the strategic choice is **defensive publication**: establish dated public prior art so the composition cannot be patented against the field, reserving a narrow patent track only if the product becomes strategically central. The tamper-evident append-only ledger is treated as a consumed primitive, not a claimed contribution.