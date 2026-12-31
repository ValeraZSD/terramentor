// The desktop app's lifecycle: makes a browser-served app behave like a program
// that can be closed.
//
// The running page HEARTBEATS. Once a window has been seen and none has pinged
// for `IDLE_MS`, the process shuts itself down cleanly. The rule uses
// wall-clock time, not "the window I spawned exited": the spawned Chromium may
// hand off and exit at once, and a phone on Tailscale is a window too. "Keep
// running in the background" turns it off.
//
// The status endpoint is also the launcher's SINGLE-INSTANCE probe, so it
// answers above the auth gate and with as little as it can: every device on the
// tailnet can read it with one unauthenticated GET. It must not name the
// account or the database file; `libraryId` is a hash. The settings panel reads
// `/api/desktop/info` behind the gate.
//
// Nothing is mounted unless the launcher set TERRAMENTOR_DESKTOP=1.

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

/*
 * Where the launcher was started from, which an autostart entry has to name. Set
 * by desktop/launcher.js; absent elsewhere, and then the app reports it cannot
 * start at login.
 *
 * `desktop/lib.js` is imported LAZILY: the Docker image ships only `server`,
 * `dist` and `public`, and this module is imported on every deployment.
 */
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

/**
 * Whether the launcher started this process. Declared early because the
 * autostart memo below reads it while this module is still evaluating.
 */
export const isDesktop = () => process.env.TERRAMENTOR_DESKTOP === '1';

/**
 * What the launcher recorded when it fell back to the default library folder with no pointer
 * to honour (`TERRAMENTOR_LIBRARY_FALLBACK`). Pure; read once by createApp (server/app.js) so
 * the gate can inject it.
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
 * packaged Windows only). The icon is the app's presence, so closing the last window
 * leaves it running.
 * Without one, the server stops unless `desktop_keep_running` is set.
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

/**
 * Whether this install currently starts itself at sign-in: the presence of the
 * one file, read each time because the person may have deleted it by hand.
 */
const startsAtLogin = () => !!(autostart.supported && existsSync(autostart.path));

/** "Start when I sign in" as the settings page shows it: whether this install
 *  can, and whether it does. It is that file, not a stored setting. */
export const loginItemState = () => ({ supported: autostart.supported === true, on: startsAtLogin() });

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

/**
 * How long every window may go silent before the process stops itself. The page
 * pings every 10s (PING_MS in src/hooks/useDesktop.ts), but a minimised or
 * covered window's timers wake about once a minute, so the limit must outlast
 * that with room to spare. A late stop costs a minute of idle process; an early
 * one loses a session.
 */
export const IDLE_MS = 90_000;
/** After an explicit goodbye the check runs sooner — a reload sends a goodbye
 *  and a new ping within a second, a real close sends only the goodbye. */
export const BYE_GRACE_MS = 6_000;
/**
 * How long a server nobody has connected to waits for its first window. Its own
 * number, not the idle limit.
 */
export const FIRST_WINDOW_MS = 180_000;
/** How long a window that came in through its launch proof has to show a page
 *  of the build on disk before the window watch logs that it did not. */
export const WINDOW_WATCH_MS = 60_000;
/** In the browser profile: the build whose page last started there. The
 *  launcher clears the profile's saved pages when it names another build, or
 *  is missing (desktop/lib.js clearStaleWindowContent). */
export const WINDOW_MARKER = 'window-build.txt';

/**
 * Decide whether an idle desktop server should stop. Pure in the clock and ping
 * history so the gate can walk every state. `startedAt` lets a server that never
 * connected (window closed before the page loaded) still stop.
 *
 * `heldUntil` is server/signInHold.js: while a sign-in has the window on the
 * provider's site the page sends nothing, and its goodbye is not a close.
 */
export function shouldShutDown({ now, startedAt, lastPing, everConnected, lastBye, keepRunning, heldUntil = 0 }) {
    if (keepRunning) return false;
    if (heldUntil > now) return false;
    if (!everConnected) {
        // No page ever loaded. Give the browser time to start, then conclude the
        // window never came. The first ping can be lost, so a sign-in may have
        // started: the page coming back from it gets the idle limit too.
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

/** The app's own window has come in to this process (its launch, or a ping with
 *  its cookie). The launcher asks after an update that left the window open (desktop/launcher.js). */
export const ownWindowSeen = () => windowSeen;
let windowSeen = false;

/**
 * Build the desktop lifecycle for one server process.
 *
 * `onShutdown` stops the process (index.js supplies it). `libraryFallback` is
 * what the launcher recorded about a lost pointer and `libraryEmpty` joins it
 * to a warning: an empty library is also a genuine first run, so neither half
 * alone may speak. `heldUntil`: see server/signInHold.js.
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
    // A tray icon keeps the app running; the stored preference answers when
    // there is none. ORed, so turning the icon off hands the decision back to
    // the setting.
    const keepRunning = () => trayHosted || getSetting('desktop_keep_running', 'false') === 'true';
    // What a login item does when it fires: open a window, or come up quietly
    // behind the tray icon. Read by the LAUNCHER, and honoured only where there is
    // a tray icon (desktop/lib.js `shouldOpenWindow`).
    const autostartWindow = () => {
        const v = getSetting('desktop_autostart_window', 'hidden');
        return v === 'show' || v === 'hidden' ? v : 'hidden';
    };
    // Read by the LAUNCHER before it opens a window, the only moment the flag
    // can be given to Chromium. An unrecognised value reads as the default
    // `maximized` (desktop/lib.js DEFAULT_WINDOW_MODE).
    const windowMode = () => {
        const v = getSetting('desktop_window_mode', 'maximized');
        return ['window', 'maximized', 'fullscreen'].includes(v) ? v : 'maximized';
    };

    /**
     * What the launcher's probe needs, and nothing else.
     *
     * PUBLIC (above the auth gate): the launcher has no session and the quit
     * screen polls while shutting down. Each field is here because something
     * decides with it BEFORE a session exists; the rest is in
     * `/api/desktop/info`.
     *
     * - `libraryId`: is this the library I am about to open? A hash: `dataDir`
     *   would name the account and the path of an unencrypted database to
     *   anything that can reach the port.
     * - `windowMode`, `autostartWindow`, `trayHosted`: read before a window
     *   exists. The first two are Chromium launch flags; the third decides
     *   whether a sign-in run may stay hidden.
     * - `proof`, only when the request carried a `nonce`: the answer to the
     *   launcher's challenge (server/instanceKey.js). Anyone on the machine can
     *   compute `libraryId`, so alone it says what a server CLAIMS; the proof
     *   shows it holds this library's key. Its port is read off the socket, so a
     *   relay on another port cannot pass our answer off as its own.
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
        return { ...answer, ...proofFor(req, instanceKey) };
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
        // Two separate facts, and `trayHosted` (in the probe) is the other:
        // whether the app stays up without a window, and WHY. A switch for
        // something the tray icon already decides does nothing.
        keepRunning: keepRunning(),
        // `canStartAtLogin` is separate from `startAtLogin`: "no" and "not
        // possible here" are different answers the panel draws differently.
        canStartAtLogin: autostart.supported === true,
        startAtLogin: startsAtLogin(),
        clients: state.clients.size,
        platform: process.platform,
        // Only when both halves agree: `libraryFallback` alone would warn
        // someone who rebuilt in the default folder on purpose, `libraryEmpty`
        // alone would warn every first run. Together: this launch fell back to
        // an empty default folder and last time the library was elsewhere.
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

    // The window watch. A window can open on a page that never starts the app (a
    // stale shell held by the service worker) while the server is healthy. Every
    // window comes in through its launch proof (server/app.js calls
    // windowOpened), which removes the profile's marker. When the window's page
    // pings with the build on disk, the marker names that build again; if none
    // has in WINDOW_WATCH_MS, this logs it and the next launcher clears the
    // profile's saved pages.
    // Only the window's own pings count (fromWindow: its cookie), and not from a
    // page already there when it opened: a second window shares the first one's
    // cookie.
    windowSeen = false;
    const watch = { openedAt: 0, started: false, warned: false, lastBuild: null, before: new Set() };
    const marker = profileDir ? join(profileDir, WINDOW_MARKER) : null;
    const secondsSince = (t) => Math.round((t - watch.openedAt) / 1000);
    function windowOpened() {
        windowSeen = true;
        Object.assign(watch, { openedAt: now(), started: false, warned: false, lastBuild: null, before: new Set(state.clients.keys()) });
        if (marker) {
            try { rmSync(marker, { force: true }); } catch { /* the launcher reads it as missing or stale either way */ }
        }
    }
    function pagePinged(clientId, build) {
        if (watch.before.has(clientId)) return;
        if (build) watch.lastBuild = build;
        const current = buildId();
        if (watch.started || !current || build !== current) return;
        watch.started = true;
        // Never opened by this run: the window an update was asked in, which
        // stays up and loads the new build itself.
        console.log(watch.openedAt
            ? `[window] The window started build ${current}, ${secondsSince(now())} s after it opened`
            : `[window] The window that stayed open started build ${current}`);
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

    // Two routers: the launcher's probe (no session) and the heartbeat must
    // answer while the app is locked, or a lock screen left open would count as
    // "every window closed".
    const pub = Router();
    pub.get('/api/desktop/status', (req, res) => res.json(probeStatus(req)));
    // The heartbeat stays public with no gate of its own: the locked screen is
    // a window. It answers `{ok:true}` only and cannot stop the app: `bye`
    // stamps `lastBye` only once the last client is gone. Someone on the
    // tailnet can at most keep an idle instance alive, which
    // `desktop_keep_running` offers anyway.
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
            // The page's own build id (its <meta name="build-id">).
            const build = typeof req.body?.build === 'string' && /^[0-9a-f]{6,64}$/i.test(req.body.build) ? req.body.build : null;
            let mine = false;
            try { mine = fromWindow(req); } catch { /* the heartbeat itself must still answer */ }
            if (mine) { windowSeen = true; pagePinged(id, build); }
        }
        res.json({ ok: true });
    });
    // A file the launcher was asked to open (server/openedFiles.js). Public
    // (the launcher has no session) but answered only to a proof made under
    // this library's key, over the path, the arrival port and a nonce not seen
    // before. Its caller is a program, so refusals are plain sentences.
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
    // The whole picture, for the settings panel and the lost-library card. Mounted below
    // `requireAuth` in createApp (server/app.js), unlike the probe.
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
        // may not exist yet: report what was ASKED for and let the next status
        // read report what is there.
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

/** The answer to a challenge that came with the question (server/instanceKey.js), for a server that holds the key. */
export function proofFor(req, key) {
    const nonce = req?.query?.nonce;
    return key && validNonce(nonce) && req.socket?.localPort ? { proof: instanceProof(key, nonce, req.socket.localPort) } : {};
}

/** What a non-desktop server answers, so the client has one shape to read. */
export const NOT_DESKTOP = Object.freeze({ desktop: false });
