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
//   POST /api/live/sessions/:id/mute      { on }  the microphone reaches nobody
//
// In the desktop app on Windows the teacher can watch a window itself, with no
// copy in a page: a helper program (server/live/helper.js) pictures the window
// the learner picks, draws the marks on it and puts a strip of controls beside
// it. The helper sees the learner's screen and draws on it, so everything that
// asks it something is only for a request from this computer, with the owner
// proof under the desktop launcher (auth.js `isLocalRequest`):
//   GET  /api/live/windows                the windows it could watch, and the pause key
//   POST /api/live/sessions               { helpLevel, window, labels, look } starts on one
//   POST /api/live/sessions/:id/window    { window } another, after the first was closed
// A window session takes no pictures from a page, and every route of one
// (its events, sound, help level, pause, resume, mute) answers only this
// computer too, but End: ending only stops the session. Another device is
// told one runs and whether it is paused, nothing of what happens in it.
//
//   GET  /api/live/history                past sessions, newest first (numbers only)
//   GET  /api/live/history/:id/record     a kept record: { version, entries }
//   GET  /api/live/history/:id/pictures/:n   one of its pictures (JPEG)
//   DELETE /api/live/history/:id/record   deletes the record; the row stays
// A window session's past is for this computer only: another device is not told of it,
// nor reaches its record.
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
import { settingRefused } from '../extension.js';
import { MAX_FRAME_EDGE, cropFrame, jpegSize } from '../live/crop.js';
import { GEMINI_KEY_ORIGIN, geminiEngine } from '../live/gemini.js';
import { createLiveSession } from '../live/session.js';
import { forgetRecord, listLiveSessions, recordLiveSession, recordOf } from '../live/history.js';
import { createFinder } from '../live/locate.js';
import { createRecorder, readPicture, readRecord } from '../live/record.js';
import { LIVE_PRICE } from '../live/price.js';
import { DEFAULT_HELP_LEVEL, HELP_LEVELS, isHelpLevel } from '../live/instructions.js';
import { sayWhenRunning, voiceInUseBeside } from '../live/inUse.js';
import { isLocalRequest } from '../auth.js';
import { isDesktop } from '../desktop.js';
import { connectHelper } from '../live/helper.js';
import { helperExe, helperSupported } from '../live/helperBuild.js';
import { readLook, readStripLabels } from '../live/helperProtocol.js';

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

/** @type {typeof createFinder} */
let finderFor = createFinder;
/** Tests swap what finds a mark's place for a stand-in; `null` puts the real one back. */
export function setLiveFinderForTest(/** @type {typeof createFinder | null} */ fn) {
    finderFor = fn || createFinder;
}

/** @type {LiveSession | null} */
let current = null;

/**
 * Ends the running session, if there is one, while the database is still open, when the server
 * stops through `shutdownProcess` (Quit or a closed window in the desktop app, a signal where the
 * launcher handles signals): that session's row and record are kept as on End.
 */
export function endLiveSession(/** @type {string} */ reason = 'shutdown') {
    try { current?.end(reason); } catch (err) { console.error('[live] the session did not end cleanly:', /** @type {Error} */ (err)?.message); }
}
sayWhenRunning('teacher', () => current !== null || startingWindow);
/** @type {ReturnType<typeof setInterval> | null} */
let ticker = null;

/** How long the helper waits for a session after the window list before it is let go. */
const HELPER_IDLE_MS = 120_000;
const HELPER_READY_MS = 10_000;
const WINDOWS_WAIT_MS = 5_000;
const WATCH_WAIT_MS = 8_000;
const MARK_WAIT_MS = 2_000;

/** @typedef {import('../live/helper.js').HelperLink} HelperLink */
/** @type {((onEvent: (e: any) => void) => HelperLink) | null} */
let helperForTest = null;
/** @type {HelperLink | null} */
let helperLink = null;
/** @type {(() => void) | null} */
let helperIdle = null;
/** The strip's words and colours of the window session, for a window picked after the first. */
let stripLook = { labels: readStripLabels(undefined), look: readLook(undefined) };

/** The helper being started, which every caller that needs it meanwhile waits for. @type {Promise<void> | null} */
let helperStarting = null;
/** When the helper last could not be had at all (no copy in the package, and none could be built). */
let helperMissingAt = -Infinity;
/** How long the page offers browser sharing instead after that; then the helper is tried again. */
const HELPER_MISSING_MS = 60_000;

/** Tests swap the helper for a stand-in; `null` puts the real one back. */
export function setLiveHelperForTest(/** @type {typeof helperForTest} */ fn) {
    helperForTest = fn;
    helperLink = null;
    helperMissingAt = -Infinity;
    unwatching.clear();
    unwatched = Promise.resolve();
}

/**
 * Whether this server can watch a window: the desktop app, on Windows 10 2004 or later, with a helper
 * it has or can build (one that failed to build a minute ago is not offered until it is tried again).
 */
const helperAvailable = () => isDesktop() && (helperForTest !== null || helperSupported().ok) && Date.now() - helperMissingAt >= HELPER_MISSING_MS;

/** Only on the computer itself, with the owner proof under the desktop launcher. */
const onThisComputer = (/** @type {any} */ req, /** @type {any} */ res, /** @type {any} */ next) => {
    if (isLocalRequest(req)) return next();
    res.status(403).json({ ...keyed(k('Only on the computer itself')), reason: 'not-local' });
};

/**
 * What the helper says reaches the window session, if one is running. Only
 * the helper in use speaks: one already let go (it did not start in time, or
 * sat idle) may still be exiting while a newer one runs the session.
 * @param {HelperLink | null} from @param {any} e
 */
function onHelperEvent(from, e) {
    if (!from || from !== helperLink) return;
    const session = current && current.state().mode === 'window' ? current : null;
    if (e.t === 'exit') {
        helperLink = null;
        if (helperIdle) { helperIdle(); helperIdle = null; }
        session?.end('helper-gone');
        return;
    }
    // Told by a watch the helper has been asked to stop: no window is watched until it has.
    if (unwatching.has(from)) return;
    if (!session) {
        // The window closed, or a password field in it had the focus, as the helper answered a start's
        // watch, before the session was made.
        if (startingWindow && e.t === 'target' && e.state === 'gone') goneWhileStarting = true;
        if (startingWindow && e.t === 'held') heldWhileStarting = e.on === true;
        return;
    }
    // The window picked to go on with closed before its pick was answered.
    if (replacingWindow && e.t === 'target' && e.state === 'gone') goneWhileReplacing = true;
    if (e.t === 'frame') {
        const jpeg = Buffer.from(e.jpeg, 'base64');
        const size = jpegSize(jpeg);
        // A picture is what it says it is, and no larger than a page may send.
        if (!size || size.width !== e.w || size.height !== e.h || size.width > MAX_FRAME_EDGE || size.height > MAX_FRAME_EDGE) return;
        session.frame(jpeg, { epoch: e.epoch, n: e.n });
    } else if (e.t === 'press') session.press(e.what, e.via);
    else if (e.t === 'held') {
        // A hold told while a pick waits is that window's, taken up only with it. With no window
        // watched (its pick failed and its watch was stopped), one told late holds nothing back.
        if (replacingWindow) heldWhileReplacing = e.on === true;
        else if (session.state().window !== null) session.held(e.on);
    }
    else if (e.t === 'target' && e.state === 'gone') session.windowGone();
}

/** Lets the helper go after a while with no window session; a session keeps it. */
function idleHelper() {
    if (helperIdle) { helperIdle(); helperIdle = null; }
    if (current && current.state().mode === 'window') return;
    const t = setTimeout(() => {
        helperIdle = null;
        if (current && current.state().mode === 'window') return;
        helperLink?.stop();
        helperLink = null;
    }, HELPER_IDLE_MS);
    t.unref?.();
    helperIdle = () => clearTimeout(t);
}

/** Starts the helper and waits until it says it is ready. Throws when it cannot start; `kind` 'no-helper' when there is none to start. */
async function startHelper() {
    const exe = helperForTest ? '' : helperExe();
    if (exe === null) throw Object.assign(new Error('no helper'), { kind: 'no-helper' });
    /** @type {HelperLink | null} */
    let made = null;
    const onEvent = (/** @type {any} */ e) => onHelperEvent(made, e);
    made = helperForTest ? helperForTest(onEvent) : connectHelper({ exe, onEvent });
    helperLink = made;
    const link = made;
    const ready = await Promise.race([link.ready.then(() => true, () => false), new Promise(r => setTimeout(r, HELPER_READY_MS, false))]);
    if (!ready) { link.stop(); if (helperLink === link) helperLink = null; throw new Error('the helper did not start'); }
}

/**
 * The running helper, started when needed; a caller that comes while it starts waits for the same
 * start. Throws when it cannot start, or has gone by the time it is ready.
 */
async function useHelper() {
    if (!helperStarting && (!helperLink || !helperLink.alive())) {
        helperStarting = startHelper().finally(() => { helperStarting = null; });
    }
    if (helperStarting) {
        try { await helperStarting; } catch (err) {
            if (/** @type {any} */ (err)?.kind === 'no-helper') helperMissingAt = Date.now();
            throw err;
        }
    }
    const link = helperLink;
    if (!link || !link.alive()) throw new Error('the helper did not start');
    idleHelper();
    return link;
}

/**
 * Helpers told to stop watching that have not yet answered the list asked right after, each with how
 * many such lists are still out. The helper takes its lines in order, so its answer to that list means
 * the watch has stopped and all it told is in. Until then what it tells of a window is the stopped
 * watch's, even a watch whose answer was given up on and that started after (a password hold from it
 * would hold back the window watched next), and no new watch is asked of it.
 * @type {Map<HelperLink, number>}
 */
const unwatching = new Map();
/**
 * Helpers let go because they answered neither a watch's stop nor the list after it. One stays
 * `alive()` until its process has exited, so a watch that waited for that list asks this, never `alive()`.
 * @type {WeakSet<HelperLink>}
 */
const givenUp = new WeakSet();
/** Settles once every such list asked so far has been answered, or given up on. */
let unwatched = Promise.resolve();

/** Tells the helper to stop watching, and asks the list that says it has. A helper that answers neither the watch nor that list is stuck: it is let go, and the next start brings a new one. @param {HelperLink | null} link */
function unwatch(link) {
    if (!link?.alive()) return;
    try { link.send('unwatch'); } catch { return; }
    unwatching.set(link, (unwatching.get(link) ?? 0) + 1);
    // (A helper that answers that the list failed has still taken the line, and the stop before it.)
    const done = link.request('windows', {}, WATCH_WAIT_MS)
        .catch((/** @type {any} */ err) => { if (err?.kind === 'timeout') { givenUp.add(link); link.stop(); } })
        .finally(() => {
            const left = (unwatching.get(link) ?? 1) - 1;
            if (left > 0) unwatching.set(link, left); else unwatching.delete(link);
        });
    unwatched = Promise.all([unwatched, done]).then(() => { });
}

/** Before a watch is asked: every watch the helper was told to stop has. */
async function untilUnwatched() {
    while (unwatching.size > 0) await unwatched;
}

/**
 * A watch the helper may still take up after its answer was given up on is stopped, unless a session
 * started since may have asked for one of its own: the helper takes its lines in order, so this ends
 * the late watch and nothing asked after it.
 * @param {HelperLink | null} link @param {LiveSession | null} session
 */
function unwatchLate(link, session) {
    // (A session started since through the browser has no watch of its own: the late one is stopped.)
    if (startingWindow || (current && current !== session && current.state().mode === 'window')) return;
    unwatch(link);
}

/** @param {import('express').Response} res */
const noHelper = (res) => refuse(res, 409, 'no-helper', k('Watching a window needs the desktop app on Windows 10 version 2004 or later.'));

/** The window, as the session draws on it and tells it the state. @param {HelperLink} link @returns {import('../live/session.js').Surface} */
const windowSurface = (link) => ({
    mark: async (mark, n) => {
        const r = await link.request('mark', { mark, n }, MARK_WAIT_MS);
        return r.t === 'marked' ? r : { shown: false, why: 'the window could not show it' };
    },
    clear: (id) => link.send('clear', { id }),
    state: (s) => link.send('state', { state: s.state, epoch: s.epoch, link: s.link, muted: s.muted, limit: s.state === 'paused' && s.why === 'limit' }),
    caption: (text) => link.send('caption', { text }),
});

/** A window from the helper's list: its handle, as digits. @param {unknown} v */
const isWindowId = (v) => typeof v === 'string' && /^\d{1,20}$/.test(v);

const labsOn = () => getSetting('labs_screen_teacher', 'off') === 'on';
const recordOn = () => getSetting('labs_screen_teacher_record', 'off') === 'on';
const DEFAULT_LIMIT_USD = 1;
/** What a session may cost before it pauses. */
const limitUsd = () => { const n = Number(getSetting('labs_screen_teacher_limit', String(DEFAULT_LIMIT_USD))); return n > 0 ? n : DEFAULT_LIMIT_USD; };
const geminiKey = () => savedKeyOf('gemini', GEMINI_KEY_ORIGIN);

/** The session's checks; the Labs switch turned off ends it. */
function tickLive() {
    if (!current) return;
    if (!labsOn()) current.end('labs-off');
    else current.tick();
}


/** @param {import('express').Response} res @param {number} status @param {string} reason @param {string} key */
const refuse = (res, status, reason, key) => res.status(status).json({ ...keyed(key), reason });

/**
 * A window session as another device is told of it: that it runs, its state and its help level. Never the
 * window, the teacher's notes, a password being typed, or what happens in it. Named fields only, so a
 * field the session gains later is not told by default.
 * @param {any} req @param {ReturnType<LiveSession['state']>} s
 */
const seenBy = (req, s) => (s.mode === 'window' && !isLocalRequest(req)
    ? {
        id: s.id, seq: publicSeq(s), state: s.state, epoch: s.epoch, helpLevel: s.helpLevel, mode: s.mode,
        why: '', liveMs: 0, link: false, help: { marks: 0, turns: 0 }, notes: [], window: null, muted: false, held: false,
    }
    : s);

/** The state's number as another device is told it: it moves only when what that device is told moves,
 *  so how often the helper sends pictures (each one numbers a new state) is not told through it. */
let shownElsewhere = { key: '', seq: 0 };
/** @param {ReturnType<LiveSession['state']>} s */
function publicSeq(s) {
    const key = JSON.stringify([s.id, s.state, s.epoch, s.helpLevel]);
    if (key !== shownElsewhere.key) shownElsewhere = { key, seq: shownElsewhere.seq + 1 };
    return shownElsewhere.seq;
}

/** A window start waiting for the helper; another start meanwhile is refused, as with one running. */
let startingWindow = false;
/** The helper said the window closed while that start waited: the session starts paused for another. */
let goneWhileStarting = false;
/** The helper said a password field in the window had the focus while that start waited: the session starts held. */
let heldWhileStarting = false;
/** A window picked to go on with, waiting for the helper; another pick meanwhile is refused. */
let replacingWindow = false;
/** The helper said that window closed while its pick waited: it is not taken up. */
let goneWhileReplacing = false;
/** The helper said a password field in that window had the focus while its pick waited: it goes on held. */
let heldWhileReplacing = false;

app.get('/api/live', (req, res) => {
    const ready = Boolean(geminiKey());
    // Windows' titles and the session's state are for whoever asked, not for any cache on the way.
    res.set('Cache-Control', 'no-store');
    res.json({
        labs: labsOn() ? 'on' : 'off',
        record: recordOn() ? 'on' : 'off',
        engine: { kind: 'gemini', ready },
        helper: helperAvailable() && isLocalRequest(req),
        helpLevels: HELP_LEVELS,
        defaultHelpLevel: DEFAULT_HELP_LEVEL,
        session: current ? seenBy(req, current.state()) : null,
    });
});

// A session on a window is for this computer only, its past too (as a running one, `seenBy`): another
// device is not told of it, and cannot open, read the pictures of or delete its record.
app.get('/api/live/history', (req, res) => {
    const local = isLocalRequest(req);
    res.set('Cache-Control', 'no-store');
    res.json({
        pricedAt: LIVE_PRICE.pricedAt,
        // A deployment can keep either Labs switch to itself: Settings then does not offer that one.
        switchRefused: settingRefused('labs_screen_teacher'),
        recordRefused: settingRefused('labs_screen_teacher_record'),
        sessions: listLiveSessions().filter(s => local || s.mode !== 'window').map(({ mode, ...s }) => ({ ...s, ...(mode === 'talk' ? { mode } : {}), recorded: !!s.recorded })),
    });
});

/** The past session named in the path, when a record of it is kept and may be reached from where it is asked. */
const withRecord = (/** @type {any} */ req, /** @type {any} */ res, /** @type {any} */ next) => {
    const id = count(req.params.id);
    const kept = id ? recordOf(id) : null;
    if (!kept?.recorded || (kept.onWindow && !isLocalRequest(req))) return res.status(404).json(apiError('no record of that session'));
    req.recordId = id;
    next();
};

app.get('/api/live/history/:id/record', withRecord, (req, res) => {
    const record = readRecord(/** @type {any} */ (req).recordId);
    if (!record) return res.status(404).json(apiError('no record of that session'));
    // Never cached, as the pictures: what was said must not outlive "Delete this record" in the browser's cache.
    res.set('Cache-Control', 'no-store').json(record);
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

app.get('/api/live/windows', onThisComputer, async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!helperAvailable()) return noHelper(res);
    try {
        let link = await useHelper();
        // Let go while it still exits: with no window session on it, a new helper lists. A window
        // session keeps it, as its exit ends that session.
        if (givenUp.has(link) && !(current && current.state().mode === 'window')) {
            if (helperLink === link) helperLink = null;
            link = await useHelper();
        }
        const r = await link.request('windows', {}, WINDOWS_WAIT_MS);
        res.json({ windows: Array.isArray(r.list) ? r.list : [], key: link.key ?? null });
    } catch (err) {
        // No helper at all: the page goes back to sharing through the browser.
        if (/** @type {any} */ (err)?.kind === 'no-helper') return noHelper(res);
        refuse(res, 502, 'helper', k('The screen teacher could not list your windows. Try again in a moment.'));
    }
});

app.post('/api/live/sessions', async (req, res) => {
    const level = req.body?.helpLevel ?? DEFAULT_HELP_LEVEL;
    if (!isHelpLevel(level)) return res.status(400).json({ ...apiError('unknown help level'), reason: 'bad-level' });
    const windowId = req.body?.window;
    const onWindow = windowId !== undefined && windowId !== null;
    /** @type {ReturnType<typeof readStripLabels>} */
    let labels = null;
    if (onWindow) {
        if (!isLocalRequest(req)) return res.status(403).json({ ...keyed(k('Only on the computer itself')), reason: 'not-local' });
        if (!isWindowId(windowId)) return res.status(400).json({ ...apiError('expected a window from the list'), reason: 'bad-window' });
        if (!helperAvailable()) return noHelper(res);
        labels = readStripLabels(req.body?.labels);
        if (!labels) return res.status(400).json({ ...apiError('the strip\'s words were not understood'), reason: 'bad-labels' });
    }
    if (!labsOn()) return refuse(res, 409, 'labs-off', k('Turn on the screen teacher in Settings, under AI & Models, first.'));
    const key = geminiKey();
    if (!key) return refuse(res, 409, 'no-key', k('The screen teacher runs on Google\'s Gemini Live and needs a Gemini key on a paid plan. Add one in Settings, under AI & Models.'));
    if (current || startingWindow) return refuse(res, 409, 'busy', k('A screen teacher session is already running. End it first.'));
    if (voiceInUseBeside('teacher')) return refuse(res, 409, 'talking', k('A talk with the tutor is running. End it first.'));

    /** @type {HelperLink | null} */
    let link = null;
    /** @type {{ app: string, title: string, key: string | null } | undefined} */
    let watched;
    if (onWindow) {
        // An ended session's pick still waits for the helper: what its window tells before the answer
        // (a password hold) would be taken for this one's. Its answer comes within the watch's wait.
        if (replacingWindow) return refuse(res, 409, 'switching', k('The screen teacher could not watch that window. Try again in a moment.'));
        const look = readLook(req.body?.look);
        let watching;
        // Held until the session is made (nothing below waits after the watch), so a second start
        // cannot have the helper swap the window under this one.
        startingWindow = true;
        goneWhileStarting = false;
        heldWhileStarting = false;
        try {
            link = await useHelper();
            await untilUnwatched();
            // Let go while this waited (its stop went unanswered), or it exited meanwhile: a new helper
            // watches. No session has the old one, since a start goes on only with none running.
            if (givenUp.has(link) || !link.alive() || helperLink !== link) {
                if (helperLink === link) helperLink = null;
                link = await useHelper();
            }
            watching = await link.request('watch', { id: windowId, epoch: 0, labels, look }, WATCH_WAIT_MS);
        } catch (err) {
            // A watch answered after its wait would leave the helper watching for no session.
            unwatch(link);
            if (/** @type {any} */ (err)?.kind === 'no-helper') return noHelper(res);
            return refuse(res, 502, 'helper', k('The screen teacher could not watch that window. Try again in a moment.'));
        } finally {
            startingWindow = false;
        }
        if (!watching?.ok) return refuse(res, 409, 'window-gone', k('That window is no longer open. Pick it again from the list.'));
        // The key is named only when the helper holds it: another program may have taken it first.
        watched = { app: watching.app, title: watching.title, key: watching.key ?? null };
        stripLook = { labels, look };
    }

    const startedAt = Date.now();
    // On at the start to record at all, and only when the page said so before the start (a page
    // loaded before the switch was turned on promised that nothing is stored); read again at the
    // end, so turning it off stops the record.
    const recorder = recordOn() && req.body?.record === true ? createRecorder() : null;
    const session = createLiveSession({
        startEngine: engineFor(key),
        finder: finderFor({ key }),
        limitUsd: limitUsd(),
        helpLevel: level,
        crop: cropFrame,
        onRecord: recorder ? (e) => recorder.add(e) : undefined,
        ...(link ? { surface: windowSurface(link), window: watched } : {}),
        onEnd: (summary) => {
            if (current === session) current = null;
            if (!current && ticker) { clearInterval(ticker); ticker = null; }
            if (link) {
                unwatch(link);
                if (link === helperLink) idleHelper();
            }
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
    if (link && heldWhileStarting) { heldWhileStarting = false; session.held(true); }
    if (link && goneWhileStarting) { goneWhileStarting = false; session.windowGone(); }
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

/** The session named in the path, if it is the one running; a window session only for this computer. */
const theSession = (/** @type {any} */ req, /** @type {any} */ res, /** @type {any} */ next) => {
    if (!current || current.id !== req.params.id || current.state().state === 'ended') {
        return res.status(404).json(apiError('no such screen teacher session'));
    }
    if (current.state().mode === 'window' && !isLocalRequest(req)) return refuse(res, 403, 'not-local', k('Only on the computer itself'));
    req.liveSession = current;
    next();
};
/** The same, from any device that may use the server: ending a session only stops it. */
const theSessionToEnd = (/** @type {any} */ req, /** @type {any} */ res, /** @type {any} */ next) => {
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
/** A page's mark for a press: its page (letters, digits, dash) and the press's number (`p.0`: none yet).
 *  Anything else is taken as no mark, so a number that is not one never orders presses. */
const pressMark = (/** @type {unknown} */ v) => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,48}\.\d{1,9}$/.test(v) ? v : undefined);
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
    if (/** @type {any} */ (req).liveSession.state().mode === 'window') {
        return res.status(409).json({ ...apiError('this session pictures its window through the desktop helper, not the page'), reason: 'window-mode' });
    }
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
    // The page's mark for the press (`pressMark`), echoed in the paused state it makes.
    const press = req.body?.press;
    session.pause('learner', pressMark(press) ?? null);
    res.json(session.state());
});

app.post('/api/live/sessions/:id/resume', theSession, (req, res) => {
    const session = /** @type {any} */ (req).liveSession;
    // The page's mark for its newest Pause press when Resume was pressed: a Resume older than the pause is refused.
    const after = req.body?.after;
    // The newest state the page had taken: a Resume from another page than the Pause's must have seen it.
    const seen = req.body?.seen;
    session.resume(pressMark(after), Number.isSafeInteger(seen) ? seen : undefined);
    res.json(session.state());
});

app.post('/api/live/sessions/:id/mute', theSession, (req, res) => {
    const session = /** @type {any} */ (req).liveSession;
    const on = req.body?.on;
    if (typeof on !== 'boolean') return res.status(400).json({ ...apiError('expected on: true or false'), reason: 'bad-mute' });
    // The page's mark for the press, as for Pause: an earlier press that arrives later is refused.
    const press = req.body?.press;
    // The newest state the page had taken: an Unmute must have seen a Mute pressed on the strip.
    const seen = req.body?.seen;
    session.mute(on, pressMark(press), Number.isSafeInteger(seen) ? seen : undefined);
    res.json(session.state());
});

app.post('/api/live/sessions/:id/window', onThisComputer, theSession, async (req, res) => {
    const session = /** @type {LiveSession} */ (/** @type {any} */ (req).liveSession);
    if (session.state().mode !== 'window') return res.status(409).json({ ...apiError('this session is not watching a window'), reason: 'not-window' });
    const windowId = req.body?.window;
    if (!isWindowId(windowId)) return res.status(400).json({ ...apiError('expected a window from the list'), reason: 'bad-window' });
    // Only once the watched window has closed, and one pick at a time: the helper puts the new
    // window in place of the one it watches.
    const couldNot = k('The screen teacher could not watch that window. Try again in a moment.');
    if (session.state().window !== null) return refuse(res, 409, 'has-window', couldNot);
    if (replacingWindow) return refuse(res, 409, 'switching', couldNot);
    replacingWindow = true;
    goneWhileReplacing = false;
    heldWhileReplacing = false;
    let watching;
    /** @type {HelperLink | null} */
    let link = null;
    try {
        link = await useHelper();
        await untilUnwatched();
        // Let go while this waited: the session draws through that helper, and its exit ends the session.
        if (givenUp.has(link)) return refuse(res, 502, 'helper', couldNot);
        // Ended while this waited: no watch is started for it (the check after the answer covers an
        // End that comes while the watch is on its way).
        if (current !== session || session.state().state === 'ended') return res.status(404).json(apiError('no such screen teacher session'));
        watching = await link.request('watch', { id: windowId, epoch: session.state().epoch, ...stripLook }, WATCH_WAIT_MS);
    } catch (err) {
        // A watch answered after its wait would leave the helper watching a window the session does not know.
        unwatchLate(link, session);
        if (/** @type {any} */ (err)?.kind === 'no-helper') return noHelper(res);
        return refuse(res, 502, 'helper', couldNot);
    } finally {
        replacingWindow = false;
    }
    if (!watching?.ok) return refuse(res, 409, 'window-gone', k('That window is no longer open. Pick it again from the list.'));
    if (session.state().state === 'ended') {
        // Ended while the helper looked for the window: it stops again, unless a session started since has it.
        unwatchLate(link, session);
        return res.status(404).json(apiError('no such screen teacher session'));
    }
    // Closed again before the answer came: the helper has already let it go.
    if (goneWhileReplacing) { goneWhileReplacing = false; return refuse(res, 409, 'window-gone', k('That window is no longer open. Pick it again from the list.')); }
    // A password field in it had the focus before the answer came: it goes on held.
    if (heldWhileReplacing) { heldWhileReplacing = false; session.held(true); }
    session.useWindow({ app: watching.app, title: watching.title, key: watching.key ?? null });
    res.json(session.state());
});

app.post('/api/live/sessions/:id/end', theSessionToEnd, (req, res) => {
    const session = /** @type {any} */ (req).liveSession;
    session.end('learner');
    res.json(seenBy(req, session.state()));
});

export const routes = app.takeRoutes();
