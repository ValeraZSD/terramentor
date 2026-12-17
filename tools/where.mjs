#!/usr/bin/env node
/**
 * Where is it, who uses it, and which suites read it: one command instead of a
 * chain of searches.
 *
 *   node tools/where.mjs studyToday                    a function, component, hook, class, type or constant
 *   node tools/where.mjs forgive_spelling              a settings row (server/settingsSchema.js) works the same way
 *   node tools/where.mjs server/today.js               a file: what it exports, who imports it
 *   node tools/where.mjs /api/projects/:id/bulk-candidates   a route (a real URL like /api/projects/7/x works too)
 *   node tools/where.mjs "Check for new versions"      an interface string (an en.json key) or any other text
 *   ... --all                                          every file and every line, nothing cut
 *
 * Each answer gives the definition (file:line and its line of code), then one
 * line per file that uses it (its line numbers and the first use's code), then
 * the gate suites whose source names the definition's file or the name itself,
 * with the `run-gates` command for them. A suite that reaches a file only
 * through an HTTP server or another module is not listed: this reads names,
 * not the import graph.
 *
 * It reads with `git grep`, so it sees tracked files and new untracked ones,
 * never ignored ones (a library's data folder, dist/, temp/), and answers in a
 * fraction of a second on a full checkout.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isAbsolute, posix, relative } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HARNESSES = ['harness', 'anki-harness', 'vault-harness', 'dock-harness']; // as in run-gates.mjs
const CODE = ['*.js', '*.mjs', '*.cjs', '*.ts', '*.tsx', ':(exclude)src/locales/**'];
// `:(glob)` so `*` stops at a `/`: a fixture under tools/fixtures/ named x-gates.mjs is no suite.
const GATES = ':(glob)tools/*-gates.mjs';
const SUITE_PATHS = [GATES, ':(glob)tools/*harness*/**'];
const EXT = /\.(?:[cm]?js|tsx?)$/;

const argv = process.argv.slice(2);
const ALL = argv.includes('--all');
// Untrimmed: an interface string may start or end with a space.
const raw = argv.filter((a) => a !== '--all').join(' ');
// Git Bash rewrites an argument that starts with `/` into a Windows path: `/api/x` arrives as `C:/Program Files/Git/api/x`.
const query = /^[A-Za-z]:[\\/]/.test(raw) && /[\\/]api[\\/]/.test(raw) && !existsSync(raw)
    ? raw.replace(/\\/g, '/').replace(/^.*?(?=\/api\/)/, '') : raw.trim();
if (!query) {
    console.log('usage: node tools/where.mjs <name | path | /api/route | "interface text"> [--all]');
    process.exit(1);
}

const started = performance.now();
const out = [];
const say = (s = '') => out.push(s);
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `git grep` hits as { file, line, text }. */
function grep(args, paths = CODE, { filesOnly = false } = {}) {
    const r = spawnSync('git', ['grep', filesOnly ? '-l' : '-n', '-I', '--untracked', '--no-color', ...args, '--', ...paths],
        { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 << 20 });
    if (r.error || r.status === null || r.status > 1) throw new Error(r.stderr || r.error?.message || `git grep exited ${r.status}`);
    return r.stdout.split('\n').filter(Boolean).map((l) => {
        if (filesOnly) return { file: l, line: 0, text: '' };
        const a = l.indexOf(':');
        const b = l.indexOf(':', a + 1);
        return { file: l.slice(0, a), line: Number(l.slice(a + 1, b)), text: l.slice(b + 1) };
    });
}

const isSuiteFile = (f) => /^tools\/[^/]+-gates\.mjs$/.test(f) || /^tools\/[^/]*harness[^/]*\//.test(f);
const isComment = (t) => /^\s*(\/\/|\*|\/\*)/.test(t);
const isImport = (t) => /^\s*import\b|^\s*export\s+(\*|\{[^}]*\})\s+from\b|\brequire\(|\bimport\(|^\s*\}\s*from\s/.test(t);
/** An import line that names `name` only inside its module path (`from '../hooks/useStudyClock'`) does not use it. */
const importsOnlyThePath = (t, name) => isImport(t)
    && !new RegExp(`(^|[^\\w$])${reEsc(name)}($|[^\\w$])`).test(t.replace(/(['"`])[^'"`]*\1/g, "''"));

/** A suite's name as run-gates takes it: `tools/x-gates.mjs` → `x`, a harness → its folder. */
function suiteNames(hitFiles) {
    const names = new Set();
    const otherDirs = new Set();
    for (const f of hitFiles) {
        const gate = f.match(/^tools\/([^/]+)-gates\.mjs$/);
        if (gate) { names.add(gate[1]); continue; }
        const dir = f.split('/')[1];
        if (HARNESSES.includes(dir)) names.add(dir);
        else otherDirs.add(dir);
    }
    // A harness folder that run-gates does not run by itself belongs to the suites that name it.
    for (const dir of otherDirs) {
        for (const h of grep(['-F', '-e', `${dir}/`, '-e', `'${dir}'`], [GATES], { filesOnly: true })) {
            names.add(h.file.match(/^tools\/(.+)-gates\.mjs$/)[1]);
        }
    }
    return [...names].sort();
}

/**
 * A regex (git grep -E) for a source text naming `file`: `server/today.js`,
 * `'../server/today.js'`, `readServer('today.js')`; for a deeper file also
 * `components/feed/FeedCard` without its extension.
 */
function fileNamePattern(file) {
    const ext = (file.match(EXT) || [''])[0];
    const [top, ...rest] = file.replace(EXT, '').split('/');
    const tail = rest.join('/');
    const q = '[\'"`]';
    const extOpt = `(${reEsc(ext)}|\\.[cm]?[jt]sx?)?`;
    if (!tail) return `${q}(\\./|\\.\\./)*${reEsc(top)}${reEsc(ext)}${q}`;
    // `readServer('today.js')` names a server module by its bare name; an `index.js` is everyone's, so it needs its folder.
    if (!tail.includes('/')) return tail === 'index' ? `${reEsc(top)}/index${extOpt}${q}` : `(${reEsc(top)}/${reEsc(tail)}${extOpt}|${q}${reEsc(tail)}${reEsc(ext)})${q}`;
    return `[/'"\`]${reEsc(tail)}${extOpt}${q}`;
}

/** The suites whose source names `file`, or (when given) the name itself. */
function suitesFor(files, name) {
    const hits = [];
    if (files.length) {
        const args = ['-E'];
        for (const f of files) args.push('-e', fileNamePattern(f));
        hits.push(...grep(args, SUITE_PATHS, { filesOnly: true }).map((h) => h.file));
    }
    // The name in a suite's code, not in its comments.
    if (name) hits.push(...grep(['-w', '-F', '-e', name], SUITE_PATHS).filter((h) => !isComment(h.text)).map((h) => h.file));
    return suiteNames(new Set(hits.filter(isSuiteFile)));
}

function printSuites(suites, what) {
    if (!suites.length) { say(`suites naming ${what}: none (a suite may still reach it through the server or another module)`); return; }
    const shown = ALL ? suites : suites.slice(0, 24);
    say(`suites naming ${what} (${suites.length}${shown.length < suites.length ? `, first ${shown.length}; --all for every one` : ''}):`);
    say(`  node tools/run-gates.mjs ${shown.join(' ')}`);
}

/** One line per file that uses it: `file:12,40,88  <first use>`; suite files are left to the suites line. */
function printUsers(hits, label = 'used in', name = null) {
    const byFile = new Map();
    let comments = 0;
    for (const h of hits) {
        if (isSuiteFile(h.file)) continue;
        if (isComment(h.text)) { comments++; continue; }
        if (name && importsOnlyThePath(h.text, name)) continue;
        if (!byFile.has(h.file)) byFile.set(h.file, []);
        byFile.get(h.file).push(h);
    }
    const order = (f) => (f.startsWith('src/') ? 0 : f.startsWith('server/') ? 1 : 2);
    const files = [...byFile.keys()].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
    const lines = [...byFile.values()].reduce((n, l) => n + l.length, 0);
    say(`${label} ${files.length} file${files.length === 1 ? '' : 's'} (${lines} line${lines === 1 ? '' : 's'}${comments ? `, +${comments} in comments` : ''}):`);
    const cap = ALL ? Infinity : 18;
    for (const f of files.slice(0, cap)) {
        const hs = byFile.get(f);
        if (ALL) {
            for (const h of hs) say(`  ${f}:${h.line}  ${clip(h.text.trim(), 160)}`);
            continue;
        }
        const first = hs.find((h) => !isImport(h.text)) || hs[0];
        const nums = hs.map((h) => h.line);
        const loc = `${f}:${nums.slice(0, 6).join(',')}${nums.length > 6 ? `,…(${nums.length})` : ''}`;
        say(`  ${loc}  ${clip(first.text.trim(), Math.max(40, 150 - loc.length))}`);
    }
    if (files.length > cap) say(`  … +${files.length - cap} files (--all)`);
}

// ---- a file ---------------------------------------------------------------

function whereFile(input) {
    const file = input.replace(/\\/g, '/').replace(/^\.\//, '');
    say(`where ${file}  (file)`);
    const exports = grep(['-E', '-e', '^\\s*export\\s'], [file]).filter((h) => !isComment(h.text));
    say(`exports (${exports.length}):`);
    for (const h of exports.slice(0, ALL ? Infinity : 8)) say(`  ${file}:${h.line}  ${clip(h.text.trim(), 130)}`);
    if (!ALL && exports.length > 8) say(`  … +${exports.length - 8} (--all)`);

    // Importers: any import whose specifier ends in this file's name and resolves to it.
    const noExt = file.replace(EXT, '');
    // An index file is imported by its folder's name.
    const base = posix.basename(noExt) === 'index' ? `${reEsc(posix.basename(posix.dirname(noExt)))}(/index)?` : reEsc(posix.basename(noExt));
    const spec = `(from|import\\(|require\\()\\s*['"\`][^'"\`]*/${base}(\\.[a-z]+)?['"\`]`;
    const importers = grep(['-E', '-e', spec]).filter((h) => {
        const m = h.text.match(new RegExp(`['"\`]([^'"\`]*/${base}(?:\\.[a-z]+)?)['"\`]`));
        if (!m || !m[1].startsWith('.')) return false;
        const resolved = posix.normalize(posix.join(posix.dirname(h.file), m[1])).replace(EXT, '');
        return resolved === noExt || `${resolved}/index` === noExt;
    });
    printUsers(importers, 'imported by');
    printSuites(suitesFor([file]), file);
}

// ---- a route --------------------------------------------------------------

function whereRoute(input) {
    const path = input.split('?')[0].replace(/\/$/, '');
    say(`where ${path}  (route)`);
    const defs = grep(['-E', '-e', '\\.(get|post|put|patch|delete|all|use)\\(\\s*[\'"`]/api'], ['server/*.js', 'server/**/*.js'])
        .map((h) => ({ ...h, route: (h.text.match(/\.(?:get|post|put|patch|delete|all|use)\(\s*['"`]([^'"`]+)/) || [])[1] }))
        .filter((h) => h.route && !/\.use\(/.test(h.text))
        .filter((h) => h.route === path
            || new RegExp(`^${h.route.split('/').map((s) => (s.startsWith(':') ? '[^/]+' : reEsc(s))).join('/')}$`).test(path));
    if (!defs.length) { say('no route matches; for text inside a route file, ask for the text'); return; }
    for (const h of defs) say(`def  ${h.file}:${h.line}  ${clip(h.text.trim(), 130)}`);

    // Callers: `/api/...` or `${BASE}/...` anywhere, a bare `/projects/...` only in src/api.ts (its helpers add
    // the base); a template expression or any segment stands where a :param does.
    const callers = [];
    for (const route of new Set(defs.map((d) => d.route))) {
        const seg = route.replace(/^\/api/, '').split('/')
            .map((s) => (s.startsWith(':') ? '(\\$\\{[^}]*\\}|[^/\'"`$]+)' : reEsc(s))).join('/');
        const end = '([^A-Za-z0-9_/-]|$)';
        callers.push(...grep(['-E', '-e', `(/api|\\$\\{BASE\\})${seg}${end}`], [...CODE, ':(exclude)server/routes/**']));
        callers.push(...grep(['-E', '-e', `['"\`]${seg}${end}`], ['src/api.ts']));
    }
    const calls = callers.filter((h) => !/\.use\(/.test(h.text));
    printUsers(calls, 'called from');
    const suites = new Set([
        ...suitesFor([...new Set(defs.map((d) => d.file))]),
        ...suiteNames(new Set(calls.filter((h) => isSuiteFile(h.file) && !isComment(h.text)).map((h) => h.file))),
    ]);
    printSuites([...suites].sort(), 'its route file or calling it');
}

// ---- interface text (en.json key) or any other text -----------------------

function whereText(text) {
    const enPath = 'src/locales/en.json';
    const en = JSON.parse(readFileSync(`${ROOT}${enPath}`, 'utf8'));
    const forms = [text, `${text}_one`, `${text}_other`].filter((k) => k in en);
    if (forms.length) {
        say(`where "${clip(text, 70)}"  (interface text)`);
        const lines = readFileSync(`${ROOT}${enPath}`, 'utf8').split('\n');
        const at = lines.findIndex((l) => l.trimStart().startsWith(`${JSON.stringify(forms[0])}:`));
        say(`def  ${enPath}${at >= 0 ? `:${at + 1}` : ''}${forms.length > 1 ? `  (${forms.map((f) => f.slice(text.length) || 'key').join(', ')})` : ''}`);
        const locales = readdirSync(`${ROOT}src/locales`).filter((f) => f.endsWith('.json') && f !== 'en.json');
        const missing = locales.filter((f) => {
            const j = JSON.parse(readFileSync(`${ROOT}src/locales/${f}`, 'utf8'));
            return !Object.keys(j).some((k) => k === text || k.startsWith(`${text}_`));
        });
        say(`in ${locales.length - missing.length}/${locales.length} other locales${missing.length ? `; missing: ${missing.map((f) => f.replace('.json', '')).join(' ')}` : ''}`);
    } else {
        say(`where "${clip(text, 70)}"  (text; not an en.json key)`);
    }
    // The text as a string literal in source: backslashes doubled first, then the quote escaped.
    const literal = (q) => `${q}${text.replace(/\\/g, '\\\\').split(q).join(`\\${q}`)}${q}`;
    const quoted = ["'", '"', '`'].map(literal);
    const hits = grep(['-F', ...quoted.flatMap((q) => ['-e', q]), ...(forms.length ? [] : ['-e', text])]);
    printUsers(hits);
    printSuites(suiteNames(new Set(hits.filter((h) => isSuiteFile(h.file)).map((h) => h.file))), 'this text');
}

// ---- a name ---------------------------------------------------------------

function whereName(name) {
    const n = reEsc(name);
    const DEF = new RegExp(
        `^\\s*(?:export\\s+(?:default\\s+)?)?(?:declare\\s+)?(?:async\\s+)?(?:abstract\\s+)?`
        + `(?:function\\*?\\s*|class\\s+|interface\\s+|type\\s+|enum\\s+|const\\s+|let\\s+|var\\s+)${n}\\b`
        + `|^\\s*(?:static\\s+|async\\s+|get\\s+|set\\s+)*${n}\\s*\\([^)]*\\)\\s*(?::[^={]+)?\\{\\s*$`);
    const SETTING = new RegExp(`^\\s*['"]?${n}['"]?\\s*:`);
    const hits = grep(['-w', '-F', '-e', name]);
    const defs = hits.filter((h) => !isComment(h.text)
        && (DEF.test(h.text) || (h.file === 'server/settingsSchema.js' && SETTING.test(h.text))));
    // The exported one first, a same-named local or a test file's copy after it.
    const rank = (h) => (isSuiteFile(h.file) ? 2 : /^\s*export\b/.test(h.text) ? 0 : 1);
    defs.sort((a, b) => rank(a) - rank(b));
    const kind = defs.some((d) => d.file === 'server/settingsSchema.js') ? 'setting'
        : /^use[A-Z]/.test(name) ? 'hook' : /^[A-Z]/.test(name) && defs.some((d) => d.file.endsWith('.tsx')) ? 'component' : 'name';
    say(`where ${name}  (${kind})`);
    if (!defs.length) say('def  none found (a re-export, an object key or a destructured name?)');
    const shownDefs = ALL ? defs : defs.slice(0, 4);
    for (const h of shownDefs) say(`def  ${h.file}:${h.line}  ${clip(h.text.trim(), 130)}`);
    if (defs.length > shownDefs.length) say(`     … +${defs.length - shownDefs.length} more definitions (--all)`);
    const defKeys = new Set(defs.map((d) => `${d.file}:${d.line}`));
    printUsers(hits.filter((h) => !defKeys.has(`${h.file}:${h.line}`)), 'used in', name);
    const defFiles = [...new Set(defs.filter((d) => !isSuiteFile(d.file)).map((d) => d.file))];
    printSuites(suitesFor(defFiles, name), defFiles.length ? `${defFiles.slice(0, 2).join(', ')} or ${name}` : name);
}

// A path, absolute or relative to the checkout, as the checkout-relative path git grep takes.
const asFile = (isAbsolute(query) && !query.startsWith('/') ? relative(ROOT, query) : query).replace(/\\/g, '/').replace(/^\.\//, '');
const looksLikeFile = /[/\\]/.test(query) && EXT.test(query);
if (/^\/(api\/)?[\w:./-]*$/.test(query) && !EXT.test(query)) whereRoute(query.startsWith('/api') ? query : `/api${query}`);
else if (looksLikeFile && !asFile.startsWith('..') && existsSync(`${ROOT}${asFile}`)) whereFile(asFile);
else if (looksLikeFile) say(`no such file in this checkout: ${asFile} (paths are relative to ${ROOT})`);
else if (/^[A-Za-z_$][\w$]*$/.test(query)) whereName(query);
else whereText(raw);

say(`(${((performance.now() - started) / 1000).toFixed(2)}s)`);
console.log(out.join('\n'));
