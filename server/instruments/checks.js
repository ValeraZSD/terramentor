// server/instruments/checks.js — the four checks that cost nothing, judged in
// the server from the facts the instrument child gathered (facts.js).
//
//   1. Contract: the manifest, the exports, every call inside its limits, the
//      item or brief in shape, the picture inside the allowlist, claims stated.
//   2. Behaviour over many seeds across the knob corners: the same item for the
//      same seed and knobs; the key graded right by the app's own grader;
//      exactly one right option; items that vary; nothing thrown; every claim
//      holding on its picture; no answer leaking into the prompt, the alt or
//      the picture's text; measures that grow worse with distance.
//   3. Proof bounds: blind guessers scored on a pool of items cannot pass the
//      proposed proof rule, a learner right half the time rarely does, and one
//      right nine times in ten usually does. The best guesser's rate is the
//      instrument's guess value. Sessions skip it (their rubric is calibrated
//      with a grader model).
//   4. Pictures as a learner sees them, in both reference themes: not blank,
//      not clipped, marks and text with enough contrast, text large enough on
//      the narrowest card, not overlapping, every character in the font.
//
// The verdict on an answer is always the app's own grader (answerFormats.js)
// with the tolerance the manifest declares; an instrument never grades. A
// check that fails stops the run: the later ones are reported as not run.

import { randomBytes } from 'node:crypto';
import { gradeLocally, normalizeTyped, numericWindow } from '../answerFormats.js';
import { sameOption } from '../questionOptions.js';
import { binomialTail, clopperPearsonUpper, signTest } from './stats.js';
import { CHECK, CONTRACT, LIMITS, finding, validateManifest, validateCode, instrumentVersion, buildPlan, nestingOf } from './contract.js';

const NAMES = { 1: 'Contract', 2: 'Behaviour', 3: 'Proof rule', 4: 'Pictures' };

// In this process, for the checks' own tests; the server gathers in a child
// (runner.js). Loaded on first use, so the server never loads the engine.
const gatherHere = async (input) => (await import('./facts.js')).gatherFacts(input);

/** One item, made in this process (tests and tools). */
export async function instrumentItem(instrument, { seed, knobs }) {
    return (await import('./facts.js')).makeItem(instrument, { seed, knobs });
}

// ---- findings ----------------------------------------------------------------------------

// The same finding on many seeds is one finding, with how many seeds and the
// first seed it was seen on.
function collect(list, total = null) {
    const byKey = new Map();
    for (const f of list) {
        const k = `${f.code}|${f.message}`;
        const seen = byKey.get(k);
        if (seen) seen.count++;
        else byKey.set(k, { ...f, count: 1 });
    }
    return [...byKey.values()].slice(0, CHECK.findingsPerCheck).map(({ count, ...f }) => (
        count > 1 || total ? { ...f, message: `${f.message}${total ? ` (on ${count} of ${total} seeds)` : ` (on ${count} seeds)`}` } : f));
}

const round = (n, places = 4) => (Number.isFinite(n) ? Math.round(n * 10 ** places) / 10 ** places : n);

// ---- grading with the app's own graders -----------------------------------------------------

function questionFor(manifest, item) {
    const kind = manifest.input.kind;
    if (kind === 'numeric') return { type: 'numeric', correct_answer: String(item.key), tolerance: manifest.input.tolerance };
    if (kind === 'multiple_choice') return { type: 'multiple_choice', correct_answer: item.key, options: item.options };
    if (kind === 'true_false') return { type: 'true_false', correct_answer: String(item.key) };
    return { type: 'fill_in', correct_answer: item.key };
}

const graded = (manifest, item, response) => gradeLocally(questionFor(manifest, item), String(response)) === true;

// ---- check 2: leaks ---------------------------------------------------------------------------

const tokens = (s) => String(s).normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Whether `text` shows the key's words in a row. Linear (Knuth-Morris-Pratt): this runs in the server. */
export function containsTokens(text, key) {
    const k = tokens(key);
    if (!k.length) return String(text).toLowerCase().includes(String(key).toLowerCase());
    const t = tokens(text);
    const fail = new Int32Array(k.length);
    for (let i = 1, j = 0; i < k.length; i++) {
        while (j && k[i] !== k[j]) j = fail[j - 1];
        if (k[i] === k[j]) j++;
        fail[i] = j;
    }
    for (let i = 0, j = 0; i < t.length; i++) {
        while (j && t[i] !== k[j]) j = fail[j - 1];
        if (t[i] === k[j]) j++;
        if (j === k.length) return true;
    }
    return false;
}

const NUMBER = /[-+]?(?:\d+(?:[.,]\d+)*|[.,]\d+)(?:[eE][-+]?\d+)?/g;
// A number times a power of ten, written the ways the grader folds.
const POWER_OF_TEN = /([-+]?(?:\d+(?:[.,]\d+)*|[.,]\d+))\s*[×x*]\s*10\s*(?:\^|\*\*)?\s*([-+]?\d+)/gi;
// Every way a text writes a minus sign.
const MINUS = /[\u2212\u2012\u2013\uFE63\uFF0D]/g;
// Ratios are taken between the first numbers only: "37 of 50" sits close.
const RATIO_NUMBERS = 24;

// The values one written number may mean: "1,234" is 1234 or 1.234, "1.5"
// 1.5, "1.6e3" 1600 (the numeric grader reads that notation too).
function readings(s) {
    const [, mantissa, exponent] = /^(.*?)(?:[eE]([-+]?\d+))?$/.exec(s);
    const read = plainReadings(mantissa);
    if (exponent === undefined) return read;
    // A mantissa JavaScript writes with its own exponent ("1e-7") adds it.
    return read.map((n) => {
        const [digits, own] = n.toExponential().split('e');
        return Number(`${digits}e${Number(own) + Number(exponent)}`);
    }).filter(Number.isFinite);
}

function plainReadings(s) {
    const out = [];
    const sign = s[0] === '-' ? -1 : 1;
    const body = s.replace(/^[-+]/, '');
    const parts = body.split(/[.,]/);
    if (parts.length === 1) out.push(Number(body));
    else if (parts.length === 2) out.push(Number(`${parts[0]}.${parts[1]}`));
    // Grouped thousands, with a decimal part after the last separator or not;
    // the first group is one to three digits and not a lone 0 (".500" and
    // "0.500" are a half).
    const grouped = /^[1-9]\d{0,2}$/.test(parts[0]);
    if (grouped && parts.length >= 2 && parts.slice(1).every((p) => p.length === 3)) out.push(Number(parts.join('')));
    if (grouped && parts.length >= 3 && parts.slice(1, -1).every((p) => p.length === 3)) out.push(Number(`${parts.slice(0, -1).join('')}.${parts.at(-1)}`));
    return out.filter(Number.isFinite).map((n) => sign * n);
}

/**
 * The numbers a text shows, and every ratio of two of the first ones as a
 * fraction and as a percentage: "37 of 50" gives the key 74 away as surely as
 * "74" does.
 */
export function numbersIn(text) {
    const plain = String(text).replace(MINUS, '-');
    // "1.6 × 10^3" is one number to the grader (answerFormats.js SCIENTIFIC);
    // its parts are read as well, as written.
    const powers = [...plain.matchAll(POWER_OF_TEN)].flatMap((m) => readings(`${m[1]}e${m[2]}`));
    const found = [...(plain.match(NUMBER) || []).flatMap(readings), ...powers];
    const out = [...found];
    const near = found.slice(0, RATIO_NUMBERS);
    for (const a of near) for (const b of near) if (a !== b && b !== 0) out.push(a / b, (100 * a) / b);
    return out;
}

/**
 * Whether `text` shows `key`: for a numeric item a number (or a ratio of two)
 * the app's grader would accept as the key, beside a hair of rounding in the
 * ratio itself; otherwise the key's words in a row (exported for the gate).
 */
export function showsKey(text, key, manifest) {
    if (manifest.input.kind !== 'numeric') return containsTokens(text, String(key));
    const near = numericWindow(manifest.input.tolerance) + Math.abs(key) * 1e-12;
    return numbersIn(text).some((n) => Math.abs(n - key) <= near);
}

function leakTest(entries, manifest, field) {
    const shows = (text, key) => showsKey(text, key, manifest);
    let a = 0;
    let b = 0;
    entries.forEach((e, i) => {
        const text = field(e.item);
        if (!text) return;
        // Chance: the key of another seed, shown by the same text. A label that
        // never changes (an axis tick) shows another seed's key as often as
        // its own, so it cannot look like a leak.
        const other = entries[(i + 1) % entries.length].item.key;
        const own = shows(text, e.item.key);
        const theirs = shows(text, other);
        if (own && !theirs) a++;
        if (theirs && !own) b++;
    });
    const p = signTest(a, b);
    return { a, b, p, leak: p < CHECK.leakP && a >= Math.max(CHECK.leakMin, CHECK.leakShare * entries.length) };
}

const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The numbers a text prints as written, each once (no ratios: a hint is a
// number a learner could copy). With a unit, only numbers written with it:
// "45%" reads as an answer, "3 o'clock" in an alt does not.
// A unit that ends in a letter ends a word: "m" is not the start of "minutes".
const unitEnd = (unit) => (/\p{L}$/u.test(unit) ? '(?!\\p{L})' : '');
const printed = (text, unit) => {
    const plain = String(text ?? '').replace(MINUS, '-');
    if (unit) {
        const withUnit = new RegExp(`(${NUMBER.source})\\s*${escaped(unit)}${unitEnd(unit)}`, 'giu');
        return [...new Set([...plain.matchAll(withUnit)].flatMap((m) => readings(m[1])))];
    }
    const powers = [...plain.matchAll(POWER_OF_TEN)].flatMap((m) => readings(`${m[1]}e${m[2]}`));
    return [...new Set([...(plain.match(NUMBER) || []).flatMap(readings), ...powers])];
};

/**
 * Hints on numeric items (exported for the gate): a number printed with the
 * item that the app's grader would accept as the answer, where that number
 * varies from item to item. A number printed on CHECK.hintLabelShare of the
 * seeds or more is a label of the layout (a scale's end, a rule in the
 * prompt) and may sit near the key; a distractor ("Yesterday: 45%") must not.
 * The leak test above asks whether a text shows the key more often than
 * chance; this asks whether it ever shows it, which a distractor drawn at
 * random does now and then. Returns the seeds with a hint and the first.
 */
export function hintsIn(entries, manifest, field) {
    const near = numericWindow(manifest.input.tolerance);
    const unit = String(manifest.input.unit ?? '').trim();
    const numbers = entries.map((e) => printed(field(e.item) ?? '', unit));
    const seen = new Map();
    for (const list of numbers) for (const n of list) seen.set(n, (seen.get(n) ?? 0) + 1);
    const label = (n) => seen.get(n) >= CHECK.hintLabelShare * entries.length;
    let seeds = 0;
    let first = null;
    entries.forEach((e, i) => {
        const key = Number(e.item.key);
        const hint = numbers[i].find((n) => !label(n) && Math.abs(n - key) <= near + Math.abs(key) * 1e-12);
        if (hint === undefined) return;
        seeds++;
        first ??= { entry: e, number: hint };
    });
    return { seeds, first };
}

// "within 5 points", "± 5", "plus or minus 5", "5 points either way": what a
// prompt tells the learner counts as right. Read only in a sentence that
// speaks of the answer being counted: "a team within 2 points of the leader"
// and "12.5 ± 0.5 cm" are data, not an allowance.
const STATED = (unit) => {
    const u = unit ? `|${escaped(unit)}${unitEnd(unit)}` : '';
    const n = '(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:[.,]\\d+)?)(?!\\d)';
    const units = `(?:percentage\\s+points?|points?|percent|%${u})`;
    return [
        new RegExp(`\\bwithin\\s+(?:about\\s+|±\\s*)?${n}\\s*${units}`, 'giu'),
        new RegExp(`(?:±|\\+\\s*/\\s*-|\\bplus\\s+or\\s+minus)\\s*${n}`, 'giu'),
        new RegExp(`${n}\\s*${units}?\\s+either\\s+way`, 'giu'),
    ];
};
const ALLOWANCE = /\b(?:counts?|counted|accept(?:s|ed)?|correct|right|marked|graded|allowed|fine)\b/iu;
const valueOf = (s) => Number(/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.'));

/** The tolerances a prompt states, as numbers (exported for the gate). */
export function statedTolerances(prompt, unit = '') {
    const out = [];
    for (const sentence of String(prompt ?? '').split(/(?<=[.?!])\s+/u)) {
        if (!ALLOWANCE.test(sentence)) continue;
        for (const re of STATED(unit)) for (const m of sentence.matchAll(re)) out.push(valueOf(m[1]));
    }
    return [...new Set(out.filter(Number.isFinite))];
}

/**
 * The first answer whose measure is better than the worst one strictly
 * nearer the key, as `{ distance, than }`, or null (exported for the gate).
 * Distances that differ only by rounding are one distance, and answers at
 * one distance are not ordered. The rounding grows with the answers
 * themselves: `scale` is the largest magnitude on the range (2^20 + 0.001
 * and 2^20 - 0.001 are 0.001 from 2^20 give or take 1e-10).
 */
export function firstBetterFurther(rows, name, lower, scale = 0) {
    const byDistance = rows.filter((m) => m.distance !== null && m.result && typeof m.result === 'object').sort((x, y) => x.distance - y.distance);
    const worse = (a, b) => (lower ? a > b : a < b);
    const rounding = 8 * Number.EPSILON * Math.abs(scale);
    let worst = null; // { value, distance } over strictly smaller distances
    let pending = null;
    let runFrom = null;
    for (const row of byDistance) {
        const { distance } = row;
        if (runFrom === null || distance - runFrom > 1e-9 * Math.max(distance, runFrom) + rounding) {
            if (pending && (!worst || worse(pending.value, worst.value))) worst = pending;
            pending = null;
            runFrom = distance;
        }
        const value = Object.hasOwn(row.result, name) ? row.result[name] : undefined;
        if (typeof value !== 'number') continue;
        // Scores differ when they differ by more than rounding at their own size.
        const eps = worst ? 1e-9 * Math.max(Math.abs(value), Math.abs(worst.value)) : 0;
        if (worst && (lower ? value < worst.value - eps : value > worst.value + eps)) return { distance, than: worst.distance };
        if (!pending || worse(value, pending.value)) pending = { value, distance };
    }
    return null;
}

/**
 * How far a claim's measured value may be from what it should show
 * (exported for the gate). A share or a position is measured to about
 * CHECK.claimFloorShare of the range; within that, half the tolerance. A
 * claim tied to the key must show an answer the app's grader accepts, so
 * where the measuring floor is wider than the grader's window the claim
 * cannot be checked (`finer`).
 */
export function claimAllowance(manifest, claim) {
    if (claim.type === 'count') return { allowed: 0, finer: false };
    if (manifest.input.kind !== 'numeric') return { allowed: CHECK.fractionTolerance, finer: false };
    const { min, max, tolerance } = manifest.input;
    const allowed = Math.max(CHECK.claimShareOfTolerance * tolerance, CHECK.claimFloorShare * (max - min));
    if (claim.value !== undefined) return { allowed, finer: false };
    const reach = numericWindow(tolerance);
    return allowed <= reach ? { allowed, finer: false } : { allowed: reach, finer: true };
}

/**
 * Whether a claim measured `off` from what it should show misses its
 * allowance (exported for the gate): by more than a rounding error of the
 * allowance itself, so a range of tiny numbers is held as tightly as any.
 */
export function claimMisses(off, allowed) {
    return off > allowed * (1 + 1e-9);
}

// ---- check 3: blind guessers --------------------------------------------------------------------

/** The blind guessers' hits on a pool of items (exported for the gate). */
export function guessersFor(manifest, items) {
    const kind = manifest.input.kind;
    const n = items.length;
    const out = [];
    const add = (name, hits, total = n) => out.push({ name, hits, n: total });
    if (kind === 'numeric') {
        const { min, max, tolerance: tol } = manifest.input;
        const span = max - min;
        const keys = items.map((it) => it.key);
        // A guess hits what the app's grader marks right: the tolerance plus
        // its own slack, which on a range of tiny numbers can be most of the
        // range (and then check 3 says so).
        const reach = numericWindow(tol);
        const within = (answer, key) => Math.abs(answer - key) <= reach;
        const hitsOf = (answer) => keys.filter((k) => within(answer, k)).length;
        add('uniform', keys.reduce((s, k) => s + (Math.min(max, k + reach) - Math.max(min, k - reach)) / span, 0));
        // The best single answer: the window of width twice the reach that
        // holds the most keys.
        const sorted = [...keys].sort((x, y) => x - y);
        let best = 0;
        for (let i = 0, j = 0; i < sorted.length; i++) {
            while (sorted[i] - sorted[j] > 2 * reach) j++;
            best = Math.max(best, i - j + 1);
        }
        add('best constant', best);
        add('median', hitsOf(sorted[Math.floor(sorted.length / 2)]));
        add('middle of the range', hitsOf(min + span / 2));
        // The round numbers on the range: whole multiples of a power of ten,
        // each made from its index (adding the step would drift, and stall
        // where the step is below the float spacing).
        const step = 10 ** Math.floor(Math.log10(span / 5));
        const rounds = [];
        const first = Math.ceil(min / step - 1e-9);
        for (let k = 0; k < 1000; k++) {
            const v = (first + k) * step;
            if (v > max + step * 1e-9 || (k && v === rounds.at(-1))) break;
            rounds.push(v);
        }
        if (rounds.length) add('round numbers', keys.reduce((s, k) => s + rounds.filter((r) => within(r, k)).length / rounds.length, 0));
        add('repeat the last answer', keys.slice(1).filter((k, i) => within(keys[i], k)).length, n - 1);
        return out;
    }
    // Keys the grader reads as one answer are one key: a typed answer loses
    // its punctuation and case, a chosen one is compared as written.
    // The guesser answers with a key as written: a normalised form is not
    // always an answer the grader accepts.
    const keyText = kind === 'fill_in' ? (k) => normalizeTyped(k) : (k) => String(k).trim().toLowerCase();
    const counts = new Map();
    for (const it of items) {
        const bucket = counts.get(keyText(it.key)) ?? { n: 0, written: String(it.key) };
        bucket.n++;
        counts.set(keyText(it.key), bucket);
    }
    const commonest = [...counts.values()].sort((x, y) => y.n - x.n)[0].written;
    if (kind === 'multiple_choice') {
        const right = (it, answer) => (graded(manifest, it, answer) ? 1 : 0);
        // A guesser whose answer is not on offer picks an option at random.
        const pick = (it, answer) => (it.options.some((o) => sameOption(o, answer)) ? right(it, it.options.find((o) => sameOption(o, answer))) : 1 / it.options.length);
        const byLength = (it, sign) => it.options.reduce((bestO, o) => (sign * ([...o].length - [...bestO].length) > 0 ? o : bestO), it.options[0]);
        add('uniform', items.reduce((s, it) => s + 1 / it.options.length, 0));
        add('most common key', items.reduce((s, it) => s + pick(it, commonest), 0));
        add('first option', items.reduce((s, it) => s + right(it, it.options[0]), 0));
        add('last option', items.reduce((s, it) => s + right(it, it.options.at(-1)), 0));
        add('middle option', items.reduce((s, it) => s + right(it, it.options[Math.floor((it.options.length - 1) / 2)]), 0));
        add('longest option', items.reduce((s, it) => s + right(it, byLength(it, 1)), 0));
        add('shortest option', items.reduce((s, it) => s + right(it, byLength(it, -1)), 0));
        add('repeat the last answer', items.slice(1).reduce((s, it, i) => s + pick(it, String(items[i].key)), 0), n - 1);
        return out;
    }
    const right = (it, answer) => (graded(manifest, it, answer) ? 1 : 0);
    if (kind === 'true_false') add('uniform', n / 2);
    add('most common key', items.reduce((s, it) => s + right(it, commonest), 0));
    add('repeat the last answer', items.slice(1).reduce((s, it, i) => s + right(it, String(items[i].key)), 0), n - 1);
    return out;
}

// ---- the checks ------------------------------------------------------------------------------------

function checkContract(manifestFindings, facts) {
    const list = [...manifestFindings];
    if (facts?.failed) list.push(finding('limit', `The instrument's run was stopped: ${facts.failed} A call that outlasts its own deadline (a loop of slow built-in calls, say) stops the whole run.`));
    for (const s of facts?.sample || []) list.push(...s.findings);
    return { findings: collect(list), stats: { samples: facts?.sample?.length ?? 0, ms: facts?.ms?.sample ?? 0 } };
}

function checkBehaviour(manifest, kind, facts) {
    const list = [];
    const entries = facts.behaviour;
    const ok = entries.filter((e) => !e.findings.length);
    for (const e of entries) list.push(...e.findings);
    for (const e of facts.pool || []) list.push(...e.findings);
    if (facts.stopped === 'limit') list.push(finding('limit', `The run stopped after ${CHECK.limitErrorsStop} calls hit a limit.`));
    const stats = { seeds: entries.length, valid: ok.length, ms: facts.ms.behaviour ?? 0 };

    const distinct = new Set(ok.map((e) => e.digest)).size;
    stats.distinct = distinct;
    if (ok.length && distinct < Math.min(CHECK.minDistinct, ok.length)) {
        list.push(finding('constant', `${kind === 'item' ? 'make' : 'brief'} returned only ${distinct} different ${kind === 'item' ? 'items' : 'briefs'} over ${ok.length} seeds; an instrument varies what it makes with the seed and the knobs (at least ${CHECK.minDistinct} different).`));
    }
    const changed = facts.determinism.filter((d) => !d.same);
    stats.determinismSeeds = facts.determinism.length;
    if (changed.length) {
        list.push(finding('determinism', `The same seed and knobs made a different ${kind === 'item' ? 'item' : 'brief'} on a second run (${changed.length} of ${facts.determinism.length} seeds); an instrument draws everything from its rng.`, changed[0]));
    }
    if (kind === 'session') return { findings: collect(list), stats };

    // The key graded right, and exactly one right option.
    const gradeList = [];
    for (const e of ok) {
        if (!graded(manifest, e.item, e.item.key)) {
            gradeList.push(finding('grade', `The app's grader does not mark the key ${JSON.stringify(e.item.key)} right for this ${manifest.input.kind} item.`, e));
        }
        if (e.item.options) {
            const right = e.item.options.filter((o) => graded(manifest, e.item, o)).length;
            if (right !== 1) gradeList.push(finding('options', `${right} options are graded right; an item has exactly one right option.`, e));
        }
    }
    list.push(...collect(gradeList, ok.length));

    // Claims: measured on the picture, held to the key (or to their stated value).
    const numeric = manifest.input.kind === 'numeric';
    // One finding per claim, however many seeds it failed on: the first seed's
    // numbers and the count.
    const perClaim = new Map();
    const fail = (what, f) => {
        const seen = perClaim.get(what);
        if (seen) seen.count++;
        else perClaim.set(what, { ...f, count: 1 });
    };
    let measured = 0;
    let worst = 0;
    for (const e of ok) {
        for (const c of e.claims || []) {
            const what = c.claim.type === 'share' ? `the share of "${c.claim.part}" in "${c.claim.whole}"`
                : c.claim.type === 'position' ? `the position of "${c.claim.mark}" along "${c.claim.scale}"` : `the count of "${c.claim.name}"`;
            if (c.error) { fail(`${what}|${c.error}`, finding('claim', `The claim on ${what} cannot be measured: ${c.error}`, e)); continue; }
            const { allowed, finer } = claimAllowance(manifest, c.claim);
            if (finer) {
                const { min, max, tolerance } = manifest.input;
                fail(`${what}|finer`, finding('claim', `The claim on ${what} cannot be checked: the tolerance ${tolerance} is finer than a picture can be measured to (${round(CHECK.claimFloorShare * (max - min), 6)}, ${CHECK.claimFloorShare * 100}% of the range), so neither the harness nor a learner can read an answer the grader accepts off it. Widen the tolerance, or state the claim's value.`, e));
                continue;
            }
            measured++;
            const stated = c.claim.value !== undefined;
            const expected = stated ? c.claim.value : e.item.key;
            const off = Math.abs((c.claim.type === 'count' ? Math.round(c.value) : c.value) - expected);
            worst = Math.max(worst, off);
            if (claimMisses(off, allowed)) {
                fail(what, finding('claim', `The picture does not show what its claim says: ${what} measures ${round(c.value, 2)}, but ${stated ? 'the claim states' : 'the key is'} ${expected} (allowed: ${c.claim.type === 'count' ? 'exactly' : `±${round(allowed, 3)}`}).`, e));
            }
        }
    }
    stats.claimsMeasured = measured;
    stats.worstClaimError = round(worst, 3);
    for (const { count, ...f } of perClaim.values()) list.push({ ...f, message: `${f.message} Seen on ${count} of ${ok.length} seeds.` });

    // Marks on a scale (ticks, gridlines) that no claim names: nothing holds
    // them to the scale, so each must be named and claimed with its value.
    const unclaimed = new Map();
    for (const e of ok) {
        for (const s of e.scaleMarks || []) {
            if (!s.count) continue;
            const seen = unclaimed.get(s.scale);
            if (seen) { seen.seeds++; seen.most = Math.max(seen.most, s.count); } else unclaimed.set(s.scale, { seeds: 1, most: s.count, first: e });
        }
    }
    for (const [scale, u] of unclaimed) {
        list.push(finding('scale-marks', `Up to ${u.most} shape${u.most > 1 ? 's' : ''} drawn on the scale "${scale}" carry no claim (on ${u.seeds} of ${ok.length} seeds). A learner reads the answer against ticks and marks, and nothing measures one no claim names: give each its own data-name and a position claim with the value it marks, { "type": "position", "mark": "tick-25", "scale": "${scale}", "value": 25 }.`, u.first));
    }

    // Leaks: the answer readable from the prompt, the alt or the picture's text.
    const keyed = ok.filter((e) => e.item.key !== undefined);
    stats.leaks = {};
    if (keyed.length >= 2) {
        for (const [name, field] of [['prompt', (it) => it.prompt], ['alt', (it) => it.alt], ['picture text', (it) => it.texts.join(' ')]]) {
            const r = leakTest(keyed, manifest, field);
            stats.leaks[name] = { a: r.a, b: r.b, p: round(r.p, 6) };
            if (r.leak) {
                list.push(finding('leak', `The ${name} gives the answer away: it shows the key on ${r.a} seeds where it does not show another item's key, and the reverse on ${r.b} (p = ${r.p.toExponential(1)}). The answer must come from the skill, not from reading it off the ${name}.`));
            }
        }
    }

    // Hints, and the tolerance the prompt promises: numeric items only. Hints
    // are read in what the picture prints and its alt, never the prompt: a
    // prompt's numbers are often the givens a learner works from ("12 apples,
    // give 1 away"), which may well sit near the answer.
    if (numeric && keyed.length >= 2) {
        stats.hints = {};
        for (const [name, field] of [['alt', (it) => it.alt], ['picture text', (it) => it.texts.join(' ')]]) {
            const r = hintsIn(keyed, manifest, field);
            stats.hints[name] = r.seeds;
            if (r.seeds >= CHECK.hintMin) {
                list.push(finding('hint', `The ${name} prints a number the grader accepts as the answer on ${r.seeds} of ${keyed.length} seeds (${r.first.number} where the key is ${r.first.entry.item.key}). A number that changes from item to item, such as a distractor or an earlier reading, must stay further from the key than the tolerance (${manifest.input.tolerance}), or a learner who copies it is marked right.`, r.first.entry));
            }
        }
        const tol = Number(manifest.input.tolerance);
        const promised = new Map();
        for (const e of keyed) {
            for (const n of statedTolerances(e.item.prompt, manifest.input.unit)) {
                if (Math.abs(n - tol) > 1e-9 * Math.max(1, tol) && !promised.has(n)) promised.set(n, e);
            }
        }
        for (const [n, e] of promised) {
            list.push(finding('tolerance', `The prompt tells the learner that an answer within ${n} counts, but the grader accepts answers up to ${tol} from the key (the manifest's tolerance). Say the tolerance the grader uses, or leave it out.`, e));
        }
    }

    // Measures: finite, declared, and never better further from the key.
    const declared = manifest.measures || [];
    if (facts.measureError) list.push(facts.measureError);
    if (declared.length && !facts.hasMeasure) list.push(finding('measure', 'The manifest declares measures but the module exports no measure(response, key, facets).'));
    const measureList = [];
    let measureSeeds = 0;
    for (const e of ok) {
        if (!e.measures) continue;
        measureSeeds++;
        for (const m of e.measures) {
            const r = m.result;
            if (r === null || typeof r !== 'object' || Array.isArray(r)) { measureList.push(finding('measure', 'measure returns an object of measure name to number.', e)); continue; }
            for (const [name, value] of Object.entries(r)) {
                if (!declared.some((d) => d.name === name)) measureList.push(finding('measure', `measure returns "${name}", which the manifest does not declare.`, e));
                else if (typeof value !== 'number' || !Number.isFinite(value)) measureList.push(finding('measure', `measure returns ${JSON.stringify(value)} for "${name}"; a measure is a number.`, e));
            }
            for (const d of declared) if (!Object.hasOwn(r, d.name)) measureList.push(finding('measure', `measure leaves out the declared measure "${d.name}".`, e));
        }
        if (numeric) {
            for (const d of declared) {
                const better = firstBetterFurther(e.measures, d.name, d.direction === 'lower', Math.max(Math.abs(manifest.input.min), Math.abs(manifest.input.max)));
                if (better) measureList.push(finding('measure', `The measure "${d.name}" is better for an answer ${round(better.distance, 3)} from the key than for one ${round(better.than, 3)} from it; a measure gets worse as an answer gets further from the key.`, e));
            }
        }
    }
    stats.measureSeeds = measureSeeds;
    list.push(...collect(measureList, measureSeeds));
    return { findings: collect(list), stats };
}

function checkProof(manifest, facts) {
    const items = facts.pool.filter((e) => !e.findings.length);
    const { right, of } = manifest.proof;
    const guessers = guessersFor(manifest, items).map((g) => {
        const rate = g.n ? g.hits / g.n : 1;
        const upper = clopperPearsonUpper(Math.min(g.n, Math.ceil(g.hits - 1e-9)), g.n);
        return { name: g.name, rate: round(rate, 6), upper: round(upper, 6), passes: binomialTail(of, right, upper) };
    });
    const half = binomialTail(of, right, CHECK.halfKnower.p);
    const strong = binomialTail(of, right, CHECK.strongKnower.p);
    const list = [];
    const rule = `${right} right of ${of}`;
    for (const g of guessers) {
        if (g.passes >= CHECK.guesserPass) {
            list.push(finding('proof', `The proof rule (${rule}) is passed by a blind guesser: "${g.name}" is right on ${(g.rate * 100).toFixed(1)}% of ${items.length} items (up to ${(g.upper * 100).toFixed(1)}%), so it passes ${(g.passes * 100).toFixed(2)}% of the time; a guesser must stay under ${CHECK.guesserPass * 100}%.`));
        }
    }
    if (half >= CHECK.halfKnower.pass) {
        list.push(finding('proof', `The proof rule (${rule}) is passed ${(half * 100).toFixed(1)}% of the time by a learner right half the time; it must stay under ${CHECK.halfKnower.pass * 100}%. Ask for more answers, or more of them right.`));
    }
    if (strong < CHECK.strongKnower.pass) {
        list.push(finding('proof', `The proof rule (${rule}) is passed only ${(strong * 100).toFixed(1)}% of the time by a learner right nine times in ten; it must pass them at least ${CHECK.strongKnower.pass * 100}% of the time.`));
    }
    const [lo, hi] = CHECK.guessClamp;
    const best = guessers.length ? Math.max(...guessers.map((g) => g.rate)) : lo;
    const guess = Math.min(hi, Math.max(lo, best));
    return {
        findings: list,
        guess,
        stats: {
            pool: items.length, rule: { right, of },
            guessers: guessers.map((g) => ({ ...g, passes: round(g.passes, 8) })),
            halfKnower: round(half, 6), strongKnower: round(strong, 6), ms: facts.ms.pool ?? 0,
        },
    };
}

function overlapShare(a, b) {
    const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
    const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
    if (w <= 0 || h <= 0) return 0;
    const area = (r) => Math.max(1e-9, (r[2] - r[0]) * (r[3] - r[1]));
    return (w * h) / Math.min(area(a), area(b));
}

function checkPictures(facts) {
    const list = [];
    const pics = facts.render.filter((r) => !r.findings.length);
    for (const r of facts.render) list.push(...r.findings);
    let worstMark = Infinity;
    let worstText = Infinity;
    let smallest = Infinity;
    for (const r of pics) {
        if (r.clippedShare > CHECK.clippedShare) {
            list.push(finding('clipped', `Part of the picture falls outside its viewBox (${(r.clippedShare * 100).toFixed(1)}% of its area) and is cut off; keep everything inside the frame.`, r));
        }
        if (r.beyondCanvas) {
            list.push(finding('clipped', `${r.beyondCanvas} shape${r.beyondCanvas > 1 ? 's are' : ' is'} drawn far outside the picture's viewBox and cut off; keep everything inside the frame.`, r));
        }
        for (const [theme, t] of Object.entries(r.themes)) {
            if (t.paintedShare < CHECK.blankShare) list.push(finding('blank', `In the ${theme} theme the picture is blank (${(t.paintedShare * 100).toFixed(2)}% of it painted).`, r));
            for (const m of t.marks) {
                if (m.hidden) {
                    list.push(finding('contrast', `In the ${theme} theme "${m.name}" is hidden under what is drawn after it; draw a mark after anything that would cover it.`, r));
                    continue;
                }
                if (m.floor !== undefined) {
                    if (m.ratio < m.floor - 0.005) {
                        list.push(finding('contrast', `In the ${theme} theme "${m.name}", which a share is read against, has a contrast of ${m.ratio.toFixed(2)}:1 against the background; it must show at least as clearly as the theme's borders (${m.floor.toFixed(2)}:1).`, r));
                    }
                    continue;
                }
                worstMark = Math.min(worstMark, m.ratio);
                if (m.ratio < CHECK.markContrast) {
                    list.push(finding('contrast', `In the ${theme} theme "${m.name}" has a contrast of ${m.ratio.toFixed(2)}:1 against ${m.against === 'background' ? 'the background' : `"${m.against}"`}; a mark needs ${CHECK.markContrast}:1. Use palette names (accent, fg, series-1 to series-6), which follow the theme.`, r));
                }
            }
            t.textContrast.forEach((ratio, i) => {
                if (t.textHidden?.[i]) {
                    list.push(finding('text-contrast', `In the ${theme} theme the text ${JSON.stringify(r.texts[i].text)} is hidden under a shape drawn after it; draw text after the shapes it sits on.`, r));
                    return;
                }
                if (ratio === null) return;
                worstText = Math.min(worstText, ratio);
                if (ratio < CHECK.textContrast) {
                    list.push(finding('text-contrast', `In the ${theme} theme the text ${JSON.stringify(r.texts[i].text)} has a contrast of ${ratio.toFixed(2)}:1 with what lies under it; text needs ${CHECK.textContrast}:1.`, r));
                }
            });
        }
        let overlaps = 0;
        r.texts.forEach((tx, i) => {
            smallest = Math.min(smallest, tx.narrowPx);
            if (tx.outside) list.push(finding('clipped', `The text ${JSON.stringify(tx.text)} runs outside the picture's viewBox and is cut off.`, r));
            if (tx.narrowPx < CHECK.minTextPx) {
                list.push(finding('text-size', `The text ${JSON.stringify(tx.text)} is ${tx.narrowPx.toFixed(1)} px tall on the narrowest card (${CHECK.narrowCardPx} px wide); text is at least ${CHECK.minTextPx} px there.`, r));
            }
            if (tx.missing.length) list.push(finding('glyphs', `The font has no glyph for ${tx.missing.map((c) => JSON.stringify(c)).join(', ')} in ${JSON.stringify(tx.text)}; it draws Latin, Greek and Cyrillic letters, digits and common signs.`, r));
            // A few overlapping pairs per picture say enough; this runs in the
            // server, so it stops there.
            for (let j = i + 1; j < r.texts.length && overlaps < CHECK.overlapsPerPicture; j++) {
                const share = overlapShare(tx.box, r.texts[j].box);
                if (share > CHECK.overlapShare) {
                    overlaps++;
                    list.push(finding('overlap', `The texts ${JSON.stringify(tx.text)} and ${JSON.stringify(r.texts[j].text)} overlap (${(share * 100).toFixed(0)}% of the smaller).`, r));
                }
            }
        });
    }
    return {
        findings: collect(list, pics.length),
        stats: {
            pictures: pics.length,
            worstMarkContrast: Number.isFinite(worstMark) ? round(worstMark, 2) : null,
            worstTextContrast: Number.isFinite(worstText) ? round(worstText, 2) : null,
            smallestTextPx: Number.isFinite(smallest) ? round(smallest, 1) : null,
            ms: facts.ms.render ?? 0,
        },
    };
}

/**
 * Run checks 1-4 on an instrument ({ kind, code, manifest }). `baseSeed`
 * fixes every seed the run draws (the same base seed, the same report);
 * without it each run draws fresh ones. `gather` runs the instrument: in this
 * process by default (tests), in the instrument child for the server
 * (runner.js checkInstrument).
 */
export async function runChecks(instrument, { baseSeed, gather = gatherHere } = {}) {
    const started = Date.now();
    const { kind, code, manifest } = instrument;
    const seed = baseSeed ?? randomBytes(8).toString('hex');
    // A manifest nested deeper than the contract allows is refused by check 1
    // below; hashing it would recurse that deep first.
    // Code or a kind that is not a string is refused there too, however deep.
    const hashable = typeof kind === 'string' && typeof code === 'string' && nestingOf(manifest, LIMITS.manifestDepth) <= LIMITS.manifestDepth;
    const version = hashable ? instrumentVersion({ kind, manifest, code }) : null;
    const checks = [];
    const report = (facts, guess = null) => {
        for (let id = checks.length + 1; id <= 4; id++) checks.push({ id, name: NAMES[id], passed: null, skipped: true, reason: 'Not run: an earlier check failed.', findings: [], stats: {} });
        const passed = checks.every((c) => c.passed === true || (c.skipped && c.reason !== 'Not run: an earlier check failed.'));
        return {
            contract: CONTRACT, version, kind, baseSeed: seed, passed, guess: passed ? guess : null,
            ms: Math.max(1, Date.now() - started), rssMb: facts?.rssMb ?? Math.round((process.memoryUsage.rss() / 1024 / 1024) * 10) / 10,
            checks,
        };
    };
    const push = (id, result, extra = {}) => {
        const passed = !result.findings.length;
        checks.push({ id, name: NAMES[id], passed, findings: result.findings, stats: result.stats, ...extra });
        return passed;
    };

    const manifestFindings = [...validateManifest(manifest, kind), ...validateCode(code)];
    if (manifestFindings.length) {
        push(1, checkContract(manifestFindings, null));
        return report(null);
    }
    const plan = buildPlan(manifest, kind, seed);
    let facts;
    try {
        facts = await gather({ kind, code, manifest, plan });
    } catch (err) {
        // A child the server turned away (isolatedProcess.js `busy`) or one
        // that could not start (`notStarted`) never ran the instrument: no
        // report, the caller says the checks could not run.
        if (err?.busy || err?.notStarted) throw err;
        facts = { failed: String(err?.message || err), sample: [], ms: {} };
    }
    if (!push(1, checkContract([], facts))) return report(facts);
    if (!push(2, checkBehaviour(manifest, kind, facts))) return report(facts);
    if (kind === 'session') {
        checks.push({ id: 3, name: NAMES[3], passed: null, skipped: true, reason: 'A session is graded by its rubric, which is calibrated with a grader model, not by a proof rule over blind guesses.', findings: [], stats: {} });
        checks.push({ id: 4, name: NAMES[4], passed: null, skipped: true, reason: 'A session brief has no pictures.', findings: [], stats: {} });
        return report(facts);
    }
    const proof = checkProof(manifest, facts);
    if (!push(3, proof)) return report(facts);
    if (!facts.render.length) {
        checks.push({ id: 4, name: NAMES[4], passed: null, skipped: true, reason: 'No item has a picture.', findings: [], stats: { pictures: 0 } });
        return report(facts, proof.guess);
    }
    push(4, checkPictures(facts));
    return report(facts, proof.guess);
}
