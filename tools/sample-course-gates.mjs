#!/usr/bin/env node
// tools/sample-course-gates.mjs — the sample course studies with no model.
//
// Run:  node tools/sample-course-gates.mjs
//
// Sections 1-5 hold the course FILE against the real server (the server is
// unchanged by it); section 6 holds the client's offer rule. On a tree
// without either, the run fails: no file is a FAIL, not a crash.
//
// WHY. A first run with no model connected reached a home page whose one
// action was a form that cannot work without one. The Start here card now
// offers a small bundled course (`src/samples/how-memory-works.json`) when a
// course cannot be written, and that course must study from the first lesson
// to a passed check without a model: authored lesson text, questions the app
// grades itself, and cards.
//
// Held here, on a scratch library through the REAL routes with no model
// connected (the library's own status says so, and nothing is set up that a
// model call could reach):
//   1. the file imports with no warning, as one course of four topics, each
//      with its reading, its cards and at least a full check of questions;
//   2. every question has a usable key and is graded by the app itself, never
//      by a model (the right answer marks right, another option marks wrong);
//   3. Today serves the course: a lesson with the topic's reading in it, its
//      questions from the file and its cards, and no notice about a model;
//   4. a lesson read, a question answered, a card rated and the topic's check
//      drawn and passed all go through with no model, and the topic is done;
//   5. the first-run checklist counts it as a course added (its first step
//      says "or import a course"), so the checklist folds to one line above
//      the lesson, and counts what was studied in it;
//   6. the client's rule offers the sample exactly when no course can be
//      written (no model connected, AI off, a model that does not answer, or
//      no model on the course job's list), and not before the status is known.
// Expected values are this file's literals and the sample file's own text,
// never read back through the code under test. No model, no network beyond
// loopback.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http, { createServer } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const B = pathToFileURL(join(repoRoot, 'server') + '/').href;

const SAMPLE_FILE = join(repoRoot, 'src/samples/how-memory-works.json');
let sample;
try { sample = JSON.parse(readFileSync(SAMPLE_FILE, 'utf8')); }
catch (err) {
    console.log(`  FAIL  the sample course file reads as JSON — ${err?.message || err}\n\n0 passed, 1 failed`);
    process.exit(1);
}
const TOPICS = ['The forgetting curve', 'Retrieval practice', 'Spacing your study', 'Mixing topics and sleeping on it'];

// Only the scratch library: nothing inherited from the caller's shell may point
// a copy of server/ elsewhere, and the file actually OPENED is what is checked.
const scratch = mkdtempSync(join(tmpdir(), 'sample-course-gates-'));
// Every AI setting goes too (provider, address, model, keys), so a shell that
// has one set cannot connect this library to a real model.
for (const k of Object.keys(process.env)) {
    if (k === 'DATA_DIR' || k === 'SECRETS_PATH' || /^(AI|OPENAI|OLLAMA|OPENROUTER|ANTHROPIC)_/i.test(k)) delete process.env[k];
}
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');

// Any connection that leaves loopback would be a failure. Counted at the
// socket, under every client (fetch, undici, http, https, tls), and installed
// before any server module loads, so a client a module captured at load is
// counted too. A control below proves the counter sees each kind of client.
// Counted, then refused: no socket is opened, the client gets an error (the
// gates run with no network, and the controls must not reach one either).
let outbound = 0;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
    let a = args[0];
    if (Array.isArray(a)) a = a[0];
    const host = typeof a === 'number' ? (typeof args[1] === 'string' ? args[1] : 'localhost')
        : a && typeof a === 'object' ? (a.path ? null : (a.host ?? 'localhost')) : null;
    if (host && !LOOPBACK.has(String(host).toLowerCase())) {
        outbound++;
        const refused = Object.assign(new Error(`connect ECONNREFUSED ${host} (the gate allows loopback only)`), { code: 'ECONNREFUSED' });
        process.nextTick(() => this.destroy(refused));
        return this;
    }
    return realConnect.apply(this, args);
};

// The clock is PINNED, never read: Today's choice of what to serve, card due
// dates and the study day all read it. Pinned to a Monday at noon UTC and
// then running, so code that times itself (timeouts, the study clock) still
// sees time pass. SQL's own clock is not pinned.
const PINNED_MS = Date.parse('2026-03-02T12:00:00Z');
const RealDate = globalThis.Date;
const startedAt = RealDate.now();
const pinnedNow = () => PINNED_MS + (RealDate.now() - startedAt);
globalThis.Date = class PinnedDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [pinnedNow()])); }
    static now() { return pinnedNow(); }
};

const { default: db } = await import(B + 'database.js');
const norm = (p) => resolve(p).replace(/\\/g, '/').toLowerCase();
if (!norm(db.name).startsWith(norm(scratch) + '/')) {
    console.error(`refusing: ${db.name} is not the scratch library`);
    rmSync(scratch, { recursive: true, force: true });
    process.exit(2);
}
const { createApp } = await import(B + 'app.js');
const { gradeLocally, hasUsableKey } = await import(B + 'answerFormats.js');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);


const appServer = createServer(createApp());
const port = await new Promise(ok => appServer.listen(0, '127.0.0.1', () => ok(appServer.address().port)));
const api = async (path, init = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}/api${path}`, {
        ...init, headers: { 'content-type': 'application/json', ...(init.headers || {}) },
    });
    let body = null;
    try { body = await r.json(); } catch { /* not JSON */ }
    return { status: r.status, body };
};
let attempt = 0;
const attemptId = () => `sample-gate-${++attempt}`;

try {
    section('0. the outbound counter sees every client');
    {
        // TEST-NET-1 (RFC 5737): reserved for documentation, never answers.
        const away = 'http://192.0.2.1/';
        const counted = async (label, go) => {
            const before = outbound;
            await go().catch(() => { });
            check(`${label} is counted`, outbound > before, String(outbound - before));
        };
        await counted('global fetch', () => fetch(away, { signal: AbortSignal.timeout(300) }));
        const undici = await import('undici');
        await counted('undici fetch', () => undici.fetch(away, { signal: AbortSignal.timeout(300) }));
        await counted('http.get', () => new Promise((ok, no) => {
            const r = http.get(away, ok);
            r.on('error', no);
            r.setTimeout(300, () => { r.destroy(new Error('timeout')); });
        }));
        outbound = 0;
    }

    section('the library has no model');
    {
        const s = (await api('/ai/status')).body;
        check('status: nothing connected', s?.connected === false, JSON.stringify(s));
        check('status: a course cannot be written', s?.coursesReady === false);
    }

    section('1. the file imports whole');
    let projectId = null;
    const topicIds = new Map();
    {
        const r = await api('/import', { method: 'POST', body: JSON.stringify(sample) });
        projectId = r.body?.id ?? null;
        check('imported', r.status === 200 && Number.isInteger(projectId), JSON.stringify(r.body).slice(0, 300));
        check('no warnings', Array.isArray(r.body?.warnings) && r.body.warnings.length === 0, JSON.stringify(r.body?.warnings));
        const nodes = db.prepare('SELECT id, title, parent_id, is_note FROM live_nodes nodes WHERE project_id = ?').all(projectId);
        const topics = nodes.filter(n => !n.is_note && n.parent_id == null);
        check('four topics, in order', JSON.stringify(topics.map(t => t.title)) === JSON.stringify(TOPICS), JSON.stringify(topics.map(t => t.title)));
        for (const t of topics) topicIds.set(t.title, t.id);
        for (const t of topics) {
            const notes = nodes.filter(n => n.is_note && n.parent_id === t.id).length;
            const cards = db.prepare('SELECT COUNT(*) c FROM live_flashcards flashcards WHERE node_id = ?').get(t.id)?.c ?? 0;
            check(`"${t.title}": a reading and cards`, notes >= 1 && cards >= 3, `notes ${notes}, cards ${cards}`);
        }
        const p = db.prepare('SELECT uuid, content_language FROM projects WHERE id = ?').get(projectId);
        check('the course is marked as English', p?.content_language === 'en');
        check('the file keeps its uuid', p?.uuid === sample.project.uuid);
    }

    section('2. every question is graded by the app');
    {
        // Each topic's questions as the check draws them, stored and served:
        // what a learner is graded on.
        const fileCount = sample.nodes.reduce((sum, node) => sum + node.questions.length, 0);
        let n = 0, keyed = 0, right = 0, wrong = 0;
        for (const title of TOPICS) {
            const drawn = (await api(`/nodes/${topicIds.get(title)}/mastery-check/draw`)).body?.questions ?? [];
            for (const q of drawn) {
                n++;
                if (hasUsableKey(q)) keyed++;
                // The right answer as a learner gives it: the option, the
                // word, or for an ordering the file's order of its items.
                const src = sample.nodes.find(x => x.title === title).questions.find(x => x.question === q.question);
                const answer = q.type === 'sequence' ? JSON.stringify(src.items) : q.correct_answer;
                if (gradeLocally(q, answer) === true) right++;
                const other = q.type === 'true_false' ? (/^true$/i.test(q.correct_answer) ? 'False' : 'True')
                    : q.type === 'sequence' ? JSON.stringify([...src.items].reverse())
                    : q.options.find(o => o !== q.correct_answer);
                if (gradeLocally(q, other) === false) wrong++;
            }
        }
        check('every question in the file reaches the check', n === fileCount && n >= 6 * TOPICS.length, `${n} drawn, ${fileCount} in the file`);
        check('every key is usable', keyed === n, `${keyed}/${n}`);
        check('the right answer is marked right, with no model', right === n, `${right}/${n}`);
        check('another answer is marked wrong, with no model', wrong === n, `${wrong}/${n}`);
    }

    section('3. Today serves it');
    let feed = [];
    {
        const r = await api('/feed?limit=30');
        feed = r.body?.items ?? [];
        const kinds = new Set(feed.map(i => i.kind));
        check('a lesson, questions and cards', kinds.has('lesson') && kinds.has('question') && kinds.has('flashcard'), [...kinds].join(','));
        check('no notice (nothing waits on a model)', !kinds.has('notice'), JSON.stringify(feed.filter(i => i.kind === 'notice')).slice(0, 300));
        const lesson = feed.find(i => i.kind === 'lesson' && i.nodeId === topicIds.get(TOPICS[0]));
        check('the first lesson carries the topic\'s reading', !!lesson && /Hermann Ebbinghaus/.test(lesson.markdown || ''), (lesson?.markdown || '').slice(0, 120));
        const fileStems = new Set(sample.nodes.flatMap(n => n.questions.map(q => q.question)));
        const qs = feed.filter(i => i.kind === 'question');
        check('its questions are the file\'s own', qs.length > 0 && qs.every(i => fileStems.has(i.question?.question)), qs.map(i => i.question?.question).join(' | ').slice(0, 300));
    }

    section('4. studied to a passed check, with no model');
    {
        const first = topicIds.get(TOPICS[0]);
        const lesson = feed.find(i => i.kind === 'lesson' && i.nodeId === first);
        const read = await api('/feed/consume', { method: 'POST', body: JSON.stringify({ key: lesson.key, kind: 'lesson', feedItemId: lesson.feedItemId, nodeId: first, result: { read: true }, attemptId: attemptId() }) });
        check('a lesson read', read.status === 200, JSON.stringify(read.body).slice(0, 200));
        const q = feed.find(i => i.kind === 'question' && i.nodeId === first);
        const answered = await api('/feed/consume', { method: 'POST', body: JSON.stringify({ key: q.key, kind: 'question', feedItemId: q.feedItemId, nodeId: first, result: { correct: true, answer: q.question.correct_answer }, attemptId: attemptId() }) });
        check('a question answered', answered.status === 200, JSON.stringify(answered.body).slice(0, 200));
        const card = feed.find(i => i.kind === 'flashcard');
        const rated = await api(`/ai/flashcards/${card.card.id}`, { method: 'PUT', body: JSON.stringify({ rating: 3 }) });
        check('a card rated', rated.status === 200, `${rated.status} ${JSON.stringify(rated.body).slice(0, 200)}`);

        const draw = (await api(`/nodes/${first}/mastery-check/draw`)).body;
        check('the check draws a full set from the file', Array.isArray(draw?.questions) && draw.questions.length >= draw.minQuestions && draw.questions.length >= 6,
            JSON.stringify({ n: draw?.questions?.length, min: draw?.minQuestions, bank: draw?.bankSize }));
        // The right answer to each drawn question, marked by the app's own
        // grader as the check screen does, then sent as the check sends it.
        const asked = (draw?.questions ?? []).map(x => {
            const src = sample.nodes.flatMap(node => node.questions).find(y => y.question === x.question);
            const answer = x.type === 'sequence' ? JSON.stringify(src?.items) : x.correct_answer;
            return { quizId: x.quizId, index: x.index, correct: gradeLocally(x, answer) === true };
        });
        check('the app grades every drawn answer right', asked.length > 0 && asked.every(a => a.correct), JSON.stringify(asked.filter(a => !a.correct)));
        const total = asked.length;
        const sent = await api(`/projects/${projectId}/mastery/mastery-check`, { method: 'POST', body: JSON.stringify({ nodeId: first, score: total, total, asked, attemptId: attemptId() }) });
        check('the check is recorded', sent.status === 200, `${sent.status} ${JSON.stringify(sent.body).slice(0, 200)}`);
        const status = db.prepare('SELECT status FROM nodes WHERE id = ?').get(first)?.status;
        check('the check passed', sent.body?.passed === true, JSON.stringify(sent.body).slice(0, 300));
        check('the topic is done', status === 'completed', status);
        check('no connection left loopback while it was studied', outbound === 0, String(outbound));
    }

    section('5. the checklist');
    {
        // The sample is an imported course, which the first step names ("or
        // import a course"); ticked, the checklist folds to one line and the
        // sample's first lesson is what Today shows.
        const steps = (await api('/onboarding')).body?.steps ?? {};
        check('the sample counts as a course added', steps.project === true, JSON.stringify(steps));
        check('what was done in it counts (a lesson read, an answer, a check)', steps.lesson === true && steps.answer === true && steps.prove === true, JSON.stringify(steps));
    }

    section('6. the client');
    {
        let esbuild;
        try { esbuild = await import('esbuild'); } catch { esbuild = null; }
        // esbuild is a dev dependency: without it this section would hold
        // nothing, so its absence fails rather than skips.
        check('esbuild is installed (it bundles the client rule)', !!esbuild);
        if (esbuild) {
            const stub = join(scratch, 'i18n-stub.js');
            writeFileSync(stub, 'export default { t: (k) => k };\n');
            const outfile = join(scratch, 'aiStatus.mjs');
            await esbuild.build({
                entryPoints: [join(repoRoot, 'src/utils/aiStatus.ts')],
                bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
                plugins: [{ name: 'stub-i18n', setup(build) { build.onResolve({ filter: /(^|\/)i18n$/ }, () => ({ path: stub })); } }],
            });
            const S = await import(pathToFileURL(outfile).href);
            const base = { provider: 'openai', baseUrl: 'https://example.invalid/v1', hasApiKey: true, connected: true, chatReady: true, coursesReady: true, enabled: true, available: true, model: 'some-model' };
            const offers = (s) => typeof S.offersSampleCourse === 'function' ? S.offersSampleCourse(s) : undefined;
            check('a working model: no sample', offers(base) === false);
            check('nothing connected: the sample', offers({ ...base, connected: false, available: false, model: '', coursesReady: false, chatReady: false }) === true);
            check('AI turned off: the sample', offers({ ...base, enabled: false, coursesReady: false }) === true);
            check('a chosen model that does not answer: the sample', offers({ ...base, available: false }) === true);
            check('no model on the course job\'s list: the sample', offers({ ...base, coursesReady: false }) === true);
            check('status unknown (no answer yet): no sample', offers(null) === false);

            // Two presses before the card re-renders (React applies `busy`
            // in a microtask, so two clicks in one task both reach the
            // handler) import the course once: the second press joins the
            // first import. One that failed may be tried again. The stub keeps
            // the library's live courses as the server does: an import adds
            // one, and `live` is what the course list returns.
            const apiStub = join(scratch, 'api-stub.js');
            writeFileSync(apiStub, [
                'export const calls = { n: 0, fail: false };',
                'export const live = [];',
                'let next = 1;',
                'export const api = {',
                '  importProject: () => { calls.n++; const failing = calls.fail;',
                '    return new Promise((ok, no) => setTimeout(() => { if (failing) return no(new Error("refused")); const p = { id: next++ }; live.push(p); ok(p); }, 20)); },',
                '  getProjects: () => Promise.resolve(live.slice()),',
                '};',
                '',
            ].join('\n'));
            const addOut = join(scratch, 'sampleCourse.mjs');
            await esbuild.build({
                entryPoints: [join(repoRoot, 'src/samples/sampleCourse.ts')],
                bundle: true, format: 'esm', platform: 'node', outfile: addOut, logLevel: 'silent',
                plugins: [{ name: 'stub-api', setup(build) { build.onResolve({ filter: /(^|\/)api$/ }, () => ({ path: pathToFileURL(apiStub).href, external: true })); } }],
            });
            const A = await import(pathToFileURL(addOut).href);
            const { calls, live } = await import(pathToFileURL(apiStub).href);
            calls.fail = true;
            const failed = await Promise.allSettled([A.addSampleCourse(), A.addSampleCourse()]);
            check('two presses at once while the import fails: one import, both told', calls.n === 1 && failed.every(r => r.status === 'rejected'), `${calls.n} imports, ${failed.map(r => r.status)}`);
            calls.fail = false; calls.n = 0;
            const done = await Promise.allSettled([A.addSampleCourse(), A.addSampleCourse()]);
            check('after a failure a press imports again, and two at once import once', calls.n === 1 && done.every(r => r.status === 'fulfilled'), `${calls.n} imports, ${done.map(r => r.status)}`);
            // The feed's reload takes the card away and may bring a new one
            // back: its press after an import that worked imports nothing.
            const again = await A.addSampleCourse().then(() => 'fulfilled', () => 'rejected');
            check('a press after an import that worked imports nothing more', calls.n === 1 && again === 'fulfilled', `${calls.n} imports, ${again}`);
            // Deleted, the course is gone and the card is back: a press adds it again.
            live.length = 0;
            const back = await A.addSampleCourse().then(() => 'fulfilled', () => 'rejected');
            check('a press after the course was deleted imports it again', calls.n === 2 && back === 'fulfilled' && live.length === 1, `${calls.n} imports, ${back}, ${live.length} live`);
        }
    }
} catch (err) {
    fail++;
    console.log(`  FAIL  ${err?.stack || err}`);
} finally {
    net.Socket.prototype.connect = realConnect;
    globalThis.Date = RealDate;
    await new Promise(ok => appServer.close(ok));
    db.close();
    rmSync(scratch, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
