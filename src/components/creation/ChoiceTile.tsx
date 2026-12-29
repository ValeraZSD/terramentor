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
                'flex w-full items-center gap-4 rounded-xl border border-line bg-surface px-4 py-4 text-start transition-colors',
                'can-hover:hover:border-accent disabled:opacity-45',
                FOCUS_RING,
            )}
        >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-fill text-normal [@container(max-width:14rem)]:hidden">{icon}</span>
            <span className="min-w-0 flex-1">
                <span className="block text-base font-medium text-strong">{title}</span>
                <span className="block text-sm text-muted">{line}</span>
            </span>
            <ChevronRight className="h-5 w-5 shrink-0 text-faint [@container(max-width:14rem)]:hidden" aria-hidden="true" />
        </button>
    );
}
