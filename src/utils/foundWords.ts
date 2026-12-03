// The words a conversation search asked for, marked where they stand in the
// opened conversation.
//
// The search (server/chatSearch.js) folds case, Latin accents and ё, and
// matches a word by its start; a one-letter word only as itself, except in a
// script written without spaces. The drawer marks the same words in what it
// drew, so the reader sees WHERE in a long answer the search found them, not
// only which message. tools/chat-search-gates.mjs holds the two rules equal.
//
// The marks are a CSS custom highlight (`::highlight(found-words)`, index.css):
// ranges over the drawn text, so React's tree is never touched and a re-render
// cannot leave a stray <mark> behind. A browser without the Highlight API draws
// no marks; the found message's tint (AssistantDrawer) still shows.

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
        // decomposed accent is matched as written rather than moved.
        for (const m of text.matchAll(WORD_RE)) {
            const word = fold(m[0].normalize('NFC'));
            if (!parts.some(p => wordAnswers(word, p))) continue;
            const r = doc.createRange();
            r.setStart(node, m.index!);
            r.setEnd(node, m.index! + m[0].length);
            ranges.push(r);
        }
    }
    return ranges;
}

const HIGHLIGHT = 'found-words';

/** Draw `ranges` as the found-words marks, replacing any drawn before; none clears them. */
export function paintFoundWords(ranges: Range[]): void {
    const registry = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS?.highlights;
    if (!registry || typeof Highlight === 'undefined') return;
    if (ranges.length) registry.set(HIGHLIGHT, new Highlight(...ranges));
    else registry.delete(HIGHLIGHT);
}
