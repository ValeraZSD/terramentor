// tools/sync-change-gates.mjs — with sync on, every change to a row that
// travels leaves exactly the lines it should in the change list; with sync off
// there is no list and nothing records.
//
// Run:  node tools/sync-change-gates.mjs
//
// Generated from the schema, not from a walk through the routes: the tables,
// their columns and their foreign keys are read from a new library, and the
// lines each write must leave are worked out by comparing every travelling row
// before and after it (the oracle below), using only the column groups
// declared in server/syncTables.js. Asserted:
//
//   * every column of every travelling table is in a group or declared
//     unrecorded, and every declared column exists;
//   * sync off: no sync table, no sync trigger, before and after writes;
//   * an insert leaves one `new` line, written once the row has its uuid;
//   * for every table and every recorded column, changing that one column
//     leaves exactly one line, in that column's group; an update that changes
//     nothing leaves none;
//   * for every foreign-key edge, deleting the parent leaves a gravestone for
//     each row it took (cascades included) and a line for each row it changed
//     (SET NULL);
//   * a line keeps the base it began with and the time of the latest edit;
//   * settings: library rows record, device rows never do;
//   * a uuid handed over (softDelete.js releaseUuid) leaves a gravestone, a
//     new line and a line for every row that points at the renamed one,
//     also through a pointer with no foreign key behind it;
//   * no server code REPLACEs a travelling row (that delete fires no trigger);
//   * writes applied under the flag row leave no lines, also after a nested
//     call, and the flag is gone after, also when the work throws;
//   * turning sync on or off leaves the schema stamp a start compares with
//     matching, so the next start takes no copy;
//   * study time: turning sync on gives this library's time a device id and
//     new names, drops the one-device index, and new time carries the device;
//   * a start (the migrations) leaves no lines, puts back a missing trigger and
//     marks its table for a compare, and a migration's DROP COLUMN still runs;
//   * an older build (a plain connection, no app code) still records;
//   * turning sync off removes every sync table and trigger, and folds every
//     device's study time into this library's own rows, index restored.
//
// No model calls, no network. Scratch database and vault, set IN-PROCESS
// before anything is imported.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const B = new URL('../server/', import.meta.url).href;
const SERVER_DIR = fileURLToPath(B);

// Open a library in its own process: the migrations run when database.js is
// first imported, so that is the only honest way to exercise them.
if (process.argv[2] === '--boot-only') {
    process.env.DB_PATH = process.argv[3];
    process.env.VAULT_ROOT = process.argv[4];
    const { default: bootDb } = await import(B + 'database.js');
    bootDb.close();
    process.exit(0);
}

const scratch = mkdtempSync(join(tmpdir(), 'sync-change-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');

const { default: db } = await import(B + 'database.js');
const {
    SYNC_TABLES, TRAVELLING_TABLES, CHANGE_GROUPS, UNRECORDED_COLUMNS, LOOSE_POINTERS, LOCAL_DEVICE, changeGroupOf,
} = await import(B + 'syncTables.js');
const { schemaFingerprint } = await import(B + 'schemaGuard.js');
const stampedFingerprint = () => db.prepare("SELECT value FROM settings WHERE key = 'schema_fingerprint'").pluck().get();
const sync = await import(B + 'syncChanges.js');
const { settingScope } = await import(B + 'settingsSchema.js');
const { softDelete, releaseUuid } = await import(B + 'softDelete.js');
const { recordStudyTime, MAX_ROW_MS } = await import(B + 'studyTime.js');

const Database = db.constructor;

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (ok) pass++; else fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)}\n        want ${JSON.stringify(want)}`}`);
};
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const V5 = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const syncObjects = (conn) => conn.prepare(
    "SELECT type || ' ' || name FROM sqlite_master WHERE name LIKE 'sync!_%' ESCAPE '!' ORDER BY 1").pluck().all();
const columnsOf = (conn, t) => conn.prepare(`PRAGMA table_info("${t}")`).all();
const fksOf = (conn, t) => conn.prepare(`PRAGMA foreign_key_list("${t}")`).all();
const UUID_TRAVELLING = TRAVELLING_TABLES.filter(t => t !== 'settings');

// ============================================================================
console.log('--- the declaration: every column of a travelling table is placed ---');
check('the travelling tables are the content, history, counter, settings and estimate classes',
    Object.keys(SYNC_TABLES).filter(t => ['content', 'history', 'counter', 'settings', 'estimate'].includes(SYNC_TABLES[t].class)).sort(),
    [...TRAVELLING_TABLES].sort());
check('the three model set-up tables stay home',
    TRAVELLING_TABLES.filter(t => SYNC_TABLES[t].class === 'config'), []);
check('every column of every travelling table has a group or is declared unrecorded',
    TRAVELLING_TABLES.flatMap(t => columnsOf(db, t)
        .filter(c => !['id', 'uuid'].includes(c.name) && !(t === 'settings' && c.name === 'key'))
        .filter(c => typeof changeGroupOf(t, c.name) !== 'string' && !(UNRECORDED_COLUMNS[t] || []).includes(c.name))
        .map(c => `${t}.${c.name}`)), []);
check('every declared column exists',
    [...Object.entries(CHANGE_GROUPS).flatMap(([t, groups]) => Object.values(groups).flat().map(c => [t, c])),
        ...Object.entries(UNRECORDED_COLUMNS).flatMap(([t, cols]) => cols.map(c => [t, c]))]
        .filter(([t, c]) => !columnsOf(db, t).some(x => x.name === c)).map(([t, c]) => `${t}.${c}`), []);
check('a column sits in one group at most',
    Object.entries(CHANGE_GROUPS).flatMap(([t, groups]) => {
        const all = Object.values(groups).flat();
        return all.filter((c, i) => all.indexOf(c) !== i || (UNRECORDED_COLUMNS[t] || []).includes(c)).map(c => `${t}.${c}`);
    }), []);
// A column that holds another row's id with no foreign key behind it is
// invisible to the schema; a handed-over uuid must still reach its rows.
check('every integer `_id` column with no foreign key is a derived name\'s parent or a declared pointer',
    TRAVELLING_TABLES.flatMap(t => columnsOf(db, t)
        .filter(c => !c.pk && /_id$/.test(c.name) && /INT/i.test(c.type))
        .filter(c => !fksOf(db, t).some(f => f.from === c.name))
        .filter(c => !(SYNC_TABLES[t].derive?.parents || []).some(([col]) => col === c.name))
        .filter(c => !LOOSE_POINTERS[t]?.[c.name])
        .map(c => `${t}.${c.name}`)), []);
check('a declared pointer is neither a foreign key nor a derived name\'s parent (one edge per column)',
    Object.entries(LOOSE_POINTERS).flatMap(([t, cols]) => Object.keys(cols)
        .filter(c => fksOf(db, t).some(f => f.from === c) || (SYNC_TABLES[t].derive?.parents || []).some(([col]) => col === c))
        .map(c => `${t}.${c}`)), []);
check('every declared pointer exists and names travelling tables',
    Object.entries(LOOSE_POINTERS).flatMap(([t, cols]) => Object.entries(cols).flatMap(([c, to]) => {
        const targets = typeof to === 'string' ? [to] : Object.values(to.tables);
        const kindCol = typeof to === 'string' ? null : to.by;
        return [!columnsOf(db, t).some(x => x.name === c), kindCol && !columnsOf(db, t).some(x => x.name === kindCol),
            ...targets.map(x => !TRAVELLING_TABLES.includes(x))].some(Boolean) ? [`${t}.${c}`] : [];
    })), []);
// A REPLACE deletes the old row without firing its delete triggers (recursive
// triggers are off), so the row would go with no gravestone.
{
    const tables = new Set(TRAVELLING_TABLES);
    const hits = [];
    for (const f of readdirSync(SERVER_DIR, { recursive: true }).filter(f => /\.(js|mjs)$/.test(f))) {
        const src = readFileSync(join(SERVER_DIR, f), 'utf8');
        for (const m of src.matchAll(/\b(?:INSERT\s+OR\s+REPLACE|REPLACE)\s+INTO\s+"?(\w+)/gi)) {
            if (tables.has(m[1])) hits.push(`${f}: ${m[0]}`);
        }
    }
    check('no server code REPLACEs a row in a travelling table', hits, []);
    check('no travelling table resolves a conflict by REPLACE',
        TRAVELLING_TABLES.filter(t => /ON\s+CONFLICT\s+REPLACE/i.test(db.prepare("SELECT group_concat(sql, ' ') FROM sqlite_master WHERE tbl_name = ?").pluck().get(t) || '')), []);
}

// ============================================================================
console.log('--- sync off: no list, no trigger ---');
check('a new library has no sync table or trigger', syncObjects(db), []);
check('...and says sync is off', sync.syncIsOn(db), false);
check('...and its study time is the local device', sync.studyTimeDevice(db), LOCAL_DEVICE);

// ---- a generic row in any table, parents made first -------------------------
let serial = 0;
// Values a CHECK or a reader needs; the rest is generated from the column's type.
const FIXED = {
    chat_messages: { role: 'user' },
    nodes: { status: 'not_started' },
    instruments: { kind: 'item' },
};
function sample(c) {
    serial++;
    if (/INT/i.test(c.type)) return serial;
    if (/REAL|FLOA|DOUB|NUM/i.test(c.type)) return serial + 0.5;
    return `v${serial}`;
}
const keyOf = (conn, table, to, rowid) => (!to || to === 'id')
    ? rowid : conn.prepare(`SELECT "${to}" FROM "${table}" WHERE rowid = ?`).pluck().get(rowid);
function makeRow(table, overrides = {}, conn = db) {
    const vals = {};
    for (const fk of fksOf(conn, table)) {
        if (fk.from in overrides || fk.table === table) continue;
        vals[fk.from] = keyOf(conn, fk.table, fk.to, makeRow(fk.table, {}, conn));
    }
    for (const c of columnsOf(conn, table)) {
        if (c.name in vals || c.name in overrides || c.name === 'uuid') continue;
        if (c.pk && /INT/i.test(c.type) && columnsOf(conn, table).filter(x => x.pk).length === 1) continue;
        if (c.notnull && c.dflt_value == null) vals[c.name] = sample(c);
    }
    Object.assign(vals, FIXED[table] || {}, overrides);
    const cols = Object.keys(vals);
    const sql = cols.length
        ? `INSERT INTO "${table}" (${cols.map(c => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
        : `INSERT INTO "${table}" DEFAULT VALUES`;
    return Number(conn.prepare(sql).run(...cols.map(c => vals[c])).lastInsertRowid);
}

// ---- the oracle -------------------------------------------------------------
// Every travelling row by its name; settings by key, library rows only.
function snapshot(conn = db) {
    const rows = new Map();
    for (const t of UUID_TRAVELLING) {
        for (const r of conn.prepare(`SELECT * FROM "${t}" WHERE uuid IS NOT NULL`).all()) rows.set(`${t}|${r.uuid}`, r);
    }
    for (const r of conn.prepare('SELECT key, value FROM settings').all()) {
        if (settingScope(r.key) === 'library') rows.set(`settings|${r.key}`, r);
    }
    return rows;
}
// The lines a change from `before` to `after` must leave: a row that went is a
// gravestone, a row that came is new, a row that stayed has a line for each
// group with a changed column.
function oracle(before, after) {
    const want = new Set();
    for (const key of new Set([...before.keys(), ...after.keys()])) {
        const b = before.get(key), a = after.get(key);
        if (b && !a) { want.add(`${key}|gone`); continue; }
        if (!b && a) { want.add(`${key}|new`); continue; }
        const t = key.split('|')[0];
        for (const col of Object.keys(a)) {
            if (b[col] === a[col] || (b[col] != null && a[col] != null && String(b[col]) === String(a[col]))) continue;
            const g = changeGroupOf(t, col);
            if (g) want.add(`${key}|${g}`);
        }
    }
    return [...want].sort();
}
const lines = (conn = db) => conn.prepare("SELECT tbl || '|' || row_key || '|' || grp FROM sync_changes ORDER BY 1").pluck().all();
const clear = (conn = db) => conn.prepare('DELETE FROM sync_changes').run();
// Per row: a gravestone alone, a new line alone, or group lines.
const malformed = (conn = db) => conn.prepare(`
    SELECT tbl || '|' || row_key FROM sync_changes GROUP BY tbl, row_key
    HAVING COUNT(*) > 1 AND SUM(grp IN ('new', 'gone')) > 0`).pluck().all();
/** Run `fn`, then compare the lines it left with the oracle's. */
function expectOracle(name, fn) {
    clear();
    const before = snapshot();
    fn();
    const want = oracle(before, snapshot());
    const got = lines();
    if (JSON.stringify(got) === JSON.stringify(want) && !malformed().length) { pass++; return got; }
    check(name, { got, malformed: malformed() }, { got: want, malformed: [] });
    return got;
}

// ---- study time before sync: this library's 'local' rows --------------------
const stNode = makeRow('nodes');
const stNow = Date.parse('2026-12-01T10:20:00.000Z');
recordStudyTime({ flushId: 'flush-before-sync-1', entries: [{ nodeId: stNode, activity: 'cards', ms: 60_000, hour: '2026-12-01T10' }] }, { now: stNow });
const stBefore = db.prepare('SELECT node_id, hour, activity, active_ms, device, uuid FROM study_time WHERE node_id = ?').all(stNode);
check('before sync, study time is written as the local device', stBefore.map(r => r.device), [LOCAL_DEVICE]);
check('...under the one-device index',
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_study_time_one_device'").get(), true);

// Writes with sync off leave no list behind.
const offRow = makeRow('flashcards');
db.prepare('UPDATE flashcards SET front = ? WHERE id = ?').run('changed', offRow);
db.prepare('DELETE FROM flashcards WHERE id = ?').run(offRow);
check('writes with sync off make no sync table or trigger', syncObjects(db), []);

// ============================================================================
console.log('--- turning sync on ---');
const device = sync.enableSync(db);
check('turning sync on gives this library a device id', V4.test(device), true);
check('...the same one when asked again', [sync.deviceId(db), sync.enableSync(db)], [device, device]);
// The index it drops is part of the schema a start compares; restamped, the
// next start sees no schema change and takes no copy of the library.
check('...and the schema the next start compares with is the one it left', stampedFingerprint(), schemaFingerprint(db));
check('sync is on', sync.syncIsOn(db), true);
check('the list starts empty', lines(), []);
const triggers = sync.changeTriggers(db);
check('every travelling table has its triggers',
    TRAVELLING_TABLES.filter(t => ![...triggers.values()].some(x => x.table === t)), []);
check('...and every expected trigger is in the file',
    [...triggers.keys()].filter(n => !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(n)), []);
check('...and no model set-up table has one',
    ['ai_connections', 'ai_job_routes', 'search_providers'].filter(t => [...triggers.values()].some(x => x.table === t)), []);

const stAfter = db.prepare('SELECT node_id, hour, activity, active_ms, device, uuid FROM study_time WHERE node_id = ?').all(stNode);
check("this library's study time now carries its device", stAfter.map(r => r.device), [device]);
check('...keeps its total', stAfter.map(r => r.active_ms), stBefore.map(r => r.active_ms));
check('...and is named again, from the device', stAfter.map(r => V5.test(r.uuid) && r.uuid !== stBefore[0].uuid), [true]);
check('the one-device index is gone',
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_study_time_one_device'").get(), false);
check('new study time carries the device', sync.studyTimeDevice(db), device);
const stOther = makeRow('nodes');
recordStudyTime({ flushId: 'flush-after-sync-1', entries: [{ nodeId: stOther, activity: 'cards', ms: 30_000, hour: '2026-12-01T10' }] }, { now: stNow });
check('...when it is written', db.prepare('SELECT device FROM study_time WHERE node_id = ?').pluck().all(stOther), [device]);
// Another device's row for the same topic, hour and activity now fits beside it.
db.prepare("INSERT INTO study_time (node_id, hour, activity, active_ms, device) VALUES (?, '2026-12-01T10', 'cards', 1000, 'other-device')").run(stOther);
check("...beside another device's row for the same hour", db.prepare('SELECT COUNT(*) FROM study_time WHERE node_id = ?').pluck().get(stOther), 2);

// ============================================================================
console.log('--- every table: insert, every column, no-op ---');
const fixtures = {};
for (const t of UUID_TRAVELLING) {
    let rowid;
    const got = expectOracle(`${t}: an insert leaves its new line`, () => { rowid = makeRow(t); });
    fixtures[t] = rowid;
    const uuid = db.prepare(`SELECT uuid FROM "${t}" WHERE rowid = ?`).pluck().get(rowid);
    check(`${t}: the inserted row has a uuid and a new line`, [!!uuid, got.includes(`${t}|${uuid}|new`)], [true, true]);

    const cols = columnsOf(db, t).filter(c => !['id', 'uuid'].includes(c.name));
    clear();
    db.prepare(`UPDATE "${t}" SET ${cols.map(c => `"${c.name}" = "${c.name}"`).join(', ')} WHERE rowid = ?`).run(rowid);
    check(`${t}: an update that changes nothing leaves no line`, lines(), []);

    const unchanged = [];
    for (const c of cols) {
        const group = changeGroupOf(t, c.name);
        const fk = fksOf(db, t).find(f => f.from === c.name);
        // By uuid: changing an INTEGER PRIMARY KEY column changes the rowid.
        const current = db.prepare(`SELECT "${c.name}" FROM "${t}" WHERE uuid = ?`).pluck().get(uuid);
        const candidates = fk
            ? [keyOf(db, fk.table, fk.to, makeRow(fk.table))]
            : /INT/i.test(c.type) ? [Number(current ?? 0) + 1, 0, 1]
                : /REAL|FLOA|DOUB|NUM/i.test(c.type) ? [Number(current ?? 0) + 0.25, 0.5]
                    : [`changed-${++serial}`, '[]', '{}', '2026-12-02T10:00:00.000Z', 'in_progress', 'done', 'assistant', 'skipped', 'session', 'found', 'none'];
        if (!c.notnull) candidates.push(null);
        let changed = false;
        clear();
        const before = snapshot();
        for (const v of candidates) {
            if (v === current) continue;
            try { db.prepare(`UPDATE "${t}" SET "${c.name}" = ? WHERE uuid = ?`).run(v, uuid); } catch { continue; }
            if (db.prepare(`SELECT "${c.name}" FROM "${t}" WHERE uuid = ?`).pluck().get(uuid) !== current) { changed = true; break; }
        }
        if (!changed) { unchanged.push(c.name); continue; }
        const want = oracle(before, snapshot());
        const got = lines();
        const mine = got.filter(l => l.startsWith(`${t}|${uuid}|`));
        const ok = JSON.stringify(got) === JSON.stringify(want)
            && JSON.stringify(mine) === JSON.stringify(group ? [`${t}|${uuid}|${group}`] : []);
        if (ok) pass++;
        else check(`${t}.${c.name}: changing it leaves exactly one line, in group ${group}`, got, want);
    }
    check(`${t}: every column could be changed by the gate`, unchanged, []);
}

// ============================================================================
console.log('--- base and time ---');
{
    const id = fixtures.flashcards;
    const uuid = db.prepare('SELECT uuid FROM flashcards WHERE id = ?').pluck().get(id);
    clear();
    db.prepare("INSERT INTO sync_rows (tbl, row_key, rev) VALUES ('flashcards', ?, 7)").run(uuid);
    db.prepare('UPDATE flashcards SET front = ? WHERE id = ?').run('first edit', id);
    const first = db.prepare("SELECT base, changed_at FROM sync_changes WHERE tbl = 'flashcards' AND row_key = ?").get(uuid);
    db.prepare("UPDATE sync_rows SET rev = 9 WHERE tbl = 'flashcards' AND row_key = ?").run(uuid);
    const t0 = Date.now(); while (Date.now() - t0 < 40) { /* a later tick: the clock steps up to 17 ms on Windows */ }
    db.prepare('UPDATE flashcards SET back = ? WHERE id = ?').run('second edit', id);
    const after = db.prepare("SELECT base, changed_at FROM sync_changes WHERE tbl = 'flashcards' AND row_key = ?").all(uuid);
    check('a line carries the master number the row had when the edit began', first.base, 7);
    check('...a row edited twice is one line that keeps that base', after.map(r => r.base), [7]);
    check('...with the time of the latest edit', after[0].changed_at > first.changed_at, true);
    db.prepare('DELETE FROM sync_rows').run();
}

// ============================================================================
console.log('--- every foreign-key edge: the parent goes ---');
for (const t of UUID_TRAVELLING) {
    for (const fk of fksOf(db, t)) {
        const child = makeRow(t, fk.table === t ? { [fk.from]: keyOf(db, t, fk.to, makeRow(t)) } : {});
        const parentKey = db.prepare(`SELECT "${fk.from}" FROM "${t}" WHERE rowid = ?`).pluck().get(child);
        const childUuid = db.prepare(`SELECT uuid FROM "${t}" WHERE rowid = ?`).pluck().get(child);
        const got = expectOracle(`${t}.${fk.from} -> ${fk.table}: deleting the parent leaves the lines it should`, () => {
            db.prepare(`DELETE FROM "${fk.table}" WHERE "${fk.to || 'id'}" = ?`).run(parentKey);
        });
        const want = fk.on_delete === 'CASCADE' ? 'gone' : changeGroupOf(t, fk.from);
        check(`${t}.${fk.from} -> ${fk.table} (${fk.on_delete}): the child's line is ${want}`,
            got.includes(`${t}|${childUuid}|${want}`), true);
    }
}
// A deep cascade: a course with a topic tree takes every row under it.
{
    const p = makeRow('projects');
    const top = makeRow('nodes', { project_id: p });
    const sub = makeRow('nodes', { project_id: p, parent_id: top });
    const card = makeRow('flashcards', { node_id: sub });
    makeRow('review_log', { card_id: card });
    makeRow('schedule_events', { card_id: card });
    const got = expectOracle('deleting a course: a gravestone for every row under it', () => {
        db.prepare('DELETE FROM projects WHERE id = ?').run(p);
    });
    check('...through two levels of topics to the reviews', ['projects', 'nodes', 'flashcards', 'review_log', 'schedule_events']
        .map(t => got.filter(l => l.startsWith(`${t}|`) && l.endsWith('|gone')).length), [1, 2, 1, 1, 1]);
}

// ============================================================================
console.log('--- settings ---');
expectOracle('a library setting written', () => db.prepare("INSERT INTO settings (key, value) VALUES ('mastery_threshold', '0.8') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run());
clear();
db.prepare("INSERT INTO settings (key, value) VALUES ('mastery_threshold', '0.8') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
check('a library setting set to what it holds leaves no line', lines(), []);
check('a library setting changed leaves its line',
    expectOracle('a library setting changed', () => db.prepare("UPDATE settings SET value = '0.9' WHERE key = 'mastery_threshold'").run()),
    ['settings|mastery_threshold|row']);
check('a device setting leaves none', expectOracle('a device setting', () => {
    db.prepare("INSERT INTO settings (key, value) VALUES ('theme', 'dark') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    db.prepare("DELETE FROM settings WHERE key = 'theme'").run();
}), []);
check('a library setting removed leaves a gravestone',
    expectOracle('a library setting removed', () => db.prepare("DELETE FROM settings WHERE key = 'mastery_threshold'").run()),
    ['settings|mastery_threshold|gone']);

// ============================================================================
console.log('--- a uuid handed over ---');
{
    const p = makeRow('projects');
    const n = makeRow('nodes', { project_id: p });
    makeRow('flashcards', { node_id: n });
    makeRow('media_files', { project_id: p });
    makeRow('exam_papers', { project_id: p });
    db.prepare("INSERT INTO settings (key, value) VALUES (?, '5')").run(`deck_new_per_day_${db.prepare('SELECT uuid FROM projects WHERE id = ?').pluck().get(p)}`);
    softDelete('projects', p);
    const old = db.prepare('SELECT uuid FROM projects WHERE id = ?').pluck().get(p);
    clear();
    releaseUuid('projects', old);
    const fresh = db.prepare('SELECT uuid FROM projects WHERE id = ?').pluck().get(p);
    const got = lines();
    check('the course took a new uuid', fresh !== old, true);
    check('...the old name leaves a gravestone, the new one a new line',
        [got.includes(`projects|${old}|gone`), got.includes(`projects|${fresh}|new`)], [true, true]);
    check('...its per-course setting moves with it',
        [got.includes(`settings|deck_new_per_day_${old}|gone`), got.includes(`settings|deck_new_per_day_${fresh}|new`)], [true, true]);
    const pointing = UUID_TRAVELLING.flatMap(t => fksOf(db, t).filter(f => f.table === 'projects')
        .flatMap(f => db.prepare(`SELECT uuid FROM "${t}" WHERE "${f.from}" = ?`).pluck().all(p)
            .map(u => `${t}|${u}|${changeGroupOf(t, f.from)}`)));
    check('...and every row that points at it has a line for that pointer',
        pointing.filter(l => !got.includes(l)), []);
    check('...(the gate found rows that point at it)', pointing.length >= 3, true);
    check('...and the list is well formed', malformed(), []);
}
// Named here column by column, not read from the declaration: the schema has
// no foreign key behind these, so only a list kept by hand finds them.
{
    const uuidOf = (t, id) => db.prepare(`SELECT uuid FROM "${t}" WHERE rowid = ?`).pluck().get(id);
    const p = makeRow('projects');
    const n = makeRow('nodes', { project_id: p });
    const card = makeRow('flashcards', { node_id: n });
    const other = makeRow('flashcards', { node_id: n });
    const reclaimed = makeRow('review_log', { card_id: other, reclaimed_from: card });
    const topicEdit = makeRow('assistant_edits', { kind: 'topic', target_id: n });
    const linkEdit = makeRow('assistant_edits', { kind: 'link', target_id: n });
    const courseEdit = makeRow('assistant_edits', { kind: 'project', target_id: n });
    // A uuid is handed over only when its course is gone too.
    softDelete('projects', p);
    check('(the card and its topic went with the course)',
        [!!db.prepare('SELECT deleted_at FROM flashcards WHERE id = ?').pluck().get(card), !!db.prepare('SELECT deleted_at FROM nodes WHERE id = ?').pluck().get(n)], [true, true]);
    clear();
    releaseUuid('flashcards', uuidOf('flashcards', card));
    check('a card handed over: the review reclaimed from it has a line',
        lines().includes(`review_log|${uuidOf('review_log', reclaimed)}|${changeGroupOf('review_log', 'reclaimed_from')}`), true);
    clear();
    releaseUuid('nodes', uuidOf('nodes', n));
    const got = lines();
    check("a topic handed over: the assistant's edits to it have lines",
        [got.includes(`assistant_edits|${uuidOf('assistant_edits', topicEdit)}|row`), got.includes(`assistant_edits|${uuidOf('assistant_edits', linkEdit)}|row`)], [true, true]);
    check('...but not an edit to a course with the same number',
        got.includes(`assistant_edits|${uuidOf('assistant_edits', courseEdit)}|row`), false);
    check('...and the list is well formed', malformed(), []);
}

// ============================================================================
console.log('--- the flag row: applied changes are not edits ---');
{
    clear();
    const p = makeRow('projects');
    clear();
    sync.quietly(db, () => {
        const n = makeRow('nodes', { project_id: p });
        db.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('applied', n);
        db.prepare("INSERT INTO settings (key, value) VALUES ('decay_days', '30') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
        db.prepare('DELETE FROM projects WHERE id = ?').run(p);
    });
    check('writes applied under the flag leave no line', lines(), []);
    check('...and the flag is gone after', db.prepare('SELECT COUNT(*) FROM sync_quiet').pluck().get(), 0);
    let threw = false;
    try { sync.quietly(db, () => { makeRow('projects'); throw new Error('stop'); }); } catch { threw = true; }
    check('work that throws under the flag leaves no flag behind', [threw, db.prepare('SELECT COUNT(*) FROM sync_quiet').pluck().get()], [true, 0]);
    const q = makeRow('projects');
    check('...and the next edit records again', lines().filter(l => l.startsWith('projects|')).length, 1);
    db.prepare('DELETE FROM projects WHERE id = ?').run(q);
    clear();
    sync.quietly(db, () => {
        sync.quietly(db, () => makeRow('projects'));
        makeRow('projects');
    });
    check('work under the flag that calls work under the flag stays quiet after the inner call', lines(), []);
    check('...and the flag is gone after', db.prepare('SELECT COUNT(*) FROM sync_quiet').pluck().get(), 0);
}

// ============================================================================
console.log('--- a start: the migrations leave no line ---');
const boot = (file) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--boot-only', file, join(scratch, 'vault-boot')], { encoding: 'utf8' });
{
    const FILE = join(scratch, 'synced.db');
    db.prepare('VACUUM INTO ?').run(FILE);
    const raw = new Database(FILE);
    raw.pragma('foreign_keys = ON');
    // Work for a migration: a course written in one call, not yet marked finished.
    const p = makeRow('projects', { made_from: 'description' }, raw);
    makeRow('nodes', { project_id: p, is_note: 0 }, raw);
    raw.prepare('UPDATE projects SET creation_finished = NULL WHERE id = ?').run(p);
    // A column a migration drops, inside the triggers, so its DROP COLUMN would
    // fail if the triggers stayed while the migrations ran.
    raw.exec('ALTER TABLE projects ADD COLUMN hours_per_day REAL');
    sync.restoreChangeTriggers(raw);
    // A table rebuilt by a build that knew nothing of these triggers.
    const lost = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'resources' AND name LIKE 'sync!_%' ESCAPE '!'").pluck().all();
    for (const name of lost) raw.exec(`DROP TRIGGER "${name}"`);
    clear(raw);
    raw.close();

    const r = boot(FILE);
    check('a library with sync on opens', r.status, 0);
    if (r.status !== 0) console.log(r.stderr.slice(0, 3000));
    const after = new Database(FILE);
    after.pragma('foreign_keys = ON');
    check('the start left no line', lines(after), []);
    check('...its migrations ran: the course is marked finished',
        after.prepare('SELECT creation_finished FROM projects WHERE id = ?').pluck().get(p), 1);
    check('...and the dropped column is gone', columnsOf(after, 'projects').some(c => c.name === 'hours_per_day'), false);
    const want = sync.changeTriggers(after);
    check('every trigger is back after the start',
        [...want.keys()].filter(n => !after.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(n)), []);
    check('...as the code writes it today',
        [...want].filter(([n, x]) => after.prepare("SELECT sql FROM sqlite_master WHERE name = ?").pluck().get(n) !== x.sql).map(([n]) => n), []);
    check('the table whose triggers were missing is marked for a compare with the master',
        after.prepare("SELECT name FROM sync_meta WHERE name LIKE 'compare:%' ORDER BY name").pluck().all(), ['compare:resources']);
    check('...nothing is left lifted or flagged',
        [after.prepare("SELECT COUNT(*) FROM sync_meta WHERE name = 'lifted'").pluck().get(), after.prepare('SELECT COUNT(*) FROM sync_quiet').pluck().get()], [0, 0]);

    console.log('--- an older build: a plain connection, no app code ---');
    const n = Number(after.prepare('INSERT INTO nodes (project_id, title) VALUES (?, ?)').run(p, 'written by an older build').lastInsertRowid);
    const nUuid = after.prepare('SELECT uuid FROM nodes WHERE id = ?').pluck().get(n);
    check('an insert records once the uuid trigger named the row', lines(after).filter(l => l.startsWith('nodes|')), [`nodes|${nUuid}|new`]);
    clear(after);
    after.prepare('UPDATE nodes SET title = ? WHERE id = ?').run('edited by an older build', n);
    after.prepare('UPDATE nodes SET parent_id = NULL, position = 5 WHERE id = ?').run(n);
    check('an edit records its groups', lines(after), [`nodes|${nUuid}|place`, `nodes|${nUuid}|row`]);
    clear(after);
    after.prepare('DELETE FROM nodes WHERE id = ?').run(n);
    check('a delete leaves a gravestone', lines(after), [`nodes|${nUuid}|gone`]);
    after.close();

    // A second start of the same file: still nothing recorded, nothing marked anew.
    const again = new Database(FILE); clear(again); again.prepare("DELETE FROM sync_meta WHERE name LIKE 'compare:%'").run(); again.close();
    check('a second start succeeds', boot(FILE).status, 0);
    const second = new Database(FILE, { readonly: true });
    check('...leaves no line and marks nothing', [lines(second), second.prepare("SELECT COUNT(*) FROM sync_meta WHERE name LIKE 'compare:%'").pluck().get()], [[], 0]);
    second.close();

    // A start that died after lifting the triggers and before restoring them:
    // edits made since went unrecorded, so every table is marked for a compare.
    const died = new Database(FILE);
    sync.liftChangeTriggers(died);
    died.close();
    check('a start after one that died half-way succeeds', boot(FILE).status, 0);
    const third = new Database(FILE, { readonly: true });
    check('...marks every travelling table for a compare',
        third.prepare("SELECT substr(name, 9) FROM sync_meta WHERE name LIKE 'compare:%' ORDER BY 1").pluck().all(), [...TRAVELLING_TABLES].sort());
    check('...has its triggers back and the half-way mark gone',
        [syncObjects(third).filter(o => o.startsWith('trigger ')).length === sync.changeTriggers(third).size,
            third.prepare("SELECT COUNT(*) FROM sync_meta WHERE name = 'lifted'").pluck().get()], [true, 0]);
    third.close();
}

// ============================================================================
console.log('--- turning sync off ---');
// Time from this device and another for one topic, hour and activity, and
// time from this device alone for another activity.
const offNode = makeRow('nodes');
const addTime = db.prepare("INSERT INTO study_time (node_id, hour, activity, active_ms, device) VALUES (?, '2026-12-02T09', ?, ?, ?)");
addTime.run(offNode, 'cards', 40_000, sync.deviceId(db));
addTime.run(offNode, 'cards', 2_000, 'other-device');
addTime.run(offNode, 'reading', 7_000, sync.deviceId(db));
const timeTotal = () => db.prepare('SELECT SUM(active_ms) FROM study_time').pluck().get();
const totalBefore = timeTotal();
// Two devices' time for one hour that adds up to more than the hour.
const fullNode = makeRow('nodes');
addTime.run(fullNode, 'cards', MAX_ROW_MS - 600_000, sync.deviceId(db));
addTime.run(fullNode, 'cards', 1_200_000, 'other-device');
sync.disableSync(db);
check('...a row of folded time holds at most the hour it is in, as every row does',
    db.prepare('SELECT active_ms FROM study_time WHERE node_id = ?').pluck().all(fullNode), [MAX_ROW_MS]);
db.prepare('DELETE FROM study_time WHERE node_id = ?').run(fullNode);
check('turning sync off removes every sync table and trigger', syncObjects(db), []);
check('...and sync is off', sync.syncIsOn(db), false);
check("...its study time is this library's own again, none of it lost",
    [db.prepare("SELECT COUNT(*) FROM study_time WHERE device <> 'local'").pluck().get(), timeTotal()], [0, totalBefore]);
check('...one row per topic, hour and activity, the devices added together',
    db.prepare('SELECT activity, active_ms FROM study_time WHERE node_id = ? ORDER BY activity').all(offNode),
    [{ activity: 'cards', active_ms: 42_000 }, { activity: 'reading', active_ms: 7_000 }]);
check('...each with a name',
    db.prepare('SELECT COUNT(*) FROM study_time WHERE uuid IS NULL').pluck().get(), 0);
check('...and the one-device index is back',
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_study_time_one_device'").get(), true);
check('...and the schema the next start compares with is the one it left', stampedFingerprint(), schemaFingerprint(db));
makeRow('flashcards');
check('...writes after it make none', syncObjects(db), []);
{
    const FILE = join(scratch, 'unsynced.db');
    db.prepare('VACUUM INTO ?').run(FILE);
    check('a library with sync off opens', boot(FILE).status, 0);
    const c = new Database(FILE, { readonly: true });
    check('...and a start makes no sync table or trigger', syncObjects(c), []);
    c.close();
}

db.close();
rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
