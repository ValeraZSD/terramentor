import { ReactNode, CSSProperties, forwardRef } from 'react';
import { useAccentVars } from '../../hooks/useAccentVars';
import { CheckCircle2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useCourseLine, useStreamHeading } from './streamCourse';

interface Props {
    /** Project colour — re-points the accent vars inside the card (ProjectCard pattern). */
    projectColor?: string | null;
    projectName?: string | null;
    nodeTitle?: string | null;
    /** Small line under the project name, e.g. "Part 2 of 3 · Derivatives". */
    subtitle?: ReactNode;
    /** The small line runs the card's full width, under the badge too. */
    wideSubtitle?: boolean;
    /** Chip rendered at the top-right (e.g. "Overdue", "New card"). */
    badge?: ReactNode;
    done?: boolean;
    onOpenNode?: () => void;
    children: ReactNode;
}

/**
 * Common chrome for every feed card: white rounded card, project-accent strip
 * and header, done-check. Done cards keep their full size (collapsing them
 * would shift the scroll position of everything below) — they just show the
 * check and let the reader scroll on.
 */
const FeedCardShell = forwardRef<HTMLElement, Props>(function FeedCardShell(
    { projectColor, projectName: courseName, nodeTitle, subtitle, wideSubtitle = false, badge, done = false, onOpenNode, children }, ref,
) {
    const { t } = useTranslation();
    const projectName = useCourseLine(courseName);
    const Heading = useStreamHeading(3);
    // The rail is drawn exactly as in ChapterGroup: the card's own left border
    // at 4px, so it follows `rounded-2xl` around the top-left and bottom-left
    // corners instead of being cut flat by them. The colour is inline because
    // `dark:border-slate-700` on the same element beats a `border-s-accent`
    // class and turns the rail grey in dark mode.
    const accent = useAccentVars(projectColor);
    const accentStyle = accent && { ...accent, borderInlineStartColor: 'rgb(var(--accent-rgb))' } as CSSProperties;

    const line = subtitle && (
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</p>
    );

    return (
        // An article, not a section: a named section is a landmark, and the
        // stream holds several cards on the same topic under the same name.
        <article
            ref={ref}
            style={accentStyle}
            aria-label={nodeTitle || courseName || t("Feed card")}
            className={`relative bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden scroll-mt-20${projectColor ? ' border-s-4' : ''}`}
        >
            <div className="p-4 sm:p-6">
                {(projectName || nodeTitle || badge) && (
                    // The title keeps at least 12rem: a badge with a card's read
                    // aloud, flag and chips can be most of a
                    // phone's card, and beside it the title was cut to a word a
                    // line. Too wide, the badge takes a row of its own; the rows
                    // stack in reverse (cross-end is then the top) so it sits
                    // over the title at the end, where the flag always is.
                    <div className={`flex flex-wrap-reverse items-end justify-between gap-x-3 gap-y-1${wideSubtitle ? '' : ' mb-3'}`}>
                        <div className="min-w-0 flex-[1_1_12rem]">
                            {projectName && (
                                <p className="text-xs font-medium text-slate-500 dark:text-slate-400 truncate">
                                    {projectName}
                                </p>
                            )}
                            {nodeTitle && (
                                onOpenNode ? (
                                    <button data-row="title"
                                        onClick={onOpenNode}
                                        className="text-start text-base font-semibold text-slate-900 dark:text-white hover:underline line-clamp-2 break-words block max-w-full"
                                        title={t("Open this topic")}
                                    >
                                        {nodeTitle}
                                    </button>
                                ) : (
                                    <Heading className="text-base font-semibold text-slate-900 dark:text-white line-clamp-2 break-words">
                                        {nodeTitle}
                                    </Heading>
                                )
                            )}
                            {!wideSubtitle && line}
                        </div>
                        {/* Left out when empty: its gap would still keep the
                            title (and a flag floated in it) off the card's edge. */}
                        {(badge || done) && (
                            <div className="ms-auto flex items-center gap-2 shrink-0">
                                {badge}
                                {done && <CheckCircle2 className="w-5 h-5 text-emerald-500" aria-label={t("Completed")} />}
                            </div>
                        )}
                    </div>
                )}
                {/* Above the badge where a control floated in the line reaches
                    up into its row: under it, that part took no press. */}
                {wideSubtitle && <div className="relative mb-3">{line}</div>}
                {children}
            </div>
        </article>
    );
});

export default FeedCardShell;
