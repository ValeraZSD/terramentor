// Where a packaged copy runs from, and whether that place lets it act as an
// installed app.
//
// On macOS the app lives INSIDE the bundle, at
// `Terramentor.app/Contents/Resources/app`. Two places a bundle cannot stay:
//
//   * a TRANSLOCATED copy: a downloaded app opened where it was unpacked runs
//     from a read-only copy under
//     /private/var/folders/…/AppTranslocation/<id>/d/ that disappears on quit.
//     Nothing written survives, a login item naming it breaks, and an update
//     cannot be staged.
//   * a bundle in a folder this account cannot write to (a disk image, a shared
//     Applications folder).
//
// Read by the update panel (server/appUpdate.js), the desktop info
// (server/desktop.js) and the launcher (login item). Node built-ins only, no
// side effects.

import { accessSync, constants } from 'node:fs';

/** The app's folder inside a macOS bundle, below `<Name>.app/`. */
export const MAC_APP_IN_BUNDLE = 'Contents/Resources/app';

/** The bundle a packaged copy at `appRoot` lives in (`/Applications/Terramentor.app`),
 *  or null when `appRoot` is not the app folder of a bundle (Windows, Linux, a
 *  checkout). Judged on the path alone, so any name the bundle was given counts.
 *  Backslashes read as separators so the gates can ask on any machine. */
export function macBundleOf(appRoot) {
    const p = String(appRoot || '').replace(/\\/g, '/').replace(/\/+$/, '');
    const m = /^(.+\.app)\/Contents\/Resources\/app$/.exec(p);
    return m ? m[1] : null;
}

/** Whether `path` is inside a copy macOS translocated (see above). */
export function isTranslocated(path) {
    return /\/AppTranslocation\/[^/]+\//.test(String(path || '').replace(/\\/g, '/'));
}

/**
 * Whether this account may write into `dir`, asked of the permissions alone. Never by
 * writing: inside an app bundle a write can be refused by macOS's App Management
 * protection, raising a system notice every time the update panel opened.
 */
export function mayWrite(dir) {
    try { accessSync(dir, constants.W_OK); return true; } catch { return false; }
}

/**
 * Where a packaged copy runs from, when that matters: null on anything but a
 * macOS bundle, else `{ bundle, problem }` where `problem` is 'translocated',
 * 'read-only' or null (the bundle is somewhere it can stay and update itself).
 */
export function appPlacement({ appRoot, platform = process.platform, writable = mayWrite } = {}) {
    if (platform !== 'darwin') return null;
    const bundle = macBundleOf(appRoot);
    if (!bundle) return null;
    if (isTranslocated(bundle)) return { bundle, problem: 'translocated' };
    if (!writable(appRoot)) return { bundle, problem: 'read-only' };
    return { bundle, problem: null };
}
