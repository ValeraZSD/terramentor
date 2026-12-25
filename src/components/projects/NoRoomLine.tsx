// The Courses page's one line for a phone that has no room for them all, over
// the cards. The app on the Home Screen brings every active course by itself and
// says nothing of it, so this is the one thing about it that somebody has to know
// before they leave: that not all of them are coming. What to do about it is in
// Settings › Downloads, where a course can be removed and the rest tried again.
import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { useHeld } from '../../offline/downloads';
import { isStudied, useAutomatic } from '../../offline/keepAll';
import ActionLine, { ACTION_LINE_TEXT } from '../ui/ActionLine';
import { Button } from '../ui/Button';
import { cx } from '../ui/vocabulary';
import type { Project } from '../../types';

export function NoRoomLine({ courses, className }: { courses: Project[]; className?: string }) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const full = useAutomatic() === 'room';
    const held = useHeld();
    const short = full && courses.some(c => isStudied(c) && !held.some(h => h.id === c.id));
    return (
        // The live region is there first, so a sentence that comes while the page is open is read out.
        <div data-no-room={short} className={short ? cx('flex flex-wrap items-center gap-x-4 gap-y-2', className) : undefined}>
            <p role="status" className={cx(ACTION_LINE_TEXT, 'sm:flex-initial flex items-start gap-1.5 text-sm text-strong')}>
                {short && (
                    <>
                        <CircleAlert className="w-4 h-4 mt-[0.15em] shrink-0 text-warning" aria-hidden="true" />
                        <span className="min-w-0">{t("Not enough space on this device to download every course.")}</span>
                    </>
                )}
            </p>
            {short && <ActionLine className="sm:grow-0"><Button onClick={() => navigate('/settings#downloads')}>{t("Downloads")}</Button></ActionLine>}
        </div>
    );
}
