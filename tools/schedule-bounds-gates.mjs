// tools/schedule-bounds-gates.mjs — the server checks the review schedule a
// client sends (server/scheduleBounds.js, called from server/cardWrite.js).
//
// Run:  node tools/schedule-bounds-gates.mjs
//
// The real server on a loopback port, against a scratch library (DB_PATH and
// VAULT_ROOT set in-process; a guard refuses to write unless the server is
// serving the fixture). No model, no network.
//
// Two halves:
//   1. writes no scheduler could have produced are refused with a keyed error
//      a learner can read, and nothing is written: a due date ten years out, a
//      negative stability, a stability past FSRS's bounds or fifty times what
//      the rating gives, a stamp from a clock running ahead, a bare set or an
//      undo that invents a memory the card never had;
//   2. every write an honest client sends is still taken. The oracle is the
//      app's own scheduler (src/utils/srs.ts `computeSrsUpdate`, `srsSnapshot`),
//      never the bound under test: seeded random walks of ratings and undos on
//      time, early and years overdue, at the lowest and highest course targets,
//      on fitted weights and on a tab still running the defaults, from new,
//      SM-2 and FSRS-6 cards, and a card that earns an interval of more than
//      ten years honestly (the bound is the card's memory, not a calendar cap).

import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scratch = mkdtempSync(join(tmpdir(), 'schedule-bounds-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.PORT = String(await new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
}));
process.env.HOST = '127.0.0.1';
delete process.env.AI_API_KEY; delete process.env.OPENAI_API_KEY; delete process.env.AI_BASE_URL;

const B = new URL('../server/', import.meta.url).href;
const { default: db } = await import(B + 'database.js');
const srs = await import(new URL('../src/utils/srs.ts', import.meta.url).href);
const { setRetention } = await import(B + 'decks.js');
const { FSRS7_DEFAULT_WEIGHTS, clipFSRS7Parameters } = await import('ts-fsrs/models/fsrs-7');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

const pid = Number(db.prepare(`INSERT INTO projects (name) VALUES ('Fixture: schedule bounds')`).run().lastInsertRowid);
const topic = Number(db.prepare(`INSERT INTO nodes (project_id, title) VALUES (?, 'Topic')`).run(pid).lastInsertRowid);

const { serverReady } = await import(B + 'index.js');
const ready = await serverReady;
const { request } = await import(ready.proto === 'https' ? 'node:https' : 'node:http');
// The server runs in this process. While a stalled disk holds it, this timeout goes on counting and can fire before
// the reply is read. A Windows runner's disk has stood still for twelve seconds. A minute still ends a request that
// never gets a reply.
const api = (path, init = {}) => new Promise((resolve, reject) => {
    const req = request({
        host: '127.0.0.1', port: ready.port, path, method: init.method || 'GET',
        headers: { 'Content-Type': 'application/json' }, rejectUnauthorized: false, timeout: 60_000,
    }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { text += c; });
        res.on('end', () => {
            let body = null;
            try { body = JSON.parse(text); } catch { /* not JSON */ }
            resolve({ status: res.statusCode, body });
        });
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 'timeout', body: null }); });
    req.on('error', reject);
    if (init.body) req.write(init.body);
    req.end();
});
const put = (id, body) => api(`/api/ai/flashcards/${id}`, { method: 'PUT', body: JSON.stringify(body) });

const listed = await api('/api/projects');
const names = Array.isArray(listed.body) ? listed.body.map(p => p.name) : [];
check('guard: the server is serving the scratch library and nothing else', JSON.stringify(names) === '["Fixture: schedule bounds"]', JSON.stringify(names));
if (JSON.stringify(names) !== '["Fixture: schedule bounds"]') {
    console.log('\nRefusing to write: the server is not serving the fixture.');
    process.exit(1);
}

const DAY = 86_400_000;
const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const mkCard = (cols = {}) => {
    const keys = Object.keys(cols);
    const sql = `INSERT INTO flashcards (node_id, front, back${keys.map(k => `, ${k}`).join('')}) VALUES (?, 'f', 'b'${keys.map(() => ', ?').join('')})`;
    return Number(db.prepare(sql).run(topic, ...keys.map(k => cols[k])).lastInsertRowid);
};
const rowOf = (id) => db.prepare('SELECT * FROM flashcards WHERE id = ?').get(id);
const logCount = (id) => db.prepare('SELECT COUNT(*) AS n FROM review_log WHERE card_id = ?').get(id).n;
const SRS_KEYS = ['stability', 'stability_fast', 'fsrs_difficulty', 'state', 'next_review', 'last_reviewed', 'last_interval', 'review_count', 'lapses', 'learning_steps'];
const scheduleOf = (row) => JSON.stringify(SRS_KEYS.map(k => row[k]));
/** A keyed refusal a learner can read: a 400 whose error is a translation key (`keyed()`). */
const keyedRefusal = (r) => r.status === 400 && typeof r.body?.messageKey === 'string' && r.body.messageKey.length > 0;
const show = (r) => `${r.status} ${r.body?.field ?? ""}/${r.body?.reason ?? ""} ${JSON.stringify(r.body)?.slice(0, 60)}`;

// ---------------------------------------------------------------------------
console.log('\n--- writes no scheduler could have produced are refused ---');
srs.configureSrs({ w: null });
// A card with an honest first review a week ago, so it has a memory to judge against.
const reviewed = mkCard();
let beforeSecond;
{
    const at = NOW - 7 * DAY;
    const r = await put(reviewed, srs.computeSrsUpdate(rowOf(reviewed), 'good', new Date(at)));
    check('setup: an honest first rating is taken', r.status === 200, show(r));
    // The fast trace an undo restores is checked against the log, so the log keeps it.
    beforeSecond = rowOf(reviewed);
    const second = srs.computeSrsUpdate(beforeSecond, 'good', new Date(at + 3 * DAY));
    const fastBefore = rowOf(reviewed).stability_fast;
    await put(reviewed, second);
    let logged = null;
    try {
        logged = db.prepare('SELECT stability_fast_before AS b, stability_fast_after AS a FROM review_log WHERE card_id = ? ORDER BY id DESC').get(reviewed);
    } catch (err) { logged = { error: err.message }; }
    check('the review log keeps the fast trace before and after a rating', logged?.b === fastBefore && logged?.a === second.stability_fast,
        JSON.stringify(logged));
}
const refused = async (label, body, id = reviewed) => {
    const beforeRow = rowOf(id), beforeLog = logCount(id);
    const r = await put(id, body);
    check(label, keyedRefusal(r), show(r));
    check('  ...and nothing was written', scheduleOf(rowOf(id)) === scheduleOf(beforeRow) && logCount(id) === beforeLog);
    return r;
};
{
    const at = new Date(NOW - 60_000);
    const honest = srs.computeSrsUpdate(rowOf(reviewed), 'good', at);
    const ten = await refused('a rating whose due date is ten years out is refused',
        { ...honest, next_review: iso(at.getTime() + 3652 * DAY) });
    check('  ...naming the field for a program', ten.body?.field === 'next_review', JSON.stringify(ten.body));
    await refused('a rating with a negative stability is refused', { ...honest, stability: -3 });
    await refused('a rating with a negative fast trace is refused', { ...honest, stability_fast: -0.5 });
    await refused('a stability past FSRS\'s 36,500-day bound is refused', { ...honest, stability: 1e6 });
    await refused('a stability fifty times what the rating gives is refused, due date to match',
        { ...honest, stability: honest.stability * 50, next_review: iso(at.getTime() + honest.stability * 50 * DAY) });
    await refused('a difficulty outside FSRS\'s 1-10 is refused', { ...honest, fsrs_difficulty: 11 });
    await refused('a state that is not 0-3 is refused', { ...honest, state: 7 });
    await refused('a due date that is not a date is refused', { ...honest, next_review: 'soon' });
    await refused('a stability that is text is refused', { ...honest, stability: '12' });
    const ahead = new Date(NOW + 3652 * DAY);
    const clock = await refused('a review stamped ten years ahead of the server\'s clock is refused',
        srs.computeSrsUpdate(rowOf(reviewed), 'good', ahead));
    check('  ...with its own message about the clock', clock.body?.field === 'last_reviewed' && clock.body?.reason === 'clock_ahead'
        && clock.body?.messageKey !== ten.body?.messageKey, JSON.stringify(clock.body));
    await refused('a bare set (no rating) of a due date ten years out is refused', { next_review: iso(NOW + 3652 * DAY) });
    // A page's copy is from before the rating it takes back.
    const row = rowOf(reviewed);
    const snap = srs.srsSnapshot(beforeSecond, row.last_reviewed);
    const { undo_of: _, ...unnamed } = snap;
    await refused('a restore that invents a memory the card never had is refused',
        { ...unnamed, stability: row.stability * 100, stability_fast: row.stability_fast * 100 });
    // One that names its rating is held against what that rating found, and is not used when it is another card.
    for (const [label, count] of [['one that names its rating', 0], ['one that also miscounts the reviews', 1]]) {
        const once = mkCard();
        const untouched = rowOf(once);
        const { stability, stability_fast, last_reviewed } = srs.computeSrsUpdate(untouched, 'good', at);
        await put(once, srs.computeSrsUpdate(untouched, 'good', at));
        const invented = await put(once, { ...srs.srsSnapshot(untouched, last_reviewed), review_count: count, stability: stability * 100, stability_fast: stability_fast * 100 });
        check(`${label} is not used: the rating goes, and the log says what the card was`,
            invented.status === 200 && scheduleOf(rowOf(once)) === scheduleOf(untouched) && logCount(once) === 0, show(invented));
    }
    const fresh = mkCard();
    await refused('a never-reviewed card set due a year from now is refused', { next_review: iso(NOW + 365 * DAY) }, fresh);
    await refused('a never-reviewed card given a stability without a rating is refused', { stability: 30, stability_fast: 3 }, fresh);
    const edit = await put(reviewed, { front: 'edited front' });
    check('a text edit (no schedule) is still taken', edit.status === 200 && rowOf(reviewed).front === 'edited front', show(edit));
    const ease = await refused('a write carrying only an ease that is text is refused', { ease_factor: 'x' });
    check('  ...with the message for a value the scheduler cannot use', ease.body?.reason === 'not_a_number'
        && ease.body?.messageKey !== ten.body?.messageKey && ease.body?.messageKey !== clock.body?.messageKey, JSON.stringify(ease.body));

    // Each history ceiling on its own: only the one field is above what the card has had.
    let highestFast = 0;
    try {
        highestFast = db.prepare('SELECT MAX(stability_fast_after) AS f FROM review_log WHERE card_id = ?').get(reviewed).f ?? 0;
    } catch { /* a library from before the log kept the fast trace: the row's own value is the ceiling */ }
    const fastOnly = await refused('a restore whose fast trace alone is above anything the card had is refused',
        { ...snap, stability_fast: Math.max(highestFast, row.stability_fast) * 3 });
    check('  ...naming the fast trace', fastOnly.body?.field === 'stability_fast', JSON.stringify(fastOnly.body));
    const intervalOnly = await refused('a restore whose interval alone is above anything the card had is refused',
        { ...snap, last_interval: 400 });
    check('  ...naming the interval', intervalOnly.body?.field === 'last_interval', JSON.stringify(intervalOnly.body));
}

{
    // Where the line sits: the slack is twice the scheduler's own answer.
    const at = new Date(NOW - 60_000);
    const start = rowOf(reviewed);
    const honest = srs.computeSrsUpdate(start, 'good', at);
    const days = (Date.parse(honest.next_review) - at.getTime()) / DAY;
    const near = await put(reviewed, { ...honest, next_review: iso(at.getTime() + days * 1.9 * DAY) });
    check(`a due date 1.9 times the scheduler's ${Math.round(days)} days is taken (inside the slack)`, near.status === 200, show(near));
    const undo = await put(reviewed, srs.srsSnapshot(start, honest.last_reviewed));
    check('  (and undone)', undo.status === 200 && scheduleOf(rowOf(reviewed)) === scheduleOf(start), show(undo));
    await refused('a due date 2.5 times the scheduler\'s is refused', { ...honest, next_review: iso(at.getTime() + days * 2.5 * DAY) });

    // The bound follows the card's own course target, the one the client rates with.
    const easyNew = mkCard();
    const easy = srs.computeSrsUpdate(rowOf(easyNew), 'easy', at, 0.9);
    await refused('a new card rated Easy and set ten years out at the 0.90 target is refused',
        { ...easy, next_review: iso(at.getTime() + 3652 * DAY) }, easyNew);
    const asIfLowest = srs.computeSrsUpdate(rowOf(easyNew), 'easy', at, 0.7);
    await refused('a rating scheduled at 0.70 in a course whose target is 0.90 is refused (a stale tab reloads)',
        asIfLowest, easyNew);
    const own = await put(easyNew, easy);
    check('the same Easy at the course\'s own 0.90 is taken', own.status === 200, show(own));

    // A surface drawn before the project list arrives rates at the app-wide
    // 0.90 (src/utils/projectRetention.ts), even in a course at 0.97.
    check('  (course target set to 0.97)', setRetention(pid, 0.97) === 0.97);
    const coldStart = mkCard();
    const early = await put(coldStart, srs.computeSrsUpdate(rowOf(coldStart), 'easy', at, 0.9));
    check('a rating at the 0.90 fallback in a 0.97 course is taken', early.status === 200, show(early));
    setRetention(pid, 0.9);
}

{
    // Two tabs on one card. Tab 1 rates Good; tab 2 then rates Again, a lapse.
    // A resend of tab 1's rating (a retry, a double press) carries the stamp
    // already in the log, so it is answered as applied before any bound is
    // read (cardWrite.js), though judged against the lapsed card it would be
    // far above the scheduler.
    const twoTabs = mkCard();
    const first = srs.computeSrsUpdate(rowOf(twoTabs), 'good', new Date(NOW - 30 * DAY));
    check('setup: a first rating is taken', (await put(twoTabs, first)).status === 200);
    const afterFirst = rowOf(twoTabs);
    const good = srs.computeSrsUpdate(afterFirst, 'good', new Date(NOW - 2 * 3600_000));
    check('setup: tab 1 rates Good', (await put(twoTabs, good)).status === 200);
    const lapse = srs.computeSrsUpdate(rowOf(twoTabs), 'again', new Date(NOW - 3600_000));
    check('setup: tab 2 rates Again', (await put(twoTabs, lapse)).status === 200);
    const settled = rowOf(twoTabs), settledLog = logCount(twoTabs);
    const resent = await put(twoTabs, good);
    check('a rating sent again after a newer review is answered as applied, not refused',
        resent.status === 200 && scheduleOf(rowOf(twoTabs)) === scheduleOf(settled) && logCount(twoTabs) === settledLog, show(resent));
    // Tab 1, still showing the card as its own Good left it, rates it again:
    // its arithmetic starts from a memory the lapse took away, and writing it
    // would undo tab 2's review. Refused, with the message to reload.
    await refused('a tab one review behind a lapse is refused rather than overwrite it',
        srs.computeSrsUpdate({ ...afterFirst, ...good }, 'easy', new Date(NOW - 60_000)), twoTabs);
}

// ---------------------------------------------------------------------------
console.log('\n--- every write an honest client sends is still taken ---');
// A fitted vector the server holds: the defaults nudged, clipped into ts-fsrs's bounds.
const fitted = clipFSRS7Parameters(FSRS7_DEFAULT_WEIGHTS.map((w, i) => w * (i % 2 ? 1.15 : 0.9)));
const setFitted = (w) => {
    if (w) db.prepare(`INSERT INTO settings (key, value) VALUES ('fsrs_params', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(w));
    else db.prepare(`DELETE FROM settings WHERE key = 'fsrs_params'`).run();
};
const RATINGS = ['again', 'hard', 'good', 'easy'];
let seed = 7;
const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = (xs) => xs[Math.floor(rand() * xs.length)];

/**
 * Walk one card through `steps` presses as a client on `clientW` at `retention`
 * would send them, with an undo now and then. Returns the refusals.
 */
async function walk(id, { steps, clientW, retention, startDaysAgo }) {
    const refusals = [];
    let at = NOW - startDaysAgo * DAY;
    let lastUndoable = null;
    for (let i = 0; i < steps; i++) {
        srs.configureSrs({ w: clientW });
        const row = rowOf(id);
        if (lastUndoable && rand() < 0.12) {
            const r = await put(id, lastUndoable.snapshot);
            if (r.status !== 200) refusals.push(`undo #${i}: ${show(r)}`);
            else if (scheduleOf(rowOf(id)) !== lastUndoable.expect) refusals.push(`undo #${i} did not restore the card`);
            lastUndoable = null;
            continue;
        }
        const due = Date.parse(row.next_review ?? '') || at;
        const gap = pick(['minutes', 'on_time', 'on_time', 'early', 'late', 'very_late']);
        const wait = gap === 'minutes' ? 60_000 * (1 + rand() * 15)
            : gap === 'early' ? Math.max(60_000, (due - at) * rand() * 0.8)
                : gap === 'late' ? Math.max(60_000, (due - at) * (1 + rand() * 3))
                    : gap === 'very_late' ? Math.max(60_000, (due - at) * (4 + rand() * 20))
                        : Math.max(60_000, due - at);
        const next = at + wait;
        if (next > NOW - 60_000) break;
        at = next;
        const rating = pick(['again', 'hard', 'good', 'good', 'good', 'easy', 'easy']);
        const update = srs.computeSrsUpdate(row, rating, new Date(at), retention);
        const snapshot = srs.srsSnapshot(row, update.last_reviewed);
        const r = await put(id, update);
        if (r.status !== 200) refusals.push(`${rating} #${i} (${gap}): ${show(r)}`);
        else lastUndoable = { snapshot, expect: scheduleOf(row) };
    }
    return refusals;
}

const scenarios = [
    { label: 'defaults, course target 0.90', serverW: null, clientW: null, retention: 0.9 },
    { label: 'defaults, lowest target 0.70 (longest intervals)', serverW: null, clientW: null, retention: 0.7 },
    { label: 'defaults, highest target 0.97', serverW: null, clientW: null, retention: 0.97 },
    { label: 'fitted weights on server and client, 0.70', serverW: fitted, clientW: fitted, retention: 0.7 },
    { label: 'a tab still on the defaults after a fit, 0.70', serverW: fitted, clientW: null, retention: 0.7 },
];
let writes = 0;
for (const s of scenarios) {
    setFitted(s.serverW);
    check(`  (course target set to ${s.retention})`, setRetention(pid, s.retention) === s.retention);
    const all = [];
    for (let c = 0; c < 10; c++) {
        const id = mkCard();
        const before = Number(db.prepare('SELECT COUNT(*) AS n FROM review_log').get().n);
        all.push(...await walk(id, { steps: 160, clientW: s.clientW, retention: s.retention, startDaysAgo: 365 * 40 }));
        writes += Number(db.prepare('SELECT COUNT(*) AS n FROM review_log').get().n) - before;
    }
    check(`honest walks are taken: ${s.label}`, all.length === 0, all.slice(0, 3).join(' | '));
}
setFitted(null);
setRetention(pid, 0.9);
check(`  (the walks kept ${writes} logged reviews after their undos)`, writes > 1000, `${writes}`);

{
    // Cards from before FSRS-7: an SM-2 card (interval and ease, no stability),
    // an FSRS-6 card (stability, no fast trace) and an Anki import's shape.
    srs.configureSrs({ w: null });
    const shapes = [
        ['an SM-2 card', { last_interval: 40, ease_factor: 2.6, review_count: 6, last_reviewed: iso(NOW - 45 * DAY), next_review: iso(NOW - 5 * DAY) }],
        ['an FSRS-6 card', { stability: 120, fsrs_difficulty: 4, state: 2, review_count: 5, last_interval: 118, last_reviewed: iso(NOW - 130 * DAY), next_review: iso(NOW - 12 * DAY) }],
        ['an Anki import', { last_interval: 300, ease_factor: 2.5, review_count: 9, last_reviewed: iso(NOW - 2 * DAY), next_review: iso(NOW + 298 * DAY) }],
    ];
    for (const [label, cols] of shapes) {
        for (const rating of RATINGS) {
            const id = mkCard(cols);
            const row = rowOf(id);
            const update = srs.computeSrsUpdate(row, rating, new Date(NOW - 60_000));
            const r = await put(id, update);
            const u = await put(id, srs.srsSnapshot(row, update.last_reviewed));
            check(`${label}: ${rating} is taken, and its undo restores the card`,
                r.status === 200 && u.status === 200 && scheduleOf(rowOf(id)) === scheduleOf(row), `${show(r)} / ${show(u)}`);
        }
    }
}

{
    // Honest Easy presses on time in a course at the lowest target: the interval
    // passes ten years and every write is still taken.
    srs.configureSrs({ w: null });
    setRetention(pid, 0.7);
    const id = mkCard();
    let at = NOW - 365 * 80 * DAY, longest = 0, refusedAt = null;
    for (let i = 0; i < 40 && at < NOW - DAY; i++) {
        const row = rowOf(id);
        const due = Date.parse(row.next_review ?? '') || at;
        at = Math.max(at + 60_000, due);
        if (at > NOW - 60_000) break;
        const update = srs.computeSrsUpdate(row, 'easy', new Date(at), 0.7);
        const r = await put(id, update);
        if (r.status !== 200) { refusedAt = `${i}: ${show(r)}`; break; }
        longest = Math.max(longest, (Date.parse(update.next_review) - at) / DAY);
    }
    check('a card that earns an interval over ten years honestly is never refused', refusedAt == null && longest > 3652,
        `longest ${Math.round(longest)} days, refused ${refusedAt}`);
}

// ---------------------------------------------------------------------------
await new Promise((resolve) => setTimeout(resolve, 50));
try { db.close(); } catch { /* already closed */ }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the WAL a moment */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
