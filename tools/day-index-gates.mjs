#!/usr/bin/env node
/**
 * tools/day-index-gates.mjs — the day's counters read through an index.
 *
 * Run:  node tools/day-index-gates.mjs
 *
 * "Done today" is `IN_DAY(col)` (server/studyDay.js): `julianday(col)` between
 * the day's two instants, because the columns hold two shapes (`…T…Z` from JS
 * and NOW_ISO, `YYYY-MM-DD HH:MM:SS` from CURRENT_TIMESTAMP). Wrapped in a
 * function, the column cannot use a plain index, so each counter read every row
 * of its table: on a library of 22,700 cards the cards counter alone took 9 ms
 * of a 32 ms /api/today and 12 ms of /api/feed. An index on the same expression,
 * `julianday(col)`, serves the compare as it is written.
 *
 * Two things pinned here:
 *   1. every statement built from IN_DAY that /api/today, /api/feed (a topic's own page too) and the
 *      deck counts prepare SEARCHes the table holding the counted column and
 *      never SCANs it (EXPLAIN QUERY PLAN), and every IN_DAY call site in
 *      server/ is among them; the pace's earliest card, MIN(julianday(
 *      created_at)) on every feed, is read off its index too;
 *   2. the count did not change: for each counted column, rows in every stored
 *      shape at, just before and just after both ends of a day, in a zone whose
 *      day is 23 hours (New York, 8 March 2026) and one 5:45 ahead of UTC
 *      (Kathmandu), counted through the index equal the same query with
 *      NOT INDEXED (the full scan the code ran before) and the count JS makes
 *      from every stored value.
 *
 * Deterministic: a scratch database, no model, no network.
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'day-index-gates-'));
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

const db = (await import('../server/database.js')).default;
const { IN_DAY, dayBounds } = await import('../server/studyDay.js');

// Every statement IN_DAY went into, as prepared. Wrapped before the modules
// that prepare them are loaded.
const dayOf = (sql) => {
    const m = /julianday\(([\w.]+)\) >= julianday\(\?\) AND julianday\(\1\) < julianday\(\?\)/.exec(sql);
    return m ? m[1] : null;
};
// Keyed by the server line that prepared it, so two call sites with the same
// text are two. One given to a statement cache (server/statements.js) is keyed
// by the line that gave it.
const prepared = new Map();
let earliestCard = null;
const realPrepare = db.prepare.bind(db);
db.prepare = (sql) => {
    if (dayOf(sql)) {
        const frame = new Error().stack.split('\n').slice(2).find(l => /[\\/]server[\\/]/.test(l) && !/[\\/]statements\.js:/.test(l)) ?? '';
        const at = /[\\/](server[\\/](?:routes[\\/])?\w+\.js):(\d+):/.exec(frame);
        prepared.set(at ? `${at[1].replace(/\\/g, '/')}:${at[2]}` : `unknown ${prepared.size}`, sql);
    }
    // The pace's first card (server/pace.js), which the feed asks for on every call.
    if (/MIN\(julianday\(created_at\)\)[\s\S]*\bFROM live_flashcards\b/.test(sql)) earliestCard = sql;
    return realPrepare(sql);
};

const { createApp } = await import('../server/app.js');
const { deckCounts, deckForecast } = await import('../server/decks.js');
const { catchUpView } = await import('../server/catchUp.js');
const { setSettingValue } = await import('../server/settingsStore.js');
const { studyToday } = await import('../server/studyDay.js');

let server = null;
const done = () => {
    try { server?.close(); } catch { /* already closed */ }
    try { db.close(); } catch { /* already closed */ }
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* a handle still open; the runner sweeps its temp folder */ }
};

// ---- a small library -------------------------------------------------------

// A fixed past instant, outside both days counted below, so no count depends on the day the gate runs.
const NOW = '2026-01-01T12:00:00.000Z';
const mkProject = (name, kind) => Number(db.prepare('INSERT INTO projects (name, kind, position) VALUES (?, ?, 0)').run(name, kind).lastInsertRowid);
const mkNode = (projectId, parentId, title, extra = {}) => Number(db.prepare(
    'INSERT INTO nodes (project_id, parent_id, title, position, status, completed_at) VALUES (?, ?, ?, 0, ?, ?)',
).run(projectId, parentId, title, extra.status ?? 'not_started', extra.completedAt ?? null).lastInsertRowid);
const course = mkProject('Course', 'curriculum');
const courseRoot = mkNode(course, null, 'Course');
const topic = mkNode(course, courseRoot, 'Topic', { status: 'completed', completedAt: NOW });
const deck = mkProject('Deck', 'deck');
const deckTopic = mkNode(deck, mkNode(deck, null, 'Deck'), 'Cards');
const card = Number(db.prepare('INSERT INTO flashcards (node_id, front, back, last_reviewed, stability) VALUES (?, ?, ?, ?, 1)')
    .run(deckTopic, 'f', 'b', NOW).lastInsertRowid);
const quiz = Number(db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(topic, 'Quiz', '[]').lastInsertRowid);

let feedSeq = 100;
// One row per counted table, for the second half: the column under test is set after.
const SEED = {
    flashcards: () => db.prepare('INSERT INTO flashcards (node_id, front, back, stability) VALUES (?, ?, ?, 1)').run(deckTopic, 'f', 'b'),
    nodes: () => db.prepare("INSERT INTO nodes (project_id, parent_id, title, position, status) VALUES (?, ?, 'T', 0, 'completed')").run(course, courseRoot),
    review_log: () => db.prepare("INSERT INTO review_log (card_id, reviewed_at, rating, source, state_before) VALUES (?, '2000-01-01T00:00:00.000Z', 3, 'app', 0)").run(card),
    mastery_evidence: () => db.prepare("INSERT INTO mastery_evidence (node_id, evidence_type, score, total, metadata) VALUES (?, 'quiz', 1, 1, '{\"source\":\"feed\"}')").run(topic),
    feed_items: () => db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, status) VALUES (?, 'lesson', ?, '{}', 'consumed')").run(topic, ++feedSeq),
    quiz_attempts: () => db.prepare("INSERT INTO quiz_attempts (quiz_id, score, total, answers) VALUES (?, 1, 1, '[]')").run(quiz),
};

// ---- 1. every day counter searches ------------------------------------------

server = createServer(createApp());
const port = await new Promise(ok => server.listen(0, '127.0.0.1', () => ok(server.address().port)));
for (const path of ['/api/today', '/api/today/activity', '/api/feed', `/api/feed?nodeId=${topic}`]) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { 'X-Time-Zone': 'America/New_York' } });
    await res.arrayBuffer();
    check(`GET ${path} answers`, res.ok, `status ${res.status}`);
}
deckCounts(deck);
// Catching up, more owed than one day asks for: its counters run only then.
for (const back of ['a', 'b']) db.prepare("INSERT INTO flashcards (node_id, front, back, next_review, review_count) VALUES (?, 'f', ?, '2026-01-01T00:00:00.000Z', 1)").run(deckTopic, back);
setSettingValue('catch_up', JSON.stringify({ gap: '2026-01-01', from: studyToday(), perDay: 1, chosen: true }));
check('the catch-up is on', catchUpView()?.todayLeft === 1, JSON.stringify(catchUpView()));
deckForecast(deck);
setSettingValue('catch_up', '');

// Each IN_DAY call site in server/, as the line of the prepare() it sits in,
// so a new counter has to be driven here too. `stmt()` and a `…Stmt()` are a prepare() that is
// kept, and a fragment (`const x = () => ...`) counts wherever it is put in.
const sites = [];
for (const dir of ['server', 'server/routes']) {
    for (const f of readdirSync(join(root, dir)).filter(n => n.endsWith('.js'))) {
        const lines = readFileSync(join(root, dir, f), 'utf8').replace(/\r\n/g, '\n').split('\n');
        const isFragment = (line) => /^const (\w+) = \(\) => .*\$\{IN_DAY\(/.exec(line)?.[1];
        const fragments = lines.map(isFragment).filter(Boolean);
        lines.forEach((line, i) => {
            if (isFragment(line) || !(/\$\{IN_DAY\(/.test(line) || fragments.some(x => line.includes(`\${${x}()}`)))) return;
            let j = i;
            while (j >= 0 && !/\b(?:prepare|stmt|\w+Stmt)\(/.test(lines[j])) j--;
            sites.push(`${dir}/${f}:${j + 1}`);
        });
    }
}
const missed = sites.filter(s => !prepared.has(s));
check(`every IN_DAY call site in server/ (${sites.length}) was prepared by the drive`,
    sites.length > 0 && missed.length === 0, `not prepared: ${missed.join(', ')}; prepared: ${[...prepared.keys()].join(', ')}`);

const KEYWORDS = new Set(['WHERE', 'JOIN', 'ON', 'LEFT', 'INNER', 'CROSS', 'GROUP', 'ORDER', 'LIMIT', 'AND', 'USING']);
/** alias or table name in `sql` → the table it reads (a `live_` view reads its table). */
function tablesOf(sql) {
    const map = new Map();
    for (const m of sql.matchAll(/\b(?:FROM|JOIN)\s+(\w+)(?:\s+(?:AS\s+)?(\w+))?/gi)) {
        const table = m[1].replace(/^live_/, '');
        map.set(m[1], table);
        map.set(table, table);
        if (m[2] && !KEYWORDS.has(m[2].toUpperCase())) map.set(m[2], table);
    }
    return map;
}

const counted = new Map(); // table → column, for part 2
for (const [at, sql] of prepared) {
    const col = dayOf(sql);
    const tables = tablesOf(sql);
    const [alias, column] = col.includes('.') ? col.split('.') : [null, col];
    const table = alias ? tables.get(alias) : /\bFROM\s+(\w+)/i.exec(sql)[1].replace(/^live_/, '');
    const names = new Set([table, alias, `live_${table}`].filter(Boolean));
    counted.set(`${table}.${column}`, { table, column });
    const args = Array.from(sql.match(/\?/g) ?? [], () => '2026-01-01T00:00:00.000Z');
    const plan = realPrepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map(r => r.detail);
    const touches = plan.filter(d => names.has(/^(?:SCAN|SEARCH) (\S+)/.exec(d)?.[1]));
    const short = sql.replace(/\s+/g, ' ').trim().slice(0, 90);
    check(`${at} ${table}.${column} is searched, never scanned: ${short}…`,
        touches.length > 0 && touches.every(d => d.startsWith('SEARCH ')), plan.join(' | '));
}

const firstPlan = earliestCard ? realPrepare(`EXPLAIN QUERY PLAN ${earliestCard}`).all().map(r => r.detail) : [];
check('the feed\'s earliest card is read off the created_at index, not a scan of every card',
    firstPlan.some(d => /^SEARCH flashcards USING (?:COVERING )?INDEX/.test(d)) && !firstPlan.some(d => /^SCAN flashcards/.test(d)),
    earliestCard ? firstPlan.join(' | ') : 'no MIN(julianday(created_at)) over live_flashcards was prepared');

// ---- 2. the same count as the full scan --------------------------------------

const DAYS = [
    { zone: 'America/New_York', date: '2026-03-08' }, // 23 hours: clocks go forward
    { zone: 'Asia/Kathmandu', date: '2026-12-15' },   // midnight at 18:15 UTC
];
const sqliteShape = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const isoNoMs = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const isoMs = (ms) => new Date(ms).toISOString();
/** The instant a stored value names, read the way julianday() reads it (UTC). */
const instant = (v) => Date.parse(v.includes('T') ? v : `${v.replace(' ', 'T')}Z`);

for (const { table, column } of counted.values()) {
    const seed = SEED[table];
    check(`${table}: the gate can write a row to count`, !!seed);
    if (!seed) continue;
    for (const { zone, date } of DAYS) {
        const day = dayBounds(date, zone);
        for (const edge of [day.startMs, day.endMs]) {
            for (const ms of [edge - 1000, edge, edge + 1000]) {
                for (const shape of [isoMs, isoNoMs, sqliteShape]) {
                    const id = seed().lastInsertRowid;
                    db.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`).run(shape(ms), id);
                }
            }
        }
        const where = `WHERE ${IN_DAY(column)}`;
        const byIndex = realPrepare(`SELECT COUNT(*) AS c FROM ${table} ${where}`);
        const plan = realPrepare(`EXPLAIN QUERY PLAN SELECT COUNT(*) AS c FROM ${table} ${where}`).all(day.start, day.end).map(r => r.detail);
        const indexed = byIndex.get(day.start, day.end).c;
        const scanned = realPrepare(`SELECT COUNT(*) AS c FROM ${table} NOT INDEXED ${where}`).get(day.start, day.end).c;
        const expected = realPrepare(`SELECT ${column} AS v FROM ${table} WHERE ${column} IS NOT NULL`).all()
            .filter(({ v }) => { const t = instant(v); return t >= day.startMs && t < day.endMs; }).length;
        // The range is served by an index, and that index is on julianday(column), not some other expression.
        const used = plan.map(d => /^SEARCH \S+ USING (?:COVERING )?INDEX (\S+) \(<expr>>\? AND <expr><\?\)/.exec(d)?.[1]).find(Boolean);
        const usedSql = used ? realPrepare('SELECT sql FROM sqlite_master WHERE type = \'index\' AND name = ?').get(used)?.sql ?? '' : '';
        check(`${table}.${column}, ${zone} ${date}: the count uses an index on julianday(${column})`,
            usedSql.replace(/\s+/g, '').includes(`(julianday(${column}))`), `${plan.join(' | ')} — ${usedSql || 'no index'}`);
        check(`${table}.${column}, ${zone} ${date}: indexed ${indexed} = full scan ${scanned} = JS ${expected}`,
            // Nine rows written inside the day: three shapes each at its start, a second after it and a second before its end.
            indexed === scanned && scanned === expected && expected === 9);
    }
}

done();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
