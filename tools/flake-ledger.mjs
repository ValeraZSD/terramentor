#!/usr/bin/env node
/**
 * tools/flake-ledger.mjs — which suites fail on a Gates run's first attempt and
 * pass on its second, read from GitHub's own records. No model, no PR code.
 *
 *   node tools/flake-ledger.mjs [--days 14] [--repo OWNER/REPO] [--json]
 *       Ranks every cause of a failed first attempt over the last N days: per
 *       suite (from the gate runner's `Failed (N):` list in the job log, not
 *       the job's name) and platform, how often it failed on attempt 1, how
 *       often the same job then passed on attempt 2 (or failed again, or was
 *       never tried again), the first failing line it printed, and the run of
 *       its latest flaky failure.
 *
 *   node tools/flake-ledger.mjs --decide RUN_ID [--repo OWNER/REPO]
 *       Used by .github/workflows/gates-rerun.yml: reads the failed jobs of the
 *       run's first attempt and their logs, prints `rerun=yes` only when every
 *       failure looks like the runner's or the network's (a suite that hung or
 *       died before its count, an install or image pull that broke, a runner
 *       lost) or matches a KNOWN_FLAKY line below, else `rerun=no`. A suite
 *       that printed an ordinary FAIL, a build or type error, or anything this
 *       file cannot read is not re-run: running it again would fail the same
 *       way. With GITHUB_STEP_SUMMARY set it writes its reasons there.
 *
 * The token is GH_TOKEN or GITHUB_TOKEN, else `gh auth token`. Job logs are
 * downloaded once and kept, as what this file read from them, under the
 * system's temp folder (a finished job's log never changes).
 *
 * Every log line is data: nothing in one is run, and a pull request that
 * prints a known flaky line on purpose wins one re-run of its own failed jobs,
 * which fail again.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Assertion lines that fail now and then on a runner and pass when the same
 * commit runs again, each until its suite is fixed at the cause. An entry
 * matches the suite (null: any suite) AND the first FAIL line the suite printed.
 * Each was flaky at least once in the ledger of 2 to 16 Dec 2026 (`node
 * tools/flake-ledger.mjs --days 14`); remove an entry with its fix.
 */
export const KNOWN_FLAKY = [
    { suite: 'tools/new-course-gates.mjs', line: /two drops read in one tick|links over the 100 a course takes are left out/ },
    { suite: 'tools/still-first-gates.mjs', line: /held under Play|redraw(n)? at a new width|playing, the picture runs uncovered|plays (after its Play|when it lands)|a key on the stage asks nothing|made without a press .*arrives still/ },
    { suite: 'tools/perf-budget-gates.mjs', line: /: \d+ ms of \d+ ms \(\d+%\) — over its budget by \d+ ms$/ },
    { suite: 'tools/start-lock-gates.mjs', line: /the server releases its lock when it stops|found it and left/ },
    { suite: 'tools/schedule-bounds-gates.mjs', line: /^FAIL {2}honest walks are taken: .*: timeout \/ null/ },
    { suite: 'tools/panel-fit-gates.mjs', line: /with room to spare the panel and sidebar keep their stored widths/ },
    { suite: 'tools/provenance-gates.mjs', line: /answer from before (it|an update) (still )?does not win/ },
    { suite: 'tools/stream-stall-gates.mjs', line: /the stream ends on the abort, not at the limit/ },
    { suite: 'tools/live-helper-gates.mjs', line: /while the window changes, its pictures keep coming/ },
    { suite: 'tools/atlas-gates.mjs', line: /it finishes promptly rather than degrading to quadratic/ },
    { suite: 'tools/visual-author-gates.mjs', line: /moving lines and \d+ labels finish within \d+ s|nested groups, under the size cap, are judged within \d+ s/ },
    { suite: 'tools/first-lessons-gates.mjs', line: /the topics it already has are taught while it fetches their links/ },
    // A browser that never came up is the runner's doing, in whichever suite started it.
    { suite: null, line: /did not open a DevTools port/ },
];

// ------------------------------------------------------------------ reading a log

const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z ?/;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;

/** A job log as plain lines: no timestamps, no colour codes. */
export function logLines(text) {
    return String(text).replace(/\r/g, '').split('\n').map((l) => l.replace(STAMP, '').replace(ANSI, ''));
}

/**
 * The suites a gate run says failed, from tools/run-gates.mjs's output: its
 * closing `Failed (N):` list, and for each suite its `FAIL  <suite>  <ms>  <count>`
 * line, whether it was stopped at its time limit, and the first assertion line
 * it printed with FAIL in it.
 */
export function failedSuites(lines) {
    const at = lines.findLastIndex((l) => /^Failed \(\d+\):$/.test(l));
    if (at < 0) return null;
    const names = [];
    for (let i = at + 1; i < lines.length && /^ {2}\S/.test(lines[i]); i += 1) names.push(lines[i].trim());
    return names.map((suite) => {
        const head = lines.findIndex((l) => l.startsWith('FAIL  ') && l.slice(6).trimStart().startsWith(`${suite} `));
        let end = lines.length;
        for (let i = head + 1; i < lines.length; i += 1) {
            if (/^(PASS|FAIL) {2}\S/.test(lines[i]) || /^(Slowest \d+|Failed \(\d+\)):$/.test(lines[i])) { end = i; break; }
        }
        const block = head < 0 ? [] : lines.slice(head + 1, end);
        const count = head < 0 ? '' : lines[head].trim().split(/\s+/).pop();
        const first = block.find((l) => /^\s*(FAIL|not ok)\b/.test(l) || /✗/.test(l)) || block.find((l) => /\b(Error|error)\b/.test(l)) || '';
        return {
            suite,
            count,
            timedOut: block.some((l) => /^ {6}still running after \d+s: stopped/.test(l)),
            // Died on its own code, not the runner: a second run dies the same way.
            broken: block.some((l) => BROKEN.test(l.slice(0, 2000))),
            first: first.trim().slice(0, 240),
        };
    });
}

const BROKEN = /\b(SyntaxError|ReferenceError|ERR_MODULE_NOT_FOUND)\b|does not provide an export named|Cannot find (module|package)/;

// Read only from `##[error]` lines. A suite could print one on purpose; the
// most that buys is one re-run of a job that then fails again.
const RUNNER_LOST = [
    /The runner has received a shutdown signal/,
    /lost communication with the server/i,
    /The hosted runner .* lost/i,
    /exceeded the maximum execution time/,
    /No space left on device/,
];
const NETWORK = [
    /\bE(PERM|BUSY|NOTEMPTY|CONNRESET|TIMEDOUT|AI_AGAIN)\b.*(npm|rmdir|unlink|registry|fetch)/i,
    /npm (ERR!|error) (code )?(ECONNRESET|ETIMEDOUT|EAI_AGAIN|EPERM|EBUSY)/i,
    /failed to (fetch oauth token|authorize|resolve source metadata)/,
    /(toomanyrequests|429 Too Many Requests|50[234] (Bad Gateway|Service Unavailable|Gateway Time-?out))/i,
    /TLS handshake timeout|i\/o timeout|connection reset by peer/,
];

/**
 * The jobs whose failure says nothing about a suite: the two that only sum up
 * the shards, and Test growth, whose refusal is fixed in the description and
 * passes on the second attempt.
 */
const NOT_A_TEST = /^(?:Node \d+ on |Test growth$)/;

/**
 * Why one failed job failed, as causes with a key the ledger counts by and a
 * `flaky` verdict for the re-run: true (the runner's or network's doing, or a
 * known flaky line), false (a deterministic failure) or null (not readable).
 */
export function jobCauses({ name, conclusion = 'failure', steps = [], log = '' }) {
    if (NOT_A_TEST.test(name)) return { rollup: true, causes: [] };
    const lines = logLines(log);
    const errors = lines.filter((l) => l.startsWith('##[error]'));
    const failedStep = (steps.find((s) => s.conclusion === 'failure') || {}).name || '';
    const lost = errors.find((l) => RUNNER_LOST.some((re) => re.test(l)));
    // A job that lists no steps tells nothing: never re-run on it.
    if (!lost && conclusion === 'failure' && !steps.length) return { causes: [{ key: 'job with no steps listed', flaky: null, first: lastError(lines) }] };
    // A job stopped at its time limit, or one whose steps all passed.
    if (lost || conclusion !== 'failure' || !failedStep) {
        return { causes: [{ key: 'runner lost or timed out', flaky: true, first: lost ? lost.slice(9, 249) : `${conclusion}, no step failed` }] };
    }
    if (failedStep === 'Guard suites') {
        const suites = failedSuites(lines);
        if (!suites || !suites.length) return { causes: [{ key: 'gate runner (no Failed list)', flaky: null, first: lastError(lines) }] };
        return {
            causes: suites.map((s) => {
                const why = s.timedOut ? 'stopped at its time limit' : s.count !== '?' ? '' : s.broken ? 'broke before its count' : 'exited before its count';
                return judge({ key: s.suite, died: why !== '' && !s.broken, line: s.first, first: why ? `${why}${s.first ? `; ${s.first}` : ''}` : s.first });
            }),
        };
    }
    const net = stepLines(lines).find((l) => NETWORK.some((re) => re.test(l.slice(0, 2000))));
    if (net) return { causes: [{ key: `${failedStep}: network or file lock`, flaky: true, first: net.trim().slice(0, 240) }] };
    return { causes: [{ key: `step: ${failedStep}`, flaky: false, first: lastError(lines) }] };
}

/** A failed suite's verdict: flaky when it died before its count or printed a KNOWN_FLAKY line. */
function judge(c) {
    if (!('died' in c)) return c;
    const known = KNOWN_FLAKY.some((k) => (k.suite === null || k.suite === c.key) && k.line.test(c.line));
    return { ...c, flaky: c.died || known, known };
}

/** What the failed step printed, up to its error: the step is the last `##[group]Run` before the job's first error. */
function stepLines(lines) {
    const err = lines.findIndex((l) => l.startsWith('##[error]'));
    const end = err < 0 ? lines.length : err;
    const start = lines.slice(0, end).findLastIndex((l) => l.startsWith('##[group]Run '));
    const body = start < 0 ? -1 : lines.findIndex((l, i) => i > start && l.startsWith('##[endgroup]'));
    return body < 0 || body > end ? [] : lines.slice(body + 1, end).filter((l) => !l.startsWith('##['));
}

/** The failed step's own error line, else the first line it printed. */
function lastError(lines) {
    const err = lines.find((l) => l.startsWith('##[error]'));
    const own = err && !/^##\[error\]Process completed/.test(err) ? err.slice(9) : '';
    return (own || stepLines(lines).find((l) => l.trim()) || '').trim().slice(0, 240);
}

const platformOf = (name) => (/windows/i.test(name) ? 'windows' : /ubuntu|linux/i.test(name) ? 'linux' : /docker/i.test(name) ? 'linux' : '?');

// ------------------------------------------------------------------ GitHub

export function token() {
    if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN) return process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
    // TZ set: without it gh asks Windows for the time zone in a console window of its own.
    try { return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, TZ: process.env.TZ || 'UTC' } }).trim(); } catch { return ''; }
}

function repoName(arg) {
    if (arg) return arg;
    if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8', windowsHide: true }).trim();
    const m = url.match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/);
    if (!m) throw new Error(`cannot tell the repository from ${url}; pass --repo OWNER/REPO`);
    return m[1];
}

export function makeGet(auth) {
    return async function get(path, { text = false } = {}) {
        // A network error, a 429 or a 5xx is tried again after 2 s, then 5 s.
        for (const wait of [2000, 5000, null]) {
            let res;
            try {
                res = await fetch(path.startsWith('http') ? path : `https://api.github.com${path}`, {
                    headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
                    signal: AbortSignal.timeout(60_000),
                });
            } catch (err) {
                if (wait === null) throw err;
                await new Promise((r) => setTimeout(r, wait));
                continue;
            }
            if (res.ok) return text ? res.text() : res.json();
            // A log GitHub no longer keeps (or has not written yet) is an empty one.
            if (text && (res.status === 404 || res.status === 410)) return '';
            if (wait !== null && (res.status === 429 || res.status >= 500)) { await new Promise((r) => setTimeout(r, wait)); continue; }
            throw new Error(`GitHub GET ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
        }
        throw new Error(`GitHub GET ${path}: no answer`);
    };
}

// Bump when what is read from a log changes: the kept readings are then read again.
const PARSER_VERSION = 4;
const cacheDir = join(tmpdir(), 'flake-ledger-cache');

/**
 * A finished job's causes, from its log; what was read is kept on disk by job
 * id, the verdict is not, and neither is a log that came back empty.
 * `logWait` asks once more after that many ms when the log is not there yet.
 */
export async function causesOf(get, repo, job, { cache = true, logWait = 0 } = {}) {
    const file = join(cacheDir, `${job.id}-v${PARSER_VERSION}.json`);
    let out = null;
    if (cache) { try { out = JSON.parse(readFileSync(file, 'utf8')); } catch { /* not kept yet */ } }
    if (!out) {
        const path = `/repos/${repo}/actions/jobs/${job.id}/logs`;
        let log = await get(path, { text: true });
        if (!log && logWait) { await new Promise((r) => setTimeout(r, logWait)); log = await get(path, { text: true }); }
        out = jobCauses({ name: job.name, conclusion: job.conclusion, steps: job.steps, log });
        if (cache && log) { mkdirSync(cacheDir, { recursive: true }); writeFileSync(file, JSON.stringify(out)); }
    }
    return { ...out, causes: out.causes.map(judge) };
}

// A job that did not pass: failed, or stopped at its time limit.
const notPassed = (j) => ['failure', 'timed_out'].includes(j.conclusion);

export async function jobsOf(get, repo, runId, attempt) {
    const out = [];
    for (let page = 1; ; page += 1) {
        const r = await get(`/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`);
        out.push(...r.jobs);
        if (r.jobs.length < 100) return out;
    }
}

async function pool(items, n, fn) {
    const out = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
        while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
    }));
    return out;
}

// ------------------------------------------------------------------ the ledger

async function ledger({ get, repo, days, workflow }) {
    const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    const runs = [];
    for (let page = 1; ; page += 1) {
        const r = await get(`/repos/${repo}/actions/workflows/${workflow}/runs?created=%3E%3D${since}&per_page=100&page=${page}`);
        runs.push(...r.workflow_runs);
        if (r.workflow_runs.length < 100) break;
    }
    const looked = runs.filter((r) => r.status === 'completed');
    // A run whose first attempt failed: re-run (attempt > 1) or failed and left.
    const failedFirst = looked.filter((r) => r.run_attempt > 1 || r.conclusion === 'failure');
    const rows = new Map();
    const row = (key, platform) => {
        const k = `${key}\u0000${platform}`;
        if (!rows.has(k)) rows.set(k, { key, platform, failed: 0, passedOnRetry: 0, failedAgain: 0, noRetry: 0, noVerdict: 0, first: '', lastFlakyRun: null, lastAt: '', lines: {} });
        return rows.get(k);
    };
    let firstAttemptsFailed = 0;
    await pool(failedFirst, 4, async (run) => {
        const one = await jobsOf(get, repo, run.id, 1);
        const failed = one.filter((j) => notPassed(j) && !NOT_A_TEST.test(j.name));
        if (!failed.length) return;
        firstAttemptsFailed += 1;
        const two = run.run_attempt > 1 ? await jobsOf(get, repo, run.id, 2) : null;
        for (const job of failed) {
            const { causes } = await causesOf(get, repo, job);
            const again = two && two.find((j) => j.name === job.name);
            let againKeys = null;
            if (again && notPassed(again)) againKeys = new Set((await causesOf(get, repo, again)).causes.map((c) => c.key));
            for (const c of causes) {
                const r = row(c.key, platformOf(job.name));
                r.failed += 1;
                if (!r.first && c.first) r.first = c.first;
                let verdict;
                if (!two) verdict = 'noRetry';
                else if (!again || !(again.conclusion === 'success' || notPassed(again))) verdict = 'noVerdict';
                else if (again.conclusion === 'success' || !againKeys.has(c.key)) verdict = 'passedOnRetry';
                else verdict = 'failedAgain';
                r[verdict] += 1;
                if (verdict === 'passedOnRetry') {
                    // The same line with other numbers in it is one line.
                    const line = (c.first || '(no line)').replace(/\d+/g, 'N');
                    r.lines[line] = (r.lines[line] || 0) + 1;
                    if (run.created_at > r.lastAt) { r.lastAt = run.created_at; r.lastFlakyRun = run.html_url; r.first = c.first || r.first; }
                }
            }
        }
    });
    const ranked = [...rows.values()].sort((a, b) => b.passedOnRetry - a.passedOnRetry || b.failed - a.failed || a.key.localeCompare(b.key));
    return { repo, workflow, since, runs: looked.length, firstAttemptsFailed, retried: looked.filter((r) => r.run_attempt > 1).length, rows: ranked };
}

function table(l) {
    const head = `${l.workflow} on ${l.repo} since ${l.since}: ${l.runs} finished runs, ${l.firstAttemptsFailed} with a failed first attempt, ${l.retried} run again.\n` +
        'Flaky = failed on attempt 1, the same job passed on attempt 2.\n\n';
    const cols = ['flaky', 'again', 'left', 'n/a', 'failed', 'platform', 'cause'];
    const body = l.rows.map((r) => [r.passedOnRetry, r.failedAgain, r.noRetry, r.noVerdict, r.failed, r.platform, r.key]);
    const w = cols.map((c, i) => Math.max(c.length, ...body.map((b) => String(b[i]).length)));
    const fmt = (cells) => cells.map((c, i) => (i < 5 ? String(c).padStart(w[i]) : String(c).padEnd(w[i]))).join('  ').trimEnd();
    const lines = [fmt(cols), ...body.map(fmt)];
    const firsts = l.rows.filter((r) => r.passedOnRetry).map((r) => {
        const seen = Object.entries(r.lines).sort((a, b) => b[1] - a[1]).map(([t, n]) => `      ${n}x ${t}`);
        return `  ${r.key} (${r.platform}), latest ${r.lastAt.slice(0, 10)} ${r.lastFlakyRun}\n${seen.join('\n')}`;
    });
    return `${head}${lines.join('\n')}\n\nflaky = passed on retry, again = failed again, left = never retried, n/a = retry cancelled\n\nWhat each flaky one printed when it failed (digits as N), and its latest flaky run:\n${firsts.join('\n')}\n`;
}

// ------------------------------------------------------------------ the re-run decision

export function decision(jobs) {
    const failures = jobs.filter((j) => !j.rollup);
    if (!failures.length) return { rerun: false, why: 'no failed job that runs a suite' };
    const all = failures.flatMap((j) => j.causes.map((c) => ({ ...c, job: j.name })));
    const blocking = all.filter((c) => c.flaky !== true);
    return { rerun: blocking.length === 0, causes: all, why: blocking.length ? 'a failure that a second run would repeat' : 'every failure looks like the runner, the network, or a known flaky line' };
}

// Log text in the summary is shown as text: a line a pull request printed
// becomes no link, picture, mention or markup, and none runs long.
const plain = (s) => String(s).replace(/[`<>[\]()!@*_|\\#:]/g, ' ').slice(0, 200);

async function decide({ get, repo, runId }) {
    let d;
    try {
        const one = await jobsOf(get, repo, runId, 1);
        const failed = one.filter((j) => notPassed(j) && !NOT_A_TEST.test(j.name));
        const jobs = [];
        for (const job of failed) jobs.push({ name: job.name, ...(await causesOf(get, repo, job, { cache: false, logWait: 15_000 })) });
        d = decision(jobs);
    } catch (err) {
        // GitHub did not answer: nothing is re-run, and the summary says why.
        d = { rerun: false, why: `the run could not be read (${plain(err.message)})` };
    }
    const md = ['', `Re-run: **${d.rerun ? 'yes' : 'no'}**, ${d.why}.`, ''];
    for (const c of d.causes || []) {
        const verdict = c.flaky === true ? (c.known ? 'known flaky' : 'flaky') : c.flaky === false ? 'real' : 'unreadable';
        md.push(`- ${verdict}: ${plain(c.job)}, ${plain(c.key)}${c.first ? `: ${plain(c.first)}` : ''}`);
    }
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md.join('\n')}\n`);
    process.stderr.write(`${md.join('\n')}\n`);
    return d;
}

// ------------------------------------------------------------------ command line

async function main(argv) {
    const opts = { days: 14, repo: null, json: false, decide: null, workflow: 'gates.yml' };
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (a === '--days') opts.days = Number(argv[++i]);
        else if (a === '--repo') opts.repo = argv[++i];
        else if (a === '--workflow') opts.workflow = argv[++i];
        else if (a === '--json') opts.json = true;
        else if (a === '--decide') opts.decide = argv[++i];
        else throw new Error(`unknown argument ${a}\nusage: node tools/flake-ledger.mjs [--days N] [--repo OWNER/REPO] [--json] | --decide RUN_ID`);
    }
    if (!(opts.days > 0)) throw new Error('--days takes a number above 0');
    const get = makeGet(token());
    const repo = repoName(opts.repo);
    if (opts.decide) {
        if (!/^\d+$/.test(opts.decide)) throw new Error('--decide takes a run id');
        const d = await decide({ get, repo, runId: opts.decide });
        process.stdout.write(`rerun=${d.rerun ? 'yes' : 'no'}\n`);
        return;
    }
    const l = await ledger({ get, repo, days: opts.days, workflow: opts.workflow });
    process.stdout.write(opts.json ? `${JSON.stringify(l, null, 2)}\n` : table(l));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
    main(process.argv.slice(2)).catch((e) => { process.stderr.write(`${e.message}\n`); process.exit(1); });
}
