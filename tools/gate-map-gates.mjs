// tools/gate-map-gates.mjs — what `run-gates.mjs --changed` picks, on small made-up repos.
//
// Run:  node tools/gate-map-gates.mjs   (a few seconds)
//
// tools/lib/gateMap.mjs maps each suite to the files it reads and picks the
// suites a diff touches. A pick it misses is a red that only CI finds, so each
// case below is a commit pair built with git's plumbing (hash-object, mktree,
// commit-tree: no working tree, so a file name may hold a tab or a newline,
// which Windows would refuse on disk), then read the way the runner reads it:
//
//   1. a commit's files are read by name (--list --head): a name holding a
//      newline does not shift the other files' text onto the wrong names;
//   2. a deletion that empties a folder or a glob a suite lists still picks the
//      suite, and a suite listing some other missing folder is not picked;
//   3. a file a browser suite lists itself is still its own link when an app
//      module also imports it, and a folder a helper lists does not shorten a
//      suite's own long import chain to the same file;
//   4. a name git quotes in a patch header (a tab, a newline, a quote) keeps its added
//      lines, so the content rules see them.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMap, diffOf, gitUnquote, loadTree, selectSuites } from './lib/gateMap.mjs';

let pass = 0;
let fail = 0;
const details = [];
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); } else { fail++; console.log(`  FAIL  ${label}`); if (extra) details.push(`${label}:\n${extra}`); }
};

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'gate-map-gates-')));
const ENV = { ...process.env, GIT_AUTHOR_NAME: 'gates', GIT_AUTHOR_EMAIL: 'gates@example.invalid', GIT_COMMITTER_NAME: 'gates', GIT_COMMITTER_EMAIL: 'gates@example.invalid' };

/** A repo of its own, with `commit(files, parent)` building a commit from { path: text }. */
function repo(name) {
    const dir = join(scratch, name);
    const git = (args, input) => {
        const r = spawnSync('git', args, { cwd: dir, input, env: ENV, windowsHide: true });
        if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${String(r.stderr).trim()}`);
        return String(r.stdout).trim();
    };
    spawnSync('git', ['init', '-q', dir], { env: ENV, windowsHide: true });
    const tree = (files) => {
        const here = [];
        const sub = new Map();
        for (const [p, text] of Object.entries(files)) {
            const i = p.indexOf('/');
            if (i < 0) { here.push([p, text]); continue; }
            if (!sub.has(p.slice(0, i))) sub.set(p.slice(0, i), {});
            sub.get(p.slice(0, i))[p.slice(i + 1)] = text;
        }
        const entries = here.map(([n, text]) => `100644 blob ${git(['hash-object', '-w', '--stdin'], text)}\t${n}`);
        for (const [n, f] of sub) entries.push(`040000 tree ${tree(f)}\t${n}`);
        return git(['mktree', '-z'], entries.join('\0') + '\0');
    };
    const commit = (files, parent = null) => git(['commit-tree', tree(files), ...(parent ? ['-p', parent] : []), '-m', 'x']);
    return { dir, commit };
}

/** The suites a diff from `base` to `head` picks, read from `head` as --list --head reads it. */
function picks(r, base, head, suites, opts) {
    const tree = loadTree(r.dir, head);
    const map = buildMap(tree, suites);
    const { changes } = diffOf(r.dir, base, head);
    return { ...selectSuites(map, changes, new Set(suites.map((s) => s.key)), opts), changes };
}

// 1. A name with a newline in a commit's tree.
{
    const r = repo('newline');
    const head = r.commit({ 'a\nx.mjs': 'export const odd = 1;\n', 'a.mjs': 'export const a = 1;\n', 'b.mjs': 'export const b = 2;\n' });
    const tree = loadTree(r.dir, head);
    check('a commit\'s files: a.mjs reads as itself beside a name holding a newline', tree.read('a.mjs') === 'export const a = 1;\n', JSON.stringify(tree.read('a.mjs')));
    check('a commit\'s files: b.mjs reads as itself beside a name holding a newline', tree.read('b.mjs') === 'export const b = 2;\n', JSON.stringify(tree.read('b.mjs')));
}

// 2. A deletion that empties what a suite lists.
{
    const r = repo('emptied');
    const suite = (expr) => `import { readdirSync, globSync } from 'node:fs';\nimport { join } from 'node:path';\nconst ROOT = process.cwd();\nfor (const f of ${expr}) console.log(f);\n`;
    const files = {
        'src/other.ts': 'export const x = 1;\n',
        'src/extensions/README.md': '# extensions\n',
        'tools/folder-gates.mjs': suite("readdirSync(join(ROOT, 'src/extensions'))"),
        'tools/glob-gates.mjs': suite("globSync('src/extensions/*.md')"),
        'tools/elsewhere-gates.mjs': suite("readdirSync(join(ROOT, 'src/plugins'))"),
    };
    const base = r.commit(files);
    const { 'src/extensions/README.md': _gone, ...rest } = files;
    const head = r.commit(rest, base);
    const suites = ['folder', 'glob', 'elsewhere'].map((key) => ({ key, script: `tools/${key}-gates.mjs` }));
    const { picked, uncovered } = picks(r, base, head, suites);
    check('the last file deleted from a folder a suite lists picks that suite', picked.has('folder'), JSON.stringify([...picked.keys()]));
    check('the last file deleted from a glob a suite lists picks that suite', picked.has('glob'), JSON.stringify([...picked.keys()]));
    check('a suite listing another missing folder is not picked', !picked.has('elsewhere'), JSON.stringify([...picked.keys()]));
    check('the deleted file is covered', !uncovered.includes('src/extensions/README.md'), JSON.stringify(uncovered));
}

// 3. A browser suite lists a folder itself, and an app module imports a file in it.
{
    const r = repo('direct-sweep');
    const files = {
        'tools/ui-gates.mjs': "import { readdirSync } from 'node:fs';\nimport { join } from 'node:path';\nconst ROOT = process.cwd();\nfor (const f of readdirSync(join(ROOT, 'src/views'))) console.log(f);\nconsole.log('src/main.ts');\n",
        'src/main.ts': "import { Page } from './views/Page';\nexport const app = Page;\n",
        'src/views/Page.tsx': 'export const Page = 1;\n',
        // A suite whose helper lists the folder, and whose own chain to Page is five imports long.
        'tools/helper-gates.mjs': "import { views } from './lib/views.mjs';\nconsole.log(views, 'src/deep0.ts');\n",
        'tools/lib/views.mjs': "import { readdirSync } from 'node:fs';\nimport { join } from 'node:path';\nexport const views = readdirSync(join(process.cwd(), 'src/views'));\n",
        'src/deep0.ts': "import './deep1';\n",
        'src/deep1.ts': "import './deep2';\n",
        'src/deep2.ts': "import './deep3';\n",
        'src/deep3.ts': "import './views/Page';\n",
    };
    const base = r.commit(files);
    const head = r.commit({ ...files, 'src/views/Page.tsx': 'export const Page = 2;\n' }, base);
    const suites = [{ key: 'ui', script: 'tools/ui-gates.mjs' }, { key: 'helper', script: 'tools/helper-gates.mjs' }];
    const { picked, beyond } = picks(r, base, head, suites, { slow: new Set(['ui']) });
    check('a browser suite picks a file it lists itself, though an app module imports it too', picked.has('ui'), JSON.stringify({ picked: [...picked], beyond: [...beyond] }));
    check('the pick says the suite lists the folder', /reads every file of src\/views\//.test(picked.get('ui')?.how ?? ''), picked.get('ui')?.how);
    check('a folder a helper lists does not shorten a suite\'s long import chain', !picked.has('helper') && beyond.has('helper'), JSON.stringify({ picked: [...picked], beyond: [...beyond] }));
}

// 4. Names git quotes in a patch header.
{
    const r = repo('quoted');
    const odd = ['src/a\tb.tsx', 'src/q"x.tsx', 'src/back\\slash.tsx', 'src/plain.tsx', 'src/café 🙂\tx.tsx', 'src/new\nline.tsx'];
    const base = r.commit(Object.fromEntries(odd.map((p) => [p, 'export const x = 1;\n'])));
    const head = r.commit(Object.fromEntries(odd.map((p) => [p, 'export const x = 1;\nexport const cls = "transition-all";\n'])), base);
    const { changes } = diffOf(r.dir, base, head);
    for (const p of odd) {
        const c = changes.find((x) => x.path === p);
        check(`${JSON.stringify(p)}: its added line is read`, c?.added.includes('export const cls = "transition-all";'), JSON.stringify(c));
    }
    const { picked } = selectSuites(new Map(), changes.filter((c) => c.path === odd[0]), new Set(['accessibility-settings']));
    check('a transition added in a file whose name holds a tab picks accessibility-settings', picked.get('accessibility-settings')?.file === odd[0], JSON.stringify([...picked]));
    // With core.quotePath on (git's default), other bytes come as octal.
    const octal = gitUnquote(['"b/caf', '303', '251', 't"'].join(String.fromCharCode(92)));
    check('an octal-escaped name decodes to its UTF-8 text', octal === 'b/café\t', JSON.stringify(octal));
}

// 5. A deletion at the top of the tree.
{
    const r = repo('toplevel');
    const files = {
        'CHANGELOG.md': '# changes\n',
        'extras/only.md': '# only\n',
        'src/x.ts': 'export const x = 1;\n',
        'tools/names-gates.mjs': "import { readFileSync } from 'node:fs';\nimport { join } from 'node:path';\nconsole.log(readFileSync(join(process.cwd(), 'CHANGELOG.md'), 'utf8'));\n",
        'tools/lists-gates.mjs': "import { readdirSync } from 'node:fs';\nimport { join } from 'node:path';\nconsole.log(readdirSync(join(process.cwd(), 'extras')));\n",
        'tools/other-gates.mjs': "console.log('NOTES.md');\n",
    };
    const base = r.commit(files);
    const { 'CHANGELOG.md': _log, 'extras/only.md': _only, ...rest } = files;
    const head = r.commit(rest, base);
    const suites = ['names', 'lists', 'other'].map((key) => ({ key, script: `tools/${key}-gates.mjs` }));
    const { picked, uncovered } = picks(r, base, head, suites);
    check('a deleted top-level file picks the suite that names it', picked.has('names'), JSON.stringify([...picked.keys()]));
    check('a deleted top-level folder picks the suite that lists it', picked.has('lists'), JSON.stringify([...picked.keys()]));
    check('a suite naming another top-level file is not picked', !picked.has('other'), JSON.stringify([...picked.keys()]));
    check('both deleted files are covered', uncovered.length === 0, JSON.stringify(uncovered));
}

try { rmSync(scratch, { recursive: true, force: true }); } catch { /* best effort */ }
console.log(`\n${pass} passed, ${fail} failed`);
if (details.length) console.log(`\n${details.join('\n\n')}`);
process.exit(fail ? 1 : 0);
