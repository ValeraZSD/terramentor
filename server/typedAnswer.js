// One answer against its key: a typed gap and a picked option. The browser
// imports this file too, so the screens that mark here and the server's own
// marking cannot differ.
//
// Typography is not graded: capitals, quotes, commas, the hyphen in "e-mail".
// A sign that makes another answer is: -3 is not 3, x > 2 is not x < 2, 10^-3
// is not 10^3. Where the same characters can be either ("x-2", "B-12"), a
// learner who left the sign out is right and one who typed another is not.
// One limit: a dash before a letter that is also a word ending ("-e", "-s") may
// be left out, so -a is a there; -x, -π and -a/b are read as the minus they are.
//
// No lookbehind: this ships to browsers that did not all have it.
import { inPlainSigns } from './typedNumber.js';

/**
 * A typed answer reduced to its letters, digits and word boundaries: case,
 * whitespace runs and every other character folded away, by DELETION, so
 * `don't` and `dont` are one answer. Diacritics stay (`één` is not `een`). NFC
 * first: which of two spellings of `é` arrives depends on the keyboard.
 *
 * For comparing texts by their words. Marking uses `sameTyped`, which also
 * reads the signs this one drops.
 * @param {unknown} value
 */
export function normalizeTyped(value) {
    return String(value ?? '')
        .normalize('NFC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]+/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
}

// Marks that may be left out, as one private character each while a text is read.
const MAYBE = Object.freeze({
    HYPHEN: '\uE000', // "x-2", "B-12", "OH-": a minus, or nothing
    POWER: '\uE001', // "x^2", "m²": a caret, or nothing ("m2")
    GROUP: '\uE002', // "1,250": a decimal mark, or nothing (thousands)
    COLON: '\uE003', // "10:30", "3:1": a dot, a fraction bar, or nothing
    TIMES: '\uE004', // "N·m", "2·x", "Lehrer*innen": a space, or nothing
    PLUS: '\uE005', // "+3": a plus, or nothing
});
/** @type {Record<string, string>} What each may stand for besides nothing. */
const STANDS_FOR = { [MAYBE.HYPHEN]: '-', [MAYBE.POWER]: '^', [MAYBE.GROUP]: '.', [MAYBE.COLON]: './', [MAYBE.TIMES]: ' ', [MAYBE.PLUS]: '+' };
const POINT = '\uE010';
/** The longest text read by its signs. A longer one is prose, compared by its words. */
const LONGEST = 500;

// In these scripts a vowel is a combining mark, so a mark is spelling. Elsewhere
// it is a stress or a reading aid ("за́мок", كِتاب) that may be left out.
const VOWEL_MARKS = /[\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Thai}\p{Script=Lao}\p{Script=Tibetan}\p{Script=Myanmar}\p{Script=Khmer}]/u;

/** What a minus before letters belongs to, and not the dash of an ending ("-ed", "-s"): x, π, kx, a/b, e^x, cos x. */
const MATHS = /^\s*(?:[bcfhjkpqvwxyz]+(?!\p{L})|[βγδζθκλμνξπρστφχψω][a-z]{0,2}(?!\p{L})|(?:infty|infinity)(?!\p{L})|(?:sqrt|sin|cos|tan|cot|sec|csc|log|ln|exp)(?=\s*(?:[\d^\uE001]|\p{L}(?!\p{L})))|\p{L}(?:\s*[\d^+=<>≤≥≠\uE001\uE004]|\s-\s*\S|-\d|\/\p{L}(?!\p{L})))/u;

/** What stands beside a sign: a number, one letter (a variable), a word, another sign, or nothing. */
/** @param {string} text @param {boolean} before @returns {'num' | 'one' | 'word' | 'sign' | 'none'} */
function neighbour(text, before) {
    const s = before ? text.trimEnd() : text.trimStart();
    const letters = (before ? /[\p{L}\p{M}]+$/u : /^[\p{L}\p{M}]+/u).exec(s)?.[0] ?? '';
    if (letters) return letters.replace(/\p{M}/gu, '').length > 1 ? 'word' : 'one';
    const ch = before ? s.slice(-1) : s.slice(0, 1);
    if (/[\p{N}∞]/u.test(ch) || (!before && /^\p{Sc}\s*\d/u.test(s))) return 'num';
    return /[-+*/^=<>≤≥≠±\uE000-\uE005]/.test(ch) ? 'sign' : 'none';
}

/** What a `-`, `+` or `/` is where it stands: the sign, a sign that may be left out, or typography ('').
 * @param {string} sign @param {string} left @param {string} right */
function signHere(sign, left, right) {
    const a = neighbour(left, true);
    const b = neighbour(right, false);
    const open = /\s$/.test(left);
    const apart = /^\s/.test(right);
    const amount = (/** @type {string} */ side) => side === 'num' || side === 'one';
    if (sign === '/') return (a === 'num' && amount(b)) || (b === 'num' && amount(a)) || (a === 'one' && b === 'one') ? '/' : '';
    // "Na+", "SO4 2-", "C++": a sign that closes its word.
    const closes = a !== 'none' && !open && (b === 'none' || apart || (sign === '+' && b === 'sign'));
    if (sign === '+') {
        if (closes) return '+';
        // "+3" is 3, and a plus between words is typography ("Ctrl+C").
        if (b === 'none') return '';
        if (a === 'none' || a === 'sign') return MAYBE.PLUS;
        if (open && !apart && a === 'word') return '';
        return a !== 'num' && b !== 'num' && (a === 'word' || b === 'word') ? '' : '+';
    }
    if (closes && !(amount(a) && amount(b))) return a === 'num' ? '-' : MAYBE.HYPHEN;
    if (b === 'none') return '';
    if (a === 'none' || a === 'sign' || (open && !apart)) {
        if (b === 'num' || a === 'sign' || (amount(a) && b === 'one') || MATHS.test(right)) return '-';
        return b === 'one' ? MAYBE.HYPHEN : '';
    }
    if (a === 'num' && b === 'num') return '-';
    if (amount(a) && amount(b)) return open ? '-' : MAYBE.HYPHEN;
    return !open && (a === 'num' || b === 'num') ? MAYBE.HYPHEN : '';
}

/**
 * The text as it is marked: letters, digits, single spaces, and the signs that
 * are part of the answer, each written one way.
 * @param {unknown} value
 */
function markedText(value) {
    if (String(value ?? '').length > LONGEST) return normalizeTyped(value);
    let s = inPlainSigns(String(value ?? '').normalize('NFC')).toLowerCase()
        // "H₂O" is typed "H2O".
        .replace(/[₀-₉]/g, d => String(d.charCodeAt(0) - 0x2080)).replace(/[₊⁺]/g, '+').replace(/₋/g, '-')
        .replace(/[‐‑]/g, '-').replace(/∆/g, 'δ').replace(/♯/g, '#').replace(/♭/g, 'b').replace(/√/g, 'sqrt').replace(/÷/g, '/').replace(/∶/g, ':')
        // "<strong>" is typed "strong", an arrow is typed any way.
        .replace(/<\/?([a-z][a-z0-9-]*)((?:\s+[a-z-]+="[^"]*")*)\s*\/?>/g, '$1$2')
        .replace(/=>(?=\s*\d)/g, '≥')
        // But "x<-y" is less than minus y.
        .replace(/<?[-=]{1,2}>|<-(?!\s*\d|[.,∞\p{Sc}]|\p{L}(?!\p{L})|sqrt)|[←-⇿⟵-⟿]/gu, '')
        .replace(/<=|=<|[≦⩽]/g, '≤').replace(/>=|[≧⩾]/g, '≥').replace(/!=|=?\/=|<>/g, '≠').replace(/\+(?:\s?\/\s?)?-(?=\s*\d)/g, '±')
        // "x -= 1" and "x *= 2" are not "x = 1".
        .replace(/-=/g, '\uE012=').replace(/\*=/g, '\uE013=')
        // "the **cell** wall": the marks of bold and italic text.
        .replace(/(^|[^\p{L}\p{N}*])(\*{1,3})([^\s*](?:[^*]*[^\s*])?)\2(?![\p{L}\p{N}*])/gu, '$1$3')
        .replace(/[()[\]{}]/g, '')
        // A date or a list of numbers, its one mark repeated: "31-12-2026", "1,000,000".
        .replace(/\d+([-/.,:])\d+(?:\1\d+)+/g, m => m.replace(/\D/g, ''))
        // "1,234.56": the last mark is the decimal one.
        .replace(/(^|[^\d.,])(\d{1,3})([.,])(\d{3})([.,])(\d+)/g, (m, before, a, group, b, mark, c) => (group === mark ? m : `${before}${a}${b}${POINT}${c}`))
        .replace(/(\d+)[.,](\d+)/g, (_, a, b) => `${a}${/^[1-9]\d{0,2}$/.test(a) && b.length === 3 ? MAYBE.GROUP : POINT}${b}`)
        .replace(/(^|[\s=<>≤≥≠±*/^+-])[.,](?=\d)/g, `$10${POINT}`)
        .replace(/(\d):(?=\d)/g, `$1${MAYBE.COLON}`)
        // "3×4", "3 * 4" and "3x4" are one product; beside a letter its sign may go.
        .replace(/([\p{L}\p{N}]) ?\*\* ?(?=[-+]?[\p{L}\p{N}])/gu, '$1^').replace(/(\d)\s*[x×*·⋅∙•∗]\s*(?=\d)/g, '$1x').replace(/[×*·⋅∙•∗∘]/g, MAYBE.TIMES)
        // A charge: "Ca^2+" is typed "Ca2+".
        .replace(/ ?\^ ?(\d*) ?\^?([-+])(?!\s?[\p{L}\p{N}])/gu, '$1$2')
        .replace(/ ?\^ ?\+?/g, '^')
        .replace(/([^\s^])\^(?=[-\p{L}\p{N}])/gu, (_, base) => `${base}${/\d/.test(base) ? '^' : MAYBE.POWER}`)
        .replace(/^\s*[=≈~]+/, '');
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        out += ch === '-' || ch === '+' || ch === '/' ? signHere(ch, out.slice(-60), s.slice(i + 1, i + 60)) : ch;
    }
    return out
        .replace(/(^|[^\p{L}\p{N}])(\p{L})#/gu, '$1$2\uE011')
        .replace(/=+\s*$/, '')
        // Any other mathematical sign is its own ("A ∪ B" is not "A ∩ B").
        .replace(/[^\p{L}\p{N}\p{M}\p{Sm}\s/^\uE000-\uE013-]+|[≈~|]/gu, '')
        .replace(/\p{M}/gu, m => (VOWEL_MARKS.test(m) ? m : ''))
        .replace(/\s*([-+/^\p{Sm}\uE001-\uE013])\s*/gu, '$1')
        .replace(/\s+/g, ' ').trim();
}

/**
 * Are two marked texts one answer, a mark that may be left out being there or not?
 * @param {string} a @param {string} b
 */
function sameMarked(a, b) {
    if (a === b) return true;
    if (!/[\uE000-\uE005]/.test(a + b)) return false;
    /** @type {Set<number>} */
    const failed = new Set();
    /** @param {number} i @param {number} j @returns {boolean} */
    const from = (i, j) => {
        while (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; }
        if (i === a.length && j === b.length) return true;
        const at = i * (b.length + 1) + j;
        if (failed.has(at)) return false;
        const x = STANDS_FOR[a[i]];
        const y = STANDS_FOR[b[j]];
        // Both wrote a sign there, and not the same one: "x-2" and "x·2".
        if (x && y) return false;
        const plain = (/** @type {string | undefined} */ ch) => (ch === POINT ? '.' : ch ?? ' ');
        if ((x && (from(i + 1, j) || (x.includes(plain(b[j])) && from(i + 1, j + 1))))
            || (y && (from(i, j + 1) || (y.includes(plain(a[i])) && from(i + 1, j + 1))))) return true;
        failed.add(at);
        return false;
    };
    return from(0, 0);
}

/**
 * Does a typed answer match one written key or variant? What a key without a
 * letter or a digit asks for cannot be told from typography, so it matches nothing.
 * @param {unknown} written @param {unknown} answer
 */
export function sameTyped(written, answer) {
    if (!normalizeTyped(written) || !normalizeTyped(answer)) return false;
    return sameMarked(markedText(written), markedText(answer));
}

const signsOf = (/** @type {unknown} */ value) => markedText(value).replace(/[\p{L}\p{N}\p{M}\s]+/gu, '');
/** Do two texts carry the same signs, whatever their words? @param {unknown} a @param {unknown} b */
export const sameSigns = (a, b) => sameMarked(signsOf(a), signsOf(b));

/**
 * Is the picked option the key? Capitals are forgiven while they decide
 * nothing. Among options that differ only in them (mW and MW, aa and AA) the
 * key is the one written exactly so.
 * @param {unknown} options @param {unknown} key @param {unknown} answer
 */
export function picksKey(options, key, answer) {
    const plain = (/** @type {unknown} */ v) => (typeof v === 'string' ? v.normalize('NFC').trim() : '');
    const k = plain(key);
    const a = plain(answer);
    if (a.toLowerCase() !== k.toLowerCase()) return false;
    if (a === k) return true;
    const alike = (Array.isArray(options) ? options : []).map(plain).filter(o => o.toLowerCase() === k.toLowerCase());
    return new Set(alike).size < 2;
}
