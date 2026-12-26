/**
 * A library document's extracted text laid out for reading, with the cited
 * words marked in it.
 *
 * The text is what the reader (server/extract.js, server/linkReader.js) took
 * from the file: a PDF's hard line breaks and `-- 3 of 12 --` page ends, a
 * deck's `## Slide 4`, a video's `[2:15]` lines, a web page's `# ` headings.
 * Drawn as they are, those marks are noise around the sentence somebody came to
 * read. Here they become page and slide names, headings and times.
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
    | { kind: 'text'; runs: PassageRun[]; time?: string };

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
        for (const m of [...text.matchAll(/\n[ \t]*\n\s*/g), null]) {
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
        paragraphs(content, 0, false);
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
