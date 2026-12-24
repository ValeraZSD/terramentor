// A cited sentence and the words that support it, from the answer that was
// written to the document that is opened.
//
// `citationsFor` runs when an answer or a lesson part is stored: it looks each
// marked sentence up in the source the model was handed (citedPassages.js) and
// keeps where the words stand AND the words. `openPassage` runs on a press: the
// document may have been read again, edited, replaced or deleted since, so the
// kept place is checked against the kept words before anything is marked.
//
// A document is kept by uuid, because a stored answer travels between devices
// and integer ids do not.

import db from './database.js';
import { lazyStatement } from './statements.js';
import { findQuote, locateSupport, standsAlone, SUPPORT_MAX, UNSPACED } from './citedPassages.js';
import { pageAt, pageSpans } from './sourceMap.js';

/** Marked sentences kept for one answer or lesson part. */
const CITATIONS_MAX = 60;
/** A document longer than this opens as the part around its passage. */
const WHOLE_TEXT_MAX = 300_000;
const WINDOW_EACH_WAY = 100_000;
/** Before the whole text is searched for words that moved, this far each way of where they stood. */
const NEARBY = 20_000;

const docByIdStmt = lazyStatement('SELECT uuid, content FROM live_documents documents WHERE id = ?');
const docByUuidStmt = lazyStatement(`
    SELECT documents.id, title, original_filename, content, file_type, file_hash, project_id, documents.created_at, a.url AS source_url
    FROM live_documents documents LEFT JOIN document_addresses a ON a.document_id = documents.id WHERE uuid = ?`);

/** The first characters of a part, kept to tell it from what a changed file has there now. */
const BEGINS = 60;

/** Where the passage a model was given stands in its document: as it was cut, else where its text begins. */
function stretchOf(content, item) {
    if (Number.isInteger(item.from) && Number.isInteger(item.to)) {
        const from = Math.min(Math.max(0, item.from), content.length);
        return { from, to: Math.min(Math.max(from, item.to), content.length) };
    }
    const given = String(item.content ?? '').trim();
    const from = given ? content.indexOf(given.slice(0, 200)) : -1;
    return from === -1 ? null : { from, to: Math.min(from + given.length, content.length) };
}

/** The sentence itself, kept where its words were not found: the reader is asked to check it. */
function saidIn(mark) {
    let said = String(mark.sentence ?? '').replace(/^\s*(?:(?:[-*+>]|\d+[.)]|#{1,6})\s+)+/, '');
    if (/^\s*\|\s.*\s\|/.test(said)) said = said.split('|').map(s => s.trim()).filter(Boolean).join(' · ');
    if ((said.match(/\*\*/g) ?? []).length % 2) said = said.replaceAll('**', '');
    return said ? { said } : {};
}

/** `at` with the marks `text` opens and ends with, where they stand there too: `findQuote` reads letters alone. */
function withEnds(content, { start, end }, text) {
    const head = /^[^\p{L}\p{N}\p{M}]*/u.exec(text)[0], tail = /[^\p{L}\p{N}\p{M}]*$/u.exec(text)[0];
    return {
        start: head && content.slice(0, start).endsWith(head) ? start - head.length : start,
        end: tail && content.startsWith(tail, end) ? end + tail.length : end,
    };
}

/** The lines a page starts or ends with: the reader's, not the file's. */
const PAGE_LINES = /^[ \t]*(?:\[Page \d+\]|-- \d+ of \d+ --)[ \t]*$/gm;
/** A script written without spaces, and its punctuation: a line may break anywhere in it. */
const breaksAnywhere = (ch) => UNSPACED.test(ch) || /[\u3000-\u303F\uFF00-\uFFEF]/.test(ch);

/**
 * `text` character for character without how it was laid out: spacing, line breaks,
 * page lines, a hyphen inside a word. With where each character came from. A full
 * stop that became a question mark is another text (`findQuote` reads letters alone).
 */
function asWritten(text) {
    const s = text.replace(PAGE_LINES, m => ' '.repeat(m.length));
    const at = [], letterNext = /\s*\p{L}/uy;
    let out = '', last = '', room = false;
    for (let i = 0; i < s.length;) {
        const ch = String.fromCodePoint(s.codePointAt(i));
        if (/\s/.test(ch)) room = true;
        else if (ch === '-' && !room && /\p{L}/u.test(last) && (letterNext.lastIndex = i + 1, letterNext.test(s))) {
            // "inflam-" at a line's end and "inflammation" are one word.
            while (/\s/.test(s[i + 1])) i++;
        } else {
            if (room && last && !breaksAnywhere(last) && !breaksAnywhere(ch)) { out += ' '; at.push(i); }
            for (let k = 0; k < ch.length; k++) at.push(i + k);
            out += ch;
            last = ch;
            room = false;
        }
        i += ch.length;
    }
    return { out, at };
}

/** Where a mark's number goes, and which source it is. */
const placeOf = (mark) => ({ near: mark.near, ...(mark.nth ? { nth: mark.nth } : {}), entry: mark.entry });

/** How a passage begins: as its document has it, or as it was read when the document says something else by now. */
function beginsAs(read, now) {
    // A page is handed over under a `[Page 3]` line its document does not have.
    const text = read.replace(/^\s*\[Page \d+\]\s*/, '').trimStart(), here = now.slice(0, BEGINS);
    const own = text.length > BEGINS ? text.slice(0, BEGINS).replace(/\s+\S*$/, '') : text;
    return here.includes(own) || findQuote(now.slice(0, BEGINS * 4), own, null, { whole: true }) ? here : own;
}

/**
 * Where `words`, read at `at` in `read`, stand in `now`: the same copy of them,
 * counted, because page lines the two write differently shift every place after them.
 */
function sameCopy(read, at, words, now) {
    const next = (text, from) => { const p = findQuote(text.slice(from), words, null, { whole: true }); return p && { start: from + p.start, end: from + p.end }; };
    let found = next(now, 0);
    for (let p = next(read, 0); found && p && p.start < at; p = next(read, p.end)) {
        const after = next(now, found.end);
        if (!after) break;
        found = after;
    }
    return found;
}

/**
 * A stretch of a document from its first whole word to its last. A passage is cut
 * by length, so the words at its ends may be the halves of longer ones. Null when
 * it has no whole word.
 */
function wholeWords(content, from, to) {
    let a = from, b = to;
    // Only the half word goes, never the line: some scripts have no spaces to go to.
    while (a < b && !standsAlone(content, a, content.length)) a++;
    while (b > a && !standsAlone(content, 0, b)) b--;
    if (a === from && b === to) return { from, to };
    if (a > from) a += /^[\s,.;:!?)\]，。、；：！？）」』]*/.exec(content.slice(a, b))[0].length;
    if (b < to) b -= /[\s(\[（「『]*$/.exec(content.slice(a, b))[0].length;
    return /[\p{L}\p{N}]/u.test(content.slice(a, b)) && standsAlone(content, a, b) ? { from: a, to: b } : null;
}

/** The words of one marked sentence in a library document. */
function inDocument(mark, item) {
    const doc = docByIdStmt().get(item.documentId);
    if (!doc?.uuid) return null;
    const content = String(doc.content ?? ''), kept = placeIn(mark, item, doc.uuid, content);
    // Kept to their end, words are told from changed ones by whole words (`standing`, `partAt`).
    const key = kept?.text ? 'text' : 'begins', all = kept?.[key];
    if (all && all.length === kept.to - kept.from && content.startsWith(all, kept.from)) {
        const whole = wholeWords(content, kept.from, kept.to);
        // Half a word says nothing to open at: the sentence keeps its Sources entry.
        if (!whole) return null;
        Object.assign(kept, whole, { [key]: content.slice(whole.from, whole.to) });
    }
    if (!kept?.close) return kept;
    // The sentence closest to the quote is the part to check, not words that were found.
    // Kept whole, or an edit after its first words would be shown as what the answer was written from.
    const { close, text, ...place } = kept;
    // As long as the sentence, which is how a reader tells it from the start of a longer part.
    return { ...place, to: place.from + text.length, ...saidIn(mark), begins: text };
}

function placeIn(mark, item, uuid, content) {
    // Only what the model was given is searched: the same words elsewhere in
    // the document are not what it read, and neither are the document's words
    // now, when it was read again while the answer was written.
    const given = stretchOf(content, item);
    if (!given) return null;
    const { from, to } = given;
    const out = { ...placeOf(mark), doc: uuid, from, to };
    const read = String(item.content ?? '') || content.slice(from, to);
    const support = locateSupport(read, mark);
    if (!support) return { ...out, ...saidIn(mark), begins: beginsAs(read, content.slice(from, to)) };
    const words = read.slice(support.start, support.end);
    if (support.close) out.close = true;
    const at = from + support.start;
    if (content.startsWith(words, at)) return { ...out, from: at, to: at + words.length, text: words };
    const found = sameCopy(read, support.start, words, content.slice(from, to));
    // Kept as they were read, so opening them says the document has changed.
    if (!found) return { ...out, text: words };
    // The words as they were handed over and no more: what the document says
    // around a passage cut inside a sentence, the model never read.
    const { start, end } = withEnds(content, { start: from + found.start, end: from + found.end }, words);
    // Laid out so wide by now that no press could send it: the words as they were read.
    if (end - start > SUPPORT_MAX) return { ...out, text: words };
    // Laid out in another way it is kept as the document has it; with another full stop, as it was read.
    const there = content.slice(start, end);
    return { ...out, from: start, to: end, text: asWritten(words).out === asWritten(there).out ? there : words };
}

/**
 * What to keep about the marked sentences of a stored text.
 *
 * @param {{n: number, entry: number, near: string, nth?: number, sentence: string, quote: string}[]} marks citations.js `resolveCitations`
 * @param {object[]} items the sources as they were numbered: item 0 is source 1
 * @returns {{near: string, nth?: number, entry: number, doc?: string, from?: number, to?: number, begins?: string, said?: string, url?: string, text?: string}[]}
 *   `near`: the words before the mark, `nth`: which copy of them. `entry`: which of the Sources line's
 *   entries it is. `text`: the words that support it, absent when they were not
 *   found; `from`/`to` is then the closest sentence, else the whole passage the model was given, and
 *   `begins` how it starts (a sentence: all of it), `said` the marked sentence.
 */
export function citationsFor(marks = [], items = []) {
    const out = [];
    for (const mark of marks.slice(0, CITATIONS_MAX)) {
        const item = items[mark.n - 1];
        try {
            if (item?.documentId != null) {
                const kept = inDocument(mark, item);
                if (kept) out.push(kept);
            } else if (item?.url) {
                const found = locateSupport(item.content, mark);
                out.push({ ...placeOf(mark), url: item.url, ...(found && !found.close ? { text: item.content.slice(found.start, found.end) } : saidIn(mark)) });
            }
        } catch (err) {
            // The answer is stored either way; this sentence keeps its Sources entry.
            console.warn('[citations] could not place a cited sentence:', err.message);
        }
    }
    return out;
}

const isPlace = (v) => Number.isSafeInteger(v) && v >= 0;
const isWebPage = (v) => { try { return /^https?:$/.test(new URL(v).protocol); } catch { return false; } };

/** Is this a record `citationsFor` could have written? */
function isCitation(c) {
    return !!c && typeof c === 'object' && typeof c.near === 'string' && isPlace(c.entry)
        && (c.nth === undefined || Number.isSafeInteger(c.nth))
        && (c.url === undefined ? typeof c.doc === 'string' && c.doc !== '' && isPlace(c.from) && isPlace(c.to) : typeof c.url === 'string' && isWebPage(c.url))
        && [c.text, c.begins, c.said].every(v => v === undefined || typeof v === 'string');
}

/**
 * Stored citations as a list, or null: a chat message's column, or the field of
 * a lesson part's meta. Another copy of the library may have written them, so a
 * record that is none is left out and the text it belongs to still opens.
 */
export function readCitations(json) {
    try {
        const list = typeof json === 'string' ? JSON.parse(json) : json;
        const good = Array.isArray(list) ? list.filter(isCitation) : [];
        return good.length ? good : null;
    } catch { return null; }
}

/**
 * The seconds a transcript has reached at `offset`: its lines open `[m:ss]`
 * (linkReader.js `captionText`). Words that open a line are kept from its
 * `[m:ss]` on, so a time standing at `offset` is theirs.
 */
function secondsAt(content, offset) {
    const own = /^\s*\[[\d:]+\]/.exec(content.slice(offset, offset + 40));
    const before = content.slice(0, offset + (own ? own[0].length : 1));
    let last = null;
    for (const m of before.matchAll(/(?:^|\n)\[(?:(\d+):)?(\d{1,2}):(\d{2})\]/g)) last = m;
    return last ? Number(last[1] ?? 0) * 3600 + Number(last[2]) * 60 + Number(last[3]) : null;
}

/** Where a document's text was read from on the web: its own address, else that of the one-source course it made. */
function addressOf(doc) {
    let url = doc.source_url;
    if (!url && doc.project_id != null) {
        const p = db.prepare(`SELECT made_from, datetime(created_at) >= datetime(?, '-2 minutes') AS together
            FROM live_projects projects WHERE id = ?`).get(doc.created_at, doc.project_id);
        let from = null;
        try { from = JSON.parse(p?.made_from || 'null'); } catch { /* not JSON: no address */ }
        // Its own first document, made with it: one added later was read from elsewhere.
        const only = p?.together && from?.url && ['page', 'video'].includes(from.kind) && !from.sources
            && db.prepare('SELECT COUNT(*) AS n FROM live_documents documents WHERE project_id = ?').get(doc.project_id).n === 1;
        if (only) url = from.url;
    }
    try { return /^https?:$/.test(new URL(url).protocol) ? url : null; } catch { return null; }
}

const isYouTube = (url) => /^(?:www\.|m\.)?(?:youtube\.com|youtu\.be)$/i.test(new URL(url).hostname);

function pageAddress(doc, content, start) {
    const url = addressOf(doc);
    if (!url) return null;
    const seconds = start != null && isYouTube(url) ? secondsAt(content, start) : null;
    if (seconds == null) return { url, seconds: null };
    const at = new URL(url);
    at.searchParams.set('t', `${seconds}s`);
    return { url: at.href, seconds };
}

/** Where the kept words stand in `content` now, or null. */
function standing(content, { from, text }) {
    // In their old place too: a minus put before "20 mg" moves nothing and turns it round.
    if (content.startsWith(text, from) && standsAlone(content, from, from + text.length)) return { start: from, end: from + text.length };
    const left = Math.max(0, from - NEARBY);
    // The same words may stand twice: the copy nearest the place they had.
    const near = findQuote(content.slice(left, from + text.length + NEARBY), text, from - left, { whole: true });
    const at = near ? { start: left + near.start, end: left + near.end } : findQuote(content, text, from, { whole: true });
    if (!at) return null;
    return withEnds(content, at, text);
}

/** The copy of `words` in `text` closest to `from`, or null. `placeAt`: where a stretch of `text` is in the document, or null for one that will not do. */
function closest(text, words, from, placeAt) {
    let best = null;
    for (let i = text.indexOf(words); i !== -1; i = text.indexOf(words, i + 1)) {
        const at = placeAt(i, i + words.length);
        if (!at) continue;
        if (best && Math.abs(at.start - from) >= Math.abs(best.start - from)) break;
        best = at;
    }
    return best;
}

/**
 * Where a part that begins so stands now, and where those words end: also laid
 * out with other line breaks, or null. `whole`: `begins` is a sentence, so it
 * stands alone; the start of a longer part may begin and end inside a word.
 */
function partAt(content, begins, from, whole) {
    const placed = (start, end) => (!whole || standsAlone(content, start, end) ? { start, end } : null);
    const as = (content.startsWith(begins, from) && placed(from, from + begins.length)) || closest(content, begins, from, placed);
    if (as) return as;
    const { out: wanted } = asWritten(begins);
    if (!wanted) return null;
    const { out, at } = asWritten(content);
    return closest(out, wanted, from, (i, j) => placed(at[i], at[j - 1] + 1));
}

/**
 * The document a kept citation points at, open at its words.
 *
 * `status`: `found` (`start`–`end` are the words), `part` (the words were never
 * found: `start` is where the passage the model was given begins, `beginsTo`
 * where a sentence kept whole ends), `changed`
 * (they are not in the text any more, or another part stands there), `missing`
 * (no such document).
 */
export function openPassage({ doc: uuid, from = 0, to = null, text = '', begins = '' }) {
    const doc = docByUuidStmt().get(String(uuid || ''));
    if (!doc) return { status: 'missing' };
    const content = String(doc.content ?? '');
    const place = text ? standing(content, { from, text }) : null;
    // A part that moved opens where it stands now; one that is gone is not guessed at.
    // A sentence is kept to its end, of a longer part only how it starts (`inDocument`).
    const whole = to != null && to - from === begins.length;
    const part = text || !begins ? null : partAt(content, begins, from, whole);
    const status = place ? 'found' : text || (begins && !part) ? 'changed' : 'part';
    const start = place?.start ?? Math.min(Math.max(0, part?.start ?? from), content.length);
    const spans = pageSpans(content);
    const address = pageAddress(doc, content, status === 'changed' ? null : start);
    let left = 0, right = content.length;
    if (content.length > WHOLE_TEXT_MAX) {
        left = Math.max(0, start - WINDOW_EACH_WAY);
        right = Math.min(content.length, start + WINDOW_EACH_WAY);
        if (left) left = content.lastIndexOf('\n', left) + 1 || left;
        if (right < content.length) right = content.indexOf('\n', right) + 1 || right;
    }
    return {
        status,
        id: doc.id,
        title: String(doc.title || doc.original_filename || '').trim(),
        page: spans.length && status !== 'changed' ? pageAt(spans, start) : null,
        original: !!doc.file_hash,
        address,
        // A page is kept as a text file of its words: what the reader knows is the page.
        webPage: !!address && doc.file_type === 'text' && !isYouTube(address.url),
        content: content.slice(left, right),
        cutBefore: left > 0,
        cutAfter: right < content.length,
        start: start - left,
        end: (place?.end ?? start) - left,
        ...(part && whole ? { beginsTo: part.end - left } : {}),
        // The page the text opens inside, for the first separator of a cut text.
        firstPage: spans.length ? pageAt(spans, left) : null,
    };
}
