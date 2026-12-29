import { authorColour, HUE_WORDS, luminance, parseColor, type VisualPalette } from './palette';
import { chartUnits } from './sanitizeVega';

/**
 * What the app knows about a chart and its author cannot: which axis really
 * counts, how wide the card is, and which page the colours land on. The author
 * says what is drawn and what it means; these three are settled here.
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const inlineRows = (data: unknown): Obj[] =>
    isObj(data) && Array.isArray(data.values) ? data.values.filter(isObj) : [];
const markOf = (unit: Obj): string => String(isObj(unit.mark) ? unit.mark.type : unit.mark ?? '');

/** The spec and every layer in it, as written (chartUnits gives them merged). */
function parts(spec: Obj): Obj[] {
    return [spec, ...(Array.isArray(spec.layer) ? spec.layer.filter(isObj).flatMap(parts) : [])];
}

const looksLikeYear = (v: number) => Number.isInteger(v) && v >= 1000 && v < 3000;

/**
 * A line or an area over numbers is drawn on a number axis. As categories,
 * 1990, 2010 and 2025 stand equally far apart, so a slope that flattens looks
 * steady; as dates, a bare 1990 is 1.99 seconds after 1 January 1970. A bar
 * needs its categories and is left alone. Years lose their thousands comma, and
 * the axis starts and stops where the data does.
 */
export function straightenNumberAxis(spec: Obj): void {
    const units = chartUnits(spec);
    if (!units.some(u => ['line', 'area', 'trail'].includes(markOf(u)))) return;
    // A band behind a period (`x` to `x2`) or a level has no categories to keep.
    const band = (u: Obj) => markOf(u) === 'rect' && isObj(u.encoding) && (isObj(u.encoding.x2) || !isObj(u.encoding.x));
    if (units.some(u => ['bar', 'rect', 'tick', 'boxplot'].includes(markOf(u)) && !band(u))) return;
    const all = parts(spec);
    const rows = all.flatMap(p => inlineRows(p.data));
    const defs = all.map(p => (isObj(p.encoding) ? p.encoding.x : null)).filter(isObj).filter(d => typeof d.field === 'string');
    const seen = new Set<number>();
    // Years counted out by a sequence are on a number axis already.
    for (const { data } of all) {
        const run = isObj(data) && isObj(data.sequence) ? data.sequence : null;
        if (!run || ![run.start, run.stop].every(v => typeof v === 'number' && looksLikeYear(v))) continue;
        for (const def of defs) if (def.field === run.as && def.axis !== null) def.axis = { format: 'd', ...(isObj(def.axis) ? def.axis : {}) };
    }
    for (const def of defs) {
        if (def.sort || def.bin || def.aggregate) return;
        const values = rows.filter(r => (def.field as string) in r).map(r => r[def.field as string]);
        if (!values.length) return;
        for (const v of values) {
            const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
            if (!Number.isFinite(n) || (def.type === 'temporal' && !(typeof v === 'number' && looksLikeYear(n)))) return;
            seen.add(n);
        }
    }
    if (!defs.length || seen.size < 3) return;
    const years = [...seen].every(looksLikeYear);
    // School months 9, 10, 11, 12, 1, 2 are an order, not a scale.
    if (!years && defs.some(d => d.type !== 'quantitative') && [...seen].some((v, i, all) => i > 0 && v < all[i - 1])) return;
    const ends = all.map(p => (isObj(p.encoding) && isObj(p.encoding.x2) ? p.encoding.x2.field : null));
    for (const field of new Set([...defs.map(d => d.field), ...ends])) {
        if (typeof field === 'string') for (const row of rows) if (typeof row[field] === 'string') row[field] = Number(row[field]);
    }
    for (const def of defs) {
        const axis = isObj(def.axis) ? { ...def.axis } : {};
        if (def.type !== 'quantitative') {
            // The points the author gave stay the ones that are named.
            if (seen.size <= 12) axis.values ??= [...seen].sort((a, b) => a - b);
            delete axis.labelAngle;
            delete axis.format;
            delete def.timeUnit;
            def.type = 'quantitative';
        }
        if (years) axis.format = 'd';
        if (def.axis !== null) def.axis = axis;
        const scale: Obj = { zero: false, nice: false, ...(isObj(def.scale) ? def.scale : {}) };
        // A scale for dates or categories goes; one the author chose for numbers stays.
        if (!['linear', 'log', 'pow', 'sqrt', 'symlog'].includes(String(scale.type))) delete scale.type;
        def.scale = scale;
    }
}

/**
 * A row written twice counts twice in a stacked area: the band bulges at that
 * year and nothing says so. Where rows are counted or summed a repeat is a
 * second case, so only a plain stacked area is cleaned.
 */
export function dropRepeatedRows(spec: Obj): void {
    const units = chartUnits(spec);
    if (!units.some(u => markOf(u) === 'area') || !units.every(u => ['line', 'area', 'rule', 'text'].includes(markOf(u)))) return;
    const counts = units.some(u => Object.values(isObj(u.encoding) ? u.encoding : {}).some(d => isObj(d) && (d.aggregate || d.bin))
        || (Array.isArray(u.transform) ? u.transform : []).some(t => !isObj(t) || !('calculate' in t || 'filter' in t)));
    if (counts) return;
    for (const part of parts(spec)) {
        if (!isObj(part.data) || !Array.isArray(part.data.values)) continue;
        const seen = new Set<string>();
        part.data = {
            ...part.data,
            values: part.data.values.filter((row) => {
                const key = JSON.stringify(row);
                return !seen.has(key) && !!seen.add(key);
            }),
        };
    }
}

const COLOUR_CHANNELS = ['color', 'fill', 'stroke'];
/** Room for a legend beside the plot. */
const LEGEND_BESIDE = 560;

/** Where the key goes: beside the plot on a wide card, under it in whole columns on a narrow one. */
export function legendLayout(spec: Obj, width: number): Obj {
    const labels = new Set<string>();
    for (const part of parts(spec)) {
        if (!isObj(part.encoding)) continue;
        for (const channel of COLOUR_CHANNELS) {
            const def = part.encoding[channel];
            if (!isObj(def)) continue;
            // The author cannot see the card, so where the key goes is not theirs to know.
            if (isObj(def.legend) && def.legend.orient !== 'none') {
                const { orient: _o, columns: _c, direction: _d, offset: _f, ...rest } = def.legend;
                def.legend = rest;
            }
            if (typeof def.field !== 'string' || def.type === 'quantitative') continue;
            for (const row of chartUnits(spec).flatMap(u => inlineRows(u.data))) {
                if (def.field in row) labels.add(String(row[def.field]));
            }
        }
    }
    if (width >= LEGEND_BESIDE) return { orient: 'right', offset: 16, labelLimit: Math.round(width * 0.3) };
    const longest = Math.max(4, ...[...labels].map(l => l.length));
    const columns = Math.max(1, Math.min(labels.size || 1, Math.floor(width / (longest * 7 + 34))));
    return { orient: 'bottom', offset: 12, columns, labelLimit: width - 40 };
}

/** Every colour the author wrote, moved to the page it is read on. */
export function themeChartColours(spec: Obj, palette: VisualPalette): void {
    const themed = (raw: unknown, text: boolean): unknown => (typeof raw === 'string' ? authorColour(raw, palette, text) : raw);
    const inkOf = (raw: unknown) => { const rgb = typeof raw === 'string' ? parseColor(raw) : null; return rgb ? luminance(rgb) : NaN; };
    // Dark words on the cells of a heatmap are read on the cells, which keep their
    // colours, and so is the dark half of a dark-and-white pair.
    const cells = chartUnits(spec).some(u => markOf(u) === 'rect' && isObj(u.encoding) && COLOUR_CHANNELS.some(c => isObj((u.encoding as Obj)[c]) && 'field' in ((u.encoding as Obj)[c] as Obj)));
    const words = (raw: unknown, pair: unknown[] = []) => (inkOf(raw) < 0.05 && (cells || pair.some(c => inkOf(c) > 0.85)) ? raw : themed(raw, true));
    for (const part of parts(spec)) {
        const text = markOf(part) === 'text';
        if (isObj(part.mark)) {
            const mark = { ...part.mark };
            for (const key of COLOUR_CHANNELS) if (key in mark) mark[key] = text ? words(mark[key]) : themed(mark[key], false);
            part.mark = mark;
        }
        if (!isObj(part.encoding)) continue;
        for (const channel of COLOUR_CHANNELS) {
            const def = part.encoding[channel];
            if (!isObj(def)) continue;
            const said = [def, ...[def.condition].flat()].filter((c): c is Obj => isObj(c) && 'value' in c), pair = said.map(c => c.value);
            for (const c of said) c.value = text ? words(c.value, pair) : themed(c.value, false);
            if (!isObj(def.scale)) continue;
            const scale: Obj = { ...def.scale };
            // A ramp means something by its order, and moving one stop breaks it:
            // only colours for categories are moved, or named hues.
            const range = scale.range;
            if (Array.isArray(range) && (def.type === 'nominal' || range.every(c => typeof c === 'string' && HUE_WORDS.includes(c.trim().toLowerCase())))) {
                scale.range = range.map(c => themed(c, text));
            }
            // A named scheme for categories was made for white paper; the app's
            // own ramp is stepped for this page.
            if (def.type === 'nominal') delete scale.scheme;
            def.scale = scale;
        }
    }
}
