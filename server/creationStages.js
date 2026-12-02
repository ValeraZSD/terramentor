// The stages of an AI course creation, each one able to run against a project
// that already exists: plan the phases, write a phase's sections, write a
// section's topics (one batched call per phase, or one call per section), and
// hunt a topic's links. A fresh run (POST /api/ai/create-project) calls them
// in order over an empty project; a continued one (POST
// /api/ai/continue-creation) calls only the ones whose level is missing.
//
// Every stage talks to its run through one context object (`ctx`, built by
// routes/createProject.js): the frame sender, the abort signal, the timing
// tracker, the project, the language and the learner's files, and the counts
// the progress bar and the final `stats` are made of. The frames a stage sends
// are the ones the run screen has always drawn; their indices are the
// positions the nodes are written at, which is also how a reloaded page
// rebuilds the tree (src/components/creation/liveTree.ts).
import db from './database.js';
import { AI_PROMPTS, aiProvenance } from './ai.js';
import { parseCreationJson } from './agentic.js';
import { learnerError } from './clientError.js';
import { structureCall } from './creationCalls.js';
import { BATCH_MAX, BATCH_MIN } from './creationEta.js';
import { COURSE_SIZES, DEFAULT_COURSE_SIZE, keepNew, readCourseSize, sizeFromChoice, titleKey } from './courseSize.js';
import { findResourcesForSubElement, planSectionQueries } from './resourceSearch.js';
import { buildSourceMap } from './sourceMap.js';
import { askFirstLessons, FIRST_LESSON_TOPICS, requestNode } from './feedGen.js';
import {
    coverTopLevel, creationSources, hasSources, phaseBlock, planBlock, sectionRefs, subtree, topicsBlock,
    withoutSourceRefs,
} from './sourceMaterial.js';

let planQueries = planSectionQueries;
let findLinks = findResourcesForSubElement;
/**
 * Gates only: stand in for a section's query plan and a topic's link search
 * (`find(topicTitle, signal, answered)` → links), which reach the web. Null
 * restores both.
 */
export function setLinkSearchForTest(find, plan = null) {
    findLinks = find ? (_n, _c, _e, title, _d, signal, _s, _l, _q, answered) => find(title, signal, answered)
        : findResourcesForSubElement;
    planQueries = find ? (plan || (async () => null)) : planSectionQueries;
}

/** Work units per node of each level and per link: the progress bar's weights. */
export const WORK = { CAT: 10, EL: 5, SE: 3, RES: 1 };

// ---- reading the model's answers --------------------------------------------------

const normalizeWhitespace = (text = '') =>
    String(text ?? '').replace(/\s+/g, ' ').trim();

const truncateWords = (text = '', count = 20) =>
    normalizeWhitespace(text).split(' ').filter(Boolean).slice(0, count).join(' ');

const stripCodeFences = (text = '') =>
    String(text ?? '').replace(/```json/gi, '```').replace(/```/g, '').trim();

export const buildProjectDescription = (summary = '') => {
    const clean = truncateWords(stripCodeFences(summary), 24) || 'AI-generated learning project';
    return clean;
};

export function cleanSummary(text) {
    if (!text || typeof text !== 'string') return '';
    return text
        .replace(/```json?\s*\n?/gi, '')
        .replace(/```/g, '')
        .replace(/\*\*(.*?)\*\*/g, '$1')
        .replace(/\*(.*?)\*/g, '$1')
        .replace(/__(.*?)__/g, '$1')
        .replace(/_(.*?)_/g, '$1')
        .replace(/`(.*?)`/g, '$1')
        .replace(/\[(.*?)\]\(.*?\)/g, '$1')
        .replace(/^#+\s*/gm, '')
        .trim();
}

function validateCategories(data) {
    if (!data) return [];
    const arr = Array.isArray(data) ? data : (data.categories || []);
    if (!Array.isArray(arr)) return [];
    const out = arr
        .filter(c => c && typeof c === 'object' && c.title)
        .map(c => ({
            title: String(c.title).slice(0, 500),
            description: String(c.description || '').slice(0, 10000),
            // The § numbers of the learner's files this part covers, as the
            // model gave them; cleaned against the files by sectionRefs.
            sections: c.sections ?? null,
        }));
    // The parts the model judged front or back matter (sourceMaterial.js
    // planBlock), riding on the list so generateStructure hands it back.
    out.skip = Array.isArray(data) ? null : (data.skip ?? null);
    // How big the plan judged the course (server/courseSize.js).
    out.size = Array.isArray(data) ? null : (data.size ?? null);
    return out;
}

// ---- the size and what is already written -----------------------------------------

/** The ranges this run's course keeps to (server/courseSize.js). */
const shapeOf = (ctx) => COURSE_SIZES[ctx.size] || COURSE_SIZES[DEFAULT_COURSE_SIZE];

/**
 * What the run has written so far, for the calls that must not write it again:
 * each phase's section titles (by phase index) and the keys of every section
 * and topic title.
 */
function soFar(ctx) {
    ctx.outlineSoFar ??= { phases: [], sections: new Set(), topics: new Set() };
    return ctx.outlineSoFar;
}

/** The sections of the phases before `catIdx`, in order, as the prompts list them. */
function earlierSections(ctx, catIdx) {
    return soFar(ctx).phases
        .filter(p => p.index < catIdx)
        .sort((a, b) => a.index - b.index)
        .map(p => ({ phase: p.phase, sections: p.sections }));
}

/**
 * `kept` (a cut of `all`), with the parts of the learner's files that the
 * items left out had cited added to a kept one (the same title, else the
 * neighbour before the cut), so a part the model
 * placed is still some node's source after the cut. Before `sectionRefs`
 * cleans them, a level's refs are whatever the model wrote; they are only
 * concatenated here. Nothing changes without files.
 */
export function keepFiled(src, all, kept) {
    if (!hasSources(src) || !kept.length) return kept;
    const dropped = all.filter(it => !kept.includes(it) && it.sections != null);
    if (!dropped.length) return kept;
    // The shapes `sectionRefs` reads: a list, or "3, 4" / "§3 §4" / 3.
    const refs = (v) => (Array.isArray(v) ? v : v == null ? [] : String(v).split(/[,\s]+/));
    for (const it of dropped) {
        // A repeat's parts go to the kept item of the same title; an item cut
        // for size (always the tail) to the kept item just before it.
        const key = titleKey(it.title);
        const to = kept.find(k => key && titleKey(k.title) === key) || kept[kept.length - 1];
        to.sections = [...refs(to.sections ?? []), ...refs(it.sections)];
    }
    return kept;
}

/**
 * Tell the run about parts of the outline it did not write itself: a continued
 * creation's phases that already have sections, and their topics. The prompts
 * of the phases after them list those sections, and a new section or topic
 * with one of their titles is a repeat.
 */
export function rememberWritten(ctx, catIdx, category, sections, topicsOf = () => []) {
    const memory = soFar(ctx);
    if (sections.length && !memory.phases.some(p => p.index === catIdx)) {
        memory.phases.push({ index: catIdx, phase: category.title, sections: sections.map(s => s.title) });
    }
    for (const s of sections) {
        const k = titleKey(s.title);
        if (k) memory.sections.add(k);
        for (const t of topicsOf(s)) {
            const tk = titleKey(t.title);
            if (tk) memory.topics.add(tk);
        }
    }
}

function validateElements(data) {
    if (!data) return [];
    const arr = Array.isArray(data) ? data : (data.elements || []);
    if (!Array.isArray(arr)) return [];
    return arr
        .filter(e => e && typeof e === 'object' && e.title)
        .map(e => ({
            title: String(e.title).slice(0, 500),
            description: String(e.description || '').slice(0, 10000),
            sections: e.sections ?? null,
        }));
}

function validateSubElements(data) {
    if (!data) return [];
    const arr = Array.isArray(data) ? data : (data.subElements || []);
    if (!Array.isArray(arr)) return [];
    return arr
        .filter(s => s && typeof s === 'object' && s.title)
        .map(s => ({
            title: String(s.title).slice(0, 500),
            description: String(s.description || '').slice(0, 10000),
            sections: s.sections ?? null,
        }));
}

// The § marks of the source block out of every title and description a model
// wrote (sourceMaterial.js withoutSourceRefs); a title left empty keeps its
// original rather than becoming a blank node. Nothing changes without files.
function cleanSourceRefs(items, src) {
    if (!hasSources(src)) return;
    for (const it of items) {
        it.title = withoutSourceRefs(it.title, src) || it.title;
        it.description = withoutSourceRefs(it.description, src);
    }
}

const normalizeTitle = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * Validate one BATCHED sub-element response — every topic of a phase expanded in
 * a single call — into `Map<elementIndex, subElements[]>`.
 *
 * Matching is by normalized title first; whatever is left over is assigned to
 * still-unmatched elements in order, because a model that lightly rewords a
 * title ("Ohm's Law" → "Ohms law basics") still emitted the groups in the order
 * it was given. Anything that can't be placed is simply dropped — the caller
 * falls back to the per-element prompt for elements that came back empty, so a
 * partial batch is a partial saving, never a hole in the tree.
 */
function validateSubElementBatch(data, elements) {
    const out = new Map();
    if (!data) return out;
    const groups = Array.isArray(data) ? data : (data.topics || data.elements || []);
    if (!Array.isArray(groups)) return out;

    const byTitle = new Map(elements.map((e, i) => [normalizeTitle(e.title), i]));
    const leftovers = [];

    for (const g of groups) {
        if (!g || typeof g !== 'object') continue;
        const subs = validateSubElements({ subElements: g.subElements || g.sub_elements || g.children });
        if (subs.length === 0) continue;
        const idx = byTitle.get(normalizeTitle(g.element || g.title || g.topic));
        if (idx != null && !out.has(idx)) out.set(idx, subs);
        else leftovers.push(subs);
    }

    for (let i = 0; i < elements.length && leftovers.length > 0; i++) {
        if (!out.has(i)) out.set(i, leftovers.shift());
    }
    return out;
}

const STRUCTURE_ATTEMPTS = 3;

// Generate → parse → validate one structure phase (categories / elements /
// sub-elements), retrying a couple of times when the model returns unusable
// JSON. Previously each phase was a single shot: a garbled response made the
// matching validate*() return [], silently leaving a category or element with
// no children. A cheap retry (with the temperature nudged up each attempt to
// escape a deterministic bad output) recovers most of those. The common case is
// unchanged — a valid first response returns immediately without extra calls.
// A call that does not answer in time is asked again inside `structureCall`
// (server/creationCalls.js) rather than ending the run. `answered` is filled
// with the model that answered (ai.js), for the stamp on the nodes this call
// writes: with backups on the courses job, one run can be answered by more
// than one model.
async function generateStructure(promptPair, validate, { signal, minItems = 1, label, answered, callId } = {}) {
    let best = [];
    let lastAnswer = '';
    for (let attempt = 0; attempt < STRUCTURE_ATTEMPTS; attempt++) {
        if (signal?.aborted) throw new Error('Cancelled');
        const resp = await structureCall(promptPair, {
            signal, temperature: 0.2 + attempt * 0.15, label, answered, callId,
        });
        lastAnswer = resp;
        const data = validate(parseCreationJson(resp));
        if (data.length > best.length) best = data;
        if (data.length >= minItems) return data;
    }
    // No answer held a single item. What the model last said rides along, so
    // the failure record can show it (outlineError).
    if (best.length === 0) best.lastAnswer = typeof lastAnswer === 'string' ? lastAnswer : '';
    return best;
}

// A level of the outline that no answer filled. Ending the run in an error,
// rather than with `complete`, is what keeps "Project fully created!" off a
// course the model never wrote. The nodes already written stay, and the error
// path gives the project its "AI generation failed" note. The model's last
// answer goes in the failure record (describeFailure's rawResponse).
function outlineError(message, lastAnswer) {
    const err = learnerError(message);
    if (lastAnswer) err.rawResponse = lastAnswer;
    return err;
}

/**
 * The parts this run left empty (`ctx.gaps`, filled by `writeSections` and
 * `writeTopics`), named; the first few by title so the sentence stays short.
 * The build goes on around a gap, so one bad answer costs one part, not the
 * rest of the course; the run then ends in this error rather than `complete`.
 */
export function outlineGapsError(gaps) {
    const named = gaps.slice(0, 4).map(g => g.what).join('; ');
    const more = gaps.length > 4 ? `; and ${gaps.length - 4} more` : '';
    return outlineError(
        `Part of the outline is empty: none of the model's ${STRUCTURE_ATTEMPTS} answers held usable ${named}${more}. Everything else was written.`,
        gaps[gaps.length - 1].lastAnswer,
    );
}

// ---- the learner's files, for a run that continues ----------------------------------

/**
 * The files a project was built from, read again for a run that carries it on.
 *
 * A fresh run holds its files as staged rows with the map read when they were
 * dropped (PDF bookmarks included); once claimed they are the project's
 * documents, and the map is not kept. So the map is built again from the
 * stored text (printed contents or headings, never the bookmarks, which only
 * the original file had), and a node's parts are read back from the page or
 * character ranges its `node_sources` rows recorded: every section that
 * starts inside one, without the ones already under a section taken. The §
 * numbers differ from the first run's, which nothing outside this run ever
 * saw. A project with no documents gets no source blocks, the prompts a run
 * without files sends.
 *
 * Which documents: the ones some node's source rows point at, because a file
 * the learner added to the project later never shaped its outline. Only a run
 * that stopped before it wrote any phase (`beforeOutline`) has no rows to go
 * by; then the project's files are the ones it claimed, nothing else having
 * had the time to arrive.
 */
export function projectSources(projectId, { beforeOutline = false } = {}) {
    const docs = db.prepare(`
        SELECT d.id, d.title, d.content, d.file_type, d.page_count, d.original_filename
        FROM live_documents d
        WHERE d.project_id = ? AND d.node_id IS NULL
          AND (? OR EXISTS (SELECT 1 FROM node_sources s WHERE s.document_id = d.id))
        ORDER BY d.id LIMIT 100
    `).all(projectId, beforeOutline ? 1 : 0);
    const rows = docs.map(d => ({
        id: `doc-${d.id}`,
        title: d.title,
        file_type: d.file_type,
        content: d.content,
        page_count: d.page_count,
        map: buildSourceMap({ text: d.content, kind: d.file_type, meta: { pageCount: d.page_count }, filename: d.original_filename || d.title }),
    }));
    const src = creationSources(rows);
    const docN = new Map(src.docs.map(doc => [Number(doc.stagedId.slice(4)), doc.n]));
    const documentIdOf = (n) => {
        const doc = src.docs[n - 1];
        return doc ? Number(doc.stagedId.slice(4)) : null;
    };
    const rangesOf = db.prepare('SELECT document_id, page_from, page_to, char_from, char_to FROM node_sources WHERE node_id = ?');
    const sectionsOf = (nodeId) => {
        if (!hasSources(src)) return [];
        const hits = new Set();
        for (const r of rangesOf.all(nodeId)) {
            const n = docN.get(r.document_id);
            if (!n) continue;
            for (const id of src.docs[n - 1].sectionIds) {
                const s = src.byId.get(id);
                const inPages = r.page_from != null && s.from != null && s.from >= r.page_from && s.from <= (r.page_to ?? r.page_from);
                const inChars = r.char_from != null && s.start != null && s.start >= r.char_from && s.start < (r.char_to ?? r.char_from + 1);
                if (inPages || inChars) hits.add(id);
            }
        }
        const out = [];
        for (const id of [...hits].sort((a, b) => a - b)) {
            if (!out.some(top => subtree(src, top).includes(id))) out.push(id);
        }
        return out;
    };
    return { src, documentIdOf, sectionsOf };
}

// ---- writing ----------------------------------------------------------------------

const insertNodeStmt = db.prepare(`
    INSERT INTO nodes (project_id, parent_id, title, description, notes, status, is_note, position, generated_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const existingUrlsStmt = db.prepare('SELECT url, position FROM live_resources resources WHERE node_id = ?');
const insertResourceStmt = db.prepare(`
    INSERT INTO resources (node_id, title, url, type, completed, position, generated_by)
    VALUES (?, ?, ?, ?, ?, ?, ?)
`);

/** Write `items` under `parentId` at positions 0…n-1, each with its file ranges; sets `item.id`.
 *  `provenance` is the model that wrote this level, the run's own by default. */
function insertLevel(ctx, parentId, items, provenance = ctx.provenance) {
    db.transaction(() => {
        items.forEach((it, idx) => {
            const result = insertNodeStmt.run(
                ctx.projectId, parentId, it.title, it.description,
                '', 'not_started', 0, idx, provenance
            );
            it.id = result.lastInsertRowid;
            if (hasSources(ctx.src)) ctx.recordSources(it.id, it.sections);
        });
        // NOTE: sibling order is captured by `position` and nothing else.
        // Hard dependency edges between siblings would silently lock topics
        // the learner may already know.
    })();
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const progressOf = (ctx) => Math.round((ctx.work.done / ctx.work.total) * 100);
const checkCancelled = (ctx) => { if (ctx.isCancelled()) throw new Error('Cancelled'); };

/**
 * The phase list, planned in one call. Returns the phases, not yet written:
 * with files, each carries the § numbers it covers, every top-level part that
 * teaches the subject in some phase (one the model left out goes to the phase
 * beside it, one it called front or back matter goes nowhere).
 */
export async function planPhases(ctx, { thinkingText = '' } = {}) {
    const { send, src } = ctx;
    send({
        phase: 'generating_categories',
        message: `Generating category structure for "${ctx.name}"...`,
        messageKey: 'Generating phases…',
    });
    ctx.startCall('phases');
    const answered = {};
    let categories = await generateStructure(
        AI_PROMPTS.generate_categories(ctx.name, ctx.description || 'No description provided', thinkingText.substring(0, 2000), ctx.projectSummary, { lang: ctx.lang, sources: planBlock(src), sizeChoice: ctx.sizeChoice }),
        validateCategories,
        { signal: ctx.signal, minItems: 1, label: 'Phases', answered, callId: 'create.phases' }
    );
    if (categories.length === 0) {
        throw outlineError(
            `None of the model's ${STRUCTURE_ATTEMPTS} answers to the phase plan could be parsed into phases, so the course has no outline. A model that ignores the requested format does this; another model in Settings → AI & Models usually avoids it.`,
            categories.lastAnswer,
        );
    }
    ctx.endCall('phases');
    // The phases and every link of the run carry the model that planned them;
    // sections and topics are stamped by the call that wrote each.
    ctx.provenance = aiProvenance({ job: 'courses', answered });
    // The size the plan judged holds for the whole run; a plan over its own
    // range keeps its first phases (with files, coverTopLevel below places the
    // parts the dropped ones claimed beside their neighbours). A size the
    // learner picked in the form holds over the plan's (courseSize.js).
    ctx.size = sizeFromChoice(ctx.sizeChoice, readCourseSize(categories.size));
    const skipped = categories.skip;
    // Titles lose their part numbers first, so "X §3" and "X §4" are one title.
    cleanSourceRefs(categories, src);
    categories = keepNew(categories, new Set(), shapeOf(ctx).phases[1]);
    ctx.plan = categories.map(c => ({ title: c.title }));
    if (hasSources(src)) {
        const skip = sectionRefs(skipped, src).filter(id => src.byId.get(id).depth === 0);
        const { claims } = coverTopLevel(src, categories.map(c => sectionRefs(c.sections, src)), skip);
        categories.forEach((c, i) => { c.sections = claims[i]; });
    }
    return categories;
}

/** Write planned phases at the top of the project; sets each one's `id`. */
export async function writePhases(ctx, categories) {
    insertLevel(ctx, null, categories);
    await tick();
}

/** One phase's sections: one call, written under the phase. Returns them, each with its `id`. */
export async function writeSections(ctx, catIdx, category) {
    const { send, src } = ctx;
    checkCancelled(ctx);
    send({
        phase: 'generating_elements',
        message: `Generating elements for ${category.title}...`,
        messageKey: 'Generating topics for "{{category}}"…',
        params: { category: category.title },
        currentCategory: category.title,
        categoryIndex: catIdx,
        totalCategories: ctx.counts.categories,
    });

    ctx.startCall('sections');
    const answered = {};
    const shape = shapeOf(ctx);
    const answer = await generateStructure(
        AI_PROMPTS.generate_elements(ctx.name, ctx.projectSummary, category.title, category.description, {
            lang: ctx.lang, sources: phaseBlock(src, category.sections),
            size: ctx.size, plan: ctx.plan, earlier: earlierSections(ctx, catIdx), goal: ctx.description,
        }),
        validateElements,
        { signal: ctx.signal, minItems: 1, label: 'Sections', answered, callId: 'create.sections' }
    );
    ctx.endCall('sections');
    if (answer.length === 0) ctx.gaps.push({ what: `sections for "${category.title}"`, lastAnswer: answer.lastAnswer });
    // A section another phase already has is dropped, and the phase keeps at
    // most its range's top; the rest of the run sees what was kept.
    cleanSourceRefs(answer, src);
    const elements = keepFiled(src, answer, keepNew(answer, soFar(ctx).sections, shape.sections[1]));
    rememberWritten(ctx, catIdx, category, elements);
    elements.forEach(e => { e.sections = sectionRefs(e.sections, src); });
    ctx.tracker.sectionsPlanned(catIdx, elements.length);

    ctx.counts.elements += elements.length;
    ctx.work.done += elements.length * WORK.EL;

    send({
        phase: 'elements_generated',
        categoryIndex: catIdx,
        categoryTitle: category.title,
        currentCategory: category.title,
        elements: elements.map((e, i) => ({
            index: i,
            title: e.title,
            description: e.description,
        })),
        overallProgress: progressOf(ctx),
    });

    insertLevel(ctx, category.id, elements, aiProvenance({ job: 'courses', answered }));
    await tick();
    return elements;
}

/**
 * The topics of several sections of one phase in ONE call, as
 * `Map<index in sections, topics[]>`. A call per section would pay a full round
 * trip (prefill + a possible model warm-up) each, the single biggest fixed cost
 * in the pipeline; a 5-section phase costs one request instead of five. Not
 * tried for one section (nothing to batch) or an unusually wide phase (the
 * answer would risk truncation), and any section it misses gets its own call
 * in `writeTopics`, so quality never depends on the batch landing. Null when
 * not tried; an empty map when tried and nothing could be placed.
 */
export async function batchTopics(ctx, catIdx, category, elements) {
    if (elements.length < BATCH_MIN || elements.length > BATCH_MAX) return null;
    let batchedSubs = new Map();
    const { send, src, signal } = ctx;
    send({
        phase: 'generating_sub_elements',
        message: `Expanding ${elements.length} topics in ${category.title}...`,
        messageKey: 'Expanding "{{title}}"…',
        params: { title: category.title },
        currentCategory: category.title,
        // A continuation that writes only topics sends no generating_elements
        // first: this frame is what tells the screen which phase is in hand.
        categoryIndex: catIdx,
    });
    try {
        const batchPrompt = AI_PROMPTS.generate_sub_elements_batch(
            ctx.name, ctx.projectSummary, ctx.description || '',
            category.title, category.description, elements,
            { lang: ctx.lang, sources: topicsBlock(src, elements), size: ctx.size, earlier: earlierSections(ctx, catIdx) }
        );
        ctx.startCall('topics_batch');
        // A timeout is asked again before the per-topic fallback: one call
        // per topic is several times the wait, and one slow answer is no
        // reason to pay it.
        const answered = {};
        const raw = await structureCall(batchPrompt, { signal, label: 'Batched sub-elements', answered, callId: 'create.topics_batch' });
        ctx.endCall('topics_batch');
        batchedSubs = validateSubElementBatch(parseCreationJson(raw), elements);
        // Each group carries who wrote it to `writeTopics`, which stamps it
        // (and drops repeats, then cuts it to the size's range: cut first, a
        // repeat would cost a fresh topic its place).
        for (const subs of batchedSubs.values()) subs.answered = answered;
    } catch (batchErr) {
        ctx.tracker.abandon();
        if (signal.aborted) throw batchErr;
        console.log('[AI] Batched sub-elements failed, falling back per topic:', batchErr.message);
    }
    // Close the step the client opened above: without it the batch is logged
    // as started and never as finished, and the activity log keeps a spinner
    // running for the rest of the build.
    ctx.tracker.batchTried(catIdx);
    return batchedSubs;
}

/** The frame that closes a batch, said by the caller once it knows where each group lands. */
export function sendBatchDone(ctx, category, batched) {
    ctx.send({
        phase: 'sub_elements_batched',
        currentCategory: category.title,
        batched,
        message: batched > 0
            ? `${category.title}: ${batched} topics expanded`
            : `${category.title}: expanding topics one by one`,
    });
}

/**
 * One section's topics, written under it: the batch's group when it brought
 * one, else a call of their own. `siblings` are the phase's sections, named
 * in that call. Returns the topics, each with its `id`.
 */
export async function writeTopics(ctx, catIdx, elIdx, category, element, siblings, batched = []) {
    const { send, src } = ctx;
    checkCancelled(ctx);
    let subElements = batched;
    let answered = batched.answered || {};
    if (subElements.length === 0) {
        send({
            phase: 'generating_sub_elements',
            message: `Generating sub-elements for ${element.title}...`,
            messageKey: 'Generating details for "{{title}}"…',
            params: { title: element.title },
            currentElement: element.title,
            currentCategory: category.title,
            categoryIndex: catIdx,
            elementIndex: elIdx,
        });

        const allElementTitles = siblings.map(e => e.title).join(', ');
        ctx.startCall('topics');
        answered = {};
        subElements = await generateStructure(
            AI_PROMPTS.generate_sub_elements(ctx.name, ctx.projectSummary, ctx.description || '', category.title, category.description, allElementTitles, element.title, element.description, {
                lang: ctx.lang, sources: topicsBlock(src, [element]), size: ctx.size, earlier: earlierSections(ctx, catIdx),
            }),
            validateSubElements,
            { signal: ctx.signal, minItems: 1, label: 'Sub-elements', answered, callId: 'create.topics_one' }
        );
        ctx.endCall('topics');
        if (subElements.length === 0) ctx.gaps.push({ what: `topics for "${element.title}"`, lastAnswer: subElements.lastAnswer });
    }
    // A topic the course already has is dropped, and a section keeps at most
    // its range's top: the per-section prompt is told the range too, but a
    // count in a prompt is a request, and this is the size held.
    cleanSourceRefs(subElements, src);
    subElements = keepFiled(src, subElements, keepNew(subElements, soFar(ctx).topics, shapeOf(ctx).topics[1]));
    subElements.forEach(s => { s.sections = sectionRefs(s.sections, src); });
    ctx.tracker.topicsPlanned(catIdx, elIdx, subElements.length);

    ctx.counts.subElements += subElements.length;
    ctx.work.done += subElements.length * WORK.SE;

    send({
        phase: 'sub_elements_generated',
        categoryIndex: catIdx,
        elementIndex: elIdx,
        elementTitle: element.title,
        currentCategory: category.title,
        currentElement: element.title,
        subElements: subElements.map((s, i) => ({
            index: i,
            title: s.title,
            description: s.description,
        })),
        overallProgress: progressOf(ctx),
    });

    insertLevel(ctx, element.id, subElements, aiProvenance({ job: 'courses', answered }));
    // Each waits for its link pass until `linkTopic` has run it to the end.
    for (const s of subElements) ctx.pendingLinks.add(s.id);
    ctx.savePending();
    // The course's first topics exist now: their lessons are written while the
    // rest of the course is, so Study works before the creation ends.
    firstLessons(ctx);
    await tick();
    return subElements;
}

/**
 * Ask for the lessons of the topics the course's Study starts on
 * (feedGen.js `askFirstLessons`), as soon as there are any. A continuation
 * calls it before it writes anything, for a course whose topics exist already.
 * Called after every section: once the topics are picked, each call asks for
 * the same ones again, because a request lapses after 30 minutes and on a
 * one-slot local model, shared with the creation, two topics' lessons can take
 * longer. Asking again for a topic already taught costs no call: the writer
 * skips it while the creation runs.
 */
export function firstLessons(ctx) {
    if (ctx.firstLessonIds) {
        for (const id of ctx.firstLessonIds) requestNode(id);
        return;
    }
    // A first section of one topic asks again after the next section.
    const ids = askFirstLessons(ctx.projectId);
    if (ids.length >= FIRST_LESSON_TOPICS) ctx.firstLessonIds = ids;
}

/**
 * One topic's links, and the frame that marks it done in the run's tree.
 *
 * The most expensive stage by far: a web search plus a curation call PER
 * topic, so a 700-topic curriculum spends 700 model round trips on links
 * before the learner has read a word. With `creation_find_resources` off
 * (`ctx.curate`) no search runs and resources are fetched on demand from the
 * node itself (POST /api/ai/nodes/:id/find-resources), paying only for the
 * topic actually studied; the frame is still sent, because it is what moves
 * the tree on.
 *
 * The search queries of a section's topics are planned in one call, made
 * inside the first topic's timed window so the links average (and the time
 * left) includes it. `plan` is that section's: `{ topics, queries }`, where
 * `queries` stays undefined until the first topic plans it and is null when
 * planning failed (each topic then plans its own).
 */
export async function linkTopic(ctx, { catIdx, elIdx, seIdx, category, element }, topic, plan) {
    const { send, signal, curate } = ctx;
    checkCancelled(ctx);
    if (curate) send({
        phase: 'finding_resources',
        message: `Finding resources for ${topic.title}...`,
        messageKey: 'Finding links for "{{title}}"…',
        params: { title: topic.title },
        currentSubElement: topic.title,
        currentElement: element.title,
        currentCategory: category.title,
    });

    let resources = [];
    // The model that picked this topic's links; none when the pick failed and
    // the top search results were kept, which then carry the run's stamp.
    const answered = {};
    try {
        if (curate) {
            ctx.startCall('links');
            if (plan.queries === undefined) {
                plan.queries = await planQueries(element.title, plan.topics, signal, ctx.lang, ctx.name);
            }
            resources = await findLinks(
                ctx.name, category.title, element.title,
                topic.title, topic.description,
                signal, ctx.projectSummary, ctx.lang,
                plan.queries?.[seIdx] ?? null, answered
            );
            // Timed even when it found nothing: a search that comes back
            // empty still cost what it cost.
            if (!signal.aborted) ctx.endCall('links');
        }
    } catch (e) {
        ctx.tracker.abandon();
        console.log(`[Resources] Failed:`, e.message);
    }
    // A search cut off by a cancel did not finish: nothing it brought back is
    // kept and the topic still waits, so the continuation that searches again
    // does not add a second copy of the same links.
    checkCancelled(ctx);
    ctx.tracker.topicDone(catIdx, elIdx);

    // Never a link the topic already has (one the learner added by hand).
    const existing = existingUrlsStmt.all(topic.id);
    const have = new Set(existing.map(r => r.url));
    // After the last one there, whatever gaps deletions left (0 on a fresh run).
    const after = existing.reduce((max, r) => Math.max(max, (r.position ?? -1) + 1), 0);
    resources = resources.filter(r => !have.has(r.url));
    ctx.counts.resources += resources.length;

    if (resources.length > 0) {
        const provenance = answered.model ? aiProvenance({ job: 'courses', answered }) : ctx.provenance;
        db.transaction(() => {
            resources.forEach((r, rIdx) => {
                insertResourceStmt.run(topic.id, r.title, r.url, r.type, 0, after + rIdx, provenance);
            });
        })();
    }

    ctx.work.done += resources.length * WORK.RES;
    ctx.pendingLinks.delete(topic.id);
    ctx.savePending();

    // The client keys its live tree off these coordinates — without them a
    // leaf never leaves "pending", so the finished project reported "4 / 94
    // cards" (only the phases) no matter how much had really been written.
    send({
        phase: 'resources_saved',
        nodeId: topic.id,
        nodeTitle: topic.title,
        categoryIndex: catIdx,
        elementIndex: elIdx,
        subElementIndex: seIdx,
        currentCategory: category.title,
        currentElement: element.title,
        currentSubElement: topic.title,
        // With resource hunting off no search ran, so this event exists only
        // to advance the tree — the client must not log a "resources
        // checked" row per leaf.
        curated: curate,
        resourceCount: resources.length,
        totalResources: ctx.counts.resources,
        overallProgress: progressOf(ctx),
    });

    await tick();
}
