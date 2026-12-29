import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Calendar, CalendarCheck, Layers, TriangleAlert } from 'lucide-react';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { shortDay } from '../plan/verdict';
import type { DaysOffEffect, DaysOffPreview } from './breakData';

/**
 * What days off do, in at most a line for each thing worth knowing: whether the
 * deadlines still hold, and how many cards will wait. A course is named only
 * when its date is in doubt or moves; the ones that are fine are one line.
 */
export default function BreakSummary({ preview: { effects, waiting }, today }: { preview: DaysOffPreview; today: string }) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    // A date never breaks over two lines.
    const day = (d: string) => shortDay(d, today).replace(/ /g, '\u00a0');
    const late = effects.filter(e => e.fits === false);
    const early = effects.filter(e => e.fits !== false && e.lastDay);
    // Not said while it is too early to tell for one of them.
    const all = effects.length > 0 && effects.every(e => e.fits && !e.lastDay);
    const price = ({ unit, after, best }: DaysOffEffect) => {
        if (after == null || best == null) return null;
        // Whole ones, rounded apart: what is asked for is never less than what was done.
        const [need, did] = [Math.ceil(after), Math.floor(best)];
        if (did < 1 || need <= did) return null;
        return unit === 'cards'
            ? t("You would need {{after}} new cards a week. In your best weeks you did {{best}}.", { count: need, after: num(need), best: num(did) })
            : t("You would need {{after}} topics a week. In your best weeks you did {{best}}.", { count: need, after: num(need), best: num(did) });
    };
    if (!late.length && !early.length && !all && !waiting) return null;
    return (
        <ul className="space-y-2 text-body sm:text-sm text-secondary text-pretty">
            {late.map(e => (
                <Line key={e.projectId} icon={<TriangleAlert className="text-warning" />}>
                    <span className="block text-strong">{t("{{course}} may not be done by {{date}}", { course: e.name, date: day(e.deadline) })}</span>
                    <span className="block text-sm text-muted">{price(e)}</span>
                </Line>
            ))}
            {early.map(e => (
                <Line key={e.projectId} icon={<Calendar className="text-muted" />}>
                    {t("The deadline of {{course}}, {{deadline}}, is in your days off. Its last topic is planned for {{date}}.", { course: e.name, deadline: day(e.deadline), date: day(e.lastDay!) })}
                </Line>
            ))}
            {all && (
                <Line icon={<CalendarCheck className="text-success" />}>{t("You still meet every deadline")}</Line>
            )}
            {waiting && (
                <Line icon={<Layers className="text-muted" />}>
                    {waiting.days > 1
                        ? t("About {{cards}} cards will wait when you are back, shared out over {{count}} days", { cards: num(waiting.cards), count: waiting.days })
                        : t("About {{count}} cards will wait when you are back", { count: waiting.cards })}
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
