# OrbitGuard Co-Signer architecture

## Components
- `src/policy.js` — pure deterministic policy engine. `evaluate(policy, intent, state)` → APPROVE/DENY + reason code + intent hash. No I/O, fully unit-tested (`test/policy.test.js`, 10 tests).
- `src/guard.js` — co-signer service. Loads testnet keys from `~/.private/stellar-hacks/keys.json` (mode 600, outside the repo), judges intents, and on APPROVE builds the payment, signs with agent + guard, submits to Horizon testnet. Records every verdict in an audit file; rebuilds daily-spend/duplicate state from it on restart.
- `src/server.js` + `public/index.html` — zero-dependency demo dashboard (Node http). Endpoints: `GET /api/status`, `POST /api/propose`, `POST /api/prove`.
- `scripts/setup-testnet.js` — friendbot funding + multisig configuration (agent weight 1, guard weight 1, thresholds low 1 / med 2 / high 2). Refuses to overwrite existing keys.
- `scripts/demo.js` — scripted evidence run (approved payment, two policy denials, agent-only rejection proof).

## Why classic multisig instead of a Soroban contract
Stellar's native signer/threshold model already provides exactly the enforcement primitive needed: a payment literally cannot be authorized by the agent alone, enforced by every validator, with no contract bug surface and no deployment risk. Soroban would be the extension path for richer policies (time windows, per-asset caps) via a custom account contract — noted as future work, not claimed here.

## Security review (self)
- Key handling: secrets never in repo/logs/UI; setup writes mode 600 outside the repo; server never returns secrets (status endpoint exposes public keys only).
- Policy bypass attempts covered by tests: over-limit, daily-cap overflow, non-allowlisted destination, missing memo, invalid amount/destination, disallowed asset, duplicate replay inside window, hash binding per field.
- Amount handling: validated as finite positive number before comparison; submitted as string to the SDK.
- Known demo limitations: no server auth (local demo only), audit-file state (production: derive from Horizon), single guard signer (production: owner + guard + recovery signer weights), XLM only.
- The agent key and guard key are held by the same demo process for convenience; in production the agent holds only its own key and the guard is a separate service — the on-chain threshold is what makes that separation meaningful.

## Threat model & recovery (post-MVP hardening)
- **Agent compromised / prompt-injected:** agent key alone is weight 1 < medium threshold 2; network rejects payment. Guard judges every intent deterministically; injected drain to non-allowlisted/over-limit is denied and never co-signed.
- **Concurrent intents:** serialized queue + reservation before async submit closes daily-cap, rolling-hour-cap and duplicate races (adversarial tests).
- **Tampering after approval:** guard re-verifies built tx fields + memo hash against the approved intent before co-signing; external tx co-sign path refuses mismatches (`TX_TAMPERED`).
- **Unauthorized policy change:** runtime policy mutation requires owner token (timing-safe compare); without a configured token policy is immutable. Agent/MCP paths cannot change policy.
- **Restart:** spend/duplicate state rebuilt from audit file (atomic tmp+rename writes); daily cap is UTC-day based and rolls over in-process.
- **Guard signer lost / co-signer down:** payments pause (fail-closed). **Recovery is not possible in this exact configuration if a key is lost:** agent weight 1 + guard weight 1 with medium/high threshold 2 and no recovery signer registered means losing either key leaves weight 1 < 2, so neither a payment nor signer rotation (high-threshold setOptions) can be authorized and funds stay locked. Recovery requires sufficient remaining signing authority — production must pre-register a cold recovery signer (weight meeting the high threshold together with a surviving signer) before funding, and keep the guard key in HSM/KMS. Not claimed: host compromise or guard-key theft combined with agent key.
- **Dangerous operations:** guard only ever builds/co-signs a single native payment op matching the intent; setOptions/accountMerge/changeTrust are never co-signed by this service.
