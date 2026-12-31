import { useState } from 'react';
import { AlertCircle, CirclePause, ExternalLink, Loader2, PenLine } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { LessonWrite } from '../../types';
import { addCreditUrl, failureFix, failureIsCalm, failureReason, lessonFailureFacts, settingsKey } from '../../utils/failureCause';
import { Button, ButtonLink } from '../ui/Button';

/**
 * A topic's page while its first lesson is being written (`lessonPending`,
 * utils/feedPlacement.ts): the page holds nothing to read yet, so it says so
 * and nothing else. The Overview standing in for the lesson is not shown: a
 * "Got it, continue" with no lesson behind it asks the learner to read
 * something that is not there. The lesson replaces this when it lands.
 */
export function LessonBeingWritten({ title }: { title?: string }) {
    const { t } = useTranslation();
    return (
        <div role="status" className="flex-1 flex items-center justify-center px-6 py-12">
            <div className="text-center max-w-sm">
                <Loader2 className="w-10 h-10 text-accent-fg animate-spin mx-auto mb-4" aria-hidden="true" />
                <p className="text-slate-600 dark:text-slate-300 font-medium">{t("Writing the lesson")}</p>
                {title && <p className="mt-1 text-sm text-slate-500 dark:text-slate-400 break-words">{title}</p>}
            </div>
        </div>
    );
}

/**
 * The same page where the learner's yes to the model is still missing
 * (src/modelPermission.ts): nothing failed, so it offers the lesson, and the
 * press asks.
 */
function LessonToWrite({ title, onWrite }: { title?: string; onWrite: () => Promise<void> }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    return (
        <div className="flex-1 flex items-center justify-center px-6 py-12">
            <div className="text-center max-w-sm">
                <PenLine className="w-10 h-10 text-accent-fg mx-auto mb-4" aria-hidden="true" />
                <p className="text-normal font-medium">{t("AI writes this lesson for you")}</p>
                {title && <p className="mt-1 text-help text-muted break-words">{title}</p>}
                <Button
                    variant="primary"
                    className="mt-6"
                    busy={busy}
                    onClick={async () => {
                        setBusy(true);
                        try { await onWrite(); } finally { setBusy(false); }
                    }}
                >
                    {t("Write the lesson")}
                </Button>
            </div>
        </div>
    );
}

/**
 * What helps after a lesson that was not written: Try again, and beside it
 * Add credits when the account is empty, or the AI settings when the cause is
 * a key, a model or a connection. That one is then the primary; `filled` false draws
 * both outlined, for a line in the stream. Nothing while AI is paused: a press
 * changes nothing, and the writer goes on by itself. Without `onRetry` the
 * press to try again is already on the page, so only the fix is drawn.
 */
export function LessonFailureActions({ write, onRetry, filled = true }: { write: LessonWrite; onRetry?: () => Promise<void>; filled?: boolean }) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const [busy, setBusy] = useState(false);
    const facts = lessonFailureFacts(write);
    const fix = failureFix(facts);
    const creditUrl = fix === 'credit' ? addCreditUrl(facts) : null;
    const size = filled ? undefined : 'sm';
    const retry = async () => {
        setBusy(true);
        try { await onRetry?.(); } finally { setBusy(false); }
    };
    if (fix === 'wait') return null;
    return (
        <>
            {onRetry && <Button size={size} variant={filled && fix === 'again' ? 'primary' : 'neutral'} onClick={retry} busy={busy}>{write.modelPermission ? t("Write the lesson") : t("Try again")}</Button>}
            {creditUrl && <ButtonLink size={size} variant={filled ? 'primary' : 'neutral'} href={creditUrl} target="_blank" rel="noopener noreferrer" trailing={<ExternalLink className="w-4 h-4" aria-hidden="true" />}>{t("Add credits")}</ButtonLink>}
            {fix === 'settings' && <Button size={size} variant={filled ? 'primary' : 'neutral'} onClick={() => navigate('/settings#ai')}>{t(settingsKey(facts))}</Button>}
        </>
    );
}

/**
 * The same page once the write failed: that it did, why in one sentence, and
 * what helps. The Overview is not offered instead: it is a summary, not the
 * lesson. The writer also tries again by itself when its backoff ends, and the
 * page then goes back to "Writing the lesson".
 */
export function LessonWriteFailed({ write, title, onRetry }: { write: LessonWrite; title?: string; onRetry: () => Promise<void> }) {
    const { t } = useTranslation();
    const facts = lessonFailureFacts(write);
    const why = write.reason ? failureReason(facts, t) : null;
    if (write.modelPermission) return <LessonToWrite title={title} onWrite={onRetry} />;
    const Icon = failureIsCalm(facts) ? CirclePause : AlertCircle;
    return (
        <div className="flex-1 flex items-center justify-center px-6 py-12">
            <div className="text-center max-w-md">
                <Icon className="w-10 h-10 text-slate-400 dark:text-slate-500 mx-auto mb-4" aria-hidden="true" />
                {/* Announced as it appears; the buttons are not part of the announcement. */}
                <div role="alert">
                    <p className="text-slate-700 dark:text-slate-200 font-medium">{t("This topic's lesson couldn't be written.")}</p>
                    {title && <p className="mt-1 text-sm text-slate-500 dark:text-slate-400 break-words">{title}</p>}
                    {why && <p className="mt-4 text-sm text-slate-600 dark:text-slate-300 break-words">{why}</p>}
                </div>
                <div className="mt-6 flex flex-wrap justify-center gap-2 empty:hidden">
                    <LessonFailureActions write={write} onRetry={onRetry} />
                </div>
            </div>
        </div>
    );
}
