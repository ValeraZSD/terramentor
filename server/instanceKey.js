// server/instanceKey.js — how the desktop launcher and updater tell THIS
// library's server from anything else on a loopback port.
//
// The launcher (desktop/lib.js `findRunningInstance`) and the updater
// (desktop/updater.js `waitHealthy`) ask ports 3001–3010. The public status
// answer cannot settle it: it is served before any session exists, and any
// local program can repeat it (the library id is a hash of a computable path).
// On a shared computer the answer "yes, that's your library" must be one only
// the owner can give.
//
// So each library has a KEY: 32 random bytes in a file beside the database,
// readable only by its owner (mode 0600; on Windows the data folder's access
// list). The asker sends a fresh nonce and the server answers with an HMAC of
// it under the key. Nobody who cannot read the file can produce it, and nobody
// can replay one.
//
// The proof also names the PORT the request arrived on, as the server's own
// socket reports it. Otherwise a program squatting an earlier port could relay
// the nonce to the real server on a later port and pass its answer back.
//
// Node built-ins only: the updater imports this file from a copy under
// `.update/runner/` with no node_modules (launcher.js `startUpdater`).

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, closeSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';

/** The key's file name inside the data directory. */
export const INSTANCE_KEY_FILE = 'instance.key';

/** What `link` answers on a file system that has no hard links. */
const NO_HARD_LINKS = ['EPERM', 'ENOSYS', 'EOPNOTSUPP', 'EMLINK', 'EXDEV'];

const KEY_TEXT = /^[0-9a-f]{64}$/;

/** A key file's text as the key, or null when it is not one. */
function parseKey(text) {
    const t = String(text ?? '').trim();
    return KEY_TEXT.test(t) ? Buffer.from(t, 'hex') : null;
}

/**
 * Read the key from an exact file path, never creating one. What the updater
 * uses: it runs after the server has made the key, and a program whose job is
 * to check something has no business making up the thing it checks against.
 */
export function readInstanceKeyFile(path, { readFile = readFileSync } = {}) {
    try { return parseKey(readFile(path, 'utf8')); } catch { return null; }
}

/**
 * The key of the library in `dir`, made on first use.
 *
 * Published with `link`, which refuses a name that is taken, so two launchers
 * starting at the same moment cannot each write a different key and leave one
 * of them proving against the wrong one: the second `link` fails with EEXIST
 * and that process reads what the first published. A file that exists but holds
 * no key (a write cut off by a power loss) is replaced. Returns null when the
 * folder cannot be written at all; the callers then trust nothing, which
 * costs a second server, never a wrong one.
 */
export function loadInstanceKey(dir, { platform = process.platform } = {}) {
    if (!dir) return null;
    const path = join(dir, INSTANCE_KEY_FILE);
    const existing = readInstanceKeyFile(path);
    if (existing) {
        // An older copy, or a hand-made file, may have left it readable by
        // others. Narrowing it is a courtesy; a failure leaves the key usable.
        if (platform !== 'win32') { try { chmodSync(path, 0o600); } catch { /* not ours to change */ } }
        return existing;
    }
    // The folder may not exist yet: on a first launch the launcher asks for the
    // key BEFORE the server makes the data folder (server/paths.js
    // `dataPaths`). A folder that cannot be made falls through to the open
    // below, which fails and returns null.
    try { mkdirSync(dir, { recursive: true }); } catch { /* the open below reports it */ }
    const fresh = randomBytes(32);
    // Written to a temp file first, then given its real name, so the real name
    // is never visible empty (a gap lets a second process take the empty file
    // for a leftover and overwrite it with a different key).
    const tmp = join(dir, `${INSTANCE_KEY_FILE}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
    try {
        const fd = openSync(tmp, 'wx', 0o600);
        try { writeSync(fd, `${fresh.toString('hex')}\n`); } finally { closeSync(fd); }
        let mine = fresh;
        try {
            // Fails with EEXIST when another process published first.
            linkSync(tmp, path);
        } catch (e) {
            // EEXIST: taken. The others: a file system without hard links
            // (exFAT, some network shares), where the file can only be moved in.
            if (e?.code !== 'EEXIST' && !NO_HARD_LINKS.includes(e?.code)) return null;
            const theirs = readInstanceKeyFile(path);
            if (theirs) return theirs;
            // Nothing there holds a key (a write cut off by an old crash, or no
            // file at all): put ours in whole, then answer with what the file says.
            // `rename` replaces whatever is there, so on these two paths only (a
            // leftover empty file, a disk without hard links) two processes
            // starting at the very same moment can still end with different
            // keys. That fails safe: the later proof fails and a second server
            // is started, never a wrong one trusted.
            renameSync(tmp, path);
            mine = readInstanceKeyFile(path);
        }
        if (mine && platform !== 'win32') { try { chmodSync(path, 0o600); } catch { /* created 0600 already */ } }
        return mine;
    } catch {
        return null;
    } finally {
        try { unlinkSync(tmp); } catch { /* already moved into place, or never made */ }
    }
}

/** A fresh challenge. 128 bits, so no two are ever the same. */
export function newNonce() {
    return randomBytes(16).toString('hex');
}

/** Whether a request's nonce is one the server will answer: short, plain text,
 *  long enough that it cannot have been guessed in advance. */
export function validNonce(nonce) {
    return typeof nonce === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(nonce);
}

/** The answer to a challenge: HMAC-SHA256 under the key, over a fixed label,
 *  the nonce and the port the request arrived on. */
export function instanceProof(key, nonce, port) {
    return createHmac('sha256', key).update(`terramentor-instance\n${nonce}\n${Number(port)}`).digest('hex');
}

/** The launcher's half of a request to open a file (server/openedFiles.js):
 *  HMAC-SHA256 under the same key, over another label, the nonce, the port the
 *  request goes to and the path itself, so a proof made for one file cannot be
 *  replayed for another. */
export function openFileProof(key, nonce, port, path) {
    return createHmac('sha256', key).update(`terramentor-open-file\n${nonce}\n${Number(port)}\n${path}`).digest('hex');
}

/** Whether `proof` is the launcher's proof for opening `path`. */
export function provesOpenFile(proof, { key, nonce, port, path }) {
    if (!key || !validNonce(nonce) || typeof proof !== 'string' || typeof path !== 'string') return false;
    const want = Buffer.from(openFileProof(key, nonce, port, path), 'utf8');
    const got = Buffer.from(proof, 'utf8');
    return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * Whether a status answer proves it came from the server holding `key`, asked
 * with `nonce` on `port`. False whenever anything is missing: no key here, no
 * proof there, a proof of the wrong length.
 */
export function provesInstance(status, { key, nonce, port }) {
    if (!key || !validNonce(nonce) || !status || typeof status.proof !== 'string') return false;
    return sameText(status.proof, instanceProof(key, nonce, port));
}

function sameText(a, b) {
    const got = Buffer.from(String(a), 'utf8');
    const want = Buffer.from(String(b), 'utf8');
    return got.length === want.length && timingSafeEqual(got, want);
}

// The other direction: a caller proving it is the library's owner.
//
// On a shared computer every account reaches 127.0.0.1, so loopback says "this
// computer", not "the library's owner". Only the owner can read the key, so
// only it can make these.
//
// An owner proof is `v1.<seconds>.<nonce>.<hmac>`: the time, a fresh nonce, and
// an HMAC of both and the port it is for. The server takes one at most once,
// within OWNER_PROOF_TTL_S (server/auth.js keeps the spent nonces). The desktop
// window carries one to GET /api/auth/launch for a cookie; the MCP server sends
// a fresh one with every request.

/** How long an owner proof may wait before it is used. The app window is the
 *  slow user: a cold browser start on a busy computer can take most of a minute. */
export const OWNER_PROOF_TTL_S = 5 * 60;
/** The header a program sends its owner proof in. */
export const OWNER_PROOF_HEADER = 'x-terramentor-proof';
/** How long a window's cookie lasts without being renewed (auth.js renews one a day old). */
export const OWNER_COOKIE_TTL_S = 30 * 24 * 60 * 60;

/** An owner proof and a window cookie alike: version, seconds, nonce, HMAC. */
const TOKEN_TEXT = /^v1\.(\d{1,12})\.([A-Za-z0-9_-]{16,128})\.([0-9a-f]{64})$/;

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** A one-time proof that the caller holds `key`, for the server on `port`. */
export function ownerProof(key, port, { now = nowSeconds(), nonce = newNonce() } = {}) {
    const mac = createHmac('sha256', key).update(`terramentor-owner\n${now}\n${nonce}\n${Number(port)}`).digest('hex');
    return `v1.${now}.${nonce}.${mac}`;
}

/**
 * Read an owner proof for the server on `port`: `{ nonce, expires }` (seconds)
 * when it is well made, made with `key`, for this port and within its time;
 * else null. Whether its nonce was already spent is the caller's to check.
 */
export function readOwnerProof(key, proof, port, { now = nowSeconds() } = {}) {
    if (!key || typeof proof !== 'string') return null;
    const m = TOKEN_TEXT.exec(proof);
    if (!m) return null;
    const made = Number(m[1]);
    // A little slack for a clock read a moment apart in two processes.
    if (made > now + 30 || now - made > OWNER_PROOF_TTL_S) return null;
    const want = ownerProof(key, port, { now: made, nonce: m[2] });
    return sameText(proof, want) ? { nonce: m[2], expires: made + OWNER_PROOF_TTL_S } : null;
}

/** The value of the cookie a proven window carries: when it was issued and an HMAC under the key. */
export function ownerCookie(key, { now = nowSeconds(), nonce = newNonce() } = {}) {
    const mac = createHmac('sha256', key).update(`terramentor-owner-cookie\n${now}\n${nonce}`).digest('hex');
    return `v1.${now}.${nonce}.${mac}`;
}

/** Its age in seconds when the cookie is good, else null. Stateless, so a
 *  window stays signed in while the server restarts under it (an update). */
export function ownerCookieAge(key, value, { now = nowSeconds() } = {}) {
    if (!key || typeof value !== 'string') return null;
    const m = TOKEN_TEXT.exec(value);
    if (!m) return null;
    const made = Number(m[1]);
    if (made > now + 30 || now - made > OWNER_COOKIE_TTL_S) return null;
    return sameText(value, ownerCookie(key, { now: made, nonce: m[2] })) ? Math.max(0, now - made) : null;
}
