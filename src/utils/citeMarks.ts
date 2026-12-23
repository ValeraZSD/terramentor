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

/**
 * `text` with one private character after each cited sentence it holds. A
 * citation whose words are not in this text (a turn is drawn in pieces, a
 * figure between them; a learner's own edit) is left out: its source is still
 * in the Sources line.
 */
export function placeCiteMarks(text: string, citations: readonly Citation[] | null | undefined): string {
    const clean = text.replace(MARK, '');
    if (!citations?.length) return clean;
    const skip = spansOf(clean);
    const skipped = (at: number) => skip.some(([from, to]) => at > from && at < to);
    const find = (near: string, from: number) => {
        for (let at = clean.indexOf(near, Math.max(0, from)); at >= 0; at = clean.indexOf(near, at + 1)) {
            if (!skipped(at + near.length)) return at + near.length;
        }
        return -1;
    };
    const placed: { at: number; own?: boolean; i: number }[] = [];
    let last = 0;
    let before: { near: string; entries: Set<number> } | null = null;
    citations.slice(0, MOST).forEach((c, i) => {
        if (!c.near) return;
        // Two sources of one sentence have the same words before them; the
        // same words and the same source again are the next such sentence.
        const same = before?.near === c.near;
        const again = same && before!.entries.has(c.entry);
        let end = find(c.near, again ? last - c.near.length + 1 : last - c.near.length);
        if (end < 0 && !again) end = find(c.near, 0);
        if (end < 0) return;
        if (same && !again) before!.entries.add(c.entry);
        else before = { near: c.near, entries: new Set([c.entry]) };
        last = end;
        placed.push({ ...placeOf(clean, end), i });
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

/**
 * The citations for one side of a side-by-side card. The words before a mark
 * were kept from the card's source, where a side's name can stand on the same
 * line ("Wrong: ..."), so a side is also looked through without it.
 */
export function sideCitations(side: string, citations: readonly Citation[]): Citation[] {
    return citations.map(c => (side.includes(c.near) ? c : { ...c, near: c.near.replace(/^[^:\n]{1,40}:\s+/, '') }));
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
