'use strict';
/**
 * Adversarial tests for OrbitGuard hardening.
 * Uses a fake Horizon (injected) + throwaway testnet-format keypairs:
 * no network, no real funds, deterministic. Each test names the attack.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const StellarSdk = require('@stellar/stellar-sdk');
const { Guard, verifyTxMatchesIntent } = require('../src/guard');
const { intentHash } = require('../src/policy');
const { ResearchAgent, simulatedPaidApi } = require('../src/agent');

function fakeHorizon({ delayMs = 5 } = {}) {
  let seq = 1000;
  return {
    submitted: [],
    async loadAccount(pub) {
      return new StellarSdk.Account(pub, String(seq++));
    },
    async submitTransaction(tx) {
      await new Promise((r) => setTimeout(r, delayMs));
      this.submitted.push(tx);
      return { hash: tx.hash().toString('hex') };
    },
  };
}

function makeGuard(overrides = {}) {
  const agent = StellarSdk.Keypair.random();
  const guardKp = StellarSdk.Keypair.random();
  const recipient = StellarSdk.Keypair.random().publicKey();
  const horizon = overrides.horizon || fakeHorizon();
  const guard = new Guard({
    keys: { agent, guard: guardKp, recipient },
    policy: {
      perTxLimit: 25, dailyCap: 60, allowlist: [recipient],
      requireMemo: true, allowedAssets: ['XLM'], duplicateWindowMs: 600000,
    },
    auditFile: overrides.auditFile || null,
    horizon,
    now: overrides.now,
    ownerToken: overrides.ownerToken,
  });
  return { guard, agent, guardKp, recipient, horizon };
}
const intent = (to, amount, nonce) => ({
  to, amount: String(amount), asset: 'XLM', memo: 'api credits', nonce,
});

test('ATTACK concurrent payments cannot race past the daily cap', async () => {
  const { guard, recipient, horizon } = makeGuard();
  // 10 concurrent 10-XLM proposals, cap 60: exactly 6 may execute.
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) => guard.propose(intent(recipient, 10, `c${i}`))),
  );
  const approved = results.filter((r) => r.decision === 'APPROVE' && r.submitted);
  const denied = results.filter((r) => r.code === 'OVER_DAILY_CAP');
  assert.equal(approved.length, 6);
  assert.equal(denied.length, 4);
  assert.equal(horizon.submitted.length, 6);
  assert.equal(guard.state.spentToday, 60);
});

test('ATTACK duplicate/replay intent is denied inside the window', async () => {
  const { guard, recipient } = makeGuard();
  const first = await guard.propose(intent(recipient, 10, 'same-nonce'));
  const replay = await guard.propose(intent(recipient, 10, 'same-nonce'));
  assert.equal(first.decision, 'APPROVE');
  assert.equal(replay.code, 'DUPLICATE');
  // Same payment, new nonce = a new intent (judged on policy, not replay).
  const fresh = await guard.propose(intent(recipient, 10, 'new-nonce'));
  assert.equal(fresh.decision, 'APPROVE');
});

test('ATTACK daily cap resets on UTC day rollover, not local time', async () => {
  let now = Date.UTC(2026, 11, 27, 23, 59, 0);
  const { guard, recipient } = makeGuard({ now: () => now });
  for (let i = 0; i < 6; i++) await guard.propose(intent(recipient, 10, `d${i}`));
  assert.equal((await guard.propose(intent(recipient, 10, 'd6'))).code, 'OVER_DAILY_CAP');
  now = Date.UTC(2026, 11, 28, 0, 1, 0); // next UTC day, same process
  const after = await guard.propose(intent(recipient, 10, 'd7'));
  assert.equal(after.decision, 'APPROVE');
  assert.equal(guard.state.spentToday, 10);
});

test('ATTACK restart persistence: cap and duplicates survive a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitguard-'));
  const auditFile = path.join(dir, 'audit.json');
  const a = makeGuard({ auditFile });
  for (let i = 0; i < 6; i++) await a.guard.propose(intent(a.recipient, 10, `r${i}`));
  // "Restart": new Guard over the same audit file + same keys/policy.
  const b = new Guard({
    keys: a.guard.keys, policy: a.guard.policy, auditFile,
    horizon: fakeHorizon(),
  });
  assert.equal(b.state.spentToday, 60);
  assert.equal((await b.propose(intent(a.recipient, 10, 'r-new'))).code, 'OVER_DAILY_CAP');
  assert.equal((await b.propose(intent(a.recipient, 10, 'r0'))).code, 'DUPLICATE');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ATTACK unauthorized policy change is refused; owner token works', async () => {
  const locked = makeGuard();
  assert.equal(locked.guard.updatePolicy({ dailyCap: 99999 }, 'anything').ok, false);
  const { guard } = makeGuard({ ownerToken: 'owner-secret-token' });
  assert.equal(guard.updatePolicy({ dailyCap: 99999 }, 'wrong').ok, false);
  assert.equal(guard.policy.dailyCap, 60);
  assert.equal(guard.updatePolicy({ dailyCap: 80 }, 'owner-secret-token').ok, true);
  assert.equal(guard.policy.dailyCap, 80);
});

test('ATTACK transaction tampering after approval fails verification', async () => {
  const { guard, agent, recipient } = makeGuard();
  const approved = { from: agent.publicKey(), ...intent(recipient, 10, 't1') };
  const hash = intentHash(approved);
  const build = (to, amount, memoHash) => new StellarSdk.TransactionBuilder(
    new StellarSdk.Account(agent.publicKey(), '1001'),
    { fee: StellarSdk.BASE_FEE, networkPassphrase: StellarSdk.Networks.TESTNET },
  ).addOperation(StellarSdk.Operation.payment({
    destination: to, asset: StellarSdk.Asset.native(), amount: String(amount),
  })).addMemo(StellarSdk.Memo.hash(Buffer.from(memoHash, 'hex')))
    .setTimeout(120).build();

  assert.equal(verifyTxMatchesIntent(build(recipient, 10, hash), approved, hash), true);
  // Tampered amount / destination / memo: all refused.
  assert.equal(verifyTxMatchesIntent(build(recipient, 24, hash), approved, hash), false);
  const attacker = StellarSdk.Keypair.random().publicKey();
  assert.equal(verifyTxMatchesIntent(build(attacker, 10, hash), approved, hash), false);
  assert.equal(verifyTxMatchesIntent(build(recipient, 10, '00'.repeat(32)), approved, hash), false);
  // And the guard will not co-sign a tampered external tx.
  const res = await guard.coSignExternal(build(recipient, 24, hash), intent(recipient, 10, 't1'));
  assert.equal(res.signed, false);
  assert.equal(res.code, 'TX_TAMPERED');
});

test('ATTACK failed submit rolls back cap reservation', async () => {
  const horizon = fakeHorizon();
  horizon.submitTransaction = async () => { throw new Error('horizon down'); };
  const { guard, recipient } = makeGuard({ horizon });
  const r = await guard.propose(intent(recipient, 10, 'f1'));
  assert.equal(r.decision, 'ERROR');
  assert.equal(guard.state.spentToday, 0);
});

test('AGENT buys API credits through the guard; injected drain is denied', async () => {
  const { guard, recipient } = makeGuard();
  const agent = new ResearchAgent({ guard, api: simulatedPaidApi(2), recipient });
  const buy = await agent.buyCredits(5); // 10 XLM, inside policy
  assert.equal(buy.ok, true);
  assert.match(buy.resource, /credits unlocked/);
  const attacker = StellarSdk.Keypair.random().publicKey();
  const drain = await agent.injectedDrain(attacker, 500);
  assert.equal(drain.ok, true); // ok = attack blocked
  assert.equal(drain.entry.decision, 'DENY');
});

test('ATTACK rolling 1-hour cap blocks boundary burst', async () => {
  let now = Date.UTC(2026, 11, 27, 12, 0, 0);
  const { guard, recipient } = makeGuard({ now: () => now });
  guard.policy.rollingHourCap = 30;
  for (let i = 0; i < 3; i++) await guard.propose(intent(recipient, 10, `h${i}`));
  assert.equal((await guard.propose(intent(recipient, 10, 'h3'))).code, 'OVER_HOURLY_CAP');
  now += 3601000; // window slides past the burst
  assert.equal((await guard.propose(intent(recipient, 10, 'h4'))).decision, 'APPROVE');
});
