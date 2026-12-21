// tools/worktree-setup.mjs — make a new git worktree ready to work in.
//
//   node tools/worktree-setup.mjs [--no-install] [--refresh]
//   npm run setup:worktree
//
// Several pieces of work at once means several checkouts at once: one git
// worktree per branch, each with its own dev servers. Three things stop a fresh
// worktree from being that, and this fixes all three, once, when it is made
// (`t3.json` runs it for a thread started in a new worktree):
//
//   1. PORTS. Every checkout's `npm run dev` wanted 5173 and 3001. The worktree
//      gets its own pair, derived from its path (`tools/dev-ports.mjs`), checked
//      free, and written into its `.env`, which the server and Vite both read.
//   2. THE LIBRARY. A worktree's `.env` points DATA_DIR at a scratch folder
//      inside it (`temp/dev-library`), so a dev server started there can never
//      open the library a real person studies in.
//   3. THE FILES GIT DOES NOT CARRY. Untracked files a contributor keeps beside
//      the code (local notes, editor settings) are named in the MAIN checkout's
//      `.worktreeinclude`: one path per line, a file or a folder, no wildcards.
//      Each is copied in if it is ignored there and missing here. A `.env*` file
//      and `.certs` are never copied, whatever the list says: the main
//      checkout's `.env` is the one that names the real library. The list is
//      the main checkout's own and is never required.
//
// It also registers the locale files' merge driver (`tools/locale-merge.mjs`)
// in the repository's config, which every worktree shares; a second run finds
// it set and leaves it. Then `npm ci --ignore-scripts` and `npm rebuild` of the
// packages the lockfile says have an install script, at idle CPU priority, timed. A `.env` someone wrote by hand is
// never touched; one this script wrote says so on its first line and keeps its
// ports on a re-run (a running dev server holds them). --refresh picks new
// ports, keeping any line added below the generated ones, and copies the listed
// files again. It refuses to run in the main checkout.

import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { constants as osConstants, setPriority } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { portsForOffset, worktreePortOffset } from './dev-ports.mjs';
import { registerLocaleMergeDriver } from './locale-merge.mjs';

export const MANAGED_MARKER = '# Written by tools/worktree-setup.mjs';
const PORT_TRIES = 50;

/** Is `root` a LINKED worktree (its `.git` is a file pointing at the main
 *  repository) rather than the main checkout (a `.git` folder)? */
export function isLinkedWorktree(root) {
    try { return statSync(join(root, '.git')).isFile(); } catch { return false; }
}

function git(cwd, args) {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

/** The main checkout a worktree belongs to: the folder holding the shared
 *  `.git`. Null when there is none — a bare repository (`repo.git`) or a
 *  submodule (`.git/modules/x`) has no checkout to copy from. The answer can be
 *  relative to the worktree (no `--path-format`, which needs git 2.31). */
export function mainCheckoutOf(root) {
    const r = git(root, ['rev-parse', '--git-common-dir']);
    if (!r.ok || !r.out) return null;
    const common = resolve(root, r.out);
    return basename(common).toLowerCase() === '.git' ? dirname(common) : null;
}

/** Never copied from the main checkout, whatever `.worktreeinclude` says: its
 *  `.env` names the real library (and may hold keys), `.certs` private keys. */
export function neverCopied(rel) {
    const parts = rel.split('/');
    return parts.some(p => /^\.env(\..*)?$/i.test(p)) || parts[0].toLowerCase() === '.certs';
}

/** `.worktreeinclude` → relative paths. Blank lines and `#` comments skipped;
 *  an absolute path or one climbing out with `..` is refused, because a copy
 *  must start and end inside the two checkouts. */
export function parseWorktreeInclude(text) {
    const paths = [];
    const refused = [];
    for (const raw of String(text || '').split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const rel = line.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
        if (!rel || isAbsolute(line) || /^[a-z]:/i.test(rel) || rel.split('/').includes('..')) {
            refused.push(line);
            continue;
        }
        paths.push(rel);
    }
    return { paths, refused };
}

/** Does this `.env` carry the marker this script writes on its first line? */
export function isManagedEnv(text) {
    return String(text || '').replace(/^\uFEFF/, '').startsWith(MANAGED_MARKER);
}

const GENERATED_KEYS = new Set(['PORT', 'VITE_PORT', 'DATA_DIR']);

/** The `.env` a worktree gets, then any `extra` lines someone added below it.
 *  The path in forward slashes (Node takes them on Windows) and in double
 *  quotes, because an unquoted `#` starts a comment in `node --env-file`. */
export function envFileFor({ api, web, dataDir, extra = [] }) {
    return [
        `${MANAGED_MARKER} for this worktree. Re-run it with --refresh to pick new ports.`,
        '# Its own ports, so several worktrees run `npm run dev` side by side, and a',
        '# scratch library, so a dev server started here never opens a real one.',
        `PORT=${api}`,
        `VITE_PORT=${web}`,
        `DATA_DIR="${String(dataDir).replace(/\\/g, '/')}"`,
        ...extra,
        '',
    ].join('\n');
}

/** The lines of a managed `.env` that this script did not write. */
function addedLines(text) {
    const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
    let i = 0;
    while (i < lines.length && lines[i].startsWith('#')) i++;   // the generated header
    return lines.slice(i).filter(l => l.trim() && !GENERATED_KEYS.has(l.split('=')[0].trim()));
}

/** Can something listen on this port right now? Both loopbacks, because the
 *  server binds 127.0.0.1 and Vite binds whatever `localhost` resolves to. */
export async function portIsFree(port) {
    const tryOne = (host) => new Promise((done) => {
        const s = createServer();
        s.once('error', (err) => done(err.code === 'EADDRNOTAVAIL' || err.code === 'EAFNOSUPPORT'));
        s.once('listening', () => s.close(() => done(true)));
        s.listen({ port, host, exclusive: true });
    });
    return (await tryOne('127.0.0.1')) && (await tryOne('::1'));
}

/** The worktree's pair: its path's offset, or the next one whose two ports are
 *  both free. */
export async function pickPorts(root, { isFree = portIsFree, platform = process.platform } = {}) {
    const offset = worktreePortOffset(root, { platform });
    for (let i = 0; i < PORT_TRIES; i++) {
        const ports = portsForOffset(offset + i);
        if (await isFree(ports.api) && await isFree(ports.web)) return { ...ports, moved: i };
    }
    throw new Error(`no free port pair in ${PORT_TRIES} tries from offset ${offset}`);
}

/** Copy what `.worktreeinclude` names from the main checkout. Only paths that
 *  are IGNORED there are copied — a tracked file already arrived with the
 *  checkout, and copying it would overwrite the branch's own version. */
export function copyIncluded({ root, mainRoot, refresh = false }) {
    const listFile = join(mainRoot, '.worktreeinclude');
    const report = { copied: [], skipped: [], refused: [] };
    if (!existsSync(listFile)) return report;
    const { paths, refused } = parseWorktreeInclude(readFileSync(listFile, 'utf8'));
    report.refused.push(...refused.map(p => `${p} (outside the checkout)`));
    for (const rel of paths) {
        if (neverCopied(rel)) { report.refused.push(`${rel} (never copied: the real library's settings or keys)`); continue; }
        const from = join(mainRoot, rel);
        const to = join(root, rel);
        if (!existsSync(from)) { report.skipped.push(`${rel} (not in the main checkout)`); continue; }
        if (!git(mainRoot, ['check-ignore', '-q', rel]).ok) { report.skipped.push(`${rel} (tracked, not ignored)`); continue; }
        if (existsSync(to) && !refresh) { report.skipped.push(`${rel} (already here)`); continue; }
        mkdirSync(dirname(to), { recursive: true });
        cpSync(from, to, { recursive: true, force: true });
        report.copied.push(rel);
    }
    return report;
}

/** Write the worktree's `.env`, or say why not. */
export async function writeEnv({ root, refresh = false, isFree, platform }) {
    const file = join(root, '.env');
    const dataDir = join(root, 'temp', 'dev-library');
    let extra = [];
    if (existsSync(file)) {
        const text = readFileSync(file, 'utf8');
        if (!isManagedEnv(text)) return { written: false, reason: 'hand-written .env kept as it is', ...portsIn(text) };
        if (!refresh) return { written: false, reason: 'kept (re-run with --refresh for new ports)', ...portsIn(text) };
        extra = addedLines(text);
    }
    const ports = await pickPorts(root, { isFree, platform });
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, envFileFor({ ...ports, dataDir, extra }));
    return { written: true, api: ports.api, web: ports.web, moved: ports.moved, dataDir };
}

function portsIn(text) {
    const env = parseEnv(String(text).replace(/^\uFEFF/, ''));
    return { api: Number(env.PORT) || null, web: Number(env.VITE_PORT) || null, dataDir: env.DATA_DIR || null };
}

// The lockfile's `os` list, as npm reads it: `!x` excludes, `any` matches all.
const runsOn = (os, platform) => {
    if (!Array.isArray(os) || os.length === 0) return true;
    if (os.includes(`!${platform}`)) return false;
    const allowed = os.filter((o) => !o.startsWith('!'));
    return allowed.length === 0 || allowed.includes(platform) || allowed.includes('any');
};

// A registry name that is safe on a command line: it starts with a letter or
// digit (never `-`, `~`, `.` or `_`, which a shell or npm would read as
// something else).
const SAFE_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;

/** The packages the lockfile marks as having their own install script, for
 *  this platform, by name, split into required and optional (an optional one
 *  that fails to build is dropped, as npm ci itself does). Only installed
 *  packages count (keys under `node_modules/`), not workspace folders. better-
 *  sqlite3 13 is not among them: it ships its binaries in `prebuilds/` and
 *  declares `"gypfile": false`, yet npm 10 still runs an implicit `node-gyp
 *  rebuild` for it, which fails on a machine without Visual Studio after npm ci
 *  has already emptied node_modules. */
export function scriptedPackages(lock, platform = process.platform) {
    const required = new Set();
    const optional = new Set();
    for (const [path, pkg] of Object.entries(lock?.packages ?? {})) {
        if (!pkg?.hasInstallScript || !runsOn(pkg.os, platform)) continue;
        // Split only at a whole `node_modules/` path segment, so a scope or
        // name that merely contains the text (`@x-node_modules/y`) stays whole.
        const parts = path.split(/(?:^|\/)node_modules\//);
        if (parts.length < 2) continue;
        const name = parts[parts.length - 1];
        if (!SAFE_NAME.test(name)) continue;
        (pkg.optional ? optional : required).add(name);
    }
    for (const name of required) optional.delete(name);
    return { required: [...required].sort(), optional: [...optional].sort() };
}

/** `npm ci` at idle priority, timed. Never over a node_modules that is a link:
 *  npm ci empties node_modules first, and through a junction that is ANOTHER
 *  checkout's packages. Install scripts run only for the packages the lockfile
 *  says have one (`scriptedPackages`), through `npm rebuild`. `run` is for the
 *  gates: it takes a command string and returns true when it exited 0. */
export function install(root, { run: runCommand } = {}) {
    const nm = join(root, 'node_modules');
    if (existsSync(nm) && lstatSync(nm).isSymbolicLink()) {
        return { ran: false, reason: 'node_modules is a link to another checkout; not touched' };
    }
    try { setPriority(osConstants.priority.PRIORITY_LOW); } catch { /* not permitted: run at normal priority */ }
    const started = Date.now();
    const seconds = () => Math.round((Date.now() - started) / 1000);
    // One command string: npm is a .cmd on Windows, which only a shell starts,
    // and a shell given an argument list just concatenates it (DEP0190).
    const run = runCommand ?? ((cmd) => spawnSync(cmd, { cwd: root, stdio: 'inherit', shell: true }).status === 0);
    if (!run('npm ci --prefer-offline --no-audit --no-fund --ignore-scripts')) return { ran: true, ok: false, seconds: seconds(), failed: 'npm ci' };
    let scripted;
    try {
        scripted = scriptedPackages(JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8').replace(/^\uFEFF/, '')));
    } catch (err) {
        return { ran: true, ok: false, seconds: seconds(), failed: `reading package-lock.json: ${err.message}` };
    }
    if (scripted.required.length > 0 && !run(`npm rebuild -- ${scripted.required.join(' ')}`)) {
        return { ran: true, ok: false, seconds: seconds(), failed: `npm rebuild ${scripted.required.join(' ')}` };
    }
    // One at a time, so one optional package that cannot build drops only itself.
    const optionalFailed = scripted.optional.filter((name) => !run(`npm rebuild -- ${name}`));
    const rebuilt = [...scripted.required, ...scripted.optional.filter((name) => !optionalFailed.includes(name))];
    return { ran: true, ok: true, seconds: seconds(), rebuilt, optionalFailed };
}

export async function setupWorktree({ root, refresh = false, installDeps = true, isFree, platform } = {}) {
    if (!isLinkedWorktree(root)) {
        throw new Error(`${root} is not a linked git worktree. This sets up a NEW worktree; the main checkout keeps its own .env.`);
    }
    const mainRoot = mainCheckoutOf(root);
    if (!mainRoot || resolve(mainRoot) === resolve(root)) throw new Error('cannot find the main checkout this worktree belongs to');
    // The .env first: whatever the copy step does, this worktree's own settings
    // are already in place and the copy can never be what decides them.
    const env = await writeEnv({ root, refresh, isFree, platform });
    const copies = copyIncluded({ root, mainRoot, refresh });
    // Not worth failing the setup over: without it git merges the locale files
    // line by line, as it always has.
    let mergeDriver;
    try { mergeDriver = registerLocaleMergeDriver(root); } catch (err) { mergeDriver = { changed: false, error: err.message }; }
    const deps = installDeps ? install(root) : { ran: false, reason: '--no-install' };
    return { root, mainRoot, copies, env, mergeDriver, deps };
}

function minutes(s) {
    return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}

// Run as a script, not imported by the gate. Both sides as REAL paths, compared
// case-blind: Node gives a module the URL of its real path, so started through a
// junction or symlink (a worktree folder can be one) argv[1] names a
// different path, the two never match, and the script exits 0 having done
// nothing. And on Windows
// the drive letter's case depends on who started the process.
const real = (p) => { try { return realpathSync.native(p); } catch { return resolve(p); } };
const self = real(fileURLToPath(import.meta.url)).toLowerCase();
if (process.argv[1] && real(resolve(process.argv[1])).toLowerCase() === self) {
    const args = new Set(process.argv.slice(2));
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    try {
        const r = await setupWorktree({ root, refresh: args.has('--refresh'), installDeps: !args.has('--no-install') });
        const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).out;
        console.log(`\nworktree  ${root}  (branch ${branch})`);
        console.log(`copied    ${r.copies.copied.join(', ') || 'nothing'}${r.copies.skipped.length ? `; skipped ${r.copies.skipped.join(', ')}` : ''}`);
        if (r.copies.refused.length) console.log(`refused   ${r.copies.refused.join(', ')}`);
        console.log(`ports     api ${r.env.api} · page ${r.env.web}${r.env.written ? (r.env.moved ? ` (moved ${r.env.moved} up: taken)` : '') : ` — ${r.env.reason}`}`);
        console.log(`library   ${r.env.dataDir ?? 'as the .env says'}`);
        console.log(r.mergeDriver.error
            ? `merge     locale merge driver NOT registered (${r.mergeDriver.error}); git merges locale files by line`
            : `merge     locale files merge by key (merge.locale-json.driver ${r.mergeDriver.changed ? 'registered' : 'already registered'})`);
        const d = r.deps;
        console.log(`install   ${!d.ran ? d.reason
            : d.ok ? `done in ${minutes(d.seconds)}${d.rebuilt?.length ? `; built ${d.rebuilt.join(', ')}` : ''}${d.optionalFailed?.length ? `; optional, could not build: ${d.optionalFailed.join(', ')}` : ''}`
            : `FAILED at ${d.failed} after ${minutes(d.seconds)}`}`);
        console.log(`\nnpm run dev, then http://localhost:${r.env.web}`);
        if (r.deps.ran && !r.deps.ok) process.exit(1);
    } catch (err) {
        console.error(`worktree-setup: ${err.message}`);
        process.exit(1);
    }
}
