// Which words of a source support a cited sentence.
//
// An answer or a lesson marks a sentence `[[src:2]]`; the passage it was handed
// as source 2 is up to a few thousand characters long. A press on the source
// opens the document AT the words, so this module finds them:
//
//   1. the words the model copied into its marker (`[[src:2 "at most 2 g"]]`),
//      accepted only when they really stand in that source;
//   2. else, for words copied with a slip, the sentence of the source that
//      holds nearly all of them and every number and sign in them;
//   3. else nothing: the document opens and says the words were not found. A
//      link that marks the wrong words is worse than one that marks none, so
//      the answer's own sentence is never what a passage is looked up by.
//
// Pure text in, offsets out: no database, no model.

/** Characters of a quote needed before it says where it is from. */
const QUOTE_MIN = 10;
/** ...and in a script written without spaces, where a letter carries a word. */
const QUOTE_MIN_UNSPACED = 5;
/** A quote longer than this is read by its first part. */
export const QUOTE_MAX = 800;
/** One side of an ellipsis needs this many characters: "it" stands everywhere. */
const PART_MIN = 8;
const PART_MIN_UNSPACED = 4;
/** The share of a quote's weight the sentence it was copied from with a slip must hold. */
const QUOTE_FLOOR = 0.7;
/** A marked stretch grown to whole sentences stays under this. */
const SPAN_MAX = 420;
/** The longest stretch kept as an answer's evidence: a longer one, a line without a full stop, points at nothing. */
export const SUPPORT_MAX = 2000;
/** A table's cells reach the text as lines this short, each a paragraph of its own; this many in a row are a table. */
const CELL_MAX = 40;
const CELLS_LEAST = 4;
/** Cells shown each way of the one that was quoted, in a table too long to show whole. */
const CELLS_AROUND = 3;

export const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
/** What a source's text holds that a quote of it leaves out: reference numbers, page marks, a transcript's times. */
const NOISE = /\[(?:\d{1,3}|note \d{1,3}|[a-z])\]|(?:^|\n)\[(?:\d+:)?\d{1,2}:\d{2}\]|(?:^|\n)-- \d+ of \d+ --(?=\n|$)|(?:^|\n)\[Page \d+\](?=\n|$)/g;

/** A raised or lowered digit, a digit in a circle, a fraction: a number of its own beside the digit before it. */
const OWN_DIGIT = /\p{No}/u;
/** `text` in plain characters, "10\u00B3" as "10^3": as 103 it would be another number. */
const plainText = (text) => String(text ?? '').replace(/(?<=\p{Nd})(?=\p{No})/gu, '^').normalize('NFKC');

/** A mark a reader does not see (a zero-width space, a soft hyphen). */
const UNSEEN = /\p{Cf}/gu;
/** The first digits of a number written in groups, "1 000" or "12'500", up to where the next group starts. */
const GROUPED = /(?<![\d.,])\d{1,3}(?:[ \u00A0\u2009\u202F'\u2019]\d{3})*$/;

/**
 * What stands between two digits that follow each other in a text's letters.
 * `mark` is null inside a number, else the signs between the two: a space, a
 * table's bar and Markdown marks are how it was laid out and leave ''. `joins`:
 * the two may be one number, as in "1000" and "1 000".
 */
function digitGap(s, from, to) {
    const between = s.slice(from + 1, to).replace(UNSEEN, '');
    // The second digit of a raised "12" stands beside the first.
    const own = OWN_DIGIT.test(s[to]) && (between !== '' || !OWN_DIGIT.test(s[from]));
    if (!between && !own) return { mark: null, joins: true };
    const mark = between.replace(NOISE, '').normalize('NFKC').replace(/[\s|*_\\`{}]/g, '')
        .replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\u2044/g, '/').replace(/[\u2018\u2019\u02BC\u2032]/g, "'")
        .replace(/["\u201C\u201D]/g, "''").replace(/\u301C/g, '~').replace(/\u22C5/g, '\u00B7');
    return {
        mark: own ? `^${mark}`.replace('^^', '^') : mark,
        joins: !own && /^[ \u00A0\u2009\u202F'\u2019]$/.test(between) && /^\d{3}(?!\d)/.test(s.slice(to, to + 4)) && GROUPED.test(s.slice(Math.max(0, from - 30), from + 1)),
    };
}
/** Do a quote and its source part the same two digits alike? "15" is not "1, 5", and "1 5" is not "1:5". */
const sameGap = (a, b) => (a.mark === null || b.mark === null ? a.joins && b.joins : a.mark === b.mark);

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

/** Reference marks and list indices, `[2]` and `[i]`, and the signs that turn a statement round. A quotation's `>` opens its line. */
const SIGNS = /\[(?:\d{1,3}|[a-z])\]|<=|>=|(?<!(?:^|\n)[ \t]*)>|[<\u2264\u2265=\u2260+\u00B1]|(?<!\p{N} ?)(?<!\p{L})[-\u2212](?=\d)|[\u00D7\u00F7]|(?<=\d ?)[xX](?!\p{L})|(?<=\d )\\?\*(?= \d)|(?<=[\p{L})] )\u2212(?= [\p{L}\p{N}(])|(?<=\p{N} )\u2212(?= [\p{L}(])/gu;
const signNamed = (x) => ({ '<=': '\u2264', '>=': '\u2265', '\u2212': '-', x: '\u00D7', X: '\u00D7', '*': '\u00D7', '\\*': '\u00D7' }[x] ?? x);
const signsOf = (text) => (String(text).match(SIGNS) ?? []).map(signNamed);

/** A number as it is compared: "1,000" is 1000 and "1,5" is 1.5. */
const plainNumber = (raw) => raw.replace(/,(?=\d{3}(?:\D|$))/g, '').replace(',', '.');

/** A minus, or a sign that sets a limit, in front of a number. An arrow or a quotation's `>` is neither. */
const BOUND = '(?:<=|>=|[<\\u2264\\u2265\\u2260\\u00B1]|(?<![-=]|(?:^|\\n)[ \\t]*)>)[ \\t]?|(?<!\\p{N} ?)(?<!\\p{L})[-\\u2212]';
const BOUND_NUMBER = new RegExp(`(${BOUND})(\\d+(?:[.,]\\d+)*)`, 'gu');
const BOUND_BEFORE = new RegExp(`(?:${BOUND})$`, 'u');
/** `text` from `start` to `end`, a `>` it opens with still a sign where words stand before it on its line. */
const inPlace = (text, start, end) => (/\S[ \t]*$/.test(text.slice(Math.max(0, start - 40), start)) ? '.' : '') + text.slice(start, end);
/**
 * A quote as its signs are read: one that opens `> 20` was copied from a limit,
 * not from a quotation, and its "a - b" is a minus where the source has one.
 */
const quoted = (quote, source = '') => {
    const own = String(quote).replace(/^\s*(?=>=?\s?\d)/, '.');
    if (!source.includes('\u2212')) return own;
    const there = source.toLowerCase();
    // Between the same two words: beside a minus, " - " may still be a dash.
    return own.replace(/([\p{L}\p{N})]+) -(?= ([\p{L}\p{N}(]+))/gu, (as, a, b) => there.includes(`${a} \u2212 ${b}`.toLowerCase()) ? `${a} \u2212` : as);
};
/** The numbers of a text that carry such a sign, each with it. */
const boundNumbers = (text) => [...String(text).matchAll(BOUND_NUMBER)].map(m => ({ n: plainNumber(m[2]), says: signsOf(`${m[1].trim()}1`).join('') + plainNumber(m[2]) }));

/**
 * Does `text` have, in `start`-`end`, every sign the quote has, and no other?
 * A `[2]` only the source has is a footnote the quote left out.
 */
function sameSigns(text, start, end, said) {
    const says = inPlace(text, start, end), wanted = signsOf(quoted(said, says)), there = signsOf(says + (/^(?:\[(?:\d{1,3}|[a-z])\])+/.exec(text.slice(end, end + 40))?.[0] ?? ''));
    const plain = (list) => list.filter(x => x[0] !== '[').join('');
    let from = 0;
    return plain(wanted) === plain(there)
        && wanted.filter(x => x[0] === '[').every(x => { const i = there.indexOf(x, from); from = i + 1; return i !== -1; });
}

/** Are the quote's numbers in the source in the order it gives them? "A 12, B 30" is not "A 30, B 12". */
function sameOrder(says, quote) {
    const list = (text) => (plainText(text).match(/\d+(?:[.,]\d+)*/g) ?? []).map(plainNumber);
    const there = list(says);
    let from = 0;
    return list(quote).every(n => { const i = there.indexOf(n, from); from = i + 1; return i !== -1; });
}

/** Does the source join two words of the quote with a sign the quote left out? "alpha + beta" is not "alpha beta". */
function joinsWithSign(says, quote) {
    const WORD = /[\p{L}\p{M}]+|\d+(?:[.,]\d+)*/gu;
    const plain = (text) => plainText(text).toLowerCase();
    const words = new Set(plain(quote).match(WORD) ?? []);
    const kept = signsOf(quoted(quote, says));
    return [...says.matchAll(SIGNS)].some(m => {
        // A footnote, and the line drawn under a heading.
        if (m[0][0] === '[' || m[0] === '=' && (says[m.index - 1] === '=' || says[m.index + 1] === '=')) return false;
        const before = plain(says.slice(Math.max(0, m.index - 80), m.index)).match(WORD)?.at(-1);
        const after = plain(says.slice(m.index + m[0].length, m.index + m[0].length + 80)).match(WORD)?.[0];
        // A script without spaces has no words to compare: its letters beside the sign.
        const has = (word, beside) => words.has(word) || UNSPACED.test(beside ?? '') && plain(quote).includes(beside);
        if (!has(before, before?.slice(-2)) || !has(after, after?.slice(0, 2))) return false;
        const i = kept.indexOf(signNamed(m[0]));
        if (i !== -1) kept.splice(i, 1);
        return i === -1;
    });
}

/** Would a cut between these two characters split a word or a number? Words a file ran together ("doseUse") do not count. */
function splits(before, after, beyondBefore, beyondAfter) {
    if (!before || !after) return false;
    if (/[.,]/.test(before)) return /\d/.test(after) && /\d/.test(beyondBefore ?? '');
    if (/[.,]/.test(after)) return /\d/.test(before) && /\d/.test(beyondAfter ?? '');
    if (!/[\p{L}\p{N}\p{M}]/u.test(before) || !/[\p{L}\p{N}\p{M}]/u.test(after)) return false;
    return !UNSPACED.test(before) && !UNSPACED.test(after) && !(/\p{Ll}/u.test(before) && /\p{Lu}/u.test(after));
}

/**
 * Do the words at `start`-`end` stand there by themselves: not the "20" of "120" or of
 * "-20", nor the "unit" of "united"?
 */
export function standsAlone(text, start, end) {
    if (splits(text[start - 1], text[start], text[start - 2], text[start + 1])) return false;
    if (/\d/.test(text[start] ?? '') && BOUND_BEFORE.test(text.slice(Math.max(0, start - 40), start))) return false;
    return !splits(text[end - 1], text[end], null, text[end + 1]);
}

/** What parts each two digits that follow each other in the quote's letters, by their place in them. */
function digitGapsOf({ said, letters, at }) {
    const out = [];
    for (let i = 1; i < letters.length; i++) if (at[i] !== at[i - 1] && /\p{N}/u.test(letters[i - 1]) && /\p{N}/u.test(letters[i])) out.push([i, digitGap(said, at[i - 1], at[i])]);
    return out;
}

/** A quote that opens with a reference mark or an item's letter. */
const LEADING_MARK = /^\s*\[(?:\d{1,3}|[a-z])\]/;

/** Where the quote has a space, as places in its letters: "the rapist" is not "therapist". */
function spacesOf({ said, letters, at }) {
    const out = [];
    for (let i = 1; i < letters.length; i++) if (/\p{L}/u.test(letters[i - 1]) && /\p{L}/u.test(letters[i]) && /\s/.test(said.slice(at[i - 1], at[i]))) out.push(i);
    return out;
}

/**
 * The stretch of `text` a quote was copied from, or null when it is not there.
 * An ellipsis is a cut: each side is looked for, in order, and the stretch runs
 * from the first to the last when they stand close together, else is the longer
 * side. Never part of a word or a number, and never with another sign in it: `x > 5`
 * is not `x < 5`. Words that stand there more than once are taken where they
 * come first, or closest to `near`. `whole`: the quote is a text's own words,
 * kept, so all of it must stand there and an ellipsis in it is no cut.
 */
export function findQuote(text, quote, near = null, { whole = false } = {}) {
    const raw = String(text ?? '');
    const wanted = whole ? String(quote ?? '') : String(quote ?? '').slice(0, QUOTE_MAX);
    const unspaced = UNSPACED.test(wanted);
    const parts = (whole ? [wanted] : wanted.split(/\s*(?:\u2026|\.{3,}|\[\u2026\]|\[\.\.\.\])\s*/))
        .map(p => ({ said: p, ...lettersOf(p) }))
        .map(p => ({ ...p, spaces: spacesOf(p), gaps: digitGapsOf(p) }));
    const told = parts.length > 1 ? parts.filter(p => p.letters.length >= (unspaced ? PART_MIN_UNSPACED : PART_MIN)) : parts;
    if (told.reduce((n, p) => n + p.letters.length, 0) < (whole ? 1 : unspaced ? QUOTE_MIN_UNSPACED : QUOTE_MIN)) return null;
    const source = lettersOf(raw);
    const read = (from) => {
        const spans = [];
        let first = -1;
        for (const { said, letters, spaces, gaps } of told) {
            let span = null;
            for (let i = source.letters.indexOf(letters, from); i !== -1 && !span; i = source.letters.indexOf(letters, i + 1)) {
                let start = source.at[i];
                const last = source.at[i + letters.length - 1];
                const end = last + String.fromCodePoint(raw.codePointAt(last)).length;
                if (splits(raw[start - 1], raw[start], raw[start - 2]) || splits(raw[end - 1], raw[end], null, raw[end + 1])) continue;
                if (spaces.some(k => source.at[i + k] - source.at[i + k - 1] === 1 && splits(raw[source.at[i + k - 1]], raw[source.at[i + k]]))) continue;
                // "15 mg" is not what "stage 1, 5 mg" says, nor "103" what "10³" does.
                if (gaps.some(([k, gap]) => source.at[i + k] === source.at[i + k - 1] || !sameGap(digitGap(raw, source.at[i + k - 1], source.at[i + k]), gap))) continue;
                // "20 degrees" is not what "-20 degrees" says: the sign in front of the first number is part of the words.
                if (/\d/.test(raw[start])) start -= BOUND_BEFORE.exec(raw.slice(Math.max(0, start - 40), start))?.[0].length ?? 0;
                // So is the mark a quote opens with: "[a] Store it cold".
                if (LEADING_MARK.test(said)) start -= /\[(?:\d{1,3}|[a-z])\]\s*$/.exec(raw.slice(Math.max(0, start - 12), start))?.[0].length ?? 0;
                if (!sameSigns(raw, start, end, said)) continue;
                span = { start, end };
                if (first < 0) first = i;
                from = i + letters.length;
            }
            if (!span) return null;
            spans.push(span);
        }
        const all = { start: spans[0].start, end: spans[spans.length - 1].end };
        return {
            first,
            at: whole || all.end - all.start <= SPAN_MAX * 2 ? all
                : spans.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a)),
        };
    };
    let best = null;
    for (let r = read(0); r; r = read(r.first + 1)) {
        if (!best || Math.abs(r.at.start - near) < Math.abs(best.start - near)) best = r.at;
        if (near == null || r.at.start >= near) break;
    }
    return best;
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
    const END = /[.!?\u061F\u0964]["'\u201D\u2019)\]]*(?:\[[^\]\n]{1,8}\])*(?=\s|$)|[\u3002\uFF01\uFF1F][\u300D\u300F]*|\n\s*\n|\n(?=\s*(?:[-*\u2013\u2014\u2022\u25CF\u25AA]|\d+[.)]|#{1,6})\s)|\n(?=\[(?:\d+:)?\d{1,2}:\d\d\]|Notes: )|(?<= \| [^\n]*)\n(?=[^\n]* \| )|\n(?=[^\n]* \| [^\n]*\n[^\n]* \| )|(?<= \| [^\n]*\n[^\n]* \| [^\n]*)\n|\n(?=\[Page \d|-- \d)|(?<=^|\n)(?:#{1,6} [^\n]*|-- \d+ of \d+ --|\[Page \d+\])\n/g;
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
 * A row written on one line (`a | b`) says it by itself.
 */
function withTables(text, units) {
    const cell = (u) => u.end - u.start <= CELL_MAX && !/ \| |[.!?:;\u3002]$|^(?:[-*\u2013\u2014\u2022\u25CF\u25AA#[]|\d+[.)]\s)/.test(text.slice(u.start, u.end));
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
    for (const [raw] of plainText(text).toLowerCase().matchAll(/\d+(?:[.,]\d+)*|[\p{L}\p{M}]+/gu)) {
        if (/^\d/.test(raw)) { out.add(plainNumber(raw)); continue; }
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

/**
 * The sentence of `text` a quote was copied from with a slip, or null. It holds
 * nearly all of the quote's words, and every number and sign of it: "40 mg" is
 * never found at "10 mg".
 */
export function matchSentence(text, quote) {
    const wanted = termsOf(quote);
    if (wanted.size < 2) return null;
    const numbers = [...wanted].filter(t => /^\d/.test(t));
    const signs = (says) => signsOf(quoted(quote, says));
    // Of the numbers the quote names, each has the sign it has there, or none: "> 20" is not "20".
    const bounds = (list) => [...new Set(list.filter(b => numbers.includes(b.n)).map(b => b.says))].sort().join();
    const bound = bounds(boundNumbers(quoted(quote)));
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
        if (!numbers.every(t => terms.has(t))) return;
        const says = inPlace(text, list[0].start, list[list.length - 1].end);
        const there = signsOf(says);
        if (!signs(says).every(x => there.includes(x))) return;
        if (bound !== bounds(boundNumbers(says)) || joinsWithSign(says, quote) || !sameOrder(says, quote)) return;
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
    return best && bestScore >= QUOTE_FLOOR ? { ...best, score: bestScore } : null;
}

/** The line of `text` around `pos` when it is a row of a table written `a | b`, with a row above or below it; else null. */
function rowAt(text, pos) {
    const start = text.lastIndexOf('\n', pos - 1) + 1;
    const to = text.indexOf('\n', pos), end = to === -1 ? text.length : to;
    const row = (s) => s.includes(' | ');
    if (!row(text.slice(start, end))) return null;
    const above = /([^\n]*)\s*$/.exec(text.slice(Math.max(0, start - SPAN_MAX), start).trimEnd())[1];
    const below = /^\s*([^\n]*)/.exec(text.slice(end, end + SPAN_MAX))[1];
    const rule = (s) => /^\s*\|?\s*:?-{3,}[-:| ]*$/.test(s);
    if (![above, below].some(s => row(s) || rule(s))) return null;
    const line = text.slice(start, end);
    return { start: start + line.length - line.trimStart().length, end: start + line.trimEnd().length };
}

/** A quoted stretch grown to the sentence it stands in, so the reader meets a whole statement. Never past what may be kept. */
function wholeSentence(text, span) {
    const whole = grown(text, span);
    return whole.end - whole.start <= SUPPORT_MAX ? whole : span;
}

function grown(text, span) {
    // A row is one statement, full stops in its cells or not: its first cell says what the others are about.
    const from = rowAt(text, span.start), to = from && rowAt(text, Math.max(span.start, span.end - 1));
    if (to && to.end - from.start <= SPAN_MAX) return { start: from.start, end: to.end };
    const over = (list) => list.filter(u => u.end > span.start && u.start < span.end);
    const plain = sentencesOf(text), units = over(withTables(text, plain));
    if (!units.length) return span;
    // Words copied from several cells name their row: the rest of the table stays unmarked.
    const cells = over(plain);
    if (units.length < cells.length || units[0].table && cells.length > 1) return { start: Math.min(span.start, cells[0].start), end: Math.max(span.end, cells[cells.length - 1].end) };
    const first = units[0], last = units[units.length - 1];
    const start = Math.min(span.start, (first.table ?? first).start);
    const end = Math.max(span.end, (last.table ?? last).end);
    return end - start <= SPAN_MAX ? { start, end } : span;
}

/** Does a sentence say a quote word for word that `findQuote` does not look for: one too short ("10 minutes"), or one that ends in a sign ("C++")? */
function says(sentence, quote) {
    if (findQuote(sentence, quote, null, { whole: true })) return true;
    // The same words however they are set: a link, bold, curly quotes, 1,000 for 1000, \u00D7 for x.
    const flat = (s) => plainText(s.replace(/\[([^\]\n]+)\]\([^)\s]*\)/g, '$1').replace(/\*\*/g, ''))
        .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\u00D7/g, 'x').replace(/(?<=\d)[, ](?=\d{3}(?!\d))/g, '')
        .replace(/\s+/g, ' ').trim().toLowerCase();
    const there = flat(sentence), wanted = flat(quote);
    for (let i = wanted ? there.indexOf(wanted) : -1; i !== -1; i = there.indexOf(wanted, i + 1)) {
        const cut = /[\p{L}\p{N}]{2}$|\d[.,]\d$|([+\-*/=<>])\1$/u;
        const end = i + wanted.length;
        // Not inside a word, a number ("2" in "2.5") or a sign ("C+" in "C++").
        if (!cut.test(there.slice(Math.max(0, i - 2), i + 1)) && !/^(?:[\p{L}\p{N}]{2}|\d[.,]\d|([+\-*/=<>])\1)/u.test(there.slice(end - 1, end + 2))) return true;
    }
    return false;
}

/**
 * The words of `text` a marker's quote was copied from, as the whole sentence
 * they stand in, or null: also for a marker that quoted nothing. `close`: the
 * sentence has most of the quote's words but not the quote, so it may say
 * something else ("mild" for "severe") and is shown to be checked, never as proof.
 *
 * @param {string} text the source as it was handed over
 * @param {{quote?: string}} cited
 * @returns {{start: number, end: number, close?: boolean}|null}
 */
export function locateSupport(text, { quote = '' } = {}) {
    const source = String(text ?? '');
    const exact = quote ? findQuote(source, quote) : null;
    const place = exact ?? (quote ? matchSentence(source, quote) : null);
    if (!place || place.end - place.start > SUPPORT_MAX) return null;
    return { ...wholeSentence(source, place), ...(exact || says(source.slice(place.start, place.end), quote) ? {} : { close: true }) };
}
