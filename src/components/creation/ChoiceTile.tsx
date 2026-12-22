import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cx, FOCUS_RING } from '../ui/vocabulary';

/** One of a window's few first choices: a card the whole of which is the button.
 *  In a window that is a size container its words outlive its drawings. */
export default function ChoiceTile({ icon, title, line, disabled, onClick }: {
    icon: ReactNode;
    title: string;
    line: string;
    disabled?: boolean;
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            data-tile=""
            disabled={disabled}
            onClick={onClick}
            className={cx(
                'flex w-full items-center gap-4 rounded-xl border border-slate-200 bg-white px-4 py-4 text-start transition-colors',
                'dark:border-slate-700 dark:bg-slate-800 can-hover:hover:border-accent disabled:opacity-45',
                FOCUS_RING,
            )}
        >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200 [@container(max-width:14rem)]:hidden">{icon}</span>
            <span className="min-w-0 flex-1">
                <span className="block text-base font-medium text-slate-900 dark:text-white">{title}</span>
                <span className="block text-sm text-slate-500 dark:text-slate-400">{line}</span>
            </span>
            <ChevronRight className="h-5 w-5 shrink-0 text-slate-400 [@container(max-width:14rem)]:hidden" aria-hidden="true" />
        </button>
    );
}
