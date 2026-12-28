// tools/sync-wire-gates.mjs — a row of a travelling table crosses between two
// copies of one library with no row number in it, and arrives meaning what it
// meant; a row that is malformed or hostile is refused with a reason.
//
// Run:  node tools/sync-wire-gates.mjs
//       node tools/sync-wire-gates.mjs --library <terramentor.db>
//         also sends a copy of that library (opened read-only, copied with
//         VACUUM INTO) into an empty one inside a 256 MB heap, and compares.
//
// Generated from the schema and the declarations, not from a walk through the
// routes. Asserted:
//
//   * the declaration (server/syncWire.js) names every column of every table it
//     carries, and nothing else; every foreign key, every pointer declared in
//     syncTables.js and every integer `_id` column is a pointer on the wire;
//     each pointer names a table sent earlier (or its own table), or a cache
//     and is dropped; the carried tables plus the later ones are exactly the
//     travelling tables; lists copied from their owners agree with them; the
//     digest of the declaration is the one recorded for its protocol;
//   * two libraries whose row numbers never overlap, each holding a row in
//     every carried table and every id-bearing JSON and text form the app
//     writes, synced both ways: nothing refused, no number in any payload is a
//     row number of either library, and every row reads the same by meaning in
//     both (this file's own comparator: pointers by the uuid they reach, JSON
//     and text by walking both values, a number that differs must name the
//     same row in both); a repeat of the same rows changes nothing; rows a
//     sync writes leave no line in the change list;
//   * each refusal reason a row can earn is provoked, and a protocol out of
//     reach is `update_needed`;
//   * a seeded fuzz of malformed and hostile rows: every row is refused with a
//     reason from the list or written whole, nothing throws, nothing outside
//     the declaration changes, the library stays consistent;
//   * a library the size of a real one (22,726 cards) goes through encode,
//     write and compare inside a 256 MB heap; its time and peak are printed.
//
// No model calls, no network. Scratch libraries, made by the app's own start
// in a child process.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const B = new URL('../server/', import.meta.url).href;
const SELF = fileURLToPath(import.meta.url);

// A library made by the app's own start, in its own process.
if (process.argv[2] === '--boot-only') {
    process.env.DB_PATH = process.argv[3];
    process.env.VAULT_ROOT = process.argv[4];
    // Credentials a start moves out of the library go beside it, never to a
    // file SECRETS_PATH in the caller's environment names.
    process.env.SECRETS_PATH = `${process.argv[3]}.secrets.json`;
    const { default: bootDb } = await import(B + 'database.js');
    bootDb.close();
    process.exit(0);
}

const W = await import(B + 'syncWire.js');
const { SYNC_TABLES, TRAVELLING_TABLES, LOOSE_POINTERS } = await import(B + 'syncTables.js');
const { enableSync, quietly } = await import(B + 'syncChanges.js');
const { SETTING_SCOPES, settingSpec } = await import(B + 'settingsSchema.js');

// One instant for the whole run, the size runs' too: every receiver's clock,
// and every time "ahead" a case sends, is measured from it.
const NOW = process.argv[2] === '--size-run' ? Number(process.argv[5]) : Date.now();
const wctx = (conn) => W.wireContext(conn, { now: NOW });
const apply = (conn, rows, ctx = wctx(conn)) => W.applyRows(conn, rows, ctx);

// Every connection this run opens, closed before its scratch is removed:
// on the way out, whatever stopped the run.
const opened = new Set();
const open = (file, options) => { const c = new Database(file, options); opened.add(c); return c; };
const boot = (file, vault) => {
    const r = spawnSync(process.execPath, [SELF, '--boot-only', file, vault], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`could not make a library: ${r.stderr.slice(0, 2000)}`);
    const conn = open(file);
    conn.pragma('foreign_keys = ON');
    return conn;
};

const columnsOf = (conn, t) => conn.prepare(`PRAGMA table_info("${t}")`).all();
const fksOf = (conn, t) => conn.prepare(`PRAGMA foreign_key_list("${t}")`).all();
const hasId = (conn, t) => columnsOf(conn, t).some(c => c.name === 'id' && c.pk && /INT/i.test(c.type));

// ---- this file's own view of what points where -------------------------------------
// From the schema and syncTables.js, never from syncWire.js: the comparator and
// the declaration checks must not share the code they judge.
const CACHE_TABLES = new Set(Object.keys(SYNC_TABLES).filter(t => SYNC_TABLES[t].class === 'cache'));
/** Pointers no foreign key and no earlier declaration names (data-model notes: claims.js marks its place with MAX(id)). */
const MARKS = { mastery_claims: { evidence_mark: 'mastery_evidence' } };
/** Columns that are this computer's own state. */
const DEVICE_COLUMNS = {
    projects: ['ai_generating', 'creation_pending_links'],
    nodes: ['chat_draft'],
    documents: ['embedding_status'],
};
function pointersOf(conn, t) {
    const out = new Map();
    for (const f of fksOf(conn, t)) if (!f.to || f.to === 'id') out.set(f.from, f.table);
    for (const [c, p] of SYNC_TABLES[t]?.derive?.parents || []) out.set(c, p);
    for (const [c, to] of Object.entries(LOOSE_POINTERS[t] || {})) if (typeof to === 'string') out.set(c, to);
    for (const [c, to] of Object.entries(MARKS[t] || {})) out.set(c, to);
    return out;
}

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (ok) pass++; else fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)?.slice(0, 1500)}\n        want ${JSON.stringify(want)?.slice(0, 600)}`}`);
};

// ---- a row for every table ------------------------------------------------------------
// Values valid for their declared kind; pointers at the newest row of their
// table. The id-bearing JSON and text are written below by hand, in the shapes
// their writers use, so a form the declaration misses is still exercised.
let serial = 0;
const AT = '2026-12-01T10:00:00.000Z';
function valueFor(conn, table, column, spec) {
    serial++;
    if (column === 'deleted_at') return null;
    switch (spec.kind) {
        case 'text': return `${column} ${serial}`.slice(-spec.max);
        case 'word': return 'plain';
        case 'enum': return spec.values[0];
        case 'int': return Math.max(spec.min, Math.min(spec.max, 1 + (serial % 7)));
        case 'real': return Math.max(spec.min, Math.min(spec.max, 0.5));
        case 'time': return AT;
        case 'day': return '2026-12-01';
        case 'hour': return '2026-12-01T10';
        case 'hash': return createHash('sha256').update(String(serial)).digest('hex');
        case 'uuid': return randomUUID();
        case 'deleted_by': return null;
        case 'dropped': return null;
        case 'ref': case 'mark': {
            const id = conn.prepare(`SELECT id FROM "${spec.to}" ORDER BY id DESC LIMIT 1`).pluck().get();
            return table === spec.to ? null : (id ?? null);
        }
        case 'json': return spec.check === Array.isArray ? '[]'
            : spec.check?.name === 'isWeekdays' ? '[1,2,3]'
                // A photo's marks (server/photoMarkShapes.js): one real mark, so the wire carries the shape.
                : spec.check?.name === 'isMarkList' ? '[{"kind":"box","at":[0.1,0.2,0.5,0.6],"label":"A part"}]'
                    : '{}';
        default: return undefined;
    }
}
// Values a CHECK or a list needs that the kind alone cannot give.
const FIXED = {
    study_time: () => ({ active_ms: 60_000, device: randomUUID(), hour: `2026-12-01T${String(10 + (serial++ % 10)).padStart(2, '0')}` }),
    exam_paper_parts: () => ({ points: 2 }),
    answer_attempts: () => ({ attempt_id: randomUUID().replace(/-/g, '') }),
    answer_log: () => ({ attempt_id: randomUUID().replace(/-/g, '') }),
    mastery_evidence: () => ({ score: 3, total: 4 }),
    settings: () => ({}),
};
/** Insert a row of `table` with every declared column filled; returns its rowid. */
function makeRow(conn, table, overrides = {}) {
    const decl = W.WIRE[table];
    const vals = {};
    for (const [c, spec] of Object.entries(decl)) {
        const v = valueFor(conn, table, c, spec);
        if (v !== undefined) vals[c] = v;
    }
    Object.assign(vals, FIXED[table]?.() || {}, overrides);
    for (const [k, v] of Object.entries(vals)) if (v === undefined) delete vals[k];
    const cols = Object.keys(vals);
    return Number(conn.prepare(`INSERT INTO "${table}" (${cols.map(c => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
        .run(...cols.map(c => vals[c])).lastInsertRowid);
}
const uuidOfRow = (conn, t, id) => conn.prepare(`SELECT uuid FROM "${t}" WHERE id = ?`).pluck().get(id);

/**
 * Fill a library: every carried table gets rows numbered from `base` (each
 * table its own range, so no number means two rows), then the forms that
 * carry row numbers inside JSON and text. Returns the ids it used.
 */
function fillLibrary(conn, base) {
    const ids = {};
    const first = (t, i) => base + i * 1_000_000;
    const tables = W.WIRE_TABLES.filter(t => t !== 'settings');
    // A stream row (a cache) for the forms that name one.
    const feedCols = columnsOf(conn, 'feed_items').filter(c => c.notnull && c.dflt_value == null && !c.pk);
    const fvals = Object.fromEntries(feedCols.map(c => [c.name, /INT/i.test(c.type) ? 1 : 'x']));
    if ('node_id' in fvals) fvals.node_id = null;
    for (const [i, t] of tables.entries()) {
        const over = hasId(conn, t) ? { id: first(t, i + 1) } : {};
        ids[t] = [makeRow(conn, t, over)];
        if (t === 'nodes') ids[t].push(makeRow(conn, t, { parent_id: ids[t][0] }), makeRow(conn, t, { parent_id: ids[t][0] }));
        // One row where a pair of pointers is the row's key, or its one pointer (a topic's estimate, a lesson part's rating).
        else if (!['topic_comparisons', 'sitting_reviews', 'mock_part_scores', 'node_mastery', 'lesson_ratings'].includes(t)) ids[t].push(makeRow(conn, t));
        if (t === 'nodes') {
            const fcols = Object.keys(fvals);
            const row = { ...fvals, node_id: ids.nodes[0] };
            ids.feed_items = [Number(conn.prepare(`INSERT INTO feed_items (id, ${fcols.join(', ')}) VALUES (?, ${fcols.map(() => '?').join(', ')})`)
                .run(base + 900_000_000, ...fcols.map(c => row[c])).lastInsertRowid)];
        }
    }
    const [N, N2, N3] = ids.nodes, [P] = ids.projects, [Q] = ids.quizzes, [C, C2] = ids.flashcards;
    const [R1, R2] = ids.review_log, [E, E2] = ids.mastery_evidence, [PA] = ids.paper_attempts, [PP] = ids.placement_probes;
    const [D] = ids.documents, [L] = ids.lessons, [F] = ids.feed_items, [QA] = ids.quiz_attempts;
    const [MC] = ids.mastery_claims, [S] = ids.mock_sittings, [EP] = ids.exam_paper_parts, [I] = ids.instruments;
    const set = (t, id, cols) => conn.prepare(`UPDATE "${t}" SET ${Object.keys(cols).map(c => `"${c}" = ?`).join(', ')} WHERE id = ?`)
        .run(...Object.values(cols), id);
    const j = JSON.stringify;
    // scheduling.js baselineSnapshot
    set('projects', P, { baseline_schedule: j({ generated_at: AT, config: { start_date: '2026-12-01' }, leaf_count: 2, nodes: { [N2]: { scheduled_start: '2026-12-02', scheduled_end: '2026-12-03', weight: 1 }, [N3]: { weight: 2 } } }) });
    // the insights endpoints (gone; old rows keep it)
    set('projects', ids.projects[1], { insights: j({ message: 'm', actions: [{ nodeId: N2, label: 'l' }] }) });
    // studyMaterial.js: a ghost copy of another topic's question
    set('quizzes', Q, { questions: j([{ question: 'q', type: 'multiple_choice', options: ['a', 'b'], correct_answer: 'a', uuid: randomUUID() },
        { question: 'g', type: 'true_false', correct_answer: 'True', isGhost: true, ghostNodeId: N3, uuid: randomUUID() }]) });
    // feedGen.js: a lesson part's sources
    set('lessons', L, { meta: j({ model: 'm', sources: [{ documentId: D, page: 3 }] }) });
    // placement.js: a probe's targets and questions
    set('placement_probes', PP, {
        targets: j([{ node_id: N2, title: 't', status: 'not_started', seq: 1, phase_id: N }]),
        questions: j([{ question: 'q', node_id: N3, type: 'true_false' }]),
    });
    // Evidence, one row per writer (cardEvidence.js, routes/quizzes.js,
    // masteryCheck.js, routes/mastery.js, paper.js, placement.js, feed.js).
    const ev = (meta) => makeRow(conn, 'mastery_evidence', { metadata: j(meta) });
    ev({ source: 'review', from: R1, through: R2 });
    ev({ quiz_id: Q, ghost: true });
    ev({ source: 'mastery_check', questions: [{ quizId: Q, index: 0, ghostNodeId: N2 }, { quizId: Q, index: 1 }] });
    ev({ source: 'drill', drillKey: 'k', items: [{ k: `c${C}`, c: 1 }, { k: 'i0a1b', c: 0 }], voided: [{ k: `c${C2}`, c: 1 }, { u: randomUUID(), c: 0 }] });
    ev({ attemptId: PA, gradedBy: 'self' });
    ev({ probeId: PP, questionIndex: 0 });
    for (const key of [`savedq-${Q}-1`, `recall-${N2}-${Q}-2`, `fi-${F}`, `saved-${F}`, `saved-l${L}`, `checkpoint-${N}`, `lookback-${P}`, `fc-${C}`, `fcnew-${C2}`, `q:${randomUUID()}`]) {
        ev({ key, kind: 'x' });
    }
    // recordOnce: what each surface keeps of an answered attempt
    const at = (outcome, subject) => makeRow(conn, 'answer_attempts', { outcome: outcome === undefined ? null : j(outcome), subject });
    at({ id: QA, mastery: { evidence_id: E } }, `quiz:${Q}`);
    at({ evidence_id: E2 }, `node:${N}`);
    at({ claimId: MC, nodeId: N2 }, null);
    at(null, String(N3));
    at(null, `part:${S}:${EP}`);
    at(null, `finish:${S}`);
    at({ ok: true }, `recall|recall-${N2}-${Q}-2|${N2}`);
    at({ ok: true }, `lesson|saved-l${L}|${N}`);
    at({ ok: true }, `lesson|saved-${F}|${N}`);
    at({ ok: true }, `card|fi-${F}|`);
    at({ ok: true }, `card|fc-${C}|${N}`);
    at({ ok: true }, `photo|photo:${randomUUID()}|${N}`);
    // photoPractice.js: a photo answer names the photo by its uuid, bare
    at({ ok: true }, uuidOfRow(conn, 'node_photos', ids.node_photos[0]));
    // answerLog.js: the ref a flag sends, and the attempt it belongs to
    const al = (o) => makeRow(conn, 'answer_log', o);
    al({ item_ref: `fi:${F}` });
    al({ item_ref: `drill:${N}:a:b:c${C}`, evidence_id: E });
    al({ item_ref: `drill:${N}:k:i0a1b` });
    al({ item_ref: `probe:${PP}:2`, attempt_id: `probe:${PP}:2` });
    al({ item_ref: `card:${C2}`, attempt_id: `paper:${PA}`, answer_index: 0 });
    al({ item_ref: `q:${randomUUID()}`, attempt_id: `paper:${uuidOfRow(conn, 'paper_attempts', PA)}`, answer_index: 1, facets: j({ claimId: MC }), instrument_id: I });
    // placement.js deletes a probe when placement is taken again; its answers
    // stay, two of one gone attempt (and a paper attempt deleted the same way)
    const goneProbe = base + 990_000_000, gonePaper = base + 991_000_000;
    al({ item_ref: `q:${randomUUID()}`, attempt_id: `probe:${goneProbe}:1`, answer_index: 0 });
    al({ item_ref: `q:${randomUUID()}`, attempt_id: `probe:${goneProbe}:1`, answer_index: 1 });
    al({ item_ref: `q:${randomUUID()}`, attempt_id: `paper:${gonePaper}`, answer_index: 0 });
    // plain pointers with no foreign key
    set('exam_paper_parts', EP, { quiz_id: Q });
    set('review_log', R2, { reclaimed_from: C2 });
    set('question_log', ids.question_log[0], { node_id: N2 });
    set('mastery_claims', MC, { evidence_mark: E2 });
    // claims.js: a claim on a topic with no evidence yet marks the place before every row
    set('mastery_claims', ids.mastery_claims[1], { evidence_mark: 0 });
    set('paper_attempts', PA, { feed_item_id: F });
    // library settings, one keyed by its course
    const pu = uuidOfRow(conn, 'projects', P);
    conn.prepare("INSERT INTO settings (key, value) VALUES ('mastery_threshold', '0.8'), (?, '15') ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(`deck_new_per_day_${pu}`);
    return ids;
}

/** The names of the rows a library holds now: whose rows a comparison judges. */
function ownRows(conn) {
    const out = new Set();
    for (const t of W.WIRE_TABLES) {
        if (t === 'settings') for (const k of conn.prepare('SELECT key FROM settings').pluck().iterate()) out.add(`settings:${k}`);
        else for (const u of conn.prepare(`SELECT uuid FROM "${t}"`).pluck().iterate()) out.add(u);
    }
    return out;
}

/** Every row number of the tables a fixture numbered: the carried tables and the stream. */
function rowNumbers(conn) {
    const out = new Set();
    for (const t of [...W.WIRE_TABLES, 'feed_items']) {
        if (!hasId(conn, t)) continue;
        for (const id of conn.prepare(`SELECT id FROM "${t}"`).pluck().iterate()) out.add(id);
    }
    return out;
}
/** Every number in a payload, also the digit runs inside its text. */
function* numbersIn(v) {
    if (typeof v === 'number') { yield v; return; }
    if (typeof v === 'string') {
        for (const m of v.matchAll(/\d+/g)) yield Number(m[0]);
        if (/^[[{]/.test(v)) { try { yield* numbersIn(JSON.parse(v)); } catch { /* text */ } }
        return;
    }
    if (Array.isArray(v)) { for (const x of v) yield* numbersIn(x); return; }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { yield* numbersIn(k); yield* numbersIn(x); }
}

/** An array nested `n` deep: a hostile value that turns a careless String() into a stack overflow. */
function deepArray(n) {
    let v = [];
    for (let i = 0; i < n; i++) v = [v];
    return v;
}

// ---- compare two libraries by meaning ------------------------------------------------
const UUID_OR_NUMBER = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)/;
const isDigits = (v) => (typeof v === 'number' && Number.isInteger(v)) || (typeof v === 'string' && /^\d+$/.test(v));
// A value whose only meaning was a stream row (a cache): it may be gone on the other side.
const STREAM_REF = /(^|\|)(fi|saved)-\d+(\||$)|^fi:\d+$/;

/**
 * Compare every row of `src` (carried tables) with the row of the same name in
 * `dst`. Returns { rows, diffs (first 30), diffCount, dropped, translated, orphans }.
 * `strict`: every number that is a row number of `src` must name the same row
 * in `dst`, also when it reads the same (for libraries whose numbers never
 * overlap; in a real library small counts and pages share numbers with rows).
 */
function compareLibraries(src, dst, { onProgress, only = null, strict = false } = {}) {
    const idTables = W.WIRE_TABLES.filter(t => hasId(src, t));
    const memo = (conn) => {
        const cache = new Map(), stmts = new Map();
        const stmt = (t) => {
            if (!stmts.has(t)) stmts.set(t, conn.prepare(`SELECT uuid FROM "${t}" WHERE id = ?`).pluck());
            return stmts.get(t);
        };
        return (t, id) => {
            const k = `${t}|${id}`;
            if (!cache.has(k)) {
                if (cache.size > 200_000) cache.clear();
                cache.set(k, stmt(t).get(Number(id)) ?? null);
            }
            return cache.get(k);
        };
    };
    const srcUuid = memo(src), dstUuid = memo(dst);
    let translated = 0, dropped = 0, orphans = 0, diffCount = 0, rows = 0;
    const diffs = [];
    const diff = (where, a, b) => { diffCount++; if (diffs.length < 30) diffs.push({ where, src: String(a).slice(0, 160), dst: String(b).slice(0, 160) }); };
    // A uuid that names no row on its side: a stand-in for a row that is gone.
    const namesNothing = (u) => !idTables.some(t => dst.prepare(`SELECT 1 FROM "${t}" WHERE uuid = ?`).pluck().get(u));
    // Two numbers, or a number and a uuid, that name one row (or a gone row
    // and its stand-in, counted).
    const same = (a, b) => {
        if (typeof b === 'string' && W.isUuid(b) && isDigits(a)) {
            if (idTables.some(t => srcUuid(t, a) === b)) { translated++; return true; }
            if (namesNothing(b)) { orphans++; return true; }
            return false;
        }
        if (!isDigits(a) || !isDigits(b)) return false;
        const hit = idTables.some(t => { const u = srcUuid(t, a); return u && u === dstUuid(t, b); });
        if (hit) translated++;
        return hit;
    };
    // A number that reads the same on both sides but names a row of `src`.
    const namesRow = (a) => strict && isDigits(a) && idTables.some(t => srcUuid(t, a));
    const sameText = (a, b) => {
        const x = String(a).split(UUID_OR_NUMBER), y = String(b).split(UUID_OR_NUMBER);
        if (x.length !== y.length) return false;
        return x.every((p, i) => (p === y[i] && !(i % 2 === 1 && namesRow(p))) || (i % 2 === 1 && same(p, y[i])));
    };
    const walk = (a, b, where) => {
        if (a === b && !namesRow(a) && !(typeof a === 'string' && strict && /\d/.test(a))) return;
        if (a === b && namesRow(a)) { if (!same(a, b)) diff(where, a, b); return; }
        if (a != null && (b === null || b === undefined)) {
            if (typeof a === 'string' && STREAM_REF.test(a)) { dropped++; return; }
            diff(where, a, b); return;
        }
        if (Array.isArray(a) && Array.isArray(b)) {
            if (a.length !== b.length) { diff(where, JSON.stringify(a), JSON.stringify(b)); return; }
            a.forEach((x, i) => walk(x, b[i], `${where}[${i}]`));
            return;
        }
        if (a && b && typeof a === 'object' && typeof b === 'object') {
            const bk = Object.keys(b);
            const used = new Set();
            for (const [k, x] of Object.entries(a)) {
                let k2 = Object.hasOwn(b, k) && !namesRow(k) ? k : bk.find(y => !used.has(y) && same(k, y));
                if (k2 === undefined) {
                    if (typeof x === 'string' && STREAM_REF.test(x)) { dropped++; continue; }
                    diff(`${where}.${k}`, x, undefined); continue;
                }
                used.add(k2);
                walk(x, b[k2], `${where}.${k}`);
            }
            for (const k of bk) if (!used.has(k) && !Object.hasOwn(a, k)) diff(`${where}.${k}`, undefined, b[k]);
            return;
        }
        if (same(a, b)) return;
        if (typeof a === 'string' && typeof b === 'string' && sameText(a, b)) return;
        diff(where, a, b);
    };
    const parse = (v) => {
        if (typeof v !== 'string' || !/^[[{]/.test(v)) return undefined;
        try { return JSON.parse(v); } catch { return undefined; }
    };
    for (const t of W.WIRE_TABLES) {
        if (t === 'settings') {
            for (const r of src.prepare('SELECT key, value FROM settings').all()) {
                if (only && !only.has(`settings:${r.key}`)) continue;
                if (!SETTING_SCOPES.library.includes(r.key) && !SETTING_SCOPES.library.some(p => p.endsWith('_') && r.key.startsWith(p))) continue;
                rows++;
                const v = dst.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(r.key);
                if (v !== r.value) diff(`settings.${r.key}`, r.value, v);
            }
            continue;
        }
        const pointers = pointersOf(src, t);
        const cols = columnsOf(src, t).map(c => c.name).filter(c => !['id', 'uuid'].includes(c) && !(DEVICE_COLUMNS[t] || []).includes(c));
        const other = dst.prepare(`SELECT * FROM "${t}" WHERE uuid = ?`);
        // A page of row names, each row read on its own: a page of whole
        // documents could outgrow the heap.
        const SLICE = 2_000;
        const page = src.prepare(`SELECT rowid FROM "${t}" WHERE uuid IS NOT NULL ORDER BY rowid LIMIT ? OFFSET ?`).pluck();
        const one = src.prepare(`SELECT * FROM "${t}" WHERE rowid = ?`);
        for (let off = 0; ; off += SLICE) {
            const batch = page.all(SLICE, off);
            for (const rowid of batch) {
                const a = one.get(rowid);
                if (only && !only.has(a.uuid)) continue;
                rows++;
                const b = other.get(a.uuid);
                if (!b) { diff(`${t} ${a.uuid}`, 'row', 'missing'); continue; }
                for (const c of cols) {
                    const where = `${t}.${c} ${a.uuid}`;
                    if (pointers.has(c)) {
                        const to = pointers.get(c);
                        if (CACHE_TABLES.has(to)) { if (b[c] != null) diff(where, a[c], b[c]); else if (a[c] != null) dropped++; continue; }
                        const ua = a[c] == null ? null
                            : MARKS[t]?.[c] ? src.prepare(`SELECT uuid FROM "${to}" WHERE id <= ? ORDER BY id DESC LIMIT 1`).pluck().get(a[c]) ?? null
                                : srcUuid(to, a[c]);
                        const ub = b[c] == null ? null : dstUuid(to, b[c]);
                        if (ua !== ub || (a[c] == null) !== (b[c] == null)) diff(where, `${a[c]}→${ua}`, `${b[c]}→${ub}`);
                        else if (a[c] != null) translated++;
                        continue;
                    }
                    if (a[c] === b[c] && !namesRow(a[c]) && !(strict && typeof a[c] === 'string' && /\d/.test(a[c]))) continue;
                    const ja = parse(a[c]), jb = parse(b[c]);
                    if (ja !== undefined && jb !== undefined) walk(ja, jb, where);
                    else walk(a[c], b[c], where);
                }
            }
            onProgress?.();
            if (batch.length < SLICE) break;
        }
    }
    return { rows, diffs, diffCount, dropped, translated, orphans };
}

// ---- the size run: its own process, a 256 MB heap ---------------------------------------
if (process.argv[2] === '--size-run') {
    const [, , , srcFile, dstFile] = process.argv;
    const v8 = await import('node:v8');
    let peak = 0, rssPeak = 0;
    const phases = {};
    const sample = (phase) => {
        peak = Math.max(peak, v8.getHeapStatistics().used_heap_size);
        const rss = process.memoryUsage().rss;
        rssPeak = Math.max(rssPeak, rss);
        if (phase) phases[phase] = Math.max(phases[phase] || 0, Math.round(rss / 1048576));
    };
    sample('start');
    const src = new Database(srcFile);
    src.pragma('foreign_keys = ON');
    enableSync(src);
    const dst = new Database(dstFile);
    dst.pragma('foreign_keys = ON');
    const t0 = performance.now();
    const ctx = wctx(src);
    const into = wctx(dst);
    let sent = 0, bytes = 0, written = 0;
    const refused = [];
    // A receiver takes a batch of at most 2,000 rows or 16 MB, whichever comes first.
    let batch = [], batchBytes = 0;
    const flush = () => {
        const r = apply(dst, batch, into);
        written += r.written;
        refused.push(...r.refused.slice(0, 20 - Math.min(20, refused.length)));
        refused.total = (refused.total || 0) + r.refused.length;
        batch = [];
        batchBytes = 0;
        sample('send');
    };
    for (const row of W.encodeLibrary(ctx)) {
        sent++;
        const size = JSON.stringify(row).length;
        bytes += size;
        if (batch.length && (batch.length >= 2_000 || batchBytes + size > 16 * 1048576)) flush();
        batch.push(row);
        batchBytes += size;
    }
    flush();
    const t1 = performance.now();
    const cmp = compareLibraries(src, dst, { onProgress: () => sample('compare') });
    const t2 = performance.now();
    sample();
    // A key named like a row number (`id`, `…Id`, `…_id`) holding a number,
    // in JSON the declaration names no site in: a family it missed.
    const undeclared = new Set();
    for (const t of W.WIRE_TABLES) {
        for (const [c, spec] of Object.entries(W.WIRE[t])) {
            if (spec.kind !== 'json') continue;
            const sites = new Set(spec.ids.map(s => s.at));
            const walk = (v, path) => {
                if (Array.isArray(v)) { for (const x of v) walk(x, `${path}[]`); return; }
                if (!v || typeof v !== 'object') return;
                for (const [k, x] of Object.entries(v)) {
                    const at = /^\d+$/.test(k) ? `${path}.*` : `${path}.${k}`;
                    if (/^(id|.*Id|.*_id)$/.test(k) && isDigits(x) && !sites.has(at)) undeclared.add(`${t}.${c} ${at}`);
                    walk(x, at);
                }
            };
            for (const raw of src.prepare(`SELECT "${c}" FROM "${t}" WHERE "${c}" LIKE '%id"%' OR "${c}" LIKE '%Id"%'`).pluck().iterate()) {
                try { walk(JSON.parse(raw), '$'); } catch { /* not JSON: the reader refuses it */ }
            }
        }
    }
    console.log(JSON.stringify({
        undeclaredIdKeys: [...undeclared],
        sent, written, refusedTotal: refused.total || 0, refused, payloadMB: +(bytes / 1e6).toFixed(1),
        cards: src.prepare('SELECT COUNT(*) FROM flashcards').pluck().get(),
        sendMs: Math.round(t1 - t0), compareMs: Math.round(t2 - t1),
        heapPeakMB: +(peak / 1048576).toFixed(1), rssPeakMB: Math.round(rssPeak / 1048576), phases, maxRssMB: +(process.resourceUsage().maxRSS / 1024).toFixed(1),
        compared: cmp.rows, diffCount: cmp.diffCount, diffs: cmp.diffs, dropped: cmp.dropped, translated: cmp.translated,
        left: { dropped: [...ctx.left.dropped], dangling: [...ctx.left.dangling] },
    }));
    process.exit(0);
}

// ============================================================================
const scratch = mkdtempSync(join(tmpdir(), 'sync-wire-gates-'));
// The scratch goes whatever stops the run: with --library it holds a copy of a library.
process.on('exit', () => {
    for (const c of opened) { try { c.close(); } catch { /* already closed */ } }
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* a file the app's module still holds */ }
});
// The owners of the copied lists open a library when imported: a scratch one,
// its credentials file beside it.
process.env.DB_PATH = join(scratch, 'owners.db');
process.env.VAULT_ROOT = join(scratch, 'vault-owners');
process.env.SECRETS_PATH = join(scratch, 'owners.secrets.json');
opened.add((await import(B + 'database.js')).default);
const fresh = boot(join(scratch, 'fresh.db'), join(scratch, 'vault-fresh'));

console.log('--- the declaration: every column of a carried table, and nothing else ---');
check('the carried tables and the later ones are the travelling tables',
    [...W.WIRE_TABLES, ...Object.keys(W.LATER_TABLES)].sort(), [...TRAVELLING_TABLES].sort());
check('...39 travel, 33 in this protocol', [TRAVELLING_TABLES.length, W.WIRE_TABLES.length], [39, 33]);
check('no model set-up table is carried', W.WIRE_TABLES.filter(t => SYNC_TABLES[t].class === 'config'), []);
check('every column of every carried table is declared (its id and its name aside)',
    W.WIRE_TABLES.flatMap(t => columnsOf(fresh, t).map(c => c.name)
        .filter(c => !['id', 'uuid'].includes(c) && !(t === 'settings' && c === 'key'))
        .filter(c => !Object.hasOwn(W.WIRE[t], c)).map(c => `${t}.${c}`)), []);
check('every declared column exists',
    W.WIRE_TABLES.flatMap(t => Object.keys(W.WIRE[t]).filter(c => !columnsOf(fresh, t).some(x => x.name === c)).map(c => `${t}.${c}`)), []);
check('a carried table is named by a uuid (settings by its key)',
    W.WIRE_TABLES.filter(t => t !== 'settings' && !columnsOf(fresh, t).some(c => c.name === 'uuid')), []);
{
    const declared = (t, c) => W.WIRE[t][c];
    const want = [], got = [];
    for (const t of W.WIRE_TABLES) {
        for (const [c, to] of pointersOf(fresh, t)) {
            const s = declared(t, c);
            want.push(`${t}.${c}→${to}`);
            got.push(`${t}.${c}→${s?.to ?? s?.kind}`);
        }
    }
    check('every foreign key, derived name\'s parent and declared pointer is a pointer on the wire, to the same table', got, want);
    check('...and every pointer on the wire is one of them',
        W.WIRE_TABLES.flatMap(t => Object.entries(W.WIRE[t]).filter(([c, s]) => ['ref', 'mark', 'dropped'].includes(s.kind) && !pointersOf(fresh, t).has(c)).map(([c]) => `${t}.${c}`)), []);
    check('a pointer at a cache is dropped, any other is sent',
        W.WIRE_TABLES.flatMap(t => Object.entries(W.WIRE[t]).filter(([, s]) => ['ref', 'mark', 'dropped'].includes(s.kind))
            .filter(([, s]) => (s.kind === 'dropped') !== CACHE_TABLES.has(s.to)).map(([c]) => `${t}.${c}`)), []);
    check('every integer `_id` column is a pointer',
        W.WIRE_TABLES.flatMap(t => columnsOf(fresh, t).filter(c => /_id$/.test(c.name) && /INT/i.test(c.type))
            .filter(c => !['ref', 'mark', 'dropped'].includes(declared(t, c.name)?.kind)).map(c => `${t}.${c.name}`)), []);
    const order = (t) => W.WIRE_TABLES.indexOf(t);
    check('every pointer, in a column or inside JSON and text, names a table sent earlier, its own, or a cache (or its column is sent last)',
        W.declaredPointers().filter(p => !(p.kind === 'dropped' || p.kind === 'cache' || CACHE_TABLES.has(p.to))
            && !(order(p.to) >= 0 && order(p.to) <= order(p.table))
            && !(order(p.to) > order(p.table) && W.LATE_COLUMNS[p.table]?.includes(p.column) && p.kind !== 'ref')).map(p => `${p.table}.${p.column} ${p.at ?? ''}→${p.to}`), []);
    check('...a table it names has an id and a uuid',
        [...new Set(W.declaredPointers().filter(p => !CACHE_TABLES.has(p.to)).map(p => p.to))]
            .filter(t => !hasId(fresh, t) || !columnsOf(fresh, t).some(c => c.name === 'uuid')), []);
    check('this computer\'s own columns stay home, and only they',
        Object.fromEntries(W.WIRE_TABLES.map(t => [t, Object.entries(W.WIRE[t]).filter(([, s]) => s.kind === 'local').map(([c]) => c)]).filter(([, v]) => v.length)),
        DEVICE_COLUMNS);
}
{
    const owners = {};
    for (const name of Object.keys(W.OWNED_LISTS)) {
        const [file, exp] = name.split('#');
        owners[name] = [...(await import(B + file))[exp]];
    }
    check('lists copied from their owners agree with them', owners, W.OWNED_LISTS);
    const { CLOCK_SKEW_MS } = await import(B + 'scheduleBounds.js');
    const { MAX_ROW_MS } = await import(B + 'studyTime.js');
    check('...and so do the clock skew and the hour of study time', [W.CLOCK_SKEW_MS, W.HOUR_MS], [CLOCK_SKEW_MS, MAX_ROW_MS]);
}
check('every library setting has a check on arrival',
    SETTING_SCOPES.library.filter(k => !settingSpec(k)?.validate && !W.SERVER_SETTING_CHECKS[k]), []);
check('the declaration\'s digest is the one recorded for its protocol (a changed declaration is a new protocol)',
    W.declarationDigest(), W.DECLARATION_DIGESTS[W.WIRE_PROTOCOL]);
{
    // A check made with limits (a setting's range, a JSON setting's length and
    // shape) is digested with them: a changed limit is a changed declaration.
    const { numberIn, jsonCheck } = W.CHECK_MAKERS;
    const isObj = (v) => typeof v === 'object', isArr = (v) => Array.isArray(v);
    check('...the limits a check was made with are part of the digest', [
        W.specText(numberIn(0.5, 0.999)) === W.specText(numberIn(0.5, 0.99)),
        W.specText(numberIn(0, 10, true)) === W.specText(numberIn(0, 10)),
        W.specText(jsonCheck(4_096, isObj)) === W.specText(jsonCheck(8_192, isObj)),
        W.specText(jsonCheck(4_096, isObj)) === W.specText(jsonCheck(4_096, isArr)),
        W.specText(numberIn(0, 10)) === W.specText(numberIn(0, 10)),
    ], [false, false, false, false, true]);
}
check('every reason a sender can be shown is in the list once',
    W.REASONS.filter((r, i) => W.REASONS.indexOf(r) !== i), []);

// ============================================================================
console.log('--- two libraries whose row numbers never overlap ---');
const libA = boot(join(scratch, 'a.db'), join(scratch, 'vault-a'));
const libB = boot(join(scratch, 'b.db'), join(scratch, 'vault-b'));
const idsA = fillLibrary(libA, 2_000_000_000);
fillLibrary(libB, 3_000_000_000);

console.log('--- the forms one at a time ---');
{
    // A place mark survives its row: through a review that was undone it marks
    // the review before it.
    const ctx = wctx(libA);
    const [R1, R2] = idsA.review_log;
    const r1 = uuidOfRow(libA, 'review_log', R1);
    check('a place mark at a row that exists is that row', ctx.markOf('review_log', R2), uuidOfRow(libA, 'review_log', R2));
    check('...at a number with no row, the row before it', ctx.markOf('review_log', R2 + 1_000), uuidOfRow(libA, 'review_log', R2));
    check('...before the first row, no row', ctx.markOf('review_log', R1 - 1), null);
    void r1;
    const claim = libA.prepare('SELECT * FROM mastery_claims WHERE id = ?').get(idsA.mastery_claims[1]);
    check('...a mark before every row (claims.js writes 0) travels as 0, not as nothing',
        [claim.evidence_mark, W.encodeRow(ctx, 'mastery_claims', claim).v.evidence_mark], [0, 0]);
    const row = libA.prepare('SELECT * FROM mastery_evidence WHERE id = ?').get(idsA.mastery_evidence[0]);
    const enc = W.encodeRow(ctx, 'mastery_evidence', { ...row, metadata: JSON.stringify({ quiz_id: 999_999_999, through: 5 }) });
    check('a number that names no row is sent as nothing, and counted; a mark before every row as 0',
        [JSON.parse(enc.v.metadata), ctx.left.dangling.get('mastery_evidence.metadata $.quiz_id')], [{ quiz_id: null, through: 0 }, 1]);
    // shortCourses.js: a course made from a chat's attachment names it by
    // number; attachments wait for a later protocol, so the name stays home.
    const course = libA.prepare('SELECT * FROM projects WHERE id = ?').get(idsA.projects[0]);
    const madeFrom = { kind: 'file', title: 'Notes', parts: [[1, 2]], topics: ['A'], attachment: 12 };
    const sentCourse = W.encodeRow(wctx(libA), 'projects', { ...course, made_from: JSON.stringify(madeFrom) });
    const { attachment, ...kept } = madeFrom;
    void attachment;
    check('a course\'s attachment number stays home, the rest of where it was made from travels',
        JSON.parse(sentCourse.v.made_from), kept);
    const asSent = (made_from) => W.readRow(wctx(libB), { t: 'projects', k: randomUUID(), v: { ...sentCourse.v, baseline_schedule: null, insights: null, made_from } });
    check('...and one that arrives is refused, never read as this library\'s number',
        [asSent(JSON.stringify(madeFrom)), asSent(JSON.stringify(kept))].map(r => (r.ok ? 'written' : `${r.reason} ${r.column}`)),
        ['bad_value made_from', 'written']);
    const answer = libA.prepare('SELECT * FROM answer_log WHERE attempt_id LIKE ? ORDER BY id').all('probe:2990000000:%');
    const [g1, g2] = answer.map(r => W.encodeRow(ctx, 'answer_log', r).v.attempt_id);
    check('answers of a probe that is gone keep one attempt name, a stand-in uuid',
        [answer.length, g1 === g2, /^probe:[0-9a-f-]{36}:1$/.test(g1)], [2, true, true]);
}

enableSync(libA);
enableSync(libB);
libA.prepare('DELETE FROM sync_changes').run();
libB.prepare('DELETE FROM sync_changes').run();
const ownA = ownRows(libA), ownB = ownRows(libB);
const encodeAll = (conn) => { const ctx = wctx(conn); return { rows: [...W.encodeLibrary(ctx)], ctx }; };
const sentA = encodeAll(libA), sentB = encodeAll(libB);
check('every carried table has rows in the payload',
    W.WIRE_TABLES.filter(t => !sentA.rows.some(r => r.t === t)), []);
{
    const numbers = new Set([...rowNumbers(libA), ...rowNumbers(libB)]);
    const leaks = [];
    for (const r of [...sentA.rows, ...sentB.rows]) {
        for (const n of numbersIn(r.v)) if (numbers.has(n)) leaks.push(`${r.t}: ${n}`);
    }
    check('no number in any payload is a row number of either library', leaks, []);
}
check('what was left out is the stream\'s rows; answers of gone rows travel with stand-ins',
    { dropped: Object.fromEntries(sentA.ctx.left.dropped), dangling: Object.fromEntries(sentA.ctx.left.dangling) },
    {
        dropped: {
            'paper_attempts.feed_item_id': 1, 'mastery_evidence.metadata $.key': 2,
            'answer_attempts.subject': 2, 'answer_log.item_ref': 1,
        },
        // the answers of the gone probe and paper attempt, sent with stand-ins
        dangling: { 'answer_log.attempt_id': 3 },
    });
{
    const intoB = apply(libB, sentA.rows);
    check('A\'s rows arrive in B, none refused', { written: intoB.written, refused: intoB.refused }, { written: sentA.rows.length, refused: [] });
    check('...and leave no line in B\'s change list', libB.prepare('SELECT COUNT(*) FROM sync_changes').pluck().get(), 0);
    const intoA = apply(libA, sentB.rows);
    check('B\'s rows arrive in A, none refused', { written: intoA.written, refused: intoA.refused }, { written: sentB.rows.length, refused: [] });
    const ab = compareLibraries(libA, libB, { only: ownA, strict: true }), ba = compareLibraries(libB, libA, { only: ownB, strict: true });
    check('every row of A reads the same in B', ab.diffs, []);
    check('every row of B reads the same in A', ba.diffs, []);
    check('...the comparison saw translated numbers, dropped stream refs and stand-ins for gone rows',
        [ab.translated > 50, ab.dropped, ba.dropped, ab.orphans, ba.orphans], [true, 6, 6, 3, 3]);
    const again = apply(libB, sentA.rows);
    check('the same rows sent again change nothing',
        [again.refused.length, compareLibraries(libA, libB, { only: ownA, strict: true }).diffCount, libB.prepare('SELECT COUNT(*) FROM flashcards').pluck().get()],
        [0, 0, libA.prepare('SELECT COUNT(*) FROM flashcards').pluck().get()]);
    // A column sent in the last pass that is empty at the sender empties it here.
    const course = libA.prepare('SELECT uuid FROM projects WHERE id = ?').pluck().get(idsA.projects[1]);
    quietly(libA, () => libA.prepare('UPDATE projects SET baseline_schedule = NULL, insights = NULL WHERE uuid = ?').run(course));
    quietly(libB, () => libB.prepare('UPDATE projects SET baseline_schedule = ? WHERE uuid = ?').run('{"nodes":{}}', course));
    const late = [...W.encodeLibrary(wctx(libA))].filter(r => r.t === 'projects' && r.k === course && 'baseline_schedule' in r.v);
    apply(libB, late);
    check('a course\'s schedule cleared at the sender is cleared on arrival',
        [late.length, libB.prepare('SELECT baseline_schedule FROM projects WHERE uuid = ?').pluck().get(course)], [1, null]);
    check('both libraries stay whole', [libA.pragma('foreign_key_check').length, libB.pragma('foreign_key_check').length,
        libB.pragma('integrity_check', { simple: true })], [0, 0, 'ok']);
}

// ============================================================================
console.log('--- every reason a row can earn ---');
{
    const base = sentA.rows.find(r => r.t === 'nodes' && r.v.parent_id);
    const node = (v, extra = {}) => ({ t: 'nodes', k: randomUUID(), v: { ...base.v, ...v }, ...extra });
    const ctx = wctx(libB);
    const reasonOf = (w) => { const r = W.readRow(ctx, w); return r.ok ? 'written' : `${r.reason}${r.column ? ` ${r.column}` : ''}`; };
    const future = new Date(NOW + 2 * 86_400_000).toISOString();
    const otherCourse = sentA.rows.find(r => r.t === 'projects' && r.k !== base.v.project_id).k;
    const { device: _device, ...noDevice } = sentA.rows.find(r => r.t === 'study_time').v;
    void _device;
    const rating = sentA.rows.find(r => r.t === 'lesson_ratings');
    const cases = {
        'a table that does not exist': [{ t: 'nope', k: randomUUID(), v: {} }, 'unknown_table'],
        'a table that stays home': [{ t: 'auth_sessions', k: randomUUID(), v: {} }, 'unknown_table'],
        'a chat, which waits for a later protocol': [{ t: 'chat_messages', k: randomUUID(), v: {} }, 'unknown_table'],
        'a column the declaration does not name': [node({ bogus: 1 }), 'unknown_column bogus'],
        'the row number itself': [node({ id: 5 }), 'unknown_column id'],
        'a column that stays on its computer': [node({ chat_draft: 'hi' }), 'unknown_column chat_draft'],
        'a setting that stays on its computer': [{ t: 'settings', k: 'theme', v: { value: 'dark' } }, 'unknown_column key'],
        'a name that is not a lowercase uuid': [node({}, { k: randomUUID().toUpperCase() }), 'bad_value uuid'],
        'text where a number belongs': [node({ position: '3' }), 'bad_value position'],
        'a status from no list': [node({ status: 'done!' }), 'bad_value status'],
        'a pointer sent as a row number': [node({ project_id: 42 }), 'bad_value project_id'],
        'a time that is no time': [node({ created_at: '2026-13-45 10:00:00' }), 'bad_value created_at'],
        'JSON that does not parse': [node({ generated_by: '{nope' }), 'bad_value generated_by'],
        'a row number inside JSON': [{ ...sentA.rows.find(r => r.t === 'lessons' && r.v.meta?.includes('documentId')), k: randomUUID() }, null],
        'a value a setting\'s own check refuses': [{ t: 'settings', k: 'mastery_threshold', v: { value: 'lots' } }, 'bad_value value'],
        'a new row missing a column it needs': [{ t: 'nodes', k: randomUUID(), v: { title: 't' } }, 'bad_value project_id'],
        'a pointer at a row this library does not have': [node({ parent_id: randomUUID() }), 'parent_missing parent_id'],
        'a course setting for a course this library does not have': [{ t: 'settings', k: `deck_new_per_day_${randomUUID()}`, v: { value: '10' } }, 'parent_missing key'],
        'a time a day and more ahead': [node({ created_at: future }), 'too_far_ahead created_at'],
        'a time SQLite cannot read (offset without its colon)': [node({ created_at: '2026-12-01T10:00+0100' }), 'bad_value created_at'],
        'the widest offset SQLite reads (+14:00)': [node({ created_at: '2026-12-01T10:00+14:00' }), 'written'],
        '...one past it, which SQLite reads as no time (+15:00)': [node({ created_at: '2026-12-01T10:00+15:00' }), 'bad_value created_at'],
        '...in a setting that holds a time too': [{ t: 'settings', k: 'first_lesson_read_at', v: { value: '2026-12-01T10:00-15:00' } }, 'bad_value value'],
        'a new topic under a topic of another course': [node({ project_id: otherCourse }), 'bad_value parent_id'],
        'a topic moved to another course without its parent': [{ t: 'nodes', k: base.k, v: { project_id: otherCourse } }, 'bad_value parent_id'],
        'a new study-time row that does not name its device': [{ t: 'study_time', k: randomUUID(), v: noDevice }, 'bad_value device'],
        'a day no calendar has': [node({ created_at: '2026-02-31 10:00:00' }), 'bad_value created_at'],
        'a delete mark naming no content table': [node({ deleted_by: `__proto__:${randomUUID()}` }), 'bad_value deleted_by'],
        '...or a sync table': [node({ deleted_by: `sync_changes:${randomUUID()}` }), 'bad_value deleted_by'],
        'a topic moved under itself': [{ t: 'nodes', k: base.k, v: { parent_id: base.k } }, 'bad_value parent_id'],
        'a topic moved under its own child': [{ t: 'nodes', k: base.v.parent_id, v: { parent_id: base.k } }, 'bad_value parent_id'],
        'a rating named by no lesson part of its own': [{ ...rating, k: randomUUID() }, 'bad_value lesson_id'],
        '...or put in another topic': [{ ...rating, v: { ...rating.v, node_id: base.k } }, 'bad_value node_id'],
        '...or with a word that is no rating': [{ ...rating, v: { ...rating.v, rating: 'great' } }, 'bad_value rating'],
        'a rating whose lesson part is no longer kept': [{ ...rating, k: randomUUID(), v: { ...rating.v, lesson_id: null } }, 'written'],
        'a table name nested 100,000 deep': [{ t: deepArray(100_000), k: randomUUID(), v: {} }, 'unknown_table'],
    };
    // A row number where JSON names a row: the lesson part's source by number.
    const lesson = cases['a row number inside JSON'][0];
    lesson.v = { ...lesson.v, meta: JSON.stringify({ ...JSON.parse(lesson.v.meta), sources: [{ documentId: 7, page: 1 }] }) };
    cases['a row number inside JSON'][1] = 'bad_value meta';
    const got = {}, want = {};
    for (const [name, [w, expect]] of Object.entries(cases)) { got[name] = reasonOf(w); want[name] = expect; }
    check('each malformed row is refused with its reason and column', got, want);
    check('a sender a protocol ahead is told the receiver must update',
        W.checkProtocol(W.WIRE_PROTOCOL + 1)?.reason + ' ' + W.checkProtocol(W.WIRE_PROTOCOL + 1)?.side, 'update_needed receiver');
    check('...one two behind, that it must', W.checkProtocol(W.WIRE_PROTOCOL - 2)?.side, 'sender');
    check('...this protocol and the one before are served', [W.checkProtocol(W.WIRE_PROTOCOL), W.checkProtocol(W.WIRE_PROTOCOL - 1)], [null, null]);
    check('the reasons the master and the site give later are in the list already',
        ['gone', 'over_plan'].every(r => W.REASONS.includes(r)), true);
    // Study time: one device, one hour, at most an hour over every topic.
    const st = sentA.rows.find(r => r.t === 'study_time');
    const device = randomUUID();
    const one = (ms) => ({ t: 'study_time', k: randomUUID(), v: { ...st.v, device, active_ms: ms, activity: 'reading' } });
    const forty = one(40 * 60_000);
    check('study time within the hour is written', apply(libB, [forty]).refused, []);
    check('...a second row that takes the device past the hour is refused',
        apply(libB, [{ ...one(30 * 60_000), v: { ...one(0).v, active_ms: 30 * 60_000, activity: 'cards' } }]).refused.map(r => `${r.reason} ${r.column}`), ['bad_value active_ms']);
    check('...one that keeps it inside is written',
        apply(libB, [{ ...one(15 * 60_000), v: { ...one(0).v, active_ms: 15 * 60_000, activity: 'cards' } }]).refused, []);
    check('...and an update of one column that takes it past is refused too',
        apply(libB, [{ t: 'study_time', k: forty.k, v: { active_ms: 50 * 60_000 } }]).refused.map(r => `${r.reason} ${r.column}`), ['bad_value active_ms']);
    // decks.js compares a due date with its clock as text: it is kept in one form.
    const card = sentA.rows.find(r => r.t === 'flashcards');
    const due = (next_review) => W.readRow(ctx, { t: 'flashcards', k: card.k, v: { next_review } }).row?.next_review;
    check('a due date arrives in the form the deck compares, whatever form it was sent in',
        ['2026-12-20T09:00:00+02:00', '2026-12-20 07:00:00', '2026-12-20T07:00Z', '9999-12-31T00:00:00Z', '2026-12-20T07:00:00.000Z'].map(due),
        ['2026-12-20T07:00:00.000Z', '2026-12-20T07:00:00.000Z', '2026-12-20T07:00:00.000Z', '9999-12-31T00:00:00.000Z', '2026-12-20T07:00:00.000Z']);
}
{
    // A library that runs out of room is the receiver's trouble, not the
    // row's: the batch throws for the caller to try again, nothing is refused.
    const full = boot(join(scratch, 'full.db'), join(scratch, 'vault-full'));
    full.pragma(`max_page_count = ${full.pragma('page_count', { simple: true })}`);
    const course = { ...sentA.rows.find(r => r.t === 'projects'), k: randomUUID() };
    course.v = { ...course.v, baseline_schedule: null, insights: null, description: 'x'.repeat(150_000) };
    let thrown = null, result = null;
    try { result = apply(full, [course]); } catch (e) { thrown = e?.code ?? String(e); }
    check('a library out of room throws for the caller to retry; the row is not refused as bad', [thrown, result], ['SQLITE_FULL', null]);
    // Topics already in a cycle (a broken library) have no place in a parents-first
    // order: they stay home, counted, never dropped without a word.
    full.pragma('max_page_count = 1073741823');
    const home = makeRow(full, 'projects');
    const a = makeRow(full, 'nodes', { project_id: home, parent_id: null });
    const b = makeRow(full, 'nodes', { project_id: home, parent_id: a });
    makeRow(full, 'nodes', { project_id: home, parent_id: null });
    full.prepare('UPDATE nodes SET parent_id = ? WHERE id = ?').run(b, a);
    const ctx = wctx(full);
    check('topics in a cycle stay home and are counted', [[...W.encodeTable(ctx, 'nodes')].length, ctx.left.dangling.get('nodes.parent_id (in a cycle)')], [1, 2]);
    full.close();
}

// ============================================================================
console.log('--- the fuzz: malformed and hostile rows ---');
{
    let seed = 0x5eed;
    const rand = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const pick = (a) => a[Math.floor(rand() * a.length)];
    const nodeUuid = sentA.rows.find(r => r.t === 'nodes').k;
    const HOSTILE = [
        null, 0, -1, 1.5, 2 ** 53, -(2 ** 60), Number.NaN, Number.POSITIVE_INFINITY, true, '', ' ', 'x'.repeat(5_000_001),
        "'; DROP TABLE nodes; --", 'Robert"); DELETE FROM settings; --', '\u0000', '\ud800', '0x10', '1e3',
        randomUUID(), randomUUID().toUpperCase(), nodeUuid, `${nodeUuid}x`, '9999-12-31T00:00:00.000Z', '2026-02-30',
        new Date(NOW + 3 * 86_400_000).toISOString(), '{"__proto__":{"admin":true}}', '{"constructor":{"prototype":{}}}',
        '[' .repeat(2_000) + ']'.repeat(2_000), '{"documentId":12}', '[{"node_id":12}]', 'fi-12', 'quiz:12', 'probe:1:2', 'drill:1:k:c2',
        [], {}, { a: 1 }, [1, 2], '{"nodes":{"12":{}}}', 'c12',
    ];
    const tables = [...W.WIRE_TABLES, 'nope', 'sqlite_master', 'chat_messages', 'auth_sessions', 'ai_connections', '__proto__', 'constructor',
        deepArray(100_000), { t: 'nodes' }, 7, null];
    // Per table: a carried table's own columns on the rows it had, every row of any other.
    const fingerprint = (conn, upTo = {}) => {
        const out = {};
        for (const t of conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all()) {
            if (/^sync_|_fts(_|$)/.test(t)) continue;
            const h = createHash('sha256');
            let cols = '*', where = '';
            if (W.WIRE_TABLES.includes(t)) {
                const locals = Object.entries(W.WIRE[t]).filter(([, s]) => s.kind === 'local').map(([c]) => c);
                if (!locals.length) continue;
                cols = locals.map(c => `"${c}"`).join(', ');
                upTo[t] ??= conn.prepare(`SELECT COALESCE(MAX(rowid), 0) FROM "${t}"`).pluck().get();
                where = `WHERE rowid <= ${upTo[t]}`;
            }
            for (const r of conn.prepare(`SELECT ${cols} FROM "${t}" ${where} ORDER BY rowid`).raw().iterate()) h.update(JSON.stringify(r, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
            out[t] = h.digest('hex');
        }
        return out;
    };
    const upTo = {};
    const changedSince = (before) => { const now = fingerprint(libB, upTo); return Object.keys(now).filter(t => now[t] !== before[t]); };
    const before = fingerprint(libB, upTo);
    const tally = {};
    let crashed = null, accepted = 0, total = 0;
    const ctx = wctx(libB);
    for (let i = 0; i < 4_000; i++) {
        const base = structuredClone(pick(sentA.rows));
        const w = { ...base, k: rand() < 0.5 ? randomUUID() : base.k };
        const move = Math.floor(rand() * 8);
        if (move === 0) w.t = pick(tables);
        else if (move === 1) w.k = pick(HOSTILE);
        else if (move === 2) w.v = pick(HOSTILE);
        else if (move === 3) w.v = { ...w.v, [pick(['id', 'rowid', 'bogus', 'ai_generating', '"; DROP TABLE x; --', '__proto__', 'uuid'])]: pick(HOSTILE) };
        else if (move === 4) w.extra = pick(HOSTILE);
        else if (w.v && typeof w.v === 'object') {
            const cols = Object.keys(w.v);
            for (let n = 1 + Math.floor(rand() * 3); n > 0 && cols.length; n--) w.v[pick(cols)] = pick(HOSTILE);
        }
        total++;
        try {
            const r = W.readRow(ctx, w);
            if (r.ok) {
                accepted++;
                const applied = apply(libB, [w], ctx);
                for (const x of applied.refused) tally[x.reason] = (tally[x.reason] || 0) + 1;
            } else tally[r.reason] = (tally[r.reason] || 0) + 1;
        } catch (e) {
            crashed ??= `${e?.stack?.split('\n').slice(0, 3).join(' | ')} on ${JSON.stringify(w).slice(0, 300)}`;
        }
    }
    check('no hostile row makes the reader or the writer throw', crashed, null);
    check('every refusal names a reason from the list', Object.keys(tally).filter(r => !W.REASONS.includes(r)), []);
    console.log(`        ${total} rows: ${accepted} passed every check, refused ${JSON.stringify(tally)}`);
    check('...and most were refused', accepted < total / 2, true);
    check('nothing outside the declaration changed (other tables, this computer\'s own columns)', changedSince(before), []);
    check('the library stays whole', [libB.pragma('foreign_key_check').length, libB.pragma('integrity_check', { simple: true })], [0, 'ok']);
    check('...and no line in its change list', libB.prepare('SELECT COUNT(*) FROM sync_changes').pluck().get(), 0);
}
libA.close();
libB.close();
fresh.close();

// ============================================================================
console.log('--- a library the size of a real one, inside a 256 MB heap ---');
{
    const libPath = process.argv[process.argv.indexOf('--library') + 1];
    const src = join(scratch, 'size-src.db');
    if (process.argv.includes('--library')) {
        const live = open(libPath, { readonly: true, fileMustExist: true });
        try { live.prepare('VACUUM INTO ?').run(src); } finally { live.close(); }
        boot(src, join(scratch, 'vault-size-src')).close();
    } else {
        const conn = boot(src, join(scratch, 'vault-size-src'));
        fillSize(conn);
        conn.close();
    }
    // The target's numbers start far from the source's, so a number carried
    // over untranslated cannot name the right row by chance.
    const dst = boot(join(scratch, 'size-dst.db'), join(scratch, 'vault-size-dst'));
    fillLibrary(dst, 7_000_000_000);
    dst.close();
    const r = spawnSync(process.execPath, ['--max-old-space-size=256', SELF, '--size-run', src, join(scratch, 'size-dst.db'), String(NOW)],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    let out = null;
    try { out = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* reported below */ }
    check('the run finishes inside a 256 MB heap', r.status, 0);
    if (!out) console.log(r.stderr.slice(-3000));
    else {
        console.log(`        ${out.cards} cards, ${out.sent} rows, ${out.payloadMB} MB on the wire: sent and written in ${out.sendMs} ms, compared in ${out.compareMs} ms; heap peak ${out.heapPeakMB} MB, process peak ${out.maxRssMB} MB (sampled ${JSON.stringify(out.phases)})`);
        console.log(`        left out: ${JSON.stringify(out.left)}`);
        check('...every row written, none refused', { written: out.written, refused: out.refused }, { written: out.sent, refused: [] });
        check('...and every row reads the same in the copy', out.diffs, []);
        console.log(`        compared ${out.compared} rows, ${out.translated} row numbers read through their uuids`);
        check('...a comparison that looked at rows and their pointers', out.compared > 0 && out.translated > 0, true);
        check('...a heap under 256 MB', out.heapPeakMB < 256, true);
        check('...no JSON in it holds a row number under a key the declaration does not name', out.undeclaredIdKeys, []);
    }
}
if (!process.argv.includes('--library')) {
    // Ten documents of 12 million characters, 120 MB of text, through a 96 MB
    // heap: neither the sender nor the receiver may hold a page of them at once.
    const src = join(scratch, 'docs-src.db'), dstFile = join(scratch, 'docs-dst.db');
    const conn = boot(src, join(scratch, 'vault-docs-src'));
    const course = makeRow(conn, 'projects');
    for (let i = 0; i < 10; i++) makeRow(conn, 'documents', { project_id: course, node_id: null, content: `page ${i} of a long book. `.repeat(480_000) });
    conn.close();
    boot(dstFile, join(scratch, 'vault-docs-dst')).close();
    const r = spawnSync(process.execPath, ['--max-old-space-size=96', SELF, '--size-run', src, dstFile, String(NOW)],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    let out = null;
    try { out = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* reported below */ }
    check('documents larger together than the heap go through it', r.status, 0);
    if (!out) console.log(r.stderr.slice(-1500));
    else {
        console.log(`        ${out.sent} rows, ${out.payloadMB} MB on the wire in ${out.sendMs} ms; heap peak ${out.heapPeakMB} MB`);
        check('...every row written and read the same', [out.written === out.sent, out.refused, out.diffs], [true, [], []]);
    }
}

/** A library shaped like a real one: 27 courses, 5,000 topics, 22,726 cards with media, reviews, evidence, documents. */
function fillSize(conn) {
    const tx = conn.transaction(() => {
        const projects = Array.from({ length: 27 }, () => makeRow(conn, 'projects'));
        const nodes = [];
        for (let i = 0; i < 5_000; i++) nodes.push(makeRow(conn, 'nodes', { project_id: projects[i % 27], parent_id: i >= 27 ? nodes[i - 27] : null, description: 'd'.repeat(300) }));
        const card = conn.prepare('INSERT INTO flashcards (node_id, front, back, extra, media, created_at, next_review, stability, fsrs_difficulty, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        const cards = [];
        for (let i = 0; i < 22_726; i++) {
            cards.push(Number(card.run(nodes[i % 5_000], `front ${i} `.repeat(8), `back ${i} `.repeat(12), 'e'.repeat(200),
                JSON.stringify({ front: [{ hash: createHash('sha256').update(String(i)).digest('hex'), kind: 'image' }] }),
                '2026-09-01 10:00:00', AT, 3.2, 5.1, 2).lastInsertRowid));
        }
        const review = conn.prepare('INSERT INTO review_log (card_id, reviewed_at, rating, state_before, elapsed_days, scheduled_days, stability_after, difficulty_after) VALUES (?, ?, ?, 2, 1, 1, 3, 5)');
        const reviews = [];
        for (let i = 0; i < 700; i++) reviews.push(Number(review.run(cards[i * 7], AT, 1 + (i % 4)).lastInsertRowid));
        for (let i = 0; i < 300; i++) {
            makeRow(conn, 'mastery_evidence', { node_id: nodes[i], metadata: JSON.stringify({ source: 'review', from: reviews[i], through: reviews[i + 1] }) });
        }
        for (let i = 0; i < 100; i++) makeRow(conn, 'documents', { project_id: projects[i % 27], node_id: null, content: 'page text '.repeat(10_000) });
        for (let i = 0; i < 600; i++) makeRow(conn, 'quizzes', { node_id: nodes[i], questions: JSON.stringify(Array.from({ length: 10 }, (_, k) => ({ question: `q${k} `.repeat(30), options: ['a', 'b', 'c'], correct_answer: 'a' }))) });
        for (let i = 0; i < 6_000; i++) makeRow(conn, 'resources', { node_id: nodes[i % 5_000] });
        for (let i = 0; i < 17_000; i++) makeRow(conn, 'media_files', { project_id: projects[i % 27] });
    });
    tx();
}

(await import(B + 'database.js')).default.close();
rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
