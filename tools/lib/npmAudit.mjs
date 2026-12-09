// tools/lib/npmAudit.mjs — what the dependency audit runs, and how its canary is judged.
//
// Shared by tools/npm-audit-canary.mjs (runs it, in CI) and
// tools/npm-audit-gates.mjs (holds it, offline). Kept apart from the canary so
// the canary has no "am I the main module" guard: a guard that compares paths
// is false when the checkout is reached through a link, and the canary would
// then exit 0 having run nothing.

import { fileURLToPath } from 'node:url';

/** The audit's flags: runtime dependencies only, red from high upwards. */
export const AUDIT_ARGS = ['--omit=dev', '--audit-level=high'];

/** What the fixture pins, and the severities that must come back for it. */
export const CANARY = { name: 'lodash', version: '4.17.15', severities: ['high', 'critical'] };

export const FIXTURE_DIR = fileURLToPath(new URL('../fixtures/npm-audit/', import.meta.url));

/**
 * Reads `npm audit --json` output and the exit status; returns the reason the
 * canary failed, or null when the audit went red for the canary's package.
 */
export function judgeCanary(status, stdout) {
    let report;
    try { report = JSON.parse(stdout); } catch { return `the audit printed no report (exit ${status})`; }
    if (report?.error) return `the audit failed: ${report.error.summary || report.error.code || 'unknown error'}`;
    const vuln = report?.vulnerabilities?.[CANARY.name];
    if (!vuln) return `the audit did not report ${CANARY.name}@${CANARY.version} (exit ${status})`;
    if (!CANARY.severities.includes(vuln.severity)) return `${CANARY.name} came back as ${vuln.severity}, not high or critical`;
    if (status === 0) return `the audit reported ${CANARY.name} as ${vuln.severity} and still exited 0`;
    return null;
}
