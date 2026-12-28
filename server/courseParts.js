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
 *  - Putting it back restores what taking it out removed. A part never written
 *    gets an empty phase or section that the continuation writes; a course
 *    with no phases gets its topics from one call.
 *  - Each change is one `assistant_edits` row (kind `parts`), so Undo works.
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
/** @typedef {{ id: number, parent_id: number | null, title: string, status: string, notes: string | null, completed_at: string | null,
 *     is_note: number, position: number, generated_by: string | null, deleted_at: unknown, deleted_by: unknown,
 *     ranges: Range[], children: CNode[], cites?: Set<number> }} CNode */
/** @typedef {{ id: number, name: string, description: string | null, summary: string | null, color: string | null, kind: string | null,
 *     left_out: string | null, ai_generating: number, creation_finished: number | null, generated_by: string | null,
 *     content_language: string | null, learning_language: string | null }} ProjectRow */
/** @typedef {{ removed: number[], deletedAt: Record<string, string>, skipped: number[], restored: number[], reopened: number[],
 *     created: number[], leftOut: string }} After */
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
    const rows = /** @type {CNode[]} */ (prep(`SELECT id, parent_id, title, status, notes, completed_at, is_note, position, generated_by, deleted_at, deleted_by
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
    const claims = live.map(n => [...citedBy(n)]);
    const left = new Set(titledIds(src, claims, titles).flatMap(under));
    /** @type {Map<string, number[]>} */
    const units = new Map();
    for (const s of leaves) {
        const key = /** @type {string} */ (unitOf.get(s.id));
        units.set(key, [...(units.get(key) ?? []), s.id]);
    }
    const on = new Set([...units].filter(([, ids]) => !ids.some(x => left.has(x)) && ids.some(x => claimed.has(x))).map(([key]) => key));
    const matched = new Set(src.sections.map(s => s.title.slice(0, 200)));
    return {
        project, flat, nodes, live, src, rows, docs: used.map(x => x.d), docId, leaves, under, unitOf, units, on, left, citedBy,
        missing: titles.filter(t => !matched.has(t)),
    };
}

/** Why the parts cannot be changed now, or null. */
const lockOf = (/** @type {ProjectRow} */ project) => (project.ai_generating ? 'writing' : project.creation_finished === 0 ? 'unfinished' : null);

const lastEdit = (/** @type {number} */ projectId) => /** @type {number | undefined} */ (prep(`SELECT id FROM assistant_edits WHERE kind = 'parts' AND target_id = ? AND undone_at IS NULL
    ORDER BY id DESC LIMIT 1`).pluck().get(projectId)) ?? null;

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
    return {
        files: c.src.docs.map(doc => {
            const outer = wrappers(c.src, doc.n);
            return {
                documentId: Number(doc.stagedId),
                title: doc.suggested,
                parts: c.src.sections.filter(s => s.doc === doc.n && s.depth >= outer).map(s => (
                    { title: s.title, depth: s.depth - outer, from: s.from, to: s.to, units: [...new Set(c.under(s.id).map(x => c.unitOf.get(x)))] })),
            };
        }),
        picked: [...c.on],
        missing: c.missing,
        locked: lockOf(c.project),
        ai: aiConfigured(),
        undo: lastEdit(projectId),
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

const liveKids = (/** @type {CNode} */ n) => n.children.filter(x => !x.deleted_at);
/** @returns {CNode[]} */
const treeOf = (/** @type {CNode} */ n) => [n, ...liveKids(n).flatMap(treeOf)];
const topicsOf = (/** @type {CNode} */ n) => n.children.filter(x => !x.deleted_at && !x.is_note);
const openLeaves = (/** @type {CNode} */ n) => treeOf(n).filter(x => !x.is_note && !topicsOf(x).length && !['completed', 'skipped'].includes(x.status));

/** The nodes ids the last parts changes removed or skipped, with what each was. */
function takenOut(/** @type {number} */ projectId) {
    /** @type {Set<number>} */
    const removed = new Set();
    /** @type {Map<number, { status: string, completed_at: string | null } | undefined>} */
    const skipped = new Map();
    for (const rec of /** @type {{ before: string, after: string }[]} */ (prep(`SELECT before, after FROM assistant_edits WHERE kind = 'parts' AND target_id = ? AND undone_at IS NULL ORDER BY id`).all(projectId))) {
        const before = JSON.parse(rec.before), after = JSON.parse(rec.after);
        for (const id of after.removed) removed.add(id);
        for (const id of after.skipped) skipped.set(id, before.skipped[id]);
    }
    return { removed, skipped };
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

    // What is built from the removed parts alone.
    /** @type {Map<number, boolean>} */
    const gone = new Map();
    const isGone = (/** @type {CNode} */ n) => {
        if (!gone.has(n.id)) {
            const kids = topicsOf(n);
            const ours = n.generated_by != null || n.ranges.length > 0;
            gone.set(n.id, ours && (kids.length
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

    // What an earlier change took out and the parts put back now.
    const earlier = takenOut(c.project.id);
    const fits = (/** @type {CNode} */ n) => any(c.citedBy(n), addedLeaves) && [...c.citedBy(n)].every(x => kept.has(x));
    const restored = /** @type {CNode[]} */ ([...earlier.removed].map(id => c.nodes.get(id)).filter(n => n && n.deleted_at && n.deleted_by == null && fits(n)));
    const reopened = /** @type {{ n: CNode, was: { status: string, completed_at: string | null } | undefined }[]} */ ([...earlier.skipped].map(([id, was]) => ({ n: c.nodes.get(id), was }))
        .filter(({ n }) => n && !n.deleted_at && n.status === 'skipped' && fits(n)));
    const covered = new Set([...restored, ...reopened.map(r => r.n)].flatMap(n => [...c.citedBy(n)]));
    const toWrite = new Set([...addedLeaves].filter(x => !covered.has(x)));
    const write = outermost(c, toWrite, { rows: true });

    const out = new Set([...c.left, ...removedLeaves].filter(x => !kept.has(x)));
    const leftOut = [...outermost(c, out).map(id => /** @type {string} */ (c.src.byId.get(id)?.title).slice(0, 200)), ...c.missing];

    const count = (/** @type {number[]} */ list) => list.length ? prep(`SELECT COUNT(*) FROM live_flashcards flashcards WHERE node_id IN (${list.map(() => '?').join(',')})`)
        .pluck().get(...list) : 0;
    const removedIds = remove.flatMap(n => treeOf(n).map(x => x.id));
    const summary = {
        add: outermost(c, addedLeaves, { rows: true }).map(id => c.src.byId.get(id)?.title ?? ''),
        write: write.map(id => c.src.byId.get(id)?.title ?? ''),
        back: [...restored, ...reopened.map(r => r.n)].map(n => n.title),
        remove: remove.map(n => n.title),
        cards: count(removedIds),
        keep: keep.map(n => n.title),
        skip: skip.map(n => n.title),
    };
    const stamp = createHash('sha256').update(JSON.stringify([
        summary, [...after].sort(), c.project.left_out, c.live.map(n => [n.id, n.parent_id, n.position, n.status]),
    ])).digest('hex').slice(0, 32);
    return { summary, stamp, remove, skip, restored, reopened, write, toWrite, leftOut };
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
    /** @type {Map<number, CNode>} */
    const phaseOf = new Map(); // a part of a file → the phase that teaches it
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
    for (const id of write) {
        const leaves = c.under(id);
        const part = /** @type {NonNullable<ReturnType<typeof c.src.byId.get>>} */ (c.src.byId.get(id));
        const top = topOf(part);
        let phase = phaseOf.get(top.id) ?? roots.find(p => c.under(top.id).some(x => c.citedBy(p).has(x)));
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
            const holds = new Set([...own, ...leaves]);
            if (holds.size > own.size) {
                addSources(c, phase.id, [id]);
                phase.cites = holds;
            }
            parts.set(section.id, [id]);
            parts.set(phase.id, [...holds]);
            created.push(section.id);
        }
        phaseOf.set(top.id, phase);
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
    const after = { leftOut: JSON.stringify(plan.leftOut), removed: [], deletedAt: {}, skipped: [], restored: [], reopened: [], created: [] };
    const deletedAt = prep('SELECT deleted_at FROM nodes /* with deleted */ WHERE id = ?').pluck();
    const setStatus = prep(`UPDATE nodes SET status = ?, completed_at = ?, updated_at = ${NOW_ISO} WHERE id = ?`);
    let editId = 0;
    db.transaction(() => {
        for (const n of plan.remove) {
            softDelete('nodes', n.id);
            after.removed.push(n.id);
            after.deletedAt[n.id] = /** @type {string} */ (deletedAt.get(n.id));
        }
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
        for (const n of [...plan.restored].sort((a, b) => depth(a) - depth(b))) {
            if (restore('nodes', n.id).restored) { after.restored.push(n.id); n.deleted_at = null; }
        }
        for (const { n, was } of plan.reopened) {
            setStatus.run(was?.status || 'not_started', was?.completed_at ?? null, n.id);
            after.reopened.push(n.id);
        }
        prep(`UPDATE projects SET left_out = ?, updated_at = ${NOW_ISO} WHERE id = ?`).run(after.leftOut, projectId);
        if (plan.write.length && !c.flat) {
            c.live = [...c.nodes.values()].filter(n => !n.deleted_at && !n.is_note && !plan.remove.includes(n));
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
                const text = await structureCall(prompt, /** @type {any} */ ({ signal, label: 'Short course', answered, callId: 'short.build' }));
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
    /** @type {string[]} */
    const kept = [];
    let restored = 0;
    db.transaction(() => {
        const nodes = readNodes(projectId);
        const holds = learnerHolds(projectId);
        const liveNode = (/** @type {number} */ id) => { const n = nodes.get(id); return n && !n.deleted_at ? n : null; };
        const drop = (/** @type {number} */ id, /** @type {string} */ by = '') => {
            const n = liveNode(id);
            if (!n) return;
            if (treeOf(n).some(holds)) { kept.push(n.title); return; }
            softDelete('nodes', id, /** @type {any} */ (by ? { by } : {}));
            for (const x of treeOf(n)) x.deleted_at = true;
            restored++;
        };
        for (const id of [...after.created].reverse()) drop(id, BY_APP);
        for (const id of [...after.restored].reverse()) drop(id);
        const status = prep(`UPDATE nodes SET status = ?, completed_at = ?, updated_at = ${NOW_ISO} WHERE id = ?`);
        for (const id of after.reopened) {
            const n = liveNode(id);
            if (n && n.status === 'not_started') { status.run('skipped', null, id); restored++; }
        }
        for (const id of after.skipped) {
            const n = liveNode(id);
            if (!n) continue;
            if (n.status !== 'skipped') { kept.push(n.title); continue; }
            status.run(before.skipped[id].status || 'not_started', before.skipped[id].completed_at, id);
            restored++;
        }
        const deletedAt = prep('SELECT deleted_at FROM nodes /* with deleted */ WHERE id = ?').pluck();
        for (const id of [...after.removed].reverse()) {
            // Restored and deleted again since: that delete is the learner's, and stays.
            const now = deletedAt.get(id);
            if (now != null && now !== after.deletedAt[id]) continue;
            if (restore('nodes', id).restored) restored++;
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
    return { restored: restored ? ['parts'] : [], kept };
}
