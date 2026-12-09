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

const { ROLE_TOPIC } = await import(`${B}nodeRole.js`);
const { composeFeed } = await import(`${B}feed.js`);
const { getGateConfig } = await import(`${B}settingsStore.js`);
const { createApp } = await import(`${B}app.js`);
const gate = getGateConfig();

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().split('T')[0];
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
    page1 = composeFeed({ gate, projectId: waves, nextLessonOf: writingOf([w[0]]) });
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
    const page2 = composeFeed({ gate, projectId: waves, excludeKeys: new Set(ks), nextLessonOf: writingOf([w[0]]) });
    check('a later page sends no second marker', !keysOf(page2).some(k => k.startsWith('reviews-')), keysOf(page2).join(' '));
    check('…and still says what comes next for the marker on screen', page2.courseNext?.[waves]?.state === 'writing', JSON.stringify(page2.courseNext));
    const idle = composeFeed({ gate, projectId: waves, nextLessonOf: () => null });
    const next = idle.courseNext?.[waves];
    check('nothing being written: the next topic, with the day it is planned for',
        next?.state === 'later' && next.nodeId === w[1] && next.title === 'Wavelength' && typeof next.date === 'string' && next.date >= day(0),
        JSON.stringify(idle.courseNext));
    const failed = composeFeed({ gate, projectId: waves, nextLessonOf: (id) => (id === w[0] ? { nodeId: id, state: 'failed', reason: 'model not found' } : null) });
    check('a write that failed says so, with its reason', failed.courseNext?.[waves]?.state === 'failed' && failed.courseNext[waves].reason === 'model not found',
        JSON.stringify(failed.courseNext));
    const deck = mkCourse('Deck', 9, 'deck');
    cards(mkTopic(deck, 'Deck cards', 0), 5);
    const deckPage = composeFeed({ gate, projectId: deck, nextLessonOf: () => null });
    check('a course that teaches nothing gets no marker: its block is all cards anyway',
        !keysOf(deckPage).some(k => k.startsWith('reviews-')) && !(deck in (deckPage.courseNext ?? {})), keysOf(deckPage).join(' '));
    db.prepare("UPDATE projects SET status = 'paused' WHERE id = ?").run(deck);
}

console.log('\n--- 2. a background pull brings new teaching only ---');
{
    const heldKeys = new Set(keysOf(page1));
    const quiet = composeFeed({ gate, projectId: waves, excludeKeys: heldKeys, updates: true, nextLessonOf: writingOf([w[0]]) });
    check('nothing new written: the pull brings no cards', quiet.items.length === 0, keysOf(quiet).join(' '));
    check('…and the stream is not over: the cards still come as the reader scrolls', quiet.exhausted === false);
    const w0p2 = part(w[0], 2, 2);
    const landed = composeFeed({ gate, projectId: waves, excludeKeys: heldKeys, updates: true, nextLessonOf: () => null });
    check('a part written meanwhile comes, and nothing but teaching with it',
        keysOf(landed).includes(`fi-${w0p2}`) && landed.items.every(c => c.kind !== 'flashcard'), keysOf(landed).join(' '));
    const extend = composeFeed({ gate, projectId: waves, excludeKeys: heldKeys });
    check('a page asked for by scrolling still carries the cards', extend.items.some(c => c.kind === 'flashcard'), keysOf(extend).join(' '));
    const opening = composeFeed({ gate, projectId: waves, updates: true });
    check('a pull on an empty stream is an ordinary first page', opening.items.some(c => c.kind === 'flashcard'), keysOf(opening).join(' '));
    // Today, with a second course the page has not opened yet.
    const optics = mkCourse('Optics', 1);
    const o = mkTopic(optics, 'Lenses', 0);
    plan(o, 1);
    const o1 = part(o, 1, 1);
    const home = composeFeed({ gate, courses: [waves], excludeKeys: heldKeys, updates: true });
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
    const course = composeFeed({ gate, projectId: sound, lessonWriteOf: writingOf([s0]) });
    check('the course page serves its Overview in the lesson\'s place', keysOf(course).includes(`read-${s0}`), keysOf(course).join(' '));
    check('…and says its lesson is being written', course.lessonWrites?.[s0]?.state === 'writing', JSON.stringify(course.lessonWrites));
    // Its block first (the page is in it), or Waves' forty cards fill the page.
    const today = composeFeed({ gate, courses: [sound], lessonWriteOf: writingOf([s0]) });
    check('Today the same', keysOf(today).includes(`read-${s0}`) && today.lessonWrites?.[s0]?.state === 'writing',
        JSON.stringify({ items: keysOf(today), writes: today.lessonWrites }));
}

console.log('\n--- 4. a landed stand-in\'s course comes first ---');
{
    // The page holds Sound's stand-in and moved on to Waves' cards; Sound's
    // lesson lands. The next page must bring it, not fifteen of Waves' cards.
    const s0p1 = part(s0, 1, 2);
    const heldKeys = new Set([`read-${s0}`, ...keysOf(page1)]);
    const next = composeFeed({ gate, courses: [sound, waves], excludeKeys: heldKeys, lessonWriteOf: () => null });
    check('the lesson comes on the next page, ahead of the other course\'s cards',
        keysOf(next).indexOf(`fi-${s0p1}`) === 0, keysOf(next).join(' '));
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
const { deliverAhead, placeCheckpoints, pullSlots } = await import(pathToFileURL(out).href);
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
    const teachingAhead = ahead([card('fi-1', 'lesson', 10), card('fi-3', 'question', 10), ...run(3)], [card('fi-9', 'lesson', 13)], 'fi-3');
    check('teaching of this course still ahead of the reader: the new lesson follows it, before the cards',
        keys(teachingAhead) === 'fi-1 fi-3 fi-9 fc-1-1 fc-1-2 fc-1-3', keys(teachingAhead));
    const cardsOnly = ahead(screen, [flash('fc-1-99')], 'fc-1-6');
    check('a flashcard is never moved: cards come in the order the server sent them', keys(cardsOnly).endsWith('fc-1-10 fc-1-99'), keys(cardsOnly));
}

console.log('\n--- the page and the store use them ---');
{
    const view = readFileSync(fileURLToPath(new URL('../src/components/feed/FeedView.tsx', import.meta.url)), 'utf8');
    const store = readFileSync(fileURLToPath(new URL('../src/store.ts', import.meta.url)), 'utf8');
    const api = readFileSync(fileURLToPath(new URL('../src/api.ts', import.meta.url)), 'utf8');
    check('the page tells the store which card is first below the screen', /setFeedReaderFront\(/.test(view) && /deliverAhead\(/.test(store));
    check('a background pull asks for teaching only', /pullFeedUpdates[\s\S]{0,2500}?updates: true/.test(store) && /params\.set\('updates', '1'\)/.test(api));
    check('the page pulls when it comes back into view and when a topic closes',
        /visibilitychange/.test(view) && /checkpoint-[\s\S]{0,200}pullFeedUpdates\(\{ force: true \}\)/.test(view));
    check('the marker is drawn with what comes next', /case 'reviews'/.test(view) && /courseNext/.test(view));
}

for (const res of held) res.destroy();
stub.close();
db.close();
rmSync(scratch, { recursive: true, force: true });
rmSync(bundleDir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
