// /api/auth: the single-user password gate. Registered before the gate itself.
import {
    MIN_PASSWORD_LENGTH, announceSetupCode, apiKeyCredential, checkSetupCode, clearAuth, clearSessionCookie, clearSetupCode,
    deleteApiKey, endEverySession, endRequestSession, exposedWithoutPassword, extensionAuth, getApiKey, handleLaunch, hasPasswordCredential,
    isAuthEnabled, isLocalRequest, isRequestAuthenticated, isSecureRequest, issueToken, launchRequired, loginBlocked, ownerProofRequired,
    passwordCredentialOf, passwordThroughThrottle,
    recordLoginFailure, recordLoginSuccess, regenerateApiKey, remoteSetupRequired, renewSessionCookie, setDeviceCookie,
    setPassword, setSessionCookie,
} from '../auth.js';
import {
    addDevice, claimPairingOffer, connectionOwnerReadable, deviceName, removeDevicesExcept, tailscaleLoginOf, tailscaleOwner, tailscaleTrustOn,
} from '../devices.js';
import { refusedSettings } from '../extension.js';
import { confirmFor, confirmationGeneration, forgetConfirmationOf, forgetConfirmations } from '../reauth.js';
import { wrap } from './request.js';
import { routeTable } from './routeTable.js';
import { k, keyed } from '../clientError.js';

const app = routeTable('auth');

// Public auth endpoints are registered BEFORE requireAuth so they stay reachable
// while the app is locked.

// Safe without auth: says whether a gate exists and whether the caller is past
// it.
app.get('/api/auth/status', async (req, res) => {
    // An extension that signs people in itself answers for them (server/extension.js `authenticate`).
    const ext = extensionAuth(req);
    // `refused`: the settings this deployment keeps to itself, so the page draws
    // no control for them. Absent when there are none.
    const kept = refusedSettings();
    const refused = kept.length ? { refused: kept } : {};
    if (ext) return res.json({ ...ext.fields, ...refused, enabled: true, authenticated: ext.signedIn });
    const enabled = isAuthEnabled();
    // No password but another machine: it meets a gate whose screen says how to
    // connect (server/devices.js).
    // `enabled` is true because the app is locked for that device.
    if (remoteSetupRequired(req)) {
        // A browser on this computer that the app did not open is shown how to
        // get in (the app icon's window, or a password), not the setup code,
        // whose log belongs to the starting account.
        if (launchRequired(req)) return res.json({ enabled: true, authenticated: false, setupRequired: true, launchRequired: true });
        announceSetupCode();
        return res.json({ enabled: true, authenticated: false, setupRequired: true, tailscale: await tailscaleHint(req) });
    }
    // With a password set, Tailscale lets nobody in (server/devices.js), so the
    // lock screen has nothing to say about it.
    const authenticated = enabled ? isRequestAuthenticated(req) : true;
    // The status is the first request a page makes, so a session in use is
    // renewed here as well as behind the gate.
    if (enabled && authenticated) renewSessionCookie(req, res);
    // `exposed`: no password, and the app is reachable from other machines.
    // `elsewhere`: no password, and the request is not from the computer. The
    // first password is set on the computer (a phone setting it would become
    // owner and sign the computer out), so settings point there.
    // The setup code is announced now so the log holds it.
    const elsewhere = !enabled && !isLocalRequest(req);
    if (elsewhere) announceSetupCode();
    res.json({
        enabled, authenticated,
        ...(exposedWithoutPassword() ? { exposed: true } : {}),
        ...(elsewhere ? { elsewhere: true } : {}),
        ...refused,
    });
});

/**
 * What the lock screen may say about Tailscale: 'other-account' when this
 * request came through Tailscale signed in as someone who is not this
 * computer's account, 'available' when the computer is on Tailscale and
 * signing in there would let this device in, else nothing. Never the login.
 */
async function tailscaleHint(req) {
    if (!tailscaleTrustOn()) return undefined;
    // The desktop app lets a Tailscale device in only where it can tell the
    // daemon's connection from another program's (server/devices.js).
    if (ownerProofRequired() && !connectionOwnerReadable()) return undefined;
    const owner = await tailscaleOwner().catch(() => null);
    if (!owner) return undefined;
    const claim = tailscaleLoginOf(req);
    if (!claim) return 'available';
    // Only a login that really is someone else's is "a different account": the
    // owner refused for another reason (Tailscale slow to answer) is told nothing.
    return claim.login.toLowerCase() !== owner.toLowerCase() ? 'other-account' : undefined;
}

// Desktop launcher entry on a shared computer: a one-time proof, then a cookie
// (server/auth.js `handleLaunch`). A request the extension refused is turned
// away before the proof is spent.
app.get('/api/auth/launch', (req, res) => {
    if (extensionRefused(req, res)) return;
    handleLaunch(req, res);
});

/**
 * True, after answering as the gate does, when an extension's `authenticate`
 * hook refused the request (server/extension.js). Its verdict is final on these
 * public routes. Signing out stays open.
 */
function extensionRefused(req, res) {
    const ext = extensionAuth(req);
    if (!ext || ext.signedIn) return false;
    res.status(401).json({ ...ext.fields, ...keyed('Sign in again'), authRequired: true });
    return true;
}

// QR pairing (server/devices.js): the code is one-time and ten minutes long;
// wrong codes share the password throttle.
app.post('/api/auth/pair', (req, res) => {
    // Before the code is looked at, so a refused request does not spend it.
    if (extensionRefused(req, res)) return;
    const wait = loginBlocked(req);
    if (wait > 0) return res.status(429).json({ ...keyed('Too many attempts. Try again in {{wait}}s.', { wait }), retryAfter: wait });
    if (!claimPairingOffer(req.body && req.body.code)) {
        recordLoginFailure(req);
        return res.status(403).json(keyed('This code has expired or was already used. Show a new one on the computer.'));
    }
    recordLoginSuccess(req);
    const { token } = addDevice({ name: deviceName(req.headers['user-agent']), via: 'qr' });
    setDeviceCookie(res, token, isSecureRequest(req));
    res.json({ ok: true });
});

app.post('/api/auth/login', wrap(async (req, res) => {
    if (!isAuthEnabled()) return res.json({ ok: true, enabled: false });
    const check = await passwordThroughThrottle(req, req.body && req.body.password);
    if (check.refused) return res.status(check.refused.status).json(check.refused.body);
    if (check.wrong) return res.status(401).json(keyed('Incorrect password'));
    setSessionCookie(res, issueToken(req), isSecureRequest(req));
    res.json({ ok: true });
}));

// Signing out ends the session on the server, not only the cookie in this
// browser: a copy of the cookie stops working too.
app.post('/api/auth/logout', (req, res) => {
    endRequestSession(req);
    clearSessionCookie(res, isSecureRequest(req));
    res.json({ ok: true });
});

/**
 * Sign out everywhere: ends every password session and removes every connected
 * device, without changing the password. The requesting browser gets a fresh
 * session; a requesting device keeps its key. The API key is left alone.
 *
 * With a password set it asks for it again through the login throttle (being
 * signed in is not knowing it). With none, only this computer may end devices.
 */
app.post('/api/auth/sign-out-everywhere', wrap(async (req, res) => {
    if (extensionRefused(req, res)) return;
    if (!isAuthEnabled()) {
        if (!isLocalRequest(req)) return res.status(401).json({ ...keyed('Authentication required'), authRequired: true });
        removeDevicesExcept(null);
        return res.json({ ok: true });
    }
    if (!isRequestAuthenticated(req)) return res.status(401).json({ ...keyed('Authentication required'), authRequired: true });
    const check = await passwordThroughThrottle(req, req.body && req.body.password);
    if (check.refused) return res.status(check.refused.status).json(check.refused.body);
    if (check.wrong) return res.status(401).json(keyed('Password is incorrect'));
    // The windows close even if ending the sessions throws part-way.
    try { endEverySession(); } finally { forgetConfirmations(); }
    removeDevicesExcept(req.device?.id);
    if (!req.device) setSessionCookie(res, issueToken(req), isSecureRequest(req));
    res.json({ ok: true });
}));

// Only while no password exists. From another machine it also needs the one-time
// setup code from the server log, so whoever arrives first cannot choose the
// password; attempts share the login throttle.
let firstPasswordPending = false;
app.post('/api/auth/setup', wrap(async (req, res) => {
    if (extensionRefused(req, res)) return;
    if (isAuthEnabled()) return res.status(409).json(keyed('A password is already set'));
    const password = req.body && req.body.password;
    if (!isLocalRequest(req)) {
        const wait = loginBlocked(req);
        if (wait > 0) return res.status(429).json({ ...keyed('Too many attempts. Try again in {{wait}}s.', { wait }), retryAfter: wait });
        if (!checkSetupCode(req.body && req.body.setupCode)) {
            recordLoginFailure(req);
            announceSetupCode();
            return res.status(403).json({ ...keyed('That setup code is not the one in the server log'), setupRequired: true });
        }
        recordLoginSuccess(req);
    }
    // The minimum applies when a password is chosen; shorter existing ones
    // still sign in.
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
        return res.status(400).json(keyed('Password must be at least {{count}} characters', { count: MIN_PASSWORD_LENGTH }));
    }
    // Hashing is async: without this flag a second setup could pass the
    // no-password check and replace the first.
    if (firstPasswordPending) return res.status(409).json(keyed('A password is already being set'));
    firstPasswordPending = true;
    try { await setPassword(password); } finally { firstPasswordPending = false; }
    clearSetupCode();
    // A first password says "lock it": devices connected without one are ended,
    // except the one setting it.
    removeDevicesExcept(req.device?.id);
    setSessionCookie(res, issueToken(req), isSecureRequest(req));
    res.json({ ok: true });
}));

/**
 * The current password, asked again to change or remove it: being signed in is
 * not knowing it, so wrong answers share the login throttle. True when it has
 * answered the request.
 */
async function currentPasswordRefused(req, res, given, error) {
    const check = await passwordThroughThrottle(req, given);
    if (check.refused) { res.status(check.refused.status).json(check.refused.body); return true; }
    if (check.wrong) { res.status(401).json(keyed(error)); return true; }
    return false;
}

/**
 * The password again, before a change server/reauth.js keeps behind it. A right
 * answer opens a short window for this session (or API key); wrong answers
 * share the login throttle.
 */
app.post('/api/auth/confirm', wrap(async (req, res) => {
    if (extensionRefused(req, res)) return;
    if (!isAuthEnabled()) return res.status(409).json(keyed('No password is set'));
    if (!isRequestAuthenticated(req)) return res.status(401).json({ ...keyed('Authentication required'), authRequired: true });
    // A connected device holds no password credential to open a window for,
    // and is kept out of these changes anyway (app.js onTheComputer).
    if (!passwordCredentialOf(req)) return res.status(403).json(keyed('Only on the computer itself, or with the password'));
    const since = confirmationGeneration();
    if (await currentPasswordRefused(req, res, req.body && req.body.password, k('Password is incorrect'))) return;
    // The password changed, or every sign-in ended, while it was checked.
    if (!confirmFor(req, since)) return res.status(401).json(keyed('Password is incorrect'));
    res.json({ ok: true });
}));

app.post('/api/auth/change', wrap(async (req, res) => {
    if (!isAuthEnabled()) return res.status(409).json(keyed('No password is set'));
    if (!isRequestAuthenticated(req)) return res.status(401).json({ ...keyed('Authentication required'), authRequired: true });
    const { currentPassword, newPassword } = req.body || {};
    if (await currentPasswordRefused(req, res, currentPassword, k('Current password is incorrect'))) return;
    if (typeof newPassword !== 'string' || newPassword.length < MIN_PASSWORD_LENGTH) {
        return res.status(400).json(keyed('New password must be at least {{count}} characters', { count: MIN_PASSWORD_LENGTH }));
    }
    // A new secret, every session ended → logs out other devices. The API key
    // outlives a password change; its window does not, even if this throws part-way.
    try { await setPassword(newPassword); } finally { forgetConfirmations(); }
    // ...and ends every connected device but this one: a device key is a
    // credential too.
    removeDevicesExcept(req.device?.id);
    setSessionCookie(res, issueToken(req), isSecureRequest(req));
    res.json({ ok: true });
}));

app.post('/api/auth/disable', wrap(async (req, res) => {
    if (!isAuthEnabled()) return res.json({ ok: true });
    if (!isRequestAuthenticated(req)) return res.status(401).json({ ...keyed('Authentication required'), authRequired: true });
    if (await currentPasswordRefused(req, res, req.body && req.body.password, k('Password is incorrect'))) return;
    try { clearAuth(); } finally { forgetConfirmations(); }
    clearSessionCookie(res, isSecureRequest(req));
    res.json({ ok: true });
}));

// Needs the PASSWORD (session or bearer), not merely a way in: a connected
// device must not mint a bearer credential. Refused with 403 and no
// `authRequired`, which would lock the page.
function apiKeyRefused(req, res) {
    // An extension that signs people in itself stands for the password here
    // (server/extension.js).
    if (extensionRefused(req, res)) return true;
    const ext = extensionAuth(req);
    if ((!ext && !isAuthEnabled()) || !isRequestAuthenticated(req)) {
        res.status(401).json({ ...keyed('Authentication required'), authRequired: true });
        return true;
    }
    if (!hasPasswordCredential(req)) {
        res.status(403).json(keyed('Sign in with the password to manage the API key'));
        return true;
    }
    return false;
}
app.get('/api/auth/apikey', (req, res) => {
    if (apiKeyRefused(req, res)) return;
    // Whoever reads the key can send it: a window the key itself opened
    // (server/reauth.js) does not pass to another sign-in that reads it.
    const key = apiKeyCredential();
    if (key && passwordCredentialOf(req) !== key) forgetConfirmationOf(key);
    res.json({ apiKey: getApiKey() });
});
app.post('/api/auth/apikey/regenerate', (req, res) => {
    if (apiKeyRefused(req, res)) return;
    res.json({ apiKey: regenerateApiKey() });
});
// Withdraw the key: regenerating answers "it leaked", this answers "nothing
// uses one".
app.delete('/api/auth/apikey', (req, res) => {
    if (apiKeyRefused(req, res)) return;
    deleteApiKey();
    res.json({ apiKey: null });
});

export const routes = app.takeRoutes();
