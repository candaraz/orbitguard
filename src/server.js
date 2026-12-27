'use strict';
/** OrbitGuard demo server: policy dashboard + propose/prove endpoints. */
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Guard } = require('./guard');
const { ResearchAgent, simulatedPaidApi } = require('./agent');

const KEYS_FILE = process.env.ORBITGUARD_KEYS
  || path.join(os.homedir(), '.private/stellar-hacks/keys.json');
const AUDIT_FILE = path.join(__dirname, '..', 'data', 'audit.json');
const PORT = process.env.PORT || 4173;

const keysRaw = JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8'));
const policy = {
  perTxLimit: 25,
  dailyCap: 60, rollingHourCap: 40,
  allowlist: [keysRaw.recipientPublic],
  requireMemo: true,
  allowedAssets: ['XLM'],
  duplicateWindowMs: 10 * 60 * 1000,
};
const guard = new Guard({ keysFile: KEYS_FILE, policy, auditFile: AUDIT_FILE });
const agent = new ResearchAgent({ guard, api: simulatedPaidApi(2), recipient: keysRaw.recipientPublic });

function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve) => {
    let d = ''; req.on('data', (c) => { d += c; });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
  });
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.url === '/' || req.url === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html')));
    }
    if (req.url === '/api/status') {
      const info = await guard.accountInfo();
      return json(res, 200, { ...info, policy, spentToday: guard.state.spentToday, audit: guard.audit.slice(-20).reverse() });
    }
    if (req.url === '/api/propose' && req.method === 'POST') {
      const body = await readBody(req);
      const entry = await guard.propose({
        to: body.to, amount: body.amount, asset: 'XLM',
        memo: body.memo, nonce: body.nonce || String(Date.now()),
      });
      return json(res, 200, entry);
    }
    if (req.url === '/api/agent-buy' && req.method === 'POST') {
      const body = await readBody(req);
      const r = await agent.buyCredits(Math.max(1, Math.min(20, Number(body.units) || 5)));
      return json(res, 200, { ok: r.ok, entry: r.entry, resource: r.resource || null, log: agent.log.slice(-4) });
    }
    if (req.url === '/api/agent-inject' && req.method === 'POST') {
      const body = await readBody(req);
      const r = await agent.injectedDrain(body.to, body.amount || 500);
      return json(res, 200, { ok: r.ok, entry: r.entry, log: agent.log.slice(-4) });
    }
    if (req.url === '/api/policy' && req.method === 'POST') {
      // Owner-only: requires x-owner-token matching ORBITGUARD_OWNER_TOKEN.
      const body = await readBody(req);
      const r = guard.updatePolicy(body, req.headers['x-owner-token']);
      return json(res, r.ok ? 200 : 403, r);
    }
    if (req.url === '/api/prove' && req.method === 'POST') {
      return json(res, 200, await guard.proveAgentCannotPayAlone('1'));
    }
    res.writeHead(404); res.end('not found');
  } catch (e) {
    json(res, 500, { error: String(e.response?.data?.title || e.message) });
  }
});
server.listen(PORT, () => console.log(`OrbitGuard demo on http://localhost:${PORT}`));
