// Where the screen teacher's Windows helper comes from. Its source is
// desktop/helper/LiveHelper.cs, compiled by the C# compiler that ships with
// Windows (the .NET Framework 4 one, the same way the desktop launcher is
// built), so a checkout needs no SDK: the desktop package carries the helper
// built by tools/build-desktop.mjs, and a checkout builds it on first use into
// desktop/helper/.build/ (ignored by git).
//
// It needs Windows 10 version 2004 (build 19041) or later: the window capture
// it uses, and leaving its own windows out of every capture, arrived there.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { release } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const HELPER_DIR = join(APP_ROOT, 'desktop', 'helper');
export const HELPER_SOURCE = join(HELPER_DIR, 'LiveHelper.cs');
export const HELPER_EXE_NAME = 'TerramentorLiveHelper.exe';
/** The helper the desktop package carries. */
export const SHIPPED_HELPER = join(HELPER_DIR, HELPER_EXE_NAME);
/** Where a checkout builds it. */
export const BUILT_HELPER = join(HELPER_DIR, '.build', HELPER_EXE_NAME);
export const MIN_WINDOWS_BUILD = 19041;

const windowsDir = (env = process.env) => env.WINDIR || env.windir || env.SystemRoot || 'C:\\Windows';
const framework = (env = process.env) => join(windowsDir(env), 'Microsoft.NET', 'Framework64', 'v4.0.30319');
/** The C# compiler that ships with Windows. */
export const cscPath = (env = process.env) => join(framework(env), 'csc.exe');

/**
 * Whether the helper can run here, and if not, why (in English, for the log
 * and the gates; the page only learns that there is no helper).
 * @param {{ platform?: string, osRelease?: string }} [at]
 */
export function helperSupported({ platform = process.platform, osRelease = release() } = {}) {
    if (platform !== 'win32') return { ok: false, why: 'the screen teacher helper runs on Windows only' };
    const build = Number(String(osRelease).split('.')[2]);
    if (!(build >= MIN_WINDOWS_BUILD)) return { ok: false, why: `the helper needs Windows 10 version 2004 (build ${MIN_WINDOWS_BUILD}) or later; this is build ${build || 'unknown'}` };
    if (!existsSync(SHIPPED_HELPER) && !existsSync(cscPath())) return { ok: false, why: 'neither a built helper nor the Windows C# compiler is here' };
    return { ok: true, why: '' };
}

/** What the helper is compiled against: the Windows Runtime metadata Windows keeps, and the framework's own libraries. */
function references(env = process.env) {
    const fw = framework(env);
    const md = join(windowsDir(env), 'System32', 'WinMetadata');
    return [
        join(md, 'Windows.Foundation.winmd'), join(md, 'Windows.Graphics.winmd'), join(md, 'Windows.Storage.winmd'),
        join(fw, 'System.Runtime.dll'),
        'System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll', 'System.Web.Extensions.dll', 'Accessibility.dll',
        join(fw, 'WPF', 'UIAutomationClient.dll'), join(fw, 'WPF', 'UIAutomationTypes.dll'), join(fw, 'WPF', 'WindowsBase.dll'),
    ];
}

/**
 * Compiles one C# file. `winexe`: a program with no console window (the
 * helper); otherwise a console program (the gates' test window).
 * @param {string} source @param {string} out @param {{ winexe?: boolean }} [opts]
 */
export function compileCSharp(source, out, { winexe = true } = {}) {
    mkdirSync(dirname(out), { recursive: true });
    const args = ['/nologo', '/optimize+', '/preferreduilang:en-US', `/target:${winexe ? 'winexe' : 'exe'}`, `/out:${out}`,
        ...references().map(r => `/r:${r}`), source];
    const r = spawnSync(cscPath(), args, { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
    const log = `${r.stdout || ''}${r.stderr || ''}${r.error ? r.error.message : ''}`.trim();
    return { ok: r.status === 0 && existsSync(out), log: log.slice(-4000) };
}

/** A failed build is tried again after this long (the old program may have been locked as it quit). */
const RETRY_BUILD_MS = 60_000;

/** The source (by path and time) a build last failed for, and when: each try holds the server for seconds. */
let failedBuild = { tried: '', at: 0 };

/**
 * The helper to run: the one the package carries, else the checkout's own
 * build, rebuilt when the source is newer. Null when there is none and it
 * cannot be built; a build that failed is tried again only when the source
 * changes or a minute has gone. The paths, the compiler and the clock are for
 * the gates.
 */
export function helperExe({ shipped = SHIPPED_HELPER, source = HELPER_SOURCE, built = BUILT_HELPER, compile = compileCSharp, now = Date.now } = {}) {
    if (existsSync(shipped)) return shipped;
    if (!existsSync(source)) return null;
    const sourceAt = statSync(source).mtimeMs;
    if (existsSync(built) && statSync(built).mtimeMs >= sourceAt) return built;
    const tried = `${source}\n${sourceAt}`;
    if (failedBuild.tried === tried && now() - failedBuild.at < RETRY_BUILD_MS) return null;
    const r = compile(source, built, { winexe: true });
    if (!r.ok) {
        failedBuild = { tried, at: now() };
        console.error(`[live-helper] could not build the helper: ${r.log.split('\n').slice(-3).join(' ')}`);
        return null;
    }
    return built;
}
