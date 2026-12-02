import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useRootFontSize } from '../../hooks/useRootFontSize';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { MENU_SURFACE } from '../ui/Popover';
import { shortDay, type HistoryPoint, type PaceChart } from './verdict';

/**
 * The chart under the plan's strip, a burn-up from the course's start to the
 * learner's date: the work done day by day up to today (a flat stretch is a
 * pause, a steep one a burst), and from today a dashed line at the recent
 * pace, the pace the headline judges by. It ends on the whole course before
 * the date when that pace gets there in time, and short of it when not, so
 * the picture and the verdict say the same thing. The axis top is the whole
 * course.
 *
 * Drawn in pixels from the measured width, as the app's other line chart
 * (evidence/EstimateChart); every label is HTML, so the text size reaches it.
 */

export default function PaceHistory({ chart, unit, total, today, deadline }: {
    chart: PaceChart;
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

    const { points, span, ahead } = chart;
    // A gutter on the left for the axis's two numbers, room above and below
    // so the line at 0 or at the top is not cut.
    const height = Math.round(6 * rem);
    const first = points[0];
    const last = points[points.length - 1];
    const end = points.length - 1;
    // Wide enough for the total's digits ("20,000"), at least 2.75rem.
    const gutter = Math.round(Math.max(2.75, 0.6 * num(total).length + 0.5) * rem);
    const pad = Math.round(0.5 * rem);
    const left = gutter + pad;
    const right = Math.max(left + 1, width - pad);
    const top = pad;
    const bottom = height - pad;
    const xOf = (day: number) => left + (day / span) * (right - left);
    const yOf = (v: number) => bottom - (Math.min(v, total) / total) * (bottom - top);

    const line = width === 0 ? '' : points
        .map((p, i) => `${i ? 'L' : 'M'}${xOf(i).toFixed(1)},${yOf(p.done).toFixed(1)}`).join(' ');

    const nearest = (clientX: number) => {
        const rect = box.current?.getBoundingClientRect();
        if (!rect) return null;
        const day = Math.round(((clientX - rect.left - left) / Math.max(1, right - left)) * span);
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

    // The x-axis: the start at the left, the date at the right, Today under
    // its day when it is clear of both.
    const todayX = xOf(end);
    const showToday = todayX - left > 4 * rem && right - todayX > 5 * rem;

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
                        {/* Today: what is done on its left, what the pace leads to on its right. */}
                        <line x1={todayX} x2={todayX} y1={top} y2={bottom}
                            className="stroke-slate-200 dark:stroke-slate-700" strokeWidth={1} />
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
                {[total, 0].map(v => (
                    <span key={v} aria-hidden="true"
                        className="absolute -translate-y-1/2 text-end text-xs tabular-nums text-slate-600 dark:text-slate-300"
                        style={{ top: yOf(v), left: 0, width: gutter }}>
                        {num(v)}
                    </span>
                ))}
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
                <span className="absolute" style={{ left: left - pad }}>{shortDay(first.day, today)}</span>
                {showToday && <span className="absolute -translate-x-1/2" style={{ left: todayX }}>{t("Today")}</span>}
                <span className="absolute font-medium text-slate-800 dark:text-slate-100" style={{ right: 0 }}>{shortDay(deadline, today)}</span>
            </div>
        </figure>
    );
}
