// The phone app from the page's side: the client runs inside the app, and the
// app's native part does what a web page cannot (sign in through the browser,
// reminders, opening and saving files). src/desktopApi.ts is the same idea for
// the desktop app.
//
// `phoneApp()` is null in a browser. Nothing here depends on the shell's own
// library: the page reads one plugin, `Phone`, that the shell puts on the
// window before any script runs. No call answers with the session.

export interface PhoneInfo {
    platform: 'android' | 'ios'; appVersion: string; buildId: string; host: string;
    /** Up to and with the first page of this build that calls `ready()`: a stored format changes no sooner than on the next one. Android only. */
    firstRunOfBuild?: boolean;
    /** The site has a newer client that only a newer app can open. Android only. */
    appTooOld?: boolean;
}
export type PhoneAccount = { email: string; accountId: string; state: 'in' | 'ended' } | { state: 'out' };
/** `time` is 'HH:MM'. */
export interface Reminder { on: boolean; time: string; permission: 'granted' | 'denied' | 'ask' }
/** `url` is good for one read. */
export interface SharedFile { id: string; name: string; size: number; url: string }
/** GET /api/due-times: what is owed at `at`, then [epoch seconds, how many] up to `until`; and how many topics the plan has on `from` ('YYYY-MM-DD') and each day after it. */
export interface DueTimes { v: 1; at: string; owed: number; due: [number, number][]; until: number; topics?: { from: string; days: number[] } }

/** One field of a form: a text, or a file whose bytes follow. */
export type FormPart = { name: string; value: string } | { name: string; filename: string; type: string; size: number };

export interface PhoneNative {
    info(): Promise<PhoneInfo>;
    /** The app looks for a newer build of the client, if it did not just do so; `tm:build` follows when there is one (src/utils/appBuild.ts). Android only. */
    lookForBuild(): Promise<void>;
    account(): Promise<PhoneAccount>;
    /** Opens the phone's browser, on the page for a new account with `create`; the app reloads the page once signed in. */
    signIn(o: { create: boolean }): Promise<{ started: boolean }>;
    /** Ends the session on the site, clears the app's data and reloads. */
    signOut(): Promise<void>;
    /** The site answered "signed out" (src/phoneSession.ts). */
    sessionEnded(): Promise<void>;
    reminder(): Promise<Reminder>;
    setReminder(o: { on: boolean; time: string }): Promise<Reminder>;
    openNotificationSettings(): Promise<void>;
    setDue(o: { due: DueTimes }): Promise<void>;
    shared(): Promise<{ file: SharedFile | null }>;
    sharedDone(o: { id: string }): Promise<void>;
    /** A GET path of the site: fetched with the session, shown by another app. */
    openFile(o: { path: string; name?: string }): Promise<void>;
    /** The phone's save dialog; `saved` is false when it was cancelled. By `path`
     *  (a GET path under /api/ or /site/export/) the app fetches the file itself, of
     *  any size; an empty name is the one the server gives it. */
    saveFile(o: { name: string; path: string } | { name: string; type: string; base64: string }): Promise<{ saved: boolean }>;
    /** https only. */
    openOutside(o: { url: string }): Promise<void>;
    /** The first screen is up. `buildId` is the page's own: the one before it may still be on its way out. */
    ready(page: { buildId?: string }): Promise<void>;
    /** The theme on the screen: the phone's own clock and icons are drawn to be read on it.
     *  One that follows the phone may be the other one at the next start. */
    look(o: { dark: boolean; followsPhone: boolean }): Promise<void>;
    // A form with files, handed over in pieces (src/utils/formThroughApp.ts). iPhone only.
    /** `path` is one under /api/. */
    uploadStart(o: { path: string; zone?: string; parts: FormPart[] }): Promise<{ id: string }>;
    /** The next piece of the file that is number `part` of the form. */
    uploadPart(o: { id: string; part: number; base64: string }): Promise<void>;
    /** The site's answer, whatever its status. */
    uploadSend(o: { id: string }): Promise<{ status: number; headers: Record<string, string>; body: string }>;
    uploadDrop(o: { id: string }): Promise<void>;
}

const CODES = ['offline', 'denied', 'too_big', 'not_pdf', 'no_app', 'busy', 'cancelled', 'failed'] as const;
export type PhoneErrorCode = (typeof CODES)[number];

export class PhoneError extends Error {
    readonly code: PhoneErrorCode;
    constructor(code: PhoneErrorCode, message: string) {
        super(message);
        this.name = 'PhoneError';
        this.code = code;
    }
}

/** What a native call was refused with; anything unknown is `failed`. */
export function phoneErrorCode(error: unknown): PhoneErrorCode {
    const code = (error as { code?: unknown } | null)?.code;
    return CODES.find((c) => c === code) ?? 'failed';
}

type Plugin = Record<keyof PhoneNative, (args?: unknown) => Promise<unknown>>;

declare global {
    interface Window { Capacitor?: { Plugins?: { Phone?: unknown } } }
}

const METHODS: readonly (keyof PhoneNative)[] = [
    'info', 'lookForBuild', 'account', 'signIn', 'signOut', 'sessionEnded', 'reminder', 'setReminder', 'openNotificationSettings', 'setDue',
    'shared', 'sharedDone', 'openFile', 'saveFile', 'openOutside', 'ready', 'look',
    'uploadStart', 'uploadPart', 'uploadSend', 'uploadDrop',
];

let made: { plugin: unknown; phone: PhoneNative } | null = null;

/** The app's native part, or null in a browser. */
export function phoneApp(): PhoneNative | null {
    const plugin = typeof window === 'undefined' ? undefined : window.Capacitor?.Plugins?.Phone;
    if (!plugin) return null;
    if (made?.plugin !== plugin) {
        // A method the installed app does not have yet is refused like any other failure.
        const call = (name: keyof PhoneNative) => async (args?: unknown) => {
            try {
                return await (plugin as Plugin)[name](args);
            } catch (e) {
                throw new PhoneError(phoneErrorCode(e), (e as Error)?.message || name);
            }
        };
        made = { plugin, phone: Object.fromEntries(METHODS.map((name) => [name, call(name)])) as unknown as PhoneNative };
    }
    return made.phone;
}

/** Has this app a way of its own for a form with files? An iPhone's has: WebKit loses a file's bytes on their way to the app. */
export const takesForms = (): boolean =>
    typeof (window.Capacitor?.Plugins?.Phone as Partial<Plugin> | undefined)?.uploadStart === 'function';

/** Sends what the page still keeps for the site (the store's kept answers). Here, in a file that imports none: the store and phoneSession.ts reach each other through a client extension. */
let sendFirst: (() => Promise<void>) | null = null;
let mayLeave: (() => Promise<boolean>) | null = null;
/** `leave` is asked after `send`: whether to go although something is still kept. */
export const beforeSignOut = (send: () => Promise<void>, leave: () => Promise<boolean>): void => { sendFirst = send; mayLeave = leave; };
/** A site that is slow to take it does not keep anybody signed in. */
const SEND_FIRST_MS = 10_000;
/** Try to send what is kept, for a moment. Also before an account is marked for deletion, which ends its session. */
export async function sendKept(): Promise<void> {
    if (sendFirst) await Promise.race([sendFirst().catch(() => { }), new Promise((resolve) => { setTimeout(resolve, SEND_FIRST_MS); })]);
}
/** False when what is still kept is worth staying signed in for, in the learner's own word. Throws `offline` when the app could not sign out anyway. */
export async function sendBeforeSignOut(): Promise<boolean> {
    await sendKept();
    return mayLeave ? mayLeave() : true;
}

function on(event: string, cb: (detail: Record<string, unknown>) => void): () => void {
    const heard = (e: Event) => cb(((e as CustomEvent).detail ?? {}) as Record<string, unknown>);
    window.addEventListener(event, heard);
    return () => window.removeEventListener(event, heard);
}

/** A file was shared with the app while the page was open. Returns the unsubscribe. */
export const onShared = (cb: () => void) => on('tm:shared', cb);
/** A reminder or the widget was tapped, about cards: the page goes to /review. Returns the unsubscribe. */
export const onReview = (cb: () => void) => on('tm:review', cb);
/** The same about the day's topics: the page goes to Today and lists them. Returns the unsubscribe. */
export const onToday = (cb: () => void) => on('tm:today', cb);
/** Who is signed in, at start and on every change; null once signed out on purpose. Returns the unsubscribe. */
export const onAccount = (cb: (accountId: string | null) => void) =>
    on('tm:account', ({ accountId }) => cb(typeof accountId === 'string' ? accountId : null));
/** How far a form is on its way, as a fraction. Returns the unsubscribe. */
export const onUpload = (cb: (id: unknown, fraction: number) => void) => on('tm:upload', ({ id, fraction }) => cb(id, Number(fraction)));
/** The browser came back without an account: `denied` when the person cancelled. Returns the unsubscribe. */
export const onSignInEnded = (cb: (code: PhoneErrorCode) => void) => on('tm:signin', (detail) => cb(phoneErrorCode(detail)));
