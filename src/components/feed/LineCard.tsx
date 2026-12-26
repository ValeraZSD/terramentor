import { useId, type ReactNode, type Ref } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton } from '../ui/Button';

/** One thing Today offers, said in a line: what it is, the way to it, and a way to put it away. */
export default function LineCard({ ref, icon, title, children, action, onAction, onDismiss }: {
    /** The card itself, for the focus once an Undo brought it back. */
    ref?: Ref<HTMLElement>;
    icon: ReactNode;
    title: string;
    children: ReactNode;
    action: string;
    onAction: () => void;
    onDismiss: () => void;
}) {
    const { t } = useTranslation();
    const id = useId();
    return (
        <section ref={ref} tabIndex={ref ? -1 : undefined} aria-labelledby={`${id}-title`} className="[container-type:inline-size] outline-none rounded-2xl border border-line bg-surface px-4 sm:px-5 py-3">
            {/* A narrow card: the button goes under the words, not beside them. */}
            <div className="grid grid-cols-[auto_1fr_auto] [@container_(min-width:28rem)]:grid-cols-[auto_1fr_auto_auto] items-start [@container_(min-width:28rem)]:items-center gap-x-3 gap-y-2">
                <span className="p-1.5 rounded-lg bg-accent/10 text-accent-fg shrink-0" aria-hidden="true">{icon}</span>
                <div className="min-w-0">
                    <h2 id={`${id}-title`} className="text-sm font-semibold text-strong">{title}</h2>
                    <p className="text-sm text-secondary">{children}</p>
                </div>
                <Button size="sm" variant="neutral" className="col-start-2 row-start-2 justify-self-start [@container_(min-width:28rem)]:col-start-3 [@container_(min-width:28rem)]:row-start-1" onClick={onAction} aria-describedby={`${id}-title`}>{action}</Button>
                <IconButton size="sm" className="col-start-3 row-start-1 [@container_(min-width:28rem)]:col-start-4" onClick={onDismiss} label={t("Not now")} icon={<X className="w-4 h-4" aria-hidden="true" />} />
            </div>
        </section>
    );
}
