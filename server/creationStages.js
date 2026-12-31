// The stages of an AI course creation, each able to run against an existing
// project: plan the phases, write a phase's sections, write a section's topics
// (batched per phase, or per section), hunt a topic's links. A fresh run calls
// them in order; a continued one (POST /api/ai/continue-creation) calls only
// those whose level is missing.
// Every stage talks to its run through `ctx` (built by
// routes/createProject.js). Frame indices are the positions nodes are written
// at; a reloaded page rebuilds the tree from them
// (src/components/creation/liveTree.ts).
import db from './database.js';
import { AI_PROMPTS, aiProvenance } from './ai.js';
import { parseCreationJson } from './agentic.js';
import { learnerError } from './clientError.js';
import { structureCall } from './creationCalls.js';
import { textMark } from './creationContext.js';
import { BATCH_MAX, BATCH_MIN } from './creationEta.js';
import { COURSE_SIZES, DEFAULT_COURSE_SIZE, keepNew, readCourseSize, titleKey } from './courseSize.js';
import { rangesWithin, sizeByDate } from './courseTime.js';
import { findResourcesForSubElement, planSectionQueries } from './resourceSearch.js';
import { buildSourceMap, mapOnText } from './sourceMap.js';
import { askFirstLessons, FIRST_LESSON_TOPICS, requestNode } from './feedGen.js';
import { onlyParts, partsLeft } from './fileParts.js';
import {
    coverTopLevel, creationSources, hasSources, leftOutTitles, phaseBlock, planBlock, sectionRefs, subtree, taughtRefs, topicsBlock,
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

/**
 * What the learner wants from a course, from its row. A course made with no
 * goal stores its name there, then the first words of its summary: neither is
 * something they asked for, so it reads as none, as it did to the first run.
 * `oldName`: the name such a course had, when it was renamed since. `saved`:
 * the goal its first run read, which stays one when the summary repeats it, as
 * does a description that `generated_by` does not name as the model's.
 */
export function learnerGoal({ name = '', description = '', summary = '', oldName = '', saved = '', generated_by = null } = {}) {
    const text = String(description || '').trim();
    if (text && text === saved) return text;
    const isName = (n) => text.toLowerCase() === String(n || '').trim().toLowerCase();
    if (!text || isName(name) || isName(oldName)) return '';
    if (!summary || text !== buildProjectDescription(summary)) return text;
    let written;
    try { written = JSON.parse(generated_by ?? 'null')?.fields; } catch { /* no stamp to read */ }
    return Array.isArray(written) && !written.includes('description') ? text : '';
}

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
            // The § numbers as the model gave them; sectionRefs cleans them
            // against the files.
            sections: c.sections ?? null,
        }));
    // Parts the model judged front or back matter (planBlock); rides on the
    // list through generateStructure.
    out.skip = Array.isArray(data) ? null : (data.skip ?? null);
    // Parts the goal does not ask for (planBlock), the same way.
    out.leftOut = Array.isArray(data) ? null : (data.left_out ?? null);
    // Parts it could as well have put on the other side.
    out.unsure = Array.isArray(data) ? null : (data.unsure ?? null);
    // How big the plan judged the course (server/courseSize.js).
    out.size = Array.isArray(data) ? null : (data.size ?? null);
    return out;
}

/** The ranges this run's course keeps to (server/courseSize.js), cut to its date when it has one (courseTime.js). */
function shapeOf(ctx) {
    const size = COURSE_SIZES[ctx.size] ? ctx.size : DEFAULT_COURSE_SIZE;
    return ctx.time ? rangesWithin(size, ctx.time.fit, ctx.phasesMade) : COURSE_SIZES[size];
}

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
 * `kept` (a cut of `all`), with the § refs of the dropped items added to a kept
 * one (same title, else the neighbour before the cut), so a placed part still
 * has a source after the cut. Refs are only concatenated here; sectionRefs
 * cleans them later. No-op without files.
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
 * Records outline parts the run did not write itself (a continued creation's
 * existing sections and topics), so a new section or topic with one of their
 * titles counts as a repeat.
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

// Strips § marks from titles and descriptions (withoutSourceRefs); a title left
// empty keeps its original. No-op without files.
function cleanSourceRefs(items, src) {
    if (!hasSources(src)) return;
    for (const it of items) {
        it.title = withoutSourceRefs(it.title, src) || it.title;
        it.description = withoutSourceRefs(it.description, src);
    }
}

/** A section title without its spacing and punctuation, in any script; a mark that is all of a difference ("C++", "C#") stays. */
const normalizeTitle = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}+#]+/gu, '');

/**
 * Validate one BATCHED sub-element response into `Map<elementIndex,
 * subElements[]>`.
 *
 * A group goes to the section it names; of two sections with one title, to the
 * next one free. A title the model reworded names none, and is placed by order
 * only where the order settles it: a group for every section, each named one in
 * its own place, or as many such groups as sections left, with the whole answer
 * then in section order. Anything else is dropped, never guessed: the caller
 * asks again for each section that came back empty.
 */
export function validateSubElementBatch(data, elements) {
    const out = new Map();
    if (!data) return out;
    const groups = Array.isArray(data) ? data : (data.topics || data.elements || []);
    if (!Array.isArray(groups)) return out;

    const byTitle = new Map();
    elements.forEach((e, i) => {
        const key = normalizeTitle(e.title);
        if (key) byTitle.set(key, [...(byTitle.get(key) ?? []), i]);
    });
    const unnamed = [];
    const placed = [];

    groups.forEach((g, at) => {
        if (!g || typeof g !== 'object') return;
        const subs = validateSubElements({ subElements: g.subElements || g.sub_elements || g.children });
        if (subs.length === 0) return;
        const named = byTitle.get(normalizeTitle(g.element || g.title || g.topic));
        if (!named) { unnamed.push({ at, subs }); return; }
        const idx = named.find(i => !out.has(i));
        if (idx === undefined) return;
        out.set(idx, subs);
        placed.push({ at, idx });
    });

    const free = elements.map((_, i) => i).filter(i => !out.has(i));
    let byOrder = [];
    if (groups.length === elements.length && placed.every(p => p.at === p.idx)) {
        byOrder = unnamed.map(u => ({ ...u, idx: u.at }));
    } else if (unnamed.length === free.length) {
        byOrder = unnamed.map((u, n) => ({ ...u, idx: free[n] }));
        const answer = [...placed, ...byOrder].sort((a, b) => a.at - b.at);
        if (answer.some((g, i) => i > 0 && g.idx < answer[i - 1].idx)) byOrder = [];
    }
    for (const { idx, subs } of byOrder) if (!out.has(idx)) out.set(idx, subs);
    return out;
}

const STRUCTURE_ATTEMPTS = 3;

// Generate → parse → validate one structure phase, retrying with the temperature
// nudged up each attempt when the JSON is unusable. A call that times out is
// asked again inside `structureCall` (creationCalls.js). `answered` is filled
// with the model that answered, for the stamp on the nodes this call writes:
// with backups on the courses job, one run can be answered by several models.
async function generateStructure(promptPair, validate, { signal, minItems = 1, label, answered, callId } = {}) {
    let best = [];
    let lastAnswer = '';
    // A reply cut off at the length limit is asked for once more, not twice: it
    // is the longest reply there is to pay for.
    let cut = null;
    for (let attempt = 0; attempt < STRUCTURE_ATTEMPTS; attempt++) {
        if (signal?.aborted) throw new Error('Cancelled');
        let resp;
        try {
            resp = await structureCall(promptPair, {
                signal, temperature: 0.2 + attempt * 0.15, label, answered, callId,
            });
        } catch (err) {
            if (!err?.cutShort) throw err;
            lastAnswer = err.rawResponse;
            if (cut) break;
            cut = err;
            continue;
        }
        lastAnswer = resp;
        cut = null;
        const data = validate(parseCreationJson(resp));
        if (data.length > best.length) best = data;
        if (data.length >= minItems) return data;
    }
    // No answer held a single item. What the model last said rides along, so
    // the failure record can show it (outlineError).
    if (best.length === 0) Object.assign(best, { lastAnswer: typeof lastAnswer === 'string' ? lastAnswer : '', cut });
    return best;
}

// A level of the outline that no answer filled ends the run in an error, not
// `complete`, so "Course fully created!" stays off a course the model never
// wrote. Written nodes stay. The last answer goes in the failure record
// (describeFailure's rawResponse).
function outlineError(message, lastAnswer) {
    const err = learnerError(message);
    if (lastAnswer) err.rawResponse = lastAnswer;
    return err;
}

/**
 * The parts this run left empty (`ctx.gaps`), named; the first four by title.
 * The build goes on around a gap, then the run ends in this error rather than
 * `complete`.
 */
export function outlineGapsError(gaps) {
    // Every one of them for the same reason: that is the one to say.
    if (gaps.every(g => g.cut)) return gaps[gaps.length - 1].cut;
    const named = gaps.slice(0, 4).map(g => g.what).join('; ');
    const more = gaps.length > 4 ? `; and ${gaps.length - 4} more` : '';
    return outlineError(
        `Part of the outline is empty: none of the model's ${STRUCTURE_ATTEMPTS} answers held usable ${named}${more}. Everything else was written.`,
        gaps[gaps.length - 1].lastAnswer,
    );
}

/**
 * The files a project was built from, read again for a run that continues it.
 *
 * `kept` is what the stopped run left (creationContext.js): the maps the files
 * had when they were dropped and the parts each node was given, so every §
 * number means what it meant to that run (`asBefore` in the answer). It holds
 * while every file is there with the text it had, or with the same pages.
 *
 * Else the map is rebuilt from the stored text (printed contents or headings,
 * never PDF bookmarks). A node's parts are read back from the page or character
 * ranges in its `node_sources` rows: every section that starts inside one,
 * minus those already under a section taken. § numbers may differ from the
 * first run's. No documents means no source blocks.
 *
 * Documents then: those some node's source rows point at (a file added later
 * never shaped the outline). A run that stopped `beforeOutline` has no rows, so
 * it uses all the project's files.
 */
export function projectSources(projectId, { beforeOutline = false, kept = null } = {}) {
    const before = keptSources(projectId, kept);
    if (before) return before;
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
    return { src, documentIdOf, sectionsOf: (nodeId) => partsInRanges(src, docN, nodeId), asBefore: false };
}

const rangesOfStmt = db.prepare('SELECT document_id, page_from, page_to, char_from, char_to FROM node_sources WHERE node_id = ?');

/** The parts of `src` a node's stored ranges start in; `docN`: a document's number in `src`. */
function partsInRanges(src, docN, nodeId) {
    if (!hasSources(src)) return [];
    const hits = new Set();
    for (const r of rangesOfStmt.all(nodeId)) {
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
}

/** The files as the stopped run saw them, or null when it left no maps, or a file is gone or changed past its pages. */
function keptSources(projectId, kept) {
    if (!kept?.files.length) return null;
    const docOf = db.prepare('SELECT id, title, content, page_count FROM live_documents WHERE id = ? AND project_id = ? AND node_id IS NULL');
    const rows = [];
    for (const file of kept.files) {
        // No text then, so no number then: text recovered since would move the others.
        if (!file.mark) continue;
        const d = docOf.get(file.documentId, projectId);
        if (!d || !Array.isArray(file.map?.sections)) return null;
        const map = textMark(d.content) === file.mark ? file.map : mapOnText(file.map, d.content, file.kind);
        if (!map) return null;
        rows.push({ id: String(d.id), title: d.title, file_type: file.kind, content: d.content, page_count: d.page_count, map });
    }
    const src = creationSources(rows);
    const docN = new Map(src.docs.map(doc => [Number(doc.stagedId), doc.n]));
    return {
        src,
        documentIdOf: (n) => (src.docs[n - 1] ? Number(src.docs[n - 1].stagedId) : null),
        // A node with no kept parts was written by a run that could not use these maps, or on another copy.
        sectionsOf: (nodeId) => kept.parts[nodeId]?.filter(id => src.byId.has(id)) ?? partsInRanges(src, docN, nodeId),
        asBefore: true,
    };
}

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
        // Sibling order is `position` only; hard dependency edges would lock
        // topics the learner may already know.
    })();
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const progressOf = (ctx) => Math.round((ctx.work.done / ctx.work.total) * 100);
const checkCancelled = (ctx) => { if (ctx.isCancelled()) throw new Error('Cancelled'); };

/**
 * Plans the phases in one call; returns them unwritten. With files, each
 * carries its § numbers: every teaching top-level part lands in a phase (a
 * left-out one goes to the neighbouring phase, front or back matter nowhere).
 * Parts the plan is unsure of are put to the learner (`ctx.choose`).
 */
export async function planPhases(ctx, { thinkingText = '' } = {}) {
    const { send, src } = ctx;
    send({
        phase: 'generating_categories',
        message: `Generating category structure for "${ctx.name}"...`,
        messageKey: 'Planning the phases…',
    });
    ctx.startCall('phases');
    const answered = {};
    let categories = await generateStructure(
        AI_PROMPTS.generate_categories(ctx.name, ctx.description || 'No description provided', thinkingText.substring(0, 2000), ctx.projectSummary, { lang: ctx.lang, sources: planBlock(src, { asked: ctx.asked }), sizeChoice: ctx.sizeChoice, time: ctx.time }),
        validateCategories,
        { signal: ctx.signal, minItems: 1, label: 'Phases', answered, callId: 'create.phases' }
    );
    if (categories.cut) throw categories.cut;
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
    // The plan's size holds for the whole run; a plan over its range keeps its
    // first phases (coverTopLevel re-homes the dropped ones' parts). A size
    // picked in the form wins (courseSize.js), and one too big for the course's
    // date gives way to the largest that fits (courseTime.js).
    ctx.size = sizeByDate(ctx.sizeChoice, readCourseSize(categories.size), ctx.time);
    const { skip: skipped, leftOut, unsure } = categories;
    // Titles lose their part numbers first, so "X §3" and "X §4" are one title.
    cleanSourceRefs(categories, src);
    categories = keepNew(categories, new Set(), shapeOf(ctx).phases[1]);
    ctx.plan = categories.map(c => ({ title: c.title }));
    if (hasSources(src)) {
        const skip = sectionRefs(skipped, src).filter(id => src.byId.get(id).depth === 0);
        const { claims, leftOut: out } = coverTopLevel(src, categories.map(c => sectionRefs(c.sections, src)), skip,
            ctx.asked ? sectionRefs(leftOut, src) : []);
        const chosen = ctx.asked ? await ctx.choose?.(src, claims.flat(), out.length ? sectionRefs(unsure, src) : []) : null;
        if (chosen) {
            // Planned again from the learner's parts alone. A topic keeps the
            // numbers they have in the whole files, as a continuation reads them.
            const { recordSources } = ctx;
            const only = ctx.src = onlyParts(src, chosen);
            ctx.recordSources = (id, refs) => recordSources(id, refs?.map(x => only.byId.get(x).was));
            ctx.asked = '';
            const planned = await planPhases(ctx);
            ctx.leftOut = leftOutTitles(src, partsLeft(src, chosen, skip));
            return planned;
        }
        categories.forEach((c, i) => { c.sections = claims[i]; });
        ctx.leftOut = leftOutTitles(src, out);
        if (out.length) ctx.taught = claims.flat();
    }
    return categories;
}

const leftOutStmt = db.prepare('UPDATE projects SET left_out = ? WHERE id = ?');

/** Write planned phases at the top of the project, and what they leave out of the files; sets each one's `id`. */
export async function writePhases(ctx, categories) {
    // Together: the run that continues this one reads the phases as narrowed by the list.
    db.transaction(() => {
        insertLevel(ctx, null, categories);
        leftOutStmt.run(ctx.leftOut?.length ? JSON.stringify(ctx.leftOut) : null, ctx.projectId);
    })();
    await tick();
}

/** One phase's sections: one call, written under the phase. Returns them, each with its `id`. */
export async function writeSections(ctx, catIdx, category) {
    const { send, src } = ctx;
    checkCancelled(ctx);
    send({
        phase: 'generating_elements',
        message: `Writing the sections of ${category.title}...`,
        messageKey: 'Writing the sections of “{{title}}”…',
        params: { title: category.title },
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
            size: shape, plan: ctx.plan, earlier: earlierSections(ctx, catIdx), goal: ctx.description,
        }),
        validateElements,
        { signal: ctx.signal, minItems: 1, label: 'Sections', answered, callId: 'create.sections' }
    );
    ctx.endCall('sections');
    if (answer.length === 0) ctx.gaps.push({ what: `sections for "${category.title}"`, lastAnswer: answer.lastAnswer, cut: answer.cut });
    // A section another phase already has is dropped, and the phase keeps at
    // most its range's top; the rest of the run sees what was kept.
    cleanSourceRefs(answer, src);
    const elements = keepFiled(src, answer, keepNew(answer, soFar(ctx).sections, shape.sections[1]));
    rememberWritten(ctx, catIdx, category, elements);
    elements.forEach(e => { e.sections = taughtRefs(src, sectionRefs(e.sections, src), ctx.taught); });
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
 * The topics of several sections of one phase in ONE call, as `Map<index in
 * sections, topics[]>`, saving a round trip per section. Not tried for one
 * section or an unusually wide phase (truncation risk); any section it misses
 * gets its own call in `writeTopics`. Null when not tried; an empty map when
 * nothing could be placed. `written`: the phase's sections that have topics
 * already (`{ title, topics: title[] }`), named so they are not written again.
 */
export async function batchTopics(ctx, catIdx, category, elements, written = []) {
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
            { lang: ctx.lang, sources: topicsBlock(src, elements), size: shapeOf(ctx), earlier: earlierSections(ctx, catIdx), written }
        );
        ctx.startCall('topics_batch');
        // A timeout is asked again before the per-topic fallback, which costs
        // several times the wait.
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
    // Close the step the client opened above, so the activity log does not keep
    // a spinner running.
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
        ...(batched > 0
            ? { messageKey: '{{label}}: topics for {{count}} sections', params: { label: category.title, count: batched } }
            : { messageKey: 'Writing topics section by section…' }),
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
            message: `Writing the topics of ${element.title}...`,
            messageKey: 'Writing the topics of “{{title}}”…',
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
                lang: ctx.lang, sources: topicsBlock(src, [element]), size: shapeOf(ctx), earlier: earlierSections(ctx, catIdx),
            }),
            validateSubElements,
            { signal: ctx.signal, minItems: 1, label: 'Sub-elements', answered, callId: 'create.topics_one' }
        );
        ctx.endCall('topics');
        if (subElements.length === 0) ctx.gaps.push({ what: `topics for "${element.title}"`, lastAnswer: subElements.lastAnswer, cut: subElements.cut });
    }
    // A topic the course already has is dropped, and a section keeps at most
    // its range's top: a count in a prompt is only a request, this holds the
    // size.
    cleanSourceRefs(subElements, src);
    subElements = keepFiled(src, subElements, keepNew(subElements, soFar(ctx).topics, shapeOf(ctx).topics[1]));
    subElements.forEach(s => { s.sections = taughtRefs(src, sectionRefs(s.sections, src), ctx.taught); });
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
 * Asks for the lessons of the topics Study starts on (feedGen.js
 * `askFirstLessons`), as soon as there are any. Called after every section, and
 * by a continuation before it writes anything. Asked again each time because a
 * request lapses after 30 minutes, which two lessons on a one-slot local model
 * shared with the creation can exceed. A topic already taught costs no call.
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
 * The costliest stage: a web search plus a curation call per topic. With
 * `creation_find_resources` off (`ctx.curate`) no search runs and links are
 * fetched on demand (POST /api/ai/nodes/:id/find-resources); the frame is still
 * sent because it moves the tree on.
 *
 * A section's search queries are planned in one call, inside the first topic's
 * timed window. `plan` is `{ topics, queries }`: `queries` is undefined until
 * the first topic plans it, and null when planning failed (each topic then
 * plans its own).
 */
export async function linkTopic(ctx, { catIdx, elIdx, seIdx, category, element }, topic, plan) {
    const { send, signal, curate } = ctx;
    checkCancelled(ctx);
    if (curate) send({
        phase: 'finding_resources',
        message: `Finding resources for ${topic.title}...`,
        messageKey: 'Finding links for "{{title}}"…',
        params: { title: topic.title },
        categoryIndex: catIdx,
        elementIndex: elIdx,
        subElementIndex: seIdx,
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
                plan.queries = await planQueries(element.title, plan.topics, signal, ctx.lang, ctx.name, ctx.description);
            }
            resources = await findLinks(
                ctx.name, category.title, element.title,
                topic.title, topic.description,
                signal, ctx.description, ctx.lang,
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

    // The client keys its live tree off these coordinates; without them a leaf
    // never leaves "pending".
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
        // With resource hunting off no search ran; the client must not log a
        // "resources checked" row per leaf.
        curated: curate,
        resourceCount: resources.length,
        totalResources: ctx.counts.resources,
        overallProgress: progressOf(ctx),
    });

    await tick();
}
