// The screen teacher's past sessions: one row each in `live_sessions`, written
// when a session ends and listed in Settings under Labs. Numbers only (when,
// how long, the cost at list prices, what the app counted); what was said and
// shown is kept apart, and only when the learner asked for it (record.js).

import db from '../database.js';
import { LIVE_PRICE } from './price.js';
import { deleteRecord } from './record.js';

/** Rows kept of the screen teacher's sessions, and as many of talks; the oldest go past it. A year of daily sessions. */
const KEEP = 400;

/** @param {unknown} v */
const whole = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

/**
 * Writes one ended session and returns its id. `recorded`: a record of it (server/live/record.js)
 * is being saved under that id. `price`: the engine's price table the cost was counted with.
 * @param {{ startedAt: number, endedAt: number, summary: any, recorded?: boolean, price?: { model: string, pricedAt: string } }} run
 */
export function recordLiveSession({ startedAt, endedAt, summary, recorded = false, price = LIVE_PRICE }) {
    const s = summary || {};
    const counts = s.counts || {};
    const { lastInsertRowid } = db.prepare(`
        INSERT INTO live_sessions (started_at, ended_at, live_ms, help_level, model, priced_at, usd, replies, spoke, marks, looks, notes, reconnects, recorded, tokens, why, mode)
        VALUES (@startedAt, @endedAt, @liveMs, @helpLevel, @model, @pricedAt, @usd, @replies, @spoke, @marks, @looks, @notes, @reconnects, @recorded, @tokens, @why, @mode)
    `).run({
        mode: s.mode === 'window' || s.mode === 'talk' ? s.mode : 'page',
        recorded: recorded ? 1 : 0,
        startedAt: new Date(startedAt).toISOString(),
        endedAt: new Date(endedAt).toISOString(),
        liveMs: whole(s.liveMs),
        helpLevel: typeof s.helpLevel === 'string' ? s.helpLevel.slice(0, 16) : null,
        model: price.model,
        pricedAt: price.pricedAt,
        usd: typeof s.usd === 'number' && Number.isFinite(s.usd) && s.usd > 0 ? s.usd : 0,
        replies: whole(s.help?.turns),
        spoke: whole(counts.spoke),
        marks: whole(s.help?.marks),
        looks: whole(counts.looks),
        notes: whole(counts.noted),
        reconnects: whole(counts.reconnects),
        tokens: s.usage ? JSON.stringify(s.usage) : null,
        why: typeof s.why === 'string' ? s.why.slice(0, 32) : null,
    });
    // The oldest of its own kind go, and their records with them: many talks never push out a kept record.
    const old = /** @type {{ id: number }[]} */ (db.prepare(`
        SELECT id FROM live_sessions WHERE (mode = 'talk') = ? ORDER BY id DESC LIMIT -1 OFFSET ?
    `).all(s.mode === 'talk' ? 1 : 0, KEEP));
    // A folder that will not go (a file held open) never stops the new row from being returned and its
    // record saved; its row stays, so the next session's trim tries that folder again.
    const drop = db.prepare('DELETE FROM live_sessions WHERE id = ?');
    for (const { id } of old) {
        try { deleteRecord(id); drop.run(id); } catch (err) { console.error(`[live] the record of session ${id} was not removed:`, /** @type {Error} */ (err)?.message); }
    }
    return Number(lastInsertRowid);
}

/**
 * Whether session `id` has a record kept, and whether it was on a window (whose past is for this
 * computer only); null for no such session. @param {number} id
 * @returns {{ recorded: boolean, onWindow: boolean } | null}
 */
export function recordOf(id) {
    const row = /** @type {any} */ (db.prepare('SELECT recorded, mode FROM live_sessions WHERE id = ?').get(id));
    return row ? { recorded: Boolean(row.recorded), onWindow: row.mode === 'window' } : null;
}

/** Deletes the record of session `id` and says so in its row; the row stays. @param {number} id */
export function forgetRecord(id) {
    deleteRecord(id);
    db.prepare('UPDATE live_sessions SET recorded = 0 WHERE id = ?').run(id);
}

/** The newest sessions first; by default every one kept, so each record can be reached to open or delete. @param {number} [limit] */
export function listLiveSessions(limit = 2 * KEEP) {
    return db.prepare(`
        SELECT id, started_at AS startedAt, ended_at AS endedAt, live_ms AS liveMs, help_level AS helpLevel,
               model, priced_at AS pricedAt, usd, replies, spoke, marks, looks, notes, reconnects, recorded, why, mode
        FROM live_sessions ORDER BY started_at DESC, id DESC LIMIT ?
    `).all(Math.max(1, Math.min(2 * KEEP, Math.round(limit))));
}
