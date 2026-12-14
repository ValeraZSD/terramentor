// server/instruments/facts.js — runs an instrument and gathers what checks
// 1-4 judge, and renders the items a learner is shown.
//
// This is the half that touches model-written code and pictures, so it runs
// in the instrument child process (checkProcess.js), never in the server: the
// QuickJS sandbox, the SVG parser, the renderer. It returns plain facts (items,
// measured claims, pixel counts, contrasts); the server judges them with the
// app's own graders (checks.js), which this process never loads.
//
// One check run, in phases, each stopping the run once its check has surely
// failed (the server would not judge what comes after):
//   sample       a few seeds over the knob corners; any contract finding stops
//   behaviour    the behaviour seeds: make, validate, parse the picture,
//                measure its claims; measure() on the first seeds; then the
//                first seeds again, in reverse order, for determinism
//   pool         the seeds the blind guessers are scored on (keys and options)
//   render       the seeds whose pictures are drawn in both reference themes

import { createHash } from 'node:crypto';
import { loadSandbox } from './sandbox.js';
import { parseSvg } from './svg.js';
import { drawables, boundsOf, textBoundsOf, paints, textPaints, measureClaims, pictureFacts, renderPng, breathe, scaleMarks } from './render.js';
import { REFERENCE_PALETTES } from './palette.js';
import { registerFont, fontCoverage } from './font.js';
import { CHECK, EXPORTS, finding, validateItem, validateBrief, validateCode, itemSeedWords, servedOptions, canonicalJson, canonicalKnobs } from './contract.js';

const MB = 1024 * 1024;

/** The limits of one render request. */
export const RENDER_LIMITS = Object.freeze({ items: 100, widthPx: [64, 2048] });

let coverage = null;

function errorFinding(name, error, at) {
    switch (error.kind) {
        case 'limit': return finding('limit', error.message, at);
        case 'export': return finding('export', error.message, at);
        case 'sandbox': return finding('sandbox', error.message, at);
        default: return finding('throws', `${name} threw ${error.message}`, at);
    }
}

/** Every text a picture shows, in drawing order. */
function textsOf(tree) {
    const out = [];
    const visit = (n) => { if (n.name === 'text' && n.text) out.push(n.text); n.children.forEach(visit); };
    visit(tree);
    return out;
}

// The widest margin a claim is measured with: past it the canvas grows too
// large to draw quickly.
const MAX_MARGIN = 1.5;

/**
 * The margin (a share of each side) that holds everything the picture draws
 * (of the elements `names` names, when given), so a claim is measured on the
 * whole drawing even where it runs off the frame: that is check 4's finding,
 * not a wrong measurement. `cropped` when even the widest margin cannot hold
 * it (exported for the gate).
 */
export function fitMargin(tree, names = null) {
    const [vx, vy, vw, vh] = tree.viewBox;
    let minX = 0, minY = 0, maxX = vw, maxY = vh;
    for (const d of drawables(tree, [1, 0, 0, 1, -vx, -vy])) {
        // Only the elements a claim measures are drawn to measure it.
        // What paints nothing is not seen, wherever it lies; a text is
        // measured by its font.
        if (names && !d.names.some((n) => names.has(n))) continue;
        const text = d.node.name === 'text';
        if (!(text ? textPaints(d) : paints(d))) continue;
        const b = text ? textBoundsOf(d) : boundsOf(d);
        if (!b) continue;
        minX = Math.min(minX, b[0]); minY = Math.min(minY, b[1]);
        maxX = Math.max(maxX, b[2]); maxY = Math.max(maxY, b[3]);
    }
    const over = Math.max(0, -minX / vw, (maxX - vw) / vw, -minY / vh, (maxY - vh) / vh) + 0.05;
    return { margin: Math.min(MAX_MARGIN, over), cropped: over > MAX_MARGIN };
}

/**
 * An item's claims measured on a margin that holds what they name
 * (exported for the gate). When the claims together cannot be held, each
 * is fitted alone: one naming an element too far away gets that as its
 * error, and the others are still measured.
 */
export async function measureFitted(tree, claims, { range } = {}) {
    const namesOf = (list) => new Set(Object.keys(rolesOf(list)));
    const all = fitMargin(tree, namesOf(claims));
    if (!all.cropped) return measureClaims(tree, claims, { widthPx: CHECK.claimWidthPx, margin: all.margin, range });
    const fits = claims.map((c) => fitMargin(tree, namesOf([c])));
    const held = claims.filter((_, k) => !fits[k].cropped);
    const margin = Math.max(0, ...fits.filter((f) => !f.cropped).map((f) => f.margin));
    const got = held.length ? await measureClaims(tree, held, { widthPx: CHECK.claimWidthPx, margin, range }) : [];
    let next = 0;
    return claims.map((_, k) => (fits[k].cropped
        ? { error: `an element it names reaches more than ${MAX_MARGIN} times the picture's size beyond its frame, too far to measure on; keep everything inside the frame.` }
        : got[next++]));
}

/**
 * Which named elements check 4 judges, and against what, from the item's
 * claims (exported for the gate). A name several claims use keeps the
 * strictest role and every whole it lies on: only a name that is nothing
 * but a whole may be as quiet as the theme's borders. `key` is the item's
 * key, what a count claim with no stated value expects.
 */
export function rolesOf(claims = [], key = undefined) {
    const roles = Object.create(null); // a mark may be named "constructor"
    // `counted`: only count claims that expect none name it, so none drawn
    // is right, with nothing to judge.
    const put = (name, role, whole = null, counted = false) => {
        const r = (roles[name] ??= { role, wholes: [], counted });
        if (r.role === 'whole' && role !== 'whole') r.role = role;
        if (whole !== null && !r.wholes.includes(whole)) r.wholes.push(whole);
        r.counted &&= counted;
    };
    for (const c of claims) {
        if (c.type === 'share') { put(c.part, 'part', c.whole); put(c.whole, 'whole'); }
        if (c.type === 'position') { put(c.mark, 'mark'); put(c.scale, 'scale'); }
        if (c.type === 'count') put(c.name, 'mark', null, Number(c.value ?? key) === 0);
    }
    return roles;
}

const digestOf = (value) => createHash('sha256').update(canonicalJson(value)).digest('hex');

// The responses `measure` is asked about for one item: the key and answers
// further and further from it, so the checks can see whether a measure gets
// worse with distance.
function measureResponses(manifest, item) {
    const kind = manifest.input.kind;
    if (kind === 'numeric') {
        const { min, max, tolerance } = manifest.input;
        const span = max - min;
        const at = (d) => Math.min(max, Math.max(min, item.key + d));
        return [0, tolerance, -tolerance, 2 * tolerance, -2 * tolerance, span / 4, -span / 4]
            .map((d) => ({ response: at(d), distance: Math.abs(at(d) - item.key) }));
    }
    if (kind === 'multiple_choice') return item.options.map((o) => ({ response: o, distance: null }));
    if (kind === 'true_false') return [true, false].map((v) => ({ response: v, distance: null }));
    return [{ response: item.key, distance: 0 }, { response: `${item.key}x`, distance: null }];
}

/**
 * Run one check's worth of an instrument. `plan` comes from buildPlan
 * (contract.js), drawn by the server.
 */
export async function gatherFacts({ kind, code, manifest, plan }) {
    const started = Date.now();
    await registerFont();
    coverage ??= fontCoverage();
    const box = await loadSandbox();
    const exportName = EXPORTS[kind];
    const numeric = kind === 'item' && manifest.input.kind === 'numeric';
    const range = numeric ? { min: manifest.input.min, max: manifest.input.max } : null;
    let peak = process.memoryUsage.rss();
    let calls = 0;
    let limits = 0;
    const facts = { kind, stopped: null, sample: [], behaviour: [], determinism: [], pool: [], render: [], hasMeasure: false, measureError: null, ms: {}, rssMb: 0 };

    const call = async (name, args, seedWords) => {
        await box.ready();
        const r = box.call(code, name, args, seedWords);
        if (++calls % 25 === 0) peak = Math.max(peak, process.memoryUsage.rss());
        if (!r.ok && r.error.kind === 'limit') limits++;
        return r;
    };
    const make = async (at) => {
        const r = await call(exportName, [canonicalKnobs(at.knobs)], itemSeedWords(at.seed, at.knobs));
        if (!r.ok) return { findings: [errorFinding(exportName, r.error, at)] };
        const value = r.value;
        const findings = (kind === 'item' ? validateItem(value, manifest) : validateBrief(value)).map((f) => ({ ...f, seed: at.seed, knobs: at.knobs }));
        let tree = null;
        if (kind === 'item' && !findings.length && typeof value.picture === 'string') {
            const parsed = parseSvg(value.picture);
            if (parsed.error) findings.push(finding('svg', parsed.error.message, at));
            else tree = parsed.tree;
        }
        return { value, tree, findings };
    };
    const finish = (stopped) => {
        facts.stopped = stopped;
        facts.ms.total = Date.now() - started;
        facts.rssMb = Math.round((Math.max(peak, process.memoryUsage.rss()) / MB) * 10) / 10;
        return facts;
    };
    const tooManyLimits = () => limits >= CHECK.limitErrorsStop;

    const codeFindings = validateCode(code);
    if (codeFindings.length) {
        facts.sample.push({ findings: codeFindings });
        return finish('sample');
    }

    // ---- sample: the contract on a few corners --------------------------------------
    let t = Date.now();
    for (const at of plan.sample) {
        const m = await make(at);
        facts.sample.push({ seed: at.seed, knobs: at.knobs, findings: m.findings });
        if (tooManyLimits()) break;
    }
    facts.ms.sample = Date.now() - t;
    if (facts.sample.some((s) => s.findings.length)) return finish('sample');

    // ---- behaviour --------------------------------------------------------------------
    t = Date.now();
    let measureChecked = false;
    for (let i = 0; i < plan.behaviour.length; i++) {
        await breathe();
        const at = plan.behaviour[i];
        const m = await make(at);
        const entry = { seed: at.seed, knobs: at.knobs, findings: m.findings };
        facts.behaviour.push(entry);
        if (tooManyLimits()) return finish('limit');
        if (m.findings.length) continue;
        const v = m.value;
        entry.digest = digestOf(v);
        if (kind === 'session') continue;
        entry.item = {
            prompt: v.prompt,
            alt: v.alt ?? null,
            texts: m.tree ? textsOf(m.tree) : [],
            key: v.key,
            options: manifest.input.kind === 'multiple_choice' ? servedOptions(v.input.options, at.seed, at.knobs) : null,
            facets: v.facets ?? null,
            picture: !!m.tree,
        };
        if (m.tree && Array.isArray(v.claims) && v.claims.length) {
            const measured = await measureFitted(m.tree, v.claims, { range });
            entry.claims = v.claims.map((c, k) => ({ claim: c, ...measured[k] }));
            if (v.claims.some((c) => c?.type === 'position')) entry.scaleMarks = scaleMarks(m.tree, v.claims, { widthPx: CHECK.claimWidthPx, margin: CHECK.margin });
        }
        if (i < CHECK.measureSeeds && (!measureChecked || facts.hasMeasure)) {
            const asked = [];
            for (const { response, distance } of measureResponses(manifest, entry.item)) {
                const r = await call('measure', [response, v.key, v.facets ?? {}], [0, 0, 0, 0]);
                if (!r.ok && r.error.kind === 'export') break;
                measureChecked = true;
                facts.hasMeasure = true;
                if (!r.ok) { facts.measureError ??= errorFinding('measure', r.error, at); break; }
                asked.push({ response, distance, result: r.value });
            }
            measureChecked = true;
            if (asked.length) entry.measures = asked;
            if (tooManyLimits()) return finish('limit');
        }
    }
    // The same seeds again, last first, each in a fresh context.
    const ok = facts.behaviour.filter((e) => e.digest).slice(0, CHECK.determinismSeeds).reverse();
    for (const e of ok) {
        const m = await make(e);
        facts.determinism.push({ seed: e.seed, knobs: e.knobs, same: !m.findings.length && digestOf(m.value) === e.digest });
        if (tooManyLimits()) return finish('limit');
    }
    facts.ms.behaviour = Date.now() - t;
    if (kind === 'session') return finish(null);
    if (facts.behaviour.some((e) => e.findings.length) || facts.measureError) return finish('behaviour');

    // ---- the pool the blind guessers are scored on ---------------------------------------
    t = Date.now();
    for (const at of plan.pool) {
        const r = await call(exportName, [canonicalKnobs(at.knobs)], itemSeedWords(at.seed, at.knobs));
        if (!r.ok) { facts.pool.push({ seed: at.seed, knobs: at.knobs, findings: [errorFinding(exportName, r.error, at)] }); }
        else {
            const findings = validateItem(r.value, manifest);
            if (findings.length) facts.pool.push({ seed: at.seed, knobs: at.knobs, findings: findings.map((f) => ({ ...f, seed: at.seed, knobs: at.knobs })) });
            else {
                facts.pool.push({
                    seed: at.seed, knobs: at.knobs, findings: [], key: r.value.key,
                    options: manifest.input.kind === 'multiple_choice' ? servedOptions(r.value.input.options, at.seed, at.knobs) : null,
                });
            }
        }
        if (tooManyLimits()) return finish('limit');
    }
    facts.ms.pool = Date.now() - t;
    if (facts.pool.some((e) => e.findings.length)) return finish('pool');

    // ---- pictures, as a learner sees them --------------------------------------------------
    // Every render seed is made (a picture may come only from a knob the
    // behaviour seeds missed), and the first behaviour seed that drew one is
    // added (it may come only from a corner the render seeds missed).
    t = Date.now();
    const drew = facts.behaviour.find((e) => e.item?.picture);
    const same = (a, b) => a.seed === b.seed && canonicalJson(a.knobs) === canonicalJson(b.knobs);
    const renderPlan = drew && !plan.render.some((at) => same(at, drew)) ? [...plan.render, { seed: drew.seed, knobs: drew.knobs }] : plan.render;
    for (const at of renderPlan) {
        await breathe();
        const m = await make(at);
        if (m.findings.length) {
            facts.render.push({ seed: at.seed, knobs: at.knobs, findings: m.findings });
            if (tooManyLimits()) return finish('limit');
            continue;
        }
        if (!m.tree) continue;
        const pf = await pictureFacts(m.tree, REFERENCE_PALETTES, {
            widthPx: CHECK.widthPx, margin: CHECK.margin, narrowCardPx: CHECK.narrowCardPx, roles: rolesOf(m.value.claims, m.value.key), coverage,
        });
        facts.render.push({
            seed: at.seed, knobs: at.knobs, findings: [],
            clippedShare: pf.clippedShare,
            beyondCanvas: pf.beyondCanvas,
            texts: pf.texts.map(({ text, box, outside, narrowPx, missing }) => ({ text, box, outside, narrowPx, missing })),
            themes: pf.themes,
        });
        peak = Math.max(peak, process.memoryUsage.rss());
        if (tooManyLimits()) return finish('limit');
    }
    facts.ms.render = Date.now() - t;
    return finish(null);
}

/** One item, made in this process (for the checks' own tests and tools). */
export async function makeItem({ kind, code, manifest }, { seed, knobs }) {
    const box = await loadSandbox();
    await box.ready();
    const r = box.call(code, EXPORTS[kind], [canonicalKnobs(knobs)], itemSeedWords(seed, knobs));
    if (!r.ok) return { error: r.error };
    const findings = kind === 'item' ? validateItem(r.value, manifest) : validateBrief(r.value);
    return { item: r.value, findings, logs: r.logs };
}

/**
 * Make items or briefs without drawing them: each (seed, knobs) made and
 * checked against the contract. Returns [{ seed, knobs, item, findings, logs }]
 * or [{ seed, knobs, error }] per request. A brief is the item; an item keeps
 * its picture's SVG, for the model that wrote it.
 */
export async function makeRequested({ kind, code, manifest, requests }) {
    const codeFindings = validateCode(code);
    if (codeFindings.length) throw new Error(codeFindings[0].message);
    if (!Object.hasOwn(EXPORTS, kind)) throw new Error(`Unknown instrument kind ${JSON.stringify(kind)}.`);
    if (!Array.isArray(requests) || requests.length > RENDER_LIMITS.items) throw new Error(`At most ${RENDER_LIMITS.items} items per request.`);
    const box = await loadSandbox();
    const out = [];
    let limits = 0;
    for (const { seed, knobs } of requests) {
        if (limits >= CHECK.limitErrorsStop) {
            out.push({ seed, knobs, error: finding('limit', `Not made: skipped after ${limits} items hit a limit.`) });
            continue;
        }
        await breathe();
        await box.ready();
        const r = box.call(code, EXPORTS[kind], [canonicalKnobs(knobs)], itemSeedWords(seed, knobs));
        if (!r.ok) {
            if (r.error.kind === 'limit') limits++;
            out.push({ seed, knobs, error: errorFinding(EXPORTS[kind], r.error), logs: r.logs });
            continue;
        }
        const findings = kind === 'item' ? validateItem(r.value, manifest) : validateBrief(r.value);
        out.push({ seed, knobs, item: r.value, findings, logs: r.logs });
    }
    return out;
}

/**
 * Render items for a learner: each (seed, knobs) made, checked against the
 * contract, its options in the served order and its picture drawn to a PNG in
 * the theme's palette. The picture's SVG never leaves this process.
 */
export async function renderRequested({ kind, code, manifest, requests, theme, widthPx }) {
    if (kind !== 'item') throw new Error('Only item instruments have items to render.');
    const codeFindings = validateCode(code);
    if (codeFindings.length) throw new Error(codeFindings[0].message);
    if (typeof theme !== 'string' || !Object.hasOwn(REFERENCE_PALETTES, theme)) throw new Error(`Unknown theme ${JSON.stringify(theme)}; use "light" or "dark".`);
    const palette = REFERENCE_PALETTES[theme];
    const [lo, hi] = RENDER_LIMITS.widthPx;
    if (!Number.isInteger(widthPx) || widthPx < lo || widthPx > hi) throw new Error(`widthPx is a whole number from ${lo} to ${hi}.`);
    if (!Array.isArray(requests) || requests.length > RENDER_LIMITS.items) throw new Error(`At most ${RENDER_LIMITS.items} items per request.`);
    await registerFont();
    const box = await loadSandbox();
    const out = [];
    let limits = 0;
    for (const { seed, knobs } of requests) {
        // An instrument whose calls keep hitting a limit would take every
        // item's whole deadline; the rest of the request is not drawn.
        if (limits >= CHECK.limitErrorsStop) {
            out.push({ seed, knobs, error: finding('limit', `Not drawn: skipped after ${limits} items hit a limit.`) });
            continue;
        }
        await breathe();
        await box.ready();
        const r = box.call(code, 'make', [canonicalKnobs(knobs)], itemSeedWords(seed, knobs));
        if (!r.ok) {
            if (r.error.kind === 'limit') limits++;
            out.push({ seed, knobs, error: errorFinding('make', r.error) });
            continue;
        }
        const findings = validateItem(r.value, manifest);
        if (findings.length) { out.push({ seed, knobs, error: findings[0] }); continue; }
        const v = r.value;
        let png = null;
        if (typeof v.picture === 'string') {
            const parsed = parseSvg(v.picture);
            if (parsed.error) { out.push({ seed, knobs, error: finding('svg', parsed.error.message) }); continue; }
            png = renderPng(parsed.tree, palette, widthPx);
        }
        const input = v.input.kind === 'multiple_choice' ? { ...v.input, options: servedOptions(v.input.options, seed, knobs) } : { ...v.input };
        const item = { prompt: v.prompt, input, key: v.key };
        if (v.alt !== undefined) item.alt = v.alt;
        if (v.facets !== undefined) item.facets = v.facets;
        out.push({ seed, knobs, item, png });
    }
    return out;
}
