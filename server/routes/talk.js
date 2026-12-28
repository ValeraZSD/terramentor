// Talking with the tutor about one topic (Labs): one talk at a time, run
// through this server, which holds the engine socket, the key and the clock.
//
//   GET  /api/talk                     the switch, whether a key is saved, the limit, whether a talk runs
//   POST /api/talk                     start one ({ nodeId | feedItemId, conversationId?, page? })
//   GET  /api/talk/:id/events          the page's event stream (SSE); the tutor speaks once it is open
//   POST /api/talk/:id/audio?e=        16 kHz 16-bit mono PCM, raw bytes
//   POST /api/talk/:id/say             a turn typed instead of said ({ text })
//   POST /api/talk/:id/page            the learner moved ({ page }: ids, as the typed assistant sends them)
//   POST /api/talk/:id/stop            the tutor falls silent, the talk goes on
//   POST /api/talk/:id/pause | resume | end
//   POST /api/talk/end                 ends the running talk, from any page ({ talk }: only the one a `busy` answer named)
//
// The id is told only to the page that started the talk: who has it can listen
// to the talk and start its microphone again. Another page or device can only
// see that one runs, and end it.
//
// `e` is the epoch the sound was captured in: a pause starts a new one, and
// sound from before it is refused with 409 `stale`.
//
// What is said becomes messages of an assistant conversation as it is said
// (server/talk/store.js), and an ended talk leaves a row of numbers in
// `live_sessions` with mode `talk`. No sound is ever written to disk. Nothing
// here writes evidence, mastery or a topic's status: a talk is practice.

import express from 'express';
import db from '../database.js';
import { routeTable } from './routeTable.js';
import { startSseResponse } from './taskStream.js';
import { apiError, k, keyed } from '../clientError.js';
import { getSetting } from '../settingsStore.js';
import { savedKeyOf } from '../aiConnections.js';
import { settingRefused } from '../extension.js';
import { logActivity } from '../activityLog.js';
import { searchDocuments } from '../ai.js';
import { passageTitle } from '../libraryReads.js';
import { promptTitle } from '../citations.js';
import { lessonSourcesFor } from '../lessonSources.js';
import { languagePiece, nodeContext } from '../promptContext.js';
import { GEMINI_KEY_ORIGIN, geminiEngine } from '../live/gemini.js';
import { recordLiveSession } from '../live/history.js';
import { LIVE_1_PRICE } from '../live/price.js';
import * as tasks from '../tasks.js';
import { sayWhenRunning, sayWhichConversation, voiceInUseBeside } from '../live/inUse.js';
import { createTalkSession } from '../talk/session.js';
import { createTalkStore, earlierTurns } from '../talk/store.js';
import { createReach } from '../talk/reach.js';
import { learnerTimeZone } from '../studyDay.js';

const app = routeTable('talk');

const TICK_MS = 5000;
const AUDIO_LIMIT = '64kb';
/** The longest typed turn: it is answered aloud, and every later turn reads it again. */
const SAY_MAX = 2000;
/** Passages one search brings back. */
const FOUND = 3;
/** About 25 minutes of talk: a sitting ends by itself before it, and one left running does not go far. */
export const DEFAULT_LIMIT_USD = 1;

/** @type {(key: string) => (onEvent: (e: any) => void) => any} */
const realEngine = (key) => (onEvent) => geminiEngine({ key, onEvent });
let engineFor = realEngine;
/** Tests swap the engine for a stand-in; `null` puts the real one back. */
export function setTalkEngineForTest(/** @type {typeof realEngine | null} */ fn) { engineFor = fn || realEngine; }

/** @typedef {ReturnType<typeof createTalkSession>} TalkSession */
/** @type {{ n: number, session: TalkSession, nodeId: number, title: string, conversationId: () => number | null } | null} */
let current = null;
/** How many talks that ended are remembered. */
const ENDED_KEPT = 8;
/** What End answers for the talks that ended last, by id: a page that did not hear its talk end asks later, and another may have run since. @type {Map<string, Record<string, unknown>>} */
const ended = new Map();
/** A start on its way; another meanwhile is refused, as with one running. One that was called off is
 *  nobody's any more: it reaches no engine, or lets go of the one it has.
 *  @type {{ off: boolean, n: number, conversationId: number | null } | null} */
let starting = null;
/** Counts the starts: names a talk to a page that may end it, and lets it do nothing else. */
let starts = 0;
function callOff() {
    if (!starting) return;
    starting.off = true;
    starting = null;
}
sayWhenRunning('talk', () => current !== null || starting !== null);
sayWhichConversation(() => (current ? current.conversationId() : starting?.conversationId ?? null));
/** @type {ReturnType<typeof setInterval> | null} */
let ticker = null;

const aiOn = () => getSetting('ai_enabled', 'true') === 'true';
const talkOn = () => aiOn() && getSetting('labs_talk', 'off') === 'on' && !settingRefused('labs_talk');
const geminiKey = () => savedKeyOf('gemini', GEMINI_KEY_ORIGIN);
const limitUsd = () => { const n = Number(getSetting('labs_talk_limit', String(DEFAULT_LIMIT_USD))); return n > 0 ? n : DEFAULT_LIMIT_USD; };

/** Ends the running talk while the database is still open, when the server stops. */
export function endTalk(/** @type {string} */ reason = 'shutdown') {
    try { current?.session.end(reason); } catch (err) { console.error('[talk] the talk did not end cleanly:', /** @type {Error} */ (err)?.message); }
}

/** @param {import('express').Response} res @param {number} status @param {string} reason @param {string} key */
const refuse = (res, status, reason, key) => res.status(status).json({ ...keyed(key), reason });
const refuseBusy = (/** @type {import('express').Response} */ res) => res.status(409).json({
    ...keyed(k('A talk is running in another window or on another device.')), reason: 'busy', talk: current?.n ?? starting?.n ?? null,
});
const refuseOff = (/** @type {import('express').Response} */ res) => refuse(res, 409, 'labs-off',
    aiOn() ? k('Turn on Talk with the tutor in Settings, under AI & Models, first.') : k('AI features are disabled'));

const shown = () => current && {
    ...current.session.state(), nodeId: current.nodeId, title: current.title, conversationId: current.conversationId(),
};

app.get('/api/talk', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({
        on: talkOn(),
        refused: settingRefused('labs_talk'),
        ready: Boolean(geminiKey()),
        model: LIVE_1_PRICE.model,
        limitUsd: limitUsd(),
        running: current !== null,
    });
});

/** The passages the tutor starts with: the topic's own pages first, as its lesson was written from. @param {number} nodeId @param {string} title */
async function firstPassages(nodeId, title) {
    // Linked pages are left alone: pressing Talk opens no web page.
    const { passages } = await lessonSourcesFor(nodeId, { topicTitle: title, links: false });
    return passages.map((/** @type {any} */ p) => ({
        title: promptTitle(passageTitle({ document_id: p.documentId, chunk_index: p.chunkIndex, doc_title: p.title })),
        content: p.content,
    }));
}

app.post('/api/talk', async (req, res) => {
    // In the feed the card in view stands in for the topic, as it does for the assistant.
    const feedItemId = req.body?.feedItemId ?? null;
    if (feedItemId !== null && !Number.isSafeInteger(feedItemId)) return res.status(400).json(apiError('expected a feed item'));
    const nodeId = feedItemId === null ? req.body?.nodeId
        : /** @type {{ node_id: number | null } | undefined} */ (db.prepare('SELECT node_id FROM feed_items WHERE id = ?').get(feedItemId))?.node_id;
    if (!Number.isSafeInteger(nodeId)) return res.status(400).json(apiError('expected the topic to talk about'));
    const wanted = req.body?.conversationId ?? null;
    if (wanted !== null && !Number.isSafeInteger(wanted)) return res.status(400).json(apiError('expected a conversation'));
    if (!talkOn()) return refuseOff(res);
    const key = geminiKey();
    if (!key) return refuse(res, 409, 'no-key', k('Talking runs on Google\'s Gemini Live and needs a Gemini key on a paid plan. Add one in Settings, under AI & Models.'));
    const node = /** @type {{ id: number, title: string, project_id: number } | undefined} */ (
        db.prepare('SELECT id, title, project_id FROM live_nodes nodes WHERE id = ?').get(nodeId));
    if (!node) return res.status(404).json(apiError('no such topic'));
    if (current || starting) return refuseBusy(res);
    if (voiceInUseBeside('talk')) return refuse(res, 409, 'teacher', k('The screen teacher is running. End it first.'));
    // Its answer would land between the spoken turns, and the talk would not know of it.
    if (wanted !== null && tasks.findActive({ kind: 'today_chat' })?.publicMeta?.conversationId === wanted) {
        return refuse(res, 409, 'answering', k('The assistant is still answering in this conversation. Stop it first.'));
    }
    const start = { off: false, n: ++starts, conversationId: wanted };
    // Ended from another page, for a talk of its own.
    const busy = () => refuseBusy(res);
    starting = start;
    // Cancel, or the page gone: nobody waits for this talk.
    res.on('close', () => {
        if (res.writableFinished || start.off) return;
        if (starting === start) callOff();
        session?.end('page-gone');
    });
    const startedAt = Date.now();
    /** @type {TalkSession | null} */
    let session = null;
    /** The page has its id, so it can ask how it ended. */
    let told = false;
    try {
        const earlier = wanted === null ? [] : earlierTurns(wanted);
        if (earlier === null) return res.status(404).json(apiError('no such conversation'));
        const passages = await firstPassages(node.id, node.title);
        if (start.off) return busy();
        // Reading the files can take a while: switched off meanwhile, nothing is sent.
        if (!talkOn()) return refuseOff(res);
        const store = createTalkStore({ nodeId: node.id, conversationId: wanted, title: node.title });
        const reach = createReach({
            nodeId: node.id, projectId: node.project_id, page: req.body?.page, conversationId: store.conversationId,
            acceptLanguage: String(req.headers['accept-language'] ?? ''), zone: learnerTimeZone(),
        });
        const made = createTalkSession({
            startEngine: engineFor(key),
            reach,
            topic: {
                title: node.title,
                context: nodeContext(node.id, { call: 'talk.start', lessons: true }).text,
                language: languagePiece(node.id).text,
            },
            passages,
            earlier,
            find: async (query) => (await searchDocuments(query, node.id, node.project_id, FOUND, { projectWide: true }))
                .map((/** @type {any} */ c) => ({ title: promptTitle(passageTitle(c)), content: c.content })),
            limitUsd: limitUsd(),
            onTurn: (turn, all) => store.keep(turn, all),
            forgotten: store.gone,
            onEnd: (summary) => {
                if (told) {
                    ended.set(made.id, { ...made.state(), nodeId: node.id, title: node.title, conversationId: store.conversationId(), lost: made.unsaved() });
                    for (const id of ended.keys()) { if (ended.size <= ENDED_KEPT) break; ended.delete(id); }
                }
                if (current?.session === made) current = null;
                if (!current && ticker) { clearInterval(ticker); ticker = null; }
                store.tell();
                const endedAt = Date.now();
                const c = /** @type {any} */ (summary.counts);
                try {
                    if (Number(summary.liveMs) > 0 || Number(summary.usd) > 0) recordLiveSession({ startedAt, endedAt, summary, price: LIVE_1_PRICE });
                } catch (err) { console.error('[talk] the talk was not recorded:', /** @type {Error} */ (err)?.message); }
                logActivity({
                    area: 'talk', event: 'session.end', ms: endedAt - startedAt,
                    detail: `talked ${(Number(summary.liveMs) / 60000).toFixed(1)} min, learner spoke ${c.spoke}, ${c.replies} replies, ${c.interrupted} interrupted, ${c.searches} searches, ${c.prepared} changes prepared, ${c.reconnects} reconnects, USD ${Number(summary.usd).toFixed(3)}, ended: ${summary.why}`,
                });
            },
        });
        session = made;
        current = { n: start.n, session: made, nodeId: node.id, title: node.title, conversationId: store.conversationId };
        if (!ticker) {
            ticker = setInterval(() => { if (!talkOn()) endTalk('labs-off'); else current?.session.tick(); }, TICK_MS);
            ticker.unref?.();
        }
        await made.start();
    } catch (err) {
        session?.end('engine-error');
        if (start.off) return busy();
        const kind = /** @type {any} */ (err)?.kind;
        // The page hears only the kind; the log keeps the engine's own words (the adapter strips the key).
        console.warn(`[talk] could not start (${kind || 'error'}): ${String(/** @type {any} */ (err)?.message || err).slice(0, 300)}`);
        if (!talkOn()) return refuseOff(res);
        if (kind === 'key') return refuse(res, 502, 'key', k('Gemini refused the key. Check it in Settings, under AI & Models.'));
        if (kind === 'quota') return refuse(res, 502, 'quota', k('The Gemini key has run out of quota or credit. Wait a minute and try again, or add credit to it in Google AI Studio.'));
        return refuse(res, 502, 'engine', k('Could not reach the tutor\'s voice. Try again in a moment.'));
    } finally {
        if (starting === start) starting = null;
    }
    if (!talkOn()) { session.end('labs-off'); return refuseOff(res); }
    if (start.off) return busy();
    if (current?.session !== session) return refuse(res, 502, 'engine', k('Could not reach the tutor\'s voice. Try again in a moment.'));
    told = true;
    res.json(shown());
});

app.post('/api/talk/end', (req, res) => {
    // Another talk may have begun since the page was told of the one it wants to end.
    const named = req.body?.talk;
    if (named !== undefined && named !== (current?.n ?? starting?.n)) return res.json({ ok: true });
    callOff();
    current?.session.end('elsewhere');
    res.json({ ok: true });
});

/** The talk named in the path, if it is the one running. */
const theTalk = (/** @type {any} */ req, /** @type {any} */ res, /** @type {any} */ next) => {
    if (!current || current.session.id !== req.params.id) return res.status(404).json(apiError('no such talk'));
    req.talk = current.session;
    next();
};

app.get('/api/talk/:id/events', theTalk, (req, res) => {
    const session = /** @type {TalkSession} */ (/** @type {any} */ (req).talk);
    const talk = current;
    const { write, end, stopKeepAlive } = startSseResponse(req, res);
    let detach = () => { };
    detach = session.attach((e) => {
        // The conversation may have been made while the page heard nothing.
        write(e.type === 'state' ? { ...e, conversationId: talk?.conversationId() ?? null } : e);
        if (e.type === 'ended') { detach(); end(); }
    });
    res.on('close', () => { stopKeepAlive(); detach(); });
    session.open();
});

/** How much of the tutor's voice the page has played, in ms, as it says with each thing it sends. @param {unknown} v */
const msOf = (v) => (/^\d{1,9}$/.test(String(v ?? '')) ? Number(v) : null);
const heardIn = (/** @type {any} */ req, /** @type {unknown} */ v) => req.talk.heardTo(msOf(v));

const rawAudio = express.raw({ type: 'application/octet-stream', limit: AUDIO_LIMIT });
app.post('/api/talk/:id/audio', theTalk, rawAudio, (req, res) => {
    const body = req.body;
    const e = typeof req.query.e === 'string' && /^\d{1,9}$/.test(req.query.e) ? Number(req.query.e) : null;
    if (e === null) return res.status(400).json(apiError('expected the epoch the audio was captured in'));
    if (!Buffer.isBuffer(body) || !body.length || body.length % 2) return res.status(400).json(apiError('expected 16-bit PCM audio'));
    if (!(/** @type {any} */ (req).talk.audio(body, e))) return res.status(409).json({ ...apiError('captured before the talk last paused'), reason: 'stale' });
    heardIn(req, req.query.h);
    res.status(204).end();
});

app.post('/api/talk/:id/say', theTalk, (req, res) => {
    const text = req.body?.text;
    if (typeof text !== 'string' || !text.trim()) return res.status(400).json(apiError('expected the words to say'));
    if (text.length > SAY_MAX) return refuse(res, 413, 'long', k('That is too long to say in one turn. Shorten it, or ask it in the chat after the talk.'));
    heardIn(req, req.body.heard);
    if (!(/** @type {any} */ (req).talk.say(text))) return refuse(res, 409, 'not-live', k('The talk is paused. Resume it first.'));
    // A body, not a 204: the page reads this answer as JSON.
    res.json({ ok: true });
});

// A page that says nothing usable is only a page the tutor cannot name.
app.post('/api/talk/:id/page', theTalk, (req, res) => {
    /** @type {any} */ (req).talk.page(req.body?.page);
    res.json({ ok: true });
});

app.post('/api/talk/:id/stop', theTalk, (req, res) => {
    heardIn(req, req.body?.heard);
    /** @type {any} */ (req).talk.hush();
    res.status(204).end();
});

for (const what of /** @type {const} */ (['pause', 'resume'])) {
    app.post(`/api/talk/:id/${what}`, theTalk, (req, res) => {
        // Switched off during the pause: a resume would send the topic again before the ticker looks.
        if (what === 'resume' && !talkOn()) { endTalk('labs-off'); return refuseOff(res); }
        heardIn(req, req.body?.heard);
        /** @type {any} */ (req).talk[what]('learner');
        res.json(shown());
    });
}

// Also for a talk that is over: it says which words the library did not take.
app.post('/api/talk/:id/end', (req, res) => {
    if (current?.session.id === req.params.id) { current.session.heardTo(msOf(req.body?.heard)); current.session.end('learner'); }
    const answer = ended.get(req.params.id);
    if (!answer) return res.status(404).json(apiError('no such talk'));
    res.json(answer);
});

export const routes = app.takeRoutes();
