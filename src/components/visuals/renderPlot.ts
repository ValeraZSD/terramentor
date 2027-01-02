import { parseLooseJson, type VisualRenderer } from './registry';
import { normalizePlotOptions, sanitizePlotExpression } from './sanitizePlot';
import { appendCaption, takeTitle } from './chartTitle';
import { readCurve, validatePlotRender } from './validatePlot';
import { fitYDomain } from './plotDomain';
import { functionPlotParts } from './functionPlotModule';
import { authorColour, isPlainColour } from './palette';
import { labelledTicks, tickGaps, tickText } from './axisLabels';
import { num } from '../../utils/numberFormat';
import { BASE_ROOT_PX, readRootFontSize } from '../../hooks/useRootFontSize';
import { settlePlotGestures, type GestureChart } from './plotGestures';
import { attachKeyPoints, coordinatesAt, type KeyPointChart } from './plotKeyPointLayer';
import { attachReadouts } from './plotReadoutLayer';

/**
 * Mathematical function graphs via function-plot. Accepts either a JSON config
 * ({"data":[{"fn":"sin(x)"}], "xAxis":{"domain":[-5,5]}}) or the shorthand of
 * one bare expression per line ("x^2"). Expression strings are mechanically
 * de-JS-ified first (Math.cos → cos, ** → ^, PI → literal) — see sanitizePlot.
 */
/**
 * Room a tick label needs from the next one before it stops being a label and
 * becomes a smudge. For 10px type, and grown with it: vertically the height of
 * two lines, and horizontally the width of the widest label a linear axis
 * writes ("−0.25"). function-plot hands d3 no tick count, and d3's default is
 * ten ticks WHATEVER the axis measures in pixels — so a y domain of [-1.5, 1.5]
 * asks for sixteen labels whether the plot is 300px tall or 100.
 */
const MIN_TICK_GAP_Y_PX = 15;
const MIN_TICK_GAP_X_PX = 26;
/** Room for a label left of the y axis: function-plot's margin of 40, less its 3 to the axis and one to the edge. */
const Y_LABEL_PX = 36;
/** The type d3 writes tick labels in; every measure here is for it. */
const TICK_FONT_PX = 10;
/** …and how much larger the app writes them: 12px, the smallest type read with ease on a phone. */
const TICK_SCALE = 1.2;
/** …and the least that is kept once the labels are known: a zoom writes longer ones, such as −12.5. */
const Y_LABEL_MIN_PX = 24;
/** Room right of the plot: half the last number, which stands centred on the edge, or a value's knob. */
const RIGHT_PX = 12;
/** Width of one character of a tick label: zoomed in, "−0.125" is wider than the gap above. */
const TICK_CHAR_PX = 5.2;

/**
 * Drop tick labels until the ones left have room, by value so the axis still
 * reads as a scale (labelledTicks). The GRIDLINE stays — a grid with unlabelled
 * lines between the labelled ones is how every other chart in the app draws —
 * and the origin is kept as the anchor, because an axis whose 0 is unlabelled
 * reads as the wrong axis.
 *
 * Run again after every redraw: a zoom brings new ticks at a new spacing. d3
 * keeps the elements of the ticks that stay, so a label is hidden rather than
 * removed, and each run begins by showing them all. `wide` measures a label;
 * `pushed` is how far one is moved off the picture's edge, toward the next.
 */
function thinAxisLabels(stage: HTMLElement, axis: 'x' | 'y', minGap: number, charPx: number, wide: (label: string) => number = () => 0, pushed = 0): void {
    const ticks = Array.from(stage.querySelectorAll(`g.${axis}.axis g.tick`));
    for (const t of ticks) t.querySelector('text')?.removeAttribute('display');
    if (ticks.length < 3) return;
    const placed = ticks
        .map(t => ({ t, at: tickPlace(t, axis), value: Number((t as Element & { __data__?: unknown }).__data__), chars: (t.textContent || '').trim().length }))
        .filter(p => Number.isFinite(p.at))
        .sort((a, b) => a.at - b.at);
    if (placed.length < 3) return;
    const widest = axis === 'x' ? Math.max(...placed.map(p => Math.max(charPx * p.chars, wide(p.t.textContent ?? '')))) + pushed : 0;
    const kept = labelledTicks(placed, Math.max(minGap, widest));
    placed.forEach((p, i) => { if (!kept[i]) p.t.querySelector('text')?.setAttribute('display', 'none'); });
}

/** Where a tick stands along its axis, in px from the plot's left or top. */
function tickPlace(tick: Element, axis: 'x' | 'y'): number {
    const m = /translate\(\s*(-?[\d.]+)[\s,]+(-?[\d.]+)/.exec(tick.getAttribute('transform') || '');
    return m ? parseFloat(axis === 'x' ? m[1] : m[2]) : NaN;
}

const renderPlot: VisualRenderer = async (el, code, ctx) => {
    // Never `{ default: functionPlot }` straight off the import: see
    // functionPlotModule.ts for the shape that broke every graph in v1.3.0.
    const mod = await import('function-plot');
    const { functionPlot, EvalBuiltIn } = functionPlotParts<typeof mod.default, typeof mod.EvalBuiltIn>(mod);

    const trimmed = code.trim();
    let options: Record<string, unknown>;

    if (trimmed.startsWith('{')) {
        try {
            options = (await parseLooseJson(trimmed)) as Record<string, unknown>;
        } catch {
            throw new Error('the plot config is not valid JSON (or a list of expressions, one per line).');
        }
        options = normalizePlotOptions(options);
    } else {
        const fns = trimmed.split('\n').map(l => l.trim()).filter(Boolean);
        options = { data: fns.map(fn => ({ fn: sanitizePlotExpression(fn) })) };
    }

    const data = options.data;
    if (!Array.isArray(data) || data.length === 0) {
        throw new Error('the plot config needs a non-empty "data" array of functions.');
    }

    // function-plot draws the title as unwrapped SVG text that the svg viewport
    // clips on a phone — hoist it into an HTML caption instead (chartTitle.ts).
    const title = takeTitle(options);

    // A model-supplied size is a guess about a screen it cannot see, so the
    // container decides: the graph always spans the width it has. Capping (the
    // old behaviour) only fixed the hard-coded 800 that overflows a phone and
    // left the equally common hard-coded 300 drawing a postage stamp in the
    // middle of the card. A model-supplied height is scaled by the same factor
    // so a deliberate aspect ratio survives, and clamped so neither a squashed
    // strip nor a full-screen block gets through.
    // A 680px ceiling sits the graph against the left edge of a 1100px
    // assistant panel with the rest of the card empty; a function graph past
    // ~820px is all margin, so that is the ceiling and the graph is centred in
    // whatever is left.
    // A thumbnail's stage does not scroll: it is cut at its edge, so it is drawn to fit.
    const available = Math.max(200, Math.min(ctx.width, 820));
    const specWidth = typeof options.width === 'number' && options.width > 0 ? options.width : null;
    const specHeight = typeof options.height === 'number' && options.height > 0 ? options.height : null;
    const width = available;
    // function-plot spends a fixed 60px of the width and 40px of the height on
    // margins, so a phone-width graph needs a taller box than a desktop one to
    // leave the plot itself a sane shape.
    const defaultRatio = width < 400 ? 0.78 : 0.62;
    // A host with a fixed stage (the settings thumbnail) says how much height
    // there is; the ratio is the default, not a right. Without this the svg is
    // drawn at its own height and the stage CLIPS it — the sample came out as
    // the top half of a sine wave with no x axis, which looks broken rather
    // than cropped. The 180 floor is a floor on what a graph is worth drawing
    // at, so it too gives way to a ceiling below it.
    const ceiling = Math.min(460, typeof ctx.maxHeight === 'number' && ctx.maxHeight > 0 ? ctx.maxHeight : 460);
    const height = Math.max(Math.min(180, ceiling), Math.min(ceiling, Math.round(
        specHeight === null
            ? width * defaultRatio
            : specHeight * (specWidth === null ? 1 : width / specWidth),
    )));

    // Curve colours. function-plot falls back to a d3 categorical scheme picked
    // for white paper; the app's own series ramp is validated against whichever
    // theme is live (palette.ts), and a colour the spec names keeps its hue, in
    // this theme's step of it: it was making a point. ONE curve
    // is the learner's accent, exactly as a single-series chart is (renderVega):
    // a lone function has nothing to be told apart from, and a fixed blue on an
    // accent-coloured page reads as a colour the app forgot to theme. Two or
    // more take the categorical ramp, which is fixed so what a series MEANS
    // does not change with the accent.
    const single = data.length === 1;
    for (let i = 0; i < data.length; i++) {
        const entry = data[i] as Record<string, unknown>;
        if (entry && typeof entry === 'object') {
            const own = typeof entry.color === 'string' && entry.color ? authorColour(entry.color, ctx.palette) : '';
            entry.color = isPlainColour(own) ? own : single ? ctx.palette.accent : ctx.palette.series[i % ctx.palette.series.length];
        }
        // function-plot draws a scatter point with a radius of ONE pixel — four
        // measured points were four specks nobody could find on the grid.
        if (entry && typeof entry === 'object' && entry.graphType === 'scatter' && !entry.attr) {
            entry.attr = { r: 4 };
        }
    }

    // function-plot writes an axis name inside the plot, the vertical one on its
    // side along the axis, where the curves run through it. They stand outside
    // instead, flat: y above its axis, x under the right end of its own.
    const axisName = (key: 'xAxis' | 'yAxis') => {
        const axis = options[key] as Record<string, unknown> | undefined;
        const name = axis && typeof axis === 'object' && typeof axis.label === 'string' ? axis.label.trim() : '';
        if (!name) return null;
        options[key] = { ...axis, label: undefined };
        const line = document.createElement('div');
        line.className = `vb-plot-axis-name is-${key[0]}`;
        // Styled here, not in index.css: only a page with a graph needs it.
        Object.assign(line.style, {
            width: `${width}px`, maxWidth: '100%', margin: key === 'xAxis' ? '-2px auto 0' : '0 auto -10px',
            paddingInline: 'var(--vb-plot-left, 40px) var(--vb-plot-right, 20px)', textAlign: key === 'xAxis' ? 'end' : 'start',
            fontSize: '0.8125rem', lineHeight: '1.35', fontWeight: '500', color: 'var(--vb-muted)',
        });
        line.dir = 'ltr';
        // The words keep their own direction: "الزمن (ثانية)" ends in its bracket.
        line.appendChild(document.createElement('bdi')).textContent = name;
        return line;
    };
    const xName = ctx.thumbnail ? null : axisName('xAxis'), yName = ctx.thumbnail ? null : axisName('yAxis');

    appendCaption(el, title);
    if (yName) el.appendChild(yName);
    const stage = document.createElement('div');
    stage.style.width = `${width}px`;
    stage.style.maxWidth = '100%';
    stage.style.margin = '0 auto';
    // A graph is mathematics: x grows to the right in every language, so its
    // stage is a left-to-right island and its arrow keys follow the axis.
    stage.dir = 'ltr';
    el.appendChild(stage);
    if (xName) el.appendChild(xName);

    // A y range the spec did not give is fitted to the curves (plotDomain.ts):
    // function-plot's own default is x's span about zero, which drew 1 ± x on
    // x ∈ ±0.3 in y ∈ ±0.15 — an empty grid with both lines above it.
    // The drawing area's shape (function-plot's margins are 40+20 across, 20+20
    // down), so a circle drawn parametrically stays a circle.
    // Larger interface text writes larger numbers on the axes, never smaller
    // than d3's own, and the margins that hold them grow by as much.
    // A polar graph has no axis numbers and no margins.
    const larger = options.coordinateSystem === 'polar' ? 1 : TICK_SCALE * Math.max(1, readRootFontSize() / BASE_ROOT_PX);
    const polar = options.coordinateSystem === 'polar';
    let addLeft = 0;
    const addRight = polar ? 0 : Math.round(RIGHT_PX * larger) - 20;
    const axisOf = (key: 'xAxis' | 'yAxis') => (options[key] && typeof options[key] === 'object' && !Array.isArray(options[key]) ? options[key] as Record<string, unknown> : {});
    const given = { xAxis: axisOf('xAxis'), yAxis: axisOf('yAxis') };
    /** Give the numbers left of the plot this much room, and fit the window to the shape that leaves. */
    const setSides = (labels: number) => {
        addLeft = polar ? 0 : Math.ceil(labels) + 4 - 40;
        for (const part of [stage, xName, yName]) {
            part?.style.setProperty('--vb-plot-left', `${40 + addLeft}px`);
            part?.style.setProperty('--vb-plot-right', `${20 + addRight}px`);
        }
        Object.assign(options, { xAxis: { ...given.xAxis }, yAxis: { ...given.yAxis } });
        const aspect = (height - 40) / Math.max(1, width - 60 - addLeft - addRight);
        const fitted = fitYDomain(options, (d, prop, vars) => EvalBuiltIn(d, prop, vars), aspect);
        if (fitted) options.yAxis = { ...given.yAxis, domain: fitted };
    };
    setSides(Y_LABEL_PX * larger);

    // Which curves were left to function-plot's default graph type. It fills
    // those in on the datum during the first draw, so this is read before.
    const defaulted = data.map(d => !!d && typeof d === 'object' && !('graphType' in (d as object)));

    // Its two samples a pixel leave small steps on a steep curve drawn thick.
    data.forEach((d, i) => {
        const e = d as Record<string, unknown>;
        if (defaulted[i] && typeof e.fn === 'string' && !e.nSamples) e.nSamples = 4 * (width - 60 - addLeft - addRight);
    });

    // function-plot throws synchronously on unparseable expressions — exactly
    // what we want; the shell catches it and shows the source.
    type Chart = KeyPointChart & GestureChart;
    // The cursor's own readout, written in the reader's number style and to
    // the precision the window reads to, rather than function-plot's fixed
    // "(3.322, 9.998)" with a decimal point in every language.
    let drawn: Chart | null = null;
    const tip = options.tip && typeof options.tip === 'object' && !Array.isArray(options.tip) ? options.tip as Record<string, unknown> : {};
    if (typeof tip.renderer !== 'function') {
        options.tip = {
            ...tip,
            renderer: (x: number, y: number) => {
                if (!drawn) return `(${x.toFixed(3)}, ${y.toFixed(3)})`;
                const said = coordinatesAt(drawn, x, y);
                // function-plot writes it up and to the right of the ring,
                // where the plot's edge cut it off: near an edge it goes on
                // the ring's other side.
                const text = stage.querySelector<SVGTextElement>('g.tip text');
                if (text) {
                    text.textContent = said;
                    const wide = text.getComputedTextLength() + 8, scale = drawn.meta.xScale, ends = scale.domain().map(v => scale(v));
                    const flip = scale(x) + wide > Math.max(...ends) && scale(x) - wide > 0;
                    text.setAttribute('text-anchor', flip ? 'end' : 'start');
                    text.setAttribute('transform', `translate(${flip ? -7 : 5},${drawn.meta.yScale(y) < 18 ? 16 : -5})`);
                }
                return said;
            },
        };
    }
    const draw = (): Chart => {
        stage.replaceChildren();
        const made = functionPlot({
            grid: true,
            ...options,
            target: stage,
            width: width - addLeft - addRight,
            height,
        } as never) as unknown as Chart & { meta: { margin?: { left: number; top: number } } };
        // Its margins are fixed at 40 and 20: the room is added round the
        // finished drawing, and a redraw places the plot by this same object.
        const margin = made.meta.margin, svg = stage.querySelector('svg.function-plot');
        if (!polar && margin && svg) {
            margin.left += addLeft;
            svg.setAttribute('width', String(width));
            svg.querySelector('g.canvas')?.setAttribute('transform', `translate(${margin.left},${margin.top})`);
            svg.querySelector('.top-right-legend')?.setAttribute('x', String(width - addRight - 20));
        }
        for (const axis of stage.querySelectorAll('g.axis')) axis.setAttribute('font-size', String(TICK_FONT_PX * larger));
        return made;
    };
    let chart = draw();
    drawn = chart;

    // function-plot's default graph evaluates with INTERVAL arithmetic, which
    // cannot raise to a variable or fractional power: 2^x and x^0.5 draw
    // nothing at all, silently, while the curve beside them draws fine. Such a
    // curve is redrawn as a plain sampled line, which evaluates it point by
    // point exactly as the y fit above already did.
    const blank = data.flatMap((d, i) => {
        if (!defaulted[i]) return [];
        const own = Array.from(stage.querySelectorAll(`path.line-${i}`));
        return own.length && own.every(p => readCurve(p.getAttribute('d') ?? '').ys.length === 0) ? [i] : [];
    });
    if (blank.length) {
        for (const i of blank) Object.assign(data[i] as Record<string, unknown>, { graphType: 'polyline', sampler: 'builtIn' });
        chart = draw();
        drawn = chart;
    }

    const ruler = document.createElement('canvas').getContext('2d');
    if (ruler) ruler.font = `${TICK_FONT_PX * larger}px sans-serif`;
    const wide = (label: string) => ruler?.measureText(label).width ?? 0;
    // Every redraw (a pan or zoom) writes the ticks afresh.
    const writeTicks = () => {
        const mark = num(1.5, { decimals: 1 }).includes(',') ? ',' : '.';
        for (const axis of stage.querySelectorAll('g.axis')) {
            const ticks = Array.from(axis.querySelectorAll<SVGElement & { __data__?: unknown }>('g.tick'));
            const gaps = tickGaps(ticks.map(t => Number(t.__data__)));
            ticks.forEach((t, i) => {
                const text = t.querySelector('text');
                if (text) text.textContent = tickText(Number(t.__data__), text.textContent ?? '', mark, gaps[i]);
            });
        }
        // −1.2×10⁻⁵ is wider than the room beside the axis and lost its minus
        // sign at the picture's edge: such a label is drawn narrower. Measured on
        // a canvas, since the first draw is not on the page yet, where SVG text
        // has no width.
        // A label stands centred on its tick, and 1.000004M on the plot's right
        // edge lost its M at the picture's: such a one is moved in to fit.
        const xLabels = Array.from(stage.querySelectorAll('g.x.axis g.tick'), t => ({ at: tickPlace(t, 'x'), text: t.querySelector('text') }));
        const edge = width - addLeft - 40 - 1;
        const past = xLabels.map(({ at, text }) => Math.max(0, at + wide(text?.textContent ?? '') / 2 - edge) || 0);
        const pushed = Math.max(0, ...past);
        // function-plot leaves 20px under the plot: the largest text stands closer to its axis there.
        const drop = Math.min(3, 20 - TICK_FONT_PX * larger * 0.97);
        xLabels.forEach(({ text }) => text?.setAttribute('y', String(drop)));
        xLabels.forEach(({ text }, i) => { if (past[i]) text?.setAttribute('dx', String(-past[i])); else text?.removeAttribute('dx'); });
        thinAxisLabels(stage, 'y', MIN_TICK_GAP_Y_PX * larger, TICK_CHAR_PX * larger);
        thinAxisLabels(stage, 'x', MIN_TICK_GAP_X_PX * larger, TICK_CHAR_PX * larger, wide, pushed && pushed + 4);
        // In the corner a wide first number of the x axis runs under the lowest
        // one of the y axis: that one stands a little higher there.
        const under = xLabels.some(({ at, text }) => text && !text.hasAttribute('display') && at - wide(text.textContent ?? '') / 2 < -8 * larger);
        for (const t of stage.querySelectorAll('g.y.axis g.tick')) {
            const text = t.querySelector('text');
            if (under && tickPlace(t, 'y') > height - 40 - 4 * larger) text?.setAttribute('y', String(-5 * larger)); else text?.removeAttribute('y');
        }
        const room = Y_LABEL_PX + addLeft;
        for (const text of stage.querySelectorAll<SVGTextElement>('g.y.axis g.tick text')) {
            text.removeAttribute('textLength');
            const label = text.textContent ?? '';
            if (!ruler || wide(label) <= room) continue;
            text.setAttribute('lengthAdjust', 'spacingAndGlyphs');
            text.setAttribute('textLength', String(room));
        }
    };
    writeTicks();
    // Measured now that they are written: numbers narrower than the room kept
    // for them give the rest of it to the plot.
    if (!polar && ruler) {
        const shown = Array.from(stage.querySelectorAll('g.y.axis g.tick text:not([display])'), text => wide(text.textContent ?? ''));
        const labels = Math.max(Y_LABEL_MIN_PX * larger, ...shown);
        if (labels < Y_LABEL_PX * larger - 2) {
            setSides(labels);
            chart = draw();
            drawn = chart;
        }
    }

    // The page keeps the wheel and the one-finger scroll; the graph takes a
    // Ctrl/⌘ wheel, two fingers and a mouse drag (plotGestures.ts).
    settlePlotGestures(stage, chart);

    writeTicks();
    chart.on('after:draw', writeTicks);

    // Now that the curve exists in the DOM, assert it is actually a curve. A
    // flat or NaN-filled line renders without complaint, so this is the only
    // place the failure is visible to anything but the learner.
    validatePlotRender(stage, height, data.flatMap((d, index) => {
        const e = d as Record<string, unknown>;
        return e && typeof e.fn === 'string' && (e.fnType === undefined || e.fnType === 'linear')
            ? [{ index, label: e.fn }] : [];
    }));

    // function-plot marks each stretch of a curve that is outside the window with
    // a dot just above the top edge, and a thick round line shows those as a
    // flat line along it: a demand curve that "levels off" at the ceiling.
    const dropOutside = () => {
        for (const path of stage.querySelectorAll('path.line')) {
            const d = path.getAttribute('d') ?? '';
            const inside = d.replace(/ M \S+ -([\d.]+) v \1(?= M|$)/g, '');
            if (inside !== d) path.setAttribute('d', inside);
        }
    };
    dropOutside();
    chart.on('after:draw', dropOutside);

    // Where the curves meet, cross an axis or turn, named on hover, tap or
    // the arrow keys (plotKeyPointLayer.ts), and under the graph its key with
    // the values a learner can ask of it (plotReadoutLayer.ts). Not in a
    // question: there the crossing or the value may be the answer. Nor in a
    // thumbnail, which nothing can reach.
    if (ctx.inQuestion || ctx.thumbnail) return;
    const xAxis = options.xAxis && typeof options.xAxis === 'object' ? options.xAxis as Record<string, unknown> : {};
    const evaluate = (d: Record<string, unknown>, prop: string, vars: Record<string, number>) => EvalBuiltIn(d, prop, vars);
    // The stage is a group here, not a picture (it holds the Values controls),
    // so the drawing's tick numbers would be read out one by one: the picture
    // is said by the stage's description and the points by their live region.
    (stage.querySelector('svg.function-plot') ?? stage.querySelector('svg'))?.setAttribute('aria-hidden', 'true');
    const points = attachKeyPoints({ stage, chart, data, evaluate, xLog: xAxis.type === 'log', palette: ctx.palette, keep: ctx.keep });
    let readouts: () => void;
    try {
        readouts = attachReadouts({ el, stage, chart, data, evaluate, palette: ctx.palette, keep: ctx.keep, onDots: points.setValuePoints, namedPoints: points.named, unpin: points.unpin, onEmptyTap: points.onEmptyTap });
    } catch (err) {
        points.detach();
        throw err;
    }
    return () => {
        try { points.detach(); } finally { readouts(); }
    };
};

export default renderPlot;
