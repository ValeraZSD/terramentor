/**
 * What the walk says: a date, the section and the count in the sky, each up only
 * while it is true and only if there is time to read it, and the lines that
 * explain the finished picture.
 */
import { k } from '../../../i18n';
import type { ProjectCompletion } from '../../../types';
import type { SummaryText } from '../summary';
import type { Plan } from './plan';
import type { Ring } from './ring';
import { clamp, sum } from './sphere';
import type { Walk } from './types';

/** A piece of a line; the year is set smaller and quieter than the month. */
export interface Piece { text: string; quiet: boolean }
export interface Caption {
    pieces: Piece[];
    from: number;
    to: number;
    /** It replaces, or is replaced by, a neighbour at once: no fade between the two. */
    cutIn: boolean;
    cutOut: boolean;
}
export interface Sky { dates: Caption[]; names: Caption[] }

const plain = (text: string): Piece[] => [{ text, quiet: false }];

type Ranges = Intl.DateTimeFormat & { formatRangeToParts?: (a: Date, b: Date) => Intl.DateTimeFormatPart[] };

/** A stretch of days in the reader's language: days for a course of a month, months for a longer one. */
export function dayRange(locale: string, first: string, last: string, byDay: boolean): Piece[] {
    const [a, b] = [first, last].map(d => new Date(`${d}T12:00:00Z`));
    const oneMonth = first.slice(0, 7) === last.slice(0, 7);
    const fmt = new Intl.DateTimeFormat(locale, {
        month: oneMonth ? 'long' : 'short', ...(byDay ? { day: 'numeric' } : { year: 'numeric' }), timeZone: 'UTC',
    }) as Ranges;
    const parts = fmt.formatRangeToParts ? fmt.formatRangeToParts(a, b) : fmt.formatToParts(b);
    const out: Piece[] = [];
    for (const { type, value } of parts) {
        const quiet = type === 'year';
        const before = out[out.length - 1];
        if (before && before.quiet === quiet) before.text += value; else out.push({ text: value, quiet });
    }
    return out;
}

interface Named { names: string[]; from: number; to: number }
interface Run extends Named { inside: [string, number][]; before?: string }

/** How long all the names together must be up; fewer would look like a choice. */
const ENOUGH = 0.85;
const JOURNEY = 7.3;

/** Every step's day; one nobody dated takes its neighbour's. */
function knownDays(plan: Plan): string[] | null {
    const first = plan.steps.find(s => s.day)?.day;
    if (!first) return null;
    let last = first;
    return plan.steps.map(s => (last = s.day ?? last));
}

/** Sections along the line, a glimpse of one folded into its neighbour. */
function sectionNames(plan: Plan, at: number[], over: number): Named[] {
    const { stops, steps, each, start } = plan;
    const n = stops.length;
    const main = stops.map(stop => {
        const seen = new Map<string | null, number>();
        for (const i of stop.of) seen.set(steps[i].section, (seen.get(steps[i].section) ?? 0) + 1);
        const [name, count] = [...seen].sort((a, b) => b[1] - a[1])[0];
        return count >= stop.of.length * 0.6 ? name : null;
    });
    // Read on an even clock first: whether there is time for a name must not hang on one quick leg.
    const even = (i: number) => (each ? start + JOURNEY * i / n : i < n ? at[i] : over);
    const runs: Run[] = [];
    for (let a = 0, b; a < n; a = b) {
        for (b = a + 1; b < n && main[b] === main[a]; b++);
        const name = main[a];
        runs.push({ names: name ? [name] : [], from: even(a), to: even(b), inside: name ? [[name, b - a]] : [] });
    }
    const only = (r: Run | undefined) => r?.names[0];
    for (let i = 0; i < runs.length;) {
        const run = runs[i];
        const next = runs[i + 1];
        if (next && only(next) === only(run)) {
            run.to = next.to;
            run.inside.push(...next.inside.filter(([name]) => name !== only(run)));
            runs.splice(i + 1, 1);
        } else if (run.to - run.from < 0.75 && runs.length > 1 && (run.names.length || each)) {
            if (i) {
                runs[i - 1].to = run.to;
                runs[i - 1].inside.push(...run.inside);
                runs.splice(i, 1);
                i--;
            } else {
                next.from = run.from;
                next.before = only(run) ?? next.before;
                next.inside.push(...run.inside);
                runs.splice(0, 1);
            }
        } else i++;
    }
    // Two sections studied side by side are named together.
    for (let i = 0; i < runs.length; i++) {
        const run = runs[i];
        const name = only(run);
        const others = run.inside.filter(([other, count]) => other !== name && count > 1).map(([other]) => other);
        if (!name || !others.length) continue;
        while (runs[i + 1] && (only(runs[i + 1]) === name || others.includes(only(runs[i + 1]) ?? ''))) {
            run.to = runs[i + 1].to;
            runs.splice(i + 1, 1);
        }
        if (others[0].length + name.length < 34) run.names = run.before === others[0] ? [others[0], name] : [name, others[0]];
    }
    if (each) {
        const real = (t: number) => { const j = Math.round((t - start) / JOURNEY * n); return j < n ? at[j] : over; };
        for (const run of runs) { run.from = real(run.from); run.to = real(run.to); }
    }
    let named: Named[] = runs.flatMap((run, i) => (run.names.length ? [{
        names: run.names,
        from: i ? run.from - 0.1 : start - 0.15,
        to: i < runs.length - 1 ? run.to - 0.1 : run.to,
    }] : []));
    named.forEach((v, i) => {
        const next = named[i + 1];
        if (!next || next.from - v.to >= 0.2 || v.to - v.from >= 1.05) return;
        const more = Math.min(1.05 - v.to + v.from, next.to - next.from - 1.05, 0.4);
        if (more > 0) { v.to += more; next.from += more; }
    });
    named = named.filter(v => v.to - v.from >= 0.7);
    if (sum(named.map(v => v.to - v.from)) < ENOUGH * (plan.end - plan.start)) return [];
    // A name must be true while it is up.
    const untrue = named.some(v => {
        const under = main.filter((_, i) => at[i] >= v.from && at[i] < v.to);
        return under.length > 1 && under.filter(name => name && v.names.includes(name)).length < under.length * 0.6;
    });
    return untrue ? [] : named;
}

/** A long course in two or three stretches of sections, cut where a section ends. Null when that would not be true. */
function sectionStretches(plan: Plan, over: number): { first: string; last: string; from: number; to: number; steps: number[] }[] | null {
    const { steps, beat, start, end } = plan;
    const n = steps.length;
    const order = [...new Set(steps.map(s => s.section))].filter((s): s is string => !!s);
    let q = 0;
    const until = order.map(name => (q += steps.filter(s => s.section === name).length));
    if (q !== n) return null;
    const lit = beat.map((t, i) => ({ t, section: order.indexOf(steps[i].section!) })).sort((a, b) => a.t - b.t);
    const when = (i: number) => lit[i].t + 0.1;
    const readable = (cuts: number[]) => [start + 0.1, ...cuts.map(when), end + 0.5].every((t, i, all) => !i || t - all[i - 1] >= 1.4);
    const ends = until.slice(0, -1);
    let cuts: number[] = [];
    let least = 1e9;
    for (const a of ends) {
        for (const b of ends) {
            const d = Math.abs(a - n / 3) + Math.abs(b - n * 2 / 3);
            if (b > a && d < least && readable([a, b])) { least = d; cuts = [a, b]; }
        }
    }
    if (!cuts.length) {
        for (const a of ends) {
            const d = Math.abs(a - n / 2);
            if (d < least && readable([a])) { least = d; cuts = [a]; }
        }
    }
    const from = [0, ...cuts];
    const part = (i: number) => { let p = from.length - 1; while (from[p] > i) p--; return p; };
    const home = order.map((_, j) => part(j ? until[j - 1] : 0));
    if (lit.filter(({ section }, i) => home[section] !== part(i)).length >= n * 0.45) return null;
    const on = (i: number) => (i < from.length ? when(from[i]) : over);
    return from.map((_, i) => {
        const names = order.filter((_, j) => home[j] === i);
        return {
            first: names[0], last: names[names.length - 1],
            from: i ? on(i) : start - 0.15, to: on(i + 1),
            steps: steps.flatMap((s, q) => (home[order.indexOf(s.section!)] === i ? [q] : [])),
        };
    });
}

/** The stretches of time the line really goes through, neighbours read as one when there is no time for both. */
function datesAlong(plan: Plan, at: number[], days: string[], unit: (day: string) => string): { at: number; first: string; last: string }[] {
    const { stops, each, few, beat, end } = plan;
    const parts: { part: number; at: number; a: number; b: number }[] = [];
    stops.forEach((s, i) => {
        const before = parts[parts.length - 1];
        const a = Math.min(...s.of);
        const b = Math.max(...s.of);
        if (before && !each && before.part === s.part) { before.a = Math.min(before.a, a); before.b = Math.max(before.b, b); }
        else parts.push({ part: s.part, at: few ? beat[i] + 0.01 : at[i], a, b });
    });
    if (!each) {
        parts.forEach((v, i) => {
            const of = stops.filter(s => s.part === v.part).flatMap(s => s.of).sort((a, b) => a - b);
            const odd = Math.floor(of.length * 0.06);
            if (!odd || parts.filter(w => w.part === v.part).length > 1) return;
            if (i) v.a = of[odd];
            if (i < parts.length - 1) v.b = of[of.length - 1 - odd];
        });
    }
    const out: { at: number; first: string; last: string }[] = [];
    for (const v of parts) {
        const before = out[out.length - 1];
        const [first, last] = [days[v.a], days[v.b]];
        const same = before && unit(first) === unit(before.last) && unit(last) === unit(before.last);
        if (before && (same || v.at - before.at < (few ? 0.55 : 0.95))) before.last = last;
        else out.push({ at: v.at, first, last });
    }
    if (out.length > 1 && end + 0.5 - out[out.length - 1].at < 0.7) {
        const last = out.pop()!;
        out[out.length - 1].last = last.last;
    }
    return out;
}

export function skyWords(plan: Plan, walk: Walk, text: SummaryText, locale: string, calendarDays: number): Sky {
    const { steps, stops, beat, arrive, each, few, brief, start, end } = plan;
    const n = stops.length;
    const over = end + plan.linger;
    const at = each && !few ? arrive.map((v, i) => (i ? beat[i] + 0.2 : v)) : arrive;
    const days = knownDays(plan);
    const byDay = calendarDays < 32;
    const unit = (day: string) => (byDay ? day : day.slice(0, 7));
    const caption = (pieces: Piece[], from: number, to: number): Caption => ({ pieces, from, to, cutIn: false, cutOut: false });

    const lead = few ? 0.06 : 0.1;
    let dates = days ? datesAlong(plan, at, days, unit).map((v, i, all) => caption(
        dayRange(locale, v.first, v.last, byDay),
        i ? v.at - lead : 0.55,
        all[i + 1] ? all[i + 1].at - lead : over,
    )) : [];

    // A deck's cards met somewhere else come first and have no day: the sky has none either.
    const firstDated = steps.findIndex(s => s.day);
    if (firstDated > 0) {
        const from = beat[firstDated];
        dates = dates.filter(v => v.to - from >= 0.7).map(v => ({ ...v, from: Math.max(v.from, from) }));
    }

    let names: Caption[] = [];
    if (few) {
        names = steps.map((s, i) => caption(plain(s.title),
            i ? beat[i] - 0.05 : Math.min(0.75, start - 0.15), i < n - 1 ? beat[i + 1] - 0.05 : over)).filter(v => v.pieces[0].text);
    } else if (!walk.deck && !brief && new Set(steps.map(s => s.section)).size > 1) {
        const found = sectionNames(plan, at, over);
        names = found.map(v => caption(plain(v.names.join(' · ')), v.from, v.to));
        if (!found.length && !each) {
            const parts = sectionStretches(plan, over);
            const said = parts?.map(p => (p.first === p.last ? p.first : text.t('{{first}} to {{last}}', { first: p.first, last: p.last })));
            if (parts && said!.every(s => s.length < 44)) {
                names = parts.map((p, i) => caption(plain(said![i]), p.from, p.to));
                if (days) {
                    dates = parts.map((p, i) => {
                        const odd = Math.floor(p.steps.length * 0.06);
                        return caption(dayRange(locale, days[i ? p.steps[odd] : 0],
                            days[i + 1 < parts.length ? p.steps[p.steps.length - 1 - odd] : steps.length - 1], byDay),
                        i ? p.from : 0.55, p.to);
                    });
                }
            }
        }
        // A section's name comes up as the first topic under it lights.
        if (each) {
            const lit = [...beat].sort((a, b) => a - b);
            found.forEach((v, i) => {
                const q = steps.findIndex(s => s.section && v.names.includes(s.section));
                if (!i || q <= 0 || Math.abs(lit[q] + 0.1 - v.from) >= 0.7) return;
                if (names[i].from - names[i - 1].to < 0.3) names[i - 1].to = lit[q] + 0.1;
                names[i].from = lit[q] + 0.1;
            });
        }
    }
    together(dates, names, plan);
    return { dates, names };
}

/** Date, name and count change at the same moment, so nothing blinks out between two of them. */
function together(dates: Caption[], names: Caption[], { start, end, whole }: Plan): void {
    for (const name of names) {
        const date = dates.find(d => d.from > 0.6 && Math.abs(d.from - name.from) < 0.3);
        if (!date || name.from <= start) continue;
        const nameBefore = names.find(v => v !== name && Math.abs(v.to - name.from) < 0.02);
        const dateBefore = dates.find(d => d !== date && Math.abs(d.to - date.from) < 0.02);
        if (nameBefore) nameBefore.to = name.from;
        date.from = name.from;
        if (dateBefore) dateBefore.to = name.from;
    }
    for (const line of [dates, names]) {
        line.forEach((v, i) => {
            const next = line[i + 1];
            if (next && next.from - v.to < 0.22) { v.to = next.from; v.cutOut = next.cutIn = true; }
        });
        // A count that runs in ticks takes the words with it.
        if (whole <= 60) continue;
        for (const v of line) {
            for (const edge of ['from', 'to'] as const) if (v[edge] > start + 0.5 && v[edge] < end) v[edge] = onTick(v[edge]);
        }
    }
}

const TICKS = 9;
const onTick = (t: number) => Math.ceil((t - 0.1) * TICKS - 1e-6) / TICKS + 0.1;

/** How many are lit after `t` seconds, as the count in the sky says it. */
export function countAt(plan: Plan, t: number): number {
    const { whole, start, end, few, tally } = plan;
    const seen = whole > 60 && t < end + 0.5
        ? Math.max(Math.min(t + 0.06, start + 0.4), Math.floor((t - 0.1) * TICKS + 1e-4) / TICKS)
        : few ? t + 0.05 : t > end + 0.3 ? t : Math.max(Math.min(t + 0.04, start + 0.3), t - 0.1);
    let count = 0;
    for (const [at, more] of tally) if (at <= seen + 1e-6) count += more;
    return clamp(count, tally[0][1], whole);
}

/** "12 of 48 topics", or null when there is only one. */
export function countText(plan: Plan, walk: Walk, text: SummaryText, done: number): string | null {
    if (plan.whole < 2) return null;
    const values = { count: plan.whole, done: text.num(done), total: text.num(plan.whole) };
    if (walk.deck) return text.t('{{done}} of {{total}} cards', values);
    const { length } = walk.skipped;
    return length
        ? text.t('{{completed}} of {{count}} topics finished', { count: plan.whole + length, completed: values.done })
        : text.t('{{done}} of {{total}} topics', values);
}

/** A number stays on the line of the word it counts. */
export const glued = (says: string) => says.replace(/(\d) (?=\p{L})/gu, '$1\u00a0');

/** What the coloured land and the line are; one topic's land needs no telling. */
function marksLine(plan: Plan, walk: Walk, text: SummaryText): string {
    const { t, num } = text;
    if (walk.deck) {
        const cards = walk.cardsPerField;
        return cards > 1
            ? t('This planet is your deck. Each coloured field is {{cards}} cards, and the line is the order you met them in.', { count: cards, cards: num(cards) })
            : t('This planet is your deck. Each coloured field is a card, and the line is the order you met them in.');
    }
    if (plan.steps.length < 2) return '';
    return plan.each
        ? t('Each coloured field is a topic, and the line is your route, from the circle to the tick.')
        : t('Each coloured field is a topic, and the line follows your route, from the circle to the tick.');
}

/** What the land is, and whose the rest of it. */
export const landLine = (plan: Plan, walk: Walk, text: SummaryText): string =>
    glued([marksLine(plan, walk, text), plan.others && text.t('Grey land is your other courses.')].filter(Boolean).join(' '));

/** By the study clock, or by the things done when the clock did not see the whole course. */
const BAR: Record<string, string> = {
    'day spoke': k('Each bar is a day, longer for more study.'),
    'day arc': k('Each bar is a day, thicker for more study.'),
    'hour spoke': k('Each bar is an hour, longer for more study.'),
    'hour arc': k('Each bar is an hour, thicker for more study.'),
    'day spoke count': k('Each bar is a day, longer when you did more.'),
    'day arc count': k('Each bar is a day, thicker when you did more.'),
    'hour spoke count': k('Each bar is an hour, longer when you did more.'),
    'hour arc count': k('Each bar is an hour, thicker when you did more.'),
};
const REST: Record<string, string> = {
    'day spoke': k('Grey dots are days off.'),
    'day arc': k('Empty bars are days off.'),
    'hour spoke': k('Grey dots are hours off.'),
    'hour arc': k('Empty bars are hours off.'),
};

/** What the ring's bars are, and what its empty ones are. */
export function ringLine(ring: Ring, text: SummaryText, clock: (time: string) => string): string {
    const { t, num } = text;
    const { bars, unit, per, arcs, timed } = ring;
    if (bars.length < 2) {
        return unit === 'hour' ? t('The ring is your hour of study, {{from}} to {{to}}.', { from: clock(ring.from), to: clock(ring.to) }) : '';
    }
    // A minute with nothing written down is not a minute off.
    if (unit === 'minute') {
        return per > 1 ? t('Each bar is {{minutes}} minutes.', { count: per, minutes: num(per) }) : t('Each bar is a minute.');
    }
    const shape = `${unit} ${arcs ? 'arc' : 'spoke'}`;
    const many = per > 1;
    const bar = !many ? t(BAR[timed ? shape : `${shape} count`])
        : timed ? t('Each bar is {{days}} days, longer for more study.', { count: per, days: num(per) })
            : t('Each bar is {{days}} days, longer when you did more.', { count: per, days: num(per) });
    if (bars.every(Boolean)) return bar;
    return `${bar} ${many ? t('A grey dot is {{days}} days off.', { count: per, days: num(per) }) : t(REST[shape])}`;
}

/** The small lines under the numbers, each a full sentence or two. */
export function explain(plan: Plan, walk: Walk, ring: Ring, text: SummaryText, clock: (time: string) => string): string[] {
    const missing = plan.own ? 0 : walk.steps.length - plan.steps.length;
    return [
        landLine(plan, walk, text),
        glued([
            ringLine(ring, text, clock),
            missing > 0 && text.t('{{topics}} topics have no place on the map yet.', { count: missing, topics: text.num(missing) }),
        ].filter(Boolean).join(' ')),
    ].filter(Boolean);
}

/** How long it took and how that sat against the plan, short enough to stand under the globe. */
export function shortStory({ span, schedule }: Pick<ProjectCompletion, 'span' | 'schedule'>, text: SummaryText): string {
    const { t, num } = text;
    const out: string[] = [];
    if (span) {
        const { calendarDays, studyDays } = span;
        const values = { count: calendarDays, days: num(calendarDays), studyDays: num(studyDays) };
        out.push(calendarDays < 2 ? t('Started and finished in one day.')
            : studyDays >= calendarDays ? t('Studied on every one of {{days}} days.', values)
                : t('Studied on {{studyDays}} of {{days}} days.', values));
    }
    const early = schedule?.daysEarly ?? null;
    if (early !== null) {
        out.push(early > 0 ? t('Finished {{days}} days early.', { count: early, days: num(early) })
            : early < 0 ? t('That is {{days}} days past the date you set.', { count: -early, days: num(-early) })
                : t('Exactly on the date you set.'));
    }
    return glued(out.join(' '));
}
