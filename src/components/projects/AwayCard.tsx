// A course that is not on this device, while the computer cannot be reached and
// others are here: its name, so nobody looks for it in vain, and nothing to press.
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { KnownCourse } from '../../offline/courses';
import { CompactCard } from './CompactCard';

/** `row`: what became of its download, where one was under way. */
export function AwayCard({ course, row }: { course: Pick<KnownCourse, 'name' | 'color' | 'icon'>; row?: ReactNode }) {
    const { t } = useTranslation();
    return <CompactCard data="away" color={course.color} icon={course.icon} name={course.name} meta={row ?? t("Not downloaded")} />;
}
