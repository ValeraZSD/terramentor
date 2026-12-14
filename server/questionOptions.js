/**
 * Answer-option identity: when are two multiple-choice options the same choice?
 * No imports on purpose: the generator's gate (`feedQuality.js`) and the
 * read-only auditor (`tools/feed-audit.mjs`) share this definition, and importing
 * `feedQuality.js` would pull in `database.js`, which opens the DB read-write and
 * migrates.
 */

/**
 * Reduce an option to what it says, so two spellings of one value (such as 1.5
 * and 3/2) are recognised as the same distractor.
 */
export function canonicalOption(option) {
    return reduceOption(option).toLowerCase();
}

// The reduction with case kept: case carries meaning in science options (5 MW vs
// 5 mW), so the comparison must not fold it. `canonicalOption` folds, for
// checking whether the key is written like an option. `\left`/`\right` are
// dropped only as whole commands; `\rightarrow` is an arrow.
function reduceOption(option) {
    return String(option ?? '')
        .replace(/\$+/g, '')
        .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)')
        .replace(/\\(?:left|right|quad|qquad|ensuremath)(?![A-Za-z])|\\[,;!]/g, '')
        .replace(/[{}\s]/g, '');
}

// Running text, not a symbol, a unit or a formula: two words of three letters
// or more, none of them mixed-case (`MPa`, `MeV`, `NASA`), and no `$` or `\`
// (`$\Delta \theta$` is two long words and still a formula).
function isSentence(option) {
    const s = String(option ?? '');
    if (/[$\\]/.test(s) || !/\p{L}{3,}\s+\p{L}{3,}/u.test(s)) return false;
    return (s.match(/\p{L}+/gu) ?? []).every(word => !/\p{L}\p{Lu}/u.test(word));
}

// An assignment's `=`: not the tail of `<=`, `>=`, `!=` and not half of `==`.
// Those are comparisons, and the text before them is part of what is compared.
const ASSIGNMENT = /(?<![<>!=])=(?!=)/g;

/** The label and the numeric value an option states, `{ label: '', value: null }` when it states none. */
function readOption(option) {
    const whole = reduceOption(option);
    let label = '';
    let s = whole;
    const assignments = [...whole.matchAll(ASSIGNMENT)];
    if (assignments.length) {
        const at = assignments[assignments.length - 1].index;
        label = whole.slice(0, at);
        s = whole.slice(at + 1);
    }
    s = s.toLowerCase().replace(/\\times10\^\(?([+-]?\d+)\)?/, 'e$1').replace(/\\cdot/g, '*');
    const frac = /^\(?([+-]?\d*\.?\d+)\)?\/\(?([+-]?\d*\.?\d+)\)?$/.exec(s);
    if (frac) {
        const denominator = parseFloat(frac[2]);
        return { label, value: denominator === 0 ? null : parseFloat(frac[1]) / denominator };
    }
    if (/^[+-]?\d*\.?\d+(?:e[+-]?\d+)?$/.test(s)) return { label, value: parseFloat(s) };
    return { label, value: null };
}

/**
 * The numeric value an option states, or null. Strict on purpose: only a bare
 * number, a simple fraction, or "label = <that>". A looser reader would call "85
 * m" and "85 seconds" equal, and a false positive silently discards a good
 * question.
 */
export function optionValue(option) {
    return readOption(option).value;
}

/**
 * True when two answers are the same choice in different clothes, case folded:
 * for comparing a free-hand answer with a stored one, where "boil" and "Boil"
 * match.
 * Values match only under the same label (`x = 2` vs `y = 2`; `i <= 5` vs `i ==
 * 5`). An unlabelled value matches a labelled one (`2` and `x = 2`).
 */
export function sameOption(a, b) {
    return sameChoice(a, b, true);
}

/**
 * The same comparison for telling a question's own options apart. Case is kept
 * for symbols, units and formulas, and folded for a sentence, whose capital
 * letter is typography: "Melt the butter" and "melt the butter" are one step,
 * "5 MW" and "5 mW" are two powers.
 */
export function sameOptionCased(a, b) {
    return sameChoice(a, b, false);
}

function sameChoice(a, b, fold) {
    let ra = reduceOption(a);
    let rb = reduceOption(b);
    if (fold) { ra = ra.toLowerCase(); rb = rb.toLowerCase(); }
    if (ra === rb) return true;
    if (!fold && isSentence(a) && isSentence(b) && ra.toLowerCase() === rb.toLowerCase()) return true;
    const x = readOption(a);
    const y = readOption(b);
    if (x.value === null || y.value === null) return false;
    const lx = fold ? x.label.toLowerCase() : x.label;
    const ly = fold ? y.label.toLowerCase() : y.label;
    if (lx && ly && lx !== ly) return false;
    return Math.abs(x.value - y.value) <= 1e-9 * Math.max(1, Math.abs(x.value), Math.abs(y.value));
}

/**
 * Where the key sits among the options: the one written exactly like it, else
 * the one that differs only by case (a stray capital in the key must not turn
 * the key-shape checks off), else -1.
 */
function keyIndexOf(options, key) {
    const exact = options.findIndex(o => sameOptionCased(o, key));
    return exact !== -1 ? exact : options.findIndex(o => sameOption(o, key));
}

// Small numbers written as words, so a stem's "five" counts as 5 in the echo
// check. Stops at twelve: beyond that prose uses digits.
const NUMBER_WORDS = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
    seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
    half: 0.5, quarter: 0.25, third: 1 / 3, double: 2, triple: 3, quadruple: 4,
};

/**
 * Every number the stem states, as values: digits and small number words.
 * Deliberately generous where `optionValue` is strict: that one decides whether
 * to throw a question away, so a false positive is costly; this one detects a key
 * echoing the stem, where a miss is the worse error.
 */
export function stemNumbers(stem) {
    const text = String(stem ?? '').toLowerCase();
    const out = new Set();
    for (const m of text.matchAll(/[+-]?\d+(?:[.,]\d+)?/g)) {
        const v = parseFloat(m[0].replace(',', '.'));
        if (Number.isFinite(v)) out.add(v);
    }
    for (const [word, value] of Object.entries(NUMBER_WORDS)) {
        if (new RegExp(`\\b${word}\\b`).test(text)) out.add(value);
    }
    return out;
}

/** Every number an option mentions, whatever surrounds it: "$5f_1$" -> {5, 1}. */
function numbersIn(option) {
    const out = new Set();
    for (const m of String(option ?? '').matchAll(/\d+(?:\.\d+)?/g)) {
        const v = parseFloat(m[0]);
        if (Number.isFinite(v)) out.add(v);
    }
    return out;
}

/**
 * The numbers that tell one option apart from the others: every number in each
 * option, minus those every option shares. $5f_1$, $4f_1$, $3f_1$ gives 5, 4, 3
 * (the shared subscript falls away). Not `optionValue`, which reads "$5f_1$" as
 * no value.
 */
function distinguishingNumbers(options) {
    const per = options.map(numbersIn);
    const shared = per.length
        ? [...per[0]].filter(v => per.every(s => s.has(v)))
        : [];
    return per.map(s => new Set([...s].filter(v => !shared.includes(v))));
}

/**
 * Does the correct option repeat a number the stem already gave while no
 * distractor does? A learner who understands nothing picks the number just read.
 * Needs at least three options that differ by a number (two options are the
 * true/false rules' business). If any distractor also echoes the stem, the number
 * is a shared premise and this is false.
 */
export function keyEchoesStem(stem, options, correctAnswer) {
    const stated = stemNumbers(stem);
    if (stated.size === 0) return false;
    const opts = Array.isArray(options) ? options : [];
    if (opts.length < 3) return false;

    const marks = distinguishingNumbers(opts);
    if (marks.filter(s => s.size > 0).length < 3) return false;

    const echoes = (set) => [...set].some(v => [...stated].some(
        n => Math.abs(n - v) <= 1e-9 * Math.max(1, Math.abs(n), Math.abs(v)),
    ));

    const keyIndex = keyIndexOf(opts, correctAnswer);
    if (keyIndex === -1) return false;
    if (!echoes(marks[keyIndex])) return false;

    // A distractor that also appears in the stem makes the number a premise.
    for (let i = 0; i < opts.length; i++) {
        if (i === keyIndex) continue;
        if (echoes(marks[i])) return false;
    }
    return true;
}

/**
 * Do the key and a distractor sit symmetrically about a number the stem states,
 * close to it, in a stem that compares against that number? Such a stem is
 * under-determined ("5 beats against a 520 Hz reference" fits 515 and 525).
 * Requires a comparative cue and the pair within 20% of the stem number, since
 * any symmetric pair fires too often. Precision over recall: a weakness (retry,
 * then serve with it recorded), never a veto.
 */
const COMPARATIVE_CUE = /\b(against|compared|relative to|reference|beat|beats|difference|apart|more than|less than|higher|lower|above|below|faster|slower|later|earlier)\b/i;

export function symmetricAboutStem(stem, options, correctAnswer) {
    const text = String(stem ?? '');
    if (!COMPARATIVE_CUE.test(text)) return null;
    const stated = [...stemNumbers(text)].filter(r => r > 0);
    if (!stated.length) return null;
    const opts = Array.isArray(options) ? options : [];
    const keyIndex = keyIndexOf(opts, correctAnswer);
    if (keyIndex === -1) return null;
    const keyNums = [...numbersIn(opts[keyIndex])];
    for (let i = 0; i < opts.length; i++) {
        if (i === keyIndex) continue;
        for (const d of numbersIn(opts[i])) for (const k of keyNums) for (const r of stated) {
            if (k === d || k === r || d === r) continue;
            const symmetric = Math.abs((k + d) / 2 - r) <= 1e-9 * Math.max(1, r);
            const close = Math.abs(k - d) <= 0.2 * r;
            if (symmetric && close) return { reference: r, key: k, distractor: d };
        }
    }
    return null;
}

/**
 * Is the correct option conspicuously longer than every distractor? The key often
 * collects qualifying clauses while distractors stay blunt. Thresholds are loose:
 * 1.6x the longest distractor and 25 characters clear of it.
 */
export function keyIsLengthOutlier(options, correctAnswer) {
    const opts = Array.isArray(options) ? options : [];
    if (opts.length < 3) return false;
    const key = String(correctAnswer ?? '').trim();
    if (key.length < 24) return false;
    // Only the key's own option is left out: a distractor that differs from it
    // by case is a different choice, and its length counts.
    const keyIndex = keyIndexOf(opts, correctAnswer);
    const others = opts.filter((_, i) => i !== keyIndex).map(o => String(o ?? '').trim().length);
    if (others.length < 2) return false;
    const longest = Math.max(...others);
    return key.length >= longest * 1.6 && key.length - longest >= 25;
}

// The one option family broken by construction: options are shuffled before
// display, so "all of the above" has nothing to refer to.
// Deliberately narrow: "Cannot be determined" can be a correct answer, and
// flagging it would discard good questions. A gate here fails toward keeping the
// question.
const SHAPE_ONLY_OPTION = /^\W*(?:all|none|any|both)\s+of\s+(?:the\s+)?(?:above|these|them|the\s+others)\b/i;

export function isShapeOnlyOption(option) {
    return SHAPE_ONLY_OPTION.test(String(option ?? '').trim());
}
