// Which of the numbered passages what the tutor just said can be read in.
//
// The tutor is asked to name its sources and mostly forgets while it speaks
// (4 of 86 replies on the real engine, though most were taken from the
// passages). The server has both texts, so it looks: a passage is named when
// most of what a statement is made of stands in it. Matching words, so it finds
// nothing across languages; the tutor's own naming counts there.

const words = new Intl.Segmenter(undefined, { granularity: 'word' });
/** Shared words that carry meaning, at least this many. */
const MIN_SHARED = 4;
/** ...and at least this much of the sentence. */
const MIN_PART = 0.5;
/** Endings differ between a spoken sentence and a written one: long words are compared by their beginning. */
const STEM = 6;

/** The words of a text that carry meaning: long ones, numbers and abbreviations; every word where a word is a sign or two. @param {string} text */
function terms(text) {
    /** @type {Set<string>} */
    const out = new Set();
    for (const { segment, isWordLike } of words.segment(String(text ?? '').normalize('NFKC'))) {
        if (!isWordLike) continue;
        const short = segment.length < 4;
        const dense = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u.test(segment);
        if (short && !(dense && segment.length > 1) && !/\d/.test(segment) && !/^\p{Lu}{2,}$/u.test(segment)) continue;
        out.add(segment.toLowerCase().slice(0, STEM));
    }
    return out;
}

/** @param {string} text */
const sentences = (text) => String(text ?? '').match(/[^.!?。！？؟।]+[.!?。！？؟।]*/g) || [];

/**
 * The numbers of the passages a spoken answer can be read in, in the order it comes to them. Sentence by
 * sentence, since praise and the next question around a statement stand in no file; a question asks for
 * what a passage says, it does not say it.
 * @param {string} said @param {{ n: number, content: string }[]} passages
 */
export function restsOn(said, passages) {
    /** @type {number[]} */
    const out = [];
    const theirs = passages.map(p => ({ n: p.n, terms: terms(p.content) }));
    for (const sentence of sentences(said)) {
        if (/[?？؟]\s*$/.test(sentence)) continue;
        const mine = [...terms(sentence)];
        let best = 0, most = 0;
        for (const p of theirs) {
            const shared = mine.filter(w => p.terms.has(w)).length;
            if (shared > most) { most = shared; best = p.n; }
        }
        if (most >= MIN_SHARED && most / mine.length >= MIN_PART && !out.includes(best)) out.push(best);
    }
    return out;
}
