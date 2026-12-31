// tools/lib/suiteWatchdog.mjs: loaded by tools/run-gates.mjs into every suite
// it starts (`node --import`), before the suite's own code.
//
// The runner stops its suites itself on a timeout, on Ctrl+C and on any signal
// it can catch. This covers the case it cannot: the runner killed outright (Task
// Manager, `taskkill /F`, SIGKILL, a cancelled CI job). Nothing then stops the
// suites it started on Linux and macOS, where each suite runs in a process group
// of its own, out of reach of the terminal. (On Windows Node's job object already
// ends a suite with the runner; there the check covers only what a suite started
// detached, outside that job.) So
// once a second the suite checks that the runner is still there, and when it is
// gone the suite ends itself and everything it started.
//
// It acts only in the runner's direct child: a suite that starts Node with its
// own `process.execArgv` passes this module on, and those processes are ended
// with the suite's tree instead.
//
// And it keeps a suite's own servers from hanging up on it. Node closes a
// connection that was idle for 5 seconds, and a suite with its server in the same
// process sends its next request over one that it kept. Where one step holds the
// process up for longer than that, as on a slow runner, both come due at once:
// the request goes out on a connection being closed, and the suite dies of
// `read ECONNRESET`. A minute is longer than any such step. A server given
// another time than those 5 seconds keeps it.

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { Server as HttpServer } from 'node:http';
import { Server } from 'node:net';
import { join } from 'node:path';

const NODES_OWN_MS = 5_000, IDLE_MS = 60_000;
const { listen } = Server.prototype;
Server.prototype.listen = function (...args) {
    if (this instanceof HttpServer && this.keepAliveTimeout === NODES_OWN_MS) this.keepAliveTimeout = IDLE_MS;
    return listen.apply(this, args);
};

const runner = Number(process.env.RUN_GATES_PID);
// The suite sees the environment it saw before the runner added this variable,
// so only the runner's direct child ever finds it. Not `process.ppid === runner`:
// a runner killed before this line ran has already handed the suite to another
// parent, and the suite would then go unwatched.
delete process.env.RUN_GATES_PID;

/**
 * Linux: what this suite started in a session of its own (`detached`) has left
 * its process group, but still carries the suite's RUN_GATES_TAG.
 */
function killTagged() {
    const tag = process.env.RUN_GATES_TAG;
    if (process.platform !== 'linux' || !tag) return;
    const needle = Buffer.from(`RUN_GATES_TAG=${tag}\0`);
    let pids = [];
    try { pids = readdirSync('/proc').filter((d) => /^\d+$/.test(d)); } catch { return; }
    for (const d of pids) {
        if (Number(d) === process.pid) continue;
        try { if (readFileSync(`/proc/${d}/environ`).includes(needle)) process.kill(Number(d), 'SIGKILL'); } catch { /* gone, or not ours */ }
    }
}

if (runner > 0) {
    const windows = process.platform === 'win32';
    const gone = () => {
        // On Linux and macOS an orphan is adopted by another process at once.
        // Windows keeps the creator's id, so ask whether the runner still runs.
        if (!windows) return process.ppid !== runner;
        try { process.kill(runner, 0); return false; } catch (err) { return err.code === 'ESRCH'; }
    };
    const timer = setInterval(() => {
        if (!gone()) return;
        clearInterval(timer);
        if (windows) {
            const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
            spawnSync(taskkill, ['/PID', String(process.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        } else {
            killTagged();
            // The runner starts each suite as the leader of its own group.
            try { process.kill(-process.pid, 'SIGKILL'); } catch { /* not a group leader */ }
        }
        process.kill(process.pid, 'SIGKILL');
    }, 1000);
    timer.unref();
}
