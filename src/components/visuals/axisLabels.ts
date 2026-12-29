/** What the labels of an axis say, and which are written when there is no room for all of them. */
import { superscript } from './plotKeyPoints';

/**
 * A tick's own text, or a power of ten where function-plot's would be a string
 * of zeros, "1e-25" or a letter few learners know (1P for 10¹⁵): zoomed far
 * out, 10³⁵ was cut off to read as 10¹¹. `mark`: the reader's decimal mark, as
 * the coordinates on the graph have it: 1.125 on the axis, typed into a box
 * where a point parts thousands, is 1125. `gap`: how far the nearest tick is
 * (tickGaps), so the digits reach it and stop: 10⁹ and 10⁹ + 10⁻⁶ differ, and
 * rounding past it never shows.
 */
export function tickText(v: number, written: string, mark = '.', gap = 0): string {
    const size = Math.abs(v);
    if (size !== 0 && (size >= 1e9 || size < 1e-4)) {
        const power10 = (n: number) => Math.floor(Math.log10(n) + 1e-9);
        // With no other tick, 15 digits: all a double holds whole.
        const digits = gap > 0 ? Math.min(17, Math.max(0, power10(size) - power10(gap))) : 14;
        const [m, e] = v.toExponential(digits).split('e');
        const lead = String(Number(m)).replace('-', '−').replace('.', mark), power = `10${superscript(Number(e))}`;
        return lead === '1' ? power : lead === '−1' ? `−${power}` : `${lead}×${power}`;
    }
    // function-plot keeps six digits: 1,000,001 and 1,000,002 were both 1M.
    if (size >= 1e6 && Number.isInteger(v)) written = `${v / 1e6}M`;
    // 1965 is a year as often as an amount, and "1.965k" is neither.
    if (size >= 1000 && size < 10000) written = String(Number(v.toPrecision(12)));
    // A whole tick has a minus sign (U+2212) and a fractional one a hyphen: one axis, one sign.
    return written.replace(/^-/, '−').replace('.', mark);
}

/** How far each value is from the nearest other one, 0 where there is none. */
export function tickGaps(values: number[]): number[] {
    return values.map(v => {
        const gap = Math.min(...values.filter(w => w !== v).map(w => Math.abs(w - v)));
        return Number.isFinite(gap) ? gap : 0;
    });
}

/** One tick: its place along the axis in px, and its value. */
export interface AxisTick { at: number; value: number }

/**
 * The ticks (left to right, or top to bottom) that keep their label when two
 * labels need `room` px between them. Chosen by value, never by which tick is
 * first in view, so a pan does not move every label to another number: every
 * nth counted from 0 on an even axis; on a log axis the powers of ten (every
 * nth power where even those are too close), then 2 and 5 between them; in a
 * view inside one power (2 to 9), every nth of its leading digits.
 */
export function labelledTicks(ticks: AxisTick[], room: number): boolean[] {
    const gaps = ticks.slice(1).map((p, i) => Math.abs(p.at - ticks[i].at));
    const gap = Math.min(...gaps);
    const all = ticks.map(() => true);
    if (ticks.length < 3 || !(gap > 0)) return all;
    const stride = Math.ceil(room / gap);
    if (stride <= 1) return all;
    const step = (ticks[ticks.length - 1].value - ticks[0].value) / (ticks.length - 1);
    // Even in value and in place: 1, 2, 3 … 10 on a log axis is only the first.
    const even = step !== 0 && Math.max(...gaps) - gap < 1
        && ticks.every((p, i) => Math.abs(p.value - ticks[0].value - i * step) < 1e-6 * Math.abs(step));
    if (!even && ticks.every(p => p.value > 0)) {
        const kept = logLabels(ticks, room);
        if (kept.filter(Boolean).length >= 2) return kept;
    }
    const first = even ? Math.round(ticks[0].value / step) : -Math.max(0, ticks.findIndex(p => p.value === 0));
    return ticks.map((_, i) => (first + i) % stride === 0);
}

function logLabels(ticks: AxisTick[], room: number): boolean[] {
    const parts = ticks.map(p => {
        const power = Math.floor(Math.log10(p.value) + 1e-9);
        return { power, lead: Math.round((p.value / 10 ** power) * 1e6) / 1e6 };
    });
    // The width of one power of ten, from any two ticks: a view may hold only one of them.
    const last = ticks.length - 1;
    const decade = Math.abs(ticks[last].at - ticks[0].at) / Math.log10(Math.max(ticks[last].value, ticks[0].value) / Math.min(ticks[last].value, ticks[0].value));
    // Far out the ticks themselves come every few powers (10⁻²⁰, 10⁻¹⁵, 10⁻¹⁰): counted in those steps.
    const powers = parts.filter(p => p.lead === 1).map(p => p.power).sort((a, b) => a - b);
    const apart = Math.max(1, Math.min(...powers.slice(1).map((p, i) => p - powers[i])));
    const every = Number.isFinite(apart) ? apart : 1;
    const nth = every * Math.max(1, Math.ceil(room / (decade * every) - 1e-9));
    const between = decade * Math.log10(2) >= room;
    if (!powers.length && parts.every(p => p.power === parts[0].power)) {
        const nthLead = Math.max(1, Math.ceil(room / Math.min(...ticks.slice(1).map((p, i) => Math.abs(p.at - ticks[i].at)))));
        return parts.map(p => p.lead % nthLead === 0);
    }
    return parts.map(({ power, lead }) => (lead === 1 ? power % nth === 0 : between && (lead === 2 || lead === 5)));
}
