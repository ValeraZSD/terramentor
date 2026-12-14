// server/nodeRole.js — what a node IS, per node, instead of what its project was
// imported as.
//
// A project-level `kind` would settle teaching, scheduling, card rationing and
// atlas membership with one value, fixed by how the project arrived. An import's
// named subdeck topics would then be untaught and absent from the atlas, like
// "Stage N" slices that really are pagination. Instead the importer writes the
// role once, when it knows (`planStages` tags groups `order` or `tag`; a subdeck
// path is named), and everything else reads it.
//
// `kind` survives as PROVENANCE only ('deck' = Anki import), read here for one
// purpose: the default answer to "may this project's topics be taught?".

import db from './database.js';
import { readProjectSetting, writeProjectSetting } from './projectSettings.js';

export const ROLE_TOPIC = 'topic';
export const ROLE_PAGINATION = 'pagination';

/**
 * SQL predicate: is this node a topic — something that can be taught, proven,
 * embedded and drawn on the map? Expects the nodes table aliased as `n`.
 *
 * COALESCE, not `= 'topic'`, because a row written before the migration (or by
 * an INSERT that does not name the column) carries NULL, and a fragment that
 * silently drops every legacy node from every query is a worse failure than any
 * it prevents.
 */
export const TOPIC_NODE = `COALESCE(n.role, '${ROLE_TOPIC}') != '${ROLE_PAGINATION}'`;

/** The same rule over a row already in hand. */
export const isPagination = (row) => row?.role === ROLE_PAGINATION;

/**
 * The role for one group returned by `planStages`. `order` means the boundary
 * was invented from card sequence; anything else was named by the author.
 * Unknown shapes default to topic: being taught something unneeded is
 * recoverable, never being taught is not.
 */
export function roleForStage(stage) {
    return stage?.kind === 'order' ? ROLE_PAGINATION : ROLE_TOPIC;
}

// Exactly what `planStages` writes for an order-cut group (`Stage ${n}`).
// Strict and anchored: learners may rename nodes, and "Stage lighting" or
// "stage 3" are not generator output.
const CUT_STAGE_TITLE = /^Stage \d+$/;

/** The backfill rule for rows written before the column existed. */
export function roleForImportedTitle(title) {
    return CUT_STAGE_TITLE.test(String(title ?? '').trim()) ? ROLE_PAGINATION : ROLE_TOPIC;
}

/**
 * One-shot backfill: demote the stages the importer cut out of card order.
 *
 * Only IMPORTED projects (a learner's own "Stage 1" stays a topic), and only
 * once: a learner may promote a stage afterwards, and a re-run would undo it.
 */
export function backfillNodeRoles({ force = false } = {}) {
    const done = db.prepare("SELECT value FROM settings WHERE key = 'node_roles_backfilled'").get();
    if (done && !force) return { updated: 0, skipped: true };

    const rows = db.prepare(`
        SELECT n.id, n.title
        FROM live_nodes n JOIN live_projects p ON p.id = n.project_id
        WHERE COALESCE(p.kind, 'curriculum') = 'deck'
          AND n.parent_id IS NOT NULL
          AND COALESCE(n.role, '${ROLE_TOPIC}') = '${ROLE_TOPIC}'
    `).all();

    const demote = db.prepare('UPDATE nodes SET role = ? WHERE id = ?');
    let updated = 0;
    const run = db.transaction(() => {
        for (const r of rows) {
            if (roleForImportedTitle(r.title) !== ROLE_PAGINATION) continue;
            demote.run(ROLE_PAGINATION, r.id);
            updated++;
        }
        db.prepare(`
            INSERT INTO settings (key, value) VALUES ('node_roles_backfilled', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(new Date().toISOString());
    });
    run();
    return { updated, skipped: false };
}

export const TEACH_PREFIX = 'teach_topics_';

/**
 * Whether the teaching machinery (lesson generation, checkpoints) may run on
 * this project's topics.
 *
 * Default off for an import, on for anything authored here: generation costs
 * model calls the learner did not ask for. The switch makes it their choice.
 */
export function projectTeaches(projectId) {
    const value = readProjectSetting(TEACH_PREFIX, projectId);
    if (value != null && value !== '') return !(value === '0' || value === 'false');
    const project = db.prepare('SELECT kind FROM live_projects projects WHERE id = ?').get(projectId);
    if (!project) return false;
    return (project.kind || 'curriculum') !== 'deck';
}

export function setProjectTeaches(projectId, on) {
    writeProjectSetting(TEACH_PREFIX, projectId, on ? '1' : '0');
    return !!on;
}

/** Both halves: a topic (not pagination) in a project that teaches. */
export function nodeIsTeachable(nodeId) {
    const row = db.prepare(
        'SELECT project_id, role, is_note FROM live_nodes nodes WHERE id = ?'
    ).get(nodeId);
    if (!row || row.is_note) return false;
    if (isPagination(row)) return false;
    return projectTeaches(row.project_id);
}
