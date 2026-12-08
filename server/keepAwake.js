/**
 * Keep the computer from sleeping while a course is being built.
 *
 * A course is written by this process in the background, often for many
 * minutes, and a laptop left alone (or locked) goes to sleep on its idle timer
 * and pauses it. So while at least one creation run holds a model slot, the
 * desktop app asks the system not to sleep on its own. The screen may still
 * turn off, and a closed lid or a sleep the person asks for still wins. The
 * request goes back a few seconds after the last run ends (long enough for a
 * course waiting in line to take it over), or when a run has gone quiet for
 * longer than any step of it can take.
 *
 * Node has no call for this, so a small helper process holds the request, one
 * per system's own tool, and the request lasts exactly as long as the helper:
 *   - Windows: PowerShell calls SetThreadExecutionState(ES_CONTINUOUS |
 *     ES_SYSTEM_REQUIRED) through a P/Invoke defined at run time (no Add-Type,
 *     which needs a C# compiler that fails on some profile paths), then waits on
 *     its input;
 *   - macOS: caffeinate -i, which also ends when this process does (-w);
 *   - Linux: a logind idle inhibitor (systemd-inhibit --what=idle) around a
 *     `cat` that waits on its input. Never a "sleep" lock: that would refuse a
 *     suspend the person asks for.
 * On Windows and Linux the helper's input is a pipe this process holds, so if
 * the server dies the pipe closes and the helper ends with it; on macOS -w
 * watches the server's pid. No request outlives the app.
 *
 * Desktop app only. Under Docker or `npm run dev` there is no laptop of the
 * learner's to keep awake, and nothing is started.
 *
 * On a Modern Standby laptop running on battery, Windows ends such requests a
 * few minutes after the sleep timeout, by design; plugged in they hold.
 */
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { isDesktop } from './desktop.js';

/** How long the helper outlives the last release. A course waiting in line
 *  takes its hold only once its wait for a model slot resolves, a few ticks
 *  after the run before it let go of the slot and then of its hold; the helper
 *  still running then is taken over, so no instant between two queued courses
 *  is without a request (a computer past its idle timeout sleeps in one). */
export const STOP_GRACE_MS = 5_000;

/** ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001). Not
 *  ES_DISPLAY_REQUIRED: the screen may turn off. Prints "awake" once the call
 *  succeeded (it returns the previous state, 0 on failure). */
export const WINDOWS_SCRIPT = [
    "$a = [AppDomain]::CurrentDomain.DefineDynamicAssembly((New-Object Reflection.AssemblyName 'TerramentorAwake'), 'Run')",
    "$t = $a.DefineDynamicModule('TerramentorAwake').DefineType('TerramentorAwake.Power', 'Public,Class')",
    "$m = $t.DefinePInvokeMethod('SetThreadExecutionState', 'kernel32.dll', 'Public,Static,PinvokeImpl', [Reflection.CallingConventions]::Standard, [UInt32], [Type[]]@([UInt32]), [Runtime.InteropServices.CallingConvention]::Winapi, [Runtime.InteropServices.CharSet]::Auto)",
    // Without PreserveSig the return value is read as an HRESULT and the
    // previous state (0x80000000 and up) is thrown as an error.
    "$m.SetImplementationFlags($m.GetMethodImplementationFlags() -bor [Reflection.MethodImplAttributes]::PreserveSig)",
    '$p = $t.CreateType()',
    // Refused: end with an error, which the server logs, instead of waiting
    // on a request that was never made.
    "if ($p::SetThreadExecutionState([UInt32]2147483649) -eq 0) { exit 1 }",
    "[Console]::Out.WriteLine('awake'); [Console]::Out.Flush()",
    '[void][Console]::In.ReadToEnd()',
].join('\n');

/** The helper for a system, or null where there is no known way. */
export function awakeCommand(platform = process.platform, pid = process.pid, env = process.env) {
    if (platform === 'win32') {
        const root = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows';
        return {
            cmd: `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
            args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
                '-EncodedCommand', Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64')],
        };
    }
    if (platform === 'darwin') return { cmd: '/usr/bin/caffeinate', args: ['-i', '-w', String(pid)] };
    if (platform === 'linux') {
        return {
            cmd: 'systemd-inhibit',
            args: ['--what=idle', '--who=Terramentor', '--why=Building a course', '--mode=block', 'cat'],
        };
    }
    return null;
}

/**
 * A counted hold: `hold()` returns its own `release()`; the helper runs while
 * any hold is out, and STOP_GRACE_MS past the last. Failing to start the
 * helper never fails the caller.
 *
 * `hold({ quietMs })` lapses when its owner has given no sign of life
 * (`release.touch()`) for `quietMs`: a run stuck on something that never
 * answers then stops keeping the computer awake, while the run itself goes on.
 * A touch after the lapse takes the hold again.
 *
 * `now`, `setTimer`, `clearTimer` and `warn` are for the gate's stand-ins.
 */
export function createAwakeHold({
    spawnFn = spawn, platform = process.platform, enabled = isDesktop, graceMs = STOP_GRACE_MS,
    // Monotonic: a wall clock set forward would lapse a working run.
    now = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout, warn = (line) => console.warn(line),
} = {}) {
    let holds = 0;
    let child = null;
    let stopTimer = null;
    // A helper that cannot start, or ends while still wanted (blocked by
    // policy, killed, missing), is said once per cause: the next run tries
    // again, and would otherwise say the same thing every time.
    const said = new Set();
    const sayOnce = (why, line) => {
        if (said.has(why)) return;
        said.add(why);
        warn(line);
    };

    // A program that is not installed (no systemd-inhibit on a Linux without
    // systemd) stays missing while the app runs: it is not tried again.
    let missing = false;
    const start = () => {
        const command = awakeCommand(platform);
        if (!command || missing) return;
        let started;
        try {
            started = spawnFn(command.cmd, command.args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
        } catch (err) {
            const why = err?.code || 'error';
            if (why === 'ENOENT') missing = true;
            sayOnce(`start:${why}`, `[keep-awake] The helper could not start (${why}); the computer may sleep during a build.`);
            return;
        }
        child = started;
        // Neither the helper nor its pipe keeps the server running: a server
        // that ends closes the pipe, and the helper ends with it.
        try { started.unref?.(); started.stdin?.unref?.(); } catch { /* a stand-in without them */ }
        const forget = (why) => {
            if (child !== started) return;
            child = null;
            if (holds > 0) sayOnce(`stop:${why}`, `[keep-awake] The helper stopped (${why}); the computer may sleep during this build.`);
        };
        started.on('error', (err) => {
            if (err?.code === 'ENOENT') missing = true;
            forget(err?.code || 'error');
        });
        started.on('exit', (code, signal) => forget(signal || `exit ${code}`));
        // The pipe breaking when the helper exits first is not an error of ours.
        started.stdin?.on?.('error', () => {});
    };

    const stop = () => {
        stopTimer = null;
        if (holds > 0) return;
        const running = child;
        child = null;
        if (!running) return;
        try { running.stdin?.end?.(); } catch { /* already closed */ }
        try { running.kill(); } catch { /* already gone */ }
    };

    const take = () => {
        holds += 1;
        if (stopTimer) { clearTimer(stopTimer); stopTimer = null; }
        if (!child) start();
    };
    const drop = () => {
        holds -= 1;
        if (holds === 0 && !stopTimer) {
            stopTimer = setTimer(stop, graceMs);
            stopTimer?.unref?.();
        }
    };

    return {
        hold({ quietMs = 0 } = {}) {
            let on = false;
            try { on = Boolean(enabled()); } catch { on = false; }
            if (!on) {
                const none = () => {};
                none.touch = () => {};
                return none;
            }
            let held = true;
            let released = false;
            let lastHeard = now();
            let quietTimer = null;
            const watch = (ms) => {
                quietTimer = setTimer(check, ms);
                quietTimer?.unref?.();
            };
            // Fires once per `quietMs`, not once per sign of life: a touch only
            // moves `lastHeard`, and the check waits out whatever is left.
            function check() {
                quietTimer = null;
                if (released || !held) return;
                const quiet = Math.max(0, now() - lastHeard);
                if (quiet < quietMs) { watch(quietMs - quiet); return; }
                held = false;
                drop();
                warn(`[keep-awake] A build has been quiet for ${Math.round(quiet / 60_000)} min; the computer may sleep until it is heard from again.`);
            }
            take();
            if (quietMs > 0) watch(quietMs);
            const release = () => {
                if (released) return;
                released = true;
                if (quietTimer) { clearTimer(quietTimer); quietTimer = null; }
                if (held) { held = false; drop(); }
            };
            release.touch = () => {
                if (released) return;
                lastHeard = now();
                if (!held && quietMs > 0) {
                    held = true;
                    take();
                    watch(quietMs);
                }
            };
            return release;
        },
        /** Whether a helper is running now. */
        active: () => child !== null,
    };
}

/** The app's one hold, shared by every creation run. */
export const keepAwake = createAwakeHold();
