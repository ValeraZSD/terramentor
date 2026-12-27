// Prints the statements that make a library's tables, indexes and triggers, as
// `{ tables, rest }`, by letting server/database.js make a new library in a
// folder of its own. For the phone's study engine (tools/lib/studyEngine.mjs):
// without the search indexes and the change log of sync, which it has no use
// for, and without the triggers that fill them. Made of a library with sync on:
// one with sync off holds study time to one device, and a copy can bring the
// time of several.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'terramentor-schema-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = join(dir, 'library.db');
process.env.VAULT_ROOT = join(dir, 'vault');
console.log = console.warn = console.error;
try {
    const { default: db, closeDatabase } = await import('../../server/database.js');
    const { enableSync } = await import('../../server/syncChanges.js');
    enableSync(db);
    const all = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").all();
    const virtual = all.filter(r => /^CREATE VIRTUAL TABLE/i.test(r.sql)).map(r => r.name);
    const left = new Set(all.filter(r => r.type === 'table' && (/^sync_/.test(r.name) || virtual.some(v => r.name === v || r.name.startsWith(`${v}_`)))).map(r => r.name));
    const reads = (sql) => [...left].some(name => new RegExp(`\\b${name}\\b`).test(sql));
    const kept = all.filter(r => !left.has(r.tbl_name) && !(r.type !== 'table' && reads(r.sql)));
    const order = ['view', 'index', 'trigger'];
    process.stdout.write(JSON.stringify({
        tables: kept.filter(r => r.type === 'table').map(r => r.sql),
        rest: kept.filter(r => r.type !== 'table').sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type)).map(r => r.sql),
    }));
    closeDatabase();
} finally {
    rmSync(dir, { recursive: true, force: true });
}
