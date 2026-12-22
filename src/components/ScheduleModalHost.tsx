import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../store';
import { ErrorBoundary } from './ErrorBoundary';
import { isChunkLoadError } from './RouteChunk';
import { reloadOntoNewBuild } from '../utils/freshness';
import { phoneApp } from '../phoneApp';

const importScheduleModal = () => import('./ScheduleModal');
const ScheduleModal = lazy(importScheduleModal);

/** Fetch the dialog's code ahead of its first opening; a failure is left to that opening. */
export const preloadScheduleModal = (): Promise<unknown> => importScheduleModal().catch(() => undefined);

/**
 * A course's plan (`ScheduleModal`), at the root of the app: opened from a
 * course's own pages and card, from Today's deadline chip and from its
 * getting-started checklist.
 *
 * Its code is not part of the first screen's: mounted at the root directly, it
 * put about 25 kB on the first load of every visit, for a dialog most visits
 * never open (`tools/perf-budgets.json`). It loads on the first opening (the
 * app fetches it in the background once the first screen is up) and stays
 * mounted from then on: closed, the dialog draws nothing, so it behaves as if
 * it had been there from the start.
 *
 * A dialog that cannot load closes and says so, never a press that does
 * nothing. A module that did not arrive (the app rebuilt under an open page)
 * offers a reload: the browser remembers a failed module for the life of the
 * page, so pressing again cannot fetch it (`RouteChunk`). Not in the phone app,
 * where the code is part of the app.
 */
export default function ScheduleModalHost() {
    const { t } = useTranslation();
    const open = useStore(s => s.showScheduleModal);
    const setShowScheduleModal = useStore(s => s.setShowScheduleModal);
    const addToast = useStore(s => s.addToast);
    const [mounted, setMounted] = useState(false);
    // Failed while open: nothing is mounted again until the next opening, so
    // a failure cannot remount itself in a loop.
    const [failed, setFailed] = useState(false);
    if (!open && failed) setFailed(false);
    if (open && !mounted && !failed) setMounted(true);
    if (!mounted || failed) return null;

    const onError = (error: Error) => {
        setFailed(true);
        setMounted(false);
        setShowScheduleModal(false);
        addToast('error', t("Could not load this view"), undefined, isChunkLoadError(error) && !phoneApp()
            ? { label: t("Reload"), run: () => void reloadOntoNewBuild() }
            : undefined);
    };

    return (
        <ErrorBoundary fallback={() => null} onError={onError}>
            <Suspense fallback={null}>
                <ScheduleModal />
            </Suspense>
        </ErrorBoundary>
    );
}
