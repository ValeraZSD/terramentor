// tools/lesson-record-gates.mjs — the lesson a learner was taught is a record.
//
// Run:  node tools/lesson-record-gates.mjs [--server <dir>]
//
// A topic's lesson parts lived only in `feed_items`, the teaching stream's
// cache: a table a sync never carries and a sweep may empty. They now have
// their own table, `lessons` (server/savedLessons.js), kept in step with the
// stream's rows and read by everything that shows a saved lesson. This
// asserts, on a scratch library across five processes (a restart is a second
// process opening the same file):
//
//   1. a library from before the table: its surviving lesson rows become
//      records at the next start, in order, word for word, with when each was
//      written and read, which model wrote it and its reported flag;
//   2. a second start adds nothing and loses nothing (same ids, same uuids);
//   3. sync classes the table as a record, and every row has its uuid;
//   4. the record outlives its cache row;
//   5. a part read, reported, or deleted unread reaches its record;
//   6. a deleted topic keeps its records until it is removed for good, and a
//      topic or course removed for good leaves none;
//   7. a course file (JSON or .studyvault, every option on) carries no lesson;
//   8. the Details row's numbers, and "the topic changed" after an Overview or
//      Material edit (and not after an edit undone);
//   9. a new version keeps exactly one earlier version, stamps the topic it
//      was written from, and clears "the topic changed";
//  10. a copy of the library folder holds the same records;
//  11. the copy the app takes before an upgrade comes back with its lessons,
//      under the same uuids;
//  12. a lesson kept only as records is written again on the press, and a new
//      part deleted before it was read gives its slot back to the old one;
//  13. a rebuild that fails puts the record and its ratings back as they were;
//  14. a rating (server/lessonRatings.js) is stored with its text, model and
//      time, changed and taken back, stays with the old text over two new
//      versions, comes back on Restore, and is in no course file.
//
// Expected texts are the fixture's literals, never read back through the code
// under test. A stub model on loopback writes the new versions (nothing billed,
// nothing leaves the machine). `--server <dir>` runs the same cases against
// another copy of server/ (the pre-change code, e.g. `git archive origin/main
// server src | tar -x -C temp/main`, then `--server temp/main/server`: the app
// reads src/utils from there, and finds node_modules up the tree); it is
// expected to FAIL.

import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const phase = argOf('--phase');
const serverDir = argOf('--server');
const B = serverDir
    ? pathToFileURL(resolve(serverDir) + '/').href
    : new URL('../server/', import.meta.url).href;

// ---- the processes ----------------------------------------------------------------------
if (!phase) {
    const scratch = mkdtempSync(join(tmpdir(), 'lesson-record-gates-'));
    const self = fileURLToPath(import.meta.url);
    const pass = serverDir ? ['--server', serverDir] : [];
    const envFor = (dbPath) => ({
        ...process.env, DB_PATH: dbPath, VAULT_ROOT: join(scratch, 'vault'), DATA_DIR: scratch, GATE_SCRATCH: scratch,
    });
    const run = (name, dbPath) => spawnSync(process.execPath, [self, '--phase', name, ...pass], { env: envFor(dbPath), stdio: 'inherit' }).status ?? 1;
    const main = join(scratch, 'test.db');
    let failed = 0;
    // The copies the app takes before a start that changes the schema.
    const snapshots = () => readdirSync(scratch).filter(f => f.startsWith('test.db.pre-') && f.endsWith('.bak'));
    try {
        if (run('seed', main) !== 0) { console.log('the fixture could not be written'); process.exit(1); }
        const before = new Set(snapshots());
        if (run('migrate', main) !== 0) failed++;
        const taken = snapshots().filter(f => !before.has(f));
        if (taken.length === 1) {
            mkdirSync(join(scratch, 'snapshot'), { recursive: true });
            copyFileSync(join(scratch, taken[0]), join(scratch, 'snapshot', 'test.db'));
        }
        if (run('check', main) !== 0) failed++;
        // A copy of the library folder, taken with the app stopped.
        mkdirSync(join(scratch, 'copy'), { recursive: true });
        copyFileSync(main, join(scratch, 'copy', 'test.db'));
        if (run('restore-copy', join(scratch, 'copy', 'test.db')) !== 0) failed++;
        if (taken.length === 1) {
            if (run('restore-snapshot', join(scratch, 'snapshot', 'test.db')) !== 0) failed++;
        } else {
            console.log(`\n11. the copy taken before the upgrade\n  FAIL  the start that added the table took one copy first — found ${JSON.stringify(taken)}`);
            failed++;
        }
        // tools/feed-regen.mjs purges a topic's stream and writes it again; a
        // rebuild that fails puts the rows back. Its model is a closed port, so
        // the rebuild fails on the first call.
        if (run('regen-before', main) !== 0) failed++;
        const regenNode = (() => { try { return JSON.parse(readFileSync(join(scratch, 'regen-before.json'), 'utf8')).node; } catch { return null; } })();
        const regen = spawnSync(process.execPath, [join(dirname(self), 'feed-regen.mjs'), String(regenNode)], {
            env: { ...envFor(main), AI_PROVIDER: 'openai', AI_BASE_URL: 'http://127.0.0.1:9/v1', AI_MODEL: 'stub-model', AI_API_KEY: 'stub-key',
                TMP: scratch, TEMP: scratch, TMPDIR: scratch },
            encoding: 'utf8', timeout: 120000,
        });
        writeFileSync(join(scratch, 'regen.log'), `${regen.stdout || ''}${regen.stderr || ''}${regen.error ? regen.error.message : ''}`);
        if (run('regen-after', main) !== 0) failed++;
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
    console.log(failed ? `\nlesson-record gates: ${failed} phase(s) failed` : '\nlesson-record gates: all phases passed');
    process.exit(failed ? 1 : 0);
}

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 500)}` : ''}`); }
};
const finish = () => {
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 20000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (fn()) return true;
        await sleep(50);
    }
    return !!fn();
}
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const scratch = process.env.GATE_SCRATCH;
// A red run reports instead of stopping at the first missing file or table.
const readJson = (name) => { try { return json(readFileSync(join(scratch, name), 'utf8')); } catch { return null; } };
const countOf = (db, sql, ...args) => { try { return db.prepare(sql).get(...args).c; } catch (e) { return `error: ${e.message}`; } };

// ---- the fixture: literal texts ---------------------------------------------------------
const COURSE = 'Light gate course';
const OTHER = 'Optics extra gate course';
const T = {
    A: 'Reflection',   // finished: two parts read, a Material note under it
    B: 'Refraction',   // open: part 1 read, 2 and 3 written, 4 reported
    C: 'Lenses',       // skipped: one part read, written before provenance had its own fields
    E: 'Colour',       // finished, nothing saved
    P: 'Prisms',       // finished: one part read, written with no model named
    X: 'Mirrors',      // the other course: finished, one part read
    D: 'Diffraction',  // finished, one part read, deleted when the table came
};
const NOTE = 'Reflection notes';
const OVERVIEW = (title) => `Overview of ${title.toLowerCase()}: what it is and why it matters.`;
const MATERIAL = 'Material on reflection: the angle in equals the angle out.';
const A1 = 'PART-A1 Light bounces off a mirror at the same angle it arrives.';
const A2 = 'PART-A2 A flat mirror shows an image as far behind it as the object is in front.';
const B1 = 'PART-B1 Light bends when it passes from air into water.';
const B2 = 'PART-B2 The bend is larger when the speeds differ more.';
const B3 = 'PART-B3 A straw in a glass looks broken at the surface.';
const B4 = 'PART-B4 A reported part, closed with its flag.';
const C1 = 'PART-C1 A convex lens brings light to a focus.';
const P1 = 'PART-P1 A prism splits white light into colours.';
const X1 = 'PART-X1 A curved mirror can make an image larger.';
const X_STRAY = 'PART-XS A row off the layout that shares part 1.';
const P0 = 'PART-P0 A prism bends each colour by a different amount.';
const D1 = 'PART-D1 Waves spread out after passing through a narrow gap.';
const P0_READ = '2026-11-12T08:00:00.000Z';
const P0_REPLACED = '2026-11-18T08:30:00.000Z';
const MIGRATED = 11;  // the records the first start makes: every part, and P's earlier version
const WRITTEN = '2026-11-18 09:00:00';           // feed_items.created_at, as its DEFAULT writes it
const WRITTEN_ISO = '2026-11-18T09:00:00.000Z';
const READ_AT = '2026-11-20T10:00:00.000Z';
const GATE_MODEL = { provider: 'gate-provider', model: 'gate-model' };
const STUB_V1 = 'Light that meets a mirror leaves it at the same angle it arrived at, measured from the line square to the mirror. '
    + 'That is why a ball bounced off a wall at a slant comes back on the other side at the same slant, and why you can see round a corner with a mirror. '
    + 'A flat mirror makes an image that looks as far behind the glass as the object stands in front of it, the same size and the same way up.';
const STUB_V2 = STUB_V1.replace('a ball bounced off a wall', 'a snooker ball played against a cushion');
const ALL_TEXTS = [A1, A2, B1, B2, B3, B4, C1, P1, X1, X_STRAY, P0, D1];

const lessonRows = (db) => {
    try {
        return db.prepare(`SELECT id, uuid, node_id, part_index, part_count, part_title, content, meta, generated_by, source_hash,
            read_at, reported, created_at, superseded_at FROM lessons ORDER BY node_id, part_index, id`).all();
    } catch { return null; }
};
const brief = (rows) => JSON.stringify((rows || []).map(r => [r.node_id, r.part_index, r.content?.slice(0, 8), r.read_at, r.reported, r.superseded_at ? 'old' : 'now']));

if (phase === 'seed') {
    const { default: db } = await import(`${B}database.js`);
    if (db.name !== process.env.DB_PATH) { console.log(`refusing to run: the database is ${db.name}`); process.exit(1); }
    const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    setSetting.run('ai_enabled', 'false');
    setSetting.run('time_zone', 'UTC');

    const { createApp } = await import(`${B}app.js`);
    const server = createServer(createApp());
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const uuid = (n) => `00000000-0000-4000-a000-${String(n).padStart(12, '0')}`;
    const topic = (key, n, extra = {}) => ({ title: T[key], uuid: uuid(n), description: OVERVIEW(T[key]), ...extra });
    const install = async (file) => {
        const res = await fetch(`${base}/api/import`, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' }, body: JSON.stringify(file) });
        const body = await res.json().catch(() => ({}));
        if (res.status !== 200 || !body.id) { console.log(`install failed: ${res.status} ${JSON.stringify(body)}`); process.exit(1); }
        return body.id;
    };
    const pid = await install({
        exported_at: '2026-11-01T09:00:00.000Z',
        project: { name: COURSE, uuid: uuid(1), version: '1', description: 'How light travels' },
        nodes: [{ title: 'Unit 1', uuid: uuid(2), children: [
            topic('A', 10, { children: [{ title: NOTE, uuid: uuid(20), description: MATERIAL, is_note: true }] }),
            topic('B', 11), topic('C', 12), topic('E', 13), topic('P', 14), topic('D', 16),
        ] }],
    });
    const otherId = await install({
        exported_at: '2026-11-01T09:00:00.000Z',
        project: { name: OTHER, uuid: uuid(3), version: '1', description: 'More on mirrors' },
        nodes: [{ title: 'Unit 1', uuid: uuid(4), children: [topic('X', 15)] }],
    });
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    const { setProjectTeaches } = await import(`${B}nodeRole.js`);
    setProjectTeaches(pid, true);

    const id = (key) => db.prepare('SELECT id FROM nodes WHERE project_id IN (?, ?) AND title = ?').get(pid, otherId, T[key]).id;
    const plan = (key, titles) => db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'plan', 0, ?, '{}', 'internal')")
        .run(id(key), JSON.stringify({ parts: titles.map(title => ({ title, focus: title })) }));
    const part = (key, i, count, text, { read = true, reported = false, meta = {} } = {}) => db.prepare(`
        INSERT INTO feed_items (node_id, kind, seq, content, meta, status, consumed_at, result, created_at) VALUES (?, 'lesson', ?, ?, ?, ?, ?, ?, ?)
    `).run(id(key), i * 2 - 1, text, JSON.stringify({ partIndex: i, partCount: count, partTitle: `${T[key]} part ${i}`, ...meta }),
        read || reported ? 'consumed' : 'ready', read || reported ? READ_AT : null, reported ? JSON.stringify({ reported: 1 }) : null, WRITTEN);

    const sources = [{ n: 1, url: 'https://example.org/reflection' }];
    plan('A', ['Angles', 'Images']);
    part('A', 1, 2, A1, { meta: { ...GATE_MODEL, sources, cited: 1, audited: true } });
    part('A', 2, 2, A2, { meta: { ...GATE_MODEL, audited: true } });
    plan('B', ['Bending', 'Speeds', 'Seeing it', 'Reported']);
    part('B', 1, 4, B1, { meta: GATE_MODEL });
    part('B', 2, 4, B2, { read: false, meta: GATE_MODEL });
    part('B', 3, 4, B3, { read: false, meta: GATE_MODEL });
    part('B', 4, 4, B4, { reported: true, meta: GATE_MODEL });
    plan('C', ['Focus']);
    part('C', 1, 1, C1, { meta: { generated_by: 'gate-model' } });
    plan('P', ['Splitting']);
    // Written again before the table: its earlier version rides in its meta.
    part('P', 1, 1, P1, { meta: { previous: {
        content: P0, partTitle: `${T.P} part 1`, generatedBy: GATE_MODEL, status: 'consumed',
        readAt: P0_READ, result: null, writtenAt: '2026-11-10 09:00:00', replacedAt: P0_REPLACED,
    } } });
    plan('D', ['Gaps']);
    part('D', 1, 1, D1, { meta: GATE_MODEL });
    plan('X', ['Curved mirrors']);
    part('X', 1, 1, X1, { meta: GATE_MODEL });
    // A lesson row off the layout (seq 2 is part 1's question slot): it shares
    // part 1 with X1, and must not stop the move of every other part.
    db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'lesson', 2, ?, '{}', 'ready')").run(id('X'), X_STRAY);

    const close = db.prepare('UPDATE nodes SET status = ?, completed_at = ? WHERE id = ?');
    for (const key of ['A', 'E', 'P', 'X', 'D']) close.run('completed', READ_AT, id(key));
    // In Recently deleted when the app opens the library with the table.
    const { softDelete } = await import(`${B}softDelete.js`);
    softDelete('nodes', id('D'));
    close.run('skipped', READ_AT, id('C'));
    db.prepare("UPDATE nodes SET status = 'in_progress' WHERE id = ?").run(id('B'));

    // A library from before the table: only the stream's rows hold the lesson.
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('feed_items', 'lessons')").all()) {
        db.exec(`DROP TRIGGER "${name}"`);
    }
    db.exec('DROP TABLE IF EXISTS lessons');
    db.close();
    // A moment for the app's closing handles first: an exit while one is still
    // closing trips a libuv assertion on Windows.
    await sleep(300);
    process.exit(0);
}

// ---- every later phase opens the library ------------------------------------------------------
// The stub model, for the new versions in the check phase. Set before the app
// is imported, as the keep-read-lessons gate does.
const stageOf = (system) =>
    system.includes('curriculum designer') ? 'outline'
    : system.includes('writing ONE segment') ? 'lesson'
    : system.includes('You write ONE question that checks') ? 'question'
    : system.includes('checking a question before it is shown') ? 'verify'
    : system.includes('checking ONE segment of a lesson') ? 'audit'
    : 'other';
let lessonText = STUB_V1;
const calls = [];
const stub = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
        if (req.url.endsWith('/models')) {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
        }
        const body = json(raw || '{}') || {};
        const system = (body.messages || []).find(m => m.role === 'system')?.content || '';
        const stage = stageOf(system);
        calls.push(stage);
        const content = stage === 'lesson' ? lessonText
            : stage === 'audit' ? JSON.stringify({ verdict: 'ok', quote: '', reason: '' })
            : stage === 'outline' ? JSON.stringify({ parts: [{ title: 'Angles', focus: 'Angles' }, { title: 'Images', focus: 'Images' }] })
            : null;
        if (content == null) {
            res.writeHead(400, { 'content-type': 'application/json' });
            return res.end('{"error":{"message":"stub: not asked in this gate"}}');
        }
        if (body.stream) {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            return res.end();
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 20 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

const { default: db } = await import(`${B}database.js`);
if (db.name !== process.env.DB_PATH) { console.log(`refusing to run: the database is ${db.name}`); process.exit(1); }
const saved = await import(`${B}savedLessons.js`);
const nodeId = (key) => db.prepare('SELECT id FROM nodes WHERE title = ?').get(T[key])?.id;
const projectId = (name) => db.prepare('SELECT id FROM projects WHERE name = ?').get(name)?.id;
const N = Object.fromEntries(Object.keys(T).map(k => [k, nodeId(k)]));
const current = (rows, key) => (rows || []).filter(r => r.node_id === N[key] && !r.superseded_at);
const partsOf = (key) => { try { return saved.savedLessonParts(N[key]); } catch (e) { return { error: e.message }; } };
const texts = (parts) => Array.isArray(parts) ? parts.map(p => p.markdown) : parts;

if (phase === 'migrate') {
    console.log('\n1. a library from before the table: its lesson rows become records at the next start');
    const rows = lessonRows(db);
    ok('the table is there', Array.isArray(rows), 'no lessons table');
    const a = current(rows, 'A');
    ok('the finished topic\'s parts, in order, word for word', JSON.stringify(a.map(r => [r.part_index, r.content])) === JSON.stringify([[1, A1], [2, A2]]), brief(rows));
    ok('…each with when it was read and when it was written', a.length === 2 && a.every(r => r.read_at === READ_AT && r.created_at === WRITTEN_ISO),
        JSON.stringify(a.map(r => [r.read_at, r.created_at])));
    ok('…the model that wrote it', a.length === 2 && a.every(r => JSON.stringify(json(r.generated_by)) === JSON.stringify(GATE_MODEL)),
        JSON.stringify(a.map(r => r.generated_by)));
    ok('…and what it was written from and checked by (its sources, its audit)', json(a[0]?.meta)?.sources?.[0]?.url === 'https://example.org/reflection'
        && json(a[0]?.meta)?.audited === true, a[0]?.meta);
    ok('…titled and counted as in the outline', a.length === 2 && a.every(r => r.part_count === 2 && r.part_title === `${T.A} part ${r.part_index}`),
        JSON.stringify(a.map(r => [r.part_count, r.part_title])));
    ok('a part written before provenance had its own fields keeps the name it had', current(rows, 'C')[0]?.generated_by === 'gate-model',
        current(rows, 'C')[0]?.generated_by);
    ok('…and one with no model named stays unnamed', current(rows, 'P').length === 1 && current(rows, 'P')[0].generated_by === null,
        JSON.stringify(current(rows, 'P')));
    const b = current(rows, 'B');
    ok('an open topic: read and unread parts, and the reported one with its flag',
        JSON.stringify(b.map(r => [r.part_index, r.content, r.read_at, r.reported])) === JSON.stringify([[1, B1, READ_AT, 0], [2, B2, null, 0], [3, B3, null, 0], [4, B4, READ_AT, 1]]),
        brief(b));
    ok('the other course\'s part, and nothing for the topic with nothing saved', current(rows, 'X').length === 1 && current(rows, 'E').length === 0, brief(rows));
    ok('…a row off the layout in the same part neither stops the move nor takes the part',
        JSON.stringify(current(rows, 'X').map(r => [r.part_index, r.content])) === JSON.stringify([[1, X1]]), brief(current(rows, 'X')));
    const pOld = (rows || []).filter(r => r.node_id === N.P && r.superseded_at);
    ok('a part written again before the table: its earlier version is a record too, never shown',
        same(pOld.map(r => [r.part_index, r.content, r.read_at, r.created_at, r.superseded_at, json(r.generated_by)?.model]),
            [[1, P0, P0_READ, '2026-11-10T09:00:00.000Z', P0_REPLACED, 'gate-model']])
        && same(texts(partsOf('P')), [P1]), brief(pOld));
    ok('a topic in Recently deleted keeps its part, not stamped while it is deleted',
        current(rows, 'D').length === 1 && current(rows, 'D')[0].content === D1 && current(rows, 'D')[0].source_hash === null,
        JSON.stringify(current(rows, 'D')));
    ok('every record has its uuid', Array.isArray(rows) && rows.length === MIGRATED && rows.every(r => typeof r.uuid === 'string' && r.uuid.length === 36),
        JSON.stringify((rows || []).map(r => r.uuid)));
    ok('the saved lesson is read from the records', JSON.stringify(texts(partsOf('A'))) === JSON.stringify([A1, A2]), JSON.stringify(texts(partsOf('A'))));
    ok('…and a reported part is not one of them', JSON.stringify(texts(partsOf('B'))) === JSON.stringify([B1, B2, B3]), JSON.stringify(texts(partsOf('B'))));
    writeFileSync(join(scratch, 'migrated.json'), JSON.stringify(rows || []));
    db.close();
    await sleep(300);
    stub.close();
    finish();
}

const { createApp } = await import(`${B}app.js`);
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (method, path, body) => {
    const res = await fetch(`${base}${path}`, {
        method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => null), res };
};
const closeAll = async () => {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    stub.close();
    db.close();
    await sleep(300);
};
const KEYS = ['id', 'uuid', 'node_id', 'part_index', 'content', 'read_at', 'reported', 'created_at', 'superseded_at', 'generated_by'];
const pick = (rows) => (rows || []).map(r => Object.fromEntries(KEYS.map(k => [k, r[k]])));

if (phase === 'restore-copy') {
    console.log('\n10. a copy of the library folder holds the same lesson');
    const before = readJson('final.json');
    const rows = lessonRows(db);
    ok('every record, with its uuid, text and dates', Array.isArray(before) && before.length > 0 && same(pick(rows), pick(before)),
        `${brief(rows)} vs ${brief(before)}`);
    ok('the finished topic\'s saved lesson is the version written last', same(texts(partsOf('A')), [STUB_V2, STUB_V2]), JSON.stringify(texts(partsOf('A'))));
    ok('…and the skipped topic\'s as it was', same(texts(partsOf('C')), [C1]), JSON.stringify(texts(partsOf('C'))));
    const page = (await call('GET', `/api/feed?nodeId=${N.C}&limit=30`)).json || {};
    ok('…and its ratings', countOf(db, 'SELECT COUNT(*) AS c FROM lesson_ratings WHERE rating IS NOT NULL') === 3, `${countOf(db, 'SELECT COUNT(*) AS c FROM lesson_ratings WHERE rating IS NOT NULL')}`);
    ok('Study on it shows the part', (page.items || []).some(c => c.kind === 'lesson' && c.markdown === C1), JSON.stringify((page.items || []).map(c => c.kind)));
    await closeAll();
    finish();
}

if (phase === 'restore-snapshot') {
    console.log('\n11. the copy taken before the upgrade comes back with its lessons');
    const migrated = readJson('migrated.json') || [];
    const rows = lessonRows(db);
    ok('restored and started: the lesson as it was then', same(texts(partsOf('A')), [A1, A2]) && same(texts(partsOf('C')), [C1]),
        JSON.stringify([texts(partsOf('A')), texts(partsOf('C'))]));
    const named = (list) => Object.fromEntries((list || []).map(r => [`${r.node_id}:${r.part_index}:${r.superseded_at ? 'old' : 'now'}`, r.uuid]));
    ok('…each part under the same uuid the first copy gave it', migrated.length === MIGRATED && same(named(rows), named(migrated)),
        `${JSON.stringify(named(rows))} vs ${JSON.stringify(named(migrated))}`);
    await closeAll();
    finish();
}

if (phase === 'regen-before') {
    console.log('\n13. a rebuild by tools/feed-regen.mjs that fails puts the lesson record back as it was');
    const rows = (lessonRows(db) || []).filter(r => r.node_id === N.B);
    const feed = countOf(db, 'SELECT COUNT(*) AS c FROM feed_items WHERE node_id = ?', N.B);
    const rated = db.prepare('SELECT * FROM lesson_ratings ORDER BY id').all();
    writeFileSync(join(scratch, 'regen-before.json'), JSON.stringify({ node: N.B, rows, feed, rated }));
    ok('fixture: the open topic has parts in the record and rows in the stream', rows.length >= 2 && feed >= 3, `${brief(rows)} ${feed}`);
    await closeAll();
    finish();
}

if (phase === 'regen-after') {
    const before = readJson('regen-before.json') || {};
    let log = '';
    try { log = readFileSync(join(scratch, 'regen.log'), 'utf8'); } catch { /* reported below */ }
    const feed = countOf(db, 'SELECT COUNT(*) AS c FROM feed_items WHERE node_id = ?', N.B);
    ok('the rebuild failed, and the stream\'s rows came back', /FAILED/.test(log) && /restored/.test(log) && feed === before.feed,
        `${feed} vs ${before.feed}: ${log.slice(-400)}`);
    const rows = (lessonRows(db) || []).filter(r => r.node_id === N.B);
    ok('…and the lesson record with them: the same records, ids, uuids and dates, no part counted as written again',
        Array.isArray(before.rows) && before.rows.length > 0 && same(pick(rows), pick(before.rows)), `${brief(rows)} vs ${brief(before.rows)}`);
    const rated = db.prepare('SELECT * FROM lesson_ratings ORDER BY id').all();
    ok('…and the ratings, each still on its part', rated.some(r => r.node_id === N.B && r.lesson_id != null) && same(rated, before.rated), `${JSON.stringify(rated)} vs ${JSON.stringify(before.rated)}`);
    await closeAll();
    finish();
}

// ---- phase: check ---------------------------------------------------------------------------
const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
for (const [k, v] of [['ai_enabled', 'false'], ['ai_model', 'stub-model'], ['embedding_enabled', 'false'], ['feed_widgets', 'false'],
    ['feed_practice', 'false'], ['lesson_reads_links', 'false'], ['ui_language', 'en'], ['feed_prepare_check', 'false'], ['feed_prepare_cards', 'false']]) {
    setSetting.run(k, v);
}
const feedRow = (key, i) => db.prepare("SELECT * FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND seq = ?").get(N[key], i * 2 - 1);
const recordOf = (key, i) => current(lessonRows(db), key).find(r => r.part_index === i) || null;
const lessonInfo = async (key) => (await call('GET', `/api/feed/nodes/${N[key]}/lesson`)).json;
const revisitOf = async (key) => ((await call('GET', `/api/feed?nodeId=${N[key]}&limit=30`)).json?.items || []).find(c => c.kind === 'revisit' && c.nodeId === N[key]) || null;

const rate = (lessonId, rating) => call('PUT', `/api/feed/lessons/${lessonId}/rating`, { rating });
const ratings = (key) => { try { return db.prepare('SELECT * FROM lesson_ratings WHERE node_id = ? ORDER BY part_index, id').all(N[key]); } catch (e) { return [{ error: e.message }]; } };
const lessonCards = async (key) => ((await call('GET', `/api/feed?nodeId=${N[key]}&limit=30`)).json?.items || []).filter(c => c.kind === 'lesson' && c.nodeId === N[key]);

console.log('\n2. a second start adds nothing and loses nothing');
const migrated = readJson('migrated.json') || [];
ok('the same records, ids and uuids', migrated.length === MIGRATED && same(pick(lessonRows(db)), pick(migrated)), `${brief(lessonRows(db))} vs ${brief(migrated)}`);
ok('the finished topic\'s lesson, in order', same(texts(partsOf('A')), [A1, A2]), JSON.stringify(texts(partsOf('A'))));

console.log('\n3. sync carries the table as a record');
const sync = await import(`${B}syncTables.js`);
ok('lessons is a synced table, classed as content', sync.isSyncedTable('lessons') && sync.SYNC_TABLES.lessons?.class === 'content',
    JSON.stringify(sync.SYNC_TABLES.lessons));
ok('…named by uuid, made from its topic\'s uuid when it predates one', sync.UUID_TABLES.includes('lessons')
    && same(sync.SYNC_TABLES.lessons?.derive?.parents, [['node_id', 'nodes']]), JSON.stringify(sync.SYNC_TABLES.lessons?.derive));
ok('…and so are its ratings, each named by the part it rates', sync.SYNC_TABLES.lesson_ratings?.class === 'content' && same(sync.SYNC_TABLES.lesson_ratings?.sameAs, ['lesson_id', 'lessons']));
ok('…while the stream\'s cache stays unsynced', !sync.isSyncedTable('feed_items'));
ok('a new record gets a uuid of its own', (() => {
    try {
        const rowId = db.prepare("INSERT INTO lessons (node_id, part_index, content, created_at) VALUES (?, 9, 'probe', '2026-11-30T00:00:00.000Z')").run(N.E).lastInsertRowid;
        const u = db.prepare('SELECT uuid FROM lessons WHERE id = ?').get(rowId)?.uuid;
        db.prepare('DELETE FROM lessons WHERE id = ?').run(rowId);
        return typeof u === 'string' && u.length === 36;
    } catch { return false; }
})());

console.log('\n4. the record outlives its cache row');
db.prepare("DELETE FROM feed_items WHERE node_id = ? AND kind = 'lesson'").run(N.P);
ok('the read part\'s stream row gone, its record stays', current(lessonRows(db), 'P').length === 1, brief(lessonRows(db)));
const pPage = (await call('GET', `/api/feed?nodeId=${N.P}&limit=30`)).json || {};
const pCards = (pPage.items || []).filter(c => c.kind === 'lesson' && c.nodeId === N.P);
ok('Study on the topic still shows it, read-only', pCards.length === 1 && pCards[0].markdown === P1 && pCards[0].saved === true,
    JSON.stringify(pCards.map(c => [c.key, c.markdown?.slice(0, 10), c.saved])));
// A lesson row off the layout (seq 2, part 1's question slot) changes: it is
// not part 1, and part 1's record stays its own.
db.prepare("UPDATE feed_items SET content = ?, status = 'ready', consumed_at = NULL WHERE node_id = ? AND kind = 'lesson' AND seq = 2")
    .run('PART-XS changed after the move.', N.X);
ok('a lesson row off the layout, changed: part 1 keeps its own text and when it was read',
    same(current(lessonRows(db), 'X').map(r => [r.part_index, r.content, r.read_at]), [[1, X1, READ_AT]]), brief(current(lessonRows(db), 'X')));

console.log('\n5. a part read, reported or deleted unread reaches its record');
const consumed = await call('POST', '/api/feed/consume', { key: `lesson-${feedRow('B', 2)?.id}`, kind: 'lesson', feedItemId: feedRow('B', 2)?.id, attemptId: 'gate-read-b2' });
ok('read: its record says when', consumed.status === 200 && typeof recordOf('B', 2)?.read_at === 'string', JSON.stringify([consumed.status, recordOf('B', 2)]));
const filed = await call('POST', '/api/item-reports', { ref: `fi:${feedRow('B', 1)?.id}`, reason: 'unclear', note: 'The example skips a step.', surface: 'lesson' });
ok('reported: its record carries the flag', filed.status === 201 && recordOf('B', 1)?.reported === 1, JSON.stringify([filed.status, recordOf('B', 1)?.reported]));
ok('…and it leaves the saved lesson', same(texts(partsOf('B')), [B2, B3]), JSON.stringify(texts(partsOf('B'))));
const b3 = recordOf('B', 3);
const streamed = await lessonCards('B');
ok('a part not read yet comes with the record it shows, unrated', streamed.length === 1 && streamed[0].lessonId === b3?.id && streamed[0].rating === null && streamed[0].markdown === B3, JSON.stringify(streamed));
await rate(b3?.id, 'good');
ok('…rated before "Got it": the card says so, and the part is still unread', (await lessonCards('B'))[0]?.rating === 'good' && recordOf('B', 3)?.read_at === null, JSON.stringify(await lessonCards('B')));
await rate(b3?.id, null);
// Another copy wrote the part too, and its text took the place: this stream still shows the one it has.
db.prepare('UPDATE lessons SET superseded_at = ? WHERE id = ?').run(READ_AT, b3.id);
const b3Other = db.prepare("INSERT INTO lessons (node_id, part_index, content, created_at) VALUES (?, 3, 'Written on another copy.', ?)").run(N.B, READ_AT).lastInsertRowid;
const b3Shown = (await lessonCards('B'))[0];
db.prepare('DELETE FROM lessons WHERE id = ?').run(b3.id);
const b3Unkept = (await lessonCards('B'))[0];
db.prepare('DELETE FROM lessons WHERE id = ?').run(b3Other);
db.prepare('INSERT INTO lessons (id, uuid, node_id, part_index, content, created_at) VALUES (?, ?, ?, 3, ?, ?)').run(b3.id, b3.uuid, N.B, B3, b3.created_at);
ok('a card whose place holds another text is rated by the text it shows', b3Shown?.markdown === B3 && b3Shown.lessonId === b3.id, JSON.stringify([b3Shown?.lessonId, b3.id, b3Other]));
ok('…and asks for no rating when that text has no record', b3Unkept?.markdown === B3 && b3Unkept.lessonId === undefined, JSON.stringify(b3Unkept?.lessonId));
db.prepare("DELETE FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND seq = 5").run(N.B);
ok('a part deleted before it was read takes its record with it', recordOf('B', 3) == null && same(texts(partsOf('B')), [B2]),
    JSON.stringify([recordOf('B', 3), texts(partsOf('B'))]));

console.log('\n14. a rating is kept with the text it was given on');
const a1 = recordOf('A', 1);
const r1 = await rate(a1.id, 'good');
let ra = ratings('A');
ok('one tap: stored with the part, the model that wrote it and the time', r1.status === 200 && ra.length === 1 && ra[0].rating === 'good'
    && ra[0].lesson_id === a1.id && ra[0].part_index === 1 && same(json(ra[0].generated_by), GATE_MODEL)
    && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(ra[0].rated_at || ''), JSON.stringify([r1.status, r1.json, ra]));
ok('a part written with no model named: rated, still unnamed', (await rate(recordOf('P', 1).id, 'good')).status === 200 && ratings('P')[0]?.generated_by === null, JSON.stringify(ratings('P')));
const shownA = await lessonCards('A');
ok('the finished topic\'s cards carry it, on that part only', same(shownA.map(c => [c.lessonId, c.rating ?? null]), [[a1.id, 'good'], [recordOf('A', 2).id, null]]),
    JSON.stringify(shownA.map(c => [c.lessonId, c.rating])));
await rate(a1.id, 'not_good');
ok('the other tap changes it', ratings('A').length === 1 && ratings('A')[0].rating === 'not_good', JSON.stringify(ratings('A')));
await rate(a1.id, null);
ok('taken back: no rating, on the card either', ratings('A')[0]?.rating === null && (await lessonCards('A')).every(c => c.rating == null), JSON.stringify(ratings('A')));
ok('taking back what was never given stores nothing', (await rate(recordOf('A', 2).id, null)).status === 200 && ratings('A').length === 1, JSON.stringify(ratings('A')));
await rate(a1.id, 'good');
const evidence = () => countOf(db, 'SELECT (SELECT COUNT(*) FROM mastery_evidence) + (SELECT COUNT(*) FROM answer_log) + (SELECT COUNT(*) FROM item_reports) AS c');
const evidenceBefore = evidence();
await rate(recordOf('B', 2).id, 'not_good');
ok('no answer, no evidence and no report comes of it, and the part stays in the lesson', evidence() === evidenceBefore && same(texts(partsOf('B')), [B2]), `${evidenceBefore} ${evidence()}`);
ok('a word that is no rating is refused', (await rate(a1.id, 'great')).status === 400 && (await rate(a1.id, undefined)).status === 400 && ratings('A')[0].rating === 'good', JSON.stringify(ratings('A')));
ok('a part that is not there is not found', (await rate(999999, 'good')).status === 404 && (await rate('x', 'good')).status === 400);
const { topicsWithState } = await import(`${B}courseUpdate.js`);
const { hasTopicWork } = await import(`${B}topicWork.js`);
const probe = Number(db.prepare("INSERT INTO nodes (project_id, title, status) VALUES (?, 'Rated only', 'not_started')").run(projectId(COURSE)).lastInsertRowid);
const probePart = Number(db.prepare("INSERT INTO lessons (node_id, part_index, content, created_at) VALUES (?, 1, 'probe', '2026-11-30T00:00:00.000Z')").run(probe).lastInsertRowid);
const learners = () => [topicsWithState(projectId(COURSE)).has(probe), hasTopicWork(probe)];
const learnersBefore = learners();
await rate(probePart, 'good');
const learnersRated = learners();
await rate(probePart, null);
ok('a rated topic is the learner\'s: a course update does not remove it, nothing is nested under it; taken back, it is not',
    same([learnersBefore, learnersRated, learners()], [[false, false], [true, true], [false, false]]), JSON.stringify([learnersBefore, learnersRated, learners()]));
// A text that went and came back under its own name (another copy sent it again).
await rate(probePart, 'not_good');
const probeRow = db.prepare('SELECT * FROM lessons WHERE id = ?').get(probePart);
db.prepare('DELETE FROM lessons WHERE id = ?').run(probePart);
const backAgain = Number(db.prepare('INSERT INTO lessons (uuid, node_id, part_index, content, created_at) VALUES (?, ?, 1, ?, ?)').run(probeRow.uuid, probe, probeRow.content, probeRow.created_at).lastInsertRowid);
const { ratingOf } = await import(`${B}lessonRatings.js`);
const seenBack = ratingOf(backAgain);
const tapBack = await rate(backAgain, 'good');
const probeRatings = db.prepare('SELECT lesson_id, rating FROM lesson_ratings WHERE node_id = ?').all(probe);
ok('a text that comes back under its name has its rating, and takes another tap', seenBack === 'not_good' && tapBack.status === 200
    && same(probeRatings, [{ lesson_id: backAgain, rating: 'good' }]), JSON.stringify([seenBack, tapBack.status, tapBack.json, probeRatings]));
db.prepare('DELETE FROM nodes WHERE id = ?').run(probe);
ok('its row is named by the part it rates, so two copies of the library make one', ratings('A')[0]?.uuid === a1.uuid && typeof a1.uuid === 'string', JSON.stringify(ratings('A')));

console.log('\n6. deleting a topic or a course');
const delTopic = await call('DELETE', `/api/nodes/${N.P}`);
ok('a deleted topic keeps its lesson, for Restore', delTopic.status === 200 && current(lessonRows(db), 'P').length === 1, JSON.stringify([delTopic.status, brief(lessonRows(db))]));
ok('…and its rating; a deleted topic\'s part takes no new one', ratings('P')[0]?.rating === 'good' && (await rate(recordOf('P', 1).id, 'not_good')).status === 404
    && ratings('P')[0].rating === 'good', JSON.stringify(ratings('P')));
const purgedTopic = await call('DELETE', `/api/deleted/nodes/${N.P}`);
ok('…removed for good, it leaves no record', purgedTopic.status === 200
    && countOf(db, 'SELECT COUNT(*) AS c FROM lessons WHERE node_id = ?', N.P) === 0, JSON.stringify(purgedTopic.json));
ok('…and no rating', ratings('P').length === 0, JSON.stringify(ratings('P')));
const xProject = projectId(OTHER);
const delCourse = await call('DELETE', `/api/projects/${xProject}`);
ok('a deleted course keeps its lessons, for Restore', delCourse.status === 200 && current(lessonRows(db), 'X').length === 1, JSON.stringify([delCourse.status, delCourse.json]));
const purgedCourse = await call('DELETE', `/api/deleted/projects/${xProject}`);
ok('…removed for good, it leaves none', purgedCourse.status === 200
    && countOf(db, 'SELECT COUNT(*) AS c FROM lessons WHERE node_id = ?', N.X) === 0, JSON.stringify(purgedCourse.json));

console.log('\n7. a course file carries no lesson');
const course = projectId(COURSE);
const exported = await fetch(`${base}/api/export/${course}?includeNotes=true&includeResources=true&includeProgress=true`);
const exportText = await exported.text();
const leaked = (text) => ALL_TEXTS.filter(t => text.includes(t.slice(0, 14)));
// Without saved parts in the course, "no lesson in the file" proves nothing.
const savedHere = countOf(db, "SELECT COUNT(*) AS c FROM lessons l JOIN nodes n ON n.id = l.node_id WHERE n.project_id = ? AND l.content LIKE 'PART-%'", course);
ok('fixture: the course holds saved lesson records when it is exported', Number.isInteger(savedHere) && savedHere >= 4, `${savedHere}`);
ok('the JSON export, every option on', exported.status === 200 && exportText.includes(T.A) && leaked(exportText).length === 0,
    JSON.stringify([exported.status, leaked(exportText)]));
const bundled = await fetch(`${base}/api/export/${course}/bundle?includeNotes=true&includeResources=true&includeProgress=true`);
let bundleText = '';
try {
    const { createRequire } = await import('node:module');
    const JSZip = createRequire(import.meta.url)('jszip');
    const zip = await JSZip.loadAsync(Buffer.from(await bundled.arrayBuffer()));
    for (const name of Object.keys(zip.files)) if (!zip.files[name].dir) bundleText += await zip.files[name].async('string');
} catch (e) { bundleText = `unreadable: ${e.message}`; }
ok('the .studyvault bundle, every option on', bundled.status === 200 && bundleText.includes(T.A) && leaked(bundleText).length === 0,
    JSON.stringify([bundled.status, leaked(bundleText), bundleText.slice(0, 80)]));

const ratingLeaks = (text) => ['lesson_rating', 'not_good', '"rating"', 'rated_at'].filter(w => text.includes(w));
ok('…and neither file carries a rating', ratings('A')[0]?.rating === 'good' && ratingLeaks(exportText).length === 0 && ratingLeaks(bundleText).length === 0,
    JSON.stringify([ratingLeaks(exportText), ratingLeaks(bundleText)]));

console.log('\n8. the Details row, and a topic that changed');
const aInfo = await lessonInfo('A');
ok('a finished topic with a saved lesson: its parts, unchanged', aInfo?.parts === 2 && aInfo?.changed === false, JSON.stringify(aInfo));
const eInfo = await lessonInfo('E');
ok('…one with nothing saved: none', eInfo?.parts === 0 && eInfo?.changed === false, JSON.stringify(eInfo));
const noted = await call('PUT', `/api/nodes/${N.A}`, { notes: 'My own note: periscopes use two mirrors.' });
ok('the learner\'s own notes written: not a change to the topic', noted.status === 200 && (await lessonInfo('A'))?.changed === false, JSON.stringify(await lessonInfo('A')));
await call('PUT', `/api/nodes/${N.A}`, { description: 'A rewritten Overview of reflection, with periscopes.' });
ok('the Overview edited: the topic changed since the lesson was written', (await lessonInfo('A'))?.changed === true, JSON.stringify(await lessonInfo('A')));
ok('…and its Study page says so beside the press', (await revisitOf('A'))?.changed === true, JSON.stringify(await revisitOf('A')));
// Deleted when the app opened the library, so its part had no stamp: Restore
// gives it one before the topic can be edited.
const restoredD = await call('POST', `/api/deleted/nodes/${N.D}/restore`);
const dStamp = current(lessonRows(db), 'D')[0]?.source_hash ?? null;
await call('PUT', `/api/nodes/${N.D}`, { description: 'A rewritten Overview of diffraction, with gratings.' });
ok('a topic restored from Recently deleted, then edited: the topic changed since its lesson was written',
    restoredD.status === 200 && typeof dStamp === 'string' && (await lessonInfo('D'))?.changed === true,
    JSON.stringify([restoredD.status, dStamp, await lessonInfo('D')]));
await call('PUT', `/api/nodes/${N.A}`, { description: OVERVIEW(T.A) });
ok('the edit undone: unchanged again', (await lessonInfo('A'))?.changed === false && !(await revisitOf('A'))?.changed, JSON.stringify(await lessonInfo('A')));
const noteId = db.prepare('SELECT id FROM nodes WHERE title = ?').get(NOTE)?.id;
await call('PUT', `/api/nodes/${noteId}`, { description: 'Material on reflection, now with the law written out.' });
ok('its Material edited: changed', (await lessonInfo('A'))?.changed === true, JSON.stringify(await lessonInfo('A')));

console.log('\n9. a new version keeps one earlier version and clears "the topic changed"');
// Nothing else is open, so the writer works on this topic alone.
db.prepare("UPDATE nodes SET status = 'completed', completed_at = ? WHERE id = ?").run(READ_AT, N.B);
setSetting.run('ai_enabled', 'true');
const settle = async () => { let seen = -1; for (let i = 0; i < 40 && seen !== calls.length; i++) { seen = calls.length; await sleep(250); } };
const renew = await call('POST', `/api/feed/nodes/${N.A}/lesson/write`);
ok('fixture: "Write a new version" taken', renew.status === 200 && renew.json?.newVersion === true, JSON.stringify([renew.status, renew.json]));
await until(() => current(lessonRows(db), 'A').filter(r => r.content === STUB_V1).length === 2, 30000);
await settle();
let rows = lessonRows(db);
let a = rows.filter(r => r.node_id === N.A);
ok('both parts written again', same(current(rows, 'A').map(r => r.content), [STUB_V1, STUB_V1]), brief(a));
ok('…each keeping the text the learner read as its one earlier version, not shown', same(a.filter(r => r.superseded_at).map(r => [r.part_index, r.content]), [[1, A1], [2, A2]])
    && same(texts(partsOf('A')), [STUB_V1, STUB_V1]), brief(a));
ok('…the new parts still read, named by the model that wrote them', current(rows, 'A').every(r => r.read_at === READ_AT
    && same(json(r.generated_by), { provider: 'openai', model: 'stub-model' })), JSON.stringify(current(rows, 'A').map(r => [r.read_at, r.generated_by])));
ok('…and stamped with the topic they were written from', current(rows, 'A').every(r => typeof r.source_hash === 'string' && r.source_hash.length > 0),
    JSON.stringify(current(rows, 'A').map(r => r.source_hash)));
ok('…the rating stays on the text it was given on, and the new text has none', ratings('A').length === 1 && ratings('A')[0].lesson_id === a1.id && ratings('A')[0].rating === 'good'
    && (await lessonCards('A')).every(c => c.rating == null && c.lessonId !== a1.id), JSON.stringify([ratings('A'), (await lessonCards('A')).map(c => [c.lessonId, c.rating])]));
ok('…a tap on the old text still on screen rates the old text', (await rate(a1.id, 'not_good')).status === 200 && ratings('A').length === 1
    && ratings('A')[0].lesson_id === a1.id && ratings('A')[0].rating === 'not_good', JSON.stringify(ratings('A')));
const a1New = recordOf('A', 1);
await rate(a1New.id, 'good');
ok('…and the new text takes a rating of its own, with its own model', ratings('A').length === 2 && json(ratings('A')[1].generated_by)?.model === 'stub-model', JSON.stringify(ratings('A')));
ok('"the topic changed" is gone', (await lessonInfo('A'))?.changed === false && !(await revisitOf('A'))?.changed, JSON.stringify(await lessonInfo('A')));
lessonText = STUB_V2;
const again = await call('POST', `/api/feed/nodes/${N.A}/lesson/write`);
await until(() => current(lessonRows(db), 'A').filter(r => r.content === STUB_V2).length === 2, 30000);
await settle();
rows = lessonRows(db);
a = rows.filter(r => r.node_id === N.A);
ok('a second new version: the first is now the earlier one, and only it', again.status === 200
    && same(a.map(r => [r.part_index, r.content, r.superseded_at ? 'old' : 'now']), [[1, STUB_V1, 'old'], [1, STUB_V2, 'now'], [2, STUB_V1, 'old'], [2, STUB_V2, 'now']]), brief(a));
ok('…the rating of the text that is gone is kept with its model, and named by no other text', same(ratings('A').map(r => [r.lesson_id, r.rating, json(r.generated_by)?.model]),
    [[null, 'not_good', 'gate-model'], [a1New.id, 'good', 'stub-model']]), JSON.stringify(ratings('A')));
const everywhere = countOf(db, "SELECT (SELECT COUNT(*) FROM lessons WHERE content LIKE '%PART-A1%' OR meta LIKE '%PART-A1%') + (SELECT COUNT(*) FROM feed_items WHERE content LIKE '%PART-A1%' OR meta LIKE '%PART-A1%') AS c");
ok('…and the text read first is nowhere in the library any more', everywhere === 0, `${everywhere} row(s)`);
ok('the Details row still counts two parts', (await lessonInfo('A'))?.parts === 2, JSON.stringify(await lessonInfo('A')));

console.log('\n12. a lesson kept only as records is written again on the press, and the old part comes back if the new one goes');
db.prepare("DELETE FROM feed_items WHERE node_id = ? AND kind = 'lesson'").run(N.C);
ok('fixture: the skipped topic\'s part is a record only', same(texts(partsOf('C')), [C1]) && !feedRow('C', 1), JSON.stringify(texts(partsOf('C'))));
lessonText = STUB_V1;
const cPress = await call('POST', `/api/feed/nodes/${N.C}/lesson/write`);
await until(() => current(lessonRows(db), 'C').some(r => r.content === STUB_V1), 30000);
await settle();
ok('pressed: the part is written in its slot', cPress.status === 200 && same(texts(partsOf('C')), [STUB_V1]),
    JSON.stringify([cPress.status, cPress.json, texts(partsOf('C'))]));
ok('…keeping the record as its earlier version', same(lessonRows(db).filter(r => r.node_id === N.C && r.superseded_at).map(r => r.content), [C1]),
    brief(lessonRows(db).filter(r => r.node_id === N.C)));
setSetting.run('ai_enabled', 'false');
// A new part not read yet, deleted (a re-check that failed): the slot is not left empty.
db.prepare("DELETE FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND status = 'ready'").run(N.C);
ok('the new part deleted before it was read: the old part is shown again', same(texts(partsOf('C')), [C1])
    && current(lessonRows(db), 'C').length === 1, brief(lessonRows(db).filter(r => r.node_id === N.C)));

writeFileSync(join(scratch, 'final.json'), JSON.stringify(lessonRows(db) || []));
await closeAll();
finish();
