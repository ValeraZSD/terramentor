// server/syncDevice.js — a desktop's side of one sync round with its master
// (server/syncMaster.js; the messages are in server/syncProtocol.js).
//
//   1. hello: the protocol, the declaration's digest, this computer's clock
//      and the newest (number, change uuid) pair the master told it. A master
//      that lacks the pair was restored from a backup: this copy then sends
//      its whole library again for a compare and pulls from the start.
//   2. push: every line of the change list, parents first and gravestones
//      last, in requests of at most 500 lines or 2 MB. An answer clears a line
//      only if the line still holds the time that was sent: an edit made while
//      the round ran keeps its line for the next round. A line the master
//      refused, or whose version lost to a later edit elsewhere, is never left
//      quietly different: this copy takes the master's row and keeps its own
//      version in `sync_kept` ("kept on this computer"). A refusal about the
//      request rather than the row (`update_needed`, `over_plan`) keeps the
//      line, to go again. A refused row the master does not have is never
//      removed here, unless the master removed it for good: this may be its
//      only copy (`refusedAbsent`).
//   3. pull: every row whose newest number is past the last one seen, page by
//      page into `sync_inbox`, which outlives a round cut short; then the
//      inbox is written in one transaction, parents first, again and again
//      while rows still wait for a row later in the inbox. A column whose
//      group has a line waiting here is not written: that edit goes up first
//      and is judged. A row that cannot be written yet (its topic deleted
//      here and not yet sent) stays in the inbox for the next round.
//
// A topic's estimate is the master's fold (server/syncMastery.js): this copy
// sends only its head start, asks for the master's row when its estimate moved
// otherwise, and shows its own only while answers or claims of its own wait to
// go up.
//
// The desktop never decides a conflict; the master does, and this copy takes
// the result. Rows it writes are written inside `quietly()`, so they leave no
// line. `sync_rows` keeps the number each row had when this copy last took it
// from the master: the base of the next edit.
//
// `master` is anything with `hello`, `push` and `pull` taking a request and
// returning (or resolving to) the answer: the master's functions in one
// process, or a client for the site in P5.
//
// No database import: the gates and a server both hand in their connection.

import { GONE_LINE, NEW_LINE } from './syncTables.js';
import { PROJECT_SETTING_PREFIXES } from './settingsSchema.js';
import { settingTravels } from './extension.js';
import { clearMarks, deviceId, markedTables, quietly, syncIsOn } from './syncChanges.js';
import { forgetFileMarks, uncheckFiles } from './syncFiles.js';
import { ensureUnnamed, namesFiles, notingUnnamed } from './syncFreed.js';
import {
    DECLARATION_DIGESTS, LATE_COLUMNS, WIRE, WIRE_PROTOCOL, WIRE_TABLES, cached, encodeByKey, isRowFault, readRow, readableTime, timeMs,
    wireContext, writeRow,
} from './syncWire.js';
import {
    CLOCK_WARN_MS, HELD_REASONS, LATER_REASONS, STAYS_GROUP, MAX_PUSH_BYTES, MAX_PUSH_LINES, columnGroup, ensureKept, groupColumns, groupsOf, isoOf, keepVersion,
    sameValues,
} from './syncProtocol.js';
import { SEEDS } from './syncMastery.js';
import { REPLACED, UNSENT, WRITTEN } from './syncRestore.js';

const INBOX_SQL = `
  CREATE TABLE IF NOT EXISTS sync_inbox (
    tbl TEXT NOT NULL,
    row_key TEXT NOT NULL,
    seq INTEGER NOT NULL,
    body TEXT,
    PRIMARY KEY (tbl, row_key)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS sync_counts (
    row_key TEXT PRIMARY KEY,
    review_count INTEGER NOT NULL,
    lapses INTEGER NOT NULL
  ) WITHOUT ROWID;
`;

// A card's review_count and lapses as this copy last took them from the
// master. A schedule line sends how far each moved since (`add`), and the
// master adds that to its own (syncMaster.js, card schedules): two copies
// that rated one card apart both count.
const COUNTERS = ['review_count', 'lapses'];
// The lines of a topic's estimate whose columns go up: its head start, a line
// per kind (server/syncMastery.js). Any other change goes up empty, to ask for
// the master's word; a gravestone goes with the topic's.
const ESTIMATE_SENT = [NEW_LINE, 'transfer', 'placement'];
const countsOf = (db, k) => cached(db, 'SELECT review_count, lapses FROM sync_counts WHERE row_key = ?').get(k) ?? null;
function setCounts(db, k, v) {
    if (!COUNTERS.every(c => Number.isSafeInteger(v?.[c]))) return;
    cached(db, `INSERT INTO sync_counts (row_key, review_count, lapses) VALUES (?, ?, ?)
        ON CONFLICT (row_key) DO UPDATE SET review_count = excluded.review_count, lapses = excluded.lapses`).run(k, v.review_count, v.lapses);
}
const dropCounts = (db, k) => cached(db, 'DELETE FROM sync_counts WHERE row_key = ?').run(k);

const WIRE_LIST = WIRE_TABLES.map(t => `'${t}'`).join(', ');
const tableOrder = (t) => WIRE_TABLES.indexOf(t);
/**
 * Answers and claims: the master folds each new one into its topic as it
 * arrives (syncMastery.js), and the fold depends on order. A push sends them
 * as they were answered, a claim between the answers it came between (it names
 * only topics and answers, so it may go at the answers' place in wire order).
 */
const ANSWERED = new Set(['mastery_evidence', 'mastery_claims']);
const pushRank = (t) => tableOrder(ANSWERED.has(t) ? 'mastery_evidence' : t);
const keyOf = (t, k) => `${t}\u0000${k}`;
const pick = (v, cols) => Object.fromEntries(cols.filter(c => Object.hasOwn(v, c)).map(c => [c, v[c]]));
const omit = (v, cols) => Object.fromEntries(Object.entries(v).filter(([c]) => !cols.includes(c)));

const metaOf = (db, name) => cached(db,'SELECT value FROM sync_meta WHERE name = ?').pluck().get(name) ?? null;
const setMeta = (db, name, value) => cached(db,
    'INSERT INTO sync_meta (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value').run(name, value);

function ensureRoundTables(db) {
    db.exec(INBOX_SQL + OUTBOX_SQL);
    ensureKept(db);
    ensureUnnamed(db);
}

/** The newest (number, change) pair the master told this copy, or null. */
function knownPair(db) {
    try { return JSON.parse(metaOf(db, 'known') ?? 'null'); } catch { return null; }
}
const setKnown = (db, head) => { if (head && Number.isSafeInteger(head.seq)) setMeta(db, 'known', JSON.stringify({ seq: head.seq, change: head.change })); };

// ---- the whole library as lines --------------------------------------------------------

/**
 * One `new` line for every travelling row, so the next push sends the whole
 * library: the first connection of a library only this computer holds, and
 * the compare after a restored master. A row's other lines fold into it, at
 * the latest of their times; gravestones stay. Bases are cleared: nothing
 * here is known to be on the master.
 */
export function queueWholeLibrary(db, { at = isoOf(Date.now()) } = {}) {
    if (!syncIsOn(db)) throw new Error('sync is off for this library');
    ensureRoundTables(db);
    const ctx = wireContext(db);
    db.transaction(() => {
        const put = cached(db,`INSERT INTO sync_changes (tbl, row_key, grp, base, changed_at) VALUES (?, ?, '${NEW_LINE}', NULL, ?)
            ON CONFLICT (tbl, row_key, grp) DO UPDATE SET base = NULL`);
        for (const t of WIRE_TABLES) {
            const keys = t === 'settings'
                ? cached(db,'SELECT key FROM settings').pluck().all().filter(k => encodeByKey(ctx, 'settings', k))
                : cached(db,`SELECT uuid FROM "${t}" WHERE uuid IS NOT NULL`).pluck().all();
            for (const k of keys) put.run(t, k, at);
        }
        cached(db,`UPDATE sync_changes SET changed_at = (SELECT MAX(c.changed_at) FROM sync_changes c
                WHERE c.tbl = sync_changes.tbl AND c.row_key = sync_changes.row_key AND c.grp <> '${GONE_LINE}')
            WHERE grp = '${NEW_LINE}' AND tbl IN (${WIRE_LIST})`).run();
        cached(db,`DELETE FROM sync_changes WHERE grp NOT IN ('${NEW_LINE}', '${GONE_LINE}') AND tbl IN (${WIRE_LIST})`).run();
        cached(db,`UPDATE sync_changes SET base = NULL WHERE tbl IN (${WIRE_LIST})`).run();
        // Every card goes whole: its counts as they stand, no step.
        cached(db, 'DELETE FROM sync_counts').run();
        // A table marked for a compare goes up with the rest.
        clearMarks(db, WIRE_TABLES);
    })();
}

/**
 * A table marked `compare:` was open to writing while its triggers were off
 * (syncChanges.js liftChangeTriggers), so an edit made then has no line. Each
 * of its rows gets the lines an edit of all of it would leave; the next push
 * sends them, and the master takes what differs. Dated 1970, as nothing says
 * when such an edit was made: one another copy recorded wins over it, and what
 * was here is kept to look back at. Each compare a millisecond after the one
 * before, or the master would take a second one for the first sent again. A
 * head start withdrawn here did keep its time, and goes up as of that; a kind
 * never placed, or with a time the master would refuse, says nothing. A row
 * whose new line or gravestone waits has its one line already. A row missing
 * here is not sent as removed: it may as well never have come. Returns the
 * lines written.
 */
function queueMarked(db) {
    const marked = markedTables(db, WIRE_TABLES);
    // A first copy down sends nothing yet (`startOver`): the marks wait for it.
    if (!marked.length || firstCopyOf(db) === 'down') return 0;
    const turn = (Number(metaOf(db, 'compared')) || 0) + 1;
    const at = isoOf(turn);
    let queued = 0;
    db.transaction(() => {
        setMeta(db, 'compared', String(turn));
        for (const t of marked) {
            const key = t === 'settings' ? 'x.key' : 'x.uuid';
            const free = `${key} IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM sync_changes c WHERE c.tbl = '${t}' AND c.row_key = ${key} AND c.grp IN ('${NEW_LINE}', '${GONE_LINE}'))`;
            for (const g of groupsOf(t).filter(name => name !== NEW_LINE && name !== GONE_LINE)) {
                const seed = t === 'node_mastery' ? SEEDS[g] : null;
                queued += cached(db, `INSERT INTO sync_changes (tbl, row_key, grp, base, changed_at)
                    SELECT '${t}', ${key}, '${g}', r.rev, ? FROM "${t}" x JOIN sync_rows r ON r.tbl = '${t}' AND r.row_key = ${key}
                    WHERE ${free}${seed ? ` AND x.${seed.prior} IS NOT NULL` : ''} ON CONFLICT (tbl, row_key, grp) DO NOTHING`).run(at).changes;
                if (!seed) continue;
                for (const w of cached(db, `SELECT x.uuid AS k, x.${seed.at} AS at, r.rev FROM node_mastery x JOIN sync_rows r ON r.tbl = '${t}' AND r.row_key = x.uuid
                    WHERE ${free} AND x.${seed.prior} IS NULL AND x.${seed.at} IS NOT NULL`).all()) {
                    if (readableTime(w.at)) queued += cached(db, `INSERT INTO sync_changes (tbl, row_key, grp, base, changed_at) VALUES ('${t}', ?, '${g}', ?, ?) ON CONFLICT (tbl, row_key, grp) DO NOTHING`).run(w.k, w.rev, w.at).changes;
                }
            }
            queued += cached(db, `INSERT INTO sync_changes (tbl, row_key, grp, base, changed_at)
                SELECT '${t}', ${key}, '${NEW_LINE}', NULL, ? FROM "${t}" x
                WHERE ${free} AND NOT EXISTS (SELECT 1 FROM sync_rows r WHERE r.tbl = '${t}' AND r.row_key = ${key})
                AND NOT EXISTS (SELECT 1 FROM sync_inbox i WHERE i.tbl = '${t}' AND i.row_key = ${key})`).run(at).changes;
        }
        clearMarks(db, marked);
    })();
    return queued;
}

/**
 * After a restored master: forget its old numbers, send everything, pull from
 * the start. One transaction: stopped halfway, the next round would find
 * nothing to start over from and never send the whole library. A first copy
 * down sends nothing yet: this computer held no library, and its settings,
 * sent now, would be written over the account's (what was made here since goes
 * up when the copy is done, syncDriver.js).
 */
function startOver(db, now) {
    ensureRoundTables(db);
    db.transaction(() => {
        cached(db,'DELETE FROM sync_rows').run();
        cached(db,'DELETE FROM sync_inbox').run();
        setMeta(db, 'pulled', '0');
        cached(db,"DELETE FROM sync_meta WHERE name = 'known'").run();
        forgetFileMarks(db);
        if (firstCopyOf(db) === 'down') cached(db, `UPDATE sync_changes SET base = NULL WHERE tbl IN (${WIRE_LIST})`).run();
        else queueWholeLibrary(db, { at: metaOf(db, 'last_round_at') ?? isoOf(now) });
    })();
}

// ---- push --------------------------------------------------------------------------------

// The lines of one push as they stood when it began, rows and all. A table of
// the connection's own, which SQLite keeps in a temporary file once it is
// large: a whole library going up never sits in memory at once, and an edit
// made while a request is out changes nothing that is still to be sent.
const OUTBOX_SQL = `
  CREATE TEMP TABLE IF NOT EXISTS sync_outbox (
    id INTEGER PRIMARY KEY,
    part INTEGER NOT NULL,
    rank INTEGER NOT NULL,
    depth INTEGER NOT NULL,
    ms REAL NOT NULL,
    tab INTEGER NOT NULL,
    wrote INTEGER NOT NULL,
    k TEXT NOT NULL,
    g TEXT NOT NULL,
    size INTEGER NOT NULL,
    body TEXT NOT NULL
  );
`;
function emptyOutbox(db) {
    // Most rounds have nothing to send, and then write nothing here.
    if (cached(db, 'SELECT 1 FROM temp.sync_outbox LIMIT 1').get()) cached(db, 'DELETE FROM temp.sync_outbox').run();
}
/** Lines read from the change list at a time while the outbox is filled. */
const LINES_AT_ONCE = 1000;
const EARLY = 0, LATE = 1, GONE = 2;

/**
 * Fill the outbox with the lines to send, in an order the master can write:
 * tables in wire order, topics parents first; then a new row's columns that
 * name rows of a later table (`LATE_COLUMNS`), and any line carrying them;
 * gravestones last, children before parents. Each entry (`entriesOf`): `wire`
 * (what is sent) and `local` (the line it clears). A new row's early part
 * `holds` its line: only its late follow-up, accepted, clears it, so a round
 * cut between the two sends both again. A line whose row is no longer here
 * (taken by a delete applied from the master) is dropped.
 */
function fillOutbox(ctx) {
    const db = ctx.db;
    let depth = null;
    const depthOf = (k) => {
        depth ??= new Map(cached(db,`WITH RECURSIVE d(id, n) AS (
                SELECT id, 0 FROM nodes /* with deleted */ WHERE parent_id IS NULL
                UNION SELECT c.id, d.n + 1 FROM nodes /* with deleted */ c JOIN d ON c.parent_id = d.id WHERE d.n < 10000)
            SELECT nodes.uuid AS u, MIN(d.n) AS n FROM d JOIN nodes /* with deleted */ ON nodes.id = d.id GROUP BY d.id`).all().map(r => [r.u, r.n]));
        return depth.get(k) ?? 0;
    };
    const insert = cached(db, `INSERT INTO temp.sync_outbox (part, rank, depth, ms, tab, wrote, k, g, size, body)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    /** `answered`: when an answer or claim was given, and its number here. */
    const put = (part, entry, answered = null) => {
        const { t, k, g } = entry.wire;
        // Gravestones go the other way round.
        const way = part === GONE ? -1 : 1;
        insert.run(part, way * pushRank(t), t === 'nodes' ? way * depthOf(k) : 0, answered?.ms ?? 0, way * tableOrder(t), answered?.id ?? 0, k, g,
            Buffer.byteLength(JSON.stringify(entry.wire), 'utf8'), JSON.stringify(entry));
    };
    const collect = (l) => {
        const local = { tbl: l.tbl, row_key: l.row_key, grp: l.grp, changed_at: l.changed_at };
        const head = { t: l.tbl, k: l.row_key, g: l.grp, base: l.base, at: l.changed_at };
        // A topic's estimate is the master's fold: only its head start goes up.
        // Moved here by itself, it asks for the master's row with an empty line.
        if (l.tbl === 'node_mastery' && !ESTIMATE_SENT.includes(l.grp)) {
            if (l.grp === GONE_LINE) cached(db, 'DELETE FROM sync_changes WHERE tbl = ? AND row_key = ? AND grp = ?').run(l.tbl, l.row_key, l.grp);
            else put(EARLY, { wire: { ...head, v: {} }, local });
            return;
        }
        if (l.grp === GONE_LINE) { put(GONE, { wire: head, local }); return; }
        const w = encodeByKey(ctx, l.tbl, l.row_key);
        if (!w) {
            cached(db,'DELETE FROM sync_changes WHERE tbl = ? AND row_key = ? AND grp = ?').run(l.tbl, l.row_key, l.grp);
            return;
        }
        const answered = ANSWERED.has(l.tbl) ? {
            ms: readableTime(w.v?.created_at) ? timeMs(w.v.created_at) : 0,
            // Answers keep whole seconds: two in one second go in the order this copy wrote them.
            id: cached(db, `SELECT id FROM ${l.tbl} WHERE uuid = ?`).pluck().get(l.row_key) ?? 0,
        } : null;
        const lateCols = LATE_COLUMNS[l.tbl] || [];
        if (l.grp === NEW_LINE) {
            // Both parts of a split new row check the whole row before clearing its one line.
            if (!lateCols.length) put(EARLY, { wire: { ...head, v: w.v }, local }, answered);
            else {
                put(EARLY, { wire: { ...head, v: omit(w.v, lateCols) }, local, holds: true, sent: w.v }, answered);
                const g = columnGroup(l.tbl, lateCols[0]) ?? 'row';
                put(LATE, { wire: { t: l.tbl, k: l.row_key, g, base: l.base, at: l.changed_at, v: pick(w.v, lateCols) }, local, sent: w.v }, answered);
            }
        } else {
            const cols = groupColumns(l.tbl, l.grp);
            const entry = { wire: { ...head, v: pick(w.v, cols) }, local };
            const was = l.tbl === 'flashcards' && l.grp === 'schedule' ? countsOf(db, l.row_key) : null;
            if (was) entry.wire.add = Object.fromEntries(COUNTERS.map(c => [c, (Number(w.v[c]) || 0) - was[c]]));
            put(cols.some(c => lateCols.includes(c)) ? LATE : EARLY, entry, answered);
        }
    };
    // The + keeps SQLite on the key as a whole: by table alone, each page would
    // read that table's lines from the first again.
    const next = cached(db, `SELECT tbl, row_key, grp, base, changed_at FROM sync_changes
        WHERE +tbl IN (${WIRE_LIST}) AND (tbl, row_key, grp) > (?, ?, ?) ORDER BY tbl, row_key, grp LIMIT ${LINES_AT_ONCE}`);
    db.transaction(() => {
        emptyOutbox(db);
        for (let at = ['', '', '']; ;) {
            const lines = next.all(...at);
            lines.forEach(collect);
            if (lines.length < LINES_AT_ONCE) break;
            const last = lines.at(-1);
            at = [last.tbl, last.row_key, last.grp];
        }
    })();
}

/** The entries of one request, by their numbers in the outbox. */
const entriesOf = (db, ids) => ids.map(id => JSON.parse(cached(db, 'SELECT body FROM temp.sync_outbox WHERE id = ?').pluck().get(id)));

/**
 * The outbox in order, cut into requests, each the numbers of its lines there:
 * at most MAX_PUSH_LINES lines and MAX_PUSH_BYTES; a larger single line goes
 * alone. Counted in UTF-8 bytes, as the request travels: a text in
 * Chinese or Arabic is two to three times its length in characters. (The
 * master counts characters, which is never more, so a batch cut here passes.)
 */
function batches(db) {
    const out = [];
    let cur = [], bytes = 0;
    for (const [id, size] of cached(db, 'SELECT id, size FROM temp.sync_outbox ORDER BY part, rank, depth, ms, tab, wrote, k, g').raw().all()) {
        if (cur.length && (cur.length >= MAX_PUSH_LINES || bytes + size > MAX_PUSH_BYTES)) { out.push(cur); cur = []; bytes = 0; }
        cur.push(id);
        bytes += size;
    }
    if (cur.length) out.push(cur);
    return out;
}

/**
 * Whether the line went up as it stands: still there with its time, and the
 * row still holds what was sent. The app answers requests while a push waits,
 * and an edit then may leave the line as it was (a new row's line takes no
 * later time; two edits can share a millisecond): the line stays for the next
 * round instead of being cleared over an edit the master never saw.
 */
function stillSent(ctx, local, wire, sent = wire.v) {
    const db = ctx.db;
    if (!cached(db,'SELECT 1 FROM sync_changes WHERE tbl = ? AND row_key = ? AND grp = ? AND changed_at = ?')
        .get(local.tbl, local.row_key, local.grp, local.changed_at)) return false;
    if (sent === undefined) return true;
    const now = encodeByKey(ctx, wire.t, wire.k);
    return !!now && sameValues(now.v, sent, Object.keys(sent));
}
const clearLine = (db, local) => cached(db,'DELETE FROM sync_changes WHERE tbl = ? AND row_key = ? AND grp = ? AND changed_at = ?')
    .run(local.tbl, local.row_key, local.grp, local.changed_at);

/** Put the master's word on a row in the inbox, unless a newer one is there. `v` null: the row is not there. */
function toInbox(db, t, k, seq, v) {
    cached(db,`INSERT INTO sync_inbox (tbl, row_key, seq, body) VALUES (?, ?, ?, ?)
        ON CONFLICT (tbl, row_key) DO UPDATE SET seq = excluded.seq, body = excluded.body WHERE excluded.seq >= sync_inbox.seq`)
        .run(t, k, seq ?? 0, v == null ? null : JSON.stringify(v));
}

const forgetStays = (db, t, k) => cached(db, 'DELETE FROM sync_kept WHERE tbl = ? AND row_key = ? AND grp = ?').run(t, k, STAYS_GROUP);

/**
 * A line refused for a row the master does not have, and did not remove for
 * good. The row stays here, whatever the reason. Its line waits when the
 * reason passes by itself; an edit to a row the master never took sends the
 * whole row next; a new row it cannot take is listed as kept here, and its
 * next edit tries again.
 */
function refusedAbsent(ctx, { wire, local, sent }, a, tally, now, held) {
    const db = ctx.db;
    // The late part of a new row waits with the early one.
    const latePart = local.grp === NEW_LINE && wire.g !== NEW_LINE;
    if (LATER_REASONS.includes(a.reason) || latePart) { tally.held++; held.add(keyOf(wire.t, wire.k)); return; }
    if (!stillSent(ctx, local, wire, sent)) return;
    clearLine(db, local);
    if (local.grp !== NEW_LINE) {
        cached(db, `INSERT INTO sync_changes (tbl, row_key, grp, base, changed_at) VALUES (?, ?, '${NEW_LINE}', NULL, ?)
            ON CONFLICT (tbl, row_key, grp) DO NOTHING`).run(wire.t, wire.k, local.changed_at);
        tally.requeued++;
        return;
    }
    tally.refused++;
    forgetStays(db, wire.t, wire.k);
    keepVersion(db, {
        table: wire.t, key: wire.k, group: STAYS_GROUP, device: deviceId(db), reason: a.reason,
        detail: [a.column, a.detail].filter(Boolean).join(': ') || null, at: isoOf(now), data: sent ?? wire.v,
    });
}

/** Drop the entries a removed row has already that hold the same words as this one. */
function forgetSameText(db, table, key, data) {
    const columns = WRITTEN[table] ?? Object.keys(data);
    for (const k of cached(db, "SELECT id, data FROM sync_kept WHERE tbl = ? AND row_key = ? AND reason = 'gone' AND data IS NOT NULL").all(table, key)) {
        if (sameValues(JSON.parse(k.data), data, columns)) cached(db, 'DELETE FROM sync_kept WHERE id = ?').run(k.id);
    }
}

/** Take one push's answers: clear what went, keep what lost, queue the master's rows; `held` takes the rows whose lines wait and that the master says it does not have. */
function takeAnswers(ctx, batch, res, tally, now, settingsKept, held) {
    const db = ctx.db;
    if (!Array.isArray(res?.answers) || res.answers.length !== batch.length) throw new Error('the master answered a push with the wrong number of answers');
    const own = deviceId(db);
    quietly(db, () => {
        batch.forEach(({ wire, local, holds, sent }, i) => {
            const a = res.answers[i] || {};
            const same = local ? stillSent(ctx, local, wire, sent) : true;
            // The master counted the line's reviews (a schedule merged there counts too):
            // its counters are the base the next line moves from.
            const counted = a.s === 'accepted' || (a.s === 'merged' && wire.g === 'schedule');
            // The files of a row the master took are asked about again: it frees
            // one no row there named, which this copy still marks as there.
            if (a.s === 'accepted' || a.s === 'merged') uncheckFiles(db, wire.t, wire.v);
            if (counted && wire.t === 'flashcards' && same && wire.v && COUNTERS.every(c => Object.hasOwn(wire.v, c))) setCounts(db, wire.k, wire.v);
            if (a.s === 'accepted') {
                tally.accepted++;
                if (wire.g === GONE_LINE) tally.removed++;
                if (local && same && !holds) clearLine(db, local);
                forgetStays(db, wire.t, wire.k);
                // A topic's estimate: the columns this copy does not send are the master's word.
                if (a.row && wire.t === 'node_mastery') toInbox(db, wire.t, wire.k, a.seq, a.row);
                return;
            }
            if (a.s === 'refused' && HELD_REASONS.includes(a.reason)) { tally.held++; if (a.gone) held.add(keyOf(wire.t, wire.k)); return; }
            // A setting the master keeps to itself (its hello names it): this computer
            // goes on with its own value or none. Nothing is sent again or listed as
            // kept, and the master's "not here" is no removal: in the inbox it would
            // take away a value set here later. A value it refuses without naming the
            // setting (a master of an older version) is listed as kept, below.
            if (a.s === 'refused' && wire.t === 'settings' && a.reason === 'unknown_column'
                && (settingsKept.includes(wire.k) || !present(db, 'settings', wire.k))) {
                if (local && same) clearLine(db, local);
                forgetStays(db, wire.t, wire.k);
                return;
            }
            if (a.s === 'refused' && a.gone && a.reason !== 'gone' && local && local.grp !== GONE_LINE && present(db, wire.t, wire.k)) {
                refusedAbsent(ctx, { wire, local, sent }, a, tally, now, held);
                return;
            }
            if (a.s === 'merged') tally.merged++; else tally.refused++;
            if (!same) return;
            const lost = a.s === 'refused' || a.lost;
            // A new row's early part that stood (merged, not lost) still holds its line for the late part.
            if (local && !(holds && !lost)) clearLine(db, local);
            // A schedule that gave way to a later rating is no lost version: its rating is in the history.
            const ratedApart = a.s === 'merged' && wire.t === 'flashcards' && wire.g === 'schedule'
                && wire.v?.last_reviewed !== a.row?.last_reviewed;
            if (lost && wire.v && !ratedApart) {
                // Removed for good there: the row goes here too, so the whole of it is
                // kept (Restore makes it again from that), once, whatever lines it had.
                // An edit time alone keeps nothing (`keepVersion`), so it replaces nothing.
                // Only one of the same words: other text, kept when the row was removed before, stays.
                const whole = a.reason === 'gone' && wire.g !== 'edited' ? encodeByKey(ctx, wire.t, wire.k)?.v : null;
                if (whole) forgetSameText(db, wire.t, wire.k, whole);
                keepVersion(db, {
                    table: wire.t, key: wire.k, group: wire.g, device: own, reason: a.s === 'refused' ? a.reason : 'conflict',
                    detail: a.s === 'refused' ? [a.column, a.detail].filter(Boolean).join(': ') : null, at: isoOf(now), data: whole ?? wire.v,
                });
            }
            if (a.row || a.gone) toInbox(db, wire.t, wire.k, a.seq, a.gone ? null : a.row);
        });
    });
    setKnown(db, res.head);
}

// ---- pull ----------------------------------------------------------------------------------

function storePage(db, page) {
    db.transaction(() => {
        for (const r of page.rows) toInbox(db, r.t, r.k, r.s, r.gone ? null : r.v);
        setMeta(db, 'pulled', String(page.through));
        setKnown(db, page.head);
    })();
}

/** Groups of each row with a line waiting here. */
function waitingLines(db) {
    const m = new Map();
    for (const l of cached(db,`SELECT tbl, row_key, grp FROM sync_changes WHERE tbl IN (${WIRE_LIST})`).all()) {
        // A change to a topic's estimate whose columns never go up waits for nothing.
        if (l.tbl === 'node_mastery' && !ESTIMATE_SENT.includes(l.grp)) continue;
        const key = keyOf(l.tbl, l.row_key);
        if (!m.has(key)) m.set(key, new Set());
        m.get(key).add(l.grp);
    }
    return m;
}

/**
 * Topics (by uuid) with an answer or a claim here the master has not folded:
 * each shows its own estimate until it has none waiting.
 */
const unfoldedTopics = (db) => new Set(cached(db, `
    SELECT n.uuid FROM sync_changes s JOIN mastery_evidence e ON e.uuid = s.row_key JOIN nodes n /* with deleted */ ON n.id = e.node_id
    WHERE s.tbl = 'mastery_evidence'
    UNION SELECT n.uuid FROM sync_changes s JOIN mastery_claims c ON c.uuid = s.row_key JOIN nodes n /* with deleted */ ON n.id = c.node_id
    WHERE s.tbl = 'mastery_claims'`).pluck().all());

const revOf = (db, t, k) => cached(db,'SELECT rev FROM sync_rows WHERE tbl = ? AND row_key = ?').pluck().get(t, k) ?? null;
const setRev = (db, t, k, rev) => cached(db,
    'INSERT INTO sync_rows (tbl, row_key, rev) VALUES (?, ?, ?) ON CONFLICT (tbl, row_key) DO UPDATE SET rev = excluded.rev').run(t, k, rev);
const present = (db, t, k) => !!(t === 'settings'
    ? cached(db,'SELECT 1 FROM settings WHERE key = ?').get(k)
    : cached(db,`SELECT 1 FROM "${t}" WHERE uuid = ?`).get(k));

function removeHere(db, t, k) {
    if (t === 'settings') { cached(db,'DELETE FROM settings WHERE key = ?').run(k); return; }
    cached(db,`DELETE FROM "${t}" WHERE uuid = ?`).run(k);
    if (t === 'projects') for (const p of PROJECT_SETTING_PREFIXES) cached(db,'DELETE FROM settings WHERE key = ?').run(p + k);
}

/**
 * Write the inbox, in one transaction that records nothing. Returns the rows
 * written, how many of them were removals, and the rows still waiting.
 * `held`: rows (`keyOf`) whose lines the master put off this round, saying it does not have them.
 * `fault` is for the simulator: called before the transaction commits.
 */
function applyInbox(ctx, now, fault, held) {
    const db = ctx.db;
    const own = deviceId(db);
    let applied = 0, removed = 0;
    const write = () => {
        const entries = cached(db,'SELECT tbl, row_key, seq, body FROM sync_inbox').all()
            .filter(e => WIRE[e.tbl])
            .map(e => ({ ...e, v: e.body == null ? null : JSON.parse(e.body), done: false, lateDone: false }));
        const ups = entries.filter(e => e.v).sort((a, b) => tableOrder(a.tbl) - tableOrder(b.tbl) || a.seq - b.seq);
        const gones = entries.filter(e => !e.v).sort((a, b) => tableOrder(b.tbl) - tableOrder(a.tbl) || a.seq - b.seq);
        let waiting = waitingLines(db);
        const unfolded = unfoldedTopics(db);

        const upsert = (e) => {
            // A setting that stays on this computer is not the master's to write.
            if (e.tbl === 'settings' && !settingTravels(e.row_key)) return true;
            const rev = revOf(db, e.tbl, e.row_key);
            if (rev != null && rev > e.seq) return true;
            // The master's estimate waits in the inbox while this copy has answers there it has not seen.
            if (e.tbl === 'node_mastery' && unfolded.has(e.row_key)) { e.putOff = true; return true; }
            const groups = waiting.get(keyOf(e.tbl, e.row_key));
            if (groups?.has(NEW_LINE) || groups?.has(GONE_LINE)) return true;
            const v = groups?.size
                ? Object.fromEntries(Object.entries(e.v).filter(([c]) => {
                    const g = columnGroup(e.tbl, c);
                    return g != null && !groups.has(g);
                }))
                : e.v;
            let r = readRow(ctx, { t: e.tbl, k: e.row_key, v });
            let partial = false;
            if (!r.ok && (LATE_COLUMNS[e.tbl] || []).includes(r.column) && !e.lateDone) {
                r = readRow(ctx, { t: e.tbl, k: e.row_key, v: omit(v, LATE_COLUMNS[e.tbl]) });
                partial = true;
            }
            if (!r.ok) return false;
            try {
                db.transaction(() => writeRow(ctx, r))();
            } catch (err) {
                if (isRowFault(err)) return false;
                throw err;
            }
            if (partial) { e.lateDone = true; return 'partial'; }
            if (e.tbl === 'flashcards' && COUNTERS.every(c => Object.hasOwn(v, c))) setCounts(db, e.row_key, v);
            setRev(db, e.tbl, e.row_key, e.seq);
            applied++;
            return true;
        };

        // Rows with a line here that a delete's cascade may take. One changed
        // since this round's push (a topic dragged in, an answer given while the
        // round ran) puts the removal off: the line goes up first. So does one
        // a full server could not judge: it may hold the row elsewhere. One the
        // master put off and says it does not have goes, kept as a version,
        // never lost unseen. False: put off.
        const removeWithCare = (e) => {
            const guarded = [];
            for (const [key, groups] of waiting) {
                if (![...groups].some(g => g !== GONE_LINE)) continue;
                const [t, k] = key.split('\u0000');
                if (t === e.tbl && k === e.row_key) continue;
                const w = encodeByKey(ctx, t, k);
                if (w) guarded.push({ t, k, groups, v: w.v });
            }
            const PUT_OFF = {};
            try {
                db.transaction(() => {
                    removeHere(db, e.tbl, e.row_key);
                    if (guarded.some(g => !held.has(keyOf(g.t, g.k)) && !present(db, g.t, g.k))) throw PUT_OFF;
                })();
            } catch (err) {
                if (err === PUT_OFF) return false;
                throw err;
            }
            cached(db,'DELETE FROM sync_rows WHERE tbl = ? AND row_key = ?').run(e.tbl, e.row_key);
            if (e.tbl === 'flashcards') dropCounts(db, e.row_key);
            for (const g of guarded) {
                if (present(db, g.t, g.k)) continue;
                keepVersion(db, { table: g.t, key: g.k, group: [...g.groups].join(','), device: own, reason: 'gone',
                    detail: `${e.tbl} ${e.row_key} was removed for good`, at: isoOf(now), data: g.v });
                cached(db,'DELETE FROM sync_changes WHERE tbl = ? AND row_key = ?').run(g.t, g.k);
                cached(db,'DELETE FROM sync_rows WHERE tbl = ? AND row_key = ?').run(g.t, g.k);
            }
            if (guarded.length) waiting = waitingLines(db);
            applied++;
            removed++;
            return true;
        };

        const gone = (e) => {
            const groups = waiting.get(keyOf(e.tbl, e.row_key));
            // An edit of ours to this row goes up first; the master answers it.
            // The gravestone stays in the inbox meanwhile.
            if (groups && [...groups].some(g => g !== GONE_LINE)) { e.putOff = true; return; }
            // A setting that stays on this computer is never the master's to remove.
            if (e.tbl === 'settings' && !settingTravels(e.row_key)) return;
            if (present(db, e.tbl, e.row_key)) { if (!removeWithCare(e)) e.putOff = true; }
            else cached(db,'DELETE FROM sync_rows WHERE tbl = ? AND row_key = ?').run(e.tbl, e.row_key);
        };

        const writeUps = () => {
            for (let progress = true; progress;) {
                progress = false;
                for (const e of ups) {
                    if (e.done) continue;
                    const r = upsert(e);
                    if (r === true) { e.done = true; progress = true; } else if (r === 'partial') progress = true;
                }
            }
        };
        // Every row that can be written is, before anything is removed: a topic
        // moved out of a section waits here for its new one, and the old one
        // removed first would take the topic along with all that hangs off it.
        writeUps();
        for (const e of gones) { gone(e); e.done = true; }
        // A row whose place a removed one held.
        writeUps();
        fault?.('applying');
        const drop = cached(db,'DELETE FROM sync_inbox WHERE tbl = ? AND row_key = ? AND seq = ?');
        for (const e of entries) if (e.done && !e.putOff) drop.run(e.tbl, e.row_key, e.seq);
    };
    quietly(db, () => {
        const mayUnname = cached(db, 'SELECT DISTINCT tbl, body IS NULL AS gone FROM sync_inbox').all().some(e => e.gone || namesFiles(e.tbl));
        if (mayUnname) notingUnnamed(db, now, write); else write();
    });
    const left = cached(db,'SELECT COUNT(*) FROM sync_inbox').pluck().get();
    return { applied, removed, waiting: left };
}

// ---- the first copy -------------------------------------------------------------------------

/**
 * How far this computer's first copy is, across restarts: `up` (this library
 * goes online), `down` (the account's comes to a computer that holds none),
 * `replace` (the account's takes the place of this one), then `up-files` or
 * `down-files` while stored files follow; null once done.
 */
export const firstCopyOf = (db) => (syncIsOn(db) ? metaOf(db, 'first_copy') : null);
export function setFirstCopy(db, step) {
    if (step == null) cached(db, "DELETE FROM sync_meta WHERE name = 'first_copy'").run();
    else setMeta(db, 'first_copy', step);
}

/**
 * After the account's library came down to a computer that held none: what
 * was here besides (courses in Recently deleted, their history) is on no
 * master yet, so each such row gets a `new` line. Without one, a course put
 * back from Recently deleted would never go up. Settings are left out: the
 * account's are the ones kept, so a mark to compare them goes too. Returns
 * the lines written.
 */
export function queueUnknownRows(db, { at = isoOf(Date.now()) } = {}) {
    ensureRoundTables(db);
    let queued = 0;
    db.transaction(() => {
        for (const t of WIRE_TABLES) {
            if (t === 'settings') continue;
            queued += cached(db, `INSERT INTO sync_changes (tbl, row_key, grp, base, changed_at)
                SELECT '${t}', x.uuid, '${NEW_LINE}', NULL, ? FROM "${t}" x WHERE x.uuid IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM sync_rows r WHERE r.tbl = '${t}' AND r.row_key = x.uuid)
                AND NOT EXISTS (SELECT 1 FROM sync_changes c WHERE c.tbl = '${t}' AND c.row_key = x.uuid)
                AND NOT EXISTS (SELECT 1 FROM sync_inbox i WHERE i.tbl = '${t}' AND i.row_key = x.uuid)`).run(at).changes;
        }
        clearMarks(db, ['settings']);
    })();
    return queued;
}

/**
 * Travelling rows the inbox does not hold: they are not in the library coming
 * down. The settings the master said it keeps to itself (`settingsKept`) stay:
 * it sends no value for them.
 */
function removeAllButInbox(db, settingsKept) {
    for (const t of [...WIRE_TABLES].reverse()) {
        const wanted = `SELECT row_key FROM sync_inbox WHERE tbl = '${t}' AND body IS NOT NULL`;
        if (t !== 'settings') { cached(db, `DELETE FROM "${t}" WHERE uuid IS NULL OR uuid NOT IN (${wanted})`).run(); continue; }
        for (const { key: k } of cached(db, `SELECT key FROM settings WHERE key NOT IN (${wanted})`).all()) {
            if (settingTravels(k) && !settingsKept.includes(k)) removeHere(db, 'settings', k);
        }
    }
}

/**
 * The round that puts the account's library in the place of this one. The
 * whole of it is fetched into the inbox first, while this library stays as it
 * is; then, in one transaction, what the account does not hold goes and what
 * it holds is written. Cut short before that, nothing here has changed, and
 * the next round goes on from the last page. Nothing of this library is sent.
 * `beforeSwap` runs just before the transaction, with no request in between:
 * the backup taken there holds every edit made while the copy came. It is kept
 * once the two have changed places, and dropped when they did not.
 * Rows both libraries hold are written over, not removed, so what hangs off
 * them and stays on this computer (chats) stays.
 */
export async function replaceRound(db, master, { now = Date.now(), fault = null, pageRows = null, beforeSwap = () => null } = {}) {
    if (!syncIsOn(db)) throw new Error('sync is off for this library');
    ensureRoundTables(db);
    const { hello, base, paused } = await meet(db, master, now, { askOnNewMaster: true });
    if (paused) return { paused };
    if (hello.restored) {
        db.transaction(() => {
            cached(db, 'DELETE FROM sync_inbox').run();
            setMeta(db, 'pulled', '0');
        })();
    }
    setMeta(db, 'master', hello.master);
    setKnown(db, hello.head);
    const tally = { sent: 0, accepted: 0, merged: 0, refused: 0, held: 0, requeued: 0, removed: 0, pulled: 0 };
    const stopped = await pullAll(db, master, base, tally, { fault, pageRows });
    if (stopped) return { paused: stopped, ...tally };
    const backup = beforeSwap();
    let out = null;
    try {
        db.transaction(() => {
            quietly(db, () => {
                cached(db, `DELETE FROM sync_changes WHERE tbl IN (${WIRE_LIST})`).run();
                clearMarks(db, WIRE_TABLES);
                removeAllButInbox(db, keptThere(hello));
                out = applyInbox(wireContext(db, { now: Math.max(now, hello.clock ?? now) }), now, fault);
                setFirstCopy(db, 'down-files');
                setMeta(db, 'last_round_at', isoOf(now));
            });
        })();
    } catch (err) {
        backup?.drop();
        throw err;
    }
    backup?.keep();
    return { ...tally, ...out, swapped: true, restored: false, clockWarning: clockIsOff(hello) };
}

// ---- the round --------------------------------------------------------------------------------

/** The settings the master said it keeps to itself; an older one says nothing. */
const keptThere = (hello) => (Array.isArray(hello.settingsKept) ? hello.settingsKept : []);
const clockIsOff = (hello) => hello.clockOff != null && Math.abs(hello.clockOff) > CLOCK_WARN_MS;

/**
 * The hello of a round: `{ hello, base }`, or `{ paused }` when the master will
 * not trade with this build, or is another one than this copy knew.
 */
async function meet(db, master, now, { askOnNewMaster }) {
    const base = { protocol: WIRE_PROTOCOL, device: deviceId(db) };
    const hello = await master.hello({ ...base, digest: DECLARATION_DIGESTS[WIRE_PROTOCOL], clock: now, known: knownPair(db) });
    if (!hello || hello.refused) return { paused: hello ?? { refused: 'no answer' } };
    const previous = metaOf(db, 'master');
    // Another master at the same address: the account's library was replaced
    // from another computer (syncMaster.js `restartMaster`). The desktop's
    // driver asks the person again which library to keep (syncLibrary.js)
    // instead of sending this one's whole library into it.
    if (askOnNewMaster && previous && previous !== hello.master) return { paused: { refused: 'master_changed', master: hello.master } };
    // Pushes and pulls name the master this hello met: one replaced during
    // the round refuses them (`master_changed`) instead of taking them in.
    if (typeof hello.master === 'string') base.master = hello.master;
    return { hello, base, previous };
}

/** Whether the master trades with this build at all, asked before anything here or there changes. */
export async function askMaster(db, master, { now = Date.now() } = {}) {
    ensureRoundTables(db);
    const { hello, paused } = await meet(db, master, now, { askOnNewMaster: false });
    return paused ? { paused } : { master: typeof hello.master === 'string' ? hello.master : null };
}

/** Every page past the last one stored, into the inbox. Returns the refusal that ended it, or null. */
async function pullAll(db, master, base, tally, { fault, pageRows }) {
    for (let after = Number(metaOf(db, 'pulled') ?? 0); ;) {
        const page = await master.pull({ ...base, after, ...(pageRows ? { limit: pageRows } : {}) });
        if (!page || page.refused) return page ?? { refused: 'no answer' };
        storePage(db, page);
        tally.pulled += page.rows.length;
        after = page.through;
        if (!page.more) return null;
        fault?.('page');
    }
}

/**
 * One round: hello, push, pull, write. Returns what happened:
 * `{ paused }` when the master will not trade with this build; else counts of
 * lines sent, accepted, merged, refused and held, rows pulled and written,
 * rows removed for good on either side, rows still waiting in the inbox,
 * whether the master was found restored, and a clock warning when this
 * computer's clock is more than 5 minutes off.
 * `fault(point)` is for the simulator ('pushed', 'page', 'applying'): it may
 * throw to cut the round short there; everything up to it stays.
 * @param {import('better-sqlite3').Database} db
 * @param {{ hello: Function, push: Function, pull: Function }} master
 */
export async function syncRound(db, master, { now = Date.now(), fault = null, pageRows = null, askOnNewMaster = false } = {}) {
    if (!syncIsOn(db)) throw new Error('sync is off for this library');
    ensureRoundTables(db);
    const { hello, base, previous, paused } = await meet(db, master, now, { askOnNewMaster });
    if (paused) return { paused };
    if (hello.restored || (previous && previous !== hello.master)) startOver(db, now);
    queueMarked(db);
    setMeta(db, 'master', hello.master);
    setKnown(db, hello.head);
    // Rows are judged by the master's clock: a row it accepted is not "too far
    // ahead" here because this computer's clock is behind.
    const ctx = wireContext(db, { now: Math.max(now, hello.clock ?? now) });
    const tally = { sent: 0, accepted: 0, merged: 0, refused: 0, held: 0, requeued: 0, removed: 0, pulled: 0 };

    const held = new Set();
    try {
        fillOutbox(ctx);
        for (const ids of batches(db)) {
            const batch = entriesOf(db, ids);
            const res = await master.push({ ...base, lines: batch.map(e => e.wire) });
            if (!res || res.refused) return { paused: res ?? { refused: 'no answer' }, ...tally };
            tally.sent += batch.length;
            fault?.('pushed');
            takeAnswers(ctx, batch, res, tally, now, keptThere(hello), held);
        }
    } finally {
        // Closed meanwhile, the connection took its table along.
        if (db.open) emptyOutbox(db);
    }

    const stopped = await pullAll(db, master, base, tally, { fault, pageRows });
    if (stopped) return { paused: stopped, ...tally };
    // A fresh context: a uuid read before the push may name another row now
    // (an import while the requests waited).
    const { applied, removed, waiting } = applyInbox(wireContext(db, { now: Math.max(now, hello.clock ?? now) }), now, fault, held);
    tally.removed += removed;
    setMeta(db, 'last_round_at', isoOf(now));
    return {
        ...tally, applied, waiting, restored: !!hello.restored,
        clockWarning: clockIsOff(hello),
    };
}

/** Rows still waiting in the inbox, and lines not yet sent: what a Sync screen counts. */
export function roundState(db) {
    ensureRoundTables(db);
    return {
        lines: cached(db,`SELECT COUNT(*) FROM sync_changes WHERE tbl IN (${WIRE_LIST})`).pluck().get(),
        inbox: cached(db,'SELECT COUNT(*) FROM sync_inbox').pluck().get(),
        kept: cached(db,'SELECT COUNT(*) FROM sync_kept').pluck().get(),
        // A replaced text that never went up (`UNSENT`) stayed here like any other.
        keptReplaced: cached(db, 'SELECT COUNT(*) FROM sync_kept WHERE reason = ? AND detail IS NOT ?').pluck().get(REPLACED, UNSENT),
        pulled: Number(metaOf(db, 'pulled') ?? 0),
        known: knownPair(db),
    };
}
