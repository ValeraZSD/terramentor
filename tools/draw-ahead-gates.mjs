// tools/draw-ahead-gates.mjs — a lesson's animations are drawn before the
// reader reaches them.
//
// Run:  node tools/draw-ahead-gates.mjs
//
// WHY. A lesson's ```animation and ```p5 fences hold scene briefs, and a
// lesson card mounts them with autoBuild off: the card looks the drawing up
// and, on a miss, offers "Draw it". So the reader met a model call at the
// exact moment they reached the picture. The feed generator now draws a
// lesson's briefs in the background (server/drawAhead.js, the `visual` step in
// server/feedGen.js), on the terms every unasked build keeps
// (server/visualBuilds.js). What this holds:
//
//   1. `pendingVisual` picks the next undrawn brief of an unread, fact-checked
//      lesson in reading order, and never: a read or reported lesson, one the
//      fact audit has not read, a finished spec, a drawn brief, a brief a
//      person's build is already drawing, a kind switched off, a kind the
//      model gate withholds, a brief any model already failed (a backup's
//      failure too), or anything with the setting off. `near` looks only at
//      the next unread lessons.
//   2. `drawAhead` caches the drawing (the card's lookup then answers at once)
//      and clears an old failure; a drawing the model got wrong is recorded
//      once and never picked again; an outage records nothing and is thrown
//      (to its caller: the burst's step, 6, catches it); a cancelled one
//      records nothing.
//   3. A card's lookup, or a press of Draw it, while the drawing runs JOINS it
//      through the real endpoint: progress, then the drawing, and still one
//      model call. A lookup joined to a drawing that fails ends as a miss
//      that names the failure; a press ends as an error. A transient failure
//      gets one retry inside drawAhead, still listed through the wait, so a
//      lookup then joins the second try.
//   4. The feed's task carries the build key while it draws, so a card already
//      on screen sees its drawing start and looks again.
//   5. runBurst asks for it in the right places (asserted at source).
//   6. The burst's step (`drawAheadStep`): an endpoint that still fails after
//      the retry pauses drawing ahead (longer each time in a row) instead of
//      backing the whole burst off, so lessons are still written; a refused
//      account or a rate limit (in a status or only in words) gets no retry
//      and pauses it too, recorded against no brief, and only the endpoint's
//      failures count towards passing a brief over; the end of a wait starts
//      a burst, after a lesson backoff if one runs then; a topic a reader
//      asked for stays asked while its drawing waits; each drawing spends one
//      of the hour's unasked builds, and with the hour spent nothing is drawn.
//
// Deterministic: a scratch library, a stub model on loopback through the
// app's own AI_BASE_URL override; nothing reaches a real model.

import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';

const scratch = mkdtempSync(join(tmpdir(), 'draw-ahead-gates-'));
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
// The keys and the password follow the scratch library, not a SECRETS_PATH
// this shell inherited (a password there turns the endpoint check's POST into
// a 401); and no desktop owner-proof mode, which a bare loopback POST lacks.
process.env.SECRETS_PATH = join(scratch, 'gate.secrets.json');
delete process.env.TERRAMENTOR_DESKTOP;

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (name) => console.log(`\n--- ${name} ---`);
const tick = (ms = 10) => new Promise(r => setTimeout(r, ms));
const until = async (cond, ms = 4000) => {
    const end = Date.now() + ms;
    while (!cond() && Date.now() < end) await tick(10);
    return cond();
};
// A broken join can leave a held call nobody releases: say so, never hang.
setTimeout(() => {
    console.log(`  FAIL  the gate did not finish within 3 minutes (a drawing or a request never ended)\n\ndraw-ahead gates: ${pass} passed, ${fail + 1} failed`);
    process.exit(1);
}, 180_000).unref();

// ---------------------------------------------------------------------------
// The stub model: only the specialist drawer is part of this gate.
//   draw   a finished SVG, streamed
//   junk   words, no <svg> and no setup(): the model got the drawing wrong
//   busy   HTTP 503 every time: the endpoint, not the brief
//   gateway HTTP 504 with no word recordBuildFailure knows as an outage
//   refused HTTP 401 "Invalid API key": the account, not the brief
//   limited HTTP 429 with an empty body: a rate limit, after the AI layer's
//          own tries
//   limitedWords HTTP 429 "Rate limit exceeded": the same, in the words the
//          retry test reads as transient
//   hold  streams a first chunk, then waits for `release()` (which lets
//          every held call go, so a second call made by mistake cannot hang)
// and `busyFor`: whatever the mode, the next N calls answer 503 first.
// ---------------------------------------------------------------------------
const SVG = '<svg viewBox="0 0 100 60" xmlns="http://www.w3.org/2000/svg"><circle cx="20" cy="30" r="6" fill="#0e7490"><animate attributeName="cx" values="20;80;20" dur="3s" repeatCount="indefinite"/></circle></svg>';
// `collide`: a first drawing whose label a dashed line runs through; the
// layout pass (its note says "words collide") gets `afterLayout`.
const COLLIDING = '<svg viewBox="0 0 360 240" xmlns="http://www.w3.org/2000/svg"><line x1="180" y1="20" x2="180" y2="220" stroke="#111111" stroke-width="1" stroke-dasharray="4 4"/><text x="170" y="120" font-size="16" font-family="sans-serif" fill="#111111">θc = 41.8°</text><circle cx="60" cy="200" r="4" fill="#2563eb"><animate attributeName="cx" values="60;300;60" dur="6s" repeatCount="indefinite"/></circle></svg>';
const CLEARED = COLLIDING.replace('x="170" y="120"', 'x="190" y="120"');
const WORSE = COLLIDING.replace('</svg>', '<line x1="40" y1="60" x2="320" y2="60" stroke="#111111" stroke-width="2"/><text x="100" y="66" font-size="16" font-family="sans-serif" fill="#111111">normal</text></svg>');
let afterLayout = CLEARED;
// `notes`: a first drawing whose caption is a note ("coiling; envelope
// breaks"); the pass that says its words "do not teach" gets `afterWording`.
const NOTED = '<svg viewBox="0 0 360 240" xmlns="http://www.w3.org/2000/svg"><circle cx="60" cy="100" r="4" fill="#2563eb"><animate attributeName="cx" values="60;300;60" dur="6s" repeatCount="indefinite"/></circle><text x="20" y="220" font-size="16" font-family="sans-serif" fill="#111111">coiling; envelope breaks</text></svg>';
const WORDED = NOTED.replace('coiling; envelope breaks', 'The threads coil up');
let afterWording = WORDED;
let firstWording = NOTED;
// `scene`: a 3D scene with nothing named; the scene check's redraw (its note
// says "Fix these in the scene") gets `afterScene`.
const SCENE_UNNAMED = "title('Water');\nconst O = sphere({r: 0.6, color: 'red'});\nconst H = sphere({r: 0.35, at: [0.9, 0.6, 0]});\nviews({Front: [0, 0, 1], Above: [0, 1, 0.01]});";
const SCENE_NAMED = SCENE_UNNAMED.replace('\nviews(', "\nlabel(O, 'Oxygen');\nlabel(H, 'Hydrogen');\nviews(");
let afterScene = SCENE_NAMED;
let mode = 'draw';
let holdThen = 'draw';
let busyFor = 0;
const heldCalls = [];
const release = () => { for (const go of heldCalls.splice(0)) go(); };
const drawCalls = [];
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
        let parsed = {};
        try { parsed = JSON.parse(body); } catch { /* not JSON */ }
        const user = (parsed.messages || []).find(m => m.role === 'user')?.content || '';
        if (!/^Scene brief:/.test(String(user))) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end('{"error":{"message":"stub: not part of this gate"}}');
            return;
        }
        drawCalls.push(user);
        if (mode === 'busy' || busyFor > 0) {
            if (busyFor > 0) busyFor--;
            res.writeHead(503, { 'content-type': 'application/json', 'retry-after': '0' });
            res.end('{"error":{"message":"stub: 503 the model is busy"}}');
            return;
        }
        if (mode === 'gateway') {
            // retry-after 0: the AI layer's own tries come at once, so the
            // gate waits only for the feed's retry.
            res.writeHead(504, { 'content-type': 'application/json', 'retry-after': '0' });
            res.end('{"error":{"message":"stub: upstream error"}}');
            return;
        }
        if (mode === 'refused') {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end('{"error":{"message":"Invalid API key"}}');
            return;
        }
        if (mode === 'limited') {
            res.writeHead(429, { 'retry-after': '0' });
            res.end();
            return;
        }
        if (mode === 'limitedWords') {
            res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0' });
            res.end('{"error":{"message":"Rate limit exceeded: too many requests per minute"}}');
            return;
        }
        // The stream starts, then the endpoint reports an error in it: a
        // rate limit in words with no code, or a refusal (402) whose words
        // read like an outage.
        if (mode === 'limitedMidStream' || mode === 'refusedMidStream') {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            const error = mode === 'limitedMidStream' ? { message: 'Rate limit exceeded' } : { code: 402, message: 'Provider overloaded: add credits to continue' };
            res.end(`data: ${JSON.stringify({ error })}\n\ndata: [DONE]\n\n`);
            return;
        }
        const held = mode === 'hold';
        const kindOf = held ? holdThen : mode;
        const content = kindOf === 'junk' ? 'I would draw a circle moving right.' : kindOf === 'collide' ? (/words collide/.test(String(user)) ? afterLayout : COLLIDING) : kindOf === 'notes' ? (/do not teach/.test(String(user)) ? afterWording : firstWording)
            : kindOf === 'scene' ? (/Fix these in the scene/.test(String(user)) ? afterScene : SCENE_UNNAMED) : SVG;
        const chunk = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
        if (parsed.stream === true) {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            chunk({ choices: [{ delta: { content: content.slice(0, 30) } }] });
            if (held) await new Promise(r => { heldCalls.push(r); });
            chunk({ choices: [{ delta: { content: content.slice(30) } }] });
            chunk({ choices: [{ delta: {}, finish_reason: 'stop' }] });
            chunk({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } });
            res.end('data: [DONE]\n\n');
            return;
        }
        if (held) await new Promise(r => { heldCalls.push(r); });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 50 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

const B = new URL('../server/', import.meta.url).href;
const { default: db } = await import(B + 'database.js');
if (!String(db.name).startsWith(scratch)) { console.error(`refusing to run: the database is ${db.name}, not the scratch library`); process.exit(2); }
const setSetting = (k, v) => db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
).run(k, v);
setSetting('ai_enabled', 'true');
// The model gate sizes a model it knows; this stub it does not, so it is told.
setSetting('visual_tier', 'full');

const { pendingVisual, drawAheadStep, drawAheadPauseAfter, resetDrawAheadPauseForTest, pauseDrawingAheadForTest, endDrawAheadWaitForTest, backOffLessonsForTest, drawingWaitsFor, askForTopicForTest, topicAskedUntilForTest, forgetTopicForTest } = await import(B + 'feedGen.js');
const { httpStatusOf } = await import(B + 'failureFacts.js');
const { drawAhead, drawingAhead } = await import(B + 'drawAhead.js');
const { getCachedVisual, visualBriefHash, authorVisual } = await import(B + 'visualAuthor.js');
const vb = await import(B + 'visualBuilds.js');
const { getFeedSettings } = await import(B + 'feed.js');
const tasks = await import(B + 'tasks.js');

// ---------------------------------------------------------------------------
// Fixtures: one topic, its lessons in reading order.
// ---------------------------------------------------------------------------
const PROSE = 'A wave carries energy along a rope while each piece of the rope only moves up and down.';
const brief = (what) => `Shows: ${what}.\nDraw: a rope across the scene.\nMoves: a crest travels left to right.\nNotice: the dot only bobs.`;
const fence = (lang, body) => '```' + lang + '\n' + body + '\n```';
const READ = brief('a lesson already read');
const ANIM = brief('a transverse wave on a rope');
const SIM = 'Shows: a mass on a spring.\nControls: none.\nMoves: the mass oscillates.\nNotice: the period does not depend on the amplitude.';
const UNCHECKED = brief('a lesson the fact audit has not read');
const REPORTED = brief('a lesson the reader reported');
const LATER = brief('a lesson further down the topic');

const project = Number(db.prepare(`INSERT INTO projects (name, content_language) VALUES ('Waves', 'en')`).run().lastInsertRowid);
const node = Number(db.prepare('INSERT INTO nodes (project_id, title, description) VALUES (?, ?, ?)').run(project, 'Transverse waves', 'How a wave moves along a rope.').lastInsertRowid);
const lesson = (seq, status, content, meta = { factChecked: true }, result = null) => Number(db.prepare(
    `INSERT INTO feed_items (node_id, kind, seq, content, meta, status, result) VALUES (?, 'lesson', ?, ?, ?, ?, ?)`,
).run(node, seq, content, JSON.stringify(meta), status, result).lastInsertRowid);

lesson(1, 'consumed', [PROSE, fence('animation', READ)].join('\n\n'));
const l2 = lesson(3, 'ready', [PROSE, fence('animation', ANIM), 'Now the spring.', fence('simulation', SIM), 'The same holds for sound.'].join('\n\n'));
lesson(5, 'ready', [PROSE, fence('animation', UNCHECKED)].join('\n\n'), {});
lesson(7, 'ready', [PROSE, fence('animation', REPORTED)].join('\n\n'), { factChecked: true }, JSON.stringify({ reported: true }));
lesson(9, 'ready', [PROSE, fence('animation', SVG)].join('\n\n'));
const l6 = lesson(11, 'ready', [PROSE, fence('anim', LATER)].join('\n\n'));

const hA = visualBriefHash('animation', ANIM);
const hS = visualBriefHash('p5', SIM);
const hL = visualBriefHash('animation', LATER);
const MODEL = 'stub-model';
const picked = (opts) => { const p = pendingVisual(node, opts); return p ? { type: p.type, kind: p.kind, hash: p.hash, lessonId: p.lessonId } : null; };
const want = (kind, hash, lessonId) => ({ type: 'visual', kind, hash, lessonId });
const eq = (label, got, wanted) => check(label, JSON.stringify(got) === JSON.stringify(wanted), `got ${JSON.stringify(got)}, want ${JSON.stringify(wanted)}`);

section('1. what pendingVisual picks');
check('the setting defaults to on, like the other prepare-ahead switches', getFeedSettings().drawAhead === true, JSON.stringify(getFeedSettings()));
eq('the first undrawn brief of the first unread lesson, read as the renderer reads it', picked(), want('animation', hA, l2));
check('…and it hands over the brief itself, word for word', pendingVisual(node)?.brief === ANIM, JSON.stringify(pendingVisual(node)?.brief));
{
    // The burst asks this of every topic on every pass (pickTarget), so the
    // lessons it reads come from a statement compiled once per shape.
    const realPrepare = db.prepare;
    let compiled = 0;
    db.prepare = function (sql) { if (/FROM feed_items/.test(sql) && /kind = 'lesson'/.test(sql) && /ORDER BY seq/.test(sql)) compiled++; return realPrepare.call(this, sql); };
    // The picks above already compiled the whole-topic shape, so exactly one
    // compile (the near shape) is right: 0 means the counter stopped matching
    // the statement, more means a statement per call or per `near` value.
    // Truthy and falsy `near` of other types must share the two shapes.
    const got = [];
    try { for (const opts of [undefined, { near: null }, { near: 0 }, { near: true }, { near: 1 }, { near: 'yes' }]) got.push(pendingVisual(node, opts)); }
    finally { db.prepare = realPrepare; }
    check('…reading the lessons through statements compiled once per shape, not per call or per value of near', compiled === 1 && got.every((g) => g?.brief === ANIM), `${compiled} compiles over 6 calls, ${got.filter((g) => g?.brief === ANIM).length}/6 found the brief`);
}

setSetting('feed_draw_ahead', 'false');
check('switched off in Settings: nothing is drawn ahead', getFeedSettings().drawAhead === false && pendingVisual(node) === null);
setSetting('feed_draw_ahead', 'true');

setSetting('visual_kinds_off', 'animation');
eq('animations switched off: the simulation beside it is next (`simulation` is a p5 fence)', picked(), want('p5', hS, l2));
setSetting('visual_tier', 'basic');
eq('…and with the model gate at basic, no simulation either', picked(), null);
setSetting('visual_tier', 'full');
setSetting('visual_kinds_off', '');

vb.recordBuildFailure({ hash: hA, kind: 'animation', error: new Error('no <svg> element in the output'), model: MODEL });
eq('a brief this model already failed is not drawn again unasked', picked(), want('p5', hS, l2));
vb.clearBuildFailure(hA);
// A backup model's failure is recorded under the backup's name, and the
// unasked-build verdict compares with today's first choice, so it would say
// "build": the burst would pick the same brief on every pass, a call each time.
vb.recordBuildFailure({ hash: hA, kind: 'animation', error: new Error('no <svg> element in the output'), model: 'backup/model' });
check('a brief a backup model failed passes the unasked-build verdict (it compares with today\'s model)…', vb.autoBuildVerdict({ kind: 'animation', hash: hA }).build === true, JSON.stringify(vb.autoBuildVerdict({ kind: 'animation', hash: hA })));
eq('…but is not drawn ahead either: a failure under any model is left to the reader\'s own press', picked(), want('p5', hS, l2));
vb.clearBuildFailure(hA);

const held = { release: null };
const { task: learnerTask } = tasks.createTask({
    kind: 'visual', label: 'Animation', origin: { surface: 'feed' }, dedupeKey: `visual:${hA}`,
    run: ({ signal }) => new Promise((resolve) => { held.release = resolve; signal.addEventListener('abort', () => resolve({ cancelled: true })); }),
});
await until(() => tasks.findByDedupeKey(`visual:${hA}`));
eq('a brief a person\'s build is already drawing is left to it', picked(), want('p5', hS, l2));
tasks.cancelTask(learnerTask.id);
held.release?.({ cancelled: true });
await until(() => !tasks.findByDedupeKey(`visual:${hA}`));

db.prepare(`INSERT INTO visual_builds (brief_hash, kind, brief, spec, model) VALUES (?, 'animation', ?, ?, ?)`).run(hA, ANIM, SVG, MODEL);
eq('a drawn brief is skipped', picked(), want('p5', hS, l2));
db.prepare('INSERT INTO visual_builds (brief_hash, kind, brief, spec, model) VALUES (?, ?, ?, ?, ?)').run(hS, 'p5', SIM, 'function setup(){} function draw(){ background(0); }', MODEL);
eq('with the near lessons drawn, `near` has nothing (the unchecked lesson waits for its audit)', picked({ near: true }), null);
eq('…while the whole topic still has a brief further down (a reported lesson and a finished SVG are skipped)', picked(), want('animation', hL, l6));
check('…and that later brief came from an `anim` fence', pendingVisual(node)?.brief === LATER);
check('a read lesson\'s brief is never picked', ![hA, hS, hL].includes(visualBriefHash('animation', READ)) && pendingVisual(node)?.hash !== visualBriefHash('animation', READ));
db.prepare('DELETE FROM visual_builds').run();

// The server reads a lesson's fences to find its briefs; the card reads the
// same fences to render them. A fence name one side knows and the other does
// not is a picture drawn for nothing, or one never drawn ahead.
const registrySrc = readFileSync(new URL('../src/components/visuals/registry.ts', import.meta.url), 'utf8');
const aliasBlock = registrySrc.slice(registrySrc.indexOf('const ALIASES'), registrySrc.indexOf('};', registrySrc.indexOf('const ALIASES')));
const clientFences = [...aliasBlock.matchAll(/^\s*'?([\w-]+)'?\s*:\s*'(animation|p5|scene3d)'/gm)].map(m => `${m[1]}=${m[2]}`).sort();
const authorSrc = readFileSync(new URL('../server/visualAuthor.js', import.meta.url), 'utf8');
const serverFences = [...authorSrc.matchAll(/\['([\w-]+)', '(animation|p5|scene3d)'\]/g)].map(m => `${m[1]}=${m[2]}`).sort();
check('the client names animation, p5 and 3D scene fences at all (this check reads its source)',
    ['animation', 'p5', 'scene3d'].every((k) => clientFences.some((f) => f.endsWith('=' + k))), clientFences.join(' '));
eq('the server reads exactly the fence names the card renders as animation, p5 or a 3D scene', serverFences, clientFences);
const { briefsIn } = await import(B + 'visualAuthor.js');
const found = clientFences.map((pair) => {
    const [name, kind] = pair.split('=');
    const got = briefsIn(fence(name, kind === 'p5' ? SIM : ANIM));
    return `${name}=${got[0]?.kind ?? 'none'}`;
}).sort();
eq('…and finds a brief under each of them', found, clientFences);
// …and reads them as the card's Markdown does: react-markdown with the card's
// own remark plugins, rendered here, so the same briefs come out with the same
// text and the drawing is cached under the hash the card asks for.
const markdownSrc = readFileSync(new URL('../src/components/Markdown.tsx', import.meta.url), 'utf8');
check('source: the card still parses with remark-gfm, remark-math and remark-breaks (the plugins this check renders with)', markdownSrc.includes('remarkPlugins={[remarkGfm, remarkMath, remarkBreaks]}'));
// The server parses with the same parser and the two plugins that shape blocks
// (remark-breaks changes only line breaks inside text).
const visualAuthorSrc = readFileSync(new URL('../server/visualAuthor.js', import.meta.url), 'utf8');
check('source: briefsIn parses with remark-parse, remark-gfm and remark-math, as the card does', visualAuthorSrc.includes('unified().use(remarkParse).use(remarkGfm).use(remarkMath)'));
// The card first unwraps a visual fence the model wrapped in another fence;
// this check runs the same repair before it renders.
check('source: the card still unwraps a wrapped visual fence before it parses (this check does the same)', markdownSrc.includes('const unwrapped = unwrapWrappedVisualFences(readable);'));
// …then fixes math typography and gives <timeline> and <details> blank lines
// of their own, in this order, on what it unwrapped (a lesson is no
// side-by-side answer, so `compared.body` is `unwrapped` there).
check('source: the card still runs math typography, then <timeline>, then <details> on the unwrapped text (this check does the same)',
    /expandDetailsTags\(\s*expandTimelineTags\(fixMarkdownMathTypography\(compared\.body\)\),\s*\{ streaming \},?\s*\)/.test(markdownSrc)
    && markdownSrc.includes("{ body: unwrapped, pending: null }"));
check('source: briefsIn runs the same three on its unwrapped text, in the same order', visualAuthorSrc.includes('parseMarkdown(expandDetailsTags(expandTimelineTags(fixMarkdownMathTypography(text)), { streaming: false }))'));
// The card's language is the class's first run of word characters and hyphens.
check('source: the card still reads a fence\'s language as /language-([\\w-]+)/ (this check does the same)', markdownSrc.includes("const match = /language-([\\w-]+)/.exec(className || '');"));
const { unwrapWrappedVisualFences } = await import(new URL('../src/components/visuals/registry.ts', import.meta.url).href);
const { expandDetailsTags } = await import(new URL('../src/utils/details.ts', import.meta.url).href);
const { expandTimelineTags } = await import(new URL('../src/utils/timeline.ts', import.meta.url).href);
const { fixMarkdownMathTypography } = await import(new URL('../src/utils/mathText.ts', import.meta.url).href);
const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
const { default: ReactMarkdown } = await import('react-markdown');
const remarkPlugins = await Promise.all(['remark-gfm', 'remark-math', 'remark-breaks'].map(async (name) => (await import(name)).default));
const clientKind = new Map(clientFences.map(p => p.split('=')));
const cardBriefs = (md) => {
    const seen = [];
    const code = ({ className, children }) => {
        const lang = /language-([\w-]+)/.exec(className || '')?.[1]?.toLowerCase();
        if (lang && clientKind.has(lang)) seen.push(`${clientKind.get(lang)}:${String(children).trim()}`);
        return null;
    };
    const prepared = expandDetailsTags(expandTimelineTags(fixMarkdownMathTypography(unwrapWrappedVisualFences(md))), { streaming: false });
    renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins, components: { code } }, prepared));
    return seen;
};
const indentIn = (text, pad) => text.split('\n').map(l => pad + l).join('\n');
const SHAPES = {
    'at the top level': `Intro.\n\n\`\`\`animation\n${ANIM}\n\`\`\`\n`,
    'inside a list item, indented': `1. First step.\n2. Then watch:\n\n   \`\`\`animation\n${indentIn(ANIM, '   ')}\n   \`\`\`\n\n3. Last step.\n`,
    'with a space before the name': `\`\`\` p5\n${SIM}\n\`\`\`\n`,
    'after a code fence holding a fence line': `\`\`\`text\nwrite it as:\n\`\`\`p5 here\nnot a brief\n\`\`\`\n\n\`\`\`p5\n${SIM}\n\`\`\`\n`,
    'in a tilde fence': `Intro.\n\n~~~animation\n${ANIM}\n~~~\n`,
    'after a longer fence that shows one as an example (not drawn)': `\`\`\`\`text\n\`\`\`animation\n${ANIM}\n\`\`\`\n\`\`\`\`\n\n\`\`\`p5\n${SIM}\n\`\`\`\n`,
    'closed by a longer run of its own mark': `\`\`\`animation\n${ANIM}\n\`\`\`\`\`\n`,
    'left open at the end of the lesson': `Intro.\n\n\`\`\`p5\n${SIM}\n`,
    'wrapped in a text fence (the card unwraps it)': `\`\`\`text\n\`\`\`animation\n${ANIM}\n\`\`\`\n\`\`\`\n`,
    'inside a list item, four columns in after a blank line': `- Then watch:\n\n    \`\`\`p5\n${indentIn(SIM, '    ')}\n    \`\`\`\n`,
    'on a list item\'s own line': `1. \`\`\`p5\n${indentIn(SIM, '   ')}\n   \`\`\`\n`,
    'after a fence its list item left open (the item ends it)': `1. Example:\n\n   ~~~text\n   example\n\n\`\`\`p5\n${SIM}\n\`\`\`\n`,
    // A tab is indentation to the next multiple of four columns, not one character.
    'inside a list item, set in by a tab': `- Then watch:\n\n\t\`\`\`p5\n${indentIn(SIM, '\t')}\n\t\`\`\`\n`,
    'on a list item\'s own line after a tab (its text starts at column four)': `-\t\`\`\`p5\n${indentIn(SIM, '    ')}\n    \`\`\`\n`,
    'set in two spaces, with a tab-led line in it (the tab keeps its last two columns)': `Intro.\n\n  ~~~p5\n${indentIn(SIM, '  ')}\n\tThe spring is light.\n  ~~~\n`,
    'with a tab-led fence line in it (four columns in, so not its closer)': `~~~p5\n${SIM}\n\t~~~\nThe spring is light.\n~~~\n`,
    // Read by the card's own parser, so every container counts as the card counts it.
    'at its item\'s text after a nested item (the outer item stays open)': `100. Parent\n     - Child\n\n     ~~~animation\n${indentIn(ANIM, '     ')}\n     ~~~\n`,
    'inside a quote': `> Watch:\n>\n> ~~~animation\n${indentIn(ANIM, '> ')}\n> ~~~\n`,
    'inside a list item inside a quote': `> 1. Watch:\n>\n>    ~~~p5\n${indentIn(SIM, '>    ')}\n>    ~~~\n`,
    // The card's repairs before its parse: the language's first word, and
    // blank lines around a <details> tag.
    'named with a dot (```p5.js)': `Intro.\n\n\`\`\`p5.js\n${SIM}\n\`\`\`\n`,
    // The parser decodes a character reference or a backslash escape in the name.
    'named with a character reference (```p&#53;)': `Intro.\n\n\`\`\`p&#53;\n${SIM}\n\`\`\`\n`,
    'named with an escaped hyphen (```svg\\-anim)': `Intro.\n\n\`\`\`svg\\-anim\n${ANIM}\n\`\`\`\n`,
    'right after a <details> summary, no blank line': `<details><summary>Watch</summary>\n\`\`\`animation\n${ANIM}\n\`\`\`\n</details>\n`,
};
for (const [shape, md] of Object.entries(SHAPES)) {
    const card = cardBriefs(md);
    const server = briefsIn(md).map(b => `${b.kind}:${b.brief}`);
    check(`a brief ${shape} is found as the card finds it, with the same text`, card.length === 1 && JSON.stringify(server) === JSON.stringify(card), `card ${JSON.stringify(card)}\n        server ${JSON.stringify(server)}`);
}
// A fence the card shows as code is no brief: drawing it is a model call for
// a picture nobody sees.
const NOT_FENCES = {
    'four columns in at the top level (indented code)': `Intro.\n\n    ~~~animation\n${indentIn(ANIM, '    ')}\n    ~~~\n`,
    'a tab in at the top level (indented code)': `Intro.\n\n\t~~~animation\n${indentIn(ANIM, '\t')}\n\t~~~\n`,
    'inside an HTML comment': `Intro.\n\n<!--\n~~~animation\n${ANIM}\n~~~\n-->\n`,
    'inside a math block': `$$\n~~~animation\n${ANIM}\n~~~\n$$\n`,
    'named by a word that only starts like one (```p5x)': `Intro.\n\n\`\`\`p5x\n${SIM}\n\`\`\`\n`,
    'named by a reference to such a word (```p&#53;x)': `Intro.\n\n\`\`\`p&#53;x\n${SIM}\n\`\`\`\n`,
};
for (const [shape, md] of Object.entries(NOT_FENCES)) {
    const card = cardBriefs(md);
    const server = briefsIn(md);
    check(`a fence ${shape} is not drawn, as the card does not draw it`, card.length === 0 && server.length === 0, `card ${JSON.stringify(card)}\n        server ${JSON.stringify(server)}`);
}
// The look that spares most lessons the parse takes a long run of tildes as
// one marker: one free to end anywhere in the run retried every split of it
// (about 6 s for 2,000 tildes; this is 2,500).
{
    const longRun = `A line of ${'~'.repeat(2500)} and words.\n\n\`\`\`animation\n${ANIM}\n\`\`\`\n`;
    const started = performance.now();
    const got = briefsIn(longRun);
    const took = performance.now() - started;
    check('a lesson with a line of 2,500 tildes is read in well under a second, and the brief after it still found', took < 1000 && got.length === 1 && got[0].kind === 'animation', `${Math.round(took)} ms, ${JSON.stringify(got.map(b => b.kind))}`);
}

section('2. drawAhead');
vb.recordBuildFailure({ hash: hA, kind: 'animation', error: new Error('an old failure'), model: 'another/model' });
mode = 'draw';
drawCalls.length = 0;
const drawn = await drawAhead({ kind: 'animation', brief: ANIM, hash: hA });
check('one model call draws it', drawCalls.length === 1, `${drawCalls.length} calls`);
check('the drawing is cached under the brief\'s hash (the card\'s lookup finds it)', /<svg/.test(getCachedVisual(hA)?.spec || '') && drawn?.spec === getCachedVisual(hA)?.spec, JSON.stringify(drawn));
check('…and an old failure on record is cleared', vb.buildFailure(hA) === null, JSON.stringify(vb.buildFailure(hA)));
check('…and nothing is left marked as drawing', drawingAhead(hA) === null);
eq('so pendingVisual moves on', picked(), want('p5', hS, l2));

mode = 'junk';
drawCalls.length = 0;
const junk = await drawAhead({ kind: 'p5', brief: SIM, hash: hS });
check('a drawing the model got wrong is returned as failed, not thrown', junk?.failed === true && drawCalls.length === 1, JSON.stringify(junk));
check('…recorded against this model, with the reason', vb.buildFailure(hS)?.model === MODEL && /setup/.test(vb.buildFailure(hS)?.reason || ''), JSON.stringify(vb.buildFailure(hS)));
check('…and not cached', !getCachedVisual(hS));
check('…so it is not picked again', pendingVisual(node)?.hash !== hS, JSON.stringify(picked()));

mode = 'busy';
drawCalls.length = 0;
let thrown = null;
try { await drawAhead({ kind: 'animation', brief: LATER, hash: hL }); } catch (err) { thrown = err; }
check('an endpoint that is down is thrown to drawAhead\'s caller (the burst\'s step catches it: see its own checks below)', !!thrown, 'nothing thrown');
// The AI layer's own tries on a 503, one attempt's worth (the retry below
// counts in these).
const perAttempt = drawCalls.length;
check('…after the AI layer\'s own tries (one attempt\'s worth of calls is known)', perAttempt >= 1, String(perAttempt));
check('…and records nothing against the brief', vb.buildFailure(hL) === null, JSON.stringify(vb.buildFailure(hL)));
check('…so it is drawn once the endpoint is back', pendingVisual(node)?.hash === hL, JSON.stringify(picked()));

mode = 'hold'; holdThen = 'draw';
drawCalls.length = 0;
const ac = new AbortController();
const cancelling = drawAhead({ kind: 'animation', brief: LATER, hash: hL, signal: ac.signal });
await until(() => drawCalls.length === 1);
check('while it runs, the brief is marked as drawing', !!drawingAhead(hL));
check('…and pendingVisual does not pick it a second time', pendingVisual(node)?.hash !== hL, JSON.stringify(picked()));
ac.abort();
release?.();
const cancelled = await cancelling.catch(err => ({ threw: err.message }));
check('a cancelled drawing ends quietly', cancelled?.cancelled === true, JSON.stringify(cancelled));
check('…records nothing and caches nothing', vb.buildFailure(hL) === null && !getCachedVisual(hL));

section('3. a card that looks while the drawing runs joins it');
const { createApp } = await import('../server/app.js');
const appServer = createServer(createApp());
await new Promise(r => appServer.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${appServer.address().port}`;
/** POST to the authoring endpoint and collect its SSE frames as they arrive. */
const post = (body, frames) => fetch(`${base}/api/ai/visual/author`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
}).then(async (res) => {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let at;
        while ((at = buf.indexOf('\n\n')) !== -1) {
            const line = buf.slice(0, at); buf = buf.slice(at + 2);
            if (line.startsWith('data: ')) frames.push(JSON.parse(line.slice(6)));
        }
    }
    return res.headers.get('x-build-key');
});
/** The card's lookup on mount: the cache, or a drawing already running. */
const lookup = (kind, text, frames) => post({ kind, brief: text, cacheOnly: true }, frames);
/** The card's Draw it: the same request, asking for the drawing. */
const press = (kind, text, frames) => post({ kind, brief: text }, frames);

mode = 'hold'; holdThen = 'draw';
drawCalls.length = 0;
const ahead = drawAhead({ kind: 'animation', brief: LATER, hash: hL });
await until(() => drawCalls.length === 1);
const frames = [];
const looked = lookup('animation', LATER, frames);
await until(() => frames.some(f => f.status === 'running'));
check('the lookup is told the drawing is running', frames.some(f => f.status === 'running'), JSON.stringify(frames));
await until(() => frames.some(f => typeof f.progress === 'number' || typeof f.thinking === 'number'), 1500);
check('…and how far it has got', frames.some(f => typeof f.progress === 'number'), JSON.stringify(frames));
check('…and it has not ended as a miss', !frames.some(f => f.miss));
release();
const key = await looked;
await ahead;
const done = frames.find(f => f.done);
check('then it gets the drawing', !!done && /<svg/.test(done.spec || ''), JSON.stringify(frames.slice(-2)));
check('…from the same single model call', drawCalls.length === 1, `${drawCalls.length} calls`);
check('…and the answer names its build, as every lookup does', key === `visual:${hL}`, String(key));
const again = [];
await lookup('animation', LATER, again);
check('the next lookup answers from the cache', again.length === 1 && again[0].done && again[0].cached === true, JSON.stringify(again));

const SIM2 = 'Shows: a pendulum.\nMoves: it swings.\nNotice: the period stays the same.';
const hS2 = visualBriefHash('p5', SIM2);
mode = 'hold'; holdThen = 'junk';
drawCalls.length = 0;
const failing = drawAhead({ kind: 'p5', brief: SIM2, hash: hS2 });
await until(() => drawCalls.length === 1);
const failFrames = [];
const lookedFail = lookup('p5', SIM2, failFrames);
await until(() => failFrames.some(f => f.status === 'running'));
release();
await lookedFail;
await failing;
const miss = failFrames.find(f => f.miss);
check('a joined drawing that fails ends as a miss, not an error', !!miss && !failFrames.some(f => f.error), JSON.stringify(failFrames));
check('…naming why, so the card can say its last drawing failed', /setup/.test(miss?.lastError || ''), JSON.stringify(miss));

// A press of Draw it while the drawing runs (between the card's lookup and
// the feed starting the drawing) joins it as well: one picture, one call.
const PRESSED = brief('a standing wave between two posts');
const hP = visualBriefHash('animation', PRESSED);
mode = 'hold'; holdThen = 'draw';
drawCalls.length = 0;
const aheadP = drawAhead({ kind: 'animation', brief: PRESSED, hash: hP });
await until(() => drawCalls.length === 1);
const pressFrames = [];
const pressed = press('animation', PRESSED, pressFrames);
await until(() => pressFrames.some(f => f.status === 'running'));
check('a press while the drawing runs joins it: it is told the drawing is running', pressFrames.some(f => f.status === 'running'), JSON.stringify(pressFrames));
release();
await pressed;
await aheadP;
check('…then gets the drawing', pressFrames.some(f => f.done && /<svg/.test(f.spec || '')), JSON.stringify(pressFrames.slice(-2)));
check('…and the model was called once, not once more for the press', drawCalls.length === 1, `${drawCalls.length} calls`);

const SIM3 = 'Shows: two pendulums joined by a spring.\nMoves: the swing passes from one to the other.\nNotice: the total stays the same.';
const hS3 = visualBriefHash('p5', SIM3);
mode = 'hold'; holdThen = 'junk';
drawCalls.length = 0;
const failingP = drawAhead({ kind: 'p5', brief: SIM3, hash: hS3 });
await until(() => drawCalls.length === 1);
const pressFail = [];
const pressedFail = press('p5', SIM3, pressFail);
await until(() => pressFail.some(f => f.status === 'running'));
release();
await pressedFail;
await failingP;
const pressError = pressFail.find(f => f.error);
check('a press joined to a drawing that fails gets an error, not a miss (the card reads a miss as an empty drawing)', !!pressError && !pressFail.some(f => f.miss), JSON.stringify(pressFail));
check('…naming why', /setup/.test(pressError?.error || ''), JSON.stringify(pressError));
check('…and still one model call', drawCalls.length === 1, `${drawCalls.length} calls`);

// A transient failure gets its one retry inside drawAhead, with the drawing
// still listed through the wait: a card that looks then joins the second try
// instead of missing it and offering a press that would pay again.
const { isTransient } = await import(B + 'feedGen.js');
const RETRIED = brief('a wave that reflects at a wall');
const hR = visualBriefHash('animation', RETRIED);
mode = 'draw'; busyFor = perAttempt;
drawCalls.length = 0;
const asked = [];
const retryOn = (delayMs) => ({ when: (err) => { asked.push(String(err?.message || '')); return isTransient(err); }, delayMs });
const retrying = drawAhead({ kind: 'animation', brief: RETRIED, hash: hR, retry: retryOn(600) })
    .catch(err => ({ threw: String(err?.message || err) }));
await until(() => asked.length === 1);
check('a 503 that outlasted the AI layer\'s own tries is offered for the one retry, as transient', asked.length === 1 && /503/.test(asked[0]), JSON.stringify(asked));
check('…and through the wait the brief is still listed as drawing', !!drawingAhead(hR) && drawCalls.length === perAttempt, `listed ${!!drawingAhead(hR)}, ${drawCalls.length} calls`);
const waitFrames = [];
const lookedWait = lookup('animation', RETRIED, waitFrames);
await until(() => waitFrames.some(f => f.status === 'running'));
check('…so a lookup during the wait joins it, not a miss', waitFrames.some(f => f.status === 'running') && !waitFrames.some(f => f.miss), JSON.stringify(waitFrames));
const retriedOut = await retrying;
await lookedWait;
check('the second try draws it, and the lookup gets that drawing', /<svg/.test(retriedOut?.spec || '') && waitFrames.some(f => f.done && f.spec === retriedOut.spec), JSON.stringify(waitFrames.slice(-2)));
check('…in exactly one more try', asked.length === 1 && drawCalls.length === perAttempt + 1, `asked ${asked.length}, ${drawCalls.length} calls`);
check('…recording no failure', vb.buildFailure(hR) === null, JSON.stringify(vb.buildFailure(hR)));

// A card that joined the first try has seen how far it got; when that try
// fails and the retry waits, the card is told the drawing runs again, not left
// showing the first try's count through the wait.
const REDRAWN = brief('a wave that slows in shallow water');
const hRedrawn = visualBriefHash('animation', REDRAWN);
mode = 'hold'; holdThen = 'junk';
drawCalls.length = 0;
const redrawing = drawAhead({ kind: 'animation', brief: REDRAWN, hash: hRedrawn, retry: { when: () => true, delayMs: 400 } })
    .catch(err => ({ threw: String(err?.message || err) }));
await until(() => drawCalls.length === 1);
const firstTry = [];
const lookedFirst = lookup('animation', REDRAWN, firstTry);
await until(() => firstTry.some(f => typeof f.progress === 'number'));
mode = 'draw';
release();
// Only after a progress frame: with none (-1) any 'running' frame would do.
const toldAgain = () => {
    const progressAt = firstTry.findIndex(f => typeof f.progress === 'number');
    return progressAt >= 0 && progressAt < firstTry.findLastIndex(f => f.status === 'running');
};
await until(toldAgain);
check('a card that joined a first try that failed is told, during the retry\'s wait, that the drawing runs again', toldAgain() && drawCalls.length === 1, `${drawCalls.length} calls, frames ${JSON.stringify(firstTry)}`);
const redrawnOut = await redrawing;
await lookedFirst;
check('…and gets the second try\'s drawing', /<svg/.test(redrawnOut?.spec || '') && firstTry.some(f => f.done && f.spec === redrawnOut.spec), JSON.stringify(firstTry.slice(-2)));

const DOWN = brief('a wave meeting a denser rope');
const hD = visualBriefHash('animation', DOWN);
mode = 'busy';
drawCalls.length = 0; asked.length = 0;
let downThrown = null;
const down = drawAhead({ kind: 'animation', brief: DOWN, hash: hD, retry: retryOn(600) }).catch((err) => { downThrown = err; });
// A press that joins during the wait hears how it ended, in words fit to
// show: the endpoint's status, never its address or what it answered.
await until(() => asked.length === 1);
const downFrames = [];
const pressedDown = press('animation', DOWN, downFrames);
await down;
await pressedDown;
check('an endpoint still down after the retry is thrown after that one retry, no more', !!downThrown && asked.length === 2 && drawCalls.length === 2 * perAttempt, `thrown ${!!downThrown}, asked ${asked.length}, ${drawCalls.length} calls`);
check('…recording nothing, and nothing left listed', vb.buildFailure(hD) === null && drawingAhead(hD) === null);
const downError = downFrames.find(f => f.error);
check('a press joined to it gets an error, not a miss', !!downError && !downFrames.some(f => f.miss), JSON.stringify(downFrames));
check('…saying the model had a problem on its side, without its address or its reply', /problem on its side/.test(downError?.error || '') && !/127\.0\.0\.1|https?:|model is busy/.test(JSON.stringify(downError)), JSON.stringify(downError));

// A 504 says nothing recordBuildFailure's own outage test knows ("504",
// "upstream"), but the retry test calls it transient: still the endpoint's,
// so it is thrown and never recorded against the brief.
const GATE = brief('a wave passing under a bridge');
const hG = visualBriefHash('animation', GATE);
mode = 'gateway';
drawCalls.length = 0; asked.length = 0;
let gateThrown = null;
const gateOut = await drawAhead({ kind: 'animation', brief: GATE, hash: hG, retry: retryOn(50) }).catch((err) => { gateThrown = err; return null; });
check('a gateway timeout the retry test calls transient is thrown after its retry, not returned as the model\'s failure', !!gateThrown && asked.length === 2, `thrown ${!!gateThrown}, asked ${asked.length}, out ${JSON.stringify(gateOut)}`);
check('…and recorded against nothing', vb.buildFailure(hG) === null, JSON.stringify(vb.buildFailure(hG)));

// The retry's wait ends when the feed is stopped: the brief is let go at
// once, not after the wait, so a card's lookup does not join a dead drawing.
const WAITED = brief('a wave on a slinky');
const hW = visualBriefHash('animation', WAITED);
mode = 'busy';
drawCalls.length = 0; asked.length = 0;
const stopWait = new AbortController();
const waiting = drawAhead({ kind: 'animation', brief: WAITED, hash: hW, signal: stopWait.signal, retry: retryOn(60_000) }).catch(err => ({ threw: String(err?.message || err) }));
await until(() => asked.length === 1);
stopWait.abort();
// "At once" is the race: 3 s against a 60 s wait, so a wait that outlives the
// stop answers 'still waiting' however loaded the machine is.
const waitedOut = await Promise.race([waiting, new Promise(r => setTimeout(() => r('still waiting'), 3000))]);
check('a feed stopped during the retry\'s wait ends the drawing at once, cancelled', waitedOut?.cancelled === true, JSON.stringify(waitedOut));
check('…and lets go of the brief', drawingAhead(hW) === null);

// A press that joined the feed's drawing still wants its picture when the
// feed's run is stopped: it gets a build of its own, on the same stream.
const STOPPED = brief('a wave on a string fixed at both ends');
const hT = visualBriefHash('animation', STOPPED);
mode = 'hold'; holdThen = 'draw';
drawCalls.length = 0;
const stopFeed = new AbortController();
const aheadT = drawAhead({ kind: 'animation', brief: STOPPED, hash: hT, signal: stopFeed.signal });
await until(() => drawCalls.length === 1);
const stopFrames = [];
const pressedStop = press('animation', STOPPED, stopFrames);
const lookStop = [];
const lookedStop = lookup('animation', STOPPED, lookStop);
const bothJoined = await until(() => stopFrames.some(f => f.status === 'running') && lookStop.some(f => f.status === 'running'));
check('a press and a lookup of a brief the feed is drawing both join that drawing before it is stopped (each told it runs, no model call of their own)', bothJoined && drawCalls.length === 1, `press ${JSON.stringify(stopFrames)}, lookup ${JSON.stringify(lookStop)}, ${drawCalls.length} calls`);
mode = 'draw';
stopFeed.abort();
const aheadTOut = await aheadT;
await pressedStop;
await lookedStop;
release();
check('the feed\'s own drawing ends cancelled', aheadTOut?.cancelled === true, JSON.stringify(aheadTOut));
check('a press joined to a drawing the feed stopped gets its picture from a build of its own', stopFrames.some(f => f.done && /<svg/.test(f.spec || '')) && !stopFrames.some(f => f.cancelled || f.error), JSON.stringify(stopFrames.slice(-3)));
check('…one more model call, the press\'s', drawCalls.length === 2, `${drawCalls.length} calls`);
check('a lookup joined to it ends as a miss, starting nothing', lookStop.some(f => f.miss) && !lookStop.some(f => f.done || f.cancelled), JSON.stringify(lookStop));

// A drawing whose own bookkeeping throws (here its retry test) rejects rather
// than resolving: every stream joined to it still ends, never left open.
const BROKEN = brief('a standing wave with its nodes marked');
const hB = visualBriefHash('animation', BROKEN);
mode = 'hold'; holdThen = 'junk';
drawCalls.length = 0;
const aheadB = drawAhead({ kind: 'animation', brief: BROKEN, hash: hB, retry: { when() { throw new Error('a retry test that breaks'); }, delayMs: 0 } })
    .then(out => ({ out }), error => ({ error }));
await until(() => drawCalls.length === 1);
const brokenLook = [];
const brokenPress = [];
const lookedB = lookup('animation', BROKEN, brokenLook);
const pressedB = press('animation', BROKEN, brokenPress);
await until(() => brokenLook.some(f => f.status === 'running') && brokenPress.some(f => f.status === 'running'));
release();
const endedB = await Promise.race([Promise.all([lookedB, pressedB]).then(() => true), tick(4000).then(() => false)]);
const aheadBOut = await aheadB;
check('a drawing whose bookkeeping throws rejects to the feed', aheadBOut.error?.message === 'a retry test that breaks', JSON.stringify(aheadBOut));
check('…and a lookup and a press joined to it both end', endedB, `lookup ${JSON.stringify(brokenLook)}\n        press ${JSON.stringify(brokenPress)}`);
check('…the lookup as a miss, the press with a message fit to show', brokenLook.at(-1)?.miss === true && typeof brokenPress.at(-1)?.error === 'string' && !/retry test/.test(brokenPress.at(-1).error), `lookup ${JSON.stringify(brokenLook.at(-1))}\n        press ${JSON.stringify(brokenPress.at(-1))}`);
release();
mode = 'draw';
appServer.closeAllConnections?.();
await new Promise(r => appServer.close(r));

section('4. the feed\'s task names the build it is drawing');
const handle = tasks.registerExternal({ kind: 'feed', label: 'Your next lessons', origin: { surface: 'app', job: 'feed' }, cancel: () => { } });
const chip = () => tasks.listTasks().find(t => t.id === handle.id);
check('a feed task names no build by default', chip()?.buildKey === null, JSON.stringify(chip()?.buildKey));
handle.building?.(`visual:${hA}`);
check('while it draws a brief, it carries that brief\'s build key', chip()?.buildKey === `visual:${hA}`, JSON.stringify(chip()?.buildKey));
// Asked while the key is on the task: that is when a lookup would find it.
check('a build key on a feed task is not a dedupe key: a lookup never attaches to the feed\'s own stream', tasks.findByDedupeKey(`visual:${hA}`) === null, JSON.stringify(tasks.findByDedupeKey(`visual:${hA}`)?.id));
handle.building?.(null);
check('…and drops it when the step ends', chip()?.buildKey === null, JSON.stringify(chip()?.buildKey));
handle.finish();

section('5. runBurst asks for it in the right places');
const src = readFileSync(new URL('../server/feedGen.js', import.meta.url), 'utf8');
const burst = src.slice(src.indexOf('async function runBurst()'), src.indexOf('export async function generateForNode'));
const wantedFind = burst.slice(burst.indexOf('let hit = pickTarget(wanted'), burst.indexOf('const wantedOpen'));
// Both must be there before their order means anything: indexOf is -1 for a
// guard that was taken out, and -1 comes first.
const creatingAt = wantedFind.indexOf('if (creating)');
const drawAt = wantedFind.indexOf('pendingVisual(');
check('a topic the reader opened draws the part they are on before writing the next',
    /pendingVisual\(f\.nodeId/.test(wantedFind) && drawAt !== -1, wantedFind.slice(0, 400));
check('…never while a course is being created (only teaching steps run then)', creatingAt !== -1 && drawAt !== -1 && creatingAt < drawAt, `creating ${creatingAt}, draw ${drawAt}`);
check('…and the part they are on comes before the next step to write', /return near \?\? step \?\?/.test(wantedFind), wantedFind.slice(0, 400));
const nearAt = burst.search(/pickTarget\(teachable, f => pendingVisual\(f\.nodeId, \{ near: true \}\)\)/);
const writeAt = burst.indexOf('if (!hit && !buffer.full)');
check('the next unread lessons of the focus window are drawn before more lessons are written', nearAt !== -1 && writeAt !== -1 && nearAt < writeAt, `near ${nearAt}, write ${writeAt}`);
const farAt = burst.search(/pickTarget\(teachable, f => pendingVisual\(f\.nodeId\)\)/);
const practiceAt = burst.indexOf('m?.type === \'practice\'');
const widgetAt = burst.indexOf('pendingWidget(f.nodeId)');
check('…and the rest of the topic\'s briefs later: after the paper exercise, before the widget builds',
    practiceAt !== -1 && farAt !== -1 && widgetAt !== -1 && practiceAt < farAt && farAt < widgetAt, `practice ${practiceAt}, far ${farAt}, widget ${widgetAt}`);
check('the step names what it does on the chip, and carries the build key while it draws',
    /missing\.type === 'visual' \? \(missing\.kind === 'p5' \? 'drawing simulation' : missing\.kind === 'scene3d' \? 'drawing 3D model' : 'drawing animation'\)/.test(burst)
    && /handle\.building\(missing\.type === 'visual' \? `visual:\$\{missing\.hash\}` : null\)/.test(burst));
const one = src.slice(src.indexOf('async function generateOne'), src.indexOf("if (missing.type === 'widget')"));
check('generateOne hands a missing drawing to drawAheadStep', /if \(missing\.type === 'visual'\) return drawAheadStep\(f, missing, signal\);/.test(one), one.slice(-300));
const step = src.slice(src.indexOf('export async function drawAheadStep'), src.indexOf('const DRAW_AHEAD_PAUSE_MS'));
check('the step draws through drawAhead, handing it the feed\'s one transient retry (never for a rate limit or a refused account)', step.length > 0 && /await drawAhead\(/.test(step) && /retry: \{ when: \(err\) => isTransient\(err, signal\) && !rateLimited\(err\) && !refusedTheAccount\(err\), delayMs: RETRY_DELAY_MS \}/.test(step), step.slice(0, 400));
const gen = src.slice(src.indexOf('async function generateStep'), src.indexOf('const interactiveWorkActive'));
check('…and generateStep does not retry a drawing a second time around it', /if \(missing\.type === 'visual' \|\| !isTransient\(err, signal\)\) throw err;/.test(gen), gen.slice(0, 500));
const route = readFileSync(new URL('../server/routes/visuals.js', import.meta.url), 'utf8');
const front = route.slice(route.indexOf('function answerBuildRequest'), route.indexOf('function trackedBuild'));
const [taskAt, aheadAt, missAt] = ['findByDedupeKey', 'drawingAhead(', 'if (cacheOnly && !error)'].map(s => front.indexOf(s));
check('the endpoint joins a drawing ahead for a lookup and a press alike (never a repair), after a running task',
    /const ahead = !error \? drawingAhead\(hash\) : null;/.test(front) && taskAt >= 0 && aheadAt >= 0 && missAt >= 0 && taskAt < aheadAt && aheadAt < missAt,
    `task ${taskAt}, ahead ${aheadAt}, miss ${missAt}`);

section('6. the burst\'s drawing step');
// A lesson whose brief is undrawn, so pendingVisual has something to offer
// whenever drawing ahead is not waiting.
const WAITS = brief('a wave reflected at a wall');
lesson(13, 'ready', [PROSE, fence('animation', WAITS)].join('\n\n'));
const target = { title: 'Transverse waves', nodeId: node };
const asMissing = (text) => ({ type: 'visual', kind: 'animation', brief: text, hash: visualBriefHash('animation', text) });
// The step's own words say how long drawing ahead waits.
const warned = [];
const realWarn = console.warn;
const stepQuietly = async (missing, signal) => {
    console.warn = (...parts) => { warned.push(parts.join(' ')); };
    try { await drawAheadStep(target, missing, signal); return null; }
    catch (err) { return err; }
    finally { console.warn = realWarn; }
};
vb.resetUnaskedBuildsForTest();
resetDrawAheadPauseForTest();
check('with nothing in the way, pendingVisual offers a brief', pendingVisual(node) !== null);

mode = 'gateway';
const GW1 = asMissing(brief('a pulse on a long spring'));
drawCalls.length = 0; warned.length = 0;
const gw1 = await stepQuietly(GW1);
check('an endpoint still failing after the retry does not throw into the burst (the next lesson is still written)', gw1 === null && drawCalls.length >= 2, `threw ${gw1?.message}, ${drawCalls.length} calls`);
check('…records nothing against the brief', vb.buildFailure(GW1.hash) === null, JSON.stringify(vb.buildFailure(GW1.hash)));
check('…and drawing ahead waits: pendingVisual offers nothing', pendingVisual(node) === null, JSON.stringify(picked()));
check('…for 5 minutes the first time', warned.some(w => /waits 5 min/.test(w)), JSON.stringify(warned));
warned.length = 0;
const gw2 = await stepQuietly(asMissing(brief('a pulse on a short spring')));
check('…and for longer the next time in a row', gw2 === null && warned.some(w => /waits 10 min/.test(w)), JSON.stringify(warned));
mode = 'draw';
await stepQuietly(asMissing(brief('a pulse on a slack rope')));
mode = 'gateway'; warned.length = 0;
await stepQuietly(asMissing(brief('a pulse on a taut rope')));
check('…a drawing that works in between starts the count again', warned.some(w => /waits 5 min/.test(w)), JSON.stringify(warned));
resetDrawAheadPauseForTest();
check('once the wait is over, drawing ahead goes on', pendingVisual(node) !== null);

check('the wait doubles from 5 minutes and stops at an hour',
    [1, 2, 3, 4, 5, 6, 12].map(n => drawAheadPauseAfter(n) / 60000).join() === '5,10,20,40,60,60,60',
    [1, 2, 3, 4, 5, 6, 12].map(n => drawAheadPauseAfter(n) / 60000).join());

// A refused key or an account out of credit: the drawing (a reasoning call
// with a large answer budget) can be refused credit a short lesson call still
// gets, so it holds back no lesson either.
mode = 'refused';
const REF = asMissing(brief('a pulse crossing a knot'));
drawCalls.length = 0; warned.length = 0;
const refused = await stepQuietly(REF);
check('a refused account does not throw into the burst (the next lesson is still written)', refused === null && drawCalls.length === 1, `threw ${refused?.message}, ${drawCalls.length} calls`);
check('…is recorded against no brief (it is drawn once the key is fixed)', vb.buildFailure(REF.hash) === null, JSON.stringify(vb.buildFailure(REF.hash)));
check('…and makes drawing ahead wait, as an endpoint failure does', pendingVisual(node) === null && warned.some(w => /refused the account.*waits 5 min/.test(w)), JSON.stringify(warned));
check('a refusal is read as the burst reads every status: 401 and 402 tagged or in the message, never a host\'s digits',
    vb.refusedTheAccount(Object.assign(new Error('x'), { status_code: 402 })) && vb.refusedTheAccount(new Error('Chat request failed (401)'))
    && !vb.refusedTheAccount(new Error('POST https://h.example/failed (401)/v1 failed (500)')) && !vb.refusedTheAccount(new Error('Chat request failed (429)'))
    && httpStatusOf(new Error('POST https://h.example/failed (401)/v1 failed (500)')) === 500);
resetDrawAheadPauseForTest();
// A refusal the stream reports once it has started, in words the outage test
// reads as transient ("overloaded"): still the account's, so no second try.
vb.resetUnaskedBuildsForTest(); // the steps above spent the hour's unasked builds
mode = 'refusedMidStream';
const REF2 = asMissing(brief('a pulse crossing a second knot'));
drawCalls.length = 0; warned.length = 0;
const refusedMid = await stepQuietly(REF2);
check('a refusal (402) the stream reports, worded like an outage, gets no try of drawing ahead\'s own: one call', refusedMid === null && drawCalls.length === 1, `threw ${refusedMid?.message}, ${drawCalls.length} calls`);
check('…is recorded against no brief, and makes drawing ahead wait as a refusal', vb.buildFailure(REF2.hash) === null && pendingVisual(node) === null && warned.some(w => /refused the account.*waits 5 min/.test(w)), JSON.stringify(warned));
resetDrawAheadPauseForTest();

// A rate limit the AI layer's own tries did not outlast (a 429 with no body,
// so not "no balance"): neither the brief's nor transient, and still no
// lesson waits for it.
mode = 'limited';
const LIM = pendingVisual(node);
drawCalls.length = 0; warned.length = 0;
const limited = await stepQuietly(LIM);
const limitedCalls = drawCalls.length;
check('a rate limit that outlasted the AI layer\'s tries does not throw into the burst (the next lesson is still written)', limited === null && drawCalls.length >= 1, `threw ${limited?.message}, ${drawCalls.length} calls`);
check('…is recorded against no brief', vb.buildFailure(LIM.hash) === null, JSON.stringify(vb.buildFailure(LIM.hash)));
check('…and makes drawing ahead wait', pendingVisual(node) === null && warned.some(w => /recorded against nothing, waits 5 min/.test(w)), JSON.stringify(warned));
for (let i = 0; i < 2; i++) { endDrawAheadWaitForTest(); await stepQuietly(LIM); }
endDrawAheadWaitForTest();
check('…and never passes the brief over: only a transient failure counts against it', pendingVisual(node)?.hash === LIM.hash, JSON.stringify(picked()));
resetDrawAheadPauseForTest();

// The same limit in words, as most endpoints send it: the retry test reads
// "rate limit" as transient, and still it is the account's, not the brief's.
mode = 'limitedWords';
drawCalls.length = 0; warned.length = 0;
const worded = await stepQuietly(LIM);
check('a rate limit in words gets no try of drawing ahead\'s own after the AI layer\'s (as many calls as the bare 429), and does not throw into the burst', worded === null && drawCalls.length === limitedCalls, `threw ${worded?.message}, ${drawCalls.length} calls vs ${limitedCalls}`);
check('…is recorded against no brief, and makes drawing ahead wait', vb.buildFailure(LIM.hash) === null && pendingVisual(node) === null && warned.some(w => /rate-limited, recorded against nothing, waits 5 min/.test(w)), JSON.stringify(warned));
for (let i = 0; i < 2; i++) { endDrawAheadWaitForTest(); await stepQuietly(LIM); }
endDrawAheadWaitForTest();
check('…and never passes the brief over', pendingVisual(node)?.hash === LIM.hash, JSON.stringify(picked()));
resetDrawAheadPauseForTest();
// The same words in the stream, with no status at all: only the words say
// it is a rate limit, and still it gets no second try.
vb.resetUnaskedBuildsForTest();
mode = 'limitedMidStream';
drawCalls.length = 0; warned.length = 0;
const limitedMid = await stepQuietly(LIM);
check('a rate limit the stream reports with no status (only its words) gets no try of drawing ahead\'s own: one call', limitedMid === null && drawCalls.length === 1, `threw ${limitedMid?.message}, ${drawCalls.length} calls`);
check('…is recorded against no brief, and makes drawing ahead wait as a rate limit', vb.buildFailure(LIM.hash) === null && pendingVisual(node) === null && warned.some(w => /rate-limited, recorded against nothing, waits 5 min/.test(w)), JSON.stringify(warned));
for (let i = 0; i < 2; i++) { endDrawAheadWaitForTest(); await stepQuietly(LIM); }
endDrawAheadWaitForTest();
check('…and never passes the brief over', pendingVisual(node)?.hash === LIM.hash, JSON.stringify(picked()));
check('a rate limit is read by its status or its words, never a host\'s',
    vb.rateLimited(Object.assign(new Error('Rate limit exceeded'), { httpStatus: 429 })) && vb.rateLimited(new Error('Chat request failed (429)'))
    && vb.rateLimited(new Error('429 Too Many Requests')) && vb.rateLimited(new Error('rate limit reached for requests'))
    && !vb.rateLimited(new Error('Chat request failed (500)')) && !vb.rateLimited(new Error('POST https://ratelimit.example/v1 failed (500)'))
    && !vb.rateLimited(new Error('no <svg> element in the output')));
const MID = asMissing(brief('a limit met halfway through the answer'));
check('…and one the stream reports mid-answer (its status, not the number, in the text) is recorded against no brief, a press\'s as much as a drawing ahead\'s',
    vb.recordBuildFailure({ hash: MID.hash, kind: 'animation', error: Object.assign(new Error('Rate limit exceeded'), { httpStatus: 429 }) }) === false && vb.buildFailure(MID.hash) === null);
resetDrawAheadPauseForTest();

// The wait ends by itself: a burst with nothing else to do has stopped by
// then, so one is started to make the drawings it held back.
const resumed = [];
resetDrawAheadPauseForTest({ onResume: () => resumed.push(Date.now()) });
pauseDrawingAheadForTest(200);
check('while drawing ahead waits, pendingVisual offers nothing', pendingVisual(node) === null);
await tick(100);
// The instant the server set, not a second read of the clock after it.
const waitEnds = pauseDrawingAheadForTest(400);
await until(() => resumed.length > 0, 3000);
await tick(150);
check('when the wait is over a burst is started, once, and not before a wait made longer meanwhile is over',
    resumed.length === 1 && resumed[0] >= waitEnds, `${resumed.length} started, ${resumed[0] - waitEnds} ms after the end`);
check('…and pendingVisual offers again', pendingVisual(node) !== null);
resetDrawAheadPauseForTest();

// A wait that ends while the lessons back off (a lesson failed meanwhile): a
// burst started then would return at once, and the backoff wakes the feed
// only for a topic a reader asked for, so the start waits for its end.
resumed.length = 0;
resetDrawAheadPauseForTest({ onResume: () => resumed.push(Date.now()) });
const backoffEnds = backOffLessonsForTest(500);
pauseDrawingAheadForTest(150);
await until(() => resumed.length > 0, 3000);
await tick(150);
check('a wait that ends inside a lesson backoff starts a burst once that backoff is over, not into it', resumed.length === 1 && resumed[0] >= backoffEnds, `${resumed.length} started, ${resumed[0] - backoffEnds} ms after the backoff`);
backOffLessonsForTest(0);
resetDrawAheadPauseForTest();

// A topic a reader asked for stays asked while its drawing waits: taken off
// as having nothing left, one outside the focus window would not be drawn
// when the wait ends.
// A topic of its own, whose first unread lesson holds an undrawn brief.
const askedNode = Number(db.prepare('INSERT INTO nodes (project_id, title, description) VALUES (?, ?, ?)').run(project, 'Standing waves', 'Waves that stay in place.').lastInsertRowid);
const askedLesson = Number(db.prepare(`INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'lesson', 1, ?, ?, 'ready')`)
    .run(askedNode, [PROSE, fence('animation', brief('a standing wave between two walls'))].join('\n\n'), JSON.stringify({ factChecked: true })).lastInsertRowid);
check('a topic whose next lesson holds an undrawn brief has a drawing to offer', pendingVisual(askedNode, { near: true }) !== null);
check('with drawing ahead not waiting, no topic is kept for a drawing', drawingWaitsFor(askedNode) === false);
pauseDrawingAheadForTest(60 * 60_000);
check('while it waits, that topic is kept for its drawing (pendingVisual itself offers nothing)', pendingVisual(askedNode, { near: true }) === null && drawingWaitsFor(askedNode) === true);
// The wait can outlast a request's half hour, and no burst need run before
// it ends: the request lasts until a while after the wait, so the burst the
// end of the wait starts still draws it. Read here first after the wait.
// The clock is pinned for these: each instant is set, none slept to (and
// nothing is awaited while it is pinned).
const realDateNow = Date.now;
const clock = { now: realDateNow() };
Date.now = () => clock.now;
try {
    resetDrawAheadPauseForTest({ onResume: () => {} });
    askForTopicForTest(askedNode, 100);
    const shortWaitEnds = pauseDrawingAheadForTest(200);
    clock.now += 400;
    const keptUntil = topicAskedUntilForTest(askedNode);
    check('a request still running when the wait begins outlasts both, read first once the wait is over', keptUntil !== null && keptUntil > shortWaitEnds && keptUntil > clock.now, `${keptUntil} vs wait end ${shortWaitEnds}, now ${clock.now}`);
    forgetTopicForTest(askedNode);
    // A lesson backoff begun in the wait and ending after the time the wait
    // kept the request to: the wait's burst starts when the backoff ends, and
    // the request lasts until 5 minutes after that.
    resetDrawAheadPauseForTest({ onResume: () => {} });
    askForTopicForTest(askedNode, 60_000);
    const drawingWaitEnds = pauseDrawingAheadForTest(1000);
    const lessonsBackOffUntil = backOffLessonsForTest(10 * 60_000);
    clock.now = drawingWaitEnds + 5 * 60_000 + 1;
    const keptPastBackoff = topicAskedUntilForTest(askedNode);
    check('…and through a lesson backoff that a failure begins in the wait, until 5 minutes after the backoff ends', keptPastBackoff === lessonsBackOffUntil + 5 * 60_000, `${keptPastBackoff} vs backoff end ${lessonsBackOffUntil}`);
    backOffLessonsForTest(0);
    forgetTopicForTest(askedNode);
} finally {
    Date.now = realDateNow;
}
resetDrawAheadPauseForTest({ onResume: () => {} });
askForTopicForTest(askedNode, 60_000);
pauseDrawingAheadForTest(100);
const grownEnds = pauseDrawingAheadForTest(20 * 60_000);
check('…and as the wait grows, the request lasts past its new end', (topicAskedUntilForTest(askedNode) ?? 0) > grownEnds, `${topicAskedUntilForTest(askedNode)} vs wait end ${grownEnds}`);
forgetTopicForTest(askedNode);
const askedMidWaitEnds = pauseDrawingAheadForTest(60 * 60_000);
askForTopicForTest(askedNode);
check('a topic asked for while its drawing waits is asked until after the wait (past its half hour)', (topicAskedUntilForTest(askedNode) ?? 0) > askedMidWaitEnds, `${topicAskedUntilForTest(askedNode)} vs wait end ${askedMidWaitEnds}`);
forgetTopicForTest(askedNode);
const plainNode = Number(db.prepare('INSERT INTO nodes (project_id, title, description) VALUES (?, ?, ?)').run(project, 'Wave speed', 'What sets how fast a wave moves.').lastInsertRowid);
askForTopicForTest(plainNode);
const plainUntil = topicAskedUntilForTest(plainNode);
check('…while one with no drawing waiting keeps its half hour', plainUntil !== null && plainUntil < askedMidWaitEnds, `${plainUntil} vs wait end ${askedMidWaitEnds}`);
forgetTopicForTest(plainNode);
db.prepare('DELETE FROM nodes WHERE id = ?').run(plainNode);
resetDrawAheadPauseForTest({ onResume: () => {} });
askForTopicForTest(askedNode, -1000);
pauseDrawingAheadForTest(60 * 60_000);
check('a request that ran out before the wait began is not brought back', topicAskedUntilForTest(askedNode) === null);
resetDrawAheadPauseForTest();
askForTopicForTest(askedNode, -1000);
check('…and one that runs out with nothing waiting is dropped', topicAskedUntilForTest(askedNode) === null);
forgetTopicForTest(askedNode);
db.prepare('DELETE FROM feed_items WHERE id = ?').run(askedLesson);
db.prepare('DELETE FROM nodes WHERE id = ?').run(askedNode);
check('source: the burst keeps an asked topic on its list while its drawing waits, on both ways it drops one',
    /else if \(!creating && !pendingMaterial\(f\.nodeId\) && !drawingWaitsFor\(f\.nodeId\)[^\n]*\) requested\.delete\(f\.nodeId\);/.test(burst)
    && burst.includes('hit = pickTarget(wantedOpen, f => pendingMaterial(f.nodeId), f => { if (!drawingWaitsFor(f.nodeId)) requested.delete(f.nodeId); });'));
// A lesson of a topic not yet fact-checked offers no drawing (pendingVisual
// skips it), and the same burst checks it a few lines on: one that passes
// may hold a brief, so the topic is not dropped before that check.
check('source: …nor while a lesson of the topic is due a check this burst makes',
    burst.includes('else if (!creating && !pendingMaterial(f.nodeId) && !drawingWaitsFor(f.nodeId) && !pendingLessonCheck(f.nodeId)) requested.delete(f.nodeId);'));

// A drawing the feed stops halfway (the learner started other work) says
// nothing about the endpoint.
const stopHalfway = async (missing) => {
    mode = 'hold'; holdThen = 'draw';
    const stop = new AbortController();
    const stepping = stepQuietly(missing, stop.signal);
    let ended = false;
    stepping.finally(() => { ended = true; });
    await until(() => heldCalls.length > 0);
    stop.abort();
    await until(() => ended, 3000);
    release();
    return { ended, err: await stepping };
};
vb.resetUnaskedBuildsForTest(); // every step spends one of the hour's
mode = 'gateway'; warned.length = 0;
await stepQuietly(asMissing(brief('a pulse before a stop')));
warned.length = 0;
const HALFWAY = asMissing(brief('a pulse stopped halfway'));
const halfway = await stopHalfway(HALFWAY);
check('a drawing stopped halfway ends the step quietly and draws nothing', halfway.ended && halfway.err === null && warned.length === 0 && !getCachedVisual(HALFWAY.hash), `${halfway.ended} ${halfway.err?.message} ${JSON.stringify(warned)}`);
mode = 'gateway'; warned.length = 0;
await stepQuietly(asMissing(brief('a pulse after a stop')));
check('…does not start the count of failures in a row again', warned.some(w => /waits 10 min/.test(w)), JSON.stringify(warned));
resetDrawAheadPauseForTest();
await stopHalfway(asMissing(brief('a pulse stopped again')));
check('…nor makes drawing ahead wait', pendingVisual(node) !== null);

// A brief the endpoint fails over and over (a gateway that cuts its long
// drawing off) is passed over, so the briefs behind it are still drawn.
lesson(14, 'ready', [PROSE, fence('animation', brief('a wave passing a buoy'))].join('\n\n'));
resetDrawAheadPauseForTest();
vb.resetUnaskedBuildsForTest();
const stuck = pendingVisual(node);
mode = 'gateway';
await stepQuietly(stuck);
await stepQuietly(stuck);
endDrawAheadWaitForTest();
check('a brief the endpoint failed twice running is still offered', pendingVisual(node)?.hash === stuck.hash, JSON.stringify(picked()));
await stepQuietly(stuck);
endDrawAheadWaitForTest();
const behind = pendingVisual(node);
check('…after the third it is passed over, so the briefs behind it are drawn', behind !== null && behind.hash !== stuck.hash, JSON.stringify(picked()));
check('…and still nothing is recorded against it (a press draws it)', vb.buildFailure(stuck.hash) === null, JSON.stringify(vb.buildFailure(stuck.hash)));
resetDrawAheadPauseForTest();
check('…until the server starts again', pendingVisual(node)?.hash === stuck.hash, JSON.stringify(picked()));

mode = 'draw';
vb.resetUnaskedBuildsForTest();
for (let i = 0; i < vb.UNASKED_BUILDS_PER_HOUR; i++) vb.claimUnaskedBuild({ hash: `spent-${i}` });
const CAPPED = asMissing(brief('a pulse in a hose'));
drawCalls.length = 0;
const capped = await stepQuietly(CAPPED);
check('with the hour\'s unasked builds spent, the step calls no model', capped === null && drawCalls.length === 0 && !getCachedVisual(CAPPED.hash), `threw ${capped?.message}, ${drawCalls.length} calls`);
check('…and drawing ahead waits for the hour to free one', pendingVisual(node) === null, JSON.stringify(picked()));
vb.resetUnaskedBuildsForTest();
resetDrawAheadPauseForTest();
drawCalls.length = 0;
await stepQuietly(CAPPED);
for (let i = 1; i < vb.UNASKED_BUILDS_PER_HOUR; i++) vb.claimUnaskedBuild({ hash: `spent-${i}` });
check('a drawing made ahead spends one of the hour\'s unasked builds', drawCalls.length === 1 && !!getCachedVisual(CAPPED.hash) && vb.claimUnaskedBuild({ hash: 'one-more' }) === 'cap-hour', `${drawCalls.length} calls`);
vb.resetUnaskedBuildsForTest();
resetDrawAheadPauseForTest();

section('7. words that touch lines go back to the drawer once');
mode = 'collide';
afterLayout = CLEARED;
drawCalls.length = 0;
const TOUCHING = brief('a label on a dashed normal');
const cleared = await authorVisual({ kind: 'animation', brief: TOUCHING });
check('a drawing whose label a line runs through is drawn once more, told where',
    drawCalls.length === 2 && drawCalls[1].includes('touches a dashed line from (180, 20) to (180, 220)'), `${drawCalls.length} calls`);
check('…and the redraw that clears it is the one kept',
    cleared.spec === CLEARED && getCachedVisual(visualBriefHash('animation', TOUCHING))?.spec === CLEARED);
afterLayout = WORSE;
drawCalls.length = 0;
const WORSENED = brief('a label the redraw makes worse');
const kept = await authorVisual({ kind: 'animation', brief: WORSENED });
check('a redraw that collides more is dropped and the first drawing stays',
    drawCalls.length === 2 && kept.spec === COLLIDING && getCachedVisual(visualBriefHash('animation', WORSENED))?.spec === COLLIDING, `${drawCalls.length} calls`);
// One collision before and one after: not fewer, so the first stays.
afterLayout = COLLIDING.replace('x="170" y="120"', 'x="172" y="120"');
const SAME = brief('a redraw that collides just as much');
const same = await authorVisual({ kind: 'animation', brief: SAME });
check('a redraw that collides just as much is dropped too', same.spec === COLLIDING && getCachedVisual(visualBriefHash('animation', SAME))?.spec === COLLIDING);
// No collision left because the label is gone: fewer words is not a fix.
afterLayout = COLLIDING.replace(/<text[^>]*>[^<]*<\/text>/, '');
const DROPPED = brief('a redraw that deletes the label');
const dropped = await authorVisual({ kind: 'animation', brief: DROPPED });
check('a redraw that clears the collision by deleting the label is dropped', dropped.spec === COLLIDING && getCachedVisual(visualBriefHash('animation', DROPPED))?.spec === COLLIDING);
// Nor by deleting the line: one of three shapes gone is more than a fifth.
afterLayout = COLLIDING.replace(/<line[^>]*\/>/, '');
const NO_LINE = brief('a redraw that deletes the line');
check('a redraw that clears the collision by deleting the line is dropped', (await authorVisual({ kind: 'animation', brief: NO_LINE })).spec === COLLIDING);
// Nor by hiding the label: a word nobody sees is gone too.
afterLayout = COLLIDING.replace('fill="#111111">θc', 'fill="#111111" opacity="0">θc');
const HIDDEN = brief('a redraw that hides the label');
check('a redraw that clears the collision by hiding the label is dropped', (await authorVisual({ kind: 'animation', brief: HIDDEN })).spec === COLLIDING);
// A redraw the check cannot read is not a fix it can vouch for.
afterLayout = CLEARED.replace('</svg>', `${'<circle cx="5" cy="5" r="1" fill="#2563eb"/>'.repeat(5100)}</svg>`);
const HUGE = brief('a redraw too big to check');
check('a redraw too big to check keeps the first drawing', (await authorVisual({ kind: 'animation', brief: HUGE })).spec === COLLIDING);

section('8. words that do not teach go back in the same pass');
mode = 'notes';
afterWording = WORDED;
drawCalls.length = 0;
const NOTE = brief('a caption written as a note');
const reworded = await authorVisual({ kind: 'animation', brief: NOTE });
check('a drawing whose caption is a note is drawn once more, told which words',
    drawCalls.length === 2 && drawCalls[1].includes('"coiling; envelope breaks" are a note'), `${drawCalls.length} calls`);
check('…and the redraw in plain words is the one kept', reworded.spec === WORDED && getCachedVisual(visualBriefHash('animation', NOTE))?.spec === WORDED);
afterWording = NOTED.replace('<text x="20" y="220"', '<line x1="10" y1="214" x2="350" y2="214" stroke="#111111" stroke-width="2"/><text x="20" y="220"').replace('coiling; envelope breaks', 'The threads coil up');
const NOTE_COLLIDES = brief('a reworded caption that now touches a line');
drawCalls.length = 0;
check('a reworded redraw that adds a collision is dropped',
    (await authorVisual({ kind: 'animation', brief: NOTE_COLLIDES })).spec === NOTED && drawCalls.length === 2, `${drawCalls.length} calls`);
afterWording = NOTED.replace(/<text[^>]*>[^<]*<\/text>/, '');
const NOTE_DROPPED = brief('a redraw that deletes the noted caption');
drawCalls.length = 0;
check('a redraw that deletes the caption instead of rewording it is dropped',
    (await authorVisual({ kind: 'animation', brief: NOTE_DROPPED })).spec === NOTED && drawCalls.length === 2, `${drawCalls.length} calls`);
// Three "T" labels written once as the name they stand for: fewer words is the fix.
const letter = (x, text) => `<text x="${x}" y="60" font-size="16" font-family="sans-serif" fill="#111111">${text}</text>`;
firstWording = NOTED.replace('coiling; envelope breaks', 'The front line steps up').replace('</svg>', `${letter(40, 'T')}${letter(140, 'T')}${letter(240, 'T')}</svg>`);
afterWording = NOTED.replace('coiling; envelope breaks', 'The front line steps up').replace('</svg>', `${letter(40, 'triarii')}</svg>`);
const CODED = brief('three letter labels for one line of soldiers');
check('a redraw that writes three letters as one name is kept', (await authorVisual({ kind: 'animation', brief: CODED })).spec === afterWording);
afterWording = NOTED.replace('coiling; envelope breaks', 'The front line steps up');
const CODES_GONE = brief('a redraw that drops the letters and names nothing');
drawCalls.length = 0;
check('…but one that drops the letters and writes no name is not',
    (await authorVisual({ kind: 'animation', brief: CODES_GONE })).spec === firstWording && drawCalls.length === 2, `${drawCalls.length} calls`);
afterWording = NOTED.replace('coiling; envelope breaks', 'The front line steps up').replace('</svg>', `${letter(40, 'T')}</svg>`);
const ONE_LETTER = brief('a redraw that keeps one letter and names nothing');
check('…nor one that keeps a single letter', (await authorVisual({ kind: 'animation', brief: ONE_LETTER })).spec === firstWording);
firstWording = NOTED;
mode = 'draw';
drawCalls.length = 0;
await authorVisual({ kind: 'animation', brief: brief('a drawing with nothing touching') });
check('a drawing with no collision costs one call', drawCalls.length === 1, `${drawCalls.length} calls`);

section('8. a 3D scene with nothing named goes back once');
mode = 'scene';
afterScene = SCENE_NAMED;
drawCalls.length = 0;
const UNNAMED = 'Shows: a water molecule.\nViews: front, above.';
const named3d = await authorVisual({ kind: 'scene3d', brief: UNNAMED });
check('a scene that names nothing is drawn once more, told what to fix',
    drawCalls.length === 2 && drawCalls[1].includes('Nothing in the scene is named'), `${drawCalls.length} calls`);
check('…and the redraw that names its parts is the one kept', named3d.spec === SCENE_NAMED, named3d.spec);
afterScene = SCENE_NAMED.replace("const H = sphere({r: 0.35, at: [0.9, 0.6, 0]});\n", 'const H = O;\n');
drawCalls.length = 0;
const fewer = await authorVisual({ kind: 'scene3d', brief: 'Shows: a water molecule, its hydrogen dropped on the redraw.\nViews: front, above.' });
check('a redraw that names its parts by dropping a shape is not kept', drawCalls.length === 2 && fewer.spec === SCENE_UNNAMED, `${drawCalls.length} calls`);
drawCalls.length = 0;
const readerFixed = await authorVisual({ kind: 'scene3d', brief: 'Shows: a water molecule, names left off.\nViews: front, above.', readerNote: 'Leave the names off, they cover the atoms.' });
check('a scene drawn to a reader\'s own fix note is not sent back by the check',drawCalls.length === 1 && readerFixed.spec === SCENE_UNNAMED, `${drawCalls.length} calls`);

db.close();
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* a locked WAL on Windows; the OS temp sweep takes it */ }
console.log(`\ndraw-ahead gates: ${pass} passed, ${fail} failed`);
// exitCode, not exit(): exit() while fetch's keep-alive socket to the stub is
// still closing trips a libuv assertion on Windows (UV_HANDLE_CLOSING).
process.exitCode = fail ? 1 : 0;
stub.closeAllConnections?.();
stub.close();
