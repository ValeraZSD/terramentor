// server/pageReadings.js: what is known about each scanned page of a stored PDF.
//
// A page with no text layer (or next to none) can only be read from its picture,
// which costs a model call. Each page is remembered by the file's hash, so the
// same file in the New course window, in a vault and in two courses is read
// once. Page 0 is not a page: it says the file was looked at (scannedPages.js),
// so a PDF with nothing to read is not opened again. Database only, so any
// module may import it.
//
//   unread      its picture was not sent to anything yet
//   read        `text` holds what the page says
//   blank       nothing on it
//   unreadable  a reader looked and could not read it; never any text

import db, { NOW_ISO } from './database.js';
import { pageSpans } from './sourceMap.js';

/** Fewer characters than this in a page's own text is next to none (a page number, a running head). */
export const SPARSE_CHARS = 40;

/** @typedef {'unread' | 'read' | 'blank' | 'unreadable'} PageState */
/** @typedef {{ state: PageState, text?: string | null, method?: string | null, model?: string | null }} Reading */

/** @type {Record<'looked' | 'states' | 'texts' | 'found' | 'save' | 'forget', import('better-sqlite3').Statement<any[], any>> | null} */
let stmts = null;
const q = () => stmts ||= {
    looked: db.prepare('SELECT 1 FROM page_readings WHERE file_hash = ? AND page = 0'),
    states: db.prepare('SELECT page, state, method FROM page_readings WHERE file_hash = ? AND page > 0 ORDER BY page'),
    texts: db.prepare("SELECT page, text FROM page_readings WHERE file_hash = ? AND state = 'read'"),
    found: db.prepare("INSERT OR IGNORE INTO page_readings (file_hash, page, state) VALUES (?, ?, 'unread')"),
    save: db.prepare(`UPDATE page_readings SET state = ?, text = ?, method = ?, model = ?, read_at = ${NOW_ISO} WHERE file_hash = ? AND page = ?`),
    forget: db.prepare('DELETE FROM page_readings WHERE file_hash = ?'),
};

/** @param {string} hash */
export const lookedAt = (hash) => !!q().looked.get(hash);

/** The pages of a PDF whose own text is next to none, from its page marks.
 *  @param {string | null | undefined} text */
export function sparsePages(text) {
    const s = String(text || '');
    return pageSpans(s)
        .map(({ page, start, end }) => ({ page, chars: s.slice(start, end).replace(/\s/g, '').length }))
        .filter(p => p.chars < SPARSE_CHARS);
}

/** Record a look: `pages` have a picture and next to no text. Pages known already keep their state.
 *  @param {string} hash @param {number[]} pages */
export function foundPages(hash, pages) {
    db.transaction(() => { for (const page of [0, ...pages]) q().found.run(hash, page); })();
}

/** @param {string} hash @param {number} page @param {Reading} reading */
export function saveReading(hash, page, { state, text = null, method = null, model = null }) {
    q().save.run(state, state === 'read' ? text : null, method, model, hash, page);
}

/** Take over pages that were read elsewhere (another computer of the learner's, the
 *  maker of an imported course) from a text that says more than the file's own
 *  does, so nobody pays for them again. `pages`: those next to empty in the file.
 *  @param {string} hash @param {string | null | undefined} text @param {number[]} pages
 *  @returns {number} how many pages it took */
export function adoptReadings(hash, text, pages) {
    const s = String(text || '');
    const empty = new Set(pages);
    const read = new Set(pageStates(hash)?.read);
    const said = pageSpans(s).filter(p => empty.has(p.page) && !read.has(p.page))
        .map(p => ({ page: p.page, text: s.slice(p.start, p.end).trim() }))
        .filter(p => p.text.replace(/\s/g, '').length >= SPARSE_CHARS);
    db.transaction(() => {
        for (const { page, text: words } of said) {
            q().found.run(hash, page);
            saveReading(hash, page, { state: 'read', text: words });
        }
    })();
    return said.length;
}

/** Counts and page numbers by state; null for a file with no page to read.
 *  @param {string | null | undefined} hash */
export function pageStates(hash) {
    /** @type {{ page: number, state: PageState, method: string | null }[]} */
    const rows = hash ? q().states.all(hash) : [];
    if (!rows.length) return null;
    const of = (/** @type {PageState} */ state, /** @type {string} */ method = '') => rows.filter(r => r.state === state && (!method || r.method === method)).map(r => r.page);
    return {
        pages: rows.length, unread: of('unread'), read: of('read'), blank: of('blank'),
        unreadable: of('unreadable'),
        // The English reader gave up on these; a model that sees has not looked yet.
        ocrOnly: of('unreadable', 'ocr'),
    };
}

/** A PDF's text with every page read from its picture put in its place, between
 *  the page marks a topic finds its pages by. The same readings twice change nothing.
 *  @param {string | null | undefined} text @param {string | null | undefined} hash */
export function withReadings(text, hash) {
    /** @type {{ page: number, text: string }[]} */
    const rows = hash ? q().texts.all(hash) : [];
    const read = new Map(rows.map(r => [r.page, r.text]));
    const s = String(text || '');
    if (!read.size) return s;
    let out = '';
    let at = 0;
    for (const { page, start, end } of pageSpans(s)) {
        if (read.has(page)) out += `${s.slice(at, start)}${start ? '\n\n' : ''}${read.get(page)}\n`;
        else out += s.slice(at, end);
        at = end;
    }
    return out + s.slice(at);
}

/** The file is gone, and what its pages said goes with it. @param {string} hash */
export function forgetReadings(hash) {
    q().forget.run(hash);
}
