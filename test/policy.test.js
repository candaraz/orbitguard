'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { evaluate, intentHash } = require('../src/policy');

const DEST = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const OTHER = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
const policy = {
  perTxLimit: 25, dailyCap: 60, allowlist: [DEST],
  requireMemo: true, allowedAssets: ['XLM'], duplicateWindowMs: 600000,
};
const base = { from: OTHER, to: DEST, amount: '10', asset: 'XLM', memo: 'api credits', nonce: 'n1' };
const fresh = () => ({ spentToday: 0, approvedHashes: new Map() });

test('approves a payment within policy', () => {
  const r = evaluate(policy, base, fresh());
  assert.equal(r.decision, 'APPROVE');
  assert.equal(r.hash, intentHash(base));
});
test('denies non-allowlisted destination', () => {
  assert.equal(evaluate(policy, { ...base, to: OTHER }, fresh()).code, 'NOT_ALLOWLISTED');
});
test('denies amount over per-tx limit', () => {
  assert.equal(evaluate(policy, { ...base, amount: '25.01' }, fresh()).code, 'OVER_TX_LIMIT');
});
test('denies amount that would exceed daily cap', () => {
  const s = fresh(); s.spentToday = 55;
  assert.equal(evaluate(policy, base, s).code, 'OVER_DAILY_CAP');
});
test('denies missing memo when required', () => {
  assert.equal(evaluate(policy, { ...base, memo: '' }, fresh()).code, 'MEMO_REQUIRED');
});
test('denies invalid amount and destination', () => {
  assert.equal(evaluate(policy, { ...base, amount: '-5' }, fresh()).code, 'INVALID_AMOUNT');
  assert.equal(evaluate(policy, { ...base, amount: 'abc' }, fresh()).code, 'INVALID_AMOUNT');
  assert.equal(evaluate(policy, { ...base, to: 'not-a-key' }, fresh()).code, 'INVALID_DESTINATION');
});
test('denies disallowed asset', () => {
  assert.equal(evaluate(policy, { ...base, asset: 'USDC' }, fresh()).code, 'ASSET_NOT_ALLOWED');
});
test('denies duplicate intent inside the window, allows after', () => {
  const s = fresh(); const now = 1_000_000;
  s.approvedHashes.set(intentHash(base), now);
  assert.equal(evaluate(policy, base, s, now + 1000).code, 'DUPLICATE');
  assert.equal(evaluate(policy, base, s, now + 600001).decision, 'APPROVE');
});
test('hash binds every payment field', () => {
  assert.notEqual(intentHash(base), intentHash({ ...base, amount: '11' }));
  assert.notEqual(intentHash(base), intentHash({ ...base, memo: 'other' }));
  assert.notEqual(intentHash(base), intentHash({ ...base, nonce: 'n2' }));
});
test('boundary amounts at limits approve', () => {
  assert.equal(evaluate(policy, { ...base, amount: '25' }, fresh()).decision, 'APPROVE');
  const s = fresh(); s.spentToday = 50;
  assert.equal(evaluate(policy, base, s).decision, 'APPROVE');
});
