/**
 * The parts of the learner's files that the course leaves out because the goal
 * asked for only some of them. Said where the goal and the outline are read, so
 * a missing chapter is never a puzzle; nothing when none were left out.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button';

/** The titles in a course's `left_out` column. */
export function leftOutOf(stored: string | null | undefined): string[] {
    try {
        const list: unknown = JSON.parse(stored || '[]');
        return Array.isArray(list) ? list.filter((t): t is string => typeof t === 'string' && !!t.trim()) : [];
    } catch { return []; }
}

/** Drawn before "Show all": a goal of two chapters leaves out the rest of the book. */
const FIRST = 5;

export default function LeftOutParts({ titles, className }: { titles: string[]; className?: string }) {
    const { t } = useTranslation();
    const [all, setAll] = useState(false);
    if (!titles.length) return null;
    return (
        <section className={className}>
            <h3 className="text-help font-medium text-secondary">{t("Left out, because your goal did not ask for it")}</h3>
            <ul className="mt-1.5 list-disc space-y-1 ps-5 text-help text-secondary">
                {(all || titles.length <= FIRST + 1 ? titles : titles.slice(0, FIRST)).map((title, i) => <li key={i} className="break-words"><bdi>{title}</bdi></li>)}
            </ul>
            {titles.length > FIRST + 1 && (
                <Button size="sm" variant="quiet" edge aria-expanded={all} onClick={() => setAll(v => !v)}>{all ? t("Show less") : t("Show all")}</Button>
            )}
        </section>
    );
}
