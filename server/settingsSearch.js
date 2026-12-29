// Settings in the global search: the entries of server/settingsIndex.js ranked by
// the library search's own matcher and scoring (server/search.js `rankItems`), in
// the interface's language and in English at once, so "тёмная" and "dark" both find
// the theme; a query only another language finds ("шрифт" with English set) is
// matched in that language and still named in the interface's. The other words
// of an entry (`words`, one translation key per entry) are what make "font" find
// the text size; the names in `terms` match in every language.
//
// Read by `/api/search` (the Settings group of results) and by the assistant's
// `find_setting` (server/settingsTools.js): one ranking for both.

import { readdirSync, readFileSync } from 'node:fs';
import { extractWords, findMatchRanges, prepareFields, rankPrepared } from './search.js';
import { settingRefused } from './extension.js';
import { interfaceCodeOf } from './interfaceCode.js';
import { signsStay } from './signs.js';
import { SETTINGS_INDEX, SETTINGS_PAGES, offeredEntries, settingHref } from './settingsIndex.js';

/** @typedef {import('./settingsIndex.js').SettingsIndexEntry} SettingsIndexEntry */

const LOCALES = new URL('../src/locales/', import.meta.url);
/** The weakest score a result may have, and the share of the best one it must reach. */
const MIN_SCORE = 0.5;
const WITHIN_BEST = 0.35;
/**
 * A query is read to this many characters and words: a setting's name is a few
 * words, and the fuzzy steps cost more the longer a word is (a 16,000-character
 * query once held the server for 13 s).
 */
const MAX_QUERY = 80;
const MAX_WORDS = 6;
/**
 * The share of its own score a setting brings to the search box, where it is
 * sorted with the library's results: a setting's other words score near a
 * title, and the learner's own projects and topics come first.
 */
const LIBRARY_SHARE = 0.4;
/** Scripts written without spaces between words: there, a match inside a run of letters is a word of its own. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** The translation keys a setting is shown and found by: all a locale file is read for. */
const KEYS = new Set([
    'Settings',
    ...Object.values(SETTINGS_PAGES),
    ...SETTINGS_INDEX.flatMap(e => [e.label, e.group, e.help, e.words]).filter(Boolean),
]);

/** @type {Map<string, Record<string, string>>} */
const tables = new Map();

/**
 * The base code of a language tag ("pt-BR" → "pt", "zh-TW" → "zh-Hant",
 * `interfaceCode.js`) when the app has that language, else 'en'. Only the
 * codes with a locale file pass, so the caches below, keyed by it, stay that
 * size whatever a request sends.
 */
export function baseLanguage(lang) {
    const base = interfaceCodeOf(lang);
    return knownLanguages().includes(base) ? base : 'en';
}

/** @type {string[] | null} */
let localeCodes = null;
/** The codes with a locale file (src/locales), read once. */
function knownLanguages() {
    if (!localeCodes) {
        try { localeCodes = readdirSync(LOCALES).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)); }
        catch { localeCodes = []; }
    }
    return localeCodes;
}

/** A language's translations of the settings' keys (src/locales), read once; English and an unknown language are `{}`. */
function tableOf(base) {
    if (base === 'en') return {};
    let table = tables.get(base);
    if (!table) {
        /** @type {Record<string, string>} */
        const own = {};
        try {
            const all = JSON.parse(readFileSync(new URL(`${base}.json`, LOCALES), 'utf8'));
            for (const key of KEYS) if (typeof all[key] === 'string' && all[key]) own[key] = signsStay(all[key], base);
        } catch { /* no file for this language: English */ }
        table = own;
        tables.set(base, table);
    }
    return table;
}

/** `key` in `table`, the English when it has none. */
const tr = (table, key) => (key && typeof table[key] === 'string' && table[key]) || key || '';

/** An entry's names as the interface shows them in `lang`: the screen's own, its page's, its card's and its own. */
export function settingNames(entry, lang) {
    const table = tableOf(baseLanguage(lang));
    return {
        settings: tr(table, 'Settings'), page: tr(table, SETTINGS_PAGES[entry.page]),
        group: tr(table, entry.group), title: tr(table, entry.label),
    };
}

/** The comma-separated phrases of an entry's other words, in a language and in English. */
function phrasesOf(entry, table) {
    const own = tr(table, entry.words).split(/[,،、，]/).map(s => s.trim()).filter(Boolean);
    const en = entry.words ? entry.words.split(',').map(s => s.trim()) : [];
    return [...new Set([...own, ...en, ...(entry.terms ?? [])])];
}

/** The texts one entry is matched on, by field (search.js FIELD_WEIGHTS). */
function fieldsOf(entry, table) {
    const local = Object.keys(table).length > 0;
    const page = SETTINGS_PAGES[entry.page];
    const title = tr(table, entry.label);
    const keywords = phrasesOf(entry, table).join(', ');
    const help = entry.help ? [tr(table, entry.help), local ? entry.help : ''].filter(Boolean).join(' · ') : null;
    return {
        title,
        name: local ? entry.label : null,
        keywords,
        help,
        path: [tr(table, page), tr(table, entry.group), local ? page : '', local ? entry.group : ''].filter(Boolean).join(' · '),
        key: (entry.keys ?? []).map(key => key.replace(/_/g, ' ')).join(', ') || null,
        all: [title, local ? entry.label : '', keywords, help ?? ''].filter(Boolean).join(' · '),
    };
}

/**
 * @typedef {{ item: SettingsIndexEntry, fields: Record<string, unknown>, text: string }} PreparedEntry
 * @type {Map<string, PreparedEntry[]>}
 */
const prepared = new Map();

/**
 * Russian is mostly typed without "ё" ("темный" for "тёмный"): both sides
 * are matched with "е". One letter for one, so a highlight found in the
 * folded name marks the same letters of the shown one.
 */
const fold = (text) => text.replace(/ё/g, 'е').replace(/Ё/g, 'Е');

/** The offered entries with their fields in one language, prepared once (their trigram counts are kept). */
function preparedIn(base, desktop, phone) {
    const id = `${base}|${desktop ? 'desktop' : 'web'}|${phone ? 'phone' : ''}`;
    let rows = prepared.get(id);
    if (!rows) {
        const table = tableOf(base);
        rows = offeredEntries({ desktop, phone }).map(item => {
            const texts = Object.fromEntries(Object.entries(fieldsOf(item, table)).map(([name, text]) => [name, text && fold(text)]));
            return { item, fields: prepareFields(texts), text: Object.values(texts).filter(Boolean).join(' · ').toLowerCase() };
        });
        prepared.set(id, rows);
    }
    return rows;
}

/**
 * The phrase of an entry's other words the query found, for the result's
 * second line: the one holding the most query words, each at the start of
 * one of its words ("bigger writing" shows "bigger writing", not "bigger
 * text"; "out" never shows "écouter"). Inside words only in a script
 * written without spaces.
 */
function matchedPhrase(query, entry, table) {
    const words = extractWords(query);
    const inside = NO_SPACES.test(query);
    let best = '';
    let most = 0;
    for (const phrase of phrasesOf(entry, table)) {
        const text = fold(phrase.toLowerCase());
        const n = words.filter(w => (inside ? text.includes(w) : startsWords([w], text))).length;
        if (n > most) { best = phrase; most = n; }
    }
    return best;
}

/**
 * @typedef {{
 *   type: 'setting', id: string, page: string, href: string,
 *   title: string, pageLabel: string, groupLabel: string,
 *   matchField: string, matchRanges: { start: number, end: number }[], matched: string, score: number,
 * }} SettingSearchResult
 */

/**
 * The settings a query finds, best first, in `lang`.
 * @param {string} query
 * @param {{ lang?: string, limit?: number, desktop?: boolean, phone?: boolean }} [opts]
 * @returns {SettingSearchResult[]}
 */
export function searchSettings(query, { lang = 'en', limit = 6, desktop = process.env.TERRAMENTOR_DESKTOP === '1', phone = false } = {}) {
    const q = fold(extractWords(String(query ?? '').slice(0, MAX_QUERY)).slice(0, MAX_WORDS).join(' '));
    if (!q) return [];
    const base = baseLanguage(lang);
    const table = tableOf(base);
    // What the server refuses is asked now, not kept with the prepared fields.
    const offered = new Set(offeredEntries({ desktop, phone, refused: settingRefused }));
    const rowsIn = (language) => preparedIn(language, desktop, phone).filter(row => offered.has(row.item));
    let { hits, whole } = rankIn(q, rowsIn(base));
    // A query in another language than the app's ("шрифт" with English set)
    // is matched in the language that finds it best; the results still read
    // in the app's language. A near miss here does not stop that: "motyw" is
    // a typo of Motion in English and the very word for Theme in Polish, and
    // a language holding the words as typed wins over a typo in this one.
    // Typos are forgiven in the app's language only: across two dozen others
    // some word is always one letter off ("banana" and Czech "barva").
    let found = table;
    if (!whole && (q.length >= 3 || NO_SPACES.test(q))) {
        for (const other of otherLanguages(base)) {
            const rows = rowsIn(other);
            const these = shortWordsWhole(q, rankIn(q, rows), rows);
            if (!these.hits.length || !these.whole) continue;
            const better = these.whole !== whole ? these.whole : (these.hits[0].score > (hits[0]?.score ?? 0));
            if (better) { ({ hits, whole } = these); found = tableOf(other); }
        }
    }
    return hits.slice(0, limit).map(({ item: entry, score, field }) => {
        const title = tr(table, entry.label);
        return {
            type: 'setting',
            id: entry.id,
            page: entry.page,
            href: settingHref(entry),
            title,
            pageLabel: tr(table, SETTINGS_PAGES[entry.page]),
            groupLabel: tr(table, entry.group),
            matchField: field,
            matchRanges: findMatchRanges(q, fold(title)),
            matched: field === 'keywords' || field === 'all' ? matchedPhrase(q, entry, found) : '',
            score: score * LIBRARY_SHARE,
        };
    });
}

/**
 * The entries a query finds among prepared ones, best first: every match is
 * ranked, then filtered, so a limit never cuts a good row before a poor one.
 * `whole` says the words were found as typed, not only as near misses.
 * @param {string} query
 * @param {PreparedEntry[]} rows
 * @returns {{ hits: ReturnType<typeof rankPrepared>, whole: boolean }}
 */
function rankIn(query, rows) {
    const ranked = rankPrepared(query, rows, rows.length);
    // A near miss on a short name ("password" ~ "Word spacing") is noise beside
    // a real hit: a row stays when it is a fair match on its own AND within
    // reach of the best one.
    const best = ranked[0]?.score ?? 0;
    const fair = ranked.filter(h => h.score >= MIN_SCORE && h.score >= best * WITHIN_BEST);
    // A word found only inside another ("тема" in "математики") is dropped
    // when some row has it as a word of its own; alone, it still counts. Not in
    // a script written without spaces, where every word sits inside a run.
    if (NO_SPACES.test(query)) return { hits: fair, whole: fair.length > 0 };
    const words = extractWords(query);
    const textOf = new Map(rows.map(r => [r.item, r.text]));
    const whole = fair.map(h => startsWords(words, textOf.get(h.item) ?? ''));
    if (whole.some(Boolean)) return { hits: fair.filter((_, i) => whole[i]), whole: true };
    // No row holds the words as they are: a typo stays ("thme", "pasword"), a
    // longer word that only begins like a setting's does not ("photosynthesis"
    // is a study word, not Photos).
    return { hits: fair.filter(h => nearWords(words, textOf.get(h.item) ?? '')), whole: false };
}

/**
 * A short Latin word begins some word of nearly every language ("war" is
 * Indonesian "warna", "sun" Turkish "sunucu"), so in a language that is not the
 * interface's it must BE a word there, not only begin one.
 */
function shortWordsWhole(query, found, rows) {
    const short = extractWords(query).filter(w => w.length <= 4 && /^\p{Script=Latin}+$/u.test(w));
    if (!short.length) return found;
    const textOf = new Map(rows.map(r => [r.item, r.text]));
    const hits = found.hits.filter(h => {
        const theirs = new Set((textOf.get(h.item) ?? '').split(/[^\p{L}\p{M}\p{N}]+/u));
        return short.every(w => theirs.has(w));
    });
    return { hits, whole: found.whole && hits.length > 0 };
}

/**
 * Whether every word of the query has a near word in `text`: one that begins
 * with the same two letters and is about as long (a typo), or one that holds it
 * (a part of a compound, "größe" in "schriftgröße").
 */
function nearWords(words, text) {
    const theirs = text.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
    return words.every(w => theirs.some(t => (w.length >= 4 && t.includes(w))
        || (t.slice(0, 2) === w.slice(0, 2) && Math.abs(t.length - w.length) <= Math.max(2, Math.floor(w.length * 0.3)))));
}

/** Whether every word of the query starts a word of `text`. */
function startsWords(words, text) {
    return words.every(w => {
        for (let i = text.indexOf(w); i !== -1; i = text.indexOf(w, i + 1)) {
            if (i === 0 || !/[\p{L}\p{M}\p{N}]/u.test(text[i - 1])) return true;
        }
        return false;
    });
}

/** Every language with a locale file, but `base` and English. */
function otherLanguages(base) {
    return knownLanguages().filter(code => code !== base && code !== 'en');
}
