// The running talk, page side: the microphone, the tutor's voice, and what the
// screens show of it. A store of its own rather than a hook, because the talk
// outlives the panel it was started in: with the assistant closed it goes on,
// and one small control floats over every screen (TalkFloat).
//
// The engine, the key, the clock and the cost are the server's
// (server/routes/talk.js). The page captures, plays and shows.
//
// The microphone is let go whenever nothing is listening (paused, switched off,
// ended), not only ignored: the browser's own recording mark then goes out too,
// so "your microphone is off" is something the learner can check.
import { create } from 'zustand';
import { api } from '../../api';
import { fromPcm16Base64, takesOver, toPcm16 } from '../../utils/liveCapture';
import { holdReload } from '../../utils/freshness';
import { hasPhysicalKeyboard } from '../../utils/platform';
import { reportFrameActivity } from '../../utils/frameActivity';
import type { LearnerPage } from '../../utils/learnerPage';
import { keepScreenOn } from '../../utils/screenAwake';
import { wordsHeard, type SpokenPiece } from '../../utils/spokenWords';
import type { PreparedBox, TalkEvent, TalkSessionState, TalkShown, TalkStatus, TalkUnsaved } from './talkTypes';
import { failureText } from '../../utils/failureText';

/** A turn as it was said, until the conversation on screen holds its stored row. */
export interface TalkTurn { key: string; n: number; id: number | null; role: 'user' | 'assistant'; text: string; /** How many prepared changes stand with it. */ changes?: number }

/** One the learner may have to be told was lost. `sure`: the server said so; `open`: nobody can say any more. */
export interface LostTurn extends TalkTurn { talk: string | null; sure: boolean; open?: boolean }

export type TalkProblem =
    | { kind: 'mic-blocked' | 'mic-missing' | 'mic-address' }
    /** `talk`: the one that runs elsewhere, when that is the reason. */
    | { kind: 'server'; text: string; reason?: string; talk?: number | null };

interface Talk {
    status: TalkStatus | null;
    phase: 'idle' | 'starting' | 'live' | 'paused';
    /** The browser is asking the learner whether the page may use the microphone. */
    askingMic: boolean;
    title: string;
    /** The topic it is about, once the server has said so. */
    nodeId: number | null;
    /** The card of the feed it began on, when it began there. */
    feedItemId: number | null;
    conversationId: number | null;
    why: string;
    usd: number;
    /** How long it had run at `liveAt`; read it with `talkMs`. */
    liveMs: number;
    liveAt: number;
    limitUsd: number;
    /** What going on past the limit allows. */
    moreUsd: number;
    linkUp: boolean;
    /** The learner has the microphone switched on (it listens only while the talk is live). */
    mic: boolean;
    /** The tutor's voice is playing. */
    speaking: boolean;
    /** The learner's turn is over and the tutor has not begun. */
    thinking: boolean;
    /** The learner stopped in the middle of a sentence, and the tutor waits for the rest. */
    half: boolean;
    /** What the tutor is looking up right now, and with which of the assistant's look-ups ('' for the course's own files). */
    looking: { tool: string; query: string } | null;
    turns: TalkTurn[];
    /** Turns that ended talks could not save: kept through a new start, until the learner puts them away.
     *  `sure`: the server said so; without it, its answer has not come (yet). */
    lost: LostTurn[];
    /** The words of the turn being spoken; the tutor's as far as they have been heard. */
    heard: string;
    said: string;
    next: string;
    /** What is typed in the talk's own field: it outlives a pause. Null while the field is untouched. */
    draft: string | null;
    /** Counts the starts, so a screen can bring the talk's conversation up once. */
    begun: number;
    /** Moves on when a turn was stored, so a screen showing the conversation reads it again. */
    kept: number;
    /** Answers with a change the tutor prepared, each until the learner has it in view. They outlive the talk and a reload. */
    prepared: PreparedBox[];
    /** The learner asked to see them, and the assistant is on its way there. */
    showPrepared: boolean;
    problem: TalkProblem | null;
    /** The talk that just ended, until the learner does something else. */
    over: { why: string; liveMs: number; usd: number } | null;
}

const PREPARED_KEY = 'terramentor-talk-prepared';
/** What waited when the page was loaded again, in this tab. */
function preparedBefore(): PreparedBox[] {
    try {
        const raw: unknown = JSON.parse(sessionStorage.getItem(PREPARED_KEY) ?? '[]');
        return Array.isArray(raw) ? raw.filter(b => b && [b.id, b.in, b.n].every(Number.isInteger)) : [];
    } catch { return []; }
}

const RUNNING = { speaking: false, thinking: false, half: false, looking: null, heard: '', said: '', next: '' };

export const useTalk = create<Talk>(() => ({
    status: null, phase: 'idle', askingMic: false, title: '', nodeId: null, feedItemId: null, conversationId: null, why: '', usd: 0, liveMs: 0, liveAt: 0, limitUsd: 0, moreUsd: 0, linkUp: true,
    mic: true, turns: [], lost: [], draft: null, begun: 0, kept: 0, prepared: preparedBefore(), showPrepared: false, problem: null, over: null, ...RUNNING,
}));
const set = useTalk.setState;
const get = useTalk.getState;

/** Its time runs, as the server counts it: while the link to the engine is up. */
export const talkRuns = (s: Pick<Talk, 'phase' | 'linkUp'>): boolean => s.phase === 'live' && s.linkUp;
/** How long the talk has run by now, pauses left out. */
export const talkMs = (s: Pick<Talk, 'phase' | 'linkUp' | 'liveMs' | 'liveAt'>): number => s.liveMs + (talkRuns(s) ? Date.now() - s.liveAt : 0);
// Paused or cut off here before the server has said so: the clock stands still at once.
// A state from the server brings its own time, and may come in the same millisecond as the one before.
useTalk.subscribe((s, was) => { if (s.liveAt === was.liveAt && s.liveMs === was.liveMs && talkRuns(s) !== talkRuns(was)) set({ liveMs: talkMs(was), liveAt: Date.now() }); });

/** The tutor speaks 24 kHz. */
const VOICE_RATE = 24000;
/** Microphone sound waiting to be sent, in 100 ms chunks: past two seconds behind, the oldest goes. */
const MAX_QUEUE = 20;
/** The most sound the server takes in one request (server/routes/talk.js): all of a full queue. */
const MAX_SEND_BYTES = 64 * 1024;
const SEND_MS = 3000;
/** The server ends a talk no page follows after 30 seconds. */
const GIVE_UP_MS = 35_000;
/** Louder than this is a voice rather than a room (RMS of 100 ms). */
const VOICE_LEVEL = 0.015;
/** Quiet this long after words were heard: the turn has gone to the tutor. */
const TURN_OVER_MS = 1200;
/** No answer this long after that: it is waiting for the learner to go on, not thinking. */
const THINKING_MS = 9000;
/** The tutor's voice falls silent, and comes back, over this long: cut off dead it clicks. */
const FADE_S = 0.12;
const FADE_IN_S = 0.06;
/** A voice that goes on begins again at the last gap between two words, at most this far back. */
const REWIND_S = 0.5;
/** How often the words are brought up to the voice. */
const WORDS_MS = 60;
/** Somebody leafing through pages is told of once, where they stop. */
const PAGE_MS = 500;
const PAGE_AGAIN_MS = 3000;

/** A piece of the tutor's voice; `at`: its place in all of it, in ms, `from` and `to`: when it is heard, in the context's seconds. */
interface Voice { src: AudioBufferSourceNode; buffer: AudioBuffer; at: number; from: number; to: number; steps: number[] }

interface Run {
    id: string | null;
    epoch: number;
    ctx: AudioContext;
    /** The microphone while it is open. */
    mic: { stream: MediaStream; node: AudioWorkletNode; source: MediaStreamAudioSourceNode } | null;
    /** Moves on when the microphone closes: one still being asked for is dropped. */
    micGen: number;
    /** The voice being played, and the last of what was. */
    voices: Voice[];
    /** What it plays through: faded as one. */
    out: GainNode | null;
    playhead: number;
    /** How much of the voice was heard, and how much has come, in ms. */
    played: number;
    came: number;
    /** Somebody is heard over the tutor: the voice stands still at `at`, with what was not played yet. */
    waiting: { at: number; voices: Voice[] } | null;
    /** The learner cut the answer off here, and what the server sent before it knew is not played: the last such press, until the server answers it. */
    deaf: object | null;
    /** What the pause pressed here tells of how far the voice was heard. */
    pausedAt: number | null;
    /** What the tutor says, each piece with its place in the voice; `said` shows it as it is heard. */
    script: SpokenPiece[];
    quiet: ReturnType<typeof setTimeout> | null;
    queue: { pcm: ArrayBuffer; epoch: number }[];
    sending: boolean;
    events: AbortController;
    lastState: { id: string; seq: number } | null;
    /** Pause or End was pressed and the learner has not gone on: nothing is sent or played, whatever the server says. */
    held: 'no' | 'pause' | 'end';
    /** The End on its way: asked again, that one is waited for. */
    ending: Promise<void> | null;
    /** A pause on its way to the server: Resume waits for its answer, or it could get there first. */
    pausing: Promise<void> | null;
    /** Resume was pressed; the talk stays held until the pause has settled. */
    goingOn: boolean;
    lastLoud: number;
    lastWords: number;
    beat: ReturnType<typeof setInterval>;
    words: ReturnType<typeof setInterval>;
    letGo: (() => void)[];
    /** The page the tutor knows of, as it was sent; and one that is on its way or waits to go. */
    page: string;
    telling: boolean;
    moved: ReturnType<typeof setTimeout> | null;
    /** Lets the screen go dark again. */
    screen: (() => void) | null;
    /** Why the engine gave up, as it named it. */
    failed: string;
}
let run: Run | null = null;
/** The talk `turns` came from: it stays the last one after its end. */
let lastTalk: string | null = null;
/** How to read the page the learner is on, set by TalkFloat: this store does not import the app's. */
let readPage: () => LearnerPage | null = () => null;
export const tellTalkPage = (read: () => LearnerPage | null) => { readPage = read; };
let level = 0;
let turnKey = 0;
/** How loud the learner is right now, 0 to 1: read on every frame by the microphone button, so not state. */
export const micLevel = () => level;

/** One step of a piece's `steps`, its loudness from the moment it is heard, in seconds. */
const LOUD_STEP = 0.03;
/** How loud the tutor is right now, 0 to 1: measured when the sound arrives, read when it is heard. */
export function tutorLevel(): number {
    if (!run) return 0;
    const now = heardNow(run);
    const v = run.voices.find(one => now >= one.from && now < one.to);
    return v ? v.steps[Math.floor((now - v.from) / LOUD_STEP)] ?? 0 : 0;
}

/** What the talk is doing, for the words (useTalkWords) and the picture (talkMotion) alike. */
export type TalkMode = 'starting' | 'listening' | 'speaking' | 'thinking' | 'looking' | 'mic-off' | 'paused' | 'reconnecting';
export function talkMode(s: Pick<Talk, 'phase' | 'linkUp' | 'speaking' | 'looking' | 'thinking' | 'mic'>): TalkMode {
    if (s.phase === 'starting') return 'starting';
    if (s.phase === 'paused') return 'paused';
    if (!s.linkUp) return 'reconnecting';
    if (s.speaking) return 'speaking';
    if (s.looking !== null) return 'looking';
    if (s.thinking) return 'thinking';
    return s.mic ? 'listening' : 'mic-off';
}

let statusAsked = 0;
let statusShown = 0;
/** Whether talking is offered: asked once, and again after its switch was changed. */
export async function refreshTalk(): Promise<void> {
    const mine = ++statusAsked;
    try {
        const status = await api.talkStatus();
        // An answer that a later question's overtook would show the switch as it was.
        if (mine < statusShown) return;
        statusShown = mine;
        set({ status });
    } catch { /* asked again the next time a screen offers it */ }
}
let asked = false;
export function askTalkOnce(): void {
    if (asked) return;
    asked = true;
    void refreshTalk().then(() => { if (!get().status) asked = false; });
}

// ---- the tutor's voice ------------------------------------------------------

/** What comes out of the speaker now was played this long ago. */
const heardNow = (r: Run) => r.ctx.currentTime - (r.ctx.outputLatency || 0);

/** How much of the tutor's voice has been heard, in ms; null when nothing can be: the browser holds the sound back. */
function playedMs(r: Run): number | null {
    if (r.ctx.state !== 'running') return null;
    if (r.waiting) return Math.round(r.waiting.at);
    const now = heardNow(r);
    for (const v of r.voices) if (v.from <= now) r.played = Math.max(r.played, v.at + (Math.min(now, v.to) - v.from) * 1000);
    return Math.round(r.played);
}

/** The voice falls silent, softly. */
function fadeOut(r: Run): void {
    const now = r.ctx.currentTime;
    if (r.out) {
        r.out.gain.cancelScheduledValues(now);
        r.out.gain.setValueAtTime(r.out.gain.value, now);
        r.out.gain.linearRampToValueAtTime(0, now + FADE_S);
    }
    // What is played next comes through a way of its own.
    r.out = null;
    for (const v of r.voices) { v.src.onended = null; try { v.src.stop(now + FADE_S); } catch { /* already ended */ } }
    r.voices = [];
    r.playhead = 0;
    if (r.quiet) { clearTimeout(r.quiet); r.quiet = null; }
    set({ speaking: false });
}

/** Silent, and what was not heard of the voice never is. */
function silence(r: Run): void {
    fadeOut(r);
    r.waiting = null;
    r.played = r.came;
}

/** The voice stands still: somebody is heard over it. */
function hold(r: Run): void {
    if (r.waiting) return;
    playedMs(r);
    const { voices, played } = r;
    fadeOut(r);
    r.waiting = { at: played, voices };
}

/** It was no turn: the voice goes on, from the gap before the word it was held in. */
function goOn(r: Run): void {
    const { waiting } = r;
    if (!waiting) return;
    r.waiting = null;
    const steps = waiting.voices.flatMap(v => v.steps.map((loud, i) => ({ loud, at: v.at + i * LOUD_STEP * 1000 })))
        .filter(step => step.at <= waiting.at && step.at > waiting.at - REWIND_S * 1000);
    const quietest = Math.min(...steps.map(step => step.loud));
    const from = steps.filter(step => step.loud <= quietest + 0.02).pop()?.at ?? waiting.at;
    r.played = from;
    for (const v of waiting.voices) {
        const skip = Math.max(0, (from - v.at) / 1000);
        if (skip < v.buffer.duration) schedule(r, v.buffer, v.at, v.steps, skip);
    }
}

/** Puts a piece of voice behind the ones before it. `skip`: how much of its beginning was heard already, in seconds. */
function schedule(r: Run, buffer: AudioBuffer, at: number, steps: number[], skip = 0): void {
    const { ctx } = r;
    const start = Math.max(ctx.currentTime + 0.05, r.playhead);
    if (!r.out) {
        r.out = ctx.createGain();
        r.out.connect(ctx.destination);
        // From the middle of an answer it comes back as it went.
        if (skip) { r.out.gain.setValueAtTime(0, start); r.out.gain.linearRampToValueAtTime(1, start + FADE_IN_S); }
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(r.out);
    src.start(start, skip);
    const v: Voice = { src, buffer, at, from: start - skip, to: start - skip + buffer.duration, steps };
    r.playhead = v.to;
    // What the voice may have to go back over is kept.
    r.voices = [...r.voices.filter(one => one.to > ctx.currentTime - 2 * REWIND_S), v];
    if (r.quiet) { clearTimeout(r.quiet); r.quiet = null; }
    src.onended = () => {
        const over = () => run === r && r.voices[r.voices.length - 1] === v;
        // A gap between two pieces of one answer is not the end of it.
        if (over()) r.quiet = setTimeout(() => { if (over()) set({ speaking: false }); }, 300);
    };
    if (!get().speaking || get().thinking) set({ speaking: true, thinking: false, half: false, looking: null });
}

function play(r: Run, data: string, place: number): void {
    const samples = fromPcm16Base64(data);
    if (!samples.length) return;
    const buffer = r.ctx.createBuffer(1, samples.length, VOICE_RATE);
    buffer.copyToChannel(samples, 0);
    r.came = place + buffer.duration * 1000;
    if (r.deaf) { r.played = r.came; return; }
    const size = Math.round(LOUD_STEP * VOICE_RATE);
    const steps: number[] = [];
    for (let i = 0; i < samples.length; i += size) {
        const end = Math.min(samples.length, i + size);
        let sum = 0;
        for (let j = i; j < end; j++) sum += samples[j] * samples[j];
        steps.push(Math.min(1, Math.sqrt(sum / (end - i)) * 6));
    }
    schedule(r, buffer, place, steps);
}

/** Shows the tutor's words as far as they have been heard. With the sound held back by the browser they are all there is, so all are shown. */
function showWords(r: Run): void {
    if (!r.script.length) return;
    const all = r.script.map(piece => piece.text).join('');
    const { said } = get();
    if (said.length >= all.length) return;
    const ms = playedMs(r);
    const length = ms === null ? all.length : wordsHeard(r.script, ms);
    if (length > said.length) set({ said: all.slice(0, length) });
}

// ---- the microphone ---------------------------------------------------------

/** What waits, up to the next pause, as one piece: on a slow link a request for every 100 ms would fall behind
 *  the voice, and the oldest words would be dropped. */
function nextSound(r: Run): { pcm: ArrayBuffer; epoch: number } {
    const { epoch } = r.queue[0];
    const parts: ArrayBuffer[] = [];
    let size = 0;
    while (r.queue.length && r.queue[0].epoch === epoch && (!size || size + r.queue[0].pcm.byteLength <= MAX_SEND_BYTES)) {
        const { pcm } = r.queue.shift()!;
        parts.push(pcm);
        size += pcm.byteLength;
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const part of parts) { all.set(new Uint8Array(part), at); at += part.byteLength; }
    return { pcm: all.buffer, epoch };
}

/** The server has no such talk, or this page is signed out: either way the microphone closes now. */
const isOver = (status?: number): boolean => status === 404 || status === 401;

async function pump(r: Run): Promise<void> {
    if (r.sending || !r.id) return;
    r.sending = true;
    while (r.queue.length && run === r && get().phase === 'live') {
        const chunk = nextSound(r);
        const one = new AbortController();
        const limit = setTimeout(() => one.abort(), SEND_MS);
        try {
            const res = await api.talkAudio(r.id, chunk.pcm, chunk.epoch, one.signal, playedMs(r));
            // Answered after the End the learner pressed: nothing went wrong.
            if (isOver(res.status)) { if (r.held !== 'end') pageGone(r); break; }
        } catch {
            // A send that stalled: what queued behind it is old by now.
            r.queue.length = 0;
        } finally { clearTimeout(limit); }
    }
    r.sending = false;
}

function closeMic(r: Run): void {
    r.micGen++;
    level = 0;
    r.queue.length = 0;
    const m = r.mic;
    r.mic = null;
    if (!m) return;
    m.node.port.onmessage = null;
    try { m.source.disconnect(); m.node.disconnect(); } catch { /* gone */ }
    for (const track of m.stream.getTracks()) track.stop();
}

/** Whether the page may use the microphone, or the browser asks first (`prompt`). */
async function micPermission(): Promise<PermissionState | null> {
    try { return (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state; }
    catch { return null; /* the browser does not say */ }
}

/** Opens the microphone. The problem when it could not be. */
async function openMic(r: Run): Promise<TalkProblem | null> {
    // Not after End either: the talk is still shown until the server has answered.
    if (r.mic || r.held === 'end') return null;
    if (!navigator.mediaDevices?.getUserMedia) return { kind: 'mic-address' };
    const gen = ++r.micGen;
    let stream: MediaStream;
    try {
        // 'all' takes the tutor's own voice out of the microphone too; with `true` the browser need not. One
        // that does not know the word reads it as true.
        const echoCancellation = 'all' as unknown as boolean;
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (err) {
        return { kind: (err as { name?: string } | null)?.name === 'NotFoundError' ? 'mic-missing' : 'mic-blocked' };
    }
    const drop = () => { for (const track of stream.getTracks()) track.stop(); };
    if (run !== r || r.micGen !== gen) { drop(); return null; }
    try { await r.ctx.audioWorklet.addModule('/live-mic-worklet.js'); }
    catch (err) { drop(); throw err; }
    if (run !== r || r.micGen !== gen) { drop(); return null; }
    const node = new AudioWorkletNode(r.ctx, 'live-mic', { processorOptions: { gen } });
    const source = r.ctx.createMediaStreamSource(stream);
    const mute = r.ctx.createGain();
    mute.gain.value = 0;
    source.connect(node);
    // A node nothing listens to is never run: it plays into a silent gain.
    node.connect(mute).connect(r.ctx.destination);
    node.port.onmessage = (e: MessageEvent<{ samples: Float32Array }>) => {
        const { samples } = e.data;
        let sum = 0;
        for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
        const rms = Math.sqrt(sum / samples.length);
        level = Math.min(1, rms * 8);
        if (rms > VOICE_LEVEL) r.lastLoud = Date.now();
        if (get().phase !== 'live' || r.held !== 'no') return;
        r.queue.push({ pcm: toPcm16(samples, r.ctx.sampleRate).buffer as ArrayBuffer, epoch: r.epoch });
        if (r.queue.length > MAX_QUEUE) r.queue.splice(0, r.queue.length - MAX_QUEUE);
        void pump(r);
    };
    r.mic = { stream, node, source };
    // Unplugged, or taken away in the browser's own controls: said, and the talk goes on by typing.
    stream.getAudioTracks()[0]?.addEventListener('ended', () => {
        if (run !== r || r.mic?.stream !== stream) return;
        closeMic(r);
        set({ mic: false });
    });
    return null;
}

// ---- what the server says ---------------------------------------------------

const asTurn = (u: TalkUnsaved): TalkTurn => ({ key: `talk-${++turnKey}`, n: u.n, id: null, role: u.role, text: `${u.text}${u.cut ? ' …' : ''}`, changes: u.changes });
/** `turns` with exactly the ones the server names as unsaved: a turn it does not name is in the conversation. */
const settled = (turns: TalkTurn[], unsaved: TalkUnsaved[]): TalkTurn[] =>
    [...turns.filter(turn => turn.id !== null), ...unsaved.map(u => turns.find(turn => turn.id === null && turn.n === u.n) ?? asTurn(u))];

/** The screen stays on while they talk; a paused talk may wait for hours, so it follows the device's own rule. */
function screenOn(r: Run, on: boolean): void {
    if (on) r.screen ??= keepScreenOn();
    else { r.screen?.(); r.screen = null; }
}

/** The answers with prepared changes this page was told of: one it was told of and has shown is not told again. */
const toldPrepared = new Set<number>();
/** Said with a stored turn and with every state, so one that was missed is told by the next. */
function takePrepared(all: PreparedBox[] | undefined): void {
    const more = (all ?? []).filter(b => !toldPrepared.has(b.id));
    if (!more.length) return;
    for (const b of more) toldPrepared.add(b.id);
    set(s => ({ prepared: [...s.prepared, ...more] }));
}

function takeState(r: Run, s: TalkSessionState & { conversationId?: number | null }): boolean {
    // An answer that comes after the talk ended would bring it back.
    if (run !== r) return false;
    if (!takesOver(r.lastState, s)) return false;
    r.lastState = { id: s.id, seq: s.seq };
    r.epoch = s.epoch;
    set({ usd: s.usd, liveMs: s.liveMs, liveAt: Date.now(), limitUsd: s.limitUsd, moreUsd: s.moreUsd, linkUp: s.link, why: s.why });
    // Made while this page heard nothing.
    if (s.conversationId != null && s.conversationId !== get().conversationId) set(p => ({ conversationId: s.conversationId, kept: p.kept + 1 }));
    takePrepared(s.prepared);
    // Saved while this page heard nothing: the conversation holds them, under numbers it was not told.
    // A turn that ended after the server said this is not among them.
    const saved = (turn: TalkTurn) => turn.id === null && turn.n <= s.turns;
    if (!s.unsaved && get().turns.some(saved)) set(p => ({ turns: p.turns.filter(turn => !saved(turn)), kept: p.kept + 1 }));
    if (s.state === 'paused') {
        silence(r);
        closeMic(r);
        screenOn(r, false);
        r.script = [];
        set({ phase: 'paused', ...RUNNING });
    } else if (s.state === 'live' && r.held === 'no') {
        screenOn(r, true);
        set({ phase: 'live' });
        if (get().mic && !r.mic) void listen(r);
    } else if (s.state === 'live' && r.held === 'pause' && !r.goingOn) {
        // The pause never got there, and the talk is still billed.
        void sendPause(r);
    }
    return true;
}

/** The microphone on while the talk is live; switched off, with the reason, when it cannot be. */
async function listen(r: Run): Promise<void> {
    let problem: TalkProblem | null;
    try { problem = await openMic(r); } catch { problem = { kind: 'mic-missing' }; }
    if (run === r && problem) set({ mic: false, problem });
}

function onEvent(r: Run, e: TalkEvent): void {
    switch (e.type) {
        case 'state': takeState(r, e); return;
        // Listening and answering are time on the topic, as a video playing is.
        case 'audio': if (r.held === 'no' && get().phase === 'live') { reportFrameActivity(); play(r, e.data, e.at); } return;
        case 'said': if (r.deaf) return; r.script.push({ at: e.at, text: e.text }); showWords(r); return;
        case 'unsaid': {
            let left = e.length;
            r.script = r.script.map(piece => { const text = piece.text.slice(0, left); left -= text.length; return { ...piece, text }; }).filter(piece => piece.text);
            set(s => ({ said: s.said.slice(0, e.length) }));
            return;
        }
        case 'heard':
            reportFrameActivity();
            r.lastWords = Date.now();
            set(s => (e.next ? { next: s.next + e.text } : { heard: s.heard + e.text, half: !!e.half }));
            return;
        case 'kept':
            // Not before it is stored: until then there is nothing to press.
            if (e.id) takePrepared(e.prepared);
            // Shown already, and saved only now.
            if (get().turns.some(turn => turn.n === e.n)) {
                set(s => ({
                    turns: s.turns.map(turn => (turn.n === e.n ? { ...turn, id: e.id ?? null } : turn)),
                    conversationId: e.conversationId ?? s.conversationId, kept: s.kept + 1,
                }));
                return;
            }
            if (e.role === 'assistant') r.script = [];
            set(s => ({
                turns: [...s.turns, { key: `talk-${++turnKey}`, n: e.n, id: e.id ?? null, role: e.role, text: `${e.text}${e.cut ? ' …' : ''}`, changes: e.changes }],
                ...(e.role === 'user' ? { heard: '' } : { said: '' }),
                conversationId: e.conversationId ?? s.conversationId,
                kept: s.kept + 1,
            }));
            return;
        // Read again: a turn stored meanwhile is not among them.
        case 'words': {
            // The answer that was held may have ended while nothing was heard here.
            const same = e.said !== '' && e.said.startsWith(get().said);
            // What was said before is not timed any more: it is there at once.
            r.script = e.said ? [{ at: -1e9, text: e.said }] : [];
            set(s => ({ kept: s.kept + 1, turns: settled(s.turns, e.unsaved), heard: e.heard, said: e.said, next: e.next }));
            if (r.waiting && !e.held) { if (same) goOn(r); else silence(r); }
            return;
        }
        case 'open':
            r.script = [];
            set({ heard: e.heard, next: '', said: '', half: false }); return;
        case 'interrupted': silence(r); r.deaf = null; return;
        case 'hold': hold(r); return;
        case 'go-on': goOn(r); return;
        case 'searching': set({ looking: { tool: e.tool ?? '', query: e.query }, thinking: true }); r.lastWords = Date.now(); return;
        case 'searched': set({ looking: null }); r.lastWords = Date.now(); return;
        case 'error': r.failed = e.kind; return;
        case 'ended':
            finish(r, e.summary);
            // What the learner can put right is said as it is when a start is refused.
            if (r.failed !== 'key' && r.failed !== 'quota') return;
            set({ problem: { kind: 'server', text: '', reason: r.failed } });
            return;
    }
}

/** The learner moved: the tutor is told once they have stopped, one move after another, so the last one stands. */
export function talkPageMoved(after = PAGE_MS): void {
    const r = run;
    if (!r?.id) return;
    if (r.moved) clearTimeout(r.moved);
    r.moved = setTimeout(() => {
        r.moved = null;
        void tellPage(r);
    }, after);
}

async function tellPage(r: Run): Promise<void> {
    const page = readPage();
    const now = JSON.stringify(page);
    if (run !== r || r.telling || !page || now === r.page) return;
    r.telling = true;
    let after = 0;
    try { await api.talkPage(r.id!, page); r.page = now; }
    // It may have got there all the same, so going back to the page before is told too.
    catch { r.page = ''; after = PAGE_AGAIN_MS; }
    r.telling = false;
    // Moved on meanwhile, or it did not get there.
    if (run === r && !r.moved) talkPageMoved(after);
}

/** Follows the talk's events; a dropped stream is picked up again while the talk runs. */
async function follow(r: Run): Promise<void> {
    const id = r.id!;
    let alive = Date.now();
    while (run === r) {
        // One try at the stream, given up when the limit comes, also while it waits for an answer.
        const attempt = new AbortController();
        const stop = () => attempt.abort();
        r.events.signal.addEventListener('abort', stop);
        const limit = setTimeout(stop, Math.max(0, GIVE_UP_MS - (Date.now() - alive)) + 1);
        try {
            // Past the first bytes the stream's own silence limit ends a try that stalls.
            for await (const e of api.talkEvents(id, attempt.signal, { onBytes: () => { alive = Date.now(); clearTimeout(limit); } })) {
                if (run !== r) return;
                onEvent(r, e);
            }
        } catch (err) {
            if (run !== r) return;
            if (isOver((err as { status?: number } | null)?.status)) return pageGone(r);
        } finally {
            clearTimeout(limit);
            r.events.signal.removeEventListener('abort', stop);
        }
        if (run !== r) return;
        if (Date.now() - alive > GIVE_UP_MS) return pageGone(r);
        set({ linkUp: false });
        await new Promise(res => setTimeout(res, 1000));
        // Turns stored while nothing was heard are read with the conversation.
        set(s => ({ kept: s.kept + 1 }));
    }
}

/** The page lost the talk. The server may still run it, or knows what became of its last words. */
function pageGone(r: Run): void {
    if (run !== r) return;
    finish(r, { why: 'page-gone' });
    void endOnServer(r.id!);
}

/**
 * The talk is over: everything it held is let go, once. `lost`, or else `unsaved`, is the server's word on
 * the last turns; with neither, all that is not known to be saved is kept as words that may be lost.
 */
function finish(r: Run, sum: { why: string; liveMs?: number; usd?: number; unsaved?: number; lost?: TalkUnsaved[] } | null): void {
    if (run !== r) return;
    const sure = sum?.lost !== undefined || sum?.unsaved !== undefined;
    // End's answer can overtake the stream, which is let go of below: what it says of the last words is settled first.
    if (sum?.lost) { const { lost } = sum; set(s => ({ turns: settled(s.turns, lost) })); }
    else if (sum && !sure) {
        const { heard, said, next } = get();
        const open = ([['user', heard], ['assistant', said], ['user', next]] as const).filter(([, text]) => text.trim());
        // No number of the server's: these are the page's own.
        set(s => ({ turns: [...s.turns, ...open.map(([role, text]) => asTurn({ n: -(turnKey + 1), role, text: text.trim(), cut: false }))] }));
    }
    silence(r);
    closeMic(r);
    run = null;
    clearInterval(r.beat);
    clearInterval(r.words);
    if (r.moved) clearTimeout(r.moved);
    r.events.abort();
    for (const f of r.letGo) f();
    // The voice fades out first.
    setTimeout(() => void r.ctx.close().catch(() => { }), FADE_S * 2000);
    set(s => ({
        phase: 'idle', askingMic: false, ...RUNNING, kept: s.kept + 1,
        lost: [...s.lost, ...s.turns.filter(turn => turn.id === null && (turn.text.trim() || turn.changes)).map(turn => ({ ...turn, talk: r.id, sure }))],
        over: sum ? { why: sum.why, liveMs: sum.liveMs ?? 0, usd: sum.usd ?? s.usd } : null,
        status: s.status && { ...s.status, running: false },
    }));
    goOnHere();
}

/** Trying again, or going on after a talk that broke off, is in the conversation that talk was kept in. */
function goOnHere(): void {
    if (lastStart) lastStart.conversationId = get().conversationId;
}

/** Whose turn it is, from what was heard and how quiet it is: the engine says nothing between the two. */
function beat(r: Run): void {
    const s = get();
    if (s.phase !== 'live' || s.speaking || r.waiting) return;
    const since = Date.now() - r.lastWords;
    const waiting = !s.half && r.lastWords > 0 && (s.heard !== '' || s.looking !== null || s.turns[s.turns.length - 1]?.role === 'user')
        && Date.now() - r.lastLoud > TURN_OVER_MS && (s.thinking || since > 300) && since < THINKING_MS;
    if (waiting !== s.thinking) set({ thinking: waiting });
}

// ---- what the learner does --------------------------------------------------

/** What the talk is about: a topic, or the card in view in the feed. */
export type TalkAbout = { nodeId: number } | { feedItemId: number };

/** The last start, for the press that tries it again. */
let lastStart: { about: TalkAbout; conversationId: number | null } | null = null;

/** `first`: what has to happen before the talk is asked for, once the press has opened the sound. */
export async function startTalk(about: TalkAbout, conversationId: number | null = null, first?: () => Promise<unknown>): Promise<void> {
    if (run) return;
    lastStart = { about, conversationId };
    lastTalk = null;
    // Made inside the press: a context made later may not be allowed to play.
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    const r: Run = {
        id: null, epoch: 0, ctx, mic: null, micGen: 0, voices: [], out: null, playhead: 0, played: 0, came: 0, waiting: null, deaf: null, pausedAt: null, script: [], quiet: null, queue: [], sending: false,
        events: new AbortController(), screen: null, failed: '', lastState: null, held: 'no', ending: null, pausing: null, goingOn: false, lastLoud: 0, lastWords: 0,
        page: '', telling: false, moved: null,
        beat: setInterval(() => beat(r), 200), words: setInterval(() => showWords(r), WORDS_MS), letGo: [],
    };
    run = r;
    set({ begun: get().begun + 1, phase: 'starting', title: '', nodeId: null, feedItemId: 'feedItemId' in about ? about.feedItemId : null, conversationId, why: '', usd: 0, liveMs: 0, liveAt: Date.now(), limitUsd: get().status?.limitUsd ?? 0, linkUp: true, mic: true, turns: [], draft: null, problem: null, over: null, ...RUNNING });
    r.letGo.push(holdReload('talk'), () => screenOn(r, false));
    screenOn(r, true);
    // The conversation is kept as it was said, so leaving the page ends the talk and loses nothing.
    const gone = () => { if (r.id) void api.talkControl(r.id, 'end', true, playedMs(r)).catch(() => { }); };
    document.addEventListener('visibilitychange', pauseIfAway);
    window.addEventListener('pagehide', gone);
    r.letGo.push(() => { document.removeEventListener('visibilitychange', pauseIfAway); window.removeEventListener('pagehide', gone); });

    const permission = micPermission();
    void permission.then(state => { if (state === 'prompt' && run === r && !r.mic) set({ askingMic: true }); });
    const opening = openMic(r).catch((): TalkProblem => ({ kind: 'mic-missing' }));
    // Where the page may use the microphone, the engine is asked for while it opens. Otherwise after it: a refusal
    // costs nothing. So too with something to do `first`: another talk is not ended for one that cannot listen.
    const starting = (async () => {
        if ((first || await permission !== 'granted') && await opening) return null;
        if (run !== r) return null;
        await first?.();
        if (run !== r) return null;
        const page = readPage();
        r.page = JSON.stringify(page);
        const s = await api.talkStart(about, conversationId, r.events.signal, page);
        if (run === r) return s;
        void api.talkControl(s.id, 'end').catch(() => { });
        return null;
    })();
    // Told below, once the microphone has had its say.
    starting.catch(() => { });
    const problem = await opening;
    if (run !== r) return;
    set({ askingMic: false });
    if (problem) {
        // The server may have begun already.
        void starting.then(s => s && api.talkControl(s.id, 'end')).catch(() => { });
        finish(r, null);
        set({ problem });
        return;
    }
    try {
        const s = await starting;
        if (!s || run !== r) return;
        r.id = lastTalk = s.id;
        set({ title: s.title, nodeId: s.nodeId });
        takeState(r, s);
        void follow(r);
        // Gone to another page while it was starting.
        talkPageMoved();
        // Put away while it was starting: nothing told the page since.
        pauseIfAway();
    } catch (err) {
        if (run !== r) return;
        finish(r, null);
        // The conversation was deleted meanwhile: trying again begins a new one.
        if ((err as { status?: number } | null)?.status === 404 && lastStart) { lastStart.conversationId = null; set({ conversationId: null }); }
        const data = (err as { data?: { reason?: string; talk?: number | null } } | null)?.data;
        set({ problem: { kind: 'server', text: failureText(err, ''), reason: data?.reason, talk: data?.talk } });
    }
}

/** Starts the talk that did not start, or broke off, from the same press. */
export function retryTalk(): void {
    if (lastStart) void startTalk(lastStart.about, lastStart.conversationId);
    else set({ problem: null });
}

/** Ends the talk another tab or device runs, and starts the one asked for here. */
export async function takeOverTalk(): Promise<void> {
    const { problem } = get();
    const which = problem?.kind === 'server' ? problem.talk ?? null : null;
    if (lastStart) await startTalk(lastStart.about, lastStart.conversationId, () => api.talkEndRunning(which).catch(() => { }));
    else set({ problem: null });
}

/** A phone put away stops the page, and nobody should be heard from a pocket. */
function pauseIfAway(): void {
    if (document.visibilityState === 'hidden' && !hasPhysicalKeyboard()) void pauseTalk();
}

export async function pauseTalk(): Promise<void> {
    const r = run;
    if (!r?.id || get().phase !== 'live' || r.held === 'end') return;
    // Held from the press on, whether or not the server hears it at once.
    r.held = 'pause';
    r.pausedAt = playedMs(r);
    silence(r);
    closeMic(r);
    screenOn(r, false);
    r.script = [];
    set({ phase: 'paused', why: 'learner', ...RUNNING });
    await sendPause(r);
}

/** Tells the server of the pause, three times if need be; again whenever it still calls the talk live (`takeState`). */
function sendPause(r: Run): Promise<void> {
    r.pausing ??= tryPause(r).finally(() => { r.pausing = null; });
    return r.pausing;
}

async function tryPause(r: Run): Promise<void> {
    for (let tries = 0; tries < 3 && run === r && r.held === 'pause' && !r.goingOn; tries++) {
        try { const s = await api.talkControl(r.id!, 'pause', false, r.pausedAt); if (r.held === 'pause') takeState(r, s); return; }
        catch (err) {
            if ((err as { status?: number } | null)?.status === 404) return pageGone(r);
            if (!r.goingOn) await new Promise(res => setTimeout(res, 2000));
        }
    }
}

export async function resumeTalk(): Promise<void> {
    const r = run;
    if (!r?.id || get().phase !== 'paused' || r.goingOn) return;
    r.goingOn = true;
    const atLimit = get().why === 'limit';
    set({ problem: null });
    // A phone stops the sound of a page that was put away; the press may start it again.
    void r.ctx.resume().catch(() => { });
    await r.pausing;
    r.goingOn = false;
    // Ended meanwhile.
    if (run !== r || r.held === 'end') return;
    // The pause turned out to be at the limit: more money is a press of its own.
    if (!atLimit && get().why === 'limit') return;
    r.held = 'no';
    r.lastWords = 0;
    try {
        takeState(r, await api.talkControl(r.id, 'resume'));
        // Put away while it was on its way.
        if (run === r) pauseIfAway();
    }
    catch (err) {
        if ((err as { status?: number } | null)?.status === 404) return pageGone(r);
        // Its stream may have said meanwhile that the talk goes on: only the answer was lost.
        if (run !== r || r.held !== 'no') return;
        if (get().phase !== 'paused') return pauseIfAway();
        // Still paused as shown: a server that did go on is told so, and the microphone stays off.
        r.held = 'pause';
        set({ problem: { kind: 'server', text: failureText(err, '') } });
    }
}

export async function endTalk(): Promise<void> {
    if (run) await (run.ending ??= tryEnd(run));
}

async function tryEnd(r: Run): Promise<void> {
    // Nothing more is captured or played from the press on.
    r.held = 'end';
    const heard = playedMs(r);
    silence(r);
    closeMic(r);
    if (!r.id) return finish(r, null);
    try {
        const s = await api.talkControl(r.id, 'end', false, heard);
        // Ended by itself while the answer was on its way: the answer still names what was lost.
        if (run !== r) return settleLost(r.id, s);
        // Its last words may have made the conversation.
        if (s.conversationId !== null) set({ conversationId: s.conversationId });
        takePrepared(s.prepared);
        finish(r, { why: 'learner', liveMs: s.liveMs, usd: s.usd, unsaved: s.unsaved, lost: s.lost });
    } catch {
        finish(r, { why: 'learner' });
        void endOnServer(r.id);
    }
}

/** A lost turn the learner is told of: words that may be lost can be copied, a change alone waits for the server's word while there may be one. */
export const lostShown = (turn: LostTurn): boolean => turn.sure || !!turn.open || turn.text.trim() !== '';

/** Some twenty minutes. */
const END_TRIES = 45;
/** Ends the talk on the server when the press did not get there: until it does, or the server notices that
 *  no page follows, the engine is still billed. Its answer also tells of changes that wait. Asked on, more
 *  slowly, and without end while the page holds words that only the answer can call saved or lost. */
async function endOnServer(id: string): Promise<void> {
    for (let tries = 0; tries < END_TRIES || get().lost.some(turn => turn.talk === id && !turn.sure); tries++) {
        try {
            settleLost(id, await api.talkControl(id, 'end'));
            return;
        }
        catch (err) {
            // Signed out, the server ends the talk by itself once no page follows it.
            if (isOver((err as { status?: number } | null)?.status)) {
                set(s => ({ lost: s.lost.map(turn => (turn.talk === id && !turn.sure ? { ...turn, open: true } : turn)) }));
                return;
            }
            await new Promise(res => setTimeout(res, tries < 5 ? 3000 : 30_000));
        }
    }
}

/** Talks whose lost words the learner put away: an answer that comes later does not bring them back. */
const putAway = new Set<string | null>();

/** The server's word, come after the page let go of the talk, on which of its last turns were lost. */
function settleLost(id: string, s: TalkShown): void {
    const before = get();
    // Of a talk whose words were put away, only what the learner was not told of then.
    const names = (s.lost ?? []).filter(u => !putAway.has(id) || before.lost.some(turn => turn.talk === id && turn.n === u.n));
    takePrepared(s.prepared);
    const lost = settled(before.lost.filter(turn => turn.talk === id), names).filter(turn => turn.text.trim() || turn.changes).map(turn => ({ ...turn, talk: id, sure: true }));
    set({
        lost: [...before.lost.filter(turn => turn.talk !== id), ...lost],
        ...(lastTalk === id ? {
            turns: [...before.turns.filter(turn => turn.id !== null), ...lost],
            conversationId: s.conversationId ?? before.conversationId, kept: before.kept + 1,
        } : {}),
    });
    if (lastTalk === id) goOnHere();
}

/** Cuts the answer off here at once, and tells how far it was heard: `send` takes that to the server. */
function cutOff<T>(r: Run, send: (heard: number | null) => Promise<T>): Promise<T> {
    const heard = playedMs(r);
    silence(r);
    const mine = r.deaf = {};
    const sending = send(heard);
    const over = () => { if (r.deaf === mine) r.deaf = null; };
    void sending.then(over, over);
    return sending;
}

/** The tutor falls silent; the talk goes on. */
export function hushTalk(): void {
    const r = run;
    if (r?.id) void cutOff(r, heard => api.talkStop(r.id!, heard)).catch(() => { });
}

export function switchMic(on: boolean): void {
    const r = run;
    if (!r) return;
    set({ mic: on, problem: null });
    if (on) { if (get().phase === 'live') void listen(r); return; }
    const spoke = r.mic !== null && Date.now() - r.lastLoud < TURN_OVER_MS;
    closeMic(r);
    // Switched off in the middle of a sentence: the engine hears it end, or it would wait for more.
    if (spoke && r.id && get().phase === 'live') void api.talkAudio(r.id, new ArrayBuffer(48_000), r.epoch).catch(() => { });
}

/** What was sent from a talk's field and is on its way to it: a talk may end before the answer comes, and the next one may hold the same words. */
const onTheWay = new Set<{ talk: string; text: string; said: Promise<boolean> }>();

/** A turn typed instead of said. False when it did not reach the talk, with the reason shown. */
export async function sayInTalk(text: string): Promise<boolean> {
    const r = run;
    if (!r?.id || !text.trim()) return false;
    const typed = get().draft;
    const sending = cutOff(r, heard => api.talkSay(r.id!, text, heard));
    if (typed?.trim() === text.trim()) {
        const mine = { talk: r.id, text: text.trim(), said: sending.then(() => true, () => false) };
        onTheWay.add(mine);
        void mine.said.then(() => onTheWay.delete(mine));
    }
    try { await sending; }
    catch (err) { if (run === r) set({ problem: { kind: 'server', text: failureText(err, '') } }); return false; }
    r.lastWords = Date.now();
    r.lastLoud = 0;
    // Anything changed in the field meanwhile stays, down to a space.
    const left = (s: Talk) => ({ draft: s.draft === typed && typed?.trim() === text.trim() ? null : s.draft });
    if (run === r) set(s => ({ problem: null, ...left(s) }));
    // The talk ended meanwhile and its field is not read yet: the tutor has these words already.
    else if (run === null && lastTalk === r.id) set(left);
    return true;
}

/** What is in the talk's field. Emptied while paused it is still the field in use, so it stays. */
export const typeInTalk = (text: string) => set(s => ({ draft: text || (s.phase === 'paused' ? '' : null) }));

/** A question another screen hands to the talk: one it does not take now waits in its field. False when the talk is over. */
export async function askInTalk(text: string): Promise<boolean> {
    const r = run;
    if (await sayInTalk(text)) return true;
    if (!r || run !== r) return false;
    set(s => ({ draft: s.draft?.trim() ? `${s.draft} ${text}` : text }));
    return true;
}

/** What the field still held when the talk ended, once. `said` is there when it is still on its way to the tutor: true when it did get there. */
export function takeTalkDraft(): { text: string; said: Promise<boolean> | null } {
    const text = get().draft?.trim() ?? '';
    if (get().draft !== null) set({ draft: null });
    return { text, said: [...onTheWay].reverse().find(one => one.talk === lastTalk && one.text === text)?.said ?? null };
}

/** What the lines about prepared changes speak of: while a talk runs the assistant stays on it, so only its own. */
const speaksOf = (s: Talk) => (b: PreparedBox) => s.phase === 'idle' || b.in === s.conversationId;
/** How many prepared changes the learner has yet to see. */
export const preparedCount = (s: Talk): number => s.prepared.filter(speaksOf(s)).reduce((n, b) => n + b.n, 0);
const dropPrepared = (gone: (b: PreparedBox) => boolean) => {
    if (!get().prepared.some(gone)) return;
    const prepared = get().prepared.filter(b => !gone(b));
    // With none left, a press for them is over too: it would open the next one by itself.
    set(prepared.length ? { prepared } : { prepared, showPrepared: false });
};
/** The learner put the line away. What it spoke of stays in its conversation. */
export const clearPrepared = () => { dropPrepared(speaksOf(get())); set({ showPrepared: false }); };
/** The learner has these answers in view, or they are no longer there. */
export const preparedSeen = (ids: number[]) => dropPrepared(b => ids.includes(b.id));
/** Their conversation is gone, and the changes with it. */
export const forgetPreparedIn = (conversationId: number) => dropPrepared(b => b.in === conversationId);
useTalk.subscribe((s, was) => {
    if (s.prepared === was.prepared) return;
    try { sessionStorage.setItem(PREPARED_KEY, JSON.stringify(s.prepared)); } catch { /* private mode: they live for this page only */ }
});
export const showPrepared = () => set({ showPrepared: true });

export const clearTalkNotice = () => set({ problem: null, over: null });

/** The lost turns are put away: they leave the log too, where they would pass for kept. */
export function clearLostWords(): void {
    const lost = get().lost.filter(lostShown);
    const gone = new Set(lost.map(turn => turn.key));
    for (const turn of lost) putAway.add(turn.talk);
    if (gone.size) set(s => ({ lost: s.lost.filter(turn => !gone.has(turn.key)), turns: s.turns.filter(turn => !gone.has(turn.key)), kept: s.kept + 1 }));
}

// Only this page holds lost words: a reload by itself would take them away.
let letReload: (() => void) | null = null;
useTalk.subscribe(({ lost }) => {
    if (lost.length) letReload ??= holdReload('lost words');
    else { letReload?.(); letReload = null; }
});
