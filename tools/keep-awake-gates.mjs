// tools/keep-awake-gates.mjs — the computer stays awake while a course is built.
//
// Run:  node tools/keep-awake-gates.mjs
//
// A course is built by the server in the background, and a laptop that goes to
// sleep halfway pauses it. While a creation run holds a model slot the desktop
// app asks the system not to sleep on its own (the screen may still turn off),
// and gives that back when the last run ends (server/keepAwake.js).
//
// The command per system, the hold count against a stand-in spawn (one helper
// for any number of runs, gone after the last), a helper that cannot start, a
// server that is not the desktop app, and the creation route's use of it. On
// Windows the real helper is started too: it must report that the system call
// succeeded, and end by itself once its input closes, which is what happens
// when the server dies.

import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const { awakeCommand, createAwakeHold, WINDOWS_SCRIPT } = await import('../server/keepAwake.js');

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
}

// --- 2. One helper for any number of runs ------------------------------------
console.log('\n2. The hold count');
function fakeSpawn() {
    const started = [];
    const fn = (cmd, args, opts) => {
        const child = new EventEmitter();
        child.killed = false;
        child.kill = () => { child.killed = true; return true; };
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
    const awake = createAwakeHold({ spawnFn: fn, platform: 'win32', enabled: () => true });
    check('nothing runs before a hold', started.length === 0 && !awake.active());
    const a = awake.hold();
    const b = awake.hold();
    check('two runs share one helper', started.length === 1 && awake.active());
    check('the helper starts hidden, with its input a pipe the server holds',
        started[0].opts?.windowsHide === true && started[0].opts?.stdio?.[0] === 'pipe');
    a();
    check('the helper stays while a run still holds it', !started[0].child.killed && awake.active());
    a();
    check('a release given twice counts once', !started[0].child.killed);
    b();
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
    check('which stays for the run still holding it', !started[2].child.killed);
    d();
    check('and stops with it', started[2].child.killed);
}

// --- 3. A helper that cannot start -------------------------------------------
console.log('\n3. A helper that cannot start');
{
    const throwing = createAwakeHold({ spawnFn: () => { throw new Error('EPERM'); }, platform: 'win32', enabled: () => true });
    let release = null;
    try { release = throwing.hold(); } catch { /* the check below says it */ }
    check('a spawn that throws does not fail the run', typeof release === 'function');
    try { release?.(); check('and its release is harmless', true); } catch (e) { check('and its release is harmless', false, e.message); }

    const { fn, started } = fakeSpawn();
    const missing = createAwakeHold({ spawnFn: fn, platform: 'linux', enabled: () => true });
    const r = missing.hold();
    let threw = false;
    try { started[0].child.emit('error', Object.assign(new Error('spawn systemd-inhibit ENOENT'), { code: 'ENOENT' })); } catch { threw = true; }
    check('a missing program (no systemd-inhibit) is not an unhandled error', !threw && !missing.active());
    r();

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
console.log('\n5. The creation run');
{
    const src = readFileSync(join(repoRoot, 'server/routes/createProject.js'), 'utf8');
    const acquire = src.indexOf('await creationSlots.acquire(');
    const take = src.indexOf('releaseAwake = keepAwake.hold();');
    check('the route takes the hold in exactly one place, and keeps its release',
        take >= 0 && src.split('keepAwake.hold()').length === 2);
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
