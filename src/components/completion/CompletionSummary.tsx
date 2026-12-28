import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, X, Check, Loader2, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore, themeKeyOf } from '../../store';
import { useTapGuard } from '../../hooks/useTapGuard';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { uiLocale, dateRangeLabel } from '../../utils/locale';
import { formatStudyTime } from '../../utils/studyTime';
import { accentSolidTriplet } from '../../utils/color';
import { useAccentVars } from '../../hooks/useAccentVars';
import { readVisualPalette, parseColor, rgbToHex, ensureContrast, readableOn } from '../visuals/palette';
import { fileSlug } from '../../utils/exportVisual';
import { saveBlob } from '../../utils/openOrSave';
import { Button, IconButton } from '../ui/Button';
import ScrollShade from '../ui/ScrollShade';
import { FILL_OVERLAY, FILL_PANEL } from '../ui/Dialog';
import { ProjectIcon, iconName, projectIconImage } from '../ProjectIcon';
import { renderCertificate } from './certificate';
import { GlobeScreen, NOTE_ID, SIDE_BY_SIDE, useGlobe, useSettled, type SummaryAction } from './GlobeScreen';
import { canPaint } from './globe/canPaint';
import {
    chartLine, completionStats, completionStory, completionCaption, completionFootnote, completionEyebrow, filingNote, withYears,
    type SummaryText,
} from './summary';

/** When the last ending was closed: one that follows it at once is shown short. */
let closedAt = -Infinity;
const RIGHT_AFTER_MS = 10_000;
const LINE_ID = 'completion-atlas';

/**
 * The screen a course only ever shows once.
 *
 * A finished course is a walk over its own globe (`GlobeScreen`). The card below
 * comes first when the globe is slow, so that nobody waits for the words or the
 * buttons, and opens it from a button once it is there. It is all there is
 * without one: no graphics card, a course still
 * under way that was opened from its menu, or a globe that did not come in time.
 *
 * Everything else in this app is built to be come back to. This is not: it
 * appears the moment the last unit of work is done, and after it is dismissed
 * the project is filed and the screen is gone. That shapes three decisions.
 *
 * **It is one view, not a page.** Everything worth knowing is above the actions
 * on a 390px phone, because the thing people do with a screen like this is
 * photograph it, and a screenshot of half a summary is not worth keeping.
 *
 * **It can be saved properly.** The download in the corner paints a real
 * poster (`certificate.ts`) rather than the DOM — a screenshot catches the
 * browser chrome and whatever the scroll position happened to be.
 *
 * **It never claims more than happened.** Tiles are built from what exists, so
 * a project with no cards has no card tile rather than a tile reading zero, and
 * topics closed as "skipped" are named in a footnote instead of being folded
 * into the headline count. See `summary.ts`, which picks all of it once so the
 * screen and the poster cannot drift apart.
 */
export default function CompletionSummary() {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const data = useStore(s => s.completion);
    const kept = useStore(s => s.completionKept);
    const closeCompletion = useStore(s => s.closeCompletion);
    const updateProject = useStore(s => s.updateProject);
    const addToast = useStore(s => s.addToast);
    const themeKey = useStore(s => themeKeyOf(s.theme, s.pageTint));

    const [saving, setSaving] = useState(false);
    const [filingId, setFilingId] = useState<number | null>(null);
    const primaryRef = useRef<HTMLButtonElement>(null);

    // `Modal`'s contract: the counted scroll lock, Tab kept inside, Escape only
    // while this is the topmost dialog, focus back to where it was. Focus lands
    // on the action rather than on the dialog: this screen has exactly one
    // thing to decide, and a keyboard reader should not have to walk the
    // statistics to reach it. A card in the globe's place has it on the
    // dialog: an Enter meant for "Skip" must not file the course.
    const dialogRef = useRef<HTMLDivElement>(null);
    const brief = useMemo(() => !!data && (data.again || performance.now() - closedAt < RIGHT_AFTER_MS), [data]);
    useEffect(() => {
        if (data) return () => { closedAt = performance.now(); };
    }, [data]);
    const able = !!data?.complete && canPaint();
    const { stage, loaded, open, toPlain } = useGlobe(able ? data : null, brief && !kept);
    const globe = able && (stage === 'opening' || stage === 'globe');
    const line = able && stage !== 'plain';
    const settled = useSettled(`${data?.project.id} ${globe ? 'globe' : stage === 'leaving' ? stage : 'card'}`);
    const backdrop = useTapGuard(() => settled(closeCompletion), true);
    useDialogFocus(!!data && !globe, dialogRef, { initialFocus: able ? dialogRef : primaryRef, onEscape: () => settled(closeCompletion) });

    const text: SummaryText = useMemo(() => ({
        t: (key, vars) => String(t(key, vars as never)),
        num,
        date: (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString(uiLocale(), {
            day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
        }),
        shortDate: (day, year) => new Date(`${day}T00:00:00Z`).toLocaleDateString(uiLocale(), {
            day: 'numeric', month: 'short', ...(year && { year: 'numeric' }), timeZone: 'UTC',
        }),
        duration: (ms, compact) => formatStudyTime(ms, uiLocale(), t("less than a minute"), { compact }),
    }), [t, num]);

    // The card is themed to the PROJECT's colour, not the app's: this is the one
    // screen that is about a single project, and it is the picture that gets
    // kept. Carried across the portal by hand — a portalled subtree inherits
    // nothing from where it was written. Called ABOVE the early return: it is
    // a hook (two store subscriptions), and this component is mounted with no
    // data almost all the time, so below the return the render that opens the
    // screen would call two more hooks than the one before it and React throws.
    const accentStyle = useAccentVars(data?.project.color) as React.CSSProperties;

    if (!data) return null;

    const { project, timeline, span } = data;
    const filing = filingId === project.id;
    const stats = completionStats(data, text);
    const story = completionStory(data, text);
    const caption = completionCaption(data, text);
    const footnote = completionFootnote(data, text);
    const eyebrow = completionEyebrow(data, text);
    const finishedOn = span ? text.date(span.lastDay) : '';
    // The chart ends on the day it was finished: then no other line says it.
    const charted = !!timeline && !!span;
    const years = !!span && withYears(span.firstDay, span.lastDay);
    const alreadyFiled = project.status !== 'active';

    const savePicture = async (paint: () => Promise<Blob>) => {
        setSaving(true);
        try {
            await saveBlob(await paint(), `${fileSlug(project.name, 'course')}-complete.png`);
        } catch (e: unknown) {
            addToast('error', t("Could not save the picture"), (e as Error)?.message);
        } finally {
            setSaving(false);
        }
    };

    const certificate = async () => {
        // The poster's palette is the theme's (so it matches what is on
        // screen) with the project's own accent swapped in — through the
        // same contrast clamp every visual uses, or a pale yellow project
        // paints invisible bars on white.
        const base = readVisualPalette(themeKey);
        const bgRgb = parseColor(base.bg) ?? { r: 1, g: 1, b: 1 };
        const accentRgb = parseColor(accentSolidTriplet(project.color));
        const accent = accentRgb ? rgbToHex(ensureContrast(accentRgb, bgRgb)) : base.accent;
        // The drawing, stroked in the poster's accent; a value with no
        // drawing (an old custom emoji) is painted as its own text.
        const icon = await projectIconImage(project.icon, accent, 256);
        return renderCertificate({
            icon,
            emoji: iconName(project.icon) ? '' : project.icon,
            eyebrow,
            title: project.name,
            subtitle: charted ? '' : finishedOn,
            stats: stats.map(s => ({ value: s.value, label: s.label })),
            story: [story, footnote].filter(Boolean).join(' '),
            caption: caption.join(' · '),
            chart: timeline
                ? {
                    buckets: timeline.buckets.map(b => b.count),
                    startLabel: text.shortDate(timeline.buckets[0].start, true),
                    endLabel: span ? text.shortDate(span.lastDay, true) : '',
                }
                : null,
        }, {
            bg: base.bg,
            fg: base.fg,
            muted: base.muted,
            border: base.border,
            accent,
            // The ink that reads ON the accent, which is NOT `accent-fg`:
            // that token is the accent AS TEXT ON THE PAGE, and on the light
            // theme it is the accent itself, so ink set from it can land on
            // a fill the same colour as itself. `readableOn` picks
            // near-black or white by measured contrast, the same way every
            // filled label in the app does.
            accentFg: readableOn(accent),
        });
    };

    const fileAsCompleted = async () => {
        setFilingId(project.id);
        const filed = await updateProject(project.id, { status: 'completed' });
        setFilingId(was => (was === project.id ? null : was));
        // A failed write already toasted. Closing would mark this screen seen and
        // leave the project Active, and a screen that is shown once never offers
        // itself again: stay open so the press can be repeated.
        // The one that is open by now may be the next course's.
        if (filed && useStore.getState().completion?.project.id === project.id) closeCompletion();
    };

    // Not "Cancel" for the second one: nothing is being undone. The project stays
    // where it is and the summary stops asking.
    const actions: SummaryAction[] = alreadyFiled
        ? [{ label: t("Done"), run: () => closeCompletion(), busy: false }]
        : [
            { label: t("Move it to Completed"), run: fileAsCompleted, busy: filing },
            { label: t("Keep it in Active"), run: () => closeCompletion(), busy: false },
        ];
    const note = alreadyFiled ? '' : filingNote(data, text);

    if (globe) {
        return (
            <GlobeScreen
                key={project.id}
                data={data}
                loaded={loaded}
                text={text}
                themeKey={themeKey}
                style={accentStyle}
                kept={kept}
                actions={actions}
                note={note}
                saving={saving}
                onSave={savePicture}
                onClose={() => closeCompletion()}
                onPlain={toPlain}
            />
        );
    }

    return createPortal((
        <div className={`fixed inset-0 z-[70] flex items-stretch justify-center sm:items-center ${FILL_OVERLAY}`} style={accentStyle}>
            <div className="absolute inset-0 bg-slate-900/60" {...backdrop} aria-hidden="true" />
            <div
                ref={dialogRef}
                tabIndex={-1}
                role="dialog"
                aria-modal="true"
                aria-label={t("{{name}} is finished", { name: project.name })}
                aria-describedby={line ? LINE_ID : undefined}
                className={`relative flex w-full flex-col overflow-hidden bg-surface shadow-2xl outline-none sm:max-h-[94dvh] sm:max-w-md sm:rounded-3xl [@media(max-height:480px)_and_(min-width:500px)]:max-w-2xl ${FILL_PANEL}`}
            >
                <div className="h-1.5 shrink-0 bg-accent" />

                {/* An absolute child sits against the panel's padding edge, not
                    inside its inset padding: on a phone it offsets by the inset. */}
                <div className="absolute end-2 top-4 max-sm:end-[calc(0.5rem+var(--safe-end))] max-sm:safe-top-4 z-10 flex gap-0.5">
                    <IconButton
                        label={t("Save this as a picture")}
                        icon={<Download className="h-5 w-5" />}
                        busy={saving}
                        onClick={() => savePicture(certificate)}
                    />
                    <IconButton
                        label={t("Close")}
                        icon={<X className="h-5 w-5" />}
                        onClick={() => closeCompletion()}
                    />
                </div>

                <Confetti />

                <ScrollShade frameClassName="flex min-h-0 flex-1 flex-col" className="min-h-0 flex-1 px-5 pb-3 pt-4 text-center">
                    {/* Centred when it fits, scrolled when it does not. A deck
                        finished in three days has half the content a four-month
                        course does, and a full-bleed phone card pinned to the top
                        left 300px of blank between the sentence and the buttons —
                        which reads as something that failed to load. */}
                    <div className="flex min-h-full flex-col justify-center">
                    <div className="[@media(max-height:480px)]:hidden"><Crest icon={project.icon} /></div>

                    <p className="mt-3.5 text-2xs font-semibold text-slate-500 dark:text-slate-400 [@media(max-height:480px)_and_(max-width:499px)]:mt-10 [@media(max-height:480px)_and_(min-width:500px)]:mt-0">
                        {eyebrow}
                    </p>
                    <h2 className="mt-1.5 text-2xl font-semibold leading-tight text-slate-900 dark:text-white [@media(max-height:480px)_and_(min-width:500px)]:px-20">
                        {project.name}
                    </h2>
                    {finishedOn && (
                        <p className={charted ? 'sr-only' : 'mt-1 text-sm text-slate-500 dark:text-slate-400'}>{finishedOn}</p>
                    )}

                    {stats.length > 0 && (
                        <div className="mt-4 grid grid-cols-2 [@media(max-height:480px)_and_(min-width:500px)]:flex [@media(max-height:480px)_and_(min-width:500px)]:flex-wrap [@media(max-height:480px)_and_(min-width:500px)]:justify-center gap-x-3 gap-y-3 border-t border-slate-100 pt-4 dark:border-slate-800">
                            {stats.map((stat, i) => (
                                <div
                                    key={stat.key}
                                    // An odd last tile takes the whole row and centres, rather
                                    // than sitting alone against the left margin looking
                                    // like a tile whose neighbour failed to load.
                                    className={`[@media(max-height:480px)_and_(min-width:500px)]:w-[30%] ${i === stats.length - 1 && stats.length % 2 === 1 ? 'col-span-2' : ''}`}
                                >
                                    <p className="text-2xl font-semibold tabular-nums text-slate-900 dark:text-white [@media(max-height:480px)_and_(min-width:500px)]:text-xl">{stat.value}</p>
                                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{stat.label}</p>
                                </div>
                            ))}
                        </div>
                    )}

                    {timeline && span && (
                        <div className="mt-4 border-t border-slate-100 pt-4 dark:border-slate-800 [@media(max-height:480px)_and_(min-width:500px)]:order-1">
                            <ActivityBars
                                buckets={timeline.buckets}
                                name={dateRangeLabel(new Date(`${span.firstDay}T00:00:00Z`), new Date(`${span.lastDay}T00:00:00Z`))}
                                label={(start, value) => timeline.measure === 'time'
                                    ? (value > 0
                                        ? t("{{date}}: {{time}}", { date: text.shortDate(start), time: text.duration(value) })
                                        : t("{{date}}: no study time", { date: text.shortDate(start) }))
                                    : t("{{date}}: {{done}} things done", { count: value,
                                        date: text.shortDate(start), done: num(value),
                                    })}
                            />
                            {/* Under the bars, not under the card: a short run is
                                drawn as a narrow centred group (ActivityBars), and
                                dates at the card's edges read as belonging to
                                something else. Never narrower than two dates. */}
                            <div
                                className="mx-auto mt-1.5 flex max-w-full justify-between gap-2 text-2xs text-slate-500 dark:text-slate-400"
                                style={timeline.buckets.length < NARROW_BELOW
                                    ? { width: timeline.buckets.length * NARROW_BAR_PX + (timeline.buckets.length - 1) * 3, minWidth: years ? '11rem' : '7.5rem' }
                                    : undefined}
                            >
                                <span>{text.shortDate(span.firstDay, years)}</span>
                                <span>{text.shortDate(span.lastDay, years)}</span>
                            </div>
                        </div>
                    )}

                    {timeline && <p className="mt-2.5 text-xs text-muted [@media(max-height:480px)_and_(min-width:500px)]:order-1">{chartLine(timeline, text)}</p>}
                    {caption.map((says, i) => (
                        <p key={says} className={`text-balance text-xs text-muted [@media(max-height:480px)_and_(min-width:500px)]:order-1 ${timeline || i ? 'mt-0.5' : 'mt-2.5'}`}>{says}</p>
                    ))}
                    {story && (
                        <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{story}</p>
                    )}
                    {footnote && (
                        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{footnote}</p>
                    )}
                    </div>
                </ScrollShade>

                {/* On a phone on its side the line stands apart at the start, a set
                    width so nothing moves when it turns into the button; the note
                    stays over the two buttons it speaks of; the sentence comes
                    before the chart, and the crest is left out. */}
                <div className="shrink-0 border-t border-line bg-surface px-5 py-3 [@media(max-height:480px)_and_(min-width:500px)]:flex [@media(max-height:480px)_and_(min-width:500px)]:items-end [@media(max-height:480px)_and_(min-width:500px)]:gap-5">
                    {/* As high as the button it turns into, also when no globe comes: nothing moves under a finger. */}
                    {line && (
                        <div id={LINE_ID} role="status" className="mb-1.5 flex min-h-8 shrink-0 items-center justify-center gap-1.5 text-xs text-secondary touch:min-h-11 [@media(max-height:480px)_and_(min-width:500px)]:mb-0 [@media(max-height:480px)_and_(min-width:500px)]:w-[28%] [@media(max-height:480px)_and_(min-width:500px)]:justify-start">
                            {stage !== 'missed' && (loaded
                                ? <Button size="sm" variant="subtle" wrap icon={<Play className="h-3.5 w-3.5" aria-hidden="true" />} disabled={filing} onClick={open}>{t("See it on your atlas")}</Button>
                                : <><Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />{t("Drawing your atlas…")}</>)}
                        </div>
                    )}
                    <div className="min-w-0 [@media(max-height:480px)_and_(min-width:500px)]:flex-1">
                        {note && <p id={NOTE_ID} className="pb-2.5 text-balance text-center text-xs text-muted">{note}</p>}
                        {/* The same size and width: a smaller one tucked under a
                            big one reads as an afterthought. */}
                        <div className="flex flex-wrap gap-2.5">
                            {actions.map(({ label, run, busy }, i) => (
                                <Button key={label} ref={i ? undefined : primaryRef} variant={i ? 'neutral' : 'primary'} size="lg" wrap className={`${SIDE_BY_SIDE} [@media(max-height:480px)_and_(min-width:500px)]:min-w-0 [@media(max-height:480px)_and_(min-width:500px)]:flex-1`} busy={busy} onClick={() => settled(run)} aria-describedby={!i && note ? NOTE_ID : undefined}>
                                    {label}
                                </Button>
                            ))}
                        </div>
                    </div>
                </div>
            </div>
            {stage === 'leaving' && <div className="animate-fade-in absolute inset-0 z-20 bg-canvas" aria-hidden="true" />}
        </div>
    ), document.body);
}

/** How long the paper falls for. After this the pieces leave the DOM entirely:
 *  an animation nobody can see is still an animation the compositor is running,
 *  and this dialog can sit open for as long as someone wants to look at it. */
const CONFETTI_MS = 2600;
const PIECES = 18;

/**
 * A short fall of paper, and then nothing.
 *
 * The argument against confetti is that it is a decoration pretending to be
 * information. The argument for it, here only, is that this screen exists to
 * mark an occasion — and an occasion with no signal is a dialog. It is brief,
 * it is behind the content rather than over it, it is the project's own colour
 * rather than a party palette, and `prefers-reduced-motion` removes it outright
 * (the CSS rule, so the pieces never start rather than stopping mid-fall).
 */
function Confetti() {
    const [falling, setFalling] = useState(true);
    useEffect(() => {
        const timer = setTimeout(() => setFalling(false), CONFETTI_MS);
        return () => clearTimeout(timer);
    }, []);
    if (!falling) return null;
    return (
        <div className="pointer-events-none absolute inset-x-0 top-0 h-60 overflow-hidden" aria-hidden="true">
            {Array.from({ length: PIECES }, (_, i) => {
                // Deterministic rather than random: the same screen photographed
                // twice should be the same screen, and a seeded spread is easier
                // to look at than a lucky one.
                const left = ((i * 37) % 100) + (i % 3);
                const delay = (i % 6) * 0.12;
                const duration = 1.5 + ((i * 7) % 9) / 10;
                const wide = i % 3 === 0;
                return (
                    <span
                        key={i}
                        className={`animate-confetti-fall absolute top-0 block rounded-[1px] ${i % 2 ? 'bg-accent' : 'bg-accent/50'}`}
                        style={{
                            left: `${left}%`,
                            width: wide ? 7 : 4,
                            height: wide ? 4 : 9,
                            animationDelay: `${delay}s`,
                            animationDuration: `${duration}s`,
                        }}
                    />
                );
            })}
        </div>
    );
}

/** The project's icon in its disc, with the tick that says finished. */
function Crest({ icon }: { icon: string }) {
    return (
        // In rem, like the tick badge on its corner: at 160% a 76px disc wore
        // a 45px badge.
        <div className="relative mx-auto h-[4.75rem] w-[4.75rem]">
            {/* Two rings of accent at low alpha: a halo, so the crest reads as lit
                rather than as a flat chip. No animation — it is in the poster too. */}
            <div className="absolute -inset-3 rounded-full bg-accent/10" aria-hidden="true" />
            <div className="absolute inset-0 rounded-full bg-accent/20" aria-hidden="true" />
            <div className="absolute inset-0 flex items-center justify-center overflow-hidden text-[2.125rem] leading-none text-accent-fg" aria-hidden="true">
                <ProjectIcon icon={icon} className="h-9 w-9" />
            </div>
            <span className="absolute -bottom-0.5 -end-0.5 flex h-7 w-7 items-center justify-center rounded-full bg-accent ring-4 ring-white dark:ring-slate-900">
                <Check className="h-4 w-4 text-white" strokeWidth={3} aria-hidden="true" />
            </span>
        </div>
    );
}

/**
 * The shape of the effort, week by week or day by day.
 *
 * Drawn as `div`s with a height, like the deck forecast: thirty numbers do not
 * justify a chart library, and a bar that carries its own label is legible to a
 * screen reader. `items-stretch` rather than `items-end` on purpose — a
 * percentage height against a parent with no definite height resolves to zero,
 * which would draw every busy day as nothing and every EMPTY day as its hairline.
 */
/** Fewer buckets than this keep their own width and centre as a group. */
const NARROW_BELOW = 8;
const NARROW_BAR_PX = 26;

function ActivityBars({ buckets, name, label }: {
    buckets: { start: string; count: number }[];
    /** The chart's name: the period it covers. Each bar names its own day. */
    name: string;
    label: (start: string, count: number) => string;
}) {
    const peak = Math.max(1, ...buckets.map(b => b.count));
    // A three-day project is three bars, and three bars stretched across 330px
    // are three slabs — the chart stops reading as a chart. Past this count they
    // are thin enough to share the width; below it they keep their own and the
    // row centres, which says "not much time passed" rather than "here is a
    // diagram of three enormous things".
    const narrow = buckets.length < NARROW_BELOW;
    return (
        <div
            className={`flex items-stretch gap-[3px] ${narrow ? 'justify-center' : ''}`}
            style={{ height: '4.25rem' }}
            role="group"
            aria-label={name}
        >
            {buckets.map(bucket => {
                const description = label(bucket.start, bucket.count);
                return (
                    <div
                        key={bucket.start}
                        className={`flex min-w-0 flex-col justify-end ${narrow ? '' : 'flex-1'}`}
                        style={narrow ? { width: NARROW_BAR_PX } : undefined}
                        title={description}
                    >
                        <div
                            className={`w-full rounded-t ${bucket.count > 0 ? 'bg-accent' : 'bg-slate-200 dark:bg-slate-700'}`}
                            style={{ height: bucket.count > 0 ? `${Math.max(8, (bucket.count / peak) * 100)}%` : 2 }}
                            role="img"
                            aria-label={description}
                        />
                    </div>
                );
            })}
        </div>
    );
}
