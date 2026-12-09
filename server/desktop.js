// The desktop app's lifecycle — what makes a browser-served app behave like a
// program that was opened and can be closed.
//
// A desktop install is the ordinary server started by `desktop/launcher.js`,
// which opens an app window (a Chromium `--app` window when one is installed,
// the default browser otherwise) pointing at it. Nothing about the server is
// different; what it lacks on its own is an answer to "when am I done?". A
// native window's close button ends a program. A browser tab's close button
// ends a tab, and the process behind it lives on until the machine reboots,
// invisible, holding the port, with no way to stop it short of Task Manager.
//
// So the running page HEARTBEATS. Every open window pings this module every
// few seconds and sends a goodbye on `pagehide`; once at least one window has
// been seen and none has pinged for `IDLE_MS`, the process shuts itself down
// (cleanly: HTTP server closed, WAL checkpointed, database closed). The rule
// runs on wall-clock time, not on "the window I spawned exited", because the
// spawned Chromium process is not the window — with an already-running browser
// it hands off and exits at once — and because a phone reaching this server
// over Tailscale is a window too, and closing the desktop one should not cut
// the phone off mid-review. "Keep running in the background" turns the rule
// off for people who want the server up for other devices.
//
// The status endpoint IS the launcher's SINGLE-INSTANCE probe: before starting
// a server the launcher asks every candidate port whether a Terramentor on the
// same library is already there, and if so opens a window at it and exits.
// That is what makes a second double-click open a second window instead of a
// second server on a second port with an empty, bewildering library.
//
// Which is why it answers above the auth gate, and why it answers with as
// little as it can. On the deployment SECURITY.md recommends — a password set,
// reachable over a tailnet — anything in this answer is readable by every
// device on that tailnet with one unauthenticated GET, so it must not name the
// account or the file the library is in: the database is not encrypted at
// rest. The library is a HASH (`libraryId` in paths.js), which compares the
// same and says nothing, and everything the settings panel draws is served
// from `/api/desktop/info` on the protected router.
//
// None of this is mounted unless the launcher set TERRAMENTOR_DESKTOP=1: under
// Docker or `npm run dev` the endpoints answer `{desktop:false}` and the timer
// never starts, so nothing here can shut down a server somebody runs by hand.

import { Router } from 'express';
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, writeFileSync, rmSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { libraryId } from './paths.js';
import { appPlacement } from './appPlacement.js';
import { instanceProof, provesOpenFile, validNonce } from './instanceKey.js';
import { createOpenedFiles, MAX_OPENED_BYTES } from './openedFiles.js';
import { apiError, errorBody, keyed } from './clientError.js';
import { heldUntil as signInHeldUntil } from './signInHold.js';

/** The app folder this server runs from (inside the bundle on macOS). */
const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/* Where the launcher told us it was started from, which is what an autostart
 * entry has to name. Set by desktop/launcher.js before this process imports the
 * server; absent everywhere else, and "absent" is a complete answer — the app
 * then reports that it cannot start itself at login rather than guessing at a
 * command line and writing a login item that fails silently every morning.
 *
 * `desktop/lib.js` holds the plan for each platform. It is imported LAZILY, on
 * the first request that needs it, because the Docker image ships `server`,
 * `dist` and `public` and nothing else — a top-level import of a file that is
 * not in the image would take the container down at startup, and this module is
 * imported by the server (app.js, index.js) on every deployment. */
function launchTarget(env = process.env) {
    if (!env.TERRAMENTOR_LAUNCH_TARGET) return null;
    let args = [];
    try { args = JSON.parse(env.TERRAMENTOR_LAUNCH_ARGS || '[]'); } catch { args = []; }
    return {
        target: env.TERRAMENTOR_LAUNCH_TARGET,
        args: Array.isArray(args) ? args.filter(a => typeof a === 'string') : [],
        workingDir: env.TERRAMENTOR_LAUNCH_DIR || dirname(env.TERRAMENTOR_LAUNCH_TARGET),
        icon: env.TERRAMENTOR_LAUNCH_ICON || null,
    };
}

/** Whether the launcher started this process. Declared here rather than beside
 *  the lifecycle constants below because the autostart memo, three lines down,
 *  reads it while this module is still evaluating. */
export const isDesktop = () => process.env.TERRAMENTOR_DESKTOP === '1';

/**
 * What the launcher recorded when it had to fall back to the default library
 * folder with no pointer to honour (desktop/launcher.js sets
 * `TERRAMENTOR_LIBRARY_FALLBACK` only when the launcher's own note says the
 * previous launch resolved somewhere else — the shape of a lost pointer).
 * Pure, and read once by createApp (server/app.js) so the gate can inject the answer instead
 * of reaching into this process's environment.
 */
export function libraryFallbackFromEnv(env = process.env) {
    if (!env.TERRAMENTOR_LIBRARY_FALLBACK) return null;
    try {
        const v = JSON.parse(env.TERRAMENTOR_LIBRARY_FALLBACK);
        if (!v || typeof v.lastDir !== 'string' || !v.lastDir
            || typeof v.pointerPath !== 'string' || !v.pointerPath) return null;
        return { lastDir: v.lastDir, pointerPath: v.pointerPath };
    } catch { return null; }
}

/**
 * Whether a tray icon is holding this process (desktop/wrappers/Launcher.cs,
 * packaged Windows only). It changes the lifetime rule: the icon IS the app's
 * presence, so closing the last window leaves it running rather than stopping
 * it. That is the whole point of the icon — the window goes, the app stays, a
 * phone on the tailnet keeps its server, and there is something on screen to
 * open it again or quit it.
 *
 * Without a tray icon the opposite is right: nothing would be left to click, so
 * the server stops unless the person asked for it to stay (`desktop_keep_running`).
 */
export const isTrayHosted = () => process.env.TERRAMENTOR_TRAY === '1';

const UNSUPPORTED = { supported: false, why: 'the launcher did not say how it was started' };
let autostart = UNSUPPORTED;
/** desktop/lib.js once loaded: it reads a login item back as well as writing it. */
let desktopLib = null;
/** Loaded once, at import, and only under the launcher — so it has resolved
 *  long before a window exists to ask about it, and `status()` can stay
 *  synchronous (it is also the launcher's single-instance probe). */
export const autostartLoaded = isDesktop() && launchTarget()
    ? import('../desktop/lib.js')
        .then((lib) => { desktopLib = lib; autostart = lib.autostartPlan(launchTarget()); return autostart; })
        .catch(() => autostart)
    : Promise.resolve(autostart);

/** Whether this install currently starts itself when the user signs in: the
 *  presence of the one file, read each time rather than remembered, because the
 *  person may have deleted it from the Startup folder by hand. */
const startsAtLogin = () => !!(autostart.supported && existsSync(autostart.path));

/** Write or remove that file. Windows needs PowerShell to make a .lnk (the
 *  shell's COM objects fill it in); removing one is an ordinary unlink on all
 *  three platforms.
 *  `marker`, beside the library, records what this library wrote, so a later
 *  start can tell its own item from another library's — see refreshLoginItem. */
function setStartAtLogin(on, marker = null) {
    if (!autostart.supported) return false;
    if (!on) {
        try { rmSync(autostart.path, { force: true }); } catch { return false; }
        if (marker) try { rmSync(marker, { force: true }); } catch { /* stale is harmless */ }
        return true;
    }
    try {
        if (autostart.contents) {
            mkdirSync(dirname(autostart.path), { recursive: true });
            writeFileSync(autostart.path, autostart.contents, 'utf8');
            // An XDG entry has to be executable-ish only in spirit; a plist and
            // a .desktop file are both read, not run.
            if (marker) try { writeFileSync(marker, autostart.contents, 'utf8'); } catch { /* refresh then leaves it alone */ }
            return true;
        }
        const file = join(tmpdir(), `terramentor-autostart-${process.pid}.ps1`);
        writeFileSync(file, autostart.script, 'utf8');
        const child = spawn('powershell.exe',
            ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file],
            { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
        const wrote = autostart.record;
        let printed = '';
        child.stdout.on('data', (b) => { printed += b; });
        child.on('close', (code) => {
            try { rmSync(file, { force: true }); } catch { /* temp */ }
            if (code !== 0 || !marker) return;
            // What was asked for, and what the shortcut Windows saved holds: the
            // two can differ (see loginItemRefresh), and a later start needs
            // both. The saved half is what this write's own PowerShell printed,
            // never the shared file read back afterwards, which another
            // library may have rewritten by then.
            const holds = desktopLib?.savedShortcutRecord(printed);
            try {
                if (holds) writeFileSync(marker, desktopLib.shortcutMarker(wrote, holds), 'utf8');
                else rmSync(marker, { force: true });
            } catch { /* the item then counts as unmarked: owned by its --data-dir */ }
        });
        child.on('error', () => { /* no PowerShell: reported by the next status read */ });
        return true;
    } catch {
        return false;
    }
}

const readOrNull = (p, enc) => { try { return readFileSync(p, enc); } catch { return null; } };

/** On every start, an existing login item this library owns is brought up to
 *  date with this copy of the app; the rule is desktop/lib.js loginItemRefresh. */
function refreshLoginItem(marker, dataDir) {
    if (!desktopLib || !autostart.supported) return;
    const shortcut = autostart.kind === 'shortcut';
    const fields = shortcut ? desktopLib.readShortcut(readOrNull(autostart.path)) : null;
    const action = desktopLib.loginItemRefresh({
        kind: autostart.kind,
        exists: startsAtLogin(),
        current: shortcut ? (fields && desktopLib.shortcutRecord(fields)) : readOrNull(autostart.path, 'utf8'),
        wanted: shortcut ? autostart.record : autostart.contents,
        marker: readOrNull(marker, 'utf8'),
        dataDir,
        // An item with no --data-dir opens what ITS copy resolves, not this one.
        unpinnedOf: (root) => desktopLib.unpinnedLibraryOf(root),
    });
    if (action === 'rewrite') setStartAtLogin(true, marker);
}

/** How long every window may go silent before the process stops itself. The
 *  page pings on its own cadence (PING_MS in src/hooks/useDesktop.ts, 10s); a
 *  laptop lid, a busy tab or a GC pause may skip a couple, and a stop that
 *  fires during a reload would be a bug people meet daily. A window left
 *  minimised or covered for a few minutes is worse: Chromium then wakes its
 *  timers about once a minute, so the 10s ping arrives every ~60s, and the
 *  limit has to outlast that with room to spare or the server stops under a
 *  window that is still open. Generous on purpose: the cost of a late stop is
 *  a minute or so of an idle process, the cost of an early one is a lost
 *  session. */
export const IDLE_MS = 90_000;
/** After an explicit goodbye the check runs sooner — a reload sends a goodbye
 *  and a new ping within a second, a real close sends only the goodbye. */
export const BYE_GRACE_MS = 6_000;
/** How long a server nobody has connected to waits for its first window. A cold
 *  Chromium start on a slow disk is ten seconds, so this is generous already,
 *  and it is its own number: it does not follow the idle limit. */
export const FIRST_WINDOW_MS = 180_000;
/** How long a window that came in through its launch proof has to show a page
 *  of the build on disk before the window watch logs that it did not. */
export const WINDOW_WATCH_MS = 60_000;
/** In the browser profile: the build whose page last started there. The
 *  launcher clears the profile's saved pages when it names another build, or
 *  is missing (desktop/lib.js clearStaleWindowContent). */
export const WINDOW_MARKER = 'window-build.txt';

/**
 * Decide whether an idle desktop server should stop. A pure function of the
 * clock and the ping history so the gate suite can walk it through every state:
 * never connected (a launcher that opened a window the user closed before the
 * page loaded must still stop, which is what `startedAt` is for), connected and
 * silent, connected and pinging, said goodbye, keep-running, away on a sign-in.
 *
 * `heldUntil` is server/signInHold.js: while a sign-in has the window on the
 * provider's site the page sends nothing, and its goodbye is not a close.
 */
export function shouldShutDown({ now, startedAt, lastPing, everConnected, lastBye, keepRunning, heldUntil = 0 }) {
    if (keepRunning) return false;
    if (heldUntil > now) return false;
    if (!everConnected) {
        // No page ever loaded. Give the browser a real chance — a cold Chromium
        // start on a slow disk is ten seconds — and then conclude the window
        // never came. The first ping can be lost, so a sign-in may have started
        // here anyway: the page coming back from it gets the idle limit too.
        if (heldUntil && now - heldUntil <= IDLE_MS) return false;
        return now - startedAt > FIRST_WINDOW_MS;
    }
    // The end of a hold is the last sign of life: the page coming back from
    // the sign-in gets the whole idle limit to ping, not the goodbye's grace,
    // which ran out minutes ago.
    const alive = Math.max(lastPing, heldUntil);
    if (lastBye && lastBye >= alive) return now - lastBye > BYE_GRACE_MS;
    return now - alive > IDLE_MS;
}

/**
 * The command that opens a folder in the platform's file manager. Returned,
 * not run, so it can be asserted; `openFolder` runs it.
 */
export function openFolderCommand(dir, platform = process.platform) {
    if (platform === 'win32') return { cmd: 'explorer.exe', args: [dir] };
    if (platform === 'darwin') return { cmd: 'open', args: [dir] };
    return { cmd: 'xdg-open', args: [dir] };
}

function openFolder(dir) {
    const { cmd, args } = openFolderCommand(dir);
    try {
        const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
        child.on('error', () => { /* no file manager: the path is on screen anyway */ });
        child.unref();
        return true;
    } catch {
        return false;
    }
}

/**
 * Build the desktop lifecycle for one server process.
 *
 * `getSetting`/`setSetting` reach the settings table (keep-running is a
 * per-install preference and belongs with the others); `onShutdown` is what
 * actually stops the process — index.js supplies it, because closing the HTTP
 * server and the database is its business, not this module's.
 * `libraryFallback` is what the launcher recorded about a lost pointer, and
 * `libraryEmpty` the fact that joins it to a visible warning: an empty
 * library is also what a genuine first run looks like, so neither half alone
 * may speak. `heldUntil` says how long a sign-in in progress holds the server
 * open (server/signInHold.js); the gate suite hands in its own.
 */
export function createDesktop({
    dataDir, dbPath, version, port, getSetting, setSetting, onShutdown, libraryFallback = null, libraryEmpty = () => false, instanceKey = null, now = Date.now,
    placement = () => appPlacement({ appRoot: APP_ROOT })?.problem ?? null, heldUntil = signInHeldUntil,
    buildId = () => null, profileDir = null, fromWindow = () => true,
    openedFiles = createOpenedFiles({ now }),
}) {
    const state = {
        startedAt: now(),
        lastPing: 0,
        lastBye: 0,
        everConnected: false,
        clients: new Map(),   // clientId → last ping, for the status panel
        stopping: false,
    };
    const trayHosted = isTrayHosted();
    // After an update the login item still names the old folder: point it here.
    const loginMarker = dataDir ? join(dataDir, 'login-item.written') : null;
    if (loginMarker) autostartLoaded.then(() => refreshLoginItem(loginMarker, dataDir)).catch(() => { /* cosmetic */ });
    // A tray icon keeps the app running by construction; the stored preference
    // is what answers when there is no icon. ORed rather than overwritten, so
    // turning the icon off (an unpackaged run of the same library) hands the
    // decision straight back to the setting.
    const keepRunning = () => trayHosted || getSetting('desktop_keep_running', 'false') === 'true';
    // What a login item does when it fires: open a window, or come up quietly
    // behind the tray icon. Read by the LAUNCHER after the server is up, and
    // only honoured where there is a tray icon to come up behind — desktop/lib.js
    // `shouldOpenWindow` is the rule.
    const autostartWindow = () => {
        const v = getSetting('desktop_autostart_window', 'hidden');
        return v === 'show' || v === 'hidden' ? v : 'hidden';
    };
    // Read by the LAUNCHER, before it opens a window, which is the only moment
    // the flag can be given to Chromium — a window cannot be maximised after
    // the fact from inside the page. No row, or an unrecognised one, reads as
    // the default, `maximized` (desktop/lib.js DEFAULT_WINDOW_MODE).
    const windowMode = () => {
        const v = getSetting('desktop_window_mode', 'maximized');
        return ['window', 'maximized', 'fullscreen'].includes(v) ? v : 'maximized';
    };

    /**
     * What the launcher's probe needs, and nothing else.
     *
     * This answer is PUBLIC — above the auth gate — because the two callers
     * have no session to offer: the launcher is not a browser, and the quit
     * screen polls while the app is shutting down, locked or not. So it is
     * built from the other end: each field is here because something decides
     * with it BEFORE there is a session, and everything else moved to
     * `/api/desktop/info` behind the gate.
     *
     *   libraryId        is this the library I am about to open? (a hash —
     *                    `dataDir` itself named the account and the path of an
     *                    unencrypted database to anything that could reach the
     *                    port, which over a tailnet is every device on it)
     *   windowMode
     *   autostartWindow  how a window opens, and whether one opens at all.
     *   trayHosted       Chromium takes the first two as launch flags and the
     *                    third decides whether a sign-in run may stay hidden;
     *                    all three are read before a window exists to ask.
     *   proof            only when the request carried a `nonce`: the answer
     *                    to the launcher's challenge (server/instanceKey.js),
     *                    which is what makes everything above believable.
     *                    `libraryId` is a hash anyone on the machine can
     *                    compute, so on its own it says what a server CLAIMS;
     *                    the proof says it holds this library's key. The port
     *                    in it is the one this request arrived on, read off
     *                    the socket, so a relay on another port cannot pass
     *                    our answer off as its own.
     */
    const probeStatus = (req) => {
        const answer = {
            desktop: true,
            app: 'terramentor',
            libraryId: libraryId(dataDir),
            windowMode: windowMode(),
            autostartWindow: autostartWindow(),
            trayHosted,
        };
        const nonce = req?.query?.nonce;
        if (instanceKey && validNonce(nonce) && req.socket?.localPort) {
            answer.proof = instanceProof(instanceKey, nonce, req.socket.localPort);
        }
        return answer;
    };

    /** Everything about this install, for the panel that shows it. Behind the
     *  auth gate: it names where the library is, which file the database is,
     *  and which process is serving it. */
    const status = () => ({
        ...probeStatus(),
        version,
        pid: process.pid,
        port: port(),
        dataDir,
        dbPath,
        // Two separate facts, and `trayHosted` is the other one, up in the
        // probe: whether the app stays up without a window, and WHY. A panel
        // that draws a switch for something the tray icon already decides is
        // offering a control that does nothing.
        keepRunning: keepRunning(),
        // `canStartAtLogin` is separate from `startAtLogin` because "no" and
        // "not possible here" are different answers and the panel draws them
        // differently — a control that does nothing is worse than no control.
        canStartAtLogin: autostart.supported === true,
        startAtLogin: startsAtLogin(),
        clients: state.clients.size,
        platform: process.platform,
        // Only when both halves agree. `libraryFallback` alone would warn a
        // person whose pointer was lost months ago and who has since built a
        // library in the default folder on purpose; `libraryEmpty` alone
        // would warn every genuine first run. Together they name the one
        // situation that reads as lost work: this launch fell back to the
        // default folder, it is empty, and last time the library was
        // somewhere else.
        libraryFallback: libraryFallback && libraryEmpty()
            ? { ...libraryFallback, lastDirExists: existsSync(libraryFallback.lastDir) }
            : null,
        // A macOS bundle opened where it cannot stay: 'translocated' or
        // 'read-only' (server/appPlacement.js), null otherwise. The app asks
        // the person to move it into Applications.
        appPlacement: placement(),
    });

    function stop(reason) {
        if (state.stopping) return;
        state.stopping = true;
        console.log(`[desktop] Stopping: ${reason}`);
        clearInterval(timer);
        Promise.resolve().then(() => onShutdown(reason)).catch((e) => {
            console.error('[desktop] Shutdown failed, exiting anyway:', e?.message || e);
            process.exit(0);
        });
    }

    // --- the window watch -----------------------------------------------------
    // A window can open on a page that never starts the app (the previous
    // build's shell held by its service worker, a cache that hangs) while the
    // server is healthy, so nothing else notices. Every window comes in through
    // its launch proof (server/app.js calls windowOpened once the proof is
    // taken), which removes the profile's marker: until this window's page
    // starts, the next launcher has nothing to trust, however the window ends
    // (closed blank, the app quit within the minute). When the window's page
    // pings with the build on disk, the marker names that build again and the
    // next launcher leaves the profile alone; when none has in WINDOW_WATCH_MS,
    // this says so in the log, and the next launcher clears the profile's
    // saved pages. Only the window's own pings count (fromWindow: its cookie),
    // and only from a page that was not already there when it opened: a
    // second window shares the first one's cookie, and the first one's
    // heartbeat is not the second one starting.
    const watch = { openedAt: 0, started: false, warned: false, lastBuild: null, before: new Set() };
    const marker = profileDir ? join(profileDir, WINDOW_MARKER) : null;
    const secondsSince = (t) => Math.round((t - watch.openedAt) / 1000);
    function windowOpened() {
        Object.assign(watch, { openedAt: now(), started: false, warned: false, lastBuild: null, before: new Set(state.clients.keys()) });
        if (marker) {
            try { rmSync(marker, { force: true }); } catch { /* the launcher reads it as missing or stale either way */ }
        }
    }
    function pagePinged(clientId, build) {
        if (watch.before.has(clientId)) return;
        if (build) watch.lastBuild = build;
        const current = buildId();
        if (!watch.openedAt || watch.started || !current || build !== current) return;
        watch.started = true;
        console.log(`[window] The window started build ${current}, ${secondsSince(now())} s after it opened`);
        if (marker) {
            try { writeFileSync(marker, `${current}\n`); } catch { /* the next launch clears once more */ }
        }
    }
    function watchWindow(t) {
        if (!watch.openedAt || watch.started || watch.warned || t - watch.openedAt < WINDOW_WATCH_MS) return;
        const current = buildId();
        if (!current) return;
        watch.warned = true;
        const page = watch.lastBuild ? `its page is build ${watch.lastBuild}` : 'no page has reported its build';
        console.warn(`[window] The window has not started build ${current} ${secondsSince(t)} s after it opened (${page}); the next start clears the window's saved pages`);
    }

    function tick() {
        const t = now();
        watchWindow(t);
        for (const [id, seen] of state.clients) if (t - seen > IDLE_MS) state.clients.delete(id);
        if (shouldShutDown({ now: t, ...state, keepRunning: keepRunning(), heldUntil: heldUntil() })) {
            stop(state.everConnected ? 'every window has closed' : 'no window ever connected');
        }
    }
    const timer = setInterval(tick, 2_000);
    timer.unref();

    // --- routes -------------------------------------------------------------
    // Two routers, because two of these must answer while the app is locked:
    // the launcher's probe (no session, no cookie — it is not a browser) and the
    // heartbeat, which the locked screen sends too, or a lock screen left open
    // would count as "every window closed".
    const pub = Router();
    pub.get('/api/desktop/status', (req, res) => res.json(probeStatus(req)));
    // The heartbeat stays public too, and deliberately keeps no gate of its
    // own: the locked screen is a window, and a window that cannot say it is
    // there is one the shutdown rule counts as closed — so a locked app left
    // open would stop itself. It answers `{ok:true}` and nothing else, and it
    // cannot stop the app: `bye` only stamps `lastBye` once the last client is
    // gone, and a real window is registered under a client id nobody else has.
    // What someone on the tailnet CAN do is keep an idle instance alive, which
    // is a state the app offers as a setting (`desktop_keep_running`).
    pub.post('/api/desktop/ping', (req, res) => {
        const t = now();
        const id = typeof req.body?.clientId === 'string' ? req.body.clientId.slice(0, 64) : 'anon';
        if (req.body?.bye) {
            state.clients.delete(id);
            if (state.clients.size === 0) state.lastBye = t;
        } else {
            state.clients.set(id, t);
            state.lastPing = t;
            state.everConnected = true;
            // The page's own build id (its <meta name="build-id">); pages of
            // builds before the window watch send none.
            const build = typeof req.body?.build === 'string' && /^[0-9a-f]{6,64}$/i.test(req.body.build) ? req.body.build : null;
            let mine = false;
            try { mine = fromWindow(req); } catch { /* the heartbeat itself must still answer */ }
            if (mine) pagePinged(id, build);
        }
        res.json({ ok: true });
    });
    // A file the launcher was asked to open (server/openedFiles.js). Public,
    // because the launcher has no session, and answered only to a proof made
    // under this library's key: the instance check's key, over the path, the
    // port the request arrived on and a nonce this server has not seen. A
    // program talking to the launcher's caller, never to a person, so its
    // refusals are plain sentences.
    pub.post('/api/desktop/open-file', (req, res) => {
        const { path, nonce, proof } = req.body || {};
        if (!provesOpenFile(proof, { key: instanceKey, nonce, port: req.socket?.localPort, path })) {
            return res.status(403).json(apiError('Not proved by this library\'s key'));
        }
        if (!openedFiles.freshNonce(nonce)) return res.status(403).json(apiError('That proof was already used, or too many were made in the last ten minutes'));
        const answer = openedFiles.register(path);
        if (answer.refused) return res.status(400).json(apiError(`Cannot open that file: ${answer.refused}`));
        res.json({ token: answer.token });
    });

    const protectedRouter = Router();
    // The registered file's bytes, for the window that holds its token. The
    // token is spent here, whether or not the read then succeeds: a reload, or
    // another window, gets nothing and asks the learner to open the file again.
    protectedRouter.get('/api/desktop/opened-file/:token', (req, res) => {
        const entry = openedFiles.take(req.params.token);
        if (!entry) return res.status(404).json(keyed('This file is no longer waiting to be opened. Open it again.'));
        // Asked again: the file may have changed since it was registered.
        let size;
        try {
            const st = statSync(entry.path);
            if (!st.isFile() || st.size === 0 || st.size > MAX_OPENED_BYTES) throw new Error('not openable');
            size = st.size;
        } catch {
            return res.status(404).json(keyed('This file is no longer waiting to be opened. Open it again.'));
        }
        res.set({
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(size),
            'Cache-Control': 'no-store',
            // The page names the file it shows from this, so a name in any
            // script survives the header (which carries only Latin-1).
            'X-File-Name': encodeURIComponent(entry.name),
        });
        // No more than the length just sent, should the file grow meanwhile.
        // pipeline closes the file when the window goes away mid-read, which
        // pipe() would leave open until the server stops.
        pipeline(createReadStream(entry.path, { end: size - 1 }), res).catch(() => res.destroy());
    });
    // The whole picture, for the settings panel and the lost-library card.
    // Mounted below `requireAuth` in createApp (server/app.js), which is the difference between
    // this and the probe above.
    protectedRouter.get('/api/desktop/info', (req, res) => res.json(status()));
    protectedRouter.post('/api/desktop/quit', (req, res) => {
        res.json({ ok: true });
        // Answer first, then stop: the client is waiting on this response and a
        // closed socket reads as a failed request.
        setTimeout(() => stop('quit requested'), 150);
    });
    protectedRouter.post('/api/desktop/keep-running', (req, res) => {
        const on = req.body?.enabled === true;
        setSetting('desktop_keep_running', on ? 'true' : 'false');
        res.json({ keepRunning: on });
    });
    protectedRouter.post('/api/desktop/start-at-login', (req, res) => {
        const on = req.body?.enabled === true;
        if (!autostart.supported) return res.status(400).json({ ...keyed('Not available on this install'), why: autostart.why || null });
        // A write that failed outright is an error, so the control goes back.
        if (!setStartAtLogin(on, loginMarker)) return res.status(500).json(keyed('Could not change the start-at-sign-in setting'));
        // The Windows shortcut is written by a spawned PowerShell, so the file
        // may not exist yet; report what was ASKED for and let the panel's next
        // status read report what is actually there. Claiming success from a
        // process that has not finished is how a toggle lies.
        res.json({ requested: on, startAtLogin: startsAtLogin() });
    });
    protectedRouter.post('/api/desktop/window-mode', (req, res) => {
        const mode = String(req.body?.mode || '');
        if (!['window', 'maximized', 'fullscreen'].includes(mode)) return res.status(400).json(apiError('Unknown window mode'));
        setSetting('desktop_window_mode', mode);
        res.json({ windowMode: mode });
    });
    protectedRouter.post('/api/desktop/autostart-window', (req, res) => {
        const mode = String(req.body?.mode || '');
        if (!['show', 'hidden'].includes(mode)) return res.status(400).json(apiError('Unknown autostart window mode'));
        setSetting('desktop_autostart_window', mode);
        res.json({ autostartWindow: mode });
    });
    protectedRouter.post('/api/desktop/open-data-dir', (req, res) => {
        // The one shell command this app runs on request, and it takes no input
        // from the request: the argument is the directory this process was
        // started against, nothing the caller chose.
        res.json({ ok: openFolder(dataDir), dataDir });
    });
    protectedRouter.post('/api/desktop/restore-library', async (req, res) => {
        // Write the pointer back to where the launcher last saw the library.
        // Like open-data-dir, this takes no input from the request: the path
        // was recorded at launch, and a caller who could name an arbitrary
        // directory here would be writing files anywhere the server can.
        if (!libraryFallback) {
            return res.status(400).json(keyed('This launch did not record a library to restore'));
        }
        if (!existsSync(libraryFallback.lastDir)) {
            return res.status(400).json(keyed('That folder is not there right now'));
        }
        try {
            // Lazily, like the autostart plan above: the Docker image ships
            // `server`, `dist` and `public` and nothing else, and this module
            // is imported by the server on every deployment.
            const { libraryPointerFile } = await import('../desktop/lib.js');
            writeFileSync(libraryFallback.pointerPath, libraryPointerFile(libraryFallback.lastDir), 'utf8');
        } catch (e) {
            return res.status(500).json(errorBody(e));
        }
        // Takes effect on the next launch: the launcher reads the pointer
        // before it starts the server, and this one already opened its
        // library. The card tells the reader to quit and start again.
        res.json({ ok: true, lastDir: libraryFallback.lastDir, pointerPath: libraryFallback.pointerPath });
    });

    return { publicRouter: pub, protectedRouter, status, stop, state, tick, windowOpened };
}

/** What a non-desktop server answers, so the client has one shape to read. */
export const NOT_DESKTOP = Object.freeze({ desktop: false });
