#!/usr/bin/env node
/**
 * Films the README hero: a library of courses, a new one typed in (its icon and colour arrive; a
 * callout in the form points at Course material, where your own files and links go), the course
 * written on the globe, Start Studying, the first lesson with its animation, then its question
 * answered and marked. One continuous take, no camera moves; the model's replies come from
 * recordings (serve.mjs).
 *
 *   node tools/hero/film.mjs --recorder <demo.mjs> --cassettes <dir> [options]
 *
 *   --recorder <file>     the screen recorder module (exports record(opts, script)); env HERO_RECORDER
 *   --cassettes <dir>     recorded model replies (see serve.mjs); env HERO_CASSETTES
 *   --work <dir>          scratch folder for the library, frames and checks (default: a new temp folder)
 *   --out <file>          the clip (default <work>/hero.webp)
 *   --port <n>            the app's port (default 3536)
 *   --stepped             frame-stepped capture: the page and the replayed model run on the film's
 *                         clock, so a busy machine films the same clip, only slower
 *   --fps <n>             frames a second (default 40 with --stepped, else 20)
 *   --until <scene>       stop after a scene: created | opened | end (default end)
 *   --wait-feed           after the course is drafted, cut until its first topic's lessons are written
 *   --from <dir>          the library the take starts with (its library.db is copied)
 *   --fallback-log, --order-logs, --no-fallback, --record, --record-url, --max-usd, --max-real: passed
 *                         to serve.mjs
 *
 * Env: HERO_NAME, HERO_DESCRIPTION (the course typed in), HERO_SIZE (the size pressed in the form:
 * Medium by default, empty for none), LAPSE (how much faster the course is
 * written, default 6), DRAW_LAPSE (the animation's drawing, default 4), HERO_HOLD (how long the
 * animation is watched, in ms, default 8500).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const Database = createRequire(join(ROOT, 'package.json'))('better-sqlite3');

const opt = { recorder: process.env.HERO_RECORDER, cassettes: process.env.HERO_CASSETTES, port: 3536, until: 'end', pass: [] };
{
    // The server's own HERO_* fallbacks, turned into options so their paths resolve from here.
    const env = [['--fallback-log', 'HERO_FALLBACK_LOG'], ['--order-logs', 'HERO_ORDER_LOGS'], ['--no-fallback', 'HERO_NO_FALLBACK']]
        .flatMap(([flag, name]) => (process.env[name] ? [flag, process.env[name]] : []));
    const argv = [...env, ...process.argv.slice(2)];
    for (let i = 0; i < argv.length; i++) {
        const k = argv[i];
        const v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${k} needs a value`); return x; };
        if (k === '--recorder') opt.recorder = v();
        else if (k === '--cassettes') opt.cassettes = v();
        else if (k === '--work') opt.work = v();
        else if (k === '--out') opt.out = v();
        else if (k === '--port') opt.port = Number(v());
        else if (k === '--stepped') opt.stepped = true;
        else if (k === '--fps') opt.fps = Number(v());
        else if (k === '--until') opt.until = v();
        else if (k === '--wait-feed') opt.waitFeed = true;
        // Paths are resolved here: the server runs from the repository root, not from here.
        else if (k === '--from' || k === '--fallback-log') opt.pass.push(k, resolve(v()));
        else if (k === '--order-logs') opt.pass.push(k, v().split(',').filter(Boolean).map((p) => resolve(p)).join(','));
        else if (['--no-fallback', '--record-url', '--max-usd', '--max-real'].includes(k)) opt.pass.push(k, v());
        else if (k === '--record') opt.pass.push(k);
        else throw new Error(`unknown option ${k}`);
    }
}
if (!opt.recorder || !opt.cassettes) throw new Error('usage: film.mjs --recorder <demo.mjs> --cassettes <dir> [options]');
const SCENES = ['created', 'opened', 'end'];
if (!SCENES.includes(opt.until)) throw new Error(`--until is one of ${SCENES.join(', ')}`);
// 20 fps is too coarse for the drawing's thin moving lines (they hop); stepping makes 40 affordable.
opt.fps ??= opt.stepped ? 40 : 20;
if (!(opt.fps >= 1 && opt.fps <= 60)) throw new Error('--fps is between 1 and 60');
const WORK = resolve(opt.work || mkdtempSync(join(tmpdir(), 'hero-film-')));
const LIB = join(WORK, 'library');
if (existsSync(LIB)) throw new Error(`every take needs a new library: ${LIB} exists`);
mkdirSync(WORK, { recursive: true });
const OUT = resolve(opt.out || join(WORK, 'hero.webp'));
const { record } = await import(pathToFileURL(resolve(opt.recorder)).href);

const NAME = process.env.HERO_NAME || 'How the Human Brain Works';
const DESCRIPTION = process.env.HERO_DESCRIPTION || 'Understand how my brain senses, remembers, sleeps and makes decisions';
const SIZES = ['', 'Auto', 'Short', 'Medium', 'Long'];
const SIZE = SIZES.find((s) => s === (process.env.HERO_SIZE ?? 'Medium'));
if (SIZE === undefined) throw new Error(`HERO_SIZE is one of ${SIZES.slice(1).join(', ')}, or empty`);
const LAPSE = Number(process.env.LAPSE || 6);
if (!(LAPSE >= 1 && LAPSE <= 60)) throw new Error('LAPSE is between 1 and 60');
const HOLD = Number(process.env.HERO_HOLD || 8500);
const DRAW_LAPSE = Number(process.env.DRAW_LAPSE || 4);
const BASE = `http://127.0.0.1:${opt.port}`;
// The toasts, the task dock and the floating update/help chips are not part of the story.
const HIDE_CSS = '.fixed.safe-top-4.z-\\[60\\], .fixed.safe-bottom-3.left-1\\/2.z-40, .fixed.z-40[class*="max-w-[calc(100vw-1.5rem"] { display: none !important; }';
const HIDE_JS = `(() => { const s = document.createElement('style'); s.id = 'hero-hide'; s.textContent = ${JSON.stringify(HIDE_CSS)}; (document.head || document.documentElement).appendChild(s); })()`;
// While the film runs n times faster, every endless animation (a spinner, a pulse) runs 1/n as
// fast, so it turns at its real speed on screen.
const SLOW_JS = `(() => { if (window.__demoSlow) return 1; window.__demoSlow = 1; window.__demoRate = window.__demoRate || 1;
    setInterval(() => { for (const a of document.getAnimations()) { const t = a.effect && a.effect.getTiming && a.effect.getTiming(); if (t && t.iterations === Infinity && a.playbackRate !== window.__demoRate) a.playbackRate = window.__demoRate; } }, 50);
    return 1; })()`;
// A headless browser grants pointer lock and would hold the desktop's real mouse.
const NO_POINTER_LOCK = 'Element.prototype.requestPointerLock = function () { return Promise.resolve(); };';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const dbq = (sql, ...a) => { const db = new Database(join(LIB, 'library.db'), { readonly: true }); try { return db.prepare(sql).all(...a); } finally { db.close(); } };

// ---- the app -------------------------------------------------------------------------------
const logPath = join(WORK, 'server.log');
const serverArgs = [join(ROOT, 'tools', 'hero', 'serve.mjs'), '--library', LIB, '--port', String(opt.port), '--cassettes', resolve(opt.cassettes), ...opt.pass, ...(opt.stepped ? ['--film-clock'] : [])];
// Something already answering the port (an earlier run's server) would be driven instead.
if (await fetch(`${BASE}/api/build`, { signal: AbortSignal.timeout(20000) }).then(() => true, (e) => e?.name === 'TimeoutError')) throw new Error(`port ${opt.port} is already in use; pass another --port`);
// A fresh file per take: an earlier take's READY line would be read as this one's.
// One descriptor for both streams, so they share an offset.
const logFd = openSync(logPath, 'w');
const server = spawn(process.execPath, serverArgs, { cwd: ROOT, stdio: ['ignore', logFd, logFd] });
let up = false;
// Up to ten minutes: a machine busy with other work starts it slowly.
for (let i = 0; i < 1200 && !up; i++) {
    await sleep(500);
    if (server.exitCode !== null) break;
    up = readFileSync(logPath, 'utf8').includes('HERO-SERVER-READY') && await fetch(`${BASE}/api/build`).then((r) => r.ok, () => false);
}
if (!up) { server.kill(); throw new Error(`the app did not start; see ${logPath}`); }
const ready = JSON.parse(readFileSync(logPath, 'utf8').match(/HERO-SERVER-READY (.*)/)[1]);
if (resolve(ready.dbPath) !== resolve(join(LIB, 'library.db')) || ready.port !== opt.port) { server.kill(); throw new Error(`the server bound ${ready.port} for ${ready.dbPath}, not ${opt.port} for the take's library`); }
stamp('serving', LIB);
// The replayed model follows the film's clock (stepped takes only).
const onClock = opt.stepped ? (t, auto) => fetch(`${BASE}/__film/clock?t=${t}&auto=${auto ? 1 : 0}`).then(() => { }) : undefined;

async function lapse(d, n) {
    await d.evaluate(`(window.__demoRate = ${1 / n}, ${SLOW_JS})`);
    d.speed(n);
}
/** The writing goes `n` times faster while the globe, the cursor and the counts keep their own pace:
 *  the server's time runs ahead of the film's. In a real-time take the film itself is sped up. */
async function writingPace(d, n) {
    if (!opt.stepped) return lapse(d, n);
    const r = await fetch(`${BASE}/__film/pace?x=${n}`);
    if (!r.ok) throw new Error(`pace ${n}: ${r.status}`);
}
// Scroll `el`'s own scroller so it sits `offset` px below the viewport top, eased over `ms`.
const glide = (d, elExpr, offset, ms = 1600) => d.evaluate(`(async () => {
    const el = ${elExpr}; if (!el) return 'missing';
    let s = el.parentElement;
    while (s && !(s.scrollHeight > s.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(s).overflowY))) s = s.parentElement;
    if (!s) return 'no scroller';
    const from = s.scrollTop, to = Math.max(0, Math.min(s.scrollHeight - s.clientHeight, from + el.getBoundingClientRect().top - ${offset}));
    const t0 = performance.now();
    await new Promise(done => { const step = now => { const k = Math.min(1, (now - t0) / ${ms}); const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2; s.scrollTop = from + (to - from) * e; k < 1 ? requestAnimationFrame(step) : done(); }; requestAnimationFrame(step); });
    return Math.round(el.getBoundingClientRect().top);
})()`);
// A glide runs on the page's clock: in a stepped take the film must step while it runs.
const glideFilmed = async (d, elExpr, offset, ms) => {
    const p = glide(d, elExpr, offset, ms);
    if (!opt.stepped) return p;
    let done = false, val;
    p.then((v) => { done = true; val = v; }, () => { done = true; });
    while (!done) await d.wait(50);
    return val;
};
// The cursor onto what is being shown, a little in from the element's left edge.
async function pointAt(d, expr, ms = 800, at = 0.35) {
    const p = await d.evaluate(`(() => { const e = ${expr}; if (!e) return null; const r = e.getBoundingClientRect(); if (!r.height) return null; return [Math.round(r.left + Math.min(r.width * ${at}, 160)), Math.round(r.top + Math.min(r.height / 2, 14))]; })()`).catch(() => null);
    if (!p || p[1] < 70 || p[1] > 770) return false;
    await d.move({ x: p[0], y: p[1] }, { ms });
    return true;
}
// A card beside the New course form, its arrow on Course material: what can go there, so a
// viewer learns the course can be built from their own files and links. Not part of the app:
// it flies in from the right, holds, and fades before Create is pressed.
const CALLOUT_ICONS = {
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    video: '<rect x="2" y="5" width="20" height="14" rx="4"/><path d="m10 9 5 3-5 3z"/>',
    slides: '<path d="M2 3h20"/><path d="M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3"/><path d="m7 21 5-5 5 5"/>',
};
const CALLOUT_ITEMS = [['file', 'PDF, Word'], ['link', 'Web pages'], ['video', 'YouTube'], ['slides', 'Slides']];
const CALLOUT_SHOW = `(() => {
    const field = document.querySelector('[role=dialog] input[placeholder^="Paste a link"]');
    const dlg = document.querySelector('[role=dialog]');
    if (!field || !dlg) return 'missing';
    const add = [...dlg.querySelectorAll('button')].find(b => /Add files/.test(b.innerText)) || field;
    const tr = add.getBoundingClientRect(), dr = dlg.getBoundingClientRect();
    const probe = document.createElement('i'); probe.className = 'bg-accent'; document.body.appendChild(probe);
    const accent = getComputedStyle(probe).backgroundColor; probe.remove();
    const left = Math.round(dr.right + 34), width = Math.max(200, Math.min(256, innerWidth - 16 - left)), cy = Math.round((tr.top + tr.bottom) / 2);
    const root = document.createElement('div'); root.id = 'hero-callout';
    root.style.cssText = 'position:fixed;inset:0;z-index:2147483000;pointer-events:none;opacity:0;transform:translateX(28px);transition:opacity 380ms ease-out,transform 380ms ease-out;font:inherit';
    const icons = ${JSON.stringify(CALLOUT_ICONS)};
    const chips = ${JSON.stringify(CALLOUT_ITEMS)}.map(([k, label]) => '<div style="display:flex;align-items:center;gap:8px;font-size:0.875rem;color:#334155"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="' + accent + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + icons[k] + '</svg>' + label + '</div>').join('');
    root.innerHTML = '<svg style="position:absolute;left:0;top:0;overflow:visible" width="1" height="1"><path d="M' + (left - 6) + ' ' + cy + ' L' + Math.round(tr.right + 12) + ' ' + cy + '" stroke="' + accent + '" stroke-width="3" stroke-linecap="round" fill="none"/><path d="M' + Math.round(tr.right + 22) + ' ' + (cy - 8) + ' L' + Math.round(tr.right + 10) + ' ' + cy + ' L' + Math.round(tr.right + 22) + ' ' + (cy + 8) + '" stroke="' + accent + '" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>'
        + '<div style="position:absolute;left:' + left + 'px;width:' + width + 'px;box-sizing:border-box;padding:16px 18px;border-radius:16px;background:#fff;box-shadow:0 10px 30px rgba(15,23,42,.28);border:2px solid ' + accent + '">'
        + '<div style="font-size:1rem;font-weight:600;color:#0f172a;line-height:1.35">Add your own material</div>'
        + '<div style="font-size:0.875rem;color:#475569;line-height:1.4;margin:4px 0 12px">The course is built from them.</div>'
        + '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px 12px">' + chips + '</div></div>';
    document.body.appendChild(root);
    const card = root.lastElementChild;
    card.style.top = Math.round(cy - card.offsetHeight / 2) + 'px';
    requestAnimationFrame(() => requestAnimationFrame(() => { root.style.opacity = '1'; root.style.transform = 'none'; }));
    return 'ok';
})()`;
const CALLOUT_HIDE = `(() => { const r = document.getElementById('hero-callout'); if (!r) return 0; r.style.transition = 'opacity 300ms ease-in'; r.style.opacity = '0'; setTimeout(() => r.remove(), 320); return 1; })()`;
// The first of `blocks` (an expression for a list of visual blocks) that shows a drawing that moves.
const richIn = (blocks) => `[...${blocks}].find(v => {
    if (/couldn't be drawn|Draw it|Rendering|Generating|Drawing/.test(v.innerText)) return false;
    return [...v.querySelectorAll('svg animate, svg animateMotion, svg animateTransform, canvas, iframe')]
        .some(e => (e.closest('svg, canvas, iframe') || e).getBoundingClientRect().height > 140);
})`;
const RICH_VISUAL = richIn(`(document.querySelector('main') || document).querySelectorAll('.visual-block')`);
// The block Draw it was pressed on, once drawn: another drawn block on the page never stands in.
const MARKED_RICH = richIn(`document.querySelectorAll('[data-hero-visual="1"]')`);
// Wall-clock limits: a stepped take runs slower than the film it makes.
const limit = (ms) => (opt.stepped ? ms * 4 : ms);

// The topic Start Studying opens: the course's first.
function pickTopic() {
    const db = new Database(join(LIB, 'library.db'), { readonly: true });
    try {
        const pid = db.prepare('SELECT id FROM projects ORDER BY id DESC LIMIT 1').get().id;
        const leaves = db.prepare(`WITH RECURSIVE t(id, title, path) AS (
                SELECT id, title, printf('%06d', COALESCE(position, 0)) || printf('%08d', id) FROM nodes WHERE project_id = ? AND parent_id IS NULL AND is_note = 0
                UNION ALL SELECT n.id, n.title, t.path || '/' || printf('%06d', COALESCE(n.position, 0)) || printf('%08d', n.id) FROM nodes n JOIN t ON n.parent_id = t.id WHERE n.is_note = 0)
            SELECT t.id, t.title FROM t WHERE NOT EXISTS (SELECT 1 FROM nodes c WHERE c.parent_id = t.id AND c.is_note = 0) ORDER BY path`).all(pid);
        return { projectId: pid, topics: leaves.length, ...leaves[0] };
    } finally { db.close(); }
}

const refusedCalls = () => {
    const f = join(LIB, 'replay.jsonl');
    if (!existsSync(f)) return [];
    // The server is still appending: a half-written last line is skipped.
    return readFileSync(f, 'utf8').split('\n').flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : []; } catch { return []; } }).filter((e) => ['refused', 'embed-refused', 'blocked', 'capped'].includes(e.how));
};
/** Fail the take on a call nothing answered: the film would show a screen the app never shows. */
function allAnswered(when) {
    const r = refusedCalls();
    if (r.length) throw new Error(`${when}: ${r.length} call(s) not answered, e.g. ${r[0].how} "${r[0].label || r[0].origin || r[0].key}"; see ${join(LIB, 'replay.jsonl')}`);
}

// Off camera: wait until the filmed topic has its written lesson and nothing runs for 10 s.
async function waitFeed(topicId) {
    const t1 = Date.now();
    let idle = 0, last = '';
    for (;;) {
        const list = await fetch(`${BASE}/api/tasks`).then((r) => r.json()).catch(() => []);
        const busy = (Array.isArray(list) ? list : list.tasks || []).filter((t) => t.status === 'running' || t.status === 'queued');
        const left = dbq(`SELECT COUNT(*) c FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND status = 'ready'`, topicId)[0].c ? 0 : 1;
        const s = `busy ${busy.map((t) => t.kind).join(',') || '-'}, ${left ? 'no lesson yet' : 'lesson written'}`;
        if (s !== last) { stamp('feed', s); last = s; }
        // A call with no recording fails the same way on every retry: stop instead of waiting.
        allAnswered('the feed');
        idle = busy.length === 0 && left === 0 ? idle + 1 : 0;
        if (idle >= 5) break;
        if (Date.now() - t1 > 40 * 60e3) throw new Error(`feed not written in 40 min: ${s}`);
        if (busy.length === 0 && left > 0 && Date.now() - t1 > 60e3) await fetch(`${BASE}/api/feed?nodeId=${topicId}&limit=5`).catch(() => { });
        await sleep(2000);
    }
    stamp('feed written in', Math.round((Date.now() - t1) / 1000), 's');
}

let result;
try {
    result = await record({
        url: `${BASE}/projects`, waitFor: 'text=New course', out: OUT,
        viewport: { width: 1280, height: 800, scale: 2 }, fps: opt.fps, theme: 'light', locale: 'en-US',
        keepFrames: true, tail: 600, strictSize: true, start: [880, 560],
        workDir: join(WORK, 'frames'), checkDir: join(WORK, 'check'),
        fade: 0, soften: 0, progressBar: { color: '#0E7490', marks: false },
        stepped: !!opt.stepped, onClock,
        setup: async (d) => {
            await d.send('Page.addScriptToEvaluateOnNewDocument', { source: NO_POINTER_LOCK });
            await d.evaluate(NO_POINTER_LOCK);
            await d.send('Page.addScriptToEvaluateOnNewDocument', { source: `document.addEventListener('DOMContentLoaded', () => ${HIDE_JS})` });
            await d.evaluate(HIDE_JS);
            await d.send('Page.addScriptToEvaluateOnNewDocument', { source: SLOW_JS });
            await d.evaluate(SLOW_JS);
            await d.wait(1200);
        },
    }, async (d) => {
        await d.dwell(600);                                  // the library
        await d.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'New course'); if (b) b.setAttribute('data-hero-new', '1'); return !!b; })()`);
        await d.click('[data-hero-new="1"]', { after: 250 });
        await d.waitFor('[role=dialog] [data-tile]', 10000);
        await d.dwell(900);                                  // Create | Import
        await d.click('[role=dialog] [data-tile]', { after: 250 });
        await d.waitFor('input[placeholder^="e.g., Machine"]', 10000);
        await d.dwell(500);                                  // the empty form
        await lapse(d, 3);
        await d.type('input[placeholder^="e.g., Machine"]', NAME, { cps: 14 });
        await lapse(d, 1);
        // Leaving the name asks for its icon and colour: they arrive in the tile before it while the
        // goal is still empty, so that nothing else moves then.
        const tile = `(() => { const i = document.querySelector('input[placeholder^="e.g., Machine"]'); return i.closest('.relative')?.querySelector('button')?.outerHTML || ''; })()`;
        const plainTile = await d.evaluate(tile);
        await d.click('[role=dialog] textarea', { after: 100 });
        const tl = Date.now();
        while (await d.evaluate(tile) === plainTile) {
            if (Date.now() - tl > limit(60e3)) throw new Error('no icon and colour came');
            await d.wait(100);
        }
        await d.dwell(1100);                                 // the icon and the colour, seen
        await lapse(d, 3);
        await d.type('[role=dialog] textarea', DESCRIPTION, { cps: 22 });
        await lapse(d, 1);
        await d.dwell(400);                                  // the filled form
        if (SIZE) {
            const picked = await d.evaluate(`(() => { const b = [...document.querySelectorAll('[role=dialog] button, [role=dialog] [role=radio]')].find(b => b.innerText.trim() === ${JSON.stringify(SIZE)}); if (b) b.setAttribute('data-hero-size', '1'); return !!b; })()`);
            if (!picked) throw new Error(`the form has no size ${SIZE}`);
            await d.click('[data-hero-size="1"]', { after: 100 });
            await d.dwell(700);                              // how many topics that is
        }
        if (await d.evaluate(CALLOUT_SHOW) !== 'ok') throw new Error('Course material is not in the form');
        // Read in full: 0.8 s + 1 s per 15 characters of its ~80. Halfway the cursor goes where the
        // arrow points, so the hold is not a still.
        await d.dwell(2300);
        const addFiles = await d.evaluate(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find(b => /Add files/.test(b.innerText)); if (!b) return null; const r = b.getBoundingClientRect(); return [Math.round(r.left + r.width * 0.5), Math.round(r.bottom + 16)]; })()`);
        if (addFiles) await d.move({ x: addFiles[0], y: addFiles[1] }, { ms: 1000 });
        await d.dwell(2400);
        await d.evaluate(CALLOUT_HIDE);
        await d.dwell(350);
        await d.click('text=Create with AI', { after: 300 });
        stamp('create pressed');
        await d.waitFor('text=Stop creating', 20000).catch(() => { });
        // The cursor waits where Start Studying will be, a little to its right and off the words.
        await d.move({ x: 820, y: 700 }, { ms: 700 });
        const t0 = Date.now();
        await writingPace(d, LAPSE);
        const lapseCap = await d.caption(`Writing the course · ${LAPSE}× speed`, 600000);
        let count = '';
        for (;;) {
            const s = await d.evaluate(`(() => { const t = (document.querySelector('[data-creation-screen]') || document.body).innerText; return /Course fully created|Short course ready/.test(t) ? 'done' : /Creation stopped|Open Partial Course|Set up AI|Open AI settings|Try again/.test(t) ? 'fail ' + t.slice(0, 400) : 'on ' + (t.match(/Topics: .*/) || [''])[0]; })()`);
            if (s === 'done') break;
            if (s.startsWith('fail')) throw new Error('creation failed: ' + s);
            if (s !== count) { count = s; stamp(s); }
            if (Date.now() - t0 > limit(15 * 60e3)) throw new Error('creation took too long');
            await d.wait(250);
        }
        stamp('course drafted in', Math.round((Date.now() - t0) / 1000), 's (wall)');
        await writingPace(d, 1);
        lapseCap.end();
        allAnswered('creation');
        const pick = pickTopic();
        stamp('course', pick.topics, 'topics; filmed topic', JSON.stringify(pick));
        if (opt.waitFeed) {
            // The planet turns to the whole course first; then it stands still, so the cut does not show.
            await d.dwell(3600);
            d.pause();
            await waitFeed(pick.id);
            // Start Studying joins Go to Course once the first lesson is written: off camera too.
            for (let i = 0; i < 120 && !await d.evaluate('/Start Studying/.test(document.body.innerText)'); i++) await sleep(500);
            await d.resume({ ms: 0 });
        } else {
            fetch(`${BASE}/api/feed?nodeId=${pick.id}&limit=5`).catch(() => { });
        }
        await d.dwell(900);                                   // the finished run
        if (opt.until === 'created') return;
        await d.waitFor('text=Start Studying', limit(120e3));
        await d.click('text=Start Studying', { after: 300 });
        // The course's first lesson, from its top.
        await d.waitFor('main .visual-block', limit(60e3));
        await d.dwell(500);                                   // the lesson opens
        await pointAt(d, `[...document.querySelectorAll('main h2, main h3, h2, h3')].find(h => h.getBoundingClientRect().left > 300 && h.getBoundingClientRect().left < 800)`, 1200);
        await d.dwell(900);                                   // the lesson, from its top
        if (opt.until === 'opened') return;
        // Its animation is drawn when asked: down to it, Draw it, the drawing as a time-lapse.
        // Decided on the button: a block already drawn elsewhere in the lesson must not skip this one.
        const drawable = await d.evaluate(`(() => {
            const b = [...document.querySelectorAll('main .visual-block button')].find(b => /^(Draw it|Build widget)$/.test(b.innerText.trim()));
            if (!b) return false;
            b.setAttribute('data-hero-draw', '1'); b.closest('.visual-block').setAttribute('data-hero-visual', '1');
            return true;
        })()`);
        if (!drawable && !await d.evaluate(`(() => { const v = ${RICH_VISUAL}; return v ? 'ok' : ''; })()`)) throw new Error('the first lesson has no animation to draw');
        if (drawable) {
            await glideFilmed(d, `document.querySelector('[data-hero-visual="1"]')`, 220, 1800);
            await d.dwell(600);                               // what it will draw, read
            await d.click('[data-hero-draw="1"]', { after: 300 });
            // The cursor steps off the card while the model draws.
            const side = await d.evaluate(`(() => { const v = document.querySelector('[data-hero-visual="1"]'); if (!v) return null; const r = v.getBoundingClientRect(); return [Math.round(Math.min(innerWidth - 40, r.right + 70)), Math.round(Math.min(740, r.top + 60))]; })()`);
            if (!side) throw new Error('the animation block went away after Draw it');
            await d.move({ x: side[0], y: side[1] }, { ms: 700 });
            await lapse(d, DRAW_LAPSE);
            const drawCap = await d.caption(`Drawing the animation · ${DRAW_LAPSE}× speed`, 600000);
            const t1 = Date.now();
            for (;;) {
                if (await d.evaluate(`(() => { const v = ${MARKED_RICH}; return v ? 'ok' : ''; })()`)) break;
                const state = await d.evaluate(`(() => { const v = document.querySelector('[data-hero-visual="1"]'); return !v ? 'gone' : /didn't work last time|couldn't be drawn/.test(v.innerText) ? 'failed' : ''; })()`);
                if (state === 'gone') throw new Error('the animation block went away while drawing');
                if (state === 'failed') throw new Error('the animation failed to draw');
                if (Date.now() - t1 > limit(240e3)) throw new Error('no animation in time');
                await d.wait(250);
            }
            await lapse(d, 1);
            drawCap.end();
        }
        // A block drawn on camera stays the one filmed; with none, the lesson's first drawn one.
        if (!drawable) await d.evaluate(`(() => { document.querySelectorAll('[data-hero-visual]').forEach(e => e.removeAttribute('data-hero-visual')); const v = ${RICH_VISUAL}; v.setAttribute('data-hero-visual', '1'); return 1; })()`);
        await glideFilmed(d, `document.querySelector('[data-hero-visual="1"]')`, 150, 1400);
        // A lesson drawn ahead holds its animation still under Play: pressed on
        // camera. One drawn by Draw it above plays on arrival and has none.
        const held = await d.evaluate(`(() => {
            const b = document.querySelector('[data-hero-visual="1"] button[aria-label="Play the animation"], [data-hero-visual="1"] button[aria-label="Play the simulation"]');
            if (!b) return false;
            b.setAttribute('data-hero-play', '1');
            return true;
        })()`);
        if (held) {
            await d.dwell(700);                               // the still frame, read
            await d.click('[data-hero-play="1"]', { after: 300 });
        }
        const VIS_SVG = `(document.querySelector('[data-hero-visual="1"] svg animate, [data-hero-visual="1"] svg animateTransform, [data-hero-visual="1"] canvas, [data-hero-visual="1"] iframe') || {}).closest?.('svg, canvas, iframe')`;
        // One stop just under the drawing, off the picture.
        const under = await d.evaluate(`(() => { const s = ${VIS_SVG}; if (!s) return null; const r = s.getBoundingClientRect(); return [Math.round(r.left + r.width * 0.62), Math.round(Math.min(r.bottom + 14, 760))]; })()`);
        if (under) await d.move({ x: under[0], y: under[1] }, { ms: 1000 });
        await d.dwell(HOLD);                                  // it moves, until its point is made
        await d.caption('Then prove it: every answer is marked', 3400);
        await d.dwell(1200);                                  // the caption, read before the page moves
        const STEM = '[data-question-stem]';
        if (!await d.evaluate(`!!document.querySelector('${STEM}')`)) {
            // A written lesson holds its question back until "Got it, continue".
            await d.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(b => /Got it, continue/.test(b.innerText)); if (b) b.setAttribute('data-hero-continue', '1'); return !!b; })()`);
            await glideFilmed(d, `document.querySelector('[data-hero-continue="1"]')`, 560, 3200);
            await d.dwell(500);
            await d.click('[data-hero-continue="1"]', { after: 300 });
            await d.waitFor(STEM, 30000).catch(() => { });
            await d.dwell(600);
        }
        const target = await chooseAnswer(d);
        stamp('answer', JSON.stringify(target));
        // The glide alone brings the question up: moving the cursor to it first would scroll it into
        // view in one frame.
        await glideFilmed(d, `document.querySelector('[data-hero-q="1"]')`, 200, 1800);
        await pointAt(d, `document.querySelector('[data-hero-q="1"] ${STEM}')`, 900, 0.6);
        await d.dwell(900);                                   // the question, read
        if (target.kind === 'button') await d.click('[data-hero-pick="1"]');
        else {
            await d.type('[data-hero-pick="1"]', target.text, { cps: 7 });
            await d.dwell(500);
            await d.click('[data-hero-q="1"] [data-hero-check="1"]');
        }
        const q = await d.locate('[data-hero-q="1"]', false);
        await d.move({ x: Math.min(1240, q.left + q.w + 30), y: q.y }, { ms: 600 });
        let marked = false;
        for (let i = 0; i < 300 && !marked; i++) {
            marked = !!await d.evaluate(`(() => { const r = document.querySelector('[data-hero-q="1"]'); return r && /Correct|Not quite|Not marked/.test(r.innerText) ? 'ok' : ''; })()`);
            if (!marked) await d.wait(200);
        }
        if (!marked) throw new Error('the answer was never marked');
        const over = await d.evaluate(`(() => { const r = document.querySelector('[data-hero-q="1"]'); const v = [...r.querySelectorAll('p')].find(p => /^(Correct|Not quite|Not marked)/.test(p.innerText.trim())); return v ? Math.round(v.parentElement.getBoundingClientRect().bottom + 60 - innerHeight) : 0; })()`);
        if (over > 0) await glideFilmed(d, `document.querySelector('[data-hero-q="1"]')`, 200 - over, 900);
        await d.dwell(2000);                                  // the verdict
        allAnswered('the take');
    });
} finally {
    server.kill();
}
console.log(JSON.stringify({ out: OUT, work: WORK, ...result }, null, 1));

// The first question on screen the library's own key can mark (a choice or a number).
async function chooseAnswer(d) {
    const qs = dbq(`SELECT id, node_id, content FROM feed_items WHERE kind = 'question'`).map((r) => ({ id: r.id, ...JSON.parse(r.content) }));
    const norm = (s) => String(s || '').replace(/[​-‍⁠﻿]/g, '').replace(/\$/g, '').replace(/\\displaystyle/g, '').replace(/\\[,;! ]/g, '').replace(/\s+/g, '').toLowerCase();
    const roots = await d.evaluate(`(() => {
        const plain = el => { const c = el.cloneNode(true); c.querySelectorAll('.katex').forEach(k => { const a = k.querySelector('annotation'); k.replaceWith(document.createTextNode(a ? a.textContent : k.textContent)); }); return c.textContent; };
        return [...document.querySelectorAll('[data-question-stem]')].map((stem, i) => {
            const root = stem.parentElement.parentElement; root.setAttribute('data-hero-root', String(i));
            return { i, stem: plain(stem), options: [...root.querySelectorAll('button[aria-pressed]')].map(plain), numeric: !!root.querySelector('input[inputmode=decimal]') };
        });
    })()`);
    for (const r of roots) {
        const q = qs.find((x) => norm(x.question).slice(0, 50) === norm(r.stem).slice(0, 50));
        if (!q) continue;
        const type = q.type || 'multiple_choice';
        if ((type === 'multiple_choice' || type === 'true_false') && r.options.length) {
            const want = norm(q.correct_answer);
            const idx = r.options.findIndex((o) => norm(o) === want || norm(o).endsWith(want));
            if (idx < 0) continue;
            await d.evaluate(`(() => { const root = document.querySelector('[data-hero-root="${r.i}"]'); root.setAttribute('data-hero-q', '1'); root.querySelectorAll('button[aria-pressed]')[${idx}].setAttribute('data-hero-pick', '1'); return 1; })()`);
            return { kind: 'button', type, answer: r.options[idx] };
        }
        if (type === 'numeric' && r.numeric) {
            await d.evaluate(`(() => { const root = document.querySelector('[data-hero-root="${r.i}"]'); root.setAttribute('data-hero-q', '1'); root.querySelector('input[inputmode=decimal]').setAttribute('data-hero-pick', '1'); const b = [...root.querySelectorAll('button')].find(b => b.textContent.trim() === 'Check answer'); b.setAttribute('data-hero-check', '1'); return 1; })()`);
            return { kind: 'numeric', type, text: String(q.correct_answer) };
        }
    }
    throw new Error('no answerable question on the page');
}
