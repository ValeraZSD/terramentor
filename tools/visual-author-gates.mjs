// tools/visual-author-gates.mjs — the animation authoring loop, asserted without a model.
//
// Run:  node tools/visual-author-gates.mjs
//
// What it guards, and where each rule came from (the 36 "Fix this" reports of
// 2026-09-04, read back from visual-feedback.jsonl):
//   - A reader's words about a BRIEF-backed drawing must reach the DRAWER with
//     the previous drawing, not only the brief: 14 reports revised the brief,
//     the specialist redrew blind, and 4 of them asked for something the brief
//     already said ("the cars should start on the sides") — unfixable by words.
//   - A finished animation is revised by the SPECIALIST, not the repair hint:
//     seven hint-driven revisions of one SVG ended in "you broke it completely".
//   - "White" from a reader on a dark page means "the strongest ink": the
//     adapter maps a paper-white fill to the page colour, and one reader asked
//     for white particles five times while the model wrote fill="#ffffff" five
//     times and the adapter erased them five times.
//   - Labels that run off the frame are rescued by GROWING the viewBox
//     ("v-t gra", "sinks wi", "from releas" on real cards) — only text, since
//     shapes are allowed and sometimes told to extend past the edge.
//   - The GIF export's frame trick (every SMIL begin shifted by -t) and the
//     card layout are pure functions and are held to their contract here.
//
// No model, no network, no real database (DB_PATH points at a scratch file
// because ai.js imports database.js, which opens one at import time).

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const SCRATCH = mkdtempSync(join(tmpdir(), 'visual-author-gates-'));
process.env.DB_PATH = join(SCRATCH, 'gate.db');
process.env.VAULT_ROOT = join(SCRATCH, 'vault');

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

let pass = 0, fail = 0;
function section(name) { console.log(`\n── ${name}`); }
function check(label, ok, detail = '') {
    if (ok) { pass++; console.log(`  ✓ ${label}`); }
    else { fail++; console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`); }
}

/* ── server: the prompts ─────────────────────────────────────────────────── */

const ai = await import('../server/ai.js');
const { visualAuthorPrompt, reviseVisualPrompt, visualCaptionPrompt } = ai;

section('the specialist carries the motion and design rules the reports earned');
const built = visualAuthorPrompt('animation', 'Shows: a wave.\nDraw: a string.\nMoves: it travels.\nNotice: transverse.');
for (const rule of ['ONE CLOCK', 'EMISSION', 'ATTACHMENT', 'HAND-OFF', 'TRAJECTORIES', 'ACCELERATION', 'LINKED ROTATION', 'CAMERA', 'Z-ORDER', 'SCALE', 'THE PAGE', 'EVERY OTHER COLOUR IS YOURS', 'DRAW THE REAL THING', 'SOMETHING MUST MOVE', 'A STEADY PROCESS NEVER STOPS']) {
    check(`animation specialist states ${rule}`, built.system.includes(rule));
}
// "Pause briefly when the sum is flat" was drawn as four held values a cycle, and the
// launch video's standing wave read as stopping and starting (2 Oct 2026): a steady process
// slows into a moment, it never holds one.
check('a steady process slows, it never holds a value', /SLOW it there/.test(built.system) && /never hold a value/.test(built.system));
check('the belt is described as tangent lines, never a rectangle', /never a rectangle/.test(built.system));
check('a trajectory shares one path between guide and motion (mpath)', /mpath/.test(built.system));
check('meshing gears counter-rotate, belt-linked co-rotate', /OPPOSITE directions/.test(built.system) && /SAME direction/.test(built.system));
check('a plain build asks for the drawing without any error framing', /Build the animation now/.test(built.user) && !/FAILED/.test(built.user));

section('a reader\'s note reaches the drawer with the previous drawing');
const noted = visualAuthorPrompt('animation', 'Shows: two cars.', {
    readerNote: 'The cars should start on the sides',
    previousSpec: '<svg viewBox="0 0 600 340"><rect/></svg>',
    theme: 'black',
});
check('the note is quoted to the drawer', noted.user.includes('The cars should start on the sides'));
check('the previous drawing travels with it', noted.user.includes('<svg viewBox="0 0 600 340">'));
check('the drawer is told to REVISE, keeping what was not mentioned', /keep everything they did not mention/.test(noted.user));
check('a dark page is named, and white is explained as the page', /DARK page/.test(noted.user) && /white is the PAGE/.test(noted.user));
check('"more visible" is routed to the strongest ink', /strongest ink or a saturated hue/.test(noted.user));
const notedNoPrev = visualAuthorPrompt('animation', 'Shows: two cars.', { readerNote: 'Make it move', theme: 'light' });
check('without a previous drawing it builds from the brief, honouring the note', /Build the drawing from the brief/.test(notedNoPrev.user));
const openNote = visualAuthorPrompt('animation', 'Shows: two cars.', { readerNote: 'x', theme: 'dark', previousSpec: '<svg viewBox="0 0 360 240"><text fill="var(--w-fg)">a</text></svg>' }).user;
check('a drawing in the page\'s own colours is not told the app re-maps them', /DARK page/.test(openNote) && !/re-maps/.test(openNote));
check('a light page is named as light', /light page/.test(notedNoPrev.user) && !/DARK/.test(notedNoPrev.user));
const errored = visualAuthorPrompt('animation', 'Shows: x.', { error: 'boom', previousSpec: '<svg/>' });
check('a renderer error still takes the repair framing', /FAILED with this error:\nboom/.test(errored.user));
const both = visualAuthorPrompt('animation', 'Shows: x.', { error: 'boom', readerNote: 'wrong', previousSpec: '<svg/>' });
check('when both are present the reader\'s note wins', /A reader looked/.test(both.user) && !/FAILED/.test(both.user));

section('revising a finished animation uses the specialist, not the repair hint');
const svgRev = reviseVisualPrompt('animation', '<svg viewBox="0 0 10 10"></svg>', 'the arrow points the wrong way', { brief: false, theme: 'dark' });
check('system prompt IS the specialist', svgRev.system.startsWith(built.system.slice(0, 80)));
check('with a revision clause appended', /REVISION MODE/.test(svgRev.system));
check('the reader\'s words are quoted', svgRev.user.includes('the arrow points the wrong way'));
check('the colour note rides along on a dark page', /DARK page/.test(svgRev.user));
const p5Rev = reviseVisualPrompt('p5', 'function setup(){} function draw(){}', 'too fast', {});
check('a p5 sketch is revised by its own specialist', /simulations in p5\.js/.test(p5Rev.system) && /REVISION MODE/.test(p5Rev.system));
const mermaidRev = reviseVisualPrompt('mermaid', 'flowchart TD', 'add a step', {});
check('mermaid keeps the hint-driven revision', /Wrap EVERY node/.test(mermaidRev.system) && !/REVISION MODE/.test(mermaidRev.system));

section('revising a brief refuses to bloat it');
const briefRev = reviseVisualPrompt('animation', 'Shows: a.\nDraw: b.\nMoves: c.\nNotice: d.', 'start on the sides', { brief: true });
check('the brief hint says to return it UNCHANGED when it already says so', /return it UNCHANGED/.test(briefRev.system) || /UNCHANGED/.test(briefRev.system));
check('and forbids restating in more words', /Never restate/.test(briefRev.system));
check('the user turn repeats the rule', /return it word for word/.test(briefRev.user));
check('a brief revision never carries the SVG rules', !/animateTransform/.test(briefRev.system));

section('the caption prompt');
const cap = visualCaptionPrompt('animation', '<svg/>', 'Doppler effect');
check('asks for strict JSON with title and caption', /"title"/.test(cap.system) && /"caption"/.test(cap.system));
check('plain text only — it is painted onto a canvas', /no markdown, no LaTeX/.test(cap.system));
check('the context is passed', cap.user.includes('Doppler effect'));

/* ── client: label fit and export, bundled from the real source ──────────── */

async function bundle(rel, name) {
    const out = join(SCRATCH, name);
    await esbuild.build({
        entryPoints: [fileURLToPath(new URL(rel, import.meta.url))],
        bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
    });
    return import(pathToFileURL(out).href);
}
const fit = await bundle('../src/components/visuals/svgLabelFit.ts', 'fit.mjs');
const exp = await bundle('../src/utils/exportVisual.ts', 'export.mjs');

section('fitViewBox — grow the frame around labels, never move them');
const frame = { x: 0, y: 0, w: 600, h: 340 };
check('nothing overflowing → null', fit.fitViewBox(frame, [{ x: 10, y: 10, w: 100, h: 14 }]) === null);
const right = fit.fitViewBox(frame, [{ x: 560, y: 100, w: 70, h: 14 }]);
check('a label past the right edge widens the frame by the overflow plus padding', right && right.x === 0 && right.w === 636, JSON.stringify(right));
const left = fit.fitViewBox(frame, [{ x: -20, y: -8, w: 50, h: 14 }]);
check('a label past the top-left moves the origin negative', left && left.x === -26 && left.y === -14, JSON.stringify(left));
check('height is untouched when only x overflows', right && right.h === 340);
check('a zero-size box is ignored', fit.fitViewBox(frame, [{ x: 900, y: 0, w: 0, h: 0 }]) === null);
check('a label a whole frame away refuses to grow (scene broken another way)', fit.fitViewBox(frame, [{ x: 1000, y: 0, w: 50, h: 14 }]) === null);
check('growth just under the cap is accepted', fit.fitViewBox(frame, [{ x: 600, y: 0, w: 300, h: 14 }]) !== null);

// A German word card waited left of the frame: the phone scrolled past an empty margin.
const slides = [{ x: -52, y: 160, w: 32, h: 20 }, { x: -10, y: 160, w: 32, h: 20 }, { x: 28, y: 160, w: 32, h: 20 }];
check('a label that slides in from outside does not widen the frame', fit.fitViewBox(frame, fit.onStage(frame, slides)) === null);
const rides = [{ x: 500, y: 100, w: 70, h: 14 }, { x: 560, y: 100, w: 70, h: 14 }];
check('a label cut off where it stops still does', fit.fitViewBox(frame, fit.onStage(frame, rides))?.w === 636);
const crosses = [...slides, { x: 300, y: 160, w: 32, h: 20 }, { x: 590, y: 160, w: 32, h: 20 }];
check('…also one that came in from the other side', fit.fitViewBox(frame, fit.onStage(frame, crosses))?.w === 628);

section('parseClockSeconds — the values SMIL accepts');
check('"2s" → 2', fit.parseClockSeconds('2s') === 2);
check('"500ms" → 0.5', fit.parseClockSeconds('500ms') === 0.5);
check('bare "1.5" → 1.5', fit.parseClockSeconds('1.5') === 1.5);
check('"0:03" → 3', fit.parseClockSeconds('0:03') === 3);
check('"-1s" → -1', fit.parseClockSeconds('-1s') === -1);
check('"indefinite" → null', fit.parseClockSeconds('indefinite') === null);
check('a syncbase "a.end" → null', fit.parseClockSeconds('a.end') === null);

const dom = new JSDOM('<!doctype html><html><body></body></html>');
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
globalThis.XMLSerializer = window.XMLSerializer;
globalThis.DOMPoint = window.DOMPoint || class { constructor(x, y) { this.x = x; this.y = y; } matrixTransform() { return this; } };
const parseSvg = (s) => new window.DOMParser().parseFromString(s, 'image/svg+xml').documentElement;

section('animationLoopSeconds — one loop of the scene');
const svgA = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g><animateTransform attributeName="transform" type="translate" dur="3s" begin="1s" repeatCount="indefinite"/><animate attributeName="r" dur="2s" begin="0s; 0.5s"/></g></svg>');
check('the longest begin + dur wins (1s + 3s)', fit.animationLoopSeconds(svgA) === 4);
const svgLong = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><g><animate attributeName="r" dur="40s"/></g></svg>');
check('capped at 12s', fit.animationLoopSeconds(svgLong) === 12);
const svgNone = parseSvg('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>');
check('no animation → the fallback', fit.animationLoopSeconds(svgNone) === 4);

section('svgDocumentAtTime — a frame is the scene with every begin shifted by -t');
const svgT = parseSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 340" class="vb-anim-paused" style="width:100%"><g><animate attributeName="r" dur="3s"/><animate attributeName="cx" begin="1s; 3s" dur="3s"/><animate attributeName="cy" begin="indefinite" dur="3s"/><animateMotion begin="a.end" dur="1s"/></g></svg>');
const doc = exp.svgDocumentAtTime(svgT, 2, 640, 363);
check('a missing begin becomes -t', /begin="-2\.000s"/.test(doc));
check('a begin list is shifted term by term', /begin="-1\.000s; 1\.000s"/.test(doc));
check('"indefinite" is left alone', /begin="indefinite"/.test(doc));
check('a syncbase begin is left alone', /begin="a\.end"/.test(doc));
check('the document is sized for the raster', /width="640"/.test(doc) && /height="363"/.test(doc));
check('the renderer\'s pause class and inline style are gone', !/vb-anim-paused/.test(doc) && !/style="width/.test(doc));
check('xmlns is present so an <img> accepts it', /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/.test(doc));
check('the source element is untouched', svgT.querySelector('animate').getAttribute('begin') === null);

// A graph's key-point dots are hidden by page CSS until hovered; a saved file
// has no page CSS, so every dot would print. The file copy drops them.
const svgK = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0L10 10"/><g ${exp.SCREEN_ONLY_ATTR}=""><circle r="4"/></g></svg>`);
check('a file copy leaves the screen-only layer out', exp.cloneForFile(svgK).querySelector('circle') === null && exp.cloneForFile(svgK).querySelector('path') !== null);
svgK.style.setProperty('--w-fg', '#eeeeee');
svgK.style.setProperty('width', '100%');
check('a file keeps the page colours a drawing names, and no other screen style',
    /style="--w-fg:\s*#eeeeee;?"/.test(exp.svgDocumentAtTime(svgK, 0, 10, 10)));
check('…and so does each GIF frame', !/<circle/.test(exp.svgDocumentAtTime(svgK, 0, 10, 10)));
check('…while the live drawing keeps it', svgK.querySelector('circle') !== null);
const exportSrc = readFileSync(fileURLToPath(new URL('../src/utils/exportVisual.ts', import.meta.url)), 'utf8');
check('the PNG export copies through cloneForFile, not a bare cloneNode', !/\.cloneNode\(/.test(exportSrc) && /cloneForFile\(el\)/.test(exportSrc));

section('wrapLines / layoutCard — the captioned card');
const mono = (s) => s.length * 10;
check('greedy wrap at the width', JSON.stringify(exp.wrapLines('one two three four', 90, mono)) === JSON.stringify(['one two', 'three', 'four']));
check('a word wider than the line is kept, not dropped', JSON.stringify(exp.wrapLines('abcdefghijklmnop', 50, mono)) === JSON.stringify(['abcdefghijklmnop']));
check('blank lines are skipped', exp.wrapLines('a\n\n\nb', 100, mono).length === 2);
const measure = (s, px, bold) => s.length * px * 0.55 * (bold ? 1.1 : 1);
const bare = exp.layoutCard(640, 360, { title: '', caption: '' }, measure);
check('no words → picture sits at the top margin', bare.picture.y === 32 && bare.width === 704 && bare.height === 360 + 64);
const full = exp.layoutCard(640, 360, { title: 'Doppler effect', caption: 'Crests bunch ahead of the source and spread behind it.' }, measure);
check('a title pushes the picture down', full.picture.y > 32 && full.titleLines.length === 1);
check('a caption adds rows below the picture', full.height > full.picture.y + 360 + 32 && full.captionLines.length >= 1);
const longTitle = exp.layoutCard(320, 200, { title: 'word '.repeat(40), caption: 'x '.repeat(400) }, measure);
check('title capped at two lines, caption at six', longTitle.titleLines.length === 2 && longTitle.captionLines.length === 6);

section('captionFromBrief / fileSlug');
const fromBrief = exp.captionFromBrief('Shows: a transverse wave travelling left to right.\nDraw: a string.\nMoves: it travels.\nNotice: the particle only goes up and down.');
check('a brief drafts its own title and caption', fromBrief && fromBrief.title === 'A transverse wave travelling left to right' && /up and down/.test(fromBrief.caption), JSON.stringify(fromBrief));
check('an SVG has no brief to draft from', exp.captionFromBrief('<svg viewBox="0 0 1 1"></svg>') === null);
check('a slug keeps letters of any script and drops the rest', exp.fileSlug('Doppler — effect (v=2)', 'x') === 'doppler-effect-v-2');
check('an empty title falls back', exp.fileSlug('   ', 'animation') === 'animation');

/* ── the trap the prompt now names ───────────────────────────────────────── */

section('why "white" needed a rule: the adapter maps a paper-white fill to the page');
const pal = await bundle('../src/components/visuals/palette.ts', 'palette.mjs');
const darkPalette = { dark: true, bg: '#0f172a', surface: '#1e293b', fg: '#f1f5f9', muted: '#94a3b8', border: '#334155', accent: '#0e7490', series: [] };
check('fill="#ffffff" on an assumed-paper scene becomes the dark page colour (invisible)', pal.adaptColor('#ffffff', darkPalette, 'fill') === '#0f172a');
check('fill="#111111" — the strongest ink — becomes the theme foreground', pal.adaptColor('#111111', darkPalette, 'fill') === '#f1f5f9');

/* ── the timing lists SMIL refuses silently ──────────────────────────────── */

section('sanitizer repairs the timing lists that made cached animations stand still');
const san = await bundle('../src/components/visuals/sanitizeSvgAnim.ts', 'sanitize.mjs');
globalThis.DOMParser = window.DOMParser;
globalThis.NodeFilter = window.NodeFilter;
globalThis.Node = window.Node;
const wrap = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${inner}</svg>`;
const anim = (attrs) => wrap(`<g><rect width="10" height="10"/><animateTransform attributeName="transform" type="translate" ${attrs} dur="6s" repeatCount="indefinite"/></g>`);
const firstAnim = (svg) => svg.querySelector('animateTransform, animate');

let s1 = san.sanitizeAnimatedSvg(anim('values="0,0; 180,0; 180,0" keyTimes="0 0.5 1"'));
check('space-separated keyTimes (the cars that never moved) are rewritten with semicolons', firstAnim(s1).getAttribute('keyTimes') === '0;0.5;1');
let s2 = san.sanitizeAnimatedSvg(anim('values="0,0; 50,0; 90,0" keyTimes="0;0.4;0.82"'));
check('a list ending before 1 becomes a hold at the end (values padded to match)', firstAnim(s2).getAttribute('keyTimes') === '0;0.4;0.82;1' && firstAnim(s2).getAttribute('values') === '0,0;50,0;90,0;90,0');
let s3 = san.sanitizeAnimatedSvg(anim('values="0,0; 50,0" keyTimes="0.2;1"'));
check('a list not starting at 0 gets a leading 0 with the first value held', firstAnim(s3).getAttribute('keyTimes') === '0;0.2;1' && firstAnim(s3).getAttribute('values') === '0,0;0,0;50,0');
let s3b = san.sanitizeAnimatedSvg(anim('values="0,0; 50,0; 90,0; 100,0" keyTimes="0;0.3;0.6;0.9;1"'));
check('a count mismatch is cut to the shorter list and still ends at 1 (motion kept)', firstAnim(s3b).getAttribute('keyTimes') === '0;0.3;0.6;1' && firstAnim(s3b).getAttribute('values') === '0,0;50,0;90,0;100,0');
let s3c = san.sanitizeAnimatedSvg(anim('values="0,0; 50,0; 90,0; 100,0; 120,0" keyTimes="0;0.5;1"'));
check('extra values are dropped rather than disabling the animation', firstAnim(s3c).getAttribute('values') === '0,0;50,0;90,0' && firstAnim(s3c).getAttribute('keyTimes') === '0;0.5;1');
let threw = '';
try { san.sanitizeAnimatedSvg(wrap('<g><rect width="10" height="10"/><animateTransform attributeName="transform" type="translate" values="0,0;10,0" repeatCount="indefinite"/></g>')); } catch (e) { threw = e.message; }
check('a missing dur throws (an animation without a duration never runs)', /has no dur/.test(threw), threw);
threw = '';
try { san.sanitizeAnimatedSvg(anim('values="0,0; 50,0; 90,0" keyTimes="0;0.7;0.4"')); } catch (e) { threw = e.message; }
check('decreasing keyTimes throw', /never decrease/.test(threw), threw);
let s4 = san.sanitizeAnimatedSvg(anim('values="0,0; 50,0; 90,0" keyTimes="0;0.5;1" calcMode="spline" keySplines="0.4 0 1 1"'));
check('a keySplines count that does not match the intervals is dropped, motion kept', !firstAnim(s4).hasAttribute('keySplines') && !firstAnim(s4).hasAttribute('calcMode'));
let s5 = san.sanitizeAnimatedSvg(anim('values="0,0; 50,0; 90,0" keyTimes="0;0.5;1" calcMode="spline" keySplines="0.4 0 1 1; 0 0 1 1"'));
check('a matching keySplines is left alone', firstAnim(s5).getAttribute('keySplines') === '0.4 0 1 1; 0 0 1 1');
let s6 = san.sanitizeAnimatedSvg(anim('values="0,0; 50,0; 90,0" keyTimes="0; 0.5; 1"'));
check('a correct list survives byte-for-byte in meaning', firstAnim(s6).getAttribute('keyTimes') === '0;0.5;1' && firstAnim(s6).getAttribute('values') === '0,0;50,0;90,0');

const squeezed = san.sanitizeAnimatedSvg(wrap('<g><text x="9" y="20" textLength="84" lengthAdjust="spacingAndGlyphs">Horizon line</text><animateTransform attributeName="transform" type="translate" values="0 0;9 0" dur="2s" repeatCount="indefinite"/></g>'));
check('a word is never stretched to a guessed width', !/textLength|lengthAdjust/.test(squeezed.outerHTML), squeezed.outerHTML);

section('the specialist names the defects the second batch of reports earned');
for (const rule of ['CONTACT', 'GROUNDING', 'MESHING', 'TIMING LISTS', 'ANIMATEMOTION ORIGIN']) {
    check(`animation specialist states ${rule}`, built.system.includes(rule));
}

section('the task queue runs in parallel only where the provider can');
const tasksMod = await import('../server/tasks.js');
let limit = 1;
tasksMod.setConcurrencyProvider(() => limit);
const gate = () => { let release; const p = new Promise(r => { release = r; }); return { p, release }; };
const g1 = gate(), g2 = gate();
const t1 = tasksMod.createTask({ kind: 'test', label: 'one', run: () => g1.p }).task;
const t2 = tasksMod.createTask({ kind: 'test', label: 'two', run: () => g2.p }).task;
await new Promise(r => setTimeout(r, 10));
check('at a limit of 1 the second task waits', t1.status === 'running' && t2.status === 'queued');
limit = 3;
tasksMod.setConcurrencyProvider(() => limit);
await new Promise(r => setTimeout(r, 10));
check('raising the limit starts the queued task without a restart', t2.status === 'running');
g1.release({}); g2.release({});
await new Promise(r => setTimeout(r, 10));
// The provider switch that nothing in the queue hears about: Settings changes
// what the limit function answers while a task already waits behind the full
// slot count, and no task is created or finished to make the queue look again.
limit = 1;
const g3 = gate(), g4 = gate();
const t3 = tasksMod.createTask({ kind: 'test', label: 'three', run: () => g3.p }).task;
const t4 = tasksMod.createTask({ kind: 'test', label: 'four', run: () => g4.p }).task;
await new Promise(r => setTimeout(r, 10));
check('a task waits behind the running one at a limit of 1', t3.status === 'running' && t4.status === 'queued');
limit = 3;
// The queue looks again on a one-second timer: wait for it, up to a deadline
// that a slow runner will not pass, instead of a fixed sleep.
for (let waited = 0; t4.status !== 'running' && waited < 5000; waited += 50) await new Promise(r => setTimeout(r, 50));
check('a limit that rises while a task waits starts it, with nothing else arriving or finishing', t4.status === 'running', t4.status);
g3.release({}); g4.release({});
await new Promise(r => setTimeout(r, 10));
tasksMod.setConcurrencyProvider(() => NaN);
const g5 = gate(), g6 = gate();
const t5 = tasksMod.createTask({ kind: 'test', label: 'five', run: () => g5.p }).task;
const t6 = tasksMod.createTask({ kind: 'test', label: 'six', run: () => g6.p }).task;
await new Promise(r => setTimeout(r, 10));
check('a nonsense limit falls back to 1: one task runs, the next waits', t5.status === 'running' && t6.status === 'queued', `${t5.status}, ${t6.status}`);
g5.release({}); g6.release({});
await new Promise(r => setTimeout(r, 10));
const conc = (await import('../server/ai.js')).aiConcurrency;
process.env.AI_CONCURRENCY = '';
check('the default provider (ollama) is serial', conc() === 1);
process.env.AI_CONCURRENCY = '4';
check('AI_CONCURRENCY overrides', conc() === 4);
process.env.AI_CONCURRENCY = '';

section('the rebuild percentage: two phases, a soft knee, and a thinking slice');
const prog = await bundle('../src/components/visuals/repairProgress.ts', 'progress.mjs');
const pct = prog.repairPercent;

// A single-pass repair owns the whole bar.
check('nothing yet reads 0%', pct({ phase: 'spec', chars: 0, est: 1000 }) === 0);
check('a single pass at its estimate is past halfway but short of the end',
    pct({ phase: 'spec', chars: 1000, est: 1000 }) > 60 && pct({ phase: 'spec', chars: 1000, est: 1000 }) < 95,
    String(pct({ phase: 'spec', chars: 1000, est: 1000 })));
check('twice its estimate still has not arrived', pct({ phase: 'spec', chars: 2000, est: 1000 }) < 99);
check('ten times its estimate still has not arrived', pct({ phase: 'spec', chars: 10000, est: 1000 }) < 100);
check('but it is still moving out there',
    pct({ phase: 'spec', chars: 10000, est: 1000 }) > pct({ phase: 'spec', chars: 3000, est: 1000 }));

// The thinking stretch is the one that reads as a stall: no answer characters
// exist yet, so without this the bar cannot move at all while the model reasons.
check('reasoning alone moves the bar off zero', pct({ phase: 'draw', thinking: 400, chars: 0, est: 4000 }) > pct({ phase: 'draw', thinking: 0, chars: 0, est: 4000 }));
check('and keeps moving as it reasons', pct({ phase: 'draw', thinking: 4000, chars: 0, est: 4000 }) > pct({ phase: 'draw', thinking: 400, chars: 0, est: 4000 }));
check('reasoning can never fill the phase on its own',
    pct({ phase: 'draw', thinking: 1e6, chars: 0, est: 4000 }) < pct({ phase: 'draw', thinking: 0, chars: 1, est: 4000 }) + 2);

// The two phases of a brief-backed rebuild own separate bands, so the drawing
// (the long call) is not squeezed into the last few percent.
const briefTop = pct({ phase: 'brief', chars: 100000, est: 800 });
const drawFloor = pct({ phase: 'draw', chars: 0, thinking: 0, est: 4000 });
check('the words phase is capped well short of the end', briefTop < 30, String(briefTop));
check('the drawing phase starts where the words phase stopped', drawFloor >= briefTop, `${briefTop} -> ${drawFloor}`);
check('the drawing owns most of the bar', pct({ phase: 'draw', chars: 4000, est: 4000 }) - drawFloor > 40);

// One simulated run, the shape the endpoint actually emits.
const run = [
    { phase: 'brief', chars: 0, thinking: 0, est: 900 },
    { phase: 'brief', chars: 0, thinking: 300, est: 900 },
    { phase: 'brief', chars: 400, thinking: 300, est: 900 },
    { phase: 'brief', chars: 950, thinking: 300, est: 900 },
    { phase: 'draw', chars: 0, thinking: 0, est: 5200 },
    { phase: 'draw', chars: 0, thinking: 2500, est: 5200 },
    { phase: 'draw', chars: 900, thinking: 2500, est: 5200 },
    { phase: 'draw', chars: 5200, thinking: 2500, est: 5200 },
    { phase: 'draw', chars: 9000, thinking: 2500, est: 5200 },
];
const walk = run.map(pct);
check('the whole run is monotone', walk.every((v, i) => i === 0 || v >= walk[i - 1]), walk.join(' '));
check('it never reaches 100 before the render does', walk.every(v => v < 100), walk.join(' '));
check('and it is not pinned at the top for the whole drawing',
    walk[walk.length - 1] - walk[4] > 30, walk.join(' '));

// Degenerate inputs: the server may not know an estimate.
check('a missing estimate is a number, not NaN', Number.isFinite(pct({ phase: 'draw', chars: 500 })));
check('a zero estimate is a number, not Infinity', Number.isFinite(pct({ phase: 'draw', chars: 500, est: 0 })));
check('an unknown phase falls back to the whole bar', pct({ chars: 500, est: 500 }) > 0);
check('nothing is ever negative', pct({ phase: 'spec', chars: -5, thinking: -5, est: 100 }) >= 0);


// The endpoint writes these four field names and the client reads them; nothing
// at runtime notices a rename, the bar just stops moving. Text parity, the same
// trick the authoring briefs are held to.
section('server and client agree on the progress frame');
const endpointSrc = readFileSync(new URL('../server/routes/visuals.js', import.meta.url), 'utf8');
const apiSrc = readFileSync(new URL('../src/api.ts', import.meta.url), 'utf8');
// The rebuild is a background task (2026-09-07): its body lives in
// `runVisualRepair`, defined directly above the route, so the block is sliced
// from the function rather than from the route.
const repairStart = endpointSrc.indexOf('async function runVisualRepair(');
const repairBlock = endpointSrc.slice(repairStart >= 0 ? repairStart : endpointSrc.indexOf("app.post('/api/ai/repair-visual'"), endpointSrc.indexOf("app.post('/api/ai/visual/caption'"));
const apiBlock = apiSrc.slice(apiSrc.indexOf('repairVisual: async ('), apiSrc.indexOf('compileWidget: async ('));
for (const field of ['phase', 'chars', 'thinking', 'est']) {
    check(`the endpoint emits ${field}`, new RegExp(`\\b${field}\\b`).test(repairBlock));
    check(`the client reads ${field}`, new RegExp(`json\\.${field}|${field}: json\\.`).test(apiBlock));
}
check('both phase names the client bands are emitted', /'brief'/.test(repairBlock) && /'draw'/.test(repairBlock));

/* ── brief-vs-spec: two copies of one test ───────────────────────────────── */
//
// "Is this fence a brief or a finished spec?" is decided by LOOKING, in two
// places that must agree: `isVisualBrief` on the server (the pre-generator) and
// the copy in src/components/visuals/resolveBrief.ts (the renderer). Disagree
// and the feed pre-builds nothing while every card asks the reader to press a
// button, or the renderer sends a finished scene away to be redrawn.
//
// Compared as SOURCE TEXT rather than by bundling the client module, which
// pulls in the api and i18n singletons. The parity that matters is the two
// regexes and the two kind sets — the same shape as visual-registry-gates.
section('the server and the renderer decide "brief or spec" the same way');
const authorSrc = readFileSync(new URL('../server/visualAuthor.js', import.meta.url), 'utf8');
const briefSrc = readFileSync(new URL('../src/components/visuals/resolveBrief.ts', import.meta.url), 'utf8');
const briefTests = (src) => {
    const start = src.indexOf('isVisualBrief(');
    const body = src.slice(start, src.indexOf('\n}', start));
    return [...body.matchAll(/\/(?:\\.|\[[^\]]*\]|[^/\\\n])+\/[gimsuy]*/g)].map(m => m[0]);
};
const serverTests = briefTests(authorSrc);
const clientTests = briefTests(briefSrc);
check('the server states two tests, one per hard kind', serverTests.length === 2, serverTests.join(' '));
check('and the renderer states the same two, character for character',
    serverTests.join('\n') === clientTests.join('\n'),
    `${serverTests.join(' ')}  vs  ${clientTests.join(' ')}`);

const serverKinds = [...(await import('../server/ai.js')).VISUAL_BRIEF_KINDS].sort();
const clientKinds = (briefSrc.match(/BRIEF_KINDS[^=]*=\s*new Set\(\[([^\]]*)\]\)/) || [, ''])[1]
    .split(',').map(s => s.trim().replace(/^'|'$/g, '')).filter(Boolean).sort();
check('VISUAL_BRIEF_KINDS is the three kinds the specialist authors',
    serverKinds.join(',') === 'animation,p5,scene3d', serverKinds.join(','));
check('and BRIEF_KINDS on the client is the same set',
    clientKinds.join(',') === serverKinds.join(','), `${clientKinds.join(',')} vs ${serverKinds.join(',')}`);

/* ── server: words that touch lines (svgLayout.js) ───────────────────────── */

section('a label a line runs through is found, and only then');
const { layoutProblems } = await import('../server/svgLayout.js');
const scene = (body) => `<svg viewBox="0 0 360 240" xmlns="http://www.w3.org/2000/svg"><line x1="180" y1="20" x2="180" y2="220" stroke="#111111" stroke-width="1" stroke-dasharray="4 4"/>${body}</svg>`;
const label = (x, y, text, extra = '') => `<text x="${x}" y="${y}" font-size="16" font-family="sans-serif" fill="#111111"${extra}>${text}</text>`;
const touching = layoutProblems(scene(label(170, 120, 'θc = 41.8°')));
check('a label on the dashed normal is reported, with the line',
    touching.length === 1 && touching[0].label === 'θc = 41.8°' && /dashed line from \(180, 20\) to \(180, 220\)/.test(touching[0].message), JSON.stringify(touching));
check('the same label moved clear of it is not', layoutProblems(scene(label(190, 120, 'θc = 41.8°'))).length === 0);
check('a subscript in the label is one line, not two labels on top of each other',
    layoutProblems(scene(label(190, 120, 'θ<tspan dy="4">1</tspan><tspan dy="-4"> = 30°</tspan>'))).length === 0);
const moving = layoutProblems(scene(`<g>${label(170, 120, 'pulse')}<animateTransform attributeName="transform" type="translate" values="0 0;100 0" dur="4s" repeatCount="indefinite"/></g>${label(170, 160, 'still')}`));
check('a label inside a moving group is left to the clock, while a still one beside it is read',
    moving.length === 1 && moving[0].label === 'still', JSON.stringify(moving));
const tinted = layoutProblems(scene(`<rect x="0" y="0" width="360" height="120" fill="#2563eb" fill-opacity="0.18"/>${label(20, 60, 'glass')}${label(170, 200, 'air')}`));
check('a tint under a label is a fill, not a line (the normal through "air" still counts)',
    tinted.length === 1 && tinted[0].label === 'air', JSON.stringify(tinted));
check('a caption box too small for its words is reported',
    layoutProblems(scene(`<rect x="10" y="200" width="60" height="30" fill="none" stroke="#111111"/>${label(16, 220, 'refracts out')}`)).some(p => /edge of a box/.test(p.message)));
const fade = (from, to) => `<animate attributeName="opacity" values="0;0;1;1;0;0" keyTimes="0;${from};${from + 0.02};${to - 0.02};${to};1" dur="6s" repeatCount="indefinite"/>`;
const swap = (a, b) => scene(label(20, 60, 'refracts out', ' opacity="0"').replace('</text>', `${fade(a[0], a[1])}</text>`) + label(20, 60, 'total reflection', ' opacity="0"').replace('</text>', `${fade(b[0], b[1])}</text>`));
check('two captions in one place, one after the other, do not collide', layoutProblems(swap([0, 0.45], [0.5, 0.95])).length === 0);
const crossfade = layoutProblems(swap([0, 0.55], [0.45, 0.95]));
check('two captions shown at once in one place do, and say when',
    crossfade.length === 1 && crossfade[0].kind === 'label' && /from about 2\.\d s to 3\.\d s/.test(crossfade[0].when), JSON.stringify(crossfade));

section('…and a drawing it cannot read costs nothing');
const plain = (body) => `<svg viewBox="0 0 360 240" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
const far = label(250, 200, 'far away');
let started = Date.now();
check('a number after Z is skipped, not read forever',
    layoutProblems(plain(`<path d="M0 0 L10 10 Z 5" stroke="#111111"/>${far}`)).length === 0 && Date.now() - started < 2000);
check('a path or point list with a missing number touches no label far from it',
    layoutProblems(plain(`<path d="M10 10 L 20 20 30" stroke="#111111" fill="none"/>${far}`)).length === 0
    && layoutProblems(plain(`<polyline points="10,10 20,abc 30,30" stroke="#111111" fill="none"/>${far}`)).length === 0);
check('an unreadable transform touches no label either',
    layoutProblems(plain(`<line x1="10" y1="10" x2="30" y2="30" stroke="#111111" transform="scale(abc)"/>${far}`)).length === 0);
started = Date.now();
let deep = 'threw';
try { deep = layoutProblems(plain(`${'<g>'.repeat(20000)}${label(170, 120, 'deep')}${'</g>'.repeat(20000)}`)); } catch { /* reported below */ }
check('twenty thousand nested groups neither throw nor stall, and are not judged', deep === null && Date.now() - started < 3000, String(deep));
const curve = layoutProblems(plain(`<path d="M20 200 Q 100 20 180 200" stroke="#111111" fill="none"/>${label(80, 116, 'apex')}`));
const near = /passes \((\d+), (\d+)\)/.exec(curve[0]?.message || '');
check('a curve is named where it touches the label, not by its two ends',
    curve.length === 1 && near && Math.abs(near[1] - 97) < 25 && Math.abs(near[2] - 112) < 15, JSON.stringify(curve));
const bent = layoutProblems(plain(`<polyline points="20,20 340,20 340,220" stroke="#111111" fill="none"/>${label(330, 120, 'side')}`));
check('a bent line is named by the piece that touches',
    bent.length === 1 && /from \(340, 20\) to \(340, 220\)/.test(bent[0].message), JSON.stringify(bent));
check('an arc with its flags written together is read where it is drawn',
    layoutProblems(plain(`<path d="M100 100 a50 50 0 01100 0" stroke="#111111" fill="none"/>${label(135, 56, 'top')}`)).length === 1
    && layoutProblems(plain(`<path d="M100 100 a50 50 0 01100 0" stroke="#111111" fill="none"/>${label(135, 156, 'below')}`)).length === 0);
const meter = (fill) => plain(`<line x1="40" y1="70" x2="320" y2="70" stroke="#111111" stroke-width="2"/><circle cx="180" cy="70" r="15" fill="${fill}" stroke="#111111"/><text x="180" y="76" font-size="16" text-anchor="middle">A</text>`);
check('a label on a filled disc painted over its wire (a meter) sits on the disc, not the wire',
    layoutProblems(meter('#ffffff')).length === 0);
check('…but an unfilled ring leaves the wire through the label',
    layoutProblems(meter('none')).length === 1);
check('a caption on a solid box painted over a guide line is clear of it; under a see-through tint it is not',
    layoutProblems(plain(`<line x1="20" y1="20" x2="20" y2="220" stroke="#111111"/><rect x="10" y="40" width="120" height="30" fill="#ffffff"/>${label(14, 60, 'on a backing')}`)).length === 0
    && layoutProblems(plain(`<line x1="20" y1="20" x2="20" y2="220" stroke="#111111"/><rect x="10" y="40" width="120" height="30" fill="#2563eb" fill-opacity="0.2"/>${label(14, 60, 'on a tint')}`)).length === 1);
check('a solid shape painted BEFORE the line does not hide it',
    layoutProblems(plain(`<circle cx="180" cy="70" r="15" fill="#ffffff"/><line x1="40" y1="70" x2="320" y2="70" stroke="#111111"/><text x="180" y="76" font-size="16" text-anchor="middle">A</text>`)).length === 1);
check('a halo drawn under a label (the same words, the same place) is not a second label',
    layoutProblems(plain(`${label(20, 50, 'hello', ' stroke="#ffffff" stroke-width="3"')}${label(20, 50, 'hello')}`)).length === 0);
check('a size in em is a share of the size around it',
    layoutProblems(plain(`<g font-size="10"><line x1="0" y1="45" x2="360" y2="45" stroke="#111111"/><text x="20" y="50" font-size="1.2em">em words</text></g>`)).length === 1);
check('a size in % is too, not that many units',
    layoutProblems(plain(`<g font-size="20"><line x1="0" y1="20" x2="360" y2="20" stroke="#111111"/><text x="20" y="60" font-size="80%">small words</text></g>`)).length === 0);

section('a line that moves is followed over the loop');
// A secant turning about P (170, 244), the shape of a lesson that brings it to
// the tangent: its lower end runs through the caption at the foot the whole time.
const turning = (angles, keyTimes = '') => plain(`<g><animateTransform attributeName="transform" type="rotate" values="${angles.map(a => `${a} 170 244`).join(';')}"${keyTimes ? ` keyTimes="${keyTimes}"` : ''} dur="9s" repeatCount="indefinite"/><line x1="0" y1="244" x2="470" y2="244" stroke="#2563eb" stroke-width="2.5"/></g>`)
    .replace('</svg>', `${label(14, 310, 'as Q → P, slope → 2')}</svg>`).replace('0 0 360 240', '0 0 360 320');
const secant = layoutProblems(turning([-51.56, -35.75, -35.75], '0;0.7778;1'));
check('a turning secant that comes to rest through the caption is reported, as a moving line, while it rests',
    secant.length === 1 && secant[0].label === 'as Q → P, slope → 2' && /moving line/.test(secant[0].message) && /from about 7\.\d s to 9\.0 s/.test(secant[0].when), JSON.stringify(secant));
check('the same secant turning the other way, clear of the caption, is not',
    layoutProblems(turning([51.56, 35.75, 35.75], '0;0.7778;1')).length === 0);
check('one that never stops turning is motion, not a label on a line',
    layoutProblems(turning([-51.56, -35.75])).length === 0);
check('a ball that falls past a label and on is not sent back either',
    layoutProblems(plain(`<circle cx="100" cy="0" r="8" fill="#dc2626" stroke="#111111"><animate attributeName="cy" values="0;240" dur="3s" repeatCount="indefinite"/></circle>${label(90, 120, 'falling')}`)).length === 0);
// Sweeping from far above to far below, it crosses the caption for a moment only.
check('a line that only sweeps past a label on its way is not sent back',
    layoutProblems(plain(`<g><animateTransform attributeName="transform" type="translate" values="0 -200;0 200" dur="8s" repeatCount="indefinite"/><line x1="0" y1="120" x2="360" y2="120" stroke="#111111"/></g>${label(20, 126, 'passed over')}`)).length === 0);
// A plot clips its lines to the axes' box; the caption under it is outside the clip.
const clipped = (clip, body) => plain(`<defs><clipPath id="plot">${clip}</clipPath></defs><g clip-path="url(#plot)">${body}</g>${label(18, 228, 'slope = 2, the derivative')}`);
const longLine = '<line x1="-5" y1="260" x2="360" y2="20" stroke="#dc2626" stroke-width="2"/>';
check('a line clipped to the plot does not touch a caption outside the clip',
    layoutProblems(clipped('<rect x="40" y="20" width="300" height="180"/>', longLine)).length === 0);
check('…but where the clip still shows it, it does',
    layoutProblems(clipped('<rect x="0" y="0" width="360" height="240"/>', longLine)).length === 1);
check('…and a clip it cannot read as a box leaves the line out rather than guess',
    layoutProblems(clipped('<circle cx="180" cy="110" r="90"/>', longLine)).length === 0);
// The clip lives in the clipped group's units (moved down 40, so it covers the
// caption), not in the line's own (moved back up): here the caption is crossed.
check('a clip is placed in the units of the group it clips, not of the line inside',
    layoutProblems(plain(`<defs><clipPath id="plot"><rect x="40" y="20" width="300" height="180"/></clipPath></defs><g transform="translate(0 40)"><g clip-path="url(#plot)">${longLine.replace('/>', ' transform="translate(0 -40)"/>')}</g></g>${label(18, 228, 'slope = 2, the derivative')}`)).length === 1);
check('a line that pauses on a label only for a blink (3% of the loop) is not sent back',
    layoutProblems(plain(`<g><animateTransform attributeName="transform" type="translate" values="0 -200;0 0;0 0;0 200" keyTimes="0;0.45;0.48;1" dur="9s" repeatCount="indefinite"/><line x1="0" y1="120" x2="360" y2="120" stroke="#111111"/></g>${label(20, 126, 'paused on')}`)).length === 0);
const held = layoutProblems(plain(`<line x1="40" y1="200" x2="40" y2="200" stroke="#111111" stroke-width="2"><animate attributeName="x2" values="40;300;300" keyTimes="0;0.3;1" dur="6s" repeatCount="indefinite"/></line>${label(200, 206, 'reached')}`));
check('a line that grows into a label and holds there is reported, and says when',
    held.length === 1 && /moving line/.test(held[0].message) && /from about [12]\.\d s to 6\.0 s/.test(held[0].when), JSON.stringify(held));
check('a line whose ends move but stay clear of the label is not',
    layoutProblems(plain(`<line x1="40" y1="200" x2="40" y2="200" stroke="#111111"><animate attributeName="x2" values="40;150;150" keyTimes="0;0.3;1" dur="6s" repeatCount="indefinite"/></line>${label(200, 206, 'reached')}`)).length === 0);
check('a path drawn along a moving route is still left to the clock',
    layoutProblems(plain(`<path d="M0 120 H360" stroke="#111111"><animateMotion path="M0 0 L0 10" dur="4s" repeatCount="indefinite"/></path>${label(20, 126, 'on its way')}`)).length === 0);

section('…read the way a browser plays it');
const sweep = (anim) => plain(`<g>${anim}<line x1="0" y1="20" x2="0" y2="220" stroke="#111111"/></g>${label(198, 126, 'swept')}`);
check('a values list ending in ";" is still one steady sweep, not a hold at its end',
    layoutProblems(sweep('<animateTransform attributeName="transform" type="translate" values="0 0;200 0;" dur="4s" repeatCount="indefinite"/>')).length === 0);
check('a "to" with no "from" is not read as standing at its end the whole loop',
    layoutProblems(plain(`<g><animateTransform attributeName="transform" type="translate" to="0 200" dur="4s" repeatCount="indefinite"/><line x1="0" y1="20" x2="360" y2="20" stroke="#111111"/></g>${label(20, 226, 'arrived')}`)).length === 0);
check('a "by" with no start is not read as standing still',
    layoutProblems(plain(`<g><animateTransform attributeName="transform" type="translate" by="0 200" dur="4s" repeatCount="indefinite"/><line x1="0" y1="20" x2="360" y2="20" stroke="#111111"/></g>${label(20, 26, 'left behind')}`)).length === 0);
check('two values of different lengths are not read as a hold',
    layoutProblems(plain(`<g><animateTransform attributeName="transform" type="translate" values="0;100 0" dur="4s" repeatCount="indefinite"/><line x1="0" y1="20" x2="0" y2="220" stroke="#111111"/></g>${label(0, 126, 'start')}`)).length === 0);
const fadeIn = layoutProblems(scene(label(170, 120, 'later', ' opacity="0"').replace('</text>', '<animate attributeName="opacity" to="1" dur="8s" fill="freeze"/></text>')));
check('a label that fades in from its own opacity counts only once it shows',
    fadeIn.length === 1 && /from about [0-9]\.\d s/.test(fadeIn[0].when) && !/from about 0\.0 s/.test(fadeIn[0].when), JSON.stringify(fadeIn));
const setLine = layoutProblems(plain(`<line x1="40" y1="200" x2="40" y2="200" stroke="#111111" stroke-width="2"><set attributeName="x2" to="300" begin="2s" fill="freeze"/></line>${label(200, 206, 'reached')}${'<circle cx="10" cy="10" r="2" fill="#111111"><animate attributeName="r" values="2;3" dur="6s" repeatCount="indefinite"/></circle>'}`));
check('a line a <set> stretches into a label is read where the set puts it',
    setLine.length === 1 && /from about 2\.\d s/.test(setLine[0].when), JSON.stringify(setLine));
check('two lines of one text written on top of each other do overlap',
    layoutProblems(plain('<text x="20" y="100" font-size="16" fill="#111111"><tspan x="20" y="100">first line</tspan><tspan x="20" y="102">second line</tspan></text>')).length === 1);
check('…while two lines a line apart do not',
    layoutProblems(plain('<text x="20" y="100" font-size="16" fill="#111111"><tspan x="20" y="100">first line</tspan><tspan x="20" dy="1.1em">second line</tspan></text>')).length === 0);
check('a clip that is itself clipped is left out, not guessed',
    layoutProblems(clipped('<rect x="0" y="0" width="360" height="240" clip-path="url(#none)"/>', longLine).replace('<defs>', '<defs><clipPath id="none"><rect x="0" y="0" width="1" height="1"/></clipPath>')).length === 0
    && layoutProblems(clipped('<rect x="0" y="0" width="360" height="240"/>', longLine).replace('<clipPath id="plot"', '<clipPath id="plot" clip-path="url(#plot2)"').replace('<defs>', '<defs><clipPath id="plot2"><rect x="0" y="0" width="1" height="1"/></clipPath>')).length === 0);
check('a clip measured in percent is a share of the frame, not that many units',
    layoutProblems(clipped('<rect x="0" y="0" width="100%" height="100%"/>', longLine)).length === 1
    && layoutProblems(clipped('<rect x="10%" y="5%" width="80%" height="75%"/>', longLine)).length === 0);
check('a gradient fill does not hide the line under a label (its stops may be clear)',
    layoutProblems(scene(`<defs><linearGradient id="g"><stop offset="0" stop-opacity="0"/></linearGradient></defs>${label(170, 120, 'θc')}<circle cx="180" cy="114" r="40" fill="url(#g)"/>`)).length === 1);
check('a source that is not a drawing reads as not judged (null), never as "no problems"',
    layoutProblems('not an svg') === null && layoutProblems('') === null);
check('a drawing too big to read is not judged either',
    layoutProblems(plain(`${'<circle cx="5" cy="5" r="1" fill="#111111"/>'.repeat(5100)}`)) === null);

section('…in bounded time');
started = Date.now();
const nested = layoutProblems(plain(`${'<g>'.repeat(1500)}${Array.from({ length: 1500 }, (_, i) => `<line x1="${i % 300}" y1="0" x2="${i % 300}" y2="240" stroke="#111111"><animate attributeName="x1" values="${i % 300};${(i % 300) + 5};${(i % 300) + 5}" dur="4s" repeatCount="indefinite"/></line>`).join('')}${Array.from({ length: 100 }, (_, i) => label(10 + (i % 10) * 30, 20 + Math.floor(i / 10) * 20, 'w')).join('')}${'</g>'.repeat(1500)}`));
const nestedMs = Date.now() - started;
check('1,500 nested groups with 1,500 moving lines and 100 labels finish within 4 s (judged or not)',
    nestedMs < 4000 && (nested === null || Array.isArray(nested)), `${nestedMs} ms`);
started = Date.now();
const deepJudged = layoutProblems(plain(`${'<g>'.repeat(4000)}<line x1="180" y1="20" x2="180" y2="220" stroke="#111111"><animate attributeName="x1" values="180;200;200" dur="4s" repeatCount="indefinite"/></line>${label(170, 120, 'deep')}${'</g>'.repeat(4000)}`));
check('4,000 nested groups, under the size cap, are judged within 2 s',
    Array.isArray(deepJudged) && deepJudged.length === 1 && Date.now() - started < 2000, `${Date.now() - started} ms, ${JSON.stringify(deepJudged)}`);

// A clock that jumps past the budget mid-read: the drawing is not judged.
const realNow = Date.now;
let ticks = 0;
Date.now = () => realNow() + (ticks++ > 2 ? 60000 : 0);
let overBudget;
try { overBudget = layoutProblems(scene(label(170, 120, 'θc = 41.8°'))); } finally { Date.now = realNow; }
check('a drawing not read within its time budget is not judged', overBudget === null, JSON.stringify(overBudget));

section('what a drawing holds');
const { drawingCensus } = await import('../server/svgLayout.js');
const twoTexts = plain(`${label(20, 40, 'one')}${label(20, 80, 'two')}`);
const oneText = plain('<text x="20" y="40" font-size="16" fill="#111111"><tspan x="20" y="40">one</tspan><tspan x="20" y="80">two</tspan></text>');
check('two labels merged into one text with two lines are still two words',
    drawingCensus(oneText).words === drawingCensus(twoTexts).words, `${JSON.stringify(drawingCensus(oneText))} vs ${JSON.stringify(drawingCensus(twoTexts))}`);
check('a label hidden for the whole loop is not a word',
    drawingCensus(plain(`${label(20, 40, 'one')}${label(20, 80, 'two', ' opacity="0"')}`)).words === 1
    && drawingCensus(plain(`${label(20, 40, 'one')}${label(20, 80, 'two', ' display="none"')}`)).words === 1);
check('…but one that shows for part of it is',
    drawingCensus(plain(`${label(20, 40, 'one')}${label(20, 80, 'two', ' opacity="0"').replace('</text>', '<animate attributeName="opacity" values="0;1;0" dur="4s" repeatCount="indefinite"/></text>')}`)).words === 2);
started = Date.now();
check('counting a deeply nested drawing stays fast', drawingCensus(plain(`${'<g>'.repeat(4000)}${'<rect width="1" height="1"/>'.repeat(900)}${'</g>'.repeat(4000)}`)).shapes === 900 && Date.now() - started < 1000, `${Date.now() - started} ms`);

/* ── server: words that do not teach (svgLayout.js wordingProblems) ──────── */

// Lesson drawings can name their parts with letter codes no key explains
// ("H", "P", "T" for the three lines of a legion), write captions as notes
// ("coiling; envelope breaks", "warm air = rises") and leave the rooms of a
// floor plan as unnamed coloured boxes. None of it throws or collides, so the
// layout pass passes it.
section('a caption written as a note is found, a sentence or a formula is not');
const { wordingProblems } = await import('../server/svgLayout.js');
const noteIn = (text) => wordingProblems(plain(label(20, 200, text))).filter(p => p.kind === 'note');
check('a semicolon joining two notes is reported', noteIn('coiling; envelope breaks').length === 1, JSON.stringify(noteIn('coiling; envelope breaks')));
check('an equals sign between words is reported', noteIn('warm air = rises').length === 1);
check('an arrow between words is reported', noteIn('heat → expands').length === 1);
check('an ampersand and "w/" are reported', noteIn('pairs &amp; twins').length === 1 && noteIn('room w/ window').length === 1);
check('a plain sentence is not', noteIn('The threads coil into chromosomes').length === 0);
check('a quantity with its symbol is not', noteIn('θ₁ = 30°').length === 0 && noteIn('target = 25').length === 0 && noteIn('v = 3 m/s').length === 0);
check('a reaction arrow between formulas is not', noteIn('2H₂O → O₂ + 4H⁺').length === 0);
check('a word equation is not', noteIn('speed = distance / time').length === 0 && noteIn('carbon dioxide + water → glucose + oxygen').length === 0);
check('a word equation with a times sign is not', noteIn('force = mass x acceleration').length === 0);
check('an ampersand inside a name is not', noteIn('AT&amp;T lays the cable').length === 0);
check('a back or two-way arrow between words is reported', noteIn('warm ↔ cold').length === 1 && noteIn('heat ⇌ light').length === 1);
const twoLines = wordingProblems(plain('<text x="20" y="190" font-size="16" fill="#111111"><tspan x="20" dy="0">The threads coil</tspan><tspan x="20" dy="18">into chromosomes; envelope breaks</tspan></text>')).filter(p => p.kind === 'note');
check('a caption on two lines is quoted with its lines apart', twoLines.length === 1 && /coil into/.test(twoLines[0].message), JSON.stringify(twoLines));

section('a letter code the picture never explains is found');
const codes = (...texts) => wordingProblems(plain(texts.map((t, i) => label(20 + 40 * i, 120, t)).join(''))).filter(p => p.kind === 'code');
const legion = codes('H', 'H', 'H', 'P', 'P', 'T', 'T');
check('a code written on several blocks with no key is reported once per code',
    legion.length === 3 && legion.map(p => p.label).sort().join('') === 'HPT', JSON.stringify(legion));
check('…not when a key on the picture spells it out',
    wordingProblems(plain(`${label(20, 120, 'H')}${label(60, 120, 'H')}${label(20, 200, 'H = hastati, the youngest')}`)).filter(p => p.kind === 'code').length === 0);
check('a caption listing the codes is not a key, nor a word that starts with one',
    wordingProblems(plain(`${label(20, 120, 'T')}${label(60, 120, 'T')}${label(20, 200, 'Three lines: H, P, T')}`)).filter(p => p.kind === 'code').length === 1);
check('a code written once (a point P, the vanishing point) is left alone', codes('P', 'VP').length === 0);
check('atoms in a molecule are symbols, not codes', codes('H', 'H', 'H', 'C', 'Br', 'O').length === 0);
check('a group of atoms is a symbol too', codes('OH', 'OH', 'O2', 'O2').length === 0);
check('a later word in a caption is not a key',
    wordingProblems(plain(`${label(20, 120, 'A')}${label(60, 120, 'A')}${label(20, 200, 'A wave travels right')}`)).filter(p => p.kind === 'code').length === 1);
check('a name with the code in brackets is a key',
    wordingProblems(plain(`${label(20, 120, 'T')}${label(60, 120, 'T')}${label(20, 200, 'triarii (T)')}`)).filter(p => p.kind === 'code').length === 0);

section('a solid shape nothing names is found');
const box = (x, y, w, h, fill = '#2563eb', extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"${extra}/>`;
const unnamed = (body) => wordingProblems(plain(body)).filter(p => p.kind === 'unnamed');
const plan = unnamed(`${box(60, 80, 24, 52)}${box(276, 80, 24, 52)}${box(150, 60, 60, 24, '#dc2626')}${label(130, 220, 'central axis')}`);
check('two unnamed blue rooms are one problem, the red room another',
    plan.length === 2 && /2 shapes/.test(plan.map(p => p.message).join(' ')), JSON.stringify(plan));
check('a shape with its name beside it is named',
    unnamed(`${box(150, 60, 60, 24, '#dc2626')}${label(150, 104, 'Main room')}`).length === 0);
check('one of a matching pair named names both',
    unnamed(`${box(60, 80, 24, 52)}${box(276, 80, 24, 52)}${label(40, 150, 'side room')}`).length === 0);
check('a box holding its own words is named', unnamed(`${box(40, 80, 40, 30, '#94a3b8')}${label(50, 100, '25')}`).length === 0);
check('dots, tints and the backdrop are not shapes to name',
    unnamed(`${box(0, 0, 360, 240, '#2563eb', ' fill-opacity="0.18"')}${box(0, 0, 360, 240, '#111111')}<circle cx="100" cy="100" r="4" fill="#111111"/>${box(40, 40, 80, 60, '#2563eb', ' fill-opacity="0.2"')}`).length === 0);
const outlined = ' fill-opacity="0.25" stroke="#1e40af" stroke-width="2"';
check('a tinted box with a drawn outline is a thing to name, not a region',
    unnamed(`${box(60, 80, 24, 52, '#2563eb', outlined)}${box(276, 80, 24, 52, '#2563eb', outlined)}${label(130, 220, 'central axis')}`).length === 1);
check('an outlined tint with its name beside it is named',
    unnamed(`${box(150, 60, 60, 24, '#b45309', outlined)}${label(150, 104, 'Main hall')}`).length === 0);
check('a row name at the start of its row names the row',
    unnamed(`${label(12, 106, 'hastati')}${box(104, 88, 32, 24, '#2563eb', outlined)}${box(156, 88, 32, 24, '#2563eb', outlined)}`).length === 0);
check('a word far along the row does not',
    unnamed(`${label(12, 106, 'hastati')}${box(204, 88, 32, 24, '#2563eb', outlined)}`).length === 1);
check('a level word in the middle of the picture is not a row name (a phase label beside a planet)',
    unnamed(`${label(110, 166, 'New')}<circle cx="210" cy="160" r="16" fill="#2563eb"/>`).length === 1);
check('a name joined to the shape by a leader line names it',
    unnamed(`<circle cx="210" cy="160" r="16" fill="#2563eb"/><line x1="210" y1="176" x2="210" y2="198" stroke="#1e3a8a"/>${label(190, 213, 'Earth')}`).length === 0);
check('words drawn in the same group as a moving box name it',
    unnamed(`<g><animateTransform attributeName="transform" type="translate" values="0 0;80 0;80 0;80 0" dur="8s" repeatCount="indefinite"/><g>${box(40, 80, 72, 32, '#16a34a', outlined)}${label(52, 100, 'Morgen')}</g></g>`).length === 0);
const popIn = '<animateTransform attributeName="transform" type="scale" values="0.2;0.2;1;1;0.2" keyTimes="0;0.02;0.07;0.95;1" dur="12s" repeatCount="indefinite"/>';
check('a shape that pops in and then holds is read where it rests',
    unnamed(`<g transform="translate(100 155)"><g>${popIn}${box(-14, -32, 28, 64)}</g></g>`).length === 1);
check('a shape that moves is left to the clock',
    unnamed(`<g>${box(60, 80, 24, 52)}<animateTransform attributeName="transform" type="translate" values="0 0;100 0" dur="4s" repeatCount="indefinite"/></g>`).length === 0);
check('a name beside a box in its own growing group names it',
    unnamed(`<g>${popIn}${box(100, 100, 40, 30)}${label(150, 120, 'hastati')}</g>`).length === 0);
const slideIn = unnamed(`<g><animateTransform attributeName="transform" type="translate" values="-300 0;-300 0;0 0;0 0" keyTimes="0;0.7;0.75;1" dur="12s" repeatCount="indefinite"/>${box(100, 100, 40, 30)}</g>${label(150, 120, 'hastati')}`);
check('a part that slides in late is read where it lands, not off the frame', slideIn.length === 0, JSON.stringify(slideIn));
check('a stack drawn as one group is named by one name beside the stack',
    unnamed(`<g fill="#2563eb">${box(106, 112, 88, 6, '#2563eb')}${box(118, 124, 64, 6, '#2563eb')}${box(130, 136, 40, 6, '#2563eb')}</g>${label(104, 148, 'bracket set', ' text-anchor="end"')}`).length === 0);
check('…but shapes far apart in one group are not one part',
    unnamed(`<g>${box(20, 40, 30, 30)}${box(300, 180, 40, 30)}</g>${label(54, 60, 'house')}`).length === 1);
const waitIn = (attr, values) => `<animate${attr === 'transform' ? 'Transform attributeName="transform" type="translate"' : ` attributeName="${attr}"`} values="${values}" keyTimes="0;0.7;0.72;1" dur="12s" repeatCount="indefinite"/>`;
check('a part that waits unseen and fades in where it lands is read where it lands',
    unnamed(`<g>${waitIn('transform', '0 60;0 60;0 0;0 0')}<rect x="100" y="60" width="40" height="30" fill="#2563eb">${waitIn('opacity', '0;0;1;1')}</rect></g>${label(150, 80, 'hastati')}`).length === 0);
check('a legend swatch names the shapes of its colour',
    unnamed(`${box(40, 40, 80, 40, '#16a34a')}${box(250, 200, 14, 14, '#16a34a')}${label(270, 212, 'Reactant')}`).length === 0);
check('a shape placed by its own transform is compared where it is drawn',
    unnamed(`<g>${popIn}<rect transform="translate(200 100)" x="0" y="0" width="40" height="30" fill="#2563eb"/>${label(245, 120, 'Name')}</g>`).length === 0);
check('a ground strip across the frame is ground, not a part',
    unnamed(`${box(0, 190, 360, 30, '#d1d5db')}${box(150, 100, 40, 40)}${label(200, 125, 'block')}`).length === 0);
check('a drawing it cannot read is not judged', wordingProblems('<svg') === null);

// ai.js opened the scratch database at import; Windows refuses to delete an
// open file, so close it first and treat a leftover temp dir as cosmetic.
try { (await import('../server/database.js')).default.close(); } catch { /* already closed */ }
try { rmSync(SCRATCH, { recursive: true, force: true }); } catch { /* temp dir, best effort */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
