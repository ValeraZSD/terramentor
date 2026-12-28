// tools/plot-scaling-gates.mjs — a chart is drawn where its data IS.
//
// Run:  node tools/plot-scaling-gates.mjs
//
// WHY. Three valid specs, none an error, each drawn wrongly:
//   - f/f₀ = 1 ± x on x ∈ [-0.3, 0.3] (a Doppler lesson) drew an EMPTY grid.
//     function-plot's default y window is x's span about zero, ±0.15, and both
//     lines sat at ≈1, above it;
//   - log₁₀(x) for x from 0.01 to 1000 ("five orders of magnitude") drew on a
//     linear axis: a wall against the y axis, then a flat line, the axis
//     running on to 1,100;
//   - pow(2, x) beside a constant 10 drew only the 10 — function-plot's default
//     graph cannot raise to a variable power and says nothing.
// And the validator that exists to catch an empty graph passed every one: the
// default graph draws a box per sample (`M x y v h`) and it read those numbers
// as x,y pairs. Pure halves here (no DOM, no model); the rendered half is
// photographed by temp/chart-audit (shoot.mjs).

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const scratch = mkdtempSync(join(tmpdir(), 'plot-scaling-gates-'));
// The registry's renderers are imported lazily and none is run here: they
// stay outside the bundle (renderPlot's panel brings React and KaTeX's CSS).
const noLazy = { name: 'no-lazy', setup(b) { b.onResolve({ filter: /.*/ }, a => (a.kind === 'dynamic-import' ? { path: a.path, external: true } : undefined)); } };
const load = async (name) => {
    const outfile = join(scratch, `${name}.mjs`);
    await esbuild.build({
        entryPoints: [fileURLToPath(new URL(`../src/components/visuals/${name}.ts`, import.meta.url))],
        bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent', plugins: [noLazy],
    });
    return import(pathToFileURL(outfile).href);
};
const { fitYDomain } = await load('plotDomain');
const { readCurve } = await load('validatePlot');
const { rewritePow, normalizePlotOptions } = await load('sanitizePlot');
const { planLogScales, applyLogScales } = await load('vegaScales');
const { functionPlotParts } = await load('functionPlotModule');
const { findKeyPoints, coordinateText } = await load('plotKeyPoints');
const { formulaTex } = await load('plotFormula');
const { valueAt, xsAt, slopeAt, onTurn, areaBetween, areaUnder, readTyped, coordinateValue, measureValue, wholeValue, keyCurves, keyPoints, shortOf, shortValue, tooLarge } = await load('plotReadouts');
const { niceStep, stepFrom, dragValue, startX, startY, startSpan, dipsBelow, asksLevel } = await load('plotReadoutSteps');
const { labelledTicks, tickGaps, tickText } = await load('axisLabels');
const { isQuestionSurface } = await load('registry');
rmSync(scratch, { recursive: true, force: true });

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    if (ok) { pass++; console.log(`  ok    ${name}`); }
    else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};
const section = (name) => console.log(`\n${name}`);

// A stand-in for function-plot's evaluator: its grammar is JS's with ^ for power.
const FNS = ['sin', 'cos', 'tan', 'exp', 'log', 'sqrt', 'abs', 'max', 'min'];
const evaluate = (d, prop, vars) => {
    const body = String(d[prop]).replace(/\^/g, '**');
    const f = new Function(...FNS, ...Object.keys(vars), `return (${body});`);
    return f(...FNS.map(n => Math[n]), ...Object.values(vars));
};
// function-plot's own default y window (chart.js computeYScale): x's span,
// scaled by the drawing area's shape, centred on zero. The pre-fix behaviour.
const functionPlotDefault = (x, aspect) => [-(x[1] - x[0]) * aspect / 2, (x[1] - x[0]) * aspect / 2];
const within = (d, lo, hi) => d[0] <= lo && d[1] >= hi;

section('axis labels — when there is no room for all of them')
{
    // The ticks d3 gives a log axis: 1–9 times every power of ten in view.
    const logTicks = (lo, hi, px) => {
        const out = [];
        for (let p = -20; p <= 20; p++) for (let m = 1; m <= 9; m++) { const v = Number(`${m}e${p}`); if (v >= lo && v <= hi) out.push({ value: v, at: px * Math.log10(v / lo) / Math.log10(hi / lo) }); }
        return out;
    };
    const shown = (ticks, room) => { const kept = labelledTicks(ticks, room); return ticks.filter((_, i) => kept[i]).map(p => p.value); };
    const wide = shown(logTicks(1, 1000, 500), 26);
    check('a log axis from 1 to 1000 writes its powers of ten, with 2 and 5 between', wide.join() === '1,2,5,10,20,50,100,200,500,1000', wide.join());
    const panned = shown(logTicks(1.5, 1500, 500), 26);
    check('...and keeps the same numbers when 1 leaves the view', panned.join() === '2,5,10,20,50,100,200,500,1000', panned.join());
    const far = shown(logTicks(1e-14, 1, 320), 40), one = shown(logTicks(1, 10, 150), 26);
    check('...every second power where even those are too close; 1, 2, 5, 10 in a single one', far.join() === '1e-14,1e-12,1e-10,1e-8,0.000001,0.0001,0.01,1' && one.join() === '1,2,5,10', `${far} | ${one}`);
    const sparse = shown([-20, -15, -10, -5, 0, 5, 10, 15, 20, 25, 30].map(p => ({ value: 10 ** p, at: (p + 25) * 4.6 })), 26);
    check('...and where the ticks come every five powers, every second of them, never only 1 and 10³⁰', sparse.map(v => Math.round(Math.log10(v))).join() === '-20,-10,0,10,20,30', sparse.join());
    const texts = [[1e-25, '1e-25'], [1e35, '100000000000Y'], [1e15, '1P'], [-2e9, '−2G'], [0.00005, '0.00005'], [-0.5, '-0.5'], [10000, '10k'], [0, '0'], [0.0001, '0.0001']].map(([v, s]) => tickText(v, s));
    check('a tick too long or too small to read is a power of ten, the rest as they were', texts.join(' ') === '10⁻²⁵ 10³⁵ 10¹⁵ −2×10⁹ 5×10⁻⁵ −0.5 10k 0 0.0001', texts.join(' '));
    const even = lo => shown(Array.from({ length: 11 }, (_, i) => ({ value: lo + i, at: i * 12 })), 26);
    const inside = [shown(logTicks(2, 9, 298), 26), shown(logTicks(20, 90, 298), 26), shown(logTicks(3, 9, 120), 26)];
    check('a log axis inside one power of ten writes every nth digit, never only 2 and 5', inside.map(v => v.join()).join(' | ') === '2,4,6,8 | 20,40,60,80 | 3,6,9', inside.join(' | '));
    check('a tick has the decimal mark the coordinates have', [[1.125, '1.125'], [-0.5, '-0.5'], [-1.2e-5, '-0.000012'], [3, '3']].map(([v, s]) => tickText(v, s, ',')).join(' ') === '1,125 −0,5 −1,2×10⁻⁵ 3');
    check('two ticks that differ never read the same', [[1e9, 1e9 + 2, 1e9 + 4], [1e9 + 0.001, 1e9 + 0.002, 1e9 + 0.003]].every(ts => new Set(ts.map(v => tickText(v, String(v)))).size === 3));
    check('...and rounding in a tick never shows: 3 × 10⁻⁵ is not 3.0000000000000004 × 10⁻⁵', tickText(3 * 1e-5, '') === '3×10⁻⁵' && tickText(0.7e-5 * 3, '') === '2.1×10⁻⁵', tickText(3 * 1e-5, ''));
    const told = ts => ts.map((v, i) => tickText(v, '', '.', tickGaps(ts)[i])).join(' ');
    const close = told([1e9, 1e9 + 1e-6, 1e9 + 2e-6]), small = told([1, 2, 3, 4, 5, 6, 7].map(k => k * 1e-5)), afar = told([1e-20, 1e-15, 1e-10, 1e10, 1e15]);
    check('...with the digits their distance needs, and no more', close === '10⁹ 1.000000000000001×10⁹ 1.000000000000002×10⁹' && small === '10⁻⁵ 2×10⁻⁵ 3×10⁻⁵ 4×10⁻⁵ 5×10⁻⁵ 6×10⁻⁵ 7×10⁻⁵' && afar === '10⁻²⁰ 10⁻¹⁵ 10⁻¹⁰ 10¹⁰ 10¹⁵', `${close} | ${small} | ${afar}`);
    const millions = [[1e6, '1M'], [1000001, '1M'], [-1234567, '−1.23457M'], [2.5e6, '2.5M'], [999999999, '1G']].map(([v, s]) => tickText(v, s)).join(' ');
    check('...and in the millions too, where the library writes 1M for 1,000,001', millions === '1M 1.000001M −1.234567M 2.5M 999.999999M', millions);
    check('an even axis counts from 0, in view or not', even(-4).join() === '-3,0,3,6' && even(1).join() === '3,6,9', `${even(-4)} | ${even(1)}`);
}

section('plot — a y range the spec did not give is fitted to the curves');
{
    const doppler = { data: [{ fn: '1 + x' }, { fn: '1 - x' }], xAxis: { domain: [-0.3, 0.3] } };
    const before = functionPlotDefault([-0.3, 0.3], 0.55);
    check('control: the pre-fix window misses both lines entirely', before[1] < 0.7, JSON.stringify(before));
    const y = fitYDomain(doppler, evaluate, 0.55);
    check('the Doppler lines (0.7…1.3) are inside the fitted window', y && within(y, 0.7, 1.3), JSON.stringify(y));
    check('…and fill it: zero is not dragged in under a curve that never nears it', y && y[0] > 0.5, JSON.stringify(y));

    const decay = fitYDomain({ data: [{ fn: '10*exp(-x*log(2)/5730)' }], xAxis: { domain: [0, 20000] } }, evaluate);
    check('a decay keeps zero on the axis and is not padded below it', decay && decay[0] === 0 && decay[1] >= 10, JSON.stringify(decay));

    const parabola = fitYDomain({ data: [{ fn: 'x^2-4' }, { fn: '2*x+1' }], xAxis: { domain: [-4, 4] } }, evaluate);
    check('a parabola keeps its vertex (-4) and both ends (12)', parabola && within(parabola, -4, 12), JSON.stringify(parabola));

    check('an explicit y domain is the author\'s and is left alone',
        fitYDomain({ data: [{ fn: 'x' }], yAxis: { domain: [0, 3] } }, evaluate) === null);

    const spiky = fitYDomain({ data: [{ fn: '1/x' }, { fn: 'x^3' }], xAxis: { domain: [-3, 3] } }, evaluate);
    check('an asymptote\'s spike does not set the range; x³ over [-3, 3] does', spiky && within(spiky, -27, 27) && spiky[1] < 40, JSON.stringify(spiky));
    const alone = fitYDomain({ data: [{ fn: '1/x' }], xAxis: { domain: [-3, 3] } }, evaluate);
    check('1/x alone is not fitted to its ±133 spike', alone && alone[1] < 20, JSON.stringify(alone));

    const noX = fitYDomain({ data: [{ fn: 'sin(x)' }] }, evaluate);
    check('no x domain: fitted over function-plot\'s own default window', noX && within(noX, -1, 1) && noX[1] < 1.2, JSON.stringify(noX));

    const circle = fitYDomain({ data: [{ fnType: 'parametric', x: '3*cos(t)', y: '3*sin(t)+5' }], xAxis: { domain: [-4, 4] } }, evaluate, 1);
    check('a circle keeps equal units on both axes (y span = x span × aspect)',
        circle && Math.abs((circle[1] - circle[0]) - 8) < 1e-9, JSON.stringify(circle));
    const squeezed = fitYDomain({ data: [{ fnType: 'parametric', x: '3*cos(t)', y: '3*sin(t)+5' }], xAxis: { domain: [-4, 4] } }, evaluate, 0.5);
    check('…and grows past that only when the shape would not fit', squeezed && within(squeezed, 2, 8), JSON.stringify(squeezed));
    const wide = fitYDomain({ data: [{ fnType: 'parametric', x: '3*cos(t)', y: '3*sin(t)+5' }], xAxis: { domain: [-8, 8] } }, evaluate, 0.5);
    check('…centred on the shape, not on zero', wide && Math.abs((wide[0] + wide[1]) / 2 - 5) < 1e-6 && Math.abs((wide[1] - wide[0]) - 8) < 1e-9, JSON.stringify(wide));

    const flat = fitYDomain({ data: [{ fn: '10' }], xAxis: { domain: [0, 5] } }, evaluate);
    check('a constant gets a window about itself, not a zero-height one', flat && flat[0] < 10 && flat[1] > 10, JSON.stringify(flat));
    check('an unevaluable expression gives no fit (the validator reports it)',
        fitYDomain({ data: [{ fn: 'nosuch(x)' }], xAxis: { domain: [0, 1] } }, evaluate) === null);
}

section('plot validator — reads the default graph\'s boxes');
{
    // The exact path function-plot drew for the Doppler lines, clamped above the top edge.
    const d = ' M 0.25 -1 v 1 M 0.75 -1 v 1 M 1.25 -1 v 1 M 1.75 -1 v 1';
    const oldYs = (d.match(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?|NaN/gi) ?? []).filter((_, i) => i % 2 === 1).map(Number);
    check('control: the old pair-reading parser saw nothing off the canvas', oldYs.every(y => y >= -0.05 * 344), JSON.stringify(oldYs));
    const c = readCurve(d);
    check('every box starts above the canvas', c.boxes && c.boxes.length === 4 && c.boxes.every(y => y < -0.5), JSON.stringify(c.boxes));
    check('a box\'s height is a relative step, not a coordinate', JSON.stringify(c.ys) === '[-1,0,-1,0,-1,0,-1,0]', JSON.stringify(c.ys));
    const poly = readCurve('M0,10L5,20L10,30');
    check('a polyline reads as its points and has no boxes', JSON.stringify(poly.ys) === '[10,20,30]' && poly.boxes === null, JSON.stringify(poly));
    check('a relative line accumulates', JSON.stringify(readCurve('M0,10l5,5l5,5').ys) === '[10,15,20]');
    check('NaN in a path is reported', readCurve('M0,NaNL5,3').hasNaN === true);
}

section('plot sanitizer — the words function-plot does not know');
{
    check('pow(2,x) → a power', rewritePow('pow(2,x)') === '((2)^(x))');
    check('nested arguments with their own commas', rewritePow('0.002*pow(max(x,1), 0.5)') === '0.002*((max(x,1))^(0.5))', rewritePow('0.002*pow(max(x,1), 0.5)'));
    check('two in one expression', rewritePow('pow(x,2)+pow(x,3)') === '((x)^(2))+((x)^(3))');
    check('an unclosed pow is left for the repair loop', rewritePow('pow(x,2') === 'pow(x,2');
    const timed = normalizePlotOptions({ data: [{ fn: 'exp(-t)*sin(2*t)' }, { fnType: 'parametric', x: 'cos(t)', y: 'sin(t)' }] }).data;
    check('a curve written in t is drawn over x, and a parametric one keeps its t', timed[0].fn === 'exp(-x)*sin(2*x)' && timed[1].x === 'cos(t)');
    const o = normalizePlotOptions({ data: [{ fn: 'x', min: 0, max: 0.2 }], xAxis: { domain: [0, 1], title: 'Strain' } });
    check('an axis "title" becomes the "label" function-plot draws', o.xAxis.label === 'Strain' && !('title' in o.xAxis));
    check('a piece\'s min/max becomes its "range"', JSON.stringify(o.data[0].range) === '[0,0.2]' && !('min' in o.data[0]));
}

section('vega — a log axis when the data spans decades and the linear one squashes it');
{
    const seq = (start, stop, step, f) => {
        const rows = [];
        for (let x = start; x < stop; x += step) rows.push({ x, y: f(x) });
        return rows;
    };
    const spec = (mark = 'line') => ({
        mark, data: { sequence: { start: 0.01, stop: 1001, step: 1, as: 'x' } },
        transform: [{ calculate: 'log(datum.x)/log(10)', as: 'y' }],
        encoding: { x: { field: 'x', type: 'quantitative' }, y: { field: 'y', type: 'quantitative' } },
    });
    const log10 = seq(0.01, 1001, 1, Math.log10);
    const plan = planLogScales(spec(), log10);
    check('log₁₀ over 0.01…1000: x goes log, y (−2…3) does not', plan.x && !plan.y, JSON.stringify(plan));
    check('y = 2x over 1…1000 spans three decades and stays linear',
        JSON.stringify(planLogScales(spec(), seq(1, 1001, 5, x => 2 * x))) === '{"x":false,"y":false}');
    check('the 2ˣ hockey stick stays linear — its shape is the lesson',
        JSON.stringify(planLogScales(spec(), seq(0, 20.1, 0.5, x => 2 ** x))) === '{"x":false,"y":false}');
    check('1/x over 0.01…100 goes log-log',
        JSON.stringify(planLogScales(spec(), seq(0.01, 100, 0.5, x => 1 / x))) === '{"x":true,"y":true}');
    check('an area keeps a linear y (it is filled down to zero)', planLogScales(spec('area'), seq(0.01, 100, 0.5, x => 1 / x)).y === false);
    const chose = spec(); chose.encoding.x.scale = { type: 'linear' };
    check('an x scale the author chose is left alone', planLogScales(chose, log10).x === false);
    check('a bar chart is never re-scaled', planLogScales(spec('bar'), log10).x === false);

    const out = applyLogScales(spec(), plan, { x: [0.01, 1000.01], y: [-2, 3] });
    check('the axis ends at the data, not the next decade', JSON.stringify(out.encoding.x.scale) === '{"type":"log","domain":[0.01,1000.01],"nice":false}', JSON.stringify(out.encoding.x.scale));
    check('one tick per decade (5 decades → 5)', out.encoding.x.axis?.tickCount === 5, JSON.stringify(out.encoding.x.axis));
    check('the sequence is re-sampled geometrically, still computed', out.data.sequence?.as === '__logIndex'
        && /pow\(/.test(out.transform[0].calculate) && out.transform[0].as === 'x' && out.transform[1].as === 'y', JSON.stringify(out.transform));
    check('the spec handed in is not mutated', spec().encoding.x.scale === undefined);
}

// v1.3.0 drew NO function graph at all: function-plot is CommonJS with
// `exports.default = fn`, the production bundle handed `import()` back
// `{ default: exports }`, and `const { default: functionPlot }` was an object
// ("u is not a function", measured by running the shipped chunk in Edge).
// The evaluator rides the same way: read off the OUTER object it existed only
// while a bundler copied the named exports up beside `default` (rolldown's
// interop does, Vite's dev pre-bundle hands back `{ default: exports }` alone),
// and without it the y range fit gave up silently and the graph drew in
// function-plot's default window. Both parts come from the namespace that holds
// the draw function, and these cases use the REAL package's exports.
section('function-plot loads whichever module shape the bundler gives');
{
    const real = require('function-plot');
    const draw = real.default, evaluate = real.EvalBuiltIn;
    check('control: the installed package has a draw function and an evaluator',
        typeof draw === 'function' && typeof evaluate === 'function');
    const shapes = {
        '{ default: fn, EvalBuiltIn } (an ESM namespace)': { default: draw, EvalBuiltIn: evaluate },
        '{ default: exports } (Vite dev; the draw half is what v1.3.0 shipped)': { default: real },
        '{ default: exports, ...exports } (rolldown\'s production interop)': { ...real, default: real },
    };
    for (const [label, mod] of Object.entries(shapes)) {
        let parts = null, threw = '';
        try { parts = functionPlotParts(mod); } catch (e) { threw = String(e.message); }
        check(`${label} gives the draw function`, parts?.functionPlot === draw, threw);
        check(`${label} gives the evaluator from the same place`, parts?.EvalBuiltIn === evaluate, threw);
    }
    let threw = '';
    try { functionPlotParts({ default: {} }); } catch (e) { threw = String(e.message); }
    check('a module with no draw function says so instead of "is not a function"', /did not load/.test(threw), threw);
    threw = '';
    try { functionPlotParts({ default: draw }); } catch (e) { threw = String(e.message); }
    check('a module with no evaluator says so instead of drawing in the wrong window', /evaluator/.test(threw), threw);

    // Comments blanked first: a rule that a sentence ABOUT the fix satisfies is no rule.
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/components/visuals/renderPlot.ts', import.meta.url), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    check('renderPlot takes both parts through functionPlotParts', /functionPlotParts\s*[<(]/.test(src));
    check('renderPlot reads nothing straight off the import (`mod.default`, `mod.EvalBuiltIn`)',
        !/\bmod\.(default|EvalBuiltIn)\b/.test(src.replace(/typeof mod\.\w+/g, '')));
}

section('plot — the points a graph is read for are computed, not read off the cursor');
{
    // The lesson that asked for this: 2^x meets 10 at log2(10). A cursor tip
    // stopped near it said (3.322, 9.998); the point is (3.3219…, 10).
    const at = (pts, kind) => pts.filter(p => p.kinds.includes(kind));
    const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
    // The evaluator the graph itself draws with, not the stand-in above.
    const evaluate = require('function-plot').EvalBuiltIn;
    const exp = findKeyPoints([{ fn: '2^x' }, { fn: '10' }], [0, 5], evaluate);
    const cross = at(exp, 'intersection');
    check('2^x and 10 cross once, at (log2 10, 10) to 1e-9', cross.length === 1 && near(cross[0].x, Math.log2(10)) && near(cross[0].y, 10), JSON.stringify(cross));
    check('…and it reads (3.322, 10), not 9.999999999999998', coordinateText(cross[0].x, cross[0].y, 5, 20, (v, d) => v.toFixed(d)) === '(3.322, 10)');
    check('a level line has no point of its own: no y-intercept dot on y = 10', !exp.some(p => p.kinds.includes('yIntercept') && near(p.y, 10)), JSON.stringify(exp));

    const pair = findKeyPoints([{ fn: 'x^2-4' }, { fn: '2*x+1' }], [-4, 4], evaluate);
    const meets = at(pair, 'intersection');
    check('a parabola and a line cross at 1 ± √6', meets.length === 2 && near(meets[0].x, 1 - Math.sqrt(6)) && near(meets[1].x, 1 + Math.sqrt(6)), JSON.stringify(meets));
    check('…the roots are -2, -0.5 and 2', [-2, -0.5, 2].every(x => at(pair, 'root').some(p => near(p.x, x))) && at(pair, 'root').length === 3, JSON.stringify(at(pair, 'root')));
    const vertex = pair.find(p => p.kinds.includes('min'));
    check('…the vertex (0, -4) is one dot that is a minimum AND the y-intercept', vertex && near(vertex.x, 0, 1e-6) && near(vertex.y, -4, 1e-9) && vertex.kinds.includes('yIntercept'), JSON.stringify(vertex));

    check('an asymptote is not a root: 1/x has none', at(findKeyPoints([{ fn: '1/x' }], [-3, 3.1], evaluate), 'root').length === 0);
    check('…nor a turn: 1/x² has no maximum at 0', findKeyPoints([{ fn: '1/(x*x)' }], [-3, 3.1], evaluate).length === 0);
    const tan = findKeyPoints([{ fn: 'tan(x)' }], [-3, 3], evaluate);
    check('tan x on [-3, 3] has its one root at 0, none at ±π/2', at(tan, 'root').length === 1 && near(at(tan, 'root')[0].x, 0), JSON.stringify(tan));
    const touch = findKeyPoints([{ fn: '(x-1)^2' }], [-3, 3], evaluate);
    check('a curve that touches the axis without crossing it still has its root (x = 1)', at(touch, 'root').some(p => near(p.x, 1, 1e-6)), JSON.stringify(touch));
    const cubic = findKeyPoints([{ fn: '(x-1)*(x-2)*(x-4)' }, { fn: '0' }], [-1, 5], evaluate);
    check('a "y = 0" curve is the x axis: its meetings are x-intercepts, not intersections', at(cubic, 'intersection').length === 0 && at(cubic, 'root').length === 3, JSON.stringify(cubic));
    const sine = findKeyPoints([{ fn: 'sin(x)' }], [-50, 50], evaluate);
    check('twenty periods of a sine are a pattern, not forty dots: only its y-intercept is named', sine.length === 1 && sine[0].kinds.join() === 'yIntercept', JSON.stringify(sine));
    // The jump test is measured against the change across the step, not an
    // absolute size: a large curve keeps its roots, a tiny pole gains none.
    const big = findKeyPoints([{ fn: '100000*sin(x)' }], [2, 4], evaluate);
    check('a curve in the hundred-thousands keeps its root (100000·sin x at π)', at(big, 'root').length === 1 && near(at(big, 'root')[0].x, Math.PI, 1e-9), JSON.stringify(big));
    check('…and a pole a millionth of a millionth tall is still not a root (1e-15/x)', at(findKeyPoints([{ fn: '1e-15/x' }], [-3, 3.1], evaluate), 'root').length === 0);
    // Past the cap, crossings outrank intercepts wherever they are on the window.
    // Two waves on the left give over 24 turns and intercepts; the line y = x
    // crosses the levels 1…5 on the right. Cut by x, the crossings would go.
    const crowded = findKeyPoints([
        { fn: 'cos(4*x)', range: [-6, 0] }, { fn: 'sin(4*x)+3', range: [-6, 0] }, { fn: 'x' },
        ...[1, 2, 3, 4, 5].map(v => ({ fn: String(v), range: [0.5, 6] })),
    ], [-6, 6], evaluate);
    check('past the total cap the dropped points are the least telling, not the right-hand ones',
        crowded.length === 24 && [1, 2, 3, 4, 5].every(v => crowded.some(p => near(p.x, v, 1e-9) && p.kinds.includes('intersection'))),
        JSON.stringify(crowded.map(p => [p.x.toFixed(2), p.kinds.join('+')])));
    // Two curves that touch without crossing: the difference never changes
    // sign, so only the turn search on it finds the meeting.
    const tangent = at(findKeyPoints([{ fn: 'x^2' }, { fn: '2*x-1' }], [-3, 3.1], evaluate), 'intersection');
    check('a line tangent to a parabola still meets it, at (1, 1)', tangent.length === 1 && near(tangent[0].x, 1, 1e-6) && near(tangent[0].y, 1, 1e-6), JSON.stringify(tangent));
    // A pan finds the points again for each window it rests on. Six waves make
    // fifteen pairs, each turning dozens of times; refining every turn of every
    // pair's difference took about 120,000 evaluations, only those that could
    // sit on zero take about 62,000.
    let calls = 0;
    const counted = (d, prop, vars) => { calls++; return evaluate(d, prop, vars); };
    findKeyPoints([1, 2, 3, 4, 5, 6].map(k => ({ fn: `sin(${k}*x)` })), [-10, 10], counted);
    check('six waves are searched in under 80,000 evaluations, not every turn of every pair', calls < 80000, `${calls} calls`);
    check('a curve drawn twice does not "intersect" itself everywhere', at(findKeyPoints([{ fn: 'x' }, { fn: 'x' }], [-2, 2], evaluate), 'intersection').length === 0);
    // 1 written as sin²x + cos²x is 1e-16 off at some x: up to x = 1 it lies
    // on max(1, x), and they part there, one meeting point, not a crowd.
    const parting = at(findKeyPoints([{ fn: 'sin(x)^2+cos(x)^2' }, { fn: 'max(1,x)' }], [-5, 5], evaluate), 'intersection');
    check('two curves equal but for rounding meet once, where they part (1, 1)', parting.length === 1 && near(parting[0].x, 1, 1e-6) && near(parting[0].y, 1, 1e-6),
        JSON.stringify(parting.map(p => [p.x, p.y])));
    const relu = at(findKeyPoints([{ fn: 'max(0,x)' }], [-1, 3], evaluate), 'root');
    check('max(0, x) meets the x-axis once, where it leaves it, not at every sample along it', relu.length === 1 && Math.abs(relu[0].x) < 1e-9, JSON.stringify(relu));
    check('points and parametric curves are left alone', findKeyPoints([{ fnType: 'points', points: [[1, 2]] }, { fnType: 'parametric', x: 'cos(t)', y: 'sin(t)' }], [-3, 3], evaluate).length === 0);
    check('an expression that throws contributes nothing and throws nothing', findKeyPoints([{ fn: 'nope(' }], [-1, 1], evaluate).length === 0);
    // A touch leaves only the rounding of the arithmetic behind, however wide
    // the window: x² + 11 stays 1 above y = 10, and no zoom makes that a meeting.
    for (const w of [1e5, 1e6, 1e8]) {
        const gap = at(findKeyPoints([{ fn: 'x^2+11' }, { fn: '10' }], [-w, w], evaluate), 'intersection');
        check(`a gap of 1 is no tangency on [−${w}, ${w}]: x² + 11 never meets 10`, gap.length === 0, JSON.stringify(gap));
        const lifted = at(findKeyPoints([{ fn: 'x^2+1' }], [-w, w], evaluate), 'root');
        check(`…nor does x² + 1 touch the axis there`, lifted.length === 0, JSON.stringify(lifted));
    }
    // A double root written out keeps its rounding: x² − 2x + 1 and
    // x² − 2000x + 1000000 still touch the axis.
    check('x² − 2x + 1 touches the axis at 1', at(findKeyPoints([{ fn: 'x^2-2*x+1' }], [-3, 3], evaluate), 'root').some(p => near(p.x, 1, 1e-6)));
    check('x² − 2000x + 1000000 touches the axis at 1000', at(findKeyPoints([{ fn: 'x^2-2000*x+1000000' }], [990, 1010], evaluate), 'root').some(p => near(p.x, 1000, 1e-4)));
    const high = at(findKeyPoints([{ fn: 'x^2+1000000' }, { fn: '2*x+999999' }], [-3, 3.1], evaluate), 'intersection');
    check('…while a tangency up at a million still meets, at (1, 1000001)', high.length === 1 && near(high[0].x, 1, 1e-4) && near(high[0].y, 1000001, 1e-3), JSON.stringify(high));
    // The allowance of a millionth of a millionth of the height is what keeps
    // this one: e^x leaves its search a hair off the touch, past the floats'
    // own wobble there.
    const expTouch = at(findKeyPoints([{ fn: 'exp(x)' }, { fn: 'x+1' }], [-1, 1], evaluate), 'intersection');
    check('…and e^x touches its tangent x + 1 at 0', expTouch.length === 1 && near(expTouch[0].x, 0, 1e-6), JSON.stringify(expTouch));
    // A curve drawn over a sliver of the window (a range) is searched over its
    // sliver: a window-wide grid can put no sample inside it.
    const sliver = at(findKeyPoints([{ fn: '10000*(x-1.001)', range: [1, 1.002] }], [-3, 3], evaluate), 'root');
    check('a curve drawn on [1, 1.002] keeps its root at 1.001', sliver.length === 1 && near(sliver[0].x, 1.001, 1e-9), JSON.stringify(sliver));
    const sliverMeet = at(findKeyPoints([{ fn: 'x', range: [1, 1.002] }, { fn: '2*x-1.001' }], [-3, 3], evaluate), 'intersection');
    check('…and meets a line where they share it, at (1.001, 1.001)', sliverMeet.length === 1 && near(sliverMeet[0].x, 1.001, 1e-9), JSON.stringify(sliverMeet));
    // "The same place" is judged on the curves a point lies on: a level line
    // up at ten billion must not fold the y-intercepts (0, 0) and (0, 1) into one.
    const apart = at(findKeyPoints([{ fn: 'x' }, { fn: 'x+1' }, { fn: '10000000000' }], [-3, 3], evaluate), 'yIntercept');
    check('a far-off curve leaves (0, 0) and (0, 1) two points', apart.length === 2 && apart.some(p => p.y === 0) && apart.some(p => p.y === 1), JSON.stringify(apart));
    const steepApart = at(findKeyPoints([{ fn: 'x' }, { fn: '10000000*x+1' }], [-3, 3], evaluate), 'yIntercept');
    check('…and so does a steep line through (0, 1) beside y = x', steepApart.length === 2 && steepApart.some(p => near(p.y, 0, 1e-6)) && steepApart.some(p => p.y === 1), JSON.stringify(steepApart));
    // Two steep lines crossing on the axis are still one dot that is all three.
    const steep = findKeyPoints([{ fn: '1000000*(x-1000)' }, { fn: '-1000000*(x-1000)' }], [990, 1010], evaluate);
    check('…while steep lines crossing on the axis stay one point', steep.length === 1 && steep[0].kinds.join() === 'intersection,root', JSON.stringify(steep));

    const comma = (v, d) => v.toFixed(d).replace('.', ',');
    check('a decimal-comma style writes (3,322; 10)', coordinateText(Math.log2(10), 10, 5, 20, comma) === '(3,322; 10)');
    // 1−√6 on x² − 4 = 2x + 1: x reads to 3 decimals over 8 units, y to 2 over
    // 50; the pair shares one, so y is −1.899, not a "−1.9" beside −1.449.
    check('both coordinates share one precision: (−1.449, −1.899)', coordinateText(1 - Math.sqrt(6), 3 - 2 * Math.sqrt(6), 8, 50, (v, d) => v.toFixed(d)) === '(−1.449, −1.899)');
    // Zoomed out to 120 units, the span alone allows one decimal: (−1.4, −1.9)
    // fails 2x + 1. A named point keeps two: (−1.45, −1.9) checks out.
    check('a named point keeps two decimals when zoomed out: (−1.45, −1.9)', coordinateText(1 - Math.sqrt(6), 3 - 2 * Math.sqrt(6), 120, 300, (v, d) => v.toFixed(d), { minDecimals: 2 }) === '(−1.45, −1.9)');
    check('a negative coordinate takes the axis\'s minus sign (U+2212), not a hyphen', coordinateText(-2, -1.5, 8, 20, (v, d) => v.toFixed(d)) === '(−2, −1.5)');
    // On a log x axis over 1…10⁶ the span would allow no decimals at all: a
    // root at 3.7 would read 4. Each value keeps three significant digits.
    check('a log axis reads each value to its own size: (3.7, 0), not (4, 0)', coordinateText(3.7, 0, 1e6, 10, (v, d) => v.toFixed(d), { xLog: true }) === '(3.7, 0)');
    // A log axis down to 10⁻¹⁴ (a concentration) holds values eight decimals
    // cannot write: those are written as a power of ten, never as 0.
    check('a tiny value on a log axis is not 0: (2.5 × 10⁻¹⁰, 3)', coordinateText(2.5e-10, 3, 1e-6, 10, (v, d) => v.toFixed(d), { xLog: true }) === '(2.5 × 10⁻¹⁰, 3)');
    check('…nor does it drag the other coordinate to its precision', coordinateText(1e-10, 2.3456789, 1e-6, 10, (v, d) => v.toFixed(d), { xLog: true }) === '(1 × 10⁻¹⁰, 2.35)');
    check('…while float noise on a linear axis still reads 0', coordinateText(3e-17, 1, 6, 10, (v, d) => v.toFixed(d)) === '(0, 1)');
    const grouped = (v, d) => v.toFixed(d).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    check('a point is written as a textbook prints it, without grouping commas: (20, 2653.3)', coordinateText(20, 2653.3, 30, 4000, grouped, { minDecimals: 2 }) === '(20, 2653.3)', coordinateText(20, 2653.3, 30, 4000, grouped, { minDecimals: 2 }));

    check('a graph in a question the learner is answering names no exact points', ['quiz', 'mock', 'feed-question', 'mastery-check', 'drill'].every(isQuestionSurface));
    check('…a lesson, a chat reply and a worked solution do', !['feed-lesson', 'assistant', 'lesson', 'paper-solution', undefined].some(isQuestionSurface));
    // The list above only matters while it reaches the layer.
    const { readFileSync } = await import('node:fs');
    const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
    check('VisualBlock tells the plot whether it sits in a question',
        /inQuestion:\s*isQuestionSurface\(surface\)/.test(read('../src/components/visuals/VisualBlock.tsx')));
    const plotSrc = read('../src/components/visuals/renderPlot.ts');
    const guard = plotSrc.indexOf('if (ctx.inQuestion || ctx.thumbnail) return;');
    check('…and renderPlot attaches no key points, key or readouts there',
        guard > 0 && plotSrc.indexOf('attachKeyPoints(') > guard && plotSrc.indexOf('attachReadouts(') > guard);
    // Settings' sample graph is inert: a layer there only left its live region
    // outside the panel's scroller, and the desktop page grew a scroll of its own.
    check('…nor in Settings\' sample graph, which is a thumbnail',
        /thumbnail: true/.test(read('../src/components/settings/VisualKindsPanel.tsx')));
    const layerSrc = read('../src/components/visuals/plotKeyPointLayer.ts');
    // The dots are hidden by page CSS, which a saved PNG loses (svgFrames.cloneForFile).
    check('the key-point layer is marked screen-only, so an export leaves it out', /layer\.setAttribute\(SCREEN_ONLY_ATTR/.test(layerSrc));
    // A re-render into the same stage must not stack a second label or keep the snapped cursor.
    const cleanup = layerSrc.slice(layerSrc.lastIndexOf('const detach = () => {'));
    check('disposing the layer removes its label, live region and snapped class from the stage',
        /label\.remove\(\)/.test(cleanup) && /live\.remove\(\)/.test(cleanup) && /classList\.remove\('vb-kp-snapped'\)/.test(cleanup));
    // Crowded dots are thinned for the eye; the keys still reach every one.
    check('the arrow keys step through every point in the window, not only the drawn ones',
        /active = reachable\[next\]\.p/.test(layerSrc) && /reachable = inWindow;/.test(layerSrc));
}

section('plot — the key writes each curve as a textbook prints it');
{
    // Read with the parser the graph draws with: what the key names is what is
    // drawn. Only the forms where a slip would name another function.
    const cases = [
        ['((2)^(x))', 'y = 2^{x}'],                       // what sanitizePlot makes of pow(2,x)
        ['log(x)/log(2)', 'y = \\frac{\\ln x}{\\ln 2}'],    // function-plot's log is ln
        ['sin(x)^2', 'y = \\left(\\sin x\\right)^{2}'],
        ['exp(-x/5)', 'y = e^{\\frac{-x}{5}}'],            // the parser binds the minus first: (−x)/5
        ['x - (x - 1)', 'y = x - \\left(x - 1\\right)'],
        ['2*(1/x)', 'y = 2 \\cdot \\frac{1}{x}'],          // never a mixed number
        ['sin(x)*x', 'y = \\sin x \\cdot x'],               // not "sin x x"
        ['(3.141592653589793)*x', 'y = \\pi x'],          // sanitizePlot's π
    ];
    for (const [fn, want] of cases) {
        const got = formulaTex(fn);
        check(`${fn} reads ${want}`, got === want, got);
    }
    check('a decimal-comma reader gets 0{,}5 (a bare comma is punctuation in TeX)', formulaTex('0.5*x', { decimalComma: true }) === 'y = 0{,}5 x');
    check('an expression the walk does not know is shown as written, not guessed at', formulaTex('x > 0 ? x : -x') === null && formulaTex('nope(') === null);
    // Which curves the key names, and by what.
    const keyed = keyCurves([
        { fn: 'x^2', color: '#111', legend: ' Quadratic ' },
        { points: [[1, 2]], fnType: 'points', graphType: 'scatter' },
        { fn: '2*x', label: 'Line' },
        { x: 'cos(t)', y: 'sin(t)', fnType: 'parametric' },
        { fn: 'x', graphType: 'text', text: 'hi' },
        { fn: 'sin(x)', title: '' },
        null,
    ]);
    check('the key names the function curves only, by their place in data (not points, parametric or text)',
        keyed.map(c => c.index).join() === '0,2,5', keyed.map(c => c.index).join());
    check('…with the name the spec gave (legend, label), trimmed, and none for an empty one',
        keyed[0].name === 'Quadratic' && keyed[1].name === 'Line' && keyed[2].name === null);
    check('…in the colour the curve is drawn in', keyed[0].color === '#111');
    const marked = keyPoints([{ fn: 'x', name: 'Line' }, { points: [[1, 2]], fnType: 'points', name: ' Peak ', color: '#222' }, { points: [[1, 2]], fnType: 'points' }, null]);
    check('a marked point the spec named is in the key, an unnamed one is not', JSON.stringify(marked) === '[{"index":1,"color":"#222","name":"Peak"}]', JSON.stringify(marked));
}

section('plot — a typed number is answered on every curve');
{
    const evaluate = require('function-plot').EvalBuiltIn;
    const near = (a, b, tol = 1e-9) => a !== null && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
    // x to y
    check('y at x = 3 on 2^x is 8', near(valueAt({ fn: '2^x' }, 3, evaluate), 8));
    check('…and nothing where the curve is not drawn (sqrt at −1; outside its range)',
        valueAt({ fn: 'sqrt(x)' }, -1, evaluate) === null && valueAt({ fn: 'x', range: [0, 2] }, 3, evaluate) === null);
    // y to every x
    const ten = xsAt({ fn: '2^x' }, 10, [0, 5], evaluate);
    check('2^x reaches 10 at log2(10), in view', ten.xs.length === 1 && near(ten.xs[0], Math.log2(10)) && !ten.outside, JSON.stringify(ten));
    const hundred = xsAt({ fn: '2^x' }, 100, [0, 5], evaluate);
    check('…and 100 past the window, said to be off the graph, not impossible', hundred.xs.length === 1 && near(hundred.xs[0], Math.log2(100)) && hundred.outside, JSON.stringify(hundred));
    check('a parabola reaches 5 twice, left to right', (() => { const h = xsAt({ fn: 'x^2-4' }, 5, [-4, 4], evaluate); return h.xs.length === 2 && near(h.xs[0], -3) && near(h.xs[1], 3); })());
    check('a level it only touches still counts (x² at 0)', (() => { const h = xsAt({ fn: 'x^2' }, 0, [-3, 3.1], evaluate); return h.xs.length === 1 && Math.abs(h.xs[0]) < 1e-6; })());
    check('y = 10 asked for 10 is every x', xsAt({ fn: '10' }, 10, [0, 5], evaluate).every);
    check('…and so is sin²x + cos²x asked for 1, though rounding leaves it 1e-16 off at some x', xsAt({ fn: 'sin(x)^2+cos(x)^2' }, 1, [-5, 5], evaluate).every);
    // x⁹ + 1 rounds to exactly 1 for |x| under 0.02: it touches 1 at a point
    // there, while max(1, |x|) does lie on 1 from −1 to 1.
    const flatTouch = xsAt({ fn: '1+x^9' }, 1, [-1, 1], evaluate), onIt = xsAt({ fn: 'max(1,abs(x))' }, 1, [-3, 3], evaluate);
    check('a curve that only flattens onto a level touches it at one point; one lying on it is a stretch',
        flatTouch.xs.length === 1 && Math.abs(flatTouch.xs[0]) < 1e-3 && !flatTouch.stretches.length
        && onIt.stretches.length === 1 && near(onIt.stretches[0][0], -1) && near(onIt.stretches[0][1], 1), JSON.stringify([flatTouch, onIt]));
    check('sin x never reaches 2, however far it looks', xsAt({ fn: 'sin(x)' }, 2, [-7, 7], evaluate).xs.length === 0);
    const many = xsAt({ fn: 'sin(x)' }, 0.5, [-50, 50], evaluate);
    check('a wave over many periods lists the first eight and says there are more', many.xs.length === 8 && many.more, JSON.stringify(many));
    check('a pole is not a crossing (1/x never reaches 0)', xsAt({ fn: '1/x' }, 0, [-3, 3.1], evaluate).xs.length === 0);
    // A curve lying on the level over most of the window or a little of it is
    // neither "every x" nor a run of sample points.
    const flat = [[-3, 1], [-1, 3]].map(w => xsAt({ fn: 'max(0,x)' }, 0, w, evaluate));
    check('max(0, x) at 0 is a stretch, from the window\'s edge to 0', flat.every((h, i) => !h.every && !h.xs.length && h.stretches.length === 1
        && h.stretches[0][0] === [-3, -1][i] && Math.abs(h.stretches[0][1]) < 1e-9), JSON.stringify(flat));
    // The area is cut where the curve lies along the axis too: −0.5, then 0, then 0.5.
    const both = areaUnder({ fn: 'min(0,x+1)+max(0,x-1)' }, -2, 2, evaluate);
    check('a curve below, along, then above the axis: area 1, integral 0', both && near(both.area, 1, 1e-8) && Math.abs(both.integral) < 1e-9, JSON.stringify(both));
    // A level never reached is answered with how far the curve goes, only where it turns back.
    const short = (fn, level, w, range) => { const d = range ? { fn, range } : { fn }, h = xsAt(d, level, w, evaluate); return h.searched && shortOf(d, level, w, h.searched, evaluate); };
    const turns = [short('x^2-4', -5, [-4, 4]), short('sin(x)', 2, [-7, 7]), short('3-(x-1)^2', 4, [-2, 5]), short('x^2', -1, [1, 3], [1, 3])];
    check('x² − 4 goes no lower than −4, sin x no higher than 1, 3 − (x − 1)² than 3, and x² drawn from 1 to 3 no lower than 1',
        turns.every((s, i) => s && s.end === ['lowest', 'highest', 'highest', 'lowest'][i] && near(s.y, [-4, 1, 3, 1][i])), JSON.stringify(turns));
    const holes = [short('sin(x)/x', 2, [-7, 7]), short('log(abs(x))', -1000, [-7, 7]), short('-1/x^2', 5, [-7, 7])];
    check('one missing point hides no turn: sin x / x goes no higher than 1, while ln |x| and −1/x² have no such end at 0',
        holes[0]?.end === 'highest' && near(holes[0].y, 1) && holes[1] === null && holes[2] === null, JSON.stringify(holes));
    const open = [short('2^x', -1, [-1, 5]), short('1/x', 0, [-3, 3.1]), short('1/x^2', -1, [-3, 3.1]), short('sqrt(x)', -1, [0, 5]), short('x^2', 10000, [-1, 1]), short('log(x)/10', -5, [-1, 10])];
    check('...and no such number where the curve never turns (2^x nears 0), is on both sides (1/x), was only not followed far enough (x² at 10000), or stops where it has no value (ln x near 0)', open.every(s => s === null), JSON.stringify(open));
    check('2^x at 5000 is too large to write; 1/x at 0 has no point, and neither is a value', tooLarge({ fn: '2^x' }, 5000, evaluate) && !tooLarge({ fn: '1/x' }, 0, evaluate) && !tooLarge({ fn: 'sqrt(x)' }, -1, evaluate) && !tooLarge({ fn: '2^x' }, 3, evaluate));
    check('...nor is 2^x too large past the end of its own range: nothing is drawn there', !tooLarge({ fn: '2^x', range: [0, 10] }, 5000, evaluate));
    const apart = [[0.0004, 0, 8], [-4, -5, 8], [1.00005, 1, 8], [0.00041, 0.0004, 8]].map(([y, level, span]) => shortValue(y, level, span, (v, d) => v.toFixed(d)));
    check('how far a curve goes is told apart from the level it never reaches: 0.0004 above 0, not "0"', apart.join() === '0.0004,−4,1.0001,0.00041', apart.join());
    // A straight line past every search: algebra, and still only where it is drawn.
    const far = [xsAt({ fn: '2x+1' }, 515, [-4, 4], evaluate), xsAt({ fn: '2x+1' }, 1e6, [-4, 4], evaluate), xsAt({ fn: '2x+1', range: [-10, 10] }, 515, [-4, 4], evaluate), xsAt({ fn: '2^x' }, -1, [-1, 5], evaluate), xsAt({ fn: 'x+sin(x)' }, 1e4, [-4, 4], evaluate)];
    check('2x + 1 is 515 at 257 and a million at 499999.5, past the view; not where it is not drawn, and no other curve is taken for a line',
        far[0].xs.join() === '257' && far[0].outside && far[1].xs.join() === '499999.5' && far.slice(2).every(h => !h.xs.length && h.searched), JSON.stringify(far));
    const steps = [['floor(x)', [-50, 50]], ['x+sin(2*3.141592653589793*x)', [-50, 50]], ['floor(x)', [-4, 4]]].map(([fn, w]) => xsAt({ fn }, 10000, w, evaluate));
    check('...nor is a staircase, or a wave about a line, that meets the line at every whole x', steps.every(h => !h.xs.length), JSON.stringify(steps));
    // slope
    const close = [['log(x)', 0.00005, 20000], ['sqrt(x)', 1e-6, 500], ['abs(x-0.00001)', 0, -1]].map(([fn, x, want]) => [slopeAt({ fn }, x, evaluate), want]);
    check('a slope beside a curve\'s end or corner is seen from closer: ln x at 0.00005 has 20000', close.every(([s, want]) => near(s, want, 1e-3)), close.join(' | '));
    const tiny = [['-log(x)/2.302585092994046', 1e-9, -1e9 / Math.LN10], ['-log(x)/2.302585092994046', 1e-8, -1e8 / Math.LN10]].map(([fn, x, want]) => [slopeAt({ fn }, x, evaluate), want]);
    check('−log₁₀x has its slope at 10⁻⁹ too', tiny.every(([s, want]) => s !== null && Math.abs(s / want - 1) < 1e-3), tiny.join(' | '));
    const never = [['abs(x)+100', 0], ['cbrt(x)+10', 0], ['tan(x)', Math.PI / 2], ['floor(x)', 1], ['sqrt(x)', 0], ['max(x,2*x-3)', 3]].map(([fn, x]) => slopeAt({ fn }, x, evaluate));
    check('...while a corner, a jump, an end, a pole and a vertical tangent have none from anywhere', never.every(s => s === null), never.join());
    check('slope of 2^x at 3 is 8 ln 2', near(slopeAt({ fn: '2^x' }, 3, evaluate), 8 * Math.LN2, 1e-7));
    check('slope of x² at −1.5 is −3', near(slopeAt({ fn: 'x^2' }, -1.5, evaluate), -3, 1e-7));
    check('|x| has no slope at its corner, and one beside it', slopeAt({ fn: 'abs(x)' }, 0, evaluate) === null && near(slopeAt({ fn: 'abs(x)' }, 1, evaluate), 1, 1e-7));
    check('1/x has no slope at its pole', slopeAt({ fn: '1/x' }, 0, evaluate) === null);
    check('a steep smooth curve is not a corner (e^(5x) at 2)', near(slopeAt({ fn: 'exp(5*x)' }, 2, evaluate), 5 * Math.exp(10), 1e-6));
    const level = [['x^2-2*x', 1], ['x^3-3*x', 1], ['x^3-3*x', -1], ['sin(x)', Math.PI / 2], ['1000*cos(x)', Math.PI], ['x^3', 0], ['x^2-4*x+4', 2], ['x^2-2000*x+1000000', 1000], ['x^2-4040*x+4080400', 2020]].map(([fn, x]) => slopeAt({ fn }, x, evaluate));
    check('the slope at a turn is 0, not what rounding left of it', level.every(s => s === 0), level.join());
    const small = [['1e-12*x', 3, 1e-12], ['2^x', -40, 2 ** -40 * Math.LN2], ['x^3', 1e-5, 3e-10]].map(([fn, x, want]) => [slopeAt({ fn }, x, evaluate), want]);
    check('...and a real slope of 10⁻¹² is still one', small.every(([s, want]) => near(s, want, 0.03 * want)), small.join(' | '));
    const off = [['x^2-2*x', 1 + 1.05e-8], ['sin(x)', Math.PI / 2 - 1.05e-8], ['x^3-3*x', -1 + 2e-8], ['2^x-x', Math.log2(1 / Math.LN2) + 1e-8]].map(([fn, x]) => slopeAt({ fn }, onTurn([{ fn }], x, 6, evaluate), evaluate, 6));
    check('a line dragged onto a turn stands on it: slope 0, not 10⁻⁸', off.every(s => s === 0), off.join());
    check('...and one dragged anywhere else stays where it was put', onTurn([{ fn: 'x^2-2*x' }, { fn: '2*x+1' }], 1.01, 6, evaluate) === 1.01);
    const narrow = [['1000-(x-5)^2', 5, 1e-3, x => -2 * (x - 5)], ['x^2+100', 1, 1e-4, x => 2 * x], ['sin(x)+10', 1, 1e-5, Math.cos]].map(([fn, at, wide, want]) => {
        const xs = Array.from({ length: 200 }, (_, i) => at + wide * (i / 200 - 0.5));
        return xs.filter(x => { const s = slopeAt({ fn }, x, evaluate, wide); return s === null || Math.abs(s - want(x)) > 1e-3; }).length;
    });
    check('zoomed in to 10⁻³, 10⁻⁴ and 10⁻⁵ of the axis, a smooth curve has its slope at every x', narrow.every(n => n === 0), `${narrow.join()} of 200 missing or wrong`);
    check('a wave of 440 Hz drawn over 5 ms has its slope', near(slopeAt({ fn: 'sin(2*PI*440*x)' }, 0.001, evaluate, 0.005), 880 * Math.PI * Math.cos(0.88 * Math.PI), 0.01), String(slopeAt({ fn: 'sin(2*PI*440*x)' }, 0.001, evaluate, 0.005)));
    // area
    check('area under x² from 0 to 3 is 9', near(areaBetween({ fn: 'x^2' }, 0, 3, evaluate), 9));
    check('…from 3 to 0 it is −9', near(areaBetween({ fn: 'x^2' }, 3, 0, evaluate), -9));
    check('area under 2^x from 0 to 3 is 7/ln 2', near(areaBetween({ fn: '2^x' }, 0, 3, evaluate), 7 / Math.LN2));
    check('sin x over a whole period is 0 (the part under the axis counts as negative)', Math.abs(areaBetween({ fn: 'sin(x)' }, 0, 2 * Math.PI, evaluate)) < 1e-9);
    check('sqrt x from 0 to 1 is 2/3 (steep at an end)', near(areaBetween({ fn: 'sqrt(x)' }, 0, 1, evaluate), 2 / 3, 1e-7));
    check('ln x from 0 to 1 is −1: an end the curve is undefined at is approached', near(areaBetween({ fn: 'log(x)' }, 0, 1, evaluate), -1, 1e-6));
    check('1/x across its pole has no area (both a sample on 0 and one that misses it)',
        areaBetween({ fn: '1/x' }, -1, 1, evaluate) === null && areaBetween({ fn: '1/x' }, -1, 1.1, evaluate) === null);
    check('a curve that stops inside the interval has no area there', areaBetween({ fn: 'x', range: [0, 2] }, 0, 3, evaluate) === null);
    // The area the key shows counts every part: what is shaded is what is summed.
    const wave = areaUnder({ fn: 'sin(x)' }, 0, 2 * Math.PI, evaluate);
    check('the area under sin x over a period is 4, its integral 0', wave && near(wave.area, 4, 1e-8) && Math.abs(wave.integral) < 1e-9, JSON.stringify(wave));
    const line = areaUnder({ fn: 'x' }, -1, 2, evaluate);
    check('y = x from −1 to 2: area 0.5 + 2 = 2.5, integral 1.5', line && near(line.area, 2.5, 1e-9) && near(line.integral, 1.5, 1e-9), JSON.stringify(line));
    const back = areaUnder({ fn: 'x^2' }, 3, 0, evaluate);
    check('an area typed right to left is still an area (9), the integral turns (−9)', back && near(back.area, 9) && near(back.integral, -9), JSON.stringify(back));
    // A wave of many periods, against its antiderivative: samples in step with it once gave −0.7 for 0.
    const waves = [[31, -5, 5], [31, 0, 10], [50, -10, 10], [20, -7.3, 7.3]].map(([w, a, b]) => [areaUnder({ fn: `sin(${w}*x)` }, a, b, evaluate)?.integral, (Math.cos(w * a) - Math.cos(w * b)) / w]);
    check('a wave of dozens of periods has its true integral', waves.every(([got, want]) => got !== undefined && Math.abs(got - want) < 1e-8), waves.join(' | '));
    const steep = areaUnder({ fn: '10^12*x+1' }, -1, 1, evaluate), bent = areaUnder({ fn: 'abs(x)*x' }, -0.1, 0.1, evaluate);
    check('an integral small beside its area is kept (10¹²x + 1 has 2), while x|x| from −0.1 to 0.1 is 0', near(steep.integral, 2, 0.01) && bent.integral === 0, `${steep.integral} ${bent.integral}`);
    const square = areaUnder({ fn: 'floor(x)+0.5' }, -3, 3, evaluate);
    check('a curve that jumps across the axis is cut at the jump: area 9, integral 0', near(square.area, 9, 1e-6) && square.integral === 0, JSON.stringify(square));
    const jumps = [['x/abs(x)', -2, 2, 4, 0], ['x/abs(x)', 3, -1, 4, -2], ['floor(x)', -13, 13, 169, -13], ['x-floor(x)-0.5', -20, 20, 10, 0], ['1/nthRoot(x,3)', -1, 8, 7.5, 4.5]].map(([fn, a, b, area, integral]) => [fn, areaUnder({ fn }, a, b, evaluate), area, integral]);
    check('...also where the jump has no point of its own (x/|x|), stays on one side (a staircase), or runs off with a finite area (1/∛x)',
        jumps.every(([, got, area, integral]) => got && near(got.area, area, 1e-4) && (integral ? near(got.integral, integral, 1e-4) : got.integral === 0)), JSON.stringify(jumps));
    // Too many crossings to find: no number, never an area that lost some of them, and no long wait for it.
    const began = performance.now(), dense = [['sin(x)', 2000], ['sin(1000*x)', 10], ['sin(x^2)', 100]].map(([fn, w]) => areaUnder({ fn }, -w, w, evaluate)), waited = performance.now() - began;
    check('a wave too dense to follow has no area rather than a wrong one, told within the shared budget', dense.every(r => r === null) && waited < 5000, `${JSON.stringify(dense)} ${waited.toFixed(0)} ms`);
    // Samples in step with a wave or a staircase saw a constant or a line, and far out they missed the bell.
    const above = (w, c, a, b) => [`sin(${w}*x)+${c}`, a, b, c * (b - a) + (Math.cos(w * a) - Math.cos(w * b)) / w];
    const unseen = [above(31, 2, -5, 5), above(31, 2, 0, 10), above(47.589, 1.0001, -0.685, 5.767), above(18.125, 1.4242, -6.929, 7.539), ['exp(-x^2)', -30000, 30000, Math.sqrt(Math.PI)], ['1/(1+x^2)', -1e6, 1e6, 2 * Math.atan(1e6)], ['1/sqrt(abs(x))', -1, 2, 2 + 2 * Math.SQRT2]]
        .map(([fn, a, b, want]) => [fn, areaUnder({ fn }, a, b, evaluate)?.integral ?? null, want]);
    check('a wave above the axis, and a bell in a very wide window, have their own area', unseen.every(([, got, want]) => near(got, want, 1e-5)), JSON.stringify(unseen));
    // The extra samples of a wide window must not land on a hole, nor loosen the sum by a steep end. The amounts are the antiderivatives'.
    const wide = [['x/x', -60, 60, 120], ['(x^2-1)/(x-1)', 0, 101, 5201.5], ['(x^2-1)/(x+1)', -200, 0, -20200], ['1/sqrt(abs(x))', -1000, 1000, 4 * Math.sqrt(1000)], ['1/x', 1e-6, 1e6, Math.log(1e12)], ['1/x^2', 0.1, 1e6, 10 - 1e-6], ['1/x^2', 1, 1e7, 1 - 1e-7], ['log(x)', 0, 1000, 1000 * Math.log(1000) - 1000]]
        .map(([fn, a, b, want]) => [fn, areaUnder({ fn }, a, b, evaluate)?.integral ?? null, want]);
    check('a hole or a steep end in a very wide window keeps its area', wide.every(([, got, want]) => near(got, want, 5e-5)), JSON.stringify(wide));
    const stairs = [[-171, 171, 29241], [-166, 166, 27556]].map(([a, b, area]) => [areaUnder({ fn: 'floor(x)+0.5' }, a, b, evaluate), area]);
    check('...and a long staircase', stairs.every(([got, area]) => got && near(got.area, area, 1e-6) && Math.abs(got.integral) < 1e-3), JSON.stringify(stairs));
    const edge = [[0, 1, 0], [0.5, 1, 0], [0, 3, 3], [1, 2, 1], [1, 0, 0]].map(([a, b, want]) => [areaUnder({ fn: 'floor(x)' }, a, b, evaluate), want]);
    check('floor(x) from 0 to 1 is 0: a jump on the end itself is outside', edge.every(([got, want]) => got && (want ? near(got.area, want, 1e-6) : got.area === 0 && got.integral === 0)), JSON.stringify(edge));
    check('…and across a pole there is neither', areaUnder({ fn: '1/x' }, -1, 1, evaluate) === null);
    // An end the curve has no value at: a finite area only where the climb is
    // slow enough. The amounts are the antiderivatives'.
    check('1/x and 1/x² from 0 have no area, however close to 0 they are followed (they read 20.7 and 5 × 10⁸)',
        areaBetween({ fn: '1/x' }, 0, 2, evaluate) === null && areaBetween({ fn: '1/x^2' }, 0, 2, evaluate) === null && areaBetween({ fn: '1/(x-2)' }, 0, 2, evaluate) === null);
    const roots = [areaBetween({ fn: '1/sqrt(x)' }, 0, 4, evaluate), areaBetween({ fn: 'x^(-0.9)' }, 0, 1, evaluate)];
    check('…while 1/√x from 0 to 4 is 4 and x^−0.9 from 0 to 1 is 10', near(roots[0], 4, 1e-6) && near(roots[1], 10, 1e-4), roots.join(' | '));
    // typing
    const typed = {
        '3': 3, '−2': -2, '.25': 0.25, 'pi/2': Math.PI / 2, '3pi/2': 3 * Math.PI / 2, '2π': 2 * Math.PI, 'sqrt(2)': Math.SQRT2, '2e': 2 * Math.E, '2e5/2': 1e5, '1.5×10⁻⁷': 1.5e-7,
        // Either decimal mark from everyone, as an answer box reads it (parseNumber).
        '3,5': 3.5, '0,125': 0.125, '1.234,5': 1234.5, '1 234,5': 1234.5, '3,5/2': 1.75, '１．５': 1.5,
        // …except inside max(…), where a comma parts the numbers.
        'max(1,2)': 2,
    };
    const misread = Object.entries(typed).filter(([text, v]) => !near(readTyped(text, evaluate), v));
    check('typed numbers: π beside a number, the graph\'s own powers, both decimal marks, full-width digits', misread.length === 0, JSON.stringify(misread.map(([text]) => [text, readTyped(text, evaluate)])));
    check('an empty field is no question; words and variables are not numbers',
        readTyped('  ', evaluate) === null && Number.isNaN(readTyped('abc', evaluate)) && Number.isNaN(readTyped('2x', evaluate)));
    check('…nor a slip in the marks: 1..5, 1 .5 and 5 e3 are not 15, 1 and 5',
        ['1..5', '1 .5', '5 e3'].every(text => Number.isNaN(readTyped(text, evaluate))), JSON.stringify(['1..5', '1 .5', '5 e3'].map(text => readTyped(text, evaluate))));
    const slips = ['2.5.5', '1.2.3', '1,2,3', '1.23,4', '1,234.5.6', '2.5.5+1'];
    check('...nor are marks that part no thousands: 2.5.5 is not 255', slips.every(text => Number.isNaN(readTyped(text, evaluate))), JSON.stringify(slips.map(text => readTyped(text, evaluate))));
    const groups = { '1,234,567': 1234567, '1.234.567': 1234567, '12,34,567': 1234567, '1,234,567.5': 1234567.5, '−1.234.567,5': -1234567.5 };
    check('...and marks that do are thousands, in India too: 12,34,567', Object.entries(groups).every(([text, v]) => readTyped(text, evaluate) === v), JSON.stringify(Object.keys(groups).map(text => readTyped(text, evaluate))));
    const comma = ['1,000', '1,000/2', '0,125', '3,5', '1,0000', '2.5'].map(text => readTyped(text, evaluate, ','));
    check('where the number style writes 1,000 for a thousand, 1,000 is one thousand; 0,125 and 3,5 keep their decimals', comma.join() === '1000,500,0.125,3.5,1,2.5' && readTyped('1,000', evaluate) === 1, comma.join());
    const point = ['1.000', '1.000/2', '0.125', '3.5', '1.0000', '2,5', 'pi', 'e/2'].map(text => readTyped(text, evaluate, '.'));
    check('...and where it writes 1.000, 1.000 is one thousand; 0.125, 3.5 and π keep their decimals', point.join() === ['1000', 500, 0.125, 3.5, 1, 2.5, Math.PI, Math.E / 2].join() && readTyped('1.000', evaluate) === 1, point.join());
    const inside = ['max(1.234,2)', 'max(1.234,2)+1.000', 'max(1,2)'].map(text => readTyped(text, evaluate, '.'));
    check('...but inside max(…) a point is the decimal mark in every style', inside.join() === '2,1002,2', inside.join());
    const nested = [['max((1.234),2)', '.'], ['max(sqrt(1.000),0)', '.'], ['(1.234)', '.'], ['max(1,2)+(1.234)', '.'], ['max((1,234),2)', ','], ['max((1,5),1)', '.']].map(([text, mark]) => readTyped(text, evaluate, mark));
    check('...in brackets of its own there too, and only there', nested.join() === '2,1,1234,1236,1234,1.5', nested.join());
    // writing the answers
    const dot = (v, d) => v.toFixed(d);
    check('a coordinate keeps two decimals at least and its axis\'s precision: 3.322, 8, −0.5, 1.23 on a wide axis',
        coordinateValue(Math.log2(10), 5, dot) === '3.322' && coordinateValue(8, 20, dot) === '8' && coordinateValue(-0.5, 20, dot) === '−0.5'
        && coordinateValue(1.2345, 200, dot) === '1.23', coordinateValue(1.2345, 200, dot));
    check('a tiny value on a log axis reads as a point\'s label does, never 0: 3.16 × 10⁻⁸; a straight axis keeps its decimals',
        coordinateValue(3.162e-8, 1e-6, dot, true) === '3.16 × 10⁻⁸' && coordinateValue(-2.5e-10, 1, dot, true) === '−2.5 × 10⁻¹⁰'
        && coordinateValue(0.004, 0.01, dot, true) === '0.004' && coordinateValue(3e-8, 1e-6, dot) === '0.00000003', `${coordinateValue(3.162e-8, 1e-6, dot, true)} | ${coordinateValue(3e-8, 1e-6, dot)}`);
    check('a slope or an area keeps four significant digits: 5.545, 10.1, 0.0001235',
        measureValue(8 * Math.LN2, dot) === '5.545' && measureValue(7 / Math.LN2, dot) === '10.1' && measureValue(0.00012345, dot) === '0.0001235', measureValue(0.00012345, dot));
    check('…and one past ten decimals as a power of ten, never 0: a slope of 10⁻¹² is 1 × 10⁻¹²',
        measureValue(1e-12, dot) === '1 × 10⁻¹²' && measureValue(-2.5e-9, dot) === '−2.5 × 10⁻⁹', `${measureValue(1e-12, dot)} | ${measureValue(-2.5e-9, dot)}`);
    check('a number too long for a card is a power of ten: 2¹⁰⁰ is 1.27 × 10³⁰, its slope 8.79 × 10²⁹; a million is still written out',
        coordinateValue(2 ** 100, 20, dot) === '1.27 × 10³⁰' && measureValue(2 ** 100 * Math.LN2, dot) === '8.79 × 10²⁹' && coordinateValue(1048576, 20, dot) === '1048576' && coordinateValue(1000000009, 4, dot) === '1000000009',
        `${coordinateValue(2 ** 100, 20, dot)} | ${measureValue(2 ** 100 * Math.LN2, dot)}`);
    const says = (v, text, noise, share) => wholeValue(v, text, noise, share);
    check('= before a value written whole, below zero and as a power of ten too: 8, −3, −0.5, 2 × 10⁻⁹',
        says(8, '8') && says(-3, '−3') && says(-0.5, '−0.5') && says(2e-9, '2 × 10⁻⁹') && says(-2.5e-10, '−2.5 × 10⁻¹⁰') && says(1e-10, '0', 6e-9) && says(Math.sin(Math.PI), '0', 2e-13, 1e-12));
    check('...and ≈ before a rounded one, however small: 3.322, −7.333, 0.0001235, and 0.004 written 0 on an axis of a million',
        !says(Math.log2(10), '3.322') && !says(-22 / 3, '−7.333') && !says(0.000123456, '0.0001235') && !says(1.23456e-9, '1.23 × 10⁻⁹') && !says(0.004, '0', 1e-3)
        && !says(Math.exp(-20), '0', 1.2e-12, 1e-12) && !says(1 - Math.exp(-20), '1', 1.2e-12, 1e-12) && !says(1e9 / 3, '333333333'));
    // "every x" is said only where it holds past the window
    const rootPan = xsAt({ fn: 'sqrt(x)' }, 0, [-1, 0], evaluate);
    check('√x panned to [−1, 0] reaches 0 at 0 only, not "every x" (undefined is not on the level)', !rootPan.every && rootPan.xs.length === 1 && Math.abs(rootPan.xs[0]) < 1e-9 && !rootPan.outside, JSON.stringify(rootPan));
    const rangedTen = xsAt({ fn: '10', range: [1, 2] }, 10, [0, 5], evaluate);
    check('y = 10 drawn from 1 to 2 lies on 10 from 1 to 2, not every x', !rangedTen.every && rangedTen.stretches.length === 1 && near(rangedTen.stretches[0][0], 1) && near(rangedTen.stretches[0][1], 2), JSON.stringify(rangedTen));
    const rangedTwo = xsAt({ fn: '2', range: [-2, 2] }, 2, [-1, 1], evaluate);
    check('…and y = 2 drawn from −2 to 2, seen through [−1, 1], from −2 to 2, in view', !rangedTwo.every && rangedTwo.stretches.length === 1 && near(rangedTwo.stretches[0][0], -2) && near(rangedTwo.stretches[0][1], 2) && !rangedTwo.outside, JSON.stringify(rangedTwo));
    const leftOfZero = xsAt({ fn: 'max(0,x)' }, 0, [-4, -1], evaluate);
    check('max(0, x) panned to [−4, −1] lies on 0 up to 0, not every x', !leftOfZero.every && leftOfZero.stretches.some(s => near(s[1], 0)), JSON.stringify(leftOfZero));
    check('…while y = 2 asked for 2 is still every x', xsAt({ fn: '2' }, 2, [-1, 1], evaluate).every);
    const tooFar = xsAt({ fn: 'x^2' }, 10000, [-1, 1], evaluate);
    check('x² = 10000 seen through [−1, 1]: nothing found, and the search says where it looked (never "no solution")',
        tooFar.xs.length === 0 && !tooFar.every && tooFar.searched && near(tooFar.searched[0], -64) && near(tooFar.searched[1], 64), JSON.stringify(tooFar));
    const zoomedOut = xsAt({ fn: 'max(0,abs(x-0.5)-0.5)' }, 0, [-299, 300], evaluate);
    check('zoomed out, max(0, |x − ½| − ½) still lies on 0 from 0 to 1, not at one point', zoomedOut.stretches.length === 1 && Math.abs(zoomedOut.stretches[0][0]) < 1e-6 && Math.abs(zoomedOut.stretches[0][1] - 1) < 1e-6, JSON.stringify(zoomedOut));
    // slopes, integrals, typing, formulas
    check('∛x has no slope at 0 (vertical tangent), and ⅓ at 1', slopeAt({ fn: 'cbrt(x)' }, 0, evaluate) === null && near(slopeAt({ fn: 'cbrt(x)' }, 1, evaluate), 1 / 3), String(slopeAt({ fn: 'cbrt(x)' }, 0, evaluate)));
    const aliased = areaBetween({ fn: 'cos(128*PI*x)' }, 0, 1, evaluate);
    // 64 waves converge to 0 only past the evaluations a pole is told by: no number then, never the wrong one.
    check('cos 128πx from 0 to 1 is 0 or no number, never the 1 an even grid samples', aliased === null || Math.abs(aliased) < 1e-6, String(aliased));
    check('…and cos 2πx over [0, 1] still integrates to 0', Math.abs(areaBetween({ fn: 'cos(2*PI*x)' }, 0, 1, evaluate) ?? 1) < 1e-9);
    const pasted = '1'.repeat(16000) + 'q', t0 = performance.now(), pastedRead = readTyped(pasted, evaluate), took = performance.now() - t0;
    check(`a pasted wall of digits is no number, read at once (${took.toFixed(1)} ms)`, Number.isNaN(pastedRead) && took < 20);
    check('(x!)! keeps its brackets: x!! is the double factorial', /\\left\(x!\\right\)!/.test(formulaTex('(x!)!') ?? '') && /x!$/.test(formulaTex('x!') ?? ''), `${formulaTex('(x!)!')} | ${formulaTex('x!')}`);
}

section('plot — the values asked about before anything is typed, and how they move');
{
    const evaluate = require('function-plot').EvalBuiltIn;
    const curves = (...fns) => fns.map((fn, index) => ({ datum: { fn }, fn, color: '#111', name: null, index }));
    const window = (x, y, log = false) => ({ x, y, xLog: log, yLog: log });
    const exp = curves('2^x', '10'), expView = window([-1, 5], [0, 34]);
    check('2^x beside y = 10: x starts at 3, y at the 10 the graph was drawn to ask, an area from 1 to 3',
        startX(exp, expView, evaluate) === 3 && startY(exp, expView, evaluate) === 10 && startSpan(exp, expView, evaluate).join() === '1,3',
        [startX(exp, expView, evaluate), startY(exp, expView, evaluate), startSpan(exp, expView, evaluate)].join(' | '));
    check('a horizontal line drawn across a curve asks where it is reached; two curves, or a line out of reach, do not',
        asksLevel(exp, expView, evaluate) && !asksLevel(curves('x^2-4', '2x+1'), window([-4, 4], [-8, 12]), evaluate) && !asksLevel(curves('x^2', '-3'), window([-4, 4], [-5, 12]), evaluate));
    // A logarithm on top of a power: the area is infinite (or was not settled), never a number.
    const near0 = ['1/(x*log(x))', '1/(x*sqrt(-log(x)))'].map(fn => areaBetween({ fn }, 0, 0.5, evaluate));
    check('no number for an area whose climb a logarithm bends: 1/(x ln x) from 0', near0.every(v => v === null), near0.join());
    const roots = [[0.5, 2], [0.9, 10]].map(([p, want]) => [areaBetween({ fn: `x^(-${p})` }, 0, 1, evaluate), want]);
    check('...while a true power still has its area: x^-0.5 is 2 and x^-0.9 is 10 from 0 to 1', roots.every(([v, want]) => v !== null && Math.abs(v - want) < 0.01), roots.join(' | '));
    const onPole = [['tan(x)', 0, Math.PI / 2], ['1/cos(x)^2', 0, Math.PI / 2], ['tan(x)', -Math.PI / 2, 0], ['tan(PI/2-x)', 0, 1], ['1/sin(x+PI)', 0, 1]].map(([fn, a, b]) => areaBetween({ fn }, a, b, evaluate));
    const wave = areaUnder({ fn: 'sin(x)' }, -Math.PI, Math.PI, evaluate);
    check('the integral of sin x from −π to π is 0, its area 4', wave.integral === 0 && Math.abs(wave.area - 4) < 1e-6, JSON.stringify(wave));
    check('no number up to a pole that rounding lands beside: tan x and 1/cos² x to π/2, cot x from 0', onPole.every(v => v === null), onPole.join());
    const beside = areaBetween({ fn: '1/x' }, 1e-12, 1, evaluate), quarter = areaBetween({ fn: 'tan(x)' }, 0, 1.5, evaluate);
    check('...but one that only starts near it has its area: 1/x from 10⁻¹² is 27.63, tan x to 1.5 is 2.649', Math.abs(beside - 27.631) < 0.01 && Math.abs(quarter + Math.log(Math.cos(1.5))) < 1e-6, `${beside} ${quarter}`);
    check('a level line is on its own level through rounding: 0.1*3 at 0.3', xsAt({ fn: '0.1*3' }, 0.3, [-1, 5], evaluate).every);
    const flat = xsAt({ fn: '10' }, 2.3, [-1, 5], evaluate), above = xsAt({ fn: 'x^2+3' }, 2.3, [-1, 5], evaluate);
    check('a coefficient on x is still an x: 2x + 1 is 5 at 2', xsAt({ fn: '2x+1' }, 5, [-4, 4], evaluate).xs.length === 1);
    check('y = 10 never reaches 2.3, with no searched range to report; x² + 3 says where it was looked for', !flat.xs.length && flat.searched === null && above.searched !== null, JSON.stringify([flat, above]));
    // Every start value has an answer: the first round one does not here.
    const root = curves('sqrt(x)'), rootView = window([-10, 2], [-1, 2]);
    const rx = startX(root, rootView, evaluate), ra = startSpan(root, rootView, evaluate);
    check('√x seen mostly left of 0 still starts where it has a value', valueAt({ fn: 'sqrt(x)' }, rx, evaluate) !== null, `${rx} | ${ra}`);
    const pole = startSpan(curves('1/x'), window([-3, 3], [-5, 5]), evaluate);
    check('1/x first asks for an area that exists, not one across its pole', areaBetween({ fn: '1/x' }, pole[0], pole[1], evaluate) !== null, pole.join());
    const level = [startY(curves('2'), window([-4, 4], [1, 3]), evaluate), startY(curves('1/3'), window([-4, 4], [0, 1]), evaluate), startY(curves('2', '9'), window([-4, 4], [5, 12]), evaluate)];
    check('a graph of horizontal lines alone first asks for one it shows, where there is an answer', level.join() === [2, 1 / 3, 9].join(), level.join());
    const mixed = startY(curves('2', 'x^2+100'), window([-4, 4], [1, 3]), evaluate), both = startY(curves('2', 'x'), window([3, 4], [1, 5]), evaluate);
    check('...so does one whose other curves are out of view; a round level a curve reaches comes before it', mixed === 2 && both > 3 && both < 4.01, `${mixed} | ${both}`);
    const deep = [[1e9, 1e9 + 1e-6], [-1e9 - 1e-6, -1e9]].map(w => startX(curves('x'), window(w, [-2e9, 2e9]), evaluate));
    check('a window too narrow for round numbers starts at its edge, and ends', deep.join() === [1e9, -1e9 - 1e-6].join(), deep.join());
    const decades = startX(curves('x^2'), window([0.01, 1000], [1e-4, 1e6], true), evaluate);
    check('on a log axis the start is a 1, 2 or 5 of its decade', /^[125]0*$/.test(String(decades)), String(decades));
    check('steps are 1, 2 or 5 of a decade, without a binary tail', [0.03, 0.2, 0.7, 7, 40, 0].map(niceStep).join() === '0.02,0.2,0.5,5,20,1', [0.03, 0.2, 0.7, 7, 40, 0].map(niceStep).join());
    check('+ and − go to the next round value from one that is not: 3.322 to 3.5 and 3; and 0.1 + 0.1 + 0.1 is 0.3',
        stepFrom(3.322, 1, [-1, 5]) === 3.5 && stepFrom(3.322, -1, [-1, 5]) === 3 && stepFrom(stepFrom(0.1, 1, [0, 1.5]), 1, [0, 1.5]) === 0.3,
        [stepFrom(3.322, 1, [-1, 5]), stepFrom(3.322, -1, [-1, 5]), stepFrom(stepFrom(0.1, 1, [0, 1.5]), 1, [0, 1.5])].join());
    check('+ never walks by twos past a whole number: 6 to 7 on an axis of 30, 60 to 70 on one of 300; 5s stay',
        [stepFrom(6, 1, [0, 30]), stepFrom(6, -1, [0, 30]), stepFrom(60, 1, [0, 300]), stepFrom(10, 1, [0, 70])].join() === '7,5,70,15',
        [stepFrom(6, 1, [0, 30]), stepFrom(6, -1, [0, 30]), stepFrom(60, 1, [0, 300]), stepFrom(10, 1, [0, 70])].join());
    check('…on a log axis in the value\'s own leading digit, never to 0: 9, 10, 20 and 10, 9; 1, 0.9',
        [stepFrom(9, 1, [1, 1000], true), stepFrom(10, 1, [1, 1000], true), stepFrom(10, -1, [1, 1000], true), stepFrom(1, -1, [0.01, 1000], true)].join() === '10,20,9,0.9');
    // 100px a unit.
    const scale = Object.assign((v) => v * 100, { invert: (px) => px / 100 });
    const at = (px, points = [3.3219]) => dragValue(px, scale, [-1, 5], points);
    check('a dragged line stops at round values and takes a named point\'s own x within 6px of it',
        at(250.4).value === 2.5 && !at(250.4).named && at(328).value === 3.3219 && at(328).named && at(339).value !== 3.3219, JSON.stringify([at(250.4), at(328), at(339)]));
    // A phone: 48px a unit.
    const phone = Object.assign((v) => (v + 1) * 48, { invert: (px) => px / 48 - 1 });
    const finger = px => dragValue(px, phone, [-1, 5], []).value;
    check('a finger a few pixels off a whole or a half number has it; between them it still moves finely',
        [94, 96, 98].every(px => finger(px) === 1) && finger(118) === 1.5 && ![1, 1.5].includes(finger(104)) && finger(104) !== finger(107), [94, 96, 98, 104, 107, 118].map(finger).join());
    check('...and a tenth beside a whole number can still be dragged to', Math.abs(finger(91) - 0.9) < 1e-9 && Math.abs(finger(101) - 1.1) < 1e-9, [finger(91), finger(101)].join());
    const logScale = Object.assign((v) => Math.log10(v) * 100, { invert: (px) => 10 ** (px / 100) });
    const onLog = [97, 203, 72, 140].map(px => dragValue(px, logScale, [1, 1000], [], true).value);
    check('...on a log axis 10, 100 and 5 are caught, never the end of a decade for its start', onLog.slice(0, 3).join() === '10,100,5' && onLog[3] > 24 && onLog[3] < 26, onLog.join());
    check('…and never leaves the window', at(900).value === 5 && at(-900).value === -1);
    check('only a curve that goes under the x axis in view parts the area from the integral',
        dipsBelow(curves('x^2-4')[0], window([-4, 4], [-5, 12]), evaluate) && !dipsBelow(exp[0], expView, evaluate));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
