// What a learner selected in a course's text, read for "Explain" and "Add as card".
//
// Pure DOM reading, no React, so the jsdom gate drives it directly
// (tools/select-explain-gates.mjs). Nothing here asks a model: a selection
// only ever becomes a request when the learner presses a button.
//
// WHERE: an element made a region by `explainRegion()` (a lesson, a question,
// a topic's Overview or Material, a flashcard, a check's review) names the
// topic its text belongs to; inside it, only text under a `data-explainable`
// element is offered. One host (`SelectionExplain`, mounted once in the
// layout) serves every region, so a new place to read course text needs the
// two attributes and nothing else.

/** Longest selection Explain takes. The server holds the same number (`EXPLAIN_SELECTION_MAX`). */
export const SELECTION_MAX = 300;
/** Longest sentence sent with it, cut around the selection. The server's `EXPLAIN_SENTENCE_MAX`. */
export const SENTENCE_MAX = 600;
/** Longest stretch of the lesson part sent with it, cut around the selection. The server's `EXPLAIN_PART_MAX`. */
export const PART_MAX = 4000;
/** A card's front is a term, not a passage: this many characters and words at most. */
export const TERM_MAX = 60;
export const TERM_WORDS_MAX = 6;

/** Only text inside an element carrying this attribute is offered (the lesson's own text). */
export const EXPLAINABLE_ATTR = 'data-explainable';

/**
 * What the text around a selection is, which the model is told: a lesson part,
 * a question with its answer and feedback, a topic's own text (Overview,
 * Material), a flashcard. The server's `EXPLAIN_KINDS`.
 */
export const EXPLAIN_KINDS = ['lesson', 'question', 'text', 'card'] as const;
export type ExplainKind = typeof EXPLAIN_KINDS[number];

const REGION_ATTR = 'data-explain-node';

export interface ExplainRegion {
    element: HTMLElement;
    nodeId: number;
    title: string;
    kind: ExplainKind;
    /** A question not answered yet, a card not turned yet: Explain would be its answer key. */
    locked: boolean;
}

/**
 * The attributes that make an element a place Explain is offered: the topic
 * its text belongs to and what kind of text it is. `locked` while the text is
 * still a test (a question before its answer, a card before its back is
 * shown): the help comes after the answer, never during it, as `AnswerHelp`'s
 * does. Nothing at all without a topic: there is nothing to explain it from.
 */
export function explainRegion(
    nodeId: number | null | undefined,
    title: string | null | undefined,
    kind: ExplainKind,
    { locked = false }: { locked?: boolean } = {},
): Record<string, string> {
    if (typeof nodeId !== 'number' || !Number.isInteger(nodeId) || nodeId <= 0) return {};
    return {
        [REGION_ATTR]: String(nodeId),
        'data-explain-title': title ?? '',
        'data-explain-kind': kind,
        ...(locked ? { 'data-explain-locked': '' } : {}),
    };
}

/** The region both ends of the selection sit in; null for none, or for two different ones. */
export function selectionRegion(sel: Selection | null): ExplainRegion | null {
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    const start = elementOf(range.startContainer)?.closest<HTMLElement>(`[${REGION_ATTR}]`);
    const end = elementOf(range.endContainer)?.closest<HTMLElement>(`[${REGION_ATTR}]`);
    if (!start || start !== end) return null;
    const nodeId = Number(start.getAttribute(REGION_ATTR));
    if (!Number.isInteger(nodeId) || nodeId <= 0) return null;
    const named = start.getAttribute('data-explain-kind') ?? '';
    const kind = (EXPLAIN_KINDS as readonly string[]).includes(named) ? named as ExplainKind : 'lesson';
    return {
        element: start, nodeId, kind,
        title: start.getAttribute('data-explain-title') ?? '',
        locked: start.hasAttribute('data-explain-locked'),
    };
}

/** Inside a drawn visual a selection is its labels, without the picture they label. */
const VISUAL = 'svg, canvas, iframe, img, video, [data-visual]';
const BLOCK = 'p, li, td, th, blockquote, h1, h2, h3, h4, h5, h6, dd, dt, figcaption, pre';

export interface LessonSelection {
    /** What was selected, maths as its TeX (`$…$`), whitespace collapsed. */
    text: string;
    /** The sentence (or sentences) it sits in, bounded by SENTENCE_MAX. */
    sentence: string;
    /** The lesson part it sits in, read the same way, bounded by PART_MAX around the selection. */
    part: string;
    /** Longer than SELECTION_MAX: Explain is greyed with the reason. */
    tooLong: boolean;
    /** Short enough to be a card's front. */
    term: boolean;
}

/** 'visual': inside a drawing. 'locked': in a question or card not answered yet. */
export type SelectionRefusal = 'visual' | 'locked';

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The element a boundary sits in (a text node's parent). */
function elementOf(node: Node | null): Element | null {
    if (!node) return null;
    return node.nodeType === 1 ? node as Element : node.parentElement;
}

/**
 * The text of a fragment as a reader means it: a KaTeX formula is its TeX
 * source between dollars, not the three copies KaTeX draws (MathML, the HTML
 * glyphs and the annotation).
 */
function readable(frag: DocumentFragment | Element): string {
    const box = frag.ownerDocument!.createElement('div');
    box.appendChild(frag.cloneNode(true));
    for (const k of Array.from(box.querySelectorAll('.katex'))) {
        const tex = k.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
        k.replaceWith(box.ownerDocument.createTextNode(tex ? ` $${tex}$ ` : ' '));
    }
    // A stray half of a formula that was not inside a whole .katex.
    for (const m of Array.from(box.querySelectorAll('.katex-mathml, .katex-html'))) m.remove();
    // A drawing the selection runs across: its labels are not the lesson's sentence.
    for (const v of Array.from(box.querySelectorAll(VISUAL))) v.replaceWith(' ');
    for (const br of Array.from(box.querySelectorAll('br'))) br.replaceWith(' ');
    return box.textContent ?? '';
}

/** Sentences of a block, by the platform's own rules where it has them. */
function sentences(text: string, lang?: string): { start: number; end: number }[] {
    const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<{ index: number; segment: string }> } }).Segmenter;
    if (Seg) {
        const out: { start: number; end: number }[] = [];
        for (const s of new Seg(lang || undefined, { granularity: 'sentence' }).segment(text)) {
            out.push({ start: s.index, end: s.index + s.segment.length });
        }
        return out;
    }
    const out: { start: number; end: number }[] = [];
    const re = /[^.!?。！？]+(?:[.!?。！？]+|$)\s*/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) && m[0]) out.push({ start: m.index, end: m.index + m[0].length });
    return out.length ? out : [{ start: 0, end: text.length }];
}

/** The sentence around [from, to) of `text`, cut to SENTENCE_MAX around the selection. */
export function sentenceAround(text: string, from: number, to: number, lang?: string): string {
    const parts = sentences(text, lang).filter(s => s.end > from && s.start < Math.max(to, from + 1));
    const start = parts.length ? parts[0].start : 0;
    const end = parts.length ? parts[parts.length - 1].end : text.length;
    let s = text.slice(start, end);
    if (s.length > SENTENCE_MAX) {
        const mid = Math.max(0, from - start - Math.floor((SENTENCE_MAX - (to - from)) / 2));
        s = s.slice(mid, mid + SENTENCE_MAX);
    }
    return squash(s);
}

/** `text` cut to `max` characters, the window centred on position `at`. */
export function windowAround(text: string, at: number, max: number): string {
    if (text.length <= max) return text;
    const start = Math.min(Math.max(0, at - Math.floor(max / 2)), text.length - max);
    return text.slice(start, start + max);
}

/** A selection short enough, and on one line, to be a card's front. */
export function isTerm(text: string): boolean {
    return text.length > 0 && text.length <= TERM_MAX && text.split(' ').length <= TERM_WORDS_MAX;
}

/**
 * Read the current selection if it lies inside `root`'s explainable text.
 *
 * null: nothing selected, or not (wholly) in this lesson's text.
 * 'visual': inside a drawn visual, refused in words by the caller.
 */
export function readLessonSelection(sel: Selection | null, root: Element | null, lang?: string): LessonSelection | SelectionRefusal | null {
    if (!sel || !root || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0).cloneRange();
    const startEl = elementOf(range.startContainer);
    const endEl = elementOf(range.endContainer);
    if (!startEl || !endEl || !root.contains(startEl) || !root.contains(endEl)) return null;
    const startHome = startEl.closest(`[${EXPLAINABLE_ATTR}]`);
    if (!startHome || startHome !== endEl.closest(`[${EXPLAINABLE_ATTR}]`) || !root.contains(startHome)) return null;
    if (startEl.closest(VISUAL) || endEl.closest(VISUAL)) return 'visual';

    // A boundary inside a formula takes the whole formula: half of its glyphs
    // mean nothing, and its TeX is what the model can read.
    const kStart = startEl.closest('.katex');
    if (kStart) range.setStartBefore(kStart);
    const kEnd = endEl.closest('.katex');
    if (kEnd) range.setEndAfter(kEnd);

    const text = squash(readable(range.cloneContents()));
    if (!text) return null;

    // The block holding BOTH ends: a selection running from one paragraph into
    // the next reads its sentences across the two, not the first one's tail.
    const common = elementOf(range.commonAncestorContainer)?.closest(BLOCK);
    const block = common && startHome.contains(common) ? common : startHome;
    // The sentence and the part are read on first use (the press), not on
    // every selectionchange of a drag: across paragraphs `block` is the whole part.
    let sentence: string | undefined;
    const readSentence = () => {
        if (!block.contains(range.startContainer)) return text;
        const before = block.ownerDocument.createRange();
        before.selectNodeContents(block);
        before.setEnd(range.startContainer, range.startOffset);
        const whole = readable(block);
        const lead = readable(before.cloneContents());
        // Measured on the same reading, so a formula before the selection
        // counts as its TeX on both sides.
        const from = Math.min(lead.length, whole.length);
        const to = Math.min(whole.length, from + readable(range.cloneContents()).length);
        return sentenceAround(whole, from, to, lang) || text;
    };
    // The part the selection sits in, so a pronoun or "this rule" in the
    // sentence can be read the way the lesson meant it.
    const readPart = () => {
        const toStart = startHome.ownerDocument.createRange();
        toStart.selectNodeContents(startHome);
        toStart.setEnd(range.startContainer, range.startOffset);
        return windowAround(squash(readable(startHome)), squash(readable(toStart.cloneContents())).length, PART_MAX);
    };
    // Read late, the lesson may have changed under the selection since (a part
    // streamed in, a drawing redrawn, a text node replaced): the range then
    // holds other text, and the selection goes alone rather than with a
    // sentence and part that are not the ones the learner saw.
    let same: boolean | undefined;
    const unchanged = () => (same ??= startHome.isConnected && squash(readable(range.cloneContents())) === text);
    let part: string | undefined;
    return {
        text, tooLong: text.length > SELECTION_MAX, term: isTerm(text),
        get sentence() {
            sentence ??= unchanged() ? readSentence() : text;
            return sentence;
        },
        get part() {
            part ??= unchanged() ? readPart() : '';
            return part;
        },
    };
}
