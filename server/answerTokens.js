/**
 * Comparing a typed answer with a key without a model.
 *
 * Two verdicts are made from strings alone: the quick accept in ai.js
 * `checkAnswerWithAI` (a short answer that says the key is right before the
 * grader is asked) and feedQuality.js `sameAnswer` (the answer-key verifier's
 * agreement on a closed question). Both read an answer as a list of tokens:
 * words in any script (letters with their combining marks, so a vowel sign or
 * an Arabic vowel mark is part of the word), numbers with their sign and
 * decimals, and every other sign as a token of its own (`+`, `-`, `×`, `<`,
 * `≤`, brackets, a prime, `°`, `∪`, an arrow). Spacing and sentence
 * punctuation (commas, quotes, a full stop, a closing question mark) are not.
 *
 * Two answers agree when one is the other with FILLER added: the articles and
 * copulas that wrap a word without changing what it names ("the axon" and
 * "axon", "de hond" and "hond", "is oxygen" and "oxygen").
 * Nothing else is forgiven: a negator ("not", "no", "не", "geen"), a
 * quantifier ("only", "all") or any other word is a different answer, and the
 * caller hands it to the model or reads it as disagreement. The set needs no
 * course language, because it is small and its words read the same way in
 * every language that has them.
 */

/**
 * Articles: filler only where an article stands, at the start of the answer
 * (or after a copula) with a word after it. "vitamin a", "y = a sin x" and
 * "je la vois" keep theirs.
 */
const ARTICLES = new Set([
    'the', 'a', 'an',
    'de', 'het', 'een',
    'der', 'die', 'das', 'ein', 'eine',
    'le', 'la', 'les', 'l', 'un', 'une',
    'el', 'los', 'las', 'una',
    'il', 'lo', 'gli',
]);

/** Copulas: filler anywhere. Not "was": in German it asks "what". */
const COPULAS = new Set(['is', 'are', 'were', 'ist', 'sind']);

// A word, a number with its sign and decimals, or any other single sign: an
// operator, a relation, a bracket, a prime, a degree, a set or logic symbol.
const TOKEN = /[\p{L}\p{M}]+|(?:(?<![\p{L}\p{M}\p{N}])-)?\p{N}+(?:\.\p{N}+)*|[^\s\p{L}\p{M}\p{N}]/gu;

/** Does the dot at `i` stand between two digits or between two letters? */
function dotJoins(s, i) {
    const before = s[i - 1] ?? '';
    const after = s[i + 1] ?? '';
    return (/\p{N}/u.test(before) && /\p{N}/u.test(after))
        || (/[\p{L}\p{M}]/u.test(before) && /\p{L}/u.test(after));
}

/** The tokens of an answer, lowercased; see the module comment. */
export function answerTokens(s) {
    return String(s ?? '')
        .normalize('NFC')
        .toLowerCase()
        // Invisible format characters (direction marks, a zero-width space, a
        // soft hyphen) are no part of an answer; a zero-width non-joiner
        // separates two words as a space does.
        .replace(/\u200c/g, ' ')
        // An invisible plus keeps its meaning: a mixed number "2 1/2" pasted
        // from rendered maths is 2 + 1/2, never 21/2.
        .replace(/\u2064/g, '+')
        .replace(/\p{Cf}/gu, '')
        // Markdown around a copied option: code ticks or bold around the
        // whole answer. Inside an answer "**" is a power, so it stays.
        .replace(/^\s*(`+|\*\*)(.+)\1\s*$/u, '$2')
        .replace(/\$/g, '')
        // Unicode minus / en-dash / figure-dash all mean "minus" here.
        .replace(/[−‒–]/g, '-')
        // Two-character relations and arrows are the one-character signs.
        .replace(/<=/g, '≤').replace(/>=/g, '≥').replace(/!=/g, '≠').replace(/->/g, '→').replace(/<-/g, '←')
        // "*" is a product; a raised dot is its own sign (a dot product is
        // not a cross product).
        .replace(/\*/g, '×').replace(/·/g, '⋅').replace(/÷/g, '/')
        // A hyphen is a sign of its own: "L-glucose" is not "glucose", "x-y"
        // is not "xy", "--dry-run" is not "--dryrun". An apostrophe or a
        // Hebrew maqaf between letters parts two words ("l'eau").
        .replace(/(?<=[\p{L}\p{M}])['’־](?=\p{L})/gu, ' ')
        // ".5" is 0.5, never 5 (not after a letter or a dot: "x.5", "1..5").
        .replace(/(?<![\p{L}\p{M}\p{N}.])\.(?=\p{N})/gu, '0.')
        // Decimal comma is the norm in most of Europe, so "1,5" and "1.5" are
        // one number. Only between digits, so a list ("2, 3, 5") is untouched.
        .replace(/(\p{N}),(?=\p{N})/gu, '$1.')
        // Sentence punctuation is no part of an answer, in any script: commas,
        // quotes, a full stop, and a ? or … closing a word. A closing ! or :
        // stays: "n!" is a factorial, "else:" is code. A dot between two
        // digits is a decimal point and a dot between two letters joins a name
        // ("file.txt", "os.path"): both stay.
        .replace(/(?<=[\p{L}\p{M}]\s*)[?…。？؟।॥]+\s*$/u, '')
        .replace(/\./g, (dot, i, s) => (dotJoins(s, i) ? dot : ' '))
        .replace(/[,;"«»“”„¿¡、，；「」『』،؛।॥]/g, ' ')
        // A minus belongs to the number only when it PREFIXES one: "x - 3" is
        // a subtraction, "-3" a negative quantity.
        .match(TOKEN) || [];
}

const isWord = (t) => t != null && /^[\p{L}\p{M}]{2,}$/u.test(t);

/** Is token `i` of `tokens` filler where it stands? */
function isFiller(tokens, i) {
    const t = tokens[i];
    if (COPULAS.has(t)) return true;
    return ARTICLES.has(t) && isWord(tokens[i + 1]) && (i === 0 || COPULAS.has(tokens[i - 1]));
}

/**
 * True when `a` and `b` say the same thing: one is the other with articles or
 * copulas added, and nothing else. Filler is forgiven where one side has it
 * and the other does not, never swapped: "le tour" is not "la tour", "they
 * are" is not "they is".
 */
export function sameUpToFiller(a, b) {
    const x = answerTokens(a);
    const y = answerTokens(b);
    if (!x.length || !y.length) return false;
    const [short, long] = x.length <= y.length ? [x, y] : [y, x];
    let j = 0;
    for (let i = 0; i < long.length; i++) {
        if (j < short.length && long[i] === short[j]) j++;
        else if (!isFiller(long, i)) return false;
    }
    return j === short.length;
}
