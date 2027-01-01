import type { ReactNode } from 'react';
import { AlertTriangle, CirclePause, ExternalLink, RotateCcw, WifiOff, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, ButtonLink, IconButton } from './ui/Button';
import { addCreditUrl, failureFix, isPause, plainCause, providerWords, settingsKey, type FailureFacts } from '../utils/failureCause';

/**
 * A chat turn that failed, said where the learner is looking.
 *
 * A toast alone is the wrong instrument for a failed send, in two separate ways.
 *
 * It is in the wrong PLACE: the assistant is a full-screen overlay on a phone,
 * so a toast can land behind the panel the learner is staring at and the send
 * simply appears to do nothing (`z-[60]` on ToastContainer fixes the painting;
 * this fixes the reading — the answer to "what happened to my question" belongs
 * where the question was, not in the corner of a different layer).
 *
 * And it is the wrong SHAPE: a toast expires. The one thing a learner wants
 * after a failed send is to send it again, and a control that disappears after
 * four seconds cannot offer that. So the row stays until it is used or
 * dismissed, and it carries the retry.
 *
 * The reason is the heading: it says what happened ("No AI model is
 * connected."), where a generic "it did not send" would leave the learner to
 * read on for the why. Where the text went is not said: the learner sees it,
 * back in the composer or still in the log above the card.
 *
 * `unreached`: the send got no answer because the computer cannot be reached.
 * That is no error of the assistant's and nothing alarming, so it takes the
 * connection line's own calm look (neutral strip, amber WifiOff) rather than
 * the warning card, and is a status, not an alert. It shows only when the text
 * could not go back to the composer (a newer draft holds the box); a turn whose
 * text did go back gets no card at all, since the connection line says why and
 * Send stays greyed out until the computer answers.
 *
 * A pause (`isPause`: AI is held back on purpose) is the same calm
 * strip with a pause mark and no retry: sending again changes nothing.
 *
 * A fix elsewhere stands beside the retry, as on every failure: "Add credits"
 * for an empty account, the AI settings (`onSetUpAI`) for a key or a model.
 *
 * `action` takes the retry's place when sending again cannot work yet: with no
 * model connected the way on is to connect one, not to send the same question
 * into the same refusal.
 *
 * `failure`: the task's failure record, when the turn failed at the model's
 * endpoint. A cause the app knows (no credit left, a refused key, a rate
 * limit) is said in plain words (`plainCause`), and the provider's raw reply
 * stays in the task dock's record, built for bug reports. The card once
 * printed "Chat request to https://openrouter.ai/api/v1 failed (402):" and
 * the JSON body for an empty OpenRouter balance. A cause it does not know
 * still shows what the provider said, in full, under one plain line.
 */
export default function ChatTurnError({ message, failure, onRetry, onDismiss, retryDisabled = false, unreached = false, action, onSetUpAI }: {
    /** Why it failed, as the server or the transport put it. */
    message: string;
    /** The failure record, when the server sent one (`AITaskFailure`). */
    failure?: FailureFacts | null;
    onRetry: () => void;
    onDismiss: () => void;
    /** True while another turn is in flight — retrying now would be refused anyway. */
    retryDisabled?: boolean;
    /** The computer gave no answer (`utils/serverReach.ts`). */
    unreached?: boolean;
    /** Shown instead of "Try again". */
    action?: ReactNode;
    /** Goes to the AI settings, for a cause that is put right there. */
    onSetUpAI?: () => void;
}) {
    const { t } = useTranslation();
    const cause = failure ? plainCause(failure) : null;
    // An endpoint's answer the app has no words for: one line that says
    // whose answer it is, then the answer itself.
    const unknown = !cause && failure?.httpStatus != null;
    const heading = cause ? t(cause.messageKey, cause.params ?? {})
        : unknown ? t("The AI provider answered with an error ({{status}}).", { status: failure.httpStatus })
            : message;
    const paused = !unreached && !!failure && isPause(failure);
    const calm = unreached || paused;
    const fix = failure ? failureFix(failure) : 'again';
    const creditUrl = fix === 'credit' ? addCreditUrl(failure) : null;
    const retry = (
        <Button size="sm" onClick={onRetry} disabled={retryDisabled} icon={<RotateCcw className="w-4 h-4" aria-hidden="true" />}>
            {t("Try again")}
        </Button>
    );
    return (
        <div
            role={calm ? 'status' : 'alert'}
            data-turn-error={unreached ? 'unreached' : paused ? 'paused' : 'failed'}
            className={`flex items-start gap-2 px-3 py-2.5 rounded-xl border text-sm ${calm
                ? 'border-line bg-inset'
                : 'border-warning-line bg-warning-soft'}`}
        >
            {unreached
                ? <WifiOff className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                : paused
                    ? <CirclePause className="w-4 h-4 shrink-0 mt-0.5 text-secondary" aria-hidden="true" />
                    : <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-warning" aria-hidden="true" />}
            <div className="flex-1 min-w-0 space-y-1.5">
                <p className="font-medium text-slate-900 dark:text-white break-words">{heading}</p>
                {unknown && <p data-provider-words className="text-slate-700 dark:text-slate-300 break-words whitespace-pre-wrap">{providerWords(failure)}</p>}
                {action ?? (paused || (!unreached && fix === 'wait') ? null : (
                    <div className="flex flex-wrap gap-2">
                        {retry}
                        {creditUrl ? (
                            <ButtonLink size="sm" variant="primary" href={creditUrl} target="_blank" rel="noopener noreferrer" trailing={<ExternalLink className="w-4 h-4" aria-hidden="true" />}>
                                {t("Add credits")}
                            </ButtonLink>
                        ) : fix === 'settings' && failure && onSetUpAI ? (
                            <Button size="sm" variant="primary" onClick={onSetUpAI}>{t(settingsKey(failure))}</Button>
                        ) : null}
                    </div>
                ))}
            </div>
            <IconButton size="sm" onClick={onDismiss} label={t("Dismiss")} tooltip={false} icon={<X className="w-4 h-4" />} className="-m-1.5" />
        </div>
    );
}
