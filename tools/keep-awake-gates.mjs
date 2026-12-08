// tools/keep-awake-gates.mjs — the computer stays awake while a course is built.
//
// Run:  node tools/keep-awake-gates.mjs
//
// A course is built by the server in the background, and a laptop that goes to
// sleep halfway pauses it. While a creation run holds a model slot the desktop
// app asks the system not to sleep on its own (the screen may still turn off),
// and gives that back when the last run ends (server/keepAwake.js).
//
// The command per system, the hold count against a stand-in spawn and a
// stand-in clock (one helper for any number of runs, gone a moment after the
// last), queued courses handing the helper over without a gap, a run gone quiet
// giving its hold back, a helper that cannot start, a server that is not the
// desktop app, and the creation route's use of it. On Windows the real helper
// is started too: it must report that the system call succeeded, and end by
// itself once its input closes, which is what happens when the server dies.

import { mkdtempSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
// Section 5b reads the AI timeouts, whose modules open the database: a scratch
// library, set before anything imports it.
const scratch = mkdtempSync(join(tmpdir(), 'keep-awake-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
const keepAwakeModule = await import('../server/keepAwake.js');
const { awakeCommand, createAwakeHold, WINDOWS_SCRIPT } = keepAwakeModule;
const GRACE = keepAwakeModule.STOP_GRACE_MS;
if (!Number.isFinite(GRACE)) throw new Error('server/keepAwake.js exports no STOP_GRACE_MS');
const { createSlotGate } = await import('../server/creationSlots.js');

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
    if (ok) { passed += 1; console.log(`  ok  ${name}`); }
    else { failed += 1; console.log(`  FAIL ${name}${detail ? `: ${detail}` : ''}`); }
}

// --- 1. The command per system ----------------------------------------------
console.log('\n1. The command per system');
{
    const win = awakeCommand('win32', 4242, { SystemRoot: 'C:\\Windows' });
    check('Windows runs PowerShell by its full path, not whatever PATH finds',
        win?.cmd === 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', win?.cmd);
    const at = win?.args.indexOf('-EncodedCommand') ?? -1;
    const script = at >= 0 ? Buffer.from(win.args[at + 1], 'base64').toString('utf16le') : '';
    check('the script goes encoded, so no quoting can change it', script === WINDOWS_SCRIPT);
    check('it asks for the system to stay awake, the screen free to turn off (ES_CONTINUOUS | ES_SYSTEM_REQUIRED)',
        /SetThreadExecutionState\(\[UInt32\]2147483649\)/.test(script), script);
    check('it compiles nothing (Add-Type needs a C# compiler that fails on some profile paths)', !/Add-Type/i.test(script));
    check('it waits on its input, so it ends with the server', /ReadToEnd\(\)/.test(script));
    check('no profile, no prompt', win.args.includes('-NoProfile') && win.args.includes('-NonInteractive'));

    const mac = awakeCommand('darwin', 4242);
    check('macOS runs caffeinate against idle sleep, tied to the server\'s pid',
        mac?.cmd === '/usr/bin/caffeinate' && mac.args.join(' ') === '-i -w 4242', JSON.stringify(mac));

    const linux = awakeCommand('linux', 4242);
    check('Linux takes a logind idle inhibitor', linux?.cmd === 'systemd-inhibit' && linux.args.includes('--what=idle'), JSON.stringify(linux));
    check('Linux never blocks a suspend the person asks for (no "sleep" lock)', !linux.args.some(a => /--what=.*sleep/.test(a)));
    check('Linux holds it with a child that ends when its input closes', linux.args.at(-1) === 'cat');

    check('a system with no known way gets no command', awakeCommand('aix', 1) === null);
    const call = script.indexOf('SetThreadExecutionState([UInt32]');
    const read = script.indexOf('ReadToEnd()');
    check('a refused request ends the helper with an error instead of waiting on nothing',
        /if \(\$p::SetThreadExecutionState\(\[UInt32\]2147483649\) -eq 0\) \{ exit 1 \}/.test(script) && read > call, script);
}

// --- 2. One helper for any number of runs ------------------------------------
console.log('\n2. The hold count');
// A clock the gate moves by hand: the grace after the last release and a quiet
// run's bound run on it, so nothing here waits in real time.
function fakeClock() {
    let t = 0;
    const timers = new Set();
    const setTimer = (fn, ms) => { const h = { at: t + ms, fn, unref() { return h; } }; timers.add(h); return h; };
    const clearTimer = (h) => { timers.delete(h); };
    const advance = (ms) => {
        if (!(ms >= 0)) throw new Error(`the clock only moves forward (${ms})`);
        const end = t + ms;
        for (;;) {
            const due = [...timers].filter(h => h.at <= end).sort((a, b) => a.at - b.at)[0];
            if (!due) break;
            timers.delete(due);
            t = due.at;
            due.fn();
        }
        t = end;
    };
    return { advance, opts: { now: () => t, setTimer, clearTimer } };
}
function fakeSpawn() {
    const started = [];
    const fn = (cmd, args, opts) => {
        const child = new EventEmitter();
        child.killed = false;
        child.kills = 0;
        child.kill = () => { child.killed = true; child.kills += 1; return true; };
        child.unref = () => {};
        child.stdin = { on() {}, end() {} };
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        started.push({ cmd, args, opts, child });
        return child;
    };
    return { fn, started };
}
{
    const { fn, started } = fakeSpawn();
    const clock = fakeClock();
    const awake = createAwakeHold({ spawnFn: fn, platform: 'win32', enabled: () => true, ...clock.opts });
    check('nothing runs before a hold', started.length === 0 && !awake.active());
    const a = awake.hold();
    const b = awake.hold();
    check('two runs share one helper', started.length === 1 && awake.active());
    check('the helper starts hidden, with its input a pipe the server holds',
        started[0].opts?.windowsHide === true && started[0].opts?.stdio?.[0] === 'pipe');
    a();
    clock.advance(GRACE);
    check('the helper stays while a run still holds it', !started[0].child.killed && awake.active());
    a();
    clock.advance(GRACE);
    check('a release given twice counts once', !started[0].child.killed && awake.active());
    b();
    clock.advance(GRACE);
    check('the last release stops the helper', started[0].child.killed && !awake.active());
    const c = awake.hold();
    check('a later run starts a new one', started.length === 2 && !started[1].child.killed);
    const warned = [];
    const warn = console.warn;
    console.warn = (line) => warned.push(String(line));
    started[1].child.emit('exit', 1);
    console.warn = warn;
    check('a helper that died is forgotten', !awake.active());
    check('and its end is said once in the log', warned.length === 1 && /helper stopped \(exit 1\)/.test(warned[0]), JSON.stringify(warned));
    const d = awake.hold();
    check('a run that starts while another still holds a dead helper starts a new one', started.length === 3 && awake.active());
    c();
    clock.advance(GRACE);
    check('which stays for the run still holding it', !started[2].child.killed && awake.active());
    d();
    clock.advance(GRACE);
    check('and stops with it', started[2].child.killed);
}

// --- 2b. Queued courses hand the helper over ----------------------------------
// The route releases a finished run's slot and then its hold; the next run in
// line takes its hold only once its own wait for the slot has resolved. A
// helper stopped at the first release and started again at the second leaves
// a moment with no request at all, which a computer past its idle timeout
// sleeps in.
console.log('\n2b. Queued courses hand over without a gap');
{
    const { fn, started } = fakeSpawn();
    const clock = fakeClock();
    const awake = createAwakeHold({ spawnFn: fn, platform: 'win32', enabled: () => true, ...clock.opts });
    const slots = createSlotGate(() => 1);
    const signal = new AbortController().signal;
    // Run A has the slot and the hold; run B waits in line.
    const slotA = await slots.acquire(signal);
    const holdA = awake.hold({ quietMs: 60_000 });
    const waitB = slots.acquire(signal, () => {});
    // A ends the way finish() ends it: the slot first, then the hold.
    slotA();
    holdA();
    const slotB = await waitB;
    await new Promise(resolve => setImmediate(resolve));
    // Time passes on the gate's clock too, as it would between the two.
    clock.advance(100);
    const holdB = awake.hold({ quietMs: 60_000 });
    check('the helper outlives the last release by a real moment (at least 1 s)', GRACE >= 1000, `STOP_GRACE_MS = ${keepAwakeModule.STOP_GRACE_MS}`);
    check('the next queued course takes over the helper that is running', started.length === 1, `${started.length} helpers started`);
    check('which was never stopped between the two', started[0].child.kills === 0, `${started[0].child.kills} stops`);
    slotB();
    holdB();
    clock.advance(GRACE - 1);
    check('after the last course the helper waits a moment for a next one', !started[0].child.killed && awake.active());
    clock.advance(1);
    check('and stops once that moment has passed', started[0].child.killed && !awake.active());

    // A course cancelled while it waits in line holds nothing, and the hold
    // still goes back after the course that was running.
    const { fn: fn2, started: s2 } = fakeSpawn();
    const clock2 = fakeClock();
    const awake2 = createAwakeHold({ spawnFn: fn2, platform: 'win32', enabled: () => true, ...clock2.opts });
    const slots2 = createSlotGate(() => 1);
    const slotC = await slots2.acquire(new AbortController().signal);
    const holdC = awake2.hold({ quietMs: 60_000 });
    const cancelD = new AbortController();
    const waitD = slots2.acquire(cancelD.signal, () => {});
    cancelD.abort();
    const refused = await waitD.then(() => false, (err) => err?.name === 'AbortError');
    slotC();
    holdC();
    clock2.advance(GRACE);
    check('a course cancelled in line leaves no hold behind', refused && s2.length === 1 && s2[0].child.killed && !awake2.active());
}

// --- 2c. A run gone quiet gives the hold back --------------------------------
// A run waiting on something that never answers would otherwise keep the
// computer awake until the app is closed.
console.log('\n2c. A run gone quiet');
{
    const { fn, started } = fakeSpawn();
    const clock = fakeClock();
    const warned = [];
    const awake = createAwakeHold({ spawnFn: fn, platform: 'win32', enabled: () => true, warn: (line) => warned.push(String(line)), ...clock.opts });
    // The bound is longer than the grace, so a lapse that came too early would
    // already have stopped the helper at each check.
    const QUIET = 4 * GRACE;
    const release = awake.hold({ quietMs: QUIET });
    clock.advance(QUIET - 1);
    check('a run heard from within its bound keeps the hold', awake.active() && !started[0].child.killed && warned.length === 0, JSON.stringify(warned));
    release.touch();
    clock.advance(QUIET - 1);
    check('each sign of life starts the wait again', awake.active() && !started[0].child.killed && warned.length === 0, JSON.stringify(warned));
    clock.advance(1 + GRACE);
    check('a run silent past its bound lets the computer sleep again', !awake.active() && started[0].child.killed);
    check('and the log says why, once', warned.length === 1 && /quiet/.test(warned[0] || ''), JSON.stringify(warned));
    release.touch();
    check('a run heard from again takes the hold back', started.length === 2 && awake.active());
    release();
    clock.advance(GRACE);
    check('and its end gives it back', started[1]?.child.killed === true && !awake.active());
    release.touch();
    check('a run that has ended takes nothing back', started.length === 2 && !awake.active());

    const live = awake.hold();
    const quiet = awake.hold({ quietMs: QUIET });
    clock.advance(QUIET + GRACE);
    check('a quiet run does not take the hold from a run still working', awake.active() && !started[2].child.killed);
    quiet();
    clock.advance(GRACE);
    check('a release after its run went quiet is counted once (the working run still holds)', awake.active() && !started[2].child.killed);
    live();
    clock.advance(GRACE);
    check('and the working run\'s release then stops it', !awake.active() && started[2].child.killed);
    const again = awake.hold();
    again();
    clock.advance(GRACE);
    check('the count is back at zero, not below (a later run starts and stops one)',
        started.length === 4 && started[3].child.killed && !awake.active(), `${started.length} helpers`);
}

// --- 3. A helper that cannot start -------------------------------------------
console.log('\n3. A helper that cannot start');
{
    const thrownWarn = [];
    const throwing = createAwakeHold({
        spawnFn: () => { throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM' }); },
        platform: 'win32', enabled: () => true, warn: (line) => thrownWarn.push(String(line)), ...fakeClock().opts,
    });
    let release = null;
    try { release = throwing.hold(); } catch { /* the check below says it */ }
    check('a spawn that throws does not fail the run', typeof release === 'function');
    try { release?.(); check('and its release is harmless', true); } catch (e) { check('and its release is harmless', false, e.message); }
    try { throwing.hold()(); } catch { /* counted below */ }
    check('a spawn that throws is said in the log once, not once per run',
        thrownWarn.length === 1 && /could not start \(EPERM\)/.test(thrownWarn[0] || ''), JSON.stringify(thrownWarn));

    const { fn, started } = fakeSpawn();
    const missingWarn = [];
    const missing = createAwakeHold({ spawnFn: fn, platform: 'linux', enabled: () => true, warn: (line) => missingWarn.push(String(line)), ...fakeClock().opts });
    const r = missing.hold();
    let threw = false;
    try { started[0].child.emit('error', Object.assign(new Error('spawn systemd-inhibit ENOENT'), { code: 'ENOENT' })); } catch { threw = true; }
    check('a missing program (no systemd-inhibit) is not an unhandled error', !threw && !missing.active());
    r();
    const r2 = missing.hold();
    started[1]?.child.emit('error', Object.assign(new Error('spawn systemd-inhibit ENOENT'), { code: 'ENOENT' }));
    r2();
    check('a missing program is said in the log once, and not started again for the next run',
        started.length === 1 && missingWarn.length === 1 && /ENOENT/.test(missingWarn[0] || ''), `${started.length} starts; ${JSON.stringify(missingWarn)}`);
    const { fn: fnExit, started: sExit } = fakeSpawn();
    const exitWarn = [];
    const dying = createAwakeHold({ spawnFn: fnExit, platform: 'win32', enabled: () => true, warn: (line) => exitWarn.push(String(line)), ...fakeClock().opts });
    const e1 = dying.hold();
    sExit[0].child.emit('exit', 1);
    e1();
    const e2 = dying.hold();
    sExit[1]?.child.emit('exit', 1);
    e2();
    check('a helper that ends with an error is tried again on the next run, and said once',
        sExit.length === 2 && exitWarn.length === 1, `${sExit.length} starts; ${JSON.stringify(exitWarn)}`);

    const { fn: fn2, started: s2 } = fakeSpawn();
    const none = createAwakeHold({ spawnFn: fn2, platform: 'aix', enabled: () => true });
    none.hold()();
    check('a system with no command starts nothing', s2.length === 0);
}

// --- 4. Only the desktop app --------------------------------------------------
console.log('\n4. Only the desktop app');
{
    const { fn, started } = fakeSpawn();
    const server = createAwakeHold({ spawnFn: fn, platform: 'win32', enabled: () => false });
    server.hold()();
    check('a server that is not the desktop app (Docker, npm run dev) starts nothing', started.length === 0);
    const { isDesktop } = await import('../server/desktop.js');
    const src = readFileSync(join(repoRoot, 'server/keepAwake.js'), 'utf8');
    check('the shared hold follows the desktop flag', /enabled\s*=\s*isDesktop/.test(src) && typeof isDesktop === 'function');
}

// --- 5. The creation run takes it ---------------------------------------------
// Wiring only: what the hold does is exercised above against the stand-ins;
// these say which lines of the route call it, which a behavioural check could
// only reach by running a whole course creation.
console.log('\n5. The creation run');
{
    const src = readFileSync(join(repoRoot, 'server/routes/createProject.js'), 'utf8');
    const acquire = src.indexOf('await creationSlots.acquire(');
    const take = src.indexOf('releaseAwake = keepAwake.hold({ quietMs: longestCreationSilenceMs() });');
    check('the route takes the hold in exactly one place, bounded by the longest a run can be quiet, and keeps its release',
        take >= 0 && src.split('keepAwake.hold(').length === 2);
    check('the bound comes from the creation calls\' own timeouts',
        /import \{[^}]*\blongestCreationSilenceMs\b[^}]*\} from '\.\.\/creationCalls\.js';/.test(src));
    const heardAt = src.indexOf('const heard = () => releaseAwake?.touch();');
    check('a sign of life refreshes the hold, declared before anything can send',
        heardAt >= 0 && heardAt < src.indexOf('const send = (data) => {'));
    check('every frame the run sends is a sign of life', /const send = \(data\) => \{\s*(?:\/\/[^\n]*\s*)*heard\(\);/.test(src));
    check('every model call starting or ending is one too',
        /const startCall = \(kind\) => \{\s*heard\(\);/.test(src) && /const endCall = \(kind\) => \{\s*heard\(\);/.test(src));
    const finish = src.indexOf('const finish = (finalData) => {');
    const finishBody = finish >= 0 ? src.slice(finish, src.indexOf('\n    };', finish)) : '';
    check('the route imports the shared hold', /import \{ keepAwake \} from '\.\.\/keepAwake\.js';/.test(src));
    check('a run holds it once it has a model slot, not while it waits in line', acquire >= 0 && take > acquire);
    const between = src.slice(acquire, take);
    check('a run already finished while it waited takes none', /if \(completed\) \{[^}]*return; \}/.test(between));
    check('finishing a run, however it ends, gives it back', /releaseAwake\?\.\(\);\s*releaseAwake = null;/.test(finishBody));
    const tail = src.slice(take, src.indexOf('\n    return run;', take));
    check('a run whose own error handling throws gives it back too',
        /\}\)\(\)\.catch\(\(err\) => \{[\s\S]*?releaseAwake\?\.\(\);\s*releaseAwake = null;/.test(tail));
    check('a failing run gives it back before its last frames, which would take a lapsed hold back',
        /\} catch \(error\) \{\s*(?:\/\/[^\n]*\s*)*releaseAwake\?\.\(\);\s*releaseAwake = null;/.test(tail));
}

// --- 5b. How long a creation run may be quiet ----------------------------------
// The longest stretch a working run goes without a frame or a call starting or
// ending is one outline call over a whole model list: every allowance of
// creationCalls.js, on each of the list's models; a topic's link search (three
// calls at the default allowance) comes next. Read from the constants, so a
// longer allowance or a longer list moves the bound with it, plus headroom for
// what is not a model call.
console.log('\n5b. The quiet bound');
{
    const calls = await import('../server/creationCalls.js');
    const { OPERATION_TIMEOUTS } = await import('../server/ai.js');
    const { MAX_ROUTE } = await import('../server/aiJobs.js');
    const bound = calls.longestCreationSilenceMs();
    const sum = calls.STRUCTURE_ALLOWANCES_MS.reduce((a, b) => a + b, 0);
    check('it is longer than every outline allowance on every model of a list',
        bound > sum * MAX_ROUTE, `${bound} ms; allowances ${calls.STRUCTURE_ALLOWANCES_MS}, ${MAX_ROUTE} models`);
    check('by a few minutes, not by hours (50 min today)', bound === 50 * 60_000, `${bound} ms`);
    const saved = calls.STRUCTURE_ALLOWANCES_MS.splice(0, Infinity, 1, 1, 1);
    const longest = Math.max(...Object.values(OPERATION_TIMEOUTS));
    const shrunk = calls.longestCreationSilenceMs();
    calls.STRUCTURE_ALLOWANCES_MS.splice(0, Infinity, ...saved);
    check('with short outline allowances it is still longer than a link search and than any single call, on every model',
        shrunk > 3 * OPERATION_TIMEOUTS.default * MAX_ROUTE && shrunk > longest * MAX_ROUTE, `${shrunk} ms`);
}

// --- 6. The real helper on Windows --------------------------------------------
console.log('\n6. The real Windows helper');
if (process.platform !== 'win32') {
    console.log('  (not Windows: skipped)');
} else {
    const { cmd, args } = awakeCommand('win32', process.pid);
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
    const said = await Promise.race([
        new Promise((resolve) => { const t = setInterval(() => { if (out.includes('awake')) { clearInterval(t); resolve(true); } }, 50); }),
        exited.then(() => false),
        new Promise((resolve) => setTimeout(() => resolve(false), 30_000)),
    ]);
    check('the system call succeeded (the helper says "awake")', said, `stdout=${JSON.stringify(out)} stderr=${JSON.stringify(err.slice(0, 400))}`);
    check('it is still running while held', child.exitCode === null);
    child.stdin.end();
    const code = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve('timeout'), 15_000))]);
    check('it ends by itself once its input closes', code === 0, String(code));
    if (code === 'timeout') child.kill();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
