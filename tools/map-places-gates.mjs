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
let vectorsFor = null;  // what an embedding request is answered with
let answer = null;      // what the model says next; null = a new made-up name each time
const letters = (n) => String.fromCharCode(97 + (n % 26)) + String.fromCharCode(97 + (Math.floor(n / 26) % 26));
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (req.url.endsWith('/embeddings')) return res.end(JSON.stringify({ data: vectorsFor([].concat(JSON.parse(body).input)) }));
        asked++;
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
const { buildAtlas, invalidateAtlas, redrawAtlas } = await import(B + 'atlas.js');
const { regionSignature, setRegionName } = await import(B + 'regionNaming.js');
const { capsFor, gatherCourses, growMap, offer, placeTopics, regionKeys, vectorSpace } = await import(B + 'mapPlaces.js');
const { angleBetween, moveAlong, shortOfPole, spareTangent, worstOverlap } = await import(B + 'globe.js');
const { mapArrivals } = await import(B + 'atlasArrivals.js'); const { listTasks } = await import(B + 'tasks.js');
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
const placed = (id) => !!db.prepare('SELECT 1 FROM map_places WHERE node_id = ?').get(id);
const settled = () => enqueueVectorJob(async () => { });

ensureVecTable(DIM, 'vec_nodes');
const S = Array.from({ length: 24 }, subject);

// ---- a course joins ---------------------------------------------------------
console.log('\n--- a course joins the library ---');
const first = addCourse('First', S.slice(0, 5), 9);
const second = addCourse('Second', S.slice(5, 9), 8);
const one = await buildAtlas();
check('the first map is drawn', one.available && one.stats.mapped === 77, one.reason || one.stats.mapped);
check('...with each subject in a place of its own', S.slice(0, 5).every((_, i) => togetherIn(one, first.ids.slice(i * 9, i * 9 + 9)) === 9 && homeOf(one, first.ids[i * 9]).size === 9), one.regions.map(r => r.size).join(' '));
check('...and it is stored, every topic once', db.prepare('SELECT COUNT(*) c FROM map_places').get().c === 77);
const stored = rows();
invalidateAtlas();
const oneAgain = await buildAtlas({ refresh: true });
check('drawn again from what is stored, it is the same map',
    JSON.stringify(oneAgain.regions) === JSON.stringify(one.regions));
check('...and nothing was written', rows() === stored);

const third = addCourse('Third', S.slice(9, 12), 10);
const writes = db.prepare('SELECT total_changes()').pluck(), wrote = writes.get();
const two = await buildAtlas();
check('...and only what is new is written, not the whole map', writes.get() - wrote < 77, writes.get() - wrote);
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
check('...and the likeness that makes a region is still the first map\'s', two.stats.regionSimilarity === one.stats.regionSimilarity);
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
const hurried = addTopic(fourth, topicOf(S[1])), beside = addTopic(fourth, topicOf(S[1]));
const meanwhile = buildAtlas();
db.prepare('DELETE FROM nodes WHERE id = ?').run(hurried);
const stays = addTopic(fourth, topicOf(S[2]));
await meanwhile;
check('a topic deleted while the map is worked out does not cost it the rest', placed(beside) && !placed(hurried));
const [shown, whole] = await Promise.all([buildAtlas(), buildAtlas({ includeArchived: true })]);
check('two maps asked for at once seat a new topic in one place', sameSeat(shown, whole, stays));
check('a deleted topic leaves no place behind', !placed(gone));
const noted = addCourse('Notes', [S[23]], 6);
const wasTopics = await buildAtlas();
const asNote = db.prepare('UPDATE nodes SET is_note = ? WHERE id = ?');
for (const id of noted.ids) asNote.run(1, id);
addTopic(fourth, topicOf(S[2]));
await buildAtlas();
check('topics made notes give up their ground', !db.prepare('SELECT 1 FROM map_regions WHERE id = ?').get(homeOf(wasTopics, noted.ids[0]).id) && !noted.ids.some(placed));
db.prepare('DELETE FROM nodes WHERE project_id = ?').run(noted.p);
const cracked = addTopic(fourth, topicOf(S[2]).map((x, d) => (d === 3 ? NaN : x)));
const sound = addTopic(fourth, topicOf(S[2]));
const around = await buildAtlas();
check('a vector that is not all numbers costs only its own topic', placed(sound) && !homeOf(around, cracked), around.reason ?? '');
db.prepare('DELETE FROM nodes WHERE id = ?').run(cracked);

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
check('indexing everything again moves nothing', movesOf(left, await buildAtlas({ refresh: true })).at(-1) < 1e-4);
const [meant, was] = [first.ids[20], db.prepare('SELECT embedding FROM vec_nodes WHERE rowid = ?').pluck().get(BigInt(first.ids[20]))];
putVector(meant, topicOf(S[10]), 'rewritten meanwhile');
check('...but a topic rewritten meanwhile is seen to be', homeOf(await buildAtlas({ refresh: true }), meant) !== homeOf(left, meant)
    && db.prepare('SELECT region_id FROM map_places WHERE node_id = ?').pluck().get(meant) === homeOf(left, third.ids[10]).id);
putVector(meant, Array.from(new Float32Array(was.buffer, was.byteOffset, DIM)), 'and put back');
await buildAtlas({ refresh: true });
for (const id of db.prepare('SELECT id FROM nodes').pluck().all()) db.prepare('INSERT OR REPLACE INTO node_embeddings (node_id, text_hash, model, status) VALUES (?, ?, ?, ?)').run(id, `text ${id} again`, 'space-one', 'indexed');
const over = await buildAtlas({ refresh: true });
check('...nor does the end of it', first.ids.filter(id => id !== meant && homeOf(left, id)).every(id => sameSeat(left, over, id)));

putVector(wanderer, topicOf(S[21]), 'like nothing here');
await buildAtlas({ refresh: true });
const guestOf = db.prepare('SELECT loose FROM map_places WHERE node_id = ?').pluck();
check('rewritten to something like nothing here, it is a guest and says nothing about its region', guestOf.get(wanderer) === 1);
putVector(wanderer, topicOf(S[10]), 'another subject again');
await buildAtlas({ refresh: true });
check('...until it is something again', guestOf.get(wanderer) === 0);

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
const labelled = () => db.prepare('SELECT label_node_id AS id, label_size AS size FROM map_regions WHERE id = ?').get(homeOf(renamed, first.ids[0]).id);
const label = labelled();
const plus = addTopic(fourth, topicOf(S[0])); await buildAtlas();
check('the topic a plain label is read off stays when one more joins', labelled().id === label.id && labelled().size === label.size);
const many = Array.from({ length: 7 }, () => addTopic(fourth, topicOf(S[0]))); await buildAtlas();
check('...and is looked for again once the region has outgrown it', labelled().size >= label.size * 1.5, `${label.size} -> ${labelled().size}`);
for (const id of [plus, ...many]) db.prepare('DELETE FROM nodes WHERE id = ?').run(id);

// ---- archived, and the map drawn again --------------------------------------
console.log('\n--- an archived course and the rest of the map ---');
addTopic(second.p, topicOf(S[5]));      // no longer the topics it started with
const theirs = homeOf(await buildAtlas(), second.ids[0]);
setRegionName(theirs.signature, 'Kept in the archive', theirs.size); invalidateAtlas();
const onMap = await buildAtlas();
archive(second.p, true);
await buildAtlas();
const drawnAgain = buildAtlas({ redraw: true });
const asked2 = await buildAtlas();
check('asked for while it is drawn again, the map is the new one', JSON.stringify(asked2.regions) === JSON.stringify((await drawnAgain).regions));
addTopic(fourth, topicOf(S[1]));
const begun = buildAtlas({ refresh: true }), overtaken = buildAtlas({ redraw: true });
const after = buildAtlas({ refresh: true }), twice = buildAtlas({ redraw: true });
check('the same question asked during a redraw is not answered with the map from before it', after !== begun && twice === overtaken);
await begun;
check('...also when a map begun before it comes out first', JSON.stringify((await buildAtlas()).regions) === JSON.stringify((await overtaken).regions));
check('...and is answered with the new one', JSON.stringify((await after).regions) === JSON.stringify((await overtaken).regions) && JSON.stringify((await begun).regions) !== JSON.stringify((await overtaken).regions));
{
    const long = buildAtlas({ redraw: true });
    db.prepare(`UPDATE nodes SET status = 'completed' WHERE id = ?`).run(first.ids[0]);
    check('a redraw asked for again is the same one, also when a topic was finished since', buildAtlas({ redraw: true }) === long);
    const [asked, once] = await Promise.all([redrawAtlas({ press: 'x' }), long]);
    check('...also by the page that could not wait for it', asked === once);
}
archive(second.p, false);
const reopened = await buildAtlas();
check('a region of an archived course has its name after that', homeOf(reopened, second.ids[0]).label === 'Kept in the archive');
for (const p of db.prepare('SELECT id FROM projects').pluck().all()) archive(p, true);
const only = addCourse('The only one', S.slice(20, 23), 5);
const alone = await buildAtlas();
check('a course begun when all others are archived has its map', alone.stats.mapped === 15 && togetherIn(alone, only.ids.slice(0, 5)) === 5 && noOverlap(alone));
for (const p of db.prepare('SELECT id FROM projects').pluck().all()) archive(p, false);
check('...and theirs are where they were', median(movesOf(reopened, await buildAtlas())) < 1.5 && movesOf(onMap, reopened).length === onMap.stats.mapped);

for (const id of only.ids) db.prepare('DELETE FROM nodes WHERE id = ?').run(id);
addTopic(fourth, topicOf(S[0]));
await buildAtlas();
check('a region whose topics are all deleted gives up its ground', db.prepare('SELECT COUNT(*) FROM map_regions WHERE id NOT IN (SELECT region_id FROM map_places)').pluck().get() === 0
    && !db.prepare('SELECT 1 FROM map_regions WHERE id = ?').get(homeOf(alone, only.ids[0]).id));

// ---- the limits -------------------------------------------------------------
console.log('\n--- a region too large, and too many regions ---');
wipe();
const two2 = addProject('Halves');
const a = subject(), b = unit(a.map((x, d) => x + topicOf(S[0], 0)[d] * 0.75));
const left1 = Array.from({ length: 16 }, () => addTopic(two2, topicOf(a)));
for (const s of S.slice(0, 6)) for (let i = 0; i < 8; i++) addTopic(two2, topicOf(s));
const small = await buildAtlas();
setRegionName(homeOf(small, left1[0]).signature, 'The first half', 16); invalidateAtlas();
for (let i = 0; i < 7; i++) addTopic(two2, topicOf(a));
const right = Array.from({ length: 5 }, () => addTopic(two2, topicOf(b)));
const wide = await buildAtlas();
check('a region past the limit is cut where its topics part', homeOf(wide, left1[0]) !== homeOf(wide, right[0]) && togetherIn(wide, right) === 5, wide.regions.map(r => r.size).join(' '));
const holds = (r) => left1.filter(id => homeOf(wide, id) === r).length;
const halves = [...new Set(left1.map(id => homeOf(wide, id)))].sort((p, q) => holds(q) - holds(p));
const insider = left1.find(id => homeOf(wide, id) === halves[0]);
check('...the half with the earlier topics keeps the name', halves[0].label === 'The first half' && halves.slice(1).every(r => r.label !== 'The first half'));
check('...and lies beside the other', angleBetween(homeOf(wide, left1[0]).u, homeOf(wide, right[0]).u) < 3 * (homeOf(wide, left1[0]).cap + homeOf(wide, right[0]).cap));
check('...while the rest stays', median(movesOf(small, wide)) < 3, `${median(movesOf(small, wide)).toFixed(2)}°`);

// Past the limit on regions, straight at the arithmetic: 12 regions, 10 allowed.
{
    const region = (id, s, n) => { const members = Array.from({ length: n }, (_, k) => ({ id: id * 100 + k, vec: Float32Array.from(topicOf(s)) })); return { id, key: `key ${id}`, u: unit([Math.cos(id), Math.sin(id), (id % 5) / 5 - 0.4]), labelId: null, labelSize: 0, size: n, members, away: [], off: new Map(members.map((m, k) => [m.id, [k / n - 0.5, 0]])), loose: new Set() }; };
    // Regions in pairs, 0 and 1, 2 and 3, each most like the other of its pair and on the other side of the globe from it;
    // the pairs named in `beside` lie next to each other. No two overlap: these are the corners of an icosahedron.
    const G = (1 + Math.sqrt(5)) / 2, corners = [[0, 1, G], [0, -1, G], [1, G, 0], [-1, G, 0], [G, 0, 1], [G, 0, -1]].map(unit);
    const kindOf = (i) => (i % 2 ? unit(S[i >> 1].map((x, d) => x + S[12 + (i >> 1)][d] * 0.9)) : S[i >> 1]);
    const paired = (sizes, beside = []) => sizes.map((n, i) => {
        const r = region(i, kindOf(i), n), far = corners[i >> 1].map(x => -x);
        r.u = i % 2 ? far : beside.includes(i >> 1) ? moveAlong(far, spareTangent(far, 0), 35 / DEG) : corners[i >> 1];
        return r;
    });
    const twelve = paired([4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], [0, 1]);
    const inBin = { node_id: 1, x: twelve[0].off.get(3)[0], y: 0, loose: 0, text_hash: null };
    twelve[0].away = [inBin]; twelve[0].size++;
    const all = twelve.flatMap(r => r.members.map(m => m.id));
    const kept = await growMap(twelve, [{ id: 9999, vec: Float32Array.from(topicOf(kindOf(11))) }], { threshold: 0.6, limit: 10, arrange: () => new Map() });
    check('past the limit the smallest regions join the neighbour they are most like', kept.map(r => r.id).join() === '1,3,4,5,6,7,8,9,10,11'
        && [[1, 0], [3, 2]].every(([host, gone]) => kept.find(r => r.id === host).members.filter(m => Math.floor(m.id / 100) === gone).length === twelve[gone].members.length), kept.map(r => r.id).join(' '));
    check('...and no topic is lost', JSON.stringify(kept.flatMap(r => r.members.map(m => m.id)).sort((x, y) => x - y)) === JSON.stringify([...all, 9999].sort((x, y) => x - y)));
    check('...each with a place inside its region', kept.every(r => r.members.every(m => Math.hypot(...r.off.get(m.id)) <= 1)));
    check('...nor one in the bin', kept.reduce((n, r) => n + r.away.length, 0) === 1 && kept.every(r => r.size === r.members.length + r.away.length));
    {
        const host = kept.find(r => r.id === 1), p = host.away[0], far = (id) => { const o = host.off.get(id); return Math.hypot(o[0] - p.x, o[1] - p.y); };
        check('...which lies in the joined region beside the topic it lay beside, and on nobody', p !== inBin && far(3) < 2.5 / Math.sqrt(host.size) && host.members.every(m => far(m.id) > 0.05), `${far(3).toFixed(2)}, nearest ${Math.min(...host.members.map(m => far(m.id))).toFixed(2)} of ${host.size}`);
    }
    // A whole library at once: every pair of topics is compared once, and a topic asks the seats near it only.
    {
        let compared = 0, asked = 0;
        const counted = (id) => { const vec = Float32Array.from(topicOf(S[13])); return { id, get vec() { compared++; return vec; } }; };
        const home = { ...region(30, S[13], 0), members: Array.from({ length: 100 }, (_, k) => counted(3000 + k)), size: 100 };
        // A place that counts how often it is worked with.
        home.off = new Map(home.members.map((m, k) => { const x = Math.cos(k * 2.4) * Math.sqrt(k) / 10; return [m.id, [{ valueOf: () => { asked++; return x; } }, Math.sin(k * 2.4) * Math.sqrt(k) / 10]]; }));
        const come = Array.from({ length: 200 }, (_, k) => counted(3100 + k)), pairs = 200 * 100 + 200 * 199 / 2;
        const [all200] = await growMap([home], come, { threshold: 0.6, limit: 1, arrange: () => new Map() });
        check('200 topics into one region: no pair is compared twice', all200.members.length === 300 && compared < 2 * pairs + 3 * 300 * DIM, `${compared} readings for ${pairs} pairs`);
        check('...and no seat asks about a topic far from it', asked < 100 * 600 * 30, `${asked} readings of 100 places in 600 seatings`);
    }
    // A topic is seated in the middle of the three it is like; with one from the bin there, beside it.
    {
        const seatOf = async (away) => {
            const r = region(31, S[13], 3);
            r.off = new Map(r.members.map((m, k) => [m.id, [Math.cos(k * 2.0944) * 0.6, Math.sin(k * 2.0944) * 0.6]]));
            r.members.forEach(m => { m.vec = Float32Array.from(S[13]); }); r.away = away; r.size += away.length;
            const [one] = await growMap([r], [{ id: 9999, vec: Float32Array.from(S[13]) }], { threshold: 0.6, limit: 1, arrange: () => new Map() });
            return Math.hypot(...one.off.get(9999));
        };
        const alone = await seatOf([]), beside = await seatOf([{ node_id: 1, x: 0, y: 0, loose: 0, text_hash: null }]);
        check('a new topic keeps off the seat of one in the bin', alone < 0.1 && beside > 0.3, `${alone.toFixed(2)} ${beside.toFixed(2)}`);
    }
    {
        const near = [], [one, two, three] = [{}, {}, {}];
        for (const [item, s] of [[one, 0.9], [two, 0.8], [one, 0.9], [three, 0.7]]) offer(near, item, s);
        check('the three most alike are three topics, also when one is shown twice', near.map(n => n.item).every((n, i) => n === [one, two, three][i]) && near.length === 3);
    }
    // One region holding two kinds that are alike enough to have been seated together.
    const [p, q] = [S[13], unit(S[13].map((x, d) => x + S[14][d] * 0.8))];
    const both = region(0, p, 20), more = region(1, q, 20);
    both.members.push(...more.members); more.members.forEach((m, k) => both.off.set(m.id, [k / 20 - 0.5, 0.5])); both.size = 42; both.key = 'key both';
    // Two in the bin, each where a topic of its half lies.
    both.away = [5, 105].map(id => ({ node_id: 9000 + id, x: both.off.get(id)[0], y: both.off.get(id)[1], loose: 0, text_hash: null }));
    const parted = await growMap([both, region(2, S[15], 6)], [{ id: 9999, vec: Float32Array.from(topicOf(p)) }], { threshold: 0.6, limit: 10, arrange: () => new Map() });
    check('a region grown past its share is cut along its two kinds', parted.length === 3 && parted.filter(r => r.members.some(m => m.id < 200)).every(r => new Set(r.members.filter(m => m.id < 200).map(m => m.id >= 100)).size === 1), parted.map(r => r.members.length).join(' '));
    {
        // Most of what lay on one side is in the bin, and reaches past the half that is left there.
        const disc = Array.from({ length: 160 }, (_, k) => [Math.cos(k * 2.4) * Math.sqrt((k + 0.5) / 160) * 0.95, Math.sin(k * 2.4) * Math.sqrt((k + 0.5) / 160) * 0.95]);
        const left = disc.filter(o => o[0] < 0), right = disc.filter(o => o[0] >= 0), held = (o) => Math.hypot(o[0] - 0.4, o[1]) < 0.3, near = right.filter(held), gone = right.filter(o => !held(o));
        const one = region(40, p, left.length), two = region(41, q, near.length);
        const spots = [...left, ...near];
        one.members.push(...two.members); one.off = new Map(one.members.map((m, k) => [m.id, [...spots[k]]]));
        one.away = gone.map(([x, y], k) => ({ node_id: 8000 + k, x, y, loose: 0, text_hash: null })); one.size = one.members.length + gone.length;
        const cut = (await growMap([one, region(42, S[15], 6)], [{ id: 9999, vec: Float32Array.from(topicOf(p)) }], { threshold: 0.6, limit: 10, arrange: () => new Map() })).filter(r => r.away.length);
        const least = Math.min(...cut.flatMap(r => { const all = [...r.members.map(m => r.off.get(m.id)), ...r.away.map(o => [o.x, o.y])], gap = 1 / Math.sqrt(all.length); return all.flatMap((a, i) => all.slice(i + 1).map(b => Math.hypot(a[0] - b[0], a[1] - b[1]) / gap)); }));
        check('those of the bin past the edge of a half that was cut do not pile up on it', cut.reduce((n, r) => n + r.away.length, 0) === gone.length && cut.every(r => r.away.every(o => Math.hypot(o.x, o.y) <= 1) && r.size === r.members.length + r.away.length) && least > 0.3, `${gone.length} in the bin, nearest pair ${least.toFixed(2)} of the usual gap`);
    }
    check('...and one in the bin goes with its half, to where it lay beside the others', [5, 105].every(id => { const r = parted.find(o => o.members.some(m => m.id === id)), p = r.away.find(o => o.node_id === 9000 + id); return p && Math.hypot(p.x - r.off.get(id)[0], p.y - r.off.get(id)[1]) < 1e-9 && r.size === r.members.length + 1; }), parted.map(r => r.away.map(p => `${p.node_id}: ${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')).join(' | '));
    // A new region wants to be beside the one it is most like, which lies as far north as it may.
    const north = region(3, p, 30); north.u = [Math.cos(1.1), 0, Math.sin(1.1)];
    const kin = Array.from({ length: 30 }, (_, k) => ({ id: 5000 + k, vec: Float32Array.from(topicOf(unit(S[13].map((x, d) => x + S[16][d] * 1.6)))) }));
    const up = await growMap([north, region(4, S[17], 30)], kin, { threshold: 0.85, limit: 10, arrange: (r) => new Map(r.members.map(m => [m.id, [0, 0]])) });
    const born = up.find(r => r.members.some(m => m.id >= 5000));
    check('a new region keeps its land off the pole', shortOfPole(Math.asin(born.u[2]), born.cap) <= 0.001, shortOfPole(Math.asin(born.u[2]), born.cap).toFixed(3));
    const tight = region(5, S[18], 6);
    const [full] = await growMap([tight], Array.from({ length: 12 }, (_, k) => ({ id: 6000 + k, vec: tight.members[0].vec })), { threshold: 0.6, limit: 10, arrange: () => new Map() });
    const seats = [...full.off].filter(([id]) => id >= 6000).map(([, o]) => o);
    check('topics just alike sit beside each other, not on each other', seats.every((s, i) => seats.every((t, j) => i >= j || Math.hypot(s[0] - t[0], s[1] - t[1]) > 0.1)));
    // Small batches. A is a small region; B is somewhat like it, below what makes a region.
    const A = S[13], B = unit(A.map((x, d) => x + S[14][d] * 1.1)), flat = (r) => new Map(r.members.map((m, k) => [m.id, [k / 10 - 0.5, 0]]));
    const kindB = Array.from({ length: 6 }, (_, k) => ({ id: 7000 + k, vec: Float32Array.from(topicOf(B, 0.1)) }));
    let grown = [region(6, A, 4), region(7, S[15], 9)];
    for (const topic of kindB) grown = (await growMap(grown, [topic], { threshold: 0.8, limit: 240, arrange: flat })).map((r, id) => ({ ...r, id, key: `key ${id}` }));
    const ofB = grown.filter(r => r.members.some(m => m.id >= 7000));
    check('a subject that comes one topic at a time is not swallowed by a region a little like it', ofB.length === 1 && ofB[0].members.length === 6 && ofB[0].loose.size === 0, grown.map(r => r.members.length).join(' '));
    const hosting = region(8, A, 6), own = region(9, S[16], 6);
    const early = { id: 7100, vec: Float32Array.from(topicOf(S[16])) }, late = { id: 7101, vec: Float32Array.from(topicOf(A)) };
    for (const m of [early, late]) { hosting.members.push(m); hosting.size++; hosting.off.set(m.id, [0, 0.5]); hosting.loose.add(m.id); }
    const called = await growMap([hosting, own], [{ id: 7102, vec: Float32Array.from(topicOf(A)) }], { threshold: 0.8, limit: 240, arrange: flat });
    const at = (id) => called.find(r => r.members.some(m => m.id === id));
    check('a guest goes to the region of its own subject once there is one', at(7100).id === 9 && !at(7100).loose.has(7100));
    check('...and one that turns out to belong is a guest no more, and stays put', at(7101).id === 8 && !at(7101).loose.has(7101) && at(7101).off.get(7101).join() === '0,0.5');
    const lone = region(8, A, 1), joins = { id: 7110, vec: Float32Array.from(topicOf(A, 0.5)) };
    lone.members.push(joins); lone.size++; lone.off.set(7110, [0, 0.5]); lone.loose.add(7110);
    const [knit] = await growMap([lone, region(9, S[16], 6)], [{ id: 7111, vec: Float32Array.from(topicOf(S[16])) }], { threshold: 0.8, limit: 240, arrange: flat });
    const mean = unit(Array.from(lone.members[0].vec, (x, d) => x + joins.vec[d]));
    check('...and has its say in what the region is about', knit.loose.size === 0 && mean.reduce((n, x, d) => n + x * knit.centroid[d], 0) > 0.9999);
    const loners = await growMap([], [S[17], S[18], S[18]].map((s, k) => ({ id: 7200 + k, vec: Float32Array.from(topicOf(s)) })), { threshold: 0.8, limit: 240, arrange: flat });
    check('with nothing on the map, the largest group founds it', loners.length === 1 && [...loners[0].loose].join() === '7200', loners.map(r => `${r.members.length} (${r.loose.size})`).join(' '));
    // Two topics of a subject are less alike than a topic and the middle of it: three of these, each 0.78 like the others.
    const axis = (k) => Array.from({ length: DIM }, (_, d) => (d === k ? 1 : 0));
    const trio = [1, 2, 3].map(k => ({ id: 7250 + k, vec: Float32Array.from(axis(0).map((x, d) => x * Math.sqrt(0.78) + axis(k)[d] * Math.sqrt(0.22))) }));
    const elsewhere = region(8, axis(9), 6);
    check('three topics found a region though each pair is a little less alike than a region asks', (await growMap([elsewhere], trio, { threshold: 0.8, limit: 240, arrange: flat })).some(r => r.members.length === 3));
    // A region with a kind at either end; the new ones are of a kind between the two, and come one after the other.
    const ends = region(0, p, 8), far = region(1, q, 8), mids = Array.from({ length: 6 }, (_, k) => ({ id: 7270 + k, vec: Float32Array.from(topicOf(unit(p.map((x, d) => x + q[d] + S[22][d] * 0.7)), 0.25)) }));
    ends.members.forEach((m, k) => ends.off.set(m.id, [-0.7 + (k % 3) * 0.15, (k - 4) * 0.12])); ends.members.push(...far.members); far.members.forEach((m, k) => ends.off.set(m.id, [0.7 - (k % 3) * 0.15, (k - 4) * 0.12])); ends.size = 16;
    const [mixed] = await growMap([ends], mids, { threshold: 0.6, limit: 240, arrange: flat });
    const near = mids.map(m => { const o = mixed.off.get(m.id); return mixed.members.filter(x => x.id !== m.id).map(x => ({ id: x.id, d: Math.hypot(mixed.off.get(x.id)[0] - o[0], mixed.off.get(x.id)[1] - o[1]) })).sort((x, y) => x.d - y.d).slice(0, 3).filter(x => x.id >= 7270).length; }).reduce((x, y) => x + y, 0) / 18;
    check('topics that come together sit together, whichever came first', near > 0.7, near.toFixed(2));
    // Two kinds and two topics like neither.
    const odd = region(10, p, 13), kinds = region(11, q, 12), apart2 = [S[19], S[20]].map((s, k) => ({ id: 7300 + k, vec: Float32Array.from(topicOf(unit(p.map((x, d) => x * 0.3 + s[d])))) }));
    odd.members.push(...kinds.members, ...apart2); odd.members.forEach((m, k) => odd.off.set(m.id, [(k % 6) / 6 - 0.4, Math.floor(k / 6) / 6 - 0.4])); odd.size = odd.members.length;
    const near2 = region(12, S[21], 20); near2.u = unit([odd.u[0], odd.u[1], odd.u[2] + 0.55]);
    const cut = await growMap([odd, near2], [{ id: 7302, vec: Float32Array.from(topicOf(p)) }], { threshold: 0.6, limit: 240, arrange: flat });
    const halfOf = (from) => cut.find(r => r.members.some(m => m.id === from));
    check('one or two topics like nothing else do not keep a region from being cut', cut.length === 3 && halfOf(1000) !== halfOf(1100), cut.map(r => r.members.length).join(' '));
    const beside2 = cut.find(r => r.id === 12), fromNear = angleBetween(beside2.u, near2.u) * DEG, whole2 = cut.find(r => r.id === 10);
    check('...and the half that is new gives way, not the neighbours', fromNear < 6, `${fromNear.toFixed(2)}° ${(angleBetween(whole2.u, odd.u) * DEG).toFixed(2)}°`);
    // At the limit.
    const tenOf = (beside) => paired(Array.from({ length: 10 }, (_, i) => 6 + i), beside);
    const kin3 = (from, s, n = 3) => Array.from({ length: n }, (_, k) => ({ id: from + k, vec: Float32Array.from(topicOf(s)) }));
    const births = kin3(7400, S[20]), said = (map) => map.map(r => `${r.id}:${r.members.length}`).join(' ');
    const held = await growMap(tenOf([0]), births, { threshold: 0.6, limit: 10, arrange: flat });
    check('past the limit, two neighbours become one and a new subject has its region', held.length === 10 && !held.some(r => r.id === 0) && held.some(r => r.id === null && births.every(b => r.members.includes(b))), said(held));
    // The region each is most like lies on the other side of the globe: a join would carry its topics over there.
    const before = tenOf([]), was = before.map(r => r.u), crowded = await growMap(before, births, { threshold: 0.6, limit: 10, arrange: flat });
    check('...where no two alike lie side by side, no region goes', crowded.map(r => r.id).join() === '0,1,2,3,4,5,6,7,8,9', said(crowded));
    check('...no topic crosses the globe', crowded.every(r => r.members.every(m => m.id >= 7400 || Math.floor(m.id / 100) === r.id) && angleBetween(r.u, was[r.id]) * DEG < 3), crowded.map(r => (angleBetween(r.u, was[r.id]) * DEG).toFixed(1)).join(' '));
    check('...and the new ones stay guests', births.every(b => crowded.some(r => r.loose.has(b.id) && r.members.includes(b) && r.off.has(b.id))));
    const last = await growMap(paired([6, 7, 8, 9, 10, 11, 12, 13, 14]), [...births, ...kin3(7420, S[21], 5)], { threshold: 0.6, limit: 10, arrange: flat });
    check('with room for one region more, the larger of two new subjects has it', last.length === 10 && last.find(r => r.id === null).members.map(m => m.id).join() === '7420,7421,7422,7423,7424' && births.every(b => last.some(r => r.loose.has(b.id))), said(last));
    // The smallest is most like one far away; the next is most like the smallest, and beside it.
    const least = S[13], beside3 = unit(least.map((x, d) => x + S[14][d] * 0.9)), other3 = unit(least.map((x, d) => x + S[15][d] * 0.5));
    const four = [region(20, least, 5), region(21, other3, 20), region(22, beside3, 6), region(23, S[16], 12)];
    four[0].u = corners[0]; four[1].u = corners[0].map(x => -x); four[3].u = corners[2];
    four[2].u = moveAlong(corners[0], spareTangent(corners[0], 0), 35 / DEG);
    const ground = four[2].u, three = await growMap(four, [{ id: 9999, vec: Float32Array.from(topicOf(S[16])) }], { threshold: 0.6, limit: 3, arrange: flat });
    const bigger = three.find(r => r.id === 22);
    check('of two neighbours the larger keeps its ground and its name', said(three) === '21:20 22:11 23:13' && bigger.key === 'key 22' && angleBetween(bigger.u, ground) < angleBetween(bigger.u, corners[0]) / 2, `${said(three)} ${(angleBetween(bigger.u, ground) * DEG).toFixed(1)}° ${(angleBetween(bigger.u, corners[0]) * DEG).toFixed(1)}°`);
    // Two unlike guests are all a region holds, and each leaves to found one with two of the new ones. Another is most
    // like what lay between the two.
    const exact = (id, at) => { const v = Array(DIM).fill(0); for (const [d, x] of at) v[d] = x; return { id, vec: Float32Array.from(unit(v)) }; };
    const inn = region(9, S[9], 0), guests = [exact(7500, [[0, 1]]), exact(7501, [[1, 1]])];
    Object.assign(inn, { members: guests, size: 2, off: new Map(guests.map((g, k) => [g.id, [k / 2, 0]])), loose: new Set([7500, 7501]), u: corners[5].map(x => -x) });
    const comes = [0, 1].flatMap(d => [5, 6].map(e => exact(7510 + d * 10 + e, [[d, 0.95], [e + d * 2, 0.31]])));
    const left = await growMap([...paired(Array.from({ length: 9 }, (_, i) => 6 + i), [0, 1]), inn], [...comes, exact(7540, [[0, 0.53], [1, 0.53], [9, 0.66]])], { threshold: 0.8, limit: 10, arrange: flat });
    check('a region both guests have left is not opened again for another', !left.some(r => r.id === 9)
        && left.filter(r => r.id === null).map(r => r.members.filter(m => !r.loose.has(m.id)).length).join() === '3,3', said(left));
    const row = (id) => ({ node_id: id, x: 0, y: 0, loose: 0, text_hash: null });
    const binned = paired(Array.from({ length: 11 }, (_, i) => 6 + i), [0]);
    binned[0].away = Array.from({ length: 9 }, (_, k) => row(k)); binned[0].size += 9;
    const spared = await growMap(binned, [{ id: 9999, vec: Float32Array.from(topicOf(kindOf(10))) }], { threshold: 0.6, limit: 10, arrange: flat });
    check('...and what a region keeps for the bin counts when the smallest is looked for', spared.some(r => r.id === 0) && !spared.some(r => r.id === 1), spared.map(r => r.id).join(' '));
    const empty = region(10, S[10], 5); empty.away = empty.members.map(m => row(m.id)); empty.members = []; empty.off.clear();
    const unseen = await growMap([...S.slice(0, 10).map((s, i) => region(i, s, 6 + i)), empty], [{ id: 9999, vec: Float32Array.from(topicOf(S[9])) }], { threshold: 0.6, limit: 10, arrange: flat });
    check('...and ground that shows nothing does not count to the limit', unseen.length === 11);
    // Two old regions are alike to the new one and lie on either side of the pole: beside both is the pole itself.
    const wantsPole = [region(1, A, 30), region(2, A, 30)];
    wantsPole.forEach((r, i) => { r.u = [(i ? -1 : 1) * Math.cos(0.74), 0, Math.sin(0.74)]; });
    const polar = await growMap(wantsPole, Array.from({ length: 6 }, (_, k) => ({ id: 7500 + k, vec: Float32Array.from(topicOf(unit(A.map((x, d) => x + S[22][d] * 1.6)))) })), { threshold: 0.85, limit: 10, arrange: flat });
    const cold = polar.find(r => r.members.some(m => m.id >= 7500));
    check('a new region between two on either side of a pole does not lie on it', shortOfPole(Math.asin(cold.u[2]), cold.cap) <= 0.001, shortOfPole(Math.asin(cold.u[2]), cold.cap).toFixed(3));
    check('...nor high up beside it, where the map stretches land', Math.abs(Math.asin(cold.u[2])) * DEG < 50, (Math.asin(cold.u[2]) * DEG).toFixed(0));
    const south = region(3, S[15], 30), edge = region(4, S[17], 30);
    edge.u = [Math.cos(0.95), 0, Math.sin(0.95)]; south.u = [Math.cos(0.4), 0, Math.sin(0.4)];
    const swell = Array.from({ length: 90 }, (_, k) => ({ id: 7600 + k, vec: Float32Array.from(topicOf(S[15], 0.05)) }));
    const pushed = await growMap([south, edge], swell, { threshold: 0.6, limit: 2, arrange: flat });
    const still = pushed.find(r => r.id === 4), short = shortOfPole(Math.asin(still.u[2]), still.cap);
    check('an old region that has to give way is not pushed onto a pole', angleBetween(still.u, edge.u) > 0.01 && short <= 0.02, `${angleBetween(still.u, edge.u).toFixed(3)} ${short.toFixed(3)}`);
    check('two regions that start with the same topics have keys of their own', new Set(regionKeys([region(1, A, 3), region(1, A, 3)].map(r => ({ ...r, key: null })))).size === 2);
    const caps = capsFor([[1, 0, 0], [Math.cos(0.1), Math.sin(0.1), 0], [0, 0, 1]], [40, 40, 5]);
    check('caps shrink together until none overlap, and no further', worstOverlap([[1, 0, 0], [Math.cos(0.1), Math.sin(0.1), 0]], caps.slice(0, 2)) <= 1 && caps[0] > 0.045, caps.map(c => c.toFixed(3)).join(' '));
}

// ---- a course that comes section by section ---------------------------------
console.log('\n--- a course keeps together ---');
const mix = (...parts) => unit(parts[0][0].map((_, d) => parts.reduce((a, [s, w]) => a + s[d] * w, 0)));
const gap = (a, b) => (angleBetween(a.u, b.u) - a.cap - b.cap) * DEG;
const homeIn = (map, id) => map.find(r => r.members.some(m => m.id === id));
const ofCourse = (map, course) => map.filter(r => r.members.filter(m => m.project_id === course).length * 2 > r.members.length);
const asLands = (map) => map.regions.map(r => ({ ...r, members: r.topics.map(t => ({ id: t.id, project_id: t.projectId })) }));
/** How many separate places a course has: its lands, those side by side counted as one. */
const placesOfCourse = (map, course) => {
    const left = new Set(ofCourse(map, course));
    let n = 0;
    while (left.size) {
        const next = [left.values().next().value];
        left.delete(next[0]); n++;
        while (next.length) { const r = next.pop(); for (const o of [...left]) if (gap(r, o) < 8) { left.delete(o); next.push(o); } }
    }
    return n;
};
{
    const drawn = seed; // The checks after this one keep the topics they had.
    const flat = (r) => new Map(r.members.map((m, k) => [m.id, [k / 10 - 0.5, 0]]));
    const land = (id, s, n, course, u) => { const members = Array.from({ length: n }, (_, k) => ({ id: id * 100 + k, project_id: course, vec: Float32Array.from(topicOf(s, 0.1)) })); return { id, key: `key ${id}`, u, labelId: null, labelSize: 0, size: n, members, away: [], off: flat({ members }), loose: new Set() }; };
    const section = (from, s, course, n = 4) => Array.from({ length: n }, (_, k) => ({ id: from + k, project_id: course, vec: Float32Array.from(topicOf(s, 0.1)) }));
    const grow = async (map, fresh, early) => (await growMap(map, fresh, { threshold: 0.8, limit: 240, arrange: flat, early })).map((r, i) => ({ ...r, id: r.id ?? 100 + fresh[0].id + i, key: r.key ?? `key ${fresh[0].id} ${i}` }));
    // Three subjects the library knows, each on its own side of the globe. Every section of the new course is
    // about its own subject, and a little more like one of those three than like the section before it.
    const [core, ...known] = [S[0], S[1], S[2], S[3]], at = [[1, 0, 0], [-0.5, 0.87, 0], [-0.5, -0.87, 0]].map(unit);
    const library = () => known.map((s, i) => land(i + 1, s, 12, 1, at[i]));
    const sectionOf = (i) => mix([core, 1], [known[i], 0.85]);

    let map = library(), most = 0;
    const steps = [];
    for (let i = 0; i < 3; i++) {
        map = await grow(map, section(1000 + i * 10, sectionOf(i), 2));
        steps.push(placesOfCourse(map, 2));
        most = Math.max(most, ...at.map((u, k) => angleBetween(u, map.find(r => r.id === k + 1).u) * DEG));
    }
    check('a course written section by section stays in one place', steps.join() === '1,1,1' && ofCourse(map, 2).length === 3, `${steps.join()} places, ${ofCourse(map, 2).length} lands`);
    check('...beside a subject it is like', Math.min(...ofCourse(map, 2).flatMap(r => [1, 2, 3].map(id => gap(r, map.find(o => o.id === id))))) < 8);
    check('...and no land that was there moves', most < 2, `${most.toFixed(2)}°`);

    const twoAtOnce = await grow(await grow(library(), [...section(1100, sectionOf(0), 2), ...section(1110, mix([S[5], 1], [known[1], 0.85]), 3)]),
        [...section(1120, sectionOf(1), 2), ...section(1130, mix([S[5], 1], [known[2], 0.85]), 3)]);
    check('two courses written at once each have a place', placesOfCourse(twoAtOnce, 2) === 1 && placesOfCourse(twoAtOnce, 3) === 1, `${placesOfCourse(twoAtOnce, 2)} ${placesOfCourse(twoAtOnce, 3)}`);

    let only = [];
    for (let i = 0; i < 3; i++) only = await grow(only, section(1200 + i * 10, sectionOf(i), 2));
    check('the first course of a library has one place', placesOfCourse(only, 2) === 1 && only.length === 3, `${placesOfCourse(only, 2)} places, ${only.length} lands`);
    let beside = [land(1, known[0], 12, 1, at[0])];
    for (let i = 0; i < 3; i++) beside = await grow(beside, section(1300 + i * 10, sectionOf(i), 2));
    check('...and so has the second', placesOfCourse(beside, 2) === 1 && placesOfCourse(beside, 1) === 1, `${placesOfCourse(beside, 2)} ${placesOfCourse(beside, 1)}`);

    // A section about another subject altogether, which the library knows.
    const other = mix([core, 0.35], [known[1], 1], [S[6], 0.85]);
    let apart = await grow(library(), section(1400, sectionOf(0), 2));
    apart = await grow(apart, section(1410, other, 2));
    const strange = homeIn(apart, 1410), subjectLand = apart.find(r => r.id === 2);
    check('a section about another subject lies beside that subject', gap(strange, subjectLand) < 8 && strange !== subjectLand, `${gap(strange, subjectLand).toFixed(1)}°`);
    const joins = await grow(apart, section(1420, known[2], 2));
    check('...or on its land, when that is what it is about', homeIn(joins, 1420).id === 3);

    // One topic is too few for land of its own.
    const guest = mix([core, 0.85], [known[2], 0.75], [S[7], 0.9]);
    const visited = await grow(await grow(library(), section(1500, sectionOf(0), 2)), section(1510, guest, 2, 1));
    check('a topic no land is about waits with its own course', ofCourse(visited, 2).includes(homeIn(visited, 1510)) && homeIn(visited, 1510).loose.has(1510));
    // As many of its topics wait on a land as it has of its own; then comes a part with land of its own.
    let crowded = await grow(library(), section(1500, sectionOf(0), 2));
    const first = homeIn(crowded, 1500);
    for (const [i, s] of S.slice(8, 12).entries()) {
        const topic = section(1530 + i, mix([core, 0.75], [s, 1]), 2, 1)[0];
        first.members.push(topic); first.loose.add(topic.id); first.off.set(topic.id, [0, i / 10]); first.size++;
    }
    crowded = await grow(crowded, section(1550, sectionOf(1), 2));
    check('a land stays its course\'s while many of its topics wait there', homeIn(crowded, 1500).loose.size === 4 && placesOfCourse(crowded, 2) === 1 && gap(homeIn(crowded, 1500), homeIn(crowded, 1550)) < 8,
        `${homeIn(crowded, 1500).loose.size} wait, the next land ${gap(homeIn(crowded, 1500), homeIn(crowded, 1550)).toFixed(1)}° away`);
    // The same on the day the land is made: the topics waiting there are another course's.
    let hosting = await grow(library(), section(1500, sectionOf(0), 2));
    const waiting = S.slice(8, 12).flatMap((s, i) => section(1560 + i, mix([sectionOf(1), 1], [s, 0.95]), 3, 1));
    hosting = await grow(hosting, [...section(1570, sectionOf(1), 2), ...waiting]);
    const host = homeIn(hosting, 1570), guests = waiting.filter(t => host.members.some(m => m.id === t.id)).length;
    check('...and as many of another course waiting on new land do not take it away', guests >= 4 && gap(homeIn(hosting, 1500), host) < 8, `${guests} wait, the course's other land ${gap(homeIn(hosting, 1500), host).toFixed(1)}° away`);
    const stranger = await grow(await grow(library(), section(1500, sectionOf(0), 2)), section(1520, mix([known[2], 1], [S[7], 1.1]), 2, 1));
    check('...but goes where it is much more like the topics', homeIn(stranger, 1520).id === 3);

    // The first topic comes before its course has land. It is like a subject the library knows, and more like its own course.
    const FIRST = new Set([1600]);
    const early = (own, id = 1600) => section(id, mix([known[2], 1], [sectionOf(2), own]), 2, 1);
    const placesOf = (map) => map.filter(r => r.id <= 3).flatMap(r => r.members.filter(m => m.project_id === 1).map(m => `${m.id} ${r.id} ${r.off.get(m.id)}`)).sort().join();
    const alone = await grow(library(), early(1.4));
    const lay = homeIn(alone, 1600).id === 3 && !homeIn(alone, 1600).loose.has(1600), stood = placesOf(alone);
    const home = await grow(alone, section(1610, sectionOf(2), 2), FIRST);
    check('the first topic of a course being written goes to its course once that has land', lay && homeIn(home, 1600) === homeIn(home, 1610) && !homeIn(home, 1600).loose.has(1600), `land ${homeIn(alone, 1600).id}, ${homeIn(alone, 1600).loose.has(1600) ? 'as a guest' : 'settled'}; then ${homeIn(home, 1600).id} of ${homeIn(home, 1610).id}`);
    check('...and no topic of another course moves with it', placesOf(home) === stood && stood.split(',').length > 30);
    const together = await grow(library(), [...early(1.4), ...section(1610, sectionOf(2), 2)]);
    check('...also when the land comes with it', homeIn(together, 1600) === homeIn(together, 1610));
    const finished = await grow(await grow(library(), early(1.4)), section(1610, sectionOf(2), 2));
    check('a topic that did not come during the run stays where it lies', homeIn(finished, 1600).id === 3 && ofCourse(finished, 2).length === 1);
    const elsewhere = await grow(await grow(library(), early(0.6)), section(1610, sectionOf(2), 2), FIRST);
    check('...and one that is more like the land it is on', homeIn(elsewhere, 1600).id === 3);
    const guested = await grow(library(), section(1600, guest, 2, 1));
    const waited = homeIn(guested, 1600).loose.has(1600) && ofCourse(guested, 2).length === 0;
    const joined = await grow(guested, section(1610, sectionOf(0), 2), FIRST);
    check('a topic that waits on another\'s land waits with its own course once that has land', waited && homeIn(joined, 1600) === homeIn(joined, 1610) && homeIn(joined, 1600).loose.has(1600));
    seed = drawn;
}

// ---- a whole new layout -----------------------------------------------------
console.log('\n--- drawn again, only when asked ---');
for (const s of S.slice(12, 20)) for (let i = 0; i < 6; i++) addTopic(two2, topicOf(s));
const asGrown = await buildAtlas();
const route = routes.calls.find(c => c.method === 'post' && c.args[0] === '/api/atlas/redraw');
const pressed = (press) => new Promise((done) => route.args.at(-1)({ query: {}, body: { press } }, { status() { return this; }, json: done }));
const redrawn = await pressed('one');
check('asked for again when it is done, the map that was drawn is the answer, not one more', await pressed('one') === redrawn);
check('drawing the map again moves it', median(movesOf(asGrown, redrawn)) > 5, `${median(movesOf(asGrown, redrawn)).toFixed(1)}°`);
check('...keeps the name of a region that is still there', homeOf(redrawn, insider).label === 'The first half');
const redrawn2 = await pressed('two');
check('...while a press the server never heard of is drawn', redrawn2 !== redrawn);
check('...and the first one, asked for once more after that, is not', await pressed('one') === redrawn2);
for (const id of left1.slice(0, 13)) db.prepare(`UPDATE nodes SET deleted_at = '2026-01-01T00:00:00.000Z' WHERE id = ?`).run(id);
const thin = await buildAtlas({ redraw: true });
const stillNamed = thin.regions.find(r => r.label === 'The first half');
check('...also when most of its topics are in the bin', !!stillNamed && left1.slice(13).some(id => homeOf(thin, id) === stillNamed), thin.regions.map(r => r.size).join(' '));
db.prepare('UPDATE nodes SET deleted_at = NULL').run();
const restored = await buildAtlas({ redraw: true });
check('...and is what stands from then on', JSON.stringify((await buildAtlas()).regions) === JSON.stringify(restored.regions));

console.log('\n--- another embedding model ---');
setSetting.run('embedding_model', 'space-two');
ensureVecTable(DIM, 'vec_nodes');
{
    const keptRows = db.prepare('SELECT COUNT(*) FROM map_places').pluck();
    const before2 = keptRows.get();
    const firstOnes = Array.from({ length: 5 }, () => addTopic(two2, topicOf(S[21])));
    const bare = await buildAtlas({ refresh: true });
    check('while only new topics have a vector of the new model, they are drawn', bare.available && bare.stats.mapped === 5, bare.reason ?? '');
    check('...and the stored places are left alone', keptRows.get() === before2 && !firstOnes.some(placed));
    for (const id of firstOnes) db.prepare('DELETE FROM nodes WHERE id = ?').run(id);
    db.prepare('DELETE FROM vec_nodes').run();
}
const T = Array.from({ length: 24 }, subject);
const ids = db.prepare('SELECT id FROM nodes ORDER BY id').pluck().all();
ids.slice(0, 20).forEach((id, i) => putVector(id, topicOf(T[i % 3])));
const newcomer = addTopic(two2, topicOf(T[0]));
const during = await buildAtlas({ refresh: true });
check('while the library is indexed again, topics show where they were', during.stats.mapped === 20 && [...placesOf(during)].every(([id]) => homeOf(during, id).signature === homeOf(restored, id).signature));
const held = db.prepare('SELECT COUNT(*) c FROM map_places').get().c;
check('...a new one waits, for its vector cannot be compared with theirs', !placed(newcomer));
check('...and no place is given up', held === ids.length, `${held} of ${ids.length}`);
ids.slice(20).forEach((id, i) => putVector(id, topicOf(T[3 + (i % 9)])));
const anew = await buildAtlas({ refresh: true });
check('once it is done, the map is laid out from the new vectors', togetherIn(anew, ids.slice(0, 20).filter((_, i) => i % 3 === 0)) === 7 && anew.stats.mapped === ids.length + 1);
invalidateAtlas();
check('...once', JSON.stringify((await buildAtlas()).regions) === JSON.stringify(anew.regions));

console.log('\n--- a library half indexed for the first time ---');
wipe();
const half = addProject('Half');
for (let i = 0; i < 30; i++) addTopic(half, i < 12 ? topicOf(S[i % 2]) : null);
const partial = await buildAtlas();
check('what has a vector is drawn', partial.stats.mapped === 12);
check('...and no place is kept yet', db.prepare('SELECT COUNT(*) c FROM map_places').get().c === 0);
wipe();
const nearly = addProject('Nearly');
for (let i = 0; i < 21; i++) addTopic(nearly, i < 19 ? topicOf(S[i % 3]) : null);
await buildAtlas();
check('with no more than a tenth of the library still to come, it is kept', db.prepare('SELECT COUNT(*) c FROM map_places').get().c === 19);
wipe();
const broken = addProject('Broken');
for (let i = 0; i < 24; i++) addTopic(broken, i < 19 ? topicOf(S[i % 3]) : topicOf(S[0]).map(() => NaN));
await buildAtlas();
check('...and a vector that cannot be read is not one still to come', db.prepare('SELECT COUNT(*) c FROM map_places').get().c === 19);

console.log('\n--- a large library ---');
{
    wipe();
    const large = addProject('Large');
    const ids3 = db.transaction(() => Array.from({ length: 420 }, (_, i) => addTopic(large, topicOf(S[i % 10]))))();
    await buildAtlas();
    db.transaction(() => { for (let i = 0; i < 6; i++) addTopic(large, topicOf(S[11])); })();
    // Reading 426 topics takes a pause, reading 396 does not: the plain request overtakes.
    const slower = buildAtlas({ redraw: true });
    for (const id of ids3.slice(0, 30)) db.prepare('DELETE FROM nodes WHERE id = ?').run(id);
    const faster = buildAtlas();
    await Promise.all([slower, faster]);
    const kept = await buildAtlas(); invalidateAtlas();
    const lie = (m) => JSON.stringify(m.regions.map(r => [r.id, r.u]));
    check('a request that overtakes a redraw does not leave the old map to be shown', lie(kept) === lie(await buildAtlas()) && lie(kept) !== lie(await faster));
    // The pauses go by the clock, so here each look at it finds a millisecond gone.
    const clock = performance.now;
    let looks = 0, inRow = 0, longest = 0, pauses = 0, ticking = true;
    const wide = 768, axis = (k) => { const v = new Float32Array(wide); v[k % wide] = 1; v[(k * 7 + 1) % wide] += 0.2; return v; };
    const old = { id: 0, key: 'k', u: [0, 1, 0], labelId: null, labelSize: 0, size: 10, away: [], loose: new Set(), members: Array.from({ length: 10 }, (_, i) => ({ id: i, vec: axis(0) })), off: new Map(Array.from({ length: 10 }, (_, i) => [i, [i / 10 - 0.5, 0]])) };
    const batch = [...Array.from({ length: 700 }, (_, i) => ({ id: 100 + i, vec: axis(0) })), ...Array.from({ length: 500 }, (_, i) => ({ id: 1000 + i, vec: axis(i + 1) }))];
    const t0 = clock.call(performance);
    performance.now = () => { longest = Math.max(longest, ++inRow); return t0 + ++looks; };
    (function tick() { inRow = 0; pauses++; if (ticking) setImmediate(tick); })();
    await growMap([old], batch, { threshold: 0.7, limit: 240, arrange: (r) => new Map(r.members.map((m, k) => [m.id, [k / 700 - 0.5, 0]])) });
    ticking = false;
    performance.now = clock;
    check('1,200 topics at once do not hold the server up', looks >= 1200 && longest <= 14, `${longest} of ${looks} looks at the clock in a row, ${pauses} pauses`);
    console.log(`        (${Math.round(performance.now() - t0)} ms on this computer)`);
}

console.log('\n--- another model while the library is being read ---');
{
    // Reading more than 400 topics takes a pause. In it every topic gets a vector of the new model,
    // in which the subjects are others: what was read before it says nothing about them.
    const mapState = db.prepare('SELECT space FROM map_state WHERE id = 1').pluck(), before = mapState.get();
    const course = db.prepare('SELECT id FROM projects').pluck().get();
    db.transaction(() => { for (let i = 0; i < 30; i++) addTopic(course, topicOf(S[i % 10])); })();
    const all = db.prepare('SELECT id FROM nodes ORDER BY id').pluck().all();
    const reading = buildAtlas();
    setSetting.run('embedding_model', 'space-three');
    ensureVecTable(DIM, 'vec_nodes');
    db.transaction(() => all.forEach((id, i) => putVector(id, topicOf(S[12 + (i % 5)]))))();
    const drawn = await reading;
    const kindOf = new Map(all.map((id, i) => [id, i % 5]));
    check('a map begun on the old vectors is not kept as one of the new model', all.length > 400 && mapState.get() !== before && drawn.stats.mapped === all.length
        && drawn.regions.every(r => new Set(r.topics.map(t => kindOf.get(t.id))).size === 1), `${before} then ${mapState.get()}, ${drawn.stats.mapped} on ${drawn.regions.length}`);
    // A swap that leaves no vector at all has nothing to draw, and says so.
    addTopic(course, topicOf(S[12]));
    const emptied = buildAtlas();
    setSetting.run('embedding_model', 'space-four');
    ensureVecTable(DIM, 'vec_chunks');
    const none = await emptied.catch((err) => ({ available: err.message }));
    check('...and one whose vectors are all dropped meanwhile says there is none yet', none.available === false && none.reason === 'No topics have been mapped yet.', `${none.available} ${none.reason}`);
    ensureVecTable(DIM, 'vec_nodes');
}

console.log('\n--- what an archived course has to say ---');
wipe();
const lively = addCourse('Lively', S.slice(0, 5), 5), dusty = addCourse('Dusty', S.slice(3, 9), 7);
archive(dusty.p, true);
const withIt = await buildAtlas({ redraw: true });
check('a map drawn again seats the archived courses too', dusty.ids.every(placed));
db.prepare('DELETE FROM nodes WHERE project_id = ?').run(dusty.p);
const withoutIt = await buildAtlas({ redraw: true });
// Topics it shares make a region larger, and its neighbours, rim to rim with it, give way a little.
const gaveWay = Math.max(...withIt.regions.map((r, i) => angleBetween(r.u, withoutIt.regions[i]?.u ?? r.u) * DEG));
check('...without their having a say in it', lively.ids.every(id => sameSeat(withIt, withoutIt, id)) && withIt.regions.length === withoutIt.regions.length
    && gaveWay < 4 && placesOfCourse(asLands(withIt), lively.p) === 1, `${gaveWay.toFixed(2)}°, ${placesOfCourse(asLands(withIt), lively.p)} places`);

console.log('\n--- a join, stored ---');
{
    const vecs = new Map(lively.ids.map(id => [id, new Float32Array(db.prepare('SELECT embedding FROM vec_nodes WHERE rowid = ?').pluck().get(BigInt(id)).buffer.slice(0))]));
    const topics = lively.ids.map(id => ({ id, vec: vecs.get(id), text_hash: `text ${id}`, archived: 0 }));
    const least = homeOf(withoutIt, lively.ids[0]);
    const extra2 = addTopic(lively.p, topicOf(S[4]));
    topics.push({ id: extra2, vec: Float32Array.from(topicOf(S[4])), text_hash: null, archived: 0 });
    // The one to go is the smallest, and beside the one it is most like.
    db.prepare('DELETE FROM nodes WHERE id = ?').run(lively.ids[0]); topics.shift();
    const midOf = (r) => unit(r.topics.filter(t => vecs.has(t.id)).reduce((sum, t) => sum.map((x, d) => x + vecs.get(t.id)[d]), Array(DIM).fill(0)));
    const like = (r) => midOf(r).reduce((sum, x, d) => sum + x * midOf(least)[d], 0);
    const next = withoutIt.regions.filter(r => r.id !== least.id).sort((x, y) => like(y) - like(x))[0];
    db.prepare('UPDATE map_regions SET ux = ?, uy = ?, uz = ? WHERE id = ?').run(...moveAlong(next.u, spareTangent(next.u, 0), (least.cap + next.cap) * 1.1), least.id);
    const join = () => placeTopics(topics.map(t => ({ ...t })), { space: vectorSpace(), archived: false, redraw: false, limit: 4, waiting: () => 0, layout: null, likeness: async () => 0.8, arrange: null, labelOf: (r) => r.members[0].id });
    const keys = () => db.prepare('SELECT signature FROM map_regions').pluck().all();
    // The name comes before the join, or in any of the pauses it is worked out in.
    const tables = ['map_regions', 'map_places'].map(t => ({ t, rows: db.prepare(`SELECT * FROM ${t}`).all() }));
    const asBefore = db.transaction(() => {
        for (const { t } of [...tables].reverse()) db.prepare(`DELETE FROM ${t}`).run();
        for (const { t, rows } of tables) for (const r of rows) db.prepare(`INSERT INTO ${t} (${Object.keys(r)}) VALUES (${Object.keys(r).map(() => '?')})`).run(...Object.values(r));
        db.prepare('DELETE FROM region_names WHERE signature = ?').run(least.signature);
    });
    const lost = [];
    let joined, stands, pause = 0, ended = false;
    for (; !ended; pause++) {
        asBefore();
        const run = join().then(r => { ended = true; return r; });
        for (let i = 0; i < pause && !ended; i++) await new Promise(r => setImmediate(r));
        if (ended && pause) { await run; break; }
        ended = false;
        setRegionName(least.signature, 'Outlives its region', least.size);
        joined = await run; stands = keys(); ended = false;
        if (joined.regions.length !== 4 || stands.length !== 4 || !stands.includes(least.signature)) lost.push(pause);
    }
    check('a region joined to another is gone from the store, and the name the learner gave it stands', pause > 6 && !lost.length, `${pause} pauses, lost in ${lost.join(' ') || 'none'}`);
    check('...with every topic in a region that is there', db.prepare('SELECT COUNT(*) FROM map_places').pluck().get() === 25);
}

console.log('\n--- a topic made a note, and its region gone ---');
{
    wipe();
    addCourse('Stays', S.slice(0, 3), 6);
    await buildAtlas();
    const goes = addCourse('Goes', [S[6]], 4), highest = homeOf(await buildAtlas(), goes.ids[0]).id;
    db.prepare('UPDATE nodes SET is_note = 1 WHERE id = ?').run(goes.ids[0]);
    for (const id of goes.ids.slice(1)) db.prepare('DELETE FROM nodes WHERE id = ?').run(id);
    const comes = addCourse('Comes', [S[8]], 4), there = homeOf(await buildAtlas(), comes.ids[0]).id;
    check('a new region does not get the number of one that is gone, nor what was left on it', highest === 3 && there === 4
        && !db.prepare('SELECT COUNT(*) FROM map_places WHERE node_id = ?').pluck().get(goes.ids[0]), `${highest} ${there}`);
}

console.log('\n--- the first map of a library that had one before places were stored ---');
{
    wipe();
    const now = addCourse('Now', S.slice(0, 4), 6), past = addCourse('Past', S.slice(0, 2), 5);
    archive(past.p, true);
    const mine = now.ids.slice(0, 6);
    setRegionName(regionSignature(mine), 'Typed long ago', 6); invalidateAtlas();
    const opened = await buildAtlas();
    check('a region that archived topics join keeps the name it had', homeOf(opened, mine[0]).label === 'Typed long ago' && past.ids.every(placed), homeOf(opened, mine[0]).label);

    const lay = rows();
    const unread = Array.from({ length: 9 }, () => addTopic(now.p, null));
    let status = 200;
    const refused = await new Promise((done) => route.args.at(-1)({ query: {}, body: {} }, { status(s) { status = s; return this; }, json: done }));
    check('a map is not drawn again while much of the library has no vector', status === 409 && !!refused.messageKey && !refused.regions, `${status} ${refused.error ?? ''}`);
    check('...and keeps every place', rows() === lay);
    for (const id of unread) db.prepare('DELETE FROM nodes WHERE id = ?').run(id);
}

console.log('\n--- a library that began with two topics ---');
{
    wipe();
    const begun2 = addCourse('Small', [S[0]], 2);
    const tiny = await buildAtlas();
    addCourse('Large', S.slice(1, 9), 6, 0.35);
    const large = await buildAtlas();
    const like = (await buildAtlas({ redraw: true })).stats.regionSimilarity;
    check('the likeness that makes a region is measured again once the library has doubled', tiny.stats.regionSimilarity < like - 0.05 && Math.abs(large.stats.regionSimilarity - like) < 0.03, `${tiny.stats.regionSimilarity} then ${large.stats.regionSimilarity}, drawn anew ${like}`);
    check('...and what was there stays where it was', begun2.ids.every(id => sameSeat(tiny, large, id)) && homeOf(tiny, begun2.ids[0]).id === homeOf(large, begun2.ids[0]).id);
}

console.log('\n--- a library of one course, and one that is being written ---');
{
    wipe();
    const only = addCourse('Only', S.slice(0, 6), 4), alone = await buildAtlas();
    // From the first region over its neighbours: all of them, when they are one stretch of land.
    const land = new Set(alone.regions.slice(0, 1)); for (const a of land) for (const b of alone.regions) if ((angleBetween(a.u, b.u) - a.cap - b.cap) * DEG < 8) land.add(b);
    check('the lands of a first course lie side by side', alone.regions.length === 6 && land.size === 6 && noOverlap(alone), land.size);
    naming(true); const course = addProject('Being written'), texts = [], before = asked;
    vectorsFor = (input) => { texts.push(...input); return input.map((_, index) => ({ index, embedding: topicOf(S[9]) })); };
    const add = (parent, title, position) => Number(db.prepare('INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, ?, ?, ?)').run(course, parent, title, position).lastInsertRowid);
    const section = add(add(null, 'Phase', 0), 'Section', 0);
    const topics = [3, 2, 1, 0].map(i => add(section, `Part ${i}`, i)).reverse(); // Saved last first: the screen knows a topic by its position, not by when it came.
    const came = await mapArrivals(course);
    check('its topics have a place while it is written, under the names the screen has for them',
        came.ready && movesOf(alone, came.atlas).at(-1) < 8 && only.ids.every(id => homeOf(came.atlas, id)) && topics.every((id, i) => homeOf(came.atlas, id) && came.nodes.find(n => n.id === id)?.path === `p0s0t${i}`), JSON.stringify(came.nodes));
    await settled(); check('...and the model that writes the course is not asked for names meanwhile', texts.length === 6 && asked === before, `${texts.length}, ${asked - before}`);
    vectorsFor = (input) => input.map((_, index) => ({ index, embedding: topicOf(S[10]) })); const guests = addProject('Guests'), waits = async (...more) => { for (const t of more) db.prepare('INSERT INTO nodes (project_id, title, position) VALUES (?, ?, ?)').run(guests, t, 0); return (await mapArrivals(guests)).nodes.map(n => !!n.waits).join(); }, two = await waits('A', 'B'), three = await waits('C'); db.prepare('UPDATE map_places SET loose = 1 WHERE node_id = (SELECT MAX(id) FROM nodes WHERE project_id = ?)').run(guests); const own = await waits();
    check('a topic on land that is not its own waits, until three alike have theirs', two === 'true,true' && three === 'false,false,false' && own === three, `${two} | ${three} | ${own}`); naming(false); db.prepare("UPDATE settings SET value = ? WHERE key = ?").run('gone:model', 'embedding_space'); const answers = vectorsFor, sent = [], failed = () => db.prepare("SELECT COUNT(*) c FROM node_embeddings e JOIN nodes n ON n.id = e.node_id WHERE e.status != 'indexed' AND n.project_id != ?").get(guests).c, told = listTasks().length; vectorsFor = () => []; await waits('D'); await waits(); const away = `${failed()}, ${listTasks().length - told}`; vectorsFor = (input) => { sent.push(input.join()); return answers(input); }; await waits(); const whole = await buildAtlas();
    check('...a model that is away costs the other courses nothing, and then the new course is first', away === '0, 0' && sent[0] === 'A,B,C,D' && sent.length > 1, JSON.stringify([away, sent[0]])); check('vectors of another model are made anew for the whole library, not for the new course alone', [...only.ids, ...topics].every(id => homeOf(whole, id)), whole.stats.mapped);
}

{
    const drawn = seed;
    // The same through the whole build: the course is marked finished before its last part is on the map.
    wipe();
    addCourse('Known', S.slice(0, 4), 8, 0.6);
    const p = addProject('Early'), own = mix([S[6], 1], [S[3], 0.85]), like = mix([S[3], 1], [own, 1.4]), run = (n) => db.prepare('UPDATE projects SET creation_finished = ? WHERE id = ?').run(n, p);
    const part = () => Array.from({ length: 4 }, () => addTopic(p, topicOf(own, 0.1)));
    await buildAtlas(); run(0);
    const first = addTopic(p, topicOf(like, 0.1)), lay = await buildAtlas(), settledOn = (id) => db.prepare('SELECT loose FROM map_places WHERE node_id = ?').get(id).loose === 0, away = homeOf(lay, first).size === 9 && settledOn(first);
    // Its last vectors come in two goes, and somebody opens the map before each.
    const last = Array.from({ length: 4 }, () => addTopic(p, null)); run(1);
    for (const some of [[], last.slice(0, 2), last.slice(2)]) { for (const id of some) putVector(id, topicOf(own, 0.1)); invalidateAtlas(); await buildAtlas(); }
    const done = await buildAtlas();
    check('a topic that came early is with its course after the last part, though the course is finished by then', away && togetherIn(done, [first, ...last]) === 5, `${away}, ${togetherIn(done, [first, ...last])}`);
    // A finished course that gets more parts is marked as being written again.
    db.prepare('DELETE FROM nodes WHERE project_id = ?').run(p); db.prepare('DELETE FROM vec_nodes WHERE rowid NOT IN (SELECT id FROM nodes)').run(); run(0);
    const old = addTopic(p, topicOf(like, 0.1)); await buildAtlas(); run(1); invalidateAtlas(); await buildAtlas(); const lies = settledOn(old); run(0); const more = part(), again = await buildAtlas();
    check('...and an old topic of a course that gets more parts stays', lies && homeOf(again, old).size === 9 && togetherIn(again, more) === 4 && homeOf(again, more[0]) !== homeOf(again, old), `${lies}, ${homeOf(again, old).size}, ${togetherIn(again, more)}`);
    seed = drawn;
}

console.log('\n--- one at a time ---');
{
    wipe();
    const both = addCourse('Both', S.slice(0, 3), 5);
    const topicsOf = () => db.prepare('SELECT rowid id, embedding FROM vec_nodes ORDER BY rowid').all().map(v => ({ id: Number(v.id), vec: new Float32Array(v.embedding.buffer.slice(v.embedding.byteOffset, v.embedding.byteOffset + v.embedding.byteLength)), text_hash: `text ${v.id}`, archived: 0 }));
    await buildAtlas();
    let go;
    const held = new Promise(r => { go = r; });
    const asLaid = async (some) => { await held; return { threshold: 0.8, seedCapped: false, regions: [0, 1, 2].map(i => ({ members: some.slice(i * 5, i * 5 + 5), u: unit(S[i].slice(0, 3)), off: new Map(some.slice(i * 5, i * 5 + 5).map((m, k) => [m.id, [k / 5 - 0.4, 0]])) })) }; };
    const opts = { space: vectorSpace(), archived: false, limit: 240, waiting: () => 0, likeness: async () => 0.8, arrange: (r) => new Map(r.members.map((m, k) => [m.id, [k / 9 - 0.4, 0]])), labelOf: (r) => r.members[0].id };
    const long = placeTopics(topicsOf(), { ...opts, redraw: true, layout: asLaid });
    const late = addTopic(both.p, topicOf(S[7]));
    const short = placeTopics(topicsOf(), { ...opts, redraw: false, layout: null });
    await Promise.race([short, new Promise(r => setTimeout(r, 200))]);
    go();
    await Promise.all([long, short]);
    check('a topic seated while the map is drawn again is still on it afterwards', placed(late) && both.ids.every(placed));

    // The model changes while the layout is worked out, after the vectors were read.
    const lay = rows(), was = db.prepare('SELECT * FROM map_state').get();
    const asWas = () => rows() === lay && JSON.stringify(db.prepare('SELECT * FROM map_state').get()) === JSON.stringify(was);
    const last = addTopic(both.p, topicOf(S[7])), old = topicsOf();
    const swapped = async (some) => { setSetting.run('embedding_space', 'openai:space-nine'); return asLaid(some); };
    const refused = await placeTopics(old, { ...opts, redraw: true, layout: swapped }).then(() => 'drawn', (err) => err.status);
    check('a map drawn again while the model changed is refused, and nothing is kept of it', refused === 409 && asWas(), `${refused} ${db.prepare('SELECT space FROM map_state').pluck().get()}`);
    // Read before the change, placed after it: the old vectors are still the old model's.
    const shown = await placeTopics(old, { ...opts, redraw: false, layout: null });
    check('...a new topic read before it is shown, and its place not kept either', shown.regions.some(r => r.members.some(m => m.id === last)) && asWas(), db.prepare('SELECT space FROM map_state').pluck().get());
}

// ---- a course on a map drawn again -------------------------------------------
console.log('\n--- a course keeps together on a map drawn again ---');
// One course has the subjects; every part of the others is about something of its own, and
// about as like one of those subjects as like the rest of its own course.
{
    wipe();
    const shared = S.slice(8, 13), half = subject(), put = (p, s, n) => Array.from({ length: n }, () => addTopic(p, topicOf(s, 0.1)));
    const known = addProject('Subjects'), knownIds = shared.map(s => put(known, s, 6));
    const courses = S.slice(0, 5).map((c, i) => { const p = addProject(`Course ${i}`); for (const s of shared) put(p, mix([c, 1], [s, 0.75], [subject(), 0.3]), 4); return p; });
    // One part is about a subject alone, and one land is shared by two courses.
    const lone = put(courses[0], mix([shared[4], 1], [subject(), 0.6]), 3), shares = courses.slice(1, 3).flatMap(p => put(p, half, 3));
    await buildAtlas();
    const again = await buildAtlas({ redraw: true }), print = (m) => JSON.stringify(m.regions.map(r => [r.u, r.cap, r.topics.map(t => t.id)]));
    const lands = asLands(again);
    const loneLand = homeIn(lands, lone[0]), subjectOf = homeIn(lands, knownIds[4][0]);
    const spread = courses.map(p => placesOfCourse(lands.filter(r => r !== loneLand), p));
    check('a map drawn again has each course in one place', spread.every(n => n === 1) && lands.length > 15, `${spread.join()} places, ${lands.length} lands`);
    const toOwn = Math.min(...ofCourse(lands, courses[0]).filter(r => r !== loneLand).map(r => gap(r, loneLand)));
    check('...a part about another subject nearer that subject than its course', loneLand !== subjectOf && gap(loneLand, subjectOf) < toOwn, `${gap(loneLand, subjectOf).toFixed(1)}° and ${toOwn.toFixed(1)}°`);
    check('...a land two courses share still shared', shares.every(id => homeIn(lands, id) === homeIn(lands, shares[0])));
    check('...no two lands on one another, none on a pole', noOverlap(again) && again.regions.every(r => shortOfPole(Math.asin(r.u[2]), r.cap) <= 0));
    check('...and the same map every time', print(await buildAtlas({ redraw: true })) === print(again));

    // Two parts more like each other than like the rest of their course, each on a side of its own.
    const twin = subject(), part = () => mix([S[0], 1], [twin, 1.2], [subject(), 0.6]);
    const made = [[S[0], 12, 1, [1, 0, 0]], [part(), 4, 1, [-0.5, 0.87, 0]], [part(), 4, 1, [-0.5, -0.87, 0]], [S[1], 12, 2, [-1, 0, 0]],
        [twin, 6, null, [0.3, 0.5, 0.8]], [twin, 6, null, [0.3, -0.5, -0.8]]]
        .map(([s, n, course, u], i) => ({ centroid: s, u: unit(u), members: Array.from({ length: n }, (_, k) => ({ id: i * 100 + k, project_id: course ?? 1 + k % 2, vec: s })) }));
    const between = () => [[3, 4], [3, 5], [4, 5]].map(([a, b]) => angleBetween(made[a].u, made[b].u) * DEG);
    const before = between();
    await gatherCourses(made);
    check('...two parts more like each other than their course with it too', placesOfCourse(made, 1) === 1, `${placesOfCourse(made, 1)} places`);
    check('...and lands no course has the most of stay', between().every((a, i) => Math.abs(a - before[i]) < 0.01), `${before.map(a => a.toFixed(1))} and ${between().map(a => a.toFixed(1))}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
await finish();
