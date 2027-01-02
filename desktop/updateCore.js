// The parts of a desktop update that decide something: which release may be
// installed, which files changed, where they sit in the zip, whether what
// arrived is the release's, and how app folders are swapped and restored.
//
// Two programs use it:
//   * the SERVER (server/appUpdate.js) stages the next version under
//     `<app>/.update/next` and never touches the app's own files.
//   * the UPDATER (desktop/updater.js) runs after the app exits, from a copy
//     outside the folders it moves, re-checks the staged tree, swaps it in,
//     starts it, and restores the old one if it does not come up.
//
// Node built-ins only: the updater runs with nothing beside this file and the
// Docker image ships no `desktop/`, so the server imports this lazily.
//
// Trust chain: manifest.json names the SHA-256 of `files.json`, which names the
// SHA-256 of every file, so a file taken out of the zip alone is still checked.
// That the release is the PROJECT's is its Ed25519 signature (manifest.json.sig,
// by a key below; tools/release.mjs sign). The URL check (`assertManifest`)
// carries no trust.

import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { closeSync, copyFileSync, createReadStream, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { uptime } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

/** Where an install keeps everything an update needs, inside its own folder:
 *  the same volume as the app, so the swap is a handful of renames and an
 *  unchanged file can be a hard link instead of a copy. */
export const UPDATE_DIR = '.update';

/** Top-level names a swap never moves, whatever a file list claims. `data/` is
 *  a portable copy's library and `library-location.txt` points at one; moving
 *  either would make the next start open an empty library. `uninstall/` holds
 *  the Windows installer's uninstaller (desktop/lib.js SETUP_DIR): moved aside,
 *  the entry in Windows' list of apps would point at nothing. */
export const NEVER_MOVED = new Set([UPDATE_DIR, 'data', 'library-location.txt', 'uninstall']);

/** A macOS package's app folder: inside a bundle at the package's top. The
 *  release manifest's writer (tools/lib/releaseChannel.mjs) checks the same. */
export const BUNDLE_ROOT = /^[^/]+\.app\/Contents\/Resources\/app$/;

/** A path from a file list or a zip, made safe to join under a folder: forward
 *  slashes, no empty, `.` or `..` segment, no drive or root, nothing hidden in
 *  a backslash. Returns null for anything else, and the caller refuses it. */
export function safeRelPath(p) {
    if (typeof p !== 'string' || !p || p.length > 400) return null;
    if (p.includes('\\') || p.includes('\0') || p.startsWith('/') || /^[A-Za-z]:/.test(p)) return null;
    const parts = p.split('/');
    if (parts.some((s) => !s || s === '.' || s === '..')) return null;
    return parts.join('/');
}

/**
 * The public halves of the release signing keys, each good for ONE channel. The
 * stable private half is a secret of the `release-stable` GitHub environment,
 * which needs a reviewer; the nightly's signs without anyone. So a nightly key
 * cannot speak for a stable release. Which channel a copy follows is a server
 * setting; the updater gets it in its plan and checks the staged manifest's
 * signed channel against it (desktop/updater.js).
 *
 * A list so a key can be replaced: a release signed with the old key that adds
 * the new one reaches every install. `key` is the raw 32-byte key, base64url (a
 * JWK's `x`). tools/release.mjs refuses to sign with a key not listed here for
 * the channel, and app-update-gates swaps this list for its own by this exact
 * shape.
 */
export const RELEASE_KEYS = Object.freeze([
    { id: 'stable-2026-10', channel: 'stable', key: 'dg11qeOke_sNNhlBc_O0tWeIArv-bxKOa6G9LPGY_eU' },
    { id: 'nightly-2026-10', channel: 'nightly', key: 'J_4aqta6l2zjmCbk2lEs95ehoGVK4t37Bf7W6W19MJM' },
]);

/** The signature's file name, beside manifest.json in the release. */
export const SIGNATURE_NAME = 'manifest.json.sig';

const refusal = (kind, message) => Object.assign(new Error(message), { kind });

/**
 * The manifest in `bytes`, if `sig` is a signature of exactly those bytes by a
 * key in `keys` listed for the channel the manifest names, that channel is one
 * this install follows (`channels`), and its `expires` has not passed at
 * `now`. Otherwise throws with `kind` 'origin' (the release is not one to
 * trust) or 'manual' (a real release, too old to install with one click).
 * Nothing in the manifest is believed before the signature is checked: the
 * channel and the expiry are read only from bytes that were signed.
 */
export function verifySignedManifest(bytes, sig, { keys = RELEASE_KEYS, channels = ['stable'], now = Date.now() } = {}) {
    if (!bytes || bytes.length === 0) throw refusal('origin', 'There is no release manifest to check.');
    if (!sig || sig.length === 0) throw refusal('origin', 'The release is not signed, so it cannot be installed with one click.');
    const data = Buffer.from(bytes);
    // Every listed key is tried, then the signer must be listed for the channel
    // the manifest names.
    const signer = sig.length === 64 && keys.find((k) => {
        try {
            const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: k.key }, format: 'jwk' });
            return verifySignature(null, data, publicKey, sig);
        } catch { return false; }
    });
    if (!signer) throw refusal('origin', 'The release\'s signature does not match any key this version trusts.');
    let manifest;
    try { manifest = JSON.parse(data.toString('utf8')); } catch { throw refusal('origin', 'The signed release manifest is not valid JSON.'); }
    if (!manifest || typeof manifest !== 'object') throw refusal('origin', 'The signed release manifest is not one this version can read.');
    if (manifest.channel !== signer.channel) throw refusal('origin', 'The release is signed with the key of another channel.');
    if (!channels.includes(manifest.channel)) throw refusal('origin', `The release is on the ${manifest.channel} channel, which this copy does not follow.`);
    const expires = typeof manifest.expires === 'string' ? Date.parse(manifest.expires) : NaN;
    if (!Number.isFinite(expires)) throw refusal('origin', 'The release manifest carries no expiry date.');
    if (now > expires) {
        throw refusal('manual', `The release manifest expired on ${manifest.expires.slice(0, 10)}, so this version can only be installed by downloading it.`);
    }
    return manifest;
}

/**
 * `url` if it is one file of release `tag` of this repository, else null.
 * Judged as it will be fetched: the URL must already be in normal form (no `.`
 * or `..` segment, backslash or percent-escape the parser would rewrite), have
 * the prefix's exact origin and no user, query or fragment, and be the prefix's
 * path plus the tag plus ONE plain file name, exactly `name` when given. A
 * prefix test on the raw string passes a URL that normalises into another
 * repository.
 * server/version.js keeps a copy (the Docker image ships no desktop/);
 * app-update-gates checks the two agree.
 */
export function releaseAssetUrl(url, { downloadPrefix, tag, name: want }) {
    if (typeof url !== 'string' || typeof tag !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tag)) return null;
    if (/%2e|%2f|%5c|\\/i.test(url)) return null;
    let u, base;
    try { u = new URL(url); base = new URL(downloadPrefix); } catch { return null; }
    if (u.href !== url || u.origin !== base.origin || u.username || u.password || u.search || u.hash) return null;
    const folder = `${base.pathname.replace(/\/*$/, '/')}${tag}/`;
    if (!u.pathname.startsWith(folder)) return null;
    const name = u.pathname.slice(folder.length);
    if (want !== undefined && name !== want) return null;
    return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.includes('..') ? url : null;
}

/**
 * A manifest is used only if it is the one the update check pointed at, for the
 * version it offered, and every URL in it is a download of THIS repository's
 * release with that tag. Returns the platform's asset or throws a reason a
 * person can read. `downloadPrefix` is `<repo>/releases/download/`.
 */
export function assertManifest(manifest, { version, tag, platform, downloadPrefix }) {
    if (!manifest || typeof manifest !== 'object' || manifest.schema !== 1) throw new Error('The release manifest is not one this version can read.');
    if (manifest.app !== 'Terramentor') throw new Error('The release manifest is for another app.');
    if (manifest.version !== version || manifest.tag !== tag) {
        throw new Error(`The release manifest says ${manifest.version}, but the update check offered ${version}.`);
    }
    const asset = manifest.assets && manifest.assets[platform];
    if (!asset) throw new Error(`Release ${version} has no package for ${platform}.`);
    // The one file tools/release.mjs names for this version and platform; the
    // name also becomes the download's file name on disk.
    if (asset.name !== `Terramentor-${version}-${platform}.zip`) throw new Error('The release manifest does not name this version\'s package.');
    if (!releaseAssetUrl(asset.url, { downloadPrefix, tag })) {
        throw new Error('The release manifest points outside this repository\'s releases.');
    }
    if (!releaseAssetUrl(asset.url, { downloadPrefix, tag, name: asset.name })) {
        throw new Error('The release manifest points at another file than this version\'s package.');
    }
    if (!/^[0-9a-f]{64}$/.test(asset.sha256 || '') || !(asset.size > 0)) throw new Error('The release manifest has no checksum for the package.');
    const unreadable = () => new Error('The release manifest describes its file list in a way this version cannot read.');
    const badList = (f) => !f || safeRelPath(f.path) !== f.path || !/^[0-9a-f]{64}$/.test(f.sha256 || '') || !(f.size > 0);
    if (asset.files !== undefined && badList(asset.files)) throw unreadable();
    if (asset.bundle !== undefined) {
        const b = asset.bundle;
        // One description of the file list, never two: a package that named
        // both would be staged by a version reading `files` as if its app sat
        // at the top of the zip.
        // The root is the app folder of a bundle at the package's top.
        if (asset.files !== undefined || !b || typeof b.root !== 'string' || safeRelPath(b.root) !== b.root
            || !BUNDLE_ROOT.test(b.root) || badList(b.files)) throw unreadable();
    }
    return asset;
}

/**
 * Where a package's app sits and how its file list is named. A Windows or
 * Linux package is the app folder itself (`files`, paths from the zip's top
 * folder). A macOS package is an app bundle with the app inside it
 * (`bundle.root`, below the top folder) and its file list beside the app
 * (`bundle.files`). Paths in the file list are relative to the app either way.
 *
 * `bundle` is a key of its own, not `files` with a longer path, on purpose:
 * a version from before bundles reads only `files`, finds none, and says the
 * release can only be installed by downloading it. Given `files`, it would
 * have staged a bundle's files as if they were a flat folder's.
 */
export function fileListRef(asset) {
    if (asset?.bundle) return { root: `${asset.bundle.root}/`, files: asset.bundle.files };
    if (asset?.files) return { root: '', files: asset.files };
    return null;
}

/**
 * files.json as build-desktop writes it: `{schema:1, version, files:[{path,
 * size, sha256, exec?}]}`. Paths are relative to the app folder. Throws on
 * anything malformed, a duplicate or a path that would escape the folder.
 */
export function parseFileList(text, { version } = {}) {
    let list;
    try { list = JSON.parse(text); } catch { throw new Error('The release\'s file list is not valid JSON.'); }
    if (!list || list.schema !== 1 || !Array.isArray(list.files)) throw new Error('The release\'s file list is not one this version can read.');
    if (version && list.version !== version) throw new Error(`The file list is for ${list.version}, not ${version}.`);
    const seen = new Set();
    const files = [];
    for (const f of list.files) {
        const path = safeRelPath(f && f.path);
        if (!path || seen.has(path.toLowerCase())) throw new Error(`The file list names "${f && f.path}" twice or unsafely.`);
        if (!/^[0-9a-f]{64}$/.test(f.sha256 || '') || !Number.isSafeInteger(f.size) || f.size < 0) throw new Error(`The file list has no checksum for ${path}.`);
        if (NEVER_MOVED.has(path.split('/')[0])) throw new Error(`The file list reaches into ${path.split('/')[0]}, which an update never touches.`);
        seen.add(path.toLowerCase());
        files.push({ path, size: f.size, sha256: f.sha256, exec: f.exec === true });
    }
    return { version: list.version, files };
}

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export function sha256File(file) {
    return new Promise((resolve, reject) => {
        const h = createHash('sha256');
        createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
    });
}

// A zip ends with its table of contents (the central directory), and each entry there
// says where its bytes start. So the table and any one file can be read with HTTP
// Range requests without the rest of the archive.

const EOCD = 0x06054b50, EOCD64 = 0x06064b50, CDH = 0x02014b50, LFH = 0x04034b50;

/** How many bytes from the end hold the end record: 22 bytes, a comment of up
 *  to 64 KB, and a zip64 locator and record before it. */
export const TAIL_BYTES = 66000 + 98;

/** Where the central directory is, from the archive's last `tail` bytes. */
export function readEndRecord(tail, total) {
    for (let i = tail.length - 22; i >= 0; i--) {
        if (tail.readUInt32LE(i) !== EOCD) continue;
        let count = tail.readUInt16LE(i + 10);
        let size = tail.readUInt32LE(i + 12);
        let offset = tail.readUInt32LE(i + 16);
        if (offset === 0xffffffff || count === 0xffff) {
            const z = i - 20 - 56;
            if (z < 0 || tail.readUInt32LE(z) !== EOCD64) throw new Error('The package is a zip64 archive this version cannot read.');
            count = Number(tail.readBigUInt64LE(z + 32));
            size = Number(tail.readBigUInt64LE(z + 40));
            offset = Number(tail.readBigUInt64LE(z + 48));
        }
        if (offset + size > total) throw new Error('The package\'s table of contents points past its end.');
        return { count, size, offset };
    }
    throw new Error('The package is not a zip archive.');
}

/** Every entry of a central directory, with the byte range its data lies in
 *  (`start` to the next entry's start, or to the directory itself). */
export function readCentralDirectory(cd, cdOffset) {
    const entries = [];
    let p = 0;
    while (p + 46 <= cd.length && cd.readUInt32LE(p) === CDH) {
        const nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32);
        entries.push({
            name: cd.toString('utf8', p + 46, p + 46 + nlen),
            method: cd.readUInt16LE(p + 10),
            crc: cd.readUInt32LE(p + 16),
            csize: cd.readUInt32LE(p + 20),
            usize: cd.readUInt32LE(p + 24),
            start: cd.readUInt32LE(p + 42),
        });
        p += 46 + nlen + xlen + clen;
    }
    const byStart = [...entries].sort((a, b) => a.start - b.start);
    for (let i = 0; i < byStart.length; i++) byStart[i].end = i + 1 < byStart.length ? byStart[i + 1].start : cdOffset;
    return entries;
}

/** The archive's single top folder (`Terramentor-1.4.0-win32-x64/`), which
 *  every path in files.json leaves out (with a macOS package's bundle root
 *  below it, `fileListRef`). */
export function topFolder(entries) {
    const first = entries.find((e) => e.name.includes('/'));
    const top = first ? first.name.slice(0, first.name.indexOf('/') + 1) : '';
    return top && entries.every((e) => e.name.startsWith(top)) ? top : '';
}

/** One entry's file bytes out of a buffer that starts at its local header. */
export function entryBytes(entry, buf) {
    if (buf.length < 30 || buf.readUInt32LE(0) !== LFH) throw new Error(`The package is damaged at ${entry.name}.`);
    const at = 30 + buf.readUInt16LE(26) + buf.readUInt16LE(28);
    const raw = buf.subarray(at, at + entry.csize);
    if (raw.length !== entry.csize) throw new Error(`The package is cut short at ${entry.name}.`);
    let out;
    if (entry.method === 0) out = raw;
    // Inflated to the size the table of contents states and no further, so a
    // small entry that would inflate to gigabytes is refused, not held.
    else if (entry.method === 8) {
        try { out = inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.usize) }); } catch { out = null; }
    } else throw new Error(`${entry.name} is compressed in a way this version cannot read.`);
    if (!out || out.length !== entry.usize) throw new Error(`The package is damaged at ${entry.name}.`);
    return out;
}

/**
 * Merge entry ranges into as few requests as is sensible: two ranges become one
 * when the bytes between them cost less than another round trip would
 * (`gap`), and no request grows past `max` so a failure loses little.
 */
export function coalesce(entries, { gap = 256 * 1024, max = 16 * 1024 * 1024 } = {}) {
    const sorted = [...entries].sort((a, b) => a.start - b.start);
    const groups = [];
    for (const e of sorted) {
        const g = groups[groups.length - 1];
        if (g && e.start - g.end <= gap && e.end - g.start <= max) {
            g.end = Math.max(g.end, e.end);
            g.entries.push(e);
        } else {
            groups.push({ start: e.start, end: e.end, entries: [e] });
        }
    }
    return groups;
}

/**
 * Split the next version's files into those the install already has and those
 * that must be downloaded. `installed` is the running version's own file list
 * (or null), and it is only a HINT: a file it claims unchanged is hashed on
 * disk before it is reused (`reuse`), because a damaged install must not be
 * carried forward into the next one.
 */
export function planFiles(next, installed) {
    const have = new Map((installed?.files || []).map((f) => [f.path, f]));
    const reuse = [], fetch = [];
    for (const f of next.files) {
        const h = have.get(f.path);
        (h && h.sha256 === f.sha256 && h.size === f.size ? reuse : fetch).push(f);
    }
    return { reuse, fetch, fetchBytes: fetch.reduce((n, f) => n + f.size, 0) };
}

/** Which top-level names belong to the app: everything either version's file
 *  list names, nothing the swap must leave alone. */
export function appTopLevel(...lists) {
    // files.json belongs to the app too, though no list can name itself.
    const names = new Set(['files.json']);
    for (const list of lists) for (const f of list?.files || []) names.add(f.path.split('/')[0]);
    for (const n of NEVER_MOVED) names.delete(n);
    return [...names].sort();
}

const HELD = ['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'];

/**
 * Rename with patience. On Windows a file the antivirus or the indexer has
 * just opened refuses a rename for a moment (EBUSY/EPERM/EACCES), and the
 * process that held the app's files can take a beat to let go after it exits.
 */
export async function renameWithRetry(from, to, { tries = 40, delayMs = 250, rename = renameSync } = {}) {
    for (let i = 1; ; i++) {
        try { rename(from, to); return; } catch (e) {
            if (i >= tries || !HELD.includes(e.code)) throw e;
            await new Promise((r) => setTimeout(r, delayMs));
        }
    }
}

/** Write a file so that a power cut leaves the old text or the new, never an
 *  empty or half-written one: on the disk under another name first. */
export function writeDurably(file, text) {
    const partial = `${file}.new`;
    writeFileSync(partial, text);
    flushFile(partial);
    renameSync(partial, file);
}

/** Wait until what was written to `file` is on the disk. */
export function flushFile(file) {
    const fd = openSync(file, 'r+');
    try { fsyncSync(fd); } finally { closeSync(fd); }
}

/** What a person starts the app with (desktop/wrappers/). Never missing during
 *  a swap: a shortcut to a file that is gone cannot recover anything. */
const ENTRY_POINT = /^terramentor\.(exe|cmd|sh)$/i;

/** Put a new entry point over the old one. Windows does not write over a
 *  program that runs (a second copy the person opened), but lets it be renamed
 *  away: then the old one goes aside first, as `<its copy>.running`. */
async function replaceEntry({ from, to }, copy, rename) {
    try {
        await renameWithRetry(from, to, { tries: 4, rename });
    } catch (e) {
        if (!HELD.includes(e.code) || !existsSync(to)) throw e;
        await renameWithRetry(to, `${copy}.running`, { rename });
        await renameWithRetry(from, to, { rename });
    }
}

/** Give an entry point a second name, or where the disk has none (exFAT) a
 *  copy: under a name of its own until it is whole, so a cut leaves none. */
function secondName(file, copy) {
    try { linkSync(file, copy); return; } catch { /* copied instead */ }
    copyFileSync(file, `${copy}.new`);
    flushFile(`${copy}.new`);
    renameSync(`${copy}.new`, copy);
}

/** What swapIn puts after `previous` when it sets one aside (sweepAside looks for it). */
const ASIDE_MARK = '.old-';

/**
 * Trade the app's top-level entries for the staged ones. Every rename is
 * written to `journal`, and the journal to the disk, BEFORE the first is made,
 * so a swap cut short (power, a kill) can be undone by `undoSwap` from the
 * journal alone. The entry points come last, each written over by one rename:
 * whenever it was cut, they are there to start the recovery (recover.js).
 * Returns the journal. Throws after undoing what it did if a rename keeps failing.
 */
export async function swapIn({ appRoot, nextDir, previousDir, names, journalFile, rename, now = Date.now }) {
    const journal = { moves: [] };
    const save = () => writeDurably(journalFile, JSON.stringify(journal));
    // The version before the last update is a whole app of files: deleting it
    // here took 0.6-0.7 s of the restart, with the app closed. It is renamed
    // aside instead, and removed once the new version answers (sweepAside).
    // A file in it the antivirus holds refuses the rename for a moment: two
    // seconds of tries, then the delete it replaced, with retries of its own.
    if (existsSync(previousDir)) {
        try {
            await renameWithRetry(previousDir, `${previousDir}${ASIDE_MARK}${now()}`, { tries: 8 });
        } catch {
            rmSync(previousDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 });
        }
    }
    mkdirSync(previousDir, { recursive: true });
    const arriving = readdirSync(nextDir).filter((n) => !NEVER_MOVED.has(n));
    // Anything else standing where a new entry goes is set aside too, never
    // overwritten: a rename onto it leaves no trace, and the undo would then
    // leave nothing there.
    const leaving = [...new Set([...names, ...arriving])].filter((n) => existsSync(join(appRoot, n)));
    const entry = (n) => ENTRY_POINT.test(n) && arriving.includes(n);
    const out = (n) => ({ from: join(appRoot, n), to: join(previousDir, n) });
    const into = (n) => ({ from: join(nextDir, n), to: join(appRoot, n), arrives: true });
    journal.moves = [
        // `kept`: the old one stays where it is, and `previous` gets a second name of it.
        ...leaving.filter(entry).map((n) => ({ ...out(n), kept: true })),
        ...leaving.filter((n) => !entry(n)).map(out),
        ...arriving.filter((n) => !entry(n)).map(into),
        ...arriving.filter(entry).map(into),
    ];
    save();
    try {
        for (const m of journal.moves) {
            if (m.kept) secondName(m.from, m.to);
            else if (entry(basename(m.to)) && m.arrives) await replaceEntry(m, join(previousDir, basename(m.to)), rename);
            else await renameWithRetry(m.from, m.to, { rename });
        }
    } catch (e) {
        await undoSwap({ journal, journalFile, rename });
        throw e;
    }
    // From here every file is the new version's: a start after this moment
    // reads one version whole (startsMidSwap). Only a hint: a journal without
    // it is judged from the files, so a write that fails leaves the swap done.
    journal.swappedAt = now();
    try { save(); } catch { /* startsMidSwap reads the moves instead */ }
    return journal;
}

/** Remove every earlier `previous` that swapIn set aside in `updateDir`. Never
 *  throws: what cannot be removed now is removed after the next update. */
export async function sweepAside(updateDir, { remove = (p) => rm(p, { recursive: true, force: true, maxRetries: 3 }) } = {}) {
    let names = [];
    try { names = readdirSync(updateDir); } catch { return; }
    const aside = names.filter((n) => n.startsWith(`previous${ASIDE_MARK}`) && /^\d+$/.test(n.slice(`previous${ASIDE_MARK}`.length)));
    await Promise.all(aside.map((n) => remove(join(updateDir, n)).catch(() => {})));
}

/** Set in the environment of the start the updater makes itself (updater.js `start`). */
export const UPDATER_START_ENV = 'TERRAMENTOR_UPDATER_START';

/**
 * Did this process start while an update was still moving the app's files?
 * Such a start may have read some of its modules from the old version and some
 * from the new, and a server run that way answers the new window with the old
 * rules (the window was refused and the page reloaded without end). It steps
 * aside instead: the updater starts the new version and opens its window when
 * the files are in place.
 *
 * Only while an updater is at work (`updaterAlive`): a journal with none left
 * is a swap cut short, which the launcher undoes before anything else. A start
 * after the swap, while the updater waits for the new version to answer, is
 * the new version whole and goes ahead. The updater's own start always goes
 * ahead: it says so in its environment (UPDATER_START_ENV), so it never hangs
 * on two processes' clocks agreeing. A recorded move whose target is absent is
 * a move not made yet, or one a rollback has undone: files are moving, mark or
 * no mark (a rollback whose journal rewrite failed keeps its mark). A journal
 * from an updater that does not mark the end of its swap is judged from the
 * files: over once every recorded move is made and nothing is left in `next`
 * to move. A journal that cannot be read while an updater is at work is one
 * being rewritten between two moves.
 */
export function startsMidSwap({ updateDir, startedAt, updaterAlive, env = process.env }) {
    if (env[UPDATER_START_ENV] === '1') return false;
    let journal;
    try { journal = JSON.parse(readFileSync(join(updateDir, 'swap.json'), 'utf8')); } catch (e) {
        return e?.code === 'ENOENT' ? false : updaterAlive();
    }
    if (!updaterAlive()) return false;
    const moves = Array.isArray(journal?.moves) ? journal.moves : [];
    if (!moves.every((m) => m && typeof m.to === 'string' && existsSync(m.to))) return true;
    if (Number.isFinite(journal?.swappedAt)) return startedAt < journal.swappedAt;
    let left = [];
    try { left = readdirSync(join(updateDir, 'next')).filter((n) => !NEVER_MOVED.has(n)); } catch { /* none left */ }
    return left.length > 0;
}

/** Whether the updater that wrote `.update/updater.pid` is still at work: its
 *  process answers (EPERM means it exists under another account, which still
 *  counts), and the file is younger than any update takes (the updater waits
 *  up to 30 minutes for a start on a large library), so a pid the system
 *  has since given to something else does not keep a dead swap "in progress".
 *  Nor does one from before the computer started: the 5 seconds are for a
 *  clock set right meanwhile. */
export function updaterRunning(updateDir, now = Date.now(), bootedAt = now - uptime() * 1000) {
    let pid = 0, started = 0;
    try { [pid, started] = readFileSync(join(updateDir, 'updater.pid'), 'utf8').trim().split(/\s+/).map(Number); } catch { return false; }
    if (!pid || !(now - started < 60 * 60_000) || started < bootedAt - 5000) return false;
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** Ends the claim of a start that recovers, in `updater.pid`. */
const RECOVERS = ' recovers';

/**
 * The moves of a swap that was cut short, at the folder's place of today: it
 * may have been moved since, or be on a drive with another letter. What each
 * one is comes from its folders, as journals up to 2.0.1 do not say it. A
 * journal the cut left unreadable (those updaters did not wait for the disk)
 * is replaced by where the files are.
 */
function movesOf(journal, updateDir) {
    const appRoot = dirname(updateDir), nextDir = join(updateDir, 'next'), previousDir = join(updateDir, 'previous');
    const out = (n) => ({ from: join(appRoot, n), to: join(previousDir, n), kept: ENTRY_POINT.test(n) });
    const into = (n) => ({ from: join(nextDir, n), to: join(appRoot, n), arrives: true });
    if (Array.isArray(journal?.moves)) {
        return journal.moves.map(({ to }) => (basename(dirname(to)) === 'previous' ? out : into)(basename(to)));
    }
    const names = (existsSync(previousDir) ? readdirSync(previousDir) : []).filter((n) => !/\.(running|new)$/.test(n));
    return [...names.map(out), ...names.filter((n) => existsSync(join(appRoot, n))).map(into)];
}

/**
 * Put the previous version back after an update that was cut short while it
 * replaced the app's files, or before the new version had answered. Returns
 * 'none' (no swap is recorded), 'busy' (its updater is at work), 'recovering'
 * (another start does this now) or 'undone'. Throws when a file could not be
 * moved; the journal stays then, and the next start tries again.
 */
export async function recoverSwap(updateDir, { rename } = {}) {
    const journalFile = join(updateDir, 'swap.json');
    const resultFile = join(updateDir, 'result.json');
    if (!existsSync(journalFile)) return 'none';
    const pidFile = join(updateDir, 'updater.pid');
    const held = () => { try { return readFileSync(pidFile, 'utf8'); } catch { return ''; } };
    if (updaterRunning(updateDir)) return held().endsWith(RECOVERS) ? 'recovering' : 'busy';
    // Claimed as the updater claims it: of two starts at once, one recovers.
    const claim = `${process.pid} ${Date.now()}${RECOVERS}`;
    writeFileSync(pidFile, claim);
    await new Promise((r) => setTimeout(r, 50));
    if (held() !== claim) return 'recovering';
    try {
        const journal = readJson(journalFile);
        // The new version had answered, and only the cleaning up was cut off.
        const result = readJson(resultFile);
        if (result?.ok === true && Date.parse(result.at) >= journal?.swappedAt) {
            rmSync(journalFile, { force: true });
            return 'none';
        }
        const version = (dir) => readJson(join(dir, 'package.json'))?.version || null;
        await undoSwap({ journal: { ...journal, moves: movesOf(journal, updateDir) }, journalFile, rename, whenBack: () => {
            const from = version(dirname(updateDir)), to = version(join(updateDir, 'next'));
            // The same words as for an update that did not start: the previous version is back.
            if (to) writeDurably(resultFile, JSON.stringify({ ok: false, step: 'start', from, to, failed: to,
                reason: `The update to ${to} was interrupted, so Terramentor went back to ${from}.`, at: new Date().toISOString() }, null, 2));
        } });
        return 'undone';
    } finally {
        rmSync(pidFile, { force: true });
    }
}

/**
 * The version an update went back from, for as long as its note stands: it may
 * have changed the library, which the version put back then opens all the same
 * (server/schemaGuard.js). Once that newer version runs after all, installed
 * by hand, the note is over.
 */
export function wentBackFrom(updateDir, running) {
    const file = join(updateDir, 'result.json'), last = readJson(file);
    if (last?.ok !== false || last.step !== 'start' || !last.failed) return null;
    if (last.failed !== running) return last.failed;
    rmSync(file, { force: true });
    return null;
}

/** Undo a swap from its journal, last move first. A move that never happened
 *  is skipped, so it is safe on a swap cut short anywhere, and on an undo cut
 *  short. The staged files go back to `nextDir`, which a failed version keeps
 *  for the report and a retry. An entry point is never away: the new one gets
 *  a second name in `nextDir`, and the old one is written over it last.
 *  `whenBack` runs once every file is back, before the journal goes: cut short
 *  there, the next start does it again. */
export async function undoSwap({ journal, journalFile, rename, whenBack = () => {} }) {
    // Files are moving again: a start from now on is not one version whole.
    // Only a hint for a start (startsMidSwap): a write that fails does not stop the undo.
    if (journalFile && journal.swappedAt !== undefined) {
        const moving = { ...journal };
        delete moving.swappedAt;
        try { writeDurably(journalFile, JSON.stringify(moving)); } catch { /* the undo matters more */ }
    }
    const kept = new Set(journal.moves.filter((m) => m.kept).map((m) => m.from));
    for (const m of [...journal.moves].reverse()) {
        if (!existsSync(m.to)) continue;
        if (m.kept) {
            // The same file still: the swap did not reach it, and it may be running.
            if (!existsSync(m.from) || !readFileSync(m.from).equals(readFileSync(m.to))) await replaceEntry({ from: m.to, to: m.from }, m.to, rename);
            rmSync(m.to, { force: true });
            continue;
        }
        // Never made: the staged entry is still staged, and what stands at its
        // target is the old version's.
        if (m.arrives && existsSync(m.from)) continue;
        if (m.arrives && kept.has(m.to)) { secondName(m.to, m.from); continue; }
        // Moves are undone newest first, so nothing should stand where this one
        // goes back to. If something does, it is set aside rather than deleted:
        // an undo must never be the step that destroys a file.
        if (existsSync(m.from)) await renameWithRetry(m.from, `${m.from}.stray-${Date.now()}`, { rename });
        mkdirSync(dirname(m.from), { recursive: true });
        await renameWithRetry(m.to, m.from, { rename });
    }
    whenBack();
    if (journalFile) rmSync(journalFile, { force: true });
}

/** Files looked at together when a tree is checked. */
const VERIFY_LANES = 8;

/** Check a staged tree against its file list: every file present, the right
 *  size and hash, nothing extra but `allow` (the list itself, which cannot name
 *  its own hash). Returns the first problem met or null. `onChecked` hears each
 *  file that passed, `onHashed` the stat and hash of each one that was read, and when that stat was taken. */
export async function verifyTree(dir, list, { allow = ['files.json'], linkedFrom = null, onChecked = () => {}, onHashed = () => {} } = {}) {
    const want = new Map(list.files.map((f) => [f.path, f]));
    for (const a of allow) want.set(a, null);
    const problemWith = async (f) => {
        const p = join(dir, ...f.path.split('/'));
        let st;
        const looked = Date.now();
        try { st = await stat(p, { bigint: true }); } catch { return `${f.path} is missing`; }
        if (!st.isFile() || st.size !== BigInt(f.size)) return `${f.path} has the wrong size`;
        // A staged file still hard-linked to the installed copy was hashed
        // against this list (when it was staged, or before, and untouched
        // since: server/checkedFiles.js) and is the same file on disk: reading
        // it again only costs time, and the person is waiting during the
        // restart.
        if (linkedFrom && await sameFile(st, join(linkedFrom, ...f.path.split('/')))) return null;
        const hash = await sha256File(p);
        if (hash !== f.sha256) return `${f.path} does not match the release`;
        onHashed(st, hash, looked);
        return null;
    };
    const files = list.files.filter((f) => !allow.includes(f.path));
    let next = 0, problem = null, broken = null;
    await Promise.all(Array.from({ length: VERIFY_LANES }, async () => {
        while (!problem && !broken && next < files.length) {
            // A read that fails ends every lane before this rejects: nothing
            // is still reading, or calling back, once the caller has the error.
            try {
                const found = await problemWith(files[next++]);
                if (found) problem ??= found; else onChecked();
            } catch (error) { broken ??= { error }; }
        }
    }));
    if (broken) throw broken.error;
    if (problem) return problem;
    const walk = (rel) => {
        for (const d of readdirSync(join(dir, ...rel.split('/').filter(Boolean)), { withFileTypes: true })) {
            const r = rel ? `${rel}/${d.name}` : d.name;
            if (d.isDirectory()) { const extra = walk(r); if (extra) return extra; }
            else if (!want.has(r)) return `${r} is not part of the release`;
        }
        return null;
    };
    return walk('');
}

/** Whether `other` is the very file `st` describes: same volume, same file id. */
async function sameFile(st, other) {
    try {
        const o = await stat(other, { bigint: true });
        return o.ino !== 0n && o.ino === st.ino && o.dev === st.dev;
    } catch {
        return false;
    }
}

export const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

/**
 * The result the launcher leaves when the updater could not even be started
 * (copying it out of the app failed), so nothing was moved and the old version
 * keeps running. It names the version and the system's code: the page says
 * which update did not go in, and a full disk (ENOSPC) in plain words with what
 * to do, never as its code.
 */
export function startFailure(request, error, at = new Date()) {
    const code = error?.code || null;
    return {
        ok: false,
        step: 'updater',
        to: request?.version || null,
        code,
        at: at.toISOString(),
        reason: code === 'ENOSPC'
            ? 'The updater could not be started because the disk is full. Nothing was changed.'
            : `The updater could not be started (${code || error?.message || error}). Nothing was changed.`,
    };
}
