/**
 * Rolling average of how long one kind of model call takes on THIS machine, kept
 * in the settings table.
 *
 * Bulk study material (`bulk_avg_ms_*`) and AI project creation
 * (`creation_avg_ms_*`) use it only to SEED a live "~x left" until the running
 * job has timed a call itself.
 *
 * Weighted toward recent runs (0.7 old, 0.3 new), because the model or the box
 * may have changed.
 */
import db from './database.js';

/** A single call longer than this is a stall or a sleep, not a timing. */
const MAX_SAMPLE_MS = 30 * 60 * 1000;

function readSetting(key) {
    try {
        return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
    } catch { return null; }
}

/** The stored average in ms, or null when this kind was never timed here. */
export function readAverageMs(key) {
    const raw = Number(readSetting(key));
    return raw > 0 ? Math.round(raw) : null;
}

/** Fold one measured call into the stored average. Never throws: a timing hint is never worth failing a run over. */
export function recordAverageMs(key, ms) {
    if (!(ms > 0) || ms > MAX_SAMPLE_MS) return;
    const prev = Number(readSetting(key));
    const next = prev > 0 ? prev * 0.7 + ms * 0.3 : ms;
    try {
        db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, String(Math.round(next)));
    } catch { /* see above */ }
}
