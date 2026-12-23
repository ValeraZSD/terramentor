// The password, asked again before an AI key or a model endpoint is changed.
//
// Being signed in is not knowing the password: a session cookie lives for
// weeks, and a borrowed session could point the model at someone else's
// endpoint and key, sending every prompt and document there. So with a password
// set, those writes take it again, as changing the password (routes/auth.js)
// and admitting a device (routes/devices.js) do.
//
// One confirmation opens a short window (five minutes) for the credential that
// typed it: one session, or the API key a script holds. Use does not extend it.
// Another session, a regenerated API key, or a new session after a password
// change starts unconfirmed. Wrong answers count against the sign-in throttle
// (auth.js passwordThroughThrottle), not a counter of their own.
//
// With no password set there is nothing to ask; a device let in without the
// password is kept out of these (app.js `onTheComputer`, auth.js ownerPresent).
//
// What asks is mounted in one block in app.js via `freshPasswordWhen`: provider
// and search keys, connection changes, starting the OpenRouter or ChatGPT
// sign-in, settings that say where requests go (settingsSchema.js sensitivity
// 'network'), the embeddings provider, and sync: giving a computer a key,
// connecting this library, choosing which library to keep. Not asked: test-only tries, picking a
// model, switching to an already saved connection, the OpenRouter return.
import { isAuthEnabled, passwordCredentialOf } from './auth.js';
import { keyed } from './clientError.js';

export const REAUTH_WINDOW_MS = 5 * 60 * 1000;

const confirmed = new Map(); // credential -> until (ms)
const MAX_CONFIRMED = 1000;

/** Drop the windows that closed; past the cap, the oldest go first. */
function sweep(now) {
    for (const [id, until] of confirmed) if (until <= now) confirmed.delete(id);
    for (const id of confirmed.keys()) {
        if (confirmed.size < MAX_CONFIRMED) break;
        confirmed.delete(id);
    }
}

// Bumped each time every window closes. A password check started before that
// (scrypt takes a while) opens no window when it finishes: it checked the old
// password, or a sign-in that has since ended.
let generation = 0;

/** Read before checking the password; hand it to `confirmFor` after. */
export function confirmationGeneration() {
    return generation;
}

/**
 * Open the window for the credential this request carries. False when it
 * carries none to open it for, or every window closed since `since` was read.
 */
export function confirmFor(req, since = generation) {
    if (since !== generation) return false;
    const id = passwordCredentialOf(req);
    if (!id) return false;
    const now = Date.now();
    sweep(now);
    confirmed.delete(id); // re-inserted last, so the cap drops older windows first
    confirmed.set(id, now + REAUTH_WINDOW_MS);
    return true;
}

/** Close every window: the password changed or was removed, or every sign-in ended. */
export function forgetConfirmations() {
    generation++;
    confirmed.clear();
}

/** Close one credential's window. */
export function forgetConfirmationOf(id) {
    confirmed.delete(id);
}

/** Has the credential on this request typed the password within the window? */
export function recentlyConfirmed(req) {
    const id = passwordCredentialOf(req);
    if (!id) return false;
    const until = confirmed.get(id);
    return typeof until === 'number' && until > Date.now();
}

/**
 * Express middleware: let the request through when no password is set or the
 * window is open; otherwise refuse it, saying the password is wanted. The
 * client asks for it and sends the same request again (src/api.ts).
 */
export function requireFreshPassword(req, res, next) {
    if (!isAuthEnabled() || recentlyConfirmed(req)) return next();
    res.status(403).json({ ...keyed('Not changed: this change needs your password again'), reauthRequired: true });
}

/**
 * The same middleware, only for the requests `asks(req)` picks out of a
 * route family (a connection's PATCH that changes no key or address, a
 * test-only add).
 */
export function freshPasswordWhen(asks) {
    return (req, res, next) => (asks(req) ? requireFreshPassword(req, res, next) : next());
}
