#!/usr/bin/env node
/**
 * tools/progress-scope-gates.mjs — one project's progress reads one project.
 *
 * Run:  node tools/progress-scope-gates.mjs
 *
 * `projectProgress(id)` is called once per project by the pace, the feed's
 * header and focus list, the schedule overview and the study dashboard.
 * SQLite does not push a filter into an aggregate subquery, so
 * `SELECT * FROM (<every work leaf, grouped>) WHERE projectId = ?` groups every
 * leaf in the library to keep one project's rows. On a library of 5,000 topics
 * and 22,000 cards that shape costs 357 ms for 26 projects, against 22 ms with
 * the filter inside the grouping, on every feed, Projects grid and schedule view.
 *
 * Two things pinned here:
 *   1. the answer did not change: every project's progress through the
 *      single-project path equals the whole-library pass the grid uses, for
 *      a course, a deck, a project of card-order slices only and an empty one;
 *   2. SQLite runs the single-project query through the project index, not a
 *      scan of every node (EXPLAIN QUERY PLAN).
 *
 * Deterministic: a scratch database, no model, no network.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scratch = mkdtempSync(join(tmpdir(), 'progress-scope-gates-'));
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

const db = (await import('../server/database.js')).default;
const { ROLE_TOPIC, ROLE_PAGINATION } = await import('../server/nodeRole.js');
const { projectProgress, projectProgressById, projectProgressSource } = await import('../server/progress.js');

const mk = (name, kind, position) => db.prepare('INSERT INTO projects (name, kind, position) VALUES (?, ?, ?)').run(name, kind, position).lastInsertRowid;
const mkNode = (projectId, parentId, title, position, { role = ROLE_TOPIC, status = 'not_started', description = '' } = {}) => db.prepare(
    'INSERT INTO nodes (project_id, parent_id, title, position, role, status, description) VALUES (?, ?, ?, ?, ?, ?, ?)',
).run(projectId, parentId, title, position, role, status, description).lastInsertRowid;
let seq = 0;
const mkCards = (nodeId, total, met) => {
    for (let i = 0; i < total; i++) {
        const reviewed = i < met;
        db.prepare('INSERT INTO flashcards (node_id, front, back, review_count, last_reviewed) VALUES (?, ?, ?, ?, ?)')
            .run(nodeId, `f${++seq}`, `b${seq}`, reviewed ? 1 : 0, reviewed ? '2026-11-19T12:00:00.000Z' : null);
    }
};

// A course: sections, closed and open topics, one with taught material, cards on some.
const course = mk('Course', 'curriculum', 0);
const cRoot = mkNode(course, null, 'Course', 0);
const sec = mkNode(course, cRoot, 'Section', 0);
mkNode(course, sec, 'Closed topic', 0, { status: 'completed' });
mkNode(course, sec, 'Skipped topic', 1, { status: 'skipped' });
mkCards(mkNode(course, sec, 'Carded topic', 2, { status: 'in_progress' }), 12, 5);
mkNode(course, sec, 'Taught topic', 3, { description: 'x'.repeat(2000) });
// A deck with topics, and slices of card order beside them.
const deck = mk('Deck', 'deck', 1);
const dRoot = mkNode(deck, null, 'Deck', 0);
mkCards(mkNode(deck, dRoot, 'Core', 0), 40, 10);
mkCards(mkNode(deck, dRoot, 'Stage 1', 1, { role: ROLE_PAGINATION }), 30, 30);
// Card-order slices only: no topic row at all.
const slices = mk('Slices', 'deck', 2);
const sRoot = mkNode(slices, null, 'Slices', 0);
mkCards(mkNode(slices, sRoot, 'Stage 1', 0, { role: ROLE_PAGINATION }), 20, 7);
// Nothing in it.
const empty = mk('Empty', 'curriculum', 3);

const ids = [course, deck, slices, empty];
const all = projectProgressById(ids);
for (const [label, id] of [['a course', course], ['a deck', deck], ['card-order slices only', slices], ['an empty project', empty]]) {
    const one = projectProgress(id);
    const batch = all.get(id);
    check(`${label}: one project's progress equals the whole-library pass`,
        JSON.stringify(one) === JSON.stringify(batch), `one ${JSON.stringify(one)} vs all ${JSON.stringify(batch)}`);
}
// Another project's rows never leak in: the course's topics are its own four.
check('the course counts its own four topics, none of the deck\'s', projectProgress(course).totalTopics === 4,
    `got ${projectProgress(course).totalTopics}`);

// Read through the live_nodes view, the plan names the table, not the alias.
const plan = db.prepare(`EXPLAIN QUERY PLAN ${projectProgressSource()}`).all(course).map((r) => r.detail);
check('the single-project query searches the project index', plan.some((d) => /SEARCH (n|nodes) USING (COVERING )?INDEX \S*project/i.test(d)), plan.join(' | '));
check('…and never scans every node', !plan.some((d) => /^SCAN (n|nodes)\b/.test(d)), plan.join(' | '));

// ---- the course outline (GET /api/projects/:id/nodes) ----------------------
// The tree's payload carries card counts per topic. Grouped over the whole
// library they cost 5.6 ms of a 1,274-topic course's read on a library of
// 22,700 cards, against 2.0 ms grouped over the course's own cards. And it
// carries no topic's text: that is read when the topic is opened.
const nodesRoute = await import('../server/routes/nodes.js');
check('the outline query is exported for this check', typeof nodesRoute.outlineSource === 'function');
if (typeof nodesRoute.outlineSource === 'function') {
    const outlinePlan = db.prepare(`EXPLAIN QUERY PLAN ${nodesRoute.outlineSource()}`).all({ projectId: course }).map((r) => r.detail);
    check('the outline\'s card count searches the cards by topic', outlinePlan.some((d) => /SEARCH (f|flashcards) USING (COVERING )?INDEX \S*flashcards_node/i.test(d)), outlinePlan.join(' | '));
    check('…and never scans every card in the library', !outlinePlan.some((d) => /^SCAN (f|flashcards)\b/.test(d)), outlinePlan.join(' | '));
}

const { createServer } = await import('node:http');
const { createApp } = await import('../server/app.js');
const server = createServer(createApp());
const port = await new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server.address().port)));
const api = async (path, init) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, init);
    return { status: res.status, body: await res.json().catch(() => null) };
};
try {
    const taught = db.prepare("SELECT id FROM nodes WHERE project_id = ? AND title = 'Taught topic'").get(course).id;
    const carded = db.prepare("SELECT id FROM nodes WHERE project_id = ? AND title = 'Carded topic'").get(course).id;
    db.prepare('UPDATE nodes SET notes = ? WHERE id = ?').run('My own words.', carded);

    const { status, body: rows } = await api(`/projects/${course}/nodes`);
    check('the outline is served', status === 200 && Array.isArray(rows), `status ${status}`);
    const list = Array.isArray(rows) ? rows : [];
    const textKeys = list.filter((n) => 'description' in n || 'notes' in n).map((n) => n.title);
    check('no row of the outline carries a topic\'s text', list.length > 0 && textKeys.length === 0, textKeys.join(', '));
    const byId = new Map(list.map((n) => [n.id, n]));
    check('every row says which topic it is, by the name that outlives its number', list.every((n) => n.uuid === db.prepare('SELECT uuid FROM nodes WHERE id = ?').pluck().get(n.id)), JSON.stringify(list[0]));
    check('has_text says which topics have text: an Overview, or notes', byId.get(taught)?.has_text === true && byId.get(carded)?.has_text === true
        && list.filter((n) => n.has_text).length === 2, JSON.stringify(list.map((n) => [n.title, n.has_text])));
    check('the card counts are the course\'s own', byId.get(carded)?.cards === 12 && byId.get(carded)?.seen === 5,
        JSON.stringify(byId.get(carded)));
    check('a taught topic still weighs one unit', byId.get(taught)?.taught === 1, JSON.stringify(byId.get(taught)));

    const text = await api(`/nodes/${taught}/text`);
    check('an opened topic gets its Overview', text.status === 200 && text.body?.description === 'x'.repeat(2000) && text.body?.notes === '',
        `status ${text.status}`);
    const notes = await api(`/nodes/${carded}/text`);
    check('…and the learner\'s notes', notes.body?.notes === 'My own words.' && notes.body?.description === '', JSON.stringify(notes.body));
    check('a topic that is not there is a 404', (await api('/nodes/999999/text')).status === 404);

    const titles = await api(`/projects/${course}/nodes?shape=titles`);
    check('shape=titles sends the rows by name only', titles.status === 200 && titles.body?.length === list.length
        && titles.body.every((n) => Object.keys(n).sort().join() === 'id,is_note,parent_id,position,title'), JSON.stringify(titles.body?.[0]));
    check('an unknown shape is refused', (await api(`/projects/${course}/nodes?shape=all`)).status === 400);

    const sec = db.prepare("SELECT id FROM nodes WHERE project_id = ? AND title = 'Section'").get(course).id;
    const order = db.prepare('SELECT id FROM nodes WHERE parent_id = ? ORDER BY position').all(sec).map((r) => r.id).reverse();
    const moved = await api('/nodes/reorder', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nodeIds: order, parentId: sec }) });
    check('a reorder answers with the outline, no text', moved.status === 200 && Array.isArray(moved.body?.nodes) && moved.body.nodes.length > 0
        && moved.body.nodes.every((n) => !('description' in n) && !('notes' in n)), `status ${moved.status}`);
} finally {
    // Awaited: process.exit while a socket is still closing aborts Node on
    // Windows (libuv UV_HANDLE_CLOSING) after every check passed.
    await new Promise((r) => { server.closeAllConnections(); server.close(() => r()); });
}

db.close();
rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
