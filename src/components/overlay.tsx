import { useEffect, useRef, type ComponentType, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../store';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { confirmUnreachable } from '../utils/serverReach';
import { checkFreshness, reloadOntoNewBuild } from '../utils/freshness';
import { useOnDemand, type OnDemand } from './onDemand';

/**
 * A panel whose code comes on its own (`overlays.tsx` has the frame's).
 *
 * One pressed before its code is here opens as soon as it lands. One whose code
 * cannot be fetched closes and says so, with the reload that cures it (the
 * browser remembers a failed module for the life of the page: `RouteChunk`).
 */
export function overlay<P extends object>(
    source: OnDemand<ComponentType<P>>,
    // `open`: somebody is waiting for it. `close`: takes the request back.
    ask: (props: P) => { open: boolean; close?: () => void },
    waiting?: (props: P) => ReactNode,
) {
    return function Overlay(props: P) {
        const { t } = useTranslation();
        const addToast = useStore(s => s.addToast);
        const { open, close } = ask(props);
        const { code: Loaded, error } = useOnDemand(source, open);
        const failed = open && error != null;
        useEffect(() => {
            if (!failed) return;
            source.forget();
            close?.();
            void confirmUnreachable();
            void checkFreshness(true);
            addToast('error', t("Could not load this view"), undefined, { label: t("Reload"), run: () => void reloadOntoNewBuild() });
            // Once per failure: `close` is a new function on every render.
            // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [failed]);
        if (Loaded) return <Loaded {...props} />;
        return open && !failed ? waiting?.(props) ?? null : null;
    };
}

/** A second press on what opened a dialog lands beside it: not a wish to close. */
const SECOND_PRESS_MS = 1000;

/** A dialog on its way: said, and taken back with Escape, Back or a press beside it. */
export function DialogOnItsWay({ onClose }: { onClose: () => void }) {
    const { t } = useTranslation();
    const ref = useRef<HTMLDivElement>(null);
    useDialogFocus(true, ref, { onEscape: onClose });
    const shownAt = useRef(Infinity);
    useEffect(() => { shownAt.current = performance.now(); }, []);
    const beside = () => { if (performance.now() - shownAt.current > SECOND_PRESS_MS) onClose(); };
    return (
        <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t("Loading…")} className="fixed inset-0 z-[55] flex items-center justify-center safe-p-4 outline-none">
            <div className="absolute inset-0 bg-scrim" onClick={beside} aria-hidden="true" />
            <p className="relative flex items-center gap-3 px-5 py-4 rounded-xl shadow-2xl bg-surface border border-line text-normal">
                <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> {t("Loading…")}
            </p>
        </div>
    );
}
