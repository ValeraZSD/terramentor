// /api/devices: the devices that may open this app from elsewhere without the
// password (server/devices.js) — the list, the QR code that adds one, and the
// switch for the computer's own Tailscale account. Behind the gate. With no
// password, whoever is in may connect another device or remove one; with one
// set, a code costs the password and a device key alone removes only itself.
import { routeTable } from './routeTable.js';
import { wrap } from './request.js';
import { isAuthEnabled, isLocalRequest, ownerPresent, passingStranger, passwordThroughThrottle } from '../auth.js';
import { apiError, keyed } from '../clientError.js';
import {
    createPairingOffer, listDevices, phoneAddress, removeDevice, servedHere, serveOnTailnet, setTailscaleTrust, tailscaleOwner,
    tailscaleTrustOn,
} from '../devices.js';

const app = routeTable('devices');

app.get('/api/devices', wrap(async (req, res) => {
    res.json({
        // `removable`: whether this request may remove it (mayRemoveOthers
        // below), so the list offers Remove only where the press would work.
        devices: listDevices().map(d => {
            const current = req.device?.id === d.id;
            return { ...d, current, removable: current || mayRemoveOthers(req) };
        }),
        // `served`: reachable through Tailscale at all; the switch alone does
        // not tell.
        tailscale: await (async () => {
            const login = await tailscaleOwner();
            return { login, on: tailscaleTrustOn(), served: login ? !!(await servedHere(req)) : false };
        })(),
    });
}));

// A fresh one-time code and the address it opens. `url` is null when no phone
// could reach this app; `tailscale: true` beside a null url means Tailscale
// runs here but serves nothing yet (one press fixes it, below).
// With no password, a code comes only from this computer or a device it already
// let in. A machine reaching an app left open to the network
// (AUTH_ALLOW_OPEN_REMOTE) gets none: the key of a device it paired would
// outlast the opening (auth.js `passingStranger`).

app.post('/api/devices/pair', wrap(async (req, res) => {
    if (passingStranger(req)) {
        return res.status(403).json(keyed('Only on the computer itself, or with the password'));
    }
    if (await passwordRefused(req, res)) return;
    const base = await phoneAddress(req);
    if (!base) return res.json({ url: null, tailscale: !!(await tailscaleOwner()) });
    res.json(offerAt(base));
}));

// Pass this app on to the owner's other Tailscale devices (`tailscale serve`,
// never Funnel), then answer with a code at the new address — or with the
// command to run by hand when the CLI refused.
app.post('/api/devices/tailscale/serve', wrap(async (req, res) => {
    // This changes the computer's own Tailscale setup, so a device let in
    // without the password (a paired phone) may not press it.
    if (!ownerPresent(req) || passingStranger(req)) return res.status(403).json(keyed('Only on the computer itself, or with the password'));
    if (await passwordRefused(req, res)) return;
    const served = await serveOnTailnet(req);
    if (!served.url) return res.json({ url: null, tailscale: true, failed: true, command: served.command, problem: served.problem });
    res.json(offerAt(served.url));
}));

/**
 * With a password set, a code that admits a new device costs the password
 * again: otherwise a stolen session (or a borrowed phone) mints a 400-day
 * device key that outlives the password it was stolen under. Wrong answers
 * share the login throttle. True when it has answered the request.
 */
async function passwordRefused(req, res) {
    if (!isAuthEnabled()) return false;
    const check = await passwordThroughThrottle(req, req.body && req.body.password);
    if (check.refused) { res.status(check.refused.status).json(check.refused.body); return true; }
    if (check.wrong) { res.status(403).json({ ...keyed('Password is incorrect'), passwordRequired: true }); return true; }
    return false;
}

/** A fresh one-time code at `base`. It rides in the FRAGMENT, which a browser
 *  never sends: it reaches no server log and no proxy, only the page that spends it. */
function offerAt(base) {
    const { code, expiresAt } = createPairingOffer();
    return { url: `${base}/#pair=${code}`, expiresAt };
}

// With a password set, a device let in by its key alone is not the owner: it
// may end itself, but another device stays the computer's or the password's to
// end, or a stolen key could lock the owner's phone out.
const mayRemoveOthers = (req) => !isAuthEnabled() || ownerPresent(req);

app.delete('/api/devices/:id', (req, res) => {
    const itself = req.device != null && String(req.device.id) === req.params.id;
    if (!mayRemoveOthers(req) && !itself) {
        return res.status(403).json(keyed('Only on the computer itself, or with the password'));
    }
    if (!removeDevice(req.params.id)) return res.status(404).json(keyed('No such device'));
    res.json({ ok: true });
});

app.put('/api/devices/tailscale', (req, res) => {
    // Whether the owner's Tailscale sign-in lets anyone in is the computer's to
    // decide, like the serve route above.
    // Not a passing stranger's either: it would outlast the opening.
    if (!ownerPresent(req) || passingStranger(req)) return res.status(403).json(keyed('Only on the computer itself, or with the password'));
    const on = req.body && req.body.on;
    if (typeof on !== 'boolean') return res.status(400).json(apiError('`on` must be true or false'));
    setTailscaleTrust(on);
    res.json({ on });
});

export const routes = app.takeRoutes();
