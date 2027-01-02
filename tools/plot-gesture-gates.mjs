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
 *  3. A lesson animation held under Play and wider than its card (the real
 *     VisualBlock): a finger or a wheel scrolls it sideways while it stays
 *     held and is not drawn again, arrow keys scroll it and Tab reaches Play, a tap
 *     plays it, and the tap that pauses it running does not play it again
 *     (`heldWideDrawing` below). A phone shows its scrollbar only while a
 *     finger moves it, so a bar under the drawing says it scrolls: sized and
 *     placed by the stage's own scroll, mirrored right to left, and absent
 *     when the drawing fits or the browser shows its own bar.
 *
 * Without Edge or Chrome the browser half is SKIPPED locally and fails in CI.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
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
    const { plotZoomFilter, plotWheelDelta, PLOT_TOUCH_ACTION } = await import(pathToFileURL(outfile).href);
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
    const turned = (deltaY, deltaMode = 0) => 2 ** plotWheelDelta({ deltaY, deltaMode, ctrlKey: true });
    check(`one notch of a mouse wheel zooms by less than half, either way, in pixels or lines; a trackpad's small steps keep d3's pace (${[turned(-100), turned(100), turned(-3, 1), turned(-5)].map(v => v.toFixed(2))})`,
        [turned(-100), 1 / turned(100), turned(-3, 1)].every(v => v > 1.2 && v < 1.5) && Math.abs(turned(-5) - 2 ** 0.1) < 1e-9);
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
        // No stylesheet is bundled: the rules that let the pointer through the
        // marked points, the pins and the readouts' marks are read from the app's.
        const passThrough = (readFileSync(join(SRC, 'src/index.css'), 'utf8').match(/[^{}]*\.vb-(?:keypoints|keypoints-pinned|readouts)\b[^{}]*\{[^}]*pointer-events:\s*none[^}]*\}/g) ?? []).join('\n')
            // ...and the place of the way back after a zoom.
            + (readFileSync(join(SRC, 'src/index.css'), 'utf8').match(/\.vb-plot-reset\s*\{[^}]*\}/)?.[0] ?? '');
        writeFileSync(entry, `import r from ${JSON.stringify(join(SRC, 'src/components/visuals/renderPlot.ts').replace(/\\/g, '/'))};
import { cloneForFile, drawAxisNames } from ${JSON.stringify(join(SRC, 'src/utils/exportVisual.ts').replace(/\\/g, '/'))}; import { setNumberPreference } from ${JSON.stringify(join(SRC, 'src/utils/numberFormat.ts').replace(/\\/g, '/'))};
(window as any).__numbers = setNumberPreference; (window as any).__file = () => { const s = document.querySelector('#g svg') as SVGSVGElement, c = cloneForFile(s), r = s.getBoundingClientRect(); c.setAttribute('viewBox', '0 0 ' + r.width + ' ' + r.height); drawAxisNames(s, c); return { box: c.getAttribute('viewBox')!.split(' ').map(Number), h: r.height, said: [...c.querySelectorAll(':scope > text')].slice(-2).map(t => [t.textContent, Number(t.getAttribute('y'))]) }; };
const ctx = { isDark: false, width: 358, palette: { accent: '#2563eb', series: ['#2563eb', '#dc2626'] }, keep: new Map() };
// #spec draws another graph (the guides and readouts below); the gestures use this one.
const el = document.getElementById('g')!, spec = location.hash ? decodeURIComponent(location.hash.slice(1)) : ${JSON.stringify(spec)};
const done = (d) => { (window as any).__dispose = d; (window as any).__ready = true; };
r(el, spec, ctx as never).then(done, (e) => { (window as any).__ready = 'ERR ' + e.message; });
// A redraw as the block makes one on a resize or a theme change: the old
// drawing is disposed, the new one drawn off the page and swapped in, and the
// block's keep stays.
(window as any).__redraw = async () => { (window as any).__dispose(); const s = document.createElement('div'); done(await r(s, spec, ctx as never)); el.replaceChildren(...Array.from(s.childNodes)); };`);
        // Only the plot renderer: the registry's other renderers are dynamic imports never taken here.
        const onlyPlot = { name: 'only-plot', setup(b) { b.onResolve({ filter: /.*/ }, (a) => (a.kind === 'dynamic-import' && a.path !== 'function-plot' ? { path: a.path, external: true } : undefined)); } };
        // The graph's key under it is React with KaTeX; its stylesheet is not what is measured here.
        await esbuild.build({ entryPoints: [entry], bundle: true, format: 'iife', platform: 'browser', outfile: join(scratch, 'page.js'), nodePaths: [join(ROOT, 'node_modules')], plugins: [onlyPlot], jsx: 'automatic', loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent' });
        // A feed: text above and below the graph, taller than the window.
        // UTF-8 said outright: a file page is read as Latin-1, and the bundle's Greek letters break its regexes.
        writeFileSync(join(scratch, 'page.html'), '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">'
            + '<style>body{margin:0}body>p{margin:16px;height:300px;background:#eef}#g{margin:16px}#g p{margin:0}</style>'
            // The marks let the pointer through to the graph, as the app's own stylesheet says.
            + `<style>${passThrough}</style>`
            // What the panel hides, hidden as Tailwind's utilities hide it, and
            // the lines a row's name keeps, kept as they set them, so its words
            // take the room they take in the app.
            + '<style>.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border-width:0}.invisible{visibility:hidden}.block{display:block}.whitespace-nowrap{white-space:nowrap}</style>'
            // The graph's box is its block's stage, the keyboard's one tab stop, as VisualBlock makes it.
            + '<p></p><div id=g class=visual-block-stage tabindex=0></div><p></p><p></p><p></p><script src="page.js"></script>');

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

            // A tap names the point under the finger (the vertex of x² − 1) and
            // pins it: its label stays, as a pinned one, until it is tapped again.
            const vertex = `(() => { const c = [...document.querySelectorAll('.vb-keypoint-dot')].map(d => d.getBoundingClientRect()).sort((a, b) => b.top - a.top)[0]; return { x: Math.round(c.left + c.width / 2), y: Math.round(c.top + c.height / 2) }; })()`;
            const named = `(() => { const l = [...document.querySelectorAll('.vb-keypoint-label')].find(l => !l.hidden); return l ? l.textContent : null; })()`;
            const pins = `[...document.querySelectorAll('.vb-keypoint-label.is-pinned')].filter(l => !l.hidden).map(l => l.textContent)`;
            const tap = async (at) => { await fingers('touchStart', [[at.x, at.y]]); await sleep(40); await fingers('touchEnd', []); await sleep(200); };
            await open();
            let v = await page.evaluate(vertex);
            await tap(v);
            const tapped = await page.evaluate(named);
            check(`a tap on a point names it (${tapped})`, typeof tapped === 'string' && tapped.includes('(0, −1)'));
            let pinned = await page.evaluate(pins);
            check(`...and pins it (${JSON.stringify(pinned)})`, pinned.length === 1 && pinned[0].includes('(0, −1)'));
            await page.evaluate('window.__redraw()'); await sleep(300);
            pinned = await page.evaluate(pins);
            check(`...a redraw keeps the pin (${JSON.stringify(pinned)})`, pinned.length === 1 && pinned[0].includes('(0, −1)'));
            await tap(v);
            pinned = await page.evaluate(pins);
            check(`...and a second tap on it lets it go (${JSON.stringify(pinned)}; ${await page.evaluate(named)})`, pinned.length === 0 && await page.evaluate(named) === null);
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
                return { named: [...document.querySelectorAll('.vb-keypoint-label')].find(l => !l.hidden)?.textContent ?? null, g, xAxis: at('g.x.axis'), yAxis: at('g.y.axis') };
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

            // A click on a point pins it; a drag that starts on the pinned
            // point pans the graph and leaves the pin as it was, though the
            // button comes up over that point again; a second click lets it go.
            const mouse = async (from, to = from) => {
                await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
                await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
                for (let d = 1; to !== from && d <= 6; d++) { await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (to.x - from.x) * d / 6, y: from.y, button: 'left', buttons: 1 }); await sleep(20); }
                await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 });
                await sleep(300);
            };
            await open();
            await page.send('Emulation.setTouchEmulationEnabled', { enabled: false });
            v = await page.evaluate(vertex);
            await mouse(v);
            pinned = await page.evaluate(pins);
            check(`a click on a point pins it (${JSON.stringify(pinned)})`, pinned.length === 1 && pinned[0].includes('(0, −1)'));
            await mouse(v, { x: v.x + 60, y: v.y });
            const carried = await page.evaluate(vertex);
            pinned = await page.evaluate(pins);
            check(`...a drag from it pans the graph and leaves it pinned (moved ${carried.x - v.x}px; ${JSON.stringify(pinned)})`, carried.x - v.x >= 40 && pinned.length === 1);
            await mouse(carried);
            check('...and a second click lets it go', (await page.evaluate(pins)).length === 0);
            for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: carried.x, y: carried.y, button: 'right', buttons: type === 'mousePressed' ? 2 : 0, clickCount: 1 });
            await sleep(300);
            check('...and a right click, which opens a menu, pins nothing', (await page.evaluate(pins)).length === 0);

            // From the keyboard: Tab to the graph, an arrow to a point, Enter
            // pins it and says so; Enter again lets it go.
            await open();
            await page.send('Emulation.setTouchEmulationEnabled', { enabled: false });
            const key = async (k, vk) => {
                for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: vk, ...(k === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) });
                await sleep(150);
            };
            const said = `[...document.querySelectorAll('[aria-live]')].map(e => e.textContent).find(t => /^(Pinned|Unpinned): /.test(t)) ?? null`;
            await key('Tab', 9);
            const onGraph = await page.evaluate(`document.activeElement?.id`);
            const hint = await page.evaluate(`[...document.querySelectorAll('[aria-live]')].map(e => e.textContent).find(t => /^Arrow keys/.test(t)) ?? null`);
            await key('ArrowRight', 39);
            await key('Enter', 13);
            const pinSaid = await page.evaluate(said);
            pinned = await page.evaluate(pins);
            check(`the graph says on arrival that Enter pins, and Enter on a point reached by the arrows pins it and says so (${onGraph}; ${hint}; ${pinSaid}; ${JSON.stringify(pinned)})`,
                onGraph === 'g' && /Enter pins/.test(hint ?? '') && /^Pinned: /.test(pinSaid ?? '') && pinned.length === 1);
            await key('Enter', 13);
            const unpinSaid = await page.evaluate(said);
            check(`...and Enter again lets it go (${unpinSaid})`, /^Unpinned: /.test(unpinSaid ?? '') && (await page.evaluate(pins)).length === 0);
            // Enter held down repeats: one press pins once, never flickers
            // the pin on and off with each repeat.
            for (const autoRepeat of [false, true, true, true]) {
                await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', autoRepeat });
                await sleep(60);
            }
            await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await sleep(150);
            const held = await page.evaluate(pins);
            check(`...and Enter held down pins once, whatever its repeats (${JSON.stringify(held)})`, held.length === 1);
            // The two roots of x² − 0.0001 sit under a pixel apart, so only the
            // left one is drawn. The right one, pinned from the keyboard (End),
            // keeps its own dot; a click on that dot lets it go, and does not
            // pin the left one beside it.
            await open('#' + encodeURIComponent('{"data":[{"fn":"x^2 - 0.0001"}],"xAxis":{"domain":[-4,4]}}'));
            await page.send('Emulation.setTouchEmulationEnabled', { enabled: false });
            await key('Tab', 9); await key('End', 35); await key('Enter', 13); await key('Escape', 27);
            const crowded = await page.evaluate(pins);
            const drawn = await page.evaluate(`document.querySelectorAll('.vb-keypoint-dot:not(.vb-keypoints-pinned *)').length`);
            const dot = await page.evaluate(`(() => { const c = document.querySelector('.vb-keypoints-pinned circle')?.getBoundingClientRect(); return c ? { x: c.left + c.width / 2, y: c.top + c.height / 2 } : null; })()`);
            if (dot) await mouse(dot);
            pinned = await page.evaluate(pins);
            check(`a pinned point a crowd hides is still let go by a click on its dot (${JSON.stringify(crowded)}, ${drawn} other dot -> ${JSON.stringify(pinned)})`,
                crowded.length === 1 && crowded[0].includes('(0.01') && drawn === 1 && !!dot && pinned.length === 0);
            // Two minima two apart, a billion up: each axis is measured by its
            // own span, so pinning the second never lets go of the first.
            await open('#' + encodeURIComponent('{"data":[{"fn":"1000000000 + (x^2 - 1)^2"}],"xAxis":{"domain":[-1.6,1.6]},"yAxis":{"domain":[999999999,1000000003]}}'));
            await page.send('Emulation.setTouchEmulationEnabled', { enabled: false });
            await key('Tab', 9); await key('Home', 36); await key('Enter', 13); await key('End', 35); await key('Enter', 13); await key('Escape', 27);
            const high = await page.evaluate(pins);
            check(`two minima a billion up are two pins, not one let go by the other (${JSON.stringify(high)})`, high.length === 2);

            // ---- 3. the key and its values (PlotReadoutPanel), in the same phone-wide block ----
            section('the key under the graph and its values, at 358px');
            await open('#' + encodeURIComponent('{"data":[{"fn":"x^2 - 4"},{"fn":"2x + 1"}],"xAxis":{"domain":[-4,4]}}'));
            const q = (js) => page.evaluate(`(() => { const k = document.querySelector('.vb-plot-readouts'); ${js} })()`);
            // The field and the text go in as arguments, never spliced into code.
            const type = async (field, text) => {
                const { result: global } = await page.send('Runtime.evaluate', { expression: 'globalThis' });
                await page.send('Runtime.callFunctionOn', {
                    objectId: global.objectId, arguments: [{ value: field }, { value: text }],
                    functionDeclaration: `function (field, text) {
                        const e = [...document.querySelectorAll('.vb-plot-key input')].find(i => i.dataset.readout === field);
                        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, text);
                        e.dispatchEvent(new Event('input', { bubbles: true }));
                    }`,
                });
                await sleep(150);
            };
            const box = (field) => q(`return k.querySelector('input[data-readout="${field}"]')?.value ?? null;`);
            const number = async (field) => Number((await box(field)).replace('−', '-'));
            // One column's answers, curve by curve.
            const ask = (key) => q(`return [...k.querySelectorAll('td[data-ask="${key}"]')].map(c => c.textContent.trim().replace(/\\s+/g, ' ').replace(/([xy] )?[=≈] /g, '')).join(' | ');`);
            // The same with its sign: 'x ≈ 3.322'.
            const signed = (key) => q(`return [...k.querySelectorAll('td[data-ask="${key}"]')].map(c => c.textContent.trim().replace(/\\s+/g, ' ')).join(' | ');`);
            const tab = (n) => q(`k.querySelectorAll('[role="radio"]')[${n}].click();`).then(() => sleep(150));
            const marks = (what) => page.evaluate(`document.querySelectorAll('#g g.vb-readouts ${what}').length`);
            const knob = (field) => page.evaluate(`(() => { const b = document.querySelector('[data-grip="${field}"] .vb-readout-knob').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
            const named3 = `[...document.querySelectorAll('.vb-keypoint-label:not(.is-value)')].filter(l => !l.hidden).map(l => l.textContent)`;
            const tags = () => page.evaluate(`[...document.querySelectorAll('.vb-keypoint-label.is-value')].filter(l => !l.hidden).map(l => l.lastElementChild.textContent)`);

            const atRest = await q(`return { items: k.querySelectorAll('li').length, open: k.querySelector('[data-readout="values"]')?.getAttribute('aria-expanded'), fields: k.querySelectorAll('input').length };`);
            check(`at rest: the key names both curves and one closed Values button, no fields (${JSON.stringify(atRest)})`,
                atRest.items === 2 && atRest.open === 'false' && atRest.fields === 0);
            await q(`const v = k.querySelector('[data-readout="values"]'); v.focus(); v.click();`); await sleep(150);
            const opened = await q(`return { open: k.querySelector('[data-readout="values"]').getAttribute('aria-expanded'), focus: document.activeElement?.dataset?.readout, x: k.querySelector('input').value, fields: k.querySelectorAll('input').length, tabs: k.querySelectorAll('[role="radio"]').length };`);
            check(`Values opens on one question of four, its box already holding a value; focus stays on the button, so no phone keyboard comes up (${JSON.stringify(opened)})`,
                opened.open === 'true' && opened.focus === 'values' && opened.x === '1' && opened.fields === 1 && opened.tabs === 4);
            let got = await ask('y');
            check(`...and the answers are there before anything is typed: −3 and 3 at x = 1 (${got})`, got === '−3 | 3');
            check('...with a dot on each curve', await marks('circle') === 2);
            got = await tags();
            check(`...each dot wearing its coordinates on the graph (${got.join(' ')})`, [...got].sort().join() === ['(1, 3)', '(1, −3)'].sort().join());
            // x spans 8 (three decimals), y about 20 (two): both are read to
            // the finer, as a named point's label reads its pair.
            await type('x', '0.1234');
            got = await ask('y');
            check(`...both coordinates read to one precision, as a point's label: −3.985 and 1.247, not −3.98 and 1.25 (${got})`, got === '−3.985 | 1.247');
            await type('x', '1');
            // A dot is reached for as a key point is: the mouse near it names
            // it by its question, at the value asked, and a click pins it
            // until the value it answers changes.
            const upperDot = `(() => { const r = [...document.querySelectorAll('#g g.vb-readouts circle')].map(c => c.getBoundingClientRect()).sort((a, b) => a.top - b.top)[0]; return { x: Math.round(r.left + r.width / 2) + 3, y: Math.round(r.top + r.height / 2) - 2 }; })()`;
            const lineDot = await page.evaluate(upperDot);
            await page.send('Emulation.setTouchEmulationEnabled', { enabled: false });
            await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: lineDot.x, y: lineDot.y }); await sleep(100);
            const hovered = { named: await page.evaluate(named3), tags: await tags(), snapped: await page.evaluate(`!!document.querySelector('#g .vb-kp-snapped, #g.vb-kp-snapped')`) };
            check(`the mouse beside the dot on 2x + 1 names it: y at x = 1, (1, 3), said once, and the cursor's own readout steps aside (${JSON.stringify(hovered)})`,
                hovered.named.length === 1 && hovered.named[0] === 'y at x = 1(1, 3)' && !hovered.tags.includes('(1, 3)') && hovered.snapped);
            await mouse(lineDot);
            await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }); await sleep(100);
            const pinnedDot = await page.evaluate(pins);
            check(`...a click pins it, though the line to drag passes under it (${JSON.stringify(pinnedDot)})`, pinnedDot.length === 1 && pinnedDot[0] === 'y at x = 1(1, 3)');
            await type('x', '2');
            const movedOn = await page.evaluate(pins);
            check(`...and another x lets the pin go with the dot it named (${JSON.stringify(movedOn)})`, movedOn.length === 0);
            // A value's dot a few pixels off a key point is drawn while the
            // crowd thins the key points: the mouse on it names it, never the
            // y-intercept beside it.
            await type('x', '0.05');
            const nearIntercept = await page.evaluate(upperDot);
            await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: nearIntercept.x - 3, y: nearIntercept.y + 2 }); await sleep(100);
            const hoveredNear = await page.evaluate(named3);
            check(`the mouse on the dot at x = 0.05, beside the line's y-intercept, names the dot (${JSON.stringify(hoveredNear)})`,
                hoveredNear.length === 1 && hoveredNear[0].startsWith('y at x = 0.05'));
            await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }); await sleep(100);
            await type('x', '1');
            // The arrow keys reach them too, left to right with the key points,
            // one stop per spot: read off the live region a full round.
            await page.evaluate(`document.getElementById('g').focus()`);
            const heard = [];
            for (let i = 0; i < 24; i++) {
                await key('ArrowRight', 39);
                const spoken = await page.evaluate(`[...document.querySelectorAll('.sr-only[aria-live]')].map(l => l.textContent).find(t => /\\)$/.test(t)) ?? ''`);
                if (heard.length && spoken === heard[0]) break;
                heard.push(spoken);
            }
            const xsHeard = heard.map(s => Number(s.slice(s.lastIndexOf('(') + 1).split(',')[0].replace('−', '-')));
            const spots = heard.map(s => s.slice(s.lastIndexOf('(')));
            check(`...the arrow keys step to them, left to right, one stop per spot (${heard.join('; ')})`,
                heard.filter(s => s.startsWith('y at x = 1 ')).length === 2
                && xsHeard.every((v, i) => i === 0 || v >= xsHeard[i - 1]) && new Set(spots).size === spots.length);
            await page.evaluate(`document.activeElement.blur()`);

            // ---- moving a value: the ends of its box, the arrow keys, the line on the graph ----
            await q(`k.querySelector('[data-stepper] button:last-child').click();`); await sleep(100);
            got = await box('x');
            check(`+ takes x to the next round value of the axis (1 -> ${got})`, got === '1.5');
            await q(`k.querySelector('input[data-readout="x"]').focus();`);
            await key('ArrowUp', 38);
            got = await box('x');
            await page.send('Input.insertText', { text: '3' }); await sleep(100);
            check(`...so does ↑ in the box, and a digit typed next replaces the value, never joins it (${got} -> ${await box('x')})`, got === '2' && await box('x') === '3');
            await type('x', ''); await q(`k.querySelector('input[data-readout="x"]').blur();`); await sleep(100);
            got = `${await box('x')}: ${await ask('y')}`;
            check(`...and a box left empty asks its first value again, never nothing (${got})`, got === '1: −3 | 3');

            // Pixels per unit, read off the line itself.
            await type('x', '2'); const at2 = await knob('x');
            await type('x', '1'); const at1 = await knob('x');
            const ppu = at2.x - at1.x;
            const drag = async (from, dx, dy = 0) => {
                await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
                await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
                for (let i = 1; i <= 8; i++) { await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + dx * i / 8, y: from.y + dy * i / 8, button: 'left', buttons: 1 }); await sleep(20); }
                await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: from.x + dx, y: from.y + dy, button: 'left', buttons: 0, clickCount: 1 });
                await sleep(150);
            };
            const graph0 = await page.evaluate(state);
            await drag({ x: at1.x + 2, y: at1.y + 60 }, ppu * 1.5);
            let x = await number('x'), ys = await ask('y');
            const graph1 = await page.evaluate(state);
            const reads = (xv) => { const [a, b] = ys.split(' | ').map(s => Number(s.replace('−', '-'))); return Math.abs(a - (xv * xv - 4)) < 0.006 && Math.abs(b - (2 * xv + 1)) < 0.006; };
            check(`the mouse drags the line from anywhere along it: 1.5 to the right of 1 is ${x}, answered there (${ys})`, Math.abs(x - 2.5) < 0.1 && reads(x));
            check(`...the graph under it neither pans nor pins (${graph1.x - graph0.x}px, ${JSON.stringify(await page.evaluate(pins))})`, graph1.x === graph0.x && (await page.evaluate(pins)).length === 0);
            // The curves cross at 1 + √6 = 3.449: dropped 4px short of it, the line is caught by it.
            await type('x', '3'); const at3 = await knob('x');
            await drag({ x: at3.x, y: at3.y + 60 }, ppu * (1 + Math.sqrt(6) - 3) - 4);
            got = `${await box('x')}: ${await ask('y')}`;
            check(`...and a line let go 4px from where the curves cross takes the crossing's own x (${got})`, got === '3.449: 7.899 | 7.899');
            await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
            await page.evaluate(`document.getElementById('g').scrollIntoView({ block: 'center' })`); await sleep(150);
            await type('x', '1');
            let k1 = await knob('x'), before = await page.evaluate(state);
            await fingers('touchStart', [[k1.x + 6, k1.y + 6]]); await sleep(30);
            for (let i = 1; i <= 10; i++) { await fingers('touchMove', [[k1.x + 6 - ppu * 2.5 * i / 10, k1.y + 6 + i]]); await sleep(20); }
            await fingers('touchEnd', []); await sleep(200);
            x = await number('x'); ys = await ask('y');
            let after = await page.evaluate(state);
            check(`a finger drags it by its knob: 2.5 to the left of 1 is ${x} (${ys}), the page still (${after.scrollY - before.scrollY}px)`,
                Math.abs(x + 1.5) < 0.12 && reads(x) && after.scrollY === before.scrollY);
            // The line below the knob is the page's to scroll.
            k1 = await knob('x'); before = after; const was = await box('x');
            await fingers('touchStart', [[k1.x, k1.y + 120]]); await sleep(30);
            for (let i = 1; i <= 12; i++) { await fingers('touchMove', [[k1.x + i, k1.y + 120 - i * 10]]); await sleep(16); }
            await fingers('touchEnd', []); await sleep(300);
            after = await page.evaluate(state);
            check(`...and a swipe up along the line scrolls the page and leaves the value (${after.scrollY - before.scrollY}px, ${was} -> ${await box('x')})`,
                after.scrollY - before.scrollY >= 80 && await box('x') === was);
            await page.evaluate(`document.getElementById('g').scrollIntoView({ block: 'center' })`); await sleep(150);
            // A touch the system takes over (pointercancel) puts the value back.
            await type('x', '1');
            k1 = await knob('x');
            const point = (t, px) => page.evaluate(`document.querySelector('[data-grip="x"] circle').dispatchEvent(new PointerEvent('${t}', { pointerId: 77, isPrimary: true, pointerType: 'touch', button: 0, clientX: ${px}, clientY: ${k1.y}, bubbles: true, cancelable: true }))`).then(() => sleep(60));
            await page.evaluate(`Element.prototype.setPointerCapture = () => {}`);
            await point('pointerdown', k1.x); await point('pointermove', k1.x + ppu);
            const mid = await box('x');
            await point('pointercancel', k1.x + ppu);
            check(`...and a drag the system cancels goes back to where it began (${mid} -> ${await box('x')})`, mid === '2' && await box('x') === '1');
            await type('x', 'pi/2');
            k1 = await knob('x');
            await point('pointerdown', k1.x); await point('pointermove', k1.x + ppu); await point('pointercancel', k1.x + ppu);
            check(`...as it was typed (${await box('x')})`, await box('x') === 'pi/2');
            // Another question mid-drag takes the line away: the next drag still starts.
            await type('x', '1');
            k1 = await knob('x');
            await point('pointerdown', k1.x); await point('pointermove', k1.x + ppu / 2);
            await tab(1); await tab(0); await type('x', '1');
            k1 = await knob('x');
            await point('pointerdown', k1.x); await point('pointermove', k1.x + ppu); await point('pointerup', k1.x + ppu);
            check(`...a question changed mid-drag ends it, and the next drag works (${await box('x')})`, await box('x') === '2');
            // Past the window the knob waits at the edge and brings the value back.
            await type('x', '10');
            const edge = await knob('x');
            await point('pointerdown', edge.x); await point('pointermove', edge.x - ppu); await point('pointerup', edge.x - ppu);
            check(`a value past the window keeps its knob at the edge, and it drags back in (10 -> ${await box('x')})`, await box('x') === '3');

            // ---- the other three questions ----
            await tab(1);
            await type('y', '5');
            got = await ask('x');
            check(`Find x: y = 5 gives every x each curve reaches it: −3, 3 and 2 (${got})`, got === '−3, 3 | 2');
            const lineY = await knob('y');
            await page.send('Emulation.setTouchEmulationEnabled', { enabled: false });
            await drag({ x: lineY.x - 60, y: lineY.y }, 0, 40);
            const y = await number('y'), xs = await ask('x');
            check(`...its line drags up and down: ${y}, reached at ${xs}`, y < 5 && Math.abs(Number(xs.split(' | ')[1].replace('−', '-')) - (y - 1) / 2) < 0.006);
            await type('y', '-5');
            got = await ask('x');
            check(`a level a curve never reaches is said in words, with how far the curve goes, never as "no solution": the parabola at −5 (${got})`,
                got === 'not reached, the lowest y found is −4 | −3');
            // (−0.5, 0) once stood right above the parabola's own dot at (−2, 0).
            // The label's own look, which places it: this page has not the app's stylesheet.
            await page.evaluate(`document.head.insertAdjacentHTML('beforeend', '<style id="labels">#g .is-value{position:absolute;font:600 14px sans-serif;white-space:nowrap}#g .is-value .vb-keypoint-kind{display:none}</style>')`);
            await type('y', '0');
            const strays = await page.evaluate(`(() => {
                const c = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
                const dots = [...document.querySelectorAll('#g g.vb-readouts circle')].map(e => c(e.getBoundingClientRect())).sort((a, b) => a.x - b.x);
                const away = (r, p) => Math.hypot(Math.max(r.left - p.x, 0, p.x - r.right), Math.max(r.top - p.y, 0, p.y - r.bottom));
                return [...document.querySelectorAll('#g .is-value')].filter(l => !l.hidden).map(l => {
                    const own = [-2, -0.5, 2].indexOf(Number(l.textContent.split('(').pop().split(',')[0].replace('−', '-')));
                    const ds = dots.map(d => away(l.getBoundingClientRect(), d));
                    return { text: l.textContent, ok: ds.length === 3 && own >= 0 && ds.indexOf(Math.min(...ds)) === own };
                });
            })()`);
            check(`every answer's coordinates stand nearest their own dot (${JSON.stringify(strays)})`, strays.length === 3 && strays.every(s => s.ok));
            // Low on the graph, they never lie over the x axis's numbers.
            await tab(0); await type('x', '-1');
            const low = await page.evaluate(`(() => { const ticks = [...document.querySelectorAll('#g .x.axis .tick text')].map(t => t.getBoundingClientRect()), over = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
                return [...document.querySelectorAll('#g .is-value')].filter(l => !l.hidden && ticks.some(t => over(t, l.getBoundingClientRect()))).map(l => l.textContent); })()`);
            check(`...nor over the numbers of the x axis (${low.join()})`, low.length === 0);
            await page.evaluate(`document.getElementById('labels').remove()`);
            await tab(0); await type('x', '1');
            await tab(2);
            check('...the slope says in a line what its number means', /y would change by this much for each 1 that x grows/.test(await page.evaluate(`document.querySelector('.vb-plot-key table').nextElementSibling?.textContent ?? ''`)));
            got = `${await box('x')}: ${await ask('y')}; ${await ask('slope')}`;
            check(`Slope keeps the x asked under Find y, and gives y and the slope there (${got})`, got === '1: −3 | 3; 2 | 2');
            check(`...a tangent on the parabola, none over the line that is its own tangent (${await marks('line.vb-readout-tangent')})`,
                await marks('line.vb-readout-tangent') === 1);
            await tab(3);
            const span = [await box('from'), await box('to')];
            check(`Area opens on an interval of its own (${span.join(' to ')}), both columns answered (${await ask('integral')}; ${await ask('area')})`,
                span.join() === '−1,1' && await ask('integral') === '−7.333 | 2' && await ask('area') === '7.333 | 2.5');
            await type('from', '-2'); await type('to', '2');
            got = `${await ask('integral')}; ${await ask('area')}`;
            check(`from −2 to 2 the integral is −10.67 and the area 10.67 under the parabola, 4 and 8.5 under the line (${got})`, got === '−10.67 | 4; 10.67 | 8.5');
            const note = () => q(`return k.querySelector('table').nextElementSibling?.textContent ?? '';`);
            got = await note();
            check(`...and where the two part ways, one line says how each counts the parts below the axis (${got})`, got === 'Parts below the x-axis count as negative in the integral and as positive in the area.');
            check('...each area hatched in its own pattern between its two sides', await marks('path.vb-readout-area') === 2 && await marks('pattern') === 2 && await marks('line.vb-readout-edge') === 4);

            // ---- what is not a number ----
            await tab(0);
            const verdict = (field) => q(`const e = k.querySelector('input[data-readout="${field}"]'); const m = document.getElementById(e.getAttribute('aria-describedby') ?? ''); return { invalid: e.getAttribute('aria-invalid'), message: m?.textContent ?? null, alert: m?.getAttribute('role') ?? null };`);
            // The panel's wait for the typing to rest (REST_MS, 900 ms) is held
            // here, never left to the clock: a slow runner cannot let it run out
            // before a "not yet" check reads the box, and `rest()` is the instant
            // the typing has rested.
            await page.evaluate(`(() => { const set = window.setTimeout, clear = window.clearTimeout, held = new Map(); let n = 1e9;
                window.setTimeout = (fn, ms, ...a) => { if (ms !== 900) return set(fn, ms, ...a); held.set(++n, () => fn(...a)); return n; };
                window.clearTimeout = (id) => { held.delete(id); clear(id); };
                window.__rest = () => { const due = [...held.values()]; held.clear(); due.forEach(f => f()); };
                window.__clock = () => { window.setTimeout = set; window.clearTimeout = clear; }; })()`);
            const rest = async () => { await page.evaluate('window.__rest()'); await sleep(150); };
            await type('x', '−');
            const typing = await verdict('x');
            check(`a half-typed number is not marked wrong mid-word (${JSON.stringify(typing)})`, typing.invalid === null && typing.message === null);
            await type('x', 'abc');
            const unrested = await verdict('x');
            check(`...nor while it still might be one: "abc" unmarked until the typing rests (${JSON.stringify(unrested)})`, unrested.invalid === null);
            await rest();
            const wrong = await verdict('x');
            check(`...but once the typing rests, a box that holds no number is marked, and the alert quotes it (${JSON.stringify(wrong)})`,
                wrong.invalid === 'true' && wrong.alert === 'alert' && wrong.message?.startsWith('“abc”'));
            // A redraw mid-word (a new width, the theme) builds the panel anew:
            // the typing carries over, so the box is still not marked at once.
            // Some browsers (the CI runner's Chrome) blur a focused box as the
            // page takes it away; this page is made to, so the check holds
            // wherever it runs.
            await page.evaluate(`(() => { const replace = Element.prototype.replaceWith; window.__unblur = () => { Element.prototype.replaceWith = replace; };
                Element.prototype.replaceWith = function (...nodes) { const a = document.activeElement; if (a && this.contains(a)) { a.dispatchEvent(new FocusEvent('blur')); a.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); } return replace.apply(this, nodes); }; })()`);
            await q(`k.querySelector('input[data-readout="x"]').focus();`);
            await type('x', 'pi/');
            await page.evaluate('window.__redraw()'); await sleep(150);
            await page.evaluate('window.__unblur()');
            const midWord = { ...await verdict('x'), text: await box('x') };
            await rest();
            const restedAgain = await verdict('x');
            check(`...a redraw mid-word keeps it and marks nothing at once, even where the old box is blurred on its way out; only once the typing rests (${JSON.stringify(midWord)} -> ${restedAgain.invalid})`,
                midWord.text === 'pi/' && midWord.invalid === null && midWord.message === null && restedAgain.invalid === 'true');
            await type('x', '1');
            await tab(3); await type('to', 'q');
            await q(`k.querySelector('input[data-readout="to"]').dispatchEvent(new FocusEvent('focusout', { bubbles: true }));`); await sleep(150);
            const wrongTo = { ...await verdict('to'), from: (await verdict('from')).invalid, answers: `${await ask('integral')}${await ask('area')}` };
            check(`...leaving a bad area bound says so at once, the good one beside it unmarked, and no area is given (${JSON.stringify(wrongTo)})`,
                wrongTo.message?.startsWith('“q”') && wrongTo.from === null && !/\d/.test(wrongTo.answers));
            await page.evaluate('window.__clock()');

            // max(0, x) lies on 0 from the window's left edge to 0: a dot where
            // it leaves the level, none where the window only cuts it.
            await open('#' + encodeURIComponent('{"data":[{"fn":"max(0,x)"}],"xAxis":{"domain":[-4,4]}}'));
            await q(`k.querySelector('[data-readout="values"]').click();`); await sleep(150);
            check('another graph opens on the question last chosen', await box('from') !== null);
            await tab(1); await type('y', '0');
            const stretchDots = await page.evaluate(`[...document.querySelectorAll('#g g.vb-readouts circle')].map(c => Number(c.getAttribute('cx')).toFixed(0))`);
            check(`a stretch the window cuts is marked only where the curve leaves the level (dots at ${stretchDots.join(', ')})`, stretchDots.length === 1);
            // ...and that one dot stands at x = 0, over the axis's own 0.
            const dotAt = await page.evaluate(`(() => {
                const c = document.querySelector('#g g.vb-readouts circle')?.getBoundingClientRect();
                const z = [...document.querySelectorAll('#g .x.axis .tick')].find(t => t.textContent.trim() === '0')?.querySelector('text')?.getBoundingClientRect();
                return c && z ? { dot: Math.round(c.left + c.width / 2), zero: Math.round(z.left + z.width / 2) } : null;
            })()`);
            check(`...at x = 0, where max(0, x) leaves 0 (${JSON.stringify(dotAt)})`, !!dotAt && Math.abs(dotAt.dot - dotAt.zero) <= 1);
            // Bounds typed right to left flip the integral's sign; with no part
            // below the axis, no line about how the two count such parts.
            await tab(3); await type('from', '3'); await type('to', '1');
            const reversed = { integral: await ask('integral'), area: await ask('area'), note: await note() };
            check(`max(0, x) from 3 to 1: integral −4, area 4, and no line about parts below the axis, as there are none (${JSON.stringify(reversed)})`,
                reversed.integral === '−4' && reversed.area === '4' && !/below the x-axis/.test(reversed.note) && /turns the sign/.test(reversed.note));
            // No answer always says why, under the rows.
            await open('#' + encodeURIComponent('{"data":[{"fn":"1/x"}],"xAxis":{"domain":[-1,5]}}'));
            await q(`k.querySelector('[data-readout="values"]').click();`); await tab(3); await type('from', '0'); await type('to', '2');
            const why = [`${await ask('area')}: ${await note()}`];
            await tab(0); await type('x', '0'); why.push(`${await ask('y')}: ${await note()}`);
            await tab(1); await type('y', '0'); why.push(await ask('x'));
            check(`1/x says why it has no area from 0, no y at 0 (${JSON.stringify(why)})`,
                /^no value: No value: .*gap or runs off/.test(why[0]) && !/negative/.test(why[0]) && /^no value: No value: the curve has no point/.test(why[1]) && why[2].startsWith('none found'));
            await open('#' + encodeURIComponent('{"data":[{"fn":"x"}],"xAxis":{"domain":[-4,4]}}'));
            await q(`k.querySelector('[data-readout="values"]').click();`); await tab(1); await type('y', '2.0000005');
            got = await signed('x');
            check(`an x that had to be rounded says so: y = x at 2.0000005 (${got})`, got === 'x ≈ 2');
            await open('#' + encodeURIComponent('{"data":[{"points":[[1,1]],"fnType":"points","graphType":"scatter","name":"p","color":"url(https://a.example/x.png)"}],"xAxis":{"label":"Time (s)"},"yAxis":{"label":"Distance (m)"}}')); const file = await page.evaluate('window.__file()'), lit = await page.evaluate(`document.getElementById('g').innerHTML.includes('a.example')`);
            check(`a saved picture has the axes' names, above and under the graph (${JSON.stringify(file)}), and a point's colour loads no address`, !lit && file.said.map(s => s[0]).join() === 'Distance (m),Time (s)' && file.box[1] < file.said[0][1] && file.said[1][1] < file.box[1] + file.box[3] && file.box[3] > file.h);
            // A log axis has nine ticks to every power of ten: the powers are the ones that keep their numbers.
            await open('#' + encodeURIComponent('{"data":[{"fn":"x"}],"xAxis":{"type":"log","domain":[1,1000]},"yAxis":{"domain":[0,1000]}}'));
            const onLog = await page.evaluate(`[...document.querySelectorAll('#g .x.axis .tick text')].filter(t => t.getBoundingClientRect().width > 0).map(t => t.textContent)`);
            check(`a log axis writes its powers of ten: 1, 10, 100 and 1000 (${JSON.stringify(onLog)})`, ['1', '10', '100', '1000'].every(v => onLog.includes(v)), JSON.stringify(onLog));
            await open('#' + encodeURIComponent('{"data":[{"fn":"x^2-4"}],"xAxis":{"domain":[-4,4]}}'));
            await q(`k.querySelector('[data-readout="values"]').click();`); await tab(1); await type('y', '-5');
            got = await ask('x');
            check(`x² − 4 asked for −5 says how low it goes (${got})`, got === 'not reached, the lowest y found is −4');
            // Touched at one point, where x is known to half its digits: still a whole 0.
            await type('y', '-4');
            got = await signed('x');
            check(`...and for −4, which it touches at 0, says x = 0 (${got})`, got === 'x = 0');
            // The question open on this graph is the one it opens on again.
            await tab(2); await q(`k.querySelector('[data-readout="values"]').click();`); await sleep(100);
            await page.evaluate(`localStorage.setItem('graph.question', 'y')`);
            await q(`k.querySelector('[data-readout="values"]').click();`); await sleep(100);
            check('closed and opened again, the panel is on the question it was closed on', await q(`return k.querySelector('table').dataset.question;`) === 'slope');
            // ...chosen there or not: another graph's choice since then is not this one's.
            await open('#' + encodeURIComponent('{"data":[{"fn":"x^2-4"}],"xAxis":{"domain":[-4,4]}}'));
            await q(`k.querySelector('[data-readout="values"]').click();`); await sleep(100);
            const openedOn = await q(`return k.querySelector('table').dataset.question;`);
            await q(`k.querySelector('[data-readout="values"]').click();`); await sleep(100);
            await page.evaluate(`localStorage.setItem('graph.question', 'area')`);
            await q(`k.querySelector('[data-readout="values"]').click();`); await sleep(100);
            got = await q(`return k.querySelector('table').dataset.question;`);
            check(`...even with no question chosen on it (${openedOn} -> ${got})`, openedOn === 'y' && got === 'y');

            // Zoomed or panned, the graph has a way back; as drawn, none is shown.
            section('the way back after a zoom or a pan');
            const ticks = () => page.evaluate(`[...document.querySelectorAll('#g .x.axis .tick text')].map(t => t.textContent).join(' ')`);
            const wayBack = () => page.evaluate(`document.querySelectorAll('#g .vb-plot-reset button').length`);
            const asDrawn = { ticks: await ticks(), back: await wayBack() };
            const errors = await page.evaluate(`(() => { window.__errors = []; window.addEventListener('error', e => window.__errors.push(e.message)); return 0; })()`);
            const centre = await page.evaluate(`(() => { const r = document.querySelector('#g rect.zoom-and-drag').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
            await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
            await fingers('touchStart', [[centre.x - 20, centre.y], [centre.x + 20, centre.y]]);
            for (let d = 40; d <= 90; d += 10) { await fingers('touchMove', [[centre.x - d, centre.y], [centre.x + d, centre.y]]); await sleep(20); }
            await fingers('touchEnd', []); await sleep(300);
            const spread = { ticks: await ticks(), back: await wayBack(), errors: await page.evaluate('window.__errors') };
            check(`a pinch zooms the graph without an error and shows Reset view (${JSON.stringify(spread)})`,
                asDrawn.back === 0 && errors === 0 && spread.back === 1 && spread.ticks !== asDrawn.ticks && spread.errors.length === 0);
            // The labels a zoom brings are thinned like the first ones: none runs into the next.
            const scaleRoom = () => page.evaluate(`['x', 'y'].map(a => { const r = [...document.querySelectorAll('#g .' + a + '.axis .tick text')].map(t => t.getBoundingClientRect()).filter(b => b.width > 0).map(b => a === 'x' ? [b.left, b.right] : [b.top, b.bottom]).sort((p, q) => p[0] - q[0]); return { shown: r.length, over: r.filter((b, i) => i && b[0] < r[i - 1][1]).length }; })`);
            const zoomArea = `document.querySelector('#g rect.zoom-and-drag')`, crowds = [];
            for (let k = 0; k < 8; k++) {
                await page.evaluate(`${zoomArea}.dispatchEvent(new WheelEvent('wheel', { deltaY: -17, ctrlKey: true, clientX: ${centre.x}, clientY: ${centre.y}, bubbles: true, cancelable: true }))`); await sleep(40);
                crowds.push(...await scaleRoom());
            }
            check(`...with its scale still readable at every step of a zoom (${JSON.stringify(crowds.slice(-2))})`, crowds.every(c => c.over === 0 && c.shown >= 2), JSON.stringify(crowds));
            await page.evaluate(`document.querySelector('#g .vb-plot-reset button').click()`); await sleep(300);
            const again = { ticks: await ticks(), back: await wayBack(), errors: await page.evaluate('window.__errors') };
            check(`...which puts it back as it was drawn, and goes (${JSON.stringify(again)})`, again.ticks === asDrawn.ticks && again.back === 0 && again.errors.length === 0);
            // In the corner no handle passes: they run along the top and the right.
            await fingers('touchStart', [[centre.x - 20, centre.y], [centre.x + 20, centre.y]]);
            for (let d = 40; d <= 90; d += 10) { await fingers('touchMove', [[centre.x - d, centre.y], [centre.x + d, centre.y]]); await sleep(20); }
            await fingers('touchEnd', []); await sleep(300);
            const placed = await page.evaluate(`(() => { const b = document.querySelector('#g .vb-plot-reset button').getBoundingClientRect(), a = document.querySelector('#g rect.zoom-and-drag').getBoundingClientRect(); return { left: Math.round(b.left - a.left), below: Math.round(a.bottom - b.bottom), free: Math.round(a.right - b.right) }; })()`);
            check(`...from the graph's lower left corner, clear of both scales and handles (${JSON.stringify(placed)})`, placed.left >= 0 && placed.left <= 8 && placed.below >= -2 && placed.below <= 8 && placed.free > 60);
            // Points pinned before a question is asked would lie over its answer.
            await open('#' + encodeURIComponent('{"data":[{"fn":"(x-1)^2 - 1"}],"xAxis":{"domain":[-3,3]},"yAxis":{"domain":[-3,4]}}'));
            const pinTap = async () => { const at = await page.evaluate(vertex); await fingers('touchStart', [[at.x, at.y]]); await sleep(40); await fingers('touchEnd', []); await sleep(200); return (await page.evaluate(pins)).length; };
            const kept = [await pinTap()];
            const blankAt = await page.evaluate(`(() => { const r = document.querySelector('#g rect.zoom-and-drag').getBoundingClientRect(); return { x: r.left + r.width * 0.45, y: r.bottom - 12 }; })()`);
            await fingers('touchStart', [[blankAt.x, blankAt.y]]); await sleep(40); await fingers('touchEnd', []); await sleep(200);
            kept.push((await page.evaluate(pins)).length, await pinTap());
            await q(`k.querySelector('[data-readout="values"]').click();`); await sleep(200);
            kept.push((await page.evaluate(pins)).length);
            check(`a tap on the empty graph lets a pinned point go, and so does asking a question (${kept})`, kept.join() === '1,0,1,0');
            // A tap on a value's handle is no tap on the empty graph; another question is one more start.
            // (Pinned by a mouse: while a value is asked about, a finger's tap on a point is the line's.)
            const vertexAt = await page.evaluate(vertex), pinClick = async () => {
                for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: vertexAt.x, y: vertexAt.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 });
                await sleep(200); return (await page.evaluate(pins)).length;
            };
            await tab(0); await type('x', '-1');
            const onPoint = [await pinTap(), await box('x')];
            await type('x', '-1');
            await fingers('touchStart', [[vertexAt.x + 12, vertexAt.y + 6]]); await sleep(40); await fingers('touchEnd', []); await sleep(200);
            onPoint.push(await box('x'));
            // A short pull of the mouse pans the graph and leaves the value.
            await type('x', '-1');
            for (const [type, dx] of [['mousePressed', 0], ['mouseMoved', 5], ['mouseReleased', 5]]) await page.send('Input.dispatchMouseEvent', { type, x: vertexAt.x - 30 + dx, y: vertexAt.y - 90, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
            await sleep(200); onPoint.push(await box('x'));
            await page.evaluate(`document.querySelector('#g .vb-plot-reset button')?.click()`); await sleep(300);
            check(`with a question open a finger's tap on a named point or just beside it brings the line there and opens no name over it, and a short pull moves no value (${onPoint})`, onPoint.join() === '0,1,1,-1' || onPoint.join() === '0,1,1,−1');
            await type('x', '-1');
            const heldPins = [await pinClick()];
            const knobAt = await page.evaluate(`(() => { const r = document.querySelector('#g .vb-readout-grips .vb-readout-knob').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
            await fingers('touchStart', [[knobAt.x, knobAt.y]]); await sleep(40); await fingers('touchEnd', []); await sleep(200);
            heldPins.push((await page.evaluate(pins)).length);
            await tab(await q(`return k.querySelectorAll('[role="radio"]')[0].getAttribute('aria-checked');`) === 'true' ? 1 : 0);
            heldPins.push((await page.evaluate(pins)).length);
            check(`...a tap on the handle keeps it, and choosing another question lets it go (${heldPins})`, heldPins.join() === '1,1,0');
            // A finger takes the line by its knob alone: a tap brings the line to it.
            await open('#' + encodeURIComponent('{"data":[{"fn":"2^x"}],"xAxis":{"domain":[-1,5]}}'));
            await q(`k.querySelector('[data-readout="values"]').click();`); await sleep(150);
            const tapAt = async (fx, fy) => { const at = await page.evaluate(`(() => { const r = document.querySelector('#g rect.zoom-and-drag').getBoundingClientRect(); return { x: r.left + r.width * ${fx}, y: r.top + r.height * ${fy} }; })()`); await fingers('touchStart', [[at.x, at.y]]); await sleep(40); await fingers('touchEnd', []); await sleep(200); };
            const moves = [];
            await tab(0); await type('x', '1'); await tapAt(0.84, 0.95); moves.push(await box('x'));
            await tapAt(0.5, 1.08); moves.push(await box('x'));
            await type('x', '4'); await tapAt(0.77, 0.5); moves.push(await box('x'));
            await tab(1); await tapAt(0.2, 0.3); moves.push(await box('y'));
            await tab(3); await type('from', '0'); await type('to', '3');
            await tapAt(0.34, 0.3); moves.push(await box('from'), await box('to'));
            await tapAt(0.83, 0.95); moves.push(await box('from'), await box('to'));
            check(`a tap on the graph brings the line there, the nearer of an area's two, and a tap on the scale moves nothing (${moves})`, moves[0] === '4' && moves[1] === '4' && Number(moves[2]) > 3.5 && Number(moves[2]) < 3.75 && Number(moves[3]) > 15 && Number(moves[3]) < 30 && moves.slice(4).join() === '1,3,1,4', JSON.stringify(moves));
            // Two taps in a row are two answers, not a zoom; a mouse's click does the same as a tap.
            const quick = async (fx, fy, touch) => {
                const at = await page.evaluate(`(() => { const r = document.querySelector('#g rect.zoom-and-drag').getBoundingClientRect(); return { x: r.left + r.width * ${fx}, y: r.top + r.height * ${fy} }; })()`);
                for (const n of [1, 2]) {
                    if (touch) { await fingers('touchStart', [[at.x, at.y]]); await sleep(30); await fingers('touchEnd', []); await sleep(60); }
                    else for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: n });
                }
                await sleep(500);
                return `${await box('x')} ${await wayBack()}`;
            };
            await tab(0); await type('x', '1');
            // A mouse left standing on the graph would bring the points up by itself.
            await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }); await sleep(100);
            // The app's stylesheet, which this page does not load, lets a finger through the line.
            const through = (on) => page.evaluate(`document.querySelectorAll('#g .vb-readout-line').forEach(l => { l.style.pointerEvents = '${on ? 'none' : ''}'; })`);
            await through(true);
            const twice = [await quick(0.84, 0.95, true)];
            twice.push(await page.evaluate(`document.querySelectorAll('#g .vb-keypoints.is-visible').length`));
            await through(false);
            twice.push(await quick(0.5, 0.9, false));
            check(`two quick taps or clicks move the line and leave the zoom alone, with no other points brought up (${twice})`, twice.join() === '4 0,0,2 0', JSON.stringify(twice));
            await q(`k.querySelector('[data-readout="values"]').click();`); await sleep(100);
            const closedZoom = await quick(0.5, 0.9, false);
            check(`...while with the panel closed a double click still zooms (${closedZoom})`, closedZoom.endsWith(' 1'), closedZoom);
            await open('#' + encodeURIComponent('{"data":[{"fn":"2^x"},{"fn":"10"}],"xAxis":{"domain":[-1,5]}}'));
            await q(`k.querySelector('[data-readout="values"]').click();`); await sleep(150);
            const faint = () => page.evaluate(`document.querySelectorAll('#g .vb-readout-guide.is-on-curve').length`);
            await tab(1); await type('y', '10'); const onCurve = [await faint()]; await type('y', '12'); onCurve.push(await faint());
            await open('#' + encodeURIComponent('{"data":[{"fn":"sin(3.141592653589793*x)"}],"xAxis":{"domain":[-4,4]}}'));
            await q(`k.querySelector('[data-readout="values"]').click();`); await tab(1); await type('y', '0'); onCurve.push(await faint());
            check(`a level that is itself a curve lets the curve show (${onCurve})`, onCurve.join() === '1,0,0');
            await open('#' + encodeURIComponent('{"data":[{"fn":"(x-1)^2 - 1"}],"xAxis":{"domain":[-3,3]},"yAxis":{"domain":[-3,4]}}'));
            await q(`k.querySelector('[data-readout="values"]').click();`); await sleep(150);
            // A finger on the box it has just typed in: the next number replaces the last.
            await tab(1);
            const boxTap = async () => {
                // Slower than a double tap, which chooses a word; found again each time, as an answer may move it.
                await sleep(700);
                const boxAt = await q(`const r = k.querySelector('input[data-readout="y"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };`);
                await fingers('touchStart', [[boxAt.x, boxAt.y]]); await sleep(40); await fingers('touchEnd', []); await sleep(250); return q(`const f = k.querySelector('input[data-readout="y"]'); return document.activeElement === f ? f.value.slice(f.selectionStart, f.selectionEnd) : 'no focus';`);
            };
            const chosen = [await boxTap()];
            await page.send('Input.insertText', { text: '-4' }); await sleep(100);
            chosen.push(await boxTap());
            // The browser may keep a selection through the first tap on it.
            chosen.push(await boxTap() && await boxTap(), await boxTap());
            check(`a tap in the box just typed in chooses its number, tapping on places the caret (${JSON.stringify(chosen)})`, chosen[0].length > 0 && chosen[1] === '-4' && chosen[2] === '' && chosen[3] === '', JSON.stringify(chosen));
            // Far out on a log axis a tick is a power of ten, whole and on the picture.
            await open('#' + encodeURIComponent('{"data":[{"fn":"log(x)"}],"xAxis":{"type":"log","domain":[1e-25,1e35]}}'));
            const farOut = await page.evaluate(`(() => { const s = document.querySelector('#g svg.function-plot').getBoundingClientRect(); return [...document.querySelectorAll('#g .x.axis .tick text')].map(t => ({ r: t.getBoundingClientRect(), t: t.textContent })).filter(o => o.r.width > 0).map(o => ({ t: o.t, cut: o.r.right > s.right + 1 })); })()`);
            check(`a log axis over sixty powers of ten names them as powers (${farOut.map(o => o.t).join(' ')})`, farOut.length >= 3 && farOut.every(o => !o.cut && (/^10[⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+$/.test(o.t) || o.t.length <= 6)), JSON.stringify(farOut));
            await open('#' + encodeURIComponent('{"data":[{"fn":"2^x"},{"fn":"10"}],"xAxis":{"domain":[-1,5]}}'));
            // A long label keeps its minus sign inside the picture.
            const sidesOut = [];
            for (const top of ['0.000015', '3000000000']) {
                await open('#' + encodeURIComponent(`{"data":[{"fn":"${top}*x"}],"xAxis":{"domain":[-1,1]},"yAxis":{"domain":[-${top},${top}]}}`));
                sidesOut.push(...await page.evaluate(`(() => { const s = document.querySelector('#g svg.function-plot').getBoundingClientRect(); return [...document.querySelectorAll('#g .y.axis .tick text')].map(t => ({ t: t.textContent, w: t.getBoundingClientRect().width, left: Math.round(t.getBoundingClientRect().left - s.left) })).filter(o => o.w > 0); })()`));
            }
            check(`the numbers beside the y axis are whole, minus sign and all (${sidesOut.filter(o => o.t.length > 6).map(o => `${o.t} ${o.left}`).join(', ')})`, sidesOut.some(o => /^−1\.2×/.test(o.t)) && sidesOut.every(o => o.left >= 0), JSON.stringify(sidesOut));
            await open('#' + encodeURIComponent('{"data":[{"fn":"2^x"},{"fn":"10"}],"xAxis":{"domain":[-1,5]}}'));
            // The cursor's coordinates near the right edge stay whole.
            const plot = await page.evaluate(`(() => { const r = document.querySelector('#g rect.zoom-and-drag').getBoundingClientRect(); return { left: r.left, right: r.right, y: r.top + r.height / 2 }; })()`);
            await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: plot.right - 12, y: plot.y }); await sleep(100);
            const cut = await page.evaluate(`(() => { const t = document.querySelector('#g g.tip text'), r = t.getBoundingClientRect(); return { text: t.textContent, left: r.left, right: r.right }; })()`);
            check(`the cursor's coordinates beside the right edge are not cut off (${cut.text}, ${Math.round(plot.right - cut.right)}px inside)`, cut.text.endsWith(')') && cut.right <= plot.right && cut.left >= plot.left);
            await q(`k.querySelector('[data-readout="values"]').click();`); await sleep(150);
            got = `${await box('y')}: ${await ask('x')}`;
            check(`2^x beside y = 10 opens on what it was drawn to ask, where the curve reaches 10 (${got})`, got.startsWith('10: 3.322'));
            got = await signed('x');
            check(`...said with its name, and ≈ as it is rounded (${got})`, got === 'x ≈ 3.322 | every x');
            await tab(0); await type('x', '3');
            got = await signed('y');
            check(`...and = where it is exact (${got})`, got === 'y = 8 | y = 10');
            await type('x', '-1'); await tab(2);
            got = await signed('slope');
            check(`...a slope is rounded or whole by itself (${got})`, got === '≈ 0.3466 | 0');
            await tab(0); await type('x', '20');
            got = await signed('y');
            const past = () => q(`return [...k.querySelectorAll('thead td')].map(d => d.textContent).filter(s => s.endsWith('outside the view')).length + ' at the box, ' + [...k.querySelectorAll('tbody td')].filter(d => d.textContent.includes('outside the view')).length + ' in the rows';`);
            check(`an x past the graph's edge is said once, at its box, not beside the line y = 10 that is there to see (${got}; ${await past()})`, got === 'y = 1,048,576 | y = 10' && await past() === '1 at the box, 0 in the rows');
            await tab(2);
            check(`...in Slope too (${await past()})`, await past() === '1 at the box, 0 in the rows');
            await tab(0); await type('x', '4.99');
            check(`...and an x on the graph says nothing at its box (${await past()})`, (await past()).startsWith('0 at the box'));
            await open('#' + encodeURIComponent('{"data":[{"fn":"x^2-4"},{"fn":"2x+1"}],"xAxis":{"domain":[-4,4]}}'));
            await q(`k.querySelector('[data-readout="values"]').click();`); await tab(0); await type('x', '1');
            got = await signed('y'); await tab(1); await type('y', '5'); got += '; ' + await signed('x');
            check(`a whole answer below zero is said with = as any other (${got})`, got === 'y = −3 | y = 3; x = −3, 3 | x = 2');
            await tab(3); await q(`k.querySelectorAll('[data-stepper] button:last-child')[1].click();`); await sleep(150);
            got = await q(`return k.querySelector('[role="status"]')?.textContent ?? '';`);
            check(`+ on the second end of an area names that end and each curve (${got})`, /^Area to x = \S+: y = x\^2-4, Integral ≈.+, Area ≈.+; y = 2x\+1, Integral \d.+, Area \d/.test(got));
            // A value the panel writes is one the box reads back: no thousands mark to pass for a decimal one.
            await open('#' + encodeURIComponent('{"data":[{"fn":"x^2"}],"xAxis":{"domain":[-100,100]}}'));
            await q(`k.querySelector('[data-readout="values"]').click();`); await tab(1);
            const wrote = await box('y');
            await type('y', wrote.replace(/0(?=\\D*$)/, '5'));
            check(`a level of thousands is written without marks, so editing it keeps its size (${wrote} -> ${await box('y')}: ${await ask('x')})`,
                /^\d{4}$/.test(wrote) && Math.abs(Number((await ask('x')).split(', ')[1]) - Math.sqrt(Number(await box('y')))) < 0.01);
            await q(`k.querySelector('[data-stepper] button:last-child').click();`); await sleep(150);
            got = await q(`return k.querySelector('[role="status"]')?.textContent ?? '';`);
            check(`+ is heard with the value and its answers (${got})`, /^y = \d+: .*x [=≈]\s/.test(got));
            // Large text or a small phone: rows too wide for the panel are stacked, never cut off at its edge.
            await open('#' + encodeURIComponent('{"data":[{"fn":"1000*(1+0.05)^x"},{"fn":"1000+50x"}],"xAxis":{"domain":[0,30]}}'));
            await page.evaluate(`document.head.insertAdjacentHTML('beforeend', '<style>.vb-plot-key table{width:100%;font-size:18px}.vb-plot-key :is(td,th,label){white-space:nowrap}.vb-plot-key .katex-html{display:none}</style>')`);
            await q(`k.querySelector('[data-readout="values"]').click();`); await tab(2);
            const rows = () => q(`return { over: k.querySelector('table').offsetWidth - k.clientWidth, beside: k.querySelectorAll('th[scope="row"]').length, above: k.querySelectorAll('th[scope="rowgroup"]').length, answers: k.querySelectorAll('td[data-ask="slope"]').length };`);
            const room = async (px) => { await page.evaluate(`document.getElementById('g').style.width = '${px}px'`); await sleep(300); return rows(); };
            const roomy = await room(700), narrow = await room(260), back = await room(700);
            check(`with room each formula stands beside its answers (${JSON.stringify(roomy)})`, roomy.over <= 0 && roomy.beside === 2 && roomy.above === 0);
            check(`...too narrow for that, it stands above them and nothing passes the edge (${JSON.stringify(narrow)})`, narrow.over <= 0 && narrow.above === 2 && narrow.beside === 0 && narrow.answers === 2);
            check(`...and beside them again once there is room (${JSON.stringify(back)})`, back.beside === 2 && back.above === 0);
            // The letter that makes an answer too wide moves the boxes to a line of their own, not out from under the typing.
            await open('#' + encodeURIComponent('{"data":[{"fn":"2^x"}],"xAxis":{"domain":[-1,5]}}'));
            await page.evaluate(`document.head.insertAdjacentHTML('beforeend', '<style>.vb-plot-key table{width:100%}.vb-plot-key :is(td,th,label){white-space:nowrap}.vb-plot-key .katex-html{display:none}</style>')`);
            await q(`k.querySelector('[data-readout="values"]').click();`); await tab(0); await type('x', '1');
            const least = await q(`const t = k.querySelector('table'); t.style.width = '1px'; const w = t.offsetWidth; t.style.width = ''; return w;`);
            await page.evaluate(`document.getElementById('g').style.width = '${least + 12}px'`); await sleep(300);
            const boxLine = () => q(`const i = k.querySelector('input[data-readout="x"]'); return { alone: i.closest('td').colSpan > 1, focused: document.activeElement === i, value: i.value };`);
            await q(`k.querySelector('input[data-readout="x"]').focus();`);
            const before2 = await boxLine(); await type('x', '39'); const after2 = await boxLine();
            check(`an answer grown too wide while typing gives the boxes their own line and leaves the typing where it was (${JSON.stringify([before2, after2])})`,
                !before2.alone && before2.focused && after2.alone && after2.focused && after2.value === '39');
            // An area's two handles are told apart by the words beside their boxes.
            await open('#' + encodeURIComponent('{"data":[{"fn":"x^2-4"}],"xAxis":{"domain":[-4,4]}}'));
            await q(`k.querySelector('[data-readout="values"]').click();`); await tab(3); await type('from', '-1'); await type('to', '2');
            const words = () => page.evaluate(`(() => { const p = document.querySelector('#g rect.zoom-and-drag').getBoundingClientRect(), r = Object.fromEntries([...document.querySelectorAll('#g [data-grip]')].map(g => { const w = g.querySelector('.vb-readout-word'), b = w.getBoundingClientRect(), l = g.querySelector('.vb-readout-line').getBoundingClientRect(), at = (l.left + l.right) / 2;
                return [g.dataset.grip, { says: w.textContent, side: b.width === 0 ? 'none' : b.right <= at ? 'left' : b.left >= at ? 'right' : 'on', inside: b.left >= p.left - 1 && b.right <= p.right + 1, box: [b.left, b.top, b.right, b.bottom] }]; }));
                const [a, b] = [r.from?.box, r.to?.box]; return { from: r.from && [r.from.says, r.from.side, r.from.inside].join(' '), to: r.to && [r.to.says, r.to.side, r.to.inside].join(' '), clash: !!a && !!b && a[0] < b[2] && b[0] < a[2] && a[1] < b[3] - 2 && b[1] < a[3] - 2, any: [...document.querySelectorAll('#g .vb-readout-word')].map(w => w.textContent).join('') }; })()`);
            let worded = await words();
            check(`each handle of an area carries its box's word, on the outside of the area (${JSON.stringify(worded)})`, worded.from === 'from left true' && worded.to === 'to right true');
            await type('from', '3');
            worded = await words();
            check(`...typed right to left, each word stays with its own handle (${JSON.stringify(worded)})`, worded.from === 'from right true' && worded.to === 'to left true');
            await type('from', '-4'); await type('to', '-3.6');
            const atLeft = await words(); await type('from', '3.7'); await type('to', '4');
            worded = await words();
            check(`...and at the graph's edge it turns inward, whole and clear of the other (${JSON.stringify([atLeft, worded])})`,
                atLeft.from === 'from right true' && atLeft.to === 'to right true' && !atLeft.clash && worded.from === 'from left true' && worded.to === 'to left true' && !worded.clash);
            await type('from', '-3.7'); await type('to', '3.7');
            const drawnAt = await words(); await page.evaluate('window.__redraw()'); await sleep(300); worded = await words();
            check(`...a word near the edge is whole after a redraw as before it (${JSON.stringify([drawnAt, worded])})`, drawnAt.from === 'from right true' && drawnAt.to === 'to left true' && worded.from === drawnAt.from && worded.to === drawnAt.to);
            await tab(0); worded = await words();
            check(`...a question with one box has no word on its handle (${JSON.stringify(worded.any)})`, worded.any === '');
            // The axes' numbers follow the interface's text size, and the graph makes room for them.
            await open('#' + encodeURIComponent('{"data":[{"fn":"0.001*x^3"}],"xAxis":{"domain":[-0.5,0.5]}}'));
            const axes = () => page.evaluate(`(() => { const s = document.querySelector('#g svg.function-plot'), r = s.getBoundingClientRect(), p = s.querySelector('rect.zoom-and-drag').getBoundingClientRect(), t = [...s.querySelectorAll('.axis .tick text')].filter(e => e.getBoundingClientRect().width > 0);
                const xs = t.filter(e => e.closest('.x')).map(e => e.getBoundingClientRect()).sort((a, b) => a.left - b.left);
                return { px: getComputedStyle(t[0]).fontSize, wide: Math.round(r.width), left: Math.round(p.left - r.left), right: Math.round(r.right - p.right), cut: t.filter(e => { const b = e.getBoundingClientRect(); return b.left < r.left - 0.5 || b.right > r.right + 0.5 || b.bottom > r.bottom + 0.5; }).map(e => e.textContent), touching: xs.filter((b, i) => i && b.left < xs[i - 1].right).length }; })()`);
            const asSet = async (px) => { await page.evaluate(`document.documentElement.style.fontSize = '${px}px'; window.__redraw()`); await sleep(300); return axes(); };
            const plain = await asSet(16), large = await asSet(25.6);
            await page.evaluate(`document.querySelector('#g rect.zoom-and-drag').dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, clientX: 200, clientY: 380, bubbles: true, cancelable: true }))`); await sleep(400);
            const zoomed = await axes(), small = await asSet(12.8);
            check(`the axes' numbers grow with the text size, in a picture as wide (${JSON.stringify([plain, large])})`, plain.px === '12px' && plain.left === 48 && plain.right === 14 && large.px === '19.2px' && large.wide === plain.wide && large.left > plain.left);
            check(`...whole and apart, zoomed too (${JSON.stringify(zoomed)})`, [large, zoomed].every(a => a.px === '19.2px' && a.left === large.left && a.wide === plain.wide && !a.cut.length && !a.touching));
            check(`...and never smaller than they were (${small.px})`, small.px === '12px' && small.left === 48);
            await open('#' + encodeURIComponent('{"data":[{"r":"1+cos(theta)","graphType":"polyline","fnType":"polar"}],"coordinateSystem":"polar"}'));
            const polar = () => page.evaluate(`(() => { const s = document.querySelector('#g svg.function-plot'), r = s.getBoundingClientRect(), p = s.querySelector('rect.zoom-and-drag').getBoundingClientRect(); return [r.width, p.left - r.left, p.width].map(Math.round).join(); })()`);
            const polarAt = async (px) => { await page.evaluate(`document.documentElement.style.fontSize = '${px}px'; window.__redraw()`); await sleep(300); return polar(); };
            const round = [await polarAt(16), await polarAt(25.6)];
            check(`...a polar graph, which has no such numbers, stays as it is (${round.join(' | ')})`, round[0] === round[1]);
            await open('#' + encodeURIComponent('{"data":[{"fn":"x^2-4"}],"xAxis":{"domain":[-4,4]}}'));
            await q(`k.querySelector('[data-readout="values"]').click();`); await tab(0); await type('x', '1');
            {
                // An input method's own keys choose its candidates: they neither finish the box nor step it.
                const pressed = (key, isComposing) => q(`const i = k.querySelector('input[data-readout="x"]'); i.focus(); i.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', isComposing: ${isComposing}, bubbles: true, cancelable: true })); return document.activeElement === i;`).then(async held => { await sleep(100); return [await box('x'), held].join(' '); });
                const composing = [await pressed('ArrowUp', true), await pressed('Enter', true)], plainKey = await pressed('ArrowUp', false);
                check(`keys that belong to an input method's candidates leave the box alone; ↑ after it steps (${composing.join(', ')}; ${plainKey})`, composing.every(c => c === '1 true') && plainKey !== '1 true' && plainKey.endsWith('true'));
                // 1,234 typed as a thousand and more stays that when the number style changes.
                await page.evaluate(`window.__numbers('1,234.5')`); await type('x', '1,234'); const wrote = await ask('y');
                await page.evaluate(`window.__numbers('1.234,5')`); await sleep(150); const restyled = await ask('y');
                await type('x', '1,5'); const typedAfter = await ask('y');
                await page.evaluate(`window.__numbers('auto')`); await sleep(100);
                check(`a value typed in one number style keeps its worth in another, and new typing is read in the new one (${[wrote, restyled, typedAfter].join('; ')})`,
                    [wrote, restyled].every(s => s.replace(/\D/g, '').startsWith('152275')) && typedAfter === '−1,75');
                // Wholly under the axis and past the view, the integral is still told from the area.
                await open('#' + encodeURIComponent('{"data":[{"fn":"x"}],"xAxis":{"domain":[1,3]}}'));
                await q(`k.querySelector('[data-readout="values"]').click();`); await tab(3); await type('from', '-2'); await type('to', '-1');
                const under = [await ask('integral'), await ask('area')];
                await type('from', '-1'); await type('to', '-2'); const turned = [await ask('integral'), await ask('area')];
                await type('from', '1'); await type('to', '2'); const above = [await ask('integral'), await ask('area')];
                check(`an interval wholly under the axis, out of view, shows its integral beside its area, whichever way round; one above it shows one number (${JSON.stringify([under, turned, above])})`,
                    under.join() === '−1.5,1.5' && turned.join() === '1.5,1.5' && above.join() === ',1.5');
                // An axis drawn right to left: the coordinates still stand at their own dot.
                await open('#' + encodeURIComponent('{"data":[{"fn":"x^2-1"}],"xAxis":{"domain":[-3,3],"invert":true}}'));
                await page.evaluate(`document.head.insertAdjacentHTML('beforeend', '<style>#g .is-value{position:absolute;font:600 14px sans-serif;white-space:nowrap}#g .is-value .vb-keypoint-kind{display:none}</style>')`);
                await q(`k.querySelector('[data-readout="values"]').click();`); await tab(0); await type('x', '1.5');
                const turnedAxis = await page.evaluate(`(() => { const l = [...document.querySelectorAll('#g .is-value')].find(e => !e.hidden).getBoundingClientRect(), d = document.querySelector('#g g.vb-readouts circle').getBoundingClientRect(), s = document.getElementById('g').getBoundingClientRect(), x = (d.left + d.right) / 2;
                    return { off: Math.round(Math.max(l.left - x, 0, x - l.right)), inside: l.left >= s.left - 1 && l.right <= s.right + 1 }; })()`);
                check(`on an axis drawn right to left the coordinates stand at their dot, on the graph (${JSON.stringify(turnedAxis)})`, turnedAxis.off <= 14 && turnedAxis.inside);
            }
            await page.evaluate('window.__dispose()'); await sleep(100);
            check('disposed, the graph keeps none of the values\' marks, handles or coordinates', await page.evaluate(`document.querySelectorAll('#g g.vb-readouts, #g g.vb-readout-grips, #g .is-value').length`) === 0);
        } catch (err) {
            check('the browser half ran', false, err.message.split('\n')[0]);
        } finally {
            await page.close();
        }
    }

    // ---- 3. a held lesson drawing wider than its card ----
    section('a held animation wider than its card, the real VisualBlock at 390px with touch');
    if (browserPath) await heldWideDrawing(browserPath);
} finally {
    removeScratch(scratch);
}

/**
 * A lesson's animation arrives still, under a Play button the size of its
 * stage (ui/PlayOverlay, #516). One whose labels need more room than a
 * phone's card buys it and scrolls sideways in its stage, but the button lay
 * over the scroller, outside it: a finger swiping the held drawing moved
 * nothing, nor did a wheel, until Play. Measured in Edge at 390px with touch
 * on that build: swipe 0px, wheel 0px. Now the button and the held drawing's
 * parts take no pointer, a swipe scrolls the stage, and a tap (which a swipe
 * never is) plays it (VisualBlock `playByPress`). The REAL VisualBlock and
 * animation renderer under the app's own index.css through Tailwind; api,
 * store and i18n stubbed as in still-first-gates.
 */
async function heldWideDrawing(browserPath) {
    const postcss = require('postcss');
    const tailwind = require('tailwindcss');
    // A rope with a mark every metre: its labels would paint under 12px at a
    // phone card's width, so the stage buys them room and scrolls (animationStage.ts).
    const marks = Array.from({ length: 11 }, (_, i) => `<text x="${80 + i * 104}" y="182" text-anchor="middle" font-size="14" fill="#334155">${i} m</text>`).join('');
    const WIDE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 220"><rect x="0" y="0" width="1200" height="220" fill="#ffffff"/>`
        + `<line x1="80" y1="120" x2="1120" y2="120" stroke="#334155" stroke-width="3"/>${marks}`
        + `<circle cx="80" cy="100" r="16" fill="#0e7490"><animate attributeName="cx" values="80;1120;80" dur="6s" repeatCount="indefinite"/></circle></svg>`;
    const stubs = {
        store: `const state = { theme: 'light', themeTint: '#ffffff', pageTint: '#ffffff', accentColor: '#0e7490', aiTasks: [] };
                export const useStore = Object.assign((sel) => sel(state), { getState: () => state });
                export const isDarkTheme = () => false;
                export const themeKeyOf = (theme, tint) => theme + ':' + tint;`,
        api: `const none = async () => ({});
              export const newAttemptId = () => 'attempt';
              export const api = { authorVisual: async () => ({ spec: '', cached: false }), compileWidget: async () => ({ html: '', cached: false }),
                reportVisualBuildFailure: none, repairVisual: async () => ({ code: '' }), reportRepairUnusable: none, reportVisual: async () => ({ id: null }), cancelTask: none };`,
        i18n: `const t = (k, o = {}) => k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => String(o[n] ?? ''));
               export const k = (s) => s;
               export const setUiLanguage = async () => {};
               export const i18nReady = Promise.resolve();
               export const currentLocale = () => 'en-GB';
               export default { t };`,
        'react-i18next': `const t = (k, o = {}) => k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => String(o[n] ?? ''));
               const i18n = { language: 'en', dir: () => 'ltr' };
               export const useTranslation = () => ({ t, i18n });`,
        raw: `export default '';`,
    };
    const stubPlugin = {
        name: 'stubs',
        setup(b) {
            b.onResolve({ filter: /(^|\/)(?:\.\.\/)+(api|store|i18n)$/ }, (a) => ({ path: a.path.split('/').pop(), namespace: 'stub' }));
            b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
            b.onResolve({ filter: /\?raw$/ }, () => ({ path: 'raw', namespace: 'stub' }));
            b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path], loader: 'js' }));
        },
    };

    // The app's own stylesheet, its utilities taken from the files on this stage.
    // Through Tailwind's own loader: the config imports `tailwindcss/plugin` bare, which Node's ESM refuses.
    const config = require('tailwindcss/loadConfig')(join(ROOT, 'tailwind.config.js'));
    const content = ['src/components/visuals/VisualBlock.tsx', 'src/components/ui/PlayOverlay.tsx', 'src/components/visuals/ScrollMeter.tsx', 'src/components/visuals/renderAnimation.ts', 'src/components/ui/vocabulary.ts',
        'src/components/visuals/PlotReadoutPanel.tsx', 'src/components/ui/Button.tsx', 'src/components/ui/SegmentedControl.tsx', 'src/components/ui/Stepper.tsx']
        .map((p) => join(ROOT, p).replace(/\\/g, '/'));
    const css = await postcss([tailwind({ ...config, content })]).process(readFileSync(join(ROOT, 'src/index.css'), 'utf8'), { from: join(ROOT, 'src/index.css') });
    const site = join(scratch, 'wide');
    mkdirSync(site, { recursive: true });
    writeFileSync(join(site, 'app.css'), css.css);
    writeFileSync(join(scratch, 'wide-entry.tsx'), `
        import * as React from 'react';
        import { createRoot } from 'react-dom/client';
        import VisualBlock from ${JSON.stringify(join(ROOT, 'src/components/visuals/VisualBlock').replace(/\\/g, '/'))};
        import { meterShare } from ${JSON.stringify(join(ROOT, 'src/components/visuals/meterShare').replace(/\\/g, '/'))};
        (window as unknown as { __meterShare: typeof meterShare }).__meterShare = meterShare;
        // ?plot: a function graph in the same block (its table and its redraws).
        const plot = location.search.includes('plot');
        createRoot(document.getElementById('root')!).render(React.createElement(VisualBlock as never, {
            ...(plot ? { kind: 'plot', language: 'plot', code: location.search.includes('millions')
                ? '{"data":[{"fn":"(x-1000000)^2"}],"xAxis":{"domain":[999996,1000004]},"yAxis":{"domain":[-2,18]}}' : '{"data":[{"fn":"x^2-4"}],"xAxis":{"domain":[-4,4]}}' } : { kind: 'animation', language: 'animation', code: ${JSON.stringify(WIDE)} }),
            live: false, autoRepair: false, autoBuild: false, surface: 'feed', nodeId: 3,
        }));`);
    await esbuild.build({
        entryPoints: { entry: join(scratch, 'wide-entry.tsx') }, bundle: true, format: 'esm', splitting: true, platform: 'browser',
        outdir: site, nodePaths: [join(ROOT, 'node_modules')], jsx: 'automatic',
        loader: { '.css': 'empty', '.svg': 'dataurl' },
        define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'process.env.NODE_ENV': '"production"' },
        plugins: [stubPlugin], logLevel: 'silent',
    });
    // A lesson column on a phone: text, the drawing, text. Served, as module chunks are not loaded from file://.
    writeFileSync(join(site, 'index.html'), '<!doctype html><meta name=viewport content="width=device-width,initial-scale=1">'
        + '<link rel=stylesheet href="/app.css"><style>body{margin:0}main{padding:16px}p{height:260px;margin:0}</style>'
        + '<script>if (location.search.includes("rtl")) document.documentElement.dir = "rtl"; if (location.search.includes("dark")) document.documentElement.classList.add("dark"); if (location.search.includes("border")) document.head.insertAdjacentHTML("beforeend", "<style>.visual-block-stage{border-block:4px solid #94a3b8}</style>");</script>'
        + '<main><p></p><div id=root></div><p></p><p></p></main><script type=module src="/entry.js"></script>');
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
    const server = createServer((req, res) => {
        const path = new URL(req.url, 'http://x').pathname;
        const file = join(site, path === '/' ? 'index.html' : path);
        try { const body = readFileSync(file); res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }); res.end(body); }
        catch { res.writeHead(404); res.end(); }
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}/`;

    const page = await openBrowser(browserPath, { width: 390, height: 760, scale: 2 });
    try {
        const { send, evaluate } = page;
        const state = () => evaluate(`(() => {
            const st = document.querySelector('.visual-block-stage');
            const svg = st?.querySelector('svg[viewBox]');
            const play = document.querySelector('button[aria-label="Play the animation"]');
            const r = st?.getBoundingClientRect();
            return st && svg ? { fresh: !window.__stale, held: st.classList.contains('vb-held'), play: !!play, left: Math.round(st.scrollLeft), room: st.scrollWidth - st.clientWidth, pageY: Math.round(scrollY),
                first: svg === window.__first, paused: svg.animationsPaused(), t: svg.getCurrentTime(),
                cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) } : null;
        })()`);
        // The bar under the stage that says it scrolls (VisualBlock `ScrollMeter`), as painted.
        const meter = () => evaluate(`(() => {
            const st = document.querySelector('.visual-block-stage');
            const m = document.querySelector('[data-scroll-meter]');
            if (!m) return { shown: false, ownHidden: getComputedStyle(st).scrollbarWidth === 'none' };
            const t = m.firstElementChild, mr = m.getBoundingClientRect(), tr = t.getBoundingClientRect(), sr = st.getBoundingClientRect();
            const rgb = (c) => c.match(/[\\d.]+/g).slice(0, 3).map(Number);
            const lum = (c) => { const [r, g, b] = rgb(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
            const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return +((x + 0.05) / (y + 0.05)).toFixed(2); };
            // As painted: every see-through surface laid over what is under it, down to the first solid one.
            const painted = (el) => { let c = [255, 255, 255]; const over = [];
                for (let e = el; e; e = e.parentElement) { const v = getComputedStyle(e).backgroundColor, n = v.match(/[\\d.]+/g).map(Number), a = n.length > 3 ? n[3] : 1;
                    if (a < 1) { over.unshift([n, a]); continue; } c = n.slice(0, 3); break; }
                for (const [n, a] of over) c = c.map((v, i) => v + (n[i] - v) * a);
                return 'rgb(' + c.map(Math.round).join(', ') + ')'; };
            const paper = painted(st), thumb = painted(t), track = painted(m);
            let op = 1; for (let e = t; e; e = e.parentElement) op *= +getComputedStyle(e).opacity;
            return { shown: mr.width > 0 && mr.height > 0 && getComputedStyle(m).visibility !== 'hidden',
                ownHidden: getComputedStyle(st).scrollbarWidth === 'none', inStage: st.contains(m), pointer: getComputedStyle(m).pointerEvents, opacity: +op.toFixed(2), contrast: ratio(thumb, paper), onTrack: ratio(thumb, track), colours: [paper, thumb, track].join(" | "),
                within: mr.left >= sr.left && mr.right <= sr.right && mr.top >= sr.top && mr.bottom <= sr.bottom,
                track: Math.round(mr.width), thumb: tr.width, fromLeft: tr.left - mr.left, fromRight: mr.right - tr.right,
                view: st.clientWidth / st.scrollWidth };
        })()`);
        const open = async ({ touch = true, width = 390, query = '' } = {}) => {
            await send('Emulation.setDeviceMetricsOverride', { width, height: 760, deviceScaleFactor: 2, mobile: touch });
            await send('Emulation.setTouchEmulationEnabled', touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            // The page before this one is marked, so its last state is never read as the new one's.
            await evaluate('window.__stale = true').catch(() => {});
            await send('Page.navigate', { url: url + query });
            let s = null;
            for (let i = 0; i < 150 && !(s?.fresh && s.held && s.play); i++) { await sleep(100); s = await state().catch(() => null); }
            if (!s?.held) throw new Error(`the drawing did not arrive held: ${JSON.stringify(s)}`);
            // Its arrival settled (the stage and the mark lose `vb-arrive`), so what changes next is the test's doing.
            for (let i = 0; i < 50 && await evaluate(`!!document.querySelector('.vb-arrive')`); i++) await sleep(100);
            await evaluate(`(() => { const st = document.querySelector('.visual-block-stage'); st.scrollIntoView({ block: 'center' }); window.__first = st.querySelector('svg[viewBox]');
                // Every change to the stage, its Play and what is in them, from here on.
                window.__changes = [];
                // The scroll bar under it moves with every scroll by design; it is no change to the drawing.
                new MutationObserver((m) => { for (const r of m) if (!r.target.closest?.('[data-scroll-meter]')) window.__changes.push(r.type + ' ' + (r.attributeName ?? '') + ' on ' + r.target.nodeName); })
                    .observe(st.parentElement, { childList: true, subtree: true, attributes: true });
                return 1; })()`);
            await sleep(300);
            await evaluate('window.__changes = []; 1');
            return state();
        };
        const finger = (type, x, y) => send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
        const tap = async (x, y) => { await finger('touchStart', x, y); await sleep(60); await finger('touchEnd', x, y); await sleep(500); };
        const key = async (k, code, vk) => {
            await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk });
            if (k === 'Enter') await send('Input.dispatchKeyEvent', { type: 'char', text: '\r', key: k, code, windowsVirtualKeyCode: vk });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
        };

        let s0 = await open();
        check(`the held drawing is wider than its stage on a phone (${s0.room}px to scroll)`, s0.room >= 150);
        // A phone's scrollbar shows only while a finger moves it: a bar under the stage says this one scrolls.
        let m = await meter();
        check('a bar under the held wide drawing shows that it scrolls sideways', !!m?.shown, JSON.stringify(m));
        if (m?.shown) {
            check(`... its thumb is the share of the drawing in view (${Math.round(m.thumb)} of ${m.track}px for ${Math.round(m.view * 100)}%) and starts at the start`, Math.abs(m.thumb - m.track * m.view) <= 2 && Math.abs(m.fromLeft) <= 1);
            check(`... inside the stage's frame, outside the drawing: not dimmed under Play (${m.opacity}) and takes no pointer (${m.pointer})`, m.within && !m.inStage && m.opacity === 1 && m.pointer === 'none');
            check('... and it stands in for the browser\'s overlay bar, which a swipe would flash over it', m.ownHidden);
            check(`... its thumb stands out from the paper (${m.contrast}:1) and from its track (${m.onTrack}:1), at least 3:1 each`, m.contrast >= 3 && m.onTrack >= 3);
        }
        const dims = await evaluate(`(() => { const c = document.querySelector('.visual-block-stage.vb-held > *'); const light = getComputedStyle(c).opacity;
            document.documentElement.classList.add('dark'); const dark = getComputedStyle(c).opacity; document.documentElement.classList.remove('dark'); return [light, dark]; })()`);
        check(`held, the drawing waits at 70% strength on light paper and 85% on dark (${dims.join(', ')})`, dims[0] === '0.7' && dims[1] === '0.85');
        const pe = await evaluate(`(() => { const b = document.querySelector('button[aria-label="Play the animation"]'); const svg = document.querySelector('.visual-block-stage svg'); return [getComputedStyle(b).pointerEvents, getComputedStyle(svg).pointerEvents]; })()`);
        check(`its Play button and its picture take no pointer while held (${pe.join(', ')})`, pe[0] === 'none' && pe[1] === 'none');

        // One finger swipes the held drawing right to left.
        await finger('touchStart', s0.cx + 120, s0.cy); await sleep(30);
        for (let d = 15; d <= 240; d += 15) { await finger('touchMove', s0.cx + 120 - d, s0.cy); await sleep(16); }
        await finger('touchEnd', s0.cx - 120, s0.cy); await sleep(700);
        let s1 = await state();
        check(`a finger swiping the held drawing scrolls it sideways (moved ${s1.left - s0.left}px)`, s1.left - s0.left >= 150);
        check('... and it stays held under Play (a swipe is no tap)', s1.held && s1.play && s1.paused);
        const changes = await evaluate('window.__changes');
        check(`... the same picture on the same frame, and nothing on the stage changed (${changes.length} changes)`, s1.first && s1.t === s0.t && changes.length === 0, changes.slice(0, 4).join('; '));
        m = await meter();
        const want = (s1.left / s1.room) * (m?.track - m?.thumb);
        check(`... and the bar's thumb moved along with it (${Math.round(m?.fromLeft)}px of ${Math.round(want)}px)`, !!m?.shown && Math.abs(m.fromLeft - want) <= 2);
        await evaluate(`document.querySelector('.visual-block-stage').scrollLeft = 10000`); await sleep(200);
        m = await meter();
        check(`... at the drawing's far end the thumb ends at the bar's end (${m?.fromRight?.toFixed(1)}px short)`, !!m?.shown && Math.abs(m.fromRight) <= 1);

        // A sideways wheel (a trackpad), from the start.
        await evaluate(`document.querySelector('.visual-block-stage').scrollLeft = 0`); await sleep(150);
        await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: s0.cx, y: s0.cy, deltaX: 150, deltaY: 0 }); await sleep(500);
        s1 = await state();
        check(`a sideways wheel on the held drawing scrolls it (moved ${s1.left}px)`, s1.left >= 100 && s1.held && s1.play && s1.first);

        // Keys: the stage takes focus, the arrows scroll it, Tab goes on to Play.
        await evaluate(`(() => { const st = document.querySelector('.visual-block-stage'); st.scrollLeft = 0; st.focus(); return 1; })()`); await sleep(150);
        for (let i = 0; i < 3; i++) await key('ArrowRight', 'ArrowRight', 39);
        await sleep(500);
        s1 = await state();
        check(`with the stage focused, arrow keys scroll it (moved ${s1.left}px)`, s1.left >= 60 && s1.held);
        await key('Tab', 'Tab', 9);
        const focused = await evaluate(`document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName`);
        check(`Tab from the stage reaches Play (${focused})`, focused === 'Play the animation');
        await key('Enter', 'Enter', 13); await sleep(500);
        s1 = await state();
        check('... and Enter on it plays the drawing', !s1.held && !s1.play && s1.paused === false);

        // An up or down swipe on the held drawing scrolls the lesson, as anywhere else on it.
        s0 = await open();
        const dy = s0.pageY >= 120 ? 160 : -160;
        await finger('touchStart', s0.cx, s0.cy); await sleep(30);
        for (let d = 16; d <= 160; d += 16) { await finger('touchMove', s0.cx, s0.cy + Math.sign(dy) * d); await sleep(16); }
        await finger('touchEnd', s0.cx, s0.cy + dy); await sleep(700);
        s1 = await state();
        check(`a finger swiping up or down on the held drawing scrolls the lesson (moved ${Math.abs(s1.pageY - s0.pageY)}px)`, Math.abs(s1.pageY - s0.pageY) >= 80 && s1.held && s1.play);

        // A tap plays; a tap on the running drawing pauses it and stays paused; a tap plays on.
        s0 = await open();
        await tap(s0.cx, s0.cy);
        s1 = await state();
        check('a tap on the held drawing plays it', !s1.held && !s1.play && s1.paused === false);
        await sleep(400);
        await tap(s1.cx, s1.cy);
        const s2 = await state();
        check('a tap on the running drawing pauses it under Play, and the same tap does not play it again', s2.held && s2.play && s2.paused === true);
        // Paused, swiped along, played on: it runs on where the reader left the view.
        await evaluate(`document.querySelector('.visual-block-stage').scrollLeft = 120`); await sleep(200);
        await tap(s2.cx, s2.cy);
        await sleep(400);
        const s3 = await state();
        check(`a tap on the paused drawing plays it on, the view where the reader left it (at ${s3.left}px)`, !s3.held && s3.paused === false && s3.left >= 100);

        // Swiped to its far end and then played: the scene starts at its start, so the view goes back to it.
        s0 = await open();
        await evaluate(`document.querySelector('.visual-block-stage').scrollLeft = 10000`); await sleep(200);
        const far = (await state()).left;
        // Where the view is the moment Play has run (a listener above the app's own, so after it).
        await evaluate(`(() => { const st = document.querySelector('.visual-block-stage'); document.addEventListener('click', () => { window.__leftAtPlay = Math.round(st.scrollLeft); }, { once: true }); return 1; })()`);
        await tap(s0.cx, s0.cy);
        await sleep(900);
        s1 = await state();
        const atPlay = await evaluate('window.__leftAtPlay');
        check(`a first Play on a drawing swiped to its end shows its start (${far}px to ${s1.left}px)`, far >= 150 && s1.left === 0 && !s1.held && s1.paused === false);
        check(`... at once, before the scene runs, not by a scroll still on its way (${atPlay}px as it starts)`, atPlay === 0);

        // A click with no press before it (a screen reader's activate) plays the held drawing too.
        s0 = await open();
        await evaluate(`document.querySelector('.visual-block-stage').click()`); await sleep(500);
        s1 = await state();
        check('a click with no press before it (a screen reader\'s activate) plays the held drawing', !s1.held && !s1.play && s1.paused === false);
        // ... and so does one on a drawing the page has scrolled up past the top of the view: such a click
        // carries no place (clientY 0), so it is never taken for a press on the stage's own scrollbar.
        s0 = await open();
        const above = await evaluate(`(() => { document.body.style.paddingBottom = '4000px'; const st = document.querySelector('.visual-block-stage');
            window.scrollTo(0, window.scrollY + st.getBoundingClientRect().bottom + 200); return Math.round(st.getBoundingClientRect().top); })()`);
        await evaluate(`document.querySelector('.visual-block-stage').click()`); await sleep(500);
        s1 = await state();
        check(`... also with the page scrolled past it (stage top at ${above}px)`, above < -100 && !s1.held && s1.paused === false);

        // A drawing whose own inline style takes the pointer back (`!important` beats the
        // stylesheet): the tap lands on its part, not the stage, and still plays it, once.
        s0 = await open();
        const own = await evaluate(`(() => { const svg = document.querySelector('.visual-block-stage svg');
            for (const el of [svg, ...svg.querySelectorAll('*')]) el.style.setProperty('pointer-events', 'auto', 'important');
            return getComputedStyle(svg.querySelector('rect')).pointerEvents; })()`);
        await tap(s0.cx, s0.cy);
        s1 = await state();
        await sleep(400);
        await tap(s1.cx, s1.cy);
        const s2b = await state();
        check(`a tap on a part of the drawing that takes the pointer itself (${own}) plays it, and the next tap pauses it under Play`, own === 'auto' && !s1.held && s1.paused === false && s2b.held && s2b.play && s2b.paused === true);

        // Right to left, the drawing starts at the right: so does the thumb, and a swipe moves it left.
        s0 = await open({ query: '?rtl' });
        m = await meter();
        check(`right to left, the bar's thumb starts at the right (${m?.fromRight?.toFixed(1)}px from it)`, !!m?.shown && s0.room >= 150 && Math.abs(m.fromRight) <= 1);
        await evaluate(`document.querySelector('.visual-block-stage').scrollLeft = -10000`); await sleep(200);
        m = await meter();
        check(`... and at the drawing's far end it sits at the left (${m?.fromLeft?.toFixed(1)}px from it)`, !!m?.shown && Math.abs(m.fromLeft) <= 1);

        // Dark paper: the thumb still stands out.
        await open({ query: '?dark' });
        m = await meter();
        check(`on dark paper the thumb stands out too (${m?.contrast}:1, ${m?.onTrack}:1 on its track)`, !!m?.shown && m.contrast >= 3 && m.onTrack >= 3, m?.colours);

        // Forced colours repaint every background: the bar keeps the system's own colours, thumb on track.
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
        await open();
        m = await meter();
        await send('Emulation.setEmulatedMedia', { features: [] });
        check(`in forced colours the bar keeps a thumb that stands out (${m?.contrast}:1 on the paper, ${m?.onTrack}:1 on its track)`, !!m?.shown && m.contrast >= 3 && m.onTrack >= 3, m?.colours);

        // A browser that shows its own scrollbar (Windows beside a mouse: 15px under the
        // stage) needs no second bar. Asked of the rule, as the screenshot browser here
        // hides every scrollbar of its own (`--hide-scrollbars`).
        const rule = await evaluate(`[
            window.__meterShare({ scrollWidth: 616, clientWidth: 356, offsetHeight: 240, clientHeight: 225 }),
            window.__meterShare({ scrollWidth: 616, clientWidth: 356, offsetHeight: 242, clientHeight: 240 }, 2),
            window.__meterShare({ scrollWidth: 356, clientWidth: 356, offsetHeight: 240, clientHeight: 240 }),
            window.__meterShare({ scrollWidth: 616, clientWidth: 356, offsetHeight: 240, clientHeight: 240 })]`);
        check(`the bar is not drawn twice beside the browser's own scrollbar, a border is no scrollbar, a drawing that fits has none (${rule.map((v) => v.toFixed(2)).join(', ')})`, rule[0] === 0 && Math.abs(rule[1] - 356 / 616) < 1e-9 && rule[2] === 0 && Math.abs(rule[3] - 356 / 616) < 1e-9);
        // ... and the bar asks the rule of the stage itself, borders and all: a stage with a
        // border above and below still gets its bar (a border is no scrollbar).
        await open({ query: '?border' });
        m = await meter();
        const borders = await evaluate(`(() => { const st = document.querySelector('.visual-block-stage'); return st.offsetHeight - st.clientHeight; })()`);
        check(`a stage with borders (${borders}px of them) still shows the bar`, borders >= 8 && !!m?.shown && m.ownHidden);

        // The Play takes no pointer (a press goes to the drawing, so a swipe on the mark
        // scrolls), and in forced colours its outline is gone: Tailwind's outline-none is a
        // transparent outline, which forced colours would paint.
        const playOutline = () => evaluate(`(() => { const b = document.querySelector('button[aria-label="Play the animation"]'); const cs = getComputedStyle(b); return { pointer: cs.pointerEvents, outline: cs.outlineWidth }; })()`);
        await open();
        const plain = await playOutline();
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
        const forcedPlay = await playOutline();
        await send('Emulation.setEmulatedMedia', { features: [] });
        check(`the Play takes no pointer (${plain.pointer}), and has no outline in forced colours (${plain.outline} -> ${forcedPlay.outline})`, plain.pointer === 'none' && forcedPlay.outline === '0px' && plain.outline !== '0px');

        // Wide enough for the whole drawing: nothing scrolls, no bar.
        s0 = await open({ touch: false, width: 1400 });
        m = await meter();
        check(`a drawing that fits its card (${s0.room}px to scroll) shows no bar, and leaves the browser's own alone`, s0.room <= 0 && !m?.shown && !m?.ownHidden);

        // A mouse: a click plays, as before.
        // Under a resting pointer the mark grows, though it takes no pointer itself, and the
        // mark that fades after the click keeps that size, no shrink as it goes. Motion is set
        // on (a Windows runner with animations off reports reduced motion, and then no mark
        // fades). Hover cannot be set (CDP ignores `hover`/`pointer`), and Linux headless has
        // no hovering pointer: there the mark must stay its size, as on any such device.
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        s0 = await open({ touch: false });
        const canHover = await evaluate(`matchMedia('(hover: hover) and (pointer: fine)').matches`);
        const grown = canHover ? 1.05 : 1;
        // Read once the mark's grow transition has run to its end, however slow the frames.
        const markScale = `(async () => { const s = document.querySelector('button[aria-label="Play the animation"] > span'); getComputedStyle(s).transform;
            await Promise.all(s.getAnimations().map((a) => a.finished)); const t = getComputedStyle(s).transform; return t === 'none' ? 1 : +new DOMMatrix(t).a.toFixed(3); })()`;
        const restingScale = await evaluate(markScale);
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: s0.cx, y: s0.cy });
        await sleep(100);
        const hoverScale = await evaluate(markScale);
        await evaluate(`(() => { window.__leaveScale = null; new MutationObserver((m, o) => { for (const r of m) for (const n of r.addedNodes) { const s = n.nodeType === 1 && (n.matches('.vb-play-leave') ? n : n.querySelector?.('.vb-play-leave'))?.querySelector('span');
            if (s) { const t = getComputedStyle(s).transform; window.__leaveScale = t === 'none' ? 1 : +new DOMMatrix(t).a.toFixed(3); o.disconnect(); } } }).observe(document.body, { childList: true, subtree: true }); return 1; })()`);
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: s0.cx, y: s0.cy, button: 'left', buttons: 1, clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: s0.cx, y: s0.cy, button: 'left', buttons: 0, clickCount: 1 });
        await sleep(500);
        s1 = await state();
        check('a mouse click on the held drawing plays it', !s1.held && s1.paused === false);
        const leaveScale = await evaluate('window.__leaveScale');
        await send('Emulation.setEmulatedMedia', { features: [] });
        check(`under a resting mouse the Play mark grows to ${grown} where the browser has a hovering pointer (${canHover}: ${restingScale} -> ${hoverScale}), and the mark fading after the click keeps that size (${leaveScale})`, restingScale === 1 && hoverScale === grown && leaveScale === grown);

        // A function graph in the same real block, under the app's own styles.
        const graph = async (width, query = '') => {
            await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
            await evaluate('window.__stale = true').catch(() => {});
            await send('Page.navigate', { url: url + '?plot' + query });
            for (let i = 0; i < 150; i++) { await sleep(100); if (await evaluate(`!window.__stale && !!document.querySelector('[data-readout="values"]')`).catch(() => false)) break; }
            await evaluate(`document.querySelector('[data-readout="values"]').click()`); await sleep(400);
            return evaluate(`['.vb-plot-key table', 'svg.function-plot'].map(s => Math.round(document.querySelector('.visual-block-stage ' + s).getBoundingClientRect().width))`);
        };
        const phone = await graph(390), laptop = await graph(1280);
        check(`the answers are as wide as the graph above them, on a phone and a laptop (table, graph: ${phone.join(', ')}; ${laptop.join(', ')})`, [phone, laptop].every(([table, svg]) => table > 200 && Math.abs(table - svg) <= 2));
        // Long numbers on the axes: whole, apart from each other, none twice.
        for (const width of [390, 760]) {
            await graph(width, '&millions');
            const far = await evaluate(`(() => {
                const svg = document.querySelector('.visual-block-stage svg.function-plot'), box = svg.getBoundingClientRect();
                const labels = [...svg.querySelectorAll('g.axis g.tick text')].filter(t => t.getAttribute('display') !== 'none').map(t => ({ s: t.textContent, x: !!t.closest('.x.axis'), r: t.getBoundingClientRect() }));
                const xs = labels.filter(l => l.x).map(l => l.s);
                // The box of a line of text is taller than its digits: by a fifth at the top and the bottom.
                const meet = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top + a.height / 5 < b.bottom - b.height / 5 && b.top + b.height / 5 < a.bottom - a.height / 5;
                return { xs, cut: labels.filter(l => l.r.left < box.left || l.r.right > box.right).map(l => l.s), met: labels.flatMap((a, i) => labels.slice(i + 1).filter(b => meet(a.r, b.r)).map(b => a.s + ' ' + b.s)) };
            })()`);
            check(`the numbers beside a million are whole, apart and different at ${width}px`, far.xs.some(s => /^1\.00000\dM$/.test(s)) && new Set(far.xs).size === far.xs.length && !far.cut.length && !far.met.length, JSON.stringify(far));
        }
        await graph(1280);
        const tickPx = `getComputedStyle(document.querySelector('.visual-block-stage svg.function-plot .axis .tick text')).fontSize`;
        const sizes = [await evaluate(tickPx)];
        await evaluate(`document.documentElement.style.fontSize = '25.6px'; 1`);
        for (let i = 0; i < 50 && sizes.length < 2; i++) { await sleep(100); const px = await evaluate(tickPx).catch(() => null); if (px && px !== sizes[0]) sizes.push(px); }
        check(`...and the graph on the page is drawn again when the text size changes (${sizes.join(' to ')})`, sizes.join() === '12px,19.2px');
    } catch (err) {
        check('the held wide drawing ran', false, err.message.split('\n')[0]);
    } finally {
        await page.close();
        server.close();
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
