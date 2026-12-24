#!/usr/bin/env node
/**
 * tools/late-rating-gates.mjs — a card rated without a connection, or on two devices, ends where one device would have put it.
 *
 * Run:  node tools/late-rating-gates.mjs
 *
 * A page keeps a rating it cannot send and sends it later, by then perhaps
 * after a newer rating of the same card from another device. Applied as they
 * arrive, Monday's rating on top of Tuesday's schedules the card as if Monday
 * came last. Every request goes over HTTP to the real app with the `X-Answer`
 * header (server/answerTime.js).
 *
 * What a card should come to is worked out here, by the scheduler the pages
 * use (src/utils/srs.ts), rating after rating in the order they were given.
 *
 *    1  a late rating on a card nothing has happened to since
 *    2  whatever order ratings and undos arrive in, the card and its log are those of the order they were given
 *    3  taken back: before the rating arrives, after it, and instead of it
 *    4  sent twice, or under a stamp the log already holds
 *    5  the counters, and the day a new card counts on
 *    6  a log that does not explain the card: the schedule stands, the rating is kept
 *    7  the changed log travels to the other computers
 *    8  a card that was reported or deleted
 *    9  what a rating of an old version of a card says about its topic
 *   10  a card's report, sent late
 *   11  a page or an agent that takes back its rating after an earlier one arrived
 *   12  requests that are not late ratings
 *
 * Scratch library, no model, nothing billed. DB_PATH and VAULT_ROOT are set
 * here, before any server module is imported.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';

const scratch = mkdtempSync(join(tmpdir(), 'late-rating-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.HOST = '127.0.0.1';

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n--- ${s} ---`);

const B = new URL('../server/', import.meta.url).href;
const { default: db } = await import(B + 'database.js');
const { createApp } = await import(B + 'app.js');
const { softDelete, restore } = await import(B + 'softDelete.js');
const { setRetention } = await import(B + 'decks.js');
const { enableSync } = await import(B + 'syncChanges.js');
const { enableMaster, masterHello, masterPull, masterPush } = await import(B + 'syncMaster.js');
const { syncRound } = await import(B + 'syncDevice.js');
const { reviewNext, reviewRate, reviewReveal, reviewUndo, startReview } = await import(B + 'agentSittings.js');
const { appDifficultyFromFsrs, computeSrsUpdate, configureSrs, srsSnapshot } = await import(new URL('../src/utils/srs.ts', import.meta.url).href);
const { FSRS7_DEFAULT_WEIGHTS } = await import('ts-fsrs/models/fsrs-7');
const setSetting = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
setSetting('ai_enabled', 'false');

const server = createServer(createApp());
// A connection left idle while a sync keeps the loop busy is still good after it.
server.keepAliveTimeout = 10 * 60_000;
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const ZONE = 'Europe/Amsterdam';
const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
        method, headers: { 'x-time-zone': ZONE, 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: json, text, outcome: res.headers.get('x-answer-outcome') };
};

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
/** The header of an answer given at `t`, on a clock that is right. */
const late = (t, id = randomUUID(), more = {}) => ({ 'x-answer': JSON.stringify({ id, at: t, sent: Date.now(), ...more }) });

// ---- fixtures ------------------------------------------------------------------
const project = (name) => Number(db.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid);
const pid = project('Fixture: late ratings');
const topic = (title, inProject = pid) => Number(db.prepare('INSERT INTO nodes (project_id, title) VALUES (?, ?)').run(inProject, title).lastInsertRowid);
const words = topic('Words');
let made = 0;
const card = (fields = {}, nodeId = words) => {
    // What the app shows as a card's difficulty follows from the scheduler's.
    const shown = fields.fsrs_difficulty == null ? {} : { difficulty: appDifficultyFromFsrs(fields.fsrs_difficulty) };
    const all = { node_id: nodeId, front: `Front ${++made}`, back: 'Back', ...shown, ...fields };
    return Number(db.prepare(`INSERT INTO flashcards (${Object.keys(all).join(', ')}) VALUES (${Object.keys(all).map(() => '?').join(', ')})`)
        .run(...Object.values(all)).lastInsertRowid);
};
const cardOf = (id) => db.prepare('SELECT * FROM flashcards WHERE id = ?').get(id);
const logOf = (id) => db.prepare('SELECT * FROM review_log WHERE card_id = ? ORDER BY reviewed_at, id').all(id);
const eventsOf = (id, kind) => db.prepare('SELECT * FROM schedule_events WHERE card_id = ? AND kind = ?').all(id, kind);
const NAMES = [null, 'again', 'hard', 'good', 'easy'];
const [AGAIN, HARD, GOOD, EASY] = [1, 2, 3, 4];
/** A rating the page kept: the body it would have sent then, from a schedule nobody else has seen. */
const rateLate = (id, rating, t, answer = randomUUID(), more = {}) =>
    call('PUT', `/api/ai/flashcards/${id}`, { ...computeSrsUpdate({}, NAMES[rating], new Date(t)), ...more }, late(t, answer));
/** A rating as a page with a connection sends it, computed from the card as the server has it. */
const rateLive = (id, rating, t = Date.now()) => call('PUT', `/api/ai/flashcards/${id}`, computeSrsUpdate(cardOf(id), NAMES[rating], new Date(t)));
const takeBack = (id, answer, headers = late(Date.now())) => call('PUT', `/api/ai/flashcards/${id}`, { undo_answer: answer }, headers);

// ---- what a card should come to ------------------------------------------------
const FIELDS = ['stability', 'stability_fast', 'fsrs_difficulty', 'state', 'learning_steps', 'last_interval', 'difficulty', 'last_reviewed', 'next_review', 'lapses', 'review_count'];
const near = (a, b) => a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b)));
const isNew = (c) => c.stability == null && !c.last_reviewed && !(c.review_count > 0);
/** The card after `ratings` ([{t, rating}], any order), and what its log should say of each. */
function expected(start, ratings, retention) {
    let at = { ...start };
    const log = [];
    for (const { t, rating } of [...ratings].sort((a, b) => a.t - b.t)) {
        const update = computeSrsUpdate(at, NAMES[rating], new Date(t), retention);
        log.push({
            reviewed_at: iso(t), rating,
            state_before: isNew(at) ? 0 : at.stability == null ? 2 : at.state,
            elapsed_days: at.last_reviewed ? (t - Date.parse(at.last_reviewed)) / DAY : 0,
            scheduled_days: at.last_interval,
            stability_before: at.stability ?? null, difficulty_before: at.fsrs_difficulty ?? null, stability_fast_before: at.stability_fast ?? null,
            stability_after: update.stability, difficulty_after: update.fsrs_difficulty, stability_fast_after: update.stability_fast,
        });
        const { rating: _r, ...fields } = update;
        at = { ...at, ...fields, review_count: (at.review_count ?? 0) + 1 };
    }
    return { card: at, log };
}
/** The first field in which the stored card or its log is not the expected one, or null. */
function offFrom(id, want) {
    const got = cardOf(id), log = logOf(id);
    for (const f of FIELDS) if (!near(got[f] ?? null, want.card[f] ?? null)) return `card.${f} is ${got[f]}, not ${want.card[f]}`;
    if (log.length !== want.log.length) return `${log.length} rows in the log, not ${want.log.length}`;
    for (const [i, row] of want.log.entries()) {
        for (const [f, v] of Object.entries(row)) if (!near(log[i][f] ?? null, v ?? null)) return `review ${i + 1}: ${f} is ${log[i][f]}, not ${v}`;
    }
    return null;
}
/** The times the server gave the ratings of a card, by the entry that carried them. */
const timeOf = (answer) => {
    const o = db.prepare("SELECT outcome FROM answer_attempts WHERE surface = 'card_rating' AND attempt_id = ?").get(answer);
    return Date.parse(JSON.parse(o.outcome).at);
};
const count = (table, where, ...args) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...args).n;

// ============================================================================
section('1. a late rating on a card nothing has happened to since');
{
    const id = card();
    const start = cardOf(id);
    const t = Date.now() - 3 * DAY;
    const res = await rateLate(id, GOOD, t, 'first-1', { stability: 900, stability_fast: 900, next_review: iso(t + 3000 * DAY), last_interval: 3000, state: 2 });
    check('it is recorded, and said so', res.status === 200 && res.outcome === 'recorded', `${res.status} ${res.outcome} ${res.text.slice(0, 160)}`);
    const [row] = logOf(id);
    check('…at the time it was given', row && Math.abs(Date.parse(row.reviewed_at) - t) < 5000 && cardOf(id).last_reviewed === row.reviewed_at, row?.reviewed_at);
    const at = Date.parse(row?.reviewed_at);
    check('…with the server\'s own schedule, whatever the page had worked out', offFrom(id, expected(start, [{ t: at, rating: GOOD }])) === null, String(offFrom(id, expected(start, [{ t: at, rating: GOOD }]))));
    check('…and the reply is the card as it now stands', res.body?.id === id && res.body.stability === cardOf(id).stability && res.body.next_review === cardOf(id).next_review, res.text.slice(0, 200));

    // The course's own target, and the learner's own weights.
    const strict = project('A stricter course');
    setRetention(strict, 0.95);
    const onStrict = topic('Words', strict);
    const grown = { stability: 20, stability_fast: 14, fsrs_difficulty: 5, state: 2, last_interval: 20, review_count: 4, last_reviewed: iso(Date.now() - 30 * DAY), next_review: iso(Date.now() - 10 * DAY) };
    const [a, b] = [card(grown), card(grown, onStrict)];
    for (const x of [a, b]) await rateLate(x, GOOD, Date.now() - 2 * DAY);
    check('a course with a target of its own is scheduled to it', cardOf(b).last_interval < cardOf(a).last_interval
        && offFrom(b, expected({ ...cardOf(b), ...grown, lapses: 0 }, [{ t: Date.parse(cardOf(b).last_reviewed), rating: GOOD }], 0.95)) === null, `${cardOf(a).last_interval} / ${cardOf(b).last_interval}`);
    const own = FSRS7_DEFAULT_WEIGHTS.map((w, i) => (i === 2 ? w * 1.5 : w));
    setSetting('fsrs_params', JSON.stringify(own));
    const fitted = card();
    configureSrs({ w: null });
    await rateLate(fitted, GOOD, Date.now() - DAY);
    configureSrs({ w: own });
    const byOwn = computeSrsUpdate({}, 'good').stability;
    configureSrs({ w: null });
    check('the learner\'s fitted weights are used', near(cardOf(fitted).stability, byOwn) && !near(byOwn, computeSrsUpdate({}, 'good').stability), `${cardOf(fitted).stability} / ${byOwn}`);
    db.prepare("DELETE FROM settings WHERE key = 'fsrs_params'").run();

    const strangerly = card();
    const seen = await call('PUT', `/api/ai/flashcards/${strangerly}`, { rating: 'good' }, late(Date.now() - HOUR));
    check('a rating named in words is taken as well', seen.outcome === 'recorded' && logOf(strangerly)[0]?.rating === GOOD, seen.text.slice(0, 120));
}

// ============================================================================
section('2. whatever order they arrive in, the card is that of the order they were given');
{
    // Named cases first: each is one a learner with a phone and a computer meets.
    // One clock reading for both dates of a card: its due date is its last review and its interval, to the millisecond.
    const T0 = Date.now();
    const cases = [
        ['Monday on the phone, Tuesday on the computer', {}, [[4 * DAY, GOOD], [3 * DAY, GOOD]]],
        ['Again on the phone, then Good, then a review on the computer', {}, [[5 * DAY, AGAIN], [5 * DAY - 10 * MIN, GOOD], [2 * DAY, GOOD]]],
        ['a lapse on the phone before a success on the computer', { stability: 30, stability_fast: 20, fsrs_difficulty: 6, state: 2, last_interval: 30, review_count: 5, lapses: 1, last_reviewed: iso(T0 - 40 * DAY), next_review: iso(T0 - 10 * DAY) },
            [[6 * DAY, AGAIN], [4 * DAY, GOOD]]],
        ['a success on the phone before a lapse on the computer', { stability: 30, stability_fast: 20, fsrs_difficulty: 6, state: 2, last_interval: 30, review_count: 5, lapses: 1, last_reviewed: iso(T0 - 40 * DAY), next_review: iso(T0 - 10 * DAY) },
            [[6 * DAY, GOOD], [4 * DAY, AGAIN]]],
        ['a card whose earlier schedule came from a deck', { stability: 60, fsrs_difficulty: 5, state: 0, last_interval: 60, review_count: 9, last_reviewed: iso(T0 - 70 * DAY), next_review: iso(T0 - 10 * DAY) },
            [[6 * DAY, GOOD], [2 * DAY, HARD]]],
        ['a card last reviewed before it had a memory state', { last_interval: 12, ease_factor: 2.1, review_count: 3, last_reviewed: iso(T0 - 20 * DAY), next_review: iso(T0 - 8 * DAY) },
            [[6 * DAY, GOOD], [2 * DAY, GOOD]]],
    ];
    for (const [name, start, ratings] of cases) {
        for (const order of ['forwards', 'backwards']) {
            const id = card(start);
            const before = cardOf(id);
            const sent = ratings.map(([ago, rating]) => ({ t: Date.now() - ago, rating, answer: randomUUID() }));
            const replies = [];
            for (const s of order === 'forwards' ? sent : [...sent].reverse()) replies.push(await rateLate(id, s.rating, s.t, s.answer));
            const said = replies.every(r => r.status === 200 && r.outcome === 'recorded');
            const off = said ? offFrom(id, expected(before, sent.map(s => ({ t: timeOf(s.answer), rating: s.rating })))) : replies.map(r => r.text.slice(0, 80)).join(' ');
            check(`${name}, arriving ${order}`, off === null, String(off));
        }
    }

    // The computer's rating came from a page with a connection, which knows nothing of all this.
    const mixed = card();
    const fresh = cardOf(mixed);
    const tuesday = Date.now() - 2 * DAY;
    await rateLive(mixed, GOOD, tuesday);
    await rateLate(mixed, AGAIN, Date.now() - 3 * DAY, 'mixed-1');
    const mixedOff = offFrom(mixed, expected(fresh, [{ t: timeOf('mixed-1'), rating: AGAIN }, { t: tuesday, rating: GOOD }]));
    check('a page with a connection rated it first', mixedOff === null, String(mixedOff));
    check('…and that rating keeps the stamp the page knows it by', cardOf(mixed).last_reviewed === iso(tuesday), cardOf(mixed).last_reviewed);

    // Then every order there is: random ratings, random arrival, undos in between, some of them sent twice.
    let seed = 20261222;
    const rand = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) / 2 ** 24; };
    const pick = (list) => list[Math.floor(rand() * list.length)];
    const starts = cases.map(([, start]) => start);
    const wrong = [];
    let replayed = 0, undone = 0;
    for (let n = 0; n < 120; n++) {
        const id = card(pick(starts));
        const before = cardOf(id);
        let t = Date.now() - (5 + rand() * 9) * DAY;
        const ratings = Array.from({ length: 2 + Math.floor(rand() * 4) }, () => {
            t += pick([MIN, 6 * MIN, 11 * MIN, 5 * HOUR, 30 * HOUR]) * (1 + rand());
            return { t, rating: pick([AGAIN, HARD, GOOD, GOOD, EASY]), answer: randomUUID() };
        }).filter(r => r.t < Date.now() - MIN);
        const program = ratings.map(r => ({ rate: r }));
        for (const r of ratings) if (rand() < 0.3) { program.push({ undo: r }); r.gone = true; }
        for (const r of ratings) if (rand() < 0.2) program.push({ rate: r });
        for (let i = program.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [program[i], program[j]] = [program[j], program[i]]; }
        const told = [];
        let newest = 0;
        for (const step of program) {
            const r = step.rate ?? step.undo;
            const res = step.rate ? await rateLate(id, r.rating, r.t, r.answer) : await takeBack(id, r.answer);
            if (step.rate && !r.gone && r.t < newest) replayed++;
            if (step.undo) undone++;
            newest = Math.max(newest, r.t);
            if (res.status !== 200 || res.outcome !== 'recorded') told.push(`${res.status} ${res.outcome}`);
        }
        const left = ratings.filter(r => !r.gone).map(r => ({ t: timeOf(r.answer), rating: r.rating }));
        const want = expected(before, left);
        const off = told[0] ?? offFrom(id, want);
        if (off) wrong.push(`card ${n}: ${program.map(p => `${p.rate ? 'rate' : 'undo'}${ratings.indexOf(p.rate ?? p.undo) + 1}`).join(' ')} → ${off}`);
    }
    check('120 cards, their ratings and undos in random order', wrong.length === 0, `${wrong.length} wrong: ${wrong.slice(0, 3).join(' | ')}`);
    check('…of which many arrived after a newer one, and many were taken back', replayed > 40 && undone > 60, `${replayed} / ${undone}`);
}

// ============================================================================
section('3. taken back: before the rating arrives, after it, and instead of it');
{
    const grown = { stability: 25, stability_fast: 15, fsrs_difficulty: 6, state: 2, last_interval: 25, review_count: 6, lapses: 2, difficulty: 3, last_reviewed: iso(Date.now() - 30 * DAY), next_review: iso(Date.now() - 4 * DAY) };
    const same = (id, start) => FIELDS.filter(f => !near(cardOf(id)[f] ?? null, start[f] ?? null)).join(', ');
    const id = card(grown);
    const start = cardOf(id);
    await rateLate(id, AGAIN, Date.now() - DAY, 'undo-1');
    check('(the rating moved the card)', same(id, start) !== '' && cardOf(id).lapses === 3);
    const undo = await takeBack(id, 'undo-1');
    check('after it: the card is exactly as it was before', undo.outcome === 'recorded' && same(id, start) === '' && logOf(id).length === 0, `${undo.status} ${undo.text.slice(0, 100)}; differs in ${same(id, start)}`);
    check('…the reply is that card', undo.body?.id === id && undo.body.stability === 25, undo.text.slice(0, 160));
    const [event] = eventsOf(id, 'undo');
    check('…and the undo is on record, naming its review', eventsOf(id, 'undo').length === 1 && /^[0-9a-f-]{36}$/.test(event?.review_uuid ?? '') && JSON.parse(event.schedule).stability === 25, JSON.stringify(event));
    const again = await takeBack(id, 'undo-1');
    check('…twice: once', again.outcome === 'recorded' && same(id, start) === '' && eventsOf(id, 'undo').length === 1, `${again.status} ${same(id, start)}`);
    const back = await rateLate(id, AGAIN, Date.now() - DAY, 'undo-1');
    check('…and the rating sent again after that stays taken back', back.outcome === 'recorded' && same(id, start) === '' && logOf(id).length === 0, `${back.outcome} ${same(id, start)}`);

    const early = await takeBack(id, 'undo-2');
    const then = await rateLate(id, EASY, Date.now() - DAY, 'undo-2');
    check('before it: the rating writes nothing when it comes', early.outcome === 'recorded' && then.outcome === 'recorded' && then.status === 200 && same(id, start) === '' && logOf(id).length === 0, `${early.outcome} ${then.outcome} ${same(id, start)}`);

    // Two ratings, the older one taken back.
    const two = card(grown);
    const was = cardOf(two);
    await rateLate(two, AGAIN, Date.now() - 3 * DAY, 'undo-3');
    await rateLate(two, GOOD, Date.now() - 2 * DAY, 'undo-4');
    await takeBack(two, 'undo-3');
    const off = offFrom(two, expected(was, [{ t: timeOf('undo-4'), rating: GOOD }]));
    check('an older one: the newer is worked out without it', off === null, String(off));
    // A date the learner's report or an older build had left on the card is not one the log can tell.
    const odd = card({ ...grown, next_review: iso(Date.now() + 2 * DAY) });
    const oddWas = cardOf(odd);
    await rateLate(odd, GOOD, Date.now() - DAY, 'undo-5');
    await takeBack(odd, 'undo-5');
    check('a due date the schedule does not explain comes back as well', same(odd, oddWas) === '', same(odd, oddWas));

    const live = card(grown);
    const liveWas = cardOf(live);
    await rateLate(live, GOOD, Date.now() - DAY, 'undo-6');
    const direct = await takeBack(live, 'undo-6', {});
    check('a page with a connection takes one back the same way', direct.status === 200 && direct.outcome === null && same(live, liveWas) === '', `${direct.status} ${direct.outcome} ${same(live, liveWas)}`);
    for (const bad of ['', 7, 'x'.repeat(65), null, 'a b']) {
        const r = await takeBack(live, bad);
        check(`a name that is none is refused: ${JSON.stringify(bad)?.slice(0, 12)}`, r.status === 400 && r.outcome === 'refused' && count('answer_attempts', "surface = 'card_rating' AND attempt_id = ?", String(bad)) === 0, `${r.status} ${r.outcome}`);
    }
    const other = card();
    await rateLate(other, GOOD, Date.now() - DAY, 'undo-7');
    const cross = await takeBack(live, 'undo-7');
    check('the rating of another card is not taken back under this one', cross.status === 409 && cross.outcome === 'refused' && logOf(other).length === 1, `${cross.status} ${cross.outcome}`);
}

// ============================================================================
section('4. sent twice, or under a stamp the log already holds');
{
    const id = card();
    const t = Date.now() - 2 * DAY;
    await rateLate(id, GOOD, t, 'twice-1');
    const one = JSON.stringify([cardOf(id), logOf(id)]);
    const second = await rateLate(id, GOOD, t, 'twice-1');
    check('the same rating twice counts once', second.outcome === 'recorded' && second.body?.id === id && JSON.stringify([cardOf(id), logOf(id)]) === one, `${second.outcome} ${second.text.slice(0, 100)}`);
    await rateLive(id, EASY, Date.now() - DAY);
    const two = JSON.stringify([cardOf(id), logOf(id)]);
    await rateLate(id, GOOD, t, 'twice-1');
    check('…also after a newer one', JSON.stringify([cardOf(id), logOf(id)]) === two);

    const other = card();
    const cross = await rateLate(other, GOOD, t, 'twice-1');
    check('one name on two cards is refused, not swallowed', cross.status === 409 && cross.outcome === 'refused' && logOf(other).length === 0, `${cross.status} ${cross.outcome}`);

    // Two buttons pressed in the same millisecond of a coarse clock.
    const quick = card();
    const at = Date.now() - DAY;
    const ms = at + 1000;
    const both = [{ id: 'same-ms-1', rating: AGAIN }, { id: 'same-ms-2', rating: GOOD }];
    for (const { id: name, rating } of both) {
        await call('PUT', `/api/ai/flashcards/${quick}`, { rating }, { 'x-answer': JSON.stringify({ id: name, at: ms, sent: ms - 3650 * DAY, contact: at, offset: 0 }) });
    }
    const [r1, r2] = logOf(quick);
    check('two ratings at one moment are two, in the order they came', logOf(quick).length === 2 && r1.reviewed_at === iso(ms) && r2.reviewed_at === iso(ms + 1) && r1.rating === AGAIN, JSON.stringify(logOf(quick).map(r => [r.reviewed_at, r.rating])));

    // Sent by the page as it was before it kept ratings, its reply lost, and kept by the page after.
    const old = card();
    const stamp = Date.now() - 5 * HOUR;
    await rateLive(old, GOOD, stamp);
    const adopted = await call('PUT', `/api/ai/flashcards/${old}`, { rating: GOOD, last_reviewed: iso(stamp) }, late(stamp - 7 * MIN, 'adopt-1'));
    check('a rating the server has under the page\'s own stamp is that rating', adopted.outcome === 'recorded' && logOf(old).length === 1 && cardOf(old).review_count === 1, `${adopted.outcome} ${logOf(old).length}`);
    await takeBack(old, 'adopt-1');
    check('…and can be taken back by its new name', logOf(old).length === 0 && isNew(cardOf(old)) && cardOf(old).state === 0, JSON.stringify(cardOf(old)));

    // A header nobody can read: kept all the same, as of now.
    const blind = card();
    const unread = await call('PUT', `/api/ai/flashcards/${blind}`, { rating: GOOD }, { 'x-answer': 'not json' });
    check('a header that cannot be read dates the rating now', unread.outcome === 'recorded' && Math.abs(Date.now() - Date.parse(logOf(blind)[0]?.reviewed_at)) < 5000, `${unread.outcome} ${logOf(blind)[0]?.reviewed_at}`);
}

// ============================================================================
section('5. the counters, and the day a new card counts on');
{
    const course = project('Counted');
    const n = topic('Words', course);
    const introduced = async () => (await call('GET', `/api/projects/${course}/deck`)).body?.introducedToday;
    const id = card({}, n);
    await rateLive(id, GOOD);
    const today = await introduced();
    await rateLate(id, GOOD, Date.now() - 2 * DAY);
    check('a new card first seen on the phone two days ago is not one of today\'s', today === 1 && await introduced() === 0, `${today} → ${await introduced()}`);

    const lapsed = card({ stability: 30, stability_fast: 20, fsrs_difficulty: 6, state: 2, last_interval: 30, review_count: 5, lapses: 1, last_reviewed: iso(Date.now() - 40 * DAY), next_review: iso(Date.now() - 10 * DAY) }, n);
    await rateLive(lapsed, AGAIN, Date.now() - DAY);
    check('(a lapse on the computer)', cardOf(lapsed).lapses === 2);
    // On the phone it lapsed a little earlier; ten minutes on, the computer asked it again: relearning, one lapse in all.
    await rateLate(lapsed, AGAIN, Date.now() - DAY - 5 * MIN, 'lapse-1');
    check('a second Again while it is being relearned is no second lapse', cardOf(lapsed).lapses === 2 && cardOf(lapsed).review_count === 7, JSON.stringify([cardOf(lapsed).lapses, cardOf(lapsed).review_count]));
    await takeBack(lapsed, 'lapse-1');
    check('…taken back: the lapse is the computer\'s again', cardOf(lapsed).lapses === 2 && cardOf(lapsed).review_count === 6 && logOf(lapsed)[0].state_before === 2, JSON.stringify([cardOf(lapsed).lapses, cardOf(lapsed).review_count]));
}

// ============================================================================
section('6. a log that does not explain the card: the schedule stands, the rating is kept');
{
    const grown = { stability: 30, stability_fast: 20, fsrs_difficulty: 6, state: 2, last_interval: 30, review_count: 5, lapses: 1, last_reviewed: iso(Date.now() - 40 * DAY), next_review: iso(Date.now() - 10 * DAY) };
    const SCHEDULE = FIELDS.filter(f => f !== 'review_count' && f !== 'lapses');
    const shape = (id) => JSON.stringify(SCHEDULE.map(f => cardOf(id)[f]));
    const cases = {
        'its schedule was set by hand since': (id) => call('PUT', `/api/ai/flashcards/${id}`, { next_review: iso(Date.now() + 5 * DAY) }),
        'its schedule was written by an import since': (id) => db.prepare('UPDATE flashcards SET stability = 77, stability_fast = 50 WHERE id = ?').run(id),
        'its last review is not in the log': (id) => db.prepare('UPDATE flashcards SET last_reviewed = ? WHERE id = ?').run(iso(Date.now() - DAY), id),
        'a review in between is missing from the log': async (id) => {
            await rateLive(id, GOOD, Date.now() - 2 * DAY);
            await rateLive(id, GOOD, Date.now() - DAY);
            db.prepare('DELETE FROM review_log WHERE id = (SELECT id FROM review_log WHERE card_id = ? ORDER BY reviewed_at DESC LIMIT 1 OFFSET 1)').run(id);
        },
        'the log since is another program\'s': (id) => db.prepare("UPDATE review_log SET source = 'anki' WHERE card_id = ?").run(id),
        'the steps before it are not in the log': (id) => db.prepare('UPDATE review_log SET state_before = 3 WHERE card_id = ?').run(id),
    };
    for (const [name, change] of Object.entries(cases)) {
        const id = card(grown);
        await rateLive(id, GOOD, Date.now() - 3 * DAY);
        await change(id);
        const [was, rows, counted, lapses] = [shape(id), logOf(id), cardOf(id).review_count, cardOf(id).lapses];
        const answer = randomUUID();
        const res = await rateLate(id, AGAIN, Date.now() - 4 * DAY, answer);
        const log = logOf(id);
        const joined = log.find(r => r.rating === AGAIN);
        check(`${name}: the schedule stands`, res.outcome === 'recorded' && shape(id) === was, `${res.status} ${res.outcome} ${was} → ${shape(id)}`);
        check('  …the rating is in the log, with no memory of its own', log.length === rows.length + 1 && !!joined && joined.stability_after == null && joined.stability_before === rows[0].stability_before
            && JSON.stringify(log.filter(r => r !== joined)) === JSON.stringify(rows), JSON.stringify(joined));
        const relearning = name.startsWith('the steps');
        check('  …and it is counted', cardOf(id).review_count === counted + 1 && cardOf(id).lapses === lapses + (relearning ? 0 : 1), `${counted} → ${cardOf(id).review_count}, ${lapses} → ${cardOf(id).lapses}`);
        const undo = await takeBack(id, answer);
        check('  …until it is taken back', undo.outcome === 'recorded' && shape(id) === was && cardOf(id).review_count === counted && cardOf(id).lapses === lapses && JSON.stringify(logOf(id)) === JSON.stringify(rows), `${undo.text.slice(0, 80)} ${cardOf(id).review_count} ${cardOf(id).lapses}`);
    }

    // Started over on the computer after the phone rated it.
    const reset = card(grown);
    await call('PUT', `/api/ai/flashcards/${reset}`, { stability: null, stability_fast: null, fsrs_difficulty: null, state: 0, learning_steps: 0, last_reviewed: null, next_review: null, review_count: 0, lapses: 0 });
    const res = await rateLate(reset, GOOD, Date.now() - DAY);
    check('a card started over since stays new', res.outcome === 'recorded' && isNew(cardOf(reset)) && cardOf(reset).state === 0 && logOf(reset).length === 1, JSON.stringify(FIELDS.map(f => cardOf(reset)[f])));
    // Its counters count from there, whichever of the two arrives first.
    await rateLive(reset, GOOD);
    await rateLate(reset, AGAIN, Date.now() - 2 * DAY, 'before-reset');
    check('…and counts only what was given after that', cardOf(reset).review_count === 1 && cardOf(reset).lapses === 0 && logOf(reset).length === 3, `${cardOf(reset).review_count} ${cardOf(reset).lapses}`);
    await takeBack(reset, 'before-reset');
    check('…also when one from before it is taken back', cardOf(reset).review_count === 1 && cardOf(reset).lapses === 0 && logOf(reset).length === 2, `${cardOf(reset).review_count} ${cardOf(reset).lapses}`);

    // A due date set on a card nobody has reviewed yet is no new start.
    const planned = card();
    await call('PUT', `/api/ai/flashcards/${planned}`, { next_review: iso(Date.now() + 12 * HOUR) });
    const due = cardOf(planned).next_review;
    await rateLate(planned, GOOD, Date.now() - 2 * DAY, 'planned-1');
    const once = [cardOf(planned).review_count, logOf(planned).length, cardOf(planned).next_review === due];
    await takeBack(planned, 'planned-1');
    check('a new card given a due date by hand counts the rating from before that', JSON.stringify(once) === '[1,1,true]' && cardOf(planned).review_count === 0 && logOf(planned).length === 0, JSON.stringify([once, cardOf(planned).review_count]));

    // An open page's own rating, taken back after an older one only joined the log.
    const open = card(grown);
    await call('PUT', `/api/ai/flashcards/${open}`, { next_review: iso(Date.now() + 5 * DAY) });
    const found = cardOf(open);
    const mine = await rateLive(open, GOOD);
    await rateLate(open, AGAIN, Date.now() - HOUR);
    const back = await call('PUT', `/api/ai/flashcards/${open}`, srsSnapshot(found, mine.body?.last_reviewed));
    check('an open page takes its rating back: the schedule it found, and the older one still counted', back.status === 200
        && SCHEDULE.every(f => cardOf(open)[f] === found[f]) && cardOf(open).review_count === found.review_count + 1 && cardOf(open).lapses === found.lapses + 1
        && logOf(open).map(r => r.rating).join() === String(AGAIN), `${back.status} ${cardOf(open).review_count} ${cardOf(open).lapses} ${logOf(open).map(r => r.rating)}`);

    // A stamp from a clock that was a month ahead is no newer review: the card would never move again until then.
    const ahead = card({ ...grown, last_reviewed: iso(Date.now() + 30 * DAY), next_review: iso(Date.now() + 60 * DAY) });
    const moved = await rateLate(ahead, GOOD, Date.now() - HOUR);
    check('a card last reviewed next month, by its own account, is rated all the same', moved.outcome === 'recorded' && logOf(ahead)[0]?.stability_after > 0
        && Math.abs(Date.parse(cardOf(ahead).last_reviewed) - (Date.now() - HOUR)) < 5000, JSON.stringify([cardOf(ahead).last_reviewed, logOf(ahead)[0]?.stability_after]));
    const setAhead = card(grown);
    db.prepare("INSERT INTO schedule_events (card_id, kind, created_at) VALUES (?, 'set', ?)").run(setAhead, iso(Date.now() + 30 * DAY));
    await rateLate(setAhead, GOOD, Date.now() - HOUR);
    check('…and so is one whose schedule was set next month', logOf(setAhead)[0]?.stability_after > 0, JSON.stringify(logOf(setAhead)[0]));

    // Reviewed, or given its due date, by a computer whose clock is ten minutes
    // ahead of this one: what the learner says now is the newest all the same.
    const fast = card({ ...grown, last_reviewed: iso(Date.now() + 10 * MIN), next_review: iso(Date.now() + 12 * DAY) });
    const setFast = card({ ...grown, next_review: iso(Date.now() + 12 * DAY) });
    db.prepare("INSERT INTO schedule_events (card_id, kind, created_at) VALUES (?, 'set', ?)").run(setFast, iso(Date.now() + 10 * MIN));
    for (const [id, how] of [[fast, 'reviewed'], [setFast, 'given a due date']]) {
        const was = cardOf(id), name = randomUUID();
        const res = await rateLate(id, AGAIN, Date.now(), name);
        const now = cardOf(id);
        check(`a card ${how} by a clock ten minutes ahead comes back in minutes when it is rated Again now`, res.outcome === 'recorded' && now.state === 3 && Date.parse(now.next_review) - Date.now() < HOUR && now.review_count === was.review_count + 1,
            JSON.stringify([now.state, now.next_review, now.review_count]));
        await takeBack(id, name);
        check('…and is as it was once that is taken back', FIELDS.every(f => cardOf(id)[f] === was[f]) && logOf(id).length === 0, JSON.stringify(FIELDS.filter(f => cardOf(id)[f] !== was[f])));
    }
    const before = card({ ...grown, last_reviewed: iso(Date.now() + 10 * MIN), next_review: iso(Date.now() + 12 * DAY) });
    const due12 = cardOf(before).next_review;
    await rateLate(before, AGAIN, Date.now() - HOUR);
    check('control: given an hour ago it may be the older of the two, and the date stands', cardOf(before).next_review === due12 && logOf(before).length === 1, cardOf(before).next_review);

    // The newest of two, taken back where the older one never found its place.
    const pair = card(grown);
    const start = cardOf(pair);
    await rateLate(pair, GOOD, Date.now() - 2 * DAY, 'pair-2');
    db.prepare('UPDATE review_log SET state_before = 3 WHERE card_id = ?').run(pair);
    await rateLate(pair, GOOD, Date.now() - 3 * DAY, 'pair-1');
    await takeBack(pair, 'pair-2');
    check('the newest taken back puts the card back, not the count of the one that stays', cardOf(pair).stability === start.stability && cardOf(pair).last_reviewed === start.last_reviewed && cardOf(pair).review_count === start.review_count + 1 && logOf(pair).length === 1, JSON.stringify([cardOf(pair).stability, cardOf(pair).review_count]));
}

// ============================================================================
section('8. a card that was reported or deleted');
{
    const id = card();
    await rateLate(id, GOOD, Date.now() - 3 * DAY, 'gone-1');
    const mine = await call('POST', '/api/item-reports', { ref: `card:${id}`, reason: 'wrong' });
    check('(the learner\'s own card is parked by a report)', mine.status === 201, mine.text.slice(0, 160));
    const was = JSON.stringify([cardOf(id), logOf(id)]);
    const onParked = await rateLate(id, GOOD, Date.now() - DAY, 'gone-2');
    check('a rating of a reported card is refused, in words', onParked.status === 409 && onParked.outcome === 'refused' && !!onParked.body?.error && JSON.stringify([cardOf(id), logOf(id)]) === was, `${onParked.status} ${onParked.outcome}`);
    const knownParked = await rateLate(id, GOOD, Date.now() - 3 * DAY, 'gone-1');
    check('…one from before the report, sent again, is recorded already', knownParked.status === 200 && knownParked.outcome === 'recorded', `${knownParked.status} ${knownParked.outcome}`);
    const undoParked = await takeBack(id, 'gone-1');
    check('…and is not taken back while the report stands', undoParked.status === 409 && undoParked.outcome === 'refused' && JSON.stringify([cardOf(id), logOf(id)]) === was, `${undoParked.status} ${undoParked.outcome}`);
    const unknownParked = await takeBack(id, 'gone-3');
    await call('DELETE', `/api/item-reports/${mine.body?.report?.id}`);
    const after = await rateLate(id, GOOD, Date.now() - DAY, 'gone-2');
    check('…after the report is undone it is taken', after.outcome === 'recorded' && logOf(id).length === 2, `${after.status} ${after.outcome}`);
    const withdrawn = await rateLate(id, GOOD, Date.now() - 2 * DAY, 'gone-3');
    check('one taken back while the card was reported stays taken back', unknownParked.outcome === 'recorded' && withdrawn.outcome === 'recorded' && logOf(id).length === 2, `${unknownParked.outcome} ${withdrawn.outcome} ${logOf(id).length}`);

    softDelete('flashcards', id);
    const gone = await rateLate(id, GOOD, Date.now() - HOUR, 'gone-4');
    check('a rating of a deleted card is refused, by name', gone.status === 404 && gone.body?.conflict === 'deleted' && gone.outcome === 'refused' && logOf(id).length === 2, `${gone.status} ${gone.outcome}`);
    const known = await rateLate(id, GOOD, Date.now() - 3 * DAY, 'gone-1');
    check('…one from before, sent again, is recorded already', known.status === 200 && known.outcome === 'recorded', `${known.status} ${known.outcome}`);
    const undoGone = await takeBack(id, 'gone-1');
    check('…and is not taken back while the card is deleted, by name', undoGone.status === 404 && undoGone.body?.conflict === 'deleted' && undoGone.outcome === 'refused' && logOf(id).length === 2, `${undoGone.status} ${undoGone.outcome}`);
    const unknownGone = await takeBack(id, 'gone-5');
    restore('flashcards', id);
    const later = await rateLate(id, GOOD, Date.now() - HOUR, 'gone-4');
    check('…restored: it is taken', later.outcome === 'recorded' && logOf(id).length === 3, `${later.status} ${later.outcome}`);
    await rateLate(id, GOOD, Date.now() - HOUR, 'gone-5');
    check('one taken back while the card was deleted stays taken back', unknownGone.outcome === 'recorded' && logOf(id).length === 3, `${unknownGone.outcome} ${logOf(id).length}`);

    db.prepare('DELETE FROM flashcards WHERE id = ?').run(id);
    const forGood = await rateLate(id, GOOD, Date.now() - 3 * DAY, 'gone-1');
    const never = await rateLate(id, GOOD, Date.now() - 3 * DAY, 'gone-6');
    const undoNever = await takeBack(id, 'gone-1');
    check('deleted for good: one from before is recorded, a new one refused, an undo has nothing left to do', forGood.outcome === 'recorded' && never.outcome === 'refused' && undoNever.outcome === 'recorded', `${forGood.outcome} ${never.outcome} ${undoNever.outcome}`);
}
{
    // A report takes a card a model wrote away; the report's Undo brings it back.
    const id = card({ generated_by: 'stub-model' });
    await rateLate(id, GOOD, Date.now() - 3 * DAY, 'taken-1');
    const report = await call('POST', '/api/item-reports', { ref: `card:${id}`, reason: 'wrong' });
    const rated = await rateLate(id, GOOD, Date.now() - DAY, 'taken-2');
    const undone = await takeBack(id, 'taken-1');
    check('taking back a rating of a card its report took is refused as reported, not as deleted', report.status === 201 && undone.status === 409 && undone.outcome === 'refused' && undone.body?.conflict === 'reported', `${report.status} ${undone.status} ${undone.body?.conflict}`);
    // The review screens go on past a card they know by this key to be gone.
    check('…a rating of it is told the card is gone, so a session does not stop on it', rated.status === 404 && rated.outcome === 'refused' && rated.body?.messageKey === 'Flashcard not found' && !rated.body?.conflict, `${rated.status} ${rated.outcome} ${JSON.stringify(rated.body)}`);
    await call('DELETE', `/api/item-reports/${report.body?.report?.id}`);
    const back = await takeBack(id, 'taken-1');
    check('…and its rating is taken back once the report is undone', back.outcome === 'recorded' && logOf(id).length === 0, `${back.status} ${back.outcome} ${logOf(id).length}`);
}

// ============================================================================
section('9. what a rating of an old version of a card says about its topic');
{
    const n = topic('Reported, then edited');
    const evidence = () => db.prepare("SELECT * FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'flashcard' ORDER BY id").all(n);
    const [odd, ...rest] = Array.from({ length: 12 }, () => card({}, n));
    await call('POST', '/api/item-reports', { ref: `card:${odd}`, reason: 'wrong' });
    await call('PUT', `/api/ai/flashcards/${odd}`, { front: 'Put right' });
    // Rated on the phone before the edit, arriving after it.
    await rateLate(odd, AGAIN, Date.now() - 2 * DAY);
    let sent = 0;
    while (evidence().length === 0 && sent < rest.length) await rateLate(rest[sent++], GOOD, Date.now() - DAY - (rest.length - sent) * MIN);
    const [row] = evidence();
    check('a rating given before the learner put the card right does not count against the topic', row && row.score === row.total && row.total === sent, JSON.stringify(row ?? null));
    check('…and the ratings that do are dated when they were given', row && Math.abs(Date.parse(`${row.created_at.replace(' ', 'T')}Z`) - (Date.now() - DAY)) < HOUR, row?.created_at);
    await rateLate(odd, AGAIN, Date.now());
    const covered = new Set(evidence().flatMap(r => JSON.parse(r.metadata).reviews));
    for (let i = 0; i < 8 && evidence().length < 2; i++) await rateLate(rest[i], GOOD, Date.now());
    const later = evidence().at(-1);
    const [, newest] = logOf(odd);
    check('one given after it does', evidence().length === 2 && !covered.has(newest.uuid) && JSON.parse(later.metadata).reviews.includes(newest.uuid) && !JSON.parse(later.metadata).reviews.includes(logOf(odd)[0].uuid), JSON.stringify(later?.metadata));

    // The same when the old rating is the one that fills the batch, on a card nothing has happened to since or in its place among newer ones.
    for (const placed of [false, true]) {
        const f = topic(`Edited, and an old rating comes last${placed ? ', before a newer one' : ''}`);
        const batches = () => db.prepare("SELECT score, total, metadata FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'flashcard'").all(f);
        const edited = card({}, f);
        await call('POST', '/api/item-reports', { ref: `card:${edited}`, reason: 'wrong' });
        await call('PUT', `/api/ai/flashcards/${edited}`, { front: 'Put right' });
        for (const c of [placed ? edited : card({}, f), card({}, f), card({}, f)]) await rateLive(c, GOOD);
        await rateLate(edited, AGAIN, Date.now() - DAY);
        const early = batches().length;
        await rateLive(card({}, f), GOOD);
        const [whole] = batches();
        check(`…nor does it fill a batch${placed ? ' from its place before a newer one' : ''}`, logOf(edited)[0]?.rating === AGAIN && early === 0 && whole?.total === 4 && whole.score === 4 && !JSON.parse(whole.metadata).reviews.includes(logOf(edited)[0].uuid), `${early} ${JSON.stringify(whole ?? null)}`);
    }

    // The batch is as new as the newest rating in it, not as the one that filled it.
    const d = topic('Dated by the newest');
    const observed = () => db.prepare("SELECT total, created_at AS at FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'flashcard'").all(d);
    const mixed = Array.from({ length: 8 }, () => card({}, d));
    for (const c of mixed.slice(0, 3)) await rateLive(c, GOOD);
    for (const c of mixed.slice(3)) if (!observed().length) await rateLate(c, GOOD, Date.now() - 30 * DAY);
    const [batch] = observed();
    const topicAt = db.prepare('SELECT last_updated FROM node_mastery WHERE node_id = ?').get(d)?.last_updated;
    const ago = (stamp) => Date.now() - Date.parse(`${stamp.replace(' ', 'T')}Z`);
    check('three ratings from today and one from last month are an observation of today', batch?.total === 4 && ago(batch.at) < HOUR && ago(topicAt) < HOUR, `${JSON.stringify(batch)} ${topicAt}`);

    // A page without the header dates its rating by its own clock: a slow one is no reason to doubt it was given after the edit.
    const s = topic('Edited, then rated on a slow clock');
    const slow = card({}, s);
    await call('POST', '/api/item-reports', { ref: `card:${slow}`, reason: 'wrong' });
    await call('PUT', `/api/ai/flashcards/${slow}`, { front: 'Put right' });
    await rateLive(slow, GOOD, Date.now() - 10 * MIN);
    for (let i = 0; i < 3; i++) await rateLive(card({}, s), GOOD);
    const [first] = db.prepare("SELECT metadata FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'flashcard'").all(s);
    check('a rating that did not arrive late counts, whatever the page\'s clock says', !!first && JSON.parse(first.metadata).reviews.includes(logOf(slow)[0].uuid), first?.metadata);

    // The same, sent again under a name because its reply was lost.
    const again = topic('Edited, rated on a slow clock, and sent twice');
    const twice = card({}, again);
    await call('POST', '/api/item-reports', { ref: `card:${twice}`, reason: 'wrong' });
    await call('PUT', `/api/ai/flashcards/${twice}`, { front: 'Put right' });
    const body = computeSrsUpdate(cardOf(twice), 'good', new Date(Date.now() - 10 * MIN));
    await call('PUT', `/api/ai/flashcards/${twice}`, body);
    const resent = await call('PUT', `/api/ai/flashcards/${twice}`, body, late(Date.now() - 10 * MIN, 'edited-1'));
    for (let i = 0; i < 3; i++) await rateLive(card({}, again), GOOD);
    const [batched] = db.prepare("SELECT metadata FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'flashcard'").all(again);
    check('…also when the page sends it a second time, under a name', resent.outcome === 'recorded' && !!batched && JSON.parse(batched.metadata).reviews.includes(logOf(twice)[0].uuid) && logOf(twice).length === 1, `${resent.outcome} ${batched?.metadata}`);

    // A rating that joins its place among newer ones counts as well.
    const m = topic('Rated out of order');
    const cards = Array.from({ length: 6 }, () => card({}, m));
    for (const c of cards.slice(0, 2)) await rateLive(c, GOOD);
    for (const c of cards.slice(0, 2)) await rateLate(c, GOOD, Date.now() - 2 * DAY);
    for (const c of cards.slice(2)) await rateLate(c, GOOD, Date.now() - DAY);
    const counted = db.prepare("SELECT SUM(total) AS n FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'flashcard'").get(m).n;
    check('a rating placed before a newer one is evidence too', counted >= 5, String(counted));
}

// ============================================================================
section('10. a card\'s report, sent late');
{
    const id = card();
    const t = Date.now() - 2 * DAY;
    const send = (name, body = { ref: `card:${id}`, reason: 'wrong', note: 'The article is wrong.' }) => call('POST', '/api/item-reports', body, late(t, name));
    const one = await send('report-1');
    check('it is filed, and said so', one.status === 201 && one.outcome === 'recorded' && one.body?.report?.ref === `card:${id}` && one.body.existing === false, `${one.status} ${one.outcome} ${one.text.slice(0, 160)}`);
    check('…at the time it was made', Math.abs(Date.parse(one.body?.report?.createdAt) - t) < 5000, one.body?.report?.createdAt);
    const two = await send('report-1');
    check('…once, with the same report back', two.outcome === 'recorded' && two.body?.report?.id === one.body?.report?.id && count('item_reports', 'item_key = ?', `card:${id}`) === 1, two.text.slice(0, 120));
    await call('DELETE', `/api/item-reports/${one.body?.report?.id}`);
    const three = await send('report-1');
    check('one the learner has undone since is not filed again', three.outcome === 'recorded' && !!three.body?.report?.undoneAt && count('item_reports', 'item_key = ? AND undone_at IS NULL', `card:${id}`) === 0, three.text.slice(0, 160));
    const standing = await call('POST', '/api/item-reports', { ref: `card:${id}`, reason: 'other' });
    const joined = await send('report-2');
    check('one on an item reported meanwhile is that report', joined.status === 200 && joined.outcome === 'recorded' && joined.body?.existing === true && joined.body.report?.id === standing.body?.report?.id, joined.text.slice(0, 160));
    const cross = await send('report-1', { ref: `card:${card()}`, reason: 'wrong' });
    check('one name on two reports is refused', cross.status === 409 && cross.outcome === 'refused', `${cross.status} ${cross.outcome}`);
    const bad = await send('report-3', { ref: `card:${id}`, reason: 'because' });
    check('a report nobody can read is refused', bad.status === 400 && bad.outcome === 'refused', `${bad.status} ${bad.outcome}`);

    // A lesson card whose number has gone to another topic's since (an older copy of the library put back).
    const [mine, theirs] = [topic('Reported topic'), topic('Another topic')];
    const row = Number(db.prepare("INSERT INTO feed_items (node_id, kind, seq, status, content, meta) VALUES (?, 'lesson', 1, 'ready', 'Text.', ?)").run(theirs, JSON.stringify({ partIndex: 1, partTitle: 'Part' })).lastInsertRowid);
    const uuid = db.prepare('SELECT uuid FROM nodes WHERE id = ?').get(mine).uuid;
    const stray = await call('POST', '/api/item-reports', { ref: `fi:${row}`, reason: 'wrong' }, late(t, 'report-4', { node: [mine, uuid] }));
    check('a report never lands on another topic\'s lesson', stray.status === 409 && stray.outcome === 'refused' && count('item_reports', 'item_key = ?', `fi:${row}`) === 0, `${stray.status} ${stray.outcome}`);
    const right = await call('POST', '/api/item-reports', { ref: `fi:${row}`, reason: 'wrong' }, late(t, 'report-5', { node: [theirs, db.prepare('SELECT uuid FROM nodes WHERE id = ?').get(theirs).uuid] }));
    check('…and does on its own', right.status === 201 && right.outcome === 'recorded', `${right.status} ${right.outcome} ${right.text.slice(0, 120)}`);
}

// ============================================================================
section('11. a page or an agent that takes back its rating after an earlier one arrived');
{
    const page = card();
    const start = cardOf(page);
    const now = Date.now();
    const grown = { stability: 30, stability_fast: 20, fsrs_difficulty: 6, state: 2, last_interval: 30, review_count: 5, lapses: 1, last_reviewed: iso(now - 40 * DAY), next_review: iso(now - 10 * DAY) };
    const put = (id, body, headers) => call('PUT', `/api/ai/flashcards/${id}`, body, headers);
    const update = computeSrsUpdate(start, 'good', new Date(now));
    await call('PUT', `/api/ai/flashcards/${page}`, update);
    const snapshot = srsSnapshot(start, update.last_reviewed);
    await rateLate(page, GOOD, now - 3 * DAY, 'open-1');
    const undo = await call('PUT', `/api/ai/flashcards/${page}`, snapshot);
    const off = offFrom(page, expected(start, [{ t: timeOf('open-1'), rating: GOOD }]));
    check('an open page: the earlier rating stays, on the card and in the log', undo.status === 200 && off === null, `${undo.status} ${off}`);
    check('…and the reply is that card', undo.body?.review_count === 1 && undo.body.last_reviewed === cardOf(page).last_reviewed, undo.text.slice(0, 160));

    // The same on a card with a history: the page's copy of it is above anything the log now says.
    const long = card(grown);
    const begun = cardOf(long);
    await rateLive(long, GOOD, now - 2 * DAY);
    const seen = cardOf(long);
    const last = await rateLive(long, GOOD, now);
    await rateLate(long, AGAIN, now - 3 * DAY, 'open-2');
    const grownUndo = await call('PUT', `/api/ai/flashcards/${long}`, srsSnapshot(seen, last.body?.last_reviewed));
    const grownOff = offFrom(long, expected(begun, [{ t: timeOf('open-2'), rating: AGAIN }, { t: now - 2 * DAY, rating: GOOD }]));
    check('a card with a history: the same', grownUndo.status === 200 && grownOff === null, `${grownUndo.status} ${grownUndo.text.slice(0, 120)} ${grownOff}`);

    // An earlier rating that left again is as much a change as one that came.
    const fewer = card();
    const none = cardOf(fewer);
    await rateLate(fewer, AGAIN, now - 3 * DAY, 'open-3');
    const withIt = cardOf(fewer);
    const after = await rateLive(fewer, GOOD);
    await takeBack(fewer, 'open-3');
    const lessUndo = await call('PUT', `/api/ai/flashcards/${fewer}`, srsSnapshot(withIt, after.body?.last_reviewed));
    const lessOff = offFrom(fewer, expected(none, []));
    check('an earlier rating taken back meanwhile stays taken back', lessUndo.status === 200 && lessOff === null, `${lessUndo.status} ${lessOff}`);

    // One came and another left: the card counts as many as the page expects, and they are not the same ones.
    const swapped = card(grown);
    const bottom = cardOf(swapped);
    await rateLate(swapped, AGAIN, now - 3 * DAY, 'open-8');
    const swapCopy = cardOf(swapped);
    const onTop = await rateLive(swapped, GOOD, now);
    await rateLate(swapped, EASY, now - 2 * DAY, 'open-9');
    await takeBack(swapped, 'open-8');
    const swapUndo = await put(swapped, srsSnapshot(swapCopy, onTop.body?.last_reviewed));
    const swapOff = offFrom(swapped, expected(bottom, [{ t: timeOf('open-9'), rating: EASY }]));
    check('one that came after the page rated while another left: the one that came stays', swapUndo.status === 200 && swapOff === null, `${swapUndo.status} ${swapOff}`);

    // Both before the page rated its copy: nothing came since, and the count fits. The page's rating wrote the lapse of its copy.
    const mended = card(grown);
    const sound = cardOf(mended);
    await rateLate(mended, AGAIN, now - 2 * HOUR, 'open-10');
    const slip = cardOf(mended);
    await takeBack(mended, 'open-10');
    await rateLate(mended, EASY, now - HOUR, 'open-11');
    const blind = await put(mended, computeSrsUpdate(slip, 'good', new Date(now)));
    const mendedUndo = await put(mended, srsSnapshot(slip, blind.body?.last_reviewed));
    const easyAlone = expected(sound, [{ t: timeOf('open-11'), rating: EASY }]);
    const mendedOff = offFrom(mended, { ...easyAlone, card: { ...easyAlone.card, lapses: slip.lapses } });
    check('…and before it: the memory of the rating taken back does not return with the page\'s copy', mendedUndo.status === 200 && mendedOff === null, `${mendedUndo.status} ${mendedOff}`);

    // The same rating both times, on a card without a history: the copy has the right memory, from the review that left.
    const pressed = card();
    const unpressed = cardOf(pressed);
    await rateLate(pressed, GOOD, now - 2 * HOUR, 'open-12');
    const firstPress = cardOf(pressed);
    await takeBack(pressed, 'open-12');
    await rateLate(pressed, GOOD, now - HOUR, 'open-13');
    const upon = await put(pressed, computeSrsUpdate(firstPress, 'good', new Date(now)));
    const pressedUndo = await put(pressed, srsSnapshot(firstPress, upon.body?.last_reviewed));
    const pressedOff = offFrom(pressed, expected(unpressed, [{ t: timeOf('open-13'), rating: GOOD }]));
    check('…nor the time of one that was given again', pressedUndo.status === 200 && pressedOff === null, `${pressedUndo.status} ${pressedOff}`);

    // A card on a learning step whose earlier reviews are in no log: the review itself says what it found.
    const unlogged = card({ stability: 2, stability_fast: 1.5, fsrs_difficulty: 6, state: 1, learning_steps: 1, review_count: 2, last_interval: 0, last_reviewed: iso(now - 3 * DAY), next_review: iso(now - 3 * DAY + 10 * MIN) });
    await rateLate(unlogged, AGAIN, now - 2 * HOUR, 'open-14');
    const step = cardOf(unlogged);
    await takeBack(unlogged, 'open-14');
    await rateLate(unlogged, HARD, now - HOUR, 'open-15');
    const stepBefore = cardOf(unlogged);
    const guessed = await put(unlogged, computeSrsUpdate(step, 'good', new Date(now)));
    const stepUndo = await put(unlogged, srsSnapshot(step, guessed.body?.last_reviewed));
    const stepOff = FIELDS.find(f => !['learning_steps', 'next_review'].includes(f) && !near(cardOf(unlogged)[f], stepBefore[f]));
    check('a rating leaves a card whose earlier reviews are not in the log as well: its memory and counts are back, its learning step starts again, due now', stepUndo.status === 200 && !stepOff && logOf(unlogged).length === 1 && Date.parse(cardOf(unlogged).next_review) <= Date.now(), `${stepUndo.status} ${stepOff} ${cardOf(unlogged)[stepOff]} ${cardOf(unlogged).next_review}`);

    // The same, and the page's clock is behind: the review before its rating is the one it was given after.
    const lagged = card({ stability: 2, stability_fast: 1.5, fsrs_difficulty: 6, state: 1, learning_steps: 1, review_count: 2, last_interval: 0, last_reviewed: iso(now - 3 * DAY), next_review: iso(now - 3 * DAY + 10 * MIN) });
    const laggedCopy = cardOf(lagged);
    await rateLate(lagged, HARD, now - 10 * MIN, 'open-17');
    const hardAlone = cardOf(lagged);
    const behindIt = await put(lagged, computeSrsUpdate(hardAlone, 'good', new Date(now - 30 * MIN)));
    const laggedUndo = await put(lagged, srsSnapshot(laggedCopy, behindIt.body?.last_reviewed));
    const laggedOff = FIELDS.find(f => !['learning_steps', 'next_review'].includes(f) && !near(cardOf(lagged)[f], hardAlone[f]));
    check('…on a slow clock too', laggedUndo.status === 200 && !laggedOff && logOf(lagged).length === 1, `${laggedUndo.status} ${laggedOff} ${cardOf(lagged)[laggedOff]} not ${hardAlone[laggedOff]}`);

    // A review logged by an earlier version keeps the days before it to six places, up to 43 ms off. The page's copy is exact.
    const sixPlaces = card({ ...grown, last_reviewed: iso(now - 40 * DAY - 40), next_review: iso(now - 10 * DAY - 40) });
    const exact = cardOf(sixPlaces);
    const logged = await rateLive(sixPlaces, GOOD, now);
    db.prepare('UPDATE review_log SET elapsed_days = ? WHERE card_id = ?').run(Number(logOf(sixPlaces)[0].elapsed_days.toFixed(6)), sixPlaces);
    const sixUndo = await put(sixPlaces, srsSnapshot(exact, logged.body?.last_reviewed));
    const sixOff = offFrom(sixPlaces, expected(exact, []));
    check('the undo of a review an earlier version logged puts the card back to the letter', sixUndo.status === 200 && sixOff === null, `${sixUndo.status} ${sixOff}`);
    const nearCopy = card(grown);
    const asItWas = cardOf(nearCopy);
    const ratedOnce = await rateLive(nearCopy, GOOD, now);
    const nearUndo = await put(nearCopy, srsSnapshot({ ...asItWas, last_reviewed: iso(Date.parse(asItWas.last_reviewed) - 1000) }, ratedOnce.body?.last_reviewed));
    const nearOff = offFrom(nearCopy, expected(asItWas, []));
    check('a copy of the card from a second before the review its rating found is not put back', nearUndo.status === 200 && nearOff === null, `${nearUndo.status} ${nearOff}`);

    // A memory written by something that left no trace here stands, and so does the time of the card's newest review.
    const foreign = card(grown);
    const foreignCopy = cardOf(foreign);
    const topmost = await rateLive(foreign, GOOD, now);
    await rateLate(foreign, GOOD, now - 60 * DAY);
    db.prepare('UPDATE flashcards SET stability = 99 WHERE id = ?').run(foreign);
    const foreignUndo = await put(foreign, srsSnapshot(foreignCopy, topmost.body?.last_reviewed));
    check('a copy of the card is not put back over a memory the rating did not write', foreignUndo.status === 200 && cardOf(foreign).stability === 99 && logOf(foreign).length === 1, `${foreignUndo.status} ${cardOf(foreign).stability} ${logOf(foreign).length}`);
    const plain = card(grown);
    const written = iso(now - HOUR).replace(/\.\d+Z$/, 'Z');
    await put(plain, { ...computeSrsUpdate(cardOf(plain), 'good', new Date(written)), last_reviewed: written });
    const stamps = [];
    await rateLate(plain, HARD, now - DAY, 'open-18');
    stamps.push(cardOf(plain).last_reviewed, logOf(plain).length);
    await takeBack(plain, 'open-18');
    stamps.push(cardOf(plain).last_reviewed, logOf(plain).length);
    check('an older rating that comes and goes leaves the time of the newest as it was written', stamps.join() === [written, 2, written, 1].join(), stamps.join());

    // The page's clock is five minutes behind: its rating is dated before the one it was given after.
    for (const [what, from, copies, older] of [
        ['which its copy of the card lacks', grown, 'stale', false], ['which its copy has', grown, 'fresh', false], ['and a third arrives', grown, 'fresh', true],
        ['and it sends no copy', grown, 'none', false], ['on a card without a history', {}, 'none', false],
    ]) {
        const id = card(from);
        const bottomed = cardOf(id);
        await rateLate(id, copies === 'stale' ? GOOD : AGAIN, Date.now() - MIN);
        const phoned = cardOf(id);
        const copy = copies === 'stale' ? bottomed : phoned;
        const slowly = await put(id, computeSrsUpdate(copy, copies === 'stale' ? 'easy' : 'hard', new Date(Date.now() - 5 * MIN)));
        if (older) await rateLate(id, GOOD, Date.now() - 30 * DAY);
        const undo = await put(id, copies === 'none' ? { undo_review: true, undo_of: slowly.body?.last_reviewed } : srsSnapshot(copy, slowly.body?.last_reviewed));
        const got = cardOf(id);
        const want = { ...phoned, review_count: phoned.review_count + (older ? 1 : 0) };
        const wrong = FIELDS.find(f => !near(got[f] ?? null, want[f] ?? null));
        check(`a rating dated before the one it followed leaves the card at that one, ${what}`, slowly.status === 200 && undo.status === 200 && !wrong && logOf(id).length === (older ? 2 : 1), `${slowly.status} ${slowly.text.slice(0, 90)} ${undo.status} ${wrong} ${got[wrong]} not ${want[wrong]} ${logOf(id).length}`);
    }

    // The page's clock is half an hour ahead: by the times alone the older one left before the newer was given.
    const fast = card(grown);
    const untouched = cardOf(fast);
    await rateLate(fast, AGAIN, now - 2 * HOUR, 'open-4');
    const fastCopy = cardOf(fast);
    const early = await rateLive(fast, GOOD, now + 30 * MIN);
    await takeBack(fast, 'open-4');
    const fastUndo = await call('PUT', `/api/ai/flashcards/${fast}`, srsSnapshot(fastCopy, early.body?.last_reviewed));
    const fastOff = offFrom(fast, expected(untouched, []));
    check('…also when the page\'s clock is ahead', fastUndo.status === 200 && fastOff === null, `${fastUndo.status} ${fastOff}`);

    // The reply to an undo is lost, and the page sends it again.
    const lost = card(grown);
    const lostCopy = cardOf(lost);
    const newest = await rateLive(lost, GOOD, now - HOUR);
    await rateLate(lost, AGAIN, now - 3 * DAY, 'open-5');
    const sends = [];
    for (let i = 0; i < 2; i++) sends.push({ ...await call('PUT', `/api/ai/flashcards/${lost}`, srsSnapshot(lostCopy, newest.body?.last_reviewed)), off: offFrom(lost, expected(lostCopy, [{ t: timeOf('open-5'), rating: AGAIN }])) });
    check('an undo sent again after an earlier rating arrived is answered as the first was', sends.every(s => s.status === 200 && s.off === null), sends.map(s => `${s.status} ${s.off}`).join(' / '));
    await rateLive(lost, GOOD, now);
    const tooLate = await call('PUT', `/api/ai/flashcards/${lost}`, srsSnapshot(lostCopy, newest.body?.last_reviewed));
    check('…and is refused once the card was reviewed after that rating', tooLate.status === 409 && logOf(lost).length === 2, `${tooLate.status} ${logOf(lost).length}`);

    // An undo that brings no copy of the card, or half of one, has nothing to put back: the log says what the card was.
    const bare = card();
    const clean = cardOf(bare);
    await rateLate(bare, AGAIN, now - 3 * DAY, 'open-6');
    const only = await rateLive(bare, GOOD);
    await takeBack(bare, 'open-6');
    const bareUndo = await call('PUT', `/api/ai/flashcards/${bare}`, { undo_review: true, undo_of: only.body?.last_reviewed });
    const bareOff = offFrom(bare, expected(clean, []));
    check('an undo without a copy of the card leaves no hole in it', bareUndo.status === 200 && bareOff === null, `${bareUndo.status} ${bareOff}`);

    // The page rated from a copy made before another device's rating came, so its copy has no trace of that one.
    const stale = card(grown);
    const oldCopy = cardOf(stale);
    await rateLate(stale, GOOD, now - HOUR, 'open-7');
    const over = await put(stale, computeSrsUpdate(oldCopy, 'good', new Date(now)));
    const staleUndo = await put(stale, srsSnapshot(oldCopy, over.body?.last_reviewed));
    const staleOff = offFrom(stale, expected(oldCopy, [{ t: timeOf('open-7'), rating: GOOD }]));
    check('a rating the page did not know of when it rated is not erased with it', staleUndo.status === 200 && staleOff === null, `${staleUndo.status} ${staleOff}`);

    // Two ratings and both their undos, on a clock half an hour behind: by the times alone the due date set before them came after.
    const hand = card(grown);
    await put(hand, { next_review: iso(now + 5 * DAY) });
    const asSet = cardOf(hand);
    const undos = [];
    for (const t of [now - 30 * MIN, now - 29 * MIN]) {
        const copy = cardOf(hand);
        undos.unshift(srsSnapshot(copy, (await rateLive(hand, GOOD, t)).body?.last_reviewed));
    }
    const undone = [];
    for (const u of undos) undone.push((await put(hand, u)).status);
    const handOff = offFrom(hand, expected(asSet, []));
    check('two ratings taken back one after the other leave the card as it was', undone.join() === '200,200' && handOff === null, `${undone} ${handOff}`);

    // The same clock, and an older rating that arrived before the page rated; or a card that has never counted its reviews.
    for (const [what, more, arrives] of [['an older rating arrived', {}, true], ['its reviews were never counted', { review_count: null }, false]]) {
        const id = card({ ...grown, ...more });
        await put(id, { next_review: iso(now + 5 * DAY) });
        const copy = cardOf(id);
        if (arrives) await rateLate(id, GOOD, now - HOUR);
        const counted = cardOf(id).review_count ?? 0;
        const behind = await put(id, computeSrsUpdate(copy, 'good', new Date(now - 30 * MIN)));
        const back = await put(id, srsSnapshot(copy, behind.body?.last_reviewed));
        const got = cardOf(id);
        const off = FIELDS.find(f => !near(got[f], f === 'review_count' ? counted : copy[f]));
        check(`a due date set by hand before the rating is back after its undo, ${what}`, back.status === 200 && !off && logOf(id).length === (arrives ? 1 : 0), `${back.status} ${off} ${got[off]}`);
    }

    // Set after the rating it stays, whatever the page's clock said of that rating.
    for (const skew of [-30, 0, 30]) {
        const id = card(grown);
        const copy = cardOf(id);
        const given = await put(id, computeSrsUpdate(copy, 'good', new Date(now + skew * MIN)));
        const due = iso(now + 3 * DAY);
        await put(id, { next_review: due });
        await rateLate(id, AGAIN, now - DAY);
        const back = await put(id, srsSnapshot(copy, given.body?.last_reviewed));
        check(`a due date set by hand after the rating stays through its undo when an older one arrived, clock ${skew} minutes off`, back.status === 200 && cardOf(id).next_review === due && logOf(id).length === 1, `${back.status} ${cardOf(id).next_review} ${logOf(id).length}`);
    }

    // Set between two ratings that are both taken back by name, the newer first. A page may write its time without the milliseconds.
    for (const [how, from, stamp] of [
        ['', grown, iso], ['on a learning step', {}, iso], ['a time written the short way', grown, (ms) => iso(Math.floor(ms / 1000) * 1000).replace('.000Z', 'Z')],
    ]) {
        const id = card(from);
        const at = stamp(now - 3 * DAY);
        const one = { ...computeSrsUpdate(cardOf(id), 'good', new Date(at)), last_reviewed: at };
        await put(id, one);
        await put(id, { next_review: iso(now + 3 * DAY) });
        const between = cardOf(id);
        const two = computeSrsUpdate(between, 'good', new Date(now - HOUR));
        await put(id, two);
        // The replies were lost, and both went again under a name.
        const [first, second] = [randomUUID(), randomUUID()];
        await put(id, one, late(Date.parse(at), first));
        await put(id, two, late(now - HOUR, second));
        const back = await takeBack(id, second);
        const same = () => FIELDS.find(f => (f === 'last_reviewed' ? Date.parse(cardOf(id)[f]) !== Date.parse(between[f]) : f !== 'review_count' && !near(cardOf(id)[f] ?? null, between[f] ?? null)));
        const off = same();
        check(`a due date set by hand between two ratings is back once the newer is taken back by name${how && `, ${how}`}`, back.status === 200 && !off && logOf(id).length === 1 && cardOf(id).review_count === between.review_count, `${back.status} ${off} ${cardOf(id)[off]} not ${between[off]}`);
        const both = await takeBack(id, first);
        check('…and stays when the older one is too', both.status === 200 && !same() && logOf(id).length === 0 && cardOf(id).review_count === between.review_count - 1, `${both.status} ${same()} ${cardOf(id).next_review}`);
    }
    // Two dates set on one review, and a page that knows of neither rates and takes it back.
    const redated = card(grown);
    const undated = cardOf(redated);
    await rateLive(redated, GOOD, now - 3 * DAY);
    for (const days of [1, 4]) await put(redated, { next_review: iso(now + days * DAY) });
    const unaware = await put(redated, computeSrsUpdate(undated, 'good', new Date(now - HOUR)));
    const redatedUndo = await put(redated, srsSnapshot(undated, unaware.body?.last_reviewed));
    check('of two dates set by hand on one review the newer is back', redatedUndo.status === 200 && cardOf(redated).next_review === iso(now + 4 * DAY), `${redatedUndo.status} ${cardOf(redated).next_review}`);

    // A date set by hand keeps the memory of that moment beside it. A review that memory came from is gone since.
    const reworked = card(grown);
    const before3 = cardOf(reworked);
    await rateLate(reworked, AGAIN, now - 3 * DAY, 'open-19');
    await rateLive(reworked, GOOD, now - 2 * DAY);
    await put(reworked, { next_review: iso(now + 5 * DAY) });
    const withAll = cardOf(reworked);
    const newest3 = await rateLive(reworked, GOOD, now - HOUR);
    await takeBack(reworked, 'open-19');
    const reworkedUndo = await put(reworked, srsSnapshot(withAll, newest3.body?.last_reviewed));
    const goodAlone = expected(before3, [{ t: now - 2 * DAY, rating: GOOD }]).card;
    const reworkedOff = ['stability', 'stability_fast', 'fsrs_difficulty', 'last_reviewed', 'review_count', 'lapses'].find(f => !near(cardOf(reworked)[f], goodAlone[f]));
    check('a date set by hand does not bring back the memory of a rating taken back since', reworkedUndo.status === 200 && !reworkedOff && logOf(reworked).length === 1, `${reworkedUndo.status} ${reworkedOff} ${cardOf(reworked)[reworkedOff]} not ${goodAlone[reworkedOff]}`);

    const planned = card();
    const dated = await put(planned, { next_review: iso(now + 12 * HOUR) });
    await rateLate(planned, GOOD, Date.now() + 5, 'open-16');
    await takeBack(planned, 'open-16');
    check('a due date set on a card never reviewed is back when its first rating is taken back by name', dated.status === 200 && cardOf(planned).next_review === iso(now + 12 * HOUR) && cardOf(planned).stability === null && cardOf(planned).review_count === 0, `${dated.status} ${cardOf(planned).next_review} ${cardOf(planned).stability}`);

    // Started over, then rated on the clock that is behind: its reviews count from there.
    const startOver = { review_count: 0, lapses: 0, state: 0, stability: null, stability_fast: null, fsrs_difficulty: null, last_reviewed: null, next_review: null, last_interval: null, learning_steps: 0, difficulty: 0 };
    const over2 = card(grown);
    await put(over2, startOver);
    const begun2 = cardOf(over2);
    const first2 = await put(over2, computeSrsUpdate(begun2, 'good', new Date(now - 30 * MIN)));
    const back2 = await put(over2, { undo_review: true, undo_of: first2.body?.last_reviewed });
    const off2 = offFrom(over2, expected(begun2, []));
    check('a card started over and rated on a slow clock has no reviews once that one is taken back', back2.status === 200 && off2 === null, `${back2.status} ${off2}`);
    const early2 = computeSrsUpdate(cardOf(over2), 'good', new Date(now - 31 * MIN));
    await put(over2, early2);
    await rateLive(over2, GOOD, now - 30 * MIN);
    await put(over2, early2, late(now, 'over-1'));
    await takeBack(over2, 'over-1');
    check('…and one once the older of two is', logOf(over2).length === 1 && cardOf(over2).review_count === 1, `${logOf(over2).length} ${cardOf(over2).review_count}`);

    // A page from before the scheduler had a memory sends a rating without one, and it counts like any other.
    const withoutMemory = (id, t) => {
        const { stability: _s, stability_fast: _f, fsrs_difficulty: _d, ...rest } = computeSrsUpdate(cardOf(id), 'good', new Date(t));
        return put(id, rest);
    };
    const over3 = card(grown);
    await put(over3, startOver);
    const first3 = await withoutMemory(over3, now - 30 * MIN);
    const counted3 = cardOf(over3).review_count;
    const back3 = await put(over3, { undo_review: true, undo_of: first3.body?.last_reviewed });
    check('a rating without a memory, given to a card started over, leaves with its count', counted3 === 1 && back3.status === 200 && logOf(over3).length === 0 && cardOf(over3).review_count === 0, `${counted3} ${back3.status} ${logOf(over3).length} ${cardOf(over3).review_count}`);
    const older3 = await withoutMemory(over3, now - 31 * MIN);
    await rateLive(over3, GOOD, now - 30 * MIN);
    await put(over3, { rating: 'good', last_reviewed: older3.body?.last_reviewed }, late(now - 31 * MIN, 'over-2'));
    await takeBack(over3, 'over-2');
    check('…and when the card has been rated again since', logOf(over3).length === 1 && cardOf(over3).review_count === 1, `${logOf(over3).length} ${cardOf(over3).review_count}`);

    // A start-over an earlier version recorded, without the list of the reviews before it.
    const over4 = card(grown);
    await rateLive(over4, GOOD, now - 20 * MIN);
    await put(over4, startOver);
    db.prepare("UPDATE schedule_events SET schedule = json_remove(schedule, '$.uncounted') WHERE card_id = ?").run(over4);
    const first4 = await rateLive(over4, GOOD, now - 30 * MIN);
    const counted4 = cardOf(over4).review_count;
    const back4 = await put(over4, { undo_review: true, undo_of: first4.body?.last_reviewed });
    check('after a start-over with no list of the reviews before it, a rating is counted and leaves with its count', counted4 === 1 && back4.status === 200 && logOf(over4).length === 1 && cardOf(over4).review_count === 0 && isNew(cardOf(over4)), `${counted4} ${back4.status} ${logOf(over4).length} ${cardOf(over4).review_count}`);

    // Which side of the start a review was given on, when the clock that dated it says the other.
    const sideA = card(grown);
    await rateLate(sideA, GOOD, now - 20 * MIN, 'side-1');
    await rateLate(sideA, GOOD, now - 10 * MIN, 'side-2');
    await put(sideA, startOver);
    await rateLive(sideA, GOOD, now - 40 * MIN);
    const tallies = [];
    for (const name of ['side-2', 'side-1']) {
        await takeBack(sideA, name);
        tallies.push(`${logOf(sideA).length}/${cardOf(sideA).review_count}`);
    }
    check('a review from before a card was started over leaves without counting, though the one since is dated earlier', tallies.join(' ') === '2/1 1/1', tallies.join(' '));
    const sideB = card(grown);
    await put(sideB, startOver);
    await rateLate(sideB, HARD, now - 30 * MIN);
    const uncounted = cardOf(sideB).review_count;
    const since = await rateLive(sideB, EASY, now - 35 * MIN);
    const sideBack = await put(sideB, { undo_review: true, undo_of: since.body?.last_reviewed });
    check('…and one from after it leaves with its count, though the older one is dated later', uncounted === 0 && sideBack.status === 200 && logOf(sideB).length === 1 && cardOf(sideB).review_count === 0, `${uncounted} ${sideBack.status} ${logOf(sideB).length} ${cardOf(sideB).review_count}`);

    // The first send was lost, and it went again under a name, dated by the server. The page knows its own stamp only.
    for (const [clock, skew] of [['ahead', 5000], ['behind', -5000]]) {
        const id = card(grown);
        const copy = cardOf(id);
        const given = now - MIN + skew;
        const kept = computeSrsUpdate(copy, 'good', new Date(given));
        const name = `stamp-${clock}`;
        await put(id, kept, late(given, name, { sent: Date.now() + skew }));
        check(`(it is dated by the server, not by the clock that is ${clock})`, logOf(id).length === 1 && logOf(id)[0].reviewed_at !== kept.last_reviewed, logOf(id)[0]?.reviewed_at);
        const back = await put(id, srsSnapshot(copy, kept.last_reviewed));
        const backOff = offFrom(id, expected(copy, []));
        check(`…and taken back by the page's own stamp, clock ${clock}`, back.status === 200 && backOff === null, `${back.status} ${backOff}`);
        await put(id, kept, late(given, name, { sent: Date.now() + skew }));
        check('…for good: sent once more, it stays taken back', logOf(id).length === 0, String(logOf(id).length));
    }

    // The rating itself never arrived; one of another card did, given at the same moment.
    const [unsent, sent] = [card(grown), card(grown)];
    await put(sent, computeSrsUpdate(cardOf(sent), 'good', new Date(now)), late(now - 5000, 'stamp-other'));
    const asWas = JSON.stringify(cardOf(unsent));
    const nothing = await put(unsent, srsSnapshot(cardOf(unsent), iso(now)));
    check('an undo of a rating that never arrived finds the card as it should be', nothing.status === 200 && JSON.stringify(cardOf(unsent)) === asWas && eventsOf(unsent, 'undo').length === 0 && logOf(sent).length === 1, `${nothing.status} ${nothing.text.slice(0, 120)}`);

    // The card was put back to an older schedule, and the rating is still in the log.
    const older = card(grown);
    const olderCopy = cardOf(older);
    const kept = await rateLive(older, GOOD);
    db.prepare('UPDATE flashcards SET last_reviewed = ? WHERE id = ?').run(olderCopy.last_reviewed, older);
    const stands = await put(older, srsSnapshot(olderCopy, kept.body?.last_reviewed));
    check('an undo that finds its rating in the log and the card elsewhere is not said to be done', stands.status === 409 && logOf(older).length === 1, `${stands.status} ${logOf(older).length}`);
    await rateLive(unsent, GOOD);
    const rated = JSON.stringify([cardOf(unsent), logOf(unsent)]);
    for (const undo_of of ['garbage', '']) {
        const vague = await put(unsent, { ...srsSnapshot(JSON.parse(asWas)), undo_of });
        check(`an undo of ${undo_of ? 'an unreadable time' : 'no time at all'} is refused, not said to be done`, vague.status === 409 && JSON.stringify([cardOf(unsent), logOf(unsent)]) === rated, `${vague.status}`);
    }

    const course = project('Reviewed by an agent');
    const c = card(grown, topic('Words', course));
    const was = cardOf(c);
    await rateLive(c, GOOD, now - 2 * DAY);
    db.prepare('UPDATE flashcards SET next_review = ? WHERE id = ?').run(iso(now - HOUR), c);
    const { token } = startReview({ project: 'Reviewed by an agent' });
    const shown = reviewNext(token).card?.presentationId;
    reviewReveal(token, shown);
    reviewRate(token, shown, 'good');
    check('(an agent rated it)', logOf(c).length === 2);
    await rateLate(c, AGAIN, now - 3 * DAY, 'agent-1');
    let refused = null;
    try { reviewUndo(token, shown); } catch (err) { refused = err.message; }
    const agentOff = offFrom(c, expected(was, [{ t: timeOf('agent-1'), rating: AGAIN }, { t: now - 2 * DAY, rating: GOOD }]));
    check('an agent\'s review: the same', refused === null && agentOff === null, `${refused} ${agentOff}`);
}

// ============================================================================
section('12. requests that are not late ratings');
{
    const id = card();
    const edit = await call('PUT', `/api/ai/flashcards/${id}`, { front: 'Changed' }, late(Date.now() - DAY));
    check('a change to the text is no answer: refused, nothing written', edit.status === 400 && edit.outcome === 'refused' && cardOf(id).front !== 'Changed', `${edit.status} ${edit.outcome}`);
    const plain = await call('PUT', `/api/ai/flashcards/${id}`, { front: 'Changed' });
    check('…without the header it is what it always was', plain.status === 200 && plain.outcome === null && cardOf(id).front === 'Changed');
    const live = await rateLive(id, GOOD);
    check('a rating without the header says nothing of lateness and keeps the page\'s schedule', live.status === 200 && live.outcome === null && logOf(id).length === 1 && count('answer_attempts', "surface = 'card_rating' AND subject = ?", `card|${cardOf(id).uuid}|`) === 0, `${live.status} ${live.outcome}`);
    const strange = await rateLate(id, GOOD, Date.now(), 'strange-1', {});
    check('(its next one, late)', strange.outcome === 'recorded');
    const none = await call('PUT', `/api/ai/flashcards/${id}`, { rating: 9 }, late(Date.now()));
    check('a rating that is none is refused', none.status === 400 && none.outcome === 'refused', `${none.status} ${none.outcome}`);
    const elsewhere = await call('PUT', `/api/ai/flashcards/${id}`, { rating: GOOD }, late(Date.now(), randomUUID(), { card: [id, randomUUID()] }));
    check('a rating of a card whose number is another\'s now is refused', elsewhere.status === 409 && elsewhere.outcome === 'refused' && logOf(id).length === 2, `${elsewhere.status} ${elsewhere.outcome}`);
    const build = await call('GET', '/api/build');
    check('a page can tell that ratings may be late', build.body?.answerTimes === 2, build.text.slice(0, 120));

    // Nothing half done: the log cannot be written, so the card is not moved either, and the page keeps the rating.
    const torn = card();
    await rateLive(torn, GOOD);
    const was = JSON.stringify([cardOf(torn), logOf(torn)]);
    db.exec("CREATE TEMP TRIGGER no_card BEFORE UPDATE ON main.flashcards BEGIN SELECT RAISE(ABORT, 'injected'); END");
    const cut = await rateLate(torn, GOOD, Date.now() - DAY, 'torn-1');
    db.exec('DROP TRIGGER no_card');
    check('a write that fails half way leaves nothing, and is to be sent again', cut.status === 500 && cut.outcome === 'open' && JSON.stringify([cardOf(torn), logOf(torn)]) === was, `${cut.status} ${cut.outcome}`);
    const retry = await rateLate(torn, GOOD, Date.now() - DAY, 'torn-1');
    check('…then it is recorded', retry.outcome === 'recorded' && logOf(torn).length === 2, `${retry.outcome}`);
}

// ============================================================================
// Last: sync stays on for the library once it is.
section('7. the changed log travels to the other computers');
{
    const now = Date.now();
    const id = card({ stability: 30, stability_fast: 20, fsrs_difficulty: 6, state: 2, last_interval: 30, review_count: 5, last_reviewed: iso(now - 40 * DAY), next_review: iso(now - 10 * DAY) });
    await rateLive(id, GOOD, now - 2 * DAY);
    // A copy opened from memory has no write-ahead log to read.
    db.pragma('journal_mode = DELETE');
    const file = db.serialize();
    const [master, other] = [new Database(file), new Database(file)];
    for (const copy of [master, other]) copy.pragma('foreign_keys = ON');
    enableMaster(master);
    enableSync(other);
    enableSync(db);
    const net = { hello: (r) => masterHello(master, r), push: (r) => masterPush(master, r), pull: (r) => masterPull(master, r) };
    const settle = async () => { for (let i = 0; i < 4; i++) for (const c of [db, other]) await syncRound(c, net); };
    await settle();
    const uuid = cardOf(id).uuid;
    const COLUMNS = 'r.uuid, r.reviewed_at, r.rating, r.state_before, r.elapsed_days, r.scheduled_days, r.stability_before, r.stability_after, r.stability_fast_before, r.stability_fast_after, r.difficulty_before, r.difficulty_after';
    const held = (c) => JSON.stringify([
        c.prepare(`SELECT ${COLUMNS} FROM review_log r JOIN flashcards f ON f.id = r.card_id WHERE f.uuid = ? ORDER BY r.reviewed_at`).all(uuid),
        c.prepare(`SELECT ${FIELDS.join(', ')} FROM flashcards WHERE uuid = ?`).get(uuid),
    ]);
    check('(all three copies hold the same card)', held(db) === held(master) && held(db) === held(other), `${held(db)} / ${held(master)}`);
    const was = held(db);
    await rateLate(id, AGAIN, Date.now() - 4 * DAY, 'sync-1');
    check('(the late rating changed the later review\'s row)', held(db) !== was && logOf(id)[1].state_before === 3, held(db).slice(0, 200));
    await settle();
    check('a review worked out again is worked out on every copy', held(master) === held(db) && held(other) === held(db), `\n ${held(db)}\n ${held(master)}\n ${held(other)}`);
    await takeBack(id, 'sync-1');
    await settle();
    check('…and so is its undo', held(db) === was && held(master) === was && held(other) === was, `\n ${was}\n ${held(db)}\n ${held(master)}\n ${held(other)}`);

    // Another computer takes an earlier rating back, while a page here has rated the card from a copy with that one in it.
    // Only the counters come right: the page's copy is the last trace of what the card was, and the earlier rating is in it.
    const shared = card({ stability: 30, stability_fast: 20, fsrs_difficulty: 6, state: 2, last_interval: 30, review_count: 5, last_reviewed: iso(now - 40 * DAY), next_review: iso(now - 10 * DAY) });
    const without = cardOf(shared);
    await rateLate(shared, GOOD, now - 2 * DAY, 'sync-2');
    await settle();
    const withIt = cardOf(shared);
    const here = await rateLive(shared, GOOD);
    const there = other.prepare('SELECT id FROM flashcards WHERE uuid = ?').get(withIt.uuid).id;
    other.transaction(() => {
        const [gone] = other.prepare('DELETE FROM review_log WHERE card_id = ? RETURNING uuid').all(there);
        other.prepare(`UPDATE flashcards SET ${FIELDS.map(f => `${f} = @${f}`).join(', ')} WHERE id = @id`).run({ ...Object.fromEntries(FIELDS.map(f => [f, without[f]])), id: there });
        other.prepare("INSERT INTO schedule_events (card_id, kind, schedule, review_uuid, created_at) VALUES (?, 'undo', ?, ?, ?)")
            .run(there, JSON.stringify(Object.fromEntries(FIELDS.map(f => [f, without[f]]))), gone.uuid, iso(Date.now()));
    })();
    await settle();
    check('(the undo made there has arrived here, under the rating made here)', logOf(shared).length === 1 && cardOf(shared).last_reviewed === here.body?.last_reviewed && cardOf(shared).review_count === without.review_count + 1, `${logOf(shared).length} ${cardOf(shared).review_count}`);
    const undoHere = await call('PUT', `/api/ai/flashcards/${shared}`, srsSnapshot(withIt, here.body?.last_reviewed));
    check('the reviews and the log are right after an undo on another computer and one here', undoHere.status === 200 && logOf(shared).length === 0 && cardOf(shared).review_count === without.review_count, `${undoHere.status} ${logOf(shared).length} ${cardOf(shared).review_count}`);
    master.close(); other.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
server.closeAllConnections();
await new Promise(r => server.close(r));
try { db.close(); rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the db */ }
process.exitCode = fail ? 1 : 0;
// Timers of the app's own may still be waiting; nothing is left to wait for.
setTimeout(() => process.exit(), 500).unref();
