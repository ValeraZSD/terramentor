// The phone's study engine: the server's study code over the rows of the
// downloaded courses, in memory. It starts from the copies as they came and
// is given again what was answered since, in order (src/offline/courses.ts), so
// nothing here has to last.
//
// Putting the rows in is most of a start, and grows with every course. So the
// database is handed over once, as the copies alone have made it, and the page
// keeps it for the next start.
import startSqlite from '@sqlite.org/sqlite-wasm';
import schema from 'engine:schema';
import { filesStayBehind, frontHere } from '../../../server/cardFiles.js';
import { driverOf } from './driver.js';
import { use } from './database.js';
import { NUMBERED_FROM } from './reads.js';

/** SQLite's own ways to keep a file in the browser: not used, and some ask for a worker of their own. */
const NO_FILES = { vfs: { opfs: true, 'opfs-sahpool': true, 'opfs-wl': true, kvvfs: true } };

/**
 * The package would fetch its file by address; the page has handed the bytes
 * over already. It never hears of bytes that are not its file, and would wait.
 */
const sqliteOf = (wasm) => new Promise((ok, bad) => {
    const instantiateWasm = (imports, done) => {
        WebAssembly.instantiate(wasm, imports).then(({ instance, module }) => done(instance, module)).catch(bad);
        return {};
    };
    startSqlite({ instantiateWasm }).then(ok, bad);
});

const quoted = (name) => `"${name.replace(/"/g, '""')}"`;

/** Two courses can bring the same row of these: a preference, a comparison between their topics. */
const SHARED = new Set(['settings', 'topic_comparisons']);

/** Put the copies' rows in. A column this build does not know is left out; one the copy lacks takes its default. */
function fill(db, copies) {
    const known = new Map();
    const columnsOf = (table) => known.get(table) ?? known.set(table, new Set(db.pragma(`table_info(${quoted(table)})`).map(c => c.name))).get(table);
    for (const { tables } of copies) {
        for (const [table, { columns, rows }] of Object.entries(tables)) {
            const has = columnsOf(table);
            const at = columns.map((c, i) => (has.has(c) ? i : -1)).filter(i => i >= 0);
            if (!rows.length || !at.length) continue;
            const insert = db.prepare(`INSERT OR IGNORE INTO ${quoted(table)} (${at.map(i => quoted(columns[i])).join()}) VALUES (${at.map(() => '?').join()})`);
            let lost = 0;
            for (const row of rows) lost += 1 - insert.run(at.map(i => row[i])).changes;
            // The course opens without them, which is better than not at all.
            if (lost && !SHARED.has(table)) console.error(`[study engine] ${lost} of ${rows.length} rows of ${table} could not be put in`);
        }
    }
    db.exec('DELETE FROM sqlite_sequence');
    const number = db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)');
    for (const name of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%AUTOINCREMENT%'").pluck().all()) number.run(name, NUMBERED_FROM);
}

/** What is asked of a copy besides its rows. */
const besides = ({ course: { id }, courses, library, counted }) => ({ course: { id }, courses, library, counted });

/**
 * Start: `wasm` is SQLite's file, `copies` the downloads as the server sent
 * them, or `filled` what an earlier start made of the same ones; `files`, the
 * pictures and sounds that are on this device, by name. Resolves with
 * `answer`, the function that answers a request (dispatch.js), and with
 * `filled` when it had to make it and there was memory for one more of them.
 */
export async function startEngine({ wasm, copies, filled, files = [] }) {
    globalThis.sqlite3ApiConfig = { disable: NO_FILES };
    const Database = driverOf(await sqliteOf(wasm));
    const db = new Database(filled?.bytes);
    const about = filled ? JSON.parse(filled.about) : copies.map(besides);
    let made;
    if (!filled) {
        db.pragma('foreign_keys = OFF');
        db.transaction(() => {
            for (const sql of schema.tables) db.exec(sql);
            fill(db, copies);
            for (const sql of schema.rest) db.exec(sql);
        })();
        db.pragma('foreign_keys = ON');
        // Before the study code sees it, and before any answer: those are given to every start again.
        try { made = { bytes: db.serialize(), about: JSON.stringify(about) }; } catch (err) { console.error('[study engine] what it has filled could not be handed out:', err); }
    }
    // A card that asks with a picture or a sound that is not here waits (cardFiles.js).
    const kept = new Set(files), has = (hash) => kept.has(hash);
    db.function('files_here', (media) => (frontHere(media, has) ? 1 : 0));
    filesStayBehind(has);
    use(db);
    const { dispatcher } = await import('./dispatch.js');
    const here = new Set(about.map(c => c.course.id));
    const holds = (which) => about.every(c => c[which].every(id => here.has(id)));
    return { answer: dispatcher(about, { everyCourse: holds('courses'), wholeRecord: holds('library') }), filled: made };
}
