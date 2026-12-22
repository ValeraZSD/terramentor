// Answering from the live web, only when the learner has asked for it.
//
// Off until turned on: SECURITY.md says learner data never leaves the machine,
// and a chat question is more personal than a topic title, so it is a setting
// (`ai_web_search`, `off` or `on`; `webSearchEnabled`). Off, nothing here opens
// a socket. The model writes the query (server/aiTools.js), so what was typed
// into a search engine is written into the answer the learner keeps.
//
// Results are sources, not answers: numbered into the same block as the vault's
// chunks (server/citations.js) and cited the same way, so a web claim is
// clickable and never looks like the model's own knowledge.
//
// Kept thin: one query, the top few results, the text of the best one or two
// pages.

import db from './database.js';
import { webSearch, fetchPageContent } from './ai.js';

/** How many search results are offered to the model at all. */
const MAX_RESULTS = 4;
/** How many of those get their page fetched and read (the expensive half). */
const MAX_PAGES = 2;
/** Characters kept per page. A local model's context is the binding constraint. */
const PAGE_CHARS = 1500;

/**
 * Is web answering switched on? Only the literal `on` opens a socket; anything
 * else, and any error, is off, because this setting backs a sentence in
 * SECURITY.md and fails closed.
 *
 * One switch, not a mode: the model writes the query (server/aiTools.js) and
 * decides mid-answer whether to look something up, so "ask each time" and
 * "whenever it helps" would be the same behaviour.
 *
 * The migration in server/database.js fails closed too: `auto` becomes `on`,
 * `ask`/`true` become `off`.
 */
export function webSearchEnabled() {
    try {
        return db.prepare('SELECT value FROM settings WHERE key = ?').get('ai_web_search')?.value === 'on';
    } catch {
        return false;
    }
}

let timesTurnedOff = 0;
/** The settings writer says the switch was turned off (server/routes/settings.js). */
export function webSearchTurnedOff() { timesTurnedOff++; }

/**
 * Leave to ask the web, for one lookup: asked again before each request, it
 * holds only while the switch has stayed on since. Turned off and on again, a
 * request that was still waiting stays unsent.
 */
export function webSearchLeave() {
    const then = timesTurnedOff;
    return () => timesTurnedOff === then && webSearchEnabled();
}

/**
 * Search the web for one turn and return citable sources.
 *
 * Never throws: a dead network, a blocked host or a changed search page is a turn with fewer
 * sources. The shape matches what `formatSourceContext` takes, so web and vault sources are one
 * numbered list.
 *
 * `failed` separates a search that ran and found nothing from an engine that refused or could
 * not be reached (DuckDuckGo throttles by IP: a 202 with an empty body).
 *
 * @returns {Promise<{items: {title: string, content: string, url: string}[], failed: boolean}>}
 */
export async function searchWebSources(query, { maxResults = MAX_RESULTS } = {}) {
    const q = String(query || '').trim();
    if (!q || !webSearchEnabled()) return { items: [], failed: false };

    let found = [];
    let failed = false;
    try {
        const res = await webSearch(q, maxResults);
        found = res?.success ? res.results : [];
        // Sources that were ASKED and could not answer at all — a rejected
        // fetch, a throttled endpoint — count as an engine that refused, not
        // as an answer of zero.
        failed = !found.length && (res?.sourceErrors ?? 0) > 0;
    } catch (e) {
        console.error('[web] search failed:', e.message);
        return { items: [], failed: true };
    }
    if (!found.length) return { items: [], failed };

    // A snippet is enough to cite but rarely to answer from, so the top few
    // pages are read in full; the rest keep their snippet.
    //
    // A result that arrived with its text (`text`, server/searchBackends.js)
    // skips its fetch, saving a round trip and the MAX_PAGES budget a thin
    // snippet needs.
    const textReady = new Map();
    const toFetch = [];
    found.forEach((r, i) => {
        const text = typeof r.text === 'string' ? r.text.trim() : '';
        if (text.length >= 200) textReady.set(i, text);
        else toFetch.push(i);
    });
    const fetched = await Promise.allSettled(
        toFetch.slice(0, MAX_PAGES).map(i => fetchPageContent(found[i].url, PAGE_CHARS)),
    );
    const pageByIndex = new Map(toFetch.slice(0, MAX_PAGES).map((foundIndex, k) => [foundIndex, fetched[k]]));

    return {
        items: found.map((r, i) => {
            const settled = pageByIndex.get(i);
            const page = settled?.status === 'fulfilled' ? settled.value : null;
            const body = textReady.get(i)
                || (page?.success && page.content ? page.content : String(r.description || r.snippet || '').trim());
            return {
                title: String(r.title || r.url).trim(),
                url: r.url,
                content: body || '(no readable text at this address)',
            };
        }),
        failed: false,
    };
}
