import { useCallback, useRef } from 'react';
import MathText from '../MathText';
import { api, newAttemptId } from '../../api';
import { ConnectionLine } from '../ConnectionLine';
import { isSignedOut, keepAnswer } from '../../utils/keptAnswers';
import { isUnreached, serverDown } from '../../utils/serverReach';
import { useStore } from '../../store';
import DrillPlayer from './DrillPlayer';
import type { DrillRoundResult, DrillSpec } from '../../types';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '../ui/Button';
import { FILL_OVERLAY, FILL_PANEL } from '../ui/Dialog';
import { useDialogFocus } from '../../hooks/useDialogFocus';

interface Props {
    spec: DrillSpec;
    onClose: () => void;
    /** Every completed round, passed on to the launcher so its card can show
     *  what was just scored. */
    onRound?: (result: DrillRoundResult) => void;
}

/**
 * The drill surface: a full-screen sheet on mobile, a centred overlay panel on
 * desktop (exactly the placement the feature was asked for). Escape and the
 * backdrop close it; a completed FULL round records mastery evidence for the
 * node — tagged `drill` so it feeds the retention estimate and decay timer but,
 * unlike a real quiz/mastery-check, never satisfies the completion gate's raw-score
 * clause. Practice sharpens the estimate; proving still needs an assessment.
 */
export default function DrillModal({ spec, onClose, onRound }: Props) {
    const { t } = useTranslation();
    const noteAnswerSaved = useStore(s => s.noteAnswerSaved);
    // `Modal`'s contract: the counted scroll lock it already had, plus focus in
    // and back, Tab kept inside, and Escape only while this is the topmost
    // dialog.
    const dialogRef = useRef<HTMLDivElement>(null);
    useDialogFocus(true, dialogRef, { onEscape: () => onClose() });

    const handleRound = useCallback((result: DrillRoundResult) => {
        // Only full rounds are honest evidence; a "missed-only" retry is a biased
        // subset. Silent, best-effort — a drill is practice, not a graded task.
        if (result.full && spec.nodeId && result.total > 0) {
            const nodeId = spec.nodeId;
            // One id per round, so a round sent again is written once.
            const round = {
                kind: 'drill' as const, id: newAttemptId(), nodeId, score: result.correct, total: result.total,
                ...(spec.key ? { drillKey: spec.key } : {}), ...(result.items?.length ? { items: result.items } : {}),
                ...(result.items?.length && result.responses ? { responses: result.responses } : {}),
                ...(result.items?.length && result.timings ? { timings: result.timings } : {}),
            };
            // Once written, the topic's end card (if one is mounted) re-reads
            // its numbers: the drill moved the estimate it shows. A round whose
            // save got no answer is kept on this device and sent again with its
            // id (`utils/keptAnswers.ts`): when the computer answers again, or
            // at once when only this request was lost. One refused because the
            // sign-in ran out waits for the next sign-in.
            api.recordDrillResult(nodeId, round.score, round.total, round.drillKey, round.items, round.id, { responses: round.responses, timings: round.timings })
                .then(() => noteAnswerSaved(nodeId))
                .catch((err: unknown) => {
                    const noReply = isUnreached(err) || (err as { timedOut?: unknown } | null)?.timedOut === true;
                    if (!(noReply || isSignedOut(err)) || !keepAnswer(round)) return;
                    if (noReply && !serverDown()) void useStore.getState().sendKeptAnswers();
                });
        }
        onRound?.(result);
    }, [spec.nodeId, spec.key, onRound, noteAnswerSaved]);

    // Hung from the TOP on a wide screen, never centred. The panel changes height
    // while it is played — the feedback strip arrives under the options on every
    // answer and leaves with the next item — and a centred panel re-centres each
    // time: the whole drill would jump up after a press and back down with the
    // next question, putting an option under a pointer that had not moved.
    // Anchored at the top it can only grow down.
    return (
        <div
            ref={dialogRef}
            tabIndex={-1}
            className={`fixed inset-0 z-[60] flex items-stretch sm:items-start justify-center bg-black/60 dark:bg-black/80 ${FILL_OVERLAY} sm:safe-pt-[12vh] outline-none`}
            role="dialog"
            aria-modal="true"
            aria-label={spec.title || t("Practice drill")}
            onClick={onClose}
        >
            <div
                className={`relative flex w-full flex-col bg-white dark:bg-slate-800 shadow-xl sm:max-w-lg sm:rounded-2xl sm:max-h-[84dvh] ${FILL_PANEL}`}
                onClick={e => e.stopPropagation()}
            >
                {/* The sheet covers the header and its line: it says itself
                    that the computer cannot be reached, which is why a typed
                    answer cannot be checked. */}
                <ConnectionLine />
                {/* The close button is a ROW, not an overlay.

                    Absolutely positioned at the top right, it lands where the
                    playing screen puts its countdown — so on a timed drill the
                    X sits on top of the seconds remaining, the one number the
                    learner is watching. A dialog whose dismiss control covers
                    its own content has no safe position for it; giving it a row
                    of its own costs ~44px and can never collide with
                    anything. */}
                <div className="flex items-center justify-between gap-2 px-5 sm:px-6 pt-3 pb-1">
                    <p className="min-w-0 truncate text-xs font-medium text-slate-500 dark:text-slate-400">
                        {spec.title ? <MathText content={spec.title} /> : t("Practice drill")}
                    </p>
                    <IconButton size="sm" onClick={onClose} label={t("Close drill")} tooltip={false} icon={<X className="h-5 w-5" />} className="-me-1.5" />
                </div>
                <div className="overflow-y-auto px-5 sm:px-6 pb-6 sm:pb-7 pt-1">
                    <DrillPlayer spec={spec} onRoundComplete={handleRound} onDone={onClose} />
                </div>
            </div>
        </div>
    );
}
