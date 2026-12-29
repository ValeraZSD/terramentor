// tools/live-helper-gates.mjs — the screen teacher's Windows helper: the
// program that watches one window of the learner's choice, draws the
// teacher's marks on that window itself, and puts a strip of controls beside
// it (server/live/helper*.js, desktop/helper/LiveHelper.cs).
//
// Run:  node tools/live-helper-gates.mjs
//
// The helper is the one part of the app that sees the learner's screen and
// draws on it, so who may talk to it is the first thing checked. It has no
// port: the server starts it and talks to it over its standard input and
// output, and only a request from this computer, with the owner proof under
// the desktop launcher, makes the server ask it anything. Against the real
// modules, a stand-in helper and engine (nothing billed, nothing leaves the
// machine) and a scratch library, this asserts:
//
//   1. the protocol: the server sends only the eight kinds of message the
//      helper takes, and takes only the nine the helper sends; a line that is
//      not JSON, names another kind, carries a field of the wrong shape or is
//      too long is refused, and the refusal never quotes the line (it could
//      hold a window title); the strip's words and colours from the page are
//      checked the same way;
//   2. the link to the helper process: started hidden, with pipes and no
//      inherited environment (no key in the parent's variables reaches it);
//      answers matched to their questions, a question with no answer given up
//      on, lines split across reads joined, an oversized one dropped without
//      losing the next, a helper that exits ends every open question, and a
//      stop asks it to quit before it is killed;
//   3. the session in window mode: marks go to the window (no page needs to
//      watch), drawn on the picture the teacher last saw, answered with the
//      control they landed on, and counted only when drawn; a press on the
//      strip or the pause key pauses, resumes, mutes or ends the session; a
//      muted microphone reaches nobody; a password field holds the pictures;
//      a closed window pauses until another is picked; the teacher's words
//      reach the strip as captions, and the teacher is told its marks land on
//      the window itself;
//   4. the routes: the window list, a window session and a new window are
//      only for a request from this computer with the owner proof (none, or
//      one relayed by a proxy, never reaches the helper); a page cannot send
//      pictures into a window session; the helper's pictures, presses, a
//      window gone and the helper gone reach the session; the session's end
//      takes the strip and the marks away;
//   5. the real helper on this computer (Windows 10 2004 or later, else the
//      section says why it is skipped), against a test window placed off
//      every screen that never takes the focus: it lists the window, refuses
//      one it did not list, survives lines it does not take, sends pictures
//      the size of the window with the epoch it was told, finds the button a
//      ring is drawn round, draws marks in a window that clicks through,
//      never takes the focus and is left out of every capture, and so is the
//      strip; the strip's buttons answer a screen reader's press, the pause
//      key pauses, pictures stop at once on a pause and while a password
//      field has the focus, a pop-up of the window is pictured with it, a
//      closed window is reported, it opens no network endpoint, and it exits
//      when the server goes.

import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync, readdirSync, writeFileSync, utimesSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'live-helper-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
process.env.SECRETS_PATH = join(scratch, 'test.secrets.json');
process.env.HOST = '127.0.0.1';
process.env.TERRAMENTOR_BROWSER_PROFILE = join(scratch, 'browser-profile');
mkdirSync(process.env.TERRAMENTOR_BROWSER_PROFILE, { recursive: true });
delete process.env.ALLOW_PRIVATE_FETCH;
delete process.env.AUTH_ALLOW_OPEN_REMOTE;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 400)}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);
const tick = () => new Promise(r => setImmediate(r));
const settle = async (n = 5) => { for (let i = 0; i < n; i++) await tick(); };
const wait = (ms) => new Promise(r => setTimeout(r, ms));
/** Waits until `fn()` is truthy, at most `ms`; returns its last value. */
async function until(fn, ms = 3000, step = 25) {
    const end = Date.now() + ms;
    let v = await fn();
    while (!v && Date.now() < end) { await wait(step); v = await fn(); }
    return v;
}

const P = await import('../server/live/helperProtocol.js');
const { connectHelper } = await import('../server/live/helper.js');
const { createLiveSession } = await import('../server/live/session.js');
const { LIVE_TOOLS } = await import('../server/live/tools.js');
const { teacherInstructions } = await import('../server/live/instructions.js');
const { jpegSize } = await import('../server/live/crop.js');

/** The start of a JPEG that says it is w x h (server/live/crop.js reads no further). */
const jpegHeader = (w, h) => Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
]);

// ---------------------------------------------------------------------------
section('1. the protocol: what may pass between the server and the helper');
{
    ok('the server sends eight kinds of message, no more',
        JSON.stringify([...P.TO_HELPER].sort()) === JSON.stringify(['caption', 'clear', 'mark', 'quit', 'state', 'unwatch', 'watch', 'windows']), P.TO_HELPER.join());
    ok('and takes nine',
        JSON.stringify([...P.FROM_HELPER].sort()) === JSON.stringify(['error', 'frame', 'held', 'marked', 'press', 'ready', 'target', 'watching', 'windows']), P.FROM_HELPER.join());
    const line = P.lineToHelper('watch', { q: 3, id: '1234', epoch: 0 });
    ok('a message is one line of JSON naming its kind', line.endsWith('\n') && !line.slice(0, -1).includes('\n') && JSON.parse(line).t === 'watch' && JSON.parse(line).q === 3, line);
    let threw = null;
    try { P.lineToHelper('run', { cmd: 'calc' }); } catch (e) { threw = e; }
    ok('a kind the helper does not take is never written', !!threw);
    threw = null;
    try { P.lineToHelper('caption', { text: 'x'.repeat(P.MAX_LINE_TO_HELPER) }); } catch (e) { threw = e; }
    ok(`nor a line longer than ${P.MAX_LINE_TO_HELPER / 1024} KB`, !!threw);

    const secret = 'Bank of Somewhere - Inbox';
    const bad = P.readHelperLine(`{"t":"windows","re":1,"list":[{"id":"x","title":"${secret}","app":"Mail"}]}`);
    ok('a window with an id that is not a handle is refused', !!bad.refused, JSON.stringify(bad));
    ok('and the refusal does not quote the line', !String(bad.refused).includes(secret), bad.refused);
    ok('a line that is not JSON is refused', !!P.readHelperLine('hello').refused);
    ok('a kind the server does not take is refused by name', /kind/.test(P.readHelperLine('{"t":"exec","cmd":"x"}').refused || ''));
    ok('an array is not a message', !!P.readHelperLine('[1,2]').refused);
    const ready = P.readHelperLine('{"t":"ready","v":1}');
    ok('the helper says it is ready', ready.msg?.t === 'ready' && ready.msg.v === 1, JSON.stringify(ready));
    const list = P.readHelperLine(JSON.stringify({ t: 'windows', re: 2, list: [{ id: '66052', title: 'Untitled - Notepad', app: 'Notepad', icon: null }] }));
    ok('a window list is taken', list.msg?.list?.[0]?.id === '66052' && list.msg.list[0].app === 'Notepad', JSON.stringify(list));
    ok('a title past 300 characters is refused', !!P.readHelperLine(JSON.stringify({ t: 'windows', re: 2, list: [{ id: '1', title: 'x'.repeat(301), app: 'A' }] })).refused);
    const frame = (o) => P.readHelperLine(JSON.stringify({ t: 'frame', epoch: 0, n: 1, w: 640, h: 400, jpeg: jpegHeader(640, 400).toString('base64'), ...o }));
    ok('a picture is taken', frame({}).msg?.t === 'frame');
    ok('a picture wider than 4096 px is refused', !!frame({ w: 5000 }).refused);
    ok('a picture with no number is refused', !!frame({ n: 0 }).refused);
    ok('a picture that is not base64 is refused', !!frame({ jpeg: 'not base64!*' }).refused);
    ok('a picture from a negative epoch is refused', !!frame({ epoch: -1 }).refused);
    const press = (o) => P.readHelperLine(JSON.stringify({ t: 'press', ...o }));
    ok('a press of pause by the key is taken', press({ what: 'pause', via: 'key' }).msg?.what === 'pause');
    ok('a press of something the strip does not have is refused', !!press({ what: 'format', via: 'strip' }).refused);
    ok('a press from somewhere other than the key or the strip is refused', !!press({ what: 'stop', via: 'network' }).refused);
    const marked = (o) => P.readHelperLine(JSON.stringify({ t: 'marked', re: 4, id: 'm1', shown: true, ...o }));
    ok('a drawn mark with the control it landed on is taken', marked({ element: { role: 'button', name: 'Export' }, box: { left: 10, top: 20, right: 30, bottom: 40 } }).msg?.element?.name === 'Export');
    ok('a box past 1000 is refused', !!marked({ box: { left: 10, top: 20, right: 1300, bottom: 40 } }).refused);
    ok('a control name past 120 characters is refused', !!marked({ element: { role: 'button', name: 'x'.repeat(121) } }).refused);
    ok('a target state it does not know is refused', !!P.readHelperLine('{"t":"target","state":"exploded"}').refused);
    ok('a held that is not yes or no is refused', !!P.readHelperLine('{"t":"held","on":"yes"}').refused);

    const labels = P.readStripLabels({ live: 'Le professeur regarde', pause: 'Pause' });
    ok('the strip\'s words from the page are taken, the rest in English', labels?.live === 'Le professeur regarde' && labels.end === P.STRIP_LABELS.end, JSON.stringify(labels));
    ok('a word the strip does not show is refused', P.readStripLabels({ live: 'x', script: '<b>' }) === null);
    ok('a label past 80 characters is refused', P.readStripLabels({ live: 'x'.repeat(81) }) === null);
    // The strip's words as the page sends them, in every language: one too long and no session starts there.
    const page = readFileSync(new URL('../src/components/live/useLiveTeacher.ts', import.meta.url), 'utf8');
    const words = [...(page.match(/function stripLabels[\s\S]*?\n}/)?.[0] ?? '').matchAll(/(\w+): t\("([^"]+)"\)/g)];
    const locales = new URL('../src/locales/', import.meta.url);
    const refused = readdirSync(locales).filter(f => f.endsWith('.json')).filter(f => {
        const said = JSON.parse(readFileSync(new URL(f, locales), 'utf8'));
        return P.readStripLabels(Object.fromEntries(words.map(([, k, en]) => [k, said[en] ?? en]))) === null;
    });
    ok('the strip takes its words in every language', words.length === Object.keys(P.STRIP_LABELS).length && !refused.length, JSON.stringify([words.length, refused]));
    ok('no words at all is English', JSON.stringify(P.readStripLabels(undefined)) === JSON.stringify(P.STRIP_LABELS));
    ok('the key hint keeps its place for the key', P.STRIP_LABELS.keyHint.includes('{key}'));
    const look = P.readLook({ theme: 'dark', accent: '#0369a1', dir: 'rtl' });
    ok('the page\'s theme, accent and direction are taken', look.theme === 'dark' && look.accent === '#0369a1' && look.dir === 'rtl', JSON.stringify(look));
    const odd = P.readLook({ theme: 'neon', accent: 'red; drop', dir: 'down' });
    ok('anything else falls back to light, the default accent, left to right', odd.theme === 'light' && /^#[0-9a-f]{6}$/.test(odd.accent) && odd.dir === 'ltr', JSON.stringify(odd));
}

// ---------------------------------------------------------------------------
// A stand-in for the helper's process: pipes the test plays the helper's side of.
function fakeChild() {
    const c = new EventEmitter();
    c.written = [];
    c.stdinEnded = false;
    c.killed = 0;
    c.pid = 4242;
    c.stdout = new PassThrough();
    c.stderr = new PassThrough();
    c.stdin = new Writable({
        write(chunk, _enc, cb) { for (const l of chunk.toString().split('\n')) if (l) c.written.push(JSON.parse(l)); cb(); },
        final(cb) { c.stdinEnded = true; cb(); },
    });
    c.kill = () => { c.killed++; c.emit('exit', null, 'SIGTERM'); return true; };
    c.say = (o) => c.stdout.write(`${typeof o === 'string' ? o : JSON.stringify(o)}\n`);
    return c;
}

section('2. the link to the helper process');
{
    process.env.SOME_PROVIDER_API_KEY = 'sk-should-not-reach-the-helper';
    const child = fakeChild();
    let spawned = null;
    const events = [], logs = [];
    const timers = [];
    const link = connectHelper({
        exe: 'C:\\x\\TerramentorLiveHelper.exe', args: ['--x'],
        spawn: (exe, args, opts) => { spawned = { exe, args, opts }; return child; },
        onEvent: (e) => events.push(e),
        log: (s) => logs.push(s),
        later: (fn, ms) => { const t = { fn, ms, on: true }; timers.push(t); return () => { t.on = false; }; },
    });
    ok('it starts the helper with no window of its own', spawned?.opts?.windowsHide === true);
    ok('over three pipes', JSON.stringify(spawned?.opts?.stdio) === '["pipe","pipe","pipe"]');
    const env = spawned?.opts?.env || {};
    ok('with none of the server\'s variables but the system\'s own', !Object.values(env).some(v => String(v).includes('sk-should-not')) && Object.keys(env).every(k => /^(SystemRoot|SYSTEMROOT|windir|WINDIR|TEMP|TMP)$/.test(k)), Object.keys(env).join());
    delete process.env.SOME_PROVIDER_API_KEY;

    let ready = null;
    link.ready.then((r) => { ready = r; });
    child.stdout.write('{"t":"rea');
    await settle();
    child.stdout.write('dy","v":1}\n');
    await settle();
    ok('a line split across two reads is joined', ready?.v === 1, JSON.stringify(ready));

    let answer = null;
    link.request('windows', {}, 5000).then((r) => { answer = r; });
    await settle();
    const asked = child.written.at(-1);
    ok('a question goes as one line with its number', asked?.t === 'windows' && Number.isInteger(asked.q), JSON.stringify(asked));
    child.say({ t: 'windows', re: asked.q + 50, list: [] });
    await settle();
    ok('an answer to a question nobody asked is ignored', answer === null);
    child.say({ t: 'windows', re: asked.q, list: [{ id: '7', title: 'A', app: 'B' }] });
    await settle();
    ok('the answer to it is matched by its number', answer?.list?.[0]?.id === '7', JSON.stringify(answer));

    let gaveUp = null;
    link.request('windows', {}, 5000).catch((e) => { gaveUp = e; });
    await settle();
    const t = timers.filter(x => x.on && x.ms === 5000).at(-1);
    t?.fn();
    await settle();
    ok('a question with no answer is given up on after its time', gaveUp?.kind === 'timeout', String(gaveUp));

    let failedAt = null;
    link.request('windows', {}, 5000).then(() => { failedAt = 'answered'; }, (e) => { failedAt = e; });
    await settle();
    child.say({ t: 'error', re: child.written.at(-1).q, why: 'windows failed' });
    await settle();
    ok('the helper failing at a question is an error for whoever asked, not an empty answer', failedAt?.kind === 'failed', String(failedAt));

    // A line the helper would otherwise take whole (its extra field is ignored), only too long.
    const big = JSON.stringify({ t: 'held', on: false, pad: 'x'.repeat(P.MAX_LINE_FROM_HELPER) });
    child.stdout.write(big.slice(0, 1000));
    await settle();
    child.stdout.write(`${big.slice(1000)}\n`);
    child.say({ t: 'held', on: true });
    await settle();
    ok('an oversized line is dropped', !events.some(e => e.t === 'held' && e.on === false), JSON.stringify(events.map(e => e.t)));
    ok('and the next line still arrives', events.some(e => e.t === 'held' && e.on === true), JSON.stringify(events.map(e => e.t)));
    // A fresh baseline: the oversized line above logged a refusal of its own.
    const beforePress = logs.length;
    child.say('{"t":"press","what":"rm -rf","via":"strip","title":"Secret window"}');
    await settle();
    const said = logs.slice(beforePress).join('\n');
    ok('a refused line is logged without what it held', said.length > 0 && !said.includes('Secret window') && !said.includes('rm -rf'), said);
    ok('and does not reach the session', !events.some(e => e.t === 'press'));
    child.say({ t: 'frame', epoch: 0, n: 1, w: 16, h: 9, jpeg: jpegHeader(16, 9).toString('base64') });
    await settle();
    ok('a picture reaches the session', events.some(e => e.t === 'frame' && e.n === 1));
    child.stderr.write('watching: one window\n');
    await settle();
    ok('the helper\'s own notes go to the log, marked as its own', logs.some(l => l === '[live-helper] watching: one window'), logs.join('|'));

    let threw = null;
    try { link.send('exec', {}); } catch (e) { threw = e; }
    ok('a kind the helper does not take cannot be sent through the link either', !!threw);

    let lost = null;
    link.request('windows', {}, 5000).catch((e) => { lost = e; });
    await settle();
    child.emit('exit', 3, null);
    await settle();
    ok('a helper that exits ends every open question', lost?.kind === 'gone', String(lost));
    ok('and the session hears it went', events.some(e => e.t === 'exit'));
    ok('a link to a helper that has gone says so', link.alive() === false);

    const child2 = fakeChild();
    const timers2 = [];
    const link2 = connectHelper({
        exe: 'x.exe', spawn: () => child2, onEvent: () => { }, log: () => { },
        later: (fn, ms) => { const t = { fn, ms, on: true }; timers2.push(t); return () => { t.on = false; }; },
    });
    child2.say({ t: 'ready', v: 1 });
    await link2.ready;
    link2.stop();
    await settle();
    ok('a stop asks the helper to quit and closes its input', child2.written.at(-1)?.t === 'quit' && child2.stdinEnded);
    ok('it is not killed at once', child2.killed === 0);
    timers2.filter(x => x.on).forEach(x => x.fn());
    ok('only if it has not gone after a grace time', child2.killed === 1);
}

// ---------------------------------------------------------------------------
// A stand-in engine: records what the session asks of it and lets the test speak for it.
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
/** A stand-in for the window the helper draws on. */
function fakeSurface() {
    const s = { marks: [], clears: [], states: [], captions: [], reply: { shown: true, element: { role: 'button', name: 'Export' }, box: { left: 100, top: 50, right: 300, bottom: 120 } } };
    s.surface = {
        mark: async (mark, n) => { s.marks.push({ mark, n }); if (s.reply instanceof Error) throw s.reply; return s.reply; },
        clear: (id) => s.clears.push(id),
        state: (st) => s.states.push(st),
        caption: (text) => s.captions.push(text),
    };
    return s;
}

section('3. the session in window mode');
{
    const f = fakeEngine();
    const w = fakeSurface();
    let clock = 5_000_000;
    /** @type {any[]} */
    const kept = [];
    /** @type {any} */
    let ended = null;
    const s = createLiveSession({
        startEngine: f.factory, helpLevel: 'stuck', now: () => clock,
        crop: async () => Buffer.from('crop'),
        surface: w.surface, window: { app: 'Notepad', title: 'Untitled - Notepad' },
        onRecord: (e) => kept.push(e), onEnd: (summary) => { ended = summary; },
    });
    s.frame(jpegHeader(800, 600), { epoch: 0, n: 1 });
    await s.start();
    ok('a picture taken while connecting goes once the session is live', f.frames.length === 1);
    ok('the teacher is told its marks land on the window itself', /on the window itself/i.test(f.started?.instructions || '') && !/live copy/i.test(f.started?.instructions || ''));
    ok('the page-mode instructions still speak of the copy', /live copy/i.test(teacherInstructions({ level: 'stuck' })));
    ok('the state says which window, and that it is window mode', s.state().mode === 'window' && s.state().window?.app === 'Notepad', JSON.stringify(s.state()));
    ok('the window is told the state as it changes', w.states.at(-1)?.state === 'live' && w.states.at(-1)?.epoch === 0, JSON.stringify(w.states.at(-1)));

    clock += 1500;
    s.frame(jpegHeader(800, 600), { epoch: 0, n: 7 });
    ok('a changed picture goes', f.frames.length === 2);
    f.emit({ type: 'tool', id: 'w1', name: 'ring', args: { box: { top: 50, left: 100, bottom: 120, right: 300 }, why: 'Export' } });
    await settle();
    ok('a mark goes to the window with no page watching', w.marks.length === 1 && w.marks[0].mark.kind === 'ring' && /^m\d+$/.test(w.marks[0].mark.id));
    ok('placed on the picture the teacher last saw', w.marks[0]?.n === 7, w.marks[0]?.n);
    const a1 = f.answers.find(a => a.id === 'w1');
    ok('the teacher hears the control it landed on', /Export/.test(JSON.stringify(a1?.response)) && /button/.test(JSON.stringify(a1?.response)), JSON.stringify(a1));
    ok('and that it is on the window, not a copy', /on the learner's window/.test(JSON.stringify(a1?.response)) && !/copy/.test(JSON.stringify(a1?.response)), JSON.stringify(a1));
    ok('a drawn mark counts as help', s.state().help.marks === 1);
    ok('and goes into the record, when one is kept', kept.filter(e => e.kind === 'mark').length === 1 && kept.find(e => e.kind === 'mark')?.mark?.why === 'Export', JSON.stringify(kept));

    w.reply = { shown: false, why: 'minimised' };
    f.emit({ type: 'tool', id: 'w2', name: 'point', args: { at: { x: 10, y: 10 } } });
    await settle();
    ok('a mark the window could not show is answered with why', /not shown/.test(JSON.stringify(f.answers.find(a => a.id === 'w2')?.response)) && /minimi/.test(JSON.stringify(f.answers.find(a => a.id === 'w2')?.response)));
    ok('and is not counted', s.state().help.marks === 1);
    w.reply = Object.assign(new Error('no answer'), { kind: 'timeout' });
    f.emit({ type: 'tool', id: 'w3', name: 'point', args: { at: { x: 10, y: 10 } } });
    await settle();
    ok('a window that does not answer is a mark not shown', /not shown/.test(JSON.stringify(f.answers.find(a => a.id === 'w3')?.response)) && s.state().help.marks === 1);
    w.reply = { shown: true, element: null };
    f.emit({ type: 'tool', id: 'w4', name: 'clear', args: {} });
    await settle();
    ok('clear reaches the window', w.clears.at(-1) === null);
    ok('a mark the window did not show stays out of the record', kept.filter(e => e.kind === 'mark').length === 1 && kept.some(e => e.kind === 'clear'), JSON.stringify(kept));

    f.emit({ type: 'said', text: 'Look at the ' });
    f.emit({ type: 'said', text: 'top right.' });
    ok('the teacher\'s words reach the strip as they come', w.captions.at(-1) === 'Look at the top right.', w.captions.at(-1));
    f.emit({ type: 'turn' });
    f.emit({ type: 'said', text: 'Good.' });
    ok('a new turn starts a new caption', w.captions.at(-1) === 'Good.', w.captions.at(-1));

    s.press('mute', 'strip');
    ok('mute on the strip mutes the microphone', s.state().muted === true && w.states.at(-1)?.muted === true);
    ok('muted audio is taken but reaches nobody', s.audio(Buffer.alloc(320), 0) === true && f.audio.length === 0);
    s.press('unmute', 'strip');
    s.audio(Buffer.alloc(320), 0);
    ok('unmuted, it does again', s.state().muted === false && f.audio.length === 1);

    s.held(true);
    ok('a password field holds the pictures, and the state says so', s.state().held === true && w.states.at(-1)?.held === true);
    s.held(false);
    ok('and lets go', s.state().held === false);

    s.press('pause', 'key');
    ok('the pause key pauses, and says it was the key', s.state().state === 'paused' && s.state().why === 'key' && f.paused === 1);
    ok('a pause there carries no press of the page', s.state().pausedBy === null);
    ok('the window is told at once', w.states.at(-1)?.state === 'paused');
    const e1 = s.state().epoch;
    s.press('resume', 'strip');
    ok('resume on the strip resumes', s.state().state === 'live' && s.state().epoch === e1);

    s.windowGone();
    ok('a window closed pauses the session, and says why', s.state().state === 'paused' && s.state().why === 'window-gone' && s.state().window === null);
    // A Resume sent before the page heard of the close, or the pause key: no window, no resume.
    s.resume();
    s.press('resume', 'key');
    ok('a Resume with no window watched leaves it paused for another', s.state().state === 'paused' && s.state().why === 'window-gone' && s.state().window === null, JSON.stringify(s.state()));
    s.useWindow({ app: 'Paint', title: 'Untitled - Paint' });
    ok('another window picked resumes it on that window', s.state().state === 'live' && s.state().window?.app === 'Paint');

    s.press('stop', 'strip');
    ok('End on the strip ends it', s.state().state === 'ended' && s.state().why === 'strip');
    ok('its summary says it was on a window, so its record stays on this computer', ended?.mode === 'window', JSON.stringify(ended));
}
{
    // A password field taking the focus stops what was taken before it as well: the picture waiting
    // for the gap, the one the engine holds while its link is renewed, and a close-up being made.
    const f = fakeEngine();
    const w = fakeSurface();
    const drops = { frame: 0, audio: 0 };
    const withDrops = (onEvent) => ({ ...f.factory(onEvent), dropFrame: () => { drops.frame++; }, dropAudio: () => { drops.audio++; } });
    const timers = [];
    let clock = 9_000_000;
    let cropDone = () => { };
    const s = createLiveSession({
        startEngine: withDrops, helpLevel: 'stuck', now: () => clock,
        later: (fn, ms) => { const t = { fn, ms, on: true }; timers.push(t); return () => { t.on = false; }; },
        crop: () => new Promise(r => { cropDone = () => r(Buffer.from('crop')); }),
        surface: w.surface, window: { app: 'Notepad', title: 'Untitled - Notepad' },
    });
    await s.start();
    s.frame(jpegHeader(800, 600), { epoch: 0, n: 1 });
    clock += 200;
    s.frame(jpegHeader(800, 601), { epoch: 0, n: 2 });
    const sent = f.frames.length;
    f.emit({ type: 'tool', id: 'lk', name: 'look_closer', args: { box: { top: 0, left: 0, bottom: 500, right: 500 } } });
    await settle();
    s.held(true);
    for (const t of timers.filter(x => x.on)) { t.on = false; t.fn(); }
    cropDone();
    await settle();
    ok('a password field taking the focus stops the picture waiting for the gap', f.frames.length === sent, `${sent} -> ${f.frames.length}`);
    ok('and the one the engine holds for a link being renewed', drops.frame === 1, drops.frame);
    const look = JSON.stringify(f.answers.find(a => a.id === 'lk')?.response);
    ok('and a close-up begun before it is refused, not shown', f.frames.length === sent && /password/.test(look), look);
    s.held(false);
    clock += 1500;
    s.frame(jpegHeader(800, 600), { epoch: 0, n: 3 });
    ok('let go, the next picture from the helper goes', f.frames.length === sent + 1, f.frames.length);

    s.mute(true);
    ok('a mute drops the audio the engine holds for a link being renewed', drops.audio === 1, drops.audio);
    s.mute(false);

    f.emit({ type: 'said', text: 'Open the File me' });
    s.pause('learner');
    s.resume();
    f.emit({ type: 'said', text: 'Good.' });
    ok('words after a pause start a new caption on the strip', w.captions.at(-1) === 'Good.', w.captions.at(-1));

    // Paused by the learner, then the window closed: picking another goes on with it.
    s.held(true);
    s.pause('learner');
    s.windowGone();
    ok('a closed window\'s password field holds nothing back any more', s.state().held === false && s.state().window === null);
    // The new window's helper says its password field has the focus before its pick is answered.
    s.held(true);
    s.useWindow({ app: 'Paint', title: 'Untitled - Paint' });
    ok('a window picked after one closed during a pause goes on, live, on that window', s.state().state === 'live' && s.state().window?.app === 'Paint', JSON.stringify(s.state()));
    ok('and keeps the hold its helper told of first', s.state().held === true);
    s.held(false);
    clock += 1500;
    const before = f.frames.length;
    s.frame(jpegHeader(640, 480), { epoch: s.state().epoch, n: 1 });
    ok('its pictures are counted afresh: its first goes', f.frames.length === before + 1, `${before} -> ${f.frames.length}`);
    s.end('learner');

    const told = teacherInstructions({ level: 'stuck', where: 'window' });
    ok('the teacher is told a mark\'s place is on the whole window, also after a close-up, and which marks take a control\'s name',
        /whole window, never on a close-up/.test(told) && /for a point or a ring/.test(told), told);
}
{
    // The window closed while the session connected: paused for another once live, never live on nothing.
    const f = fakeEngine();
    /** @type {() => void} */
    let connect = () => { };
    const slow = (onEvent) => {
        const e = f.factory(onEvent);
        const start = e.start;
        e.start = (cfg) => new Promise(r => { connect = () => r(start(cfg)); });
        return e;
    };
    const s = createLiveSession({ startEngine: slow, helpLevel: 'stuck', crop: async () => Buffer.from('crop'), surface: fakeSurface().surface, window: { app: 'Notepad', title: 'Untitled - Notepad' } });
    const starting = s.start();
    s.windowGone();
    connect();
    await starting;
    ok('a window closed while it connects leaves it paused for another, not live on nothing', s.state().state === 'paused' && s.state().why === 'window-gone' && f.paused === 1, JSON.stringify(s.state()));
    s.end('learner');
}

// ---------------------------------------------------------------------------
section('4. the routes: only on this computer, with the owner proof');
process.env.TERRAMENTOR_DESKTOP = '1';
const { setLiveEngineForTest, setLiveHelperForTest } = await import('../server/routes/live.js');
const { addConnection } = await import('../server/aiConnections.js');
const { GEMINI_KEY_ORIGIN } = await import('../server/live/gemini.js');
const { createApp } = await import('../server/app.js');
const server = createApp().listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const port = server.address().port;
const KEY_HEX = readFileSync(join(scratch, 'instance.key'), 'utf8').trim();
/** An owner proof as server/instanceKey.js describes it. */
function proof() {
    const at = Math.floor(Date.now() / 1000), nonce = crypto.randomBytes(16).toString('hex');
    const mac = crypto.createHmac('sha256', Buffer.from(KEY_HEX, 'hex')).update(`terramentor-owner\n${at}\n${nonce}\n${port}`).digest('hex');
    return `v1.${at}.${nonce}.${mac}`;
}
const call = async (method, path, body, { owner = true, headers = {}, type = 'application/json' } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { ...(owner ? { 'x-terramentor-proof': proof() } : {}), ...(body === undefined ? {} : { 'content-type': type }), ...headers },
        body: body === undefined ? undefined : (type === 'application/json' ? JSON.stringify(body) : body),
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { }
    return { status: res.status, json, text, headers: res.headers };
};

/** A stand-in helper link, as server/live/helper.js makes one. */
function fakeLink() {
    // `hold`: a promise every watch waits on before it answers; `watchFails`: a watch that is never
    // answered in time, as the real link's wait gives up.
    // `isReady` false: questions fail until it is ready, as the real helper answers none before then.
    const l = { asked: [], sent: [], stopped: 0, events: null, windows: [{ id: '123', title: 'Untitled - Notepad', app: 'Notepad', icon: null }], alive: true, hold: null, watchFails: false, isReady: true };
    l.link = {
        ready: Promise.resolve({ v: 1 }),
        key: 'Ctrl+Alt+Shift+P',
        alive: () => l.alive,
        request: async (t, fields) => {
            if (!l.isReady) throw new Error('the helper is not ready');
            l.asked.push({ t, ...fields });
            if (t === 'windows') {
                // `listHold`: a list that waits (a helper still busy); `listFails`: one never answered;
                // `listErrs`: one the helper answers that it failed at.
                if (l.listHold) await l.listHold;
                // `listGone`: the helper exits before it answers, as the real link rejects every question then.
                if (l.listGone) { l.alive = false; throw Object.assign(new Error('the helper exited'), { kind: 'gone' }); }
                if (l.listFails) throw Object.assign(new Error('the helper did not answer in time'), { kind: 'timeout' });
                if (l.listErrs) throw Object.assign(new Error('the screen teacher helper failed: windows failed'), { kind: 'failed' });
                return { t: 'windows', list: l.windows };
            }
            if (t === 'watch') {
                if (l.hold) await l.hold;
                // A password field has the focus in the window, and then the watch is not answered in time.
                if (l.heldThenFails) { l.heldThenFails = false; l.events({ t: 'held', on: true }); throw new Error('the helper did not answer in time'); }
                if (l.watchFails) throw new Error('the helper did not answer in time');
                // The window closes as the watch is answered: its "gone" is heard before the start goes on.
                if (l.goneOnWatch) { l.goneOnWatch = false; l.events({ t: 'target', state: 'gone' }); }
                // A password field has the focus in it: the helper reports the hold before it answers.
                if (l.heldOnWatch) { l.heldOnWatch = false; l.events({ t: 'held', on: true }); }
                const w = l.windows.find(x => x.id === fields.id);
                return w ? { t: 'watching', ok: true, app: w.app, title: w.title, key: 'Ctrl+Alt+Shift+P' } : { t: 'watching', ok: false, why: 'gone' };
            }
            if (t === 'mark') return { t: 'marked', id: fields.mark.id, shown: true, element: { role: 'button', name: 'Export' } };
            return { t: 'error', why: 'unexpected' };
        },
        send: (t, fields) => l.sent.push({ t, ...fields }),
        stop: () => { l.stopped++; },
    };
    return l;
}
let helper = fakeLink();
let routeEngine = null;
setLiveEngineForTest(() => { routeEngine = fakeEngine(); return routeEngine.factory; });
setLiveHelperForTest((onEvent) => { helper.events = onEvent; return helper.link; });
try {
    await call('PUT', '/api/settings/labs_screen_teacher', { value: 'on' });
    addConnection({ kind: 'gemini', apiKey: 'AIzaFAKE-live-helper-gate-key', model: 'gemini-x' });

    let r = await call('GET', '/api/live');
    ok('on this computer, the helper is offered', r.status === 200 && r.json?.helper === true, r.text);
    r = await call('GET', '/api/live', undefined, { owner: false });
    ok('a caller without the owner proof is not told about it', r.status !== 200 || r.json?.helper !== true, r.status);

    r = await call('GET', '/api/live/windows', undefined, { owner: false });
    ok('the window list needs the owner proof', r.status === 401 || r.status === 403, r.status);
    r = await call('GET', '/api/live/windows', undefined, { headers: { 'x-forwarded-for': '203.0.113.9' } });
    ok('a request relayed by a proxy does not get it, proof or not', r.status === 401 || r.status === 403, r.status);
    ok('neither reached the helper', helper.asked.length === 0, JSON.stringify(helper.asked));
    // The helper starts on the first ask; a second ask while it starts waits for the same start.
    let readyNow = () => { };
    helper.isReady = false;
    helper.link.ready = new Promise(res => { readyNow = () => { helper.isReady = true; res({ v: 1 }); }; });
    const firstAsk = call('GET', '/api/live/windows');
    await until(() => helper.events !== null, 2000);
    const secondAsk = call('GET', '/api/live/windows');
    await wait(150);
    readyNow();
    r = await firstAsk;
    const r2 = await secondAsk;
    ok('the owner on this computer gets the windows and the pause key', r.status === 200 && r.json?.windows?.[0]?.app === 'Notepad' && r.json?.key === 'Ctrl+Alt+Shift+P', r.text);
    ok('an ask that comes while the helper starts waits for the same start', r2.status === 200 && r2.json?.windows?.length === 1, r2.text);
    const state0 = await call('GET', '/api/live');
    ok('neither the session\'s state nor the window list is kept by a cache on the way', r.headers.get('cache-control') === 'no-store' && state0.headers.get('cache-control') === 'no-store',
        `${r.headers.get('cache-control')} / ${state0.headers.get('cache-control')}`);

    const start = { helpLevel: 'stuck', window: '123', labels: { live: 'Watching' }, look: { theme: 'dark', accent: '#0369a1', dir: 'ltr' } };
    r = await call('POST', '/api/live/sessions', start, { owner: false });
    ok('a window session needs the owner proof', r.status === 401 || r.status === 403, r.status);
    r = await call('POST', '/api/live/sessions', start, { headers: { 'x-forwarded-for': '203.0.113.9' } });
    ok('and cannot come through a proxy', r.status === 401 || r.status === 403, r.status);
    ok('the helper was never asked to watch', !helper.asked.some(a => a.t === 'watch'));
    r = await call('POST', '/api/live/sessions', { ...start, window: '999' });
    ok('a window no longer open is refused, with nothing started', r.status === 409 && r.json?.reason === 'window-gone' && !routeEngine, r.text);
    r = await call('POST', '/api/live/sessions', { ...start, window: 'C:\\evil' });
    ok('a window that is not a handle is refused before the helper hears of it', r.status === 400 && !helper.asked.some(a => a.id === 'C:\\evil'), r.text);
    r = await call('POST', '/api/live/sessions', start);
    const id = r.json?.id;
    ok('the owner starts a session on a window', r.status === 200 && r.json?.mode === 'window' && r.json?.window?.app === 'Notepad', r.text);
    ok('the state names the pause key the helper holds, for the page to show', r.json?.window?.key === 'Ctrl+Alt+Shift+P', r.text);
    const watch = helper.asked.filter(a => a.t === 'watch').at(-1);
    ok('the helper watches the window with the page\'s words and look', watch?.id === '123' && watch.labels?.live === 'Watching' && watch.labels?.end === P.STRIP_LABELS.end && watch.look?.theme === 'dark' && watch.epoch === 0, JSON.stringify(watch));

    // Another device that may use the server (here one opened to the network on purpose) is not this
    // computer: it hears that a window session runs, and nothing of the window, and cannot drive it.
    process.env.AUTH_ALLOW_OPEN_REMOTE = '1';
    const away = { headers: { 'x-forwarded-for': '203.0.113.9' } };
    // Something worth hiding first: a note, a mark, and a password field with the focus.
    routeEngine.emit({ type: 'tool', id: 'n0', name: 'note', args: { text: 'Struggles with the export dialog.' } });
    routeEngine.emit({ type: 'tool', id: 'r0', name: 'ring', args: { box: { top: 1, left: 1, bottom: 50, right: 50 } } });
    await until(() => routeEngine.answers.find(a => a.id === 'r0'), 1000);
    helper.events({ t: 'held', on: true });
    r = await call('GET', '/api/live');
    const seenHere = r.json?.session;
    r = await call('GET', '/api/live', undefined, away);
    const seenAway = r.json?.session;
    ok('another device is told a window session runs, not the window, the notes, a password being typed or what happens in it',
        r.status === 200 && seenHere?.notes?.length === 1 && seenHere.held === true && seenHere.help?.marks >= 1
        && seenAway?.id === id && seenAway.state === seenHere.state && seenAway.mode === 'window' && seenAway.window === null && seenAway.notes?.length === 0
        && seenAway.held === false && seenAway.why === '' && seenAway.help?.marks === 0 && seenAway.help?.turns === 0 && seenAway.liveMs === 0 && seenAway.muted === false,
        `${JSON.stringify(seenHere)} / ${r.text}`);
    // Named fields only: a field the session gains later is not told by default.
    const toldAway = ['id', 'seq', 'state', 'epoch', 'helpLevel', 'mode', 'why', 'liveMs', 'link', 'help', 'notes', 'window', 'muted', 'held'].sort();
    ok('and only the fields named for it', JSON.stringify(Object.keys(seenAway ?? {}).sort()) === JSON.stringify(toldAway),
        JSON.stringify(Object.keys(seenAway ?? {}).sort()));
    helper.events({ t: 'held', on: false });
    // What happens in the window numbers new states here (the hold let go, each look at it); another
    // device's number moves only with what it is told, so it cannot count them.
    await call('GET', '/api/live');
    await call('GET', '/api/live');
    r = await call('GET', '/api/live', undefined, away);
    ok('another device\'s state number does not move with what it is not told', r.json?.session?.seq === seenAway?.seq, `${seenAway?.seq} → ${r.json?.session?.seq}`);
    await call('POST', `/api/live/sessions/${id}/help`, { level: seenHere?.helpLevel === 'coach' ? 'ask' : 'coach' });
    r = await call('GET', '/api/live', undefined, away);
    ok('…and moves when what it is told changes', r.json?.session?.seq > seenAway?.seq, `${seenAway?.seq} → ${r.json?.session?.seq}`);
    await call('POST', `/api/live/sessions/${id}/help`, { level: seenHere?.helpLevel });
    const fromAway = [];
    for (const [path, body, type] of [['resume', {}], ['pause', {}], ['mute', { on: true }], ['help', { level: 'coach' }], ['audio?e=0', Buffer.alloc(320), 'application/octet-stream'], ['window', { window: '123' }]]) {
        const a = await call('POST', `/api/live/sessions/${id}/${path}`, body, { ...away, ...(type ? { type } : {}) });
        fromAway.push(`${path} ${a.status} ${a.json?.reason ?? ''}`);
    }
    ok('nor resume, pause, mute, change the help, send sound or pick a window', fromAway.every(x => / 403 not-local$/.test(x)), fromAway.join(' | '));
    const stream = await fetch(`http://127.0.0.1:${port}/api/live/sessions/${id}/events`, { headers: { ...away.headers, 'x-terramentor-proof': proof() }, signal: AbortSignal.timeout(3000) }).catch(() => null);
    ok('nor hear what is said and seen', stream?.status === 403, stream?.status);
    try { await stream?.body?.cancel(); } catch { }
    r = await call('GET', '/api/live');
    ok('the session went on as it was', r.json?.session?.state === 'live' && r.json.session.muted === false && r.json.session.helpLevel === 'stuck', r.text);
    delete process.env.AUTH_ALLOW_OPEN_REMOTE;

    r = await call('POST', `/api/live/sessions/${id}/frame?e=0&n=1`, jpegHeader(160, 90), { type: 'image/jpeg' });
    ok('a page cannot send pictures into a window session', r.status === 409 && r.json?.reason === 'window-mode' && routeEngine.frames.length === 0, r.text);
    // First, with no picture sent yet, so the one-a-second gap cannot hide a picture taken in.
    // One pixel wider than it says, well inside the size limit: only the comparison with `w` refuses it.
    helper.events({ t: 'frame', epoch: 0, n: 1, w: 640, h: 400, jpeg: jpegHeader(641, 400).toString('base64') });
    ok('a picture whose JPEG is larger than it says is dropped', routeEngine.frames.length === 0);
    helper.events({ t: 'frame', epoch: 0, n: 2, w: 640, h: 400, jpeg: jpegHeader(640, 400).toString('base64') });
    ok('the helper\'s picture reaches the teacher', routeEngine.frames.length === 1);

    routeEngine.emit({ type: 'tool', id: 'r1', name: 'ring', args: { box: { top: 1, left: 1, bottom: 50, right: 50 } } });
    await until(() => routeEngine.answers.find(a => a.id === 'r1'), 1000);
    const marked = helper.asked.filter(a => a.t === 'mark').at(-1);
    ok('a mark goes to the helper with the picture it is on', marked?.mark?.kind === 'ring' && marked.n === 2, JSON.stringify(marked));
    ok('the teacher hears what it landed on', /Export/.test(JSON.stringify(routeEngine.answers.find(a => a.id === 'r1')?.response)));

    routeEngine.emit({ type: 'said', text: 'Try the menu.' });
    ok('captions reach the strip', helper.sent.some(s => s.t === 'caption' && s.text === 'Try the menu.'));
    helper.events({ t: 'press', what: 'pause', via: 'key' });
    r = await call('GET', '/api/live');
    ok('the pause key pauses the session', r.json?.session?.state === 'paused' && r.json.session.why === 'key', r.text);
    ok('and the helper hears the state', helper.sent.filter(s => s.t === 'state').at(-1)?.state === 'paused');
    helper.events({ t: 'press', what: 'resume', via: 'strip' });
    const watchesLive = helper.asked.filter(a => a.t === 'watch').length;
    r = await call('POST', `/api/live/sessions/${id}/window`, { window: '123' });
    ok('another window is not put in place of one still open', r.status === 409 && r.json?.reason === 'has-window' && helper.asked.filter(a => a.t === 'watch').length === watchesLive, r.text);
    helper.events({ t: 'target', state: 'gone' });
    r = await call('GET', '/api/live');
    ok('a window closed pauses it until another is picked', r.json?.session?.state === 'paused' && r.json.session.why === 'window-gone', r.text);
    r = await call('POST', `/api/live/sessions/${id}/window`, { window: '123' }, { owner: false });
    ok('picking another window needs the owner proof too', r.status === 401 || r.status === 403, r.status);
    helper.goneOnWatch = true;
    r = await call('POST', `/api/live/sessions/${id}/window`, { window: '123' });
    let still = await call('GET', '/api/live');
    ok('a window picked that closes before its pick is answered is not taken up', r.status === 409 && r.json?.reason === 'window-gone' && still.json?.session?.window === null && still.json.session.state === 'paused', `${r.text} ${still.text}`);
    helper.windows.push({ id: '456', title: 'Untitled - Paint', app: 'Paint', icon: null });
    r = await call('POST', `/api/live/sessions/${id}/window`, { window: '456' });
    ok('the owner picks another window and the session goes on', r.status === 200 && r.json?.state === 'live' && r.json?.window?.app === 'Paint', r.text);
    const rewatch = helper.asked.filter(a => a.t === 'watch').at(-1);
    ok('watched in the session\'s epoch', rewatch?.id === '456' && rewatch.epoch === r.json?.epoch, JSON.stringify(rewatch));

    r = await call('POST', `/api/live/sessions/${id}/mute`, { on: true });
    ok('the page can mute the microphone', r.status === 200 && r.json?.muted === true, r.text);
    r = await call('POST', `/api/live/sessions/${id}/mute`, {});
    const quoted = await call('POST', `/api/live/sessions/${id}/mute`, { on: 'false' });
    still = await call('GET', '/api/live');
    ok('a mute that says neither true nor false is refused and changes nothing', r.status === 400 && quoted.status === 400 && still.json?.session?.muted === true, `${r.status} ${quoted.status} ${still.text}`);

    helper.events({ t: 'exit', code: 1 });
    r = await call('GET', '/api/live');
    ok('a helper that goes ends the session', r.json?.session === null || r.json?.session?.state === 'ended', r.text);

    // A helper let go of (it did not start in time, or sat idle) may still be exiting while a newer
    // one runs a session: its news is not the newer one's.
    const firstHelper = helper.events;
    helper = fakeLink();
    r = await call('POST', '/api/live/sessions', start);
    const id2 = r.json?.id;
    const framesBefore = routeEngine.frames.length;
    firstHelper({ t: 'frame', epoch: 0, n: 9, w: 640, h: 400, jpeg: jpegHeader(640, 400).toString('base64') });
    firstHelper({ t: 'exit', code: 0 });
    r = await call('GET', '/api/live');
    ok('an older helper\'s exit and pictures do not reach the session a newer one runs', r.json?.session?.id === id2 && r.json.session.state === 'live' && routeEngine.frames.length === framesBefore, r.text);
    r = await call('POST', `/api/live/sessions/${id2}/end`, {});
    ok('the session\'s end takes the strip and the marks away', helper.sent.some(s => s.t === 'unwatch'), JSON.stringify(helper.sent.map(s => s.t)));

    // Two starts at once (two tabs): one runs, the other is refused before the helper hears of it,
    // so the helper never swaps the window under the one that runs.
    helper.alive = false;
    helper = fakeLink();
    let letFirstGo;
    helper.hold = new Promise(go => { letFirstGo = go; });
    const firstCall = call('POST', '/api/live/sessions', start);
    await until(() => helper.asked.some(a => a.t === 'watch'), 2000);
    // The first start now waits on the helper: the second is answered without waiting on it.
    const secondCall = call('POST', '/api/live/sessions', start);
    const secondAtOnce = await Promise.race([secondCall, wait(2000).then(() => null)]);
    letFirstGo();
    helper.hold = null;
    const [first, second] = [await firstCall, await secondCall];
    ok('two window starts at once: one runs, the other is told one is running', first.status === 200 && secondAtOnce !== null && second.status === 409 && second.json?.reason === 'busy', `${first.status} ${second.status} ${second.text}`);
    ok('and the helper watched one window, and was never told to stop', helper.asked.filter(a => a.t === 'watch').length === 1 && !helper.sent.some(s => s.t === 'unwatch'), JSON.stringify([...helper.asked.map(a => a.t), ...helper.sent.map(s => s.t)]));
    process.env.AUTH_ALLOW_OPEN_REMOTE = '1';
    r = await call('POST', `/api/live/sessions/${first.json?.id}/end`, {}, away);
    ok('another device may end a window session: ending only stops it', r.status === 200 && r.json?.state === 'ended' && r.json.window === null && helper.sent.some(s => s.t === 'unwatch'), r.text);
    delete process.env.AUTH_ALLOW_OPEN_REMOTE;

    // A watch the helper did not answer in time (it may still start watching later) leaves the
    // helper told to stop, not watching for no session.
    const unwatches = () => helper.sent.filter(s => s.t === 'unwatch').length;
    helper.watchFails = true;
    let stopsBefore = unwatches();
    r = await call('POST', '/api/live/sessions', start);
    ok('a start whose watch failed tells the helper to stop watching', r.status === 502 && r.json?.reason === 'helper' && unwatches() > stopsBefore, `${r.text} ${unwatches()}`);
    helper.watchFails = false;

    // The same for a window picked to go on with: the session still waits for one.
    r = await call('POST', '/api/live/sessions', start);
    const id5 = r.json?.id;
    helper.events({ t: 'target', state: 'gone' });
    helper.watchFails = true;
    stopsBefore = unwatches();
    r = await call('POST', `/api/live/sessions/${id5}/window`, { window: '123' });
    still = await call('GET', '/api/live');
    ok('a window picked whose watch failed tells the helper to stop watching, and the session still waits for one', r.status === 502 && unwatches() > stopsBefore && still.json?.session?.window === null, `${r.text} ${unwatches()} ${still.text}`);
    helper.watchFails = false;
    // A password field had the focus in that window before its watch failed: the hold went with the
    // watch, and neither it nor a late word from it holds back the window picked next.
    helper.heldThenFails = true;
    r = await call('POST', `/api/live/sessions/${id5}/window`, { window: '123' });
    helper.events({ t: 'held', on: true });
    still = await call('GET', '/api/live');
    ok('a hold told by a window whose pick failed, or told after it, holds nothing back', r.status === 502 && still.json?.session?.held === false, `${r.text} ${still.text}`);
    r = await call('POST', `/api/live/sessions/${id5}/window`, { window: '123' });
    ok('and the window picked next goes on unheld', r.status === 200 && r.json?.state === 'live' && r.json?.held === false, r.text);
    helper.events({ t: 'target', state: 'gone' });
    helper.heldOnWatch = true;
    r = await call('POST', `/api/live/sessions/${id5}/window`, { window: '123' });
    ok('a window picked while a password field in it has the focus goes on held', r.status === 200 && r.json?.state === 'live' && r.json?.held === true, r.text);
    await call('POST', `/api/live/sessions/${id5}/end`, {});

    // A window start while an ended session's pick still waits for the helper: what that pick's window
    // tells before its answer (here a password hold) is never taken for the new session's.
    r = await call('POST', '/api/live/sessions', start);
    const id6 = r.json?.id;
    helper.events({ t: 'target', state: 'gone' });
    let releasePick = () => { };
    helper.hold = new Promise(res => { releasePick = res; });
    helper.heldOnWatch = true;
    const watchesAsked = helper.asked.filter(a => a.t === 'watch').length;
    const pickWaiting = call('POST', `/api/live/sessions/${id6}/window`, { window: '123' });
    await until(() => helper.asked.filter(a => a.t === 'watch').length > watchesAsked, 2000);
    await call('POST', `/api/live/sessions/${id6}/end`, {});
    const startDuring = call('POST', '/api/live/sessions', start);
    await wait(150);
    helper.hold = null;
    releasePick();
    const startedDuring = await startDuring;
    await pickWaiting;
    if (startedDuring.json?.id) await call('POST', `/api/live/sessions/${startedDuring.json.id}/end`, {});
    ok('a window start while an ended session\'s pick still waits is refused, not given that window\'s hold',
        startedDuring.status === 409 && startedDuring.json?.reason === 'switching', startedDuring.text);
    r = await call('POST', '/api/live/sessions', start);
    ok('and once that pick is answered, a start goes on unheld', r.status === 200 && r.json?.held === false, r.text);
    await call('POST', `/api/live/sessions/${r.json?.id}/end`, {});

    // A watch whose answer was given up on may still start in the helper and tell a password hold before
    // its stop reaches it: that hold is never taken for the window watched next. Each case: the helper is
    // still busy (its check after the stop waits), the next watch is asked, the late hold is told, then
    // the helper catches up.
    const lateHold = async (failFirst, next) => {
        let checkGo = () => { }, nextGo = () => { };
        helper.listHold = new Promise(go => { checkGo = go; });
        helper.watchFails = true;
        const failed = await failFirst();
        helper.watchFails = false;
        helper.hold = new Promise(go => { nextGo = go; });
        const nextCall = next();
        await wait(150);
        helper.events({ t: 'held', on: true });
        checkGo();
        helper.listHold = null;
        await wait(50);
        nextGo();
        helper.hold = null;
        return [failed, await nextCall];
    };
    r = await call('POST', '/api/live/sessions', start);
    const id7 = r.json?.id;
    helper.events({ t: 'target', state: 'gone' });
    let [failedPick, nextPick] = await lateHold(() => call('POST', `/api/live/sessions/${id7}/window`, { window: '123' }), () => call('POST', `/api/live/sessions/${id7}/window`, { window: '123' }));
    ok('a hold told by a pick answered after its wait is not taken for the window picked next', failedPick.status === 502 && nextPick.status === 200 && nextPick.json?.held === false, `${failedPick.status} ${nextPick.text}`);
    helper.events({ t: 'target', state: 'gone' });
    [failedPick, nextPick] = await lateHold(async () => {
        const f = await call('POST', `/api/live/sessions/${id7}/window`, { window: '123' });
        await call('POST', `/api/live/sessions/${id7}/end`, {});
        return f;
    }, () => call('POST', '/api/live/sessions', start));
    ok('nor for a session started after the one whose pick it was ended', failedPick.status === 502 && nextPick.status === 200 && nextPick.json?.held === false, `${failedPick.status} ${nextPick.text}`);
    await call('POST', `/api/live/sessions/${nextPick.json?.id}/end`, {});
    const [failedStart, nextStart] = await lateHold(() => call('POST', '/api/live/sessions', start), () => call('POST', '/api/live/sessions', start));
    ok('nor for the start after a start whose watch was given up on', failedStart.status === 502 && nextStart.status === 200 && nextStart.json?.held === false, `${failedStart.status} ${nextStart.text}`);
    await call('POST', `/api/live/sessions/${nextStart.json?.id}/end`, {});
    // A helper that answers neither the watch nor the check after its stop is stuck: it is let go, and
    // the next start brings a new one. One that answers the check as failed has taken it: it stays.
    const stopsAt = helper.stopped;
    helper.watchFails = true;
    helper.listErrs = true;
    await call('POST', '/api/live/sessions', start);
    await wait(100);
    ok('a helper that answers the check after its stop as failed is kept', helper.stopped === stopsAt, helper.stopped);
    helper.listErrs = false;
    helper.listFails = true;
    await call('POST', '/api/live/sessions', start);
    await until(() => helper.stopped > stopsAt, 2000);
    ok('a helper that answers neither a watch nor the check after its stop is let go', helper.stopped > stopsAt, helper.stopped);
    // The next start brings a new one.
    helper = fakeLink();
    // A start that waited for that check while the helper was let go gets a new helper: the one let go
    // still says it is alive while it exits, and its watch would go nowhere.
    const stuck = helper;
    let checkGoes = () => { };
    stuck.watchFails = true;
    stuck.listHold = new Promise(go => { checkGoes = go; });
    stuck.listFails = true;
    const failedFirst = await call('POST', '/api/live/sessions', start);
    const waited = call('POST', '/api/live/sessions', start);
    await wait(150);
    helper = fakeLink();
    checkGoes();
    r = await waited;
    ok('a start that waited while the helper was let go is watched by a new one', failedFirst.status === 502 && r.status === 200 && stuck.stopped > 0 && helper.asked.some(a => a.t === 'watch'), `${failedFirst.status} ${r.text}`);
    await call('POST', `/api/live/sessions/${r.json?.id}/end`, {});
    // The window list asked while a helper let go still exits (no session on it) comes from a new one.
    const stuckAgain = helper;
    stuckAgain.watchFails = true;
    stuckAgain.listFails = true;
    const failedAgain = await call('POST', '/api/live/sessions', start);
    await until(() => stuckAgain.stopped > 0, 2000);
    helper = fakeLink();
    r = await call('GET', '/api/live/windows');
    ok('a window list asked while a helper let go still exits comes from a new one', failedAgain.status === 502 && stuckAgain.stopped > 0 && r.status === 200 && helper.asked.some(a => a.t === 'windows'), `${failedAgain.status} ${r.status} ${r.text}`);

    // A start that waited for that check while the helper exited gets a new helper too: a check answered
    // by the helper going away is not one given up on, and a watch sent to it would go nowhere.
    const exiting = helper;
    let exitGoes = () => { };
    exiting.watchFails = true;
    exiting.listHold = new Promise(go => { exitGoes = go; });
    exiting.listGone = true;
    const failedOnce = await call('POST', '/api/live/sessions', start);
    const waitedOnExit = call('POST', '/api/live/sessions', start);
    await wait(150);
    helper = fakeLink();
    exitGoes();
    r = await waitedOnExit;
    ok('a start that waited while the helper exited is watched by a new one', failedOnce.status === 502 && r.status === 200 && helper.asked.some(a => a.t === 'watch'), `${failedOnce.status} ${r.text}`);
    await call('POST', `/api/live/sessions/${r.json?.id}/end`, {});

    // A session that ends while the helper looks for another window: the helper stops again.
    r = await call('POST', '/api/live/sessions', start);
    const id4 = r.json?.id;
    helper.events({ t: 'target', state: 'gone' });
    const watchesBefore = helper.asked.filter(a => a.t === 'watch').length;
    let letPickGo;
    helper.hold = new Promise(go => { letPickGo = go; });
    const picking = call('POST', `/api/live/sessions/${id4}/window`, { window: '123' });
    await until(() => helper.asked.filter(a => a.t === 'watch').length > watchesBefore, 2000);
    await call('POST', `/api/live/sessions/${id4}/end`, {});
    stopsBefore = unwatches();
    letPickGo();
    helper.hold = null;
    r = await picking;
    ok('a session ended while another window was being found leaves the helper stopped', r.status === 404 && unwatches() > stopsBefore, `${r.status} ${unwatches()} ${stopsBefore}`);
    // The same, with a session through the browser started meanwhile: it watches nothing, so the late watch stops.
    r = await call('POST', '/api/live/sessions', start);
    const id8 = r.json?.id;
    helper.events({ t: 'target', state: 'gone' });
    const watchesAt = helper.asked.filter(a => a.t === 'watch').length;
    let lateGoes;
    helper.hold = new Promise(go => { lateGoes = go; });
    const latePick = call('POST', `/api/live/sessions/${id8}/window`, { window: '123' });
    await until(() => helper.asked.filter(a => a.t === 'watch').length > watchesAt, 2000);
    await call('POST', `/api/live/sessions/${id8}/end`, {});
    const browserSession = await call('POST', '/api/live/sessions', { helpLevel: 'stuck' });
    stopsBefore = unwatches();
    lateGoes();
    helper.hold = null;
    r = await latePick;
    ok('and also when a session through the browser started meanwhile', browserSession.json?.mode === 'page' && r.status === 404 && unwatches() > stopsBefore, `${browserSession.text} ${r.status} ${unwatches()} ${stopsBefore}`);
    await call('POST', `/api/live/sessions/${browserSession.json?.id}/end`, {});

    // The window closes just as the helper starts watching it: the session starts paused for another.
    helper.goneOnWatch = true;
    r = await call('POST', '/api/live/sessions', start);
    ok('a window that closes as it is first watched leaves the session paused for another', r.status === 200 && r.json?.state === 'paused' && r.json.why === 'window-gone', r.text);
    await call('POST', `/api/live/sessions/${r.json?.id}/end`, {});

    // A password field has the focus as the window is first watched: the session is held from its start.
    helper.heldOnWatch = true;
    r = await call('POST', '/api/live/sessions', start);
    ok('a password field with the focus as the window is first watched holds the session from its start', r.status === 200 && r.json?.held === true, r.text);
    await call('POST', `/api/live/sessions/${r.json?.id}/end`, {});

    // A desktop app whose helper cannot be had (none in the package, and none could be built): the page
    // is told so and offers sharing through the browser; the helper is tried again later.
    setLiveHelperForTest(() => { throw Object.assign(new Error('no helper'), { kind: 'no-helper' }); });
    r = await call('GET', '/api/live/windows');
    still = await call('GET', '/api/live');
    ok('a helper that cannot be had is said so, and the page is offered the browser instead', r.status === 409 && r.json?.reason === 'no-helper' && still.json?.helper === false, `${r.text} ${still.text}`);
    setLiveHelperForTest((onEvent) => { helper.events = onEvent; return helper.link; });

    r = await call('POST', '/api/live/sessions', { helpLevel: 'stuck' });
    const id3 = r.json?.id;
    ok('a session with no window is the page\'s, as before', r.status === 200 && r.json?.mode === 'page', r.text);
    r = await call('POST', `/api/live/sessions/${id3}/frame?e=0&n=1`, jpegHeader(160, 90), { type: 'image/jpeg' });
    ok('and takes the page\'s pictures', r.status === 204, r.text);
    await call('POST', `/api/live/sessions/${id3}/end`, {});

    delete process.env.TERRAMENTOR_DESKTOP;
    r = await call('GET', '/api/live');
    ok('outside the desktop app there is no helper', r.json?.helper === false, r.text);
    process.env.TERRAMENTOR_DESKTOP = '1';
} finally {
    delete process.env.AUTH_ALLOW_OPEN_REMOTE;
    setLiveEngineForTest(null);
    setLiveHelperForTest(null);
    server.close();
}
{
    // A checkout whose helper does not build: each try holds the server for seconds, so it is not
    // tried on every request, only again once its source changes or a minute has gone (the old
    // program may have been locked while it quit).
    const { helperExe } = await import('../server/live/helperBuild.js');
    const dir = join(scratch, 'build-cache');
    mkdirSync(dir, { recursive: true });
    const source = join(dir, 'Broken.cs');
    writeFileSync(source, 'class {');
    let tries = 0, clock = 1_000_000;
    const opts = { shipped: join(dir, 'none.exe'), source, built: join(dir, 'out', 'Helper.exe'), compile: () => { tries++; return { ok: false, log: 'error CS1001' }; }, now: () => clock };
    const errors = console.error;
    console.error = () => { };
    try {
        const once = helperExe(opts);
        clock += 59_000;
        const twice = helperExe(opts);
        ok('a helper that does not build is tried once, not on every request', once === null && twice === null && tries === 1, tries);
        const sourceAt = statSync(source).mtime;
        utimesSync(source, sourceAt, new Date(sourceAt.getTime() + 5000));
        helperExe(opts);
        ok('and again once its source changes', tries === 2, tries);
        helperExe(opts);
        clock += 61_000;
        helperExe(opts);
        ok('or once a minute has gone', tries === 3, tries);
    } finally { console.error = errors; }
}

// ---------------------------------------------------------------------------
section('5. the real helper on this computer');
const { compileCSharp, helperSupported, HELPER_SOURCE } = await import('../server/live/helperBuild.js');
const support = helperSupported();
if (!support.ok) {
    console.log(`  skip  ${support.why}`);
} else {
    const out = join(scratch, 'bin');
    mkdirSync(out, { recursive: true });
    const exe = join(out, 'TerramentorLiveHelper.exe');
    const fixtureExe = join(out, 'LiveHelperTarget.exe');
    const built = compileCSharp(HELPER_SOURCE, exe, { winexe: true });
    ok('the helper compiles with the compiler Windows ships', built.ok, built.log);
    const builtFixture = compileCSharp(join(ROOT, 'tools/fixtures/live-helper/LiveHelperTarget.cs'), fixtureExe, { winexe: false });
    ok('so does the test window', builtFixture.ok, builtFixture.log);
    if (built.ok && builtFixture.ok) await realHelper(exe, fixtureExe);
}

async function realHelper(exe, fixtureExe) {
    // The test window: a console program that opens a window off every screen and takes commands.
    const target = spawn(fixtureExe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const fixOut = [];
    let fixBuf = '';
    target.stdout.on('data', (d) => { fixBuf += d; let i; while ((i = fixBuf.indexOf('\n')) >= 0) { fixOut.push(fixBuf.slice(0, i).trim()); fixBuf = fixBuf.slice(i + 1); } });
    const fixture = (cmd) => target.stdin.write(`${cmd}\n`);
    const fixtureSays = async (prefix, ms = 5000) => { const n = fixOut.length; return until(() => fixOut.slice(n).find(l => l.startsWith(prefix)) || fixOut.find(l => l.startsWith(prefix)), ms); };
    const info = await fixtureSays('window ', 8000);
    ok('the test window opens off every screen', !!info, fixOut.join('|'));
    if (!info) { target.kill(); return; }
    // window <hwnd> <pid> ext <l> <t> <r> <b> button <l> <t> <r> <b>
    const f = info.split(' ');
    const hwnd = f[1];
    const ext = { l: +f[4], t: +f[5], r: +f[6], b: +f[7] };
    const btn = { l: +f[9], t: +f[10], r: +f[11], b: +f[12] };

    const snaps = join(scratch, 'snaps');
    mkdirSync(snaps, { recursive: true });
    const events = [], logs = [];
    let helperChild = null;
    const link = connectHelper({ exe, args: ['--test-snapshots', snaps], spawn: (...a) => (helperChild = spawn(...a)), onEvent: (e) => events.push(e), log: (s) => logs.push(s) });
    const helperPid = link.pid;
    try {
        const ready = await Promise.race([link.ready, wait(10_000).then(() => null)]);
        ok('the helper starts and says it is ready', ready?.v === 1, logs.join('|'));
        if (!ready) return;

        let r = await link.request('mark', { mark: { kind: 'point', at: { x: 500, y: 500 }, id: 'm0', seconds: 10, why: '' }, n: 1 }, 3000).catch(e => e);
        ok('a mark before any window is watched is not shown', r?.shown === false, JSON.stringify(r));
        link.writeRawForTest('{"t":"exec","cmd":"calc"}\n');
        link.writeRawForTest('this is not json\n');
        link.writeRawForTest(`{"t":"caption","text":"${'x'.repeat(70 * 1024)}"}\n`);
        r = await link.request('windows', {}, 5000).catch(e => e);
        ok('it survives a kind it does not take, a line that is not JSON and one too long', Array.isArray(r?.list), String(r));
        const mine = r?.list?.find(w => w.id === hwnd);
        ok('it lists the test window by its handle, title and program', mine?.title === 'Live helper target' && mine.app.length > 0, JSON.stringify(r?.list?.slice(0, 3)));
        ok('it lists no window of its own', !r?.list?.some(w => /screen teacher/i.test(w.title)));

        // The next handle may be another program's real window: take the first the helper did not list.
        const listed = new Set(r?.list?.map(w => w.id));
        let unlisted = Number(hwnd) + 2;
        while (listed.has(String(unlisted))) unlisted += 2;
        r = await link.request('watch', { id: String(unlisted), epoch: 0, labels: P.STRIP_LABELS, look: P.readLook({}) }, 8000).catch(e => e);
        ok('a window it did not list is refused', r?.ok === false, JSON.stringify(r));
        r = await link.request('watch', { id: hwnd, epoch: 0, labels: P.STRIP_LABELS, look: P.readLook({ theme: 'light' }) }, 8000).catch(e => e);
        ok('it watches the window it listed', r?.ok === true && r.title === 'Live helper target', JSON.stringify(r));
        ok('and holds the pause key, or says it could not', r?.key === 'Ctrl+Alt+Shift+P' || r?.key === null, JSON.stringify(r));
        link.send('state', { state: 'live', epoch: 0, link: true, muted: false });

        const frame0 = await until(() => events.find(e => e.t === 'frame'), 6000);
        ok('a picture of the window arrives in the epoch it was told', frame0?.epoch === 0 && frame0.n >= 1, JSON.stringify(frame0 && { ...frame0, jpeg: frame0.jpeg.length }));
        const { loadImage, createCanvas } = await import('@napi-rs/canvas');
        const pixelsOf = async (bytes) => {
            const img = await loadImage(bytes);
            const c = createCanvas(img.width, img.height); const g = c.getContext('2d'); g.drawImage(img, 0, 0);
            return g.getImageData(0, 0, img.width, img.height).data;
        };
        if (frame0) {
            const bytes = Buffer.from(frame0.jpeg, 'base64');
            const size = jpegSize(bytes);
            const w = ext.r - ext.l, h = ext.b - ext.t;
            ok('the size of the window as it is drawn', size && Math.abs(size.width - w) <= 2 && Math.abs(size.height - h) <= 2 && size.width === frame0.w, `${JSON.stringify(size)} vs ${w}x${h}`);
            // The test window's ticker is a 400 x 200 panel of rgb(30, 64, 175): a blank or colour-swapped
            // picture has none of it.
            const d = await pixelsOf(bytes);
            let panel = 0;
            for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 30) < 24 && Math.abs(d[i + 1] - 64) < 24 && Math.abs(d[i + 2] - 175) < 24) panel++;
            ok('the picture shows what the window shows, in its own colours', panel > 40_000, `${panel} pixels of the blue panel`);
        }
        const k = (v, a, b) => Math.round((v - a) * 1000 / (b - a));
        const ringBox = { left: k(btn.l - 6, ext.l, ext.r), top: k(btn.t - 6, ext.t, ext.b), right: k(btn.r + 6, ext.l, ext.r), bottom: k(btn.b + 6, ext.t, ext.b) };
        r = await link.request('mark', { mark: { kind: 'ring', box: ringBox, id: 'm1', seconds: 30, why: 'Export' }, n: frame0?.n ?? 1 }, 3000).catch(e => e);
        ok('a ring round the button is drawn', r?.shown === true, JSON.stringify(r));
        // A slow computer (a busy test runner) can run out of the lookup's time, more than once in a row
        // (windows-latest did), and the mark is then drawn where it was put. It is asked again only after
        // an answer that ran out of time, for at most 20 s: a lookup that answers in time with no control,
        // or with the wrong one, fails at once, and one that never answers in time fails at the end.
        const timeouts = () => logs.filter(l => l.includes('ui automation gave no answer')).length;
        let ringOn = r;
        let seen = 0;
        // The helper's note comes over another pipe than its answer, so it may land a moment later.
        for (const from = Date.now(); !ringOn?.element && Date.now() - from < 20_000 && await until(() => timeouts() > seen, 500);) {
            seen = timeouts();
            console.log(`  note  lookup ${seen} ran out of time on this computer; asked again`);
            await wait(500);
            ringOn = await link.request('mark', { mark: { kind: 'ring', box: ringBox, id: 'm1', seconds: 30, why: 'Export' }, n: frame0?.n ?? 1 }, 3000).catch(e => e);
        }
        ok('on the button, found by name and role', ringOn?.element?.role === 'button' && ringOn.element.name === 'Export', `${JSON.stringify(ringOn?.element)} / ${logs.join('|')}`);
        r = await link.request('mark', { mark: { kind: 'arrow', from: { x: 900, y: 900 }, to: { x: 600, y: 600 }, id: 'm2', seconds: 30, why: '' }, n: frame0?.n ?? 1 }, 3000).catch(e => e);
        ok('an arrow is drawn where it was put, on no control', r?.shown === true && !r.element, JSON.stringify(r));
        // A place found in the picture is kept: a control takes it over only when it fits it.
        const markHere = (mark) => link.request('mark', { mark: { seconds: 30, why: '', ...mark }, n: frame0?.n ?? 1 }, 3000).catch(e => e);
        const wide = { left: Math.max(0, ringBox.left - 60), top: ringBox.top, right: ringBox.right + 60, bottom: Math.min(1000, ringBox.bottom + 40) };
        r = await markHere({ kind: 'ring', box: wide, id: 'x1', exact: true });
        ok('a ring round something larger than the button it lies on stays where it was found', r?.shown === true && !r.element, JSON.stringify(r));
        const away = { left: 5, top: 900, right: 60, bottom: 960 };
        r = await markHere({ kind: 'ring', box: away, id: 'x2', exact: true, element: { role: 'button', name: 'Export' } });
        ok('...and one found elsewhere does not jump to a control of the name the teacher gave', r?.shown === true && r.element?.name !== 'Export', JSON.stringify(r));
        link.send('clear', { id: null });
        const overlayInk = async () => { await wait(300); const d = await pixelsOf(readFileSync(join(snaps, 'overlay.png'))); let ink = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200 && d[i] > 200 && d[i + 1] < 90 && d[i + 2] > 100) ink++; return ink; };
        // (With no mark left the marks window is not painted again: its last picture stays.)
        const before = await overlayInk();
        r = await markHere({ kind: 'sketch', strokes: [[300, 300, 500, 200, 700, 300, 500, 700, 300, 300], [500, 200, 500, 700]], id: 'x3', why: 'a kite' });
        // (The helper answers before it writes the picture.)
        let drawnInk = before;
        await until(async () => (drawnInk = await overlayInk()) !== before, 5000);
        ok('a sketch is drawn, line by line', r?.shown === true && !r.element && drawnInk > 1000 && drawnInk !== before, `${JSON.stringify(r)} ${before} ${drawnInk}`);
        if (process.env.KEEP_SKETCH) writeFileSync(process.env.KEEP_SKETCH, readFileSync(join(snaps, 'overlay.png')));
        r = await markHere({ kind: 'sketch', strokes: [[300], 'x', [1, 'two', 3, 4]], id: 'x4', why: '' });
        ok('one with no line in it is not', r?.shown === false && r.why?.length <= 40, JSON.stringify(r));
        link.send('clear', { id: null });
        // The two the checks below look at, again.
        await markHere({ kind: 'ring', box: ringBox, id: 'm1', why: 'Export' });
        await markHere({ kind: 'arrow', from: { x: 900, y: 900 }, to: { x: 600, y: 600 }, id: 'm2' });

        const geo = await until(() => { try { const g = JSON.parse(readFileSync(join(snaps, 'geometry.json'), 'utf8')); return g.marks?.length >= 2 ? g : null; } catch { return null; } }, 3000);
        ok('the marks window covers the watched window', geo && geo.overlay.x <= ext.l && geo.overlay.y <= ext.t && geo.overlay.x + geo.overlay.w >= ext.r && geo.overlay.y + geo.overlay.h >= ext.b, JSON.stringify(geo?.overlay));
        const inkOf = async (file) => {
            const d = await pixelsOf(readFileSync(file));
            let ink = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200 && d[i] > 200 && d[i + 1] < 90 && d[i + 2] > 100) ink++;
            return ink;
        };
        ok('the marks are drawn in the teacher\'s ink', existsSync(join(snaps, 'overlay.png')) && await inkOf(join(snaps, 'overlay.png')) > 200);
        const stripLive = existsSync(join(snaps, 'strip.png')) ? readFileSync(join(snaps, 'strip.png')) : null;
        ok('the strip is drawn', !!stripLive);
        ok('the strip sits off every screen with its window, never over what is on the display', geo && (geo.strip.x >= ext.l - 2000) && geo.onScreen === false, JSON.stringify(geo?.strip));

        const probe = (cmd) => { fixOut.length = 0; fixture(cmd); };
        probe(`affinity ${geo?.overlayHwnd}`);
        ok('the marks window is left out of every capture', (await fixtureSays('affinity '))?.endsWith(' 17'), `${fixOut.join('|')} / ${logs.join('|')}`);
        probe(`affinity ${geo?.stripHwnd}`);
        ok('so is the strip', (await fixtureSays('affinity '))?.endsWith(' 17'), fixOut.join('|'));
        probe(`exstyle ${geo?.overlayHwnd}`);
        const ox = Number((await fixtureSays('exstyle '))?.split(' ')[2]);
        ok('clicks go through the marks window, and it never takes the focus or a taskbar button', (ox & 0x80000) && (ox & 0x20) && (ox & 0x8000000) && (ox & 0x80), ox.toString(16));
        probe(`exstyle ${geo?.stripHwnd}`);
        const sx = Number((await fixtureSays('exstyle '))?.split(' ')[2]);
        ok('the strip never takes the focus or a taskbar button', (sx & 0x8000000) && (sx & 0x80) && !(sx & 0x20), sx.toString(16));

        // A screen reader presses Pause on the strip: the helper stops pictures at once and tells the server.
        const beforeTick = events.filter(e => e.t === 'frame').length;
        fixture('tick on');
        // The helper looks twice a second at most.
        const flowing = await until(() => events.filter(e => e.t === 'frame').length >= beforeTick + 2, 4000);
        ok('while the window changes, its pictures keep coming', !!flowing, `${beforeTick} -> ${events.filter(e => e.t === 'frame').length}`);
        probe(`invoke ${geo?.stripHwnd} ${P.STRIP_LABELS.pause}`);
        const invoked = await fixtureSays('invoke ', 5000);
        ok('the strip\'s Pause answers a screen reader\'s press', invoked === 'invoke ok', invoked);
        const pressed = await until(() => events.find(e => e.t === 'press' && e.via === 'strip'), 3000);
        ok('and the server hears it was pressed on the strip', pressed?.what === 'pause', JSON.stringify(pressed));
        // In the order the helper wrote them: no picture after the press, though the server has not answered.
        const pressedAt = events.indexOf(pressed);
        await wait(1500);
        const late = events.slice(pressedAt + 1).filter(e => e.t === 'frame').length;
        ok('pictures stop at once: none follows the press, before the server answers', pressedAt >= 0 && late === 0, `${late} after the press`);

        link.send('state', { state: 'paused', epoch: 1, link: false, muted: false });
        // (A busy computer paints it later; a picture still being written is read again.)
        const stripPaused = stripLive && await until(() => { try { const p = readFileSync(join(snaps, 'strip.png')); return p.length && !p.equals(stripLive); } catch { return false; } }, 5000);
        ok('the strip shows the pause', !!stripPaused);
        // Marks hide while paused: one asked for now would be answered as shown with nothing to see.
        r = await link.request('mark', { mark: { kind: 'ring', box: ringBox, id: 'm3', seconds: 30, why: 'Export' }, n: frame0?.n ?? 1 }, 3000).catch(e => e);
        ok('a mark asked for while paused is not shown, and says why', r?.shown === false && /paused/.test(r.why ?? ''), JSON.stringify(r));
        link.send('state', { state: 'live', epoch: 1, link: true, muted: false });
        fixture('tick off');
        const whole = await until(() => events.find(e => e.t === 'frame' && e.epoch === 1), 3000);
        ok('on resume the window goes whole, in the new epoch, changed or not', !!whole);

        probe(`hotkey ${geo?.keyHwnd}`);
        const viaKey = await until(() => events.find(e => e.t === 'press' && e.via === 'key'), 3000);
        ok('the pause key pauses', viaKey?.what === 'pause', JSON.stringify(viaKey));
        link.send('state', { state: 'live', epoch: 2, link: true, muted: false });
        const atTwo = await until(() => events.find(e => e.t === 'frame' && e.epoch === 2), 3000);

        // A ring still being looked up when a pause comes is not drawn after it, even once live again.
        const across = link.request('mark', { mark: { kind: 'ring', box: ringBox, id: 'm4', seconds: 30, why: 'Export' }, n: atTwo?.n ?? 1 }, 3000).catch(e => e);
        link.send('state', { state: 'paused', epoch: 3, link: true, muted: false });
        link.send('state', { state: 'live', epoch: 3, link: true, muted: false });
        r = await across;
        ok('a ring looked up across a pause and resume is not drawn after it, and says why', r?.shown === false && /paused/.test(r.why ?? ''), JSON.stringify(r));
        await until(() => events.find(e => e.t === 'frame' && e.epoch === 3), 3000);
        // The same for one still being looked up when every mark is cleared.
        const acrossClear = link.request('mark', { mark: { kind: 'ring', box: ringBox, id: 'm5', seconds: 30, why: 'Export' }, n: events.filter(e => e.t === 'frame').at(-1)?.n ?? 1 }, 3000).catch(e => e);
        link.send('clear', {});
        r = await acrossClear;
        ok('a ring looked up while every mark is cleared is not drawn after it, and says why', r?.shown === false && /cleared/.test(r.why ?? ''), JSON.stringify(r));
        // The same for one still being looked up when the window is minimised or hidden, even when
        // Windows tells the helper only once the window is back: the program stalls (its lookup waits on
        // it) and says it was minimised, or hidden, while it is not.
        for (const [how, id] of [['minimise', 'm6'], ['hide', 'm7']]) {
            fixOut.length = 0;
            fixture('stall 1200');
            await fixtureSays('stalled', 3000);
            const acrossHide = link.request('mark', { mark: { kind: 'ring', box: ringBox, id, seconds: 30, why: 'Export' }, n: events.filter(e => e.t === 'frame').at(-1)?.n ?? 1 }, 3000).catch(e => e);
            // The helper takes its lines in order: once it lists the windows, the mark's lookup has begun.
            await link.request('windows', {}, 3000).catch(() => null);
            fixture(`notify ${how}`);
            r = await acrossHide;
            ok(`a ring looked up while the window is ${how === 'hide' ? 'hidden' : 'minimised'}, heard of once it is back, is not drawn`, r?.shown === false && /hidden/.test(r.why ?? ''), JSON.stringify(r));
            await fixtureSays('unstalled', 3000);
        }
        // A short mark whose lookup takes longer than its time (the program stalls) still shows for all of
        // it, counted from when it is drawn, and then goes.
        fixOut.length = 0;
        fixture('stall 1400');
        await fixtureSays('stalled', 3000);
        const shortRing = link.request('mark', { mark: { kind: 'ring', box: ringBox, id: 'm8', seconds: 1, why: 'Export' }, n: events.filter(e => e.t === 'frame').at(-1)?.n ?? 1 }, 3000).catch(e => e);
        r = await shortRing;
        await wait(500);
        const markIds = () => { try { return JSON.parse(readFileSync(join(snaps, 'geometry.json'), 'utf8')).marks?.map(m => m.id) ?? []; } catch { return null; } };
        const shortAfter = markIds();
        const shortGone = await until(() => { const ids = markIds(); return ids && !ids.includes('m8') ? ids : null; }, 3000);
        ok('a one-second mark whose lookup took longer shows for its second from when it is drawn, then goes', r?.shown === true && !!shortAfter?.includes('m8') && !!shortGone, `${JSON.stringify(r)} ${JSON.stringify(shortAfter)}`);
        await fixtureSays('unstalled', 3000);

        fixture('focus password');
        const held = await until(() => events.find(e => e.t === 'held' && e.on === true), 3000);
        ok('a password field with the focus holds the pictures', !!held);
        fixture('tick on');
        await wait(300);
        const atHold = events.filter(e => e.t === 'frame').length;
        await wait(1200);
        ok('no picture goes while it is held', events.filter(e => e.t === 'frame').length === atHold);
        fixture('focus button');
        const freed = await until(() => events.find(e => e.t === 'held' && e.on === false), 4000);
        ok('the focus moved off it lets go, a moment later', !!freed);
        ok('and pictures go again', !!await until(() => events.filter(e => e.t === 'frame').length > atHold, 3000));
        fixture('tick off');

        // Each check looks only at the pictures sent after its pop-up opened.
        const framesFrom = n => events.filter(e => e.t === 'frame').slice(n);
        const w0 = events.filter(e => e.t === 'frame').at(-1)?.w ?? 0;
        const beforePopup = events.filter(e => e.t === 'frame').length;
        fixture('popup on');
        const wider = await until(() => framesFrom(beforePopup).find(e => e.w > w0 + 50), 4000);
        ok('a pop-up of the window is pictured with it', !!wider, `${w0} -> ${events.filter(e => e.t === 'frame').at(-1)?.w}`);
        fixture('popup off');

        // A dialog of the program that names no owner (a message box given no window) is one Alt+Tab
        // lists, and still the program's own: pictured with the window, under it.
        const h0 = events.filter(e => e.t === 'frame').at(-1)?.h ?? 0;
        const beforeDialog = events.filter(e => e.t === 'frame').length;
        fixture('dialog on');
        const dialogShown = await fixtureSays('dialog ', 3000);
        const taller = await until(() => framesFrom(beforeDialog).find(e => e.h > h0 + 100), 4000);
        ok('a dialog of the program with no owner is pictured with it too', !!dialogShown && dialogShown !== 'dialog 0' && !!taller,
            `${dialogShown}; ${h0} -> ${events.filter(e => e.t === 'frame').at(-1)?.h}`);
        fixture('dialog off');
        await until(() => events.filter(e => e.t === 'frame').at(-1)?.h <= h0 + 2, 3000);

        // Windows of the same program that are not its pop-ups stay out: the shell's (File Explorer's
        // windows share the taskbar's and the desktop's process), an unowned pop-up of another thread,
        // another window the learner could have picked, and one the window owns that the learner could
        // have picked, with a pop-up of that one's.
        fixture('stray on');
        const straysHere = await fixtureSays('stray shell ', 3000);
        const strayOwned = await fixtureSays('stray owned ', 3000);
        const strayThere = await fixtureSays('stray thread shown', 3000);
        fixture('tick on');
        await wait(600);
        const fromStray = events.filter(e => e.t === 'frame').length;
        await until(() => events.filter(e => e.t === 'frame').length >= fromStray + 3, 4000);
        const strayFrames = events.filter(e => e.t === 'frame').slice(fromStray);
        ok('the taskbar\'s class, another thread\'s pop-up, other windows of the program and their pop-ups stay out of the picture',
            straysHere === 'stray shell 1 pickable 1' && strayOwned === 'stray owned 1 its dialog 1' && !!strayThere
            && strayFrames.length >= 3 && strayFrames.every(e => e.w <= w0 + 2),
            `${straysHere} | ${strayOwned} | ${strayThere} | ${w0}: ${strayFrames.map(e => e.w).join(',')}`);
        // Pictures after the first reuse the pixel buffers: still the window as it shows.
        const later = strayFrames.at(-1);
        let colour = 0;
        if (later) {
            const d = await pixelsOf(Buffer.from(later.jpeg, 'base64'));
            for (let i = 0; i < d.length; i += 4) {
                const blue = Math.abs(d[i] - 30) < 24 && Math.abs(d[i + 1] - 64) < 24 && Math.abs(d[i + 2] - 175) < 24;
                const orange = Math.abs(d[i] - 234) < 24 && Math.abs(d[i + 1] - 88) < 24 && Math.abs(d[i + 2] - 12) < 24;
                if (blue || orange) colour++;
            }
        }
        ok('a later picture still shows the window in its own colours', colour > 40_000, `${colour} pixels of the panel`);
        fixture('tick off');
        fixture('stray off');

        probe(`invoke ${geo?.stripHwnd} ${P.STRIP_LABELS.end}`);
        await fixtureSays('invoke ', 5000);
        const ended = await until(() => events.find(e => e.t === 'press' && e.what === 'stop'), 3000);
        ok('the strip\'s End asks the server to stop the session', ended?.via === 'strip', JSON.stringify(events.filter(e => e.t === 'press')));

        probe('foreground');
        const fg = (await fixtureSays('foreground '))?.split(' ');
        ok('nothing the test opened took the focus of the desktop', fg && fg[2] !== f[2] && fg[2] !== String(helperPid), fg?.join(' '));

        if (helperPid) {
            const ns = spawnSync('netstat', ['-ano'], { encoding: 'utf8', windowsHide: true });
            const net = ns.stdout || '';
            ok('netstat lists the endpoints', !ns.error && ns.status === 0 && /TCP/.test(net), `${ns.error?.message ?? ''} status ${ns.status}`);
            const endpoints = net.split('\n').filter(l => l.trim().split(/\s+/).at(-1) === String(helperPid));
            ok('the helper opens no network endpoint', endpoints.length === 0, endpoints.join('|'));
        }

        fixture('close');
        const gone = await until(() => events.find(e => e.t === 'target' && e.state === 'gone'), 4000);
        ok('a closed window is reported gone', !!gone);
        ok('the helper\'s log names no window and no words on it', !logs.some(l => /Live helper target|Export/.test(l)), logs.join('|'));

        // As when the server goes away: its input closes, nothing else is said and nothing is killed.
        helperChild?.stdin.end();
        const exited = await until(() => events.find(e => e.t === 'exit'), 5000);
        ok('the helper exits on its own, cleanly, once the server\'s side of its input closes', exited?.code === 0, JSON.stringify(exited));
    } finally {
        try { link.stop(); } catch { }
        try { if (helperChild && helperChild.exitCode === null) helperChild.kill(); } catch { }
        try { target.kill(); } catch { }
    }
}

try { rmSync(scratch, { recursive: true, force: true }); } catch { }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
