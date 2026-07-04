- # From reference to open-source app

The `src/` reference is deliberately minimal — three modules plus a runner — but it maps directly onto a deployable, self-hostable metered-AI substrate. This note sketches that mapping and a concrete deployment so the disclosure is *enabling*, not merely descriptive.

## How the reference maps to a real app

| Reference module | Production role |
|---|---|
| `token.js` | The gateway's pod-token library: mint at provisioning, verify on every pod request. In production the MAC key is `sha256(POD_TOKEN_SECRET)` sourced from a secret manager, distinct from the session key. |
| `store.js` | Replaced by the real datastore facade over PostgreSQL. `withAccountLock` becomes `SELECT … FOR UPDATE`; `debitTerminalTurn` becomes the same-transaction, idempotent, fail-closed SQL of `schema.sql`. |
| `core.js` | The gateway's HTTP handlers: `requirePodToken` middleware (reads the `x-pod-token` header, runs the three bindings) guarding `POST /pod/precheck/:seatId` and `POST /pod/chat/:seatId`. `runChatCompletion` is the real provider bridge, which alone holds the provider key. |
| `schema.sql` | The migration for the private billing schema. |
| `example.js` | Becomes the integration test suite and the adversary-matrix regression. |

The two pod endpoints are **not** authenticated as a platform user (there is no human principal in the pod). They are token-gated and explicitly allow-listed as *pod-token-gated* — never open. Behind a feature flag they return 404 until enabled, so the surface is dark by default.

## A minimal open-source shape

```
metered-ai-substrate/
  gateway/                 # trusted broker (holds the provider key)
    server.js              # express-style app: /pod/precheck, /pod/chat
    pod-token.js           # <- token.js
    broker.js              # <- core.js (runPodTurn / podPrecheck)
    db.js                  # PostgreSQL facade (SELECT FOR UPDATE, debit)
    provider-bridge.js     # runChatCompletion; ONLY holder of the provider key
  provisioner/             # creates ns + NetworkPolicies + Secret + Deployment
    provision.js           # mint token, store hash, mount raw token in the pod
  migrations/001_wallet.sql# <- schema.sql
  pod-image/               # the tenant pod (chat UI); holds only the pod token
```

## AKS / Kubernetes deployment sketch

Per tenant, the provisioner (running with a narrowly-scoped ClusterRole: create namespace/quota/networkpolicy/secret/deployment/service) applies:

```yaml
# 1) namespace per tenant
apiVersion: v1
kind: Namespace
metadata: { name: tenant-<acct>, labels: { app.kubernetes.io/part-of: substrate } }
---
# 2) default-deny ingress
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: default-deny-ingress, namespace: tenant-<acct> }
spec: { podSelector: {}, policyTypes: [Ingress] }
---
# 3) egress lock: DNS + public 443, RFC1918/link-local DENIED
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: egress-lock, namespace: tenant-<acct> }
spec:
  podSelector: {}
  policyTypes: [Egress]
  egress:
    - ports: [{ protocol: UDP, port: 53 }, { protocol: TCP, port: 53 }]
    - to:
        - ipBlock:
            cidr: 0.0.0.0/0
            except: [10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16]
      ports: [{ protocol: TCP, port: 443 }]
---
# 4) the pod Secret carries ONLY the pod token (mounted as env)
apiVersion: v1
kind: Secret
metadata: { name: pod-token, namespace: tenant-<acct> }
stringData: { POD_TOKEN: "rwxp.<...>.<...>" }   # raw token; hash stored gateway-side
---
# 5) the pod: zero-secret, hardened
apiVersion: apps/v1
kind: Deployment
metadata: { name: pod, namespace: tenant-<acct> }
spec:
  replicas: 1
  template:
    spec:
      automountServiceAccountToken: false
      securityContext: { runAsNonRoot: true }
      containers:
        - name: pod
          image: registry/tenant-pod:latest
          envFrom: [{ secretRef: { name: pod-token } }]
          securityContext:
            readOnlyRootFilesystem: true
            allowPrivilegeEscalation: false
            capabilities: { drop: ["ALL"] }
```

A tunnel (or ingress) routes each tenant slug to its own Service; the Service fronts the pod, and the pod's *only* outbound call is to the gateway's public route. The gateway lives in its own namespace with the provider key in a secret manager and the sole database credential. Scaling to N tenants is N namespaces; the trusted plane (gateway + DB) stays singular.

## Operating notes

- **Revocation.** Rotate a single pod by overwriting `pod_token_hash` on its seat and remounting a fresh token; kill the whole fleet by incrementing the fleet version.
- **Fail-closed by default.** Unset `POD_TOKEN_SECRET` → null key → every pod request 401. A health check should surface `pod_billing_ready` so a misprovisioned gateway is visible rather than silently open.
- **Dark launch.** Keep both endpoints behind a flag returning 404 until the schema, secrets, and NetworkPolicies are all in place.