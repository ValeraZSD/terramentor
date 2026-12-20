// Which guard suites a change touches: `node tools/run-gates.mjs --changed`.
//
// The map is built from the tree each time it is asked for, never stored, so a
// suite added, renamed or edited is in it the moment it exists. A suite's
// sources are every repo file it can reach:
//   - a file its own text names: an import, a path in a string, a `join(ROOT,
//     'src', 'x.ts')` call, a template such as `src/locales/${c}.json`;
//   - a folder or a glob it names (`join(ROOT, 'server')`, 'src/**/*.tsx'):
//     every file in it, as the repo-wide sweeps read them;
//   - and what those files import, followed to the end. Files under tools/ are
//     test code and are read for paths too; app code is followed by its imports.
// A suite is picked when the diff touches one of its sources (an old path of a
// rename and a deleted file count: a suite that still names a deleted file
// fails), or when an added line matches one of CONTENT_RULES below: the cases
// that went red only in CI because a touched-areas run skipped a sweep.
//
// A changed file no suite reads is reported, never dropped in silence.

import { parse } from '@babel/parser';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { posix } from 'node:path';
import { childrenOf } from './tsxAst.mjs';

/**
 * Suites a diff picks by what its added lines say. Each one sweeps a whole
 * folder and failed only in CI after a run of the touched areas' suites passed.
 * `files` is the changed path, `added` a line the diff adds to it.
 */
export const CONTENT_RULES = [
    {
        suite: 'a11y-lint', files: /^src\/.*\.(tsx|jsx)$/,
        added: /\bon[A-Z]\w*=|\brole=|\btabIndex=/,
        why: 'a JSX event handler, role or tabIndex (#516)',
    },
    {
        suite: 'rtl', files: /^src\/.*\.(tsx?|jsx|css)$/,
        added: /className|\b-?[mp][lr]-|\b(?:left|right)-\S|\btext-(?:left|right)\b/,
        why: 'a class list (#522)',
    },
    {
        suite: 'accessibility-settings', files: /^src\/.*\.(tsx?|jsx|css)$/,
        added: /\btransition|\banimate-|\banimation|\bduration-\d|\bmotion-(?:reduce|safe|off|on):|@keyframes/,
        why: 'a transition or animation (#569)',
    },
    {
        suite: 'tenancy', files: /^server\/.*\.(m?js|cjs)$/,
        added: /\b(?:mkdirSync|mkdtempSync|writeFileSync|appendFileSync|renameSync|copyFileSync|cpSync|createWriteStream)\b|\b(?:mkdir|writeFile|appendFile|rename|copyFile|cp)\(/,
        why: 'a server module that writes files (#592)',
    },
];

/** Suites every --changed run includes, whatever the diff. */
export const ALWAYS = ['publication'];

const CODE = /\.(mjs|cjs|js|jsx|ts|tsx)$/;
/** A suite's file (the runner, tools/run-gates.mjs, is code the suites that name it run). */
const SUITE_FILE = /^tools\/(?!run-gates\.mjs$)[^/]+-gates\.mjs$/;
const GLOB = /[*?{[]/;
const RESOLVE_EXT = ['', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '.json', '/index.ts', '/index.tsx', '/index.js', '/index.mjs', '/index.jsx'];
/** A bare file name names a file only when no more than this many files carry it. */
const MAX_BASENAME_HITS = 3;
/** An app file importing at least this many modules is a hub: its imports are not followed. */
const HUB_IMPORTS = 50;

const git = (root, args, input) => {
    const r = spawnSync('git', args, { cwd: root, input, maxBuffer: 1 << 30, windowsHide: true });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${String(r.stderr).trim()}`);
    return r.stdout;
};

/** Every file of a tree: the working tree (ref null, untracked files included) or a commit. */
export function loadTree(root, ref = null, gone = []) {
    let files;
    let read;
    if (ref == null) {
        files = String(git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']))
            .split('\0').filter(Boolean).filter((f) => existsSync(posix.join(root, f)));
        files = [...new Set(files)];
        // A pipe or device is never opened: reading one blocks until a writer appears.
        read = (f) => { try { const p = posix.join(root, f); return statSync(p).isFile() ? readFileSync(p, 'utf8') : null; } catch { return null; } };
    } else {
        files = String(git(root, ['ls-tree', '-r', '-z', '--name-only', ref])).split('\0').filter(Boolean);
        // One request per line, so a name holding a newline would be two and shift every
        // answer after it onto the wrong name. No import can name such a file: it is left out.
        const code = files.filter((f) => CODE.test(f) && !f.includes('\n'));
        const out = git(root, ['cat-file', '--batch'], code.map((f) => `${ref}:${f}`).join('\n') + '\n');
        const text = new Map();
        let at = 0;
        for (const f of code) {
            const nl = out.indexOf(10, at);
            if (nl < 0) throw new Error(`git cat-file --batch: no answer for ${ref}:${f}`);
            const header = out.subarray(at, nl).toString();
            at = nl + 1;
            const m = header.match(/ blob (\d+)$/);
            if (!m) continue;
            const size = Number(m[1]);
            if (out[at + size] !== 10) throw new Error(`git cat-file --batch: ${ref}:${f} does not end where its header says`);
            text.set(f, out.subarray(at, at + size).toString('utf8'));
            at += size + 1;
        }
        read = (f) => text.get(f) ?? null;
    }
    const fileSet = new Set(files);
    const dirs = new Map();
    for (const f of files) {
        const parts = f.split('/');
        for (let i = 1; i < parts.length; i++) {
            const d = parts.slice(0, i).join('/');
            if (!dirs.has(d)) dirs.set(d, []);
            dirs.get(d).push(f);
        }
    }
    // The folders of paths a diff deleted stay known, empty when nothing is left in them, so a
    // suite naming or listing something there is still tied to it.
    for (const f of gone) {
        if (fileSet.has(f)) continue;
        const parts = f.split('/');
        for (let i = 1; i < parts.length; i++) {
            const d = parts.slice(0, i).join('/');
            if (!dirs.has(d)) dirs.set(d, []);
        }
    }
    const byBase = new Map();
    for (const f of files) {
        const b = posix.basename(f);
        if (!byBase.has(b)) byBase.set(b, []);
        byBase.get(b).push(f);
    }
    return { files, fileSet, dirs, byBase, read };
}

/** A glob as a regex over repo paths; null for a string that is not a well-formed glob. */
function globRegex(glob) {
    let re = '';
    let depth = 0;
    for (let i = 0; i < glob.length; i++) {
        const c = glob[i];
        if (c === '*' && glob[i + 1] === '*') {
            i++;
            if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
        } else if (c === '*') re += '[^/]*';
        else if (c === '?') re += '[^/]';
        else if (c === '{') { depth++; re += '(?:'; }
        else if (c === '}') { if (!depth--) return null; re += ')'; }
        else if (c === ',' && depth) re += '|';
        else re += c.replace(/[.+^$()|\\[\]]/g, '\\$&');
    }
    if (depth) return null;
    try { return new RegExp(`^${re}$`); } catch { return null; }
}

/**
 * What one string in a file at `from` points at in the tree:
 * { files, kind } with kind 'names' | 'sweeps' | 'missing', a list of them, or null.
 */
function resolveString(tree, s, from, sweep) {
    if (!s || s.length > 240 || /[\s<>|"'`\n]/.test(s) || /^[a-z][\w+.-]*:/i.test(s) || s.startsWith('/') || s.startsWith('#')) return null;
    s = s.replace(/\\/g, '/');
    const relative = s.startsWith('./') || s.startsWith('../');
    let p = posix.normalize(relative ? posix.join(posix.dirname(from), s) : s).replace(/\/+$/, '');
    if (p === '.' || p === '' || p.startsWith('..')) return null;
    if (GLOB.test(p)) {
        // A template's `${x}` is a `*` too: `${lang}.json`, with no folder, is too loose to mean a path.
        if (!p.includes('/') || /^\*+\//.test(p)) return null;
        const re = globRegex(p);
        if (!re) return null;
        const hit = tree.files.filter((f) => re.test(f));
        // A listed glob with no match left keeps its pattern: the diff may have deleted the last one.
        return hit.length || (sweep && inKnownFolder(tree, p)) ? { files: hit, kind: 'sweeps', what: p, pattern: re } : null;
    }
    if (tree.fileSet.has(p)) return { files: [p], kind: 'names' };
    // A folder a listing call reads is swept. Any other folder is a prefix ('server' in
    // join(ROOT, 'server')), unless an import names it for its index file.
    const folderSweep = () => ({ files: tree.dirs.get(p) ?? [], kind: 'sweeps', what: `${p}/`, pattern: new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`) });
    if (tree.dirs.has(p)) {
        if (sweep) return folderSweep();
        if (!relative) return null;
    }
    // An import names a module without its extension.
    if (relative || !/\.\w{1,5}$/.test(p)) {
        for (const ext of RESOLVE_EXT) if (tree.fileSet.has(p + ext)) return { files: [p + ext], kind: 'names' };
        // TypeScript's `./x.js` for x.ts.
        for (const ts of ['.ts', '.tsx']) if (p.endsWith('.js') && tree.fileSet.has(p.slice(0, -3) + ts)) return { files: [p.slice(0, -3) + ts], kind: 'names' };
    }
    if (/\.\w{1,5}$/.test(p)) {
        // A file named from a folder the suite holds in a const: 'X.tsx', 'feed/X.tsx'.
        const base = posix.basename(p);
        const hit = (tree.byBase.get(base) ?? []).filter((f) => f === p || f.endsWith(`/${p}`));
        // The path as written may be one a diff deleted ('README.md' beside docs/README.md): kept too.
        if (hit.length && hit.length <= MAX_BASENAME_HITS) return inKnownFolder(tree, p) ? [{ files: hit, kind: 'names' }, { files: [p], kind: 'missing' }] : { files: hit, kind: 'names' };
    }
    if (!inKnownFolder(tree, p)) return null;
    // A path to nothing that would be in a known folder: a file the suite names that a diff may delete,
    // or a folder it lists that a diff may have emptied.
    if (/\.\w{1,5}$/.test(p)) return { files: [p], kind: 'missing' };
    return sweep ? folderSweep() : null;
}

/**
 * A path that would sit at the top of the tree or in a top folder it has: gone or src/gone,
 * not nowhere/x. A top-level name a diff deletes is in the tree no longer.
 */
const inKnownFolder = (tree, p) => !p.includes('/') || tree.dirs.has(p.split('/')[0]);

/**
 * Calls that list a folder. A folder counts as read whole only when its path
 * reaches one of these (directly, through a const, or as the default of a
 * parameter of a function that calls one); anywhere else `join(ROOT, 'src')`
 * is a prefix for the files named after it, not a sweep.
 */
const WALKER = /^(readdirSync|readdir|opendirSync|globSync|glob|walk\w*|newest\w*|list\w*|scan\w*|collect\w*|lint|\w*[Ff]iles|\w*[Ss]ources)$/;

const calleeName = (c) => (c?.type === 'Identifier' ? c.name
    : c?.type === 'MemberExpression' && c.property?.type === 'Identifier' ? c.property.name : '');

const lit = (n) => {
    if (!n) return null;
    if (n.type === 'StringLiteral') return n.value;
    if (n.type === 'TemplateLiteral') return n.quasis.map((q) => q.value.cooked ?? q.value.raw).join('*');
    return null;
};

/** The path a join()/resolve() call builds from its trailing strings: join(ROOT, 'src', 'x.ts') -> src/x.ts. */
function joinTail(n) {
    if (n?.type !== 'CallExpression' || !['join', 'resolve'].includes(calleeName(n.callee))) return null;
    const args = n.arguments.map(lit);
    const tail = args.slice(args.findLastIndex((a) => a == null) + 1);
    return tail.length ? tail.join('/') : null;
}

/**
 * Every string a test file holds, as { s, sweep }: `sweep` when the string is a
 * folder a listing call reads. Plus the paths its join()/resolve() calls build.
 */
function stringsOfTestFile(text, file) {
    let ast;
    try {
        ast = parse(text, {
            sourceType: 'unambiguous', errorRecovery: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true,
            plugins: /\.tsx?$/.test(file) ? ['typescript', ...(file.endsWith('x') ? ['jsx'] : [])] : ['jsx'],
        });
    } catch {
        return [...text.matchAll(/['"`]([^'"`\n]{1,240})['"`]/g)].map((m) => ({ s: m[1].replace(/\$\{[^}]*\}/g, '*'), sweep: false }));
    }
    const out = [];
    // const NAME = <an expression holding paths>: the paths, for a listing call that names NAME.
    const bound = new Map();
    // The paths an expression holds: strings, join tails, consts, array items, wrapped calls.
    const pathsIn = (n, depth = 0) => {
        if (!n || depth > 6) return [];
        const v = lit(n);
        if (v != null) return [v];
        if (n.type === 'Identifier') return bound.get(n.name) ?? [];
        if (n.type === 'ArrayExpression') return n.elements.flatMap((e) => pathsIn(e, depth + 1));
        if (n.type === 'CallExpression' || n.type === 'NewExpression') {
            const t = joinTail(n);
            const inner = n.arguments.flatMap((a) => pathsIn(a, depth + 1));
            return t != null ? [t, ...inner] : inner;
        }
        if (n.type === 'MemberExpression') return pathsIn(n.object, depth + 1);
        if (n.type === 'AwaitExpression' || n.type === 'TSAsExpression') return pathsIn(n.argument ?? n.expression, depth + 1);
        return [];
    };
    const callsWalker = (n) => {
        if (n.type === 'CallExpression' && WALKER.test(calleeName(n.callee))) return true;
        return childrenOf(n).some(callsWalker);
    };
    const walk = (n) => {
        const v = lit(n);
        if (v != null) {
            out.push({ s: v, sweep: false });
            // Code in a string, as esbuild's stdin takes it: `import X from './src/store'`, from the repo root.
            if (/\bfrom\s*['"]|\bimport\s*\(/.test(v)) for (const s of importsOfAppFile(v)) out.push({ s: s.replace(/^\.\//, ''), sweep: false });
        }
        if (n.type === 'VariableDeclarator' && n.id?.type === 'Identifier' && n.init) {
            const p = pathsIn(n.init);
            if (p.length) bound.set(n.id.name, p);
        }
        if (n.type === 'CallExpression') {
            const t = joinTail(n);
            if (t != null && t.includes('/')) out.push({ s: t, sweep: false });
            if (WALKER.test(calleeName(n.callee))) for (const a of n.arguments) for (const s of pathsIn(a)) out.push({ s, sweep: true });
        }
        if (/Function/.test(n.type) && n.params?.some((p) => p.type === 'AssignmentPattern') && n.body && callsWalker(n.body)) {
            for (const p of n.params) if (p.type === 'AssignmentPattern') for (const s of pathsIn(p.right)) out.push({ s, sweep: true });
        }
        for (const c of childrenOf(n)) walk(c);
    };
    walk(ast.program);
    return out;
}

const IMPORT_RE = /\bfrom\s*['"]([^'"\n]+)['"]|\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)|\bimport\s+['"]([^'"\n]+)['"]|\brequire\(\s*['"]([^'"\n]+)['"]\s*\)|new\s+URL\(\s*['"](\.{1,2}\/[^'"\n]+)['"]\s*,\s*import\.meta\.url|\bimport\.meta\.glob\s*(?:<[^(]*>)?\(\s*['"](\.{1,2}\/[^'"\n]+)['"]/g;

/** The relative modules an app file imports. */
function importsOfAppFile(text) {
    const out = [];
    for (const m of text.matchAll(IMPORT_RE)) {
        const s = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6];
        if (s.startsWith('./') || s.startsWith('../')) out.push(s);
    }
    return out;
}

/** Test code: read for every path it names. Everything else is followed by its imports. */
const isTestCode = (f) => f.startsWith('tools/') && CODE.test(f);

/**
 * For each suite (`{ key, script }`, script repo-relative), the sources it
 * reaches: Map(file -> { kind, via }), `via` the file the suite itself names
 * on the way there (null when the suite names it directly).
 */
export function buildMap(tree, suites) {
    const strings = new Map(); // file -> resolved targets, cached across suites
    const targetsOf = (f) => {
        if (strings.has(f)) return strings.get(f);
        // Only code is parsed, so only code is read: a harness folder's fixtures and exports are never opened.
        const text = CODE.test(f) ? tree.read(f) : null;
        let found = [];
        if (text != null) {
            const raw = isTestCode(f) ? stringsOfTestFile(text, f) : importsOfAppFile(text).map((s) => ({ s, sweep: false }));
            // A hub (server/app.js mounting every route) is a source of its suites, but its
            // imports are not: a suite that boots the app tests what it calls, and a route
            // that breaks the boot fails `npm run check` and the link test.
            if (!isTestCode(f) && raw.length >= HUB_IMPORTS) {
                strings.set(f, []);
                return [];
            }
            for (const { s, sweep } of raw) {
                for (const r of [resolveString(tree, s, f, sweep) ?? []].flat()) {
                    if (!(r.files.length === 1 && r.files[0] === f)) found.push(r);
                }
            }
        }
        strings.set(f, found);
        return found;
    };
    const map = new Map();
    for (const s of suites) {
        const deps = new Map([[s.script, { kind: 'suite', via: null, depth: 0 }]]);
        // The folders and globs it lists: a file the diff deletes from one is no longer in the tree.
        deps.sweeps = [];
        // A harness is its folder: its entry and fixtures are the suite too.
        if (s.harness) for (const f of tree.dirs.get(posix.dirname(s.script)) ?? []) deps.set(f, { kind: 'suite', via: null, depth: 0 });
        const queue = [...deps.keys()];
        while (queue.length) {
            const f = queue.shift();
            const from = deps.get(f);
            for (const r of targetsOf(f)) {
                const via = from.kind === 'suite' ? null : (from.via ?? f);
                if (r.pattern) deps.sweeps.push({ pattern: r.pattern, what: r.what, via, parent: f, depth: 1 });
                for (const t of r.files) {
                    // A file the suite both sweeps and names runs: the name wins, whichever came first,
                    // and the sweep stays beside it: a suite's own sweep picks it however long the name's chain.
                    const had = deps.get(t);
                    if (had && !(had.kind === 'sweeps' && r.kind === 'names')) continue;
                    // Depth counts app imports: what test code names is 1, what that imports 2...
                    const depth = isTestCode(t) && r.kind === 'names' ? 0 : isTestCode(f) ? 1 : from.depth + 1;
                    deps.set(t, { kind: r.kind, via, what: r.what, parent: f, depth, ...(had ? { sweep: had } : {}) });
                    // A sweep reads text; a named file runs, so its own imports count. Test code first.
                    // Another suite named by this one (to read or run it) brings its file, not its sources.
                    if (r.kind !== 'names' || (SUITE_FILE.test(t) && t !== s.script)) continue;
                    if (depth === 0) queue.unshift(t); else queue.push(t);
                }
            }
        }
        map.set(s.key, deps);
    }
    return map;
}

const C_ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };

/**
 * A path as a patch header spells it: git wraps a name holding a tab, a newline, a
 * quote or a backslash in quotes, C-escaped, and its other bytes as octal (core.quotePath).
 */
export function gitUnquote(s) {
    if (!s.startsWith('"') || !s.endsWith('"') || s.length < 2) return s;
    const bytes = [];
    for (let i = 1; i < s.length - 1; i++) {
        if (s[i] !== '\\') {
            const ch = String.fromCodePoint(s.codePointAt(i));
            bytes.push(...Buffer.from(ch, 'utf8'));
            i += ch.length - 1;
            continue;
        }
        const next = s[++i];
        if (/[0-7]/.test(next)) { bytes.push(parseInt(s.slice(i, i + 3), 8)); i += 2; }
        else bytes.push(C_ESCAPES[next] ?? next.charCodeAt(0));
    }
    return Buffer.from(bytes).toString('utf8');
}

/** The changed files between `base` and `head` (null: the working tree, untracked files too), with added lines. */
export function diffOf(root, base, head = null) {
    let mergeBase;
    try {
        mergeBase = String(git(root, ['merge-base', base, head ?? 'HEAD'])).trim();
    } catch (err) {
        throw new Error(`no merge base between ${base} and ${head ?? 'HEAD'} (a shallow clone? fetch more history): ${err.message}`);
    }
    const range = head ? [mergeBase, head] : [mergeBase];
    const changes = new Map();
    const status = String(git(root, ['diff', '--name-status', '-z', '-M', ...range, '--']));
    const parts = status.split('\0').filter(Boolean);
    for (let i = 0; i < parts.length;) {
        const code = parts[i++];
        if (code.startsWith('R')) {
            const oldPath = parts[i++], path = parts[i++];
            changes.set(path, { path, oldPath, status: 'R', added: [] });
        } else {
            const path = parts[i++];
            changes.set(path, { path, oldPath: null, status: code[0], added: [] });
        }
    }
    // Fixed prefixes and unquoted names, whatever the user's git config says; a name
    // with a space ends in a tab. A `+` line counts only inside a hunk, so an added
    // line that reads "++ x" is never taken for a file header.
    const patch = String(git(root, ['-c', 'core.quotePath=false', 'diff', '-U0', '-M', '--no-color', '--no-ext-diff',
        '--src-prefix=a/', '--dst-prefix=b/', ...range, '--']));
    let current = null;
    let inHunk = false;
    for (const line of patch.split('\n')) {
        if (line.startsWith('diff --git ')) { current = null; inHunk = false; }
        else if (!inHunk && line.startsWith('+++ ')) {
            const p = gitUnquote(line.slice(4).replace(/\t$/, '')).replace(/^b\//, '');
            current = changes.get(p) ?? null;
        } else if (line.startsWith('@@')) inHunk = true;
        else if (inHunk && current && line.startsWith('+')) current.added.push(line.slice(1));
    }
    if (!head) {
        const untracked = String(git(root, ['ls-files', '-z', '--others', '--exclude-standard'])).split('\0').filter(Boolean);
        for (const path of untracked) {
            let text = '';
            try {
                // Text only, for the content rules: a picture, an archive, a large export or a
                // pipe adds no line, and is sized before it is read so it costs no memory.
                const file = posix.join(root, path);
                const st = statSync(file);
                if (st.isFile() && st.size <= 2 << 20) {
                    const buf = readFileSync(file);
                    if (!buf.includes(0)) text = buf.toString('utf8');
                }
            } catch { /* unreadable: still a change */ }
            changes.set(path, { path, oldPath: null, status: 'A', added: text ? text.split('\n') : [] });
        }
    }
    return { mergeBase, changes: [...changes.values()] };
}

/** A link the suite's own text makes: it is the file, or sweeps or names it itself (not through a helper or an import). */
const ownLink = (d) => d.kind === 'suite' || (d.depth <= 1 && !d.via);

/**
 * The suites a diff picks: Map(key -> { file, how, depth }), the changed files
 * no suite reads, and `beyond`: suites that reach a changed file only past the
 * limits below, which `deep` lifts.
 *   - A suite is picked when it reaches a changed file within MAX_DEPTH app imports;
 *   - a file more than WIDE suites reach that way (server/database.js, src/api.ts)
 *     picks only the suites whose own text names or sweeps it;
 *   - a slow suite (the browser suites, minutes each and one at a time) only by
 *     its own text.
 * The limits were set by replaying merged PRs against the suites their CI ran
 * red: past them the reds caught barely moved and the run time tripled.
 */
export const MAX_DEPTH = 3;
export const WIDE = 120;
export function selectSuites(map, changes, suiteKeys, { deep = false, slow = new Set() } = {}) {
    const picked = new Map();
    const covered = new Set();
    const beyond = new Set();
    const pick = (key, file, how, depth) => {
        const had = picked.get(key);
        if (!had || depth < had.depth) picked.set(key, { file, how, depth });
    };
    for (const c of changes) {
        for (const rule of CONTENT_RULES) {
            if (!suiteKeys.has(rule.suite) || !rule.files.test(c.path)) continue;
            if (c.added.some((l) => rule.added.test(l))) { pick(rule.suite, c.path, rule.why, 0); covered.add(c.path); }
        }
    }
    for (const c of changes) {
        for (const p of [c.path, c.oldPath].filter(Boolean)) {
            // A path no longer in the tree (deleted, renamed away) still matches the folders and globs a suite sweeps.
            const reach = [...map].map(([key, deps]) => [key, deps.get(p)
                ?? (deps.sweeps ?? []).map((w) => w.pattern.test(p) && { kind: 'sweeps', ...w }).find(Boolean)]).filter(([, d]) => d);
            if (reach.length) covered.add(c.path);
            // A sweep a name replaced still counts when the suite's own text made it.
            const links = (d) => (d.sweep && ownLink(d.sweep) ? [d, d.sweep] : [d]);
            const wide = reach.filter(([, d]) => links(d).some((l) => l.depth <= MAX_DEPTH)).length > WIDE;
            for (const [key, found] of reach) {
                const d = deep ? found : links(found).find((l) => (slow.has(key) || wide ? ownLink(l) : l.depth <= MAX_DEPTH));
                if (!d) { beyond.add(key); continue; }
                const how = d.kind === 'suite' ? 'the suite itself'
                    : d.kind === 'sweeps' ? `reads every file of ${d.what}${d.via ? ` (via ${d.via})` : ''}`
                    : d.via ? `imported via ${d.via}${d.depth > 1 ? `, ${d.depth} imports deep` : ''}` : 'named by the suite';
                pick(key, p, how, d.depth);
            }
        }
    }
    for (const key of ALWAYS) if (suiteKeys.has(key)) pick(key, null, 'every --changed run', 0);
    const uncovered = changes.map((c) => c.path).filter((p) => !covered.has(p));
    for (const k of picked.keys()) beyond.delete(k);
    return { picked, uncovered, beyond };
}

/** Suites the map ties to nothing but their own files: no diff outside them would pick them. */
export function unplaced(map) {
    return [...map].filter(([, deps]) => [...deps.values()].every((d) => d.kind === 'suite' || d.kind === 'missing')).map(([k]) => k);
}
