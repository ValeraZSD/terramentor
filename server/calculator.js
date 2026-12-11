// The assistant's calculator (the `calculate_exact` lookup in server/aiTools.js).
//
// A model does algebra well and arithmetic badly: it writes the right steps and
// slips a digit in the middle of them, and the learner copies the slip. The
// item report flow asks it to "work the question out" before it agrees that a
// key is wrong, and a worked example it gives is something the learner will
// trust. So the turn gets a calculator, and the prompt says to use it for any
// number it would otherwise compute in its head.
//
// What it is: a small expression language read by its own parser, never by
// `eval` or `Function`. Numbers stay EXACT while they can (0.1 + 0.2 is 3/10,
// 7/12 + 5/18 is 31/36, 2^100 every digit) as fractions of BigInts, and become
// floating point only when a function makes them irrational (ln, sin, a square
// root that is not a perfect square). Three things a statement can be:
//
//   x = 1                         a value for a name, used by what follows
//   log2(x + 3) - log2(x)         a value: exact when it is, else 15 digits
//   2^10 = 1024                   an equation with nothing unknown: is it true?
//   5 != 120                      the same check the other way round
//   7^x = 150                     an equation with ONE unknown: solved
//   x in [0, 10]                  where to look for that unknown
//
// Solving is numeric: the unknown is swept across a range (by default -1000 to
// 1000, finest near zero). Every change of sign is narrowed to a root, every
// dip of one side down to the other is searched for a touch (x^2 - 2x + 1 = 0),
// the roots nearest 0 come first, and a root that is a small fraction is
// checked exactly. An equation that holds at every point tried is called an
// identity rather than solved. What it cannot promise is said in the answer: a
// root outside the range can be missed.
//
// A leaf: no imports, no database, no clock, so tools/assistant-calculate-gates.mjs
// can hold every line of it to its answer. Every input is bounded (characters,
// statements, digits, factorial size, nesting, sweep points, and a budget of
// evaluation steps), so no statement a model writes can hold the server's one
// thread.

/** The longest input read; a model's statement list is a line or two. */
export const CALC_INPUT_MAX = 1000;
const MAX_STATEMENTS = 12;
const MAX_SOLVES = 3;
const MAX_DEPTH = 120;
/** An exact number past this many digits (numerator plus denominator) becomes floating point. 1000! has 2,568. */
const MAX_DIGITS = 3000;
const MAX_FACTORIAL = 1000;
const MAX_INT_EXPONENT = 4096;
const SWEEP_POINTS = 4000;
const MAX_ROOTS = 12;
const SIG = 15;
/** Tree nodes one calculation may evaluate, every statement and solve together; a factorial counts its factors. */
const MAX_STEPS = 3_000_000;
/** |left - right| this small against the size of the numbers in play is zero, to rounding (about 200 units in the last place). */
const ZERO_TOL = 5e-14;
/** Two rounded results agree to about 12 significant digits... */
const REL_TOL = 1e-12;
/** ...plus what a cancellation leaves of the largest number it subtracted: 1e10 + sqrt(2) - 1e10 is off by 4e-7. */
const CANCEL_TOL = 1e-13;
const GOLD = (Math.sqrt(5) - 1) / 2;

class CalcError extends Error {}
/** The step budget is spent: never swallowed by the solver as "not defined at this point". */
class BudgetError extends CalcError {}
const fail = (msg) => { throw new CalcError(msg); };
const TOO_SMALL = 'the result is too small to represent (nearer to 0 than about 1e-308)';

let steps = 0;
function tick(n = 1) {
    steps += n;
    if (steps > MAX_STEPS) {
        throw new BudgetError('this needs more work than one calculation may do: give the unknown a smaller range (like "x in [0, 10]") or split the calculation up');
    }
}

/* ── numbers: exact fractions of BigInts, or floating point ─────────────── */

const babs = (a) => (a < 0n ? -a : a);
function bgcd(a, b) {
    a = babs(a); b = babs(b);
    while (b) [a, b] = [b, a % b];
    return a;
}
const digits = (a) => babs(a).toString().length;

/** An exact value, reduced, denominator positive; a float when it grows past MAX_DIGITS. */
function rat(n, d = 1n) {
    if (d === 0n) fail('division by zero');
    if (d < 0n) { n = -n; d = -d; }
    const g = bgcd(n, d) || 1n;
    n /= g; d /= g;
    if (digits(n) + digits(d) > MAX_DIGITS) return nonzero(bigRatio(n, d));
    return { n, d };
}
const flt = (f) => ({ f });
const isRat = (v) => v && v.n !== undefined;
const isInt = (v) => isRat(v) && v.d === 1n;
const ZERO = { n: 0n, d: 1n };
const ONE = { n: 1n, d: 1n };
/** -1, 0 or 1; read from the digits for an exact value, which a float could round to 0 or ∞. */
const sgn = (v) => (isRat(v) ? (v.n > 0n ? 1 : v.n < 0n ? -1 : 0) : Math.sign(v.f));
/** A zero of the operand's kind: 0 · pi is exactly 0 when the 0 is exact. */
const zeroLike = (...vs) => (vs.some(v => isRat(v) && v.n === 0n) ? ZERO : flt(0));

/** n/d as a float, without Number(n) overflowing to Infinity first. */
function bigRatio(n, d) {
    const part = (b) => {
        const s = babs(b).toString();
        return { m: Number(`${s[0]}.${s.slice(1, 17) || '0'}`), e: s.length - 1 };
    };
    if (n === 0n) return 0;
    const a = part(n), b = part(d);
    return (n < 0n ? -1 : 1) * (a.m / b.m) * 10 ** (a.e - b.e);
}
/**
 * Each exact value's float, worked out once: a solve meets the same folded
 * constant at every point, and (10^1400 + 1)/10^1400 is two 1,400-digit
 * conversions each time.
 */
const floats = new WeakMap();
function num(v) {
    if (!isRat(v)) return v.f;
    let f = floats.get(v);
    if (f === undefined) { f = bigRatio(v.n, v.d); floats.set(v, f); }
    return f;
}
/** A float's own rounding plus a cancellation's, for a rounded value that should be whole or zero. */
const roundingOf = (f) => REL_TOL * Math.abs(f) + CANCEL_TOL * cancelScale;

/** The natural log of a positive value; an exact one from its digits, so ln(1000!) needs no float that overflows. */
function lnOf(v) {
    if (!isRat(v)) return Math.log(v.f);
    const part = (b) => {
        const s = b.toString();
        return Math.log(Number(`${s[0]}.${s.slice(1, 17) || '0'}`)) + (s.length - 1) * Math.LN10;
    };
    return part(v.n) - part(v.d);
}

/**
 * The largest operand a floating-point sum or difference has seen since it was
 * last reset: what "equal" is measured against, since that is where the
 * rounding error of a cancellation comes from (sqrt(2)^2 - 2 is 4e-16, not 0).
 */
let cancelScale = 0;

/** A floating-point result, refused when it is not a finite real number. */
function settle(f) {
    if (!Number.isFinite(f)) {
        if (Number.isNaN(f)) fail('not a real number (outside the domain)');
        fail('the result is too large to represent');
    }
    return flt(f);
}

/** A float result its inputs say is not 0: a 0 there is underflow, said, never printed as 0. */
function nonzero(f) {
    if (f === 0) fail(TOO_SMALL);
    return settle(f);
}

/** A decimal literal, exactly: "0.1" is 1/10, "2.5e-3" is 1/400. */
function parseLiteral(text) {
    const m = /^(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text);
    if (!m) fail(`cannot read the number "${text}"`);
    const whole = m[1] || '0';
    const frac = m[2] || '';
    const exp = Number(m[3] || 0);
    if (!(Math.abs(exp) <= MAX_DIGITS)) fail(`"${text}" is out of range (an exponent past ±${MAX_DIGITS})`);
    let n = BigInt(whole + frac);
    let d = 10n ** BigInt(frac.length);
    if (exp > 0) n *= 10n ** BigInt(exp);
    if (exp < 0) d *= 10n ** BigInt(-exp);
    return rat(n, d);
}

function add(a, b) {
    if (isRat(a) && isRat(b)) return rat(a.n * b.d + b.n * a.d, a.d * b.d);
    const x = num(a), y = num(b);
    cancelScale = Math.max(cancelScale, Math.abs(x), Math.abs(y));
    return settle(x + y);
}
const neg = (a) => (isRat(a) ? { n: -a.n, d: a.d } : flt(-a.f));
const sub = (a, b) => add(a, neg(b));
function mul(a, b) {
    if (isRat(a) && isRat(b)) return rat(a.n * b.n, a.d * b.d);
    if (!sgn(a) || !sgn(b)) return zeroLike(a, b);
    return nonzero(num(a) * num(b));
}
function div(a, b) {
    if (!sgn(b)) fail('division by zero');
    if (isRat(a) && isRat(b)) return rat(a.n * b.d, a.d * b.n);
    if (!sgn(a)) return zeroLike(a);
    return nonzero(num(a) / num(b));
}
const cmp = (a, b) => sgn(sub(a, b));

/** The integer k-th root of a non-negative BigInt, or null when it is not one. */
function exactRoot(a, k) {
    if (a < 0n) return null;
    if (a < 2n) return a;
    const approx = bigRatio(a, 1n) ** (1 / k);
    if (Number.isFinite(approx) && approx < 2 ** 52) {
        const guess = BigInt(Math.round(approx));
        for (const r of [guess - 1n, guess, guess + 1n]) if (r >= 0n && r ** BigInt(k) === a) return r;
    }
    // Past float precision: Newton on BigInts.
    let x = 1n << BigInt(Math.ceil(a.toString(2).length / k) + 1);
    const K = BigInt(k);
    for (let i = 0; i < 4000; i++) {
        const y = ((K - 1n) * x + a / x ** (K - 1n)) / K;
        if (y >= x) break;
        x = y;
    }
    return x ** K === a ? x : null;
}

function intPow(a, e) {
    // a is exact, e a BigInt.
    if (e === 0n) return ONE;
    // 1, -1 and 0 to any power, exactly: (-1)^10001 is -1, never "≈ -1".
    if (a.d === 1n && (a.n === 1n || a.n === -1n)) return a.n === 1n || e % 2n === 0n ? ONE : rat(-1n);
    if (a.n === 0n) {
        if (e < 0n) fail('division by zero (zero to a negative power)');
        return ZERO;
    }
    if (babs(e) > BigInt(MAX_INT_EXPONENT) || (digits(a.n) + digits(a.d)) * Number(babs(e)) > MAX_DIGITS * 2) {
        return nonzero(num(a) ** Number(e));
    }
    if (e < 0n) return rat(a.d ** -e, a.n ** -e);
    return rat(a.n ** e, a.d ** e);
}

/** |a|^p as a float; through logarithms when |a| is past what a float holds, so (10^401)^(1/2) is 3.16e200. */
function magPow(a, p) {
    const x = Math.abs(num(a));
    if (Number.isFinite(x) && x !== 0) return x ** p;
    return Math.exp(lnOf(isRat(a) ? { n: babs(a.n), d: a.d } : flt(x)) * p);
}

function pow(a, b) {
    if (isRat(a) && isInt(b)) return intPow(a, b.n);
    const negative = sgn(a) < 0;
    if (!sgn(a) && sgn(b) < 0) fail('division by zero (zero to a negative power)');
    if (isRat(b)) {
        // A rational power p/q: exact when the q-th roots are whole.
        if (negative && b.d % 2n === 0n) fail('not a real number (an even root of a negative number)');
        if (isRat(a) && b.d <= 64n) {
            const q = Number(b.d);
            const rn = exactRoot(babs(a.n), q), rd = exactRoot(a.d, q);
            if (rn !== null && rd !== null) return intPow(rat(negative ? -rn : rn, rd), b.n);
        }
        // An odd root of a negative number is real ((-8)^(1/3) is -2, not NaN),
        // for an exact base and for the solver's floating-point unknown alike.
        if (negative) {
            const size = magPow(a, num(b));
            return nonzero(b.n % 2n === 0n ? size : -size);
        }
    }
    if (!sgn(a)) return settle(0 ** num(b));
    return nonzero(negative ? num(a) ** num(b) : magPow(a, num(b)));
}

function factorial(a) {
    if (!isInt(a) || a.n < 0n) fail('factorial needs a whole number that is not negative');
    if (a.n > BigInt(MAX_FACTORIAL)) fail(`factorial is limited to ${MAX_FACTORIAL}!`);
    tick(Number(a.n));
    let r = 1n;
    for (let i = 2n; i <= a.n; i++) r *= i;
    return rat(r);
}

function wholeArg(v, what) {
    if (!isInt(v)) fail(`${what} needs whole numbers`);
    return v.n;
}

function floorRat(v) {
    if (!isRat(v)) {
        // A rounded value a hair from a whole number is that number:
        // ln(16)/ln(2) is 4.000000000000001 and sqrt(3)^2 is 2.9999999999999996,
        // whose ceiling and floor are 4 and 3, never 5 and 2.
        const k = Math.round(v.f);
        return settle(Math.abs(v.f - k) <= roundingOf(v.f) ? k : Math.floor(v.f));
    }
    let q = v.n / v.d;
    if (v.n < 0n && q * v.d !== v.n) q -= 1n;
    return rat(q);
}

/** Round half away from zero, to `places` decimals. */
function roundTo(v, places = ZERO) {
    if (!isInt(places) || babs(places.n) > 100n) fail('round(x, n) needs n to be a whole number of decimals');
    const scale = intPow(rat(10n), places.n);
    const scaled = mul(v, scale);
    const half = rat(1n, 2n);
    const r = sgn(scaled) < 0 ? neg(floorRat(add(neg(scaled), half))) : floorRat(add(scaled, half));
    return div(r, scale);
}

/** log of x in base b, exact when b^k = x for a whole k. */
function logBase(x, b) {
    if (sgn(x) <= 0) fail('a logarithm needs a positive number');
    if (sgn(b) <= 0 || (isRat(b) ? b.n === b.d : b.f === 1)) fail('a logarithm base must be positive and not 1');
    if (isRat(x) && x.n === 1n && x.d === 1n) return ZERO;
    const f = lnOf(x) / lnOf(b);
    if (isRat(x) && isRat(b) && Number.isFinite(f)) {
        const k = Math.round(f);
        if (Math.abs(k) <= 2000) {
            const back = pow(b, rat(BigInt(k)));
            if (isRat(back) && back.n === x.n && back.d === x.d) return rat(BigInt(k));
        }
    }
    return settle(f);
}

function sqrtOf(x) {
    if (sgn(x) < 0) fail('not a real number (the square root of a negative number)');
    return pow(x, rat(1n, 2n));
}

/** A function of floats; `atZero` is its exact value at an exact 0 (sin(0) is 0, cos(0) is 1, never "≈"). */
const real = (fn, atZero) => (...args) => (atZero && isRat(args[0]) && args[0].n === 0n ? atZero : settle(fn(...args.map(num))));
/**
 * Rounding noise where the true value is zero: sin(pi) is 1.2e-16, pi being
 * rounded. Only for a rounded angle that is not itself tiny, so sin(1e-15)
 * stays 1e-15; the sine or cosine of an exact number other than 0 is never 0,
 * and neither is one at a point the solver tries, which is exactly that point.
 */
const noise = (r, v, x) => !isRat(v) && !v.point && Math.abs(r) < 1e-14 * Math.max(1, Math.abs(x)) && Math.abs(x) >= 1e-6;
/** A rounded angle past 1e14 is off by more than 0.01 before its sine is taken: refused, never "≈ 0". */
function angleOf(v) {
    const x = num(v);
    if (!isRat(v) && !v.point && Math.abs(x) >= 1e14) fail('a rounded angle of 1e14 or more has no reliable sine or cosine (its own rounding is more than 0.01)');
    return x;
}
const trig = (fn, atZero) => (v) => {
    if (atZero && isRat(v) && v.n === 0n) return atZero;
    const x = angleOf(v), r = fn(x);
    return settle(noise(r, v, x) ? 0 : r);
};
/** tan, cot, sec and csc are not defined where their divisor is zero: say so, never print 1.6e16. */
const undefinedAt = (fn, what) => (v) => {
    const x = angleOf(v);
    if (x === 0 && (fn === 'cot' || fn === 'csc')) fail(`${fn} is not defined at ${what}`);
    const divisor = fn === 'tan' || fn === 'sec' ? Math.cos(x) : Math.sin(x);
    if (divisor === 0 || noise(divisor, v, x)) fail(`${fn} is not defined at ${what}`);
    if (fn === 'tan') return trig(Math.tan, ZERO)(v);
    if (fn === 'cot') { const c = Math.cos(x); return settle(noise(c, v, x) ? 0 : c / divisor); }
    return settle(1 / divisor);
};

/** name → [minArgs, maxArgs, implementation]. */
const FUNCTIONS = {
    sqrt: [1, 1, sqrtOf],
    cbrt: [1, 1, (x) => pow(x, rat(1n, 3n))],
    root: [2, 2, (x, n) => {
        if (!isInt(n) || n.n === 0n) fail('root(x, n) needs a whole n that is not 0');
        return pow(x, rat(1n, n.n));
    }],
    abs: [1, 1, (x) => (sgn(x) < 0 ? neg(x) : x)],
    // sqrt(2)^2 - 2 is 4e-16 by rounding alone: its sign is ≈ 0, not 1.
    sign: [1, 1, (x) => (!isRat(x) && Math.abs(x.f) <= CANCEL_TOL * cancelScale ? flt(0) : rat(BigInt(sgn(x))))],
    // e^x is never 0: one that rounds to 0 is too small to represent, said.
    exp: [1, 1, (x) => (isRat(x) && x.n === 0n ? ONE : nonzero(Math.exp(num(x))))],
    ln: [1, 1, (x) => logBase(x, flt(Math.E))],
    log: [1, 2, (x, b) => logBase(x, b ?? rat(10n))],
    log10: [1, 1, (x) => logBase(x, rat(10n))],
    log2: [1, 1, (x) => logBase(x, rat(2n))],
    sin: [1, 1, trig(Math.sin, ZERO)],
    cos: [1, 1, trig(Math.cos, ONE)],
    tan: [1, 1, undefinedAt('tan', 'an odd multiple of pi/2')],
    cot: [1, 1, undefinedAt('cot', 'a multiple of pi')],
    sec: [1, 1, undefinedAt('sec', 'an odd multiple of pi/2')],
    csc: [1, 1, undefinedAt('csc', 'a multiple of pi')],
    asin: [1, 1, real(Math.asin, ZERO)],
    acos: [1, 1, real(Math.acos)],
    atan: [1, 1, real(Math.atan, ZERO)],
    atan2: [2, 2, real(Math.atan2)],
    sinh: [1, 1, real(Math.sinh, ZERO)],
    cosh: [1, 1, real(Math.cosh, ONE)],
    tanh: [1, 1, real(Math.tanh, ZERO)],
    floor: [1, 1, floorRat],
    ceil: [1, 1, (x) => neg(floorRat(neg(x)))],
    round: [1, 2, (x, n) => roundTo(x, n ?? ZERO)],
    min: [1, 20, (...xs) => xs.reduce((a, b) => (cmp(b, a) < 0 ? b : a))],
    max: [1, 20, (...xs) => xs.reduce((a, b) => (cmp(b, a) > 0 ? b : a))],
    gcd: [2, 20, (...xs) => rat(xs.map(x => wholeArg(x, 'gcd')).reduce(bgcd))],
    lcm: [2, 20, (...xs) => rat(xs.map(x => wholeArg(x, 'lcm')).reduce((a, b) => (a === 0n || b === 0n ? 0n : babs(a * b) / bgcd(a, b))))],
    mod: [2, 2, (a, b) => {
        if (!sgn(b)) fail('mod by zero');
        return sub(a, mul(b, floorRat(div(a, b))));
    }],
    binom: [2, 2, (n, k) => {
        const N = wholeArg(n, 'binom'), K = wholeArg(k, 'binom');
        if (K < 0n || N < 0n || K > N) return ZERO;
        if (N > BigInt(MAX_FACTORIAL)) fail(`binom is limited to n ≤ ${MAX_FACTORIAL}`);
        const k2 = K < N - K ? K : N - K;
        tick(Number(k2));
        let r = 1n;
        for (let i = 1n; i <= k2; i++) r = (r * (N - k2 + i)) / i;
        return rat(r);
    }],
    perm: [2, 2, (n, k) => {
        const N = wholeArg(n, 'perm'), K = wholeArg(k, 'perm');
        if (K < 0n || N < 0n || K > N) return ZERO;
        if (N > BigInt(MAX_FACTORIAL)) fail(`perm is limited to n ≤ ${MAX_FACTORIAL}`);
        tick(Number(K));
        let r = 1n;
        for (let i = N - K + 1n; i <= N; i++) r *= i;
        return rat(r);
    }],
};
FUNCTIONS.nCr = FUNCTIONS.binom;
FUNCTIONS.nPr = FUNCTIONS.perm;
FUNCTIONS.arcsin = FUNCTIONS.asin;
FUNCTIONS.arccos = FUNCTIONS.acos;
FUNCTIONS.arctan = FUNCTIONS.atan;

const CONSTANTS = {
    pi: flt(Math.PI),
    e: flt(Math.E),
    // "30 deg" is 30 degrees in radians, by implicit multiplication.
    deg: flt(Math.PI / 180),
};

const RESERVED = new Set([...Object.keys(FUNCTIONS), ...Object.keys(CONSTANTS), 'in']);
// Own names only: "constructor" or "toString" is a name like any other, never Object's.
const fnOf = (name) => (Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name] : null);
const constOf = (name) => (Object.hasOwn(CONSTANTS, name) ? CONSTANTS[name] : null);

/* ── reading: the text a model writes, into tokens ──────────────────────── */

const SUPERSCRIPT = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-' };

/** Common LaTeX and typography, into the plain form the tokenizer reads. */
export function normalizeInput(text) {
    let s = String(text ?? '');
    s = s.replace(/\$/g, ' ')
        .replace(/\\left|\\right|\\,|\\;|\\!|\\quad/g, ' ')
        .replace(/\\(?:cdot|times)/g, '*')
        .replace(/\\div/g, '/')
        .replace(/\\neq?\b/g, ' != ')
        .replace(/\\pi\b/g, 'pi')
        .replace(/\\(ln|log|sin|cos|tan|exp|sqrt|arcsin|arccos|arctan|sinh|cosh|tanh)\b/g, '$1');
    // \frac{a}{b} and \sqrt{a}, innermost first so nested ones resolve.
    for (let i = 0; i < 20; i++) {
        const before = s;
        s = s.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '(($1)/($2))')
            .replace(/sqrt\s*\[([^[\]]*)\]\s*\{([^{}]*)\}/g, 'root(($2),($1))')
            .replace(/sqrt\s*\{([^{}]*)\}/g, 'sqrt($1)');
        if (s === before) break;
    }
    s = s.replace(/[{]/g, '(').replace(/[}]/g, ')')
        .replace(/[×·⋅∙]/g, '*')
        .replace(/÷/g, '/')
        .replace(/[−–]/g, '-')
        .replace(/≠/g, ' != ')
        .replace(/π/g, 'pi')
        .replace(/√/g, 'sqrt')
        .replace(/\*\*/g, '^')
        .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]+/g, (m) => `^(${[...m].map(c => SUPERSCRIPT[c]).join('')})`)
        .replace(/°/g, ' deg');
    return s;
}

function tokenize(text) {
    const tokens = [];
    const re = /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([A-Za-z][A-Za-z0-9]*)|(==|<=|>=|!=|[-+*/^!(),=;[\]_|]))/y;
    let i = 0;
    while (i < text.length) {
        if (/^\s*$/.test(text.slice(i))) break;
        re.lastIndex = i;
        const m = re.exec(text);
        if (!m) {
            const rest = text.slice(i).trim();
            if (rest.startsWith('%')) fail('"%" is not an operator here: write mod(a, b) for a remainder, or a/100 for a percentage');
            fail(`cannot read "${rest.slice(0, 20)}"`);
        }
        if (m[1] !== undefined) tokens.push({ t: 'num', v: m[1] });
        else if (m[2] !== undefined) tokens.push({ t: 'id', v: m[2] });
        else tokens.push({ t: 'op', v: m[3] });
        i = re.lastIndex;
    }
    return tokens;
}

/* ── parsing: tokens into a tree ────────────────────────────────────────── */

function parseExpression(tokens) {
    let pos = 0;
    let depth = 0;
    // Inside |…| a "|" closes it; outside, it opens one ("2|x|" is 2·|x|).
    let absDepth = 0;
    const peek = () => tokens[pos];
    const isOp = (v) => peek()?.t === 'op' && peek().v === v;
    const take = () => tokens[pos++];
    const expect = (v) => {
        if (!isOp(v)) fail(`expected "${v}"${peek() ? ` before "${peek().v}"` : ' at the end'}`);
        take();
    };
    const deeper = () => { if (++depth > MAX_DEPTH) fail('the expression is nested too deeply'); };
    /** Brackets reset what a "|" means: "(2|x|)" is 2·|x| even inside an outer |…|. */
    const bracketed = (read) => {
        const saved = absDepth;
        absDepth = 0;
        const out = read();
        absDepth = saved;
        return out;
    };

    // A primary may follow another with no operator between: "2x", "2(x+1)", "(a)(b)", "30 deg".
    const startsPrimary = () => {
        const t = peek();
        return !!t && (t.t === 'num' || t.t === 'id' || (t.t === 'op' && (t.v === '(' || (t.v === '|' && absDepth === 0))));
    };

    function expr() {
        deeper();
        let node = term();
        while (isOp('+') || isOp('-')) {
            const op = take().v;
            node = { k: 'bin', op, a: node, b: term() };
        }
        depth--;
        return node;
    }
    function term() {
        let node = unary();
        for (;;) {
            if (isOp('*') || isOp('/')) {
                const op = take().v;
                node = { k: 'bin', op, a: node, b: unary() };
            } else if (startsPrimary()) {
                // "1 000 000" or "1.2.3" is one number written oddly, never a product.
                if (peek().t === 'num' && tokens[pos - 1]?.t === 'num') {
                    fail(`two numbers in a row ("${tokens[pos - 1].v} ${peek().v}"): write the number without spaces, or put * between`);
                }
                node = { k: 'bin', op: '*', a: node, b: power() };
            } else break;
        }
        return node;
    }
    function unary() {
        if (isOp('-')) { take(); deeper(); const a = unary(); depth--; return { k: 'neg', a }; }
        if (isOp('+')) { take(); return unary(); }
        return power();
    }
    function power() {
        const base = postfix();
        if (isOp('^')) {
            take();
            deeper();
            const exponent = unary(); // right-associative, and 2^-1 reads
            depth--;
            return { k: 'bin', op: '^', a: base, b: exponent };
        }
        return base;
    }
    function postfix() {
        let node = primary();
        while (isOp('!')) { take(); node = { k: 'fact', a: node }; }
        return node;
    }
    function args() {
        expect('(');
        return bracketed(() => {
            const list = [expr()];
            while (isOp(',')) { take(); list.push(expr()); }
            expect(')');
            return list;
        });
    }
    function primary() {
        const t = take();
        if (!t) fail('the expression ends too early');
        if (t.t === 'num') return { k: 'num', v: parseLiteral(t.v) };
        if (t.t === 'op' && t.v === '(') {
            return bracketed(() => {
                const inner = expr();
                expect(')');
                return inner;
            });
        }
        if (t.t === 'op' && t.v === '|') {
            absDepth++;
            const inner = expr();
            expect('|');
            absDepth--;
            return { k: 'call', fn: 'abs', args: [inner] };
        }
        if (t.t === 'id') {
            const name = t.v;
            // log_2(8), log_(b)(x): a base written as a subscript.
            if (name === 'log' && isOp('_')) {
                take();
                const base = primary();
                const [x, ...rest] = args();
                if (rest.length) fail('log_b(x) takes one argument');
                return { k: 'call', fn: 'log', args: [x, base] };
            }
            const fn = fnOf(name);
            if (fn) {
                if (!isOp('(')) fail(`${name} needs its argument in brackets, like ${name}(x)`);
                const list = args();
                const [min, max] = fn;
                if (list.length < min || list.length > max) {
                    fail(`${name} takes ${min === max ? min : `${min} to ${max}`} argument${max === 1 ? '' : 's'}`);
                }
                return { k: 'call', fn: name, args: list };
            }
            if (constOf(name)) return { k: 'const', name };
            return { k: 'var', name };
        }
        fail(`unexpected "${t.v}"`);
    }

    const tree = expr();
    if (pos < tokens.length) fail(`unexpected "${tokens[pos].v}"`);
    return tree;
}

/** Names a tree uses that are neither functions nor constants. */
function freeNames(node, out = new Set()) {
    if (!node) return out;
    if (node.k === 'var') out.add(node.name);
    for (const child of [node.a, node.b, ...(node.args || [])]) freeNames(child, out);
    return out;
}

function evaluate(node, env) {
    tick();
    switch (node.k) {
        case 'num':
            // A part worked out ahead (see fold) keeps the scale of its own cancellations.
            if (node.scale) cancelScale = Math.max(cancelScale, node.scale);
            return node.v;
        case 'const': return constOf(node.name);
        case 'var': {
            if (!env.has(node.name)) fail(`"${node.name}" has no value: give it one first ("${node.name} = 2;")`);
            return env.get(node.name);
        }
        case 'neg': return neg(evaluate(node.a, env));
        case 'fact': return factorial(evaluate(node.a, env));
        case 'call': {
            const values = node.args.map(a => evaluate(a, env));
            return fnOf(node.fn)[2](...values);
        }
        case 'bin': {
            const a = evaluate(node.a, env);
            const b = evaluate(node.b, env);
            if (node.op === '+') return add(a, b);
            if (node.op === '-') return sub(a, b);
            if (node.op === '*') return mul(a, b);
            if (node.op === '/') return div(a, b);
            return pow(a, b);
        }
        default: return fail('cannot evaluate that');
    }
}

/**
 * The parts of a tree that do not use `name`, worked out once: a solve
 * evaluates the rest thousands of times, and binom(1000, 500) need not be
 * multiplied out at every point. A part that cannot be worked out fails the
 * whole equation, as it would at every point.
 */
function fold(node, name, env) {
    if (!freeNames(node).has(name)) {
        const outer = cancelScale;
        cancelScale = 0;
        const v = evaluate(node, env);
        const scale = cancelScale;
        cancelScale = Math.max(outer, scale);
        return { k: 'num', v, scale };
    }
    if (node.k === 'neg' || node.k === 'fact') return { ...node, a: fold(node.a, name, env) };
    if (node.k === 'bin') return { ...node, a: fold(node.a, name, env), b: fold(node.b, name, env) };
    if (node.k === 'call') return { ...node, args: node.args.map(a => fold(a, name, env)) };
    return node;
}

/* ── writing a value back ───────────────────────────────────────────────── */

/** A float in at most 15 significant digits, without trailing zeros. */
export function formatFloat(f) {
    if (!Number.isFinite(f)) return Number.isNaN(f) ? 'not a number' : `${f < 0 ? '-' : ''}too large to show`;
    if (f === 0) return '0';
    const abs = Math.abs(f);
    if (abs >= 1e15 || abs < 1e-6) {
        const [m, e] = f.toExponential(SIG - 1).split('e');
        return `${m.replace(/\.?0+$/, '')}e${e.replace('+', '')}`;
    }
    return String(Number(f.toPrecision(SIG)));
}

/** n/d in scientific form from its digits, for a value no float can hold (300!, 1/1000!). */
function sciRat(n, d) {
    const sign = n < 0n ? '-' : '';
    n = babs(n);
    let e = n.toString().length - d.toString().length;
    const scaled = (k) => {
        const s = SIG - 1 - k;
        return s >= 0 ? (n * 10n ** BigInt(s)) / d : n / (d * 10n ** BigInt(-s));
    };
    let q = scaled(e);
    if (q < 10n ** BigInt(SIG - 1)) { e -= 1; q = scaled(e); }
    const s = q.toString();
    return `${sign}${`${s[0]}.${s.slice(1)}`.replace(/\.?0+$/, '')}e${e}`;
}

/** An exact value's approximation, never "Infinity" or a silent 0. */
function approxOf(v) {
    const f = num(v);
    const fits = v.n === 0n || (Number.isFinite(f) && Math.abs(f) > 1e-300 && Math.abs(f) < 1e300);
    return fits ? formatFloat(f) : sciRat(v.n, v.d);
}

const LONG_EXACT = 60;

/** How a value is written: "31/36 (≈ 0.861111111111111)", "1024", "≈ 2.57498...". */
export function formatValue(v) {
    if (isRat(v)) {
        const n = v.n.toString(), d = v.d.toString();
        if (v.d === 1n) {
            return n.length <= LONG_EXACT ? n : `${n.slice(0, 20)}… (an exact whole number of ${n.replace('-', '').length} digits, ≈ ${approxOf(v)})`;
        }
        if (n.length + d.length <= LONG_EXACT) return `${n}/${d} (≈ ${approxOf(v)})`;
        return `≈ ${approxOf(v)} (exact fraction too long to show)`;
    }
    return `≈ ${formatFloat(v.f)}`;
}

/* ── equations ──────────────────────────────────────────────────────────── */

/**
 * Two values equal: exactly when both are, else to about 12 significant digits
 * of the two, plus what rounding a cancellation (`scale`, the largest number
 * it subtracted) can leave: 1e10 + sqrt(2) - 1e10 = sqrt(2) holds, and
 * 1e10 + sqrt(2) - 1e10 = 5 does not. No absolute floor: exp(-25) = 0 and
 * sin(1e-10) = 0 are false, however small.
 */
function sameValue(a, b, scale = 0) {
    if (isRat(a) && isRat(b)) return a.n === b.n && a.d === b.d;
    const x = num(a), y = num(b);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    return Math.abs(x - y) <= REL_TOL * Math.max(Math.abs(x), Math.abs(y)) + CANCEL_TOL * scale;
}

/** The sweep's points: fine near zero, coarser far out, or even across a range given. */
function sweepPoints(range) {
    const xs = [];
    if (range) {
        const [a, b] = range;
        for (let i = 0; i <= SWEEP_POINTS; i++) xs.push(a + ((b - a) * i) / SWEEP_POINTS);
        return xs;
    }
    for (let i = 0; i <= SWEEP_POINTS; i++) {
        const u = -1 + (2 * i) / SWEEP_POINTS;
        xs.push(Math.sign(u) * (10 ** (4 * Math.abs(u)) - 1) / 10);
    }
    return xs;
}

/** A small fraction within `tol` (relative) of x, or null: 0.5 → 1/2, 2.3333333333 → 7/3. */
function nearFraction(x, tol = 1e-12) {
    if (!Number.isFinite(x) || Math.abs(x) > 1e12) return null;
    for (let d = 1; d <= 1000; d++) {
        const n = Math.round(x * d);
        if (Math.abs(n / d - x) <= tol * Math.max(1, Math.abs(x))) return rat(BigInt(n), BigInt(d));
    }
    return null;
}

/**
 * Solve left = right for `name` by sweeping it. Every change of sign is
 * narrowed to a root; every dip of |left - right| that stays on one side is
 * searched for a touch; a run of exact zeros is a stretch where it holds; and
 * an equation that holds at every point tried is an identity. Candidates are
 * worked nearest 0 first, so "the 12 nearest to 0" is what is listed.
 *
 * @returns {{ identity?: { tried: number, misses: number, skipped: number },
 *   items?: Array<{ x?: number, exact?: object, touch?: boolean, rough?: boolean, from?: number, to?: number }>,
 *   more?: boolean }}
 */
function solve(leftTree, rightTree, name, env, range) {
    const left = fold(leftTree, name, env), right = fold(rightTree, name, env);
    const scope = new Map(env);
    const at = (x) => {
        // The point tried is exactly this float, not a rounding of another number.
        scope.set(name, { f: x, point: true });
        cancelScale = 0;
        try {
            const l = num(evaluate(left, scope)), r = num(evaluate(right, scope));
            const f = l - r;
            if (!Number.isFinite(f)) return null;
            const size = Math.max(Math.abs(l), Math.abs(r), cancelScale);
            return { f, size, scale: Math.max(1, size) };
        } catch (e) {
            if (e instanceof CalcError && !(e instanceof BudgetError)) return null;
            throw e;
        }
    };
    const zeroish = (v) => Math.abs(v.f) <= ZERO_TOL * v.size;
    /** The small fraction near x, when it satisfies the equation exactly. */
    const exactAt = (x, tol) => {
        const frac = nearFraction(x, tol);
        if (!frac) return null;
        const exactScope = new Map(env);
        exactScope.set(name, frac);
        try {
            const l = evaluate(left, exactScope), r = evaluate(right, exactScope);
            return isRat(l) && isRat(r) && l.n === r.n && l.d === r.d ? frac : null;
        } catch (e) {
            if (e instanceof CalcError && !(e instanceof BudgetError)) return null;
            throw e;
        }
    };
    /**
     * A sign change narrowed onto a small fraction where a side is not
     * defined: (x^2 - 4)/(x - 2) = 4 closes in on 2, where it has no value.
     */
    const holeAt = (x) => {
        // Loosely: next to a hole the two sides are a cancellation, so the
        // search can stop 1e-8 short of it on a rounded 0.
        const frac = nearFraction(x, 1e-7);
        // Close relative to x itself: a root at 1e-13 is no hole at 0.
        if (!frac) return false;
        const x0 = num(frac);
        if (!(Math.abs(x0 - x) <= 1e-7 * Math.abs(x) || Math.abs(x) < 1e-15)) return false;
        const exactScope = new Map(env);
        exactScope.set(name, frac);
        try {
            evaluate(left, exactScope);
            evaluate(right, exactScope);
            return false;
        } catch (e) {
            if (!(e instanceof CalcError) || e instanceof BudgetError) throw e;
        }
        // Not defined at x0, and the two sides nearly agree just beside it: a
        // hole. Beside a pole they run apart, and a root close to one stays.
        const d = 1e-6 * Math.max(1, Math.abs(x0));
        return [at(x0 - d), at(x0 + d)].every(v => v && Math.abs(v.f) <= 1e-4 * v.scale);
    };

    const xs = sweepPoints(range);
    const values = xs.map(at);
    const tried = values.filter(Boolean).length;
    const misses = values.filter(v => v && !zeroish(v)).length;
    // (x+1)^2 = x^2 + 2x + 1 holds for every x: an identity, not roots. A few
    // misses in 200 are forgiven as rounding, and said.
    if (tried >= 100 && misses <= tried / 200) return { identity: { tried, misses, skipped: xs.length - tried } };

    /**
     * A root in [a, b] where f changes sign, narrowed to the float, or null for
     * a pole (|f| does not get small there) or a hole: (x^2 - 1)/(x - 1) = 2
     * changes sign at 1 and is not defined there, so it has no solution.
     */
    const bisect = (a, fa, b) => {
        for (let k = 0; k < 200 && b - a > 4 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b)); k++) {
            const m = (a + b) / 2;
            if (m <= a || m >= b) break;
            const fm = at(m);
            if (!fm) {
                // Not defined at m: the sign may change across that point
                // alone. A root is only on a side whose own sign changes.
                const step = (b - a) * 1e-6;
                const l = at(m - step), r = at(m + step);
                if (l?.f === 0) return m - step;
                if (r?.f === 0) return m + step;
                if (l && Math.sign(l.f) !== Math.sign(fa)) { b = m - step; continue; }
                if (r && Math.sign(r.f) === Math.sign(fa)) { a = m + step; fa = r.f; continue; }
                return null;
            }
            if (fm.f === 0) return m;
            if (Math.sign(fm.f) === Math.sign(fa)) { a = m; fa = fm.f; } else b = m;
        }
        const x = (a + b) / 2, there = at(x);
        return there && Math.abs(there.f) <= 1e-7 * there.scale ? x : null;
    };
    /** Around a dip at point i: a touch, two crossings close together, or nothing. */
    const touchAt = (i) => {
        const s = Math.sign(values[i].f);
        let a = xs[i - 1], b = xs[i + 1];
        let c = b - GOLD * (b - a), d = a + GOLD * (b - a);
        let fc = at(c), fd = at(d);
        for (let k = 0; k < 100 && b - a > 1e-15 * Math.max(Math.abs(a), Math.abs(b)); k++) {
            if (!fc || !fd) return [];
            if (fc.f === 0 || fd.f === 0) return [{ x: fc.f === 0 ? c : d, touch: true }];
            // It dips clearly through zero between the points tried: two
            // crossings, not a touch. A dip below zero by rounding alone
            // (x^2 - 2x + 1 is -2e-16 near 1) is still a touch, searched on.
            const through = s * fc.f < 0 && !zeroish(fc) ? [c, fc] : s * fd.f < 0 && !zeroish(fd) ? [d, fd] : null;
            if (through) {
                const [p, fp] = through;
                return [bisect(xs[i - 1], values[i - 1].f, p), bisect(p, fp.f, xs[i + 1])]
                    .filter(x => x !== null).map(x => ({ x }));
            }
            if (s * fc.f < s * fd.f) { b = d; d = c; fd = fc; c = b - GOLD * (b - a); fc = at(c); }
            else { a = c; c = d; fc = fd; d = a + GOLD * (b - a); fd = at(d); }
        }
        const x = (a + b) / 2, there = at(x);
        if (!there) return [];
        // A touch is found only to about 8 digits (|f| is flat there), so the
        // fraction it may be is looked for loosely, then checked exactly.
        const exact = exactAt(x, 1e-6);
        if (exact) return [{ x, exact, touch: true }];
        // A true touch is a few units in the last place from 0 at the bottom of
        // its dip; (x - 1)^2 + 1e-14 = 0 stops 1e-14 short and has no solution.
        return Math.abs(there.f) <= 16 * Number.EPSILON * there.size ? [{ x, touch: true, rough: true }] : [];
    };

    /**
     * Roots in the two spaces beside an exact zero at point i, looked for at 16
     * points each: x(x - 0.0001) = 0 has 0 on the sweep and 0.0001 between it
     * and the next point, where both ends are positive.
     */
    const besideZero = (i) => {
        const out = [];
        for (const side of [-1, 1]) {
            const far = values[i + side];
            if (!far || far.f === 0) continue;
            let px = xs[i + side], pf = far.f;
            for (let k = 15; k >= 1; k--) {
                const x = xs[i] + (xs[i + side] - xs[i]) * (k / 16);
                const v = at(x);
                if (!v) break;
                if (v.f === 0) { out.push(x); break; }
                if (Math.sign(v.f) !== Math.sign(pf)) {
                    const r = side > 0 ? bisect(x, v.f, px) : bisect(px, pf, x);
                    if (r !== null) out.push(r);
                    break;
                }
                px = x; pf = v.f;
            }
        }
        return out;
    };
    const sameSide = (u, v) => !!(u && v && u.f !== 0 && v.f !== 0 && Math.sign(u.f) === Math.sign(v.f));
    const dist = (i, j) => (xs[i] <= 0 && xs[j] >= 0 ? 0 : Math.min(Math.abs(xs[i]), Math.abs(xs[j])));
    const cands = [];
    for (let i = 0; i < xs.length; i++) {
        const v = values[i];
        if (!v) continue;
        if (v.f === 0) {
            // One exact zero is a root; a run of them is a stretch where it holds.
            let j = i;
            while (values[j + 1]?.f === 0) j++;
            cands.push(j === i ? { kind: 'zero', i, d: dist(i, i) } : { kind: 'stretch', i, j, d: dist(i, j) });
            i = j;
            continue;
        }
        const u = values[i - 1], w = values[i + 1];
        if (w && w.f !== 0 && Math.sign(w.f) !== Math.sign(v.f)) cands.push({ kind: 'cross', i, d: dist(i, i + 1) });
        if (sameSide(u, v) && sameSide(v, w)) {
            // A dip toward zero: at most half its higher neighbour, which any
            // touch of a smooth curve or a V (|x - 1|) is, and a mere wave is not.
            const s = Math.sign(v.f), here = s * v.f, l = s * u.f, r = s * w.f;
            if (here <= l && here <= r && here <= 0.5 * Math.max(l, r)) cands.push({ kind: 'touch', i, d: dist(i, i) });
        }
    }
    cands.sort((p, q) => p.d - q.d);

    const found = [];
    const keep = (item) => {
        // The same root reached twice, relative to its size: 1e-10 and -1e-10 are two.
        if (item.x !== undefined && found.some(o => o.x !== undefined && Math.abs(o.x - item.x) <= 1e-9 * Math.max(Math.abs(o.x), Math.abs(item.x)))) return;
        found.push(item);
    };
    for (const c of cands) {
        if (found.length > MAX_ROOTS) break;
        if (c.kind === 'zero') {
            const beside = besideZero(c.i);
            keep({ x: xs[c.i], touch: !beside.length && sameSide(values[c.i - 1], values[c.i + 1]) });
            for (const x of beside) keep({ x });
        }
        else if (c.kind === 'stretch') keep({ from: xs[c.i], to: xs[c.j] });
        else if (c.kind === 'cross') {
            const x = bisect(xs[c.i], values[c.i].f, xs[c.i + 1]);
            if (x !== null) keep({ x });
        } else for (const item of touchAt(c.i)) keep(item);
    }
    const more = found.length > MAX_ROOTS;
    const away = (it) => (it.x !== undefined ? Math.abs(it.x) : it.from <= 0 && it.to >= 0 ? 0 : Math.min(Math.abs(it.from), Math.abs(it.to)));
    found.sort((p, q) => away(p) - away(q));
    found.length = Math.min(found.length, MAX_ROOTS);
    found.sort((p, q) => (p.x ?? p.from) - (q.x ?? q.from));
    // A root that is a small fraction is checked exactly, so "x = 1" can be said
    // without "≈". Close first; then loosely, for a root rounding left flat
    // (1e6·(x^2 - 2x + 1) is found to 8 digits): the exact check guards both.
    for (const it of found) if (it.x !== undefined && !it.exact) it.exact = exactAt(it.x, 1e-12) || exactAt(it.x, 1e-6);
    const items = found.filter((it, k) => (it.exact || it.x === undefined || !holeAt(it.x))
        && (!it.exact || !found.slice(0, k).some(o => o.exact && o.exact.n === it.exact.n && o.exact.d === it.exact.d)));
    return { items, more };
}

/* ── statements ─────────────────────────────────────────────────────────── */

/** Split on ";" and new lines, but never inside brackets ("max(1; 2)" is no statement break). */
function statementsOf(text) {
    const out = [];
    let depth = 0, from = 0;
    for (let i = 0; i <= text.length; i++) {
        const c = text[i];
        if (c === '(' || c === '[') depth++;
        else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
        if (i === text.length || ((c === ';' || c === '\n') && depth === 0)) {
            const s = text.slice(from, i).trim();
            if (s) out.push(s);
            from = i + 1;
        }
    }
    return out;
}

/** A trailing ")" a call line lost (the text protocol strips one), put back. */
function balance(text) {
    let open = 0;
    for (const c of text) {
        if (c === '(') open++;
        else if (c === ')') open--;
    }
    return open > 0 && open <= 8 ? text + ')'.repeat(open) : text;
}

/** Top-level "=", "==" or "!=" in a token list, or -1. */
function relationAt(tokens) {
    let depth = 0;
    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t.t !== 'op') continue;
        if (t.v === '(' || t.v === '[') depth++;
        else if (t.v === ')' || t.v === ']') depth--;
        else if ((t.v === '=' || t.v === '==' || t.v === '!=') && depth === 0) return i;
    }
    return -1;
}

/** One solution as the model reads it. */
function describeRoot(it, name) {
    if (it.from !== undefined) {
        // The ends are points of the sweep, not found edges: six digits, no more.
        const end = (x) => formatFloat(Number(x.toPrecision(6)));
        return `every ${name} from about ${end(it.from)} to about ${end(it.to)} (it holds at each value tried there)`;
    }
    const touch = it.touch ? 'the two sides touch there without crossing' : '';
    if (it.exact) return `${name} = ${formatValue(it.exact)} (checked exactly${touch ? `; ${touch}` : ''})`;
    if (it.rough) return `${name} ≈ ${formatFloat(Number(it.x.toPrecision(8)))} (${touch}, so only about 8 digits are sure)`;
    return `${name} ≈ ${formatFloat(it.x)}${touch ? ` (${touch})` : ''}`;
}

/**
 * Work through one input, a statement at a time.
 *
 * @param {string} input
 * @returns {{ ok: boolean, lines: string[], notes: string[] }} one line per
 *   statement (an error is a line too: the statements before it still count),
 *   and the reading notes that apply (log is base 10, angles in radians).
 */
export function calculate(input) {
    const raw = String(input ?? '');
    if (!raw.trim()) return { ok: false, lines: ['Nothing to calculate.'], notes: [] };
    if (raw.length > CALC_INPUT_MAX) return { ok: false, lines: [`The input is longer than ${CALC_INPUT_MAX} characters; split it into several calculations.`], notes: [] };
    steps = 0;
    const text = normalizeInput(raw);
    const statements = statementsOf(text);
    const env = new Map();
    const ranges = new Map();
    const lines = [];
    const notes = new Set();
    let ok = true;
    let solves = 0;
    if (statements.length > MAX_STATEMENTS) {
        lines.push(`Only the first ${MAX_STATEMENTS} statements were worked out.`);
    }
    for (const statement of statements.slice(0, MAX_STATEMENTS)) {
        const shown = balance(statement).replace(/\s+/g, ' ');
        // A statement's rounding is its own: a cancellation earlier never loosens a later floor or sign.
        cancelScale = 0;
        try {
            // "4!=120" is 4! = 120 or 4 ≠ 120: asked, never guessed.
            if (/[\w)\]|!]!=/.test(statement)) fail('"!=" right after a number or bracket reads two ways: write "4! = 120" (a factorial, then equals) or "4 != 120" with spaces (not equal)');
            const tokens = tokenize(balance(statement));
            if (!tokens.length) continue;
            if (tokens.some(t => t.t === 'id' && t.v === 'log') && /\blog\s*\(/.test(statement) && !/\blog\s*\([^()]*,/.test(statement)) notes.add('log(x) is base 10 here; ln(x) is the natural logarithm');
            if (tokens.some(t => t.t === 'id' && ['sin', 'cos', 'tan', 'cot', 'sec', 'csc'].includes(t.v)) && !tokens.some(t => t.t === 'id' && t.v === 'deg')) notes.add('angles are in radians; write "30 deg" for degrees');

            // x in [a, b]: where to look for x.
            if (tokens.length >= 2 && tokens[0].t === 'id' && tokens[1].t === 'id' && tokens[1].v === 'in') {
                const inner = tokens.slice(2);
                if (inner[0]?.v !== '[' || inner.at(-1)?.v !== ']') fail('write a range as "x in [0, 10]"');
                const parts = [];
                let depth = 0, start = 1;
                for (let i = 1; i < inner.length - 1; i++) {
                    const v = inner[i].v;
                    if (v === '(' || v === '[') depth++;
                    else if (v === ')' || v === ']') depth--;
                    else if (v === ',' && depth === 0) { parts.push(inner.slice(start, i)); start = i + 1; }
                }
                parts.push(inner.slice(start, inner.length - 1));
                if (parts.length !== 2) fail('write a range as "x in [0, 10]"');
                const [a, b] = parts.map(p => num(evaluate(parseExpression(p), env)));
                if (!(Number.isFinite(a) && Number.isFinite(b) && a < b)) fail('a range needs a smaller number first, like [0, 10]');
                ranges.set(tokens[0].v, [a, b]);
                lines.push(`${shown}: looking for ${tokens[0].v} between ${formatFloat(a)} and ${formatFloat(b)}`);
                continue;
            }

            const eq = relationAt(tokens);
            if (eq < 0) {
                const value = evaluate(parseExpression(tokens), env);
                lines.push(`${shown} = ${formatValue(value).replace(/^= /, '')}`.replace(/= ≈/, '≈'));
                continue;
            }
            const leftTokens = tokens.slice(0, eq), rightTokens = tokens.slice(eq + 1);
            if (!leftTokens.length || !rightTokens.length) fail(`an "${tokens[eq].v}" needs something on both sides`);
            const right = parseExpression(rightTokens);
            const notEqual = tokens[eq].v === '!=';
            // name = value, when the value does not use the name. A built-in
            // name on the left ("pi = 3.14159") is a check, never a new value.
            if (!notEqual && leftTokens.length === 1 && leftTokens[0].t === 'id' && !RESERVED.has(leftTokens[0].v) && !freeNames(right).has(leftTokens[0].v)) {
                const name = leftTokens[0].v;
                const value = evaluate(right, env);
                env.set(name, value);
                lines.push(`${name} = ${formatValue(value)}`.replace(/= ≈/, '≈'));
                continue;
            }
            const left = parseExpression(leftTokens);
            const unknown = [...new Set([...freeNames(left), ...freeNames(right)])].filter(n => !env.has(n));
            if (unknown.length === 0) {
                cancelScale = 0;
                const l = evaluate(left, env), r = evaluate(right, env);
                const same = sameValue(l, r, cancelScale);
                const exact = isRat(l) && isRat(r);
                const fl = formatValue(l), fr = formatValue(r);
                const sides = `left side ${fl}, right side ${fr}`;
                if (notEqual) {
                    lines.push(`${shown} (read as "not equal"): ${same ? 'FALSE, the two sides are equal' : 'TRUE, they differ'} (${sides})`);
                } else if (!same) {
                    lines.push(`${shown}: FALSE (${sides})`);
                } else if (exact) {
                    lines.push(`${shown}: TRUE (exactly; both sides ${fl})`);
                } else {
                    lines.push(`${shown}: TRUE (to about 12 significant digits of the numbers involved; ${fl === fr ? `both sides ${fl}` : `${sides}, the difference being rounding`})`);
                }
                continue;
            }
            if (notEqual) fail(`"!=" compares two values, and "${unknown[0]}" has none: give it one first`);
            if (unknown.length > 1) fail(`two unknowns (${unknown.join(', ')}): give all but one a value first`);
            if (++solves > MAX_SOLVES) fail(`at most ${MAX_SOLVES} equations are solved per calculation`);
            const name = unknown[0];
            const range = ranges.get(name) || null;
            const where = range ? `${formatFloat(range[0])} to ${formatFloat(range[1])}` : '-999.9 to 999.9';
            const { identity, items, more } = solve(left, right, name, env, range);
            if (identity) {
                const { tried, misses, skipped } = identity;
                const holds = misses ? `all but ${misses} of the ${tried} values of ${name} tried` : `every value of ${name} tried (${tried} of them)`;
                const gaps = skipped ? `, leaving out ${skipped} where a side is not defined` : '';
                lines.push(`${shown}: holds for ${holds}, from ${where}${gaps}: an identity, not an equation with particular solutions${misses ? ' (the others may be rounding)' : ''}`);
                continue;
            }
            if (!items.length) {
                lines.push(`${shown}: no real solution for ${name} found from ${where} (searched numerically: one outside that range, one where both sides only touch between the values tried, or one closer to another than the spacing of those values, can be missed)`);
                continue;
            }
            const listed = items.map(it => describeRoot(it, name));
            const noun = items.some(it => it.from !== undefined) ? 'result' : 'real solution';
            const count = more
                ? `more than ${MAX_ROOTS} ${noun}s found from ${where}, the ${MAX_ROOTS} found nearest to 0 shown (set a range like "${name} in [0, 10]" first to look elsewhere)`
                : `${items.length} ${noun}${items.length === 1 ? '' : 's'} found from ${where}`;
            lines.push(`${shown}: ${listed.join('; ')} — ${count} (searched numerically: a solution outside that range, or one closer to another than the spacing of the values tried, can be missed)`);
        } catch (e) {
            // Every failure is a line, never a throw out of the lookup: the
            // statements before it still count.
            ok = false;
            const why = e instanceof CalcError ? e.message
                : e instanceof RangeError ? 'the numbers grow too large'
                    : `the calculator could not work this statement (${e?.name || 'error'})`;
            lines.push(`${shown}: could not calculate — ${why}`);
        }
    }
    return { ok, lines, notes: [...notes] };
}

/** The tool's text for the model: every line, then the reading notes. */
export function calculationText(input) {
    const { ok, lines, notes } = calculate(input);
    return {
        ok,
        text: [
            'CALCULATOR (exact fractions while possible; "≈" marks a rounded value):',
            ...lines.map(l => `- ${l}`),
            ...(notes.length ? [`(${notes.join('; ')}.)`] : []),
        ].join('\n'),
    };
}
