// The words a conversation search asked for, marked where they stand in the
// opened conversation.
//
// The search (server/chatSearch.js) folds case, Latin accents and ё, and
// matches a word by its start; a one-letter word only as itself, except in a
// script written without spaces. The drawer marks the same words in what it
// drew, so the reader sees WHERE in a long answer the search found them, not
// only which message. tools/chat-search-gates.mjs holds the two rules equal.
//
// The marks are boxes drawn UNDER the text, rounded and a little wider than
// the word (`.found-box`, index.css). The text nodes are never split or
// wrapped, so React's tree keeps its own nodes and a re-render cannot leave a
// stray <mark> behind: each box sits in a layer of its own, appended to the
// element whose background the word is drawn on, and goes with `clear()`.

const QUERY_MAX = 200;
const TERMS_MAX = 12;
const WORD_RE = /[\p{L}\p{N}\p{M}]+/gu;
const NO_SPACE_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Bopomofo}]/u;

/** One character folded the way the search index matches it: case, Latin accents, ё. */
function foldChar(c: string): string {
    if (c === 'ё' || c === 'Ё') return 'е';
    const d = c.normalize('NFD');
    return (/^\p{Script=Latin}/u.test(d) ? d.replace(/\p{M}+/gu, '') : c).toLowerCase();
}
const fold = (s: string) => Array.from(s, foldChar).join('');

/** The folded words of a query, as the server reads them (queryTerms, then each term's words). */
export function queryParts(q: string): string[] {
    return String(q ?? '').normalize('NFC').slice(0, QUERY_MAX).split(/\s+/)
        .map(w => w.replace(/"/g, ''))
        .filter(w => /[\p{L}\p{N}]/u.test(w))
        .slice(0, TERMS_MAX)
        .flatMap(w => fold(w).match(WORD_RE) || []);
}

/** Does a folded word answer a folded query word? */
function wordAnswers(word: string, part: string): boolean {
    const whole = part.length < 2 && !NO_SPACE_SCRIPT.test(part);
    return whole ? word === part : word.startsWith(part);
}

/** Where the words answering `parts` stand in `text`: `[start, end)` offsets. */
export function wordHits(text: string, parts: string[]): [number, number][] {
    if (!parts.length) return [];
    const hits: [number, number][] = [];
    for (const m of text.matchAll(WORD_RE)) {
        const word = fold(m[0].normalize('NFC'));
        if (parts.some(p => wordAnswers(word, p))) hits.push([m.index!, m.index! + m[0].length]);
    }
    return hits;
}

// Text a reader does not read as the message: what a screen reader alone
// hears, KaTeX's hidden MathML copy, controls (a "Save" under a diagram is not
// a word of the answer), drawn pictures, and form fields.
const SKIP = '.sr-only, .katex-mathml, button, [role="button"], svg, script, style, textarea, input, select';

/** Ranges over every word answering `parts` in the text under `root`. */
export function foundRanges(root: Node, parts: string[]): Range[] {
    const doc = root.ownerDocument ?? (root as Document);
    if (!parts.length || !doc?.createTreeWalker) return [];
    const ranges: Range[] = [];
    const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.nodeValue ?? '';
        if (!text.trim() || node.parentElement?.closest(SKIP)) continue;
        // Offsets index the node's own text: matched on it as it stands, so a
        // decomposed accent is matched as written rather than moved. A word
        // split over two elements (a link around half of it) is not found.
        for (const [a, b] of wordHits(text, parts)) {
            const r = doc.createRange();
            r.setStart(node, a);
            r.setEnd(node, b);
            ranges.push(r);
        }
    }
    return ranges;
}

/** Can this browser measure where words are drawn? Without it there is nothing to walk the text for. */
export function canMarkFoundWords(): boolean {
    return typeof Range !== 'undefined' && typeof Range.prototype.getClientRects === 'function';
}

/** The first range that is drawn somewhere (one inside a hidden element has no box). */
export function firstShown(ranges: Range[]): Range | undefined {
    return ranges.find(r => { const b = r.getBoundingClientRect(); return b.width > 0 || b.height > 0; });
}

// Past this many boxes the rest stay unmarked: a frequent word in a very long
// conversation would otherwise add tens of thousands of elements at once.
const BOXES_MAX = 4000;
// How far a box reaches past its word, in px: room for the rounded corners
// without covering the space to the next word.
const PAD_X = 1.5;
const PAD_Y = 1;

/** Is this a colour that paints (not `transparent`, not alpha 0)? */
function paints(colour: string): boolean {
    return Boolean(colour) && colour !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(colour);
}

/**
 * Draw a rounded box under each of `ranges`, inside `root`. Returns the
 * function that removes them. A box goes into the nearest element (up to
 * `root`) that paints a background, in a layer below that element's content:
 * a word in a question bubble or a code block is marked on the bubble, not
 * hidden behind it. Every position is read before anything is written, so
 * the page is laid out once however many boxes there are.
 */
export function drawFoundBoxes(root: HTMLElement, ranges: Range[]): () => void {
    const doc = root.ownerDocument;
    const view = doc.defaultView;
    if (!ranges.length || !view || !canMarkFoundWords()) return () => {};
    const surfaceOfParent = new Map<Element, HTMLElement>();
    const surfaceOf = (node: Node): HTMLElement => {
        const parent = node.parentElement ?? root;
        let found = surfaceOfParent.get(parent);
        if (found) return found;
        found = root;
        for (let el: HTMLElement | null = parent as HTMLElement; el && el !== root; el = el.parentElement) {
            if (paints(view.getComputedStyle(el).backgroundColor)) { found = el; break; }
        }
        surfaceOfParent.set(parent, found);
        return found;
    };
    // Read: every box, placed against its surface's padding box (scrolled
    // content included, so a box in a scrolled code block moves with it).
    const plan = new Map<HTMLElement, { x: number; y: number; w: number; h: number }[]>();
    const origin = new Map<HTMLElement, { x: number; y: number }>();
    let count = 0;
    for (const r of ranges) {
        if (count >= BOXES_MAX) break;
        const surface = surfaceOf(r.startContainer);
        let o = origin.get(surface);
        if (!o) {
            const b = surface.getBoundingClientRect();
            o = { x: b.left + surface.clientLeft - surface.scrollLeft, y: b.top + surface.clientTop - surface.scrollTop };
            origin.set(surface, o);
            plan.set(surface, []);
        }
        for (const b of Array.from(r.getClientRects())) {
            if (!b.width || !b.height) continue;
            plan.get(surface)!.push({ x: b.left - o.x - PAD_X, y: b.top - o.y - PAD_Y, w: b.width + 2 * PAD_X, h: b.height + 2 * PAD_Y });
            if (++count >= BOXES_MAX) break;
        }
    }
    // Write: one layer per surface. `isolation` makes the surface a stacking
    // context, so the layer's z-index -1 sits above the surface's own
    // background and below its text. Inline margin 0: a `space-y-*` parent
    // would push an absolute child down by its gap.
    const undo: (() => void)[] = [];
    for (const [surface, boxes] of plan) {
        if (!boxes.length) continue;
        const was = { position: surface.style.position, isolation: surface.style.isolation };
        if (view.getComputedStyle(surface).position === 'static') surface.style.position = 'relative';
        surface.style.isolation = 'isolate';
        const layer = doc.createElement('span');
        layer.className = 'found-layer';
        layer.setAttribute('aria-hidden', 'true');
        layer.style.cssText = 'position:absolute;inset:0;margin:0;z-index:-1;pointer-events:none;user-select:none';
        for (const b of boxes) {
            const box = doc.createElement('span');
            box.className = 'found-box';
            box.style.cssText = `position:absolute;left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px`;
            layer.appendChild(box);
        }
        surface.appendChild(layer);
        undo.push(() => {
            layer.remove();
            surface.style.position = was.position;
            surface.style.isolation = was.isolation;
        });
    }
    return () => { for (const u of undo) u(); };
}
