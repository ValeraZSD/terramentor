// One device's way to a suite's server, and what can go wrong on it. A port is
// an origin, so each gateway gives its device a browser storage of its own.

import { createServer, request } from 'node:http';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

export const listen = (server, port = 0) => new Promise((ok, bad) => { server.once('error', bad); server.listen(port, '127.0.0.1', () => ok(server.address().port)); });

/** Every port a gateway of this run has had. Closed, it stays its own: another
 *  gateway on it would answer the first one's device, whose computer is off. */
const had = new Set();

/** Ask until it is so, or the time is up; the last answer. */
export async function until(what, ms = 45_000) {
    const end = Date.now() + ms;
    for (;;) {
        const got = await what();
        if (got || Date.now() > end) return got;
        await sleep(60);
    }
}

/** The Chromium-based browser to run in, or undefined. */
export function chromium(asked) {
    return asked || process.env.BROWSER_PATH || (process.platform === 'win32'
        ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe']
        : process.platform === 'darwin'
            ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
            : ['/usr/bin/google-chrome', '/usr/bin/microsoft-edge', '/usr/bin/chromium', '/usr/bin/chromium-browser']).find((p) => existsSync(p));
}

/**
 * A gateway to the server on `appPort`. `own(path, res, req)` answers what is
 * not the server's and says so with true. `rule` is asked about every other
 * request ({method, path, id: the answer's, name: its whole header}) and says
 * what happens to it:
 *
 *   'pass'         as it is
 *   'cut'          the connection breaks before the server has it
 *   'lose'         the server has it, the connection breaks before the reply
 *   'half'         the reply's head and the first byte arrive, the rest does not
 *   'wordless'     the reply arrives without the word on what became of the answer
 *   {hold}         reaches the server once that promise resolves
 *   {reply}        the server has it, and its reply arrives once that promise resolves
 *   {piece, of}    the reply arrives in so many pieces, each once what piece(0), piece(1)... returned has resolved
 *   {status, type, body, headers?, after?}   something else answers, after so many ms or once that promise resolves
 *
 * `alias`: the page is opened under this name, which is not the computer's own,
 * and the server is told nothing of it: to it any other name is another
 * device's, which has to sign in first.
 */
export async function gateway(appPort, own = () => false, alias = null) {
    const g = { rule: () => 'pass', log: [], url: '' };
    const serve = (req, res) => {
        const path = new URL(req.url, 'http://x').pathname;
        if (own(path, res, req)) return;
        const raw = req.headers['x-answer'];
        const name = raw ? JSON.parse(raw) : null;
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('error', () => { });
        req.on('end', async () => {
            const seen = { method: req.method, path, id: name?.id ?? null, name, zone: req.headers['x-time-zone'], reached: false };
            let how = g.rule(seen);
            g.log.push(seen);
            // The page hung up before it had all of the reply.
            res.on('close', () => { if (!res.writableFinished) seen.left = true; });
            if (how?.hold) { await how.hold; how = 'pass'; }
            if (how === 'cut') return req.socket.destroy();
            if (how?.status) {
                if (how.after) await (typeof how.after === 'number' ? sleep(how.after) : how.after);
                res.writeHead(how.status, { 'content-type': how.type ?? 'application/json', ...how.headers });
                return res.end(how.body ?? '{"error":"not now"}');
            }
            seen.reached = true;
            const on = request({ host: '127.0.0.1', port: appPort, method: req.method, path: req.url, headers: alias ? asOwn(req.headers) : req.headers }, (reply) => {
                const parts = [];
                reply.on('data', (c) => parts.push(c));
                reply.on('end', async () => {
                    const body = Buffer.concat(parts);
                    seen.status = reply.statusCode;
                    seen.outcome = reply.headers['x-answer-outcome'] ?? null;
                    if (how?.reply) await how.reply;
                    if (how === 'lose') return req.socket.destroy();
                    const headers = { ...reply.headers };
                    delete headers['transfer-encoding'];
                    if (reply.statusCode !== 304) headers['content-length'] = body.length;
                    if (how === 'wordless') delete headers['x-answer-outcome'];
                    res.writeHead(reply.statusCode, headers);
                    if (how?.piece) {
                        for (let i = 0; i < how.of && !res.destroyed; i++) {
                            await how.piece(i);
                            res.write(body.subarray(Math.round(body.length * i / how.of), Math.round(body.length * (i + 1) / how.of)));
                        }
                        return res.end();
                    }
                    if (how !== 'half') return res.end(body);
                    res.write(body.subarray(0, 1));
                    setTimeout(() => req.socket.destroy(), 60);
                });
            });
            on.on('error', () => req.socket.destroy());
            on.end(Buffer.concat(chunks));
        });
    };
    const asOwn = (headers) => ({ ...headers, host: `127.0.0.1:${port}`, ...(headers.origin && { origin: `http://127.0.0.1:${port}` }) });
    let server = null;
    /** The computer is there again, at the same address. */
    g.open = async (port) => {
        for (;;) {
            server = createServer(serve);
            const got = await listen(server, port);
            if (port || !had.has(got)) { had.add(got); return got; }
            server.close();
        }
    };
    /** Nothing listens at the address any more: the computer is off. */
    g.close = () => { server.closeAllConnections(); server.close(); };
    const port = await g.open();
    g.back = () => g.open(port);
    g.url = `http://${alias ?? '127.0.0.1'}:${port}`;
    /** Every send of one answer. */
    g.sendsOf = (id) => g.log.filter((r) => r.id === id);
    return g;
}
