// The live screen teacher (Labs): one session at a time, run through this
// server. The page sends microphone audio and changed frames of ONE shared
// window here; the server holds the engine socket, the key and the clock.
//
//   GET  /api/live                        the switch, whether a key is saved, the session
//   POST /api/live/sessions               start one ({ helpLevel })
//   GET  /api/live/sessions/:id/events    the page's event stream (SSE)
//   POST /api/live/sessions/:id/audio?e=  16 kHz 16-bit mono PCM, raw bytes
//   POST /api/live/sessions/:id/frame?e=&n=  one JPEG of the shared window, raw bytes
//
// `e` is the session's epoch the media was captured in (a pause starts a new
// one) and `n` the page's count of pictures: media from before a pause, or a
// picture overtaken by a newer one, is refused with 409 `stale`.
//   POST /api/live/sessions/:id/help      { level }
//   POST /api/live/sessions/:id/pause | resume | end
//
//   GET  /api/live/history                past sessions, newest first (numbers only)
//   GET  /api/live/history/:id/record     a kept record: { version, entries }
//   GET  /api/live/history/:id/pictures/:n   one of its pictures (JPEG)
//   DELETE /api/live/history/:id/record   deletes the record; the row stays
//
// An ended session leaves one row of numbers in `live_sessions`
// (server/live/history.js: when, minutes, cost at list prices, counts), and
// the activity log, when on, one line. What was said and shown is written to
// disk only when the learner turned on "Keep a record of each session"
// (`labs_screen_teacher_record`, read at the start; server/live/record.js);
// otherwise the transcript and the teacher's notes live in memory and the
// server drops them when it ends (the page keeps its summary until it starts
// another or is left).

import express from 'express';
import { routeTable } from './routeTable.js';
import { startSseResponse } from './taskStream.js';
import { apiError, k, keyed } from '../clientError.js';
import { getSetting } from '../settingsStore.js';
import { savedKeyOf } from '../aiConnections.js';
import { logActivity } from '../activityLog.js';
import { MAX_FRAME_EDGE, cropFrame, jpegSize } from '../live/crop.js';
import { GEMINI_KEY_ORIGIN, geminiEngine } from '../live/gemini.js';
import { createLiveSession } from '../live/session.js';
import { forgetRecord, hasRecord, listLiveSessions, recordLiveSession } from '../live/history.js';
import { createRecorder, readPicture, readRecord } from '../live/record.js';
import { LIVE_PRICE } from '../live/price.js';
import { DEFAULT_HELP_LEVEL, HELP_LEVELS, isHelpLevel } from '../live/instructions.js';

const app = routeTable('live');

/** How often the session checks for a page gone, a quiet screen and the Labs switch turned off. */
const TICK_MS = 5000;
/** 0.1 s of 16 kHz 16-bit audio is 3,200 bytes; a page sends about that. */
const AUDIO_LIMIT = '64kb';
const FRAME_LIMIT = '2mb';

/** @typedef {ReturnType<typeof createLiveSession>} LiveSession */

/** @type {(key: string) => (onEvent: (e: any) => void) => any} */
const realEngine = (key) => (onEvent) => geminiEngine({ key, onEvent });
let engineFor = realEngine;

/** Tests swap the engine for a stand-in; `null` puts the real one back. */
export function setLiveEngineForTest(/** @type {typeof realEngine | null} */ fn) {
    engineFor = fn || realEngine;
}

/** @type {LiveSession | null} */
let current = null;
/** @type {ReturnType<typeof setInterval> | null} */
let ticker = null;

const labsOn = () => getSetting('labs_screen_teacher', 'off') === 'on';
const recordOn = () => getSetting('labs_screen_teacher_record', 'off') === 'on';
const geminiKey = () => savedKeyOf('gemini', GEMINI_KEY_ORIGIN);

/** The session's checks; the Labs switch turned off ends it. */
function tickLive() {
    if (!current) return;
    if (!labsOn()) current.end('labs-off');
    else current.tick();
}


/** @param {import('express').Response} res @param {number} status @param {string} reason @param {string} key */
const refuse = (res, status, reason, key) => res.status(status).json({ ...keyed(key), reason });

app.get('/api/live', (_req, res) => {
    const ready = Boolean(geminiKey());
    res.json({
        labs: labsOn() ? 'on' : 'off',
        record: recordOn() ? 'on' : 'off',
        engine: { kind: 'gemini', ready },
        helpLevels: HELP_LEVELS,
        defaultHelpLevel: DEFAULT_HELP_LEVEL,
        session: current ? current.state() : null,
    });
});

app.get('/api/live/history', (_req, res) => {
    res.json({ pricedAt: LIVE_PRICE.pricedAt, sessions: listLiveSessions().map(s => ({ ...s, recorded: !!s.recorded })) });
});

/** The past session named in the path, when a record of it is kept. */
const withRecord = (/** @type {any} */ req, /** @type {any} */ res, /** @type {any} */ next) => {
    const id = count(req.params.id);
    if (!id || !hasRecord(id)) return res.status(404).json(apiError('no record of that session'));
    req.recordId = id;
    next();
};

app.get('/api/live/history/:id/record', withRecord, (req, res) => {
    const record = readRecord(/** @type {any} */ (req).recordId);
    if (!record) return res.status(404).json(apiError('no record of that session'));
    res.json(record);
});

app.get('/api/live/history/:id/pictures/:n', withRecord, (req, res) => {
    const jpeg = readPicture(/** @type {any} */ (req).recordId, count(req.params.n));
    if (!jpeg) return res.status(404).json(apiError('no such picture'));
    // Never cached: a deleted record, or a later session under the same number, must not show an old picture.
    res.set('Cache-Control', 'no-store').type('image/jpeg').send(jpeg);
});

app.delete('/api/live/history/:id/record', withRecord, (req, res) => {
    forgetRecord(/** @type {any} */ (req).recordId);
    res.json({ deleted: true });
});

app.post('/api/live/sessions', async (req, res) => {
    const level = req.body?.helpLevel ?? DEFAULT_HELP_LEVEL;
    if (!isHelpLevel(level)) return res.status(400).json({ ...apiError('unknown help level'), reason: 'bad-level' });
    if (!labsOn()) return refuse(res, 409, 'labs-off', k('Turn on the screen teacher in Settings, under AI & Models, first.'));
    const key = geminiKey();
    if (!key) return refuse(res, 409, 'no-key', k('The screen teacher runs on Google\'s Gemini Live and needs a Gemini key on a paid plan. Add one in Settings, under AI & Models.'));
    if (current) return refuse(res, 409, 'busy', k('A screen teacher session is already running. End it first.'));

    const startedAt = Date.now();
    // On at the start to record at all, and only when the page said so before the start (a page
    // loaded before the switch was turned on promised that nothing is stored); read again at the
    // end, so turning it off stops the record.
    const recorder = recordOn() && req.body?.record === true ? createRecorder() : null;
    const session = createLiveSession({
        startEngine: engineFor(key),
        helpLevel: level,
        crop: cropFrame,
        onRecord: recorder ? (e) => recorder.add(e) : undefined,
        onEnd: (summary) => {
            if (current === session) current = null;
            if (!current && ticker) { clearInterval(ticker); ticker = null; }
            const endedAt = Date.now();
            // A session that never went live (a refused key, a failed connect) is no past session.
            const ran = Number(summary.liveMs) > 0 || Number(summary.usd) > 0 || Number(summary.help?.turns) > 0;
            // The switch turned off during the session keeps no record of it either.
            const keep = ran && recorder && !recorder.empty && recordOn() ? recorder : null;
            try {
                if (ran) {
                    const rowId = recordLiveSession({ startedAt, endedAt, summary, recorded: !!keep });
                    if (keep) {
                        try { keep.save(rowId); } catch (err) { forgetRecord(rowId); throw err; }
                    }
                }
            } catch (err) { console.error('[live] the session was not recorded:', /** @type {Error} */ (err)?.message); }
            const c = /** @type {any} */ (summary.counts) || {};
            logActivity({
                area: 'live', event: 'session.end', ms: endedAt - startedAt,
                detail: `live ${(Number(summary.liveMs) / 60000).toFixed(1)} min, level ${summary.helpLevel}, learner spoke ${c.spoke ?? 0}, ${summary.help?.turns ?? 0} replies, ${summary.help?.marks ?? 0} marks, ${c.looks ?? 0} close-ups, ${c.noted ?? 0} noted, ${c.reconnects ?? 0} reconnects, USD ${Number(summary.usd || 0).toFixed(3)}, ended: ${summary.why}`,
            });
        },
    });
    current = session;
    // The checks run from the start, so the Labs switch turned off during a slow connect ends it too.
    if (!ticker) { ticker = setInterval(tickLive, TICK_MS); ticker.unref?.(); }
    const labsOff = () => refuse(res, 409, 'labs-off', k('Turn on the screen teacher in Settings, under AI & Models, first.'));
    try {
        await session.start();
    } catch (err) {
        session.end('engine-error');
        if (current === session) current = null;
        if (!labsOn()) return labsOff();
        const kind = /** @type {any} */ (err)?.kind;
        // The page hears only the kind; the log keeps the engine's own words (the engine strips the key from them).
        console.warn(`[live] the screen teacher could not start (${kind || 'error'}): ${String(/** @type {any} */ (err)?.message || err).slice(0, 300)}`);
        if (kind === 'key') return refuse(res, 502, 'key', k('Gemini refused the key. Check it in Settings, under AI & Models.'));
        if (kind === 'quota') return refuse(res, 502, 'quota', k('The Gemini key has run out of quota or credit. Wait a minute and try again, or add credit to it in Google AI Studio.'));
        return refuse(res, 502, 'engine', k('The screen teacher could not reach Gemini. Try again in a moment.'));
    }
    // Turned off while it connected, between two checks: it ends before the page sends anything.
    if (!labsOn()) { session.end('labs-off'); return labsOff(); }
    if (current !== session) return refuse(res, 502, 'engine', k('The screen teacher could not reach Gemini. Try again in a moment.'));
    res.json(session.state());
});

/** The session named in the path, if it is the one running. */
const theSession = (/** @type {any} */ req, /** @type {any} */ res, /** @type {any} */ next) => {
    if (!current || current.id !== req.params.id || current.state().state === 'ended') {
        return res.status(404).json(apiError('no such screen teacher session'));
    }
    req.liveSession = current;
    next();
};

app.get('/api/live/sessions/:id/events', theSession, (req, res) => {
    const session = /** @type {LiveSession} */ (/** @type {any} */ (req).liveSession);
    const { write, end, stopKeepAlive } = startSseResponse(req, res);
    let detach = () => { };
    detach = session.attach((e) => {
        write(e);
        if (e.type === 'ended') { detach(); end(); }
    });
    res.on('close', () => { stopKeepAlive(); detach(); });
});

/** A whole number from the query, or null. @param {unknown} v */
const count = (v) => { const n = typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : NaN; return Number.isSafeInteger(n) ? n : null; };
/** @param {import('express').Response} res */
const stale = (res) => res.status(409).json({ ...apiError('captured before the session last paused, or overtaken by a newer picture'), reason: 'stale' });

const rawAudio = express.raw({ type: 'application/octet-stream', limit: AUDIO_LIMIT });
app.post('/api/live/sessions/:id/audio', theSession, rawAudio, (req, res) => {
    const body = req.body;
    const epoch = count(req.query.e);
    if (epoch === null) return res.status(400).json(apiError('expected the epoch the audio was captured in'));
    if (!Buffer.isBuffer(body) || !body.length || body.length % 2) return res.status(400).json(apiError('expected 16-bit PCM audio'));
    if (!(/** @type {any} */ (req).liveSession.audio(body, epoch))) return stale(res);
    res.status(204).end();
});

const rawFrame = express.raw({ type: 'image/jpeg', limit: FRAME_LIMIT });
app.post('/api/live/sessions/:id/frame', theSession, rawFrame, (req, res) => {
    const body = req.body;
    const epoch = count(req.query.e), n = count(req.query.n);
    if (epoch === null || !n) return res.status(400).json(apiError('expected the epoch and number of the picture'));
    const isJpeg = Buffer.isBuffer(body) && body.length > 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff;
    if (!isJpeg) return res.status(400).json(apiError('expected a JPEG picture'));
    const size = jpegSize(body);
    // A picture whose size cannot be read is not a picture the page made.
    if (!size) return res.status(400).json(apiError('expected a whole JPEG picture'));
    if (size.width > MAX_FRAME_EDGE || size.height > MAX_FRAME_EDGE) return res.status(400).json(apiError(`a frame is at most ${MAX_FRAME_EDGE} px on a side`));
    if (!(/** @type {any} */ (req).liveSession.frame(body, { epoch, n }))) return stale(res);
    res.status(204).end();
});

app.post('/api/live/sessions/:id/help', theSession, (req, res) => {
    const level = req.body?.level;
    if (!isHelpLevel(level)) return res.status(400).json({ ...apiError('unknown help level'), reason: 'bad-level' });
    const session = /** @type {any} */ (req).liveSession;
    session.setHelpLevel(level);
    res.json(session.state());
});

app.post('/api/live/sessions/:id/pause', theSession, (req, res) => {
    const session = /** @type {any} */ (req).liveSession;
    session.pause('learner');
    res.json(session.state());
});

app.post('/api/live/sessions/:id/resume', theSession, (req, res) => {
    const session = /** @type {any} */ (req).liveSession;
    session.resume();
    res.json(session.state());
});

app.post('/api/live/sessions/:id/end', theSession, (req, res) => {
    const session = /** @type {any} */ (req).liveSession;
    session.end('learner');
    res.json(session.state());
});

export const routes = app.takeRoutes();
