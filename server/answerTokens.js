/**
 * Comparing a typed answer with a key without a model.
 *
 * Used by the quick accept of a typed answer (`markedByKey`) and by
 * feedQuality.js `sameAnswer`. Both read an answer as a list of tokens: words in any script
 * (letters with their combining marks), numbers with sign and decimals, and
 * every other sign as a token of its own (`+`, `×`, `≤`, brackets, `°`, an
 * arrow). Spacing and sentence punctuation are not tokens.
 *
 * Two answers agree when one is the other with FILLER added: the articles and
 * copulas that wrap a word without changing what it names ("the axon" and
 * "axon"). Nothing else is forgiven: a negator, a quantifier or any other word
 * is a different answer, and the caller hands it to the model. The set needs no
 * course language, because it is small and reads the same in every language
 * that has it.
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
        .replace(/^\s*(`+(?!`)|\*\*)(.+)\1\s*$/u, '$2')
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

/**
 * The answers a slash key names: "gold/au" and "colour/color" are two ways to
 * say one answer, so either is the whole of it. Only words split, and only a
 * word of four letters or more stands for the key alone: "km/h", "mg/kg",
 * "tcp/ip" and "1/2" are one answer each, and "au" goes to the checker. Two
 * such words are one answer only when they are spellings of one word, the same
 * but for a vowel ("colour/color", "gray/grey"): "push"
 * is half of "push/pull", and the checker reads the question to know that.
 */
function keyAlternatives(key) {
    const parts = key.split('/').map(s => s.trim());
    if (parts.length < 2 || !parts.every(p => /^[\p{L}\p{M}\s]+$/u.test(p))) return [key];
    const long = parts.filter(p => p.replace(/[^\p{L}]/gu, '').length >= 4);
    const frame = (s) => s.toLowerCase().replace(/[aeiou\s]/g, '');
    return long.every(p => frame(p) === frame(long[0])) ? [key, ...long] : [key];
}

/**
 * How the key alone marks a typed answer right, with no model: 'same' (its own
 * words), 'says' (a short answer that says it), or null when a checker has to
 * read it. `exact` (code, a task that tests form): only the key as typed,
 * whitespace aside. Read by the grader (ai.js `checkAnswerWithAI`) and by the
 * route guard, which asks for the learner's yes only when a model is needed
 * (modelPermission.js).
 *
 * 'says' is the same words, numbers and signs, in any script, up to an article
 * or a copula ("axon" for "the axon", "hond" for "de hond"), or one of a slash
 * key's alternatives ("gold" for "gold/au"). Containment is never enough: "not
 * oxygen" holds "oxygen", "котлета" holds "кот", "2x+3-1" holds "2x+3", and
 * one item of a listed key ("red, blue") is half an answer. Any other word, a
 * negator or a quantifier above all, goes to the checker.
 */
export function markedByKey(correctAnswer, userAnswer, { exact = false } = {}) {
    const plain = (s) => (exact ? s.replace(/\s+/g, ' ').trim() : s.toLowerCase().trim());
    const user = plain(userAnswer);
    const key = plain(correctAnswer);
    if (user === key) return 'same';
    return !exact && key.length < 10 && user.length < 15 && keyAlternatives(key).some(k => sameUpToFiller(user, k)) ? 'says' : null;
}
