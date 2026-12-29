// One live teaching session: the engine on one side, the learner's page on
// the other, and what the app itself observes in between.
//
// The page sends the microphone and frames of one shared window; the session
// passes them to the engine (at most one changed frame a second; a close-up
// the teacher asks for goes at once; a picture from before a pause is never
// sent after it) and passes the engine's voice, words and marks back to every
// page watching. Each pause (and a resume while live) starts a new `epoch`: the page names the epoch its
// audio or picture was captured in, and anything from an earlier one (an
// upload still on its way when the learner paused) is refused. What the app
// owns here, whatever engine runs:
//   - help is counted from what the app saw happen (a mark drawn on a page
//     that was watching, a turn the teacher spoke), never from the model's
//     account of itself;
//   - live time is counted here, while the engine link is up, so a meter can
//     trust it;
//   - nothing runs on the learner's key unattended: a session whose page has
//     been gone past `orphanMs` ends, one with no change on screen and
//     nothing heard for `idleMs` pauses, and so does one with nothing heard
//     for `unheardMs` however much the window moves (a playing video, a
//     clock); "heard" is any words the engine transcribed from the
//     microphone, so speech it picks up from speakers counts too; a paused
//     engine holds no socket;
//   - the teacher's notes are kept in its standing instructions, so they
//     outlive the engine's capped context window.
//
// `tick()` runs those checks; the route calls it every few seconds.
//
// In window mode (the desktop app on Windows, server/live/helper.js) the
// pictures come from the helper that watches one window, not from a page, and
// marks are drawn on that window itself (`surface`): no page needs to watch
// for a mark to show, each mark is placed on the picture the teacher last saw
// and answered with the control it landed on, and only a mark drawn counts as
// help. The strip beside the window can pause, resume, mute and end the
// session (`press`), a password field with the focus holds the pictures
// (`held`), and a window closed pauses the session until another is picked
// (`windowGone`, `useWindow`). A muted microphone reaches nobody, in either
// mode.
//
// A mark the teacher describes in words is looked for in the newest picture by
// a second model (`finder`, server/live/locate.js) and drawn where it is; a
// thing not there gets no mark, and the teacher is told. The teacher can end
// the session itself (`closing`): it closes once its goodbye has been heard,
// and stays open when the learner speaks first. What everything costs counts
// towards the session's limit (`limitUsd`), where it pauses until the learner
// allows as much again with Resume.

import { randomBytes } from 'node:crypto';
import { LIVE_TOOLS, describeMark, hasPlace, placeMark, readToolCall } from './tools.js';
import { proactiveVideoFor, teacherInstructions } from './instructions.js';
import { addFinderUsage, addUsage, emptyUsage, takeBack } from './price.js';

/** At most one changed frame a second reaches the engine (its documented rate for video). */
const FRAME_GAP_MS = 1000;
const MAX_NOTES = 40;
/** Things looked for at once: past it the teacher waits for the answers it asked for. */
const MAX_LOOKING = 4;
/** The teacher's voice: 24 kHz, 16-bit. */
const VOICE_BYTES_PER_MS = 48;
/** From the last of a goodbye sent to the last of it heard: the way to the page and its buffer. */
const HEARD_LAG_MS = 600;
/** How long an end asked for with nothing said waits for the goodbye that may follow. */
const GOODBYE_WAIT_MS = 3000;
/** Words written down this soon after the end was asked for are the ones it answers. */
const LATE_WORDS_MS = 1500;
/** What the teacher is told of one asked for past the limit while the session closes. */
const CLOSING_WHY = 'not drawn: the session has reached its spending limit and is closing';
/** What the teacher is told of an end asked for while paused. */
const PAUSED_WHY = 'the session is paused, so it was not ended';
/** What the teacher is told of a mark or sketch a password field kept back. */
const HELD_WHY = 'not drawn: a password field has the focus; nothing is shown until it is left';
/** A goodbye the engine never says it has finished is taken as finished after this. */
const CLOSE_AT_MOST_MS = 12_000;
/** A mark that lands after the goodbye is left to be seen this long. */
const SEE_MARK_MS = 4000;
/** Google counts 25 tokens to a second of the teacher's voice (24 kHz, 16-bit). */
const VOICE_BYTES_PER_TOKEN = 24_000 * 2 / 25;

/** Runs `fn` after `ms` without keeping the process up; returns the call that cancels it. */
const runLater = (/** @type {() => void} */ fn, /** @type {number} */ ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return () => clearTimeout(t);
};

/**
 * @typedef {{
 *   start: (c: { instructions: string, tools: readonly any[], proactiveVideo: boolean }) => Promise<void>,
 *   audio: (b: Buffer) => void, frame: (b: Buffer) => void,
 *   answer: (id: string, name: string, response: Record<string, unknown>, scheduling?: 'INTERRUPT' | 'WHEN_IDLE' | 'SILENT') => void,
 *   instruct: (t: string) => void, reconfigure: (c: { instructions?: string, proactiveVideo?: boolean }) => void,
 *   pause: () => void, resume: () => void, close: () => void,
 *   dropAudio?: () => void, dropFrame?: () => void,
 * }} Engine
 * @typedef {(e: Record<string, unknown>) => void} PageWriter
 * @typedef {{
 *   mark: (mark: Record<string, any>, n: number) => Promise<{ shown: boolean, element?: { role: string, name: string } | null, box?: import('./tools.js').Box | null, why?: string }>,
 *   clear: (id: string | null) => void,
 *   state: (s: Record<string, any>) => void,
 *   caption: (text: string) => void,
 * }} Surface  The watched window, through the helper: what the session draws and shows there.
 */
/** The longest caption the strip is sent: its tail is what shows. */
const CAPTION_MAX = 400;

/**
 * @param {{
 *   startEngine: (onEvent: (e: any) => void) => Engine,
 *   helpLevel: string,
 *   crop: (jpeg: Buffer, box: { top: number, left: number, bottom: number, right: number }) => Promise<Buffer>,
 *   now?: () => number,
 *   orphanMs?: number,
 *   idleMs?: number,
 *   unheardMs?: number,
 *   later?: (fn: () => void, ms: number) => () => void,
 *   onUsage?: (usage: Record<string, unknown>) => void,
 *   onRecord?: (entry: { t: number, kind: string, [k: string]: unknown }) => void,
 *   onEnd?: (summary: Record<string, unknown>) => void,
 *   surface?: Surface,
 *   finder?: import('./locate.js').Finder,
 *   limitUsd?: number,
 *   window?: { app: string, title: string, key?: string | null },
 * }} opts
 */
export function createLiveSession({ startEngine, helpLevel, crop, now = Date.now, orphanMs = 30_000, idleMs = 600_000, unheardMs = 1_800_000, later = runLater, onUsage, onRecord, onEnd, surface, finder, limitUsd = Infinity, window: watched }) {
    const id = randomBytes(12).toString('hex');
    const bornAt = now();
    /** Tells the record (server/live/record.js), when one is kept, what happened and when. @param {Record<string, unknown>} e */
    const record = (e) => { if (onRecord) { try { onRecord({ t: now() - bornAt, ...e }); } catch { /* a record that fails never stops the session */ } } };
    let level = helpLevel;
    const mode = surface ? 'window' : 'page';
    /** The window being watched (window mode), and the pause key while the helper holds it; null while the learner picks another. */
    let windowNow = watched ? { app: watched.app, title: watched.title, key: watched.key ?? null } : null;
    let muted = false;
    let held = false;
    /** The teacher's words in this turn, for the strip. */
    let caption = '';
    let captionTurnOver = false;
    /** @type {'connecting' | 'live' | 'paused' | 'ended'} */
    let state = 'connecting';
    let why = '';
    /** The page's mark for the Pause press that paused it (null: the strip, the key, the server): the page
     *  lets go of its own hold on a paused state only when that state is its newest press's. @type {string | null} */
    let pausedBy = null;
    /** Whether mark `a` (`<page>.<press number>`) was made after `b`: another page's, or none, counts as before. */
    const madeAfter = (/** @type {string} */ a, /** @type {string | null} */ b) => {
        if (!b) return true;
        const [ap, an] = a.split('.'), [bp, bn] = b.split('.');
        return ap !== bp || Number(an) > Number(bn);
    };
    const samePage = (/** @type {string} */ a, /** @type {string} */ b) => a.split('.')[0] === b.split('.')[0];
    /** Per page, the highest press number among marks of one kind: it only ever rises, so a request
     *  held up on the way cannot lower it. */
    const highest = () => {
        const by = /** @type {Map<string, number>} */ (new Map());
        return {
            /** Whether `mark` is at or below the highest of its page. @param {string} mark */
            covers: (mark) => { const [p, n] = mark.split('.'); return by.has(p) && Number(n) <= /** @type {number} */ (by.get(p)); },
            /** @param {string} mark */
            note: (mark) => { const [p, n] = mark.split('.'); by.set(p, Math.max(by.get(p) ?? -1, Number(n))); },
        };
    };
    /** The Pause marks a Resume of each page was pressed after: such a Pause, arriving late, is not applied again. */
    const resumedAfter = highest();
    /** The state number of the pause that holds it now: a Resume from another page must have seen it. */
    let pausedSeq = 0;
    /** The state number of a pause with no mark (the strip, the key, the server) under the one that holds
     *  it now, kept when a page's Pause takes that pause over: a page's Resume must have seen it all the
     *  same, or a Pause and Resume of the page held up on the way would undo it. 0: none. */
    let unmarkedPauseSeq = 0;
    /** Each page's newest Mute or Unmute press: an older one of that page that arrives later is refused. */
    const muteMarks = highest();
    /** The state number of the newest Mute from the strip: a page's Unmute must have seen it. 0: none. */
    let unmarkedMuteSeq = 0;
    /** @type {Set<PageWriter>} */
    const pages = new Set();
    let pageGoneSince = now();
    let lastActivity = now();
    let lastHeard = now();
    let lastFrameSent = -Infinity;
    /** @type {Buffer | null} */
    let lastFrame = null;
    /** Counts the pauses and resumes while live: media captured before the newest is not taken after it. */
    let epoch = 0;
    /** The page's number for the newest picture taken since the last resume: an older one that arrives late is refused. */
    let lastFrameN = 0;
    /** Close-ups being made, by the teacher's call id; a call the engine cancels is dropped from it. */
    const looking = new Set();
    let liveMs = 0;
    /** @type {number | null} */
    let linkUpAt = null;
    let speaking = false;
    let markCount = 0;
    const help = { marks: 0, turns: 0 };
    /** What the app saw besides help: the learner's turns, close-ups, notes and dropped links. */
    const counts = { spoke: 0, looks: 0, noted: 0, reconnects: 0 };
    /** Whether the learner is mid-turn: words heard since the teacher last spoke. */
    let hearing = false;
    /** The engine's token counts, summed and priced (server/live/price.js). */
    const usage = emptyUsage();
    /** The newest count Google sent, and the voice since, which it has not counted yet. */
    let lastCount = /** @type {any} */ ({});
    let uncountedBytes = 0;
    /** What a pause counted for the reply it cut off, until Google's own count of it comes after all (in
     *  the message that voice came in). @type {import('./price.js').LiveUsage | null} */
    let guessed = null;
    /** The engine hears a voice; its words are written down later. */
    let voiceOn = false;
    let voiceStopped = -Infinity;
    /** Marks the helper is placing on the window. */
    let landing = 0;
    /** What the session may cost before it pauses; a Resume there allows `limitUsd` more. */
    let limit = limitUsd;
    /** The number of the state that said the limit was reached: a Resume must have seen it. */
    let limitSeq = 0;
    /** Marks and sketches being looked for or drawn by the finder, by the teacher's call id. `stop` ends
     *  the request; `cleared`: every mark was cleared meanwhile. @type {Map<string, { stop: AbortController, from: number, cleared: boolean }>} */
    const seeking = new Map();
    /** When the voice sent so far has played out, by the server's clock. */
    let voiceEnds = 0;
    /** The teacher asked to end the session: since when, and whether its goodbye has begun. `over`: the turn it was said in has ended. `seen`: when a mark that landed since has been seen. @type {{ at: number, said: boolean, over: boolean, seen: number, stop: () => void } | null} */
    let closing = null;
    /** @type {string[]} */
    const notes = [];
    /** @type {Engine} */
    let engine;

    /** @type {Buffer | null} */
    let lastSent = null;
    /** The newest whole window sent, `sentNum`'s: `lastSent` may be a close-up. @type {Buffer | null} */
    let sentWindow = null;
    /** The number of the newest picture, and of the newest the teacher was sent (a close-up has none). */
    let lastFrameNum = 0;
    let sentNum = 0;
    /** Cancels the wait for the newest frame. @type {(() => void) | null} */
    let frameTimer = null;
    const stopFrameTimer = () => { if (frameTimer) { frameTimer(); frameTimer = null; } };
    const sendFrame = (/** @type {Buffer} */ jpeg) => {
        stopFrameTimer();
        lastFrameSent = now();
        lastSent = jpeg;
        if (jpeg === lastFrame) { sentNum = lastFrameNum; sentWindow = jpeg; }
        engine.frame(jpeg);
    };
    /** The newest frame goes once the gap has passed, unless it already went. */
    const sendNewestLater = () => {
        if (frameTimer) return;
        frameTimer = later(() => {
            frameTimer = null;
            if (state === 'live' && !held && lastFrame && lastFrame !== lastSent) sendFrame(lastFrame);
        }, Math.max(0, FRAME_GAP_MS - (now() - lastFrameSent)));
    };

    const send = (/** @type {Record<string, unknown>} */ e) => {
        for (const write of pages) { try { write(e); } catch { /* a page that went away is detached by its route */ } }
    };
    const liveNow = () => liveMs + (linkUpAt === null ? 0 : now() - linkUpAt);
    // `link`: whether the engine link is up now, so a state sent during a reconnect does not read as linked.
    // `seq` numbers every state made: answers and events reach the page on separate connections, and
    // one made before the newest it has taken would roll it back (an older epoch, a pause undone).
    let seq = 0;
    const snapshot = () => ({
        id, seq: ++seq, state, why, epoch, helpLevel: level, liveMs: liveNow(), link: linkUpAt !== null, help: { ...help }, notes: [...notes],
        mode, window: windowNow ? { ...windowNow } : null, muted, held, pausedBy, usd: usage.usd, ...(Number.isFinite(limit) ? { limitUsd: limit, moreUsd: limitUsd } : {}),
    });
    /** Whether media the page captured in epoch `e` may still be taken (none named: the current one). */
    const inEpoch = (/** @type {number | undefined} */ e) => e === undefined || e === epoch;
    const sayState = () => {
        const s = snapshot();
        send({ type: 'state', ...s });
        try { surface?.state(s); } catch { /* a helper that has gone ends the session through its route */ }
    };
    const instructions = () => teacherInstructions({ level, notes, where: surface ? 'window' : 'copy' });
    /** The teacher's words reach the strip as they come; a new turn starts a new caption. @param {string} words */
    const toCaption = (words) => {
        if (!surface) return;
        if (captionTurnOver) { caption = ''; captionTurnOver = false; }
        caption = `${caption}${words}`.slice(-CAPTION_MAX);
        try { surface.caption(caption); } catch { }
    };

    /**
     * Asks the finder something about the picture, for one call of the teacher. Null when nothing is
     * drawn of it any more, which the teacher has been told unless it called it off itself; `done`
     * is undefined when the finder failed.
     * @template T
     * @param {string} callId @param {(why: string) => void} refuse
     * @param {(f: import('./locate.js').Finder, signal: AbortSignal) => Promise<T & { usage: import('./locate.js').FinderUsage }>} ask
     * @returns {Promise<{ done: T | undefined } | null>}
     */
    async function seek(callId, refuse, ask) {
        if (!finder) return { done: undefined };
        if (seeking.size >= MAX_LOOKING) { refuse('not drawn: wait for the marks you already asked for'); return null; }
        const one = { stop: new AbortController(), from: epoch, cleared: false };
        seeking.set(callId, one);
        /** @type {(T & { usage: import('./locate.js').FinderUsage }) | undefined} */
        let done;
        try { done = await ask(finder, one.stop.signal); }
        catch (err) {
            // An answer that could not be read is billed all the same.
            const billed = /** @type {any} */ (err)?.usage;
            if (billed) { addFinderUsage(usage, billed); if (state !== 'ended') spent(); }
            if (!one.stop.signal.aborted) console.warn('[live] a mark could not be looked for:', /** @type {Error} */ (err)?.message);
        }
        if (state === 'ended') return null;
        const wanted = seeking.delete(callId);
        // Paid for whether or not it is still wanted; at the limit this pauses, and nothing is drawn.
        if (done) { addFinderUsage(usage, done.usage); spent(); }
        if (!wanted) return null;
        if (one.cleared) refuse('not drawn: every mark was cleared before it was ready');
        else if (epoch !== one.from) refuse('not drawn: the session was paused before it was ready');
        // Cut off by a password field, also one left again since.
        else if (held || one.stop.signal.aborted) refuse(HELD_WHY);
        else return { done };
        return null;
    }
    const stopSeeking = () => { for (const one of seeking.values()) one.stop.abort(); };

    /** Something was paid for: the page is told, and at the limit the session pauses. */
    function spent() {
        // A session about to close by itself is let close: nothing more is billed, and a goodbye is not
        // answered with a request to spend more. If it stays open after all, it pauses then (`stayOpen`).
        if (state === 'live' && usage.usd >= limit && !closing) return pause('limit');
        if (state === 'ended') return;
        // Reached by what was still on its way when it was paused: going on now costs more, and says so.
        const reached = state === 'paused' && usage.usd >= limit && why !== 'limit';
        if (reached) why = 'limit';
        sayState();
        if (reached) limitSeq = seq;
    }

    /** Ends the session once the goodbye has been said and has played out. */
    function closeWhenHeard() {
        if (!closing || state !== 'live') return;
        const t = now();
        // Words just heard may go on ("wait, one more"): the next of them keep it open.
        const due = Math.max(closing.seen, voiceEnds + HEARD_LAG_MS, closing.said ? 0 : closing.at + GOODBYE_WAIT_MS, lastHeard >= closing.at ? lastHeard + LATE_WORDS_MS : 0, voiceStopped >= closing.at ? voiceStopped + LATE_WORDS_MS : 0);
        // So may a voice with no words yet, and a sketch asked for before the goodbye is still drawn.
        // (The finder's own time limit ends that wait.)
        const over = !(speaking || voiceOn) || t - closing.at > CLOSE_AT_MOST_MS;
        if (over && !seeking.size && !landing && t >= due) return end('teacher');
        closing.stop = later(closeWhenHeard, Math.min(500, Math.max(50, due - t)));
    }
    /** The learner has more to say, or paused: the end the teacher asked for is off. */
    const stayOpen = () => {
        if (!closing) return;
        closing.stop();
        closing = null;
        // Its goodbye may have gone past the limit: nothing more is spent before they say so.
        queueMicrotask(() => { if (state === 'live' && !closing && usage.usd >= limit) pause('limit'); });
    };

    /** @param {{ id: string, name: string, args: unknown }} call */
    async function onTool({ id: callId, name, args }) {
        const call = readToolCall(name, args);
        const answer = (/** @type {Record<string, unknown>} */ r, /** @type {'WHEN_IDLE' | 'SILENT'} */ s) => engine.answer(callId, name, r, s);
        // Told to the model, never shown to the learner, so English.
        const refuse = (/** @type {string} */ why) => answer({ error: why }, 'WHEN_IDLE');
        if ('error' in call) return refuse(call.error);
        /** Draws a mark where the learner sees it and tells the teacher what landed. `picture`, `on`: the one its place is on, and its number. */
        const drawMark = async (/** @type {import('./tools.js').Mark} */ m, { on = sentNum, picture = sentWindow, guessed = false, found = false } = {}) => {
            const mark = { ...m, id: `m${++markCount}` };
            /** @type {{ shown: boolean, element?: { role: string, name: string } | null, box?: import('./tools.js').Box | null, why?: string }} */
            let drawn = { shown: true };
            if (surface) {
                // `exact`: its place is known, so the helper takes only a control that fits it closely.
                landing++;
                try { drawn = await surface.mark(found ? { ...mark, exact: true } : mark, on); } catch { drawn = { shown: false, why: 'the window did not answer' }; } finally { landing--; }
                if (state === 'ended') return;
                if (!drawn?.shown) return refuse(`not shown: ${drawn?.why || 'the window could not show it'}`);
            } else {
                if (!pages.size) return refuse('not shown: the learner\'s copy of the window is not open');
                send({ type: 'mark', mark });
            }
            // The helper may have moved it onto the control it found: kept where it was seen.
            const b = drawn.box;
            const seen = !b ? mark : m.kind === 'ring' ? { ...mark, box: b } : m.kind === 'point' ? { ...mark, at: { x: Math.round((b.left + b.right) / 2), y: Math.round((b.top + b.bottom) / 2) } } : mark;
            record({ kind: 'mark', mark: seen, jpeg: picture });
            help.marks++;
            if (closing) closing.seen = now() + SEE_MARK_MS;
            // A mark goes with words already being said; a sketch took its time, so the teacher may speak of it now.
            answer({ shown: describeMark(mark, { on: surface ? 'window' : 'copy', element: drawn.element, guessed }), id: mark.id }, m.kind === 'sketch' ? 'WHEN_IDLE' : 'SILENT');
        };
        if (call.kind === 'end') {
            // One come late, while paused, would outlive the pause and keep the limit from pausing again.
            if (state !== 'live') return answer({ error: PAUSED_WHY }, 'SILENT');
            closing?.stop();
            closing = { at: now(), said: speaking || voiceEnds > now(), over: !speaking && voiceEnds > now(), seen: closing?.seen ?? 0, stop: () => { } };
            answer({ result: 'The session closes by itself once the learner has heard your goodbye; say one now if you have not. If they speak first it stays open: answer them, and call this again if they only said goodbye.' }, 'SILENT');
            return closeWhenHeard();
        }
        // Said before "there is no picture": the hold is what took it away.
        if (held && (call.kind === 'mark' || call.kind === 'sketch')) return refuse(HELD_WHY);
        // While it closes past the limit nothing pauses it (`spent`), so nothing more is paid for here.
        if (closing && usage.usd >= limit && (call.kind === 'sketch' || (call.kind === 'mark' && call.find.length))) return answer({ error: CLOSING_WHY }, 'SILENT');
        if (call.kind === 'mark') {
            /** @type {import('./tools.js').Mark | null} */
            let placed = null;
            let guessed = false, on = sentNum, picture = sentWindow;
            if (call.find.length && finder) {
                if (lastFrame) {
                    const seen = lastFrame, things = call.find;
                    picture = seen;
                    on = lastFrameNum;
                    const got = await seek(callId, refuse, (f, signal) => f.find(seen, things, signal));
                    if (!got) return;
                    if (got.done) {
                        const missing = things.filter((_, i) => !got.done.boxes[i]).map(t => t.what);
                        if (missing.length) {
                            for (const what of missing) record({ kind: 'missed', what });
                            return refuse(`not drawn: ${missing.map(w => `"${w}"`).join(' and ')} was not found in the window as it is now. Describe it by what shows (its text, colour, what it is beside), look again, or say in words where it is`);
                        }
                        placed = placeMark(call.mark, Object.fromEntries(things.map((t, i) => [t.end, got.done.boxes[i]])));
                    }
                } else if (!hasPlace(call.mark)) return refuse('not shown: there is no picture of the window yet');
            }
            if (!placed) { placed = call.mark; guessed = call.find.length > 0; }
            if (!hasPlace(placed)) return refuse('not shown: it could not be looked for just now. Say in words where it is, or try once more');
            return drawMark(placed, { on, picture, guessed, found: !guessed && call.find.length > 0 });
        }
        if (call.kind === 'sketch') {
            if (!finder) return refuse('not drawn: sketching is not available in this session');
            if (!lastFrame) return refuse('not drawn: there is no picture of the window yet');
            const picture = lastFrame, on = lastFrameNum;
            const got = await seek(callId, refuse, (f, signal) => f.draw(picture, call.what, call.where, signal));
            if (!got) return;
            if (!got.done?.strokes.length) return refuse('not drawn: the sketch did not work out. Say so, or try once more with a simpler one');
            return drawMark({ kind: 'sketch', strokes: got.done.strokes, why: call.what, seconds: call.seconds }, { on, picture });
        }
        if (call.kind === 'clear') {
            if (surface) { try { surface.clear(call.id); } catch { } } else send({ type: 'clear', id: call.id });
            if (!call.id) for (const one of seeking.values()) { one.cleared = true; one.stop.abort(); }
            record({ kind: 'clear', id: call.id });
            return answer({ cleared: call.id || 'all' }, 'SILENT');
        }
        if (call.kind === 'note') {
            counts.noted++;
            notes.push(call.text);
            if (notes.length > MAX_NOTES) notes.shift();
            send({ type: 'note', text: call.text });
            record({ kind: 'note', text: call.text });
            engine.instruct(instructions());
            return answer({ noted: true }, 'SILENT');
        }
        if (call.kind === 'look') {
            if (!lastFrame) return refuse('no picture of the window yet');
            counts.looks++;
            record({ kind: 'look', box: call.box });
            const from = epoch;
            looking.add(callId);
            let closeUp;
            let failed = false;
            try { closeUp = await crop(lastFrame, call.box); } catch { failed = true; }
            // A call the engine cancelled while the crop was made is neither answered nor shown, nor
            // refused when the crop failed.
            if (!looking.delete(callId) || state === 'ended') return;
            if (failed) return refuse('that area could not be enlarged');
            // A crop begun before a pause is refused, even after a resume: a paused engine takes no
            // picture, and the window it shows is one the learner has since moved on from. (A
            // close-up cannot start while paused: a pause drops the last picture.)
            if (epoch !== from) return refuse('the session was paused or restarted before the close-up could be shown');
            // A password field took the focus while it was made: no picture goes until it is left.
            if (held) return refuse('a password field has the focus; nothing is shown until it is left');
            // While the link is being replaced, the engine's one waiting picture is the newest window,
            // which would take the close-up's place behind the answer that promised it.
            if (linkUpAt === null) return refuse('the connection was being renewed; ask again in a moment');
            const b = call.box;
            answer({ result: `The next picture is the area ${b.left},${b.top} to ${b.right},${b.bottom} of the window enlarged; the live window follows after it. Marks still take places on the whole window.` }, 'WHEN_IDLE');
            sendFrame(closeUp);
            sendNewestLater();
        }
    }

    /** @param {any} e */
    function onEvent(e) {
        switch (e.type) {
            case 'voice':
                if (state !== 'live') return;
                if (voiceOn && !e.on) voiceStopped = now();
                voiceOn = !!e.on;
                return;
            case 'link':
                // The count for a reply the link was lost in never comes.
                if (!e.up) { voiceOn = false; countCut(); }
                if (e.up && linkUpAt === null) linkUpAt = now();
                if (!e.up && linkUpAt !== null) { liveMs += now() - linkUpAt; linkUpAt = null; if (state === 'live' && !e.planned) counts.reconnects++; }
                // A link down while live is a reconnect the page shows; a
                // pause or an end takes it down on purpose and says so itself.
                // The state goes first, so the page's clock stops (or starts
                // again) on the server's count; the link after it, because a
                // live state alone reads as linked.
                if (state === 'live') { sayState(); send({ type: 'link', up: !!e.up }); }
                // That reply may have been the one past the limit: no other is paid for on the next link.
                if (!e.up && state === 'live' && usage.usd >= limit && !closing) pause('limit');
                return;
            case 'audio': {
                hearing = false;
                const bytes = Buffer.byteLength(String(e.data ?? ''), 'base64');
                uncountedBytes += bytes;
                // The rest of a message the session was paused in.
                if (state !== 'live') return;
                voiceEnds = Math.max(voiceEnds, now()) + bytes / VOICE_BYTES_PER_MS;
                // Another reply after the goodbye, to words heard since: they had more to say.
                if (closing?.over && lastHeard >= closing.at) {
                    stayOpen();
                    // Past the limit none of that reply is played.
                    if (usage.usd >= limit) return pause('limit');
                }
                if (closing) closing.said = true;
                // A reply begins: the record keeps the picture the teacher had last been sent.
                if (!speaking) { speaking = true; help.turns++; if (lastSent) record({ kind: 'picture', jpeg: lastSent }); }
                return send({ type: 'audio', data: e.data });
            }
            case 'turn':
                if (closing?.said) closing.over = true;
                speaking = false;
                hearing = false;
                captionTurnOver = true;
                record({ kind: 'turn' });
                return send({ type: 'turn' });
            case 'interrupted':
                speaking = false;
                captionTurnOver = true;
                // The page drops what it had left to play.
                voiceEnds = 0;
                stayOpen();
                record({ kind: 'cut' });
                return send({ type: 'interrupted' });
            case 'said':
                record({ kind: 'teacher', text: String(e.text ?? '') });
                toCaption(String(e.text ?? ''));
                return send({ type: 'said', text: e.text });
            case 'heard':
                // A transcript with no words in it is not the learner talking.
                if (!String(e.text ?? '').trim()) return;
                lastActivity = now();
                lastHeard = now();
                if (closing && now() - closing.at > LATE_WORDS_MS) stayOpen();
                if (!hearing) { hearing = true; counts.spoke++; }
                record({ kind: 'you', text: String(e.text) });
                return send({ type: 'heard', text: e.text });
            case 'tool':
                onTool(e).catch((err) => console.error('[live] tool failed:', err?.message || err));
                return;
            case 'cancel':
                for (const callId of e.ids || []) {
                    looking.delete(String(callId));
                    seeking.get(String(callId))?.stop.abort();
                    seeking.delete(String(callId));
                }
                return;
            case 'usage':
                if (guessed) { takeBack(usage, guessed); guessed = null; }
                addUsage(usage, e.usage);
                onUsage?.(e.usage);
                lastCount = e.usage || {};
                uncountedBytes = 0;
                record({ kind: 'usage', usage: e.usage });
                // The page's meter moves once a turn (one usage per turn, measured 15 Dec 2026). A reply cut
                // off by the end or a pause is counted there (`countCut`).
                return spent();
            case 'closed':
                if (state === 'ended') return;
                if (e.error) send({ type: 'error', kind: e.error.kind, message: e.error.message });
                return end(e.error ? 'engine-error' : 'engine');
        }
    }

    /** Counts the reply the engine is let go in, whose own count never comes: the voice that came, and
     *  what the turn before took to read and think. */
    function countCut() {
        if (!uncountedBytes) return null;
        const count = { ...lastCount, responseTokensDetails: undefined, responseTokenCount: uncountedBytes / VOICE_BYTES_PER_TOKEN };
        const part = emptyUsage();
        addUsage(part, count);
        addUsage(usage, count);
        uncountedBytes = 0;
        return part;
    }

    /** Close the engine link (nothing is billed while paused); resume reconnects. */
    /** @param {string} [reason] @param {string | null} [by] the page's mark for the press, if it sent one */
    function pause(reason = 'learner', by = null) {
        // A Pause the page's Resume was already pressed after (Pause, then Resume, and the Pause arrives
        // last): the Resume was the learner's last word.
        if (by && resumedAfter.covers(by)) { sayState(); return; }
        // A newer press of the page while already paused: the pause is now that press's, so the page lets
        // go of its hold on it, and a Resume pressed before it is refused (`resume`).
        if (state === 'paused' && by && madeAfter(by, pausedBy)) { pausedBy = by; sayState(); pausedSeq = seq; return; }
        if (state !== 'live') return;
        pausedBy = by;
        stopFrameTimer();
        stayOpen();
        stopSeeking();
        voiceEnds = 0;
        voiceOn = false;
        guessed = countCut();
        // Paused before the engine is told, so the link it takes down is not reported as a reconnect.
        state = 'paused';
        // Past the limit (a goodbye may go past it) every pause is the limit's, and Resume says what it
        // allows. A closed window is asked for first; picking another then says so (`useWindow`).
        why = usage.usd >= limit && reason !== 'window-gone' ? 'limit' : reason;
        // The page sends nothing while paused, so the last picture is from before the pause: it is
        // not sent again on resume, nor cropped for a closer look, once the learner has moved on.
        lastFrame = null;
        // A new epoch: audio and pictures still on their way from before the pause are refused.
        epoch++;
        engine.pause();
        // A turn cut off by the pause never completes; the next reply (on the strip too), and what
        // the learner says after the pause, are turns of their own.
        speaking = false;
        hearing = false;
        captionTurnOver = true;
        record({ kind: 'state', state: 'paused', why });
        sayState();
        pausedSeq = seq;
        if (why === 'limit') limitSeq = seq;
        unmarkedPauseSeq = by ? 0 : seq;
    }

    /** @param {string} reason */
    function end(reason) {
        if (state === 'ended') return;
        state = 'ended';
        why = reason;
        countCut();
        record({ kind: 'state', state: 'ended', why: reason });
        stopFrameTimer();
        stayOpen();
        stopSeeking();
        try { engine?.close(); } catch { }
        if (linkUpAt !== null) { liveMs += now() - linkUpAt; linkUpAt = null; }
        lastFrame = null;
        const summary = {
            liveMs, help: { ...help }, notes: [...notes], why, helpLevel: level, mode,
            usd: usage.usd, usage: { in: { ...usage.in }, out: { ...usage.out }, thoughts: usage.thoughts, ...(usage.finder ? { finder: { ...usage.finder } } : {}) }, counts: { ...counts },
        };
        send({ type: 'ended', summary });
        onEnd?.(summary);
    }

    const api = {
        id,
        async start() {
            engine = startEngine(onEvent);
            await engine.start({ instructions: instructions(), tools: LIVE_TOOLS, proactiveVideo: proactiveVideoFor(level) });
            if (state === 'connecting') {
                state = 'live';
                lastActivity = lastHeard = now();
                // The page attaches once the start is answered: a slow connect is not time it was gone.
                if (!pages.size) pageGoneSince = now();
                // The watched window closed while it connected: paused for another, as when live.
                if (mode === 'window' && !windowNow) { pause('window-gone'); return; }
                sayState();
                // A picture taken while it connected is the window as it is: the helper sends only
                // changes, so a still window would otherwise reach the teacher only when it moved.
                if (lastFrame) sendFrame(lastFrame);
            }
        },
        state: snapshot,
        /** A page starts watching; returns the call that stops it. @param {PageWriter} write */
        attach(write) {
            pages.add(write);
            try { write({ type: 'state', ...snapshot() }); } catch { }
            return () => {
                pages.delete(write);
                if (!pages.size) pageGoneSince = now();
            };
        },
        /**
         * Microphone audio captured in epoch `at`. False when it is from before
         * the newest pause, so the route can say so.
         * @param {Buffer} pcm @param {number} [at]
         */
        audio(pcm, at) {
            if (!inEpoch(at)) return false;
            // Muted: taken (the page is not told it is late) and dropped here, so it reaches nobody.
            if (state === 'live' && !muted) engine.audio(pcm);
            return true;
        },
        /**
         * A changed frame of the shared window (the page sends only changes).
         * One inside the gap waits for it to pass, so the last change before
         * the screen goes still always reaches the teacher. `n` is the page's
         * count of pictures: uploads can overtake each other, and an older
         * picture arriving after a newer one is refused, as is one captured
         * before the newest pause. False when refused for either.
         * @param {Buffer} jpeg @param {{ epoch?: number, n?: number }} [from]
         */
        frame(jpeg, { epoch: at, n } = {}) {
            if (!inEpoch(at)) return false;
            if (state === 'ended' || state === 'paused' || held) return true;
            if (n !== undefined) {
                if (n <= lastFrameN) return false;
                lastFrameN = n;
            }
            lastFrame = jpeg;
            lastFrameNum = n ?? 0;
            lastActivity = now();
            if (state !== 'live') return true;
            if (now() - lastFrameSent >= FRAME_GAP_MS) sendFrame(jpeg);
            else sendNewestLater();
            return true;
        },
        /** @param {string} next */
        setHelpLevel(next) {
            if (state === 'ended' || next === level) return;
            const before = proactiveVideoFor(level);
            level = next;
            if (proactiveVideoFor(level) !== before) {
                engine.reconfigure({ instructions: instructions(), proactiveVideo: proactiveVideoFor(level) });
            }
            else engine.instruct(instructions());
            record({ kind: 'state', level });
            sayState();
        },
        pause,
        /**
         * @param {string} [after] the page's mark for its newest Pause press when Resume was pressed
         * @param {number} [seen] the number of the newest state the page had taken when Resume was pressed
         */
        resume(after, seen) {
            // The count starts again at every resume, a resume while live included: a reloaded page
            // counts from 1, and if the pause it sent on loading was never heard, the session is
            // still live here and the old count would refuse every picture. (Pictures sent while
            // paused are not counted.) A resume while live also starts a new epoch, as a pause
            // would have: a picture counted on the old count and still on its way is refused
            // rather than taken after the new count's first.
            lastFrameN = 0;
            if (state === 'live') {
                // Its Pause may still be on its way: when it lands, it is not applied (`pause`).
                if (after) resumedAfter.note(after);
                epoch++;
                sayState();
                return;
            }
            if (state !== 'paused') return;
            // Pressed before the Pause that holds it, and arrived after: that Pause stands.
            if (after && pausedBy && madeAfter(pausedBy, after) && samePage(pausedBy, after)) { sayState(); return; }
            // A mark cannot order presses across pages (a page reloaded since, its Resume held up on the
            // way), nor against a pause with none (the strip, the key, the idle timer): a Resume must
            // then have seen that pause.
            if (after && (!pausedBy || !samePage(pausedBy, after)) && typeof seen === 'number' && seen < pausedSeq) { sayState(); return; }
            // Nor one that had not seen a pause with no mark that a page's Pause took over since: that
            // Pause, held up on the way, says nothing of what the learner did on the strip meanwhile.
            if (after && typeof seen === 'number' && seen < unmarkedPauseSeq) { sayState(); return; }
            // The watched window was closed: it stays paused until another is picked (`useWindow`), also
            // for a Resume sent before the page heard of the close.
            if (mode === 'window' && !windowNow) { sayState(); return; }
            // Paused at the limit, Resume is the learner's yes to as much again, once they could see it was.
            if (usage.usd >= limit && typeof seen === 'number' && seen < limitSeq) { sayState(); return; }
            if (usage.usd >= limit) limit = usage.usd + limitUsd;
            guessed = null;
            engine.resume();
            state = 'live';
            why = '';
            pausedBy = null;
            unmarkedPauseSeq = 0;
            if (after) resumedAfter.note(after);
            lastActivity = lastHeard = now();
            // The page sends the window whole on its next beat, so the teacher sees it as it is now;
            // nothing from before the pause goes ahead of it, and no gap from then holds it back.
            lastFrameSent = -Infinity;
            record({ kind: 'state', state: 'live' });
            sayState();
        },
        end,
        /**
         * The microphone muted or not, from the page or the strip.
         * @param {boolean} on @param {string} [press] the page's mark for the press, if it sent one
         * @param {number} [seen] the number of the newest state the page had taken when it was pressed
         */
        mute(on, press, seen) {
            if (state === 'ended') return;
            // An earlier press of the page that arrives after a later one (Unmute, then Mute, and the
            // Unmute held up on the way) would undo it: the later press stands.
            if (press && muteMarks.covers(press)) return;
            // Noted even when refused below: it is still the page's newest press, so an older one landing
            // after it is not applied either.
            if (press) muteMarks.note(press);
            // A page's Unmute pressed before a Mute on the strip, and arriving after it, would undo it too:
            // it must have seen that Mute. (A late Mute only leaves the microphone off.)
            if (press && !on && typeof seen === 'number' && seen < unmarkedMuteSeq) return;
            if (muted === !!on) return;
            muted = !!on;
            // Audio taken just before, still waiting for a link being renewed, goes no further either.
            if (muted) engine?.dropAudio?.();
            sayState();
            if (!press && muted) unmarkedMuteSeq = seq;
        },
        /**
         * A press on the strip beside the window, or the pause key.
         * @param {'pause' | 'resume' | 'mute' | 'unmute' | 'stop'} what @param {'key' | 'strip'} via
         */
        press(what, via) {
            if (what === 'pause') return pause(via);
            if (what === 'resume') return api.resume();
            if (what === 'mute' || what === 'unmute') return api.mute(what === 'mute');
            if (what === 'stop') return end(via);
        },
        /**
         * A password field has the focus in the watched window (the helper sends no pictures meanwhile).
         * Nothing taken before goes after it either: the picture waiting for the gap, one waiting for a
         * link being renewed, and a close-up being made. On release the helper sends the window whole.
         * @param {boolean} on
         */
        held(on) {
            if (state === 'ended' || held === !!on) return;
            held = !!on;
            if (held) {
                stopFrameTimer();
                stopSeeking();
                lastFrame = null;
                engine?.dropFrame?.();
            }
            sayState();
        },
        /** The watched window was closed: paused until the learner picks another. */
        windowGone() {
            if (state === 'ended') return;
            windowNow = null;
            // The closed window's password field no longer holds anything back; a new window's says so itself.
            held = false;
            lastFrame = null;
            if (state === 'live') pause('window-gone');
            else sayState();
        },
        /**
         * The learner picked another window after one was closed: the session goes on with it, also when
         * it had been paused before the window closed. Its pictures are counted afresh, and none of the
         * closed window's is kept for a close-up.
         * @param {{ app: string, title: string, key?: string | null }} w
         */
        useWindow(w) {
            if (state === 'ended') return;
            const waiting = windowNow === null;
            windowNow = { app: w.app, title: w.title, key: w.key ?? null };
            if (waiting) { lastFrameN = 0; lastFrame = lastSent = sentWindow = null; }
            // At the limit, picking a window is not a yes to spending more: Resume asks for that.
            if (state === 'paused' && waiting && usage.usd >= limit) { why = 'limit'; sayState(); limitSeq = seq; }
            else if (state === 'paused' && waiting) api.resume();
            else sayState();
        },
        tick() {
            if (state === 'ended') return;
            // No page can attach before the start is answered, so a connect still running is not a page gone.
            if (state !== 'connecting' && !pages.size && now() - pageGoneSince > orphanMs) return end('page-gone');
            if (state === 'live' && now() - lastActivity > idleMs) return pause('idle');
            if (state === 'live' && now() - lastHeard > unheardMs) pause('unheard');
        },
    };
    return api;
}
