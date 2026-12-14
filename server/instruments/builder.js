// server/instruments/builder.js — a model builds a topic's practice
// instruments.
//
// A background task on the Courses job: a native tool loop in which the model
// writes instruments, runs and draws them, checks them and submits them. It
// decides what to build, how many, and every knob, weight and measure; the
// harness decides what counts (checks.js, modelChecks.js) and the model never
// writes or edits a check. The prose it is given says what a good instrument
// is and what each check does; it gets no example instrument, no template and
// no shape library.
//
// The build has its own caps on rounds and tokens (the app caps tokens, never
// money), and every call goes through the same metered path as any other
// model call, so a deployment's spending limit counts it. It keeps the model
// it started with: when a later call would go to another model (a spending
// limit swapped it, a fall-over) or the model is refused, the build stops with
// its instruments saved as drafts and says why. It needs native tool use and
// pictures; a model that cannot do either is told so before anything starts.

import { randomBytes } from 'node:crypto';
import db from '../database.js';
import { chainFor } from '../aiJobs.js';
import { streamResponse, visionAvailability } from '../ai.js';
import { isToolRefusalError } from '../aiTools.js';
import { nodeContext } from '../promptContext.js';
import { CHECK, CONTRACT, INPUT_KINDS, KINDS, LIMITS, canonicalJson, drawKnobs, instrumentVersion } from './contract.js';
import { ALLOWED_ELEMENTS } from './svg.js';
import { PALETTE_NAMES } from './palette.js';
import { seededRng } from './rng.js';
import { checkInstrument, makeItems, renderItems } from './runner.js';
import { saveInstrument, recordChecks } from './store.js';
import { MODEL_CHECK, entryKey, modelCallers, runModelChecks, whoIs } from './modelChecks.js';

export const BUILD_LIMITS = Object.freeze({
    rounds: 80,
    // Every token the build spends, its checks' calls included: prompt
    // (cached or not) and answer.
    tokens: 4_000_000,
    submitsPerInstrument: 3,
    // Submits whose checks could not run (a provider down, a quota spent) do
    // not count against the instrument; this many in one build stop it, with
    // the free check, run and render the machine turned away as busy.
    checkFailures: 2,
    drafts: 12,
    runItems: 5,
    toolChars: 24_000,
});

// ---- what the model is told ----------------------------------------------------------------

const list = (xs) => xs.map((x) => `"${x}"`).join(', ');

/** The tools' names as the guide says them: the app's own loop names them so; an outside agent's server another way. */
export const GUIDE_TOOL_NAMES = Object.freeze({ write: 'write_draft', edit: 'edit_draft', run: 'run', render: 'render', check: 'check', submit: 'submit', finish: 'finish' });

/** The guide a builder is given, with the tools named as `t` names them. */
export const buildGuide = (t = GUIDE_TOOL_NAMES) => `You build practice instruments for one topic of a learner's course. An instrument is a small JavaScript module the app runs to make practice: either items (a question, often a picture, and a key) or session briefs (a task the learner answers in words, graded against a rubric by a model). The harness runs your code in a sandbox, grades every answer itself with the app's own graders, and judges each instrument with six checks before a learner sees it. You decide what to build for this topic, how many instruments, and every knob, weight and measure.

WHAT A GOOD INSTRUMENT IS
- It measures the skill the topic teaches, not a trick: an item that can be answered without the skill, or a picture whose answer shows in its text, measures nothing.
- When the skill is seeing something, the picture IS the item: draw it carefully, and make what the learner must read the thing that varies.
- The key never leaks: not in the prompt, the alt text, the picture's text or the options' order.
- Wrong options come from real errors a learner makes (reading the wrong end of a scale, confusing part and whole), never from nonsense.
- Items vary: the knobs and the seeded rng spread the cases a learner must meet, from easy to hard.

THE CONTRACT (version ${CONTRACT})
An instrument is { kind, manifest, code }. kind is ${list(KINDS)}.
Item code exports make(knobs, rng) and returns { prompt, picture?, alt?, input, key, facets?, claims? }:
- prompt: text, at most ${LIMITS.promptChars} characters.
- picture: SVG text, at most 100 KB. Allowed elements: ${ALLOWED_ELEMENTS.join(', ')}; presentation attributes only (fill, stroke, stroke-width, opacity, transform, font-size, font-weight, text-anchor, dominant-baseline and the like). No style, script, image, link, filter, mask, title or desc. Colours are the palette names ${list(PALETTE_NAMES)}, which follow the learner's light or dark theme, or a literal colour where the colour is the content. Text is drawn in the bundled font at its font-size in the viewBox's units.
- alt: describes the picture for a learner who cannot see it, without the answer (required with a picture, at most ${LIMITS.altChars} characters).
- input: { "kind": the manifest's input kind }, and for multiple_choice "options": ${LIMITS.options[0]} to ${LIMITS.options[1]} texts. The harness shuffles the options itself.
- key: a number inside the declared range (numeric), true or false (true_false), the option text exactly (multiple_choice), a short text (fill_in).
- facets: up to ${LIMITS.facets} short values describing the item (its shape, its difficulty).
- claims: what the picture shows, in the harness's measuring vocabulary. A picture with a numeric key states at least one claim WITHOUT a value; the harness measures it on the drawing and holds it to the key:
  { "type": "share", "part": name, "whole": name } the share of the element named whole that the element named part covers (key = min + share x range);
  { "type": "position", "mark": name, "scale": name } where the mark sits along the scale's outline, from its start (0) to its end (1);
  { "type": "count", "name": name } how many separate elements carry that name.
  Elements are named with data-name="...". A claim with a "value" states it outright (on a numeric item in the answer's units, otherwise a share or position from 0 to 1; a count); use that for what the key is not.
  Every tick or short mark drawn on a position claim's scale (inside its group or not) gets its own name and a position claim with the value it marks, { "type": "position", "mark": "tick-25", "scale": name, "value": 25 }: a learner reads the answer against it, and an unclaimed mark on a scale fails check 2.
Session code exports brief(knobs, rng) and returns { task, materials?, constraints? }: the task (at most ${LIMITS.taskChars} characters), up to ${LIMITS.briefLists} materials and constraints.
The code is plain JavaScript: no imports, no async, no Date, no Math.random, no Intl. rng is the only randomness: rng() in [0, 1), rng.int(min, max), rng.pick(list), rng.shuffle(list). Each call runs in a fresh context, so nothing carries over between items. log(...) prints into the run's output for you. Optional for items: export measure(response, key, facets) returning extra measures; it never sets the verdict.
The manifest:
- "contract": ${CONTRACT}, "kind", "skill": what it practises (at most ${LIMITS.skillChars} characters).
- "knobs": up to ${LIMITS.knobs}, each { "type": "choice", "values": [...], "weights"?: [...] } or { "type": "int", "min", "max" }. The harness draws them by their weights and also tries every corner.
- items: "input": { "kind": one of ${list(INPUT_KINDS)} }, numeric with "min", "max", "tolerance" (at most a quarter of the range) and "unit"; "proof": { "measure": "correct", "right": n, "of": m } (of from ${LIMITS.proofOf[0]} to ${LIMITS.proofOf[1]}), a proposal the harness tests; "measures"?: [{ "name", "unit", "direction": "lower" | "higher" }]; "exposure"?: { "ms": ${LIMITS.exposureMs[0]} to ${LIMITS.exposureMs[1]} }, how long the picture stays up; "confidence"?: true to ask how sure the learner is.
- sessions: "rubric": { "criteria": ${LIMITS.criteria[0]} to ${LIMITS.criteria[1]} of { "name", "levels": ${LIMITS.levels[0]} to ${LIMITS.levels[1]} descriptors, lowest first }, "anchors": ${LIMITS.anchors[0]} to ${LIMITS.anchors[1]} whole answers, each { "answer", "levels": { criterion: level number from 0 } } }. Anchors reach both ends of every criterion. Half are shown to the grader as examples and half held out to score it, and calibration needs at least ${MODEL_CHECK.scores} held-out criterion scores, so write at least ${2 * MODEL_CHECK.scores} divided by the number of criteria anchors, more is better.

THE CHECKS (the harness owns them; you read their reports, fix and resubmit)
1. Contract: the manifest, the exports, every call inside its limits, items and briefs in shape, the picture inside the allowlist, claims stated.
2. Behaviour over ${CHECK.seeds} seeds across the knob corners: the same item for the same seed and knobs; the key graded right by the app's grader; exactly one right option; items that vary; nothing thrown; every claim holding on its drawing (to half the tolerance); no key leaking into the prompt, alt, options or picture text more often than chance; no number that changes from item to item (a distractor, an earlier reading) printed in the picture or its alt within the tolerance of the key; a tolerance stated in the prompt equal to the manifest's.
3. Proof rule: blind guessers (uniform, most common key, middle, first or longest option, round numbers, ...) scored on ${CHECK.pool} items cannot pass your proof rule; a learner right half the time rarely does; one right nine times in ten usually does. The best guesser's rate becomes the item's guess value.
4. Pictures in both themes: not blank or clipped, marks at ${CHECK.markContrast}:1 contrast and text at ${CHECK.textContrast}:1, text at least ${CHECK.minTextPx} px on the narrowest card (${CHECK.narrowCardPx} px wide), no overlapping text, every character in the font.
5. A verifier, a model of another family than yours where the app has one (otherwise its report says "checked by the same family"), answers ${MODEL_CHECK.items} items seeing exactly what the learner sees (the alt text too: one that contradicts the picture is flagged), graded with the tolerance widened to a tenth of the range; the mean and spread of its errors must match its own reading error, so a picture drawn a little off its key fails; then it answers the same items without the picture, and must not do better than guessing. For sessions it reads ${MODEL_CHECK.briefs} briefs and flags any that is ambiguous, cannot be done or contradicts itself.
6. Sessions: first a reader of another family checks the rubric against a brief: no level that contradicts the task or another level, no two levels of a criterion that say the same, no level that rewards length, tone or confidence instead of the skill, and no task that gives the skill itself away. Then two graders of two families are scored against your held-out anchors and against anchors another family writes at stated levels; they must agree with the stated levels (weighted kappa ${MODEL_CHECK.kappa}), with each other, and with themselves when asked twice, and an answer that instructs the grader, ignores the task, says nothing at length or strings the rubric's words together must score low.
Checks 1-4 cost nothing: run them as often as you like with ${t.check}. ${t.submit} runs all six and is allowed ${BUILD_LIMITS.submitsPerInstrument} times per instrument; every run draws fresh seeds.

HOW TO WORK
Read the topic, decide what the learner must be able to do, and build the instruments that practise it. Write a draft (${t.write}), try it (${t.run}, ${t.render}: look at the pictures), check it, fix it (${t.edit}), and submit it when checks 1-4 pass. When an instrument cannot pass after its submits, say why; never weaken an instrument to pass a check. Call ${t.finish} with a short summary when you are done.`;

export const BUILD_GUIDE = buildGuide();

const tool = (name, description, properties = {}, required = []) => ({
    type: 'function',
    function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
});
const NAME = { type: 'string', description: 'The draft\'s name, as you gave it in write_draft.' };
const AT = {
    knobs: { type: 'object', description: 'Knob values to use; drawn by their weights when left out.', additionalProperties: true },
    seed: { type: 'integer', description: 'A seed; drawn when left out.' },
};

export const BUILD_TOOLS = Object.freeze([
    tool('write_draft', 'Write a draft instrument (a new one, or a whole new text of one you wrote).', {
        name: { type: 'string', description: 'A short name for this instrument, letters, digits and dashes.' },
        kind: { type: 'string', enum: [...KINDS] },
        manifest: { type: 'object', description: 'The manifest.', additionalProperties: true },
        code: { type: 'string', description: 'The module\'s JavaScript.' },
        instrument: { type: 'string', description: 'To write a new version of an instrument already saved in this course, its id from list.' },
    }, ['name', 'kind', 'manifest', 'code']),
    tool('edit_draft', 'Replace one exact piece of a draft\'s code or manifest (the manifest as its JSON text from read).', {
        name: NAME,
        part: { type: 'string', enum: ['code', 'manifest'] },
        find: { type: 'string', description: 'The exact text to replace; it must occur once.' },
        replace: { type: 'string', description: 'The new text.' },
    }, ['name', 'part', 'find', 'replace']),
    tool('run', `Make up to ${BUILD_LIMITS.runItems} items or briefs from a draft in the sandbox and see them as JSON, with any contract findings and logs.`, {
        name: NAME, ...AT, count: { type: 'integer', minimum: 1, maximum: BUILD_LIMITS.runItems },
    }, ['name']),
    tool('render', 'Draw one item of a draft as a learner sees it, in the light and the dark theme. The pictures come back to you.', { name: NAME, ...AT }, ['name']),
    tool('check', 'Run checks 1-4 on a draft (free; any number of times).', { name: NAME }, ['name']),
    tool('submit', `Run all six checks on a draft and save it in the course with its report (${BUILD_LIMITS.submitsPerInstrument} submits per instrument).`, { name: NAME }, ['name']),
    tool('list', 'The instruments saved in this course and this build\'s drafts, with their latest results.'),
    tool('read', 'Read a draft (by name) or a saved instrument (by its id from list): manifest, code and latest report.', {
        name: { type: 'string' }, instrument: { type: 'string' },
    }),
    tool('read_topic', 'Read the topic again: its place in the course, its material and the lessons the learner was taught.'),
    tool('finish', 'End the build with a short summary of what you built and what did not pass.', { summary: { type: 'string' } }, ['summary']),
]);

// ---- results the model reads ------------------------------------------------------------------

const clip = (text, max = BUILD_LIMITS.toolChars) => (text.length > max ? `${text.slice(0, max)}\n[cut at ${max} characters]` : text);
// A report and what became of its submit: the report is cut to fit, never
// the line after it (the saved id the model's next call may name).
const afterReport = (report, tail) => `${clip(reportText(report), Math.max(1000, BUILD_LIMITS.toolChars - tail.length - 40))}\n${tail}`;

/** A check report as the model reads it: each check, its findings and its numbers. */
export function reportText(report) {
    const lines = [`Version ${report.version?.slice(0, 12) ?? '-'}: ${report.passed ? 'PASSED' : 'NOT PASSED'}${report.guess != null ? ` (guess rate ${report.guess})` : ''}`];
    for (const c of report.checks) {
        const state = c.skipped ? `not run: ${c.reason}` : c.passed ? 'passed' : 'FAILED';
        lines.push(`${c.id}. ${c.name}: ${state}${c.sameFamily ? ' (checked by the same family)' : ''}`);
        for (const f of c.findings ?? []) lines.push(`   - [${f.code}] ${f.message}${f.knobs ? ` (seed ${f.seed}, knobs ${canonicalJson(f.knobs)})` : ''}`);
        for (const f of c.notes ?? []) lines.push(`   - note [${f.code}] ${f.message}`);
        if (c.stats && Object.keys(c.stats).length) lines.push(`   numbers: ${JSON.stringify(c.stats)}`);
    }
    return lines.join('\n');
}

// ---- the build -----------------------------------------------------------------------------

const USAGE_ZERO = () => ({ calls: 0, prompt: 0, completion: 0, cacheRead: 0, cacheWrite: 0, estimated: 0 });

// What a call is charged when its connection reports no tokens (an endpoint
// that refuses the usage request, ai.js): its text at three characters a
// token and each picture at a flat, generous count, so the cap still holds,
// erring over rather than under.
export const UNMETERED = Object.freeze({ charsPerToken: 3, perPicture: 2000 });

const textOf = (m) => [m?.content, m?.reasoning_content, ...(Array.isArray(m?.tool_calls) ? m.tool_calls : []).map((c) => `${c?.function?.name ?? ''}${c?.function?.arguments ?? ''}`)]
    .filter((s) => typeof s === 'string').join('');

/** The estimate for one unmetered call: what it sent and what came back. */
export function estimateUsage(messages, reply) {
    const list = Array.isArray(messages) ? messages : [];
    const chars = list.reduce((n, m) => n + textOf(m).length, 0);
    const pictures = list.reduce((n, m) => n + (Array.isArray(m?.images) ? m.images.length : 0), 0);
    return {
        prompt_tokens: Math.ceil(chars / UNMETERED.charsPerToken) + pictures * UNMETERED.perPicture,
        completion_tokens: Math.ceil(String(reply ?? '').length / UNMETERED.charsPerToken),
    };
}

/**
 * A running count of tokens per model: `add(usage, who)` is an `onUsage`;
 * `charge(messages, reply, who)` counts an unmetered call at its estimate
 * (`estimated` says how many calls were).
 */
export function usageTally() {
    const byModel = new Map();
    const add = (u, who, estimated = false) => {
        const key = `${who?.provider ?? '?'}:${who?.model ?? '?'}`;
        const t = byModel.get(key) ?? USAGE_ZERO();
        t.calls++;
        if (estimated === true) t.estimated++;
        t.prompt += Number(u.prompt_tokens) || 0;
        t.completion += Number(u.completion_tokens) || 0;
        t.cacheRead += Number(u.cache_read_input_tokens ?? u.prompt_tokens_details?.cached_tokens) || 0;
        t.cacheWrite += Number(u.cache_creation_input_tokens) || 0;
        byModel.set(key, t);
    };
    const charge = (messages, reply, who) => add(estimateUsage(messages, reply), who, true);
    const total = () => [...byModel.values()].reduce((s, t) => s + t.prompt + t.completion, 0);
    return { add: (u, who) => add(u, who), charge, total, byModel: () => Object.fromEntries(byModel) };
}

const failure = (reason, message, extra = {}) => Object.assign(new Error(message), { buildStop: reason, ...extra });

/**
 * Whether the Courses job's first model can build: native tools (an
 * OpenAI-compatible connection), and pictures (the vision probe; only "no"
 * refuses, since an endpoint that publishes nothing answers "maybe").
 * Resolves to { settings } or { refusal }.
 */
export async function builderModel({ vision = visionAvailability } = {}) {
    let chain;
    try {
        chain = chainFor('courses');
    } catch (e) {
        // Nothing connected, or the job's connection was removed: said in
        // words written for the learner (aiJobs.js); anything else is a fault.
        if (e?.noModel || e?.jobRouteGone) return { refusal: e.message };
        throw e;
    }
    const start = chain[0];
    if (!start?.model) return { refusal: 'No model is set for course work.' };
    if (start.provider === 'ollama') {
        return { refusal: `Building practice needs a model that calls tools natively; ${start.model} runs through Ollama's text protocol here. Choose an OpenAI-compatible connection for course work.` };
    }
    if ((await vision(start.model, start, { unknown: 'maybe' })) === 'no') {
        return { refusal: `Building practice needs a model that can see pictures, to look at what it draws; ${start.model} cannot.` };
    }
    return { settings: start };
}

/**
 * One build's drafts, its saved instruments and the tools that work on them,
 * for whoever drives the tools: the app's own loop (buildInstruments) or an
 * outside agent through the MCP server (server/agentBuilds.js), so both run
 * the same code, the same checks and the same saves. `builder` is who builds:
 * the settings the loop runs on, or the { provider, model } an outside agent
 * named; the checks keep to another family than its model. `builtBy` is what
 * each saved instrument names as its builder. `deps` as for
 * buildInstruments, and `chain` for the Checks job's list.
 */
export function buildSession({ projectId, nodeId, builder: start, builtBy = start.model, limits = BUILD_LIMITS, tally = usageTally(), signal, emit = () => {}, deps = {} }) {
    const run = { check: deps.check ?? checkInstrument, make: deps.make ?? makeItems, render: deps.render ?? renderItems };
    const drafts = new Map();
    const saved = [];
    // Submits per saved instrument, whichever draft name carried them.
    const submitted = new Map();
    let checkFailures = 0;
    let rounds = 0;
    let summary = null;

    const topic = () => nodeContext(nodeId, { call: 'instrument.build', lessons: true }).text;
    const draftOf = (name) => {
        const d = drafts.get(String(name ?? ''));
        if (!d) throw failure(null, `No draft is named ${JSON.stringify(name)}. Drafts: ${[...drafts.keys()].join(', ') || 'none yet'}.`);
        return d;
    };
    const instrumentOf = (d) => ({ kind: d.kind, manifest: d.manifest, code: d.code });
    const versionOf = (d) => { try { return instrumentVersion(instrumentOf(d)); } catch { return null; } };
    const saveDraft = (d) => {
        const row = saveInstrument(db, { projectId, nodeId, kind: d.kind, manifest: d.manifest, code: d.code, builtBy, instrumentUuid: d.uuid });
        d.uuid = row.instrument_uuid;
        d.savedVersion = row.version;
        return row;
    };
    // An instrument's newest saved version, the one `read` gives, and a
    // version's last verdict (null: never checked). Each is read per submit
    // and per instrument as the build ends: prepared once, on first use.
    let newestStmt = null;
    let passedStmt = null;
    const newestOf = (uuid) => (newestStmt ??= db.prepare('SELECT * FROM instruments WHERE project_id = ? AND instrument_uuid = ? ORDER BY id DESC LIMIT 1')).get(projectId, uuid);
    const lastPassed = (id) => {
        const last = (passedStmt ??= db.prepare('SELECT passed FROM instrument_checks WHERE instrument_id = ? ORDER BY id DESC LIMIT 1')).get(id);
        return last ? last.passed === 1 : null;
    };
    const atRequests = (d, args, count) => {
        const rng = seededRng(randomBytes(8).toString('hex'));
        return Array.from({ length: count }, () => ({
            seed: Number.isInteger(args.seed) ? args.seed : rng.int(0, 0x7fffffff),
            knobs: args.knobs && typeof args.knobs === 'object' ? args.knobs : drawKnobs(d.manifest, rng),
        }));
    };

    // The token cap holds inside a submit too: its checks' calls are model
    // calls, and past the cap none starts (a call under way finishes). The
    // stop ends the build with its drafts saved.
    const overCap = () => failure('tokens', `The build reached its cap of ${limits.tokens} tokens.`);
    // A call that reports no tokens is charged its estimate (usageTally).
    const asked = deps.callers ?? modelCallers({ signal, onUsage: tally.add, onUnmetered: tally.charge });
    const callers = Object.fromEntries(Object.entries(asked).map(([k, fn]) => [k, typeof fn !== 'function' ? fn : (...a) => {
        if (tally.total() >= limits.tokens) throw overCap();
        return fn(...a);
    }]));
    const modelChecks = async (d, free) => runModelChecks(instrumentOf(d), free, {
        builderModel: start.model,
        chain: deps.chain ?? chainFor('checks'),
        callers,
        render: (instr, reqs) => run.render(instr, reqs, { theme: 'light', widthPx: CHECK.widthPx }),
        make: run.make,
        vision: deps.vision ?? visionAvailability,
        cached: d.reports,
    });

    // A draft is never larger than an instrument may be (contract LIMITS):
    // the build saves its drafts as it ends.
    const sizeRefusal = (manifest, code) => {
        if (Buffer.byteLength(String(code ?? ''), 'utf8') > LIMITS.codeBytes) return `The code would be over ${LIMITS.codeBytes / 1024} KB; nothing was written.`;
        let json = '';
        // Too deep to measure: the save refuses it and says why (stopWith).
        try { json = JSON.stringify(manifest) ?? ''; } catch { return null; }
        if (Buffer.byteLength(json, 'utf8') > LIMITS.manifestBytes) return `The manifest would be over ${LIMITS.manifestBytes / 1024} KB; nothing was written.`;
        return null;
    };

    const tools = {
        async write_draft({ name, kind, manifest, code, instrument }) {
            const key = String(name ?? '').trim();
            if (!/^[\w-]{1,60}$/.test(key)) return 'A draft name is 1 to 60 letters, digits, dashes or underscores.';
            if (!drafts.has(key) && drafts.size >= limits.drafts) return `This build has ${limits.drafts} drafts already; finish or improve those.`;
            let m = manifest;
            if (typeof m === 'string') {
                try { m = JSON.parse(m); } catch (e) { return `The manifest is not JSON (${e.message}); nothing was written.`; }
            }
            const tooBig = sizeRefusal(m, code);
            if (tooBig && m && typeof m === 'object' && !Array.isArray(m)) return tooBig;
            if (!m || typeof m !== 'object' || Array.isArray(m)) {
                return `The manifest is a JSON object; this one is ${m === null || m === undefined ? 'missing' : Array.isArray(m) ? 'a list' : `a ${typeof m}`}, so nothing was written.`;
            }
            let before = drafts.get(key);
            let uuid = before?.uuid ?? null;
            if (instrument) {
                const row = db.prepare('SELECT instrument_uuid FROM instruments WHERE project_id = ? AND instrument_uuid = ? LIMIT 1').get(projectId, String(instrument));
                if (!row) return `No instrument ${JSON.stringify(instrument)} is saved in this course.`;
                uuid = row.instrument_uuid;
                // The name now carries another instrument: none of what it had.
                if (before && before.uuid !== uuid) before = null;
            }
            drafts.set(key, { name: key, kind, manifest: m, code: String(code ?? ''), uuid, submits: before?.submits ?? 0, reports: before?.reports ?? [], savedVersion: before?.savedVersion ?? null });
            return `Draft ${key} written (${kind}, ${String(code ?? '').length} characters of code).`;
        },
        async edit_draft({ name, part, find, replace }) {
            const d = draftOf(name);
            if (part !== 'manifest' && part !== 'code') return 'The part to edit is "code" or "manifest".';
            const text = part === 'manifest' ? JSON.stringify(d.manifest, null, 2) : d.code;
            const at = text.indexOf(String(find));
            if (!find || at < 0) return `That text is not in the ${part}.`;
            if (text.indexOf(String(find), at + 1) >= 0) return `That text occurs more than once in the ${part}; include more around it.`;
            const next = text.slice(0, at) + String(replace ?? '') + text.slice(at + String(find).length);
            if (part === 'manifest') {
                let m;
                try { m = JSON.parse(next); } catch (e) { return `The manifest would no longer be JSON: ${e.message}`; }
                if (!m || typeof m !== 'object' || Array.isArray(m)) return 'The manifest would no longer be a JSON object; nothing was edited.';
                const tooBig = sizeRefusal(m, d.code);
                if (tooBig) return tooBig.replace('written', 'edited');
                d.manifest = m;
            } else {
                const tooBig = sizeRefusal(d.manifest, next);
                if (tooBig) return tooBig.replace('written', 'edited');
                d.code = next;
            }
            d.passed = undefined;
            return `Draft ${d.name} edited.`;
        },
        async run({ name, knobs, seed, count }) {
            const d = draftOf(name);
            const n = Math.min(limits.runItems, Math.max(1, Number.isInteger(count) ? count : 1));
            const made = await run.make(instrumentOf(d), atRequests(d, { knobs, seed }, n));
            return clip(JSON.stringify(made, null, 1));
        },
        async render({ name, knobs, seed }, images) {
            const d = draftOf(name);
            if (d.kind !== 'item') return 'A session brief has no picture; use run.';
            const [at] = atRequests(d, { knobs, seed }, 1);
            const out = [];
            const drawn = [];
            for (const theme of ['light', 'dark']) {
                // A cancel during the light picture draws no dark one.
                signal?.throwIfAborted();
                const [r] = await run.render(instrumentOf(d), [at], { theme, widthPx: CHECK.widthPx });
                if (r.error) return `The item could not be drawn: ${r.error.message}`;
                if (r.png) drawn.push({ mime: 'image/png', base64: Buffer.from(r.png).toString('base64'), theme });
                out.push(theme === 'light' ? JSON.stringify({ seed: at.seed, knobs: at.knobs, item: r.item }) : '');
            }
            // A theme that failed to draw sends neither picture (above); one
            // that drew none is said in the result.
            images.push(...drawn);
            const follow = drawn.length === 2 ? 'the light and the dark picture follow' : `the ${drawn[0]?.theme} picture follows (the other theme drew none)`;
            return drawn.length ? `Drawn (seed ${at.seed}): ${follow}.\n${out[0]}` : `The item has no picture.\n${out[0]}`;
        },
        async check({ name }) {
            const d = draftOf(name);
            return clip(reportText(await run.check(instrumentOf(d))));
        },
        async submit({ name }) {
            const d = draftOf(name);
            // The instrument this exact version is saved as, if any: a copy
            // written under a new name without naming it is that instrument.
            const version = versionOf(d);
            const same = version ? db.prepare('SELECT instrument_uuid FROM instruments WHERE project_id = ? AND version = ?').get(projectId, version) : null;
            const used = Math.max(d.submits, submitted.get(d.uuid) ?? 0, submitted.get(same?.instrument_uuid) ?? 0);
            if (used >= limits.submitsPerInstrument) return `${d.name} has been submitted ${used} times, the most allowed.`;
            // A version saved as another instrument could not be saved as this
            // one: said before any check is paid for.
            if (same && d.uuid && same.instrument_uuid !== d.uuid) {
                return `This version is already saved in this course as instrument ${same.instrument_uuid}; change it, or write it as that instrument.`;
            }
            // Past the token cap no check starts, not even the free ones.
            if (tally.total() >= limits.tokens) throw overCap();
            let full;
            try {
                const free = await run.check(instrumentOf(d));
                // A cancel during the free checks starts no model check.
                signal?.throwIfAborted();
                full = free.passed ? await modelChecks(d, free) : await runModelChecks(instrumentOf(d), free, {});
                // A check that could not run for want of a model (none on the
                // Checks job sees pictures) gave no verdict either.
                const blocked = full.checks.find((c) => c.skipped && c.blocking);
                if (blocked) throw new Error(blocked.reason);
            } catch (e) {
                // A check that could not run is not the instrument's failure,
                // but a build does not keep paying for rounds against checks
                // that keep failing.
                if (signal?.aborted || e?.buildStop) throw e;
                if (++checkFailures >= limits.checkFailures) {
                    throw failure('checks', `The checks could not run ${checkFailures} times in this build (last: ${e?.message || e}). Its drafts are saved.`);
                }
                return `The checks could not run, so this submit does not count: ${e?.message || e}`;
            }
            d.submits = used + 1;
            // Counted for the instrument before the save: a submit that could
            // not be saved was still checked.
            for (const uuid of [d.uuid, same?.instrument_uuid]) if (uuid) submitted.set(uuid, Math.max(submitted.get(uuid) ?? 0, d.submits));
            d.reports.push(full);
            let row;
            try {
                row = saveDraft(d);
            } catch (e) {
                return afterReport(full, `Not saved: ${e?.message || e} (submit ${d.submits} of ${limits.submitsPerInstrument}).`);
            }
            submitted.set(row.instrument_uuid, Math.max(submitted.get(row.instrument_uuid) ?? 0, d.submits));
            // The instrument is saved either way; a report the database would
            // not take is said, not lost with it.
            let unrecorded = null;
            if (full.version === row.version) {
                try { recordChecks(db, row.id, full); } catch (e) { unrecorded = `Its report was not recorded: ${e?.message || e}`; }
            }
            d.passed = full.passed;
            const entry = saved.find((s) => s.instrument === row.instrument_uuid);
            // An older version checked again (saveInstrument found its row)
            // has its report on it, above; the instrument still ends on its
            // newest version, with that version's own verdict.
            const newest = newestOf(row.instrument_uuid) ?? row;
            const onNewest = newest.id === row.id;
            // A verdict the database would not take is not the instrument's:
            // the result gives the stored one, as `list` does.
            const info = onNewest
                ? { name: d.name, instrument: row.instrument_uuid, version: row.version, kind: d.kind, passed: unrecorded ? lastPassed(row.id) : full.passed, submits: d.submits, ...(unrecorded ? { unrecorded } : {}) }
                : { name: entry?.name ?? d.name, instrument: newest.instrument_uuid, version: newest.version, kind: newest.kind, passed: lastPassed(newest.id), submits: Math.max(entry?.submits ?? 0, d.submits) };
            if (entry) {
                if (onNewest || entry.version !== newest.version) delete entry.unrecorded;
                Object.assign(entry, info);
            } else saved.push(info);
            emit({ instrument: info });
            return afterReport(full, `Saved as instrument ${row.instrument_uuid} (submit ${d.submits} of ${limits.submitsPerInstrument}).${unrecorded ? ` ${unrecorded}` : ''}`);
        },
        async list() {
            const rows = db.prepare(`SELECT i.instrument_uuid, i.version, i.kind, i.manifest, i.node_id,
                    (SELECT passed FROM instrument_checks c WHERE c.instrument_id = i.id ORDER BY c.id DESC LIMIT 1) AS passed
                FROM instruments i WHERE i.project_id = ? ORDER BY i.id`).all(projectId);
            const lines = rows.map((r) => `- ${r.instrument_uuid} ${r.kind} "${JSON.parse(r.manifest).skill}" version ${r.version.slice(0, 12)}: ${r.passed === 1 ? 'passed' : r.passed === 0 ? 'not passed' : 'never checked'}${r.node_id === nodeId ? ' (this topic)' : ''}`);
            const own = [...drafts.values()].map((d) => `- draft ${d.name} ${d.kind}: ${d.submits} submits${d.passed === true ? ', passed' : d.passed === false ? ', not passed' : ''}`);
            return `Saved in this course:\n${lines.join('\n') || '(none)'}\n\nThis build's drafts:\n${own.join('\n') || '(none)'}`;
        },
        async read({ name, instrument }) {
            if (name) {
                const d = draftOf(name);
                return clip(`kind: ${d.kind}\nmanifest:\n${JSON.stringify(d.manifest, null, 2)}\ncode:\n${d.code}${d.reports.length ? `\n\nlatest report:\n${reportText(d.reports.at(-1))}` : ''}`);
            }
            const row = db.prepare('SELECT * FROM instruments WHERE project_id = ? AND instrument_uuid = ? ORDER BY id DESC LIMIT 1').get(projectId, String(instrument ?? ''));
            if (!row) return `No instrument ${JSON.stringify(instrument)} is saved in this course.`;
            const rep = db.prepare('SELECT report FROM instrument_checks WHERE instrument_id = ? ORDER BY id DESC LIMIT 1').get(row.id);
            return clip(`kind: ${row.kind}\nmanifest:\n${JSON.stringify(JSON.parse(row.manifest), null, 2)}\ncode:\n${row.code}${rep ? `\n\nlatest report:\n${reportText(JSON.parse(rep.report))}` : ''}`);
        },
        async read_topic() {
            return clip(topic());
        },
        async finish({ summary: s }) {
            summary = String(s ?? '').slice(0, 4000);
            return 'Build finished.';
        },
    };

    const stopWith = (reason, message) => {
        // Every draft not saved as it stands is saved now, unchecked.
        for (const d of drafts.values()) {
            const v = versionOf(d);
            // No version (a manifest too deep to hash) is not a saved one: the
            // save below refuses it, and the draft is listed unsaved, with why.
            if (v && v === d.savedVersion) continue;
            try {
                // A draft edited after its submit ends as the new version,
                // unchecked, unless that version was checked already (another
                // draft of the same instrument submitted it): its last report says.
                const row = saveDraft(d);
                // Saving an older version again finds its old row
                // (saveInstrument): the instrument still ends on its newest
                // version, the one `read` gives, and an entry already on that
                // one stays as it is.
                const newest = newestOf(row.instrument_uuid) ?? row;
                const entry = saved.find((s) => s.instrument === row.instrument_uuid);
                if (entry && entry.version === newest.version) continue;
                const info = { name: d.name, instrument: newest.instrument_uuid, version: newest.version, kind: newest.kind, passed: lastPassed(newest.id), submits: Math.max(d.submits, submitted.get(row.instrument_uuid) ?? 0) };
                // A warning about an earlier version's report is not about this one.
                if (entry) { delete entry.unrecorded; Object.assign(entry, info); } else saved.push(info);
            } catch (e) {
                // One entry per instrument: a submitted one keeps the version
                // it saved and says why its draft's last text was not.
                const entry = d.uuid ? saved.find((s) => s.instrument === d.uuid) : null;
                if (entry) entry.unsaved = e.message;
                else saved.push({ name: d.name, kind: d.kind, passed: null, submits: d.submits, unsaved: e.message });
            }
        }
        // Another build may have saved a newer version of an instrument this
        // one saved: each ends on its newest version, the one `read` gives,
        // with that version's verdict. The submit count stays this build's.
        for (const entry of saved) {
            if (!entry.instrument) continue;
            let newest = null;
            try { newest = newestOf(entry.instrument); } catch { /* it keeps the version this build saved */ }
            if (!newest || newest.version === entry.version) continue;
            delete entry.unrecorded;
            Object.assign(entry, { version: newest.version, kind: newest.kind, passed: lastPassed(newest.id) });
        }
        // `cancelled` is the flag the task list reads (tasks.js settle).
        return { status: reason ? 'stopped' : 'finished', reason, message, summary, model: whoIs(start), rounds, instruments: saved, usage: tally.byModel(), ...(reason === 'cancelled' ? { cancelled: true } : {}) };
    };

    /**
     * Run one tool as the loop runs it: `raw` its arguments (JSON text or an
     * object), `images` where render puts its pictures. Resolves to { result,
     * finished }; throws only a stop that ends the build (`buildStop`) or a
     * cancel.
     */
    const call = async (name, raw, images = []) => {
        let finished = false;
        let result;
        const fn = Object.hasOwn(tools, name) ? tools[name] : null;
        if (!fn) result = `No tool named ${JSON.stringify(name)}. Tools: ${Object.keys(tools).join(', ')}.`;
        else {
            let args;
            try {
                const parsed = typeof raw === 'string' && raw ? JSON.parse(raw) : raw;
                args = parsed && typeof parsed === 'object' ? parsed : {};
            } catch (e) { args = null; result = `The arguments were not JSON: ${e.message}`; }
            if (args) {
                try {
                    result = await fn(args, images);
                    if (name === 'finish') finished = true;
                } catch (e) {
                    if (signal?.aborted || e?.buildStop) throw e;
                    // A machine that turns the free tools away (busy,
                    // or a child that could not start) is counted with
                    // the checks that could not run; the instrument's
                    // own failures are tool results.
                    if ((e?.busy || e?.notStarted) && ++checkFailures >= limits.checkFailures) {
                        throw failure('checks', `The machine turned the runs away ${checkFailures} times in this build (last: ${e.message}). Its drafts are saved.`);
                    }
                    result = `That did not work: ${e?.message || e}`;
                }
            }
        }
        return { result, finished };
    };

    return { tools, call, stopWith, topic, round: () => ++rounds, get rounds() { return rounds; } };
}

/**
 * Build instruments for one topic. Resolves to { status: 'finished' |
 * 'stopped', reason?, message?, summary?, model, rounds, instruments,
 * usage }; never throws for a stop it can explain. `caps` overrides
 * BUILD_LIMITS' rounds and tokens. `deps` replaces the runner and the checks'
 * model calls (the gates).
 */
export async function buildInstruments({ projectId, nodeId, signal, emit = () => {}, caps = {}, deps = {} }) {
    const limits = { ...BUILD_LIMITS, ...caps };
    const tally = deps.tally ?? usageTally();
    // A build cancelled before or while its model is picked is cancelled,
    // whatever the pick would have said.
    const cancelledEarly = () => ({ status: 'stopped', reason: 'cancelled', message: 'The build was cancelled.', cancelled: true, model: null, rounds: 0, instruments: [], usage: tally.byModel() });
    if (signal?.aborted) return cancelledEarly();
    const picked = await builderModel({ vision: deps.vision });
    if (signal?.aborted) return cancelledEarly();
    if (picked.refusal) return { status: 'stopped', reason: 'model', message: picked.refusal, model: null, rounds: 0, instruments: [], usage: tally.byModel() };
    const start = picked.settings;
    const pin = (chain) => chain.filter((s) => entryKey(s) === entryKey(start));
    const session = buildSession({ projectId, nodeId, builder: start, limits, tally, signal, emit, deps });
    const { stopWith } = session;
    const msgs = [
        { role: 'system', content: BUILD_GUIDE },
        { role: 'user', content: `Build the practice for this topic.\n\n${session.topic()}` },
    ];

    try {
        for (;;) {
            if (signal?.aborted) return stopWith('cancelled', 'The build was cancelled.');
            if (session.rounds >= limits.rounds) return stopWith('rounds', `The build reached its cap of ${limits.rounds} rounds.`);
            if (tally.total() >= limits.tokens) return stopWith('tokens', `The build reached its cap of ${limits.tokens} tokens.`);
            const rounds = session.round();
            if (rounds === limits.rounds - 1) {
                msgs.push({ role: 'user', content: 'Two rounds are left in this build: submit what is ready and call finish.' });
            }
            // The conversation only grows, pictures included: a model that binds
            // its reasoning to what came before refuses an edited history, and
            // an edit throws the provider's cached prefix away. The token cap
            // bounds what the pictures add.
            let text = '';
            let thinking = '';
            let calls = null;
            let metered = false;
            try {
                for await (const part of streamResponse(msgs, '', [], {
                    job: 'courses', operation: 'instruments', callId: 'instrument.build',
                    tools: BUILD_TOOLS, pick: pin, onUsage: (u, who) => { metered = true; tally.add(u, who); }, signal, think: true,
                })) {
                    if (part?.type === 'content' && part.content) text += part.content;
                    else if (part?.type === 'thinking' && part.content) thinking += part.content;
                    else if (part?.type === 'tool_calls' && Array.isArray(part.calls) && part.calls.length) calls = part.calls;
                }
            } catch (err) {
                // A round that failed once sent still spent: its estimate,
                // unless its tokens were told or it was refused before it was
                // sent (ai.js `notSent`).
                if (!metered && !err?.notSent) tally.charge(msgs, `${thinking}${text}`, start);
                throw err;
            }
            // A connection that reports no tokens is charged its estimate,
            // so the cap still holds (usageTally).
            if (!metered) tally.charge(msgs, `${thinking}${text}${calls ? JSON.stringify(calls) : ''}`, start);
            emit({ round: rounds, tokens: tally.total() });
            // A cancel that came as the round ended still wins.
            if (!calls) return signal?.aborted ? stopWith('cancelled', 'The build was cancelled.') : stopWith(null, null);
            calls.forEach((c, i) => { if (!c.id) c.id = `call_${rounds}_${i}`; });
            msgs.push({
                role: 'assistant',
                content: text.trim() || null,
                tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name || 'unknown', arguments: typeof c.arguments === 'string' && c.arguments ? c.arguments : '{}' } })),
                ...(thinking.trim() ? { reasoning_content: thinking.trim() } : {}),
            });
            const images = [];
            let finished = false;
            for (const c of calls) {
                // A cancel during one tool starts none of the rest.
                if (signal?.aborted) return stopWith('cancelled', 'The build was cancelled.');
                const { result, finished: ended } = await session.call(c.name, c.arguments, images);
                if (ended) finished = true;
                msgs.push({ role: 'tool', tool_call_id: c.id, content: String(result) });
            }
            if (images.length) {
                msgs.push({ role: 'user', content: images.map((i) => `The ${i.theme} theme.`).join(' '), images: images.map(({ mime, base64 }) => ({ mime, base64 })) });
            }
            // A cancel that came during a tool after finish still wins.
            if (finished) return signal?.aborted ? stopWith('cancelled', 'The build was cancelled.') : stopWith(null, null);
        }
    } catch (err) {
        if (signal?.aborted) return stopWith('cancelled', 'The build was cancelled.');
        if (err?.buildStop) return stopWith(err.buildStop, err.message);
        if (err?.modelChanged) return stopWith('model', `The model for course work is no longer ${start.model} (a limit or a change of settings), and a build never finishes on another model. Its drafts are saved.`);
        if (isToolRefusalError(err)) return stopWith('tools', `${start.model} refused the tools this build needs. Its drafts are saved.`);
        return stopWith('error', `The build stopped: ${err?.message || err}. Its drafts are saved.`);
    }
}

/**
 * Start a build as a background task. `origin` says where it was started
 * (tasks.js normalizeOrigin). Returns the task.
 */
export async function startInstrumentBuild({ projectId, nodeId, origin, caps }) {
    const tasks = await import('../tasks.js');
    const info = db.prepare('SELECT n.title, p.name AS projectName, p.color AS projectColor FROM live_nodes n JOIN live_projects p ON p.id = n.project_id WHERE n.id = ? AND n.project_id = ?').get(nodeId, projectId);
    if (!info) throw new Error('No such topic in this course.');
    // One build per topic: an outside agent's (server/agentBuilds.js) holds it too.
    const { agentBuildOpenOn } = await import('../agentBuilds.js');
    if (agentBuildOpenOn(nodeId)) throw new Error('An outside agent is building the practice for this topic right now; start this build when it ends.');
    const { task } = tasks.createTask({
        kind: 'instruments',
        label: info.title,
        projectId, nodeId, projectName: info.projectName, projectColor: info.projectColor,
        dedupeKey: `instruments:${Number(nodeId)}`,
        origin,
        run: ({ emit, signal }) => buildInstruments({ projectId, nodeId, signal, emit, caps }),
    });
    return task;
}
