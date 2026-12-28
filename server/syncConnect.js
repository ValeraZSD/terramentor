// server/syncConnect.js — connecting a computer to a master through the
// person's own browser, as a desktop program signs in to a web account (a
// loopback redirect with a proof key, RFC 8252 and 7636):
//
//   1. The desktop makes a `state` and a `verifier`, and opens the default
//      browser at the master's `/connect` page with `challenge` (the
//      verifier's SHA-256), `state`, its own return address and the
//      computer's name.
//   2. The person signs in there (or makes an account, on the site) and
//      presses Connect. The master makes a one-time code bound to the
//      challenge and sends the browser back to the return address, which is
//      always this computer (`http://127.0.0.1:<port>/api/sync-client/return`).
//   3. The desktop checks `state`, and trades the code and the verifier for
//      the computer's own key. A code seen by anyone else is worthless
//      without the verifier, which never left the desktop.
//
// The master's half for a self-hosted copy (the site's front desk has its own)
// is `createOffers` here and the routes in server/routes/sync.js.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const RETURN_PATH = '/api/sync-client/return';
/**
 * How long the desktop waits for the browser to come back: thirty minutes, as
 * long as the site keeps the connect page's parameters, so a sign-up confirmed
 * by a mailed link still finishes. The one-time code is made at the press of
 * Connect and lives ten minutes from there.
 */
export const HANDOVER_TTL_MS = 30 * 60_000;
export const CODE_TTL_MS = 10 * 60_000;

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const TOKEN = /^[A-Za-z0-9_-]{32,128}$/;

export const challengeOf = (verifier) => b64url(createHash('sha256').update(String(verifier)).digest());

/** A fresh hand-over: what the desktop keeps (`state`, `verifier`) and sends (`challenge`). */
export function newHandover() {
    const verifier = b64url(randomBytes(32));
    return { state: b64url(randomBytes(32)), verifier, challenge: challengeOf(verifier) };
}

/** Whether two strings are equal, in a time that does not tell where they differ. */
export function sameSecret(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const x = Buffer.from(a), y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Whether `url` may receive a code: the connect return of an app on this
 * computer, plain http on a loopback name with a port. A code is never sent
 * anywhere else.
 */
export function returnAddressOk(url) {
    let u;
    try { u = new URL(String(url)); } catch { return false; }
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname) && !!u.port
        && u.pathname === RETURN_PATH && !u.search && !u.hash && !u.username && !u.password;
}

/** The computer name a page may show: printable, one line, at most 80 characters. */
export function cleanName(name, unnamed = 'Computer') {
    // eslint-disable-next-line no-control-regex
    const s = String(name ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
    return s.slice(0, 80) || unnamed;
}

/**
 * The master's one-time codes, in memory: a self-hosted master is one process,
 * and a code outlives no restart (the person presses Connect again).
 * `make` keeps at most `max` codes waiting; `take` spends a code whether or not
 * its verifier matches, so a code cannot be guessed at.
 */
export function createOffers({ ttlMs = CODE_TTL_MS, max = 20 } = {}) {
    const codes = new Map();
    const sweep = (now) => { for (const [c, o] of codes) if (o.expires <= now) codes.delete(c); };
    return {
        make({ challenge, name, now = Date.now() }) {
            if (!TOKEN.test(String(challenge))) return null;
            sweep(now);
            while (codes.size >= max) codes.delete(codes.keys().next().value);
            const code = b64url(randomBytes(32));
            codes.set(code, { challenge, name: cleanName(name), expires: now + ttlMs });
            return code;
        },
        take({ code, verifier, now = Date.now() }) {
            if (typeof code !== 'string' || !codes.has(code)) return null;
            const o = codes.get(code);
            codes.delete(code);
            if (o.expires <= now || typeof verifier !== 'string' || !sameSecret(challengeOf(verifier), o.challenge)) return null;
            return { name: o.name };
        },
        size: () => codes.size,
    };
}
