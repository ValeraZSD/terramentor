/**
 * The parts of the learner's files that the course does not teach. Said where
 * the goal and the outline are read, so a missing chapter is never a puzzle,
 * with the way to change which parts are in (CourseParts.tsx).
 */
import { useEffect, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../../store';
import { api } from '../../api';
import ActionLine from '../ui/ActionLine';
import { Button } from '../ui/Button';
import CourseParts from './CourseParts';
import type { CreationRun } from './creationRuns';

/** The titles in a course's `left_out` column. */
export function leftOutOf(stored: string | null | undefined): string[] {
    try {
        const list: unknown = JSON.parse(stored || '[]');
        return Array.isArray(list) ? list.filter((t): t is string => typeof t === 'string' && !!t.trim()) : [];
    } catch { return []; }
}

/** What a run left out: as its server told it, or as the course keeps it once the page was loaded again. */
export function useLeftOut(run: CreationRun): string[] {
    const stored = useStore(s => s.projects.find(p => p.id === run.projectId)?.left_out);
    return run.leftOut ?? leftOutOf(stored);
}

/** Drawn before "Show all": a goal of two chapters leaves out the rest of the book. */
const FIRST = 5;

/** The button that opens the picker for a course; `look` is that of the screen it stands on. */
export function ChangeParts({ projectId, look }: { projectId: number; look?: Partial<ComponentProps<typeof Button>> }) {
    const { t } = useTranslation();
    const project = useStore(s => s.projects.find(p => p.id === projectId));
    const [open, setOpen] = useState(false);
    if (!project) return null;
    return (
        <>
            <Button size="sm" {...look} onClick={() => setOpen(true)}>{t("Choose parts of your files")}</Button>
            {open && <CourseParts course={{ id: project.id, name: project.name, color: project.color }} onClose={() => setOpen(false)} />}
        </>
    );
}

export default function LeftOutParts({ titles, projectId }: { titles: string[]; projectId?: number | null }) {
    const { t } = useTranslation();
    const [all, setAll] = useState(false);
    // A course made from whole files leaves nothing out, and its parts can still be changed.
    const [files, setFiles] = useState(false);
    const stored = useStore(s => s.projects.find(p => p.id === projectId)?.left_out);
    useEffect(() => {
        if (projectId == null || titles.length) return;
        let gone = false;
        api.hasCourseParts(projectId).then(r => { if (!gone) setFiles(r.files); }).catch(() => {});
        return () => { gone = true; };
    }, [projectId, titles.length, stored]);
    if (!titles.length) return files && projectId != null ? <ActionLine><ChangeParts projectId={projectId} /></ActionLine> : null;
    return (
        <section>
            <h3 className="text-help font-medium text-secondary">{t("Not in this course")}</h3>
            <ul className="mt-1.5 list-disc space-y-1 ps-5 text-help text-secondary">
                {(all || titles.length <= FIRST + 1 ? titles : titles.slice(0, FIRST)).map((title, i) => <li key={i} className="break-words"><bdi>{title}</bdi></li>)}
            </ul>
            {titles.length > FIRST + 1 && (
                <Button size="sm" variant="quiet" edge aria-expanded={all} onClick={() => setAll(v => !v)}>{all ? t("Show less") : t("Show all")}</Button>
            )}
            {projectId != null && <ActionLine className="mt-2"><ChangeParts projectId={projectId} /></ActionLine>}
        </section>
    );
}
