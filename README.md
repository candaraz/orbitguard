# 🛰️ OrbitGuard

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
npm test        # policy engine unit tests (10 tests)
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

## Honest limitations

- Demo server has no authentication — it is a local demo holding testnet keys; production would put the guard behind owner auth and an HSM/KMS.
- Policy state (daily spend, duplicate window) is kept in a local audit file; production would derive spend from Horizon history.
- XLM only in this version; the policy engine already models allowed assets for extension to USDC etc.
- Built during Stellar Hacks: Full Orbit (Dec 2026). Testnet only; no mainnet funds.

## License

MIT
