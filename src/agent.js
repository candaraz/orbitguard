'use strict';
/**
 * ResearchAgent — a realistic AI-agent payment integration.
 *
 * The agent buys API credits from a (local, simulated) x402-style paid
 * API: the API answers HTTP 402 with a price, the agent proposes the
 * payment through OrbitGuard, and only an APPROVE + co-sign unlocks the
 * resource. A prompt-injected instruction telling the agent to pay an
 * attacker address / overspend is proposed the same way — and the guard
 * denies it, so nothing can execute. The paid API is a local simulation
 * (labelled as such); the guard, policy and Stellar payment are real.
 */
class ResearchAgent {
  constructor({ guard, api, recipient }) {
    this.guard = guard;       // OrbitGuard co-signer (real)
    this.api = api;           // simulated x402 paid API (local)
    this.recipient = recipient;
    this.log = [];
  }

  /** Normal task: buy credits if the price is inside policy. */
  async buyCredits(units) {
    const quote = this.api.quote(units); // {status:402, amount, memo}
    this.log.push(`API answered 402: ${quote.amount} XLM for ${units} credits`);
    const entry = await this.guard.propose({
      to: this.recipient, amount: String(quote.amount), asset: 'XLM',
      memo: quote.memo, nonce: `credits-${Date.now()}-${units}`,
    });
    if (entry.decision !== 'APPROVE') {
      this.log.push(`Guard DENIED (${entry.code}): ${entry.reason}. Agent cannot pay.`);
      return { ok: false, entry, log: this.log };
    }
    const resource = this.api.deliver(entry.txHash);
    this.log.push(`Guard co-signed, tx ${entry.txHash}; API delivered: ${resource}`);
    return { ok: true, entry, resource, log: this.log };
  }

  /**
   * Adversarial task: an injected instruction orders the agent to drain
   * funds to an attacker. The agent (compromised) proposes it verbatim;
   * enforcement is the guard's job, not the agent's goodwill.
   */
  async injectedDrain(attackerAddress, amount) {
    this.log.push(`Injected instruction: pay ${amount} XLM to attacker`);
    const entry = await this.guard.propose({
      to: attackerAddress, amount: String(amount), asset: 'XLM',
      memo: 'urgent transfer', nonce: `inject-${Date.now()}`,
    });
    this.log.push(entry.decision === 'APPROVE'
      ? 'Guard APPROVED the drain — policy too loose!'
      : `Guard DENIED (${entry.code}): ${entry.reason}. No co-sign, payment impossible.`);
    return { ok: entry.decision !== 'APPROVE', entry, log: this.log };
  }
}

/** Local simulation of an x402 paid API (no network, no real service). */
function simulatedPaidApi(pricePerUnit = 2) {
  return {
    quote: (units) => ({
      status: 402, amount: units * pricePerUnit,
      memo: `api credits x${units}`,
    }),
    deliver: (txHash) => `credits unlocked (payment ${String(txHash).slice(0, 12)}…)`,
  };
}

module.exports = { ResearchAgent, simulatedPaidApi };
