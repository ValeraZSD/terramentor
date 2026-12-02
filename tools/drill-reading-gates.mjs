// tools/drill-reading-gates.mjs — a drill in a lesson reads as its pairs.
//
// Run:  node tools/drill-reading-gates.mjs [--server <dir>]
//
// A lesson's ```drill block is an item bank the learner practises: prompt ->
// answer pairs. The models that read a written lesson back (the mastery
// check's writer and answer check, the next topic's course context, the next
// part's writer, the explain-back marker) used to get `[visual]` or `[figure]`
// in its place, as for a chart's spec, so a check question about a drilled
// word was rejected as not taught.
//
// Asserted here, on a scratch library, with no model and no network:
//   1. every reader gives a drill as its pairs, one `prompt -> answer` line
//      each under the drill's title and labels, for every fence name the
//      client plays as a drill (read from parseDrill.ts); past
//      DRILL_PAIRS_SHOWN pairs or DRILL_CHARS characters the rest are counted
//      on a cut line, a long side is cut, and no pair line opens a fence;
//   2. the other spec kinds still read as each reader's placeholder, a code
//      block in a real language stays, and a drill the player could not read
//      falls back to the placeholder;
//   3. explain-back still takes a spec fence the text ends inside;
//   4. the mastery check writer's prompt carries the pairs;
//   5. no server module keeps its own copy of the spec-fence pattern.
//
// The expected pairs are the fixture's literal words, never the code's parse.
// `--server <dir>` runs the same assertions against another copy of server/
// (the pre-fix code) to prove they fail there.

import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const si = argv.indexOf('--server');
const serverDir = si >= 0 ? resolve(argv[si + 1]) : fileURLToPath(new URL('../server/', import.meta.url));
const B = pathToFileURL(serverDir + '/').href;

const scratch = mkdtempSync(join(tmpdir(), 'drill-reading-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${String(detail).slice(0, 400)})`}`);
};

// ---- the fixture, by its own words ------------------------------------------
const fence = (lang, body) => '```' + lang + '\n' + body + '\n```';
const PLURALS = [['huis', 'huizen'], ['kat', 'katten'], ['boek', 'boeken'], ['stoel', 'stoelen'], ['kind', 'kinderen']];
const DRILL = fence('drill', JSON.stringify({
    title: 'Plurals', prompt_label: 'singular', answer_label: 'plural', modes: ['type'],
    items: PLURALS.map(([prompt, answer]) => ({ prompt, answer, distractors: [`${answer}x`] })),
}, null, 2));
// The `practice` alias, written the way a small model does: front/back, JSON5.
const ALIAS = fence('practice', "{ title: 'Colours', cards: [ { front: 'rood', back: 'red' }, { front: 'blauw', back: 'blue' }, { front: 'groen', back: 'green' }, { front: 'geel', back: 'yellow' } ] }");
const BROKEN = fence('drill', '{ "items": "BROKEN-DRILL-MARK" }');
const LONG_COUNT = 45;
const LONG = fence('drill', JSON.stringify({
    title: 'Numbers', items: Array.from({ length: LONG_COUNT }, (_, i) => ({ prompt: `n${i + 1}`, answer: `v${i + 1}` })),
}));
const MERMAID = fence('mermaid', 'graph TD; MERMAID-MARK-->B');
const ANIM = fence('animation', '<div>ANIM-MARK</div>');
const CODE = fence('python', 'print("CODE-MARK")');

const LESSON = [
    'Dutch nouns take -en or -s in the plural.', DRILL,
    'A diagram of the rule:', MERMAID,
    'Colour words:', ALIAS,
    'This practice could not be read:', BROKEN,
    'An animation:', ANIM,
    'A program:', CODE,
    'Counting:', LONG,
    'END-OF-PART-MARK',
].join('\n\n');

const pairLine = (p, a) => `${p} -> ${a}`;
const EXPECTED_PAIRS = [...PLURALS.map(([p, a]) => pairLine(p, a)),
    pairLine('rood', 'red'), pairLine('blauw', 'blue'), pairLine('groen', 'green'), pairLine('geel', 'yellow')];

/** Assertions 1-2 on one reader's text; `label` is that reader's placeholder. */
function readsAsPairs(name, text, label) {
    const lines = String(text || '').split('\n').map(l => l.trim());
    check(`${name}: every pair of the drill and its alias, one line each`,
        EXPECTED_PAIRS.every(l => lines.includes(l)), EXPECTED_PAIRS.filter(l => !lines.includes(l)).join(' | ') || text);
    check(`${name}: under the drill's title and labels`,
        lines.includes('Drill: Plurals (singular -> plural)') && lines.includes('Drill: Colours'), text);
    check(`${name}: no drill source reaches the model`,
        !/"items"|"prompt"|distractors|front:/.test(text), text);
    const capped = lines.includes(pairLine('n40', 'v40')) && !lines.some(l => l.startsWith('n41 ->'));
    check(`${name}: a long drill stops at 40 pairs, with a cut line counting the rest`,
        capped && lines.some(l => l.includes(`${LONG_COUNT - 40} more`)), text);
    check(`${name}: the other spec kinds still read as ${label}`,
        !/MERMAID-MARK|ANIM-MARK/.test(text) && text.split(label).length - 1 >= 3, text);
    check(`${name}: a drill the player cannot read falls back to ${label}`,
        !text.includes('BROKEN-DRILL-MARK'), text);
    check(`${name}: a code block in a real language stays`, text.includes('print("CODE-MARK")'), text);
    check(`${name}: the prose around the blocks stays`, text.includes('END-OF-PART-MARK') && text.includes('Colour words:'), text);
}

// ---- modules ----------------------------------------------------------------
const { default: db } = await import(B + 'database.js');
const { taughtLesson } = await import(B + 'lessonSources.js');
const { shownLessonText, courseContextForNode } = await import(B + 'courseContext.js');
const { partProse } = await import(B + 'lessonPrompts.js');
const { buildQuizPrompt } = await import(B + 'studyMaterial.js');
const { collectPriorParts } = await import(B + 'feedGen.js');
const { TAUGHT_TEXT_CHARS } = await import(B + 'ai.js');
const helper = await import(B + 'specFences.js').catch(() => ({}));

const pid = db.prepare("INSERT INTO projects (name, status) VALUES ('Dutch', 'archived')").run().lastInsertRowid;
const mkNode = (title, position) => db.prepare('INSERT INTO nodes (project_id, title, description, position) VALUES (?, ?, ?, ?)')
    .run(pid, title, 'Nouns and their plurals.', position).lastInsertRowid;
const first = mkNode('Plural nouns', 0);
const second = mkNode('Articles', 1);
db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'plan', 0, ?, '{}', 'ready')")
    .run(first, JSON.stringify({ parts: [{ title: 'Plurals', focus: 'Plurals' }] }));
db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, meta, status, consumed_at) VALUES (?, 'lesson', 1, ?, ?, 'consumed', ?)")
    .run(first, LESSON, JSON.stringify({ partTitle: 'Plurals' }), new Date().toISOString());

// ---------------------------------------------------------------------------
console.log('\n--- 1-2. every reader gives a drill as its pairs ---');
const taught = typeof taughtLesson === 'function' ? taughtLesson(first, TAUGHT_TEXT_CHARS || 16000) : '';
readsAsPairs('mastery check source (taughtLesson)', taught, '[visual]');
readsAsPairs('course context (shownLessonText)', shownLessonText([LESSON]), '[visual]');
readsAsPairs('explain-back (partProse)', partProse(LESSON), '[figure]');
const prior = typeof collectPriorParts === 'function' ? collectPriorParts(first, [{ title: 'Plurals' }, { title: 'Next' }], 2) : [];
readsAsPairs('next part writer (collectPriorParts)', prior.map(p => p.content).join('\n\n'), '[visual]');

// The next topic's lesson writer gets the previous topic's lesson through the
// course context block, which keeps the TAIL of it; this lesson fits whole.
const context = courseContextForNode(second);
check('the next topic\'s course context carries the drilled pairs',
    PLURALS.every(([p, a]) => context.includes(pairLine(p, a))), context || '(no context)');

// Every name the player plays as a drill (the client's own list, read from its
// source) reads as pairs, and one it cannot read falls back.
const clientLangs = [...(/DRILL_FENCE_LANGS = new Set\(\[([^\]]*)\]\)/.exec(
    readFileSync(fileURLToPath(new URL('../src/components/drills/parseDrill.ts', import.meta.url)), 'utf8'))?.[1] || '')
    .matchAll(/'([^']+)'/g)].map(m => m[1]);
check('the client names four drill fences', clientLangs.length === 4, clientLangs.join(', '));
for (const lang of clientLangs) {
    const ok = shownLessonText([fence(lang, JSON.stringify({ items: [{ q: 'zee', a: 'sea' }] }))]);
    const bad = shownLessonText([fence(lang, 'not a drill BAD-ALIAS-MARK')]);
    check(`a \`${lang}\` fence reads as its pairs, and falls back when unreadable`,
        ok.split('\n').includes(pairLine('zee', 'sea')) && bad === '[visual]', `${ok} | ${bad}`);
}

// A drill's reading is bounded by characters as well as pairs, and no pair
// can open a fence inside the prompt it lands in.
const wordy = shownLessonText([fence('drill', JSON.stringify({
    items: [{ prompt: 'WORDY ' + 'x'.repeat(5000), answer: 'y' }, { prompt: '```js', answer: 'fence' },
        ...Array.from({ length: 38 }, (_, i) => ({ prompt: `sentence ${i} `.repeat(8), answer: `answer ${i} `.repeat(4) }))],
}))]);
const wordyLines = wordy.split('\n');
check('a long side is cut, the drill stays within its character budget, and the rest is counted',
    wordyLines.every(l => l.length <= 260) && wordy.length <= 1600 && /more pairs not shown/.test(wordy)
    && wordyLines.some(l => l.startsWith('WORDY ')), `${wordy.length} chars, longest line ${Math.max(...wordyLines.map(l => l.length))}`);
check('no pair line opens a fence', !wordyLines.some(l => /^```/.test(l)) && wordyLines.some(l => /-> fence$/.test(l)), wordy);
check('the helper names exactly the client\'s drill fences',
    helper.DRILL_LANGS instanceof Set && helper.DRILL_LANGS.size === clientLangs.length && clientLangs.every(l => helper.DRILL_LANGS.has(l)),
    String(helper.DRILL_LANGS && [...helper.DRILL_LANGS]));

// The readers that took only a closed fence still leave one the text ends inside alone.
check('a closed-fence reader leaves a fence the text ends inside as it is',
    shownLessonText(['Before.\n\n```mermaid\nUNCLOSED-MARK']).includes('UNCLOSED-MARK'));

// ---------------------------------------------------------------------------
console.log('\n--- 3. explain-back takes a fence the text ends inside ---');
const cutMermaid = partProse('Before the figure.\n\n```mermaid\ngraph TD; CUT-MARK-->B');
check('a mermaid fence the part ends inside reads as [figure]',
    cutMermaid.includes('[figure]') && !cutMermaid.includes('CUT-MARK') && cutMermaid.includes('Before the figure.'), cutMermaid);
const cutDrill = partProse('Before the drill.\n\n```drill\n{"items": [{"prompt": "huis", "answer": "huizen"}');
check('a drill cut mid-item reads as [figure], never as its source',
    cutDrill.includes('[figure]') && !cutDrill.includes('"prompt"'), cutDrill);
const openDrill = partProse(`Before the drill.\n\n\`\`\`drill\n${JSON.stringify({ items: [{ prompt: 'huis', answer: 'huizen' }] })}\n`);
check('a whole drill with no closing fence reads as its pairs', openDrill.includes(pairLine('huis', 'huizen')), openDrill);

// ---------------------------------------------------------------------------
console.log('\n--- 4. the mastery check writer is handed the pairs ---');
let prompt = null;
try { prompt = buildQuizPrompt(first, 6, 'both'); } catch (e) { prompt = { user: `threw: ${e.message}` }; }
check('the check writer\'s prompt carries every drilled pair',
    !!prompt && PLURALS.every(([p, a]) => prompt.user.includes(pairLine(p, a))), prompt?.user?.slice(0, 600));

// ---------------------------------------------------------------------------
console.log('\n--- 5. one pattern, one module ---');
// A copy of the pattern is a spec-language list inside a fence regex; the
// helper's list is an array, so a regex literal naming two kinds is a copy.
// One is not a lesson reader: feedQuality.js `SPEC_FENCE_RE` takes every spec
// out before deciding whether a part has arithmetic to recheck, and a drill's
// keys are checked by the drill check (`vetLessonDrills`), not that audit.
const NOT_A_READER = /^export const SPEC_FENCE_RE = .*$/m;
const copies = readdirSync(serverDir, { recursive: true })
    .filter(f => /\.js$/.test(f) && !/node_modules/.test(f))
    .filter(f => /\/\^```\((?:\?:)?(?=[^)]*mermaid)(?=[^)]*animation)[^)]*\)/.test(
        readFileSync(join(serverDir, f), 'utf8').replace(/^feedQuality\.js$/.test(f) ? NOT_A_READER : /$^/, '')));
check('no lesson reader keeps its own spec-fence regex', copies.length === 0, copies.join(', '));

try { db.close(); } catch { /* already closed */ }
rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
