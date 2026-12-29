#!/usr/bin/env node
/**
 * tools/live-lesson-gates.mjs — a lesson written while its topic is open is shown.
 *
 * Run:  node tools/live-lesson-gates.mjs
 *
 * Study on a topic with no lesson yet serves the topic's Overview as a
 * stand-in (`read-N`), and once that is all there is, the topic's checkpoint
 * (`checkpoint-N`). The background writer stores the real lesson a few seconds
 * later and the open page pulls again, holding both keys. A held checkpoint
 * closes its chapter for later pages (chapter-end-gates), so the lesson was
 * never served: the page stayed on the Overview until a reload. A chapter that held only the stand-in was never
 * taught, so its real lessons still come; and on screen they go in BEFORE its
 * "End of topic", never under it.
 *
 * And while that first lesson is being written, the topic's page holds still:
 * the server says so (`lessonWrite`) and serves no checkpoint and no notice;
 * the page shows only "Writing the lesson". A write that fails says why, still
 * with no end under the Overview, and Try again starts the writer at once.
 *
 * Deterministic: a scratch database, no model, no network; the client half is
 * the shipped `src/utils/feedPlacement.ts`, bundled with esbuild.
 */
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'live-lesson-gates-'));
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

const db = (await import('../server/database.js')).default;
const { ROLE_TOPIC } = await import('../server/nodeRole.js');
const { composeFeed } = await import('../server/feed.js');
const { getGateConfig } = await import('../server/settingsStore.js');

if (db.name !== process.env.DB_PATH) {
    console.log(`refusing to run: the database is ${db.name}, not the scratch file`);
    process.exit(1);
}
const setting = (key, value) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
// AI on, as in the take: the lesson is on its way, so the Overview is a stand-in.
setting('ai_enabled', 'true');
setting('ai_model', 'gate-model');

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().split('T')[0];
const course = Number(db.prepare("INSERT INTO projects (name, position, start_date, deadline) VALUES ('Calculus', 0, ?, ?)").run(day(-10), day(300)).lastInsertRowid);
const mkTopic = (title, position) => Number(db.prepare(`
    INSERT INTO nodes (project_id, parent_id, title, position, role, scheduled_start, scheduled_end, description)
    VALUES (?, NULL, ?, ?, ?, ?, ?, 'Overview.')
`).run(course, title, position, ROLE_TOPIC, day(-5), day(-1)).lastInsertRowid);
const writePlan = (nodeId, parts) => db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, status) VALUES (?, 'plan', 0, ?, 'ready')")
    .run(nodeId, JSON.stringify({ parts: Array.from({ length: parts }, (_, i) => ({ title: `Part ${i + 1}` })) }));
const writeLesson = (nodeId, part, parts) => Number(db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, status, meta) VALUES (?, 'lesson', ?, 'Text.', 'ready', ?)")
    .run(nodeId, part * 2 - 1, JSON.stringify({ partIndex: part, partCount: parts })).lastInsertRowid);
const gate = getGateConfig();

// The open page: load, then pull with everything held until nothing comes —
// which is where the take's page sat for fifteen minutes.
const openPage = (nodeId) => {
    const held = new Set();
    for (let i = 0; i < 4; i++) {
        const items = composeFeed({ gate, nodeId, excludeKeys: held }).items;
        if (!items.length) break;
        for (const c of items) held.add(c.key);
    }
    return held;
};

console.log('\n--- the page holds the stand-in and the checkpoint ---');
const topic = mkTopic('The Maclaurin series', 0);
const held = openPage(topic);
check('the Overview stood in for the lesson', held.has(`read-${topic}`), JSON.stringify([...held]));
check('and the checkpoint closed it', held.has(`checkpoint-${topic}`), JSON.stringify([...held]));

console.log('\n--- the stand-in says when a model wrote it ---');
{
    // The Overview is the topic's text and its Material notes'; each row says
    // who wrote it (`generated_by`). A learner's own text carries no mark.
    const stamp = (model) => JSON.stringify({ provider: 'ollama', model });
    const readCard = (nodeId) => composeFeed({ gate, nodeId, excludeKeys: new Set() }).items.find(c => c.key === `read-${nodeId}`);
    const byModel = mkTopic('Taylor polynomials', 1);
    db.prepare('UPDATE nodes SET generated_by = ? WHERE id = ?').run(stamp('gate-writer:7b'), byModel);
    check('a model-written Overview names its model on the stand-in',
        JSON.stringify(readCard(byModel)?.writtenBy) === JSON.stringify({ model: 'gate-writer:7b' }), JSON.stringify(readCard(byModel)?.writtenBy));
    const typed = mkTopic('Radius of convergence', 2);
    check('control: an Overview the learner typed carries no mark', readCard(typed) && readCard(typed).writtenBy === undefined, JSON.stringify(readCard(typed)?.writtenBy));
    db.prepare("INSERT INTO nodes (project_id, parent_id, title, position, is_note, description, generated_by) VALUES (?, ?, 'Material', 0, 1, 'Model notes.', ?)")
        .run(course, typed, stamp('gate-notes:3b'));
    check('a model-written Material note in it marks the stand-in',
        JSON.stringify(readCard(typed)?.writtenBy) === JSON.stringify({ model: 'gate-notes:3b' }), JSON.stringify(readCard(typed)?.writtenBy));
    const closed = mkTopic('Remainder estimates', 3);
    db.prepare("UPDATE nodes SET generated_by = ?, status = 'completed', completed_at = ? WHERE id = ?").run(stamp('gate-writer:7b'), '2026-11-01T10:00:00.000Z', closed);
    const reopened = readCard(closed);
    check('…and so does the Overview a finished topic shows in place of a saved lesson',
        reopened && JSON.stringify(reopened.writtenBy) === JSON.stringify({ model: 'gate-writer:7b' }), JSON.stringify(reopened ?? null));
    // A blank stamp is no stamp; a bare model id (a question's own claim) names its model.
    const blank = mkTopic('Power series', 4);
    db.prepare("UPDATE nodes SET generated_by = '' WHERE id = ?").run(blank);
    check('a blank stamp marks nothing', readCard(blank) && readCard(blank).writtenBy === undefined, JSON.stringify(readCard(blank)?.writtenBy));
    const bare = mkTopic('Analytic functions', 5);
    db.prepare("UPDATE nodes SET generated_by = 'gate-bare:1b' WHERE id = ?").run(bare);
    check('a bare model id names that model', JSON.stringify(readCard(bare)?.writtenBy) === JSON.stringify({ model: 'gate-bare:1b' }), JSON.stringify(readCard(bare)?.writtenBy));
    db.prepare('DELETE FROM nodes WHERE id IN (?, ?, ?, ?, ?)').run(byModel, typed, closed, blank, bare);
}

console.log('\n--- the real lesson is written while the page is open ---');
writePlan(topic, 2);
const part1 = writeLesson(topic, 1, 2);
const pull1 = composeFeed({ gate, nodeId: topic, excludeKeys: held }).items.filter(c => c.nodeId === topic);
check('the next pull serves it', pull1.some(c => c.key === `fi-${part1}`), JSON.stringify(pull1.map(c => c.key)));
check('and no second checkpoint', !pull1.some(c => c.kind === 'checkpoint'), JSON.stringify(pull1.map(c => c.key)));
for (const c of pull1) held.add(c.key);
const part2 = writeLesson(topic, 2, 2);
const pull2 = composeFeed({ gate, nodeId: topic, excludeKeys: held }).items.filter(c => c.nodeId === topic);
check('the part written after it comes too', pull2.some(c => c.key === `fi-${part2}`), JSON.stringify(pull2.map(c => c.key)));
for (const c of pull2) held.add(c.key);
// Everything written is held now: the chapter closes again, or every later
// pull tops the bank up above "End of topic" (review of #161).
db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(topic, 'Bank', JSON.stringify(
    Array.from({ length: 12 }, (_, i) => ({ type: 'multiple_choice', question: `B${i}?`, options: ['a', 'b', 'c', 'd'], correct_answer: 'a' }))));
const pull3 = composeFeed({ gate, nodeId: topic, excludeKeys: held }).items.filter(c => c.nodeId === topic);
check('with every written card held, a later pull adds nothing', pull3.length === 0, JSON.stringify(pull3.map(c => c.key)));

console.log('\n--- on the course stream the chapter stays closed ---');
// There the learner has usually moved on past the checkpoint: a card put in
// before it would land above them, out of sight. It waits for the next load.
const elsewhere = mkTopic('Radius of convergence', 2);
const heldCourse = new Set([`read-${elsewhere}`, `checkpoint-${elsewhere}`]);
writePlan(elsewhere, 1);
writeLesson(elsewhere, 1, 1);
const coursePull = composeFeed({ gate, projectId: course, excludeKeys: heldCourse, limit: 40 }).items.filter(c => c.nodeId === elsewhere);
check('the course stream serves nothing more for it', coursePull.length === 0, JSON.stringify(coursePull.map(c => c.key)));

console.log('\n--- a chapter closed after real teaching stays closed ---');
// The chapter-end rule itself: held checkpoint, no stand-in held, more bank.
const taught = mkTopic('Remainders', 1);
writePlan(taught, 1);
writeLesson(taught, 1, 1);
db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(taught, 'Bank', JSON.stringify(
    Array.from({ length: 8 }, (_, i) => ({ type: 'multiple_choice', question: `Q${i}?`, options: ['a', 'b', 'c', 'd'], correct_answer: 'a' }))));
const page1 = composeFeed({ gate, nodeId: taught, limit: 4 }).items;
const heldTaught = new Set(page1.map(c => c.key));
check('page 1 ends the taught topic', heldTaught.has(`checkpoint-${taught}`), JSON.stringify(page1.map(c => c.key)));
check('it held no stand-in', !heldTaught.has(`read-${taught}`), JSON.stringify(page1.map(c => c.key)));
const later = composeFeed({ gate, nodeId: taught, excludeKeys: heldTaught }).items.filter(c => c.nodeId === taught);
check('a later page adds nothing to it', later.length === 0, JSON.stringify(later.map(c => c.key)));

console.log('\n--- Study on a topic whose lesson is being written: one stable page ---');
// Without a write state the page passes through four layouts in its first
// seconds: Overview + "That's all of this topic", then "End of topic" +
// "Writing more lessons · 0%", then the lesson landing under the Overview with
// the checkpoint pushed below it. While the writer is on the topic's first
// lesson the page is the Overview and the lesson's slot; nothing closes the
// chapter.
{
    const pending = mkTopic('Continuity on a closed interval', 3);
    const writing = { nodeId: pending, state: 'writing' };
    const first = composeFeed({ gate, nodeId: pending, lessonWrite: writing });
    const keysOf = (r) => r.items.map(c => c.key);
    check('page 1 is the Overview standing in', keysOf(first).includes(`read-${pending}`), JSON.stringify(keysOf(first)));
    check('page 1 serves no checkpoint', !first.items.some(c => c.kind === 'checkpoint'), JSON.stringify(keysOf(first)));
    check('the page is told the lesson is being written', first.lessonWrite?.nodeId === pending && first.lessonWrite?.state === 'writing',
        JSON.stringify(first.lessonWrite));
    check('no "being prepared" notice above it: the lesson\'s slot says it', !keysOf(first).includes('notice-ai'), JSON.stringify(keysOf(first)));
    const heldPending = new Set(keysOf(first));
    const pulls = [];
    for (let i = 0; i < 3; i++) {
        const r = composeFeed({ gate, nodeId: pending, excludeKeys: heldPending, lessonWrite: writing });
        pulls.push(...keysOf(r));
        for (const k of keysOf(r)) heldPending.add(k);
    }
    check('pulls while it is written serve no checkpoint either', !pulls.some(k => k.startsWith('checkpoint-')), JSON.stringify(pulls));
    // The writer stores the outline first: a reload then still opens on the
    // Overview, not on an empty topic.
    writePlan(pending, 2);
    const reload = composeFeed({ gate, nodeId: pending, lessonWrite: writing });
    check('with only the outline written, a reload still opens on the Overview', keysOf(reload).includes(`read-${pending}`), JSON.stringify(keysOf(reload)));
    check('…and no checkpoint', !reload.items.some(c => c.kind === 'checkpoint'), JSON.stringify(keysOf(reload)));
    // The write fails: the page says why and offers Try again; the Overview is
    // a summary, not the lesson, so the chapter does not end on it.
    const failed = { nodeId: pending, state: 'failed', reason: 'model not found' };
    const afterFail = composeFeed({ gate, nodeId: pending, excludeKeys: heldPending, lessonWrite: failed });
    check('a failed write does not end the chapter on the Overview', !afterFail.items.some(c => c.kind === 'checkpoint'), JSON.stringify(keysOf(afterFail)));
    check('…and carries the reason to the page', afterFail.lessonWrite?.state === 'failed' && afterFail.lessonWrite?.reason === 'model not found',
        JSON.stringify(afterFail.lessonWrite));
    // A state for a topic that is not the one on the page changes nothing.
    const other = composeFeed({ gate, nodeId: taught, lessonWrite: { nodeId: pending, state: 'writing' } });
    const plain = composeFeed({ gate, nodeId: taught });
    // Bank cards by kind: each page draws its own random few.
    const shape = (r) => r.items.map(c => (c.key.startsWith('savedq-') ? 'savedq' : c.key));
    check('a topic whose lesson exists is served exactly as before',
        JSON.stringify(shape(other)) === JSON.stringify(shape(plain)) && other.lessonWrite == null,
        `${JSON.stringify(keysOf(other))} vs ${JSON.stringify(keysOf(plain))}`);
}

// --- client: where a pulled card lands on screen -----------------------------
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const cache = fileURLToPath(new URL('../node_modules/.cache', import.meta.url));
mkdirSync(cache, { recursive: true });
const bundleDir = mkdtempSync(join(cache, 'live-lesson-gates-'));
const out = join(bundleDir, 'feedPlacement.mjs');
await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/utils/feedPlacement.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
});
const { placeCheckpoints } = await import(pathToFileURL(out).href);
const keys = (cards) => cards.map(c => c.key).join(' ');
const card = (key, kind, nodeId) => ({ key, kind, nodeId });
const flash = (key, nodeId) => ({ key, kind: 'flashcard', card: { node_id: nodeId } });

console.log('\n--- on screen, a new lesson goes in before its End of topic ---');
{
    const screen = [card('notice-ai', 'notice'), card('read-1', 'lesson', 1), card('checkpoint-1', 'checkpoint', 1), card('read-2', 'lesson', 2)];
    const merged = placeCheckpoints(screen, [card('fi-7', 'lesson', 1), card('fi-8', 'question', 1), card('fi-9', 'lesson', 2)]);
    check('lesson and question before checkpoint-1, in order; topic 2 appended',
        keys(merged) === 'notice-ai read-1 fi-7 fi-8 checkpoint-1 read-2 fi-9', keys(merged));
    const nothingUnder = merged.findIndex(c => c.key === 'checkpoint-1');
    check('no card of topic 1 under its End of topic',
        !merged.slice(nothingUnder + 1).some(c => c.kind !== 'flashcard' && c.nodeId === 1), keys(merged));
}

console.log('\n--- a checkpoint pulled with its topic\'s cards keeps the page\'s order ---');
{
    // The stand-in held, then lesson + new cards + checkpoint in ONE pull: the
    // checkpoint went after the held stand-in, above the lesson it closes.
    const merged = placeCheckpoints([card('read-1', 'lesson', 1)],
        [card('fi-7', 'lesson', 1), flash('fcnew-3', 1), card('checkpoint-1', 'checkpoint', 1)]);
    check('read-1 fi-7 fcnew-3 checkpoint-1', keys(merged) === 'read-1 fi-7 fcnew-3 checkpoint-1', keys(merged));
}

console.log('\n--- what was already right stays right ---');
{
    // A checkpoint pulled alone still goes straight after its topic's last card.
    const merged = placeCheckpoints([card('fi-1', 'lesson', 1), card('fi-2', 'lesson', 2)], [card('checkpoint-1', 'checkpoint', 1)]);
    check('a lone checkpoint closes its topic in place', keys(merged) === 'fi-1 checkpoint-1 fi-2', keys(merged));
    const fresh = placeCheckpoints([card('fi-1', 'lesson', 1)], [card('checkpoint-9', 'checkpoint', 9), card('fi-3', 'lesson', 3)]);
    check('cards of topics not on screen are appended in order', keys(fresh) === 'fi-1 checkpoint-9 fi-3', keys(fresh));
    // A topic's flashcard pulled with its checkpoint: the checkpoint still
    // closes the topic in place, not below the next topic (review of #161).
    const withCard = placeCheckpoints([card('fi-1', 'lesson', 1), card('fi-2', 'lesson', 2)], [flash('fcnew-5', 1), card('checkpoint-1', 'checkpoint', 1)]);
    check('a flashcard in the pull does not push the checkpoint past topic 2', keys(withCard) === 'fi-1 checkpoint-1 fi-2 fcnew-5', keys(withCard));
}

console.log('\n--- a checkpoint never lands inside the review round ---');
{
    // Topic 4 is still open and faded, so its recall card opens the stream in
    // the round; the topic's checkpoint pulled later closes its chapter (or
    // goes to the end), never in between the round's cards.
    const recall = (key, nodeId) => ({ key, kind: 'recall', review: true, nodeId });
    const screen = [recall('recall-4-1-0', 4), recall('recall-5-2-0', 5), card('fi-1', 'lesson', 1)];
    const merged = placeCheckpoints(screen, [card('checkpoint-4', 'checkpoint', 4)]);
    check('the round stays whole, the checkpoint goes after it',
        keys(merged) === 'recall-4-1-0 recall-5-2-0 fi-1 checkpoint-4', keys(merged));
    const withChapter = placeCheckpoints([...screen, card('fi-4', 'lesson', 4), card('fi-2', 'lesson', 2)], [card('checkpoint-4', 'checkpoint', 4)]);
    check('with its chapter on screen it closes that chapter',
        keys(withChapter) === 'recall-4-1-0 recall-5-2-0 fi-1 fi-4 checkpoint-4 fi-2', keys(withChapter));
}

console.log('\n--- while its lesson is written (or failed to be) the page shows only that, and the lesson takes its place ---');
{
    const { lessonPending, pulledLessonWrite } = await import(pathToFileURL(out).href);
    const overview = { ...card('read-1', 'lesson', 1), degraded: true };
    const writing = { nodeId: 1, state: 'writing' };
    const failed = { nodeId: 1, state: 'failed', reason: 'model not found' };
    const screen = [card('notice-ai', 'notice'), overview];
    check('while it is written the page shows only that (no junction, no "Writing more lessons" line)',
        lessonPending?.(screen, writing) === true);
    check('a failed write is shown in the stream\'s place (why, and Try again), not as its end',
        lessonPending?.(screen, failed) === true
        && lessonPending?.(placeCheckpoints([overview], [card('checkpoint-1', 'checkpoint', 1)], 1), failed) === true);
    // A topic with no Overview gets no stand-in card at all: the same wait,
    // never "Nothing to study here yet" over a write that failed.
    check('a topic with no Overview waits the same way', lessonPending?.([], writing) === true && lessonPending?.([], failed) === true);
    check('no state, nothing pending', lessonPending?.(screen, null) === false);
    // A flashcard of the topic served after the Overview: the lesson still
    // lands with the topic's chapter, not appended under it as a new chapter.
    const withCard = [overview, flash('fc-3', 1)];
    const landed = placeCheckpoints(withCard, [card('fi-7', 'lesson', 1), card('fi-8', 'question', 1)], 1);
    check('the lesson and its question go with the topic\'s chapter', keys(landed) === 'read-1 fi-7 fi-8 fc-3', keys(landed));
    check('a lesson on screen ends the wait, even before the state says so', lessonPending?.(landed, writing) === false);
    // While it was written the page showed only "Writing the lesson": the
    // Overview standing in for it was never on screen, so the lesson replaces
    // it, as a reload would serve the topic.
    const replaced = placeCheckpoints(withCard, [card('fi-7', 'lesson', 1), card('fi-8', 'question', 1)], 1, true);
    check('a lesson that ends "Writing the lesson" replaces the unseen stand-in', keys(replaced) === 'fi-7 fi-8 fc-3', keys(replaced));
    const notYet = placeCheckpoints(withCard, [card('fi-8', 'question', 1)], 1, true);
    check('…but only once a lesson came, never for a lone question', keys(notYet) === 'read-1 fi-8 fc-3', keys(notYet));
    // A recall card carries its topic's id but is drawn on its own, outside the
    // chapter: the lesson goes after the chapter's cards, not after it.
    const landedPastRecall = placeCheckpoints([overview, card('recall-1', 'recall', 1)], [card('fi-7', 'lesson', 1)], 1);
    check('the lesson goes after the chapter\'s cards, never after a recall card drawn alone', keys(landedPastRecall) === 'read-1 fi-7 recall-1', keys(landedPastRecall));
    // A page composed before Try again still says `failed`; arriving after the
    // press it must not put the failure back over "Writing the lesson".
    check('a page asked for before Try again cannot undo it', pulledLessonWrite?.(failed, writing, true) === writing);
    check('…while one asked for after it reports a new failure', pulledLessonWrite?.(failed, writing, false) === failed
        && pulledLessonWrite?.(null, writing, true) === null && pulledLessonWrite?.(undefined, failed, false) === null);

    // Which way on the failed page leads: the real `lessonFailureFacts` +
    // `failureFix` + `plainCause`, as LessonPending.tsx calls them.
    const causeSrc = (await esbuild.build({
        entryPoints: [fileURLToPath(new URL('../src/utils/failureCause.ts', import.meta.url))],
        bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'silent',
        plugins: [{ name: 'k-only', setup(b) {
            b.onResolve({ filter: /[\\/]i18n$/ }, a => ({ path: a.path, namespace: 'k' }));
            b.onLoad({ filter: /.*/, namespace: 'k' }, () => ({ contents: 'export const k = (s) => s;', loader: 'js' }));
        } }],
    })).outputFiles[0].text;
    const { lessonFailureFacts, plainCause, failureFix } = await import(`data:text/javascript;base64,${Buffer.from(causeSrc).toString('base64')}`);
    const unknownModel = { nodeId: 1, state: 'failed', reason: "model 'x' not found", httpStatus: 404, model: 'x' };
    const emptyReply = { nodeId: 1, state: 'failed', reason: 'Model "x" returned no answer. The endpoint reported no reason.', emptyReply: true, model: 'x' };
    const badShape = { nodeId: 1, state: 'failed', reason: 'Unexpected token } in JSON at position 4' };
    check('an unknown model leads with Set up AI, and keeps its id out of the sentence', failureFix(lessonFailureFacts(unknownModel)) === 'settings'
        && /model wasn't found/.test(plainCause(lessonFailureFacts(unknownModel))?.messageKey || '') && !plainCause(lessonFailureFacts(unknownModel))?.params);
    const noCredit = { nodeId: 1, state: 'failed', reason: 'Chat request failed (402): {"error":{"message":"Insufficient credits"}}', httpStatus: 402, endpoint: 'https://openrouter.ai/api/v1' };
    check('an empty account leads with Add credits, and no model chosen with Set up AI', failureFix(lessonFailureFacts(noCredit)) === 'credit'
        && failureFix(lessonFailureFacts({ nodeId: 1, state: 'failed', reason: 'x', final: true, noModel: true })) === 'settings');
    check('a pause has nothing to press, and a final refusal without a sentence can be tried again',
        failureFix(lessonFailureFacts({ nodeId: 1, state: 'failed', reason: 'AI is paused.', final: true, messageKey: 'AI is paused.' })) === 'wait'
        && failureFix(lessonFailureFacts({ nodeId: 1, state: 'failed', reason: 'The model this work must run on is not on the list now.', final: true })) === 'again');
    check('a lesson that only waits for the yes to the model keeps its press', failureFix(lessonFailureFacts({ nodeId: 1, state: 'failed', reason: 'Say yes first.', final: true, messageKey: 'Say yes first.', modelPermission: true })) === 'again');
    const ended = { nodeId: 1, state: 'failed', reason: 'The ChatGPT sign-in has ended. Sign in again under Settings → AI & Models.' };
    check('a sign-in that ended leads to Settings', failureFix(lessonFailureFacts(ended)) === 'settings');
    // As the ChatGPT connection really sends them: a refusal with a status, which must not be read as a key or as credit.
    const { createChatgptFetch, planErrorOf } = await import('../server/chatgptWire.js');
    const { aiSentence } = await import('../server/clientError.js');
    const lost = await createChatgptFetch({ accessToken: async () => { throw new Error(ended.reason); } })('https://api.openai.com/v1/models');
    const used = planErrorOf('subscription_sharing_usage_limit_exceeded');
    const barred = planErrorOf('subscription_sharing_user_not_eligible');
    for (const [what, status, body, words, fix] of [
        ['a ChatGPT sign-in that ended', lost.status, await lost.text(), /^The ChatGPT sign-in has ended/, 'settings'],
        ['a ChatGPT plan used up', used.status, JSON.stringify({ error: { message: used.message } }), /^Your ChatGPT plan's limit/, 'again'],
        ['a ChatGPT account without a plan to share', barred.status, JSON.stringify({ error: { message: barred.message } }), /^This ChatGPT account cannot use its plan/, 'settings'],
    ]) {
        const facts = lessonFailureFacts({ nodeId: 1, state: 'failed', reason: `Chat request failed (${status}): ${body}`, httpStatus: status });
        const [there, here] = [aiSentence({ httpStatus: status, responseBody: body })?.messageKey, plainCause(facts)?.messageKey];
        check(`${what} is said as that, on both sides, and leads to ${fix === 'again' ? 'Try again: it lifts with time' : 'Settings'}`, words.test(there || '') && there === here && failureFix(facts) === fix, `${there} / ${here}`);
    }
    check('an empty reply leads with Try again and is said in words', failureFix(lessonFailureFacts(emptyReply)) === 'again'
        && /empty reply/.test(plainCause(lessonFailureFacts(emptyReply))?.messageKey || ''));
    check('a reply out of shape says what to do, and points at no raw reply',
        /^The AI's answer could not be used\. Try again/.test(plainCause(lessonFailureFacts(badShape))?.messageKey || ''));
    // Nothing answered: the thing to check, by where the model runs.
    const nobody = (endpoint) => { const c = plainCause({ message: 'fetch failed', endpoint }); return `${c?.messageKey}|${c?.params?.who ?? ''}`; };
    check('an address that does not answer is named, and a model app on this computer is to be opened',
        /^The AI model app on this computer isn't running/.test(nobody('http://127.0.0.1:11434')) && /^Can't reach \{\{who\}\}.*\|api\.example\.com$/.test(nobody('https://api.example.com/v1'))
        && /^Can't reach your AI model/.test(nobody(null)), [nobody('http://127.0.0.1:11434'), nobody('https://api.example.com/v1'), nobody(null)].join(' / '));
    // Every fact the writer records reaches the words and the order of the buttons.
    const refused = { nodeId: 1, state: 'failed', reason: 'rate limited', httpStatus: 429, attempts: 3 };
    const looped = { nodeId: 1, state: 'failed', reason: 'stopped', looped: true };
    const declined = lessonFailureFacts({ ...emptyReply, finishReason: 'content_filter', reasoningTokens: 40 });
    check('a request the model declined says that, and leads to the model settings', failureFix(declined) === 'settings'
        && /declined/.test(plainCause(declined)?.messageKey || ''));
    const thought = { nodeId: 1, state: 'failed', reason: 'no answer', emptyReply: true, reasoningTokens: 800 };
    const thoughtChars = { nodeId: 1, state: 'failed', reason: 'no answer', emptyReply: true, thinkingChars: 900 };
    check('a rate limit that kept refusing says to wait minutes, one met once a moment',
        /few minutes/.test(plainCause(lessonFailureFacts(refused))?.messageKey || '')
        && /a moment/.test(plainCause(lessonFailureFacts({ ...refused, attempts: 1 }))?.messageKey || ''));
    check('a model that went round in circles is said so, and Try again may help',
        /round in circles/.test(plainCause(lessonFailureFacts(looped))?.messageKey || '') && failureFix(lessonFailureFacts(looped)) === 'again');
    const thoughtTooLong = { message: 'The operation was aborted due to timeout', produced: { thinkingChars: 900, contentChars: 0 } };
    check('a model that only thought leads to the settings its sentence names, not to the same run again',
        [lessonFailureFacts(thought), lessonFailureFacts(thoughtChars), thoughtTooLong].every((f) =>
            /less thinking/.test(plainCause(f)?.messageKey || '') && failureFix(f) === 'settings')
        && failureFix({ message: 'The operation was aborted due to timeout' }) === 'again');
    check('an empty reply after reasoning says the model spent it thinking (tokens, or characters)',
        /whole reply on thinking/.test(plainCause(lessonFailureFacts(thought))?.messageKey || '')
        && /whole reply on thinking/.test(plainCause(lessonFailureFacts(thoughtChars))?.messageKey || ''));

    // Source checks only: the behaviour is in the functions above; these pin
    // that the page and the store are wired to them, and the Edge walk shows
    // it drawn and pressed.
    const { readFileSync } = await import('node:fs');
    const view = readFileSync(fileURLToPath(new URL('../src/components/feed/FeedView.tsx', import.meta.url)), 'utf8');
    check('FeedView shows only "Writing the lesson", or the failure with Try again, while it is pending',
        /lessonPending\(feedCards, lessonWrite\)/.test(view)
        && /if \(pending\) \{[\s\S]{0,300}lessonWrite\?\.state === 'failed'\s*\?\s*<LessonWriteFailed[^>]*onRetry=\{retryLessonWrite\}[\s\S]{0,80}:\s*<LessonBeingWritten/.test(view));
    const pageSrc = readFileSync(fileURLToPath(new URL('../src/components/feed/LessonPending.tsx', import.meta.url)), 'utf8');
    check('the failed page reads those facts, and fills the one button they point at',
        /const facts = lessonFailureFacts\(write\)/.test(pageSrc) && /failureReason\(facts, t\)/.test(pageSrc)
        && /const fix = failureFix\(facts\)/.test(pageSrc) && /if \(fix === 'wait'\) return null/.test(pageSrc)
        && /filled && fix === 'again' \? 'primary' : 'neutral'/.test(pageSrc) && /\{creditUrl && <ButtonLink/.test(pageSrc) && /\{fix === 'settings' && <Button/.test(pageSrc));
    const storeSrc = readFileSync(fileURLToPath(new URL('../src/store.ts', import.meta.url)), 'utf8');
    check('the pull replaces the stand-in only when the page was showing "Writing the lesson"',
        /const saved = placeSaved\(state\.feedCards, fresh\);\s*const \{ slots, replace \} = pullSlots\(saved\.cards, state\.feedLessonWrite, state\.feedLessonWrites, state\.feedReplacedKeys\);\s*const placed = placeCheckpoints\(saved\.cards, saved\.rest, slots, replace\)/.test(storeSrc)
        && /if \(write\) return \{ slots: \[write\.nodeId\], replace: lessonPending\(cards, write\) \? \[write\.nodeId\] : \[\] \};/
            .test(readFileSync(fileURLToPath(new URL('../src/utils/feedPlacement.ts', import.meta.url)), 'utf8')));
    const retrySrc = storeSrc.slice(storeSrc.indexOf('retryLessonWrite: async'), storeSrc.indexOf('repairFeedVisual:', storeSrc.indexOf('retryLessonWrite: async')));
    check('Try again shows "Writing the lesson" from the answer, on the same topic only',
        /lessonRetrySeq\+\+;[\s\S]{0,80}api\.retryLessonWrite\(write\.nodeId\)/.test(retrySrc)
        && /if \(get\(\)\.feedLessonWrite\?\.nodeId !== write\.nodeId\) return;\s*set\(\{ feedLessonWrite: res\.lessonWrite \}\)/.test(retrySrc));
    check('every pull drops a failure composed before the press: the next page, new teaching, and the page of a computer that is back',
        (storeSrc.match(/const retrySeq = lessonRetrySeq;/g) || []).length === 4
        && (storeSrc.match(/feedLessonWrite: pulledLessonWrite\(res\.lessonWrite, state\.feedLessonWrite, retrySeq !== lessonRetrySeq\)/g) || []).length === 3);
    // Opening another topic: the one left behind may not keep its state under
    // the new header (its Try again would ask for the topic left behind), and
    // a reload of the same topic drops a failure composed before the press.
    const loadSrc = storeSrc.slice(storeSrc.indexOf('loadFeed: async'), storeSrc.indexOf('extendFeed: async'));
    check('a load for another topic clears the lesson state at once; a reload of the same one drops a stale failure',
        /const sameScope = scopeKey\(get\(\)\.feedScope\) === scopeKey\(scope\);/.test(loadSrc)
        // (a new load also clears the last load's failure: `feedLoadError`, and
        // each course's next-lesson state: `feedCourseNext`)
        && /: \{ feedLoading: true, (?:feedLoadError: null, )?feedScope: scope, feedLessonWrite: null, feedLessonWrites: \{\}, feedCourseNext: \{\}, feedTopicCards: null, feedReplacedKeys: \[\] \}\);/.test(loadSrc)
        && /feedLessonWrite: sameScope\s*\?\s*pulledLessonWrite\(res\.lessonWrite, get\(\)\.feedLessonWrite, retrySeq !== lessonRetrySeq\)\s*:\s*res\.lessonWrite \?\? null/.test(loadSrc));
    // The store's two pulls are the ones the replay below stands in for.
    check('both pulls send the replaced stand-in as held, and the merge records it',
        (storeSrc.match(/const exclude = heldKeys\(get\(\)\.feedCards, get\(\)\.feedReplacedKeys\);/g) || []).length === 2
        && /feedReplacedKeys: \[\.\.\.state\.feedReplacedKeys, \.\.\.replacedKeys\(saved\.cards, placed\)\]/.test(storeSrc)
        && /feedReplacedKeys: \[\]/.test(storeSrc.slice(storeSrc.indexOf('loadFeed: async'), storeSrc.indexOf('extendFeed: async'))));
}

console.log('\n--- a page that showed "Writing the lesson" still gets what is written after its lesson ---');
{
    // A page whose lesson replaced the unseen Overview must still send that
    // Overview's `read-N` as held: the server reopens a chapter that closed
    // over a stand-in only when it reads `read-N` among the held keys, so a
    // page that stopped sending it got End of topic on the next pull and
    // never the question written after the lesson. The real composeFeed and
    // the shipped client merge, pull by pull.
    const { heldKeys, replacedKeys, lessonPending } = await import(pathToFileURL(out).href);
    const t = mkTopic('Flat functions', 11);
    let write = { nodeId: t, state: 'writing' };
    let cards = composeFeed({ gate, nodeId: t, lessonWrite: write }).items;
    let replaced = [];
    const pull = () => {
        const exclude = new Set(heldKeys(cards, replaced));
        const r = composeFeed({ gate, nodeId: t, excludeKeys: exclude, lessonWrite: lessonWriteState(t) });
        const fresh = r.items.filter(c => !exclude.has(c.key));
        const placed = fresh.length ? placeCheckpoints(cards, fresh, write?.nodeId ?? null, lessonPending(cards, write)) : cards;
        replaced = [...replaced, ...replacedKeys(cards, placed)];
        cards = placed;
        write = r.lessonWrite ?? null;
        return fresh.map(c => c.key);
    };
    // The server's own state for the topic, as the route would pass it: written
    // once a lesson exists.
    function lessonWriteState(nodeId) {
        return db.prepare("SELECT 1 FROM feed_items WHERE node_id = ? AND kind = 'lesson'").get(nodeId) ? null : { nodeId, state: 'writing' };
    }
    check('the page opens on "Writing the lesson"', lessonPending(cards, write) === true, keys(cards));
    writePlan(t, 1);
    const lesson = writeLesson(t, 1, 1);
    pull();
    check('the lesson lands in place of the unseen Overview', keys(cards).startsWith(`fi-${lesson}`) && !cards.some(c => c.key === `read-${t}`), keys(cards));
    for (let i = 0; i < 3 && !cards.some(c => c.key === `checkpoint-${t}`); i++) pull();
    check('nothing else written yet: the chapter ends under the lesson', cards.some(c => c.key === `checkpoint-${t}`), keys(cards));
    const question = Number(db.prepare("INSERT INTO feed_items (node_id, kind, seq, status, content, meta) VALUES (?, 'question', 2, 'ready', ?, '{}')")
        .run(t, JSON.stringify({ type: 'multiple_choice', question: 'Which?', options: ['a', 'b', 'c', 'd'], correct_answer: 'a' })).lastInsertRowid);
    const got = pull();
    check('the question written after it still comes', got.includes(`fi-${question}`), JSON.stringify({ got, held: heldKeys(cards, replaced) }));
    check('…in before the End of topic', keys(cards).indexOf(`fi-${question}`) < keys(cards).indexOf(`checkpoint-${t}`), keys(cards));
    check('…and once held, a later pull adds nothing', pull().length === 0, keys(cards));
}

console.log('\n--- the signal that a lesson landed is never thrown away ---');
{
    // Measured on the pre-fix build: the page pulled at :15 on the
    // generator's previous tick, the lesson was written at :16, and both later
    // ticks fell inside the 4 s window and were dropped: no pull, no lesson.
    const { pullGate } = await import(pathToFileURL(out).href);
    let t = 0;
    const timers = [];
    const clock = { now: () => t, later: (fn, ms) => timers.push({ at: t + ms, fn }) };
    const pulls = [];
    const admit = pullGate(4000, clock);
    // The retry re-reads whether a page is in flight, as the store does.
    let busyUntil = -1;
    const signal = (opts = {}) => { if (admit({ ...opts, busy: t < busyUntil }, () => signal(opts))) pulls.push(t); };
    const runTimersUntil = (end) => {
        for (;;) {
            timers.sort((a, b) => a.at - b.at);
            if (!timers.length || timers[0].at > end) break;
            const next = timers.shift();
            t = next.at;
            next.fn();
        }
        t = end;
    };
    t = 15000; signal();
    t = 16000; signal();
    t = 17500; signal();
    runTimersUntil(30000);
    check('a pull, then ONE trailing pull at the end of the window',
        JSON.stringify(pulls) === JSON.stringify([15000, 19000]), JSON.stringify(pulls));
    pulls.length = 0;
    t = 40000; busyUntil = 41000; signal();
    runTimersUntil(50000);
    check('a signal while a page is in flight pulls after it', JSON.stringify(pulls) === JSON.stringify([44000]), JSON.stringify(pulls));
    const { readFileSync } = await import('node:fs');
    const store = readFileSync(fileURLToPath(new URL('../src/store.ts', import.meta.url)), 'utf8');
    const from = store.indexOf('pullFeedUpdates: async');
    const body = store.slice(from, store.indexOf('repairFeedVisual:', from));
    check('pullFeedUpdates goes through the gate and has no bare throttle return',
        body.includes('admitFeedPull(') && !/FEED_PULL_MIN_MS\)\s*return/.test(body) && !/if \(get\(\)\.feedLoading\) return;/.test(body),
        body.slice(0, 200));
    // A failed burst's task stays listed for minutes, and it is the OLDEST
    // 'feed' task: a signal read from it alone never changed while the retry
    // wrote the lesson, so the page never pulled.
    const { feedGenSignal } = await import(pathToFileURL(out).href);
    const task = (id, status, percent, message) => ({ id, kind: 'feed', status, progress: { percent, message } });
    const before = feedGenSignal?.([task('a', 'error', 10, 'outline'), task('b', 'running', 20, 'lesson 1')]);
    const after = feedGenSignal?.([task('a', 'error', 10, 'outline'), task('b', 'running', 99, 'question 1')]);
    check('the pull signal moves with the newest burst, not a failed one left in the list', !!before && before !== after, `${before} → ${after}`);
    check('…and a failure is still a signal (held from before, not new)',feedGenSignal?.([task('b', 'running', 20, 'lesson 1')]) !== feedGenSignal?.([task('b', 'error', 20, 'lesson 1')]));
}

console.log('\n--- the route: Study asks for the lesson, and says whether it is being written ---');
{
    // A stand-in model server on this machine. It HOLDS every request (the
    // writer is "on it"), then refuses them all, as a missing model does.
    const { createServer } = await import('node:http');
    const heldRes = [];
    let refuse = false;
    const refuseNow = (res) => { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: "model 'gate-model' not found" })); };
    let asked = 0;
    // What each request asked about: the prompt names the topic's title.
    const prompts = [];
    const stub = createServer((req, res) => {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => { prompts.push(body); asked++; if (refuse) refuseNow(res); else heldRes.push(res); });
    });
    await new Promise(r => stub.listen(0, '127.0.0.1', r));
    setting('ai_ollama_url', `http://127.0.0.1:${stub.address().port}`);
    // No other topic may be in the writer's way: only the one Study opens.
    db.prepare('UPDATE nodes SET completed_at = CURRENT_TIMESTAMP WHERE project_id = ?').run(course);
    const route = mkTopic('Uniform convergence', 9);
    const { createApp } = await import('../server/app.js');
    const appServer = createServer(createApp());
    await new Promise(r => appServer.listen(0, '127.0.0.1', r));
    const feed = async (exclude = []) => (await fetch(`http://127.0.0.1:${appServer.address().port}/api/feed?nodeId=${route}&exclude=${encodeURIComponent(exclude.join(','))}`)).json();
    const p1 = await feed();
    const k1 = (p1.items || []).map(c => c.key);
    check('the first page already knows the lesson is being written', p1.lessonWrite?.nodeId === route && p1.lessonWrite?.state === 'writing',
        JSON.stringify(p1.lessonWrite ?? p1.error));
    check('…serves the Overview and no checkpoint', k1.includes(`read-${route}`) && !k1.some(k => k.startsWith('checkpoint-')), JSON.stringify(k1));
    const until = async (cond, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await cond()) return true; await new Promise(r => setTimeout(r, 100)); } return false; };
    check('the writer is on it (the model was asked)', await until(() => heldRes.length > 0), `held ${heldRes.length}`);
    const p2 = await feed(k1);
    check('a pull meanwhile adds no checkpoint', !(p2.items || []).some(c => c.kind === 'checkpoint') && p2.lessonWrite?.state === 'writing',
        JSON.stringify({ keys: (p2.items || []).map(c => c.key), lessonWrite: p2.lessonWrite }));
    refuse = true;
    for (const res of heldRes.splice(0)) refuseNow(res);
    let p3 = null;
    await until(async () => { p3 = await feed(k1); return p3.lessonWrite?.state === 'failed'; });
    check('the write fails: the page is told why', p3?.lessonWrite?.state === 'failed' && /not found/.test(p3?.lessonWrite?.reason || ''),
        JSON.stringify(p3?.lessonWrite));
    check('…with what plainCause needs to say it in plain words', p3?.lessonWrite?.httpStatus === 404, JSON.stringify(p3?.lessonWrite));
    {
        // The rest of the record (what an empty reply or a loop adds up to) is
        // copied off the thrown error; the stub cannot throw those, so the
        // copy is read in the source.
        const { readFileSync } = await import('node:fs');
        const writerSrc = readFileSync(fileURLToPath(new URL('../server/feedGen.js', import.meta.url)), 'utf8');
        const kept = ['attempts: err?.attempts ?? null', 'looped: err?.looped === true ? true : null', 'emptyReply: err?.emptyReply === true ? true : null',
            'reasoningTokens: err?.reasoningTokens ?? null', 'thinkingChars: err?.thinkingChars ?? null'];
        check('…and the writer keeps attempts, looped, emptyReply, reasoningTokens and thinkingChars off the error', kept.every(s => writerSrc.includes(s)),
            JSON.stringify(kept.filter(s => !writerSrc.includes(s))));
    }
    check('…and no End of topic: Try again is the way on', !(p3?.items || []).some(c => c.kind === 'checkpoint'), JSON.stringify((p3?.items || []).map(c => c.key)));
    // The backoff belongs to the writer, the failure to the topic it was on: a
    // topic opened meanwhile was never tried, and is written when it ends.
    const other = mkTopic('The Weierstrass M-test', 10);
    const po = await (await fetch(`http://127.0.0.1:${appServer.address().port}/api/feed?nodeId=${other}`)).json();
    check('a topic opened during that backoff is not told the other topic failed', po.lessonWrite?.nodeId === other && po.lessonWrite?.state === 'writing',
        JSON.stringify(po.lessonWrite));
    // Nothing on the page kicks the writer while it backs off; it must kick
    // itself when the backoff ends, or the failed page stays failed (and the
    // other topic's slot spins) until a reload. Only time passes here.
    const askedAtFail = asked;
    check('the writer tries again when the backoff ends', await until(() => asked > askedAtFail, 25000), `asked ${askedAtFail} → ${asked}`);
    // That retry fails too and backs off longer (30 s). Try again on the page
    // does not wait it out: the writer is on the topic at once.
    let p4 = null;
    await until(async () => { p4 = await feed(k1); return p4.lessonWrite?.state === 'failed'; });
    check('failed again, the page says so again', p4?.lessonWrite?.state === 'failed', JSON.stringify(p4?.lessonWrite));
    const base = `http://127.0.0.1:${appServer.address().port}`;
    const askedAtPress = asked;
    const pressed = await (await fetch(`${base}/api/feed/nodes/${route}/lesson/retry`, { method: 'POST' })).json();
    check('Try again: the page is told the lesson is being written', pressed.lessonWrite?.nodeId === route && pressed.lessonWrite?.state === 'writing',
        JSON.stringify(pressed));
    check('…and the writer asks the model about THIS topic now, not when the backoff ends',
        await until(() => prompts.slice(askedAtPress).some(b => b.includes('Uniform convergence')), 5000),
        `asked ${askedAtPress} → ${asked}: ${prompts.slice(askedAtPress).map(b => b.slice(0, 60)).join(' | ')}`);
    const refused = [];
    for (const id of ['abc', '0', '-3']) refused.push((await fetch(`${base}/api/feed/nodes/${id}/lesson/retry`, { method: 'POST' })).status);
    check('Try again on no topic is refused', refused.every(s => s === 400), JSON.stringify(refused));
    // Stopped from the task dock while the page waits: the cancel changes the
    // page's task signal, and the pull it makes asks for the topic again, so
    // "Writing the lesson" stays true: the writer is on it once more.
    await until(async () => (await feed(k1)).lessonWrite?.state === 'failed');
    refuse = false;
    const heldBefore = heldRes.length;
    await fetch(`${base}/api/feed/nodes/${route}/lesson/retry`, { method: 'POST' });
    await until(() => heldRes.length > heldBefore);
    const running = (await (await fetch(`${base}/api/tasks`)).json()).filter(tk => tk.kind === 'feed' && tk.status === 'running');
    for (const tk of running) await fetch(`${base}/api/tasks/${tk.id}/cancel`, { method: 'POST' });
    const askedAtCancel = asked;
    const pc = await feed(k1);
    check('stopped from the dock: the next pull says writing and the writer is on the topic again',
        running.length > 0 && pc?.lessonWrite?.state === 'writing'
        && await until(() => prompts.slice(askedAtCancel).some(b => b.includes('Uniform convergence')), 5000),
        JSON.stringify({ running: running.length, lessonWrite: pc?.lessonWrite, asked: asked - askedAtCancel }));
    refuse = true;
    for (const res of heldRes.splice(0)) refuseNow(res);
    {
        // A burst that finds the backoff running arms the kick for its end, so
        // a topic opened after a failure nobody waited on is still written.
        const { readFileSync } = await import('node:fs');
        const writerSrc = readFileSync(fileURLToPath(new URL('../server/feedGen.js', import.meta.url)), 'utf8');
        check('a burst that meets the backoff arms the kick for its end',
            /if \(Date\.now\(\) < backoffUntil\) \{ kickWhenBackoffEnds\(\); return; \}/.test(writerSrc)
            && /backoffKick = setTimeout\(\(\) => \{ backoffKick = null; ensureBuffer\(\); \}, backoffUntil - now \+ 50\)/.test(writerSrc));
    }
    setting('ai_enabled', 'false');
    const off = await feed();
    check('with AI off nothing is being written: no state, the page as today', off.lessonWrite == null, JSON.stringify(off.lessonWrite));
    appServer.close();
    stub.close();
}

db.close();
rmSync(scratch, { recursive: true, force: true });
rmSync(bundleDir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
