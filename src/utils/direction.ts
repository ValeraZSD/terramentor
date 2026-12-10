// Reading direction for code that cannot use a logical CSS property: arrow
// keys, scroll positions, pointer maths. The interface is right to left when
// <html dir="rtl"> (an Arabic interface, `i18n/index.ts`); a chart or a code
// block can still be a left-to-right island inside it, so a caller that has
// the element passes it and gets the direction that element is laid out in.

export function isRtl(el?: Element | null): boolean {
    const node = el ?? (typeof document !== 'undefined' ? document.documentElement : null);
    if (!node) return false;
    return getComputedStyle(node).direction === 'rtl';
}

/** ArrowLeft/ArrowRight as "towards the start/end of the line": in right to
 *  left, the key that points at the next item is ArrowLeft. Code written for
 *  left to right passes the key through this and keeps its own logic. */
export function inlineArrow(key: string, el?: Element | null): string {
    if ((key === 'ArrowLeft' || key === 'ArrowRight') && isRtl(el)) {
        return key === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
    }
    return key;
}

/** A sideways pointer movement as "towards the end of the line": a drag
 *  that nests a row by moving it inwards moves LEFT in right to left. */
export function inlineDelta(dx: number, el?: Element | null): number {
    return isRtl(el) ? -dx : dx;
}

/** The pointer's distance from the window's inline-start edge: what a panel
 *  docked at the start is as wide as while its edge is dragged. */
export function fromInlineStart(clientX: number): number {
    return isRtl() ? window.innerWidth - clientX : clientX;
}

/** How far a horizontally scrolled box is from its inline start. In right to
 *  left, `scrollLeft` starts at 0 and goes NEGATIVE as the box scrolls towards
 *  its end, so a test like `scrollLeft > 4` never fires there. */
export function scrolledFromStart(el: Element): number {
    return Math.abs(el.scrollLeft);
}

const FSI = String.fromCharCode(0x2068);
const PDI = String.fromCharCode(0x2069);

/** Course text (a topic or course name) placed inside an interface sentence,
 *  as an interpolated value. Each name keeps its own direction and its words
 *  stay together: "Near {{topic}} · {{course}}" in Arabic otherwise laid both
 *  English names out as one run, and the cut at the line's end took the
 *  START of the topic. */
export function isolate(text: string | null | undefined): string {
    return text ? FSI + text + PDI : '';
}

/** A letter of a script written right to left. */
const RTL_LETTER = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u;

/** The direction a piece of course text is written in, read from its first
 *  letter as a browser's `dir="auto"` does; `undefined` when it has none
 *  (a number, a formula's symbols). For a box that holds the text with other
 *  lines that should line up with it (an Arabic word over its meaning). */
export function textDirection(text: string | null | undefined): 'rtl' | 'ltr' | undefined {
    const first = String(text ?? '').match(/\p{L}/u)?.[0];
    return first ? (RTL_LETTER.test(first) ? 'rtl' : 'ltr') : undefined;
}

/** What is not words: a formula (`$\frac{a}{b}$`), a LaTeX command, markup
 *  (`<b>`, `&nbsp;`), a code block, inline code, a link's address and an
 *  Anki tag (`[sound:x.mp3]`) carry Latin letters that say nothing about the
 *  sentence they sit in. A tag opens with a letter, so "a < b … c > d" in a
 *  sentence stays words; an unclosed code block runs to the end of the text.
 *  Tags and Anki tags are bounded, so an unclosed `<` or `[a:` costs one short
 *  scan, not one to the end of the text. */
const NOT_WORDS = /\$\$[\s\S]*?\$\$|\$[^$\n]*\$|\\[A-Za-z]+|<\/?[A-Za-z!][^<>]{0,300}>|&#?\w{1,12};|```[\s\S]*?(?:```|$)|`[^`\n]*`|\]\([^()\s]*\)|https?:\/\/\S+|\[[a-z]+:[^[\]]{0,300}\]/g;
/** Tags that mark part of a word ("<b>Photo</b>synthesis", "H<sub>2</sub>O"):
 *  removed without a space, so the word stays one. Every other match (a line
 *  break, a paragraph, a formula) separates words. */
const INLINE_TAG = /^<\/?(?:a|abbr|b|del|em|font|i|ins|kbd|mark|q|s|small|span|strong|sub|sup|u)\b/i;
const notWord = (match: string) => (INLINE_TAG.test(match) ? '' : ' ');

/** Words written right to left and left to right. A word is what spaces
 *  separate, read by its first letter: "H2O" is one Latin word, and a
 *  Persian "می‌دهد" with its zero-width non-joiner is one Persian word. A
 *  lone left-to-right letter is a variable or an option's label ("a < b",
 *  "A)"), not a word; a lone Persian "و" ("and") is a word. */
function countWords(text: string | null | undefined): { rtl: number; ltr: number } {
    let rtl = 0;
    let ltr = 0;
    for (const token of String(text ?? '').replace(NOT_WORDS, notWord).split(/\s+/)) {
        const letters = token.match(/\p{L}/gu);
        if (!letters) continue;
        if (RTL_LETTER.test(letters[0])) rtl++;
        else if (letters.length > 1) ltr++;
    }
    return { rtl, ltr };
}

/** The direction a sentence of course text is written in, by the script most
 *  of its words are in. "HTML چیست؟" is a Persian question that opens with a
 *  Latin word: by its first letter (`dir="auto"`) it is laid out left to right
 *  with its question mark at the wrong end. Words, not letters: one long
 *  English term ("Photosynthesis") must not outweigh the Persian sentence
 *  around it. `undefined` on a tie ("HTML چیست؟" in a Persian course,
 *  "Translate: کتاب" in an English one) and when there are no words: the box
 *  then takes the interface's direction, which is the course's own far more
 *  often than not. For a box course text sits in: an option, a step. */
export function ownDirection(text: string | null | undefined): 'rtl' | 'ltr' | undefined {
    const { rtl, ltr } = countWords(text);
    if (rtl === ltr) return undefined;
    return rtl > ltr ? 'rtl' : 'ltr';
}

/** As `ownDirection`, for the element that draws the text itself (a question,
 *  a card face): text with no words at all, a number or a formula, is laid
 *  out left to right, as maths is in every script, or "3 + 4" reads "4 + 3"
 *  in a right-to-left interface. */
export function contentDirection(text: string | null | undefined): 'rtl' | 'ltr' | undefined {
    const { rtl, ltr } = countWords(text);
    if (rtl === ltr) return rtl || !String(text ?? '').trim() ? undefined : 'ltr';
    return rtl > ltr ? 'rtl' : 'ltr';
}
