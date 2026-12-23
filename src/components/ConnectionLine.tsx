import { AlertTriangle, Hourglass, MonitorUp, WifiOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useServerDown } from '../hooks/useServerDown';
import { useMustStay } from '../offline/answerStore';

/**
 * One line under the header while the computer the app runs on cannot be
 * reached (`utils/serverReach.ts`): a phone whose computer went to sleep, a
 * browser tab whose app was closed. Every request fails in that state, and a
 * toast per failure said "failed" without saying why; this says why once, on
 * every screen, and goes the moment any request is answered again.
 *
 * In the page's flow rather than over it, so it covers nothing: the top of a
 * card or the first row of a list stays readable under it.
 *
 * `atTop`: nothing is drawn above it (an exam in focus mode hides the header,
 * which otherwise keeps clear of a phone's notch and clock), so it keeps
 * clear of them itself.
 */
export function ConnectionLine({ atTop = false }: { atTop?: boolean }) {
    const { t } = useTranslation();
    const down = useServerDown();
    return (
        // The live region stays mounted, so the sentence is announced when it appears.
        <div role="status" aria-live="polite" className="shrink-0">
            {down && (
                // The same strip as the other notices under the header (ExposedBanner).
                <p
                    data-connection-line
                    className={`flex items-start gap-2 sm:gap-3 border-b safe-px-3 sm:safe-px-4 ${atTop ? 'safe-pt-2 pb-2' : 'py-2'} text-sm text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60`}
                >
                    <WifiOff className="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                    <span className="min-w-0 self-center">{t("Can't reach Terramentor on your computer. Check that the computer is on and the app is open.")}</span>
                </p>
            )}
        </div>
    );
}

/**
 * Said where an answer was given that the server does not have yet, on a feed
 * card and in both review sessions. It waits (`offline/answerStore.ts`) and is
 * sent by itself (`offline/answerSender.ts`), when this goes: once the computer
 * can be reached, or at the next try of one that is there and slow or failing.
 * It says where the answer is, that the page can be closed and what sends it
 * then: the app opened again on this device, not on the computer, while the
 * computer is on. For as long as any answer of this page is in no storage of
 * the device the page must stay open, and that is a warning: another colour
 * and another icon, not the same line with other words.
 * That the computer cannot be reached is the line above's to say.
 * `many`: ratings of a review session, where it stands under the next card and
 * speaks of those before it.
 * `centred`: under centred lines. The icon is then part of the first line: a
 * column of its own would leave the text, which fills the row on a phone,
 * looking left-aligned.
 */
export function KeptNote({ many = false, centred = false, className = '' }: { many?: boolean; centred?: boolean; className?: string }) {
    const { t } = useTranslation();
    const mustStay = useMustStay();
    const Icon = mustStay ? AlertTriangle : MonitorUp;
    return (
        <p data-kept-note role="status" className={`text-sm ${centred ? 'text-center text-balance' : 'flex items-start gap-1.5 text-pretty'} ${mustStay ? 'text-warning' : 'text-secondary'} ${className}`}>
            <Icon className={`w-4 h-4 ${centred ? 'inline-block me-1.5 -mt-0.5' : 'mt-0.5 shrink-0'}`} aria-hidden="true" />
            <span className="min-w-0">
                {mustStay ? (many ? t("Your ratings aren't saved yet. Keep this page open until your computer saves them.") : t("Not saved yet. Keep this page open until your computer saves it."))
                    : many ? t("Ratings kept on this device. You can close this page. To send them, open the app here with your computer on.")
                        : t("Kept on this device. You can close this page. To send it, open the app here with your computer on.")}
            </span>
        </p>
    );
}

/** Why an answer has no verdict: the computer is known gone (`down`), one
 *  check got no answer (`lost`), one check timed out with the computer there
 *  (`slow`), or every answer was checked but the save got no answer in time,
 *  so it may or may not be stored (`unsaved`). */
export type Unchecked = 'down' | 'lost' | 'slow' | 'unsaved';

/**
 * Said where an answer would have been checked: under a question whose check
 * needs the computer. `down` greys the check out until the line above goes;
 * the others can be tried again at once. `many`: a whole set of answers waits
 * behind one button.
 */
export function UncheckedNote({ why, many = false, brief = false, className = '' }: { why: Unchecked; many?: boolean; brief?: boolean; className?: string }) {
    const { t } = useTranslation();
    // `brief`: the connection line stands right above (a sheet that carries
    // its own), so the note says only what became of the answer.
    const text = brief && why !== 'slow' && !many
        ? t("Not checked yet.")
        : why === 'down'
        ? t("Answers can't be checked while your computer can't be reached.")
        : why === 'unsaved'
            ? t("Couldn't confirm that your answers were saved.")
            : why === 'slow'
                ? (many ? t("The check took too long, so your answers weren't checked.") : t("The check took too long, so this answer wasn't checked."))
                : (many ? t("Couldn't reach your computer, so your answers weren't checked.") : t("Couldn't reach your computer, so this answer wasn't checked."));
    const Icon = why === 'slow' ? Hourglass : WifiOff;
    return (
        <p data-unchecked-note role="status" className={`flex items-start gap-1.5 text-sm text-amber-800 dark:text-amber-200 ${className}`}>
            <Icon className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0">
                {text}
                {/* A whole set of answers waits behind one Submit: say it is safe. */}
                {many && <> {t("Your answers are still here.")}</>}
            </span>
        </p>
    );
}
