/**
 * Keep the computer from sleeping while a course is being built.
 *
 * A course is written by this process in the background, often for many
 * minutes, and a laptop left alone (or locked) goes to sleep on its idle timer
 * and pauses it. So while at least one creation run holds a model slot, the
 * desktop app asks the system not to sleep on its own. The screen may still
 * turn off, and a closed lid or a sleep the person asks for still wins. The
 * request goes back when the last run ends.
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
 * The helper's input is a pipe this process holds, so if the server dies the
 * pipe closes and the helper ends with it: no request outlives the app.
 *
 * Desktop app only. Under Docker or `npm run dev` there is no laptop of the
 * learner's to keep awake, and nothing is started.
 *
 * On a Modern Standby laptop running on battery, Windows ends such requests a
 * few minutes after the sleep timeout, by design; plugged in they hold.
 */
import { spawn } from 'node:child_process';
import { isDesktop } from './desktop.js';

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
    "if ($p::SetThreadExecutionState([UInt32]2147483649) -ne 0) { [Console]::Out.WriteLine('awake'); [Console]::Out.Flush() }",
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
 * any hold is out. Failing to start the helper never fails the caller.
 */
export function createAwakeHold({ spawnFn = spawn, platform = process.platform, enabled = isDesktop } = {}) {
    let holds = 0;
    let child = null;

    const start = () => {
        const command = awakeCommand(platform);
        if (!command) return;
        let started;
        try {
            started = spawnFn(command.cmd, command.args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
        } catch {
            return;
        }
        child = started;
        // A helper that cannot start or ends while still wanted (blocked by
        // policy, killed) is said once in the log; the next run starts another.
        const forget = (why) => {
            if (child !== started) return;
            child = null;
            if (holds > 0) console.warn(`[keep-awake] The helper stopped (${why}); the computer may sleep during this build.`);
        };
        started.on('error', (err) => forget(err?.code || 'error'));
        started.on('exit', (code, signal) => forget(signal || `exit ${code}`));
        // The pipe breaking when the helper exits first is not an error of ours.
        started.stdin?.on?.('error', () => {});
    };

    const stop = () => {
        const running = child;
        child = null;
        if (!running) return;
        try { running.stdin?.end?.(); } catch { /* already closed */ }
        try { running.kill(); } catch { /* already gone */ }
    };

    return {
        hold() {
            let on = false;
            try { on = Boolean(enabled()); } catch { on = false; }
            if (!on) return () => {};
            holds += 1;
            if (!child) start();
            let released = false;
            return () => {
                if (released) return;
                released = true;
                holds -= 1;
                if (holds === 0) stop();
            };
        },
        /** Whether a helper is running now. */
        active: () => child !== null,
    };
}

/** The app's one hold, shared by every creation run. */
export const keepAwake = createAwakeHold();
