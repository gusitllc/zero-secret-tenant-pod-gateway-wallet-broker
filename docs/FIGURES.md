- # Figures

This document collects the diagrams referenced by the disclosure, each with a caption explaining what property it depicts. All diagrams are Mermaid and render on GitHub.

## Figure 1 — Trust topology and the two structural impossibilities

```mermaid
flowchart LR
  subgraph UNTRUST["tenant namespace — UNTRUSTED"]
    POD["per-tenant pod\nholds ONLY the pod token\nNO provider key · NO DB creds · NO wallet access"]
  end
  TUN["tunnel (slug -> own Service)"]
  subgraph TRUST["gateway — TRUSTED broker"]
    BR["verify · coerce · route · guard · debit"]
    KEY["provider key (sole copy)"]
  end
  DB[("wallets · ledger · seats · usage")]
  PROV["AI provider (public 443)"]
  POD -- "pod token / 443" --> TUN --> BR
  BR --> KEY --> PROV
  BR --> DB
  POD -. "egress-locked" .-> PROV
  POD -. "egress-locked" .-> DB
```

**Caption.** The pod can reach only the gateway. The provider key and all money-state live on the trusted side. The dotted edges are the two impossibilities the NetworkPolicy enforces: the pod can reach neither the provider nor the datastore. This is the inversion — spend authority is entirely outside the tenant's blast radius.

## Figure 2 — Triple-bound token verification

```mermaid
flowchart TD
  T["presented token: rwxp.payload.sig"] --> S{"shape ok?"}
  S -- no --> X["401"]
  S -- yes --> B1{"#1 HMAC(payload)==sig (const-time)"}
  B1 -- no --> X
  B1 -- yes --> VER{"version == fleet version?"}
  VER -- no --> X
  VER -- yes --> B2{"#2 path seat == token seat AND seat.account==token account?"}
  B2 -- no --> X
  B2 -- yes --> B3{"#3 sha256(token)==seat.pod_token_hash (const-time)?"}
  B3 -- no --> XR["401 revoked"]
  B3 -- yes --> OK["identity: seat S / account A"]
```

**Caption.** Three independent bindings, all required. #1 (cryptographic integrity + version kill-switch) proves the token is ours and current; #2 (path/account equality) prevents addressing any other seat/account; #3 (stored-hash) enables per-seat revocation. Both comparisons are constant-time.

## Figure 3 — Server-coerced model and fail-closed route

```mermaid
flowchart LR
  REQ["pod requests a model"] --> CO{"in seat allow-set?"}
  CO -- yes --> USE["use requested"]
  CO -- no --> DEF["coerce to allowed[0]"]
  USE --> PR["price + route from SERVER model"]
  DEF --> PR
  PR --> RT{"per-model fail-closed route"}
  RT --> OK["served-or-fail (allowFallback=false)"]
```

**Caption.** The gateway, not the pod, selects the model; pricing and routing derive from the server model. The route disables fallback, so a paid model is served or the call fails — never a silent degrade. This defeats both the "cheap price for an expensive model" and the "silent downgrade" failure modes.

## Figure 4 — Same-transaction exactly-once debit

```mermaid
sequenceDiagram
  participant G as gateway
  participant DB as wallet DB (one tx)
  G->>DB: BEGIN + SELECT balance FOR UPDATE
  G->>DB: INSERT usage(account,turn_id) ON CONFLICT DO NOTHING RETURNING id
  alt duplicate turn_id (no row)
    G->>DB: COMMIT (charge nothing)
  else fresh turn
    alt balance < billed
      G->>DB: ROLLBACK (fail-closed, usage rolled back)
    else balance >= billed
      G->>DB: UPDATE balance - billed
      G->>DB: INSERT ledger(debit, system)
      G->>DB: COMMIT (charged once)
    end
  end
```

**Caption.** The usage insert is the gate: a replayed turn conflicts and the debit is skipped; an insufficient balance rolls the whole transaction back, including the usage row. Spend cannot exist without a same-transaction usage record, and the balance can never cross zero.

## Figure 5 — Blast-radius comparison

```mermaid
flowchart TB
  subgraph A["provider key in tenant (Pattern A)"]
    A1["compromise -> provider-key theft -> unbounded spend"]
  end
  subgraph B["virtual key in proxy (Pattern B)"]
    B1["compromise -> spend up to virtual-key budget via proxy"]
  end
  subgraph Z["this disclosure"]
    Z1["compromise -> spend OWN prepaid balance to zero; nothing else"]
  end
```

**Caption.** The disclosed mechanism collapses the worst-case outcome of a fully compromised pod to a single bounded quantity — the tenant's own prepaid balance, floored at zero — with no cross-tenant spend, no key theft, and no unmetered call.