import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useRootFontSize } from '../../hooks/useRootFontSize';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { MENU_SURFACE } from '../ui/Popover';
import { daysFrom, shortDay, stripScale, type HistoryPoint, type PaceChart, type StripFacts } from './verdict';

/**
 * The chart under the plan's strip, a burn-up from the course's start to the
 * learner's date: the work done day by day up to today (a flat stretch is a
 * pause, a steep one a burst), and from today a dashed line at the recent
 * pace, the pace the headline judges by. It ends on the whole course before
 * the date when that pace gets there in time, and short of it when not, so
 * the picture and the verdict say the same thing. The axis top is the whole
 * course.
 *
 * Drawn on the strip's own day scale (`stripScale`), so each day lines up
 * with its place on the strip above, in pixels from the measured width, as
 * the app's other line chart (evidence/EstimateChart); every label is HTML,
 * so the text size reaches it.
 */

export default function PaceHistory({ chart, facts, unit, total, today, deadline }: {
    chart: PaceChart;
    /** The strip above, whose day scale the chart draws on. */
    facts: StripFacts;
    unit: 'cards' | 'topics';
    total: number;
    today: string;
    deadline: string;
}) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const box = useRef<HTMLDivElement>(null);
    const width = useElementWidth(box);
    const rem = useRootFontSize();
    const [active, setActive] = useState<number | null>(null);
    // Read out only when the keyboard moved it: a mouse crossing the chart
    // would otherwise talk over every day it passes.
    const [byKey, setByKey] = useState(false);
    // The axis labels' own widths, to centre them under their days and keep
    // them apart; read from the text, which is never cut.
    const refs = { start: useRef<HTMLSpanElement>(null), today: useRef<HTMLSpanElement>(null), date: useRef<HTMLSpanElement>(null) };
    const [axis, setAxis] = useState({ start: 0, today: 0, date: 0 });
    useLayoutEffect(() => {
        const w = (k: keyof typeof refs) => Math.ceil(refs[k].current?.getBoundingClientRect().width ?? 0);
        const next = { start: w('start'), today: w('today'), date: w('date') };
        setAxis(cur => (cur.start === next.start && cur.today === next.today && cur.date === next.date ? cur : next));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [width, rem, chart, deadline, today, t]);

    const { points, ahead } = chart;
    const first = points[0];
    const last = points[points.length - 1];
    const end = points.length - 1;
    // The strip's own scale, on a box as wide as the strip's, so every day
    // sits under its place on the strip: the start under the strip's left
    // end, today under its dot, the date under its flag.
    const scale = stripScale(facts, width, rem);
    const offset = daysFrom(first.day, today);
    const xOf = (i: number) => scale.x(offset + i);
    const left = scale.x(facts.startDay);
    // The grid runs as far as the strip's track: to the box's right edge.
    const right = Math.max(left + 1, width);
    // The whole course's number sits over the top line, inside the chart,
    // so no gutter pushes the chart off the strip's scale.
    const height = Math.round(6.5 * rem);
    const top = Math.round(1.25 * rem);
    const bottom = height - Math.round(0.5 * rem);
    const yOf = (v: number) => bottom - (Math.min(v, total) / total) * (bottom - top);

    const line = width === 0 ? '' : points
        .map((p, i) => `${i ? 'L' : 'M'}${xOf(i).toFixed(1)},${yOf(p.done).toFixed(1)}`).join(' ');

    const nearest = (clientX: number) => {
        const rect = box.current?.getBoundingClientRect();
        if (!rect) return null;
        const day = Math.round(scale.dayAt(clientX - rect.left) - offset);
        // Only the days so far have a count: past today the pointer rests on today.
        return Math.min(end, Math.max(0, day));
    };
    const onMove = (e: PointerEvent) => { setByKey(false); setActive(nearest(e.clientX)); };
    const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && active != null) { e.preventDefault(); e.stopPropagation(); setActive(null); return; }
        // A day at a time, a week with Page Up / Page Down (a long course has
        // hundreds of days), Home and End for the start and today.
        const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -7, PageDown: 7 }[e.key];
        if (step == null && e.key !== 'Home' && e.key !== 'End') return;
        e.preventDefault();
        setByKey(true);
        setActive(cur => {
            if (e.key === 'Home') return 0;
            if (e.key === 'End') return end;
            if (cur == null) return end;
            return Math.min(end, Math.max(0, cur + (step ?? 0)));
        });
    };

    const cards = unit === 'cards';
    const title = cards ? t("Cards met over time") : t("Topics done over time");
    const count = (n: number) => (cards
        ? t("Cards met: {{n}} of {{m}}", { n: num(n), m: num(total) })
        : t("Topics done: {{n}} of {{m}}", { n: num(n), m: num(total) }));
    const day = (d: string) => (d === today ? t("Today") : shortDay(d, today));
    const shown = active != null ? points[active] : null;
    const at = shown && active != null ? { x: xOf(active), y: yOf(shown.done) } : null;
    // The tooltip beside its point, flipped left in the right half, and below
    // a high point / above a low one, as on the app's other line chart.
    const tipLeft = at && at.x <= width / 2 ? at.x + 12 : undefined;
    const tipRight = at && at.x > width / 2 ? width - at.x + 12 : undefined;
    const tipMax = at ? Math.min(16 * rem, Math.max(0, (tipRight != null ? at.x : width - at.x) - 12)) : undefined;
    const high = at != null && at.y < (top + bottom) / 2;
    const tipTop = at && high ? at.y + 10 : undefined;
    const tipBottom = at && !high ? height - at.y + 10 : undefined;
    const tipLines = (p: HistoryPoint) => [day(p.day), count(p.done)];
    // The day a screen reader hears: where the keyboard is, else today.
    const spoken = byKey && active != null ? active : end;

    // Where the recent pace leads, said in words for the screen reader.
    const aheadDate = ahead ? new Date(Date.parse(`${first.day}T00:00:00Z`) + Math.round(ahead.day) * 86_400_000).toISOString().slice(0, 10) : null;
    const summary = [
        title,
        t("From {{start}} to today: {{from}} to {{to}} of {{total}}.", { start: shortDay(first.day, today), from: num(first.done), to: num(last.done), total: num(total) }),
        ahead && aheadDate ? t("At your recent pace: {{n}} by {{date}}.", { n: num(Math.floor(ahead.value)), date: shortDay(aheadDate, today) }) : '',
        t("Arrow keys step through the days."),
    ].filter(Boolean).join(' ');

    // The x-axis, as on the strip: the start at its left end, Today centred
    // under its day, the date centred under the flag (kept inside the box).
    // Today and the start give way to the date when they would touch it.
    const todayX = xOf(end);
    const dateX = scale.x(facts.dateDay);
    const gap = Math.round(0.5 * rem);
    const measured = axis.date > 0;
    const dateLeft = Math.min(Math.max(0, width - axis.date), Math.max(0, dateX - axis.date / 2));
    const startRight = left + axis.start;
    const showStart = startRight + gap <= dateLeft;
    const todayLeft = todayX - axis.today / 2;
    const showToday = todayLeft >= (showStart ? startRight : left) + gap && todayLeft + axis.today + gap <= dateLeft;

    return (
        <figure className="m-0 mt-3">
            {/* The title is the legend: what the solid line counts, and the dashed one. */}
            <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className="h-0.5 w-4 rounded-full bg-accent-fg" />
                    {title}
                </span>
                {ahead && (
                    <span className="inline-flex items-center gap-1.5">
                        <svg aria-hidden="true" width="16" height="2" className="overflow-visible">
                            <line x1="0" x2="16" y1="1" y2="1" className="stroke-accent-fg" strokeWidth={2} strokeDasharray="3 3" />
                        </svg>
                        {t("At your recent pace")}
                    </span>
                )}
            </figcaption>
            <div
                ref={box}
                data-chart="history"
                // Time runs left to right in every interface language, as on the strip.
                dir="ltr"
                className="relative mt-1.5 touch-pan-y rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-accent-fg"
                style={{ height }}
                // A slider over the days: its keys are the slider's own, and a
                // screen reader speaks the day it lands on (the tooltip is hidden
                // from it). A mouse crossing the chart moves no value, so it does
                // not talk over every day it passes.
                role="slider"
                tabIndex={0}
                aria-orientation="horizontal"
                aria-valuemin={0}
                aria-valuemax={end}
                aria-valuenow={spoken}
                aria-valuetext={tipLines(points[spoken]).join('. ')}
                aria-label={summary}
                onPointerMove={onMove}
                onPointerDown={onMove}
                onPointerLeave={e => { if (e.pointerType === 'mouse') setActive(null); }}
                onBlur={() => { setActive(null); setByKey(false); }}
                onKeyDown={onKey}
            >
                {width > 0 && (
                    <svg width={width} height={height} className="absolute inset-0 overflow-visible" aria-hidden="true">
                        {/* Recessive grid: nothing and the whole course. */}
                        {[0, total].map(v => (
                            <line key={v} x1={left} x2={right} y1={yOf(v)} y2={yOf(v)}
                                className="stroke-slate-200 dark:stroke-slate-700" strokeWidth={1} />
                        ))}
                        {/* Today: what is done on its left, what the pace leads to
                            on its right; and the date, under the strip's flag. */}
                        {[todayX, dateX].map((x, i) => (
                            <line key={i} x1={x} x2={x} y1={top} y2={bottom} data-chart={i ? 'date' : 'today'}
                                className="stroke-slate-200 dark:stroke-slate-700" strokeWidth={1} />
                        ))}
                        {ahead && (
                            <line x1={todayX} x2={xOf(ahead.day)} y1={yOf(last.done)} y2={yOf(ahead.value)} data-chart="ahead"
                                className="stroke-accent-fg" strokeWidth={2} strokeDasharray="3 3" strokeLinecap="round" />
                        )}
                        {at && (
                            <line x1={at.x} x2={at.x} y1={top} y2={bottom}
                                className="stroke-slate-400 dark:stroke-slate-500" strokeWidth={1} />
                        )}
                        <path d={line} fill="none" className="stroke-accent-fg" strokeWidth={2}
                            strokeLinejoin="round" strokeLinecap="round" />
                        <circle cx={at ? at.x : todayX} cy={at ? at.y : yOf(last.done)} r={4}
                            className="fill-accent-fg stroke-white dark:stroke-slate-800" strokeWidth={2} />
                    </svg>
                )}
                {/* The axis top, the whole course, just over its line at the
                    left end; the bottom line is nothing done. */}
                <span aria-hidden="true"
                    className="absolute -translate-y-full pb-0.5 text-xs leading-4 tabular-nums text-slate-600 dark:text-slate-300"
                    style={{ top: yOf(total), left }}>
                    {num(total)}
                </span>
                {shown && at && (
                    <div aria-hidden="true" dir="auto"
                        className={`pointer-events-none absolute z-10 w-max px-2.5 py-1.5 text-xs ${MENU_SURFACE}`}
                        style={{ top: tipTop, bottom: tipBottom, left: tipLeft, right: tipRight, maxWidth: tipMax }}>
                        {tipLines(shown).map((s, i) => (
                            <p key={i} className={i === 1 ? 'font-medium tabular-nums text-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-300'}>{s}</p>
                        ))}
                    </div>
                )}
            </div>
            <div aria-hidden="true" dir="ltr" className="relative mt-1 h-4 text-xs leading-4 tabular-nums text-slate-600 dark:text-slate-300">
                <span ref={refs.start} className="absolute whitespace-nowrap"
                    style={{ left, visibility: measured && showStart ? undefined : 'hidden' }}>{shortDay(first.day, today)}</span>
                <span ref={refs.today} className="absolute whitespace-nowrap"
                    style={{ left: todayLeft, visibility: measured && showToday ? undefined : 'hidden' }}>{t("Today")}</span>
                <span ref={refs.date} className="absolute whitespace-nowrap font-medium text-slate-800 dark:text-slate-100"
                    style={{ left: dateLeft, visibility: measured ? undefined : 'hidden' }}>{shortDay(deadline, today)}</span>
            </div>
        </figure>
    );
}
