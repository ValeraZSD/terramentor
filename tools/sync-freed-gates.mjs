// tools/sync-freed-gates.mjs — a removal that arrives through sync frees the
// stored files no row names any more, on whichever side it arrives
// (server/syncFreed.js), and only those.
//
// Run:  node tools/sync-freed-gates.mjs
//
// Two copies throughout: the site is this app over HTTP on 127.0.0.1 with its
// own two stores, each desktop is a library with a real driver
// (server/syncDriver.js) and its own two stores on disk. The bytes counted are
// the files under those stores.
//
// Asserted:
//   * a course with a document, a card picture and a written answer's photo,
//     removed for good on one side: its files go from the other side's disk
//     with the next round, in both directions, and not a round earlier;
//   * what stays: a file another course, topic, chat or staged source names; a
//     file in Recently deleted (Restore brings the course back whole); a file
//     the library saved before a sync replaced it names, until that copy is
//     gone; a file an edit kept on this computer names, until it is dismissed, and
//     after its Restore while its course is there; a file an import or a
//     grading put there whose row comes later; a file still coming up or down;
//   * a push that failed, or a round cut before its end, frees nothing; the
//     next whole round does;
//   * a library that was emptied, or the wrong one, frees nothing;
//   * a file freed on the site is sent again when a computer that was offline
//     names it in a new row;
//   * the storage number the desktop shows is asked again after a removal;
//   * turning sync off frees what had to wait;
//   * saved libraries that take long to read are read once, not once a file.
//
// No model calls, no network beyond the app on 127.0.0.1.

import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import Database from 'better-sqlite3';

const B = new URL('../server/', import.meta.url).href;

// The app's own modules below read these at import: a scratch library, never a real one.
const scratch = mkdtempSync(join(tmpdir(), 'sync-freed-gates-'));
const SITE = join(scratch, 'site');
process.env.DB_PATH = join(SITE, 'app.db');
process.env.VAULT_ROOT = join(SITE, 'vault');
process.env.DATA_DIR = SITE;
process.env.SECRETS_PATH = join(SITE, 'secrets.json');
mkdirSync(SITE, { recursive: true });
delete process.env.TERRAMENTOR_EXTENSION;
delete process.env.TERRAMENTOR_DESKTOP;

const S = await import(new URL('./lib/syncSim.mjs', import.meta.url).href);
const { default: siteDb } = await import(B + 'database.js');
const { createApp } = await import(B + 'app.js');
const { default: siteVault, mediaStorage: siteMedia } = await import(B + 'vaultStorage.js');
const { LocalDiskDriver } = await import(B + 'blobStore.js');
const { createSyncDriver, CONNECTION_SECRET, LOCAL_CHANGE_WAIT_MS, NEWS_EVERY_MS } = await import(B + 'syncDriver.js');
const { masterPush } = await import(B + 'syncMaster.js');
const { FILE_PART_BYTES } = await import(B + 'syncFiles.js');
const { backupName, takeBackup, emptyLibrary, savedLibraryFiles, savedLibraryReader } = await import(B + 'syncLibrary.js');
const { deviceId } = await import(B + 'syncChanges.js');
const { WIRE_PROTOCOL } = await import(B + 'syncWire.js');
const { purge, restore, softDelete } = await import(B + 'softDelete.js');
const { startSync, stopSync } = await import(B + 'routes/sync.js');
const freed = await import(B + 'syncFreed.js').catch((e) => ({ missing: e }));

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (ok) pass++; else fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)?.slice(0, 1500)}\n        want ${JSON.stringify(want)?.slice(0, 600)}`}`);
};
/**
 * Wait until `read` gives `want`, ten seconds at most. The site deletes files
 * for 200 ms and goes on after a pause, so on a slow disk the rest are still
 * there when a round ends.
 */
const soon = async (read, want) => {
    const until = Date.now() + 10_000;
    while (JSON.stringify(read()) !== JSON.stringify(want) && Date.now() < until) await new Promise(r => setTimeout(r, 10));
};
const unnamed = (copy) => (freed.unnamedFiles?.(copy.db) ?? []).length;
/** Until the site has looked at every file written down, all but `left` that must wait: only then does "it stays" mean anything. */
const siteDone = (left = 0) => soon(() => unnamed(site), left);
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const jpeg = (n = 30_000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(n)]);
const pdf = (n = 60_000) => Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from(randomBytes(n).toString('base64').slice(0, n))]);

// ---- the site: this app, listening ------------------------------------------------------

const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const MASTER = `http://127.0.0.1:${server.address().port}`;
const site = { name: 'the site', db: siteDb, stores: { vault: siteVault, media: siteMedia } };

/** Bytes on disk under a copy's two stores, files still arriving included. */
function bytesOf(copy) {
    let n = 0;
    const walk = (dir) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
            if (e.isDirectory()) walk(join(dir, e.name)); else n += statSync(join(dir, e.name)).size;
        }
    };
    for (const s of Object.values(copy.stores)) walk(s.root);
    return n;
}
const holds = (copy, f) => copy.stores[f.store].exists(f.hash);
const which = (copy, files) => Object.entries(files).filter(([, f]) => holds(copy, f)).map(([k]) => k);

// ---- desktops ---------------------------------------------------------------------------

const template = S.bootTemplate();
let clock = Date.now();
const desktops = [];

function desktop(name) {
    const db = new Database(template);
    db.pragma('foreign_keys = ON');
    const dir = join(scratch, name);
    mkdirSync(dir, { recursive: true });
    const stores = { vault: new LocalDiskDriver(join(dir, 'vault', 'blobs')), media: new LocalDiskDriver(join(dir, 'vault', 'media')) };
    const secrets = new Map();
    const net = { hook: null, requests: [] };
    const driver = createSyncDriver({
        db, stores,
        appBase: 'http://127.0.0.1:47001',
        readSecret: (k) => secrets.get(k) ?? '',
        writeSecret: (k, v) => (v ? secrets.set(k, v) : secrets.delete(k)),
        openBrowser: () => true,
        fetch: async (u, o = {}) => {
            net.requests.push(`${o.method ?? 'GET'} ${new URL(String(u)).pathname}`);
            return (net.hook && await net.hook(String(u), o)) || fetch(u, o);
        },
        now: () => clock, backupDir: dir, computerName: name,
    });
    const d = {
        name, db, dir, stores, secrets, net, driver,
        key: () => JSON.parse(secrets.get(CONNECTION_SECRET)).key,
        /** One round now, to its end. */
        sync: async () => { clock += 60_000; driver.syncNow(); await driver._idle(); return driver.status(); },
    };
    desktops.push(d);
    return d;
}

async function connect(d) {
    const begun = await d.driver.beginConnect({ address: MASTER });
    const p = Object.fromEntries(new URL(begun.url).searchParams);
    const res = await fetch(`${MASTER}/api/sync/connect/offer`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ challenge: p.challenge, state: p.state, name: p.name, return: p.return }),
    });
    const back = new URL((await res.json()).redirect);
    await d.driver.finishConnect({ code: back.searchParams.get('code'), state: back.searchParams.get('state') });
    await d.driver._idle();
}

// ---- a course with files ----------------------------------------------------------------

/** A course on `copy` with a document, a card picture and a written answer's photo, each with its file. */
function course(copy, name, { original = pdf(), picture = jpeg(), photo = jpeg() } = {}) {
    const { db, stores } = copy;
    const run = (sql, ...a) => db.prepare(sql).run(...a);
    const at = new Date(clock).toISOString();
    const put = (store, bytes) => ({ store, hash: stores[store].put(bytes).hash, bytes });
    const files = { original: put('vault', original), picture: put('media', picture), photo: put('vault', photo) };
    const uuid = randomUUID();
    db.transaction(() => {
        const pid = run("INSERT INTO projects (uuid, name, created_at, updated_at, status) VALUES (?, ?, ?, ?, 'active')", uuid, name, at, at).lastInsertRowid;
        const nid = run('INSERT INTO nodes (project_id, title, position, created_at, updated_at) VALUES (?, ?, 0, ?, ?)', pid, `${name}: topic`, at, at).lastInsertRowid;
        run("INSERT INTO media_files (project_id, hash, filename, mime, kind, size, created_at) VALUES (?, ?, 'a.jpg', 'image/jpeg', 'image', ?, ?)", pid, files.picture.hash, picture.length, at);
        run("INSERT INTO documents (node_id, project_id, title, content, file_type, file_hash, file_size, status, created_at) VALUES (?, ?, 'Notes', 'text', 'pdf', ?, ?, 'ready', ?)", nid, pid, files.original.hash, original.length, at);
        run("INSERT INTO paper_attempts (node_id, mode, image_hash, created_at) VALUES (?, 'document', ?, ?)", nid, files.photo.hash, at);
    })();
    return { uuid, name, files };
}
const idOf = (copy, uuid) => copy.db.prepare('SELECT id FROM projects WHERE uuid = ?').pluck().get(uuid);

/** Delete a course as the app does: into Recently deleted. */
function recentlyDeleted(copy, c) {
    if (copy === site) { softDelete('projects', idOf(site, c.uuid)); return; }
    // A desktop here is a library with no app around it: the same marks, by hand.
    const at = new Date(clock).toISOString(), mark = `projects:${c.uuid}`, pid = idOf(copy, c.uuid);
    copy.db.transaction(() => {
        copy.db.prepare('UPDATE nodes SET deleted_at = ?, deleted_by = ? WHERE project_id = ? AND deleted_at IS NULL').run(at, mark, pid);
        copy.db.prepare('UPDATE projects SET deleted_at = ? WHERE id = ?').run(at, pid);
    })();
}
/** Remove it for good, its own files with it where no other row names them. */
function forGood(copy, c) {
    if (copy === site) {
        softDelete('projects', idOf(site, c.uuid)); // only a deleted course goes for good
        if (!purge('projects', idOf(site, c.uuid)).purged) throw new Error(`${c.name} was not removed`);
        return;
    }
    copy.db.prepare('DELETE FROM projects WHERE uuid = ?').run(c.uuid);
    const { db, stores } = copy;
    for (const f of Object.values(c.files)) {
        const named = f.store === 'media' ? db.prepare('SELECT 1 FROM media_files WHERE hash = ?').get(f.hash)
            : db.prepare('SELECT 1 FROM documents WHERE file_hash = ? UNION SELECT 1 FROM paper_attempts WHERE image_hash = ?').get(f.hash, f.hash);
        if (!named) stores[f.store].remove(f.hash);
    }
}
const ALL = ['original', 'picture', 'photo'];

// ============================================================================
startSync({ port: null });
const A = desktop('A');
const Z = desktop('Z');

console.log('--- removed on the computer, freed on the site ---');
{
    await connect(A);
    const keep = course(A, 'Kept');
    const gone = course(A, 'Removed');
    await A.sync();
    check('both courses\' files are on the site', [which(site, keep.files), which(site, gone.files)], [ALL, ALL]);
    const before = bytesOf(site);
    recentlyDeleted(A, gone);
    await A.sync();
    check('in Recently deleted: the site keeps every file', [which(site, gone.files), bytesOf(site)], [ALL, before]);
    forGood(A, gone);
    await A.sync();
    const size = Object.values(gone.files).reduce((n, f) => n + f.bytes.length, 0);
    await siteDone();
    check('removed for good: the site frees its three files', which(site, gone.files), []);
    check('...and nothing else', which(site, keep.files), ALL);
    check('...the bytes on the site drop by exactly those files', before - bytesOf(site), size);
    console.log(`        the site: ${before} bytes before, ${bytesOf(site)} after`);
}

console.log('--- removed on the site, freed on the computer ---');
{
    const gone = course(site, 'From the site');
    await A.sync();
    check('the computer fetched its files', which(A, gone.files), ALL);
    const before = bytesOf(A);
    recentlyDeleted(site, gone);
    await A.sync();
    check('in Recently deleted: the computer keeps every file', which(A, gone.files), ALL);
    restore('projects', idOf(site, gone.uuid));
    await A.sync();
    check('restored: the course is back there with its files', [A.db.prepare('SELECT deleted_at FROM projects WHERE uuid = ?').pluck().get(gone.uuid), which(A, gone.files)], [null, ALL]);
    recentlyDeleted(site, gone);
    forGood(site, gone);
    await A.sync();
    const size = Object.values(gone.files).reduce((n, f) => n + f.bytes.length, 0);
    check('removed for good: the computer frees its three files', which(A, gone.files), []);
    check('...the bytes on the computer drop by exactly those files', before - bytesOf(A), size);
    console.log(`        the computer: ${before} bytes before, ${bytesOf(A)} after`);
}

const LIMIT_MS = 61 * 60_000;
/** The site looks again at what waited, as it does at its start and every ten minutes. */
const siteLooksAgain = async () => { await stopSync(); startSync({ port: null }); };

console.log('--- what another row still names stays ---');
{
    const shared = { original: pdf(), picture: jpeg() };
    const one = course(A, 'One', shared), two = course(A, 'Two', shared);
    const chat = course(A, 'Chat'), staged = course(A, 'Staged');
    await A.sync();
    // A chat and a source not yet added are the site's own rows: they never travel.
    siteDb.prepare("INSERT INTO chat_attachments (name, kind, file_type, file_hash, file_size, created_at) VALUES ('a.pdf', 'file', 'pdf', ?, 1, ?)").run(chat.files.original.hash, new Date().toISOString());
    siteDb.prepare("INSERT INTO staged_documents (id, title, file_type, content, file_hash, created_at) VALUES ('s1', 'S', 'pdf', 'x', ?, ?)").run(staged.files.original.hash, new Date().toISOString());
    for (const c of [one, chat, staged]) forGood(A, c);
    await A.sync();
    await siteDone();
    check('a document and a picture another course names stay', which(site, one.files), ['original', 'picture']);
    check('...and that course is whole', which(site, two.files), ALL);
    await siteDone();
    check('an original a chat names stays', which(site, chat.files), ['original']);
    await siteDone();
    check('an original waiting to be added to a course stays', which(site, staged.files), ['original']);
    forGood(A, two);
    await A.sync();
    await siteDone();
    check('the last course that names them removed too: they go', which(site, two.files), []);
    siteDb.prepare('DELETE FROM chat_attachments').run();
    siteDb.prepare('DELETE FROM staged_documents').run();
}

console.log('--- a card picture a topic shows as its photo too ---');
{
    const picture = jpeg();
    const c = course(A, 'Photos', { picture });
    const pid = idOf(A, c.uuid), nid = A.db.prepare('SELECT id FROM nodes WHERE project_id = ?').pluck().get(pid);
    A.db.prepare("INSERT INTO node_photos (node_id, subject, status, hash, created_at) VALUES (?, 'A thing', 'found', ?, ?)").run(nid, c.files.picture.hash, new Date(clock).toISOString());
    await A.sync();
    A.db.prepare('DELETE FROM media_files WHERE hash = ?').run(c.files.picture.hash);
    await A.sync();
    check('a card picture a topic still shows as its photo stays', which(site, c.files), ALL);
    A.db.prepare('DELETE FROM node_photos WHERE hash = ?').run(c.files.picture.hash);
    await A.sync();
    await siteDone();
    check('...and goes with the photo', which(site, c.files), ['original', 'photo']);
}

console.log('--- a row that changes its file ---');
{
    const c = course(A, 'Changed'), next = pdf();
    await A.sync();
    await connect(Z);
    const hash = A.stores.vault.put(next).hash;
    A.db.prepare('UPDATE documents SET file_hash = ? WHERE file_hash = ?').run(hash, c.files.original.hash);
    await A.sync();
    check('the old file goes from the site, the new one is there', [which(site, c.files), siteVault.exists(hash)], [['picture', 'photo'], true]);
    await Z.sync();
    check('...and from another computer', [which(Z, c.files), Z.stores.vault.exists(hash)], [['picture', 'photo'], true]);
}

console.log('--- the library saved before a sync replaced it ---');
{
    const c = course(A, 'Saved');
    await A.sync();
    const file = join(SITE, backupName(Date.now() - 86_400_000));
    takeBackup(siteDb, file);
    forGood(A, c);
    await A.sync();
    check('the site keeps the files its saved library names: originals, photos and card media', which(site, c.files), ALL);
    await siteLooksAgain();
    check('...at every later look too', which(site, c.files), ALL);
    rmSync(file);
    await siteLooksAgain();
    await siteDone();
    check('...and frees them once that copy is gone', which(site, c.files), []);

    const u = course(A, 'Unreadable');
    await A.sync();
    const broken = join(SITE, backupName(Date.now() - 86_400_000));
    writeFileSync(broken, 'not a library');
    forGood(A, u);
    await A.sync();
    check('a saved library that cannot be read may name any of them: all stay', which(site, u.files), ALL);
    rmSync(broken);
    await siteLooksAgain();
    await siteDone();
    check('...until it is gone', which(site, u.files), []);

    const d = course(site, 'Saved on the computer');
    await A.sync();
    const own = join(A.dir, backupName(clock));
    takeBackup(A.db, own);
    forGood(site, d);
    await A.sync();
    check('the computer keeps what its own saved library names', which(A, d.files), ALL);
    rmSync(own);
    await A.sync();
    check('...until that copy is gone', which(A, d.files), []);
}

console.log('--- saved libraries that take long to read ---');
{
    const list = Array.from({ length: 5 }, () => ({ store: 'vault', hash: site.stores.vault.put(pdf()).hash }));
    // A clock that only the reading moves: on a busy disk two files can take longer than the go.
    let ms = 0;
    const slow = () => { ms += 60; return { vault: new Set(), media: new Set(), unreadable: 0 }; };
    const realNow = performance.now;
    performance.now = () => ms;
    let go;
    try { go = freed.freeUnnamed(siteDb, site.stores, { rounds: false, files: list, forMs: 50, saved: slow }); }
    finally { performance.now = realNow; }
    check('the time it takes to read them is not taken from the go: more than one file goes', go.files > 1, true);
    for (const f of go.left) site.stores.vault.remove(f.hash);

    const dir = join(scratch, 'saved');
    mkdirSync(dir);
    const c = course(site, 'Read once');
    const copy = join(dir, backupName(Date.now() - 86_400_000));
    takeBackup(siteDb, copy);
    const [held, other] = [{ store: 'vault', hash: c.files.original.hash }, { store: 'vault', hash: sha(randomBytes(8)) }];
    let reads = 0, at = 0;
    const names = savedLibraryReader(dir, { read: (d) => { reads++; return savedLibraryFiles(d); }, clock: () => at });
    const ask = (...files) => { const a = names(files); return [files.map(f => a[f.store].has(f.hash)), a.unreadable, reads]; };
    check('it tells a file they name from one they do not', ask(held, other), [[true, false], 0, 1]);
    check('...and asked again, or about some of them, reads nothing', [ask(held, other), ask(other)], [[[true, false], 0, 1], [[false], 0, 1]]);
    const third = { store: 'media', hash: c.files.picture.hash };
    check('...a file not asked about before is looked up', ask(held, third), [[true, true], 0, 2]);
    const second = join(dir, backupName(Date.now()));
    writeFileSync(second, 'not a library');
    check('...a new copy is read, and one that cannot be read is told', ask(held), [[true], 1, 3]);
    check('...not again within the minute', ask(held), [[true], 1, 3]);
    at = 61_000;
    check('...again after it', ask(held), [[true], 1, 4]);
    rmSync(second);
    rmSync(copy);
    check('...and with the copies gone nothing is held', ask(held), [[false], 0, 5]);

    // Changed in place, under the same name.
    writeFileSync(copy, 'not a library');
    check('...a copy that changed in place is read again', [ask(held), (rmSync(copy), takeBackup(siteDb, copy), ask(held))], [[[false], 1, 6], [[true], 0, 7]]);
    rmSync(copy);
    // One written while the others were being read is not missed by the next go.
    let during = () => takeBackup(siteDb, copy);
    const racing = savedLibraryReader(dir, { read: (d) => { const a = savedLibraryFiles(d); during(); during = () => {}; return a; } });
    check('...and one that came during the read is seen by the next look', [racing([held]).vault.size, racing([held]).vault.size], [0, 1]);
    // Held by another program: told as unreadable after one wait, not one for each table.
    const holder = new Database(copy);
    holder.exec('BEGIN EXCLUSIVE');
    const from = performance.now();
    const locked = savedLibraryFiles(dir).unreadable;
    const took = performance.now() - from;
    holder.exec('ROLLBACK');
    holder.close();
    check('a copy another program holds is unreadable after one short wait', [locked, took < 2000], [1, true]);
    rmSync(copy);

    // One damaged table: the names in the others still count.
    const part = join(dir, backupName(Date.now() - 1000));
    takeBackup(siteDb, part);
    const db = new Database(part);
    const roots = db.prepare("SELECT rootpage FROM sqlite_master WHERE tbl_name = 'documents' AND rootpage > 0").pluck().all(); // its indexes too: they hold the names as well
    const page = db.pragma('page_size', { simple: true });
    db.close();
    const bytes = readFileSync(part);
    for (const root of roots) bytes.fill(0xff, (root - 1) * page, root * page);
    writeFileSync(part, bytes);
    const half = savedLibraryFiles(dir);
    check('a copy with a damaged table counts as unreadable, and its card media are still named', [half.unreadable, half.media.has(third.hash)], [1, true]);
    forGood(site, c);
}

console.log('--- a push that failed, a round cut short ---');
{
    const c = course(A, 'Cut');
    await A.sync();
    forGood(A, c);
    // The push reaches the site and fails there before it is written.
    let cut = null;
    A.net.hook = async (url, o) => {
        if (!url.includes('/api/sync/push')) return null;
        const body = JSON.parse(o.body);
        try { masterPush(siteDb, body, { fault: () => { throw new S.Fault('judged'); } }); } catch (e) { cut = e instanceof S.Fault; }
        throw new TypeError('fetch failed');
    };
    await A.sync();
    A.net.hook = null;
    await siteLooksAgain();
    check('a push undone on the site writes no file down and frees none', [cut, unnamed(site), which(site, c.files)], [true, 0, ALL]);
    await A.sync();
    await siteDone();
    check('...sent again, it frees them', which(site, c.files), []);

    // A refused line: the row stays, so do its files.
    const r = course(A, 'Refused');
    await A.sync();
    const refused = masterPush(siteDb, { protocol: WIRE_PROTOCOL, device: deviceId(A.db), lines: [{ t: 'projects', k: r.uuid, g: 'gone', base: null, at: 'no time' }] });
    await siteLooksAgain();
    check('a refused removal frees nothing', [refused.answers?.[0]?.s, unnamed(site), which(site, r.files)], ['refused', 0, ALL]);

    // On the computer: the rows are written, then the network goes before the files.
    const d = course(site, 'Cut on the computer');
    await A.sync();
    const extra = course(site, 'Coming down');
    forGood(site, d);
    A.net.hook = async (url) => { if (url.includes('/api/sync/file')) throw new TypeError('fetch failed'); return null; };
    await A.sync();
    check('the round is cut after its rows: the course is gone here, its files are not', [idOf(A, d.uuid) ?? null, which(A, d.files)], [null, ALL]);
    A.net.hook = null;
    await A.sync();
    check('...the next whole round frees them', which(A, d.files), []);
    check('...and brings what was coming down', which(A, extra.files), ALL);
}

console.log('--- a file on its way ---');
{
    const big = jpeg(2 * FILE_PART_BYTES + 5000);
    const up = course(A, 'Going up', { picture: big }), other = course(A, 'Other');
    let parts = 0;
    A.net.hook = async (url, o) => { if (o.method === 'PUT' && url.includes(up.files.picture.hash) && ++parts > 1) throw new TypeError('fetch failed'); return null; };
    await A.sync();
    check('(an upload stopped after its first part)', siteMedia.partSize(up.files.picture.hash), FILE_PART_BYTES);
    await Z.sync();
    forGood(Z, other);
    await Z.sync();
    await siteDone();
    check('another computer\'s removal leaves the part where it is', [which(site, other.files), siteMedia.partSize(up.files.picture.hash)], [[], FILE_PART_BYTES]);
    A.net.hook = null;
    const before = A.net.requests.length;
    await A.sync();
    check('...the upload goes on from there and is whole', [which(site, up.files), A.net.requests.slice(before).filter(r => r.startsWith('PUT')).length], [ALL, 2]);

    let gets = 0;
    Z.net.hook = async (url, o) => { if ((o.method ?? 'GET') === 'GET' && url.includes(up.files.picture.hash) && ++gets > 1) throw new TypeError('fetch failed'); return null; };
    const going = course(site, 'Goes meanwhile');
    await Z.sync();
    check('(a download stopped after its first part)', Z.stores.media.partSize(up.files.picture.hash), FILE_PART_BYTES);
    // Its row goes too: nothing will ask for the rest, so the part goes.
    const half = course(A, 'Half', { picture: jpeg(2 * FILE_PART_BYTES + 7000) });
    let sent = 0;
    A.net.hook = async (url, o) => { if (o.method === 'PUT' && url.includes(half.files.picture.hash) && ++sent > 1) throw new TypeError('fetch failed'); return null; };
    await A.sync();
    A.net.hook = null;
    check('(a second upload stopped after its first part)', siteMedia.partSize(half.files.picture.hash), FILE_PART_BYTES);
    forGood(A, half);
    await A.sync();
    check('an upload whose row was removed leaves no part behind', siteMedia.partSize(half.files.picture.hash), 0);
    forGood(site, going);
    Z.net.hook = null;
    await Z.sync();
    check('a removal here leaves a download to finish: whole, and the removed course\'s files gone', [which(Z, up.files), which(Z, going.files)], [ALL, []]);
    await A.sync();
}

console.log('--- a course with many files ---');
{
    // One go is short (the app answers nobody meanwhile); the rest follows on its own.
    const c = course(A, 'Many'), pid = idOf(A, c.uuid);
    const many = Array.from({ length: 40 }, () => jpeg(300)).map(bytes => ({ store: 'media', hash: A.stores.media.put(bytes).hash, bytes }));
    A.db.transaction(() => { for (const [i, f] of many.entries()) A.db.prepare("INSERT INTO media_files (project_id, hash, filename, mime, kind, size, created_at) VALUES (?, ?, ?, 'image/jpeg', 'image', 304, ?)").run(pid, f.hash, `${i}.jpg`, new Date(clock).toISOString()); })();
    await A.sync();
    const before = many.filter(f => holds(site, f)).length;
    masterPush(siteDb, { protocol: WIRE_PROTOCOL, device: deviceId(A.db), lines: [{ t: 'projects', k: c.uuid, g: 'gone', base: null, at: new Date(clock + 1000).toISOString() }] });
    const go = freed.freeUnnamed(siteDb, site.stores, { rounds: false, forMs: 0 });
    check('a go that is out of time stops after a file and names the rest', [before, go.files, go.left.length, unnamed(site)], [40, 1, 42, 42]);
    const rest = freed.freeUnnamed(siteDb, site.stores, { rounds: false, files: go.left, forMs: 60_000 });
    check('...the next go takes them', [rest.files, rest.left.length, unnamed(site), many.filter(f => holds(site, f)).length], [42, 0, 0, 0]);
    await A.sync();
    check('...and the computer frees its own', [which(A, c.files), many.filter(f => holds(A, f)).length], [[], 0]);
}

console.log('--- a file put here for a row that comes later ---');
{
    const c = course(A, 'Import');
    await A.sync();
    // An import on the site is being looked over: its picture is one the course has too.
    siteMedia.put(c.files.picture.bytes, { rowLater: true });
    siteDb.prepare("INSERT INTO page_readings (file_hash, page, state) SELECT file_hash, 1, 'read' FROM documents WHERE file_hash IS NOT NULL").run();
    forGood(A, c);
    await A.sync();
    await siteDone(1);
    check('the picture of an import still open stays; the rest goes, with what its scanned pages said', [which(site, c.files), siteDb.prepare('SELECT COUNT(*) FROM page_readings WHERE file_hash NOT IN (SELECT file_hash FROM documents WHERE file_hash IS NOT NULL)').pluck().get()], [['picture'], 0]);
    check('...and is still written down', unnamed(site), 1);
    freed.freeUnnamed?.(siteDb, site.stores, { rounds: false, now: Date.now() + LIMIT_MS, forMs: 60_000 });
    check('...an hour later, with no row come for it, it goes', which(site, c.files), []);

    // Every caller that stores a file (keepFile, storageRoom.js) and writes its row after an await says so.
    const later = { 'ankiMedia.js': 1, 'paper.js': 1, 'routes/bundle.js': 1 };
    const sameTick = { 'chatAttachments.js': 2, 'chatPhotos.js': 1, 'coverCards.js': 1, 'newCard.js': 1, 'stagedDocuments.js': 1, 'topicPhotos.js': 1, 'routes/documents.js': 1, 'spokenLines.js': 1, 'wordRecordings.js': 1 };
    const found = { later: {}, sameTick: {} };
    const files = (dir, at = '') => readdirSync(new URL(dir, B), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(`${dir}${e.name}/`, `${at}${e.name}/`) : e.name.endsWith('.js') ? [`${at}${e.name}`] : []));
    for (const f of files('./')) {
        for (const [, args] of readFileSync(new URL(f, B), 'utf8').matchAll(/(?:(?:vaultStorage|mediaStorage)\.put|(?<!function )\bkeepFile)\(([^)]*)\)/g)) {
            const kind = /rowLater: true/.test(args) ? 'later' : 'sameTick';
            found[kind][f] = (found[kind][f] ?? 0) + 1;
        }
    }
    const sorted = (o) => Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1));
    check('every place that stores a file is known: those whose row comes after an await hold it (a new one: which is it?)',
        [sorted(found.later), sorted(found.sameTick)], [sorted(later), sorted(sameTick)]);
}

console.log('--- every column that names a stored file is known ---');
{
    const { FILE_ROWS } = await import(B + 'storedFiles.js');
    const known = Object.values(FILE_ROWS).flat().map(([t, c]) => `${t}.${c}`);
    // Hashes of texts, tokens and prompts (visual_build_failures.hash: a spec), not of a stored file; page_readings' rows go with their file (vaultBlobs.js).
    const OTHER = /^(base_hash|brief_hash|sid_hash|source_hash|spec_hash|text_hash|token_hash|key_hash|code_hash|content_hash|prompt_hash|input_hash)$/;
    const columns = siteDb.prepare("SELECT m.name AS t, c.name AS c FROM sqlite_master m, pragma_table_info(m.name) c WHERE m.type = 'table' AND m.name NOT LIKE 'sync_%' AND c.name LIKE '%hash%'").all()
        .filter(x => !OTHER.test(x.c)).map(x => `${x.t}.${x.c}`);
    check('a column that holds a hash is in storedFiles.js FILE_ROWS (or is no stored file: name it here)', columns.filter(c => !known.includes(c) && !['visual_build_failures.hash', 'page_readings.file_hash'].includes(c)), []);
    check('...and every one listed is in the schema', known.filter(c => !columns.includes(c)), []);
}

console.log('--- a version kept on this computer ---');
{
    const c = course(site, 'Kept version');
    await A.sync();
    // Edited here while the site removed it: the edit is kept to be opened.
    A.db.prepare("UPDATE documents SET title = 'My title' WHERE file_hash = ?").run(c.files.original.hash);
    forGood(site, c);
    await A.sync();
    await A.sync();
    const kept = A.driver.kept().filter(k => k.table === 'documents');
    check('the document of an edit kept here stays, the rest goes', [kept.length, which(A, c.files)], [1, ['original']]);
    A.driver.forgetKept(kept[0]?.id);
    await A.sync();
    check('...and goes once that version is dismissed', which(A, c.files), []);
}

// Restore waits while the computer's clock is wrong, and the rounds above ran it ahead of the site's.
const ranTo = clock;
clock = Date.now();
console.log('--- a kept card with a picture is restored ---');
{
    const c = course(site, 'Restored card');
    const { hash } = c.files.picture;
    const at = new Date(clock).toISOString(), uuid = randomUUID();
    const nid = siteDb.prepare('SELECT id FROM nodes WHERE project_id = ?').pluck().get(idOf(site, c.uuid));
    siteDb.prepare('INSERT INTO flashcards (uuid, node_id, front, back, media, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(uuid, nid, 'What is this?', 'A cell', JSON.stringify({ front: [{ hash, kind: 'image' }] }), at);
    await A.sync();
    const card = () => A.db.prepare('SELECT front, media FROM flashcards WHERE uuid = ?').get(uuid);
    const listed = () => A.driver.kept().filter(k => k.table === 'flashcards');
    A.db.prepare("UPDATE flashcards SET front = 'My question' WHERE uuid = ?").run(uuid);
    siteDb.prepare('DELETE FROM flashcards WHERE uuid = ?').run(uuid);
    await A.sync();
    await A.sync();
    const [kept] = listed();
    check('the removed card is kept, its picture stays', [listed().length, kept?.restore, card() ?? null, which(A, c.files)], [1, 'ready', null, ALL]);
    check('Restore makes it again', A.driver.restoreKept(kept?.id, kept?.keptAt).ok, true);
    await A.sync();
    await A.sync();
    const back = card();
    check('...with its picture named, and no entry left', [back?.front, back?.media?.includes(hash), listed().length], ['My question', true, 0]);
    check('...the picture is on both sides after the next rounds', [which(A, c.files), which(site, c.files)], [ALL, ALL]);
    check('...and the site holds the card', siteDb.prepare('SELECT front FROM flashcards WHERE uuid = ?').pluck().get(uuid), 'My question');
    forGood(site, c);
    await A.sync();
    check('its course removed for good: the computer frees its files', [listed().length, which(A, c.files)], [0, []]);
}

console.log('--- a kept text naming a file is restored over another ---');
{
    // Two rounds back, so both edits below lie in the past: the site cuts a time ahead of its own clock to now.
    clock = Date.now() - 120_000;
    const c = course(site, 'Replaced text');
    const { hash } = c.files.picture;
    await A.sync();
    const nodeOf = (copy) => copy.db.prepare('SELECT uuid, notes FROM nodes WHERE project_id = ?').get(idOf(copy, c.uuid));
    const { uuid } = nodeOf(site);
    const write = (copy, notes, ms) => copy.db.prepare('UPDATE nodes SET notes = ?, updated_at = ? WHERE uuid = ?').run(notes, new Date(clock + ms).toISOString(), uuid);
    write(A, `Mine: ![](/api/media/${hash})`, 1000);
    // Sync judges by when each was written, to the millisecond: the second must not share the first one's.
    for (const at = Date.now(); Date.now() <= at;) await new Promise(r => setTimeout(r, 2));
    write(site, 'Theirs', 2000);
    await A.sync();
    const listed = () => A.driver.kept().filter(k => k.table === 'nodes');
    const [mine] = listed();
    check('(the older text is kept)', [mine?.restore, nodeOf(A).notes], ['ready', 'Theirs']);
    A.driver.restoreKept(mine?.id, mine?.keptAt);
    const [theirs] = listed();
    check('Restore: the text is back, the one it replaced is listed', [nodeOf(A).notes.includes(hash), listed().length, theirs?.reason], [true, 1, 'replaced']);
    A.driver.restoreKept(theirs?.id, theirs?.keptAt);
    await A.sync();
    check('taken back: the text with the picture is the listed one, and the file stays', [nodeOf(A).notes, listed().length, which(A, c.files)], ['Theirs', 1, ALL]);
    forGood(site, c);
    await A.sync();
    const left = listed();
    check('its course removed for good: only the file that text names waits', [left.length, which(A, c.files)], [1, ['picture']]);
    A.driver.forgetKept(left[0]?.id, left[0]?.keptAt);
    await A.sync();
    check('...until it is dismissed', which(A, c.files), []);
}

clock = ranTo;

console.log('--- a freed file named again by a computer that was away ---');
{
    const c = course(A, 'Common');
    await A.sync();
    await Z.sync();
    check('(both computers and the site hold it)', [which(site, c.files), which(Z, c.files)], [ALL, ALL]);
    // Z, offline, makes a course from the same document and picture; A removes the first one for good.
    const again = course(Z, 'Made offline', { original: c.files.original.bytes, picture: c.files.picture.bytes, photo: c.files.photo.bytes });
    forGood(A, c);
    await A.sync();
    await siteDone();
    check('the site freed them', which(site, c.files), []);
    await Z.sync();
    check('the new course\'s files are sent up again', which(site, again.files), ALL);
    await A.sync();
    check('...and reach the other computer', which(A, again.files), ALL);
}

console.log('--- the storage number ---');
{
    const c = course(A, 'Measured');
    // The site counts a library at most once a minute.
    let counted = null;
    const account = () => {
        if (!counted || clock - counted.at >= 60_000) counted = { at: clock, used: bytesOf(site) };
        return new Response(JSON.stringify({ label: 'me', storage: { used: counted.used, limit: 1e8 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    A.net.hook = async (url) => (url.includes('/api/sync/account') ? account() : null);
    clock += 6 * 60_000;
    await A.sync();
    clock += 6 * 60_000;
    await A.sync();
    const settled = A.driver.status().storage.used;
    check('(the number counts the course)', settled, bytesOf(site));
    forGood(A, c);
    clock -= 30_000; // the removal's round comes 30 seconds after the last count
    A.net.requests.length = 0;
    await A.sync();
    check('the removal\'s own round asks for the number', A.net.requests.filter(r => r.includes('/account')).length, 1);
    const atOnce = A.driver.status().storage.used;
    await soon(() => which(site, c.files), []);
    clock += 71_000;
    A.driver._tick();
    await A.driver._idle();
    const after = A.driver.status().storage.used;
    check('...and once more a minute later, when the site has counted again', [atOnce, after], [settled, bytesOf(site)]);
    check('...it is lower by the removed files', settled - after, Object.values(c.files).reduce((n, f) => n + f.bytes.length, 0));
    clock += 6 * 60_000;
    A.net.requests.length = 0;
    A.driver._tick();
    await A.driver._idle();
    check('...and asked once more only', A.net.requests.filter(r => r.includes('/account')).length, 0);
    A.net.hook = null;
}

console.log('--- turning sync off ---');
{
    const c = course(site, 'Last');
    await Z.sync();
    forGood(site, c);
    course(site, 'Not fetched');
    Z.net.hook = async (url) => { if (url.includes('/api/sync/file')) throw new TypeError('fetch failed'); return null; };
    await Z.sync();
    check('(a cut round left files to free)', [unnamed(Z), which(Z, c.files)], [3, ALL]);
    Z.net.hook = null;
    await Z.driver.disconnect();
    check('turning sync off frees them, and the list goes with the other sync tables', [which(Z, c.files), unnamed(Z)], [[], 0]);
}

console.log('--- an emptied library, or the wrong one ---');
{
    const before = bytesOf(site);
    const wrong = new Database(template);
    check('a library with nothing written down frees nothing beside a full store', freed.freeUnnamed?.(wrong, site.stores, { rounds: false }), { files: 0, bytes: 0, waiting: 0, left: [] });
    wrong.close();
    emptyLibrary(siteDb);
    await siteLooksAgain();
    check('...nor does one that was emptied to be replaced', [bytesOf(site), siteDb.prepare('SELECT COUNT(*) FROM documents').pluck().get()], [before, 0]);
}

// ============================================================================
for (const d of desktops) await d.driver.stop();
await stopSync();
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows holds the database open */ }
process.exit(fail ? 1 : 0);
