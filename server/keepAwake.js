/**
 * Keeps the computer from sleeping while a course is being built. Desktop app
 * only: under Docker or `npm run dev` nothing starts.
 *
 * While at least one creation run holds a model slot, the app asks the system not
 * to sleep on its own. The screen may still turn off; a closed lid or a sleep the
 * person asks for still wins. The request goes back shortly after the last run
 * ends, or when a run has been quiet longer than any step of it can take.
 *
 * Node has no call for this, so a helper process holds the request for exactly as
 * long as it lives:
 *   - Windows: PowerShell calls SetThreadExecutionState through a P/Invoke
 *     defined at run time (no Add-Type: it needs a C# compiler that fails on some
 *     profile paths), then waits on its input;
 *   - macOS: caffeinate -i, which -w ends with this process;
 *   - Linux: systemd-inhibit --what=idle around a `cat` that waits on its input.
 *     Never a "sleep" lock: it would refuse a suspend the person asks for.
 * On Windows and Linux the helper's input is a pipe this process holds, so the
 * helper ends if the server dies.
 *
 * On a Modern Standby laptop on battery, Windows ends such requests a few minutes
 * after the sleep timeout, by design.
 */
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { isDesktop } from './desktop.js';

/**
 * How long the helper outlives the last release, so a queued course takes it
 * over and no instant between two courses is without a request.
 */
export const STOP_GRACE_MS = 5_000;

/**
 * Not ES_DISPLAY_REQUIRED: the screen may turn off. Prints "awake" once the
 * call succeeded (0 means failure).
 */
export const WINDOWS_SCRIPT = [
    "$a = [AppDomain]::CurrentDomain.DefineDynamicAssembly((New-Object Reflection.AssemblyName 'TerramentorAwake'), 'Run')",
    "$t = $a.DefineDynamicModule('TerramentorAwake').DefineType('TerramentorAwake.Power', 'Public,Class')",
    "$m = $t.DefinePInvokeMethod('SetThreadExecutionState', 'kernel32.dll', 'Public,Static,PinvokeImpl', [Reflection.CallingConventions]::Standard, [UInt32], [Type[]]@([UInt32]), [Runtime.InteropServices.CallingConvention]::Winapi, [Runtime.InteropServices.CharSet]::Auto)",
    // Without PreserveSig the return value is read as an HRESULT and the
    // previous state (0x80000000 and up) is thrown as an error.
    "$m.SetImplementationFlags($m.GetMethodImplementationFlags() -bor [Reflection.MethodImplAttributes]::PreserveSig)",
    '$p = $t.CreateType()',
    // On refusal, exit with an error the server logs.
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
 * A counted hold: `hold()` returns its own `release()`. The helper runs while
 * any hold is out, and STOP_GRACE_MS past the last. A failed start never fails
 * the caller.
 *
 * `hold({ quietMs })` lapses when `release.touch()` is not called for
 * `quietMs`; a later touch takes it again.
 *
 * `now`, `setTimer`, `clearTimer`, `warn` are gate stand-ins.
 */
export function createAwakeHold({
    spawnFn = spawn, platform = process.platform, enabled = isDesktop, graceMs = STOP_GRACE_MS,
    // Monotonic: a wall clock set forward would lapse a working run.
    now = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout, warn = (line) => console.warn(line),
} = {}) {
    let holds = 0;
    let child = null;
    let stopTimer = null;
    // Each cause of a helper that cannot start or ends while wanted is said
    // once; the next run would repeat it.
    const said = new Set();
    const sayOnce = (why, line) => {
        if (said.has(why)) return;
        said.add(why);
        warn(line);
    };

    // A missing program (no systemd-inhibit without systemd) is not tried
    // again.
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
