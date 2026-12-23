// Signed in or out, and the one place that decides what "signed out" does.
//
// In a browser that is a client extension's to take (src/clientExtension.ts),
// else the lock screen's. In the phone app it is the app's start screen
// (components/phone/PhoneStart.tsx): a sign-in page of the site inside the app
// would only meet the app's own files again.
import { useSyncExternalStore } from 'react';
import { clientExtension } from './clientExtension';
import { phoneApp } from './phoneApp';

/** `asking`: the app has not said yet. A browser is always `in`: its lock screen is the app's own. */
export type PhoneSession = 'asking' | 'in' | 'out' | 'ended';

let state: PhoneSession | null = null;
const listeners = new Set<() => void>();

const current = (): PhoneSession => (state ??= phoneApp() ? 'asking' : 'in');
function set(next: PhoneSession): void {
    if (current() === next) return;
    state = next;
    listeners.forEach((cb) => cb());
}
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };

export const usePhoneSession = (): PhoneSession => useSyncExternalStore(subscribe, current);

/** An app answers at once; one silent for this long cannot say. */
const ACCOUNT_WAIT_MS = 3000;

/** Ask the app who is signed in, before anything is asked of the site. */
export async function askPhoneSession(): Promise<void> {
    const phone = phoneApp();
    if (!phone || current() !== 'asking') return;
    // An app that cannot say leaves it to the site's first answer.
    const unsaid = new Promise<PhoneSession>((resolve) => { setTimeout(() => resolve('in'), ACCOUNT_WAIT_MS); });
    const next = await Promise.race([phone.account().then((a): PhoneSession => a.state, (): PhoneSession => 'in'), unsaid]);
    if (current() === 'asking') set(next);
}

/** The app says who is signed in. A sign-in reloads the page by itself; a sign-out is taken here. */
export function takeAccount(accountId: string | null): void {
    if (accountId === null && phoneApp() && !phoneSignedOut()) set('out');
}

/** The app knows it is not signed in: a request could only be refused. */
export const phoneSignedOut = (): boolean => current() !== 'in';

/**
 * A request came back signed out, or the auth status says so. True when that
 * was taken care of; false leaves it to the lock screen. Every place that
 * reads such an answer calls this, extensions included.
 */
export function takeSignedOut(body: Record<string, unknown> = {}): boolean {
    const phone = phoneApp();
    if (!phone) return clientExtension.onSignedOut?.(body) === true;
    if (!phoneSignedOut()) {
        set('ended');
        void phone.sessionEnded().catch(() => { /* the start screen is up either way */ });
    }
    return true;
}

/** Sends what the page still keeps for the site (the store's kept answers). */
let sendFirst: (() => Promise<void>) | null = null;
export const beforeSignOut = (send: () => Promise<void>): void => { sendFirst = send; };
/** A site that is slow to take it does not keep anybody signed in. */
const SEND_FIRST_MS = 10_000;

/**
 * Sign this device out through the app: what the page still keeps for the
 * site, then the session on the site, then the app's own data, then a reload
 * onto the start screen. False in a browser, where the caller signs out its
 * own way; rejects with a PhoneError when the app could not (offline).
 */
export async function signOutOfApp(): Promise<boolean> {
    const phone = phoneApp();
    if (!phone) return false;
    if (sendFirst) await Promise.race([sendFirst().catch(() => { }), new Promise((resolve) => { setTimeout(resolve, SEND_FIRST_MS); })]);
    await phone.signOut();
    return true;
}
