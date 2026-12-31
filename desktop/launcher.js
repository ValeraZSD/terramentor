#!/usr/bin/env node
// The desktop entry point: starts the server, opens a window on it, and keeps the library in the
// platform's per-user data folder.
// DATA_DIR is set in this process before the server is imported, because the server reads it at
// import time.
// The server stops itself when every window has closed (server/desktop.js).
// Flags: --data-dir <dir>, --port <n>, --no-window, --check (start, verify, quit), --autostart (run
// came from the login item; the stored preference decides the window), --open <file> or a bare
// .studyvault argument (shown in the window, ready to add).

import { existsSync, appendFileSync, writeFileSync, readFileSync, copyFileSync, linkSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import {
    APP_NAME, DEFAULT_PORT, PORT_ATTEMPTS, chooseDataDir, findBrowser, browserCommand,
    defaultBrowserCommand, findRunningInstance, isOurInstance, portRange, launcherLogFile, startMenuShortcutScript,
    startMenuShortcutAction, START_MENU_FOLDER,
    DEFAULT_WINDOW_MODE, launchCommand, launchTargetEnv, shouldOpenWindow, DEFAULT_AUTOSTART_WINDOW, LIBRARY_POINTER,
    LAST_LIBRARY, libraryFallbackNotice, userDataDir, relaunchCommand, launcherInstanceKey,
    whenStarted, START_LOCK, settleStart, beatStartLock, markStartLockUp, releaseStartLock, writeLaunchPage,
    clearStaleWindowContent,
    profileFree,
    removeAsides,
    openRequest, registerOpenFile, openFileUrl, installedBySetup, uninstallVersionUpdate, UNINSTALL_KEY,
    windowReadyCommand,
} from './lib.js';
import { startFailure } from './updateCore.js';
import { libraryId, resolveDataPaths } from '../server/paths.js';
import { INSTANCE_KEY_FILE, OWNER_PROOF_HEADER, OWNER_PROOF_TTL_S, newNonce, ownerProof, provesInstance } from '../server/instanceKey.js';
import { appPlacement } from '../server/appPlacement.js';
import { bootMark } from '../server/bootTimes.js';
import { buildId as buildIdOf } from '../server/buildId.js';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '..');
const packaged = existsSync(join(appRoot, 'build.json'));
/** On macOS, whether this bundle runs from somewhere it can stay (server/appPlacement.js). */
const placement = packaged ? appPlacement({ appRoot }) : null;
/** Where an update is staged and swapped (desktop/updater.js). */
const updateDir = join(appRoot, '.update');

// Everything this process creates (log, library, vault, snapshots) is owner-only. Set
// here as well as in server/index.js because the log is written before the server is
// imported. Windows uses ACLs instead, and the per-user data folder is already closed
// to other accounts.
if (process.platform !== 'win32') process.umask(0o077);
// In production the server answers a failed request with a fixed sentence and
// logs the details (server/clientError.js). A developer's own NODE_ENV is kept.
process.env.NODE_ENV ||= 'production';

/** Whether the updater that wrote `.update/updater.pid` is still at work: its
 *  process answers (EPERM means it exists under another account, which still
 *  counts), and the file is younger than any update takes (the updater waits
 *  up to 30 minutes for a start on a large library), so a pid the system
 *  has since given to something else does not keep a dead swap "in progress". */
function updaterRunning(now = Date.now()) {
    let pid = 0, started = 0;
    try { [pid, started] = readFileSync(join(updateDir, 'updater.pid'), 'utf8').trim().split(/\s+/).map(Number); } catch { return false; }
    if (!pid || !(now - started < 60 * 60_000)) return false;
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const has = (name) => argv.includes(name);
const wantWindow = !has('--no-window') && !has('--check');
const checkOnly = has('--check');
const autostart = has('--autostart');
/* Set by the Windows tray host (desktop/wrappers/Launcher.cs), which is the
 * only thing that can hold this app without a window on screen. */
const trayHosted = process.env.TERRAMENTOR_TRAY === '1';
/*
 * A course file to show in the window, resolved against TERRAMENTOR_CWD (the
 * wrappers chdir into the app folder first). Only a run that opens a window has
 * anywhere to show it.
 */
const opening = (() => {
    const asked = wantWindow ? openRequest(argv) : null;
    return asked ? resolve(process.env.TERRAMENTOR_CWD || process.cwd(), asked) : null;
})();
delete process.env.TERRAMENTOR_CWD;
/** Whether the Windows installer put this copy in place (desktop/installer/). */
const installed = packaged && process.platform === 'win32' && installedBySetup(appRoot);

const chosen = chooseDataDir({
    argDataDir: flag('--data-dir'),
    envDataDir: process.env.DATA_DIR,
    appRoot,
    packaged,
    platform: process.platform,
    env: process.env,
});
if (chosen.dir) process.env.DATA_DIR = chosen.dir;
process.env.TERRAMENTOR_DESKTOP = '1';

/*
 * The library's instance key (server/instanceKey.js): a server on one of our
 * ports must prove it holds it before a window opens on it, and the updater
 * checks the new version with it. Read from the folder the server will resolve
 * as its data directory. launcherInstanceKey makes nothing when a pointer names
 * a missing folder (see there).
 */
const keyDir = resolveDataPaths({ env: process.env }).dataDir;
const instanceKey = launcherInstanceKey(chosen);
/** Held while this launch starts the server (desktop/lib.js `settleStart`). */
const startLockFile = join(keyDir, START_LOCK);
let startLockToken = null;

// A login item is a command line, and only this file knows the one that works for
// this copy. The server is told it through the environment; without it the server
// reports it cannot start at sign-in. launchCommand (lib.js) says why the library
// is named explicitly.
const launch = launchCommand({
    platform: process.platform,
    packaged,
    appRoot,
    execPath: process.execPath,
    scriptPath: fileURLToPath(import.meta.url),
    dataDir: chosen.dir,
});
// …except from a translocated copy, which the app asks to be moved (lib.js).
for (const name of ['TERRAMENTOR_LAUNCH_TARGET', 'TERRAMENTOR_LAUNCH_ARGS']) delete process.env[name];
Object.assign(process.env, launchTargetEnv(launch, placement));
process.env.TERRAMENTOR_LAUNCH_DIR = appRoot;
{
    const ico = join(appRoot, `${APP_NAME}.ico`);
    if (existsSync(ico)) process.env.TERRAMENTOR_LAUNCH_ICON = ico;
}
process.env.PORT_FALLBACK = '1';
if (flag('--port')) process.env.PORT = flag('--port');
const startPort = Number(process.env.PORT) || DEFAULT_PORT;

// Console and file, always both: a packaged launch has no console. Set up before
// the server is imported so its startup lines land in the file too.
let logFile = null;
try { logFile = launcherLogFile(chosen, appRoot); } catch { /* unwritable: console only */ }
const stamp = () => new Date().toISOString();
for (const level of ['log', 'warn', 'error']) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
        original(...args);
        if (!logFile) return;
        const line = args.map((a) => (a instanceof Error ? (a.stack || a.message) : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
        try { appendFileSync(logFile, `${stamp()} [${level}] ${line}\n`); } catch { /* disk full: keep running */ }
    };
}

console.log(`${APP_NAME} desktop launcher — ${packaged ? 'packaged copy' : 'checkout'} at ${appRoot}`);
console.log(`Data directory: ${chosen.dir || '(historical layout under server/)'} [${chosen.why}]`);
/*
 * Name the pointer file that was looked for and not found: a first run and a
 * library not picked up look identical in a log otherwise.
 */
if (chosen.why === 'user') console.log(`No library pointer at ${join(chosen.dir, LIBRARY_POINTER)} — using this folder.`);
if (placement?.problem === 'translocated') {
    console.log(`macOS is running this copy from a temporary read-only location (${placement.bundle}); `
        + 'move Terramentor into Applications to update it and start it at sign-in.');
} else if (placement?.problem === 'read-only') {
    console.log(`This copy (${placement.bundle}) is in a folder this account cannot write to, so it cannot update itself.`);
}

/*
 * The launcher's memory of where the library was, kept in the per-user folder
 * on packaged launches resolved through the pointer machinery. It never decides
 * anything; it only makes the fallback loud: read last launch's answer, record
 * this one, warn when they differ. A first run has no note, and a deliberately
 * deleted pointer warns at most once. --data-dir/DATA_DIR and the portable
 * data/ folder are explicit choices and stay out.
 */
if (packaged && (chosen.why === 'user' || chosen.why === 'pointer')) {
    const perUser = chosen.why === 'user'
        ? chosen.dir
        : userDataDir({ platform: process.platform, env: process.env });
    const lastFile = join(perUser, LAST_LIBRARY);
    let lastLibrary = null;
    try { lastLibrary = readFileSync(lastFile, 'utf8'); } catch { /* first run, or unreadable */ }
    const notice = libraryFallbackNotice({ why: chosen.why, dir: chosen.dir, lastLibrary });
    try { writeFileSync(lastFile, `${chosen.dir}\n`); } catch { /* cosmetic; the warning just cannot fire next time */ }
    if (notice) {
        // This one names the recovery: the path the library was last served
        // from and the file to write to get back to it.
        console.log(notice.lastDirExists
            ? `Your library was last at ${notice.lastDir} — no pointer names it any more, so this run opened an empty one. `
                + `To restore it, write that path as one line into ${notice.pointerPath} and start the app again (or press Restore in the app).`
            : `Your library was last at ${notice.lastDir}, which is not reachable right now — this run opened an empty one instead. `
                + 'If it is on a drive that is not plugged in, plug it in and start the app again.');
        // The server joins this with 'the library here is empty' and puts it on
        // screen.
        process.env.TERRAMENTOR_LIBRARY_FALLBACK = JSON.stringify({
            lastDir: notice.lastDir,
            pointerPath: notice.pointerPath,
        });
    }
}

/*
 * A fatal the person must SEE: this process may have no console or window. The
 * tray host turns the TERRAMENTOR_FATAL line into a message box. A missing
 * library's stop opens no log (launcherLogFile), so it reaches only the console
 * and this box.
 */
function fatal(message, code = 2) {
    // A version on trial after an update does not show the tray box: it would
    // keep the tray process alive and the updater would wait out its whole
    // limit. It leaves the reason in start-failed.txt for the updater instead.
    if (packaged && existsSync(join(updateDir, 'swap.json')) && updaterRunning()) {
        console.error(message);
        try { writeFileSync(join(updateDir, 'start-failed.txt'), String(message)); } catch { /* the exit still ends the trial */ }
        process.exit(code);
    }
    // Twice, to two places. The marked line goes to STDOUT, which the tray host
    // reads, as a SINGLE line: that pipe is line-based, so a real newline would
    // drop the rest.
    console.error(message);
    console.log(`TERRAMENTOR_FATAL ${String(message).replace(/\r?\n/g, '\\n')}`);
    process.exit(code);
}

// A pointer, or a pinned --data-dir that was the last-opened library, can name a
// folder that is not there. Falling back or making it would open an EMPTY library
// beside the real one.
if (chosen.missing) {
    fatal(
        `Your library is set to "${chosen.dir}", and that folder is not there.\n\n`
        + 'If it is on a drive that is not plugged in, plug it in and start the app again.'
        + (chosen.pointer
            ? `\n\nTo go back to the default location instead, delete this file:\n${chosen.pointer}`
            // A start the person makes (no --data-dir) finds the library where
            // it is now and rewrites the login item.
            : '\n\nIf you moved or removed it on purpose, start Terramentor yourself once from the Start menu or its folder: that start opens the library where it is now.'),
        4,
    );
}

if (!existsSync(join(appRoot, 'dist', 'index.html'))) {
    fatal('No built app found (dist/index.html is missing). Run `npm run build` first, or use a packaged copy.');
}

/* The app's own browser profile: every window of this library opens on it,
 * whichever launch opened it. */
const profileDir = join(chosen.dir || join(appRoot, 'server'), 'browser-profile');
// For the server's window watch, which marks the profile once a page of the
// build on disk has started in it (server/desktop.js).
process.env.TERRAMENTOR_BROWSER_PROFILE = profileDir;
/* What quitting closes. Armed by the launcher that RUNS the server (main,
 * below), never by a transient open. */
let appProfile = null;
/** This run leaves for an update and its window waits on the page that shows
 *  it (src/utils/updateMoment.ts): the next version finds it open. */
let windowStays = false;
/** Given to the next version's launcher: a window is already waiting for it. */
const WINDOW_STAYS_FLAG = '--window-stays';
/** How long that window gets to speak up. Its page does so as soon as a server
 *  answers it again (pingNow); past this it is taken for gone or stuck. */
const WINDOW_STAYS_MS = 15_000;
/** The window's saved pages this start set aside (lib.js clearStaleWindowContent). */
let staleAsides = [];
/**
 * Drop the profile's saved pages unless a page of this build already started
 * there, so a stale service worker or cache cannot hold the window blank.
 * Never while a browser runs on the profile. The build id is read from the
 * file, as the server reads it.
 */
function clearSavedPages() {
    try {
        const { cleared, why, asides } = clearStaleWindowContent({ profileDir, build: buildIdOf(join(appRoot, 'dist', 'index.html')) });
        staleAsides = asides || [];
        if (cleared.length) console.log(`Cleared the window's saved pages (${cleared.join(', ')}): ${why}`);
        else if (why === 'in use') console.log('Left the window\'s saved pages: a browser is still running on its profile');
    } catch (e) {
        console.warn(`Could not check the window's saved pages: ${e?.message || e}`);
    }
}
/** Delete what was set aside, a little after the window opened, so it does not
 *  compete with the window's first page for the disk. */
function sweepAsidesSoon() {
    if (staleAsides.length) setTimeout(() => { removeAsides(staleAsides); }, 10_000).unref();
}

/** Resolves once the start has been answered (and any fallback started), so a
 *  transient launch can wait for it before it exits. */
function openWindow(appUrl, windowMode = DEFAULT_WINDOW_MODE) {
    // The window proves it belongs to this library's owner (server/auth.js):
    // it opens on a one-time page in the profile folder, never on a command
    // line other accounts can read (lib.js writeLaunchPage). Without a key it
    // opens the plain address, where the app says how to get in.
    const launchPage = writeLaunchPage({ appUrl, key: instanceKey, profileDir });
    if (launchPage) forgetLaunchPage(launchPage.page);
    const url = launchPage?.address || appUrl;
    const browser = findBrowser();
    if (!browser) return openDefault(launchPage?.address || appUrl);
    return armWindowStep(windowMode).then(() => new Promise((done) => {
        // On macOS this is `open -n -a <browser>.app --args …` (lib.js
        // browserCommand), so the browser is an application macOS launched
        // rather than a child of this process.
        const { cmd, args, byExit } = browserCommand(browser, url, profileDir, windowMode);
        // A Flatpak browser is granted this folder by path, and Flatpak skips a
        // path that does not exist yet (the first start).
        try { mkdirSync(profileDir, { recursive: true }); } catch { /* the browser makes it, or says why */ }
        // No windowsHide: it puts SW_HIDE in the child's STARTUPINFO, and
        // Chromium honours that for its first window, leaving the app window
        // hidden. The flag belongs on console spawns only.
        const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
        whenStarted(child, {
            started: () => { console.log(`Opened app window with ${browser}`); done(); },
            failed: (e) => {
                console.warn(`Could not start ${browser}: ${e.message}; opening the default browser instead`);
                openDefault(launchPage?.address || appUrl).then(done);
            },
            // Quitting stops a window still starting; no other browser then.
            stopped: (e) => { console.log(`The window starting in ${browser} was stopped (${e.signal}); no other browser is opened`); done(); },
        }, { byExit });
        // No kill is armed here: a transient open exits at once, and a kill
        // would close every window of the app (one shared profile).
        child.unref();
    }));
}

/*
 * Windows, packaged only (lib.js windowReadyCommand): the compiled launcher
 * waits for the new window, maximises it if the browser left it small, and
 * raises it unless this is a sign-in start. It starts BEFORE the browser and
 * says 'armed' once it has noted the open windows; otherwise a window of an
 * already-running browser would be counted as old. Waits at most ARM_WAIT_MS
 * for the word, then runs detached.
 */
const ARM_WAIT_MS = 1500;
function armWindowStep(windowMode) {
    const step = windowReadyCommand({ launch, profileDir, windowMode, raise: !autostart });
    if (!step) return Promise.resolve();
    return new Promise((armed) => {
        let child = null;
        const go = () => {
            clearTimeout(bound);
            // Our end of the pipe only; the step writes to it once.
            try { child?.stdout?.destroy(); } catch { /* closed already */ }
            armed();
        };
        const bound = setTimeout(go, ARM_WAIT_MS);
        try {
            child = spawn(step.cmd, step.args, { detached: true, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
            child.once('error', go);
            child.once('exit', go);
            child.stdout?.on('error', () => { /* the step was stopped; the window opens anyway */ });
            child.stdout?.once('data', go);
            child.unref();
        } catch { go(); }
    });
}

/*
 * Quit ends the process; this ends the app's windows: the one this run opened
 * and any a later launch opened on it.
 * The page cannot close itself (src/components/DesktopQuitScreen.tsx): Chromium
 * refuses once the window has session history, and every route change is a
 * pushState. So the serving process closes it on the way out.
 * By PROFILE, not by the spawned pid: Edge re-launches itself, so the holder is
 * a process this launcher never saw. The profile directory is in the browser's
 * command line and identifies this window's processes only. It also keeps this
 * away from the default-browser fallback, the person's own browser.
 * Forcibly: a polite taskkill /T leaves the window standing. The profile is the
 * app's own and the next launch opens a URL, so there is no session to lose.
 */
process.on('exit', () => { if (!windowStays) closeWindows(); });
function closeWindows() {
    if (!appProfile) return;
    try {
        let r;
        if (process.platform === 'win32') {
            // The profile path reaches PowerShell through the ENVIRONMENT, never
            // the command text: a single-quoted PowerShell string also ends at
            // the curly quotes U+2018–U+201B, so a name like O’Brien could end it
            // and run the rest as code.
            const holders = `Get-CimInstance Win32_Process -Filter "Name='msedge.exe' or Name='chrome.exe' or Name='brave.exe' or Name='vivaldi.exe'"`
                + ' | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:TERRAMENTOR_APP_PROFILE) }';
            r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
                // A browser's helpers exit with its main process, so a stop that
                // finds its process gone is a close; one still running is a failure.
                `$failed = $false; ${holders} | ForEach-Object { $id = $_.ProcessId; try { Stop-Process -Id $id -Force -ErrorAction Stop } catch { if (Get-Process -Id $id -ErrorAction SilentlyContinue) { $failed = $true } } }; if ($failed) { exit 1 }`,
            ], { stdio: 'ignore', windowsHide: true, timeout: 8000, env: { ...process.env, TERRAMENTOR_APP_PROFILE: appProfile } });
        } else {
            // pkill reads a pattern, and a library path may hold ( + [ and the like.
            // Its exit 1 is "nothing matched": no window was open.
            r = spawnSync('pkill', ['-f', appProfile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')], { stdio: 'ignore', timeout: 8000 });
            if (r.status === 1) r = null;
        }
        // A close that did not happen leaves a window on a stopped server, and
        // after an update a second window beside the new one: say so in the log.
        if (r && (r.error || r.status !== 0)) console.warn(`Could not close the app's windows: ${r.error?.message || `exit ${r.status}`}`);
    } catch { /* leaving anyway; the page's own screen says the app has stopped */ }
}

/** How a window opens, as the library's settings say. */
async function windowPreferences(url) {
    let status = null;
    try {
        status = await (await fetch(`${url}/api/desktop/status`, { signal: AbortSignal.timeout(10_000) })).json();
    } catch { /* a preference, not a requirement */ }
    return { windowMode: status?.windowMode || DEFAULT_WINDOW_MODE, autostartWindow: status?.autostartWindow || DEFAULT_AUTOSTART_WINDOW };
}

/*
 * A launch page is deleted once its proof has expired. A run that leaves sooner
 * leaves it to the next launch's sweep (lib.js sweepLaunchPages).
 */
function forgetLaunchPage(page) {
    setTimeout(() => { try { rmSync(page, { force: true }); } catch { /* gone already */ } }, OWNER_PROOF_TTL_S * 1000).unref();
}

/** `url` is an address or a launch page's path: the default browser opens either. */
function openDefault(url) {
    const { cmd, args, byExit = false } = defaultBrowserCommand(url);
    return new Promise((done) => {
        try {
            const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
            whenStarted(child, {
                started: () => { console.log(`Opened default browser at ${url}`); done(); },
                failed: () => { console.warn(`Could not open a browser. Open this address yourself: ${url}`); done(); },
            }, { byExit });
            child.unref();
        } catch {
            console.warn(`Could not open a browser. Open this address yourself: ${url}`);
            done();
        }
    });
}

// Done on first run, because the app is a folder with no installer. The marker records
// which copy the shortcut opens, so an update moves it (startMenuShortcutAction). A
// deleted shortcut is not made again.
function ensureStartMenuShortcut() {
    // An installed copy has the installer's entry, which its uninstaller removes.
    if (process.platform !== 'win32' || !packaged || !chosen.dir || installed) return;
    const marker = join(chosen.dir, 'start-menu-shortcut.created');
    const exe = join(appRoot, `${APP_NAME}.exe`);
    const cmd = join(appRoot, `${APP_NAME}.cmd`);
    const target = existsSync(exe) ? exe : existsSync(cmd) ? cmd : null;
    if (!target) return;
    let written = null;
    try { written = readFileSync(marker, 'utf8'); } catch { /* none yet */ }
    const lnk = process.env.APPDATA ? join(process.env.APPDATA, START_MENU_FOLDER, `${APP_NAME}.lnk`) : null;
    const action = startMenuShortcutAction({ marker: written, target, shortcutExists: lnk ? existsSync(lnk) : false });
    if (action === 'none') return;
    const icon = join(appRoot, `${APP_NAME}.ico`);
    const script = startMenuShortcutScript({ target, workingDir: appRoot, icon: existsSync(icon) ? icon : null });
    const scriptFile = join(chosen.dir, 'start-menu-shortcut.ps1');
    try {
        writeFileSync(scriptFile, script, 'utf8');
        const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile],
            { stdio: 'ignore', windowsHide: true });
        child.on('exit', (code) => {
            if (code === 0) {
                try { writeFileSync(marker, target); } catch { /* fine */ }
                console.log(action === 'update' ? 'Pointed the Start Menu shortcut at this copy' : 'Added a Start Menu shortcut');
            }
        });
        child.on('error', () => { /* no PowerShell: no shortcut, no problem */ });
    } catch { /* cosmetic */ }
}

// Brought up to date after each start, because a one-click update replaces the app
// without the installer. `reg` touches only one value under the current user, and an
// entry that is absent (a zip copy) is never made.
function refreshUninstallEntry() {
    if (!installed) return;
    let version;
    try { version = JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8')).version; } catch { return; }
    try {
        const query = spawn('reg.exe', ['query', UNINSTALL_KEY, '/v', 'DisplayVersion'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
        let out = '';
        query.stdout.on('data', (d) => { out += d; });
        query.on('error', () => { /* no reg.exe: the entry keeps its number */ });
        // 'close', not 'exit': a process can end before its output is read,
        // and an empty answer would leave the entry on the old version.
        query.on('close', (code) => {
            const update = uninstallVersionUpdate(code === 0 ? out : null, version);
            if (!update) return;
            const add = spawn(update.cmd, update.args, { stdio: 'ignore', windowsHide: true });
            add.on('error', () => { /* cosmetic */ });
            add.on('exit', (c) => { if (c === 0) console.log(`Windows' list of apps now names version ${version}`); });
        });
    } catch { /* cosmetic */ }
}

/** Where the window opens: on the file this launch was asked to open, once the
 *  server at `url` (listening on `port`) holds it, else the app's front page. */
async function windowAddress(url, port) {
    if (!opening) return url;
    const answer = await registerOpenFile({ url, port, key: instanceKey, path: opening });
    if (answer.token) {
        console.log(`Opening ${basename(opening)} in the window`);
        return openFileUrl(url, answer.token);
    }
    console.warn(`Could not open ${basename(opening)}: ${answer.error}`);
    return url;
}

// The server stages the next version (server/appUpdate.js) and never installs it.
// 'Restart to update' calls this, which starts desktop/updater.js detached and lets this
// process exit. The updater runs from `.update/runner/` (the runtime,
// the updater and the three modules it imports) because Windows refuses to rename a
// folder while a program inside it is open. `request.channels` are the release channels the copy follows.
function startUpdater(request) {
    const runner = join(updateDir, 'runner');
    rmSync(runner, { recursive: true, force: true });
    for (const d of ['desktop', 'server', 'runtime']) mkdirSync(join(runner, d), { recursive: true });
    const node = join(runner, 'runtime', basename(process.execPath));
    // A hard link where the disk allows: a fresh copy of the runtime is a new
    // file the antivirus scans before it runs. The swap still renames runtime/
    // away beneath a running link.
    try { linkSync(process.execPath, node); } catch { copyFileSync(process.execPath, node); }
    copyFileSync(join(here, 'updater.js'), join(runner, 'desktop', 'updater.js'));
    copyFileSync(join(here, 'updateCore.js'), join(runner, 'desktop', 'updateCore.js'));
    copyFileSync(join(appRoot, 'server', 'version.js'), join(runner, 'server', 'version.js'));
    // How the updater tells the new version from anything else on its ports.
    copyFileSync(join(appRoot, 'server', 'instanceKey.js'), join(runner, 'server', 'instanceKey.js'));
    writeFileSync(join(runner, 'package.json'), '{"type":"module"}\n');
    // The new version starts the way this one was started — the login-item
    // command line, plus the flags a person or a test gave this run.
    const kept = [];
    if (flag('--port')) kept.push('--port', flag('--port'));
    if (has('--no-window')) kept.push('--no-window');
    if (request?.windowStays) kept.push(WINDOW_STAYS_FLAG);
    const plan = {
        appRoot,
        waitPids: [process.pid, trayHosted ? process.ppid : null].filter(Boolean),
        // Never a batch file: Node will not spawn one without a shell
        // (lib.js relaunchCommand), so a .cmd login item becomes the bundled
        // Node on this script, which is all the .cmd does.
        relaunch: relaunchCommand(
            { target: launch.target, args: [...launch.args, ...kept] },
            { execPath: process.execPath, scriptPath: fileURLToPath(import.meta.url) },
        ),
        ports: portRange(startPort, PORT_ATTEMPTS),
        libraryId: chosen.dir ? libraryId(chosen.dir) : null,
        // The PATH of the key, never the key: the plan sits in the app's own
        // folder, which on a portable copy may be readable by anyone, while
        // the key file is the account's alone.
        instanceKeyFile: join(keyDir, INSTANCE_KEY_FILE),
        logFile: logFile ? join(dirname(logFile), 'updater.log') : null,
        timeoutMs: 120_000,
        // Where the new version says it is still starting, past that limit.
        startLockFile,
        // Which channels' releases it may install: the updater checks the
        // staged manifest's signed channel against these before moving anything.
        channels: request?.channels,
    };
    const planFile = join(runner, 'plan.json');
    writeFileSync(planFile, JSON.stringify(plan, null, 2));
    const child = spawn(node, [join(runner, 'desktop', 'updater.js'), planFile], {
        cwd: runner, detached: true, stdio: 'ignore', windowsHide: true,
    });
    child.unref();
    console.log(`Started the updater (pid ${child.pid}); this copy is closing so it can be replaced`);
}

/* A swap cut short — power lost, or the updater killed, between its first and
 * last rename — leaves a journal and no updater. Undo it before anything else
 * reads the app's files, so this start is the old version, whole. */
async function finishInterruptedSwap() {
    const journalFile = join(updateDir, 'swap.json');
    if (!existsSync(journalFile)) return;
    if (updaterRunning()) return;
    try {
        const core = await import('./updateCore.js');
        await core.undoSwap({ journal: JSON.parse(readFileSync(journalFile, 'utf8')), journalFile });
        console.warn('An update was interrupted while it replaced the app; the previous version was put back.');
    } catch (e) {
        console.error(`An update was interrupted and could not be undone: ${e.message}`);
    }
}

/* Did this start come while an update was moving the app's files
 * (updateCore.js `startsMidSwap`)? Then it may be half one version and half
 * the other, and it leaves the start to the updater, which opens the window. */
async function startedMidSwap() {
    // The updater's mark is for this start alone, not for whatever it starts in turn.
    const env = { ...process.env };
    delete process.env.TERRAMENTOR_UPDATER_START;
    if (!existsSync(join(updateDir, 'swap.json'))) return false;
    try {
        const core = await import('./updateCore.js');
        return core.startsMidSwap({ updateDir, startedAt: performance.timeOrigin, updaterAlive: () => updaterRunning(), env });
    } catch {
        // Its own module could not be read: the files are moving under it.
        return env.TERRAMENTOR_UPDATER_START !== '1' && updaterRunning();
    }
}

// --- main --------------------------------------------------------------------------
(async () => {
    // Not behind `packaged`: a swap moves build.json early. Both checks look
    // for the swap's journal, which no checkout has.
    await finishInterruptedSwap();
    if (await startedMidSwap()) {
        console.log('An update is replacing the app\'s files; it starts the new version and opens its window once they are in place');
        process.exit(0);
    }
    if (!checkOnly) {
        if (!instanceKey) console.warn(`Could not read or create ${join(keyDir, INSTANCE_KEY_FILE)}; not looking for a running copy`);
        const settled = await settleStart({
            lockFile: startLockFile,
            find: () => findRunningInstance({ ports: portRange(startPort, PORT_ATTEMPTS), dataDir: chosen.dir, key: instanceKey }),
            onWait: (lock) => console.log(`Another launch (pid ${lock.pid}) is starting ${APP_NAME} on this library; waiting for it instead of starting a second server`),
        });
        if (settled.token) {
            startLockToken = settled.token;
            beatStartLock(startLockFile, startLockToken);
            process.on('exit', () => releaseStartLock(startLockFile, startLockToken));
        }
        if (settled.stuck) {
            fatal(`Another launch is still starting ${APP_NAME} on this library and has not finished. `
                + 'Wait a minute and open it again.');
        }
        const running = settled.running;
        if (running) {
            // Its status carries both preferences; this process never reads the
            // database. Its `trayHosted` is the one that counts, since the icon
            // belongs to that process. When this launch waited for a start, that
            // start's window already answered the click. A file to open always
            // gets a window.
            const show = opening != null || (!settled.openedByHolder && shouldOpenWindow({
                wantWindow,
                autostart,
                autostartWindow: running.status?.autostartWindow || DEFAULT_AUTOSTART_WINDOW,
                trayHosted: running.status?.trayHosted === true,
            }));
            console.log(`${APP_NAME} is already running on port ${running.port}${show ? ' — opening a window there' : settled.openedByHolder ? ' — its start opened the window' : ''}`);
            // Waited for: whenStarted hears `spawn`/`error` on the next tick, and
            // on macOS the answer is `open`'s exit, later still. Exiting first
            // loses the default-browser fallback. Bounded so a go-between that
            // never answers cannot keep this run alive.
            if (show) {
                let bound;
                const address = await windowAddress(running.url, running.port);
                await Promise.race([openWindow(address, running.status?.windowMode), new Promise((r) => { bound = setTimeout(r, 15_000); })]);
                clearTimeout(bound);
            }
            // Ends by running out of work, not process.exit: on Windows an exit
            // while the probe's sockets are still closing trips a libuv
            // assertion (0xC0000409).
            process.exitCode = 0;
            return;
        }
        // This run will serve the app: before any window opens, and before
        // the server listens. Never in --check.
        clearSavedPages();
    }

    // 2. Start the server in THIS process; the import has side effects on
    //    purpose.
    // `server` is declared outside the try because the tray shutdown channel
    // reads it below.
    let ready, server;
    bootMark('launcher');
    try {
        server = await import(pathToFileURL(join(appRoot, 'server', 'index.js')).href);
        ready = await server.serverReady;
    } catch (e) {
        // A refusal the server wrote for the person (messageKey, text already in
        // the library's language) says what happened and what to do.
        fatal(e?.messageKey
            ? e.message
            : `The server failed to start.\n\n${e?.message || e}\n\nThe full log is in logs/app.log beside your library.`, 1);
    }
    console.log(`Serving at ${ready.url}`);

    // Only a packaged copy replaces itself; a checkout updates through git.
    if (packaged && !checkOnly && typeof server.setUpdateInstaller === 'function') {
        server.setUpdateInstaller((request) => {
            try {
                startUpdater(request);
            } catch (e) {
                // Nothing was moved and the app keeps running; the panel shows
                // this, with the version and the cause (updateCore startFailure).
                console.error(`Could not start the updater: ${e.message}`);
                try {
                    writeFileSync(join(updateDir, 'result.json'), JSON.stringify(startFailure(request, e)));
                } catch { /* the log line above stands */ }
                return;
            }
            windowStays = request?.windowStays === true;
            server.shutdownProcess('update');
        });
    }

    // Under the Windows tray host this process is a child whose stdin is a pipe
    // the icon holds open. Closing it is how Quit asks for a clean stop: Windows
    // has no SIGTERM for a child, and the HTTP quit endpoint stays behind the
    // password gate. If the icon's process dies, the pipe closes and the server
    // goes with it.
    if (trayHosted) {
        // Read the export FIRST and unconditionally. The build's second
        // self-check runs this file with TERRAMENTOR_TRAY=1 so a reference
        // error here is caught; folding `checkOnly` into the condition would
        // hide it.
        const stopServer = server.shutdownProcess;
        // Do not ARM it during --check: spawnSync closes stdin at once, which
        // would shut the server down before the check verified anything.
        if (typeof stopServer === 'function' && !checkOnly) {
            let stopping = false;
            const stop = () => {
                if (stopping) return;
                stopping = true;
                stopServer('the tray icon asked');
            };
            // `end`, `close` and `error` all mean the same thing; only the first
            // to arrive does anything.
            process.stdin.on('end', stop);
            process.stdin.on('close', stop);
            process.stdin.on('error', stop);
            process.stdin.resume();
        }
    }

    if (checkOnly) {
        // Prove the whole thing works end to end, then leave (the build script
        // and CI run this).
        try {
            // Past the status probe, this server asks every loopback caller to
            // prove it owns the library (server/auth.js); one fresh proof a request.
            const port = Number(new URL(ready.url).port);
            const owner = () => ({ [OWNER_PROOF_HEADER]: instanceKey ? ownerProof(instanceKey, port) : '' });
            const res = await fetch(`${ready.url}/api/version`, { headers: owner() });
            const v = await res.json();
            const nonce = newNonce();
            const status = await (await fetch(`${ready.url}/api/desktop/status?nonce=${nonce}`)).json();
            if (!v.version || status.app !== 'terramentor') throw new Error('unexpected answers');
            // The probe answers with an id, not the path (server/desktop.js), so ask
            // the question the launcher really asks.
            if (!isOurInstance(status, chosen.dir)) throw new Error('the server is not on the library we started');
            // …and the challenge every later launch sends, so a build that
            // cannot answer fails here.
            if (!provesInstance(status, { key: instanceKey, nonce, port })) {
                throw new Error('the server did not answer the instance challenge');
            }
            // …and the rule that keeps other accounts out: a loopback request
            // that proves nothing is refused for library data.
            const unproven = await fetch(`${ready.url}/api/version`);
            if (unproven.status !== 401) throw new Error(`a request without the owner proof was answered ${unproven.status}`);
            console.log(`Check OK: version ${v.version}, ${v.deployment} install, data at ${chosen.dir || 'the checkout layout'}`);
            const info = readFileSync(join(appRoot, 'package.json'), 'utf8');
            if (JSON.parse(info).version !== v.version) throw new Error('version mismatch');
            await fetch(`${ready.url}/api/desktop/quit`, { method: 'POST', headers: owner() });
        } catch (e) {
            console.error('Check FAILED:', e.message);
            process.exit(1);
        }
        return;
    }

    // 3. Open the window. How it opens is a stored preference, applied here
    //    because a page cannot maximise its own window.
    // appProfile is armed by every run that serves the app, window or not: a
    // windowless run serves later launches' windows, and if it left for an
    // update without closing them, the old window and the new version's would
    // both stay.
    appProfile = profileDir;
    let openedWindow = false;
    if (has(WINDOW_STAYS_FLAG)) {
        // The update was asked for in the app's own window, which is still up
        // and loads this version itself. One that says nothing is closed
        // before a new one opens, unless another launch has opened one since:
        // closing goes by profile and would take that one too.
        openedWindow = true;
        const until = Date.now() + WINDOW_STAYS_MS;
        const look = setInterval(async () => {
            const seen = server.ownWindowSeen();
            if (!seen && Date.now() < until) return;
            clearInterval(look);
            if (seen) { console.log('A window is open on this version; no other is opened'); return; }
            console.log('The window the update was asked in did not come back; opening another');
            closeWindows();
            await profileFree(profileDir);
            clearSavedPages();
            openWindow(await windowAddress(ready.url, ready.port), (await windowPreferences(ready.url)).windowMode);
            sweepAsidesSoon();
        }, 500);
    } else if (wantWindow) {
        const { windowMode: mode, autostartWindow } = await windowPreferences(ready.url);
        if (opening != null || shouldOpenWindow({ wantWindow, autostart, autostartWindow, trayHosted })) {
            // The bound port itself: a URL drops 80 and 443, and a file's proof
            // is made for the port the server checks it on.
            openWindow(await windowAddress(ready.url, ready.port), mode);
            openedWindow = true;
        } else {
            // The tray host watches this stream for this line and says, once and
            // quietly, where the app went.
            console.log('TERRAMENTOR_TRAY_HINT background');
        }
    }
    // Launches that waited for this start may go now; they open a window
    // only if this one did not.
    markStartLockUp(startLockFile, startLockToken, { window: openedWindow });
    ensureStartMenuShortcut();
    refreshUninstallEntry();
    sweepAsidesSoon();
})();
