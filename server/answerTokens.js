/**
 * Comparing a typed answer with a key without a model.
 *
 * Two verdicts are made from strings alone: the quick accept in ai.js
 * `checkAnswerWithAI` (a short answer that says the key is right before the
 * grader is asked) and feedQuality.js `sameAnswer` (the answer-key verifier's
 * agreement on a closed question). Both read an answer as a list of tokens:
 * words in any script (letters with their combining marks, so a vowel sign or
 * an Arabic vowel mark is part of the word), numbers with their sign and
 * decimals, and the signs of an expression or a relation (`+`, `-`, `×`, `/`,
 * `=`, `<`, `≤`, an arrow). Everything else is spacing or punctuation.
 *
 * Two answers agree when their tokens are the same once FILLER is left out:
 * the articles and copulas that wrap a word without changing what it names
 * ("the axon" and "axon", "de hond" and "hond", "is oxygen" and "oxygen").
 * Nothing else is forgiven: a negator ("not", "no", "не", "geen"), a
 * quantifier ("only", "all") or any other word is a different answer, and the
 * caller hands it to the model or reads it as disagreement. The set needs no
 * course language, because it is small and its words read the same way in
 * every language that has them.
 */

/** Articles: filler only when a word follows (a name like "vitamin a" ends on a letter). */
const ARTICLES = new Set([
    'the', 'a', 'an',
    'de', 'het', 'een',
    'der', 'die', 'das', 'ein', 'eine',
    'le', 'la', 'les', 'l', 'un', 'une',
    'el', 'los', 'las', 'una',
    'il', 'lo', 'gli',
]);

/** Copulas: filler anywhere. */
const COPULAS = new Set(['is', 'are', 'was', 'were', 'ist', 'sind', 'zijn']);

const SIGNS = '+\\-×/=≠≈<>≤≥±^%√→←↔⇌';
const TOKEN = new RegExp(
    `[\\p{L}\\p{M}]+|(?:(?<![\\p{L}\\p{M}\\p{N}])-)?\\p{N}+(?:\\.\\p{N}+)*|[${SIGNS}]`,
    'gu',
);

/** The tokens of an answer, lowercased; see the module comment. */
export function answerTokens(s) {
    return String(s ?? '')
        .normalize('NFC')
        .toLowerCase()
        .replace(/\$/g, '')
        // Unicode minus / en-dash / figure-dash all mean "minus" here.
        .replace(/[−‒–]/g, '-')
        // Two-character relations and arrows are the one-character signs.
        .replace(/<=/g, '≤').replace(/>=/g, '≥').replace(/!=/g, '≠').replace(/->/g, '→').replace(/<-/g, '←')
        .replace(/[*·⋅]/g, '×').replace(/÷/g, '/')
        // A hyphen inside a word ("well-known") joins two words, it subtracts
        // nothing.
        .replace(/(?<=[\p{L}\p{M}])-(?=\p{L})/gu, ' ')
        // Decimal comma is the norm in most of Europe, so "1,5" and "1.5" are
        // one number. Only between digits, so a list ("2, 3, 5") is untouched.
        .replace(/(\p{N}),(?=\p{N})/gu, '$1.')
        // A minus belongs to the number only when it PREFIXES one: "x - 3" is
        // a subtraction, "-3" a negative quantity.
        .match(TOKEN) || [];
}

const isWord = (t) => t != null && /^[\p{L}\p{M}]{2,}$/u.test(t);

/** The tokens that carry the answer: filler left out. */
function meaningTokens(tokens) {
    return tokens.filter((t, i) => !(COPULAS.has(t) || (ARTICLES.has(t) && isWord(tokens[i + 1]))));
}

/**
 * True when `a` and `b` say the same thing: the same words, numbers and signs
 * in the same order, once articles and copulas are left out. An answer that is
 * all filler says nothing and agrees with nothing.
 */
export function sameUpToFiller(a, b) {
    const x = meaningTokens(answerTokens(a));
    const y = meaningTokens(answerTokens(b));
    return x.length > 0 && x.length === y.length && x.every((t, i) => t === y[i]);
}
