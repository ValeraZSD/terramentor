// What a live session costs on the learner's key, from the token counts the
// engine reports after each turn (`usageMetadata`): every turn is billed for
// the whole context window again, so the cost is the sum of the turns' counts,
// each priced by kind (text, voice, pictures; thinking apart).
//
// Prices are Google's paid-tier list prices for Gemini 4 Live, USD per million
// tokens, read on `pricedAt` (https://ai.google.dev/gemini-api/docs/pricing).
// They are kept by hand: re-read the page when the model or its prices change,
// and change LIVE_HOUR_USD in src/components/settings/LabsPanel.tsx with them.
// The figure is what the key would be charged at those prices; a discount, a
// free allowance or a cache Google applies is not known here, so the page
// calls it "about".

export const LIVE_PRICE = Object.freeze({
    model: 'gemini-4-live',
    pricedAt: '2026-12-19',
    /** Input, by the modality Google names. */
    in: Object.freeze({ TEXT: 0.75, AUDIO: 3, IMAGE: 1, VIDEO: 1, DOCUMENT: 0.75 }),
    /** Output, by modality. */
    out: Object.freeze({ TEXT: 4.5, AUDIO: 12 }),
    /** Thinking is billed as text output. */
    thoughts: 4.5,
});

/** A kind the table does not know is priced at the dearest of its side, so a new kind never reads low. */
const DEAREST_IN = Math.max(...Object.values(LIVE_PRICE.in));
const DEAREST_OUT = Math.max(...Object.values(LIVE_PRICE.out));

/** @typedef {{ in: Record<string, number>, out: Record<string, number>, thoughts: number, usd: number }} LiveUsage */

/** @returns {LiveUsage} */
export const emptyUsage = () => ({ in: {}, out: {}, thoughts: 0, usd: 0 });

/** A count as given, or 0 when it is not a whole number of tokens. @param {unknown} v */
const tokens = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
/** @param {unknown} v */
const details = (v) => (Array.isArray(v) ? v : []);

/**
 * Adds one turn's `usageMetadata` to `totals` and returns what that turn cost
 * in USD. The prompt's per-kind details can leave part of the prompt unnamed
 * (the tool declarations, it seems); that rest is priced as text.
 * @param {LiveUsage} totals @param {any} usage
 */
export function addUsage(totals, usage) {
    if (!usage || typeof usage !== 'object') return 0;
    let usd = 0;
    const add = (/** @type {'in' | 'out'} */ side, /** @type {string} */ kind, /** @type {number} */ n) => {
        if (!n) return;
        const table = /** @type {Record<string, number>} */ (LIVE_PRICE[side]);
        // Google names kinds in capitals; anything else (an inherited name like `constructor`) is an unknown kind.
        const k = /^[A-Z_]{1,32}$/.test(kind) ? kind : 'UNKNOWN';
        totals[side][k] = (totals[side][k] || 0) + n;
        usd += n * (Object.hasOwn(table, k) ? table[k] : side === 'in' ? DEAREST_IN : DEAREST_OUT) / 1e6;
    };
    let named = 0;
    for (const d of details(usage.promptTokensDetails)) {
        const n = tokens(d?.tokenCount);
        named += n;
        add('in', String(d?.modality || 'TEXT'), n);
    }
    add('in', 'TEXT', Math.max(0, tokens(usage.promptTokenCount) - named) + tokens(usage.toolUsePromptTokenCount));
    let said = 0;
    for (const d of details(usage.responseTokensDetails)) {
        const n = tokens(d?.tokenCount);
        said += n;
        add('out', String(d?.modality || 'AUDIO'), n);
    }
    // A voice-only session answers in voice: counts with no details are priced as voice.
    add('out', 'AUDIO', Math.max(0, tokens(usage.responseTokenCount) - said));
    const thought = tokens(usage.thoughtsTokenCount);
    totals.thoughts += thought;
    usd += thought * LIVE_PRICE.thoughts / 1e6;
    totals.usd += usd;
    return usd;
}
