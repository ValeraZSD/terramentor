// The small card of the Projects page: every course once it is finished or
// archived. Three to a row where the page is wide, one on a phone, in the same
// columns as the big cards (COMPACT_GRID shares their floor), so the two
// grids' edges line up.
//
// Mark and name on the first line with the menu; what it was and how it ended
// under the name.
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ProjectIcon } from '../ProjectIcon';
import { useAccentVars } from '../../hooks/useAccentVars';
import { cx, FOCUS_RING } from '../ui/vocabulary';

/** Same floor as the course grid (ProjectsGrid GRID), so columns match. */
export const COMPACT_GRID = 'grid gap-x-6 gap-y-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,21.25rem),1fr))]';

export function CompactCard({
    color, icon, name, meta, menu, onOpen, data,
}: {
    color: string;
    icon: string;
    name: string;
    /** What it was (its source, "Course", "Deck") and how it ended. */
    meta: ReactNode;
    menu: ReactNode;
    onOpen: () => void;
    data?: string;
}) {
    const { t } = useTranslation();
    const accent = useAccentVars(color) as CSSProperties;
    return (
        // The whole card opens the course for the pointer; the keyboard and a
        // screen reader reach that through the title.
        <div
            data-compact={data}
            style={accent}
            onClick={onOpen}
            className="h-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 flex flex-col gap-3 cursor-pointer hover:border-slate-300 dark:hover:border-slate-600 hover:shadow-sm transition-[border-color,box-shadow]"
        >
            <div className="flex items-start gap-3 min-w-0">
                <div className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0 text-white bg-accent">
                    <ProjectIcon icon={icon} className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                    <button
                        type="button"
                        onClick={e => { e.stopPropagation(); onOpen(); }}
                        aria-label={t("Open {{name}}", { name })}
                        title={name}
                        data-row="title"
                        className={cx('-mx-1 px-1 block max-w-full text-start rounded font-medium leading-snug text-slate-900 dark:text-white line-clamp-2', FOCUS_RING)}
                    >
                        {name}
                    </button>
                    <div className="mt-0.5 text-sm flex items-center gap-1.5 min-w-0 text-slate-500 dark:text-slate-400">
                        {meta}
                    </div>
                </div>
                <div className="shrink-0 -me-1 -mt-1" onClick={e => e.stopPropagation()}>{menu}</div>
            </div>
        </div>
    );
}
