/**
 * Deterministic arithmetic checks on taught prose.
 *
 * No imports on purpose: the generator's gate (feedQuality.js) and the read-only
 * auditor (tools/feed-audit.mjs) must apply the identical rule, and the auditor
 * cannot import feedQuality.js without pulling in database.js, which opens the DB
 * read-write and runs migrations.
 *
 * A mechanical check beats a model round-trip here: no latency, no chance of the
 * checker being wrong, and it keeps working when the model audit is unavailable.
 */

/** The Greek macros kept as symbols; all of them (and λ) fall in α-ω. */
const GREEK = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', theta: 'θ', phi: 'φ',
    omega: 'ω', mu: 'μ', nu: 'ν', rho: 'ρ', sigma: 'σ', tau: 'τ',
};

/**
 * Normalise LaTeX-ish maths into a form a small parser can read.
 * Only the transformations needed by `linearCombinationFaults` below.
 */
function normalizeMath(text) {
    return String(text || '')
        .replace(/\$+/g, ' ')
        .replace(/\\[dt]?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, '($1)/($2)')
        .replace(/\\(?:left|right|,|;|!|:|quad|qquad)/g, '')
        .replace(/\\cdot|\\times/g, '*')
        .replace(/\\lambda/g, 'λ')
        // Each Greek letter is its own quantity, so each keeps its own symbol:
        // folding them into one would read "θ = 2φ" as "γ = 2γ".
        .replace(/\\(alpha|beta|gamma|delta|theta|phi|omega|mu|nu|rho|sigma|tau)(?![A-Za-z])/g, (_, name) => GREEK[name])
        // EVERY remaining macro becomes a BREAK, never whitespace: deleting them
        // welds two separate equations into one false chain ("$L = \lambda_1/4
        // \implies \lambda_1 = 4L$" would read "L = … = 4L").
        //
        // A following single ASCII letter is swallowed with it, because the macro
        // qualifies that letter (\Delta x, \vec v), and reading the bare letter
        // changes which quantity is meant. Losing a checkable equation is the
        // cheap direction to be wrong in.
        .replace(/\\[a-zA-Z]+\s*[A-Za-z]?/g, ' § ')
        // \frac leaves "(L)/(3)"; a parenthesis around a lone token is noise.
        .replace(/\(\s*([A-Za-z0-9α-ω_.]+)\s*\)/g, '$1')
        .replace(/[ \t]+/g, ' ');
}

/**
 * Is this whitespace-delimited token part of an equation rather than prose?
 *
 * The load-bearing clause bans two consecutive ASCII letters. Without it, a chain
 * scanned by character class runs through the words between two SEPARATE
 * equations ("$L = \lambda_1/4$ so $\lambda_1 = 4L$"). Variables are single
 * letters; anything longer is a word or a unit.
 */
function isMathToken(token) {
    if (!/^[0-9A-Za-zα-ω_{}().\/*+\-=]+$/.test(token)) return false;
    return !/[A-Za-z]{2}/.test(token);
}

/** Runs of consecutive math tokens that contain at least one "=". */
function equationRuns(normalized) {
    const runs = [];
    for (const line of normalized.split(/[\n,;:]+/)) {
        let current = [];
        const flush = () => {
            const text = current.join(' ').trim().replace(/[.]+$/, '');
            if (current.length && text.includes('=')) runs.push(text);
            current = [];
        };
        for (const token of line.split(/\s+/)) {
            if (!token) continue;
            if (isMathToken(token)) current.push(token);
            else flush();
        }
        flush();
    }
    return runs;
}

// One additive term in a single symbol: an optional numeric coefficient, the
// symbol, an optional numeric denominator. "3λ/4", "λ/2", "2L".
//
// A SUBSCRIPT IS PART OF THE SYMBOL'S IDENTITY: x and x_0 are different
// quantities, so "x = x - x_0" defines displacement and does not claim x is zero.
const TERM = /^\s*([+-]?)\s*(\d+(?:\.\d+)?)?\s*\*?\s*([A-Za-zα-ω](?:_\{?\w+\}?)?)\s*(?:\/\s*(\d+(?:\.\d+)?))?\s*$/;

/**
 * Read "λ/4 + λ/2 + λ/2" as { symbol: 'λ', value: 1.25 }, or null when the
 * expression is anything more complicated than a sum of multiples of ONE symbol.
 *
 * Returning null on anything unfamiliar is the whole safety property: this only
 * ever reports a fault it has fully evaluated, so it cannot invent one.
 */
function sumOfOneSymbol(expression) {
    const parts = String(expression).split(/(?=[+-])/).filter(p => p.trim());
    if (!parts.length) return null;
    let symbol = null;
    let total = 0;
    for (const part of parts) {
        const m = TERM.exec(part);
        if (!m) return null;
        const [, sign, coefficient, sym, denominator] = m;
        if (symbol === null) symbol = sym;
        else if (symbol !== sym) return null;
        const d = denominator === undefined ? 1 : parseFloat(denominator);
        if (!d) return null;
        const c = coefficient === undefined ? 1 : parseFloat(coefficient);
        total += (sign === '-' ? -1 : 1) * (c / d);
    }
    return { symbol, value: total, terms: parts.length };
}

const TOLERANCE = 1e-9;

/**
 * Faults in equations of the form "aX + bX + … = cX", where every term is a
 * multiple of one symbol: the shape where a model hand-sums and slips (segments,
 * fractions of a whole, series terms).
 *
 * A chain with several "=" is checked segment by segment, comparing only segments
 * of the SAME symbol: "L = λ/4 + λ/2" is skipped (a definition), while two λ
 * segments are compared.
 *
 * Returns [{ statement, left, right, expected }]; empty means nothing checkable
 * was found, which is neither a pass nor a fail.
 */
export function linearCombinationFaults(text) {
    const faults = [];
    for (const chain of equationRuns(normalizeMath(text))) {
        const segments = chain.split('=').map(s => s.trim().replace(/[.]+$/, '')).filter(Boolean);
        if (segments.length < 2) continue;
        const parsed = segments.map(sumOfOneSymbol);
        for (let i = 0; i < parsed.length; i++) {
            for (let j = i + 1; j < parsed.length; j++) {
                const a = parsed[i];
                const b = parsed[j];
                if (!a || !b || a.symbol !== b.symbol) continue;
                // "x = 2x" is an equation to solve or a supposition ("suppose",
                // "solve 5x = 2x"), not a claim that two things are equal. Only a
                // pair with an actual sum in it says "this adds up".
                if (a.terms < 2 && b.terms < 2) continue;
                if (Math.abs(a.value - b.value) <= TOLERANCE * Math.max(1, Math.abs(a.value))) continue;
                faults.push({
                    statement: chain.slice(0, 120),
                    left: segments[i],
                    right: segments[j],
                    expected: `${segments[i]} = ${Number(a.value.toFixed(6))}${a.symbol}, but ${segments[j]} = ${Number(b.value.toFixed(6))}${b.symbol}`,
                });
            }
        }
    }
    return faults;
}
