// server/atlasArrivals.js: a course that is being written, on the learner's map.
//
// The creation screen's globe asks after every part the course writer has saved. The
// new topics get their vectors now instead of at the end of the run, take their places
// (`mapPlaces.js`: nothing that lay there moves), and come back with the place each has
// in the course, so that the screen knows which light belongs to which topic.
//
// Nothing here runs for a learner who watches another picture: the run itself never
// calls it, and its own sweep at the end finds the vectors already made.

import db from './database.js';
import { buildAtlas } from './atlas.js';
import { syncNodeEmbeddings } from './nodeEmbeddings.js';

/** @typedef {{ id: number, parent_id: number | null }} Row */

/**
 * Every planned node of the course, under the name the creation screen knows it by:
 * `p1` a phase, `p1s0` a section, `p1s0t3` a topic. A short course has only its first
 * level, and the screen knows that those are its topics.
 *
 * @param {number} projectId
 * @returns {{ id: number, path: string }[]}
 */
export function creationPaths(projectId) {
    const rows = /** @type {Row[]} */ (db.prepare(
        `SELECT id, parent_id FROM live_nodes nodes
         WHERE project_id = ? AND is_note = 0 ORDER BY position, id`
    ).all(projectId));
    /** @type {Map<number | null, Row[]>} */
    const kids = new Map();
    for (const r of rows) {
        const key = r.parent_id || null;
        const known = kids.get(key);
        if (known) known.push(r); else kids.set(key, [r]);
    }
    const under = (/** @type {number | null} */ id) => kids.get(id) ?? [];
    /** @type {{ id: number, path: string }[]} */
    const paths = [];
    under(null).forEach((phase, p) => {
        paths.push({ id: phase.id, path: `p${p}` });
        under(phase.id).forEach((section, s) => {
            paths.push({ id: section.id, path: `p${p}s${s}` });
            under(section.id).forEach((topic, t) => paths.push({ id: topic.id, path: `p${p}s${s}t${t}` }));
        });
    });
    return paths;
}

/**
 * The map with everything the course has so far, and its nodes by path.
 *
 * @param {number} projectId
 */
export async function mapArrivals(projectId) {
    // A sweep that failed altogether gives nothing back.
    const sweep = /** @type {{ status?: string | null, skipped?: unknown } | undefined} */ (await syncNodeEmbeddings());
    // Naming regions is a model call each: it waits for the run's own model to be free.
    const atlas = await buildAtlas({ names: false });
    return { atlas, nodes: creationPaths(projectId), ready: !!sweep && !sweep.status && !sweep.skipped };
}
