// tools/sync-files-gates.mjs — stored files travel between copies of one
// library by the SHA-256 of their bytes (server/syncFiles.js), and every
// route serves a stored file under the type its bytes show.
//
// Run:  node tools/sync-files-gates.mjs
//       node tools/sync-files-gates.mjs --library <terramentor.db> --vault <its vault folder>
//         also sends that library (opened read-only, copied with VACUUM
//         INTO) and every file its rows name (read in place, never written)
//         up to an empty master, and prints the time, memory and requests.
//
// Asserted:
//   * every travelling column that holds a file's hash is a file holder, and
//     the size caps are the app's own;
//   * a desktop's files go up once ("which do you lack?", then parts), a
//     settled library asks nothing, another desktop fetches them, and a
//     restored master is sent them again;
//   * the bar: a file with the wrong bytes for its name is refused and leaves
//     nothing behind; an upload or a fetch cut after a part resumes from the
//     bytes already there; a row whose file has not arrived is counted as
//     waiting and its route answers 404, which the card shows as its
//     placeholder ("picture unavailable", src/components/CardMedia.tsx);
//   * a file of a kind no store holds, too large, or damaged on its own disk
//     stays "on this computer only" with its reason; a master with no room
//     (`over_plan`) is asked again next round;
//   * a first look at many files leaves other work its turns;
//   * hostile requests are refused with a reason;
//   * the routes: card media and a written answer's photo are served under
//     the type their bytes show, an original under its row's kind only when
//     the bytes agree, and bytes that are no picture or sound are not served.
//
// No model calls, no network beyond the app on 127.0.0.1.

import { mkdtempSync, readFileSync, rmSync, statSync, existsSync, openSync, readSync, closeSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import Database from 'better-sqlite3';

const SELF = fileURLToPath(import.meta.url);
const B = new URL('../server/', import.meta.url).href;

// The app's own modules below read these at import: a scratch library, never a real one.
const scratch = mkdtempSync(join(tmpdir(), 'sync-files-gates-'));
process.env.DB_PATH = join(scratch, 'app.db');
process.env.VAULT_ROOT = join(scratch, 'app-vault');
process.env.DATA_DIR = scratch;

const S = await import(new URL('./lib/syncSim.mjs', import.meta.url).href);
const { masterHello, masterPull, masterPush, enableMaster } = await import(B + 'syncMaster.js');
const { syncRound, queueWholeLibrary } = await import(B + 'syncDevice.js');
const { enableSync, disableSync } = await import(B + 'syncChanges.js');
const { WIRE, WIRE_TABLES, WIRE_PROTOCOL } = await import(B + 'syncWire.js');
const F = await import(B + 'syncFiles.js');
const { LocalDiskDriver } = await import(B + 'blobStore.js');
const { originalKind } = await import(B + 'fileKinds.js');

const { check, finish, leave, summary, sizeRunOn, failed } = await import('./lib/syncGate.mjs');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const MB = 1_048_576;

/**
 * A store read in place and never written: the library's own vault. Any
 * write would throw.
 */
class ReadOnlyStore {
    constructor(root) { this.root = root; }
    _path(hash) {
        if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('not a hash');
        return join(this.root, hash.slice(0, 2), hash);
    }
    exists(hash) { return existsSync(this._path(hash)); }
    size(hash) { try { return statSync(this._path(hash)).size; } catch { return null; } }
    readRange(hash, offset, length) {
        const fd = openSync(this._path(hash), 'r');
        try {
            const buf = Buffer.allocUnsafe(length);
            const n = readSync(fd, buf, 0, length, offset);
            return buf.subarray(0, n);
        } finally { closeSync(fd); }
    }
    partSize() { return 0; }
    appendPart() { throw new Error('this store is read only'); }
    readPartRange() { throw new Error('this store is read only'); }
    adoptPart() { throw new Error('this store is read only'); }
    dropPart() { throw new Error('this store is read only'); }
}

// ---- the size run, in its own process -------------------------------------------------
if (process.argv[2] === '--size-run') {
    await sizeRun(process.argv[3], process.argv[4], process.argv[5]);
    rmSync(scratch, { recursive: true, force: true });
    leave();
}

/** Bytes of a kind: a picture, a sound, an original. */
const jpeg = (n = 3000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(n)]);
const png = (n = 3000) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(n)]);
const pdf = (n = 3000) => Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('x'.repeat(n))]);
const html = () => Buffer.from(`<html><body><script>alert(${Math.random()})</script></body></html>`.padEnd(200, ' '));

// ============================================================================
console.log('--- what travels ---');
{
    const hashColumns = WIRE_TABLES.flatMap(t => Object.entries(WIRE[t]).filter(([, s]) => s.kind === 'hash').map(([c]) => `${t}.${c}`)).sort();
    check('every travelling column holding a file\'s hash is a file holder', F.FILE_HOLDERS.map(h => `${h.table}.${h.column}`).sort(), hashColumns);
    const constant = (file, name) => {
        const m = new RegExp(`export const ${name} = ([0-9 *]+);`).exec(readFileSync(new URL(`../server/${file}`, import.meta.url), 'utf8'));
        return m ? m[1].split('*').reduce((a, b) => a * Number(b.trim()), 1) : null;
    };
    check('an original travels up to the size the app keeps one (extract.js MAX_FILE_BYTES)', F.FILE_CAPS.vault, constant('extract.js', 'MAX_FILE_BYTES'));
    check('a card\'s file up to the size an import takes (ankiMedia.js MAX_MEDIA_BYTES)', F.FILE_CAPS.media, constant('ankiMedia.js', 'MAX_MEDIA_BYTES'));
    check('a part fits the sync path\'s 2 MB', F.FILE_PART_BYTES, 2 * MB);
    check('text that starts like a picture or a sound is still text', [Buffer.from('BMI notes for the week\n'), Buffer.from('ID3 is a tag format\n'), Buffer.from('\ufeffnotes in UTF-16\n', 'utf16le')].map(originalKind), ['text', 'text', 'text']);
}

const template = S.bootTemplate();

/** A master and desktops, each with its own two stores on disk. */
function world({ desktops = 2 } = {}) {
    const sim = { rng: S.rngOf(11), now: S.EPOCH, step: 0, created: new Map(), goneEver: new Set(), exempt: new Set(), log: [], did: '' };
    const dir = mkdtempSync(join(scratch, 'world-'));
    const storesOf = (name) => ({ vault: new LocalDiskDriver(join(dir, name, 'blobs')), media: new LocalDiskDriver(join(dir, name, 'media')) });
    const master = new S.Copy(sim, 'master', template, { master: true });
    master.stores = storesOf('master');
    const ds = Array.from({ length: desktops }, (_, i) => {
        const d = new S.Copy(sim, `desktop${i + 1}`, template);
        d.stores = storesOf(d.name);
        return d;
    });
    const requests = [];
    const opts = { allow: null, cut: null };
    const net = {
        hello: (req) => masterHello(master.db, req, { now: sim.now }),
        push: (req) => masterPush(master.db, req, { now: sim.now }),
        pull: (req) => masterPull(master.db, req, { now: sim.now }),
        files: (req) => { requests.push(['files', req]); return F.masterFiles(master.db, master.stores, req, { allow: opts.allow, now: sim.now }); },
        put: (req, bytes) => { requests.push(['put', req, bytes.length]); return F.masterFilePut(master.db, master.stores, req, bytes, { allow: opts.allow }); },
        get: (req) => { requests.push(['get', req]); return F.masterFileGet(master.db, master.stores, req); },
    };
    const w = {
        sim, master, ds, net, opts, requests,
        rows: (d) => syncRound(d.db, net, { now: sim.now }),
        files: (d, o = {}) => F.fileRound(d.db, d.stores, net, { now: sim.now, ...o }),
        both: async (d) => { await w.rows(d); return w.files(d); },
        close: () => { for (const c of [master, ...ds]) c.db.close(); rmSync(dir, { recursive: true, force: true }); },
    };
    return w;
}

const idOf = (c, table, uuid) => c.one(`SELECT id FROM ${table} WHERE uuid = ?`, uuid)?.id;

/** A course with a topic on `c`, and in it a card picture, an original and a written answer's photo. */
function course(c, { picture = jpeg(), original = pdf(), photo = png() } = {}) {
    const at = c.iso();
    const P = c.sim.rng.uuid(), X = c.sim.rng.uuid();
    const files = {
        picture: { store: 'media', hash: c.stores.media.put(picture).hash, bytes: picture },
        original: { store: 'vault', hash: c.stores.vault.put(original).hash, bytes: original },
        photo: { store: 'vault', hash: c.stores.vault.put(photo).hash, bytes: photo },
    };
    c.stamp(() => {
        c.run("INSERT INTO projects (uuid, name, created_at, updated_at, status) VALUES (?, 'Course', ?, ?, 'active')", P, at, at);
        const pid = idOf(c, 'projects', P);
        c.run("INSERT INTO nodes (uuid, project_id, title, position, created_at, updated_at) VALUES (?, ?, 'Topic', 0, ?, ?)", X, pid, at, at);
        const nid = idOf(c, 'nodes', X);
        c.run("INSERT INTO media_files (uuid, project_id, hash, filename, mime, kind, size, created_at) VALUES (?, ?, ?, 'a.jpg', 'image/jpeg', 'image', ?, ?)",
            c.sim.rng.uuid(), pid, files.picture.hash, picture.length, at);
        c.run("INSERT INTO documents (uuid, node_id, project_id, title, content, file_type, file_hash, file_size, status, created_at) VALUES (?, ?, ?, 'Notes', 'text', 'pdf', ?, ?, 'ready', ?)",
            c.sim.rng.uuid(), nid, pid, files.original.hash, original.length, at);
        c.run("INSERT INTO paper_attempts (uuid, node_id, mode, image_hash, created_at) VALUES (?, ?, 'document', ?, ?)",
            c.sim.rng.uuid(), nid, files.photo.hash, at);
    });
    return { P, X, files };
}
const holds = (c, f) => c.stores[f.store].exists(f.hash) && c.stores[f.store].readBuffer(f.hash).equals(f.bytes);
const marks = (c) => c.all('SELECT state, reason FROM sync_files ORDER BY state, reason').map(m => `${m.state}${m.reason ? `:${m.reason}` : ''}`);
const req = (d, extra) => ({ protocol: WIRE_PROTOCOL, device: d.device, ...extra });

// ============================================================================
console.log('--- a first look at many files leaves the app its turns ---');
{
    const w = world({ desktops: 1 });
    const [d] = w.ds;
    course(d);
    await w.rows(d);
    // Each file takes longer to read than a slice lasts, so a turn is due
    // between any two of them, however fast or slow this machine is.
    let reading = 0, turnsBetween = 0, asked = false;
    const slow = (store) => new Proxy(store, { get: (t, k) => k !== 'readRange' ? (typeof t[k] === 'function' ? t[k].bind(t) : t[k]) : (...a) => {
        if (!asked && a[1] === 0) reading++;
        const until = performance.now() + 25;
        while (performance.now() < until) { /* a slow disk */ }
        return t.readRange(...a);
    } });
    const stores = { vault: slow(d.stores.vault), media: slow(d.stores.media) };
    let done = false;
    const other = () => { if (done || asked) return; if (reading > 0) turnsBetween++; setImmediate(other); };
    setImmediate(other);
    const r = await F.fileRound(d.db, stores, { ...w.net, files: (q) => { asked = true; return w.net.files(q); } }, { now: w.sim.now });
    done = true;
    check('other work runs between two files, before the master is asked anything', turnsBetween >= 2, true);
    check('...and every file still goes up', [r.sent, r.waiting, r.local], [3, 0, 0]);
    w.close();
}
{
    // One slice at least per file looked at, so there is a pause between any two.
    const slow = (store, each) => new Proxy(store, { get: (t, k) => typeof t[k] !== 'function' ? t[k] : (...a) => {
        const out = t[k](...a);
        if (k === 'size' || k === 'exists') { each(k, a[0]); const until = performance.now() + 25; while (performance.now() < until) { /* a slow disk */ } }
        return out;
    } });
    const slowOf = (d, each) => ({ vault: slow(d.stores.vault, each), media: slow(d.stores.media, each) });
    const w = world({ desktops: 2 });
    const [d, d2] = w.ds;
    const c = course(d);
    await w.rows(d);

    let looked = 0, stop = false;
    const cut = await F.fileRound(d.db, slowOf(d, () => { looked++; setImmediate(() => { stop = true; }); }), w.net, { now: w.sim.now, stopped: () => stop }).then(() => 'done', (e) => e.kind);
    check('turned off meanwhile, it ends at the next pause, with nothing asked', [cut, looked, w.requests.length], ['stopped', 1, 0]);

    let turnsBetween = 0, counted = 0;
    const state = await F.fileState(d.db, slowOf(d, () => { counted++; setImmediate(() => { if (counted < 3) turnsBetween++; }); }));
    check('the count after a round leaves its turns too', [state.here, turnsBetween], [3, 2]);

    // The person deletes the original while the look goes on: after its own
    // turn in the look, and on the other computer before it.
    const gone = c.files.original.hash;
    const remove = (x) => { x.run('DELETE FROM documents WHERE file_hash = ?', gone); x.stores.vault.remove(gone); };
    const r = await F.fileRound(d.db, d.stores, { ...w.net, files: (q) => { const out = w.net.files(q); remove(d); return out; } }, { now: w.sim.now });
    check('a file deleted here after the look is left out, the others go up', [r.sent, w.requests.some(q => q[0] === 'put' && q[1].hash === gone)], [2, false]);

    w.master.stores.vault.put(c.files.original.bytes);
    await w.rows(d2);
    let first = true;
    const r2 = await F.fileRound(d2.db, slowOf(d2, () => { if (first) { first = false; setImmediate(() => remove(d2)); } }), w.net, { now: w.sim.now });
    check('a file whose last row was deleted here is not fetched again', [r2.fetched, d2.stores.vault.exists(gone)], [2, false]);
    w.close();
}
{
    // The same between two parts of a file larger than one.
    const w = world({ desktops: 2 });
    const [d, d2] = w.ds;
    const c = course(d, { original: pdf(5 * MB) });
    const gone = c.files.original.hash;
    const remove = (x) => { x.run('DELETE FROM documents WHERE file_hash = ?', gone); x.stores.vault.remove(gone); };
    await w.rows(d);
    await w.rows(d2);
    let parts = 0;
    const r = await F.fileRound(d.db, d.stores, { ...w.net, put: (q, bytes) => { const out = w.net.put(q, bytes); if (q.hash === gone && ++parts === 1) remove(d); return out; } }, { now: w.sim.now });
    check('a file deleted here between two parts ends its upload, and the others go up', [parts, r.sent], [1, 2]);

    w.master.stores.vault.put(c.files.original.bytes);
    parts = 0;
    const r2 = await F.fileRound(d2.db, d2.stores, { ...w.net, get: (q) => { const out = w.net.get(q); if (q.hash === gone && ++parts === 2) remove(d2); return out; } }, { now: w.sim.now });
    check('...and one deleted during its download leaves nothing behind', [parts, r2.fetched, d2.stores.vault.exists(gone), d2.stores.vault.partSize(gone)], [2, 2, false, 0]);
    w.close();
}

// ============================================================================
console.log('--- the round ---');
{
    const w = world();
    const [d1, d2] = w.ds;
    const { files } = course(d1);
    const all = Object.values(files);
    const r1 = await w.both(d1);
    check('a desktop\'s three files go up: one ask, one part each', [r1.sent, r1.requests, r1.bytesUp, r1.waiting, r1.local],
        [3, 4, all.reduce((n, f) => n + f.bytes.length, 0), 0, 0]);
    check('...the master holds each under its name, byte for byte', all.map(f => holds(w.master, f)), [true, true, true]);
    check('...marked as on both sides', marks(d1), ['both', 'both', 'both']);
    w.requests.length = 0;
    const again = await w.files(d1);
    check('a settled library asks nothing', [again.requests, w.requests.length], [0, 0]);

    await w.rows(d2);
    const before = await F.fileState(d2.db, d2.stores);
    check('rows arrive before their files: three wait, none here', [before.named, before.here, before.waiting], [3, 0, 3]);
    const r2 = await w.files(d2);
    check('...the other desktop fetches them, a part each', [r2.fetched, r2.requests, r2.waiting], [3, 3, 0]);
    check('...byte for byte', all.map(f => holds(d2, f)), [true, true, true]);
    check('...and nothing waits', (await F.fileState(d2.db, d2.stores)).waiting, 0);

    // Cut short on the site's disk: another computer that has it whole sends it again.
    writeFileSync(w.master.stores.vault.pathFor(files.original.hash), files.original.bytes.subarray(0, 40));
    const ask = { files: [{ store: 'vault', hash: files.original.hash, size: files.original.bytes.length }] };
    check('a file the site holds cut short is asked for again', (await w.net.files(req(d2, ask))).answers?.[0]?.lack, true);
    w.net.put(req(d2, { store: 'vault', hash: files.original.hash, size: files.original.bytes.length, offset: 0 }), files.original.bytes);
    check('...and is whole after it', holds(w.master, files.original), true);
    ask.files[0].size = 40;
    check('...while a computer whose own copy is the short one is told the site has it', (await w.net.files(req(d2, ask))).answers?.[0]?.have, true);

    // A file the site itself stored (an upload on the master) comes down too.
    const siteFile = jpeg();
    const siteHash = w.master.stores.media.put(siteFile).hash;
    w.master.stamp(() => w.master.run("INSERT INTO media_files (uuid, project_id, hash, filename, mime, kind, created_at) VALUES (?, ?, ?, 'b.jpg', 'image/jpeg', 'image', ?)",
        w.sim.rng.uuid(), idOf(w.master, 'projects', w.master.one('SELECT uuid FROM projects').uuid), siteHash, w.master.iso()));
    const r3 = await w.both(d1);
    check('a file stored on the site comes down to a desktop', [r3.fetched, holds(d1, { store: 'media', hash: siteHash, bytes: siteFile })], [1, true]);

    // A row removed for good takes its mark with it (its file: sync-freed-gates.mjs).
    w.sim.now += 60_000;
    d1.stamp(() => d1.run('DELETE FROM paper_attempts'));
    await w.both(d1);
    check('a file no row names any more loses its mark', d1.one("SELECT COUNT(*) AS n FROM sync_files WHERE hash = ?", files.photo.hash).n, 0);
    w.close();
}

console.log('--- the bar: wrong bytes, resume, placeholder ---');
{
    const w = world();
    const [d1, d2] = w.ds;
    const big = jpeg(5 * MB);
    const { files } = course(d1, { picture: big });
    await w.rows(d1);

    // Wrong bytes for the name, straight at the master.
    const wrong = { store: 'vault', hash: files.original.hash, size: 4000 };
    const res = F.masterFilePut(w.master.db, w.master.stores, req(d1, { ...wrong, offset: 0 }), pdf(3991));
    check('a file whose bytes do not hash to its name is refused', res, { refused: 'damaged' });
    const unnamed = pdf(500);
    w.master.stores.vault.put(unnamed);
    check('a file no row names is not told to be here', F.masterFilePut(w.master.db, w.master.stores, req(d1, { store: 'vault', hash: sha(unnamed), size: 500, offset: 0 }), Buffer.alloc(1)), { refused: 'not_named' });
    check('...nothing stored under the name, no part left', [w.master.stores.vault.exists(wrong.hash), w.master.stores.vault.partSize(wrong.hash)], [false, 0]);
    const long = { store: 'media', hash: files.picture.hash, size: 3 * MB };
    const first = F.masterFilePut(w.master.db, w.master.stores, req(d1, { ...long, offset: 0 }), jpeg(2 * MB - 4));
    const last = F.masterFilePut(w.master.db, w.master.stores, req(d1, { ...long, offset: 2 * MB }), randomBytes(MB));
    check('...and so is one sent in parts, at its last part', [first, last], [{ from: 2 * MB }, { refused: 'damaged' }]);
    check('...its parts dropped', [w.master.stores.media.exists(long.hash), w.master.stores.media.partSize(long.hash)], [false, 0]);
    const html1 = html();
    const htmlHash = sha(html1);
    d1.stamp(() => d1.run("INSERT INTO media_files (uuid, project_id, hash, filename, mime, kind, created_at) VALUES (?, ?, ?, 'c.png', 'image/png', 'image', ?)",
        w.sim.rng.uuid(), d1.one('SELECT id FROM projects').id, htmlHash, d1.iso()));
    await w.rows(d1);
    check('a page in a picture\'s place is refused for its bytes, whatever its row says',
        F.masterFilePut(w.master.db, w.master.stores, req(d1, { store: 'media', hash: htmlHash, size: html1.length, offset: 0 }), html1), { refused: 'wrong_type' });
    check('...and not kept', w.master.stores.media.exists(htmlHash), false);
    d1.stamp(() => d1.run('DELETE FROM media_files WHERE hash = ?', htmlHash));
    await w.rows(d1);

    // An upload cut after its first part resumes there.
    let parts = 0;
    const cut = await w.files(d1, { fault: (p) => { if (p === 'part' && ++parts === 1) throw new S.Fault('cut'); } }).catch(e => e);
    check('an upload cut after a part', cut instanceof S.Fault, true);
    check('...the master keeps the part it has', w.master.stores.media.partSize(files.picture.hash), 2 * MB);
    const ask = await F.masterFiles(w.master.db, w.master.stores, req(d1, { files: [{ store: 'media', hash: files.picture.hash, size: big.length }] }));
    check('...and an ask names the offset it holds', ask.answers, [{ lack: true, from: 2 * MB }]);
    w.requests.length = 0;
    const resumed = await w.files(d1);
    const puts = w.requests.filter(r => r[0] === 'put' && r[1].hash === files.picture.hash).map(r => r[1].offset);
    check('...the next round sends only what is missing', puts, [2 * MB, 4 * MB]);
    check('...and the file is whole on the master', [resumed.waiting, holds(w.master, files.picture), w.master.stores.media.partSize(files.picture.hash)], [0, true, 0]);

    // The master loses it again; a recheck finds out and its upload is cut:
    // the old "on both sides" mark must not keep the next round from resuming.
    w.master.stores.media.remove(files.picture.hash);
    parts = 0;
    const cut3 = await w.files(d1, { recheck: true, fault: (p) => { if (p === 'part' && ++parts === 1) throw new S.Fault('cut'); } }).catch(e => e);
    w.requests.length = 0;
    await w.files(d1);
    const puts2 = w.requests.filter(r => r[0] === 'put' && r[1].hash === files.picture.hash).map(r => r[1].offset);
    check('a recheck that finds a settled file gone from the master and is cut: an ordinary round resumes it',
        [cut3 instanceof S.Fault, puts2, holds(w.master, files.picture)], [true, [2 * MB, 4 * MB], true]);

    check('a recheck cut short is still due; one that ended is not, for a day', [
        F.recheckDue(d1.db, w.sim.now), (await w.files(d1, { recheck: true })).waiting, F.recheckDue(d1.db, w.sim.now),
        F.recheckDue(d1.db, w.sim.now + F.RECHECK_EVERY_MS), F.recheckDue(d1.db, w.sim.now - 60_000),
    ], [true, 0, false, true, true]);

    // A fetch cut after its first part resumes there too.
    await w.rows(d2);
    parts = 0;
    const cut2 = await w.files(d2, { fault: (p) => { if (p === 'part' && ++parts === 1) throw new S.Fault('cut'); } }).catch(e => e);
    check('a fetch cut after a part keeps it', [cut2 instanceof S.Fault, d2.stores.media.partSize(files.picture.hash)], [true, 2 * MB]);

    // Meanwhile the row is there and its file is not: the placeholder.
    const state = await F.fileState(d2.db, d2.stores);
    check('a row whose file has not arrived is counted as waiting', [state.waiting >= 1, d2.stores.media.exists(files.picture.hash)], [true, false]);
    w.requests.length = 0;
    await w.files(d2);
    const gets = w.requests.filter(r => r[0] === 'get' && r[1].hash === files.picture.hash).map(r => r[1].offset);
    check('...the next round fetches from where it stopped', gets, [2 * MB, 4 * MB]);
    check('...and the file is whole here', [holds(d2, files.picture), d2.stores.media.partSize(files.picture.hash)], [true, 0]);

    // Another program takes the whole part just before it is put under its name.
    const taken = (store) => { store.adoptPart = function (h) { delete store.adoptPart; this.dropPart(h); return this.adoptPart(h); }; };
    w.master.stores.media.remove(files.picture.hash); taken(w.master.stores.media);
    const again = await w.files(d1, { recheck: true });
    check('a part that vanished on the master is no stored file: it is sent again', [again.sent, holds(w.master, files.picture)], [1, true]);
    d2.stores.media.remove(files.picture.hash); await w.files(d2, { recheck: 'settled', fault: () => { throw new S.Fault('cut'); } }).catch(() => {});
    taken(d2.stores.media);
    const gone = await w.files(d2);
    check('...nor is one that vanished here: it waits, and the next round fetches it', [gone.fetched, gone.waiting, (await w.files(d2)).fetched, holds(d2, files.picture)], [0, 1, 1, true]);

    // A fetch cut, and its row then deleted: no round visits that part again,
    // so a week without an append drops it here as on the master.
    const orphan = sha(Buffer.from('a fetch whose row was deleted'));
    const fresh = sha(Buffer.from('a fetch still going'));
    d2.stores.media.appendPart(orphan, Buffer.alloc(16));
    d2.stores.media.appendPart(fresh, Buffer.alloc(16));
    // One pinned instant: the round's clock and both parts' times.
    const T = w.sim.now;
    const weekAgo = new Date(T - F.STALE_PART_MS - 60_000);
    const minuteAgo = new Date(T - 60_000);
    utimesSync(d2.stores.media._partFor(orphan), weekAgo, weekAgo);
    utimesSync(d2.stores.media._partFor(fresh), minuteAgo, minuteAgo);
    await w.files(d2, { now: T });
    check('a part here untouched for a week is dropped by a round; a recent one stays',
        [d2.stores.media.partSize(orphan), d2.stores.media.partSize(fresh)], [0, 16]);
    d2.stores.media.dropPart(fresh);

    // A part here longer than the file: dropped, and the file fetched whole.
    d2.stores.media.remove(files.picture.hash);
    d2.stores.media.appendPart(files.picture.hash, Buffer.alloc(big.length + 10));
    await w.files(d2, { recheck: true });
    await w.files(d2);
    check('a file lost from this disk is fetched again on a recheck; a part longer than the file is dropped first', [holds(d2, files.picture), d2.stores.media.partSize(files.picture.hash)], [true, 0]);

    // A master that sends wrong bytes: dropped, fetched again whole.
    const d3 = new S.Copy(w.sim, 'desktop3', template);
    d3.stores = { vault: new LocalDiskDriver(join(scratch, 'd3', 'blobs')), media: new LocalDiskDriver(join(scratch, 'd3', 'media')) };
    await w.rows(d3);
    const liar = { ...w.net, get: (r) => { const a = w.net.get(r); return a.data ? { ...a, data: Buffer.alloc(a.data.length, 7) } : a; } };
    const lied = await F.fileRound(d3.db, d3.stores, liar, { now: w.sim.now });
    check('bytes from the master that do not hash to their name are dropped', [lied.fetched, d3.stores.media.exists(files.picture.hash), d3.stores.media.partSize(files.picture.hash)], [0, false, 0]);
    const liedAgain = await F.fileRound(d3.db, d3.stores, liar, { now: w.sim.now });
    check('...and not fetched again every round', [liedAgain.requests, (await F.fileState(d3.db, d3.stores)).refused.length > 0], [0, true]);
    let fetches = 0;
    await F.fileRound(d3.db, d3.stores, { ...liar, get: (r) => { fetches++; return liar.get(r); } }, { now: w.sim.now, recheck: 'settled' });
    check('...nor by the daily look', fetches, 0);
    await F.fileRound(d3.db, d3.stores, w.net, { now: w.sim.now, recheck: true });
    check('...a recheck asks the master again', holds(d3, files.picture), true);
    // A master holding an original over this computer's cap (a bundle takes
    // larger ones): refused once, not asked for every round.
    const d4 = new S.Copy(w.sim, 'desktop4', template);
    d4.stores = { vault: new LocalDiskDriver(join(scratch, 'd4', 'blobs')), media: new LocalDiskDriver(join(scratch, 'd4', 'media')) };
    await w.rows(d4);
    const huge = { ...w.net, get: (r) => (r.store === 'vault' ? { size: F.FILE_CAPS.vault + 1, data: Buffer.alloc(16) } : w.net.get(r)) };
    await F.fileRound(d4.db, d4.stores, huge, { now: w.sim.now });
    const hugeAgain = await F.fileRound(d4.db, d4.stores, huge, { now: w.sim.now });
    check('a file over this computer\'s cap from the master is refused once, not fetched every round',
        [marks(d4).filter(m => m === 'refused:too_large').length, hugeAgain.requests, d4.stores.vault.partSize(files.original.hash)], [2, 0, 0]);
    // ...and the master sends none of its bytes: the cap holds on the wire too.
    let read = false;
    const bigThere = { ...w.master.stores, vault: { ...w.master.stores.vault, size: () => F.FILE_CAPS.vault + 1, readRange: () => { read = true; return Buffer.alloc(16); } } };
    const served = F.masterFileGet(w.master.db, bigThere, req(d4, { store: 'vault', hash: files.original.hash, offset: 0 }));
    check('a master asked for a file over the cap answers its size and no bytes', [served, read], [{ refused: 'too_large', size: F.FILE_CAPS.vault + 1 }, false]);
    d4.db.close();
    d3.db.close();
    w.close();
}

console.log('--- on this computer only ---');
{
    const w = world();
    const [d1] = w.ds;
    const { files } = course(d1);
    // A file damaged on this disk: its bytes no longer hash to its name.
    const damaged = join(d1.stores.vault.root, files.photo.hash.slice(0, 2), files.photo.hash);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(damaged, png(10));
    await w.rows(d1);
    w.opts.allow = ({ store }) => (store === 'vault' ? 'over_plan' : null);
    const r = await w.files(d1);
    check('a damaged file and files over the plan stay on this computer, with why', [r.sent, r.local, marks(d1)],
        [1, 2, ['both', 'local:damaged', 'local:over_plan']]);
    check('...listed for the Sync screen', (await F.fileState(d1.db, d1.stores)).local.map(l => l.reason).sort(), ['damaged', 'over_plan']);
    // The daily look is only for files on both sides.
    const { vault } = d1.stores, read = [];
    const readRange = vault.readRange;
    vault.readRange = function (hash, ...rest) { read.push(hash); return readRange.call(this, hash, ...rest); };
    await w.files(d1, { recheck: 'settled' });
    delete vault.readRange;
    check('...and the daily look does not read the damaged one whole again', [read.includes(files.photo.hash), marks(d1)], [false, ['both', 'local:damaged', 'local:over_plan']]);
    w.opts.allow = null;
    const r2 = await w.files(d1);
    check('the master has room again: the file over the plan goes up next round, the damaged one never', [r2.sent, marks(d1)],
        [1, ['both', 'both', 'local:damaged']]);
    check('...the damaged bytes are not on the master', w.master.stores.vault.exists(files.photo.hash), false);
    writeFileSync(damaged, files.photo.bytes);
    const r3 = await w.files(d1, { recheck: true });
    check('a file mended on this disk goes up on a recheck', [r3.sent, marks(d1), holds(w.master, files.photo)], [1, ['both', 'both', 'both'], true]);
    // Mended while the master does not name it yet: no longer kept here.
    const later = jpeg(50);
    const laterHash = d1.stores.media.put(later).hash;
    d1.stamp(() => d1.run("INSERT INTO media_files (uuid, project_id, hash, filename, mime, kind, created_at) VALUES (?, ?, ?, 'l.jpg', 'image/jpeg', 'image', ?)",
        w.sim.rng.uuid(), d1.one('SELECT id FROM projects').id, laterHash, d1.iso()));
    const laterPath = join(d1.stores.media.root, laterHash.slice(0, 2), laterHash);
    writeFileSync(laterPath, jpeg(50));
    await w.files(d1);
    writeFileSync(laterPath, later);
    await w.files(d1, { recheck: true });
    await w.rows(d1);
    const r4 = await w.files(d1);
    check('a file mended before its row reached the master goes up in an ordinary round', [r4.sent, holds(w.master, { store: 'media', hash: laterHash, bytes: later })], [1, true]);
    const tooBig = await F.masterFiles(w.master.db, w.master.stores, req(d1, { files: [{ store: 'media', hash: files.picture.hash.replace(/^./, 'f'), size: F.FILE_CAPS.media + 1 }] }));
    check('a file over the store\'s cap is refused at the ask', tooBig.answers, [{ refused: 'too_large' }]);
    w.close();
}

console.log('--- a restored master ---');
{
    const w = world({ desktops: 1 });
    const [d1] = w.ds;
    const backup = w.master.db.serialize();
    const { files } = course(d1);
    await w.both(d1);
    // The site restored last night's backup: its rows and its files are older than the course.
    w.master.db.close();
    w.master.db = new Database(backup);
    w.master.db.pragma('foreign_keys = ON');
    for (const f of Object.values(files)) w.master.stores[f.store].remove(f.hash);
    w.sim.now += 60_000;
    const rows = await w.rows(d1);
    const r = await w.files(d1);
    check('a desktop sends its files again to a restored master', [rows.restored, r.sent, Object.values(files).map(f => holds(w.master, f))], [true, 3, [true, true, true]]);
    // Its files restored from an older backup than its rows: the rows look
    // whole, so only a recheck finds the files gone.
    for (const f of Object.values(files)) w.master.stores[f.store].remove(f.hash);
    const ordinary = await w.files(d1);
    const rechecked = await w.files(d1, { recheck: true });
    check('files gone from the master while its rows stayed: an ordinary round sends none, a recheck sends them again',
        [ordinary.requests, rechecked.sent, Object.values(files).map(f => holds(w.master, f))], [0, 3, [true, true, true]]);
    w.close();
}

console.log('--- hostile requests ---');
{
    const w = world({ desktops: 1 });
    const [d1] = w.ds;
    const { files } = course(d1);
    await w.rows(d1);
    const m = w.master;
    const put = (extra, bytes = jpeg(10)) => F.masterFilePut(m.db, m.stores, req(d1, extra), bytes).refused;
    const h = files.picture.hash;
    check('a store other than vault or media', put({ store: '../x', hash: h, size: 10, offset: 0 }), 'bad_value');
    check('a name that is not a SHA-256', put({ store: 'media', hash: '../../etc/passwd', size: 10, offset: 0 }), 'bad_value');
    check('a part larger than 2 MB', put({ store: 'media', hash: h, size: 3 * MB, offset: 0 }, Buffer.alloc(2 * MB + 1)), 'bad_value');
    check('a part past the file\'s end', put({ store: 'media', hash: h, size: 10, offset: 5 }), 'bad_value');
    check('no bytes', put({ store: 'media', hash: h, size: 10, offset: 0 }, 'abc'), 'bad_value');
    check('a file no row here names', put({ store: 'media', hash: sha(Buffer.from('x')), size: 14, offset: 0 }), 'not_named');
    check('...nor is it served', F.masterFileGet(m.db, m.stores, req(d1, { store: 'media', hash: sha(Buffer.from('x')), offset: 0 })).refused, 'not_named');
    check('an ask of more than 500 files', (await F.masterFiles(m.db, m.stores, req(d1, { files: Array(501).fill({ store: 'media', hash: h, size: 1 }) }))).refused, 'bad_value');
    check('a protocol this master cannot speak', (await F.masterFiles(m.db, m.stores, { protocol: WIRE_PROTOCOL + 1, device: d1.device, files: [] })).refused, 'update_needed');
    check('a library that is not a master', (await F.masterFiles(d1.db, d1.stores, req(d1, { files: [] }))).refused, 'not_master');
    const odd = await F.masterFiles(m.db, m.stores, req(d1, { files: [null, { store: 'media', hash: h, size: -1 }, { store: 'media', hash: h, size: 1.5 }] }));
    check('malformed entries each get bad_value', odd.answers.map(a => a.refused), ['bad_value', 'bad_value', 'bad_value']);
    check('a get past the file\'s end', F.masterFileGet(m.db, m.stores, req(d1, { store: 'media', hash: h, offset: -1 })).refused, 'bad_value');
    const stray = jpeg(20);
    m.stores.media.put(stray);
    check('a file the master holds but no row names is not confirmed', (await F.masterFiles(m.db, m.stores, req(d1, { files: [{ store: 'media', hash: sha(stray), size: stray.length }] }))).answers, [{ refused: 'not_named' }]);
    // Files asked about at another length are read whole here. On a slow disk (each
    // part 30 ms by this clock) the app still answers others between two parts.
    await w.files(d1);
    const clock = performance.now;
    let ms = 0, turns = 0, asking = true;
    performance.now = () => (ms += 30);
    (function other() { if (asking) { turns++; setImmediate(other); } })();
    const other = await F.masterFiles(m.db, m.stores, req(d1, { files: Array(500).fill({ store: 'media', hash: h, size: 1 }) }));
    asking = false;
    writeFileSync(m.stores.media.pathFor(h), Buffer.alloc(5 * MB)); setImmediate(() => m.stores.media.remove(h));
    const left = await F.masterFiles(m.db, m.stores, req(d1, { files: [{ store: 'media', hash: h, size: 1 }] })).catch(e => e);
    performance.now = clock;
    check('a file removed while it is read is one not here, and the ask is answered', left.answers?.map(a => a.have ?? false) ?? String(left), [false]);
    check('500 files asked about at another length: each is found whole, and the app answers others meanwhile',
        [other.answers.filter(a => a.have).length, turns > 400 || turns], [500, true]);
    for (const [s, f] of [['media', files.picture], ['vault', files.original]]) m.stores[s].remove(f.hash);
    d1.run('DELETE FROM sync_files');
    // A part already whole that was never put under its name (a rename that
    // failed, a master stopped in between), and one longer than the file.
    m.stores.media.appendPart(h, files.picture.bytes);
    m.stores.vault.appendPart(files.original.hash, Buffer.concat([files.original.bytes, Buffer.from('more')]));
    const settled = await w.files(d1);
    check('a whole part left on the master is stored at the next ask; a part longer than its file is dropped and sent again',
        [holds(m, files.picture), holds(m, files.original), m.stores.media.partSize(h), m.stores.vault.partSize(files.original.hash), settled.waiting], [true, true, 0, 0, 0]);
    w.close();
}

console.log('--- turning sync off ---');
{
    const w = world({ desktops: 1 });
    const [d1] = w.ds;
    course(d1);
    await w.both(d1);
    disableSync(d1.db);
    check('the file marks go with the other sync tables', !!d1.one("SELECT 1 AS x FROM sqlite_master WHERE name = 'sync_files'"), false);
    w.close();
}

// ============================================================================
console.log('--- the routes serve a file under the type its bytes show ---');
{
    const { default: db } = await import(`${B}database.js`);
    const { createApp } = await import(`${B}app.js`);
    const { default: vaultStorage, mediaStorage } = await import(`${B}vaultStorage.js`);
    db.prepare("INSERT INTO settings (key, value) VALUES ('ui_language', 'en') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    const pid = db.prepare("INSERT INTO projects (name) VALUES ('Files')").run().lastInsertRowid;
    const nid = db.prepare("INSERT INTO nodes (project_id, title, position) VALUES (?, 'Topic', 0)").run(pid).lastInsertRowid;
    const server = createServer(createApp());
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    // A file is served while a live card of its course shows it (liveMedia.js).
    const media = (hash, mime) => {
        db.prepare("INSERT INTO media_files (project_id, hash, filename, mime, kind) VALUES (?, ?, 'f', ?, 'image')").run(pid, hash, mime);
        db.prepare("INSERT INTO flashcards (node_id, front, back, media) VALUES (?, 'F', 'B', ?)").run(nid, JSON.stringify({ front: [{ hash, kind: 'image', name: 'f' }] }));
    };
    const get = async (path) => { const r = await fetch(base + path); await r.arrayBuffer(); return r; };

    const missing = sha(Buffer.from('not here yet'));
    media(missing, 'image/jpeg');
    const waiting = await get(`/api/media/${missing}`);
    check('a card picture whose file has not arrived answers 404, the card\'s placeholder', waiting.status, 404);

    const page = html();
    const pageHash = mediaStorage.put(page).hash;
    media(pageHash, 'text/html');
    check('a page stored as card media is not served, whatever its row says', (await get(`/api/media/${pageHash}`)).status, 404);

    const pic = jpeg();
    const picHash = mediaStorage.put(pic).hash;
    media(picHash, 'text/html');
    const served = await get(`/api/media/${picHash}`);
    check('a picture whose row names another type is served as what its bytes are', [served.status, served.headers.get('content-type'), served.headers.get('x-content-type-options')],
        [200, 'image/jpeg', 'nosniff']);

    const doc = (fileType, bytes) => db.prepare("INSERT INTO documents (node_id, project_id, title, content, file_type, file_hash, status) VALUES (?, ?, 'D', 'text', ?, ?, 'ready')")
        .run(nid, pid, fileType, vaultStorage.put(bytes).hash).lastInsertRowid;
    const asPdf = await get(`/api/documents/${doc('pdf', pdf())}/original`);
    check('an original whose bytes agree with its kind is served as that kind, in the page', [asPdf.status, asPdf.headers.get('content-type'), /^inline/.test(asPdf.headers.get('content-disposition'))],
        [200, 'application/pdf', true]);
    const lying = await get(`/api/documents/${doc('text', png())}/original`);
    check('an original whose bytes are not its row\'s kind is a download, never a page', [lying.status, lying.headers.get('content-type'), /^attachment/.test(lying.headers.get('content-disposition')), lying.headers.get('x-content-type-options')],
        [200, 'application/octet-stream', true, 'nosniff']);

    const photo = png();
    const attempt = db.prepare("INSERT INTO paper_attempts (node_id, mode, image_hash) VALUES (?, 'document', ?)").run(nid, vaultStorage.put(photo).hash).lastInsertRowid;
    const shot = await get(`/api/paper/attempts/${attempt}/image`);
    check('a written answer\'s photo is served as what its bytes are', [shot.status, shot.headers.get('content-type'), shot.headers.get('x-content-type-options')], [200, 'image/png', 'nosniff']);
    const pageShot = db.prepare("INSERT INTO paper_attempts (node_id, mode, image_hash) VALUES (?, 'document', ?)").run(nid, vaultStorage.put(Buffer.concat([page, Buffer.from('2')])).hash).lastInsertRowid;
    check('...and a page in its place is not served', (await get(`/api/paper/attempts/${pageShot}/image`)).status, 404);
    await new Promise(r => server.close(r));
    db.close();
}

// ---- the size run ---------------------------------------------------------------------
const argAfter = (flag) => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : null);
const library = argAfter('--library'), vaultOfIt = argAfter('--vault');
if (library && !(vaultOfIt && existsSync(join(vaultOfIt, 'media')))) failed('--vault names the library\'s vault folder (it holds blobs/ and media/)');
else if (library) sizeRunOn(library, SELF, 'and its files up to an empty master', [vaultOfIt]);

rmSync(scratch, { recursive: true, force: true });
finish();

async function sizeRun(copy, dir, vault) {
    const peakNow = () => process.resourceUsage().maxRSS * 1024;
    const mb = (n) => `${(n / MB).toFixed(0)} MB`;
    S.bootLibrary(copy, join(dir, 'vault'));
    const masterFile = join(dir, 'master.db');
    S.bootLibrary(masterFile, join(dir, 'vault-m'));
    const desk = new Database(copy), master = new Database(masterFile);
    for (const c of [desk, master]) c.pragma('foreign_keys = ON');
    let now = Date.now();
    enableMaster(master, { now });
    enableSync(desk);
    const deskStores = { vault: new ReadOnlyStore(join(vault, 'blobs')), media: new ReadOnlyStore(join(vault, 'media')) };
    const masterStores = { vault: new LocalDiskDriver(join(dir, 'm-blobs')), media: new LocalDiskDriver(join(dir, 'm-media')) };
    const kinds = { files: 0, put: 0 };
    const net = {
        hello: (req) => masterHello(master, req, { now }),
        push: (req) => masterPush(master, req, { now }),
        pull: (req) => masterPull(master, req, { now }),
        files: (req) => { kinds.files++; return F.masterFiles(master, masterStores, req, { now }); },
        put: (req, bytes) => { kinds.put++; return F.masterFilePut(master, masterStores, req, bytes); },
        get: (req) => F.masterFileGet(master, masterStores, req),
    };
    queueWholeLibrary(desk, { at: new Date(now).toISOString() });
    let t = performance.now();
    const rows = await syncRound(desk, net, { now });
    const rowsMs = performance.now() - t;
    const named = await F.fileState(desk, deskStores);
    const rowsPeak = peakNow();
    now += 1000;
    t = performance.now();
    const up = await F.fileRound(desk, deskStores, net, { now });
    const upMs = performance.now() - t, upPeak = peakNow();
    const onMaster = await F.fileState(master, masterStores);
    // A named file missing from the library's own folder waits on both sides.
    check('every file the rows name and this computer holds goes up', [up.sent, up.local, up.waiting], [named.here, 0, named.waiting]);
    check('...and the master holds every one its rows name', onMaster.waiting, named.waiting);
    now += 1000;
    t = performance.now();
    const again = await F.fileRound(desk, deskStores, net, { now });
    const againMs = performance.now() - t;
    check('a second round asks only for the files on neither side', again.requests, named.waiting);
    console.log(`  rows: ${rows.sent} lines in ${(rowsMs / 1000).toFixed(1)} s. Files: ${named.named} named, ${named.here} here, ${named.waiting} named and not on this computer.`
        + `\n  up to an empty master: ${up.sent} files, ${mb(up.bytesUp)}, in ${(upMs / 1000).toFixed(1)} s over ${up.requests} requests`
        + ` (${kinds.files} asks, ${kinds.put} parts). A second round: ${again.requests} requests, ${(againMs / 1000).toFixed(2)} s.`
        + `\n  Peak memory of the one process holding both libraries: ${mb(rowsPeak)} after the rows, ${mb(upPeak)} after the files (heap limit 256 MB).`);
    for (const c of [desk, master]) c.close();
    summary();
}
