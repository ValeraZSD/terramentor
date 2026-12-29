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

/** How far apart a query's words may start and still be one place. */
const TOGETHER = 200;

/** The first of `starts` (rising offsets of hits in `text`) where the most of `parts` stand together. */
export function bestHit(text: string, starts: number[], parts: string[]): number {
    // The whole word at each start says which parts it answers; a cut of the text could end inside one.
    const spots: number[][] = parts.map(() => []);
    const wordAt = new RegExp(WORD_RE.source, 'uy');
    for (const start of starts) {
        wordAt.lastIndex = start;
        const word = fold((wordAt.exec(text)?.[0] ?? '').normalize('NFC'));
        parts.forEach((p, i) => { if (wordAnswers(word, p)) spots[i].push(start); });
    }
    const next = parts.map(() => 0);
    let best = 0, most = 0;
    for (let i = 0; i < starts.length && most < parts.length; i++) {
        const together = spots.filter((at, p) => {
            while (at[next[p]] < starts[i]) next[p]++;
            return at[next[p]] < starts[i] + TOGETHER;
        }).length;
        if (together > most) { best = i; most = together; }
    }
    return best;
}

// Text a reader does not read as the message: what a screen reader alone
// hears, KaTeX's hidden MathML copy, controls (a "Save" under a diagram is not
// a word of the answer), drawn pictures, and form fields.
const SKIP = '.sr-only, .katex-mathml, button, [role="button"], svg, script, style, textarea, input, select';

/** Ranges over every word answering `parts` in the text under `root`, at most `limit` of them. */
export function foundRanges(root: Node, parts: string[], limit = Infinity): Range[] {
    const doc = root.ownerDocument ?? (root as Document);
    if (!parts.length || limit <= 0 || !doc?.createTreeWalker) return [];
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
            if (ranges.length >= limit) return ranges;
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

// Past this many words the rest stay unmarked: a frequent word in a very long
// conversation would otherwise add tens of thousands of elements at once.
export const FOUND_MAX = 4000;
// How far a box reaches past its word, in px: room for the rounded corners
// without covering the space to the next word.
const PAD_X = 1.5;
const PAD_Y = 1;

/** Is this a colour that paints (not `transparent`, not alpha 0)? */
function paints(colour: string): boolean {
    return Boolean(colour) && colour !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(colour);
}

/** Is this element a box layer? (`nodeType`, not `instanceof`: a node may come
 *  from another window.) */
function isFoundLayer(node: Node): boolean {
    return node.nodeType === 1 && (node as Element).classList.contains('found-layer');
}

/** Is this node one of ours (a box layer, or inside one)? */
function inFoundLayer(node: Node): boolean {
    const el = node.nodeType === 1 ? node as Element : node.parentElement;
    return Boolean(el?.closest('.found-layer'));
}

/**
 * Did these DOM changes come only from drawing or clearing the boxes? A
 * watcher that redraws on change must skip these, or every drawing would
 * schedule the next one.
 */
export function onlyFoundMarks(records: MutationRecord[]): boolean {
    return records.every(r => inFoundLayer(r.target)
        || (r.type === 'childList' && [...r.addedNodes, ...r.removedNodes].every(isFoundLayer)));
}

/** Can a `display` value hold a box layer? Inline fragments and `contents`
 *  are no box to place against, and a table and its inner parts (rows, row
 *  groups) take no other children; a cell can. */
function holdsLayer(display: string): boolean {
    return display === 'table-cell' || !(display === 'inline' || display === 'contents' || display.includes('table'));
}

/**
 * Draw a rounded box under each of `ranges`, inside `root`. Returns the
 * function that removes them.
 *
 * A box goes into a layer on its SURFACE: the nearest element (up to `root`)
 * that can hold a layer and paints a background, so a word in a question
 * bubble or a code block is marked on it rather than hidden behind it; that
 * clips or scrolls (a wide table's scroller), so the box is clipped and
 * scrolls with its word; or a collapsible's summary, which stays shown while
 * the rest of it is shut.
 *
 * The layer lies under the text. Where an element between the word and its
 * surface paints its own background (inline `code`, a table's header row),
 * that background would cover a box under it, so those words go in a layer
 * over the text instead (`found-over`), drawn as an edge with no fill so the
 * text keeps its own contrast.
 *
 * Boxes are placed against the layer's own drawn rectangle, divided by its
 * drawn-to-laid-out scale, so borders, scrolling, right-to-left and a scaled
 * panel need no arithmetic of their own. Reads and writes are batched: the
 * page is laid out once for the layers, once for the boxes. A layer is the
 * surface's FIRST child, so `:last-child` rules (the last paragraph's margin)
 * still find the content's own last block, and it carries `hidden` (shown
 * by its inline `display`), so `space-y-*` (`:not([hidden]) ~ :not([hidden])`)
 * does not give the block after it a gap.
 */
export function drawFoundBoxes(root: HTMLElement, ranges: Range[]): () => void {
    const doc = root.ownerDocument;
    const view = doc.defaultView;
    if (!ranges.length || !view || !canMarkFoundWords()) return () => {};
    type Place = { surface: HTMLElement; over: boolean };
    const placeOfParent = new Map<Element, Place>();
    const placeOf = (node: Node): Place => {
        const parent = node.parentElement ?? root;
        const known = placeOfParent.get(parent);
        if (known) return known;
        const place: Place = { surface: root, over: false };
        for (let el: HTMLElement | null = parent as HTMLElement; el && el !== root; el = el.parentElement) {
            const cs = view.getComputedStyle(el);
            const painted = paints(cs.backgroundColor);
            if (!holdsLayer(cs.display)) {
                if (painted) place.over = true;
                continue;
            }
            const clips = (cs.overflowX && cs.overflowX !== 'visible') || (cs.overflowY && cs.overflowY !== 'visible');
            if (clips || painted || el.tagName === 'SUMMARY') { place.surface = el; break; }
        }
        placeOfParent.set(parent, place);
        return place;
    };
    // Read: where each word is drawn, and which surfaces are positioned.
    const groups = new Map<HTMLElement, [Range[], Range[]]>();
    for (const r of ranges.slice(0, FOUND_MAX)) {
        const { surface, over } = placeOf(r.startContainer);
        let pair = groups.get(surface);
        if (!pair) groups.set(surface, pair = [[], []]);
        pair[over ? 1 : 0].push(r);
    }
    const unpositioned = new Set([...groups.keys()].filter(el => view.getComputedStyle(el).position === 'static'));
    const undo: (() => void)[] = [];
    const clear = () => { for (const u of undo.splice(0)) u(); };
    try {
        // Write: the empty layers. `isolation` makes the surface a stacking
        // context, so z-index -1 sits above the surface's own background and
        // below its text, and 1 above everything in it. Inline margin 0: a
        // `space-y-*` parent would push an absolute child down by its gap.
        const layers: [HTMLElement, Range[]][] = [];
        for (const [surface, pair] of groups) {
            const was = { position: surface.style.position, isolation: surface.style.isolation };
            const position = unpositioned.has(surface) ? 'relative' : surface.style.position;
            surface.style.position = position;
            surface.style.isolation = 'isolate';
            undo.push(() => {
                // Only what is still ours goes back: a style React set since is kept.
                if (surface.style.position === position) surface.style.position = was.position;
                if (surface.style.isolation === 'isolate') surface.style.isolation = was.isolation;
            });
            pair.forEach((rs, over) => {
                if (!rs.length) return;
                const layer = doc.createElement('span');
                layer.className = over ? 'found-layer found-over' : 'found-layer';
                layer.setAttribute('aria-hidden', 'true');
                layer.hidden = true;
                layer.style.cssText = `display:block;position:absolute;inset:0;margin:0;z-index:${over ? 1 : -1};pointer-events:none;user-select:none`;
                surface.prepend(layer);
                undo.push(() => layer.remove());
                layers.push([layer, rs]);
            });
        }
        // Read: every word's boxes, against its layer, FOUND_MAX in all (a
        // word wrapped over lines has a box per line).
        let left = FOUND_MAX;
        const plan: [HTMLElement, { x: number; y: number; w: number; h: number }[]][] = [];
        for (const [layer, rs] of layers) {
            if (left <= 0) break;
            const at = layer.getBoundingClientRect();
            const scale = layer.offsetWidth && at.width ? at.width / layer.offsetWidth : 1;
            const boxes: { x: number; y: number; w: number; h: number }[] = [];
            for (const r of rs) {
                if (left <= 0) break;
                for (const b of Array.from(r.getClientRects())) {
                    if (!b.width || !b.height || left <= 0) continue;
                    left--;
                    boxes.push({
                        x: (b.left - at.left) / scale - PAD_X,
                        y: (b.top - at.top) / scale - PAD_Y,
                        w: b.width / scale + 2 * PAD_X,
                        h: b.height / scale + 2 * PAD_Y,
                    });
                }
            }
            plan.push([layer, boxes]);
        }
        // Write: the boxes, one insertion per layer; a layer left empty (past
        // the cap, or every word in a shut collapsible) goes.
        for (const [layer] of layers) if (!plan.some(([l, boxes]) => l === layer && boxes.length)) layer.remove();
        for (const [layer, boxes] of plan) {
            const all = doc.createDocumentFragment();
            for (const b of boxes) {
                const box = doc.createElement('span');
                box.className = 'found-box';
                box.style.cssText = `position:absolute;left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px`;
                all.appendChild(box);
            }
            layer.appendChild(all);
        }
    } catch (e) {
        clear();
        throw e;
    }
    return clear;
}
