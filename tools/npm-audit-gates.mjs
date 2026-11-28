// tools/npm-audit-gates.mjs — the dependency audit can go red, and checks what it says.
//
// Run:  node tools/npm-audit-gates.mjs   (no network, no install; under a second)
//
// .github/workflows/npm-audit.yml needs the registry, so it cannot run here.
// What can be held without it:
//
//   1. The canary's verdict (tools/lib/npmAudit.mjs `judgeCanary`) on the
//      report shapes npm prints: red with the fixture's package at high is the
//      only pass; no report, an error report, the package missing, a lower
//      severity and a zero exit are each a failure.
//   2. The fixture: a lockfile v3 whose only runtime dependency is the
//      canary's package at the canary's version, the same in both files, and
//      that version inside the range of the advisories named here. Neither
//      file is named package.json or package-lock.json, so the dependency
//      graph never reads the fixture as this project's manifest.
//   3. The workflow: weekly and by hand, never on push, so never a required
//      check; one ubuntu job; the canary step before the audit step; the audit
//      runs exactly `npm audit` + AUDIT_ARGS on the repository's own lockfile;
//      nothing is installed; its pull-request trigger lists the canary and the
//      fixture.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AUDIT_ARGS, CANARY, FIXTURE_DIR, judgeCanary } from './lib/npmAudit.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? `\n        ${extra}` : ''}`); }
};

// =============================================================================================
console.log('\n1. the canary passes only on a red audit that names its package');

// The shape `npm audit --json` printed for the fixture on 28 Nov 2026 (npm 11),
// cut to the fields the verdict reads.
const redReport = JSON.stringify({
    auditReportVersion: 2,
    vulnerabilities: {
        lodash: {
            name: 'lodash', severity: 'high', isDirect: true,
            via: [{ name: 'lodash', title: 'Command Injection in lodash', url: 'https://github.com/advisories/GHSA-35jh-r3h4-6jhm', severity: 'high', range: '<4.17.21' }],
            range: '<=4.17.23', nodes: ['node_modules/lodash'], fixAvailable: true,
        },
    },
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0, total: 1 } },
});
const withSeverity = (severity) => {
    const r = JSON.parse(redReport);
    r.vulnerabilities.lodash.severity = severity;
    return JSON.stringify(r);
};

check('red, with the package at high: pass', judgeCanary(1, redReport) === null, judgeCanary(1, redReport));
check('red, with the package at critical: pass', judgeCanary(1, withSeverity('critical')) === null);
check('no report at all (npm crashed, no network before JSON): fail', judgeCanary(1, '') !== null);
check('an error report (registry unreachable): fail',
    /ENOTFOUND|failed/.test(judgeCanary(1, JSON.stringify({ error: { code: 'ENOTFOUND', summary: 'request to https://registry.npmjs.org failed' } })) || ''));
check('a clean report (the advisory database answered nothing): fail',
    judgeCanary(0, JSON.stringify({ auditReportVersion: 2, vulnerabilities: {}, metadata: { vulnerabilities: { total: 0 } } })) !== null);
check('the package reported only as moderate: fail', judgeCanary(1, withSeverity('moderate')) !== null);
check('the package reported at high but the audit exited 0 (the level flag lost): fail', judgeCanary(0, redReport) !== null);
check('the audit is red from high: AUDIT_ARGS carries --audit-level=high', AUDIT_ARGS.includes('--audit-level=high'));
check('the audit reads runtime dependencies only: AUDIT_ARGS carries --omit=dev', AUDIT_ARGS.includes('--omit=dev'));

// =============================================================================================
console.log('\n2. the fixture pins a known-vulnerable version and is not a manifest of this project');

const fixtureFiles = existsSync(FIXTURE_DIR) ? readdirSync(FIXTURE_DIR) : [];
check('the fixture folder holds the two canary files', ['canary.package-lock.json', 'canary.package.json'].every((f) => fixtureFiles.includes(f)), fixtureFiles.join(', '));
const MANIFEST_NAMES = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml'];
check('no file in it carries a name the dependency graph reads', !fixtureFiles.some((f) => MANIFEST_NAMES.includes(f)), fixtureFiles.join(', '));

const readJson = (f) => { try { return JSON.parse(readFileSync(join(FIXTURE_DIR, f), 'utf8')); } catch { return null; } };
const pkg = readJson('canary.package.json');
const lock = readJson('canary.package-lock.json');
check('both files parse', pkg && lock);
check(`the manifest asks for exactly ${CANARY.name} ${CANARY.version}, as a runtime dependency`,
    pkg && JSON.stringify(pkg.dependencies) === JSON.stringify({ [CANARY.name]: CANARY.version }) && !pkg.devDependencies,
    JSON.stringify(pkg?.dependencies));
check('the lockfile is version 3', lock?.lockfileVersion === 3);
const locked = lock?.packages?.[`node_modules/${CANARY.name}`];
check(`the lockfile resolves ${CANARY.name} to ${CANARY.version}, not as dev`, locked?.version === CANARY.version && !locked?.dev, JSON.stringify(locked));
check('the lockfile root asks for what the manifest asks for',
    JSON.stringify(lock?.packages?.['']?.dependencies) === JSON.stringify(pkg?.dependencies));
check('the lockfile holds nothing but the root and the canary',
    lock && Object.keys(lock.packages).sort().join(',') === ['', `node_modules/${CANARY.name}`].join(','));

// The advisories the pin sits inside, as published (github.com/advisories,
// first patched version): both high. A fixture raised past either one loses it.
const ADVISORIES = [
    { id: 'GHSA-35jh-r3h4-6jhm', below: '4.17.21' },
    { id: 'GHSA-p6mc-m468-83gw', below: '4.17.19' },
];
const parts = (v) => v.split('.').map((n) => parseInt(n, 10));
const below = (a, b) => {
    const [x, y] = [parts(a), parts(b)];
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
    return false;
};
for (const a of ADVISORIES) check(`${CANARY.version} is inside ${a.id} (< ${a.below})`, below(CANARY.version, a.below));

// =============================================================================================
console.log('\n3. the workflow runs the canary, then the audit, on a schedule');

const wfPath = join(repoRoot, '.github', 'workflows', 'npm-audit.yml');
const wf = existsSync(wfPath) ? readFileSync(wfPath, 'utf8').replace(/\r\n/g, '\n') : '';
check('.github/workflows/npm-audit.yml exists', wf.length > 0);

const onBlock = (/^on:\n((?:[ \t]+.*\n|\n)*)/m.exec(wf) || [, ''])[1];
check('it runs weekly (a schedule with one cron line)', /^\s{2}schedule:\n\s+- cron: '[^']+'/m.test(onBlock));
check('it runs by hand (workflow_dispatch)', /^\s{2}workflow_dispatch:/m.test(onBlock));
check('it never runs on push, so it is never a required check of main', !/^\s{2}push:/m.test(onBlock));
const prPaths = (/^\s{2}pull_request:\n\s{4}paths:\n((?:\s{6}- .*\n)+)/m.exec(onBlock) || [, ''])[1];
check('a pull request runs it only through a paths list', !/^\s{2}pull_request:/m.test(onBlock) || prPaths.length > 0);
for (const p of ['package-lock.json', '.github/workflows/npm-audit.yml', 'tools/npm-audit-canary.mjs', 'tools/lib/npmAudit.mjs', 'tools/fixtures/npm-audit/**']) {
    check(`the paths list names ${p}`, prPaths.split('\n').some((l) => l.trim() === `- ${p}`));
}

const jobs = [...wf.matchAll(/^\s{2}([A-Za-z0-9_-]+):\n\s{4}name:/gm)].map((m) => m[1]);
check('one job', jobs.length === 1, jobs.join(', '));
const runsOn = [...wf.matchAll(/runs-on:\s*(\S+)/g)].map((m) => m[1]);
check('on ubuntu-latest', runsOn.length === 1 && runsOn[0] === 'ubuntu-latest', runsOn.join(', '));
check('read-only token', /^permissions:\n\s+contents: read\n/m.test(wf));

const runs = [...wf.matchAll(/^\s+run:\s*(.+)$/gm)].map((m) => m[1].trim());
const canaryAt = runs.indexOf('node tools/npm-audit-canary.mjs');
const auditCmd = ['npm', 'audit', ...AUDIT_ARGS].join(' ');
const auditAt = runs.indexOf(auditCmd);
check('the canary step runs', canaryAt >= 0, runs.join(' | '));
check(`the audit step runs exactly \`${auditCmd}\``, auditAt >= 0, runs.join(' | '));
check('the canary runs before the audit', canaryAt >= 0 && auditAt > canaryAt);
check('nothing is installed (no npm ci / npm install step)', !runs.some((r) => /\bnpm (ci|install|i)\b/.test(r)), runs.join(' | '));
check('the audit runs in the repository root (no working-directory)', !/working-directory:/.test(wf));
check('no step is allowed to fail quietly (no continue-on-error)', !/continue-on-error/.test(wf));
check('no job or step is skipped by a condition (no if:)', !/^\s+if:/m.test(wf));

// The canary runs its check when started, whatever path it is started by: a
// "main module" guard comparing paths is false through a link, and the canary
// then exits 0 having run nothing.
const canarySrc = readFileSync(join(repoRoot, 'tools', 'npm-audit-canary.mjs'), 'utf8');
check('the canary has no main-module guard and exports nothing', !/import\.meta\.url|process\.argv|^export /m.test(canarySrc));
check('the canary fails through exitCode, so its scratch folder is removed', /process\.exitCode = 1/.test(canarySrc) && !/process\.exit\(/.test(canarySrc));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
