// tools/lesson-card-edges-gates.mjs — cards a lesson makes, in the courses
// that are not a plain Latin-letter word list.
//
// Run:  node tools/lesson-card-edges-gates.mjs [--root <checkout>]
//
// A stub model on loopback stands in for the card writer and the card check;
// nothing here reaches a real model. What it pins:
//
//   * FORMULAS: a card reply whose TeX has single backslashes (`\frac`,
//     `\theta`, `\sqrt`, as a model writing JSON usually gives them) is saved
//     with every command intact, not as a form feed and a tab, and not lost
//     whole on a `\s` that is no JSON escape;
//   * DEDUPE THROUGH MARKUP: an imported card written `猫[ねこ]` (a reading over
//     its kanji) or `**de bel**` (emphasis) is the lesson's `猫` and `de bel`;
//   * DEDUPE BOTH WAYS in a course that teaches a language: a word the course
//     already gives as an ANSWER ("Translate into Dutch: the desk" ->
//     "het bureau") is not written again as a lesson card, while in a course
//     that teaches no language an answer ("Glucose") blocks nothing;
//   * A REPLACED PLAN: when a topic's lesson plan is replaced before the
//     learner opened it, the lesson cards no review has met go with the lesson
//     they came from, and a card the learner reviewed stays;
//   * THE END LIST draws each card as a card draws it: a formula typeset, an
//     emphasised word in bold, a reading over its kanji, and each line in its
//     own direction (an Arabic word right to left).
//
// `--root <checkout>` runs the same assertions against another tree (main
// before this change must fail).

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootArg = process.argv.indexOf('--root');
const ROOT = rootArg > 0 ? pathToFileURL(resolve(process.argv[rootArg + 1]) + '/').href : new URL('../', import.meta.url).href;
const rootDir = fileURLToPath(ROOT);
const S = (f) => new URL(`server/${f}`, ROOT).href;

const scratch = mkdtempSync(join(tmpdir(), 'lesson-card-edges-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

// --- the stub model ----------------------------------------------------------
// The card writer's raw replies, by the topic named in its prompt. Written as
// TEXT, not JSON.stringify'd: the formula reply carries the single backslashes
// a model gives, which is the case under test.
const BS = String.fromCharCode(92);
const FORMULA_REPLY = `[
 {"term": "Kinetic energy", "front": "Give the formula for kinetic energy.", "back": "$E_k = ${BS}frac{1}{2}mv^2$", "extra": ""},
 {"term": "Pendulum height", "front": "How high does a pendulum of length $L$ rise when it swings through $${BS}theta$?", "back": "$h = L(1 - ${BS}cos${BS}theta)$", "extra": ""},
 {"term": "Speed at the bottom", "front": "Give the speed at the bottom of a fall from height $h$.", "back": "$v = ${BS}sqrt{2gh}$", "extra": "Each line of the lesson:${BS}nThe speed at the bottom is $v = ${BS}sqrt{2gh}$."}
]`;
const card = (term, back) => ({ term, front: `What does '${term}' mean?`, back, extra: '' });
const REPLIES = {
    'Energy of motion': FORMULA_REPLY,
    Animals: JSON.stringify([card('猫', 'cat'), card('時間', 'time'), card('鳥', 'bird')]),
    'At the corner': JSON.stringify([card('de bel', 'the bell'), card('de hoek', 'the corner')]),
    'At work': JSON.stringify([card('het bureau', 'the desk'), card('het contract', 'the contract')]),
    // One reply asking the same word both ways, as a deck's two directions do.
    'In the kitchen': JSON.stringify([
        { term: '', front: 'de stoel', back: 'the chair', extra: '' },
        { term: '', front: 'the chair', back: 'de stoel', extra: '' },
    ]),
    Photosynthesis: JSON.stringify([{ term: 'Glucose', front: 'What is glucose?', back: 'The sugar a plant builds from carbon dioxide and water.', extra: '' }]),
};
const backOf = new Map();
for (const raw of Object.values(REPLIES)) {
    // Read as text: the formula reply is not valid JSON, on purpose.
    for (const m of raw.matchAll(/"front": ?"((?:[^"\\]|\\.)*)", ?"back": ?"((?:[^"\\]|\\.)*)"/g)) backOf.set(m[1], m[2]);
}
const checked = [];
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        const msgs = (() => { try { return JSON.parse(body).messages || []; } catch { return []; } })();
        const all = msgs.map(m => m.content).join('\n');
        let content = null;
        if (/flashcard creator/i.test(all)) {
            const t = (all.match(/Current Topic: (.+)/) || [])[1]?.trim();
            if (REPLIES[t]) content = REPLIES[t];
        } else if (/checking a practice drill/i.test(all)) {
            const prompts = (all.split('PROMPTS:\n')[1] || '').split('\n\n')[0].split('\n')
                .map(l => l.replace(/^\d+\.\s*/, '')).filter(Boolean);
            checked.push(...prompts);
            // Every card is right: the cases here are about what reaches the check and the table.
            content = JSON.stringify({ answers: prompts.map((p, i) => ({ n: i + 1, answer: backOf.get(p) ?? 'AMBIGUOUS' })) });
        }
        if (content == null) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end('{"error":{"message":"stub: not part of this gate"}}');
            return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 20 } }));
    });
});
// A port without "502"/"503"/"504" in it (see material-lookahead-gates.mjs).
for (;;) {
    await new Promise(r => stub.listen(0, '127.0.0.1', r));
    if (!/50[234]/.test(String(stub.address().port))) break;
    await new Promise(r => stub.close(r));
}
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

const { default: db } = await import(S('database.js'));
const studyMaterial = await import(S('studyMaterial.js'));
const write = studyMaterial.writeLessonCards ?? ((nodeId) => studyMaterial.generateMaterial(nodeId, 'flashcards', { cardCount: 12, capped: true }));
const { writePlan } = await import(S('feedGen.js'));

let pass = 0, fail = 0;
const ok = (name, got, want) => {
    const good = JSON.stringify(got) === JSON.stringify(want);
    good ? pass++ : fail++;
    console.log(`${good ? '  ok  ' : ' FAIL '} ${name}${good ? '' : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`);
};
db.prepare(`INSERT INTO settings (key, value) VALUES ('ai_enabled', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();

// --- fixture ------------------------------------------------------------------
const project = (name, learning = null) => db.prepare(
    `INSERT INTO projects (name, description, content_language, learning_language) VALUES (?, 'gate fixture', 'en', ?)`,
).run(name, learning).lastInsertRowid;
let position = 0;
const topic = (projectId, title) => db.prepare(
    `INSERT INTO nodes (project_id, title, description, position) VALUES (?, ?, 'A short overview.', ?)`,
).run(projectId, title, position++).lastInsertRowid;
/** A topic whose one-part lesson is written (`status`: consumed = the learner read it). */
const taught = (nodeId, text, status = 'consumed') => {
    db.prepare(`INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'plan', 0, ?, '{}', 'internal')`)
        .run(nodeId, JSON.stringify({ parts: [{ title: 'Part 1', focus: '' }] }));
    db.prepare(`INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'lesson', 1, ?, '{}', ?)`).run(nodeId, text, status);
};
const lessonCards = (nodeId) => db.prepare(`SELECT id, term, front, back, extra FROM live_flashcards flashcards WHERE node_id = ? AND origin = 'lesson' ORDER BY id`).all(nodeId);
const cardRow = (nodeId, front, back, extra = {}) => db.prepare(
    `INSERT INTO flashcards (node_id, front, back, origin, term, last_reviewed) VALUES (?, ?, ?, ?, ?, ?)`,
).run(nodeId, front, back, extra.origin ?? null, extra.term ?? null, extra.lastReviewed ?? null).lastInsertRowid;
const tryWrite = async (nodeId) => {
    try { return (await write(nodeId)).count; } catch (e) { return `threw: ${e.message}`; }
};

// ---------------------------------------------------------------------------
console.log('\n--- a formula keeps its TeX ---');
// ---------------------------------------------------------------------------
const mech = project('Mechanics');
const energy = topic(mech, 'Energy of motion');
taught(energy, 'A moving body carries kinetic energy $E_k = \\frac{1}{2}mv^2$.');
ok('the reply with single backslashes is saved, all three cards', await tryWrite(energy), 3);
const byTerm = Object.fromEntries(lessonCards(energy).map(c => [c.term, c]));
ok('\\frac stays \\frac (not a form feed)', byTerm['Kinetic energy']?.back, `$E_k = ${BS}frac{1}{2}mv^2$`);
ok('\\theta and \\cos stay TeX (not a tab)', byTerm['Pendulum height']?.back, `$h = L(1 - ${BS}cos${BS}theta)$`);
ok('…in the question too', byTerm['Pendulum height']?.front, `How high does a pendulum of length $L$ rise when it swings through $${BS}theta$?`);
ok('\\sqrt (no JSON escape at all) stays \\sqrt', byTerm['Speed at the bottom']?.back, `$v = ${BS}sqrt{2gh}$`);
ok('a line break between two lines of prose stays a line break', byTerm['Speed at the bottom']?.extra, `Each line of the lesson:\nThe speed at the bottom is $v = ${BS}sqrt{2gh}$.`);
ok('no control character reached any card', lessonCards(energy).some(c => /[\u0000-\u0009\u000b-\u001f]/.test(`${c.front}${c.back}${c.extra ?? ''}`)), false);

// ---------------------------------------------------------------------------
console.log('\n--- a card written with markup is the same card ---');
// ---------------------------------------------------------------------------
const ja = project('Japanese for beginners', 'ja');
const imported = topic(ja, 'Imported deck');
cardRow(imported, '猫[ねこ]', 'cat');
// A deck sets a space between bases that carry readings; the card shows 時間.
cardRow(imported, '時[じ] 間[かん]', 'time');
const animals = topic(ja, 'Animals');
taught(animals, '猫（ねこ, cat）, 時間（じかん, time）and 鳥（とり, bird）.');
await tryWrite(animals);
ok('an imported 猫[ねこ] is the lesson\'s 猫, and 時[じ] 間[かん] its 時間: only 鳥 is written', lessonCards(animals).map(c => c.term), ['鳥']);

const nl = project('Dutch in town', 'nl');
const street = topic(nl, 'In the street');
cardRow(street, '**de bel**', 'the bell');
const corner = topic(nl, 'At the corner');
taught(corner, 'Ring de bel (the bell) at de hoek (the corner).');
await tryWrite(corner);
ok('a card written **de bel** is the lesson\'s de bel: only de hoek is written', lessonCards(corner).map(c => c.term), ['de hoek']);

// ---------------------------------------------------------------------------
console.log('\n--- in a language course, a word given as an answer is taught ---');
// ---------------------------------------------------------------------------
const office = topic(nl, 'At the office');
cardRow(office, 'Translate into Dutch: the desk', 'het bureau');
const work = topic(nl, 'At work');
taught(work, 'You sit at het bureau (the desk) and sign het contract (the contract).');
await tryWrite(work);
ok('"het bureau", the answer of a card asked the other way, is not written again', lessonCards(work).map(c => c.term), ['het contract']);

const kitchen = topic(nl, 'In the kitchen');
taught(kitchen, 'Sit on de stoel (the chair).');
await tryWrite(kitchen);
ok('one reply asking a word both ways keeps one card', lessonCards(kitchen).map(c => c.front), ['de stoel']);

const bio = project('Biology');
const sugar = topic(bio, 'Plant sugar');
cardRow(sugar, 'What does photosynthesis make?', 'Glucose');
const photo = topic(bio, 'Photosynthesis');
taught(photo, 'The plant builds glucose from carbon dioxide and water.');
await tryWrite(photo);
ok('…but in a course that teaches no language an answer blocks nothing: "Glucose" is written', lessonCards(photo).map(c => c.term), ['Glucose']);

// ---------------------------------------------------------------------------
console.log('\n--- a replaced plan takes its unread lesson\'s cards with it ---');
// ---------------------------------------------------------------------------
const trains = topic(nl, 'By train');
taught(trains, 'De trein (the train) leaves from het perron (the platform).', 'pending');
const unseen = cardRow(trains, "What does 'de trein' mean?", 'the train', { origin: 'lesson', term: 'de trein' });
const logged = cardRow(trains, "What does 'het perron' mean?", 'the platform', { origin: 'lesson', term: 'het perron' });
db.prepare(`INSERT INTO review_log (card_id, reviewed_at, rating) VALUES (?, ?, 3)`).run(logged, new Date().toISOString());
const rated = cardRow(trains, "What does 'de conducteur' mean?", 'the conductor', { origin: 'lesson', term: 'de conducteur', lastReviewed: new Date().toISOString() });
const outline = cardRow(trains, 'What is a timetable?', 'A list of departures.');
ok('fixture: the topic is not started, so its plan may be replaced', writePlan(trains, [{ title: 'Review', focus: '' }], { headStart: { parts: 1 } }, { replace: true }), true);
const live = new Set(db.prepare(`SELECT id FROM live_flashcards flashcards WHERE node_id = ?`).pluck().all(trains));
ok('the lesson card no review met is withdrawn', live.has(unseen), false);
ok('…by the app, so it blocks no card of the new lesson', db.prepare(`SELECT deleted_by FROM flashcards WHERE id = ?`).pluck().get(unseen), 'app');
ok('a lesson card with a review in the log stays', live.has(logged), true);
ok('a lesson card the learner rated stays', live.has(rated), true);
ok('a card not written from the lesson stays', live.has(outline), true);

// ---------------------------------------------------------------------------
console.log('\n--- the end list draws each card as a card ---');
// ---------------------------------------------------------------------------
{
    const { JSDOM } = await import('jsdom');
    const esbuild = await import('esbuild');
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
    for (const k of ['window', 'document', 'navigator', 'localStorage', 'Element', 'Text', 'Node', 'HTMLElement', 'matchMedia', 'MutationObserver']) {
        try { globalThis[k] = dom.window[k]; } catch { /* a read-only global in this Node */ }
    }
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    mkdirSync(join(rootDir, 'node_modules', '.cache'), { recursive: true });
    const out = join(mkdtempSync(join(rootDir, 'node_modules', '.cache', 'lesson-card-edges-')), 'list.cjs');
    await esbuild.build({
        stdin: {
            contents: "import i18n from 'i18next'; import { initReactI18next } from 'react-i18next'; i18n.use(initReactI18next).init({ lng: 'en', resources: {} });"
                + " export { default as LessonCardsList } from './src/components/feed/LessonCardsList'; export { createElement, act } from 'react'; export { createRoot } from 'react-dom/client';",
            resolveDir: rootDir, loader: 'js',
        },
        bundle: true, format: 'cjs', platform: 'node', outfile: out, jsx: 'automatic', logLevel: 'silent',
        loader: { '.css': 'empty' },
        define: { 'import.meta.env.DEV': 'false' },
        plugins: [{
            // The list asks the server for the topic's cards; here they are the fixture's.
            name: 'stub-api',
            setup(b) {
                b.onResolve({ filter: /^\.\.\/\.\.\/api$/ }, () => ({ path: 'api', namespace: 'stub-api' }));
                b.onLoad({ filter: /.*/, namespace: 'stub-api' }, () => ({ contents: 'export const api = { getLessonCards: async (id) => globalThis.__lessonCards[id] };', loader: 'js' }));
            },
        }],
    });
    const { LessonCardsList, createElement, act, createRoot } = createRequire(import.meta.url)(out);
    globalThis.__lessonCards = {
        1: { words: false, cards: [{ id: 1, term: 'Kinetic energy', front: 'What is $\\frac{1}{2}mv^2$ called?', back: 'Kinetic energy.' }] },
        2: { words: false, cards: [{ id: 2, term: 'Photosynthesis', front: 'What does **photosynthesis** make?', back: 'Glucose.' }] },
        3: { words: true, cards: [{ id: 3, term: '猫[ねこ]', front: "What does '猫' mean?", back: 'cat' }] },
        4: { words: true, cards: [{ id: 4, term: 'بيت', front: "What does 'بيت' mean?", back: 'house (bayt)' }] },
        5: { words: true, cards: [
            { id: 5, term: 'het arbeidscontract', front: "What does 'het arbeidscontract' mean?", back: 'the employment contract' },
            { id: 6, term: 'de bel', front: "What does 'de bel' mean?", back: 'the bell' },
        ] },
    };
    const drawn = async (nodeId) => {
        const el = document.createElement('div');
        document.body.appendChild(el);
        const root = createRoot(el);
        await act(async () => { root.render(createElement(LessonCardsList, { nodeId })); });
        await act(async () => { await new Promise(r => setTimeout(r, 20)); });
        const li = el.querySelector('li');
        // What a reader sees: KaTeX's hidden MathML copy of the source is not on screen.
        const seen = (n) => { const c = n?.cloneNode(true); c?.querySelectorAll('.katex-mathml').forEach(x => x.remove()); return c?.textContent ?? ''; };
        const result = { li, lis: [...el.querySelectorAll('li')], seen: seen(li), lines: [...(li?.children ?? [])] };
        await act(async () => root.unmount());
        return result;
    };
    const formula = await drawn(1);
    ok('fixture: the list draws the formula card', !!formula.li, true);
    ok('a formula on a tile is typeset', !!formula.li?.querySelector('.katex'), true);
    ok('…and no `$` or `\\frac` is printed', /\$|\\frac/.test(formula.seen), false);
    const bold = await drawn(2);
    ok('an emphasised word is bold', bold.li?.querySelector('strong')?.textContent, 'photosynthesis');
    ok('…and no `**` is printed', bold.seen.includes('**'), false);
    const ruby = await drawn(3);
    ok('a reading sits over its kanji', ruby.li?.querySelector('ruby rt')?.textContent, 'ねこ');
    ok('…and no bracket is printed', /\[|\]/.test(ruby.seen), false);
    const rtl = await drawn(4);
    // jsdom lays nothing out, so these read what the browser is told: the tile's
    // direction, which its lines take (so they align with the word), and the
    // meaning's text isolated in its own.
    ok("a tile is written in its word's direction (an Arabic word right to left)", rtl.li?.getAttribute('dir'), 'rtl');
    ok('…and its meaning line takes it, so it sits under the word on the right', rtl.lines.map(l => l.hasAttribute('dir')), [false, false]);
    ok('…while the meaning reads in its own direction, so "house (bayt)" keeps its brackets', [rtl.lines[1]?.firstElementChild?.getAttribute('dir'), rtl.lines[1]?.firstElementChild?.textContent], ['auto', 'house (bayt)']);
    const dutch = await drawn(5);
    ok("a Dutch word's tile is written left to right", dutch.lis.map(l => l.getAttribute('dir')), ['ltr', 'ltr']);
    ok('a word too long for one cell takes the whole row, so it is not cut mid-word', dutch.lis.map(l => l.classList.contains('col-span-full')), [true, false]);
}

console.log(`\n${fail ? 'FAILED' : 'PASSED'} — ${pass} passed, ${fail} failed`);
try { db.close(); } catch { /* already closed */ }
stub.close();
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* swept by the OS */ }
process.exit(fail ? 1 : 0);
