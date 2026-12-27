'use strict';
/** End-to-end testnet demo producing verifiable evidence (EVIDENCE.md). */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Guard } = require('../src/guard');

const KEYS = path.join(os.homedir(), '.private/stellar-hacks/keys.json');
const raw = JSON.parse(fs.readFileSync(KEYS, 'utf8'));
const guard = new Guard({
  keysFile: KEYS,
  policy: {
    perTxLimit: 25, dailyCap: 60, allowlist: [raw.recipientPublic],
    requireMemo: true, allowedAssets: ['XLM'], duplicateWindowMs: 600000,
  },
  auditFile: path.join(__dirname, '..', 'data', 'audit.json'),
});

(async () => {
  const out = [];
  const info = await guard.accountInfo();
  out.push(`Agent: ${info.agent}\nGuard: ${info.guard}\nRecipient: ${info.recipient}`);
  out.push(`Thresholds: ${JSON.stringify(info.thresholds)} Signers: ${JSON.stringify(info.signers)}`);
  out.push(`Multisig setup tx: ${raw.setupTx}`);

  const ok = await guard.propose({ to: raw.recipientPublic, amount: '10', memo: 'api credits for research agent', nonce: 'demo-' + Date.now() });
  out.push(`APPROVED payment: decision=${ok.decision} tx=${ok.txHash} intentHash=${ok.hash}`);

  const over = await guard.propose({ to: raw.recipientPublic, amount: '100', memo: 'big spend', nonce: 'demo-over-' + Date.now() });
  out.push(`DENIED over-limit: decision=${over.decision} code=${over.code} submitted=${over.submitted}`);

  const stranger = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
  const notAllowed = await guard.propose({ to: stranger, amount: '5', memo: 'pay stranger', nonce: 'demo-na-' + Date.now() });
  out.push(`DENIED allowlist: decision=${notAllowed.decision} code=${notAllowed.code} submitted=${notAllowed.submitted}`);

  const proof = await guard.proveAgentCannotPayAlone('1');
  out.push(`Agent-only payment proof: rejected=${proof.rejected} resultCodes=${JSON.stringify(proof.resultCodes)}`);

  const text = out.join('\n');
  console.log(text);
  fs.writeFileSync(path.join(__dirname, '..', 'docs', 'evidence-run.txt'), text + '\n');
})().catch((e) => { console.error(e.response?.data || e); process.exit(1); });
