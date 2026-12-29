// tools/ci-shard-gates.mjs — CI's shards run every suite, each exactly once.
//
// Run:  node tools/ci-shard-gates.mjs   (a few seconds)
//
// .github/workflows/gates.yml splits `npm test` over several runners per
// platform (tools/run-gates.mjs --shard), and a job per platform passes only
// when all of that platform's shards passed. A split like that fails quietly:
// a suite in no shard, or a shard missing from one platform, leaves every
// check green while the suite never runs. So:
//
//   1. The suites, by this file's own reading of tools/ (not the runner's
//      list): every `*-gates.mjs` but the runner itself, and every `*harness`
//      folder with a run.mjs. Each is listed by exactly one shard, the union is
//      what a plain `npm test` runs, and the axe shard is axe-gates alone.
//      `browser` and `rest` name the browser shards and the rest's two halves
//      together, and neither half takes most of the rest.
//   2. --shard runs what it lists: on the runner's own fixtures, a shard runs
//      its suites and nothing else; an unknown shard and a shard with no suite
//      in it are refused rather than passing by running nothing.
//   3. gates.yml: on each platform every shard has a runner and runs the suites
//      with --shard; each step around the suites (types, parse, link, build,
//      the README pictures, the zip budget) runs on exactly one shard; the two
//      checks a merge needs are named `Node 24 on <platform>`, wait for that
//      platform's shards even when one failed, and pass only on success; a newer
//      push cancels a pull request's run, never a run on main.
//   4. gates-rerun.yml re-runs failed jobs once, from the first attempt only,
//      and only when tools/flake-ledger.mjs says they look flaky, with a token
//      that can do that and read the repository, checking out nothing but
//      main's copy of that one file.
//   5. The other pull-request workflows cancel only pull-request runs.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { judge } from './lib/serverTypes.mjs';

const toolsDir = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = join(toolsDir, '..');
const runner = join(toolsDir, 'run-gates.mjs');
const workflows = join(repoRoot, '.github', 'workflows');

let pass = 0, fail = 0;
const details = [];
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}`); if (extra) details.push(`--- ${label}\n${extra}`); }
};

/** The shard names CI uses; this gate's own copy, so a renamed shard fails here. */
const SHARDS = ['axe', 'browser-scroll', 'browser-layout', 'browser-other', 'rest-1', 'rest-2'];
/** The names that stand for several shards, as a runner's matrix value may use them. */
const GROUPS = { browser: ['browser-scroll', 'browser-layout', 'browser-other'], rest: ['rest-1', 'rest-2'] };
const expand = (value) => value.split(',').flatMap((s) => GROUPS[s] ?? [s]);

function runRunner(args, env = {}) {
    const r = spawnSync(process.execPath, [runner, ...args], { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60_000 });
    return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}`, lines: (r.stdout || '').split(/\r?\n/).filter(Boolean) };
}

// =============================================================================================
console.log('\n1. every suite in exactly one shard');

const ownSuites = [
    ...readdirSync(toolsDir).filter((f) => f.endsWith('-gates.mjs') && f !== 'run-gates.mjs').map((f) => `tools/${f}`),
    ...readdirSync(toolsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && d.name.endsWith('harness') && existsSync(join(toolsDir, d.name, 'run.mjs')))
        .map((d) => `tools/${d.name}/run.mjs`),
].sort();
check('this file finds the suites itself: axe-gates, this gate and at least one harness among them',
    ownSuites.includes('tools/axe-gates.mjs') && ownSuites.includes('tools/ci-shard-gates.mjs') && ownSuites.some((s) => s.endsWith('harness/run.mjs')),
    ownSuites.join('\n'));

const byShard = {};
for (const shard of SHARDS) {
    const r = runRunner(['--shard', shard, '--list']);
    byShard[shard] = r.lines;
    check(`--shard ${shard} --list names at least one suite and exits 0`, r.status === 0 && r.lines.length > 0, `${r.status}\n${r.out}`);
}
const seen = new Map();
for (const [shard, items] of Object.entries(byShard)) for (const s of items) seen.set(s, [...(seen.get(s) || []), shard]);
const missing = ownSuites.filter((s) => !seen.has(s));
const doubled = [...seen].filter(([, shards]) => shards.length > 1).map(([s, shards]) => `${s}: ${shards.join(', ')}`);
const unknown = [...seen.keys()].filter((s) => !ownSuites.includes(s));
check('no suite is left out of every shard', missing.length === 0, missing.join('\n'));
check('no suite is in two shards', doubled.length === 0, doubled.join('\n'));
check('the shards list nothing that is not a suite', unknown.length === 0, unknown.join('\n'));
check('the axe shard is axe-gates alone', JSON.stringify(byShard.axe) === JSON.stringify(['tools/axe-gates.mjs']), byShard.axe.join('\n'));
const whole = runRunner(['--list']);
check('a plain run lists exactly the suites the shards share out',
    whole.status === 0 && JSON.stringify([...whole.lines].sort()) === JSON.stringify(ownSuites), `${whole.status}\n${whole.out}`);
check('two shards together list both', runRunner(['--shard', 'axe,browser-scroll', '--list']).lines.length === byShard.axe.length + byShard['browser-scroll'].length);
for (const [group, members] of Object.entries(GROUPS)) {
    const listed = runRunner(['--shard', group, '--list']);
    const union = members.flatMap((s) => byShard[s]).sort();
    check(`--shard ${group} lists exactly the suites of ${members.join(', ')}`,
        listed.status === 0 && JSON.stringify([...listed.lines].sort()) === JSON.stringify(union), `${listed.status}\n${listed.out}`);
}
// The browser shards are placed by hand, by their times on CI's Windows runner: this gate's own
// copy, so a suite moved or a browser suite left out of them fails here until both agree.
const BROWSER_PLACES = {
    'browser-scroll': ['tools/page-scroll-gates.mjs'],
    'browser-layout': ['tools/larger-ui-gates.mjs', 'tools/panel-fit-gates.mjs'],
    'browser-other': ['tools/assistant-scroll-gates.mjs', 'tools/downloaded-course-gates.mjs', 'tools/perf-budget-gates.mjs', 'tools/plan-views-gates.mjs', 'tools/scene3d-gates.mjs', 'tools/waiting-answers-gates.mjs', 'tools/widget-stage-gates.mjs'],
};
for (const [shard, want] of Object.entries(BROWSER_PLACES)) {
    check(`${shard} holds exactly ${want.map((s) => s.slice(6)).join(', ')}`, JSON.stringify([...byShard[shard]].sort()) === JSON.stringify(want), byShard[shard].join('\n'));
}
// The halves are split by a hash of the name, not by hand: a hash that put most suites on one side would bring back the wait.
const [r1, r2] = [byShard['rest-1'].length, byShard['rest-2'].length];
check(`neither half of the rest holds more than 60% of it (${r1} and ${r2})`, Math.max(r1, r2) <= 0.6 * (r1 + r2));

// =============================================================================================
console.log('\n2. --shard runs what it lists');

const scratch = mkdtempSync(join(tmpdir(), 'ci-shard-gates-'));
const lanes = join(toolsDir, 'fixtures', 'run-gates', 'lanes');
const ran = (out) => [...out.matchAll(/^(PASS|FAIL) {2}(\S+) /gm)].map((m) => m[2].replace(/^.*[\\/]/, '')).sort();
const axeRun = runRunner(['--suites-dir', lanes, '--shard', 'axe'], { RUN_GATES_FIXTURE_DIR: scratch });
check('--shard axe runs the axe suite and nothing else', axeRun.status === 0 && JSON.stringify(ran(axeRun.out)) === '["axe-gates.mjs"]', axeRun.out);
const browserRun = runRunner(['--suites-dir', lanes, '--shard', 'browser'], { RUN_GATES_FIXTURE_DIR: scratch });
check('--shard browser runs the other browser suites and nothing else',
    browserRun.status === 0 && JSON.stringify(ran(browserRun.out)) === '["perf-budget-gates.mjs","plan-views-gates.mjs"]', browserRun.out);
// shards/ holds one suite from each browser shard plus axe, so a group, one of its shards
// and axe (never part of the browser group) each give a different answer here.
const shardsDir = join(toolsDir, 'fixtures', 'run-gates', 'shards');
const groupRun = runRunner(['--suites-dir', shardsDir, '--shard', 'browser']);
check('--shard browser runs the suites of all three browser shards, and not axe',
    groupRun.status === 0 && JSON.stringify(ran(groupRun.out)) === '["page-scroll-gates.mjs","panel-fit-gates.mjs","plan-views-gates.mjs"]', groupRun.out);
for (const [shard, want] of [['axe', 'axe-gates.mjs'], ['browser-scroll', 'page-scroll-gates.mjs'], ['browser-layout', 'panel-fit-gates.mjs'], ['browser-other', 'plan-views-gates.mjs']]) {
    const leafRun = runRunner(['--suites-dir', shardsDir, '--shard', shard]);
    check(`--shard ${shard} runs only ${want} of the four`,
        leafRun.status === 0 && JSON.stringify(ran(leafRun.out)) === JSON.stringify([want]), leafRun.out);
}
const bad = runRunner(['--shard', 'axes', '--list']);
check('an unknown shard is refused with exit 2', bad.status === 2, bad.out);
const empty = runRunner(['--suites-dir', join(toolsDir, 'fixtures', 'run-gates', 'basic'), '--shard', 'axe']);
check('a shard with no suite in it fails instead of passing on nothing', empty.status === 1 && !/^PASS/m.test(empty.out), `${empty.status}\n${empty.out}`);

// One suite by name, the way a contributor reruns the one that went red.
const named = runRunner(['--list', 'security', 'dns-pinning-gates', 'tools/axe-gates.mjs', 'harness', 'tools/dock-harness/run.mjs']);
check('suites named on the command line are listed, and nothing else',
    named.status === 0 && JSON.stringify([...named.lines].sort()) === JSON.stringify(['tools/axe-gates.mjs', 'tools/dns-pinning-gates.mjs', 'tools/dock-harness/run.mjs', 'tools/harness/run.mjs', 'tools/security-gates.mjs']),
    `${named.status}\n${named.out}`);
const typo = runRunner(['--list', 'security', 'securty']);
check('a name that matches no suite is refused with exit 2, naming it', typo.status === 2 && /"securty"/.test(typo.out),`${typo.status}\n${typo.out}`);
const namedRun = runRunner(['--suites-dir', join(toolsDir, 'fixtures', 'run-gates', 'basic'), 'pass']);
check('a named suite runs alone', namedRun.status === 0 && JSON.stringify(ran(namedRun.out)) === '["pass-gates.mjs"]', namedRun.out);
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* best effort */ }

// =============================================================================================
console.log('\n3. gates.yml');

// LF whatever the checkout: a Windows clone has CRLF.
const readYml = (name) => readFileSync(join(workflows, name), 'utf8').replace(/\r\n/g, '\n');
const gates = readYml('gates.yml');
const jobsText = gates.slice(gates.indexOf('\njobs:\n'));
/** Each job's block, by id. */
const jobs = Object.fromEntries(jobsText.split(/\n(?= {2}[a-z][a-z0-9-]*:\n)/).slice(1).map((b) => [/^ {2}([a-z0-9-]+):/.exec(b)[1], b]));
/** The steps of a job, each { name, if, text }. */
const stepsOf = (job) => (job.split(/\n {6}- /).slice(1)).map((text) => ({
    name: (/(?:^|\n {8})name: (.+)/.exec(text) || [])[1]?.trim() || '',
    if: (/\n {8}if: (.+)/.exec(text) || [])[1]?.trim() || '',
    text,
}));
/** Which of the given shards a step's `if:` lets it run on. Only the forms this file uses are understood. */
function shardsRunning(cond, shards) {
    if (!cond) return shards;
    const rest = cond.replace(/^always\(\) && /, '');
    const m = /^matrix\.shard (==|!=) '([^']+)'$/.exec(rest);
    if (!m) return null; // a condition this gate cannot read
    return shards.filter((s) => (m[1] === '==' ? s === m[2] : s !== m[2]));
}

const PLATFORMS = [
    { job: 'linux', needs: '[linux, test-growth]', os: 'ubuntu-latest', once: ['Linux package within its size budget'] },
    { job: 'windows', needs: 'windows', os: 'windows-latest', once: ['README pictures match the app'] },
];
const ONCE = ['Types', 'Server parses', 'Server links', 'Frontend builds', 'Performance numbers'];

for (const p of PLATFORMS) {
    const job = jobs[p.job] || '';
    check(`a ${p.job} job runs on ${p.os}`, new RegExp(`\\n {4}runs-on: ${p.os}\\n`).test(job), job);
    const matrixShards = ((/\n {8}shard: \[([^\]]*)\]/.exec(job) || [])[1] || '').split(/,\s*(?=')/).map((v) => v.trim().replace(/^'|'$/g, '')).filter(Boolean);
    const pieces = matrixShards.flatMap(expand);
    check(`${p.job}: every shard has a runner, once (${matrixShards.join(' | ')})`,
        JSON.stringify([...pieces].sort()) === JSON.stringify([...SHARDS].sort()), pieces.join(', '));
    check(`${p.job}: a failing shard does not cancel the others`, /\n {6}fail-fast: false\n/.test(job));
    check(`${p.job}: the matrix keeps the Node floor`, /\n {8}node: \['24'\]\n/.test(job));
    const steps = stepsOf(job);
    const guard = steps.filter((s) => s.name === 'Guard suites');
    check(`${p.job}: the suites run with --shard on every shard`,
        guard.length === 1 && !guard[0].if && /run: npm test -- --shard "\$\{\{ matrix\.shard \}\}"/.test(guard[0].text), guard.map((s) => s.text).join('\n'));
    const where = {};
    for (const name of [...ONCE, ...p.once]) {
        const found = steps.filter((s) => s.name === name);
        const on = found.length === 1 ? shardsRunning(found[0].if, matrixShards) : null;
        where[name] = on?.length === 1 ? { shard: on[0], at: steps.indexOf(found[0]) } : null;
        check(`${p.job}: "${name}" runs on exactly one shard`, on?.length === 1, found.map((s) => `if: ${s.if}`).join('\n') || 'no such step');
    }
    // The server is type-checked beside the frontend.
    const types = steps.find((s) => s.name === 'Types');
    check(`${p.job}: "Types" checks the frontend and the server`,
        Boolean(types) && /\bnpx tsc --noEmit\b/.test(types.text) && /\bnode tools\/check-server-types\.mjs$/m.test(types.text), types?.text || 'no such step');
    // The perf table is the file perf-budget-gates writes: it is on the runner that ran that suite or nowhere.
    const perfShard = Object.keys(byShard).find((s) => byShard[s].includes('tools/perf-budget-gates.mjs'));
    const perfRunner = matrixShards.find((v) => expand(v).includes(perfShard));
    check(`${p.job}: the performance table is printed on the runner that ran perf-budget-gates (${perfRunner})`,
        Boolean(perfRunner) && where['Performance numbers']?.shard === perfRunner, JSON.stringify(where['Performance numbers']));
    // What uses the build runs after it, on its runner.
    const build = where['Frontend builds'];
    for (const name of p.once) {
        check(`${p.job}: "${name}" runs after the build, on the same runner`,
            Boolean(build) && where[name]?.shard === build.shard && where[name].at > build.at, JSON.stringify({ build, [name]: where[name] }));
    }
    // A shard that may fail without failing its job would hand the check a green it did not earn.
    check(`${p.job}: no shard or step may fail without failing its job`, !/continue-on-error/.test(job) && !/\n {4}if:/.test(job));
}

for (const p of PLATFORMS) {
    const name = `Node 24 on ${p.os}`;
    const carriers = Object.entries(jobs).filter(([, b]) => new RegExp(`\\n {4}name: ${name}\\n`).test(b));
    const agg = carriers[0]?.[1] || '';
    check(`exactly one job is the check "${name}"`, carriers.length === 1, carriers.map(([id]) => id).join(', '));
    check(`"${name}" waits for the ${p.job} shards, even when one failed`, agg.includes(`\n    needs: ${p.needs}\n`) && /\n {4}if: always\(\)\n/.test(agg), agg);
    check(`"${name}" passes only when every ${p.job} shard succeeded`,
        new RegExp(`RESULT: \\$\\{\\{ needs\\.${p.job}\\.result \\}\\}`).test(agg) && /\n\s+test "\$RESULT" = success\n/.test(agg), agg);
}
check('no other job carries a check name a merge needs', !Object.entries(jobs).some(([id, b]) => !id.endsWith('-result') && /\n {4}name: Node /.test(b)));

const concurrency = (/\nconcurrency:\n((?: {2}.*\n)+)/.exec(gates) || [])[1] || '';
check('a newer push cancels a pull request\'s run', /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/.test(concurrency), concurrency);
check('…and a run on main is in a group of its own, never cancelled', /group: .*github\.event_name == 'pull_request' && .*pull_request\.number.* \|\| .*github\.run_id/.test(concurrency), concurrency);

// =============================================================================================
console.log('\n4. gates-rerun.yml');

const rerun = readYml('gates-rerun.yml');
const workflowName = (/^name: (.+)$/m.exec(gates) || [])[1];
check('it follows the Gates workflow by its name', new RegExp(`\\n {4}workflows: \\[${workflowName}\\]\\n {4}types: \\[completed\\]\\n`).test(rerun) && /\n {2}workflow_run:\n/.test(rerun), rerun);
check('its token can re-run jobs and read the repository, nothing else', /\npermissions:\n {2}actions: write\n {2}contents: read\n\n/.test(rerun) && (rerun.match(/permissions:/g) || []).length === 1);
const code = rerun.replace(/^\s*#.*$/gm, '');
// Every `uses:`, as a list item or a key further down a step.
const uses = code.match(/^\s*(?:- )?uses:.*$/gm) || [];
const steps = code.slice(code.indexOf('\n    steps:\n')).split(/\n {6}- /).slice(1);
check('it runs nothing from the run it looks at: one checkout, of main\'s log reader alone, without credentials',
    uses.length === 2 && steps.length === 3
    && /^uses: actions\/checkout@[0-9a-f]{40} # v\d+\n {8}with:\n {10}ref: main\n {10}persist-credentials: false\n {10}sparse-checkout: tools\/flake-ledger\.mjs\n {10}sparse-checkout-cone-mode: false\n*$/.test(steps[0])
    && /^uses: actions\/setup-node@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}node-version: '\d+'\n*$/.test(steps[1])
    && /^name: .*\n {8}env:\n/.test(steps[2]) && !/\buses:/.test(steps[2])
    && !/\b(npm|npx|curl|wget|download)\b/.test(code) && (code.match(/\bnode /g) || []).length === 1 && /\$\(node tools\/flake-ledger\.mjs --decide "\$RUN_ID"\)/.test(code), uses.join('\n'));
check('only a first attempt that failed is re-run', /\n {4}if: github\.event\.workflow_run\.conclusion == 'failure' && github\.event\.workflow_run\.run_attempt == 1\n/.test(rerun));
check('it re-runs the failed jobs only', /gh run rerun "\$RUN_ID" --failed\n/.test(rerun));
const script = rerun.slice(rerun.indexOf('        run: |'));
check('event values reach the script through the environment, never pasted into it', script.length > 20 && !script.includes('${{'), script);
check('a pull request\'s older run is not re-run once a newer one exists, matched on branch and repository',
    /if \[ "\$newest" != "\$RUN_ID" \]/.test(script) && /-f branch="\$HEAD_BRANCH"/.test(script)
    && /HEAD_REPO: \$\{\{ github\.event\.workflow_run\.head_repository\.full_name \}\}/.test(rerun) && /\$2 == repo/.test(script), script);
check('the job summary names the failed jobs', /select\(\.conclusion == "failure"\) \| \.name/.test(script) && /GITHUB_STEP_SUMMARY/.test(script));
const asks = script.indexOf('if [ "$verdict" != "rerun=yes" ]; then');
check('a re-run waits for the log reader\'s yes: any other answer leaves the run red',
    asks > 0 && asks < script.indexOf('gh run rerun') && /\n {12}exit 0\n {10}fi\n {10}gh run rerun/.test(script.slice(asks)), script);

// =============================================================================================
console.log('\n5. the other pull-request workflows');

for (const name of ['dco.yml', 'screen-reader.yml']) {
    const text = readYml(name);
    const block = (/\nconcurrency:\n((?: {2}.*\n)+)/.exec(text) || [])[1] || '';
    check(`${name}: cancels only a pull request's older run`,
        /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/.test(block) && /github\.run_id/.test(block), block || 'no concurrency block');
}

// =============================================================================================
console.log('\n6. the server type-check runs wherever the frontend one does');

{
    const checkScript = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).scripts?.check || '';
    check('npm run check checks the frontend, then the server',
        /^tsc --noEmit && node tools\/check-server-types\.mjs$/.test(checkScript), checkScript);
    const release = readYml('release.yml');
    const verify = release.slice(release.indexOf('\n  verify:'), release.indexOf('\n  image-arch:'));
    check('the release verify job type-checks both',
        /\n {6}- run: npx tsc --noEmit && node tools\/check-server-types\.mjs\n/.test(verify), verify.split('\n').filter((l) => l.includes('tsc')).join('\n') || 'no tsc step');
}

{
    // What the server's type check does with TypeScript's answer: a file on the list is
    // left out, and anything else, a file nobody listed or an answer it cannot read, fails.
    const out = ["server/new.js(3,1): error TS2322: Type 'null' is not assignable.", "  Type 'null' is not a string.",
        "server/old.js(1,1): error TS7006: Parameter 'x' implicitly has an 'any' type.", "src/a.ts(1,1): error TS2322: Not this check's.", ''].join('\n');
    const list = ['server/old.js', 'server/typed.js'];
    const r = judge(out, 2, list);
    check('server types: only the error in the unlisted file counts, with its detail line',
        r.errors.length === 1 && r.errors[0] === out.split('\n').slice(0, 2).join('\n'), JSON.stringify(r));
    check('…a listed file with no error left is named', !r.broken && r.clean.join() === 'server/typed.js', JSON.stringify(r));
    check('…an error in the configuration counts', judge('error TS18003: No inputs were found.', 2, list).errors.length === 1);
    check('…and takes no file off the list', judge('error TS18003: No inputs were found.', 2, list).clean.length === 0);
    // TypeScript stops at the first file that does not parse, so nothing else was checked.
    const unparsed = judge('server/old.js(1,7): error TS1134: Variable declaration expected.', 2, list, 2);
    check('…a listed file that does not parse is not a pass, and takes no file off the list', unparsed.broken && unparsed.clean.length === 0, JSON.stringify(unparsed));
    check('…an exit with no error to read, or no exit code, is not a pass', judge('Cannot find module', 1, list).broken && judge('', null, list).broken);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (details.length) console.log(`\n${details.join('\n\n')}`);
process.exitCode = fail ? 1 : 0;
