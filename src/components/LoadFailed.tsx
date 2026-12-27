import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, Hourglass, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from './ui/Button';
import { useServerDown } from '../hooks/useServerDown';
import { answersToSend, onWaitingSent } from '../offline/answerSender';
import { confirmUnreachable, isUnreached } from '../utils/serverReach';
import { failureText } from '../utils/failureText';

/**
 * What a screen shows when the thing it is for did not load: Today's feed,
 * the course list, the atlas, a review's cards, a settings list.
 *
 * Every such screen uses this one, so a failed load looks the same everywhere,
 * never an empty list that reads as "nothing here" nor the browser's own
 * "Failed to fetch". One component, one look, two cases:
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
    // This request got no answer, but the computer may still be there (a
    // dropped connection, a request that timed out): the probe says which.
    // Answered, nothing will bring the screen back by itself, so it says it
    // did not load, with Try again, rather than waiting for a return that
    // never comes.
    const [answered, setAnswered] = useState<unknown>(null);
    useEffect(() => {
        if (down || !isUnreached(error)) return;
        let live = true;
        void confirmUnreachable().then(gone => { if (live && !gone) setAnswered(error); });
        return () => { live = false; };
    }, [down, error]);
    const unreached = down || (isUnreached(error) && answered !== error);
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
            {reason && <p className="mt-1 text-balance text-slate-600 dark:text-slate-300 break-words">{reason}</p>}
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
 * The full-screen case, as a page draws it in place of its content: always at
 * the same spot, the middle of the app's content area (`#main-content`, under
 * the header and the line), whatever a page puts above it (a course's own
 * header, a tab strip). Centred in each page's own leftover room instead, it sat
 * higher on Today than in a course and moved on every switch between pages.
 * Too little room under a page's header for that spot: it centres in what there is.
 */
export function LoadFailedPage({ className = 'h-full', ...props }: Parameters<typeof LoadFailed>[0] & {
    /** How the page's room is filled: `h-full` by default, `flex-1` under a header of its own. */
    className?: string;
}) {
    const box = useRef<HTMLDivElement>(null);
    const state = useRef<HTMLDivElement>(null);
    const [top, setTop] = useState<number | null>(null);
    useLayoutEffect(() => {
        const el = box.current;
        const main = document.getElementById('main-content');
        if (!el || !main) return;
        const place = () => {
            const b = el.getBoundingClientRect();
            const m = main.getBoundingClientRect();
            const half = (state.current?.offsetHeight ?? 0) / 2;
            const y = m.top + m.height / 2 - b.top;
            setTop(m.height && y - half >= 0 && y + half <= b.height ? Math.round(y) : null);
        };
        place();
        const watch = new ResizeObserver(place);
        watch.observe(el);
        watch.observe(main);
        if (state.current) watch.observe(state.current);
        return () => watch.disconnect();
    }, []);
    return (
        <div ref={box} data-load-failed-page className={`relative min-h-0 w-full page-canvas ${className}`}>
            <div ref={state} className="absolute inset-x-0 -translate-y-1/2" style={{ top: top ?? '50%' }}>
                <LoadFailed {...props} />
            </div>
        </div>
    );
}

/**
 * Run `reload` once when the computer can be reached again after it could
 * not, while `waiting` (the screen has nothing to show). The line under the
 * header going away is the sign; nobody should have to press Try again for a
 * screen to come back.
 *
 * `busy`: a load is out. A return seen meanwhile waits for it to settle: if
 * it then fails (`waiting`), it is asked for again once; if it came back, the
 * return is spent, so a later refusal is not retried by itself.
 */
export function useReloadOnReturn(waiting: boolean, reload: () => unknown, busy = false): void {
    const down = useServerDown();
    const wasDown = useRef(down);
    const latest = useRef(reload);
    latest.current = reload;
    useEffect(() => {
        if (down) { wasDown.current = true; return; }
        if (!wasDown.current || busy) return;
        wasDown.current = false;
        if (waiting) void latest.current();
    }, [down, waiting, busy]);
}

/**
 * The same for a screen that counts answers (a course's progress, its cards).
 * Those that waited here have to be with the computer first, or its numbers
 * would lose them: shown as a downloaded course has them (`fromHere`) they
 * stay until then. And what the computer said is read again once they are
 * there: the screen may have been opened a moment before.
 */
export function useReloadWithAnswers(failed: boolean, fromHere: boolean, reload: () => unknown, busy = false): void {
    useReloadOnReturn(failed || fromHere, () => { if (failed || !answersToSend()) return reload(); }, busy);
    const over = () => { if (!fromHere || !answersToSend()) void reload(); };
    const latest = useRef(over);
    latest.current = over;
    useEffect(() => onWaitingSent(() => latest.current()), []);
}
