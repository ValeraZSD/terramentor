import { useTranslation } from 'react-i18next';
import type { QuizSteps } from '../api';
import { ProgressTrack } from './ui/ProgressBar';
import { cx } from './ui/vocabulary';

/** How far a set of questions is, while it is written and checked. */
export interface QuestionsStep {
    writing: boolean;
    written: number;
    ready: number;
    total: number;
    /** Being written in place of ones that failed their check. */
    replacing: number;
}

/** What a phase event says about the set, or null when it carries no count. */
export function questionsStep(phase: string, d?: QuizSteps): QuestionsStep | null {
    if (!d?.verifyTotal || (phase !== 'generating' && phase !== 'verifying')) return null;
    // An older server counts only the checks, once every question is written.
    return { writing: phase === 'generating', written: d.written ?? d.verifyTotal, ready: d.verified ?? 0, total: d.verifyTotal, replacing: d.replacing ?? 0 };
}

/** The heading over the bar. */
export function useStepTitle() {
    const { t } = useTranslation();
    return (s: QuestionsStep) => (!s.writing ? t("Checking the questions…")
        : s.replacing > 0 ? t("Replacing {{count}} questions that did not pass…", { count: s.replacing })
            : t("Writing your questions…"));
}

const READY = 'bg-accent-fg';
const WRITTEN = 'bg-accent-fg/40';

/**
 * One bar, two shades: the solid part is ready, the paler part is written and
 * not checked yet. The dot before each count says which shade it is.
 */
export default function QuestionsProgress({ step, centred = false, className }: { step: QuestionsStep; centred?: boolean; className?: string }) {
    const { t } = useTranslation();
    const { written, ready, total } = step;
    const part = (n: number) => ({ width: `${(Math.max(0, n) / total) * 100}%` });
    const grow = 'h-full shrink-0 transition-[width] duration-300 motion-off:transition-none';
    const count = (shade: string, text: string) => (
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className={cx('h-2 w-2 shrink-0 rounded-full', shade)} aria-hidden="true" />
            {text}
        </span>
    );
    return (
        <div className={className}>
            <ProgressTrack aria-hidden="true">
                <div className={cx(grow, READY)} style={part(ready)} />
                <div className={cx(grow, WRITTEN)} style={part(written - ready)} />
            </ProgressTrack>
            <p className={cx('mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums text-secondary', centred && 'justify-center')}>
                {count(WRITTEN, t("Written: {{done}} of {{total}}", { done: written, total }))}
                {count(READY, t("Ready: {{done}} of {{total}}", { done: ready, total }))}
            </p>
        </div>
    );
}
