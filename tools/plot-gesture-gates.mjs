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
        // No stylesheet is bundled: the rules that let the pointer through the
        // marked points, the pins and the readouts' marks are read from the app's.
        const passThrough = (readFileSync(join(SRC, 'src/index.css'), 'utf8').match(/[^{}]*\.vb-(?:keypoints|keypoints-pinned|readouts)\b[^{}]*\{[^}]*pointer-events:\s*none[^}]*\}/g) ?? []).join('\n');
        writeFileSync(entry, `import r from ${JSON.stringify(join(SRC, 'src/components/visuals/renderPlot.ts').replace(/\\/g, '/'))};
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

            // ---- 3. the key and its readouts (PlotReadoutPanel), in the same phone-wide block ----
            section('the key under the graph and its readouts, at 358px');
            await open('#' + encodeURIComponent('{"data":[{"fn":"x^2 - 4"},{"fn":"2x + 1"}],"xAxis":{"domain":[-4,4]}}'));
            const q =(js) => page.evaluate(`(() => { const k = document.querySelector('.vb-plot-key'); ${js} })()`);
            // The field and the text go in as arguments, never spliced into code.
            const type = async (field, text) => {
                const { result: global } = await page.send('Runtime.evaluate', { expression: 'globalThis' });
                await page.send('Runtime.callFunctionOn', {
                    objectId: global.objectId, arguments: [{ value: field }, { value: text }],
                    functionDeclaration: `function (field, text) {
                        const e = [...document.querySelector('.vb-plot-key').querySelectorAll('[data-readout]')].find(i => i.dataset.readout === field);
                        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, text);
                        e.dispatchEvent(new Event('input', { bubbles: true }));
                    }`,
                });
                await sleep(150);
            };
            // One question's answers, curve by curve, in either layout: a row of
            // columns, or one line per curve under the question's name.
            const ask = (key) => q(`const t = k.querySelector('table'); const cells = t.dataset.layout === 'stacked' ? [...t.querySelectorAll('tr[data-ask-curve="${key}"] td')] : [...(t.querySelector('tr[data-ask="${key}"]')?.querySelectorAll('td') ?? [])]; return cells.map(c => c.textContent.trim().replace(/\\s+/g, ' ')).join(' | ');`);
            // Every question asked: its answers, curve by curve.
            const cells = () => q(`return [...k.querySelectorAll('tr[data-ask]')].map(r => r.dataset.ask).join();`)
                .then(async keys => (await Promise.all(keys.split(',').filter(Boolean).map(async key => `${key}: ${await ask(key)}`))).join('; '));
            // Words as a screen reader hears them, one space between pieces
            // however they are laid out: nothing aria-hidden or unseen (this
            // page has no stylesheet, so unseen is read from the class).
            const words = `const words = (e) => { const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); const out = []; while (w.nextNode()) { if (w.currentNode.parentElement.closest('[aria-hidden="true"], .invisible')) continue; const s = w.currentNode.textContent.trim(); if (s) out.push(s); } return out.join(' ').replace(/\\s+/g, ' '); };`;
            // Each question's name as the eye reads it, its own spaces and none
            // added: what only a screen reader hears, and what is unseen, left out.
            const seen = () => q(`return [...k.querySelectorAll('tr[data-ask] th')].map(e => { const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let s = ''; while (w.nextNode()) if (!w.currentNode.parentElement.closest('.sr-only, .invisible')) s += w.currentNode.textContent; return s.replace(/\\s+/g, ' ').trim(); }).join(' | ');`);
            const heads = () => q(`${words} return [...k.querySelectorAll('tr[data-ask] th')].map(words).join(' | ');`);
            // Where the y box stands: the rows under the x box keep their
            // place, so typing an answer into being moves no box.
            // Measured from the x box, so a scroll of the page is not a move.
            const yBoxTop = () => q(`return Math.round(k.querySelector('[data-readout="y"]').getBoundingClientRect().top - k.querySelector('[data-readout="x"]').getBoundingClientRect().top);`);
            const marks = (what) => page.evaluate(`document.querySelectorAll('#g g.vb-readouts ${what}').length`);
            const atRest = await q(`return { items: k.querySelectorAll('li').length, open: k.querySelector('[data-readout="values"]')?.getAttribute('aria-expanded'), fields: k.querySelectorAll('input').length };`);
            check(`at rest: the key names both curves and one closed Values button, no fields (${JSON.stringify(atRest)})`,
                atRest.items === 2 && atRest.open === 'false' && atRest.fields === 0);
            await q(`k.querySelector('[data-readout="values"]').click();`); await sleep(150);
            const opened = await q(`return { open: k.querySelector('[data-readout="values"]').getAttribute('aria-expanded'), focus: document.activeElement?.dataset?.readout };`);
            check(`Values opens the boxes and puts the typing in x (${JSON.stringify(opened)})`, opened.open === 'true' && opened.focus === 'x');
            const yBefore = await yBoxTop();
            await type('x', '1');
            let got = await ask('y');
            check(`x = 1 gives y on each curve: −3 and 3 (${got})`, got === '−3 | 3');
            check('...with a dot on each curve', await marks('circle') === 2);
            got = await heads();
            check(`...in the row the x box heads, named as the question: y at x = 1; the y box's row, asked nothing yet, keeps its place unnamed (${got})`, got === 'y at x = 1 | ');
            check(`...and the answer coming moved no box: the y box stands where it stood (${yBefore} -> ${await yBoxTop()})`, await yBoxTop() === yBefore);
            got = await q(`return ['y', 'x'].map(a => k.querySelector('tr[data-ask="' + a + '"]').closest('tbody').querySelector('input')?.dataset.readout).join();`);
            check(`...each box heads the rows it answers: y under the x box, x under the y box (${got})`, got === 'x,y');
            // x spans 8 (three decimals), y about 20 (two): both are read to
            // the finer, as a named point's label reads its pair.
            await type('x', '0.1234');
            got = await ask('y');
            check(`...both coordinates read to one precision, as a point's label: −3.985 and 1.247, not −3.98 and 1.25 (${got})`, got === '−3.985 | 1.247');
            await type('x', '1');
            await type('y', '5');
            got = await cells();
            check(`y = 5 gives every x each curve reaches it: −3, 3 and 2 (${got})`, got === 'y: −3 | 3; x: −3, 3 | 2');
            got = await heads();
            check(`...named x at y = 5, under y at x = 1, so the letters are not read crossed (${got})`, got === 'y at x = 1 | x at y = 5');
            // A dot the readouts put on a curve is reached for as a key point
            // is: the mouse near it names it as its row does, at the value
            // typed, not the cursor's own readout beside it (4.965 for x = 5),
            // and a click pins it until the value it answers changes.
            const lineDot = await page.evaluate(`(() => {
                const r = [...document.querySelectorAll('#g g.vb-readouts circle')].map(c => c.getBoundingClientRect()).map(b => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 }));
                const atX = r.filter(p => r.some(q => q !== p && Math.abs(q.x - p.x) < 0.5));
                const top = atX.sort((a, b) => a.y - b.y)[0];
                return top ? { x: Math.round(top.x) + 3, y: Math.round(top.y) - 2 } : null;
            })()`);
            const label = `[...document.querySelectorAll('.vb-keypoint-label')].filter(l => !l.hidden).map(l => l.textContent)`;
            await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: lineDot.x, y: lineDot.y }); await sleep(100);
            const hovered = { named: await page.evaluate(label), snapped: await page.evaluate(`!!document.querySelector('#g .vb-kp-snapped, #g.vb-kp-snapped')`) };
            check(`the mouse beside the dot on 2x + 1 names it as its row: y at x = 1, (1, 3), and the cursor's own readout steps aside (${JSON.stringify(hovered)})`,
                hovered.named.length === 1 && hovered.named[0] === 'y at x = 1(1, 3)' && hovered.snapped);
            for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: lineDot.x, y: lineDot.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
            await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }); await sleep(100);
            const pinnedDot = await page.evaluate(`[...document.querySelectorAll('.vb-keypoint-label.is-pinned')].filter(l => !l.hidden).map(l => l.textContent)`);
            check(`...a click pins it (${JSON.stringify(pinnedDot)})`, pinnedDot.length === 1 && pinnedDot[0] === 'y at x = 1(1, 3)');
            // y = 3 puts "x at y = 3" on the same spot; once x moves on, that
            // dot is still there, and the pin, made for x, goes all the same.
            await type('y', '3');
            await type('x', '2');
            const movedOn = await page.evaluate(`[...document.querySelectorAll('.vb-keypoint-label.is-pinned')].filter(l => !l.hidden).map(l => l.textContent)`);
            check(`...and another x lets the pin go with the dot it named, though x at y = 3 stands on its spot (${JSON.stringify(movedOn)})`, movedOn.length === 0);
            await type('y', '5');
            // A Values dot a few pixels off a key point is drawn while the
            // crowd thins the key points: the mouse on it names it, never the
            // y-intercept beside it.
            await type('x', '0.05');
            const nearIntercept = await page.evaluate(`(() => {
                const r = [...document.querySelectorAll('#g g.vb-readouts circle')].map(c => c.getBoundingClientRect()).map(b => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 }));
                const atX = r.filter(p => r.some(q => q !== p && Math.abs(q.x - p.x) < 0.5));
                return atX.sort((a, b) => a.y - b.y)[0];
            })()`);
            await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: nearIntercept.x, y: nearIntercept.y }); await sleep(100);
            const hoveredNear = await page.evaluate(label);
            check(`the mouse on the dot at x = 0.05, beside the line's y-intercept, names the dot (${JSON.stringify(hoveredNear)})`,
                hoveredNear.length === 1 && hoveredNear[0].startsWith('y at x = 0.05'));
            await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }); await sleep(100);
            await type('x', '1');
            // The arrow keys reach them too, left to right with the key points,
            // one stop per spot: read off the live region a full round.
            await page.evaluate(`document.getElementById('g').focus()`);
            const heard = [];
            for (let i = 0; i < 24; i++) {
                for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
                await sleep(40);
                const said = await page.evaluate(`[...document.querySelectorAll('.sr-only[aria-live]')].map(l => l.textContent).find(t => /\\)$/.test(t)) ?? ''`);
                if (heard.length && said === heard[0]) break;
                heard.push(said);
            }
            const xsHeard = heard.map(s => Number(s.slice(s.lastIndexOf('(') + 1).split(',')[0].replace('−', '-')));
            const spots = heard.map(s => s.slice(s.lastIndexOf('(')));
            check(`...the arrow keys step to them, left to right, one stop per spot (${heard.join('; ')})`,
                heard.some(s => s.startsWith('y at x = 1 ')) && heard.some(s => s.startsWith('x at y = 5 '))
                && xsHeard.every((v, i) => i === 0 || v >= xsHeard[i - 1]) && new Set(spots).size === spots.length);
            await page.evaluate(`document.activeElement.blur()`);
            const tick = (name) => q(`[...k.querySelectorAll('label')].find(l => l.textContent.trim() === '${name}').querySelector('input').click();`).then(() => sleep(150));
            await tick('Slope');
            check(`the slope draws a tangent on the parabola, none over the line that is its own tangent (${await marks('line.vb-readout-tangent')})`,
                await marks('line.vb-readout-tangent') === 1);
            await tick('Area');
            got = await q(`return k.querySelector('[data-readout="from"]').closest('tbody').querySelectorAll('tr[data-ask]').length;`);
            check(`...Area adds its two bounds over the two rows they answer (${got} rows)`, got === 2);
            await type('from', '-2'); await type('to', '2');
            got = await cells();
            check(`from −2 to 2 the integral is −10.67 and the area 10.67 under the parabola, 4 and 8.5 under the line, a row each (${got})`,
                got === 'y: −3 | 3; slope: 2 | 2; x: −3, 3 | 2; integral: −10.67 | 4; area: 10.67 | 8.5');
            got = await heads();
            check(`...each row named with its question: the slope the tangent's, integral and area with their bounds (${got})`,
                got === 'y at x = 1 | Slope of the tangent at x = 1 | x at y = 5 | Integral from −2 to 2 | Area from −2 to 2');
            got = await seen();
            check(`...and on screen, the slope's shorter, the line showing the tangent (${got})`,
                got === 'y at x = 1 | Slope at x = 1 | x at y = 5 | Integral from −2 to 2 | Area from −2 to 2');
            got = await q(`return k.querySelector('table').nextElementSibling?.textContent ?? '';`);
            check(`...and where the two part ways, one line says how each counts the parts below the axis (${got})`, got === 'Parts below the x-axis count as negative in the integral and as positive in the area.');
            check(`...its sides drawn from the axis to the curve, no guide across the plot there (guides ${await marks('line.vb-keypoint-guide')}, sides ${await marks('line.vb-readout-edge')})`,
                await marks('line.vb-keypoint-guide') === 2 && await marks('line.vb-readout-edge') === 4);
            check('...each area hatched in its own pattern', await marks('path.vb-readout-area') === 2 && await marks('pattern') === 2);
            await type('y', '-5');
            got = await ask('x');
            check(`a level a curve never reaches is said in words, with where it was looked for, never as "no solution": the parabola at −5 (${got})`,
                got === 'none found from −256 to 256 | −3');
            // "−" is on the way to −0.5: nothing is called wrong while the typing goes on.
            // `inPlace`: the message stands in the box's own group, right under
            // its row, in place of the answers it cannot give.
            const verdict = (field) => q(`const e = k.querySelector('[data-readout="${field}"]'); const m = document.getElementById(e.getAttribute('aria-describedby') ?? ''); const row = e.closest('tr'); return { invalid: e.getAttribute('aria-invalid'), message: m?.textContent ?? null, alert: m?.getAttribute('role') ?? null, inPlace: !!m && !!row.nextElementSibling?.contains(m) && row.parentElement.querySelectorAll('tr[data-ask]').length === 0 };`);
            const layout = () => q(`return k.querySelector('table').dataset.layout + '/' + k.querySelectorAll('tbody[data-group="x"] tr').length;`);
            const yAnswered = await yBoxTop(), layoutBefore = await layout();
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
            check(`...but once the typing rests, a box that holds no number is marked, and the alert right under it quotes it (${JSON.stringify(wrong)})`,
                wrong.invalid === 'true' && wrong.alert === 'alert' && wrong.inPlace && wrong.message?.startsWith('“abc”'));
            got = await yBoxTop();
            const layoutWrong = await layout();
            check(`...and no empty rows under it: the group is its box and the message, the y box comes up, the columns stay (${yAnswered} -> ${got}; ${layoutBefore} -> ${layoutWrong})`,
                got < yAnswered && layoutWrong === `${layoutBefore.split('/')[0]}/2`);
            // A redraw mid-word (a new width, the theme) builds the panel anew:
            // the typing carries over, so the box is still not marked at once.
            // Some browsers (the CI runner's Chrome) blur a focused box as the
            // page takes it away; this page is made to, so the check holds
            // wherever it runs.
            await page.evaluate(`(() => { const replace = Element.prototype.replaceWith; window.__unblur = () => { Element.prototype.replaceWith = replace; };
                Element.prototype.replaceWith = function (...nodes) { const a = document.activeElement; if (a && this.contains(a)) { a.dispatchEvent(new FocusEvent('blur')); a.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); } return replace.apply(this, nodes); }; })()`);
            await q(`k.querySelector('[data-readout="x"]').focus();`);
            await type('x', 'pi/');
            await page.evaluate('window.__redraw()'); await sleep(150);
            await page.evaluate('window.__unblur()');
            const midWord = await verdict('x');
            await rest();
            const restedAgain = await verdict('x');
            check(`...a redraw mid-word marks nothing at once, even where the old box is blurred on its way out; only once the typing rests (${JSON.stringify(midWord)} -> ${restedAgain.invalid})`,
                midWord.invalid === null && midWord.message === null && restedAgain.invalid === 'true');
            await type('x', '1'); await type('to', 'q');
            await q(`k.querySelector('[data-readout="to"]').dispatchEvent(new FocusEvent('focusout', { bubbles: true }));`); await sleep(150);
            const wrongTo = { ...await verdict('to'), x: await q(`return k.querySelector('[data-readout="x"]').getAttribute('aria-describedby');`) };
            check(`...leaving a bad area bound says so at once, right under its row, and the good x box points at none (${JSON.stringify(wrongTo)})`,
                wrongTo.message?.startsWith('“q”') && wrongTo.inPlace && wrongTo.x === null);
            await type('x', '2');
            check('...and typing in another box leaves it marked', (await verdict('to')).invalid === 'true');
            // Two groups wrong at once: each says so in its own place, each box
            // pointing at its own message, and each group just its box row and
            // its message, no empty rows kept for the answers.
            await type('y', 'zz'); await rest();
            await page.evaluate('window.__clock()');
            const both = {
                y: await verdict('y'), to: await verdict('to'),
                alerts: await q(`return k.querySelectorAll('[role="alert"]').length;`),
                ids: await q(`return ['y', 'to'].map(f => k.querySelector('[data-readout="' + f + '"]').getAttribute('aria-describedby')).join();`),
                rows: await q(`return ['y', 'to'].map(f => k.querySelector('[data-readout="' + f + '"]').closest('tbody').querySelectorAll('tr').length).join();`),
            };
            check(`...two groups wrong at once give two messages, each under its own row and named by its own box, no blank rows (${JSON.stringify(both)})`,
                both.y.message?.startsWith('“zz”') && both.y.inPlace && both.to.message?.startsWith('“q”') && both.to.inPlace
                && both.alerts === 2 && new Set(both.ids.split(',')).size === 2 && both.rows === '2,2');
            // max(0, x) lies on 0 from the window's left edge to 0: a dot where
            // it leaves the level, none where the window only cuts it.
            await open('#' + encodeURIComponent('{"data":[{"fn":"max(0,x)"}],"xAxis":{"domain":[-4,4]}}'));
            await q(`k.querySelector('[data-readout="values"]').click();`); await sleep(150);
            await type('y', '0');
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
            // below the axis, no line about how the two count such parts. Area
            // is remembered ticked from above.
            const areaOn = await q(`return [...k.querySelectorAll('label')].find(l => l.textContent.trim() === 'Area').querySelector('input').checked;`);
            if (!areaOn) await tick('Area');
            await type('from', '3'); await type('to', '1');
            const reversed = { integral: await ask('integral'), area: await ask('area'), note: await q(`return k.querySelector('table').nextElementSibling?.textContent ?? '';`) };
            check(`max(0, x) from 3 to 1: integral −4, area 4, and no line about parts below the axis, as there are none (${JSON.stringify(reversed)})`,
                reversed.integral === '−4' && reversed.area === '4' && !/below the x-axis/.test(reversed.note));
            await page.evaluate('window.__dispose()'); await sleep(100);
            check('disposed, the graph keeps none of the readouts\' marks', await page.evaluate(`document.querySelectorAll('#g g.vb-readouts').length`) === 0);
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
               export const useTranslation = () => ({ t });`,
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
    const content = ['src/components/visuals/VisualBlock.tsx', 'src/components/ui/PlayOverlay.tsx', 'src/components/visuals/ScrollMeter.tsx', 'src/components/visuals/renderAnimation.ts', 'src/components/ui/vocabulary.ts']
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
        createRoot(document.getElementById('root')!).render(React.createElement(VisualBlock as never, {
            kind: 'animation', language: 'animation', code: ${JSON.stringify(WIDE)},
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
            const paper = getComputedStyle(st).backgroundColor, thumb = getComputedStyle(t).backgroundColor;
            let op = 1; for (let e = t; e; e = e.parentElement) op *= +getComputedStyle(e).opacity;
            return { shown: mr.width > 0 && mr.height > 0 && getComputedStyle(m).visibility !== 'hidden',
                ownHidden: getComputedStyle(st).scrollbarWidth === 'none', inStage: st.contains(m), pointer: getComputedStyle(m).pointerEvents, opacity: +op.toFixed(2), contrast: ratio(thumb, paper), onTrack: ratio(thumb, getComputedStyle(m).backgroundColor), colours: [paper, thumb, getComputedStyle(m).backgroundColor].join(" | "),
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
    } catch (err) {
        check('the held wide drawing ran', false, err.message.split('\n')[0]);
    } finally {
        await page.close();
        server.close();
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
