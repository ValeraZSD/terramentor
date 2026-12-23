// server/pictureSources.js — pictures a learner looks for, from the archives the app may ask.
//
// One interface, so a second archive is one more entry in `SOURCES` and nothing
// else changes: the routes, the page and the credit line know only this file.
//
//   { id, name, host, search(words, ask), download(candidate, ask) }
//
// `search` answers candidates that are already allowed here: a free licence,
// an author where the licence asks for one, a page to link to. A source that
// cannot tell the licence of each picture has no place in the list.
//
// ## What leaves this computer
//
// The words in the search field, when the learner presses Search, and the
// addresses of the pictures that came back. Nothing is asked for on its own.
//
// ## What is kept
//
// Nothing, until cards are made: a found picture waits in memory. The page
// sends its credit back with the cards, and it is held to the archive's rules
// again there (`checkedCredit`): the memory may be gone by then, and an hour of
// covering is not lost for it.

import { randomUUID } from 'node:crypto';
import { downloadPhoto, licenceLink, searchCommons } from './topicPhotos.js';
import { FREE_PHOTO_LICENCE, NOT_FREE } from './curriculumSchema.js';
import { pictureCredit } from './pictureCovers.js';
import { statusError } from './clientError.js';

const commons = {
    id: 'commons',
    name: 'Wikimedia Commons',
    host: 'commons.wikimedia.org',
    // Diagrams come in many sizes of label; twenty asked leave about a dozen after the licence rules.
    search: (words, ask) => searchCommons(words, { ...ask, results: 20, shown: 20 }),
    download: downloadPhoto,
};

export const SOURCES = [commons];

/** Pictures one search shows. */
export const PICTURES_SHOWN = 12;
const WORDS_MAX = 120;
/** A found picture is kept in memory this long after it was last asked for. */
const KEEP_MS = 60 * 60 * 1000;
/** Downloaded pictures held at once; past it the oldest is let go, and asked for again when needed. */
const HELD_BYTES = 64 * 1024 * 1024;

const found = new Map();

function sweep(now = Date.now()) {
    let held = 0;
    for (const [id, f] of [...found].reverse()) {
        if (now - f.at > KEEP_MS) { found.delete(id); continue; }
        held += f.file?.buf.length ?? 0;
        if (held > HELD_BYTES) f.file = null;
    }
}

/** The words as an archive is sent them: no search syntax, one line. */
export function searchWords(raw) {
    return String(raw ?? '')
        .replace(/["*|<>[\]{}()~\\/^!?]/g, ' ')
        .replace(/(?:(?<=^|[^\p{L}\p{N}])[a-z]+:(?=\S))+/giu, '')
        .replace(/(^|\s)-+/g, '$1')
        .replace(/\s+/g, ' ').trim()
        .slice(0, WORDS_MAX);
}

/** "Heart diagram-de.svg" is `{ base: 'heart diagram', lang: 'de' }`: one drawing kept once per language. */
export function languageOf(title) {
    const name = String(title).replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ').trim();
    const m = name.match(/^(.{3,}?)(?:[\s-]+|\s*\()([a-z]{2,3})\)?$/);
    return m ? { base: m[1].toLowerCase(), lang: m[2] } : { base: name.toLowerCase(), lang: null };
}

/**
 * The same drawing in other languages is one picture: the course's language
 * first, then English, then the one the search liked best. A drawing whose
 * name states no language stands as itself.
 */
export function oneOfEach(list, language = 'en') {
    const best = new Map();
    const rank = (lang) => (lang === language ? 0 : lang === 'en' ? 1 : lang === null ? 2 : 3);
    for (const c of list) {
        const { base, lang } = languageOf(c.title);
        const had = best.get(base);
        if (!had) best.set(base, { c, lang });
        else if (rank(lang) < rank(had.lang)) { had.c = c; had.lang = lang; }
    }
    return [...best.values()].map(x => x.c);
}

const nameOf = (title) => String(title).replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ').trim().slice(0, 120);

const creditOf = (c) => ({ author: c.author ?? null, licence: c.licence.name, licenceUrl: c.licence.url ?? null, sourceUrl: c.source });

/** What the page is told of a found picture. */
const shown = (id, f) => ({
    id, name: nameOf(f.candidate.title), width: f.candidate.width, height: f.candidate.height,
    source: f.source.name, credit: creditOf(f.candidate),
});

const ask = (signal) => ({ signal, stats: { requests: 0, waited: 0 } });

/** The archive's trouble, not this server's: `expose` keeps the sentence, which a 5xx otherwise loses. */
const archiveError = (status, key) => Object.assign(statusError(status, key), { expose: true });
const settle = (err) => {
    if (err?.name === 'AbortError') throw err;
    if (err?.name === 'ArchiveBusy') throw archiveError(503, 'The picture archive is busy. Try again in a minute.');
    throw archiveError(502, 'Could not reach the picture archive.');
};

/** Pictures for the learner's words, from every source, best first. Throws a sentence to show. */
export async function findPictures(raw, { language = 'en', signal } = {}) {
    const words = searchWords(raw);
    if (!words) throw statusError(400, 'Type what the picture should show.');
    sweep();
    const lists = await Promise.allSettled(SOURCES.map(s => s.search(words, ask(signal)).then(list => list.map(c => ({ ...c, from: s })))));
    const good = lists.filter(l => l.status === 'fulfilled').flatMap(l => l.value);
    if (!good.length) {
        const failed = lists.find(l => l.status === 'rejected');
        if (failed) settle(failed.reason);
    }
    return oneOfEach(good, language).slice(0, PICTURES_SHOWN).map(({ from, ...candidate }) => {
        const id = randomUUID();
        const f = { candidate, source: from, file: null, at: Date.now(), pending: null };
        found.set(id, f);
        return shown(id, f);
    });
}

/** A found picture's file, asked for once however many wait for it; null when it is no longer known here. */
export async function foundFile(id, { signal } = {}) {
    const f = found.get(String(id));
    if (!f) return null;
    f.at = Date.now();
    if (!f.file) {
        // One page closing its picture must not end the download another waits for, so it keeps no signal.
        f.pending ??= f.source.download(f.candidate, ask()).then(file => { f.file = file; sweep(); return file; }).finally(() => { f.pending = null; });
        try { return await f.pending; } catch (err) { if (signal?.aborted) return null; settle(err); }
    }
    return f.file;
}

/**
 * The credit of a found picture as a card keeps it: a free licence, its page on
 * an archive the app asks, an author unless the licence needs none. Null for a
 * picture of the learner's own; throws for a credit that breaks a rule.
 */
export function checkedCredit(raw) {
    const credit = pictureCredit(raw);
    if (!credit) return null;
    const free = FREE_PHOTO_LICENCE.test(credit.licence ?? '') && !NOT_FREE.test((credit.licence ?? '').replace(/-/g, ' '));
    const named = !!credit.author || /^(cc0|public domain)\b/i.test(credit.licence ?? '');
    let host = null;
    try { host = new URL(credit.sourceUrl).host; } catch { /* no page */ }
    if (!free || !named || !SOURCES.some(s => s.host === host)) throw statusError(400, 'This picture cannot be used: its licence is not known.');
    return { ...credit, licenceUrl: licenceLink(credit.licenceUrl) };
}

/** For the suite. */
export const forgetFound = () => found.clear();
