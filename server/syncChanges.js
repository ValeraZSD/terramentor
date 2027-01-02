// server/syncChanges.js — the change list: which travelling rows this library
// changed since it last traded with a sync master.
//
// With sync on, plain-SQL triggers on every table in TRAVELLING_TABLES write
// one line per changed row and column group (syncTables.js CHANGE_GROUPS) into
// `sync_changes`: the table, the row's name (its uuid; a settings row's key),
// the group, the master's number the row had when the edit began (`base`, from
// `sync_rows`), and the time of the latest edit by SQLite's clock. A row edited
// ten times is one line. A new row is one `new` line, written when the row's
// uuid is set (the app's own AFTER INSERT trigger names it one step after the
// insert); a row removed for good is one `gone` line, the gravestone, and a
// cascade leaves one for every row it took. Per row there is a gravestone
// alone, a new line alone, or group lines.
//
// Plain SQL, so any build that opens the library records, an older one too.
// Sync off means no table and no trigger: a library that never connects pays
// nothing. Nothing in the app turns it on yet; the gates do.
//
// Not recorded:
//   - writes inside `quietly()`: the flag row `sync_quiet` silences every
//     trigger for one transaction (rows a sync writes are not edits);
//   - the migrations: database.js lifts the triggers before them and puts
//     them back after (`liftChangeTriggers`, `restoreChangeTriggers`), which
//     also keeps a migration's DROP COLUMN or table rebuild from tripping
//     over a trigger that names the table. A trigger that went missing
//     between two starts (a table rebuilt by a build that did not know it)
//     marks its table for a compare with the master (`compare:<table>`); on
//     the master itself, for numbering all of it again (syncMaster.js).
//
// No database import: database.js calls this while it opens the library.

import { randomUUID } from 'node:crypto';
import {
    GONE_LINE, LOCAL_DEVICE, LOOSE_POINTERS, NEW_LINE, SYNC_TABLES, TRAVELLING_TABLES, changeGroupOf, deriveMissingUuids,
} from './syncTables.js';
import { SETTING_FAMILIES, SETTING_SCOPES } from './settingsSchema.js';
import { schemaFingerprint } from './schemaGuard.js';

/** The change list. */
export const CHANGES_TABLE = 'sync_changes';

// database.js NOW_ISO, which this module cannot import.
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
// studyTime.js MAX_ROW_MS (a study-time row holds at most its hour), which this
// module cannot import; the gate checks the two agree.
const HOUR_MS = 3_600_000;
const PLAIN = /^[a-z_][a-z0-9_]*$/;
const SETTING_KEY = /^[A-Za-z0-9_]+$/;
const plain = (s, re = PLAIN) => {
    if (!re.test(s)) throw new Error(`Not a plain name for a trigger: ${s}`);
    return s;
};

const TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS sync_meta (name TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS sync_changes (
    tbl TEXT NOT NULL,
    row_key TEXT NOT NULL,
    grp TEXT NOT NULL,
    base INTEGER,
    changed_at TEXT NOT NULL,
    PRIMARY KEY (tbl, row_key, grp)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS sync_rows (
    tbl TEXT NOT NULL,
    row_key TEXT NOT NULL,
    rev INTEGER NOT NULL,
    PRIMARY KEY (tbl, row_key)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS sync_quiet (one INTEGER PRIMARY KEY CHECK (one = 1));
`;
// With the round's and the master's own tables (syncDevice.js, syncMaster.js),
// which turning sync off drops too.
const SYNC_TABLE_NAMES = ['sync_changes', 'sync_rows', 'sync_quiet', 'sync_meta', 'sync_inbox', 'sync_counts', 'sync_kept', 'sync_log', 'sync_heads', 'sync_counted', 'sync_files', 'sync_unnamed', 'sync_requests'];

/** Whether sync is on for this library: its tables exist. */
export function syncIsOn(db) {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_meta'").get();
}

const metaOf = (db, name) => db.prepare('SELECT value FROM sync_meta WHERE name = ?').pluck().get(name) ?? null;
const setMeta = (db, name, value) => db.prepare(
    'INSERT INTO sync_meta (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value').run(name, value);
const nowIso = () => new Date().toISOString();

/** This library's device id while sync is on, else null. */
export function deviceId(db) {
    return syncIsOn(db) ? metaOf(db, 'device') : null;
}

/** What `study_time.device` gets for time measured here. */
export function studyTimeDevice(db) {
    return deviceId(db) ?? LOCAL_DEVICE;
}

// ---- the triggers ------------------------------------------------------------

const QUIET = 'NOT EXISTS (SELECT 1 FROM sync_quiet)';
const baseOf = (t, key) => `(SELECT rev FROM sync_rows WHERE tbl = '${t}' AND row_key = ${key})`;
// One line, or the latest time on the line already there (its base stays).
const put = (t, key, grp, when = '1') => `INSERT INTO sync_changes (tbl, row_key, grp, base, changed_at)
      SELECT '${t}', ${key}, '${grp}', ${baseOf(t, key)}, ${NOW} WHERE ${when}
      ON CONFLICT (tbl, row_key, grp) DO UPDATE SET changed_at = excluded.changed_at;`;
const forget = (t, key, when = '1') => `DELETE FROM sync_changes WHERE tbl = '${t}' AND row_key = ${key} AND ${when};`;
// A new row or a gravestone replaces every other line of the row.
const only = (t, key, grp, when = '1') => `${forget(t, key, when)}
      ${put(t, key, grp, when)}`;
const noNewLine = (t, key) => `NOT EXISTS (SELECT 1 FROM sync_changes WHERE tbl = '${t}' AND row_key = ${key} AND grp = '${NEW_LINE}')`;

function uuidTableTriggers(t, columns) {
    const T = plain(t);
    const groups = new Map();
    for (const c of columns) {
        const g = changeGroupOf(t, c);
        if (!g) continue;
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(plain(c));
    }
    const out = [
        [`sync_${T}_new`, `CREATE TRIGGER sync_${T}_new AFTER INSERT ON ${T}
    WHEN NEW.uuid IS NOT NULL AND ${QUIET}
    BEGIN
      ${only(T, 'NEW.uuid', NEW_LINE)}
    END`],
        [`sync_${T}_named`, `CREATE TRIGGER sync_${T}_named AFTER UPDATE OF uuid ON ${T}
    WHEN OLD.uuid IS NULL AND NEW.uuid IS NOT NULL AND ${QUIET}
    BEGIN
      ${only(T, 'NEW.uuid', NEW_LINE)}
    END`],
        // A uuid handed to another row (softDelete.js releaseUuid): the old name
        // is gone, the row lives on under the new one. Its children are given
        // their lines by recordChildLines: a trigger here would name the child
        // tables, and a migration rebuilding one of them would then fail.
        [`sync_${T}_renamed`, `CREATE TRIGGER sync_${T}_renamed AFTER UPDATE OF uuid ON ${T}
    WHEN OLD.uuid IS NOT NULL AND OLD.uuid IS NOT NEW.uuid AND ${QUIET}
    BEGIN
      ${only(T, 'OLD.uuid', GONE_LINE)}
      ${only(T, 'NEW.uuid', NEW_LINE, 'NEW.uuid IS NOT NULL')}
    END`],
        [`sync_${T}_gone`, `CREATE TRIGGER sync_${T}_gone AFTER DELETE ON ${T}
    WHEN OLD.uuid IS NOT NULL AND ${QUIET}
    BEGIN
      ${only(T, 'OLD.uuid', GONE_LINE)}
    END`],
    ];
    for (const [g, cols] of groups) {
        const G = plain(g);
        // A line not sent yet keeps the time its row was made. Two copies make
        // the SAME row when each rates one lesson text, and the later tap wins,
        // so a tap changed before it is sent goes with the time of the change.
        const retimed = t === 'lesson_ratings' && g === 'row';
        out.push([`sync_${T}_${G}`, `CREATE TRIGGER sync_${T}_${G} AFTER UPDATE OF ${cols.join(', ')} ON ${T}
    WHEN NEW.uuid IS NOT NULL AND OLD.uuid IS NEW.uuid
      AND (${cols.map(c => `OLD.${c} IS NOT NEW.${c}`).join(' OR ')})
      AND ${QUIET}${retimed ? '' : ` AND ${noNewLine(T, 'NEW.uuid')}`}
    BEGIN
      ${retimed ? `UPDATE sync_changes SET changed_at = ${NOW} WHERE tbl = '${T}' AND row_key = NEW.uuid AND grp = '${NEW_LINE}';
      ${put(T, 'NEW.uuid', G, noNewLine(T, 'NEW.uuid'))}` : put(T, 'NEW.uuid', G)}
    END`]);
    }
    return out;
}

// A settings row travels when settingsSchema.js classes its key `library`.
function libraryKey(k) {
    const prefixes = SETTING_FAMILIES.map(f => f.prefix).filter(p => SETTING_SCOPES.library.includes(p));
    const exact = SETTING_SCOPES.library.filter(key => !prefixes.includes(key));
    return `(${k} IN (${exact.map(key => `'${plain(key, SETTING_KEY)}'`).join(', ')})${prefixes
        .map(p => ` OR (substr(${k}, 1, ${p.length}) = '${plain(p, SETTING_KEY)}' AND length(${k}) > ${p.length})`).join('')})`;
}

function settingsTriggers() {
    const S = 'settings';
    return [
        ['sync_settings_new', `CREATE TRIGGER sync_settings_new AFTER INSERT ON settings
    WHEN ${libraryKey('NEW.key')} AND ${QUIET}
    BEGIN
      ${only(S, 'NEW.key', NEW_LINE)}
    END`],
        ['sync_settings_row', `CREATE TRIGGER sync_settings_row AFTER UPDATE OF value ON settings
    WHEN OLD.key IS NEW.key AND OLD.value IS NOT NEW.value AND ${libraryKey('NEW.key')}
      AND ${QUIET} AND ${noNewLine(S, 'NEW.key')}
    BEGIN
      ${put(S, 'NEW.key', 'row')}
    END`],
        // A per-course row follows its course's uuid (softDelete.js releaseUuid).
        ['sync_settings_renamed', `CREATE TRIGGER sync_settings_renamed AFTER UPDATE OF key ON settings
    WHEN OLD.key IS NOT NEW.key AND ${QUIET}
    BEGIN
      ${only(S, 'OLD.key', GONE_LINE, libraryKey('OLD.key'))}
      ${only(S, 'NEW.key', NEW_LINE, libraryKey('NEW.key'))}
    END`],
        ['sync_settings_gone', `CREATE TRIGGER sync_settings_gone AFTER DELETE ON settings
    WHEN ${libraryKey('OLD.key')} AND ${QUIET}
    BEGIN
      ${only(S, 'OLD.key', GONE_LINE)}
    END`],
    ];
}

/**
 * The change triggers this library should have, from its tables as they are
 * now: name -> { table, sql }. A column added since the triggers were made is
 * in them once they are made again.
 * @returns {Map<string, { table: string, sql: string }>}
 */
export function changeTriggers(db) {
    const want = new Map();
    for (const t of TRAVELLING_TABLES) {
        const columns = db.prepare(`PRAGMA table_info("${plain(t)}")`).all().map(c => c.name);
        if (!columns.length) continue;
        let made;
        if (t === 'settings') made = settingsTriggers();
        else if (columns.includes('uuid')) made = uuidTableTriggers(t, columns);
        else continue;
        for (const [name, sql] of made) want.set(name, { table: t, sql });
    }
    return want;
}

const ourTriggers = (db) => db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'sync!_%' ESCAPE '!'").pluck().all();

/**
 * Make every change trigger again from the tables as they are, and remember
 * which ones each table has. Called by enableSync and at the end of every
 * start. Returns the number made; 0 with sync off.
 */
export function restoreChangeTriggers(db) {
    if (!syncIsOn(db)) return 0;
    const want = changeTriggers(db);
    db.transaction(() => {
        for (const name of ourTriggers(db)) db.exec(`DROP TRIGGER IF EXISTS "${name}"`);
        db.prepare("DELETE FROM sync_meta WHERE name LIKE 'triggers:%'").run();
        const byTable = new Map();
        for (const [name, { table, sql }] of want) {
            db.exec(sql);
            if (!byTable.has(table)) byTable.set(table, []);
            byTable.get(table).push(name);
        }
        for (const [table, names] of byTable) setMeta(db, `triggers:${table}`, JSON.stringify(names));
        db.prepare("DELETE FROM sync_meta WHERE name = 'lifted'").run();
    })();
    return want.size;
}

/** The tables of `tables` marked for a compare (`liftChangeTriggers`). */
export function markedTables(db, tables) {
    const marked = db.prepare("SELECT substr(name, 9) FROM sync_meta WHERE name LIKE 'compare:%'").pluck().all();
    return marked.length ? tables.filter(t => marked.includes(t)) : [];
}

/**
 * Their marks go: the tables were compared, or go whole. Only ever the tables
 * named: one that does not travel yet (syncWire.js LATER_TABLES) keeps its
 * mark until it does, or the edit no line was written for would never go up.
 */
export function clearMarks(db, tables) {
    const drop = db.prepare('DELETE FROM sync_meta WHERE name = ?');
    for (const t of tables) drop.run(`compare:${t}`);
}

/**
 * Take the change triggers off for the migrations (database.js, before the
 * first schema step). A table missing a trigger it had at the last start was
 * written by something that did not record: it is marked for a compare. If the
 * last start lifted them and never put them back, every table is.
 * Returns the tables marked; null with sync off.
 */
export function liftChangeTriggers(db) {
    if (!syncIsOn(db)) return null;
    const have = new Set(ourTriggers(db));
    const marked = new Set();
    if (metaOf(db, 'lifted')) {
        for (const t of TRAVELLING_TABLES) marked.add(t);
    } else {
        for (const { name, value } of db.prepare("SELECT name, value FROM sync_meta WHERE name LIKE 'triggers:%'").all()) {
            let names = [];
            try { names = JSON.parse(value); } catch { /* unreadable: treated as missing */ }
            if (!Array.isArray(names) || names.some(n => !have.has(n))) marked.add(name.slice('triggers:'.length));
        }
    }
    const at = nowIso();
    db.transaction(() => {
        for (const t of marked) {
            db.prepare('INSERT INTO sync_meta (name, value) VALUES (?, ?) ON CONFLICT(name) DO NOTHING').run(`compare:${t}`, at);
        }
        setMeta(db, 'lifted', at);
        for (const name of have) db.exec(`DROP TRIGGER IF EXISTS "${name}"`);
    })();
    return [...marked];
}

// ---- on, off, quiet --------------------------------------------------------------

/**
 * Turn the change list on: its tables, a device id, the triggers. Time this
 * library measured before has the device 'local', which every copy of it
 * shares: it takes this device's id and new names (derived from the device),
 * and the index that held one device per topic, hour and activity goes, so
 * another device's rows can sit beside these. Returns the device id; asked
 * again, the same one.
 */
export function enableSync(db) {
    if (syncIsOn(db)) return deviceId(db);
    const device = randomUUID();
    db.transaction(() => {
        db.exec(TABLES_SQL);
        setMeta(db, 'device', device);
        setMeta(db, 'enabled_at', nowIso());
        db.prepare('UPDATE study_time SET device = ?, uuid = NULL WHERE device = ?').run(device, LOCAL_DEVICE);
        deriveMissingUuids(db, 'study_time');
        // The index is part of the schema the next start compares with what the
        // last one left (schemaGuard.js); restamped, dropping it takes no copy.
        const before = schemaFingerprint(db);
        db.exec('DROP INDEX IF EXISTS idx_study_time_one_device');
        db.prepare("UPDATE settings SET value = ? WHERE key = 'schema_fingerprint' AND value = ?").run(schemaFingerprint(db), before);
        restoreChangeTriggers(db);
    })();
    return device;
}

/**
 * Turn it off: every sync trigger and table goes; the rows and their names
 * stay. Study time is this library's own again: each topic, hour and activity
 * becomes one 'local' row holding every device's time, so the one-device index
 * (and an older build's upsert, which names it) is back.
 */
export function disableSync(db) {
    db.transaction(() => {
        for (const name of ourTriggers(db)) db.exec(`DROP TRIGGER IF EXISTS "${name}"`);
        for (const t of SYNC_TABLE_NAMES) db.exec(`DROP TABLE IF EXISTS ${t}`);
        db.prepare(`INSERT INTO study_time (node_id, hour, activity, active_ms, device)
            SELECT node_id, hour, activity, MIN(SUM(active_ms), ${HOUR_MS}), ? FROM study_time WHERE device <> ?
            GROUP BY node_id, hour, activity
            ON CONFLICT (node_id, hour, activity, device) DO UPDATE SET active_ms = MIN(active_ms + excluded.active_ms, ${HOUR_MS})`)
            .run(LOCAL_DEVICE, LOCAL_DEVICE);
        db.prepare('DELETE FROM study_time WHERE device <> ?').run(LOCAL_DEVICE);
        const before = schemaFingerprint(db);
        db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_study_time_one_device ON study_time(node_id, hour, activity)');
        db.prepare("UPDATE settings SET value = ? WHERE key = 'schema_fingerprint' AND value = ?").run(schemaFingerprint(db), before);
    })();
}

/**
 * Run `fn` in one write transaction with recording off: for rows a sync
 * writes, which are not edits. With one writer connection nothing else writes
 * inside it, so no real edit hides behind the flag. The flag goes with the
 * transaction, also when `fn` throws; a call inside another leaves it to the
 * outer one.
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
export function quietly(db, fn) {
    return db.transaction(() => {
        const set = syncIsOn(db)
            && db.prepare('INSERT INTO sync_quiet (one) VALUES (1) ON CONFLICT DO NOTHING').run().changes === 1;
        try {
            return fn();
        } finally {
            if (set) db.prepare('DELETE FROM sync_quiet').run();
        }
    })();
}

/**
 * A line for every row that points at `table` row `id`, in the group of the
 * column that points: after the row took a new uuid, each of them points at a
 * new name. Pointers are the foreign keys, the plain id columns a derived
 * name reads (syncTables.js `derive.parents`) and the declared loose ones
 * (`LOOSE_POINTERS`). Returns the lines written.
 */
export function recordChildLines(db, table, id) {
    if (!syncIsOn(db) || db.prepare('SELECT 1 FROM sync_quiet').get()) return 0;
    // `child.column` → the SQL that keeps only rows whose pointer means `table`.
    const edges = new Map();
    for (const child of TRAVELLING_TABLES) {
        if (child === 'settings') continue;
        for (const fk of db.prepare(`PRAGMA foreign_key_list("${plain(child)}")`).all()) {
            if (fk.table === table && (!fk.to || fk.to === 'id')) edges.set(`${child}.${fk.from}`, '');
        }
        for (const [col, parent] of SYNC_TABLES[child].derive?.parents || []) {
            if (parent === table) edges.set(`${child}.${col}`, '');
        }
        for (const [col, to] of Object.entries(LOOSE_POINTERS[child] || {})) {
            if (to === table) edges.set(`${child}.${col}`, '');
            if (typeof to === 'string') continue;
            const kinds = Object.keys(to.tables).filter(k => to.tables[k] === table).map(k => `'${plain(k)}'`);
            if (kinds.length) edges.set(`${child}.${col}`, ` AND c.${plain(to.by)} IN (${kinds.join(', ')})`);
        }
    }
    let written = 0;
    for (const [edge, only] of edges) {
        const [child, col] = edge.split('.');
        const group = changeGroupOf(child, col);
        if (!group) continue;
        const C = plain(child), K = plain(col), G = plain(group);
        written += db.prepare(`INSERT INTO sync_changes (tbl, row_key, grp, base, changed_at)
            SELECT '${C}', c.uuid, '${G}', (SELECT rev FROM sync_rows r WHERE r.tbl = '${C}' AND r.row_key = c.uuid), ${NOW}
            FROM ${C} c
            WHERE c.${K} = ? AND c.uuid IS NOT NULL AND ${noNewLine(C, 'c.uuid')}${only}
            ON CONFLICT (tbl, row_key, grp) DO UPDATE SET changed_at = excluded.changed_at`).run(id).changes;
    }
    return written;
}
