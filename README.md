# 🛰️ OrbitGuard Co-Signer

*Native 2-of-2 multisig, no vault custody — not a smart-contract vault.*

**▶ Public demo (no wallet, mobile-friendly): https://candaraz.github.io/orbitguard/** · **🎬 Video: [docs/demo.mp4](docs/demo.mp4)**

**A policy co-signer for AI-agent wallets on Stellar.** Agent payments (x402/MPP) went live in 2026 — but who stops an agent from overspending, paying the wrong address, or double-paying? Most "guardrails" only *advise*. OrbitGuard *enforces*: the agent's Stellar account is a real multisig, so a payment the policy rejects **cannot execute at all**.

![OrbitGuard dashboard](docs/ui.png)

## How it works

```
AI agent ──proposes payment intent──▶ OrbitGuard policy engine
                                            │ APPROVE            │ DENY
                                            ▼                    ▼
                              guard co-signs the tx     no signature —
                              (agent 1 + guard 1 = 2)   payment is impossible
                                            │
                                            ▼
                              Stellar network executes
                              (memo = intent hash)
```

- **On-chain enforcement, not promises.** The agent account has two signers — agent (weight 1) and guard (weight 1) — with medium/high thresholds of 2. Payments are medium-threshold operations, so an agent-only transaction is rejected by the network itself (`op_bad_auth`). We prove this live from the dashboard ("Prove the agent cannot pay alone") and in `docs/EVIDENCE.md`.
- **Owner policy, judged deterministically.** Per-transaction limit, daily cap, destination allowlist, allowed assets, required memo, duplicate-intent window. The policy engine is a pure function with reason codes — no LLM in the loop, no ambiguity.
- **Hash-bound approvals.** Every intent is SHA-256 hashed over its exact fields (from/to/amount/asset/memo/nonce); the approved payment carries that hash as its transaction memo, so anyone can verify on-chain that the executed payment is the one that was approved.
- **Audit trail.** Every verdict — approve or deny — is recorded with its reason code and, when submitted, its transaction hash.

## Who it's for

Anyone giving an AI agent a Stellar wallet: research agents buying API credits, trading agents with a budget, support agents issuing refunds. The owner sets the policy once; the agent operates freely inside it and is physically unable to step outside it.

## How to run

Requires Node 18+. Testnet only, $0 — accounts are funded by friendbot.

```bash
npm install
npm run setup   # creates agent/guard/recipient testnet accounts + 2-of-2 multisig
                # secrets go to ~/.private/stellar-hacks/keys.json (mode 600)
npm start       # dashboard at http://localhost:4173
npm test        # 19 tests: policy unit + adversarial (concurrency, replay, tampering…)
npm run mcp     # MCP server: agents check policy / buy credits via the guard
npm run demo    # scripted end-to-end evidence run against testnet
```

Try breaking it in the dashboard: raise the amount above 25 XLM, clear the memo, or change one character of the destination. The guard refuses to co-sign and nothing moves. Then click **"Prove the agent cannot pay alone"** to watch the network itself reject an agent-only payment.

Environment: `PORT` (default 4173), `ORBITGUARD_KEYS` (path to keys file), `ORBITGUARD_HORIZON` (default testnet Horizon). No secrets in the repo, ever.

## Verified on Stellar testnet

| What | Evidence |
|---|---|
| Agent account (2-of-2 multisig) | `GD3BKECXORMPWN5OZIRFWO5PNVBH7O2GOOYZBHW6XFMDM2XAW2PYF4ZL` |
| Guard signer | `GDPWQHOGQGL2UECZHSKGEWVEY7DHTKNPDMFJ2K74P5BUXTOGOX75XEUK` |
| Multisig setup tx | [`e28aa7ab…79e6`](https://stellar.expert/explorer/testnet/tx/e28aa7ab7e0a9253affec597aad08e14df09dfe416bc91aba703d04fd6ef79e6) |
| Approved + co-signed payment (10 XLM) | [`8103e28e…c375`](https://stellar.expert/explorer/testnet/tx/8103e28e578f9dd7f191203e012fa3d20e2c4ede08d4aca3106588be5156c375) |
| Agent-only payment | **rejected by network**: `tx_failed / op_bad_auth` |
| Over-limit (100 XLM) & non-allowlisted | DENIED by policy, never co-signed, never submitted |

Full details: [docs/EVIDENCE.md](docs/EVIDENCE.md) · Architecture & security notes: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## AI-agent integration + MCP

A research agent buys API credits from a simulated x402-style paid API (HTTP 402 → propose → guard co-signs → credits unlock), and a prompt-injected drain order is denied by the guard — try both from the dashboard. Agents can also use the guard over **MCP** (`npm run mcp`, tools: `orbitguard_check_policy`, `orbitguard_buy_api_credits`, `orbitguard_audit`) without ever seeing signing keys. The paid API is a local simulation, labelled as such; the guard, policy and Stellar payment are real testnet.

## Adversarial hardening (19 tests)

Concurrent proposals are serialized and the daily/rolling-hour cap + duplicate slot are reserved **before** the async submit, so races cannot pass the cap or double-pay. Daily cap is defined on UTC days and rolls over without restart; restart rebuilds spend/duplicate state from the atomically-written audit file. The guard re-verifies the built transaction (source, op, destination, amount, asset, memo hash) against the approved intent before co-signing — tampering aborts. Policy changes require an owner token (`ORBITGUARD_OWNER_TOKEN`); the agent path cannot mutate policy. See `test/adversarial.test.js`.

## Guaranteed vs not claimed

**Guaranteed (payment-level, on-chain):** the agent alone cannot move funds (multisig threshold 2; network rejects agent-only tx); the guard co-signs only policy-approved exact intents; cap/duplicate races are closed as tested above.
**Not claimed (broader production security):** guard key custody (production needs HSM/KMS + owner auth), host compromise, policy correctness, mainnet readiness. Signer recovery is **not** guaranteed: this demo is a strict 2-of-2 (agent weight 1 + guard weight 1, medium/high threshold 2) with no recovery signer registered, so losing either key leaves remaining weight 1 < 2 — neither payments nor signer rotation (a high-threshold operation) can be authorized, and funds would stay locked. Recovery is only possible when sufficient signing authority remains, e.g. a pre-registered recovery signer whose weight meets the high threshold; see `docs/ARCHITECTURE.md`.

## Honest limitations

- Demo server is a local demo holding testnet keys; production would put the guard behind owner auth and an HSM/KMS.
- Policy state is kept in a local audit file; production would derive spend from Horizon history.
- XLM only in this version; the policy engine already models allowed assets for extension to USDC etc.
- Built during Stellar Hacks: Full Orbit (Dec 2026). Testnet only; no mainnet funds.

## License

MIT
