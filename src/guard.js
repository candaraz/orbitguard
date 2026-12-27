'use strict';
/**
 * OrbitGuard co-signer service.
 *
 * On-chain enforcement model (Stellar classic multisig):
 *  - Agent account: master (agent) signer weight 1, guard signer weight 1.
 *  - Thresholds: low 1, medium 2, high 2. Payments are medium-threshold,
 *    so the agent alone can NEVER move funds — the network rejects the
 *    transaction with tx_bad_auth. The guard adds its signature only when
 *    the owner's policy approves the exact intent (hash-bound memo).
 */
const fs = require('node:fs');
const path = require('node:path');
const StellarSdk = require('@stellar/stellar-sdk');
const { evaluate } = require('./policy');

const HORIZON = process.env.ORBITGUARD_HORIZON || 'https://horizon-testnet.stellar.org';
const server = new StellarSdk.Horizon.Server(HORIZON);
const NETWORK = StellarSdk.Networks.TESTNET;

function loadKeys(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    agent: StellarSdk.Keypair.fromSecret(raw.agentSecret),
    guard: StellarSdk.Keypair.fromSecret(raw.guardSecret),
    recipient: raw.recipientPublic,
  };
}

class Guard {
  constructor({ keysFile, policy, auditFile }) {
    this.keys = loadKeys(keysFile);
    this.policy = policy;
    this.auditFile = auditFile;
    this.state = { spentToday: 0, approvedHashes: new Map() };
    this.audit = [];
    if (auditFile && fs.existsSync(auditFile)) {
      this.audit = JSON.parse(fs.readFileSync(auditFile, 'utf8'));
      for (const e of this.audit) {
        if (e.decision === 'APPROVE' && e.submitted) {
          this.state.approvedHashes.set(e.hash, e.ts);
          if (new Date(e.ts).toDateString() === new Date().toDateString()) {
            this.state.spentToday += Number(e.intent.amount);
          }
        }
      }
    }
  }

  record(entry) {
    this.audit.push(entry);
    if (this.auditFile) {
      fs.mkdirSync(path.dirname(this.auditFile), { recursive: true });
      fs.writeFileSync(this.auditFile, JSON.stringify(this.audit, null, 2));
    }
    return entry;
  }

  /** Judge an intent; on APPROVE co-sign and submit the real payment. */
  async propose(intent) {
    const full = { ...intent, from: this.keys.agent.publicKey() };
    const verdict = evaluate(this.policy, full, this.state);
    const entry = {
      ts: Date.now(), intent: full, decision: verdict.decision,
      code: verdict.code, reason: verdict.reason, hash: verdict.hash,
      submitted: false, txHash: null,
    };
    if (verdict.decision !== 'APPROVE') return this.record(entry);

    const account = await server.loadAccount(this.keys.agent.publicKey());
    const tx = new StellarSdk.TransactionBuilder(account, {
      fee: StellarSdk.BASE_FEE, networkPassphrase: NETWORK,
    })
      .addOperation(StellarSdk.Operation.payment({
        destination: full.to,
        asset: StellarSdk.Asset.native(),
        amount: String(full.amount),
      }))
      // Hash-bound memo: the on-chain payment carries the approved intent hash.
      .addMemo(StellarSdk.Memo.hash(Buffer.from(verdict.hash, 'hex')))
      .setTimeout(120)
      .build();
    tx.sign(this.keys.agent); // agent proposes…
    tx.sign(this.keys.guard); // …guard co-signs only because policy approved
    const res = await server.submitTransaction(tx);
    entry.submitted = true;
    entry.txHash = res.hash;
    this.state.spentToday += Number(full.amount);
    this.state.approvedHashes.set(verdict.hash, entry.ts);
    return this.record(entry);
  }

  /**
   * Proof of enforcement: build a payment signed by the agent ONLY and let
   * the network judge it. Expected: Horizon rejects with tx_bad_auth.
   */
  async proveAgentCannotPayAlone(amount = '1') {
    const account = await server.loadAccount(this.keys.agent.publicKey());
    const tx = new StellarSdk.TransactionBuilder(account, {
      fee: StellarSdk.BASE_FEE, networkPassphrase: NETWORK,
    })
      .addOperation(StellarSdk.Operation.payment({
        destination: this.keys.recipient,
        asset: StellarSdk.Asset.native(),
        amount: String(amount),
      }))
      .addMemo(StellarSdk.Memo.text('orbitguard-proof'))
      .setTimeout(120)
      .build();
    tx.sign(this.keys.agent); // no guard signature
    try {
      const res = await server.submitTransaction(tx);
      return { rejected: false, txHash: res.hash };
    } catch (e) {
      const codes = e.response && e.response.data && e.response.data.extras
        && e.response.data.extras.result_codes;
      return { rejected: true, resultCodes: codes || String(e.message) };
    }
  }

  async accountInfo() {
    const a = await server.loadAccount(this.keys.agent.publicKey());
    return {
      agent: this.keys.agent.publicKey(),
      guard: this.keys.guard.publicKey(),
      recipient: this.keys.recipient,
      balance: a.balances.find((b) => b.asset_type === 'native')?.balance,
      thresholds: a.thresholds,
      signers: a.signers.map((s) => ({ key: s.key, weight: s.weight })),
    };
  }
}

module.exports = { Guard, server, NETWORK };
