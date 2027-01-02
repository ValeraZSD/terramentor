// server/syncMaster.js — the master copy of a library: it numbers every change
// it accepts, judges two copies that changed the same thing, and answers a
// desktop's hello, push and pull (server/syncProtocol.js has the messages).
//
// The master is a library like any other, with the change list on
// (syncChanges.js): the site's own edits leave lines there, which become
// numbered changes in the device's name of the master itself at the start of
// every request. A pushed row is written with the change triggers on, so the
// lines it leaves (the row's groups, and a gravestone for every row a delete
// for good cascades to) are exactly what the push changed; each becomes one
// numbered change in the pusher's name. A row equal to what the master holds
// changes nothing and gets no number, so a push sent twice is harmless.
//
//   sync_log    every numbered change: its number, its uuid, the row and group,
//               the device behind it and when the edit was made (cut to this
//               clock when the device's ran ahead)
//   sync_heads  each row's newest number, and whether it is gone
//
// The rules (plan 5.4), per line, against the newest change to the same group
// of the same row made by ANOTHER device after the line's base:
//   - none: the line is written;
//   - one: the later edit wins by its time; the master's version that loses is
//     kept in `sync_kept`, the desktop keeps its own when it loses;
//   - a delete for good wins against any edit; only a row put back under its
//     uuid after the gravestone's time stands against it;
//   - a row that arrives under a deleted parent is stored deleted with it (the
//     mark and time softDelete.js would give it), a row deleted here takes its
//     live children along, and a row restored here brings back what it took;
//   - a move that would put a topic under itself is refused (readRow);
//   - a card's schedule goes by its later rating, its counters add up (see
//     "card schedules" below);
//   - a topic's estimate is the master's own fold of the evidence, claims and
//     head starts it receives (server/syncMastery.js): a copy sends only the
//     head start, and every evidence row or claim new here is folded once;
//   - study time adds up: a row never gets shorter, and an hour measured a
//     second time after a restore is a second row (see "study time" below).
//
// Not here: files (syncFiles.js), which computer may connect and how often
// (the site, H1).
//
// No database import: the gates and a server both hand in their connection.

import { randomUUID } from 'node:crypto';
import { FSRS7_MODEL_BOUNDS } from 'ts-fsrs/models/fsrs-7';
import { CONTENT_TABLES, GONE_LINE, NEW_LINE, derivedUuid } from './syncTables.js';
import { PROJECT_SETTING_PREFIXES } from './settingsSchema.js';
import { settingTravels, settingsKept } from './extension.js';
import { clearMarks, deviceId, enableSync, markedTables } from './syncChanges.js';
import { SEED_COLUMNS, claimWritten, evidenceWritten, takeSeeds } from './syncMastery.js';
import {
    DECLARATION_DIGESTS, HOUR_MS, WIRE, WIRE_PROTOCOL, WIRE_TABLES, checkProtocol, encodeByKey, isRowFault, isUuid,
    readRow, readableTime, timeMs, wireContext, writeRow,
} from './syncWire.js';
import { ensureUnnamed, namesFiles, notingUnnamed } from './syncFreed.js';
import {
    MAX_ANSWER_ROWS_BYTES, MAX_PULL_BYTES, MAX_PULL_ROWS, MAX_PUSH_BYTES, MAX_PUSH_LINES, ensureKept, groupColumns, groupsOf, isoOf, keepVersion, sameValues,
} from './syncProtocol.js';

// The last schedule line of each copy's each card taken here, by the time the
// copy sent (the log holds the time the master judged by, which a copy's fast
// clock moves), and the copy's counters with it (`counts`: its base and what it
// sent): the same line sent again finds its counters already in, and a later
// line from the same base counts only what moved since.
const COUNTED_SQL = `
  CREATE TABLE IF NOT EXISTS sync_counted (
    device TEXT NOT NULL,
    row_key TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    counts TEXT,
    PRIMARY KEY (device, row_key)
  ) WITHOUT ROWID;
`;
// The answer to each push a device named with a request id, for a day: the same
// request sent again (its answer was lost on the way) gets the same answer and
// is not judged again, so a row edited here between the two arrivals keeps
// that edit.
const REQUESTS_SQL = `
  CREATE TABLE IF NOT EXISTS sync_requests (
    device TEXT NOT NULL,
    request TEXT NOT NULL,
    at TEXT NOT NULL,
    answer TEXT NOT NULL,
    PRIMARY KEY (device, request)
  ) WITHOUT ROWID;
`;
/** How long a push's answer is kept for its request id. */
export const REQUEST_KEPT_MS = 24 * 3_600_000;
const MASTER_SQL = `
  CREATE TABLE IF NOT EXISTS sync_log (
    seq INTEGER PRIMARY KEY,
    change TEXT NOT NULL UNIQUE,
    tbl TEXT NOT NULL,
    row_key TEXT NOT NULL,
    grp TEXT NOT NULL,
    device TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sync_log_row_idx ON sync_log(tbl, row_key, seq);
  CREATE TABLE IF NOT EXISTS sync_heads (
    tbl TEXT NOT NULL,
    row_key TEXT NOT NULL,
    seq INTEGER NOT NULL,
    gone INTEGER NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (tbl, row_key)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS sync_heads_seq_idx ON sync_heads(seq);
` + COUNTED_SQL + REQUESTS_SQL;

const WIRE_LIST = WIRE_TABLES.map(t => `'${t}'`).join(', ');
const tableOrder = (t) => WIRE_TABLES.indexOf(t);

/** Whether this library is a master. */
export function isMaster(db) {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_log'").get()
        && db.prepare("SELECT value FROM sync_meta WHERE name = 'role'").pluck().get() === 'master';
}

// ---- the log ---------------------------------------------------------------------

/** One numbered change; returns its number. */
function append(ctx, t, k, g, device, at) {
    const seq = Number(ctx.prep('INSERT INTO sync_log (change, tbl, row_key, grp, device, at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(randomUUID(), t, k, g, device, at).lastInsertRowid);
    ctx.prep(`INSERT INTO sync_heads (tbl, row_key, seq, gone, at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (tbl, row_key) DO UPDATE SET seq = excluded.seq, gone = excluded.gone, at = excluded.at`)
        .run(t, k, seq, g === GONE_LINE ? 1 : 0, at);
    return seq;
}

/** The newest number and its change's uuid: what a desktop remembers. */
function headPair(ctx) {
    const r = ctx.prep('SELECT seq, change FROM sync_log ORDER BY seq DESC LIMIT 1').get();
    return r ? { seq: r.seq, change: r.change } : { seq: 0, change: null };
}

const headOf = (ctx, t, k) => ctx.prep('SELECT seq, gone, at FROM sync_heads WHERE tbl = ? AND row_key = ?').get(t, k) ?? null;

/** Lines of travelling tables the change triggers left, gravestones last. */
function pendingLines(ctx) {
    return ctx.prep(`SELECT tbl, row_key, grp, changed_at FROM sync_changes WHERE tbl IN (${WIRE_LIST})`).all()
        .sort((a, b) => (a.grp === GONE_LINE) - (b.grp === GONE_LINE) || tableOrder(a.tbl) - tableOrder(b.tbl)
            || a.row_key.localeCompare(b.row_key) || a.grp.localeCompare(b.grp));
}
const clearLines = (ctx) => ctx.prep(`DELETE FROM sync_changes WHERE tbl IN (${WIRE_LIST})`).run();

/** Every line a write left, numbered in `device`'s name at `at`. */
function harvest(ctx, device, at) {
    for (const l of pendingLines(ctx)) append(ctx, l.tbl, l.row_key, l.grp, device, at);
    clearLines(ctx);
}

/** The site's own edits since the last request, numbered in the master's own name, each at its time. Returns how many. */
function numberOwnChanges(ctx, now) {
    const own = deviceId(ctx.db);
    const lines = pendingLines(ctx).sort((a, b) => a.changed_at.localeCompare(b.changed_at)
        || (a.grp === GONE_LINE) - (b.grp === GONE_LINE) || tableOrder(a.tbl) - tableOrder(b.tbl));
    for (const l of lines) {
        const ms = readableTime(l.changed_at) ? timeMs(l.changed_at) : now;
        append(ctx, l.tbl, l.row_key, l.grp, own, isoOf(Math.min(ms, now)));
    }
    clearLines(ctx);
    return lines.length + numberMarked(ctx, own, now);
}

/**
 * A table marked `compare:` was open to writing here while its triggers were
 * off (syncChanges.js liftChangeTriggers): an edit made then has no number, so
 * no computer would ever hear of it. Nothing says which rows it touched, so
 * each gets a new number and every computer takes it again. Dated 1970, as a
 * computer dates its own (syncDevice.js queueMarked): an edit a computer
 * recorded wins over it. A row numbered before and not here was removed, by
 * the time of the mark at the latest: no older edit of it brings it back.
 * Returns the changes numbered.
 */
function numberMarked(ctx, own, now) {
    const marked = markedTables(ctx.db, WIRE_TABLES);
    let numbered = 0;
    for (const t of marked) {
        const noticed = ctx.prep('SELECT value FROM sync_meta WHERE name = ?').pluck().get(`compare:${t}`);
        const at = isoOf(Math.min(readableTime(noticed) ? timeMs(noticed) : now, now));
        for (const k of rowKeys(ctx, t)) { append(ctx, t, k, NEW_LINE, own, isoOf(0)); numbered++; }
        for (const k of ctx.prep('SELECT row_key FROM sync_heads WHERE tbl = ? AND gone = 0 ORDER BY row_key').pluck().all(t)) {
            // A setting that stays on its computer says nothing of theirs (`masterPull`).
            if (rowExists(ctx, t, k) || (t === 'settings' && !settingTravels(k))) continue;
            append(ctx, t, k, GONE_LINE, own, at);
            numbered++;
        }
    }
    if (marked.length) clearMarks(ctx.db, marked);
    return numbered;
}

/**
 * Make this library the master: the change list on, the log, and one
 * numbered change for every travelling row it holds now, so a desktop that
 * connects later pulls all of it. Asked again, nothing changes. Returns the
 * master's device id.
 */
export function enableMaster(db, { now = Date.now() } = {}) {
    enableSync(db);
    if (isMaster(db)) return deviceId(db);
    const device = deviceId(db);
    db.transaction(() => {
        db.exec(MASTER_SQL);
        ensureKept(db);
        db.prepare("INSERT INTO sync_meta (name, value) VALUES ('role', 'master') ON CONFLICT(name) DO UPDATE SET value = excluded.value").run();
        const ctx = wireContext(db, { now });
        const at = isoOf(now);
        for (const t of WIRE_TABLES) {
            for (const k of rowKeys(ctx, t)) append(ctx, t, k, NEW_LINE, device, at);
        }
        clearLines(ctx);
        clearMarks(db, WIRE_TABLES);
    })();
    return device;
}

/** The names of every travelling row of `t`, topics parents first. */
function rowKeys(ctx, t) {
    if (t === 'settings') {
        return ctx.prep('SELECT key FROM settings ORDER BY key').pluck().all().filter(k => encodeByKey(ctx, 'settings', k));
    }
    if (t === 'nodes') {
        const ordered = ctx.prep(`WITH RECURSIVE depth(id, d) AS (
                SELECT id, 0 FROM nodes /* with deleted */ WHERE parent_id IS NULL
                UNION SELECT n.id, depth.d + 1 FROM nodes /* with deleted */ n JOIN depth ON n.parent_id = depth.id WHERE depth.d < 10000)
            SELECT n.uuid FROM nodes /* with deleted */ n JOIN (SELECT id, MIN(d) AS d FROM depth GROUP BY id) x ON x.id = n.id
            WHERE n.uuid IS NOT NULL ORDER BY x.d, n.id`).pluck().all();
        const seen = new Set(ordered);
        // Topics in a cycle (a broken library) are numbered too, last.
        for (const u of ctx.prep('SELECT uuid FROM nodes /* with deleted */ WHERE uuid IS NOT NULL ORDER BY id').pluck().all()) {
            if (!seen.has(u)) ordered.push(u);
        }
        return ordered;
    }
    return ctx.prep(`SELECT uuid FROM "${t}" WHERE uuid IS NOT NULL ORDER BY rowid`).pluck().all();
}

// ---- requests ----------------------------------------------------------------------

/** What every request must carry; null when it may go on. Files ask it too (syncFiles.js). */
export function checkRequest(db, req) {
    if (!isMaster(db)) return { refused: 'not_master', detail: 'this library is not a sync master' };
    if (!req || typeof req !== 'object') return { refused: 'bad_value', detail: 'a request is an object' };
    const p = checkProtocol(req.protocol);
    if (p) return { refused: p.reason, side: p.side, detail: p.detail };
    if (!isUuid(req.device)) return { refused: 'bad_value', detail: 'a device is named by a lowercase uuid' };
    if (req.device === deviceId(db)) return { refused: 'bad_value', detail: 'that is this master\'s own name' };
    // A round names the master its hello met: one replaced since (`restartMaster`)
    // takes nothing from it, so the computer is asked again which library to keep.
    if (req.master != null && req.master !== deviceId(db)) {
        return { refused: 'master_changed', detail: 'this library was replaced since the round began' };
    }
    return null;
}

/** None, the empty pair, or a number past 0 with its change's uuid. */
const knownPairOk = (k) => k == null || (isPlainObject(k) && Number.isSafeInteger(k.seq)
    && (k.seq === 0 ? k.change == null : k.seq > 0 && typeof k.change === 'string' && k.change.length <= 64));

/** A request that must also name this build's declaration: a hello, and a replace. */
export function checkTrade(db, req) {
    const bad = checkRequest(db, req);
    if (bad) return bad;
    return req.digest === DECLARATION_DIGESTS[req.protocol] ? null
        : { refused: 'update_needed', side: 'receiver', detail: 'a declaration this master does not know' };
}

/**
 * The first message of a round. Refuses a protocol or a declaration this
 * build cannot serve (`update_needed`, and `side` says who must update).
 * `restored` is true when the desktop's newest known pair (number and
 * change uuid) is not in this log: the master came back from a backup, so the
 * desktop must send its whole library for a compare instead of trusting its
 * last number. `settingsKept` names the library settings this deployment keeps
 * to itself (extension.js): the desktop keeps its own values of those.
 */
export function masterHello(db, req, { now = Date.now() } = {}) {
    const bad = checkTrade(db, req);
    if (bad) return bad;
    if (!knownPairOk(req.known)) return { refused: 'bad_value', detail: 'known is a number and a change, or none' };
    return db.transaction(() => {
        const ctx = wireContext(db, { now });
        numberOwnChanges(ctx, now);
        const known = req.known;
        const restored = !!(known && known.seq > 0
            && !ctx.prep('SELECT 1 FROM sync_log WHERE seq = ? AND change = ?').get(known.seq, known.change));
        const clock = Number.isFinite(req.clock) ? req.clock : null;
        return {
            protocol: WIRE_PROTOCOL, master: deviceId(db), clock: now,
            clockOff: clock == null ? null : clock - now, head: headPair(ctx), restored,
            settingsKept: settingsKept(),
        };
    })();
}

/**
 * Rows whose newest number is past `after`, oldest first, each as it stands
 * now (or `gone`), in a page of at most `limit` rows and MAX_PULL_BYTES.
 * `through` is the last number in the page: the desktop asks again after it
 * while `more` is true.
 */
export function masterPull(db, req, { now = Date.now() } = {}) {
    const bad = checkRequest(db, req);
    if (bad) return bad;
    const after = Number.isSafeInteger(req.after) && req.after > 0 ? req.after : 0;
    const limit = Number.isSafeInteger(req.limit) ? Math.max(1, Math.min(MAX_PULL_ROWS, req.limit)) : MAX_PULL_ROWS;
    return db.transaction(() => {
        const ctx = wireContext(db, { now });
        numberOwnChanges(ctx, now);
        const heads = ctx.prep('SELECT tbl, row_key, seq, gone FROM sync_heads WHERE seq > ? ORDER BY seq LIMIT ?').all(after, limit);
        const rows = [];
        let bytes = 0, through = after;
        for (const h of heads) {
            // Not sent, and not said to be gone: each computer keeps its own.
            if (h.tbl === 'settings' && !settingTravels(h.row_key)) { through = h.seq; continue; }
            const w = h.gone ? null : encodeByKey(ctx, h.tbl, h.row_key);
            const row = w ? { s: h.seq, t: h.tbl, k: h.row_key, v: w.v } : { s: h.seq, t: h.tbl, k: h.row_key, gone: true };
            const size = JSON.stringify(row).length;
            if (rows.length && bytes + size > MAX_PULL_BYTES) break;
            rows.push(row);
            bytes += size;
            through = h.seq;
        }
        const more = !!ctx.prep('SELECT 1 FROM sync_heads WHERE seq > ? LIMIT 1').get(through);
        return { rows, through, more, head: headPair(ctx) };
    })();
}

/**
 * Judge and write a desktop's lines, in order, in one transaction. Each gets
 * an answer: `accepted` (written as sent, or already so) with the row's
 * number; `merged` (another device changed the same thing too: `lost` says
 * whether the desktop's version gave way, `row` is the row as it stands here,
 * which the desktop takes); `refused` with a reason, and the row as it stands
 * here (`row`, or `gone` when there is none) for the desktop to take. A line
 * that names a row sent later in the same push is tried again after it.
 * `fault` is for the simulator: called before the transaction commits.
 */
export function masterPush(db, req, { now = Date.now(), fault = null } = {}) {
    const bad = checkRequest(db, req);
    if (bad) return bad;
    if (!Array.isArray(req.lines) || req.lines.length > MAX_PUSH_LINES) {
        return { refused: 'bad_value', detail: `a push carries at most ${MAX_PUSH_LINES} lines` };
    }
    // Measured as the desktop cuts its batches (syncDevice.js `batches`): a larger single line goes alone.
    if (req.lines.length > 1 && req.lines.reduce((n, l) => n + (JSON.stringify(l) ?? '').length, 0) > MAX_PUSH_BYTES) {
        return { refused: 'bad_value', detail: `a push of several lines carries at most ${MAX_PUSH_BYTES} bytes` };
    }
    if (req.request != null && !isUuid(req.request)) return { refused: 'bad_value', detail: 'a request id is a lowercase uuid' };
    // A master made before the tables: made here.
    db.exec(COUNTED_SQL + REQUESTS_SQL);
    ensureUnnamed(db);
    return db.transaction(() => {
        const ctx = wireContext(db, { now });
        if (req.request != null) {
            const seen = ctx.prep('SELECT answer FROM sync_requests WHERE device = ? AND request = ?').pluck().get(req.device, req.request);
            if (seen != null) return JSON.parse(seen);
            ctx.prep('DELETE FROM sync_requests WHERE at < ?').run(isoOf(now - REQUEST_KEPT_MS));
        }
        numberOwnChanges(ctx, now);
        const answers = new Array(req.lines.length);
        // A line that loses gets the master's whole row back, so a small push can
        // ask for a very large answer. Once the rows fill one, the lines left are
        // not judged and go again, by a reason every desktop keeps a line for.
        let rows = 0;
        const judged = (line, final) => {
            if (rows >= MAX_ANSWER_ROWS_BYTES) return { s: 'refused', reason: 'library_full', seq: null, detail: 'the answer is full, the line goes again' };
            const a = judge(ctx, req.device, line, now, final);
            if (a?.row) rows += Buffer.byteLength(JSON.stringify(a.row));
            return a;
        };
        const judgeAll = () => {
            let pending = req.lines.map((_, i) => i);
            for (;;) {
                const again = [];
                for (const i of pending) {
                    const a = judged(req.lines[i], false);
                    if (a) answers[i] = a; else again.push(i);
                }
                if (!again.length) break;
                if (again.length === pending.length) {
                    for (const i of again) answers[i] = judged(req.lines[i], true);
                    break;
                }
                pending = again;
            }
        };
        // A removal, or a change to a row that names a file, can leave a file
        // no row names; a new row cannot, and a first upload is all new rows.
        const mayUnname = req.lines.some(l => l?.g === GONE_LINE || (namesFiles(l?.t) && isUuid(l.k) && rowExists(ctx, l.t, l.k)));
        if (mayUnname) notingUnnamed(db, now, judgeAll); else judgeAll();
        fault?.('judged');
        const answer = { answers, head: headPair(ctx) };
        if (req.request != null) {
            ctx.prep('INSERT INTO sync_requests (device, request, at, answer) VALUES (?, ?, ?, ?)')
                .run(req.device, req.request, isoOf(now), JSON.stringify(answer));
        }
        return answer;
    })();
}

/**
 * Number the site's own edits made since the last request, if any wait: a
 * master that runs for hours between requests keeps its numbers (and the
 * news file, syncNews.js) current. Returns how many it numbered.
 */
export function numberPending(db, { now = Date.now() } = {}) {
    if (!isMaster(db)) return 0;
    const waiting = db.prepare(`SELECT COUNT(*) FROM sync_changes WHERE tbl IN (${WIRE_LIST})`).pluck().get();
    if (!waiting && !markedTables(db, WIRE_TABLES).length) return 0;
    return db.transaction(() => numberOwnChanges(wireContext(db, { now }), now))();
}

/**
 * Start again as a new master with nothing in it: "keep this computer's
 * library" at a first connection where both sides held one. The library is
 * emptied by the caller first (syncLibrary.js `emptyLibrary`, after its
 * backup); here the log, the heads and the device's numbers go, and the
 * master takes a new name, so every computer still connected sees another
 * master in its next hello and is asked again which library to keep.
 * Returns the new master id.
 */
export function restartMaster(db, { now = Date.now() } = {}) {
    if (!isMaster(db)) throw new Error('this library is not a sync master');
    db.transaction(() => {
        for (const t of ['sync_log', 'sync_heads', 'sync_counted', 'sync_requests']) db.exec(`DROP TABLE IF EXISTS ${t}`);
        db.prepare(`DELETE FROM sync_changes WHERE tbl IN (${WIRE_LIST})`).run();
        db.prepare('DELETE FROM sync_rows').run();
        db.prepare("DELETE FROM sync_meta WHERE name = 'role'").run();
        db.prepare("UPDATE sync_meta SET value = ? WHERE name = 'device'").run(randomUUID());
    })();
    return enableMaster(db, { now });
}

// ---- one line ------------------------------------------------------------------------

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The row as it stands here, for an answer that is not `accepted`. */
function standing(ctx, t, k) {
    const head = headOf(ctx, t, k);
    const w = encodeByKey(ctx, t, k);
    return w ? { seq: head?.seq ?? null, row: w.v } : { seq: head?.seq ?? null, row: null, gone: true };
}

const refusedAnswer = (ctx, t, k, reason, column, detail) => ({
    s: 'refused', reason, column: column ?? null, detail: String(detail ?? '').slice(0, 300),
    ...(WIRE[t] && typeof k === 'string' ? standing(ctx, t, k) : { seq: null, row: null, gone: true }),
});

/**
 * The newest change by another device to the same group of row (t, k) after
 * `base`. A whole new row meets every group; a gravestone meets only a row put
 * back after it (`new`). A rating letting go of its text (`place`) is no word
 * on the rating, so a new tap does not meet it.
 */
function rivalOf(ctx, t, k, g, base, device) {
    const groups = g === GONE_LINE ? "grp = 'new'" : g === NEW_LINE ? "(tbl <> 'lesson_ratings' OR grp <> 'place')" : "(grp = ? OR grp = 'new')";
    const args = [t, k, base ?? 0, device, ...(g === GONE_LINE || g === NEW_LINE ? [] : [g])];
    return ctx.prep(`SELECT at, device FROM sync_log WHERE tbl = ? AND row_key = ? AND seq > ? AND device <> ? AND ${groups}
        ORDER BY at DESC, seq DESC LIMIT 1`).get(...args) ?? null;
}

/** The delete mark a row takes from a deleted parent (softDelete.js gives the same). */
const inheritedMark = (table, row) => (row.deleted_by && row.deleted_by !== 'app' ? row.deleted_by : `${table}:${row.uuid}`);

// What a deleted row takes with it, as softDelete.js TAKES has it: [table,
// WHERE over `?` = the row's id]. tools/sync-master-gates.mjs compares the two.
// They reach deleted rows on purpose; the marks sit outside the strings, which
// stay the same text as softDelete.js's.
const SUBTREE = ['WITH RECURSIVE sub(id) AS (',
    '        SELECT id FROM nodes WHERE id = ?', /* with deleted */
    '        UNION ALL SELECT n.id FROM nodes n JOIN sub ON n.parent_id = sub.id)', /* with deleted */
].join('\n');
export const TAKES = Object.freeze({
    projects: [
        ['nodes', 'project_id = ?'],
        ['resources', 'node_id IN (SELECT id FROM nodes WHERE project_id = ?)'], /* with deleted */
        ['flashcards', 'node_id IN (SELECT id FROM nodes WHERE project_id = ?)'], /* with deleted */
        ['quizzes', 'node_id IN (SELECT id FROM nodes WHERE project_id = ?)'], /* with deleted */
    ],
    nodes: [
        ['nodes', `id IN (${SUBTREE} SELECT id FROM sub) AND id <> ?`],
        ['resources', `node_id IN (${SUBTREE} SELECT id FROM sub)`],
        ['flashcards', `node_id IN (${SUBTREE} SELECT id FROM sub)`],
        ['quizzes', `node_id IN (${SUBTREE} SELECT id FROM sub)`],
    ],
    resources: [], flashcards: [], quizzes: [],
});
const argsFor = (where, id) => Array((where.match(/\?/g) || []).length).fill(id);

/**
 * A live row about to be written under a deleted topic or course is written
 * deleted with it: that parent's time, and the mark that brings it back with
 * the parent's Restore. Returns whether the row was changed.
 */
function underDeletedParent(ctx, t, r) {
    if (!['nodes', 'resources', 'flashcards', 'quizzes'].includes(t)) return false;
    const before = r.existing != null ? ctx.prep(`SELECT * FROM "${t}" WHERE uuid = ?`).get(r.key) : {};
    const row = { ...before, ...r.row };
    if (row.deleted_at != null) return false;
    const parents = t === 'nodes' ? [['nodes', row.parent_id], ['projects', row.project_id]] : [['nodes', row.node_id]];
    for (const [pt, id] of parents) {
        if (id == null) continue;
        const p = ctx.prep(`SELECT uuid, deleted_at, deleted_by FROM "${pt}" /* with deleted */ WHERE id = ?`).get(id);
        if (p?.deleted_at) {
            r.row.deleted_at = p.deleted_at;
            r.row.deleted_by = inheritedMark(pt, p);
            return true;
        }
    }
    return false;
}

/**
 * After a write: a deleted row takes its live children along, as softDelete()
 * does; a row brought back brings back what its delete took, as restore()
 * does.
 */
function settleDeletes(ctx, t, k, wasDeleted) {
    if (!CONTENT_TABLES.includes(t)) return;
    const row = ctx.prep(`SELECT * FROM "${t}" WHERE uuid = ?`).get(k);
    if (!row) return;
    if (row.deleted_at) {
        const mark = inheritedMark(t, row);
        for (const [ct, where] of TAKES[t]) {
            ctx.prep(`UPDATE ${ct} SET deleted_at = ?, deleted_by = ? WHERE deleted_at IS NULL AND ${where}`)
                .run(row.deleted_at, mark, ...argsFor(where, row.id));
        }
    } else if (wasDeleted) {
        for (const ct of CONTENT_TABLES) {
            ctx.prep(`UPDATE ${ct} SET deleted_at = NULL, deleted_by = NULL WHERE deleted_by = ? AND deleted_at IS NOT NULL`).run(`${t}:${k}`);
        }
    }
}

// The mark a deleted row ought to carry, from its parent: the mark of the
// nearest deleted one (its own name if it was deleted on its own), or none
// when its parents are live. One copy never breaks this; two deletes merged
// from two copies can (a card keeping its course's mark under a topic deleted
// on its own), and the course's Restore would then bring the card back under
// a deleted topic.
const markFrom = (table, a) => `CASE WHEN ${a}.deleted_at IS NULL THEN NULL
    WHEN ${a}.deleted_by IS NOT NULL AND ${a}.deleted_by <> 'app' THEN ${a}.deleted_by ELSE '${table}:' || ${a}.uuid END`;
const OWED_MARK = {
    nodes: `COALESCE((SELECT ${markFrom('nodes', 'p')} FROM nodes p /* with deleted */ WHERE p.id = x.parent_id),
        (SELECT ${markFrom('projects', 'q')} FROM projects q /* with deleted */ WHERE q.id = x.project_id))`,
    resources: `(SELECT ${markFrom('nodes', 'p')} FROM nodes p /* with deleted */ WHERE p.id = x.node_id)`,
    flashcards: `(SELECT ${markFrom('nodes', 'p')} FROM nodes p /* with deleted */ WHERE p.id = x.node_id)`,
    quizzes: `(SELECT ${markFrom('nodes', 'p')} FROM nodes p /* with deleted */ WHERE p.id = x.node_id)`,
};
const fixMarks = (ctx, t, where, args) => ctx.prep(`UPDATE ${t} AS x SET deleted_by = ${OWED_MARK[t]}
    WHERE x.deleted_at IS NOT NULL AND x.deleted_by IS NOT NULL AND x.deleted_by <> 'app'
      AND x.deleted_by IS NOT ${OWED_MARK[t]} AND (${where})`).run(...args).changes;

/** After a write: row (t, k) and the rows under it carry the marks their parents give. */
function settleMarks(ctx, t, k) {
    if (!TAKES[t]) return;
    if (OWED_MARK[t]) fixMarks(ctx, t, 'x.uuid = ?', [k]);
    const id = ctx.prep(`SELECT id FROM "${t}" WHERE uuid = ?`).pluck().get(k);
    if (id == null) return;
    for (const [ct, where] of TAKES[t] || []) {
        // A topic's mark reaches its children's children one level per pass.
        for (let pass = 0; pass < 64 && fixMarks(ctx, ct, where, argsFor(where, id)); pass++);
    }
}

/** Remove row (t, k) for good, as a purge does: the cascade, and a course's own settings. */
function removeRow(ctx, t, k) {
    if (t === 'settings') {
        ctx.prep('DELETE FROM settings WHERE key = ?').run(k);
        return;
    }
    ctx.prep(`DELETE FROM "${t}" WHERE uuid = ?`).run(k);
    if (t === 'projects') {
        for (const prefix of PROJECT_SETTING_PREFIXES) ctx.prep('DELETE FROM settings WHERE key = ?').run(prefix + k);
    }
}

const rowExists = (ctx, t, k) => !!(t === 'settings'
    ? ctx.prep('SELECT 1 FROM settings WHERE key = ?').get(k)
    : ctx.prep(`SELECT 1 FROM "${t}" WHERE uuid = ?`).get(k));

const pick = (v, cols) => Object.fromEntries(cols.filter(c => Object.hasOwn(v, c)).map(c => [c, v[c]]));

// ---- card schedules (plan 5.5) -----------------------------------------------------------
//
// A card's schedule is judged by its rating, not by when the line was sent:
//   - only the scheduler's own bounds are checked (FSRS7_MODEL_BOUNDS, as
//     scheduleBounds.js checks a tab's write first). Never the card's history
//     here: an honest copy that rated offline would fail a check against the
//     master's "before";
//   - two copies that rated the same card apart: the schedule whose
//     last_reviewed is later stands, and both review rows stay. An undo puts
//     an older last_reviewed back, so an undo that arrives after another
//     copy's rating removes its review row (its own gravestone line) and
//     leaves that schedule alone;
//   - review_count and lapses are added up: the line's `add` says how much
//     each moved on the sending copy since it last took the card from here.
//     A copy whose answer was lost, or that rated again while its push was
//     out, sends its next line from the same base: only what moved since the
//     line taken here counts. They are not recounted from the history, which
//     does not explain every card's counts (an import, a reset);
//   - an edit of the schedule that is no rating (the same last_reviewed) goes
//     by its time, as any edit does;
//   - a line of a compare (syncDevice.js queueMarked, dated 1970) says nothing
//     of when, or whether, the card was rated there: its schedule gives way to
//     any recorded one, an undo included, and its counters still add. The
//     same goes for a number given again here (numberMarked, dated 1970 too).
// A sent schedule that gave way is no lost version: its rating is in the history.

const COUNTERS = ['review_count', 'lapses'];
const addOk = (a) => isPlainObject(a) && Object.keys(a).length > 0
    && Object.entries(a).every(([c, n]) => COUNTERS.includes(c) && Number.isSafeInteger(n) && Math.abs(n) <= 1e6);

/** The first schedule column outside what the scheduler can hold, or null. */
function outOfBounds(v) {
    for (const c of ['stability', 'stability_fast', 'last_interval']) {
        if (typeof v[c] === 'number' && v[c] > FSRS7_MODEL_BOUNDS.sMax) return c;
    }
    const d = v.fsrs_difficulty;
    if (typeof d === 'number' && (d < FSRS7_MODEL_BOUNDS.dMin || d > FSRS7_MODEL_BOUNDS.dMax)) return 'fsrs_difficulty';
    return null;
}

/** What a schedule line carries, in one string: its columns by name and its counter steps. */
const lineSignature = (line) => JSON.stringify([Object.keys(line.v).sort().map(c => [c, line.v[c]]), line.add ?? null]);

const ratedMs = (iso) => (typeof iso === 'string' && readableTime(iso) ? timeMs(iso) : -Infinity);

function judgeSchedule(ctx, device, line, at, rival, head) {
    const { t, k } = line;
    const before = encodeByKey(ctx, t, k)?.v ?? {};
    const counted = ctx.prep('SELECT sent_at, counts FROM sync_counted WHERE device = ? AND row_key = ?').get(device, k);
    let was = null;
    try { was = JSON.parse(counted?.counts ?? 'null'); } catch { /* none kept */ }
    // The same line sent again (its answer was lost): its counters are in already.
    // Its time and what it carries: a second edit within the same millisecond is new.
    const sig = lineSignature(line);
    const again = counted?.sent_at === line.at && (typeof was?.sig !== 'string' || was.sig === sig);
    const mine = ratedMs(line.v.last_reviewed), theirs = ratedMs(before.last_reviewed);
    const undated = (/** @type {string} */ when) => when < '1970-01-02';
    const compared = undated(line.at);
    const wins = !again && (!rival || (!compared && undated(rival.at)) || (!compared && mine > theirs) || (mine === theirs && at > rival.at));
    const v = wins ? { ...line.v } : {};
    // The copy's counters before this line moved them, and after.
    const from = {}, to = {};
    for (const c of COUNTERS) {
        if (line.add?.[c] === undefined) continue;
        to[c] = Number(line.v[c]) || 0;
        from[c] = to[c] - line.add[c];
    }
    if (line.add && !again) {
        // From the base a line taken here had (the same revision and counts):
        // that line's part is in already. A later revision with the same counts is new.
        const sameBase = isPlainObject(was?.base) && (was.rev ?? null) === (line.base ?? null)
            && Object.keys(from).every(c => was.base[c] === from[c] && Number.isSafeInteger(was.sent?.[c]));
        for (const c of Object.keys(from)) {
            const step = sameBase ? to[c] - was.sent[c] : line.add[c];
            v[c] = Math.max(0, (Number(before[c]) || 0) + step);
        }
    }
    if (Object.keys(v).length && !sameValues(before, v, Object.keys(v))) {
        const r = readRow(ctx, { t, k, v });
        if (!r.ok) return refusedAnswer(ctx, t, k, r.reason, r.column, r.detail);
        try {
            ctx.db.transaction(() => writeRow(ctx, r))();
        } catch (e) {
            if (!isRowFault(e)) throw e;
            return refusedAnswer(ctx, t, k, 'bad_value', null, `refused by the schema (${e.code})`);
        }
        harvest(ctx, device, at);
    }
    if (!again) {
        ctx.prep(`INSERT INTO sync_counted (device, row_key, sent_at, counts) VALUES (?, ?, ?, ?)
            ON CONFLICT (device, row_key) DO UPDATE SET sent_at = excluded.sent_at, counts = excluded.counts`)
            .run(device, k, line.at, JSON.stringify({ ...(Object.keys(from).length ? { base: from, sent: to, rev: line.base ?? null } : {}), sig }));
    }
    const after = encodeByKey(ctx, t, k)?.v ?? null;
    const seq = headOf(ctx, t, k)?.seq ?? head?.seq ?? null;
    const sent = Object.keys(line.v);
    if (after && sameValues(after, line.v, sent)) return { s: 'accepted', seq };
    return { s: 'merged', lost: !wins && !again, seq, row: after };
}

// ---- a topic's estimate (plan 5.5) ---------------------------------------------------------
//
// A copy sends a topic's head start (a line per kind, `transfer` or
// `placement`, or the seed columns of a row new there); the rest of the row is
// the master's fold, refused from a copy and sent back down. An empty `row`
// line asks for the master's word: the copy's estimate moved by itself (a
// seed withdrawn, a rebuild) and takes the master's row back. The row is
// named by its topic's uuid.

function judgeEstimate(ctx, device, line, at, final) {
    const { t, k, g } = line;
    if (g === GONE_LINE) return refusedAnswer(ctx, t, k, 'bad_value', null, 'a topic\'s estimate goes with its topic');
    if (!isPlainObject(line.v)) return refusedAnswer(ctx, t, k, 'bad_value', null, 'a line carries its columns');
    if (g === 'row' && Object.keys(line.v).length) {
        return refusedAnswer(ctx, t, k, 'bad_value', null, 'a topic\'s estimate is the master\'s: a copy sends only its head start');
    }
    const allowed = g === NEW_LINE ? Object.keys(line.v) : g === 'row' ? [] : groupColumns(t, g);
    const stray = Object.keys(line.v).find(c => !allowed.includes(c));
    if (stray !== undefined) return refusedAnswer(ctx, t, k, 'unknown_column', stray.slice(0, 64), `not a column of group ${g}`);
    if (Object.hasOwn(line.v, 'node_id') && line.v.node_id !== k) {
        return refusedAnswer(ctx, t, k, 'bad_value', 'node_id', 'a topic\'s estimate is named by its topic');
    }
    const nodeId = ctx.prep('SELECT id FROM nodes /* with deleted */ WHERE uuid = ?').pluck().get(k);
    if (nodeId == null) {
        if (!final) return null;
        return refusedAnswer(ctx, t, k, ctx.prep('SELECT gone FROM sync_heads WHERE tbl = ? AND row_key = ?').pluck().get('nodes', k) ? 'gone' : 'parent_missing',
            'node_id', 'no such topic here');
    }
    // Checked and made local as any row is; on a new row, its topic names it.
    const r = readRow(ctx, { t, k, v: { ...pick(line.v, SEED_COLUMNS), ...(rowExists(ctx, t, k) ? {} : { node_id: k }) } });
    if (!r.ok) return refusedAnswer(ctx, t, k, r.reason, r.column, r.detail);
    const seeds = pick(r.row, SEED_COLUMNS);
    try {
        ctx.db.transaction(() => takeSeeds(ctx, nodeId, seeds, { fresh: g === NEW_LINE, at }))();
    } catch (e) {
        if (!isRowFault(e)) throw e;
        return refusedAnswer(ctx, t, k, 'bad_value', null, `refused by the schema (${e.code})`);
    }
    harvest(ctx, device, at);
    // The rest of the row is the master's word: the copy takes it either way.
    const after = encodeByKey(ctx, t, k)?.v ?? null;
    const seq = headOf(ctx, t, k)?.seq ?? null;
    if (after && sameValues(after, line.v, Object.keys(line.v))) return { s: 'accepted', seq, row: after };
    return { s: 'merged', lost: false, seq, row: after, ...(after ? {} : { gone: true }) };
}

// ---- study time ----------------------------------------------------------------------------
//
// One row holds what one device measured for a topic and activity in one clock
// hour, under the row's own uuid. A copy back from a backup has lost its last
// rows and may measure the same hour again, under a new uuid: two rows then
// claim one place, and both stretches were studied. The row that arrives second
// is stored under a device name made from its own uuid, so both stay and add
// up, and the same row sent again lands where it is. The desktop takes that
// name with the answer (`merged`).
//
// A row only ever grows on the copy that measures it, so of two lengths of one
// row the longer is the later one, whatever the clocks say.

/**
 * The device name study-time row `k` can have here: its own, unless that place
 * is taken, or it is another device's and that hour is full (filled again since
 * a restore). The sender's own time past an hour in one hour keeps its name, and
 * is refused by it: that catches a clock gone wrong, it is no limit on a
 * computer that sends rows under other names.
 */
function studyDeviceFor(ctx, sender, k, v) {
    if (![v.node_id, v.hour, v.activity, v.device].every(x => typeof x === 'string')) return v.device;
    const taken = ctx.prep(`SELECT 1 FROM study_time WHERE node_id = (SELECT id FROM nodes /* with deleted */ WHERE uuid = ?)
        AND hour = ? AND activity = ? AND device = ? AND uuid IS NOT ?`).get(v.node_id, v.hour, v.activity, v.device, k);
    const full = Number.isSafeInteger(v.active_ms) && v.active_ms <= HOUR_MS
        && ctx.prep('SELECT COALESCE(SUM(active_ms), 0) FROM study_time WHERE device = ? AND hour = ? AND uuid IS NOT ?')
            .pluck().get(v.device, v.hour, k) + v.active_ms > HOUR_MS;
    return (v.device === sender ? taken && !full : taken || full) ? derivedUuid(['study_time', 'device', k]) : v.device;
}

/** The columns to write for study-time line `line`; `here`: the row as it stands here, or null. */
function studyTimeToWrite(ctx, device, line, here, rival, at) {
    const v = { ...here, ...(here && rival && !(at > rival.at) ? {} : line.v) };
    if (here && Number.isSafeInteger(line.v.active_ms) && line.v.active_ms >= 0) v.active_ms = Math.max(here.active_ms, line.v.active_ms);
    v.device = studyDeviceFor(ctx, device, line.k, v);
    return v;
}

/** An answer or claim row as it stands here, before a line changes it; null when it is not here or another table. */
const learnerRowHere = (ctx, t, k) => (t === 'mastery_evidence' || t === 'mastery_claims'
    ? ctx.prep(`SELECT * FROM ${t} WHERE uuid = ?`).get(k) ?? null : null);

/**
 * A claim marked on an answer removed here (one another copy took out, or a
 * card observation whose reviews another counts: syncMastery.js) is marked on
 * its topic's newest answer at or before the claim, as the mark trigger
 * (`mastery_evidence_mark_ad`) moves a claim already here.
 */
function claimMarkHere(ctx, v) {
    const m = v.evidence_mark;
    if (!isUuid(m) || ctx.prep('SELECT 1 FROM mastery_evidence WHERE uuid = ?').get(m) || !headOf(ctx, 'mastery_evidence', m)?.gone) return v;
    const node = isUuid(v.node_id) ? ctx.prep('SELECT id FROM nodes /* with deleted */ WHERE uuid = ?').pluck().get(v.node_id) : null;
    if (node == null || !readableTime(v.created_at)) return v;
    const prev = ctx.prep(`SELECT uuid FROM mastery_evidence WHERE node_id = ? AND julianday(created_at) <= julianday(?)
        ORDER BY julianday(created_at) DESC, uuid DESC LIMIT 1`).pluck().get(node, v.created_at);
    return { ...v, evidence_mark: prev ?? 0 };
}

/** A rating given on a lesson text removed here names no text, as the row's own link lets go of it. */
function ratingHere(ctx, v) {
    const l = v.lesson_id;
    return isUuid(l) && !ctx.prep('SELECT 1 FROM lessons WHERE uuid = ?').get(l) && headOf(ctx, 'lessons', l)?.gone ? { ...v, lesson_id: null } : v;
}

/**
 * One line, judged and written. Returns its answer; null when it names a row
 * this push may still bring (`final` false), to be tried again.
 */
function judge(ctx, device, line, now, final) {
    const t = line?.t, k = line?.k, g = line?.g;
    if (!isPlainObject(line)) return refusedAnswer(ctx, null, null, 'bad_value', null, 'a line is an object');
    if (typeof t !== 'string' || !Object.hasOwn(WIRE, t)) return refusedAnswer(ctx, null, null, 'unknown_table', null, typeof t === 'string' ? t.slice(0, 64) : typeof t);
    if (typeof k !== 'string' || (t === 'settings' ? !/^[A-Za-z0-9_-]{1,200}$/.test(k) : !isUuid(k))) {
        return refusedAnswer(ctx, null, null, 'bad_value', null, 'a row is named by a lowercase uuid');
    }
    // A setting that stays on its computer, or that this deployment keeps to
    // itself, is neither written nor removed here.
    if (t === 'settings' && !settingTravels(k)) return refusedAnswer(ctx, t, k, 'unknown_column', 'key', `${k} stays on its computer`);
    if (!groupsOf(t).includes(g)) return refusedAnswer(ctx, t, k, 'bad_value', null, `not a group of ${t}`);
    if (line.base != null && !(Number.isSafeInteger(line.base) && line.base >= 0)) return refusedAnswer(ctx, t, k, 'bad_value', null, 'a base is a number');
    if (!readableTime(line.at)) return refusedAnswer(ctx, t, k, 'bad_value', null, 'when the edit was made');
    for (const extra of Object.keys(line)) {
        if (!['t', 'k', 'g', 'base', 'at', 'v', 'add'].includes(extra)) return refusedAnswer(ctx, t, k, 'bad_value', null, `unexpected ${extra.slice(0, 64)}`);
    }
    const isSchedule = t === 'flashcards' && g === 'schedule';
    if (line.add !== undefined && !(isSchedule && addOk(line.add))) {
        return refusedAnswer(ctx, t, k, 'bad_value', null, 'add carries whole review_count and lapses steps, on a card\'s schedule');
    }
    if (t === 'flashcards' && isPlainObject(line.v)) {
        const off = outOfBounds(line.v);
        if (off) return refusedAnswer(ctx, t, k, 'bad_value', off, 'outside what the scheduler can hold');
    }
    // An edit dated past this clock happened now, as far as anyone can tell.
    const at = isoOf(Math.min(timeMs(line.at), now));
    if (t === 'node_mastery') return judgeEstimate(ctx, device, line, at, final);
    const exists = rowExists(ctx, t, k);
    const head = headOf(ctx, t, k);
    const rival = rivalOf(ctx, t, k, g, line.base, device);
    // A group's line carries that group's columns only (a schedule line too, judged apart below).
    if (g !== NEW_LINE && g !== GONE_LINE && isPlainObject(line.v)) {
        const allowed = groupColumns(t, g);
        const stray = Object.keys(line.v).find(c => !allowed.includes(c));
        if (stray !== undefined) return refusedAnswer(ctx, t, k, 'unknown_column', stray.slice(0, 64), `not a column of group ${g}`);
    }
    if (isSchedule && exists && isPlainObject(line.v)) return judgeSchedule(ctx, device, line, at, rival, head);

    if (g === GONE_LINE) {
        if (line.v !== undefined) return refusedAnswer(ctx, t, k, 'bad_value', null, 'a gravestone carries no columns');
        if (!exists) {
            if (head?.gone) return { s: 'accepted', seq: head.seq };
            // Never here (a master back from a backup): the delete is recorded
            // all the same, so an older copy of the row sent later stays out.
            return { s: 'accepted', seq: append(ctx, t, k, GONE_LINE, device, at) };
        }
        // A row put back under its uuid after this delete stands.
        if (rival && rival.at > at) return { s: 'merged', lost: true, ...standing(ctx, t, k) };
        const prior = learnerRowHere(ctx, t, k);
        removeRow(ctx, t, k);
        if (prior && t === 'mastery_evidence') evidenceWritten(ctx, k, prior, true);
        harvest(ctx, device, at);
        return { s: 'accepted', seq: headOf(ctx, t, k)?.seq ?? null };
    }

    if (!isPlainObject(line.v)) return refusedAnswer(ctx, t, k, 'bad_value', null, 'a line carries its columns');
    const sent = Object.keys(line.v);
    if (!exists) {
        if (head?.gone && !(g === NEW_LINE && at > head.at)) return refusedAnswer(ctx, t, k, 'gone', null, 'removed for good here');
        if (g !== NEW_LINE) return refusedAnswer(ctx, t, k, 'bad_value', null, 'no such row here');
    }
    let before = null;
    let v = t === 'mastery_claims' ? claimMarkHere(ctx, line.v) : t === 'lesson_ratings' ? ratingHere(ctx, line.v) : line.v;
    if (t === 'study_time') {
        v = studyTimeToWrite(ctx, device, line, exists ? encodeByKey(ctx, t, k)?.v ?? null : null, rival, at);
    } else if (exists && rival) {
        before = encodeByKey(ctx, t, k)?.v ?? null;
        // The master's version is newer (or as new: a tie keeps what is here).
        if (!(at > rival.at)) {
            if (before && sameValues(before, line.v, sent)) return { s: 'accepted', seq: head?.seq ?? null };
            return { s: 'merged', lost: true, ...standing(ctx, t, k) };
        }
    }
    const r = readRow(ctx, { t, k, v });
    if (!r.ok) {
        if (r.reason === 'parent_missing' && !final) return null;
        return refusedAnswer(ctx, t, k, r.reason, r.column, r.detail);
    }
    const wasDeleted = CONTENT_TABLES.includes(t) && exists
        && ctx.prep(`SELECT deleted_at FROM "${t}" WHERE uuid = ?`).pluck().get(k) != null;
    const prior = learnerRowHere(ctx, t, k);
    try {
        ctx.db.transaction(() => {
            underDeletedParent(ctx, t, r);
            writeRow(ctx, r);
            settleDeletes(ctx, t, k, wasDeleted);
            settleMarks(ctx, t, k);
            // A topic's estimate takes what is new here once (server/syncMastery.js).
            if (t === 'mastery_evidence') evidenceWritten(ctx, k, prior, !!head);
            if (t === 'mastery_claims') claimWritten(ctx, k, prior, !!head);
        })();
    } catch (e) {
        if (!isRowFault(e)) throw e;
        return refusedAnswer(ctx, t, k, 'bad_value', null, `refused by the schema (${e.code})`);
    }
    harvest(ctx, device, at);
    if (before && !sameValues(before, line.v, sent)) {
        keepVersion(ctx.db, { table: t, key: k, group: g, device: rival.device, reason: 'conflict', at: isoOf(now), data: pick(before, sent) });
    }
    const after = encodeByKey(ctx, t, k)?.v ?? null;
    const seq = headOf(ctx, t, k)?.seq ?? null;
    if ((rival && t !== 'study_time') || !after || !sameValues(after, line.v, sent)) {
        return { s: 'merged', lost: false, seq, row: after, ...(after ? {} : { gone: true }) };
    }
    return { s: 'accepted', seq };
}
