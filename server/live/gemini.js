// The Gemini Live engine: one session that hears the learner, sees one shared
// window and speaks, over a WebSocket this server holds.
//
// Protocol as Google's Live API pages state it (read 15 Dec 2026,
// aistudio.google.com/docs/live-api and /api-reference/live): the first
// message is `setup`; audio goes in as 16 kHz 16-bit PCM and pictures as JPEG
// frames (at most one a second) in `realtimeInput`; the voice comes back as
// 24 kHz PCM in `serverContent`; tool calls arrive in `toolCall` and are
// answered in `toolResponse`. One socket lasts about ten minutes: the engine
// says `goAway` before it ends, and a new socket carrying the newest
// `sessionResumption` handle continues the same session (handles stay valid
// for two hours). Audio with video stops after two minutes unless the context
// window is compressed, and every turn is billed for everything in the window,
// so the window is capped (`CONTEXT_CAP`). With no input for 120 seconds the
// engine closes the socket, so a paused session closes it first and resumes
// with the handle: nothing is billed while paused.
//
// The key goes in the `x-goog-api-key` header, never in the address, so no
// log line or error that prints the address carries it. The socket is opened
// through `safeWebSocket` (server/netSafety.js): the host is vetted and the
// connection pinned to the vetted address, as every other outbound call is.
//
// Events, in the engine-neutral vocabulary server/live/session.js reads:
//   { type: 'link', up, planned? }       the engine can (not) take input now; `planned` marks the
//                                        swap to a new socket the adapter makes itself (going
//                                        away, a new setup), which is no dropped link
//   { type: 'audio', data }              the teacher's voice, base64 24 kHz PCM
//   { type: 'said', text } / { type: 'heard', text }   transcript pieces
//   { type: 'interrupted' } / { type: 'turn' }
//   { type: 'tool', id, name, args } / { type: 'cancel', ids }
//   { type: 'usage', usage }             the engine's token counts, as given
//   { type: 'closed', error? }           the session is over; once. Its kind is
//                                        'permission' when the learner's yes is missing

import { modelRefusal } from '../modelPermission.js';
import { safeWebSocket } from '../netSafety.js';

export const GEMINI_LIVE_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
/** The address a saved Gemini key is bound to (server/aiConnections.js): only a key bound there goes to this socket. */
export const GEMINI_KEY_ORIGIN = 'https://generativelanguage.googleapis.com';
/** Google's model code for Gemini 4 Live, released 2 December 2026 with no
 *  shutdown date set; it is served only over this Live API WebSocket, not
 *  generateContent (https://ai.google.dev/gemini-api/docs/models and
 *  https://ai.google.dev/gemini-api/docs/deprecations). */
export const GEMINI_LIVE_MODEL = 'models/gemini-4-live';
/** Gemini Live 1, for a spoken talk (server/talk/): generally available since 16 December 2026 on the
 *  same socket and at the same prices, with what it still has cached at a twentieth. It takes no
 *  history at setup and forgets a session an hour after its last socket closed
 *  (https://ai.google.dev/gemini-api/docs/models/gemini-live-1, read 23 December 2026). */
export const GEMINI_TALK_MODEL = 'models/gemini-live-1';
/** The context window's cap. A turn is billed for the whole window; at one
 *  sharp frame a second (280 tokens) and speech (25 a second) the trigger is
 *  about 80 seconds of sound and pictures, the target about 40. The teacher's
 *  notes ride in its instructions, outside the window. */
export const CONTEXT_CAP = Object.freeze({ triggerTokens: 24000, targetTokens: 12000 });
/** The learner's audio held while a socket is replaced: three seconds. */
const HOLD_AUDIO_BYTES = 3 * 16000 * 2;
const SETUP_TIMEOUT_MS = 20000;
/** Kept of the time the engine leaves before it closes a link, to open the next one in. */
const GO_MARGIN_MS = 2000;
/** A turn's cost follows its end within a few milliseconds. */
const USAGE_WAIT_MS = 500;
/** How long a paused session keeps its resumption handle: under the two hours Google gives one. */
const HANDLE_TTL_MS = 110 * 60_000;
/** The same for a talk, whose engine keeps a session one hour. */
const TALK_HANDLE_TTL_MS = 55 * 60_000;

/**
 * @typedef {{ name: string, description: string, parameters: object }} ToolSpec
 * @typedef {{ triggerTokens: number, targetTokens: number, silenceMs?: number }} VoiceOnly
 *   A session with no pictures (server/talk/): its own context cap, and how long the learner may
 *   fall silent before the engine takes the turn as over.
 * @typedef {{ instructions: string, tools: readonly ToolSpec[], proactiveVideo: boolean, voiceOnly?: VoiceOnly }} EngineConfig
 * @typedef {Error & { kind?: string }} EngineError
 */

/** New standing instructions for a session already set up. @param {string} text */
const instructionsMessage = (text) => JSON.stringify({ contextUpdate: { systemInstruction: { parts: [{ text }] } } });

/**
 * The `setup` message for one connection.
 * @param {EngineConfig & { handle?: string }} c
 */
export function geminiSetup({ instructions, tools, proactiveVideo, voiceOnly, handle }) {
    const cap = voiceOnly ?? CONTEXT_CAP;
    return {
        setup: {
            model: voiceOnly ? GEMINI_TALK_MODEL : GEMINI_LIVE_MODEL,
            generationConfig: {
                responseModalities: ['AUDIO'],
                // Small interface text needs the sharp setting (280 tokens a
                // frame against 70).
                ...(voiceOnly ? {} : { mediaResolution: 'MEDIA_RESOLUTION_HIGH' }),
            },
            systemInstruction: { parts: [{ text: instructions }] },
            // Non-blocking: the teacher keeps talking while a mark is drawn.
            // No thinking level is set: tool-answer scheduling works only
            // without one or at MINIMAL.
            tools: [{ functionDeclarations: tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters, behavior: 'NON_BLOCKING' })) }],
            // Voice only: silence is not part of a turn, so it is neither remembered nor billed again,
            // and the learner gets time to think in the middle of a sentence.
            realtimeInputConfig: voiceOnly
                ? {
                    turnCoverage: 'TURN_INCLUDES_ONLY_ACTIVITY',
                    automaticActivityDetection: {
                        endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
                        ...(voiceOnly.silenceMs ? { silenceDurationMs: voiceOnly.silenceMs } : {}),
                    },
                }
                : { turnCoverage: 'TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO' },
            proactivity: voiceOnly ? { proactiveAudio: true } : { proactiveAudio: true, proactiveVideo: !!proactiveVideo },
            contextWindowCompression: {
                triggerTokens: String(cap.triggerTokens),
                slidingWindow: { targetTokens: String(cap.targetTokens) },
            },
            sessionResumption: handle ? { handle } : {},
            inputAudioTranscription: {},
            outputAudioTranscription: {},
        },
    };
}

/**
 * What an engine's refusal is about, from its close code and reason.
 * @param {number} code
 * @param {string} reason
 */
export function closeKind(code, reason) {
    const r = String(reason || '');
    if (/api[ _-]?key|unauthenticated|permission[ _]denied|API_KEY_INVALID/i.test(r)) return 'key';
    if (/quota|RESOURCE_EXHAUSTED|rate limit|billing/i.test(r)) return 'quota';
    if (/not found|not supported|INVALID_ARGUMENT|invalid argument|unknown name/i.test(r)) return 'refused';
    return 'dropped';
}

/**
 * @param {string} kind
 * @param {string} message
 * @param {string} key
 * @returns {EngineError}
 */
function engineError(kind, message, key) {
    const text = String(message || kind).split(key).join('[key]').slice(0, 300);
    return Object.assign(new Error(text), { kind });
}

/** Text of one socket message, or '' when it is not text. @param {unknown} data */
function textOf(data) {
    if (typeof data === 'string') return data;
    if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
    if (ArrayBuffer.isView(data)) return new TextDecoder().decode(/** @type {ArrayBufferView} */ (data));
    return '';
}

/**
 * One Gemini Live session.
 * @param {{
 *   key: string,
 *   onEvent: (e: any) => void,
 *   open?: (url: string, init: { headers: Record<string, string> }) => any,
 *   retryDelaysMs?: number[],
 *   now?: () => number,
 * }} opts
 */
export function geminiEngine({ key, onEvent, open = safeWebSocket, retryDelaysMs = [500, 1500, 4000], now = Date.now }) {
    /** @type {EngineConfig} */
    let config = { instructions: '', tools: [], proactiveVideo: true };
    let handle = '';
    /** @type {any} */
    let ws = null;
    let ready = false;
    let everReady = false;
    /** A resume that starts a new session, not yet up: nothing is lost by trying again. */
    let afresh = false;
    /** @type {'open' | 'paused' | 'closed'} */
    let wanted = 'open';
    let attempts = 0;
    let closedSaid = false;
    /** Each connect() takes a number; one that a newer connect, a pause or a close overtook drops its socket. */
    let connectGen = 0;
    let pausedAt = 0;
    /** Audio waiting for the link, each message with the PCM bytes it carries. @type {{ msg: string, bytes: number }[]} */
    let heldAudio = [];
    let heldAudioBytes = 0;
    /** The instructions the engine was last given (in a setup or an update): a change made while a setup
     *  was being answered is sent once it is. */
    let givenInstructions = '';
    /** @type {string | null} */
    let heldFrame = null;
    /** @type {string[]} */
    let heldAnswers = [];
    /** @type {{ resolve: () => void, reject: (e: Error) => void } | null} */
    let starting = null;
    /** @type {NodeJS.Timeout | null} */
    let setupTimer = null;
    /** The model is giving an answer; and a change of link that waits for its end. */
    let answering = false;
    /** @type {NodeJS.Timeout | null} */
    let replaceTimer = null;
    /** The moment the link must have changed by, and whether only the last answer's usage is waited for. */
    let replaceBy = 0, usageAwaited = false;

    const emit = (/** @type {any} */ e) => { try { onEvent(e); } catch (err) { console.error('[live] event handler failed:', /** @type {Error} */ (err)?.message); } };
    const linkDown = (planned = false) => { clearReplace(); answering = false; if (ready) { ready = false; emit(planned ? { type: 'link', up: false, planned: true } : { type: 'link', up: false }); } };
    const clearSetupTimer = () => { if (setupTimer) { clearTimeout(setupTimer); setupTimer = null; } };

    /** @param {EngineError} [error] */
    function sayClosed(error) {
        if (closedSaid) return;
        closedSaid = true;
        wanted = 'closed';
        clearSetupTimer();
        heldAudio = []; heldFrame = null; heldAnswers = [];
        if (starting) { const s = starting; starting = null; s.reject(error || engineError('dropped', 'closed before it was ready', key)); }
        emit(error ? { type: 'closed', error: { kind: error.kind, message: error.message } } : { type: 'closed' });
    }

    /** The learner's yes, asked before every message: their voice and picture go to Google. */
    const refusedNow = () => modelRefusal({ provider: 'gemini', baseUrl: GEMINI_LIVE_URL });

    /** The yes is missing or was taken back: the session ends, and nothing more leaves. @param {string} sentence */
    function endRefused(sentence) {
        const old = ws;
        ws = null;
        connectGen++;
        linkDown();
        sayClosed(engineError('permission', sentence, key));
        try { old?.close(1000, 'ended'); } catch { }
    }

    /** True when `text` needs no second try: sent, or never to be sent. @param {string} text */
    function sendNow(text) {
        if (wanted === 'closed') return true;
        const sentence = refusedNow();
        if (sentence) { endRefused(sentence); return true; }
        try { ws.send(text); return true; } catch { return false; }
    }

    function flushHeld() {
        for (const a of heldAnswers) sendNow(a);
        for (const a of heldAudio) sendNow(a.msg);
        if (heldFrame) sendNow(heldFrame);
        heldAudio = []; heldAudioBytes = 0; heldFrame = null; heldAnswers = [];
    }

    async function connect() {
        const sentence = refusedNow();
        if (sentence) return endRefused(sentence);
        const gen = ++connectGen;
        let sock;
        try {
            sock = await open(GEMINI_LIVE_URL, { headers: { 'x-goog-api-key': key } });
        } catch (err) {
            if (wanted !== 'open' || gen !== connectGen) return;
            const e = engineError('unreachable', /** @type {Error} */ (err)?.message || 'could not reach the engine', key);
            if (!everReady) return sayClosed(e);
            return retryOr(e);
        }
        // A newer connect (a reconnect, a change of setup), a pause or a close took over while this one opened:
        // two sockets would be two sessions billed on the key.
        if (wanted !== 'open' || gen !== connectGen) { try { sock.close(1000); } catch { } return; }
        ws = sock;
        ready = false;
        try { sock.binaryType = 'arraybuffer'; } catch { }
        const sendSetup = () => {
            if (sock !== ws) return;
            givenInstructions = config.instructions;
            sendNow(JSON.stringify(geminiSetup({ ...config, handle })));
        };
        // A socket can be open already by the time `open` resolves.
        if (sock.readyState === 1) sendSetup();
        else sock.addEventListener('open', sendSetup);
        sock.addEventListener('message', (/** @type {{ data: unknown }} */ e) => { if (sock === ws) onMessage(textOf(e.data)); });
        sock.addEventListener('close', (/** @type {{ code: number, reason: string }} */ e) => { if (sock === ws) onClose(e?.code ?? 1006, e?.reason ?? ''); });
        sock.addEventListener('error', () => { /* a close follows */ });
        clearSetupTimer();
        setupTimer = setTimeout(() => {
            setupTimer = null;
            if (sock !== ws || ready) return;
            ws = null;
            try { sock.close(1000); } catch { }
            const e = engineError('dropped', 'the engine did not finish setting up', key);
            if (!everReady) sayClosed(e); else retryOr(e);
        }, SETUP_TIMEOUT_MS);
        setupTimer.unref?.();
    }

    /** @param {EngineError} error */
    function retryOr(error) {
        if (wanted !== 'open') return;
        if ((!handle && !afresh) || attempts >= retryDelaysMs.length) return sayClosed(error);
        const delay = retryDelaysMs[attempts++];
        if (!delay) { connect(); return; }
        setTimeout(() => { if (wanted === 'open' && !ws) connect(); }, delay).unref?.();
    }

    /** @param {string} raw */
    function onMessage(raw) {
        if (!raw) return;
        let m;
        try { m = JSON.parse(raw); } catch { return; }
        if (m.setupComplete) {
            clearSetupTimer();
            ready = true;
            everReady = true;
            afresh = false;
            attempts = 0;
            // Instructions changed after the setup went out (a new level, a note) are not in it.
            if (config.instructions !== givenInstructions) sendNow(instructionsMessage(config.instructions));
            if (wanted === 'closed') return;
            emit({ type: 'link', up: true });
            flushHeld();
            if (starting) { const s = starting; starting = null; s.resolve(); }
        }
        const sc = m.serverContent;
        if (sc) {
            if (sc.modelTurn) answering = true;
            for (const part of sc.modelTurn?.parts || []) {
                const d = part.inlineData;
                if (d?.data && String(d.mimeType || '').startsWith('audio/pcm')) emit({ type: 'audio', data: d.data });
            }
            if (sc.inputTranscription?.text) emit({ type: 'heard', text: sc.inputTranscription.text });
            if (sc.outputTranscription?.text) emit({ type: 'said', text: sc.outputTranscription.text });
            if (sc.interrupted) emit({ type: 'interrupted' });
            if (sc.turnComplete) emit({ type: 'turn' });
            if (sc.turnComplete || sc.interrupted) answering = false;
        }
        const voice = String(m.voiceActivity?.type ?? '');
        if (voice.endsWith('_START') || voice.endsWith('_END')) emit({ type: 'voice', on: voice.endsWith('_START') });
        for (const c of m.toolCall?.functionCalls || []) {
            emit({ type: 'tool', id: String(c.id ?? ''), name: String(c.name ?? ''), args: c.args ?? {} });
        }
        if (Array.isArray(m.toolCallCancellation?.ids)) emit({ type: 'cancel', ids: m.toolCallCancellation.ids.map(String) });
        const r = m.sessionResumptionUpdate;
        if (r?.resumable && r.newHandle) handle = String(r.newHandle);
        if (m.usageMetadata) emit({ type: 'usage', usage: m.usageMetadata });
        // The answer a change of link waited for is over; what it cost may come in a message of its own.
        if (replaceTimer && !answering) {
            if (m.usageMetadata) replace();
            // Once: what is said meanwhile does not put the change off again.
            else if (sc && !usageAwaited) { replaceIn(Math.min(USAGE_WAIT_MS, Math.max(0, replaceBy - Date.now()))); usageAwaited = true; }
        } else if (usageAwaited && answering) replaceIn(Math.max(0, replaceBy - Date.now()));
        if (m.goAway) replaceSoon(m.goAway.timeLeft);
    }

    /** @param {number} code @param {string} reason */
    function onClose(code, reason) {
        ws = null;
        clearSetupTimer();
        linkDown();
        if (wanted === 'closed') return sayClosed();
        if (wanted === 'paused') return;
        const kind = closeKind(code, reason);
        const error = engineError(kind, reason || `the engine closed the connection (${code})`, key);
        // A refusal (key, quota, a setup it does not take) is said, never
        // retried; so is any failure before the session was ever ready.
        if (!everReady || kind !== 'dropped') return sayClosed(error);
        retryOr(error);
    }

    /** The engine is about to close this link. In a talk, an answer being given is let finish first, as far as
     *  the time it leaves allows: cut off, the rest of it never comes. @param {unknown} timeLeft such as "9.5s" */
    function replaceSoon(timeLeft) {
        const left = parseFloat(String(timeLeft ?? '')) * 1000 - GO_MARGIN_MS;
        if (!config.voiceOnly || !answering || !(left > 0)) return replace();
        if (replaceTimer) return;
        replaceBy = Date.now() + Math.min(left, 30_000);
        replaceIn(replaceBy - Date.now());
    }
    const clearReplace = () => { if (replaceTimer) { clearTimeout(replaceTimer); replaceTimer = null; } usageAwaited = false; };
    /** @param {number} ms */
    const replaceIn = (ms) => { clearReplace(); replaceTimer = setTimeout(replace, ms); replaceTimer.unref?.(); };

    /** Close this socket and open the next with the newest handle. */
    function replace() {
        clearReplace();
        if (wanted !== 'open') return;
        const old = ws;
        ws = null;
        linkDown(true);
        clearSetupTimer();
        try { old?.close(1000, 'resuming'); } catch { }
        connect();
    }

    return {
        /** Open the session; resolves once the engine is ready. @param {EngineConfig} c */
        start(c) {
            config = { ...c };
            wanted = 'open';
            return new Promise((resolve, reject) => {
                starting = { resolve, reject };
                connect();
            });
        },
        /** @param {Buffer} pcm 16 kHz mono 16-bit little-endian */
        audio(pcm) {
            if (wanted !== 'open') return;
            const msg = JSON.stringify({ realtimeInput: { audio: { data: pcm.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } });
            if (ready && sendNow(msg)) return;
            heldAudio.push({ msg, bytes: pcm.length });
            heldAudioBytes += pcm.length;
            while (heldAudioBytes > HOLD_AUDIO_BYTES && heldAudio.length > 1) {
                heldAudioBytes -= heldAudio.shift()?.bytes ?? 0;
            }
        },
        /** Words from the app to the engine, taken as the learner's turn: it answers them aloud. @param {string} text */
        prompt(text) {
            if (wanted !== 'open') return;
            const msg = JSON.stringify({ realtimeInput: { text } });
            if (ready && sendNow(msg)) return;
            heldAnswers.push(msg);
        },
        /** Something for the engine to know, not to answer: it breaks into nothing. @param {string} text */
        note(text) {
            if (wanted !== 'open') return;
            const msg = JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: false } });
            if (ready && sendNow(msg)) return;
            heldAnswers.push(msg);
        },
        /** @param {Buffer} jpeg */
        frame(jpeg) {
            if (wanted !== 'open') return;
            const msg = JSON.stringify({ realtimeInput: { video: { data: jpeg.toString('base64'), mimeType: 'image/jpeg' } } });
            if (ready && sendNow(msg)) return;
            heldFrame = msg;
        },
        /** The microphone muted: audio waiting for the link to come back is never sent. */
        dropAudio() { heldAudio = []; heldAudioBytes = 0; },
        /** Pictures held back: the one waiting for the link to come back is never sent. */
        dropFrame() { heldFrame = null; },
        /**
         * @param {string} id @param {string} name @param {Record<string, unknown>} response
         * @param {'INTERRUPT' | 'WHEN_IDLE' | 'SILENT'} [scheduling]
         */
        answer(id, name, response, scheduling) {
            if (wanted === 'closed') return;
            const msg = JSON.stringify({ toolResponse: { functionResponses: [{ id, name, response: scheduling ? { ...response, scheduling } : response }] } });
            if (ready && sendNow(msg)) return;
            heldAnswers.push(msg);
        },
        /** New standing instructions for the rest of the session. @param {string} instructions */
        instruct(instructions) {
            config = { ...config, instructions };
            if (ready && sendNow(instructionsMessage(instructions))) givenInstructions = instructions;
        },
        /** A change the engine takes only at setup: reconnect with the handle. @param {Partial<EngineConfig>} c */
        reconfigure(c) {
            config = { ...config, ...c };
            if (wanted === 'open') replace();
        },
        pause() {
            if (wanted !== 'open') return;
            wanted = 'paused';
            connectGen++;
            pausedAt = now();
            heldAudio = []; heldAudioBytes = 0; heldFrame = null;
            const old = ws;
            ws = null;
            clearSetupTimer();
            linkDown();
            try { old?.close(1000, 'paused'); } catch { }
        },
        resume() {
            if (wanted !== 'paused') return;
            wanted = 'open';
            attempts = 0;
            // A handle lasts two hours (one in a talk): after a longer pause a new session starts, with the notes in its
            // instructions, and answers to the old session's calls would name calls it never made.
            // The same holds for a pause before the engine gave any handle: the resume starts afresh.
            if (now() - pausedAt > (config.voiceOnly ? TALK_HANDLE_TTL_MS : HANDLE_TTL_MS)) handle = '';
            afresh = !handle;
            if (afresh) heldAnswers = [];
            connect();
        },
        close() {
            if (wanted === 'closed') return;
            const was = wanted;
            wanted = 'closed';
            connectGen++;
            if (ws && was !== 'paused') {
                try { ws.close(1000, 'ended'); } catch { sayClosed(); }
            } else {
                ws = null;
                linkDown();
                sayClosed();
            }
        },
    };
}
