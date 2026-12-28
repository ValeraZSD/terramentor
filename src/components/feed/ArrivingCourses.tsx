import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { refreshSyncState, useSyncState } from '../../hooks/useSyncState';
import { uiLocale } from '../../utils/locale';
import { Button } from '../ui/Button';
import { CopyRow } from '../settings/SyncCopy';
import type { SyncState } from '../../types';

/** The first copy waits for the person. A round that failed is not here: it is tried again on a clock. */
const STOPPED = new Set(['paused', 'removed']);

/**
 * Signed in, and the account's courses are not all here: on their way, or
 * stopped on it. Null otherwise. An account that could not be asked yet counts
 * too: a course made meanwhile would be a second library. `inWelcome`: its own
 * sign-in step says "Checking your account" while the first question is out.
 */
export function arrivalOf(state: SyncState | null, inWelcome = false): 'copying' | 'stopped' | null {
    const phase = state?.phase ?? 'off';
    if (!state?.connection || phase === 'off' || phase === 'choose') return null;
    if (state.firstCopy ? state.firstCopy.way !== 'down' : !state.awaiting) return null;
    if (STOPPED.has(phase)) return 'stopped';
    return state.firstCopy || phase === 'offline' || phase === 'error' || !inWelcome ? 'copying' : null;
}

/**
 * The state to show. Asked again (a retry, by itself or pressed), an account
 * that has not answered yet passes through "checking": what the reader has in
 * front of them, and its button, stay until there is something else to say.
 */
export function useArrivalState(watching = false): SyncState | null {
    const now = useSyncState(watching);
    const [held, setHeld] = useState<SyncState | null>(null);
    const asking = !!now?.connection && !!now.awaiting && now.phase !== 'waiting' && !arrivalOf(now, true);
    useEffect(() => { if (!asking) setHeld(now?.awaiting && arrivalOf(now, true) ? now : null); }, [now, asking]);
    return asking && held ? held : now;
}

export function ArrivalTitle({ arrival }: { arrival: 'copying' | 'stopped' }) {
    const { t } = useTranslation();
    return <>{arrival === 'copying' ? t("Your courses are on their way") : t("Your courses are not here yet")}</>;
}

/** How far the copy is and, when it waits, for what. The same words in the welcome and on Today. */
export function ArrivalProgress({ state, arrival }: { state: SyncState; arrival: 'copying' | 'stopped' }) {
    const { t } = useTranslation();
    const host = state.connection?.host ?? '';
    // Why it does not move, said here: sent to Settings for the reason, readers stopped.
    const why = arrival === 'stopped'
        ? state.phase === 'removed' ? t("This computer was removed from your account. Connect it again in Settings and the copy goes on.")
            : state.paused?.refused !== 'update_needed' ? t("{{host}} did not answer as expected. If this keeps happening, update Terramentor.", { host })
            : state.paused.side === 'receiver' ? t("{{host}} runs an older version. The copy goes on once it is updated.", { host })
            : t("{{host}} runs a newer version. Update this app and the copy goes on.", { host })
        : state.phase === 'error' ? t("{{host}} did not answer as expected. The copy tries again by itself.", { host })
        : state.phase !== 'offline' ? null
        : state.offline === 'later' ? t("{{host}} is busy. The copy goes on by itself once it answers.", { host })
        : t("No internet. The copy goes on by itself once it is back.");
    return (
        <>
            {arrival === 'copying' && state.firstCopy && <div className="-mx-4"><CopyRow copy={state.firstCopy} locale={uiLocale()} /></div>}
            {why && <p role="status" className="text-base text-secondary">{why}</p>}
            <p className="text-base text-secondary">{arrival === 'stopped'
                ? t("Your courses online are not changed.")
                : why ? t("Your courses online are not changed. If you close Terramentor, the copy goes on when you open it again.")
                : t("If you close Terramentor, the copy goes on when you open it again.")}</p>
        </>
    );
}

/** What the person can do about a stopped copy: ask again here, or go where the update or the connection is. */
export function ArrivalAction({ state, onSettings }: { state: SyncState; onSettings: () => void }) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const [pressed, setPressed] = useState(false);
    // `state` may be the one from before the press, held on screen: the live one says whether the answer is still out.
    const phase = useSyncState()?.phase;
    const asking = pressed && (phase === 'checking' || phase === 'syncing');
    if (state.phase !== 'paused' || state.paused?.refused === 'update_needed') return <Button variant="primary" onClick={onSettings}>{t("Open Settings")}</Button>;
    // A device that may only look: the server would refuse the press.
    if (!state.mayPress) return null;
    const again = async () => {
        setBusy(true);
        setPressed(true);
        try { await api.syncNow(); } catch { /* the state read next says how it stands */ }
        await refreshSyncState(true);
        setBusy(false);
    };
    return <Button variant="primary" busy={busy || asking} onClick={() => void again()}>{t("Try again")}</Button>;
}

/** An empty Today while the account's first courses come down; `children` once nothing is on its way. */
export default function ArrivingCourses({ children }: { children: ReactNode }) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const state = useArrivalState();
    const arrival = arrivalOf(state);
    if (!state || !arrival) return <>{children}</>;
    return (
        <>
            <div className="flex-[2]" aria-hidden="true" />
            <section aria-labelledby="arriving-courses" className="rounded-2xl border border-line bg-surface px-5 sm:px-8 py-5 space-y-3">
                <h2 id="arriving-courses" className="text-xl font-semibold text-strong"><ArrivalTitle arrival={arrival} /></h2>
                <ArrivalProgress state={state} arrival={arrival} />
                {arrival === 'stopped' && <ArrivalAction state={state} onSettings={() => navigate('/settings#sync')} />}
            </section>
            <div className="flex-[3]" aria-hidden="true" />
        </>
    );
}
