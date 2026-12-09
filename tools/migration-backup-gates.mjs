#!/usr/bin/env node
// tools/migration-backup-gates.mjs — the snapshot taken before a migration
// survives a RETRY of that migration.
//
// `server/database.js` copies the library to `<db>.pre-<old version>.bak`
// before migrating, and writes the new version stamp only after every
// migration has run. So a start that fails half-way comes back with the same
// old version, and the snapshot it finds is the untouched original. It must not
// delete that file and snapshot the half-migrated library under the same name.
// Proved here by booting
// the real module twice, in two processes, against a scratch library.
import { mkdtempSync, rmSync, existsSync, readdirSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const root = fileURLToPath(new URL('..', import.meta.url));

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

const scratch = mkdtempSync(join(tmpdir(), 'migration-backup-gates-'));
const dbPath = join(scratch, 'terramentor.db');
const OLD = '0.0.1-gate';
const target = `${dbPath}.pre-${OLD}.bak`;

// A library from an older build: a settings table carrying its version, and a
// marker row the migrations never touch.
{
    const db = new Database(dbPath);
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE gate_marker (v TEXT);");
    db.prepare("INSERT INTO settings (key, value) VALUES ('app_version', ?)").run(OLD);
    db.prepare("INSERT INTO gate_marker (v) VALUES ('original')").run();
    db.close();
}

// One start of the app's database module, in its own process, env set in process.
const launcher = join(scratch, 'boot.mjs');
writeFileSync(launcher, [
    `process.env.DB_PATH = ${JSON.stringify(dbPath)};`,
    `process.env.DATA_DIR = ${JSON.stringify(scratch)};`,
    `process.env.VAULT_ROOT = ${JSON.stringify(join(scratch, 'vault'))};`,
    // GATE_FAIL_COPY: the snapshot's file copy fails, as when a scanner holds
    // the new file; fs is patched before the module binds its imports.
    `if (process.env.GATE_FAIL_COPY) {`,
    `    const { createRequire, syncBuiltinESMExports } = await import('node:module');`,
    `    const fs = createRequire(import.meta.url)('node:fs');`,
    `    const copy = fs.copyFileSync;`,
    `    fs.copyFileSync = (from, to, ...rest) => { if (String(to).endsWith('.partial')) throw Object.assign(new Error('held by another program'), { code: 'EBUSY' }); return copy(from, to, ...rest); };`,
    `    syncBuiltinESMExports();`,
    `}`,
    // GATE_FAIL_CHECKPOINT: the WAL checkpoint before the copy throws (an I/O error).
    `if (process.env.GATE_FAIL_CHECKPOINT) {`,
    `    const { createRequire } = await import('node:module');`,
    `    const Database = createRequire(${JSON.stringify(join(root, 'server', 'database.js'))})('better-sqlite3');`,
    `    const pragma = Database.prototype.pragma;`,
    `    Database.prototype.pragma = function (source, ...rest) { if (/wal_checkpoint/i.test(source)) throw Object.assign(new Error('disk I/O error'), { code: 'SQLITE_IOERR' }); return pragma.call(this, source, ...rest); };`,
    `}`,
    // GATE_DB_MODULE names another copy of the module (the pre-fix one, for the control run).
    `const { default: db } = await import(${JSON.stringify(pathToFileURL(join(root, 'server', process.env.GATE_DB_MODULE || 'database.js')).href)});`,
    'db.close();',
].join('\n'));
const boot = (env = {}) => spawnSync(process.execPath, [launcher], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } });
const markerIn = (file) => {
    const db = new Database(file, { readonly: true });
    try { return db.prepare('SELECT v FROM gate_marker').get()?.v; } finally { db.close(); }
};

const first = boot();
check('the first start of a new build succeeds', first.status === 0, (first.stderr || '').slice(0, 300));
check('it snapshots the library under the OLD version', existsSync(target));
check('the snapshot holds the untouched library', existsSync(target) && markerIn(target) === 'original');

// A start that failed half-way: data already changed, version stamp still old,
// and its attempt still open (the stamp that closes it never ran).
{
    const db = new Database(dbPath);
    db.prepare("UPDATE gate_marker SET v = 'half-migrated'").run();
    db.prepare("UPDATE settings SET value = ? WHERE key = 'app_version'").run(OLD);
    db.prepare("INSERT INTO settings (key, value) VALUES ('migration_attempt', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(OLD);
    db.close();
}
const second = boot();
check('the retry succeeds', second.status === 0, (second.stderr || '').slice(0, 300));
check('the retry KEEPS the original snapshot rather than replacing it with the half-migrated library',
    existsSync(target) && markerIn(target) === 'original', existsSync(target) ? markerIn(target) : 'snapshot gone');
check('the retry says it kept it', /Keeping the snapshot/.test(second.stdout || ''), (second.stdout || '').slice(0, 200));
check('no partial file is left behind', !readdirSync(scratch).some(f => f.endsWith('.partial')));

// The snapshot is the WAL folded into the file and the file copied (a tenth
// of the time VACUUM INTO took on a real library). Writes still in the WAL
// must be in it, and a reader that keeps the checkpoint from finishing must
// not leave them out: then it is VACUUM INTO, as before.
for (const [label, holdRead] of [['the checkpoint finishes', false], ['a reader holds the log open', true]]) {
    const ver = holdRead ? '0.0.3-gate' : '0.0.2-gate';
    const snap = `${dbPath}.pre-${ver}.bak`;
    const keep = new Database(dbPath);
    keep.pragma('journal_mode = WAL');
    keep.pragma('wal_autocheckpoint = 0');
    keep.prepare("UPDATE settings SET value = ? WHERE key = 'app_version'").run(ver);
    keep.prepare("DELETE FROM settings WHERE key = 'migration_attempt'").run();
    keep.prepare('UPDATE gate_marker SET v = ?').run(`in the log ${ver}`);
    if (holdRead) { keep.exec('BEGIN'); keep.prepare('SELECT count(*) FROM gate_marker').get(); }
    // What a start that crashed mid-copy leaves: journal files beside the
    // half-made copy, which a fresh copy must not be read together with.
    for (const side of ['-wal', '-shm', '-journal']) writeFileSync(`${snap}.partial${side}`, 'stale');
    const run = boot();
    if (holdRead) keep.exec('COMMIT');
    keep.close();
    check(`${label}: the start succeeds`, run.status === 0, (run.stderr || '').slice(0, 300));
    check(`${label}: the snapshot holds the writes that were still in the log`, existsSync(snap) && markerIn(snap) === `in the log ${ver}`, existsSync(snap) ? markerIn(snap) : 'no snapshot');
    check(`${label}: taken by ${holdRead ? 'VACUUM INTO' : 'checkpoint and copy'}`, new RegExp(`\\(${holdRead ? 'vacuum' : 'copy'}\\)`).test(run.stdout || ''), (run.stdout || '').split('\n').find((l) => l.includes('Snapshot')) || '');
    // A copied file carries the library's WAL mark (header bytes 18-19 = 2);
    // VACUUM INTO's never did. Either way the snapshot is a plain file, alone.
    const mark = existsSync(snap) ? (() => { const b = Buffer.alloc(20); const fd = openSync(snap, 'r'); try { readSync(fd, b, 0, 20, 0); } finally { closeSync(fd); } return `${b[18]},${b[19]}`; })() : 'none';
    check(`${label}: the snapshot is a plain file, nothing beside it`, mark === '1,1' && !existsSync(`${snap}-wal`) && !existsSync(`${snap}-shm`), `header ${mark}`);
    const leftover = readdirSync(scratch).filter((f) => f.includes('.partial'));
    check(`${label}: no half-made copy or journal of one is left`, leftover.length === 0, leftover.join());
}

// A file copy that fails (a scanner holding the new file) is not a refused
// start: the snapshot is taken by VACUUM INTO instead, as before the copy.
{
    const ver = '0.0.4-gate';
    const snap = `${dbPath}.pre-${ver}.bak`;
    const db = new Database(dbPath);
    db.prepare("UPDATE settings SET value = ? WHERE key = 'app_version'").run(ver);
    db.prepare("DELETE FROM settings WHERE key = 'migration_attempt'").run();
    db.prepare('UPDATE gate_marker SET v = ?').run(`before ${ver}`);
    db.close();
    const run = boot({ GATE_FAIL_COPY: '1' });
    check('a file copy that fails: the start still succeeds', run.status === 0, (run.stderr || '').slice(0, 300));
    check('…the snapshot is taken by VACUUM INTO and holds the library', /\(vacuum\)/.test(run.stdout || '') && existsSync(snap) && markerIn(snap) === `before ${ver}`,
        (run.stdout || '').split('\n').find((l) => l.includes('Snapshot')) || 'no snapshot line');
    const leftover = readdirSync(scratch).filter((f) => f.includes('.partial'));
    check('…and no half-made copy is left', leftover.length === 0, leftover.join());
}

// The same for the WAL checkpoint before the copy: an error there is not a
// refused start either.
{
    const ver = '0.0.5-gate';
    const snap = `${dbPath}.pre-${ver}.bak`;
    const db = new Database(dbPath);
    db.prepare("UPDATE settings SET value = ? WHERE key = 'app_version'").run(ver);
    db.prepare("DELETE FROM settings WHERE key = 'migration_attempt'").run();
    db.prepare('UPDATE gate_marker SET v = ?').run(`before ${ver}`);
    db.close();
    const run = boot({ GATE_FAIL_CHECKPOINT: '1' });
    check('a checkpoint that fails: the start still succeeds', run.status === 0, (run.stderr || '').slice(0, 300));
    check('…the snapshot is taken by VACUUM INTO and holds the library', /\(vacuum\)/.test(run.stdout || '') && existsSync(snap) && markerIn(snap) === `before ${ver}`,
        (run.stdout || '').split('\n').find((l) => l.includes('Snapshot')) || 'no snapshot line');
}

try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold a handle briefly */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
