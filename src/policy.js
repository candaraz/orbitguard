'use strict';
/**
 * OrbitGuard policy engine — pure, deterministic, no I/O.
 * A payment intent from an AI agent is judged against the owner's policy.
 * The guard co-signs ONLY on APPROVE; on Stellar the agent account's
 * medium threshold is 2 (agent weight 1 + guard weight 1), so a DENY
 * means the payment cannot execute at all — enforcement is on-chain.
 */
const crypto = require('node:crypto');

const REASONS = {
  OK: 'within policy',
  INVALID_AMOUNT: 'amount must be a positive number',
  INVALID_DESTINATION: 'destination must be a valid Stellar public key',
  NOT_ALLOWLISTED: 'destination is not on the allowlist',
  OVER_TX_LIMIT: 'amount exceeds the per-transaction limit',
  OVER_DAILY_CAP: 'amount would exceed the daily cap',
  OVER_HOURLY_CAP: 'amount would exceed the rolling 1-hour cap',
  MEMO_REQUIRED: 'a memo is required by policy',
  DUPLICATE: 'an identical intent was already approved in the window',
  ASSET_NOT_ALLOWED: 'asset is not allowed by policy',
};

function isStellarPublicKey(s) {
  return typeof s === 'string' && /^G[A-Z2-7]{55}$/.test(s);
}

/** Canonical hash of an intent — binds approval to exact payment fields. */
function intentHash(intent) {
  const canonical = [
    intent.from, intent.to, String(intent.amount), intent.asset || 'XLM',
    intent.memo || '', intent.nonce || '',
  ].join('|');
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * @param {object} policy {perTxLimit, dailyCap, allowlist[], requireMemo, allowedAssets[], duplicateWindowMs}
 * @param {object} intent {from,to,amount,asset,memo,nonce}
 * @param {object} state  {spentToday:number, approvedHashes:Map<string,number>} hash->timestamp
 * @param {number} now    epoch ms
 * @returns {{decision:'APPROVE'|'DENY', code:string, reason:string, hash:string}}
 */
function evaluate(policy, intent, state, now = Date.now()) {
  const hash = intentHash(intent);
  const deny = (code) => ({ decision: 'DENY', code, reason: REASONS[code], hash });

  const amount = Number(intent.amount);
  if (!Number.isFinite(amount) || amount <= 0) return deny('INVALID_AMOUNT');
  if (!isStellarPublicKey(intent.to)) return deny('INVALID_DESTINATION');
  const asset = intent.asset || 'XLM';
  if (policy.allowedAssets && !policy.allowedAssets.includes(asset)) return deny('ASSET_NOT_ALLOWED');
  if (policy.allowlist && policy.allowlist.length > 0 && !policy.allowlist.includes(intent.to)) {
    return deny('NOT_ALLOWLISTED');
  }
  const windowMs = policy.duplicateWindowMs ?? 10 * 60 * 1000;
  const seenAt = state.approvedHashes && state.approvedHashes.get(hash);
  if (seenAt !== undefined && now - seenAt < windowMs) return deny('DUPLICATE');
  if (amount > policy.perTxLimit) return deny('OVER_TX_LIMIT');
  if ((state.spentToday || 0) + amount > policy.dailyCap) return deny('OVER_DAILY_CAP');
  if (policy.rollingHourCap) {
    const hourAgo = now - 3600000;
    const spentHour = (state.approvedEvents || [])
      .filter((e) => e.ts > hourAgo).reduce((a, e) => a + Number(e.amount), 0);
    if (spentHour + amount > policy.rollingHourCap) return deny('OVER_HOURLY_CAP');
  }
  if (policy.requireMemo && !(intent.memo && String(intent.memo).trim())) return deny('MEMO_REQUIRED');

  return { decision: 'APPROVE', code: 'OK', reason: REASONS.OK, hash };
}

module.exports = { evaluate, intentHash, isStellarPublicKey, REASONS };
