import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, ChevronRight } from 'lucide-react';
import { api } from '../api';
import { useStore } from '../store';
import { Button } from './ui/Button';
import type { LessonSummary } from '../types';

/**
 * A finished or skipped topic's row in its details: the lesson kept for it,
 * opened on the topic's Study page, where its parts read as they were taught.
 *
 * Nothing at all when no part is kept: a row saying "no lesson" is a control
 * with nothing behind it. `refreshKey` reloads it when the topic's status,
 * title or Overview changes under it; the row on screen stays until the new
 * answer arrives, so a save does not make it blink.
 */
export default function TopicLesson({ nodeId, projectId, refreshKey }: { nodeId: number; projectId: number; refreshKey?: string }) {
    const { t } = useTranslation();
    const studyNode = useStore(s => s.studyNode);
    // Tagged with its topic: another topic's answer is never shown here.
    const [loaded, setLoaded] = useState<{ nodeId: number; lesson: LessonSummary } | null>(null);

    useEffect(() => {
        let cancelled = false;
        api.getLessonSummary(nodeId)
            .then(lesson => { if (!cancelled) setLoaded({ nodeId, lesson }); })
            .catch(() => { /* a panel line, not worth a toast */ });
        return () => { cancelled = true; };
    }, [nodeId, refreshKey]);

    const lesson = loaded?.nodeId === nodeId ? loaded.lesson : null;
    if (!lesson || lesson.parts <= 0) return null;

    return (
        <div className="space-y-1.5 rounded-lg border border-slate-200/60 bg-slate-50 p-3 dark:border-slate-700/60 dark:bg-slate-900/40">
            <div className="flex items-center justify-between gap-3">
                <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-300">
                    <BookOpen className="h-4 w-4 shrink-0 text-accent-fg" aria-hidden="true" />
                    {t("Lesson in {{count}} parts", { count: lesson.parts })}
                </p>
                <Button
                    size="sm"
                    trailing={<ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />}
                    onClick={() => studyNode(projectId, nodeId)}
                    aria-label={t("Open the lesson")}
                    className="shrink-0"
                >
                    {t("Open")}
                </Button>
            </div>
            {lesson.changed && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t("The topic changed since this lesson was written.")}
                </p>
            )}
        </div>
    );
}
