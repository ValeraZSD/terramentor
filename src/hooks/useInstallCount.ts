import { useEffect } from 'react';
import { create } from 'zustand';
import { api } from '../api';
import i18n from '../i18n';
import { phoneApp } from '../phoneApp';
import { useStore } from '../store';
import type { InstallCountStatus } from '../types';

// Counting the copies in use (server/installCount.js). The page only says that
// it was opened and what its person pressed: the server decides and sends.

/** Somebody coming back to a page left open is an opening too, said at most this often. */
const AGAIN_MS = 60 * 60 * 1000;

interface Counting {
    status: InstallCountStatus | null;
    /** Answered on this page, so not asked here again even if the answer could not be kept. */
    answered: boolean;
}
const useCounting = create<Counting>(() => ({ status: null, answered: false }));
let newest = 0;
let openedAt = -Infinity;

/** Puts the answer of one call on the screen, unless a later call was made meanwhile. */
async function take(call: Promise<InstallCountStatus>): Promise<void> {
    const mine = ++newest;
    const status = await call;
    if (mine === newest) useCounting.setState({ status });
}

/** Tells this computer's server that the app was opened. */
export function countOpening() {
    openedAt = Date.now();
    take(api.countOpened()).catch(() => { /* said again at the next opening */ });
}

export function useCountOpenings(active: boolean) {
    useEffect(() => {
        if (!active || phoneApp()) return;
        const opened = () => {
            if (document.visibilityState === 'visible' && Date.now() - openedAt > AGAIN_MS) countOpening();
        };
        opened();
        document.addEventListener('visibilitychange', opened);
        window.addEventListener('focus', opened);
        return () => {
            document.removeEventListener('visibilitychange', opened);
            window.removeEventListener('focus', opened);
        };
    }, [active]);
}

export const useInstallCount = () => useCounting(s => s.status);

/** What this device's person is to be asked or told about counting, if anything. */
const asks = ({ status, answered }: Counting) => (status?.counts && status.controls && !answered ? status.ask : null);
export const useCountAsk = () => useCounting(asks);

/** The line about counting is on the screen, or was read. */
export function toldOfCount(told: 'shown' | 'done') {
    if (asks(useCounting.getState()) !== 'notice') return;
    if (told === 'done') useCounting.setState({ answered: true });
    take(api.setInstallCount({ told })).catch(() => { /* shown again next time */ });
}

/** The switch, and the answer to the question. */
export async function chooseCount(on: boolean) {
    const before = useCounting.getState().status;
    useCounting.setState({ answered: true, ...(before?.counts ? { status: { ...before, on } } : {}) });
    try {
        await take(api.setInstallCount({ on }));
    } catch {
        useCounting.setState({ status: before });
        useStore.getState().addToast('error', i18n.t("Could not change the setting"));
    }
}
