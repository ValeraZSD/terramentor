// Where a start's time went, as one log line. Each phase records when it ended
// and the CPU the process had used by then; `bootLine` turns them into one
// `[Boot]` line when the server listens. CPU far below wall time is waiting (a
// cold disk, memory paged out), the same verdict a `[Stall]` line gives
// (server/slowLog.js).
//
// No imports beyond Node's own: the marks are taken while the app's modules are
// still being evaluated.

import { performance } from 'node:perf_hooks';

const marks = [];

/** Record that the phase `name` ended now. Times are from process start. */
export function bootMark(name) {
    const { user, system } = process.cpuUsage();
    marks.push({ name, at: performance.now(), cpu: (user + system) / 1000 });
}

export function bootMarks() {
    return marks.slice();
}

const kindText = (wallMs, cpuMs) => {
    if (cpuMs >= wallMs * 0.6) return 'computing';
    if (cpuMs <= wallMs * 0.3) return 'mostly waiting: the disk, or memory paged out';
    return 'partly waiting';
};

const sec = (ms) => `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;

/**
 * `[Boot] listening … : launcher …, modules …` — each phase is the time since the one
 * before it, in mark order; the last is the listen itself.
 */
export function bootLine(list = marks) {
    if (!list.length) return null;
    const last = list[list.length - 1];
    let prev = 0;
    const parts = list.map((m) => {
        const part = `${m.name} ${sec(m.at - prev)}`;
        prev = m.at;
        return part;
    });
    return `[Boot] listening ${sec(last.at)} after the process started `
        + `(CPU ${sec(last.cpu)}, ${kindText(last.at, last.cpu)}): ${parts.join(', ')}`;
}
