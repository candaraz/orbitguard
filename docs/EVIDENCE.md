# On-chain evidence (Stellar testnet, 27 Dec 2026)

All transactions below are real testnet transactions, verifiable on
[stellar.expert testnet](https://stellar.expert/explorer/testnet) or Horizon testnet.

## Accounts
- Agent (2-of-2 multisig): `GD3BKECXORMPWN5OZIRFWO5PNVBH7O2GOOYZBHW6XFMDM2XAW2PYF4ZL`
- Guard signer: `GDPWQHOGQGL2UECZHSKGEWVEY7DHTKNPDMFJ2K74P5BUXTOGOX75XEUK`
- Allowlisted recipient: `GDCT4SICXSD7EWIT6UM3QHRM6XSDO3JS2ORYKSP2P7JFCEHEK35EEUE5`
- Thresholds on-chain: low 1, medium 2, high 2. Signers: agent weight 1, guard weight 1.

## Transactions
1. Friendbot funding (agent): `aa025ef7d283c3e3e605d34d70266d07ffa162a8750e1a00b891d8d0eef19690`
2. Friendbot funding (guard): `b2ff698390ec9c81eab9925142a579401c1f792fcd94b3900b9ee5da4d8b306a`
3. Friendbot funding (recipient): `4fb73b04c55689ca686a19499bcd374576204e70776c2bcceacd3e8fef173f1a`
4. **Multisig setup** (add guard signer + thresholds): `e28aa7ab7e0a9253affec597aad08e14df09dfe416bc91aba703d04fd6ef79e6`
5. **Approved payment** 10 XLM agent→recipient, co-signed agent+guard, memo = intent hash `010fcad5ef01d9dc47f864d1103c183327bede6e80767a2d71616699b64e9d47`: `8103e28e578f9dd7f191203e012fa3d20e2c4ede08d4aca3106588be5156c375`

## Negative proofs
- Over-limit intent (100 XLM > 25 limit): policy DENY `OVER_TX_LIMIT`, never co-signed, never submitted.
- Non-allowlisted destination intent: policy DENY `NOT_ALLOWLISTED`, never co-signed, never submitted.
- **Agent-only payment** (signed by agent, no guard): submitted to Horizon testnet and **rejected by the network** with result codes `{"transaction":"tx_failed","operations":["op_bad_auth"]}`. This is the enforcement proof: without the guard signature the agent cannot move funds, regardless of what any off-chain software says.

Raw demo output: `docs/evidence-run.txt`. Reproduce with `npm run demo` (uses your own setup keys).

## Adversarial test evidence (local, deterministic, fake Horizon)
19/19 tests pass (`npm test`): concurrent cap race (exactly 6/10 execute at cap 60), duplicate/replay denied, UTC daily rollover, restart persistence, unauthorized policy change refused, tx tampering (amount/destination/memo) refused, failed-submit cap rollback, rolling 1-hour cap boundary burst, agent API-credit purchase + injected drain denied. See `test/adversarial.test.js`.
