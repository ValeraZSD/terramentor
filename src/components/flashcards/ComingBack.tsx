import { RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cx } from '../ui/vocabulary';

/**
 * How many answered cards come round again before the run is over. The count
 * beside it stands still while they do, and without these words the press seemed
 * to do nothing. In no rating's colour: a new card rated Good is one of them, and
 * in red it was read as a count of mistakes. `short`: on a phone the number alone.
 */
export default function ComingBack({ count, short = false }: { count: number; short?: boolean }) {
    const { t } = useTranslation();
    if (count < 1) return null;
    return (
        <span title={t("{{count}} cards will come round again in this session", { count })}
            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-inset px-1.5 py-0.5 text-help font-medium tabular-nums text-secondary">
            <RotateCcw className="h-3 w-3 shrink-0" aria-hidden="true" />
            {short && <span className="sm:hidden" aria-hidden="true">{count}</span>}
            <span className={cx(short && 'max-sm:sr-only')}>{t("{{count}} coming back", { count })}</span>
        </span>
    );
}
