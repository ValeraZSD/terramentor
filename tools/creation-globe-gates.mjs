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
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
        const say = (code, json) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
        if (!req.url.endsWith('/embeddings')) { named++; return say(200, { choices: [{ message: { content: '{"name":"A land"}' } }] }); }
        if (down) return say(503, { error: { message: 'stub: down' } });
        const input = [].concat(JSON.parse(body).input);
        embedded += input.length;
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
const { creationPaths, mapArrivals } = await import(B + 'atlasArrivals.js');
const { routes } = await import(B + 'routes/atlas.js');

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

    addNode(course, phase, 'Coins of a model that is away', 9);
    down = true;
    const without = await mapArrivals(course);
    check('a model that does not answer is said, with the map there is', without.ready === false && without.atlas.regions.length > 0);
    down = false;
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
    const src = readFileSync(join(root, 'src/components/creation/CreationGlobe.tsx'), 'utf8');
    check('the planet is not turned while a still of the old land lies on it: its coasts would be seen twice',
        /if \(!holding\.current\) faceNow\.current\(m\);/.test(src) && src.includes('holding.current = true') && src.indexOf('holding.current = true') < src.indexOf('globe.current?.atRest(REST_PX), by - performance.now()')
        && /const ends = \(\) => \{ veil\.remove\(\); free\(\); \};/.test(src));
    check('...nor before its longest turn is over', Number(/const REST_MS = (\d+)/.exec(src)?.[1]) >= 8000);
    check('a run continued on this screen gets its new places: the asking does not end with the run',
        /while \(!gone\) \{[\s\S]*?await pause\(missing\.length \? AGAIN_MS : 400\);\n\s*\}/.test(src.replace(/\r/g, '')) && !/m\?\.end[^\n]*\) return;/.test(src));
    check('a planet the learner takes does not start to turn again', /onTake: \(\) => \{ taken\.current = true; setDrift\(false\); \}/.test(src) && /if \(!taken\.current\) setDrift\(true\)/.test(src) && src.match(/setDrift\(true\)/g).length === 1);
    check('new land has no names while the still lies over it, and has them as the still goes',
        /veiled\.current = !!veil;\r?\n\s*nodes\.current = next\.nodes;\r?\n\s*setRegions/.test(src) && src.indexOf('veiled.current = false;') < src.indexOf('veil.animate(') && /veiled: \(\) => veiled\.current/.test(src));
    check('a picture that is closed takes its still with it, and closes no page opened since', /return \(\) => \{ gone = true; holding\.current = veiled\.current = false; old\?\.remove\(\); \};/.test(src) && /return \(\) => \{ gone = true; out\.cancel\(\); \};/.test(src));
    const inOrder = (...parts) => { let at = -1; return parts.every(p => (at = src.indexOf(p, at + 1)) >= 0); };
    check('the planet is not seen or taken before its entrance: its first frame is drawn before that starts',
        /style=\{entered \? undefined : \{ opacity: 0, pointerEvents: 'none' \}\}/.test(src) && src.indexOf('setEntered(true)') > src.indexOf('if (began.current === null) {') && src.indexOf('setEntered(true)') < src.indexOf('if (el) el.animate(still.current'));
    check('opened over a course that is on the map, it comes in facing it: the places are read first, and it does not turn',
        /const first = await Promise\.race\(\[\s*early\.then\(/.test(src) && /setRegions\(regionsRef\.current = first\.atlas\.regions/.test(src) && /const ask = early \?\? api\.mapArrivals\(course\);\s*early = null;/.test(src) && inOrder('began.current = performance.now();', 'readPlaces(false);', 'opening.current = places.current.size > 0', 'faceNow.current(m);', 'if (opening.current) { opening.current = false; return; }')
        && /instant: env\.still \|\| opening\.current/.test(src));
    check('...and it does not wait long for that, nor for an answer that failed', /\(\) => null\),\s*new Promise<null>\(done => \{ window\.setTimeout\(done, PATIENCE_MS, null\); \}\)/.test(src) && Number(/const PATIENCE_MS = (\d+)/.exec(src)?.[1]) <= 1500);
    check('only the newest land lets the planet go again', src.includes('const mine = ++shows;') && /const free = \(\) => \{ if \(gone \|\| mine !== shows\) return;/.test(src));
    check('closed before its entrance it goes at once, and during it from what is seen then', src.includes('if (!el || began.current === null) { live.current.onLeft(); return; }') && src.includes("el.animate(still.current ? { opacity: 0 } : { opacity: 0, transform: 'scale(1.06)' },"));
    // The still lies between the land and the names: a name is on the page once, whatever is laid under it.
    check('the countries\' names lie over the still, on a canvas of their own, and the lights over them',
        /canvas\.after\(veil\)/.test(src) && /names: \(\) => names\.current/.test(src) && src.indexOf('<canvas ref={names}') > src.indexOf('<GlobeMap') && src.indexOf('<canvas ref={names}') < src.indexOf('<canvas ref={over}'));

    const glide = { u: [1, 0, 0], from: [0, 1, 0], movedAt: 5, at: 0 };
    const mid = L.placeAt(glide, 5.35);
    check('a light on land that moved glides with it', L.placeAt(glide, 5)[1] > 0.999 && L.placeAt(glide, 9)[0] === 1 && Math.abs(Math.hypot(...mid) - 1) < 1e-6 && mid[0] > 0.3 && mid[1] > 0.3);
}

await new Promise(r => stub.close(r));
try { db.close(); } catch { }
try { rmSync(scratch, { recursive: true, force: true }); } catch { }
console.log(`\ncreation globe gates: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
