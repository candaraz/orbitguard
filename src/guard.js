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
 *
 * Hardening (post-MVP adversarial pass):
 *  - Proposals are serialized through a mutex queue and the daily-cap /
 *    duplicate reservation is taken BEFORE the async Horizon submit, so
 *    concurrent intents cannot race past the cap or double-pay.
 *  - "Today" is the UTC calendar day, recomputed on every proposal and
 *    rebuilt from the audit file on restart — no local-timezone drift,
 *    no stale in-process counter across midnight.
 *  - The guard re-verifies the built transaction (source, operation,
 *    destination, amount, asset, memo hash) against the approved intent
 *    before co-signing; any tampering aborts the co-sign.
 *  - Policy changes require the owner token (see updatePolicy); the
 *    agent-facing propose path cannot mutate policy.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const StellarSdk = require('@stellar/stellar-sdk');
const { evaluate, intentHash } = require('./policy');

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

/** UTC day key, e.g. 2026-12-27. Daily cap is defined on UTC days. */
function utcDayKey(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

/**
 * Verify a built transaction pays exactly the approved intent.
 * Returns true only if source, single payment op, destination, amount,
 * native asset and hash memo all match. Any tampering -> false.
 */
function verifyTxMatchesIntent(tx, intent, hash) {
  try {
    if (tx.source !== intent.from) return false;
    if (!Array.isArray(tx.operations) || tx.operations.length !== 1) return false;
    const op = tx.operations[0];
    if (op.type !== 'payment') return false;
    if (op.destination !== intent.to) return false;
    if (Number(op.amount) !== Number(intent.amount)) return false;
    if (!op.asset || !op.asset.isNative()) return false;
    if (!tx.memo || tx.memo.type !== 'hash') return false;
    const memoHex = Buffer.from(tx.memo.value).toString('hex');
    return memoHex === hash && hash === intentHash(intent);
  } catch {
    return false;
  }
}

class Guard {
  /**
   * @param {object} opts {keysFile|keys, policy, auditFile, horizon, now}
   *   keys/horizon/now are injectable for adversarial tests with a fake
   *   Horizon; production uses keysFile + testnet Horizon.
   */
  constructor({ keysFile, keys, policy, auditFile, horizon, now, ownerToken }) {
    this.keys = keys || loadKeys(keysFile);
    this.policy = policy;
    this.auditFile = auditFile;
    this.horizon = horizon || server;
    this.now = now || (() => Date.now());
    this.ownerToken = ownerToken || process.env.ORBITGUARD_OWNER_TOKEN || null;
    this.state = { spentToday: 0, dayKey: utcDayKey(this.now()), approvedHashes: new Map(), approvedEvents: [] };
    this.audit = [];
    this._queue = Promise.resolve();
    if (auditFile && fs.existsSync(auditFile)) {
      this.audit = JSON.parse(fs.readFileSync(auditFile, 'utf8'));
      for (const e of this.audit) {
        if (e.decision === 'APPROVE' && e.submitted) {
          this.state.approvedHashes.set(e.hash, e.ts);
          this.state.approvedEvents.push({ ts: e.ts, amount: Number(e.intent.amount) });
          if (utcDayKey(e.ts) === this.state.dayKey) {
            this.state.spentToday += Number(e.intent.amount);
          }
        }
      }
    }
  }

  /** Roll the daily counter when the UTC day changes (no restart needed). */
  _rollDay() {
    const today = utcDayKey(this.now());
    if (today !== this.state.dayKey) {
      this.state.dayKey = today;
      this.state.spentToday = 0;
      for (const e of this.audit) {
        if (e.decision === 'APPROVE' && e.submitted && utcDayKey(e.ts) === today) {
          this.state.spentToday += Number(e.intent.amount);
        }
      }
    }
  }

  record(entry) {
    this.audit.push(entry);
    if (this.auditFile) {
      fs.mkdirSync(path.dirname(this.auditFile), { recursive: true });
      // Atomic-ish write: tmp + rename, so a crash mid-write cannot
      // corrupt the audit file that restart persistence depends on.
      const tmp = `${this.auditFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.audit, null, 2));
      fs.renameSync(tmp, this.auditFile);
    }
    return entry;
  }

  /**
   * Owner-only policy change. Requires the owner token configured via
   * ORBITGUARD_OWNER_TOKEN; without one, policy is immutable at runtime.
   * The agent/propose path has no access to this.
   */
  updatePolicy(patch, token) {
    if (!this.ownerToken) return { ok: false, error: 'policy locked: no owner token configured' };
    const a = Buffer.from(String(token || ''));
    const b = Buffer.from(this.ownerToken);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, error: 'unauthorized policy change' };
    }
    const allowed = ['perTxLimit', 'dailyCap', 'rollingHourCap', 'allowlist', 'requireMemo', 'allowedAssets', 'duplicateWindowMs'];
    for (const k of allowed) if (k in patch) this.policy[k] = patch[k];
    this.record({
      ts: this.now(), intent: null, decision: 'POLICY_UPDATE',
      code: 'OWNER', reason: 'owner updated policy', hash: null,
      submitted: false, txHash: null,
    });
    return { ok: true, policy: this.policy };
  }

  /** Serialized entry point: concurrent proposals cannot race the cap. */
  propose(intent) {
    const run = () => this._propose(intent);
    const result = this._queue.then(run, run);
    this._queue = result.then(() => {}, () => {});
    return result;
  }

  async _propose(intent) {
    this._rollDay();
    const full = { ...intent, from: this.keys.agent.publicKey() };
    const verdict = evaluate(this.policy, full, this.state, this.now());
    const entry = {
      ts: this.now(), intent: full, decision: verdict.decision,
      code: verdict.code, reason: verdict.reason, hash: verdict.hash,
      submitted: false, txHash: null,
    };
    if (verdict.decision !== 'APPROVE') return this.record(entry);

    // Reserve cap + duplicate slot BEFORE any await, so even a caller
    // bypassing the queue cannot double-spend the reservation window.
    this.state.spentToday += Number(full.amount);
    this.state.approvedHashes.set(verdict.hash, entry.ts);
    this.state.approvedEvents.push({ ts: entry.ts, amount: Number(full.amount) });
    try {
      const account = await this.horizon.loadAccount(this.keys.agent.publicKey());
      const tx = new StellarSdk.TransactionBuilder(account, {
        fee: StellarSdk.BASE_FEE, networkPassphrase: NETWORK,
      })
        .addOperation(StellarSdk.Operation.payment({
          destination: full.to,
          asset: StellarSdk.Asset.native(),
          amount: String(full.amount),
        }))
        .addMemo(StellarSdk.Memo.hash(Buffer.from(verdict.hash, 'hex')))
        .setTimeout(120)
        .build();
      if (!verifyTxMatchesIntent(tx, full, verdict.hash)) {
        throw new Error('built transaction does not match approved intent; refusing to co-sign');
      }
      tx.sign(this.keys.agent);
      tx.sign(this.keys.guard);
      const res = await this.horizon.submitTransaction(tx);
      entry.submitted = true;
      entry.txHash = res.hash;
      return this.record(entry);
    } catch (e) {
      // Roll the reservation back: a failed submit must not burn the cap,
      // but keep the duplicate hash briefly so an immediate identical
      // retry is judged as a fresh intent only after the window or with
      // a new nonce — safer against accidental double-pay on retry.
      this.state.spentToday -= Number(full.amount);
      this.state.approvedEvents = this.state.approvedEvents.filter((e) => e.ts !== entry.ts);
      entry.decision = 'ERROR';
      entry.code = 'SUBMIT_FAILED';
      entry.reason = String(e.response?.data?.title || e.message);
      return this.record(entry);
    }
  }

  /**
   * Co-sign an externally built transaction ONLY if it pays exactly an
   * intent the policy approves right now. This is the tampering surface:
   * change amount/destination/memo after approval and verification fails.
   */
  async coSignExternal(tx, intent) {
    this._rollDay();
    const full = { ...intent, from: this.keys.agent.publicKey() };
    const verdict = evaluate(this.policy, full, this.state, this.now());
    if (verdict.decision !== 'APPROVE') return { signed: false, ...verdict };
    if (!verifyTxMatchesIntent(tx, full, verdict.hash)) {
      return { signed: false, decision: 'DENY', code: 'TX_TAMPERED', reason: 'transaction does not match approved intent' };
    }
    tx.sign(this.keys.guard);
    return { signed: true, ...verdict };
  }

  async proveAgentCannotPayAlone(amount = '1') {
    const account = await this.horizon.loadAccount(this.keys.agent.publicKey());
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
    tx.sign(this.keys.agent);
    try {
      const res = await this.horizon.submitTransaction(tx);
      return { rejected: false, txHash: res.hash };
    } catch (e) {
      const codes = e.response && e.response.data && e.response.data.extras
        && e.response.data.extras.result_codes;
      return { rejected: true, resultCodes: codes || String(e.message) };
    }
  }

  async accountInfo() {
    this._rollDay();
    const a = await this.horizon.loadAccount(this.keys.agent.publicKey());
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

module.exports = { Guard, server, NETWORK, verifyTxMatchesIntent, utcDayKey };
