// Which words of the tutor's have been heard, from how much of the voice has been played.
//
// The engine sends its voice and the text of it side by side, with no time on
// either. A piece of text comes with the first sound of its own words and
// covers about the second of voice after it, up to where the next piece came:
// measured on 1,585 words of real answers, half of the words fall within a
// quarter of a second of that and nine in ten within 0.6 s, where drawn as they
// arrive they run 1.4 s ahead.
//
// One rule for the page (what it draws) and the server (what it keeps of an
// answer that was cut off), so the two never tell a different story.

/** A piece of what the tutor says; `at`: how much voice had been sent before it, in ms. */
export interface SpokenPiece { at: number; text: string }

/** A word is heard this long after the sound its piece came with. */
const BEHIND_MS = 100;
/** How much voice the newest piece covers, until the next one says so. */
const PIECE_MS = 1000;

const LETTER = /[\p{L}\p{M}\p{N}'’-]/u;
/** Written without spaces between words: each character stands for itself. */
const NO_SPACES = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;
const MARK = /\p{M}/u;

/** How much of `text` is begun once `share` (0 to 1) of its time has passed: whole words, with the comma or full stop after them. */
function begun(text: string, share: number): number {
    if (share >= 1) return text.length;
    if (share < 0) return 0;
    const chars = [...text];
    let i = Math.floor(chars.length * share);
    // Between two words, the one before it is the last one heard.
    if (!LETTER.test(chars[i]) && i > 0) { while (i > 0 && !LETTER.test(chars[i])) i--; }
    // The piece opens with the space before its first word.
    while (i < chars.length && !LETTER.test(chars[i])) i++;
    const alone = i < chars.length && NO_SPACES.test(chars[i]);
    i++;
    while (i < chars.length && (alone ? MARK : LETTER).test(chars[i])) i++;
    while (i < chars.length && !LETTER.test(chars[i]) && !/\s/.test(chars[i])) i++;
    return chars.slice(0, i).join('').length;
}

/** Two parts of one answer, said with a stop between them: the engine writes the second as a beginning, with no space before it. */
export function joinSpoken(before: string, after: string): string {
    if (!before || /\s$/.test(before) || !/^[\p{L}\p{N}]/u.test(after) || NO_SPACES.test(after[0])) return before + after;
    // It began a new sentence rather than going on with this one.
    const anew = /^(?!I(?![\p{L}\p{M}]))\p{Lu}/u.test(after) && !/[.!?…:。！？؟।]["'”’»)\]]*$/.test(before);
    return `${before}${anew ? '…' : ''} ${after}`;
}

/** The words begun by the time `heard` ms of the voice have been played, as a number of characters of all the pieces together. */
export function wordsHeard(pieces: readonly SpokenPiece[], heard: number): number {
    let length = 0;
    for (let i = 0; i < pieces.length; i++) {
        const { at, text } = pieces[i];
        const from = at + BEHIND_MS;
        // Pieces that came with no voice between them share the time up to the next one that had some.
        let first = i, last = i;
        while (first > 0 && pieces[first - 1].at === at) first--;
        while (last + 1 < pieces.length && pieces[last + 1].at === at) last++;
        const to = Math.min(last + 1 < pieces.length ? pieces[last + 1].at + BEHIND_MS : Infinity, from + PIECE_MS * (last - first + 1));
        const n = last - first + 1, k = i - first;
        const mine = from + (to - from) * k / n;
        // The first word is there with the first sound.
        const start = i === 0 ? at : mine;
        if (heard < start) return length;
        const part = begun(text, (heard - start) / (from + (to - from) * (k + 1) / n - start));
        length += part;
        if (part < text.length) return length;
    }
    return length;
}
