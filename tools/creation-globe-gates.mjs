// tools/creation-globe-gates.mjs — a course being written, on the learner's globe.
//
// Run:  node tools/creation-globe-gates.mjs
//
// Three claims. The server gives a course's saved topics their places while the course is
// still being written, without a model call and without moving what was there
// (server/atlasArrivals.js). The names it gives them are the names the screen knows them by.
// And the lights drawn over the globe come on for a topic that is written AND has a place,
// once, and are all on at the end (src/components/creation/globe/globeLights.ts).
//
// The embedding model is a stub on this machine: a text's vector is its subject's direction
// with a little noise, so what belongs together is known before the server is asked.

import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const scratch = mkdtempSync(join(tmpdir(), 'creation-globe-gates-'));
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

const DIM = 48;
let seed = 7;
const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const unit = (v) => { const n = Math.hypot(...v); return v.map(x => x / n); };
const some = () => unit(Array.from({ length: DIM }, () => rnd() - 0.5));
const SUBJECTS = Object.fromEntries(['Rivers', 'Chords', 'Knots', 'Birds', 'Coins'].map(s => [s, some()]));
const vectorOf = (text) => {
    // The last subject named: a topic's text begins with its parent's title.
    const s = Object.keys(SUBJECTS).map(k => [text.lastIndexOf(k), k]).sort((a, b) => b[0] - a[0])[0];
    const own = some();
    return unit((s[0] < 0 ? some() : SUBJECTS[s[1]]).map((x, d) => x + own[d] * 0.2));
};
let named = 0, embedded = 0, down = false;
/** Set to hold an answer back: `reached` is called when the question is there, and it is answered when `go` is over. */
let held = null;
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', async () => {
        const say = (code, json) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
        if (!req.url.endsWith('/embeddings')) { named++; return say(200, { choices: [{ message: { content: '{"name":"A land"}' } }] }); }
        if (/Unreadable/.test(body)) return say(400, { error: { message: 'stub: cannot take this text' } });
        if (down) return say(503, { error: { message: 'stub: down' } });
        const input = [].concat(JSON.parse(body).input);
        embedded += input.length;
        if (held) { const { reached, go } = held; held = null; reached(); await go; }
        say(200, { data: input.map((text, index) => ({ index, embedding: vectorOf(text) })) });
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';

const B = new URL('../server/', import.meta.url).href;
const { default: db, vecAvailable } = await import(B + 'database.js');
const { buildAtlas } = await import(B + 'atlas.js');
const { listTasks } = await import(B + 'tasks.js');
const { embeddingRefused } = await import(B + 'embeddings.js');
const { creationPaths, mapArrivals } = await import(B + 'atlasArrivals.js');
const { routes } = await import(B + 'routes/atlas.js');
const { routes: embeddingRoutes } = await import(B + 'routes/embeddings.js');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra !== '' ? ` — ${extra}` : ''}`); }
};
if (!db.name.startsWith(scratch)) { console.log(`  FAIL  the gate is not on its scratch library — ${db.name}`); process.exit(1); }

const setSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
setSetting.run('embedding_provider', 'openai');
setSetting.run('embedding_model', 'stub-space');
setSetting.run('ai_enabled', 'true');

const addProject = (name) => Number(db.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid);
const addNode = (project, parent, title, position, note = 0) => Number(db.prepare(
    'INSERT INTO nodes (project_id, parent_id, title, position, is_note) VALUES (?, ?, ?, ?, ?)').run(project, parent, title, position, note).lastInsertRowid);

// ---- names ------------------------------------------------------------------
console.log('\n--- a node is known by its place in the course ---');
const course = addProject('Being written');
{
    // Saved out of order, as two parts of a course can be.
    const later = addNode(course, null, 'Chords two', 1);
    const early = addNode(course, null, 'Chords one', 0);
    const section = addNode(course, early, 'Chords section', 0);
    const b = addNode(course, section, 'Chords b', 1), a = addNode(course, section, 'Chords a', 0);
    const note = addNode(course, section, 'My own note', 2, 1);
    const gone = addNode(course, section, 'Chords gone', 3);
    db.prepare("UPDATE nodes SET deleted_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(gone);
    const paths = new Map(creationPaths(course).map(n => [n.id, n.path]));
    check('phases, sections and topics are named by position, not by when they were saved',
        paths.get(early) === 'p0' && paths.get(later) === 'p1' && paths.get(section) === 'p0s0' && paths.get(a) === 'p0s0t0' && paths.get(b) === 'p0s0t1',
        JSON.stringify([...paths]));
    check('a note and a deleted topic have no name', !paths.has(note) && !paths.has(gone) && paths.size === 5);
    check('another course has none of them', creationPaths(course + 1).length === 0);
}

// ---- the map ----------------------------------------------------------------
if (!vecAvailable) console.log('SKIPPED: sqlite-vec is not available on this build, so there is no map.');
else {
    console.log('\n--- its topics take their places while it is written ---');
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const placesOf = (map) => new Map(map.regions.flatMap(r => {
        const u = unit(r.u), e1 = unit(cross(Math.abs(u[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1], u)), e2 = unit(cross(u, e1));
        return r.topics.map(t => [t.id, unit(u.map((v, k) => v + e1[k] * (t.x - r.x) / r.radius * r.cap + e2[k] * (t.y - r.y) / r.radius * r.cap))]);
    }));
    const degrees = (a, b) => Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * 180 / Math.PI;

    db.prepare('DELETE FROM nodes').run();
    const old = addProject('Old');
    const oldIds = ['Rivers', 'Knots', 'Birds'].flatMap(s => Array.from({ length: 12 }, (_, i) => addNode(old, null, `${s} ${i}`, i)));
    await mapArrivals(old);
    const before = placesOf(await buildAtlas({ names: false }));
    check('the library is on the map', oldIds.every(id => before.has(id)));

    const phase = addNode(course, null, 'Chords', 0), section = addNode(course, phase, 'Chords by ear', 0);
    const topics = Array.from({ length: 8 }, (_, i) => addNode(course, section, `Chords ${i}`, i));
    named = 0; embedded = 0;
    const first = await mapArrivals(course);
    const now = placesOf(first.atlas);
    check('every new topic has a place at once', first.ready === true && topics.every(id => now.has(id)));
    check('...and the phase itself, which the planet turns to', now.has(phase));
    check('...under the name the screen knows it by', first.nodes.find(n => n.id === topics[3])?.path === 'p0s0t3');
    check('only what is new is asked of the embedding model', embedded === 10, embedded);
    const moved = oldIds.map(id => degrees(before.get(id), now.get(id))).sort((a, b) => a - b);
    check('nothing that lay there is laid out again', moved[Math.floor(moved.length / 2)] < 3 && moved.at(-1) < 8, moved.at(-1).toFixed(1));
    const homes = new Set(first.atlas.regions.filter(r => r.topics.some(t => topics.includes(t.id))).map(r => r.id));
    check('topics of one subject lie together', homes.size === 1, homes.size);
    check('no region is named meanwhile: the chat model is the course writer\'s', named === 0, named);

    const more = Array.from({ length: 4 }, (_, i) => addNode(course, phase, `Coins ${i}`, i + 1));
    const second = await mapArrivals(course);
    const later = placesOf(second.atlas);
    check('the next part joins, and the first one is still there', more.every(id => later.has(id)) && topics.every(id => later.has(id)));

    // A page that gave up on its request asks again.
    addNode(course, phase, 'Coins of the first question', 7);
    let go;
    const reached = new Promise(r => { held = { reached: r, go: new Promise(done => { go = done; }) }; });
    const asks = [mapArrivals(course)];
    await reached;
    const late = addNode(course, phase, 'Coins saved meanwhile', 8);
    asks.push(mapArrivals(course), mapArrivals(course));
    check('asked again while it works, one more waits, and no third', asks[0] !== asks[1] && asks[1] === asks[2]);
    go();
    check('the one that runs has what was saved before it', !placesOf((await asks[0]).atlas).has(late));
    const has = placesOf((await asks[1]).atlas).has(late), fresh = mapArrivals(course);
    check('...which has what was saved since, and what is asked later is a question of its own', has && fresh !== asks[1] && (await fresh).ready);

    addNode(course, phase, 'Coins of a model that is away', 9);
    down = true;
    const without = await mapArrivals(course);
    check('...and no task is listed for a page that asks by itself', listTasks().length === 0, listTasks().map(t => `${t.label} ${t.status}`).join());
    check('a model that does not answer is said, with the map there is', without.ready === false && without.atlas.regions.length > 0 && !without.atlas.off);
    // The date of a failure is part of what the map is read by: a new one after every try built it again.
    const LONG_AGO = '2026-01-01 00:00:00';
    db.prepare("UPDATE node_embeddings SET updated_at = ? WHERE status = 'error' OR status = 'unavailable'").run(LONG_AGO);
    await mapArrivals(course);
    const dates = db.prepare("SELECT updated_at FROM node_embeddings WHERE status = 'error' OR status = 'unavailable'").pluck().all();
    check('...and asked again without an answer, the map is not worked out again', dates.length === 1 && dates[0] === LONG_AGO, dates.join());
    down = false;
    const odd = addNode(old, null, 'Unreadable Knots', 40);
    addNode(course, phase, 'Coins beside it', 10);
    const beside = await mapArrivals(course);
    check('a text of another course that the model cannot take does not hold this one up', beside.ready === true && placesOf(beside.atlas).has(beside.nodes.at(-1).id), beside.ready);
    db.prepare('DELETE FROM nodes WHERE id = ?').run(odd);

    // A connection for chat only: nothing will ever answer.
    addNode(course, phase, 'Coins for a chat model', 11);
    const status = async () => {
        let said = null;
        await embeddingRoutes.calls.find(c => c.method === 'get' && c.args[0] === '/api/embeddings/status').args.at(-1)({ query: { probe: 'false' } }, { json: (j) => { said = j; }, status() { return this; } });
        return said;
    };
    const base = process.env.AI_BASE_URL, asked = embedded, before_ = await status();
    delete process.env.AI_BASE_URL;
    const refused = await mapArrivals(course), after_ = await status();
    process.env.AI_BASE_URL = base;
    check('a connection that makes no vectors at all is said for good, before the globe is offered too',
        refused.atlas.off === true && refused.ready === false && embedded === asked && before_.refused === false && after_.refused === true, JSON.stringify([refused.atlas.off, before_.refused, after_.refused]));
    const turnedAway = (over, provider) => {
        const kept = Object.fromEntries(['AI_BASE_URL', 'AI_PROVIDER', 'AI_MODEL'].map(k => [k, process.env[k]]));
        setSetting.run('embedding_provider', provider);
        for (const [k, v] of Object.entries(over)) if (v === null) delete process.env[k]; else process.env[k] = v;
        const is = embeddingRefused();
        Object.assign(process.env, kept);
        setSetting.run('embedding_provider', 'openai');
        return is;
    };
    const cases = [turnedAway({ AI_BASE_URL: 'https://api.anthropic.com/v1' }, 'auto'), turnedAway({ AI_BASE_URL: 'https://api.anthropic.com/v1' }, 'ollama'), turnedAway({}, 'auto'), turnedAway({ AI_BASE_URL: null, AI_PROVIDER: null, AI_MODEL: null }, 'auto')];
    check('a chat-only connection and none at all are such, vectors made elsewhere and an endpoint that has them are not', cases.join() === 'true,false,false,true', cases.join());
    check('...and that is not kept when there is one again', !(await mapArrivals(course)).atlas.off);

    // The names that were not asked for meanwhile come with the first look at the library.
    named = 0;
    await buildAtlas();
    for (let i = 0; i < 100 && !named; i++) await new Promise(r => setTimeout(r, 20));
    check('the library asks for the names the run did without', named > 0);
}

// ---- the request ------------------------------------------------------------
console.log('\n--- the request ---');
{
    const call = async (body) => {
        const out = { code: 200, json: null };
        const route = routes.calls.find(c => c.method === 'post' && c.args[0] === '/api/atlas/arrivals');
        const res = { status(c) { out.code = c; return res; }, json(j) { out.json = j; return res; } };
        await route.args.at(-1)({ body }, res, () => { });
        return out;
    };
    for (const projectId of [undefined, 0, -1, 1.5, 'x']) check(`"${projectId}" is not a course`, (await call({ projectId })).code === 400);
    const was = embedded, trash = addProject('Thrown away');
    addNode(trash, null, 'Knots nobody sees', 0);
    db.prepare("UPDATE projects SET deleted_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(trash);
    const none = [(await call({ projectId: 99_999 })).code, (await call({ projectId: trash })).code];
    check('one that is not there, or in the trash, starts nothing', none.join() === '404,404' && embedded === was, `${none}, ${embedded - was}`);
    const ok = await call({ projectId: course });
    check('a course gets the map and its nodes', ok.code === 200 && Array.isArray(ok.json?.nodes) && !!ok.json?.atlas);
}

// ---- the lights -------------------------------------------------------------
console.log('\n--- the lights ---');
{
    const esbuild = createRequire(import.meta.url)('esbuild');
    mkdirSync(join(root, 'node_modules', '.cache'), { recursive: true });
    const dir = mkdtempSync(join(root, 'node_modules', '.cache', 'creation-globe-'));
    await esbuild.build({
        stdin: { contents: "export * from './src/components/creation/globe/globeLights';\nexport { aimAt, lookFor } from './src/components/creation/globe/globeAim';\nexport { answered, askDue, NOT_ASKED } from './src/components/creation/globe/globeAsk';\nexport { rotate } from './src/components/atlas/globeProjection';\nexport { foldScene, sceneAt } from './src/components/creation/sceneState';\n", resolveDir: root, loader: 'ts' },
        bundle: true, format: 'esm', platform: 'node', outfile: join(dir, 'lights.mjs'), logLevel: 'silent',
    });
    const L = await import(pathToFileURL(join(dir, 'lights.mjs')).href);
    rmSync(dir, { recursive: true, force: true });

    const leaf = (title, status) => ({ key: title, title, status, children: [] });
    const run = (statuses, over = {}) => ({
        name: 'Course', status: 'running', shape: 'full', attempt: 1, startedAt: Date.now(), track: null,
        tree: [{ key: 'p', title: 'Phase', status: 'generating', children: [{ key: 's', title: 'Section', status: 'generating', children: statuses.map((s, i) => leaf(`T${i}`, s)) }] }],
        ...over,
    });
    let m = L.foldScene(null, run(['pending', 'pending', 'pending']), 0, 'create');
    m = L.foldScene(m, run(['created', 'generating', 'pending']), 10);
    const [a, b] = m.tree[0].sections[0].topics;
    check('the scene names its topics as the server does', a.id === 'p0s0t0' && m.tree[0].id === 'p0', a.id);
    const at = (s) => ({ u: [0, 0, 1], from: [0, 0, 1], movedAt: -1, at: s });
    check('a topic that is not written stays dark', L.litFrom(b, at(2)) === Infinity);
    check('one that is written is lit when it is written', L.litFrom(a, at(2)) === a.doneAt);
    check('...or as soon as it has a place, when that comes later', L.litFrom(a, at(20)) > 20 && L.litFrom(a, at(20)) < 21);
    check('...and what was written before the picture began is lit in its first frame, without a flight', L.litFrom({ ...a, doneAt: -1000 }, at(0)) === -1000 && L.litFrom({ ...a, doneAt: null }, at(0)) === Infinity);
    check('it is counted when its spark lands, not before',
        L.landedAt(L.sceneAt(m, a.doneAt + L.LANDED_S - 0.05)) === 0 && L.landedAt(L.sceneAt(m, a.doneAt + L.LANDED_S + 0.05)) === 1);
    check('a spark is counted before it is out of the air', L.LANDED_S <= L.FLIGHT_S);
    m = L.foldScene(m, run(['created', 'created', 'created'], { status: 'complete' }), 20);
    check('at the end all of them are counted', L.landedAt(L.sceneAt(m, 40)) === 3, L.landedAt(L.sceneAt(m, 40)));

    // Where the planet looks: at every topic written so far while they fit, the one in work among them.
    {
        const dir = (deg) => [Math.sin(deg * Math.PI / 180), Math.cos(deg * Math.PI / 180), 0];
        const place = (deg) => ({ u: dir(deg), from: dir(deg), movedAt: -1, at: 0 });
        const deg = (u) => Math.round(Math.atan2(u[0], u[1]) * 180 / Math.PI);
        let n = L.foldScene(null, run(['pending', 'pending', 'pending', 'pending']), 0, 'create');
        n = L.foldScene(n, run(['created', 'pending', 'pending', 'pending']), 10);
        n = L.foldScene(n, run(['created', 'created', 'generating', 'pending']), 20);
        const ps = new Map([['p0s0t0', place(100)], ['p0s0t1', place(12)], ['p0s0t2', place(0)], ['p0s0t3', place(8)]]);
        const now = L.aimAt(n, ps);
        check('the planet looks for the topic in work and all that is written, the nearest first', deg(now.main) === 0 && now.places.map(deg).join() === '0,12,100', now.places.map(deg).join());
        ps.delete('p0s0t2');
        const bare = L.aimAt(n, ps);
        check('...and to the last written one while that has no place yet', deg(bare.main) === 12 && bare.places.length === 2, bare.places.map(deg).join());
        const done = L.aimAt(L.foldScene(n, run(['created', 'created', 'created', 'created'], { status: 'complete' }), 30), ps);
        check('at the end it takes in the whole course', done.places.length === 3 && done.main === null, done.places.length);
        check('with nothing of the course on it there is nothing to turn to', L.aimAt(n, new Map()) === null);

        // The look itself. Longitude and latitude in degrees; a phone's room, in the planet's radius at zoom 1.
        const rad = Math.PI / 180, room = { left: 1.09, right: 1.09, up: 1.42, down: 1.57 };
        const on = (lon, lat = 0) => [Math.sin(lon * rad) * Math.cos(lat * rad), Math.cos(lon * rad) * Math.cos(lat * rad), Math.sin(lat * rad)];
        // Where a place is drawn from over `middle`, worked out by turning the ball: first round its axis, then towards the reader.
        const seen = (u, look) => {
            const lon = Math.atan2(look.middle[0], look.middle[1]), lat = Math.asin(look.middle[2]);
            const x = u[0] * Math.cos(lon) - u[1] * Math.sin(lon), d = u[0] * Math.sin(lon) + u[1] * Math.cos(lon);
            return { x: x * look.k, y: (u[2] * Math.cos(lat) - d * Math.sin(lat)) * look.k, front: d * Math.cos(lat) + u[2] * Math.sin(lat) };
        };
        const inside = (u, look) => { const s = seen(u, look); return s.front > 0.34 && Math.abs(s.x) < room.right && s.y < room.up && -s.y < room.down; };
        const aim = (us, main = us[0]) => ({ key: '', places: main ? [...us].sort((a, b) => degreesOf(main, a) - degreesOf(main, b)) : us, main });
        const degreesOf = (a, b) => Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) / rad;
        const one = L.lookFor(aim([on(20, 30)]), room, null);
        check('one topic is looked at from close by, in the middle', degreesOf(one.middle, on(20, 30)) < 0.1 && one.k === 1.9, JSON.stringify(one));
        check('the next one beside it is in view already: nothing turns', L.lookFor(aim([on(28, 34), on(20, 30)]), room, one) === null);
        const two = [on(105, 10), on(20, 30)], both = L.lookFor(aim(two), room, one);
        check('one further off: the planet goes back until both are in view', !!both && both.k < 1.6 && both.k > 1.14 && two.every(u => inside(u, both)), JSON.stringify(both));
        check('...with room to spare, so what comes beside them moves nothing', L.lookFor(aim([on(106, 12), ...two]), room, both) === null);
        // Eight beside each other, and one that belongs elsewhere.
        const flock = Array.from({ length: 8 }, (_, i) => on(50 + (i % 4) * 4, 12 + (i >> 2) * 4)), stray = on(-4, -14);
        const lean = L.lookFor(aim([...flock, stray], flock[0]), room, null), side = (u) => Math.hypot(seen(u, lean).x, seen(u, lean).y);
        const typical = flock.map(side).sort((a, b) => a - b)[4];
        check('one topic far from all the others stays in view, and they are nearer the middle than it', [...flock, stray].every(u => inside(u, lean)) && typical < side(stray) * 0.7, `${typical.toFixed(2)} ${side(stray).toFixed(2)}`);
        // With more of them the one is left out, and the look it had pushed aside is given up.
        const crowd = Array.from({ length: 18 }, (_, i) => on(50 + (i % 5) * 4, 8 + (i % 4) * 4)), whole = [...crowd, stray];
        const early = L.lookFor(aim([...crowd.slice(0, 6), stray], crowd[0]), room, null), later = L.lookFor(aim(whole, crowd[0]), room, early);
        const offOf = (l) => crowd.map(u => { const p = seen(u, l); return Math.hypot(p.x, p.y); }).reduce((a, b) => a + b) / crowd.length;
        check('of many topics a single one far away is left out: the course comes to the middle', !!later && crowd.every(u => inside(u, later)) && offOf(later) < offOf(early) * 0.6, `${offOf(early).toFixed(2)} ${later && offOf(later).toFixed(2)}`);
        check('...and that look is kept', L.lookFor(aim([on(60, 10), ...whole]), room, later) === null);
        check('...but the topic in work is in view wherever it lies', inside(stray, L.lookFor(aim(whole, stray), room, later)));
        const last = L.lookFor(aim(whole, null), room, null);
        check('...and at the end the course is in the middle too', offOf(last) < 0.45, offOf(last).toFixed(2));
        // A course that grows half round the planet, each topic a little beside the last.
        const path = Array.from({ length: 150 }, (_, i) => on(i * 1.1 + 14 * Math.sin(i * 1.9), 26 * Math.sin(i * 0.37)));
        let look = null, moves = 0, lost = 0, nearest = Infinity;
        path.forEach((u, i) => {
            const next = L.lookFor(aim(path.slice(0, i + 1), u), room, look);
            if (next) { look = next; moves++; nearest = Math.min(nearest, next.k); }
            if (!inside(u, look) || (i < 60 && !path.slice(0, i + 1).every(v => inside(v, look)))) lost++;
        });
        check('a course that grows stays in view whole while it fits, and the topic in work always', lost === 0, lost);
        check('...without a turn at every topic', moves > 2 && moves < path.length / 5, moves);
        const kept = path.filter(u => inside(u, look)).length;
        check('...and when it no longer fits, the planet goes back no further, and most of it is still seen', nearest === 1.14 && look.k === 1.14 && kept > 75 && kept < 150, `${nearest} ${kept}`);
        const over = L.lookFor(aim(path, null), room, look);
        check('at the end it is looked at from as far as the whole planet', over.k >= 1 && over.k <= 1.35 && path.filter(u => inside(u, over)).length > kept, path.filter(u => inside(u, over)).length);
        // Every place planned so far, seen from afar, has the first topic in it too.
        const planned = L.lookFor(aim([on(0), on(20, 30), on(60, 20)], null), room, null), near = L.lookFor(aim([on(20, 30)]), room, planned);
        // A room with more space on one side, held against how the planet itself is drawn (`rotate`), the poles too.
        const drawn = (u, l) => L.rotate(u, Math.atan2(l.middle[0], l.middle[1]), Math.asin(Math.max(-1, Math.min(1, l.middle[2]))));
        const uneven = { left: 0.45, right: 1.3, up: 0.5, down: 1.2 };
        const out = [[on(0), on(30), on(12, 18)], [on(170, 50), on(200, 61), on(140, 58)], [on(0, 90), on(40, 66), on(220, 80)], [on(0, -90), on(100, -70), on(190, -78)]]
            .filter(us => { const l = L.lookFor(aim(us), uneven, null); return !us.every(u => { const [x, y] = drawn(u, l).map(v => v * l.k); return x < uneven.right && -x < uneven.left && y < uneven.up && -y < uneven.down; }); });
        check('in a room with more space on one side the places lie in that room, at the poles as well', out.length === 0, JSON.stringify(out));
        check('nothing to look at is no look', L.lookFor({ key: '', places: [], main: null }, room, null) === null);
        const low = [on(0, -20), on(30, 25), on(10, 40)], none = L.lookFor(aim(low), { left: 1, right: 1, up: -0.4, down: 1.2 }, null);
        check('in a window with no room above the middle the places lie under it', none.k >= 1.14 && none.middle.every(Number.isFinite) && low.every(u => drawn(u, none)[1] * none.k < 0.06), JSON.stringify([none, low.map(u => drawn(u, none)[1])]));
        check('from the look over the whole course, before the first topic or after the end, a topic in work is come near to', planned.k <= 1.35 && near?.k === 1.9, JSON.stringify(near));
    }
    // When the places are asked for.
    {
        const wanted = ['p0', 'p0s0t0', 'p0s0t1'], here = new Set(), has = (id) => here.has(id);
        let asked = L.NOT_ASKED;
        check('parts without a place are asked for', L.askDue(wanted, has, '', asked) && !L.askDue([], has, '', asked));
        here.add('p0'); asked = L.answered(wanted, has, '', 3);
        check('...again while answers bring some of them', L.askDue(wanted, has, '', asked));
        asked = L.answered(wanted, has, '', 2);
        check('...and not again for the same ones after an answer that brought none', !L.askDue(wanted, has, '', asked) && L.askDue([...wanted, 'p1'], has, '', asked));
        check('at the end they are asked for once more', L.askDue(wanted, has, 'done|9', asked));
        asked = L.answered(wanted, has, 'done|9', 2);
        check('a run that is over with a part that never gets a place is not asked about for ever', !L.askDue(wanted, has, 'done|9', asked));
        check('...and continued, what it writes then is', L.askDue([...wanted, 'p1'], has, '', asked) && L.askDue([...wanted, 'p1'], has, 'done|9', asked));
        check('...and continued to an end with nothing new in it, once more again', !L.askDue(wanted, has, '', asked) && L.askDue(wanted, has, 'done|14', asked));
    }
    const glide = { u: [1, 0, 0], from: [0, 1, 0], movedAt: 5, at: 0 };
    const mid = L.placeAt(glide, 5.35);
    // What is drawn, on a sheet that keeps the calls.
    {
        const calls = [], state = {};
        const sheet = new Proxy({}, {
            get: (_, k) => k in state ? state[k] : k === 'measureText' ? (s) => ({ width: s.length * 10 })
                : k === 'createRadialGradient' ? () => ({ addColorStop() { } }) : (...args) => { calls.push({ k, args, alpha: state.globalAlpha, direction: state.direction }); },
            set: (_, k, v) => { state[k] = v; return true; },
        });
        const had = globalThis.document;
        globalThis.document = { createElement: () => ({ getContext: () => sheet }) };
        const lights = L.createLights({ w: 800, h: 700, dark: true, still: false, em: 1, font: 'x', accent: [0, 0, 1], ink: '#000', ring: '#fff', top: 60, bottom: 600 });
        if (had === undefined) delete globalThis.document; else globalThis.document = had;
        const view = { cx: 400, cy: 300, R: 250, k: 1, spot: (u, lift = 0) => ({ x: 400 + u[0] * 250 * (1 + lift), y: 300 - u[1] * 250 * (1 + lift), front: u[2] }) };
        const at = (x, front = 1) => { const u = [x, 0, front * Math.sqrt(1 - x * x)]; return { u, from: u, movedAt: -1, at: 0 }; };
        let c = L.foldScene(null, run(['pending', 'pending', 'pending']), 0, 'create');
        c = L.foldScene(c, run(['created', 'created', 'generating']), 10);
        const drawAt = (memory, now, places) => { calls.length = 0; lights.draw(sheet, view, L.sceneAt(memory, now), places, 1); return calls.filter(x => x.k === 'arc' && x.args[1] === 300 && x.args[2] < 20).map(x => [Math.round(x.args[0]), Math.round(x.args[2] * 10) / 10]); };
        const places = new Map([['p0s0t0', at(0)], ['p0s0t1', at(0.4, -1)], ['p0s0t2', at(-0.4)]]);
        const spots = drawAt(c, 30, places);
        check('a written topic is drawn at its place, the one in work too, and one round the back is not', spots.some(s => s[0] === 400) && spots.some(s => s[0] === 300) && !spots.some(s => s[0] === 500), JSON.stringify(spots));
        const said = calls.filter(x => x.k === 'fillText');
        check('the topic in work has its title, and says where it stands', said.length === 1 && said[0].args[0] === 'T2' && lights.title()?.y1 < 300, JSON.stringify(said.map(s => s.args[0])));
        const name = (title) => { const n = structuredClone(c); n.tree[0].sections[0].topics[2].title = title; drawAt(n, 30, places); return calls.find(x => x.k === 'fillText'); };
        const arabic = name('\u0645\u0642\u062f\u0645\u0629'), long = name('A' + '\u{1F30A}'.repeat(60)).args[0];
        check('a title is written in its own direction', arabic.direction === 'rtl' && name('Tides').direction === 'ltr' && name('HTTP \u0645\u0642\u062f\u0645\u0629 \u0641\u0627\u0631\u0633\u06cc').direction === 'rtl');
        check('...and cut between characters', long.endsWith('\u2026') && [...long].length > 9 && [...long].slice(1, -1).every(s => s === '\u{1F30A}') && long.length < 60, [...long].length);
    }
    check('a light on land that moved glides with it', L.placeAt(glide, 5)[1] > 0.999 && L.placeAt(glide, 9)[0] === 1 && Math.abs(Math.hypot(...mid) - 1) < 1e-6 && mid[0] > 0.3 && mid[1] > 0.3);
}

// ---- the globe on the page --------------------------------------------------
console.log('\n--- the land is traced beside the page ---');
{
    const dir = mkdtempSync(join(root, 'node_modules', '.cache', 'creation-globe-'));
    await createRequire(import.meta.url)('esbuild').build({
        stdin: { contents: "export * from './src/components/atlas/landBuild'; export { buildTerrain } from './src/components/atlas/globeTerritories'; export { unit3 } from './src/components/atlas/globeProjection';", resolveDir: root, loader: 'ts' },
        bundle: true, format: 'esm', outfile: join(dir, 'land.mjs'), logLevel: 'silent',
    });
    const { prepareLand, tracedLand, buildTerrain, unit3 } = await import(pathToFileURL(join(dir, 'land.mjs')).href);
    rmSync(dir, { recursive: true, force: true });
    const land = [[1, [1, 0.2, 0], 0.3], [2, [0.8, 0.6, 0.3], 0.25], [3, [-0.4, 0.1, 1], 0.4]].map(([id, u, cap]) => ({ id, u, cap }));
    const seeds = land.map(r => ({ ...r, u: unit3(r.u) }));
    const known = globalThis.Worker;
    let how = 'works', left = 0;
    globalThis.Worker = class {
        constructor() { if (how === 'refused') throw new Error('no worker'); left++; }
        terminate() { left--; }
        postMessage(s) {
            const { ownerAt, ownerNear, ...lines } = buildTerrain(structuredClone(s));
            setTimeout(() => (how === 'fails' ? this.onerror(new Error('x')) : this.onmessage({ data: structuredClone({ land: lines }) })), s.length === 2 ? 60 : 0);
        }
    };
    for (how of ['refused', 'fails']) await prepareLand(land);
    check('a worker that is refused or fails is over at once, and the map traces its land itself', tracedLand(seeds) === undefined && left === 0, left);
    how = 'works';
    // Two at once: the one asked for last is the one that is kept, though it is there first.
    await Promise.all([prepareLand(land.slice(0, 2)), prepareLand(land)]);
    const ahead = tracedLand(seeds), own = buildTerrain(seeds), given = buildTerrain(seeds, undefined, ahead);
    check('what was traced ahead is kept for the places it was traced for', !!ahead && tracedLand(seeds.slice(0, 2)) === undefined && left === 0);
    const lines = ({ territories, borders, coasts, waterlines, landShare }) => JSON.stringify([territories, borders, coasts, waterlines, landShare]);
    const asks = Array.from({ length: 300 }, (_, i) => unit3([Math.sin(i), Math.cos(i * 1.7), Math.sin(i * 0.3 + 1)]));
    check('...is line for line the land the map would trace', given.territories[0].loops.length > 0 && lines(given) === lines(own));
    check('...and says the same about every place on it', asks.every(u => given.ownerAt(u) === own.ownerAt(u) && given.ownerNear(u, 0.01) === own.ownerNear(u, 0.01)) && new Set(asks.map(own.ownerAt)).size > 2);
    globalThis.Worker = known;
}

console.log('\n--- the globe on the page ---');
{
    // The real component on a clock the cases move. The planet is a stand-in that says where it is told to look.
    const require = createRequire(import.meta.url);
    const { JSDOM } = require('jsdom');
    const { window } = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true, url: 'http://localhost/' });
    const doc = window.document;
    let clock = 1000, waiting = [], ids = 0;
    const later = (fn, ms, ...rest) => { waiting.push({ id: ++ids, at: clock + ms, fn: (t) => fn(...(rest.length ? rest : [t])) }); return ids; };
    const drop = (id) => { waiting = waiting.filter(w => w.id !== id); };
    Object.defineProperty(performance, 'now', { value: () => clock, configurable: true });
    window.setTimeout = (fn, ms = 0, ...rest) => later(fn, ms, ...rest);
    window.AnimationEvent = class extends window.Event { };
    window.HTMLCanvasElement.prototype.getContext = () => null;
    const after = (ms) => new Promise(r => { later(r, ms); });
    const G = globalThis.__globe = { rest: true, faced: [], cities: true, shift: 0, redrawn: 0 };
    let fades = [];
    window.Element.prototype.animate = function (frames, how) {
        const one = { el: this, frames, how, cancelled: false };
        fades.push(one);
        return { finished: after(how.duration), cancel() { one.cancelled = true; } };
    };
    for (const [name, value] of Object.entries({
        window, document: doc, navigator: window.navigator, HTMLElement: window.HTMLElement, Element: window.Element, Node: window.Node,
        requestAnimationFrame: (fn) => later(fn, 16), cancelAnimationFrame: drop, IS_REACT_ACT_ENVIRONMENT: true,
    })) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    const stubs = {
        api: 'export const api = { getAtlas: () => globalThis.__globe.atlas(), mapArrivals: (id) => globalThis.__globe.arrivals(id) };',
        store: "const s = { pageTint: null, accentColor: '#3366cc' }; export const useStore = (sel) => sel(s); export const DEFAULT_THEME_TINT = '#fff';",
        themeSurfaces: "export const atlasSurfaces = () => ({ ink: [0, 0, 0], ring: [0, 0, 0] });",
        GlobeMap: `import { createElement, forwardRef, useImperativeHandle, useRef } from 'react';
            export default forwardRef(function GlobeMap(props, ref) {
                const G = globalThis.__globe, land = useRef(null);
                G.props = props;
                useImperativeHandle(ref, () => ({
                    canvas: () => land.current, atRest: () => G.rest, citiesSettled: () => G.cities, redraw() { G.redrawn++; },
                    view: () => ({ cx: 500, cy: 400, R: 300, k: 1, spot: () => ({ x: 0, y: 0, front: 1 }) }),
                    face: (middle, k, how) => { G.faced.push({ ...how, still: G.still() }); },
                    placeOf: (id) => (G.props.regions.some(r => r.topics.some(t => t.id === id)) ? [Math.sin(id + G.shift), Math.cos(id + G.shift), 0] : null),
                }), []);
                return createElement('div', { 'data-planet': '' }, createElement('canvas', { ref: land, 'data-land': '' }));
            });`,
    };
    const dir = mkdtempSync(join(root, 'node_modules', '.cache', 'creation-globe-'));
    await require('esbuild').build({
        stdin: { contents: "export { default as CreationGlobe } from './src/components/creation/CreationGlobe';\nexport { foldScene } from './src/components/creation/sceneState';\n", resolveDir: root, loader: 'tsx' },
        bundle: true, format: 'cjs', platform: 'node', outfile: join(dir, 'globe.cjs'), jsx: 'automatic', packages: 'external', logLevel: 'silent',
        define: { 'import.meta.url': '"file:///land/"' },
        plugins: [{ name: 'globe-stubs', setup(b) {
            b.onResolve({ filter: /^\.\.?\/.*(\/api|\/store|themeSurfaces|GlobeMap)$/ }, (a) => (a.importer.endsWith('CreationGlobe.tsx') ? { path: a.path.split('/').pop(), namespace: 'stub' } : undefined));
            b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path], loader: 'js', resolveDir: root }));
        } }],
    });
    const React = require('react'), { createRoot } = require('react-dom/client');
    const { CreationGlobe, foldScene } = require(join(dir, 'globe.cjs'));
    rmSync(dir, { recursive: true, force: true });

    const elapse = async (ms) => {
        for (const end = clock + ms; clock < end;) {
            clock += 16;
            const due = waiting.filter(w => w.at <= clock);
            waiting = waiting.filter(w => w.at > clock);
            await React.act(async () => { for (const w of due) w.fn(clock); });
        }
    };
    const leaf = (s, i) => ({ key: `T${i}`, title: `T${i}`, status: s, children: [] });
    const run = (statuses, over = {}) => ({
        name: 'Course', status: 'running', shape: 'full', attempt: 1, startedAt: 1, track: null,
        tree: [{ key: 'p', title: 'Phase', status: 'generating', children: [{ key: 's', title: 'Section', status: 'generating', children: statuses.map(leaf) }] }], ...over,
    });
    const PATHS = ['p0', 'p0s0t0', 'p0s0t1', 'p0s0t2', 'p0s0t3', 'p0s0t4'];
    const land = (ids) => [{ projects: [], topics: ids.map(id => ({ id })) }];
    const onMap = (id) => G.props.regions[0].topics.some(t => t.id === id);
    /** The map with the first `n` of those parts on it. */
    const with_ = (n) => ({ ready: true, atlas: { regions: land(PATHS.slice(0, n).map((_, i) => i + 1)) }, nodes: PATHS.slice(0, n).map((path, i) => ({ id: i + 1, path })) });
    const still = () => [...doc.querySelectorAll('[data-planet] canvas')].find(c => !c.hasAttribute('data-land')) ?? null;
    G.still = () => !!still();
    let page = null;
    const LOOK = { w: 1000, h: 800, dark: false, phone: false, still: false, em: 1, font: 'x', accent: [0, 0, 1], beside: false, quiet: { x: 0, y: 600, w: 1000, h: 200 }, field: { x: 0, y: 60, w: 1000, h: 540 }, buttons: 60, edge: [100, 100] };
    const open = async (statuses, { atlas = async () => ({ regions: land([99]) }), arrivals, props = {}, over } = {}) => {
        await close();
        waiting = []; fades = [];
        const said = { none: [], drawn: 0, left: 0, atlas: 0, asked: [] };
        Object.assign(G, { rest: true, faced: [], cities: true, shift: 0, redrawn: 0, atlas: () => { said.atlas++; return atlas(said.atlas); }, arrivals: () => { said.asked.push(clock); return arrivals(said.asked.length); } });
        const memory = { current: foldScene(null, run(statuses, over), 0, 'create') };
        const root = createRoot(doc.body.appendChild(doc.createElement('div')));
        const given = { memory, openedAt: { current: clock }, projectId: 7, look: () => LOOK, envKey: 'a', width: 1000, height: 800, resumed: false, replaces: false, leaving: false,
            onDrawn: () => { said.drawn++; }, onFrame: () => { }, onLeft: () => { said.left++; }, onNone: (ever) => { said.none.push(ever); }, onNoRoom: () => { }, ...props };
        const show = (more = {}) => React.act(async () => root.render(React.createElement(CreationGlobe, Object.assign(given, more))));
        page = { said, memory, show, root, says: (s, o) => { memory.current = foldScene(memory.current, run(s, o), (clock - 1000) / 1000); } };
        await show();
        return page;
    };
    const close = async () => { if (page) { const { root } = page; page = null; await React.act(async () => root.unmount()); } };
    const host = () => doc.querySelector('[data-creation-globe]');

    // How often the server is asked.
    let p = await open(['created', 'generating', 'pending'], { arrivals: async () => with_(3) });
    await elapse(20_000);
    const settled = p.said.asked.length;
    await elapse(60_000);
    check('a part that never gets a place is not asked for as long as the screen is open', settled >= 1 && settled <= 3 && p.said.asked.length === settled, `${settled}, then ${p.said.asked.length}`);
    G.arrivals = () => { p.said.asked.push(clock); return Promise.resolve(with_(5)); };
    p.says(['created', 'created', 'created', 'generating']);
    await elapse(12_000);
    check('...and what is planned since is', p.said.asked.length > settled);
    p.says(['created', 'created', 'created', 'created'], { status: 'complete' });
    await elapse(12_000);
    const ended = p.said.asked.length;
    await elapse(30_000);
    check('...once more at the end, and then no more', p.said.asked.length === ended);
    G.arrivals = () => { p.said.asked.push(clock); return Promise.resolve(with_(6)); };
    p.says(['created', 'created', 'created', 'created', 'generating']);
    await elapse(12_000);
    check('a run continued on this screen gets its new places', p.said.asked.length > ended && p.said.none.length === 0);

    // Answers that fail.
    let away = true;
    p = await open(['created', 'generating'], { atlas: async () => ({ regions: land([1, 2, 99]) }), arrivals: async (n) => { if (!away) return with_(3); if (n % 2) throw new Error('gone'); return { ...with_(2), ready: false }; } });
    await elapse(80_000);
    const gaps = p.said.asked.slice(1).map((t, i) => (t - p.said.asked[i]) / 1000);
    check('a model that does not answer is asked again less and less often, and the globe stays', p.said.none.length === 0 && !!host() && gaps.length === 4 && gaps[0] < 3 && gaps[1] >= 10 && gaps[2] >= 30 && gaps[3] >= 30, gaps.map(g => g.toFixed(1)).join(' '));
    check('...with what has its place already on it', G.faced.length > 0 && G.props.stage.lights().length === 2, G.props.stage.lights().length);
    away = false;
    await elapse(45_000);
    check('...and its answer is taken when it is back', onMap(3) && p.said.none.length === 0);
    p = await open(['created', 'created'], { over: { status: 'complete' }, arrivals: async () => ({ ...with_(2), ready: false }) });
    await elapse(100_000);
    const tried = p.said.asked.length;
    await elapse(100_000);
    check('...but not for ever once the run is over', tried === 3 && p.said.asked.length === tried && p.said.none.length === 0, `${tried}, then ${p.said.asked.length}`);
    G.arrivals = () => { p.said.asked.push(clock); return Promise.resolve(with_(5)); };
    p.says(['created', 'created', 'generating']);
    await elapse(40_000);
    check('...and a run that is continued has it asked again', p.said.asked.length === tried + 1 && onMap(4), p.said.asked.length - tried);
    p = await open(['created', 'pending'], { over: { status: 'cancelled' }, arrivals: async () => ({ ...with_(2), ready: false }) });
    await elapse(100_000);
    const stopped = p.said.asked.length;
    G.arrivals = () => { p.said.asked.push(clock); return Promise.resolve(with_(3)); };
    p.says(['created', 'pending']);
    await elapse(40_000);
    check('...also with the same outline as before it was stopped', stopped === 3 && p.said.asked.length === stopped + 1 && onMap(3), `${stopped}, then ${p.said.asked.length}`);
    // Continued and stopped again between two questions: the new end has all its tries.
    p = await open(['created', 'pending'], { over: { status: 'cancelled' }, arrivals: async () => ({ ...with_(2), ready: false }) });
    for (let i = 0; i < 4000 && p.said.asked.length < 2; i++) await elapse(16);
    await elapse(100);
    p.says(['created', 'pending']);
    p.says(['created', 'pending'], { status: 'cancelled', updatedAt: 'later' });
    await elapse(200_000);
    check('...and an end that comes after another has as many tries as the first', p.said.asked.length === 5, p.said.asked.length);
    p = await open(['created', 'generating'], { arrivals: async () => ({ ...with_(3), atlas: { regions: land([99]) }, ready: false }) });
    await elapse(5000);
    const waited = p.said.none.length;
    await elapse(12_000);
    check('a globe that gets nothing of the course is given up after three answers, for now', waited === 0 && p.said.none.join() === 'false' && p.said.asked.length === 3, `${p.said.none.join()}, asked ${p.said.asked.length}`);
    p = await open(['created', 'generating'], { arrivals: async () => ({ ...with_(3), ready: false }) });
    await elapse(60_000);
    check('...but not one whose answers fail with places in them: those are lit', p.said.none.length === 0 && G.props.stage.lights().length === 3 && onMap(3), `${p.said.none.join()}, ${G.props.stage.lights().length}`);
    p = await open(['created', 'generating'], { arrivals: async () => ({ ready: true, atlas: { off: true }, nodes: [] }) });
    await elapse(5000);
    check('a computer that makes no map after all is said once, for good', p.said.none.join() === 'true', p.said.none.join());
    p = await open(['pending'], { arrivals: async () => with_(1), atlas: async () => ({ off: true }) });
    await elapse(5000);
    check('...also by the library\'s own map', p.said.none.join() === 'true' && p.said.asked.length === 0, p.said.none.join());
    p = await open(['pending'], { arrivals: async () => with_(1), atlas: async (n) => { if (n === 1) throw new Error('gone'); return { regions: land([99]) }; } });
    await elapse(6000);
    check('a library map that fails once is asked for again', p.said.none.length === 0 && p.said.drawn === 1 && p.said.atlas === 2);
    p = await open(['pending'], { arrivals: async () => with_(1), atlas: async () => { throw new Error('gone'); } });
    await elapse(6000);
    check('...and twice, there is no globe for now, which is not for good', p.said.none.join() === 'false' && p.said.atlas === 2, `${p.said.none.join()}, asked ${p.said.atlas}`);

    // A run that is over and quiet: nothing draws by itself any more.
    p = await open(['created', 'created'], { over: { status: 'complete' }, arrivals: async () => with_(3), atlas: async () => ({ regions: land([1, 2, 3, 99]) }) });
    G.cities = false;
    await elapse(30_000);
    const drawnBy = G.redrawn, stood = G.props.stage.lights()[0];
    await p.show({ envKey: 'b', height: 700, look: () => ({ ...LOOK, h: 700 }) });
    await elapse(64);
    check('a page that changed its height has its lights drawn again', G.redrawn > drawnBy, G.redrawn - drawnBy);
    const drawnThen = G.redrawn;
    Object.assign(G, { shift: 0.2, cities: true });
    await elapse(64);
    const now_ = G.props.stage.lights()[0];
    check('...and cities that come late take the lights with them', stood[0] === Math.sin(1) && now_[0] === Math.sin(1.2) && G.redrawn > drawnThen, JSON.stringify([stood, now_]));

    // The first picture.
    let give;
    p = await open(['pending'], { arrivals: async () => with_(1), atlas: () => new Promise(r => { give = r; }) });
    await React.act(async () => give({ regions: land([99]) }));
    check('the planet is not seen or taken before its entrance', host()?.style.opacity === '0' && host().style.pointerEvents === 'none' && p.said.drawn === 0, host()?.outerHTML.slice(0, 120));
    await elapse(48);
    check('...and comes in by itself where nothing stood', host().style.opacity === '' && p.said.drawn === 1 && fades.filter(f => f.el === host()).length === 1);
    const [names, over] = [...host().firstChild.children].filter(c => c.tagName === 'CANVAS');
    check('the countries\' names lie over the land on a canvas of their own, and the lights over them', G.props.stage.names() === names && !!over && names.previousElementSibling.hasAttribute('data-planet'));
    p = await open(['pending'], { arrivals: async () => with_(1), props: { replaces: true, resumed: true } });
    await elapse(64);
    check('over another picture it comes in by that one\'s going', p.said.drawn === 1 && fades.length === 0);
    p = await open(['created', 'generating'], { arrivals: () => after(480).then(() => with_(3)), props: { resumed: true } });
    await elapse(640);
    check('opened over a course that is on the map, it comes in facing it, with one question', p.said.atlas === 0 && p.said.asked.length === 1 && p.said.drawn === 1 && G.faced[0]?.instant === true && G.props.stage.drift === false, JSON.stringify([p.said, G.faced]));
    p = await open(['created', 'generating'], { arrivals: () => after(4000).then(() => with_(3)), props: { resumed: true } });
    await elapse(1100);
    const early = p.said.drawn;
    await elapse(700);
    check('...and does not wait long for it: the planet comes, and the same question is waited for', early === 0 && p.said.drawn === 1 && p.said.atlas === 1 && p.said.asked.length === 1, JSON.stringify(p.said));

    // New land.
    let planet = 2;
    p = await open(['created', 'generating', 'pending'], { arrivals: async () => with_(planet) });
    await elapse(1000);
    G.rest = false; planet = 4;
    p.says(['created', 'created', 'generating']);
    await elapse(8200);
    const waits = still() === null && !onMap(4);
    G.rest = true;
    const facedBefore = G.faced.length;
    for (let i = 0; i < 40 && !still(); i++) await elapse(16);
    check('new land waits for the planet to come to rest, also for its longest turn', waits && !!still());
    const veil = still(), hides = G.props.stage.veiled();
    p.says(['created', 'created', 'created']);
    await elapse(32);
    check('...comes in under a still of the old one, without its names', hides && veil.previousElementSibling?.hasAttribute('data-land') && G.props.stage.drift === false);
    while (!fades.some(f => f.el === veil)) await elapse(16);
    check('...which have their names as the still goes', G.props.stage.veiled() === false && still() === veil);
    await elapse(1200);
    check('...and the planet is not turned while it lies there', G.faced.length > facedBefore && !G.faced.slice(facedBefore).some(f => f.still) && still() === null, G.faced.length - facedBefore);
    check('...which takes its time', fades.find(f => f.el === veil).how.duration > 500);
    planet = 2;
    p = await open(['created', 'generating', 'pending'], { arrivals: async () => with_(planet), props: { look: () => ({ ...LOOK, still: true }) } });
    await elapse(1000); planet = 4; fades = [];
    p.says(['created', 'created', 'generating']);
    for (let i = 0; i < 400 && !fades.some(f => f.el === still()); i++) await elapse(16);
    check('...and hardly any where motion is reduced', !!still() && fades.find(f => f.el === still()).how.duration <= 250, fades.map(f => f.how.duration).join());
    await elapse(1200);
    // In the learner's hand.
    await React.act(async () => G.props.stage.onTake());
    planet = 6; fades = [];
    const turns = G.faced.length;
    p.says(['created', 'created', 'created', 'generating', 'pending']);
    await elapse(12_000);
    check('a planet the learner takes is not turned again, and does not drift, when more land comes', onMap(6) && G.faced.length === turns && G.props.stage.drift === false);
    // Another course under it: nothing of the old one is left.
    planet = 2;
    p = await open(['created', 'generating', 'pending'], { arrivals: async () => with_(planet) });
    await elapse(1000); planet = 4;
    p.says(['created', 'created', 'generating']);
    for (let i = 0; i < 400 && !still(); i++) await elapse(16);
    const had = !!still();
    await p.show({ projectId: 8 });
    check('a picture that is given up takes its still with it', had && still() === null && G.props.stage.veiled() === false);

    // The land is traced beside the page before the planet gets it, the first and any later one.
    {
        const known = globalThis.Worker, asked = [];
        let working = 0;
        globalThis.Worker = class {
            constructor() { working++; }
            postMessage(seeds) { asked.push({ ids: seeds.map(s => s.id).join(), answer: () => this.onmessage({ data: { land: {} } }) }); }
            terminate() { working--; }
        };
        const traced = (id, m) => ({ ...m, regions: m.regions.map(r => ({ ...r, id, u: [1, 0, 0], cap: 0.3 })) });
        planet = 2;
        const parts = () => { const m = with_(planet); return { ...m, atlas: traced(planet, m.atlas) }; };
        p = await open(['generating', 'pending'], { arrivals: async () => parts(), atlas: async () => traced(1, { regions: land([99]) }) });
        await elapse(1000);
        const bare = !doc.querySelector('[data-planet]') && p.said.drawn === 0 && asked.length === 1;
        asked[0]?.answer();
        await elapse(1000);
        check('the first land is traced beside the page, and the planet comes when it is there', bare && p.said.drawn === 1, JSON.stringify([asked.map(a => a.ids), p.said.drawn]));
        const waits2 = asked.length === 2 && !onMap(2);
        asked[1]?.answer();
        await elapse(3000);
        planet = 4;
        p.says(['created', 'created', 'generating']);
        for (let i = 0; i < 400 && asked.length < 3; i++) await elapse(16);
        await elapse(2000);
        const held = !onMap(4) && still() === null;
        asked[2]?.answer();
        await elapse(3000);
        check('...so is what comes later, and the planet turns as it was meanwhile', waits2 && held && onMap(4) && asked.map(a => a.ids).join('|') === '1|2|4', JSON.stringify([waits2, held, asked.map(a => a.ids)]));
        planet = 5;
        p.says(['created', 'created', 'created', 'generating']);
        for (let i = 0; i < 400 && asked.length < 4; i++) await elapse(16);
        await elapse(8000);
        check('...and a worker that never answers is not waited for long', asked.length === 4 && onMap(5), asked.length);
        check('...nor left at work', working === 0, working);
        asked.length = 0;
        p = await open(['created', 'generating'], { arrivals: async () => parts(), props: { resumed: true } });
        await elapse(1000);
        const ahead = asked.length === 1 && p.said.drawn === 0;
        asked[0]?.answer();
        await elapse(1000);
        check('...and so is the land of a course that is on the map already', ahead && p.said.drawn === 1 && p.said.atlas === 0, JSON.stringify([ahead, p.said]));
        await close();
        globalThis.Worker = known;
    }

    // Leaving.
    p = await open(['pending'], { arrivals: async () => with_(1), atlas: () => new Promise(() => { }) });
    await p.show({ leaving: true });
    check('closed before its entrance it goes at once', p.said.left === 1);
    p = await open(['pending'], { arrivals: async () => with_(1) });
    await elapse(160);
    await p.show({ leaving: true });
    const out = fades.at(-1);
    check('closed while it comes in, it goes from what is seen then', p.said.left === 0 && !Array.isArray(out.frames) && out.frames.opacity === 0);
    await elapse(600);
    check('...and says so when it is gone', p.said.left === 1);
    p = await open(['pending'], { arrivals: async () => with_(1) });
    await elapse(160);
    await p.show({ leaving: true });
    const { said } = p;
    await close();
    await elapse(600);
    check('...but closes no page opened since', said.left === 0);
}

await new Promise(r => stub.close(r));
try { db.close(); } catch { }
try { rmSync(scratch, { recursive: true, force: true }); } catch { }
console.log(`\ncreation globe gates: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
