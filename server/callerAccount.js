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
// Asked while the request is open, so its socket is still there; one closed
// since belongs to nobody and is refused. A system that cannot be asked at all
// (no /proc, no lsof) answers yes: the state, the loopback address and the
// Host are then what the caller is judged by. One that can be asked and did
// not answer in time is refused: opening the page again asks again.

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';

/** Not there, or not ours to use: this system cannot be asked (null). Any other failure is an answer that names nobody. */
const noAnswer = (err) => (['ENOENT', 'EACCES', 'EPERM'].includes(err?.code) ? null : '');
const read = (file) => readFile(file, 'utf8').catch(noAnswer);
const LSOF = '/usr/sbin/lsof';

/** What lsof said. Nothing found ends with 1, which is an answer; one stopped by the time limit is not. */
export const lsofAnswer = (err, out) => (err && typeof err.code !== 'number' ? noAnswer(err) : String(out ?? ''));
/** One account's sockets on a port: `-a` asks for both, and root would be told of every account's. */
export const lsofArgs = (port, uid) => ['-nP', '-a', '-u', String(uid), `-iTCP:${port}`, '-Fn'];
const lsofHere = (port, uid) => new Promise((resolve) => {
    execFile(LSOF, lsofArgs(port, uid), { timeout: 5000 }, (err, out) => resolve(lsofAnswer(err, out)));
});

const ESTABLISHED = '01';

/** An IPv4 loopback address as /proc/net/tcp writes it (bytes reversed), and mapped into IPv6. */
function procNames(address) {
    const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
    if (!v4) return address === '::1' ? ['00000000000000000000000001000000'] : [];
    const hex = v4.slice(1).reverse().map(n => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase();
    return [hex, `0000000000000000FFFF0000${hex}`];
}

/**
 * @param {{ remoteAddress?: string, remotePort?: number, localPort?: number } | null | undefined} socket the server's end
 * @param {{ platform?: string, uid?: number, readProc?: (file: string) => Promise<string | null>, lsof?: (port: number, uid?: number) => Promise<string | null> }} [system]
 */
export async function sameAccount(socket, { platform = process.platform, uid = process.getuid?.(), readProc = read, lsof = lsofHere } = {}) {
    const { remoteAddress = '', remotePort = 0, localPort = 0 } = socket ?? {};
    if (platform === 'linux') {
        const tables = (await Promise.all(['/proc/net/tcp', '/proc/net/tcp6'].map(readProc))).filter(t => t !== null);
        if (!tables.length) return true;
        const port = (n) => n.toString(16).toUpperCase().padStart(4, '0');
        const mine = new Set(procNames(remoteAddress).map(a => `${a}:${port(remotePort)}`));
        // Inside WSL a browser on Windows arrives through a relay that runs as root.
        const wsl = /microsoft/i.test(await readProc('/proc/sys/kernel/osrelease') ?? '');
        // sl local_address rem_address st tx:rx tr:when retrnsmt uid …
        // Only an open socket has an owner: a closed one is listed under uid 0.
        return tables.join('\n').split('\n').map(l => l.trim().split(/\s+/))
            .some(f => mine.has(f[1]) && f[2]?.endsWith(`:${port(localPort)}`) && f[3] === ESTABLISHED
                && (Number(f[7]) === uid || (wsl && Number(f[7]) === 0)));
    }
    if (platform === 'darwin') {
        // This server's own end is one of the account's sockets too, so the
        // browser's end is told by its direction.
        const list = await lsof(remotePort, uid);
        if (list === null) return true;
        return list.split('\n').some(l => l.startsWith('n') && l.includes(`:${remotePort}->`) && l.trimEnd().endsWith(`:${localPort}`));
    }
    return true;
}
