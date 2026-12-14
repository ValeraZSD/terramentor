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
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
            + '<style>body{margin:0}p{margin:16px;height:300px;background:#eef}#g{margin:16px}</style>'
            // The marks let the pointer through to the graph, as the app's own stylesheet says.
            + `<style>${passThrough}</style>`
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
            await key('ArrowRight', 39);
            await key('Enter', 13);
            const pinSaid = await page.evaluate(said);
            pinned = await page.evaluate(pins);
            check(`Enter on a point reached by the arrows pins it and says so (${onGraph}; ${pinSaid}; ${JSON.stringify(pinned)})`,
                onGraph === 'g' && /^Pinned: /.test(pinSaid ?? '') && pinned.length === 1);
            await key('Enter', 13);
            const unpinSaid = await page.evaluate(said);
            check(`...and Enter again lets it go (${unpinSaid})`, /^Unpinned: /.test(unpinSaid ?? '') && (await page.evaluate(pins)).length === 0);

            // ---- 3. the key and its readouts (PlotReadoutPanel), in the same phone-wide block ----
            section('the key under the graph and its readouts, at 358px');
            await open('#' + encodeURIComponent('{"data":[{"fn":"x^2 - 4"},{"fn":"2x + 1"}],"xAxis":{"domain":[-4,4]}}'));
            // No stylesheet is bundled here: the table gets the rules the
            // side-by-side or stacked choice depends on (the cells' padding, no
            // wrapping, a heading's question set under its letter, small print).
            await page.evaluate(`document.head.insertAdjacentHTML('beforeend', '<style>.vb-plot-key :is(td, th) { padding: 0 12px; white-space: nowrap } .vb-plot-key .inline-flex { display: inline-flex } .vb-plot-key .flex-col { flex-direction: column } .vb-plot-key .flex-wrap { flex-wrap: wrap } .vb-plot-key .gap-x-1 { column-gap: 4px } .vb-plot-key .text-xs { font-size: 12px }</style>')`);
            const q =(js) => page.evaluate(`(() => { const k = document.querySelector('.vb-plot-key'); ${js} })()`);
            const type = async (field, text) => {
                await q(`const e = k.querySelector('[data-readout="${field}"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${JSON.stringify(text)}); e.dispatchEvent(new Event('input', { bubbles: true }));`);
                await sleep(150);
            };
            // A cell's number alone; the integral under an area is read on its own.
            const cells = () => q(`return [...k.querySelectorAll('tbody td')].map(c => { const d = c.cloneNode(true); d.querySelectorAll('[data-readout="integral"]').forEach(e => e.remove()); return d.textContent.trim().replace(/\\s+/g, ' '); }).join(' | ');`);
            // Words as read, one space between pieces however they are laid out.
            const words = `const words = (e) => { const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); const out = []; while (w.nextNode()) { const s = w.currentNode.textContent.trim(); if (s) out.push(s); } return out.join(' ').replace(/\\s+/g, ' '); };`;
            // The column headings side by side; stacked, the first curve's question lines.
            const heads = () => q(`${words} const t = k.querySelector('table'); return [...(t.dataset.layout === 'stacked' ? t.querySelector('tbody').querySelectorAll('th[scope="row"]') : t.querySelectorAll('thead th:not(.sr-only)'))].map(words).join(' | ');`);
            const marks = (what) => page.evaluate(`document.querySelectorAll('#g g.vb-readouts ${what}').length`);
            const atRest = await q(`return { items: k.querySelectorAll('li').length, open: k.querySelector('[data-readout="values"]')?.getAttribute('aria-expanded'), fields: k.querySelectorAll('input').length };`);
            check(`at rest: the key names both curves and one closed Values button, no fields (${JSON.stringify(atRest)})`,
                atRest.items === 2 && atRest.open === 'false' && atRest.fields === 0);
            await q(`k.querySelector('[data-readout="values"]').click();`); await sleep(150);
            const opened = await q(`return { open: k.querySelector('[data-readout="values"]').getAttribute('aria-expanded'), focus: document.activeElement?.dataset?.readout };`);
            check(`Values opens the boxes and puts the typing in x (${JSON.stringify(opened)})`, opened.open === 'true' && opened.focus === 'x');
            await type('x', '1');
            let got = await cells();
            check(`x = 1 gives y on each curve: −3 and 3 (${got})`, got === '−3 | 3');
            check('...with a dot on each curve', await marks('circle') === 2);
            got = await heads();
            check(`...under a heading that says the question: y at x = 1 (${got})`, got === 'y at x = 1');
            // x spans 8 (three decimals), y about 20 (two): both are read to
            // the finer, as a named point's label reads its pair.
            await type('x', '0.1234');
            got = await cells();
            check(`...both coordinates read to one precision, as a point's label: −3.985 and 1.247, not −3.98 and 1.25 (${got})`, got === '−3.985 | 1.247');
            await type('x', '1');
            await type('y', '5');
            got = await cells();
            check(`y = 5 gives every x each curve reaches it: −3, 3 and 2 (${got})`, got === '−3 | −3, 3 | 3 | 2');
            got = await heads();
            check(`...headed x at y = 5, beside y at x = 1, so the letters are not read crossed (${got})`, got === 'y at x = 1 | x at y = 5');
            const tick = (name) => q(`[...k.querySelectorAll('label')].find(l => l.textContent.trim() === '${name}').querySelector('input').click();`).then(() => sleep(150));
            await tick('Slope');
            check(`the slope draws a tangent on the parabola, none over the line that is its own tangent (${await marks('line.vb-readout-tangent')})`,
                await marks('line.vb-readout-tangent') === 1);
            await tick('Area');
            await type('from', '-2'); await type('to', '2');
            got = await cells();
            check(`from −2 to 2 the integral is −10.67 and the area 10.67 under the parabola, 4 and 8.5 under the line, side by side (${got})`,
                got === '−3 | 2 | −3, 3 | −10.67 | 10.67 | 3 | 2 | 2 | 4 | 8.5');
            got = await heads();
            check(`...each column headed with its question: the slope the tangent's, integral and area with their bounds (${got})`,
                got === 'y at x = 1 | Slope of the tangent at x = 1 | x at y = 5 | Integral from −2 to 2 | Area from −2 to 2');
            got = await q(`return k.querySelector('table').nextElementSibling?.textContent ?? '';`);
            check(`...and where the two part ways, one line says how each counts the parts below the axis (${got})`, got === 'Parts below the x-axis count as negative in the integral and as positive in the area.');
            check(`...its sides drawn from the axis to the curve, no guide across the plot there (guides ${await marks('line.vb-keypoint-guide')}, sides ${await marks('line.vb-readout-edge')})`,
                await marks('line.vb-keypoint-guide') === 2 && await marks('line.vb-readout-edge') === 4);
            check('...each area hatched in its own pattern', await marks('path.vb-readout-area') === 2 && await marks('pattern') === 2);
            const layout = await q(`const t = k.querySelector('table'); return { layout: t.dataset.layout, overflow: Math.round(t.getBoundingClientRect().right - k.getBoundingClientRect().right) };`);
            check(`three columns do not fit beside the formulas at this width: each curve's numbers go under it, inside the block (${JSON.stringify(layout)})`,
                layout.layout === 'stacked' && layout.overflow <= 0);
            await type('y', '-5');
            got = await cells();
            check(`a level a curve never reaches is said in words, not a bare dash: the parabola has no solution at −5 (${got})`,
                got === '−3 | 2 | no solution | −10.67 | 10.67 | 3 | 2 | −3 | 4 | 8.5');
            await type('x', 'abc');
            const wrong = await q(`const e = k.querySelector('[data-readout="x"]'); const m = document.getElementById(e.getAttribute('aria-describedby') ?? ''); return { invalid: e.getAttribute('aria-invalid'), message: m?.textContent, underIt: !!m && e.closest('.flex-1')?.contains(m), red: e.className.includes('focus-visible:!ring-red-500') };`);
            check(`a box that holds no number is marked, stays red while typed in, and the message under it quotes what it holds (${JSON.stringify(wrong)})`,
                wrong.invalid === 'true' && wrong.red && wrong.underIt && wrong.message === '“abc” is not a number. Type one such as 2.5 or pi/2.');
            await type('x', '1'); await type('to', 'q');
            const wrongTo = await q(`const e = k.querySelector('[data-readout="to"]'); const m = document.getElementById(e.getAttribute('aria-describedby') ?? ''); return { message: m?.textContent, underIt: !!m && !!m.previousElementSibling?.contains(e), x: k.querySelector('[data-readout="x"]').getAttribute('aria-describedby') };`);
            check(`...a bad area bound gets its own message, right under the row it is typed in, and the good x box points at none (${JSON.stringify(wrongTo)})`,
                wrongTo.message === '“q” is not a number. Type one such as 2.5 or pi/2.' && wrongTo.underIt && wrongTo.x === null);
            await page.evaluate('window.__dispose()'); await sleep(100);
            check('disposed, the graph keeps none of the readouts\' marks', await page.evaluate(`document.querySelectorAll('#g g.vb-readouts').length`) === 0);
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
