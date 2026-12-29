/**
 * Which parts of its files a course teaches, changed after it was made.
 *
 *  - The files' maps are built again as creation built them: a PDF's bookmarks
 *    are read from the stored original, everything else from the stored text.
 *  - A part is in the course when a live node's page or character ranges hold
 *    it and `projects.left_out` does not name it. Parts that start on one page
 *    share a `unit`: the ranges cannot tell them apart, so they go together.
 *  - Taking a part out deletes what was built from it alone (Recently deleted
 *    holds it). Anything of the learner's is kept and set to Skipped instead.
 *  - Putting it back restores what taking it out removed, topic by topic: a
 *    phase comes back with the parts wanted now and without the others. A part
 *    no topic teaches gets an empty phase or section that the continuation
 *    writes; a course with no phases gets its topics from one call.
 *  - Each change is one `assistant_edits` row (kind `parts`), so Undo works,
 *    newest first. The row holds the parts it left out as units, which
 *    `left_out`'s titles cannot tell apart where a book repeats one.
 */
import { createHash } from 'node:crypto';
import db, { NOW_ISO } from './database.js';
import { AI_PROMPTS, aiConfigured, aiProvenance } from './ai.js';
import { parseCreationJson } from './agentic.js';
import { EditError } from './assistantEdits.js';
import { promptTitle } from './citations.js';
import { k } from './clientError.js';
import { dropCreationContext, saveCreationContext, saveParts, textMark } from './creationContext.js';
import { structureCall } from './creationCalls.js';
import { shortTopicsWithin } from './courseTime.js';
import { learnerGoal } from './creationStages.js';
import { hasPhaseSql, isWrittenInPhases } from './creationState.js';
import { topicHasState, topicsWithState } from './courseUpdate.js';
import { pdfStructure } from './extract.js';
import { getLanguage, withLearning } from './language.js';
import { logActivity } from './activityLog.js';
import { scheduleNodeSync } from './nodeEmbeddings.js';
import { scheduleSearchWords } from './searchWords.js';
import { partsOf, sourceWords, topicCountFor, topicsFrom } from './shortCourses.js';
import { BY_APP, restore, softDelete } from './softDelete.js';
import { buildSourceMap } from './sourceMap.js';
import { creationSources, hasText, shortBlock, sourceRanges, subtree, titledIds } from './sourceMaterial.js';
import { statementCache } from './statements.js';
import * as tasks from './tasks.js';
import vaultStorage from './vaultStorage.js';

const prep = statementCache();

/** @typedef {{ id: number, title: string, content: string, file_type: string, original_filename: string | null, page_count: number | null, file_hash: string | null }} DocRow */
/** @typedef {{ document_id: number, page_from: number | null, page_to: number | null, char_from: number | null, char_to: number | null }} Range */
/** @typedef {{ id: number, uuid: string, parent_id: number | null, title: string, status: string, notes: string | null, completed_at: string | null,
 *     is_note: number, position: number, generated_by: string | null, deleted_at: unknown, deleted_by: unknown,
 *     ranges: Range[], children: CNode[], cites?: Set<number> }} CNode */
/** @typedef {{ id: number, name: string, description: string | null, summary: string | null, color: string | null, kind: string | null,
 *     left_out: string | null, ai_generating: number, creation_finished: number | null, generated_by: string | null,
 *     content_language: string | null, learning_language: string | null }} ProjectRow */
/** @typedef {{ removed: number[], deletedAt: Record<string, string>, skipped: number[], restored: number[], reopened: Record<string, string>,
 *     created: number[], leftOut: string, out: string[], parts: { added: string[], removed: string[] } }} After */
/** @typedef {Awaited<ReturnType<typeof load>>} Course */
const MAPS_KEPT = 40;
/** @type {Map<number, { mark: string, map: any }>} */
const maps = new Map(); // document id → its map

/** @param {DocRow} doc @param {boolean} flat */
async function mapOf(doc, flat) {
    const mark = `${textMark(doc.content)}${flat ? ':flat' : ''}`;
    const hit = maps.get(doc.id);
    if (hit?.mark === mark) return hit.map;
    /** @type {{ pageCount: number | null, structure?: unknown }} */
    const meta = { pageCount: doc.page_count };
    if (doc.file_type === 'pdf' && doc.file_hash && vaultStorage.exists(doc.file_hash)) {
        meta.structure = await pdfStructure(vaultStorage.readBuffer(doc.file_hash));
    }
    /** @type {any} */
    const map = buildSourceMap({ text: doc.content, kind: doc.file_type, meta, filename: doc.original_filename || doc.title });
    // A course written in one call cites parts it cut itself where a file has no headings.
    if (flat && !map.sections.length) {
        map.sections = partsOf(doc.content, sourceWords(doc.content));
        map.method = 'parts';
    }
    if (maps.size >= MAPS_KEPT) maps.delete(/** @type {number} */ (maps.keys().next().value));
    maps.set(doc.id, { mark, map });
    return map;
}

/** @param {number} id @returns {ProjectRow | undefined} */
const projectRow = (id) => /** @type {ProjectRow | undefined} */ (prep(`SELECT id, name, description, summary, color, kind, left_out, ai_generating, creation_finished,
    generated_by, content_language, learning_language FROM live_projects projects WHERE id = ?`).get(id));
/** @param {ProjectRow} project @returns {string[]} */
const leftTitles = (project) => {
    try {
        const list = JSON.parse(project.left_out ?? '[]');
        return Array.isArray(list) ? list.filter(t => typeof t === 'string') : [];
    } catch { return []; }
};

/** The course's nodes, deleted ones too, each with its ranges. @param {number} projectId */
function readNodes(projectId) {
    const rows = /** @type {CNode[]} */ (prep(`SELECT id, uuid, parent_id, title, status, notes, completed_at, is_note, position, generated_by, deleted_at, deleted_by
        FROM nodes /* with deleted */ WHERE project_id = ? ORDER BY position, id`).all(projectId));
    const nodes = new Map(rows.map(n => [n.id, /** @type {CNode} */ ({ ...n, ranges: [], children: [] })]));
    for (const n of nodes.values()) nodes.get(n.parent_id ?? 0)?.children.push(n);
    for (const r of /** @type {(Range & { node_id: number })[]} */ (prep(`SELECT s.node_id, s.document_id, s.page_from, s.page_to, s.char_from, s.char_to FROM node_sources s
        JOIN nodes /* with deleted */ n ON n.id = s.node_id WHERE n.project_id = ?`).all(projectId))) {
        nodes.get(r.node_id)?.ranges.push(r);
    }
    return nodes;
}

/** Everything the screen and a change are judged from. */
async function load(/** @type {number} */ projectId) {
    const project = projectRow(projectId);
    if (!project) throw new EditError(404, k('Course not found'));
    const flat = !isWrittenInPhases(project) && !prep(`SELECT ${hasPhaseSql('?')}`).pluck().get(projectId);
    const nodes = readNodes(projectId);
    const cited = new Set([...nodes.values()].flatMap(n => n.ranges.map(r => r.document_id)));
    const docs = /** @type {DocRow[]} */ (prep(`SELECT id, title, content, file_type, original_filename, page_count, file_hash
        FROM live_documents documents WHERE project_id = ? AND node_id IS NULL ORDER BY id LIMIT 100`).all(projectId)).filter(hasText);
    const titles = leftTitles(project);
    /** @type {{ d: DocRow, map: any }[]} */
    const read = [];
    for (const d of docs) read.push({ d, map: await mapOf(d, flat) });
    // A file the course cites, or one left out whole (a later upload is neither).
    const held = new Set(read.filter(x => cited.has(x.d.id)).flatMap(x => x.map.sections.map((/** @type {{ title: string }} */ s) => s.title.slice(0, 200))));
    const used = read.filter(({ d, map }) => cited.has(d.id)
        || map.sections.some((/** @type {{ title: string }} */ s) => titles.includes(s.title.slice(0, 200)) && !held.has(s.title.slice(0, 200))));
    const rows = used.map(({ d, map }) => ({ id: String(d.id), title: d.title, file_type: d.file_type, content: d.content, page_count: d.page_count, map }));
    const src = creationSources(rows);
    const docId = (/** @type {number} */ n) => Number(src.docs[n - 1].stagedId);
    const docN = new Map(src.docs.map(doc => [Number(doc.stagedId), doc.n]));

    const leaves = src.sections.filter(s => subtree(src, s.id).length === 1);
    const leafIds = new Set(leaves.map(s => s.id));
    const unitOf = new Map(leaves.map(s => [s.id, s.from != null
        ? `${docId(s.doc)}:p${s.from}` : `${docId(s.doc)}:s${src.docs[s.doc - 1].sectionIds.indexOf(s.id)}`]));
    const under = (/** @type {number} */ id) => subtree(src, id).filter(x => leafIds.has(x));

    /** The leaf parts a node's ranges hold; with none of its own, its parent's. */
    const citedBy = (/** @type {CNode} */ n) => {
        if (n.cites) return n.cites;
        if (!n.ranges.length) {
            const parent = nodes.get(n.parent_id ?? 0);
            /** @returns {Set<number>} */
            const up = () => (parent ? citedBy(parent) : new Set());
            return (n.cites = up());
        }
        n.cites = new Set();
        for (const r of n.ranges) {
            const doc = src.docs[(docN.get(r.document_id) ?? 0) - 1];
            for (const id of doc?.sectionIds ?? []) {
                const s = /** @type {NonNullable<ReturnType<typeof src.byId.get>>} */ (src.byId.get(id));
                const holds = r.page_from != null
                    ? s.from != null && s.from >= r.page_from && (s.to ?? s.from) <= (r.page_to ?? r.page_from)
                    : r.char_from != null && s.start != null && s.start >= r.char_from && (s.end ?? s.start) <= (r.char_to ?? 0);
                if (holds) for (const x of under(id)) n.cites.add(x);
            }
        }
        return n.cites;
    };

    const live = [...nodes.values()].filter(n => !n.deleted_at && !n.is_note);
    const claimed = new Set(live.flatMap(n => [...citedBy(n)]));
    // The topics that teach a part. A phase goes on citing the parts taken out of it.
    const taught = live.filter(n => !topicsOf(n).length && made(n));
    /** @type {Map<string, number[]>} */
    const units = new Map();
    for (const s of leaves) {
        const key = /** @type {string} */ (unitOf.get(s.id));
        units.set(key, [...(units.get(key) ?? []), s.id]);
    }
    const last = changesOf(projectId).at(-1)?.after;
    const known = last && last.leftOut === project.left_out && last.out.every(u => units.has(u));
    const left = new Set(known ? last.out.flatMap(u => /** @type {number[]} */ (units.get(u)))
        : titledIds(src, taught.map(n => [...citedBy(n)]), titles).flatMap(under));
    const on = new Set([...units].filter(([, ids]) => !ids.some(x => left.has(x)) && ids.some(x => claimed.has(x))).map(([key]) => key));
    const matched = new Set(src.sections.map(s => s.title.slice(0, 200)));
    return {
        project, flat, nodes, live, taught, src, rows, docs: used.map(x => x.d), docId, leaves, under, unitOf, units, on, left, citedBy,
        missing: titles.filter(t => !matched.has(t)),
    };
}

/** Why the parts cannot be changed now, or null. */
const lockOf = (/** @type {ProjectRow} */ project) => (project.ai_generating ? 'writing' : project.creation_finished === 0 ? 'unfinished' : null);

/** The course's changes of parts that stand, oldest first. */
/** @param {number} projectId
 * @returns {{ id: number, before: { leftOut: string | null, skipped: Record<string, { status: string, completed_at: string | null }> }, after: After }[]} */
const changesOf = (projectId) => /** @type {{ id: number, before: string, after: string }[]} */ (prep(`SELECT id, before, after FROM assistant_edits
    WHERE kind = 'parts' AND target_id = ? AND undone_at IS NULL ORDER BY id`).all(projectId))
    .map(r => ({ id: r.id, before: JSON.parse(r.before), after: JSON.parse(r.after) }));

/** Whether a course cites parts of files, or leaves some out. No file is read. */
export function hasCourseParts(/** @type {number} */ projectId) {
    return !!prep(`SELECT 1 FROM live_projects p WHERE p.id = ? AND (p.left_out IS NOT NULL OR EXISTS (
        SELECT 1 FROM node_sources s JOIN live_nodes n ON n.id = s.node_id WHERE n.project_id = p.id))`).get(projectId);
}

/** How many of a file's outer parts only hold all the rest (the book's own title over its chapters): no choice, so no row. */
/** @param {Course['src']} src @param {number} doc */
function wrappers(src, doc) {
    const depths = src.sections.filter(s => s.doc === doc).map(s => s.depth);
    let n = 0;
    while (depths.filter(d => d === n).length === 1 && depths.some(d => d > n)) n++;
    return n;
}

export async function courseParts(/** @type {number} */ projectId) {
    const c = await load(projectId);
    const last = changesOf(projectId).at(-1);
    // Topics that stayed when their part was taken out: named on the part.
    const stayed = c.taught.map(n => ({ title: n.title, cites: [...c.citedBy(n)] }))
        .filter(n => n.cites.length && !n.cites.some(x => c.on.has(c.unitOf.get(x) ?? '')));
    return {
        files: c.src.docs.map(doc => {
            const outer = wrappers(c.src, doc.n);
            return {
                documentId: Number(doc.stagedId),
                title: doc.suggested,
                parts: c.src.sections.filter(s => s.doc === doc.n && s.depth >= outer).map(s => (
                    { title: s.title, depth: s.depth - outer, from: s.from, to: s.to, units: [...new Set(c.under(s.id).map(x => c.unitOf.get(x)))],
                        kept: stayed.filter(n => c.under(s.id).some(x => n.cites.includes(x))).map(n => n.title) })),
            };
        }),
        picked: [...c.on],
        missing: c.missing,
        locked: lockOf(c.project),
        ai: aiConfigured(),
        undo: last ? { id: last.id, ...last.after.parts } : null,
    };
}

/** What a topic holds of the learner's beyond the record of where it came from. */
function learnerHolds(/** @type {number} */ projectId) {
    const withState = topicsWithState(projectId, ['node_sources']);
    for (const id of /** @type {number[]} */ (prep(`SELECT f.node_id FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = @p
            AND (f.generated_by IS NULL OR COALESCE(f.review_count, 0) > 0 OR f.last_reviewed IS NOT NULL)
        UNION SELECT r.node_id FROM live_resources r JOIN live_nodes n ON n.id = r.node_id WHERE n.project_id = @p AND (r.generated_by IS NULL OR r.completed)
        UNION SELECT q.node_id FROM live_quizzes q JOIN live_nodes n ON n.id = q.node_id WHERE n.project_id = @p AND q.generated_by IS NULL`)
        .pluck().all({ p: projectId }))) withState.add(id);
    return (/** @type {CNode} */ n) => !!n.is_note || topicHasState(n, withState);
}

/** Whether the app made it, from the files or not: never a topic the learner added. */
const made = (/** @type {CNode} */ n) => n.generated_by != null || n.ranges.length > 0;
const liveKids = (/** @type {CNode} */ n) => n.children.filter(x => !x.deleted_at);
/** @returns {CNode[]} */
const treeOf = (/** @type {CNode} */ n) => [n, ...liveKids(n).flatMap(treeOf)];
const topicsOf = (/** @type {CNode} */ n) => n.children.filter(x => !x.deleted_at && !x.is_note);
const openLeaves = (/** @type {CNode} */ n) => treeOf(n).filter(x => !x.is_note && !topicsOf(x).length && !['completed', 'skipped'].includes(x.status));

/** What the changes that stand took out and no later one put back: when each was removed, and what each skipped topic was. */
function takenOut(/** @type {number} */ projectId) {
    /** @type {Map<number, string>} */
    const removed = new Map();
    /** @type {Map<number, { status: string, completed_at: string | null }>} */
    const skipped = new Map();
    for (const { before, after } of changesOf(projectId)) {
        for (const id of after.restored) removed.delete(id);
        for (const id of Object.keys(after.reopened)) skipped.delete(Number(id));
        for (const id of after.removed) removed.set(id, after.deletedAt[id]);
        for (const id of after.skipped) skipped.set(id, before.skipped[id]);
    }
    return { removed, skipped };
}

/** What comes back when `fits` says which topics are wanted: a phase or section around one comes too. */
/** @param {Course} c @param {Map<number, string>} removed @param {(n: CNode) => boolean} fits */
function comingBack(c, removed, fits) {
    // Deleted by a change of parts, itself or with what it stood in. A delete of the learner's stays.
    /** @returns {boolean} */
    const byUs = (/** @type {CNode} */ n) => {
        if (!n.deleted_at) return false;
        const parent = c.nodes.get(n.parent_id ?? 0);
        const own = n.deleted_by == null ? removed.get(n.id) === n.deleted_at
            : !!parent?.deleted_at && (n.deleted_by === parent.deleted_by || n.deleted_by === `nodes:${parent.uuid}`);
        return own && (!parent?.deleted_at || byUs(parent));
    };
    /** @type {Set<CNode>} */
    const back = new Set();
    /** @type {CNode[]} */
    const topics = [];
    /** @returns {boolean} */
    const wants = (/** @type {CNode} */ n) => {
        const kids = n.children.filter(x => !x.is_note && byUs(x));
        const yes = kids.length ? kids.map(wants).some(Boolean) : fits(n);
        if (yes) back.add(n);
        if (yes && !kids.length) topics.push(n);
        return yes;
    };
    for (const n of c.nodes.values()) if (!n.is_note && !c.nodes.get(n.parent_id ?? 0)?.deleted_at && byUs(n)) wants(n);
    return {
        topics, all: back,
        roots: [...back].filter(n => n.deleted_by == null),
        // Deleted with one that comes back, and not wanted now.
        again: [...back].flatMap(n => n.children.filter(x => !x.is_note && x.deleted_by != null && !back.has(x) && byUs(x))),
    };
}

/** The outermost sections whose every leaf is in `set`; with `rows`, never one that only wraps a whole file. */
/** @param {Course} c @param {Set<number>} set @param {{ rows?: boolean }} [opts] */
function outermost(c, set, { rows = false } = {}) {
    /** @type {number[]} */
    const out = [];
    const inside = new Set();
    for (const s of c.src.sections) {
        if (inside.has(s.id) || (rows && s.depth < wrappers(c.src, s.doc)) || !c.under(s.id).length || !c.under(s.id).every(x => set.has(x))) continue;
        out.push(s.id);
        for (const x of subtree(c.src, s.id)) inside.add(x);
    }
    return out;
}

/** What choosing `picked` would do to the course as it is now. */
/** @param {Course} c @param {unknown} picked */
function judge(c, picked) {
    /** @type {Set<string>} */
    const after = new Set((Array.isArray(picked) ? picked : []).filter(u => c.units.has(u)));
    if (!after.size) throw new EditError(400, k('Keep at least one part.'));
    const leavesOf = (/** @type {Iterable<string>} */ keys) => new Set([...keys].flatMap(u => c.units.get(u) ?? []));
    const removedLeaves = leavesOf([...c.on].filter(u => !after.has(u)));
    const addedLeaves = leavesOf([...after].filter(u => !c.on.has(u)));
    const kept = leavesOf(after);
    const holds = learnerHolds(c.project.id);
    const any = (/** @type {Set<number>} */ cites, /** @type {Set<number>} */ set) => [...cites].some(x => set.has(x));

    // What an earlier change took out and the parts put back now.
    const earlier = takenOut(c.project.id);
    const fits = (/** @type {CNode} */ n) => any(c.citedBy(n), addedLeaves) && [...c.citedBy(n)].every(x => kept.has(x));
    const back = comingBack(c, earlier.removed, fits);
    const reopened = /** @type {{ n: CNode, was: { status: string, completed_at: string | null } }[]} */ ([...earlier.skipped].map(([id, was]) => ({ n: c.nodes.get(id), was }))
        .filter(({ n }) => n && !n.deleted_at && n.status === 'skipped' && fits(n)));

    // What is built from the removed parts alone.
    /** @type {Map<number, boolean>} */
    const gone = new Map();
    const isGone = (/** @type {CNode} */ n) => {
        if (!gone.has(n.id)) {
            const kids = topicsOf(n);
            gone.set(n.id, made(n) && !n.children.some(x => back.all.has(x)) && (kids.length
                ? kids.every(isGone)
                : any(c.citedBy(n), removedLeaves) && !any(c.citedBy(n), kept)));
        }
        return !!gone.get(n.id);
    };
    /** @type {CNode[]} */
    const remove = [];
    /** @type {CNode[]} */
    const skip = [];
    /** @type {CNode[]} */
    const keep = [];
    /** @param {CNode} n */
    const take = (n) => {
        if (!treeOf(n).some(holds)) { remove.push(n); return; }
        const kids = topicsOf(n);
        if (kids.some(x => treeOf(x).some(holds))) { kids.forEach(take); return; }
        skip.push(...openLeaves(n));
        keep.push(...treeOf(n).filter(x => !x.is_note && !topicsOf(x).length));
    };
    for (const n of c.live) {
        const parent = c.nodes.get(n.parent_id ?? 0);
        if (isGone(n) && !(parent && isGone(parent))) take(n);
    }

    // A part some topic teaches is not written again: one that comes back, or one
    // that stayed (it was studied, or teaches a part that was kept).
    const removedNodes = remove.flatMap(treeOf);
    const stays = c.taught.filter(n => !removedNodes.includes(n) && !(n.status === 'skipped' && earlier.skipped.has(n.id)));
    const covered = new Set([...back.topics, ...reopened.map(r => r.n), ...stays].flatMap(n => [...c.citedBy(n)]));
    const toWrite = new Set([...addedLeaves].filter(x => !covered.has(x)));
    const write = outermost(c, toWrite, { rows: true });

    const out = new Set([...c.left, ...removedLeaves].filter(x => !kept.has(x)));
    const leftOut = [...outermost(c, out).map(id => /** @type {string} */ (c.src.byId.get(id)?.title).slice(0, 200)), ...c.missing];

    const count = (/** @type {number[]} */ list) => list.length ? prep(`SELECT COUNT(*) FROM live_flashcards flashcards WHERE node_id IN (${list.map(() => '?').join(',')})`)
        .pluck().get(...list) : 0;
    const summary = {
        add: outermost(c, addedLeaves, { rows: true }).map(id => c.src.byId.get(id)?.title ?? ''),
        write: write.map(id => c.src.byId.get(id)?.title ?? ''),
        back: [...back.topics, ...reopened.map(r => r.n)].map(n => n.title),
        remove: remove.map(n => n.title),
        // A phase or section in that list goes with all its topics.
        removeTopics: remove.map(n => treeOf(n).filter(x => !x.is_note && !topicsOf(x).length).length),
        cards: count(removedNodes.map(n => n.id)),
        keep: keep.map(n => n.title),
        skip: skip.map(n => n.title),
    };
    const stamp = createHash('sha256').update(JSON.stringify([
        summary, [...after].sort(), c.project.left_out, c.live.map(n => [n.id, n.parent_id, n.position, n.status]),
    ])).digest('hex').slice(0, 32);
    const parts = { added: summary.add, removed: outermost(c, removedLeaves, { rows: true }).map(id => c.src.byId.get(id)?.title ?? '') };
    return { summary, stamp, parts, remove, skip, back, reopened, write, toWrite, leftOut, out: [...new Set([...out].map(x => /** @type {string} */ (c.unitOf.get(x))))] };
}

export async function planParts(/** @type {number} */ projectId, /** @type {unknown} */ picked) {
    const c = await load(projectId);
    const { summary, stamp } = judge(c, picked);
    return { ...summary, stamp, ai: aiConfigured() };
}

const addSources = (/** @type {Course} */ c, /** @type {number} */ nodeId, /** @type {number[]} */ ids) => {
    const insert = prep('INSERT INTO node_sources (node_id, document_id, page_from, page_to, char_from, char_to) VALUES (?, ?, ?, ?, ?, ?)');
    for (const r of sourceRanges(c.src, ids, c.docId)) insert.run(nodeId, r.documentId, r.pageFrom, r.pageTo, r.charFrom, r.charTo);
};

/** "5.2 Regression" as the outline names it: the course counts its own parts. */
const unnumbered = (/** @type {string} */ title) => title.replace(/^\s*\d{1,3}(?:(?:\.\d{1,3})+\.?|[.)])\s+(?=\S)/, '');

/** A new node at its parts' place in the reading order among `siblings`. */
/** @param {Pick<Course, 'project' | 'nodes' | 'citedBy'>} c
 * @param {{ parentId: number | null, siblings: CNode[], leaves: number[], title: string, description?: string, provenance: string | null }} at */
function insertNode(c, { parentId, siblings, leaves, title, description = '', provenance }) {
    const first = Math.min(...leaves);
    let at = siblings.findIndex(s => c.citedBy(s).size > 0 && Math.min(...c.citedBy(s)) > first);
    if (at < 0) at = siblings.length;
    const id = Number(prep(`INSERT INTO nodes (project_id, parent_id, title, description, notes, status, is_note, position, generated_by)
        VALUES (?, ?, ?, ?, '', 'not_started', 0, 0, ?)`).run(c.project.id, parentId, title.slice(0, 200), description, provenance).lastInsertRowid);
    const node = /** @type {CNode} */ (/** @type {unknown} */ ({ id, parent_id: parentId, title, status: 'not_started', position: at, ranges: [], children: [], cites: new Set(leaves) }));
    c.nodes.set(id, node);
    c.nodes.get(parentId ?? 0)?.children.push(node);
    siblings.splice(at, 0, node);
    const place = prep(`UPDATE nodes SET position = ?, updated_at = ${NOW_ISO} WHERE id = ? AND position <> ?`);
    siblings.forEach((s, i) => { place.run(i, s.id, i); s.position = i; });
    return node;
}

/** Empty phases and sections for the parts still to write; the continuation fills them. */
/** @param {Course} c @param {number[]} write */
function addOutline(c, write) {
    const provenance = aiProvenance({ job: 'courses' });
    /** @type {number[]} */
    const created = [];
    /** @type {Map<number, number[]>} */
    const parts = new Map(); // node id → the § numbers the continuation writes it from
    const roots = c.live.filter(n => n.parent_id == null).sort((a, b) => a.position - b.position);
    const taught = [...roots]; // before this change
    // The outermost part around this one that is no wrapper and that no two phases share.
    const topOf = (/** @type {NonNullable<ReturnType<typeof c.src.byId.get>>} */ part) => {
        const outer = wrappers(c.src, part.doc);
        const around = c.src.sections.filter(s => s.doc === part.doc && s.depth >= outer && subtree(c.src, s.id).includes(part.id));
        const shared = (/** @type {number} */ id) => {
            const mine = c.under(id);
            return taught.filter(p => mine.some(x => c.citedBy(p).has(x))).length > 1;
        };
        return around.find(s => !shared(s.id)) ?? part;
    };
    const partOf = (/** @type {number} */ id) => /** @type {NonNullable<ReturnType<typeof c.src.byId.get>>} */ (c.src.byId.get(id));
    for (const id of write) {
        const leaves = c.under(id);
        const part = partOf(id);
        const top = topOf(part);
        let phase = roots.find(p => c.under(top.id).some(x => c.citedBy(p).has(x)));
        // Chapters of a part no phase teaches share a phase named after it, a section
        // each: one added later finds its place there too.
        if (!phase && top.id !== id) {
            const together = write.filter(w => topOf(partOf(w)).id === top.id);
            phase = insertNode(c, { parentId: null, siblings: roots, leaves: together.flatMap(c.under), title: unnumbered(top.title), provenance });
            addSources(c, phase.id, together);
            created.push(phase.id);
        }
        if (!phase) {
            phase = insertNode(c, { parentId: null, siblings: roots, leaves, title: unnumbered(part.title), provenance });
            addSources(c, phase.id, [id]);
            parts.set(phase.id, [id]);
            created.push(phase.id);
        } else if (top.id !== id || topicsOf(phase).length) {
            const sections = topicsOf(phase).sort((a, b) => a.position - b.position);
            // Read before the section is added to it.
            const own = c.citedBy(phase);
            const section = insertNode(c, { parentId: phase.id, siblings: sections, leaves, title: unnumbered(part.title), provenance });
            addSources(c, section.id, [id]);
            phase.cites = new Set([...own, ...leaves]);
            parts.set(section.id, [id]);
            parts.set(phase.id, [...phase.cites]);
            created.push(section.id);
        }
    }
    return { created, parts };
}

/** Make a change the preview showed. `stamp` is the preview's. */
export async function applyParts(/** @type {number} */ projectId, /** @type {unknown} */ picked, /** @type {unknown} */ stamp) {
    const c = await load(projectId);
    const locked = lockOf(c.project);
    if (locked) throw new EditError(409, locked === 'writing' ? k('It is being written now.') : k('Finish creating the course first.'), { reason: locked });
    const plan = judge(c, picked);
    if (!stamp || stamp !== plan.stamp) throw new EditError(409, k('This changed since the preview was drawn.'), { preview: { ...plan.summary, stamp: plan.stamp } });
    if (plan.write.length && !aiConfigured()) throw new EditError(409, k('No AI is connected.'), { reason: 'no_ai' });

    /** @type {{ leftOut: string | null, skipped: Record<string, { status: string, completed_at: string | null }> }} */
    const before = { leftOut: c.project.left_out, skipped: {} };
    /** @type {After} */
    const after = { leftOut: JSON.stringify(plan.leftOut), out: plan.out, parts: plan.parts, removed: [], deletedAt: {}, skipped: [], restored: [], reopened: {}, created: [] };
    const deletedAt = prep('SELECT deleted_at FROM nodes /* with deleted */ WHERE id = ?').pluck();
    const setStatus = prep(`UPDATE nodes SET status = ?, completed_at = ?, updated_at = ${NOW_ISO} WHERE id = ?`);
    let editId = 0;
    db.transaction(() => {
        const remove = (/** @type {CNode} */ n) => {
            for (const x of treeOf(n)) x.deleted_at = true;
            softDelete('nodes', n.id);
            after.removed.push(n.id);
            after.deletedAt[n.id] = /** @type {string} */ (deletedAt.get(n.id));
        };
        plan.remove.forEach(remove);
        for (const n of plan.skip) {
            before.skipped[n.id] = { status: n.status, completed_at: n.completed_at ?? null };
            setStatus.run('skipped', null, n.id);
            after.skipped.push(n.id);
        }
        // Parents first, so a topic's section is live when the topic comes back.
        /** @returns {number} */
        const depth = (/** @type {CNode} */ n) => {
            const parent = c.nodes.get(n.parent_id ?? 0);
            return parent ? 1 + depth(parent) : 0;
        };
        for (const n of plan.back.roots.sort((a, b) => depth(a) - depth(b))) {
            if (restore('nodes', n.id).restored) after.restored.push(n.id);
        }
        for (const n of plan.back.all) n.deleted_at = null;
        plan.back.again.forEach(remove);
        for (const { n, was } of plan.reopened) {
            setStatus.run(was.status || 'not_started', was.completed_at ?? null, n.id);
            after.reopened[n.id] = was.status || 'not_started';
        }
        prep(`UPDATE projects SET left_out = ?, updated_at = ${NOW_ISO} WHERE id = ?`).run(after.leftOut, projectId);
        if (plan.write.length && !c.flat) {
            c.live = [...c.nodes.values()].filter(n => !n.deleted_at && !n.is_note);
            const added = addOutline(c, plan.write);
            after.created = added.created;
            if (added.created.length) {
                saveCreationContext(projectId, {
                    name: c.project.name, goal: learnerGoal(/** @type {any} */ (c.project)), asked: '', notes: '',
                    files: c.docs.map((d, i) => ({ documentId: d.id, kind: d.file_type, mark: textMark(d.content), map: c.rows[i].map })),
                });
                for (const [nodeId, ids] of added.parts) saveParts(projectId, nodeId, ids);
                prep('UPDATE projects SET creation_finished = 0 WHERE id = ?').run(projectId);
            }
        }
        editId = Number(prep(`INSERT INTO assistant_edits (kind, target_id, source, before, after, applied_at) VALUES ('parts', ?, NULL, ?, ?, ?)`)
            .run(projectId, JSON.stringify(before), JSON.stringify(after), new Date().toISOString()).lastInsertRowid);
    })();
    const writes = !plan.write.length ? null : c.flat ? 'topics' : after.created.length ? 'outline' : null;
    if (writes === 'topics') writeTopics(c, plan.toWrite, editId);
    scheduleNodeSync();
    scheduleSearchWords();
    logActivity({ area: 'course', event: 'course.parts.changed', projectId });
    return { id: editId, writes };
}

/** A course with no phases: the topics of the parts put back, in one call, as a background task. */
/** @param {Course} c @param {Set<number>} toWrite @param {number} editId */
function writeTopics(c, toWrite, editId) {
    const projectId = c.project.id;
    const rows = /** @type {Course['rows']} */ (c.src.docs.map((doc, i) => {
        const all = /** @type {{ id: number, at: number }[]} */ (doc.sectionIds.map((/** @type {number} */ id, /** @type {number} */ at) => ({ id, at })));
        const sections = all.filter(x => c.under(x.id).every(y => toWrite.has(y)) && c.under(x.id).length);
        return sections.length ? { ...c.rows[i], map: { ...c.rows[i].map, sections: sections.map(x => c.rows[i].map.sections[x.at]) } } : null;
    }).filter(Boolean));
    const src = creationSources(rows);
    for (const doc of src.docs) Object.assign(doc, { picked: true });
    const words = src.docs.reduce((n, d) => n + src.sections.filter(s => s.doc === d.n)
        .reduce((m, s) => m + (s.start != null ? sourceWords(d.text.slice(s.start, s.end ?? d.text.length)) : sourceWords(d.text)), 0), 0);
    const lang = withLearning(getLanguage(c.project.content_language) || getLanguage('en'), getLanguage(c.project.learning_language));
    db.prepare('UPDATE projects SET ai_generating = 1 WHERE id = ?').run(projectId);
    let written = false;
    const done = () => {
        db.prepare('UPDATE projects SET ai_generating = 0 WHERE id = ?').run(projectId);
        // Failed or stopped with nothing written: the course goes back to what it was.
        const rec = /** @type {any} */ (written ? null : db.prepare('SELECT * FROM assistant_edits WHERE id = ? AND undone_at IS NULL').get(editId));
        if (rec) undoParts(rec);
    };
    // tasks.js is not type checked: its defaults would read as the only types.
    const { task } = tasks.createTask(/** @type {any} */ ({
        kind: 'short_course',
        label: 'Short course',
        labelKey: 'Short course',
        projectId,
        projectName: c.project.name.slice(0, 500),
        projectColor: c.project.color || null,
        origin: { surface: 'projects', projectId },
        run: async (/** @type {{ emit: (e: object) => void, signal: AbortSignal }} */ { emit, signal }) => {
            try {
                emit({ phase: 'outline', message: 'Writing the topics…', messageKey: 'Writing the topics…', percent: 10 });
                const sources = shortBlock(src);
                const count = shortTopicsWithin(topicCountFor(words), null);
                /** @type {any} */
                const answered = {};
                const prompt = AI_PROMPTS.short_course(promptTitle(c.project.name), /** @type {any} */ ({ topics: count, proposed: [], fromTopic: false, lang, sources }));
                const text = await structureCall(prompt, /** @type {any} */ ({ signal, label: 'Short course', answered, callId: 'short.parts' }));
                const items = topicsFrom(parseCreationJson(text), { src, proposed: [], shown: sources.shown, most: count });
                if (!items.length) throw new Error('The model wrote no topics for the parts put back.');
                const rec = /** @type {{ after: string, undone_at: string | null } | undefined} */ (db.prepare('SELECT after, undone_at FROM assistant_edits WHERE id = ?').get(editId));
                // Deleted or undone while the call ran: nothing to write into.
                if (!projectRow(projectId) || !rec || rec.undone_at) return { projectId, topics: 0 };
                db.transaction(() => {
                    const nodes = readNodes(projectId);
                    const roots = [...nodes.values()].filter(n => n.parent_id == null && !n.deleted_at && !n.is_note);
                    const fresh = { project: c.project, nodes, citedBy: (/** @type {CNode} */ n) => n.cites ?? c.citedBy(c.nodes.get(n.id) ?? n) };
                    const provenance = aiProvenance({ job: 'courses', answered });
                    const after = JSON.parse(rec.after);
                    for (const item of items) {
                        // The call numbered only the parts it was shown: back to the course's numbers.
                        const ids = /** @type {number[]} */ (item.sections.flatMap((/** @type {number} */ n) => {
                            const s = src.byId.get(n);
                            const same = s && c.src.sections.find(x => c.docId(x.doc) === Number(src.docs[s.doc - 1].stagedId) && x.start === s.start && x.from === s.from && x.title === s.title);
                            return same ? [same.id] : [];
                        }));
                        const node = insertNode(fresh, {
                            parentId: null, siblings: roots, leaves: ids.flatMap(c.under),
                            title: item.title, description: item.description, provenance,
                        });
                        addSources(c, node.id, ids);
                        after.created.push(node.id);
                    }
                    db.prepare('UPDATE assistant_edits SET after = ? WHERE id = ?').run(JSON.stringify(after), editId);
                })();
                written = true;
                scheduleNodeSync();
                scheduleSearchWords();
                emit({ phase: 'done', percent: 100 });
                return { projectId, topics: items.length };
            } finally {
                done();
            }
        },
    }));
    tasks.subscribe(task.id,(/** @type {{ cancelled?: boolean }} */ evt) => { if (evt?.cancelled) done(); });
}

/**
 * Undo one change of parts, keeping whatever the learner has done since to
 * what it wrote or brought back. `{ restored, kept }`, `kept` as titles.
 */
/** @param {{ id: number, target_id: number, before: string, after: string }} rec */
export function undoParts(rec) {
    const before = JSON.parse(rec.before);
    /** @type {After} */
    const after = JSON.parse(rec.after);
    const projectId = rec.target_id;
    const project = projectRow(projectId);
    if (!project) return { gone: true };
    if (project.ai_generating) throw new EditError(409, k('It is being written now.'));
    const changes = changesOf(projectId);
    if (changes.at(-1)?.id !== rec.id) throw new EditError(409, k('Undo the later change first.'));
    const earlier = changes.slice(0, -1);
    /** @type {Set<string>} */
    const kept = new Set();
    let restored = 0;
    db.transaction(() => {
        const deletedAt = prep('SELECT deleted_at FROM nodes /* with deleted */ WHERE id = ?').pluck();
        // First, while what they stand in is live. One restored and deleted again since: that delete is the learner's, and stays.
        for (const id of [...after.removed].reverse()) {
            if (deletedAt.get(id) === after.deletedAt[id] && restore('nodes', id).restored) restored++;
        }
        const nodes = readNodes(projectId);
        const holds = learnerHolds(projectId);
        const liveNode = (/** @type {number} */ id) => { const n = nodes.get(id); return n && !n.deleted_at ? n : null; };
        // An earlier change that removed `root` knows its own deletes by their time: `n` is deleted again for it.
        const forEarlier = (/** @type {CNode} */ n, /** @type {CNode} */ root) => {
            for (const e of earlier) {
                if (!(n.id in e.after.deletedAt) && !(root.id in e.after.deletedAt)) continue;
                if (!e.after.removed.includes(n.id)) e.after.removed.push(n.id);
                e.after.deletedAt[n.id] = /** @type {string} */ (deletedAt.get(n.id));
                prep('UPDATE assistant_edits SET after = ? WHERE id = ?').run(JSON.stringify(e.after), e.id);
            }
        };
        const drop = (/** @type {CNode} */ n, /** @type {CNode} */ root, /** @type {string} */ by = '') => {
            if (treeOf(n).some(x => holds(x) || !made(x))) {
                const kids = topicsOf(n);
                for (const x of kids) drop(x, root, by);
                if (!kids.length) kept.add(n.title);
                return;
            }
            softDelete('nodes', n.id, /** @type {any} */ (by ? { by } : {}));
            for (const x of treeOf(n)) x.deleted_at = true;
            restored++;
            if (!by) forEarlier(n, root);
        };
        for (const id of [...after.created].reverse()) { const n = liveNode(id); if (n) drop(n, n, BY_APP); }
        for (const id of [...after.restored].reverse()) { const n = liveNode(id); if (n) drop(n, n); }
        const status = prep(`UPDATE nodes SET status = ?, completed_at = ?, updated_at = ${NOW_ISO} WHERE id = ?`);
        for (const [id, was] of Object.entries(after.reopened)) {
            const n = liveNode(Number(id));
            if (n?.status === was) { status.run('skipped', null, n.id); restored++; }
            else if (n) kept.add(n.title);
        }
        for (const id of after.skipped) {
            const n = liveNode(id);
            if (!n) continue;
            if (n.status !== 'skipped') { kept.add(n.title); continue; }
            status.run(before.skipped[id].status || 'not_started', before.skipped[id].completed_at, id);
            restored++;
        }
        if (project.left_out === after.leftOut) {
            prep(`UPDATE projects SET left_out = ?, updated_at = ${NOW_ISO} WHERE id = ?`).run(before.leftOut, projectId);
        }
        // Undone before the run that was to write its new parts finished.
        if (project.creation_finished === 0 && after.created.length) {
            prep('UPDATE projects SET creation_finished = 1 WHERE id = ?').run(projectId);
            dropCreationContext(projectId);
        }
        prep('UPDATE assistant_edits SET undone_at = ? WHERE id = ?').run(new Date().toISOString(), rec.id);
    })();
    scheduleNodeSync();
    scheduleSearchWords();
    return { restored: restored ? ['parts'] : [], kept: [...kept] };
}
