// server/instruments/contract.js — what an instrument is: the manifest it
// declares, the item or brief each call must return, and the numbers every
// check works to.
//
// An instrument is a small JavaScript module plus a manifest. An item
// instrument exports `make(knobs, rng)`, which returns one practice item (a
// prompt, maybe a picture, an input, a key), and may export
// `measure(response, key, facets)`, which adds measures to an answer and never
// sets its verdict. A session instrument exports `brief(knobs, rng)`, which
// returns a task; its manifest carries the rubric the task is graded by. The
// harness draws the knobs from the ranges and weights the manifest declares
// and seeds the rng, so an item is (version, seed, knobs).
//
// Everything here is plain values: no database, no engine, so the instrument
// child process (checkProcess.js) and the server share it. Every refusal is a
// sentence the builder can act on, with a short code the checks report by.

import { createHash } from 'node:crypto';
import { sameOption } from '../questionOptions.js';
import { seededRng, seedWords } from './rng.js';

/** The contract version a manifest declares; a later one may add fields. */
export const CONTRACT = 1;

export const KINDS = Object.freeze(['item', 'session']);

/** The answer formats an item may use: the ones the app grades without a model. */
export const INPUT_KINDS = Object.freeze(['numeric', 'multiple_choice', 'true_false', 'fill_in']);

/** The function each kind must export. */
export const EXPORTS = Object.freeze({ item: 'make', session: 'brief' });

/** Claim types: what the harness can measure on a picture. */
export const CLAIM_TYPES = Object.freeze(['share', 'position', 'count']);

export const LIMITS = Object.freeze({
    manifestBytes: 256 * 1024,
    // Objects and lists inside one another; a real manifest is about five deep.
    manifestDepth: 32,
    codeBytes: 256 * 1024,
    skillChars: 200,
    knobs: 6,
    knobValues: 12,
    knobValueChars: 60,
    intKnobAbs: 1_000_000,
    corners: 64,
    // A numeric tolerance wider than this share of the range makes a correct
    // answer too easy to hit by guessing near the middle.
    toleranceShare: 0.25,
    unitChars: 20,
    proofOf: [3, 40],
    exposureMs: [300, 60_000],
    measures: 6,
    criteria: [1, 8],
    levels: [2, 6],
    levelChars: 200,
    criterionChars: 60,
    anchors: [12, 60],
    anchorChars: 4000,
    promptChars: 1000,
    altChars: 500,
    options: [2, 8],
    optionChars: 300,
    keyChars: 200,
    facets: 12,
    facetChars: 200,
    claims: 8,
    taskChars: 2000,
    briefLists: 10,
    materialChars: 2000,
    constraintChars: 300,
});

/** The numbers checks 1-4 work to (checks.js judges, facts.js gathers). */
export const CHECK = Object.freeze({
    sampleSeeds: 4,
    seeds: 200,
    determinismSeeds: 20,
    measureSeeds: 20,
    pool: 300,
    renderSeeds: 24,
    // Pictures are judged at one reference width, 640 px, with a quarter of
    // the picture's size around it to catch what falls outside; text size is
    // judged as it would show on the narrowest card. A learner's PNG may be
    // drawn at another width (64 to 2048 px, facts.js RENDER_LIMITS): the
    // judgement is of the drawing, scaled, not of every pixel width.
    widthPx: 640,
    margin: 0.25,
    claimWidthPx: 320,
    narrowCardPx: 320,
    minTextPx: 12,
    markContrast: 3,
    textContrast: 4.5,
    blankShare: 0.005,
    clippedShare: 0.001,
    overlapShare: 0.15,
    overlapsPerPicture: 3,
    // Elements one count claim may count (each is drawn and compared alone).
    countMax: 60,
    minDistinct: 10,
    // A claim must hold to within this share of the declared tolerance; a
    // claim on an item with no numeric tolerance (a fraction 0-1) within the
    // second number.
    claimShareOfTolerance: 0.5,
    fractionTolerance: 0.02,
    // What a share or position is measured to on the claim canvas, as a share
    // of the numeric range (about a pixel and a half at claimWidthPx).
    claimFloorShare: 0.005,
    // A scale mark (render.js scaleMarks): a shape no longer than this share
    // of the picture's longer side, within the scale's half stroke plus this
    // gap of the scale's line.
    scaleMarkSize: 0.1,
    scaleMarkGap: 0.03,
    guesserPass: 0.01,
    halfKnower: Object.freeze({ p: 0.5, pass: 0.05 }),
    strongKnower: Object.freeze({ p: 0.9, pass: 0.7 }),
    // The mastery model ignores a guess rate of exactly 0 or 1.
    guessClamp: Object.freeze([0.01, 0.99]),
    leakP: 0.001,
    leakMin: 5,
    leakShare: 0.05,
    // Hints: a number printed on at least this share of the seeds is a label
    // of the layout (a scale's end, a stated rule); one printed less often
    // varies with the item, and a varying number the grader would accept as
    // the answer is a hint when it does so on hintMin seeds or more.
    hintLabelShare: 0.1,
    hintMin: 2,
    // A run stops early after this many calls hit a limit: the check has
    // failed, and every further call could take the whole deadline.
    limitErrorsStop: 5,
    findingsPerCheck: 12,
});

const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const KNOB_NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const MEASURE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v, max) => typeof v === 'string' && v.trim().length > 0 && [...v].length <= max;
const isWhole = (v) => typeof v === 'number' && Number.isInteger(v);
const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const show = (v) => {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.length > 60 ? `${s.slice(0, 57)}...` : s;
};

/** A finding: what a check found wrong, as a code and a sentence. */
export const finding = (code, message, at = null) => (at ? { code, message, seed: at.seed, knobs: at.knobs } : { code, message });

function unknownKeys(obj, allowed, where, code, out) {
    for (const k of Object.keys(obj)) {
        if (!allowed.includes(k)) out.push(finding(code, `${where} has a field "${k}" the contract does not know; allowed: ${allowed.join(', ')}.`));
    }
}

// ---- the manifest -------------------------------------------------------------------

const MANIFEST_KEYS = {
    item: ['contract', 'kind', 'skill', 'knobs', 'input', 'measures', 'proof', 'exposure', 'confidence'],
    session: ['contract', 'kind', 'skill', 'knobs', 'rubric'],
};

function validateKnobs(knobs, out) {
    if (knobs === undefined) return;
    if (!isObject(knobs)) { out.push(finding('manifest', 'knobs must be an object of knob name to its range.')); return; }
    const names = Object.keys(knobs);
    if (names.length > LIMITS.knobs) out.push(finding('manifest', `An instrument has at most ${LIMITS.knobs} knobs; this one declares ${names.length}.`));
    for (const name of names) {
        const spec = knobs[name];
        const where = `The knob "${name}"`;
        if (!KNOB_NAME.test(name)) out.push(finding('manifest', `${where} needs a name of letters, digits and underscores, starting with a letter.`));
        if (!isObject(spec)) { out.push(finding('manifest', `${where} must be an object with a type ("choice" or "int").`)); continue; }
        if (spec.type === 'choice') {
            unknownKeys(spec, ['type', 'values', 'weights'], where, 'manifest', out);
            const ok = Array.isArray(spec.values) && spec.values.length >= 1 && spec.values.length <= LIMITS.knobValues;
            if (!ok) { out.push(finding('manifest', `${where} needs 1 to ${LIMITS.knobValues} values.`)); continue; }
            const bad = spec.values.findIndex((v) => !(isFiniteNumber(v) || typeof v === 'boolean' || isText(v, LIMITS.knobValueChars)));
            if (bad !== -1) out.push(finding('manifest', `${where} has the value ${show(spec.values[bad])}; a knob value is a number, true/false or a short text.`));
            if (new Set(spec.values.map((v) => JSON.stringify(v))).size !== spec.values.length) out.push(finding('manifest', `${where} lists a value twice.`));
            if (spec.weights !== undefined) {
                const w = spec.weights;
                if (!Array.isArray(w) || w.length !== spec.values.length || !w.every((x) => isFiniteNumber(x) && x > 0) || !isFiniteNumber(w.reduce((a, b) => a + b, 0))) {
                    out.push(finding('manifest', `${where} has weights that are not one positive number per value (with a finite sum).`));
                }
            }
        } else if (spec.type === 'int') {
            unknownKeys(spec, ['type', 'min', 'max'], where, 'manifest', out);
            const ok = isWhole(spec.min) && isWhole(spec.max) && spec.min <= spec.max
                && Math.abs(spec.min) <= LIMITS.intKnobAbs && Math.abs(spec.max) <= LIMITS.intKnobAbs;
            if (!ok) out.push(finding('manifest', `${where} needs whole numbers min <= max within ±${LIMITS.intKnobAbs}.`));
        } else {
            out.push(finding('manifest', `${where} has type ${show(spec.type)}; a knob is "choice" (a list of values) or "int" (min to max).`));
        }
    }
}

function validateInput(input, out) {
    if (!isObject(input)) { out.push(finding('manifest', `An item instrument declares its input: { "kind": one of ${INPUT_KINDS.join(', ')} }.`)); return; }
    if (!INPUT_KINDS.includes(input.kind)) {
        out.push(finding('manifest', `The input kind ${show(input.kind)} is not one the app grades without a model; use one of ${INPUT_KINDS.join(', ')}.`));
        return;
    }
    if (input.kind !== 'numeric') { unknownKeys(input, ['kind'], 'The input', 'manifest', out); return; }
    unknownKeys(input, ['kind', 'min', 'max', 'tolerance', 'unit'], 'The input', 'manifest', out);
    if (!isFiniteNumber(input.min) || !isFiniteNumber(input.max) || !(input.min < input.max) || !isFiniteNumber(input.max - input.min)) {
        out.push(finding('manifest', 'A numeric input declares the range of its keys as numbers min < max, with a finite width.'));
        return;
    }
    if (!isFiniteNumber(input.tolerance) || input.tolerance < 0) {
        out.push(finding('manifest', 'A numeric input declares its tolerance: how far off an answer may be and still be right, as a number 0 or more.'));
    } else if (input.tolerance > LIMITS.toleranceShare * (input.max - input.min)) {
        out.push(finding('manifest', `The tolerance ${input.tolerance} is more than a quarter of the range ${input.min}-${input.max}, so an answer near the middle is right too often; at most ${LIMITS.toleranceShare * (input.max - input.min)}.`));
    }
    if (input.unit !== undefined && !(typeof input.unit === 'string' && [...input.unit].length <= LIMITS.unitChars)) {
        out.push(finding('manifest', `The unit is a short text (at most ${LIMITS.unitChars} characters), or left out.`));
    }
}

function validateProof(proof, out) {
    if (!isObject(proof)) { out.push(finding('manifest', 'An item instrument proposes its proof rule: { "measure": "correct", "right": n, "of": m }.')); return; }
    unknownKeys(proof, ['measure', 'right', 'of'], 'The proof rule', 'manifest', out);
    if (proof.measure !== 'correct') out.push(finding('manifest', 'The proof rule counts right answers: its measure is "correct".'));
    const [lo, hi] = LIMITS.proofOf;
    if (!isWhole(proof.of) || proof.of < lo || proof.of > hi) out.push(finding('manifest', `The proof rule's "of" is a whole number of answers from ${lo} to ${hi}.`));
    else if (!isWhole(proof.right) || proof.right < 1 || proof.right > proof.of) out.push(finding('manifest', `The proof rule's "right" is a whole number from 1 to "of" (${proof.of}).`));
}

function validateMeasures(measures, out) {
    if (measures === undefined) return;
    if (!Array.isArray(measures) || measures.length > LIMITS.measures) {
        out.push(finding('manifest', `measures is a list of at most ${LIMITS.measures} { "name", "unit", "direction" }.`));
        return;
    }
    const seen = new Set();
    for (const m of measures) {
        if (!isObject(m) || typeof m.name !== 'string' || !MEASURE_NAME.test(m.name) || m.name === 'correct') {
            out.push(finding('manifest', `The measure ${show(m)} needs a name of letters, digits and underscores ("correct" is the harness's own).`));
            continue;
        }
        unknownKeys(m, ['name', 'unit', 'direction'], `The measure "${m.name}"`, 'manifest', out);
        if (seen.has(m.name)) out.push(finding('manifest', `The measure "${m.name}" is declared twice.`));
        seen.add(m.name);
        if (!['lower', 'higher'].includes(m.direction)) out.push(finding('manifest', `The measure "${m.name}" says which way is better: direction "lower" or "higher".`));
        if (m.unit !== undefined && !(typeof m.unit === 'string' && [...m.unit].length <= LIMITS.unitChars)) {
            out.push(finding('manifest', `The measure "${m.name}" has a unit that is not a short text.`));
        }
    }
}

function validateRubric(rubric, out) {
    if (!isObject(rubric)) { out.push(finding('rubric', 'A session instrument carries its rubric: { "criteria": [...], "anchors": [...] }.')); return; }
    unknownKeys(rubric, ['criteria', 'anchors'], 'The rubric', 'rubric', out);
    const [cLo, cHi] = LIMITS.criteria;
    const criteria = rubric.criteria;
    if (!Array.isArray(criteria) || criteria.length < cLo || criteria.length > cHi) {
        out.push(finding('rubric', `The rubric has ${cLo} to ${cHi} criteria, each { "name", "levels": [descriptor, ...] } from the lowest level up.`));
        return;
    }
    const [lLo, lHi] = LIMITS.levels;
    const names = new Set();
    let usable = true;
    for (const c of criteria) {
        if (!isObject(c) || !isText(c.name, LIMITS.criterionChars)) { out.push(finding('rubric', `A criterion needs a name of at most ${LIMITS.criterionChars} characters.`)); usable = false; continue; }
        // A level is kept under its criterion's name in plain objects.
        if (c.name === '__proto__') { out.push(finding('rubric', 'A criterion cannot be named "__proto__"; choose another name.')); usable = false; continue; }
        unknownKeys(c, ['name', 'levels'], `The criterion "${c.name}"`, 'rubric', out);
        if (names.has(c.name)) out.push(finding('rubric', `The criterion "${c.name}" is named twice.`));
        names.add(c.name);
        if (!Array.isArray(c.levels) || c.levels.length < lLo || c.levels.length > lHi || !c.levels.every((l) => isText(l, LIMITS.levelChars))) {
            out.push(finding('rubric', `The criterion "${c.name}" describes ${lLo} to ${lHi} levels, lowest first, each in at most ${LIMITS.levelChars} characters.`));
            usable = false;
        }
    }
    const [aLo, aHi] = LIMITS.anchors;
    const anchors = rubric.anchors;
    if (!Array.isArray(anchors) || anchors.length < aLo || anchors.length > aHi) {
        out.push(finding('rubric', `The rubric needs ${aLo} to ${aHi} anchor answers (whole answers with a stated level per criterion); it has ${Array.isArray(anchors) ? anchors.length : 'none'}. Half are shown to the grader as examples and half are held out to calibrate it.`));
        return;
    }
    if (!usable) return;
    const levelsOf = Object.fromEntries(criteria.map((c) => [c.name, c.levels.length]));
    const seenLevels = Object.fromEntries(criteria.map((c) => [c.name, new Set()]));
    // Half the anchors are shown to the grader and half score it: one answer
    // twice could be on both sides.
    const answers = new Map();
    anchors.forEach((a, i) => {
        const where = `Anchor ${i + 1}`;
        if (!isObject(a) || !isText(a.answer, LIMITS.anchorChars) || !isObject(a.levels)) {
            out.push(finding('rubric', `${where} is { "answer": the whole answer (at most ${LIMITS.anchorChars} characters), "levels": { criterion: level } }.`));
            return;
        }
        const same = a.answer.trim().replace(/\s+/g, ' ').toLowerCase();
        if (answers.has(same)) out.push(finding('rubric', `${where} repeats the answer of anchor ${answers.get(same) + 1}; each anchor is a different answer.`));
        else answers.set(same, i);
        unknownKeys(a, ['answer', 'levels'], where, 'rubric', out);
        for (const name of Object.keys(a.levels)) if (!Object.hasOwn(levelsOf, name)) out.push(finding('rubric', `${where} scores "${name}", which is not a criterion.`));
        for (const [name, n] of Object.entries(levelsOf)) {
            const lv = a.levels[name];
            if (!isWhole(lv) || lv < 0 || lv >= n) out.push(finding('rubric', `${where} needs a level for "${name}" from 0 to ${n - 1}.`));
            else seenLevels[name].add(lv);
        }
    });
    for (const [name, n] of Object.entries(levelsOf)) {
        const s = seenLevels[name];
        if (!s.has(0) || !s.has(n - 1)) {
            out.push(finding('rubric', `No anchor shows ${!s.has(0) ? 'the lowest' : 'the highest'} level of "${name}"; the anchors must reach both ends of every criterion, or the grader is never shown what they look like.`));
        }
    }
}

/**
 * Check a manifest against the contract. Returns findings (codes `manifest`
 * and `rubric`); none means it may run.
 */
export function validateManifest(manifest, kind) {
    const out = [];
    if (!KINDS.includes(kind)) return [finding('manifest', `The instrument kind ${show(kind)} is not one of ${KINDS.join(', ')}.`)];
    if (!isObject(manifest)) return [finding('manifest', 'The manifest is a JSON object.')];
    if (nestingOf(manifest, LIMITS.manifestDepth) > LIMITS.manifestDepth) return [finding('manifest', `The manifest nests objects and lists more than ${LIMITS.manifestDepth} deep.`)];
    if (Buffer.byteLength(JSON.stringify(manifest), 'utf8') > LIMITS.manifestBytes) return [finding('manifest', `The manifest is larger than ${LIMITS.manifestBytes / 1024} KB.`)];
    unknownKeys(manifest, MANIFEST_KEYS[kind], 'The manifest', 'manifest', out);
    if (manifest.contract !== CONTRACT) out.push(finding('manifest', `The manifest declares "contract": ${CONTRACT}, the version of these rules it was written to.`));
    if (manifest.kind !== kind) out.push(finding('manifest', `The manifest's kind ${show(manifest.kind)} is not the instrument's kind "${kind}".`));
    if (!isText(manifest.skill, LIMITS.skillChars)) out.push(finding('manifest', `The manifest names the skill it practises in at most ${LIMITS.skillChars} characters.`));
    validateKnobs(manifest.knobs, out);
    if (kind === 'item') {
        validateInput(manifest.input, out);
        validateProof(manifest.proof, out);
        validateMeasures(manifest.measures, out);
        if (manifest.exposure !== undefined) {
            const [lo, hi] = LIMITS.exposureMs;
            const e = manifest.exposure;
            if (!isObject(e) || !isWhole(e.ms) || e.ms < lo || e.ms > hi || Object.keys(e).length !== 1) {
                out.push(finding('manifest', `exposure is { "ms": n }: how long the picture stays up, from ${lo} to ${hi} ms; leave it out to keep the picture up.`));
            }
        }
        if (manifest.confidence !== undefined && typeof manifest.confidence !== 'boolean') out.push(finding('manifest', 'confidence is true or false: whether the item asks how sure the learner is.'));
    } else {
        validateRubric(manifest.rubric, out);
    }
    return out;
}

/** Check the code's size and shape before it is run at all. */
export function validateCode(code) {
    if (typeof code !== 'string' || !code.trim()) return [finding('export', 'The instrument has no code.')];
    if (Buffer.byteLength(code, 'utf8') > LIMITS.codeBytes) return [finding('export', `The instrument's code is larger than ${LIMITS.codeBytes / 1024} KB.`)];
    return [];
}

// ---- what a call returns -------------------------------------------------------------

const ITEM_KEYS = ['prompt', 'picture', 'alt', 'input', 'key', 'facets', 'claims'];

function validateClaims(claims, out, { picture, numericKey }) {
    if (claims === undefined) claims = [];
    if (!Array.isArray(claims) || claims.length > LIMITS.claims) {
        out.push(finding('claims', `claims is a list of at most ${LIMITS.claims} claims.`));
        return;
    }
    if (claims.length && !picture) out.push(finding('claims', 'The item states claims but has no picture for them to be measured on.'));
    for (const c of claims) {
        if (!isObject(c) || !CLAIM_TYPES.includes(c.type)) {
            out.push(finding('claims', `The claim ${show(c)} is not one the harness can measure; a claim is { "type": "share", "part", "whole" }, { "type": "position", "mark", "scale" } or { "type": "count", "name" }.`));
            continue;
        }
        const fields = c.type === 'share' ? ['part', 'whole'] : c.type === 'position' ? ['mark', 'scale'] : ['name'];
        unknownKeys(c, ['type', ...fields, 'value'], `A ${c.type} claim`, 'claims', out);
        for (const f of fields) {
            if (typeof c[f] !== 'string' || !NAME.test(c[f])) out.push(finding('claims', `A ${c.type} claim names its ${f} by an element's data-name; ${show(c[f])} is not a name.`));
        }
        if (c.value !== undefined) {
            const ok = c.type === 'count' ? isWhole(c.value) && c.value >= 0 : isFiniteNumber(c.value);
            if (!ok) out.push(finding('claims', `A ${c.type} claim's value is ${c.type === 'count' ? 'a whole number' : 'a number'}; ${show(c.value)} is not.`));
        } else if (!numericKey) {
            out.push(finding('claims', `A ${c.type} claim on an item whose key is not a number states its value (a share or position from 0 to 1, a count as a whole number).`));
        }
    }
    if (picture && numericKey && !claims.some((c) => isObject(c) && c.value === undefined)) {
        out.push(finding('claims', 'A picture with a numeric key states at least one claim without a value (a share, a position or a count), which the harness measures on the picture and holds to the key; without one, nothing ties the picture to the answer.'));
    }
}

/**
 * Check what `make` returned against the contract and the manifest. Returns
 * findings with the codes `item`, `options` and `claims` (the picture itself
 * is parsed by svg.js, code `svg`).
 */
export function validateItem(value, manifest) {
    const out = [];
    if (isObject(value) && value.__promise === true) {
        return [finding('item', 'make returned a promise: it must return the item itself (no async function, no await).')];
    }
    if (!isObject(value)) return [finding('item', `make must return an item object ({ prompt, input, key, ... }); it returned ${show(value)}.`)];
    unknownKeys(value, ITEM_KEYS, 'The item', 'item', out);
    if (!isText(value.prompt, LIMITS.promptChars)) out.push(finding('item', `The item's prompt is a text of at most ${LIMITS.promptChars} characters.`));
    const picture = value.picture !== undefined && value.picture !== null;
    if (picture && typeof value.picture !== 'string') out.push(finding('item', 'The item\'s picture is SVG text.'));
    if (picture && !isText(value.alt, LIMITS.altChars)) {
        out.push(finding('item', `An item with a picture has alt text describing the picture without giving the answer (at most ${LIMITS.altChars} characters).`));
    } else if (!picture && value.alt !== undefined && !isText(value.alt, LIMITS.altChars)) {
        out.push(finding('item', `The item's alt is a text of at most ${LIMITS.altChars} characters.`));
    }
    const kind = manifest?.input?.kind;
    const input = value.input;
    if (!isObject(input) || input.kind !== kind) {
        out.push(finding('item', `The item's input is { "kind": "${kind}"${kind === 'multiple_choice' ? ', "options": [...]' : ''} }, as the manifest declares.`));
    } else {
        unknownKeys(input, kind === 'multiple_choice' ? ['kind', 'options'] : ['kind'], 'The item\'s input', 'item', out);
    }
    const key = value.key;
    if (kind === 'numeric') {
        const { min, max } = manifest.input;
        if (!isFiniteNumber(key)) out.push(finding('item', `The key of a numeric item is a number; it was ${show(key)}.`));
        else if (key < min || key > max) out.push(finding('item', `The key ${key} is outside the declared range ${min}-${max}.`));
    } else if (kind === 'true_false') {
        if (typeof key !== 'boolean') out.push(finding('item', `The key of a true/false item is true or false; it was ${show(key)}.`));
    } else if (kind === 'fill_in') {
        if (!isText(key, LIMITS.keyChars)) out.push(finding('item', `The key of a typed answer is a text of at most ${LIMITS.keyChars} characters; it was ${show(key)}.`));
    } else if (kind === 'multiple_choice' && isObject(input)) {
        const opts = input.options;
        const [lo, hi] = LIMITS.options;
        if (!Array.isArray(opts) || opts.length < lo || opts.length > hi || !opts.every((o) => isText(o, LIMITS.optionChars))) {
            out.push(finding('options', `A multiple-choice item has ${lo} to ${hi} options, each a text of at most ${LIMITS.optionChars} characters.`));
        } else {
            for (let i = 0; i < opts.length; i++) {
                for (let j = i + 1; j < opts.length; j++) {
                    if (sameOption(opts[i], opts[j])) out.push(finding('options', `The options ${show(opts[i])} and ${show(opts[j])} are the same answer, so the item cannot have exactly one right option.`));
                }
            }
            // The app grades a choice by its text as written (case and outer
            // spaces aside), so the key is written as exactly one option.
            const asWritten = (s) => s.trim().toLowerCase();
            if (typeof key !== 'string' || opts.filter((o) => asWritten(o) === asWritten(key)).length !== 1) {
                out.push(finding('options', `The key ${show(key)} is not written as one of the options; the app compares an answer with the key as written, ignoring only case and outer spaces.`));
            }
        }
    }
    if (value.facets !== undefined) {
        const f = value.facets;
        const ok = isObject(f) && Object.keys(f).length <= LIMITS.facets
            && Object.values(f).every((v) => isFiniteNumber(v) || typeof v === 'boolean' || (typeof v === 'string' && [...v].length <= LIMITS.facetChars));
        if (!ok) out.push(finding('item', `facets is an object of at most ${LIMITS.facets} short values (numbers, true/false, short texts) that describe the item.`));
    }
    validateClaims(value.claims, out, { picture, numericKey: kind === 'numeric' });
    return out;
}

/** Check what `brief` returned. Findings with the code `brief`. */
export function validateBrief(value) {
    if (isObject(value) && value.__promise === true) {
        return [finding('brief', 'brief returned a promise: it must return the brief itself (no async function, no await).')];
    }
    if (!isObject(value)) return [finding('brief', `brief must return { task, materials?, constraints? }; it returned ${show(value)}.`)];
    const out = [];
    unknownKeys(value, ['task', 'materials', 'constraints'], 'The brief', 'brief', out);
    if (!isText(value.task, LIMITS.taskChars)) out.push(finding('brief', `The brief's task is a text of at most ${LIMITS.taskChars} characters.`));
    for (const [field, max] of [['materials', LIMITS.materialChars], ['constraints', LIMITS.constraintChars]]) {
        const list = value[field];
        if (list === undefined) continue;
        if (!Array.isArray(list) || list.length > LIMITS.briefLists || !list.every((s) => isText(s, max))) {
            out.push(finding('brief', `The brief's ${field} is a list of at most ${LIMITS.briefLists} texts of at most ${max} characters each.`));
        }
    }
    return out;
}

// ---- seeds and knobs -----------------------------------------------------------------

/**
 * JSON with object keys sorted at every level: the same value, the same text.
 * Like JSON.stringify, a field that is undefined is left out.
 */
export function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (isObject(value)) {
        const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
        return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
    }
    return JSON.stringify(value) ?? 'null';
}

/**
 * How deep objects and lists sit inside one another in `value` (a plain
 * value is 0), counted without recursion; stops counting past `stopAt`.
 */
export function nestingOf(value, stopAt = Infinity) {
    let deepest = 0;
    const stack = [[value, 1]];
    while (stack.length) {
        const [v, depth] = stack.pop();
        if (v === null || typeof v !== 'object') continue;
        if (depth > deepest) {
            deepest = depth;
            if (deepest > stopAt) return deepest;
        }
        for (const k of Object.keys(v)) stack.push([v[k], depth + 1]);
    }
    return deepest;
}

/** Knobs with their names in one order, whatever order they came in. */
export function canonicalKnobs(knobs) {
    return isObject(knobs) ? Object.fromEntries(Object.keys(knobs).sort().map((k) => [k, knobs[k]])) : knobs;
}

/**
 * An instrument's version: the hash of what it is (contract, kind, manifest,
 * code). Blind to the manifest's key order; any change to the code is a new
 * version.
 */
export function instrumentVersion({ kind, manifest, code }) {
    return createHash('sha256').update(canonicalJson({ contract: CONTRACT, kind, manifest, code })).digest('hex');
}

/** The four words the instrument's own rng starts from, for one item. */
export function itemSeedWords(seed, knobs) {
    return seedWords(`item:${seed}:${canonicalJson(knobs)}`);
}

/**
 * The options in the order a learner is shown them: the harness's own seeded
 * shuffle, so the instrument's order (the key always first, say) never
 * reaches the screen.
 */
export function servedOptions(options, seed, knobs) {
    return seededRng(`serve:${seed}:${canonicalJson(knobs)}`).shuffle(options);
}

const knobEntries = (manifest) => Object.entries(canonicalKnobs(manifest.knobs || {}));

function knobChoices(spec) {
    if (spec.type === 'int') return spec.min === spec.max ? [spec.min] : [spec.min, spec.max];
    return spec.values;
}

/**
 * The knob corners: every combination of each knob's extremes (every value of
 * a choice knob, both ends of an int knob). Past LIMITS.corners combinations a
 * seeded spread of them. Knobs are taken by name, so the order they are
 * declared in (which the version ignores) changes nothing.
 */
export function knobCorners(manifest, label = 'corners') {
    const entries = knobEntries(manifest);
    const choices = entries.map(([, spec]) => knobChoices(spec));
    const total = choices.reduce((n, c) => n * c.length, 1);
    const at = (index) => {
        const corner = {};
        let rest = index;
        for (let k = entries.length - 1; k >= 0; k--) {
            const c = choices[k];
            corner[entries[k][0]] = c[rest % c.length];
            rest = Math.floor(rest / c.length);
        }
        return Object.fromEntries(entries.map(([name]) => [name, corner[name]]));
    };
    if (total <= LIMITS.corners) return Array.from({ length: total }, (_, i) => at(i));
    const rng = seededRng(label);
    const picked = new Set();
    while (picked.size < LIMITS.corners) picked.add(Math.floor(rng() * total));
    return [...picked].sort((a, b) => a - b).map(at);
}

/** One draw of the knobs as a learner gets them: each knob by its declared weights. */
export function drawKnobs(manifest, rng) {
    const out = {};
    for (const [name, spec] of knobEntries(manifest)) {
        out[name] = spec.type === 'int'
            ? rng.int(spec.min, spec.max)
            : rng.weighted(spec.values, spec.weights || spec.values.map(() => 1));
    }
    return out;
}

/**
 * Every (seed, knobs) a check run uses, drawn by the harness from `baseSeed`:
 * a sample over the knob corners for the contract check, the behaviour seeds
 * (half over the corners, half drawn as a learner gets them), the pool the
 * blind guessers are scored on, and the seeds whose pictures are rendered.
 */
export function buildPlan(manifest, kind, baseSeed) {
    const corners = knobCorners(manifest, `${baseSeed}:corners`);
    const rng = seededRng(`${baseSeed}:plan`);
    const seed = () => rng.int(0, 0x7fffffff);
    const drawn = () => drawKnobs(manifest, rng);
    const n = corners.length;
    const sample = Array.from({ length: CHECK.sampleSeeds }, (_, i) => ({ seed: seed(), knobs: corners[Math.floor((i * n) / CHECK.sampleSeeds) % n] }));
    const half = CHECK.seeds / 2;
    const behaviour = Array.from({ length: CHECK.seeds }, (_, i) => ({ seed: seed(), knobs: i < half ? corners[i % n] : drawn() }));
    const pool = kind === 'item' ? Array.from({ length: CHECK.pool }, () => ({ seed: seed(), knobs: drawn() })) : [];
    const render = kind === 'item' ? Array.from({ length: CHECK.renderSeeds }, (_, i) => ({ seed: seed(), knobs: i < n ? corners[i] : drawn() })) : [];
    return { sample, behaviour, pool, render };
}
