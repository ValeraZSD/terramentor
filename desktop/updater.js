#!/usr/bin/env node
// Installs a staged update, starts it, and puts the old version back if the
// new one does not come up.
//
//   node <app>/.update/runner/desktop/updater.js <plan.json>
//
// Started by desktop/launcher.js when the person presses "Restart to update",
// as a DETACHED process running from the runtime linked (or copied) under
// `.update/runner/`, because nothing can rename a folder while a program inside
// it is running — and the folders this moves are the ones the app runs from.
// The copy holds this file, updateCore.js, recover.js, server/version.js (for the version
// comparison) and server/instanceKey.js (to tell the new version from anything
// else on its ports), laid out as in the app so the imports below resolve.
//
// What it trusts. The server staged `.update/next` beside the release's signed
// manifest (`.update/manifest.json` and its `.sig`) and wrote `.update/ready.json`.
// None of what was staged is taken on the server's word: before it moves
// anything this program checks the manifest's signature again with the keys of
// the version installed now, takes the file list's hash from that manifest, and
// checks the staged tree file by file against the list; it refuses a version
// that is not newer than the one installed. ready.json only says that something
// is staged. The plan (where the app is, how to start it, which channels the
// copy follows) is the launcher's, written by the same process as the server:
// the channel check below keeps a mistake from installing the wrong channel's
// release, it adds nothing to the key check.
// It never reaches the network and installs nothing it was not handed in
// `.update/next`.
//
// Order of events:
//   1. wait for the app's processes (the server, and the Windows tray host) to exit
//   2. verify `.update/next` against the release's file list (while 1 waits;
//      acted on only after it)
//   3. move the app's own top-level entries to `.update/previous`, the staged
//      ones into the app folder — journalled, so a cut can be undone (by
//      recover.js, which the app's entry points run first); the
//      `previous` of the update before is set aside, and removed once 5 passes
//   4. start the new version with the same command line the person used
//   5. wait for it to answer as THIS library on THAT version; if it does not
//      within the limit (longer while it is still at work on the library:
//      `stillStarting`), or exits first: stop it, undo the swap, start the old
//      version, and leave `.update/result.json` saying why — which the old
//      version shows the person.

import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { join } from 'node:path';
import {
    SIGNATURE_NAME, UPDATER_START_ENV, UPDATE_DIR, appTopLevel, fileListRef, flushFile, parseFileList, readJson, safeRelPath, sha256, swapIn, sweepAside, undoSwap, verifySignedManifest, verifyTree, writeDurably,
} from './updateCore.js';
import { compareVersions } from '../server/version.js';
import { newNonce, provesInstance, readInstanceKeyFile } from '../server/instanceKey.js';

const plan = readJson(process.argv[2]);
if (!plan || !plan.appRoot || !plan.relaunch) {
    console.error('updater: no plan');
    process.exit(2);
}

/* The library's instance key (server/instanceKey.js). "Up" means a server on
 * one of the ports proved it holds this key, not merely that something there
 * answered with the library's id: the id is a hash anyone on the machine can
 * compute, and a stand-in answering it would have this program declare a
 * broken version healthy and throw the working one away. Read once, before
 * anything moves; the server made it long before the person pressed Restart.
 * A plan without the path, or a key that cannot be read, falls back to the id
 * alone and says so in the log — refusing every update over an unreadable
 * file would leave the person on the old version with no way forward. */
const instanceKey = plan.instanceKeyFile ? readInstanceKeyFile(plan.instanceKeyFile) : null;

/* The release channels this copy takes: Stable's alone, or Nightly's, which
 * takes both. Which one a copy follows is a setting the server keeps, read when
 * Restart was pressed and handed over through the launcher, so this is the
 * server's word: it does not make the signature stricter, it keeps a nightly
 * staged before a switch to Stable from being installed on Stable. A plan that
 * names no list (a plan written by hand) takes both, as every updater before
 * this did, and says so in the log; one whose list is not a valid one is
 * read as Stable's, the narrower. */
const CHANNELS = ['stable', 'nightly'];
const planChannels = plan.channels === undefined ? null
    : Array.isArray(plan.channels) && plan.channels.length > 0 && plan.channels.every((c) => CHANNELS.includes(c)) ? plan.channels
        : ['stable'];

const appRoot = plan.appRoot;
const upd = join(appRoot, UPDATE_DIR);
const nextDir = join(upd, 'next');
const previousDir = join(upd, 'previous');
const journalFile = join(upd, 'swap.json');
const resultFile = join(upd, 'result.json');

function log(line) {
    const text = `${new Date().toISOString()} [updater] ${line}\n`;
    try { if (plan.logFile) appendFileSync(plan.logFile, text); } catch { /* the log is a courtesy */ }
    process.stdout.write(text);
}

const alive = (pid) => {
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const readIfThere = (file) => { try { return readFileSync(file); } catch { return null; } };

// Every 50 ms: the person is looking at a closed window while this waits.
async function waitForExit(pids, limitMs) {
    const until = Date.now() + limitMs;
    while (pids.some(alive)) {
        if (Date.now() > until) return false;
        await pause(50);
    }
    return true;
}

/** GET a JSON status from one port, http then https (a copy with its own
 *  certificates serves https), never more than `ms`. `nonce` is the challenge
 *  the answer's proof must be made from. */
function probe(port, nonce, ms = 1500) {
    const once = (mod) => new Promise((resolve) => {
        const req = mod.get({ host: '127.0.0.1', port, path: `/api/desktop/status?nonce=${nonce}`, signal: AbortSignal.timeout(ms), rejectUnauthorized: false }, (res) => {
            let body = '';
            res.on('error', () => resolve(null));
            res.on('data', (d) => { body += d; });
            res.on('end', () => { try { resolve(JSON.parse(body)); } catch { resolve(null); } });
        });
        req.on('error', () => resolve(null));
    });
    return once(http).then((s) => s || once(https));
}

/** Whether a start is at work on this library: its lock says `starting`, its
 *  process lives, and it touched the lock in the last 45 seconds (lib.js
 *  `beatStartLock`). Before it listens, a start may copy or compact the whole
 *  library, and stopping it there would only throw that work away. The lock is
 *  written by the version just installed, not this one: one that never touches
 *  it is given the plain limit. */
function stillStarting() {
    try {
        const lock = readJson(plan.startLockFile);
        const age = Date.now() - statSync(plan.startLockFile).mtimeMs;
        return lock?.state === 'starting' && age > -10_000 && age < 45_000 && alive(lock.pid);
    } catch { return false; }
}

/** Up when some port answers as this library. The public probe carries no
 *  version (it answers anyone who asks), and none is needed: the processes of
 *  the old version are gone (`waitForExit`), so a server on this library is
 *  the one just started. A probe that does name a version must name this one.
 *  A start that quit ends the wait early: it has nothing left to come up.
 *  With `restart` (the new version on trial), one that quit with 0 and left
 *  nothing answering handed itself to a copy holding the app's single-instance
 *  lock. That copy may be starting the version itself (a person's start after
 *  the swap), so the wait goes on to its limit; or it may be going away (the
 *  tray of a start that stepped aside mid-swap, launcher.js, lets go within a
 *  second), so the version is started again, twice: 1 second after the first
 *  start ended, then 4 seconds after the second one ended.
 *  Each start that meets a live copy asks it for a window, hence so few. */
const HAND_OFF_DELAYS_MS = [1000, 4000];
async function waitHealthy({ version, run, restart = null }) {
    const from = Date.now();
    let until = from + (plan.timeoutMs || 120_000);
    let last = Math.max(until, from + 30 * 60_000);
    // The computer slept: neither the start nor this wait went on meanwhile.
    // Asked after every step of the wait, none of which takes 10 seconds.
    let looked = from;
    const addSleep = () => {
        const away = Date.now() - looked;
        looked = Date.now();
        if (away < 10_000) return;
        until += away; last += away;
        try { sayRunning(); } catch { /* the record written at the start stands */ }
    };
    let handOffs = 0;
    let handedOffAt = null;
    while (Date.now() < until) {
        for (const port of plan.ports || []) {
            const nonce = newNonce();
            const s = await probe(port, nonce);
            addSleep();
            if (s && s.app === 'terramentor' && s.libraryId === plan.libraryId && (s.version === undefined || s.version === version)
                && (!instanceKey || provesInstance(s, { key: instanceKey, nonce, port }))) return { ok: true, port };
        }
        // A version on trial that cannot start says so in this file and exits
        // (launcher.js `fatal`); either sign ends the wait.
        if (existsSync(join(upd, 'start-failed.txt'))) return { ok: false, why: 'exited' };
        if (run().exited()) {
            if (!restart || run().code() !== 0) return { ok: false, why: 'exited' };
            if (handedOffAt === null) handedOffAt = Date.now();
            else if (handOffs < HAND_OFF_DELAYS_MS.length && Date.now() - handedOffAt >= HAND_OFF_DELAYS_MS[handOffs]) {
                handOffs += 1;
                handedOffAt = null;
                log('the new version\'s start handed itself on and ended; starting it again');
                restart();
            }
        }
        // The few seconds are for a start that finishes between two looks.
        if (stillStarting()) until = Math.max(until, Math.min(last, Date.now() + 15_000));
        // A look costs a refused local connection, about a millisecond.
        await pause(120);
        addSleep();
    }
    return { ok: false, why: 'timeout', seconds: Math.round((Date.now() - from) / 1000) };
}

/** Read by the launcher: a swap journal with a LIVE updater is work in progress,
 *  one without is a swap that was cut short (launcher.js). With the time, so a pid
 *  the system has since handed to some other process is recognised as stale by its
 *  age; written again after a sleep, which is no age. */
function sayRunning() {
    writeFileSync(join(upd, 'updater.pid'), `${process.pid} ${Date.now()}`);
}

function start() {
    const { target, args = [] } = plan.relaunch;
    // Marked as the updater's: launcher.js never takes it for a start that
    // came while the files were moving (updateCore.js `startsMidSwap`).
    const child = spawn(target, args, { cwd: appRoot, detached: true, stdio: 'ignore', env: { ...process.env, [UPDATER_START_ENV]: '1' } });
    let gone = false;
    let code = null;
    child.on('exit', (c) => { gone = true; code = c; });
    child.on('error', (e) => { gone = true; log(`could not start ${target}: ${e.message}`); });
    child.unref();
    return { child, exited: () => gone, code: () => code };
}

/** Stop a version that did not come up, and everything it started. */
function stop(child) {
    if (!child?.pid) return;
    try {
        if (process.platform === 'win32') {
            spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15_000 });
        } else {
            process.kill(-child.pid, 'SIGKILL');
        }
    } catch { /* already gone */ }
}

function finish(result) {
    const text = JSON.stringify({ ...result, at: new Date().toISOString() }, null, 2);
    try { writeDurably(resultFile, text); } catch { writeFileSync(resultFile, text); }
    log(result.ok ? `installed ${result.to}` : `${result.to} not installed: ${result.reason}`);
}

(async () => {
    sayRunning();
    process.on('exit', () => { try { rmSync(join(upd, 'updater.pid'), { force: true }); } catch { /* gone */ } });
    const ready = readJson(join(upd, 'ready.json'));
    const installed = readJson(join(appRoot, 'package.json'))?.version || '0.0.0';
    const base = { from: installed, to: ready?.version || null };

    // 2. Verify before anything moves: while the app closes, since the check
    //    reads only the staged files and the copy it was staged against,
    //    neither of which the closing app writes. What it finds is acted on
    //    only once the app has gone.
    const checkStarted = Date.now();
    const checked = verifyStaged(ready, installed).then((r) => ({ ...r, ms: Date.now() - checkStarted }));
    if (!await waitForExit(plan.waitPids || [], 60_000)) {
        // The app is still running: moving its files now would break it, and
        // starting another copy beside it would put two servers on one
        // library. Do nothing; the next "Restart to update" tries again.
        finish({ ...base, ok: false, step: 'wait', reason: 'Terramentor did not close, so nothing was changed.' });
        return;
    }
    log(`app closed; installing ${base.to} over ${installed}`);
    if (!instanceKey) log('no instance key to check the new version against; accepting the library id alone');
    log(planChannels ? `taking releases of: ${planChannels.join(', ')}${plan.channels === planChannels ? '' : ' (the plan\'s list was not a valid one)'}`
        : 'the plan names no channels; taking releases of either');

    const { problem, list, otherChannel, ms: checkMs } = await checked;
    if (!problem) log(`checked the update in ${checkMs} ms`);
    if (problem) {
        // A damaged staging area is thrown away so the next try downloads again.
        if (!otherChannel) {
            rmSync(nextDir, { recursive: true, force: true });
            rmSync(join(upd, 'ready.json'), { force: true });
        }
        finish({ ...base, ok: false, step: 'verify', reason: otherChannel ? `${problem} Nothing was changed.` : `The downloaded update failed its check (${problem}). Nothing was changed.` });
        start();
        return;
    }

    // 3. Swap.
    // The installed list only widens what counts as the app's; one that cannot
    // be read is not a reason to stop half way with the app already closed.
    let installedList = null;
    try { installedList = parseFileList(readFileSync(join(appRoot, 'files.json'), 'utf8')); } catch { /* the new list alone */ }
    const names = appTopLevel(installedList, list);
    // What recovers a swap cut short (recover.js) was written a moment ago: on
    // the disk before anything moves. The runtime beside it is a link, or in use.
    for (const d of ['.', 'desktop', 'server']) for (const f of readdirSync(join(upd, 'runner', d), { withFileTypes: true })) {
        if (f.isFile()) try { flushFile(join(upd, 'runner', d, f.name)); } catch { /* the swap itself does not need it */ }
    }
    let journal;
    const swapStarted = Date.now();
    try {
        journal = await swapIn({ appRoot, nextDir, previousDir, names, journalFile });
    } catch (e) {
        finish({ ...base, ok: false, step: 'swap', code: e.code || null, reason: `Files of the app could not be replaced (${e.code || e.message}). Nothing was changed.` });
        start();
        return;
    }
    log(`swapped ${names.length} entries in ${Date.now() - swapStarted} ms`);

    // 4–5. Start it and watch.
    rmSync(join(upd, 'start-failed.txt'), { force: true });
    const t0 = Date.now();
    let run = start();
    const up = await waitHealthy({ version: ready.version, run: () => run, restart: () => { run = start(); } });
    if (up.ok) {
        // The result before the journal: an open page asks again only while
        // the journal is there (`trial`), so a result written after it, behind
        // the slow delete of the download, landed after the asking had stopped.
        try {
            finish({ ...base, ok: true, startedInMs: Date.now() - t0, port: up.port });
        } finally {
            rmSync(journalFile, { force: true });
            rmSync(join(upd, 'ready.json'), { force: true });
            rmSync(join(upd, 'download'), { recursive: true, force: true });
            rmSync(nextDir, { recursive: true, force: true });
        }
        // The version before the last one, which the swap set aside: the new
        // one answers, so it is no longer needed.
        await sweepAside(upd);
        return;
    }
    await rollBack({ base, installed, ready, journal, run, up });
})().catch((e) => {
    log(`unexpected: ${e.stack || e.message}`);
    // Still say something the app can show, and start whatever is installed:
    // the person pressed "Restart" and must not be left with no app.
    try { finish({ ok: false, step: 'updater', to: readJson(join(upd, 'ready.json'))?.version || null, reason: `The updater stopped unexpectedly (${e.code || e.message}).` }); } catch { /* the log line stands */ }
    try { start(); } catch { /* nothing more to try */ }
    process.exitCode = 1;
});

/** The staged update, checked against the release: its signed manifest, the
 *  channel, the version, the file list and every file. Never throws; returns
 *  `{ problem, list, otherChannel }`, `problem` null when all is well. */
async function verifyStaged(ready, installed) {
    let problem = null, list = null, otherChannel = false;
    try {
        if (!ready || typeof ready.version !== 'string') throw new Error('No update is staged.');
        // The release's signed manifest, checked again with the keys of the
        // version installed now (this copy of updateCore.js is that version's):
        // each channel's release must carry the signature of the key listed
        // for it.
        const manifest = verifySignedManifest(readIfThere(join(upd, 'manifest.json')), readIfThere(join(upd, SIGNATURE_NAME)), { channels: CHANNELS });
        // Then its channel, against the ones this copy follows (planChannels
        // above). A release of the other channel is not damaged, only not
        // wanted now: it stays staged, so switching back makes it ready again.
        // Only while ready.json names the channel the signed manifest does
        // (a missing one reads as nightly, as on the server): the server offers
        // it by that label, and a wrong one would have Restart offered and
        // refused over and over. An expired manifest fails the key check above
        // and is thrown away like a damaged one.
        if (planChannels && !planChannels.includes(manifest.channel)) {
            otherChannel = (ready.channel === 'stable' ? 'stable' : 'nightly') === manifest.channel;
            throw new Error(`The release is on the ${manifest.channel} channel, which this copy does not follow.`);
        }
        if (manifest.version !== ready.version) throw new Error(`The signed manifest (${manifest.version}) does not match the staged update (${ready.version}).`);
        if (compareVersions(manifest.version, installed) <= 0) throw new Error(`${manifest.version} is not newer than ${installed}.`);
        // The file list's hash from the signed manifest, never from ready.json.
        // Relative to the app either way, so a macOS bundle's list (fileListRef)
        // is read from the staging area exactly where a flat package's is.
        const ref = fileListRef(manifest.assets?.[`${process.platform}-${process.arch}`])?.files;
        if (!ref || safeRelPath(ref.path) !== ref.path || !/^[0-9a-f]{64}$/.test(ref.sha256 || '')) throw new Error('The signed manifest names no file list for this computer.');
        const text = readFileSync(join(nextDir, ...ref.path.split('/')));
        if (sha256(text) !== ref.sha256) throw new Error('The staged file list is not the release\'s.');
        list = parseFileList(text.toString('utf8'), { version: manifest.version });
        problem = await verifyTree(nextDir, list, { linkedFrom: appRoot });
    } catch (e) {
        problem = e.message;
    }
    return { problem, list, otherChannel };
}

/** The new version did not come up: stop it, put the installed one back, say why. */
async function rollBack({ base, installed, ready, journal, run, up }) {
    log(`${ready.version} did not come up (${up.why}); putting ${installed} back`);
    // A start that ended long ago (it handed itself on) keeps its pid only on
    // paper: the system may have given it to another program since.
    if (!run.exited()) {
        stop(run.child);
        await waitForExit([run.child.pid].filter(Boolean), 15_000);
    }
    // A copy it handed itself to, if one still holds the lock, is not this
    // updater's to stop; the old version's start below hands itself to it in turn.
    const note = () => {
        rmSync(join(upd, 'ready.json'), { force: true });
        let said = '';
        try { said = readFileSync(join(upd, 'start-failed.txt'), 'utf8').trim().split(/\r?\n/).filter(Boolean).slice(0, 3).join(' ').slice(0, 300); } catch { /* it only exited */ }
        rmSync(join(upd, 'start-failed.txt'), { force: true });
        finish({
            ...base, ok: false, step: 'start', failed: ready.version,
            reason: up.why === 'exited'
                ? `Version ${ready.version} stopped while starting, so Terramentor went back to ${installed}.`
                : `Version ${ready.version} did not start within ${up.seconds} seconds, so Terramentor went back to ${installed}.`,
            // What the new version itself reported, kept apart so the note can
            // show it under Details without repeating the sentence above.
            ...(said ? { said } : {}),
        });
    };
    try {
        await undoSwap({ journal, journalFile, whenBack: note });
    } catch (e) {
        finish({ ...base, ok: false, step: 'rollback', reason: `The new version did not start and the old one could not be put back (${e.code || e.message}). The old files are in ${previousDir}.` });
        // The journal stays for the next start to undo (launcher.js), but no
        // updater is watching any more, so this is no longer a trial: the
        // launcher reads a live updater pid for that, which goes with this exit.
        return;
    }
    // No second start here: a tray older than this updater ends with 0 after
    // showing why it could not start, and a retry would only show that box again.
    const back = start();
    const ok = await waitHealthy({ version: installed, run: () => back });
    log(ok.ok ? `${installed} is running again` : `${installed} did not come back up (${ok.why})`);
}
