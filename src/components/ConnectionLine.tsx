import { useEffect, useEffectEvent } from 'react';
import { WifiOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useServerDown } from '../hooks/useServerDown';
import { useNumberFormat } from '../hooks/useNumberFormat';
import { useAnswersWaiting } from '../offline/answerStore';
import { useCoursesOpen } from '../offline/downloads';
import { announce } from '../utils/a11y';
import { onServerReachChange, serverDown } from '../utils/serverReach';

/** That the computer is gone has been read out: a drill or the card review, opened over the page, has a line of its own. */
let readOutLoud = false;
onServerReachChange(() => { if (!serverDown()) readOutLoud = false; });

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
 * With a course on this device it is no trouble but a way to study: said in
 * no warning colour, with how many answers wait for the computer. It is read
 * out once, as the computer goes: how that number grows is for the eye alone,
 * after every answer it would drown the answer's own words.
 *
 * `atTop`: nothing is drawn above it (an exam in focus mode hides the header,
 * which otherwise keeps clear of a phone's notch and clock), so it keeps
 * clear of them itself.
 */
export function ConnectionLine({ atTop = false }: { atTop?: boolean }) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const down = useServerDown();
    const open = useCoursesOpen();
    const waiting = useAnswersWaiting();
    const sentence = !open ? t("Can't reach Terramentor on your computer. Check that the computer is on and the app is open.")
        : waiting ? t("Offline. {{value}} answers will be sent when your computer can be reached.", { count: waiting, value: num(waiting) })
            : t("Offline. Downloaded courses still work.");
    const readOut = useEffectEvent(() => {
        if (readOutLoud) return;
        readOutLoud = true;
        announce(sentence);
    });
    useEffect(() => { if (down && open) readOut(); }, [down, open]);
    return (
        // The live region stays mounted, so the sentence is announced when it appears.
        <div role="status" aria-live={open ? 'off' : 'polite'} className="shrink-0">
            {down && (
                // The same strip as the other notices under the header (ExposedBanner).
                <p
                    data-connection-line
                    className={`flex items-start gap-2 sm:gap-3 border-b safe-px-3 sm:safe-px-4 ${atTop ? 'safe-pt-2 pb-2' : 'py-2'} text-sm text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60`}
                >
                    <WifiOff className={`w-5 h-5 shrink-0 ${open ? 'text-secondary' : 'text-amber-600 dark:text-amber-400'}`} aria-hidden="true" />
                    <span className="min-w-0 self-center">{sentence}</span>
                </p>
            )}
        </div>
    );
}
