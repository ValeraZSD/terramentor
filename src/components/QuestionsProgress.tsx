import { useTranslation } from 'react-i18next';
import type { QuizSteps } from '../api';
import ProgressBar from './ui/ProgressBar';
import { cx } from './ui/vocabulary';

/** How far a set of questions is, while it is written and checked. */
export interface QuestionsStep {
    writing: boolean;
    written: number;
    ready: number;
    total: number;
    /** Being written in place of ones that failed their check, or came short. */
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
    return (s: QuestionsStep) => (!s.writing ? t("Checking the questions…") : s.replacing > 0 ? t("Writing more questions…") : t("Writing your questions…"));
}

/**
 * Half of the bar is the writing and half the checking, so it moves from the
 * first question on and is full when every one is ready. A failed question
 * leaves its half open until another passes; the bar never goes back.
 */
export default function QuestionsProgress({ step, centred = false, className }: { step: QuestionsStep; centred?: boolean; className?: string }) {
    const { t } = useTranslation();
    const { written, ready, total, replacing } = step;
    return (
        <div className={className}>
            <ProgressBar value={written + ready} max={2 * total} minVisible={2} decorative />
            <p className={cx('mt-2 text-sm tabular-nums text-slate-600 dark:text-slate-300', centred && 'text-center')}>
                {/* While others are written, "10 of 10 written" would contradict it. */}
                {!(step.writing && replacing > 0) && <><span className="whitespace-nowrap">{t("Written: {{done}} of {{total}}", { done: written, total })}</span>{' · '}</>}
                <span className="whitespace-nowrap">{t("Ready: {{done}} of {{total}}", { done: ready, total })}</span>
            </p>
        </div>
    );
}
