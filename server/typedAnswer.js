// One answer against its key: a typed gap and a picked option. The browser
// imports this file too, so the screens that mark here and the server's own
// marking cannot differ.
//
// Typography is not graded: capitals, quotes, commas, the hyphen in "e-mail".
// A sign that makes another answer is: -3 is not 3, x > 2 is not x < 2, 10^-3
// is not 10^3. Where the same characters can be either ("x-2", "B-12"), a
// learner who left the sign out is right and one who typed another is not.
// One limit: a dash before a letter that is also a word ending ("-e", "-y") may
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
    PLUS: '\uE005', // "+3", "B +": a plus, a space, or nothing
    PER: '\uE006', // "km/h", "Nm/s": a slash, a space, or nothing
    ARROW: '\uE007', // "A → B": any arrow, an equals sign (a reaction), a space, or nothing
    UNIT: '\uE008', // "N-m", "kW-h": the dot of a unit, a minus, a space, or nothing
    IMPLIES: '\uE009', // "x => 0": an arrow, or the ≥ typed backwards
    MENU: '\uE00A', // "File > Save": an arrow, a space, or nothing
    UP: '\uE00B', // "pH ↑": or nothing
    DOWN: '\uE00C',
    LEFT: '\uE00D', // "A ← B": an arrow the other way, a space, or nothing
});
/** @type {Record<string, string>} What each may stand for besides nothing. */
const STANDS_FOR = { [MAYBE.HYPHEN]: '- ', [MAYBE.POWER]: '^', [MAYBE.GROUP]: '.', [MAYBE.COLON]: './', [MAYBE.TIMES]: ' ', [MAYBE.PLUS]: '+ ', [MAYBE.PER]: '/ ', [MAYBE.ARROW]: ' =', [MAYBE.UNIT]: '- ', [MAYBE.IMPLIES]: ' =≥', [MAYBE.MENU]: ' ', [MAYBE.UP]: ' ', [MAYBE.DOWN]: ' ', [MAYBE.LEFT]: ' ' };
/** Two marks that are one sign written two ways. */
const ALIKE = new Set([[MAYBE.UNIT, MAYBE.TIMES], [MAYBE.UNIT, MAYBE.HYPHEN], [MAYBE.ARROW, MAYBE.IMPLIES], [MAYBE.ARROW, MAYBE.MENU], [MAYBE.IMPLIES, MAYBE.MENU], [MAYBE.COLON, MAYBE.GROUP]]
    .flatMap(([a, b]) => [a + b, b + a]));
const POINT = '\uE010';
/** A minus that a bracket opens on: "f(-2)", "sin(-x)". */
const MINUS = '\uE014';
/** The longest text read by its signs. A longer one is prose, compared by its words. */
const LONGEST = 500;

// In these scripts a vowel is a combining mark, so a mark is spelling. Elsewhere
// it is a stress or a reading aid ("за́мок", كِتاب) that may be left out.
const VOWEL_MARKS = /[\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Thai}\p{Script=Lao}\p{Script=Tibetan}\p{Script=Myanmar}\p{Script=Khmer}]/u;

/** What a minus before letters belongs to, and not the dash of an ending ("-ed", "-s"): x, π, kx, a/b, e^x, cos x. */
const MATHS = /^\s*(?:[bcdfghjkmnpqrstvw]?x(?!\p{L})|[βγδζθκλμξπρτφχψ][a-z]{0,2}(?!\p{L})|(?:infty|infinity)(?!\p{L})|(?:sqrt|sin|cos|tan|cot|sec|csc|log|ln|exp)(?=\s*(?:[\d^\uE001]|\p{L}(?!\p{L})))|\p{L}(?:\s*[\d^+=<>≤≥≠\uE001\uE004]|\s-\s*\S|-\d|\/(?:\d|\p{L}(?!\p{L}))))/u;

// The dot under a letter (nukta) is left out on many keyboards: "फिल्म" is "फ़िल्म".
const NUKTA = /[\u093C\u09BC\u0A3C\u0ABC\u0B3C\u0CBC]/;

/** What stands beside a sign: a number, one letter (a variable), a word, another sign, or nothing. */
/** @param {string} text @param {boolean} before @returns {'num' | 'one' | 'word' | 'sign' | 'none'} */
function neighbour(text, before) {
    const s = before ? text.trimEnd() : text.trimStart();
    const letters = (before ? /[\p{L}\p{M}]+$/u : /^[\p{L}\p{M}]+/u).exec(s)?.[0] ?? '';
    if (letters) return letters.replace(/\p{M}/gu, '').length > 1 ? 'word' : 'one';
    const ch = before ? s.slice(-1) : s.slice(0, 1);
    if (/[\p{N}∞]/u.test(ch) || (!before && /^\p{Sc}\s*\d/u.test(s))) return 'num';
    return /[-+*/^=<>≤≥≠±\uE000-\uE00D\uE014]/.test(ch) ? 'sign' : 'none';
}

/** What a `-`, `+` or `/` is where it stands: the sign, a sign that may be left out, or typography ('').
 * @param {string} sign @param {string} left @param {string} right @param {boolean} formula */
function signHere(sign, left, right, formula) {
    const a = neighbour(left, true);
    // "V + -ing", "-t / -d": the dash of an ending is no sign beside this one.
    const ending = sign !== '-' && /^\s+-\p{L}/u.test(right) && !MATHS.test(right.replace('-', ''));
    const b = neighbour(ending ? right.replace('-', '') : right, false);
    const open = /\s$/.test(left);
    const apart = /^\s/.test(right);
    const amount = (/** @type {string} */ side) => side === 'num' || side === 'one';
    // "u + at", "E - IR": beside one letter or two a spaced sign may be a term's. Left out it is forgiven, the other one is not.
    const term = a === 'one' || b === 'one' || /(^|[^\p{L}])\p{L}{2}\s*$/u.test(left) || /^\s*\p{L}{2}(?!\p{L})/u.test(right);
    if (sign === '/') {
        if (ending) return MAYBE.PER;
        if (amount(a) && amount(b)) return '/';
        return !open && !apart && a !== 'none' && b !== 'none' ? MAYBE.PER : '';
    }
    // "Na+", "SO4 2-", "C++": a sign that closes its word.
    const closes = a !== 'none' && !open && (b === 'none' || apart || (sign === '+' && b === 'sign'));
    if (sign === '+') {
        if (closes) return '+';
        // "+3" is 3, and a plus between words is typography ("Ctrl+C").
        if (b === 'none') return a === 'none' ? '' : MAYBE.PLUS;
        if (a === 'none' || a === 'sign' || (ending && a === 'one' && b === 'one')) return MAYBE.PLUS;
        if (open && !apart && a === 'word') return '';
        return a !== 'num' && b !== 'num' && (a === 'word' || b === 'word') ? (term ? MAYBE.PLUS : '') : '+';
    }
    // "Na+-K+ pump": the dash between two ions is the slash of "Na+/K+".
    if (/\p{L}\+$/u.test(left) && /^\p{L}{1,2}\d*\+(?![\p{L}\p{N}])/u.test(right)) return MAYBE.PER;
    if (closes && !(amount(a) && amount(b))) return a === 'num' ? '-' : MAYBE.HYPHEN;
    if (b === 'none') return '';
    if (a === 'none' || a === 'sign' || (open && !apart)) {
        const after = a === 'sign' && !/[+\uE005\uE006]\s*$/.test(left);
        if (b === 'num' || after || (amount(a) && b === 'one') || MATHS.test(right)) return '-';
        return b === 'one' ? MAYBE.HYPHEN : '';
    }
    // "3--2" is three minus minus two.
    if (a === 'num' && (b === 'num' || /^-[\d.]/.test(right))) return '-';
    if (amount(a) && amount(b)) return open ? '-' : MAYBE.HYPHEN;
    if (term && (open ? apart : formula)) return MAYBE.HYPHEN;
    return !open && (a === 'num' || b === 'num') ? MAYBE.HYPHEN : '';
}

/**
 * The text as it is marked: letters, digits, single spaces, and the signs that
 * are part of the answer, each written one way.
 * @param {unknown} value
 */
function markedText(value) {
    if (String(value ?? '').length > LONGEST) return normalizeTyped(value);
    let s = inPlainSigns(String(value ?? '').normalize('NFC'))
        // "N-m", "kW-h": the hyphen some write for the dot between two units. By its capital: n-m is a subtraction.
        .replace(/(^|[^\p{L}])(k?[NJ]|[kMGm]?W|m?[AV]|Pa|Ω|T)[-‐‑](?=[msh](?!\p{L}))/gu, `$1$2${MAYBE.UNIT}`)
        .toLowerCase()
        // "H₂O" is typed "H2O".
        .replace(/[₀-₉]/g, d => String(d.charCodeAt(0) - 0x2080)).replace(/[₊⁺]/g, '+').replace(/₋/g, '-')
        .replace(/[‐‑—]/g, '-').replace(/∆/g, 'δ').replace(/♯/g, '#').replace(/♭/g, 'b').replace(/√\s*/g, 'sqrt').replace(/÷/g, '/').replace(/∶/g, ':')
        // "<strong>" is typed "strong", an arrow is typed any way.
        .replace(/<\/?([a-z][a-z0-9-]*)((?:\s+[a-z-]+=(?:"[^"]*"|'[^']*'))*)\s*\/?>/g, '$1$2')
        // But "x<-y" is less than minus y.
        .replace(/↑/g, MAYBE.UP).replace(/↓/g, MAYBE.DOWN).replace(/[←⇐⟵⟸]/g, MAYBE.LEFT).replace(/(^|[^<=-])=>/g, `$1${MAYBE.IMPLIES}`)
        .replace(/<?[-=]{1,2}>|[←-⇿⟵-⟿]/g, MAYBE.ARROW).replace(/<--?(?!\s*\d|[.,∞\p{Sc}]|\p{L}(?!\p{L})|sqrt)/gu, MAYBE.LEFT)
        // "File > Save": between two words it points.
        .replace(/(\p{L}{2}\s*)>(?=\s*\p{L}{2})/gu, `$1${MAYBE.MENU}`)
        .replace(/<=|=<|[≦⩽]/g, '≤').replace(/>=|[≧⩾]/g, '≥').replace(/!=|=?\/=|<>/g, '≠')
        // "a +- b", "+/-√2". Not "stam +-t", nor the two ions of "Na+-K+".
        .replace(/\+(?:\s?\/\s?)?-/g, (m, at, all) => {
            const right = all.slice(at + m.length, at + 60).replace(/[()[\]{}]/g, '');
            if (/^\p{L}{1,2}\d*\+(?![\p{L}\p{N}])/u.test(right)) return m;
            return /^\s*(?:\d|\()/.test(all.slice(at + m.length)) || MATHS.test(right) || (/^\s*\p{L}(?!\p{L})/u.test(right) && neighbour(all.slice(Math.max(0, at - 60), at), true) !== 'word') ? '±' : m;
        })
        // "a && b" is not "a || b", and "!x" is not x. "||v||" is a length, "!important" a word.
        .replace(/&&/g, '∧').replace(/([\p{L}\p{N})\]"'] *)\|\|(?= *[\p{L}\p{N}(!"'-])/gu, '$1∨').replace(/(^|[\s(,=∧∨])!(?=[\p{L}(])(?!important)/gu, '$1¬')
        // "x -= 1" and "x *= 2" are not "x = 1".
        .replace(/-=/g, '\uE012=').replace(/\*=/g, '\uE013=')
        // "CuSO4·5H2O": the dot of a hydrate, also typed as a full stop.
        .replace(/([\p{L})\]]\d*)\s*[.×*·⋅∙•∗]\s*(?=[\d.,/]*\s*h2o)/gu, `$1${MAYBE.TIMES}`)
        // "n/a", "w/o", "I/O": a word written short.
        .replace(/(^|[^\p{L}\p{N}])(n(?=\/a)|[iwc](?=\/o))\/([ao])(?![\p{L}\p{N}/^])/gu, '$1$2$3')
        // "the **cell** wall": the marks of bold and italic text.
        .replace(/(^|[^\p{L}\p{N}*])(\*{1,3})([^\s*](?:[^*]*[^\s*])?)\2(?![\p{L}\p{N}*])/gu, '$1$3')
        .replace(/([\p{L}\p{M}]*)[([{]\s*-(?=([^)\]}]*))/gu, (m, before, inside) => (/^\s*[\d.]/.test(inside) || MATHS.test(inside.replace(/[([{]/g, ''))
            || (/^\s*\p{L}(?!\p{L})/u.test(inside) && before.length < 2) ? `${before}${MINUS}` : `${before}-`))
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
    const formula = s.includes('=');
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        out += ch === MINUS ? '-' : ch === '-' || ch === '+' || ch === '/' ? signHere(ch, out.slice(-60), s.slice(i + 1, i + 60), formula) : ch;
    }
    return out
        .replace(/(^|[^\p{L}\p{N}])(\p{L})#/gu, '$1$2\uE011')
        .replace(/=+\s*$/, '')
        // Any other mathematical sign is its own ("A ∪ B" is not "A ∩ B").
        .replace(/[^\p{L}\p{N}\p{M}\p{Sm}\s/^\uE000-\uE013-]+|[≈~|]/gu, '')
        .replace(/\p{M}/gu, m => (VOWEL_MARKS.test(m) && !NUKTA.test(m) ? m : ''))
        .replace(/\s*([-+/^\p{Sm}\uE001-\uE013])\s*/gu, '$1').replace(/(^| )\uE000 /g, '\uE000')
        .replace(/\s+/g, ' ').trim();
}

/**
 * Are two marked texts one answer, a mark that may be left out being there or not?
 * @param {string} a @param {string} b
 */
function sameMarked(a, b) {
    if (a === b) return true;
    if (!/[\uE000-\uE00D]/.test(a + b)) return false;
    /** @type {Set<number>} */
    const failed = new Set();
    // "J/(kg·K)" is typed "J/kg/K": under a bar, times and per are one.
    const slash = /[/\uE006]/;
    const perAgain = (/** @type {number} */ i, /** @type {number} */ j) =>
        ((a[i] === MAYBE.TIMES && slash.test(b[j] ?? '')) || (b[j] === MAYBE.TIMES && slash.test(a[i] ?? ''))) && slash.test(a.slice(0, i)) && slash.test(b.slice(0, j));
    /** @param {number} i @param {number} j @returns {boolean} */
    const from = (i, j) => {
        while (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; }
        if (i === a.length && j === b.length) return true;
        const at = i * (b.length + 1) + j;
        if (failed.has(at)) return false;
        const x = STANDS_FOR[a[i]];
        const y = STANDS_FOR[b[j]];
        // Both wrote a sign there, and not the same one: "x-2" and "x·2". But "s^-1" is typed "s-1".
        if (x && y) {
            if (ALIKE.has(a[i] + b[j])) return from(i + 1, j + 1);
            if (perAgain(i, j)) return from(i + 1, j + 1);
            // One of them is left out and the other is the next sign: "ge- + stam".
            if ((a[i + 1] === b[j] && from(i + 1, j)) || (b[j + 1] === a[i] && from(i, j + 1))) return true;
            if (a[i] === MAYBE.POWER && b[j] === MAYBE.HYPHEN) return a[i + 1] === '-' && from(i + 2, j + 1);
            return b[j] === MAYBE.POWER && a[i] === MAYBE.HYPHEN && b[j + 1] === '-' && from(i + 1, j + 2);
        }
        if (perAgain(i, j) && from(i + 1, j + 1)) return true;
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
    // Folded first: spaces after an answer do not make it a long text.
    const [a, b] = [written, answer].map(text => String(text).replace(/\s+/g, ' ').trim());
    return sameMarked(markedText(a), markedText(b)) || sameFactors(factorsOf(a), factorsOf(b));
}

/** "2(x-2)(x+2)": what stands before the brackets, and each bracket. Only a product of sums:
 * in "f(2)(3)" and in the cycles "(1 2)(1 3)" the order is part of the answer. @param {unknown} value */
function factorsOf(value) {
    const s = String(value ?? '').replace(/\s+/g, '');
    if (s.length > LONGEST || !/^\d*[xyz]?(?:\([^()]*[\p{L}\p{N}][-+−–][^()]+\)){2,}$/u.test(s)) return null;
    const [front, ...rest] = s.split('(');
    return [front, ...rest].map(part => markedText(part));
}
/** The same factors, in any order. @param {string[] | null} a @param {string[] | null} b */
function sameFactors(a, b) {
    if (!a || !b || a.length !== b.length || !sameMarked(a[0], b[0])) return false;
    const others = b.slice(1);
    /** @type {string[]} */
    const taken = [];
    // One factor may match two others ("x2" is x² and x-2): the one that took a place moves on if it can.
    const place = (/** @type {string} */ factor, /** @type {Set<number>} */ tried) => others.some((other, i) => {
        if (tried.has(i) || !sameMarked(factor, other)) return false;
        tried.add(i);
        if (taken[i] !== undefined && !place(taken[i], tried)) return false;
        taken[i] = factor;
        return true;
    });
    return a.slice(1).every(factor => place(factor, new Set()));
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
