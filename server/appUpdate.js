// Getting the next version of a desktop install ready: download it, check it,
// stage it beside the running app. Installing it is somebody else's job.
//
// The line this file holds is the one server/version.js drew: the server never
// installs anything. What it may do, when the person presses "Update
// available", is fetch the release the update check offered — only from this
// repository's releases, only a version newer than the running one — check
// every byte against that release's manifest, and lay it out under
// `<app>/.update/next`. Nothing downloads without that press, and nothing
// installs without the second one, "Restart to update", which the person
// chooses when nothing important is running. The app's own files are not
// touched here. The swap is desktop/updater.js, a separate process the
// launcher starts after the app has exited, which checks the staged files
// again before it moves anything.
//
// So the most a caller of these endpoints can do is make this install fetch
// and, on "Restart to update", run the newest official release — the same
// thing the person would get by downloading the zip by hand.
//
// HOW LITTLE IT DOWNLOADS. A release zip is ~125 MB, and between two releases
// only a few MB of it usually changes (a few hundred of ~6,000 files; the Node
// runtime and the libraries are identical). The zip's table
// of contents sits at its end and says where each file's bytes are, so the
// changed files are fetched with HTTP Range requests and the rest are taken
// from the running install — after hashing them, so a damaged install is not
// carried forward. A server that will not answer a range gets the whole zip,
// resumed where a cut left it. GitHub sends every download on to its file
// host, another origin, so the Range header must survive that hop
// (netSafety.js CROSS_ORIGIN_HEADERS): without it the host answers with the
// whole zip and every update is a full download. The `.gz`/`.br` twins of the
// changed files are made here, not downloaded (staticTwins.js).

import { copyFileSync, chmodSync, existsSync, linkSync, mkdirSync, openSync, readFileSync, readSync, closeSync, rmSync, statSync, statfsSync, writeFileSync, createWriteStream } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { Readable, Transform } from 'node:stream';
import { appVersion, compareVersions, downloadPrefix, readBuildInfo, updateChannel, userAgent } from './version.js';
// Every request of a download goes through the app's outbound guard: GitHub
// answers a release download with a redirect, and each hop is vetted (and its
// socket pinned) like any other fetch the server makes. The gates pass their
// own fetch for the stand-in GitHub on loopback.
import { safeFetch } from './netSafety.js';
import { TWIN_SUFFIXES, twinOf } from './staticTwins.js';
import { appPlacement, macBundleOf } from './appPlacement.js';
import { keyed } from './clientError.js';

const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** desktop/updateCore.js, loaded on first use: the Docker image ships no
 *  `desktop/`, and nothing in a container ever downloads an app. */
let corePromise = null;
const loadCore = () => (corePromise ||= import('../desktop/updateCore.js'));

/** Set by desktop/launcher.js: the one thing that can start the updater, because
 *  it is the process that knows how this copy was started and has to get out of
 *  the way. Without it (a checkout, `npm run dev`) this install cannot install. */
let installer = null;
export function setUpdateInstaller(fn) { installer = typeof fn === 'function' ? fn : null; }

/** The channels whose releases a copy following `channel` takes. Stable takes
 *  stable releases; Nightly, which is offered the newest of either
 *  (server/version.js), takes both. Staging, Restart and the updater's own
 *  check all answer by this one rule. */
export const channelsFor = (channel) => (updateChannel(channel) === 'nightly' ? ['stable', 'nightly'] : ['stable']);

/** Which channel this copy follows, read from the setting each time it is
 *  asked (server/routes/system.js registers the reader). With none
 *  registered, Stable: the copy that takes less. */
let channelReader = null;
export function setChannelReader(fn) { channelReader = typeof fn === 'function' ? fn : null; }
export const followedChannel = () => updateChannel(channelReader ? channelReader() : 'stable');

/** The channel of the staged release, as staging read it from the signed
 *  manifest. A ready.json without one was staged by a version before this
 *  rule, which staged either channel's releases: it counts as nightly, so a
 *  copy on Stable does not install it. */
const stagedChannel = (ready) => (ready?.channel === 'stable' ? 'stable' : 'nightly');

/** What a download is of, before its manifest has been read: GitHub marks a
 *  nightly as a prerelease. Used only to stop a download a channel switch no
 *  longer wants; what may be installed is judged by the signed manifest. */
const offeredChannel = (latest) => (latest?.prerelease ? 'nightly' : 'stable');

const MAX_MANIFEST_BYTES = 1024 * 1024;
const RANGE_TIMEOUT_MS = 120_000;
const RANGE_TRIES = 3;
/** Range reads in flight at once. Each is its own connection (netSafety keeps
 *  none alive), so a delta of fifty reads one after another spent most of its
 *  time opening connections rather than receiving bytes. */
const RANGE_LANES = 4;
/** Unchanged bytes between two changed files that are read through rather
 *  than skipped with a request of their own. Measured on real releases (9 Dec
 *  2026): 256 KB read the compressed twins of nearly every changed chunk as
 *  filler, so rebuilding them saved little; at 64 KB the 1.8.0-nightly.20261204.2
 *  to 1.9.0-nightly.20261208.3 delta fell from 17.2 to 9.4 MB, in 50 reads. */
const RANGE_GAP = 64 * 1024;
/** A whole-package download that receives nothing for this long has stalled. */
const IDLE_MS = 60_000;

/** In-memory progress of the one download that may run at a time. Everything
 *  that must survive a restart is a file under `.update/`. */
let job = null;   // { version, channel, phase, received, total, mode, error, controller }

/** When Restart last handed over to the updater (requestInstall). */
let installRequestedAt = -Infinity;
const INSTALL_LATCH_MS = 15_000;

const updateDir = (appRoot) => join(appRoot, '.update');

/**
 * Can THIS copy update itself, and if not, why not — in the words the panel
 * shows. A packaged desktop copy, with the file list a release ships, in a
 * folder this user may write to, started by the launcher. A macOS app bundle
 * must also be somewhere it can stay (server/appPlacement.js): a translocated
 * copy is read-only and gone when it quits.
 */
export function installSupport({
    appRoot = APP_ROOT, deployment = appVersion().deployment, hasInstaller = installer !== null,
    platform = process.platform, writable,
} = {}) {
    if (deployment !== 'desktop') return { supported: false, reason: deployment };
    if (!readBuildInfo(appRoot)) return { supported: false, reason: 'checkout' };
    if (!existsSync(join(appRoot, 'files.json'))) return { supported: false, reason: 'no-file-list' };
    if (!hasInstaller) return { supported: false, reason: 'no-launcher' };
    const placement = appPlacement({ appRoot, platform, ...(writable ? { writable } : {}) });
    if (placement?.problem) return { supported: false, reason: placement.problem };
    // Inside a bundle the permissions answer, never a test write: see mayWrite.
    if (placement) return { supported: true, reason: null };
    try {
        mkdirSync(updateDir(appRoot), { recursive: true });
        const probe = join(updateDir(appRoot), '.write-test');
        writeFileSync(probe, '');
        rmSync(probe, { force: true });
    } catch {
        return { supported: false, reason: 'read-only' };
    }
    return { supported: true, reason: null };
}

const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

/** What /api/updates adds about installing: can it, what is happening, what is
 *  staged, and what the last attempt did (`.update/result.json`, written by the
 *  updater; shown until dismissed, or for a success until the next launch). */
export function installState({ appRoot = APP_ROOT, current = appVersion().version, latest = null, deployment, channel = followedChannel() } = {}) {
    const support = installSupport({ appRoot, deployment });
    // A release staged before a switch to a channel that does not take it (a
    // nightly, then Stable) is not offered: its files stay on disk, so
    // switching back makes it ready again without a download.
    const staging = readJson(join(updateDir(appRoot), 'ready.json'));
    const ready = staging && channelsFor(channel).includes(stagedChannel(staging)) ? staging : null;
    // A staged version a newer release has overtaken is not "ready": restarting
    // into it would install something already out of date and offer the newer
    // one straight after. The panel offers the newer one instead, and its
    // download throws this staging area away (stageUpdate). Only a newer
    // release that can be staged overtakes, and only until its download has
    // failed: a nightly whose manifest is not attached yet, or GitHub not
    // answering, would otherwise strand a good copy that is still on disk.
    // That holds for a failure before the bytes come (manifest, its checks):
    // past those, stageUpdate has removed ready.json, so the good copy is gone
    // and the newer download is resumed by "Try again" instead.
    const newerFailed = job?.phase === 'failed' && job.version === latest?.version;
    const overtaken = !!(ready && latest?.version && latest.manifestUrl && !newerFailed
        && compareVersions(latest.version, ready.version) > 0);
    const staged = ready && !overtaken && compareVersions(ready.version, current) > 0 ? ready.version : null;
    const result = readJson(join(updateDir(appRoot), 'result.json'));
    // What changed in the version now running, kept from the answer that
    // offered it (stageUpdate writes it beside the staged files), so the app
    // can say so after the restart without asking GitHub again.
    const notes = readJson(join(updateDir(appRoot), 'notes.json'));
    const phase = job && job.phase === 'downloading' ? 'downloading'
        : staged ? 'ready'
            : job && job.phase === 'failed' ? 'failed'
                : 'idle';
    return {
        ...support,
        phase,
        version: phase === 'ready' ? staged : job?.version || null,
        // The staged version a newer release overtook, while it is still on disk.
        overtaken: overtaken && phase !== 'downloading' ? ready.version : null,
        step: job?.step || null,
        received: job?.received || 0,
        total: job?.total || 0,
        mode: job?.mode || ready?.mode || null,
        downloadBytes: ready?.bytes ?? null,
        error: phase === 'failed' ? job.error : null,
        result: result && typeof result === 'object' ? result : null,
        notes: notes?.to === current && Array.isArray(notes.releases) ? { releases: notes.releases, omitted: notes.omitted || 0, from: notes.from || null } : null,
        // This server is a new version the updater is still watching: the
        // result above is written a moment after this server first answers,
        // so a page that loads now asks again until the trial ends.
        trial: existsSync(join(updateDir(appRoot), 'swap.json')),
    };
}

export function dismissResult({ appRoot = APP_ROOT } = {}) {
    rmSync(join(updateDir(appRoot), 'result.json'), { force: true });
}

/** An update that worked is news for the run it started, not for every run
 *  after it, so a server drops it when it starts, if it was written before
 *  this process began. Its time, not the order of events: a second launch
 *  made while the updated version was still starting begins before that
 *  version's result is written, and must leave it. A result with no readable
 *  time is an old one. A failure stays until it is dismissed: it asks for
 *  something. */
export function expireResult({ appRoot = APP_ROOT, startedAt = Date.now() - process.uptime() * 1000 } = {}) {
    const file = join(updateDir(appRoot), 'result.json');
    const result = readJson(file);
    if (result?.ok === true && !(Date.parse(result.at) >= startedAt)) rmSync(file, { force: true });
}

/** A failure the panel can explain. `kind` picks the sentence; `detail` is for
 *  the log and the Details line, never the headline. */
class UpdateError extends Error {
    constructor(kind, message) { super(message); this.kind = kind; }
}

function classify(e) {
    if (e instanceof UpdateError) return { kind: e.kind, message: e.message };
    if (e?.name === 'AbortError' || e?.name === 'TimeoutError') return { kind: 'network', message: 'The download stopped responding.' };
    if (e?.code === 'ENOSPC') return { kind: 'space', message: 'The disk is full.' };
    if (['EACCES', 'EPERM', 'EROFS'].includes(e?.code)) return { kind: 'disk', message: 'Terramentor could not write into its own folder.' };
    if (e?.cause || e instanceof TypeError) return { kind: 'network', message: 'Could not reach GitHub. Check the internet connection.' };
    return { kind: 'other', message: e?.message || String(e) };
}

/** One HTTP Range read, retried on a dropped connection. GitHub answers a
 *  release download with a redirect to its file host, which `fetch` follows;
 *  the bytes are checked against the manifest whatever host served them.
 *
 *  `source` is `{ url, direct }`: the release's own address, and the file
 *  host's address it was last sent on to. The first read follows the
 *  redirect and keeps where it landed, so the reads after it go there in one
 *  request instead of two. That address is signed and expires within minutes;
 *  one the host refuses (403 and the like) is dropped and the read asks GitHub
 *  again at once, so a slow download never turns into the whole package. */
async function rangeRead(fetchImpl, source, start, end, signal) {
    // Set once the file host refused its own address: from then on this read
    // goes to GitHub, so a host that refuses every address cannot loop it.
    let viaGitHub = false;
    for (let i = 1; ; i++) {
        const url = viaGitHub ? source.url : source.direct || source.url;
        try {
            const res = await fetchImpl(url, {
                headers: { Range: `bytes=${start}-${end}`, 'User-Agent': userAgent() },
                redirect: 'follow',
                signal: AbortSignal.any([signal, AbortSignal.timeout(RANGE_TIMEOUT_MS)]),
            });
            if (res.status !== 206) {
                // A body the server already dropped rejects the cancel; the
                // answer is still "no ranges", not a network failure.
                await res.body?.cancel().catch(() => {});
                // A busy file host (408, 429 or any 5xx) is a hiccup on this
                // request: it is retried like a dropped connection and must not
                // turn a few MB of delta into the whole package. Every other
                // answer (a 200 that ignores Range, a 416, a 400/403/404/501
                // that will not change) means no ranges: the whole zip.
                const busy = res.status === 408 || res.status === 429 || (res.status >= 500 && res.status !== 501);
                if (!busy && url !== source.url) {
                    // The file host's address expired: back to GitHub for a
                    // fresh one, not counted as a try.
                    if (source.direct === url) source.direct = null;
                    viaGitHub = true;
                    i--;
                    continue;
                }
                throw new UpdateError(busy ? 'network' : 'no-range', `The download server answered ${res.status} to a partial request.`);
            }
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length !== end - start + 1) throw new UpdateError('network', 'A part of the download arrived cut short.');
            const total = Number(/\/(\d+)\s*$/.exec(res.headers.get('content-range') || '')?.[1]);
            if (url === source.url && res.url && res.url !== url) source.direct = res.url;
            return { buf, total };
        } catch (e) {
            if (signal.aborted || e instanceof UpdateError && e.kind !== 'network' || i >= RANGE_TRIES) throw e;
            // A stop, or another read failing (`halt`), ends the wait at once.
            await sleep(1000 * i, undefined, { signal }).catch(() => {});
            if (signal.aborted) throw signal.reason;
        }
    }
}

/** A byte range read in pieces of RANGE_CHUNK, each its own request with its
 *  own time limit and retries. One changed file can be the whole ~80 MB
 *  runtime: as a single request on a slow line it never finished inside the
 *  limit, every retry started again from byte 0, and nothing moved on screen. */
const RANGE_CHUNK = 4 * 1024 * 1024;
async function rangeReadChunked(fetchImpl, source, start, end, signal, onChunk = () => {}, chunk = RANGE_CHUNK) {
    const parts = [];
    let total;
    for (let at = start; at <= end; at += chunk) {
        const r = await rangeRead(fetchImpl, source, at, Math.min(end, at + chunk - 1), signal);
        parts.push(r.buf);
        total ??= r.total;
        onChunk(r.buf.length);
    }
    return { buf: parts.length === 1 ? parts[0] : Buffer.concat(parts), total };
}

/** A small file of the release (the manifest, its signature) as bytes, or null
 *  when the release has no such file (404). Anything else that is not a 200
 *  is a failure to reach GitHub. `what` names the file in that message. */
async function getSmall(fetchImpl, url, signal, what) {
    const res = await fetchImpl(url, {
        headers: { 'User-Agent': userAgent() },
        redirect: 'follow',
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    });
    if (res.status === 404) { await res.body?.cancel().catch(() => {}); return null; }
    if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new UpdateError('network', `GitHub answered ${res.status} for the release's ${what}.`);
    }
    // Counted as it arrives and cut off past the cap, never read whole first
    // (leaving the loop early cancels the stream).
    const parts = [];
    let total = 0;
    for await (const chunk of res.body ?? []) {
        total += chunk.length;
        if (total > MAX_MANIFEST_BYTES) throw new UpdateError('origin', `The release's ${what} is implausibly large.`);
        parts.push(chunk);
    }
    return Buffer.concat(parts);
}

/** Write bytes to `file` under `root`, making folders, keeping the exec bit. */
function put(root, rel, buf, exec) {
    const file = join(root, ...rel.split('/'));
    mkdirSync(dirname(file), { recursive: true });
    // Unlink first: a staged file can be a hard link to the INSTALLED copy, and
    // writing through it would change the running app's file in place.
    rmSync(file, { force: true });
    writeFileSync(file, buf);
    if (exec && process.platform !== 'win32') chmodSync(file, 0o755);
}

/** An unchanged file is a hard link to the running install's copy when the
 *  file system allows it (same volume, NTFS/ext4/APFS), else a copy. */
function reuse(fromRoot, toRoot, rel) {
    const from = join(fromRoot, ...rel.split('/'));
    const to = join(toRoot, ...rel.split('/'));
    mkdirSync(dirname(to), { recursive: true });
    rmSync(to, { force: true });
    try { linkSync(from, to); } catch { copyFileSync(from, to); }
}

/**
 * Download and stage `latest` (the update check's answer) into
 * `<appRoot>/.update/next`, ending with `.update/ready.json`. Resolves when
 * done; throws an UpdateError (or a file-system error) otherwise. Re-running
 * after a cut keeps every staged file whose hash still matches.
 */
export async function stageUpdate({
    latest, appRoot = APP_ROOT, current = appVersion().version, platform = `${process.platform}-${process.arch}`,
    fetchImpl = safeFetch, signal = new AbortController().signal, onProgress = () => {}, freeBytes = defaultFreeBytes,
    chunkBytes = RANGE_CHUNK, idleMs = IDLE_MS,
    // The gates sign their stand-in releases with keys of their own; the app
    // always uses the list in desktop/updateCore.js, and judges expiry by the
    // clock. Neither is reachable from a request.
    releaseKeys = null, now = Date.now(),
}) {
    const core = await loadCore();
    if (!latest || compareVersions(latest.version, current) <= 0) throw new UpdateError('origin', 'There is no newer version to download.');
    const prefix = downloadPrefix();
    if (!core.releaseAssetUrl(latest.manifestUrl, { downloadPrefix: prefix, tag: latest.tag, name: 'manifest.json' })) {
        throw new UpdateError('manual', 'This release has no manifest, so it can only be installed by downloading it.');
    }
    // The signature sits beside the manifest, under the same rule for its URL.
    const sigUrl = core.releaseAssetUrl(`${latest.manifestUrl}.sig`, { downloadPrefix: prefix, tag: latest.tag, name: core.SIGNATURE_NAME });
    if (!sigUrl) throw new UpdateError('manual', 'This release has no manifest, so it can only be installed by downloading it.');
    const manifestBytes = await getSmall(fetchImpl, latest.manifestUrl, signal, 'manifest');
    if (!manifestBytes) throw new UpdateError('manual', 'This release has no manifest, so it can only be installed by downloading it.');
    const sig = await getSmall(fetchImpl, sigUrl, signal, 'signature');
    let manifest, asset;
    try {
        // A stable install takes stable releases only; a nightly one, which is
        // offered the newest of either, takes both (server/version.js).
        manifest = core.verifySignedManifest(manifestBytes, sig, {
            keys: releaseKeys || core.RELEASE_KEYS,
            channels: latest.channel === 'nightly' ? ['stable', 'nightly'] : ['stable'],
            now,
        });
        asset = core.assertManifest(manifest, { version: latest.version, tag: latest.tag, platform, downloadPrefix: prefix });
    } catch (e) {
        throw new UpdateError(e.kind || 'origin', e.message);
    }
    const ref = core.fileListRef(asset);
    if (!ref) throw new UpdateError('manual', 'This release was built before one-click updates, so it can only be installed by downloading it.');
    // A macOS copy is either an app bundle with the app inside it or, built
    // before that layout, a folder beside a thin bundle; files move between
    // two copies of the same shape only. The jump from the folder to the
    // bundle is one download, because the bundle is a new thing to put in
    // Applications.
    if (!!asset.bundle !== !!macBundleOf(appRoot)) {
        throw new UpdateError('manual', 'This release is packaged differently from this copy, so it can only be installed by downloading it.');
    }

    const upd = updateDir(appRoot);
    const nextDir = join(upd, 'next');
    // A staging area for another version (an older offer, a failed try) is
    // thrown away; one for this version is resumed.
    const marker = join(upd, 'next.version');
    // First, so nothing offers a staging area while it is being changed.
    rmSync(join(upd, 'ready.json'), { force: true });
    if (!existsSync(marker) || readFileSync(marker, 'utf8') !== latest.version) {
        rmSync(marker, { force: true });
        // Not rmSync: an earlier version's staging area is a whole app, and
        // deleting it held the server still for a second (measured 0.62 s).
        await rm(nextDir, { recursive: true, force: true, maxRetries: 3 });
        await rm(join(upd, 'download'), { recursive: true, force: true, maxRetries: 3 });
        mkdirSync(nextDir, { recursive: true });
        writeFileSync(marker, latest.version);
    }

    let staged;
    try {
        staged = await stageByRanges({ core, asset, ref, appRoot, nextDir, fetchImpl, signal, onProgress, freeBytes, version: latest.version, chunkBytes });
    } catch (e) {
        if (!(e instanceof UpdateError) || e.kind !== 'no-range') throw e;
        staged = await stageFromZip({ core, asset, ref, appRoot, nextDir, upd, fetchImpl, signal, onProgress, freeBytes, version: latest.version, idleMs });
    }

    const problem = await core.verifyTree(nextDir, staged.list, { linkedFrom: appRoot });
    if (problem) throw new UpdateError('hash', `The staged update failed its check: ${problem}.`);
    const ready = {
        // The release's channel from the signed manifest, not the one this
        // copy followed while it downloaded: on Nightly that can be a stable
        // release, which a later switch to Stable still takes.
        schema: 1, version: latest.version, tag: latest.tag, channel: manifest.channel, platform, from: current,
        files: ref.files, mode: staged.mode, bytes: staged.bytes, twinsDownloaded: staged.twinsDownloaded || 0, stagedAt: new Date().toISOString(),
    };
    // The signed manifest as it arrived, for the updater: it checks the
    // signature again and takes the file list's hash from these bytes, never
    // from ready.json, which is only this server's word.
    writeFileSync(join(upd, 'manifest.json'), manifestBytes);
    writeFileSync(join(upd, core.SIGNATURE_NAME), sig);
    writeFileSync(join(upd, 'ready.json'), JSON.stringify(ready, null, 2));
    // The updater removes ready.json once it has installed; this file stays,
    // so the version it installed can show what changed (installState).
    const notes = latest.notes && Array.isArray(latest.notes.releases)
        ? { to: latest.version, from: current, releases: latest.notes.releases.filter((n) => compareVersions(n.version, current) > 0), omitted: latest.notes.omitted || 0 }
        : null;
    if (notes) writeFileSync(join(upd, 'notes.json'), JSON.stringify(notes));
    else rmSync(join(upd, 'notes.json'), { force: true });
    return ready;
}

function defaultFreeBytes(dir) {
    try { const s = statfsSync(dir); return s.bavail * s.bsize; } catch { return Infinity; }
}

function needSpace(freeBytes, dir, bytes) {
    // Twice what it will write: the swap itself writes nothing, but a disk this
    // close to full will fail the app's own database next.
    if (freeBytes(dir) < bytes * 2) throw new UpdateError('space', `The update needs about ${Math.ceil(bytes * 2 / 1e6)} MB free on this disk.`);
}

/** The delta path: the zip's table of contents, the file list, then only the
 *  files that changed. Only the app's own entries count (`ref.root` below the
 *  top folder); a macOS package's bundle files and README around the app are
 *  never installed by an update. */
async function stageByRanges({ core, asset, ref, appRoot, nextDir, fetchImpl, signal, onProgress, freeBytes, version, chunkBytes }) {
    // Every byte this path takes off the network, for the "downloaded N MB" line.
    let fetched = 0;
    // The file host's address, once the first read has been sent on to it (rangeRead).
    const source = { url: asset.url, direct: null };
    const read = async (start, end, onChunk, sig = signal) => {
        const r = await rangeReadChunked(fetchImpl, source, start, end, sig, onChunk, chunkBytes);
        fetched += r.buf.length;
        return r;
    };
    const head = await read(0, 0);
    if (head.total !== asset.size) throw new UpdateError('hash', 'The package on GitHub is not the size its manifest says.');
    const tailStart = Math.max(0, asset.size - core.TAIL_BYTES);
    const { buf: tail } = await read(tailStart, asset.size - 1);
    let entries, top;
    try {
        const end = core.readEndRecord(tail, asset.size);
        const cd = end.offset >= tailStart
            ? tail.subarray(end.offset - tailStart, end.offset - tailStart + end.size)
            : (await read(end.offset, end.offset + end.size - 1)).buf;
        entries = core.readCentralDirectory(cd, end.offset);
        top = core.topFolder(entries);
    } catch (e) {
        if (e instanceof UpdateError) throw e;
        throw new UpdateError('hash', e.message);
    }
    const base = top + ref.root;
    const byPath = new Map(entries.filter((e) => !e.name.endsWith('/') && e.name.startsWith(base)).map((e) => [e.name.slice(base.length), e]));
    const listEntry = byPath.get(ref.files.path);
    if (!listEntry) throw new UpdateError('hash', 'The package has no file list.');
    if (listEntry.usize !== ref.files.size) throw new UpdateError('hash', 'The package\'s file list does not match the release manifest.');
    const listBytes = core.entryBytes(listEntry, (await read(listEntry.start, listEntry.end - 1)).buf);
    if (core.sha256(listBytes) !== ref.files.sha256) throw new UpdateError('hash', 'The package\'s file list does not match the release manifest.');
    let list;
    try { list = core.parseFileList(listBytes.toString('utf8'), { version }); } catch (e) { throw new UpdateError('hash', e.message); }
    // The same refusal as the whole-zip path: a package holding an app file its
    // signed list does not name was not built as the list says.
    const listed = new Set(list.files.map((f) => f.path));
    for (const rel of byPath.keys()) {
        if (rel !== ref.files.path && !listed.has(rel)) throw new UpdateError('hash', `${rel} is in the package but not in its file list.`);
    }
    put(nextDir, ref.files.path, listBytes, false);

    let installed = null;
    try { installed = core.parseFileList(readFileSync(join(appRoot, 'files.json'), 'utf8')); } catch { /* fetch everything */ }
    const plan = core.planFiles(list, installed);

    // Reuse: hash the running install's copy first. On a hard disk with a cold
    // cache this is the slow step (thousands of files, nearly all of it
    // seeking), so it reports progress of its own.
    // Eight files at a time: on a fresh install every first read waits for the
    // antivirus as well as the disk.
    // Progress in BYTES checked, not files: one large file (the runtime is
    // ~80 MB) otherwise holds a file count still long enough to look stuck.
    const toFetch = [...plan.fetch];
    const reuseBytes = plan.reuse.reduce((n, f) => n + f.size, 0);
    let checked = 0, next = 0, since = 0;
    onProgress({ step: 'checking', received: 0, total: reuseBytes, mode: 'delta' });
    // One worker failing stops the rest, and the step ends only when all eight
    // have: `Promise.all` would reject at once and leave seven still linking
    // files into the staging folder, where a second try then races them.
    let failure = null;
    const worker = async () => {
        try {
            while (next < plan.reuse.length && !failure) {
                if (signal.aborted) throw signal.reason;
                const f = plan.reuse[next++];
                const local = join(appRoot, ...f.path.split('/'));
                const ok = existsSync(local) && statSync(local).size === f.size && await core.sha256File(local) === f.sha256;
                if (ok) reuse(appRoot, nextDir, f.path); else toFetch.push(f);
                checked += f.size;
                if (++since >= 50) { since = 0; onProgress({ step: 'checking', received: checked, total: reuseBytes, mode: 'delta' }); }
            }
        } catch (e) { failure ??= { error: e }; }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    if (failure) throw failure.error;
    // Resume: a file already staged with the right hash stays.
    const todo = [];
    for (const f of toFetch) {
        const p = join(nextDir, ...f.path.split('/'));
        if (existsSync(p) && statSync(p).size === f.size && await core.sha256File(p) === f.sha256) continue;
        const entry = byPath.get(f.path);
        if (!entry || entry.usize !== f.size) throw new UpdateError('hash', `The package and its file list disagree about ${f.path}.`);
        todo.push({ ...entry, file: f });
    }
    needSpace(freeBytes, appRoot, todo.reduce((n, e) => n + e.usize, 0));
    // A `.gz` or `.br` beside a listed file is that file compressed
    // (server/staticTwins.js): it is made here once the file is staged, and
    // downloaded only if what is made here is not the release's.
    const twinOfListed = (path) => TWIN_SUFFIXES.some((s) => path.endsWith(s)) && listed.has(path.slice(0, -3));
    const twins = todo.filter((e) => twinOfListed(e.file.path));
    let total = 0, received = 0;
    await fetchEntries(todo.filter((e) => !twinOfListed(e.file.path)));
    const missed = [];
    let at = 0, makeFailure = null;
    // A write that fails (a full disk) ends all four before this step does,
    // as with the reuse workers. A stop is not checked here: like the whole
    // zip's unpack, work that needs no network is finished and staged.
    const maker = async () => {
        try {
            while (at < twins.length && !makeFailure) {
                const e = twins[at++];
                const f = e.file;
                let made = null;
                try { made = await twinOf(readFileSync(join(nextDir, ...f.path.slice(0, -3).split('/'))), f.path.slice(-3)); } catch { /* downloaded instead */ }
                if (makeFailure) break;   // another one's write failed meanwhile: write nothing more
                if (made && made.length === f.size && core.sha256(made) === f.sha256) put(nextDir, f.path, made, f.exec);
                else missed.push(e);
            }
        } catch (e) { makeFailure ??= { error: e }; }
    };
    // As many at once as the thread pool runs (four by default).
    await Promise.all(Array.from({ length: 4 }, maker));
    if (makeFailure) throw makeFailure.error;
    await fetchEntries(missed);
    // Counted for the log: a runtime whose compression differs from the
    // build's makes every twin a download, and that should show.
    return { list, mode: 'delta', bytes: fetched, twinsDownloaded: missed.length };

    /** Download these entries: coalesced into reads, RANGE_LANES at a time,
     *  each file checked against the list as its read arrives. One read
     *  failing cuts the others' reads off (`halt`), and this ends only when
     *  every lane has, as the reuse workers above do. */
    async function fetchEntries(entries) {
        if (!entries.length) return;
        const groups = core.coalesce(entries, { gap: RANGE_GAP });
        total += groups.reduce((n, g) => n + (g.end - g.start), 0);
        onProgress({ step: 'downloading', received, total, mode: 'delta' });
        let nextGroup = 0;
        let stop = null;
        const halt = new AbortController();
        const laneSignal = AbortSignal.any([signal, halt.signal]);
        const lane = async () => {
            try {
                while (nextGroup < groups.length && !stop) {
                    if (signal.aborted) throw signal.reason;
                    const g = groups[nextGroup++];
                    const { buf } = await read(g.start, g.end - 1, (n) => {
                        received += n;
                        onProgress({ step: 'downloading', received, total, mode: 'delta' });
                    }, laneSignal);
                    for (const e of g.entries) {
                        let bytes;
                        try {
                            bytes = core.entryBytes(e, buf.subarray(e.start - g.start, e.end - g.start));
                        } catch {
                            throw new UpdateError('hash', `${e.file.path} is damaged in the package.`);
                        }
                        if (core.sha256(bytes) !== e.file.sha256) throw new UpdateError('hash', `${e.file.path} does not match the release.`);
                        put(nextDir, e.file.path, bytes, e.file.exec);
                    }
                }
            } catch (e) { stop ??= { error: e }; halt.abort(); }
        };
        await Promise.all(Array.from({ length: Math.min(RANGE_LANES, groups.length) }, lane));
        if (stop) throw stop.error;
    }
}

/** The fallback: the whole zip, appended to a `.part` file so a cut resumes,
 *  checked against the manifest's hash, then the app's part of it (`ref.root`)
 *  unpacked into the staging area. */
async function stageFromZip({ core, asset, ref, appRoot, nextDir, upd, fetchImpl, signal, onProgress, freeBytes, version, idleMs }) {
    const dlDir = join(upd, 'download');
    mkdirSync(dlDir, { recursive: true });
    const part = join(dlDir, `${asset.name}.part`);
    let have = existsSync(part) ? statSync(part).size : 0;
    if (have > asset.size) { rmSync(part, { force: true }); have = 0; }
    needSpace(freeBytes, appRoot, asset.size * 4);
    onProgress({ step: 'downloading', received: have, total: asset.size, mode: 'full' });
    if (have < asset.size) {
        // An idle limit that is part of the request itself: armed before the
        // headers, re-armed by every chunk, and aborting the fetch when it
        // fires, so a stalled connection ends instead of waiting for a chunk
        // that never comes.
        let idle;
        const ctrlIdle = new AbortController();
        const arm = () => { clearTimeout(idle); idle = setTimeout(() => ctrlIdle.abort(), idleMs); };
        try {
            arm();
            const res = await fetchImpl(asset.url, {
                headers: { 'User-Agent': userAgent(), ...(have ? { Range: `bytes=${have}-` } : {}) },
                redirect: 'follow',
                signal: AbortSignal.any([signal, ctrlIdle.signal]),
            });
            if (!res.ok) throw new UpdateError('network', `GitHub answered ${res.status} for the package.`);
            if (have && res.status !== 206) have = 0;      // the server restarted it from the top
            const count = new Transform({
                transform(chunk, enc, done) {
                    arm();
                    have += chunk.length;
                    onProgress({ step: 'downloading', received: have, total: asset.size, mode: 'full' });
                    done(null, chunk);
                },
            });
            // pipeline: a write error on the .part file rejects here and closes it.
            await pipeline(Readable.fromWeb(res.body), count, createWriteStream(part, { flags: have ? 'a' : 'w' }));
        } catch (e) {
            // What arrived stays in the .part file; the next try resumes there.
            if (e instanceof UpdateError || signal.aborted) throw e;
            if (['ENOSPC', 'EACCES', 'EPERM', 'EROFS'].includes(e?.code)) throw e;
            throw new UpdateError('network', ctrlIdle.signal.aborted ? 'The download stopped responding.' : 'The download was cut off before it finished.');
        } finally {
            clearTimeout(idle);
        }
    }
    if (statSync(part).size !== asset.size) throw new UpdateError('network', 'The download ended before the whole package arrived.');
    if (await core.sha256File(part) !== asset.sha256) {
        rmSync(part, { force: true });
        throw new UpdateError('hash', 'The downloaded package does not match the release manifest, so it was deleted.');
    }

    // Unpack from the local file with the same reader the delta path uses.
    const fd = openSync(part, 'r');
    try {
        const read = (start, len) => { const b = Buffer.alloc(len); readSync(fd, b, 0, len, start); return b; };
        const tailStart = Math.max(0, asset.size - core.TAIL_BYTES);
        const end = core.readEndRecord(read(tailStart, asset.size - tailStart), asset.size);
        const entries = core.readCentralDirectory(read(end.offset, end.size), end.offset);
        const base = core.topFolder(entries) + ref.root;
        // The app's entries only: on macOS the bundle's Info.plist, its
        // executable and the README sit around the app and are not the app's.
        const files = entries.filter((e) => !e.name.endsWith('/') && e.name.startsWith(base));
        const listEntry = files.find((e) => e.name.slice(base.length) === ref.files.path);
        if (!listEntry) throw new UpdateError('hash', 'The package has no file list.');
        if (listEntry.usize !== ref.files.size) throw new UpdateError('hash', 'The package\'s file list does not match the release manifest.');
        const listBytes = core.entryBytes(listEntry, read(listEntry.start, listEntry.end - listEntry.start));
        if (core.sha256(listBytes) !== ref.files.sha256) throw new UpdateError('hash', 'The package\'s file list does not match the release manifest.');
        const list = core.parseFileList(listBytes.toString('utf8'), { version });
        const want = new Map(list.files.map((f) => [f.path, f]));
        // Thousands of files inflated and written in one go held the server
        // still for seconds (4.1 s measured, 5,775 files): every page the
        // person had open stopped answering. It lets other work in every 50 ms.
        let since = Date.now();
        for (const e of files) {
            if (Date.now() - since > 50) {
                await new Promise((r) => setImmediate(r));
                since = Date.now();
            }
            const rel = core.safeRelPath(e.name.slice(base.length));
            if (!rel) throw new UpdateError('hash', `The package names an unsafe path: ${e.name}`);
            const f = want.get(rel);
            if (!f && rel !== ref.files.path) throw new UpdateError('hash', `${rel} is in the package but not in its file list.`);
            put(nextDir, rel, core.entryBytes(e, read(e.start, e.end - e.start)), f?.exec);
        }
        return { list, mode: 'full', bytes: asset.size };
    } finally {
        closeSync(fd);
        // Unpacked or not, the zip is not kept: it is the size of the app.
        rmSync(dlDir, { recursive: true, force: true });
    }
}

/**
 * Start a download in the background if none is running. Returns at once; the
 * panel reads progress from `installState`. `latest` comes from the stored
 * update check, never from the request.
 */
export function startDownload({ latest, appRoot = APP_ROOT, current, fetchImpl, log = console, releaseKeys, now } = {}) {
    if (job?.phase === 'downloading') return false;
    const controller = new AbortController();
    job = { version: latest?.version || null, channel: offeredChannel(latest), phase: 'downloading', received: 0, total: 0, mode: null, error: null, controller };
    const mine = job;
    stageUpdate({
        // `current`, `releaseKeys` and `now` are the gates' (see stageUpdate); the routes pass none.
        latest, appRoot, current, fetchImpl, signal: controller.signal, releaseKeys, now,
        onProgress: ({ step, received, total, mode }) => { Object.assign(mine, { step, received, total, mode }); },
    }).then((ready) => {
        // Stopped after its last network read (Stop download, or a switch to a
        // channel that does not take it): the files are staged and ready.json
        // says so, and installState decides from that, as for any staged copy.
        // The job is forgotten either way, so the panel names nothing it does
        // not offer.
        if (controller.signal.aborted) {
            if (job === mine) job = null;
            log.log?.(`[update] download of ${ready.version} was stopped as it finished; it stays staged`);
            return;
        }
        mine.phase = 'ready';
        const twins = ready.twinsDownloaded ? `; ${ready.twinsDownloaded} compressed copies made here differed from the release's and were downloaded` : '';
        log.log?.(`[update] ${ready.version} is ready (${ready.mode}, ${(ready.bytes / 1e6).toFixed(1)} MB downloaded${twins})`);
    }, (e) => {
        // Stopped by the person: back to "available", and what arrived stays
        // (staged files, a .part) so the next press continues from there.
        if (controller.signal.aborted) {
            if (job === mine) job = null;
            log.log?.(`[update] download of ${mine.version} stopped`);
            return;
        }
        mine.phase = 'failed';
        mine.error = classify(e);
        log.warn?.(`[update] download of ${mine.version} failed: ${mine.error.kind}: ${e?.message || e}`);
    });
    return true;
}

/** "Stop download". Nothing staged so far is thrown away. */
export function cancelDownload() {
    if (job?.phase !== 'downloading') return false;
    job.controller.abort();
    return true;
}

/** The channel was switched (server/routes/system.js, once the setting is
 *  written). A download of a release the new channel does not take stops, as
 *  "Stop download" does: what arrived stays, so switching back and pressing
 *  again continues it. A finished or failed one is forgotten, so the panel
 *  does not go on naming it. A staged copy needs nothing here: installState
 *  reads the channel each time it is asked. */
export function channelChanged({ channel = followedChannel(), log = console } = {}) {
    if (!job || channelsFor(channel).includes(job.channel)) return false;
    if (job.phase === 'downloading') {
        log.log?.(`[update] the ${channel} channel does not take ${job.version}: stopping its download`);
        job.controller.abort();
    } else {
        job = null;
    }
    return true;
}

/** "Restart to update": hand over to the launcher, which starts the updater and
 *  then stops this process. Refused unless a newer version is staged, of a
 *  channel this copy follows. */
export function requestInstall({ appRoot = APP_ROOT, current = appVersion().version, latest = null, deployment, channel = followedChannel(), now = Date.now() } = {}) {
    const state = installState({ appRoot, current, latest, deployment, channel });
    if (!state.supported) return { ok: false, status: 409, ...keyed('This copy of Terramentor cannot install updates itself.') };
    if (state.phase !== 'ready') return { ok: false, status: 409, ...keyed('No downloaded update is ready to install.'), overtaken: state.overtaken !== null };
    // Restart pressed in two tabs: each waited on GitHub (freshUpdateState),
    // and both land here together. One updater runs; the other press hears
    // the same answer. A window rather than a flag, so an updater that could
    // not start (the launcher writes result.json) leaves Restart pressable.
    if (now - installRequestedAt < INSTALL_LATCH_MS) return { ok: true, version: state.version };
    installRequestedAt = now;
    const run = installer;
    // After the answer has gone out, so the page hears "restarting" before the
    // connection drops. The updater is told which channels to take: those of
    // the press, the ones the check above was made with. A switch in the
    // moment before the hand-over does not take back a Restart already
    // answered, which would leave the page waiting on a restart that never
    // comes. The updater checks the staged release's signed channel against
    // them before it moves anything (desktop/updater.js).
    const channels = channelsFor(channel);
    setTimeout(() => run({ appRoot, version: state.version, channels }), 250);
    return { ok: true, version: state.version };
}

/** Restart has been answered and the hand-over to the updater is under way:
 *  the window of requestInstall's latch. A channel switch waits it out
 *  (server/routes/system.js), so the setting never names one channel while a
 *  release of the other installs. `now` is a seam for the gates, as in
 *  requestInstall. */
export function installPending(now = Date.now()) { return now - installRequestedAt < INSTALL_LATCH_MS; }

/** For the gates: forget the in-memory job. The channel reader stays: the
 *  gate that registers one also takes it away. */
export function resetForTests() { job = null; installer = null; installRequestedAt = -Infinity; }
