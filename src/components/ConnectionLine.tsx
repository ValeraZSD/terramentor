import { WifiOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useServerDown } from '../hooks/useServerDown';

/**
 * One line under the header while the computer the app runs on cannot be
 * reached (`utils/serverReach.ts`): a phone whose computer went to sleep, a
 * browser tab whose app was closed. Every request fails in that state, and a
 * toast per failure said "failed" without saying why; this says why once, on
 * every screen, and goes the moment any request is answered again.
 *
 * In the page's flow rather than over it, so it covers nothing: the top of a
 * card or the first row of a list stays readable under it.
 */
export function ConnectionLine() {
    const { t } = useTranslation();
    const down = useServerDown();
    return (
        // The live region stays mounted, so the sentence is announced when it appears.
        <div role="status" aria-live="polite" className="shrink-0">
            {down && (
                // The same strip as the other notices under the header (ExposedBanner).
                <p
                    data-connection-line
                    className="flex items-start gap-2 sm:gap-3 border-b safe-px-3 sm:safe-px-4 py-2 text-sm text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60"
                >
                    <WifiOff className="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                    <span className="min-w-0 self-center">{t("Can't reach Terramentor on your computer. Check that the computer is on and the app is open.")}</span>
                </p>
            )}
        </div>
    );
}

/**
 * Said where an answer would have been checked: under a question whose check
 * needs the computer. `down`: the line above is up, and the check is greyed
 * out until it goes. Otherwise one check just got no answer and can be tried
 * again.
 */
export function UncheckedNote({ down, many = false, className = '' }: { down: boolean; many?: boolean; className?: string }) {
    const { t } = useTranslation();
    return (
        <p data-unchecked-note role="status" className={`flex items-start gap-1.5 text-sm text-amber-800 dark:text-amber-200 ${className}`}>
            <WifiOff className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0">
                {down
                    ? t("Answers can't be checked while your computer can't be reached.")
                    : many
                        ? t("Couldn't reach your computer, so your answers weren't checked.")
                        : t("Couldn't reach your computer, so this answer wasn't checked.")}
                {/* A whole set of answers waits behind one Submit: say it is safe. */}
                {many && <> {t("Your answers are still here.")}</>}
            </span>
        </p>
    );
}
