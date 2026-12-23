// server/syncNews.js — "anything new?" for a master, answered without a sync
// round. A desktop asks once a minute (syncDriver.js); a round runs only when
// the answer, the mark, moved.
//
// The mark for a computer is the newest number any OTHER device wrote, with
// the master's own name and the count of its edits not numbered yet: a round
// of the computer's own does not move it, an edit in a browser on the site,
// another computer's push, or a master started over does.
//
// A front desk that runs many libraries answers from a small file each master
// keeps beside its library (`sync-news.json`), so asking wakes no library:
//
//   { "v": 1, "master": "<its id>", "pending": <edits not numbered yet>,
//     "devices": { "<device uuid>": <newest number by that device> } }
//
// The file is rewritten (a temporary file, then a rename) whenever it would
// change, by the master's timer (server/routes/sync.js) every 30 seconds and
// when the app stops; the timer numbers the master's own edits first, so they
// move the mark too.
//
// No database import: the gates and a server both hand in their connection.

import { renameSync, writeFileSync, readFileSync } from 'node:fs';
import { isMaster } from './syncMaster.js';
import { WIRE_TABLES } from './syncWire.js';

export const NEWS_FILE_NAME = 'sync-news.json';

const WIRE_LIST = WIRE_TABLES.map(t => `'${t}'`).join(', ');

/** What the news file holds, read from the master's log; null when this library is no master. */
export function newsOf(db) {
    if (!isMaster(db)) return null;
    const devices = {};
    for (const r of db.prepare('SELECT device, MAX(seq) AS seq FROM sync_log GROUP BY device ORDER BY device').all()) devices[r.device] = r.seq;
    return {
        v: 1,
        master: db.prepare("SELECT value FROM sync_meta WHERE name = 'device'").pluck().get() ?? null,
        pending: db.prepare(`SELECT COUNT(*) FROM sync_changes WHERE tbl IN (${WIRE_LIST})`).pluck().get(),
        devices,
    };
}

/** The mark for `device`, from what the news file holds. */
export function markFor(news, device) {
    if (!news) return null;
    let top = 0;
    for (const [d, seq] of Object.entries(news.devices || {})) {
        if (d !== device && Number.isSafeInteger(seq) && seq > top) top = seq;
    }
    return `${news.master ?? ''}:${top}:${news.pending ? 1 : 0}`;
}

/**
 * Write the news file when what it holds changed. Returns true when written.
 * `last` is the text written before (the caller keeps it), so an unchanged
 * master writes nothing.
 */
export function writeNews(db, file, last = null) {
    const news = newsOf(db);
    if (!news) return null;
    const text = JSON.stringify(news);
    if (text === last) return text;
    let onDisk = null;
    try { onDisk = readFileSync(file, 'utf8'); } catch { /* first write */ }
    if (onDisk !== text) {
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, text);
        renameSync(tmp, file);
    }
    return text;
}
