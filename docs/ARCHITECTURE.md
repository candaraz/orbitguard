# OrbitGuard architecture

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
