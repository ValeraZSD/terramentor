import type { TFunction } from 'i18next';
import { AlertTriangle, CalendarX, CheckCircle2, Hourglass, TrendingDown, XCircle } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { k } from '../../i18n';
import type { PaceVerdict, VerdictBand, WeekSoFar, WorkSeries } from '../../types';
import { parseDate } from '../../utils/tree';
import { dateRangeLabel, uiLocale } from '../../utils/locale';

/**
 * One verdict, the same words everywhere it shows: the plan panel, the pill on
 * a Projects card and the line in the course header. The verdict itself is the
 * server's (`judgeDate`, server/paceModel.js); only the words are built here,
 * because server-written text stays English.
 *
 * The pill names the band with an icon and a word, never colour alone. The
 * colours are the status colours the app already uses: green on pace, amber
 * under pace or tight, red out of reach or passed, grey while it is learning.
 */

/**
 * The band's text colour: the pill's words, the headline's icon, the strip's
 * flag on the date and the tick beside a week that is met (on pace's green).
 */
export const TONE_TEXT: Record<VerdictBand, string> = {
    on_pace: 'text-success',
    under_pace: 'text-warning',
    tight: 'text-warning',
    out_of_reach: 'text-danger',
    passed: 'text-danger',
    learning: 'text-secondary',
    done: 'text-success',
    no_date: 'text-secondary',
};

/** The pill's tint behind those words. */
const TINT: Record<VerdictBand, string> = {
    on_pace: 'bg-success-soft',
    under_pace: 'bg-warning-soft',
    tight: 'bg-warning-soft',
    out_of_reach: 'bg-danger-soft',
    passed: 'bg-danger-soft',
    learning: 'bg-fill',
    done: 'bg-success-soft',
    no_date: 'bg-fill',
};

const ICON: Record<VerdictBand, LucideIcon> = {
    on_pace: CheckCircle2,
    under_pace: TrendingDown,
    tight: AlertTriangle,
    out_of_reach: XCircle,
    passed: CalendarX,
    learning: Hourglass,
    done: CheckCircle2,
    no_date: Hourglass,
};

export const LABEL: Record<VerdictBand, string> = {
    on_pace: k("On track"),
    under_pace: k("Behind schedule"),
    tight: k("Needs your best pace"),
    out_of_reach: k("Date out of reach"),
    passed: k("Date passed"),
    learning: k("Too early to tell"),
    done: k("Done"),
    no_date: k("No date"),
};

/** The bands where the date does not fit the learner's pace. */
export const MISSES: ReadonlySet<VerdictBand> = new Set(['under_pace', 'tight', 'out_of_reach']);

/** The verdict a dot is drawn for: one that asks the learner to do something. */
export function dotOf(v: PaceVerdict | null | undefined): PaceVerdict | null {
    return v && (MISSES.has(v.band) || v.band === 'passed') ? v : null;
}

/** The band as a dot's fill, for the corner of the plan button. */
const DOT: Partial<Record<VerdictBand, string>> = {
    under_pace: 'bg-amber-500',
    tight: 'bg-amber-500',
    out_of_reach: 'bg-red-500',
    passed: 'bg-red-500',
};

/**
 * A date that will be missed, where there is no room for its word: a dot on the
 * corner of the button that opens the plan. Only then: a dot on every dated
 * course was a mark nobody could explain (`dotOf`). On a phone the pill took a tab's room
 * ("Dash…"), and its icon alone (a red ✕) read as a close button. The word
 * travels in the button's own name, so it is never colour alone.
 */
export function VerdictDot({ verdict }: { verdict: PaceVerdict }) {
    return (
        <span
            data-verdict={verdict.band}
            aria-hidden="true"
            className={`absolute -top-0.5 -end-0.5 h-2.5 w-2.5 rounded-full ring-0 ring-transparent ring-offset-2 ring-offset-surface ${DOT[verdict.band]}`}
        />
    );
}

export function VerdictPill({ verdict, t, className = '', id }: {
    verdict: PaceVerdict; t: TFunction; className?: string;
    /** For a control that names it in `aria-describedby`. */
    id?: string;
}) {
    const Icon = ICON[verdict.band];
    return (
        <span
            id={id}
            data-verdict={verdict.band}
            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ${TONE_TEXT[verdict.band]} ${TINT[verdict.band]} ${className}`}
        >
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t(LABEL[verdict.band])}
        </span>
    );
}

/**
 * The band's icon in its colour, for beside a sentence that already names the
 * band in words (the plan's headline): a pill there said "On track" twice.
 */
export function VerdictIcon({ verdict, className = '' }: { verdict: PaceVerdict; className?: string }) {
    const Icon = ICON[verdict.band];
    // The pill's text colour only: no tint behind a bare icon.
    return <Icon className={`shrink-0 ${TONE_TEXT[verdict.band]} ${className}`} aria-hidden="true" />;
}

/**
 * A weekly amount as it is read: whole numbers from 3 up ("25 a week"), one
 * decimal below that, where "0.4 a week" and "0 a week" say different things.
 * Anything above zero stays above it: one topic left in half a year is 0.1, not
 * "needs 0 a week".
 */
export function perWeek(x: number | null | undefined): number {
    if (x == null || !Number.isFinite(x)) return 0;
    if (x >= 3) return Math.round(x);
    return x > 0 ? Math.max(0.1, Math.round(x * 10) / 10) : Math.round(x * 10) / 10;
}

/** "Dec 3", the year only when it is not this year. */
export function shortDay(date: string, today: string): string {
    const sameYear = date.slice(0, 4) === today.slice(0, 4);
    return parseDate(date).toLocaleDateString(uiLocale(), {
        month: 'short', day: 'numeric', timeZone: 'UTC', ...(sameYear ? {} : { year: 'numeric' }),
    });
}

/**
 * One full stop where an abbreviated date ends a sentence: German, French,
 * Russian, Ukrainian and Portuguese short months end in their own "." ("bis
 * zum 17. Dez.."). An ellipsis is left alone.
 */
export function oneStop(sentence: string): string {
    return sentence.replace(/(?<!\.)\.\.(?!\.)/g, '.');
}

type Num = (value: number, options?: { decimals?: number }) => string;
const rate = (num: Num, x: number | null | undefined) => {
    const r = perWeek(x);
    return num(r, { decimals: Number.isInteger(r) ? 0 : 1 });
};

/**
 * Whether the panel's sentences give the best month's rate: only where the
 * date misses the recent pace and the best one is the yardstick (tight, out
 * of reach, or under pace with the best within reach).
 */
export function sentencesGiveBest(band: VerdictBand): boolean {
    return MISSES.has(band);
}

const DAY_MS = 86_400_000;
const dayNum = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / DAY_MS);

/** The bands the plan's strip is drawn for: a date still ahead with work open (the server's STRIP_BANDS, server/paceModel.js). */
export const STRIP_BANDS: ReadonlySet<VerdictBand> = new Set(['on_pace', 'under_pace', 'tight', 'out_of_reach', 'learning']);

/** Where the learner's date falls against the likely-done range. */
export type DatePlace = 'before' | 'inside' | 'after';

/**
 * What the plan's forward strip shows: today, the "likely done" range when
 * there is one (from four weeks of study, and only while the recent pace can
 * finish at all), and the learner's date. Positions are days from today; the
 * strip ends a little past the later of the date and the range's end.
 */
export interface StripFacts {
    dateDay: number;
    range: { from: string; to: string; fromDay: number; toDay: number } | null;
    place: DatePlace | null;
    endDay: number;
    /** "Likely done Feb 22 – May 2", or null without a range. */
    rangeLabel: string | null;
    /** The strip in one sentence, for a screen reader. */
    sentence: string;
    /**
     * Where the strip begins, in days from today: the course's start when it
     * lies in the past (then negative), else 0 and the strip begins today.
     */
    startDay: number;
    /** "Started Nov 1", or null when the strip begins today. */
    startLabel: string | null;
    /**
     * How far the work done reaches, in days from today: the share done laid
     * on the span from the start to the date, so a fill that stops short of
     * Today is behind an even pace and one past it is ahead. Null without a
     * start in the past or without a count.
     */
    doneDay: number | null;
    /**
     * A start still ahead, in days from today, with its "Starts Dec 9": the
     * strip begins today and marks where the course begins. Null otherwise.
     */
    startAhead: { day: number; label: string } | null;
}

/** The course's start (when the strip begins with it) and its work so far. */
export interface StripHistory { start?: string | null; work?: { done: number; total: number } | null }

export function stripFacts(v: PaceVerdict, t: TFunction, num: Num, today: string, history: StripHistory = {}): StripFacts | null {
    if (!STRIP_BANDS.has(v.band) || !v.deadline) return null;
    const dateDay = Math.max(0, dayNum(v.deadline) - dayNum(today));
    // A start today or later adds nothing behind today: the strip begins today.
    const started = history.start && dayNum(history.start) < dayNum(today) ? history.start : null;
    const startDay = started ? dayNum(started) - dayNum(today) : 0;
    const startLabel = started ? t("Started {{date}}", { date: shortDay(started, today) }) : null;
    const startAhead = history.start && dayNum(history.start) > dayNum(today)
        ? { day: dayNum(history.start) - dayNum(today), label: t("Starts {{date}}", { date: shortDay(history.start, today) }) }
        : null;
    const work = history.work;
    const share = work && work.total > 0 ? Math.min(1, Math.max(0, work.done / work.total)) : null;
    const doneDay = started && share != null ? startDay + share * (dateDay - startDay) : null;
    const r = v.ranges.recent;
    const range = r ? { from: r.from, to: r.to, fromDay: dayNum(r.from) - dayNum(today), toDay: dayNum(r.to) - dayNum(today) } : null;
    const place: DatePlace | null = !range ? null
        : dateDay < range.fromDay ? 'before' : dateDay > range.toDay ? 'after' : 'inside';
    // A week at least, so a date due today still has a strip to sit on.
    const endDay = Math.max(7, dateDay, range?.toDay ?? 0, startAhead?.day ?? 0);
    let rangeLabel: string | null = null;
    let sentence: string;
    if (range) {
        const year = range.from.slice(0, 4) !== today.slice(0, 4) || range.to.slice(0, 4) !== today.slice(0, 4);
        const dates = dateRangeLabel(parseDate(range.from), parseDate(range.to), { year });
        rangeLabel = t("Likely done {{dates}}", { dates });
        sentence = place === 'before'
            ? t("Your date comes before the likely-done range, {{dates}}.", { dates })
            : place === 'after'
                ? t("Your date comes after the likely-done range, {{dates}}.", { dates })
                : t("Your date falls inside the likely-done range, {{dates}}.", { dates });
    } else if (dateDay === 0) {
        sentence = t("Your date is today.");
    } else {
        sentence = t("{{n}} days from today to your date.", { count: dateDay, n: num(dateDay) });
    }
    const said = startLabel ?? startAhead?.label;
    if (said) sentence = `${oneStop(`${said}.`)} ${sentence}`;
    return { dateDay, range, place, endDay, rangeLabel, sentence: oneStop(sentence), startDay, startLabel, doneDay, startAhead };
}

/**
 * The strip's day scale, which the chart under it draws on too, so a day sits
 * at the same pixel in both: `x` takes days from today to a position in a box
 * `width` wide (the start at its left edge, in line with the text above it,
 * and a little room past the strip's end), `dayAt` reads a position back as
 * days from today.
 */
export function stripScale(facts: Pick<StripFacts, 'startDay' | 'endDay'>, width: number) {
    const from = facts.startDay;
    const span = (facts.endDay - from) * 1.06;
    return {
        x: (day: number) => (Math.max(0, day - from) / span) * width,
        dayAt: (x: number) => from + (x / Math.max(1, width)) * span,
    };
}

/**
 * The chart's x-axis on the strip's scale, for a box as wide as the strip's:
 * `xOf(i)` places the series' day i (from its first day, `firstDay`),
 * `dayOf(x)` reads a position back as that index, `left` and `right` are the
 * grid's ends (the strip's track runs from its start to the box's right
 * edge), and `dateX` is the flag's place.
 */
export function chartScale(facts: Pick<StripFacts, 'startDay' | 'endDay' | 'dateDay'>, firstDay: string, today: string, width: number) {
    const scale = stripScale(facts, width);
    const offset = dayNum(firstDay) - dayNum(today);
    const left = scale.x(facts.startDay);
    return {
        xOf: (i: number) => scale.x(offset + i),
        dayOf: (x: number) => scale.dayAt(x) - offset,
        left,
        right: Math.max(left + 1, width),
        dateX: scale.x(facts.dateDay),
    };
}

/** One day of the chart under the strip: the work done by its end. */
export interface HistoryPoint { day: string; done: number }

/**
 * The chart under the strip, a burn-up from the course's start to the date:
 * `points` one a day from the start to today, the running count of work done
 * (a change of pace is a change of slope); `span` the days from the start to
 * the date, the chart's width; `ahead` where the recent pace leads from
 * today: the day (from the start) and the count its dashed line ends on,
 * the whole course on the day it would be done, or what it reaches by the
 * date. The same pace the headline judges by, so the two cannot disagree.
 */
export interface PaceChart { points: HistoryPoint[]; span: number; ahead: { day: number; value: number } | null }

/**
 * The chart's data, or null when there is nothing to draw: no series, no
 * date ahead, or nothing done yet (a flat line at nothing says what "0 of
 * 96" already says).
 */
export function paceHistory(series: WorkSeries | null | undefined, work: { done: number; total: number } | null | undefined, deadline: string | null, recent: number | null): PaceChart | null {
    if (!series || !work || !(work.total > 0) || !deadline) return null;
    const from = dayNum(series.from);
    const days = dayNum(series.to) - from;
    const span = dayNum(deadline) - from;
    if (!(days >= 0) || !(span >= days) || !(span > 0)) return null;
    const byDay = new Map(series.days.map(d => [d.day, d.count]));
    const points: HistoryPoint[] = [];
    let done = series.base;
    for (let i = 0; i <= days; i++) {
        const day = new Date((from + i) * DAY_MS).toISOString().slice(0, 10);
        done += byDay.get(day) ?? 0;
        points.push({ day, done });
    }
    if (done === 0) return null;
    const left = work.total - done;
    const perDay = recent != null && recent > 0 ? recent / 7 : 0;
    let ahead: PaceChart['ahead'] = null;
    if (left > 0 && perDay > 0) {
        const finish = days + left / perDay;
        ahead = finish <= span
            ? { day: finish, value: work.total }
            : { day: span, value: done + perDay * (span - days) };
    }
    return { points, span, ahead };
}

/**
 * The line under the strip that says what the fill is: the work done of the
 * whole, and the time studied on the course when there is any. Null when
 * neither is known.
 */
export function workLine(v: PaceVerdict, work: { done: number; total: number } | null | undefined, studied: string | null, t: TFunction, num: Num, since: string | null = null, today = ''): string | null {
    if (!STRIP_BANDS.has(v.band)) return null;
    // "Cards met: 116 of 1,501", the noun before the numbers: no plural form
    // to choose in any language.
    const count = work && work.total > 0
        ? v.unit === 'cards'
            ? t("Cards met: {{n}} of {{m}}", { n: num(work.done), m: num(work.total) })
            : t("Topics done: {{n}} of {{m}}", { n: num(work.done), m: num(work.total) })
        : null;
    // A clock that began after the course has only part of its time: the
    // line names the day it was counted from.
    const time = !studied ? null
        : since ? t("Time studied since {{date}}: {{time}}", { date: shortDay(since, today || since), time: studied })
            : t("Time studied: {{time}}", { time: studied });
    if (count && time) return `${count} · ${time}`;
    return count ?? time;
}

/**
 * The line under the strip: this course's work so far this week against the
 * week's target, which the server fixes from Monday (`weeklyTarget`,
 * server/paceModel.js) so it does not shrink as the week's work is done. Null
 * where the strip is not drawn, the week is not known, or the target is under
 * one a week.
 */
export function weekLine(v: PaceVerdict, week: WeekSoFar | null | undefined, t: TFunction, num: Num): { text: string; met: boolean } | null {
    if (!STRIP_BANDS.has(v.band) || !week || week.target == null || week.target < 1) return null;
    const m = week.target;
    const n = week.count;
    const cards = v.unit === 'cards';
    if (n > m) {
        return {
            met: true,
            text: cards
                ? t("This week: {{n}} new cards, {{m}} needed", { count: n, n: num(n), m: num(m) })
                : t("This week: {{n}} topics, {{m}} needed", { count: n, n: num(n), m: num(m) }),
        };
    }
    return {
        met: n === m,
        text: cards
            ? t("This week: {{n}} of the {{m}} new cards your date needs", { count: m, n: num(n), m: num(m) })
            : t("This week: {{n}} of the {{m}} topics your date needs", { count: m, n: num(n), m: num(m) }),
    };
}

export type StripLabel = 'start' | 'today' | 'date' | 'range';
export type StripLane = 'above' | 'below' | 'under';
export interface LabelAsk {
    id: StripLabel;
    /** Where the label belongs, in pixels from the strip's left edge. */
    x: number;
    /** Its measured width. */
    w: number;
    /** True: the label starts at x (today's); false: it is centred on x. */
    start: boolean;
    /** The lanes it may take, best first. */
    lanes: StripLane[];
    /** Left out when no lane is free, rather than drawn over another label. */
    optional?: boolean;
}

/** Where a label goes, and its width: its own, or the strip's when it is wider. */
export interface PlacedLabel { left: number; lane: StripLane; width: number }

/**
 * Places the strip's labels: each, in the order given, takes the first of its
 * lanes where it stays `gap` clear of every label already there, kept inside
 * the strip. Three labels that each accept all three lanes never overlap; a
 * fourth is `optional` and left out when it would.
 */
export function placeLabels(asks: LabelAsk[], width: number, gap: number): Partial<Record<StripLabel, PlacedLabel>> {
    const out: Partial<Record<StripLabel, PlacedLabel>> = {};
    const taken: { lane: StripLane; a: number; b: number }[] = [];
    for (const ask of asks) {
        // A label wider than the strip is cut to it (PlanStrip ends it in "…").
        const w = Math.min(ask.w, Math.max(0, width));
        const want = ask.start ? ask.x : ask.x - w / 2;
        const left = Math.max(0, Math.min(want, width - w));
        const free = (lane: StripLane) => taken.every(s => s.lane !== lane || left + w + gap <= s.a || s.b + gap <= left);
        const found = ask.lanes.find(free);
        if (!found && ask.optional) continue;
        const lane = found ?? ask.lanes[ask.lanes.length - 1];
        taken.push({ lane, a: left, b: left + w });
        out[ask.id] = { left, lane, width: w };
    }
    return out;
}

/** True when no two placed labels in one lane come closer than `gap`. */
export function labelsClear(placed: Partial<Record<StripLabel, PlacedLabel>>, gap: number): boolean {
    const all = Object.values(placed).filter((p): p is PlacedLabel => p != null);
    return all.every((p, i) => all.every((q, j) => j <= i || p.lane !== q.lane
        || p.left + p.width + gap <= q.left || q.left + q.width + gap <= p.left));
}

/** The panel's headline: the date and the verdict in one line. */
export function verdictHeadline(v: PaceVerdict, t: TFunction, today: string): string {
    const date = v.deadline ? shortDay(v.deadline, today) : '';
    switch (v.band) {
        case 'on_pace': return t("On track for {{date}}", { date });
        case 'under_pace': return t("Behind schedule for {{date}}", { date });
        case 'tight': return t("{{date}} needs your best pace", { date });
        case 'out_of_reach': return t("{{date}} is out of reach", { date });
        case 'passed': return t("{{date}} has passed", { date });
        case 'done': return t("Nothing left before {{date}}", { date });
        default: return t("Finish by {{date}}", { date });
    }
}

/**
 * What is left, what the date asks and what the record says, as whole
 * sentences (each its own key, so word order is the translator's).
 */
export function verdictSentences(v: PaceVerdict, t: TFunction, num: Num, today: string): string[] {
    const cards = v.unit === 'cards';
    const out: string[] = [];
    if (v.band === 'done') {
        out.push(cards ? t("Every card in it has been met.") : t("Every topic in it is closed."));
        return out;
    }
    out.push(cards
        ? t("{{n}} cards are still new.", { count: v.open, n: num(v.open) })
        : t("{{n}} topics are left.", { count: v.open, n: num(v.open) }));
    if (v.band === 'passed') return out;
    if (v.band === 'learning') {
        out.push(v.early
            ? t("This date already needs at least twice your first week's pace.")
            : t("After two weeks of study the app compares this date with your own pace."));
        return out;
    }
    // What the date needs a week is the line under the strip; the likely
    // finish is the strip's own range.
    if (v.quietWeeks >= 2) {
        out.push(cards
            ? t("No new card met for {{n}} weeks.", { count: v.quietWeeks, n: num(v.quietWeeks) })
            : t("Nothing closed for {{n}} weeks.", { count: v.quietWeeks, n: num(v.quietWeeks) }));
    } else {
        out.push(recentPace(v, t, num));
    }
    if (sentencesGiveBest(v.band)) out.push(t("Your best month was {{n}} a week.", { n: rate(num, v.best) }));
    if (v.band === 'out_of_reach' && v.fits != null) {
        // "You finish", so the verb never agrees with the number.
        out.push(t("At that pace you finish {{fits}} of the {{open}} in time.", { fits: num(v.fits), open: num(v.open) }));
    }
    return out.map(oneStop);
}

/** "Finish by Feb 1, 2027": a course's date as a line of its own (the course page). */
export function finishBy(date: string, t: TFunction, today: string): string {
    return t("Finish by {{date}}", { date: shortDay(date, today) });
}

/** What the date asks for, with its unit: "Needs 2 a week" was read as two hours. */
function needs(v: PaceVerdict, t: TFunction, num: Num): string {
    const n = rate(num, v.needed);
    return v.unit === 'cards'
        ? t("New cards needed a week: {{n}}.", { n })
        : t("Topics needed a week: {{n}}.", { n });
}

/**
 * The learner's own rate. It counts the work of every course, so with another
 * dated course open it says so: beside a graph of this course alone, a week
 * spent on the other one read as a mistake.
 */
function recentPace(v: PaceVerdict, t: TFunction, num: Num): string {
    const n = rate(num, v.recent);
    return (v.otherCourses ?? 0) > 0
        ? t("Across all your courses, your recent pace is {{n}} a week.", { n })
        : t("Your recent pace is {{n}} a week.", { n });
}

/** The one line beside a pill on a card or in the course header; null when the pill says it all. */
export function verdictLine(v: PaceVerdict, t: TFunction, num: Num): string | null {
    const cards = v.unit === 'cards';
    switch (v.band) {
        case 'out_of_reach':
        case 'tight':
            return `${needs(v, t, num)} ${t("Your best month was {{n}} a week.", { n: rate(num, v.best) })}`;
        case 'under_pace':
            return `${needs(v, t, num)} ${v.quietWeeks >= 2
                ? (cards
                    ? t("No new card met for {{n}} weeks.", { count: v.quietWeeks, n: num(v.quietWeeks) })
                    : t("Nothing closed for {{n}} weeks.", { count: v.quietWeeks, n: num(v.quietWeeks) }))
                : recentPace(v, t, num)}`;
        case 'on_pace':
            return `${needs(v, t, num)} ${recentPace(v, t, num)}`;
        case 'learning':
            return v.early ? t("This date already needs at least twice your first week's pace.") : null;
        case 'passed':
            return cards
                ? t("{{n}} cards are still new.", { count: v.open, n: num(v.open) })
                : t("{{n}} topics are left.", { count: v.open, n: num(v.open) });
        default:
            return null;
    }
}
