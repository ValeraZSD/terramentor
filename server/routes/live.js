// The live screen teacher (Labs): one session at a time, run through this
// server. The page sends microphone audio and changed frames of ONE shared
// window here; the server holds the engine socket, the key and the clock.
//
//   GET  /api/live                        the switch, whether a key is saved, the session
//   POST /api/live/sessions               start one ({ helpLevel })
//   GET  /api/live/sessions/:id/events    the page's event stream (SSE)
//   POST /api/live/sessions/:id/audio     16 kHz 16-bit mono PCM, raw bytes
//   POST /api/live/sessions/:id/frame     one JPEG of the shared window, raw bytes
//   POST /api/live/sessions/:id/help      { level }
//   POST /api/live/sessions/:id/pause | resume | end
//
// Nothing of a session is written to disk: the transcript and the teacher's
// notes live in memory and are gone when it ends. The activity log gets one
// line per session (minutes and counts, no content).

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
        engine: { kind: 'gemini', ready },
        helpLevels: HELP_LEVELS,
        defaultHelpLevel: DEFAULT_HELP_LEVEL,
        session: current ? current.state() : null,
    });
});

app.post('/api/live/sessions', async (req, res) => {
    const level = req.body?.helpLevel ?? DEFAULT_HELP_LEVEL;
    if (!isHelpLevel(level)) return res.status(400).json({ ...apiError('unknown help level'), reason: 'bad-level' });
    if (!labsOn()) return refuse(res, 409, 'labs-off', k('Turn on the screen teacher in Settings, under AI & Models, first.'));
    const key = geminiKey();
    if (!key) return refuse(res, 409, 'no-key', k('The screen teacher runs on Google\'s Gemini Live and needs a Gemini key on a paid plan. Add one in Settings, under AI & Models.'));
    if (current) return refuse(res, 409, 'busy', k('A screen teacher session is already running. End it first.'));

    const startedAt = Date.now();
    const session = createLiveSession({
        startEngine: engineFor(key),
        helpLevel: level,
        crop: cropFrame,
        onEnd: (summary) => {
            if (current === session) current = null;
            if (!current && ticker) { clearInterval(ticker); ticker = null; }
            logActivity({
                area: 'live', event: 'session.end', ms: Date.now() - startedAt,
                detail: `live ${Math.round(Number(summary.liveMs) / 60000)} min, ${summary.help?.marks ?? 0} marks, ${summary.help?.turns ?? 0} turns, ended: ${summary.why}`,
            });
        },
    });
    current = session;
    try {
        await session.start();
    } catch (err) {
        session.end('engine-error');
        if (current === session) current = null;
        const kind = /** @type {any} */ (err)?.kind;
        if (kind === 'key') return refuse(res, 502, 'key', k('Gemini refused the key. Check it in Settings, under AI & Models.'));
        if (kind === 'quota') return refuse(res, 502, 'quota', k('The Gemini key has run out of quota or credit. Wait a minute and try again, or add credit to it in Google AI Studio.'));
        return refuse(res, 502, 'engine', k('The screen teacher could not reach Gemini. Try again in a moment.'));
    }
    if (current !== session) return refuse(res, 502, 'engine', k('The screen teacher could not reach Gemini. Try again in a moment.'));
    if (!ticker) { ticker = setInterval(tickLive, TICK_MS); ticker.unref?.(); }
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

const rawAudio = express.raw({ type: 'application/octet-stream', limit: AUDIO_LIMIT });
app.post('/api/live/sessions/:id/audio', theSession, rawAudio, (req, res) => {
    const body = req.body;
    if (!Buffer.isBuffer(body) || !body.length || body.length % 2) return res.status(400).json(apiError('expected 16-bit PCM audio'));
    /** @type {any} */ (req).liveSession.audio(body);
    res.status(204).end();
});

const rawFrame = express.raw({ type: 'image/jpeg', limit: FRAME_LIMIT });
app.post('/api/live/sessions/:id/frame', theSession, rawFrame, (req, res) => {
    const body = req.body;
    const isJpeg = Buffer.isBuffer(body) && body.length > 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff;
    if (!isJpeg) return res.status(400).json(apiError('expected a JPEG picture'));
    const size = jpegSize(body);
    // A picture whose size cannot be read is not a picture the page made.
    if (!size) return res.status(400).json(apiError('expected a whole JPEG picture'));
    if (size.width > MAX_FRAME_EDGE || size.height > MAX_FRAME_EDGE) return res.status(400).json(apiError(`a frame is at most ${MAX_FRAME_EDGE} px on a side`));
    /** @type {any} */ (req).liveSession.frame(body);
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
