#!/usr/bin/env node
/**
 * The "~x left" of an AI project creation, and the line runs wait in.
 *
 * `server/timeLeft.js`: the number a person sees never rises in silence. Whole
 * made-up creations go through the tracker and are read once a second, as the
 * screen reads them. Time spent waiting in line is not time spent working.
 *
 * And `server/creationSlots.js`: one slot means the second run waits at #1,
 * the third at #2, a release moves both up, a cancelled waiter leaves the line.
 *
 *   node tools/generation-eta-gates.mjs
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const B = pathToFileURL(resolve(ROOT, 'server')).href + '/';
const { createCreationTracker } = await import(B + 'creationEta.js');
const { aboutTopics, follow, lateAt, leftAt, noteAt } = await import(B + 'timeLeft.js');
const { createSlotGate } = await import(B + 'creationSlots.js');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    if (ok) { pass++; console.log(`  ok   ${name}`); }
    else { fail++; console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
};

// ---- the number on the screen ------------------------------------------------
console.log('\n--- the time left a person sees ---');
/**
 * A creation of 4 phases of 3 sections, `perSection(phase)` topics each, its link
 * hunts taking `seconds(n)`. Read once a second: what is shown, and the truth.
 */
function watch({ seconds, perSection = () => 5, seeds = {}, pollEvery = 0, others = 0 }) {
    const run = createCreationTracker({ seeds, curate: true });
    const seen = [];
    let at = 1_000_000, track = null, n = 0;
    const look = (asked) => { track = run.snapshot(at, asked); };
    const call = (kind, sec, after) => {
        run.begin(kind, at);
        look();
        for (let i = 1; i <= sec; i++) {
            at += 1000;
            if (i === sec) { run.end(kind, at); after?.(); look(); }
            else if (others && i % others === 0) run.snapshot(at, { commit: false });
            else if (pollEvery && i % pollEvery === 0) look({ commit: false });
            seen.push({ at, left: leftAt(track.left, at), note: noteAt(track.left, at), late: lateAt(track.left, at), about: track.topicsAbout, share: track.share ?? 0, done: track.topicsDone, total: track.topicsTotal });
        }
    };
    run.phase('generating_categories', at);
    call('phases', 20, () => run.phasesPlanned(4));
    run.phase('generating_elements', at);
    for (let p = 0; p < 4; p++) {
        run.phaseStarted(p);
        call('sections', 14, () => run.sectionsPlanned(p, 3));
        call('topics_batch', 34, () => { run.batchTried(p); for (let j = 0; j < 3; j++) run.topicsPlanned(p, j, perSection(p)); });
        for (let j = 0; j < 3; j++) for (let k = 0; k < perSection(p); k++) call('links', seconds(n++), () => run.topicDone(p, j));
    }
    return seen.map(r => ({ ...r, truth: at - r.at })).filter(r => r.left != null);
}
const minutes = ms => (ms >= 90_000 ? Math.round(ms / 60_000) : ms > 50_000 ? 1 : 0);
const rises = seen => seen.filter((r, i) => i && minutes(r.left) > minutes(seen[i - 1].left));
const notes = seen => seen.filter((r, i) => r.note && !seen[i - 1]?.note).map(r => r.note);
const farOff = seen => Math.max(...seen.map(r => r.left / Math.max(60_000, r.truth)));
const uneven = n => [9, 16, 12, 21, 8, 15, 30, 11][n % 8];
{
    const seen = watch({ seconds: uneven });
    check('uneven topics: the number only goes down, and explains nothing', rises(seen).length === 0 && notes(seen).length === 0, JSON.stringify(notes(seen)));
    check(`...and it waits for three timed topics rather than say 11 minutes of 17 (first: ${minutes(seen[0].left)} of ${minutes(seen[0].truth)})`, seen[0].done >= 3 && seen[0].left > seen[0].truth * 0.7);
    check(`...it is near nothing at the end (${Math.round(seen.at(-1).left / 1000)} s)`, seen.at(-1).left < 50_000);
    const polled = watch({ seconds: uneven, pollEvery: 2 });
    check('...the same when a reattached page asks every two seconds', rises(polled).length === 0 && notes(polled).length === 0);
}
{
    const seen = watch({ seconds: n => (n === 20 ? 300 : uneven(n)) });
    check('one topic that hangs for five minutes does not multiply the rest', rises(seen).every(r => r.note) && farOff(seen) < 2, farOff(seen).toFixed(1));
}
{
    const seen = watch({ seconds: n => (n < 20 ? 14 : 42) });
    const beside = watch({ seconds: n => (n < 20 ? 14 : 42), others: 2 });
    check('a second page that asks how the run is changes nothing on the first', JSON.stringify(beside) === JSON.stringify(seen));
    check('the model becomes much slower: the number rises once or twice, with the reason', rises(seen).length > 0 && rises(seen).every(r => r.note === 'slower') && notes(seen).length <= 2, JSON.stringify(notes(seen)));
}
{
    const seen = watch({ seconds: () => 14, perSection: p => (p < 1 ? 3 : 9) });
    check('the course turns out longer: the reason is the topics', notes(seen)[0] === 'longer' && rises(seen).every(r => r.note), JSON.stringify(notes(seen)));
}
{
    const seeds = { sections: 60_000, topics_batch: 140_000, links: 60_000 };
    const seen = watch({ seconds: uneven, seeds });
    const settled = seen.filter(r => r.done >= 4);
    check('times remembered from a model four times slower are let go within four topics', farOff(settled) < 1.8 && notes(seen).length === 0, farOff(settled).toFixed(1));
}
{
    const seen = watch({ seconds: n => (n < 57 ? 10 : 120) });
    const lie = seen.filter(r => r.left <= 50_000 && !r.late && r.truth > 150_000).length;
    check(`"under a minute" gives way when it stops being true (${lie} s of it)`, lie <= 80 && seen.some(r => r.late));
}
{
    const seen = watch({ seconds: uneven, perSection: p => [4, 6, 5, 7][p] });
    const said = seen.map(r => `${r.about.exact ? '' : '~'}${r.about.n}`).filter((w, i, a) => w !== a[i - 1]);
    check(`the number of topics is rounded and calm, then exact (${said.join(' ')})`, said.length <= 4 && said.at(-1) === '66' && seen.every(r => r.about.n >= r.done && (r.about.exact || r.about.n > r.done)));
    check('...and the bar never goes back while that number grows', seen.every((r, i) => !i || r.share >= seen[i - 1].share) && seen.at(-1).share > 0.95);
    check('...a tiny course is never said to have fewer topics than are written', aboutTopics({ n: 5, exact: false }, { total: 6, exact: false, done: 5 }).n === 10);
}
{
    let left = follow(null, { at: 0, etaMs: null });
    check('no estimate, no number', left === null && leftAt(left, 5000) === null);
    left = follow(left, { at: 1000, etaMs: 600_000, floorMs: 590_000 });
    check('an overrunning call holds the number', leftAt(left, 300_000) === leftAt(left, 900_000) && leftAt(left, 300_000) === 590_000);
    left = follow(left, { at: 20_000, etaMs: null });
    check('...and so does an estimate that goes missing', leftAt(left, 500_000) === 590_000);
}

// ---- the line ----------------------------------------------------------------
console.log('\n--- waiting in line is not working ---');
let q = 5_000_000;
check('a run that carries on a stopped one says so, for its time is not the course\'s', createCreationTracker({ carriedOn: true }).snapshot(0).carriedOn === true && createCreationTracker({}).snapshot(0).carriedOn === false);
const tq = createCreationTracker({ curate: false });
tq.phase('queued', q);
q += 60_000;
tq.phase('thinking', q);
q += 5000;
check(`a minute in line is not a minute of work (${tq.snapshot(q).activeMs} ms active)`, tq.snapshot(q).activeMs === 5000);
tq.pause(q);
tq.phase('queued', q);
q += 60_000;
const waited = tq.snapshot(q);
tq.resume(q);
q += 1000;
const after = tq.snapshot(q);
check('nor is a minute the run waits for an answer, in its time or its stage', waited.paused && waited.activeMs === 5000 && !after.paused && after.activeMs === 6000
    && after.stage === 'think' && q - after.stageTimes.think.start === 6000 && after.stageTimes.think.end === null, JSON.stringify([waited, after]));

console.log('\n--- the slot gate ---');
let limit = 1;
const gate = createSlotGate(() => limit);
const positions = { b: [], c: [] };
const a = await gate.acquire(null);
check('a free slot is granted at once', typeof a === 'function' && gate.running() === 1);
const bP = gate.acquire(null, p => positions.b.push(p));
const cAbort = new AbortController();
const cP = gate.acquire(cAbort.signal, p => positions.c.push(p));
check('the second waits at #1, the third at #2', positions.b.at(-1) === 1 && positions.c.at(-1) === 2, JSON.stringify(positions));
a();
const b = await bP;
check('a release lets the next one in', typeof b === 'function' && gate.running() === 1);
check('...and moves the rest up the line', positions.c.at(-1) === 1, JSON.stringify(positions.c));
cAbort.abort();
let rejected = null;
try { await cP; } catch (e) { rejected = e; }
check('a cancelled waiter leaves the line with an AbortError', rejected?.name === 'AbortError' && gate.waiting() === 0);
a();
check('a second release of the same slot does nothing', gate.running() === 1);
b();
limit = 3;
const r1 = await gate.acquire(null), r2 = await gate.acquire(null), r3 = await gate.acquire(null);
check('three slots on a hosted provider: three at once', gate.running() === 3 && gate.waiting() === 0);
r1(); r2(); r3();

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
