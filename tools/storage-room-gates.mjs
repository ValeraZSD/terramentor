// tools/storage-room-gates.mjs — a file with no room is refused before it is
// written, at every way a file enters a library (server/storageRoom.js).
//
// Run:  node tools/storage-room-gates.mjs
//
// The REAL app on a loopback port over a scratch library (DB_PATH, VAULT_ROOT
// and DATA_DIR set in-process), with an extension whose `fileRefusal` this
// suite steers. No model is reached: the model address is a closed port.
//
//   1. With room, the hook is asked at each door with the file's store, hash
//      and size, and the file is kept.
//   2. With none, each door answers 413 or that file's own refusal, with
//      `reason: 'no_room'`, the key and the numbers, and the stores hold the
//      same files as before. No row is left behind either.
//   3. A course or a deck is taken whole or not at all: refused on its second
//      file, the first one goes too, unless the library held it before.
//   4. A file the library holds already is not asked about.
//   5. An answer on paper, a pasted text, a note, a card and a course file of
//      text are never asked about.
//   6. A hook that throws, or answers with something that is no refusal, keeps
//      the file out rather than letting it in.
//   7. A SOURCE SCAN: every write into a store goes through storageRoom.js,
//      except the ones named here.

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const JSZip = require('jszip');

const scratch = mkdtempSync(join(tmpdir(), 'storage-room-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
process.env.SECRETS_PATH = join(scratch, 'test.secrets.json');
process.env.HOST = '127.0.0.1';
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = 'http://127.0.0.1:9/v1';
process.env.AI_MODEL = 'none';
process.env.AI_API_KEY = 'none';
delete process.env.TERRAMENTOR_EXTENSION;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 500)}` : ''}`); }
};
const section = (s) => console.log(`\n--- ${s} ---`);
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

// ---- the app -------------------------------------------------------------------------
const hookFile = join(scratch, 'hooks.mjs');
writeFileSync(hookFile, `export default { fileRefusal: (file) => { globalThis.__asked.push(file); return globalThis.__answer(file, globalThis.__asked.length); } };\n`);
globalThis.__asked = [];
globalThis.__answer = () => null;
const { loadExtension } = await import('../server/extension.js');
await loadExtension(hookFile);
const { default: db, DB_PATH } = await import('../server/database.js');
if (!DB_PATH.startsWith(scratch)) { console.error(`refusing: the library is ${DB_PATH}, not the scratch one`); process.exit(2); }
db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('embedding_enabled', 'false')").run();
const { createApp } = await import('../server/app.js');
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const send = async (method, path, body, headers) => {
    const res = await fetch(`${base}${path}`, { method, body, headers });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text };
};
const api = (method, path, body) => send(method, path, body === undefined ? undefined : JSON.stringify(body), { 'content-type': 'application/json' });
const upload = (path, field, name, bytes, fields = {}) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
    form.append(field, new Blob([bytes]), name);
    return send('POST', path, form);
};

const KEY = 'Gate: {{used}} of {{limit}} MB used.';
const NO_ROOM = () => ({ error: 'Gate: 99.5 of 100 MB used.', messageKey: KEY, params: { used: 99.5, limit: 100 } });
const room = (answer = () => null) => { globalThis.__asked = []; globalThis.__answer = answer; };
const asked = () => globalThis.__asked;

/** Every file under the stores, by path. An upload's own temporary folder is told apart. */
const filesUnder = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }) : [])
    .filter(e => e.isFile()).map(e => join(e.parentPath ?? e.path, e.name));
const { dataPaths } = await import('../server/paths.js');
const { default: vaultStorage, mediaStorage } = await import('../server/vaultStorage.js');
const kept = () => filesUnder(process.env.VAULT_ROOT).sort();
const rows = () => ['documents', 'staged_documents', 'chat_attachments', 'media_files', 'projects', 'nodes', 'flashcards']
    .map(t => `${t}:${db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n}`).join(' ');

// ---- files ----------------------------------------------------------------------------
const { createCanvas } = await import('@napi-rs/canvas');
let seed = 0;
/** A real picture no other call makes. */
const png = () => {
    const c = createCanvas(24, 24);
    const x = c.getContext('2d');
    seed++;
    for (let i = 0; i < 24; i++) { x.fillStyle = `rgb(${(seed * 37 + i * 9) % 256},${(seed * 91) % 256},${(i * 11 + seed) % 256})`; x.fillRect(i, 0, 1, 24); }
    x.fillStyle = '#fff'; x.fillRect(seed % 20, Math.floor(seed / 20) % 20, 3, 3);
    return c.toBuffer('image/png');
};
const words = () => Buffer.from(Array.from({ length: 80 }, () => `river ${randomBytes(4).toString('hex')} delta`).join('\n'));

const course = (await api('POST', '/api/projects', { name: 'Rivers' })).json;
const cid = course?.id;
ok('(a course to add to)', cid > 0, JSON.stringify(course));
if (!(cid > 0)) process.exit(1);

/** A course file: a document per `docs`, a card per `pics`, each with its picture. */
async function courseFile({ name = 'Imported', docs = [], ext = 'png', pics = [], uuid = null, front = 'What?' }) {
    const zip = new JSZip();
    zip.file('manifest.json', JSON.stringify({
        format: 'studyvault-bundle', version: 1, exported_at: new Date().toISOString(),
        project: { name, ...(uuid ? { uuid } : {}) },
        nodes: [{
            title: 'One', ...(uuid ? { uuid: `${uuid.slice(0, -1)}1` } : {}), description: 'Text of the topic.',
            flashcards: [{ front: `${front} plain`, back: 'That.' }, ...pics.map((_, i) => ({ front: `${front} ${i}`, back: 'That.', media: { front: [{ name: `p${i}.png`, kind: 'image' }], back: [] } }))],
        }],
        documents: docs.map((d, i) => ({ title: `d${i}.${ext}`, original_filename: `d${i}.${ext}`, file_type: ext, file_hash: sha(d), file_size: d.length, content: '', status: 'ready' })),
    }));
    for (const d of docs) zip.file(`blobs/${sha(d)}`, d);
    pics.forEach((p, i) => zip.file(`media/p${i}.png`, p));
    return zip.generateAsync({ type: 'nodebuffer' });
}

/** A deck whose notes each show one picture on the back. */
async function deck(pics, front = (i) => `word ${i}`) {
    const path = join(scratch, `deck-${++seed}.sqlite`);
    const c = new Database(path);
    c.exec(`
        CREATE TABLE col (id integer primary key, crt integer, mod integer, scm integer, ver integer, dty integer, usn integer, ls integer, conf text, models text, decks text, dconf text, tags text);
        CREATE TABLE notes (id integer primary key, guid text, mid integer, mod integer, usn integer, tags text, flds text, sfld text, csum integer, flags integer, data text);
        CREATE TABLE cards (id integer primary key, nid integer, did integer, ord integer, mod integer, usn integer, type integer, queue integer, due integer, ivl integer, factor integer, reps integer, lapses integer, left integer, odue integer, odid integer, flags integer, data text);
    `);
    c.prepare('INSERT INTO col (id, ver, models, decks, conf, dconf, tags) VALUES (1, 11, ?, ?, ?, ?, ?)').run(
        JSON.stringify({ 1: { id: 1, name: 'Basic', type: 0, flds: [{ name: 'Front', ord: 0 }, { name: 'Back', ord: 1 }], tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{Back}}' }] } }),
        JSON.stringify({ 1: { id: 1, name: 'Rivers' } }), '{}', '{}', '{}');
    pics.forEach((_, i) => {
        c.prepare('INSERT INTO notes (id, guid, mid, tags, flds, sfld) VALUES (?, ?, 1, ?, ?, ?)').run(i + 1, `g${i}`, '', `${front(i)}\x1fanswer <img src="p${i}.png">`, front(i));
        c.prepare('INSERT INTO cards (id, nid, did, ord, type, queue, due, ivl, factor, reps, lapses) VALUES (?, ?, 1, 0, 0, 0, 0, 0, 0, 0, 0)').run(i + 1, i + 1);
    });
    c.close();
    const zip = new JSZip();
    zip.file('collection.anki2', readFileSync(path));
    zip.file('media', JSON.stringify(Object.fromEntries(pics.map((_, i) => [i, `p${i}.png`]))));
    pics.forEach((p, i) => zip.file(String(i), p));
    return zip.generateAsync({ type: 'nodebuffer' });
}

// An installed course a file can bring up to date.
const UUID = '7b1f0c52-6d1e-4c55-9a43-0d2f8f3a1c20';
const installed = (await upload('/api/import/bundle', 'bundle', 'v1.studyvault', await courseFile({ name: 'Edition', uuid: UUID }))).json;
ok('(a course a file can update)', installed?.id > 0, JSON.stringify(installed));
const updateWith = async (pics) => upload('/api/course-updates/commit', 'file', 'v2.studyvault', await courseFile({ name: 'Edition', uuid: UUID, pics, front: `New ${++seed}` }), { projectId: installed.id });

// Each door: what it sends, how it says "taken", where its refusal stands, and
// the store its file goes to. `perFile` doors answer 200 with a line per file.
const DOORS = [
    { name: 'course material', store: 'vault', perFile: true, send: () => upload('/api/documents/upload', 'files', 'map.png', png(), { projectId: cid }), taken: r => r.json?.documents?.[0]?.ok === true, refusal: r => r.json?.documents?.[0] },
    { name: 'course material with words in it', store: 'vault', perFile: true, send: () => upload('/api/documents/upload', 'files', 'notes.txt', words(), { projectId: cid }), taken: r => r.json?.documents?.[0]?.ok === true, refusal: r => r.json?.documents?.[0] },
    { name: 'a file for a new course', store: 'vault', perFile: true, send: () => upload('/api/documents/staged', 'files', 'book.txt', words()), taken: r => r.json?.documents?.[0]?.ok === true, refusal: r => r.json?.documents?.[0] },
    { name: 'a file for a short course', store: 'vault', perFile: true, send: () => upload('/api/short-courses/read-file', 'file', 'short.txt', words()), taken: r => r.json?.ok === true, refusal: r => r.json },
    { name: 'a picture in the chat', store: 'vault', perFile: true, send: () => upload('/api/ai/attachments', 'files', 'photo.png', png()), taken: r => r.json?.attachments?.[0]?.ok === true, refusal: r => r.json?.attachments?.[0] },
    { name: 'a file in the chat', store: 'vault', perFile: true, send: () => upload('/api/ai/attachments', 'files', 'page.txt', words()), taken: r => r.json?.attachments?.[0]?.ok === true, refusal: r => r.json?.attachments?.[0] },
    { name: 'a course file with material', store: 'vault', send: async () => upload('/api/import/bundle', 'bundle', 'c.studyvault', await courseFile({ docs: [png()] })), taken: r => r.status === 200 && r.json?.id > 0, refusal: r => r.json },
    { name: 'a course file with card pictures', store: 'media', send: async () => upload('/api/import/bundle', 'bundle', 'c.studyvault', await courseFile({ pics: [png()] })), taken: r => r.status === 200 && r.json?.mediaCount === 1, refusal: r => r.json },
    { name: 'an update of a course', store: 'media', send: () => updateWith([png()]), taken: r => r.status === 200 && r.json?.projectId === installed.id, refusal: r => r.json },
    { name: 'an Anki deck with pictures', store: 'media', send: async () => upload('/api/import/anki/inspect', 'deck', 'rivers.apkg', await deck([png()])), taken: r => r.status === 200 && !!r.json?.stagingId, refusal: r => r.json },
    { name: "the page's photo", store: 'page-photo', send: () => upload('/api/page-photo', 'photo', 'wall.png', png()), taken: r => r.status === 200 && !!r.json?.id, refusal: r => r.json },
];

section('1. with room, the hook is asked at each door and the file is kept');
for (const d of DOORS) {
    room();
    const was = kept().length;
    const r = await d.send();
    const q = asked();
    ok(`${d.name} is taken`, d.taken(r) && kept().length > was, `${r.status} ${r.text.slice(0, 300)}`);
    ok('  …after one question naming the store, the hash and the size', q.length === 1 && q[0].store === d.store && /^[a-f0-9]{64}$/.test(q[0].hash) && q[0].size > 0, JSON.stringify(q));
}
{
    room();
    const text = words();
    await upload('/api/ai/attachments', 'files', 'measure.txt', text);
    ok('text read out of a file counts beside the file itself', asked()[0]?.size > text.length * 1.5, `${asked()[0]?.size} for a file of ${text.length}`);
    room();
    const own = words();
    await upload('/api/import/bundle', 'bundle', 'c.studyvault', await courseFile({ name: 'Read', docs: [own], ext: 'txt' }));
    ok('…and in a course file too', asked()[0]?.size > own.length * 1.5, `${asked()[0]?.size} for a file of ${own.length}`);
}

section('2. with none, each door refuses and nothing is written');
for (const d of DOORS) {
    room(NO_ROOM);
    const files = kept().join('\n');
    const before = rows();
    const r = await d.send();
    const said = d.refusal(r);
    ok(`${d.name} is refused, with the numbers to say`, !d.taken(r) && said?.reason === 'no_room' && said.error === 'Gate: 99.5 of 100 MB used.' && said.messageKey === KEY && said.params?.used === 99.5, `${r.status} ${r.text.slice(0, 300)}`);
    ok(`  …as ${d.perFile ? 'that file\'s own line (200)' : '413'}`, r.status === (d.perFile ? 200 : 413), r.status);
    ok('  …with no file and no row left', kept().join('\n') === files && rows() === before, `${rows()} was ${before}; ${kept().length} files`);
}
{
    // Three files at once where only the second has no room: the others are kept.
    room((f, n) => (n === 2 ? NO_ROOM() : null));
    const form = new FormData();
    form.append('projectId', String(cid));
    for (const n of ['a', 'b', 'c']) form.append('files', new Blob([png()]), `${n}.png`);
    const r = await send('POST', '/api/documents/upload', form);
    ok('one file of three with no room costs only itself', JSON.stringify(r.json?.documents?.map(x => x.ok)) === '[true,false,true]', r.text.slice(0, 300));
}

section('3. a course or a deck is taken whole or not at all');
const secondRefused = (f, n) => (n === 2 ? NO_ROOM() : null);
for (const [name, go] of [
    ['a course file refused on its second document', async () => upload('/api/import/bundle', 'bundle', 'c.studyvault', await courseFile({ docs: [png(), png()] }))],
    ['a course file refused on a picture after its document', async () => upload('/api/import/bundle', 'bundle', 'c.studyvault', await courseFile({ docs: [png()], pics: [png()] }))],
    ['a course file refused on its second picture', async () => upload('/api/import/bundle', 'bundle', 'c.studyvault', await courseFile({ pics: [png(), png()] }))],
    ['a course update refused on its second picture', () => updateWith([png(), png()])],
    ['a deck refused on its second picture', async () => upload('/api/import/anki/inspect', 'deck', 'r.apkg', await deck([png(), png()]))],
]) {
    room(secondRefused);
    const files = kept().join('\n');
    const before = rows();
    const r = await go();
    const [one, two, whole] = asked();
    ok(`${name} leaves nothing of itself`, asked().length === 3 && r.status === 413 && kept().join('\n') === files && rows() === before, `asked ${asked().length}, ${r.status}, ${kept().length} files, ${rows()}`);
    ok('  …and is asked about once more as a whole, after what it wrote is gone', whole?.size === one?.size + two?.size, JSON.stringify(asked()));
}
{
    // The numbers the learner reads: what the library uses once the course is gone again.
    const usedNow = () => kept().reduce((n, f) => n + statSync(f).size, 0);
    const before = usedNow();
    const pics = [png(), png(), png()];
    const limit = before + pics[0].length + pics[1].length;
    room((f) => (usedNow() + f.size > limit ? { ...NO_ROOM(), params: { used: usedNow(), limit } } : null));
    for (const [name, go] of [
        ['a course file', async () => upload('/api/import/bundle', 'bundle', 'c.studyvault', await courseFile({ pics }))],
        ['a course update', () => updateWith(pics)],
        ['a deck', async () => upload('/api/import/anki/inspect', 'deck', 'r.apkg', await deck(pics))],
    ]) {
        const r = await go();
        ok(`${name} refused on its third picture says what the library uses without it`, r.status === 413 && r.json?.params?.used === before && usedNow() === before, `${r.status} ${JSON.stringify(r.json?.params)}, ${before} before`);
    }
}
{
    // Room made while the import ran: the refusal it met stands, with no second answer to give.
    room((f, n) => (n === 2 ? NO_ROOM() : n === 3 ? (() => { throw new Error('hook broke'); })() : null));
    const r = await upload('/api/import/bundle', 'bundle', 'c.studyvault', await courseFile({ pics: [png(), png()] }));
    ok('a hook that breaks when asked again leaves the first refusal standing', r.status === 413 && r.json?.params?.used === 99.5, `${r.status} ${r.text.slice(0, 200)}`);
}
{
    // A preview nobody decides on gives its room back when it expires.
    const timers = [];
    const real = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...rest) => { if (ms > 20 * 60 * 1000) timers.push(fn); return real(fn, ms, ...rest); };
    const files = kept().join('\n');
    const both = png();
    room();
    const first = await upload('/api/import/anki/inspect', 'deck', 'one.apkg', await deck([both, png()]));
    const second = await upload('/api/import/anki/inspect', 'deck', 'two.apkg', await deck([both]));
    globalThis.setTimeout = real;
    const settled = () => new Promise(r => real(r, 200));
    ok('(two previews wait, each with its own end)', first.json?.stagingId && second.json?.stagingId && timers.length === 2, `${timers.length} timers`);
    timers[0]?.();
    await settled();
    ok('a preview left open gives back its pictures, but not one another preview shows', mediaStorage.exists(sha(both)) && kept().length === files.split('\n').length + 1, `${kept().length} files`);
    timers[1]?.();
    await settled();
    ok('…and the last one to go takes that one too', kept().join('\n') === files, `${kept().length} files`);
}
{
    // The library saved before a sync replaced it may name a picture only a
    // preview still shows. The end of that preview leaves it, as the sweep does.
    const pause = () => new Promise(r => setTimeout(r, 200));
    const inspect = async (pics) => (await upload('/api/import/anki/inspect', 'deck', 's.apkg', await deck(pics))).json?.stagingId;
    const { releaseStaged } = await import('../server/ankiImport.js');
    const backup = join(scratch, 'before-sync-2026-01-01T00-00-00-000Z.db');
    const [named, own] = [png(), png()];
    room();
    const saved = new Database(backup);
    saved.exec('CREATE TABLE media_files (hash TEXT)');
    saved.prepare('INSERT INTO media_files VALUES (?)').run(sha(named));
    // A deleted document's file, on the same terms.
    const { default: vault } = await import('../server/vaultStorage.js');
    const { freeVaultBlobs } = await import('../server/vaultBlobs.js');
    const [paper, loose] = [randomBytes(300), randomBytes(300)];
    for (const b of [paper, loose]) vault.put(b);
    saved.exec('CREATE TABLE chat_attachments (file_hash TEXT)');
    saved.prepare('INSERT INTO chat_attachments VALUES (?)').run(sha(paper));
    saved.close();
    freeVaultBlobs([sha(paper), sha(loose)]);
    ok('a document deleted here leaves the file a library saved before a sync names, and takes one it does not', vault.exists(sha(paper)) && !vault.exists(sha(loose)));
    releaseStaged(await inspect([named, own]));
    await pause();
    ok('a preview that ends leaves a picture the library saved before a sync names, and takes its own', mediaStorage.exists(sha(named)) && !mediaStorage.exists(sha(own)));
    writeFileSync(backup, 'not a database');
    releaseStaged(await inspect([own]));
    await pause();
    ok('…and takes nothing while that library cannot be read', mediaStorage.exists(sha(own)));
    rmSync(backup);
    freeVaultBlobs([sha(paper)]);
    ok('…and takes that file too once the saved library is gone', !vault.exists(sha(paper)));

    // A clean-up between a file's put and its row waits, for one that was here already too.
    mediaStorage.rowLater.clear();
    const again = await inspect([named]);
    ok('a picture the library held already is held for the row its preview may still write', mediaStorage.awaitsRow(sha(named)) && !asked().some(f => f.hash === sha(named) && asked().indexOf(f) > 0), `asked ${asked().length}`);
    const fresh = png();
    const newer = await inspect([fresh]);
    ok('…and so is one it did not hold', mediaStorage.awaitsRow(sha(fresh)));
    releaseStaged(newer);
    releaseStaged(again);
    releaseStaged(await inspect([own]));
    await pause();
    ok('(both are gone once nothing names them)', !mediaStorage.exists(sha(named)) && !mediaStorage.exists(sha(own)));
}
{
    // A deck being read shows a picture an older preview wrote. Whatever frees
    // files meanwhile (that preview's end, another one cancelled, a course
    // deleted) leaves the new preview its pictures.
    const real = globalThis.setTimeout;
    const pause = (ms) => new Promise(r => real(r, ms));
    const many = (n) => Array.from({ length: n }, png);
    for (const [name, free] of [
        ['an older preview ends', (older, timers) => timers[0]?.()],
        ['an older preview is cancelled', (older) => api('DELETE', `/api/import/anki/${older}`)],
        ['a course with pictures is deleted', (older, timers, remove) => remove()],
    ]) {
        const timers = [];
        globalThis.setTimeout = (fn, ms, ...rest) => { if (ms > 20 * 60 * 1000) timers.push(fn); return real(fn, ms, ...rest); };
        const files = kept().join('\n');
        const shared = png();
        room();
        const holder = (await upload('/api/import/bundle', 'bundle', 'h.studyvault', await courseFile({ name: 'To delete', pics: [png()] }))).json?.id;
        const remove = async () => { await api('DELETE', `/api/projects/${holder}`); await api('DELETE', `/api/deleted/projects/${holder}`); };
        const older = (await upload('/api/import/anki/inspect', 'deck', 'old.apkg', await deck([shared]))).json?.stagingId;
        const own = many(60);
        const bytes = await deck([shared, ...own]);
        let begun;
        const writing = new Promise(r => { begun = r; });
        room(() => { begun(); return null; });
        const reply = upload('/api/import/anki/inspect', 'deck', 'long.apkg', bytes);
        await writing;
        const freed = free(older, timers, remove);
        const r = await reply;
        await freed;
        await pause(200);
        globalThis.setTimeout = real;
        const missing = [shared, ...own].filter(p => !mediaStorage.exists(sha(p))).length;
        ok(`${name} while a deck is read: the deck's preview keeps every picture`, older && r.status === 200 && missing === 0, `${r.status}, ${missing} missing`);
        await api('DELETE', `/api/import/anki/${r.json?.stagingId}`);
        await api('DELETE', `/api/import/anki/${older}`);
        await remove();
        ok('  …and gives them back once it is cancelled', kept().join('\n') === files, `${kept().length} files`);
    }
}
{
    // A deck of which no card can be made shows no preview, so nothing waits for its end.
    room();
    const files = kept().join('\n');
    const r = await upload('/api/import/anki/inspect', 'deck', 'blank.apkg', await deck([png()], () => '<img src="gone.png">'));
    await new Promise(done => setTimeout(done, 200));
    ok('a deck that makes no card leaves no picture behind', r.status === 400 && asked().length === 1 && kept().join('\n') === files, `${r.status} asked ${asked().length}, ${kept().length} files; ${r.text.slice(0, 200)}`);
}
{
    // The clock of a preview that was decided on stops, and lets the deck it held go.
    const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
    const clocks = new Set();
    globalThis.setTimeout = (fn, ms, ...rest) => { const h = real.set(fn, ms, ...rest); if (ms > 20 * 60 * 1000) clocks.add(h); return h; };
    globalThis.clearTimeout = (h) => { clocks.delete(h); real.clear(h); };
    room();
    const a = (await upload('/api/import/anki/inspect', 'deck', 'a.apkg', await deck([png()]))).json?.stagingId;
    const b = (await upload('/api/import/anki/inspect', 'deck', 'b.apkg', await deck([png()]))).json?.stagingId;
    const waiting = clocks.size;
    await api('DELETE', `/api/import/anki/${a}`);
    const { importsInTurn } = await import('../server/storageRoom.js');
    // Text only, while another import is under way: the course does not wait for it.
    let end;
    const other = importsInTurn(() => new Promise(done => { end = done; }));
    const late = new Promise(done => real.set(() => done(null), 5000));
    const taken = await Promise.race([api('POST', '/api/import/anki/commit', { stagingId: b, projectName: 'Words only', includeMedia: false }), late]);
    end();
    await other;
    Object.assign(globalThis, { setTimeout: real.set, clearTimeout: real.clear });
    ok('a deck cancelled or imported is not held until its preview would have ended', a && b && waiting === 2 && clocks.size === 0, `${waiting} then ${clocks.size}`);
    ok('a deck imported without its pictures does not wait for another import', taken?.status === 200, taken ? `${taken.status} ${taken.text.slice(0, 200)}` : 'waited 5 s');
}
{
    // The first picture is one a card in the library shows already: it stays.
    const shared = png();
    room();
    await upload('/api/import/bundle', 'bundle', 'c.studyvault', await courseFile({ name: 'Holder', pics: [shared] }));
    room(NO_ROOM);
    await upload('/api/import/bundle', 'bundle', 'c.studyvault', await courseFile({ name: 'Second', pics: [shared, png()] }));
    ok('a file the library held before a refused course is still there', mediaStorage.exists(sha(shared)) && asked().length === 1, `asked ${asked().length}`);
}
{
    // An update that is refused for another reason after its pictures were read.
    room();
    const files = kept().join('\n');
    const r = await upload('/api/course-updates/commit', 'file', 'v2.studyvault', await courseFile({ name: 'Other', uuid: '11111111-6d1e-4c55-9a43-0d2f8f3a1c20', pics: [png()] }), { projectId: installed.id });
    ok('an update that turns out to be of another course keeps none of its pictures', r.status === 409 && asked().length === 1 && kept().join('\n') === files, `${r.status} asked ${asked().length}`);
}
{
    // Two courses at once that show the same picture. The first writes it and is
    // refused much later; the second arrives in between, finds the picture there
    // and has still more to read when the first takes its files back.
    const shared = png();
    const last = png();
    const refused = sha(last);
    const many = (n) => Array.from({ length: n }, png);
    const one = await courseFile({ name: 'Refused', pics: [shared, ...many(250), last] });
    const two = await courseFile({ name: 'Taken', pics: [shared, ...many(500)] });
    let begun;
    const writing = new Promise(r => { begun = r; });
    room((f) => { if (f.hash === sha(shared)) begun(); return f.hash === refused ? NO_ROOM() : null; });
    const first = upload('/api/import/bundle', 'bundle', 'a.studyvault', one);
    await writing;
    const [a, b] = await Promise.all([first, upload('/api/import/bundle', 'bundle', 'b.studyvault', two)]);
    ok('a course refused while another is imported does not take their shared picture with it', a.status === 413 && b.status === 200 && mediaStorage.exists(sha(shared)), `${a.status} ${b.status} ${mediaStorage.exists(sha(shared))}`);
}
{
    // A library of two courses where only the second has no room.
    const pic = png();
    const refused = sha(pic);
    room((f) => (f.hash === refused ? NO_ROOM() : null));
    const zip = new JSZip();
    zip.file('projects/one.studyvault', await courseFile({ name: 'First of two' }));
    zip.file('projects/two.studyvault', await courseFile({ name: 'Second of two', pics: [pic] }));
    const { LIBRARY_KIND, LIBRARY_MANIFEST } = await import('../server/libraryArchive.js');
    zip.file(LIBRARY_MANIFEST, JSON.stringify({ kind: LIBRARY_KIND, projects: [{ name: 'First of two', file: 'projects/one.studyvault' }, { name: 'Second of two', file: 'projects/two.studyvault' }] }));
    const r = await upload('/api/import/bundle', 'bundle', 'all.studyvault', await zip.generateAsync({ type: 'nodebuffer' }));
    const f = r.json?.failed?.[0];
    ok('a library names the course that had no room by its key, for the screen to say in its language', r.status === 200 && r.json?.imported?.length === 1 && f?.reason === 'no_room' && f.messageKey === KEY && f.params?.used === 99.5 && !r.json.warnings.some(w => w.includes('Gate:')), r.text.slice(0, 400));
}

{
    // An original whose last other row goes while an import, or a photo being marked, is about to name it again.
    const { freeVaultBlobs, rowsSettled } = await import('../server/vaultBlobs.js');
    const named = png(), at = sha(named);
    db.prepare("INSERT INTO documents (project_id, title, content, file_type, file_hash) VALUES (?, 'Mine', '', 'png', ?)").run(cid, at);
    vaultStorage.put(named);
    const deleteMine = () => { db.prepare('DELETE FROM documents WHERE file_hash = ?').run(at); freeVaultBlobs([at]); };
    room(() => { deleteMine(); return null; });
    const taken = await upload('/api/import/bundle', 'bundle', 'c.studyvault', await courseFile({ name: 'Same file', docs: [named, png()] }));
    ok('a document deleted while a course with the same file is imported leaves the course its file', taken.status === 200 && asked().length === 1 && vaultStorage.exists(at), `${taken.status}, asked ${asked().length}`);
    deleteMine();
    ok('…and the file goes at once with its last row after that', !vaultStorage.exists(at));
    for (let i = 0; i < 2; i++) vaultStorage.put(named, { rowLater: true });
    freeVaultBlobs([at]);
    rowsSettled([at]);
    const one = vaultStorage.exists(at);
    rowsSettled([at]);
    ok('…a file two wait for goes when both are done', one && !vaultStorage.exists(at), one);

    // A preview that is cancelled takes back its own pictures alone.
    const stray = png(), own = png();
    mediaStorage.put(stray);
    room();
    const preview = (await upload('/api/import/anki/inspect', 'deck', 'x.apkg', await deck([own]))).json?.stagingId;
    await api('DELETE', `/api/import/anki/${preview}`);
    ok('a cancelled deck takes back its own pictures and no other file', !mediaStorage.exists(sha(own)) && mediaStorage.exists(sha(stray)));
    mediaStorage.remove(sha(stray));

    // A file cut short on the disk is written again by the next copy of it.
    vaultStorage.put(named);
    writeFileSync(vaultStorage.pathFor(at), named.subarray(0, 20));
    vaultStorage.put(named);
    ok('a stored file that was cut short is made whole by the same file', vaultStorage.readBuffer(at).equals(named));
    vaultStorage.remove(at);
}

section('4. a file the library holds already is not asked about');
{
    const again = png();
    room();
    await upload('/api/documents/upload', 'files', 'again.png', again, { projectId: cid });
    room(NO_ROOM);
    const r = await upload('/api/ai/attachments', 'files', 'again.png', again);
    ok('the same picture in the chat is taken in a full library', r.json?.attachments?.[0]?.ok === true && asked().length === 0, `${asked().length} asked; ${r.text.slice(0, 200)}`);
}

section('5. study, answers and text are never asked about');
{
    room(NO_ROOM);
    const topic = db.prepare('SELECT id FROM nodes WHERE project_id = ? LIMIT 1').get(installed.id).id;
    const { gradePaperAttempt } = await import('../server/paper.js');
    const answer = png();
    // A model the app trusts to see, at a closed port: the grading fails after the photo is kept.
    for (const [k, v] of [['ai_enabled', 'true'], ['paper_vision', 'always']]) db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
    try { await gradePaperAttempt({ nodeId: topic, exercise: { brief: 'Draw it', rubric: [{ id: 'a', point: 'Drawn', weight: 1 }] }, imageBuffer: answer, imageMime: 'image/png' }); } catch { /* no model */ }
    ok('an answer photographed on paper is kept', vaultStorage.exists(sha(answer)) && asked().length === 0, `${asked().length} asked`);
    const pasted = await api('POST', '/api/documents', { projectId: cid, title: 'Pasted', content: 'A text the learner pasted.' });
    ok('a pasted text is kept', pasted.status < 300, `${pasted.status} ${pasted.text.slice(0, 200)}`);
    const note = await api('PUT', `/api/nodes/${topic}`, { notes: 'My own note.' });
    ok('a note is kept', note.status < 300, `${note.status} ${note.text.slice(0, 200)}`);
    const transcript = await api('POST', '/api/short-courses/read', { transcript: words().toString('utf8'), title: 'A talk' });
    ok('a pasted transcript is kept', transcript.json?.ok === true, `${transcript.status} ${transcript.text.slice(0, 200)}`);
    const text = await upload('/api/import/bundle', 'bundle', 't.studyvault', await courseFile({ name: 'Text only' }));
    ok('a course file of text is imported', text.status === 200 && text.json?.id > 0, `${text.status} ${text.text.slice(0, 200)}`);
    const setting = await api('PUT', '/api/settings/theme', { value: 'dark' });
    ok('a setting is saved', setting.status === 200, setting.status);
    ok('…and none of them asked for room', asked().length === 0, JSON.stringify(asked()));
}

section('6. a broken hook keeps the file out');
for (const [name, answer] of [
    ['throws', () => { throw new Error('hook broke at C:/secret/place'); }],
    ['answers true', () => true],
    ['answers with a bare string', () => 'no'],
    ['answers with a promise', () => Promise.resolve(null)],
    ['answers with an object that says nothing', () => ({ reason: 'full' })],
]) {
    room(answer);
    const files = kept().join('\n');
    const before = rows();
    const one = await upload('/api/documents/upload', 'files', 'x.png', png(), { projectId: cid });
    const two = await upload('/api/import/bundle', 'bundle', 'c.studyvault', await courseFile({ pics: [png()] }));
    const others = [
        await upload('/api/import/anki/inspect', 'deck', 'r.apkg', await deck([png()])),
        await updateWith([png()]),
        await upload('/api/documents/staged', 'files', 'book.txt', words()),
        await upload('/api/short-courses/read-file', 'file', 'short.txt', words()),
    ];
    const blamed = [one, two, ...others].filter(r => /threw|fileRefusal|keyed refusal|could not be read|not a (deck|course)/i.test(r.text));
    ok(`  …is not said to be the file's fault, nor in the hook's words`, blamed.length === 0 && others[0].status === 500 && others[1].status === 500 && others[2].json?.documents?.[0]?.ok === false
        && others[3].json?.ok === false && others[3].json.reason === 'not_kept' && !!others[3].json.messageKey, [one, two, ...others].map(r => `${r.status} ${r.text.slice(0, 120)}`).join(' | '));
    ok(`a hook that ${name}`, one.json?.documents?.[0]?.ok === false && two.status >= 400 && kept().join('\n') === files && rows() === before && !/secret/.test(one.text + two.text), `${one.text.slice(0, 200)} | ${two.status} ${two.text.slice(0, 200)}`);
}
{
    const temp = filesUnder(dataPaths().vaultIncoming ?? join(process.env.VAULT_ROOT, 'incoming'));
    ok('no upload left its temporary file', temp.length === 0, temp.join(', '));
}

section('6b. photos an answer placed');
{
    const { keepChatPhotos } = await import('../server/chatPhotos.js');
    const conversationId = Number(db.prepare("INSERT INTO chat_conversations (title, created_at, updated_at) VALUES ('Signs', ?, ?)").run(new Date(0).toISOString(), new Date(0).toISOString()).lastInsertRowid);
    const messageId = Number(db.prepare("INSERT INTO chat_messages (conversation_id, role, content) VALUES (?, 'assistant', 'Look.')").run(conversationId).lastInsertRowid);
    const [first, full, last] = [png(), png(), png()];
    const before = kept().length;
    room((file) => (file.hash === sha(full) ? NO_ROOM() : null));
    let views, threw = null;
    try { views = keepChatPhotos([first, full, last].map((buf, i) => ({ buf, uuid: `photo-${i}`, title: `Photo ${i}` })), { conversationId, messageId }); } catch (e) { threw = e.message; }
    const names = db.prepare('SELECT uuid FROM chat_photos WHERE message_id = ? ORDER BY id').all(messageId).map(r => r.uuid);
    ok('each photo is asked about, and one that does not fit is left out alone: the others are kept',
        !threw && views?.length === 2 && names.join() === 'photo-0,photo-2' && asked().length === 3 && asked().every(f => f.store === 'vault')
        && kept().length === before + 2 && !vaultStorage.exists(sha(full)),
        JSON.stringify({ threw, views: views?.length, names, asked: asked().length, files: kept().length - before }));
    // An import's picture, its row still to come, and the same bytes placed beside a photo the hook breaks on.
    const [waiting, added, broken] = [png(), png(), png()];
    vaultStorage.put(waiting, { rowLater: true });
    room((file) => { if (file.hash === sha(broken)) throw new Error('hook broke'); return null; });
    let why = null;
    try { keepChatPhotos([waiting, added, broken].map((buf, i) => ({ buf, uuid: `broken-${i}`, title: `Photo ${i}` })), { conversationId, messageId }); } catch (e) { why = e.name; }
    ok('a broken hook takes back the photos this answer added, and no file that was here before it',
        why === 'RoomHookError' && vaultStorage.exists(sha(waiting)) && !vaultStorage.exists(sha(added)) && !vaultStorage.exists(sha(broken)),
        JSON.stringify({ why, waiting: vaultStorage.exists(sha(waiting)), added: vaultStorage.exists(sha(added)) }));
    room();
}

section('7. every write into a store goes through storageRoom.js');
{
    // Named with why: an answer is never refused for room, and a file that
    // syncs is let in by the caller of syncFiles.js (its `allow`), part by part.
    const APART = new Set(['server/storageRoom.js', 'server/paper.js', 'server/syncFiles.js']);
    // What the learner sees of a refusal: the numbers on the notice itself, not behind a press.
    const screen = (f) => readFileSync(join(ROOT, 'src', f), 'utf8');
    ok('the screens a course file or material comes in by put the refusal on the notice itself',
        ['hooks/useCourseFileImport.ts', 'components/settings/LibrarySettings.tsx'].every(f => /addToast\('error', \.\.\.fileNotice\(/.test(screen(f)) && /if \(noRoom\) addToast\('error', \.\.\.noRoom\)/.test(screen(f)))
        && screen('utils/vaultFiles.ts').replace(/\s+/g, ' ').includes("const [message, names] = noRoomNotice(noRoom) ?? [t(\"The upload didn't finish\")]; addToast('error', message, names && ")
        && ['components/VaultPanel.tsx', 'components/phone/SharedPdf.tsx'].every(f => /\breport(Added|Problems)\(/.test(screen(f))));
    ok('…and the import request hands them its reason to go by', /throw Object\.assign\(new Error\(msg\), \{ data \}\)/.test(screen('api.ts').split("sendUpload('/import/bundle'")[1]?.slice(0, 700) ?? ''));
    const { fileNotice, noRoomNotice } = await import('../src/utils/serverText.ts');
    ok('…and any other failure keeps its title, its reason behind the press', fileNotice('Import failed', Object.assign(new Error('Full.'), { data: { reason: 'no_room' } })).join('|') === 'Full.'
        && fileNotice('Import failed', Object.assign(new Error('Broken.'), { data: { reason: 'not_kept' } })).join('|') === 'Import failed|Broken.' && fileNotice('Import failed', new Error('Gone.')).join('|') === 'Import failed|Gone.');
    const refused = (...titles) => noRoomNotice(titles.map((title, i) => ({ title, error: `Full at ${i}.`, reason: 'no_room' })));
    ok('the notice names three files with the numbers of the last one, and has every name in its details when there are more', refused('a.pdf').join('|') === '"a.pdf": Full at 0.' && refused('a', 'b', 'c').join('|') === '"a", "b", "c": Full at 2.' && refused('a', 'b', 'c', 'd').join('|') === '"a", "b", "c"…: Full at 3.|a, b, c, d', refused('a', 'b', 'c', 'd').join('|'));
    const sources = readdirSync(join(ROOT, 'server'), { recursive: true, withFileTypes: true })
        .filter(e => e.isFile() && e.name.endsWith('.js') && !/node_modules/.test(e.parentPath ?? e.path))
        .map(e => join(e.parentPath ?? e.path, e.name));
    const writers = sources.map(f => [f.slice(ROOT.length).replaceAll('\\', '/'), readFileSync(f, 'utf8').split('\n').filter(l => /\.put\(/.test(l) && !/\bapp\.put\(/.test(l))])
        .filter(([, lines]) => lines.length);
    const stray = writers.filter(([f]) => !APART.has(f));
    ok(`no other server module puts a file into a store (${sources.length} read)`, sources.length > 200 && stray.length === 0, JSON.stringify(stray));
    ok('…and paper.js, the one kept apart for answers, does it once', writers.find(([f]) => f === 'server/paper.js')?.[1].length === 1);
}

server.close();
server.closeAllConnections?.();
try { db.close(); } catch { /* closing */ }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the file a moment */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
