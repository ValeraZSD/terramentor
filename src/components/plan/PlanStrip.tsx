import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2 } from 'lucide-react';
import type { PaceVerdict, WeekSoFar, WorkSeries, WorkSoFar } from '../../types';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useRootFontSize } from '../../hooks/useRootFontSize';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { PROGRESS_FILL, PROGRESS_TRACK } from '../ui/ProgressBar';
import { TONE_TEXT, labelsClear, paceHistory, placeLabels, stripFacts, stripScale, weekLine, workLine, type StripFacts, type StripLabel, type StripLane } from './verdict';
import PaceHistory from './PaceHistory';

/** Where each lane's labels sit, from the strip's top. */
const LANE_TOP: Record<StripLane, string> = { above: '0', below: '3.4rem', under: '4.75rem' };

/**
 * The plan at one glance, on one time scale: the strip runs from the course's
 * start (or today, when it starts later) to a little past the later of the
 * learner's date and the likely finish. The fill is the work done, laid on the
 * span from the start to the date, so where it stops against Today shows the
 * pace so far; the "likely done" range the recent pace gives and a flag on the
 * date sit on the same scale. Under it, the count the fill stands for with the
 * time studied, then this week's work against what the date needs a week,
 * and the chart of the work done day by day since the start.
 */
export default function PlanStrip({ verdict, week, work, series, start, studied, studiedSince, today }: {
    verdict: PaceVerdict;
    week: WeekSoFar | null | undefined;
    work?: WorkSoFar | null;
    /** The work day by day since the start, for the chart under the lines. */
    series?: WorkSeries | null;
    /** The course's saved start date. */
    start?: string | null;
    /** The time studied on the course, formatted, or null when none. */
    studied?: string | null;
    /** The day the time was counted from, when the course is older than the app's clock. */
    studiedSince?: string | null;
    today: string;
}) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const facts = stripFacts(verdict, t, num, today, { start, work });
    const line = weekLine(verdict, week, t, num);
    const so = workLine(verdict, work, studied ?? null, t, num, studiedSince ?? null, today);
    // Built once per series, not on every keystroke in the dialog's date fields.
    const history = useMemo(() => paceHistory(series, work, verdict.deadline, verdict.recent), [series, work, verdict.deadline, verdict.recent]);
    if (!facts && !line) return null;
    return (
        <div>
            {/* Its own component, mounted with the strip: it measures its box
                on mount, and a panel that opens on a passed date gets one later. */}
            {facts && <Strip facts={facts} band={verdict.band} />}
            {facts && so && (
                <p data-strip="work" className="mt-2 text-sm text-slate-700 dark:text-slate-200">{so}</p>
            )}
            {line && (
                <p data-strip="week" className={`${facts ? 'mt-1' : ''} flex items-center gap-1.5 text-sm text-slate-700 dark:text-slate-200`}>
                    {line.met && <CheckCircle2 className={`h-4 w-4 shrink-0 ${TONE_TEXT.on_pace}`} aria-hidden="true" />}
                    <span>{line.text}</span>
                </p>
            )}
            {/* A chart needs two days at least: one point is not a line. Drawn
                on the strip's own scale, so only when the strip begins at the
                series' first day: a start in the past (a strip that begins
                today has no past to draw), and not just after a save moved
                it, while the series is still the old one. */}
            {/* Not while it is too early to judge: the chart's dashed line is the
                pace the verdict judges by, and there is none yet. */}
            {facts && history && work && verdict.deadline && verdict.band !== 'learning' && history.points.length > 1
                && facts.startLabel !== null && series?.from === start && (
                <PaceHistory chart={history} facts={facts} unit={verdict.unit === 'cards' ? 'cards' : 'topics'} total={work.total} today={today} deadline={verdict.deadline} />
            )}
        </div>
    );
}

/**
 * The strip itself, built from rem and the measured width. Time runs left to
 * right in every interface language, as on the app's other time charts, and
 * the labels are placed by `left` (a logical inset would follow a label's own
 * direction).
 */
function Strip({ facts, band }: { facts: StripFacts; band: PaceVerdict['band'] }) {
    const { t } = useTranslation();
    const box = useRef<HTMLDivElement>(null);
    const width = useElementWidth(box);
    const rem = useRootFontSize();

    const refs = { start: useRef<HTMLSpanElement>(null), today: useRef<HTMLSpanElement>(null), date: useRef<HTMLSpanElement>(null), range: useRef<HTMLSpanElement>(null) };
    const [widths, setWidths] = useState<Record<StripLabel, number>>({ start: 0, today: 0, date: 0, range: 0 });
    // The start's label: "Started Nov 1" at the strip's left end, or
    // "Starts Dec 9" on its mark when the course begins later.
    const startText = facts.startLabel ?? facts.startAhead?.label ?? null;
    const texts = `${startText ?? ''}|${t("Today")}|${t("Your date")}|${facts.rangeLabel ?? ''}`;
    // Each label's own width, read from its text (an inner span that is never
    // cut), rounded up: the box a label is cut to would read back as its width
    // and never grow again once the strip or the text does.
    useLayoutEffect(() => {
        const w = (id: StripLabel) => Math.ceil(refs[id].current?.getBoundingClientRect().width ?? 0);
        const next = { start: w('start'), today: w('today'), date: w('date'), range: w('range') };
        setWidths(cur => (cur.start === next.start && cur.today === next.today && cur.date === next.date && cur.range === next.range ? cur : next));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [texts, rem, width]);

    // One scale for every mark: days from the start (or today) to a little
    // past the strip's end, so the gaps between them are the real gaps in time.
    // The chart under the strip draws on the same scale.
    const from = facts.startDay;
    const xOf = stripScale(facts, width, rem).x;
    const range = facts.range;
    const started = facts.startLabel !== null;
    const done = facts.doneDay;
    const ahead = facts.startAhead;
    // Work begun shows at least a sliver, as on the app's other bars.
    const fillEnd = done == null ? null : Math.max(done > from ? xOf(from) + 0.4 * rem : xOf(from), xOf(done));
    const gap = Math.round(0.5 * rem);
    const placed = width > 0 && widths.today > 0 ? (() => {
        // Today starts the strip when the course starts today or later, and
        // sits centred on its dot when the strip begins before it.
        const todayAsk = { id: 'today' as const, x: started ? xOf(0) : 0, w: widths.today, start: !started, lanes: ['below', 'above', 'under'] as StripLane[] };
        const dateAsk = { id: 'date' as const, x: xOf(facts.dateDay), w: widths.date, start: false, lanes: ['below', 'above', 'under'] as StripLane[] };
        const rangeAsks = range ? [{ id: 'range' as const, x: (xOf(range.fromDay) + xOf(range.toDay)) / 2, w: widths.range, start: false, lanes: ['above', 'below', 'under'] as StripLane[] }] : [];
        // A start already passed goes last: the strip's left end says where
        // it begins, so its date is the one left out when every lane is taken.
        if (started) return placeLabels([todayAsk, dateAsk, ...rangeAsks, { id: 'start', x: xOf(from), w: widths.start, start: true, optional: true, lanes: ['below', 'above', 'under'] }], width, gap);
        if (!ahead) return placeLabels([todayAsk, dateAsk, ...rangeAsks], width, gap);
        // A start still ahead is the only thing that shows it: its label
        // begins at its mark, above the track, ahead of the "likely done"
        // range, unless that leaves the range no lane of its own.
        const aheadAsk = { id: 'start' as const, x: xOf(ahead.day), w: widths.start, start: true, optional: true, lanes: ['above', 'below', 'under'] as StripLane[] };
        const first = placeLabels([todayAsk, dateAsk, aheadAsk, ...rangeAsks], width, gap);
        return labelsClear(first, gap) ? first : placeLabels([todayAsk, dateAsk, ...rangeAsks, { ...aheadAsk, start: false }], width, gap);
    })() : {};
    const deep = Object.values(placed).some(p => p?.lane === 'under');
    // No label above the track (no range, or each label fitted below): the
    // empty lane is taken back, so the strip does not hang a gap under the text.
    const lift = width > 0 && widths.today > 0 && !Object.values(placed).some(p => p?.lane === 'above');
    const labelStyle = (id: StripLabel) => {
        const p = placed[id];
        // A label never runs past the strip: only one wider than it is cut,
        // to the strip's width, ending in "…" (its title holds it whole).
        const cut = p && p.width < widths[id] ? { maxWidth: p.width } : {};
        return p ? { left: p.left, top: LANE_TOP[p.lane], ...cut } : { left: 0, top: 0, visibility: 'hidden' as const };
    };
    const label = 'absolute truncate text-sm leading-5';

    return (
        <div ref={box} role="img" aria-label={facts.sentence} dir="ltr" className="relative" style={{ height: deep ? '6rem' : '4.75rem', marginTop: lift ? '-1.25rem' : undefined }}>
            {width > 0 && (
                <>
                    {/* The track from the start (or today) on, and the work
                        done along it from the start. */}
                    <div aria-hidden="true" className={`absolute rounded-full ${PROGRESS_TRACK}`}
                        style={{ left: xOf(from), right: 0, top: '2.3rem', height: '0.4rem' }} />
                    {fillEnd != null && fillEnd > xOf(from) && (
                        <div aria-hidden="true" data-strip="done" className={`absolute rounded-full ${PROGRESS_FILL.accent}`}
                            style={{ left: xOf(from), width: fillEnd - xOf(from), top: '2.3rem', height: '0.4rem' }} />
                    )}
                    {range && (
                        <div aria-hidden="true" data-strip="range"
                            className="absolute rounded-md border border-slate-500 bg-slate-400/40 dark:border-slate-300 dark:bg-slate-400/45"
                            style={{
                                left: xOf(range.fromDay),
                                width: Math.max(0.5 * rem, xOf(range.toDay) - xOf(range.fromDay)),
                                top: '2.05rem', height: '0.9rem',
                            }} />
                    )}
                    {/* A start still ahead: a stem through the track where the
                        course begins, only with its label (an unnamed tick says nothing). */}
                    {ahead && placed.start && (
                        <span aria-hidden="true" data-strip="start"
                            className="absolute rounded-full bg-slate-600 dark:bg-slate-300"
                            style={{ left: xOf(ahead.day) - 1, top: '1.85rem', width: 2, height: '1.3rem' }} />
                    )}
                    <span aria-hidden="true" data-strip="today"
                        className="absolute rounded-full bg-slate-700 ring-2 ring-white dark:bg-slate-200 dark:ring-slate-800"
                        style={{ left: xOf(0) - 0.375 * rem, top: '2.125rem', width: '0.75rem', height: '0.75rem' }} />
                    {/* The flag: a stem through the track, its pennant pointing
                        forward in time. */}
                    <span aria-hidden="true" data-strip="date" data-tone={band} className={TONE_TEXT[band]}>
                        <span className="absolute bg-current"
                            style={{ left: xOf(facts.dateDay) - 1, top: '1.35rem', width: 2, height: '1.95rem' }} />
                        <svg viewBox="0 0 12 10" className="absolute fill-current"
                            style={{ left: xOf(facts.dateDay) + 1, top: '1.35rem', width: '0.8rem', height: '0.65rem' }}>
                            <path d="M0 0 H12 L8.5 5 L12 10 H0 Z" />
                        </svg>
                    </span>
                </>
            )}
            {startText && (
                <span aria-hidden="true" dir="auto" title={startText} className={`${label} text-slate-600 dark:text-slate-300`} style={labelStyle('start')}>
                    <span ref={refs.start}>{startText}</span>
                </span>
            )}
            <span aria-hidden="true" dir="auto" title={t("Today")} className={`${label} text-slate-600 dark:text-slate-300`} style={labelStyle('today')}>
                <span ref={refs.today}>{t("Today")}</span>
            </span>
            <span aria-hidden="true" dir="auto" title={t("Your date")} className={`${label} font-medium text-slate-800 dark:text-slate-100`} style={labelStyle('date')}>
                <span ref={refs.date}>{t("Your date")}</span>
            </span>
            {facts.rangeLabel && (
                <span aria-hidden="true" dir="auto" title={facts.rangeLabel} className={`${label} font-medium text-slate-800 dark:text-slate-100`} style={labelStyle('range')}>
                    <span ref={refs.range}>{facts.rangeLabel}</span>
                </span>
            )}
        </div>
    );
}
