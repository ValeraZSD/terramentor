import { useId, type CSSProperties, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAccentVars } from '../../hooks/useAccentVars';
import { ProjectIcon } from '../ProjectIcon';
import { StreamCourse, StreamHeadingShift } from './streamCourse';
import { FOCUS_RING, cx } from '../ui/vocabulary';

/**
 * One course's run of Today (`courseBlocks.ts`): its name once, in a header
 * that stays at the top of the stream while any of the block is on screen and
 * is pushed off by the next block's, and the course's cards under it, none of
 * which repeats the name (`StreamCourse`).
 *
 * The header is opaque, never translucent: cards scroll under it, and text
 * showing through a pinned header is what got the topic header unpinned
 * (ChapterGroup). It is the way into the course: a course's name at the top
 * of its cards reads as a link to it, so it is one, with a chevron that says so.
 */
export default function CourseBlock({ name, color, icon, continued, onOpen, children }: {
    name: string;
    color: string | null | undefined;
    icon: string | null | undefined;
    continued: boolean;
    /** Opens the course's own page. */
    onOpen: () => void;
    children: ReactNode;
}) {
    const { t } = useTranslation();
    const headingId = useId();
    const accent = useAccentVars(color);
    return (
        // A named group, not a <section>: a region landmark per course would
        // list every course twice over in a screen reader's landmarks. What
        // scrolls into view stops below the pinned header through the
        // scroller's `scroll-padding-top` (FeedView), not a margin per card.
        // A block after another gets more room above it than the gap between
        // two parts of one course, so the change of course reads as the
        // bigger break. The header is wider than the cards so a card's shadow
        // never shows past it while scrolling under; its rule is only as wide
        // as the cards.
        <div role="group" aria-labelledby={headingId} className="space-y-5 [&:not(:first-child)]:pt-6">
            <h2
                id={headingId}
                data-course-heading=""
                style={accent as CSSProperties | undefined}
                className="sticky top-0 z-[5] -mx-3 sm:-mx-4 bg-canvas after:absolute after:bottom-0 after:inset-x-3 sm:after:inset-x-4 after:border-b after:border-line"
            >
                <button
                    type="button"
                    data-row="course"
                    onClick={onOpen}
                    className={cx('group flex w-full min-h-11 items-center gap-2.5 rounded-lg px-3 sm:px-4 py-2 text-start', FOCUS_RING, 'focus-visible:ring-inset')}
                >
                    <span className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 text-on-accent bg-accent">
                        <ProjectIcon icon={icon} className="h-4 w-4" />
                    </span>
                    {/* It wraps: the end of a long name is what tells two courses apart. */}
                    <span dir="auto" className="min-w-0 own-text text-heading leading-snug font-bold text-strong break-words can-hover:group-hover:text-accent-fg">{name}</span>
                    {continued && (
                        <span className="shrink-0 text-caption font-normal text-muted">{t("continued")}</span>
                    )}
                    <ChevronRight className="ms-auto h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
                </button>
            </h2>
            <StreamCourse.Provider value={name}>
                <StreamHeadingShift.Provider value={1}>
                    {children}
                </StreamHeadingShift.Provider>
            </StreamCourse.Provider>
        </div>
    );
}
