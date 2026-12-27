#!/usr/bin/env node
/**
 * tools/test-growth.mjs — the gate suites do not grow without a reason a person can read.
 *
 *   node tools/test-growth.mjs --base <rev> [--head <rev>] [--pr <n>] [--body <file>] [--summary <file>]
 *
 * Counts the lines added and removed under the gate paths in git's
 * `<base>...<head>` (head defaults to HEAD): from the merge base to the head,
 * which on a pull request's merge checkout is exactly what the pull request
 * changes. The gate paths are every `tools/*-gates.mjs` but the runner, every
 * `tools/*harness/` folder (together, the suites `tools/run-gates.mjs` finds)
 * and `tools/fixtures/`. A picture or another binary file counts no lines.
 *
 * A change that adds no net gate line and leaves the ceiling alone or lowers
 * it passes. One that adds some passes
 * only when all three hold:
 *
 *   1. its description (--body) has a line that says why, naming a gate file
 *      it changes: `Test growth: tools/x-gates.mjs catches <the bug>`;
 *   2. it adds at most LIMIT net lines: a larger one takes out as many lines
 *      as it adds beyond that, in this change;
 *   3. the suites stay under the ceiling in tools/test-growth.json.
 *
 * The ceiling only goes down: a change that raises it is refused. So the total
 * is bounded, not only each step, and lines a trim takes out are what a new
 * check is written with. A pull request numbered below `fromPr` in that file
 * was open before the rule and is only reported on.
 *
 * Exit 1 when the change is refused, 2 when it could not be judged.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

/** The most net lines one change may add, with its reason. */
const LIMIT = 150;
const CONFIG = 'tools/test-growth.json';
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
        if (['--base', '--head', '--pr', '--body', '--summary'].includes(a)) out[a.slice(2)] = argv[++i];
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
            rows.push({ path: to, from, added: binary ? 0 : linesAt(head, to), removed: 0, binary, isNew: !isFixture(to), isGone: false });
        } else if (from && fromGate && !toGate) {
            rows.push({ path: from, to, added: 0, removed: binary ? 0 : linesAt(mergeBase, from), isNew: false, isGone: !isFixture(from) });
        } else {
            // Within the gate paths the lines stay counted, but a rename between a
            // fixture and a gate file still adds or removes a gate file.
            const fileBefore = st.code !== 'A' && !isFixture(from ?? to);
            const fileAfter = st.code !== 'D' && !isFixture(to);
            const isGone = fileBefore && !fileAfter;
            rows.push({ path: isGone && from ? from : to, from, added, removed, binary, isNew: fileAfter && !fileBefore, isGone });
        }
    }
    return rows;
}

/**
 * Every line under the gate paths at a revision; git counts a binary file as
 * none. Attributes come from the base, as in gateChanges.
 */
function totalLines(rev, attrsFrom) {
    // `<rev>:<path>\0<count>\n` per text file that has a line.
    const rows = git(`--attr-source=${attrsFrom}`, 'grep', '-I', '-c', '-z', '-e', '', rev, '--', 'tools');
    // Read up to the NUL: a name may hold a newline itself.
    return [...rows.matchAll(/([^\0]+)\0(\d+)\n/g)]
        .reduce((sum, [, name, count]) => (isGatePath(name.slice(rev.length + 1)) ? sum + Number(count) : sum), 0);
}

/** Does this path hold a NUL byte at a revision? A path that is gone holds none. */
const hasNul = (rev, path) => git('ls-tree', '--name-only', rev, '--', path) !== '' && git('cat-file', '-p', `${rev}:${path}`).includes('\0');

/** The names of the suites at a revision. */
const suitesAt = (rev) => git('ls-tree', '--name-only', rev, 'tools/').split('\n').filter(isGatePath).map((p) => p.split('/').at(-1));

/** tools/test-growth.json at a revision, or null where the file does not exist yet. */
function configAt(rev) {
    if (!git('ls-tree', '--name-only', rev, '--', CONFIG).trim()) return null;
    const config = JSON.parse(git('show', `${rev}:${CONFIG}`));
    for (const key of ['ceiling', 'fromPr']) {
        if (!Number.isInteger(config[key])) throw new Error(`${CONFIG}: ${key} is not a whole number`);
    }
    return config;
}

/**
 * The description as GitHub shows it, without its comments. `<!--` is plain text
 * in code, after a backslash, and in the middle of a paragraph that never closes
 * it; one that starts a line and is never closed hides the rest.
 */
function shownText(body) {
    const src = body.replace(/\r\n/g, '\n');
    let text = '', at = 0;
    const find = (re, from) => { re.lastIndex = from; return re.exec(src); };
    const take = (end) => { text += src.slice(at, end); at = end; };
    while (at < src.length) {
        const startsLine = /(?:^|\n) {0,3}$/.test(src.slice(Math.max(0, at - 4), at));
        const fence = startsLine && find(/`{3,}(?=[^`\n]*(?:\n|$))|~{3,}/y, at)?.[0];
        const ticks = find(/`+/y, at)?.[0].length;
        // Code and an inline comment end with their paragraph: at a blank line, or at a comment that starts a line.
        const paragraphEnd = () => find(/\n(?=[ \t]*\n| {0,3}<!--)/g, at)?.index ?? src.length;
        if (fence) {
            const close = find(new RegExp(`\\n {0,3}${fence[0]}{${fence.length},}[ \\t]*(?=\\n|$)`, 'g'), at);
            take(close ? close.index + close[0].length : src.length);
        } else if (src.startsWith('<!--', at)) {
            const close = src.indexOf('-->', at + 4);
            if (startsLine && close < 0) return text;
            if (startsLine || (close >= 0 && close < paragraphEnd())) at = close + 3;
            else take(at + 4);
        } else if (ticks) {
            const close = find(new RegExp(`(?<!\`)\`{${ticks}}(?!\`)`, 'g'), at + ticks)?.index ?? Infinity;
            take(close < paragraphEnd() ? close + ticks : at + ticks);
        } else {
            take(at + (src[at] === '\\' ? 2 : 1));
        }
    }
    return text;
}

/**
 * The description's reason, as { reason } or { problem }: a paragraph that
 * starts with `Test growth:`, names a gate file the change touches and says
 * more than the name. When a fixture or a harness file grew, any suite may be
 * named: the one that reads it need not have changed.
 */
function reasonIn(body, rows, suites) {
    const text = shownText(body);
    const reasons = [...text.matchAll(/^[^\w\n]*Test growth\W*:\W*(.+(?:\n.*\S.*)*)/gim)].map((m) => m[1].replace(/\s+/g, ' ').trim());
    if (!reasons.length) return { problem: 'the description does not say why' };
    const names = rows.filter((r) => !r.isGone && !isFixture(r.path)).map((r) => r.path.split('/').at(-1));
    if (rows.some((r) => r.added > r.removed && !r.path.endsWith('-gates.mjs'))) names.push(...suites);
    const words = (reason) => reason.split(/[^\w.-]+/).map((w) => w.replace(/\.$/, ''));
    const named = reasons.map((reason) => ({ reason, name: names.find((n) => words(reason).includes(n)) })).filter((r) => r.name);
    if (!named.length) return { problem: 'its "Test growth:" line names no gate file this pull request changes' };
    const told = named.find((r) => (r.reason.replace(r.name, '').replace('tools/', '').match(/[\p{L}\p{N}-]+/gu) ?? []).length >= 4);
    return told ? { reason: told.reason } : { problem: 'its "Test growth:" line does not say which bug the test catches' };
}

/** Why the change is refused, one sentence each; empty when it passes. */
function refusals({ rows, net, total, before, now, problem, head }) {
    const out = [];
    if (now.ceiling > before.ceiling) out.push(`It raises the ceiling in ${CONFIG} from ${before.ceiling} to ${now.ceiling}; the ceiling only goes down.`);
    // git counts no lines in a file with a NUL byte, so code with one would hide its size.
    const uncounted = rows.filter((r) => r.binary && /\.(?:[cm]?[jt]sx?|json)$/.test(r.path) && hasNul(head, r.path)).map((r) => r.path);
    if (uncounted.length) out.push(`git reads ${uncounted.join(', ')} as binary, so its lines cannot be counted. Take the NUL byte out.`);
    if (net <= 0) return out;
    if (problem) out.push(`It adds ${net} net lines and ${problem}. Add a line such as "Test growth: tools/<suite>-gates.mjs catches <the bug, and where it was seen>", then re-run the failed jobs or push a commit.`);
    if (net > LIMIT) out.push(`It adds ${net} net lines; one pull request may add ${LIMIT}. Take ${net - LIMIT} lines out in this change: a check that only reads one component's source as text is the first to go.`);
    const ceiling = Math.min(before.ceiling, now.ceiling);
    if (total > ceiling) out.push(`The suites would hold ${total} lines and the ceiling is ${ceiling}. Take out as many lines as it adds.`);
    return out;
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

/** The change's counts as markdown, for the log and the run's summary page. */
function render(rows, { added, removed, net }, keepBarUrl) {
    const fresh = rows.filter((r) => r.isNew);
    const gone = rows.filter((r) => r.isGone);
    const heading = '### Test growth\n\n';
    if (net <= 0 && fresh.length === 0) {
        const files = gone.length ? `, ${gone.length} gate file${gone.length === 1 ? '' : 's'} removed` : ', no new gate file';
        return `${heading}Gate suites: +${added} / -${removed} lines (net ${signed(net)})${files}.\n`;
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
    return `${lines.join('\n')}\n`;
}

function main(opts) {
    const server = process.env.GITHUB_SERVER_URL, repo = process.env.GITHUB_REPOSITORY;
    const keepBarUrl = server && repo ? `${server}/${repo}/blob/main/CONTRIBUTING.md#which-tests-stay` : 'CONTRIBUTING.md#which-tests-stay';
    const rows = gateChanges(opts.base, opts.head);
    const added = rows.reduce((s, r) => s + r.added, 0);
    const removed = rows.reduce((s, r) => s + r.removed, 0);
    const net = added - removed;
    const now = configAt(opts.head);
    if (!now) throw new Error(`${CONFIG} is missing`);
    const before = configAt(opts.base) ?? now;
    const total = totalLines(opts.head, git('merge-base', opts.base, opts.head).trim());
    const { reason, problem } = reasonIn(opts.body ? readFileSync(opts.body, 'utf8') : '', rows, suitesAt(opts.head));
    const refused = refusals({ rows, net, total, before, now, problem, head: opts.head });
    // The base's number decides: a change cannot move itself out of the rule.
    const reportOnly = Number(opts.pr ?? Infinity) < before.fromPr;

    let markdown = render(rows, { added, removed, net }, keepBarUrl);
    markdown += `\nAll gate suites: ${total} lines, ceiling ${Math.min(before.ceiling, now.ceiling)}.\n`;
    if (net > 0 && reason) markdown += `\nReason given: ${code(reason)}\n`;
    if (refused.length) {
        markdown += `\n${reportOnly ? 'Not refused, because this pull request was open before the rule. It would be:' : '**Refused.**'}\n\n`
            + `${refused.map((r) => `- ${r}`).join('\n')}\n`;
    }
    process.stdout.write(markdown);
    if (opts.summary) appendFileSync(opts.summary, `${markdown}\n`);
    if (!refused.length) return 0;
    console.log(`::${reportOnly ? 'notice' : 'error'} title=Test growth::${escapeCommand(refused.join(' '))}`);
    return reportOnly ? 0 : 1;
}

try { process.exitCode = main(args(process.argv.slice(2))); } catch (e) { console.error(`test-growth: ${e.message}`); process.exitCode = 2; }
