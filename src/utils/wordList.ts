// src/utils/wordList.ts — a pasted or opened word list, read into rows.
//
// One reader for the dialog's live preview and for the server that makes the
// deck (server/wordListDeck.js imports this file), so what the learner sees
// in the preview is what becomes cards.
//
// What a line can be:
//   word                          a word with no translation yet
//   word<TAB>translation          the form a spreadsheet copies
//   word;translation              the form a spreadsheet saves as CSV in many locales
//   word,translation              plain CSV
//   word<TAB>translation<TAB>example sentence  (or with ; between them)
// A field may be quoted ("a, b") the way CSV quotes it, with "" for a quote.
// With commas and no quotes, only the FIRST comma splits: "huis,house, home"
// is the word "huis" and the translation "house, home", because a translation
// with a comma in it is far more common in a hand-made list than a third
// column. Anki's text export (`#separator:tab`, `#html:false`) is read too:
// its `#` lines are settings and are skipped, and `#separator:` is obeyed.
//
// The separator is decided once for the whole list (a tab anywhere wins, then
// a semicolon, then a comma), so a translation holding a comma in a
// semicolon list is not split.

/** The most rows one list makes into cards: a technical bound, not a plan
 *  limit (the largest frequency dictionaries list 5,000 words). Rows past it
 *  are reported, never dropped silently. */
export const WORD_LIST_MAX_ROWS = 5000;
/** The most text one paste or file may hold (1 MB of characters). */
export const WORD_LIST_MAX_CHARS = 1_000_000;
/** The longest word or translation a card takes. */
export const WORD_FIELD_MAX = 200;
/** The longest example sentence a card takes. */
export const EXAMPLE_FIELD_MAX = 500;
/** The most words the assistant's word list may ask a model to choose
 *  (server/wordChoice.js): past this a list is made in parts. */
export const WORD_ASK_MAX = 100;
/** How many it holds when nobody said a number. */
export const WORD_ASK_DEFAULT = 30;
/** The longest description of what a list is for. */
export const WORD_ABOUT_MAX = 300;
/** The most cards of a deck on any subject whose cards each need a photo: every
 *  one is a search and a download from an archive that takes one request a second. */
export const DECK_PHOTO_MAX = 50;
/** The side of a deck's cards a photo can go on: the question, or beside the answer. */
export const PICTURE_SIDES = ['front', 'back'] as const;
export type PictureSide = typeof PICTURE_SIDES[number];
/** A number of words as a list takes it: whole, from 1 to WORD_ASK_MAX. */
export const wordAskCount = (raw: unknown): number => {
    const n = Number(String(raw ?? '').match(/\d+/)?.[0] ?? NaN);
    return n >= 1 ? Math.min(n, WORD_ASK_MAX) : WORD_ASK_DEFAULT;
};
/** How many problems the reader lists one by one; the rest are counted. */
export const WORD_LIST_MAX_PROBLEMS = 200;

export type WordListSeparator = 'tab' | 'semicolon' | 'comma' | 'pipe' | 'space' | 'none';

export interface WordRow {
    /** 1-based line in the text, for the preview. */
    line: number;
    word: string;
    /** Empty when the line gave none. */
    translation: string;
    /** The list's own example sentence, empty when it gave none. */
    example: string;
}

export type WordProblemReason = 'no-word' | 'too-long' | 'duplicate' | 'header' | 'over-limit';

export interface WordProblem {
    line: number;
    /** The line as written, cut to 120 characters. */
    text: string;
    reason: WordProblemReason;
    /** For a duplicate: the line it repeats. */
    firstLine?: number;
}

export interface ParsedWordList {
    rows: WordRow[];
    /** At most WORD_LIST_MAX_PROBLEMS, in line order. */
    problems: WordProblem[];
    /** Every problem, including those past the listed ones. */
    problemCount: number;
    separator: WordListSeparator;
    /** Rows past WORD_LIST_MAX_ROWS that were left out. */
    overLimit: number;
}

const SEPARATOR_CHAR: Record<Exclude<WordListSeparator, 'none'>, string> = {
    tab: '\t', semicolon: ';', comma: ',', pipe: '|', space: ' ',
};

/** Column names a spreadsheet puts in its first row. Only a first row whose
 *  two first cells are BOTH such names is read as a header. */
const WORD_HEADERS = /^(words?|terms?|front|question|vocab(ulary)?|woord(en)?|wort|mot|palabra|слово)$/i;
const MEANING_HEADERS = /^(translations?|meanings?|back|answers?|definitions?|vertaling|betekenis|übersetzung|traduction|traducción|перевод)$/i;

/** Split one line at `sep`, honouring CSV quotes. `max` caps the parts: the
 *  last part keeps the rest of the line, separators and all. */
export function splitLine(line: string, sep: string, max: number): string[] {
    const parts: string[] = [];
    let i = 0;
    while (i <= line.length) {
        if (parts.length === max - 1) {
            parts.push(unquote(line.slice(i)));
            break;
        }
        // Spaces before an opening quote do not stop it being a quoted field.
        let j = i;
        while (j < line.length && line[j] === ' ') j++;
        if (line[j] === '"') {
            let k = j + 1;
            let value = '';
            while (k < line.length) {
                if (line[k] === '"' && line[k + 1] === '"') { value += '"'; k += 2; continue; }
                if (line[k] === '"') break;
                value += line[k++];
            }
            // An unclosed quote: the field is the rest of the line, as written.
            if (k >= line.length) { parts.push(line.slice(i).trim()); break; }
            const next = line.indexOf(sep, k + 1);
            parts.push(value);
            if (next < 0) break;
            i = next + sep.length;
            continue;
        }
        const next = line.indexOf(sep, i);
        if (next < 0) { parts.push(line.slice(i)); break; }
        parts.push(line.slice(i, next));
        i = next + sep.length;
    }
    return parts.map(p => p.trim());
}

function unquote(field: string): string {
    const s = field.trim();
    if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1).replace(/""/g, '"');
    return s;
}

const DIRECTIVE = /^#\s*separator\s*:\s*(tab|semicolon|comma|pipe|space)\s*$/i;
/** Anki's notes export names the columns that are not fields (`#tags column:3`). */
const META_COLUMN = /^#\s*(guid|notetype|deck|tags)\s+column\s*:\s*(\d+)\s*$/i;

/** The 0-based columns an Anki export marks as id, note type, deck or tags. */
function metaColumns(lines: string[]): Set<number> {
    const cols = new Set<number>();
    for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith('#')) break;
        const m = META_COLUMN.exec(t);
        if (m && Number(m[2]) >= 1) cols.add(Number(m[2]) - 1);
    }
    return cols;
}

function chooseSeparator(lines: string[]): WordListSeparator {
    for (const line of lines) {
        const m = DIRECTIVE.exec(line.trim());
        // Named by the file itself (Anki's export header), space included.
        if (m) return m[1].toLowerCase() as WordListSeparator;
    }
    // A separator inside a quoted field ("house; home") is part of the field,
    // so the guess reads each line with its quoted fields taken out.
    const data = lines.filter(l => l.trim() && !l.trim().startsWith('#')).map(l => l.replace(/"(?:[^"]|"")*"/g, '""'));
    // The separator most lines hold wins, so one meaning written "house; home"
    // in a comma list does not split every other line at the semicolon. A tie
    // goes to tab, then semicolon, then comma.
    let best: WordListSeparator = 'none';
    let bestLines = 0;
    for (const sep of ['tab', 'semicolon', 'comma'] as const) {
        const n = data.filter(l => l.includes(SEPARATOR_CHAR[sep])).length;
        if (n > bestLines) { best = sep; bestLines = n; }
    }
    return best;
}

/** The key two rows are the same card by: the same word with the same translation. */
const sameKey = (word: string, translation: string) =>
    `${word.normalize('NFC').toLowerCase()}\u0000${translation.normalize('NFC').toLowerCase()}`;

const shown = (line: string) => (line.length > 120 ? `${line.slice(0, 119)}…` : line);

/**
 * Read a word list. Never throws; a text over WORD_LIST_MAX_CHARS is read up
 * to that many characters (the server refuses such a text before it gets here).
 */
export function parseWordList(input: string): ParsedWordList {
    const text = String(input ?? '').slice(0, WORD_LIST_MAX_CHARS).replace(/^\uFEFF/, '');
    const lines = text.split(/\r\n|\n|\r/);
    const separator = chooseSeparator(lines);
    const skipColumns = metaColumns(lines);
    const rows: WordRow[] = [];
    const problems: WordProblem[] = [];
    let problemCount = 0;
    let overLimit = 0;
    const seen = new Map<string, number>();
    const report = (p: WordProblem) => {
        problemCount++;
        if (problems.length < WORD_LIST_MAX_PROBLEMS) problems.push(p);
    };
    let firstData = true;

    lines.forEach((raw, index) => {
        const line = index + 1;
        const trimmed = raw.trim();
        // Blank lines and Anki's `#` settings lines (only above the first
        // word, where an export puts them) are not words; a later `#hashtag`
        // line is read like any other.
        if (!trimmed || (firstData && trimmed.startsWith('#'))) return;
        const isFirst = firstData;
        firstData = false;

        let parts: string[];
        // A one-column list may still quote its words ("huis, het").
        if (separator === 'none') parts = [unquote(trimmed)];
        // Space-separated: the line's own indent and doubled spaces are not empty
        // fields; spaces inside a quoted field ("ice  cream") are its own.
        else if (separator === 'space') {
            const single = trimmed.replace(/"(?:[^"]|"")*"|( {2,})/g, (m, run) => (run ? ' ' : m));
            parts = splitLine(single, ' ', skipColumns.size ? Infinity : 3).filter((_, i) => !skipColumns.has(i));
        }
        else if (skipColumns.size) {
            parts = splitLine(raw, SEPARATOR_CHAR[separator], Infinity).filter((_, i) => !skipColumns.has(i));
        } else if (separator === 'comma' && !raw.includes('"')) parts = splitLine(raw, ',', 2);
        else parts = splitLine(raw, SEPARATOR_CHAR[separator], 3);
        const [word = '', translation = '', example = ''] = parts;

        if (isFirst && WORD_HEADERS.test(word) && MEANING_HEADERS.test(translation)) {
            report({ line, text: shown(trimmed), reason: 'header' });
            return;
        }
        if (!word) { report({ line, text: shown(trimmed), reason: 'no-word' }); return; }
        if (word.length > WORD_FIELD_MAX || translation.length > WORD_FIELD_MAX || example.length > EXAMPLE_FIELD_MAX) {
            report({ line, text: shown(trimmed), reason: 'too-long' });
            return;
        }
        const key = sameKey(word, translation);
        const first = seen.get(key);
        if (first !== undefined) {
            report({ line, text: shown(trimmed), reason: 'duplicate', firstLine: first });
            return;
        }
        if (rows.length >= WORD_LIST_MAX_ROWS) {
            if (overLimit === 0) report({ line, text: shown(trimmed), reason: 'over-limit' });
            overLimit++;
            return;
        }
        seen.set(key, line);
        rows.push({ line, word, translation, example });
    });

    return { rows, problems, problemCount, separator, overLimit };
}
