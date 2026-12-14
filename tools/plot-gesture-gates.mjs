#!/usr/bin/env node
/**
 * tools/plot-gesture-gates.mjs — a thumb scrolling the feed scrolls the feed,
 * even when it lands on a graph.
 *
 *   node tools/plot-gesture-gates.mjs                  the checks below
 *   node tools/plot-gesture-gates.mjs --root <dir>     the browser half against another checkout's renderPlot
 *   node tools/plot-gesture-gates.mjs --browser <p>    a Chromium-based browser (default: Edge or Chrome)
 *
 * WHY. A function graph (```plot) pans and zooms through d3-zoom, which takes
 * every finger that lands on its drawing area. On a phone, a thumb swiping up
 * to scroll the feed that started on a graph dragged the graph instead and the
 * page stayed where it was. Measured in Edge at 390px with touch, on the
 * renderPlot before this gate: page moved 0px, graph dragged 250px.
 *
 * Two halves:
 *  1. The rule itself (`plotGestures.ts`, no DOM): a plain wheel and one finger
 *     belong to the page; a Ctrl/⌘ wheel, two fingers and a mouse drag belong to
 *     the graph; a second finger that lands while the page is already
 *     scrolling (an uncancelable touchstart) does not start a graph gesture.
 *  2. The real renderer in a real browser at phone width with touch: a one-
 *     finger swipe up that starts on the graph scrolls the page and leaves the
 *     graph where it was; two fingers spreading on it zoom the graph and leave
 *     the page; a mouse drag still pans it.
 *
 * Without Edge or Chrome the browser half is SKIPPED locally and fails in CI.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const value = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
const SRC = resolve(value('--root') ?? ROOT);
const require = createRequire(join(ROOT, 'package.json'));
const esbuild = require('esbuild');
const { findBrowser, openBrowser, removeScratch } = await import(pathToFileURL(join(ROOT, 'tools', 'docs-shots.mjs')).href);

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    if (ok) { pass++; console.log(`  ok    ${name}`); }
    else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};
const section = (name) => console.log(`\n${name}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scratch = mkdtempSync(join(tmpdir(), 'plot-gesture-gates-'));

try {
    // ---- 1. the rule ----
    section('the rule (plotGestures.ts)');
    const outfile = join(scratch, 'plotGestures.mjs');
    await esbuild.build({ entryPoints: [join(ROOT, 'src/components/visuals/plotGestures.ts')], bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent' });
    const { plotZoomFilter, PLOT_TOUCH_ACTION } = await import(pathToFileURL(outfile).href);
    const touch = (n, cancelable = true, onGraph = n) => ({ type: 'touchstart', touches: { length: n }, targetTouches: { length: onGraph }, cancelable });
    const rows = [
        ['a plain wheel scrolls the page', { type: 'wheel', ctrlKey: false, metaKey: false }, false],
        ['a Ctrl wheel (or a trackpad pinch) zooms the graph', { type: 'wheel', ctrlKey: true, metaKey: false }, true],
        ['a ⌘ wheel zooms the graph', { type: 'wheel', ctrlKey: false, metaKey: true }, true],
        ['one finger scrolls the page', touch(1), false],
        ['two fingers move the graph', touch(2), true],
        ['three fingers move the graph', touch(3), true],
        ['a second finger landing mid-scroll leaves the graph alone', touch(2, false), false],
        ['one finger on the graph and a thumb resting elsewhere is one finger', touch(2, true, 1), false],
        ['a left mouse drag pans the graph', { type: 'mousedown', button: 0, ctrlKey: false }, true],
        ['a right mouse press does not', { type: 'mousedown', button: 2, ctrlKey: false }, false],
        ['a Ctrl mouse press does not (d3-zoom default)', { type: 'mousedown', button: 0, ctrlKey: true }, false],
    ];
    for (const [name, e, want] of rows) check(name, plotZoomFilter(e) === want, `got ${plotZoomFilter(e)}`);
    const actions = String(PLOT_TOUCH_ACTION).split(/\s+/);
    check(`the drawing area lets the page pan both ways and keeps pinch for the graph (${PLOT_TOUCH_ACTION})`,
        actions.includes('pan-x') && actions.includes('pan-y') && !actions.includes('pinch-zoom') && !actions.includes('none') && !actions.includes('auto'));

    // ---- 2. the real renderer, a real browser, a phone ----
    section(`the real renderer at 390px with touch${SRC !== ROOT ? ` (renderPlot from ${SRC})` : ''}`);
    let browserPath = null;
    try { browserPath = findBrowser(value('--browser')); } catch (err) {
        if (process.env.CI) check('a browser to run in', false, err.message);
        else console.log(`  SKIPPED: ${err.message}`);
    }
    if (browserPath) {
        const entry = join(scratch, 'entry.ts');
        const spec = '{"data":[{"fn":"x^2 - 1"}],"xAxis":{"domain":[-3,3]}}';
        writeFileSync(entry, `import r from ${JSON.stringify(join(SRC, 'src/components/visuals/renderPlot.ts').replace(/\\/g, '/'))};
const ctx = { isDark: false, width: 358, palette: { accent: '#2563eb', series: ['#2563eb', '#dc2626'] } };
r(document.getElementById('g'), location.hash ? decodeURIComponent(location.hash.slice(1)) : ${JSON.stringify(spec)}, ctx as never).then(() => { (window as any).__ready = true; }, (e) => { (window as any).__ready = 'ERR ' + e.message; });`);
        // Only the plot renderer: the registry's other renderers are dynamic imports never taken here.
        const onlyPlot = { name: 'only-plot', setup(b) { b.onResolve({ filter: /.*/ }, (a) => (a.kind === 'dynamic-import' && a.path !== 'function-plot' ? { path: a.path, external: true } : undefined)); } };
        await esbuild.build({ entryPoints: [entry], bundle: true, format: 'iife', platform: 'browser', outfile: join(scratch, 'page.js'), nodePaths: [join(ROOT, 'node_modules')], plugins: [onlyPlot], logLevel: 'silent' });
        // A feed: text above and below the graph, taller than the window.
        writeFileSync(join(scratch, 'page.html'), '<!doctype html><meta name=viewport content="width=device-width,initial-scale=1">'
            + '<style>body{margin:0}p{margin:16px;height:300px;background:#eef}#g{margin:16px}</style>'
            + '<p></p><div id=g></div><p></p><p></p><p></p><script src="page.js"></script>');

        const page = await openBrowser(browserPath, { width: 390, height: 760, scale: 2 });
        try {
            await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 2, mobile: true });
            const state = `(() => { const r = document.querySelector('rect.zoom-and-drag'); const z = r.__zoom || { k: 1, x: 0, y: 0 }; const b = r.getBoundingClientRect();
                return { scrollY: Math.round(scrollY), k: z.k, x: Math.round(z.x), y: Math.round(z.y), cx: Math.round(b.left + b.width / 2), cy: Math.round(b.top + b.height / 2) }; })()`;
            const open = async (hash = '') => {
                await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
                // A new hash alone would not reload the page: through about:blank first.
                await page.send('Page.navigate', { url: 'about:blank' });
                await page.send('Page.navigate', { url: pathToFileURL(join(scratch, 'page.html')).href + hash });
                for (let i = 0; i < 150; i++) {
                    await sleep(100);
                    const ready = await page.evaluate('window.__ready').catch(() => undefined);
                    if (ready === true) break;
                    if (typeof ready === 'string') throw new Error(ready);
                }
                await page.evaluate(`document.getElementById('g').scrollIntoView({ block: 'center' })`);
                await sleep(200);
                return page.evaluate(state);
            };
            const fingers = (type, pts) => page.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i + 1 })) });

            // A thumb lands on the lower part of the graph and swipes up 250px.
            let s0 = await open();
            // CDP's touch never pinch-zooms the page, so the style is read, not inferred.
            const surface = await page.evaluate(`getComputedStyle(document.querySelector('rect.zoom-and-drag')).touchAction`);
            check(`the drawn graph's surface carries the touch-action (${surface})`, surface === 'pan-x pan-y');
            await fingers('touchStart', [[s0.cx, s0.cy + 80]]); await sleep(30);
            for (let d = 10; d <= 250; d += 10) { await fingers('touchMove', [[s0.cx, s0.cy + 80 - d]]); await sleep(16); }
            await fingers('touchEnd', []); await sleep(400);
            let s1 = await page.evaluate(state);
            check(`one finger swiping up on the graph scrolls the page (moved ${s1.scrollY - s0.scrollY}px)`, s1.scrollY - s0.scrollY >= 200);
            check(`... and leaves the graph where it was (dragged ${s1.x - s0.x},${s1.y - s0.y}; scale ${s1.k})`, s1.x === s0.x && s1.y === s0.y && s1.k === s0.k);

            // Two fingers, the second landing after the first, spreading apart.
            s0 = await open();
            await fingers('touchStart', [[s0.cx - 20, s0.cy]]); await sleep(30);
            await fingers('touchStart', [[s0.cx - 20, s0.cy], [s0.cx + 20, s0.cy]]); await sleep(30);
            for (let d = 20; d <= 80; d += 10) { await fingers('touchMove', [[s0.cx - d, s0.cy], [s0.cx + d, s0.cy]]); await sleep(30); }
            await fingers('touchEnd', []); await sleep(300);
            s1 = await page.evaluate(state);
            check(`two fingers spreading on the graph zoom it (scale ${s1.k.toFixed(2)})`, s1.k > 1.5);
            check(`... and leave the page where it was (moved ${s1.scrollY - s0.scrollY}px)`, s1.scrollY === s0.scrollY);

            // A tap names the point under the finger (the vertex of x² − 1).
            const vertex = `(() => { const c = [...document.querySelectorAll('.vb-keypoint-dot')].map(d => d.getBoundingClientRect()).sort((a, b) => b.top - a.top)[0]; return { x: Math.round(c.left + c.width / 2), y: Math.round(c.top + c.height / 2) }; })()`;
            const named = `(() => { const l = document.querySelector('.vb-keypoint-label'); return l && !l.hidden ? l.textContent : null; })()`;
            await open();
            let v = await page.evaluate(vertex);
            await fingers('touchStart', [[v.x, v.y]]); await sleep(40);
            await fingers('touchEnd', []); await sleep(200);
            const tapped = await page.evaluate(named);
            check(`a tap on a point names it (${tapped})`, typeof tapped === 'string' && tapped.includes('(0, −1)'));
            // A second finger landing beside the first is a pinch starting, not a
            // tap: lifting the first at once must not name anything.
            await open();
            v = await page.evaluate(vertex);
            await fingers('touchStart', [[v.x, v.y]]); await sleep(30);
            await fingers('touchStart', [[v.x, v.y], [v.x + 6, v.y]]); await sleep(30);
            await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [{ x: v.x + 6, y: v.y, id: 2 }] }); await sleep(30);
            await fingers('touchEnd', []); await sleep(200);
            const pinched = await page.evaluate(named);
            check(`two fingers are never read as a tap (${pinched ?? 'nothing named'})`, pinched === null);

            // Sticky axes sit on the zero lines, so the guides end there, where
            // the coordinates are read, not at the window's lower and left edges.
            await open('#' + encodeURIComponent('{"data":[{"fn":"(x-1)^2 - 1"}],"xAxis":{"domain":[-3,3],"position":"sticky"},"yAxis":{"domain":[-3,4],"position":"sticky"}}'));
            v = await page.evaluate(vertex);
            await fingers('touchStart', [[v.x, v.y]]); await sleep(40);
            await fingers('touchEnd', []); await sleep(200);
            const ends = await page.evaluate(`(() => {
                const at = (sel) => { const m = /translate\\(([-\\d.e]+)[ ,]+([-\\d.e]+)\\)/.exec(document.querySelector(sel)?.getAttribute('transform') ?? ''); return m ? [+m[1], +m[2]] : null; };
                const g = [...document.querySelectorAll('.vb-keypoint-guide')].map(l => ['x1', 'y1', 'x2', 'y2'].map(a => +l.getAttribute(a)));
                return { named: document.querySelector('.vb-keypoint-label')?.textContent ?? null, g, xAxis: at('g.x.axis'), yAxis: at('g.y.axis') };
            })()`);
            const down = ends.g.find(([x1, , x2]) => x1 === x2), across = ends.g.find(([, y1, , y2]) => y1 === y2);
            check(`with sticky axes the guides end on the axes at the zero lines (${ends.named}; ${JSON.stringify(ends)})`,
                !!down && !!across && !!ends.xAxis && !!ends.yAxis && Math.abs(down[3] - ends.xAxis[1]) < 0.5 && Math.abs(across[2] - ends.yAxis[0]) < 0.5
                && String(ends.named).includes('(1, −1)'));

            // A mouse drag on a desktop still pans the graph.
            s0 = await open();
            await page.send('Emulation.setTouchEmulationEnabled', { enabled: false });
            await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: s0.cx, y: s0.cy, button: 'left', buttons: 1, clickCount: 1 });
            for (let d = 10; d <= 60; d += 10) { await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: s0.cx + d, y: s0.cy, button: 'left', buttons: 1 }); await sleep(20); }
            await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: s0.cx + 60, y: s0.cy, button: 'left', buttons: 0, clickCount: 1 });
            await sleep(200);
            s1 = await page.evaluate(state);
            check(`a mouse drag still pans the graph (moved ${s1.x - s0.x}px)`, s1.x - s0.x >= 40);
        } catch (err) {
            check('the browser half ran', false, err.message.split('\n')[0]);
        } finally {
            await page.close();
        }
    }
} finally {
    removeScratch(scratch);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
