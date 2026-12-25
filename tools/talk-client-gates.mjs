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
let sound = async () => ({ status: 204 });
const holds = globalThis.__holds = [];
globalThis.__api = {
    talkStatus: asks('status'), talkStart: asks('start'), talkControl: (id, what) => asks(what)(id), talkEndRunning: asks('endRunning'),
    talkSay: asks('say'), talkStop: asks('stop'), talkAudio: (...args) => sound(...args),
    talkEvents: (id, signal, hooks) => events(id, signal, hooks),
};
let keyboard = true;
globalThis.__keyboard = () => keyboard;
const waiting = (name) => calls.filter(c => c.name === name);
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };

let micsOpen = 0, micNode = null;
const node = () => ({ connect: (to) => to, disconnect() { }, port: {}, gain: {} });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    permissions: { query: async () => ({ state: 'granted' }) },
    mediaDevices: { getUserMedia: async () => { micsOpen++; const track = { stop() { micsOpen--; }, addEventListener() { } }; return { getTracks: () => [track], getAudioTracks: () => [track] }; } },
} });
let sounds = null;
globalThis.AudioContext = class { constructor() { sounds = this; } currentTime = 0; createBuffer = (_c, length, rate) => ({ duration: length / rate, copyToChannel() { } }); createBufferSource = () => ({ connect() { }, start() { }, stop() { } }); sampleRate = 16_000; destination = {}; audioWorklet = { addModule: async () => { } }; createGain = node; createMediaStreamSource = node; async resume() { } async close() { } };
globalThis.AudioWorkletNode = class { constructor() { Object.assign(this, node()); micNode = this; } };
globalThis.document = { visibilityState: 'visible', addEventListener() { }, removeEventListener() { } };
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
    await t.push({ type: 'said', text: 'Exactly.' });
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
    await t.push({ type: 'said', text: 'Because.' });
    let over = talk.endTalk(); await settle();
    waiting('end')[0].res(ended([[2, 'assistant', 'Because.']], { conversationId: 9 })); await over; await settle();
    ok('the lost words are the ones the server names, not as many as it counts', words() === 'Because.' && now().lost[0].sure, now().lost);
    ok('...and the conversation the last words made is known', now().conversationId === 9, now().conversationId);
    talk.clearLostWords();

    t = await begin();
    await t.push({ type: 'heard', text: 'It needs ATP.' });
    await t.push({ type: 'said', text: 'Exact' });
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
