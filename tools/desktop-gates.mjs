#!/usr/bin/env node
/**
 * Desktop build guards: where the data goes, how the launcher decides, when the
 * server stops itself, and that the packaging pieces are all there.
 *
 * Every decision the launcher makes is a function in desktop/lib.js or
 * server/paths.js with its inputs injectable, so this suite walks each one
 * across all three platforms from whichever machine runs it. The lifecycle
 * router is mounted on a real Express app on an ephemeral port and driven with
 * fetch — no model, no database, no window.
 *
 *   node tools/desktop-gates.mjs
 *   node tools/desktop-gates.mjs --base <sha>   (the macOS bundle's executable
 *                                               taken from that commit instead)
 */
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, delimiter } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import express from 'express';
import { resolveDataPaths, userDataDir, DATA_FOLDER_NAME, libraryId } from '../server/paths.js';
import { createDesktop, shouldShutDown, openFolderCommand, IDLE_MS, BYE_GRACE_MS, NOT_DESKTOP, libraryFallbackFromEnv } from '../server/desktop.js';
import {
    chooseDataDir, readLibraryPointer, libraryPointerFile, LIBRARY_POINTER, LAST_LIBRARY,
    libraryFallbackNotice,
    browserCandidates, findBrowser, browserArgs, defaultBrowserCommand,
    isOurInstance, findRunningInstance, portRange, prepareLogFile, startMenuShortcutScript, startMenuShortcutAction, LOG_MAX_BYTES, whichOnPath,
    autostartPlan, WINDOW_MODES, DEFAULT_WINDOW_MODE, WINDOW_SIZE, launchCommand, shouldOpenWindow, AUTOSTART_WINDOW_MODES, windowsArg, relaunchCommand,
} from '../desktop/lib.js';
import * as desktopLib from '../desktop/lib.js';
// Looked up rather than imported by name, so the red run on the old code
// reports the missing decision as failed assertions instead of a load error.
const launcherInstanceKey = desktopLib.launcherInstanceKey
    ?? ((chosen) => loadInstanceKey(resolveDataPaths({ env: { DATA_DIR: chosen.dir } }).dataDir));
// The same for the launcher's log file: the old launcher prepared its log in
// the chosen folder before it stopped on a missing library.
const launcherLogFile = desktopLib.launcherLogFile
    ?? ((chosen, appRoot) => prepareLogFile(chosen.dir || join(appRoot, 'server')));
import { INSTANCE_KEY_FILE, instanceProof, loadInstanceKey, newNonce, provesInstance, readInstanceKeyFile, validNonce } from '../server/instanceKey.js';
import { buildIco, buildIcns, readIcoTable, ICO_SIZES } from './lib/icons.mjs';
import { runtimeSources, RUNTIME_DIRS, RUNTIME_DATA } from './lib/runtimeSources.mjs';
import { readmeForPlatform, PLATFORMS, PLATFORM_OF, LABEL } from './lib/readmeForPlatform.mjs';
import { deployment, readBuildInfo, updateCommand } from '../server/version.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`);
};
const ok = (name, cond, detail = '') => check(name + (detail ? ` — ${detail}` : ''), !!cond, true);

/** A shortcut script with every base64 value (desktop/lib.js `psValue`)
 *  decoded back in place, so a check can read what the script will SET. */
const psShown = (ps) => ps.replace(/\(\[Text\.Encoding\]::UTF8\.GetString\(\[Convert\]::FromBase64String\('([A-Za-z0-9+/=]*)'\)\)\)/g,
    (_, b64) => Buffer.from(b64, 'base64').toString('utf8'));

/** How a Windows program splits its command line (CommandLineToArgvW and the
 *  C runtime): 2n backslashes before a quote are n and the quote is syntax,
 *  2n+1 are n and a literal quote, any other backslash is itself. */
function splitWindowsCommandLine(cmd) {
    const out = [];
    let i = 0;
    while (i < cmd.length) {
        while (cmd[i] === ' ' || cmd[i] === '\t') i++;
        if (i >= cmd.length) break;
        let arg = '', quoted = false;
        while (i < cmd.length && (quoted || (cmd[i] !== ' ' && cmd[i] !== '\t'))) {
            if (cmd[i] === '\\') {
                let n = 0;
                while (cmd[i] === '\\') { n++; i++; }
                if (cmd[i] === '"') { arg += '\\'.repeat(n >> 1); if (n % 2) { arg += '"'; i++; } }
                else arg += '\\'.repeat(n);
            } else if (cmd[i] === '"') { quoted = !quoted; i++; }
            else arg += cmd[i++];
        }
        out.push(arg);
    }
    return out;
}

// ---------------------------------------------------------------------------
console.log('--- where the data goes (server/paths.js) ---');
{
    const root = '/app/server';
    const legacy = resolveDataPaths({ env: {}, root });
    check('no env: the historical layout under server/', legacy.source, 'legacy');
    ok('legacy db lives in server/', legacy.dbPath.endsWith('terramentor.db') && legacy.dbPath.includes('server'));
    ok('legacy vault lives in server/', legacy.vaultRoot.replace(/\\/g, '/').endsWith('/app/server/vault'));

    const data = resolveDataPaths({ env: { DATA_DIR: '/home/u/.local/share/Terramentor' }, root });
    check('DATA_DIR decides both halves', data.source, 'data-dir');
    ok('db under DATA_DIR', data.dbPath.replace(/\\/g, '/').endsWith('Terramentor/terramentor.db'));
    ok('vault under DATA_DIR', data.vaultRoot.replace(/\\/g, '/').endsWith('Terramentor/vault'));

    const both = resolveDataPaths({ env: { DATA_DIR: '/d', DB_PATH: '/x/lib.db', VAULT_ROOT: '/y/vault' }, root });
    check('DB_PATH and VAULT_ROOT beat DATA_DIR', both.source, 'env');
    ok('explicit db path wins', both.dbPath.replace(/\\/g, '/').endsWith('/x/lib.db'));
    ok('explicit vault root wins', both.vaultRoot.replace(/\\/g, '/').endsWith('/y/vault'));

    const dbOnly = resolveDataPaths({ env: { DB_PATH: '/scratch/t.db' }, root });
    ok('DB_PATH alone leaves the vault on the legacy path (Docker-era behaviour, unchanged)',
        dbOnly.vaultRoot.replace(/\\/g, '/').endsWith('/app/server/vault'));
    ok('dataDir for a DB_PATH-only run is the database directory', dbOnly.dataDir.replace(/\\/g, '/').endsWith('/scratch'));
}
{
    const home = '/home/u';
    check('Linux: XDG_DATA_HOME when set',
        userDataDir({ platform: 'linux', env: { XDG_DATA_HOME: '/xdg' }, home }).replace(/\\/g, '/'), `/xdg/${DATA_FOLDER_NAME}`);
    check('Linux: ~/.local/share otherwise',
        userDataDir({ platform: 'linux', env: {}, home }).replace(/\\/g, '/'), `/home/u/.local/share/${DATA_FOLDER_NAME}`);
    check('macOS: Application Support',
        userDataDir({ platform: 'darwin', env: {}, home }).replace(/\\/g, '/'), `/home/u/Library/Application Support/${DATA_FOLDER_NAME}`);
    check('Windows: LOCALAPPDATA (not Roaming — a multi-GB library must not sync)',
        userDataDir({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, home: 'C:\\Users\\u' }).replace(/\//g, '\\'),
        `C:\\Users\\u\\AppData\\Local\\${DATA_FOLDER_NAME}`);
    ok('Windows without LOCALAPPDATA still lands under the profile',
        /AppData[\\/]Local[\\/]Terramentor$/.test(userDataDir({ platform: 'win32', env: {}, home: 'C:\\Users\\u' })));
}

// ---------------------------------------------------------------------------
console.log('\n--- the launcher\'s data-directory choice ---');
{
    const base = { appRoot: '/opt/mn', platform: 'linux', env: {}, home: '/home/u', exists: () => false };
    check('--data-dir wins', chooseDataDir({ ...base, argDataDir: '/a', envDataDir: '/e', packaged: true }).why, 'argument');
    check('DATA_DIR next', chooseDataDir({ ...base, envDataDir: '/e', packaged: true }).why, 'environment');
    const portable = chooseDataDir({ ...base, packaged: true, exists: (p) => p.replace(/\\/g, '/') === '/opt/mn/data' });
    check('a data/ folder beside the app makes it portable', portable.why, 'portable');
    ok('portable dir is that folder', portable.dir.replace(/\\/g, '/').endsWith('/opt/mn/data'));
    const user = chooseDataDir({ ...base, packaged: true });
    check('a packaged copy uses the per-user folder', user.why, 'user');
    ok('…which is the platform app-data path', user.dir.replace(/\\/g, '/').endsWith('/.local/share/Terramentor'));
    const checkout = chooseDataDir({ ...base, packaged: false });
    check('a checkout keeps the historical layout', checkout.why, 'checkout');

    // A library on the big disk. The per-user folder is on the system drive,
    // which is the drive most likely to be full, and a library with a few
    // imported decks runs to gigabytes.
    const noteAt = '/home/u/.local/share/Terramentor/' + LIBRARY_POINTER;
    const withPointer = (text, dirExists = true) => chooseDataDir({
        ...base, packaged: true,
        exists: (p) => {
            const q = p.replace(/\\/g, '/');
            if (q === noteAt) return true;
            if (q === '/opt/mn/data') return false;
            return dirExists;
        },
        readFile: () => text,
    });
    const pointed = withPointer(libraryPointerFile('/mnt/big/Library'));
    check('a pointer file moves the library', pointed.why, 'pointer');
    // `endsWith`, because `resolve` on Windows prefixes the current drive letter
    // to a POSIX-looking absolute path, as every other path check here does.
    ok('…to the path it names', pointed.dir.replace(/\\/g, '/').endsWith('/mnt/big/Library'));
    ok('…and nothing is missing when it is there', !pointed.missing);
    ok('the file the app writes is one the reader can act on: a comment, and how to undo it',
        libraryPointerFile('/x').includes('#') && /Delete this file/.test(libraryPointerFile('/x')));

    // The failure this must NOT have. A pointer at somewhere unreachable used
    // to be the shape that opens an empty library beside the real one and reads
    // as lost work; it has to be reported, not fallen back from.
    const gone = withPointer(libraryPointerFile('/mnt/unplugged/Library'), false);
    check('a pointer at a folder that is not there still names it', gone.why, 'pointer');
    ok('…and says so, rather than silently opening the default', gone.missing === true);
    ok('…and names the file to delete to undo it', String(gone.pointer).endsWith(LIBRARY_POINTER));

    ok('an empty or comment-only pointer is no pointer at all',
        chooseDataDir({
            ...base, packaged: true,
            exists: (p) => p.replace(/\\/g, '/') === noteAt,
            readFile: () => '# nothing but a comment\n\n',
        }).why === 'user');
    ok('an unreadable pointer falls back rather than crashing the app',
        chooseDataDir({
            ...base, packaged: true,
            exists: (p) => p.replace(/\\/g, '/') === noteAt,
            readFile: () => { throw new Error('EACCES'); },
        }).why === 'user');
    check('comments and blank lines are skipped', readLibraryPointer('# a\n\n  /d/lib  \n/other'), '/d/lib');
    check('nothing in it reads as nothing', readLibraryPointer('\n\n# only comments\n'), null);
    ok('an explicit --data-dir still beats a pointer, so a shortcut can always override it',
        chooseDataDir({
            ...base, packaged: true, argDataDir: '/said/so',
            exists: (p) => p.replace(/\\/g, '/') === noteAt, readFile: () => '/mnt/big/Library',
        }).why === 'argument');
    check('…by choosing no directory at all', checkout.dir, null);

    // The login item and the updater's relaunch pin the library with
    // `--data-dir`. A pointer's library on a drive that is unplugged comes back
    // through that flag, where nothing checked it was there: the start made
    // the folder and opened an empty library in it.
    {
        const host = { platform: process.platform, env: { LOCALAPPDATA: join(tmpdir(), 'tm-gate-la') }, home: join(tmpdir(), 'tm-gate-home') };
        const perUser = userDataDir(host);
        const lib = resolve(tmpdir(), 'tm-gate-unplugged', 'Library');
        const pinned = (dir, { note = lib, there = false, packaged = true } = {}) => chooseDataDir({
            ...host, appRoot: resolve(tmpdir(), 'tm-gate-app'), packaged, argDataDir: dir,
            exists: () => there,
            readFile: (p) => { if (!String(p).endsWith(LAST_LIBRARY)) throw new Error('ENOENT'); return `${note}\n`; },
        });
        ok('a pinned --data-dir that is gone, the library this copy last opened, stops the start', pinned(lib).missing === true);
        ok('…but a --data-dir somewhere new is a new library, made as before', !pinned(resolve(tmpdir(), 'tm-gate-new')).missing);
        ok('…and one that is there opens', !pinned(lib, { there: true }).missing);
        ok('…and a checkout keeps its own rule (no note is read)', !pinned(lib, { packaged: false }).missing);
        ok('…and the default folder itself, gone, is made again rather than refused', !pinned(perUser, { note: perUser }).missing);
    }
}

// ---------------------------------------------------------------------------
console.log('\n--- the lost-pointer warning ---');
// A pointer can disappear outright, and every launch then falls back to the
// default folder and serves an empty library, read as onboarding rather than
// as lost work. The
// launcher keeps its own note of the last resolution, and this decision reads
// it — but only ever as a WARNING, never as an authority over the pointer.
{
    const dir = '/home/u/.local/share/Terramentor';
    check('a first run has no note and warns of nothing', libraryFallbackNotice({ why: 'user', dir, lastLibrary: null }), null);
    check('the same folder as last time is not news', libraryFallbackNotice({ why: 'user', dir, lastLibrary: `${dir}\n` }), null);
    ok('…even when the note spells it differently but means the same (Windows compares case-insensitively)',
        libraryFallbackNotice({ why: 'user', dir: 'C:\\Users\\u\\AppData\\Local\\Terramentor', lastLibrary: 'C:\\users\\u\\appdata\\local\\Terramentor\\', platform: 'win32' }) === null);
    check('a pointer that was honoured is nobody\'s concern', libraryFallbackNotice({ why: 'pointer', dir: '/mnt/big', lastLibrary: '/elsewhere' }), null);
    check('an explicit --data-dir launch has no pointer to lose', libraryFallbackNotice({ why: 'argument', dir: '/said/so', lastLibrary: '/elsewhere' }), null);

    const moved = libraryFallbackNotice({ why: 'user', dir, lastLibrary: '/mnt/big/Library\n', exists: () => true });
    ok('a different note names where the library was', moved.lastDir.replace(/\\/g, '/').endsWith('/mnt/big/Library'));
    ok('…and the pointer file a restore would write, in the default folder itself',
        moved.pointerPath.replace(/\\/g, '/').endsWith(`Terramentor/${LIBRARY_POINTER}`));
    check('…and whether that folder is there right now', moved.lastDirExists, true);
    check('…false when it is not', libraryFallbackNotice({ why: 'user', dir, lastLibrary: '/mnt/gone', exists: () => false }).lastDirExists, false);
}

// ---------------------------------------------------------------------------
console.log('\n--- which browser opens the window ---');
{
    const winEnv = { ProgramFiles: 'C:\\PF', 'ProgramFiles(x86)': 'C:\\PF86', LOCALAPPDATA: 'C:\\U\\Local' };
    const cands = browserCandidates('win32', winEnv);
    ok('Windows: Edge before Chrome', cands[0].includes('msedge.exe') && cands.findIndex((c) => c.includes('chrome.exe')) > 0);
    ok('Windows: every candidate is checked in Program Files, x86 and the user profile',
        cands.filter((c) => c.includes('msedge.exe')).length === 3);
    ok('macOS: Chrome first', browserCandidates('darwin')[0].includes('Google Chrome'));
    const linux = browserCandidates('linux', { HOME: '/home/u' });
    const firstFlatpak = linux.findIndex((c) => c.includes('/'));
    ok('Linux: bare names, resolved on PATH, before any Flatpak',
        firstFlatpak > 0 && linux.slice(0, firstFlatpak).every((c) => !c.includes('/')));
    ok('Linux: every later candidate is a Flatpak export', linux.slice(firstFlatpak).every((c) => /\/flatpak\/exports\/bin\/[^/]+$/.test(c)));
    ok('Firefox is never a candidate (no --app mode)', !browserCandidates('win32', winEnv).concat(browserCandidates('darwin'), browserCandidates('linux')).some((c) => /firefox/i.test(c)));

    const onlyChrome = (p) => p.replace(/\\/g, '/') === 'C:/PF/Google/Chrome/Application/chrome.exe';
    ok('finds the one that exists', /chrome\.exe$/.test(findBrowser({ platform: 'win32', env: winEnv, exists: onlyChrome }) || ''));
    check('none installed → null', findBrowser({ platform: 'win32', env: winEnv, exists: () => false }), null);
    // macOS: a bundle counts only with its program inside; a half-removed Chrome
    // leaves the folder, and the search goes on to the next browser.
    const macHas = (...paths) => (p) => paths.includes(p);
    check('macOS: a bundle without its program is passed over',
        findBrowser({ platform: 'darwin', env: {}, exists: macHas('/Applications/Google Chrome.app', '/Applications/Microsoft Edge.app', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge') }),
        '/Applications/Microsoft Edge.app');
    check('macOS: a whole bundle is found',
        findBrowser({ platform: 'darwin', env: {}, exists: macHas('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome') }),
        '/Applications/Google Chrome.app');
    check('Linux: PATH lookup', (whichOnPath('chromium', { PATH: ['/nope', '/usr/bin'].join(delimiter) }, (p) => p.replace(/\\/g, '/') === '/usr/bin/chromium') || '').replace(/\\/g, '/'), '/usr/bin/chromium');

    // A Linux machine whose only Chromium-family browser is one of these used
    // to get a plain tab in the default browser: the launcher knew none of them.
    const linuxHas = (...paths) => (p) => paths.includes(p.replace(/\\/g, '/'));
    const linuxFind = (env, ...paths) => (findBrowser({ platform: 'linux', env: { PATH: ['/usr/local/bin', '/usr/bin'].join(delimiter), ...env }, exists: linuxHas(...paths) }) || '').replace(/\\/g, '/');
    check('Linux: Arch\'s AUR Brave, installed as `brave`', linuxFind({}, '/usr/bin/brave'), '/usr/bin/brave');
    check('Linux: Brave from Flathub, installed for every user', linuxFind({ HOME: '/home/u' }, '/var/lib/flatpak/exports/bin/com.brave.Browser'),
        '/var/lib/flatpak/exports/bin/com.brave.Browser');
    check('Linux: Chromium from Flathub, installed for one user (that folder is often not on PATH)',
        linuxFind({ HOME: '/home/u' }, '/home/u/.local/share/flatpak/exports/bin/org.chromium.Chromium'),
        '/home/u/.local/share/flatpak/exports/bin/org.chromium.Chromium');
    check('Linux: …under XDG_DATA_HOME when that is set', linuxFind({ HOME: '/home/u', XDG_DATA_HOME: '/data/u' }, '/data/u/flatpak/exports/bin/com.google.Chrome'),
        '/data/u/flatpak/exports/bin/com.google.Chrome');
    check('Linux: a relative XDG_DATA_HOME is ignored (invalid by the XDG spec)',
        linuxFind({ HOME: '/home/u', XDG_DATA_HOME: 'rel' }, '/home/u/.local/share/flatpak/exports/bin/com.google.Chrome'),
        '/home/u/.local/share/flatpak/exports/bin/com.google.Chrome');
    check('Linux: the per-user install before the system one, for the same browser',
        linuxFind({ HOME: '/home/u' }, '/home/u/.local/share/flatpak/exports/bin/com.brave.Browser', '/var/lib/flatpak/exports/bin/com.brave.Browser'),
        '/home/u/.local/share/flatpak/exports/bin/com.brave.Browser');
    ok('Linux: with no HOME, only the system Flatpak folder is searched',
        browserCandidates('linux', {}).filter((c) => c.includes('/')).every((c) => c.startsWith('/var/lib/flatpak/exports/bin/')));
    check('Linux: a browser on PATH wins over a Flatpak one', linuxFind({ HOME: '/home/u' }, '/usr/bin/chromium', '/var/lib/flatpak/exports/bin/com.google.Chrome'),
        '/usr/bin/chromium');

    const args = browserArgs('http://127.0.0.1:3001', '/data/browser-profile');
    check('app mode', args[0], '--app=http://127.0.0.1:3001');
    ok('a dedicated profile, so the window is its own instance', args.some((a) => a.startsWith('--user-data-dir=')));
    ok('no first-run prompts', args.includes('--no-first-run') && args.includes('--no-default-browser-check'));
    // Edge signed a new profile in and synced it: a sync box over the first
    // window, and the person's own extensions opening their welcome tabs.
    ok('no browser sync in the app\'s profile', args.includes('--disable-sync'));

    check('default browser, Windows', defaultBrowserCommand('http://x', 'win32'), { cmd: 'cmd.exe', args: ['/c', 'start', '', 'http://x'] });
    // `open` answers by its exit: a browser LaunchServices could not start is a failure, not a start.
    check('default browser, macOS', defaultBrowserCommand('http://x', 'darwin'), { cmd: 'open', args: ['http://x'], byExit: true });
    check('default browser, Linux', defaultBrowserCommand('http://x', 'linux'), { cmd: 'xdg-open', args: ['http://x'] });
    check('open folder, Windows', openFolderCommand('C:\\d', 'win32').cmd, 'explorer.exe');
    check('open folder, macOS', openFolderCommand('/d', 'darwin').cmd, 'open');
}

// ---------------------------------------------------------------------------
console.log('\n--- is that server ours? ---');
{
    const DIR = 'C:\\Users\\u\\AppData\\Local\\Terramentor';
    const mine = { desktop: true, app: 'terramentor', libraryId: libraryId(DIR, 'win32') };
    ok('same app, same directory', isOurInstance(mine, DIR, 'win32'));
    ok('Windows compares paths case-insensitively', isOurInstance(mine, 'c:\\users\\U\\appdata\\local\\terramentor', 'win32'));
    ok('a different directory is a different library', !isOurInstance(mine, 'D:\\portable\\data', 'win32'));
    ok('a non-desktop server is never claimed', !isOurInstance({ desktop: false }, 'C:\\x', 'win32'));
    ok('something else answering JSON is not ours', !isOurInstance({ app: 'other', desktop: true, libraryId: libraryId('C:\\x', 'win32') }, 'C:\\x', 'win32'));
    ok('a checkout (no data dir) claims any desktop Terramentor', isOurInstance(mine, null, 'win32'));
    // An older build answered with its path; a path proves nothing, so it is
    // no longer the library's word (desktop/lib.js isOurInstance).
    ok('an answer that only names a path is not taken as ours', !isOurInstance({ desktop: true, app: 'terramentor', dataDir: DIR }, DIR, 'win32'));

    check('port range', portRange(3001, 3), [3001, 3002, 3003]);
    // The library's key, and a server that holds it: it answers the nonce in
    // the request with instanceProof for the port it was asked on — which is
    // what server/desktop.js does with the port its socket reports.
    const key = Buffer.alloc(32, 7);
    const nonceOf = (url) => new URL(url).searchParams.get('nonce');
    const portOf = (url) => Number(new URL(url).port);
    const answer = (url, extra = {}) => ({ ok: true, json: async () => ({ ...mine, proof: instanceProof(key, nonceOf(url), portOf(url)), ...extra }) });
    const calls = [];
    const fakeFetch = async (url) => {
        calls.push(url);
        if (url.includes(':3001/')) return { ok: true, json: async () => ({ desktop: false }) };                 // some other server on 3001
        if (url.includes(':3002/')) throw new Error('ECONNREFUSED');
        if (url.startsWith('http://') && url.includes(':3003/')) return answer(url);
        return { ok: false };
    };
    const found = await findRunningInstance({ ports: [3001, 3002, 3003, 3004], dataDir: DIR, key, fetchImpl: fakeFetch, platform: 'win32' });
    check('walks the ports and finds ours on 3003', found?.port, 3003);
    check('reports the scheme it answered on', found?.url, 'http://127.0.0.1:3003');
    ok('a port that is not ours is asked on both schemes before moving on', calls.filter((u) => u.includes(':3001/')).length === 2);
    ok('stops looking once found', !calls.some((u) => u.includes(':3004/')));
    ok('every probe carries a challenge of its own', calls.every((u) => /^[0-9a-f]{32}$/.test(nonceOf(u) || '')) && new Set(calls.map(nonceOf)).size === calls.length);
    const none = await findRunningInstance({ ports: [3001], dataDir: DIR, key, fetchImpl: async () => { throw new Error('x'); }, platform: 'win32' });
    check('nothing running → null', none, null);

    // What another account on the same machine can put on our port: a server
    // that answers every field right, because every field is public or
    // computable — and cannot answer the challenge, because the key is in a
    // file only this account can read.
    const squat = (body) => async (url) => (url.includes(':3001/') ? { ok: true, json: async () => body(url) } : { ok: false });
    const claimOnly = await findRunningInstance({ ports: [3001], dataDir: DIR, key, fetchImpl: squat(() => ({ ...mine })), platform: 'win32' });
    check('a server that claims the library but cannot prove the key is not ours', claimOnly, null);
    const otherKey = await findRunningInstance({ ports: [3001], dataDir: DIR, key, platform: 'win32',
        fetchImpl: squat((url) => ({ ...mine, proof: instanceProof(Buffer.alloc(32, 9), nonceOf(url), 3001) })) });
    check('…nor one proving a different key', otherKey, null);
    // A relay on 3001 that forwards our nonce to the real server on 3002 gets
    // back a proof for 3002 — the port the real server's socket saw.
    const relayed = await findRunningInstance({ ports: [3001], dataDir: DIR, key, platform: 'win32',
        fetchImpl: squat((url) => ({ ...mine, proof: instanceProof(key, nonceOf(url), 3002) })) });
    check('…nor a relay passing on the real server\'s answer from another port', relayed, null);
    const replayed = await findRunningInstance({ ports: [3001], dataDir: DIR, key, platform: 'win32',
        fetchImpl: squat(() => ({ ...mine, proof: instanceProof(key, 'a'.repeat(32), 3001) })) });
    check('…nor an answer replayed from an earlier challenge', replayed, null);
    const keyless = await findRunningInstance({ ports: [3003], dataDir: DIR, key: null, fetchImpl: fakeFetch, platform: 'win32' });
    check('no key to check with: nothing is trusted', keyless, null);

    // The key file itself.
    const kd = mkdtempSync(join(tmpdir(), 'desktop-key-'));
    const k1 = loadInstanceKey(kd);
    ok('a library gets a 32-byte key on first use', Buffer.isBuffer(k1) && k1.length === 32);
    ok('…kept in the data folder', existsSync(join(kd, INSTANCE_KEY_FILE)));
    ok('…and the same key on the next launch', loadInstanceKey(kd)?.equals(k1));
    ok('…readable by the account alone where the platform has modes',
        process.platform === 'win32' || (statSync(join(kd, INSTANCE_KEY_FILE)).mode & 0o077) === 0, (statSync(join(kd, INSTANCE_KEY_FILE)).mode & 0o777).toString(8));
    ok('the updater reads the same key from the file\'s path', readInstanceKeyFile(join(kd, INSTANCE_KEY_FILE))?.equals(k1));
    writeFileSync(join(kd, INSTANCE_KEY_FILE), '');
    const k2 = loadInstanceKey(kd);
    ok('a file cut off empty is replaced with a working key', Buffer.isBuffer(k2) && k2.length === 32 && readInstanceKeyFile(join(kd, INSTANCE_KEY_FILE))?.equals(k2));
    ok('…which every later call returns', loadInstanceKey(kd)?.equals(k2) && loadInstanceKey(kd)?.equals(k2));
    ok('…and leaves no temporary file beside it', readdirSync(kd).every((f) => !f.endsWith('.tmp')), readdirSync(kd).join(', '));
    // The key file must never be visible empty: a second process that reads it
    // in that gap takes it for a leftover and writes a different key over it.
    // So the real name is only ever given to a file that is already whole (a
    // `link` or a `rename`), never opened for writing in place.
    const keySrc = readFileSync(join(repoRoot, 'server', 'instanceKey.js'), 'utf8');
    // Every call that opens or writes a file in there targets the temporary name;
    // only `linkSync` and `renameSync` ever give a file the real one.
    const writers = [...keySrc.matchAll(/\b(?:openSync|writeFileSync|appendFileSync|createWriteStream)\(\s*([^,)\s]+)/g)].map((m) => m[1]);
    ok('the key file is published whole, never opened for writing under its own name',
        /linkSync\(/.test(keySrc) && writers.length > 0 && writers.every((target) => target === 'tmp'), writers.join(', '));
    // Several processes starting on one new library at once all end with the one key.
    const raceDir = mkdtempSync(join(tmpdir(), 'desktop-key-race-'));
    const keyUrl = pathToFileURL(join(repoRoot, 'server', 'instanceKey.js')).href;
    const asker = () => new Promise((done) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e',
            `import { loadInstanceKey } from ${JSON.stringify(keyUrl)}; process.stdout.write(loadInstanceKey(${JSON.stringify(raceDir)})?.toString('hex') ?? 'none');`],
            { stdio: ['ignore', 'pipe', 'ignore'] });
        let out = '';
        child.stdout.on('data', (c) => { out += c; });
        child.on('close', () => done(out));
    });
    const answers = await Promise.all(Array.from({ length: 8 }, asker));
    ok('eight processes starting on one new library all get the same key',
        answers.every((a) => /^[0-9a-f]{64}$/.test(a) && a === answers[0]) && readInstanceKeyFile(join(raceDir, INSTANCE_KEY_FILE))?.toString('hex') === answers[0],
        answers.map((a) => a.slice(0, 6)).join(' '));
    ok('…and no temporary file is left', readdirSync(raceDir).every((f) => !f.endsWith('.tmp')), readdirSync(raceDir).join(', '));
    rmSync(raceDir, { recursive: true, force: true });
    // A first launch on a new library: the launcher reads the key before the
    // server has started, so before anything has made the data folder. The
    // packaged build's self-check starts on exactly such a folder, and a key
    // that came back null there meant the launcher could never check the
    // server's answer and the check failed on every platform.
    const fresh = join(kd, 'not-made-yet', 'library');
    const k3 = loadInstanceKey(fresh);
    ok('a library folder that does not exist yet still gets its key', Buffer.isBuffer(k3) && k3.length === 32);
    ok('…and the server, reading the same folder later, gets the same one', loadInstanceKey(fresh)?.equals(k3));
    // …but never the folder a POINTER names when it is not there. Making the
    // key makes its folder, and the launcher reads the key before it stops on
    // a missing library: launch one would create the folder and then stop,
    // launch two would find a folder, call it present, and open a NEW EMPTY
    // library at the path the pointer names, which is the "reads as lost
    // work" case the missing-folder stop exists for. Two launches, on a real
    // folder, the way the launcher makes the two decisions in order.
    const home = join(kd, 'home');
    const perUser = userDataDir({ platform: 'linux', env: {}, home });
    const moved = join(kd, 'big-disk', 'Library');
    mkdirSync(perUser, { recursive: true });
    writeFileSync(join(perUser, LIBRARY_POINTER), libraryPointerFile(moved));
    // The launcher also prepares its log file before that stop, and a log
    // file needs its folder: `mkdir -p <library>/logs` makes the library.
    const launch = () => {
        const chosen = chooseDataDir({ appRoot: join(kd, 'app'), packaged: true, platform: 'linux', env: {}, home });
        return { chosen, key: launcherInstanceKey(chosen), logFile: launcherLogFile(chosen, join(kd, 'app')) };
    };
    const first = launch();
    ok('a pointer at a folder that is gone stops the first launch', first.chosen.missing === true);
    ok('…without making that folder', !existsSync(moved));
    ok('…or a key for it', first.key === null);
    ok('…or a log file for it', first.logFile === null);
    const second = launch();
    ok('the second launch still stops, rather than opening an empty library there', second.chosen.missing === true);
    ok('…and the folder is still not there', !existsSync(moved));
    rmSync(join(perUser, LIBRARY_POINTER));
    const firstRun = launch();
    ok('a first run on the default folder still gets its key', firstRun.chosen.why === 'user' && Buffer.isBuffer(firstRun.key));
    ok('…and its log folder', !!firstRun.logFile && existsSync(dirname(firstRun.logFile)));
    ok('the launcher prepares its log through that one decision',
        /launcherLogFile\(chosen, appRoot\)/.test(readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8'))
        && !/prepareLogFile\(/.test(readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8')));
    ok('the launcher reads its key through that one decision',
        /const instanceKey = launcherInstanceKey\(chosen\)/.test(readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8'))
        && !/loadInstanceKey\(/.test(readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8')));
    ok('a nonce must be long enough not to be guessed', !validNonce('abc') && !validNonce('x'.repeat(200)) && !validNonce('a b'.repeat(8)) && validNonce(newNonce()));
    rmSync(kd, { recursive: true, force: true });

    // The updater imports the module from its runner copy, which holds only
    // what startUpdater copies there; app-update-gates builds its own runner,
    // so this is the one place a missing copy would show before a release.
    const launcherSrc = readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8');
    const startUpdaterSrc = launcherSrc.slice(launcherSrc.indexOf('function startUpdater'), launcherSrc.indexOf('async function finishInterruptedSwap'));
    ok('the updater runner is given the instance-key module', /copyFileSync\([^\n]*'instanceKey\.js'[^\n]*'instanceKey\.js'\)/.test(startUpdaterSrc));
    // The comments that list the runner's contents are what someone trimming
    // it reads, so they have to name every module the updater really imports.
    const updaterSrc = readFileSync(join(repoRoot, 'desktop', 'updater.js'), 'utf8');
    const updaterHeader = updaterSrc.slice(0, updaterSrc.indexOf('\nimport '));
    const updaterNeeds = [...updaterSrc.matchAll(/from '(\.\.?\/[^']+)'/g)].map((m) => m[1].split('/').pop());
    ok('the updater imports the three modules its runner copy holds', updaterNeeds.length === 3, updaterNeeds.join(','));
    ok('…every one of them is copied into the runner', updaterNeeds.every((f) => startUpdaterSrc.includes(`'${f}'`)));
    ok('…the updater\'s header names each of them', updaterNeeds.every((f) => updaterHeader.includes(f)));
    ok('…and the launcher\'s comment counts them', /updater and the three modules it imports/.test(launcherSrc));
    ok('…and the plan names the key file, never the key', /instanceKeyFile:/.test(startUpdaterSrc) && !/instanceKey:\s/.test(startUpdaterSrc));
    ok('a desktop build never packs a checkout\'s key or credentials',
        /rel === 'instance\.key'/.test(readFileSync(join(repoRoot, 'tools', 'build-desktop.mjs'), 'utf8'))
        && /secrets\\\.json/.test(readFileSync(join(repoRoot, 'tools', 'build-desktop.mjs'), 'utf8')));
}

// ---------------------------------------------------------------------------
console.log('\n--- when the server stops itself ---');
{
    // A connection that never closes (an SSE stream a browser forgot) holds
    // `server.close` forever; the deadline exits anyway, and the library is
    // closed on that path as well as on the clean one.
    let stopWithin = null;
    try { ({ stopWithin } = await import('../server/shutdown.js')); } catch (e) { console.log(`  (server/shutdown.js: ${e.message})`); }
    ok('the server\'s stop is a module a gate can drive', typeof stopWithin === 'function');
    if (stopWithin) {
        const stopped = (holds) => new Promise((resolveStop) => {
            // The deadline is unref'd, as a stopping server's must be: this
            // keeps the gate's own process alive until it has fired.
            const keep = setInterval(() => { }, 1000);
            const done = (calls) => { clearInterval(keep); resolveStop(calls); };
            const calls = [];
            const server = { closeAllConnections: () => calls.push('connections'), close: (cb) => { if (!holds) setImmediate(cb); } };
            stopWithin(server, { closeDatabase: () => calls.push('library'), exit: (code) => { calls.push(`exit ${code}`); setTimeout(() => done(calls), 40); }, ms: 20 });
        });
        check('a connection that never closes: the deadline closes the library, then exits', await stopped(true), ['connections', 'library', 'exit 0']);
        check('a clean close: the library closed and the process exited once, the deadline adding nothing', await stopped(false), ['connections', 'library', 'exit 0']);
    }
}
{
    const t0 = 1_000_000;
    const base = { startedAt: t0, lastPing: 0, everConnected: false, lastBye: 0, keepRunning: false };
    ok('just started, no window yet: keep waiting', !shouldShutDown({ ...base, now: t0 + IDLE_MS }));
    // The wait for a first window is its own number, three minutes, and does not
    // follow the idle limit.
    ok('no window ever came: give up after three minutes', shouldShutDown({ ...base, now: t0 + 180_000 + 1 }));
    ok('…and not before', !shouldShutDown({ ...base, now: t0 + 180_000 - 1 }));
    const live = { ...base, everConnected: true, lastPing: t0 + 60_000 };
    ok('pinging: stay', !shouldShutDown({ ...live, now: t0 + 60_000 + IDLE_MS - 1 }));
    ok('silent past IDLE_MS: stop', shouldShutDown({ ...live, now: t0 + 60_000 + IDLE_MS + 1 }));
    // A window minimised or covered for minutes has its timers woken about once
    // a minute, so its 10 s ping arrives every ~60 s: still a live window.
    ok('a long-hidden window pinging once a minute (plus 20 s of slack) stays up',
        !shouldShutDown({ ...live, now: live.lastPing + 60_000 + 20_000 }));
    const bye = { ...live, lastBye: t0 + 61_000 };
    ok('goodbye, then silence: stop after the short grace', shouldShutDown({ ...bye, now: t0 + 61_000 + BYE_GRACE_MS + 1 }));
    ok('goodbye inside the grace: not yet (a reload sends one)', !shouldShutDown({ ...bye, now: t0 + 61_000 + BYE_GRACE_MS - 1 }));
    ok('a ping after the goodbye cancels it', !shouldShutDown({ ...bye, lastPing: t0 + 62_000, now: t0 + 62_000 + BYE_GRACE_MS + 1 }));
    ok('keep-running: never', !shouldShutDown({ ...live, keepRunning: true, now: t0 + 10 * IDLE_MS }));
    ok('keep-running even when no window ever came', !shouldShutDown({ ...base, keepRunning: true, now: t0 + 100 * IDLE_MS }));
    // A sign-in (ChatGPT, OpenRouter) sends the window to the provider's site:
    // the page said goodbye on the way out and pings nothing until it is back
    // (server/signInHold.js). Before the hold, this stopped the server about
    // eight seconds in, callback and all.
    const away = { ...live, lastBye: t0 + 61_000, heldUntil: t0 + 61_000 + 600_000 };
    ok('away on a sign-in page: the goodbye\'s grace does not stop it', !shouldShutDown({ ...away, now: t0 + 61_000 + BYE_GRACE_MS + 1 }));
    ok('…nor the idle limit, for as long as the attempt can live', !shouldShutDown({ ...away, now: away.heldUntil - 1 }));
    const ended = { ...away, heldUntil: t0 + 200_000 };   // the callback came, or the attempt lapsed
    ok('the attempt ended: the page coming back gets the idle limit, not the spent grace', !shouldShutDown({ ...ended, now: ended.heldUntil + IDLE_MS - 1 }));
    ok('…and a window that never came back stops once it has passed', shouldShutDown({ ...ended, now: ended.heldUntil + IDLE_MS + 1 }));
    ok('a goodbye after the attempt ended is a close again',
        shouldShutDown({ ...ended, lastPing: ended.heldUntil + 1_000, lastBye: ended.heldUntil + 2_000, now: ended.heldUntil + 2_000 + BYE_GRACE_MS + 1 }));
    // The page's first ping is fire-and-forget: if it was lost, a sign-in can
    // start on a server that never saw a ping. The hold ending past the first
    // window must not stop it under the returning page.
    const unseen = { ...base, heldUntil: t0 + 400_000 };
    ok('never pinged, the sign-in ended after the first window: the returning page gets the idle limit',
        !shouldShutDown({ ...unseen, now: unseen.heldUntil + IDLE_MS - 1 }));
    ok('…and no page came back: it stops once that has passed', shouldShutDown({ ...unseen, now: unseen.heldUntil + IDLE_MS + 1 }));
    ok('a sign-in that ended early does not shorten the first window',
        !shouldShutDown({ ...base, heldUntil: t0 + 5_000, now: t0 + 180_000 - 1 }));
}

// The same rule through the process's own tick, which reads the hold each time.
{
    let clock = 9_000_000;
    let stopped = null;
    let held = 0;
    const make = (extra) => createDesktop({
        dataDir: '/data', dbPath: '/data/terramentor.db', version: '9.9.9', port: () => 0,
        getSetting: (k, f) => f, setSetting: () => {},
        onShutdown: (reason) => { stopped = reason; },
        ...extra,
    });
    const settle = () => new Promise((r) => setImmediate(r));
    const d = make({ now: () => clock, heldUntil: () => held });
    ok('the lifecycle hands its tick to the gate', typeof d.tick === 'function');
    const tick = async () => { d.tick?.(); await settle(); };
    // The page pings, the sign-in starts (a ten-minute hold), the page leaves.
    Object.assign(d.state, { everConnected: true, lastPing: clock, lastBye: clock + 500 });
    held = clock + 600_000;
    clock += 500 + BYE_GRACE_MS + 3_000; await tick();
    check('on the provider\'s page past the goodbye\'s grace: still running', stopped, null);
    clock += IDLE_MS + 30_000; await tick();
    check('…and past the idle limit', stopped, null);
    held = clock;   // the callback arrived
    clock += IDLE_MS - 2_000; await tick();
    check('the attempt ended: the returning page still has the idle limit', stopped, null);
    clock += 4_000; await tick();
    check('no page came back: it stops as a closed window', stopped, 'every window has closed');

    // Left to itself, the lifecycle reads server/signInHold.js: the module both
    // sign-in flows hold. One pinned instant for the lifecycle and the holds.
    const hold = await import('../server/signInHold.js');
    stopped = null;
    const t = 7_000_000;
    const real = make({ now: () => t });
    Object.assign(real.state, { everConnected: true, lastPing: t - 20_000, lastBye: t - 10_000 });
    hold.holdOpen('gate', 60_000, t);
    real.tick?.(); await settle();
    check('by default the hold comes from the module the sign-ins write', stopped, null);
    hold.releaseHold('gate', t - IDLE_MS - 5_000);
    real.tick?.(); await settle();
    check('…and a released hold lets the goodbye stop it', stopped, 'every window has closed');
}

// The lifecycle router, on a real Express app.
{
    const settings = new Map();
    let stopped = null;
    let clock = 5_000_000;
    const app = express();
    app.use(express.json());
    const d = createDesktop({
        dataDir: '/data', dbPath: '/data/terramentor.db', version: '9.9.9', port: () => 0,
        getSetting: (k, f) => settings.get(k) ?? f,
        setSetting: (k, v) => settings.set(k, v),
        onShutdown: (reason) => { stopped = reason; },
        now: () => clock,
    });
    app.use(d.publicRouter);
    app.use(d.protectedRouter);
    const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const base = `http://127.0.0.1:${srv.address().port}`;
    // A route that is not there answers Express's HTML 404, which `.json()`
    // throws on — and a stack trace half way through says far less than the
    // named assertion that was about to run. So a body that is not JSON is an
    // empty answer, and every field read off it fails by name.
    const j = async (path, body) => {
        const res = await fetch(`${base}${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
        try { return await res.json(); } catch { return {}; }
    };

    // `status` is the public probe, `info` the whole picture behind the auth
    // gate — which field is on which is asserted on its own, further down.
    const st = await j('/api/desktop/status');
    check('status names the app', st.app, 'terramentor');
    check('the full answer carries the data directory', (await j('/api/desktop/info')).dataDir, '/data');
    check('…and says no client yet', (await j('/api/desktop/info')).clients, 0);
    check('keep-running is off by default', (await j('/api/desktop/info')).keepRunning, false);
    await j('/api/desktop/ping', { clientId: 'w1' });
    check('a ping registers a client', (await j('/api/desktop/info')).clients, 1);
    check('…and marks the server as having been connected to', d.state.everConnected, true);
    await j('/api/desktop/ping', { clientId: 'w1', bye: true });
    check('a goodbye from the only client removes it', (await j('/api/desktop/info')).clients, 0);
    ok('…and stamps lastBye', d.state.lastBye === clock);
    await j('/api/desktop/ping', { clientId: 'w2' });
    await j('/api/desktop/ping', { clientId: 'w1', bye: true });
    check('a goodbye while another window is open is not a goodbye', d.state.clients.size, 1);
    check('keep-running can be turned on', (await j('/api/desktop/keep-running', { enabled: true })).keepRunning, true);
    check('…and it is stored as a setting', settings.get('desktop_keep_running'), 'true');
    check('…and read back on the full answer', (await j('/api/desktop/info')).keepRunning, true);
    check('the window opens maximised until asked otherwise', st.windowMode, 'maximized');
    check('a window mode is stored', (await j('/api/desktop/window-mode', { mode: 'fullscreen' })).windowMode, 'fullscreen');
    check('…and read back on the status the launcher probes', (await j('/api/desktop/status')).windowMode, 'fullscreen');
    // The launcher reads this row before it opens anything, so a junk value
    // must not reach a Chromium command line.
    const bad = await fetch(`${base}/api/desktop/window-mode`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: '--kiosk' }),
    });
    check('an unknown mode is refused', bad.status, 400);
    check('…and the stored one is untouched', (await j('/api/desktop/status')).windowMode, 'fullscreen');
    settings.set('desktop_window_mode', 'something else entirely');
    check('a hand-edited row reads as the default, maximised', (await j('/api/desktop/status')).windowMode, 'maximized');
    check('…and a plain window is still a choice', (await j('/api/desktop/window-mode', { mode: 'window' })).windowMode, 'window');
    check('…read back as one', (await j('/api/desktop/status')).windowMode, 'window');

    // This gate runs the router directly, without the launcher, so the app
    // genuinely cannot start itself at login here — and saying so is the point:
    // a toggle that cannot work must not be drawn as if it could.
    check('start-at-login is reported as unavailable when the launcher said nothing', (await j('/api/desktop/info')).canStartAtLogin, false);
    check('…and is therefore off', (await j('/api/desktop/info')).startAtLogin, false);
    const refused = await fetch(`${base}/api/desktop/start-at-login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }),
    });
    check('…and turning it on is refused rather than silently doing nothing', refused.status, 400);
    // A write that failed (an unlink or a plist/.desktop write) must not answer
    // 200: the welcome and Settings keep the box at what was ASKED until the
    // status catches up, so a 200 here left it ticked over nothing. This router
    // cannot reach a supported write, so the route is pinned in source.
    {
        const dsrc = readFileSync(join(repoRoot, 'server', 'desktop.js'), 'utf8');
        const route = dsrc.slice(dsrc.indexOf("'/api/desktop/start-at-login'"), dsrc.indexOf("'/api/desktop/window-mode'"));
        ok('a failed sign-in write is an error, not a 200', /if \(!setStartAtLogin\(on, loginMarker\)\) return res\.status\(500\)/.test(route));
    }

    check('quit answers before stopping', (await j('/api/desktop/quit', {})).ok, true);
    await new Promise((r) => setTimeout(r, 300));
    check('quit reaches the shutdown hook', stopped, 'quit requested');
    d.stop('again');
    check('a second stop is ignored', stopped, 'quit requested');
    check('a sign-in start stays in the background until asked otherwise', st.autostartWindow, 'hidden');
    check('…and the other answer is storable', (await j('/api/desktop/autostart-window', { mode: 'show' })).autostartWindow, 'show');
    check('…and read back on the status the launcher probes', (await j('/api/desktop/status')).autostartWindow, 'show');
    const badAuto = await fetch(`${base}/api/desktop/autostart-window`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'minimised' }),
    });
    check('an unknown answer is refused', badAuto.status, 400);
    settings.set('desktop_autostart_window', 'whatever');
    check('a hand-edited row reads as the quiet default', (await j('/api/desktop/status')).autostartWindow, 'hidden');
    check('no tray icon here, and the status says so', st.trayHosted, false);

    srv.close();
    check('a non-desktop server has one fixed answer', NOT_DESKTOP, { desktop: false });
}

// ---------------------------------------------------------------------------
// WHAT A LOCKED APP HANDS OUT.
//
// `/api/desktop/status` answers above the auth gate, and it has to: the
// launcher is not a browser and holds no session, and the quit screen polls it
// while the app is shutting down, locked or not. On the configuration
// SECURITY.md recommends (password on, reachable over a tailnet) that makes
// every field in it readable by every device on the tailnet with one
// unauthenticated GET — so the data directory, the database file, the process
// id, the port, the platform and the recorded library fallback all belong
// somewhere else.
//
// The split: the public answer carries only what decides something BEFORE
// there is a session — is this us, on which library, and how does a window
// open — and the library is named by a HASH, which compares the same and
// spells out nothing. Everything the settings panel shows is served from
// `/api/desktop/info`, which the protected router owns.
//
// Asserted against a data directory with an account name in it, so what the
// walk below is looking for is the thing that would actually leak.
console.log('\n--- what the public probe discloses ---');
{
    const USER_DIR = 'C:\\Users\\someone\\AppData\\Local\\Terramentor';
    const settings = new Map();
    const d = createDesktop({
        dataDir: USER_DIR, dbPath: `${USER_DIR}\\terramentor.db`,
        version: '9.9.9', port: () => 3001,
        getSetting: (k, f) => settings.get(k) ?? f,
        setSetting: (k, v) => settings.set(k, v),
        onShutdown: () => {},
        libraryFallback: { lastDir: 'D:\\Library', pointerPath: `${USER_DIR}\\library-location.txt` },
        libraryEmpty: () => true,
        instanceKey: Buffer.alloc(32, 5),
        now: () => 1_000_000,
    });

    // Two apps: one mounting ONLY the public router, which is what a locked
    // install is from outside, and one mounting both, which is what an
    // unlocked one is. Mounting them separately is the point — the protected
    // route must not be reachable on the first.
    const serveRouters = async (...routers) => {
        const a = express();
        a.use(express.json());
        for (const r of routers) a.use(r);
        const s = await new Promise((r) => { const x = a.listen(0, '127.0.0.1', () => r(x)); });
        return { base: `http://127.0.0.1:${s.address().port}`, close: () => s.close() };
    };
    const locked = await serveRouters(d.publicRouter);
    const open = await serveRouters(d.publicRouter, d.protectedRouter);

    const pub = await (await fetch(`${locked.base}/api/desktop/status`)).json();

    // Nothing in the public answer may be a path, anywhere in it, at any depth.
    // A value-by-value walk rather than a substring test on the whole body:
    // this has to fail on a nested `libraryFallback.lastDir` too.
    const paths = [];
    const walk = (v, at) => {
        if (typeof v === 'string' && (/^[A-Za-z]:[\\/]/.test(v) || v.startsWith('/') || v.includes('\\'))) paths.push(`${at}=${v}`);
        else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, at ? `${at}.${k}` : k);
    };
    walk(pub, '');
    ok('the public probe names no absolute path', paths.length === 0, paths.join(', '));
    ok('…so the account name is not in it', !JSON.stringify(pub).includes('someone'), JSON.stringify(pub));
    ok('…nor the process id', pub.pid === undefined, String(pub.pid));
    ok('…nor the port, the platform, or how many windows are open',
        pub.port === undefined && pub.platform === undefined && pub.clients === undefined);
    ok('…nor the version of the app answering', pub.version === undefined, String(pub.version));
    ok('…nor whether this install can start itself at login',
        pub.canStartAtLogin === undefined && pub.startAtLogin === undefined);
    ok('…nor the lost-library record, which is two more paths',
        pub.libraryFallback === undefined, JSON.stringify(pub.libraryFallback));

    // And it still answers the three questions that are asked before there is
    // a session to ask them with.
    check('the launcher can still tell it is us', pub.app, 'terramentor');
    check('…and that this is a desktop process', pub.desktop, true);
    check('…and how the window opens', pub.windowMode, 'maximized');
    check('…and what a sign-in start does', pub.autostartWindow, 'hidden');
    check('…and whether a tray icon owns the app', pub.trayHosted, false);
    ok('the library is named by an id, not by where it is', typeof pub.libraryId === 'string' && pub.libraryId.length >= 16);
    // The server hashes by the rules of the machine it runs on, and the
    // launcher asking is always on that same machine — so end to end is the
    // HOST's rules. Pinning 'win32' here passed on Windows and failed on every
    // Linux runner, where the server does not lower-case.
    ok('…which is the single-instance probe, end to end', isOurInstance(pub, USER_DIR));
    // The case rule itself, pinned to Windows so every runner checks it; end to
    // end only where the server really is on Windows.
    ok('…case-insensitively on Windows, as the file system compares',
        libraryId(USER_DIR, 'win32') === libraryId(USER_DIR.toLowerCase(), 'win32')
        && libraryId(USER_DIR, 'linux') !== libraryId(USER_DIR.toLowerCase(), 'linux')
        && (process.platform !== 'win32' || isOurInstance(pub, USER_DIR.toLowerCase())));
    ok('…and a second portable copy is still a different library', !isOurInstance(pub, 'D:\\portable\\data', 'win32'));

    // The challenge, answered by the real router on a real socket.
    const lockedPort = Number(new URL(locked.base).port);
    const challenge = newNonce();
    const proved = await (await fetch(`${locked.base}/api/desktop/status?nonce=${challenge}`)).json();
    check('a challenge is answered with the proof for this key, nonce and port', proved.proof, instanceProof(Buffer.alloc(32, 5), challenge, lockedPort));
    ok('…which is what the launcher checks', provesInstance(proved, { key: Buffer.alloc(32, 5), nonce: challenge, port: lockedPort }));
    ok('…and fails for another port, so a relay cannot pass it on', !provesInstance(proved, { key: Buffer.alloc(32, 5), nonce: challenge, port: lockedPort + 1 }));
    ok('no challenge, no proof', pub.proof === undefined, String(pub.proof));
    const junk = await (await fetch(`${locked.base}/api/desktop/status?nonce=short`)).json();
    ok('a nonce too short to be fresh gets no proof', junk.proof === undefined, String(junk.proof));

    // The whole picture is BEHIND the gate.
    check('the full answer is not on the public router', (await fetch(`${locked.base}/api/desktop/info`)).status, 404);
    const fullRes = await fetch(`${open.base}/api/desktop/info`);
    const full = await fullRes.json().catch(() => ({}));
    check('…and the protected one serves it', full.dataDir, USER_DIR);
    ok('everything the settings panel draws is there',
        full.dbPath === `${USER_DIR}\\terramentor.db` && full.version === '9.9.9' && full.port === 3001
        && full.pid === process.pid && full.platform === process.platform && full.clients === 0
        && full.keepRunning === false && full.windowMode === 'maximized'
        && full.canStartAtLogin === false && full.startAtLogin === false
        && full.trayHosted === false && full.autostartWindow === 'hidden'
        && full.desktop === true && full.app === 'terramentor');
    ok('…including the lost-library card\'s record', full.libraryFallback?.lastDir === 'D:\\Library');

    // The heartbeat stays public, deliberately: the locked screen is a window,
    // and a window that cannot say it is there is one the shutdown rule counts
    // as closed. It discloses nothing and cannot stop the app.
    const ping = await fetch(`${locked.base}/api/desktop/ping`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: 'locked' }),
    });
    check('a locked window can still say it is there', (await ping.json()).ok, true);
    check('…and the answer tells it nothing else', (await (await fetch(`${locked.base}/api/desktop/status`)).json()).clients, undefined);

    locked.close(); open.close();
}

// A tray icon changes the LIFETIME: it is the app's presence on screen, so the
// window closing must not take the server with it — that is what makes the icon
// mean anything, and it is what keeps a phone on the tailnet served while the
// desktop window is shut. Asserted by building a second lifecycle with the
// environment the tray host sets, against a stored preference that says off.
{
    const before = process.env.TERRAMENTOR_TRAY;
    process.env.TERRAMENTOR_TRAY = '1';
    const settings = new Map([['desktop_keep_running', 'false']]);
    const d = createDesktop({
        dataDir: '/data', dbPath: '/data/terramentor.db', version: '9.9.9', port: () => 0,
        getSetting: (k, f) => settings.get(k) ?? f,
        setSetting: (k, v) => settings.set(k, v),
        onShutdown: () => {},
        now: () => 1_000_000,
    });
    const st = d.status();
    check('the status reports the tray icon', st.trayHosted, true);
    check('…and keep-running reads as on despite the stored "false"', st.keepRunning, true);
    ok('the stored preference is untouched, so unpacking the same library without a tray hands the answer back',
        settings.get('desktop_keep_running') === 'false');
    if (before === undefined) delete process.env.TERRAMENTOR_TRAY; else process.env.TERRAMENTOR_TRAY = before;

    const plain = createDesktop({
        dataDir: '/data', dbPath: '/d.db', version: '1', port: () => 0,
        getSetting: (k, f) => settings.get(k) ?? f, setSetting: () => {}, onShutdown: () => {}, now: () => 1,
    });
    check('…and without the environment it is off again', plain.status().keepRunning, false);
}

// The lost-pointer warning, on a real server: the join (both halves or
// silence), and a restore that writes the pointer file. That route WRITES, so
// it is driven against this suite's own Express on an ephemeral port, and the
// path it writes is the one the (injected) launcher record names — the route
// takes no input from the request, so the gate controls the destination by
// controlling the record.
{
    const { mkdtempSync, mkdirSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const scratch = mkdtempSync(join(tmpdir(), 'terramentor-gate-'));
    const lastDir = join(scratch, 'last-library');
    mkdirSync(lastDir, { recursive: true });
    const pointerPath = join(scratch, LIBRARY_POINTER);
    const hint = { lastDir, pointerPath };

    const lifecycle = (empty, withHint = true) => createDesktop({
        dataDir: '/data', dbPath: '/data/terramentor.db', version: '9.9.9', port: () => 0,
        getSetting: (k, f) => f, setSetting: () => {}, onShutdown: () => {},
        ...(withHint ? { libraryFallback: { lastDir, pointerPath } } : {}),
        libraryEmpty: () => empty,
        now: () => 1_000_000,
    });

    check('a library with projects carries no warning', lifecycle(false).status().libraryFallback, null);
    check('…empty alone, with no launcher record, still carries none', lifecycle(true, false).status().libraryFallback, null);
    const st = lifecycle(true).status();
    ok('fallback + empty is the warning, with the last library named',
        st.libraryFallback?.lastDir === lastDir && st.libraryFallback?.pointerPath === pointerPath);
    check('…and whether that folder is there, read at answer time', st.libraryFallback.lastDirExists, true);
    const unplugged = createDesktop({
        dataDir: '/data', dbPath: '/data/terramentor.db', version: '9.9.9', port: () => 0,
        getSetting: (k, f) => f, setSetting: () => {}, onShutdown: () => {},
        libraryFallback: { lastDir: join(scratch, 'unplugged'), pointerPath },
        libraryEmpty: () => true, now: () => 1,
    });
    check('…false when the folder is not there', unplugged.status().libraryFallback.lastDirExists, false);

    // The status is the launcher's single-instance probe; an extra field must
    // not disturb the fields it reads.
    ok('the probe fields are untouched', st.app === 'terramentor' && st.dataDir === '/data');

    const serve = async (d) => {
        const app = express();
        app.use(express.json());
        app.use(d.publicRouter);
        app.use(d.protectedRouter);
        const s = await new Promise((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
        return `http://127.0.0.1:${s.address().port}`;
    };
    const post = async (b, p) => fetch(`${b}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });

    check('restore is refused when the launcher recorded nothing', (await post(await serve(lifecycle(true, false)), '/api/desktop/restore-library')).status, 400);
    // A folder that was there at launch and is not now: the restore must not
    // write a pointer at a missing directory — the next launch would fatal.
    const goneDir = { lastDir: join(scratch, 'unplugged'), pointerPath };
    const gone = createDesktop({
        dataDir: '/data', dbPath: '/data/terramentor.db', version: '9.9.9', port: () => 0,
        getSetting: (k, f) => f, setSetting: () => {}, onShutdown: () => {},
        libraryFallback: goneDir, libraryEmpty: () => true, now: () => 1,
    });
    check('…and refused when the last folder is not there', (await post(await serve(gone), '/api/desktop/restore-library')).status, 400);

    const res = await post(await serve(lifecycle(true)), '/api/desktop/restore-library');
    const body = await res.json();
    check('restore answers ok with the library it restored', body.lastDir, lastDir);
    ok('…and writes the pointer file the reader can act on: comment and undo line',
        /# Terramentor keeps its library here/.test(readFileSync(pointerPath, 'utf8'))
        && /Delete this file/.test(readFileSync(pointerPath, 'utf8')));
    ok('…at the path the launcher recorded', body.pointerPath === pointerPath);

    rmSync(scratch, { recursive: true, force: true });
}

// The wiring, pinned in source: a decision function nobody calls warns of
// nothing, and the three halves of this feature live in three files.
{
    const lsrc = readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8');
    ok('the launcher reads its note, warns, and writes it back', lsrc.includes('libraryFallbackNotice') && lsrc.includes('LAST_LIBRARY'));
    ok('…and hands the record to the server to join with an empty library', lsrc.includes('TERRAMENTOR_LIBRARY_FALLBACK'));
    ok('the server reads the launcher record once (createApp, server/app.js)', readFileSync(join(repoRoot, 'server', 'app.js'), 'utf8').includes('libraryFallbackFromEnv()'));
    ok('the feed carries a card that reads it', readFileSync(join(repoRoot, 'src', 'components', 'feed', 'LibraryNoticeCard.tsx'), 'utf8').includes('libraryFallback'));
    const fv = readFileSync(join(repoRoot, 'src', 'components', 'feed', 'FeedView.tsx'), 'utf8');
    ok('…mounted on the empty-library screen, above the setup cards',
        fv.includes('<LibraryNoticeCard />') && fv.indexOf('<LibraryNoticeCard />') < fv.indexOf('<AiSetupCard />'));
}

// ---------------------------------------------------------------------------
console.log('\n--- the log file and the shortcut ---');
{
    const calls = [];
    const file = prepareLogFile('/data', {
        mkdir: (d) => calls.push(['mkdir', d]),
        exists: () => true,
        stat: () => ({ size: LOG_MAX_BYTES + 1 }),
        rename: (a, b) => calls.push(['rename', a, b]),
    });
    ok('log lives under <data>/logs/app.log', file.replace(/\\/g, '/').endsWith('/data/logs/app.log'));
    ok('an oversized log is rotated once', calls.some((c) => c[0] === 'rename' && c[2].endsWith('.1')));
    const calls2 = [];
    prepareLogFile('/data', { mkdir: () => {}, exists: () => true, stat: () => ({ size: 10 }), rename: (a, b) => calls2.push(b) });
    check('a small log is left alone', calls2, []);

    // Every character a PowerShell string literal can end at — the ASCII
    // quotes and the four curly single quotes PowerShell also honours — plus a
    // subexpression, in one folder name. The values are data in the script
    // (base64, decoded at run time), so none of it may appear as source text.
    const nasty = "C:\\Apps\\O’Brien‘s ‚x‛ 'y' \"z\" $(Get-Date) `n\\Terramentor.exe";
    const ps = startMenuShortcutScript({ target: nasty, workingDir: 'C:\\Apps', icon: 'C:\\Apps\\Terramentor.ico' });
    ok('no quote character from a path reaches the PowerShell source', !/[’‘‚‛]/.test(ps) && !ps.includes("'y'") && !ps.includes('$(Get-Date)'));
    ok('…while the path itself is carried whole, as data', psShown(ps).includes(`$s.Path = ${nasty}`));
    ok('…and the script is plain ASCII, which PowerShell 5.1 reads right from a BOM-less file', /^[\x00-\x7f]*$/.test(ps));
    ok('the shortcut goes in the user Start Menu', psShown(ps).includes('Start Menu\\Programs'));
    ok('the icon is set', psShown(ps).includes('$s.SetIconLocation(C:\\Apps\\Terramentor.ico, 0)'));
    ok('…and fields go through the shell\'s UTF-16 link object, never WScript.Shell', ps.includes('Shell.Application') && !ps.includes('WScript.Shell'));

    // An update is a NEW FOLDER, so a marker meaning only "done once" leaves
    // the shortcut opening the old copy. The marker names the target.
    const here = 'C:\\Apps\\Terramentor-1.0.1\\Terramentor.exe';
    const before = 'C:\\Apps\\Terramentor-1.0.0\\Terramentor.exe';
    check('no marker: the shortcut is created', startMenuShortcutAction({ marker: null, target: here, shortcutExists: false }), 'create');
    check('a marker naming this copy: nothing to do', startMenuShortcutAction({ marker: `${here}\r\n`, target: here, shortcutExists: true }), 'none');
    check('the app moved and the shortcut is there: it is pointed here', startMenuShortcutAction({ marker: before, target: here, shortcutExists: true }), 'update');
    check('the app moved and the shortcut was deleted: it stays deleted', startMenuShortcutAction({ marker: before, target: here, shortcutExists: false }), 'none');
    check('a pre-fix marker (a timestamp) with the shortcut there: one rewrite', startMenuShortcutAction({ marker: '2026-09-21T10:00:00.000Z', target: here, shortcutExists: true }), 'update');

    // One login item per user, any number of libraries: a server rewrites only
    // the item its own library owns (a scratch library under test once
    // repointed a real user's login item at itself). Every item here is the one
    // autostartPlan really writes, so the readers are tested against the
    // writers' own quoting, not a hand-made imitation of it.
    const L = desktopLib;
    const refresh = (o) => (L.loginItemRefresh ? L.loginItemRefresh(o) : 'missing');
    const lib = (dir) => (dir ? ['--data-dir', dir] : []);
    const win = (app, dir) => L.autostartPlan({ platform: 'win32', target: `${app}\\Terramentor.exe`, args: lib(dir), env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' } }).record;
    const mac = (app, dir) => L.autostartPlan({ platform: 'darwin', target: `${app}/Terramentor`, args: lib(dir), home: '/Users/u' }).contents;
    const xdg = (app, dir) => L.autostartPlan({ platform: 'linux', target: `${app}/terramentor`, args: lib(dir), home: '/home/u' }).contents;
    const OLD = 'C:\\Apps\\Terramentor-1.0.0', NEW = 'C:\\Apps\\Terramentor-1.0.1';
    const A = 'C:\\Users\\u\\Terramentor-data', B = 'D:\\Libraries\\Second';
    const shortcut = { kind: 'shortcut', platform: 'win32', exists: true, wanted: win(NEW, A), dataDir: A };
    const mine = L.shortcutMarker?.(win(OLD, A), win(OLD, A));
    check('shortcut: this library wrote it and the app moved: rewritten', refresh({ ...shortcut, marker: mine, current: win(OLD, A) }), 'rewrite');
    check('shortcut: already what this copy writes: left', refresh({ ...shortcut, marker: mine, current: win(NEW, A) }), 'none');
    // Library B rewrote the shared shortcut after A did, at any moment — the
    // same second included: it is B's, whatever the file times say.
    check('shortcut: another library wrote it after this one did: left', refresh({ ...shortcut, marker: mine, current: win(OLD, B) }), 'none');
    check('shortcut: the same, when that library runs the same copy: left', refresh({ ...shortcut, marker: mine, current: win(NEW, B) }), 'none');
    check('shortcut: changed by hand since this library wrote it: left', refresh({ ...shortcut, marker: mine, current: L.shortcutRecord({ arguments: `--data-dir "${A}" --autostart --port 4000`, workingDir: OLD }) }), 'none');
    check('shortcut: the person removed it: not put back', refresh({ ...shortcut, exists: false, marker: mine, current: null }), 'none');
    check('shortcut: unreadable: left', refresh({ ...shortcut, marker: mine, current: null }), 'none');
    // Markers written before this rule hold the PowerShell script that made the
    // shortcut. They are read as no marker, so an update still reaches those
    // installs through the item's own --data-dir.
    const script = L.autostartPlan({ platform: 'win32', target: `${OLD}\\Terramentor.exe`, args: lib(A), env: { APPDATA: 'C:\\x' } }).script;
    // An older copy's writer stored a different string than it was given (a
    // character outside the ANSI code page, so the item opens a folder that is
    // not the library): the item is still this library's, and even the same
    // copy rewrites it, once. A marker whose records agree is left alone.
    const lossy = L.shortcutRecord({ arguments: '--data-dir C:\\lib\\cafe --autostart', workingDir: OLD });
    const asked = L.shortcutRecord({ arguments: '--data-dir C:\\lib\\café --autostart', workingDir: OLD });
    const ansiMarker = JSON.stringify({ wrote: asked, holds: lossy }); // as the ANSI writer left it
    check('shortcut an older writer stored differently, same copy: repaired', refresh({ ...shortcut, wanted: asked, marker: ansiMarker, current: lossy }), 'rewrite');
    check('…and after an update: rewritten', refresh({ ...shortcut, wanted: win(NEW, A), marker: ansiMarker, current: lossy }), 'rewrite');
    check('…but not once someone else wrote the item since', refresh({ ...shortcut, wanted: asked, marker: ansiMarker, current: win(OLD, B) }), 'none');
    // The repair writes a marker of its own; were Windows still to store
    // something else, the same copy must not rewrite it at every start.
    check('a UTF-16 write that still came back different, same copy: left', refresh({ ...shortcut, wanted: asked, marker: L.shortcutMarker?.(asked, lossy), current: lossy }), 'none');
    check('…and after an update: rewritten', refresh({ ...shortcut, wanted: win(NEW, A), marker: L.shortcutMarker?.(asked, lossy), current: lossy }), 'rewrite');
    // The empty shortcut the script starts from, checked here on every
    // platform: a header-only link the reader takes, with no fields.
    const emptyLnk = Buffer.from((L.autostartPlan({ platform: 'win32', target: 'C:\\t.exe', args: [], env: { APPDATA: 'C:\\x' } }).script
        .match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)\)\s*\}/) || [])[1] || '', 'base64');
    check('the empty shortcut is a header and a terminal block', [emptyLnk.length, emptyLnk.length && emptyLnk.readUInt32LE(0), emptyLnk.length && L.readShortcut?.(emptyLnk)], [80, 0x4C, {}]);
    check('shortcut, older marker (a script), naming this library: rewritten', refresh({ ...shortcut, marker: script, current: win(OLD, A) }), 'rewrite');
    check('shortcut, older marker (a script), naming another library: left', refresh({ ...shortcut, marker: script, current: win(OLD, B) }), 'none');
    check('shortcut, no marker, this library in other letter case: adopted', refresh({ ...shortcut, current: win(OLD, A.toUpperCase()) }), 'rewrite');
    check('shortcut, no marker, a library whose path starts with this one: left', refresh({ ...shortcut, current: win(OLD, `${A}-old`) }), 'none');
    check('shortcut, no marker, the default library while this one is named: left', refresh({ ...shortcut, current: win(OLD, null) }), 'none');
    // An item written before --data-dir was pinned opens whatever ITS copy
    // resolves with no flag (unpinnedOf, given that copy's folder).
    const opensFrom = (map) => (root) => map[root] ?? null;
    check('shortcut naming no library, whose copy opens this one: rewritten', refresh({ ...shortcut, marker: script, current: win(OLD, null), unpinnedOf: opensFrom({ [OLD]: A.toLowerCase() }) }), 'rewrite');
    check('shortcut naming no library, whose copy opens another one: left', refresh({ ...shortcut, marker: script, current: win(OLD, null), unpinnedOf: opensFrom({ [OLD]: B }) }), 'none');
    // Another copy with a data folder of its own, while this copy has one too:
    // resolved from THIS copy, the old item looked like this library's.
    check('shortcut naming no library, another copy with its own data: left', refresh({
        ...shortcut, wanted: win(NEW, `${NEW}\\data`), dataDir: `${NEW}\\data`, current: win(OLD, null),
        unpinnedOf: opensFrom({ [OLD]: `${OLD}\\data`, [NEW]: `${NEW}\\data` }),
    }), 'none');
    check('shortcut naming no library whose copy cannot be told: left', refresh({ ...shortcut, current: L.shortcutRecord({ arguments: '--autostart', workingDir: '' }), unpinnedOf: () => A }), 'none');
    check('a shortcut item starts the app in its working folder', L.loginItemRoot?.('shortcut', win(OLD, null), 'win32'), OLD);
    check('…and a checkout\'s, in the folder above its launcher script', L.loginItemRoot?.('shortcut', L.shortcutRecord({ arguments: '"C:\\src\\tm\\desktop\\wrappers\\launch-hidden.vbs" "C:\\node\\node.exe" "C:\\src\\tm\\desktop\\launcher.js" --autostart', workingDir: 'C:\\src\\tm' }), 'win32'), 'C:\\src\\tm');
    {
        // What a copy opens with no flag, from that copy's folder.
        const home = '/home/u', env = {};
        const has = (...paths) => (p) => paths.includes(p.replace(/\\/g, '/'));
        const of = (root, exists) => L.unpinnedLibraryOf?.(root, { platform: 'linux', env, home, exists, readFile: () => '' });
        const perUser = L.userDataDir({ platform: 'linux', env, home });
        check('a copy with its own data folder opens that one', of('/apps/old', has('/apps/old', '/apps/old/data', '/apps/old/build.json')), join('/apps/old', 'data'));
        check('an installed copy without one opens the per-user library', of('/apps/old', has('/apps/old', '/apps/old/build.json')), perUser);
        check('a copy that is gone resolves as an installed copy', of('/apps/gone', has()), perUser);
        check('a checkout opens the folder under its server/', of('/src/tm', has('/src/tm')), join('/src/tm', 'server'));
        check('no copy, no library', of(null, has()), null);
    }
    // The working folder is the app's folder whatever machine builds the plan:
    // on Linux a host dirname turned every copy's into '.', so an update
    // looked like no change at all.
    check('a Windows plan names its app folder on any machine', JSON.parse(win(OLD, A)).workingDir, OLD);

    const plist = { kind: 'plist', platform: 'darwin', exists: true, wanted: mac('/Apps/new', '/lib/a'), dataDir: '/lib/a' };
    check('plist still as this library wrote it: rewritten', refresh({ ...plist, marker: mac('/Apps/old', '/lib/a'), current: mac('/Apps/old', '/lib/a') }), 'rewrite');
    check('plist rewritten since by another library: left', refresh({ ...plist, marker: mac('/Apps/old', '/lib/a'), current: mac('/Apps/old', '/lib/b') }), 'none');
    check('plist from before markers, naming this library: adopted', refresh({ ...plist, current: mac('/Apps/old', '/lib/a') }), 'rewrite');
    check('plist from before markers, naming /lib/ab while this is /lib/a: left', refresh({ ...plist, current: mac('/Apps/old', '/lib/ab') }), 'none');
    check('plist from before markers, this library with a trailing slash: adopted', refresh({ ...plist, current: mac('/Apps/old', '/lib/a/') }), 'rewrite');
    check('plist for the default library, server on a named one: left', refresh({ ...plist, current: mac('/Apps/old', null) }), 'none');
    check('plist where neither names a library: adopted', refresh({ ...plist, wanted: mac('/Apps/new', null), dataDir: null, current: mac('/Apps/old', null) }), 'rewrite');
    const macNode = (app, dir) => L.autostartPlan({ platform: 'darwin', target: `${app}/runtime/node`, args: [`${app}/desktop/launcher.js`, ...lib(dir)], home: '/Users/u' }).contents;
    check('plist naming no library, whose copy opens this one: adopted', refresh({ ...plist, current: macNode('/Apps/old', null), unpinnedOf: opensFrom({ '/Apps/old': '/lib/a/' }) }), 'rewrite');
    check('plist naming no library and no launcher script: left', refresh({ ...plist, current: mac('/Apps/old', null), unpinnedOf: () => '/lib/a' }), 'none');

    const odd = '/home/u/My "Study" & <notes> 100% $HOME `x` \\ end';
    const entry = { kind: 'desktop-entry', platform: 'linux', exists: true, wanted: xdg('/opt/new app', odd), dataDir: odd };
    check('.desktop entry naming this library through every escape: adopted', refresh({ ...entry, current: xdg('/opt/old app', odd) }), 'rewrite');
    check('.desktop entry naming the folder this one sits in: left', refresh({ ...entry, current: xdg('/opt/old app', '/home/u') }), 'none');
    check('.desktop entry naming a longer path that starts with this one: left', refresh({ ...entry, current: xdg('/opt/old app', `${odd}2`) }), 'none');

    // The readers undo the writers exactly, for the characters each format escapes.
    const awkward = ['C:\\Program Files\\Terra mentor\\', 'a"b', 'end\\\\', 'tab\there', '', 'plain', 'x\\"y', '\\\\server\\share\\lib'];
    check('windowsArgs reads back what windowsArg wrote', L.windowsArgs?.(awkward.map(L.windowsArg).join(' ')), awkward);
    const posixAwkward = [odd, '50% off', 'semi;colon', "it's", '~/home', 'a  b'];
    check('a .desktop Exec line reads back to its arguments', L.loginItemArgs?.('desktop-entry', L.autostartPlan({ platform: 'linux', target: '/t', args: posixAwkward, home: '/h' }).contents), ['/t', ...posixAwkward, '--autostart']);
    check('a plist reads back to its arguments', L.loginItemArgs?.('plist', L.autostartPlan({ platform: 'darwin', target: '/t', args: posixAwkward, home: '/h' }).contents), ['/t', ...posixAwkward, '--autostart']);
    check('the library is the value after --data-dir, never a prefix', [L.dataDirOf?.(['x', '--data-dir', '/a']), L.dataDirOf?.(['x']), L.sameLibrary?.('/lib/a', '/lib/ab', 'linux')], ['/a', null, false]);

    // Real shortcuts, written by Windows into a scratch Startup folder (never a
    // checked-in .lnk: a real one carries the machine's name and the user's id).
    if (process.platform === 'win32') {
        // The scratch folder's own name is outside every code page too: it
        // stands in for a profile folder named that way (APPDATA, TEMP).
        const scratchLnk = mkdtempSync(join(tmpdir(), 'terramentor-lnk-Ωμέγα 学-'));
        // Every per-user folder points into the scratch one, so nothing this
        // PowerShell does can reach the person's real Startup folder.
        const scratchEnv = { ...process.env, APPDATA: scratchLnk, LOCALAPPDATA: scratchLnk, HOME: scratchLnk, USERPROFILE: scratchLnk, TEMP: scratchLnk, TMP: scratchLnk };
        const write = (target, dir, icon = null) => {
            const plan = L.autostartPlan({ platform: 'win32', target, args: lib(dir), icon, env: { APPDATA: scratchLnk } });
            const ps = join(scratchLnk, 'make.ps1');
            writeFileSync(ps, plan.script, 'utf8');
            const made = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps],
                { env: scratchEnv, windowsHide: true, encoding: 'utf8' });
            const buf = made.status === 0 && existsSync(plan.path) ? readFileSync(plan.path) : null;
            const fields = buf ? L.readShortcut?.(buf) : null;
            return { plan, status: made.status, buf, fields, holds: fields ? L.shortcutRecord(fields) : null, printed: L.savedShortcutRecord?.(made.stdout) ?? null };
        };
        try {
            // Characters every code page has: Windows stores them as given.
            const plain = write('C:\\Apps\\Terra mentor 1.0\\Terramentor.exe', 'C:\\Users\\u\\My "library"\\');
            check('Windows wrote the scratch shortcut', plain.status, 0);
            check('the .lnk reader sees what the plan asked for', plain.holds, plain.plan.record);
            check('…and the library in it', plain.holds && L.dataDirOf(L.windowsArgs(JSON.parse(plain.holds).arguments)), 'C:\\Users\\u\\My "library"\\');
            check('the writing script reports what the file holds', plain.printed, plain.holds);
            check('…and it opens minimised (show command 7)', plain.buf?.readUInt32LE(0x3C), 7);
            // A person's own change to the shortcut (here a hotkey, Ctrl+Shift+T)
            // survives the app rewriting its fields.
            if (plain.buf) {
                plain.buf.writeUInt16LE(0x0354, 0x40);
                writeFileSync(plain.plan.path, plain.buf);
            }
            const again = write('C:\\Apps\\Terra mentor 1.1\\Terramentor.exe', 'C:\\Users\\u\\My "library"\\');
            check('a rewrite keeps the hotkey someone set on the shortcut', again.buf?.readUInt16LE(0x40), 0x0354);
            check('…while taking the new app folder', again.holds, again.plan.record);
            // Characters no single ANSI code page holds: Greek and Chinese
            // beside Cyrillic and a Latin accent. Written through the ANSI
            // page, the library came back as `?????` (a login item opening a
            // folder that does not exist) and an app folder named this way got
            // no shortcut at all. Every character must arrive as given.
            const icon = 'C:\\Apps\\Τέρρα 中文 é\\Terramentor.ico';
            const anyPage = write('C:\\Apps\\Τέρρα 中文 é\\Terramentor.exe', 'C:\\Users\\u\\Βιβλιοθήκη 学习 Мой café', icon);
            check('a path outside every code page: Windows wrote the shortcut', anyPage.status, 0);
            check('…holding the app folder and the library exactly', anyPage.holds, anyPage.plan.record);
            check('…and the icon', anyPage.fields?.icon, icon);
            check('…and the script reports exactly that', anyPage.printed, anyPage.plan.record);
            const libOnly = write('C:\\Apps\\Terramentor\\Terramentor.exe', 'C:\\Users\\u\\Βιβλιοθήκη 学习');
            check('a plain app folder with such a library: the library arrives exactly', libOnly.holds, libOnly.plan.record);
            // A file in its place that is not a shortcut (cut short to nothing)
            // is replaced, not left failing at every write.
            writeFileSync(libOnly.plan.path, Buffer.alloc(0));
            const fromBroken = write('C:\\Apps\\Terramentor\\Terramentor.exe', 'C:\\Users\\u\\lib');
            check('an empty file where the shortcut goes is replaced by one', [fromBroken.status, fromBroken.holds], [0, fromBroken.plan.record]);
        } finally {
            rmSync(scratchLnk, { recursive: true, force: true });
        }
    }
    check('anything that is not a shortcut reads as none', [L.readShortcut?.(null), L.readShortcut?.(Buffer.from('not a link at all, long enough to pass the size check......................'))], [null, null]);
}

// ---------------------------------------------------------------------------
// How the window opens, and whether the app opens itself.
//
// Both are decided before there is a window to ask: Chromium takes the window
// state as a launch flag and cannot be told afterwards from inside the page,
// and a login item is a command line written to disk. So both are pure
// functions of their inputs here, and every platform's answer is read from this
// one — the Linux and macOS paths are otherwise only exercised by somebody on
// that OS noticing it did not work.
console.log('\n--- how the window opens, and starting at login ---');
{
    check('three modes, and no fourth that means anything', WINDOW_MODES, ['window', 'maximized', 'fullscreen']);
    // A first start fills the screen: a 1280x860 window on a laptop is most of
    // it anyway, and on a big monitor it opened as a box in the corner.
    check('maximised is the default', DEFAULT_WINDOW_MODE, 'maximized');
    check('…so a launch that names no mode asks for it',
        browserArgs('http://x', '/p').filter((a) => a.startsWith('--start-') || a.startsWith('--window-size')), ['--start-maximized']);
    const plain = browserArgs('http://x', '/p', 'window');
    const flags = (args) => args.filter((a) => a === '--start-maximized' || a === '--start-fullscreen');
    check('a plain window asks for neither flag', flags(plain), []);
    check('maximized asks for exactly one', flags(browserArgs('http://x', '/p', 'maximized')), ['--start-maximized']);
    check('fullscreen asks for exactly one', flags(browserArgs('http://x', '/p', 'fullscreen')), ['--start-fullscreen']);
    ok('an unknown mode is a plain window, not a crash', flags(browserArgs('http://x', '/p', 'kiosk-ish')).length === 0);
    ok('the app flag and the dedicated profile survive either', browserArgs('http://x', '/p', 'fullscreen').includes('--app=http://x'));

    // The size and the state are EXCLUSIVE. Sending both lets the size win, in
    // Edge — so `maximized` would open a 1280x860 window on a 2560x1440 screen.
    const sized = (args) => args.filter((a) => a.startsWith('--window-size'));
    check('a plain window asks for a size', sized(plain), [`--window-size=${WINDOW_SIZE}`]);
    check('maximized asks for NO size', sized(browserArgs('http://x', '/p', 'maximized')), []);
    check('fullscreen asks for NO size', sized(browserArgs('http://x', '/p', 'fullscreen')), []);
    ok('an unknown mode still gets a size, because it is a plain window',
        sized(browserArgs('http://x', '/p', 'kiosk-ish')).length === 1);
    for (const mode of WINDOW_MODES) {
        ok(`${mode}: exactly one of size-or-state reaches the command line`,
            sized(browserArgs('http://x', '/p', mode)).length + flags(browserArgs('http://x', '/p', mode)).length === 1);
    }

    const win = autostartPlan({
        platform: 'win32', target: 'C:\\Program Files\\Terramentor\\Terramentor.exe', args: [],
        workingDir: 'C:\\Program Files\\Terramentor', icon: 'C:\\Program Files\\Terramentor\\Terramentor.ico',
        env: { APPDATA: 'C:\\Users\\x\\AppData\\Roaming' },
    });
    ok('Windows: a shortcut in the Startup folder, not a registry write', win.supported && win.kind === 'shortcut'
        && win.path.replace(/\\/g, '/').endsWith('Start Menu/Programs/Startup/Terramentor.lnk'));
    ok('…written by a script that names the exe', psShown(win.script).includes('Terramentor.exe'));
    ok('…and opens minimized, so a checkout\'s console is not the first thing on screen at sign-in',
        win.script.includes('$s.ShowCommand = 7'));

    const winArgs = autostartPlan({
        platform: 'win32', target: 'C:\\node.exe', args: ['C:\\My Apps\\launcher.js'],
        env: { APPDATA: 'C:\\Users\\x\\AppData\\Roaming' },
    });
    ok('…and quotes an argument containing a space, which a bare path loses at it',
        psShown(winArgs.script).includes('"C:\\My Apps\\launcher.js"'));

    // The shortcut's Arguments are one Windows command line, split by the
    // program it starts. A library at a drive root ends in a backslash, and
    // quoted naively (`"E:\ lib\"`) that backslash escapes the closing quote.
    const rootArgs = ['D:\\app\\launcher.js', '--data-dir', 'E:\\My Library\\', 'say "hi"', '', 'plain'];
    const rootPlan = autostartPlan({ platform: 'win32', target: 'C:\\node.exe', args: rootArgs, env: { APPDATA: 'C:\\Users\\x\\AppData\\Roaming' } });
    const argLine = (psShown(rootPlan.script).match(/^\$s\.Arguments = (.*)$/m) || [])[1] || '';
    check('every argument comes back whole from the shortcut\'s command line, a trailing backslash and a quote included',
        splitWindowsCommandLine(argLine), [...rootArgs, '--autostart']);
    for (const s of ['E:\\', 'C:\\a b\\\\', 'x\\"y', '\\\\server\\share\\', 'a"b c', '']) {
        check(`windowsArg round-trips ${JSON.stringify(s)}`, splitWindowsCommandLine(`prog ${windowsArg(s)}`).slice(1), [s]);
    }

    // What the login item is asked to RUN. A command line inherits nothing from
    // the run that wrote it — no `.env` a package script passed to node, no
    // exported DATA_DIR — so the library has to be named in it. Without that the
    // copy that opens at sign-in resolves the data directory afresh, lands on the
    // historical layout, and shows an empty library beside the real one.
    // …and it must not open a CONSOLE while it does. node.exe is a console
    // program: a login item naming it puts a console window on screen at every
    // sign-in, and that window is not a log viewer to be closed — it IS the
    // server, so tidying it away stops the app.
    const SHIM = 'D:\\app\\desktop\\wrappers\\launch-hidden.vbs';
    const WSCRIPT = 'C:\\Windows\\System32\\wscript.exe';
    const fromCheckout = launchCommand({
        platform: 'win32', packaged: false, appRoot: 'D:\\app',
        execPath: 'C:\\Program Files\\nodejs\\node.exe', scriptPath: 'D:\\app\\desktop\\launcher.js',
        dataDir: 'D:\\Terramentor-data',
        env: { SystemRoot: 'C:\\Windows' }, exists: (p) => p === SHIM || p === WSCRIPT,
    });
    check('a checkout goes through the windowless shim, and still names node, the script and the library',
        [fromCheckout.target, ...fromCheckout.args],
        [WSCRIPT, SHIM, 'C:\\Program Files\\nodejs\\node.exe', 'D:\\app\\desktop\\launcher.js', '--data-dir', 'D:\\Terramentor-data']);
    ok('…and says it opens no console', fromCheckout.console === false);
    ok('the shim the checkout path names is really in the tree',
        existsSync(join(repoRoot, 'desktop', 'wrappers', 'launch-hidden.vbs')));

    const noShim = launchCommand({
        platform: 'win32', packaged: false, appRoot: 'D:\\app',
        execPath: 'C:\\node.exe', scriptPath: 'D:\\app\\desktop\\launcher.js', dataDir: 'D:\\lib',
        env: { SystemRoot: 'C:\\Windows' }, exists: () => false,
    });
    check('with no shim to reach, it falls back to node itself',
        [noShim.target, ...noShim.args], ['C:\\node.exe', 'D:\\app\\desktop\\launcher.js', '--data-dir', 'D:\\lib']);
    ok('…and SAYS that one opens a console, rather than quietly being the old bug', noShim.console === true);

    const fromPackaged = launchCommand({
        platform: 'win32', packaged: true, appRoot: 'C:\\Apps\\Terramentor',
        execPath: 'C:\\node.exe', scriptPath: 'C:\\Apps\\Terramentor\\desktop\\launcher.js',
        dataDir: 'C:\\Users\\x\\AppData\\Local\\Terramentor',
        exists: (p) => p === 'C:\\Apps\\Terramentor\\Terramentor.exe',
    });
    check('a packaged copy names its own exe, and the library just the same',
        [fromPackaged.target, ...fromPackaged.args],
        ['C:\\Apps\\Terramentor\\Terramentor.exe', '--data-dir', 'C:\\Users\\x\\AppData\\Local\\Terramentor']);
    ok('…which is the windowless one with the tray icon', fromPackaged.console === false);
    const cmdOnly = launchCommand({
        platform: 'win32', packaged: true, appRoot: 'C:\\Apps\\T', execPath: 'C:\\node.exe',
        scriptPath: 'C:\\Apps\\T\\desktop\\launcher.js', dataDir: null,
        exists: (p) => p === 'C:\\Apps\\T\\Terramentor.cmd',
    });
    check('a build whose C# compiler was unavailable falls back to the .cmd', cmdOnly.target, 'C:\\Apps\\T\\Terramentor.cmd');
    ok('…and that one is declared a console launch, because it is', cmdOnly.console === true);
    // …which the updater cannot start: Node's spawn refuses a .cmd without a
    // shell (EINVAL), so after an update it runs what the .cmd runs.
    check('the updater relaunches a .cmd copy as the bundled node on the launcher script',
        relaunchCommand({ target: cmdOnly.target, args: ['--data-dir', 'D:\\lib', '--no-window'] },
            { execPath: 'C:\\Apps\\T\\runtime\\node.exe', scriptPath: 'C:\\Apps\\T\\desktop\\launcher.js' }),
        { target: 'C:\\Apps\\T\\runtime\\node.exe', args: ['C:\\Apps\\T\\desktop\\launcher.js', '--data-dir', 'D:\\lib', '--no-window'] });
    check('…and leaves the windowless exe as it is, tray icon and all',
        relaunchCommand({ target: fromPackaged.target, args: fromPackaged.args }, { execPath: 'n', scriptPath: 's' }),
        { target: fromPackaged.target, args: fromPackaged.args });
    ok('…which is what the plan the launcher hands the updater uses',
        /relaunch:\s*relaunchCommand\(/.test(readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8')));

    const legacy = launchCommand({
        platform: 'linux', packaged: false, appRoot: '/app',
        execPath: '/usr/bin/node', scriptPath: '/app/desktop/launcher.js', dataDir: null,
    });
    check('…and a run with no data directory of its own pins nothing, so the historical layout still resolves',
        [legacy.target, ...legacy.args], ['/usr/bin/node', '/app/desktop/launcher.js']);
    ok('the pinned path survives into the shortcut, quoted against its spaces',
        psShown(autostartPlan({
            platform: 'win32', target: 'C:\\node.exe',
            args: ['D:\\app\\launcher.js', '--data-dir', 'D:\\My Files\\Study Library'],
            env: { APPDATA: 'C:\\Users\\x\\AppData\\Roaming' },
        }).script).includes('--data-dir "D:\\My Files\\Study Library"'));

    const mac = autostartPlan({
        platform: 'darwin', target: '/usr/local/bin/node', args: ['/Apps/launcher.js'], home: '/Users/x',
    });
    ok('macOS: a LaunchAgent plist in the user library', mac.supported && mac.kind === 'plist'
        && mac.path === '/Users/x/Library/LaunchAgents/com.terramentor.app.plist');
    ok('…that runs at load and names both parts of the command',
        mac.contents.includes('<key>RunAtLoad</key>') && mac.contents.includes('<string>/Apps/launcher.js</string>'));

    const linux = autostartPlan({
        platform: 'linux', target: '/usr/bin/node', args: ['/apps/launcher.js'], home: '/home/x', env: {},
    });
    ok('Linux: an XDG autostart entry', linux.supported && linux.kind === 'desktop-entry'
        && linux.path === '/home/x/.config/autostart/terramentor.desktop');
    ok('…honouring XDG_CONFIG_HOME when it is set',
        autostartPlan({ platform: 'linux', target: '/usr/bin/node', home: '/home/x', env: { XDG_CONFIG_HOME: '/cfg' } })
            .path === '/cfg/autostart/terramentor.desktop');
    ok('…and not opening a terminal', linux.contents.includes('Terminal=false'));

    // The refusals. Each of these would otherwise write a login item that fails
    // every morning with nothing on screen to say why.
    ok('no launch target: not supported, and it says why', autostartPlan({ platform: 'win32', env: {} }).supported === false);
    ok('Windows with no APPDATA: not supported', autostartPlan({ platform: 'win32', target: 'x.exe', env: {} }).supported === false);
    ok('a home-less unix account: not supported', autostartPlan({ platform: 'linux', target: '/x', env: {}, home: '' }).supported === false);

    // Every login item says it IS one, on all three platforms. The run it starts
    // has a decision no other run has — whether to put a window on screen — and
    // it can only know to make it from the command line it was given.
    ok('Windows: the login item marks itself as one', psShown(win.script).includes('--autostart'));
    ok('macOS: the login item marks itself as one', mac.contents.includes('<string>--autostart</string>'));
    ok('Linux: the login item marks itself as one', /Exec=.*--autostart/.test(linux.contents));
    ok('…and it is added to whatever the launcher already pins, not instead of it',
        autostartPlan({
            platform: 'linux', target: '/usr/bin/node', args: ['/apps/launcher.js', '--data-dir', '/lib'], home: '/home/x', env: {},
        }).contents.includes('Exec=/usr/bin/node /apps/launcher.js --data-dir /lib --autostart'));

    // The Exec line by the Desktop Entry Specification: an argument with a
    // reserved character is double-quoted, `"` `` ` `` `$` `\` inside take a
    // backslash, the value's own string escape then doubles every backslash,
    // and a literal `%` is `%%` (a lone one starts a field code).
    const oddExec = autostartPlan({
        platform: 'linux', target: '/opt/my "apps"/node', home: '/home/x', env: {},
        args: ['/home/x/$HOME`id`/back\\slash/launcher.js', '--data-dir', '/data/100%'],
    });
    check('Linux: every reserved character in a path is escaped in Exec',
        (oddExec.contents.match(/^Exec=(.*)$/m) || [])[1],
        '"/opt/my \\\\"apps\\\\"/node" "/home/x/\\\\$HOME\\\\`id\\\\`/back\\\\\\\\slash/launcher.js" --data-dir /data/100%% --autostart');
    ok('…and a backslash in the icon path is written as the spec asks',
        autostartPlan({ platform: 'linux', target: '/n', icon: '/a\\b.png', home: '/home/x', env: {} }).contents.includes('Icon=/a\\\\b.png'));
    const brokenLine = autostartPlan({ platform: 'linux', target: '/usr/bin/node', args: ['/lib\nX-Injected=1'], home: '/home/x', env: {} });
    ok('a path holding a line break is refused, never written as a second key', brokenLine.supported === false && !brokenLine.contents, JSON.stringify(brokenLine));

    // The same rules on the other three ways in.
    const launcherText = readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8');
    ok('the window-closing PowerShell gets the profile path from its environment, not its source',
        launcherText.includes('$env:TERRAMENTOR_APP_PROFILE') && /TERRAMENTOR_APP_PROFILE: appProfile/.test(launcherText)
        && !/appProfile\.replace\(\/'\/g/.test(launcherText));
    const installer = readFileSync(join(repoRoot, 'desktop', 'wrappers', 'install-desktop-entry.sh'), 'utf8');
    const heredoc = installer.slice(installer.indexOf("<<'DESKTOP'"), installer.lastIndexOf('\nDESKTOP'));
    ok('the Linux menu installer\'s here-document is quoted and expands nothing',
        installer.includes("<<'DESKTOP'") && heredoc.length > 0 && !heredoc.includes('$'));
    ok('…and it escapes the folder for Exec and refuses a line break', /EXEC_ARG=.*sed/.test(installer) && /line break/.test(installer));
    const csText = readFileSync(join(repoRoot, 'desktop', 'wrappers', 'Launcher.cs'), 'utf8');
    ok('the tray launcher quotes node\'s arguments by Windows\' backslash rule',
        /static string QuoteArg/.test(csText) && (csText.match(/Launcher\.QuoteArg\(/g) || []).length >= 4
        && !csText.includes('.Replace("\\"", "\\\\\\"")'));
    // The updater reads a tray that ends with 0 as a start handed to a running
    // copy and waits for it (updater.js waitHealthy): a server that failed must not end it with 0.
    ok('the tray ends with the server\'s own code when the server failed, and never 0 after its error box',
        /return app\.ExitCode;/.test(csText) && !/Application\.Run\(app\);[\s\S]{0,120}?return 0;/.test(csText)
        && /code = server\.ExitCode/.test(csText) && /why != null && code == 0\) code = 1/.test(csText)
        && /\bExitCode = code;/.test(csText));
    // The tray inherits the updater's mark on its own start; a person's Open must not pass it on.
    // Open goes through Launcher.StartHidden, the same start a second launch
    // with a file to open makes, so the mark is dropped there.
    const bodyOf = (head) => {
        const at = csText.indexOf(head);
        return at < 0 ? '' : csText.slice(at, csText.indexOf('Process.Start(psi)', at));
    };
    const openWindowAt = csText.indexOf('void OpenWindow()');
    const openWindowSrc = openWindowAt < 0 ? '' : csText.slice(openWindowAt, csText.indexOf('\n    }', openWindowAt));
    ok('the tray\'s Open starts the launcher without the updater\'s start mark',
        /Launcher\.StartHidden\(/.test(openWindowSrc)
        && /psi\.EnvironmentVariables\.Remove\("TERRAMENTOR_UPDATER_START"\)/.test(bodyOf('public static void StartHidden(')));
    ok('…and so does the hidden-start shim', /Function Quote\(arg\)/.test(readFileSync(join(repoRoot, 'desktop', 'wrappers', 'launch-hidden.vbs'), 'utf8')));
}

// ---------------------------------------------------------------------------
// Whether a sign-in start puts a window on screen.
//
// The trap this guards is a setting that makes the app VANISH. Coming up with
// no window is only safe where something else is on screen to open one — the
// tray icon, which exists on packaged Windows and nowhere else. On a checkout,
// on macOS and on Linux the same preference has to be ignored, or turning it on
// leaves a running server with no way back to it short of typing the address.
console.log('\n--- does a sign-in start open a window? ---');
{
    check('two answers, and the quiet one is the default', AUTOSTART_WINDOW_MODES, ['show', 'hidden']);
    const w = (o) => shouldOpenWindow({ wantWindow: true, ...o });
    ok('an ordinary launch opens a window', w({}));
    ok('…even where the preference says hidden, because it is not a sign-in run',
        w({ autostartWindow: 'hidden', trayHosted: true }));
    ok('a sign-in run behind a tray icon honours "hidden"',
        !w({ autostart: true, autostartWindow: 'hidden', trayHosted: true }));
    ok('…and honours "show" just as much',
        w({ autostart: true, autostartWindow: 'show', trayHosted: true }));
    ok('a sign-in run with NO tray icon opens a window whatever the preference says',
        w({ autostart: true, autostartWindow: 'hidden', trayHosted: false }));
    ok('--no-window still beats everything: the build check must open nothing',
        !shouldOpenWindow({ wantWindow: false, autostart: false, autostartWindow: 'show', trayHosted: true }));
    ok('an unreadable preference is treated as hidden only where hiding is safe',
        !w({ autostart: true, autostartWindow: undefined, trayHosted: true })
        && w({ autostart: true, autostartWindow: undefined, trayHosted: false }));
}

// ---------------------------------------------------------------------------
// The tray's open path, pinned in source.
//
// Three faults this suite's behavioural checks cannot see: the browser spawn carried
// `windowsHide`, which puts SW_HIDE in the child's STARTUPINFO — a fresh Edge
// then boots its first `--app` window INVISIBLE (IsWindowVisible false; the
// same command line without the flag shows the window), so "open" looks like
// nothing happened; the transient "already running" open armed the quit-time
// profile kill before exiting, closing the window it had just opened; and the
// tray itself wired only DoubleClick, so a plain click did nothing.
console.log('\n--- the tray open path in source ---');
{
    const src = readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8');
    // The spawn inside openWindow: the browser itself, or macOS `open` on it.
    const spawnMatch = (src.match(/function openWindow\([\s\S]*?\r?\n}\r?\n/)?.[0] || '').match(/spawn\(cmd,[^;]+/);
    ok('the browser spawn is there to pin', !!spawnMatch);
    ok('…and it hides nothing — a GUI window is this call\'s product',
        !!spawnMatch && !spawnMatch[0].includes('windowsHide'));
    // Who arms the quit-time profile kill. Not openWindow: the transient
    // "already running" open goes through it and exits at once. And not only
    // when this run opened a window: a sign-in run with none serves windows
    // later launches open, and left them standing when it exited for an
    // update — the old window reloaded onto the new version beside the new
    // version's own, two windows.
    const opener = src.match(/function openWindow\([\s\S]*?\r?\n}\r?\n/);
    ok('openWindow is there to pin', !!opener);
    ok('…and it arms no quit-time profile kill (the transient open goes through it)',
        !!opener && !/appProfile/.test(opener[0]));
    ok('it is armed in exactly one place (the declaration aside)',
        (src.match(/\bappProfile\s*(?:\?\?|\|\||&&)?=(?!=)/g) || []).length === 2);
    const main = src.slice(src.indexOf('// --- main'));
    const at = (needle) => main.indexOf(needle);
    const armAt = main.search(/appProfile\s*=\s*profileDir/);
    const anchors = { exit: at('process.exitCode = 0;'), ready: at('serverReady'), check: at('Check OK'), window: at('if (wantWindow) {') };
    ok('the anchors the next two checks measure from are all there', Object.values(anchors).every(i => i > -1) && armAt > -1);
    ok('the launcher that runs the server arms it: after the already-running exit, the start and the --check return',
        armAt > anchors.exit && armAt > anchors.ready && armAt > anchors.check);
    ok('…on every such run, not only one asked for a window (a --no-window run serves later windows too)',
        armAt > -1 && armAt < anchors.window);
    // -ErrorAction SilentlyContinue let a stop that failed exit 0, so the
    // warning below it never fired.
    ok('a window that would not close is reported: the stop throws, the command exits 1, the log says so',
        /Stop-Process -Id \$id -Force -ErrorAction Stop/.test(src) && /if \(\$failed\) \{ exit 1 \}/.test(src)
        && !/Stop-Process[^}]*SilentlyContinue/.test(src) && /Could not close the app's windows/.test(src));

    const cs = readFileSync(join(repoRoot, 'desktop', 'wrappers', 'Launcher.cs'), 'utf8');
    ok('the tray answers a plain click, not only DoubleClick', /tray\.MouseClick\s*\+=/.test(cs));
    ok('…and the double-click itself (its second press-up arrives as another event)', /tray\.MouseDoubleClick\s*\+=/.test(cs));
    ok('…and the notification the user clicks', /tray\.BalloonTipClicked\s*\+=/.test(cs));
    // NotifyIcon raises Click for EVERY button, so a button-blind handler opens
    // a window on the right button — the one that already draws Open and Quit.
    ok('a pointer gesture opens a window only on the LEFT button',
        /MouseClick[\s\S]{0,200}?e\.Button\s*==\s*MouseButtons\.Left[\s\S]{0,60}?OpenWindowClick/.test(cs)
        && /MouseDoubleClick[\s\S]{0,200}?e\.Button\s*==\s*MouseButtons\.Left[\s\S]{0,60}?OpenWindowClick/.test(cs));
    ok('…and no button-blind Click/DoubleClick handler is left on the icon',
        !/tray\.Click\s*\+=/.test(cs) && !/tray\.DoubleClick\s*\+=/.test(cs));
    ok('the events of one double-click are debounced, or the pair opens two windows',
        /lastOpenClick/.test(cs) && /DoubleClickTime/.test(cs));
}

// ---------------------------------------------------------------------------
// "Opened" is said only once the OS has started the program. `spawn` returns
// before it has tried, and a program that is not there arrives afterwards as
// an 'error' event: on a machine with no browser and no xdg-open, one attempt
// logged "Opened default browser at …" and then "Could not open a browser".
console.log('\n--- a window is reported open only once it started ---');
{
    const lib = await import('../desktop/lib.js');
    ok('desktop/lib.js reports how a detached start went', typeof lib.whenStarted === 'function');
    if (typeof lib.whenStarted === 'function') {
        const outcome = (child) => new Promise((done) => {
            const said = [];
            lib.whenStarted(child, { started: () => said.push('started'), failed: (e) => said.push(`failed ${e.code}`) });
            setTimeout(() => done(said), 1500);
        });
        check('a program that is not there is a failure, never a start',
            await outcome(spawn('terramentor-no-such-program', [], { stdio: 'ignore' })), ['failed ENOENT']);
        check('a program that starts is a start', await outcome(spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })), ['started']);
        const late = new EventEmitter();
        const lateSaid = outcome(late);
        late.emit('spawn');
        late.emit('error', Object.assign(new Error('later'), { code: 'EPERM' }));
        check('one start is one report, and a later error is not a crash', await lateSaid, ['started']);
    }
    const src = readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8');
    for (const fn of ['openWindow', 'openDefault']) {
        const body = src.match(new RegExp(`function ${fn}\\([\\s\\S]*?\\r?\\n}\\r?\\n`))?.[0] || '';
        const opened = body.match(/console\.log\(`Opened/g) || [];
        ok(`${fn} says "Opened" only once the program started`,
            opened.length === 1 && /started:\s*\(\)\s*=>\s*\{?\s*console\.log\(`Opened/.test(body), `${opened.length} "Opened" line(s)`);
    }
}

// ---------------------------------------------------------------------------
// ON macOS THE BROWSER IS STARTED BY LAUNCHSERVICES. A browser spawned as the
// launcher's own child counts the launcher as its responsible process: macOS
// then names the bundled `node` in its privacy notices (a browser updating
// itself trips "prevented from modifying apps"), and a browser that is already
// running hands the URL to its open window and drops --app. `open -n -a` starts
// a separate instance as if from the Dock, and passes everything after --args.
// `open` exits non-zero when the app cannot be launched, so its exit code is
// the start, not its spawn.
console.log('\n--- macOS: the browser is started through `open` ---');
{
    const lib = await import('../desktop/lib.js');
    const url = 'http://127.0.0.1:3001', profile = '/Users/x/Library/Application Support/Terramentor/browser-profile';
    const chrome = '/Applications/Google Chrome.app';
    ok('desktop/lib.js says how each platform starts the browser', typeof lib.browserCommand === 'function');
    if (typeof lib.browserCommand === 'function') {
        const mac = lib.browserCommand(chrome, url, profile, 'maximized', 'darwin');
        check('macOS: open -n -a <the browser\'s bundle> --args <the same arguments>', mac,
            { cmd: 'open', args: ['-n', '-a', chrome, '--args', ...browserArgs(url, profile, 'maximized')], byExit: true });
        ok('…so the window is an --app window with its own profile, whatever was already running',
            mac.args[mac.args.indexOf('--args') + 1] === `--app=${url}` && mac.args.includes(`--user-data-dir=${profile}`));
        check('Windows: the browser itself, unchanged', lib.browserCommand('C:\\PF\\msedge.exe', url, 'C:\\p', 'window', 'win32'),
            { cmd: 'C:\\PF\\msedge.exe', args: browserArgs(url, 'C:\\p', 'window'), byExit: false });
        check('Linux: the browser itself, unchanged', lib.browserCommand('/usr/bin/chromium', url, '/p', 'fullscreen', 'linux'),
            { cmd: '/usr/bin/chromium', args: browserArgs(url, '/p', 'fullscreen'), byExit: false });
        // The sandbox of Flathub's Brave cannot see ~/.local/share/Terramentor,
        // where the profile lives: the run is granted that one folder.
        const lp = '/home/u/.local/share/Terramentor/browser-profile';
        check('Linux: a Flatpak browser through `flatpak run`, granted the profile folder only',
            lib.browserCommand('/var/lib/flatpak/exports/bin/com.brave.Browser', url, lp, 'window', 'linux'),
            { cmd: 'flatpak', args: ['run', `--filesystem=${lp}`, 'com.brave.Browser', ...browserArgs(url, lp, 'window')], byExit: false });
        // Flatpak reads the text after a `:` as a mode: an unescaped one would
        // grant `/home/u/My` and leave the profile out of the sandbox.
        const colon = lib.browserCommand('/var/lib/flatpak/exports/bin/com.brave.Browser', url, '/home/u/My:Lib\\x/browser-profile', 'window', 'linux');
        check('Linux: a `:` or `\\` in the library path is escaped for Flatpak only', [colon.args[1], colon.args.find((a) => a.startsWith('--user-data-dir='))],
            ['--filesystem=/home/u/My\\:Lib\\\\x/browser-profile', '--user-data-dir=/home/u/My:Lib\\x/browser-profile']);
        check('Linux: a program merely NAMED like an app id is not run through Flatpak',
            lib.browserCommand('/usr/bin/com.brave.Browser', url, lp, 'window', 'linux').cmd, '/usr/bin/com.brave.Browser');
    }
    const darwin = browserCandidates('darwin', { HOME: '/Users/x' });
    ok('macOS: the candidates are app bundles, in /Applications and the user\'s own Applications',
        darwin.every((c) => c.endsWith('.app')) && darwin.includes('/Users/x/Applications/Google Chrome.app')
        && darwin.indexOf('/Applications/Google Chrome.app') < darwin.indexOf('/Users/x/Applications/Google Chrome.app'));

    if (typeof lib.whenStarted === 'function') {
        const byExit = (child) => new Promise((done) => {
            // Settled a moment after the first answer, so a second one would be
            // heard; bounded for a runner that never answers.
            const said = [];
            const heard = () => setTimeout(() => done(said), 300);
            lib.whenStarted(child, {
                started: () => { said.push('started'); heard(); },
                failed: (e) => { said.push(`failed ${e.code}`); heard(); },
                stopped: (e) => { said.push(`stopped ${e.signal}`); heard(); },
            }, { byExit: true });
            setTimeout(() => done(said), 20_000).unref();
        });
        // Quit stops a window that is still starting (by its profile, in the
        // go-between's command line): no answer, so no default browser after it.
        const starting = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
        starting.once('spawn', () => setTimeout(() => starting.kill('SIGTERM'), 200));
        check('judged by exit: a launcher stopped by a signal was stopped, not a failure',
            await byExit(starting), ['stopped SIGTERM']);
        // Only what Quit sends counts as stopped; a launcher killed outright
        // (out of memory, say) failed, and another browser is tried.
        const killed = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
        killed.once('spawn', () => setTimeout(() => killed.kill('SIGKILL'), 200));
        check('judged by exit: a launcher killed outright is a failure',
            await byExit(killed), ['failed null']);
        check('judged by exit: a launcher that exits 0 is a start',
            await byExit(spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })), ['started']);
        check('judged by exit: a launcher that exits non-zero is a failure, though it did spawn',
            await byExit(spawn(process.execPath, ['-e', 'process.exit(1)'], { stdio: 'ignore' })), ['failed 1']);
        check('judged by exit: a launcher that is not there is a failure',
            await byExit(spawn('terramentor-no-such-program', [], { stdio: 'ignore' })), ['failed ENOENT']);
    }
}

// ---------------------------------------------------------------------------
// THE macOS APP IS INSIDE ITS BUNDLE. A downloaded .app that macOS runs from a
// read-only translocated copy, or that was dragged into Applications on its
// own, has nothing beside it: whatever the bundle needs is in
// Terramentor.app/Contents/Resources/app. These are the decisions that follow.
console.log('\n--- macOS: the bundle carries its own app ---');
{
    const placementMod = await import('../server/appPlacement.js').catch(() => null);
    ok('server/appPlacement.js says where a macOS package keeps its app', !!placementMod);
    if (placementMod) {
        const { macBundleOf, isTranslocated, appPlacement, MAC_APP_IN_BUNDLE } = placementMod;
        check('the app folder inside a bundle', MAC_APP_IN_BUNDLE, 'Contents/Resources/app');
        check('the bundle of an app folder inside one', macBundleOf('/Applications/Terramentor.app/Contents/Resources/app'), '/Applications/Terramentor.app');
        check('…a trailing slash changes nothing', macBundleOf('/Applications/Terramentor.app/Contents/Resources/app/'), '/Applications/Terramentor.app');
        check('a flat package folder has no bundle', macBundleOf('/Users/x/Downloads/Terramentor-1.4.0-darwin-arm64'), null);
        check('…nor does a checkout', macBundleOf(repoRoot), null);
        const transl = '/private/var/folders/xy/abc/T/AppTranslocation/0F1E2D3C-4B5A-6978-8796-A5B4C3D2E1F0/d/Terramentor.app';
        ok('a translocated path is recognised', isTranslocated(transl));
        ok('…and a path that merely mentions it is not', !isTranslocated('/Users/x/AppTranslocation.txt') && !isTranslocated('/Applications/Terramentor.app'));
        const at = (bundle, writable = () => true, platform = 'darwin') =>
            appPlacement({ appRoot: `${bundle}/Contents/Resources/app`, platform, writable });
        check('in Applications: fine', at('/Applications/Terramentor.app'), { bundle: '/Applications/Terramentor.app', problem: null });
        check('in ~/Applications: fine', at('/Users/x/Applications/Terramentor.app').problem, null);
        check('translocated: said, whatever the permissions say', at(transl).problem, 'translocated');
        check('in a folder this account cannot write: said', at('/Volumes/Terramentor/Terramentor.app', () => false).problem, 'read-only');
        let asked = 0;
        at(transl, () => { asked++; return true; });
        check('a translocated copy is never probed for writing', asked, 0);
        check('not macOS: no opinion', at('/Applications/Terramentor.app', () => true, 'linux'), null);
        check('a flat folder on macOS: no opinion', appPlacement({ appRoot: '/Users/x/Downloads/Terramentor', platform: 'darwin', writable: () => true }), null);
    }

    // No portable data/ folder inside a bundle: a library inside an app bundle
    // would be replaced by the next update and is lost to a translocated copy.
    const inBundle = { appRoot: '/Applications/Terramentor.app/Contents/Resources/app', platform: 'darwin', env: {}, home: '/Users/x', packaged: true };
    const chosenInBundle = chooseDataDir({ ...inBundle, exists: (p) => p.replace(/\\/g, '/').endsWith('/Contents/Resources/app/data') });
    check('macOS bundle: a data/ folder inside it is never the library', chosenInBundle.why, 'user');
    ok('…the library is Application Support', chosenInBundle.dir.replace(/\\/g, '/').endsWith('/Users/x/Library/Application Support/Terramentor'));

    // A translocated copy is gone on the next start, so it never becomes the
    // login item or the shortcut target.
    const lib = await import('../desktop/lib.js');
    ok('desktop/lib.js says what a login item may name', typeof lib.launchTargetEnv === 'function');
    if (typeof lib.launchTargetEnv === 'function') {
        const launch = { target: '/Applications/Terramentor.app/Contents/Resources/app/runtime/node', args: ['launcher.js', '--data-dir', '/d'] };
        check('a translocated copy names nothing', lib.launchTargetEnv(launch, { bundle: '/x.app', problem: 'translocated' }), {});
        const named = { TERRAMENTOR_LAUNCH_TARGET: launch.target, TERRAMENTOR_LAUNCH_ARGS: JSON.stringify(launch.args) };
        check('a bundle in Applications names itself', lib.launchTargetEnv(launch, { bundle: '/Applications/Terramentor.app', problem: null }), named);
        check('…as does a read-only one, which is still there at the next sign-in', lib.launchTargetEnv(launch, { bundle: '/x.app', problem: 'read-only' }), named);
        check('…and any copy that is not a macOS bundle', lib.launchTargetEnv(launch, null), named);
    }
    const launcher = readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8').replace(/\r\n/g, '\n');
    ok('the launcher sets the target only through it',
        /Object\.assign\(\s*process\.env\s*,\s*launchTargetEnv\(\s*launch\s*,\s*placement\s*\)\s*\)/.test(launcher)
        && !/process\.env\.TERRAMENTOR_LAUNCH_(?:TARGET|ARGS)\s*=/.test(launcher));
    ok('…and clears an inherited one first, which a translocated copy names nothing over',
        /delete process\.env\[[^\]]+\][\s\S]{0,200}Object\.assign\(\s*process\.env\s*,\s*launchTargetEnv/.test(launcher));
    // A window that Quit stopped while it was starting opens nothing else.
    const stoppedHandler = /stopped:\s*\(e\)\s*=>\s*\{([^\n]*)\}/.exec(launcher.slice(launcher.indexOf('function openWindow(')));
    ok('the launcher opens no other browser when a starting window was stopped',
        !!stoppedHandler && !/openDefault|spawn\(/.test(stoppedHandler[1]), stoppedHandler?.[1] ?? '(no stopped handler in openWindow)');

    const build = readFileSync(join(repoRoot, 'tools', 'build-desktop.mjs'), 'utf8');
    ok('the macOS build puts the app inside the bundle', /MAC_APP_IN_BUNDLE/.test(build) && /bundleDir/.test(build));
    ok('…ships no .command beside it', !/Terramentor\.command/.test(build) && !existsSync(join(repoRoot, 'desktop', 'wrappers', 'Terramentor.command')));
    ok('…and starts a copy of the bundle on its own before it zips', /bundle started on its own/.test(build));

    // What the zip stores, read back. macOS ditto unpacks an entry whose mode
    // has no file type as -rw-r--r--: the bundle's script then cannot start.
    {
        const { zipFolder } = await import('./lib/zipFolder.mjs');
        const { default: JSZip } = await import('jszip');
        ok('the build zips through tools/lib/zipFolder.mjs', /from '\.\/lib\/zipFolder\.mjs'/.test(build) && /await zipFolder\(stage, zipPath, name, platform\)/.test(build));
        const scratch = mkdtempSync(join(tmpdir(), 'tm-zip-'));
        try {
            const pkg = join(scratch, 'pkg');
            mkdirSync(join(pkg, 'Terramentor.app', 'Contents', 'MacOS'), { recursive: true });
            writeFileSync(join(pkg, 'Terramentor.app', 'Contents', 'MacOS', 'Terramentor'), '#!/bin/bash\n');
            chmodSync(join(pkg, 'Terramentor.app', 'Contents', 'MacOS', 'Terramentor'), 0o755);
            writeFileSync(join(pkg, 'README.txt'), 'x\n');
            chmodSync(join(pkg, 'README.txt'), 0o644);
            await zipFolder(pkg, join(scratch, 'darwin.zip'), 'Terramentor-x-darwin-arm64', 'darwin');
            const back = await JSZip.loadAsync(readFileSync(join(scratch, 'darwin.zip')));
            const mode = (rel) => (back.file(`Terramentor-x-darwin-arm64/${rel}`)?.unixPermissions ?? 0).toString(8);
            check('a darwin zip stores a plain file as a regular file, 0644', mode('README.txt'), '100644');
            // Windows has no executable bit to read, so only a Unix host can
            // make the script executable to begin with (CI's verify job is one).
            if (process.platform !== 'win32') {
                check('…and an executable one as a regular executable file, 0755', mode('Terramentor.app/Contents/MacOS/Terramentor'), '100755');
            }
        } finally {
            rmSync(scratch, { recursive: true, force: true });
        }
    }
}

// ---------------------------------------------------------------------------
// THE BUNDLE STARTS FROM A COPY OF ITSELF ALONE. The real thing, run: the
// bundle's executable (desktop/wrappers/app-bundle-main.sh) in a Terramentor.app
// whose app folder holds a stand-in `node`, copied ON ITS OWN into another
// folder (as Finder does when it is dragged to Applications, and as macOS does
// when it translocates it), with a decoy app beside the copy. Any path that
// leaves the bundle runs the decoy or nothing. `--base <sha>` runs the same
// check on that commit's executable.
console.log('\n--- macOS: the bundle\'s executable runs from a copy of the .app alone ---');
{
    const baseAt = process.argv.indexOf('--base');
    const baseSha = baseAt > 0 ? process.argv[baseAt + 1] : null;
    const wrapperRel = 'desktop/wrappers/app-bundle-main.sh';
    const wrapper = (baseSha
        ? execFileSync('git', ['show', `${baseSha}:${wrapperRel}`], { cwd: repoRoot, encoding: 'utf8' })
        : readFileSync(join(repoRoot, wrapperRel), 'utf8')).replace(/\r\n/g, '\n');
    if (baseSha) console.log(`  (the bundle's executable from ${baseSha})`);
    // Git for Windows' bash; a bare `bash` on Windows can be WSL's, which
    // cannot see this drive.
    const bash = process.platform === 'win32'
        ? [join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'), 'C:\\Program Files\\Git\\bin\\bash.exe'].find((p) => existsSync(p))
        : 'bash';
    ok('a bash to run the bundle\'s executable with', !!bash);
    if (bash) {
        const scratch = mkdtempSync(join(tmpdir(), 'tm-bundle-'));
        try {
            const stub = (who) => `#!/bin/bash\nprintf '%s\\n' "${who}" "$PWD" "$@" > "$TM_GATE_OUT"\n`;
            const put = (path, text, mode) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); if (mode) chmodSync(path, mode); };
            // As unzipped: the bundle, with its app inside.
            const unzipped = join(scratch, 'unzipped');
            const app = join(unzipped, 'Terramentor.app');
            put(join(app, 'Contents', 'MacOS', 'Terramentor'), wrapper, 0o755);
            put(join(app, 'Contents', 'Resources', 'app', 'runtime', 'node'), stub('inside'), 0o755);
            put(join(app, 'Contents', 'Resources', 'app', 'desktop', 'launcher.js'), '');
            // Copied alone into a folder with a space in its name, beside a decoy.
            const elsewhere = join(scratch, 'Some Applications');
            cpSync(app, join(elsewhere, 'Terramentor.app'), { recursive: true });
            put(join(elsewhere, 'runtime', 'node'), stub('OUTSIDE the bundle'), 0o755);
            put(join(elsewhere, 'desktop', 'launcher.js'), '');
            const out = join(scratch, 'ran.txt');
            const run = (exe, cwd) => {
                rmSync(out, { force: true });
                const r = spawnSync(bash, [exe, '--data-dir', '/x y/library', '--port', '3901'],
                    { cwd, env: { ...process.env, TM_GATE_OUT: out }, encoding: 'utf8', timeout: 20_000 });
                const lines = existsSync(out) ? readFileSync(out, 'utf8').replace(/\r/g, '').split('\n') : [];
                return { status: r.status, stderr: (r.stderr || '').trim(), who: lines[0] || '(nothing ran)', cwd: lines[1] || '', args: lines.slice(2, -1) };
            };
            // Started from somewhere unrelated, as LaunchServices does (cwd /).
            const ran = run(join(elsewhere, 'Terramentor.app', 'Contents', 'MacOS', 'Terramentor'), scratch);
            check('the copy runs the node inside itself', ran.who, 'inside');
            ok('…from its own app folder', /\/Some Applications\/Terramentor\.app\/Contents\/Resources\/app$/.test(ran.cwd), ran.cwd || ran.stderr);
            ok('…with the launcher inside itself', /\/Some Applications\/Terramentor\.app\/Contents\/Resources\/app\/desktop\/launcher\.js$/.test(ran.args[0] || ''), ran.args[0]);
            check('…and every argument passed through, spaces kept', ran.args.slice(1), ['--data-dir', '/x y/library', '--port', '3901']);
            check('…and it exits as the app does', ran.status, 0);

            // A bundle whose app is missing says so and stops; it never goes
            // looking beside itself.
            const hollow = join(scratch, 'hollow', 'Terramentor.app');
            put(join(hollow, 'Contents', 'MacOS', 'Terramentor'), wrapper, 0o755);
            put(join(scratch, 'hollow', 'runtime', 'node'), stub('OUTSIDE the bundle'), 0o755);
            const none = run(join(hollow, 'Contents', 'MacOS', 'Terramentor'), scratch);
            check('a bundle with no app inside runs nothing', none.who, '(nothing ran)');
            ok('…fails', none.status !== 0, `exit ${none.status}`);
            ok('…and says to download it again', /download Terramentor again/i.test(none.stderr), none.stderr);

            // An app folder that lost its node (a copy cut short), whose node
            // cannot be run (unpacked without its executable bit), or that
            // lost its launcher says which, rather than the shell's "No such
            // file" or "Permission denied".
            const partial = (name, files) => {
                const app = join(scratch, name, 'Terramentor.app');
                put(join(app, 'Contents', 'MacOS', 'Terramentor'), wrapper, 0o755);
                for (const [rel, text, mode] of files) put(join(app, 'Contents', 'Resources', 'app', ...rel.split('/')), text, mode);
                return run(join(app, 'Contents', 'MacOS', 'Terramentor'), scratch);
            };
            const says = (r, part) => r.status !== 0 && /download Terramentor again/i.test(r.stderr) && r.stderr.includes(part);
            const cut = partial('no-node', [['desktop/launcher.js', '']]);
            ok('an app folder without its node fails, names it and says to download it again',
                says(cut, 'runtime/node'), `exit ${cut.status}: ${cut.stderr}`);
            // No "#!" line: Git Bash on Windows counts a file that starts with
            // one as executable whatever its mode.
            const inert = partial('inert-node', [['runtime/node', 'not a program', 0o644], ['desktop/launcher.js', '']]);
            ok('…as does one whose node cannot be run', says(inert, 'runtime/node') && inert.who === '(nothing ran)',
                `exit ${inert.status}: ${inert.stderr}`);
            const headless = partial('no-launcher', [['runtime/node', stub('inside'), 0o755]]);
            ok('…and one without its launcher', says(headless, 'desktop/launcher.js'), `exit ${headless.status}: ${headless.stderr}`);
        } finally {
            rmSync(scratch, { recursive: true, force: true });
        }
    }
}

// ---------------------------------------------------------------------------
console.log('\n--- icons ---');
{
    const png = readFileSync(join(repoRoot, 'public', 'icons', 'icon-512.png'));
    const ico = await buildIco(png);
    check('ICO magic', [ico.readUInt16LE(0), ico.readUInt16LE(2)], [0, 1]);
    const table = readIcoTable(ico);
    check('one entry per standard size', table.map((e) => e.size), ICO_SIZES);
    ok('every entry is 32-bit', table.every((e) => e.bpp === 32));
    ok('entries are DIBs sized for XOR + AND masks', table.every((e) => e.bytes === 40 + e.size * e.size * 4 + Math.ceil(e.size / 32) * 4 * e.size));
    ok('offsets are contiguous and end at the file end', table.at(-1).offset + table.at(-1).bytes === ico.length);
    const icns = await buildIcns(png, [16, 512]);
    check('ICNS magic', icns.subarray(0, 4).toString('ascii'), 'icns');
    check('ICNS declares its own length', icns.readUInt32BE(4), icns.length);
    check('first entry is the 16px PNG', icns.subarray(8, 12).toString('ascii'), 'icp4');
    ok('entry data is a PNG', icns.subarray(16, 24).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])));
}

// ---------------------------------------------------------------------------
console.log('\n--- identity of a packaged copy ---');
{
    const saved = process.env.TERRAMENTOR_DESKTOP;
    process.env.TERRAMENTOR_DESKTOP = '1';
    check('the launcher env marks a desktop install', deployment(), 'desktop');
    // And it wins over container evidence: CI sandboxes run inside real
    // containers, where /.dockerenv exists, so a packaged copy under test
    // would report "docker" and draw docker update advice unless the launcher
    // marker is asked first.
    check('the launcher env wins over a container', deployment(), 'desktop');
    if (saved === undefined) delete process.env.TERRAMENTOR_DESKTOP; else process.env.TERRAMENTOR_DESKTOP = saved;
    const savedDocker = process.env.TERRAMENTOR_DOCKER;
    process.env.TERRAMENTOR_DOCKER = '1';
    check('the docker env forces docker in a plain checkout', deployment(), 'docker');
    if (savedDocker === undefined) delete process.env.TERRAMENTOR_DOCKER; else process.env.TERRAMENTOR_DOCKER = savedDocker;
    check('a desktop install has no update command (it is replaced by the next download)', updateCommand('desktop'), null);
    check('no build.json in a checkout', readBuildInfo(repoRoot), null);
    check('a build stamp elsewhere is read', typeof readBuildInfo(join(repoRoot, 'nope')), 'object');
}

// ---------------------------------------------------------------------------
console.log('\n--- packaging pieces are present ---');
{
    for (const f of ['desktop/launcher.js', 'desktop/lib.js', 'desktop/README.txt', 'tools/build-desktop.mjs',
        'desktop/wrappers/Terramentor.cmd', 'desktop/wrappers/terramentor.sh',
        'desktop/wrappers/install-desktop-entry.sh', 'desktop/wrappers/Launcher.cs', 'desktop/wrappers/Info.plist',
        'desktop/wrappers/app-bundle-main.sh']) {
        ok(`${f} exists`, existsSync(join(repoRoot, f)));
    }
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    ok('npm run desktop starts the launcher', /desktop\/launcher\.js/.test(pkg.scripts.desktop || ''));
    ok('npm run build:desktop packages it', /build-desktop\.mjs/.test(pkg.scripts['build:desktop'] || ''));
    const launcher = readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8');
    ok('the launcher sets DATA_DIR in-process, before importing the server',
        launcher.indexOf("process.env.DATA_DIR = chosen.dir") < launcher.indexOf("import(pathToFileURL"));
    ok('the launcher asks for port fallback', launcher.includes("process.env.PORT_FALLBACK = '1'"));
    const index = readFileSync(join(repoRoot, 'server', 'index.js'), 'utf8');
    ok('the server exports serverReady for the launcher', /export const serverReady/.test(index));
    ok('port fallback is opt-in (a developer wants EADDRINUSE)', /PORT_FALLBACK === '1' \? 10 : 1/.test(index));
    // The middleware order lives in createApp (server/app.js).
    const appSrc = readFileSync(join(repoRoot, 'server', 'app.js'), 'utf8');
    const gateAt = appSrc.indexOf("app.use('/api', requireAuth)");
    ok('the auth gate is mounted in createApp', gateAt > 0);
    ok('the desktop probe is mounted BEFORE the auth gate', appSrc.indexOf('desktop.publicRouter') >= 0 && appSrc.indexOf('desktop.publicRouter') < gateAt);
    ok('…and the controls after it', appSrc.indexOf('desktop.protectedRouter') > gateAt);
    const wf = readFileSync(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8');
    ok('the release workflow builds the desktop packages on all three OSes', ['windows-latest', 'macos-latest', 'ubuntu-latest'].every((s) => wf.includes(s)) && wf.includes('build-desktop'));
}

// ---------------------------------------------------------------------------
// THE ZIP'S README, ONE PER SYSTEM. desktop/README.txt is one template; the
// build keeps only the blocks for the system it packages. Each system's copy
// must carry its own way in (the launcher, the warning its OS shows the first
// time, its data folder) and none of another system's: a Windows user who
// reads about xattr and Applications has been handed the wrong page.
console.log('\n--- the zip README carries its own system only ---');
{
    const template = readFileSync(join(repoRoot, 'desktop', 'README.txt'), 'utf8');
    // Each phrase and the systems whose copy must say it; every other copy
    // must not.
    const SAYS = [
        ['Terramentor.exe', ['windows']], ['Run anyway', ['windows']], ['%LOCALAPPDATA%', ['windows']],
        ['notification area', ['windows']], ['runtime\\node.exe', ['windows']],
        ['When it starts with the computer', ['windows']], ['Terramentor.cmd', ['windows']],
        ['More info', ['windows']], ['Start Menu', ['windows']],
        ['Terramentor.app', ['macos']], ['Open Anyway', ['macos']], ['xattr', ['macos']],
        ['Application Support', ['macos']], ['Apple Silicon', ['macos']],
        ['terramentor.sh', ['linux']], ['install-desktop-entry.sh', ['linux']], ['.local/share', ['linux']],
        ['Keep running in', ['macos', 'linux']], ['Closing the last window', ['macos', 'linux']],
        ['runtime/node', ['macos', 'linux']],
        ['Portable use', ['windows', 'linux']], ['delete this folder', ['windows', 'linux']],
    ];
    check('the build names all three systems', Object.keys(PLATFORM_OF).map((p) => PLATFORM_OF[p]).sort().join(), [...PLATFORMS].sort().join());
    const built = {};
    for (const p of PLATFORMS) {
        built[p] = readmeForPlatform(template, p, '9.8.7');
        const text = built[p];
        const missing = SAYS.filter(([s, ps]) => ps.includes(p) && !text.includes(s)).map(([s]) => s);
        ok(`${p}: its own steps are there`, missing.length === 0, missing.join(', '));
        const foreign = SAYS.filter(([s, ps]) => !ps.includes(p) && text.includes(s)).map(([s]) => s);
        ok(`${p}: no other system's steps`, foreign.length === 0, foreign.join(', '));
        ok(`${p}: no marker or placeholder left`, !/^@(only|end)\b|__VERSION__|__SYSTEM__/m.test(text));
        const title = text.split(/\r?\n/)[0];
        ok(`${p}: the title names the version and the system`, title.includes('9.8.7') && title.includes(LABEL[p]), title);
    }
    check('CRLF in, CRLF out', readmeForPlatform('a\r\n@only linux\r\nb\r\n@end\r\nc\r\n', 'linux', '1'), 'a\r\nb\r\nc\r\n');
    check('a block for other systems drops out', readmeForPlatform('a\n@only macos\nb\n@end\nc', 'windows', '1'), 'a\nc');
    const throws = (src) => { try { readmeForPlatform(src, 'linux', '1'); return false; } catch { return true; } };
    ok('a misspelt system is refused', throws('@only linuxx\nb\n@end'));
    ok('an @only with no system is refused', throws('@only\nb\n@end'));
    ok('an unclosed block is refused', throws('@only linux\nb'));
    ok('an @end with no @only is refused', throws('b\n@end'));
    ok('a nested block is refused', throws('@only linux\n@only macos\nb\n@end\n@end'));
    ok('an upper-case marker is refused, not shipped as text', throws('@ONLY macos\nb\n@END'));
    ok('an indented marker is refused, not shipped as text', throws('  @only macos\nb\n  @end'));
    ok('an unknown target system is refused', (() => { try { readmeForPlatform('a', 'freebsd', '1'); return false; } catch { return true; } })());
    const build = readFileSync(join(repoRoot, 'tools', 'build-desktop.mjs'), 'utf8');
    ok('the build writes the README through readmeForPlatform for its own system', /readmeForPlatform\(readme, PLATFORM_OF\[platform\]/.test(build));
}

// ---------------------------------------------------------------------------
// WHAT EACH PACKAGE CARRIES BESIDES server/. The server imports the card
// scheduler from src/, and the MCP server is a folder of its own; a package
// without them starts on nothing (the server) or not at all (mcp/), and only
// the release's own start would say so. The desktop build copies the list
// tools/lib/runtimeSources.mjs computes; the Dockerfile names its files by
// hand, so it is held to that list here.
console.log('\n--- both packages ship mcp/ and what server/ imports from src/ ---');
{
    const shared = runtimeSources(repoRoot);
    ok('server/ imports the card scheduler from src/ (the list is not empty by accident)', shared.includes('src/utils/srs.ts'), shared.join(', '));
    ok('a lazy import() is not counted (desktop/ is left out of the image on purpose)', !shared.some((p) => p.startsWith('desktop/')), shared.join(', '));

    /** The sources each COPY of the Dockerfile's runtime stage takes from the build context. */
    const runtimeCopies = (text) => {
        const lines = text.split(/\r?\n/);
        const from = lines.findIndex((l) => /^FROM\b.*\bAS\s+runtime\b/i.test(l));
        return lines.slice(from + 1).filter((l) => /^COPY\s/i.test(l))
            .map((l) => l.trim().split(/\s+/).slice(1))
            .filter((args) => !args.some((a) => a.startsWith('--from=')))
            .flatMap((args) => args.filter((a) => !a.startsWith('--')).slice(0, -1));
    };
    const ships = (copies, rel) => copies.some((src) => rel === src || rel.startsWith(`${src.replace(/\/$/, '')}/`));
    const dockerfile = readFileSync(join(repoRoot, 'Dockerfile'), 'utf8');
    const copies = runtimeCopies(dockerfile);
    for (const rel of [...RUNTIME_DIRS, ...shared, ...RUNTIME_DATA]) {
        ok(`the image copies ${rel}`, ships(copies, rel), copies.join(' '));
    }
    // The check above, against a Dockerfile that lost one line.
    const lost = dockerfile.split(/\r?\n/).filter((l) => !/src\/utils\/srs\.ts/.test(l)).join('\n');
    ok('…and a Dockerfile without the scheduler line fails it', !ships(runtimeCopies(lost), 'src/utils/srs.ts'));

    const build = readFileSync(join(repoRoot, 'tools', 'build-desktop.mjs'), 'utf8');
    ok('the desktop build copies mcp/ and the same list', /cpSync\(join\(repoRoot, 'mcp'\)/.test(build) && /runtimeSources\(repoRoot\)/.test(build) && /RUNTIME_DATA/.test(build));
    ok('the desktop build scans mcp/ and the shared files for the packages it keeps', /codeFiles\(join\(repoRoot, 'mcp'\)\)/.test(build) && /sharedSources\.map/.test(build));
    ok('the desktop build starts the staged MCP server before it zips', build.indexOf('await checkMcp(') > 0 && build.indexOf('await checkMcp(') < build.indexOf('// --- 9. zip'));
    const release = readFileSync(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8');
    ok('the release workflow starts the image\'s MCP server too', /docker exec -i [^\n]*\bsmoke node --input-type=module - \/app < tools\/mcp-smoke\.mjs/.test(release));
}

// ---------------------------------------------------------------------------
// THE ICON WINDOWS DRAWS, which is a FILE and not the one the browser draws.
//
// Changing the app icon in Settings has always repainted the tab and an
// installed web app. It never reached the Start Menu entry, the desktop and
// Startup shortcuts, or the tray icon — all four of which read one file,
// `<install>/Terramentor.ico`, written when the folder was packaged. The server
// rewrites it now (`server/desktopIcon.js`), so what is asserted here is the
// three things that makes true and the one it cannot.
// ---------------------------------------------------------------------------
console.log('\n--- the icon the operating system reads ---');
{
    const { desktopIconPath, icoFor, refreshDesktopIcon } = await import('../server/desktopIcon.js');

    // OFF THE DESKTOP IT DOES NOTHING. Docker, `npm run dev` and a server
    // somebody runs by hand have no Start Menu entry to keep in step, and the
    // launcher is the only thing that knows where this copy was installed.
    check('no launcher, no icon file', desktopIconPath({}), null);
    check('an env var from another app is not it', desktopIconPath({ SOMETHING_ELSE: 'x' }), null);
    ok('a tray-hosted install names its own file',
        process.platform !== 'win32'
        || desktopIconPath({ TERRAMENTOR_LAUNCH_ICON: 'C:\\x\\Terramentor.ico' }) === 'C:\\x\\Terramentor.ico');
    ok('and refreshing off the desktop is a no-op, not an error',
        (await refreshDesktopIcon({ style: 'full', background: '#0c4a6e', radius: 23 }, { env: {} })).written === false);

    // THE BYTES ARE A REAL ICON. Read the directory back out rather than
    // trusting the length: the whole format is a header, a table and the
    // images, and a table that points outside the file is an icon Windows
    // silently declines to draw.
    const ico = await icoFor({ style: 'full', background: '#881337', radius: 40 });
    const table = readIcoTable(ico);
    check('every standard size is present', table.map((e) => e.size), ICO_SIZES);
    ok('every entry is a 32-bit DIB', table.every((e) => e.bpp === 32));
    ok('every entry lies inside the file', table.every((e) => e.offset + e.bytes <= ico.length));
    ok('the picture follows the CHOICE, not the shipped default',
        !(await icoFor({ style: 'full', background: '#881337', radius: 40 }))
            .equals(await icoFor({ style: 'full', background: '#0c4a6e', radius: 40 })));

    // IT WRITES ONCE PER CHANGE. Windows keys its shortcut icon cache on the
    // file's path and timestamp, so rewriting a file whose contents did not
    // change is how you make Explorer redraw for nothing.
    const scratch = join(tmpdir(), `terramentor-icon-gate-${process.pid}.ico`);
    const env = { TERRAMENTOR_LAUNCH_ICON: scratch };
    const writes = [];
    const spy = async (p, data) => { writes.push(data.length); await writeFile(p, data); };
    if (process.platform === 'win32') {
        const a = { style: 'full', background: '#0c4a6e', radius: 23 };
        const first = await refreshDesktopIcon(a, { env, write: spy });
        ok('the first refresh after a boot writes', first.written === true);
        const again = await refreshDesktopIcon(a, { env, write: spy });
        ok('the same icon a second time does not', again.written === false, again.why);
        const changed = await refreshDesktopIcon({ ...a, background: '#000000' }, { env, write: spy });
        ok('a different icon does', changed.written === true);

        // A slider sends a request per step, so several refreshes arrive while
        // the first is still writing. Writes to the one file must never overlap,
        // and the last choice made is the one left on disk.
        let active = 0;
        let overlapped = false;
        // The first write is the slowest, so a write that skipped the queue would
        // finish last and leave the oldest choice on disk.
        const delays = [90, 30, 0];
        let started = 0;
        const slow = async (p, data) => {
            active++;
            if (active > 1) overlapped = true;
            await new Promise((r) => setTimeout(r, delays[started++] ?? 0));
            await writeFile(p, data);
            active--;
        };
        const steps = [{ ...a, radius: 10 }, { ...a, radius: 20 }, { ...a, radius: 30 }];
        await Promise.all(steps.map((s) => refreshDesktopIcon(s, { env, write: slow })));
        ok('quick refreshes write one at a time', overlapped === false);
        ok('…and the last one asked for is on disk',
            readFileSync(scratch).equals(await icoFor(steps[2])));

        // The slider can also go back to the picture already on disk while a
        // newer one is still being written: the answer to that request is not
        // "unchanged", because the write in flight is about to replace it.
        const onDisk = { ...a, radius: 30 };
        delays.push(80, 0);
        const away = refreshDesktopIcon({ ...a, radius: 40 }, { env, write: slow });
        await new Promise((r) => setTimeout(r, 15));
        const back = refreshDesktopIcon(onDisk, { env, write: slow });
        await Promise.all([away, back]);
        ok('moving away and straight back leaves the picture asked for last',
            readFileSync(scratch).equals(await icoFor(onDisk)));
        rmSync(scratch, { force: true });
    }

    // …AND IT NEVER THROWS. A read-only install folder is a cosmetic problem;
    // it must not be the reason a setting will not save.
    const refused = await refreshDesktopIcon({ style: 'full', background: '#0c4a6e', radius: 23 }, {
        env: { TERRAMENTOR_LAUNCH_ICON: join(tmpdir(), 'no-such-dir-terramentor', 'x.ico') },
        write: async () => { throw new Error('EACCES'); },
    });
    ok('a write that fails is reported, not thrown', refused.written === false && !!refused.why);

    // The module has to be somewhere the PACKAGE contains. `tools/` is not
    // copied into the desktop folder, so a runtime import of the old location
    // would be a crash on a machine nobody tests on.
    ok('the container builder lives under server/, which the package ships',
        existsSync(join(repoRoot, 'server', 'iconContainers.js')));
    ok('…and tools/lib/icons.mjs is the build\'s door onto it',
        /server\/iconContainers\.js/.test(readFileSync(join(repoRoot, 'tools', 'lib', 'icons.mjs'), 'utf8')));

    // THE ONE THING IT CANNOT REACH, said out loud where a learner reads it:
    // the icon compiled into the running executable. It is the icon target's
    // line under the Colours switch (ColourChooser), where Page and Accent have theirs.
    const panel = readFileSync(join(repoRoot, 'src', 'components', 'settings', 'ColourFields.tsx'), 'utf8');
    ok('the icon\'s line still says the program file keeps its own icon',
        /program file keeps its own icon/.test(panel));
}

console.log('\n--- the window opens on a one-time page, not a proof on the command line ---');
{
    // desktop/lib.js writeLaunchPage: the owner proof (server/auth.js) goes into
    // a page in the app's own profile folder, because any account on Linux and
    // macOS can read another's command lines.
    const profile = mkdtempSync(join(tmpdir(), 'desktop-gates-launch-'));
    const key = Buffer.alloc(32, 7);
    const PROOF = 'v1.1764244800.abcdefghijklmnop.' + 'a'.repeat(64);
    let provedFor = null;
    const made = desktopLib.writeLaunchPage({ appUrl: 'http://127.0.0.1:3017', key, profileDir: profile, proof: (k, port) => { provedFor = [k, port]; return PROOF; } });
    ok('a page is written, in the profile\'s launch folder', made && dirname(made.page) === join(profile, 'launch') && existsSync(made.page));
    ok('…signed with the library\'s key for the port the app listens on', provedFor?.[0] === key && provedFor?.[1] === 3017);
    const html = made ? readFileSync(made.page, 'utf8') : '';
    ok('…sending the window on to the launch address with the proof', html.includes(`http://127.0.0.1:3017/api/auth/launch?proof=${PROOF}`) && /location\.replace\(/.test(html));
    ok('…and nothing to the next page about where it came from', /<meta name="referrer" content="no-referrer">/.test(html));
    if (process.platform !== 'win32' && made) {
        ok('…readable by this account only', (statSync(made.page).mode & 0o077) === 0, (statSync(made.page).mode & 0o777).toString(8));
    }
    const args = made ? desktopLib.browserArgs(made.address, profile) : [];
    ok('the browser\'s command line names the page, never the proof', args[0] === `--app=${made?.address}` && made.address.startsWith('file:') && !args.join(' ').includes(PROOF));

    // One navigation only: a timed refresh beside the script could send a second
    // request after the first spent the proof, and that one sets no cookie.
    ok('the page navigates once: its refresh is only for a browser with scripts off',
        !/<meta http-equiv="refresh"/.test(html.replace(/<noscript>[\s\S]*?<\/noscript>/g, '')) && /<noscript><meta http-equiv="refresh" content="0;/.test(html));
    // The default browser gets the page through `cmd /c start` on Windows.
    const oddProfile = join(profile, 'a&b^c');
    const odd = desktopLib.writeLaunchPage({ appUrl: 'http://127.0.0.1:3017', key, profileDir: oddProfile, proof: () => PROOF });
    ok('a profile folder with & or ^ in its name gives an address cmd will not split', !!odd && !/[&^]/.test(odd.address) && odd.address.includes('a%26b%5Ec') && fileURLToPath(odd.address) === odd.page, odd?.address);

    const hostile = desktopLib.launchPageHtml('http://127.0.0.1:3017/api/auth/launch?proof="></script><script>alert(1)</script>');
    ok('an address that could end the script or the attribute is escaped', !/<\/script><script>/.test(hostile) && !/"><\/script>/.test(hostile));

    // Pages are swept once their proof can no longer be spent.
    // A fixed instant: the first page is dated to it, the second launch comes
    // six minutes later, and each page's time is set, not read from the clock.
    const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);
    utimesSync(made.page, T0 / 1000, T0 / 1000);
    const later = T0 + 6 * 60 * 1000;
    const second = desktopLib.writeLaunchPage({ appUrl: 'http://127.0.0.1:3017', key, profileDir: profile, proof: () => PROOF, now: () => later });
    ok('a page older than the proof\'s five minutes goes at the next launch', !existsSync(made.page) && existsSync(second.page));
    utimesSync(second.page, later / 1000, later / 1000);
    writeFileSync(join(profile, 'launch', 'notes.txt'), 'kept');
    desktopLib.sweepLaunchPages(join(profile, 'launch'), { now: () => later + 60 * 60 * 1000 });
    ok('…and the sweep removes only launch pages', existsSync(join(profile, 'launch', 'notes.txt')) && !existsSync(second.page));

    ok('no key: no page, and the caller opens the plain address', desktopLib.writeLaunchPage({ appUrl: 'http://127.0.0.1:3017', key: null, profileDir: profile }) === null);
    const launcherSrc = readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8');
    ok('the launcher opens its window through the page', /writeLaunchPage\(\{ appUrl, key: instanceKey, profileDir \}\)/.test(launcherSrc) && /launchPage\?\.address \|\| appUrl/.test(launcherSrc));
    rmSync(profile, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
