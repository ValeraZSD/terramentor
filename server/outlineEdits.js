/**
 * A change to a course's OUTLINE that the assistant prepares and the learner
 * applies: new topics (and a section for them), topics moved or put in another
 * order, a topic's description, and topics dropped (src/utils/assistantWrites.ts
 * reads the ```outline block; AssistantProposals.tsx draws it).
 *
 * The same door as every other prepared change (server/assistantEdits.js):
 * nothing here runs on the model's say-so, and every step is judged here by
 * rule against the course as it is NOW.
 *
 *   - A preview is a PLAN: each step resolved against the tree, refused with a
 *     reason when no rule allows it, and named with what the topics it touches
 *     hold (progress, cards met, answers, notes, chats). Its `stamp` hashes the
 *     plan and the course's shape; Apply recomputes both and refuses (409, the
 *     new plan attached) when they differ, so a course that changed since the
 *     preview was drawn is never edited unseen.
 *   - Nothing a learner studied is deleted. Dropping a topic that holds
 *     anything of theirs becomes a Skip (`skipped`: closed, not proven), and a
 *     section that holds such a topic skips its open topics instead.
 *   - Ids are kept: a move changes a row's parent and place, never the row.
 *   - Apply writes one `assistant_edits` row (kind `outline`) holding the
 *     course's shape before and after, each step's old values, and the lesson
 *     items a changed description cleared, so Undo puts back exactly what was
 *     there, and keeps (and names) whatever the learner changed since.
 */
import { createHash } from 'node:crypto';
import db, { NOW_ISO } from './database.js';
import { BY_APP, restore, softDelete } from './softDelete.js';
import { markLearnerEdit, topicHasState, topicsWithState } from './courseUpdate.js';
import { topicDescription, topicTitle } from './projectFields.js';
import { aiProvenance } from './ai.js';
import { scheduleNodeSync } from './nodeEmbeddings.js';
import { scheduleSearchWords } from './searchWords.js';
import { logActivity } from './activityLog.js';
import { k } from './clientError.js';
import { EditError } from './assistantEdits.js';
import { WRITTEN_FROM_OLD_TEXT } from './savedLessons.js';

/** The most steps one block may hold, and new topics among them. */
export const OUTLINE_MAX_STEPS = 16;
export const OUTLINE_MAX_ADDS = 12;
const OPS = new Set(['section', 'add', 'move', 'describe', 'remove', 'skip']);
const CLOSED = new Set(['completed', 'skipped']);

const nowIso = () => new Date().toISOString();
const statements = new Map();
const prep = (sql) => {
    let s = statements.get(sql);
    if (!s) { s = db.prepare(sql); statements.set(sql, s); }
    return s;
};
const columns = new Map();
const hasColumn = (table, col) => {
    const key = `${table}.${col}`;
    if (!columns.has(key)) columns.set(key, !!prep(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(col));
    return columns.get(key);
};

// ---- what a step names ------------------------------------------------------------

// A number or a string of digits; `true` or `[1]` would read as 1.
const asId = (v) => {
    if (typeof v !== 'number' && !(typeof v === 'string' && /^\s*\d+\s*$/.test(v))) return null;
    const n = Number(v);
    return Number.isInteger(n) && n > 0 ? n : null;
};
/** A parent as the client sends it: a node id, null (the course's top level) or 'new'. */
const asParent = (v) => (v === null || v === 'top' ? null : v === 'new' ? 'new' : (asId(v) ?? undefined));

/**
 * The steps as sent, shaped and bounded: an unknown step or a missing id is
 * dropped here, so what is judged below is always one of six shapes.
 */
function cleanOps(raw) {
    if (!Array.isArray(raw)) throw new EditError(400, k('Nothing to change.'));
    const out = [];
    for (const o of raw.slice(0, OUTLINE_MAX_STEPS)) {
        if (!o || typeof o !== 'object' || !OPS.has(o.op)) continue;
        if (o.op === 'section' || o.op === 'add') {
            const parent = asParent(o.parent);
            if (parent === undefined) continue;
            out.push({ op: o.op, parent, title: String(o.title ?? ''), description: o.description == null ? null : String(o.description) });
        } else if (o.op === 'move') {
            const node = asId(o.node);
            if (!node) continue;
            if (o.before != null) out.push({ op: 'move', node, before: asId(o.before) });
            else if (o.after != null) out.push({ op: 'move', node, after: asId(o.after) });
            else if ('under' in o && asParent(o.under) !== undefined) out.push({ op: 'move', node, under: asParent(o.under) });
        } else {
            const node = asId(o.node);
            if (!node) continue;
            out.push(o.op === 'describe' ? { op: 'describe', node, description: String(o.description ?? '') } : { op: o.op, node });
        }
    }
    if (!out.length) throw new EditError(400, k('Nothing to change.'));
    return out;
}

// ---- the course as it is ------------------------------------------------------------

/** Every live node of the course, with what the plan needs to judge it. */
function readCourse(projectId) {
    const project = prep('SELECT id, name FROM live_projects projects WHERE id = ?').get(projectId);
    if (!project) throw new EditError(404, k('That course does not exist.'));
    const rows = prep(`SELECT id, uuid, parent_id, position, title, description, notes, status, completed_at, is_note,
        COALESCE(role, 'topic') AS role, generated_by FROM live_nodes nodes WHERE project_id = ? ORDER BY position, id`).all(projectId);
    const nodes = new Map(rows.map(n => [n.id, { ...n }]));
    // Children in their order, notes among them: a position is a place among ALL siblings.
    const order = new Map();
    for (const n of rows) {
        const key = n.parent_id != null && nodes.has(n.parent_id) ? n.parent_id : null;
        if (!order.has(key)) order.set(key, []);
        order.get(key).push(n.id);
    }
    const withState = topicsWithState(projectId);
    // A card the learner has met is theirs too.
    for (const r of prep(`SELECT DISTINCT f.node_id AS id FROM live_flashcards f
        WHERE f.node_id IN (SELECT id FROM live_nodes nodes WHERE project_id = ?)
          AND (COALESCE(f.review_count, 0) > 0 OR f.last_reviewed IS NOT NULL OR EXISTS (SELECT 1 FROM review_log r WHERE r.card_id = f.id))`).all(projectId)) {
        withState.add(r.id);
    }
    for (const n of nodes.values()) n.hasState = topicHasState(n, withState);
    return { project, nodes, order };
}

/** What a topic holds of the learner's, as the preview names it. */
function factsOf(node) {
    const cards = prep(`SELECT COUNT(*) AS total,
        SUM(CASE WHEN COALESCE(review_count, 0) > 0 OR last_reviewed IS NOT NULL THEN 1 ELSE 0 END) AS seen
        FROM live_flashcards flashcards WHERE node_id = ?`).get(node.id);
    const answers = hasColumn('question_log', 'node_id') ? prep('SELECT COUNT(*) AS n FROM question_log WHERE node_id = ?').get(node.id).n : 0;
    const chats = hasColumn('chat_conversations', 'node_id') ? prep('SELECT COUNT(*) AS n FROM chat_conversations WHERE node_id = ?').get(node.id).n : 0;
    return {
        status: node.status || 'not_started',
        cards: cards.total || 0,
        cardsSeen: cards.seen || 0,
        answers,
        chats,
        notes: !!String(node.notes ?? '').trim(),
        hasState: !!node.hasState,
    };
}

// ---- the plan ------------------------------------------------------------------------------

/**
 * Judge every step against a working copy of the tree, in order. Returns the
 * public plan (`steps`, `stamp`) and, for Apply, the working copy it ended with.
 */
function simulate(projectId, rawOps) {
    const ops = cleanOps(rawOps);
    const { project, nodes, order } = readCourse(projectId);
    const original = new Map([...order].map(([key, ids]) => [key, [...ids]]));
    const kids = (key) => order.get(key) ?? [];
    const topicKids = (key) => kids(key).filter(id => !nodes.get(id).is_note && !nodes.get(id).removed);
    const isSection = (id) => topicKids(id).length > 0;
    // A section this block makes has no id yet: `new` says so.
    const label = (id) => (id == null ? null : typeof id === 'number' ? { id, title: nodes.get(id).title } : { id: null, new: true, title: nodes.get(id).title });
    const subtree = (id) => {
        const out = [id];
        for (let i = 0; i < out.length; i++) for (const c of kids(out[i])) out.push(c);
        return out;
    };
    const detach = (id) => {
        const key = nodes.get(id).parent;
        order.set(key, kids(key).filter(x => x !== id));
    };
    const attach = (id, key, at = null) => {
        if (nodes.get(id).parent !== undefined) detach(id);
        const list = [...kids(key)].filter(x => x !== id);
        list.splice(at == null ? list.length : at, 0, id);
        order.set(key, list);
        nodes.get(id).parent = key;
    };
    for (const n of nodes.values()) n.parent = n.parent_id != null && nodes.has(n.parent_id) ? n.parent_id : null;

    // The section `new` names: null before any, false when the last one was refused.
    let lastSection = null;
    let adds = 0;
    let tempId = 0;
    const steps = [];
    // What this block puts somewhere (new rows, moved rows) and the topics it re-describes.
    const placed = new Set();
    const described = new Set();
    const newSections = new Set();
    // Sections re-described: Apply leaves their lesson items alone, so Undo does too.
    const feedKept = new Set();
    const refuse = (step, reason, params) => steps.push({ ...step, ok: false, reason, ...(params ? { params } : {}) });

    /** A node a step may name: live in this course, a topic or a section, not a note. */
    const target = (id) => {
        const n = nodes.get(id);
        if (!n || n.removed || n.is_note || typeof id !== 'number') return null;
        return n;
    };
    /** Whether new topics may go under `key`; a refusal key, or null. */
    const parentRefusal = (key) => {
        if (key === null) return null;
        const p = nodes.get(key);
        if (!p || p.removed || p.is_note) return k('That is not a topic or section of this course.');
        if (p.role !== 'topic') return k('That is a card section of a deck, not a part of the course outline.');
        // Under a topic the learner has started, it would stop being a topic and
        // its progress would leave every count.
        if (!isSection(key) && p.hasState) return k('“{{title}}” is a topic you have started, so nothing can go inside it. Put new topics in a section instead.');
        // A topic this block skips is closed too, as it would read in the next block.
        if (!isSection(key) && CLOSED.has(p.status)) return k('“{{title}}” is already closed.');
        return null;
    };
    /** Taking `id` out of its parent would leave a section with no topics. */
    const emptiesParent = (id) => {
        const key = nodes.get(id).parent;
        return key !== null && !nodes.get(key).fresh && topicKids(key).filter(x => x !== id).length === 0 ? key : null;
    };
    const resolveParent = (p) => (p === 'new' ? lastSection : p);

    for (const op of ops) {
        if (op.op === 'section' || op.op === 'add') {
            const title = topicTitle(op.title);
            const parent = resolveParent(op.parent);
            const base = { op: op.op, title: title ?? op.title.slice(0, 120) };
            const noneBefore = op.parent === 'new' && lastSection == null;
            const newRefused = op.parent === 'new' && lastSection === false;
            // Until it is made, a `new` below it names this section, not an earlier one.
            if (op.op === 'section') lastSection = false;
            if (!title) { refuse(base, k('A topic needs a title.')); continue; }
            if (noneBefore) { refuse(base, k('There is no new section before it to put it in.')); continue; }
            if (newRefused) { refuse(base, k('The new section above it was not made, so this is not done either.')); continue; }
            const bad = parentRefusal(parent);
            if (bad) { refuse({ ...base, parent: parent != null && nodes.has(parent) ? label(parent) : null }, bad, { title: parent != null ? nodes.get(parent)?.title : '' }); continue; }
            if (op.op === 'add' && adds >= OUTLINE_MAX_ADDS) { refuse(base, k('At most {{max}} new topics at a time.'), { max: OUTLINE_MAX_ADDS }); continue; }
            const same = topicKids(parent).find(id => nodes.get(id).title.trim().toLowerCase() === title.toLowerCase());
            if (same) { refuse({ ...base, parent: label(parent) }, k('“{{title}}” is already there.'), { title }); continue; }
            const description = op.op === 'add' && op.description?.trim() ? topicDescription(op.description) : null;
            // A scope given and refused is said, never dropped for an empty one.
            if (op.op === 'add' && op.description?.trim() && !description) { refuse(base, k('A description is one or two sentences saying what the topic covers.')); continue; }
            // Two new sections of one name, under any parents: the preview, which
            // knows a new section only by its name, could not tell them apart.
            if (op.op === 'section' && newSections.has(title.toLowerCase())) { refuse({ ...base, parent: label(parent) }, k('This change already makes a new section called “{{title}}”.'), { title }); continue; }
            const becomesSection = parent !== null && !nodes.get(parent).fresh && !isSection(parent) ? label(parent) : null;
            const id = `new:${++tempId}`;
            nodes.set(id, { id, title, description: description ?? '', is_note: 0, role: 'topic', status: 'not_started', fresh: true, parent });
            attach(id, parent);
            placed.add(id);
            if (op.op === 'add') adds++;
            else { lastSection = id; newSections.add(title.toLowerCase()); }
            steps.push({ op: op.op, ok: true, temp: id, title, description, parent: label(parent), ...(becomesSection ? { becomesSection } : {}) });
            continue;
        }

        const n = target(op.node);
        const base = { op: op.op, node: op.node, title: n?.title ?? null };
        if (!n) { refuse(base, k('That is not a topic or section of this course.')); continue; }
        if (n.role !== 'topic') { refuse(base, k('That is a card section of a deck, not a part of the course outline.')); continue; }

        if (op.op === 'move') {
            let key;
            let at = null;
            let anchor = null;
            if ('under' in op) {
                key = resolveParent(op.under);
                if (op.under === 'new' && lastSection == null) { refuse(base, k('There is no new section before it to put it in.')); continue; }
                if (op.under === 'new' && lastSection === false) { refuse(base, k('The new section above it was not made, so this is not done either.')); continue; }
                const bad = parentRefusal(key);
                if (bad) { refuse(base, bad, { title: key != null ? nodes.get(key)?.title : '' }); continue; }
            } else {
                const other = target(op.before ?? op.after);
                if (!other || other.id === n.id) { refuse(base, k('That is not a topic or section of this course.')); continue; }
                key = other.parent;
                const list = kids(key).filter(x => x !== n.id);
                at = list.indexOf(other.id) + (op.after != null ? 1 : 0);
                anchor = { where: op.after != null ? 'after' : 'before', id: other.id, title: other.title };
            }
            if (key != null && subtree(n.id).includes(key)) { refuse(base, k('A section cannot go inside itself.')); continue; }
            const from = n.parent;
            const fromList = kids(from);
            const wouldBe = [...kids(key)].filter(x => x !== n.id);
            wouldBe.splice(at == null ? wouldBe.length : at, 0, n.id);
            if (from === key && JSON.stringify(wouldBe) === JSON.stringify(fromList)) { refuse(base, k('It is already there.')); continue; }
            const empties = from !== key ? emptiesParent(n.id) : null;
            if (empties != null) { refuse(base, k('It is the last topic in “{{title}}”, which would be left with none.'), { title: nodes.get(empties).title }); continue; }
            const becomesSection = key !== null && !nodes.get(key).fresh && !isSection(key) ? label(key) : null;
            attach(n.id, key, at);
            // A reorder among its own siblings puts nothing anywhere new.
            if (from !== key) placed.add(n.id);
            steps.push({
                op: 'move', ok: true, node: n.id, title: n.title, parent: label(key), from: label(from),
                ...(anchor ? { anchor } : {}), ...(becomesSection ? { becomesSection } : {}), facts: factsOf(n),
            });
            continue;
        }

        if (op.op === 'describe') {
            const description = topicDescription(op.description);
            if (!description) { refuse(base, k('A description is one or two sentences saying what the topic covers.')); continue; }
            if (description === String(n.description ?? '').replace(/\s+/g, ' ').trim()) { refuse(base, k('It already says that.')); continue; }
            // One new description per topic and block: Undo restores the one before it.
            if (described.has(n.id)) { refuse(base, k('This change already gives it a new description.')); continue; }
            described.add(n.id);
            // `clears` is counted once the block's final shape is known (below).
            steps.push({ op: 'describe', ok: true, node: n.id, title: n.title, parent: label(n.parent), was: n.description ?? '', description, clears: 0, facts: factsOf(n) });
            n.description = description;
            continue;
        }

        // remove / skip: what they take is the node and everything under it.
        const under = subtree(n.id).filter(id => !nodes.get(id).removed && !nodes.get(id).is_note && typeof id === 'number');
        const leaves = under.filter(id => !isSection(id) && nodes.get(id).role === 'topic');
        const open = leaves.filter(id => !CLOSED.has(nodes.get(id).status));
        // A note under it is someone's own text: it counts as the learner's.
        const notes = subtree(n.id).filter(id => typeof id === 'number' && !nodes.get(id).removed && nodes.get(id).is_note);
        const held = notes.length > 0 || under.some(id => nodes.get(id).hasState);
        // Counted before its rows are marked removed, which empties it.
        const wasSection = isSection(n.id);
        // A topic this block adds here would stay open under a closed section.
        if ((held || op.op === 'skip') && subtree(n.id).some(id => typeof id !== 'number' && !nodes.get(id).removed)) {
            refuse(base, op.op === 'remove' ? k('This change puts something into “{{title}}”, so it is not deleted.') : k('This change puts something into “{{title}}”, so it is not skipped.'), { title: n.title });
            continue;
        }
        if (op.op === 'remove' && !held) {
            // What this block put there would go with it, unseen in the preview.
            if (subtree(n.id).some(id => placed.has(id))) { refuse(base, k('This change puts something into “{{title}}”, so it is not deleted.'), { title: n.title }); continue; }
            const empties = emptiesParent(n.id);
            if (empties != null) { refuse(base, k('It is the last topic in “{{title}}”, which would be left with none.'), { title: nodes.get(empties).title }); continue; }
            const where = label(n.parent);
            for (const id of subtree(n.id)) nodes.get(id).removed = true;
            detach(n.id);
            steps.push({ op: 'remove', ok: true, node: n.id, title: n.title, parent: where, topics: leaves.length, section: wasSection });
            continue;
        }
        // Something of the learner's is here (or Skip was asked): close, never delete.
        if (!open.length) {
            refuse(base, op.op === 'remove'
                ? k('“{{title}}” holds your progress and is already closed, so nothing is removed.')
                : k('“{{title}}” is already closed.'), { title: n.title });
            continue;
        }
        const topics = open.map(id => ({ id, title: nodes.get(id).title, facts: factsOf(nodes.get(id)) }));
        for (const id of open) nodes.get(id).status = 'skipped';
        steps.push({ op: 'skip', ok: true, node: n.id, title: n.title, parent: label(n.parent), ...(op.op === 'remove' ? { asked: 'remove' } : {}), topics });
    }

    // A new section with nothing put in it would be an empty topic of its own.
    // Newest first: a new section whose only content was an empty new section
    // is empty once that one is refused.
    for (const s of [...steps].reverse()) {
        if (s.ok && s.op === 'section' && topicKids(s.temp).length === 0) {
            s.ok = false;
            s.reason = k('A new section needs at least one topic in it.');
            detach(s.temp);
            nodes.get(s.temp).removed = true;
        }
    }
    // Whether a re-described node is a section is read from the shape Apply
    // writes: an empty new section refused above made its topic a topic again.
    // A topic's unread lessons were written from the old scope and go; a
    // section's stay.
    // A section this block deletes still lists what it held (a delete detaches
    // only the row named), and is still a section for its lessons.
    const sectionAtEnd = (id) => (nodes.get(id).removed ? kids(id).some(c => !nodes.get(c).is_note) : isSection(id));
    for (const s of steps) {
        if (!s.ok || s.op !== 'describe') continue;
        if (sectionAtEnd(s.node)) feedKept.add(s.node);
        else s.clears = prep(`SELECT COUNT(*) AS n FROM feed_items WHERE node_id = ? AND ${WRITTEN_FROM_OLD_TEXT}`).get(s.node).n;
    }

    // The course's shape as it was read: what a step touches is in the step
    // itself (its facts, its old description), so a topic studied elsewhere in
    // the course meanwhile does not make the preview stale.
    const shape = [...nodes.values()].filter(n => typeof n.id === 'number')
        .map(n => [n.id, n.parent_id, n.position, n.is_note, n.title]);
    const publicSteps = steps.map(({ temp, ...s }) => s);
    const stamp = createHash('sha256').update(JSON.stringify({ steps: publicSteps, shape: shape.sort((a, b) => a[0] - b[0]) })).digest('hex').slice(0, 32);
    return { plan: { projectId: project.id, course: project.name, steps: publicSteps, stamp }, steps, nodes, order, original, feedKept };
}

/** The preview: what each step would do, and the stamp Apply must bring back. */
export function planOutline(projectId, ops) {
    const id = asId(projectId);
    if (!id) throw new EditError(400, k('A change needs the id of what it changes.'));
    return simulate(id, ops).plan;
}

// ---- apply and undo ----------------------------------------------------------------------

/** Every live node's place in the course: `id → [parent_id, position]`. */
const shapeOf = (projectId) => Object.fromEntries(
    prep('SELECT id, parent_id, position FROM live_nodes nodes WHERE project_id = ?').all(projectId).map(r => [r.id, [r.parent_id, r.position]]),
);

/**
 * Apply a previewed plan. `stamp` is the preview's; a plan that no longer
 * matches it is refused with the new one attached. Returns `{ id, steps }`.
 */
export function applyOutline({ projectId, ops, stamp, source = null }) {
    const pid = asId(projectId);
    if (!pid) throw new EditError(400, k('A change needs the id of what it changes.'));
    const sim = simulate(pid, ops);
    if (!stamp || stamp !== sim.plan.stamp) {
        throw new EditError(409, k('This changed since the preview was drawn.'), { preview: sim.plan });
    }
    const doable = sim.steps.filter(s => s.ok);
    if (!doable.length) throw new EditError(400, k('Nothing here can be applied.'));
    const provenance = aiProvenance({ job: 'conversation' });
    const before = { shape: shapeOf(pid), described: {}, skipped: {}, removed: [] };
    const after = { created: [], described: {}, skipped: [], removed: [], deletedAt: {}, moved: [] };
    const deletedAtOf = prep('SELECT deleted_at FROM nodes /* with deleted */ WHERE id = ?').pluck();
    let editId = null;
    db.transaction(() => {
        // New rows first, in the order written, so a section exists before its topics.
        const real = new Map();
        const idOf = (key) => (typeof key === 'string' ? real.get(key) : key);
        for (const s of doable.filter(x => x.op === 'section' || x.op === 'add')) {
            const n = sim.nodes.get(s.temp);
            const id = Number(prep(`INSERT INTO nodes (project_id, parent_id, title, description, status, is_note, position, generated_by)
                VALUES (?, ?, ?, ?, 'not_started', 0, 0, ?)`).run(pid, idOf(n.parent), n.title, n.description || '', provenance).lastInsertRowid);
            real.set(s.temp, id);
            after.created.push({ id, title: n.title, description: n.description || '' });
        }
        for (const s of doable) {
            if (s.op === 'describe') {
                const row = prep('SELECT uuid, description, generated_by FROM live_nodes nodes WHERE id = ?').get(s.node);
                // null: Apply left the lesson items alone, and Undo leaves them too.
                const feed = sim.feedKept.has(s.node) ? null : prep(`SELECT * FROM feed_items WHERE node_id = ? AND ${WRITTEN_FROM_OLD_TEXT} ORDER BY id`).all(s.node);
                before.described[s.node] = { description: row.description ?? '', generated_by: row.generated_by ?? null, feed };
                prep(`UPDATE nodes SET description = ?, generated_by = ?, updated_at = ${NOW_ISO} WHERE id = ?`).run(s.description, provenance ?? row.generated_by ?? null, s.node);
                // A topic's lessons written from the old scope are stale: written again from the
                // new one. A section's are not (the preview counted none): they stay. Nor
                // a lesson the learner has started or was taught (`WRITTEN_FROM_OLD_TEXT`).
                if (s.clears) prep(`DELETE FROM feed_items WHERE node_id = ? AND ${WRITTEN_FROM_OLD_TEXT}`).run(s.node);
                markLearnerEdit('node', row.uuid, ['description']);
                after.described[s.node] = s.description;
            } else if (s.op === 'skip') {
                for (const t of s.topics) {
                    const row = prep('SELECT status, completed_at FROM live_nodes nodes WHERE id = ?').get(t.id);
                    before.skipped[t.id] = { status: row.status, completed_at: row.completed_at ?? null };
                    prep(`UPDATE nodes SET status = 'skipped', completed_at = NULL, updated_at = ${NOW_ISO} WHERE id = ?`).run(t.id);
                    after.skipped.push(t.id);
                }
            } else if (s.op === 'move') {
                after.moved.push(s.node);
            }
        }
        // Every list the plan changed is written in its final order: parent and
        // place. Before any delete, so a topic moved out of a section that is
        // then deleted has left it first.
        const setPlace = prep(`UPDATE nodes SET parent_id = ?, position = ?, updated_at = ${NOW_ISO} WHERE id = ?`);
        // A list nothing changed keeps its numbers as they are (gaps and all).
        for (const [key, ids] of sim.order) {
            if (typeof key === 'number' && sim.nodes.get(key).removed) continue;
            const live = ids.filter(id => !sim.nodes.get(id).removed);
            if (JSON.stringify(live) === JSON.stringify((sim.original.get(key) ?? []).filter(id => !sim.nodes.get(id).removed))) continue;
            const parent = idOf(key) ?? null;
            live.forEach((id, i) => {
                const node = sim.nodes.get(id);
                if (!node.fresh && (node.parent_id ?? null) === parent && node.position === i) return;
                setPlace.run(parent, i, idOf(id));
            });
        }
        for (const s of doable.filter(x => x.op === 'remove')) {
            // The learner's own delete (they pressed Apply): it is listed in
            // Recently deleted, and Undo restores it from there.
            softDelete('nodes', s.node);
            after.removed.push(s.node);
            // Which delete is this edit's: one the learner made after restoring it is theirs.
            after.deletedAt[s.node] = deletedAtOf.get(s.node);
        }
        for (const id of after.moved) {
            const n = sim.nodes.get(id);
            if ((n.parent_id ?? null) !== (n.parent ?? null)) markLearnerEdit('node', n.uuid, ['parent']);
        }
        after.shape = shapeOf(pid);
        // Every step, the refused ones too: the record says what was left out.
        after.steps = sim.steps.map(({ temp, ...s }) => s);
        editId = Number(prep(`INSERT INTO assistant_edits (kind, target_id, source, before, after, applied_at) VALUES ('outline', ?, ?, ?, ?, ?)`)
            .run(pid, typeof source === 'string' ? source.slice(0, 80) : null, JSON.stringify(before), JSON.stringify(after), nowIso()).lastInsertRowid);
    })();
    scheduleNodeSync();
    scheduleSearchWords();
    logActivity({ area: 'assistant', event: 'assistant.outline.applied', projectId: pid });
    return { id: editId, steps: after.steps, created: after.created.map(c => c.id) };
}

/**
 * Undo an applied outline change, step by step, keeping anything the learner
 * changed since: a new topic they started studying stays, a topic they moved
 * again stays where they put it, a description they rewrote stays theirs.
 * Returns `{ restored, kept }`, `kept` as the titles left as they are now.
 */
export function undoOutline(rec) {
    const before = JSON.parse(rec.before);
    const after = JSON.parse(rec.after);
    const pid = rec.target_id;
    const kept = new Map();
    let restored = 0;
    if (!prep('SELECT 1 FROM live_projects projects WHERE id = ?').get(pid)) return { gone: true };
    db.transaction(() => {
        const { nodes } = readCourse(pid);
        const keep = (id, title) => { if (title) kept.set(id, title); };
        const isLive = prep('SELECT 1 FROM live_nodes nodes WHERE id = ?');
        // A row's title even when it is deleted, or emptied from Recently deleted (the step's).
        const stepTitle = new Map((after.steps ?? []).filter(s => s.ok && s.node != null).map(s => [s.node, s.title]));
        const titleOf = (id) => prep('SELECT title FROM nodes /* with deleted */ WHERE id = ?').pluck().get(id) ?? stepTitle.get(id);
        // Deleted rows first, newest first: a section deleted after a topic in
        // it comes back before the topic, which needs it live.
        const deletedAtOf = prep('SELECT deleted_at FROM nodes /* with deleted */ WHERE id = ?').pluck();
        for (const id of [...after.removed].reverse()) {
            // Restored and deleted again since: that delete is the learner's, and stays.
            const at = after.deletedAt?.[id];
            const now = deletedAtOf.get(id);
            if (at != null && now != null && now !== at) { keep(id, titleOf(id)); continue; }
            const r = restore('nodes', id);
            if (r.restored) restored++;
            // Its section deleted since, or the row emptied from Recently
            // deleted: not back, so named. Live already: the learner brought it back.
            else if (r.refused === 'parent_deleted' || !isLive.get(id)) keep(id, titleOf(id));
        }
        for (const id of after.skipped) {
            const row = prep('SELECT status, title FROM live_nodes nodes WHERE id = ?').get(id);
            if (!row) continue;
            if (row.status !== 'skipped') { keep(id, row.title); continue; }
            const was = before.skipped[id];
            prep(`UPDATE nodes SET status = ?, completed_at = ?, updated_at = ${NOW_ISO} WHERE id = ?`).run(was.status || 'not_started', was.completed_at ?? null, id);
            restored++;
        }
        for (const [key, text] of Object.entries(after.described)) {
            const id = Number(key);
            const row = prep('SELECT description, title FROM live_nodes nodes WHERE id = ?').get(id);
            if (!row) continue;
            if ((row.description ?? '') !== text) { keep(id, row.title); continue; }
            const was = before.described[key];
            prep(`UPDATE nodes SET description = ?, generated_by = ?, updated_at = ${NOW_ISO} WHERE id = ?`).run(was.description, was.generated_by, id);
            // What was written from the new scope goes; what was waiting before
            // comes back under its own id (feed_items is AUTOINCREMENT, so a
            // deleted id is never handed out again). One whose slot (node, kind,
            // seq) a lesson read since has taken stays out: that one is read.
            // A section's items Apply left alone (feed null) are not touched here either.
            if (was.feed) prep(`DELETE FROM feed_items WHERE node_id = ? AND ${WRITTEN_FROM_OLD_TEXT}`).run(id);
            for (const f of was.feed ?? []) {
                const cols = Object.keys(f);
                prep(`INSERT OR IGNORE INTO feed_items (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(c => f[c]));
            }
            restored++;
        }
        // Places: a row still where Apply put it goes back where it was, when
        // that place is still there. Before the new rows go, so a new section
        // is empty again once the topics moved into it are back where they were.
        const setPlace = prep(`UPDATE nodes SET parent_id = ?, position = ?, updated_at = ${NOW_ISO} WHERE id = ?`);
        // Whether `id` is `parent` or above it now: putting it under `parent`
        // would make a loop (the learner moved its old section into it since).
        const above = prep(`WITH RECURSIVE up(id) AS (SELECT ? UNION SELECT n.parent_id FROM nodes /* with deleted */ n JOIN up ON n.id = up.id WHERE n.parent_id IS NOT NULL)
            SELECT 1 FROM up WHERE id = ?`).pluck();
        const moved = new Set(after.moved);
        const putBack = new Set();
        const lists = new Set();
        let waiting = [];
        for (const [key, place] of Object.entries(after.shape)) {
            const id = Number(key);
            const was = before.shape[key];
            if (!was || (was[0] === place[0] && was[1] === place[1])) continue;
            const now = prep('SELECT parent_id, position, title FROM live_nodes nodes WHERE id = ?').get(id);
            if (!now) { if (moved.has(id)) keep(id, titleOf(id)); continue; }
            const stayed = (now.parent_id ?? null) === (place[0] ?? null) && now.position === place[1];
            if (!stayed || (was[0] != null && !isLive.get(was[0]))) {
                if (moved.has(id)) keep(id, now.title);
                continue;
            }
            waiting.push({ id, was, title: now.title });
        }
        // A row whose old section sits under it now goes back once that section
        // has gone back itself (Apply moved B out of A, then A into B): passes
        // until none moves. A loop still there after that is the learner's.
        for (let progress = true; progress && waiting.length;) {
            progress = false;
            waiting = waiting.filter(({ id, was }) => {
                if (was[0] != null && above.get(was[0], id)) return true;
                setPlace.run(was[0] ?? null, was[1], id);
                putBack.add(id);
                lists.add(was[0] ?? null);
                if (moved.has(id)) restored++;
                progress = true;
                return false;
            });
        }
        for (const { id, title } of waiting) if (moved.has(id)) keep(id, title);
        // A list a row came back into is numbered 0…n again: a row the learner
        // placed since may hold the number one came back to. On a tie the row
        // put back goes first, so what the learner put after it stays after it.
        const siblings = prep('SELECT id, position FROM live_nodes nodes WHERE project_id = ? AND parent_id IS ? ORDER BY position, id');
        const renumber = prep(`UPDATE nodes SET position = ?, updated_at = ${NOW_ISO} WHERE id = ?`);
        for (const parent of lists) {
            const rows = siblings.all(pid, parent);
            rows.sort((a, b) => a.position - b.position || (putBack.has(b.id) - putBack.has(a.id)) || a.id - b.id);
            rows.forEach((r, i) => { if (r.position !== i) renumber.run(i, r.id); });
        }
        // New rows last, newest first: a section's topics go before the section.
        // One the learner has made theirs stays: started, renamed, holding
        // anything under it, or a card, link, quiz or file of theirs.
        const holds = prep(`SELECT EXISTS (SELECT 1 FROM live_nodes nodes WHERE parent_id = @id)
            OR EXISTS (SELECT 1 FROM live_flashcards flashcards WHERE node_id = @id)
            OR EXISTS (SELECT 1 FROM live_resources resources WHERE node_id = @id)
            OR EXISTS (SELECT 1 FROM live_quizzes quizzes WHERE node_id = @id)
            OR EXISTS (SELECT 1 FROM live_documents documents WHERE node_id = @id)`).pluck();
        for (const c of [...after.created].reverse()) {
            const n = nodes.get(c.id);
            if (!n) continue;
            // Re-described or moved since (read before this Undo moved anything): theirs too.
            const placed = after.shape[c.id];
            const changed = (c.description != null && (n.description ?? '') !== c.description)
                || (placed && ((n.parent_id ?? null) !== (placed[0] ?? null) || n.position !== placed[1]));
            if (n.title !== c.title || n.hasState || changed || holds.get({ id: c.id })) { keep(c.id, n.title); continue; }
            softDelete('nodes', c.id, { by: BY_APP });
            restored++;
        }
        prep('UPDATE assistant_edits SET undone_at = ? WHERE id = ?').run(nowIso(), rec.id);
    })();
    scheduleNodeSync();
    scheduleSearchWords();
    logActivity({ area: 'assistant', event: 'assistant.outline.undone', projectId: pid });
    return { restored: restored ? ['outline'] : [], kept: [...kept.values()] };
}
