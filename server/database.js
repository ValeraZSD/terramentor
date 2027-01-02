import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { copyFileSync, existsSync, readFileSync, statSync, readdirSync, rmSync, unlinkSync, renameSync } from 'fs';
import { dataPaths } from './paths.js';
import { makePrivateFile, warnIfOpenToOthers } from './privateFiles.js';
import { migrateToConversations } from './chatConversations.js';
import {
  ACTIVE_KEY, ACTIVE_KEY_ORIGIN, COMPACT_PENDING, credentialsHeldInLibrary, getSecret, moveSecretsOutOfLibrary, scrubLibraryCopy, secretsFile, setSecret,
} from './secrets.js';
import { CONTENT_TABLES, FIRST_UUID_TABLES, LOCAL_DEVICE, SYNC_TABLES, UUID_SQL, UUID_TABLES, deriveMissingUuids } from './syncTables.js';
import { liftChangeTriggers, restoreChangeTriggers, syncIsOn } from './syncChanges.js';
import { PROJECT_SETTING_PREFIXES } from './settingsSchema.js';
import { bootMark } from './bootTimes.js';
import { stampUnstampedLessons } from './topicSource.js';
import { NOW_ISO, NOT_REPORTED } from './sqlText.js';
import {
  BUILD_COPY, MIGRATE_WITHOUT_BACKUP, fromNewerVersion, migrationCodeId, newerLibraryRefusal, roomForCopy, schemaFingerprint, snapshotLabel, snapshotRefusal,
} from './schemaGuard.js';

// The first module to do work (index.js imports it right after the umask), so
// the time up to here is reading the app's modules.
bootMark('modules read');

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Database location: see server/paths.js (DB_PATH, then DATA_DIR, then the
// legacy server/terramentor.db).
const DB_FILE = dataPaths().dbPath;
const db = new Database(DB_FILE);
// True when this start CREATES the library (no `settings` table yet). Read
// before anything makes a table; defaults that differ between new and upgraded
// libraries use it.
const LIBRARY_IS_NEW = !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'").get();
refuseNewerLibrary();
// Owner-only, set before WAL mode is switched on: SQLite gives the -wal and
// -shm files the database's own mode when it creates them.
// An older 0644 library is tightened too. Its folder is only reported, because
// DB_PATH may name a folder the app does not own (the in-repo layout's folder
// is the checkout's `server/`).
makePrivateFile(DB_FILE);
if (dataPaths().source !== 'legacy') warnIfOpenToOthers(dirname(DB_FILE));

// Load the sqlite-vec extension (vec0 tables, KNN search). It depends on native
// binaries, so a failed load leaves `vecAvailable` false and the app falls back
// to FTS5 keyword search; nothing else throws.
export let vecAvailable = false;
try {
  sqliteVec.load(db);
  db.prepare('SELECT vec_version()').get();
  vecAvailable = true;
} catch (e) {
  console.warn('[VEC] sqlite-vec unavailable — semantic search disabled, FTS5 keyword search still works:', e.message);
}

db.pragma('journal_mode = WAL');
// Existing -wal and -shm files may keep an older, looser mode.
makePrivateFile(`${DB_FILE}-wal`);
makePrivateFile(`${DB_FILE}-shm`);
bootMark('library opened');

// SQLite leaves foreign keys OFF per connection, which disables every ON DELETE
// CASCADE below. Turn them on so the cascades fire.
db.pragma('foreign_keys = ON');

// Credentials live in their own file (server/secrets.js). Move them out of an
// older library on every start (a no-op once done), BEFORE the snapshot, so the
// snapshot carries none.
// A failed move leaves them in place: this run reads them from the library and
// changes none, and the next start retries.
try {
  const { moved, kept, adopted } = moveSecretsOutOfLibrary(db);
  if (moved) console.log(`[Secrets] Moved ${moved} credential${moved === 1 ? '' : 's'} out of the library file into ${secretsFile()}`);
  if (kept.length) console.log(`[Secrets] This library held older copies of ${kept.join(', ')}; the saved ones were kept and the library's removed`);
  if (adopted) console.log(`[Secrets] ${adopted} restored ChatGPT sign-in${adopted === 1 ? '' : 's'} kept the newer tokens already saved`);
} catch (e) {
  console.error(`[Secrets] Could not move the credentials out of the library file into ${secretsFile()} (${e.message}). They stay in the library and are used from there on this run; no key or password can be changed until a start moves them, and every start tries again.`);
}

// Migrations are forward-only: columns are never dropped and two tables are
// rebuilt to shed a CHECK. An older build on a migrated file is a wrong build,
// not a rollback, and is refused before it writes anything (`refuseNewerLibrary`).
// So whenever this start may change the schema (version changed, or migration
// code or schema differs from the last finished start, schemaGuard.js), copy the
// database first, once per change.
// The copy folds the WAL into the file, then copies the file (`snapshotInto`);
// VACUUM INTO is the fallback when the checkpoint cannot finish. Both are
// synchronous: this must finish before the first migration.
// A copy that cannot be made stops the start before anything changes.
// MIGRATE_WITHOUT_BACKUP=1 lets that one start migrate without it.

/**
 * Version of the code about to touch this database. Read from package.json, not
 * version.js: importing that would make the schema layer depend on the update
 * checker.
 */
function currentAppVersion() {
  try {
    return JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')).version || null;
  } catch {
    return null;
  }
}

/** Stop a start on a library whose schema a newer version made, before anything is written. */
function refuseNewerLibrary() {
  if (LIBRARY_IS_NEW) return;
  const setting = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value || null;
  const newer = setting('schema_version'), version = currentAppVersion();
  if (!fromNewerVersion({ schemaVersion: newer, version })) return;
  const refusal = newerLibraryRefusal({ file: DB_FILE, newer, version, lang: setting('ui_language') });
  console.error(`[DB] The library's schema is from version ${newer}, newer than this ${version}; it was not changed.`);
  db.close();
  throw refusal;
}

/**
 * Keep the three most recent snapshots taken before a new version (full copies,
 * so bounded). Of the copies between builds of one version, keep only the
 * newest, so they never push the pre-release copy out.
 */
const KEEP_BACKUPS = 3;
const KEEP_BUILD_COPIES = 1;

function pruneBackups() {
  try {
    const dir = dirname(DB_FILE);
    const base = DB_FILE.slice(dir.length + 1);
    const mine = readdirSync(dir)
      .filter((f) => f.startsWith(base + '.pre-') && f.endsWith('.bak'))
      .map((f) => ({ f, at: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.at - a.at);
    for (const [pool, keep] of [[mine.filter((c) => !BUILD_COPY.test(c.f)), KEEP_BACKUPS], [mine.filter((c) => BUILD_COPY.test(c.f)), KEEP_BUILD_COPIES]]) {
      for (const { f } of pool.slice(keep)) unlinkSync(join(dir, f));
      // The ones kept may predate owner-only files.
      for (const { f } of pool.slice(0, keep)) makePrivateFile(join(dir, f));
    }
  } catch { /* housekeeping, never fatal */ }
}

/**
 * Copy the whole library to `partial`: checkpoint the WAL into the file, then
 * copy the file while this connection holds the write lock.
 * Takes `VACUUM INTO` instead when the checkpoint is blocked or fails, the lock
 * is held, the WAL is not empty after it, or unused pages may still hold moved
 * credentials (COMPACT_PENDING: a file copy carries those pages). Returns
 * 'copy' or 'vacuum'.
 */
function snapshotInto(partial) {
  const compactPending = !!db.prepare('SELECT 1 FROM settings WHERE key = ?').get(COMPACT_PENDING);
  // Take the checkpoint and lock only if free now: VACUUM INTO needs neither,
  // so waiting out the busy timeout is wasted.
  const timeout = db.pragma('busy_timeout', { simple: true });
  try {
    db.pragma('busy_timeout = 0');
    let copied = false;
    const [cp] = compactPending ? [] : db.pragma('wal_checkpoint(TRUNCATE)');
    if (cp?.busy === 0) {
      try { db.exec('BEGIN IMMEDIATE'); } catch { /* another writer: VACUUM INTO needs only a read */ }
      if (db.inTransaction) {
        try {
          const wal = statSync(`${DB_FILE}-wal`, { throwIfNoEntry: false });
          if (!wal || wal.size === 0) {
            copyFileSync(DB_FILE, partial);
            copied = true;
          }
        } finally {
          db.exec('ROLLBACK');
        }
      }
    }
    if (copied) {
      // The copy keeps the library's WAL mark in its header. Set it back to a
      // plain file so it opens (and is scrubbed) with no -wal beside it.
      try {
        const copy = new Database(partial);
        try { copy.pragma('journal_mode = DELETE'); } finally { copy.close(); }
      } finally {
        dropJournals(partial);
      }
      return 'copy';
    }
  } catch {
    // A failed checkpoint or copy does not refuse the start: VACUUM INTO writes
    // the snapshot another way, and reports if it cannot either.
    if (db.inTransaction) {
      try { db.exec('ROLLBACK'); } catch { /* VACUUM INTO below refuses inside one */ }
    }
    rmSync(partial, { force: true });
    dropJournals(partial);
  } finally {
    db.pragma(`busy_timeout = ${Number.isInteger(timeout) ? timeout : 5000}`);   // better-sqlite3's default
  }
  db.prepare('VACUUM INTO ?').run(partial);
  return 'vacuum';
}

/** The -wal, -shm and -journal SQLite may leave beside a copy, a crash
 *  mid-copy among them: one left there would be read with the next copy made
 *  under that name. Each goes on its own, so one held file keeps none. */
function dropJournals(path) {
  for (const side of ['-wal', '-shm', '-journal']) {
    try { rmSync(`${path}${side}`, { force: true }); } catch { /* the others still go */ }
  }
}

/** The migration code about to run (server/schemaGuard.js), recorded with the schema once it has run. */
const MIGRATION_CODE = migrationCodeId();

function backupBeforeMigrations() {
  const version = currentAppVersion();
  // No settings table: nothing to migrate from.
  const hasSettings = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings'").get();
  if (!hasSettings) return;
  const setting = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value || null;
  // `previous` is null on a library from before this feature; it still gets a
  // snapshot.
  const previous = setting('app_version');
  const label = snapshotLabel({
    previousVersion: previous, version,
    recordedFingerprint: setting('schema_fingerprint'), fingerprint: schemaFingerprint(db),
    recordedCode: setting('schema_code'), code: MIGRATION_CODE,
  });
  if (!label) return;                           // same code, same schema: nothing will move
  const target = `${DB_FILE}.pre-${label.replace(/[^\w.-]/g, '_')}.bak`;
  // A snapshot under this name from a start that failed half-way IS the
  // original: replacing it would swap the untouched library for a half-migrated
  // one. Such a start is known by `migration_attempt`, written once the copy is
  // in place and cleared only with the stamp.
  // A copy whose attempt FINISHED is older than everything written since, so it
  // is taken again.
  if (existsSync(target) && setting('migration_attempt') === label) {
    console.log(`[DB] Keeping the snapshot taken before the first attempt at this upgrade: ${target}`);
    return;
  }
  // Written under a temporary name and renamed only once complete, so a failed
  // or interrupted copy never leaves a partial file under the real name.
  const partial = `${target}.partial`;
  let room = null;
  try {
    room = roomForCopy(DB_FILE);
    if (room && room.free < room.needed) {
      throw Object.assign(new Error(`${room.free} bytes free, the copy needs about ${room.needed}`), { code: 'ENOSPC' });
    }
    if (existsSync(partial)) unlinkSync(partial);  // VACUUM INTO refuses to overwrite
    dropJournals(partial);
    const how = snapshotInto(partial);
    // Credentials still held in the library are scrubbed from this copy.
    if (credentialsHeldInLibrary()) {
      try {
        const copy = new Database(partial);
        try { scrubLibraryCopy(copy); } finally { copy.close(); }
      } catch (e) {
        try { unlinkSync(partial); } catch { /* nothing left to remove */ }
        throw e;
      }
    }
    // A full copy of the library, kept for three upgrades: owner-only like it.
    makePrivateFile(partial);
    renameSync(partial, target);   // over a finished attempt's copy, when there is one
    db.prepare("INSERT INTO settings (key, value) VALUES ('migration_attempt', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(label);
    pruneBackups();
    console.log(previous === version
      ? `[DB] Snapshot before this build of ${version} changes the schema (${how}): ${target}`
      : `[DB] Snapshot before upgrading ${previous || 'an earlier build'} -> ${version} (${how}): ${target}`);
  } catch (e) {
    const cause = e?.code || e?.message || 'unknown';
    // A copy that died half-way is not kept either way: it is not whole, and a
    // full disk needs its space back.
    try { if (existsSync(partial)) unlinkSync(partial); } catch { /* the refusal below names the same place */ }
    dropJournals(partial);
    if (process.env[MIGRATE_WITHOUT_BACKUP] === '1') {
      console.warn(`[DB] Could not snapshot before migrating (${cause}: ${e?.message}); migrating without a copy because ${MIGRATE_WITHOUT_BACKUP}=1`);
      return;
    }
    // No migration has run. The credentials move above has, as on every start; it
    // changes no table a learner reads.
    let lang = null;
    try { lang = setting('ui_language'); } catch { /* the message falls back to English */ }
    const refusal = snapshotRefusal({ target, cause, free: room?.free, needed: room?.needed, lang });
    console.error(`[DB] Could not snapshot before migrating (${cause}: ${e?.message}); the library was not changed.`);
    db.close();
    throw refusal;
  }
}

backupBeforeMigrations();

// With sync on, the change list's triggers (server/syncChanges.js) come off
// while the schema steps below run and go back once they are done (at the end
// of this file): a migration is the same on every copy, so it is no edit to
// send, and a trigger naming a column would make its DROP COLUMN fail. The
// copy above keeps them. Not fatal: with the triggers still on, a migration
// records lines it need not, and the next start tries again.
try {
  const marked = liftChangeTriggers(db);
  if (marked?.length) console.log(`[Sync] Change triggers were missing on ${marked.join(', ')}: marked for a compare with the master`);
} catch (e) {
  console.error(`[Sync] Could not lift the change triggers before migrating (${e.code || 'error'}): ${e.message}`);
}

// Every schema step (column added, table rebuilt or renamed) writes its name here
// with the version that ran it. A library from before the ledger lacks its earlier
// steps; its schema is compared by fingerprint (schemaGuard.js).
db.exec(`
  CREATE TABLE IF NOT EXISTS schema_ledger (
    name TEXT PRIMARY KEY,
    app_version TEXT,
    ran_at TEXT NOT NULL
  )
`);
const insertStep = db.prepare('INSERT INTO schema_ledger (name, app_version, ran_at) VALUES (?, ?, ?) ON CONFLICT(name) DO NOTHING');
const stepVersion = currentAppVersion();
const recordStep = (name) => insertStep.run(name, stepVersion, new Date().toISOString());

// `addons` -> `search_providers`. Must run BEFORE the schema block: `CREATE TABLE
// IF NOT EXISTS search_providers` would make an empty table first and the rename
// would be skipped, stranding the learner's providers.
try {
  const has = (name) => !!db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  // Each step commits with its ledger row.
  if (has('addons') && !has('search_providers')) {
    db.transaction(() => {
      db.exec('ALTER TABLE addons RENAME TO search_providers');
      recordStep('rename addons to search_providers');
    })();
    console.log('[DB] Renamed addons -> search_providers');
  }
  // `installed_at` -> `created_at`. Guarded on the column, not on the table
  // rename above, so a library that already took that rename is still corrected.
  if (has('search_providers')) {
    const cols = db.prepare('PRAGMA table_info(search_providers)').all().map(c => c.name);
    if (cols.includes('installed_at') && !cols.includes('created_at')) {
      db.transaction(() => {
        db.exec('ALTER TABLE search_providers RENAME COLUMN installed_at TO created_at');
        recordStep('rename search_providers.installed_at to created_at');
      })();
    }
  }
} catch (e) {
  // Going on would let the schema below make an EMPTY search_providers, and the
  // learner's providers would stay in `addons` for good: stop the start instead.
  console.error(`[Migration] Could not rename addons to search_providers (${e.code || 'error'}): ${e.message}`);
  throw e;
}

try {
  db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        summary TEXT DEFAULT '',
        color TEXT DEFAULT '#3B82F6',
        icon TEXT DEFAULT 'folder',
        position INTEGER DEFAULT 0,
        ai_generating INTEGER DEFAULT 0,
        start_date TEXT DEFAULT NULL,
        deadline TEXT DEFAULT NULL,
        study_days TEXT DEFAULT '[1,2,3,4,5]',
        baseline_schedule TEXT DEFAULT NULL,
        content_language TEXT DEFAULT '',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      -- Search providers (server/searchProviders.js). Manifests only — no code
      -- is ever stored or executed from here. Named addons until 0.69; the
      -- rename migration runs above, before this CREATE could shadow it.
      CREATE TABLE IF NOT EXISTS search_providers (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        manifest TEXT NOT NULL,
        enabled INTEGER DEFAULT 0,
        builtin INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS nodes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        parent_id INTEGER,
        title TEXT NOT NULL,
        description TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        status TEXT DEFAULT 'not_started' CHECK(status IN ('not_started', 'in_progress', 'completed')),
        is_note INTEGER DEFAULT 0,
        position INTEGER DEFAULT 0,
        scheduled_start TEXT DEFAULT NULL,
        scheduled_end TEXT DEFAULT NULL,
        estimated_weight REAL DEFAULT NULL,
        completed_at TEXT DEFAULT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (parent_id) REFERENCES nodes(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS resources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        node_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        url TEXT DEFAULT '',
        type TEXT DEFAULT 'link',
        completed INTEGER DEFAULT 0,
        position INTEGER DEFAULT 0,
        FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT
      );

      CREATE TABLE IF NOT EXISTS chat_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        node_id INTEGER,
        project_id INTEGER,
        role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system')),
        content TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        node_id INTEGER,
        project_id INTEGER,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        file_type TEXT DEFAULT 'text',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS document_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id INTEGER NOT NULL,
        chunk_index INTEGER NOT NULL,
        content TEXT NOT NULL,
        FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS quizzes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        node_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        questions TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS quiz_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        quiz_id INTEGER NOT NULL,
        score INTEGER NOT NULL,
        total INTEGER NOT NULL,
        answers TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
      );

      -- Which saved questions have been ASKED, and where. One log behind the
      -- feed, the mastery check and the practice quiz, so a bank is worked
      -- through rather than re-drawn from its head (server/questionLog.js).
      -- Evidence is not here: that is mastery_evidence's; this only remembers.
      CREATE TABLE IF NOT EXISTS question_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        quiz_id INTEGER NOT NULL,
        question_index INTEGER NOT NULL,
        node_id INTEGER,
        surface TEXT NOT NULL,
        correct INTEGER,
        asked_at TEXT NOT NULL,
        FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_question_log_quiz ON question_log(quiz_id, question_index);

      CREATE TABLE IF NOT EXISTS flashcards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        node_id INTEGER NOT NULL,
        front TEXT NOT NULL,
        back TEXT NOT NULL,
        difficulty INTEGER DEFAULT 0,
        last_reviewed DATETIME,
        next_review DATETIME,
        review_count INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
      );

      -- The registry for card media (Anki imports today; anything that attaches
      -- a picture or a clip to a card later). One row per FILE, keyed by the
      -- SHA-256 of its bytes — the same content-addressing the vault uses, so a
      -- deck that repeats the same audio clip on forty cards stores it once.
      --
      -- The row is what makes a blob "referenced": sweepOrphanMedia() deletes
      -- every file on disk with no row here, which is how a cancelled import
      -- and a deleted project both clean up without a reference count to keep
      -- in sync. project_id cascades for exactly that reason.
      --
      -- The description column is what the AI and a screen reader read instead of the
      -- picture. It starts as the deck author's own alt text when there was one
      -- and can be filled in later by a vision model; NULL means "nobody has
      -- described this yet", which is honest and is what the UI reports.
      CREATE TABLE IF NOT EXISTS media_files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER,
        hash TEXT NOT NULL,
        filename TEXT NOT NULL,
        mime TEXT NOT NULL,
        kind TEXT NOT NULL,
        size INTEGER,
        description TEXT,
        described_by TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (project_id, hash),
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_nodes_project ON nodes(project_id);
      CREATE INDEX IF NOT EXISTS idx_nodes_parent ON nodes(parent_id);
      CREATE INDEX IF NOT EXISTS idx_resources_node ON resources(node_id);
      CREATE INDEX IF NOT EXISTS idx_chat_node ON chat_messages(node_id);
      CREATE INDEX IF NOT EXISTS idx_chat_project ON chat_messages(project_id);
      CREATE INDEX IF NOT EXISTS idx_documents_node ON documents(node_id);
      CREATE INDEX IF NOT EXISTS idx_documents_project ON documents(project_id);
      CREATE INDEX IF NOT EXISTS idx_chunks_document ON document_chunks(document_id);
      CREATE INDEX IF NOT EXISTS idx_quizzes_node ON quizzes(node_id);
      CREATE INDEX IF NOT EXISTS idx_flashcards_node ON flashcards(node_id);
    `);
} catch (dbInitError) {
  console.error('[DATABASE] Table creation failed:', dbInitError.message);
  console.error('[DATABASE] The database file may be corrupted. Try deleting the .db file and restarting.');
  // Don't throw — let the server start anyway (routes will return 500 until DB is fixed)
}

let ftsAvailable = false;
try {
  db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
            content,
            content='document_chunks',
            content_rowid='id'
        );
    `);
  ftsAvailable = true;
} catch (e) {
  console.log('FTS table already exists or not supported');
}

// An external-content FTS5 table stores no data of its own and must be
// populated explicitly. These triggers keep the index in sync with
// document_chunks on insert, update and delete.
if (ftsAvailable) {
  try {
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS document_chunks_ai AFTER INSERT ON document_chunks BEGIN
        INSERT INTO documents_fts(rowid, content) VALUES (new.id, new.content);
      END;
      CREATE TRIGGER IF NOT EXISTS document_chunks_ad AFTER DELETE ON document_chunks BEGIN
        INSERT INTO documents_fts(documents_fts, rowid, content) VALUES('delete', old.id, old.content);
      END;
      CREATE TRIGGER IF NOT EXISTS document_chunks_au AFTER UPDATE ON document_chunks BEGIN
        INSERT INTO documents_fts(documents_fts, rowid, content) VALUES('delete', old.id, old.content);
        INSERT INTO documents_fts(rowid, content) VALUES (new.id, new.content);
      END;
    `);

    // Repair: chunks exist but the index is empty, so rebuild it.
    const chunkCount = db.prepare('SELECT COUNT(*) AS c FROM document_chunks').get().c;
    const indexedCount = db.prepare('SELECT COUNT(*) AS c FROM documents_fts').get().c;
    if (chunkCount > 0 && indexedCount === 0) {
      db.exec(`INSERT INTO documents_fts(documents_fts) VALUES('rebuild')`);
      console.log(`[FTS] Rebuilt search index for ${chunkCount} existing document chunks`);
    }
  } catch (e) {
    console.error('[FTS] Failed to set up sync triggers:', e.message);
  }
}

const addColumnIfMissing = (table, column, definition) => {
  try {
    // With its ledger row, in one transaction: a column added without its row
    // would answer "duplicate column" on the retry and never be recorded.
    db.transaction(() => {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      recordStep(`add column ${table}.${column}`);
    })();
  } catch (e) {
    // 'duplicate column name' is the expected answer after the first boot.
    // Anything else means the column is NOT there, so the start stops here: the
    // snapshot holds the library as it was, the version stamp is not written,
    // and the next start retries.
    if (/duplicate column name/i.test(String(e?.message))) return;
    console.error(`[Migration] Could not add ${table}.${column} (${e.code || 'error'}): ${e.message}`);
    throw new Error(`Could not add the column ${table}.${column} to the library: ${e.message}`, { cause: e });
  }
};

// A rebuild recreates the table from a hand-written column list. A bare positional
// INSERT ... SELECT would lose columns that `addColumnIfMissing` added earlier
// (nodes.chat_draft), and the canonical CREATE TABLE still writes the CHECK, so the
// rebuild also fires on a fresh install.
// So columns the old table has beyond the list are re-added with their type and
// default, and rows are copied by NAME over the shared columns.
const copyRowsIntoRebuilt = (fromTable, toTable) => {
  const info = (t) => db.pragma(`table_info(${t})`);
  const have = new Set(info(toTable).map((c) => c.name));
  for (const c of info(fromTable)) {
    if (have.has(c.name)) continue;
    // `dflt_value` is already SQL text (NULL, 0, a quoted string). NOT NULL is
    // only carried when a default exists, as an ALTER cannot add one without.
    const notNull = c.notnull && c.dflt_value !== null ? ' NOT NULL' : '';
    const dflt = c.dflt_value !== null ? ` DEFAULT ${c.dflt_value}` : '';
    const add = (tail) => db.exec(`ALTER TABLE ${toTable} ADD COLUMN "${c.name}" ${c.type}${tail}`);
    try {
      add(`${notNull}${dflt}`);
    } catch (e) {
      // SQLite refuses a non-constant default on ALTER while the table has rows;
      // this table is still empty, so nothing reaches here today. Fall back to a
      // bare column (the DEFAULT clause is lost, values are still copied) rather
      // than abort the rebuild. Any other error fails it.
      if (!/non-constant default/i.test(String(e?.message))) throw e;
      add('');
    }
    have.add(c.name);
  }
  const shared = info(fromTable).map((c) => c.name).filter((n) => have.has(n));
  const list = shared.map((n) => `"${n}"`).join(', ');
  db.exec(`INSERT INTO ${toTable} (${list}) SELECT ${list} FROM ${fromTable}`);
  return shared;
};

// A rebuild drops the table and renames its copy into place, with foreign keys
// off (SQLite's recipe). The default rename re-checks every view over the table
// and fails once the old one is dropped, so `legacy_alter_table` leaves the
// views as written.
const rebuildInPlace = (work) => {
  db.pragma('foreign_keys = OFF');
  db.pragma('legacy_alter_table = ON');
  try {
    db.transaction(work)();
  } finally {
    db.pragma('legacy_alter_table = OFF');
    db.pragma('foreign_keys = ON');
  }
};

addColumnIfMissing('nodes', 'is_note', 'INTEGER DEFAULT 0');
addColumnIfMissing('projects', 'summary', "TEXT DEFAULT ''");
addColumnIfMissing('projects', 'ai_generating', 'INTEGER DEFAULT 0');

addColumnIfMissing('projects', 'start_date', 'TEXT DEFAULT NULL');
addColumnIfMissing('projects', 'deadline', 'TEXT DEFAULT NULL');
addColumnIfMissing('projects', 'study_days', "TEXT DEFAULT '[1,2,3,4,5]'");
addColumnIfMissing('projects', 'baseline_schedule', 'TEXT DEFAULT NULL');
// 1 = the deadline is an exam date the learner marked fixed: no screen offers
// to move it, and a write that does not name the mark cannot move or clear it
// (`lockedDeadlineError`, server/scheduling.js).
addColumnIfMissing('projects', 'deadline_fixed', 'INTEGER NOT NULL DEFAULT 0');
// 1 = the learner paused the course: the library's capacity (server/capacity.js)
// serves it no new work; its due reviews and its own Study stream stay.
addColumnIfMissing('projects', 'paused', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('projects', 'status', "TEXT DEFAULT 'active'"); // active | completed | archived
// Declared study language (server/language.js). '' = follow the material.
addColumnIfMissing('projects', 'content_language', "TEXT DEFAULT ''");
// The language the course TEACHES when it differs from the one it is explained
// in (content 'ru', learning 'nl'). Derived at creation
// (server/learningLanguage.js), never filled by the learner. '' = teaches no
// language.
addColumnIfMissing('projects', 'learning_language', "TEXT DEFAULT ''");
// What a "Watch on YouTube" link puts in front of a topic's title in this
// course ("Rust", "pencil drawing", "нидерландский"), see server/searchWords.js.
// NULL = not written yet; '' = written, nothing to add. `search_words_by` is
// the model that wrote it (or last failed to), or 'user' for the learner's own,
// which no sweep overwrites; `search_words_tries` counts that model's failures.
addColumnIfMissing('projects', 'search_words', 'TEXT DEFAULT NULL');
addColumnIfMissing('projects', 'search_words_by', 'TEXT DEFAULT NULL');
addColumnIfMissing('projects', 'search_words_tries', 'INTEGER DEFAULT 0');

// The course's own edition, author-assigned and free-form ('1.2.0', 'spring
// term'). Not a schema or parser version: it lets a newer copy of a course be
// told from the one already held, via `uuid`.
addColumnIfMissing('projects', 'version', "TEXT DEFAULT ''");


// What SHAPE of project this is: `curriculum` (default) or `deck` (a card
// collection, usually an Anki import).
// A presentation-and-defaults switch, not a second data model: a deck is still
// projects -> nodes -> flashcards with the same feed, BKT and FSRS. Nothing branches
// on `kind` except what a screen shows and which defaults an import picks.
addColumnIfMissing('projects', 'kind', "TEXT DEFAULT 'curriculum'"); // curriculum | deck

addColumnIfMissing('projects', 'insights', 'TEXT DEFAULT NULL');
addColumnIfMissing('projects', 'insights_generated_at', 'DATETIME DEFAULT NULL');

addColumnIfMissing('nodes', 'scheduled_start', 'TEXT DEFAULT NULL');
addColumnIfMissing('nodes', 'scheduled_end', 'TEXT DEFAULT NULL');
addColumnIfMissing('nodes', 'estimated_weight', 'REAL DEFAULT NULL');
addColumnIfMissing('nodes', 'completed_at', 'TEXT DEFAULT NULL');
// Unused. Kept because dropping a column is a table rebuild.
addColumnIfMissing('nodes', 'chat_draft', "TEXT DEFAULT ''");

addColumnIfMissing('flashcards', 'ease_factor', 'REAL DEFAULT 2.5');
addColumnIfMissing('flashcards', 'last_interval', 'INTEGER DEFAULT 1');

// FSRS state is in `stability`, `fsrs_difficulty`, `state` and `lapses` (below),
// apart from the SM-2 columns (src/utils/srs.ts). `difficulty` is the app's 0-5
// 'higher = harder' value; `fsrs_difficulty` is FSRS's own 1-10 estimate. NULL
// stability = never scheduled by FSRS; a card with SM-2 history is seeded from
// its last interval.
//
// Supporting lines shown under the ANSWER, not part of it: a word's reading, an
// example sentence, its translation (from Anki's card templates). Its own column
// rather than glued onto `back`, because the answer is what the learner is asked
// for.
addColumnIfMissing('flashcards', 'extra', 'TEXT DEFAULT NULL');

// Pictures and audio on a card, JSON `{front:[…], back:[…]}` of `{hash, kind,
// name, alt}`. A column on the card, not a join table, so rendering a card never
// costs a second query. Per-FILE facts (mime, size, description, owner) live in
// `media_files`.
addColumnIfMissing('flashcards', 'media', 'TEXT DEFAULT NULL');

addColumnIfMissing('flashcards', 'stability', 'REAL DEFAULT NULL');
addColumnIfMissing('flashcards', 'fsrs_difficulty', 'REAL DEFAULT NULL');
addColumnIfMissing('flashcards', 'state', 'INTEGER DEFAULT 0');
addColumnIfMissing('flashcards', 'lapses', 'INTEGER DEFAULT 0');

// Per-review history, appended by the flashcard update endpoint when a request
// carries a rating, removed on undo, and filled from Anki's `revlog` at import
// (server/reviewLog.js). The FSRS optimiser fits on it.
// `external_id` is Anki's revlog id, unique per source, so a deck imported
// twice cannot double its history.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS review_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      card_id INTEGER NOT NULL,
      reviewed_at TEXT NOT NULL,
      rating INTEGER NOT NULL,
      state_before INTEGER,
      elapsed_days REAL,
      scheduled_days REAL,
      stability_before REAL,
      difficulty_before REAL,
      stability_after REAL,
      difficulty_after REAL,
      source TEXT NOT NULL DEFAULT 'app',
      external_id TEXT,
      FOREIGN KEY (card_id) REFERENCES flashcards(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_review_log_card ON review_log(card_id, reviewed_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_review_log_external
      ON review_log(source, external_id) WHERE external_id IS NOT NULL;
  `);
} catch (e) {
  console.warn('[Migration] review_log:', e.message);
}

// A thinking-capable model's reasoning, saved so the 'Reasoning' panel survives
// a reload.
addColumnIfMissing('chat_messages', 'reasoning', 'TEXT DEFAULT NULL');

// Vault: metadata of the original file; `content` and chunks hold the extracted
// text. `file_hash` is the SHA-256 of the original in the blob store
// (server/vaultStorage.js), NULL for text-only docs.
addColumnIfMissing('documents', 'original_filename', 'TEXT DEFAULT NULL');
addColumnIfMissing('documents', 'file_hash', 'TEXT DEFAULT NULL');
addColumnIfMissing('documents', 'file_size', 'INTEGER DEFAULT NULL');
addColumnIfMissing('documents', 'status', "TEXT DEFAULT 'ready'"); // ready | failed
addColumnIfMissing('documents', 'error', 'TEXT DEFAULT NULL');
addColumnIfMissing('documents', 'page_count', 'INTEGER DEFAULT NULL');

// Math recovery for PDFs whose text layer drops equations (fonts with no
// ToUnicode CMap). Detected per page at upload; a background pass re-reads those
// pages from the rendered image: a vision model first, tesseract OCR as the
// offline fallback, else the text layer stays (server/pdfRecovery.js).
// NULL = not applicable; 'pending'|'running' in flight;
// 'recovered'|'failed'|'skipped' terminal.
addColumnIfMissing('documents', 'recovery_status', 'TEXT DEFAULT NULL');
// JSON describing the recovery outcome (method, pages recovered). Kept apart from
// `error`, which is reserved for a failed upload.
addColumnIfMissing('documents', 'recovery_meta', 'TEXT DEFAULT NULL');

// Semantic-index state of a document's chunks, separate from extraction
// `status`. NULL/'pending' = queued or in flight, 'indexed', 'unavailable' (no
// embedding model; FTS only), 'error'. Read by the Vault badge and the reindex
// sweep.
addColumnIfMissing('documents', 'embedding_status', 'TEXT DEFAULT NULL');

db.exec(`CREATE INDEX IF NOT EXISTS idx_documents_hash ON documents(file_hash)`);
// The media route and the orphan sweep look up by hash and must not scan the
// table.
db.exec(`CREATE INDEX IF NOT EXISTS idx_media_files_hash ON media_files(hash)`);

db.exec(`CREATE INDEX IF NOT EXISTS idx_flashcards_next_review ON flashcards(next_review)`);

db.exec(`CREATE INDEX IF NOT EXISTS idx_flashcards_node_review ON flashcards(node_id, next_review)`);

db.exec(`CREATE INDEX IF NOT EXISTS idx_quiz_attempts_quiz_score ON quiz_attempts(quiz_id)`);

db.exec(`CREATE INDEX IF NOT EXISTS idx_nodes_project_status ON nodes(project_id, status, is_note)`);

// Drop the nodes.status CHECK so a learner can mark a topic 'skipped': a
// first-class state distinct from a verified 'completed'. SQLite cannot ALTER a
// CHECK, so the table is rebuilt; status is validated in the API layer.
// Idempotent: fires only while the stored table SQL still carries the CHECK.
try {
  const nodesSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='nodes'").get();
  if (nodesSql && /CHECK\s*\(\s*status/i.test(nodesSql.sql)) {
    rebuildInPlace(() => {
      db.exec(`
        CREATE TABLE nodes_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL,
          parent_id INTEGER,
          title TEXT NOT NULL,
          description TEXT DEFAULT '',
          notes TEXT DEFAULT '',
          status TEXT DEFAULT 'not_started',
          is_note INTEGER DEFAULT 0,
          position INTEGER DEFAULT 0,
          scheduled_start TEXT DEFAULT NULL,
          scheduled_end TEXT DEFAULT NULL,
          estimated_weight REAL DEFAULT NULL,
          completed_at TEXT DEFAULT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
          FOREIGN KEY (parent_id) REFERENCES nodes(id) ON DELETE CASCADE
        );
      `);
      copyRowsIntoRebuilt('nodes', 'nodes_new');
      db.exec(`
        DROP TABLE nodes;
        ALTER TABLE nodes_new RENAME TO nodes;
        CREATE INDEX IF NOT EXISTS idx_nodes_project ON nodes(project_id);
        CREATE INDEX IF NOT EXISTS idx_nodes_parent ON nodes(parent_id);
        CREATE INDEX IF NOT EXISTS idx_nodes_project_status ON nodes(project_id, status, is_note);
      `);
      recordStep('rebuild nodes without the status CHECK');   // in the rebuild's transaction
    });
    console.log('[Migration] Relaxed nodes.status CHECK constraint (enables "skipped" state)');
  }
} catch (e) {
  // The rebuild is one transaction, so the table is as it was. Going on would
  // leave the CHECK in place, refusing every "skipped" topic for good, and
  // nothing would say why: the start stops here and the next one tries again.
  console.error(`[Migration] Could not rebuild nodes without the status CHECK (${e.code || 'error'}): ${e.message}`);
  throw e;
}

// Default configuration for the mastery / gating engine. These make the
// "Prove" loop tunable instead of hardcoded, honoring the sovereignty principle:
//   mastery_gate_mode: 'off'      → never gate completion (pure tracker)
//                      'advisory' → offer to prove, but let the learner override
//                      'enforced' → block a 'completed' mark until mastery is proven (default
//                                   for a new library; Skip stays allowed)
//   mastery_threshold: BKT posterior needed to auto-pass the gate (0..1)
//   mastery_check_pass:   raw fraction of questions needed to pass a mastery check (0..1)
//   decay_days:        days without review before a mastered topic resurfaces
try {
  const gateDefaults = {
    mastery_gate_mode: 'enforced',
    mastery_threshold: '0.85',
    mastery_check_pass: '0.8',
    decay_days: '14',
  };
  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(gateDefaults)) insertSetting.run(k, v);
} catch (e) {
  console.error('[Settings] Failed to seed gating defaults (non-fatal):', e.message);
}

// The prerequisite table is dropped. Its edges were written by the generator, had no
// interface, and could block completion with no screen naming the predecessor.
// Curriculum ORDER is carried by `nodes.position`; what a learner knows is settled
// by evidence.
// Dropping the table clears those rows on every install.
try {
  db.exec(`DROP TABLE IF EXISTS node_prerequisites;`);
} catch (e) {
  console.log('[Migration] Could not drop node_prerequisites:', e.message);
}

try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS node_mastery (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id INTEGER NOT NULL UNIQUE,
      mastery_score REAL DEFAULT 0.0,
      total_attempts INTEGER DEFAULT 0,
      correct_attempts INTEGER DEFAULT 0,
      last_updated DATETIME DEFAULT CURRENT_TIMESTAMP,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_mastery_node ON node_mastery(node_id);
    CREATE INDEX IF NOT EXISTS idx_mastery_score ON node_mastery(mastery_score);

    CREATE TABLE IF NOT EXISTS mastery_evidence (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id INTEGER NOT NULL,
      evidence_type TEXT NOT NULL,
      score REAL NOT NULL,
      total INTEGER NOT NULL,
      metadata TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_evidence_node ON mastery_evidence(node_id);
    CREATE INDEX IF NOT EXISTS idx_evidence_type ON mastery_evidence(evidence_type);
  `);
} catch (e) {
  console.log('mastery tables already exist or error:', e.message);
}

// Node embedding bookkeeping. The vectors live in `vec_nodes` (vec0, created
// lazily by server/embeddings.js), which cannot hold bookkeeping or take a
// foreign key.
// `text_hash` covers the embedded string and its model, so an edited Overview or
// a switched model shows as drift on the next reconcile
// (server/nodeEmbeddings.js).
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS node_embeddings (
      node_id INTEGER PRIMARY KEY,
      text_hash TEXT NOT NULL,
      model TEXT,
      status TEXT DEFAULT 'indexed',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_node_embeddings_status ON node_embeddings(status);
  `);
} catch (e) {
  console.log('node_embeddings table already exists or error:', e.message);
}

// Mastery transfer: what a semantically identical topic in ANOTHER project
// contributed to this one's starting estimate. Kept SEPARATE from mastery_score
// as the audit trail, so the completion gate refuses to honour a borrowed
// estimate and the UI can name its source. NULL = never transferred. See
// server/masteryTransfer.js.
addColumnIfMissing('node_mastery', 'transferred_prior', 'REAL DEFAULT NULL');
addColumnIfMissing('node_mastery', 'transfer_sources', 'TEXT DEFAULT NULL');
addColumnIfMissing('node_mastery', 'transfer_at', 'DATETIME DEFAULT NULL');

// Placement: what a short probe taken BEFORE studying contributed to the
// starting estimate. The twin of the transfer columns, in its OWN columns
// because the two answer different questions (proved in another course vs
// answered a question just now). The gate honours both identically (the
// `borrowed` clause in mastery.js). NULL = never probed. See
// server/placement.js.
addColumnIfMissing('node_mastery', 'placement_prior', 'REAL DEFAULT NULL');
addColumnIfMissing('node_mastery', 'placement_sources', 'TEXT DEFAULT NULL');
addColumnIfMissing('node_mastery', 'placement_at', 'DATETIME DEFAULT NULL');

// One placement probe per project. The questions are stored because generating
// them costs a model call each plus a verification pass, and a reload mid-probe
// must find the probe where it was left.
// `state` moves generating -> ready -> done (or 'failed'); `answers`
// accumulates {targetIndex, correct}, so a half-finished probe still seeds what
// it measured.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS placement_probes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'generating',
      targets TEXT NOT NULL DEFAULT '[]',
      questions TEXT NOT NULL DEFAULT '[]',
      answers TEXT NOT NULL DEFAULT '[]',
      error TEXT DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      completed_at DATETIME DEFAULT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_placement_project ON placement_probes(project_id);
  `);
} catch (e) {
  console.log('placement_probes table already exists or error:', e.message);
}

// Drop the mastery_evidence.evidence_type CHECK: the engine writes 'drill' and
// 'paper' evidence, which the original list ('quiz','flashcard','boss_fight')
// refuses. Same rebuild as nodes.status; validated in the API layer
// (VALID_EVIDENCE_TYPES). Idempotent.
try {
  const evidenceSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='mastery_evidence'").get();
  if (evidenceSql && /CHECK\s*\(\s*evidence_type/i.test(evidenceSql.sql)) {
    rebuildInPlace(() => {
      db.exec(`
        CREATE TABLE mastery_evidence_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          node_id INTEGER NOT NULL,
          evidence_type TEXT NOT NULL,
          score REAL NOT NULL,
          total INTEGER NOT NULL,
          metadata TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
        );
      `);
      copyRowsIntoRebuilt('mastery_evidence', 'mastery_evidence_new');
      db.exec(`
        DROP TABLE mastery_evidence;
        ALTER TABLE mastery_evidence_new RENAME TO mastery_evidence;
        CREATE INDEX IF NOT EXISTS idx_evidence_node ON mastery_evidence(node_id);
        CREATE INDEX IF NOT EXISTS idx_evidence_type ON mastery_evidence(evidence_type);
      `);
      recordStep('rebuild mastery_evidence without the evidence_type CHECK');   // in the rebuild's transaction
    });
    console.log('[Migration] Relaxed mastery_evidence.evidence_type CHECK (enables "drill" and "paper" evidence)');
  }
} catch (e) {
  // As for nodes above: one transaction, so nothing half-done; stop rather than
  // keep a CHECK that refuses every drill and paper result.
  console.error(`[Migration] Could not rebuild mastery_evidence without the evidence_type CHECK (${e.code || 'error'}): ${e.message}`);
  throw e;
}

// Compiled interactive-widget cache (```widget): a background task compiles the
// tutor's spec into one HTML document, cached by spec hash so reopening a chat
// renders it with no LLM call. Not tied to a node: identical specs share one
// build.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS widget_builds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      spec_hash TEXT NOT NULL UNIQUE,
      spec TEXT NOT NULL,
      html TEXT NOT NULL,
      model TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
} catch (e) {
  console.log('widget_builds table already exists or error:', e.message);
}

// Authored specs for the two HARD visual kinds (```animation and ```p5), split
// like widgets: the chat model writes a short plain-words SCENE BRIEF, and a
// second call carrying that kind's full rendering rules (too long for every chat
// prompt) compiles it.
// Keyed by kind + brief hash, like widget_builds: the same brief is one drawing,
// and a reopened message costs no model call.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS visual_builds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      brief_hash TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL,
      brief TEXT NOT NULL,
      spec TEXT NOT NULL,
      model TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
} catch (e) {
  console.log('visual_builds table already exists or error:', e.message);
}

// A build the MODEL failed, keyed by the same hash as its cache
// (widget_builds.spec_hash, visual_builds.brief_hash). A build the app starts by
// itself must not restart on every re-render, reload or second device, so the
// unattended path reads this and offers a button.
// An endpoint that was down records nothing (server/visualBuilds.js). The model is
// recorded so switching models clears the way, as region_name_failures does. A person
// pressing Build always builds.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS visual_build_failures (
      hash TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      model TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      reason TEXT,
      last_attempt_at TEXT
    );
  `);
} catch (e) {
  console.log('visual_build_failures table already exists or error:', e.message);
}

// Atlas region names (server/regionNaming.js). The map names a region by its medoid,
// which is one member's title; a better name earned from the model is stored here.
// Keyed by a hash of the region's MEMBER SET alone, never by region index: regions
// renumber as the library grows. No FK: a region is derived, not stored.
// The model is recorded but deliberately not part of the key: a name is validated
// prose about a set of titles, and keying on the model would hide every good name
// when the chat model changes. `model = 'user'` is a name the learner typed; no sweep
// overwrites it.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS region_names (
      signature TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      model TEXT,
      member_count INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
} catch (e) {
  console.log('region_names table already exists or error:', e.message);
}

// Why a region is still unnamed. A failed naming writes no name, so a briefly
// unreachable model retries next time. A model that cannot do this job at all
// would be re-queued on every atlas build forever, so this table records the
// failure and the model; switching models allows a fresh attempt.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS region_name_failures (
      signature TEXT PRIMARY KEY,
      model TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      reason TEXT,
      last_attempt_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
} catch (e) {
  console.log('region_name_failures table already exists or error:', e.message);
}

// Where everything lies on the map (server/mapPlaces.js), so that adding a course moves
// nothing. `map_regions`: a region's direction on the globe and `signature`, the hash of
// the topics it STARTED with, under which `region_names` keeps its name while it grows.
// `map_places`: a topic's region and its place inside it, in radii of that region.
// `map_state` (one row): which vectors the places came from, how alike topics have to be
// to share a region, and how many topics that was measured on. Derived from this device's own vectors, so never synced.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS map_regions (
      id INTEGER PRIMARY KEY,
      signature TEXT NOT NULL UNIQUE,
      ux REAL NOT NULL,
      uy REAL NOT NULL,
      uz REAL NOT NULL,
      label_node_id INTEGER,
      label_size INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS map_places (
      node_id INTEGER PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
      region_id INTEGER NOT NULL REFERENCES map_regions(id) ON DELETE CASCADE,
      x REAL NOT NULL,
      y REAL NOT NULL,
      loose INTEGER NOT NULL DEFAULT 0,
      text_hash TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_map_places_region ON map_places(region_id);
    CREATE TABLE IF NOT EXISTS map_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      space TEXT,
      dim INTEGER NOT NULL,
      threshold REAL NOT NULL,
      measured INTEGER NOT NULL,
      seed_capped INTEGER NOT NULL DEFAULT 0
    );
  `);
} catch (e) {
  console.log('map place tables already exist or error:', e.message);
}

// Learning-feed teaching cache. AI-generated lesson/question cards are
// pre-generated here (server/feedGen.js) so the home feed scrolls instantly;
// composition (server/feed.js) reads ready rows in seq order. One node's rows
// are bounded: 1 'plan' row (kind='plan', status='internal', the teaching
// outline — kept so a restart resumes the SAME outline) + up to 4 lessons and
// their questions. Degraded (AI-off) cards are composed live and never stored.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS feed_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id INTEGER NOT NULL,
      kind TEXT NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0,
      content TEXT NOT NULL,
      meta TEXT,
      status TEXT NOT NULL DEFAULT 'ready',
      result TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      consumed_at DATETIME,
      FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_feed_items_node ON feed_items(node_id, status, seq);
  `);
  // `consumed_at` rows stamped in SQLite's `datetime('now')` shape are rewritten
  // once to ISO, before anything reads them: two readers sort on the raw column,
  // and a mix sorts every 'T' row after every ' ' row. The writer is NOW_ISO.
  // Idempotent (a row with a 'T' is not matched). A value strftime cannot parse
  // is LEFT ALONE, not rewritten to NULL.
  {
    const fixed = db.prepare(
      `UPDATE feed_items SET consumed_at = strftime('%Y-%m-%dT%H:%M:%fZ', consumed_at)
       WHERE consumed_at IS NOT NULL AND consumed_at NOT LIKE '%T%'
         AND strftime('%Y-%m-%dT%H:%M:%fZ', consumed_at) IS NOT NULL`
    ).run().changes;
    if (fixed > 0) console.log(`[Migration] Rewrote ${fixed} feed_items.consumed_at stamp(s) to ISO`);
  }

  // Growth control, idempotent: consumed cards older than 30 days, except
  // lessons. The cutoff is computed in JS and BOUND: the column is ISO, and
  // SQLite's own rendering does not compare against it.
  // A read LESSON part stays while its topic is open: the stream offers it
  // again, and a part missing from the sequence is written again by
  // `nextMissing` (feedGen.js) and served as new.
  db.prepare(`DELETE FROM feed_items WHERE status = 'consumed' AND consumed_at < ? AND kind <> 'lesson'`)
    .run(new Date(Date.now() - 30 * 86400_000).toISOString());
  // The first-run checklist's 'Read a lesson' is a fact about the learner, and
  // lesson rows were its only record: the sweep below would erase it. Keep it
  // here (`applyConsume` keeps it for later reads).
  // Its own try: a failure here must not skip the sweep and the slot index.
  try {
    db.prepare(`
      INSERT OR IGNORE INTO settings (key, value)
      SELECT 'first_lesson_read_at', MIN(consumed_at) FROM feed_items
      WHERE kind = 'lesson' AND consumed_at IS NOT NULL AND ${NOT_REPORTED()}
      HAVING COUNT(*) > 0
    `).run();
  } catch (err) {
    console.error('[DB] keeping the first lesson read failed:', err.message);
  }
  // A closed topic asks nothing more, so its unanswered questions and its
  // paper exercise go. Its LESSON stays, and its outline, whether or not a
  // part was written from it yet: Study on a finished topic shows its parts,
  // read or not, the next topic's writer reads the read ones, and a part
  // missing from its slot is written again from that outline. A course update
  // keeps the same rows (WRITTEN_FROM_OLD_TEXT in server/savedLessons.js). While
  // a question missed in the last two weeks may still be written again in
  // other words (REASK_DAYS in server/reask.js), the topic's answered ones all
  // stay: its checkpoint counts them, right and wrong.
  db.prepare(`
    DELETE FROM feed_items
    WHERE node_id IN (SELECT id FROM nodes WHERE status IN ('completed', 'skipped'))
      AND kind NOT IN ('lesson', 'plan', 'reask')
      AND NOT (kind = 'question' AND status = 'consumed' AND node_id IN (
        SELECT node_id FROM feed_items
        WHERE kind = 'question' AND status = 'consumed' AND consumed_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-14 days')
          AND json_valid(result) AND json_extract(result, '$.correct') IS NOT 1))
  `).run();
  // A missed question written again in other words (server/reask.js) is asked
  // in the next sitting even if its topic closed; one never asked is dropped
  // long after its miss stopped counting.
  db.prepare(`DELETE FROM feed_items WHERE kind = 'reask' AND status <> 'consumed' AND julianday(created_at) < julianday('now', '-30 days')`).run();

  // One slot per (node, kind, seq), enforced by the database rather than by
  // check-then-insert: the server is not the only writer
  // (tools/feed-regen.mjs), and a check-then-insert across two processes
  // duplicates rows, which the UI never shows.
  // Deduplicate before indexing, keeping the newest row of each slot.
  db.exec(`
    DELETE FROM feed_items WHERE id NOT IN (
      SELECT MAX(id) FROM feed_items GROUP BY node_id, kind, seq
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_feed_items_slot ON feed_items(node_id, kind, seq);
  `);
} catch (e) {
  console.log('feed_items table already exists or error:', e.message);
}

// A topic's lesson as the learner was taught it: one record per part, read by
// everything that shows a saved lesson (server/savedLessons.js). `feed_items`
// is the stream's cache and a sync leaves it behind; this is the learner's
// record (content, in server/syncTables.js).
// Writers still write `feed_items`; the triggers below keep this table in step:
//   - a part written makes its record; a part written into an occupied slot
//     makes the old record the part's one earlier version, kept and never shown
//     (any older one goes);
//   - a part read, reported, repaired or re-checked updates its record;
//   - a part deleted before it was read takes its record with it; a part read
//     keeps its record whatever happens to its cache row.
// A deleted topic keeps its records until it is removed for good (the foreign
// key). `read_at` mirrors the stream, a closed reported part included;
// `reported` keeps the part out of every saved lesson. `source_hash` is the
// topic the part was written from (server/topicSource.js); a part from before
// the stamp gets the topic as it was then (below), so it can only say "changed"
// about an edit made after it was written.
// At every start, lesson rows with no record get one (idempotent).
try {
  const LESSON_NOW = NOW_ISO;
  // A meta field of the row `r`, or NULL when the meta is not JSON (a trigger
  // that failed on it would fail the write to the stream with it).
  const field = (r, key) => `json_extract(CASE WHEN json_valid(${r}.meta) THEN ${r}.meta END, '$.${key}')`;
  const slot = (r) => `node_id = ${r}.node_id AND part_index = (${r}.seq + 1) / 2`;
  // A lesson part's row sits at an odd seq (feedGen.js: part i at i*2-1, its
  // question at i*2). A lesson row anywhere else is no part: it would share a
  // part with the row before it and overwrite its record, so the record never
  // follows it.
  const onLayout = (r) => `${r}.kind = 'lesson' AND ${r}.seq % 2 = 1`;
  const recordOf = (r) => ({
    part_count: field(r, 'partCount'),
    part_title: field(r, 'partTitle'),
    content: `${r}.content`,
    // What the stream keeps only while it writes: the text being replaced and
    // the request to replace it.
    meta: `CASE WHEN json_valid(${r}.meta) THEN json_remove(${r}.meta, '$.previous', '$.newVersionAsked') END`,
    // The model, as every other table names it (`aiProvenance`); a part from
    // before that kept the name it had.
    generated_by: `CASE WHEN ${field(r, 'model')} IS NOT NULL THEN json_object('provider', ${field(r, 'provider')}, 'model', ${field(r, 'model')})
      WHEN json_type(CASE WHEN json_valid(${r}.meta) THEN ${r}.meta END, '$.generated_by') = 'text' THEN ${field(r, 'generated_by')} END`,
    source_hash: field(r, 'sourceHash'),
    read_at: `CASE WHEN ${r}.status = 'consumed' THEN ${r}.consumed_at END`,
    reported: `CASE WHEN ${NOT_REPORTED(`${r}.result`)} THEN 0 ELSE 1 END`,
  });
  const columns = (r) => Object.keys(recordOf(r)).join(', ');
  const values = (r) => Object.values(recordOf(r)).join(',\n      ');
  db.exec(`
    CREATE TABLE IF NOT EXISTS lessons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT,
      node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
      part_index INTEGER NOT NULL,
      part_count INTEGER,
      part_title TEXT,
      content TEXT NOT NULL,
      meta TEXT,
      generated_by TEXT,
      source_hash TEXT,
      read_at TEXT,
      reported INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      superseded_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_lessons_part ON lessons(node_id, part_index) WHERE superseded_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_lessons_node ON lessons(node_id);

    -- Made again at every start, so a library opened by an earlier build of
    -- this table gets the rules below.
    DROP TRIGGER IF EXISTS feed_items_lesson_ai;
    DROP TRIGGER IF EXISTS feed_items_lesson_au;
    DROP TRIGGER IF EXISTS feed_items_lesson_ad;

    CREATE TRIGGER feed_items_lesson_ai AFTER INSERT ON feed_items WHEN ${onLayout('NEW')}
    BEGIN
      UPDATE lessons SET superseded_at = ${LESSON_NOW} WHERE ${slot('NEW')} AND superseded_at IS NULL;
      DELETE FROM lessons WHERE ${slot('NEW')} AND superseded_at IS NOT NULL
        AND id <> (SELECT MAX(id) FROM lessons WHERE ${slot('NEW')} AND superseded_at IS NOT NULL);
      INSERT INTO lessons (node_id, part_index, ${columns('NEW')}, created_at)
      VALUES (NEW.node_id, (NEW.seq + 1) / 2, ${values('NEW')},
        COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', NEW.created_at), ${LESSON_NOW}));
    END;

    CREATE TRIGGER feed_items_lesson_au AFTER UPDATE OF content, meta, status, consumed_at, result ON feed_items
      WHEN ${onLayout('NEW')}
    BEGIN
      UPDATE lessons SET
        part_count = COALESCE(${recordOf('NEW').part_count}, part_count),
        part_title = COALESCE(${recordOf('NEW').part_title}, part_title),
        content = NEW.content,
        meta = ${recordOf('NEW').meta},
        generated_by = COALESCE(${recordOf('NEW').generated_by}, generated_by),
        source_hash = COALESCE(${recordOf('NEW').source_hash}, source_hash),
        read_at = ${recordOf('NEW').read_at},
        reported = ${recordOf('NEW').reported}
      WHERE ${slot('NEW')} AND superseded_at IS NULL;
    END;

    CREATE TRIGGER feed_items_lesson_ad AFTER DELETE ON feed_items WHEN ${onLayout('OLD')}
    BEGIN
      DELETE FROM lessons WHERE ${slot('OLD')} AND superseded_at IS NULL AND read_at IS NULL;
      -- A slot left with no part shows its earlier version again: until a new
      -- part exists, the old one is the one shown.
      UPDATE lessons SET superseded_at = NULL
      WHERE id = (SELECT MAX(id) FROM lessons WHERE ${slot('OLD')} AND superseded_at IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM lessons WHERE ${slot('OLD')} AND superseded_at IS NULL);
    END;
  `);
  // The parts with no record yet: one row per part, the one the layout puts
  // there (two rows in one part would fail the whole move on the part index).
  const toMove = `FROM feed_items f
    WHERE ${onLayout('f')} AND f.node_id IN (SELECT id FROM nodes)
      AND NOT EXISTS (SELECT 1 FROM lessons l WHERE l.node_id = f.node_id AND l.part_index = (f.seq + 1) / 2 AND l.superseded_at IS NULL)`;
  // A part written again before this table kept its one earlier version in
  // its row's meta (`previous`); it becomes the part's earlier record, never
  // shown, written first so the part's own record is the newer one.
  const before = (key) => field('f', `previous.${key}`);
  const movePrevious = db.prepare(`
    INSERT INTO lessons (node_id, part_index, part_count, part_title, content, generated_by, read_at, reported, created_at, superseded_at)
    SELECT f.node_id, (f.seq + 1) / 2, ${field('f', 'partCount')}, ${before('partTitle')}, ${before('content')},
      CASE WHEN ${before('generatedBy.model')} IS NOT NULL
        THEN json_object('provider', ${before('generatedBy.provider')}, 'model', ${before('generatedBy.model')}) END,
      ${before('readAt')},
      CASE WHEN COALESCE(${before('result.reported')}, 0) = 0 THEN 0 ELSE 1 END,
      COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', ${before('writtenAt')}), ${LESSON_NOW}),
      COALESCE(${before('replacedAt')}, ${LESSON_NOW})
    ${toMove}
      AND json_type(CASE WHEN json_valid(f.meta) THEN f.meta END, '$.previous.content') = 'text'
    ORDER BY f.node_id, f.seq
  `);
  const moveParts = db.prepare(`
    INSERT INTO lessons (node_id, part_index, ${columns('f')}, created_at)
    SELECT f.node_id, (f.seq + 1) / 2, ${values('f')},
      COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', f.created_at), ${LESSON_NOW})
    ${toMove}
    ORDER BY f.node_id, f.seq
  `);
  const moved = db.transaction(() => {
    movePrevious.run();
    return moveParts.run().changes;
  })();
  if (moved > 0) console.log(`[Migration] Kept ${moved} lesson part(s) as the learner's record`);
} catch (e) {
  console.error('[Migration] lessons table (non-fatal):', e.message);
}

// A lesson text's rating (server/lessonRatings.js). `rating` NULL: taken back.
// `lesson_id` is SET NULL, not CASCADE: a part keeps one earlier version, and
// the rating of a text written over twice stays, with the model that wrote it.
db.exec(`
  CREATE TABLE IF NOT EXISTS lesson_ratings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lesson_id INTEGER UNIQUE REFERENCES lessons(id) ON DELETE SET NULL,
    node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    part_index INTEGER NOT NULL,
    rating TEXT CHECK (rating IN ('good', 'not_good')),
    generated_by TEXT,
    rated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_lesson_ratings_node ON lesson_ratings(node_id);
`);

// Paper practice (work-it-on-paper exercises graded from a photo): one row per
// submitted attempt. `image_hash` is in the vault's blob store (vaultStorage.js);
// the PROCESSED image is kept, never the raw phone photo.
// `transcription` is stage A's reading, `grade` stage B's verdict; both are kept
// so a disputed grade can be checked against what the model saw.
// Declared after feed_items for its FK. `ON DELETE SET NULL`, not CASCADE: the
// sweep above prunes closed nodes' feed rows, and graded history must outlive it.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS paper_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      node_id INTEGER NOT NULL,
      feed_item_id INTEGER,
      mode TEXT NOT NULL DEFAULT 'document',
      image_hash TEXT,
      transcription TEXT,
      grade TEXT,
      score REAL,
      total INTEGER,
      graded_by TEXT NOT NULL DEFAULT 'vision',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE,
      FOREIGN KEY (feed_item_id) REFERENCES feed_items(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_paper_node ON paper_attempts(node_id, created_at);
  `);
} catch (e) {
  console.log('paper_attempts table already exists or error:', e.message);
}

// MOCK EXAMS (server/mockExams.js): a real past paper, written by hand with the
// app's clock and marked by the learner part by part against the worked
// solution. A paper is its points table and its own grade formula; a sitting
// is one go at it (the whole paper or one question), its clock kept here so
// leaving the page never loses it; a mark is points per part.
//
// `uuid` is declared on the table itself: the last migration block gives every
// synced table its insert trigger and unique index (syncTables.js). The paper
// and solution are the course's own documents; deleting one leaves the paper.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS exam_papers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT,
      project_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      minutes INTEGER NOT NULL CHECK (minutes > 0),
      grade_min REAL,
      grade_max REAL,
      pass_grade REAL,
      paper_document_id INTEGER,
      solution_document_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (paper_document_id) REFERENCES documents(id) ON DELETE SET NULL,
      FOREIGN KEY (solution_document_id) REFERENCES documents(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_exam_papers_project ON exam_papers(project_id);
    CREATE INDEX IF NOT EXISTS idx_exam_papers_paper_doc ON exam_papers(paper_document_id);
    CREATE INDEX IF NOT EXISTS idx_exam_papers_solution_doc ON exam_papers(solution_document_id);

    CREATE TABLE IF NOT EXISTS exam_paper_parts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT,
      paper_id INTEGER NOT NULL,
      position INTEGER NOT NULL,
      question TEXT NOT NULL,
      part TEXT NOT NULL DEFAULT '',
      points INTEGER NOT NULL CHECK (points > 0),
      node_id INTEGER,
      FOREIGN KEY (paper_id) REFERENCES exam_papers(id) ON DELETE CASCADE,
      FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE SET NULL,
      UNIQUE (paper_id, question, part)
    );
    CREATE INDEX IF NOT EXISTS idx_exam_paper_parts_node ON exam_paper_parts(node_id);

    CREATE TABLE IF NOT EXISTS mock_sittings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT,
      paper_id INTEGER NOT NULL,
      question TEXT,
      time_allowed INTEGER NOT NULL,
      elapsed INTEGER NOT NULL DEFAULT 0,
      running_since TEXT,
      status TEXT NOT NULL DEFAULT 'writing' CHECK (status IN ('writing', 'marking', 'done')),
      started_at TEXT NOT NULL,
      finished_at TEXT,
      FOREIGN KEY (paper_id) REFERENCES exam_papers(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_mock_sittings_paper ON mock_sittings(paper_id, started_at);

    CREATE TABLE IF NOT EXISTS mock_part_scores (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT,
      sitting_id INTEGER NOT NULL,
      part_id INTEGER NOT NULL,
      points REAL NOT NULL CHECK (points >= 0),
      FOREIGN KEY (sitting_id) REFERENCES mock_sittings(id) ON DELETE CASCADE,
      FOREIGN KEY (part_id) REFERENCES exam_paper_parts(id) ON DELETE CASCADE,
      UNIQUE (sitting_id, part_id)
    );
  `);
} catch (e) {
  console.error('mock exam tables:', e.message);
}

// What the app DID, kept locally so a person can look instead of reproduce.
// The rule that shapes the columns: NO LEARNER CONTENT (no topic titles,
// prompts, model output, note text or file names). A row is a fact about the
// SOFTWARE: an area, a verb, a duration, an id, a short technical detail. That
// keeps the exported file safe to hand to a developer or a coding agent unread;
// `src/utils/report.ts` follows the same rule.
// No foreign keys: a cascade would erase rows like 'project 12 deleted'. Ids
// here are historical.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS activity_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'info',
      area TEXT NOT NULL,
      event TEXT NOT NULL,
      detail TEXT,
      ms INTEGER,
      project_id INTEGER,
      node_id INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_activity_log_at ON activity_log(at DESC);
    CREATE INDEX IF NOT EXISTS idx_activity_log_level ON activity_log(level, at DESC);
  `);
} catch (e) {
  console.log('activity_log table already exists or error:', e.message);
}

// One row per ended screen-teacher session (server/live/history.js), listed in
// Settings under Labs: when, how long, what it cost on the learner's key and
// what the app counted. Numbers only, as in activity_log: nothing said or shown.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS live_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      ended_at TEXT NOT NULL,
      live_ms INTEGER NOT NULL DEFAULT 0,
      help_level TEXT,
      model TEXT NOT NULL,
      priced_at TEXT NOT NULL,
      usd REAL NOT NULL DEFAULT 0,
      replies INTEGER NOT NULL DEFAULT 0,
      spoke INTEGER NOT NULL DEFAULT 0,
      marks INTEGER NOT NULL DEFAULT 0,
      looks INTEGER NOT NULL DEFAULT 0,
      notes INTEGER NOT NULL DEFAULT 0,
      reconnects INTEGER NOT NULL DEFAULT 0,
      recorded INTEGER NOT NULL DEFAULT 0,
      tokens TEXT,
      why TEXT,
      mode TEXT NOT NULL DEFAULT 'page'
    );
    CREATE INDEX IF NOT EXISTS idx_live_sessions_started ON live_sessions(started_at DESC);
  `);
} catch (e) {
  console.error('live_sessions table:', e.message);
}
// `window`: a session on a window the desktop helper watched, whose past is for this computer only.
addColumnIfMissing('live_sessions', 'mode', "TEXT NOT NULL DEFAULT 'page'");

// Global stable identity (UUID) beside the integer PK. Integer PKs stay the
// internal join key, device-local; `uuid` is the portable identity for anything
// crossing a device or import boundary, where autoincrement ids would collide.
// SQLite has no UUID function, so RFC-4122 v4 ids are minted from randomblob(). A
// per-table AFTER INSERT trigger fills any NULL uuid, covering every insert path;
// an importer may still supply its own. Existing rows are backfilled once.
try {
  // Evaluated per-row (randomblob is non-deterministic), so each row is unique.
  const UUID_EXPR = UUID_SQL;

  let backfilled = 0;
  // `flashcards` is included: a later edition of a course can update a card in
  // place only if the file can say which card it means.
  for (const table of FIRST_UUID_TABLES) {
    addColumnIfMissing(table, 'uuid', 'TEXT');
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS ${table}_uuid_ai AFTER INSERT ON ${table}
      WHEN NEW.uuid IS NULL BEGIN
        UPDATE ${table} SET uuid = ${UUID_EXPR} WHERE id = NEW.id;
      END;
    `);
    backfilled += db.prepare(`UPDATE ${table} SET uuid = ${UUID_EXPR} WHERE uuid IS NULL`).run().changes;
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_${table}_uuid ON ${table}(uuid)`);
  }
  if (backfilled > 0) console.log(`[Migration] Gave ${backfilled} existing row(s) a portable uuid`);

  // A QUESTION's identity lives inside its bank's JSON (`quizzes.questions`), out
  // of reach of a column trigger, so these triggers rewrite the array, giving
  // every question the topic OWNS a `uuid` on insert and on every rewrite. A
  // trigger rather than a helper at each writer: many writers write banks, and one
  // that forgot would produce questions nothing can find again.
  // Left alone: a question that has a uuid; a GHOST (a copy of another topic's
  // question in a practice quiz: it keeps its source's uuid, if any, and gets none
  // of its own); any row that is not a JSON array of objects. Order is kept
  // (`ORDER BY key`). recursive_triggers is off, so the UPDATE does not re-enter
  // the UPDATE trigger.
  const missingQuestionUuid = (col) => `
    json_valid(${col}) AND json_type(${col}) = 'array'
    AND NOT EXISTS (SELECT 1 FROM json_each(${col}) WHERE json_type(value) <> 'object')
    AND EXISTS (SELECT 1 FROM json_each(${col})
                WHERE IFNULL(json_extract(value, '$.uuid'), '') = ''
                  AND NOT IFNULL(json_extract(value, '$.isGhost'), 0))`;
  const stampedQuestions = (col) => `(
    SELECT json_group_array(
      CASE WHEN IFNULL(json_extract(value, '$.uuid'), '') = '' AND NOT IFNULL(json_extract(value, '$.isGhost'), 0)
           THEN json_set(value, '$.uuid', ${UUID_EXPR})
           ELSE json(value) END
      ORDER BY key)
    FROM json_each(${col}))`;
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS quizzes_question_uuid_ai AFTER INSERT ON quizzes
    WHEN ${missingQuestionUuid('NEW.questions')} BEGIN
      UPDATE quizzes SET questions = ${stampedQuestions('NEW.questions')} WHERE id = NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS quizzes_question_uuid_au AFTER UPDATE OF questions ON quizzes
    WHEN ${missingQuestionUuid('NEW.questions')} BEGIN
      UPDATE quizzes SET questions = ${stampedQuestions('NEW.questions')} WHERE id = NEW.id;
    END;
  `);
  const stampedBanks = db.prepare(`UPDATE quizzes SET questions = ${stampedQuestions('questions')}
                                   WHERE ${missingQuestionUuid('questions')}`).run().changes;
  if (stampedBanks > 0) console.log(`[Migration] Gave the questions in ${stampedBanks} bank(s) a portable uuid`);

  // The ask-record names the question as well as its position, so a rewritten
  // bank keeps its memory. Older rows take the uuid of the question now at
  // their position.
  addColumnIfMissing('question_log', 'question_uuid', 'TEXT');
  const namedLogs = db.prepare(`
    UPDATE question_log SET question_uuid = (
      SELECT CASE WHEN json_valid(q.questions)
                  THEN json_extract(q.questions, '$[' || question_log.question_index || '].uuid') END
      FROM quizzes q WHERE q.id = question_log.quiz_id)
    WHERE question_uuid IS NULL
      AND EXISTS (SELECT 1 FROM quizzes q WHERE q.id = question_log.quiz_id AND json_valid(q.questions)
                  AND json_extract(q.questions, '$[' || question_log.question_index || '].uuid') IS NOT NULL)
  `).run().changes;
  if (namedLogs > 0) console.log(`[Migration] Named the question behind ${namedLogs} ask-record row(s)`);
} catch (e) {
  console.error('[Migration] uuid identity migration failed (non-fatal):', e.message);
}
// A question is looked up by its uuid across quizzes (a copy answered in
// another topic's practice quiz): the recall pick and the still-shaky list,
// which every topic panel reads. Its own try, so a failure in the migration
// above does not leave every panel read without it. Not idx_question_log_uuid:
// that name is the sync migration's UNIQUE index on the row's own uuid.
try {
  db.exec('CREATE INDEX IF NOT EXISTS idx_question_log_question_uuid ON question_log(question_uuid)');
} catch (e) {
  console.error('[Migration] question_log question_uuid index failed (non-fatal):', e.message);
}

// One-time orphan cleanup for databases from before foreign-key enforcement.
// Idempotent: on a healthy DB every statement removes 0 rows.
try {
  let removed = 0;

  // Nodes whose parent vanished. Deleting one cascades to its subtree; loop
  // until stable for multi-level leftovers.
  let pass;
  do {
    pass = db.prepare(
      `DELETE FROM nodes WHERE parent_id IS NOT NULL AND parent_id NOT IN (SELECT id FROM nodes)`
    ).run().changes;
    removed += pass;
  } while (pass > 0);

  removed += db.prepare(`DELETE FROM nodes WHERE project_id NOT IN (SELECT id FROM projects)`).run().changes;

  removed += db.prepare(`DELETE FROM resources WHERE node_id NOT IN (SELECT id FROM nodes)`).run().changes;
  removed += db.prepare(`DELETE FROM flashcards WHERE node_id NOT IN (SELECT id FROM nodes)`).run().changes;
  removed += db.prepare(`DELETE FROM quizzes WHERE node_id NOT IN (SELECT id FROM nodes)`).run().changes;
  removed += db.prepare(`DELETE FROM quiz_attempts WHERE quiz_id NOT IN (SELECT id FROM quizzes)`).run().changes;
  removed += db.prepare(`DELETE FROM documents WHERE node_id IS NOT NULL AND node_id NOT IN (SELECT id FROM nodes)`).run().changes;
  removed += db.prepare(`DELETE FROM document_chunks WHERE document_id NOT IN (SELECT id FROM documents)`).run().changes;
  // The sweeps below are over tables that may not be there yet: made by a later
  // block on a first boot, or by sqlite-vec once embeddings are stored (and not
  // readable at all without the extension). Those are skipped by name; any
  // other failure is logged with its table and the next sweep still runs.
  const sweepIfThere = (table, sql, needsVec = false) => {
    if (needsVec && !vecAvailable) return;
    if (!db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(table)) return;
    try {
      removed += db.prepare(sql).run().changes;
    } catch (e) {
      console.error(`[Cleanup] Orphan sweep of ${table} failed (${e.code || 'error'}): ${e.message}`);
    }
  };
  // vec_chunks is keyed by chunk id but is not a real FK, so the cascade cannot
  // reach it.
  sweepIfThere('vec_chunks', `DELETE FROM vec_chunks WHERE rowid NOT IN (SELECT id FROM document_chunks)`, true);
  // vec_nodes likewise: keyed by node id, no FK.
  sweepIfThere('vec_nodes', `DELETE FROM vec_nodes WHERE rowid NOT IN (SELECT id FROM nodes)`, true);
  removed += db.prepare(`DELETE FROM chat_messages WHERE node_id IS NOT NULL AND node_id NOT IN (SELECT id FROM nodes)`).run().changes;
  // A conversation is deleted with its messages in one transaction; this is the
  // net under that.
  sweepIfThere('chat_conversations', `DELETE FROM chat_messages WHERE conversation_id IS NOT NULL AND conversation_id NOT IN (SELECT id FROM chat_conversations)`);
  // Study time is created after this sweep on a first boot.
  sweepIfThere('study_time', `DELETE FROM study_time WHERE node_id NOT IN (SELECT id FROM nodes)`);

  sweepIfThere('node_mastery', `DELETE FROM node_mastery WHERE node_id NOT IN (SELECT id FROM nodes)`);
  sweepIfThere('mastery_evidence', `DELETE FROM mastery_evidence WHERE node_id NOT IN (SELECT id FROM nodes)`);
  sweepIfThere('feed_items', `DELETE FROM feed_items WHERE node_id NOT IN (SELECT id FROM nodes)`);
  sweepIfThere('lessons', `DELETE FROM lessons WHERE node_id NOT IN (SELECT id FROM nodes)`);
  sweepIfThere('paper_attempts', `DELETE FROM paper_attempts WHERE node_id NOT IN (SELECT id FROM nodes)`);

  if (removed > 0) {
    console.log(`[Cleanup] Removed ${removed} orphaned row(s) left over from before foreign-key enforcement`);
  }

  // Notes are reference material, never work items: strip schedule dates so they do
  // not leak into pace, the daily plan and Today. Idempotent.
  try {
    const fixed = db.prepare(
      `UPDATE nodes SET scheduled_start = NULL, scheduled_end = NULL
       WHERE is_note = 1 AND (scheduled_start IS NOT NULL OR scheduled_end IS NOT NULL)`
    ).run().changes;
    if (fixed > 0) console.log(`[Cleanup] Cleared schedule dates from ${fixed} note(s)`);
  } catch (e) {
    console.error(`[Cleanup] Clearing schedule dates from notes failed (${e.code || 'error'}): ${e.message}`);
  }
} catch (e) {
  console.error('[Cleanup] Orphan cleanup failed (non-fatal):', e.message);
}

// Clear stale ai_generating flags on restart. A flag still set means the last
// process ended mid-creation, which no catch reported; routes/createProject.js
// writes those courses their "not finished" notice from this list.
export let interruptedCreations = [];
try {
  interruptedCreations = db.prepare('SELECT id FROM projects WHERE ai_generating = 1').all().map(r => r.id);
  db.exec(`UPDATE projects SET ai_generating = 0 WHERE ai_generating = 1`);
} catch (e) {
  console.error('Failed to clear stale ai_generating flags:', e.message);
}

// Provenance: which model wrote a row. JSON `{"provider","model"}` written by `aiProvenance()` in
// ai.js. NULL on anything a person or an import wrote: that NULL is the signal, so nothing
// backfills it. The one non-NULL an import writes is a course FILE's own claim on a card,
// `{"model","via":"import"}`.
// Tables that already carry a JSON metadata column (`feed_items.meta`, `documents.recovery_meta`)
// get the same two keys there instead of a second column.
// **This block must stay after** every CREATE TABLE (the ALTER needs its table) and every table
// rebuild (a rebuild from an explicit column list drops columns added before it). Guard: `node
// tools/provenance-gates.mjs`.
addColumnIfMissing('flashcards', 'generated_by', 'TEXT DEFAULT NULL');
addColumnIfMissing('quizzes', 'generated_by', 'TEXT DEFAULT NULL');
addColumnIfMissing('chat_messages', 'generated_by', 'TEXT DEFAULT NULL');
addColumnIfMissing('paper_attempts', 'generated_by', 'TEXT DEFAULT NULL');
addColumnIfMissing('nodes', 'generated_by', 'TEXT DEFAULT NULL');
addColumnIfMissing('resources', 'generated_by', 'TEXT DEFAULT NULL');
// A project's own words (name, description, summary) are written by a model only
// when the learner's were not good enough, so the stamp carries a `fields` list
// naming which of them are the model's (server/projectIdentity.js).
addColumnIfMissing('projects', 'generated_by', 'TEXT DEFAULT NULL');
// `media_files.described_by` already records the MECHANISM ('author' | 'vision')
// and the stats query aggregates on that string, so the model name goes in its
// own column rather than overloading one that something already reads.
addColumnIfMissing('media_files', 'generated_by', 'TEXT DEFAULT NULL');

// **What a model-written check bank was written from** (server/studyMaterial.js
// `checkLessons`): `lesson` = from the topic's written lessons, so it asks only
// what they taught, and once it can hold a check it replaces the app's unanswered
// older banks of the topic (`retireOutlineBanks`). NULL = from the topic's
// outline alone (a head start, a
// check taken before the last part, a bank from before this column, an import).
addColumnIfMissing('quizzes', 'origin', 'TEXT DEFAULT NULL');

// What the deck's author printed on the QUESTION beside the word, from Anki's card template
// (a vocabulary deck's is `{{Word}}` then `{{Sentence}}`). NULL = nothing said (a hand-made
// or AI-written card, or a template that could not be read); the client's `contextSentence`
// inference is the fallback for those.
addColumnIfMissing('flashcards', 'extra_front', 'TEXT DEFAULT NULL');

// Which rung of the (re)learning ladder a card is on (FSRS `learning_steps`). 0
// for anything not mid-ladder, hence default 0, not NULL.
// Persisted because FSRS's next step depends on it: a card builder that read 0
// would restart the ladder on every page load (`toSchedulerCard` in
// src/utils/srs.ts).
addColumnIfMissing('flashcards', 'learning_steps', 'INTEGER DEFAULT 0');

// FSRS-7's fast trace (src/utils/srs.ts): a second stability beside `stability`
// (slow), strengthened by a same-day step.
// NULL, not 0, and that NULL is the flag: a card with `stability` and no
// `stability_fast` was last scheduled by FSRS-6, and the client SEEDS its
// FSRS-7 state on read until the next review writes a real one. A 0 would read
// as a fully decayed trace.
addColumnIfMissing('flashcards', 'stability_fast', 'REAL DEFAULT NULL');

// **What a card in a language course says aloud, line by line** (server/speechMarks.js):
// a JSON list of `{at, text, lang?, voices}` the model that wrote the card chose,
// checked against the card's own lines. NULL = not marked (an Anki import, an
// older course, a hand-written or learner-edited card): the client's rules
// (`spokenLine`) decide its speakers. `[]` = marked, nothing to say.
addColumnIfMissing('flashcards', 'say', 'TEXT DEFAULT NULL');

// **Where a model-written card came from** (server/lessonCards.js): `lesson` =
// written from the topic's own lesson text, so the lesson's end lists it and a
// learner can take it out there. NULL = any other path (a hand-made card, an
// import, a card written from the outline alone). `term` is the word, phrase or
// term the card teaches, as the lesson wrote it: the key the course-wide dedupe
// compares, so "What does de fiets mean?" and "Translate: de fiets" are one card.
addColumnIfMissing('flashcards', 'origin', 'TEXT DEFAULT NULL');
addColumnIfMissing('flashcards', 'term', 'TEXT DEFAULT NULL');

// What this node IS: `topic` (can be taught, proven, embedded and drawn on the
// map) or `pagination` (a slice the importer cut from a deck's card order, named
// 'Stage 7': a place in a sequence, not a thing to know).
// The engine branches on this column (server/nodeRole.js). Default `topic`; only
// the importer writes the other, for boundaries it invented.
addColumnIfMissing('nodes', 'role', `TEXT DEFAULT 'topic'`); // topic | pagination
// What an assistant turn DID before answering: the lookups it chose to run
// (server/aiTools.js), as JSON. Stored like `reasoning`, as the app's
// disclosure of what left the machine.
addColumnIfMissing('chat_messages', 'actions', 'TEXT DEFAULT NULL');
// What an assistant turn's `[[set:…]]` markers replaced, as JSON ({key: value
// before}), read as the answer is stored — before the client applies it. The
// next turn is told, so "undo" is a marker the model can write
// (server/assistantSettings.js).
addColumnIfMissing('chat_messages', 'settings_before', 'TEXT DEFAULT NULL');
// The sentences an answer took from a source, each with the words that support
// it (server/passageLinks.js). Null for a turn that cited nothing and for every
// turn written before the column.
addColumnIfMissing('chat_messages', 'citations', 'TEXT DEFAULT NULL');
// On a question: the model it was sent to, in the stamp's own shape. Its own
// column, since `generated_by` on a person's words means a model wrote them.
addColumnIfMissing('chat_messages', 'asked_with', 'TEXT DEFAULT NULL');
// On a question: 1 when the model declined it. It stays in the log, to be asked
// again, and no later request carries it (server/chatTurn.js).
addColumnIfMissing('chat_messages', 'declined', 'INTEGER DEFAULT NULL');

export { NOW_ISO, NOT_REPORTED };

// `projects.hours_per_day` is dropped: it never reached a date (the allocator
// multiplied by it and divided by it again). A column nothing writes still
// reads as a setting, so it is dropped, not left dormant. Old
// `baseline_schedule` snapshots keep their `hours_per_day` key; nothing parses
// it.
try {
  const cols = db.prepare(`PRAGMA table_info(projects)`).all().map(c => c.name);
  if (cols.includes('hours_per_day')) db.exec(`ALTER TABLE projects DROP COLUMN hours_per_day;`);
} catch (e) {
  console.log('[Migration] Could not drop projects.hours_per_day:', e.message);
}

// 'Boss Fight' is the old name of the MASTERY CHECK, and the rename reaches STORED values.
// `checkMasteryEligibility` counts `evidence_type IN ('quiz','mastery_check','paper')`, so a
// half-renamed library would stop counting its old rows and topics would quietly become unproven.
// Four places hold the string: the evidence type, the JSON metadata of the path that wrote a row,
// two settings keys (pass mark, per-call average), and the `[[boss-fight]]` marker in stored chat
// messages, parsed at RENDER time.
// Idempotent: each statement is keyed on the old value. Runs after the CHECK-relaxing rebuild,
// which would otherwise refuse the new value.
try {
  let moved = 0;
  const rename = db.transaction(() => {
    moved += db.prepare(`UPDATE mastery_evidence SET evidence_type = 'mastery_check' WHERE evidence_type = 'boss_fight'`).run().changes;
    moved += db.prepare(`UPDATE mastery_evidence SET metadata = replace(metadata, '"boss_fight"', '"mastery_check"') WHERE metadata LIKE '%boss_fight%'`).run().changes;
    moved += db.prepare(`UPDATE quiz_attempts SET answers = replace(answers, '"boss_fight"', '"mastery_check"') WHERE answers LIKE '%boss_fight%'`).run().changes;

    // The learner's setting wins over the default the seed block inserted under
    // the new key earlier this same boot, so this overwrites and does not IGNORE.
    const copySetting = db.prepare('INSERT INTO settings (key, value) SELECT ?, value FROM settings WHERE key = ? ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    const dropSetting = db.prepare('DELETE FROM settings WHERE key = ?');
    for (const [from, to] of [
      ['boss_fight_pass', 'mastery_check_pass'],
      ['bulk_avg_ms_boss_fight', 'bulk_avg_ms_mastery_check'],
    ]) {
      moved += copySetting.run(to, from).changes;
      dropSetting.run(from);
    }

    // Rewritten in JS, not by SQL `replace`: SQLite's is case-sensitive while
    // the marker parser is not, so a message carrying `[[Boss-Fight]]` would
    // survive a SQL pass and render as junk.
    const stale = db.prepare("SELECT id, content FROM chat_messages WHERE content LIKE '%boss-fight%'").all();
    const rewrite = db.prepare('UPDATE chat_messages SET content = ? WHERE id = ?');
    for (const row of stale) {
      const next = row.content.replace(/\[\[\s*boss-fight\s*\]\]/gi, '[[mastery-check]]');
      if (next !== row.content) { rewrite.run(next, row.id); moved++; }
    }
  });
  rename();
  if (moved) console.log(`[Migration] Renamed ${moved} stored "boss_fight" records to "mastery_check"`);
} catch (e) {
  console.error('[Migration] Failed to rename boss_fight to mastery_check (non-fatal):', e.message);
}

// Answering with the web is ONE switch (server/webContext.js): the model
// decides mid-answer whether to look something up.
// Normalised here so the column holds one shape and `webSearchEnabled()` is a
// single comparison. FAILS CLOSED: `auto` was blanket permission and becomes
// 'on'; `ask`/`true` needed a fresh yes per turn that defaulted to NO, and
// become 'off'.
try {
  const changed = db.prepare(`UPDATE settings SET value = CASE WHEN value = 'auto' THEN 'on' ELSE 'off' END
                              WHERE key = 'ai_web_search' AND value NOT IN ('on', 'off')`).run().changes;
  if (changed) console.log('[Migration] Web answering is now one switch (ai_web_search: on | off)');
} catch (e) {
  console.error('[Migration] Failed to normalise ai_web_search (non-fatal):', e.message);
}

// Answering with the web starts ON in a library this build creates. An older
// library gets an explicit `off` (no row used to read as off), so an upgrade
// switches on nothing. Written only when the row is absent, so the learner's
// choice is never touched; `webSearchEnabled()` opens a socket only for the
// literal `on`. tools/ai-tools-gates.mjs boots both kinds of library.
try {
  const stored = db.prepare("SELECT 1 FROM settings WHERE key = 'ai_web_search'").get();
  if (!stored) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('ai_web_search', ?)").run(LIBRARY_IS_NEW ? 'on' : 'off');
  }
} catch (e) {
  console.error('[Migration] Failed to store the web answering default (non-fatal):', e.message);
}

// A note holds no topics: the API refuses one and an import turns such a note into
// a section (`normalizeImportTree`). An older library may still hold one, where
// the server's leaf rule counted topics the tree on screen hides.
// Repaired as an import repairs it: the note becomes a section. Bottom-up, one
// level per pass, so the loop ends within the tree's depth. Idempotent. Exported
// for tools/request-boundary-gates.mjs; returns how many were converted.
export function notesHoldingTopicsToSections() {
  const toSection = db.prepare(`UPDATE nodes SET is_note = 0
      WHERE is_note = 1 AND id IN (SELECT parent_id FROM nodes WHERE is_note = 0 AND parent_id IS NOT NULL)`);
  return db.transaction(() => {
    let converted = 0;
    for (let changed = toSection.run().changes; changed > 0; changed = toSection.run().changes) converted += changed;
    return converted;
  })();
}
try {
  const converted = notesHoldingTopicsToSections();
  if (converted) console.log(`[Migration] ${converted} note(s) holding topics became sections`);
} catch (e) {
  console.error('[Migration] Failed to turn notes holding topics into sections (non-fatal):', e.message);
}

// The OpenAI-compatible provider with no address saved talks to OpenAI
// (DEFAULT_OPENAI_BASE_URL in ai.js); it once talked to a loopback server at
// LEGACY_OPENAI_BASE_URL. A library that relied on that default (provider, model
// or key saved, no address) gets the old address saved, so nothing it talks to
// changes.
// ONE-SHOT, keyed on a marker row written in the same transaction the first time
// this runs, whatever it decides. A new library gets the marker before anyone
// configures it, so a learner who later picks OpenAI and leaves the address on
// the default is never moved to the loopback address, where the key bound to
// api.openai.com would be withheld. Not keyed on `app_version`: a version cannot
// tell the two cases apart. tools/openai-default-gates.mjs holds both halves.
const LEGACY_OPENAI_BASE_URL = 'http://127.0.0.1:8888/v1';
const OPENAI_ADDRESS_MIGRATION = 'openai_address_migration_done';
try {
  db.transaction(() => {
    if (db.prepare('SELECT 1 FROM settings WHERE key = ?').get(OPENAI_ADDRESS_MIGRATION)) return;
    const hasUrl = db.prepare("SELECT 1 FROM settings WHERE key = 'ai_openai_base_url' AND COALESCE(value, '') <> ''").get();
    const usedPath = !!getSecret(ACTIVE_KEY) || db.prepare(`SELECT 1 FROM settings WHERE COALESCE(value, '') <> '' AND (
        (key = 'ai_provider' AND value = 'openai') OR key = 'ai_openai_model') LIMIT 1`).get();
    if (!hasUrl && usedPath) {
      db.prepare(`INSERT INTO settings (key, value) VALUES ('ai_openai_base_url', ?)
                  ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(LEGACY_OPENAI_BASE_URL);
      console.log(`[Migration] The OpenAI-compatible address this library used by default is now saved: ${LEGACY_OPENAI_BASE_URL}`);
    }
    db.prepare("INSERT INTO settings (key, value) VALUES (?, '1')").run(OPENAI_ADDRESS_MIGRATION);
  })();
} catch (e) {
  console.error('[Migration] Failed to keep the OpenAI-compatible address (non-fatal):', e.message);
}

// A provider key is sent only to the origin it was saved for (getAISettings in
// ai.js). A key saved before that rule has no origin row and would be sent
// nowhere, so it is bound once to the base URL the library uses now. The block
// above has saved that address for a library relying on the old default; the
// fallback covers a row it could not write.
// The binding is written to both halves, the credentials file first: the pair a
// key is sent by.
try {
  const hasKey = !!getSecret(ACTIVE_KEY);
  const hasOrigin = db.prepare('SELECT 1 FROM settings WHERE key = ?').get(ACTIVE_KEY_ORIGIN);
  if (hasKey && !hasOrigin) {
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'ai_openai_base_url'").get()?.value;
    let origin = '';
    try { origin = new URL(String(saved || LEGACY_OPENAI_BASE_URL).trim()).origin; } catch { /* unparseable: stays unbound */ }
    if (origin && origin !== 'null') {
      setSecret(ACTIVE_KEY_ORIGIN, origin);
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(ACTIVE_KEY_ORIGIN, origin);
      console.log(`[Migration] The saved provider key is now bound to ${origin}`);
    }
  }
} catch (e) {
  console.error('[Migration] Failed to bind the provider key to its origin (non-fatal):', e.message);
}

// The welcome screen is for a NEW library. One that already has a project, a
// chosen model or a learner profile was set up by hand and must not be walked
// through it. Written only when the row is absent; a fresh library has none of
// the three.
try {
  const hasRow = db.prepare("SELECT 1 FROM settings WHERE key = 'welcome_done'").get();
  const inUse = db.prepare('SELECT 1 FROM projects LIMIT 1').get()
    || db.prepare(`SELECT 1 FROM settings WHERE key IN ('ai_model', 'ai_openai_model', 'user_profile') AND COALESCE(value, '') <> '' LIMIT 1`).get();
  if (!hasRow && inUse) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('welcome_done', 'true')").run();
  }
} catch (e) {
  console.error('[Migration] Failed to mark an existing library as set up (non-fatal):', e.message);
}

// One submission, one record. The client names each presentation of an answer
// and a retry carries the same id; it is kept here with what the submission
// answered, so a replay returns that and writes nothing (`recordOnce` in
// mastery.js). No FK: the row is about a request, not a topic.
db.exec(`
  CREATE TABLE IF NOT EXISTS answer_attempts (
    surface TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    outcome TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (surface, attempt_id)
  );
`);

// Devices connected from Settings by scanning its QR code (server/devices.js).
// The key a device's cookie carries is never stored: `token_hash` is the
// SHA-256 of 32 random bytes, so a copy of the library opens nothing.
db.exec(`
  CREATE TABLE IF NOT EXISTS auth_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    via TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_seen_at TEXT
  );
`);

// Password sessions (server/authSessions.js), so signing out and "Sign out
// everywhere" end them on the server. `sid_hash` is the SHA-256 of the
// session's random id; the id and the token are never stored. A session ends
// at `expires_at`, moved forward as it is used.
db.exec(`
  CREATE TABLE IF NOT EXISTS auth_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sid_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    user_agent TEXT
  );
`);

// One sitting of a mastery check or quiz as the learner saw it: each question as
// asked, their answer, right or wrong (server/sittingReview.js), so a result can
// be OPENED later. Its own table, not evidence metadata, which
// `getNodeMasteryDetail` sends to the client twenty rows at a time. Goes with
// its evidence row.
db.exec(`
  CREATE TABLE IF NOT EXISTS sitting_reviews (
    evidence_id INTEGER PRIMARY KEY REFERENCES mastery_evidence(id) ON DELETE CASCADE,
    items TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

// Files dropped into the New project dialog, read before the project exists
// (server/stagedDocuments.js): held until a creation claims them into
// `documents` or a day passes. Not an owner-less `documents` row, so no vault
// reader sees a file from a closed dialog. `created_at` is ISO, by JS.
db.exec(`
  CREATE TABLE IF NOT EXISTS staged_documents (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    original_filename TEXT,
    file_type TEXT NOT NULL,
    content TEXT NOT NULL,
    file_hash TEXT,
    file_size INTEGER,
    page_count INTEGER,
    source_map TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_staged_documents_created ON staged_documents(created_at);
`);

// The scanned pages of a stored PDF and what each was read as
// (server/pageReadings.js), by the file's hash: a page is paid for once however
// many courses hold the file. Goes with the file (server/vaultBlobs.js).
db.exec(`
  CREATE TABLE IF NOT EXISTS page_readings (
    id INTEGER PRIMARY KEY,
    file_hash TEXT NOT NULL,
    page INTEGER NOT NULL,
    state TEXT NOT NULL,
    text TEXT,
    method TEXT,
    model TEXT,
    read_at TEXT,
    UNIQUE (file_hash, page)
  );
`);

// Where a topic built from the learner's files came from: the document and the
// pages (or, for a file without pages, the stretch of text) its section of the
// source covers. Written by an AI creation from files (routes/createProject.js),
// read by the lesson writer to prefer those pages (lessonSources.js). Goes with
// its node and with its document.
db.exec(`
  CREATE TABLE IF NOT EXISTS node_sources (
    node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_from INTEGER,
    page_to INTEGER,
    char_from INTEGER,
    char_to INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_node_sources_node ON node_sources(node_id);
  CREATE INDEX IF NOT EXISTS idx_node_sources_document ON node_sources(document_id);
`);

// A topic that sets other topics of its course side by side
// (server/comparisonTopics.js): a course for telling things apart ends with
// one. One row per topic it compares, `position` their course order. Goes
// with either node.
db.exec(`
  CREATE TABLE IF NOT EXISTS topic_comparisons (
    node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    compared_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (node_id, compared_id)
  );
  CREATE INDEX IF NOT EXISTS idx_topic_comparisons_compared ON topic_comparisons(compared_id);
`);

// The assistant's conversations (server/chatConversations.js). The migration
// files every existing message into one conversation. `updated_at` is ISO,
// written by the app, so the list sorts on it.
db.exec(`
  CREATE TABLE IF NOT EXISTS chat_conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL DEFAULT '',
    node_id INTEGER REFERENCES nodes(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_chat_conversations_updated ON chat_conversations(updated_at);
`);
addColumnIfMissing('chat_messages', 'conversation_id', 'INTEGER DEFAULT NULL');
db.exec('CREATE INDEX IF NOT EXISTS idx_chat_messages_conversation ON chat_messages(conversation_id)');
try {
  const made = migrateToConversations(db);
  if (made) console.log(`[db] filed earlier chat messages into ${made} conversation(s)`);
} catch (e) {
  console.error('[db] could not file chat messages into conversations:', e.message);
}

// Searching the conversations (server/chatSearch.js). `chat_messages_fts`
// holds each message's words as the learner reads them, which only JavaScript
// can work out, so these triggers are plain SQL that keep the index honest: a
// written or edited message is queued in `chat_search_stale` and indexed by
// the next search, and an edit or a delete takes the old words out AT ONCE, so
// a deleted message's text never waits in the index. Plain SQL, not a function
// the app registers: a connection without it (a tool, an older build opening
// this library) would fail every chat write. Each start queues any message the
// index lacks (every one, the first time) and drops rows whose message is gone.
// The tokenizer folds case and Latin accents ("creme" finds "crème"); it
// leaves Russian ё alone, so chatSearch.js stores and asks ё as е.
try {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS chat_messages_fts USING fts5(body, tokenize = 'unicode61 remove_diacritics 2');
    CREATE TABLE IF NOT EXISTS chat_search_stale (message_id INTEGER PRIMARY KEY);
    CREATE TRIGGER IF NOT EXISTS chat_messages_search_ai AFTER INSERT ON chat_messages BEGIN
      INSERT OR IGNORE INTO chat_search_stale (message_id) VALUES (new.id);
    END;
    CREATE TRIGGER IF NOT EXISTS chat_messages_search_au AFTER UPDATE OF content ON chat_messages BEGIN
      DELETE FROM chat_messages_fts WHERE rowid = old.id;
      INSERT OR IGNORE INTO chat_search_stale (message_id) VALUES (new.id);
    END;
    CREATE TRIGGER IF NOT EXISTS chat_messages_search_ad AFTER DELETE ON chat_messages BEGIN
      DELETE FROM chat_messages_fts WHERE rowid = old.id;
      DELETE FROM chat_search_stale WHERE message_id = old.id;
    END;
    INSERT OR IGNORE INTO chat_search_stale (message_id)
      SELECT id FROM chat_messages WHERE id NOT IN (SELECT rowid FROM chat_messages_fts);
    DELETE FROM chat_messages_fts WHERE rowid NOT IN (SELECT id FROM chat_messages);
  `);
} catch (e) {
  console.error('[db] chat search index unavailable:', e.message);
}

// Time spent studying (server/studyTime.js): milliseconds per topic, per UTC
// hour, per activity, counted by the page's study clock. By the hour so a day
// can be any reader's day. Goes with its topic. `study_time_flushes` remembers
// recent flushes so a retried send is not counted twice; its `at` is ISO, by
// JS.
//
// It replaces `learning_sessions`, which nothing wrote: an empty one is
// dropped, one holding rows is left alone.
//
// `study_time_since` is the UTC day the clock started in THIS library; a course
// begun earlier has only part of its time here, and screens say 'counted
// since'.
//
// `device` is part of the key: two computers in the same hour each add to their
// own row and the total is the sum. Time measured before the column is
// `LOCAL_DEVICE`.
const STUDY_TIME_TABLE = (name) => `
  CREATE TABLE IF NOT EXISTS ${name} (
    node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    hour TEXT NOT NULL,
    activity TEXT NOT NULL,
    active_ms INTEGER NOT NULL DEFAULT 0,
    device TEXT NOT NULL DEFAULT '${LOCAL_DEVICE}',
    PRIMARY KEY (node_id, hour, activity, device)
  );`;
db.exec(`
  ${STUDY_TIME_TABLE('study_time')}
  CREATE INDEX IF NOT EXISTS idx_study_time_hour ON study_time(hour);
  CREATE TABLE IF NOT EXISTS study_time_flushes (
    id TEXT PRIMARY KEY,
    at TEXT NOT NULL
  );
`);
// A library from before `device`: a primary key cannot be altered, so the table
// is copied into the new shape in one transaction, keeping every row.
try {
  const cols = db.prepare('PRAGMA table_info(study_time)').all().map(c => c.name);
  if (!cols.includes('device')) {
    db.transaction(() => {
      db.exec(`
        ${STUDY_TIME_TABLE('study_time_keyed')}
        INSERT INTO study_time_keyed (node_id, hour, activity, active_ms)
          SELECT node_id, hour, activity, active_ms FROM study_time;
        DROP TABLE study_time;
        ALTER TABLE study_time_keyed RENAME TO study_time;
        CREATE INDEX IF NOT EXISTS idx_study_time_hour ON study_time(hour);
      `);
    })();
  }
  // While one computer writes the table, (topic, hour, activity) is unique. This
  // index says so, and a build from before `device` needs it for its `ON
  // CONFLICT (node_id, hour, activity)`. Turning sync on drops it, so another
  // device's rows can sit beside this one's (syncChanges.js enableSync); it is
  // not made again while sync is on.
  if (!syncIsOn(db)) db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_study_time_one_device ON study_time(node_id, hour, activity)');
} catch (e) {
  console.error('[Migration] study_time device key (non-fatal):', e.message);
}
try {
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
    .run('study_time_since', new Date().toISOString().slice(0, 10));
  const old = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'learning_sessions'").get();
  if (old && db.prepare('SELECT COUNT(*) AS c FROM learning_sessions').get().c === 0) {
    db.exec('DROP TABLE learning_sessions');
  }
} catch (e) {
  console.error('[db] study time setup (non-fatal):', e.message);
}

// What the assistant prepared and the learner applied (server/assistantEdits.js):
// one row per Apply, with each field's value before and after, so Undo is a
// restore and survives a reload (`source` is the message and block it came
// from). `target_id` names a project, a topic or (for a saved link) the topic
// it went on, by `kind` — so no FK; a row whose target is gone undoes to
// "gone". And the checks run before anything is offered
// (server/assistantChecks.js), kept by content so a re-read pays nothing.
// Both timestamps are ISO, written by JS.
db.exec(`
  CREATE TABLE IF NOT EXISTS assistant_edits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    target_id INTEGER NOT NULL,
    source TEXT,
    before TEXT NOT NULL,
    after TEXT NOT NULL,
    applied_at TEXT NOT NULL,
    undone_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_assistant_edits_source ON assistant_edits(source);
  CREATE TABLE IF NOT EXISTS assistant_checks (
    key TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    verdict TEXT NOT NULL,
    reason TEXT,
    detail TEXT,
    checked_at TEXT NOT NULL
  );
`);

// Files attached to the assistant chat (server/chatAttachments.js). Their own
// table, like staged_documents, so no reader of the vault ever lists a photo
// from a chat. A row is PENDING (no message) from upload until the message is
// sent, then belongs to that message and goes with its conversation. `content`
// is a document's extracted text; a picture has none (the chat model looks at
// it). No FK on the message: a failed turn deletes its question row and hands
// the files back to the composer. `created_at` is ISO, by JS.
db.exec(`
  CREATE TABLE IF NOT EXISTS chat_attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER,
    message_id INTEGER,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    file_type TEXT NOT NULL,
    mime TEXT,
    file_hash TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    width INTEGER,
    height INTEGER,
    page_count INTEGER,
    content TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_chat_attachments_message ON chat_attachments(message_id);
  CREATE INDEX IF NOT EXISTS idx_chat_attachments_conversation ON chat_attachments(conversation_id);
  CREATE INDEX IF NOT EXISTS idx_chat_attachments_hash ON chat_attachments(file_hash);
`);

// Photos the assistant placed in an answer (server/chatPhotos.js): the bytes in
// the blob store, the credit here, so the answer keeps its photo when the course
// that held it goes. `uuid` is the photo's id in the answer's text and its
// address (`GET /api/ai/photos/:uuid`). No FK on the message: a cascade would
// remove a row before its `file_hash` is freed, so every path that removes chat
// messages frees their photos itself (`deleteConversationPhotos`, or
// `sweepChatPhotos` after a purge and at start). `created_at` is ISO, by JS.
db.exec(`
  CREATE TABLE IF NOT EXISTS chat_photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid TEXT,
    conversation_id INTEGER,
    message_id INTEGER,
    file_hash TEXT NOT NULL,
    mime TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    title TEXT NOT NULL DEFAULT '',
    alt TEXT NOT NULL DEFAULT '',
    author TEXT,
    licence TEXT,
    licence_url TEXT,
    source_url TEXT,
    marks TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_chat_photos_message ON chat_photos(message_id);
  CREATE INDEX IF NOT EXISTS idx_chat_photos_conversation ON chat_photos(conversation_id);
  CREATE INDEX IF NOT EXISTS idx_chat_photos_hash ON chat_photos(file_hash);
`);
addColumnIfMissing('chat_photos', 'marks', 'TEXT');

// "This is wrong" (server/itemReports.js): a learner's report on an item that
// tests them. `item_key` is the item's ref (`q:<uuid>`, `fi:<id>`, `card:<id>`,
// `probe:<id>:<i>`, `drill:<node>:<drill>:<item>`); `item` is the item as it
// was, so the report still says what was wrong after the item is gone;
// `undo` is every row the report changed, as it was, so Undo is a restore.
// `note` is the learner's own words and stays here: the activity log is
// metadata only. Timestamps are ISO, by JS.
db.exec(`
  CREATE TABLE IF NOT EXISTS item_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    item_key TEXT NOT NULL,
    node_id INTEGER REFERENCES nodes(id) ON DELETE CASCADE,
    project_id INTEGER,
    reason TEXT NOT NULL,
    note TEXT,
    surface TEXT,
    item TEXT NOT NULL,
    undo TEXT NOT NULL DEFAULT '{}',
    rewrite TEXT,
    created_at TEXT NOT NULL,
    undone_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_item_reports_key ON item_reports(item_key);
  CREATE INDEX IF NOT EXISTS idx_item_reports_node ON item_reports(node_id);
  -- A report on an assistant's answer, or on a drawing in one, holds a copy of
  -- it: it goes with the message, however that goes (its conversation deleted,
  -- a cascade, the orphan sweep).
  CREATE TRIGGER IF NOT EXISTS item_reports_message_ad AFTER DELETE ON chat_messages BEGIN
    DELETE FROM item_reports WHERE item_key = 'msg:' || old.id;
    DELETE FROM item_reports WHERE kind = 'visual' AND CASE WHEN json_valid(undo) THEN json_extract(undo, '$.messageId') END = old.id;
  END;
`);
// A file the assistant saved carries the description the model wrote, so the
// document names its model (NULL: no model wrote any of it).
addColumnIfMissing('documents', 'generated_by', 'TEXT DEFAULT NULL');

// Saved AI connections (server/aiConnections.js): every way the learner has
// connected a model. ONE is in use and the `ai_*` settings rows are what every
// model call reads; a row here is the keyring the others wait in.
// A key or sign-in is in the credentials file under the row's random
// `secret_ref` (server/secrets.js). `api_key` and `credentials` stay empty,
// only so an older build can still open the file. `key_origin` is the
// non-secret half: the address the key was typed for. Timestamps are ISO, by
// JS.
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_connections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    base_url TEXT NOT NULL DEFAULT '',
    api_key TEXT NOT NULL DEFAULT '',
    key_origin TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    account TEXT NOT NULL DEFAULT '',
    credentials TEXT,
    plan_notice_seen INTEGER NOT NULL DEFAULT 0,
    tested_at TEXT,
    test_ok INTEGER,
    test_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    used_at TEXT,
    secret_ref TEXT NOT NULL DEFAULT ''
  );
`);
addColumnIfMissing('ai_connections', 'secret_ref', "TEXT NOT NULL DEFAULT ''");
// What a stored test result tested (`setupOf` in aiConnections.js): a verdict
// is shown only while the connection still has that address, model and key.
addColumnIfMissing('ai_connections', 'test_setup', 'TEXT');
// The topics of a stopped AI creation whose link pass never finished
// (routes/createProject.js): a JSON array of node ids, NULL when none. A
// continuation searches exactly those, never a topic that searched and found
// nothing. Bookkeeping of one run: no export carries it.
addColumnIfMissing('projects', 'creation_pending_links', 'TEXT DEFAULT NULL');
// Whether an AI creation of this project ran to the end (routes/createProject.js):
// 0 from the moment a run starts, 1 once a run completes. NULL = no run since
// this column came (a hand-made project, or a course created before it), read
// from the outline instead. A learner deleting parts of a finished course
// does not make it unfinished. Bookkeeping: no export carries it.
addColumnIfMissing('projects', 'creation_finished', 'INTEGER DEFAULT NULL');

// Which saved connections and models a job runs on, in the order they are
// tried (server/aiJobs.js). No rows for a job: it uses the connection in use
// and then the `backups` rows. `model` '' is the connection's own model,
// `effort` '' is automatic. A connection removed leaves its place EMPTY
// (NULL), never gone: a job whose own list is all removed connections must
// stop and say so, not quietly fall back to the main model and the backups,
// which may be the cloud the learner kept that job away from.
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_job_routes (
    id INTEGER PRIMARY KEY,
    job TEXT NOT NULL,
    position INTEGER NOT NULL,
    connection_id INTEGER REFERENCES ai_connections(id) ON DELETE SET NULL,
    model TEXT NOT NULL DEFAULT '',
    effort TEXT NOT NULL DEFAULT '',
    UNIQUE (job, position)
  );
`);

// The last time each job moved on to its next model, for the note on its row
// in Settings: when, which place and model failed, the kind of failure (a word
// from aiJobs.js and an HTTP status, never the message) and how many times
// since the list was last set. Metadata only, like the activity log.
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_job_fallbacks (
    job TEXT PRIMARY KEY,
    at TEXT NOT NULL,
    place INTEGER NOT NULL,
    model TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT '',
    status INTEGER,
    times INTEGER NOT NULL DEFAULT 1
  );
`);

// What an outside agent SAYS the learner answered (server/claims.js), sent over
// the MCP server (mcp/). Its own table on purpose, never a `mastery_evidence`
// row: some twenty readers count that table as answers the app saw — the gate's
// evidence count, the daily plan, completion, the day ledger, the fitted rates —
// and a claim is an answer the app did NOT see. A right claim changes nothing;
// a wrong one may lower the estimate (`mastery_before` → `mastery_after`).
// `source` names the door ('mcp'), `client` the agent harness as it named
// itself, both free text and display-only.
db.exec(`
  CREATE TABLE IF NOT EXISTS mastery_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL,
    source TEXT NOT NULL,
    correct INTEGER NOT NULL,
    question_type TEXT,
    client TEXT,
    mastery_before REAL,
    mastery_after REAL,
    evidence_mark INTEGER,
    created_at TEXT NOT NULL,
    FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_mastery_claims_node ON mastery_claims(node_id);
`);
// Updating an installed course from a newer file (server/courseUpdate.js).
// `course_base`: per author-owned field of each item the file installed, the
// hash of the value it held at the last install or update, and whether a person
// has edited it since (set only by the edit routes). `course_upstream`: which
// file the course was last synced from, and what the last update changed, so
// it can be taken back. Both hang on the project and go with it.
db.exec(`
  CREATE TABLE IF NOT EXISTS course_base (
    project_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    uuid TEXT NOT NULL,
    field TEXT NOT NULL,
    base_hash TEXT NOT NULL,
    edited INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (project_id, kind, uuid, field),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_course_base_item ON course_base(kind, uuid);
  CREATE TABLE IF NOT EXISTS course_upstream (
    project_id INTEGER PRIMARY KEY,
    exported_at TEXT,
    version TEXT,
    synced_at TEXT NOT NULL,
    undo TEXT,
    undo_at TEXT,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
  );
`);
// What a creation in phases read that its project does not hold, kept while the
// course is unfinished so a continued run asks with the same context
// (server/creationContext.js). `files` and `parts` are JSON.
db.exec(`
  CREATE TABLE IF NOT EXISTS creation_context (
    project_id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    goal TEXT NOT NULL,
    notes TEXT NOT NULL,
    size TEXT,
    phases INTEGER,
    files TEXT,
    parts TEXT,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
  );
`);
// `asked`: what the learner typed themselves, `goal` with none of the app's words.
addColumnIfMissing('creation_context', 'asked', 'TEXT');
// `evidence_mark`: the id of the topic's newest mastery_evidence row by its time
// when the claim arrived. A wrong claim lowers a topic once per mark (server/claims.js).
addColumnIfMissing('mastery_claims', 'evidence_mark', 'INTEGER');

// Answers that are NOT evidence (server/lessonPrompts.js), each in a table of
// its own for the same reason as `mastery_claims`: every reader of
// `mastery_evidence` counts it as answers the learner was taught for.
// `pre_questions`: a topic's round of questions asked BEFORE its first part,
// one row per topic; `items` is `[{ ref, correct }]`, refs only, never text.
// `explain_backs`: the learner's own account of a lesson part, the model's
// verdict on it and who marked it.
db.exec(`
  CREATE TABLE IF NOT EXISTS pre_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    asked INTEGER NOT NULL DEFAULT 0,
    answered INTEGER NOT NULL DEFAULT 0,
    correct INTEGER NOT NULL DEFAULT 0,
    items TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_pre_questions_node ON pre_questions(node_id);
  CREATE TABLE IF NOT EXISTS explain_backs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id INTEGER NOT NULL,
    part_index INTEGER NOT NULL,
    explanation TEXT NOT NULL,
    verdict TEXT NOT NULL,
    reason TEXT,
    generated_by TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_explain_backs_node ON explain_backs(node_id);
`);
// A weak or unclear explanation is questioned back: each marking is a row of
// its own, never rewritten. `question`: the one question this marking asked
// back (NULL: none); `follow_ups`: the turns before it, JSON
// `[{ question, answer, dont_know? }]` (`answer` NULL when the learner said
// they did not know), NULL on a first marking.
addColumnIfMissing('explain_backs', 'question', 'TEXT');
addColumnIfMissing('explain_backs', 'follow_ups', 'TEXT');
// A short course (server/shortCourses.js): where it was made from, as JSON
// `{ kind: page|pdf|video|file|topic, url?, host?, file?, title?, minutes? }`;
// NULL for every other course. Never the source's text, which is a document.
addColumnIfMissing('projects', 'made_from', 'TEXT DEFAULT NULL');
// The same, for a source Read staged before its course exists.
addColumnIfMissing('staged_documents', 'origin', 'TEXT DEFAULT NULL');
// The page or video a document's text was read from, so a passage of it can be
// opened where it lives (server/passageLinks.js). No row for a file. A table of
// this computer's own rather than a column of `documents`: a column would be
// sent to copies whose build refuses one it does not know (server/syncWire.js).
db.exec(`CREATE TABLE IF NOT EXISTS document_addresses (
    document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    url TEXT NOT NULL
)`);
// A mock exam drawn from the course's own questions (server/mockExams.js) is a
// question set in the past paper's tables, kept apart from any attempt at it:
// `source` 'course' (a draw) or 'paper' (a past paper); `pass_right` the real
// exam's pass line, set only when the draw copies an on-screen exam's length.
// A drawn part keeps the question as it was asked (`item`, key included, never
// sent before the mock is finished) and where it came from in the bank.
addColumnIfMissing('exam_papers', 'source', "TEXT NOT NULL DEFAULT 'paper'");
addColumnIfMissing('exam_papers', 'pass_right', 'INTEGER');
// A Dutch central exam's published N-term (server/mockExams.js gradeRuleFor);
// NULL on every other paper, whose grade is the straight line on its cover.
addColumnIfMissing('exam_papers', 'n_term', 'REAL');
addColumnIfMissing('exam_paper_parts', 'item', 'TEXT');
addColumnIfMissing('exam_paper_parts', 'quiz_id', 'INTEGER');
addColumnIfMissing('exam_paper_parts', 'question_index', 'INTEGER');
// An on-screen answer: what was answered, what it was when time ran out (the
// result is the in-time one), and "come back to this".
addColumnIfMissing('mock_part_scores', 'answer', 'TEXT');
addColumnIfMissing('mock_part_scores', 'in_time_answer', 'TEXT');
addColumnIfMissing('mock_part_scores', 'in_time_points', 'REAL');
addColumnIfMissing('mock_part_scores', 'later', 'INTEGER NOT NULL DEFAULT 0');
// How long the answer took, as the last save of it said (JSON `{ latencyMs, shownMs }`,
// server/answerLog.js reads it at the finish).
addColumnIfMissing('mock_part_scores', 'timing', 'TEXT');
// The real exam, described once per course: taken on screen (1) or on paper
// (0), NULL when not described; for an on-screen exam its length, minutes and
// the right answers it takes to pass. The date stays the course's deadline.
addColumnIfMissing('projects', 'exam_on_screen', 'INTEGER');
addColumnIfMissing('projects', 'exam_questions', 'INTEGER');
addColumnIfMissing('projects', 'exam_minutes', 'INTEGER');
addColumnIfMissing('projects', 'exam_pass', 'INTEGER');
// What an attempt id answered (a topic, a quiz, a question): the same id for
// another one is refused rather than answered with the first outcome
// (`recordOnce`, mastery.js). NULL on rows from before, which answer as before.
addColumnIfMissing('answer_attempts', 'subject', 'TEXT');
// The look back (server/lookBack.js): a course draw flagged as one, and the
// course's last "Not now" on its offer (ISO), which starts the clock again.
addColumnIfMissing('exam_papers', 'look_back', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('projects', 'look_back_skipped_at', 'TEXT DEFAULT NULL');
// A file the vault could not read keeps the key its reason was filled from and
// the values (JSON), so the reason reads in the learner's language on every
// later visit (routes/documents.js). NULL on older rows: they show the English.
addColumnIfMissing('documents', 'error_key', 'TEXT DEFAULT NULL');
addColumnIfMissing('documents', 'error_params', 'TEXT DEFAULT NULL');
// A review's FSRS-7 fast trace beside its slow one. The fast trace can stand far
// above any slow stability the card ever had, so an undo that restores it is
// checked against the trace it held before that review (server/scheduleBounds.js).
// NULL on rows from before, and on imported history.
addColumnIfMissing('review_log', 'stability_fast_before', 'REAL DEFAULT NULL');
addColumnIfMissing('review_log', 'stability_fast_after', 'REAL DEFAULT NULL');
// An imported review taken over from a card of a deleted deck when the deck was
// imported again (reviewLog.js): the card it came from. A purge of the card
// that took it hands it back (the trigger beside the soft-delete ones below),
// so Undo of that import leaves the deleted deck its history. A plain id, not
// a foreign key: the card it names may be purged first. NULL on every other row.
addColumnIfMissing('review_log', 'reclaimed_from', 'INTEGER DEFAULT NULL');
// The New course form's Size row (courseSize.js SIZE_CHOICES), kept so a
// continued creation writes its remaining phases at the size the learner
// asked for. NULL on courses from before the row, and on hand-made ones: Auto.
addColumnIfMissing('projects', 'size_choice', 'TEXT DEFAULT NULL');
// The parts of the learner's files their goal did not ask for, so the course
// does not teach them (creationStages.js planPhases): a JSON array of titles,
// shown beside the goal. NULL: nothing was left out.
addColumnIfMissing('projects', 'left_out', 'TEXT DEFAULT NULL');
// The parts of a learner's message they did not type themselves (text pasted
// or dropped into the composer, a screen's prefilled question, an answer
// tapped under the assistant's question), as a JSON array of those texts. Read
// by server/rememberLine.js only: a sentence offered for About you must come
// from words they typed. `[]`: all of it was typed. NULL: a row from before
// this column, or not the learner's; nothing in it counts as typed.
addColumnIfMissing('chat_messages', 'untyped', 'TEXT DEFAULT NULL');
// A topic's misses and right answers in time order, read per topic by the slip
// rule (fading.js SLIPPED_TOPIC) on every recall round and by recallOrder's
// "right since"; surface last, since the "right since" reads name none.
db.exec('CREATE INDEX IF NOT EXISTS idx_question_log_node_correct ON question_log(node_id, correct, asked_at, surface)');
// The Inbox is gone: a library that had one keeps that project as an ordinary
// course. Only the row that marked it is removed.
db.prepare("DELETE FROM settings WHERE key = 'inbox_project_id'").run();
// Remove the cached copy of the retired daily briefing.
db.prepare("DELETE FROM settings WHERE key = 'today_briefing'").run();

// A per-project setting names its project by uuid (`deck_new_per_day_<uuid>`):
// an integer id means a different project in another copy of the library. Rows
// still keyed by an id move to the uuid key; one that names no project is
// dropped; one whose project has no uuid yet stays for a later start. If the
// uuid key already exists the id key wins, as it was written later by an older
// build.
try {
  const project = db.prepare('SELECT uuid FROM projects WHERE id = ?');
  const keep = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const drop = db.prepare('DELETE FROM settings WHERE key = ?');
  const idKeyed = db.prepare('SELECT key, value FROM settings WHERE key GLOB ? AND key NOT GLOB ?');
  let rekeyed = 0;
  db.transaction(() => {
    for (const prefix of PROJECT_SETTING_PREFIXES) {
      const rows = idKeyed.all(`${prefix}[0-9]*`, `${prefix}*[^0-9]*`);
      for (const { key, value } of rows) {
        const row = project.get(Number(key.slice(prefix.length)));
        if (row && !row.uuid) continue;
        if (row) keep.run(prefix + row.uuid, value);
        drop.run(key);
        rekeyed++;
      }
    }
  })();
  if (rekeyed > 0) console.log(`[Migration] Keyed ${rekeyed} per-project setting(s) by project uuid`);
} catch (e) {
  console.error('[Migration] per-project setting keys (non-fatal):', e.message);
}

// The photos of a topic learned by sight (server/topicPhotos.js): one row per
// example the model named (a building, a species, a painting), in the order it
// named them. `status` is 'pending' until the search ran, then 'found' (the
// picture is `hash` in the media store, a `media_files` row of the course) or
// 'none'. The credit is the archive's own: `author`, `licence`, `licence_url`
// and `source_url` (the file's page) come from its answer, never from a model.
// `checked_by` names the model that looked at the photo and confirmed it shows
// the example (provenance JSON), NULL when none looked. Created before the uuid loop below, which gives it its uuid
// trigger and index.
db.exec(`
  CREATE TABLE IF NOT EXISTS node_photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid TEXT,
    node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    subject TEXT NOT NULL,
    search TEXT NOT NULL DEFAULT '',
    shows TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'found', 'none')),
    hash TEXT DEFAULT NULL,
    width INTEGER DEFAULT NULL,
    height INTEGER DEFAULT NULL,
    file_title TEXT DEFAULT NULL,
    author TEXT DEFAULT NULL,
    licence TEXT DEFAULT NULL,
    licence_url TEXT DEFAULT NULL,
    source_url TEXT DEFAULT NULL,
    checked_by TEXT DEFAULT NULL,
    generated_by TEXT DEFAULT NULL,
    created_at TEXT NOT NULL DEFAULT (${NOW_ISO})
  );
  CREATE INDEX IF NOT EXISTS idx_node_photos_node ON node_photos(node_id, position);
`);
// A card made from one of those photos (server/photoCards.js) names it by the
// photo's uuid: the card is made once per photo, and a course file leaves it
// out because the importing library makes it again from the photo. One card
// per photo, deleted ones included, is held by the index, not only by the code
// that reads before it writes.
addColumnIfMissing('flashcards', 'photo_uuid', 'TEXT DEFAULT NULL');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_flashcards_photo_once ON flashcards(photo_uuid) WHERE photo_uuid IS NOT NULL');
// A card that asks for one covered part of a picture (server/pictureCovers.js):
// `covers` is the whole drawing with the number this card asks, as JSON, and
// `cover_set` is the uuid the cards of one picture share (server/coverCards.js).
addColumnIfMissing('flashcards', 'covers', 'TEXT DEFAULT NULL');
addColumnIfMissing('flashcards', 'cover_set', 'TEXT DEFAULT NULL');
db.exec('CREATE INDEX IF NOT EXISTS idx_flashcards_cover_set ON flashcards(cover_set) WHERE cover_set IS NOT NULL');
// When the photo's card was made. The photo keeps it, so a card the learner
// deleted and then removed for good from Recently deleted is not made again.
addColumnIfMissing('node_photos', 'card_made_at', 'TEXT DEFAULT NULL');
// What the photo IS, in the words a learner names it by (a style, a species, a
// country's buildings), the same for every photo of that kind in the course:
// the practice round's options and the card's back (server/photoPractice.js).
// NULL = the photo is named by its topic's title, as before it was kept.
addColumnIfMissing('node_photos', 'answer', 'TEXT DEFAULT NULL');
// The marks a model that sees placed on the photo and a second look passed
// (server/photoMarks.js): JSON `[{ kind, at, label }]` in fractions of the
// photo (server/photoMarkShapes.js). NULL = not marked yet; `[]` = marked,
// nothing kept. `marked_by` names the models that placed and checked them
// (`{ placed, checked }`, provenance JSON), or a course file's claim.
addColumnIfMissing('node_photos', 'marks', 'TEXT DEFAULT NULL');
addColumnIfMissing('node_photos', 'marked_by', 'TEXT DEFAULT NULL');

// Every change to a card's schedule that is not a review: a report parking the
// card, the edit that unparks it, a schedule written directly, a rating taken
// back. The review log holds the reviews; together they are everything that
// moved a schedule, which a copy of the library needs in order to compute the
// same schedule from the same history. `schedule` is the fields written, as
// JSON; `review_uuid` names the review an undo took back. Created before the
// uuid loop below, which gives it its uuid trigger and index.
db.exec(`
  CREATE TABLE IF NOT EXISTS schedule_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid TEXT,
    card_id INTEGER NOT NULL REFERENCES flashcards(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    schedule TEXT DEFAULT NULL,
    review_uuid TEXT DEFAULT NULL,
    created_at TEXT NOT NULL DEFAULT (${NOW_ISO})
  );
  CREATE INDEX IF NOT EXISTS idx_schedule_events_card ON schedule_events(card_id, id);
`);

// The AI tasks a person started, kept while they are queued or running
// (server/taskStore.js; the queue itself lives in memory, server/tasks.js). A
// row still `queued` or `running` when the app starts belongs to a process
// that ended under it, and becomes `interrupted` until the learner dismisses
// it. Local bookkeeping: server/syncTables.js lists it under `device`, a class
// isSyncedTable() refuses, so no sync sends its rows, and no export reads it
// (only taskStore.js does); a copy of the whole file holds it like any table.
// `meta` is the task's public meta (what a screen reads to try it again),
// `origin` its closed-vocabulary origin, both JSON.
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_tasks (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    label TEXT,
    label_key TEXT,
    label_params TEXT,
    project_id INTEGER,
    node_id INTEGER,
    project_name TEXT,
    project_color TEXT,
    origin TEXT,
    meta TEXT,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'interrupted')),
    created_at TEXT NOT NULL,
    started_at TEXT,
    interrupted_at TEXT
  );
`);

// Instruments (server/instruments/): a small module a model wrote that makes
// practice items or a session brief, with its manifest. A version is immutable
// and named by its content (`version`, a sha256); a fix is a new row under the
// same `instrument_uuid`. Course content, synced with a uuid (the loop below
// gives it its trigger). `instrument_checks` keeps each check report against
// the version it checked: a cache, never synced, because a device runs the
// checks itself rather than trusting another's report.
db.exec(`
  CREATE TABLE IF NOT EXISTS instruments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid TEXT,
    instrument_uuid TEXT NOT NULL,
    version TEXT NOT NULL,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    node_id INTEGER REFERENCES nodes(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('item', 'session')),
    manifest TEXT NOT NULL,
    code TEXT NOT NULL,
    built_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (${NOW_ISO}),
    UNIQUE (project_id, version)
  );
  CREATE INDEX IF NOT EXISTS idx_instruments_instrument ON instruments(instrument_uuid);
  CREATE TABLE IF NOT EXISTS instrument_checks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    instrument_id INTEGER NOT NULL REFERENCES instruments(id) ON DELETE CASCADE,
    checked_at TEXT NOT NULL DEFAULT (${NOW_ISO}),
    passed INTEGER NOT NULL CHECK (passed IN (0, 1)),
    report TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_instrument_checks_instrument ON instrument_checks(instrument_id, id);
`);

// Every answer as the learner gave it (server/answerLog.js): one row per
// answer, written in the transaction of the evidence it explains, on every
// surface that writes evidence. History, synced by uuid (the loop below gives
// it its trigger). (surface, attempt_id, answer_index) names an answer, so a
// replayed submit writes nothing. `evidence_id` and `instrument_id` are plain
// columns: a report deletes an evidence row it empties and its Undo puts it
// back under the same id, and instruments are their own table. `voided_at` is
// set and cleared only by a report and its Undo. `help`: 0 none, 1 Explain
// first. `day` is the learner's day (studyToday). Surfaces and verdicts are
// checked by the writer, not by a CHECK, so a new surface needs no rebuild.
db.exec(`
  CREATE TABLE IF NOT EXISTS answer_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid TEXT,
    surface TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    answer_index INTEGER NOT NULL DEFAULT 0,
    node_id INTEGER REFERENCES nodes(id) ON DELETE CASCADE,
    item_ref TEXT,
    knobs TEXT,
    format TEXT,
    response TEXT,
    truncated INTEGER NOT NULL DEFAULT 0,
    verdict TEXT NOT NULL,
    measures TEXT,
    latency_ms INTEGER,
    shown_ms INTEGER,
    confidence REAL,
    help INTEGER NOT NULL DEFAULT 0,
    instrument_id INTEGER,
    facets TEXT,
    evidence_id INTEGER,
    voided_at TEXT,
    day TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (${NOW_ISO}),
    UNIQUE (surface, attempt_id, answer_index)
  );
  CREATE INDEX IF NOT EXISTS idx_answer_log_node ON answer_log(node_id, id);
  CREATE INDEX IF NOT EXISTS idx_answer_log_item ON answer_log(item_ref);
  CREATE INDEX IF NOT EXISTS idx_answer_log_surface ON answer_log(surface, created_at);
`);

// A portable uuid on every synced table (server/syncTables.js), after the
// first four above. Same pattern: a column, an AFTER INSERT trigger that gives
// a new row a random uuid, a UNIQUE index. Rows that predate the column are
// named from their content (deriveMissingUuids), so two copies of one library
// give the same old row the same uuid. Parents before children, in one
// transaction: a child's name is made from its parent's uuid.
try {
  let named = 0;
  db.transaction(() => {
    for (const table of UUID_TABLES) {
      if (FIRST_UUID_TABLES.includes(table)) continue;
      addColumnIfMissing(table, 'uuid', 'TEXT');
      const same = SYNC_TABLES[table].sameAs;
      if (same) {
        // Named by the row it belongs to (syncTables.js `sameAs`), new rows and old,
        // and renamed with it (a deleted topic gives its uuid back to a file: softDelete.js releaseUuid).
        const [col, parent] = same;
        const name = (row) => `(SELECT p.uuid FROM ${parent} p /* with deleted */ WHERE p.id = ${row}.${col})`;
        db.exec(`
          CREATE UNIQUE INDEX IF NOT EXISTS idx_${table}_uuid ON ${table}(uuid);
          CREATE TRIGGER IF NOT EXISTS ${table}_uuid_ai AFTER INSERT ON ${table}
          WHEN NEW.uuid IS NULL BEGIN
            UPDATE ${table} SET uuid = ${name('NEW')} WHERE rowid = NEW.rowid;
          END;
          CREATE TRIGGER IF NOT EXISTS ${table}_uuid_au AFTER UPDATE OF uuid ON ${parent}
          WHEN NEW.uuid IS NOT OLD.uuid BEGIN
            UPDATE ${table} SET uuid = NEW.uuid WHERE ${col} = NEW.id;
          END;
        `);
        named += db.prepare(`UPDATE ${table} SET uuid = ${name(table)} WHERE uuid IS NULL`).run().changes;
        continue;
      }
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_${table}_uuid ON ${table}(uuid);
        CREATE TRIGGER IF NOT EXISTS ${table}_uuid_ai AFTER INSERT ON ${table}
        WHEN NEW.uuid IS NULL BEGIN
          UPDATE ${table} SET uuid = ${UUID_SQL} WHERE rowid = NEW.rowid;
        END;
      `);
      named += deriveMissingUuids(db, table);
    }
  })();
  if (named > 0) console.log(`[Migration] Gave ${named} existing row(s) a portable uuid`);
} catch (e) {
  console.error('[Migration] portable uuids (non-fatal):', e.message);
}

// An answer taken out (an item report, a topic's answers rebuilt) passes its
// claims' mark to the topic's answer before it by time, the same one on every
// copy (ties by uuid; none left: 0, before every answer). A mark left pointing
// at a row number that is gone would name whichever row sits below it here,
// which differs between copies that got their rows in another order.
db.exec(`
    CREATE TRIGGER IF NOT EXISTS mastery_evidence_mark_ad AFTER DELETE ON mastery_evidence
    WHEN EXISTS (SELECT 1 FROM mastery_claims WHERE evidence_mark = OLD.id AND node_id = OLD.node_id)
    BEGIN
        UPDATE mastery_claims SET evidence_mark = COALESCE((
            SELECT e.id FROM mastery_evidence e
            WHERE e.node_id = OLD.node_id AND (julianday(e.created_at) < julianday(OLD.created_at)
                OR (julianday(e.created_at) = julianday(OLD.created_at) AND e.uuid < OLD.uuid))
            ORDER BY julianday(e.created_at) DESC, e.uuid DESC LIMIT 1), 0)
        WHERE evidence_mark = OLD.id AND node_id = OLD.node_id;
    END;
`);

// Soft delete (server/softDelete.js). A deleted course, topic, card, question
// bank or link stays in its table with `deleted_at` set, so its history keeps
// its parent and Restore has something to restore. `deleted_by` says why:
// NULL = the learner deleted this row; '<table>:<uuid>' = it went with that
// row; 'app' = the app replaced or withdrew it. Every read goes through the
// `live_<table>` view, which skips deleted rows (tools/soft-delete-gates.mjs
// fails on a read that does not). The views are `SELECT *`, which SQLite
// expands when a statement is prepared, so a column added later shows in them.
// A later migration that rebuilds one of these tables must DROP its view first
// (a rename refuses while a view names the table) and let this block make it
// again. Fatal on failure: with no views, no read in the app works.
db.transaction(() => {
  for (const table of CONTENT_TABLES) {
    addColumnIfMissing(table, 'deleted_at', 'TEXT DEFAULT NULL');
    addColumnIfMissing(table, 'deleted_by', 'TEXT DEFAULT NULL');
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_${table}_deleted ON ${table}(deleted_by) WHERE deleted_at IS NOT NULL;
      CREATE VIEW IF NOT EXISTS live_${table} AS SELECT * FROM ${table} WHERE deleted_at IS NULL;
    `);
  }
  // A file has no mark of its own: it is deleted while the course or topic it
  // is attached to is, and back when that comes back.
  db.exec(`
    CREATE VIEW IF NOT EXISTS live_documents AS SELECT * FROM documents d
      WHERE NOT EXISTS (SELECT 1 FROM nodes n WHERE n.id = d.node_id AND n.deleted_at IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = d.project_id AND p.deleted_at IS NOT NULL);
  `);
  // Nothing new goes under a deleted row: a card written by a job that ends
  // after its topic was deleted would be live with no live parent, and no
  // Restore would know it. A row that arrives already deleted is allowed. The
  // message is what a job that ran into this reports.
  for (const table of ['resources', 'flashcards', 'quizzes']) {
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS ${table}_parent_live BEFORE INSERT ON ${table}
        WHEN NEW.deleted_at IS NULL AND EXISTS (SELECT 1 FROM nodes WHERE id = NEW.node_id AND deleted_at IS NOT NULL)
        BEGIN SELECT RAISE(ABORT, 'The topic this belongs to was deleted.'); END;
    `);
  }
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS nodes_parent_live BEFORE INSERT ON nodes
      WHEN NEW.deleted_at IS NULL AND (
        EXISTS (SELECT 1 FROM nodes WHERE id = NEW.parent_id AND deleted_at IS NOT NULL)
        OR EXISTS (SELECT 1 FROM projects WHERE id = NEW.project_id AND deleted_at IS NOT NULL))
      BEGIN SELECT RAISE(ABORT, 'The topic or course this belongs to was deleted.'); END;
  `);
  // A card removed for good gives the imported reviews it took over back to
  // the card they came from, while that one is still kept (deleted, so it can
  // be restored). Before the delete, so its cascade no longer reaches them;
  // the cascade from a purged topic or course fires it too.
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS flashcards_reclaimed_reviews_back BEFORE DELETE ON flashcards
    BEGIN
      UPDATE review_log SET card_id = reclaimed_from, reclaimed_from = NULL
        WHERE card_id = OLD.id AND reclaimed_from IS NOT NULL AND reclaimed_from <> OLD.id
          AND EXISTS (SELECT 1 FROM flashcards f WHERE f.id = review_log.reclaimed_from);
    END;
  `);
})();

// A lesson part with no stamp of the topic it was written from (one moved in
// from before the stamp, or written by a tool that leaves it off) is stamped
// with the topic as it is now: later than it was written, so an edit after
// this can only be an edit after the part was written (server/topicSource.js).
// A deleted topic's parts are stamped when it is restored. After the views,
// which the fingerprint reads.
try {
  stampUnstampedLessons(db);
} catch (e) {
  console.error('[Migration] stamping lessons with their topic (non-fatal):', e.message);
}

// A course written in one call (server/shortCourses.js) is finished once its
// topics are written, and `writeCourse` writes `creation_finished` 1 with them
// (server/creationState.js). An older one still has NULL, which is read from
// its outline as a stopped run's empty phases.
// So older ones with topics are marked finished here, after every column above
// exists and before anything reads the flag (routes/createProject.js). One
// whose call failed has no topics and stays NULL, keeping its Retry. Topics in
// Recently deleted count: a restored course must come back finished.
// Idempotent.
try {
  const marked = db.prepare(`
    UPDATE projects SET creation_finished = 1
    WHERE creation_finished IS NULL AND made_from IS NOT NULL
      AND EXISTS (SELECT 1 FROM nodes n WHERE n.project_id = projects.id AND n.is_note = 0)
  `).run().changes;
  if (marked > 0) console.log(`[Migration] Marked ${marked} course(s) written in one call as finished`);
} catch (e) {
  console.error(`[Migration] Marking courses written in one call as finished failed (${e.code || 'error'}): ${e.message}`);
}

// The day's counters (IN_DAY, server/studyDay.js) compare julianday(col),
// because these columns hold two timestamp shapes. A function of a column
// cannot use the column's own index; an index on the same expression serves
// the compare as written, so a counter on /api/today and /api/feed reads the
// day's rows, not its whole table. flashcards' created_at serves the pace's
// earliest card (MIN(julianday(created_at)), server/pace.js) the same way. A
// new IN_DAY column gets its line here (tools/day-index-gates.mjs fails until
// it does). Not fatal: without an index the counts are the same, only slower,
// and the next start tries again.
try {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_flashcards_reviewed_day ON flashcards(julianday(last_reviewed));
    CREATE INDEX IF NOT EXISTS idx_flashcards_created_day ON flashcards(julianday(created_at));
    CREATE INDEX IF NOT EXISTS idx_review_log_reviewed_day ON review_log(julianday(reviewed_at));
    CREATE INDEX IF NOT EXISTS idx_nodes_completed_day ON nodes(julianday(completed_at));
    CREATE INDEX IF NOT EXISTS idx_mastery_evidence_created_day ON mastery_evidence(julianday(created_at));
    CREATE INDEX IF NOT EXISTS idx_feed_items_consumed_day ON feed_items(julianday(consumed_at));
    CREATE INDEX IF NOT EXISTS idx_quiz_attempts_created_day ON quiz_attempts(julianday(created_at));
  `);
} catch (e) {
  console.error(`[Migration] Indexing the day's counters failed (${e.code || 'error'}): ${e.message}`);
}

// The schema is now current for this build. Recorded LAST, after every CREATE
// TABLE, every `addColumnIfMissing` and every table rebuild above — a stamp
// written earlier would mark the database as migrated by a run that then threw
// halfway, and the next start would skip both the migration and its snapshot.
// With the version go the code that migrated and the schema it left
// (schemaGuard.js): the next start compares them to know whether it will
// change anything, whatever the version says.
try {
  const stamp = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  db.transaction(() => {
    const v = currentAppVersion();
    if (v) stamp.run('app_version', v);
    // Whose schema this is: the version that last changed it, or this one when
    // an update went back to it (`refuseNewerLibrary` let it open).
    const was = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
    const schema = schemaFingerprint(db), from = was('schema_version');
    if (v && (!from || was('schema_fingerprint') !== schema || fromNewerVersion({ schemaVersion: from, version: v, wentBackFrom: '' }))) stamp.run('schema_version', v);
    stamp.run('schema_fingerprint', schema);
    if (MIGRATION_CODE) stamp.run('schema_code', MIGRATION_CODE);
    else db.prepare("DELETE FROM settings WHERE key = 'schema_code'").run();
    // The attempt finished: its copy is no longer the one to keep on a retry.
    db.prepare("DELETE FROM settings WHERE key = 'migration_attempt'").run();
  })();
} catch (e) {
  // Not fatal: the library is migrated. Without the stamp the next start only
  // takes one more copy than it needed.
  console.error(`[DB] Could not record the version and schema this start left (${e.code || 'error'}): ${e.message}`);
}

// The change triggers lifted before the migrations go back, made from the
// tables as they are now (a column a migration added is in them). Last, so no
// schema step above records. If this fails the library records nothing until
// a start succeeds, and that start marks every table for a compare.
try {
  restoreChangeTriggers(db);
} catch (e) {
  console.error(`[Sync] Could not put the change triggers back (${e.code || 'error'}): ${e.message}`);
}
bootMark('schema');

/** The file this process opened — for the desktop status panel and the logs. */
export const DB_PATH = DB_FILE;

/**
 * Close cleanly on desktop quit: a TRUNCATE checkpoint folds the WAL into the
 * main file, so a copy of the .db afterwards is complete. Every failure is
 * swallowed; a close that throws must not keep a stopping process alive.
 */
export function closeDatabase() {
  try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* best effort */ }
  try { db.close(); } catch { /* already closed */ }
}

export default db;
