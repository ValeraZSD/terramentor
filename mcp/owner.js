// The proof a program on this computer sends to show it runs as the library's
// owner (server/auth.js `ownerProofRequired`, server/instanceKey.js
// `ownerProof`).
//
// The desktop app answers a loopback request without a password only when the
// request proves it can read `instance.key` beside the library. A harness
// starts this server as the user, so it can read the key and sign a fresh proof
// per request. The key is only read, never made: a library with no key has no
// server that asks for a proof.
//
// The same key checks the app before the API key is sent to it (`ownersApp`):
// another account on this computer may have taken the app's usual port.
//
// The HTTP listener never sends a proof (mcp/index.js): it answers any local
// process.

import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { INSTANCE_KEY_FILE, OWNER_PROOF_HEADER, newNonce, ownerProof, provesInstance, readInstanceKeyFile } from '../server/instanceKey.js';
import { resolveDataPaths } from '../server/paths.js';

/** The app folder this copy of mcp/ sits in: a checkout, or the desktop app's folder. */
const APP_ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * The library folder the desktop app opens from this copy, by the launcher's
 * rule (desktop/lib.js `chooseDataDir`). Without desktop/ (the Docker image,
 * whose server never asks for a proof) only DATA_DIR or the checkout's default
 * is read.
 */
export async function libraryDirFor({ env = process.env, appRoot = APP_ROOT } = {}) {
    let chooseDataDir = null;
    try { ({ chooseDataDir } = await import('../desktop/lib.js')); } catch { /* no desktop/ in this copy */ }
    if (chooseDataDir) {
        const chosen = chooseDataDir({
            envDataDir: env.DATA_DIR,
            appRoot,
            packaged: existsSync(join(appRoot, 'build.json')),
            platform: process.platform,
            env,
        });
        if (chosen.missing) return null;
        if (chosen.dir) return chosen.dir;
    }
    return resolveDataPaths({ env }).dataDir;
}

/**
 * Headers proving ownership to the app at `origin`, or {} when there is no key
 * to sign with. The key file is read on each call, so a library the desktop
 * app first opens after this server started is picked up without a restart.
 */
export async function ownerHeaders(origin, where = {}) {
    const key = await libraryKey(where);
    return key ? { [OWNER_PROOF_HEADER]: ownerProof(key, portOf(origin)) } : {};
}

async function libraryKey({ env = process.env, appRoot = APP_ROOT } = {}) {
    const dir = await libraryDirFor({ env, appRoot });
    return dir ? readInstanceKeyFile(join(dir, INSTANCE_KEY_FILE)) : null;
}

const portOf = (origin) => {
    const url = new URL(origin);
    return Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
};

/**
 * Whether what answers at `origin` is the app with this library: it answers a
 * fresh challenge under the library's key. True with no key here to check
 * with. Throws what `fetch` throws when nothing answers.
 */
export async function ownersApp(origin, where = {}) {
    const key = await libraryKey(where);
    if (!key) return true;
    const nonce = newNonce();
    const res = await fetch(new URL(`/api/desktop/status?nonce=${nonce}`, origin), { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    const status = await res.json().catch(() => null);
    return provesInstance(status, { key, nonce, port: portOf(origin) });
}
