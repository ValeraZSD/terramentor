#!/usr/bin/env node
// tools/npm-audit-canary.mjs — proves the dependency audit can go red.
//
// Run:  node tools/npm-audit-canary.mjs   (needs the npm registry; CI only)
//
// .github/workflows/npm-audit.yml audits the app's lockfile with AUDIT_ARGS.
// An audit that cannot reach the advisory database, or a flag that stops
// meaning what it meant, would leave that run green with nothing checked. So
// before the real audit the workflow runs this: the same command, on a lockfile
// that pins lodash 4.17.15 as a runtime dependency (inside the range of
// GHSA-35jh-r3h4-6jhm and GHSA-p6mc-m468-83gw, both high). It passes only when
// the audit exits non-zero AND its report names that package at high or
// critical; a non-zero exit with no report (no network, a registry error) is a
// failure of the canary, not a pass.
//
// The fixture's files are named canary.package.json and
// canary.package-lock.json so the repository's dependency graph does not read
// them as a manifest of this project; they are copied under their real names
// into a scratch folder for the run.
//
// The flags and the verdict live in tools/lib/npmAudit.mjs;
// tools/npm-audit-gates.mjs holds them, the fixture and the workflow to each
// other without the network.

import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUDIT_ARGS, CANARY, FIXTURE_DIR, judgeCanary } from './lib/npmAudit.mjs';

const dir = mkdtempSync(join(tmpdir(), 'npm-audit-canary-'));
try {
    copyFileSync(join(FIXTURE_DIR, 'canary.package.json'), join(dir, 'package.json'));
    copyFileSync(join(FIXTURE_DIR, 'canary.package-lock.json'), join(dir, 'package-lock.json'));
    // One string through the shell: npm is npm.cmd on Windows, which only a
    // shell starts, and every word here is a constant.
    const r = spawnSync(['npm', 'audit', ...AUDIT_ARGS, '--json'].join(' '), {
        cwd: dir,
        encoding: 'utf8',
        shell: true,
        timeout: 120_000,
    });
    const why = judgeCanary(r.status, r.stdout || '');
    if (why) {
        console.error(`canary FAILED: ${why}`);
        if (r.stderr) console.error(r.stderr.trim());
        process.exitCode = 1;
    } else {
        const vuln = JSON.parse(r.stdout).vulnerabilities[CANARY.name];
        console.log(`canary ok: npm audit ${AUDIT_ARGS.join(' ')} exits ${r.status} on ${CANARY.name}@${CANARY.version} (${vuln.severity})`);
    }
} finally {
    rmSync(dir, { recursive: true, force: true });
}
