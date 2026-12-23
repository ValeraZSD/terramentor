// Which words of a source support a cited sentence.
//
// An answer or a lesson marks a sentence `[[src:2]]`; the passage it was handed
// as source 2 is up to a few thousand characters long. A press on the source
// opens the document AT the words, so this module finds them:
//
//   1. the words the model copied into its marker (`[[src:2 "at most 2 g"]]`),
//      accepted only when they really stand in that source;
//   2. else the sentence of the source that shares the most of the cited
//      sentence's telling words and numbers, and only when it shares enough;
//   3. else nothing: the page opens and says the passage was not found. A link
//      that marks the wrong words is worse than one that marks none.
//
// Pure text in, offsets out: no database, no model.

/** Characters of a quote needed before it says where it is from. */
const QUOTE_MIN = 10;
/** ...and in a script written without spaces, where a letter carries a word. */
const QUOTE_MIN_UNSPACED = 5;
/** A quote longer than this is read by its first part. */
export const QUOTE_MAX = 800;
/** The share of the cited sentence's weight a source sentence must hold. */
const FLOOR = 0.55;
/** ...and of a quote's that is in the source only with a slip: its own words, so nearly all of them. */
const QUOTE_FLOOR = 0.7;
/** A marked stretch grown to whole sentences stays under this. */
const SPAN_MAX = 420;
/** A table's cells reach the text as lines this short, each a paragraph of its own; this many in a row are a table. */
const CELL_MAX = 40;
const CELLS_LEAST = 4;
/** Cells shown each way of the one that was quoted, in a table too long to show whole. */
const CELLS_AROUND = 3;

const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
/** What a source's text holds that a quote of it leaves out: reference numbers, page marks, a transcript's times. */
const NOISE = /\[(?:\d{1,3}|note \d{1,3}|[a-z])\]|(?:^|\n)\[(?:\d+:)?\d{1,2}:\d{2}\]|(?:^|\n)-- \d+ of \d+ --(?=\n|$)|(?:^|\n)\[Page \d+\](?=\n|$)/g;

/**
 * `text` as its letters and digits alone, lower-cased, with where each came
 * from: a line broken in the middle of a sentence, a hyphen at its end, curly
 * quotes and Markdown marks are how a file was laid out, not what it says. A
 * decimal mark between two digits stays, so "1.5 mg" is never found in "15 mg".
 */
function lettersOf(text) {
    const s = String(text ?? '');
    const noise = [];
    for (const m of s.matchAll(NOISE)) noise.push([m.index, m.index + m[0].length]);
    let letters = '';
    const at = [];
    let skip = 0;
    for (let i = 0; i < s.length;) {
        while (skip < noise.length && noise[skip][1] <= i) skip++;
        if (skip < noise.length && i >= noise[skip][0]) { i = noise[skip][1]; continue; }
        const ch = String.fromCodePoint(s.codePointAt(i));
        let out = '';
        if (/[\p{L}\p{N}\p{M}]/u.test(ch)) out = ch.normalize('NFKC').toLowerCase();
        else if (/[.,]/.test(ch) && /\d/.test(s[i - 1] ?? '') && /\d/.test(s[i + 1] ?? '')) out = '.';
        for (let k = 0; k < out.length; k++) at.push(i);
        letters += out;
        i += ch.length;
    }
    return { letters, at };
}

/** Where `needle` stands in `hay`, never starting or ending inside a number. */
function findLetters(hay, needle) {
    const digit = (c) => c !== undefined && /[\d.]/.test(c);
    for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + 1)) {
        const cutFront = digit(needle[0]) && digit(hay[i - 1]);
        const cutBack = digit(needle[needle.length - 1]) && digit(hay[i + needle.length]);
        if (!cutFront && !cutBack) return i;
    }
    return -1;
}

/**
 * The stretch of `text` a quote was copied from, or null when it is not there.
 * An ellipsis is a cut: each side is looked for, in order, and the stretch runs
 * from the first to the last when they stand close together.
 */
export function findQuote(text, quote) {
    const wanted = String(quote ?? '').slice(0, QUOTE_MAX);
    const source = lettersOf(text);
    const parts = wanted.split(/\s*(?:\u2026|\.{3,}|\[\u2026\]|\[\.\.\.\])\s*/)
        .map(p => lettersOf(p).letters).filter(Boolean);
    const least = UNSPACED.test(wanted) ? QUOTE_MIN_UNSPACED : QUOTE_MIN;
    if (!parts.length || parts.join('').length < least) return null;
    const spans = [];
    let from = 0;
    for (const part of parts) {
        const i = findLetters(source.letters.slice(from), part);
        if (i === -1) return null;
        const start = source.at[from + i];
        const last = source.at[from + i + part.length - 1];
        spans.push({ start, end: last + 1 });
        from += i + part.length;
    }
    const whole = { start: spans[0].start, end: spans[spans.length - 1].end };
    return whole.end - whole.start <= SPAN_MAX * 2 ? whole : spans[0];
}

/** The sentences (or table lines, list items, slide lines) of `text`, with their offsets. */
export function sentencesOf(text) {
    const s = String(text ?? '');
    const out = [];
    const push = (a, b) => {
        while (a < b && /\s/.test(s[a])) a++;
        while (b > a && /\s/.test(s[b - 1])) b--;
        if (b > a) out.push({ start: a, end: b });
    };
    let start = 0;
    const END = /[.!?\u061F]["'\u201D\u2019)\]]*(?:\[[^\]\n]{1,8}\])*(?=\s|$)|[\u3002\uFF01\uFF1F][\u300D\u300F]*|\n\s*\n|\n(?=\s*(?:[-*\u2013\u2014\u2022\u25CF\u25AA]|\d+[.)]|#{1,6})\s)|\n(?=\[(?:\d+:)?\d{1,2}:\d\d\]|Notes: )|\n(?=\[Page \d|-- \d)|(?<=^|\n)(?:#{1,6} [^\n]*|-- \d+ of \d+ --|\[Page \d+\])\n/g;
    for (const m of s.matchAll(END)) {
        const end = m.index + m[0].length;
        // "e.g. ", "Fig. 3", "(See Sec. 10)" end no sentence.
        if (m[0][0] === '.' && /(?:^|[\s(])(?:\p{L}|e\.g|i\.e|vs|cf|al|approx|Fig|Figs|Sec|Secs|No|Dr|Mr|Mrs|Ref|Refs|St|bijv|resp|ca|o\.a|d\.w\.z|\u0442\.\u0435|\u0440\u0438\u0441|\u0441\u043C)$/iu.test(s.slice(Math.max(0, m.index - 8), m.index))) continue;
        push(start, end);
        start = end;
    }
    push(start, s.length);
    // A row of a table or a label on its own line reads as one line, not as a paragraph of them.
    return out.flatMap(u => {
        if (u.end - u.start <= SPAN_MAX) return [u];
        const lines = [];
        let a = u.start;
        for (let b = s.indexOf('\n', a); b !== -1 && b < u.end; b = s.indexOf('\n', a)) { lines.push({ start: a, end: b }); a = b + 1; }
        lines.push({ start: a, end: u.end });
        return lines.filter(l => s.slice(l.start, l.end).trim());
    });
}

/**
 * `units` with every run of table cells as one: "10 minutes" on its own says
 * nothing, beside "Chlorine" and "Contact time" it does. A run too long to
 * show whole stays in its cells, each knowing its neighbours (`wholeSentence`).
 */
function withTables(text, units) {
    const cell = (u) => u.end - u.start <= CELL_MAX && !/[.!?:;\u3002]$|^(?:[-*\u2013\u2014\u2022\u25CF\u25AA#[]|\d+[.)]\s)/.test(text.slice(u.start, u.end));
    const out = [];
    for (let i = 0; i < units.length;) {
        let j = i;
        while (j < units.length && cell(units[j]) && (j === i || /^\s*\n\s*\n\s*$/.test(text.slice(units[j - 1].end, units[j].start)))) j++;
        const run = units.slice(i, j);
        if (run.length < CELLS_LEAST) { out.push(units[i]); i++; continue; }
        const whole = { start: run[0].start, end: run[run.length - 1].end };
        if (whole.end - whole.start <= SPAN_MAX) out.push(whole);
        else run.forEach((u, k) => out.push({ ...u, table: { start: run[Math.max(0, k - CELLS_AROUND)].start, end: run[Math.min(run.length - 1, k + CELLS_AROUND)].end } }));
        i = j;
    }
    return out;
}

/** The words of a sentence as they are compared: beginnings for long ones, pairs for scripts without spaces. */
function termsOf(text) {
    const out = new Set();
    for (const [raw] of String(text ?? '').normalize('NFKC').toLowerCase().matchAll(/\d+(?:[.,]\d+)*|[\p{L}\p{M}]+/gu)) {
        if (/^\d/.test(raw)) { out.add(raw.replace(/,(?=\d{3}(?:\D|$))/g, '').replace(',', '.')); continue; }
        if (UNSPACED.test(raw)) {
            if (raw.length === 1) out.add(raw);
            for (let i = 0; i + 2 <= raw.length; i++) out.add(raw.slice(i, i + 2));
            continue;
        }
        if (raw.length < 3) continue;
        out.add(raw.length > 6 ? raw.slice(0, 6) : raw.length > 4 ? raw.slice(0, raw.length - 1) : raw);
    }
    return out;
}

/** The sentence of `text` that says what `sentence` says, or null when none says enough of it. */
export function matchSentence(text, sentence, floor = FLOOR) {
    const wanted = termsOf(sentence);
    if (wanted.size < 2) return null;
    const units = withTables(text, sentencesOf(text)).map(u => ({ ...u, terms: termsOf(text.slice(u.start, u.end)) }));
    if (!units.length) return null;
    const weight = new Map();
    let total = 0;
    for (const t of wanted) {
        const df = units.reduce((n, u) => n + (u.terms.has(t) ? 1 : 0), 0);
        // A number is the claim itself, a word met everywhere is not.
        const w = (/^\d/.test(t) ? 1.6 : 1) * (df ? Math.log(1 + units.length / df) : Math.log(1 + units.length));
        weight.set(t, w);
        total += w;
    }
    let best = null, bestScore = 0;
    const consider = (list) => {
        const terms = new Set(list.flatMap(u => [...u.terms]));
        let held = 0, words = 0;
        for (const [t, w] of weight) if (terms.has(t)) { held += w; words++; }
        if (words < 2) return;
        // Of two that hold as much, the shorter one says it.
        const score = held / total - 0.0025 * Math.max(0, terms.size - wanted.size) - (list.length - 1) * 0.12;
        if (score > bestScore) { bestScore = score; best = { start: list[0].start, end: list[list.length - 1].end }; }
    };
    units.forEach((u, i) => {
        consider([u]);
        if (i + 1 < units.length && units[i + 1].end - u.start <= SPAN_MAX) consider([u, units[i + 1]]);
    });
    return best && bestScore >= floor ? { ...best, score: bestScore } : null;
}

/** A quoted stretch grown to the sentence it stands in, so the reader meets a whole statement. */
export function wholeSentence(text, span) {
    const units = withTables(text, sentencesOf(text)).filter(u => u.end > span.start && u.start < span.end);
    if (!units.length) return span;
    const first = units[0], last = units[units.length - 1];
    const start = Math.min(span.start, (first.table ?? first).start);
    const end = Math.max(span.end, (last.table ?? last).end);
    return end - start <= SPAN_MAX ? { start, end } : span;
}

/**
 * The words of `text` that support `sentence`.
 *
 * @param {string} text the source as it was handed over
 * @param {{sentence?: string, quote?: string}} cited
 * @returns {{start: number, end: number, how: 'quote'|'words'}|null}
 */
export function locateSupport(text, { sentence = '', quote = '' } = {}) {
    const source = String(text ?? '');
    const quoted = quote ? findQuote(source, quote) : null;
    if (quoted) return { ...wholeSentence(source, quoted), how: 'quote' };
    // Words copied with a slip still say, in the source's own language, which
    // sentence was meant; the answer may be in another.
    const matched = (quote && matchSentence(source, quote, QUOTE_FLOOR)) || matchSentence(source, sentence);
    return matched ? { ...wholeSentence(source, matched), how: 'words' } : null;
}
