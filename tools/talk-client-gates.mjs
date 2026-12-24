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
//   - ending the talk of another page names the talk that page was told of.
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
const holds = globalThis.__holds = [];
globalThis.__api = {
    talkStatus: asks('status'), talkStart: asks('start'), talkControl: (id, what) => asks(what)(id), talkEndRunning: asks('endRunning'),
    talkSay: asks('say'), talkStop: asks('stop'), talkAudio: async () => ({ status: 204 }),
    talkEvents: (id, signal, hooks) => events(id, signal, hooks),
};
const waiting = (name) => calls.filter(c => c.name === name);
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };

let micsOpen = 0;
const node = () => ({ connect: (to) => to, disconnect() { }, port: {}, gain: {} });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    permissions: { query: async () => ({ state: 'granted' }) },
    mediaDevices: { getUserMedia: async () => { micsOpen++; const track = { stop() { micsOpen--; }, addEventListener() { } }; return { getTracks: () => [track], getAudioTracks: () => [track] }; } },
} });
globalThis.AudioContext = class { currentTime = 0; destination = {}; audioWorklet = { addModule: async () => { } }; createGain = node; createMediaStreamSource = node; async resume() { } async close() { } };
globalThis.AudioWorkletNode = class { constructor() { Object.assign(this, node()); } };
globalThis.document = { visibilityState: 'visible', addEventListener() { }, removeEventListener() { } };
globalThis.window = { addEventListener() { }, removeEventListener() { } };

const stubs = {
    api: 'export const api = globalThis.__api;',
    freshness: 'export const holdReload = (why) => { globalThis.__holds.push(why); return () => { globalThis.__holds.splice(globalThis.__holds.indexOf(why), 1); }; };',
    platform: 'export const hasPhysicalKeyboard = () => true;',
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
const talk = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const now = () => talk.useTalk.getState();

mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
let seq = 0;
const state = (over = {}) => ({ id: 't1', seq: ++seq, state: 'live', why: '', epoch: 0, liveMs: 0, link: true, usd: 0, limitUsd: 1, moreUsd: 1, unsaved: 0, nodeId: 5, title: 'Leaves', conversationId: null, ...over });
/** A talk that runs; `push` is the server saying something on its stream. */
async function begin() {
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
    const last = async (unsaved) => { const over = talk.endTalk(); await settle(); waiting('end')[0].res(state({ state: 'ended', unsaved })); await over; await settle(); return now().turns.map(x => [x.id, x.text]); };
    let t = await begin();
    await t.push({ type: 'kept', n: 1, role: 'user', text: 'Hi.', cut: false, unsaved: true });
    const saved = await last(0);
    ok('words saved by the End itself are not called unsaved', saved.length === 0, saved);
    talk.clearLostWords();
    t = await begin();
    await t.push({ type: 'heard', text: 'It needs ATP.' });
    await t.push({ type: 'said', text: 'Exactly.' });
    await t.push({ type: 'heard', text: 'And NADPH?', next: true });
    const lost = await last(3);
    ok('words the End could not save stay on the screen', JSON.stringify(lost) === JSON.stringify([[null, 'It needs ATP.'], [null, 'Exactly.'], [null, 'And NADPH?']]), lost);
    const words = () => now().lost.map(x => x.text).join(' ');
    talk.clearTalkNotice();
    ok('...and putting the notice away does not lose them', words() === 'It needs ATP. Exactly. And NADPH?', words());
    t = await begin();
    await t.push({ type: 'kept', n: 1, role: 'user', text: 'Hi.', cut: false, unsaved: true });
    ok('...nor does a new talk', words() === 'It needs ATP. Exactly. And NADPH?', words());
    const once = await last(1);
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
        const before = now().lost.length;
        waiting('end')[1].res(state({ state: 'ended', unsaved })); await settle();
        ok(unsaved ? 'an End that got there late and could not save them leaves the warning' : 'an End that got there late and saved them takes the warning back',
            before === 1 && now().lost.length === left && now().turns.length === left, [before, now().lost, now().turns]);
    }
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
    calls.length = 0;
    const started = talk.startTalk({ nodeId: 5 }); await settle();
    waiting('start')[0].rej(Object.assign(new Error('busy'), { status: 409, data: { reason: 'busy', talk: 12 } })); await started;
    void talk.takeOverTalk(); await settle();
    ok('ending the talk of another page names the one it was told of', waiting('endRunning')[0]?.args[0] === 12, waiting('endRunning')[0]?.args);
}

console.log(`\ntalk-client-gates: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
