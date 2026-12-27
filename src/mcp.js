'use strict';
/**
 * OrbitGuard MCP server (stdio, zero dependencies).
 * Exposes the guard to AI agents over Model Context Protocol:
 *  - orbitguard_check_policy: judge an intent without paying
 *  - orbitguard_buy_api_credits: x402-style purchase routed via guard
 *  - orbitguard_audit: recent verdicts
 * The agent never sees signing keys; co-signing stays in the guard.
 * Run: node src/mcp.js  (testnet keys from ~/.private/stellar-hacks/)
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { Guard } = require('./guard');
const { evaluate } = require('./policy');
const { ResearchAgent, simulatedPaidApi } = require('./agent');

const KEYS_FILE = process.env.ORBITGUARD_KEYS
  || path.join(os.homedir(), '.private/stellar-hacks/keys.json');
const keysRaw = JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8'));
const policy = {
  perTxLimit: 25, dailyCap: 60, rollingHourCap: 40,
  allowlist: [keysRaw.recipientPublic], requireMemo: true,
  allowedAssets: ['XLM'], duplicateWindowMs: 10 * 60 * 1000,
};
const guard = new Guard({
  keysFile: KEYS_FILE, policy,
  auditFile: path.join(__dirname, '..', 'data', 'audit.json'),
});
const agent = new ResearchAgent({ guard, api: simulatedPaidApi(2), recipient: keysRaw.recipientPublic });

const TOOLS = [
  {
    name: 'orbitguard_check_policy',
    description: 'Judge a payment intent against owner policy without paying. Returns APPROVE/DENY with reason code.',
    inputSchema: { type: 'object', properties: {
      to: { type: 'string' }, amount: { type: 'string' }, memo: { type: 'string' },
    }, required: ['to', 'amount'] },
  },
  {
    name: 'orbitguard_buy_api_credits',
    description: 'Buy API credits (simulated x402 paid API) paying through OrbitGuard co-signer on Stellar testnet.',
    inputSchema: { type: 'object', properties: { units: { type: 'number' } } },
  },
  {
    name: 'orbitguard_audit',
    description: 'Recent guard verdicts (approve/deny, reason, tx hash).',
    inputSchema: { type: 'object', properties: {} },
  },
];

async function callTool(name, args = {}) {
  if (name === 'orbitguard_check_policy') {
    guard._rollDay();
    return evaluate(policy, {
      from: guard.keys.agent.publicKey(), to: args.to,
      amount: args.amount, asset: 'XLM', memo: args.memo || '',
      nonce: `check-${Date.now()}`,
    }, guard.state);
  }
  if (name === 'orbitguard_buy_api_credits') {
    const r = await agent.buyCredits(Math.max(1, Math.min(20, Number(args.units) || 5)));
    return { ok: r.ok, decision: r.entry.decision, code: r.entry.code, txHash: r.entry.txHash, resource: r.resource || null };
  }
  if (name === 'orbitguard_audit') return guard.audit.slice(-10).reverse();
  throw new Error(`unknown tool ${name}`);
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
  try {
    if (msg.method === 'initialize') {
      reply({ protocolVersion: '2024-11-05', capabilities: { tools: {} },
        serverInfo: { name: 'orbitguard', version: '1.1.0' } });
    } else if (msg.method === 'tools/list') {
      reply({ tools: TOOLS });
    } else if (msg.method === 'tools/call') {
      const out = await callTool(msg.params.name, msg.params.arguments);
      reply({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] });
    } else if (msg.id !== undefined) {
      reply({});
    }
  } catch (e) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id,
      error: { code: -32000, message: String(e.message) } }) + '\n');
  }
});
