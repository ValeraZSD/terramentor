// tools/map-places-gates.mjs — the map keeps its places (server/mapPlaces.js).
//
// Run:  node tools/map-places-gates.mjs
//
// The claim: a learner who adds a course finds everything else where it was. So every check
// here compares two maps of one library, before and after something happened to it, and reads
// WHERE a topic lies the way the page does: from its region's direction and cap and its own
// offset. The vectors are written straight into the store (subjects as directions with a
// little noise), so what belongs together is known before the server is asked.
//
// A stub model answers region names, and counts how often it was asked.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';

const scratch = mkdtempSync(join(tmpdir(), 'map-places-gates-'));
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let asked = 0;
let answer = null;      // what the model says next; null = a new made-up name each time
const letters = (n) => String.fromCharCode(97 + (n % 26)) + String.fromCharCode(97 + (Math.floor(n / 26) % 26));
const stub = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
        asked++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ name: answer ?? `Land ${letters(asked)}` }) } }] }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';

const B = new URL('../server/', import.meta.url).href;
const { default: db, vecAvailable } = await import(B + 'database.js');
const { ensureVecTable, enqueueVectorJob } = await import(B + 'embeddings.js');
const { buildAtlas, invalidateAtlas } = await import(B + 'atlas.js');
const { setRegionName } = await import(B + 'regionNaming.js');
const { capsFor, growMap } = await import(B + 'mapPlaces.js');
const { angleBetween, shortOfPole, worstOverlap } = await import(B + 'globe.js');
const { routes } = await import(B + 'routes/atlas.js');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra !== '' ? ` — ${extra}` : ''}`); }
};
const finish = async () => {
    await new Promise(r => stub.close(r));
    try { db.close(); } catch { }
    try { rmSync(scratch, { recursive: true, force: true }); } catch { }
    process.exitCode = fail ? 1 : 0;
};

if (!vecAvailable) {
    console.log('SKIPPED: sqlite-vec is not available on this build, so there is no map to keep.');
    await finish();
    process.exit(0);
}
if (!db.name.startsWith(scratch)) { console.log(`  FAIL  the gate is not on its scratch library — ${db.name}`); process.exit(1); }

// ---- the fixture ------------------------------------------------------------
const setSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
setSetting.run('embedding_provider', 'openai');
setSetting.run('embedding_model', 'space-one');
const naming = (on) => setSetting.run('ai_enabled', on ? 'true' : 'false');
naming(false);

let seed = 7;
const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
let DIM = 48;
const unit = (v) => { const n = Math.hypot(...v); return v.map(x => x / n); };
const subject = () => unit(Array.from({ length: DIM }, gauss));
/** A topic of a subject: its direction with a little of its own. `spread` 0.2 leaves two of one subject about 0.96 alike. */
const topicOf = (s, spread = 0.2) => { const own = unit(Array.from({ length: DIM }, gauss)); return unit(s.map((x, d) => x + own[d] * spread)); };

const putVector = (id, v, hash = `text ${id}`) => {
    db.prepare('DELETE FROM vec_nodes WHERE rowid = ?').run(BigInt(id));
    db.prepare('INSERT INTO vec_nodes (rowid, embedding) VALUES (?, ?)').run(BigInt(id), Buffer.from(Float32Array.from(v).buffer));
    db.prepare('INSERT OR REPLACE INTO node_embeddings (node_id, text_hash, model, status) VALUES (?, ?, ?, ?)').run(id, hash, 'space-one', 'indexed');
};
let made = 0;
const addTopic = (project, v, title = `Topic ${letters(made++)}${letters(made * 7)}`) => {
    const id = Number(db.prepare('INSERT INTO nodes (project_id, title) VALUES (?, ?)').run(project, title).lastInsertRowid);
    if (v) putVector(id, v);
    return id;
};
const addProject = (name) => Number(db.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid);
const addCourse = (name, subjects, each, spread) => { const p = addProject(name); return { p, ids: subjects.flatMap(s => Array.from({ length: each }, () => addTopic(p, topicOf(s, spread)))) }; };
const wipe = () => { for (const t of ['nodes', 'projects', 'vec_nodes', 'region_names', 'region_name_failures', 'map_state']) db.prepare(`DELETE FROM ${t}`).run(); invalidateAtlas(); };

// ---- reading a map ----------------------------------------------------------
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** Where every topic lies on the globe: off its region's middle on the plane there, as the page draws it. */
const placesOf = (map) => {
    const out = new Map();
    for (const r of map.regions) {
        const u = unit(r.u), e1 = unit(cross(Math.abs(u[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1], u)), e2 = unit(cross(u, e1));
        for (const t of r.topics) {
            const x = (t.x - r.x) / r.radius * r.cap, y = (t.y - r.y) / r.radius * r.cap;
            out.set(t.id, unit(u.map((v, k) => v + e1[k] * x + e2[k] * y)));
        }
    }
    return out;
};
const DEG = 180 / Math.PI;
const movesOf = (a, b) => { const A = placesOf(a), B2 = placesOf(b); return [...A.keys()].filter(id => B2.has(id)).map(id => angleBetween(A.get(id), B2.get(id)) * DEG).sort((x, y) => x - y); };
const median = (a) => a[Math.floor(a.length / 2)] ?? 0;
const homeOf = (map, id) => map.regions.find(r => r.topics.some(t => t.id === id));
/** The same region, and the same spot inside it, whatever size the region is drawn at. */
const sameSeat = (a, b, id) => {
    const [p, q] = [a, b].map(m => { const r = homeOf(m, id), t = r.topics.find(x => x.id === id); return [r.id, (t.x - r.x) / r.radius, (t.y - r.y) / r.radius]; });
    return p[0] === q[0] && Math.hypot(p[1] - q[1], p[2] - q[2]) < 1e-3;
};
const togetherIn = (map, ids) => ids.filter(id => homeOf(map, id) === homeOf(map, ids[0])).length;
const noOverlap = (map) => worstOverlap(map.regions.map(r => r.u), map.regions.map(r => r.cap)) <= 1.001;
const rows = () => JSON.stringify([db.prepare('SELECT * FROM map_regions ORDER BY id').all(), db.prepare('SELECT * FROM map_places ORDER BY node_id').all()]);
const settled = () => enqueueVectorJob(async () => { });

ensureVecTable(DIM, 'vec_nodes');
const S = Array.from({ length: 24 }, subject);

// ---- a course joins ---------------------------------------------------------
console.log('\n--- a course joins the library ---');
const first = addCourse('First', S.slice(0, 5), 9);
const second = addCourse('Second', S.slice(5, 9), 8);
const one = await buildAtlas();
check('the first map is drawn', one.available && one.stats.mapped === 77, one.reason || one.stats.mapped);
check('...with each subject in a place of its own', S.slice(0, 5).every((_, i) => togetherIn(one, first.ids.slice(i * 9, i * 9 + 9)) === 9), one.regions.map(r => r.size).join(' '));
check('...and it is stored, every topic once', db.prepare('SELECT COUNT(*) c FROM map_places').get().c === 77);
const stored = rows();
invalidateAtlas();
const oneAgain = await buildAtlas({ refresh: true });
check('drawn again from what is stored, it is the same map',
    JSON.stringify(oneAgain.regions) === JSON.stringify(one.regions));
check('...and nothing was written', rows() === stored);

const third = addCourse('Third', S.slice(9, 12), 10);
const two = await buildAtlas();
const step = movesOf(one, two);
check('every earlier topic is still on the map', step.length === 77);
const centres = one.regions.map(r => angleBetween(r.u, two.regions.find(o => o.id === r.id).u) * DEG).sort((x, y) => x - y);
check('a new course moves the regions by a hair', median(centres) < 1 && centres.at(-1) < 5, `median ${median(centres).toFixed(2)}°, most ${centres.at(-1).toFixed(2)}°`);
// Every region is drawn a little smaller, being a smaller share of what is there now.
check('...and their topics little more', median(step) < 4 && step.at(-1) < 8, `median ${median(step).toFixed(2)}°, most ${step.at(-1).toFixed(2)}°`);
check('...in the regions they were in', one.regions.every(r => { const now = homeOf(two, r.topics[0].id); return r.topics.every(t => homeOf(two, t.id) === now) && now.signature === r.signature && now.id === r.id; }));
check('the new subjects have regions of their own', [0, 1, 2].every(i => { const ids = third.ids.slice(i * 10, i * 10 + 10); return togetherIn(two, ids) === 10 && homeOf(two, ids[0]).size === 10; }), two.regions.map(r => r.size).join(' '));
check('no two regions overlap', noOverlap(two));
check('no land reaches a pole', two.regions.every(r => shortOfPole(Math.asin(r.u[2]), r.cap) < 0.02), Math.max(...two.regions.map(r => shortOfPole(Math.asin(r.u[2]), r.cap))).toFixed(3));
// What the store replaces, on this same library: a whole new layout.
const apart = await buildAtlas({ regionSimilarity: two.stats.regionSimilarity });
check('a layout from nothing would have moved them all', median(movesOf(one, apart)) > 15, `${median(movesOf(one, apart)).toFixed(1)}°`);
check('a map asked for at another similarity is not kept', JSON.stringify((await buildAtlas({ refresh: true })).regions) === JSON.stringify(two.regions));

console.log('\n--- topics that arrive a few at a time ---');
const fourth = addProject('Fourth');
const slow = [];
for (let i = 0; i < 4; i++) { slow.push(addTopic(fourth, topicOf(S[12]))); slow.push(addTopic(fourth, topicOf(S[0]))); await buildAtlas(); }
const three = await buildAtlas();
const fresh = slow.filter((_, i) => i % 2 === 0), known = slow.filter((_, i) => i % 2 === 1);
check('one topic at a time of a new subject still founds its region', togetherIn(three, fresh) === 4 && homeOf(three, fresh[0]).size === 4, fresh.map(id => homeOf(three, id).size).join(' '));
check('...and those of a known subject join it', known.every(id => homeOf(three, id) === homeOf(three, first.ids[0])));
check('a joining topic moves nobody in its region', first.ids.slice(0, 9).every(id => sameSeat(two, three, id)));
check('...and sits on nobody', (() => {
    const r = homeOf(three, first.ids[0]);
    return r.topics.every((a, i) => r.topics.every((b, j) => i >= j || Math.hypot(a.x - b.x, a.y - b.y) > r.topicRadius));
})());

// ---- what leaves, and comes back --------------------------------------------
console.log('\n--- what is hidden keeps its place ---');
const archive = (p, on) => db.prepare('UPDATE projects SET status = ? WHERE id = ?').run(on ? 'archived' : 'active', p);
archive(second.p, true);
const without = await buildAtlas();
check('an archived course is off the map', second.ids.every(id => !homeOf(without, id)));
check('...and the rest stays', median(movesOf(three, without)) < 1.5, `${median(movesOf(three, without)).toFixed(2)}°`);
archive(second.p, false);
const back = await buildAtlas();
const returned = second.ids.map(id => angleBetween(placesOf(three).get(id), placesOf(back).get(id)) * DEG);
check('taken out of the archive, it lies where it lay', Math.max(...returned) < 0.05, `${Math.max(...returned).toFixed(3)}°`);
const gone = first.ids[3];
db.prepare(`UPDATE nodes SET deleted_at = '2026-01-01T00:00:00.000Z' WHERE id = ?`).run(gone);
await buildAtlas();
addTopic(fourth, topicOf(S[0]));    // something is seated, so the map is written while it is in the bin
await buildAtlas();
db.prepare('UPDATE nodes SET deleted_at = NULL WHERE id = ?').run(gone);
const undone = await buildAtlas();
check('a topic back from the bin lies where it lay', sameSeat(back, undone, gone));
db.prepare('DELETE FROM nodes WHERE id = ?').run(gone);
check('a deleted topic leaves no place behind', !db.prepare('SELECT 1 FROM map_places WHERE node_id = ?').get(gone));

// ---- text that changes ------------------------------------------------------
console.log('\n--- a topic is rewritten ---');
const wanderer = first.ids[12];
const before = await buildAtlas();
putVector(wanderer, topicOf(S[1]), 'the same subject, other words');
const same = await buildAtlas({ refresh: true });
check('rewritten within its subject, it stays put', angleBetween(placesOf(before).get(wanderer), placesOf(same).get(wanderer)) * DEG < 0.05);
putVector(wanderer, topicOf(S[10]), 'another subject');
const left = await buildAtlas({ refresh: true });
check('given another subject, it moves there', homeOf(left, wanderer) === homeOf(left, third.ids[10]));
db.prepare('DELETE FROM node_embeddings').run();
check('indexing everything again moves nothing', median(movesOf(left, await buildAtlas({ refresh: true }))) === 0);
for (const id of db.prepare('SELECT id FROM nodes').pluck().all()) db.prepare('INSERT INTO node_embeddings (node_id, text_hash, model, status) VALUES (?, ?, ?, ?)').run(id, `text ${id} again`, 'space-one', 'indexed');
check('...nor does the end of it', movesOf(left, await buildAtlas({ refresh: true })).at(-1) < 0.05);

// ---- names ------------------------------------------------------------------
console.log('\n--- a region keeps its name ---');
naming(true);
await buildAtlas({ refresh: true }); await settled();
const named = await buildAtlas({ refresh: true }); await settled();
const nameable = named.regions.filter(r => r.size > 1);
check('every region of two or more was named', nameable.every(r => r.labelSource === 'model'), nameable.filter(r => r.labelSource !== 'model').length);
let count = asked;
const extra = addTopic(fourth, topicOf(S[0]));
const grew = await buildAtlas(); await settled();
check('a region one topic larger has the name it had', homeOf(grew, extra).label === homeOf(named, first.ids[0]).label);
check('...and no model was asked', asked === count, asked - count);
const mine = homeOf(grew, first.ids[20]);
setRegionName(mine.signature, 'My own name', mine.size); invalidateAtlas();
for (let i = 0; i < 12; i++) { addTopic(fourth, topicOf(S[2])); addTopic(fourth, topicOf(S[3])); }
count = asked;
const doubled = await buildAtlas(); await settled();
const other = homeOf(doubled, first.ids[30]);
check('a name the learner gave outlives any growth', homeOf(doubled, first.ids[20]).label === 'My own name' && homeOf(doubled, first.ids[20]).labelSource === 'user');
check('a model’s name stands until a better one comes', other.label === homeOf(grew, first.ids[30]).label);
check('...which is asked for once the region is half as large again', asked === count + 1, asked - count);
const renamed = await buildAtlas({ refresh: true }); await settled();
check('...and arrives', homeOf(renamed, first.ids[30]).label !== other.label);
check('...and is not asked for twice', asked === count + 1, asked - count);
naming(false);

// ---- the limits -------------------------------------------------------------
console.log('\n--- a region too large, and too many regions ---');
wipe();
const two2 = addProject('Halves');
const a = subject(), b = unit(a.map((x, d) => x + topicOf(S[0], 0)[d] * 0.75));
const left1 = Array.from({ length: 16 }, () => addTopic(two2, topicOf(a)));
for (const s of S.slice(0, 6)) for (let i = 0; i < 8; i++) addTopic(two2, topicOf(s));
const small = await buildAtlas();
setRegionName(homeOf(small, left1[0]).signature, 'The first half', 16); invalidateAtlas();
for (let i = 0; i < 9; i++) addTopic(two2, topicOf(a));
const right = Array.from({ length: 5 }, () => addTopic(two2, topicOf(b)));
const wide = await buildAtlas();
check('a region past the limit is cut where its topics part', homeOf(wide, left1[0]) !== homeOf(wide, right[0]) && togetherIn(wide, right) === 5, wide.regions.map(r => r.size).join(' '));
check('...the half with the earlier topics keeps the name', homeOf(wide, left1[0]).label === 'The first half');
check('...and lies beside the other', angleBetween(homeOf(wide, left1[0]).u, homeOf(wide, right[0]).u) < 3 * (homeOf(wide, left1[0]).cap + homeOf(wide, right[0]).cap));
check('...while the rest stays', median(movesOf(small, wide)) < 3, `${median(movesOf(small, wide)).toFixed(2)}°`);

// Past the limit on regions, straight at the arithmetic: 12 regions, 10 allowed.
{
    const region = (id, s, n) => { const members = Array.from({ length: n }, (_, k) => ({ id: id * 100 + k, vec: Float32Array.from(topicOf(s)) })); return { id, key: `key ${id}`, u: unit([Math.cos(id), Math.sin(id), (id % 5) / 5 - 0.4]), labelId: null, labelSize: 0, size: n, members, off: new Map(members.map((m, k) => [m.id, [k / n - 0.5, 0]])), loose: new Set() }; };
    const twelve = S.slice(0, 12).map((s, i) => region(i, s, 4 + i));
    const all = twelve.flatMap(r => r.members.map(m => m.id));
    const kept = await growMap(twelve, [{ id: 9999, vec: Float32Array.from(topicOf(S[11])) }], { threshold: 0.6, limit: 10, arrange: () => new Map() });
    check('past the limit the smallest regions join others', kept.length === 10 && !kept.some(r => r.id === 0) && [4, 5, 6, 7, 8, 9, 10, 11].every(id => kept.some(r => r.id === id)), kept.map(r => r.id).join(' '));
    check('...and no topic is lost', JSON.stringify(kept.flatMap(r => r.members.map(m => m.id)).sort((x, y) => x - y)) === JSON.stringify([...all, 9999].sort((x, y) => x - y)));
    check('...each with a place inside its region', kept.every(r => r.members.every(m => Math.hypot(...r.off.get(m.id)) <= 1)));
    const caps = capsFor([[1, 0, 0], [Math.cos(0.1), Math.sin(0.1), 0], [0, 0, 1]], [40, 40, 5]);
    check('caps shrink together until none overlap, and no further', worstOverlap([[1, 0, 0], [Math.cos(0.1), Math.sin(0.1), 0]], caps.slice(0, 2)) <= 1 && caps[0] > 0.045, caps.map(c => c.toFixed(3)).join(' '));
}

// ---- a whole new layout -----------------------------------------------------
console.log('\n--- drawn again, only when asked ---');
for (const s of S.slice(12, 20)) for (let i = 0; i < 6; i++) addTopic(two2, topicOf(s));
const asGrown = await buildAtlas();
const route = routes.calls.find(c => c.method === 'post' && c.args[0] === '/api/atlas/redraw');
const redrawn = await new Promise((done) => route.args.at(-1)({ query: {}, body: {} }, { status() { return this; }, json: done }));
check('drawing the map again moves it', median(movesOf(asGrown, redrawn)) > 5, `${median(movesOf(asGrown, redrawn)).toFixed(1)}°`);
check('...keeps the name of a region that is still there', homeOf(redrawn, left1[0]).label === 'The first half');
check('...and is what stands from then on', JSON.stringify((await buildAtlas()).regions) === JSON.stringify(redrawn.regions));

console.log('\n--- another embedding model ---');
setSetting.run('embedding_model', 'space-two');
const T = Array.from({ length: 24 }, subject);
const ids = db.prepare('SELECT id FROM nodes ORDER BY id').pluck().all();
ensureVecTable(DIM, 'vec_nodes');
ids.slice(0, 20).forEach((id, i) => putVector(id, topicOf(T[i % 3])));
const during = await buildAtlas({ refresh: true });
check('while the library is indexed again, topics show where they were', during.stats.mapped === 20 && [...placesOf(during)].every(([id]) => homeOf(during, id).signature === homeOf(redrawn, id).signature));
const held = db.prepare('SELECT COUNT(*) c FROM map_places').get().c;
check('...and no place is given up', held === ids.length, `${held} of ${ids.length}`);
ids.slice(20).forEach((id, i) => putVector(id, topicOf(T[3 + (i % 9)])));
const anew = await buildAtlas({ refresh: true });
check('once it is done, the map is laid out from the new vectors', togetherIn(anew, ids.slice(0, 20).filter((_, i) => i % 3 === 0)) === 7 && anew.stats.mapped === ids.length);
invalidateAtlas();
check('...once', JSON.stringify((await buildAtlas()).regions) === JSON.stringify(anew.regions));

console.log('\n--- a library half indexed for the first time ---');
wipe();
const half = addProject('Half');
for (let i = 0; i < 30; i++) addTopic(half, i < 12 ? topicOf(S[i % 2]) : null);
const partial = await buildAtlas();
check('what has a vector is drawn', partial.stats.mapped === 12);
check('...and no place is kept yet', db.prepare('SELECT COUNT(*) c FROM map_places').get().c === 0);

console.log(`\n${pass} passed, ${fail} failed`);
await finish();
