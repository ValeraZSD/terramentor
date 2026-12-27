#!/usr/bin/env node
/**
 * tools/stream-lesson-wait-gates.mjs — Today and a course's Study wait on a lesson being written.
 *
 * Run:  node tools/stream-lesson-wait-gates.mjs [--server <dir>]
 *
 * A course just created has no lessons yet. A topic's own page already shows
 * "Writing the lesson" while its first lesson is written and puts the lesson
 * in that place when it lands (live-lesson-gates). Today and the course's
 * Study did not: each topic stood there as its Overview (its description) under
 * "Personalized lessons are being prepared", every later topic the same, and a
 * lesson written meanwhile was appended at the bottom with the Overview left
 * standing above it.
 *
 * Now, on those two streams:
 *   1. the server reports, by topic, the first lesson it is writing for each
 *      topic standing in through its Overview (`lessonWrites`): on this page or
 *      already on screen (its `read-N` held), and drops the "being prepared"
 *      notice when it does;
 *   2. the real route asks the writer for the first topics a stream shows
 *      (at most three a page) and reports them `writing`, Today included;
 *      nothing with AI off; a topic whose lesson is written drops out, and
 *      its lesson is served to the open page;
 *   3. the page draws "Writing the lesson" in the Overview's place, and the
 *      course's later topics wait under it (`streamWait`); other courses and
 *      the recall round do not;
 *   4. a landed lesson takes the slot's place, on several topics at once, and
 *      the parts written after it go with its chapter, not to the end.
 *
 * Deterministic: a scratch database, a stub model on loopback that answers
 * nothing (the writer stays on its first step), no network; the client half
 * is the shipped `src/utils/feedPlacement.ts`, bundled with esbuild.
 * `--server <dir>` runs the server cases against another copy of server/
 * (the pre-change code); it is expected to FAIL cases 1 and 2.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { pathToFileURL, fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const B = argOf('--server')
    ? pathToFileURL(resolve(argOf('--server')) + '/').href
    : new URL('../server/', import.meta.url).href;

const scratch = mkdtempSync(join(tmpdir(), 'stream-lesson-wait-gates-'));
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 400)}` : ''}`); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// A model that never answers: the writer asks for the first topic's outline
// and waits there, so every topic it was asked for stays `writing`.
const held = [];
const stub = createServer((req, res) => { held.push(res); });
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

const { default: db } = await import(`${B}database.js`);
if (db.name !== process.env.DB_PATH) {
    console.log(`refusing to run: the database is ${db.name}, not the scratch file`);
    process.exit(1);
}
const setting = (key, value) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
setting('ai_enabled', 'true');
setting('ai_model', 'stub-model');
setting('embedding_enabled', 'false');
setting('feed_widgets', 'false');
setting('feed_practice', 'false');
setting('ui_language', 'en');

const { ROLE_TOPIC } = await import(`${B}nodeRole.js`);
const { composeFeed } = await import(`${B}feed.js`);
const { getGateConfig } = await import(`${B}settingsStore.js`);
const { createApp } = await import(`${B}app.js`);
const gate = getGateConfig();

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().split('T')[0];
// Every weekday is a study day, so a Saturday or Sunday run reads the same
// page as a weekday one (the default study week is Monday to Friday).
const mkCourse = (name, position) => Number(db.prepare('INSERT INTO projects (name, position, start_date, deadline, study_days) VALUES (?, ?, ?, ?, ?)')
    .run(name, position, day(-10), day(300), '[1,2,3,4,5,6,7]').lastInsertRowid);
const mkTopic = (course, title, position) => Number(db.prepare(`
    INSERT INTO nodes (project_id, parent_id, title, position, role, scheduled_start, scheduled_end, description)
    VALUES (?, NULL, ?, ?, ?, ?, ?, ?)
`).run(course, title, position, ROLE_TOPIC, day(-5), day(-1), `What ${title} is about.`).lastInsertRowid);
const writeLesson = (nodeId) => {
    db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, status) VALUES (?, 'plan', 0, ?, 'ready')")
        .run(nodeId, JSON.stringify({ parts: [{ title: 'Part 1' }, { title: 'Part 2' }] }));
    return Number(db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, status, meta) VALUES (?, 'lesson', 1, 'Text.', 'ready', ?)")
        .run(nodeId, JSON.stringify({ partIndex: 1, partCount: 2 })).lastInsertRowid);
};
const keysOf = (r) => r.items.map(c => c.key);

const waves = mkCourse('Waves', 0);
const w = ['Amplitude', 'Wavelength', 'Frequency', 'Wave speed', 'Interference'].map((t, i) => mkTopic(waves, t, i));

console.log('\n--- 1. the server says which stand-ins are being written ---');
{
    const writing = (ids) => (id) => (ids.includes(id) ? { nodeId: id, state: 'writing' } : null);
    const page = composeFeed({ gate, projectId: waves, lessonWriteOf: writing([w[0], w[1]]) });
    // With AI on a stand-in does not end its topic (its lesson is coming), so
    // the course opens on its first topic's Overview alone.
    check('the course page opens on its first topic\'s Overview', keysOf(page).join(' ') === `read-${w[0]}`, JSON.stringify(keysOf(page)));
    check('…and says that topic is being written; not one the page does not show',
        JSON.stringify(page.lessonWrites) === JSON.stringify({ [w[0]]: { nodeId: w[0], state: 'writing' } }),
        JSON.stringify(page.lessonWrites));
    check('no "being prepared" notice over a lesson slot', !keysOf(page).includes('notice-ai'), JSON.stringify(keysOf(page)));
    const none = composeFeed({ gate, projectId: waves, lessonWriteOf: () => null });
    check('nothing being written: the notice and the Overviews as before',
        keysOf(none).includes('notice-ai') && Object.keys(none.lessonWrites ?? {}).length === 0, JSON.stringify(keysOf(none)));
    const later = composeFeed({ gate, projectId: waves, excludeKeys: new Set(keysOf(page)), lessonWriteOf: writing([w[0]]) });
    check('a stand-in already on screen is still reported on a later page', later.lessonWrites?.[w[0]]?.state === 'writing',
        JSON.stringify({ items: keysOf(later), writes: later.lessonWrites }));
    const asked = [];
    const closed = composeFeed({ gate, projectId: waves, excludeKeys: new Set([`read-${w[0]}`, `checkpoint-${w[0]}`]),
        lessonWriteOf: (id) => { asked.push(id); return { nodeId: id, state: 'writing' }; } });
    check('a topic whose checkpoint the page holds is never asked for: its chapter is closed here',
        !asked.includes(w[0]) && !(w[0] in (closed.lessonWrites ?? {})), JSON.stringify({ asked, writes: closed.lessonWrites }));
    const home = composeFeed({ gate, lessonWriteOf: writing([w[0]]) });
    check('Today reports it the same way', home.lessonWrites?.[w[0]]?.state === 'writing', JSON.stringify(home.lessonWrites));
    const topicPage = composeFeed({ gate, nodeId: w[0], lessonWriteOf: writing([w[0]]) });
    check('a topic\'s own page keeps its one `lessonWrite`, no map', Object.keys(topicPage.lessonWrites ?? {}).length === 0,
        JSON.stringify(topicPage.lessonWrites));
}

console.log('\n--- 2. the real route asks for the topics a stream shows ---');
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const feed = async (query = '', exclude = []) => {
    const q = new URLSearchParams(query);
    if (exclude.length) q.set('exclude', exclude.join(','));
    const r = await fetch(`${base}/api/feed?${q}`);
    return r.json();
};
{
    const course = await feed(`projectId=${waves}`);
    const writes = course.lessonWrites ?? {};
    const asked = Object.keys(writes).map(Number);
    check('Study on a new course: its first topic is being written', writes[w[0]]?.state === 'writing', JSON.stringify(writes));
    check('…and only the topics the page shows are reported', JSON.stringify(asked) === JSON.stringify([w[0]]), JSON.stringify(asked));
    // Today, with five more new courses: each opens on its first topic's
    // Overview; a page asks for three of them, and the course opened above
    // is still asked for.
    const fresh = ['Optics', 'Sound', 'Heat', 'Magnets', 'Orbits'].map((n, i) => mkTopic(mkCourse(n, i + 1), `${n} basics`, 0));
    const today = await feed();
    const shown = today.items.filter(c => c.kind === 'lesson' && c.degraded).map(c => c.nodeId);
    const todayWrites = Object.keys(today.lessonWrites ?? {}).map(Number);
    const newAsked = todayWrites.filter(id => fresh.includes(id));
    check('Today: a new course\'s topic is asked for and said so', newAsked.length > 0 && newAsked.every(id => shown.includes(id)),
        JSON.stringify({ shown, writes: today.lessonWrites }));
    check('…three a page at most, in the page\'s order', shown.length > 3 && JSON.stringify(todayWrites) === JSON.stringify(shown.slice(0, 3)),
        JSON.stringify({ shown, todayWrites }));
    check('…and the course opened above still says its topic is being written', today.lessonWrites?.[w[0]]?.state === 'writing',
        JSON.stringify(today.lessonWrites));
    // The open page pulls while the lesson is written, holding all it has: no
    // pull may close the topic over its Overview (a held checkpoint ends the
    // chapter for good on a stream, and the lesson would never come).
    const heldKeys = new Set(course.items.map(c => c.key));
    for (let i = 0; i < 3; i++) for (const c of (await feed(`projectId=${waves}`, [...heldKeys])).items) heldKeys.add(c.key);
    check('pulls while it is written serve no checkpoint for it', !heldKeys.has(`checkpoint-${w[0]}`), JSON.stringify([...heldKeys]));
    // The writer is on the first topic it was asked for; its lesson lands.
    const lesson = writeLesson(w[0]);
    const pulled = await feed(`projectId=${waves}`, [...heldKeys]);
    check('a pull serves the lesson to the open page', pulled.items.some(c => c.key === `fi-${lesson}`), JSON.stringify(pulled.items.map(c => c.key)));
    check('…and that topic is no longer being written', !(w[0] in (pulled.lessonWrites ?? {})), JSON.stringify(pulled.lessonWrites));
    setting('ai_enabled', 'false');
    const off = await feed(`projectId=${waves}`);
    check('AI off: nothing is being written, the page as before', Object.keys(off.lessonWrites ?? {}).length === 0, JSON.stringify(off.lessonWrites));
    const offToday = await feed();
    check('…on Today too', Object.keys(offToday.lessonWrites ?? {}).length === 0, JSON.stringify(offToday.lessonWrites));
    setting('ai_enabled', 'true');
}
server.close();

// --- client: what the stream draws, and where a landed lesson goes --------------
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const cache = fileURLToPath(new URL('../node_modules/.cache', import.meta.url));
mkdirSync(cache, { recursive: true });
const bundleDir = mkdtempSync(join(cache, 'stream-lesson-wait-gates-'));
const out = join(bundleDir, 'feedPlacement.mjs');
await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/utils/feedPlacement.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
});
const { streamWait, placeCheckpoints, pullSlots, pulledLessonWrites, replacedKeys } = await import(pathToFileURL(out).href);
const keys = (cards) => cards.map(c => c.key).join(' ');
const card = (key, kind, nodeId, projectId = 1, extra = {}) => ({ key, kind, nodeId, projectId, ...extra });
const standIn = (nodeId, projectId = 1) => card(`read-${nodeId}`, 'lesson', nodeId, projectId, { degraded: true });
const flash = (key) => ({ key, kind: 'flashcard', card: { node_id: 50 } });
const writing = (nodeId) => ({ nodeId, state: 'writing' });

console.log('\n--- 3. the page draws the slot, and its course waits under it ---');
{
    const screen = [card('notice-ai', 'notice'), card('recall-4', 'recall', 4), standIn(1), card('savedq-1', 'question', 1), standIn(2), flash('fc-3'), standIn(9, 2)];
    const one = streamWait?.(screen, { 1: writing(1) });
    check('the topic being written is a slot', !!one && [...one.slots.keys()].join(' ') === 'read-1', one && [...one.slots.keys()].join(' '));
    check('its course\'s later cards wait under it', !!one && [...one.hidden].join(' ') === 'savedq-1 read-2', one && [...one.hidden].join(' '));
    check('another course, the recall round, flashcards and notices are not held back',
        !!one && !one.hidden.has('read-9') && !one.hidden.has('recall-4') && !one.hidden.has('fc-3') && !one.hidden.has('notice-ai'));
    const two = streamWait?.(screen, { 1: writing(1), 9: writing(9) });
    check('each course has its own slot', !!two && [...two.slots.keys()].join(' ') === 'read-1 read-9', two && [...two.slots.keys()].join(' '));
    const landed = streamWait?.([...screen, card('fi-7', 'lesson', 1)], { 1: writing(1) });
    check('a written lesson on screen ends the wait, whatever the state says', !!landed && landed.slots.size === 0 && landed.hidden.size === 0);
    const none = streamWait?.(screen, {});
    check('nothing being written: the page as before', !!none && none.slots.size === 0 && none.hidden.size === 0);
}

console.log('\n--- 4. a landed lesson takes the slot\'s place ---');
{
    const screen = [card('recall-4', 'recall', 4), standIn(1), card('savedq-1', 'question', 1), standIn(2), flash('fc-3'), standIn(9, 2)];
    const writes = { 1: writing(1), 9: writing(9) };
    const { slots, replace } = pullSlots?.(screen, null, writes, []) ?? {};
    check('the pull is placed with both slot topics, both replaced', JSON.stringify(slots) === '[1,9]' && JSON.stringify(replace) === '[1,9]',
        JSON.stringify({ slots, replace }));
    const fresh = [card('fi-7', 'lesson', 1), card('fi-8', 'question', 1), card('fi-20', 'lesson', 9, 2)];
    const merged = placeCheckpoints(screen, fresh, slots, replace);
    check('each lesson lands where its slot was drawn; the stand-ins go',
        keys(merged) === 'recall-4 fi-7 fi-8 savedq-1 read-2 fc-3 fi-20', keys(merged));
    const gone = replacedKeys(screen, merged);
    check('…and are still sent as held', gone.join(' ') === 'read-1 read-9', gone.join(' '));
    const next = pullSlots?.(merged, null, {}, gone) ?? {};
    check('a later part goes with its topic\'s chapter, not to the end',
        keys(placeCheckpoints(merged, [card('fi-10', 'lesson', 1)], next.slots, next.replace)) === 'recall-4 fi-7 fi-8 savedq-1 fi-10 read-2 fc-3 fi-20');
    const onlyQuestion = placeCheckpoints(screen, [card('fi-8', 'question', 1)], slots, replace);
    check('a lone question never replaces the slot', keys(onlyQuestion) === 'recall-4 read-1 savedq-1 fi-8 read-2 fc-3 read-9', keys(onlyQuestion));
    const topicPage = pullSlots?.([standIn(1)], writing(1), {}, []) ?? {};
    check('a topic\'s own page is placed as before: its one topic, replaced while it waits',
        JSON.stringify(topicPage) === JSON.stringify({ slots: [1], replace: [1] }), JSON.stringify(topicPage));
    const failed = { nodeId: 1, state: 'failed', reason: 'model not found' };
    check('a page asked for before Try again keeps "Writing the lesson"',
        pulledLessonWrites?.({ 1: failed }, { 1: writing(1) }, true)?.[1]?.state === 'writing');
    check('…one asked for after it shows the new failure, and a landed topic drops out',
        pulledLessonWrites?.({ 1: failed }, { 1: writing(1) }, false)?.[1]?.state === 'failed'
        && Object.keys(pulledLessonWrites?.({}, { 1: writing(1) }, false) ?? { x: 1 }).length === 0);
}

console.log('\n--- the page and the store use them ---');
{
    const view = readFileSync(fileURLToPath(new URL('../src/components/feed/FeedView.tsx', import.meta.url)), 'utf8');
    check('the stream hides what waits and draws the slot in the Overview\'s place',
        /streamWait\(studying \? \[\] : feedCards, lessonWrites\)/.test(view)
        && /wait\.slots\.has\(card\.key\)\s*\?\s*<StreamLessonSlot/.test(view));
    check('a course whose Study opens on a slot is that wait alone, with Try again on a failure',
        /if \(leadCard\?\.kind === 'lesson' && leadWrite\)/.test(view)
        && /<LessonWriteFailed write=\{leadWrite\}[^>]*onRetry=\{\(\) => retryStreamLessonWrite\(leadWrite\.nodeId\)\}/.test(view));
    check('no "Writing more lessons" or "That\'s everything" under a slot',
        /feedExhausted && feedCards\.length > 0 && wait\.slots\.size === 0/.test(view));
    const store = readFileSync(fileURLToPath(new URL('../src/store.ts', import.meta.url)), 'utf8');
    check('every page merges through the same slots, with the write states it brings, and keeps those',
        (store.match(/\.\.\.mergeFeedPage\(state, fresh, writes\)/g) || []).length === 2
        && (store.match(/const writes = pulledLessonWrites\(res\.lessonWrites, state\.feedLessonWrites, retrySeq !== lessonRetrySeq\)/g) || []).length === 3
        // A computer that is back: over the cards that stay, not over all of them.
        && /const page = mergeFeedPage\(\{ \.\.\.state, feedCards: stay \}, [^\n]+, writes\);[\s\S]{0,200}?return \{\s*\.\.\.page,[\s\S]{0,900}?feedLessonWrites: writes,/.test(store)
        && (store.match(/\.\.\.mergeFeedPage\(state, fresh, writes\),[\s\S]{0,900}?feedLessonWrites: writes,/g) || []).length === 2);
}

for (const res of held) res.destroy();
stub.close();
db.close();
rmSync(scratch, { recursive: true, force: true });
rmSync(bundleDir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
