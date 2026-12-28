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
import { embeddingRefused } from './embeddings.js';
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

/** `waits`: a guest on land that is not its course's, until enough topics like it have come to be a land of their own.
 * @typedef {{ atlas: Awaited<ReturnType<typeof buildAtlas>>, nodes: { id: number, path: string, waits?: boolean }[], ready: boolean }} Arrivals */

/** @type {Map<number, { now: Promise<Arrivals>, next: Promise<Arrivals> | null }>} */
const asks = new Map();

/**
 * The map with everything the course has so far, and its nodes by path.
 *
 * One at a time per course, and at most one waiting: vectors are made behind whatever
 * else is being embedded, and a page that gave up on its request asks again. The one
 * that waits begins after the first, so it has what was saved while that one ran.
 *
 * @param {number} projectId
 * @returns {Promise<Arrivals>}
 */
export function mapArrivals(projectId) {
    const known = asks.get(projectId);
    if (known) return known.next ??= known.now.then(() => begin(projectId), () => begin(projectId));
    return begin(projectId);
}

/** @param {number} projectId */
function begin(projectId) {
    const mine = { now: arrivalsNow(projectId), next: /** @type {Promise<Arrivals> | null} */ (null) };
    asks.set(projectId, mine);
    const over = () => { if (asks.get(projectId) === mine && !mine.next) asks.delete(projectId); };
    mine.now.then(over, over);
    return mine.now;
}

/**
 * @param {number} projectId
 * @returns {Promise<Arrivals>}
 */
async function arrivalsNow(projectId) {
    // A sweep that failed altogether gives nothing back.
    const sweep = /** @type {{ status?: string | null, skipped?: unknown } | undefined} */ (await syncNodeEmbeddings({ only: projectId }));
    // Naming regions is a model call each: it waits for the run's own model to be free.
    const map = await buildAtlas({ names: false });
    // What is on the map stays there, but nothing new gets a place: a picture of the run cannot be made of it.
    const atlas = embeddingRefused() ? { ...map, off: true } : map;
    const guests = new Set(/** @type {{ id: number }[]} */ (db.prepare(
        // Whose land it is the guests have no say in, as in `ownersOf` (`mapPlaces.js`).
        `SELECT p.node_id id FROM map_places p JOIN live_nodes n ON n.id = p.node_id
         WHERE n.project_id = ? AND p.loose = 1 AND (SELECT COALESCE(SUM(m.project_id = n.project_id), 0) * 2 <= COUNT(*)
             FROM map_places o JOIN live_nodes m ON m.id = o.node_id WHERE o.region_id = p.region_id AND o.loose = 0)`
    ).all(projectId)).map(g => g.id));
    const nodes = creationPaths(projectId).map(n => (guests.has(n.id) ? { ...n, waits: true } : n));
    return { atlas, nodes, ready: !!sweep && !sweep.status && !sweep.skipped };
}
