// Keeps `<install>/Terramentor.ico`, the one file Windows reads for the Start Menu entry, Startup
// shortcut and tray icon, in step with the chosen icon (`appIcon.js` serves the browser).
//
//   · both shortcuts carry `IconLocation = <install>\Terramentor.ico,0` (`shortcutScript` in
//   desktop/lib.js), so they follow the file;
//   · `Launcher.cs` loads its `NotifyIcon` from that path at start;
//   · the launcher passes the path in `TERRAMENTOR_LAUNCH_ICON`.
//
// It CANNOT reach the icon compiled into `Terramentor.exe` by `/win32icon`: Windows holds that file
// open. Explorer keeps the built-in mark for the .exe itself; shortcuts follow. The app window's
// taskbar button draws the page's favicon.
//
// Everything here fails quietly: the app keeps its old icon, and nothing here may be the reason a
// setting will not save.

import { writeFile, readFile, utimes } from 'node:fs/promises';
import { appIconHash, appIconSvg, normalizeAppIcon } from './iconArt.js';
import { pngFromSvg } from './iconRaster.js';
import { buildIco } from './iconContainers.js';

/** The tile cut at the largest size an .ico entry uses; every smaller entry is
 *  resampled from it, which is what `buildIco` does. */
const SOURCE_SIZE = 256;

/**
 * Where the launcher said this install keeps the file, or null off the desktop.
 */
export const desktopIconPath = (env = process.env) =>
    (process.platform === 'win32' && env.TERRAMENTOR_LAUNCH_ICON) || null;

/** Build the .ico bytes for one icon choice. Exported for the gate, which reads
 *  the table back out rather than trusting the length. */
export async function icoFor(icon) {
    const png = await pngFromSvg(appIconSvg(normalizeAppIcon(icon), 'tile', SOURCE_SIZE), SOURCE_SIZE);
    return buildIco(png);
}

// The hash of what is on disk, so a settings write that did not change the picture
// costs nothing. Null at boot: the first call always writes.
let writtenHash = null;

/**
 * The newest refresh running or queued. Each call waits for the one before it,
 * so writes to the path never overlap and the last call made is the last one
 * written (the slider sends a request per step).
 */
let inFlight = null;

/**
 * Put the current icon on disk, if this is a desktop install and it moved.
 *
 * Returns what happened, for the gate and for the log — never throws.
 */
export async function refreshDesktopIcon(icon, { env = process.env, write = writeFile } = {}) {
    const path = desktopIconPath(env);
    if (!path) return { written: false, why: 'not a desktop install' };
    const hash = appIconHash(icon);
    const previous = inFlight;
    const run = (async () => {
        if (previous) await previous.catch(() => {});
        // Decided only once every earlier write is done: `writtenHash` is the
        // last FINISHED write, and a write still in flight is about to replace
        // it, so asking for the picture on disk right now is not "unchanged".
        if (hash === writtenHash) return { written: false, why: 'unchanged' };
        const ico = await icoFor(icon);
        // Byte-compare before writing: Windows keys its shortcut icon cache on
        // path and timestamp, so touching an unchanged file makes Explorer redraw
        // for nothing.
        try {
            const current = await readFile(path);
            if (current.equals(ico)) return { written: false, why: 'already that picture' };
        } catch { /* missing or unreadable: write it */ }
        await write(path, ico);
        // When it DID change, make sure the timestamp moved: the shell's icon
        // cache looks only at that.
        try { const now = new Date(); await utimes(path, now, now); } catch { /* cosmetic */ }
        return { written: true, path };
    })();
    inFlight = run;
    try {
        const result = await run;
        writtenHash = hash;
        return result;
    } catch (err) {
        return { written: false, why: err?.message || 'could not write the icon' };
    } finally {
        if (inFlight === run) inFlight = null;
    }
}
