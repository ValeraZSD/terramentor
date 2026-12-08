// The password, asked again before an AI key or an address the model's calls
// go to is changed.
//
// Being signed in is not knowing the password. A session cookie lives for
// weeks, and a browser left open or a copied cookie is enough to point the
// app's model at someone else's endpoint and key: from then on every prompt,
// note and document the app sends goes there. So with a password set, those
// writes take it again, the way changing or removing the password already does
// (routes/auth.js) and admitting a new device does (routes/devices.js).
//
// The shape follows GitHub's sudo mode: one confirmation opens a window for
// the session that typed it, so saving a key and then picking its model is one
// question, not two. The window is short (five minutes, against GitHub's two
// hours) and is NOT extended by use, because a password is the only factor
// here and a window left open is a borrowed session's window too. It belongs
// to the credential that typed the password: one session, or the API key a
// script holds. Another session, a regenerated API key, or a new session after
// a password change starts unconfirmed. Wrong answers are wrong guesses of the
// sign-in throttle (auth.js passwordThroughThrottle), never a counter of their
// own.
//
// With no password set there is nothing to ask, and the computer itself
// changes these freely; a device let in without the password was already kept
// out of them (app.js `onTheComputer`, auth.js ownerPresent).
//
// What asks (app.js mounts `freshPasswordWhen` on each, in one block):
// saving or clearing the provider key, a search backend's key, adding a
// connection, giving one a new key, address or region, removing one, starting
// the OpenRouter or ChatGPT sign-in, the settings rows that say where
// requests go (settingsSchema.js sensitivity 'network') and the embeddings
// provider. What does not: a test-only try (nothing is saved), picking a
// model, switching to a connection already saved (it reaches only an address
// and key the owner saved), and the OpenRouter return, which only spends an
// attempt a confirmed start made.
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
