// server/syncFiles.js — stored files across copies of one library: originals
// (documents, a written answer's photo) and card media (pictures and sound,
// topic photos), kept by the SHA-256 of their bytes (blobStore.js).
//
// Rows travel first (syncDevice.js `syncRound`); then a file round:
//
//   files  { protocol, device, files: [{ store, hash, size }] }   at most 500
//          → { answers: [{ have } | { lack, from } | { refused }] }
//          "which of these do you lack?": `from` is how many of its bytes
//          the master already holds from an upload that was cut.
//   put    { protocol, device, store, hash, size, offset } + at most 2 MB of bytes
//          → { from } (send on from there) | { stored } | { refused }
//   get    { protocol, device, store, hash, offset }
//          → { size, data } (at most 2 MB from offset) | { missing } | { refused }
//
// One file per request, so a request stays inside the sync path's 2 MB. Parts
// collect beside the store (`parts/<hash>`) on whichever side receives, and a
// cut transfer resumes from the bytes already there. A file is put under its
// name only when its bytes hash to that name, are no larger than the app takes
// for that store, and are a kind that store holds, worked out from the bytes
// (fileKinds.js), never from the row that names them.
//
// The master holds, and serves, only files its own rows name. A desktop
// keeps a mark per file (`sync_files`): `both` once the master and this copy
// hold it, so a settled library asks nothing; `local` with a reason for a file
// that stays on this computer ("on this computer only"): its bytes do not hash
// to its name here (`damaged`), it is too large or of a kind no store holds,
// or the master's plan has no room for it (`over_plan`, asked again every
// round). A file a row names that is on neither side yet is waiting; the row
// shows its placeholder until it arrives.
//
// No database import: the gates and a server both hand in their connection
// and the stores ({ vault, media }, blobStore.js or the same surface).

import { createHash } from 'node:crypto';
import { deviceId, syncIsOn } from './syncChanges.js';
import { checkRequest } from './syncMaster.js';
import { SyncHttpError } from './syncHttp.js';
import { FILE_PART_BYTES } from './syncProtocol.js';
import { WIRE_PROTOCOL, cached } from './syncWire.js';
import { originalKind, sniffMediaType } from './fileKinds.js';
import { FILE_HOLDERS, HASH, keyOf, namedFiles } from './storedFiles.js';

export { FILE_HOLDERS, FILE_PART_BYTES, namedFiles };

/** Files named in one "which do you lack?". */
export const MAX_FILE_ASK = 500;
/**
 * The largest file each store takes: an original is kept only up to 100 MB
 * (extract.js MAX_FILE_BYTES), a card's picture or sound up to 40 MB
 * (ankiMedia.js MAX_MEDIA_BYTES). The gates hold the three equal.
 */
export const FILE_CAPS = Object.freeze({ vault: 100 * 1_048_576, media: 40 * 1_048_576 });
/** A part no transfer has added to for this long is dropped. */
export const STALE_PART_MS = 7 * 24 * 3_600_000;

/** Refusals that are about the master's room, not the file: asked again next round. */
export const HELD_FILE_REASONS = Object.freeze(['over_plan', 'library_full']);
/** Refusals that keep a file on this computer until a whole recheck (`fileRound`): the bytes will not change. */
const LOCAL_REASONS = ['too_large', 'wrong_type', 'damaged'];

const STORES = ['vault', 'media'];
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * How often a desktop rechecks (`fileRound`). A master that went back to a
 * backup taken between a row and its file holds every row this copy knows, so
 * nothing but asking again finds the file missing there.
 */
export const RECHECK_EVERY_MS = 24 * 3_600_000;

/** Whether the last whole recheck is a day ago, or dated ahead of this clock, or never was. */
export function recheckDue(db, now = Date.now()) {
    const at = Number(cached(db, "SELECT value FROM sync_meta WHERE name = 'files_rechecked'").pluck().get() ?? NaN);
    return !(now >= at && now - at < RECHECK_EVERY_MS);
}

/** What a store holds, from a file's first bytes. */
export function fileKindOk(store, head) {
    if (store === 'media') return !!sniffMediaType(head);
    if (store === 'vault') return originalKind(head) != null;
    return false;
}

/**
 * How long looking at the files here holds the thread before other work gets a
 * turn. A first round reads every file whole: over a library of 15,000 files,
 * in one go, the app answered nothing for minutes.
 */
const SLICE_MS = 20;
/** Turns for other work in a long loop: `if (turns.due()) await turns.give()`. Stopped meanwhile, the loop ends there. */
function turnsFor(stopped) {
    let since = performance.now();
    return {
        due: () => performance.now() - since >= SLICE_MS,
        give: async () => {
            await new Promise(resolve => setImmediate(resolve));
            if (stopped()) throw new SyncHttpError('stopped', 'sync was stopped');
            since = performance.now();
        },
    };
}

/** SHA-256 of `size` bytes read through `read(offset, length)`, a part at a time; each step of it is one part. */
function* digestSteps(read, size) {
    const h = createHash('sha256');
    for (let at = 0; at < size;) {
        const buf = read(at, Math.min(FILE_PART_BYTES, size - at));
        if (!buf.length) break;
        h.update(buf);
        at += buf.length;
        yield;
    }
    return h.digest('hex');
}
/** The same in one go. */
function digestOf(read, size) {
    const steps = digestSteps(read, size);
    for (;;) { const s = steps.next(); if (s.done) return s.value; }
}

/**
 * Why bytes may not go under their name, or null: `damaged` (they hash to
 * something else, or are not all there), `too_large`, `wrong_type`.
 */
function judgeBytes(store, hash, size, read) {
    if (size > FILE_CAPS[store]) return 'too_large';
    if (digestOf(read, size) !== hash) return 'damaged';
    if (!fileKindOk(store, read(0, Math.min(size, 8000)))) return 'wrong_type';
    return null;
}

function namedHere(db, store, hash) {
    return FILE_HOLDERS.some(h => h.store === store
        && cached(db, `SELECT 1 FROM ${h.table} WHERE ${h.column} = ? LIMIT 1`).get(hash)); /* with deleted */
}

// ---- the master -------------------------------------------------------------------------

/** A store and a hash it may hold, or a refusal. */
function fileOf(stores, req) {
    if (!STORES.includes(req.store) || !stores?.[req.store]) return { refused: 'bad_value', detail: 'a store is vault or media' };
    if (typeof req.hash !== 'string' || !HASH.test(req.hash)) return { refused: 'bad_value', detail: 'a file is named by its SHA-256' };
    return null;
}

/**
 * Is the file here whole? One of another length than the sender's is read
 * through: cut short on this disk, it is taken again; the sender's own copy may
 * be the damaged one.
 */
function wholeHere(store, hash, size) {
    const here = store.size(hash);
    return here === size || (!!here && digestOf((at, n) => store.readRange(hash, at, n), here) === hash);
}

/**
 * The same with turns for other work between two parts: one ask can name 500
 * files at other lengths, and read in one go the app answered nobody meanwhile.
 */
async function wholeHereInTurns(store, hash, size, turns) {
    const here = store.size(hash);
    if (here === size || !here) return here === size;
    const steps = digestSteps((at, n) => store.readRange(hash, at, n), here);
    for (;;) {
        const s = steps.next();
        if (s.done) return s.value === hash;
        if (!turns.due()) continue;
        await turns.give();
        // Removed during a turn, it is not here after all.
        if (store.size(hash) !== here) return false;
    }
}

const sizeOk = (n) => Number.isSafeInteger(n) && n > 0;

/**
 * "Which of these do you lack?" Each file gets `have`, `lack` with `from`
 * (the bytes of it already here from a cut upload), or `refused`:
 * `too_large`, `not_named` (no row here names it: its row has not arrived,
 * or was refused), or what `allow` answers (the site's plan, `over_plan`).
 * @param {{ allow?: (file: { store: string, hash: string, size: number, device: string }) => string | null }} opts
 */
export async function masterFiles(db, stores, req, { allow = null, now = Date.now() } = {}) {
    const bad = checkRequest(db, req);
    if (bad) return bad;
    if (!Array.isArray(req.files) || req.files.length > MAX_FILE_ASK) {
        return { refused: 'bad_value', detail: `an ask names at most ${MAX_FILE_ASK} files` };
    }
    for (const s of STORES) stores?.[s]?.dropStaleParts?.(STALE_PART_MS, now);
    const turns = turnsFor(() => false);
    const answerTo = async (f) => {
        if (!isPlainObject(f)) return { refused: 'bad_value' };
        const wrong = fileOf(stores, f);
        if (wrong) return wrong;
        if (!sizeOk(f.size)) return { refused: 'bad_value', detail: 'a size is a whole number of bytes' };
        if (f.size > FILE_CAPS[f.store]) return { refused: 'too_large' };
        const store = stores[f.store];
        // Named first: a `have` for a file no row names would settle a
        // desktop's mark on a file the master may clear, and tell any device
        // what is stored here.
        if (!namedHere(db, f.store, f.hash)) return { refused: 'not_named' };
        if (await wholeHereInTurns(store, f.hash, f.size, turns)) return { have: true };
        const room = allow?.({ store: f.store, hash: f.hash, size: f.size, device: req.device });
        if (room) return { refused: room };
        const from = settlePart(store, f.store, f.hash, f.size);
        return from == null ? { have: true } : { lack: true, from };
    };
    const answers = [];
    for (const f of req.files) answers.push(await answerTo(f));
    return { answers };
}

/**
 * Where an upload of `size` bytes resumes. A part already that long was
 * never put under its name (a rename that failed, a master stopped in
 * between): judged now and stored, or dropped. A longer part, or a whole
 * part that fails, is dropped and the file starts again. Null: stored.
 * One gone by then starts again too.
 */
function settlePart(store, s, hash, size) {
    const have = store.partSize(hash);
    if (have < size) return have;
    if (have === size && !judgeBytes(s, hash, size, (at, n) => store.readPartRange(hash, at, n))) {
        return store.adoptPart(hash) === false ? 0 : null;
    }
    store.dropPart(hash);
    return 0;
}

/**
 * One part of a file, at `offset`. An offset other than the bytes already
 * here is answered with `from` (the cut upload resumes there, or another
 * computer sent the same file meanwhile). The last part makes the file whole:
 * stored under its name if it passes, else dropped and refused (`damaged`,
 * `wrong_type`).
 */
export function masterFilePut(db, stores, req, bytes, { allow = null } = {}) {
    const bad = checkRequest(db, req);
    if (bad) return bad;
    const wrong = fileOf(stores, req);
    if (wrong) return wrong;
    const { store: s, hash, size, offset } = req;
    if (!sizeOk(size) || !Number.isSafeInteger(offset) || offset < 0) return { refused: 'bad_value', detail: 'size and offset are whole numbers' };
    if (size > FILE_CAPS[s]) return { refused: 'too_large' };
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > FILE_PART_BYTES || offset + bytes.length > size) {
        return { refused: 'bad_value', detail: `a part is 1 to ${FILE_PART_BYTES} bytes inside the file` };
    }
    const store = stores[s];
    // Named first, as above.
    if (!namedHere(db, s, hash)) return { refused: 'not_named' };
    if (wholeHere(store, hash, size)) return { stored: true };
    const room = allow?.({ store: s, hash, size, device: req.device });
    if (room) return { refused: room };
    let have = store.partSize(hash);
    // A whole file in one part (most card media) is judged as it came and
    // stored in one write: no part on disk to read back.
    if (offset === 0 && have === 0 && bytes.length === size) return storeWhole(store, s, hash, bytes);
    if (offset === have && have < size) {
        store.appendPart(hash, bytes);
        have += bytes.length;
    }
    if (have < size) return { from: have };
    const reason = have > size ? 'damaged'
        : judgeBytes(s, hash, size, (at, n) => store.readPartRange(hash, at, n));
    if (reason) {
        store.dropPart(hash);
        return { refused: reason };
    }
    return store.adoptPart(hash) === false ? { from: 0 } : { stored: true };
}

function storeWhole(store, s, hash, bytes) {
    const reason = judgeBytes(s, hash, bytes.length, (at, n) => bytes.subarray(at, at + n));
    if (reason) return { refused: reason };
    store.put(bytes);
    return { stored: true };
}

/** Up to FILE_PART_BYTES of a file its rows name, from `offset`; `missing` when it is not here. */
export function masterFileGet(db, stores, req) {
    const bad = checkRequest(db, req);
    if (bad) return bad;
    const wrong = fileOf(stores, req);
    if (wrong) return wrong;
    if (!Number.isSafeInteger(req.offset) || req.offset < 0) return { refused: 'bad_value', detail: 'an offset is a whole number' };
    if (!namedHere(db, req.store, req.hash)) return { refused: 'not_named' };
    const store = stores[req.store];
    const size = store.size(req.hash);
    if (size == null) return { missing: true };
    // A bundle can bring an original over the cap: it stays where it is, and
    // its size tells the desktop to stop asking.
    if (size > FILE_CAPS[req.store]) return { refused: 'too_large', size };
    if (req.offset > size) return { refused: 'bad_value', detail: 'an offset inside the file' };
    return { size, data: store.readRange(req.hash, req.offset, Math.min(FILE_PART_BYTES, size - req.offset)) };
}

// ---- a desktop ----------------------------------------------------------------------------

const FILES_SQL = `
  CREATE TABLE IF NOT EXISTS sync_files (
    store TEXT NOT NULL,
    hash TEXT NOT NULL,
    state TEXT NOT NULL,
    reason TEXT,
    at TEXT NOT NULL,
    PRIMARY KEY (store, hash)
  ) WITHOUT ROWID;
`;

export function ensureFileTables(db) {
    db.exec(FILES_SQL);
}

const hasFileTable = (db) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_files'").get();

/** After a restored master: no file is known to be there any more, nor wrong there. */
export function forgetFileMarks(db) {
    if (hasFileTable(db)) db.prepare("DELETE FROM sync_files WHERE state IN ('both', 'refused')").run();
}

/** A row the master just took: the files it names are asked about in the next file round, whatever their mark says. */
export function uncheckFiles(db, table, v) {
    const named = v && FILE_HOLDERS.filter(h => h.table === table && typeof v[h.column] === 'string');
    if (!named?.length || !hasFileTable(db)) return;
    for (const h of named) cached(db, "DELETE FROM sync_files WHERE store = ? AND hash = ? AND state = 'both'").run(h.store, v[h.column]);
}

const mark = (db, f, state, reason, at) => cached(db, `INSERT INTO sync_files (store, hash, state, reason, at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (store, hash) DO UPDATE SET state = excluded.state, reason = excluded.reason, at = excluded.at`)
    .run(f.store, f.hash, state, reason, at);

/**
 * One file round with `master` (anything with `files`, `put` and `get`, as
 * above; the master's functions in one process, or a client for the site in
 * P5): files this copy holds and the master lacks go up, files its rows name
 * and it lacks come down. Returns what moved: `sent` and `fetched` files,
 * their bytes, `requests`, and the files still `waiting` (on neither side
 * yet, or not yet named on the master) or kept `local`.
 * `recheck` looks again at every file marked as on both sides: one still
 * here is asked about again (the master's files may have gone back to an
 * older backup than its rows), one lost here is fetched. The driver asks for
 * it once a day (`recheckDue`), as `'settled'`: only those files, not the ones
 * kept here or refused, whose bytes would be read or fetched whole again
 * (`true` takes those too; the driver never asks for that).
 * `fault(point)` is for the simulator ('part'): it
 * may throw to cut the round after a part; every whole part stays.
 * `stopped` is asked at every pause in the first look, which can last minutes:
 * true ends the round there, as it ends one between two requests.
 */
export async function fileRound(db, stores, master, { now = Date.now(), fault = null, recheck = false, stopped = () => false } = {}) {
    if (!syncIsOn(db)) throw new Error('sync is off for this library');
    ensureFileTables(db);
    const at = new Date(now).toISOString();
    const base = { protocol: WIRE_PROTOCOL, device: deviceId(db) };
    const tally = { sent: 0, fetched: 0, bytesUp: 0, bytesDown: 0, requests: 0, waiting: 0, local: 0 };
    // A fetch cut and its row deleted since leaves a part no round visits.
    for (const s of STORES) stores?.[s]?.dropStaleParts?.(STALE_PART_MS, now);
    const named = namedFiles(db);
    const marks = new Map(cached(db, 'SELECT store, hash, state, reason FROM sync_files').all().map(m => [keyOf(m.store, m.hash), m]));
    db.transaction(() => {
        for (const [k, m] of marks) {
            if (!named.has(k)) cached(db, 'DELETE FROM sync_files WHERE store = ? AND hash = ?').run(m.store, m.hash);
        }
    })();

    const all = recheck === true;
    const up = [], down = [];
    const turns = turnsFor(stopped);
    for (const [k, f] of named) {
        if (turns.due()) await turns.give();
        const m = marks.get(k);
        if (m?.state === 'both') {
            if (!recheck) continue;
            const size = stores[f.store].size(f.hash);
            // Still here: asked again, unjudged (the master judges what it
            // takes), in case the master's files went back to an older backup
            // than its rows. Its `have` costs one request per 500 files.
            if (size != null) { up.push({ ...f, size }); continue; }
            // Lost here since: unmarked, so every round fetches it until it is back.
            cached(db, 'DELETE FROM sync_files WHERE store = ? AND hash = ?').run(f.store, f.hash);
        }
        // Kept here, or refused when fetched: looked at again on a whole recheck
        // (the file mended, or a build that takes more kinds).
        if (m?.state === 'local' && !HELD_FILE_REASONS.includes(m.reason) && !all) { tally.local++; continue; }
        const store = stores[f.store];
        const size = store.size(f.hash);
        if (m?.state === 'refused' && !all && size == null) { tally.waiting++; continue; }
        if (size == null) { down.push(f); continue; }
        // Held for room only: judged when it was first held, and by the master
        // when it takes it, so its bytes are not read again every round.
        const reason = m?.state === 'local' && !all ? null : judgeBytes(f.store, f.hash, size, (o, n) => store.readRange(f.hash, o, n));
        if (reason) { mark(db, f, 'local', reason, at); tally.local++; continue; }
        up.push({ ...f, size });
    }

    for (let i = 0; i < up.length; i += MAX_FILE_ASK) {
        const batch = up.slice(i, i + MAX_FILE_ASK);
        const res = await master.files({ ...base, files: batch.map(({ store, hash, size }) => ({ store, hash, size })) });
        tally.requests++;
        if (!res || res.refused || !Array.isArray(res.answers)) return { paused: res ?? { refused: 'no answer' }, ...tally };
        for (const [j, f] of batch.entries()) {
            const a = res.answers[j] ?? {};
            if (a.have) mark(db, f, 'both', null, at);
            else if (a.lack) {
                // Whatever an older mark said, the master lacks it: unmarked
                // before the upload, so one cut here resumes next round.
                cached(db, 'DELETE FROM sync_files WHERE store = ? AND hash = ?').run(f.store, f.hash);
                await sendFile(db, stores[f.store], f, a.from, master, base, tally, at, fault);
            }
            else if (LOCAL_REASONS.includes(a.refused) || HELD_FILE_REASONS.includes(a.refused)) {
                mark(db, f, 'local', a.refused, at);
                tally.local++;
            } else {
                // Not named there yet, or no answer: sent once it is, whatever
                // an older mark said about these bytes.
                cached(db, 'DELETE FROM sync_files WHERE store = ? AND hash = ?').run(f.store, f.hash);
                tally.waiting++;
            }
        }
    }
    for (const f of down) await fetchFile(db, stores[f.store], f, master, base, tally, at, fault);
    // Written at the end: a recheck cut short is due again.
    if (recheck) {
        cached(db, `INSERT INTO sync_meta (name, value) VALUES ('files_rechecked', ?)
            ON CONFLICT (name) DO UPDATE SET value = excluded.value`).run(String(now));
    }
    return tally;
}

async function sendFile(db, store, f, from, master, base, tally, at, fault) {
    let offset = Number.isSafeInteger(from) && from >= 0 && from <= f.size ? from : 0;
    // Each part moves the file on, or the master names where it stands: a
    // master that answers neither ends the file's turn.
    for (let tries = 2 * Math.ceil(f.size / FILE_PART_BYTES) + 2; tries > 0; tries--) {
        // Deleted here since the look, or between two parts: nothing to send,
        // and its row goes up next round.
        if (!store.exists(f.hash)) break;
        const data = store.readRange(f.hash, offset, Math.min(FILE_PART_BYTES, f.size - offset));
        const res = await master.put({ ...base, store: f.store, hash: f.hash, size: f.size, offset }, data);
        tally.requests++;
        if (res?.stored) {
            tally.bytesUp += data.length;
            tally.sent++;
            mark(db, f, 'both', null, at);
            return;
        }
        if (res?.refused) {
            if (HELD_FILE_REASONS.includes(res.refused)) { mark(db, f, 'local', res.refused, at); tally.local++; }
            // Bytes checked here and refused there were changed on the way: sent again next round.
            else tally.waiting++;
            return;
        }
        if (!Number.isSafeInteger(res?.from) || res.from < 0 || res.from > f.size) break;
        if (res.from === offset + data.length) tally.bytesUp += data.length;
        offset = res.from;
        fault?.('part');
    }
    tally.waiting++;
}

async function fetchFile(db, store, f, master, base, tally, at, fault) {
    for (let tries = 0; ; tries++) {
        const offset = store.partSize(f.hash);
        const res = await master.get({ ...base, store: f.store, hash: f.hash, offset });
        tally.requests++;
        // Its last row was deleted here meanwhile: kept, nothing would ever free it again.
        if (!namedHere(db, f.store, f.hash)) { store.dropPart(f.hash); return; }
        const size = res?.size;
        // A part here longer than the file (the master refuses the offset) can
        // only be wrong: the next round starts the file again.
        if (offset > 0 && (res?.refused === 'bad_value' || (sizeOk(size) && offset > size))) store.dropPart(f.hash);
        // Larger than this computer takes (a bundle brings originals up to
        // twice the cap): refused until a whole recheck, not asked for every round.
        if (sizeOk(size) && size > FILE_CAPS[f.store]) {
            store.dropPart(f.hash);
            mark(db, f, 'refused', 'too_large', at);
            tally.waiting++;
            return;
        }
        if (!res || res.missing || res.refused || !sizeOk(size) || size > FILE_CAPS[f.store] || !Buffer.isBuffer(res.data)
            || offset > size || (offset < size && !res.data.length) || tries > 2 * Math.ceil(size / FILE_PART_BYTES) + 2) {
            tally.waiting++;
            return;
        }
        const data = res.data.subarray(0, size - offset);
        if (offset === 0 && data.length === size) {
            tally.bytesDown += size;
            const refused = storeWhole(store, f.store, f.hash, data).refused;
            if (refused) { mark(db, f, 'refused', refused, at); tally.waiting++; return; }
            mark(db, f, 'both', null, at);
            tally.fetched++;
            return;
        }
        if (data.length) store.appendPart(f.hash, data);
        tally.bytesDown += data.length;
        if (offset + data.length < size) { fault?.('part'); continue; }
        const reason = judgeBytes(f.store, f.hash, size, (o, n) => store.readPartRange(f.hash, o, n));
        if (reason) {
            // Not fetched again every round: a whole recheck asks again.
            store.dropPart(f.hash);
            mark(db, f, 'refused', reason, at);
            tally.waiting++;
            return;
        }
        // Gone by now (another program took it): fetched again next round.
        if (store.adoptPart(f.hash) === false) { tally.waiting++; return; }
        mark(db, f, 'both', null, at);
        tally.fetched++;
        return;
    }
}

/**
 * What a Sync screen counts: files the rows name, how many are here, how many
 * wait (named, not here: their rows show a placeholder), the files kept on
 * this computer with why, the files whose bytes from the master this
 * computer refused (`refused`, among the waiting), and which of the waiting
 * may still come (`toCome`). `stopped` as in `fileRound`.
 */
export async function fileState(db, stores, { stopped = () => false } = {}) {
    const named = namedFiles(db);
    const marked = (state) => (hasFileTable(db)
        ? cached(db, 'SELECT store, hash, reason, at FROM sync_files WHERE state = ? ORDER BY at DESC').all(state)
            .filter(m => named.has(keyOf(m.store, m.hash)))
        : []);
    const refused = marked('refused');
    const never = new Set(refused.map(m => keyOf(m.store, m.hash)));
    const toCome = [];
    let here = 0;
    const turns = turnsFor(stopped);
    for (const [k, f] of named) {
        if (turns.due()) await turns.give();
        if (stores[f.store]?.exists(f.hash)) here++;
        else if (!never.has(k)) toCome.push(k);
    }
    return { named: named.size, here, waiting: named.size - here, local: marked('local'), refused, toCome };
}
