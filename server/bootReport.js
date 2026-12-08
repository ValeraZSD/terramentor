// POST /api/boot-report: a page whose app never came up says so.
//
// The sender is public/boot-guard.js, the first script index.html runs. A
// blank window used to leave nothing anywhere: the server was healthy, the
// page had no app to report with, and the browser keeps its console to
// itself. This turns the guard's report into one line of the server log.
//
// Public, before the password check (server/app.js): the page that failed
// never got far enough to hold a session, and a locked app's page fails the
// same way. All it can do is write that one line, so the body is reduced to
// a closed list of reasons, hex build ids, a path on this origin and a short
// printable detail, and a flood is cut to MAX_LINES per WINDOW_MS.
import { Router } from 'express';

const REASONS = new Set(['timeout', 'load-error', 'recovered']);
const MAX_LINES = 20;
const WINDOW_MS = 10 * 60_000;

const hex = (v) => (typeof v === 'string' && /^[0-9a-f]{4,64}$/i.test(v) ? v : '?');
const ownPath = (v) => (typeof v === 'string' && /^\/[A-Za-z0-9._~/-]{0,120}$/.test(v) ? v : null);
const seconds = (ms) => (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 1000) : null);
/** Control characters (C0, DEL, C1, the two JS line separators) become spaces; then cut.
 *  Cut first as well: the body may be 64 KB, and only `max` of it is kept. */
const printable = (v, max) => (typeof v === 'string'
    ? Array.from(v.slice(0, max * 4), (c) => {
        const n = c.codePointAt(0);
        return n < 32 || (n >= 127 && n < 160) || n === 0x2028 || n === 0x2029 ? ' ' : c;
    }).join('').replace(/ {2,}/g, ' ').trim().slice(0, max)
    : '');

/** The log line for one report, or null when it is not one. Pure, for the gate. */
export function bootReportLine(body) {
    const b = body && typeof body === 'object' ? body : {};
    if (!REASONS.has(b.reason)) return null;
    const waited = seconds(b.waitedMs);
    const worker = ownPath(b.worker);
    const facts = [`page build ${hex(b.page)}`];
    if (b.reason !== 'recovered') facts.push(`server build ${hex(b.server)}`);
    facts.push(worker ? `service worker ${worker}` : 'no service worker');
    if (b.reason !== 'recovered' && b.repaired === true) facts.push('after one repair already');
    const detail = printable(b.detail, 160);
    if (detail) facts.push(`first error: ${detail}`);
    const head = b.reason === 'recovered'
        ? 'The page started once its service worker and caches were dropped'
        : b.reason === 'timeout'
            ? `The page did not start: no screen after ${waited ?? '?'} s`
            : `The page did not start: a file of its own did not load${waited !== null ? ` (${waited} s in)` : ''}`;
    return `[window] ${head} (${facts.join(', ')})`;
}

export function createBootReportRouter({ log = (line) => console.warn(line), now = Date.now } = {}) {
    let since = -Infinity;
    let written = 0;
    const router = Router();
    router.post('/api/boot-report', (req, res) => {
        if (!REASONS.has(req.body?.reason)) return res.status(400).end();
        const t = now();
        // A clock set back starts a new window too, or the cut would hold
        // until the wall clock caught up again.
        if (t < since || t - since >= WINDOW_MS) { since = t; written = 0; }
        // Over the cut, a report is dropped before any work on its body.
        if (written >= MAX_LINES) return res.status(204).end();
        written++;
        log(bootReportLine(req.body));
        res.status(204).end();
    });
    return router;
}
