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

/** Gemini Live 1, the engine of a spoken talk (server/talk/): the same list prices, and what the
 *  engine still had cached from the turn before at a twentieth of them. From 12 January 2027 Google
 *  bills writing to the cache at 1.25 times the input price on its Gemini 4 models: read the page
 *  again then (https://ai.google.dev/gemini-api/docs/caching). */
export const LIVE_1_PRICE = Object.freeze({
    ...LIVE_PRICE,
    model: 'gemini-live-1',
    pricedAt: '2026-12-23',
    cached: Object.freeze({ TEXT: 0.0375, AUDIO: 0.15, IMAGE: 0.05, VIDEO: 0.05, DOCUMENT: 0.0375 }),
});

/** The model that finds a mark's place and draws sketches (server/live/locate.js), a plain request each:
 *  pictures and words in at one price, everything out, thinking included, at another. */
export const FINDER_PRICE = Object.freeze({ model: 'gemini-4-hydrogen', pricedAt: '2026-12-28', in: 1.5, out: 7.5 });

/** @typedef {{ model: string, pricedAt: string, in: Readonly<Record<string, number>>, out: Readonly<Record<string, number>>, thoughts: number, cached?: Readonly<Record<string, number>> }} LivePrice */

/** A kind the table does not know is priced at the dearest of its side, so a new kind never reads low. */
const dearest = (/** @type {Readonly<Record<string, number>>} */ table) => Math.max(...Object.values(table));

/** `cached` counts the part of `in` the engine read from its cache.
 *  `finder`: what finding marks and sketching took, once anything was looked for.
 *  @typedef {{ in: Record<string, number>, cached: Record<string, number>, out: Record<string, number>, thoughts: number, usd: number, finder?: { calls: number, in: number, out: number, usd: number } }} LiveUsage */

/** @returns {LiveUsage} */
export const emptyUsage = () => ({ in: {}, cached: {}, out: {}, thoughts: 0, usd: 0 });

/** A count as given, or 0 when it is not a whole number of tokens. @param {unknown} v */
const tokens = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
/** @param {unknown} v */
const details = (v) => (Array.isArray(v) ? v : []);

/**
 * Adds one turn's `usageMetadata` to `totals` and returns what that turn cost
 * in USD. The prompt's per-kind details can leave part of the prompt unnamed
 * (the tool declarations, it seems); that rest is priced as text.
 * Cached tokens are part of the prompt's count: each takes its kind's discount
 * off, where the table has one, and never more of them than the kind had.
 * @param {LiveUsage} totals @param {any} usage @param {LivePrice} [price]
 */
export function addUsage(totals, usage, price = LIVE_PRICE) {
    if (!usage || typeof usage !== 'object') return 0;
    let usd = 0;
    /** @type {Record<string, number>} */
    const prompt = {};
    // Google names kinds in capitals; anything else (an inherited name like `constructor`) is an unknown kind.
    const known = (/** @type {string} */ kind) => (/^[A-Z_]{1,32}$/.test(kind) ? kind : 'UNKNOWN');
    const add = (/** @type {'in' | 'out'} */ side, /** @type {string} */ kind, /** @type {number} */ n) => {
        if (!n) return;
        const table = price[side];
        const k = known(kind);
        totals[side][k] = (totals[side][k] || 0) + n;
        if (side === 'in') prompt[k] = (prompt[k] || 0) + n;
        usd += n * (Object.hasOwn(table, k) ? table[k] : dearest(table)) / 1e6;
    };
    let named = 0;
    for (const d of details(usage.promptTokensDetails)) {
        const n = tokens(d?.tokenCount);
        named += n;
        add('in', String(d?.modality || 'TEXT'), n);
    }
    add('in', 'TEXT', Math.max(0, tokens(usage.promptTokenCount) - named) + tokens(usage.toolUsePromptTokenCount));
    const discount = price.cached;
    if (discount) {
        const hit = (/** @type {string} */ kind, /** @type {number} */ n) => {
            const k = known(kind);
            if (!Object.hasOwn(discount, k)) return;
            const from = Math.min(n, prompt[k] || 0);
            if (!from) return;
            prompt[k] -= from;
            totals.cached[k] = (totals.cached[k] || 0) + from;
            usd -= from * (price.in[k] - discount[k]) / 1e6;
        };
        let told = 0;
        for (const d of details(usage.cacheTokensDetails)) {
            const n = tokens(d?.tokenCount);
            told += n;
            hit(String(d?.modality || 'TEXT'), n);
        }
        // Cached tokens of no named kind are taken as text, the kind with the least to save.
        hit('TEXT', Math.max(0, tokens(usage.cachedContentTokenCount) - told));
    }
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
    usd += thought * price.thoughts / 1e6;
    totals.usd += usd;
    return usd;
}

/** Takes `part` out of `totals` again: a guess the engine's own count takes the place of. @param {LiveUsage} totals @param {LiveUsage} part */
export function takeBack(totals, part) {
    for (const side of /** @type {const} */ (['in', 'cached', 'out'])) for (const [k, n] of Object.entries(part[side])) totals[side][k] -= n;
    totals.thoughts -= part.thoughts;
    totals.usd -= part.usd;
}

/** Adds one request to the finder to `totals`. @param {LiveUsage} totals @param {any} u its `usageMetadata` */
export function addFinderUsage(totals, u) {
    const f = (totals.finder ??= { calls: 0, in: 0, out: 0, usd: 0 });
    const read = tokens(u?.promptTokenCount), wrote = tokens(u?.candidatesTokenCount) + tokens(u?.thoughtsTokenCount);
    const usd = (read * FINDER_PRICE.in + wrote * FINDER_PRICE.out) / 1e6;
    f.calls++; f.in += read; f.out += wrote; f.usd += usd;
    totals.usd += usd;
}
