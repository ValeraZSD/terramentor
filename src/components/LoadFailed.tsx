import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Hourglass, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from './ui/Button';
import { useServerDown } from '../hooks/useServerDown';
import { isUnreached } from '../utils/serverReach';
import { failureText } from '../utils/failureText';

/**
 * What a screen shows when the thing it is for did not load: Today's feed,
 * the course list, the atlas, a review's cards, a settings list.
 *
 * Each screen used to say it its own way: a folder icon on one, a bare
 * sentence with a full stop on the next, an empty course list on a third, and
 * the browser's own "Failed to fetch" in a details box. One component, one
 * look, two cases:
 *
 * - The computer cannot be reached (the line under the header is up, or this
 *   very request got no answer). Nothing is broken, the screen is waiting:
 *   "Waiting for your feed" under an hourglass, never a second crossed-out
 *   wifi under the line's own. The line says why and what to check, once, on
 *   every screen; this says only what became of THIS screen, and that it
 *   comes back by itself (`useReloadOnReturn`), so nobody has to press anything.
 * - The computer answered with a refusal: "Couldn't load your feed", and its
 *   sentence under it (`failureText` keeps a browser's own wording off the screen).
 *
 * Try again stays in both: it is a request, so with the computer back it
 * loads at once, before the next probe (up to fifteen seconds) would have
 * noticed. It is outlined, never the screen's primary. A compact one inside a
 * panel with a refresh of its own passes no `onRetry`: one way to ask again.
 */
export function LoadFailed({ title, waiting, error, onRetry, compact = false, onClose }: {
    /** The heading when the computer refused: "Couldn't load your feed". */
    title: string;
    /** The heading while the computer cannot be reached: "Waiting for your feed". */
    waiting: string;
    /** The failure, for its reason; the line under the header decides the case when it is up. */
    error?: unknown;
    /** Omitted only where the panel already has its own refresh. */
    onRetry?: () => unknown;
    /** Inside a panel or a list rather than filling the screen. */
    compact?: boolean;
    /** A screen of its own with no other way out (a review session): a Close
     *  under Try again, both stacked at the card's width as that screen's
     *  buttons are, and neither with an icon (a dismissal carries none, so its
     *  group carries none). */
    onClose?: () => void;
}) {
    const { t } = useTranslation();
    const down = useServerDown();
    const unreached = down || isUnreached(error);
    const [busy, setBusy] = useState(false);
    const alive = useRef(true);
    // Set on every mount: StrictMode mounts twice, and a ref left false by the
    // first unmount would keep Try again spinning after its first press.
    useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

    const retry = async () => {
        if (!onRetry) return;
        setBusy(true);
        try { await onRetry(); } catch { /* the screen says its own failure */ } finally { if (alive.current) setBusy(false); }
    };

    const reason = unreached
        ? t("It loads by itself once your computer can be reached.")
        : failureText(error, '');
    const Icon = unreached ? Hourglass : AlertCircle;
    const heading = unreached ? waiting : title;

    if (compact) {
        return (
            <div data-load-failed role="status" className="flex items-start gap-3 py-3">
                <Icon className="w-5 h-5 shrink-0 mt-0.5 text-slate-400 dark:text-slate-500" aria-hidden="true" />
                <div className="flex-1 min-w-0">
                    <p className="font-medium text-slate-800 dark:text-slate-100">{heading}</p>
                    {reason && <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-300 break-words">{reason}</p>}
                </div>
                {onRetry && (
                    <Button size="sm" onClick={retry} busy={busy} icon={<RotateCcw className="w-4 h-4" aria-hidden="true" />} className="shrink-0">
                        {t("Try again")}
                    </Button>
                )}
            </div>
        );
    }

    return (
        <div data-load-failed role="status" className="w-full max-w-sm mx-auto px-6 text-center">
            <Icon className="w-12 h-12 mx-auto mb-4 text-slate-400 dark:text-slate-500" aria-hidden="true" />
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">{heading}</h2>
            {reason && <p className="mt-1 text-slate-600 dark:text-slate-300 break-words">{reason}</p>}
            {onClose ? (
                <div className="mt-5 flex flex-col gap-2">
                    {/* The session's own screens stack a filled action over a
                        framed one; Try again is this one's. */}
                    <Button size="lg" block variant="primary" onClick={retry} busy={busy}>{t("Try again")}</Button>
                    <Button size="lg" block onClick={onClose}>{t("Close")}</Button>
                </div>
            ) : onRetry && (
                <div className="mt-5 flex justify-center">
                    <Button onClick={retry} busy={busy} icon={<RotateCcw className="w-4 h-4" aria-hidden="true" />}>
                        {t("Try again")}
                    </Button>
                </div>
            )}
        </div>
    );
}

/**
 * Run `reload` once when the computer can be reached again after it could
 * not, while `waiting` (the screen has nothing to show). The line under the
 * header going away is the sign; nobody should have to press Try again for a
 * screen to come back.
 */
export function useReloadOnReturn(waiting: boolean, reload: () => unknown): void {
    const down = useServerDown();
    const wasDown = useRef(down);
    const latest = useRef(reload);
    latest.current = reload;
    useEffect(() => {
        if (down) { wasDown.current = true; return; }
        if (!wasDown.current) return;
        wasDown.current = false;
        if (waiting) void latest.current();
    }, [down, waiting]);
}
