// server/callerAccount.js — whether a request on 127.0.0.1 was made by a
// program of the account this server runs under.
//
// Every account on a computer reaches 127.0.0.1. The connect page is opened
// with its address on a command line, which on Linux and macOS the other
// accounts can read, and the address holds what ends the hand-over
// (syncDriver.js `beginConnect`). So the way back from the browser asks the
// system whose socket is at the other end: another account that read the
// address cannot finish the connection with an account of its own and be sent
// this library. Windows shows a command line to its own account only.
//
// Asked while the request is open, so its socket is still there. A system
// that cannot be asked at all (no /proc, no lsof) answers yes: the state, the
// loopback address and the Host are then what the caller is judged by.

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const read = (file) => readFile(file, 'utf8').catch(() => null);
const LSOF = '/usr/sbin/lsof';
const lsofHere = (port) => new Promise((resolve) => {
    execFile(LSOF, ['-nP', `-iTCP:${port}`, '-Fn'], { timeout: 5000 }, (err, out) => {
        // Nothing found ends with 1, which is an answer; not started at all is none.
        resolve(err && typeof err.code !== 'number' ? null : String(out ?? ''));
    });
});

/** An IPv4 loopback address as /proc/net/tcp writes it (bytes reversed), and mapped into IPv6. */
function procNames(address) {
    const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
    if (!v4) return address === '::1' ? ['00000000000000000000000001000000'] : [];
    const hex = v4.slice(1).reverse().map(n => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase();
    return [hex, `0000000000000000FFFF0000${hex}`];
}

/**
 * @param {{ remoteAddress?: string, remotePort?: number, localPort?: number } | null | undefined} socket the server's end
 * @param {{ platform?: string, uid?: number, readProc?: (file: string) => Promise<string | null>, lsof?: (port: number) => Promise<string | null> }} [system]
 */
export async function sameAccount(socket, { platform = process.platform, uid = process.getuid?.(), readProc = read, lsof = lsofHere } = {}) {
    const { remoteAddress = '', remotePort = 0, localPort = 0 } = socket ?? {};
    if (platform === 'linux') {
        const tables = (await Promise.all(['/proc/net/tcp', '/proc/net/tcp6'].map(readProc))).filter(t => t !== null);
        if (!tables.length) return true;
        const port = (n) => n.toString(16).toUpperCase().padStart(4, '0');
        const mine = new Set(procNames(remoteAddress).map(a => `${a}:${port(remotePort)}`));
        // sl local_address rem_address st tx:rx tr:when retrnsmt uid …
        return tables.join('\n').split('\n').map(l => l.trim().split(/\s+/))
            .some(f => mine.has(f[1]) && f[2]?.endsWith(`:${port(localPort)}`) && Number(f[7]) === uid);
    }
    if (platform === 'darwin') {
        // Without root it lists this account's sockets only. This server's own
        // end is one of them, so the browser's end is told by its direction.
        const list = await lsof(remotePort);
        if (list === null) return true;
        return list.split('\n').some(l => l.startsWith('n') && l.includes(`:${remotePort}->`) && l.trimEnd().endsWith(`:${localPort}`));
    }
    return true;
}
