// tools/lib/syncSim.mjs — copies of one library that edit apart and sync with
// one master in random order, and must end the same.
//
// Every copy is an in-memory library made from one template the app's own
// start built (`bootTemplate`). The master is a copy too, edited by "the site"
// like any other. A seed decides everything: which copy does what, the clocks
// (each desktop's runs minutes or hours off the master's, either way, and now
// and then more than a day ahead), the faults (a push whose answer is lost, a
// master that falls over before it commits, a round cut between pull pages or
// while it writes), and a master restored from a backup taken earlier.
//
// The moves are the app's own writes, as SQL: new courses, topics, cards and
// links; edits of their text; topics moved in the tree (two copies moving two
// topics under each other is the loop case); progress; deletes to the bin,
// Restore, and removal for good (which cascades); ratings and their undo;
// library settings, a course's own setting among them; study time; a card
// picture or an original added with its file; and a delete racing a new card
// under the same topic on another copy.
//
// After the steps, every desktop syncs until nothing moves, and then:
//   - every copy holds exactly the master's rows, column by column on the wire;
//   - no change line and no inbox row is left anywhere;
//   - each copy is whole: foreign keys hold, no live row under a deleted one,
//     no topic under itself;
//   - no row any copy made is gone unseen: it is on the master, or a copy kept
//     it (`sync_kept`), or a delete for good removed it;
//   - study time is what was measured: a row holds every stretch its copy added
//     to it, once, and none is on a "kept" list;
//   - every file a row names is on the master and on every copy, byte for byte
//     under its name (a file round follows each round, server/syncFiles.js).
//
// The edits a sync judges are timed by the copy's own clock: each move's
// change lines are stamped with it after the move, as the change triggers
// would stamp them on that computer.

import Database from 'better-sqlite3';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const B = new URL('../../server/', import.meta.url).href;

// A library made by the app's own start, in its own process.
if (process.argv[1] && resolve(process.argv[1]) === SELF && process.argv[2] === '--boot-only') {
    process.env.DB_PATH = process.argv[3];
    process.env.VAULT_ROOT = process.argv[4];
    process.env.SECRETS_PATH = `${process.argv[3]}.secrets.json`;
    const { default: bootDb } = await import(B + 'database.js');
    bootDb.close();
    process.exit(0);
}

const { enableSync } = await import(B + 'syncChanges.js');
const { enableMaster, masterHello, masterPull, masterPush, TAKES } = await import(B + 'syncMaster.js');
const { syncRound } = await import(B + 'syncDevice.js');
const { FILE_HOLDERS, RECHECK_EVERY_MS, fileRound, masterFileGet, masterFilePut, masterFiles, namedFiles } = await import(B + 'syncFiles.js');
const { freeUnnamed, unnamedFiles } = await import(B + 'syncFreed.js');
const { WIRE_TABLES, encodeTable, wireContext } = await import(B + 'syncWire.js');
const { PROJECT_SETTING_PREFIXES } = await import(B + 'settingsSchema.js');
const { derivedUuid } = await import(B + 'syncTables.js');
const { claimStep, foldObservation, practiceCeiling, ratesOf, replayEvidence } = await import(B + 'masteryFold.js');

// ---- a topic's estimate, as the app writes it (mastery.js, claims.js) ----------------------
// Default rates and guess floors: no copy here has fitted rates or a format.

const RATES = ratesOf(null);
const CAP = practiceCeiling(0.85);
/** SQLite's CURRENT_TIMESTAMP form of a copy's clock, as mastery.js stamps a row. */
const stampOf = (c) => c.iso().replace('T', ' ').slice(0, 19);
/** mastery.js getNodeMastery: the topic's row, made empty when there is none. */
function estimateOf(c, nodeId) {
    let rec = c.one('SELECT * FROM node_mastery WHERE node_id = ?', nodeId);
    if (!rec) {
        c.run('INSERT INTO node_mastery (node_id, mastery_score, created_at, last_updated) VALUES (?, 0.0, ?, ?)', nodeId, stampOf(c), stampOf(c));
        rec = c.one('SELECT * FROM node_mastery WHERE node_id = ?', nodeId);
    }
    return rec;
}

/** mastery.js applyAttempt on copy `c`: the evidence row, and the topic's estimate folded here. Returns the row's uuid. */
export function answerHere(c, nodeId, score, total, uuid = c.sim.rng.uuid()) {
    const rec = estimateOf(c, nodeId);
    c.run(`INSERT INTO mastery_evidence (uuid, node_id, evidence_type, score, total, created_at) VALUES (?, ?, 'quiz', ?, ?, ?)`,
        uuid, nodeId, score, total, stampOf(c));
    const f = foldObservation(rec, score, total, RATES);
    c.run('UPDATE node_mastery SET mastery_score = ?, total_attempts = ?, correct_attempts = ?, last_updated = ? WHERE node_id = ?',
        f.mastery_score, f.total_attempts, f.correct_attempts, stampOf(c), nodeId);
    return uuid;
}

/**
 * cardEvidence.js recordCardEvidence on copy `c`: one observation over the
 * ratings `reviews` (review_log uuids here), right where the rating is not
 * Again, folded here. Returns the row's uuid.
 */
export function cardsHere(c, nodeId, reviews, uuid = c.sim.rng.uuid()) {
    const rec = estimateOf(c, nodeId);
    const score = reviews.filter(r => c.one('SELECT rating FROM review_log WHERE uuid = ?', r).rating >= 2).length;
    c.run(`INSERT INTO mastery_evidence (uuid, node_id, evidence_type, score, total, metadata, created_at) VALUES (?, ?, 'flashcard', ?, ?, ?, ?)`,
        uuid, nodeId, score, reviews.length, JSON.stringify({ source: 'review', reviews }), stampOf(c));
    const f = foldObservation(rec, score, reviews.length, RATES);
    c.run('UPDATE node_mastery SET mastery_score = ?, total_attempts = ?, correct_attempts = ?, last_updated = ? WHERE node_id = ?',
        f.mastery_score, f.total_attempts, f.correct_attempts, stampOf(c), nodeId);
    return uuid;
}

/** claims.js recordClaim on copy `c`: the step here and the claim row. Returns the row's uuid. */
export function claimHere(c, nodeId, correct, uuid = c.sim.rng.uuid()) {
    if (correct) estimateOf(c, nodeId);
    const rec = c.one('SELECT * FROM node_mastery WHERE node_id = ?', nodeId);
    const mark = c.one('SELECT id FROM mastery_evidence WHERE node_id = ? ORDER BY julianday(created_at) DESC, id DESC LIMIT 1', nodeId)?.id ?? 0;
    const before = rec ? Number(rec.mastery_score) || 0 : null;
    const last = c.one(`SELECT mastery_after FROM mastery_claims WHERE node_id = ? AND evidence_mark = ? AND mastery_after < mastery_before
        ORDER BY id DESC LIMIT 1`, nodeId, mark);
    const { after } = claimStep({
        before, correct, p_G: undefined, cap: CAP, held: !!last, lastLowered: last ? Number(last.mastery_after) : null,
        seed: rec ? Math.max(Number(rec.transferred_prior) || 0, Number(rec.placement_prior) || 0) : 0,
    }, RATES);
    if (rec && after !== before) c.run('UPDATE node_mastery SET mastery_score = ? WHERE node_id = ?', after, nodeId);
    c.run(`INSERT INTO mastery_claims (uuid, node_id, source, correct, mastery_before, mastery_after, evidence_mark, created_at)
        VALUES (?, ?, 'mcp', ?, ?, ?, ?, ?)`, uuid, nodeId, correct ? 1 : 0, before, after, mark, c.iso());
    return uuid;
}

/** mastery.js rescoreNode on copy `c`: the topic replayed from its seed, its counters moved by the change. */
export function rebuildHere(c, nodeId, score, total) {
    const rec = estimateOf(c, nodeId);
    const rows = c.all(`SELECT score, total FROM mastery_evidence WHERE node_id = ? AND evidence_type != 'placement'
        ORDER BY julianday(created_at), id`, nodeId);
    const p = replayEvidence(rows, Math.max(rec.transferred_prior ?? 0, rec.placement_prior ?? 0), RATES);
    c.run(`UPDATE node_mastery SET mastery_score = ?, total_attempts = MAX(0, total_attempts + ?), correct_attempts = MAX(0, correct_attempts + ?)
        WHERE node_id = ?`, p, total, score, nodeId);
}

/** mastery.js standingClaimLift on copy `c`. */
function standingLiftHere(c, nodeId, current) {
    const last = c.one(`SELECT mastery_before, mastery_after FROM mastery_claims
        WHERE node_id = ? AND mastery_after <> mastery_before ORDER BY id DESC LIMIT 1`, nodeId);
    if (!last || !(Number(last.mastery_after) > Number(last.mastery_before))) return 0;
    return Math.abs(Number(current) - Number(last.mastery_after)) < 1e-9 ? Number(last.mastery_after) : 0;
}

const SEED_KINDS = {
    placement: ['placement_prior', 'placement_sources', 'placement_at'],
    transfer: ['transferred_prior', 'transfer_sources', 'transfer_at'],
};

/** mastery.js applySeededPrior on copy `c`, of `kind`: written only while the topic is unmeasured here. */
export function seedHere(c, nodeId, prior, kind = 'placement') {
    const rec = estimateOf(c, nodeId);
    if ((rec.total_attempts || 0) > 0) return false;
    const [colPrior, colSources, colAt] = SEED_KINDS[kind];
    const value = prior > 0 ? prior : null;
    // A withdrawal keeps its time; an empty kind left empty keeps its column.
    // To the millisecond, as mastery.js stamps it (NOW_ISO).
    const at = value != null || rec[colPrior] != null ? c.iso() : rec[colAt];
    c.run(`UPDATE node_mastery SET ${colPrior} = ?, ${colSources} = ?, ${colAt} = ? WHERE node_id = ?`,
        value, value == null ? null : '[]', at, nodeId);
    const after = c.one('SELECT transferred_prior, placement_prior FROM node_mastery WHERE node_id = ?', nodeId);
    const score = Math.max(after.transferred_prior ?? 0, after.placement_prior ?? 0,
        value == null ? 0 : standingLiftHere(c, nodeId, rec.mastery_score));
    c.run('UPDATE node_mastery SET mastery_score = ?, last_updated = ? WHERE node_id = ?', score, stampOf(c), nodeId);
    return true;
}

/** Run the app's start on `file` (made empty, or migrated), in a child process. */
export function bootLibrary(file, vault = `${file}.vault`) {
    const r = spawnSync(process.execPath, [SELF, '--boot-only', file, vault], { encoding: 'utf8' });
    if (r.error) throw new Error(`could not start the app to make a library: ${r.error.message}`);
    if (r.status !== 0) throw new Error(`could not make a library: ${String(r.stderr ?? '').slice(0, 2000)}`);
}

/** An empty library as the app's start makes it, serialized. */
export function bootTemplate() {
    const dir = mkdtempSync(join(tmpdir(), 'sync-sim-gates-'));
    try {
        const file = join(dir, 'template.db');
        bootLibrary(file, join(dir, 'vault'));
        const conn = new Database(file);
        // An in-memory copy cannot open a write-ahead log.
        conn.pragma('journal_mode = DELETE');
        const buf = conn.serialize();
        conn.close();
        return buf;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

// ---- the seed ------------------------------------------------------------------------

/** mulberry32: a small seeded generator, the same on every machine. */
export function rngOf(seed) {
    let a = seed >>> 0;
    const next = () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const r = {
        next,
        int: (n) => Math.floor(next() * n),
        chance: (p) => next() < p,
        pick: (list) => list[Math.floor(next() * list.length)],
        uuid() {
            const h = Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(next() * 16)]).join('');
            return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[Math.floor(next() * 4)]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
        },
    };
    return r;
}

export const EPOCH = Date.parse('2026-12-01T09:00:00.000Z');
export const HOUR = 3_600_000;
export const isoOf = (ms) => new Date(ms).toISOString();

/** A thrown fault: a round cut short on purpose. */
export class Fault extends Error {}

// ---- a copy ---------------------------------------------------------------------------

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** A blob store in memory, with the surface syncFiles.js uses (blobStore.js). */
export class MemoryStore {
    constructor(files = new Map()) { this.files = files; this.parts = new Map(); }
    clone() { return new MemoryStore(new Map(this.files)); }
    put(buf) { const hash = sha256(buf); if (!this.files.has(hash)) this.files.set(hash, Buffer.from(buf)); return { hash, size: buf.length }; }
    exists(hash) { return this.files.has(hash); }
    remove(hash) { this.files.delete(hash); return true; }
    size(hash) { return this.files.get(hash)?.length ?? null; }
    readBuffer(hash) { return this.files.get(hash); }
    readRange(hash, offset, length) { return this.files.get(hash).subarray(offset, offset + length); }
    partSize(hash) { return this.parts.get(hash)?.length ?? 0; }
    appendPart(hash, buf) { this.parts.set(hash, Buffer.concat([this.parts.get(hash) ?? Buffer.alloc(0), buf])); }
    readPartRange(hash, offset, length) { return (this.parts.get(hash) ?? Buffer.alloc(0)).subarray(offset, offset + length); }
    adoptPart(hash) { if (!this.parts.has(hash)) return false; if (!this.files.has(hash)) this.files.set(hash, this.parts.get(hash)); this.parts.delete(hash); return true; }
    dropPart(hash) { this.parts.delete(hash); }
}

export class Copy {
    constructor(sim, name, buf, { offset = 0, master = false } = {}) {
        this.sim = sim;
        this.name = name;
        this.offset = offset;
        this.db = new Database(buf);
        this.db.pragma('foreign_keys = ON');
        if (master) enableMaster(this.db, { now: sim.now });
        else enableSync(this.db);
        this.device = sim.rng.uuid();
        this.db.prepare("UPDATE sync_meta SET value = ? WHERE name = 'device'").run(this.device);
        this.stores = { vault: new MemoryStore(), media: new MemoryStore() };
    }

    time() { return this.sim.now + this.offset; }
    iso() { return isoOf(this.time()); }

    /**
     * Run a move in one transaction, then stamp every line it wrote with this
     * copy's clock, and note the rows it removed for good.
     */
    stamp(fn) {
        const db = this.db;
        const lines = () => db.prepare('SELECT tbl, row_key, grp, changed_at FROM sync_changes').all();
        const before = new Map(lines().map(l => [`${l.tbl}|${l.row_key}|${l.grp}`, l.changed_at]));
        const out = db.transaction(fn)();
        const set = db.prepare('UPDATE sync_changes SET changed_at = ? WHERE tbl = ? AND row_key = ? AND grp = ?');
        const at = this.iso();
        const did = [];
        for (const l of lines()) {
            if (before.get(`${l.tbl}|${l.row_key}|${l.grp}`) === l.changed_at) continue;
            set.run(at, l.tbl, l.row_key, l.grp);
            did.push(`${l.tbl} ${l.row_key.slice(0, 8)} ${l.grp}`);
            if (l.grp === 'gone') this.sim.goneEver.add(l.row_key);
        }
        this.sim.did = did.join(', ');
        return out;
    }

    all(sql, ...args) { return this.db.prepare(sql).all(...args); }
    one(sql, ...args) { return this.db.prepare(sql).get(...args); }
    run(sql, ...args) { return this.db.prepare(sql).run(...args); }
    pick(sql, ...args) {
        const rows = this.all(sql, ...args);
        return rows.length ? this.sim.rng.pick(rows) : null;
    }
    made(table, uuid) { this.sim.created.set(uuid, { table, copy: this.name, step: this.sim.step }); return uuid; }
}

// ---- the moves ----------------------------------------------------------------------------

const word = (rng) => rng.pick(['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta']) + rng.int(1000);
const argsFor = (where, id) => Array((where.match(/\?/g) || []).length).fill(id);

/** softDelete.js softDelete(), as SQL on one copy. */
export function softDeleteRow(c, table, id) {
    const row = c.one(`SELECT * FROM ${table} WHERE id = ?`, id);
    if (!row || row.deleted_at) return 0;
    const at = c.iso();
    c.run(`UPDATE ${table} SET deleted_at = ?, deleted_by = NULL WHERE id = ?`, at, id);
    for (const [t, where] of TAKES[table]) {
        c.run(`UPDATE ${t} SET deleted_at = ?, deleted_by = ? WHERE deleted_at IS NULL AND ${where}`, at, `${table}:${row.uuid}`, ...argsFor(where, id));
    }
    return 1;
}

/** softDelete.js restore(), as SQL. */
export function restoreRow(c, table, id) {
    const row = c.one(`SELECT * FROM ${table} WHERE id = ?`, id);
    c.run(`UPDATE ${table} SET deleted_at = NULL, deleted_by = NULL WHERE id = ?`, id);
    for (const t of ['projects', 'nodes', 'resources', 'flashcards', 'quizzes']) {
        c.run(`UPDATE ${t} SET deleted_at = NULL, deleted_by = NULL WHERE deleted_by = ? AND deleted_at IS NOT NULL`, `${table}:${row.uuid}`);
    }
}

/** softDelete.js purge(), as SQL: the row and its cascade, and a course's own settings. */
export function purgeRow(c, table, id) {
    const row = c.one(`SELECT uuid FROM ${table} WHERE id = ?`, id);
    if (table === 'projects') for (const p of PROJECT_SETTING_PREFIXES) c.run('DELETE FROM settings WHERE key = ?', p + row.uuid);
    c.run(`DELETE FROM ${table} WHERE id = ?`, id);
}

const PARENT_LIVE = {
    nodes: `(n.parent_id IS NULL OR EXISTS (SELECT 1 FROM nodes p WHERE p.id = n.parent_id AND p.deleted_at IS NULL))
            AND EXISTS (SELECT 1 FROM projects p WHERE p.id = n.project_id AND p.deleted_at IS NULL)`,
    flashcards: 'EXISTS (SELECT 1 FROM nodes p WHERE p.id = n.node_id AND p.deleted_at IS NULL)',
    resources: 'EXISTS (SELECT 1 FROM nodes p WHERE p.id = n.node_id AND p.deleted_at IS NULL)',
    projects: '1',
};

export const MOVES = {
    newCourse(c) {
        if (c.one('SELECT COUNT(*) AS n FROM projects WHERE deleted_at IS NULL').n >= 3) return false;
        const at = c.iso();
        c.run("INSERT INTO projects (uuid, name, created_at, updated_at, status) VALUES (?, ?, ?, ?, 'active')",
            c.made('projects', c.sim.rng.uuid()), `Course ${word(c.sim.rng)}`, at, at);
        return true;
    },
    newTopic(c) {
        const p = c.pick('SELECT id FROM projects WHERE deleted_at IS NULL ORDER BY uuid');
        if (!p) return false;
        if (c.one('SELECT COUNT(*) AS n FROM nodes WHERE project_id = ?', p.id).n >= 8) return false;
        const parent = c.sim.rng.chance(0.6) ? c.pick('SELECT id FROM nodes WHERE project_id = ? AND deleted_at IS NULL ORDER BY uuid', p.id) : null;
        const at = c.iso();
        c.run('INSERT INTO nodes (uuid, project_id, parent_id, title, notes, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            c.made('nodes', c.sim.rng.uuid()), p.id, parent?.id ?? null, `Topic ${word(c.sim.rng)}`, `Notes ${word(c.sim.rng)}`, c.sim.rng.int(10), at, at);
        return true;
    },
    newCard(c) {
        const n = c.pick('SELECT id FROM nodes WHERE deleted_at IS NULL ORDER BY uuid');
        if (!n) return false;
        c.run('INSERT INTO flashcards (uuid, node_id, front, back, created_at) VALUES (?, ?, ?, ?, ?)',
            c.made('flashcards', c.sim.rng.uuid()), n.id, `Front ${word(c.sim.rng)}`, `Back ${word(c.sim.rng)}`, c.iso());
        return true;
    },
    newPicture(c) {
        const n = c.pick('SELECT id, project_id FROM nodes WHERE deleted_at IS NULL ORDER BY uuid');
        if (!n) return false;
        const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 40 + c.sim.rng.int(200) }, () => c.sim.rng.int(256))]);
        const { hash, size } = c.stores.media.put(bytes);
        c.run("INSERT INTO media_files (uuid, project_id, hash, filename, mime, kind, size, created_at) VALUES (?, ?, ?, ?, 'image/jpeg', 'image', ?, ?)",
            c.made('media_files', c.sim.rng.uuid()), n.project_id, hash, `${word(c.sim.rng)}.jpg`, size, c.iso());
        return true;
    },
    newOriginal(c) {
        const n = c.pick('SELECT id, project_id FROM nodes WHERE deleted_at IS NULL ORDER BY uuid');
        if (!n) return false;
        // Often a file somebody added before, here or on another copy: one file, several rows.
        const again = c.sim.rng.chance(0.5);
        const { hash, size } = c.stores.vault.put(Buffer.from(again ? `%PDF-1.7\nthe syllabus ${c.sim.rng.int(3)}` : `%PDF-1.7\n${word(c.sim.rng)} ${c.sim.rng.int(1e9)}`));
        c.run("INSERT INTO documents (uuid, node_id, project_id, title, content, file_type, file_hash, file_size, status, created_at) VALUES (?, ?, ?, ?, 'text', 'pdf', ?, ?, 'ready', ?)",
            c.made('documents', c.sim.rng.uuid()), n.id, n.project_id, `Notes ${word(c.sim.rng)}`, hash, size, c.iso());
        return true;
    },
    newLink(c) {
        const n = c.pick('SELECT id FROM nodes WHERE deleted_at IS NULL ORDER BY uuid');
        if (!n) return false;
        c.run('INSERT INTO resources (uuid, node_id, title, url) VALUES (?, ?, ?, ?)',
            c.made('resources', c.sim.rng.uuid()), n.id, `Link ${word(c.sim.rng)}`, `https://example.org/${word(c.sim.rng)}`);
        return true;
    },
    editCourse(c) {
        const p = c.pick('SELECT id FROM projects WHERE deleted_at IS NULL ORDER BY uuid');
        if (!p) return false;
        c.run('UPDATE projects SET name = ?, description = ?, updated_at = ? WHERE id = ?', `Course ${word(c.sim.rng)}`, `About ${word(c.sim.rng)}`, c.iso(), p.id);
        return true;
    },
    editTopic(c) {
        const n = c.pick('SELECT id FROM nodes WHERE deleted_at IS NULL ORDER BY uuid');
        if (!n) return false;
        c.run('UPDATE nodes SET title = ?, notes = ?, updated_at = ? WHERE id = ?', `Topic ${word(c.sim.rng)}`, `Notes ${word(c.sim.rng)} `.repeat(1 + c.sim.rng.int(40)), c.iso(), n.id);
        return true;
    },
    editCard(c) {
        const f = c.pick('SELECT id FROM flashcards WHERE deleted_at IS NULL ORDER BY uuid');
        if (!f) return false;
        c.run('UPDATE flashcards SET front = ?, back = ? WHERE id = ?', `Front ${word(c.sim.rng)}`, `Back ${word(c.sim.rng)}`, f.id);
        return true;
    },
    progress(c) {
        const n = c.pick('SELECT id FROM nodes WHERE deleted_at IS NULL ORDER BY uuid');
        if (!n) return false;
        const done = c.sim.rng.chance(0.5);
        c.run('UPDATE nodes SET status = ?, completed_at = ? WHERE id = ?', done ? 'completed' : 'in_progress', done ? c.iso() : null, n.id);
        return true;
    },
    moveTopic(c) {
        const x = c.pick('SELECT id, project_id FROM nodes WHERE deleted_at IS NULL ORDER BY uuid');
        if (!x) return false;
        // The app never moves a topic under itself here; two copies can between them.
        const under = new Set(c.all(`WITH RECURSIVE sub(id) AS (SELECT ? UNION SELECT n.id FROM nodes n JOIN sub ON n.parent_id = sub.id)
            SELECT id FROM sub`, x.id).map(r => r.id));
        const targets = c.all('SELECT id FROM nodes WHERE project_id = ? AND deleted_at IS NULL ORDER BY uuid', x.project_id).filter(r => !under.has(r.id));
        const to = c.sim.rng.chance(0.2) || !targets.length ? null : c.sim.rng.pick(targets).id;
        c.run('UPDATE nodes SET parent_id = ?, position = ?, updated_at = ? WHERE id = ?', to, c.sim.rng.int(10), c.iso(), x.id);
        return true;
    },
    moveCard(c) {
        const f = c.pick('SELECT id FROM flashcards WHERE deleted_at IS NULL ORDER BY uuid');
        const n = c.pick('SELECT id FROM nodes WHERE deleted_at IS NULL ORDER BY uuid');
        if (!f || !n) return false;
        c.run('UPDATE flashcards SET node_id = ? WHERE id = ?', n.id, f.id);
        return true;
    },
    softDelete(c) {
        const table = c.sim.rng.pick(['nodes', 'nodes', 'flashcards', 'resources', 'projects']);
        const r = c.pick(`SELECT n.id FROM ${table} n WHERE n.deleted_at IS NULL AND ${PARENT_LIVE[table]} ORDER BY n.uuid`);
        if (!r) return false;
        return softDeleteRow(c, table, r.id) > 0;
    },
    restore(c) {
        const table = c.sim.rng.pick(['nodes', 'flashcards', 'resources', 'projects']);
        const r = c.pick(`SELECT n.id FROM ${table} n WHERE n.deleted_at IS NOT NULL AND n.deleted_by IS NULL AND ${PARENT_LIVE[table]} ORDER BY n.uuid`);
        if (!r) return false;
        restoreRow(c, table, r.id);
        return true;
    },
    purge(c) {
        const table = c.sim.rng.pick(['nodes', 'flashcards', 'projects']);
        const r = c.pick(`SELECT id FROM ${table} WHERE deleted_at IS NOT NULL AND deleted_by IS NULL ORDER BY uuid`);
        if (!r) return false;
        purgeRow(c, table, r.id);
        return true;
    },
    rate(c) {
        const f = c.pick('SELECT id, uuid, review_count FROM flashcards WHERE deleted_at IS NULL ORDER BY uuid');
        if (!f) return false;
        const rating = 1 + c.sim.rng.int(4);
        const days = rating === 1 ? 0 : rating * 2;
        c.run(`INSERT INTO review_log (uuid, card_id, reviewed_at, rating, state_before, elapsed_days, scheduled_days, stability_before, difficulty_before, stability_after, difficulty_after)
            VALUES (?, ?, ?, ?, 2, 1, ?, 1, 5, ?, 5)`, c.made('review_log', c.sim.rng.uuid()), f.id, c.iso(), rating, days, days + 1);
        c.run(`UPDATE flashcards SET state = 2, stability = ?, fsrs_difficulty = 5, review_count = review_count + 1, last_reviewed = ?, next_review = ?
            WHERE id = ?`, days + 1, c.iso(), isoOf(c.time() + days * 24 * HOUR), f.id);
        if (c.offset > 24 * HOUR) c.sim.ratedAhead.set(f.uuid, (c.sim.ratedAhead.get(f.uuid) ?? 0) + 1);
        return true;
    },
    cards(c) {
        // A topic's ratings not yet counted here, flushed as one observation (cardEvidence.js).
        const n = c.pick(`SELECT DISTINCT n.id, n.uuid FROM review_log r JOIN flashcards f ON f.id = r.card_id
            JOIN nodes n ON n.id = f.node_id WHERE f.deleted_at IS NULL AND n.deleted_at IS NULL ORDER BY n.uuid`);
        if (!n) return false;
        const covered = new Set(c.all("SELECT metadata FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'flashcard'", n.id)
            .flatMap(e => JSON.parse(e.metadata ?? 'null')?.reviews ?? []));
        const pending = c.all(`SELECT r.uuid FROM review_log r JOIN flashcards f ON f.id = r.card_id
            WHERE f.node_id = ? AND f.deleted_at IS NULL ORDER BY r.reviewed_at, r.uuid`, n.id).map(r => r.uuid).filter(u => !covered.has(u)).slice(0, 20);
        if (!pending.length) return false;
        cardsHere(c, n.id, pending, c.made('mastery_evidence', c.sim.rng.uuid()));
        return true;
    },
    undo(c) {
        // The app undoes the rating just made, on the copy that made it.
        const own = c.all('SELECT id, uuid, card_id FROM review_log ORDER BY uuid').filter(r => c.sim.created.get(r.uuid)?.copy === c.name);
        const r = own.length ? c.sim.rng.pick(own) : null;
        if (!r) return false;
        c.run('DELETE FROM review_log WHERE id = ?', r.id);
        c.run('UPDATE flashcards SET review_count = MAX(0, review_count - 1), state = 0 WHERE id = ?', r.card_id);
        c.run("INSERT INTO schedule_events (uuid, card_id, kind, schedule, review_uuid, created_at) VALUES (?, ?, 'undo', ?, ?, ?)",
            c.made('schedule_events', c.sim.rng.uuid()), r.card_id, JSON.stringify({ state: 0 }), r.uuid, c.iso());
        return true;
    },
    setting(c) {
        if (c.sim.rng.chance(0.5)) {
            c.run("INSERT INTO settings (key, value) VALUES ('onboarding_dismissed', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", c.sim.rng.pick(['0', '1']));
            return true;
        }
        const p = c.pick('SELECT uuid FROM projects WHERE deleted_at IS NULL ORDER BY uuid');
        if (!p) return false;
        c.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
            `desired_retention_${p.uuid}`, c.sim.rng.pick(['0.85', '0.9', '0.95']));
        return true;
    },
    answer(c) {
        // An answer the app graded: its evidence row and the topic's estimate, as mastery.js writes them.
        const n = c.pick('SELECT id FROM nodes WHERE deleted_at IS NULL ORDER BY uuid');
        if (!n) return false;
        const total = c.sim.rng.chance(0.5) ? 1 : 4;
        answerHere(c, n.id, c.sim.rng.int(total + 1), total, c.made('mastery_evidence', c.sim.rng.uuid()));
        return true;
    },
    claim(c) {
        // An agent's claim on a topic (claims.js).
        const n = c.pick('SELECT id FROM nodes WHERE deleted_at IS NULL ORDER BY uuid');
        if (!n) return false;
        claimHere(c, n.id, c.sim.rng.chance(0.5), c.made('mastery_claims', c.sim.rng.uuid()));
        return true;
    },
    seed(c) {
        // A head start (placement or transfer) on a topic not yet answered here, or its withdrawal.
        const n = c.pick('SELECT id FROM nodes WHERE deleted_at IS NULL ORDER BY uuid');
        if (!n) return false;
        return seedHere(c, n.id, c.sim.rng.chance(0.2) ? 0 : 0.1 + c.sim.rng.int(50) / 100,
            c.sim.rng.chance(0.5) ? 'placement' : 'transfer');
    },
    reportAnswer(c) {
        // An item report takes an answer out (itemReports.js): the row goes and the topic is rebuilt here.
        const e = c.pick("SELECT id, node_id, score, total FROM mastery_evidence WHERE evidence_type = 'quiz' ORDER BY uuid");
        if (!e) return false;
        c.run('DELETE FROM mastery_evidence WHERE id = ?', e.id);
        rebuildHere(c, e.node_id, -e.score, -e.total);
        return true;
    },
    studyTime(c) {
        const n = c.pick('SELECT id FROM nodes WHERE deleted_at IS NULL ORDER BY uuid');
        return !!n && !!studyHere(c, n.id);
    },
};

/** Up to ten minutes on topic `nodeId` on copy `c`, as studyTime.js writes them. Returns the row's uuid, or null in a full hour. */
function studyHere(c, nodeId) {
    const hour = c.iso().slice(0, 13);
    const used = c.one('SELECT COALESCE(SUM(active_ms), 0) AS ms FROM study_time WHERE device = ? AND hour = ?', c.device, hour).ms;
    const add = Math.min(HOUR - used, 1 + c.sim.rng.int(600_000));
    if (add <= 0) return null;
    const had = c.one("SELECT uuid FROM study_time WHERE node_id = ? AND hour = ? AND activity = 'reading' AND device = ?", nodeId, hour, c.device);
    let uuid = had?.uuid;
    if (had) c.run('UPDATE study_time SET active_ms = active_ms + ? WHERE uuid = ?', add, uuid);
    else {
        uuid = c.made('study_time', c.sim.rng.uuid());
        c.run("INSERT INTO study_time (uuid, node_id, hour, activity, active_ms, device) VALUES (?, ?, ?, 'reading', ?, ?)",
            uuid, nodeId, hour, add, c.device);
    }
    c.sim.studied.set(uuid, (c.sim.studied.get(uuid) ?? 0) + add);
    return uuid;
}

const WEIGHTS = [
    ['newCourse', 2], ['newTopic', 6], ['newCard', 6], ['newLink', 2], ['editCourse', 2], ['editTopic', 6], ['editCard', 5],
    ['progress', 3], ['moveTopic', 5], ['moveCard', 2], ['softDelete', 4], ['restore', 3], ['purge', 5], ['rate', 4],
    ['undo', 2], ['cards', 3], ['answer', 3], ['claim', 2], ['seed', 2], ['reportAnswer', 1], ['setting', 3], ['studyTime', 3],
    ['newPicture', 2], ['newOriginal', 5],
];
const TOTAL = WEIGHTS.reduce((s, [, w]) => s + w, 0);

// ---- a run ------------------------------------------------------------------------------------

/**
 * One seed. Returns `{ ok, problems, counts }`: `counts` tallies the moves
 * made, the rounds and their faults, conflicts, refusals and restores.
 */
export async function runSeed(template, seed, { steps = 150, pageRows = 7, watch = false, onEnd = null } = {}) {
    const rng = rngOf(seed);
    const sim = { rng, now: EPOCH, step: 0, created: new Map(), goneEver: new Set(), exempt: new Set(), lostFiles: new Map(), ratedAhead: new Map(), behind: new Map(), recheck: false, studied: new Map(), log: [], did: '' };
    const counts = { moves: 0, rounds: 0, faults: 0, restores: 0, merged: 0, refused: 0, kept: 0 };
    const tick = (k) => { counts[k] = (counts[k] || 0) + 1; };
    const master = new Copy(sim, 'master', template, { master: true });
    const desktops = [];
    const n = 1 + rng.int(3);
    for (let i = 0; i < n; i++) {
        const r = rng.next();
        const offset = r < 0.55 ? (rng.int(600) - 300) * 1000
            : r < 0.93 ? (rng.chance(0.5) ? 1 : -1) * (1 + rng.int(8)) * HOUR
                : 30 * HOUR;
        desktops.push(new Copy(sim, `desktop${i + 1}`, template, { offset }));
    }
    const copies = [master, ...desktops];
    let snapshot = null;
    const problems = [];
    const keyOfFile = (f) => `${f.store} ${f.hash}`;
    const held = (f) => copies.some(c => c.stores[f.store].exists(f.hash));

    const noteGone = () => {
        for (const k of master.db.prepare("SELECT row_key FROM sync_log WHERE grp = 'gone'").pluck().iterate()) sim.goneEver.add(k);
    };
    // The files of rows removed for good go, as they do on the site after a push
    // and on a desktop after a whole round.
    const free = (c, opts = {}) => { counts.freed = (counts.freed ?? 0) + freeUnnamed(c.db, c.stores, { now: c.time(), ...opts }).files; };
    const transport = (fault) => ({
        hello: (req) => {
            const out = masterHello(master.db, req, { now: sim.now });
            // It forgets what it knew of the master's files, so it asks about each again by itself.
            if (out.restored) for (const holders of sim.behind.values()) holders.delete(req.device);
            return out;
        },
        push: (req) => {
            const out = masterPush(master.db, req, {
                now: sim.now, fault: fault === 'master' ? () => { throw new Fault('the master fell over before it committed'); } : null,
            });
            free(master, { rounds: false });
            return out;
        },
        pull: (req) => masterPull(master.db, req, { now: sim.now }),
        files: (req) => masterFiles(master.db, master.stores, req, { now: sim.now }),
        put: (req, bytes) => masterFilePut(master.db, master.stores, req, bytes),
        get: (req) => masterFileGet(master.db, master.stores, req),
    });
    const round = async (d, fault = null, net = transport(fault)) => {
        counts.rounds++;
        try {
            const r = await syncRound(d.db, net, {
                now: d.time(), pageRows,
                fault: fault && fault !== 'master' ? (point) => { if (point === fault) throw new Fault(point); } : null,
            });
            if (r.paused) problems.push(`${d.name} paused: ${JSON.stringify(r.paused)}`);
            counts.merged += r.merged ?? 0;
            counts.refused += r.refused ?? 0;
            // A round that left nothing waiting here leaves every topic's estimate the master's.
            if (!r.paused && !r.waiting && !linesOf(d)) {
                counts.estimateChecks = (counts.estimateChecks || 0) + 1;
                const off = estimatesOff(master, d);
                if (off.length) problems.push(`after a round, ${d.name} shows ${off.length} topics' estimates other than the master's: ${off.slice(0, 2).join('; ')}\n    ${sim.log.slice(-8).join('\n    ')}`);
            }
            if (r.paused) return r;
            // Then the files the rows name, as a desktop's round goes on.
            const f = await fileRound(d.db, d.stores, transport(null), { now: d.time(), recheck: sim.recheck && 'settled' });
            if (f.paused) problems.push(`${d.name} files paused: ${JSON.stringify(f.paused)}`);
            counts.files = (counts.files ?? 0) + f.sent + f.fetched;
            free(d);
            return { ...r, files: f.sent + f.fetched, filesWaiting: f.waiting };
        } catch (e) {
            if (!(e instanceof Fault)) throw e;
            counts.faults++;
            return null;
        } finally {
            noteGone();
        }
    };

    const log = (what) => { sim.log.push(`step ${sim.step}: ${what}`); if (!watch && sim.log.length > 40) sim.log.shift(); };
    for (sim.step = 0; sim.step < steps; sim.step++) {
        sim.now += 1000 * (1 + rng.int(rng.chance(0.05) ? 7200 : 120));
        const roll = rng.next();
        if (roll < 0.22) {
            const d = rng.pick(desktops);
            const fault = rng.chance(0.2) ? rng.pick(['pushed', 'page', 'applying', 'master']) : null;
            const r = await round(d, fault);
            log(`${d.name} syncs${fault ? ` (cut at ${fault})` : ''}: ${r ? JSON.stringify(r) : 'cut short'}`);
        } else if (roll < 0.235 && !snapshot) {
            snapshot = { buf: master.db.serialize(), step: sim.step, stores: { vault: master.stores.vault.clone(), media: master.stores.media.clone() } };
            log('master backed up');
        } else if (roll < 0.25 && snapshot && sim.step > snapshot.step + 5) {
            log(`master restored from step ${snapshot.step}`);
            // Named until now by a row nobody deleted for good: a copy must hold it, and a file none
            // holds was lost. A copy that has not heard of the delete yet still shows the row.
            noteGone();
            const live = new Set(copies.flatMap(c => FILE_HOLDERS.flatMap(({ table, column, store }) =>
                c.db.prepare(`SELECT uuid, ${column} AS hash FROM ${table} WHERE ${column} IS NOT NULL`).all()
                    .filter(row => !sim.goneEver.has(row.uuid)).map(row => keyOfFile({ store, hash: row.hash })))));
            // The site restored last night's backup: everything after it is gone from the master.
            master.db.close();
            master.db = new Database(snapshot.buf);
            master.stores = snapshot.stores;
            master.db.pragma('foreign_keys = ON');
            for (const [uuid, made] of sim.created) if (made.copy === 'master' && made.step >= snapshot.step) sim.exempt.add(uuid);
            snapshot = null;
            counts.restores++;
            // A backup taken after a row came and before its file did brings back the row alone.
            // Where every copy had deleted it for good since, none has the file any more.
            for (const f of namedFiles(master.db).values()) {
                if (!live.has(keyOfFile(f)) && !held(f)) sim.lostFiles.set(keyOfFile(f), f);
                // A desktop that has it and finds no row number gone back does not know the master lost it.
                else if (!master.stores[f.store].exists(f.hash)) {
                    sim.behind.set(keyOfFile(f), new Set(desktops.filter(d => d.stores[f.store].exists(f.hash)).map(d => d.device)));
                }
            }
            // The same for a stretch deleted for good since: the longest length a copy, this backup
            // included, still holds is all there is to bring back.
            for (const [uuid, ms] of sim.studied) {
                if (!sim.goneEver.has(uuid)) continue;
                const longest = Math.max(...copies.map(c => c.db.prepare('SELECT active_ms FROM study_time WHERE uuid = ?').pluck().get(uuid) ?? 0));
                if (longest < ms) sim.studied.set(uuid, longest);
            }
        } else if (roll < 0.28) {
            // A delete racing a new card: one copy deletes a topic another adds to.
            const [a, b] = [rng.pick(copies), rng.pick(copies)];
            const t = a.pick('SELECT uuid FROM nodes WHERE deleted_at IS NULL ORDER BY uuid');
            const there = t && b.one('SELECT id FROM nodes WHERE uuid = ? AND deleted_at IS NULL', t.uuid);
            if (a !== b && there) {
                a.stamp(() => softDeleteRow(a, 'nodes', a.one('SELECT id FROM nodes WHERE uuid = ?', t.uuid).id));
                b.stamp(() => b.run('INSERT INTO flashcards (uuid, node_id, front, back, created_at) VALUES (?, ?, ?, ?, ?)',
                    b.made('flashcards', rng.uuid()), there.id, 'Raced', 'card', b.iso()));
                tick('race');
                counts.moves += 2;
                log(`${a.name} deletes topic ${t.uuid}, ${b.name} adds a card under it`);
            }
        } else {
            const c = rng.pick(copies);
            let x = rng.int(TOTAL), name = WEIGHTS[0][0];
            for (const [m, w] of WEIGHTS) { if (x < w) { name = m; break; } x -= w; }
            sim.did = '';
            if (c.stamp(() => MOVES[name](c))) { tick(name); counts.moves++; log(`${c.name} ${name} ${sim.did}`); }
        }
        // The same bytes added again: from here on they must not be lost.
        for (const [key, f] of sim.lostFiles) if (held(f)) sim.lostFiles.delete(key);
        if (watch) {
            const broken = copies.flatMap(whole);
            if (broken.length) {
                problems.push(`broken at step ${sim.step}: ${broken.join('; ')}\n    ${sim.log.slice(-12).join('\n    ')}`);
                break;
            }
        }
    }

    // Two races the random steps hardly ever meet, set up on purpose. They come
    // after the steps, so a seed's steps stay the same whatever is added here.
    const settle = async (passes) => {
        for (let pass = 0; pass < passes; pass++) {
            sim.now += 60_000;
            let busy = false;
            for (const d of desktops) { const r = await round(d); if (r?.sent || r?.applied || r?.files) busy = true; }
            if (!busy) break;
        }
    };
    const LIVE_TOPIC = 'SELECT n.uuid, p.uuid AS course FROM nodes n JOIN projects p ON p.id = n.project_id WHERE n.deleted_at IS NULL AND p.deleted_at IS NULL ORDER BY n.uuid';
    const idOn = (c, table, uuid) => c.one(`SELECT id FROM ${table} WHERE uuid = ?`, uuid)?.id;
    const holds = (c, table, uuid) => !!c.one(`SELECT 1 AS yes FROM ${table} WHERE uuid = ?`, uuid);
    // Rows that must be on every copy at the end.
    const mustStay = [];
    // A section goes for good; while a round brings that to a desktop, a topic
    // is dragged into the section there, studied and answered.
    const dragRace = async (d) => {
        await settle(4);
        const x = master.pick(LIVE_TOPIC);
        if (!x || idOn(d, 'nodes', x.uuid) == null) return;
        const section = master.stamp(() => {
            const uuid = master.made('nodes', rng.uuid());
            master.run("INSERT INTO nodes (uuid, project_id, title, position, created_at, updated_at) VALUES (?, ?, 'Section', 99, ?, ?)",
                uuid, idOn(master, 'projects', x.course), master.iso(), master.iso());
            return uuid;
        });
        sim.now += 60_000;
        await round(d);
        sim.now += 60_000;
        master.stamp(() => { softDeleteRow(master, 'nodes', idOn(master, 'nodes', section)); purgeRow(master, 'nodes', idOn(master, 'nodes', section)); });
        let dragged = false;
        const net = transport(null);
        await round(d, null, { ...net, pull: (req) => {
            const under = dragged ? null : idOn(d, 'nodes', section);
            if (under != null) {
                dragged = true;
                d.stamp(() => {
                    const id = idOn(d, 'nodes', x.uuid);
                    d.run('UPDATE nodes SET parent_id = ?, updated_at = ? WHERE id = ?', under, d.iso(), id);
                    mustStay.push(['nodes', x.uuid], ['mastery_evidence', answerHere(d, id, 1, 1, d.made('mastery_evidence', rng.uuid()))]);
                    const time = studyHere(d, id);
                    if (time) mustStay.push(['study_time', time]);
                });
            }
            return net.pull(req);
        } });
        if (dragged) tick('drags');
        log(`${d.name}: topic ${x.uuid} dragged into section ${section} while its removal comes`);
    };
    // Copy `c` is studied on, syncs, goes back to its backup and is studied on again in the same hour.
    const hourTwice = async (c) => {
        // A master takes no row dated more than a day ahead of it.
        if (c.offset > 24 * HOUR) return;
        await settle(4);
        sim.now = (Math.floor(sim.now / HOUR) + 1) * HOUR + 20 * 60_000;
        const x = c.pick(LIVE_TOPIC);
        const other = c === master ? rng.pick(desktops) : master;
        if (!x || idOn(other, 'nodes', x.uuid) == null) return;
        const backup = c.db.serialize();
        const first = c.stamp(() => studyHere(c, idOn(c, 'nodes', x.uuid)));
        sim.now += 60_000;
        await round(c === master ? other : c);
        if (!holds(other, 'study_time', first)) { problems.push(`${other.name} did not get ${c.name}'s study time ${first}\n    ${sim.log.slice(-12).join('\n    ')}`); return; }
        c.db.close();
        c.db = new Database(backup);
        c.db.pragma('foreign_keys = ON');
        sim.now += 60_000;
        mustStay.push(['study_time', first], ['study_time', c.stamp(() => studyHere(c, idOn(c, 'nodes', x.uuid)))]);
        tick('hoursTwice');
        log(`${c.name}: topic ${x.uuid} studied twice in one hour, its backup put back between`);
    };
    if (!problems.length) {
        for (const d of desktops) await dragRace(d);
        for (const c of copies) await hourTwice(c);
    }

    // Rows made while a copy's clock was more than a day ahead wait on that copy
    // until their date comes (syncDevice.js `refusedAbsent`): it comes.
    sim.now += Math.max(0, ...desktops.map(d => d.offset));
    // Removed for good while one copy had only its row, and that row brought back by a restored
    // master: every copy that held the file had freed it by then, and none has it to send.
    const onlyRemoved = (f) => copies.every(c => FILE_HOLDERS.filter(h => h.store === f.store).every(({ table, column }) =>
        c.db.prepare(`SELECT uuid FROM ${table} WHERE ${column} = ?`).pluck().all(f.hash).every(uuid => sim.goneEver.has(uuid))));
    const neverBack = (f) => !held(f) && (sim.lostFiles.has(keyOfFile(f)) || (counts.restores > 0 && onlyRemoved(f)));
    // Lost by a restore that a desktop holding it could not notice: found out by the daily recheck.
    const waitsForDay = (f) => !sim.recheck && !!sim.behind.get(keyOfFile(f))?.size && !master.stores[f.store].exists(f.hash);
    // Everyone syncs until nothing moves.
    const settleAll = async () => {
        let settled = false;
        for (let pass = 0; pass < 12 && !settled; pass++) {
            sim.now += 60_000;
            let busy = false;
            for (const d of desktops) {
                const r = await round(d);
                const notNow = [...namedFiles(d.db).values()].filter(f => neverBack(f) || (waitsForDay(f) && !d.stores[f.store].exists(f.hash))).length;
                if (!r || r.sent || r.applied || r.waiting || r.files || r.filesWaiting > notNow) busy = true;
            }
            settled = !busy && pass > 0;
        }
        return settled;
    };
    let settled = await settleAll();
    // A day passes only for those: a file missing for any other reason must not need one,
    // and the recheck that follows would send it too, so it is reported before.
    if (settled) {
        for (const d of desktops) {
            const unsent = [...namedFiles(d.db).values()].filter(f => d.stores[f.store].exists(f.hash) && !master.stores[f.store].exists(f.hash) && !waitsForDay(f));
            if (unsent.length) problems.push(`${d.name}: ${unsent.length} files it holds never went to the master (${unsent[0].store} ${unsent[0].hash.slice(0, 12)})`);
        }
    }
    if (settled && [...namedFiles(master.db).values()].some(waitsForDay)) {
        sim.now += RECHECK_EVERY_MS;
        sim.recheck = true;
        counts.dayWaits = 1;
        settled = await settleAll();
    }
    if (!settled) problems.push('the copies did not settle in 12 passes');

    // ---- what must hold ----
    const lines = (c) => c.db.prepare(`SELECT COUNT(*) FROM sync_changes WHERE tbl IN (${WIRE_TABLES.map(t => `'${t}'`).join(',')})`).pluck().get();
    for (const c of copies) {
        if (lines(c)) problems.push(`${c.name}: ${lines(c)} change lines left`);
        if (c === master && unnamedFiles(c.db).length) problems.push(`${c.name}: ${unnamedFiles(c.db).length} files no row names were not freed`);
        if (c !== master && c.db.prepare('SELECT COUNT(*) FROM sync_inbox').pluck().get()) problems.push(`${c.name}: rows left in its inbox`);
        problems.push(...whole(c));
    }
    for (const c of copies) {
        const missing = [...namedFiles(c.db).values()].filter(f => !neverBack(f) && (!c.stores[f.store].exists(f.hash) || !master.stores[f.store].exists(f.hash)));
        if (missing.length) problems.push(`${c.name}: ${missing.length} named files not on it and the master (${missing[0].store} ${missing[0].hash.slice(0, 12)})`);
        for (const s of ['vault', 'media']) {
            for (const [hash, buf] of c.stores[s].files) if (sha256(buf) !== hash) problems.push(`${c.name}: ${s} ${hash.slice(0, 12)} holds other bytes`);
        }
    }
    const want = wireMap(master.db);
    for (const d of desktops) {
        const got = wireMap(d.db);
        const diffs = [];
        for (const [k, v] of want) if (got.get(k) !== v) diffs.push(`${k}: ${columnDiff(v, got.get(k), d.name)}`);
        for (const k of got.keys()) if (!want.has(k)) diffs.push(`${k} only on ${d.name}`);
        if (diffs.length) problems.push(`${d.name} differs from the master in ${diffs.length} rows:\n    ${diffs.slice(0, 4).join('\n    ')}`);
    }
    // Every count here comes from a rating (+1 and a review row) or an undo
    // (-1, the row gone), so on the master a card's review_count is its rows,
    // however the ratings and undos of two copies crossed. Not after a restored
    // master: its compare takes each card whole from one copy (plan 5.5). Nor a
    // card rated on a clock more than a day ahead: the master's schedule stands,
    // that computer lists the refused one as kept, and the review follows on its date,
    // never counted: as many may be missing as were rated there.
    if (!counts.restores) {
        const refusedAhead = new Set(desktops.flatMap(d => d.db.prepare("SELECT row_key FROM sync_kept WHERE tbl = 'flashcards' AND grp = 'schedule' AND reason = 'too_far_ahead'").pluck().all()));
        const off = master.db.prepare(`SELECT f.uuid, f.review_count AS n, (SELECT COUNT(*) FROM review_log r WHERE r.card_id = f.id) AS rows
            FROM flashcards f /* with deleted */ WHERE f.review_count <> (SELECT COUNT(*) FROM review_log r WHERE r.card_id = f.id)`).all()
            .filter(o => !(refusedAhead.has(o.uuid) && o.n < o.rows && o.rows - o.n <= (sim.ratedAhead.get(o.uuid) ?? 0)));
        if (off.length) {
            problems.push(`${off.length} cards count other than their reviews on the master: ${off.slice(0, 3).map(o => `${o.uuid} ${o.n} for ${o.rows}`).join(', ')}`
                + `\n    ${sim.log.filter(l => l.includes(off[0].uuid.slice(0, 8)) || /syncs|restored/.test(l)).slice(-30).join('\n    ')}`);
        }
    }
    // Every answer is counted once on the master, wherever it was given and
    // however often its line went: a topic's attempts are its answers.
    const miscounted = master.db.prepare(`SELECT n.uuid, m.total_attempts AS n,
            (SELECT COALESCE(SUM(e.total), 0) FROM mastery_evidence e WHERE e.node_id = m.node_id AND e.evidence_type != 'placement') AS answers
        FROM node_mastery m JOIN nodes n /* with deleted */ ON n.id = m.node_id
        WHERE m.total_attempts <> (SELECT COALESCE(SUM(e.total), 0) FROM mastery_evidence e WHERE e.node_id = m.node_id AND e.evidence_type != 'placement')`).all();
    if (miscounted.length) {
        problems.push(`${miscounted.length} topics count other than their answers on the master: ${miscounted.slice(0, 3).map(o => `${o.uuid} ${o.n} for ${o.answers}`).join(', ')}`
            + `\n    ${sim.log.filter(l => l.includes(miscounted[0].uuid.slice(0, 8)) || /syncs|restored/.test(l)).slice(-30).join('\n    ')}`);
    }
    const gone = mustStay.filter(([t, uuid]) => !holds(master, t, uuid));
    if (gone.length) problems.push(`rows the last races must leave are gone: ${gone.map(g => g.join(' ')).join(', ')}\n    ${sim.log.slice(-30).join('\n    ')}`);
    counts.secondNames = master.all('SELECT uuid, device FROM study_time').filter(r => r.device === derivedUuid(['study_time', 'device', r.uuid])).length;
    // A restored master may have forgotten part of a row it measured itself, so
    // those are checked only without a restore.
    const time = master.all('SELECT uuid, active_ms FROM study_time').filter(r => !counts.restores || sim.created.get(r.uuid)?.copy !== 'master');
    counts.studyChecks = time.length;
    const offTime = time.filter(r => r.active_ms !== sim.studied.get(r.uuid));
    if (offTime.length) problems.push(`${offTime.length} study-time rows hold other than was measured: ${offTime.slice(0, 3).map(r => `${r.uuid} ${r.active_ms} for ${sim.studied.get(r.uuid)}`).join(', ')}`);
    for (const c of copies) {
        const listed = c.one("SELECT COUNT(*) AS n FROM sync_kept WHERE tbl = 'study_time' AND reason <> 'gone'").n;
        if (listed) problems.push(`${c.name}: ${listed} study-time rows listed as kept`);
    }
    const kept = new Set();
    counts.reasons = {};
    for (const c of copies) {
        for (const { row_key: k, reason } of c.db.prepare('SELECT row_key, reason FROM sync_kept').iterate()) {
            kept.add(k);
            counts.reasons[reason] = (counts.reasons[reason] || 0) + 1;
        }
    }
    counts.kept = kept.size;
    counts.rows = want.size;
    const onMaster = new Set([...want.keys()].map(k => k.split('|')[1]));
    const lost = [...sim.created.keys()].filter(u => !onMaster.has(u) && !kept.has(u) && !sim.goneEver.has(u) && !sim.exempt.has(u));
    if (lost.length) problems.push(`rows gone unseen: ${lost.slice(0, 5).map(u => `${sim.created.get(u).table} ${u} (${sim.created.get(u).copy})`).join(', ')}`);
    onEnd?.(copies);
    for (const c of copies) c.db.close();
    return { ok: !problems.length, problems, counts, copies: copies.length };
}

/** Change lines of travelling tables left on copy `c`. */
const linesOf = (c) => c.db.prepare(`SELECT COUNT(*) FROM sync_changes WHERE tbl IN (${WIRE_TABLES.map(t => `'${t}'`).join(',')})`).pluck().get();

/** Topics whose estimate on desktop `d` is not the master's, on the wire. */
export function estimatesOff(master, d) {
    const enc = (db) => new Map([...encodeTable(wireContext(db), 'node_mastery')]
        .map(w => [w.k, JSON.stringify(Object.keys(w.v).sort().map(c => [c, w.v[c]]))]));
    const want = enc(master.db), got = enc(d.db);
    const out = [];
    for (const [k, v] of want) if (got.get(k) !== v) out.push(`${k}: ${columnDiff(v, got.get(k), d.name)}`);
    for (const k of got.keys()) if (!want.has(k)) out.push(`${k} only on ${d.name}`);
    return out;
}

/** Every travelling row on the wire, by `table|key`, its columns in a fixed order. */
export function wireMap(db) {
    const ctx = wireContext(db);
    const m = new Map();
    for (const t of WIRE_TABLES) {
        for (const w of encodeTable(ctx, t)) {
            m.set(`${t}|${w.k}`, JSON.stringify(Object.keys(w.v).sort().map(c => [c, w.v[c]])));
        }
    }
    return m;
}

/** The columns two encoded rows differ in, short. */
export function columnDiff(a, b, name) {
    if (b === undefined) return `missing on ${name}`;
    const A = new Map(JSON.parse(a)), Bm = new Map(JSON.parse(b));
    const out = [];
    for (const c of new Set([...A.keys(), ...Bm.keys()])) {
        const x = JSON.stringify(A.get(c)), y = JSON.stringify(Bm.get(c));
        if (x === y) continue;
        // Long values: from a little before where they part.
        let at = 0;
        while (x && y && at < x.length && x[at] === y[at]) at++;
        const from = Math.max(0, at - 30);
        out.push(`${c}${from ? ` (from character ${from})` : ''} master ${x?.slice(from, from + 120)} / ${name} ${y?.slice(from, from + 120)}`);
    }
    return out.join('; ');
}

/** What every copy must be, synced or not. */
export function whole(c) {
    const out = [];
    const fk = c.db.prepare('PRAGMA foreign_key_check').all();
    if (fk.length) out.push(`${c.name}: ${fk.length} rows break a foreign key (${fk[0].table})`);
    const orphans = c.db.prepare(`
        SELECT 'nodes' AS t, n.uuid FROM nodes n WHERE n.deleted_at IS NULL AND (
            EXISTS (SELECT 1 FROM nodes p WHERE p.id = n.parent_id AND p.deleted_at IS NOT NULL)
            OR EXISTS (SELECT 1 FROM projects p WHERE p.id = n.project_id AND p.deleted_at IS NOT NULL))
        UNION ALL SELECT 'flashcards', f.uuid FROM flashcards f WHERE f.deleted_at IS NULL AND EXISTS (SELECT 1 FROM nodes p WHERE p.id = f.node_id AND p.deleted_at IS NOT NULL)
        UNION ALL SELECT 'resources', r.uuid FROM resources r WHERE r.deleted_at IS NULL AND EXISTS (SELECT 1 FROM nodes p WHERE p.id = r.node_id AND p.deleted_at IS NOT NULL)`).all();
    if (orphans.length) out.push(`${c.name}: ${orphans.length} live rows under a deleted one (${orphans[0].t} ${orphans[0].uuid})`);
    const looped = c.db.prepare(`WITH RECURSIVE up(start, id, d) AS (
            SELECT id, parent_id, 1 FROM nodes WHERE parent_id IS NOT NULL
            UNION ALL SELECT up.start, n.parent_id, up.d + 1 FROM nodes n JOIN up ON n.id = up.id WHERE n.parent_id IS NOT NULL AND up.d < 200)
        SELECT COUNT(DISTINCT start) FROM up WHERE id = start`).pluck().get();
    if (looped) out.push(`${c.name}: ${looped} topics under themselves`);
    return out;
}

/** Run seeds from `first` until `seeds` are done or `untilMs` passes; returns the tally. */
export async function runSeeds(template, { first = 1, seeds = 20, steps = 150, untilMs = Infinity, log = () => {} } = {}) {
    const total = { seeds: 0, moves: 0, rounds: 0, faults: 0, restores: 0, merged: 0, refused: 0, kept: 0, rows: 0, estimateChecks: 0, studyChecks: 0, drags: 0, hoursTwice: 0, secondNames: 0, files: 0, freed: 0, copies: 0, failed: [] };
    const kinds = {}, reasons = {};
    for (let s = first; s < first + seeds && Date.now() < untilMs; s++) {
        let r;
        try {
            r = await runSeed(template, s, { steps });
        } catch (e) {
            // A throw the seed did not expect still names the seed that found it.
            total.seeds++;
            total.failed.push({ seed: s, problems: [String(e?.stack ?? e).slice(0, 3000)] });
            log(`seed ${s} FAILED (threw)\n  ${String(e?.stack ?? e).slice(0, 3000)}`);
            continue;
        }
        total.seeds++;
        for (const k of ['moves', 'rounds', 'faults', 'restores', 'merged', 'refused', 'kept', 'rows', 'estimateChecks', 'studyChecks', 'drags', 'hoursTwice', 'secondNames', 'files', 'freed']) total[k] += r.counts[k] ?? 0;
        total.copies += r.copies;
        for (const [k, v] of Object.entries(r.counts)) if (MOVES[k] || k === 'race') kinds[k] = (kinds[k] || 0) + v;
        for (const [k, v] of Object.entries(r.counts.reasons || {})) reasons[k] = (reasons[k] || 0) + v;
        if (!r.ok) { total.failed.push({ seed: s, problems: r.problems }); log(`seed ${s} FAILED\n  ${r.problems.join('\n  ')}`); }
    }
    return { ...total, kinds, reasons };
}
