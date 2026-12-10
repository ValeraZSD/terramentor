#!/usr/bin/env node
// tools/onboarding-gates.mjs — "Read a lesson" stays ticked once a lesson was read,
// and "Complete a topic" ticks only for a topic completed.
//
// Run:  node tools/onboarding-gates.mjs
//       node tools/onboarding-gates.mjs --server <dir>   (another copy of server/,
//                                                       e.g. HEAD's, to watch it fail)
//
// WHY. The first-run checklist on the home feed decided "Read a lesson" from
// `feed_items`, and that table is a CACHE: startup deletes every row of a
// finished topic, and a topic's own Overview served as a reading card (no AI,
// or nothing generated yet) never had a row. So a learner who read lessons on a
// course's Study page and then finished the topic opened the home feed to
// "Read a lesson here" unticked, with "Answer a question" and "Complete a
// topic" ticked under it (reported 21 Oct 2026, a Frisian course in Russian).
// The fact is now kept apart from the cache (`first_lesson_read_at`). The
// study clock's reading time is NOT used: an idle tab with a lesson on screen
// logs it, and the checklist must not credit what was not done.
//
// Held here, on a scratch library through the REAL /api/onboarding:
//   - nothing read → unticked; a written but unread lesson → still unticked;
//   - Continue on a lesson (any scope: the stream is one) → ticked;
//   - Continue on an Overview reading card, which has no row → ticked;
//   - a library read BEFORE this fix, whose topic was then finished: a SECOND
//     BOOT sweeps the topic's rows and the step stays ticked;
//   - reading time on the study clock alone (a lesson left on screen) → not;
//   - "lesson" claimed for a question row, or for no real topic → no stamp,
//     and a replayed attempt writes none;
//   - "Complete a topic": a check taken and FAILED, or a topic skipped, does
//     not tick it (the card's help says "pass it and the topic is complete",
//     and it ticked on any check taken); a topic completed does.
// The "unticked" cases pass on the pre-fix code too: they are the controls that
// keep the fix from passing by ticking everything.
// No model, no network beyond loopback.
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const at = argv.indexOf('--server');
const serverDir = at >= 0 ? resolve(argv[at + 1]) : fileURLToPath(new URL('../server/', import.meta.url));
const B = pathToFileURL(serverDir + '/').href;

// A second boot is this file again, told only which library to open: the env
// is set in-process, never as a shell prefix.
// Only the scratch library: nothing inherited from the caller's shell may point
// a copy of server/ elsewhere, and the file actually OPENED is what is checked.
const useScratch = (dir) => {
    delete process.env.DATA_DIR;
    delete process.env.SECRETS_PATH;
    process.env.DB_PATH = join(dir, 'test.db');
    process.env.VAULT_ROOT = join(dir, 'vault');
};
const opened = (db, dir) => {
    const norm = (p) => resolve(p).replace(/\\/g, '/').toLowerCase();
    if (!norm(db.name).startsWith(norm(dir) + '/')) {
        console.error(`refusing: ${db.name} is not the scratch library`);
        process.exit(2);
    }
};
const boot = argv.indexOf('--boot');
if (boot >= 0) {
    const dir = argv[boot + 1];
    useScratch(dir);
    const { default: bootDb } = await import(B + 'database.js');
    opened(bootDb, dir);
    process.exit(0);
}

const scratch = mkdtempSync(join(tmpdir(), 'onboarding-gates-'));
useScratch(scratch);

const { default: db } = await import(B + 'database.js');
opened(db, scratch);
const { consumeFeedItem } = await import(B + 'feed.js');
const { createApp } = await import(B + 'app.js');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

const appServer = createServer(createApp());
const port = await new Promise(ok => appServer.listen(0, '127.0.0.1', () => ok(appServer.address().port)));
const steps = async () => (await (await fetch(`http://127.0.0.1:${port}/api/onboarding`)).json()).steps ?? {};
const lessonStep = async () => (await steps()).lesson === true;
const reset = () => {
    db.prepare(`DELETE FROM settings WHERE key = 'first_lesson_read_at'`).run();
    db.prepare(`DELETE FROM feed_items`).run();
    db.prepare(`DELETE FROM study_time`).run();
};
const secondBoot = () => execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--server', serverDir, '--boot', scratch], { stdio: 'pipe' });

const pid = Number(db.prepare(`INSERT INTO projects (name) VALUES ('Fixture: Frisian')`).run().lastInsertRowid);
const topic = (title) => Number(db.prepare(`INSERT INTO nodes (project_id, title, description) VALUES (?, ?, 'The alphabet has 26 letters.')`).run(pid, title).lastInsertRowid);
const lesson = (nodeId, seq = 1, status = 'ready', consumedAt = null) => Number(db.prepare(
    `INSERT INTO feed_items (node_id, kind, seq, content, status, consumed_at) VALUES (?, 'lesson', ?, '{"markdown":"# Part"}', ?, ?)`,
).run(nodeId, seq, status, consumedAt).lastInsertRowid);
const stamp = () => db.prepare(`SELECT value FROM settings WHERE key = 'first_lesson_read_at'`).get()?.value ?? null;
let attempt = 0;
const nextAttempt = () => `onboarding-gate-${++attempt}`;

try {
    section('nothing read yet');
    {
        reset();
        check('an empty library: unticked', !(await lessonStep()));
        lesson(topic('Alphabet'));
        check('a lesson written but not read: unticked', !(await lessonStep()));
    }

    section('"Complete a topic" ticks for a topic completed, never for a check failed');
    {
        const n = topic('Grammar');
        check('nothing done: unticked', (await steps()).prove === false);
        db.prepare(`INSERT INTO mastery_evidence (node_id, evidence_type, score, total) VALUES (?, 'mastery_check', 2, 10)`).run(n);
        check('a check taken and failed: still unticked', (await steps()).prove === false);
        check('…while the answers in it count as answered', (await steps()).answer === true);
        db.prepare(`UPDATE nodes SET status = 'skipped' WHERE id = ?`).run(n);
        check('a topic skipped: unticked', (await steps()).prove === false);
        db.prepare(`UPDATE nodes SET status = 'completed' WHERE id = ?`).run(n);
        check('the topic completed: ticked', (await steps()).prove === true);
        db.prepare(`UPDATE nodes SET deleted_at = '2026-12-10T12:00:00.000Z' WHERE id = ?`).run(n);
        check('…and that topic deleted (in the bin): unticked', (await steps()).prove === false);
        db.prepare(`DELETE FROM nodes WHERE id = ?`).run(n);
        // A section and a note are not topics: one marked completed (by an
        // imported course file, say) is not a topic the learner completed.
        const s = topic('Grammar section');
        const child = Number(db.prepare(`INSERT INTO nodes (project_id, parent_id, title) VALUES (?, ?, 'Verbs')`).run(pid, s).lastInsertRowid);
        db.prepare(`UPDATE nodes SET status = 'completed' WHERE id = ?`).run(s);
        check('a section marked completed, its topic still open: unticked', (await steps()).prove === false);
        const note = Number(db.prepare(`INSERT INTO nodes (project_id, title, is_note, status) VALUES (?, 'My note', 1, 'completed')`).run(pid).lastInsertRowid);
        check('a note marked completed: unticked', (await steps()).prove === false);
        db.prepare(`DELETE FROM nodes WHERE id IN (?, ?, ?)`).run(child, note, s);
    }

    section('Continue on a lesson ticks it, from any scope');
    {
        reset();
        const n = topic('Vowels');
        const id = lesson(n);
        const once = nextAttempt();
        consumeFeedItem({ key: `lesson-${id}`, kind: 'lesson', feedItemId: id, nodeId: n, result: { read: true }, attemptId: once });
        check('the read lesson ticks the step', await lessonStep());
        check('the fact is kept apart from the cache row', stamp() !== null);
        db.prepare(`DELETE FROM settings WHERE key = 'first_lesson_read_at'`).run();
        const replay = consumeFeedItem({ key: `lesson-${id}`, kind: 'lesson', feedItemId: id, nodeId: n, result: { read: true }, attemptId: once });
        check('a replayed attempt writes nothing, the stamp included', replay?.duplicate === true && stamp() === null);
    }

    section('only a lesson, or a real topic\'s reading card, is a lesson read');
    {
        reset();
        const n = topic('Numbers');
        const q = Number(db.prepare(`INSERT INTO feed_items (node_id, kind, seq, content, status) VALUES (?, 'question', 1, '{}', 'ready')`).run(n).lastInsertRowid);
        consumeFeedItem({ key: `lesson-${q}`, kind: 'lesson', feedItemId: q, nodeId: n, result: { read: true }, attemptId: nextAttempt() });
        check('"lesson" sent for a QUESTION row: no stamp', stamp() === null);
        consumeFeedItem({ key: 'read-x', kind: 'lesson', feedItemId: null, nodeId: null, result: { read: true }, attemptId: nextAttempt() });
        check('a reading card with no topic: no stamp', stamp() === null);
        consumeFeedItem({ key: 'read-999999', kind: 'lesson', feedItemId: null, nodeId: 999999, result: { read: true }, attemptId: nextAttempt() });
        check('a reading card for a topic that does not exist: no stamp', stamp() === null);
    }

    section("a topic's Overview read as a card has no row, and still counts");
    {
        reset();
        const n = topic('Consonants');
        consumeFeedItem({ key: `read-${n}`, kind: 'lesson', feedItemId: null, nodeId: n, result: { read: true }, attemptId: nextAttempt() });
        check('Continue on the reading card ticks the step', await lessonStep());
    }

    section('read before this build, then the topic was finished: the sweep must not untick it');
    {
        reset();
        const n = topic('Diphthongs');
        // The later read is inserted first, so "the earliest" is not "the first row".
        lesson(n, 2, 'consumed', '2026-10-12T18:30:00.000Z');
        lesson(n, 1, 'consumed', '2026-10-10T09:00:00.000Z');
        lesson(n, 3, 'ready');
        db.prepare(`UPDATE nodes SET status = 'completed' WHERE id = ?`).run(n);
        check('before the restart (the row is still there): ticked', await lessonStep());
        secondBoot();
        check("the restart ran the closed-topic sweep, which keeps a finished topic's lesson parts",
            db.prepare(`SELECT COUNT(*) c FROM feed_items WHERE node_id = ? AND kind = 'lesson'`).get(n).c === 3);
        check('after the restart: still ticked', await lessonStep());
        check('the kept date is the FIRST read', stamp() === '2026-10-10T09:00:00.000Z', stamp());
    }

    section('a finished topic with only UNREAD lessons gives no tick on restart');
    {
        reset();
        const n = topic('Stress');
        lesson(n, 1, 'ready');
        db.prepare(`UPDATE nodes SET status = 'completed' WHERE id = ?`).run(n);
        secondBoot();
        check('still unticked', !(await lessonStep()));
    }

    section('a lesson left on screen is not a lesson read');
    {
        // Measured 21 Oct 2026: a home feed open in an idle tab logged 22 s of
        // `reading` with no press at all. Only Continue says it was read.
        reset();
        const n = topic('Spelling');
        lesson(n);
        db.prepare(`INSERT INTO study_time (node_id, hour, activity, active_ms) VALUES (?, '2026-10-21T08', 'reading', 22209)`).run(n);
        check('reading time with no Continue: unticked', !(await lessonStep()));
    }

    section('a dismissal can be taken back');
    {
        // The card's Undo sends `dismissed: false`; an older caller sends no flag.
        const dismiss = (body) => fetch(`http://127.0.0.1:${port}/api/onboarding/dismiss`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const dismissed = async () => (await (await fetch(`http://127.0.0.1:${port}/api/onboarding`)).json()).dismissed;
        check('not dismissed to begin with', (await dismissed()) === false);
        await dismiss({ dismissed: true });
        check('dismissed', (await dismissed()) === true);
        await dismiss({ dismissed: false });
        check('dismissed: false brings it back (Undo)', (await dismissed()) === false);
        await dismiss({});
        check('no flag dismisses', (await dismissed()) === true);
    }

    section('a status it cannot read is an error, never "dismissed"');
    {
        // Asked again after every saved answer while the checklist shows: an
        // answer of "dismissed" on a failed read would hide it for the visit.
        db.exec('ALTER TABLE mastery_evidence RENAME TO mastery_evidence_away');
        try {
            const res = await fetch(`http://127.0.0.1:${port}/api/onboarding`);
            const body = await res.json().catch(() => null);
            check('the read failing answers 500, with no "dismissed" in it', res.status === 500 && body?.dismissed === undefined, `${res.status} ${JSON.stringify(body)}`);
        } finally {
            db.exec('ALTER TABLE mastery_evidence_away RENAME TO mastery_evidence');
        }
        check('…and answers again once the table is back', (await steps()).answer !== undefined);
    }
} finally {
    await new Promise(ok => appServer.close(ok));
    db.close();
    // Retries: on Windows a scanner can hold the just-closed database for a
    // moment, and an EBUSY here would fail a run whose every check passed.
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
