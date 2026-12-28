// The course card of the Projects page, in every view: an active course, and
// one that is finished or archived. Three to a row where the page is wide, one
// on a phone (COMPACT_GRID), so the views' edges line up.
//
// The mark and the name on the first line with the menu, the name centred on
// the mark whether it takes one line or two (the line is two names high, so
// the marks of a row stay level). Under them what the course is about, only
// where the grid has few cards and room for them (index.css, `data-card-desc`),
// then what it was or how far it got, and an active course's footer.
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ProjectIcon } from '../ProjectIcon';
import { useAccentVars } from '../../hooks/useAccentVars';
import { cx, FOCUS_RING } from '../ui/vocabulary';

/**
 * `auto-fill` with a floor, never a viewport breakpoint: the layout follows
 * the room the page has. The floor is 21.25rem (340px); `min(100%, …)` lets a
 * phone narrower than that have one full-width column. Cards of one row
 * stretch to its tallest, and the footer is pinned to the bottom (`mt-auto`),
 * so the footers of a row sit level however the names wrap.
 */
export const COMPACT_GRID = 'grid gap-x-6 gap-y-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,21.25rem),1fr))]';

/**
 * Up to this many cards a grid is "few" (`data-few`) and, 40rem wide or more
 * (one course's column on a computer is 42rem), each card says what its course is about: three short cards on a wide
 * screen read as unfinished, while fourteen with a paragraph each are a wall
 * to scan, and on a phone the paragraph pushes Study off the screen.
 */
export const FEW_CARDS = 6;

export function CompactCard({
    color, icon, name, meta, description, menu, footer, onOpen, data, style, className,
}: {
    color: string;
    icon: string;
    name: string;
    /** What it was (its source, "Course", "Deck") and how it ended. */
    meta?: ReactNode;
    /** What the course is about; shown only in a grid of few cards with room. */
    description?: string | null;
    menu?: ReactNode;
    /** An active course's progress and its one action. */
    footer?: ReactNode;
    /** Without it there is nothing here to press: the course is only named, in grey. */
    onOpen?: () => void;
    data?: string;
    style?: CSSProperties;
    className?: string;
}) {
    const { t } = useTranslation();
    const accent = useAccentVars(color) as CSSProperties;
    return (
        <div
            data-compact={data}
            style={{ ...accent, ...style }}
            onClick={onOpen}
            className={cx('h-full rounded-xl border border-line bg-surface p-4 flex flex-col gap-3', onOpen && 'cursor-pointer hover:border-slate-300 dark:hover:border-slate-600 hover:shadow-sm transition-[border-color,box-shadow]', className)}
        >
            {/* Two title lines high whatever the name's length (2 x 1.375rem),
                so the mark, the name and the menu sit at one height on every
                card of a row, and what is under them starts on one line. */}
            <div data-card-head="" className="flex items-center gap-3 min-w-0 min-h-11">
                <div className={cx('w-10 h-10 rounded-lg flex items-center justify-center shrink-0', onOpen ? 'text-on-accent bg-accent' : 'text-muted bg-fill')}>
                    <ProjectIcon icon={icon} className="h-5 w-5" />
                </div>
                {/* Each course is a heading under the page's h2, so a screen reader can move card to card. */}
                <h3 className="min-w-0 flex-1">
                    {onOpen ? (
                        <button
                            type="button"
                            onClick={e => { e.stopPropagation(); onOpen(); }}
                            aria-label={t("Open {{name}}", { name })}
                            title={name}
                            data-row="title"
                            className={cx('-mx-1 px-1 min-h-6 max-w-full text-start rounded font-medium leading-snug text-strong line-clamp-2 break-words', FOCUS_RING)}
                        >
                            {/* The name keeps its own direction (punctuation at its end) while the line stays on the card's start edge. */}
                            <bdi>{name}</bdi>
                        </button>
                    ) : (
                        <span title={name} data-row="title" className="font-medium leading-snug text-muted line-clamp-2 break-words"><bdi>{name}</bdi></span>
                    )}
                </h3>
                {menu && <div className="shrink-0 -me-1" onClick={e => e.stopPropagation()}>{menu}</div>}
            </div>
            {description && (
                <p data-card-desc="" className="text-sm text-muted"><bdi>{description}</bdi></p>
            )}
            {meta && (
                <div className="text-sm flex items-center gap-1.5 min-w-0 text-muted">
                    {meta}
                </div>
            )}
            {footer && <div className="mt-auto">{footer}</div>}
        </div>
    );
}
