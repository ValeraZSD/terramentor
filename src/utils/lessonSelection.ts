// What a learner selected in a course's text, read for "Explain" and "Add as card".
//
// Pure DOM reading, no React, so the jsdom gate drives it directly
// (tools/select-explain-gates.mjs). Nothing here asks a model: a selection
// only ever becomes a request when the learner presses a button.
//
// WHERE: an element made a region by `explainRegion()` (a lesson, a question,
// a topic's Overview, Material or the learner's notes, a flashcard in the feed) names the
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
    /** A question not answered yet, a card not turned yet: Explain says what
     *  the words mean and nothing that answers it, and the item hears of it. */
    unanswered: boolean;
}

/**
 * Sent on a region (bubbling) when Explain is pressed in it while it is
 * `unanswered`: its answer, given now, was helped (`useExplainHelp`). The
 * region's `item` names which one, where one element holds several.
 */
export const EXPLAIN_HELP_EVENT = 'explainhelp';

/**
 * The attributes that make an element a place Explain is offered: the topic
 * its text belongs to and what kind of text it is. `unanswered` while the text
 * is still a test (a question before its answer, a card before its back is
 * shown): Explain still works there, on the selected words alone, and the
 * region is told (`EXPLAIN_HELP_EVENT`), so the answer that follows counts as
 * helped. `uncounted`, with `unanswered`: the surface leaves that answer out
 * of what it records, and the Explain panel says so. `item` names the item,
 * where one list holds several.
 * Nothing at all without a topic: there is nothing to explain it from.
 */
export function explainRegion(
    nodeId: number | null | undefined,
    title: string | null | undefined,
    kind: ExplainKind,
    { unanswered = false, uncounted = false, item }: { unanswered?: boolean; uncounted?: boolean; item?: string | number } = {},
): Record<string, string> {
    if (typeof nodeId !== 'number' || !Number.isInteger(nodeId) || nodeId <= 0) return {};
    return {
        [REGION_ATTR]: String(nodeId),
        'data-explain-title': title ?? '',
        'data-explain-kind': kind,
        ...(unanswered ? { 'data-explain-unanswered': '' } : {}),
        ...(unanswered && uncounted ? { 'data-explain-uncounted': '' } : {}),
        ...(item != null ? { 'data-explain-item': String(item) } : {}),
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
        unanswered: start.hasAttribute('data-explain-unanswered'),
    };
}

/** Inside a drawn visual a selection is its labels, without the picture they label. */
const VISUAL = 'svg, canvas, iframe, img, video, [data-visual]';
const BLOCK = 'p, li, td, th, blockquote, h1, h2, h3, h4, h5, h6, dd, dt, figcaption, pre';

/** A piece of a reading: words, or one formula's TeX (`math`). */
export interface ReadingPart {
    math: boolean;
    text: string;
}

export interface LessonSelection {
    /** What was selected, maths as its TeX (`$…$`), whitespace collapsed. */
    text: string;
    /** The same, in pieces, so a formula can be drawn and a dollar sign in the words stays one. */
    parts: ReadingPart[];
    /** The sentence (or sentences) it sits in, bounded by SENTENCE_MAX. */
    sentence: string;
    /** The lesson part it sits in, read the same way, bounded by PART_MAX around the selection. */
    part: string;
    /** A card made from it: the selection as its front, its sentence as the line under it (null when
     *  the same), both written as card text is (`cardText`: a dollar sign in the words escaped). */
    card: { front: string; extra: string | null };
    /** Longer than SELECTION_MAX: Explain is greyed with the reason. */
    tooLong: boolean;
    /** Short enough to be a card's front. */
    term: boolean;
}

/** 'visual': inside a drawing, whose labels mean nothing without it. */
export type SelectionRefusal = 'visual';

/**
 * A formula's TeX is marked in a reading by two private-use characters, not by
 * dollars, so a dollar sign in the words (a price, a shell variable) is never
 * taken for a formula's edge. A reading leaves this file with the marks read
 * out as `$` (`unmark`: what the model gets), as card text (`cardText`), and
 * the selection in `parts` too (what the panel quotes, its formulas drawn).
 */
const MATH_OPEN = String.fromCharCode(0xE001);
const MATH_CLOSE = String.fromCharCode(0xE002);
const MARKS = new RegExp(`[${MATH_OPEN}${MATH_CLOSE}]`, 'g');
const unmark = (s: string) => s.replace(MARKS, '$');
const WORD_JOINER = String.fromCharCode(0x2060);
/**
 * The space a formula is read with on either side, so its TeX never runs into
 * a word: one character, as long as a space, so offsets measured on a raw
 * reading hold, and told apart from a space that was on the page.
 */
const PAD = String.fromCharCode(0xE003);
const BLANK = new RegExp(`[\\s${PAD}]`);
const PAD_BY_SPACE = new RegExp(`${PAD}(?=\\s|$)|(?<=\\s|^)${PAD}`, 'g');
const PAD_BEFORE_PUNCTUATION = new RegExp(`(?<=${MATH_CLOSE})${PAD}(?=[,.;:!?)\\]])`, 'g');
const PAD_AFTER_BRACKET = new RegExp(`(?<=[(\\[])${PAD}(?=${MATH_OPEN})`, 'g');

/**
 * Whitespace collapsed. A formula's pad goes where the page already has a
 * space (French "$x$ ?", a paragraph or cell after it), before a comma or a
 * full stop, and after an opening bracket; anywhere else it reads as a space.
 * The word joiner that keeps punctuation on a formula's line
 * (`bindMathPunctuation`) was not on the page either.
 */
const squash = (s: string) => s.split(WORD_JOINER).join('')
    .replace(PAD_BY_SPACE, '').replace(PAD_BEFORE_PUNCTUATION, '').replace(PAD_AFTER_BRACKET, '')
    .split(PAD).join(' ').replace(/\s+/g, ' ').trim();

/** A dollar sign in the words, with the backslashes right before it. */
const WORD_DOLLAR = /(\\*)\$/g;

/**
 * A marked reading as a card's text is written: markdown with `$…$` maths,
 * where a dollar sign in the words is escaped (and a backslash before it), so
 * on the card a price reads as a price and only a formula as a formula.
 */
const cardText = (marked: string) => partsOf(marked)
    .map(p => (p.math ? `$${p.text}$` : p.text.replace(WORD_DOLLAR, (_, slashes: string) => `${slashes}${slashes}\\$`)))
    .join('');

/** A marked reading in pieces: its words, and each formula's TeX apart. */
function partsOf(marked: string): ReadingPart[] {
    const [lead, ...rest] = marked.split(MATH_OPEN);
    const out: ReadingPart[] = lead ? [{ math: false, text: lead }] : [];
    for (const piece of rest) {
        const at = piece.indexOf(MATH_CLOSE);
        const tex = at < 0 ? piece : piece.slice(0, at);
        const after = at < 0 ? '' : piece.slice(at + 1);
        if (tex) out.push({ math: true, text: tex });
        if (after) out.push({ math: false, text: after });
    }
    return out;
}

/** The element a boundary sits in (a text node's parent). */
function elementOf(node: Node | null): Element | null {
    if (!node) return null;
    return node.nodeType === 1 ? node as Element : node.parentElement;
}

/** Elements that stand as their own block: read with a space before them,
 *  since JSX puts none between siblings (`<p>a</p><p>b</p>` reads "ab"). */
const SPACED = `${BLOCK}, div, section, article, header, footer, aside, nav, figure, table, tr, ul, ol, dl, details, summary, form, fieldset, [data-stem-paragraph]`;
/** A question's options and the like: apart, as tiles, unless they sit inside a line of text. */
const TILE = 'button, label';
/**
 * Where the sentence of a question not answered yet is read from: one
 * paragraph, one option, one paragraph of a stem (`MathText` with `lines`), or
 * what a surface marks as one (`data-explain-unit`, a drill's prompt). Read
 * from the whole question, a word in one option would carry every option.
 */
const UNIT = `${BLOCK}, ${TILE}, [data-stem-paragraph], [data-explain-unit]`;
/** A field a typed answer shows in, read as its value. */
const FIELD = 'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="number"]';

/**
 * The text of a fragment as a reader means it: a KaTeX formula is its TeX
 * source between marks (`MATH_OPEN`, `MATH_CLOSE`; dollars once read out by
 * `unmark`), not the three copies KaTeX draws (MathML, the HTML
 * glyphs and the annotation); a typed answer is what was typed; what is
 * hidden from every reader is left out; blocks and tiles read apart.
 * `from` is the element a fragment was cut out of: a range inside one
 * paragraph clones its children, not the paragraph they sit in.
 */
function readable(frag: DocumentFragment | Element, from?: Element | null): string {
    const outer = from?.closest(BLOCK) ?? null;
    const box = frag.ownerDocument!.createElement('div');
    box.appendChild(frag.cloneNode(true));
    for (const k of Array.from(box.querySelectorAll('.katex'))) {
        const tex = k.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
        k.replaceWith(box.ownerDocument.createTextNode(tex ? `${PAD}${MATH_OPEN}${tex}${MATH_CLOSE}${PAD}` : ' '));
    }
    // A stray half of a formula that was not inside a whole .katex.
    for (const m of Array.from(box.querySelectorAll('.katex-mathml, .katex-html'))) m.remove();
    // Hidden from every reader (a copy of a question's options laid out only
    // to be measured, an icon's glyph): not text anyone reads there.
    for (const h of Array.from(box.querySelectorAll('[aria-hidden="true"]'))) h.remove();
    // The number of a source after a sentence (CiteNumber): not the lesson's words.
    for (const c of Array.from(box.querySelectorAll('[data-cite]'))) c.remove();
    // A drawing the selection runs across: its labels are not the lesson's sentence.
    for (const v of Array.from(box.querySelectorAll(VISUAL))) v.replaceWith(' ');
    for (const br of Array.from(box.querySelectorAll('br'))) br.replaceWith(' ');
    // A field's text is only its first value; what shows is its value (a
    // cloned field keeps it). A blank inside a sentence reads in its place.
    for (const f of Array.from(box.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(FIELD))) {
        f.replaceWith(box.ownerDocument.createTextNode(f.tagName === 'TEXTAREA' ? ` ${f.value} ` : f.value));
    }
    // Only a space BEFORE each: a fragment cut off inside a block then reads
    // as far as the whole block does, so lengths measured on both agree.
    for (const b of Array.from(box.querySelectorAll(SPACED))) b.before(' ');
    for (const b of Array.from(box.querySelectorAll(TILE))) if (!(b.parentElement?.closest(BLOCK) ?? outer)) b.before(' ');
    return box.textContent ?? '';
}

/** A range's text read as `readable` reads it, knowing where it was cut from. */
function readRange(r: Range): string {
    return readable(r.cloneContents(), elementOf(r.commonAncestorContainer));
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

    const marked = squash(readRange(range));
    if (!marked) return null;
    const text = unmark(marked);

    // The block holding BOTH ends: a selection running from one paragraph into
    // the next reads its sentences across the two, not the first one's tail.
    const common = elementOf(range.commonAncestorContainer)?.closest(BLOCK);
    const block = common && startHome.contains(common) ? common : startHome;
    // The sentence and the part are read on first use (the press), not on
    // every selectionchange of a drag: across paragraphs `block` is the whole part.
    // A question not answered yet (asked at the press, as `SelectionExplain`
    // does): only the one unit both ends sit in (`UNIT`), or the selection alone.
    const sealedNow = () => !!startEl.closest('[data-explain-unanswered]');
    const sentences: { open?: string; sealed?: string } = {};
    const readSentence = (sealed: boolean) => {
        const unit = sealed ? elementOf(range.commonAncestorContainer)?.closest(UNIT) : block;
        const home = unit && startHome.contains(unit) ? unit : null;
        if (!home || !home.contains(range.startContainer)) return marked;
        // How much of the block's reading comes before a point in it, measured
        // on the same reading as the whole: a formula before the selection
        // counts as its TeX, a block as its leading space, on both sides. The
        // whole is read from home's contents too, as `upTo` reads them: read
        // with home itself, it gained home's own leading space, and every
        // offset fell one short (in a script with no space after a full stop,
        // the sentence before the selection).
        const upTo = (node: Node, offset: number) => {
            const r = home.ownerDocument.createRange();
            r.selectNodeContents(home);
            r.setEnd(node, offset);
            return readRange(r).length;
        };
        const all = home.ownerDocument.createRange();
        all.selectNodeContents(home);
        const whole = readRange(all);
        let from = Math.min(upTo(range.startContainer, range.startOffset), whole.length);
        let to = Math.min(whole.length, Math.max(from, upTo(range.endContainer, range.endOffset)));
        // An end on the edge of a block lands on the space read between two.
        while (from < to && BLANK.test(whole[from])) from++;
        while (to > from && BLANK.test(whole[to - 1])) to--;
        return sentenceAround(whole, from, to, lang) || marked;
    };
    // The part the selection sits in, so a pronoun or "this rule" in the
    // sentence can be read the way the lesson meant it.
    const readPart = () => {
        const toStart = startHome.ownerDocument.createRange();
        toStart.selectNodeContents(startHome);
        toStart.setEnd(range.startContainer, range.startOffset);
        return windowAround(squash(readable(startHome, startHome.parentElement)), squash(readRange(toStart)).length, PART_MAX);
    };
    // Read late, the lesson may have changed under the selection since (a part
    // streamed in, a drawing redrawn, a text node replaced): the range then
    // holds other text, and the selection goes alone rather than with a
    // sentence and part that are not the ones the learner saw.
    let same: boolean | undefined;
    const unchanged = () => (same ??= startHome.isConnected && squash(readRange(range)) === marked);
    let part: string | undefined;
    const markedSentence = () => {
        const sealed = sealedNow();
        const key = sealed ? 'sealed' : 'open';
        sentences[key] ??= unchanged() ? readSentence(sealed) : marked;
        return sentences[key];
    };
    return {
        text, parts: partsOf(marked), tooLong: text.length > SELECTION_MAX, term: isTerm(text),
        get sentence() {
            return unmark(markedSentence());
        },
        get card() {
            const sentence = markedSentence();
            return { front: cardText(marked), extra: sentence !== marked ? cardText(sentence) : null };
        },
        get part() {
            part ??= unchanged() ? unmark(readPart()) : '';
            return part;
        },
    };
}
