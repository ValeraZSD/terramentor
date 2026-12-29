// tools/live-session-gates.mjs — the live screen teacher's server side: the
// engine adapter, the session that relays it, and the routes the page uses.
//
// Run:  node tools/live-session-gates.mjs
//
// A live session sends the learner's microphone and one shared window to an AI
// engine and plays its voice back. The engine socket runs through this server,
// never from the page: the key stays in the credentials file, the outbound
// rules see the connection, the page's policy stays closed, and the server
// counts the live time itself. Against the real modules, a fake engine socket
// (nothing billed, nothing leaves the machine) and a scratch library, this
// asserts:
//
//   1. the tools the teacher may call (point, ring, arrow, label, sketch,
//      clear, look_closer, note, end_session) take what a mark is about in
//      words, or positions from 0 to 1000 across the shared picture, and a
//      call outside that, or with text too long, is refused with a reason the
//      model can read;
//   2. the learner's help level decides whether the engine may speak up on
//      what it sees: "only when I ask" turns it off;
//   3. the Gemini adapter's first message asks for a capped context window,
//      sharp frames, voice out, both transcripts, the tools as non-blocking,
//      and no thinking level that would refuse tool scheduling; the key goes in
//      a header, never in the address; audio, frames and tool answers have the
//      shapes the engine reads;
//   4. the adapter keeps the newest resumable handle, reconnects with it when
//      the engine says it is going away or the socket drops, holds the
//      learner's audio over the gap, and never reconnects after a refused key,
//      after a pause or after it was closed; a socket that opens after a newer
//      connect, a pause or a close took over is closed at once (two sockets
//      would be two sessions billed), and a handle older than Google keeps one
//      is dropped on resume;
//   5. the session draws a mark only on a page that is watching, answers the
//      engine with what it drew, counts each drawn mark as help, keeps notes
//      in the teacher's instructions (they outlive the context window), crops
//      the newest frame for a closer look, and passes at most one frame a
//      second; a picture from before a pause is neither sent nor cropped
//      after it, a close-up asked for as the session pauses is refused, and
//      a turn cut off by a pause is not counted as the next one;
//   5b. a mark described in words lands where a second model finds the thing
//      in the newest picture, never where the teacher guessed; a thing not
//      there draws nothing and the teacher is told; a sketch is drawn as
//      strokes; what that costs is counted; a call cancelled, cleared, paused
//      or overtaken by a password field draws nothing;
//   5c. the teacher can end the session itself: once its goodbye has been
//      heard, and not when the learner speaks first;
//   5d. a session pauses at its spending limit, and Resume allows as much again;
//   6. live time is counted by the server while the engine link is up, and
//      only then; a session whose page is gone is ended (a slow connect does
//      not count as gone), one with no change on screen and nothing heard for
//      10 minutes is paused, and so is one with nothing heard for 30 however
//      much its window moves, so nothing runs on the key unattended; a pause
//      reaches the page as a pause, a state says whether the link is up, and
//      the last change inside the frame gap goes by itself;
//   7. the routes: off until the Labs switch is on, refused with no Gemini
//      key (or one saved for another address), one session at a time, size
//      limits on audio and frames (a frame claiming more than 4096 px a side
//      is refused before anything decodes it), the Labs switch turned off ends
//      a running session, the key in no answer and no event, even when the
//      engine's refusal quotes it;
//   8. the outbound guard for the engine socket refuses a plain ws:, a private
//      or loopback host and credentials in the address;
//   9. the page refuses a whole-screen share (a window or a tab only), skips
//      frames that did not change, and turns microphone samples into 16 kHz
//      16-bit audio.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const ROOT = fileURLToPath(new URL('..', import.meta.url));

const scratch = mkdtempSync(join(tmpdir(), 'live-session-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
// The credentials file too: the route gates save a Gemini key, and an inherited SECRETS_PATH
// names the operator's real one.
process.env.SECRETS_PATH = join(scratch, 'test.secrets.json');
// The outbound guard is tested as it ships: an inherited ALLOW_PRIVATE_FETCH=1 (a LAN wiki) would
// let the refusal checks try real connections.
delete process.env.ALLOW_PRIVATE_FETCH;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 400)}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);
const tick = () => new Promise(r => setImmediate(r));
const settle = async (n = 5) => { for (let i = 0; i < n; i++) await tick(); };

const { LIVE_TOOLS, readToolCall } = await import('../server/live/tools.js');
const { HELP_LEVELS, DEFAULT_HELP_LEVEL, proactiveVideoFor, teacherInstructions } = await import('../server/live/instructions.js');
const { geminiEngine, GEMINI_LIVE_URL, GEMINI_KEY_ORIGIN } = await import('../server/live/gemini.js');
const { createLiveSession } = await import('../server/live/session.js');

// ---------------------------------------------------------------------------
section('1. the teacher\'s tools');
{
    const names = LIVE_TOOLS.map(t => t.name).sort();
    ok('the nine tools are offered', JSON.stringify(names) === JSON.stringify(['arrow', 'clear', 'end_session', 'label', 'look_closer', 'note', 'point', 'ring', 'sketch']), names);
    ok('every tool has a description and an object of parameters',
        LIVE_TOOLS.every(t => t.description.length > 20 && t.parameters?.type === 'object'));

    const ring = readToolCall('ring', { box: { top: 100, left: 200, bottom: 160, right: 420 }, why: 'The export button' });
    ok('a ring on a box is a mark', ring.kind === 'mark' && ring.mark.kind === 'ring' && ring.mark.box.left === 200 && ring.mark.why === 'The export button', JSON.stringify(ring));
    const swapped = readToolCall('ring', { box: { top: 160, left: 420, bottom: 100, right: 200 } });
    ok('a box given corner-first the other way round is put in order', swapped.kind === 'mark' && swapped.mark.box.top === 100 && swapped.mark.box.right === 420, JSON.stringify(swapped));
    ok('a box with no area is refused', !!readToolCall('ring', { box: { top: 100, left: 200, bottom: 100, right: 420 } }).error);
    ok('a position past 1000 is refused', !!readToolCall('point', { at: { x: 1400, y: 10 } }).error);
    ok('a position that is not a number is refused', !!readToolCall('point', { at: { x: 'left', y: 10 } }).error);
    const point = readToolCall('point', { at: { x: 500, y: 250.4 } });
    ok('a point is a mark with whole positions', point.kind === 'mark' && point.mark.at.x === 500 && point.mark.at.y === 250, JSON.stringify(point));
    const arrow = readToolCall('arrow', { from: { x: 10, y: 10 }, to: { x: 600, y: 700 } });
    ok('an arrow keeps both ends', arrow.kind === 'mark' && arrow.mark.from.x === 10 && arrow.mark.to.y === 700);
    ok('a label needs its words', !!readToolCall('label', { at: { x: 10, y: 10 } }).error);
    ok('a label longer than a caption is refused', !!readToolCall('label', { at: { x: 10, y: 10 }, text: 'x'.repeat(200) }).error);
    const timed = readToolCall('point', { at: { x: 1, y: 1 }, seconds: 9000 });
    ok('a mark stays at most five minutes', timed.kind === 'mark' && timed.mark.seconds === 300, JSON.stringify(timed));
    ok('a mark with no time given gets one', readToolCall('point', { at: { x: 1, y: 1 } }).mark.seconds > 0);
    ok('clear with no id clears all', readToolCall('clear', {}).kind === 'clear' && readToolCall('clear', {}).id === null);
    ok('clear names one mark', readToolCall('clear', { id: 'm3' }).id === 'm3');
    const look = readToolCall('look_closer', { box: { top: 0, left: 0, bottom: 500, right: 500 } });
    ok('look_closer takes a box', look.kind === 'look' && look.box.bottom === 500);
    ok('a note keeps its words', readToolCall('note', { text: 'Tried unlinking twice' }).text === 'Tried unlinking twice');
    ok('an empty note is refused', !!readToolCall('note', { text: '   ' }).error);
    const named = readToolCall('ring', { what: 'the blue Export button, top right' });
    ok('a ring needs only words for what it goes round', named.kind === 'mark' && !named.mark.box && named.find?.[0]?.what === 'the blue Export button, top right' && named.mark.why === 'the blue Export button, top right', JSON.stringify(named));
    const near = readToolCall('ring', { what: 'the sun', box: { top: 100, left: 200, bottom: 200, right: 400 } });
    ok('a place given with the words is kept as a rough one', near.find?.[0]?.near?.x === 300 && near.find[0].near.y === 150 && near.mark.box.left === 200, JSON.stringify(near));
    ok('a mark with neither words nor a place is refused', ['ring', 'point', 'arrow'].every(n => !!readToolCall(n, {}).error) && !!readToolCall('label', { text: 'Hat' }).error);
    const drag = readToolCall('arrow', { from_what: 'the clip', to_what: 'the timeline' });
    ok('an arrow takes both its ends in words', drag.find?.length === 2 && drag.find.some(f => f.end === 'from' && f.what === 'the clip') && drag.find.some(f => f.end === 'to' && f.what === 'the timeline'), JSON.stringify(drag));
    const draw = readToolCall('sketch', { what: 'a butterfly', where: 'in the empty sky, left of the sun' });
    ok('a sketch takes what and where in words', draw.kind === 'sketch' && draw.what === 'a butterfly' && draw.where.startsWith('in the empty sky') && draw.seconds > 60, JSON.stringify(draw));
    ok('a sketch of nothing is refused', !!readToolCall('sketch', { where: 'in the sky' }).error);
    ok('end_session needs nothing, with or without arguments', readToolCall('end_session', {}).kind === 'end' && readToolCall('end_session', undefined).kind === 'end');
    ok('the teacher is told that only it sees a close-up', /only you see/i.test(LIVE_TOOLS.find(t => t.name === 'look_closer').description));
    ok('an unknown tool is refused by name', /unknown/i.test(readToolCall('click', {}).error || ''));
    ok('arguments that are not an object are refused', !!readToolCall('point', null).error);
}

// ---------------------------------------------------------------------------
section('2. help levels');
{
    ok('three levels, "when I\'m stuck" by default', HELP_LEVELS.length === 3 && HELP_LEVELS.includes(DEFAULT_HELP_LEVEL) && DEFAULT_HELP_LEVEL === 'stuck');
    ok('"only when I ask" does not let the engine speak up on what it sees', proactiveVideoFor('ask') === false);
    ok('"when I\'m stuck" and "coach me" do', proactiveVideoFor('stuck') === true && proactiveVideoFor('coach') === true);
    const texts = HELP_LEVELS.map(l => teacherInstructions({ level: l }));
    ok('each level gives the teacher different instructions', new Set(texts).size === 3);
    const withNotes = teacherInstructions({ level: 'stuck', notes: ['Learner mixes up J-cut and L-cut'] });
    for (const where of ['copy', 'window']) {
        const told = teacherInstructions({ level: 'ask', where });
        ok(`(${where}) the teacher knows it can end the session, and claims nothing before the answer says so`, /end_session/.test(told) && /never say .* before its answer/i.test(told), told);
    }
    ok('notes ride in the instructions', withNotes.includes('Learner mixes up J-cut and L-cut'));
}

// ---------------------------------------------------------------------------
// A stand-in for the engine's WebSocket: the same events and methods the
// adapter uses, the server's side played by the test.
class FakeSocket {
    static all = [];
    constructor(url, init) {
        this.url = url; this.init = init; this.sent = []; this.readyState = 0; this.listeners = {}; this.closedByClient = false;
        FakeSocket.all.push(this);
        queueMicrotask(() => { if (this.readyState === 0) { this.readyState = 1; this.emit('open', {}); } });
    }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(f => f !== fn); }
    emit(type, e) { for (const fn of [...(this.listeners[type] || [])]) fn(e); }
    send(text) { if (this.readyState !== 1) throw new Error('not open'); this.sent.push(JSON.parse(text)); }
    close(code = 1000, reason = '') {
        if (this.readyState >= 2) return;
        this.closedByClient = true; this.readyState = 3;
        queueMicrotask(() => this.emit('close', { code, reason, wasClean: true }));
    }
    say(obj) { this.emit('message', { data: JSON.stringify(obj) }); }
    sayBinary(obj) { this.emit('message', { data: new TextEncoder().encode(JSON.stringify(obj)).buffer }); }
    drop(code, reason = '') { this.readyState = 3; this.emit('close', { code, reason, wasClean: false }); }
    setup() { return this.sent.find(m => m.setup)?.setup; }
}
const lastSocket = () => FakeSocket.all[FakeSocket.all.length - 1];

const KEY = 'AIzaFAKE-live-session-gate-key-0042';
function makeEngine({ open = (url, init) => new FakeSocket(url, init), now } = {}) {
    const events = [];
    const engine = geminiEngine({
        key: KEY,
        open,
        onEvent: (e) => events.push(e),
        retryDelaysMs: [0, 0, 0],
        ...(now ? { now } : {}),
    });
    return { engine, events };
}
const config = { instructions: 'Teach.', tools: LIVE_TOOLS, proactiveVideo: true };

section('3. the Gemini adapter: what it sends');
{
    FakeSocket.all = [];
    const { engine, events } = makeEngine();
    let started = false;
    const p = engine.start(config).then(() => { started = true; });
    await settle();
    const s = lastSocket();
    ok('it opens the engine\'s live address', s.url.startsWith(GEMINI_LIVE_URL) && GEMINI_LIVE_URL.startsWith('wss://generativelanguage.googleapis.com/'), s.url);
    ok('the key is not in the address', !s.url.includes(KEY));
    const header = Object.entries(s.init?.headers || {}).find(([k]) => k.toLowerCase() === 'x-goog-api-key');
    ok('the key goes in a header', header?.[1] === KEY);
    const setup = s.setup();
    ok('the first message is the setup', !!setup && s.sent[0].setup === setup);
    ok('it names the live model', setup.model === 'models/gemini-4-live', setup.model);
    ok('it asks for voice out', JSON.stringify(setup.generationConfig?.responseModalities) === '["AUDIO"]');
    ok('frames at the sharp resolution small text needs', setup.generationConfig?.mediaResolution === 'MEDIA_RESOLUTION_HIGH');
    const trigger = Number(setup.contextWindowCompression?.triggerTokens);
    const target = Number(setup.contextWindowCompression?.slidingWindow?.targetTokens);
    ok('the context window is capped (each turn is billed for all of it)', trigger > 0 && trigger <= 32000 && target > 0 && target < trigger, JSON.stringify(setup.contextWindowCompression));
    const level = setup.generationConfig?.thinkingConfig?.thinkingLevel;
    ok('no thinking level that refuses tool scheduling', level === undefined || level === 'MINIMAL', level);
    const decl = setup.tools?.[0]?.functionDeclarations || [];
    ok('every tool is declared', decl.length === LIVE_TOOLS.length);
    ok('every tool is non-blocking (the teacher keeps talking while it draws)', decl.every(d => d.behavior === 'NON_BLOCKING'));
    ok('both transcripts are asked for', !!setup.inputAudioTranscription && !!setup.outputAudioTranscription);
    ok('speaking up on what it sees follows the help level', setup.proactivity?.proactiveVideo === true);
    ok('resumption is asked for from the start', !!setup.sessionResumption && !setup.sessionResumption.handle);
    ok('the instructions are the system instruction', setup.systemInstruction?.parts?.[0]?.text === 'Teach.');
    ok('start waits for the engine to be ready', started === false);
    s.say({ setupComplete: {} });
    await p;
    ok('start resolves once the setup is complete', started === true);
    ok('the link is reported up', events.some(e => e.type === 'link' && e.up === true));

    engine.audio(Buffer.from([1, 2, 3, 4]));
    const audio = s.sent.at(-1)?.realtimeInput?.audio;
    ok('microphone audio is 16 kHz PCM, base64', audio?.mimeType === 'audio/pcm;rate=16000' && audio?.data === Buffer.from([1, 2, 3, 4]).toString('base64'), JSON.stringify(s.sent.at(-1)));
    engine.frame(Buffer.from([0xff, 0xd8, 0xff]));
    const video = s.sent.at(-1)?.realtimeInput?.video;
    ok('a frame is a JPEG', video?.mimeType === 'image/jpeg' && video?.data === Buffer.from([0xff, 0xd8, 0xff]).toString('base64'));
    engine.answer('call-1', 'ring', { shown: 'yes' }, 'SILENT');
    const fr = s.sent.at(-1)?.toolResponse?.functionResponses?.[0];
    ok('a tool answer carries its id and name', fr?.id === 'call-1' && fr?.name === 'ring');
    ok('its scheduling rides beside the response, where Gemini reads it', fr?.scheduling === 'SILENT' && fr?.response?.shown === 'yes' && !('scheduling' in fr.response), JSON.stringify(fr));
    engine.instruct('Teach again, with notes.');
    const cu = s.sent.at(-1)?.contextUpdate;
    ok('new instructions go as a context update, not a new session', cu?.systemInstruction?.parts?.[0]?.text === 'Teach again, with notes.' && FakeSocket.all.length === 1);

    section('3b. the Gemini adapter: what it hears');
    const pcm = Buffer.from([9, 9, 9, 9]).toString('base64');
    s.say({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: pcm } }] }, outputTranscription: { text: 'Look at the ' } } });
    s.sayBinary({ serverContent: { inputTranscription: { text: 'how do I unlink' } } });
    s.say({ serverContent: { interrupted: true } });
    s.say({ serverContent: { turnComplete: true } });
    s.say({ toolCall: { functionCalls: [{ id: 'a', name: 'point', args: { at: { x: 1, y: 2 } } }, { id: 'b', name: 'note', args: { text: 'n' } }] } });
    s.say({ toolCallCancellation: { ids: ['a'] } });
    s.say({ usageMetadata: { promptTokenCount: 1200, responseTokenCount: 80, totalTokenCount: 1280 } });
    const kinds = events.map(e => e.type);
    ok('the teacher\'s voice comes through as 24 kHz audio', events.some(e => e.type === 'audio' && e.data === pcm));
    ok('what the teacher says is transcribed', events.some(e => e.type === 'said' && e.text === 'Look at the '));
    ok('what the learner says is transcribed (a binary frame too)', events.some(e => e.type === 'heard' && e.text === 'how do I unlink'));
    ok('an interruption is passed on', kinds.includes('interrupted'));
    ok('a finished turn is passed on', kinds.includes('turn'));
    const tools = events.filter(e => e.type === 'tool');
    ok('each tool call is its own event with id, name and arguments', tools.length === 2 && tools[0].id === 'a' && tools[0].args.at.y === 2 && tools[1].name === 'note');
    ok('a cancelled tool call is passed on', events.some(e => e.type === 'cancel' && e.ids[0] === 'a'));
    ok('token counts are passed on as the engine gave them', events.some(e => e.type === 'usage' && e.usage.promptTokenCount === 1200));
    engine.close();
}

section('4. the Gemini adapter: reconnecting');
{
    FakeSocket.all = [];
    const { engine, events } = makeEngine();
    const p = engine.start(config);
    await settle();
    FakeSocket.all[0].say({ setupComplete: {} });
    await p;
    const first = FakeSocket.all[0];
    first.say({ sessionResumptionUpdate: { newHandle: 'h-1', resumable: true } });
    first.say({ sessionResumptionUpdate: { newHandle: '', resumable: false } });
    first.say({ goAway: { timeLeft: '10s' } });
    await settle();
    ok('going away opens a second socket', FakeSocket.all.length === 2);
    const second = FakeSocket.all[1];
    ok('it resumes with the newest resumable handle', second.setup()?.sessionResumption?.handle === 'h-1', JSON.stringify(second.setup()?.sessionResumption));
    ok('the old socket is closed', first.readyState === 3);
    engine.audio(Buffer.from([5, 5]));
    ok('audio during the gap is not sent before the engine is ready', !second.sent.some(m => m.realtimeInput));
    second.say({ setupComplete: {} });
    await settle();
    ok('the held audio follows once it is ready', second.sent.some(m => m.realtimeInput?.audio?.data === Buffer.from([5, 5]).toString('base64')));
    ok('a reconnect is reported', events.some(e => e.type === 'link' && e.up === false) && events.filter(e => e.type === 'link' && e.up).length === 2);
    ok('going away is a planned swap, not a dropped link', events.filter(e => e.type === 'link' && e.up === false).every(e => e.planned === true));

    second.say({ sessionResumptionUpdate: { newHandle: 'h-2', resumable: true } });
    second.drop(1011, 'Internal error');
    await settle();
    ok('a dropped socket with a handle reconnects', FakeSocket.all.length === 3 && FakeSocket.all[2].setup()?.sessionResumption?.handle === 'h-2');
    ok('and that drop is not a planned one', events.filter(e => e.type === 'link' && e.up === false).at(-1)?.planned === undefined);
    FakeSocket.all[2].say({ setupComplete: {} });
    await settle();

    engine.pause();
    await settle();
    ok('pause closes the socket (nothing is billed while paused)', FakeSocket.all[2].readyState === 3);
    ok('pause is not followed by a reconnect', FakeSocket.all.length === 3);
    engine.audio(Buffer.from([7]));
    engine.resume();
    await settle();
    ok('resume opens a socket with the handle', FakeSocket.all.length === 4 && FakeSocket.all[3].setup()?.sessionResumption?.handle === 'h-2');
    FakeSocket.all[3].say({ setupComplete: {} });
    await settle();
    ok('audio spoken while paused is never sent', !FakeSocket.all[3].sent.some(m => m.realtimeInput?.audio?.data === Buffer.from([7]).toString('base64')));

    engine.reconfigure({ instructions: 'Only when asked.', proactiveVideo: false });
    await settle();
    const re = FakeSocket.all[4]?.setup();
    ok('a new help level that changes speaking up reconnects with the handle', re?.proactivity?.proactiveVideo === false && re?.sessionResumption?.handle === 'h-2' && re?.systemInstruction?.parts?.[0]?.text === 'Only when asked.');
    ok('and says that swap is planned', events.filter(e => e.type === 'link' && e.up === false).at(-1)?.planned === true);
    FakeSocket.all[4].say({ setupComplete: {} });
    await settle();
    engine.close();
    await settle();
    ok('close closes the socket', FakeSocket.all[4].readyState === 3);
    FakeSocket.all[4].emit('close', { code: 1006 });
    await settle();
    ok('nothing reconnects after close', FakeSocket.all.length === 5);
    ok('the end is reported once, with no error', events.filter(e => e.type === 'closed').length === 1 && !events.find(e => e.type === 'closed').error);
    ok('a setup that carried the newest instructions is followed by no update (the new level\'s too)', FakeSocket.all.length === 5 && FakeSocket.all.every(s => s.sent.every(m => !m.contextUpdate)));
}
{
    FakeSocket.all = [];
    const { engine, events } = makeEngine();
    const p = engine.start(config).then(() => null, (e) => e);
    await settle();
    // The engine's refusal quotes the key back, as a proxy or a future message might.
    FakeSocket.all[0].drop(1007, `API key not valid: ${KEY}. Please pass a valid API key.`);
    const err = await p;
    await settle();
    ok('a refused key fails the start, said as a key problem', err?.kind === 'key', err && JSON.stringify({ kind: err.kind, m: err.message }));
    ok('a refused key is never retried', FakeSocket.all.length === 1);
    ok('a refusal that quotes the key keeps its words, without the key', /API key not valid: \[key\]/.test(String(err?.message)) && !String(err?.message).includes(KEY), err?.message);
    const closed = events.find(e => e.type === 'closed');
    ok('the close is reported with its kind, without the key', closed?.error?.kind === 'key' && !JSON.stringify(closed).includes(KEY), JSON.stringify(closed));
}
{
    FakeSocket.all = [];
    const { engine, events } = makeEngine();
    const p = engine.start(config);
    await settle();
    FakeSocket.all[0].say({ setupComplete: {} });
    await p;
    FakeSocket.all[0].drop(1011, 'Deadline expired');
    await settle();
    ok('a dropped socket with no handle ends the session, with the reason', FakeSocket.all.length === 1 && events.some(e => e.type === 'closed' && e.error));
}
{
    FakeSocket.all = [];
    const { engine } = makeEngine();
    const p = engine.start(config).then(() => null, (e) => e);
    await settle();
    FakeSocket.all[0].drop(1008, 'You exceeded your current quota (RESOURCE_EXHAUSTED)');
    const err = await p;
    ok('a spent quota is said as such', err?.kind === 'quota', err?.kind);
}
{
    // Sockets that take their time to open: a reconnect starts, a pause and a
    // resume start another, and the first one opens last.
    FakeSocket.all = [];
    const pending = [];
    let deferred = false;
    const open = (url, init) => {
        if (!deferred) return new FakeSocket(url, init);
        return new Promise((resolve) => pending.push(() => resolve(new FakeSocket(url, init))));
    };
    const { engine } = makeEngine({ open });
    const p = engine.start(config);
    await settle();
    FakeSocket.all[0].say({ setupComplete: {} });
    await p;
    FakeSocket.all[0].say({ sessionResumptionUpdate: { newHandle: 'h-race', resumable: true } });
    deferred = true;
    FakeSocket.all[0].say({ goAway: { timeLeft: '1s' } });
    await settle();
    engine.pause();
    engine.resume();
    await settle();
    ok('two connects are waiting to open', pending.length === 2, pending.length);
    pending[1]();
    await settle();
    pending[0]();
    await settle();
    const late = FakeSocket.all[2], current = FakeSocket.all[1];
    ok('a socket that opens after a newer connect is closed at once', late?.closedByClient === true && !late.sent.length, late && JSON.stringify({ closed: late.closedByClient, sent: late.sent.length }));
    ok('the newer one carries the session', !!current?.setup() && current.setup().sessionResumption?.handle === 'h-race' && !current.closedByClient);
    ok('only one socket is open on the key', FakeSocket.all.filter(x => x.readyState === 1 && !x.closedByClient).length === 1);
    engine.close();
}
{
    // A pause longer than a handle lives: the session starts afresh.
    FakeSocket.all = [];
    let clock = 0;
    const { engine } = makeEngine({ now: () => clock });
    const p = engine.start(config);
    await settle();
    FakeSocket.all[0].say({ setupComplete: {} });
    await p;
    FakeSocket.all[0].say({ sessionResumptionUpdate: { newHandle: 'h-old', resumable: true } });
    engine.pause();
    engine.answer('c-short', 'point', { shown: 'a point' }, 'SILENT');
    clock += 100 * 60_000;
    engine.resume();
    await settle();
    ok('a resume within the handle\'s life keeps it', FakeSocket.all[1]?.setup()?.sessionResumption?.handle === 'h-old');
    FakeSocket.all[1].say({ setupComplete: {} });
    await settle();
    const answered = (sock) => sock.sent.filter(m => m.toolResponse).map(m => m.toolResponse.functionResponses[0].id);
    ok('an answer held over a short pause reaches the resumed session', answered(FakeSocket.all[1]).includes('c-short'), JSON.stringify(answered(FakeSocket.all[1])));
    engine.pause();
    engine.answer('c-long', 'point', { shown: 'a point' }, 'SILENT');
    clock += 111 * 60_000;
    engine.resume();
    await settle();
    const fresh = FakeSocket.all[2]?.setup();
    ok('a resume after a pause longer than a handle lives starts without it', !!fresh && !fresh.sessionResumption?.handle, JSON.stringify(fresh?.sessionResumption));
    FakeSocket.all[2].say({ setupComplete: {} });
    await settle();
    ok('a fresh session is not sent answers to the old one\'s calls', !answered(FakeSocket.all[2]).length, JSON.stringify(answered(FakeSocket.all[2])));
    engine.close();
}
{
    // A pause before Google gave any handle: the resume starts afresh, however short the pause.
    FakeSocket.all = [];
    const { engine } = makeEngine({});
    const p = engine.start(config);
    await settle();
    FakeSocket.all[0].say({ setupComplete: {} });
    await p;
    engine.pause();
    engine.answer('c-unresumable', 'point', { shown: 'a point' }, 'SILENT');
    engine.resume();
    await settle();
    FakeSocket.all[1].say({ setupComplete: {} });
    await settle();
    const sent = FakeSocket.all[1].sent.filter(m => m.toolResponse);
    ok('with no handle to resume, a fresh session is not sent the old calls\' answers', !FakeSocket.all[1].setup()?.sessionResumption?.handle && !sent.length, JSON.stringify(sent));
    // Starting afresh, it can fail once like any other reconnect.
    engine.pause();
    engine.resume();
    await settle();
    FakeSocket.all[2].drop(1006, '');
    await settle();
    ok('...and one failed connection does not end the session', !!FakeSocket.all[3]?.setup(), FakeSocket.all.length);
    engine.close();
}

{
    // While a socket is replaced: the audio held is counted in the bytes it carries, and a change of
    // instructions made after the new setup went out follows once it is answered.
    FakeSocket.all = [];
    const { engine } = makeEngine();
    const p = engine.start(config);
    await settle();
    FakeSocket.all[0].say({ setupComplete: {} });
    await p;
    FakeSocket.all[0].say({ sessionResumptionUpdate: { newHandle: 'h-hold', resumable: true } });
    FakeSocket.all[0].say({ goAway: {} });
    await settle();
    const next = FakeSocket.all[1];
    ok('the new socket has its setup before any update', !!next.setup() && next.sent.length === 1);
    for (let i = 0; i < 600; i++) engine.audio(Buffer.alloc(3200, i % 251));
    engine.instruct('Teach. Note: stuck on exporting.');
    ok('instructions changed during the setup are not sent into it', next.sent.length === 1);
    next.say({ setupComplete: {} });
    await settle();
    const held = next.sent.filter(m => m.realtimeInput?.audio);
    ok('a replaced socket gets at most three seconds of the audio held', held.length === 30, held.length);
    ok('the newest audio is the audio kept', held.at(-1)?.realtimeInput.audio.data === Buffer.alloc(3200, 599 % 251).toString('base64'));
    const update = next.sent.findIndex(m => m.contextUpdate?.systemInstruction?.parts?.[0]?.text === 'Teach. Note: stuck on exporting.');
    ok('the changed instructions follow the setup, before the held audio', update === 1, update);
    engine.close();
}

// ---------------------------------------------------------------------------
// A stand-in engine for the session: records what the session asks of it and
// lets the test speak for it.
function fakeEngine() {
    const f = { started: null, audio: [], frames: [], answers: [], instructs: [], reconfigs: [], paused: 0, resumed: 0, closed: 0, emit: null };
    f.factory = (onEvent) => {
        f.emit = onEvent;
        return {
            start: async (cfg) => { f.started = cfg; onEvent({ type: 'link', up: true }); },
            audio: (b) => f.audio.push(b),
            frame: (b) => f.frames.push(b),
            answer: (id, name, response, scheduling) => f.answers.push({ id, name, response, scheduling }),
            instruct: (t) => f.instructs.push(t),
            reconfigure: (c) => f.reconfigs.push(c),
            pause: () => { f.paused++; onEvent({ type: 'link', up: false }); },
            resume: () => { f.resumed++; onEvent({ type: 'link', up: true }); },
            close: () => { f.closed++; onEvent({ type: 'link', up: false }); onEvent({ type: 'closed' }); },
        };
    };
    return f;
}

/** The start of a JPEG that says it is w x h: a marker segment, then the frame header. */
const jpegHeader = (w, h) => Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
]);

section('5. the session: marks, notes, a closer look, frames');
{
    let clock = 1_000_000;
    const f = fakeEngine();
    const crops = [];
    const s = createLiveSession({
        startEngine: f.factory, helpLevel: 'stuck', now: () => clock,
        crop: async (jpeg, box) => { crops.push({ jpeg, box }); return Buffer.from('crop'); },
    });
    await s.start();
    ok('the engine starts with the level\'s instructions and every tool', f.started?.instructions === teacherInstructions({ level: 'stuck' }) && f.started?.tools?.length === LIVE_TOOLS.length);
    ok('"when I\'m stuck" lets it speak up on what it sees', f.started?.proactiveVideo === true);

    f.emit({ type: 'tool', id: 't0', name: 'ring', args: { box: { top: 1, left: 1, bottom: 50, right: 50 } } });
    await settle();
    ok('with no page watching, a mark is answered as not shown', /not (shown|open)/i.test(JSON.stringify(f.answers[0]?.response)), JSON.stringify(f.answers[0]));
    ok('a mark nobody saw is not counted as help', s.state().help.marks === 0);

    const page = [];
    const detach = s.attach((e) => page.push(e));
    ok('a page that attaches is told the state at once', page[0]?.type === 'state' && page[0].helpLevel === 'stuck');
    f.emit({ type: 'tool', id: 't1', name: 'ring', args: { box: { top: 100, left: 200, bottom: 160, right: 420 }, why: 'Export' } });
    await settle();
    const mark = page.find(e => e.type === 'mark');
    ok('the page gets the mark with an id', mark?.mark?.kind === 'ring' && /^m\d+$/.test(mark.mark.id) && mark.mark.why === 'Export');
    const answer = f.answers.find(a => a.id === 't1');
    ok('the engine is told what was drawn and its id', answer?.name === 'ring' && JSON.stringify(answer.response).includes(mark?.mark?.id));
    ok('a mark answer does not make the teacher announce it', answer?.scheduling === 'SILENT');
    ok('a drawn mark counts as help', s.state().help.marks === 1);

    f.emit({ type: 'tool', id: 't2', name: 'point', args: { at: { x: 5000, y: 1 } } });
    await settle();
    ok('a bad mark is answered with the reason, and nothing is drawn', /1000/.test(JSON.stringify(f.answers.find(a => a.id === 't2')?.response)) && page.filter(e => e.type === 'mark').length === 1);

    f.emit({ type: 'tool', id: 't3', name: 'clear', args: {} });
    await settle();
    ok('clear reaches the page', page.some(e => e.type === 'clear' && e.id === null));

    f.emit({ type: 'tool', id: 't4', name: 'note', args: { text: 'Struggles with unlinking audio' } });
    await settle();
    ok('a note reaches the page', page.some(e => e.type === 'note' && e.text === 'Struggles with unlinking audio'));
    ok('a note goes into the teacher\'s instructions', f.instructs.at(-1)?.includes('Struggles with unlinking audio'));

    f.emit({ type: 'tool', id: 't5', name: 'look_closer', args: { box: { top: 0, left: 0, bottom: 400, right: 400 } } });
    await settle();
    ok('a closer look with no frame yet says so', /no (frame|picture)/i.test(JSON.stringify(f.answers.find(a => a.id === 't5')?.response)));
    s.frame(Buffer.from('frame-1'));
    ok('a frame goes to the engine', f.frames.length === 1);
    clock += 400;
    s.frame(Buffer.from('frame-2'));
    ok('a second frame within the second is not sent', f.frames.length === 1);
    clock += 700;
    s.frame(Buffer.from('frame-3'));
    ok('one after the second is', f.frames.length === 2);
    clock += 1000;
    f.emit({ type: 'tool', id: 't6', name: 'look_closer', args: { box: { top: 0, left: 0, bottom: 400, right: 400 } } });
    await settle();
    ok('a closer look crops the newest frame', crops.at(-1)?.jpeg.toString() === 'frame-3' && crops.at(-1)?.box.bottom === 400);
    ok('the crop goes to the engine as the next picture', f.frames.at(-1)?.toString() === 'crop');
    ok('the answer says the next picture is the close-up', /next/i.test(JSON.stringify(f.answers.find(a => a.id === 't6')?.response)));

    f.emit({ type: 'audio', data: 'AAAA' });
    f.emit({ type: 'said', text: 'Try the ' });
    f.emit({ type: 'heard', text: 'ok' });
    f.emit({ type: 'interrupted' });
    ok('voice, words and interruptions reach the page', ['audio', 'said', 'heard', 'interrupted'].every(t => page.some(e => e.type === t)));

    clock += 2000;
    const turns = s.state().help.turns;
    f.emit({ type: 'audio', data: 'AAAA' });
    s.frame(Buffer.from('before-pause'));
    const sentBefore = f.frames.length;
    s.pause();
    s.frame(Buffer.from('changed-while-paused'));
    ok('a frame that comes while paused is not sent', f.frames.length === sentBefore);
    clock += 1500;
    s.resume();
    ok('a resume sends no picture from before it', f.frames.length === sentBefore, f.frames.slice(sentBefore).map(String).join(','));
    f.emit({ type: 'tool', id: 't7', name: 'look_closer', args: { box: { top: 0, left: 0, bottom: 400, right: 400 } } });
    await settle();
    ok('nor crops one for a closer look', /no (frame|picture)/i.test(JSON.stringify(f.answers.find(a => a.id === 't7')?.response)) && crops.at(-1)?.jpeg.toString() !== 'before-pause');
    s.frame(Buffer.from('after-resume'));
    ok('the window the page sends after a resume goes at once', f.frames.at(-1)?.toString() === 'after-resume');
    f.emit({ type: 'audio', data: 'AAAA' });
    ok('a turn cut off by a pause is not counted as the next one', s.state().help.turns === turns + 2, `${turns} -> ${s.state().help.turns}`);

    s.setHelpLevel('coach');
    ok('a level that keeps speaking up changes only the instructions', f.reconfigs.length === 0 && f.instructs.at(-1)?.includes(teacherInstructions({ level: 'coach' }).slice(0, 40)));
    s.setHelpLevel('ask');
    ok('"only when I ask" reconnects with speaking up off', f.reconfigs.at(-1)?.proactiveVideo === false);
    ok('the page hears the new level', page.filter(e => e.type === 'state').at(-1)?.helpLevel === 'ask');

    s.end('learner');
    await settle();
    const ended = page.find(e => e.type === 'ended');
    ok('ending tells the page, with the help counted and the notes', ended?.summary?.help?.marks === 1 && ended?.summary?.notes?.[0] === 'Struggles with unlinking audio');
    ok('ending closes the engine', f.closed === 1);
    s.audio(Buffer.from([1]));
    ok('nothing reaches the engine after the end', f.audio.length === 0);
    detach();
}

{
    // A close-up still being made when the session pauses: a paused engine takes no picture, so
    // the answer may not promise one.
    const f = fakeEngine();
    let finishCrop = () => {};
    const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', crop: () => new Promise(r => { finishCrop = () => r(Buffer.from('crop')); }) });
    await s.start();
    s.attach(() => {});
    s.frame(Buffer.from('window'));
    f.emit({ type: 'tool', id: 'p1', name: 'look_closer', args: { box: { top: 0, left: 0, bottom: 400, right: 400 } } });
    await settle();
    s.pause();
    finishCrop();
    await settle();
    const said = JSON.stringify(f.answers.find(a => a.id === 'p1')?.response);
    ok('a close-up ready only after a pause is refused, not promised', /paused/.test(said) && !/next picture/i.test(said) && !f.frames.some(b => b.toString() === 'crop'), said);
    s.end('learner');
}

{
    // A close-up that spans a pause and resume, one the engine cancelled, one ready while the link
    // is being renewed: none is shown, and only a crop that finishes in the clear is promised.
    const f = fakeEngine();
    let finishCrop = () => {}, failCrop = () => {};
    const s = createLiveSession({
        startEngine: f.factory, helpLevel: 'stuck',
        crop: () => new Promise((r, j) => { finishCrop = () => r(Buffer.from('crop')); failCrop = () => j(new Error('no crop')); }),
    });
    await s.start();
    s.attach(() => {});
    const box = { top: 0, left: 0, bottom: 400, right: 400 };
    const look = async (id, between, done = () => finishCrop()) => {
        s.frame(Buffer.from(`window-${id}`));
        f.emit({ type: 'tool', id, name: 'look_closer', args: { box } });
        await settle();
        between();
        done();
        await settle();
        return JSON.stringify(f.answers.find(a => a.id === id)?.response ?? null);
    };
    let said = await look('q1', () => { s.pause(); s.resume(); });
    ok('a close-up begun before a pause and ready after the resume is refused', /paused/.test(said) && !f.frames.some(b => String(b) === 'crop'), said);
    said = await look('q2', () => f.emit({ type: 'cancel', ids: ['q2'] }));
    ok('a close-up the engine cancelled is neither answered nor shown', said === 'null' && !f.frames.some(b => String(b) === 'crop'), said);
    said = await look('q3', () => f.emit({ type: 'link', up: false }));
    ok('a close-up ready while the link is renewed is refused, not promised', /renewed/.test(said) && !f.frames.some(b => String(b) === 'crop'), said);
    f.emit({ type: 'link', up: true });
    said = await look('q4', () => {});
    ok('one ready in the clear is promised and shown', /next picture/i.test(said) && String(f.frames.at(-1)) === 'crop', said);
    said = await look('q5', () => f.emit({ type: 'cancel', ids: ['q5'] }), () => failCrop());
    ok('a cancelled close-up whose crop fails is not answered either', said === 'null', said);
    said = await look('q6', () => {}, () => failCrop());
    ok('a crop that fails on a call still wanted is refused', /could not be enlarged/.test(said), said);
    s.end('learner');
}

{
    // Each pause starts an epoch: media captured before it is refused after it, a picture overtaken
    // by a newer one is refused, and the first picture after a resume is not held back by the gap.
    let clock = 5_000_000;
    const f = fakeEngine();
    const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', now: () => clock, crop: async () => Buffer.from('crop') });
    await s.start();
    /** @type {any[]} */
    const states = [];
    s.attach((e) => { if (e.type === 'state') states.push(e); });
    ok('a session starts in epoch 0, and its state says so', s.state().epoch === 0);
    ok('audio of the current epoch is taken', s.audio(Buffer.from([1, 2]), 0) === true && f.audio.length === 1);
    ok('a picture of it is taken', s.frame(Buffer.from('n2'), { epoch: 0, n: 2 }) === true && f.frames.length === 1);
    clock += 1500;
    ok('a picture overtaken by a newer one is refused', s.frame(Buffer.from('n1'), { epoch: 0, n: 1 }) === false && f.frames.length === 1);
    ok('the next newer one is taken', s.frame(Buffer.from('n3'), { epoch: 0, n: 3 }) === true && String(f.frames.at(-1)) === 'n3');
    s.pause();
    ok('a pause starts a new epoch', s.state().epoch === 1);
    s.resume();
    ok('audio captured before the pause is refused after the resume', s.audio(Buffer.from([1, 2]), 0) === false && f.audio.length === 1);
    ok('so is a picture', s.frame(Buffer.from('old'), { epoch: 0, n: 4 }) === false && !f.frames.some(b => String(b) === 'old'));
    ok('the first picture after a resume goes at once, inside the gap', s.frame(Buffer.from('fresh'), { epoch: 1, n: 1 }) === true && String(f.frames.at(-1)) === 'fresh');
    s.frame(Buffer.from('fresh-2'), { epoch: 1, n: 2 });
    ok('the next one keeps to the gap', String(f.frames.at(-1)) === 'fresh');
    ok('audio of the new epoch is taken', s.audio(Buffer.from([3, 4]), 1) === true && f.audio.length === 2);
    // A reloaded page counts from 1 again; its pause on loading was not heard, so the session is live.
    clock += 1500;
    s.frame(Buffer.from('n9'), { epoch: 1, n: 9 });
    clock += 1500;
    s.resume();
    const fresh = s.state();
    ok('a resume while live starts a new epoch, and the page is told', fresh.state === 'live' && fresh.epoch === 2 && states.at(-1)?.epoch === 2, JSON.stringify(states.at(-1)));
    ok('it lets a reloaded page\'s count from 1 in', s.frame(Buffer.from('reloaded'), { epoch: 2, n: 1 }) === true && String(f.frames.at(-1)) === 'reloaded');
    ok('a picture counted on the old count and still on its way is refused', s.frame(Buffer.from('late'), { epoch: 1, n: 10 }) === false && !f.frames.some(b => String(b) === 'late'));
    ok('every state the session makes is numbered after the one before', states.length >= 3 && states.every((e, i) => i === 0 || e.seq > states[i - 1].seq) && s.state().seq > states.at(-1).seq, states.map(e => e.seq).join(','));
    s.end('learner');
}

section('5b. marks that land: the thing is found in the picture');
/** A stand-in for the second model: boxes by what was asked, or whatever `next` says. */
function fakeFinder(boxes = {}) {
    const g = { asked: [], drawn: [], boxes, next: null, strokes: [[100, 100, 200, 150, 300, 100]] };
    const usage = { promptTokenCount: 1300, candidatesTokenCount: 40, thoughtsTokenCount: 60 };
    g.finder = {
        find: async (jpeg, things, signal) => {
            g.asked.push({ jpeg: String(jpeg), things, signal });
            if (g.next) await g.next(signal);
            return { boxes: things.map(t => g.boxes[t.what] ?? null), usage };
        },
        draw: async (jpeg, what, where, signal) => {
            g.drawn.push({ jpeg: String(jpeg), what, where, signal });
            if (g.next) await g.next(signal);
            return { strokes: g.strokes, usage };
        },
    };
    return g;
}
const findUsd = (1300 * 1.5 + 100 * 7.5) / 1e6;
{
    const f = fakeEngine();
    const g = fakeFinder({ hat: { top: 429, left: 142, bottom: 544, right: 246 }, sun: { top: 225, left: 594, bottom: 400, right: 816 }, edge: { top: 5, left: 10, bottom: 60, right: 200 } });
    const kept = [];
    const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', crop: async () => Buffer.from('crop'), finder: g.finder, onRecord: (e) => kept.push(e) });
    await s.start();
    const page = [];
    s.attach((e) => page.push(e));
    const marks = () => page.filter(e => e.type === 'mark').map(e => e.mark);
    const said = (id) => f.answers.find(a => a.id === id);
    const use = async (id, name, args) => { f.emit({ type: 'tool', id, name, args }); await settle(); return JSON.stringify(said(id)?.response ?? null); };

    let r = await use('a0', 'ring', { what: 'hat' });
    ok('with no picture yet there is nothing to find it in, and the teacher is told', /no picture/i.test(r) && !g.asked.length && !marks().length, r);
    s.frame(Buffer.from('window-1'));
    r = await use('a1', 'ring', { what: 'hat', box: { top: 320, left: 140, bottom: 440, right: 245 } });
    ok('a ring goes where the thing is, not where the teacher guessed', JSON.stringify(marks()[0]?.box) === JSON.stringify(g.boxes.hat), JSON.stringify(marks()[0]));
    ok('it is looked for in the newest picture, with the guess as a hint', g.asked[0]?.jpeg === 'window-1' && g.asked[0].things[0].what === 'hat' && g.asked[0].things[0].near?.y === 380, JSON.stringify(g.asked[0]));
    ok('the teacher is told the place it landed on', /142,429 to 246,544/.test(r) && said('a1').scheduling === 'SILENT', r);
    ok('looking for it is paid for, and counted', Math.abs(s.state().usd - findUsd) < 1e-12, s.state().usd);
    r = await use('a2', 'point', { what: 'sun' });
    ok('a point goes to its middle', marks()[1]?.at?.x === 705 && marks()[1]?.at?.y === 313, JSON.stringify(marks()[1]));
    r = await use('a3', 'arrow', { from_what: 'hat', to_what: 'sun' });
    const arrow = marks()[2];
    ok('an arrow runs between the near edges of the two, not through them', arrow?.from?.x >= 246 && arrow.to.x <= 594 && arrow.to.x > 560 && arrow.to.y >= 225 && arrow.to.y <= 400, JSON.stringify(arrow));
    r = await use('a4', 'arrow', { to_what: 'sun' });
    const lone = marks()[3];
    ok('an arrow with no start begins outside what it points at', lone?.kind === 'arrow' && Math.hypot(lone.from.x - lone.to.x, lone.from.y - lone.to.y) >= 80 && [lone.from.x, lone.from.y].every(v => v >= 0 && v <= 1000) && !(lone.from.x > 594 && lone.from.x < 816 && lone.from.y > 225 && lone.from.y < 400), JSON.stringify(lone));
    r = await use('a5', 'label', { what: 'sun', text: 'The light' });
    ok('a caption goes beside its thing, not over it', marks()[4]?.text === 'The light' && (marks()[4].at.y < 225 || marks()[4].at.y > 400), JSON.stringify(marks()[4]));
    r = await use('a6', 'label', { what: 'edge', text: 'Menu' });
    ok('...under it when there is no room above', marks()[5]?.at.y > 60 && marks()[5].at.y < 130, JSON.stringify(marks()[5]));
    const helped = s.state().help.marks;
    r = await use('a7', 'ring', { what: 'the Undo button', box: { top: 1, left: 1, bottom: 50, right: 50 } });
    ok('a thing that is not there gets no mark, whatever place was guessed, and the teacher is told', marks().length === 6 && /not found/i.test(r) && /Undo/.test(r) && said('a7').scheduling === 'WHEN_IDLE' && s.state().help.marks === helped, r);
    ok('and the record says what was not found', kept.some(e => e.kind === 'missed' && e.what === 'the Undo button'), JSON.stringify(kept));
    r = await use('a8', 'ring', { box: { top: 1, left: 1, bottom: 50, right: 50 } });
    ok('a place with no words is drawn as given, with nobody asked', marks().length === 7 && g.asked.length === 7, `${marks().length} ${g.asked.length}`);

    g.next = async () => { throw new Error('timeout'); };
    r = await use('a9', 'ring', { what: 'hat', box: { top: 320, left: 140, bottom: 440, right: 245 } });
    ok('when it cannot be looked for, the teacher\'s own place is used and it is told that may be off', marks().at(-1)?.box?.top === 320 && /may be off/.test(r), r);
    r = await use('a10', 'ring', { what: 'hat' });
    ok('...and with no place of its own, nothing is drawn', marks().length === 8 && /not shown/.test(r), r);

    f.emit({ type: 'link', up: true });
    await use('a8b', 'look_closer', { box: { top: 0, left: 0, bottom: 500, right: 500 } });
    await use('a8c', 'ring', { box: { top: 1, left: 1, bottom: 50, right: 50 } });
    ok('after a close-up, a mark is kept on the whole window its place is on', f.frames.some(b => String(b) === 'crop') && String(kept.filter(e => e.kind === 'mark').at(-1).jpeg) === 'window-1', JSON.stringify([f.frames?.map(String), String(kept.filter(e => e.kind === 'mark').at(-1).jpeg)]));

    const before = s.state().usd;
    g.next = async () => { throw Object.assign(new Error('unreadable'), { usage: { promptTokenCount: 1300, candidatesTokenCount: 100 } }); };
    await use('a11', 'ring', { what: 'hat' });
    ok('an answer that could not be read is paid for all the same', Math.abs(s.state().usd - before - findUsd) < 1e-12, s.state().usd - before);

    // What happens while it is being looked for.
    let release = () => { };
    const slow = () => { g.next = () => new Promise(res => { release = res; }); };
    const during = async (id, act) => { slow(); f.emit({ type: 'tool', id, name: 'ring', args: { what: 'hat' } }); await settle(); const n = marks().length; act(); release(); await settle(); return { drew: marks().length > n, told: JSON.stringify(said(id)?.response ?? null) }; };
    let d = await during('b1', () => f.emit({ type: 'cancel', ids: ['b1'] }));
    ok('a mark the engine cancelled is neither drawn nor answered', !d.drew && d.told === 'null' && g.asked.at(-1).signal.aborted, JSON.stringify(d));
    d = await during('b2', () => f.emit({ type: 'tool', id: 'b2c', name: 'clear', args: {} }));
    ok('a clear of every mark also stops one still being looked for', !d.drew && /cleared/.test(d.told), JSON.stringify(d));
    d = await during('b3', () => { s.pause(); s.resume(); s.frame(Buffer.from('window-2')); });
    ok('a pause does too', !d.drew && /paused/.test(d.told) && g.asked.at(-1).signal.aborted, JSON.stringify(d));
    d = await during('b4', () => s.held(true));
    ok('and a password field', !d.drew && /password/.test(d.told) && g.asked.at(-1).signal.aborted, JSON.stringify(d));
    r = await use('b5', 'ring', { box: { top: 1, left: 1, bottom: 50, right: 50 } });
    ok('...which also keeps back a mark that needs no looking for', /password/.test(r), r);
    r = [await use('b5a', 'ring', { what: 'hat' }), await use('b5b', 'sketch', { what: 'a hat' })].join();
    ok('...and is the reason given for one that does, and for a sketch', r.match(/password/g)?.length === 2, r);
    s.held(false);
    s.frame(Buffer.from('window-2b'));
    d = await during('b6', () => { s.held(true); s.held(false); });
    ok('...and one it cut off, when it is left again at once', !d.drew && /password/.test(d.told), JSON.stringify(d));
    s.frame(Buffer.from('window-3'));

    g.next = null;
    r = await use('c1', 'sketch', { what: 'a butterfly', where: 'in the sky' });
    const drawn = marks().at(-1);
    ok('a sketch reaches the page as strokes', drawn?.kind === 'sketch' && drawn.strokes?.[0]?.length === 6 && drawn.why === 'a butterfly' && g.drawn[0].where === 'in the sky' && g.drawn[0].jpeg === 'window-3', JSON.stringify(drawn));
    ok('the teacher is told it is drawn, and may say so', /butterfly/.test(r) && said('c1').scheduling === 'WHEN_IDLE', r);
    g.strokes = [];
    r = await use('c2', 'sketch', { what: 'a cat', where: 'on the grass' });
    ok('a sketch that came to nothing is said so', /not drawn/.test(r) && marks().at(-1) === drawn, r);
    slow();
    f.emit({ type: 'tool', id: 'c3', name: 'ring', args: { what: 'hat' } });
    await settle();
    s.end('learner');
    release();
    await settle();
    ok('nothing is looked for or answered after the end', g.asked.at(-1).signal.aborted && !said('c3'));
}
{
    // The second model itself: what is sent, and how its answer is read.
    const { createFinder, FINDER_MODEL } = await import('../server/live/locate.js');
    const calls = [];
    let reply = {};
    let status = 200;
    const finder = createFinder({
        key: KEY,
        fetch: async (url, init) => { calls.push({ url: String(url), init, body: JSON.parse(init.body) }); return new Response(JSON.stringify(reply), { status, headers: { 'content-type': 'application/json' } }); },
    });
    const says = (o) => ({ candidates: [{ content: { parts: [{ text: 'hm', thought: true }, { text: JSON.stringify(o) }] } }], usageMetadata: { promptTokenCount: 9 } });
    reply = says({ things: [{ n: 2, found: false, box_2d: [] }, { n: 1, found: true, box_2d: [429, 142, 544, 246] }] });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff]);
    const { boxes, usage } = await finder.find(jpeg, [{ what: 'the hat', near: { x: 190, y: 380 } }, { what: 'a dog' }]);
    ok('it goes to Google\'s own address with the key in a header only', calls[0].url === `${GEMINI_KEY_ORIGIN}/v1beta/models/${FINDER_MODEL}:generateContent` && calls[0].init.headers['x-goog-api-key'] === KEY && !calls[0].init.body.includes(KEY), calls[0].url);
    ok('a redirect is refused, so the picture and key go nowhere else', calls[0].init.allowRedirect?.(new URL('https://example.com')) === false);
    const parts = calls[0].body.contents[0].parts;
    ok('the picture and the words are sent, and JSON asked for', parts.some(p => p.inlineData?.mimeType === 'image/jpeg' && p.inlineData.data === jpeg.toString('base64')) && parts.some(p => p.text?.includes('the hat') && p.text.includes('a dog')) && calls[0].body.generationConfig.responseMimeType === 'application/json');
    ok('boxes come back in the order asked, a missing thing as none', boxes[0]?.top === 429 && boxes[0].left === 142 && boxes[0].bottom === 544 && boxes[0].right === 246 && boxes[1] === null && usage.promptTokenCount === 9, JSON.stringify(boxes));
    reply = says({ things: [{ n: 1, found: true, box_2d: [10, 10, 10, 4000] }] });
    ok('a box with no area is none', (await finder.find(jpeg, [{ what: 'x' }])).boxes[0] === null);
    reply = says({ strokes: [[-50, 10, 2000, 20, 30], [5], 'x', [1, 'a', 2, 3], ...Array.from({ length: 40 }, () => Array.from({ length: 200 }, (_, i) => i))] });
    const { strokes } = await finder.draw(jpeg, 'a cat', 'on the grass');
    ok('strokes are kept inside the picture, whole points only, and not without end', strokes.length <= 24 && strokes.every(l => l.length >= 4 && l.length % 2 === 0 && l.length <= 80 && l.every(v => Number.isInteger(v) && v >= 0 && v <= 1000)) && strokes[0].join() === '0,10,1000,20', JSON.stringify(strokes).slice(0, 200));
    status = 403;
    reply = { error: { message: `bad key ${KEY}` } };
    const err = await finder.find(jpeg, [{ what: 'x' }]).then(() => null, (e) => e);
    ok('a refusal is an error that does not hold the key', err instanceof Error && !err.message.includes(KEY) && /403/.test(err.message), err?.message);
    status = 200;
    reply = { candidates: [] };
    ok('an answer with nothing in it is an error, not "not there"', await finder.find(jpeg, [{ what: 'x' }]).then(() => false, () => true));
    for (const [text, why] of [['{"things": [', 'cut short'], ['{}', 'naming no things']]) {
        reply = { candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 1300, thoughtsTokenCount: 100 } };
        const lost = await finder.find(jpeg, [{ what: 'x' }]).then(() => null, (e) => e);
        ok(`an answer ${why} still says what it cost`, lost?.usage?.promptTokenCount === 1300, String(lost));
    }
}

section('5c. the teacher ends the session itself');
{
    const start = async (more = {}) => {
        const f = fakeEngine();
        const t = { now: 1_000_000, waits: [] };
        const later = (fn, ms) => { const w = { at: t.now + ms, fn, on: true }; t.waits.push(w); return () => { w.on = false; }; };
        /** Lets `ms` pass, running what falls due. */
        const pass = (ms) => {
            const until = t.now + ms;
            for (;;) {
                const w = t.waits.filter(x => x.on && x.at <= until).sort((a, b) => a.at - b.at)[0];
                if (!w) break;
                w.on = false; t.now = Math.max(t.now, w.at); w.fn();
            }
            t.now = until;
        };
        const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', now: () => t.now, later, crop: async () => Buffer.from('crop'), ...more });
        await s.start();
        const page = [];
        s.attach((e) => page.push(e));
        const bye = async () => { f.emit({ type: 'tool', id: 'e1', name: 'end_session', args: {} }); await settle(); };
        return { f, s, pass, page, bye };
    };
    /** `ms` of 24 kHz 16-bit voice. */
    const voice = (ms) => ({ type: 'audio', data: Buffer.alloc(48 * ms).toString('base64') });
    let x = await start();
    x.f.emit(voice(2000));
    await x.bye();
    ok('the teacher is told it closes once the goodbye is heard, without another word from it', x.f.answers[0]?.scheduling === 'SILENT' && /goodbye/i.test(JSON.stringify(x.f.answers[0].response)), JSON.stringify(x.f.answers[0]));
    x.f.emit({ type: 'turn' });
    x.pass(1500);
    ok('it stays open while the goodbye is still playing', x.s.state().state === 'live');
    x.pass(1500);
    ok('then it ends, and says the teacher did it', x.s.state().state === 'ended' && x.page.find(e => e.type === 'ended')?.summary?.why === 'teacher', x.s.state().why);
    x = await start();
    await x.bye();
    x.pass(1000);
    x.f.emit(voice(3000));
    x.f.emit({ type: 'turn' });
    x.pass(2500);
    ok('a goodbye said after the call is heard out too', x.s.state().state === 'live');
    x.pass(1500);
    ok('...and then it ends', x.s.state().state === 'ended');
    x = await start();
    await x.bye();
    x.pass(3000);
    ok('with nothing said it ends after a moment', x.s.state().state === 'ended');
    x = await start();
    x.f.emit(voice(3000));
    await x.bye();
    x.f.emit({ type: 'interrupted' });
    x.pass(20_000);
    ok('the learner breaking in keeps it open', x.s.state().state === 'live');
    x = await start();
    x.f.emit(voice(4000));
    await x.bye();
    x.f.emit({ type: 'heard', text: 'bye' });
    x.pass(2000);
    x.f.emit({ type: 'turn' });
    x.f.emit({ type: 'heard', text: 'wait, one more question' });
    x.pass(20_000);
    ok('so do words after it, but not the goodbye they answered', x.s.state().state === 'live');
    x = await start();
    x.f.emit(voice(500));
    await x.bye();
    x.f.emit({ type: 'turn' });
    x.f.emit({ type: 'voice', on: true });
    x.pass(5000);
    ok('a voice whose words are not written down yet is waited for', x.s.state().state === 'live');
    x.f.emit({ type: 'voice', on: false });
    x.pass(1200);
    ok('...and so are the words, once it has stopped', x.s.state().state === 'live');
    x.pass(1000);
    ok('...and with none, it ends', x.s.state().state === 'ended');
    {
        // On a window the helper takes a moment to place a mark, once it is found.
        let land = () => { };
        const surface = { mark: () => new Promise(res => { land = () => res({ shown: true }); }), clear() { }, state() { }, caption() { } };
        x = await start({ surface, window: { app: 'a', title: 'a' } });
        x.f.emit({ type: 'tool', id: 'w', name: 'ring', args: { box: { top: 1, left: 1, bottom: 50, right: 50 } } });
        x.f.emit(voice(500));
        await x.bye();
        x.f.emit({ type: 'turn' });
        x.pass(4000);
        ok('a mark the helper is still placing is waited for', x.s.state().state === 'live');
        land();
        await settle();
        x.pass(1000);
        await x.bye();
        x.pass(2500);
        ok('...and stays to be seen, also when the teacher ends it once more', x.s.state().state === 'live');
        x.pass(10_000);
        ok('...before it ends', x.s.state().state === 'ended');
    }
    {
        // Draw me one, then we are done.
        const g = fakeFinder({ hat: { top: 429, left: 142, bottom: 544, right: 246 } });
        let release = () => { };
        g.next = () => new Promise(res => { release = res; });
        x = await start({ finder: g.finder, limitUsd: 1 });
        x.s.frame(Buffer.from('window-1'));
        x.f.emit({ type: 'tool', id: 'k', name: 'sketch', args: { what: 'a butterfly', where: 'in the middle' } });
        x.f.emit(voice(500));
        await x.bye();
        x.f.emit({ type: 'turn' });
        x.pass(15_000);
        ok('a sketch still being drawn is waited for', x.s.state().state === 'live');
        release();
        await settle();
        x.pass(2000);
        ok('...and stays to be seen', x.s.state().state === 'live' && x.page.some(e => e.type === 'mark'));
        x.f.emit({ type: 'usage', usage: { promptTokenCount: 1e6, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 1e6 }] } });
        const asked = g.asked.length + g.drawn.length;
        x.f.emit({ type: 'tool', id: 'k2', name: 'sketch', args: { what: 'a bee', where: 'beside it' } });
        x.f.emit({ type: 'tool', id: 'k3', name: 'ring', args: { what: 'hat' } });
        await settle();
        ok('past the limit nothing more is looked for or drawn while it closes', g.asked.length + g.drawn.length === asked && x.f.answers.filter(a => ['k2', 'k3'].includes(a.id) && a.response.error && a.scheduling === 'SILENT').length === 2, JSON.stringify(x.f.answers.slice(-2)));
        x.pass(10_000);
        ok('...and then it ends', x.s.state().state === 'ended');
    }
    x = await start();
    x.f.emit({ type: 'audio', data: Buffer.alloc(480).toString('base64') });
    await x.bye();
    x.f.emit({ type: 'heard', text: 'bye' });
    x.f.emit({ type: 'turn' });
    x.pass(3000);
    ok('the learner\'s own goodbye, written down late, does not', x.s.state().state === 'ended');
    x = await start();
    x.f.emit(voice(500));
    await x.bye();
    x.f.emit({ type: 'turn' });
    x.pass(900);
    x.f.emit({ type: 'heard', text: 'Wait,' });
    x.pass(700);
    x.f.emit({ type: 'heard', text: ' one more question' });
    x.pass(20_000);
    ok('words begun right after a short goodbye are waited for, and keep it open', x.s.state().state === 'live');
    x.s.end('learner');
    x = await start();
    x.f.emit(voice(500));
    await x.bye();
    x.f.emit({ type: 'turn' });
    x.pass(900);
    x.f.emit({ type: 'heard', text: 'Wait' });
    x.pass(700);
    x.f.emit(voice(1000));
    x.f.emit({ type: 'turn' });
    x.pass(20_000);
    ok('...and one word the teacher answers keeps it open too', x.s.state().state === 'live');
    x.s.end('learner');
    x = await start();
    x.f.emit(voice(500));
    await x.bye();
    x.pass(20_000);
    ok('a turn the engine never closes does not keep it open', x.s.state().state === 'ended');
    x = await start();
    await x.bye();
    x.s.pause();
    x.pass(20_000);
    ok('a pause takes the end back', x.s.state().state === 'paused');
    x.s.end('learner');
}

section('5d. the spending limit');
{
    const f = fakeEngine();
    const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', crop: async () => Buffer.from('crop'), limitUsd: 1, now: () => 1_000_000 });
    await s.start();
    s.attach(() => { });
    // Voice in at USD 3 a million tokens.
    const spend = (usd) => f.emit({ type: 'usage', usage: { promptTokenCount: usd / 3 * 1e6, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: usd / 3 * 1e6 }] } });
    spend(0.9);
    ok('under its limit it goes on, and the page knows the limit', s.state().state === 'live' && s.state().limitUsd === 1);
    spend(0.2);
    ok('at its limit it pauses, and says why', s.state().state === 'paused' && s.state().why === 'limit' && f.paused === 1, JSON.stringify(s.state()));
    s.resume();
    ok('Resume allows as much again', s.state().state === 'live' && Math.abs(s.state().limitUsd - 2.1) < 1e-4, s.state().limitUsd);
    s.pause();
    s.resume();
    ok('a pause of the learner\'s own allows nothing more', Math.abs(s.state().limitUsd - 2.1) < 1e-4);
    spend(1.05);
    ok('and it pauses there again', s.state().state === 'paused' && s.state().why === 'limit');
    s.resume();
    spend(0.9);
    s.pause();
    const before = s.state();
    spend(0.2);
    ok('reached by a reply counted after a pause, the pause says it is the limit', before.why === 'learner' && s.state().why === 'limit', s.state().why);
    s.resume('p1.1', before.seq);
    ok('...and a Resume pressed before that was shown spends nothing more', s.state().state === 'paused' && s.state().limitUsd === before.limitUsd, JSON.stringify(s.state()));
    s.resume();
    ok('...while one pressed after it goes on', s.state().state === 'live' && s.state().limitUsd > before.limitUsd);
    f.emit({ type: 'tool', id: 'bye', name: 'end_session', args: {} });
    spend(5);
    ok('a goodbye that goes past the limit still ends it, and asks for no more', s.state().state === 'live', s.state().why);
    f.emit({ type: 'interrupted' });
    await settle();
    ok('...unless the learner speaks again: then it pauses there', s.state().why === 'limit');
    s.resume();
    f.emit({ type: 'tool', id: 'byePaused', name: 'end_session', args: {} });
    spend(5);
    const unseen = s.state();
    s.pause('learner', 'p1.2');
    await settle();
    ok('...or presses Pause: that pause is the limit\'s, and says so', s.state().state === 'paused' && s.state().why === 'limit', s.state().why);
    s.resume('p1.2', unseen.seq);
    ok('...so a Resume pressed before that was shown spends nothing more', s.state().state === 'paused' && s.state().limitUsd === unseen.limitUsd, JSON.stringify(s.state()));
    s.resume();
    f.emit({ type: 'tool', id: 'bye2', name: 'end_session', args: {} });
    f.emit({ type: 'audio', data: 'AAAA' });
    f.emit({ type: 'turn' });
    spend(9);
    f.emit({ type: 'heard', text: 'Wait.' });
    const out = [];
    s.attach((e) => out.push(e.type));
    out.length = 0;
    f.emit({ type: 'audio', data: 'AAAA' });
    ok('...and a reply to one early word is not played', s.state().why === 'limit' && !out.includes('audio'), JSON.stringify([s.state().why, out]));
    s.end('learner');
}
{
    // Google counts a reply once it is over: one cut off by a pause is counted from the voice that came.
    const f = fakeEngine();
    const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', crop: async () => Buffer.from('crop'), limitUsd: 1 });
    await s.start();
    s.attach(() => { });
    f.emit({ type: 'usage', usage: { promptTokenCount: 1e5, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 1e5 }] } });
    const first = s.state().usd;
    // Ten seconds of voice: 250 tokens at USD 12 a million, over the same context again.
    f.emit({ type: 'audio', data: Buffer.alloc(480_000).toString('base64') });
    s.pause();
    const cut = s.state().usd;
    ok('a reply cut off by a pause counts towards the limit', Math.abs(cut - 2 * first - 0.003) < 1e-9, [first, cut]);
    s.resume();
    s.pause();
    ok('...once', s.state().usd === cut);
    s.resume();
    for (let i = 0; i < 3; i++) { f.emit({ type: 'audio', data: 'AAAA' }); s.pause(); if (s.state().why !== 'limit') s.resume(); }
    ok('...and reaches it', s.state().why === 'limit' && s.state().usd >= 1, [s.state().why, s.state().usd]);
    s.resume();
    const was = s.state().usd;
    f.emit({ type: 'audio', data: Buffer.alloc(480_000).toString('base64') });
    s.pause();
    f.emit({ type: 'usage', usage: { promptTokenCount: 1e5, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 1e5 }] } });
    ok('...and Google\'s own count, when it still comes, takes the place of that one', Math.abs(s.state().usd - was - first) < 1e-9, [was, s.state().usd]);
    s.resume();
    f.emit({ type: 'audio', data: Buffer.alloc(480_000).toString('base64') });
    const linked = s.state().usd;
    f.emit({ type: 'link', up: false });
    ok('one lost with the connection is counted too', Math.abs(s.state().usd - linked - first - 0.003) < 1e-9, [linked, s.state().usd]);
    for (let i = 0; i < 4 && s.state().state === 'live'; i++) { f.emit({ type: 'link', up: true }); f.emit({ type: 'audio', data: 'AAAA' }); f.emit({ type: 'link', up: false }); }
    ok('...and pauses at the limit, before another reply is paid for', s.state().why === 'limit' && s.state().usd < s.state().limitUsd + first, [s.state().why, s.state().usd, s.state().limitUsd]);
    s.end('learner');
}
{
    // The window closed at the limit: another one picked is no yes to more money.
    const f = fakeEngine();
    const surface = { mark: async () => ({ shown: true }), clear() { }, state() { }, caption() { } };
    const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', crop: async () => Buffer.from('crop'), limitUsd: 1, surface, window: { app: 'a', title: 'a' } });
    await s.start();
    s.attach(() => { });
    f.emit({ type: 'usage', usage: { promptTokenCount: 4e5, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 4e5 }] } });
    s.windowGone();
    s.useWindow({ app: 'b', title: 'b' });
    ok('picking another window at the limit stays paused there', s.state().state === 'paused' && s.state().why === 'limit' && s.state().limitUsd === 1 && s.state().window?.app === 'b', JSON.stringify(s.state()));
    s.resume();
    ok('...until Resume', s.state().state === 'live' && s.state().limitUsd > 2);
    s.end('learner');
}

{
    // The helper moves a mark onto the control it finds: the record keeps it where it was seen.
    const f = fakeEngine();
    const kept = [];
    const box = { left: 700, top: 100, right: 800, bottom: 140 };
    const surface = { mark: async () => ({ shown: true, element: { role: 'button', name: 'Export' }, box }), clear() { }, state() { }, caption() { } };
    const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', crop: async () => Buffer.from('crop'), onRecord: (e) => kept.push(e), surface, window: { app: 'a', title: 'a' } });
    await s.start();
    s.attach(() => { });
    f.emit({ type: 'tool', id: 'r', name: 'ring', args: { box: { top: 90, left: 650, bottom: 150, right: 760 } } });
    f.emit({ type: 'tool', id: 'p', name: 'point', args: { at: { x: 690, y: 100 } } });
    await settle();
    const [ring, point] = kept.filter(e => e.kind === 'mark').map(e => e.mark);
    ok('the record keeps a mark where the helper drew it', JSON.stringify(ring?.box) === JSON.stringify(box) && point?.at?.x === 750 && point.at.y === 120, JSON.stringify([ring, point]));
    s.end('learner');
}

section('6. the session: live time, a page gone, a quiet screen');
{
    let clock = 0;
    const f = fakeEngine();
    const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', now: () => clock, crop: async () => Buffer.alloc(0), orphanMs: 30_000, idleMs: 600_000 });
    await s.start();
    s.attach(() => {});
    clock = 60_000;
    s.pause();
    clock = 100_000;
    ok('pausing pauses the engine', f.paused === 1);
    ok('paused time is not counted', s.state().liveMs === 60_000, s.state().liveMs);
    s.resume();
    clock = 130_000;
    ok('live time counts again after resume', s.state().liveMs === 90_000, s.state().liveMs);
    s.end('learner');
    clock = 500_000;
    ok('nothing is counted after the end', s.state().liveMs === 90_000);
}
{
    let clock = 0;
    const f = fakeEngine();
    const page = [];
    const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', now: () => clock, crop: async () => Buffer.alloc(0), orphanMs: 30_000, idleMs: 600_000 });
    await s.start();
    const detach = s.attach((e) => page.push(e));
    clock = 20_000; s.tick();
    detach();
    clock = 40_000; s.tick();
    ok('a page gone for less than the grace keeps the session', f.closed === 0);
    clock = 51_000; s.tick();
    ok('a page gone past the grace ends it', f.closed === 1 && s.state().state === 'ended' && s.state().why === 'page-gone');
}
for (const [what, act] of [
    ['a changed frame', (s) => s.frame(Buffer.from('x'))],
    ['a word heard', (s, f) => f.emit({ type: 'heard', text: 'hm' })],
]) {
    let clock = 0;
    const f = fakeEngine();
    const page = [];
    const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', now: () => clock, crop: async () => Buffer.alloc(0), orphanMs: 30_000, idleMs: 600_000 });
    await s.start();
    s.attach((e) => page.push(e));
    clock = 500_000; act(s, f); s.tick();
    clock = 1_000_000; s.tick();
    ok(`${what} keeps the session live for ten more minutes`, f.paused === 0);
    clock = 1_101_000; s.tick();
    ok(`ten minutes after ${what}, with nothing since, it pauses`, f.paused === 1 && s.state().state === 'paused' && s.state().why === 'idle');
    ok('the page is told why', page.filter(e => e.type === 'state').at(-1)?.why === 'idle');
    s.end('learner');
}
{
    const f = fakeEngine();
    const page = [];
    const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', crop: async () => Buffer.alloc(0) });
    await s.start();
    s.attach((e) => page.push(e));
    f.emit({ type: 'closed', error: { kind: 'quota', message: 'quota' } });
    await settle();
    ok('an engine that ends with an error ends the session and says why', s.state().state === 'ended' && page.some(e => e.type === 'error' && e.kind === 'quota'));
}
{
    // A window that keeps moving with nobody there (a video, a clock): nothing heard for 30 minutes pauses it.
    let clock = 0;
    const f = fakeEngine();
    const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', now: () => clock, crop: async () => Buffer.alloc(0), orphanMs: 30_000, idleMs: 600_000, unheardMs: 1_800_000 });
    await s.start();
    s.attach(() => {});
    for (clock = 60_000; clock <= 1_800_000; clock += 60_000) { s.frame(Buffer.from(`f${clock}`)); s.tick(); }
    ok('a moving window with nothing heard stays live for 30 minutes', f.paused === 0, f.paused);
    clock = 1_801_000; s.frame(Buffer.from('later')); s.tick();
    ok('past 30 minutes with nothing heard it pauses, however much the window moves', f.paused === 1 && s.state().why === 'unheard', s.state().why);
    s.resume();
    clock = 2_801_000; s.frame(Buffer.from('a')); f.emit({ type: 'heard', text: 'hi' }); s.tick();
    clock = 3_300_000; s.frame(Buffer.from('b')); s.tick();
    clock = 3_700_000; s.frame(Buffer.from('c')); s.tick();
    ok('a word heard starts the 30 minutes again', f.paused === 1 && s.state().state === 'live', s.state().why);
    clock = 4_100_000; s.frame(Buffer.from('d')); s.tick();
    clock = 4_500_000; s.frame(Buffer.from('e')); f.emit({ type: 'heard', text: '  ' }); s.tick();
    clock = 4_602_000; s.frame(Buffer.from('f')); s.tick();
    ok('a transcript with no words in it is not heard', f.paused === 2 && s.state().why === 'unheard', `${f.paused} ${s.state().why}`);
    s.end('learner');
}
{
    // The page attaches once the start is answered: a slow connect is not time the page was gone.
    let clock = 0;
    const f = fakeEngine();
    const slow = (onEvent) => { const e = f.factory(onEvent); const begin = e.start; e.start = async (c) => { clock += 25_000; return begin(c); }; return e; };
    const s = createLiveSession({ startEngine: slow, helpLevel: 'stuck', now: () => clock, crop: async () => Buffer.alloc(0), orphanMs: 30_000 });
    await s.start();
    clock += 10_000; s.tick();
    ok('a connect that took 25 s leaves the page its 30 s to attach', s.state().state === 'live', s.state().why);
    clock += 21_000; s.tick();
    ok('a page that never attaches still ends it', s.state().state === 'ended' && s.state().why === 'page-gone');
}
{
    // The route's ticker runs from the start of the connect: a tick while a connect takes past the
    // grace is not a page gone (none could attach yet).
    let clock = 0;
    const f = fakeEngine();
    let s;
    const slower = (onEvent) => { const e = f.factory(onEvent); const begin = e.start; e.start = async (c) => { clock += 40_000; s.tick(); return begin(c); }; return e; };
    s = createLiveSession({ startEngine: slower, helpLevel: 'stuck', now: () => clock, crop: async () => Buffer.alloc(0), orphanMs: 30_000 });
    await s.start();
    ok('a tick during a 40 s connect does not end it as page-gone', s.state().state === 'live', s.state().why);
    s.end('learner');
}
{
    // A pause takes the link down on purpose; a state says whether the link is up. The real engine
    // reconnects on its own time after a resume, so this one does too.
    const f = fakeEngine();
    const page = [];
    const factory = f.factory;
    f.factory = (onEvent) => ({ ...factory(onEvent), resume: () => { f.resumed++; setImmediate(() => onEvent({ type: 'link', up: true })); } });
    const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', crop: async () => Buffer.alloc(0) });
    await s.start();
    s.attach((e) => page.push(e));
    page.length = 0;
    s.pause();
    ok('a pause reaches the page as a pause, with no reconnect before it', page.length === 1 && page[0].type === 'state' && page[0].state === 'paused', JSON.stringify(page.map(e => `${e.type}:${e.state ?? e.up}`)));
    s.resume();
    ok('a resume says live with the link not up yet', page.at(-1)?.type === 'state' && page.at(-1)?.state === 'live' && page.at(-1)?.link === false, JSON.stringify(page.at(-1)));
    await settle();
    ok('the link coming up is said with a live state that has it up', page.filter(e => e.type === 'state').at(-1)?.link === true && page.at(-1)?.type === 'link' && page.at(-1)?.up === true, JSON.stringify(page.slice(-2)));
    f.emit({ type: 'link', up: false });
    page.length = 0;
    s.setHelpLevel('coach');
    ok('a state sent while the link is down says so', page.at(-1)?.type === 'state' && page.at(-1)?.state === 'live' && page.at(-1)?.link === false, JSON.stringify(page.at(-1)));
    s.end('learner');
}
{
    // The last change before the window goes still reaches the teacher once the gap has passed.
    let clock = 0;
    const f = fakeEngine();
    /** @type {{ fn: () => void, ms: number, cancelled: boolean }[]} */
    const waits = [];
    const later = (fn, ms) => { const w = { fn, ms, cancelled: false }; waits.push(w); return () => { w.cancelled = true; }; };
    const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', now: () => clock, later, crop: async () => Buffer.alloc(0) });
    await s.start();
    s.attach(() => {});
    s.frame(Buffer.from('first'));
    clock += 300;
    s.frame(Buffer.from('last'));
    ok('a change inside the gap waits for the rest of the gap', f.frames.length === 1 && waits.length === 1 && waits[0].ms === 700, JSON.stringify(waits.map(w => w.ms)));
    clock += 700;
    waits[0].fn();
    ok('then goes by itself, with no newer frame to carry it', f.frames.at(-1)?.toString() === 'last', f.frames.map(String).join(','));
    s.frame(Buffer.from('again'));
    s.pause();
    ok('a pause cancels the wait', waits.at(-1)?.cancelled === true);
    s.end('learner');
}

{
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const { cropFrame } = await import('../server/live/crop.js');
    const c = createCanvas(200, 100);
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 200, 100);
    g.fillStyle = '#ff0000'; g.fillRect(100, 50, 100, 50);
    const closeUp = await cropFrame(await c.encode('jpeg', 90), { top: 500, left: 500, bottom: 1000, right: 1000 });
    const img = await loadImage(closeUp);
    const probe = createCanvas(img.width, img.height).getContext('2d');
    probe.drawImage(img, 0, 0);
    const [r, gr, b] = probe.getImageData(img.width >> 1, img.height >> 1, 1, 1).data;
    ok('a closer look is the named quarter, enlarged', closeUp[0] === 0xff && closeUp[1] === 0xd8 && img.width === 400 && img.height === 200 && r > 200 && gr < 60 && b < 60, `${img.width}x${img.height} rgb ${r},${gr},${b}`);
    const { jpegSize } = await import('../server/live/crop.js');
    const size = jpegSize(await c.encode('jpeg', 90));
    ok('a JPEG\'s size is read from its header', size?.width === 200 && size?.height === 100, JSON.stringify(size));
    const bomb = await cropFrame(jpegHeader(65535, 65535), { top: 0, left: 0, bottom: 10, right: 10 }).then(() => 'decoded', (e) => e.message);
    ok('a frame that claims to be huge is refused before it is decoded for a closer look', bomb === 'not a frame that can be enlarged', bomb);
}

// ---------------------------------------------------------------------------
section('6b. the session: what it costs, and what it counts');
{
    const { LIVE_PRICE, emptyUsage, addUsage } = await import('../server/live/price.js');
    // One turn's counts as Gemini 4 Live sent them on 15 Dec 2026 (Z:/tmp/live-measure): the prompt's
    // details leave 505 of its 2,284 tokens unnamed, and thinking is counted apart.
    const turn = {
        promptTokenCount: 2284, responseTokenCount: 122, totalTokenCount: 2738, thoughtsTokenCount: 332,
        promptTokensDetails: [{ modality: 'TEXT', tokenCount: 1252 }, { modality: 'IMAGE', tokenCount: 527 }],
        responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 122 }],
    };
    const u = emptyUsage();
    const usd = addUsage(u, turn);
    // 1252 + 505 text at 0.75, 527 picture at 1, 122 voice at 12, 332 thinking at 4.5, per million.
    const want = (1757 * 0.75 + 527 * 1 + 122 * 12 + 332 * 4.5) / 1e6;
    ok('one turn is priced by kind at Google\'s list prices, the unnamed rest of the prompt as text', Math.abs(usd - want) < 1e-12 && Math.abs(u.usd - want) < 1e-12, `${usd} vs ${want}`);
    ok('the tokens are kept by kind', u.in.TEXT === 1757 && u.in.IMAGE === 527 && u.out.AUDIO === 122 && u.thoughts === 332, JSON.stringify(u));
    addUsage(u, { promptTokenCount: 1000, responseTokenCount: 10, promptTokensDetails: [{ modality: 'NEWKIND', tokenCount: 1000 }], responseTokensDetails: [{ modality: 'NEWKIND', tokenCount: 10 }] });
    ok('a kind the table does not know is priced at the dearest of its side', Math.abs(u.usd - want - (1000 * LIVE_PRICE.in.AUDIO + 10 * LIVE_PRICE.out.AUDIO) / 1e6) < 1e-12, u.usd);
    {
        const v = emptyUsage();
        addUsage(v, { promptTokenCount: 100, promptTokensDetails: [{ modality: 'constructor', tokenCount: 100 }] });
        ok('a kind named like an object\'s own property is priced as an unknown kind, not as NaN', Math.abs(v.usd - 100 * LIVE_PRICE.in.AUDIO / 1e6) < 1e-12 && v.in.UNKNOWN === 100, JSON.stringify(v));
    }
    const before = u.usd;
    addUsage(u, { promptTokenCount: 'lots', responseTokensDetails: 'none' });
    addUsage(u, null);
    ok('counts that are not numbers add nothing', u.usd === before);

    let clock = 0;
    const f = fakeEngine();
    const s = createLiveSession({ startEngine: f.factory, helpLevel: 'stuck', now: () => clock, crop: async () => Buffer.from('c') });
    await s.start();
    const page = [];
    s.attach((e) => page.push(e));
    ok('a session starts at no cost', s.state().usd === 0);
    f.emit({ type: 'heard', text: 'how do I' });
    f.emit({ type: 'heard', text: ' cut this clip?' });
    f.emit({ type: 'audio', data: 'AA' });
    f.emit({ type: 'turn' });
    f.emit({ type: 'usage', usage: turn });
    ok('each turn\'s counts are added to the session\'s cost', Math.abs(s.state().usd - want) < 1e-12, s.state().usd);
    ok('the page is told the new cost as it comes', page.filter(e => e.type === 'state').at(-1)?.usd === s.state().usd);
    f.emit({ type: 'heard', text: 'and now?' });
    f.emit({ type: 'audio', data: 'AA' });
    f.emit({ type: 'turn' });
    f.emit({ type: 'usage', usage: turn });
    ok('the cost is the sum of every turn', Math.abs(s.state().usd - 2 * want) < 1e-12);
    f.emit({ type: 'tool', id: 'n1', name: 'note', args: { text: 'Mixed up cut and trim' } });
    s.frame(Buffer.from('f1'));
    f.emit({ type: 'tool', id: 'l1', name: 'look_closer', args: { box: { top: 0, left: 0, bottom: 500, right: 500 } } });
    await settle();
    f.emit({ type: 'link', up: false });
    f.emit({ type: 'link', up: true });
    clock = 60_000;
    s.end('learner');
    const ended = page.find(e => e.type === 'ended')?.summary;
    ok('the summary says what it cost', Math.abs(ended?.usd - 2 * want) < 1e-12, JSON.stringify(ended));
    ok('the summary counts the learner\'s turns, close-ups, notes and reconnects', ended?.counts?.spoke === 2 && ended.counts.looks === 1 && ended.counts.noted === 1 && ended.counts.reconnects === 1, JSON.stringify(ended?.counts));
    ok('the summary keeps the tokens by kind', ended?.usage?.in?.IMAGE === 2 * 527 && ended.usage.out.AUDIO === 244, JSON.stringify(ended?.usage));
    {
        // The learner speaks, pauses before the reply, resumes and speaks again: two turns of theirs.
        const g = fakeEngine();
        const p = createLiveSession({ startEngine: g.factory, helpLevel: 'stuck', now: () => clock, crop: async () => Buffer.from('c') });
        await p.start();
        const seen = [];
        p.attach((e) => seen.push(e));
        g.emit({ type: 'heard', text: 'wait' });
        p.pause();
        p.resume();
        await settle();
        g.emit({ type: 'heard', text: 'now this' });
        p.end('learner');
        ok('what the learner says after a pause is a turn of its own', seen.find(e => e.type === 'ended')?.summary?.counts?.spoke === 2, JSON.stringify(seen.find(e => e.type === 'ended')?.summary?.counts));
    }
    {
        // The adapter's own socket swaps (going away, a new help level) are planned; only a real drop counts.
        const g = fakeEngine();
        const p = createLiveSession({ startEngine: g.factory, helpLevel: 'stuck', now: () => clock, crop: async () => Buffer.from('c') });
        await p.start();
        const seen = [];
        p.attach((e) => seen.push(e));
        p.setHelpLevel('ask');
        g.emit({ type: 'link', up: false, planned: true });
        g.emit({ type: 'link', up: true });
        const asked = g.reconfigs.length === 1;
        g.emit({ type: 'link', up: false, planned: true });
        g.emit({ type: 'link', up: true });
        g.emit({ type: 'link', up: false });
        g.emit({ type: 'link', up: true });
        p.end('learner');
        const c = seen.find(e => e.type === 'ended')?.summary?.counts;
        ok('planned socket swaps are not counted as dropped links, a real drop is', asked && c?.reconnects === 1, JSON.stringify(c));
    }
    ok('the summary names the help level it ended on', ended?.helpLevel === 'stuck');
}

section('7. the routes');
const { setLiveEngineForTest } = await import('../server/routes/live.js');
const { addConnection, savedKeyOf } = await import('../server/aiConnections.js');
// The route's own timer is caught as it is set, so the test runs what production runs.
const intervals = [];
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => { intervals.push({ fn, ms }); return realSetInterval(fn, ms, ...rest); };
const routeTicker = () => intervals.filter(i => i.ms === 5000 && i.fn.name === 'tickLive').map(i => i.fn);
const { createApp } = await import('../server/app.js');
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (method, path, body, type = 'application/json') => {
    const res = await fetch(`${base}${path}`, {
        method, headers: body === undefined ? {} : { 'content-type': type },
        body: body === undefined ? undefined : (type === 'application/json' ? JSON.stringify(body) : body),
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { }
    return { status: res.status, json, text };
};
/** An event stream read in slices of time. A read that outlasts its slice is kept for the next
 *  one, so no chunk is lost between them. */
const streamText = (body) => {
    const reader = body.getReader();
    let pending = null;
    const s = { text: '' };
    s.readFor = async (ms) => {
        const until = Date.now() + ms;
        while (Date.now() < until) {
            pending ||= reader.read();
            const chunk = await Promise.race([pending, new Promise(res => setTimeout(() => res(null), until - Date.now()))]);
            if (!chunk) break;
            pending = null;
            if (chunk.done) break;
            s.text += new TextDecoder().decode(chunk.value);
        }
    };
    return s;
};
let routeEngine = null;
/** The event streams the gates open, aborted however the gates end. */
const streams = [];
let gotKey = null;
setLiveEngineForTest((key) => { gotKey = key; routeEngine = fakeEngine(); return routeEngine.factory; });
try {
    let r = await call('GET', '/api/live');
    ok('the teacher is off until the Labs switch is on', r.status === 200 && r.json?.labs === 'off', r.text);
    r = await call('POST', '/api/live/sessions', { helpLevel: 'stuck' });
    ok('a session cannot start while it is off', r.status === 409 && r.json?.reason === 'labs-off', r.text);
    r = await call('PUT', '/api/settings/labs_screen_teacher', { value: 'on' });
    ok('the Labs switch is a setting the page may write', r.status === 200, r.text);
    r = await call('POST', '/api/live/sessions', { helpLevel: 'stuck' });
    ok('with no Gemini key it says so', r.status === 409 && r.json?.reason === 'no-key', r.text);
    addConnection({ kind: 'gemini', apiKey: KEY, model: 'gemini-x' });
    ok('a saved Gemini key is bound to Google\'s address', savedKeyOf('gemini', GEMINI_KEY_ORIGIN) === KEY);
    ok('it is given out for no other address', savedKeyOf('gemini', 'https://example.com') === '' && savedKeyOf('gemini') === '');
    r = await call('GET', '/api/live');
    ok('a saved Gemini key makes the engine ready', r.json?.engine?.ready === true && !r.text.includes(KEY), r.text);
    r = await call('POST', '/api/live/sessions', { helpLevel: 'loud' });
    ok('an unknown help level is refused', r.status === 400);
    r = await call('POST', '/api/live/sessions', { helpLevel: 'coach' });
    const id = r.json?.id;
    ok('a session starts', r.status === 200 && typeof id === 'string' && id.length >= 16, r.text);
    ok('the engine got the key from the credentials file', gotKey === KEY);
    ok('the start answer holds no key', !r.text.includes(KEY));
    r = await call('POST', '/api/live/sessions', { helpLevel: 'coach' });
    ok('one session at a time', r.status === 409 && r.json?.reason === 'busy');

    const ctrl = new AbortController();
    streams.push(ctrl);
    const sse = await fetch(`${base}/api/live/sessions/${id}/events`, { signal: ctrl.signal });
    ok('the event stream opens', sse.status === 200 && /text\/event-stream/.test(sse.headers.get('content-type') || ''));
    const stream = streamText(sse.body);
    routeEngine.emit({ type: 'tool', id: 'x1', name: 'point', args: { at: { x: 10, y: 20 } } });
    await stream.readFor(300);
    ok('the page hears the state and the mark', stream.text.includes('"type":"state"') && stream.text.includes('"type":"mark"'), stream.text.slice(0, 300));

    const media = (kind, query) => `/api/live/sessions/${id}/${kind}?${query}`;
    r = await call('POST', media('audio', 'e=0'), Buffer.alloc(3200), 'application/octet-stream');
    ok('audio is taken', r.status === 204 && routeEngine.audio.length === 1 && routeEngine.audio[0].length === 3200, r.text);
    r = await call('POST', media('audio', 'e=0'), Buffer.alloc(200_000), 'application/octet-stream');
    ok('an audio chunk past the limit is refused', r.status === 413, r.status);
    r = await call('POST', `/api/live/sessions/${id}/audio`, Buffer.alloc(3200), 'application/octet-stream');
    ok('audio that does not name its epoch is refused', r.status === 400 && routeEngine.audio.length === 1, r.status);
    r = await call('POST', media('frame', 'e=0&n=1'), jpegHeader(160, 90), 'image/jpeg');
    ok('a JPEG frame is taken', r.status === 204 && routeEngine.frames.length === 1, r.status);
    r = await call('POST', media('frame', 'e=0'), jpegHeader(160, 90), 'image/jpeg');
    ok('a frame that does not say its number is refused', r.status === 400 && routeEngine.frames.length === 1, r.status);
    r = await call('POST', media('frame', 'e=0&n=2'), Buffer.from('not a picture'), 'image/jpeg');
    ok('a frame that is not a JPEG is refused', r.status === 400);
    r = await call('POST', media('frame', 'e=0&n=2'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg');
    ok('a JPEG whose size cannot be read is refused', r.status === 400 && routeEngine.frames.length === 1, r.status);
    r = await call('POST', media('frame', 'e=0&n=2'), jpegHeader(4097, 100), 'image/jpeg');
    ok('a frame wider than 4096 px is refused', r.status === 400 && routeEngine.frames.length === 1, r.status);
    r = await call('POST', media('frame', 'e=0&n=2'), jpegHeader(100, 65535), 'image/jpeg');
    ok('a frame taller than 4096 px is refused', r.status === 400 && routeEngine.frames.length === 1, r.status);
    r = await call('POST', media('frame', 'e=0&n=2'), jpegHeader(4096, 4096), 'image/jpeg');
    ok('a frame of 4096 px a side is taken', r.status === 204, r.status);
    r = await call('POST', media('frame', 'e=0&n=1'), jpegHeader(160, 90), 'image/jpeg');
    ok('a picture that arrives after a newer one is refused as stale', r.status === 409 && r.json?.reason === 'stale', r.text);
    await call('POST', `/api/live/sessions/${id}/pause`, {});
    r = await call('POST', `/api/live/sessions/${id}/resume`, {});
    ok('a resume answers with the new epoch', r.json?.epoch === 1, r.text);
    r = await call('POST', media('audio', 'e=0'), Buffer.alloc(3200), 'application/octet-stream');
    ok('audio captured before the pause is refused after the resume', r.status === 409 && r.json?.reason === 'stale' && routeEngine.audio.length === 1, r.text);
    r = await call('POST', media('frame', 'e=0&n=3'), jpegHeader(160, 90), 'image/jpeg');
    ok('so is a picture', r.status === 409 && r.json?.reason === 'stale', r.text);
    const framesBefore = routeEngine.frames.length;
    r = await call('POST', media('frame', 'e=1&n=1'), jpegHeader(160, 90), 'image/jpeg');
    ok('a picture of the new epoch is taken and sent', r.status === 204 && routeEngine.frames.length === framesBefore + 1, r.status);
    r = await call('POST', `/api/live/sessions/${id}/help`, { level: 'ask' });
    ok('the help level changes', r.status === 200 && routeEngine.reconfigs.at(-1)?.proactiveVideo === false);
    r = await call('POST', `/api/live/sessions/${id}/pause`, { press: 'k3x9.4' });
    ok('a Pause sent with the press\'s mark is paused by that mark', r.json?.state === 'paused' && r.json?.pausedBy === 'k3x9.4', r.text);
    // Requests of one page that arrive out of order: Pause 5 lands on the pause 4 made, then late ones.
    r = await call('POST', `/api/live/sessions/${id}/pause`, { press: 'k3x9.5' });
    ok('a newer Pause of the page landing on its older one\'s pause takes it over, so its answer names it', r.json?.state === 'paused' && r.json?.pausedBy === 'k3x9.5', r.text);
    r = await call('POST', `/api/live/sessions/${id}/pause`, { press: 'k3x9.3' });
    ok('an older one landing late does not', r.json?.pausedBy === 'k3x9.5', r.text);
    r = await call('POST', `/api/live/sessions/${id}/resume`, { after: 'k3x9.4' });
    ok('a Resume pressed before the Pause that holds it, landing after, is refused', r.json?.state === 'paused' && r.json?.pausedBy === 'k3x9.5', r.text);
    r = await call('POST', `/api/live/sessions/${id}/resume`, { after: 'k3x9.5' });
    ok('one pressed after it resumes, and clears the mark', r.json?.state === 'live' && r.json?.pausedBy === null, r.text);
    await call('POST', `/api/live/sessions/${id}/pause`, { press: 'k3x9.6' });
    r = await call('POST', `/api/live/sessions/${id}/resume`, {});
    ok('a Resume with no mark (as the strip and the key send) resumes', r.json?.state === 'live', r.text);
    // Pause 7, then Resume pressed after it: the Resume lands first, the Pause last.
    await call('POST', `/api/live/sessions/${id}/resume`, { after: 'k3x9.7' });
    r = await call('POST', `/api/live/sessions/${id}/pause`, { press: 'k3x9.7' });
    ok('a Pause landing after the Resume pressed after it leaves the session live', r.json?.state === 'live', r.text);
    r = await call('POST', `/api/live/sessions/${id}/pause`, { press: 'k3x9.8' });
    ok('a newer Pause of that page still pauses', r.json?.state === 'paused' && r.json?.pausedBy === 'k3x9.8', r.text);
    // The page reloads; its last Resume, held up on the way, lands after the new page's Pause.
    const oldPageSeen = r.json?.seq;
    r = await call('POST', `/api/live/sessions/${id}/pause`, { press: 'n7q2.1' });
    r = await call('POST', `/api/live/sessions/${id}/resume`, { after: 'k3x9.8', seen: oldPageSeen });
    ok('a Resume from a page reloaded since, landing after the new page\'s Pause, is refused', r.json?.state === 'paused' && r.json?.pausedBy === 'n7q2.1', r.text);
    r = await call('POST', `/api/live/sessions/${id}/resume`, { after: 'n7q2.1', seen: r.json?.seq });
    ok('the new page\'s own Resume resumes', r.json?.state === 'live', r.text);
    r = await call('POST', `/api/live/sessions/${id}/pause`, { press: 'n7q2.2' });
    r = await call('POST', `/api/live/sessions/${id}/resume`, { after: 'p5w1.0', seen: r.json?.seq });
    ok('a page loaded after a pause it did not make, and that saw it, resumes it', r.json?.state === 'live', r.text);
    // A Resume held up on the way while the learner resumed and paused again on the strip (no mark).
    const beforeStrip = r.json?.seq;
    await call('POST', `/api/live/sessions/${id}/pause`, {});
    r = await call('POST', `/api/live/sessions/${id}/resume`, { after: 'p5w1.0', seen: beforeStrip });
    ok('a page\'s Resume that had not seen a pause from the strip is refused', r.json?.state === 'paused', r.text);
    r = await call('POST', `/api/live/sessions/${id}/resume`, { after: 'p5w1.0', seen: r.json?.seq });
    ok('one that had seen it resumes', r.json?.state === 'live', r.text);
    // A mark whose press number is not a number orders nothing: it is taken as no mark.
    r = await call('POST', `/api/live/sessions/${id}/pause`, { press: 'p5w1.bad' });
    ok('a Pause marked with no press number is not echoed', r.json?.state === 'paused' && r.json?.pausedBy === null, r.text);
    r = await call('POST', `/api/live/sessions/${id}/pause`, { press: 'p5w1.2' });
    ok('and a well-formed Pause after it still takes the pause over', r.json?.pausedBy === 'p5w1.2', r.text);
    r = await call('POST', `/api/live/sessions/${id}/resume`, { after: 'p5w1.2', seen: r.json?.seq });
    // The page's Pause 1 and its Resume after it are both held up on the way; meanwhile the learner pauses
    // on the strip (no mark). The Pause lands and takes that pause over, then the Resume lands.
    const beforeStripPause = r.json?.seq;
    await call('POST', `/api/live/sessions/${id}/pause`, {});
    r = await call('POST', `/api/live/sessions/${id}/pause`, { press: 'r2d.1' });
    ok('a page\'s late Pause takes over a pause from the strip', r.json?.state === 'paused' && r.json?.pausedBy === 'r2d.1', r.text);
    r = await call('POST', `/api/live/sessions/${id}/resume`, { after: 'r2d.1', seen: beforeStripPause });
    ok('its Resume, pressed before the strip\'s Pause and landing after, leaves it paused all the same', r.json?.state === 'paused', r.text);
    r = await call('POST', `/api/live/sessions/${id}/resume`, { after: 'r2d.1', seen: r.json?.seq });
    ok('a Resume of the page that had seen the strip\'s Pause resumes', r.json?.state === 'live', r.text);
    // Unmute (press 1) held up on the way; Mute (press 2) lands first.
    r = await call('POST', `/api/live/sessions/${id}/mute`, { on: true, press: 'p5w1.2' });
    ok('a Mute sent with its press\'s mark mutes', r.json?.muted === true, r.text);
    r = await call('POST', `/api/live/sessions/${id}/mute`, { on: false, press: 'p5w1.1' });
    ok('an Unmute pressed before it, landing after, is refused', r.json?.muted === true, r.text);
    r = await call('POST', `/api/live/sessions/${id}/mute`, { on: false, press: 'p5w1.3' });
    ok('an Unmute pressed after it unmutes', r.json?.muted === false, r.text);
    await call('POST', `/api/live/sessions/${id}/mute`, { on: true });
    r = await call('POST', `/api/live/sessions/${id}/mute`, { on: false });
    ok('mutes with no mark (as the strip sends) still go through', r.json?.muted === false, r.text);
    // Two Resumes after Pause 1, one held up; then Pause 2 and Resume 2, the Resume landing first; then
    // the held-up Resume 1, then Pause 2. The Resume after 2 stands: the record never goes back to 1.
    await call('POST', `/api/live/sessions/${id}/pause`, { press: 'q8a.1' });
    r = await call('POST', `/api/live/sessions/${id}/resume`, { after: 'q8a.1', seen: r.json?.seq + 100 });
    await call('POST', `/api/live/sessions/${id}/resume`, { after: 'q8a.2', seen: r.json?.seq });
    await call('POST', `/api/live/sessions/${id}/resume`, { after: 'q8a.1', seen: r.json?.seq });
    r = await call('POST', `/api/live/sessions/${id}/pause`, { press: 'q8a.2' });
    ok('a Pause landing after its Resume stays undone, even after an older Resume landed in between', r.json?.state === 'live', r.text);
    // Page A's Unmute 1 held up, its Mute 2 heard; then page B (reloaded) presses Unmute 1 and Mute 2.
    await call('POST', `/api/live/sessions/${id}/mute`, { on: true, press: 'a4a.2' });
    await call('POST', `/api/live/sessions/${id}/mute`, { on: false, press: 'b4b.1' });
    await call('POST', `/api/live/sessions/${id}/mute`, { on: true, press: 'b4b.2' });
    r = await call('POST', `/api/live/sessions/${id}/mute`, { on: false, press: 'a4a.1' });
    ok('a page\'s late Unmute is refused even after another page pressed since', r.json?.muted === true, r.text);
    // Muted; the page's Unmute is held up on the way while the learner unmutes and mutes again on the strip.
    const mutedSeen = r.json?.seq;
    await call('POST', `/api/live/sessions/${id}/mute`, { on: false });
    await call('POST', `/api/live/sessions/${id}/mute`, { on: true });
    r = await call('POST', `/api/live/sessions/${id}/mute`, { on: false, press: 's6m.1', seen: mutedSeen });
    ok('a page\'s Unmute pressed before a Mute on the strip, landing after it, is refused', r.json?.muted === true, r.text);
    r = await call('POST', `/api/live/sessions/${id}/mute`, { on: false, press: 's6m.2', seen: r.json?.seq });
    ok('one pressed after the page saw that Mute unmutes', r.json?.muted === false, r.text);
    // Mute 1 of the page held up; Mute on the strip; the page's Unmute 2, which had not seen it, refused;
    // Unmute on the strip; then Mute 1 lands, older than the refused Unmute 2.
    const unmutedSeen = r.json?.seq;
    await call('POST', `/api/live/sessions/${id}/mute`, { on: true });
    r = await call('POST', `/api/live/sessions/${id}/mute`, { on: false, press: 's6m.4', seen: unmutedSeen });
    ok('(the Unmute that had not seen the strip\'s Mute is refused)', r.json?.muted === true, r.text);
    await call('POST', `/api/live/sessions/${id}/mute`, { on: false });
    r = await call('POST', `/api/live/sessions/${id}/mute`, { on: true, press: 's6m.3', seen: unmutedSeen });
    ok('a page\'s Mute pressed before its refused Unmute, landing after, is not applied', r.json?.muted === false, r.text);
    await call('POST', `/api/live/sessions/${id}/mute`, { on: false });
    r = await call('POST', `/api/live/sessions/${id}/pause`, { press: '<b>x</b>' });
    ok('a mark that is not letters, digits, dots or dashes is not echoed', r.json?.state === 'paused' && r.json?.pausedBy === null, r.text);
    r = await call('POST', `/api/live/sessions/${id}/pause`, {});
    ok('nor is one from a pause without one', r.json?.pausedBy === null, r.text);
    await call('POST', `/api/live/sessions/${id}/resume`, {});
    r = await call('POST', `/api/live/sessions/nope/audio`, Buffer.alloc(10), 'application/octet-stream');
    ok('another session id is not found', r.status === 404);
    routeEngine.emit({ type: 'heard', text: 'my secret words' });
    routeEngine.emit({ type: 'audio', data: 'AA' });
    routeEngine.emit({ type: 'usage', usage: { promptTokenCount: 4000, responseTokenCount: 100, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 4000 }], responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 100 }] } });
    r = await call('GET', '/api/live/history');
    ok('no past session is listed while none has ended', r.status === 200 && Array.isArray(r.json?.sessions) && r.json.sessions.length === 0, r.text);
    r = await call('POST', `/api/live/sessions/${id}/end`, {});
    ok('the session ends', r.status === 200 && routeEngine.closed === 1);
    ok('the end answer says what it cost', Math.abs(r.json?.usd - (4000 * 3 + 100 * 12) / 1e6) < 1e-12, r.text);
    r = await call('GET', '/api/live/history');
    const past = r.json?.sessions?.[0];
    ok('an ended session is listed with its time, cost and counts', r.status === 200 && r.json.sessions.length === 1
        && /^\d{4}-\d\d-\d\dT/.test(past?.startedAt) && /^\d{4}-\d\d-\d\dT/.test(past?.endedAt) && past.startedAt <= past.endedAt
        && Math.abs(past.usd - 0.0132) < 1e-9 && past.replies === 1 && past.marks === 1 && past.spoke === 1 && past.helpLevel === 'ask' && past.why === 'learner', r.text);
    ok('the list says which prices it used', /^\d{4}-\d\d-\d\d$/.test(r.json?.pricedAt || ''), r.text);
    ok('nothing said or shown is kept with it', !r.text.includes('my secret words') && !r.text.includes('Export'), r.text);
    const { recordsDir } = await import('../server/live/record.js');
    const { existsSync, readdirSync } = await import('node:fs');
    ok('with the record switch off, no record is written', past?.recorded === false && (!existsSync(recordsDir()) || readdirSync(recordsDir()).length === 0));
    r = await call('GET', `/api/live/history/${past?.id}/record`);
    ok('and none can be opened', r.status === 404, r.status);

    // The record switch on: what was said, the marks and the picture at each reply are kept.
    r = await call('PUT', '/api/settings/labs_screen_teacher_record', { value: 'on' });
    ok('the record switch is a setting the page may write', r.status === 200, r.text);
    ok('the status says a record is kept', (await call('GET', '/api/live')).json?.record === 'on');
    // A folder left by an earlier library under the id this session will get.
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const staleDir = join(recordsDir(), String(Number(past?.id) + 1));
    mkdirSync(staleDir, { recursive: true });
    writeFileSync(join(staleDir, '9.jpg'), 'old');
    r = await call('POST', '/api/live/sessions', { helpLevel: 'stuck', record: true });
    const rid = r.json?.id;
    const rctrl = new AbortController();
    streams.push(rctrl);
    await fetch(`${base}/api/live/sessions/${rid}/events`, { signal: rctrl.signal });
    await call('POST', `/api/live/sessions/${rid}/frame?e=0&n=1`, jpegHeader(320, 200), 'image/jpeg');
    routeEngine.emit({ type: 'heard', text: 'Where is ' });
    routeEngine.emit({ type: 'heard', text: 'the export button?' });
    routeEngine.emit({ type: 'audio', data: 'AA' });
    routeEngine.emit({ type: 'said', text: 'Look at ' });
    routeEngine.emit({ type: 'said', text: 'the top right.' });
    routeEngine.emit({ type: 'tool', id: 'r1', name: 'ring', args: { box: { top: 10, left: 800, bottom: 60, right: 990 }, why: 'Export' } });
    routeEngine.emit({ type: 'turn' });
    // A second reply on a window that has not changed.
    routeEngine.emit({ type: 'audio', data: 'AA' });
    routeEngine.emit({ type: 'said', text: 'Press it.' });
    routeEngine.emit({ type: 'turn' });
    { // The recorder alone: a mark on a window that changed since the reply began.
        const { createRecorder, readRecord, deleteRecord } = await import('../server/live/record.js');
        const rec = createRecorder(), ring = (id) => ({ kind: 'mark', mark: { id, kind: 'ring' } });
        rec.add({ t: 1, kind: 'picture', jpeg: jpegHeader(320, 200) });
        rec.add({ t: 2, ...ring('m1'), jpeg: jpegHeader(320, 200) });
        rec.add({ t: 3, ...ring('m2'), jpeg: jpegHeader(640, 400) });
        rec.add({ t: 4, ...ring('m3') });
        rec.save(900001);
        const order = readRecord(900001)?.entries.map(e => (e.kind === 'picture' ? e.n : e.mark.id));
        ok('a mark is kept after the picture it was placed on, a new one only when the window changed', JSON.stringify(order) === '[1,"m1",2,"m2","m3"]' && JSON.stringify(readRecord(900001).entries.filter(e => e.mark).map(e => e.n ?? 0)) === '[1,2,0]' && !readRecord(900001).entries.some(e => e.jpeg), JSON.stringify(order));
        deleteRecord(900001);
    }
    await settle();
    await call('POST', `/api/live/sessions/${rid}/end`, {});
    rctrl.abort();
    r = await call('GET', '/api/live/history');
    const kept = r.json?.sessions?.[0];
    ok('a session with the switch on is listed as recorded', kept?.recorded === true && r.json.sessions.length === 2, r.text);
    r = await call('GET', `/api/live/history/${kept?.id}/record`);
    const entries = r.json?.entries || [];
    ok('the record joins the words into lines, each with its speaker and time', entries.some(e => e.kind === 'you' && e.text === 'Where is the export button?' && typeof e.t === 'number')
        && entries.some(e => e.kind === 'teacher' && e.text === 'Look at the top right.'), r.text);
    ok('it keeps the marks', entries.some(e => e.kind === 'mark' && e.mark?.why === 'Export' && e.mark.box.left === 800), r.text);
    ok('the record is not cached, so a deleted one stops showing', /no-store/.test((await fetch(`${base}/api/live/history/${kept?.id}/record`)).headers.get('cache-control') || ''));
    const pic = entries.find(e => e.kind === 'picture');
    ok('it keeps the picture the teacher had as its reply began, before the reply', pic?.n === 1 && entries.indexOf(pic) < entries.findIndex(e => e.kind === 'teacher'), r.text);
    r = await fetch(`${base}/api/live/history/${kept?.id}/pictures/1`);
    const picBytes = Buffer.from(await r.arrayBuffer());
    ok('the picture opens as the JPEG that was sent', r.status === 200 && /image\/jpeg/.test(r.headers.get('content-type') || '') && picBytes.equals(jpegHeader(320, 200)));
    const pics = entries.filter(e => e.kind === 'picture');
    ok('a reply on an unchanged window points at the picture already kept', pics.length === 2 && pics.every(e => e.n === 1), JSON.stringify(pics));
    ok('a picture that is not there is not found', (await call('GET', `/api/live/history/${kept?.id}/pictures/2`)).status === 404);
    ok('a record replaces what an earlier library left in its folder', kept?.id === Number(past?.id) + 1 && !existsSync(join(staleDir, '9.jpg')), kept?.id);
    r = await fetch(`${base}/api/live/history/${kept?.id}/pictures/1`);
    ok('a picture is not cached, so a deleted record stops showing', /no-store/.test(r.headers.get('cache-control') || ''), r.headers.get('cache-control'));
    ok('a path that is not a session number is not found', (await call('GET', '/api/live/history/..%2F..%2Fsecrets/record')).status === 404);
    r = await call('DELETE', `/api/live/history/${kept?.id}/record`);
    ok('a record can be deleted', r.status === 200 && r.json?.deleted === true && !existsSync(join(recordsDir(), String(kept?.id))), r.status);
    r = await call('GET', '/api/live/history');
    ok('the session stays listed, no longer recorded', r.json?.sessions?.[0]?.id === kept?.id && r.json.sessions[0].recorded === false && r.json.sessions[0].usd >= 0, r.text);
    ok('and its record is gone', (await call('GET', `/api/live/history/${kept?.id}/record`)).status === 404);

    // A page loaded before the switch was turned on told the learner nothing is stored: its session keeps no record.
    r = await call('POST', '/api/live/sessions', { helpLevel: 'stuck' });
    const untoldId = r.json?.id;
    routeEngine.emit({ type: 'heard', text: 'Hello?' });
    routeEngine.emit({ type: 'audio', data: 'AA' });
    routeEngine.emit({ type: 'said', text: 'Hi.' });
    routeEngine.emit({ type: 'turn' });
    await call('POST', `/api/live/sessions/${untoldId}/end`, {});
    r = await call('GET', '/api/live/history');
    ok('a start whose page did not say a record is kept keeps none, with the switch on', r.json?.sessions?.[0]?.recorded === false && r.json.sessions.length === 3
        && !existsSync(join(recordsDir(), String(r.json.sessions[0].id))), r.text);

    // The switch turned off during a session: no record is written at its end.
    r = await call('POST', '/api/live/sessions', { helpLevel: 'stuck', record: true });
    const offId = r.json?.id;
    routeEngine.emit({ type: 'heard', text: 'Keep this?' });
    routeEngine.emit({ type: 'audio', data: 'AA' });
    routeEngine.emit({ type: 'said', text: 'No.' });
    await call('PUT', '/api/settings/labs_screen_teacher_record', { value: 'off' });
    await call('POST', `/api/live/sessions/${offId}/end`, {});
    r = await call('GET', '/api/live/history');
    ok('the record switch turned off during a session keeps no record of it', r.json?.sessions?.[0]?.recorded === false && r.json.sessions.length === 4
        && !existsSync(join(recordsDir(), String(r.json.sessions[0].id))), r.text);
    await stream.readFor(300);
    ok('the page hears the end', stream.text.includes('"type":"ended"'));
    r = await call('POST', `/api/live/sessions/${id}/audio`, Buffer.alloc(10), 'application/octet-stream');
    ok('an ended session takes nothing', r.status === 404);
    r = await call('GET', '/api/live');
    ok('no session is left on', r.json?.session === null, r.text);
    ctrl.abort();

    const timersBefore = routeTicker().length;
    r = await call('POST', '/api/live/sessions', { helpLevel: 'stuck' });
    const labsId = r.json?.id;
    const tickers = routeTicker().slice(timersBefore);
    ok('starting a session starts the route\'s checks every 5 seconds, on one timer', tickers.length === 1, tickers.length);
    const tick = tickers[0] ?? (() => {});
    tick();
    ok('with the switch on, the checks leave a session running', routeEngine.closed === 0 && (await call('GET', '/api/live')).json?.session?.id === labsId);
    await call('PUT', '/api/settings/labs_screen_teacher', { value: 'off' });
    tick();
    r = await call('GET', '/api/live');
    ok('the Labs switch turned off ends a running session', routeEngine.closed === 1 && r.json?.session === null, r.text);
    await call('PUT', '/api/settings/labs_screen_teacher', { value: 'on' });

    // A slow connect: the switch turned off while it waits ends it, whether a check runs first or not.
    let finishStart = () => {};
    let slowClosed = 0;
    setLiveEngineForTest(() => (onEvent) => ({
        start: () => new Promise((resolve, reject) => {
            finishStart = (ok) => (ok ? resolve() : reject(Object.assign(new Error('closed before it was ready'), { kind: 'dropped' })));
        }),
        audio() {}, frame() {}, answer() {}, instruct() {}, reconfigure() {}, pause() {}, resume() {},
        close: () => { slowClosed++; finishStart(false); onEvent({ type: 'closed' }); },
    }));
    const slowTimers = routeTicker().length;
    let slow = call('POST', '/api/live/sessions', { helpLevel: 'stuck' });
    for (let i = 0; i < 100 && routeTicker().length === slowTimers; i++) await new Promise(res => setTimeout(res, 5));
    const slowTick = routeTicker()[slowTimers];
    ok('the checks run while a session is still connecting', typeof slowTick === 'function');
    await call('PUT', '/api/settings/labs_screen_teacher', { value: 'off' });
    slowTick?.();
    r = await slow;
    ok('the switch turned off during a slow connect ends it, and the start says why', r.status === 409 && r.json?.reason === 'labs-off' && slowClosed === 1, r.text);
    await call('PUT', '/api/settings/labs_screen_teacher', { value: 'on' });
    const slowTimers2 = routeTicker().length;
    slow = call('POST', '/api/live/sessions', { helpLevel: 'stuck' });
    for (let i = 0; i < 100 && routeTicker().length === slowTimers2; i++) await new Promise(res => setTimeout(res, 5));
    await call('PUT', '/api/settings/labs_screen_teacher', { value: 'off' });
    finishStart(true);
    r = await slow;
    ok('turned off between two checks, a connect that succeeds still ends before the page is answered', r.status === 409 && r.json?.reason === 'labs-off' && slowClosed === 2 && (await call('GET', '/api/live')).json?.session === null, r.text);
    await call('PUT', '/api/settings/labs_screen_teacher', { value: 'on' });

    {
        // The server stopping (Quit, a closed desktop window) ends the running session as End
        // does, so it is listed with its cost and its record rather than lost.
        const { endLiveSession } = await import('../server/routes/live.js');
        let quitEngine = null;
        setLiveEngineForTest(() => { quitEngine = fakeEngine(); return quitEngine.factory; });
        await call('PUT', '/api/settings/labs_screen_teacher_record', { value: 'on' });
        const before = (await call('GET', '/api/live/history')).json?.sessions?.length;
        r = await call('POST', '/api/live/sessions', { helpLevel: 'stuck', record: true });
        quitEngine?.emit({ type: 'usage', usage: { promptTokenCount: 1000, promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 1000 }] } });
        quitEngine?.emit({ type: 'heard', text: 'Before it stops' });
        quitEngine?.emit({ type: 'turn' });
        endLiveSession('shutdown');
        const after = (await call('GET', '/api/live/history')).json?.sessions || [];
        ok('a session running when the server stops is ended and listed', r.status === 200 && quitEngine?.closed === 1
            && after.length === before + 1 && after[0]?.why === 'shutdown' && (await call('GET', '/api/live')).json?.session === null, JSON.stringify(after[0]));
        const quitRecord = (await call('GET', `/api/live/history/${after[0]?.id}/record`)).json?.entries || [];
        ok('and its record is kept', after[0]?.recorded === true && quitRecord.some(e => e.kind === 'you' && e.text === 'Before it stops'), JSON.stringify(quitRecord));
        await call('PUT', '/api/settings/labs_screen_teacher_record', { value: 'off' });
        endLiveSession('shutdown');
        ok('and with none running, stopping does nothing', (await call('GET', '/api/live/history')).json?.sessions?.length === after.length);
        // The stop path itself: the session ends before the database closes.
        const stop = readFileSync(join(fileURLToPath(new URL('..', import.meta.url)), 'server/index.js'), 'utf8').match(/export function shutdownProcess[\s\S]*?\n\}/)?.[0] || '';
        ok('the server ends the session before it closes the database', stop.indexOf("endLiveSession('shutdown')") > 0 && stop.indexOf("endLiveSession('shutdown')") < stop.indexOf('stopWithin('), stop);
    }

    // The real adapter behind the route, its socket faked: what the engine says
    // on the way out reaches the page without the key, even when it quotes it.
    setLiveEngineForTest((key) => (onEvent) => geminiEngine({ key, onEvent, open: (url, init) => new FakeSocket(url, init), retryDelaysMs: [] }));
    const socketOpened = async () => { for (let i = 0; i < 400 && !FakeSocket.all.length; i++) await new Promise(res => setTimeout(res, 5)); return FakeSocket.all[0]; };
    FakeSocket.all = [];
    const listedBefore = (await call('GET', '/api/live/history')).json?.sessions?.length;
    let pending = call('POST', '/api/live/sessions', { helpLevel: 'stuck' });
    (await socketOpened()).drop(1007, `API key not valid: ${KEY}`);
    r = await pending;
    ok('a key refused at the start is said as such, without the key', r.status === 502 && r.json?.reason === 'key' && !r.text.includes(KEY), r.text);
    ok('a session that never went live is not listed as a past session', (await call('GET', '/api/live/history')).json?.sessions?.length === listedBefore, listedBefore);
    {
        // Every session the library keeps can be reached from the list, so every record can be opened and deleted.
        const { recordLiveSession } = await import('../server/live/history.js');
        const at = new Date('2026-12-01T10:00:00Z').getTime();
        for (let i = 0; i < 60; i++) recordLiveSession({ startedAt: at + i * 60_000, endedAt: at + i * 60_000 + 30_000, summary: { liveMs: 30_000, help: { turns: 1, marks: 0 } } });
        ok('the list holds every kept session, not only the newest fifty', (await call('GET', '/api/live/history')).json?.sessions?.length === listedBefore + 60);
    }
    {
        // A session on a window (the desktop helper) is for this computer only, its past too:
        // another device is not told of it, and cannot open, read the pictures of or delete its record.
        const { recordLiveSession } = await import('../server/live/history.js');
        const at = new Date('2026-12-02T10:00:00Z').getTime();
        const winId = recordLiveSession({ startedAt: at, endedAt: at + 60_000, summary: { liveMs: 60_000, mode: 'window', help: { turns: 1, marks: 0 } }, recorded: true });
        // Real files behind the row, so a 404 below is the refusal and not a missing file.
        const { createRecorder, readRecord, deleteRecord } = await import('../server/live/record.js');
        const winRec = createRecorder();
        winRec.add({ t: 1, kind: 'you', text: 'what is on my screen' });
        winRec.add({ t: 2, kind: 'picture', jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) });
        winRec.save(winId);
        for (const p of ['record', 'pictures/1']) {
            const res = await call('GET', `/api/live/history/${winId}/${p}`);
            ok(`this computer can GET ${p} of a window session`, res.status === 200, res.status);
        }
        // Another device that may use the server (one opened to the network on purpose) is not this computer.
        const openBefore = process.env.AUTH_ALLOW_OPEN_REMOTE;
        process.env.AUTH_ALLOW_OPEN_REMOTE = '1';
        const away = { 'x-forwarded-for': '203.0.113.9' };
        const here = (await call('GET', '/api/live/history')).json?.sessions || [];
        ok('a window session is listed on this computer, with its record', here.some(s => s.id === winId && s.recorded === true), JSON.stringify(here.slice(0, 2)));
        const there = await (await fetch(`${base}/api/live/history`, { headers: away })).json();
        ok('another device may read the list', Array.isArray(there.sessions), JSON.stringify(there).slice(0, 200));
        ok('another device is not told of a window session at all', Array.isArray(there.sessions) && !there.sessions.some(s => s.id === winId) && there.sessions.length === here.length - 1, there.sessions?.length);
        for (const [m, p] of [['GET', 'record'], ['GET', 'pictures/1'], ['DELETE', 'record']]) {
            const res = await fetch(`${base}/api/live/history/${winId}/${p}`, { method: m, headers: away });
            ok(`another device cannot ${m} ${p} of a window session`, res.status === 404, res.status);
        }
        ok('and its record is still kept', (await call('GET', '/api/live/history')).json?.sessions?.find(s => s.id === winId)?.recorded === true);
        // A record at its limit of entries takes nothing more, also not onto the line it ends with.
        const full = createRecorder();
        for (let i = 1; i < 20_000; i++) full.add({ t: i, kind: 'note', text: 'n' });
        full.add({ t: 20_000, kind: 'teacher', text: 'the last line' });
        full.add({ t: 20_001, kind: 'teacher', text: ' and more' });
        full.add({ t: 20_002, kind: 'note', text: 'late' });
        full.save(990_001);
        const kept = readRecord(990_001)?.entries || [];
        ok('a full record keeps 20,000 entries and adds nothing more', kept.length === 20_000 && kept.at(-1).text === 'the last line', JSON.stringify([kept.length, kept.at(-1)]));
        deleteRecord(990_001);
        if (openBefore === undefined) delete process.env.AUTH_ALLOW_OPEN_REMOTE; else process.env.AUTH_ALLOW_OPEN_REMOTE = openBefore;
    }
    FakeSocket.all = [];
    pending = call('POST', '/api/live/sessions', { helpLevel: 'stuck' });
    (await socketOpened()).say({ setupComplete: {} });
    r = await pending;
    const echoId = r.json?.id;
    const echoCtrl = new AbortController();
    streams.push(echoCtrl);
    const echo = await fetch(`${base}/api/live/sessions/${echoId}/events`, { signal: echoCtrl.signal });
    const echoed = streamText(echo.body);
    await echoed.readFor(200);
    FakeSocket.all[0].drop(1008, `PERMISSION_DENIED: API key ${KEY} was revoked`);
    await echoed.readFor(300);
    ok('the engine\'s refusal reaches the page as an error, then the end', echoed.text.includes('"type":"error"') && echoed.text.includes('"type":"ended"'), echoed.text.slice(-300));
    ok('no event carries the key, even when the engine quoted it', echoed.text.includes('[key]') && !echoed.text.includes(KEY), echoed.text.slice(-300));
    echoCtrl.abort();
} finally {
    setLiveEngineForTest(null);
    // A stream left open by a step that threw would keep the server from closing.
    for (const c of streams) c.abort();
    await new Promise(r => server.close(r));
    globalThis.setInterval = realSetInterval;
}

// ---------------------------------------------------------------------------
section('8. the outbound guard for the engine socket');
{
    const { safeWebSocket, boundClose } = await import('../server/netSafety.js');
    {
        // On a clock the test moves, so no assertion reads the real one: timers run only when
        // `advance` passes their instant, in order, whatever the machine's load.
        const real = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, clearTimeout: globalThis.clearTimeout, clearInterval: globalThis.clearInterval };
        let at = 0;
        let due = [];
        const add = (fn, ms, every) => { const t = { fn, when: at + ms, every, unref() { return t; } }; due.push(t); return t; };
        const drop = (t) => { due = due.filter(x => x !== t); };
        const advance = (ms) => {
            const until = at + ms;
            for (;;) {
                const next = due.filter(t => t.when <= until).sort((a, b) => a.when - b.when)[0];
                if (!next) break;
                at = next.when;
                if (next.every) next.when += next.every; else drop(next);
                next.fn();
            }
            at = until;
        };
        Object.assign(globalThis, { setTimeout: (fn, ms) => add(fn, ms, 0), setInterval: (fn, ms) => add(fn, ms, ms), clearTimeout: drop, clearInterval: drop });
        try {
            const fake = () => {
                const handlers = [];
                return { readyState: 1, closes: 0, addEventListener: (_t, fn) => handlers.push(fn), close() { this.closes++; }, fire() { for (const h of handlers) h(); } };
            };
            // Our close the peer never answers is cut at the wait; one answered in time is not.
            const silent = fake();
            let cut = 0;
            boundClose(silent, () => { cut++; }, 5000, 1000);
            silent.close(1000, 'ended');
            advance(4999);
            const early = cut;
            advance(1);
            ok('a close the peer never answers is cut after the wait, not before', silent.closes === 1 && early === 0 && cut === 1, `closes ${silent.closes}, cut ${early} then ${cut}`);
            const answered = fake();
            let cut2 = 0;
            boundClose(answered, () => { cut2++; }, 5000, 1000);
            answered.close(1000);
            advance(100);
            answered.fire();
            advance(10000);
            ok('a close answered in time is not cut', cut2 === 0, `cut ${cut2}`);
            // A Close the peer sends is answered by undici with no event: the socket only turns CLOSING,
            // seen at the next look, and cut the wait after that.
            const left = fake();
            let cut3 = 0;
            boundClose(left, () => { cut3++; }, 5000, 1000);
            advance(500);
            left.readyState = 2;
            advance(500 + 4999);
            const early3 = cut3;
            advance(1);
            ok('a close the peer began and never finished is cut the wait after it is seen', early3 === 0 && cut3 === 1, `cut ${early3} then ${cut3}`);
            const finished = fake();
            let cut4 = 0;
            boundClose(finished, () => { cut4++; }, 5000, 1000);
            finished.readyState = 2;
            advance(1000 + 2000);
            finished.readyState = 3;
            finished.fire();
            advance(10000);
            ok('a close the peer began and finished is not cut', cut4 === 0, `cut ${cut4}`);
            ok('a finished close leaves no timer behind', !due.length, `${due.length} left`);
        } finally {
            Object.assign(globalThis, real);
        }
    }
    // Each refused for its own reason: a refusal for some other cause (no network here) proves nothing.
    const refusal = async (url) => { try { await safeWebSocket(url); return 'opened'; } catch (e) { return String(e?.message || e); } };
    let why = await refusal('ws://generativelanguage.googleapis.com/ws');
    ok('a plain ws: address is refused', /scheme "ws:" is not allowed for a live socket \(wss only\)/.test(why), why);
    why = await refusal('wss://127.0.0.1/ws');
    ok('a loopback host is refused', /"127\.0\.0\.1" resolves to a private or loopback address/.test(why), why);
    why = await refusal('wss://192.168.1.10/ws');
    ok('a private host is refused', /"192\.168\.1\.10" resolves to a private or loopback address/.test(why), why);
    why = await refusal('wss://user:pw@generativelanguage.googleapis.com/ws');
    ok('credentials in the address are refused', /must not contain credentials/.test(why), why);
    why = await refusal('https://generativelanguage.googleapis.com/ws');
    ok('an https address is refused', /scheme "https:" is not allowed for a live socket \(wss only\)/.test(why), why);
}

// ---------------------------------------------------------------------------
section('9. the page: what it shares and sends');
{
    const out = join(scratch, 'liveCapture.mjs');
    await esbuild.build({ entryPoints: [join(ROOT, 'src/utils/liveCapture.ts')], bundle: true, format: 'esm', platform: 'neutral', outfile: out, logLevel: 'silent' });
    const { shareProblem, frameChanged, toPcm16, toThumb, noPicturesSent, pictureToSend, pictureSent, RETURN_BEATS, takesOver, pausedStateReleases } = await import(pathToFileURL(out).href);
    // A paused state carries the mark of the Pause press that made it (`pausedBy`); `a.2` is the newest here.
    ok('a paused state made by the newest Pause press lets go of its hold (a Resume on the strip after it is not paused again)', pausedStateReleases('a.2', 'a.2'));
    ok('one an older press made does not, whether the newest is on its way, failed every try, or was lost after the server took the older', !pausedStateReleases('a.1', 'a.2'));
    ok('nor one the strip, the key or the server made', !pausedStateReleases(null, 'a.2') && !pausedStateReleases(undefined, 'a.2'));
    ok('nor one an earlier page made, with no press here', !pausedStateReleases('b.1', null) && !pausedStateReleases(null, null));
    ok('the first state the page hears is taken', takesOver(null, { id: 'a', seq: 4 }));
    ok('a newer state of the same session is taken', takesOver({ id: 'a', seq: 4 }, { id: 'a', seq: 5 }));
    ok('one made before the state taken last is not (a late answer cannot undo a pause)', !takesOver({ id: 'a', seq: 5 }, { id: 'a', seq: 4 }));
    ok('another session\'s state always is', takesOver({ id: 'a', seq: 9 }, { id: 'b', seq: 1 }));
    ok('a window may be shared', shareProblem({ displaySurface: 'window' }) === null);
    ok('a browser tab may be shared', shareProblem({ displaySurface: 'browser' }) === null);
    ok('a whole screen is refused', shareProblem({ displaySurface: 'monitor' }) === 'screen');
    ok('a share that does not say what it is is refused', shareProblem({}) === 'unknown');

    const a = new Uint8Array(64 * 36).fill(100);
    const b = new Uint8Array(64 * 36).fill(100);
    ok('an unchanged picture is not sent again', frameChanged(a, b) === false);
    b.fill(220, 0, 64 * 4);
    ok('a picture where a row changed is', frameChanged(a, b) === true);
    const c = new Uint8Array(64 * 36).fill(101);
    ok('sensor noise alone is not a change', frameChanged(a, c) === false);
    ok('the first picture is always sent', frameChanged(null, a) === true);

    // Red to a green of the same brightness: a grey thumbnail would read the same.
    const rgba = (r, g, b) => new Uint8ClampedArray(16 * 4).map((_, i) => [r, g, b, 255][i % 4]);
    ok('a colour that changes at the same brightness is a change', frameChanged(toThumb(rgba(255, 0, 0)), toThumb(rgba(0, 130, 0))) === true);
    ok('the same colour is not', frameChanged(toThumb(rgba(40, 90, 200)), toThumb(rgba(42, 88, 203))) === false);

    // What is sent of a window: a blinking cursor (A, B, A, B...) after one send each, a dialog
    // closed back onto the earlier view once it holds, a picture the encoder refused again.
    const thumb = (v) => new Uint8Array(48).fill(v);
    const A = thumb(10), B = thumb(200), C = thumb(100);
    let sent = noPicturesSent();
    const beat = (t) => { const go = pictureToSend(sent, t); if (go) pictureSent(sent, t); return go; };
    ok('the first picture goes', beat(A) === true);
    ok('a change goes', beat(B) === true);
    const blinks = [A, B, A, B, A, A, B, B, A, B].map(beat);
    ok('a cursor blinking between the two is not sent again, even caught twice in a row', blinks.every(go => !go), JSON.stringify(blinks));
    sent = noPicturesSent();
    beat(A); beat(C);
    const back = [A, A, A].map(beat);
    ok(`a return to the earlier view is sent once it holds for ${RETURN_BEATS} beats`, back.join() === 'false,false,true', back.join());
    ok('after which the view it left is the earlier one', beat(C) === false && beat(C) === false && beat(C) === true);
    sent = noPicturesSent();
    ok('a picture not recorded as sent (the encoder refused it) goes on the next beat', pictureToSend(sent, A) === true && pictureToSend(sent, A) === true);

    const samples = new Float32Array(480).fill(0.5);
    const pcm = toPcm16(samples, 48000);
    ok('48 kHz becomes 16 kHz', pcm.length === 160, pcm.length);
    ok('as 16-bit samples', pcm instanceof Int16Array && Math.abs(pcm[10] - 16384) < 2, pcm[10]);
    const loud = toPcm16(new Float32Array(16).fill(4), 16000);
    ok('a clipped sample stays in range', loud[0] === 32767);
}

{
    // Every library numbers its sessions from 1: each keeps its records apart, also with one data
    // folder for all of them, one file name in two folders, or names that differ only by `.db`.
    const { spawnSync } = await import('node:child_process');
    const folder = (...name) => {
        const env = { ...process.env, DATA_DIR: join(scratch, 'shared'), DB_PATH: join(scratch, ...name), VAULT_ROOT: join(scratch, 'shared', 'vault') };
        const code = `const m = await import(${JSON.stringify(new URL('../server/live/record.js', import.meta.url).href)}); console.log(m.recordsDir());`;
        return spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env }).stdout.trim();
    };
    const folders = [folder('a', 'one.db'), folder('a', 'other.db'), folder('b', 'one.db'), folder('a', 'one')];
    ok('no two libraries share a folder of session records', folders.every(Boolean) && new Set(folders.map(d => d.toLowerCase())).size === folders.length, folders.join(' '));
    ok('and each is beside its own database, so a library moved with its folder keeps its records',
        folders.every((d, i) => dirname(dirname(d)).toLowerCase() === join(scratch, ['a', 'a', 'b', 'a'][i]).toLowerCase()), folders.join(' '));
    ok('and all are under live-records, which no build or image takes', folders.every(d => /[\\/]live-records[\\/]/.test(d)), folders.join(' '));
}

{
    // A checkout run without a data directory keeps its records in `server/live-records/`: what was
    // said and pictures of the learner's window never reach git, a Docker image or a desktop zip.
    const repo = fileURLToPath(new URL('..', import.meta.url));
    const listed = (f) => readFileSync(join(repo, f), 'utf8').split(/\r?\n/).map(l => l.trim());
    ok('.gitignore leaves session records out at any depth', listed('.gitignore').includes('live-records/'));
    ok('.dockerignore leaves them out of the build context', listed('.dockerignore').includes('**/live-records/'));
    ok('the desktop build does not copy them, at any depth under server/', readFileSync(join(repo, 'tools/build-desktop.mjs'), 'utf8').includes(String.raw`if (/(^|[\\/])live-records([\\/]|$)/.test(rel)) return false;`));
}

try { rmSync(scratch, { recursive: true, force: true }); } catch { }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
