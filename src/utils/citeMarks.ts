/**
 * The numbers an answer or a lesson shows after the sentences it took from a
 * source.
 *
 * The stored text has no number in it (a citation keeps the words BEFORE its
 * mark, `near`: server/passageLinks.js), so the text stays readable anywhere
 * and an answer written before the numbers existed is unchanged. Here each
 * mark is put back as one private character, which survives markdown, and
 * `rehypeCiteMarks` turns the character into an element after the sanitizer.
 */
import type { Citation } from '../types';

/** Plane 16 private use: no icon font and no file's text uses it. One character per citation. */
const FIRST = 0x10F000;
const MOST = 256;
/** Asked with `search`, never `test`: a global pattern keeps its place between calls. */
const MARK = /[\u{10F000}-\u{10F0FF}]/gu;

export const CITE_TAG = 'cite-mark';

/** Punctuation a number follows rather than splits from its sentence. */
const CLOSING = /[.,;:!?…。！？、，؟।”’"'»」』)\]]/;
/** Markdown that must close before the next character: `**Done.**¹` would not close. */
const EMPHASIS = /[*_~]/;
/** A fence, whose text is code or a drawing. A side-by-side card numbers its own sides (`sideCitations`), but for a pair drawn as its changed words. */
const FENCE = /(^|\n)(```|~~~)[\s\S]*?(?:\n\2|$)/g;
const BLOCK_MATH = /\$\$[\s\S]*?(?:\$\$|$)/g;

function spansOf(text: string): [number, number][] {
    const out: [number, number][] = [];
    for (const re of [FENCE, BLOCK_MATH]) for (const m of text.matchAll(re)) out.push([m.index, m.index + m[0].length]);
    return out;
}

/** A line that closes a block or is a rule: a character on it would break the block. */
const BLOCK_END = /^\s*(?:`{3,}|~{3,}|(?:[-*_]\s*){3,})\s*$/;

/**
 * Where the mark stands for `near` ending at `end`: after its full stop, inside
 * closing emphasis, in a table row's last cell. After a block of code, a
 * formula or a rule it stands on a line of its own (`own`).
 */
function placeOf(text: string, end: number): { at: number; own?: boolean } {
    const lineStart = text.lastIndexOf('\n', end - 1) + 1;
    const lineEnd = text.indexOf('\n', end) < 0 ? text.length : text.indexOf('\n', end);
    const line = text.slice(lineStart, end);
    if (BLOCK_END.test(line) || /\$\$\s*$/.test(line)) return { at: lineEnd, own: true };
    if (/^\s*\|/.test(line) && /\|\s*$/.test(line)) return { at: lineStart + line.trimEnd().length - 1 };
    let at = end;
    while (at < text.length && CLOSING.test(text[at])) at++;
    while (at > 0 && EMPHASIS.test(text[at - 1])) at--;
    return { at };
}

/** Where each copy of `near` outside the blocks of `text` ends, or inside them, counted as the server counts them (`countCopies`). */
function copiesOf(text: string, near: string, blocks = spansOf(text), inside = false): number[] {
    const out: number[] = [];
    for (let at = text.indexOf(near); at >= 0; at = text.indexOf(near, at + 1)) {
        const end = at + near.length;
        if (blocks.some(([from, to]) => end > from && end < to) === inside) out.push(end);
    }
    return out;
}

const pieces = new WeakMap<Citation[], Map<string, Citation[]>>();

/**
 * The citations for `piece` of a text that is drawn in pieces, `before` being
 * the pieces above it: each keeps its place in the list, one whose sentence
 * stands above has no words to be found by, and one that counts copies counts
 * them from here. The same list for the same piece, so nothing is drawn twice.
 */
export function pieceCitations(citations: Citation[] | null | undefined, before: string, piece: string): Citation[] | null | undefined {
    if (!citations?.length || !before) return citations;
    let known = pieces.get(citations);
    if (!known) pieces.set(citations, known = new Map());
    const key = `${before.length}:${piece.length}`;
    let list = known.get(key);
    if (!list) {
        list = citations.map(c => {
            if (!c.near) return c;
            if ((c.nth ?? 0) < 0) {
                const above = copiesOf(before, c.near, undefined, true).length;
                return !above ? c : c.nth! + above < 0 ? { ...c, nth: c.nth! + above } : { ...c, near: '' };
            }
            const nth = (c.nth ?? 0) - copiesOf(before, c.near).length;
            return nth < 0 ? { ...c, near: '' } : nth === (c.nth ?? 0) ? c : { ...c, nth };
        });
        known.set(key, list);
    }
    return list;
}

/**
 * `text` with one private character after each cited sentence it holds. A
 * citation whose words are not in this text (a turn is drawn in pieces, a
 * figure between them; a learner's own edit) is left out: its source is still
 * in the Sources line.
 */
export function placeCiteMarks(text: string, citations: readonly Citation[] | null | undefined): string {
    const clean = text.replace(MARK, '');
    if (!citations?.length) return clean;
    const blocks = spansOf(clean);
    const placed: { at: number; own?: boolean; i: number }[] = [];
    citations.slice(0, MOST).forEach((c, i) => {
        if (!c.near) return;
        const end = (c.nth ?? 0) < 0 ? undefined : copiesOf(clean, c.near, blocks)[c.nth ?? 0];
        if (end === undefined) return;
        const spot = placeOf(clean, end);
        // Two passages of one source under one sentence are one number, opening words that were found.
        const twin = placed.find(p => p.at === spot.at && citations[p.i].entry === c.entry);
        if (!twin) placed.push({ ...spot, i });
        else if (c.text && !citations[twin.i].text) twin.i = i;
    });
    placed.sort((a, b) => a.at - b.at || a.i - b.i);
    let out = '';
    let from = 0;
    for (const { at, own, i } of placed) {
        out += clean.slice(from, at);
        // A bare address would take the character into its link.
        if (/https?:\/\/\S*$/.test(clean.slice(Math.max(0, at - 300), at))) out += ' ';
        const mark = String.fromCodePoint(FIRST + i);
        out += own ? `\n\n${mark}\n` : mark;
        from = at;
    }
    return out + clean.slice(from);
}

/** The citations of `text` for one card in it: a sentence may stand in two cards and rest on another passage in each. */
export function cardCitations(citations: readonly Citation[], text: string, card: string): readonly Citation[] {
    const at = text.indexOf(card);
    if (at < 0 || !citations.some(c => (c.nth ?? 0) < 0)) return citations;
    const blocks = spansOf(text);
    return citations.map(c => {
        if (!c.near || !((c.nth ?? 0) < 0)) return c;
        const end = copiesOf(text, c.near, blocks, true)[-c.nth! - 1];
        return end > at && end <= at + card.length ? c : { ...c, near: '' };
    });
}

/**
 * The citations for one side of a side-by-side card. The words before a mark
 * were kept from the card's source, where a side's name can stand on the same
 * line ("Wrong: ..."), so a side is also looked through without it.
 */
export function sideCitations(side: string, citations: readonly Citation[]): Citation[] {
    return citations.map(c => (!((c.nth ?? 0) < 0) ? { ...c, near: '' } : { ...c, nth: 0, near: side.includes(c.near) ? c.near : c.near.replace(/^[^:\n]{1,40}:\s+/, '') }));
}

interface HastNode {
    type: string;
    tagName?: string;
    value?: string;
    properties?: Record<string, unknown>;
    children?: HastNode[];
}

/** Code and TeX: a character in one is removed, never drawn. */
const isVerbatim = (n: HastNode) => n.tagName === 'code' || n.tagName === 'pre'
    || (Array.isArray(n.properties?.className) && n.properties.className.some(c => String(c).startsWith('math')));

/** Each private character as `<cite-mark index="i">`. Runs after the sanitizer, which knows no such element. */
export function rehypeCiteMarks() {
    const walk = (node: HastNode, verbatim: boolean) => {
        for (const [k, v] of Object.entries(node.properties ?? {})) {
            if (typeof v === 'string' && v.search(MARK) >= 0) node.properties![k] = v.replace(MARK, '');
        }
        if (!node.children) return;
        const next: HastNode[] = [];
        for (const child of node.children) {
            if (child.type !== 'text' || (child.value ?? '').search(MARK) < 0) {
                walk(child, verbatim || isVerbatim(child));
                next.push(child);
                continue;
            }
            const value = child.value ?? '';
            if (verbatim) {
                next.push({ ...child, value: value.replace(MARK, '') });
                continue;
            }
            let from = 0;
            for (const m of value.matchAll(MARK)) {
                if (m.index > from) next.push({ type: 'text', value: value.slice(from, m.index) });
                next.push({ type: 'element', tagName: CITE_TAG, properties: { index: String(m[0].codePointAt(0)! - FIRST) }, children: [] });
                from = m.index + m[0].length;
            }
            if (from < value.length) next.push({ type: 'text', value: value.slice(from) });
        }
        node.children = next;
    };
    return (tree: unknown) => walk(tree as HastNode, false);
}
