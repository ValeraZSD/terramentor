import { CSSProperties, ReactNode, useContext } from 'react';
import { useAccentVars } from '../../hooks/useAccentVars';
import { ArrowUpRight } from 'lucide-react';
import ExternalSearchButton from '../ExternalSearchButton';
import HeadStartBanner from './HeadStartBanner';
import { STREAM_SCROLL_MARGIN, StreamHeadingShift, StreamTopic, useCourseLine, useStreamHeading } from './streamCourse';
import { FeedCard, PlacementHeadStart, TransferInfo } from '../../types';
import { useTranslation } from 'react-i18next';
import { IconButton } from '../ui/Button';
import ProgressBar from '../ui/ProgressBar';

interface Props {
    /** Project colour — re-points the accent vars for the whole chapter. */
    projectColor?: string | null;
    projectName?: string | null;
    /** Which project this chapter belongs to — the feed spans all of them, so
     *  the store's "current project" is null here and can't supply it. */
    projectId?: number | null;
    nodeTitle: string;
    /** True when an earlier chapter in this feed already covered the same topic. */
    continued?: boolean;
    onOpenNode?: () => void;
    /**
     * A head start — "you proved this elsewhere", or a placement answer —
     * belongs to the chapter, not to a card, because the topic is the thing
     * already known. Rendered under the header so it is the first thing read,
     * before the lesson it offers to skip.
     */
    transfer?: TransferInfo | null;
    placement?: PlacementHeadStart | null;
    /** This chapter ends in its checkpoint, so the head start is no longer an offer. */
    taughtOut?: boolean;
    nodeId?: number;
    gateMode?: 'off' | 'advisory' | 'enforced';
    /** The topic's lesson in parts: how many there are and how many are read,
     *  over the whole stream and earlier visits (`lessonParts`). Null for a
     *  one-part lesson, which has nothing to count. */
    parts?: LessonParts | null;
    children: ReactNode;
}

export interface LessonParts {
    read: number;
    total: number;
    /** The part numbers read (1-based, ascending): a segment fills for its own part, not by count. */
    readParts: number[];
}

/**
 * How far the learner is through a topic's lesson parts, for its chapter
 * header. Counts parts read on an earlier visit (`readBefore` on the topic's
 * first unread part) and parts read in this stream, across every chapter of
 * the topic: a topic split by a review round is still one lesson. Counted by
 * part number, so a part read here and then quoted in `readBefore` by a later
 * page counts once. A part reported before it was read is done but not read,
 * as on its own card.
 */
export function lessonParts(
    cards: readonly FeedCard[],
    nodeId: number,
    done: Record<string, boolean>,
    reported: (card: FeedCard) => boolean = () => false,
): LessonParts | null {
    let total = 0;
    const read = new Set<number>();
    for (const c of cards) {
        if (c.kind !== 'lesson' || c.nodeId !== nodeId) continue;
        total = Math.max(total, c.partCount);
        for (const p of c.readBefore ?? []) read.add(p.partIndex);
        // A kept part of a finished topic was read on an earlier visit.
        if (c.saved && c.readAt && !reported(c)) read.add(c.partIndex);
        if (done[c.key] && !reported(c)) read.add(c.partIndex);
    }
    const readParts = [...read].filter(p => p >= 1 && p <= total).sort((a, b) => a - b);
    return total > 1 ? { read: readParts.length, total, readParts } : null;
}

/** One segment per part, read ones filled, and the count in words. */
function PartsProgress({ read, total, readParts }: LessonParts) {
    const { t } = useTranslation();
    return (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            {/* Each segment is a ProgressBar of one, so the track and fill are
                the app's one bar; the words beside it are what is read out. */}
            <div className="flex gap-1" aria-hidden="true">
                {Array.from({ length: total }, (_, i) => (
                    <ProgressBar key={i} decorative size="sm" value={readParts.includes(i + 1) ? 1 : 0} max={1} className="w-6" />
                ))}
            </div>
            {/* Polite: a part finished in the stream changes the count, and it is said. */}
            <p aria-live="polite" className="text-sm text-slate-600 dark:text-slate-300">
                {read === 0
                    ? t("Lesson in {{count}} parts", { count: total })
                    : t("{{read}} of {{count}} parts read", { read, count: total })}
            </p>
        </div>
    );
}

/**
 * A chapter: every consecutive feed card for the same topic, under ONE header.
 *
 * Rendering each part, question and checkpoint as a standalone card would
 * repeat the project name and the topic title five times for a four-part topic —
 * the reader would have to re-establish "am I still in the same thing?" at
 * every scroll. A chapter states the topic once, at the top, and the parts
 * inside flow as continuous prose separated by hairlines.
 *
 * The header is deliberately NOT sticky. A running header sounds right for a
 * book but reads as a glitch here: it parks itself in the middle of the prose,
 * translucent, with the part heading sliding underneath. The topic is one scroll
 * up if you need it.
 */
export default function ChapterGroup({
    projectColor, projectName, projectId, nodeTitle, continued = false, onOpenNode,
    transfer = null, placement = null, taughtOut = false, nodeId, gateMode, parts = null, children,
}: Props) {
    const { t } = useTranslation();
    const accentStyle = useAccentVars(projectColor);
    // Not on a course's own page, whose header already names it.
    const courseLine = useCourseLine(projectName);
    const Heading = useStreamHeading(2);
    // Nor its title, its search and its way to the topic on the topic's own
    // Study page, whose header has all three. The parts' headings then come
    // straight under that one.
    const named = useContext(StreamTopic) === nodeId && nodeId != null;
    const shift = useContext(StreamHeadingShift);

    // The project rail is ONE device in the feed and has to be drawn one way:
    // the card's own LEFT BORDER, 4px against the other three at 1px. A border
    // follows `rounded-2xl`, so the colour sweeps around the top-left and
    // bottom-left arcs and thins out where it meets the hairline — the rail
    // turns the corner instead of being cut off by it. Defined here and in
    // `FeedCardShell`, nowhere else. Two things it must not become, both tried:
    // an absolute `inset-y-0 w-1` strip clipped by `overflow-hidden` (full
    // height, but the radius CUTS it — a flat end, no wrap), and a strip held
    // clear of the corners with `top-4 bottom-4` (square ends and short).
    // The colour is set INLINE because the class form loses the cascade:
    // `dark:border-slate-700` sets `border-color` for all four sides at
    // specificity (0,2,0) and beats a plain `border-s-accent`, which turned the
    // rail grey in dark mode.
    const railStyle = { ...(accentStyle ?? {}), borderInlineStartColor: 'rgb(var(--accent-rgb))' } as CSSProperties;

    return (
        <article
            style={railStyle}
            aria-label={nodeTitle}
            className="relative overflow-hidden rounded-2xl border border-s-4 border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-sm"
        >
            {named ? parts && (
                <div className="px-4 sm:px-6 pb-3 pt-1.5 border-b border-hairline"><PartsProgress {...parts} /></div>
            ) : (
            <header className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3 rounded-t-2xl border-b border-slate-100 dark:border-slate-700/70">
                {/* `truncate` on a card's own title assumes one line is always
                    enough. At a large UI scale it is not: the column can get
                    far less width than a long title needs, leaving "Doppler
                    Eff…" — the reader is told which project and nothing about
                    which topic. A heading in a card has vertical room it does
                    not have horizontal room, so the title wraps (capped at two
                    lines) and only the project line above it still truncates. */}
                <div className="min-w-0 flex-1">
                    {courseLine && (
                        <p className="text-2xs font-medium text-slate-500 dark:text-slate-400 truncate">
                            {courseLine}
                        </p>
                    )}
                    <Heading className="text-base sm:text-lg font-semibold text-slate-900 dark:text-white line-clamp-2 break-words">
                        {nodeTitle}
                        {continued && (
                            <span className="ms-2 text-xs font-normal text-slate-500 dark:text-slate-400">{t("continued")}</span>
                        )}
                    </Heading>
                    {parts && <PartsProgress {...parts} />}
                </div>
                {/* Spaced as the thumbs of the parts are, so the four stand in two columns. */}
                <div className="flex items-center gap-1 shrink-0">
                    {/* Video explanations of the same topic, one tap away — the
                        detour the reader was making by hand (copy title → switch
                        app → paste into YouTube), which ended the session. */}
                    <ExternalSearchButton title={nodeTitle} context={projectName} projectId={projectId} variant="icon" />
                    {onOpenNode && (
                        <IconButton
                            size="sm"
                            onClick={onOpenNode}
                            title={t("Open this topic")}
                            label={t("Open {{nodeTitle}}", { nodeTitle })}
                            icon={<ArrowUpRight className="w-4 h-4" />}
                        />
                    )}
                </div>
            </header>
            )}
            {/* Only on the chapter that opens the topic — a "continued" chapter
                is the same head start a scroll further down, and repeating the
                offer there would read as a second, different one. */}
            {(transfer || placement) && nodeId != null && projectId != null && !continued && (
                <HeadStartBanner
                    transfer={transfer}
                    placement={placement}
                    taughtOut={taughtOut}
                    nodeId={nodeId}
                    nodeTitle={nodeTitle}
                    projectId={projectId}
                    gateMode={gateMode}
                />
            )}
            {/* `--card-pad`: its side margin by name, for a drawing that fills the card (LessonCard). */}
            <div className="px-[--card-pad] [--card-pad:1rem] sm:[--card-pad:1.5rem]">
                <StreamHeadingShift.Provider value={named ? shift - 1 : shift}>{children}</StreamHeadingShift.Provider>
            </div>
        </article>
    );
}

/**
 * One item inside a chapter (a lesson part, a question, the checkpoint). Keeps
 * the focus target + scroll anchor that FeedView's advance-to-next needs, and
 * separates itself from the previous item with a hairline instead of a whole
 * new card. The scroll margin clears the feed's strip and a course block's
 * pinned header (`STREAM_SCROLL_MARGIN`) so an advanced-to section never lands
 * under either.
 */
export function ChapterSection({ innerRef, children }: {
    innerRef: (el: HTMLElement | null) => void;
    children: ReactNode;
}) {
    return (
        <div
            ref={innerRef}
            tabIndex={-1}
            style={{ scrollMarginTop: STREAM_SCROLL_MARGIN }}
            className="chapter-section relative outline-none py-5 border-t border-slate-100 dark:border-slate-700/60 first:border-t-0 first:pt-4"
        >
            {children}
        </div>
    );
}
