// tools/lib/syncGate.mjs — what every sync suite needs besides its checks: the
// count, a library opened by the app's own start, and a size run in its own process.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

let pass = 0, fail = 0;

/** Got and want the same as JSON, or a FAIL line with both. */
export const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (ok) pass++; else fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)?.slice(0, 1500)}\n        want ${JSON.stringify(want)?.slice(0, 1500)}`}`);
};
/** A check made another way passed. */
export const passed = () => { pass++; };
export const failed = (...words) => { fail++; console.log(' FAIL ', ...words); };
/** The last line of a suite, which the runner reads. */
export const summary = () => console.log(`\n${pass} passed, ${fail} failed`);
/** Ends the process, with 1 when a check failed. */
export const leave = () => process.exit(fail ? 1 : 0);
export const finish = () => { summary(); leave(); };

/**
 * Open a library in its own process: the migrations run when database.js is
 * first imported, so that is the only honest way to exercise them.
 */
export const boot = (file, vault) => spawnSync(process.execPath,
    [fileURLToPath(new URL('./syncSim.mjs', import.meta.url)), '--boot-only', file, vault], { encoding: 'utf8' });

/**
 * `<suite> --size-run <copy> <dir> [...more]` on a copy of the library file
 * `source`, in a process with a 256 MB heap. Its checks count here.
 */
export function sizeRunOn(source, suite, what, more = []) {
    const dir = mkdtempSync(join(tmpdir(), 'sync-size-gates-'));
    try {
        const copy = join(dir, 'library.db');
        const src = new Database(source, { readonly: true, fileMustExist: true });
        src.prepare('VACUUM INTO ?').run(copy);
        src.close();
        console.log(`--- a library file of ${(statSync(copy).size / 1e6).toFixed(1)} MB ${what} ---`);
        const r = spawnSync(process.execPath, ['--max-old-space-size=256', suite, '--size-run', copy, dir, ...more], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
        if (r.stdout) process.stdout.write(r.stdout);
        if (r.error) failed('the size run did not start:', r.error.message);
        else if (r.status !== 0) failed('the size run ended with status', r.status);
        else pass += Number(/(\d+) passed/.exec(r.stdout)?.[1] ?? 0);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
