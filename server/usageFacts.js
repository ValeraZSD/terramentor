// What one model call used, as the provider reported it, in words the
// activity log (server/activityLog.js) may carry: numbers and a currency.
// No import here touches the database.

/** Wires whose usage block documents `cost` and its unit. OpenRouter sends it
 *  on every response, streamed or not, in its credits, which are US dollars. */
const COST_IN_USD = new Set(['openrouter']);

const count = (n) => (Number.isInteger(n) && n >= 0 ? n : null);

/** A dollar amount as the provider gave it, without float noise; under 1e-10 it is written as an exponent. */
function dollars(cost) {
    if (cost === 0) return '0';
    const text = cost.toFixed(10).replace(/0+$/, '').replace(/\.$/, '');
    return text === '0' ? cost.toExponential(1) : text;
}

/**
 * `1500 in · 230 out · USD 0.0123` from an OpenAI-shaped usage block, or ''.
 *
 * Tokens from any endpoint that sends them. A cost only from a wire listed in
 * COST_IN_USD, and only a number the provider sent: the app keeps no price
 * table, so a call it was not told the price of carries no price.
 *
 * @param {object|null} usage the response's `usage`
 * @param {string} wire       aiWire.js `wireOf(settings)`
 */
export function usageFacts(usage, wire) {
    if (!usage || typeof usage !== 'object') return '';
    const bits = [];
    const inTokens = count(usage.prompt_tokens), outTokens = count(usage.completion_tokens);
    if (inTokens != null && outTokens != null) bits.push(`${inTokens} in`, `${outTokens} out`);
    const cost = usage.cost;
    if (COST_IN_USD.has(wire) && typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) bits.push(`USD ${dollars(cost)}`);
    return bits.join(' · ');
}
