import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarCheck, Layers, TriangleAlert } from 'lucide-react';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { shortDay } from '../plan/verdict';
import type { DaysOffPreview } from './breakData';

/**
 * What days off do, in at most a line for each thing worth knowing: whether the
 * deadlines still hold, and how many cards will wait. A course is named only
 * when its date is in doubt or moves; the ones that are fine are one line.
 */
export default function BreakSummary({ preview: { effects, waiting }, today }: { preview: DaysOffPreview; today: string }) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const late = effects.filter(e => !e.fits);
    const early = effects.filter(e => e.fits && e.lastDay);
    if (!effects.length && !waiting) return null;
    return (
        <ul className="space-y-2 text-body sm:text-sm text-secondary text-pretty" aria-live="polite">
            {late.map(e => (
                <Line key={e.projectId} icon={<TriangleAlert className="text-warning" />}>
                    <span className="block text-strong">{t("{{course}} may not be done by {{date}}", { course: e.name, date: shortDay(e.deadline, today) })}</span>
                    <span className="block text-sm text-muted">{t("It would take {{after}} topics a week. Your best weeks were {{best}}.", { after: num(e.after), best: num(e.best) })}</span>
                </Line>
            ))}
            {early.map(e => (
                <Line key={e.projectId} icon={<CalendarCheck className="text-muted" />}>
                    {t("{{course}} ends in your days off: its last topic is planned for {{date}}", { course: e.name, date: shortDay(e.lastDay!, today) })}
                </Line>
            ))}
            {effects.length > 0 && !late.length && !early.length && (
                <Line icon={<CalendarCheck className="text-success" />}>{t("You still meet every deadline")}</Line>
            )}
            {waiting && (
                <Line icon={<Layers className="text-muted" />}>
                    {waiting.days > 1
                        ? t("About {{cards}} cards will wait, shared out over {{days}} days", { cards: num(waiting.cards), days: num(waiting.days) })
                        : t("About {{cards}} cards will wait for you", { cards: num(waiting.cards) })}
                </Line>
            )}
        </ul>
    );
}

function Line({ icon, children }: { icon: ReactNode; children: ReactNode }) {
    return (
        <li className="flex items-start gap-2.5">
            <span className="flex h-[1lh] shrink-0 items-center [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true">{icon}</span>
            <span className="min-w-0">{children}</span>
        </li>
    );
}
