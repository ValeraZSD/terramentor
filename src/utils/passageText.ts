/**
 * A library document's extracted text laid out for reading, with the cited
 * words marked in it.
 *
 * The text is what the reader (server/extract.js, server/linkReader.js) took
 * from the file: a PDF's hard line breaks and `-- 3 of 12 --` page ends, a
 * deck's `## Slide 4`, a video's `[2:15]` lines, a web page's `# ` headings,
 * a table's `a | b | c` rows. Drawn as they are, those marks are noise around the
 * sentence somebody came to read. Here they become page and slide names, headings,
 * times and tables.
 *
 * Every character keeps its place: a break that is not one in the document
 * becomes a space, never nothing, so the server's offsets hold.
 */

/** A stretch of a block's words, marked or not. */
export interface PassageRun {
    text: string;
    marked: boolean;
}

export type PassageBlock =
    | { kind: 'page'; n: number }
    | { kind: 'slide'; n: number }
    | { kind: 'heading'; runs: PassageRun[]; time?: string }
    | { kind: 'text'; runs: PassageRun[]; time?: string }
    | { kind: 'table'; rows: PassageRun[][][]; head: boolean; width: number };

export interface PassageLayout {
    blocks: PassageBlock[];
    /** What a numbered part of this document is called; null for one with none. */
    unit: 'page' | 'slide' | null;
    /** The page or slide the marked words (or the place they would be) stand on. */
    n: number | null;
}

const PAGE_END = /(?:^|\n)-- (\d+) of (\d+) --(?=\n|$)/g;
const SLIDE = /^## Slide (\d+)$/;
const HEADING = /^#{1,6}[ \t]+(?=\S)/;
const TIME = /^\[((?:\d+:)?\d{1,2}:\d{2})\][ \t]*/;
const LIST_ITEM = /^\s*(?:[-–—•▪◦●*·]|\d{1,3}[.)]|[a-z][.)])\s/i;
/** A printed line this long ran on because the page ended, not the sentence. */
const RUN_ON = 40;

/** In two columns a cell holds a value or a phrase: a longer one is prose with a bar in it. */
const CELL_MAX = 200;
/** A row this wide is a stray cell at a sheet's far edge. */
const COLUMNS_MAX = 100;
const FENCE = /^\s*(`{3,}(?=[^`]*$)|~{3,})/;

interface Cell { text: string; at: number }
interface Row { cells: Cell[]; from: number; to: number; rule: boolean; closed: boolean }

/** Written `| a | b |`. A sheet's row with an empty first cell opens with a space. */
const isClosed = (line: string) => /^\|.*\|\s*$/.test(line);

/** The `|---|:-:|` line under a markdown table's headings. */
const isRule = (line: string) => {
    if (!line.includes('|')) return false;
    const dashes = isClosed(line) ? /^:?-+:?$/ : /^(?:-{2,}|:-+:?|-+:)$/;
    return line.trim().replace(/^\||\|$/g, '').split('|').every(c => dashes.test(c.trim()));
};

/** `-- | --` under no names is a row of values left out. */
const isLeftOut = (line: string, last?: Row) => /^\s*--(?: \| --)+\s*$/.test(line) && (!last || last.cells.some(c => /^\d/.test(c.text)));

const NONE: ReadonlySet<number> = new Set();

/** Two commands joined by a bar: the second is a filter, or has an option. */
const PIPED = /^[^|]*\s\|\s(?:(?:grep|awk|sed|xargs|wc|jq)\s|[a-z]+ --?[a-z])[^|]*$/;

/**
 * A line written `a | b`, or `| a | b |`, as its cells, each with its place in the line; null for any other line.
 * `above`: how many rows it would join, and `widths` their numbers of cells. Under a row as wide, a formula or a long note is a cell like any other.
 */
function cellsOf(line: string, ruled = false, above = 0, widths: ReadonlySet<number> = NONE): Cell[] | null {
    // Code: one choice of a list to a line (`  | 'a'`), a name given a value (`type A = B | C`), or commands.
    if (/^(?:\t| {2})\s*\|\s/.test(line) || (!ruled && PIPED.test(line))) return null;
    const given = !ruled && /^[^|]*\s(?:=|=>|->|:{1,2}=)\s/.test(line);
    if (given && /^\s*(?:const|let|var)\s|[;{]\s*(?:\/\/.*)?$/.test(line)) return null;
    const closed = isClosed(line);
    const bar = closed ? '|' : ' | ';
    // The text's own ends are trimmed, and with them the space beside an empty first or last cell.
    const lead = !closed && line.startsWith('| ') ? 1 : 0;
    const inner = closed ? line.slice(1, line.lastIndexOf('|'))
        : `${lead ? ' ' : ''}${line}${line.endsWith(' |') ? ' ' : ''}`;
    if (!inner.includes(bar)) return null;
    let at = closed ? 1 : -lead;
    // In markdown `\|` is a bar inside a cell. Shown without its backslash, a character for a character.
    const cells = inner.split(closed ? /(?<!\\)\|/ : bar).map(raw => {
        const text = raw.trim();
        const cell = { text: closed ? text.replace(/\\\|/g, '\u200B|') : text, at: at + raw.length - raw.trimStart().length };
        at += raw.length + bar.length;
        return cell;
    });
    if (cells.length > COLUMNS_MAX || (given && !widths.has(cells.length))) return null;
    if (cells.length > 2 || closed) return cells;
    // One bar alone may be a sentence's or a command's. `P(A | B)` and `{x | x > 0}` are not two cells; `1) Wash` is one.
    // The brackets count together: `[0, 50)` is whole.
    const cut = (t: string) => t.split(/[([{]/).length > t.split(/[)\]}]/).length;
    if (/^(?:\t| {2,})\S/.test(line)) return null;
    // A bracket opened before the bar and closed after it: the bar is the sentence's.
    if (cut(cells[0].text) && !cut(line)) return null;
    // A long meaning stands beside its short name; a paragraph with a bar near its end does not.
    return (above > 1 && widths.has(2) && cells[0].text.length <= CELL_MAX)
        || cells.every(c => c.text.length <= CELL_MAX && c.text.split('(').length <= c.text.split(')').length) ? cells : null;
}

/** The tables of a text: two or more rows in a row, blank lines between them or not. */
function tablesOf(text: string): Row[][] {
    const tables: Row[][] = [];
    let rows: Row[] = [];
    let blank = false;
    // Whether these rows have a blank line between them somewhere, and how wide they are: kept, not looked for again at every line of a long sheet.
    let gapped = false;
    let widths = new Set<number>();
    // A rule is only ever the first row or the second.
    const isRuled = () => rows.slice(0, 2).some(r => r.rule);
    let fence = '';
    const close = () => {
        // Bars at both ends are a table's only with the line under its headings: `|x| + |y|` has them too.
        const ruled = rows.some(r => r.rule), closed = rows.some(r => r.closed);
        const said = rows.filter(r => !r.rule);
        // A column of bars with nothing beside them is a drawing, or a file's own marks.
        const paired = said.some(r => r.cells.filter(c => c.text).length > 1);
        if ((ruled || !closed) && said.length > 1 && paired) {
            // Markdown with a bar at one side only (`| a | b`): no row has a word outside it.
            if (ruled && !closed) {
                if (said.every(r => !r.cells[0].text)) said.forEach(r => r.cells.shift());
                if (said.every(r => r.cells.length > 1 && !r.cells[r.cells.length - 1].text)) said.forEach(r => r.cells.pop());
            }
            tables.push(rows);
        }
        rows = [];
        gapped = false;
        widths = new Set();
    };
    const whole = text.split('\n');
    // A file written on Windows ends its lines in `\r`: no part of a cell, but it keeps its place.
    const lines = whole.map(l => (l.endsWith('\r') ? l.slice(0, -1) : l));
    let from = 0;
    lines.forEach((line, i) => {
        const to = from + whole[i].length;
        const mark = FENCE.exec(line)?.[1] ?? '';
        const last = rows[rows.length - 1];
        if (!line.trim()) blank = true;
        // A pipe in code is code, and a transcript's line keeps its time. A `#` over a column of numbers is no heading.
        else if (fence || mark || TIME.test(line) || (HEADING.test(line) && !/^#+\s+\|/.test(line))) {
            if (!fence) fence = mark;
            else if (mark.startsWith(fence)) fence = '';
            close();
            blank = false;
        } else {
            // Another line of headings with a rule under it, after a blank one: the next table.
            if (blank && isRuled() && isRule(lines[i + 1] ?? '') && !isLeftOut(lines[i + 1])) close();
            const rule = rows.length < 2 && !last?.rule && isRule(line) && !isLeftOut(line, last);
            // Across a blank line it joins only rows that have blank lines between them too, or one row of headings.
            const apart = rows.length < 2 ? (last?.cells.length ?? 0) > 2 : gapped;
            const joined = !blank || apart;
            const above = joined ? rows.length : 0;
            const wide = joined ? widths : NONE;
            let cells = rule ? [] : cellsOf(line, isRuled() && joined, above, wide);
            // A row with only its first cell filled names the rows under it.
            // In a Word table a blank line parts it from the rows above: the reader keeps it on the line over its first row, which has a blank line after it.
            const under = !cells && !!last && !last.rule && line.length <= 60 && !line.includes(' | ') ? cellsOf(lines[i + 1] ?? '', false, above, wide) : null;
            const group = !!under && (!blank || (under.length === last?.cells.length && !isClosed(lines[i + 1]) && !(lines[i + 2] ?? '').trim()));
            if (group) cells = [{ text: line.trim(), at: line.length - line.trimStart().length }];
            // A sheet leaves out a row's empty last cells; across a blank line a different width is another table,
            // and after rows with none between them, a sentence with a bar in it is a sentence, unless the rows hold sentences.
            const ended = rows.length > 1 && !gapped && cells?.length === 2 && /[.!?]\s*$/.test(line) && !/[.!?]$/.test(last?.cells[1]?.text ?? '');
            if (!cells || (blank && last && !last.rule && !rule && !group && (ended || last.cells.length !== cells.length))) close();
            if (cells && rows.length && blank) gapped = true;
            if (cells) {
                rows.push({ cells, from, to, rule, closed: isClosed(line) });
                widths.add(cells.length);
            }
            blank = false;
        }
        from = to + 1;
    });
    close();
    return tables;
}

/** Whether the first row names the columns: a line is drawn under it, or it has words where every row below has a number. */
function hasHead(table: Row[]): boolean {
    if (table[1].rule) return true;
    const [first, ...rest] = table.filter(r => !r.rule);
    // In two columns the first pair may be a name and its value, as every pair under it.
    return first.cells.length > 2 && rest.length > 1 && first.cells.every(c => c.text === '#' || (c.text && !/\d/.test(c.text)))
        && first.cells.some((_, i) => rest.every(r => r.cells.length < 2 || /\d/.test(r.cells[i]?.text ?? '')));
}

/** A PDF's paragraph with the breaks its page width made taken out, character for character. */
function reflow(text: string): string {
    const lines = text.split('\n');
    const widest = lines.reduce((w, l) => Math.max(w, l.trim().length), 0);
    let out = lines[0] ?? '';
    for (let i = 1; i < lines.length; i++) {
        const line = lines[i - 1].trimEnd();
        const next = lines[i];
        const full = line.length >= RUN_ON && line.length >= widest * 0.6;
        const goesOn = full && next.trim() !== '' && !LIST_ITEM.test(next);
        const split = goesOn && /\p{Ll}-$/u.test(line) && /^\p{Ll}/u.test(next);
        // A word cut in two at the line's end keeps its hyphen and closes up.
        out += (split ? '\u200B' : goesOn ? ' ' : '\n') + next;
    }
    return out;
}

/**
 * @param firstPage the page the text opens inside, for a PDF cut from a long one
 */
export function layOutPassage(content: string, start: number, end: number, firstPage: number | null = null): PassageLayout {
    const blocks: PassageBlock[] = [];
    let unit: PassageLayout['unit'] = null;
    let n: number | null = null;
    let current: number | null = null;

    const runsOf = (text: string, at: number): PassageRun[] => {
        const from = Math.min(Math.max(start - at, 0), text.length);
        const to = Math.min(Math.max(end - at, from), text.length);
        return [
            { text: text.slice(0, from), marked: false },
            { text: text.slice(from, to), marked: true },
            { text: text.slice(to), marked: false },
        ].filter(r => r.text);
    };
    const add = (kind: 'heading' | 'text', raw: string, at: number, shown = raw, time?: string) => {
        // Blank ends are dropped by their length, so the offset of the rest holds.
        const lead = shown.length - shown.trimStart().length;
        const text = shown.trim();
        if (text) blocks.push({ kind, runs: runsOf(text, at + lead), ...(time ? { time } : {}) });
    };
    const passed = (at: number) => { if (at <= start) n = current; };

    /** Paragraphs of a stretch; `printed` for a PDF's, whose lines are the page's. */
    const paragraphs = (text: string, at: number, printed: boolean) => {
        let from = 0;
        for (const m of [...text.matchAll(/\n[ \t\r]*\n\s*/g), null]) {
            const to = m ? m.index : text.length;
            const para = text.slice(from, to);
            if (printed) add('text', para, at + from, reflow(para));
            else lined(para, at + from);
            if (m) from = m.index + m[0].length;
        }
    };
    /** A paragraph of a deck, a web page or a transcript: its marked lines stand alone. */
    const lined = (para: string, at: number) => {
        let from = 0;
        let held = 0;
        const flush = (to: number) => { if (to > held) add('text', para.slice(held, to), at + held); };
        for (const line of para.split('\n')) {
            const slide = SLIDE.exec(line.trim());
            const heading = HEADING.exec(line);
            const time = TIME.exec(line);
            if (slide || heading || time) {
                flush(from);
                if (slide) {
                    unit = 'slide';
                    current = Number(slide[1]);
                    passed(at + from);
                    blocks.push({ kind: 'slide', n: current });
                } else if (heading) {
                    add('heading', line.slice(heading[0].length), at + from + heading[0].length);
                } else if (time) {
                    add('text', line.slice(time[0].length), at + from + time[0].length, undefined, time[1]);
                }
                held = from + line.length + 1;
            }
            from += line.length + 1;
        }
        flush(para.length);
    };

    /** A text without printed pages: its tables, and the paragraphs between them. */
    const written = (text: string) => {
        let from = 0;
        for (const table of tablesOf(text)) {
            paragraphs(text.slice(from, table[0].from), from, false);
            const rows = table.filter(r => !r.rule);
            blocks.push({
                kind: 'table',
                head: hasHead(table),
                width: rows.reduce((w, r) => Math.max(w, r.cells.length), 0),
                rows: rows.map(r => r.cells.map(c => runsOf(c.text, r.from + c.at))),
            });
            from = table[table.length - 1].to;
        }
        paragraphs(text.slice(from), from, false);
    };

    const ends = [...content.matchAll(PAGE_END)];
    if (ends.length || firstPage != null) {
        unit = 'page';
        let from = 0;
        let page = firstPage ?? Number(ends[0][1]);
        for (const m of [...ends, null]) {
            const to = m ? m.index : content.length;
            const text = content.slice(from, to);
            if (m) page = Number(m[1]);
            if (text.trim()) {
                current = page;
                passed(from);
                blocks.push({ kind: 'page', n: page });
                paragraphs(text, from, true);
            }
            if (m) { from = m.index + m[0].length; page += 1; }
        }
    } else {
        written(content);
    }
    return { blocks, unit, n };
}

/**
 * An address that opens a web page at the words: a text fragment, which a
 * browser that does not know it ignores. A long passage is named by its first
 * and last words, because one changed character in the middle would lose it.
 */
export function atWords(url: string, text: string): string {
    // Half of a character that takes two (a text cut there) has no address.
    const words = text.replace(/\p{Cs}/gu, '').replace(/\s+/g, ' ').trim();
    if (!words) return url;
    // A comma, a hyphen and an ampersand are the fragment's own punctuation.
    const part = (s: string) => encodeURIComponent(s).replace(/-/g, '%2D');
    const list = words.split(' ');
    const named = list.length > 12
        ? `${part(list.slice(0, 5).join(' '))},${part(list.slice(-5).join(' '))}`
        : part(words);
    return `${url}${url.includes('#') ? '' : '#'}:~:text=${named}`;
}
