#!/usr/bin/env node
/**
 * tools/lessons-reach-reader-gates.mjs — a lesson written while the learner scrolls reaches them.
 *
 * Run:  node tools/lessons-reach-reader-gates.mjs [--server <dir>]
 *
 * A learner who kept scrolling Today without reloading ended up answering
 * flashcard after flashcard and could not tell why. Once a course's written
 * lessons ran out, its block poured every card it owed (up to the day's 60 due
 * and its new ones) with nothing saying so; each background pull, fired as the
 * writer moved, loaded the next fifteen of those cards whether or not anyone
 * scrolled; and a lesson written meanwhile was drawn either where its slot had
 * been, far above the reader, or after every card already loaded.
 *
 * Now:
 *   1. where a teaching course's lessons end and its cards begin, the stream
 *      carries one marker (`reviews-<course>`), and the page says per course
 *      what comes next (`courseNext`): the next lesson being written, why it
 *      could not be, or the next topic and its date;
 *   2. a background pull (`updates`) brings only new teaching of the courses
 *      on screen: no flashcards, no new course block; the stream is not called
 *      exhausted while cards remain;
 *   3. a topic whose outline is written and its lesson not yet stands in
 *      through its Overview on Today and a course's Study, as one with no
 *      outline does, instead of vanishing from the stream;
 *   4. a course whose held stand-in's lesson has landed comes first on the
 *      next page, so the lesson is not left behind another course's cards;
 *   5. on the page, new teaching of the course the reader is in goes ahead of
 *      them: before its marker if they have not reached it, else just below
 *      their screen; never above them, and another course's never inside this
 *      one's run.
 *
 * Deterministic: a scratch database, a stub model on loopback that answers
 * nothing (the writer stays on its first step), no network; the client half
 * is the shipped `src/utils/feedPlacement.ts`, bundled with esbuild.
 * `--server <dir>` runs the server cases against another copy of server/
 * (the pre-change code); it is expected to FAIL cases 1 to 4.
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

const scratch = mkdtempSync(join(tmpdir(), 'lessons-reach-reader-gates-'));
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 400)}` : ''}`); }
};

// The clock is PINNED, never read: the fixtures' dates, every composed page,
// the real route and the assertions all see this one instant. Noon UTC, with
// the learner's zone set to UTC below, keeps them on the same day. A
// constructor with arguments still builds that date.
const PINNED_MS = Date.parse('2026-03-04T12:00:00Z');
const RealDate = globalThis.Date;
globalThis.Date = class PinnedDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [PINNED_MS])); }
    static now() { return PINNED_MS; }
};

// A model that never answers: the writer stays on its first step.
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
setting('time_zone', 'UTC');

const { ROLE_TOPIC } = await import(`${B}nodeRole.js`);
const { composeFeed } = await import(`${B}feed.js`);
const { getGateConfig } = await import(`${B}settingsStore.js`);
const { createApp } = await import(`${B}app.js`);
const gate = getGateConfig();

// The pinned instant, also passed to every composed page.
const NOW = new Date(PINNED_MS);
const day = (n) => new Date(NOW.getTime() + n * 86400000).toISOString().split('T')[0];
const mkCourse = (name, position, kind = null) => Number(db.prepare('INSERT INTO projects (name, position, start_date, deadline, kind) VALUES (?, ?, ?, ?, ?)')
    .run(name, position, day(-10), day(300), kind).lastInsertRowid);
const mkTopic = (course, title, position) => Number(db.prepare(`
    INSERT INTO nodes (project_id, parent_id, title, position, role, scheduled_start, scheduled_end, description)
    VALUES (?, NULL, ?, ?, ?, ?, ?, ?)
`).run(course, title, position, ROLE_TOPIC, day(-5), day(-1), `What ${title} is about.`).lastInsertRowid);
const plan = (nodeId, parts) => db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, status) VALUES (?, 'plan', 0, ?, 'ready')")
    .run(nodeId, JSON.stringify({ parts: Array.from({ length: parts }, (_, i) => ({ title: `Part ${i + 1}` })) }));
const part = (nodeId, i, count) => Number(db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, status, meta) VALUES (?, 'lesson', ?, 'Text.', 'ready', ?)")
    .run(nodeId, i * 2 - 1, JSON.stringify({ partIndex: i, partCount: count })).lastInsertRowid);
const cards = (nodeId, n) => { for (let i = 0; i < n; i++) db.prepare('INSERT INTO flashcards (node_id, front, back, next_review) VALUES (?, ?, ?, ?)').run(nodeId, `front ${i}`, `back ${i}`, '2020-01-01T09:00:00.000Z'); };
const keysOf = (r) => r.items.map(c => c.key);
const teaching = (r) => r.items.filter(c => c.kind !== 'flashcard' && c.kind !== 'reviews' && c.kind !== 'notice');

// Waves: today's topic has part 1 of 2 written and forty cards due; the next
// topics wait for later days.
const waves = mkCourse('Waves', 0);
const w = ['Amplitude', 'Wavelength', 'Frequency', 'Wave speed'].map((t, i) => mkTopic(waves, t, i));
plan(w[0], 2);
const w0p1 = part(w[0], 1, 2);
cards(w[0], 40);
const writingOf = (ids) => (id) => (ids.includes(id) ? { nodeId: id, state: 'writing' } : null);

console.log('\n--- 1. where the lessons end, one marker says what comes next ---');
let page1;
{
    page1 = composeFeed({ gate, now: NOW,projectId: waves, nextLessonOf: writingOf([w[0]]) });
    const ks = keysOf(page1);
    const at = ks.indexOf(`reviews-${waves}`);
    check('the course page opens on its written part', ks[0] === `fi-${w0p1}`, ks.join(' '));
    check('…then the marker, right before the first card of the card run', at > 0 && page1.items[at + 1]?.kind === 'flashcard'
        && page1.items.slice(0, at).every(c => c.kind !== 'flashcard'), ks.join(' '));
    const marker = page1.items[at];
    check('…naming its course', marker?.kind === 'reviews' && marker.projectId === waves && marker.projectName === 'Waves', JSON.stringify(marker));
    check('…and only one of it', ks.filter(k => k.startsWith('reviews-')).length === 1, ks.join(' '));
    check('the page says the next lesson is being written, and for which topic',
        page1.courseNext?.[waves]?.state === 'writing' && page1.courseNext[waves].nodeId === w[0] && page1.courseNext[waves].title === 'Amplitude',
        JSON.stringify(page1.courseNext));
    const page2 = composeFeed({ gate, now: NOW,projectId: waves, excludeKeys: new Set(ks), nextLessonOf: writingOf([w[0]]) });
    check('a later page sends no second marker', !keysOf(page2).some(k => k.startsWith('reviews-')), keysOf(page2).join(' '));
    check('…and still says what comes next for the marker on screen', page2.courseNext?.[waves]?.state === 'writing', JSON.stringify(page2.courseNext));
    const idle = composeFeed({ gate, now: NOW,projectId: waves, nextLessonOf: () => null });
    const next = idle.courseNext?.[waves];
    check('nothing being written: the next topic, with the day it is planned for',
        next?.state === 'later' && next.nodeId === w[1] && next.title === 'Wavelength' && typeof next.date === 'string' && next.date >= day(0),
        JSON.stringify(idle.courseNext));
    const failed = composeFeed({ gate, now: NOW,projectId: waves, nextLessonOf: (id) => (id === w[0] ? { nodeId: id, state: 'failed', reason: 'model not found' } : null) });
    check('a write that failed says so, with its reason', failed.courseNext?.[waves]?.state === 'failed' && failed.courseNext[waves].reason === 'model not found',
        JSON.stringify(failed.courseNext));
    const deck = mkCourse('Deck', 9, 'deck');
    cards(mkTopic(deck, 'Deck cards', 0), 5);
    const deckPage = composeFeed({ gate, now: NOW,projectId: deck, nextLessonOf: () => null });
    check('a course that teaches nothing gets no marker: its block is all cards anyway',
        !keysOf(deckPage).some(k => k.startsWith('reviews-')) && !(deck in (deckPage.courseNext ?? {})), keysOf(deckPage).join(' '));
    db.prepare("UPDATE projects SET status = 'paused' WHERE id = ?").run(deck);
}

console.log('\n--- 2. a background pull brings new teaching only ---');
{
    const heldKeys = new Set(keysOf(page1));
    const quiet = composeFeed({ gate, now: NOW,projectId: waves, excludeKeys: heldKeys, updates: true, nextLessonOf: writingOf([w[0]]) });
    check('nothing new written: the pull brings no cards', quiet.items.length === 0, keysOf(quiet).join(' '));
    check('…and the stream is not over: the cards still come as the reader scrolls', quiet.exhausted === false);
    const w0p2 = part(w[0], 2, 2);
    const landed = composeFeed({ gate, now: NOW,projectId: waves, excludeKeys: heldKeys, updates: true, nextLessonOf: () => null });
    check('a part written meanwhile comes, and nothing but teaching with it',
        keysOf(landed).includes(`fi-${w0p2}`) && landed.items.every(c => c.kind !== 'flashcard'), keysOf(landed).join(' '));
    const extend = composeFeed({ gate, now: NOW,projectId: waves, excludeKeys: heldKeys });
    check('a page asked for by scrolling still carries the cards', extend.items.some(c => c.kind === 'flashcard'), keysOf(extend).join(' '));
    const opening = composeFeed({ gate, now: NOW,projectId: waves, updates: true });
    check('a pull on an empty stream is an ordinary first page', opening.items.some(c => c.kind === 'flashcard'), keysOf(opening).join(' '));
    // Today, with a second course the page has not opened yet.
    const optics = mkCourse('Optics', 1);
    const o = mkTopic(optics, 'Lenses', 0);
    plan(o, 1);
    const o1 = part(o, 1, 1);
    const home = composeFeed({ gate, now: NOW,courses: [waves], excludeKeys: heldKeys, updates: true });
    check('Today: a course not opened on the page is not opened by a pull', !home.items.some(c => c.projectId === optics || c.card?.project_id === optics),
        keysOf(home).join(' '));
    check('…its lesson is left for the page that opens its block', home.exhausted === false && !keysOf(home).includes(`fi-${o1}`));
}

console.log('\n--- 3. an outline with no lesson yet still stands in ---');
let sound, s0;
{
    sound = mkCourse('Sound', 2);
    s0 = mkTopic(sound, 'Pitch', 0);
    plan(s0, 2);
    const course = composeFeed({ gate, now: NOW,projectId: sound, lessonWriteOf: writingOf([s0]) });
    check('the course page serves its Overview in the lesson\'s place', keysOf(course).includes(`read-${s0}`), keysOf(course).join(' '));
    check('…and says its lesson is being written', course.lessonWrites?.[s0]?.state === 'writing', JSON.stringify(course.lessonWrites));
    // Its block first (the page is in it), or Waves' forty cards fill the page.
    const today = composeFeed({ gate, now: NOW,courses: [sound], lessonWriteOf: writingOf([s0]) });
    check('Today the same', keysOf(today).includes(`read-${s0}`) && today.lessonWrites?.[s0]?.state === 'writing',
        JSON.stringify({ items: keysOf(today), writes: today.lessonWrites }));
}

console.log('\n--- 4. a landed stand-in\'s course comes first ---');
{
    // The page holds Sound's stand-in and moved on to Waves' cards; Sound's
    // lesson lands. The next page must bring it, not fifteen of Waves' cards.
    const s0p1 = part(s0, 1, 2);
    const heldKeys = new Set([`read-${s0}`, ...keysOf(page1)]);
    const next = composeFeed({ gate, now: NOW,courses: [sound, waves], excludeKeys: heldKeys, lessonWriteOf: () => null });
    check('the lesson comes on the next page, ahead of the other course\'s cards',
        keysOf(next).indexOf(`fi-${s0p1}`) === 0, keysOf(next).join(' '));
}

console.log('\n--- 4b. a pull for teaching only stays teaching only ---');
{
    // A deck with more due cards than a page: the pull finds no teaching, and
    // "That's today's cards done" would land above the cards still to come.
    const flags = mkCourse('Flags', 10, 'deck');
    cards(mkTopic(flags, 'Flags of Europe', 0), 30);
    const first = composeFeed({ gate, now: NOW,projectId: flags });
    const pull = composeFeed({ gate, now: NOW,projectId: flags, excludeKeys: new Set(keysOf(first)), updates: true });
    check('a pull that finds no new teaching brings no notice either: the cards are still there to scroll to',
        pull.items.length === 0 && pull.exhausted === false, keysOf(pull).join(' '));
    db.prepare("UPDATE projects SET status = 'paused' WHERE id = ?").run(flags);
    // AI switched off after a written part was read: no "AI is off" mid-stream.
    const echo = mkCourse('Echo', 11);
    const e0 = mkTopic(echo, 'Reflection', 0);
    mkTopic(echo, 'Absorption', 1);
    plan(e0, 2);
    const e0p1 = part(e0, 1, 2);
    cards(e0, 20);
    const echoFirst = composeFeed({ gate, now: NOW,projectId: echo, nextLessonOf: () => null });
    setting('ai_enabled', 'false');
    const offPull = composeFeed({ gate, now: NOW,projectId: echo, excludeKeys: new Set(keysOf(echoFirst)), updates: true });
    setting('ai_enabled', 'true');
    check('…nor one about AI being off', !offPull.items.some(c => c.kind === 'notice'), keysOf(offPull).join(' '));
    // New cards (never reviewed) of a topic whose last part lands.
    const ripples = mkCourse('Ripples', 12);
    const r0 = mkTopic(ripples, 'Interference', 0);
    plan(r0, 2);
    part(r0, 1, 2);
    for (let i = 0; i < 12; i++) db.prepare('INSERT INTO flashcards (node_id, front, back, next_review) VALUES (?, ?, ?, NULL)').run(r0, `new front ${i}`, `new back ${i}`);
    const ripplesFirst = composeFeed({ gate, now: NOW,projectId: ripples, limit: 4, nextLessonOf: () => null });
    const r0p2 = part(r0, 2, 2);
    const landed = composeFeed({ gate, now: NOW,projectId: ripples, excludeKeys: new Set(keysOf(ripplesFirst)), updates: true });
    check('a topic\'s last part lands: the part comes, its new cards do not',
        keysOf(landed).includes(`fi-${r0p2}`) && landed.items.every(c => c.kind !== 'flashcard'), keysOf(landed).join(' '));
    // A page of one whose next item is the marker.
    const solo = composeFeed({ gate, now: NOW,projectId: echo, limit: 1, excludeKeys: new Set([`fi-${e0p1}`]), nextLessonOf: () => null });
    check('a page of one is never empty while the stream is not over', solo.items.length > 0 || solo.exhausted === true,
        JSON.stringify({ items: keysOf(solo), exhausted: solo.exhausted }));
    // A stale plan is written over from part 1, whatever parts it had.
    const { nextLessonState } = await import(`${B}feedGen.js`);
    const redo = mkTopic(echo, 'Standing waves', 2);
    db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, status, meta) VALUES (?, 'plan', 0, ?, 'ready', ?)")
        .run(redo, JSON.stringify({ parts: [{ title: 'Part 1' }, { title: 'Part 2' }, { title: 'Part 3' }] }), JSON.stringify({ headStart: { parts: 3 } }));
    part(redo, 1, 3);
    part(redo, 2, 3);
    const redoState = nextLessonState(redo);
    check('a plan written over names part 1 as the next, not the part after the old ones',
        redoState?.state === 'writing' && redoState.part === 1, JSON.stringify(redoState));
}

console.log('\n--- a page is composed for the instant it is given ---');
{
    // The stream's focus, and the week it ranks by, read composeFeed's `now`,
    // not the clock: a page composed for a later day ranks that day.
    const later = composeFeed({ gate, now: new Date(PINNED_MS + 30 * 86400000), courses: [waves] });
    check('the stream\'s focus ranks the day the page is composed for', later.capacity?.today === day(30), JSON.stringify(later.capacity?.today));
}

console.log('\n--- 2b. the real route ---');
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
    const tides = mkCourse('Tides', 3);
    const t0 = mkTopic(tides, 'Moon pull', 0);
    mkTopic(tides, 'Spring tides', 1);
    plan(t0, 2);
    part(t0, 1, 2);
    cards(t0, 30);
    const first = await feed(`projectId=${tides}`);
    check('the route sends the marker and says the next part is being written',
        keysOf(first).includes(`reviews-${tides}`) && first.courseNext?.[tides]?.state === 'writing' && first.courseNext[tides].nodeId === t0,
        JSON.stringify({ items: keysOf(first), next: first.courseNext }));
    const pull = await feed(`projectId=${tides}&updates=1`, keysOf(first));
    check('`updates=1`: no cards on a pull', pull.items.every(c => c.kind !== 'flashcard') && pull.exhausted === false,
        JSON.stringify({ items: keysOf(pull), exhausted: pull.exhausted }));
    setting('ai_enabled', 'false');
    const off = await feed(`projectId=${tides}`);
    check('AI off: nothing is said to be written; the next topic instead', off.courseNext?.[tides]?.state === 'later',
        JSON.stringify(off.courseNext));
    setting('ai_enabled', 'true');
}
server.close();

// --- client: where new teaching goes ------------------------------------------
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const cache = fileURLToPath(new URL('../node_modules/.cache', import.meta.url));
mkdirSync(cache, { recursive: true });
const bundleDir = mkdtempSync(join(cache, 'lessons-reach-reader-gates-'));
const out = join(bundleDir, 'feedPlacement.mjs');
await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/utils/feedPlacement.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
});
const { READER_AT_END, deliverAhead, frontIn, placeCheckpoints, pullSlots, streamWait, unseenAfterMerge } = await import(pathToFileURL(out).href);
const keys = (list) => list.map(c => c.key).join(' ');
const card = (key, kind, nodeId, projectId = 1, extra = {}) => ({ key, kind, nodeId, projectId, ...extra });
const standIn = (nodeId, projectId = 1) => card(`read-${nodeId}`, 'lesson', nodeId, projectId, { degraded: true });
const flash = (key, projectId = 1) => ({ key, kind: 'flashcard', card: { node_id: 50, project_id: projectId } });
const marker = (projectId = 1) => ({ key: `reviews-${projectId}`, kind: 'reviews', projectId });
const run = (n, projectId = 1, from = 1) => Array.from({ length: n }, (_, i) => flash(`fc-${projectId}-${from + i}`, projectId));
const ahead = (screen, fresh, front, unseen = fresh.map(c => c.key)) => {
    const placed = placeCheckpoints(screen, fresh);
    return typeof deliverAhead === 'function' ? deliverAhead(placed, new Set(unseen), front) : placed;
};

console.log('\n--- 5. new teaching goes ahead of the reader ---');
{
    check('the page has the placement', typeof deliverAhead === 'function');
    const screen = [card('fi-1', 'lesson', 10), marker(), ...run(10)];
    const fresh = [card('fi-2', 'lesson', 10), card('checkpoint-10', 'checkpoint', 10)];
    check('reader past the marker: the part goes just below their screen, its checkpoint with it',
        keys(ahead(screen, fresh, 'fc-1-6')) === 'fi-1 reviews-1 fc-1-1 fc-1-2 fc-1-3 fc-1-4 fc-1-5 fi-2 checkpoint-10 fc-1-6 fc-1-7 fc-1-8 fc-1-9 fc-1-10',
        keys(ahead(screen, fresh, 'fc-1-6')));
    check('reader before the marker: it goes before the marker, which stays the end of the lessons',
        keys(ahead(screen, fresh, 'reviews-1')).startsWith('fi-1 fi-2 checkpoint-10 reviews-1 fc-1-1'), keys(ahead(screen, fresh, 'reviews-1')));
    check('reader at the end of what is loaded: appended as before', keys(ahead(screen, fresh, null)).endsWith('fc-1-10 fi-2 checkpoint-10'));
    // A slot the reader passed: the lesson does not land above them.
    const slotted = [standIn(11), card('read-12', 'lesson', 12, 1, { degraded: true }), marker(), ...run(10)];
    const writes = { 11: { nodeId: 11, state: 'writing' } };
    const { slots, replace } = pullSlots(slotted, null, writes, []);
    const landed = placeCheckpoints(slotted, [card('fi-20', 'lesson', 11)], slots, replace);
    const moved = typeof deliverAhead === 'function' ? deliverAhead(landed, new Set(['fi-20', 'read-12']), 'fc-1-6') : landed;
    check('a slot passed by the reader: the lesson and the topic that waited under it go below their screen; the stand-in goes',
        keys(moved) === 'reviews-1 fc-1-1 fc-1-2 fc-1-3 fc-1-4 fc-1-5 fi-20 read-12 fc-1-6 fc-1-7 fc-1-8 fc-1-9 fc-1-10', keys(moved));
    // Another course's lesson is never put inside this course's run.
    const two = [standIn(30, 2), ...run(3, 2), ...run(8)];
    const other = placeCheckpoints(two, [card('fi-31', 'lesson', 30, 2)], [30], [30]);
    const otherMoved = typeof deliverAhead === 'function' ? deliverAhead(other, new Set(['fi-31']), 'fc-1-4') : other;
    check('a passed slot of a course the reader left goes to the end, not into this course\'s cards',
        keys(otherMoved).endsWith('fc-1-8 fi-31') && !keys(otherMoved).startsWith('fi-31'), keys(otherMoved));
    const appended = ahead([...run(4), ...run(4, 2)], [card('fi-40', 'lesson', 40, 2)], 'fc-1-3');
    check('a lesson of a course further down stays where the page put it', keys(appended).endsWith('fc-2-4 fi-40'), keys(appended));
    const teachingAhead = ahead([card('fi-1', 'lesson', 10), card('fi-3', 'question', 10), marker(), ...run(3)], [card('fi-9', 'lesson', 13)], 'fi-3');
    check('teaching of this course still ahead of the reader: the new lesson follows it, before the cards',
        keys(teachingAhead) === 'fi-1 fi-3 fi-9 reviews-1 fc-1-1 fc-1-2 fc-1-3', keys(teachingAhead));
    const cardsOnly = ahead(screen, [flash('fc-1-99')], 'fc-1-6');
    check('a flashcard is never moved: cards come in the order the server sent them', keys(cardsOnly).endsWith('fc-1-10 fc-1-99'), keys(cardsOnly));
    // The page puts a card between every three or four teaching cards: the
    // run the reader is in does not end at one.
    const interleaved = ahead([
        card('fi-1', 'lesson', 10), card('fi-2', 'question', 10), card('fi-3', 'lesson', 10), flash('fc-1-1'),
        card('fi-4', 'question', 10), card('checkpoint-10', 'checkpoint', 10), card('fi-5', 'lesson', 11), marker(), flash('fc-1-2'),
    ], [card('fi-6', 'lesson', 11), card('checkpoint-11', 'checkpoint', 11)], 'fc-1-1');
    check('a card inside the lessons does not cut them: part 2 goes after part 1, before the marker',
        keys(interleaved) === 'fi-1 fi-2 fi-3 fc-1-1 fi-4 checkpoint-10 fi-5 fi-6 checkpoint-11 reviews-1 fc-1-2', keys(interleaved));
    const nextPage = ahead([card('fi-1', 'lesson', 10), card('fi-2', 'question', 10), flash('fc-1-1'), card('fi-3', 'lesson', 10)],
        [card('fi-4', 'question', 10), flash('fc-1-2'), card('fi-5', 'lesson', 11), marker(), ...run(2, 1, 3)], 'fi-2');
    check('the next page of a long run of lessons stays in the order the server sent it',
        keys(nextPage) === 'fi-1 fi-2 fc-1-1 fi-3 fi-4 fc-1-2 fi-5 reviews-1 fc-1-3 fc-1-4', keys(nextPage));
    const recall = { key: 'recall-1', kind: 'recall', projectId: 1 };
    const recall2 = { key: 'recall-2', kind: 'recall', projectId: 1 };
    const round = ahead([recall, recall2, card('fi-1', 'lesson', 10), marker(), flash('fc-1-1')], [card('fi-2', 'lesson', 10)], 'recall-2');
    check('a recall round is not cut either: the part follows the lessons under it',
        keys(round) === 'recall-1 recall-2 fi-1 fi-2 reviews-1 fc-1-1', keys(round));
    // The round that opens a course's block, with no lesson under it yet
    // (the course's lessons were read; its next part is being written).
    const rr = (n) => ({ key: `recall-${n}`, kind: 'recall', projectId: 1, review: true });
    const bare = ahead([rr(1), rr(2), rr(3), marker(), ...run(2)], [card('fi-2', 'lesson', 10)], 'recall-2');
    check('a round with no lesson under it is not cut: the part goes after the round',
        keys(bare) === 'recall-1 recall-2 recall-3 fi-2 reviews-1 fc-1-1 fc-1-2', keys(bare));
    const offer = { key: 'lookback-1', kind: 'lookback', projectId: 1 };
    const headed = ahead([offer, rr(1), rr(2), marker(), ...run(2)], [card('fi-2', 'lesson', 10)], 'lookback-1');
    check('…nor the look-back offer that heads it',
        keys(headed) === 'lookback-1 recall-1 recall-2 fi-2 reviews-1 fc-1-1 fc-1-2', keys(headed));
    // One pull lands the next course's lesson in its slot right below the
    // screen and a part of the course just read: each stays in its own block.
    const across = [card('fi-1', 'lesson', 10), marker(), flash('fc-1-1'), standIn(20, 2), marker(2), flash('fc-2-1', 2)];
    const acrossWrites = { 20: { nodeId: 20, state: 'writing' } };
    const aslots = pullSlots(across, null, acrossWrites, []);
    const afresh = [card('fi-20', 'lesson', 20, 2), card('fi-2', 'lesson', 10)];
    const aplaced = placeCheckpoints(across, afresh, aslots.slots, aslots.replace);
    const amoved = deliverAhead(aplaced, unseenAfterMerge(afresh, across, aplaced, acrossWrites, {}), frontIn(across, aplaced, 'read-20'));
    check('a part of the course just read never lands inside the next course\'s block',
        keys(amoved) === 'fi-1 reviews-1 fc-1-1 fi-2 fi-20 reviews-2 fc-2-1', keys(amoved));
    const again = ahead([card('fi-1', 'lesson', 10), marker(), ...run(2), card('fi-2', 'lesson', 10), ...run(4, 1, 3)], [card('fi-3', 'lesson', 10)], 'fc-1-2');
    check('a part landing after an earlier one landed in the cards goes after it, not above it',
        keys(again) === 'fi-1 reviews-1 fc-1-1 fc-1-2 fi-2 fi-3 fc-1-3 fc-1-4 fc-1-5 fc-1-6', keys(again));
    // The slot just below the screen is replaced by its lesson: the front is
    // the card after it, and the same pull's other lesson still comes ahead.
    const waiting = [card('fi-1', 'lesson', 10), standIn(11), card('fi-12', 'lesson', 12), marker(), ...run(6)];
    const waitWrites = { 11: { nodeId: 11, state: 'writing' } };
    const wslots = pullSlots(waiting, null, waitWrites, []);
    const wplaced = placeCheckpoints(waiting, [card('fi-20', 'lesson', 11), card('fi-21', 'lesson', 13)], wslots.slots, wslots.replace);
    const wfront = typeof frontIn === 'function' ? frontIn(waiting, wplaced, 'read-11') : 'read-11';
    const wunseen = typeof unseenAfterMerge === 'function' ? unseenAfterMerge([card('fi-20', 'lesson', 11), card('fi-21', 'lesson', 13)], waiting, wplaced, waitWrites, {}) : new Set(['fi-20', 'fi-21']);
    const wmoved = deliverAhead(wplaced, wunseen, wfront);
    check('a slot replaced by its lesson right below the screen: the pull\'s next lesson still comes ahead of the cards',
        keys(wmoved) === 'fi-1 fi-20 fi-12 fi-21 reviews-1 fc-1-1 fc-1-2 fc-1-3 fc-1-4 fc-1-5 fc-1-6', keys(wmoved));
    // A topic the stream waited on is no longer written (closed, AI off): the
    // topics that waited under its slot are shown for the first time.
    const passed = [card('fi-1', 'lesson', 10), standIn(11), card('fi-12', 'lesson', 12), marker(), ...run(6)];
    const unhid = typeof unseenAfterMerge === 'function' ? unseenAfterMerge([], passed, passed, waitWrites, {}) : new Set();
    check('a wait that ends with no lesson shows the topics under it as new', unhid.has('fi-12'), [...unhid].join(' '));
    const unhidMoved = deliverAhead(passed, unhid, 'fc-1-4');
    check('…so they come ahead of the reader, not above them',
        keys(unhidMoved) === 'fi-1 read-11 reviews-1 fc-1-1 fc-1-2 fc-1-3 fi-12 fc-1-4 fc-1-5 fc-1-6', keys(unhidMoved));
    // One pull lands a passed slot's lesson and shows the topic it hid, with a
    // card between them: they keep the course's order.
    const split = [card('fi-1', 'lesson', 10), card('fi-2', 'question', 10), standIn(11), flash('fc-1-1'), card('fi-12', 'lesson', 12), marker(), flash('fc-1-2')];
    const splitWrites = { 11: { nodeId: 11, state: 'writing' } };
    const sslots = pullSlots(split, null, splitWrites, []);
    const sfresh = [card('fi-20', 'lesson', 11)];
    const splaced = placeCheckpoints(split, sfresh, sslots.slots, sslots.replace);
    const smoved = deliverAhead(splaced, unseenAfterMerge(sfresh, split, splaced, splitWrites, {}), frontIn(split, splaced, 'reviews-1'));
    check('a passed slot\'s lesson and the topic it hid come in the course\'s order',
        keys(smoved) === 'fi-1 fi-2 fc-1-1 fi-20 fi-12 reviews-1 fc-1-2', keys(smoved));
    // The reader at the end of what is loaded: no card below the screen, but a
    // feed page is open (null: none is, and nothing moves).
    const atEnd = typeof READER_AT_END === 'string' ? READER_AT_END : 'no-end-signal';
    const endSlot = [card('fi-1', 'lesson', 10), standIn(11), card('fi-12', 'lesson', 12), marker(), ...run(3)];
    const eslots = pullSlots(endSlot, null, splitWrites, []);
    const eplaced = placeCheckpoints(endSlot, sfresh, eslots.slots, eslots.replace);
    const emoved = deliverAhead(eplaced, unseenAfterMerge(sfresh, endSlot, eplaced, splitWrites, {}), frontIn(endSlot, eplaced, atEnd));
    check('a reader at the end of what is loaded: a passed slot\'s lesson and the topic it hid come after the last card',
        keys(emoved) === 'fi-1 reviews-1 fc-1-1 fc-1-2 fc-1-3 fi-20 fi-12', keys(emoved));
    const endUnhid = deliverAhead(passed, unhid, atEnd);
    check('…also when the wait ends with no lesson',
        keys(endUnhid) === 'fi-1 read-11 reviews-1 fc-1-1 fc-1-2 fc-1-3 fc-1-4 fc-1-5 fc-1-6 fi-12', keys(endUnhid));
    check('…and a part appended below them stays where it is',
        keys(ahead(screen, fresh, atEnd)) === 'fi-1 reviews-1 fc-1-1 fc-1-2 fc-1-3 fc-1-4 fc-1-5 fc-1-6 fc-1-7 fc-1-8 fc-1-9 fc-1-10 fi-2 checkpoint-10',
        keys(ahead(screen, fresh, atEnd)));
}

console.log('\n--- 6. a new course: the first lesson shows while the next ones are written ---');
{
    // A course just made: every topic stands in through its Overview, all
    // three are being written, and the page draws the first one as "Writing
    // the lesson" with the other two waiting under it (`streamWait`), so the
    // reader is at the end of what is drawn. Merged as the store merges a
    // pulled page (mergeFeedPage).
    const merge = (cards, fresh, writes, writesAfter, front, replaced = []) => {
        const s = pullSlots(cards, null, writes, replaced);
        const placed = placeCheckpoints(cards, fresh, s.slots, s.replace);
        const unshown = typeof streamWait === 'function' ? streamWait(cards, writes).hidden : new Set();
        return deliverAhead(placed, unseenAfterMerge(fresh, cards, placed, writes, writesAfter), frontIn(cards, placed, front), unshown);
    };
    const writing = (...ids) => Object.fromEntries(ids.map(id => [id, { nodeId: id, state: 'writing' }]));
    const atEnd = READER_AT_END;
    const fresh = [standIn(1), standIn(2), standIn(3)];
    const drawn = streamWait(fresh, writing(1, 2, 3));
    check('(the page draws topic 1 as "Writing the lesson", topics 2 and 3 wait under it)',
        [...drawn.slots.keys()].join(' ') === 'read-1' && [...drawn.hidden].join(' ') === 'read-2 read-3');
    const first = merge(fresh, [card('fi-2', 'lesson', 1), card('fi-3', 'question', 1)], writing(1, 2, 3), writing(2, 3), atEnd);
    check('topic 1\'s lesson lands where its slot was, before the topics that waited under it',
        keys(first) === 'fi-2 fi-3 read-2 read-3', keys(first));
    const now = streamWait(first, writing(2, 3));
    check('…so it is on screen, and topic 2 is the one drawn as "Writing the lesson", not topic 3',
        !now.hidden.has('fi-2') && [...now.slots.keys()].join(' ') === 'read-2' && [...now.hidden].join(' ') === 'read-3',
        `slots ${[...now.slots.keys()].join(' ')} hidden ${[...now.hidden].join(' ')}`);
    const second = merge(first, [card('fi-7', 'lesson', 2), card('fi-8', 'question', 2)], writing(2, 3), writing(3), atEnd, ['read-1']);
    check('topic 2\'s lesson then takes its own slot, and no Overview of a written topic is left',
        keys(second) === 'fi-2 fi-3 fi-7 fi-8 read-3', keys(second));
    // A drawn card between the waiting topics and the reader stops the walk
    // up to the screen; the topics still waiting must not stay above the
    // lesson, or the first of them is drawn as the slot that hides it.
    const lesson = [card('fi-2', 'lesson', 1), card('fi-3', 'question', 1)];
    const shows = (list, writes) => !streamWait(list, writes).hidden.has('fi-2') && list.some(c => c.key === 'fi-2');
    const ownCard = merge([...fresh, flash('fc-1')], lesson, writing(1, 2, 3), writing(2, 3), atEnd);
    check('with a card of the course below its topics, the lesson still shows, before the topics still written',
        shows(ownCard, writing(2, 3)) && keys(ownCard) === 'fc-1 fi-2 fi-3 read-2 read-3', keys(ownCard));
    const between = merge([standIn(1), flash('fc-b', 2), standIn(2), standIn(3)], lesson, writing(1, 2, 3), writing(2, 3), atEnd);
    check('…with another course\'s card between its topics', shows(between, writing(2, 3)), keys(between));
    const two = [standIn(1), standIn(2), standIn(3), standIn(11, 2), standIn(12, 2), standIn(13, 2)];
    const both = writing(1, 2, 3, 11, 12, 13);
    const after = { ...both }; delete after[1];
    const firstOfTwo = merge(two, lesson, both, after, atEnd);
    check('…with a second new course after it, and its topics keep their order',
        shows(firstOfTwo, after) && /fi-2 fi-3 read-2 read-3/.test(keys(firstOfTwo)) && /read-11 read-12 read-13/.test(keys(firstOfTwo)), keys(firstOfTwo));
}

console.log('\n--- the page and the store use them ---');
{
    const view = readFileSync(fileURLToPath(new URL('../src/components/feed/FeedView.tsx', import.meta.url)), 'utf8');
    const store = readFileSync(fileURLToPath(new URL('../src/store.ts', import.meta.url)), 'utf8');
    const api = readFileSync(fileURLToPath(new URL('../src/api.ts', import.meta.url)), 'utf8');
    check('the page tells the store which card is first below the screen', /setFeedReaderFront\(/.test(view) && /deliverAhead\(/.test(store));
    check('…and that the reader is at the end of what is loaded when none is', /return front \?\? \(cardRefs\.current\.size \? READER_AT_END : null\);/.test(view));
    check('a background pull asks for teaching only', /pullFeedUpdates[\s\S]{0,2500}?updates: true/.test(store) && /params\.set\('updates', '1'\)/.test(api));
    check('the page pulls when it comes back into view and when a topic closes',
        /visibilitychange/.test(view) && /checkpoint-[\s\S]{0,200}pullFeedUpdates\(\{ force: true \}\)/.test(view));
    check('the marker is drawn with what comes next', /case 'reviews'/.test(view) && /courseNext/.test(view));
    check('the store places a page with the write states it brings, from the front that survived the merge',
        /unseenAfterMerge\(fresh, saved\.cards, placed, state\.feedLessonWrites, writes\)/.test(store) && /frontIn\(saved\.cards, placed, readFeedFront\(\)\)/.test(store)
        && /mergeFeedPage\(state, fresh, writes\)[\s\S]{0,900}feedLessonWrites: writes/.test(store));
    check('…and tells it which cards waited undrawn before the merge, on both paths',
        (store.match(/deliverAhead\([^;]*?streamWait\((?:saved\.cards|state\.feedCards), state\.feedLessonWrites\)\.hidden\)/g) || []).length === 2);
    check('a lessons-end line still writing or failed asks again when AI settings change',
        /waitingOnWrite\.current = [^;]*courseNext[^;]*'writing'[^;]*'failed'/.test(view));
    check('Try again on the lessons-end line keeps naming the part', /retryCourseNext[\s\S]{0,900}state: 'writing', part: next\.part/.test(store));
    // A pull the server answered before it took a Try again may land after
    // "Writing" is shown: the retry count moves again once the server has
    // answered, on every Try again, so that pull's 'failed' is not taken.
    check('every Try again moves the retry count again once the server has taken it',
        (store.match(/await api\.retryLessonWrite\([\w.]+\);\s*lessonRetrySeq\+\+;/g) || []).length === 3);
    // Every page and pull asks each course's marker what comes next: its
    // statements are prepared once, not on every call.
    const gen = readFileSync(fileURLToPath(new URL('../server/feedGen.js', import.meta.url)), 'utf8');
    const feedSrc = readFileSync(fileURLToPath(new URL('../server/feed.js', import.meta.url)), 'utf8');
    const bodyOf = (text, name) => {
        const src = text.replace(/\r\n/g, '\n');
        const i = src.indexOf(`function ${name}(`);
        const e = i < 0 ? -1 : src.indexOf('\n}\n', i);
        return e < 0 ? '' : src.slice(i, e);
    };
    const stateBody = bodyOf(gen, 'nextLessonState');
    check('the lessons-end line\'s statements are prepared once, not on every page',
        /nextLessonStmts \?\?= \{/.test(stateBody) && !/db\.prepare\(/.test(stateBody.replace(/nextLessonStmts \?\?= \{[\s\S]*?\};/, ''))
        && /nextTopicStmt \?\?= db\.prepare\(/.test(feedSrc));
}

for (const res of held) res.destroy();
stub.close();
db.close();
rmSync(scratch, { recursive: true, force: true });
rmSync(bundleDir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
