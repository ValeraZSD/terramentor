#!/usr/bin/env node
/**
 * tools/test-growth.mjs — what a pull request adds to the gate suites. It reports; it never fails.
 *
 *   node tools/test-growth.mjs --base <rev> [--head <rev>] [--summary <file>]
 *
 * Counts the lines added and removed under the gate paths in git's
 * `<base>...<head>` (head defaults to HEAD): from the merge base to the head,
 * which on a pull request's merge checkout is exactly what the pull request
 * changes. The gate paths are every `tools/*-gates.mjs` but the runner, every
 * `tools/*harness/` folder (together, the suites `tools/run-gates.mjs` finds)
 * and `tools/fixtures/`.
 *
 * When the net is more than NOTE_LINES, or the change adds a gate file (new
 * under the gate paths, or renamed into them from elsewhere or from a fixture;
 * a fixture counts its lines but is no gate file), it prints a
 * GitHub notice and a note that names the files and points at the keep bar in
 * CONTRIBUTING.md; otherwise one line with what it counted. The text goes to
 * stdout and, with --summary, is appended to that file (the job summary).
 *
 * Exit 1 only when git cannot read the range. The Gates step turns that into a
 * warning, so this never turns a check red.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

const NOTE_LINES = 150;
const MAX_ROWS = 20;

/** Is this repo-relative path part of the gate suites? */
function isGatePath(path) {
    if (/^tools\/[^/]+-gates\.mjs$/.test(path)) return path !== 'tools/run-gates.mjs';
    return /^tools\/[^/]*harness\//.test(path) || isFixture(path);
}

/** A fixture's lines count toward the suites, but it is no gate file of its own. */
function isFixture(path) {
    return path.startsWith('tools/fixtures/');
}

function args(argv) {
    const out = { head: 'HEAD' };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--base' || a === '--head' || a === '--summary') out[a.slice(2)] = argv[++i];
        else throw new Error(`unknown argument ${a}`);
    }
    if (!out.base) throw new Error('--base <rev> is required');
    return out;
}

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

/** Lines in a file at a revision, counted as git's numstat counts them. */
function linesAt(rev, path) {
    const text = execFileSync('git', ['cat-file', '-p', `${rev}:${path}`], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (!text) return 0;
    return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/**
 * One row per gate file the range touches: { path, added, removed, isNew, isGone }.
 * From `git diff --numstat -z -M`: a plain entry is `added\tremoved\tpath\0`, a rename is
 * `added\tremoved\t\0old\0new\0`, a binary file has `-` for both counts.
 */
function gateChanges(base, head) {
    const mergeBase = git('merge-base', base, head).trim();
    // Attributes come from the base: a `-diff` the change itself adds for a gate
    // file would otherwise turn its lines into an uncounted binary entry.
    const attrs = `--attr-source=${mergeBase}`;
    const raw = git(attrs, 'diff', '--numstat', '-z', '-M', mergeBase, head);
    const status = new Map();
    {
        const parts = git(attrs, 'diff', '--name-status', '-z', '-M', mergeBase, head).split('\0');
        for (let i = 0; i < parts.length - 1;) {
            const code = parts[i++];
            if (/^[RC]/.test(code)) { const from = parts[i++], to = parts[i++]; status.set(to, { code: code[0], from }); }
            else status.set(parts[i++], { code: code[0] });
        }
    }
    const rows = [];
    const parts = raw.split('\0');
    for (let i = 0; i < parts.length - 1;) {
        // Split at the first two tabs only: a path may hold a tab itself.
        const m = /^([^\t]*)\t([^\t]*)\t([\s\S]*)$/.exec(parts[i++]);
        if (!m) throw new Error(`unexpected numstat entry ${JSON.stringify(parts[i - 1])}`);
        const [, a, r, p] = m;
        let from = null, to = p;
        if (p === '') { from = parts[i++]; to = parts[i++]; }
        const binary = a === '-';
        const added = binary ? 0 : Number(a), removed = binary ? 0 : Number(r);
        const toGate = isGatePath(to), fromGate = from ? isGatePath(from) : toGate;
        if (!toGate && !fromGate) continue;
        const st = status.get(to) || { code: 'M' };
        if (from && toGate && !fromGate) {
            // Renamed in from elsewhere: every line of it is new to the suites.
            rows.push({ path: to, from, added: binary ? 0 : linesAt(head, to), removed: 0, isNew: !isFixture(to), isGone: false });
        } else if (from && fromGate && !toGate) {
            rows.push({ path: from, to, added: 0, removed: binary ? 0 : linesAt(mergeBase, from), isNew: false, isGone: !isFixture(from) });
        } else {
            // Within the gate paths the lines stay counted, but a rename between a
            // fixture and a gate file still adds or removes a gate file.
            const fileBefore = st.code !== 'A' && !isFixture(from ?? to);
            const fileAfter = st.code !== 'D' && !isFixture(to);
            const isGone = fileBefore && !fileAfter;
            rows.push({ path: isGone && from ? from : to, from, added, removed, isNew: fileAfter && !fileBefore, isGone });
        }
    }
    return rows;
}

const signed = (n) => (n > 0 ? `+${n}` : String(n));
/**
 * A path as inline code in the summary. Control characters and backslashes
 * show as escapes (a newline would start a line of its own, a stdout line that
 * starts with `::` is a workflow command, and a backslash before `|` would undo
 * its escape); `|` is escaped for the table. A code span ends at a backtick run
 * as long as its delimiter, so a name with backticks gets a longer one.
 */
const code = (p) => {
    const s = p.replace(/[\u0000-\u001f\u007f\\|]/g, (c) => (c === '|' ? '\\|' : `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`));
    const runs = s.match(/`+/g);
    if (!runs) return `\`${s}\``;
    const fence = '`'.repeat(Math.max(...runs.map((r) => r.length)) + 1);
    return `${fence} ${s} ${fence}`;
};
/** A GitHub workflow command's message: these three characters would end or break it. */
const escapeCommand = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

/** { note, markdown }: note is the one-line notice, or null when the change stays under the bar. */
function render(rows, keepBarUrl) {
    const added = rows.reduce((s, r) => s + r.added, 0);
    const removed = rows.reduce((s, r) => s + r.removed, 0);
    const net = added - removed;
    const fresh = rows.filter((r) => r.isNew);
    const gone = rows.filter((r) => r.isGone);
    const heading = '### Test growth\n\n';
    if (net <= NOTE_LINES && fresh.length === 0) {
        const files = gone.length ? `, ${gone.length} gate file${gone.length === 1 ? '' : 's'} removed` : ', no new gate file';
        return {
            note: null,
            markdown: `${heading}Gate suites: +${added} / -${removed} lines (net ${signed(net)})${files}. `
                + `A note appears above ${NOTE_LINES} net lines or with a new gate file.\n`,
        };
    }
    const newFiles = fresh.length ? ` and adds ${fresh.length} gate file${fresh.length === 1 ? '' : 's'}` : '';
    const lines = [
        `${heading}This pull request changes the gate suites by **${signed(net)} lines** (+${added} / -${removed})${newFiles}.`,
        '',
    ];
    if (fresh.length) lines.push(`New: ${fresh.map((r) => `${code(r.path)} (+${r.added})`).join(', ')}.`);
    if (gone.length) lines.push(`Removed: ${gone.map((r) => `${code(r.path)} (-${r.removed})`).join(', ')}.`);
    const sorted = [...rows].sort((x, y) => (y.added - y.removed) - (x.added - x.removed) || x.path.localeCompare(y.path));
    lines.push('', '| file | added | removed |', '|---|---:|---:|');
    for (const r of sorted.slice(0, MAX_ROWS)) lines.push(`| ${code(r.path)} | ${r.added} | ${r.removed} |`);
    if (sorted.length > MAX_ROWS) lines.push(`| and ${sorted.length - MAX_ROWS} more | | |`);
    lines.push(
        '',
        `A fix's proof belongs in the pull request. A new suite or check stays in CI only when it clears the [keep bar](${keepBarUrl}): `
        + 'it catches a realistic regression that the types and the other suites miss, in an area where a bug costs the learner '
        + '(the keep bar lists them). "Tests kept: none" is a normal answer.',
    );
    // The notice is all the run page shows: it names the new files, or else the ones that grew most.
    const named = fresh.length ? fresh : sorted.filter((r) => r.added > r.removed);
    const names = named.slice(0, 5).map((r) => r.path).join(', ') + (named.length > 5 ? `, and ${named.length - 5} more` : '');
    const note = `This pull request changes the gate suites by ${signed(net)} lines${newFiles}${named.length ? ` (${names})` : ''}. `
        + 'Keep bar: CONTRIBUTING.md, "Which tests stay".';
    return { note, markdown: `${lines.join('\n')}\n` };
}

function main() {
    const opts = args(process.argv.slice(2));
    const server = process.env.GITHUB_SERVER_URL, repo = process.env.GITHUB_REPOSITORY;
    const keepBarUrl = server && repo ? `${server}/${repo}/blob/main/CONTRIBUTING.md#which-tests-stay` : 'CONTRIBUTING.md#which-tests-stay';
    const { note, markdown } = render(gateChanges(opts.base, opts.head), keepBarUrl);
    process.stdout.write(markdown);
    if (note) console.log(`::notice title=Test growth::${escapeCommand(note)}`);
    if (opts.summary) appendFileSync(opts.summary, `${markdown}\n`);
}

try { main(); } catch (e) { console.error(`test-growth: ${e.message}`); process.exit(1); }
