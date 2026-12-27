'use strict';
/**
 * One-time testnet setup: create agent/guard/recipient accounts via
 * friendbot, then turn the agent account into a 2-of-2 multisig
 * (agent weight 1 + guard weight 1, medium/high threshold 2).
 * Secrets go to ~/.private/stellar-hacks/keys.json (mode 600) — never
 * printed, never committed. Testnet only; no real funds.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const StellarSdk = require('@stellar/stellar-sdk');

const server = new StellarSdk.Horizon.Server('https://horizon-testnet.stellar.org');
const KEYS_FILE = path.join(os.homedir(), '.private/stellar-hacks/keys.json');

async function friendbot(pub) {
  const r = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(pub)}`);
  if (!r.ok) throw new Error(`friendbot ${r.status} for ${pub}`);
  return r.json();
}

(async () => {
  if (fs.existsSync(KEYS_FILE)) {
    console.log('keys already exist, refusing to overwrite:', KEYS_FILE);
    process.exit(1);
  }
  const agent = StellarSdk.Keypair.random();
  const guard = StellarSdk.Keypair.random();
  const recipient = StellarSdk.Keypair.random();
  for (const kp of [agent, guard, recipient]) {
    const res = await friendbot(kp.publicKey());
    console.log('funded', kp.publicKey(), 'tx', res.hash);
  }
  // Agent account: add guard signer, raise thresholds so payments need both.
  const account = await server.loadAccount(agent.publicKey());
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE, networkPassphrase: StellarSdk.Networks.TESTNET,
  })
    .addOperation(StellarSdk.Operation.setOptions({
      signer: { ed25519PublicKey: guard.publicKey(), weight: 1 },
      masterWeight: 1, lowThreshold: 1, medThreshold: 2, highThreshold: 2,
    }))
    .setTimeout(120)
    .build();
  tx.sign(agent);
  const res = await server.submitTransaction(tx);
  console.log('multisig configured, tx', res.hash);

  fs.mkdirSync(path.dirname(KEYS_FILE), { recursive: true, mode: 0o700 });
  fs.writeFileSync(KEYS_FILE, JSON.stringify({
    agentSecret: agent.secret(), guardSecret: guard.secret(),
    recipientPublic: recipient.publicKey(),
    setupTx: res.hash,
  }, null, 2), { mode: 0o600 });
  console.log('agent  ', agent.publicKey());
  console.log('guard  ', guard.publicKey());
  console.log('recipient', recipient.publicKey());
  console.log('secrets saved to', KEYS_FILE, '(mode 600, not printed)');
})().catch((e) => { console.error(e.response?.data || e); process.exit(1); });
