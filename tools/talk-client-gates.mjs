// tools/talk-client-gates.mjs — the page side of a talk with the tutor (Labs).
//
// Run:  node tools/talk-client-gates.mjs
//
// The real src/components/talk/talk.ts, bundled with a stand-in for the api
// whose every answer the test gives when it wants to, and a clock it moves:
//
//   - answers that come back out of order (the switch, Pause and Resume) leave
//     the page showing the newest;
//   - a stream that never answers ends the talk and lets go of the microphone;
//   - an End that does not reach the server is sent again, since the engine is
//     billed until it does;
//   - words that could not be saved are shown once, and are matched when they are;
//   - signing out, here or by the server's word, closes the microphone at once;
//   - ending the talk of another page names the talk that page was told of;
//   - the tutor is told the page the learner is on, once per move, and a change it
//     prepared is announced until it was seen.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const esbuild = createRequire(import.meta.url)('esbuild');

let pass = 0, fail = 0;
const ok = (label, cond, extra) => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label} — ${JSON.stringify(extra)?.slice(0, 400)}`); }
};

const calls = [];
/** Every call waits until the test answers it. */
const asks = (name) => (...args) => new Promise((res, rej) => { calls.push({ name, args, res, rej }); });
let events = null;
let sound = async () => ({ status: 204 });
const holds = globalThis.__holds = [];
globalThis.__api = {
    talkStatus: asks('status'), talkStart: asks('start'), talkControl: (id, what, ...more) => asks(what)(id, ...more), talkEndRunning: asks('endRunning'), talkPage: asks('page'),
    talkSay: asks('say'), talkStop: asks('stop'), talkAudio: (...args) => sound(...args),
    talkEvents: (id, signal, hooks) => events(id, signal, hooks),
};
let keyboard = true;
globalThis.__keyboard = () => keyboard;
const waiting = (name) => calls.filter(c => c.name === name);
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };

let micsOpen = 0, micNode = null, micDelay = null, permission = 'granted';
/** What was played, as the speaker would have it: each piece's start, and where in it, and when it was stopped; and the loudness set along the way. */
const played = [], ramps = [];
const node = () => ({ connect: (to) => to, disconnect() { }, port: {}, gain: { value: 1, cancelScheduledValues() { }, setValueAtTime(v, at) { ramps.push([v, at]); }, linearRampToValueAtTime(v, at) { ramps.push([v, at]); } } });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    permissions: { query: async () => ({ state: permission }) },
    mediaDevices: { getUserMedia: async () => { if (micDelay) await micDelay; micsOpen++; const track = { stop() { micsOpen--; }, addEventListener() { } }; return { getTracks: () => [track], getAudioTracks: () => [track] }; } },
} });
let sounds = null;
globalThis.AudioContext = class { constructor() { sounds = this; } currentTime = 0; state = 'running'; createBuffer = (_c, length, rate) => ({ duration: length / rate, copyToChannel() { } }); createBufferSource = () => { const one = { from: null, skip: 0, stopped: null }; played.push(one); return { connect() { }, start(at, skip = 0) { Object.assign(one, { from: at, skip }); }, stop(at = 0) { one.stopped = at; } }; }; sampleRate = 16_000; destination = {}; audioWorklet = { addModule: async () => { } }; createGain = node; createMediaStreamSource = node; async resume() { } async close() { this.state = 'closed'; } };
globalThis.AudioWorkletNode = class { constructor() { Object.assign(this, node()); micNode = this; } };
globalThis.document = { visibilityState: 'visible', documentElement: {}, addEventListener() { }, removeEventListener() { } };
globalThis.window = { addEventListener() { }, removeEventListener() { } };

const stubs = {
    api: 'export const api = globalThis.__api;',
    freshness: 'export const holdReload = (why) => { globalThis.__holds.push(why); return () => { globalThis.__holds.splice(globalThis.__holds.indexOf(why), 1); }; };',
    platform: 'export const hasPhysicalKeyboard = () => globalThis.__keyboard();',
    frameActivity: 'export const reportFrameActivity = () => {};',
    screenAwake: 'export const keepScreenOn = () => () => {};',
};
const { outputFiles } = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/components/talk/talk.ts')], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
    alias: { zustand: path.join(ROOT, 'node_modules/zustand') },
    plugins: [{ name: 'stubs', setup(b) {
        b.onResolve({ filter: /\/(api|freshness|platform|frameActivity|screenAwake)$/ }, a => (a.path.startsWith('.') ? { path: a.path.split('/').pop(), namespace: 'stub' } : undefined));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, a => ({ contents: stubs[a.path] }));
    } }],
});
// CommonJS inside (React under zustand) asks for `require`.
globalThis.require = createRequire(import.meta.url);
const stored = new Map();
globalThis.sessionStorage = { getItem: k => stored.get(k) ?? null, setItem: (k, v) => { stored.set(k, String(v)); }, removeItem: k => { stored.delete(k); } };
const talk = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const now = () => talk.useTalk.getState();

mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
let seq = 0, talks = 0;
const state = (over = {}) => ({ id: `t${talks}`, seq: ++seq, state: 'live', why: '', epoch: 0, liveMs: 0, link: true, usd: 0, limitUsd: 1, moreUsd: 1, unsaved: 0, turns: 99, nodeId: 5, title: 'Leaves', conversationId: null, ...over });
/** A talk that runs; `push` is the server saying something on its stream. */
async function begin() {
    talks++;
    calls.length = 0;
    const queue = [];
    let wake = () => { };
    events = async function* (_id, signal) {
        signal.addEventListener('abort', () => wake());
        while (!signal.aborted) { while (queue.length) yield queue.shift(); await new Promise(r => { wake = r; }); }
    };
    const started = talk.startTalk({ nodeId: 5 });
    await settle();
    waiting('start')[0].res(state());
    await started; await settle();
    return { push: async (e) => { queue.push(e); wake(); await settle(); } };
}
/** End's answer, naming the turns that were lost. */
const ended = (lost, over = {}) => state({ state: 'ended', unsaved: lost.length, lost: lost.map(([n, role, text]) => ({ n, role, text, cut: false })), ...over });
const finish = async () => { const over = talk.endTalk(); await settle(); waiting('end').at(-1)?.res(state({ state: 'ended' })); await over; await settle(); };

{
    void talk.refreshTalk(); void talk.refreshTalk();
    const [first, second] = waiting('status');
    second.res({ on: false }); await settle();
    first.res({ on: true }); await settle();
    ok('an earlier answer about the switch does not undo a later one', now().status?.on === false, now().status);
    void talk.refreshTalk(); void talk.refreshTalk();
    const [third, fourth] = waiting('status').slice(2);
    fourth.rej(new Error('offline')); third.res({ on: true }); await settle();
    ok('...and one that failed does not hide the answer there is', now().status?.on === true, now().status);
}
{
    const t = await begin();
    ok('a talk runs with the microphone open', now().phase === 'live' && micsOpen === 1, [now().phase, micsOpen]);
    void talk.pauseTalk(); await settle();
    void talk.resumeTalk(); await settle();
    ok('Resume waits for the pause that is still on its way', waiting('pause').length === 1 && waiting('resume').length === 0 && micsOpen === 0, calls.map(c => c.name));
    waiting('pause')[0].res(state({ state: 'paused', epoch: 1 })); await settle();
    waiting('resume')[0]?.res(state({ epoch: 1 })); await settle();
    ok('...and the talk goes on', now().phase === 'live' && micsOpen === 1, now().phase);

    void talk.pauseTalk(); await settle();
    void talk.resumeTalk(); await settle();
    await t.push({ type: 'state', ...state({ epoch: 1 }) });
    ok('a talk the server still calls live is not paused a second time under a Resume', waiting('pause').length === 2 && now().phase === 'paused', calls.map(c => c.name));
    void finish(); await settle();
    waiting('pause')[1].res(state({ state: 'paused', epoch: 2 })); await settle();
    ok('End while Resume waits ends it, and nothing resumes', now().phase === 'idle' && waiting('resume').length === 1, [now().phase, calls.map(c => c.name)]);
}
{
    // A phone on a slow link: many pieces of sound are made while one is on its way.
    await begin();
    const sent = [];
    sound = (_id, pcm, epoch) => new Promise(res => { sent.push({ pcm: new Int16Array(pcm), epoch, res: () => res({ status: 204 }) }); });
    const piece = (v) => micNode.port.onmessage({ data: { samples: new Float32Array(1600).fill(v / 100) } });
    for (let i = 1; i <= 15; i++) piece(i);
    await settle(); sent[0].res(); await settle();
    const firsts = (s) => Array.from({ length: s.pcm.length / 1600 }, (_, i) => Math.round(s.pcm[i * 1600] / 327.67));
    ok('sound that waited for a slow link goes in one request, in order', sent.length === 2 && firsts(sent[0]).join() === '1' && firsts(sent[1]).join() === '2,3,4,5,6,7,8,9,10,11,12,13,14,15', sent.map(firsts));
    for (let i = 0; i < 30; i++) piece(20);
    sent[1]?.res(); await settle();
    ok('...never more than the server takes at once', sent.at(-1).pcm.byteLength === 64_000 && sent.at(-1).pcm.byteLength <= 64 * 1024, sent.at(-1).pcm.byteLength);
    sent.at(-1).res(); await settle();
    sound = async () => ({ status: 204 });
    await finish();
}
{
    // The picture of the tutor's voice moves with what is heard, not with what has arrived.
    const t = await begin();
    const piece = (v) => Buffer.from(new Int16Array(2400).fill(Math.round(v * 32767)).buffer).toString('base64');
    for (const v of [0.02, 0.15]) await t.push({ type: 'audio', data: piece(v) });
    const at = (seconds) => { sounds.currentTime = seconds; return Math.round(talk.tutorLevel() * 100) / 100; };
    const seen = [at(0.01), at(0.08), at(0.16), at(0.3)];
    ok('the tutor is seen as loud as it is heard: nothing before the sound, each piece in its turn, nothing after', seen.join() === '0,0.12,0.9,0', seen);
    sounds.currentTime = 0;
    await t.push({ type: 'audio', data: piece(0.15) });
    await t.push({ type: 'interrupted' });
    ok('...and an answer cut off is still at once', at(0.08) === 0, at(0.08));
    await finish();
}
/** 100 ms of voice at a loudness, as the server sends it; `n` counts the pieces of the talk. */
const tenth = (n, loud = 0.15) => ({ type: 'audio', at: n * 100, data: Buffer.from(new Int16Array(2400).fill(Math.round(loud * 32767)).buffer).toString('base64') });
const WORDS = ['Leaves are green', ' because they reflect', ' the green light.'];
/** An answer of three seconds, sent a second and a half ahead of the voice as the engine does. */
async function answers(t, pieces = 30, quiet = -1) {
    sounds.currentTime = 0; played.length = 0; ramps.length = 0;
    for (let n = 0; n < pieces; n++) {
        if (n % 10 === 0 && WORDS[n / 10]) await t.push({ type: 'said', text: WORDS[n / 10], at: n * 100 });
        await t.push(tenth(n, n === quiet ? 0 : 0.15));
    }
}
/** The clock of the speaker and the page's own, at `seconds`. */
const at = async (seconds) => { sounds.currentTime = seconds; mock.timers.tick(100); await settle(); };
{
    const t = await begin();
    await answers(t);
    const early = now().said;
    await at(0.95); const first = now().said;
    await at(1.3); const second = now().said;
    await at(3.1); const all = now().said;
    ok('the tutor\'s words are drawn as they are heard, not as they arrive', early === 'Leaves' && first === 'Leaves are green' && second === 'Leaves are green because' && all === 'Leaves are green because they reflect the green light.', [early, first, second, all]);
    await finish(); talk.clearLostWords();

    const s = await begin();
    sounds.state = 'suspended';
    await answers(s, 11);
    ok('...and all at once when the browser lets nothing be heard', now().said === 'Leaves are green because they reflect', now().said);
    const heardThen = []; sound = async (...args) => { heardThen.push(args[4]); return { status: 204 }; };
    micNode.port.onmessage({ data: { samples: new Float32Array(1600).fill(0.1) } }); await settle();
    ok('...and the server is not told that nothing was heard', heardThen[0] === null, heardThen);
    sound = async () => ({ status: 204 });
    await finish(); talk.clearLostWords();
}
{
    // Somebody is heard over the tutor.
    const t = await begin();
    await answers(t, 30, 9);
    await at(1.25);
    const told = []; sound = async (...args) => { told.push(args[4]); return { status: 204 }; };
    const mic = async () => { micNode.port.onmessage({ data: { samples: new Float32Array(1600).fill(0.1) } }); await settle(); };
    await mic();
    ok('the server hears from the page how far the voice was heard', told[0] === 1200, told);
    await t.push({ type: 'hold' });
    const stops = played.map(p => p.stopped).filter(x => x !== null);
    ok('the voice falls silent over an eighth of a second, not dead', JSON.stringify(ramps.slice(-2)) === '[[1,1.25],[0,1.37]]' && stops.length > 0 && stops.every(x => x === 1.37), [ramps, stops]);
    ok('...at once for whoever looks', now().speaking === false && talk.tutorLevel() === 0 && talk.talkMode(now()) === 'listening', now().speaking);
    const words = now().said;
    await at(3); await mic();
    ok('while it waits no word more is drawn, and it says it stands still', now().said === words && words === 'Leaves are green because' && told[1] === 1200, [words, now().said, told]);
    played.length = 0;
    await t.push({ type: 'go-on' });
    const [one, two] = played;
    ok('it goes on from the gap before the word it was held in, softly', now().speaking && Math.abs(one.from - 3.05) < 1e-6 && Math.abs(one.skip - 0.09) < 0.011 && Math.abs(two.from - one.from - 0.01) < 0.011 && ramps.at(-1)[0] === 1, [one, two, ramps.slice(-2)]);
    ok('...with nothing left out and nothing played twice', played.length === 21, played.length);
    await t.push(tenth(30));
    ok('...and what comes next comes behind it', Math.abs(played.at(-1).from - (one.from + 0.01 + 2.0)) < 0.02, played.at(-1));
    await at(5.4);
    ok('...with its words', now().said === 'Leaves are green because they reflect the green light.', now().said);

    await t.push({ type: 'hold' });
    played.length = 0;
    await t.push({ type: 'interrupted' });
    await t.push({ type: 'go-on' });
    ok('a turn of the learner\'s ends it for good', played.length === 0 && !now().speaking, played);
    await t.push({ type: 'open', heard: '' });
    await t.push({ type: 'said', text: 'Right. So the', at: 3100 });
    await t.push({ type: 'unsaid', length: 6 });
    await at(9);
    ok('words the tutor was cut off before it said are not drawn', now().said === 'Right.', now().said);
    await t.push({ type: 'hold' });
    await t.push({ type: 'words', unsaved: [], heard: '', said: 'Right.', next: '', held: false });
    await t.push(tenth(31));
    ok('a page that missed the end of a wait is not left silent', played.length === 1 && now().speaking, [played, now().speaking]);
    sound = async () => ({ status: 204 });
    await finish(); talk.clearLostWords();
}
{
    // Stop and typing: cut off here, before the server knows.
    const t = await begin();
    await answers(t, 20);
    await at(0.85);
    talk.hushTalk(); await settle();
    ok('Stop says how far the voice was heard', waiting('stop')[0]?.args[1] === 800, waiting('stop')[0]?.args);
    played.length = 0;
    await t.push(tenth(20));
    ok('...and what was on its way is not played', played.length === 0 && !now().speaking, played);
    await t.push({ type: 'interrupted' });
    await t.push(tenth(21));
    ok('...while the next answer is', played.length === 1, played);
    waiting('stop')[0].res(); await settle();
    void talk.sayInTalk('Why?'); await settle();
    ok('so does a typed question', typeof waiting('say')[0]?.args[2] === 'number', waiting('say')[0]?.args);
    waiting('say')[0].res({ ok: true }); await settle();
    await t.push({ type: 'open', heard: '' });

    // Two in a row: the first one's answer does not let the second one's leftovers through.
    calls.length = 0;
    talk.hushTalk(); talk.hushTalk(); await settle();
    waiting('stop')[0].res(); await settle();
    played.length = 0;
    await t.push(tenth(22)); await t.push({ type: 'said', text: 'Leftover', at: 2200 });
    ok('a second Stop holds until its own answer, for the voice and the words', played.length === 0 && now().said === '', [played, now().said]);
    waiting('stop')[1].res(); await settle();
    await finish(); talk.clearLostWords();
}
{
    // The stream dropped during a wait, and the answer was ended meanwhile.
    const t = await begin();
    await answers(t);
    await at(1.25);
    await t.push({ type: 'hold' });
    played.length = 0;
    await t.push({ type: 'words', unsaved: [], heard: 'Why?', said: '', next: '', held: false });
    ok('an answer that ended while the page heard nothing is not taken up again', played.length === 0 && !now().speaking, played);
    const over = talk.endTalk(); await settle();
    ok('End says how far the voice was heard', typeof waiting('end')[0].args[2] === 'number', waiting('end')[0].args);
    waiting('end')[0].res(state({ state: 'ended' })); await over; await settle(); talk.clearLostWords();

    // Words taken back, and others in their place.
    const s = await begin();
    await answers(s, 0);
    await s.push({ type: 'said', text: 'Keep', at: 0 });
    for (let n = 0; n < 10; n++) await s.push(tenth(n));
    await s.push({ type: 'said', text: ' gone', at: 1000 }); await s.push({ type: 'unsaid', length: 4 });
    await s.push({ type: 'said', text: ' the next four words', at: 1000 });
    for (let n = 10; n < 20; n++) await s.push(tenth(n));
    await at(1.6);
    ok('words put in the place of others are timed as if those had never been', now().said === 'Keep the next', now().said);
    await finish(); talk.clearLostWords();
}
{
    // Pressing Talk: the microphone and the engine are waited for together, where the browser need not ask.
    const press = async (state_, denied = false) => {
        calls.length = 0; permission = state_;
        let open; micDelay = new Promise((res, rej) => { open = denied ? () => rej(Object.assign(new Error('no'), { name: 'NotAllowedError' })) : res; });
        micDelay.catch(() => { });
        const going = talk.startTalk({ nodeId: 5 }); await settle();
        const before = waiting('start').length;
        open(); await settle(); micDelay = null;
        return { before, going };
    };
    events = async function* (_id, signal) { await new Promise(r => signal.addEventListener('abort', r)); };
    let p = await press('granted');
    ok('the engine is asked for while the microphone still opens', p.before === 1 && waiting('start').length === 1, p.before);
    waiting('start')[0].res(state()); await p.going; await finish();
    p = await press('prompt');
    ok('...but not while the browser still asks the learner', p.before === 0 && waiting('start').length === 1, p.before);
    waiting('start')[0].res(state()); await p.going; await finish();
    p = await press('granted', true);
    ok('a microphone that does not open calls the start off', waiting('start')[0].args[2].aborted && now().phase === 'idle' && now().problem?.kind === 'mic-blocked', [now().phase, now().problem]);
    waiting('start')[0].res(state()); await p.going; await settle();
    ok('...and ends a talk that had begun', waiting('end').length === 1, calls.map(c => c.name));
    waiting('end')[0].res(state({ state: 'ended' })); await settle();
    // Another device's talk is ended for this one only once this one can listen.
    calls.length = 0;
    let refuseMic; micDelay = new Promise((_, rej) => { refuseMic = () => rej(Object.assign(new Error('no'), { name: 'NotFoundError' })); }); micDelay.catch(() => { });
    const over = talk.takeOverTalk(); await settle();
    const early = calls.length;
    refuseMic(); await over; await settle(); micDelay = null;
    ok('taking a talk over ends the other one only once the microphone is open', early === 0 && calls.length === 0 && now().problem?.kind === 'mic-missing', [early, calls.map(c => c.name), now().problem]);
    permission = 'granted';
    talk.clearTalkNotice();
}
{
    // What was found has arrived and the answer is being made: the tutor has not gone back to listening.
    const t = await begin();
    const mode = () => talk.talkMode(now());
    const pass = () => { const seen = new Set(); for (let i = 0; i < 12; i++) { mock.timers.tick(100); seen.add(mode()); } return [...seen].join(); };
    await t.push({ type: 'heard', text: 'What splits water?' });
    mock.timers.tick(2000);
    const before = mode();
    await t.push({ type: 'searching', query: 'water' });
    const during = pass();
    await t.push({ type: 'searched' });
    const after = pass();
    ok('between a search and the answer the tutor thinks, without a moment of listening', [before, during, after].join() === 'thinking,looking,thinking', [before, during, after]);
    await finish();
}
{
    const t = await begin();
    void talk.pauseTalk(); await settle();
    waiting('pause')[0].res(state({ state: 'paused', epoch: 1 })); await settle();
    void talk.resumeTalk(); await settle();
    waiting('resume')[0].rej(new Error('offline')); await settle();
    await t.push({ type: 'state', ...state({ epoch: 1 }) });
    ok('after a Resume that failed the microphone stays off, and a server that did go on is paused', now().phase === 'paused' && micsOpen === 0 && waiting('pause').length === 2, [now().phase, micsOpen, calls.map(c => c.name)]);
    waiting('pause')[1].res(state({ state: 'paused', epoch: 2 })); await settle();
    void talk.resumeTalk(); await settle();
    await t.push({ type: 'state', ...state({ epoch: 2 }) });
    waiting('resume')[1].rej(new Error('answer lost')); await settle();
    ok('...but one the server is seen to have taken goes on, with nothing to complain of', now().phase === 'live' && micsOpen === 1 && now().problem === null, [now().phase, micsOpen, now().problem]);
    await finish();
}
{
    const t = await begin();
    await t.push({ type: 'kept', n: 1, role: 'assistant', text: 'Hello.', cut: false, unsaved: true });
    ok('a turn that is not saved is shown, without a row', now().turns.length === 1 && now().turns[0].id === null, now().turns);
    await t.push({ type: 'kept', n: 1, role: 'assistant', text: 'Hello.', cut: false, id: 40, conversationId: 7 });
    ok('...and once saved it is the same turn, with its row', now().turns.length === 1 && now().turns[0].id === 40 && now().conversationId === 7, now().turns);
    await t.push({ type: 'kept', n: 2, role: 'user', text: 'Hi.', cut: false, unsaved: true });
    await t.push({ type: 'state', ...state({ unsaved: 1 }) });
    const during = now().turns.length;
    await t.push({ type: 'state', ...state() });
    ok('saved while the page heard nothing, it is left to the conversation', during === 2 && now().turns.length === 1, now().turns);

    const over = talk.endTalk(); await settle();
    waiting('end')[0].rej(new Error('offline')); await over; await settle();
    ok('an End that did not get there still closes the microphone at once', now().phase === 'idle' && micsOpen === 0, now().phase);
    ok('...and is sent again', waiting('end').length === 2, calls.map(c => c.name));
    waiting('end')[1].rej(new Error('offline')); await settle();
    mock.timers.tick(3000); await settle();
    waiting('end')[2]?.res(state({ state: 'ended' })); await settle();
    mock.timers.tick(60_000); await settle();
    ok('...until the server has it', waiting('end').length === 3, calls.map(c => c.name));
}
{
    // The answer to End overtakes the last word on the stream.
    const last = async (...lost) => { const over = talk.endTalk(); await settle(); waiting('end')[0].res(ended(lost)); await over; await settle(); return now().turns.map(x => [x.id, x.text]); };
    let t = await begin();
    await t.push({ type: 'kept', n: 1, role: 'user', text: 'Hi.', cut: false, unsaved: true });
    const saved = await last();
    ok('words saved by the End itself are not called unsaved', saved.length === 0, saved);
    talk.clearLostWords();
    t = await begin();
    await t.push({ type: 'heard', text: 'It needs ATP.' });
    await t.push({ type: 'said', text: 'Exactly.', at: 0 });
    await t.push({ type: 'heard', text: 'And NADPH?', next: true });
    const lost = await last([1, 'user', 'It needs ATP.'], [2, 'assistant', 'Exactly.'], [3, 'user', 'And NADPH?']);
    ok('words the End could not save stay on the screen', JSON.stringify(lost) === JSON.stringify([[null, 'It needs ATP.'], [null, 'Exactly.'], [null, 'And NADPH?']]), lost);
    const words = () => now().lost.map(x => x.text).join(' ');
    talk.clearTalkNotice();
    ok('...and putting the notice away does not lose them', words() === 'It needs ATP. Exactly. And NADPH?', words());
    t = await begin();
    await t.push({ type: 'kept', n: 1, role: 'user', text: 'Hi.', cut: false, unsaved: true });
    ok('...nor does a new talk', words() === 'It needs ATP. Exactly. And NADPH?', words());
    const once = await last([1, 'user', 'Hi.']);
    ok('...once', once.length === 1, once);
    ok('a second talk adds what it lost', words() === 'It needs ATP. Exactly. And NADPH? Hi.', words());
    ok('no reload takes them away meanwhile', holds.includes('lost words') && !holds.includes('talk'), holds);
    talk.clearLostWords();
    ok('put away, they leave the screen too, and the page may reload', now().lost.length === 0 && now().turns.length === 0 && holds.length === 0, [now().lost, now().turns, holds]);

    for (const [unsaved, left] of [[0, 0], [1, 1]]) {
        t = await begin();
        await t.push({ type: 'kept', n: 1, role: 'user', text: 'Hi.', cut: false, unsaved: true });
        const over = talk.endTalk(); await settle();
        waiting('end')[0].rej(new Error('offline')); await over; await settle();
        const before = now().lost.length, sure = now().lost[0]?.sure;
        waiting('end')[1].res(ended(unsaved ? [[1, 'user', 'Hi.']] : [])); await settle();
        ok('an End that did not answer says only that they may be lost', sure === false, sure);
        ok(unsaved ? 'an End that got there late and could not save them leaves the warning' : 'an End that got there late and saved them takes the warning back',
            before === 1 && now().lost.length === left && now().turns.length === left && now().lost.every(x => x.sure), [before, now().lost, now().turns]);
    }
    talk.clearLostWords();
}
{
    const words = () => now().lost.map(x => x.text).join(' ');
    // The typed question was saved by the End, the answer to it was not: one of each.
    let t = await begin();
    await t.push({ type: 'kept', n: 1, role: 'user', text: 'Why?', cut: false, unsaved: true });
    await t.push({ type: 'said', text: 'Because.', at: 0 });
    let over = talk.endTalk(); await settle();
    waiting('end')[0].res(ended([[2, 'assistant', 'Because.']], { conversationId: 9 })); await over; await settle();
    ok('the lost words are the ones the server names, not as many as it counts', words() === 'Because.' && now().lost[0].sure, now().lost);
    ok('...and the conversation the last words made is known', now().conversationId === 9, now().conversationId);
    talk.clearLostWords();

    t = await begin();
    await t.push({ type: 'heard', text: 'It needs ATP.' });
    await t.push({ type: 'said', text: 'Exact', at: 0 });
    over = talk.endTalk(); await settle();
    waiting('end')[0].rej(new Error('offline')); await over; await settle();
    ok('an End that got no answer keeps the words being spoken', words() === 'It needs ATP. Exact', now().lost);
    waiting('end')[1].res(ended([[2, 'assistant', 'Exactly.']], { conversationId: 11 })); await settle();
    ok('...until the server says which were lost, and where the rest is', words() === 'Exactly.' && now().lost[0].sure && now().conversationId === 11, [now().lost, now().conversationId]);
    talk.clearLostWords();

    t = await begin();
    await t.push({ type: 'heard', text: 'Water.' });
    over = talk.endTalk(); await settle();
    waiting('end')[0].rej(new Error('offline')); await over; await settle();
    for (let i = 1; i < 8; i++) { waiting('end')[i]?.rej(new Error('offline')); await settle(); mock.timers.tick(30_000); await settle(); }
    waiting('end')[8]?.res(ended([])); await settle();
    ok('...however long the way back takes', words() === '' && waiting('end').length === 9, [now().lost, waiting('end').length]);

    t = await begin();
    await t.push({ type: 'heard', text: 'Hm.' });
    over = talk.endTalk(); await settle();
    waiting('end')[0].rej(new Error('offline')); await over; await settle();
    talk.clearLostWords();
    const late = waiting('end')[1];
    t = await begin();
    await t.push({ type: 'kept', n: 1, role: 'user', text: 'New.', cut: false, id: 50, conversationId: 12 });
    late.res(ended([[1, 'user', 'Hm.']], { conversationId: 11 })); await settle();
    ok('words put away stay away, and a late answer changes nothing of the next talk', words() === '' && now().turns.length === 1 && now().conversationId === 12, [now().lost, now().turns, now().conversationId]);

    // The page heard nothing for a while: a turn was saved, another was not, a third is being spoken.
    await t.push({ type: 'kept', n: 2, role: 'user', text: 'Saved since.', cut: false, unsaved: true });
    await t.push({ type: 'heard', text: 'Old' });
    const read = now().kept;
    await t.push({ type: 'state', ...state({ unsaved: 1, conversationId: 13 }) });
    await t.push({ type: 'words', unsaved: [{ n: 3, role: 'assistant', text: 'Missed.', cut: false }], heard: 'And', said: '', next: '' });
    ok('a page that comes back shows what it missed, once', now().turns.map(x => x.text).join(' ') === 'New. Missed.' && now().heard === 'And' && now().conversationId === 13 && now().kept > read, [now().turns, now().heard, now().conversationId]);
    const again = now().kept;
    await t.push({ type: 'words', unsaved: [{ n: 3, role: 'assistant', text: 'Missed.', cut: false }], heard: '', said: '', next: '' });
    ok('...and reads the conversation again for what was saved', now().kept > again && now().heard === '', now().kept);
    await t.push({ type: 'kept', n: 3, role: 'assistant', text: 'Missed.', cut: false, id: 51, conversationId: 13 });
    ok('...and the turn is the same one when it is saved', now().turns.length === 2 && now().turns[1].id === 51, now().turns);
    await finish();
}
{
    // What is typed, and answers that come after their talk.
    await begin();
    talk.typeInTalk('And the stroma?');
    void talk.pauseTalk(); await settle();
    waiting('pause')[0].res(state({ state: 'paused', epoch: 1 })); await settle();
    ok('what was typed outlives a pause', now().phase === 'paused' && now().draft === 'And the stroma?', now().draft);
    talk.typeInTalk('');
    const asked = talk.askInTalk('What is a leaf?'); await settle();
    waiting('say')[0].rej(new Error('paused'));
    ok('a question handed over during it waits in the field, with the reason', await asked && now().draft === 'What is a leaf?' && now().problem?.text === 'paused', [now().draft, now().problem]);
    void talk.resumeTalk(); await settle();
    waiting('resume')[0].res(state({ epoch: 1 })); await settle();
    const sent = talk.sayInTalk('What is a leaf?'); await settle();
    waiting('say')[1].res({ ok: true }); await sent;
    ok('...and leaves it once it is said', now().draft === null && now().problem === null, now().draft);
    talk.typeInTalk('Why is it green?');
    const edited = talk.sayInTalk('Why is it green?'); await settle();
    talk.typeInTalk('Why is it green?\n');
    waiting('say')[2].res({ ok: true }); await edited;
    ok('a change made while it was on its way stays, down to a line break', now().draft === 'Why is it green?\n', JSON.stringify(now().draft));
    const old = talk.askInTalk('Too late'); await settle();
    const slow = waiting('say')[3];
    talk.typeInTalk('Half a thought');
    await finish();
    const back = talk.takeTalkDraft();
    ok('what was not sent is handed back at the end, once', back.text === 'Half a thought' && back.said === null && talk.takeTalkDraft().text === '', back);
    await begin();
    slow.rej(new Error('old talk'));
    ok('an answer to the talk before says nothing in the next', await old === false && now().problem === null && now().draft === null, [now().problem, now().draft]);
    await finish();
    talk.clearLostWords();
}
for (const [arrives, how] of [[true, 'got there'], [false, 'did not get there']]) {
    await begin();
    talk.typeInTalk('Why green? ');
    const sent = talk.sayInTalk('Why green?'); await settle();
    await finish();
    const back = talk.takeTalkDraft();
    if (arrives) waiting('say')[0].res({ ok: true }); else waiting('say')[0].rej(new Error('ended'));
    await sent;
    ok(`a question still on its way at the End is handed back, and says later that it ${how}`, back.text === 'Why green?' && back.said !== null && await back.said === arrives, back);
    talk.clearLostWords();
}
{
    // The answer comes between the End and the message box asking for what is left.
    await begin();
    talk.typeInTalk('Why green? ');
    const sent = talk.sayInTalk('Why green?'); await settle();
    await finish();
    waiting('say')[0].res({ ok: true }); await sent;
    const back = talk.takeTalkDraft();
    ok('a question the tutor got after the End is not handed back', back.text === '' && back.said === null && now().problem === null, back);
    await begin();
    talk.typeInTalk('Why green?');
    const changed = talk.sayInTalk('Why green?'); await settle();
    talk.typeInTalk('Why green? And why not blue?');
    await finish();
    waiting('say')[0].res({ ok: true }); await changed;
    ok('...unless it was changed since', talk.takeTalkDraft().text === 'Why green? And why not blue?');
    await begin();
    talk.typeInTalk('Why green?');
    const old = talk.sayInTalk('Why green?'); await settle();
    const slow = waiting('say')[0];
    await finish(); talk.takeTalkDraft();
    await begin();
    talk.typeInTalk('Why green?');
    slow.res({ ok: true }); await old;
    ok('...and an answer to the talk before empties no field of the next', now().draft === 'Why green?', now().draft);
    await finish(); talk.takeTalkDraft();
    talk.clearLostWords();
}
{
    // The same words in the next talk's field, never sent there.
    await begin();
    talk.typeInTalk('Why?');
    const sent = talk.sayInTalk('Why?'); await settle();
    const slow = waiting('say')[0];
    await finish();
    talk.takeTalkDraft();
    await begin();
    talk.typeInTalk('Why?');
    await finish();
    const back = talk.takeTalkDraft();
    slow.res({ ok: true }); await sent;
    ok('an answer to the talk before does not speak for the same words left in this one', back.text === 'Why?' && back.said === null, back);
    // Refused before the End.
    await begin();
    talk.typeInTalk('Why? ');
    const typed = talk.sayInTalk('Why?'); await settle();
    waiting('say')[0].rej(new Error('paused')); await typed;
    await finish();
    ok('...nor one that has already come', talk.takeTalkDraft().said === null);
    talk.clearLostWords();
}
{
    // Where the learner is: told with the start, and again after each move.
    let page = { view: 'workspace', nodeId: 5 };
    talk.tellTalkPage(() => page);
    const go = async (to, ms = 500) => { page = to; talk.talkPageMoved(); mock.timers.tick(ms); await settle(); };
    talks++; calls.length = 0;
    const started = talk.startTalk({ nodeId: 5 }); await settle();
    ok('a talk starts with the page the learner is on', JSON.stringify(waiting('start')[0].args[3]) === '{"view":"workspace","nodeId":5}', waiting('start')[0].args);
    await go({ view: 'today' });
    ok('a move made while it starts waits for the talk', waiting('page').length === 0);
    waiting('start')[0].res(state()); await started; await settle(); mock.timers.tick(500); await settle();
    ok('...and is told then', waiting('page').length === 1 && waiting('page')[0].args[0] === `t${talks}` && waiting('page')[0].args[1].view === 'today', waiting('page').map(c => c.args));
    waiting('page')[0].res({ ok: true }); await settle();
    await go({ view: 'today' });
    ok('a change that moves nobody is not told', waiting('page').length === 1, waiting('page').length);
    await go({ view: 'projects' }, 100); await go({ view: 'settings' }, 100); await go({ view: 'atlas' });
    ok('of several moves in a row only the last is told', waiting('page').length === 2 && waiting('page')[1].args[1].view === 'atlas', waiting('page').map(c => c.args[1]));
    await go({ view: 'workspace', nodeId: 6 });
    ok('a move made while one is being told waits, so they cannot arrive in the wrong order', waiting('page').length === 2, waiting('page').length);
    waiting('page')[1].rej(new Error('offline')); await settle(); mock.timers.tick(3000); await settle();
    ok('...and goes out after one that failed, as it is by then', waiting('page').length === 3 && waiting('page')[2].args[1].nodeId === 6, waiting('page').map(c => c.args[1]));
    waiting('page')[2].rej(new Error('offline')); await settle(); mock.timers.tick(3000); await settle();
    ok('a move that did not get there is told again', waiting('page').length === 4 && waiting('page')[3].args[1].nodeId === 6, waiting('page').length);
    waiting('page')[3].res({ ok: true }); await settle();
    // The answer was lost on its way back: the server may have it, so going back is a move of its own.
    await go({ view: 'atlas' });
    waiting('page')[4].rej(new Error('offline')); await settle();
    page = { view: 'workspace', nodeId: 6 }; mock.timers.tick(3000); await settle();
    ok('back on the page before one whose answer was lost, the tutor is told', waiting('page').length === 6 && waiting('page')[5].args[1].nodeId === 6, waiting('page').map(c => c.args[1]));
    waiting('page')[5].res({ ok: true }); await settle();
    page = { view: 'today' }; talk.talkPageMoved();
    await finish(); mock.timers.tick(5000); await settle();
    ok('nothing is told once the talk is over', waiting('page').length === 6, waiting('page').length);
    talk.tellTalkPage(() => null);
}
{
    // A change it prepared: said until it was seen, also after the talk.
    const box = (id, inside = 21, n = 1) => ({ id, in: inside, n });
    const count = () => talk.preparedCount(now()), ids = () => now().prepared.map(b => b.id).join();
    const t = await begin();
    await t.push({ type: 'kept', n: 1, role: 'assistant', text: 'It is on your screen.', cut: false, prepared: [], unsaved: true });
    ok('a prepared change that is not saved is not offered yet', count() === 0, now().prepared);
    await t.push({ type: 'kept', n: 1, role: 'assistant', text: 'It is on your screen.', cut: false, prepared: [box(60)], id: 60, conversationId: 21 });
    ok('...and once it is, the page knows which answer holds it', ids() === '60' && now().prepared[0].in === 21 && count() === 1, now().prepared);
    await t.push({ type: 'kept', n: 2, role: 'assistant', text: 'Next question?', cut: false, id: 61, conversationId: 21 });
    await finish();
    ok('it outlives the next answer and the talk', count() === 1, now().prepared);
    talk.clearPrepared();
    ok('put away, it is gone', count() === 0, now().prepared);

    // The turn that said so never reached this page: whatever it hears next does.
    const missed = await begin();
    await missed.push({ type: 'state', ...state(), prepared: [box(70), box(72, 21, 2)], conversationId: 21 });
    ok('changes prepared while nothing was heard are told by the next state', ids() === '70,72' && count() === 3, now().prepared);
    talk.preparedSeen([70]);
    ok('the one that was seen is not counted any more', ids() === '72' && count() === 2, now().prepared);
    talk.preparedSeen([72]);
    await missed.push({ type: 'state', ...state(), prepared: [box(70), box(72, 21, 2)], conversationId: 21 });
    ok('...nor told again', count() === 0, now().prepared);
    await missed.push({ type: 'kept', n: 3, role: 'assistant', text: 'One more.', cut: false, prepared: [box(70), box(72, 21, 2), box(74)], id: 74, conversationId: 21 });
    ok('...and one more is one', ids() === '74' && count() === 1, now().prepared);
    talk.clearPrepared();
    const ending = talk.endTalk(); await settle();
    waiting('end')[0].res({ ...ended([]), prepared: [box(74), box(76)], conversationId: 21 }); await ending; await settle();
    ok('a change stored as the talk ended is told by the answer to End', ids() === '76', now().prepared);
    talk.forgetPreparedIn(22);
    const kept = count();
    talk.forgetPreparedIn(21);
    ok('it goes with its conversation, and with no other', kept === 1 && count() === 0, [kept, now().prepared]);
    const broke = await begin();
    void broke;
    const gone = talk.endTalk(); await settle();
    waiting('end')[0].rej(new Error('offline')); await gone; await settle();
    waiting('end')[1].res({ ...ended([]), prepared: [box(80, 23)], conversationId: 23 }); await settle();
    ok('...or by the one that comes late', ids() === '80', now().prepared);

    // Another talk, in another conversation: the assistant stays on that one, so nothing speaks of the first until it is over.
    const other = await begin();
    await other.push({ type: 'state', ...state(), conversationId: 24 });
    const during = count();
    await other.push({ type: 'kept', n: 1, role: 'assistant', text: 'A second one.', cut: false, prepared: [box(90, 24)], id: 90, conversationId: 24 });
    const own = count();
    talk.clearPrepared();
    const away = count();
    await finish();
    ok('what waits from an earlier talk is not spoken of in another one', during === 0 && own === 1 && away === 0, [during, own, away]);
    ok('...and is still there when that one is over', count() === 1 && ids() === '80', now().prepared);

    // The page is loaded again in the same tab.
    const again = async () => (await import(`data:text/javascript;base64,${Buffer.from(`${outputFiles[0].text}\n// ${Math.random()}`).toString('base64')}`)).useTalk.getState().prepared;
    ok('a reload keeps what was not seen', JSON.stringify(await again()) === JSON.stringify([box(80, 23)]), await again());
    sessionStorage.setItem('terramentor-talk-prepared', '[null,{"id":"x"},7]');
    ok('...and takes nothing it cannot read', (await again()).length === 0, await again());
    sessionStorage.setItem('terramentor-talk-prepared', '{');
    ok('...nor stops at it', (await again()).length === 0, await again());
    talk.clearPrepared();

    // A turn that is only a prepared change has no words to lose.
    const s = await begin();
    await s.push({ type: 'kept', n: 1, role: 'assistant', text: '', cut: false, prepared: [], unsaved: true });
    const over = talk.endTalk(); await settle();
    waiting('end')[0].res(ended([[1, 'assistant', '']])); await over; await settle();
    ok('an answer without words is not called lost words', now().lost.length === 0, now().lost);
    const u = await begin();
    await u.push({ type: 'kept', n: 1, role: 'assistant', text: '', cut: false, prepared: [], unsaved: true });
    const late = talk.endTalk(); await settle();
    waiting('end')[0].rej(new Error('offline')); await late; await settle();
    const before = now().lost.length;
    waiting('end')[1].res(ended([[1, 'assistant', '']])); await settle();
    ok('...nor when the End is answered late', before === 0 && now().lost.length === 0, [before, now().lost]);
    {
        // The link was gone for minutes, and with it the word of a change the server kept.
        const c = await begin();
        const end = talk.endTalk(); await settle();
        waiting('end')[0].rej(new Error('offline')); await end; await settle();
        for (let i = 1; i < 9; i++) { waiting('end')[i]?.rej(new Error('offline')); await settle(); mock.timers.tick(30_000); await settle(); }
        waiting('end')[9]?.res(ended([], { prepared: [{ id: 990, in: 30, n: 1 }] })); await settle();
        ok('a change kept while the link was gone for minutes is told of after it', now().prepared.some(b => b.id === 990), [c.id, waiting('end').length, now().prepared]);
        talk.clearPrepared();
    }
    {
        // Words put away while a change still waits for its word: that it was lost is said all the same.
        const c = await begin();
        await c.push({ type: 'kept', n: 1, role: 'user', text: 'A card.', cut: false, unsaved: true });
        await c.push({ type: 'kept', n: 2, role: 'assistant', text: '', cut: false, changes: 1, unsaved: true });
        const end = talk.endTalk(); await settle();
        waiting('end')[0].rej(new Error('offline')); await end; await settle();
        const both = now().lost.length;
        talk.clearLostWords();
        const answer = ended([[1, 'user', 'A card.'], [2, 'assistant', '']]);
        answer.lost[1].changes = 1;
        waiting('end')[1].res(answer); await settle();
        ok('words put away do not put away a change that turns out lost', both === 2 && now().lost.length === 1 && now().lost[0].changes === 1 && now().lost[0].sure, [both, now().lost]);
        talk.clearLostWords();
    }
    // One that is only a change: said once the server says it is lost, however long that takes.
    for (const [then, left] of [[() => ended([]), 0], [() => ({ ...ended([[1, 'assistant', '']]), lost: [{ n: 1, role: 'assistant', text: '', cut: false, changes: 1 }] }), 1], [null, 1]]) {
        const c = await begin();
        await c.push({ type: 'kept', n: 1, role: 'assistant', text: '', cut: false, changes: 1, unsaved: true });
        const end = talk.endTalk(); await settle();
        waiting('end')[0].rej(new Error('offline')); await end; await settle();
        const shown = now().lost.filter(talk.lostShown).length;
        for (let i = 1; i < 8; i++) { waiting('end')[i]?.rej(new Error('offline')); await settle(); mock.timers.tick(30_000); await settle(); }
        const asked = waiting('end').length;
        if (then) waiting('end')[8]?.res(then()); else waiting('end')[8]?.rej(Object.assign(new Error('gone'), { status: 404 }));
        await settle();
        ok(`a change alone waits unseen for the server's word (${then ? left ? 'lost' : 'saved' : 'forgotten'})`, shown === 0 && asked === 9 && now().lost.length === left && now().lost.every(x => x.sure === !!then && talk.lostShown(x) && x.changes === 1), [shown, asked, now().lost]);
        talk.clearLostWords();
    }
    talk.clearLostWords();
}
{
    // What it looks in is said with the look-up.
    const t = await begin();
    await t.push({ type: 'searching', query: 'tides', tool: 'search_web' });
    const web = now().looking;
    await t.push({ type: 'searched', query: 'tides', found: 2 });
    await t.push({ type: 'searching', query: 'tides' });
    ok('a look-up names its tool, and a search of the files needs none', JSON.stringify([web, now().looking]) === '[{"tool":"search_web","query":"tides"},{"tool":"","query":"tides"}]', [web, now().looking]);
    await finish(); talk.clearLostWords();
}
{
    // The answer to a press was made before the turn the stream has told of since.
    const t = await begin();
    await t.push({ type: 'kept', n: 1, role: 'user', text: 'Hi.', cut: false, unsaved: true });
    void talk.pauseTalk(); await settle();
    const early = state({ state: 'paused', epoch: 1, unsaved: 0, turns: 1 });
    await t.push({ type: 'kept', n: 2, role: 'assistant', text: 'Hello.', cut: false, unsaved: true });
    waiting('pause')[0].res(early); await settle();
    ok('a state clears the turns that were saved when it was made, and no later one', now().phase === 'paused' && now().turns.map(x => x.text).join() === 'Hello.', now().turns);
    await finish();
    talk.clearLostWords();
}
{
    await begin();
    // Its stream drops, and the next try never gets an answer.
    await finish();
    calls.length = 0;
    events = (_id, signal) => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise((_, rej) => signal.addEventListener('abort', () => rej(new Error('aborted')))) }) });
    const started = talk.startTalk({ nodeId: 5 });
    await settle();
    waiting('start')[0].res(state()); await started; await settle();
    mock.timers.tick(34_000); await settle();
    const before = now().phase;
    mock.timers.tick(1_500); await settle();
    ok('a stream that never answers ends the talk after 35 seconds and lets go of the microphone', before === 'live' && now().phase === 'idle' && now().over?.why === 'page-gone' && micsOpen === 0, [before, now().phase, now().over]);
    ok('...and the server is told', waiting('end').length === 1, calls.map(c => c.name));
    waiting('end')[0]?.res(state({ state: 'ended' })); await settle();
}
{
    // Signed out elsewhere: the server refuses the sound, or the stream.
    const refused = Object.assign(new Error('signed out'), { status: 401 });
    await begin();
    sound = async () => ({ status: 401 });
    micNode.port.onmessage({ data: { samples: new Float32Array(1600).fill(0.2) } }); await settle();
    ok('sound refused to a signed-out page closes the microphone at once', now().phase === 'idle' && micsOpen === 0, [now().phase, micsOpen]);
    sound = async () => ({ status: 204 });
    await begin(); await finish();
    calls.length = 0;
    events = (_id, _signal) => ({ [Symbol.asyncIterator]: () => ({ next: async () => { throw refused; } }) });
    const started = talk.startTalk({ nodeId: 5 }); await settle();
    waiting('start')[0].res(state()); await started; await settle();
    ok('...and so does a refused stream', now().phase === 'idle' && micsOpen === 0, [now().phase, micsOpen]);
    waiting('end')[0].rej(refused); await settle();
    mock.timers.tick(120_000); await settle();
    ok('...and a page that is signed out does not go on asking', waiting('end').length === 1, waiting('end').length);

    await begin();
    let over = false;
    const first = talk.endTalk(), second = talk.endTalk().then(() => { over = true; }); await settle();
    ok('ending twice asks the server once, and both wait for its answer', waiting('end').length === 1 && !over, [waiting('end').length, over]);
    waiting('end')[0].res(state({ state: 'ended' })); await first; await second; await settle();
}
{
    // The real store: every other file it imports is a stand-in that does nothing, under the names it asks for.
    const source = readFileSync(path.join(ROOT, 'src/store.ts'), 'utf8');
    const asked = (file) => [...source.matchAll(/^import (type )?\{([^}]*)\} from '([^']+)'/gm)].filter(([, type, , from]) => !type && from === file)
        .flatMap(([, , names]) => names.split(',').map(n => n.trim()).filter(n => n && !n.startsWith('type ')).map(n => n.split(' as ')[0]));
    const did = globalThis.__did = [];
    const { outputFiles: [store] } = await esbuild.build({
        entryPoints: [path.join(ROOT, 'src/store.ts')], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
        plugins: [{ name: 'store', setup(b) {
            b.onResolve({ filter: /^\./ }, a => (a.kind === 'entry-point' || !a.importer.endsWith('store.ts') ? undefined : { path: a.path, namespace: 'nothing' }));
            b.onLoad({ filter: /.*/, namespace: 'nothing' }, a => ({ contents: a.path.endsWith('/talk/talk') ? "export const endTalk = async () => { __did.push('end talk'); await __ending; };"
                : a.path === './api' ? "export const api = { logout: async () => { __did.push('sign out'); } }, newAttemptId = () => '';"
                : `const none = new Proxy(function () {}, { get: (_t, key) => (key === Symbol.toPrimitive ? () => '' : key === 'then' ? undefined : key === Symbol.iterator ? [][Symbol.iterator].bind([]) : none), apply: () => none });\nexport default none;\n${asked(a.path).map(n => `export const ${n} = none;`).join('\n')}` }));
        } }],
    });
    globalThis.localStorage = globalThis.sessionStorage;
    const { useStore } = await import(`data:text/javascript;base64,${Buffer.from(store.text).toString('base64')}`);
    globalThis.__ending = undefined;
    useStore.setState({ authenticated: true });
    await useStore.getState().logout();
    ok('signing out ends the talk while the server still knows this device', did.join() === 'end talk,sign out' && !useStore.getState().authenticated, did);
    did.length = 0;
    globalThis.__ending = new Promise(() => { });
    const out = useStore.getState().logout(); await settle();
    mock.timers.tick(2000); await out;
    ok('...and waits two seconds for its answer at most', did.join() === 'end talk,sign out', did);
    did.length = 0;
    useStore.setState({ authenticated: true });
    useStore.getState().lockApp(); useStore.getState().lockApp();
    ok('the lock screen ends the talk, once', did.join() === 'end talk', did);
}
{
    calls.length = 0;
    const started = talk.startTalk({ nodeId: 5 }); await settle();
    waiting('start')[0].rej(Object.assign(new Error('busy'), { status: 409, data: { reason: 'busy', talk: 12 } })); await started;
    void talk.takeOverTalk(); await settle();
    ok('ending the talk of another page names the one it was told of', waiting('endRunning')[0]?.args[0] === 12, waiting('endRunning')[0]?.args);
    waiting('endRunning')[0].res(); await settle();
    waiting('start')[1].rej(new Error('no')); await settle();
}
{
    // Going on after a talk that broke off, or was put away.
    const t = await begin();
    await t.push({ type: 'kept', n: 1, role: 'assistant', text: 'Hello.', cut: false, id: 40, conversationId: 7 });
    await t.push({ type: 'ended', summary: { why: 'engine-error', liveMs: 60_000, usd: 0.02, unsaved: 0 } });
    calls.length = 0;
    talk.retryTalk(); await settle();
    ok('a talk that broke off goes on in the conversation it was kept in', waiting('start')[0]?.args[1] === 7, waiting('start')[0]?.args);
    waiting('start')[0].rej(Object.assign(new Error('gone'), { status: 404 })); await settle();
    talk.retryTalk(); await settle();
    ok('...or in a new one, once that conversation is deleted', waiting('start')[1]?.args[1] === null, waiting('start')[1]?.args);
    waiting('start')[1].rej(new Error('no')); await settle();

    await begin();
    void talk.pauseTalk(); await settle();
    void talk.resumeTalk(); await settle();
    waiting('pause')[0].res(state({ state: 'paused', why: 'limit', epoch: 1 })); await settle();
    ok('a Resume pressed before the pause turned out to be at the limit spends no more', now().phase === 'paused' && now().why === 'limit' && waiting('resume').length === 0, calls.map(c => c.name));
    void talk.resumeTalk(); await settle();
    ok('...and the press after it does', waiting('resume').length === 1, calls.map(c => c.name));
    keyboard = false; document.visibilityState = 'hidden';
    waiting('resume')[0].res(state({ epoch: 1 })); await settle();
    ok('a phone put away while Resume was on its way is not listened to', now().phase === 'paused' && micsOpen === 0 && waiting('pause').length === 2, [now().phase, micsOpen]);
    keyboard = true; document.visibilityState = 'visible';
    await finish();
}

{
    // End, in the middle of the voice.
    const t = await begin();
    await answers(t, 30, 9);
    await at(1.25);
    const mine = sounds;
    const ending = talk.endTalk(); await settle();
    const early = mine.state;
    for (const c of waiting('end')) c.res({ ended: true, unsaved: [] });
    await ending; await settle();
    mock.timers.tick(100); const fading = mine.state;
    mock.timers.tick(300); await settle();
    ok('End lets the voice fade before the sound is let go', early === 'running' && fading === 'running' && mine.state === 'closed', [early, fading, mine.state]);
}

{
    // End is on its way to the server, and the microphone is asked for again.
    await begin();
    const ending = talk.endTalk(); await settle();
    const off = micsOpen;
    talk.switchMic(true); await settle();
    ok('no microphone opens again once End is pressed', off === 0 && micsOpen === 0, [off, micsOpen]);
    void talk.pauseTalk(); await settle();
    ok('...nor does Pause take the place of End', waiting('pause').length === 0 && now().phase === 'live', now().phase);
    waiting('end')[0].res(ended([])); await ending; await settle();
}

{
    // Two states of the server in the same millisecond, the second with the link down.
    const t = await begin();
    await t.push({ type: 'state', ...state({ liveMs: 1000 }) });
    await t.push({ type: 'state', ...state({ liveMs: 12_000, link: false }) });
    ok('the time shown is the last the server gave', talk.useTalk.getState().liveMs === 12_000, talk.useTalk.getState().liveMs);
    await t.push({ type: 'ended', summary: { why: 'learner', liveMs: 12_000, usd: 0, unsaved: 0 } });
}

{
    // The microphone is allowed, and fails after the server has begun.
    let refuse; micDelay = new Promise((_, no) => { refuse = () => no(new Error('in use')); }); micDelay.catch(() => { });
    talks++; calls.length = 0;
    const started = talk.startTalk({ nodeId: 5 }); await settle();
    waiting('start')[0].res(state()); await settle();
    refuse(); await started; await settle();
    ok('a talk whose microphone fails late is ended on the server too', now().phase === 'idle' && !!now().problem && waiting('end').length === 1, [now().phase, now().problem, calls.map(c => c.name)]);
    micDelay = null;
}

{
    // The picture: who speaks moves it, and in silence nothing does.
    const built = await esbuild.build({
        stdin: { contents: "export { stepFrame, newFrame } from './src/components/talk/talkMotion';", resolveDir: ROOT, loader: 'ts' },
        bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
        plugins: [{ name: 'talk', setup(b) {
            b.onResolve({ filter: /\/talk$/ }, () => ({ path: 'talk', namespace: 'stub' }));
            b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const micLevel = () => 0, tutorLevel = () => 0, talkMode = () => "paused", useTalk = { subscribe() {}, getState() {} };' }));
        } }],
    });
    const { stepFrame, newFrame } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
    const run = (f, seconds, ...rest) => { for (let i = 0; i < seconds * 60; i++) stepFrame(f, 1 / 60, ...rest); return f; };
    const f = newFrame('listening');
    run(f, 1, 'listening', 0.05, 0, false);
    ok('an open microphone in a quiet room draws nothing that moves', f.settled && f.learner === 0, f);
    run(f, 0.2, 'listening', 0.6, 0, false);
    ok('the learner\'s voice moves it within a fifth of a second', !f.settled && f.learner > 0.8, f.learner);
    run(f, 1.5, 'listening', 0, 0, false);
    ok('...and it comes to rest again after', f.settled, f);
    const out = f.out;
    run(f, 0.3, 'speaking', 0, 0.8, false);
    ok('the tutor\'s voice takes over the picture, and its waves run outward', f.mix.speak > 0.95 && f.tutor > 0.7 && f.out > out, f);
    run(f, 1.5, 'paused', 0, 0, false);
    ok('paused, all of it stops', f.settled && f.mix.rest === 1, f);
    const still = newFrame('speaking');
    run(still, 1, 'speaking', 0, 0.8, true);
    ok('with motion switched off nothing travels, and the colour still follows the voice', still.out === 0 && still.round === 0 && still.tutor > 0.7, still);
}

console.log(`\ntalk-client-gates: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
