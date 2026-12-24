import { AlertTriangle, CheckCircle2, Hourglass, MonitorUp, WifiOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useServerDown } from '../hooks/useServerDown';
import { useMustStay } from '../offline/answerStore';

/**
 * Said where an answer was given that the server does not have yet, on a feed
 * card and in both review sessions. It waits (`offline/answerStore.ts`) and is
 * sent by itself (`offline/answerSender.ts`), when this goes: once the computer
 * can be reached, or at the next try of one that is there and slow or failing.
 * It says where the answer is and what has to be so for it to be sent: the app
 * open here, and the computer on. One that is on and does not save is not told
 * to be switched on. That this page may be closed it does not say: beside
 * "sent when the app is open" the two read as a contradiction. For as long as any answer of this page is in no storage of
 * the device the page must stay open, and that is a warning: another colour
 * and another icon, not the same line with other words. Its last word is that
 * the answer was saved (`saved`), in the same place: whoever was told that it
 * was not yet would otherwise have to guess it from a line that went. (A rating
 * taken back has none: its card is asked again.)
 * That the computer cannot be reached is the line's to say (`ConnectionLine.tsx`).
 * `many`: ratings of a review session, where it stands under the next card and
 * speaks of those before it.
 * `centred`: under centred lines. The icon is then part of the first line: a
 * column of its own would leave the text, which fills the row on a phone,
 * looking left-aligned.
 */
export function KeptNote({ saved = false, many = false, centred = false, className = '' }: { saved?: boolean; many?: boolean; centred?: boolean; className?: string }) {
    const { t } = useTranslation();
    const mustStay = useMustStay() && !saved;
    const down = useServerDown();
    const Icon = saved ? CheckCircle2 : mustStay ? AlertTriangle : MonitorUp;
    return (
        <p data-kept-note={saved ? 'saved' : 'waits'} role="status" className={`text-sm ${centred ? 'text-center text-balance' : 'flex items-start gap-1.5 text-pretty'} ${mustStay ? 'font-medium text-warning' : 'text-secondary'} ${className}`}>
            <Icon className={`w-4 h-4 ${saved ? 'text-success' : ''} ${centred ? 'inline-block me-1.5 -mt-0.5' : 'mt-0.5 shrink-0'}`} aria-hidden="true" />
            <span className="min-w-0">
                {saved ? (many ? t("Ratings saved on your computer.") : t("Saved on your computer."))
                    : mustStay ? (many ? t("Your ratings aren't saved yet. Keep this page open until your computer saves them, or they will be lost.") : t("Not saved yet. Keep this page open until your computer saves it, or it will be lost."))
                    : many ? (down ? t("Ratings saved on this device. They're sent when the app is open and your computer is on.") : t("Ratings saved on this device. They're sent when the app is open and your computer can save them."))
                        : down ? t("Saved on this device. It's sent when the app is open and your computer is on.") : t("Saved on this device. It's sent when the app is open and your computer can save it.")}
            </span>
        </p>
    );
}

/** Why an answer has no verdict: the computer is known gone (`down`), one
 *  check got no answer (`lost`), or one timed out with the computer there (`slow`). */
export type Unchecked = 'down' | 'lost' | 'slow';

/**
 * Said where an answer would have been checked: under a question whose check
 * needs the computer. `down` greys the check out until the line above goes;
 * the others can be tried again at once. `many`: a whole set of answers waits
 * behind one button; `kept`: they are on this device's disk, null while it has
 * not said so yet.
 */
export function UncheckedNote({ why, many = false, kept = false, brief = false, className = '' }: { why: Unchecked; many?: boolean; kept?: boolean | null; brief?: boolean; className?: string }) {
    const { t } = useTranslation();
    // `brief`: the connection line stands right above (a sheet that carries
    // its own), so the note says only what became of the answer.
    const text = brief && why !== 'slow' && !many
        ? t("Not checked yet.")
        : why === 'down'
        ? t("Answers can't be checked while your computer can't be reached.")
        : why === 'slow'
            ? (many ? t("The check took too long, so your answers weren't checked.") : t("The check took too long, so this answer wasn't checked."))
            : (many ? t("Couldn't reach your computer, so your answers weren't checked.") : t("Couldn't reach your computer, so this answer wasn't checked."));
    const Icon = why === 'slow' ? Hourglass : WifiOff;
    return (
        <p data-unchecked-note role="status" className={`flex items-start gap-1.5 text-sm text-warning ${className}`}>
            <Icon className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0">
                {text}
                {/* A whole set of answers waits behind one Submit: say what
                    keeps it. They live in the dialog that asked for them,
                    unless this device could write them down. */}
                {many && (why !== 'down' ? <> {t("Your answers are still here.")}</>
                    : kept ? <> {t("Your answers are kept on this device, so you can close this check and submit it later.")}</>
                        : kept === false && <> {t("Keep this check open, or your answers are lost.")}</>)}
            </span>
        </p>
    );
}
