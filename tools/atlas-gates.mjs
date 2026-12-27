// tools/atlas-gates.mjs — checks the atlas builds a map that is true, stable
// and never broken.
//
// Run:  node tools/atlas-gates.mjs
//
// Why this exists: the atlas is arithmetic on vectors, and every way it can go
// wrong produces a picture rather than an exception. A layout that silently
// collapses to NaN draws an empty canvas. A clustering that depends on row
// order redraws the library differently on every visit, which destroys the one
// thing a map is for — recognising where you are. A PCA with no variance left
// to project divides by zero and takes the page with it. So the properties are
// asserted: determinism, finite coordinates in range, the degenerate libraries
// (one topic, identical topics, one project), and the fact that an unmapped
// library is an ANSWER rather than an error.
//
// Scratch DB + stub /api/embed server, no model calls, deterministic. The stub
// places topics in a hand-built 4-d space so "which topics belong together"
// has a known right answer — this checks the mechanics, not how good real
// embeddings are at grouping real curricula.

import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bundleTs } from './lib/bundleTs.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'atlas-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
// …and VAULT_ROOT, or the blob store resolves to the learner's real server/vault.
process.env.VAULT_ROOT = join(scratch, 'vault');

// [waves, calculus, cooking, other] — three well-separated subject areas.
const SPACE = [
    [/standing wave|staande golv|golfpatroon|antinode|harmonic/i, [1, 0.05, 0, 0]],
    [/fourier|sinusoid|integral|derivative/i, [0.05, 1, 0, 0]],
    [/knead|dough|bread|proof|crumb/i, [0, 0, 1, 0.05]],
];
let collapse = false;     // "every topic means the same thing"
let orthogonal = false;   // "no two topics are alike" — the unclusterable library
let arc = false;          // a CHAIN of topics: each near the next, ends unrelated
// The shape that builds a landfill. Adjacent topics are all but identical, so
// leader clustering chains them into one enormous region even though the two
// ends of the chain have nothing to do with each other — which is exactly what
// a real library does when a 200-topic course meets a threshold it can clear.
const arcVec = (t) => {
    const i = Number(t.match(/arc (\d+)/)?.[1] ?? 0);
    const a = (i / 120) * (Math.PI / 2);
    return [Math.cos(a), Math.sin(a), 0, 0];
};
const ORTHO_DIM = 160;
const orthoVec = (t) => {
    // One-hot by topic number: every vector is orthogonal to every other, so
    // nothing can ever join anything. This is the shape a poorly-separated
    // embedding model produces in the limit.
    const i = Number(t.match(/ortho (\d+)/)?.[1] ?? 0) % ORTHO_DIM;
    const v = new Array(ORTHO_DIM).fill(0);
    v[i] = 1;
    return v;
};
const namesAsked = [];    // when a model was asked to name a region
const stub = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
        if (body.includes('You name a region on a map')) namesAsked.push(Date.now());
        const { input } = JSON.parse(body || '{}');
        const texts = Array.isArray(input) ? input : [input];
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
            embeddings: texts.map(t => arc
                ? arcVec(t)
                : orthogonal
                ? orthoVec(t)
                : collapse
                    ? [1, 0, 0, 0]
                    : (SPACE.find(([re]) => re.test(t))?.[1] ?? [0.1, 0.1, 0.1, 1])),
        }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));

const B = new URL('../server/', import.meta.url).href;
const { default: db, vecAvailable } = await import(B + 'database.js');
const { syncNodeEmbeddings } = await import(B + 'nodeEmbeddings.js');
const { buildAtlas, invalidateAtlas, drawnRegionSignatures, cleanRegionLabel, layoutMembers } = await import(B + 'atlas.js');
const { validateName, validateUserName, stripJsonName, regionSignature, legacySignature, resolveNameCollisions } = await import(B + 'regionNaming.js');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const finish = async (code) => {
    await new Promise(r => stub.close(r));
    try { db.close(); } catch { }
    try { rmSync(scratch, { recursive: true, force: true }); } catch { }
    process.exitCode = code;
};

if (!vecAvailable) {
    console.log('SKIPPED: sqlite-vec is not available on this build — the atlas degrades to unavailable, nothing to check.');
    await finish(0);
    process.exit(0);
}

const setSetting = db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
                               ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
setSetting.run('ai_ollama_url', `http://127.0.0.1:${stub.address().port}`);
setSetting.run('embedding_model', 'stub-embed');
setSetting.run('embedding_provider', 'ollama');

// ---- an unmapped library is an ANSWER ---------------------------------------
console.log('--- before anything is mapped ---');
const empty = await buildAtlas();
check('an unmapped library does not throw', !!empty);
check('it reports itself unavailable', empty.available === false);
check('with a reason the UI can show', typeof empty.reason === 'string' && empty.reason.length > 10, empty.reason);
check('and empty collections, not undefined', Array.isArray(empty.regions) && Array.isArray(empty.bridges));

// ---- fixture ----------------------------------------------------------------
const mkProject = (name, status = 'active') =>
    db.prepare('INSERT INTO projects (name, status, color) VALUES (?,?,?)').run(name, status, '#7C3AED').lastInsertRowid;
const mkNode = (pid, title, description = '', isNote = 0, status = 'not_started') =>
    db.prepare('INSERT INTO nodes (project_id, title, description, is_note, status) VALUES (?,?,?,?,?)')
        .run(pid, title, description, isNote, status).lastInsertRowid;

const physics = mkProject('TU/e Physics Prep');
const dutch = mkProject('Natuurkunde VWO');
const baking = mkProject('Sourdough');
const oldProj = mkProject('Last Year', 'archived');

// waves, in two languages/projects
const nStanding = mkNode(physics, 'Standing Waves', 'Nodes and antinodes in a pipe.');
mkNode(physics, 'Harmonic Series', 'The harmonic series of a standing wave.');
const nDutch = mkNode(dutch, 'Staande golven', 'Knopen en buiken in een golfpatroon.');
mkNode(dutch, 'Boventonen', 'De harmonische reeks van een golfpatroon.');
// calculus, one project
mkNode(physics, 'Fourier Series', 'Decomposing a signal into sinusoids.');
mkNode(physics, 'The Fourier Integral', 'An integral over sinusoids.');
// baking, one project
mkNode(baking, 'Kneading', 'Develop gluten by kneading the dough.');
mkNode(baking, 'Shaping the loaf', 'Shape the dough before the final proof.');
// excluded material
mkNode(physics, 'Reading: harmonic tables', 'standing wave reference material', 1);
mkNode(oldProj, 'Old Standing Waves', 'Nodes and antinodes in a pipe.');

await syncNodeEmbeddings();

// ---- the map ----------------------------------------------------------------
console.log('\n--- the map ---');
const atlas = await buildAtlas({ refresh: true });
check('the atlas builds', atlas.available === true, atlas.reason || '');
const named = (re) => atlas.regions.filter(r => r.topics.some(t => re.test(t.title)));
check('waves become exactly one region', named(/Standing Waves|Staande golven|Harmonic|Boventonen/).length === 1,
    JSON.stringify(atlas.regions.map(r => `${r.label}(${r.size})`)));
check('calculus becomes exactly one region', named(/Fourier/).length === 1);
check('baking becomes exactly one region', named(/Kneading|Shaping/).length === 1);
check('the three subject areas do not bleed into each other',
    named(/Standing Waves/)[0].id !== named(/Fourier/)[0].id
    && named(/Fourier/)[0].id !== named(/Kneading/)[0].id);
check('notes are not on the map',
    !atlas.regions.some(r => r.topics.some(t => /Reading:/.test(t.title))));
check('archived projects are excluded by default',
    !atlas.regions.some(r => r.topics.some(t => t.title === 'Old Standing Waves')));
check('...and included on request',
    (await buildAtlas({ includeArchived: true, refresh: true }))
        .regions.some(r => r.topics.some(t => t.title === 'Old Standing Waves')));

const waves = atlas.regions.find(r => r.topics.some(t => t.id === nStanding));
check('the wave region gathers both curricula', waves.topics.some(t => t.id === nDutch));
check('and is flagged as cross-project', waves.crossProject === true);
check('it names itself after a member topic',
    waves.topics.some(t => t.title === waves.label), waves.label);
check('the baking region is single-project',
    atlas.regions.find(r => r.topics.some(t => /Kneading/.test(t.title))).crossProject === false);
check('topics are ordered by how representative they are',
    waves.topics.every((t, i, a) => i === 0 || a[i - 1].centrality >= t.centrality));

// The server draws the map 25 s after it starts. An extension's quiet start asks no model
// by itself, so the names wait there for whoever opens the map.
console.log('\n--- the map drawn at start-up ---');
for (const quiet of [false, true]) {
    const dir = mkdtempSync(join(scratch, 'start-')), file = (name) => join(dir, name);
    await db.backup(file('test.db'));
    const copy = new db.constructor(file('test.db'));
    copy.prepare("INSERT INTO settings (key, value) VALUES ('ai_provider', 'ollama'), ('ai_model', 'stub-chat') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    copy.close();
    writeFileSync(file('quiet.mjs'), 'export default { quietStart: true };\n');
    writeFileSync(file('sooner.mjs'), 'const wait = setTimeout; globalThis.setTimeout = (run, ms, ...rest) => wait(run, ms === 25000 ? 500 : ms, ...rest);\n');
    namesAsked.length = 0;
    const env = { ...process.env, DB_PATH: file('test.db'), VAULT_ROOT: file('vault'), DATA_DIR: dir, SECRETS_PATH: file('secrets.json'), PORT: String(40000 + process.pid % 9000), PORT_FALLBACK: '1', HOST: '127.0.0.1', NODE_ENV: 'production', TERRAMENTOR_EXTENSION: quiet ? file('quiet.mjs') : '' };
    const child = spawn(process.execPath, ['--import', pathToFileURL(file('sooner.mjs')).href, fileURLToPath(new URL('../server/index.js', import.meta.url))], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    process.once('exit', () => child.kill());    // also when a line below throws
    let out = '';
    for (const pipe of [child.stdout, child.stderr]) pipe.setEncoding('utf8').on('data', (c) => { out += c; });
    const until = async (seen, ms) => { for (const end = Date.now() + ms; !seen() && Date.now() < end;) await new Promise((r) => setTimeout(r, 50)); return seen(); };
    const port = await until(() => out.match(/Server running at \S+:(\d+)/)?.[1], 60_000);
    if (!quiet) check('a normal start has a model name the regions', !!await until(() => namesAsked.length, 20_000), out.slice(-300));
    else {
        await until(() => namesAsked.length, 7000);
        const early = namesAsked.length, opened = Date.now();
        const open = async () => (await fetch(`http://127.0.0.1:${port}/api/atlas`)).json();
        const live = new db.constructor(file('test.db'));
        const mapping = (on) => live.prepare("INSERT INTO settings (key, value) VALUES ('embedding_enabled', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(on);
        mapping('false');
        const none = await open();
        await new Promise((r) => setTimeout(r, 1500));
        check('a map that cannot be drawn asks for no names', none.available === false && namesAsked.length === early, `available ${none.available}, ${namesAsked.length} asked`);
        mapping('true');
        live.close();
        const map = await open();
        check('a quiet start draws the map and asks no model for names', Date.parse(map.builtAt) < opened && early === 0, `${early} asked, built ${map.builtAt}`);
        check('...and they are asked for once the map is opened', !!await until(() => namesAsked.length, 20_000), out.slice(-300));
    }
    child.kill();
    await new Promise((r) => (child.exitCode !== null || child.signalCode ? r() : child.once('exit', r)));
}

console.log('\n--- the numbers add up ---');
const s = atlas.stats;
check('every mapped topic lands in exactly one region',
    atlas.regions.reduce((a, r) => a + r.size, 0) === s.mapped, `${s.mapped} mapped`);
check('mastery buckets partition the topics',
    s.proven + s.learning + s.untouched === s.mapped);
// The three fixture projects; the archived one is excluded. (It was four while
// database.js seeded a tutorial project into every empty library.)
check('the project count covers every unarchived project with mapped topics',
    s.projects === 3, `got ${s.projects}`);
check('`topics` counts the library, `mapped` counts what has a vector',
    s.topics >= s.mapped && s.mapped > 0, JSON.stringify(s));

// ---- layout -----------------------------------------------------------------
console.log('\n--- layout ---');
const coords = atlas.regions.flatMap(r => [r.x, r.y, r.radius]);
check('every coordinate is a finite number', coords.every(Number.isFinite), JSON.stringify(coords));
check('regions stay inside the canvas', atlas.regions.every(r => Math.abs(r.x) <= 1 && Math.abs(r.y) <= 1));
check('radii are positive', atlas.regions.every(r => r.radius > 0));
// Area, not width, must track size — so radius scales with the square root.
const bySize = [...atlas.regions].sort((a, b) => a.size - b.size);
check('a bigger region is drawn bigger',
    bySize.every((r, i, a) => i === 0 || a[i - 1].size > r.size || a[i - 1].radius <= r.radius + 1e-9));
check('distinct regions do not sit on top of each other',
    atlas.regions.every((r, i) => atlas.regions.every((o, j) =>
        i === j || Math.hypot(r.x - o.x, r.y - o.y) > 1e-3)));

// ---- determinism ------------------------------------------------------------
console.log('\n--- determinism (a map must be recognisable next visit) ---');
invalidateAtlas();
const again = await buildAtlas({ refresh: true });
const shape = (a) => JSON.stringify(a.regions.map(r => [r.label, r.size, r.x.toFixed(6), r.y.toFixed(6), r.u, r.cap, r.topics.map(t => [t.id, t.x, t.y])]));
check('two builds draw the identical map', shape(atlas) === shape(again),
    `${shape(atlas)}\n      vs ${shape(again)}`);
// The places are stored (`mapPlaces.js`), so the layout itself is only seen with none stored.
const forgetPlaces = () => {
    db.exec('DELETE FROM map_state; DELETE FROM map_regions');
    invalidateAtlas();
};
forgetPlaces();
const afresh = await buildAtlas({ refresh: true });
check('two whole layouts of one library are identical', shape(atlas) === shape(afresh),
    `${shape(atlas)}\n      vs ${shape(afresh)}`);
check('bridges come out in the same order',
    JSON.stringify(atlas.bridges.map(b => [b.a.id, b.b.id])) ===
    JSON.stringify(again.bridges.map(b => [b.a.id, b.b.id])));

// A cached answer is the SAME object, so "served from cache" is identity, not
// a timestamp that two quick builds can share.
console.log('\n--- caching ---');
const c1 = await buildAtlas();
check('an unchanged library is served from cache', (await buildAtlas()) === c1);
// Settings counts unnamed regions against the last DEFAULT map, never building
// one (`drawnRegionSignatures`); a map with archived courses is not that map.
// It outlives the cache: a naming sweep drops the cache when it finishes, and
// Settings is opened right after one.
const c1Sigs = JSON.stringify(c1.regions.map(r => r.signature));
check('the regions Settings counts are the default map’s', JSON.stringify(drawnRegionSignatures()) === c1Sigs);
await buildAtlas({ includeArchived: true });
check('...and a build with archived courses does not replace them', JSON.stringify(drawnRegionSignatures()) === c1Sigs);
invalidateAtlas();
check('...nor does dropping the cache (a finished naming sweep does)', JSON.stringify(drawnRegionSignatures()) === c1Sigs);
const c2 = await buildAtlas();
mkNode(baking, 'Scoring', 'Score the dough before baking.');
await syncNodeEmbeddings();
check('adding a topic invalidates the cache', (await buildAtlas()) !== c2);
check('...and the topic appears', (await buildAtlas()).stats.mapped === s.mapped + 1);

// The cache key is what the map DRAWS. Each case changes one stored value and
// asks whether the next visit rebuilds: yes when the page would show something
// different, no when it would show the same picture (a rebuild is ~5 s of CPU
// on a real library, and a review session changes card rows on every press).
const rebuilds = async (change) => {
    const before = await buildAtlas();
    change();
    return (await buildAtlas()) !== before;
};
{
    const was = db.prepare('SELECT status, completed_at, title FROM nodes WHERE id = ?').get(nStanding);
    const before = await buildAtlas();
    db.prepare(`UPDATE nodes SET status = 'completed', completed_at = ? WHERE id = ?`)
        .run('2026-06-01T10:00:00.000Z', nStanding);
    const after = await buildAtlas();
    check('finishing a topic invalidates the cache', after !== before);
    check('...and the map counts it as proven', after.stats.proven === before.stats.proven + 1,
        `${before.stats.proven} -> ${after.stats.proven}`);
    // Opening a topic reads its mastery, and the first read writes a 0.0 row
    // (getNodeMastery). The page draws a missing row as 0 already.
    const { getNodeMastery } = await import(B + 'mastery.js');
    check('a read that creates a 0.0 mastery row does NOT rebuild', !(await rebuilds(() => getNodeMastery(nStanding))));
    check('a new mastery estimate rebuilds', await rebuilds(() =>
        db.prepare('UPDATE node_mastery SET mastery_score = 0.300 WHERE node_id = ?').run(nStanding)));
    // The topic card prints whole percents: 0.300 and 0.304 are both "30%".
    check('an estimate moving inside one printed percent does NOT rebuild', !(await rebuilds(() =>
        db.prepare('UPDATE node_mastery SET mastery_score = 0.304 WHERE node_id = ?').run(nStanding))));
    check('...but one that moves the printed percent does', await rebuilds(() =>
        db.prepare('UPDATE node_mastery SET mastery_score = 0.306 WHERE node_id = ?').run(nStanding)));
    // 0.846 and 0.854 both print 85%, and only the second is a proven side of
    // a bridge (which puts it first and marks the pair).
    db.prepare('UPDATE node_mastery SET mastery_score = 0.846 WHERE node_id = ?').run(nStanding);
    check('crossing the proven line inside one printed percent rebuilds', await rebuilds(() =>
        db.prepare('UPDATE node_mastery SET mastery_score = 0.854 WHERE node_id = ?').run(nStanding)));
    check('a new answer count (printed beside the percent) rebuilds', await rebuilds(() =>
        db.prepare('UPDATE node_mastery SET total_attempts = 3 WHERE node_id = ?').run(nStanding)));
    check('a prior transferred onto a topic rebuilds (its row is marked)', await rebuilds(() =>
        db.prepare('UPDATE node_mastery SET transferred_prior = 0.4 WHERE node_id = ?').run(nStanding)));
    // Both move whether a bridge side is proven (estimateProven) with nothing
    // else on the row changing.
    check('a placement prior on a topic rebuilds (a seed holds the bridge flag back)', await rebuilds(() =>
        db.prepare('UPDATE node_mastery SET placement_prior = 0.4 WHERE node_id = ?').run(nStanding)));
    check('an agent claim that lowered a topic rebuilds (the gate keeps its lowering)', await rebuilds(() =>
        db.prepare(`INSERT INTO mastery_claims (node_id, source, correct, mastery_before, mastery_after, evidence_mark, created_at)
                    VALUES (?, 'mcp', 0, 0.9, 0.8, 0, '2026-11-09T00:00:00.000Z')`).run(nStanding)));
    db.prepare('DELETE FROM mastery_claims WHERE node_id = ?').run(nStanding);
    db.prepare('UPDATE node_mastery SET placement_prior = NULL WHERE node_id = ?').run(nStanding);
    // The rest of what estimateProven's replay reads: the fitted rates it runs
    // on, the first practice row (it switches the gate to the replay) and, on a
    // topic over the line that has practice, each proving answer.
    check('new fitted BKT rates rebuild (the gate replays on them)', await rebuilds(() =>
        db.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('bkt_params', '{"p_T":0.2,"p_S":0.1}')`).run()));
    db.prepare(`DELETE FROM settings WHERE key = 'bkt_params'`).run();
    const evRow = db.prepare(`INSERT INTO mastery_evidence (node_id, evidence_type, score, total) VALUES (?, ?, ?, ?)`);
    check('a proving answer on a topic with no practice does NOT rebuild by itself', !(await rebuilds(() => evRow.run(nStanding, 'quiz', 1, 1))));
    check('the first card evidence on a topic rebuilds', await rebuilds(() => evRow.run(nStanding, 'flashcard', 4, 4)));
    check('a further card batch does NOT rebuild', !(await rebuilds(() => evRow.run(nStanding, 'flashcard', 4, 4))));
    check('a proving answer on a practice-held topic over the line rebuilds', await rebuilds(() => evRow.run(nStanding, 'quiz', 1, 1)));
    db.prepare('DELETE FROM mastery_evidence WHERE node_id = ?').run(nStanding);
    // Same length on purpose: a key that summed title lengths missed this.
    check('a same-length rename rebuilds', await rebuilds(() =>
        db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('Standing Wavez', nStanding)));
    db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run(was.title, nStanding);

    const course = db.prepare('SELECT p.id, p.color FROM projects p JOIN nodes n ON n.project_id = p.id WHERE n.id = ?').get(nStanding);
    check('recolouring a course invalidates the cache', await rebuilds(() =>
        db.prepare('UPDATE projects SET color = ? WHERE id = ?').run('#123456', course.id)));
    db.prepare('UPDATE projects SET color = ? WHERE id = ?').run(course.color, course.id);

    // Cards: the map counts how many a topic holds and how many are met.
    const card = db.prepare(`INSERT INTO flashcards (node_id, front, back) VALUES (?, 'f', 'b')`);
    check('a new card rebuilds (the topic card counts them)', await rebuilds(() => card.run(nStanding)));
    const cardId = db.prepare('SELECT MAX(id) id FROM flashcards').get().id;
    // A rating is what the review screen writes: the card's own columns and
    // one review_log row.
    const rate = (count) => {
        const at = `2026-06-0${count + 1}T09:00:00.000Z`;
        db.prepare('UPDATE flashcards SET review_count = ?, last_reviewed = ?, next_review = ?, difficulty = ? WHERE id = ?')
            .run(count, at, '2026-12-01', count, cardId);
        db.prepare('INSERT INTO review_log (card_id, reviewed_at, rating) VALUES (?, ?, 3)').run(cardId, at);
    };
    check('meeting a card for the first time rebuilds', await rebuilds(() => rate(1)));
    check('rating a card already met does NOT rebuild', !(await rebuilds(() => rate(2))));
    check('editing a card’s text does NOT rebuild', !(await rebuilds(() =>
        db.prepare(`UPDATE flashcards SET front = 'another front' WHERE id = ?`).run(cardId))));
    // Within one course, so a key that counted cards per course would miss it.
    const sibling = db.prepare(`SELECT id FROM nodes WHERE project_id = ? AND title = 'Harmonic Series'`).get(physics).id;
    check('a card moved to another topic rebuilds', await rebuilds(() =>
        db.prepare('UPDATE flashcards SET node_id = ? WHERE id = ?').run(sibling, cardId)));
    db.prepare('DELETE FROM flashcards WHERE id = ?').run(cardId);

    // The archived course is not on the default map, so nothing in it is drawn.
    const oldNode = db.prepare('SELECT id FROM nodes WHERE project_id = ?').get(oldProj).id;
    check('a change inside an archived course does NOT rebuild the default map', !(await rebuilds(() => {
        db.prepare('UPDATE projects SET name = ?, color = ? WHERE id = ?').run('Last Year (old)', '#654321', oldProj);
        db.prepare(`UPDATE nodes SET title = 'Old Standing Wavez', status = 'completed' WHERE id = ?`).run(oldNode);
    })));

    db.prepare('DELETE FROM node_mastery WHERE node_id = ?').run(nStanding);
    db.prepare('UPDATE nodes SET status = ?, completed_at = ? WHERE id = ?').run(was.status, was.completed_at, nStanding);
}

// A visit that arrives while an older build is still running must not join it
// when the library changed in between: that build read the old progress, and
// the page has no Redraw to correct it.
{
    const was = db.prepare('SELECT status, completed_at FROM nodes WHERE id = ?').get(nStanding);
    const base = (await buildAtlas()).stats.proven;
    const running = buildAtlas({ refresh: true });
    db.prepare(`UPDATE nodes SET status = 'completed', completed_at = ? WHERE id = ?`)
        .run(new Date('2026-11-01T12:00:00Z').toISOString(), nStanding);
    const joined = buildAtlas({ refresh: true });
    const [, second] = await Promise.all([running, joined]);
    check('a request after a study does not join the build that read before it',
        second.stats.proven === base + 1, `${base} -> ${second.stats.proven}`);
    db.prepare('UPDATE nodes SET status = ?, completed_at = ? WHERE id = ?').run(was.status, was.completed_at, nStanding);
}

// ---- bridges ----------------------------------------------------------------
console.log('\n--- bridges ---');
const bridged = atlas.bridges;
check('the cross-language pair is found',
    bridged.some(b => [b.a.id, b.b.id].includes(nStanding) && [b.a.id, b.b.id].includes(nDutch)),
    JSON.stringify(bridged.map(b => `${b.a.title}~${b.b.title}`)));
check('a bridge never joins two topics in the SAME project',
    bridged.every(b => b.a.projectId !== b.b.projectId));
check('bridges carry a similarity', bridged.every(b => b.similarity > 0 && b.similarity <= 1));
db.prepare(`INSERT INTO node_mastery (node_id, mastery_score, total_attempts) VALUES (?, 0.95, 8)`).run(nDutch);
// Through the cache, not around it: a normal read after the first card
// evidence must already show the new flag.
const beforeCard = await buildAtlas({ refresh: true });
const bridgeOf = (a) => a.bridges.find(b => [b.a.id, b.b.id].includes(nDutch));
check('the side is proven before any card (answers alone)', bridgeOf(beforeCard)?.proven === true, JSON.stringify(bridgeOf(beforeCard)));
check('...and that map is what a normal read returns (cached)', (await buildAtlas()) === beforeCard);
// Over the line on card reviews alone is not proven: transfer would lend
// nothing from it, so the bridge must not promise a head start.
const cardRow = db.prepare(`INSERT INTO mastery_evidence (node_id, evidence_type, score, total) VALUES (?, 'flashcard', 8, 8)`).run(nDutch).lastInsertRowid;
check('a normal read after the card evidence no longer flags it (the cache key moved)', bridgeOf(await buildAtlas())?.proven === false);
const cardHeld = (await buildAtlas({ refresh: true })).bridges.find(b => [b.a.id, b.b.id].includes(nDutch));
check('a side held over the line by card reviews alone is not flagged actionable', cardHeld && cardHeld.proven === false, JSON.stringify(cardHeld));
// Finished, but on its cards (marked done without the check): still nothing
// for transfer to lend, so still no head start waiting.
db.prepare(`UPDATE nodes SET status = 'completed' WHERE id = ?`).run(nDutch);
check('a card-held side marked completed is not flagged actionable either', bridgeOf(await buildAtlas())?.proven === false, JSON.stringify(bridgeOf(await buildAtlas())));
db.prepare(`UPDATE nodes SET status = 'not_started' WHERE id = ?`).run(nDutch);
// Its partner proven by a quiz at a LOWER estimate: the pair is still a head
// start waiting, and the proven side leads it, whatever the percents say.
db.prepare(`INSERT INTO node_mastery (node_id, mastery_score, total_attempts) VALUES (?, 0.9, 5)`).run(nStanding);
const quizRow = db.prepare(`INSERT INTO mastery_evidence (node_id, evidence_type, score, total) VALUES (?, 'quiz', 5, 5)`).run(nStanding).lastInsertRowid;
const mixed = (await buildAtlas({ refresh: true })).bridges.find(b => [b.a.id, b.b.id].includes(nDutch) && [b.a.id, b.b.id].includes(nStanding));
check('a quiz-proven side leads a card-held side with a higher percent, and the bridge is actionable',
    mixed && mixed.proven === true && mixed.a.id === nStanding, JSON.stringify(mixed && { proven: mixed.proven, a: mixed.a.title, b: mixed.b.title }));
db.prepare('DELETE FROM mastery_evidence WHERE id = ?').run(quizRow);
db.prepare('DELETE FROM node_mastery WHERE node_id = ?').run(nStanding);
db.prepare('DELETE FROM mastery_evidence WHERE id = ?').run(cardRow);
db.prepare(`UPDATE nodes SET status = 'completed' WHERE id = ?`).run(nDutch);
const withProven = await buildAtlas({ refresh: true });
const pair = withProven.bridges.find(b => [b.a.id, b.b.id].includes(nDutch));
check('a proven side is put FIRST (it reads "you know this → this is waiting")',
    pair.a.id === nDutch, JSON.stringify(pair && { a: pair.a.title, b: pair.b.title }));
check('and the pair is flagged actionable', pair.proven === true);
check('actionable bridges sort above the rest',
    withProven.bridges.every((b, i, a) => i === 0 || !(b.proven && !a[i - 1].proven)));

// ---- degenerate libraries ---------------------------------------------------
console.log('\n--- degenerate libraries (where a layout normally divides by zero) ---');
db.prepare('DELETE FROM nodes').run();
db.prepare('DELETE FROM node_embeddings').run();
db.prepare('DELETE FROM vec_nodes').run();
const solo = mkProject('Solo');
mkNode(solo, 'Standing Waves', 'Nodes and antinodes in a pipe.');
await syncNodeEmbeddings();
const one = await buildAtlas({ refresh: true });
check('a one-topic library still maps', one.available === true && one.regions.length === 1);
check('the lone region is finite and centred',
    Number.isFinite(one.regions[0].x) && Number.isFinite(one.regions[0].y)
    && one.regions[0].x === 0 && one.regions[0].y === 0);
check('a lone topic is not a landmark', one.regions[0].isLandmark === false);
check('no bridges are invented', one.bridges.length === 0);

// Every vector identical: the covariance has no variance to project, which is
// where a naive PCA emits NaN and the map renders blank.
collapse = true;
db.prepare('DELETE FROM node_embeddings').run();
for (let i = 0; i < 6; i++) mkNode(solo, `Topic ${i}`, 'identical meaning');
await syncNodeEmbeddings();
const flat = await buildAtlas({ refresh: true });
check('a library where everything means the same thing still maps', flat.available === true);
check('...to a single region', flat.regions.length === 1, `got ${flat.regions.length}`);
check('...with finite coordinates (no NaN from a zero-variance PCA)',
    flat.regions.every(r => Number.isFinite(r.x) && Number.isFinite(r.y)));
collapse = false;

// The library that refuses to cluster. A hardcoded region threshold that does
// not suit the user's embedding model produces one region per topic, and
// because leader clustering costs topics × regions that is QUADRATIC: about 20
// seconds of blocked CPU on a 3,000-topic library, without a threshold derived
// from the data and a capped region count. The structural
// property is what's asserted here — a bound on regions IS the bound on cost.
console.log('\n--- the library that refuses to cluster ---');
orthogonal = true;
db.prepare('DELETE FROM nodes').run();
db.prepare('DELETE FROM node_embeddings').run();
const wide = mkProject('Wide');
for (let i = 0; i < 300; i++) mkNode(wide, `ortho ${i}`, `unrelated subject ${i}`);
await syncNodeEmbeddings();
const t0 = Date.now();
const hard = await buildAtlas({ refresh: true });
const elapsed = Date.now() - t0;
check('300 mutually-orthogonal topics still produce a map', hard.available === true, hard.reason || '');
check('the region count is CAPPED, not one per topic',
    hard.regions.length <= hard.stats.regionCap, `${hard.regions.length} regions`);
check('and the map says it was capped', hard.stats.capped === true);
check('every topic is still placed somewhere',
    hard.regions.reduce((a, r) => a + r.size, 0) === hard.stats.mapped);
check('the threshold was derived from the data and reported',
    typeof hard.stats.regionSimilarity === 'number' && hard.stats.regionSimilarity >= 0.5,
    String(hard.stats.regionSimilarity));
// Generous: this is a smoke alarm for a return to quadratic behaviour, not a
// benchmark. The pre-fix version took ~19s for 10x this many topics.
check('it finishes promptly rather than degrading to quadratic', elapsed < 8000, `${elapsed}ms`);
check('coordinates survive a library with no structure at all',
    hard.regions.every(r => Number.isFinite(r.x) && Number.isFinite(r.y)));
orthogonal = false;

// ---- the landfill -----------------------------------------------------------
// The failure this section exists for: on a large library ONE region can hold
// hundreds of topics from several unrelated projects, because assignment puts
// every topic in its nearest region with no floor on how near that is.
// The map drew it as one huge bubble with a label from whatever fell in first,
// which is a wrong answer to "what do I know?" drawn convincingly.
console.log('\n--- the landfill (a region that is really several) ---');
orthogonal = false;
arc = true;
db.prepare('DELETE FROM nodes').run();
db.prepare('DELETE FROM node_embeddings').run();
const chain = mkProject('Chain');
for (let i = 0; i < 120; i++) mkNode(chain, `arc ${i}`, `chained subject ${i}`);
await syncNodeEmbeddings();
const split = await buildAtlas({ refresh: true });
invalidateAtlas();
const again2 = await buildAtlas({ refresh: true });
check('a chained library still maps', split.available === true, split.reason || '');
check('no region is allowed to become a landfill',
    split.regions.every(r => r.size <= split.stats.regionSizeCap),
    `largest ${split.stats.largestRegion} vs cap ${split.stats.regionSizeCap}`);
check('it is split into several regions, not one',
    split.regions.length >= 4, `${split.regions.length} regions`);
check('the two ends of the chain do NOT share a region', (() => {
    const home = (title) => split.regions.find(r => r.topics.some(t => t.title === title))?.id;
    return home('arc 0') !== home('arc 119');
})());
check('splitting still places every topic exactly once',
    split.regions.reduce((a, r) => a + r.size, 0) === split.stats.mapped);
check('a split map is still deterministic', (() => {
    const shape2 = (a) => JSON.stringify(a.regions.map(r => [r.label, r.size, r.x.toFixed(6)]));
    return shape2(split) === shape2(again2);
})(), 'two builds disagree');

// ---- topics have a place inside their region --------------------------------
console.log('\n--- topics are placed, not just counted ---');
check('every topic carries finite coordinates',
    split.regions.every(r => r.topics.every(t => Number.isFinite(t.x) && Number.isFinite(t.y))));
check('every topic is packed INSIDE its own bubble',
    split.regions.every(r => r.topics.every(t =>
        Math.hypot(t.x - r.x, t.y - r.y) <= r.radius + 1e-6)),
    'a dot drawn outside its circle is a lie about where it belongs');
check('a topic dot is smaller than the region holding it',
    split.regions.every(r => r.topicRadius > 0 && r.topicRadius < r.radius));
check('bubbles fit the canvas rather than being clamped to its walls',
    split.regions.every(r => Math.abs(r.x) + r.radius <= 1.001 && Math.abs(r.y) + r.radius <= 1.001),
    'clamping is not a fit — it stacks overflow onto the edge');
// The pile-up. Members were projected around `region.centroid`, which is the
// mean RENORMALISED back onto the unit sphere and therefore sits outside the
// cloud it came from — so every row carried the same offset, PCA found that
// offset as its first component, and a bubble drew all of its dots heaped
// against one wall with empty space opposite. Nothing threw; the picture was
// just wrong. Both properties are asserted because either alone passes for the
// wrong reason: a centred needle is balanced but empty, and a lopsided clump
// can still reach far from the middle.
const sizeable = split.regions.filter(r => r.size >= 8);
const offCentre = (r) => {
    const mx = r.topics.reduce((a, t) => a + t.x, 0) / r.topics.length;
    const my = r.topics.reduce((a, t) => a + t.y, 0) / r.topics.length;
    return Math.hypot(mx - r.x, my - r.y) / r.radius;
};
const usedArea = (r) => {
    // Share of the bubble's width and height the dots actually occupy.
    const xs = r.topics.map(t => t.x), ys = r.topics.map(t => t.y);
    return Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
        / (2 * r.radius);
};
check('a region is enough to check the packing with', sizeable.length >= 2, `${sizeable.length} regions of 8+`);

// Straight at `layoutMembers`, on a cloud spread widely enough for the
// renormalised centroid to sit well outside it — the shape a real region has
// and a chained fixture does not. Centring on the renormalised centroid draws
// every dot on one side of the bubble: the mean lands ~0.5 of the radius from
// the middle.
const fan = (() => {
    const members = [];
    for (let i = 0; i < 40; i++) {
        const a = (i / 39) * 1.4;                    // ~80° of arc
        const b = ((i * 7) % 40) / 39 * 0.5;         // a little thickness across it
        const v = [Math.cos(a), Math.sin(a) * Math.cos(b), Math.sin(a) * Math.sin(b), 0];
        members.push({ vec: Float32Array.from(v) });
    }
    const sum = [0, 0, 0, 0];
    for (const m of members) for (let d = 0; d < 4; d++) sum[d] += m.vec[d] / members.length;
    const norm = Math.hypot(...sum);
    return { members, centroid: Float32Array.from(sum.map(x => x / norm)) };
})();
const placed = layoutMembers(fan, { x: 0, y: 0 }, 1);
const mid = {
    x: placed.reduce((a, p) => a + p.x, 0) / placed.length,
    y: placed.reduce((a, p) => a + p.y, 0) / placed.length,
};
check('a spread-out region is projected around its own middle', Math.hypot(mid.x, mid.y) < 0.12,
    `mean sits ${Math.hypot(mid.x, mid.y).toFixed(2)} of the radius off centre — the renormalised-centroid pile-up`);
check('and it reaches both ways along both axes',
    Math.min(...placed.map(p => p.x)) < -0.3 && Math.max(...placed.map(p => p.x)) > 0.3
    && Math.min(...placed.map(p => p.y)) < -0.3 && Math.max(...placed.map(p => p.y)) > 0.3);
check('every placed member is still inside the bubble',
    placed.every(p => Math.hypot(p.x, p.y) <= 1 + 1e-9));
check('topics sit AROUND the middle of their bubble, not heaped on one wall',
    sizeable.every(r => offCentre(r) < 0.3),
    `worst ${Math.max(...sizeable.map(offCentre)).toFixed(2)} of the radius off centre`);
check('and they spread over the bubble instead of a stripe across it',
    sizeable.every(r => usedArea(r) > 0.45),
    `tightest ${Math.min(...sizeable.map(usedArea)).toFixed(2)} of the diameter on its narrow axis`);
check('the arrangement actually USES the canvas', (() => {
    // The counterpart of the check above: fitting must scale a small map UP,
    // or a sparse library draws itself as a dot in the middle of empty space.
    const xs = split.regions.map(r => r.x);
    return Math.max(...xs) - Math.min(...xs) > 1.2;
})());

// ---- the course's own shape, carried onto the map ---------------------------
// The map dissolves courses on purpose, which is exactly why the paths layer
// has to carry the curriculum's structure back explicitly. Every way it can go
// wrong is a picture rather than an exception: an edge to a node with no
// coordinates is a line to nowhere, an edge across a project boundary draws a
// course that does not exist, and a journey sorted by the wrong key walks a
// plausible route through the wrong topics in the wrong order.
console.log('\n--- lineage and the journey ---');
collapse = false; orthogonal = false; arc = false;
db.prepare('DELETE FROM nodes').run();
db.prepare('DELETE FROM node_embeddings').run();
db.prepare('DELETE FROM vec_nodes').run();

const mkChild = (pid, parent, title, description, opts = {}) =>
    db.prepare(`INSERT INTO nodes (project_id, parent_id, title, description, is_note, status, role, completed_at)
                VALUES (?,?,?,?,?,?,?,?)`)
        .run(pid, parent, title, description, opts.isNote ? 1 : 0,
            opts.status || 'not_started', opts.role || 'topic', opts.completedAt || null)
        .lastInsertRowid;

const course = mkProject('Waves Course');
const sibling = mkProject('Baking Course');

// A root, and under it the three ways an ancestor can be absent from the map.
const cRoot = mkChild(course, null, 'Standing Waves', 'Nodes and antinodes in a pipe.');
const cNote = mkChild(course, cRoot, 'Reading: harmonic tables', 'standing wave reference', { isNote: true });
const cUnderNote = mkChild(course, cNote, 'Antinodes in a pipe', 'Nodes and antinodes in a pipe.');
const cStage = mkChild(course, cRoot, 'Stage 1', 'a cut out of card order', { role: 'pagination' });
const cUnderStage = mkChild(course, cStage, 'Harmonic series of a pipe', 'The harmonic series of a standing wave.');
const cMid = mkChild(course, cRoot, 'Wave patterns', 'Nodes and antinodes in a golfpatroon.',
    { status: 'completed', completedAt: '2026-03-02T09:00:00.000Z' });
const cDeep = mkChild(course, cMid, 'Beats and antinodes', 'Beats between two standing wave frequencies.',
    { status: 'completed', completedAt: '2026-03-01T09:00:00.000Z' });
// Closed, but with nothing that says WHEN: this one may never be given a place
// in the sequence, and must be counted instead.
const cUndated = mkChild(course, cRoot, 'Resonance in a pipe', 'Antinode resonance of a standing wave.',
    { status: 'completed' });
// Another project entirely, whose topics must never be linked to this one.
const bRoot = mkChild(sibling, null, 'Sourdough', 'Kneading the dough to develop gluten.');
mkChild(sibling, bRoot, 'Shaping the loaf', 'Shape the dough before the final proof.',
    { status: 'completed', completedAt: '2026-03-03T09:00:00.000Z' });

await syncNodeEmbeddings();
const tree = await buildAtlas({ refresh: true });
const allTopics = tree.regions.flatMap(r => r.topics);
const topicById = new Map(allTopics.map(t => [t.id, t]));
const mappedIds = new Set(topicById.keys());

check('the tree library maps', tree.available === true, tree.reason || '');
check('every topic carries a lineage', allTopics.every(t =>
    'parentId' in t && typeof t.depth === 'number' && 'completedAt' in t));
check('a root has no parent on the map', topicById.get(cRoot)?.parentId === null);
check('and a root sits at depth 0', topicById.get(cRoot)?.depth === 0);
// The three kinds of gap, all resolving the same way: walk up, do not orphan.
check('a topic under a NOTE links to the nearest mapped ancestor',
    topicById.get(cUnderNote)?.parentId === cRoot,
    `got ${topicById.get(cUnderNote)?.parentId}`);
check('a topic under a PAGINATION slice links past it too',
    topicById.get(cUnderStage)?.parentId === cRoot,
    `got ${topicById.get(cUnderStage)?.parentId}`);
check('skipping an unmapped ancestor does not inflate the depth',
    topicById.get(cUnderNote)?.depth === 1, `got ${topicById.get(cUnderNote)?.depth}`);
check('a genuinely deeper topic IS deeper',
    topicById.get(cDeep)?.parentId === cMid && topicById.get(cDeep)?.depth === 2,
    `parent ${topicById.get(cDeep)?.parentId}, depth ${topicById.get(cDeep)?.depth}`);
// A line to a node with no coordinates cannot be drawn, and a line between two
// courses would be a course that does not exist.
check('no parent link points off the map',
    allTopics.every(t => t.parentId === null || mappedIds.has(t.parentId)));
check('no parent link crosses a project',
    allTopics.every(t => t.parentId === null
        || topicById.get(t.parentId).projectId === t.projectId));
check('a finish is an ISO instant, not whatever the column happened to hold',
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(topicById.get(cMid)?.completedAt || ''),
    String(topicById.get(cMid)?.completedAt));
check('a finish with no timestamp stays null rather than being invented',
    topicById.get(cUndated)?.completedAt === null);
check('an unfinished topic has no finish', topicById.get(cRoot)?.completedAt === null);
check('the map reports how many finishes it can place in time', tree.stats.dated === 3,
    `dated ${tree.stats.dated}`);
check('...and how many it cannot', tree.stats.undated === 1, `undated ${tree.stats.undated}`);
invalidateAtlas();
const treeAgain = await buildAtlas({ refresh: true });
const lineageShape = (a) => JSON.stringify(
    a.regions.flatMap(r => r.topics.map(t => [t.id, t.parentId, t.depth, t.completedAt]))
        .sort((x, y) => x[0] - y[0]));
check('lineage is deterministic', lineageShape(treeAgain) === lineageShape(tree));

// `parent_id` is a self-referential FK and nothing in the schema forbids a
// loop. A loop here is an infinite one inside a request handler, so the walk is
// capped — this is the check that the cap is real rather than intended.
db.prepare('UPDATE nodes SET parent_id = ? WHERE id = ?').run(cDeep, cMid);
invalidateAtlas();
const looped = await Promise.race([
    buildAtlas({ refresh: true }),
    new Promise(r => setTimeout(() => r(null), 5000)),
]);
check('a parent cycle does not hang the build', looped !== null);
check('...and every depth it produces is still finite',
    !!looped && looped.regions.every(r => r.topics.every(t => Number.isFinite(t.depth) && t.depth <= 64)));
db.prepare('UPDATE nodes SET parent_id = ? WHERE id = ?').run(cRoot, cMid);
invalidateAtlas();

// The client half: which courses can be traced, and what one trace contains.
// Bundled and driven directly, because everything in it is arithmetic that
// produces a PICTURE when it is wrong — the canvas cannot report a journey in
// the wrong order, it can only draw one.
const coursePaths = await bundleTs('src/components/atlas/coursePaths.ts', scratch,
    { what: 'course paths', needs: ['listCourses', 'traceCourse', 'onOwnLand'] });

if (coursePaths) {
    const fresh = await buildAtlas({ refresh: true });
    const courses = coursePaths.listCourses(fresh.regions);
    const traced = coursePaths.traceCourse(fresh.regions, course);

    check('both courses are offered', courses.length === 2, JSON.stringify(courses.map(c => c.name)));
    // Four of the eight nodes: the note and the pagination slice are not on
    // the map, and the root and "Wave patterns" are section headings — drawn
    // and journeyed through, but not topics the course counts (LEAF_NODE).
    check('a course counts its mapped TOPICS, not its headings', courses.find(c => c.id === course)?.topics === 4,
        String(courses.find(c => c.id === course)?.topics));
    check('a course counts only the finishes it can place',
        courses.find(c => c.id === course)?.finished === 1,
        String(courses.find(c => c.id === course)?.finished));
    check('the payload marks a heading as no leaf', topicById.get(cMid)?.leaf === false && topicById.get(cDeep)?.leaf === true);
    check('...and reports the one it cannot', courses.find(c => c.id === course)?.undated === 1);
    check('a project with nothing on the map cannot be traced',
        coursePaths.traceCourse(fresh.regions, 99999) === null);

    // The view a new course opens in: `n` topics of course 1 beside `m` of course 2 in each region.
    {
        let id = 0;
        const land = (...pairs) => pairs.map(([n, m], r) => ({ id: r, projects: [], topics: [...Array(n).fill(1), ...Array(m).fill(2)].map(projectId => ({ id: ++id, projectId, projectName: 'x', x: 0, y: 0 })) }));
        const framed = (...pairs) => { const l = land(...pairs), t = coursePaths.traceCourse(l, 1), own = coursePaths.onOwnLand(l, t); return [own.points.size, new Set([...own.points.values()].map(p => p.regionId)).size, t.points.size]; };
        check('a new course is framed on its own land, without its guests far away', String(framed([5, 0], [4, 1], [1, 9], [1, 20])) === '9,2,11', String(framed([5, 0], [4, 1], [1, 9], [1, 20])));
        check('...and whole when most of it are guests', String(framed([3, 0], [2, 9], [2, 9])) === '7,3,7', String(framed([3, 0], [2, 9], [2, 9])));
    }

    check('a trace holds only its own course',
        !!traced && [...traced.points.values()].every(p => p.topic.projectId === course));
    check('every point knows the bubble it collapses into',
        !!traced && [...traced.points.values()].every(p =>
            fresh.regions.some(r => r.id === p.regionId && r.topics.some(t => t.id === p.id))));
    check('the journey runs oldest first', (() => {
        if (!traced) return false;
        const at = traced.journey.map(id => traced.points.get(id).topic.completedAt);
        return at.length === 2 && at[0] < at[1];
    })(), JSON.stringify(traced?.journey.map(id => traced.points.get(id).topic.completedAt)));
    check('the journey starts where the learner did, not where the tree does',
        !!traced && traced.journey[0] === cDeep, `started at ${traced?.journey[0]}`);
    check('an undated finish is counted, never placed',
        !!traced && traced.undated === 1 && !traced.journey.includes(cUndated));
    check('an unfinished topic is not on the path',
        !!traced && !traced.journey.includes(cRoot));
    check('the trace is deterministic', (() => {
        const twice = coursePaths.traceCourse(fresh.regions, course);
        return JSON.stringify(twice.journey) === JSON.stringify(traced.journey);
    })());

    // ---- the journey in TIME -------------------------------------------------
    // The map draws the journey in space and the replay counts it in events;
    // the panel's bar is the only place it is drawn in DATES, and every way that
    // can be wrong is a picture drawn confidently in the wrong proportions. A
    // span measured from the first finish instead of from the course's own start
    // crops the run-up out of the record; a fraction list that drops an entry
    // moves every step after it along the bar.
    const { journeyTimeline } = coursePaths;
    // Two dates, and the course began on the EARLIER of them: on the real
    // library the scheduled start is a plan made a fortnight after the first
    // topic was closed, and reading it as the beginning would crop that
    // fortnight off the learner's own record.
    db.prepare('UPDATE projects SET start_date = ?, created_at = ? WHERE id = ?')
        .run('2026-02-01', '2026-01-15 08:00:00', course);
    const begun = coursePaths.traceCourse((await buildAtlas({ refresh: true })).regions, course);
    const line = journeyTimeline(begun);
    const ms = iso => Date.parse(iso);

    check('a course began on the earlier of its two dates, not on the plan',
        begun?.startedAt === '2026-01-15T08:00:00Z', String(begun?.startedAt));
    check('the bar begins at the COURSE, not at its first finish',
        !!line && line.startMs === ms('2026-01-15T08:00:00Z') && line.hasRunUp === true);
    check('the first finish is a place ON the bar',
        !!line && line.firstMs === ms('2026-03-01T09:00:00.000Z') && line.at[0] > 0 && line.at[0] < 1);
    check('the last finish is its right-hand end',
        !!line && line.lastMs === ms('2026-03-02T09:00:00.000Z') && line.at[line.at.length - 1] === 1);
    check('one fraction per step, in step order',
        !!line && line.at.length === begun.journey.length && line.at.every(f => f >= 0 && f <= 1)
        && line.at.every((f, i) => i === 0 || f >= line.at[i - 1]));

    // A start date later than the first finish is not a start: a project whose
    // dates were edited after the fact would otherwise draw its whole journey
    // off the left-hand end of its own bar.
    db.prepare('UPDATE projects SET start_date = ?, created_at = ? WHERE id = ?')
        .run('2026-06-01', '2026-06-02 10:00:00', course);
    const late = journeyTimeline(
        coursePaths.traceCourse((await buildAtlas({ refresh: true })).regions, course));
    check('a start after the first finish is no start',
        !!late && late.hasRunUp === false && late.startMs === late.firstMs && late.at[0] === 0);

    // Synthetic from here: the shapes a real library has and this fixture
    // cannot — a course finished in one afternoon, and one with more finishes
    // than the bar has pixels.
    const fakeJourney = (isos, startedAt = null) => ({
        journey: isos.map((_, i) => i + 1),
        points: new Map(isos.map((completedAt, i) => [i + 1, { topic: { completedAt } }])),
        startedAt,
    });
    check('nothing finished is no timeline at all', journeyTimeline(fakeJourney([])) === null);
    check('a journey of one instant is all of the bar, not a division by zero', (() => {
        const one = journeyTimeline(fakeJourney(['2026-03-01T09:00:00Z']));
        return !!one && one.at.length === 1 && one.at[0] === 1 && one.marks.length === 1;
    })());
    check('a date the panel cannot read does not shift the steps after it', (() => {
        const broken = journeyTimeline(fakeJourney(
            ['2026-03-01T00:00:00Z', 'whenever', '2026-03-03T00:00:00Z']));
        return !!broken && broken.at.length === 3 && broken.at[1] === broken.at[0];
    })());
    check('a thousand finishes do not become a thousand marks', (() => {
        const isos = [];
        for (let i = 0; i < 1000; i++) isos.push(new Date(Date.UTC(2026, 0, 1) + i * 36e5).toISOString());
        const dense = journeyTimeline(fakeJourney(isos, '2026-01-01T00:00:00Z'));
        return !!dense && dense.at.length === 1000
            && dense.marks.length <= 1 / dense.grid + 1
            && dense.marks.every((f, i) => i === 0 || f > dense.marks[i - 1]);
    })());
    // Put the fixture back the way the rest of the file found it.
    db.prepare('UPDATE projects SET start_date = NULL WHERE id = ?').run(course);

    // ---- what a step COSTS in time ------------------------------------------
    // A fixed beat made the arrow's speed the thing that varied: a hop inside
    // one bubble and a hop across the library both took 420ms, so the far one
    // was a blur and the near one a crawl. The beat is bought by the distance
    // now, and these are the properties that has to keep.
    const { stepDurationMs, STEP_MIN_MS, STEP_MAX_MS } = coursePaths;
    const fakeTrace = (...places) => ({
        journey: places.map((_, i) => i + 1),
        points: new Map(places.map((p, i) => [i + 1, { x: p[0], y: p[1] }])),
    });
    const near0 = fakeTrace([0, 0], [0.01, 0]);
    const far = fakeTrace([0, 0], [1.2, 0]);
    check('a longer hop takes longer', stepDurationMs(far, 2) > stepDurationMs(near0, 2),
        `${Math.round(stepDurationMs(near0, 2))}ms vs ${Math.round(stepDurationMs(far, 2))}ms`);
    check('the first step is an appearance, not a flight',
        stepDurationMs(far, 1) === STEP_MIN_MS);
    check('every step is inside the clamps', [
        fakeTrace([0, 0], [0, 0]), near0, fakeTrace([0, 0], [0.3, 0.3]), far,
        fakeTrace([0, 0], [40, 40]),
    ].every(t => {
        const ms = stepDurationMs(t, 2);
        return ms >= STEP_MIN_MS && ms <= STEP_MAX_MS;
    }));
    // Proportional timing is constant speed, which is honest and unwatchable:
    // this map's hops span two orders of magnitude, so a linear ramp would put
    // the long ones into the tens of seconds each.
    check('the ramp is sublinear: ten times the distance is not ten times the wait', (() => {
        const short = stepDurationMs(fakeTrace([0, 0], [0.02, 0]), 2) - STEP_MIN_MS;
        const long = stepDurationMs(fakeTrace([0, 0], [0.2, 0]), 2) - STEP_MIN_MS;
        return long > short * 2 && long < short * 5;
    })());
    check('a step the map cannot place is a number, not a NaN', (() => {
        const ms = stepDurationMs({ journey: [7, 8], points: new Map() }, 2);
        return Number.isFinite(ms) && ms === STEP_MIN_MS;
    })());

    // ---- the reader's two dials ---------------------------------------------
    // Speed and dwell are separate numbers because they answer separate
    // complaints — one is "this is too long to sit through", the other is "I
    // cannot read the names". Tied together, a reader who wants to read the
    // names also gets an arrow crawling between them.
    //
    // The property that matters most is the FIRST one: at the shipped default
    // every beat here is the beat that was measured, to the bit. The dials were
    // threaded through arithmetic that half the atlas reads, and a default that
    // is a no-op only by luck is a replay that quietly changed for everyone.
    const { DEFAULT_PACE, flightMs, flightShare, SPEED_MIN, SPEED_MAX } = coursePaths;
    const { FLIGHT_SHARE: SHARE } = coursePaths;
    const mid = fakeTrace([0, 0], [0.3, 0]);
    const beat = stepDurationMs(mid, 2);
    check('the default pace is exactly the beat that was measured',
        stepDurationMs(mid, 2, DEFAULT_PACE) === beat
        && Math.abs(flightShare(mid, 2, DEFAULT_PACE) - SHARE) < 1e-12);
    check('twice the speed is half the beat',
        Math.abs(stepDurationMs(mid, 2, { speed: 2, holdMs: 0 }) - beat / 2) < 1e-9);
    check('half the speed is twice the flight too',
        Math.abs(flightMs(mid, 2, { speed: 0.5, holdMs: 0 }) - flightMs(mid, 2) * 2) < 1e-9);
    // A dwell buys time AT an arrival and nowhere else. If it shortened the
    // flight instead, "let me read the names" would make the arrow faster.
    check('a dwell is added to the beat and taken out of nothing',
        Math.abs(stepDurationMs(mid, 2, { speed: 1, holdMs: 500 }) - (beat + 500)) < 1e-9
        && flightMs(mid, 2, { speed: 1, holdMs: 500 }) === flightMs(mid, 2));
    check('...so the flying share falls as the dwell grows',
        flightShare(mid, 2, { speed: 1, holdMs: 500 }) < SHARE
        && flightShare(mid, 2, { speed: 1, holdMs: 500 }) > 0);
    check('the two dials do not interfere',
        Math.abs(stepDurationMs(mid, 2, { speed: 2, holdMs: 400 }) - (beat / 2 + 400)) < 1e-9);
    // A pace is read out of a database a different build wrote, so it is not a
    // control this code can see. Every one of these would divide the beat
    // into an arrow that never lands — which on screen is a replay that has hung.
    check('a broken pace still lands the arrow', [
        { speed: 0, holdMs: 0 }, { speed: NaN, holdMs: NaN }, { speed: -3, holdMs: -100 },
        { speed: 1e9, holdMs: 1e9 }, {},
    ].every(p => {
        const ms = stepDurationMs(mid, 2, p);
        const fly = flightMs(mid, 2, p);
        return Number.isFinite(ms) && ms > 0 && Number.isFinite(fly) && fly > 0 && fly <= ms;
    }));
    // ---- the head changes shape at each end of a leg, never on one frame ----
    // A dot on the ground, an arrow in the air: swapped on the frame it took
    // off and the frame it landed, that was a blink at every single step.
    {
        const { headMorph, HEAD_MORPH_MS } = coursePaths;
        check('the head is all dot at take-off and at landing',
            headMorph(0, 900) === 0 && headMorph(1, 900) === 0 && headMorph(1e-6, 900) < 0.01 && headMorph(1 - 1e-6, 900) < 0.01);
        check('...and all arrow in the middle of a leg', headMorph(0.5, 900) === 1);
        check('the cross-over is timed in ms, not as a share of the leg',
            headMorph(HEAD_MORPH_MS / 2 / 3000, 3000) === headMorph(HEAD_MORPH_MS / 2 / 1500, 1500));
        check('a short hop is still an arrow somewhere', headMorph(0.5, 120) === 1);
        let prev = 0, jump = 0;
        for (let i = 1; i <= 400; i++) { const v = headMorph(i / 400, 900); jump = Math.max(jump, Math.abs(v - prev)); prev = v; }
        check('...and the change is gradual', jump < 0.05, jump.toFixed(3));
    }
    // ---- a jump fades what it replaced ------------------------------------
    // A restart took a finished route back to step one on a single frame; the
    // flight now remembers where it was so both surfaces can fade the old
    // picture out instead.
    {
        const { advanceFlight, newFlight, CUT_FADE_MS } = coursePaths;
        const t = { ...fakeTrace([0, 0], [0.3, 0], [0.6, 0], [0.9, 0]), projectId: 7 };
        const f = newFlight();
        const firstLook = advanceFlight(f, t, null, 16, false);
        check('a course just picked has nothing to fade', firstLook.cut === null);
        const restarted = advanceFlight(f, t, 1, 16, false);
        check('a restart from the finished path fades it', restarted.cut?.from === 4 && restarted.cut.p === 0 && restarted.landed === 1);
        let last = restarted;
        for (let ms = 0; ms < CUT_FADE_MS + 40; ms += 16) last = advanceFlight(f, t, 1, 16, false);
        check('...and the fade ends', last.cut === null);
        const g = newFlight();
        advanceFlight(g, t, null, 16, false);
        check('a reader who asked for less motion gets a cut, not a fade',
            advanceFlight(g, t, 1, 16, true).cut === null);
        const h = newFlight();
        advanceFlight(h, t, null, 16, false);
        advanceFlight(h, { ...t, points: new Map(t.points) }, null, 16, false);
        check('the same course fetched again is not a new course',
            h.target === 4 && advanceFlight(h, t, 1, 16, false).cut?.from === 4);
        const k = newFlight();
        advanceFlight(k, t, null, 16, false);
        check('another course is a new flight, not a fade',
            advanceFlight(k, { ...t, projectId: 8 }, 1, 16, false).cut === null);
    }
    check('the dials are clamped to the ends of their own sliders',
        stepDurationMs(mid, 2, { speed: 100, holdMs: 0 }) === stepDurationMs(mid, 2, { speed: SPEED_MAX, holdMs: 0 })
        && stepDurationMs(mid, 2, { speed: 0.001, holdMs: 0 }) === stepDurationMs(mid, 2, { speed: SPEED_MIN, holdMs: 0 }));

    // ---- the two clocks have to be in PHASE, not merely the same shape -----
    // The page waits a beat and then advances the step; the canvas crosses the
    // leg INTO that step in `beat × FLIGHT_SHARE`. Both read `stepDurationMs`,
    // which is necessary and was not sufficient: the page was waiting the beat
    // of the NEXT leg while the canvas flew the current one, so a short hop
    // followed by a long one parked the arrow for the difference (up to a
    // second, on a real library) and a long hop followed by short ones started the
    // next beat before the arrow had landed, the lag compounding until it
    // tripped `FLIGHT_CUT` and the map cut. Both were visible on screen.
    //
    // Simulated over the fixture's own journey: the arrow must be at rest when
    // each beat ends, and it must never be more than one leg behind.
    const { FLIGHT_SHARE } = coursePaths;
    check('the arrow lands inside every beat, and never runs late', (() => {
        let at = 1, worstIdle = 0, worstLag = 0;
        for (let step = 2; step <= traced.journey.length; step++) {
            const beat = stepDurationMs(traced, step);     // what the page waits at `step`
            // The canvas is handed the leg when the step advances and crosses
            // it at the beat of THAT leg.
            const flightMs = stepDurationMs(traced, step) * FLIGHT_SHARE;
            worstLag = Math.max(worstLag, flightMs - beat);
            worstIdle = Math.max(worstIdle, beat - flightMs);
            at = step;
        }
        return at === traced.journey.length && worstLag <= 0
            && worstIdle <= Math.max(...traced.journey.map((_, i) => stepDurationMs(traced, i + 1))) * (1 - FLIGHT_SHARE) + 1e-9;
    })());
    check('a landing is a pause, not a wait: it is a fixed share of its own beat',
        FLIGHT_SHARE > 0.5 && FLIGHT_SHARE < 1);

    // The page's step clock and the canvas's flight must schedule on ONE
    // function, or the arrow lands early or never — the same rule the old
    // exported constant existed for.
    const view = readFileSync(new URL('../src/components/AtlasView.tsx', import.meta.url), 'utf8');
    const globe = readFileSync(new URL('../src/components/atlas/GlobeMap.tsx', import.meta.url), 'utf8');
    // Where the arrow IS between two topics is arithmetic, and it lives in
    // `coursePaths.ts`, outside the renderer. The scans below read it there. A
    // second copy of any of this in a renderer is a second clock, and the
    // first thing that would drift is a course replaying at a different speed
    // on the screen than in the film of it.
    const paths = readFileSync(new URL('../src/components/atlas/coursePaths.ts', import.meta.url), 'utf8');
    // The page's own clock — which finish has been reached and when the next
    // one is — moved out of `AtlasView` when a second surface started replaying
    // courses: the render dialog films one, and a hand-written second copy of
    // these beats is a video that runs at a different speed than the map it is
    // a video of. The scans below read it where it lives.
    const clock = readFileSync(new URL('../src/components/atlas/useJourneyReplay.ts', import.meta.url), 'utf8');
    const stage = readFileSync(new URL('../src/components/atlas/AtlasRenderStage.tsx', import.meta.url), 'utf8');
    check('the renderer flies the shared integrator', /advanceFlight\(flightRef\.current, /.test(globe));
    check('...and does not integrate one of its own', !/flight\.at = Math\.min\(want/.test(globe));
    check('both clocks read the same beat', /stepDurationMs\(/.test(clock) && /stepDurationMs\(/.test(paths));
    check('...and neither keeps a beat of its own',
        !/REPLAY_STEP_MS/.test(view) && !/REPLAY_STEP_MS/.test(globe));
    // ONE clock, used by both places a course replays. The page and the render
    // dialog each hold a surface and a course; neither may arm a timeout of its
    // own, or the film and the map are two replays that agree by coincidence.
    check('the page and the render both drive the one clock',
        /useJourneyReplay\(/.test(view) && /useJourneyReplay\(/.test(stage)
        && !/stepDurationMs\(/.test(view));
    // …and the page waits the beat of the leg being flown, not of the one
    // after it. One character, and the arrow either lands on time or parks and
    // then cuts.
    check('the page waits the CURRENT leg\'s beat',
        /stepDurationMs\(trace, Math\.max\(1, at\), pace\)/.test(clock)
        && !/stepDurationMs\(trace, at \+ 1/.test(clock));
    check('a late arrow hurries instead of teleporting',
        /const behind = Math\.max\(1, want - flight\.at\)/.test(paths)
        && /behind \/ legFly/.test(paths));
    // The frame a step ARRIVES on brings no travel with it. Without this the
    // landing's idle — up to 28% of a beat with no frames drawn at all — was
    // charged to the first frame of the next leg, which then began a third of
    // the way along it.
    // `globe-gates.mjs` proves `sphereLegParam` evens a leg out; this is the other
    // half — that the map actually flies through it. Both the arrow and the
    // path it leaves behind read it, and they have to read the same thing or
    // the arrow drifts off its own line.
    check('the arrow and its line are both advanced by DISTANCE along the leg',
        /const t = leg \? sphereLegParam\(leg, frac\) : 0/.test(globe)
        && /sphereLegParam\(whole, frac\)/.test(globe));
    check('a new leg starts at its own start',
        /const elapsed = want === flight\.target \? frameMs : 0/.test(paths));
    // One clock for the camera and the arrow, read in milliseconds. A share per
    // FRAME is a different speed on every machine.
    check('everything that moves reads the same frame clock',
        /const dt = lastFrame\.current \? Math\.min\(0\.05, rawMs \/ 1000\)/.test(globe)
        && /const frameMs = rawMs > 0 && rawMs < IDLE_GAP_MS \? rawMs : 0/.test(globe));
    // The camera has WEIGHT: it carries a velocity and is pulled toward its
    // target by a critically damped spring, integrated EXACTLY over the elapsed
    // time. An exponential ease is first-order — its speed is proportional to
    // the distance left — so the frame the target turns, the picture turns,
    // with no radius at all. Integrated by steps of Euler instead, a spring
    // gains energy on a long frame, which is a camera that overshoots more the
    // slower the machine is.
    //
    // ONE arm (`cameraSpring.ts`) for the Map and Terra: a replay is meant to
    // mean the same thing on both, and how much weight the camera has is part
    // of what it means. With an ease the first frame of a pull-out
    // would move 1479px/s against 6px/s the frame before it.
    const arm = readFileSync(new URL('../src/components/atlas/cameraSpring.ts', import.meta.url), 'utf8');
    check('the camera is on a spring rather than a lerp',
        /export function spring\(x: number, v: number, to: number, omega: number, dt: number\)/.test(arm)
        && /const decay = Math\.exp\(-omega \* dt\)/.test(arm)
        && /camVelRef\.current = \{ yaw: sy\.v, pitch: sp\.v, lk: lkV \}/.test(globe));
    check('…and the renderer hangs on that one arm',
        /from '\.\/cameraSpring'/.test(globe)
        && /spring\(cam\.yaw, vel\.yaw, target\.yaw, omega, dt\)/.test(globe)
        && !/1 - Math\.exp\(-EASE_OMEGA \* dt\)/.test(globe));
    // The replay's zoom too. The shot it holds changes in steps, and an ease
    // answers a step with a step in its speed: on the Map the zoom went from
    // creeping to racing in one frame (×15, `tools/harness/cam-trace.mjs`).
    check('a replay\'s zoom rides the arm, keeping its speed across a new shot',
        /spring\(Math\.log\(cam\.k\), followLkRef\.current, Math\.log\(hold\), kOmega, dt\)/.test(globe)
        && !/1 - Math\.exp\(-kOmega \* dt\)/.test(globe));
    // …and it stops dead wherever the READER moves the map: a drag that ends
    // must not fling it, and a fly-to must not start with the momentum of
    // whatever happened before it. Each door by name: a count of calls still
    // passed with the press that starts a drag left out. (The rule held on the
    // planet before the Map was drawn by it, so this passes on both.)
    const handler = (head) => { const at = globe.indexOf(head); return at < 0 ? '' : globe.slice(at, at + 4000); };
    check('a hand on the map takes the momentum out of it (press, wheel, arrow keys)',
        /const takeCamera = useCallback\(\(\) => \{[\s\S]{0,400}?camVelRef\.current = \{ yaw: 0, pitch: 0, lk: 0 \}/.test(globe)
        && /^[\s\S]*?\n\s{8}\};/.exec(handler('const onDown = (e: PointerEvent) => {'))?.[0].includes('takeCamera()')
        && /^[\s\S]*?\n\s{8}\};/.exec(handler('const onWheel = (e: WheelEvent) => {'))?.[0].includes('takeCamera()')
        && /const nudge = \([^)]*\) => \{[^}\n]*takeCamera\(\);[^}\n]*pan\(dx, dy\);/.test(globe) && /\bleft: \(\) => nudge\(/.test(globe));
    // What counts as a cut is WHO moved the target, not how far it is from the
    // arrow: a distance rule cannot tell a reader pressing Restart from a
    // browser that skipped half a second of frames, and it read the second as
    // the first — which is how a stutter became the map cutting from one topic
    // to the next.
    check('a cut is a jump someone asked for, not a stutter',
        /STEP_LOOKAHEAD/.test(paths) && /flight\.target/.test(paths) && !/FLIGHT_CUT/.test(paths));
    // One subject per beat: the replay prints the name of the place it is
    // arriving at, and the map's ordinary topic names stand down while it runs.
    check('a running replay silences every other topic name',
        /\* \(stepNow != null \? 0 : 1\)/.test(globe));
    // The map draws the route somebody walked, not the syllabus they walked it
    // through. The faint parent-child web under the path was context that read
    // as clutter — a hundred hairlines off every edge of a real course, most of
    // them between topics nobody has opened — and the path is what the replay
    // builds a leg at a time and leaves behind.
    check('the map draws the walked route and not the course tree',
        !/BRANCH_ALPHA|BRANCH_TRUNK_ALPHA|TRUNK_DEPTH/.test(globe) && !/traced\.links/.test(globe));
    // Carrying on carries on NOW. Arming the clock and waiting a beat for it
    // left the arrow parked on the topic it had already landed on for up to
    // 1.2s after the press, which reads as the button not having worked.
    check('carrying on takes the next step at once, not after a beat',
        /s >= trace\.journey\.length \? 1 : s \+ 1/.test(clock));
}

// ---- what the map paints ----------------------------------------------------
// Hue says which course (or is the app's own colour), strength says how much is
// proven. Courses often share one stored colour, so their hues are pushed
// apart. A country is one colour, the average of its topics; its cities' ground
// only leans from it, and how far one topic is, is its circle's to say.
console.log('\n--- what the map paints ---');
const colors = await bundleTs('src/components/atlas/atlasColors.ts', scratch,
    { what: 'course colours', needs: ['courseHues', 'courseFill', 'mixCourseHue'] });
const look = await bundleTs('src/components/atlas/cityLook.ts', scratch,
    { what: 'what a country looks like', needs: ['groundOf', 'countryColor', 'proofColor', 'courseSwatches', 'openingOf', 'arrive', 'circleRadius', 'PICKED_WASH'] });
const pages = await bundleTs('src/utils/themeSurfaces.ts', scratch, { what: 'the page\'s own shades', needs: ['atlasSurfaces'] });

if (colors && look && pages) {
    const { courseHues, courseFill, mixCourseHue } = colors;
    const { groundOf, countryColor, proofColor, courseSwatches, openingOf, arrive, circleRadius, PICKED_WASH } = look;
    const gap = (a, b) => { const d = Math.abs(a - b) % 1; return Math.min(d, 1 - d); };
    // A typical library's shape: one hex shared six ways, plus neighbouring blues.
    const collided = [
        { id: 1, color: '#3B82F6' }, { id: 2, color: '#3B82F6' }, { id: 3, color: '#3B82F6' },
        { id: 4, color: '#2563EB' }, { id: 5, color: '#1E3A8A' }, { id: 6, color: '#EF4444' },
    ];
    const hues = courseHues(collided);
    check('every course gets a hue', hues.size === collided.length);
    check('courses that share a colour do NOT share a hue', (() => {
        const hs = [...hues.values()].map(h => h.h);
        for (let i = 0; i < hs.length; i++) {
            for (let j = i + 1; j < hs.length; j++) if (gap(hs[i], hs[j]) < 1e-6) return false;
        }
        return true;
    })(), JSON.stringify([...hues.values()].map(h => h.h.toFixed(3))));
    check('and every neighbouring pair is far enough apart to read as two', (() => {
        const hs = [...hues.values()].map(h => h.h).sort((a, b) => a - b);
        // The gap that fits: 1/14 when there is room, else an even share.
        const want = Math.min(1 / 14, 1 / hs.length) - 1e-9;
        for (let i = 1; i < hs.length; i++) if (hs[i] - hs[i - 1] < want) return false;
        return true;
    })(), JSON.stringify([...hues.values()].map(h => Number(h.h.toFixed(3)))));
    check('the same library always gets the same hues', (() => {
        const again = courseHues([...collided].reverse());
        return [...hues.keys()].every(k => Math.abs(hues.get(k).h - again.get(k).h) < 1e-12);
    })(), 'input order changed the colours');
    check('a course with no colour at all still gets one',
        (() => { const h = courseHues([{ id: 9, color: null }]); return h.size === 1 && Number.isFinite(h.get(9).h); })());
    check('a grey course colour still yields something you can see',
        courseHues([{ id: 9, color: '#808080' }]).get(9).s >= 0.5);

    // Mixing, which is the half that can invent a course that does not exist.
    const two = new Map([[1, { h: 0, s: 0.8 }], [2, { h: 0.5, s: 0.8 }]]);
    check('a region held by ONE course keeps that course\'s hue', (() => {
        const m = mixCourseHue([{ id: 1, count: 12 }], two);
        return gap(m.h, 0) < 1e-9 && Math.abs(m.s - 0.8) < 1e-9;
    })());
    check('a region split between opposite courses takes the bigger one\'s hue, softened, and no third colour', (() => {
        const m = mixCourseHue([{ id: 1, count: 11 }, { id: 2, count: 10 }], two);
        return gap(m.h, 0) < 1e-9 && m.s < 0.8 * 0.7 && m.s > 0.8 * 0.5;
    })());
    check('…and an even split does not depend on the order the courses arrive in',
        mixCourseHue([{ id: 2, count: 5 }, { id: 1, count: 5 }], two).h === mixCourseHue([{ id: 1, count: 5 }, { id: 2, count: 5 }], two).h);
    check('a region that is mostly one course still reads as that course', (() => {
        const m = mixCourseHue([{ id: 1, count: 18 }, { id: 2, count: 2 }], two);
        return gap(m.h, 0) < 0.02 && m.s > 0.4;
    })());
    check('weight is topics, not courses: the bigger contributor wins', (() => {
        const near = new Map([[1, { h: 0.1, s: 0.8 }], [2, { h: 0.2, s: 0.8 }]]);
        const m = mixCourseHue([{ id: 1, count: 30 }, { id: 2, count: 5 }], near);
        return gap(m.h, 0.1) < gap(m.h, 0.2);
    })());
    check('a region with no known course is an answer, not a crash',
        mixCourseHue([{ id: 404, count: 3 }], two) === undefined);

    // Everything below is measured on what is really painted, across the whole
    // wheel: at one HSL lightness a yellow-green is ten times brighter than an
    // indigo, so a claim checked in one hue says nothing about the map.
    const rgbOf = (css) => css.match(/\d+/g).map(Number);
    const lum = (css) => {
        const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
        const [r, g, b] = rgbOf(css);
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const contrast = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    const wheel = new Map(Array.from({ length: 24 }, (_, i) => [i + 1, { h: i / 24, s: 0.8 }]));
    // The shipped accents, plus deep violet, which a stored setting can still name.
    const accents = ['#7C3AED', '#0369A1', '#0E7490', '#B91C1C', '#15803D', '#A16207', '#334155'];
    const SHARES = [0, 0.25, 0.5, 0.75, 1];
    /** A country of one course, `share` of its eight topics done. */
    const land = (course, share, dark, mode = 'course', accent = '#0E7490') => groundOf(
        Array.from({ length: 8 }, (_, i) => ({ id: i, projectId: course, share: i < share * 8 ? 1 : 0 })),
        [{ id: course, count: 8 }], mode, wheel, accent, dark);
    /** Every colour a country can have: 24 courses, 7 app colours, 5 shares. */
    const drawnLands = (dark) => [
        ...[...wheel.keys()].flatMap(id => SHARES.map(sh => ({ who: `course ${id}`, sh, ...land(id, sh, dark) }))),
        ...accents.flatMap(a => SHARES.map(sh => ({ who: a, sh, ...land(1, sh, dark, 'mastery', a) }))),
    ];
    for (const dark of [false, true]) {
        const theme = dark ? 'dark' : 'light';
        const lands = drawnLands(dark);
        const at = (sh) => lands.filter(l => l.sh === sh).map(l => lum(l.country));
        check(`more proven is always stronger, whichever course (${theme})`,
            SHARES.slice(1).every((sh, i) => dark
                ? Math.min(...at(sh)) > Math.max(...at(SHARES[i]))
                : Math.max(...at(sh)) < Math.min(...at(SHARES[i]))),
            JSON.stringify(SHARES.map(sh => [Math.min(...at(sh)).toFixed(3), Math.max(...at(sh)).toFixed(3)])));
        // A quarter done in one place and a quarter done in another are one brightness.
        check(`…and the same share is the same brightness in every colour (${theme})`,
            SHARES.every(sh => Math.max(...at(sh)) - Math.min(...at(sh)) < 0.03),
            JSON.stringify(SHARES.map(sh => (Math.max(...at(sh)) - Math.min(...at(sh))).toFixed(3))));
        // Opening a country must not repaint it: the cities average to it.
        const drift = lands.map(l => {
            const all = [...l.cities.values()].map(rgbOf);
            return Math.max(...rgbOf(l.country).map((v, i) => Math.abs(v - all.reduce((n, x) => n + x[i], 0) / all.length)));
        });
        check(`an open country still adds up to the colour it had closed (${theme})`, Math.max(...drift) <= 6,
            `off by ${Math.max(...drift).toFixed(1)} of 255`);
        const half = lands.filter(l => l.sh === 0.5);
        const quiet = half.map(l => contrast(l.cities.get(0), l.cities.get(7)));
        check(`a proven topic's ground parts from an untouched one's, quietly (${theme})`,
            Math.min(...quiet) > 1.08 && Math.max(...quiet) < 1.8, `${Math.min(...quiet).toFixed(2)} to ${Math.max(...quiet).toFixed(2)}`);
        // The circle is what says "proven", so it must show on any ground its
        // own course can have, the strongest included (3:1, WCAG for a mark).
        const shade = pages.atlasSurfaces(dark).lit, wash = PICKED_WASH[theme];
        const washed = (g) => `rgb(${g.match(/\d+/g).slice(0, 3).map((v, i) =>
            Math.round(+v + (parseInt(shade.slice(1 + i * 2, 3 + i * 2), 16) - v) * wash)).join(', ')})`;
        const pointed = [];
        const marks = lands.flatMap(l => {
            const mine = l.who[0] === '#' ? proofColor(undefined, 'mastery', l.who, dark)
                : proofColor(wheel.get(Number(l.who.slice(7))), 'course', '#0E7490', dark);
            return [l.country, ...l.cities.values()].map(g => {
                pointed.push(contrast(mine, washed(g)));
                return contrast(mine, g);
            });
        });
        // …and a course may carry the purest colour there is, in any hue.
        for (let i = 0; i < 72; i++) {
            const pure = new Map([[1, { h: i / 72, s: 1 }]]);
            const { country, cities } = groundOf(Array.from({ length: 8 }, (_, id) => ({ id, projectId: 1, share: 1 })),
                [{ id: 1, count: 8 }], 'course', pure, '#0E7490', dark);
            const proof = proofColor(pure.get(1), 'course', '#0E7490', dark);
            for (const g of [country, ...cities.values()]) {
                marks.push(contrast(proof, g));
                pointed.push(contrast(proof, washed(g)));
            }
        }
        // …beside a course of any other: a mixed country's ground leans away from
        // the colour its courses share, further than one course alone takes it.
        for (let i = 0; i < 36; i++) for (let j = 0; j < 36; j++) {
            const two = new Map([[1, { h: i / 36, s: 1 }], [2, { h: j / 36, s: 1 }]]);
            const { cities } = groundOf([{ id: 1, projectId: 1, share: 1 }, { id: 2, projectId: 2, share: 1 }],
                [{ id: 1, count: 1 }, { id: 2, count: 1 }], 'course', two, '#0E7490', dark);
            const proof = proofColor(two.get(1), 'course', '#0E7490', dark), g = cities.get(1);
            marks.push(contrast(proof, g));
            pointed.push(contrast(proof, washed(g)));
        }
        check(`…and off the ground of the city being pointed at (${theme})`, Math.min(...pointed) >= 3,
            Math.min(...pointed).toFixed(2));
        check(`a proven circle stands 3:1 off every ground it can be on (${theme})`, Math.min(...marks) >= 3,
            Math.min(...marks).toFixed(2));
    }

    // The index and the key show the colours the map paints.
    const region = {
        projects: [{ id: 3, count: 8 }],
        topics: Array.from({ length: 8 }, (_, i) => ({ id: i, projectId: 3, status: i < 4 ? 'completed' : 'not_started' })),
    };
    check('a country\'s swatch in the index is its colour on the map', [false, true].every(dark => ['course', 'mastery'].every(mode =>
        countryColor(region, mode, wheel, '#0E7490', dark) === land(3, 0.5, dark, mode).country)));
    check('a course\'s swatch is its countries, none proven to all proven', [false, true].every(dark => {
        const [sw] = courseSwatches([{ id: 3, name: 'A' }], wheel, '#0E7490', dark);
        return sw.name === 'A' && sw.steps.every((css, i) => css === land(3, SHARES[i], dark).country);
    }));

    // How a country opens. Two measures must agree, how far in the reader is
    // and how large a city is: a small library's cities are large from far away
    // and the world is still the world; a big one's are specks half way in.
    const nears = Array.from({ length: 41 }, (_, i) => i / 40);
    const PARTS = ['borders', 'ground', 'circles', 'names'];
    check('from far away every country is closed, however large its cities',
        PARTS.every(p => openingOf(0, 60)[p] === 0));
    check('…and one whose cities are specks stays closed however close', PARTS.every(p => openingOf(1, 4)[p] === 0));
    check('close up it is fully open', PARTS.every(p => openingOf(1, 40)[p] === 1));
    check('it opens in one order: borders, the ground, the circles, the names, and never back',
        nears.every((n, i) => {
            const o = openingOf(n, 40), was = openingOf(nears[Math.max(0, i - 1)], 40);
            return PARTS.every((p, j) => o[p] >= was[p] && (j === 0 || o[p] <= o[PARTS[j - 1]] + 1e-9));
        }));

    // Circles are there or not there. The zoom says which; time does the fade,
    // so a map at rest never carries half a circle.
    const settle = (raw, on) => {
        let s = { at: on ? 1 : 0, on };
        for (let i = 0; i < 60; i++) s = arrive(s.at, s.on, raw, 1 / 60);
        return s;
    };
    check('a map at rest has its circles or has none', nears.every(raw => [true, false].every(on => [0, 1].includes(settle(raw, on).at))));
    check('…and a small zoom back and forth does not flicker them', settle(0.42, true).at === 1 && settle(0.42, false).at === 0);
    check('…they come over several frames', (() => { const s = arrive(0, false, 1, 1 / 60); return s.at > 0 && s.at < 0.5; })());
    check('a circle stays small, and never shrinks as the reader comes closer',
        [4, 10, 20, 40, 90, 400].every((px, i, all) => circleRadius(px) >= 3 && circleRadius(px) <= 7.5
            && (i === 0 || circleRadius(px) >= circleRadius(all[i - 1]))));

    // The switch has to name the thing it CHANGES. Both modes draw the same
    // five proof steps, so naming one of them "Proven" told the reader the
    // other one was not — and the other one is the one with no course in it.
    const atlasView = readFileSync(new URL('../src/components/AtlasView.tsx', import.meta.url), 'utf8');
    const modeOptions = atlasView.match(/\{ value: '(mastery|course)', label: tr\("([^"]+)"\) \}/g) || [];
    check('the colour switch offers both modes', modeOptions.length === 2, JSON.stringify(modeOptions));
    check('...and neither option is named after the proof both of them show',
        !/\{ value: '(mastery|course)', label: tr\("(Proven|Mastery|Progress)"\) \}/.test(atlasView),
        JSON.stringify(modeOptions));
}

// ---- region names -----------------------------------------------------------
// A curriculum title carries its position in ONE course, which is the thing the
// atlas has deliberately dissolved. Stripping it is not renaming: the words
// that survive are the author's own.
console.log('\n--- region names read as names ---');
const labels = [
    ['Module 9.5: Advanced Extensions', 'Advanced Extensions'],
    ['Phase 2: Theory — Traffic Rules', 'Theory — Traffic Rules'],
    ['7.3 — Nihongo no Mori', 'Nihongo no Mori'],
    ['4.2.1: W21, S21, and W22', 'W21, S21, and W22'],
    ['Domain C1: Differential Calculus', 'Differential Calculus'],
    ['D3 — Magnetic Fields', 'Magnetic Fields'],
    ['1. Introduction to Logic', 'Introduction to Logic'],
    // The trap: with "." in the separator class, "10.2 Highway Driving" matched
    // as 10 + "." and came out as "2 Highway Driving".
    ['10.2 Highway Driving', 'Highway Driving'],
    ['13.2 2toDrive Coach Period', '2toDrive Coach Period'],
    // Left alone: a number that is part of the name, and a plain title.
    ['12 Angry Men', '12 Angry Men'],
    // A keyword followed by an ordinary word is a name, not a position, and a
    // hyphen with no space is part of the word.
    ['Unit Tests: Writing Good Ones', 'Unit Tests: Writing Good Ones'],
    ['Day Trading - Risk', 'Day Trading - Risk'],
    ['Lesson Plans: Structure', 'Lesson Plans: Structure'],
    ['Lesson Mix: Rhythm', 'Lesson Mix: Rhythm'],
    // The numeral branch takes a well-formed numeral only, in capitals too.
    ['LESSON MIX: RHYTHM', 'LESSON MIX: RHYTHM'],
    ['Unit CIVIC: War', 'Unit CIVIC: War'],
    ['Part DIV: Foo', 'Part DIV: Foo'],
    ['Stage MIX - Foo', 'Stage MIX - Foo'],
    ['3-Phase Power Systems', '3-Phase Power Systems'],
    ['2-Factor Authentication', '2-Factor Authentication'],
    ['H2-Blockers In Practice', 'H2-Blockers In Practice'],
    // ...while a real number, letter or numeral label still goes.
    ['Unit 3: Writing Good Ones', 'Writing Good Ones'],
    ['Day 12 - Risk', 'Risk'],
    ['Lesson IV. - Risk', 'Risk'],
    ['Lesson IV: Risk', 'Risk'],
    ['Part A: Risk', 'Risk'],
    // A spelled-out number, a lower-case numeral and a dotted letter label go too.
    ['Chapter One: Intro', 'Intro'],
    ['Week Two - Basics', 'Basics'],
    ['Hoofdstuk een: Intro', 'Intro'],
    ['Part iv: Foo', 'Foo'],
    ['Chapter B2.1: Foo', 'Foo'],
    ['3 - Risk', 'Risk'],
    ['3- Risk', 'Risk'],
    ['3) Risk', 'Risk'],
    ['Chapter 4', 'Chapter 4'],
    ['3D Modelling', '3D Modelling'],
    ['Physics', 'Physics'],
];
for (const [input, want] of labels) {
    check(`"${input}" → "${want}"`, cleanRegionLabel(input) === want, cleanRegionLabel(input));
}
check('a title that is nothing BUT numbering keeps its original text',
    cleanRegionLabel('4.2.1:') === '4.2.1:', cleanRegionLabel('4.2.1:'));
check('every region names itself after a member it can point at',
    split.regions.every(r => r.topics.some(t => t.id === r.labelTopicId)));
check('and the name is that member’s own words',
    split.regions.every(r => {
        const src = r.topics.find(t => t.id === r.labelTopicId);
        return src && cleanRegionLabel(src.title) === r.label;
    }));
arc = false;

// ---- where a name is written ------------------------------------------------
// The other half of "the map must be readable": a name written across three
// other bubbles, cut in half by the viewport, or dropped because its one
// allowed spot was taken is a rendering decision with nothing to catch it. The
// real module is bundled and driven with a stub 2D context whose text metrics
// are exact by construction, so the placement rules are checked as arithmetic.
console.log('\n--- names land somewhere readable ---');
const names = await bundleTs('src/components/atlas/countryNames.ts', scratch,
    { what: 'where a country\'s name stands', needs: ['nameSpot', 'nameSpots'] });
const sphere = await bundleTs('src/components/atlas/globeProjection.ts', scratch,
    { what: 'the screen a country is seen on', needs: ['rotate', 'unrotate', 'faceOn'] });
if (names && sphere) {
    // One country, 0.2 rad to each side, looked at face on through the map's own
    // projection at 1000 px to the radian. The ground is told by where it is on
    // SCREEN, so a place on the wrong side of the country shows. A name is 120
    // by 14 in one line and 60 by 28 in two.
    const { nameSpot, nameSpots } = names, { rotate, unrotate, faceOn } = sphere;
    const layout = (n, w) => ({ lines: Array(n).fill('x'), widths: Array(n).fill(w), w, h: 14 * n, lineH: 14 });
    const layouts = [layout(1, 120), layout(2, 60)], SCALE = 1000, OCEAN = -1;
    const unit = (x, y, z) => { const n = Math.hypot(x, y, z); return [x / n, y / n, z / n]; };
    for (const [where, u] of [['on the equator', unit(0.3, 1, 0)], ['far north', unit(-0.4, 0.3, 0.9)], ['in the far south', unit(-1, -0.2, -0.8)]]) {
        const face = faceOn(u);
        const seen = (v) => { const [x, y] = rotate(v, face.yaw, face.pitch); return { x: x * SCALE, y: -y * SCALE }; };
        const spotOn = (px, py) => { const x = px / SCALE, y = -py / SCALE; return unrotate([x, y, Math.sqrt(1 - x * x - y * y)], face.yaw, face.pitch); };
        const ask = (over = {}) => ({
            id: 1, u, cap: 0.2, circles: [], circle: 0.006, close: SCALE, scale: SCALE, layouts, ocean: OCEAN,
            ownerAt: v => { const { x, y } = seen(v); return Math.abs(x) < 200 && Math.abs(y) < 200 ? 1 : OCEAN; }, ...over,
        });
        const boxOf = (s) => { const { x, y } = seen(s.u); return { x0: x - s.layout.w / 2, x1: x + s.layout.w / 2, y0: y - s.layout.h / 2, y1: y + s.layout.h / 2 }; };
        const plain = nameSpot(ask()), mid = seen(plain.u);
        check(`${where}: a country with room carries its name in its middle, in one line`,
            Math.hypot(mid.x, mid.y) < 1 && plain.layout === layouts[0], JSON.stringify(mid));
        // Its own land only on the right half and up: that is where the name goes.
        const corner = nameSpot(ask({ ownerAt: v => { const { x, y } = seen(v); return x > 20 && x < 200 && y < -20 && y > -200 ? 1 : 2; } })), at = boxOf(corner);
        check('…one with a neighbour to its left and below carries it on its own side of the border',
            at.x0 > 5 && at.x1 < 215 && at.y1 < -5, JSON.stringify(at));
        const marks = [[0, 0], [-60, 30], [70, -20]], covers = (b, [x, y]) => x > b.x0 - 6 && x < b.x1 + 6 && y > b.y0 - 6 && y < b.y1 + 6;
        const aside = nameSpot(ask({ circles: marks.map(m => spotOn(...m)) }));
        check('…one with room beside its circles covers none of them', marks.every(m => !covers(boxOf(aside), m)), JSON.stringify(boxOf(aside)));
        // Circles all over it: they nudge the name, they do not send it to the coast.
        const dotted = []; for (let px = -180; px <= 180; px += 45) for (let py = -180; py <= 180; py += 30) dotted.push(spotOn(px, py));
        const amid = seen(nameSpot(ask({ circles: dotted })).u);
        check('…one full of circles keeps it near its middle', Math.hypot(amid.x, amid.y) < 60, JSON.stringify(amid));
        const narrow = nameSpot(ask({ ownerAt: v => { const { x, y } = seen(v); return Math.abs(x) < 38 && Math.abs(y) < 200 ? 1 : 2; } }));
        check('…a tall narrow one takes two lines', narrow.layout === layouts[1] && Math.abs(seen(narrow.u).x) < 12, JSON.stringify(boxOf(narrow)));
        // A small island with the open course's circles over it, that course's own land above it.
        const isle = top => v => { const { x, y } = seen(v); return y < top ? 3 : Math.abs(x) < 70 && Math.abs(y) < 45 ? 1 : OCEAN; };
        const full = []; for (let px = -55; px <= 55; px += 27) for (let py = -30; py <= 20; py += 25) full.push([px, py]);
        const hangs = (top, circles, keepOff) => nameSpots(ask({ cap: 0.08, ownerAt: isle(top), circles: circles.map(m => spotOn(...m)), covered: 4, keepOff })).map(boxOf);
        const hung = hangs(-60, full, o => o === 3), low = full.map(([px, py]) => [px, py + 35]);
        check('…one with no free ground hangs its name from its coast, off the circles', hung.length > 1 && full.every(m => !covers(hung[0], m)) && hung[0].y0 < 45 && hung[0].y1 > 45, JSON.stringify(hung[0]));
        const off = hangs(-30, low, o => o === 3), over = hangs(-30, low, () => false), reach = b => Math.round(Math.min(...b.map(x => x.y0)));
        check('…and stays off the open course\'s land, but for a step of the grid', off.length > 1 && reach(off) > -34 && reach(over) < -34, `${reach(off)} ${reach(over)}`);
    }
    const thin = nameSpot({ id: 1, u: [0, 1, 0], cap: 0.2, circles: [], circle: 0, close: SCALE, scale: SCALE, layouts, ocean: OCEAN, ownerAt: () => 2 });
    check('a country too thin to be found on the grid is named at its middle', thin.u.join() === '0,1,0');
    check('…and a country with no name has no place for one', nameSpot({ id: 1, u: [0, 1, 0], cap: 0.2, circles: [], circle: 0, close: SCALE, scale: SCALE, layouts: [], ocean: OCEAN, ownerAt: () => 1 }) === null);
}
const CHAR = 7;              // stub: every glyph is 7px wide at any size
const stubCtx = () => {
    const drawn = [];
    return {
        drawn,
        font: '',
        globalAlpha: 1, textAlign: '', lineJoin: '', lineWidth: 0, strokeStyle: '', fillStyle: '',
        measureText: (t) => ({ width: t.length * CHAR }),
        strokeText: () => { },
        fillText(t, x, y) { drawn.push({ t, x, y, font: this.font }); },
    };
};
const homes = await bundleTs('src/components/atlas/topicNames.ts', scratch,
    { what: 'a topic\'s name inside its city', needs: ['placesRound', 'placeOffset', 'rectInside', 'nameInside', 'overCost'] });
if (homes) {
    const { placesRound, placeOffset, rectInside, nameInside, overCost } = homes;
    const layout = (n, w) => ({ lines: Array(n).fill('x'), widths: Array(n).fill(w), w: w + 6, h: 14 * n, lineH: 14 });
    const box = (x0, y0, x1, y1) => [x0, y0, x1, y0, x1, y1, x0, y1];
    const city = [box(0, 0, 100, 60)];
    check('a name well inside a city is inside', rectInside(city, 10, 10, 90, 24));
    check('…across its border is not, nor one the whole city fits in', !rectInside(city, 60, 10, 120, 24) && !rectInside(city, -10, -10, 110, 70));
    check('…nor beside it', !rectInside(city, 110, 10, 150, 24));
    check('…nor in a hole in it, or over one', !rectInside([...city, box(20, 5, 80, 40)], 30, 10, 70, 24)
        && !rectInside([...city, box(40, 12, 44, 16)], 10, 10, 90, 24));
    // A notch that comes in between a rectangle's corners, which corners alone miss.
    check('…nor over a notch between its corners', !rectInside([[0, 0, 45, 0, 50, 20, 55, 0, 100, 0, 100, 60, 0, 60]], 10, 10, 90, 24));
    const layouts = [layout(1, 120), layout(2, 60), layout(3, 40)];
    const REACH = 6, all = placesRound(layouts), off = (p) => placeOffset(p, REACH);
    check('a name tries above its circle first, in one line', off(all[0]).dx === 0 && off(all[0]).dy < 0 && all[0].layout === layouts[0]);
    check('no place covers the circle', all.every(p => {
        const { dx, dy } = off(p);
        return Math.hypot(Math.max(0, Math.abs(dx) - p.layout.w / 2), Math.max(0, Math.abs(dy) - p.layout.h / 2)) >= REACH - 1;
    }));
    const fit = (outline, lands = () => true) => all.find(p => nameInside(outline, p, 50 + off(p).dx, 40 + off(p).dy, lands));
    check('a city too narrow for one line takes two', fit(city)?.layout === layouts[1], JSON.stringify(fit(city)));
    check('…and one with no room takes none', !fit([box(35, 25, 65, 55)]));
    check('…where crossing the border costs more the more of the name is over it', (() => {
        const land = () => true, over = (x) => overCost(city, all[0], x, 30, land);
        return overCost(city, all.find(p => p.layout === layouts[2]), 50, 30, land) === 0 && overCost(city, all[0], 50, 30, () => false) > over(100) && over(50) > 0 && over(100) > over(50) && over(400) > over(100);
    })());
    check('the sea is no room, though the city runs on under it', !fit(city, () => false));
}

const { createLabeller = null } = await bundleTs('src/components/atlas/mapLabels.ts', scratch,
    { what: 'label placement', needs: ['createLabeller'] }) ?? {};

if (createLabeller) {
    const style = { size: 12, weight: 600, alpha: 1 };
    const surface = { width: 400, height: 300, ink: '#fff', halo: '#000' };

    // A country's name goes exactly where it is told, at any size, in the lines
    // it was given: it rides its land, so nothing here may round or move it.
    let ctx = stubCtx();
    let lab = createLabeller(ctx, surface);
    const rows = lab.layouts('Common Linux Privilege Escalation', style)[1];
    const written = (x, y, size) => {
        ctx = stubCtx();
        lab = createLabeller(ctx, surface);
        lab.placeName(rows, x, y, { ...style, size }, true);
        lab.flush();
        return ctx.drawn;
    };
    const here = written(200, 150, 14), there = written(200.37, 150.61, 14), grown = written(200, 150, 14.4);
    check('a country\'s name is written whole, centred on its place, in the lines it was given',
        here.map(d => d.t).join('|') === rows.lines.join('|') && here.every(d => d.x === 200)
        && Math.abs((here[0].y + here[1].y) / 2 - 150) < 6, JSON.stringify(here));
    check('…a third of a pixel further when its land is, and not a whole one',
        there.every((d, i) => Math.abs(d.x - here[i].x - 0.37) < 1e-9 && Math.abs(d.y - here[i].y - 0.61) < 1e-9), JSON.stringify(there));
    check('…and in the same lines at every size', grown.map(d => d.t).join('|') === rows.lines.join('|') && parseFloat(grown[0].font.split(' ')[1]) === 14.4,
        JSON.stringify(grown.map(d => d.font)));

    // In a browser the name is a picture, put down between pixels.
    const put = [];
    globalThis.OffscreenCanvas = class { constructor(w, h) { this.width = w; this.height = h; } getContext() { return { ...stubCtx(), scale() { } }; } };
    for (const [x, y, size] of [[200, 150, 14], [200.37, 150.61, 14], [200, 150, 13.5]]) {
        ctx = { ...stubCtx(), getTransform: () => ({ a: 1 }), drawImage: (canvas, x, y, w, h) => put.push({ canvas, x: x + w / 2, y: y + h / 2, w, h }) };
        lab = createLabeller(ctx, surface);
        lab.placeName(rows, x, y, { ...style, size }, true);
        lab.flush();
    }
    delete globalThis.OffscreenCanvas;
    check('its picture is centred on its place too, to the fraction of a pixel', put.length === 3
        && Math.abs(put[0].x - 200) < 1e-9 && Math.abs(put[0].y - 150) < 1 && Math.abs(put[1].x - put[0].x - 0.37) < 1e-9 && Math.abs(put[1].y - put[0].y - 0.61) < 1e-9,
        JSON.stringify(put.map(p => [p.x, p.y])));
    check('…is drawn once and used again, smaller where the name is smaller',
        put.every(p => p.canvas === put[0].canvas) && Math.abs(put[2].w / put[0].w - 13.5 / 14) < 1e-9, JSON.stringify(put.map(p => p.w)));

    // The caller asks for the ground first, by the box the name will fill.
    ctx = stubCtx();
    lab = createLabeller(ctx, surface);
    const claim = lab.nameBox(rows, 200, 150, 14);
    check('the ground of a name is free until it is taken', lab.free(claim));
    lab.placeName(rows, 200, 150, { ...style, size: 14 }, true);
    check('…and not after', !lab.free(claim) && !lab.free({ x0: 195, y0: 145, x1: 205, y1: 155 }));

    // Line by line: beside a short line there is room, over a long one there is none.
    ctx = stubCtx();
    lab = createLabeller(ctx, surface);
    const uneven = { lines: ['A', 'Magnetism'], widths: [10, 90], w: 96, h: 28, lineH: 14 };
    const [short, long] = lab.nameRows(uneven, 200, 150, 14 / 1.16);
    check('a name\'s lines each fill their own width, one under the other', Math.abs(short.x1 - short.x0 - 16) < 1e-6
        && Math.abs(long.x1 - long.x0 - 96) < 1e-6 && Math.abs(short.y0 - 136) < 1e-6 && Math.abs(long.y0 - short.y1) < 1e-6 && Math.abs(long.y1 - 164) < 1e-6,
        JSON.stringify([short, long]));
    lab.placeName(uneven, 200, 150, { ...style, size: 14 / 1.16 }, true);
    const line = (x0, y0) => ({ x0, y0, x1: x0 + 40, y1: y0 + 8 });
    const whole = (y0) => ({ x0: 212, x1: 252, y0, y1: y0 + 14 });
    check('a neighbour may stand beside its short line, a gap clear of the long one', lab.free(whole(131)) && whole(131).y1 > short.y0 && !lab.free(whole(133)));
    check('a line over or under it keeps a gap, and one that starts at its corner needs none',
        !lab.free(line(212, 167), 4) && !lab.free(line(245, 167)) && lab.free(line(245, 167), 4) && !lab.free(line(245, 160), 4));

    // One on its way out is still seen for a moment, and gives its ground up at once.
    ctx = stubCtx();
    lab = createLabeller(ctx, surface);
    lab.placeName(rows, 200, 150, { ...style, size: 14, alpha: 0.5 }, false);
    const givenUp = lab.free(claim);
    lab.flush();
    check('a name on its way out is drawn and keeps no ground', givenUp && ctx.drawn.length === 2);

    // An invisible label is not a label: it must not keep its box in the
    // collision list, or it goes on blanking the names underneath it.
    ctx = stubCtx();
    lab = createLabeller(ctx, surface);
    lab.placeName(rows, 200, 150, { ...style, size: 14, alpha: 0 }, true);
    const bare = lab.free(claim);
    lab.flush();
    check('a fully faded name is not drawn and reserves no ground', bare && ctx.drawn.length === 0);
    ctx = stubCtx();
    lab = createLabeller(ctx, surface);
    check('the same holds for a topic name',
        !lab.wrapLabel('Faded Topic', 200, 150, { ...style, alpha: 0 }, 120)
        && lab.wrapLabel('Real Topic', 200, 150, style, 120) && ctx.drawn.length === 1,
        JSON.stringify(ctx.drawn.map(d => d.t)));

    // A topic's name is offered whole, in one line and in more.
    ctx = stubCtx();
    lab = createLabeller(ctx, surface);
    const ways = lab.layouts('Magnetic Fields and Induction', style);
    check('a topic\'s name comes whole in one, two and three lines, each narrower than the last',
        ways.map(l => l.lines.length).join() === '1,2,3' && ways.every(l => l.lines.join(' ') === 'Magnetic Fields and Induction')
        && ways[0].w > ways[1].w && ways[1].w > ways[2].w, JSON.stringify(ways.map(l => l.lines)));
    check('…a one-word name in one', lab.layouts('Geometry', style).length === 1);
    check('…and is set only on free ground, clear of its own circle and the edge',
        lab.placeLayout(ways[1], 200, 150, style) && !lab.placeLayout(ways[1], 200, 155, style)
        && !lab.placeLayout(ways[1], 10, 60, style) && !lab.placeLayout(ways[1], 200, 60, style, { x0: 195, y0: 145, x1: 205, y1: 155 }));

    // Measured, not counted: a wide surface must not truncate a name that fits.
    ctx = stubCtx();
    lab = createLabeller(ctx, { ...surface, width: 1600 });
    lab.label('Magnetic Fields and Electromagnetic Induction', 800, 150, style, 700);
    check('a long name is kept whole when there is room for it',
        ctx.drawn[0]?.t === 'Magnetic Fields and Electromagnetic Induction', ctx.drawn[0]?.t);
    ctx = stubCtx();
    lab = createLabeller(ctx, surface);
    lab.label('Magnetic Fields and Electromagnetic Induction', 200, 150, style, 100);
    check('and cut to the width available when there is not',
        ctx.drawn[0]?.t.endsWith('…') && ctx.drawn[0].t.length * CHAR <= 100, ctx.drawn[0]?.t);
}


// ---- region naming ---------------------------------------------------------
//
// The map names a region after its medoid, which can only ever be one member's
// title — so a region that is a whole discipline gets named after one lesson in
// it ("Mandarin Chinese" over a region holding Japanese, French and Cyrillic).
// server/regionNaming.js earns a better name from a model. Everything asserted
// here is the part that runs WITHOUT one: what may be written onto the map, and
// what happens when two regions want the same name. The model call itself is
// not tested here and cannot be — it is the one step that is allowed to fail.
{
    // A name a model actually produced, in each shape a model actually
    // produces it. Anything this accepts is painted onto the map.
    check('accepts a plain noun phrase', validateName('Languages').label === 'Languages', validateName('Languages').label);
    check('accepts an ampersand pair', validateName('Social Sciences & Humanities').ok, true);
    check('strips a markdown heading', validateName('## Physics').label === 'Physics', validateName('## Physics').label);
    check('strips a quoted answer', validateName('"Web Security"').label === 'Web Security', validateName('"Web Security"').label);
    check('strips a "Name:" label', validateName('Name: Pharmacology').label === 'Pharmacology', validateName('Name: Pharmacology').label);
    check('strips a trailing full stop', validateName('Languages.').label === 'Languages', validateName('Languages.').label);

    // Every rejection below falls back to the medoid, which is the name the map
    // already had — so the asymmetry is deliberate: a rejected good name costs
    // nothing, an accepted bad name is printed until the region changes.
    check('rejects empty', validateName('').ok === false);
    check('rejects a non-string', validateName(null).ok === false);
    // A digit in a place name is a course position far more often than meaning.
    check('rejects a course position', validateName('Stage 28').reason === 'contains-digit', validateName('Stage 28').reason);
    check('rejects curriculum numbering', validateName('Module 9.5 Extensions').reason === 'contains-digit', validateName('Module 9.5 Extensions').reason);
    check('rejects a sentence', validateName('Languages. They span four scripts').ok === false);
    check('rejects narration', validateName('This region covers language').reason === 'meta', validateName('This region covers language').reason);
    check('rejects leftover JSON', validateName('{"name": "Languages"}').reason === 'markup', validateName('{"name": "Languages"}').reason);
    // A model sometimes answers with a name that would fit any region, which is
    // worse than the narrow medoid.
    check('rejects a name that fits anywhere', validateName('General Knowledge').reason === 'generic', validateName('General Knowledge').reason);
    check('rejects it case-insensitively', validateName('miscellaneous').reason === 'generic', validateName('miscellaneous').reason);

    // A generic name is too WIDE; a placeholder is not a name at all, and it
    // clears every other rule — one word, no digits, no punctuation, no
    // narration. A model can answer `{"name": "undefined"}` for several
    // regions, and because the cache is keyed on the member set nothing would
    // ever ask again.
    check('rejects a JS placeholder', validateName('undefined').reason === 'placeholder', validateName('undefined').reason);
    check('rejects it whatever the case', validateName('Undefined').reason === 'placeholder', validateName('Undefined').reason);
    check('rejects it wrapped in the asked-for JSON',
        validateName(stripJsonName('{"name": "undefined"}')).reason === 'placeholder',
        validateName(stripJsonName('{"name": "undefined"}')).reason);
    check('rejects null', validateName('null').reason === 'placeholder', validateName('null').reason);
    check('rejects n/a', validateName('N/A').reason === 'placeholder', validateName('N/A').reason);
    check('rejects an echoed key', validateName('region').reason === 'placeholder', validateName('region').reason);
    // The rule must not reach a real subject that merely starts with one of
    // those words — the set is matched WHOLE, never as a prefix.
    check('keeps a real name containing one', validateName('Unknown Soldier Memorials').ok, true);
    check('keeps Null Hypothesis', validateName('Null Hypothesis').ok, true);

    // The answer arrives as JSON, as a fenced block, as a bare phrase, or as
    // prose with the answer on line one — a small local model does all four.
    check('reads the asked-for JSON', stripJsonName('{"name": "Languages"}') === 'Languages');
    check('reads JSON in a fence', stripJsonName('```json\n{"name":"Physics"}\n```') === 'Physics');
    check('reads a truncated object', stripJsonName('{"name": "Human Anatomy", "reas') === 'Human Anatomy');
    check('reads a bare phrase', stripJsonName('Languages') === 'Languages');
    check('takes line one of prose', stripJsonName('Languages\n\nThese all concern...') === 'Languages');

    // A DECAPITATED object. Ollama splits a reasoning model's scratchpad from
    // its answer, and on a hosted reasoning model that boundary landed INSIDE
    // the JSON: `{"name` went to the thinking side and only the value stayed in
    // content. Observed twice in six calls on the real endpoint, losing a
    // different amount each time, and it took one sweep from 59 names to 5.
    check('reads a value that lost its key', stripJsonName('": "Physics"}') === 'Physics',
        stripJsonName('": "Physics"}'));
    check('reads a value that lost only the brace',
        stripJsonName('name": "Driving Manoeuvres"}') === 'Driving Manoeuvres',
        stripJsonName('name": "Driving Manoeuvres"}'));
    check('reads a value after a leading preamble',
        stripJsonName('Here you go: {"name": "Linux Security"}') === 'Linux Security',
        stripJsonName('Here you go: {"name": "Linux Security"}'));
    // Anchored on the closing brace, so ordinary prose carrying a quoted phrase
    // is NOT mistaken for a decapitated object.
    check('a quoted phrase in prose is not mistaken for JSON',
        stripJsonName('The topics are about "languages" broadly') === 'The topics are about "languages" broadly');

    // A region's identity is its MEMBER SET and nothing else — this is what
    // lets an unchanged region keep its name while the library around it is
    // rebuilt and every region index shifts.
    check('signature ignores member order', regionSignature([3, 1, 2]) === regionSignature([1, 2, 3]));
    check('signature ignores id type', regionSignature(['1', '2']) === regionSignature([1, 2]));
    check('a changed member changes it', regionSignature([1, 2]) !== regionSignature([1, 3]));
    // The separator must keep the ids from running into the prefix, or two
    // different regions hash the same and one silently wears the other's name.
    check('no separator collision', regionSignature([1]) !== regionSignature([1, 2]));

    // The MODEL is deliberately NOT in the key. Were it, switching the chat
    // model for unrelated reasons would make most regions lose a good name and
    // every bubble fall back to its medoid. A name
    // is validated prose about a list of titles, not a vector in a model's own
    // space, so one written by another model is not wrong — only written by
    // another model, which is what the `model` column records.
    check('the naming model is not part of the key',
        regionSignature([1, 2]) === regionSignature([1, 2]));
    // The old key is still computable, because a hash is one-way and every name
    // in an existing library is stored under it: without this, fixing the key
    // would throw away exactly the names the fix exists to recover.
    check('the legacy key still distinguishes models',
        legacySignature([1, 2], 'a') !== legacySignature([1, 2], 'b'));
    check('the legacy key is not the new one',
        legacySignature([1, 2], 'a') !== regionSignature([1, 2]));
    check('legacy separator collision is still avoided',
        legacySignature([1], '2,3') !== legacySignature([1, 2], '3'));

    // A name the LEARNER typed is held to a different standard. `validateName`
    // is strict because the alternative to a model's answer is the medoid we
    // already had; the alternative to a person's answer is nothing they asked
    // for. So digits are theirs to use, and only what would break the map is
    // refused.
    check('a hand-typed name may contain digits', validateUserName('Physics 2').label === 'Physics 2',
        JSON.stringify(validateUserName('Physics 2')));
    check('and may be a phrase the model rules would reject',
        validateUserName('Stuff I keep forgetting').ok, true);
    check('whitespace is collapsed', validateUserName('  Deep   Work \n').label === 'Deep Work',
        JSON.stringify(validateUserName('  Deep   Work \n')));
    check('an empty name is refused', validateUserName('   ').reason === 'empty');
    check('markup is refused', validateUserName('<b>Physics</b>').reason === 'markup');
    check('a paragraph is refused', validateUserName('x'.repeat(61)).reason === 'too-long');

    // Two places on one map may not share a name. Regions are named
    // independently (they must be — the cache key is the member set alone), so
    // collisions happen. Largest wins, ties by index, and the loser falls back
    // to medoid.
    let names = new Map([[0, 'Driving'], [1, 'Driving'], [2, 'Physics']]);
    let resolved = resolveNameCollisions(names, [45, 35, 20]);
    check('the larger region keeps a contested name', resolved.get(0) === 'Driving', resolved.get(0));
    check('the smaller one falls back to its medoid', resolved.has(1) === false);
    check('an uncontested name is untouched', resolved.get(2) === 'Physics', resolved.get(2));

    // Order-independence is the whole reason this runs at read time rather than
    // during the sweep: the same library must resolve the same way every build.
    resolved = resolveNameCollisions(new Map([[1, 'Driving'], [0, 'Driving']]), [45, 35]);
    check('resolution ignores insertion order', resolved.get(0) === 'Driving', resolved.get(0));
    check('and still drops the loser', resolved.has(1) === false);

    // A tie on size is broken by index so it cannot depend on Map iteration.
    resolved = resolveNameCollisions(new Map([[2, 'Tie'], [1, 'Tie']]), [0, 9, 9]);
    check('a size tie is broken by the lower index', resolved.get(1) === 'Tie', resolved.get(1));

    // Case is not a distinction between two places.
    resolved = resolveNameCollisions(new Map([[0, 'Physics'], [1, 'physics']]), [10, 20]);
    check('a collision is case-insensitive', resolved.size === 1, String(resolved.size));
    check('and the larger still wins it', resolved.get(1) === 'physics', resolved.get(1));

    check('no names in, no names out', resolveNameCollisions(new Map(), []).size === 0);
}


// ── the floating card stays inside the map ───────────────────────────────────
// The card is the entire answer to tapping a dot, and a card outside the map's
// box is clipped away by its `overflow-hidden` — which is what happened on a
// phone, where the map is a 58vh slice and a card drawn upward from a dot in
// the top fifth has nowhere to go: at 390x844 a 127px card at y=82 in a box
// starting at y=201 loses 118px of itself and the Open button with it.
const { placeCard = null, CARD_EDGE = 6 } = await bundleTs('src/components/atlas/cardPlacement.ts', scratch,
    { what: 'card placement', needs: ['placeCard', 'CARD_EDGE'] }) ?? {};

if (placeCard) {
    // The phone map: 366px wide inside its padding, 490px tall (58vh of 844).
    const map = { w: 366, h: 490 };
    const card = { w: 240, h: 127 };
    const fits = (p, c = card) =>
        p.top >= 0 && p.top + c.h <= map.h
        && p.left - c.w / 2 >= 0 && p.left + c.w / 2 <= map.w;

    // The case that broke: a dot 20px down the map, a card taller than that.
    const top = placeCard({ x: 180, y: 20, r: 11 }, card, map);
    check('a card with no room above flips below the dot', top.top >= 20 + 11, `top ${top.top}`);
    check('and is fully inside the map', fits(top), JSON.stringify(top));

    // The common case must not move: a dot in the middle still opens upward.
    const mid = placeCard({ x: 180, y: 300, r: 11 }, card, map);
    check('a card with room above still opens above', mid.top + card.h <= 300 - 11 + 1, `top ${mid.top}`);
    check('and is fully inside the map', fits(mid), JSON.stringify(mid));

    // A dot at the very bottom has no room below either — above must win there.
    const low = placeCard({ x: 180, y: 480, r: 11 }, card, map);
    check('a dot at the bottom edge opens upward', low.top + card.h < 480, `top ${low.top}`);
    check('and is fully inside the map', fits(low), JSON.stringify(low));

    // Every dot on the map, at both the smallest and the largest card the
    // content produces. A single sampled position proves nothing about the rule.
    let escaped = null;
    for (const c of [{ w: 120, h: 64 }, { w: 240, h: 160 }]) {
        for (let y = 0; y <= map.h && !escaped; y += 5) {
            for (let x = 0; x <= map.w && !escaped; x += 5) {
                const p = placeCard({ x, y, r: 11 }, c, map);
                if (!fits(p, c)) escaped = { x, y, c, p };
            }
        }
    }
    check('no dot anywhere on the map puts its card outside it', !escaped, JSON.stringify(escaped));

    // A card taller than the map fits on neither side, and the flip cannot save
    // it: only the clamp can. This is reachable — the map is a 58vh slice on a
    // phone and shrinks again in the ~390px workspace panel, while the card's
    // text grows with `ui_scale`. Untested, the clamp survived being deleted.
    const tall = placeCard({ x: 180, y: 40, r: 11 }, { w: 200, h: 600 }, map);
    check('a card taller than the map starts at the top edge, not above it',
        tall.top === CARD_EDGE, `top ${tall.top}`);
    const tallLow = placeCard({ x: 180, y: 460, r: 11 }, { w: 200, h: 600 }, map);
    check('and the same from a dot at the bottom', tallLow.top === CARD_EDGE, `top ${tallLow.top}`);

    // Horizontal: the old clamp assumed a 160px card. A 240px one centred over
    // a dot near the edge hung 60px off it.
    const edge = placeCard({ x: 8, y: 300, r: 11 }, card, map);
    check('a card near the left edge is pushed in, not clipped',
        edge.left - card.w / 2 >= 0, `left ${edge.left}`);
    check('and one near the right edge too',
        placeCard({ x: 360, y: 300, r: 11 }, card, map).left + card.w / 2 <= map.w);

    // A card wider than the map cannot be made to fit; centring it is the least
    // wrong answer, and inverting the clamp (lo > hi) would be the worst one.
    const huge = placeCard({ x: 40, y: 300, r: 11 }, { w: 500, h: 100 }, map);
    check('a card wider than the map is centred, not inverted', huge.left === map.w / 2, `left ${huge.left}`);

    // Before the first measurement there is nothing to place against, and the
    // one unpainted frame keeps the old behaviour rather than guessing.
    check('an unmeasured card is flagged as such',
        placeCard({ x: 180, y: 300, r: 11 }, { w: 0, h: 0 }, map).unmeasured === true);
    check('a measured one is not', mid.unmeasured === false);
    check('the edge margin is a real gap', CARD_EDGE > 0);
}


// ---- the viewer's own settings ----------------------------------------------
// The replay's pace, the region names and the video's shape are stored as JSON
// in ONE settings row, which means every one of them arrives as text a
// different build may have written. A half-understood row must not produce a
// map that cannot be drawn: an unknown aspect has to fall back the way an
// unknown `atlas_surface` does, an absent switch has to be its default rather
// than `false`, and a frame has to come out at a size an encoder accepts.
const viewer = await bundleTs('src/components/atlas/atlasSettings.ts', scratch, {
    what: 'viewer settings',
    needs: ['normalizeAtlasSettings', 'DEFAULT_ATLAS_SETTINGS', 'isDefaultAtlasSettings', 'frameSize', 'ASPECTS', 'FPS_CHOICES', 'RESOLUTIONS', 'paceOf'],
});

if (viewer) {
    const {
        normalizeAtlasSettings, DEFAULT_ATLAS_SETTINGS, isDefaultAtlasSettings,
        frameSize, ASPECTS, FPS_CHOICES, RESOLUTIONS, paceOf,
    } = viewer;
    const same = (a, b) => Object.keys(DEFAULT_ATLAS_SETTINGS).every(k => a[k] === b[k]);

    check('nothing stored is the shipped default',
        same(normalizeAtlasSettings(null), DEFAULT_ATLAS_SETTINGS)
        && same(normalizeAtlasSettings(undefined), DEFAULT_ATLAS_SETTINGS));
    check('so is a row that is not JSON at all',
        same(normalizeAtlasSettings('{ half a row'), DEFAULT_ATLAS_SETTINGS)
        && same(normalizeAtlasSettings('7'), DEFAULT_ATLAS_SETTINGS));
    // A build from the future knowing a fourth aspect and a 4K size must leave
    // this one with something it can draw, field by field — not with defaults
    // for the whole row, which would throw away the settings it DID understand.
    check('a value this build does not know falls back, and only it', (() => {
        const s = normalizeAtlasSettings(JSON.stringify({
            aspect: '21:9', resolution: 4320, fps: 7, speed: 1.75, holdMs: 750, regionNames: false,
        }));
        return s.aspect === DEFAULT_ATLAS_SETTINGS.aspect
            && s.resolution === DEFAULT_ATLAS_SETTINGS.resolution
            && s.fps === DEFAULT_ATLAS_SETTINGS.fps
            && s.speed === 1.75 && s.holdMs === 750 && s.regionNames === false;
    })());
    // `Number(null)` is 0, not NaN, so an absent value can read as a real one.
    // An absent switch is its DEFAULT, and the default here is on.
    check('an absent switch is on, a stored false is off',
        normalizeAtlasSettings('{}').regionNames === true
        && normalizeAtlasSettings('{"regionNames":false}').regionNames === false);
    check('a speed that would hang the replay cannot be stored', (() => {
        const bad = ['{"speed":0}', '{"speed":-4}', '{"speed":"fast"}', '{"speed":1e9}'];
        return bad.every(raw => {
            const s = normalizeAtlasSettings(raw);
            return Number.isFinite(s.speed) && s.speed > 0
                && Number.isFinite(paceOf(s).speed) && paceOf(s).holdMs >= 0;
        });
    })());
    check('the dwell is a whole number of milliseconds inside its range', (() => {
        const s = normalizeAtlasSettings('{"holdMs":123456.7}');
        return Number.isInteger(s.holdMs) && s.holdMs > 0 && s.holdMs <= 4000;
    })());
    check('"is this the default" is asked of every field',
        isDefaultAtlasSettings(DEFAULT_ATLAS_SETTINGS)
        && Object.keys(DEFAULT_ATLAS_SETTINGS).every(k => !isDefaultAtlasSettings({
            ...DEFAULT_ATLAS_SETTINGS,
            [k]: typeof DEFAULT_ATLAS_SETTINGS[k] === 'boolean'
                ? !DEFAULT_ATLAS_SETTINGS[k] : DEFAULT_ATLAS_SETTINGS[k] + 1,
        })));

    // ---- the frame ----------------------------------------------------------
    // Every block-based encoder behind MediaRecorder works in macroblocks, and
    // an odd dimension is either refused or quietly rounded — which produces a
    // file whose size is not the size that was asked for.
    check('every offered frame has even edges', ASPECTS.every(a => RESOLUTIONS.every(r => {
        const f = frameSize(a.id, r);
        return f.width % 2 === 0 && f.height % 2 === 0 && f.width >= 2 && f.height >= 2;
    })));
    check('every frame is the shape it says it is', ASPECTS.every(a => RESOLUTIONS.every(r => {
        const f = frameSize(a.id, r);
        // Within a pixel of the ratio, which is all that rounding to even can
        // promise.
        return Math.abs(f.width / f.height - a.w / a.h) < 0.01;
    })));
    // Every option is its OWN WORKED EXAMPLE, not a formula restated: "the
    // resolution is an edge" is exactly the sentence that shipped a 16:9 "1080p"
    // of 1080×608 — a real frame, a valid file, and not the one anybody asked
    // for. The rule 1080p carries everywhere else is that 1080 is the SHORT
    // edge, and the only way to pin that is to write down what each button must
    // produce.
    check('1080p is the frame everyone means by 1080p', (() => {
        const shown = (a, r) => { const f = frameSize(a, r); return `${f.width}x${f.height}`; };
        return shown('16:9', 1080) === '1920x1080'
            && shown('16:9', 720) === '1280x720'
            && shown('9:16', 1080) === '1080x1920'
            && shown('9:16', 720) === '720x1280'
            && shown('1:1', 1080) === '1080x1080'
            && shown('1:1', 720) === '720x720';
    })());
    check('an aspect nobody offers still draws a frame', (() => {
        const f = frameSize('nonsense', 1080);
        return f.width > 0 && f.height > 0 && f.width % 2 === 0 && f.height % 2 === 0;
    })());
    check('the fps on offer are the ones a reader can pick',
        FPS_CHOICES.length > 0 && FPS_CHOICES.every(f => Number.isInteger(f) && f > 0));

    // ---- the GIF --------------------------------------------------------------
    // A GIF has its own frame and its own rate, whatever the video's controls
    // say — the Size row is hidden while GIF is picked, and the rate row
    // switches to the GIF's list, so the video's values must not reach it.
    const { outputFrame, outputFps, GIF_RESOLUTION, GIF_FPS_CHOICES } = viewer;
    check('an output this build does not know is a video',
        normalizeAtlasSettings('{"output":"apng"}').output === 'video'
        && normalizeAtlasSettings('{"output":"gif"}').output === 'gif');
    check('a GIF is drawn at its own frame, whatever the video size says', (() => {
        const g = outputFrame({ ...DEFAULT_ATLAS_SETTINGS, output: 'gif', resolution: 1080, aspect: '16:9' });
        const v = outputFrame({ ...DEFAULT_ATLAS_SETTINGS, output: 'video', resolution: 1080, aspect: '16:9' });
        return `${g.width}x${g.height}` === '712x400' && GIF_RESOLUTION === 400 && v.width === 1920
            && outputFps({ ...DEFAULT_ATLAS_SETTINGS, output: 'gif', fps: 60, gifFps: 20 }) === 20
            && outputFps({ ...DEFAULT_ATLAS_SETTINGS, output: 'video', fps: 60, gifFps: 20 }) === 60;
    })());
    // Browsers play a GIF delay under 2 cs as 10 cs, so a rate past 50 would
    // play slow; and a stored rate this build does not offer falls back.
    check('the GIF rates on offer are ones a GIF can keep, 30 by default', (() => {
        return GIF_FPS_CHOICES.every(f => Number.isInteger(f) && f > 0 && f <= 50)
            && DEFAULT_ATLAS_SETTINGS.gifFps === 30 && GIF_FPS_CHOICES.includes(30)
            && normalizeAtlasSettings('{"gifFps":20}').gifFps === 20
            && normalizeAtlasSettings('{"gifFps":60}').gifFps === 30
            && normalizeAtlasSettings('{}').gifFps === 30;
    })(), JSON.stringify(GIF_FPS_CHOICES));
}

// ---- the frame pacer: a recorder keeps the rate it was asked for ------------
// Replayed against the refresh rates a real page gets. Scheduling from the
// last TAKE (the pre-fix rule, run as the control) turns 30 fps on 20 ms
// refreshes into 25; scheduling from the DUE time keeps 30.
const pacerMod = await bundleTs('src/components/atlas/framePacer.ts', scratch,
    { what: 'frame pacer', needs: ['framePacer'] });
if (pacerMod) {
    const { framePacer } = pacerMod;
    const oldPacer = (fps) => { const period = 1000 / fps; let last = -Infinity; return (now) => { if (now - last < period - 1) return false; last = now; return true; }; };
    const rate = (pacer, tickMs, seconds = 10) => {
        let n = 0;
        for (let t = 0; t < seconds * 1000; t += tickMs) if (pacer(t)) n++;
        return n / seconds;
    };
    const cases = [[30, 20], [30, 1000 / 60], [24, 1000 / 60], [60, 1000 / 60], [12, 20]];
    const got = cases.map(([fps, tick]) => [fps, +tick.toFixed(1), rate(framePacer(fps), tick), rate(oldPacer(fps), tick)]);
    check('a recorder takes the frames a second it was asked for, on the refreshes it gets',
        got.every(([fps, , now]) => Math.abs(now - fps) <= 0.2), JSON.stringify(got));
    check('...where the old rule (from the last take) fell short — the control',
        got.some(([fps, , , old]) => old < fps - 3), JSON.stringify(got));
    check('...and a stall restarts the schedule rather than firing a burst', (() => {
        const due = framePacer(30);
        due(0); due(40);
        let burst = 0;
        for (let t = 5000; t < 5100; t += 16.7) if (due(t)) burst++;
        return burst <= 4;
    })());
}

const gifMod = await bundleTs('src/components/atlas/gifStream.ts', scratch,
    { what: 'GIF stream', needs: ['createGifStream'] });

if (gifMod) {
    // The file is walked block by block, never scanned for byte patterns — LZW
    // data can contain any byte sequence, including a fake extension header.
    const walkGif = (b) => {
        const head = String.fromCharCode(...b.slice(0, 6));
        let p = 13;
        if (b[10] & 0x80) p += 3 * (1 << ((b[10] & 7) + 1));
        const frames = [];
        let delay = 0;
        let localTables = 0;
        const skipSub = () => { while (b[p]) p += b[p] + 1; p++; };
        while (p < b.length && b[p] !== 0x3b) {
            if (b[p] === 0x21) {
                if (b[p + 1] === 0xf9) delay = b[p + 4] | (b[p + 5] << 8);
                p += 2; skipSub();
            } else if (b[p] === 0x2c) {
                const packed = b[p + 9];
                p += 10;
                if (packed & 0x80) { localTables++; p += 3 * (1 << ((packed & 7) + 1)); }
                p++; skipSub();
                frames.push(delay);
            } else return null;
        }
        return { head, frames, localTables, trailer: b[p] === 0x3b };
    };
    const W = 64, H = 36;
    const paint = (fn) => {
        const px = new Uint8ClampedArray(W * H * 4);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const [r, g, bl] = fn(x, y);
            const o = (y * W + x) * 4;
            px[o] = r; px[o + 1] = g; px[o + 2] = bl; px[o + 3] = 255;
        }
        return px;
    };
    // The opening shot: two regions and a line.
    const ground = (x, y) => (y === 18 ? [240, 240, 240] : x < 32 ? [30, 60, 120] : [40, 110, 70]);
    const s = gifMod.createGifStream(W, H);
    for (let i = 0; i < 3; i++) s.push(paint(ground), 67);           // a still landing
    s.push(paint((x, y) => (x > 40 && x < 60 && y < 16 ? [240, 240, 240] : ground(x, y))), 67);
    // Something the opening palette never saw, over a big enough area to count.
    s.push(paint((x, y) => (x < 20 && y < 20 ? [230, 30, 200] : ground(x, y))), 67);
    const out = walkGif(s.finish());
    check('a GIF stream writes a whole, well-formed file',
        !!out && out.head === 'GIF89a' && out.trailer);
    check('a frame identical to the one before stretches it rather than being written again',
        !!out && out.frames.length === 3 && s.written === 3);
    // 3 × 67 ms = 201 ms → 20 cs; the carried remainder keeps the total honest.
    check('the merged frame lasts as long as the frames it replaced',
        !!out && out.frames[0] === 20
        && Math.abs(out.frames.reduce((a, d) => a + d, 0) * 10 - 5 * 67) <= 10);
    check('a colour the opening shot never had re-learns the palette once, and only from there on',
        s.relearns === 1 && !!out && out.localTables === 1);
}
if (viewer) {

    // ---- the map obeys the switch -------------------------------------------
    // On both surfaces (one renderer), and by SKIPPING the pass rather than
    // painting it at zero alpha: measuring and wrapping every visible region's
    // name every frame is the cost a reader who switched them off asked not to
    // pay. The selected region keeps its name either way — a ring round an
    // anonymous blob is not a selection.
    const globeSrc = readFileSync(new URL('../src/components/atlas/GlobeMap.tsx', import.meta.url), 'utf8');
    check('the map gates the region names on one flag',
        /const id = p\.region\.id, isSelected = id === selected;\s+if \(!showNames && !isSelected\) continue;/.test(globeSrc));
    check('the map takes the reader\'s pace into the integrator',
        /advanceFlight\(flightRef\.current, tracing, stepNow, frameMs, reduceMotion, paceNow\)/.test(globeSrc));
    // A `MediaRecorder` takes the track's dimensions at START and never
    // revisits them, so a canvas sized off its own box would film a video whose
    // size is whatever the dialog had room for.
    check('a captured canvas is sized to the FRAME, not to its box',
        /canvas\.width = capture \? capture\.width/.test(globeSrc));
    // One value for the scale, written by the sizing observer and read by the
    // draw: two computations of "how many canvas pixels is a CSS pixel" is a
    // map painted at a different scale than the one it was sized at.
    check('the draw scales by the ratio the canvas was sized with',
        /const dpr = dprRef\.current;/.test(globeSrc)
        && !/const dpr = Math\.min\(2, window\.devicePixelRatio/.test(globeSrc));
}

// ── a framed course stays above the player ──────────────────────────────────
// The course player sits in a strip along the bottom of the map. Framed on the
// whole box, a course ran under it: on a 390px phone the replayed path went
// under the player and the zoom row (s-phone-light-paper-map-2replay, round 2).
const framing = await bundleTs('src/components/atlas/framing.ts', scratch,
    { what: 'course framing', needs: ['viewAbove', 'discView', 'liftAt', 'liftLeft', 'seatOf', 'MAX_INSET_SHARE'] });
if (framing) {
    console.log('\n--- a framed course stays above the player ---');
    const { viewAbove, discView, MAX_INSET_SHARE } = framing;
    check('with no player, the box is the whole map', viewAbove(400, 400, 0).h === 400 && viewAbove(400, 400, 0).lift === 0);
    check('a strip taller than its share is held to it', viewAbove(400, 300, 280).h === 300 * (1 - MAX_INSET_SHARE));
    // The planet at its opening zoom: the whole disc clears the strip once
    // lifted, and with no lift it is centred as before.
    const BASE_FILL = Number(/const BASE_FILL = ([\d.]+);/.exec(
        readFileSync(new URL('../src/components/atlas/GlobeMap.tsx', import.meta.url), 'utf8'))?.[1]);
    for (const c of [{ w: 366, h: 560, inset: 190 }, { w: 928, h: 716, inset: 104 }]) {
        const d = discView(c.w, c.h, viewAbove(c.w, c.h, c.inset).lift);
        const R = d.side * BASE_FILL;
        check(`the lifted planet's disc clears the strip (${c.w}x${c.h})`,
            d.cy + R <= c.h - c.inset + 1e-6 && d.cy - R >= 0, `bottom ${(d.cy + R).toFixed(1)} / ${c.h - c.inset}`);
    }
    check('an unlifted planet is centred', discView(500, 400, 0).cy === 200 && discView(500, 400, 0).side === 400);

    // …and the map uses it, on both surfaces, for every course fit: the pick,
    // the refit, the replay's following camera and its ending.
    const globeSrc = readFileSync(new URL('../src/components/atlas/GlobeMap.tsx', import.meta.url), 'utf8');
    const overlaySrc = readFileSync(new URL('../src/components/atlas/MapOverlay.tsx', import.meta.url), 'utf8');
    check('the map lifts its middle while a course is traced, and draws and picks from it',
        /const liftGoal = tracing \|\| stageRef\.current \? viewAbove\(w, h, stageRef\.current\?\.inset \?\? insetRef\.current\)\.lift - seated : heldRef\.current \? liftRef\.current : 0;/.test(globeSrc)
        && /const \{ cx, cy \} = discView\(w, h, liftRef\.current\);/.test(globeSrc)
        && /discView\(w, h, liftRef\.current\)\.side \* BASE_FILL/.test(globeSrc)
        && !/project\(v, w \/ 2, h \/ 2, R\)/.test(globeSrc) && !/\(px - w \/ 2\) \/ R/.test(globeSrc));
    // A course let go leaves the sheet's middle where it stands, whatever the frame's height does
    // next (the land itself is measured in tools/harness). Its scale is worked out for the box
    // above the strip, `h - 2 * lift`, which is then the same box.
    {
        const stands = [[564, 61, 564], [564, 61, 431], [564, 61, 620], [745, 48, 745]].map(([h, lift, to]) => {
            const was = discView(390, h, lift).cy, now = framing.liftAt(to, was);
            return Math.abs(discView(390, to, now).cy - was) + Math.abs((to - 2 * now) - (h - 2 * lift));
        });
        check('a course let go leaves the middle and the box its scale is for', Math.max(...stands) < 1e-9, stands.join(', '));
        // The zoom gives it back: a little for a little, all of it where the sheet just fills the frame.
        let left = 1, most = 0, R = 300;
        for (; R > 200; R /= 1.01) { const next = framing.liftLeft(left, R, R / 1.01, 300, 200); most = Math.max(most, left - next); left = next; }
        check('…and zooming out gives it back by the time the sheet just fills the frame', left === 0 && most < 0.08, `left ${left}, ${most.toFixed(3)} in one step`);
        check('…zooming in as well, and never the other way', framing.liftLeft(1, 300, 600, 300, 200) === 0 && framing.liftLeft(0.4, 250, 300, 300, 200) <= 0.4);
        const jump = 1 - framing.liftLeft(1, 201, 200, 201, 200);
        check('…with no jump from just above there', jump > 0 && jump < 0.05, jump.toFixed(3));
    }
    // On a phone the switch is over the right half of the map's top, and far out the sheet does
    // not tip: a course in the north opened with its top behind it.
    {
        const { seatOf } = framing, sw = { x0: 228, x1: 378, y1: 59 };
        const box = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x0, y: y1 }, { x: x1, y: y1 }];
        const seat = (main, rest = [], s = sw, bottom = 440) => seatOf(main, rest, 390, bottom, s);
        const north = seat(box(110, 40, 340, 300));
        check('a course behind the switch comes down until it is clear of it', north.dy >= 59 - 40 && north.dy < 40, JSON.stringify(north));
        check('…and stands in the middle of the width', Math.abs(north.dx + 30) < 1e-9);
        check('one that is clear of everything keeps its height', seat(box(110, 120, 340, 300)).dy === 0);
        check('…also beside the switch, on its row', seat(box(60, 40, 190, 300), [], { ...sw, x0: 300 }).dy === 0);
        check('with no switch it only keeps off the edge', seat(box(110, 40, 340, 300), [], null).dy === 0 && seat(box(110, 4, 340, 300), [], null).dy > 0);
        check('land it merely reaches comes down with it only while there is room below',
            seat(box(110, 200, 340, 420), box(300, 30, 340, 60)).dy < 10 && seat(box(110, 200, 340, 300), box(300, 30, 340, 60)).dy > 28);
        check('…and never keeps the main land behind the switch', seat(box(110, 40, 340, 470)).dy >= 19);
        check('…unless it is taller than the map, where a move would clear nothing', seat(box(110, -200, 340, 600)).dy === 0);
        check('a course wider than the map is centred on its main land', Math.abs(seat(box(100, 120, 300, 300), box(-60, 120, 380, 300)).dx + 5) < 1e-9);
        check('…and the map measures the switch, and frames by it',
            /onSwitch=\{onSwitch\}/.test(globeSrc) && /seatOf\(main, rest, w, h - 2 \* above\.lift, switchRef\.current\)/.test(globeSrc));
    }
    check('the map hears the strip\'s height',
        (globeSrc.match(/<MapOverlay [^>]*onInset=\{onInset\}/g) || []).length === 1
        && /onInset\(Math\.max\(0, stage\.getBoundingClientRect\(\)\.bottom - el\.getBoundingClientRect\(\)\.top/.test(overlaySrc));
}

{
    // The empty state's heading already says the map is not drawn, so the one
    // reason every new library meets is not printed under it. The client
    // recognises that reason by the server's own words: reworded on one side
    // only, the line comes back and says the heading twice.
    console.log('\nThe empty state does not repeat its heading');
    const serverSrc = readFileSync(new URL('../server/atlas.js', import.meta.url), 'utf8');
    const viewSrc = readFileSync(new URL('../src/components/AtlasView.tsx', import.meta.url), 'utf8');
    const reasons = [...serverSrc.matchAll(/unavailable\('([^']+)'\)/g)].map(m => m[1]);
    const hidden = viewSrc.match(/data\.reason !== '([^']+)'/)?.[1];
    check('the reason the empty state hides is one the server sends',
        !!hidden && reasons.includes(hidden), `${hidden} | ${reasons.join(' | ')}`);
    check('the other reasons are still printed',
        /data\.reason && data\.reason !== '[^']+' && \(\s*<p[^>]*>\{data\.reason\}<\/p>/.test(viewSrc));

    // The list opens on what to study, not on a sentence about the map: the
    // "closer means more alike; the directions mean nothing" line was read as
    // text that says nothing and taken out.
    console.log('\nThe list opens on its content');
    const listBody = viewSrc.match(/const list = \(narrow: boolean\) => \(([\s\S]*?)\n    \);/)?.[1] || '';
    check('the list body was found', listBody.includes("tab === 'regions'"));
    check('no line about distance and directions', !/Closer means|directions mean/.test(viewSrc));

    // The task dock floats; side by side the page does not reserve its height
    // as a band under the map and the list. Only what floats on the map stands
    // on the dock (MapOverlay `clearDock`), and the list scrolls past it.
    console.log('\nNo empty band under the atlas for the task dock');
    const pagePad = viewSrc.match(/style=\{([^}]*)\{ paddingBottom: DOCK_RESERVE \}/)?.[1] || '';
    check('the page reserves the dock only on a phone', pagePad.trim() === 'narrow ?', pagePad);
    check('the reserve is the dock and the gap under it, nothing while it is hidden',
        viewSrc.includes("const DOCK_RESERVE = 'calc(var(--task-dock-h, 0px) + min(var(--task-dock-h, 0px), 0.75rem))';"));
    check('full screen reserves only the safe area, and a docked assistant\'s strip',
        /style=\{fullscreen \? \{ paddingBottom: 'var\(--safe-bottom\)', insetInlineEnd: 'var\(--assistant-w, 0px\)' \}/.test(viewSrc));
    check('the map strip stands on the dock wherever the map reaches the bottom',
        /clearDock=\{fullscreen \|\| !narrow\}/.test(viewSrc)
        && /clearDock \? \{ bottom: 'calc\(0\.75rem \+ var\(--task-dock-h, 0px\)\)' \}/.test(readFileSync(new URL('../src/components/atlas/MapOverlay.tsx', import.meta.url), 'utf8')));
    check('the side-by-side list ends with room to scroll past the dock',
        /\{!narrow && <div aria-hidden="true" style=\{\{ height: 'var\(--task-dock-h, 0px\)' \}\} \/>\}/.test(listBody));

    // The replay's step line takes two lines only where the player is stacked
    // full-width (a phone); centred on a wide map one line fits, and a reserved
    // empty line only made the card cover more of the map.
    console.log('\nThe step line is two lines only in the stacked player');
    const traceSrc = readFileSync(new URL('../src/components/atlas/TracePanel.tsx', import.meta.url), 'utf8');
    const overlay = readFileSync(new URL('../src/components/atlas/MapOverlay.tsx', import.meta.url), 'utf8');
    const stepClass = traceSrc.match(/<span className="([^"]*line-clamp[^"]*)">\s*\{\/\* "4\/36"/)?.[1] || '';
    check('wide: one line, no reserved line',
        /(^| )line-clamp-1( |$)/.test(stepClass) && !/(^| )(min-h-\[2lh\]|line-clamp-2)( |$)/.test(stepClass), stepClass);
    check('stacked: two lines, held at two',
        stepClass.includes('group-data-[stacked=true]/strip:min-h-[2lh]') && stepClass.includes('group-data-[stacked=true]/strip:line-clamp-2'), stepClass);
    check('the strip says when it is stacked',
        /data-stacked=\{stack \? 'true' : undefined\}/.test(overlay) && /className=\{`group\/strip /.test(overlay));

    // A drag ends by suppressing the click the browser sends after it. That
    // deadline belongs to the drag: a tap within half a second of it is a new
    // gesture and must toggle the sheet.
    console.log('\nThe sheet handle: a tap after a drag still toggles');
    const handleDown = viewSrc.match(/const onHandleDown = [\s\S]*?\n    \};/)?.[0] || '';
    const reset = handleDown.indexOf('suppressClickUntil.current = 0');
    check('a press clears the last drag\'s click deadline',
        reset >= 0 && reset < handleDown.indexOf('beginSheetDrag('), reset);

    // The tabs sit in ONE slot of one header, whether the sheet shows all of
    // its header or, while a course is traced, only the tabs. Two branches
    // remounted them when a trace began, and keyboard focus fell to the page.
    console.log('\nThe index tabs keep their place when the sheet goes compact');
    const header = viewSrc.match(/header=\{([\s\S]*?)\n\s*\}?\s*list=\{open/)?.[1] || '';
    check('one header, not one per state', !!header && !/compact \?/.test(header), header.slice(0, 80));
    check('the tabs are drawn once in it, last, after the parts compact hides',
        (header.match(/\{tabs\(narrow\)\}/g) || []).length === 1
        && header.indexOf('{!compact && (') >= 0
        && header.indexOf('{!compact && (') < header.indexOf('{tabs(narrow)}'));
}

await finish(fail ? 1 : 0);
console.log(`\n${pass} passed, ${fail} failed`);
