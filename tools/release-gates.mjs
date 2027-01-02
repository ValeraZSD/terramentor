// tools/release-gates.mjs — the nightly and stable release channels: which
// version a nightly gets, when one is published at all, which commit a stable
// release promotes, and the files an updater will trust (SHA256SUMS and the
// per-release manifest).
//
// Run:  node tools/release-gates.mjs
//
// Why these are asserted rather than trusted to the workflow:
//
//  * A NIGHTLY VERSION THAT SORTS BELOW THE LAST ONE IS NEVER OFFERED. The
//    next nightly after a stable release has to be ABOVE it, and a patch
//    release must not pull nightlies back below what nightly installs run.
//    (How versions compare is tools/update-channel-gates.mjs.)
//
//  * THE SCHEDULE RUNS EVERY HOUR. The gate that turns most of those runs into
//    nothing (no new commits, or under six hours since the last nightly) is
//    the difference between one nightly a day and twenty-four of them.
//
//  * PROMOTION PUBLISHES TO EVERYONE. A stable release made from the wrong
//    commit, at a version the changelog does not describe, or at one that is
//    not newer than the last, cannot be taken back from the installs that
//    already took it.
//
//  * THE MANIFEST IS WHAT A DOWNLOAD IS CHECKED AGAINST. A hash that does not
//    match its file, or a URL that names another file, turns the updater's one
//    safety check into a false alarm or a false pass.
//
// No network: the GitHub API is a stub here, and git runs only in a scratch
// repository this suite builds.

import { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, verify as edVerify } from 'node:crypto';
import { createServer } from 'node:http';
import JSZip from 'jszip';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'release-gates-'));

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`);
};
const ok = (name, cond, detail = '') => check(name + (detail ? ` — ${detail}` : ''), !!cond, true);
const throwsWith = (name, fn, pattern) => {
    let message = null;
    try { fn(); } catch (e) { message = e.message; }
    ok(name, message !== null && pattern.test(message), message ?? 'did not throw');
};

const {
    nightlyBase, nightlyVersion, highestStable, nextMinor, latestNightly, nightlyDecision,
    promotion, assetPlatform, buildManifest, sha256sums, nightlyNotes, checkBuildVersion,
    stampedPackage, releasePlan, releaseBody, draftProblems, NIGHTLY_GAP_MS, gatesPassed, lookUpGates, GATES_CHECKS,
    releaseBranch, namedNightly, workflowScripts, installerAsset,
} = await import('./lib/releaseChannel.mjs');
const { reviewCheck, areaOf, hotSpots, dependencyChanges, previousStableFor } = await import('./lib/releaseReview.mjs');

// ---------------------------------------------------------------------------
// 1. Which version a nightly gets
// ---------------------------------------------------------------------------
console.log('\n--- nightly base: the next minor after the newest stable ---');

check('highest stable ignores prereleases and nightlies',
    highestStable(['v1.0.0', 'v1.1.0', 'v1.2.0-rc.1', 'v1.3.0-nightly.20261008.1', 'other']), '1.1.0');
check('highest stable compares numerically', highestStable(['v1.9.0', 'v1.10.0']), '1.10.0');
check('no stable tag at all', highestStable(['v1.0.0-nightly.20261008.1']), null);
check('next minor resets the patch', nextMinor('1.2.3'), '1.3.0');

// Today: v1.1.0 was tagged and never published, package.json says 1.1.0.
check('after a stable tag, nightlies preview the next minor',
    nightlyBase({ packageVersion: '1.1.0', tags: ['v1.0.0', 'v1.1.0'] }), '1.2.0');
// A release PR has bumped package.json, and its tag is not cut yet.
check('a release commit not yet tagged previews itself',
    nightlyBase({ packageVersion: '1.2.0', tags: ['v1.0.0', 'v1.1.0'] }), '1.2.0');
check('a major bump in package.json is not pulled back to the next minor',
    nightlyBase({ packageVersion: '2.0.0', tags: ['v1.3.0'] }), '2.0.0');
// A patch release in flight: nightlies already preview 1.4.0, and must not
// drop below what nightly installs already run.
check('a patch release commit keeps nightlies on the next minor',
    nightlyBase({ packageVersion: '1.3.1', tags: ['v1.3.0'] }), '1.4.0');
check('once its release branch is cut, nightlies move on to the next minor, so the stable cannot look newer than them',
    nightlyBase({ packageVersion: '1.10.0', tags: ['v1.9.0'], lines: ['release/1.9', 'release/1.10'] }), '1.11.0');
check('…before the cut the branch of another line changes nothing; after the tag the stable rule gives the same next minor',
    [nightlyBase({ packageVersion: '1.10.0', tags: ['v1.9.0'], lines: ['release/1.9'] }),
        nightlyBase({ packageVersion: '1.10.0', tags: ['v1.9.0', 'v1.10.0'], lines: ['release/1.10'] })], ['1.10.0', '1.11.0']);
check('no stable tag yet: package.json is the base',
    nightlyBase({ packageVersion: '0.4.0', tags: [] }), '0.4.0');
check('a prerelease package.json contributes its numbers only',
    nightlyBase({ packageVersion: '1.2.0-rc.1', tags: ['v1.1.0'] }), '1.2.0');

console.log('\n--- nightly run number: per day, never reused ---');
check('the first nightly of a day is .1',
    nightlyVersion({ base: '1.2.0', date: '20261008', tags: ['v1.2.0-nightly.20261007.3'] }), '1.2.0-nightly.20261008.1');
check('the next one that day counts up',
    nightlyVersion({ base: '1.2.0', date: '20261008', tags: ['v1.2.0-nightly.20261008.1', 'v1.2.0-nightly.20261008.2'] }),
    '1.2.0-nightly.20261008.3');
check('the count is per day across bases, so a version is never reused',
    nightlyVersion({ base: '1.3.0', date: '20261008', tags: ['v1.2.0-nightly.20261008.2'] }), '1.3.0-nightly.20261008.3');
check('the count follows the highest, not the number of tags',
    nightlyVersion({ base: '1.2.0', date: '20261008', tags: ['v1.2.0-nightly.20261008.9'] }), '1.2.0-nightly.20261008.10');

// ---------------------------------------------------------------------------
// 2. When the schedule publishes
// ---------------------------------------------------------------------------
console.log('\n--- the six-hour, new-commits gate ---');

const HOUR = 3600 * 1000;
const T0 = Date.parse('2026-10-08T12:00:00Z');
const last = { tag: 'v1.2.0-nightly.20261008.1', sha: 'a'.repeat(40), publishedAt: new Date(T0).toISOString() };

check('six hours is the gap', NIGHTLY_GAP_MS, 6 * HOUR);
check('no nightly yet: publish',
    nightlyDecision({ last: null, headSha: 'b'.repeat(40), lastIsAncestor: false, now: T0 }).publish, true);
check('the same commit as the last nightly: skip, however long ago',
    nightlyDecision({ last, headSha: last.sha, lastIsAncestor: true, now: T0 + 48 * HOUR }).publish, false);
check('new commits but only five hours: skip',
    nightlyDecision({ last, headSha: 'b'.repeat(40), lastIsAncestor: true, now: T0 + 5 * HOUR }).publish, false);
check('new commits and six hours: publish',
    nightlyDecision({ last, headSha: 'b'.repeat(40), lastIsAncestor: true, now: T0 + 6 * HOUR }).publish, true);
check('a manual run skips the wait',
    nightlyDecision({ last, headSha: 'b'.repeat(40), lastIsAncestor: true, now: T0 + HOUR, force: true }).publish, true);
check('…but never republishes an unchanged commit',
    nightlyDecision({ last, headSha: last.sha, lastIsAncestor: true, now: T0 + HOUR, force: true }).publish, false);
const rewritten = nightlyDecision({ last, headSha: 'b'.repeat(40), lastIsAncestor: false, now: T0 + 7 * HOUR });
check('main not ahead of the last nightly (history rewritten): no publish, and the run fails loudly',
    [rewritten.publish, rewritten.stuck], [false, true]);
const failed = { url: 'https://github.com/o/r/actions/runs/1', at: new Date(T0 + 7 * HOUR).toISOString() };
check('a commit whose scheduled nightly failed is not retried the next hour',
    nightlyDecision({ last, headSha: 'b'.repeat(40), lastIsAncestor: true, now: T0 + 8 * HOUR, failedOnHead: failed }).publish, false);
check('…nor when it was the very first nightly that failed',
    nightlyDecision({ last: null, headSha: 'b'.repeat(40), lastIsAncestor: false, now: T0 + 8 * HOUR, failedOnHead: failed }).publish, false);
check('…but a day later it is (a failure that was GitHub\'s own heals)',
    nightlyDecision({ last, headSha: 'b'.repeat(40), lastIsAncestor: true, now: T0 + 31 * HOUR, failedOnHead: failed }).publish, true);
check('…and a run by hand retries it at once',
    nightlyDecision({ last, headSha: 'b'.repeat(40), lastIsAncestor: true, now: T0 + 8 * HOUR, failedOnHead: failed, force: true }).publish, true);
check('a rewritten main fails loudly every time; the backoff never quiets it',
    nightlyDecision({ last, headSha: 'b'.repeat(40), lastIsAncestor: false, now: T0 + 8 * HOUR, failedOnHead: failed }).stuck, true);
ok('a skip says when the next one is due',
    /2026-10-08T18:00/.test(nightlyDecision({ last, headSha: 'b'.repeat(40), lastIsAncestor: true, now: T0 + 2 * HOUR }).reason));

console.log('\n--- the latest nightly, from the releases API ---');
const releases = [
    { tag_name: 'v1.2.0-nightly.20261008.2', draft: true, published_at: null, prerelease: true },
    { tag_name: 'v1.2.0-nightly.20261008.1', draft: false, published_at: '2026-10-08T06:00:00Z', prerelease: true },
    { tag_name: 'v1.1.0', draft: false, published_at: '2026-10-08T09:00:00Z', prerelease: false },
    { tag_name: 'v1.2.0-nightly.20261007.4', draft: false, published_at: '2026-10-07T20:00:00Z', prerelease: true },
];
check('the newest PUBLISHED nightly, not a draft and not a stable release',
    latestNightly(releases)?.tag, 'v1.2.0-nightly.20261008.1');
check('none published', latestNightly([releases[0], releases[2]]), null);

// ---------------------------------------------------------------------------
// 3. Promoting a named nightly (or its release branch) to stable
// ---------------------------------------------------------------------------
console.log('\n--- stable from nightly ---');

const nightly = { tag: 'v1.2.0-nightly.20261008.1', sha: 'c'.repeat(40), publishedAt: '2026-10-08T06:00:00Z' };
const DAY = 24 * 60 * 60 * 1000;
const changelog = '# Changelog\n\n## [1.2.0] - 2026-10-08\n\n**Poster.** It fits.\n\n## [1.0.0] - 2026-10-02\n';
const good = { requested: nightly.tag, nightly, onMain: true, nightlyVersion: '1.2.0', packageVersion: '1.2.0', tags: ['v1.0.0', 'v1.1.0', nightly.tag], changelog,
    now: Date.parse(nightly.publishedAt) + 4 * DAY };

check('the named nightly promotes to its package.json version, from its own commit',
    promotion(good), { version: '1.2.0', tag: 'v1.2.0', sha: nightly.sha, from: nightly.tag, line: '', fixes: [] });
throwsWith('no nightly named: refuse, never assume the latest', () => promotion({ ...good, requested: '' }), /Name the nightly/);
throwsWith('a name that is not a nightly\'s tag: refuse', () => promotion({ ...good, requested: 'v1.2.0' }), /not a nightly's tag/);
throwsWith('a named nightly that is not published: refuse', () => promotion({ ...good, nightly: null }), /not a published nightly/);
{
    // Its release branch: started at the nightly's commit, one fix since.
    const fix = { sha: 'd'.repeat(40), subject: 'Fix the thing 1.2.0 broke' };
    const line = { name: 'release/1.2', sha: fix.sha, containsNightly: true, commits: [fix] };
    check('with a release branch, the stable is built from its head and lists what it adds',
        promotion({ ...good, line }), { version: '1.2.0', tag: 'v1.2.0', sha: fix.sha, from: nightly.tag, line: 'release/1.2', fixes: [fix] });
    throwsWith('a release branch that does not contain the nightly: refuse, naming the branch',
        () => promotion({ ...good, line: { ...line, containsNightly: false } }), /release\/1\.2 does not contain v1\.2\.0-nightly/);
    throwsWith('…unless the nightly predates the release pull request: then say that',
        () => promotion({ ...good, nightlyVersion: '1.1.0', line: { ...line, name: 'release/1.1', containsNightly: false } }),
        /says 1\.1\.0, which is not newer than the latest stable 1\.1\.0.*release pull request/s);
    throwsWith('a release branch whose package.json left its line: refuse',
        () => promotion({ ...good, line, packageVersion: '1.3.0', changelog: '## [1.3.0]\n' }), /release\/1\.2 says 1\.3\.0, which is not a version of that line/);
    throwsWith('the pipeline changed on main since the branch: cherry-pick it onto the branch',
        () => promotion({ ...good, line, pipelineChanged: ['tools/release.mjs'] }), /changed on main since release\/1\.2.*Cherry-pick that change onto release\/1\.2/s);
    throwsWith('a release branch holding main\'s own commits (main merged in): refuse, naming them',
        () => promotion({ ...good, line: { ...line, fromMain: ['e'.repeat(40), 'f'.repeat(40)] } }),
        /release\/1\.2 holds 2 commits of main after v1\.2\.0-nightly\.20261008\.1 \(eeeeeee, fffffff\).*cherry-pick/s);
    check('the scripts a workflow runs: tools/ scripts by path, once each, not data files',
        workflowScripts('run: node tools/a.mjs && bash tools/x/b.sh\nrun: node tools/a.mjs tools/budgets.json\nrun: pwsh tools/c.ps1\n'),
        ['tools/a.mjs', 'tools/c.ps1', 'tools/x/b.sh']);
    check('a patch on the branch (1.2.1 after 1.2.0) promotes as 1.2.1',
        promotion({ ...good, line, tags: [...good.tags, 'v1.2.0'], packageVersion: '1.2.1', changelog: '## [1.2.1]\n\nfix\n\n## [1.2.0]\n' }).tag, 'v1.2.1');
    check('the release branch of a version', [releaseBranch('1.2.0'), releaseBranch('1.10.3'), releaseBranch('2.0.0-nightly.20261008.1')],
        ['release/1.2', 'release/1.10', 'release/2.0']);
    const list = [
        { tag_name: 'v1.2.0-nightly.20261008.2', draft: true, published_at: null },
        { tag_name: 'v1.2.0-nightly.20261008.1', draft: false, published_at: '2026-10-08T06:00:00Z' },
        { tag_name: 'v1.1.0', draft: false, published_at: '2026-10-08T09:00:00Z' },
    ];
    check('a named nightly is found only when it is published', [namedNightly(list, 'v1.2.0-nightly.20261008.1')?.tag, namedNightly(list, 'v1.2.0-nightly.20261008.2'), namedNightly(list, 'v1.1.0')],
        ['v1.2.0-nightly.20261008.1', null, null]);
}
throwsWith('a nightly commit that is not on main: refuse',
    () => promotion({ ...good, onMain: false }), /not on main/);
throwsWith('package.json not newer than the latest stable: refuse, and say what to do',
    () => promotion({ ...good, tags: ['v1.2.0'] }), /not newer than the latest stable 1\.2\.0.*release/s);
throwsWith('a prerelease package.json is not a stable version',
    () => promotion({ ...good, packageVersion: '1.2.0-rc.1' }), /plain/);
throwsWith('a changelog without the section: refuse',
    () => promotion({ ...good, changelog: '## [1.0.0]\n' }), /CHANGELOG\.md.*1\.2\.0/);
throwsWith('the stable tag already exists: refused as not newer than itself',
    () => promotion({ ...good, tags: [...good.tags, 'v1.2.0'] }), /not newer than the latest stable 1\.2\.0/);
throwsWith('a nightly out for under three days: refused, saying when it can go',
    () => promotion({ ...good, now: Date.parse(nightly.publishedAt) + 2 * DAY + 5 * 3_600_000 }),
    /came out 53 hours ago.*at least 3 days.*released from 2026-10-11 06:00 UTC.*patch release/s);
check('…and goes ahead three days after it came out', promotion({ ...good, now: Date.parse(nightly.publishedAt) + 3 * DAY }).tag, 'v1.2.0');
{
    const patch = { ...good, tags: [...good.tags, 'v1.2.0'], packageVersion: '1.2.1', changelog: '## [1.2.1]\n\nfix\n',
        now: Date.parse(nightly.publishedAt) + 3_600_000,
        line: { name: 'release/1.2', sha: 'd'.repeat(40), containsNightly: true, commits: [{ sha: 'd'.repeat(40), subject: 'Fix' }] } };
    check('a patch built from its release branch after X.Y.0 does not wait: a fix, a security fix above all, reaches stable at once',
        promotion(patch).tag, 'v1.2.1');
    throwsWith('…but a "patch" built from main waits: it would carry everything main gained since, untried',
        () => promotion({ ...patch, line: null }), /came out 1 hour ago.*release\/1\.2 branch after v1\.2\.0 does not wait/s);
    throwsWith('…and so does one whose line has no X.Y.0 yet',
        () => promotion({ ...patch, tags: good.tags }), /came out 1 hour ago/);
    throwsWith('a clock behind the publish time never prints a negative age',
        () => promotion({ ...good, now: Date.parse(nightly.publishedAt) - 60_000 }), /came out 0 hours ago/);
    check('"can be released from" is rounded up to the minute, never shown before it is true',
        /released from 2026-10-11 06:01 UTC/.test(String((() => { try { promotion({ ...good, nightly: { ...nightly, publishedAt: '2026-10-08T06:00:30Z' }, now: Date.parse('2026-10-09T00:00:00Z') }); } catch (e) { return e.message; } })())), true);
}
throwsWith('a nightly with no publish time: refused, never waved through',
    () => promotion({ ...good, nightly: { ...nightly, publishedAt: undefined } }), /no publish time/);
throwsWith('the release pipeline changed on main since that nightly: refuse (main\'s workflow would run the older script)',
    () => promotion({ ...good, pipelineChanged: ['tools/release.mjs'] }), /pipeline changed.*tools\/release\.mjs/);

console.log('\n--- the release review a stable release waits for ---');
// What the pipeline reads from .github/release-reviews/X.Y.Z.md, and every way
// a review that does not cover the release is turned away.
const SWEPT = 'a'.repeat(40);
const reviewText = (over = {}) => Object.entries({ version: '1.2.0', from: 'v1.1.0', swept: SWEPT, open: 'none', ...over })
    .map(([k, v]) => `${k}: ${v}`).join('\n');
const reviewOk = { version: '1.2.0', at: 'abc1234', text: reviewText(), previousStable: '1.1.0', sweptIsCommit: true, sweptContained: true, unswept: [] };
check('a review of everything since the last stable, with nothing after it, passes', reviewCheck(reviewOk), { from: 'v1.1.0', swept: SWEPT });
check('the record reads with Windows line ends and a heading around it',
    reviewCheck({ ...reviewOk, text: `# Release review\r\n\r\n${reviewText().replace(/\n/g, '\r\n')}\r\n\r\n## What was read\r\n` }).from, 'v1.1.0');
throwsWith('no record at all: refused, naming the file and how to make one',
    () => reviewCheck({ ...reviewOk, text: null }), /no release review \(\.github\/release-reviews\/1\.2\.0\.md\).*release-review\.mjs pack/s);
throwsWith('a record for another version: refused', () => reviewCheck({ ...reviewOk, text: reviewText({ version: '1.1.0' }) }), /not 1\.2\.0/);
throwsWith('a review that started after the last stable left a gap: refused',
    () => reviewCheck({ ...reviewOk, text: reviewText({ from: 'v1.0.0' }) }), /started at "v1\.0\.0".*stable release before 1\.2\.0 is v1\.1\.0/);
check('a review starts from the stable release below it by version, so a release cut on its own branch still counts',
    [previousStableFor(['v1.8.0', 'v1.9.0', 'v1.10.0-nightly.20261214.1', 'v1.3.0'], '1.10.0'),
        previousStableFor(['v1.2.0', 'v1.3.0'], '1.2.1'), previousStableFor(['v1.10.0'], '1.10.0'), previousStableFor([], '1.0.0')],
    ['1.9.0', '1.2.0', null, null]);
check('a record saved with a byte-order mark still reads', reviewCheck({ ...reviewOk, text: String.fromCharCode(0xfeff) + reviewText() }).from, 'v1.1.0');
check('the first stable release is reviewed from the first commit ("from: none")',
    reviewCheck({ ...reviewOk, previousStable: null, text: reviewText({ from: 'none' }) }).from, 'none');
throwsWith('a short or missing swept commit: refused', () => reviewCheck({ ...reviewOk, text: reviewText({ swept: 'abc1234' }) }), /40 hex/);
throwsWith('a swept commit that is not in the repository: refused', () => reviewCheck({ ...reviewOk, sweptIsCommit: false }), /not a commit in this repository/);
throwsWith('a swept commit the release does not contain: refused', () => reviewCheck({ ...reviewOk, sweptContained: false }), /does not contain it/);
throwsWith('commits after the review that change more than its record: refused, each named with its files',
    () => reviewCheck({ ...reviewOk, unswept: [{ sha: 'b'.repeat(40), subject: 'Late feature', files: ['server/x.js'] }, { sha: 'c'.repeat(40), subject: 'Late fix', files: ['a', 'b', 'c', 'd'] }] }),
    /2 commits after the reviewed aaaaaaa were never reviewed: bbbbbbb Late feature \(server\/x\.js\); ccccccc Late fix \(a, b, c, \.\.\.\).*only \.github\/release-reviews\/1\.2\.0\.md itself may change/s);
throwsWith('an open finding: refused', () => reviewCheck({ ...reviewOk, text: reviewText({ open: '2 (see below)' }) }), /open: 2 \(see below\)/);
check('only the lines above the first "## " section count: an example in the prose never does',
    reviewCheck({ ...reviewOk, text: `${reviewText()}\n\n## What was read\n\nversion: 9.9.9\nopen: 3\n` }).from, 'v1.1.0');
throwsWith('the skeleton\'s unanswered open line: refused', () => reviewCheck({ ...reviewOk, text: reviewText({ open: '(write "none" once every finding is fixed or answered)' }) }), /no finding left open/);

console.log('\n--- the review pack: areas, the lines to read first, dependencies ---');
check('files land in the area they are read in, most sensitive first',
    ['server/routes/agent.js', 'server/netSafety.js', 'desktop/updater.js', 'server/database.js', '.github/workflows/release.yml',
        'package-lock.json', 'server/answerLog.js', 'mcp/app.js', 'src/App.tsx', 'src/locales/nl.json', 'tools/x-gates.mjs'].map((f) => areaOf(f).split(/[,:]/)[0]),
    ['Boundaries', 'Boundaries', 'Updater', 'The library', 'Release pipeline and CI', 'Dependencies', 'Server', 'Server', 'Screens', 'Tests', 'Tests']);
// The canary: a diff holding each kind of line the pack exists to surface. A
// pattern that silently stops matching would leave a pack that looks clean.
const canaryDiff = [
    'diff --git a/server/x.js b/server/x.js', '--- a/server/x.js', '+++ b/server/x.js', '@@ -1,0 +10,9 @@',
    "+const out = execFileSync('git', [req.query.ref]);",
    '+const f = new Function(body);',
    '+<div dangerouslySetInnerHTML={{ __html: html }} />',
    '+const r = await fetch(url);',
    "+router.post('/api/files/:name', handler);",
    '+db.prepare(`SELECT * FROM t WHERE id = ${id}`);',
    '+fs.rmSync(dir, { recursive: true });',
    '+const p = join(root, req.params.name);',
    '+const key = process.env.OPENAI_API_KEY;',
    'diff --git a/tools/fixtures/a.js b/tools/fixtures/a.js', '--- a/tools/fixtures/a.js', '+++ b/tools/fixtures/a.js', '@@ -0,0 +1 @@',
    '+eval(fixture);',
    '@@ -20,1 +20,1 @@', '-const r = await fetch(url);', '+const unchanged = 1;',
].join('\n');
const spotKinds = hotSpots(canaryDiff).map((s) => `${s.line} ${s.kind}`);
check('every kind of lead in the canary is found, on its own line number, and a fixture or a deleted line is not',
    spotKinds, ['10 starts a process', '11 runs text as code', '12 puts HTML into the page', '13 calls out over the network',
        '14 adds an API route', '15 builds SQL from a template', '16 deletes files', '17 joins a path from a request',
        '18 reads a secret from the environment']);
check('a database call named exec is not a process, and an added line starting "++ " is not a file header',
    hotSpots('diff --git a/server/d.js b/server/d.js\n--- a/server/d.js\n+++ b/server/d.js\n@@ -1,0 +1,3 @@\n+db.exec(\'CREATE TABLE t (x)\');\n+++ tools/fixtures/x.js\n+eval(x);')
        .map((s) => `${s.file}:${s.line} ${s.kind}`), ['server/d.js:3 runs text as code']);
check('dependency changes: runtime, development and what the installed tree gained',
    dependencyChanges({
        fromPkg: { dependencies: { a: '1.0.0', b: '2.0.0' }, devDependencies: { t: '1' } },
        toPkg: { dependencies: { a: '1.1.0', c: '3.0.0' }, devDependencies: { t: '1' } },
        fromLock: { packages: { '': {}, 'node_modules/a': { version: '1.0.0' }, 'node_modules/b': { version: '2.0.0' } } },
        toLock: { packages: { '': {}, 'node_modules/a': { version: '1.1.0' }, 'node_modules/c': { version: '3.0.0' }, 'node_modules/c/node_modules/d': { version: '0.1.0' } } },
    }),
    {
        runtime: [{ name: 'a', change: 'changed', from: '1.0.0', to: '1.1.0' }, { name: 'b', change: 'removed', from: '2.0.0' }, { name: 'c', change: 'added', to: '3.0.0' }],
        dev: [],
        lockAdded: [{ name: 'c', change: 'added', to: '3.0.0' }, { name: 'c > d', change: 'added', to: '0.1.0' }],
        lockChanged: [{ name: 'a', change: 'changed', from: '1.0.0', to: '1.1.0' }],
        lockRemoved: [{ name: 'b', change: 'removed', from: '2.0.0' }],
    });
check('the same version from another tarball is a change in the installed tree',
    dependencyChanges({
        fromLock: { packages: { 'node_modules/a': { version: '1.0.0', integrity: 'sha512-one' } } },
        toLock: { packages: { 'node_modules/a': { version: '1.0.0', integrity: 'sha512-two' } } },
    }).lockChanged, [{ name: 'a', change: 'changed', from: '1.0.0', to: '1.0.0 (other source)' }]);

console.log('\n--- what release.yml builds, from how it started ---');

const SHA40 = 'f'.repeat(40);
const TAGS = ['v1.0.0', 'v1.1.0', 'v1.2.0-nightly.20261008.1'];
const fromTag = (refName, tags = [...TAGS, refName]) => releasePlan({ event: 'push', refName, sha: SHA40, tags, onMain: true });
check('a pushed plain tag: stable, published, Latest, moving latest and its minor and major lines',
    (({ channel, version, publish, prerelease, latest, movingTags }) => ({ channel, version, publish, prerelease, latest, movingTags }))(fromTag('v1.2.0')),
    { channel: 'stable', version: '1.2.0', publish: true, prerelease: false, latest: true, movingTags: ['latest', '1.2', '1'] });
check('a pushed suffixed tag: a prerelease, never Latest, moves no image tag',
    [fromTag('v1.3.0-rc.1').prerelease, fromTag('v1.3.0-rc.1').latest, fromTag('v1.3.0-rc.1').movingTags], [true, false, []]);
const hotfix = fromTag('v1.0.1', ['v1.0.0', 'v1.1.0', 'v1.0.1']);
check('a hotfix on an older line is published, but is not Latest and moves no image tag',
    [hotfix.publish, hotfix.latest, hotfix.movingTags], [true, false, []]);
check('re-running the newest stable tag keeps it Latest', fromTag('v1.1.0').latest, true);
const called = releasePlan({ event: 'schedule', refName: 'main', sha: 'e'.repeat(40), tags: TAGS, onMain: true,
    input: { channel: 'nightly', version: '1.3.0-nightly.20261008.1', ref: SHA40, previous: 'v1.2.0' } });
check('called for a nightly: that version, that commit (not the run\'s), never Latest, moves `nightly`',
    [called.version, called.ref, called.prerelease, called.latest, called.previous, called.movingTags],
    ['1.3.0-nightly.20261008.1', SHA40, true, false, 'v1.2.0', ['nightly']]);
const promoted = releasePlan({ event: 'workflow_dispatch', refName: 'main', sha: 'e'.repeat(40), tags: TAGS, onMain: true,
    input: { channel: 'stable', version: '1.3.0', ref: SHA40 } });
check('called for a promotion: Latest, on the nightly\'s commit', [promoted.latest, promoted.ref], [true, SHA40]);
throwsWith('a commit that is not on main is never published, by tag or by call',
    () => releasePlan({ event: 'push', refName: 'v1.3.0', sha: SHA40, tags: TAGS, onMain: false }), /not on main/);
check('a stable release from its own release branch is published, by call or by tag',
    [releasePlan({ event: 'workflow_dispatch', refName: 'main', sha: 'e'.repeat(40), tags: TAGS, onLine: true, input: { channel: 'stable', version: '1.3.0', ref: SHA40 } }).publish,
        releasePlan({ event: 'push', refName: 'v1.3.1', sha: SHA40, tags: TAGS, onLine: true }).publish], [true, true]);
throwsWith('…and refused when it is on neither, naming the branch it could have been on',
    () => releasePlan({ event: 'push', refName: 'v1.3.1', sha: SHA40, tags: TAGS }), /not on main or on release\/1\.3/);
throwsWith('a nightly never comes from a release branch',
    () => releasePlan({ event: 'schedule', refName: 'main', sha: 'e'.repeat(40), tags: TAGS, onLine: true,
        input: { channel: 'nightly', version: '1.3.0-nightly.20261008.1', ref: SHA40 } }), /not on main; only main/);
const dryRun = releasePlan({ event: 'pull_request', refName: '37/merge', sha: SHA40, dry: { version: '1.3.0-nightly.20261008.1' } });
check('a pull request publishes nothing (and is not on main, which is fine for a dry run)', [dryRun.publish, dryRun.channel], [false, 'nightly']);
throwsWith('an unknown channel is refused',
    () => releasePlan({ event: 'workflow_dispatch', sha: SHA40, onMain: true, input: { channel: 'beta', version: '1.0.0', ref: SHA40 } }), /channel/);
throwsWith('a tag that is not a version is refused', () => fromTag('vbanana'), /not a version/);

console.log('\n--- verify skips the suites only when Gates passed this very commit ---');
{
    const sha = 'a'.repeat(40);
    // The two checks the Gates workflow's matrix makes (gates.yml): written out
    // here, not taken from GATES_CHECKS, so a rename on one side shows.
    const linux = 'Node 24 on ubuntu-latest', windows = 'Node 24 on windows-latest';
    const pushRun = { event: 'push', path: '.github/workflows/gates.yml', head_sha: sha };
    const prRun = { event: 'pull_request', path: '.github/workflows/gates.yml', head_sha: sha };
    const cr = (id, name, suite, status = 'completed', conclusion = 'success', extra = {}) =>
        ({ id, name, head_sha: sha, status, conclusion, app: { slug: 'github-actions' }, check_suite: { id: suite }, ...extra });
    const both = [cr(1, linux, 10), cr(2, windows, 10)];
    const verdict = (checkRuns, runsBySuite = { 10: pushRun }, s = sha) => gatesPassed({ sha: s, checkRuns, runsBySuite }).passed;
    check('the names it looks for are the two Gates jobs', [...GATES_CHECKS], [linux, windows]);
    check('both checks green from Gates on a push of the commit: skip', verdict(both), true);
    check('only Linux has finished: run the suites', verdict([cr(1, linux, 10), cr(2, windows, 10, 'in_progress', null)]), false);
    check('Windows failed: run the suites', verdict([cr(1, linux, 10), cr(2, windows, 10, 'completed', 'failure')]), false);
    check('Windows cancelled: run the suites', verdict([cr(1, linux, 10), cr(2, windows, 10, 'completed', 'cancelled')]), false);
    check('Windows missing: run the suites', verdict([cr(1, linux, 10)]), false);
    check('no checks at all: run the suites', verdict([]), false);
    check('a failed attempt re-run green: the newest attempt counts, skip',
        verdict([...both, cr(0, windows, 10, 'completed', 'failure')]), true);
    check('a green attempt re-run and now failing: the newest attempt counts, run the suites',
        verdict([...both, cr(3, windows, 10, 'completed', 'failure')]), false);
    check('green from a PULL REQUEST run (it tested a merge commit): run the suites', verdict(both, { 10: prRun }), false);
    check('green from a run DISPATCHED on the commit (a robot merge): skip', verdict(both, { 10: { ...pushRun, event: 'workflow_dispatch' } }), true);
    check('green from a scheduled run: run the suites', verdict(both, { 10: { ...pushRun, event: 'schedule' } }), false);
    check('green from another workflow with the same job names: run the suites',
        verdict(both, { 10: { ...pushRun, path: '.github/workflows/other.yml' } }), false);
    check('green from a run of another commit: run the suites', verdict(both, { 10: { ...pushRun, head_sha: 'b'.repeat(40) } }), false);
    check('a check not made by GitHub Actions: run the suites',
        verdict([cr(1, linux, 10), cr(2, windows, 10, 'completed', 'success', { app: { slug: 'some-app' } })]), false);
    check('a check on another commit: run the suites', verdict([cr(1, linux, 10), cr(2, windows, 10, 'completed', 'success', { head_sha: 'b'.repeat(40) })]), false);
    check('the run behind a suite unknown: run the suites', verdict(both, {}), false);
    check('both green, but a NEWER Windows check whose run is unknown: run the suites',
        verdict([...both, cr(3, windows, 11)], { 10: pushRun }), false);
    check('both green, but a newer Windows check with no check suite at all: run the suites',
        verdict([...both, cr(3, windows, undefined)], { 10: pushRun }), false);
    check('an OLDER check whose run is unknown does not outrank the newest green: skip',
        verdict([...both, cr(0, windows, 11, 'completed', 'failure')], { 10: pushRun }), true);
    check('a newer check from a run known to be another workflow is still left out: skip',
        verdict([...both, cr(3, windows, 11, 'completed', 'failure')], { 10: pushRun, 11: prRun }), true);
    check('not a commit: run the suites', verdict(both, { 10: pushRun }, 'main'), false);
}

console.log('\n--- a draft is published only when its files are the ones built ---');
const built = [
    { name: 'a.zip', size: 10, sha256: 'a'.repeat(64) },
    { name: 'manifest.json', size: 2, sha256: 'b'.repeat(64) },
];
const asset = (f, extra = {}) => ({ name: f.name, size: f.size, state: 'uploaded', digest: `sha256:${f.sha256}`, ...extra });
check('every file there, at its size and hash: publish', draftProblems({ release: { draft: true, assets: built.map((f) => asset(f)) }, files: built }), []);
ok('a file missing: refuse', draftProblems({ release: { draft: true, assets: [asset(built[0])] }, files: built }).some((p) => /manifest\.json was not uploaded/.test(p)));
ok('a truncated upload: refuse', draftProblems({ release: { draft: true, assets: [asset(built[0], { size: 9 }), asset(built[1])] }, files: built }).length === 1);
ok('different bytes: refuse', draftProblems({ release: { draft: true, assets: [asset(built[0], { digest: `sha256:${'c'.repeat(64)}` }), asset(built[1])] }, files: built }).length === 1);
ok('an upload still in progress: refuse', draftProblems({ release: { draft: true, assets: [asset(built[0], { state: 'starter' }), asset(built[1])] }, files: built }).length === 1);
ok('an extra file nobody built: refuse', draftProblems({ release: { draft: true, assets: [...built.map((f) => asset(f)), { name: 'x.exe', size: 1 }] }, files: built }).length === 1);
ok('already public: refuse', draftProblems({ release: { draft: false, assets: built.map((f) => asset(f)) }, files: built }).length === 1);
ok('a draft whose tag would land on another commit: refuse',
    draftProblems({ release: { draft: true, target_commitish: 'a'.repeat(40), assets: built.map((f) => asset(f)) }, files: built, ref: SHA40 })
        .some((p) => /would go on/.test(p)));
check('no digest from GitHub yet: size and name still decide', draftProblems({ release: { draft: true, assets: built.map((f) => asset(f, { digest: undefined })) }, files: built }), []);

console.log('\n--- the version a build carries ---');
check('a stable build must equal package.json', checkBuildVersion({ channel: 'stable', version: '1.2.0', packageVersion: '1.2.0' }), null);
ok('a stable build that disagrees is refused, naming both',
    /1\.2\.1.*1\.2\.0/.test(checkBuildVersion({ channel: 'stable', version: '1.2.1', packageVersion: '1.2.0' }) || ''));
check('a nightly ahead of package.json is fine',
    checkBuildVersion({ channel: 'nightly', version: '1.3.0-nightly.20261008.1', packageVersion: '1.2.0' }), null);
ok('a nightly BELOW package.json is refused',
    checkBuildVersion({ channel: 'nightly', version: '1.1.0-nightly.20261008.1', packageVersion: '1.2.0' }) !== null);
ok('a nightly without the nightly shape is refused',
    checkBuildVersion({ channel: 'nightly', version: '1.3.0', packageVersion: '1.2.0' }) !== null);

const pkgText = '{\n  "name": "terramentor",\n  "version": "1.2.0",\n  "type": "module"\n}\n';
const lockText = JSON.stringify({ name: 'terramentor', version: '1.2.0', lockfileVersion: 3, packages: { '': { name: 'terramentor', version: '1.2.0' }, 'node_modules/x': { version: '1.2.0' } } }, null, 2) + '\n';
const stamped = stampedPackage({ packageJson: pkgText, packageLock: lockText, version: '1.3.0-nightly.20261008.1' });
check('stamping sets package.json\'s version', JSON.parse(stamped.packageJson).version, '1.3.0-nightly.20261008.1');
check('…and the lockfile\'s root, both places', [JSON.parse(stamped.packageLock).version, JSON.parse(stamped.packageLock).packages[''].version],
    ['1.3.0-nightly.20261008.1', '1.3.0-nightly.20261008.1']);
check('…and nothing else in the lockfile', JSON.parse(stamped.packageLock).packages['node_modules/x'].version, '1.2.0');
check('…keeping the field order', Object.keys(JSON.parse(stamped.packageJson)), ['name', 'version', 'type']);

// ---------------------------------------------------------------------------
// 4. What an updater reads: SHA256SUMS and manifest.json
// ---------------------------------------------------------------------------
console.log('\n--- the manifest and the checksums ---');

const V = '1.3.0-nightly.20261008.2';
check('the platform is read from the END of the name, past the dashes in a nightly version',
    assetPlatform(`Terramentor-${V}-win32-x64.zip`, V), 'win32-x64');
check('a file for another version is not this release\'s', assetPlatform('Terramentor-1.2.0-win32-x64.zip', V), null);
check('a non-zip is not a desktop package', assetPlatform(`Terramentor-${V}-win32-x64.tar`, V), null);
check('a name with more after the arch is not a platform', assetPlatform(`Terramentor-${V}-win32-x64-debug.zip`, V), null);

const files = [
    { name: `Terramentor-${V}-win32-x64.zip`, size: 117, sha256: '1'.repeat(64) },
    { name: `Terramentor-${V}-darwin-arm64.zip`, size: 118, sha256: '2'.repeat(64) },
    { name: `Terramentor-${V}-linux-x64.zip`, size: 138, sha256: '3'.repeat(64) },
];
const manifest = buildManifest({
    repo: 'ValeraZSD/terramentor', channel: 'nightly', version: V, commit: 'd'.repeat(40),
    builtAt: '2026-10-08T18:23:00Z', issuedAt: '2026-10-20T09:00:00Z', files,
});
check('the manifest says which channel, version and tag', [manifest.channel, manifest.version, manifest.tag], ['nightly', V, `v${V}`]);
check('one entry per platform', Object.keys(manifest.assets).sort(), ['darwin-arm64', 'linux-x64', 'win32-x64']);
check('each entry carries the size and the hash it must match',
    manifest.assets['win32-x64'], {
        name: `Terramentor-${V}-win32-x64.zip`,
        url: `https://github.com/ValeraZSD/terramentor/releases/download/v${V}/Terramentor-${V}-win32-x64.zip`,
        size: 117, sha256: '1'.repeat(64),
    });
check('the image is named in lowercase, as a Docker reference must be',
    manifest.image, `ghcr.io/valerazsd/terramentor:${V}`);
// An installed copy refuses a manifest past its `expires`, so a release that
// is signed is not installable forever: a nightly lives a month, a stable
// release a year. Counted from when the manifest is written, not from the
// commit's date (`builtAt`), which a promotion or an old tag puts far back and
// whoever commits can set to anything.
check('a nightly manifest expires 30 days after it was issued, not after its commit', manifest.expires, '2026-11-19T09:00:00.000Z');
check('a stable manifest expires a year after it was issued',
    buildManifest({ repo: 'ValeraZSD/terramentor', channel: 'stable', version: '1.3.0', commit: 'd'.repeat(40), builtAt: '2025-01-01T00:00:00Z',
        issuedAt: '2026-10-20T09:00:00Z',
        files: [{ name: 'Terramentor-1.3.0-win32-x64.zip', size: 1, sha256: '1'.repeat(64) }] }).expires, '2027-10-20T09:00:00.000Z');
throwsWith('an issue time that is not a time: refuse (the expiry is counted from it)',
    () => buildManifest({ repo: 'o/r', channel: 'nightly', version: V, commit: 'd'.repeat(40), builtAt: '2026-10-08T18:23:00Z', issuedAt: 'yesterday', files }), /issued/);
throwsWith('a channel that is neither: refuse (it decides which key may sign)',
    () => buildManifest({ repo: 'o/r', channel: 'beta', version: V, commit: 'd'.repeat(40), builtAt: '2026-10-08T18:23:00Z', files }), /channel/);
throwsWith('two packages for one platform: refuse',
    () => buildManifest({ repo: 'o/r', channel: 'nightly', version: V, commit: 'd'.repeat(40), builtAt: 'x', files: [files[0], files[0]] }),
    /twice/);
throwsWith('a malformed hash: refuse',
    () => buildManifest({ repo: 'o/r', channel: 'nightly', version: V, commit: 'd'.repeat(40), builtAt: 'x', files: [{ ...files[0], sha256: 'zz' }] }),
    /sha256/);

const sums = sha256sums([...files, { name: 'manifest.json', size: 1, sha256: '4'.repeat(64) }]);
check('SHA256SUMS is `sha256sum -c` format, sorted by name', sums.split('\n'), [
    `${'2'.repeat(64)}  Terramentor-${V}-darwin-arm64.zip`,
    `${'3'.repeat(64)}  Terramentor-${V}-linux-x64.zip`,
    `${'1'.repeat(64)}  Terramentor-${V}-win32-x64.zip`,
    `${'4'.repeat(64)}  manifest.json`,
    '',
]);

const notes = nightlyNotes({
    version: V, sha: 'd'.repeat(40), since: 'v1.3.0-nightly.20261008.1',
    commits: [{ sha: 'e'.repeat(40), subject: 'Poster fits long values' }],
});
ok('nightly notes list the commits since the last one', notes.includes('Poster fits long values') && notes.includes('v1.3.0-nightly.20261008.1'));
ok('nightly notes say it is a nightly', /nightly/i.test(notes));
const huge = releaseBody({ channel: 'nightly', version: V, repo: 'o/r', changelog: '', nightlyText: 'x'.repeat(200000) });
ok(`a huge body is cut below GitHub's 125,000-character limit (${huge.length})`, huge.length < 125000);
ok('no commits still makes a body, never an empty one',
    nightlyNotes({ version: V, sha: 'd'.repeat(40), since: null, commits: [] }).trim().length > 0);

// ---------------------------------------------------------------------------
// 5. The CLI against real files and a real git repository
// ---------------------------------------------------------------------------
console.log('\n--- tools/release.mjs on a scratch repository ---');

const cli = (args, cwd, env = {}) => spawnSync(process.execPath, [join(repoRoot, 'tools', 'release.mjs'), ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '', ...env },
});

// `assets` hashes the real bytes. Asserted against an independent hash so the
// suite does not grade the CLI with its own function.
const dist = join(scratch, 'release');
mkdirSync(dist, { recursive: true });
const zipName = `Terramentor-${V}-linux-x64.zip`;
// Real zips, built the way build-desktop builds them: the Linux one carries the
// app's file list (files.json), whose hash the manifest must name so an
// installed copy can update file by file; the Windows one has none, as every
// package built before the list existed, and gets no `files` entry.
const fileList = Buffer.from(JSON.stringify({ schema: 1, version: V, files: [{ path: 'a.txt', size: 1, sha256: 'b'.repeat(64) }] }));
const zipOf = async (top, entries) => {
    const z = new JSZip();
    for (const [name, body] of entries) z.file(`${top}/${name}`, body);
    return z.generateAsync({ type: 'nodebuffer', streamFiles: true, compression: 'DEFLATE' });
};
const linuxZip = await zipOf(`Terramentor-${V}-linux-x64`, [['files.json', fileList], ['a.txt', 'a']]);
writeFileSync(join(dist, zipName), linuxZip);
writeFileSync(join(dist, `Terramentor-${V}-win32-x64.zip`), await zipOf(`Terramentor-${V}-win32-x64`, [['a.txt', 'b']]));
// The macOS package: README.txt and the bundle, the app and its list inside it.
const MAC_ROOT = 'Terramentor.app/Contents/Resources/app';
writeFileSync(join(dist, `Terramentor-${V}-darwin-arm64.zip`), await zipOf(`Terramentor-${V}-darwin-arm64`, [
    ['README.txt', 'r'], ['Terramentor.app/Contents/Info.plist', 'p'], ['Terramentor.app/Contents/MacOS/Terramentor', 's'],
    [`${MAC_ROOT}/files.json`, fileList], [`${MAC_ROOT}/a.txt`, 'a'],
]));
// The Windows installer beside them (tools/build-installer.mjs), and one left
// over from another version, which is not this release's.
const setupName = `Terramentor-${V}-win32-x64-setup.exe`;
const setupBytes = Buffer.from('MZ installer stand-in');
writeFileSync(join(dist, setupName), setupBytes);
writeFileSync(join(dist, 'Terramentor-1.2.0-win32-x64-setup.exe'), 'MZ old');
let r = cli(['assets', '--dir', dist, '--channel', 'nightly', '--version', V, '--commit', 'd'.repeat(40), '--repo', 'ValeraZSD/terramentor'], scratch);
check('assets exits 0', r.status, 0);
const written = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
const expectHash = createHash('sha256').update(linuxZip).digest('hex');
check('the manifest hash is the file\'s real SHA-256', written.assets['linux-x64'].sha256, expectHash);
check('the manifest size is the file\'s real size', written.assets['linux-x64'].size, linuxZip.length);
check('the manifest names the package\'s file list by its real hash', written.assets['linux-x64'].files,
    { path: 'files.json', size: fileList.length, sha256: createHash('sha256').update(fileList).digest('hex') });
// A guard, not a proof of the change (the old tool wrote no `files` either):
// a package without a list must not grow `files: null`, which the updater
// would read as a malformed manifest instead of "download this one by hand".
check('regression guard: a package without a file list gets no `files` key at all, not null', 'files' in written.assets['win32-x64'], false);
check('the macOS package names its app\'s folder inside the bundle and that list by its real hash', written.assets['darwin-arm64']?.bundle,
    { root: MAC_ROOT, files: { path: 'files.json', size: fileList.length, sha256: createHash('sha256').update(fileList).digest('hex') } });
// A copy that reads only `files` (1.4.0 and the nightlies before this layout)
// must find none, so it offers the download instead of staging a tree laid out
// another way.
check('…and no top-level `files`, which a copy from before the bundle would misread', 'files' in (written.assets['darwin-arm64'] || {}), false);
check('buildManifest refuses a bundle that is not <name>.app/Contents/Resources/app',
    (() => { try { buildManifest({ repo: 'o/r', channel: 'nightly', version: V, commit: 'd'.repeat(40), builtAt: 'x', files: [{ name: `Terramentor-${V}-darwin-arm64.zip`, size: 1, sha256: 'a'.repeat(64), bundle: { root: '../app', files: { path: 'files.json', size: 1, sha256: 'a'.repeat(64) } } }] }); return 'accepted'; } catch (e) { return /app bundle/.test(e.message); } })(), true);
// The writer refuses what the reader refuses: a root its path check rejects
// would be signed and then read by no client.
check('buildManifest refuses a bundle root with a backslash, which clients cannot read',
    (() => { try { buildManifest({ repo: 'o/r', channel: 'nightly', version: V, commit: 'd'.repeat(40), builtAt: 'x', files: [{ name: `Terramentor-${V}-darwin-arm64.zip`, size: 1, sha256: 'a'.repeat(64), bundle: { root: 'Bad\\Name.app/Contents/Resources/app', files: { path: 'files.json', size: 1, sha256: 'a'.repeat(64) } } }] }); return 'accepted'; } catch (e) { return /app bundle/.test(e.message); } })(), true);
const sumsFile = readFileSync(join(dist, 'SHA256SUMS'), 'utf8');
ok('SHA256SUMS covers the zip', sumsFile.includes(`${expectHash}  ${zipName}`));
const manifestHash = createHash('sha256').update(readFileSync(join(dist, 'manifest.json'))).digest('hex');
ok('SHA256SUMS covers the manifest too', sumsFile.includes(`${manifestHash}  manifest.json`));
ok('…and the Windows installer', sumsFile.includes(`${createHash('sha256').update(setupBytes).digest('hex')}  ${setupName}`));
ok('…but not another version\'s', !sumsFile.includes('1.2.0-win32-x64-setup.exe'));
check('the manifest never names the installer: an installed copy updates from the zip',
    JSON.stringify(written).includes('setup.exe'), false);
check('the installer is the Windows one, read from the end of its name',
    [installerAsset(setupName, V), installerAsset(`Terramentor-${V}-win32-x64.zip`, V), installerAsset(`Terramentor-${V}-linux-x64-setup.exe`, V),
        installerAsset('Terramentor-1.2.0-win32-x64-setup.exe', V), installerAsset(`Terramentor-${V}-win32-x64-setup.exe.zip`, V)],
    ['win32-x64', null, null, null, null]);
ok('the release notes offer the installer by its file name', releaseBody({ channel: 'stable', version: '1.3.0', repo: 'o/r', changelog: '' })
    .includes('`Terramentor-1.3.0-win32-x64-setup.exe`'));

// `sign`: manifest.json → manifest.json.sig, an Ed25519 signature of its exact
// bytes, with the key in RELEASE_SIGNING_KEY (a GitHub environment secret).
// The key must be one the app lists for the manifest's channel: a stable
// secret swapped for the nightly one, or a key the app does not carry, would
// publish a release no installed copy can take, so it fails the build instead.
// Keys made here; the real ones never leave GitHub.
{
    const fresh = () => { const k = generateKeyPairSync('ed25519'); return { pem: k.privateKey.export({ format: 'pem', type: 'pkcs8' }), x: k.publicKey.export({ format: 'jwk' }).x, publicKey: k.publicKey }; };
    const nightlyKey = fresh();
    const sigPath = join(dist, 'manifest.json.sig');
    const trust = (list) => { const f = join(scratch, `trust-${Math.random().toString(36).slice(2)}.json`); writeFileSync(f, JSON.stringify(list)); return f; };
    const sign = (extra, env = {}) => { rmSync(sigPath, { force: true }); return cli(['sign', '--dir', dist, '--channel', 'nightly', ...extra], scratch, { RELEASE_SIGNING_KEY: '', ...env }); };
    const leaks = (res, k) => /PRIVATE KEY/.test(res.stdout + res.stderr) || (res.stdout + res.stderr).includes(k.pem.split('\n')[1]);

    r = sign([]);
    ok('sign with no key and no --throwaway: refused, nothing written', r.status !== 0 && /No signing key/.test(r.stderr) && !existsSync(sigPath), r.stderr.trim());
    r = sign([], { RELEASE_SIGNING_KEY: nightlyKey.pem });
    ok('sign with a key the app does not list: refused, nothing written', r.status !== 0 && /not one this app/.test(r.stderr) && !existsSync(sigPath), r.stderr.trim());
    r = sign(['--trust', trust([{ id: 'gate-stable', channel: 'stable', key: nightlyKey.x }])], { RELEASE_SIGNING_KEY: nightlyKey.pem });
    ok('sign with a key the app lists for the OTHER channel: refused, nothing written', r.status !== 0 && /not one this app/.test(r.stderr) && !existsSync(sigPath), r.stderr.trim());
    r = cli(['sign', '--dir', dist, '--channel', 'stable', '--trust', trust([{ id: 'gate-stable', channel: 'stable', key: nightlyKey.x }])], scratch, { RELEASE_SIGNING_KEY: nightlyKey.pem });
    ok('sign for a channel the manifest does not name: refused', r.status !== 0 && /manifest/.test(r.stderr), r.stderr.trim());
    const listed = trust([{ id: 'gate-nightly', channel: 'nightly', key: nightlyKey.x }]);
    r = sign(['--trust', listed], { RELEASE_SIGNING_KEY: nightlyKey.pem });
    ok('sign with the listed nightly key writes manifest.json.sig', r.status === 0 && existsSync(sigPath), r.stderr.trim());
    ok('…a signature of manifest.json\'s exact bytes by that key',
        existsSync(sigPath) && edVerify(null, readFileSync(join(dist, 'manifest.json')), nightlyKey.publicKey, readFileSync(sigPath)));
    ok('…and it names the key it used, never the key itself', /gate-nightly/.test(r.stdout) && !leaks(r, nightlyKey), r.stdout.trim());
    r = sign(['--throwaway']);
    ok('a dry run signs with a throwaway key and says so, so the step is exercised without a secret',
        r.status === 0 && existsSync(sigPath) && readFileSync(sigPath).length === 64 && /throwaway/.test(r.stdout), r.stdout.trim() + r.stderr.trim());
    r = sign(['--throwaway'], { RELEASE_SIGNING_KEY: nightlyKey.pem });
    ok('…but never while a real key is in reach', r.status !== 0 && /--throwaway is for a dry run/.test(r.stderr) && !existsSync(sigPath), r.stdout.trim() + r.stderr.trim());
    sign(['--trust', listed], { RELEASE_SIGNING_KEY: nightlyKey.pem });
}

// `publish` against a stand-in GitHub: it must check the draft's files
// against the ones above, delete a leftover draft of the same tag, and only
// then make the release public. Spawned asynchronously, so this process can
// answer for GitHub while the CLI waits.
const builtFiles = ['SHA256SUMS', 'manifest.json', 'manifest.json.sig', zipName, `Terramentor-${V}-win32-x64.zip`, `Terramentor-${V}-darwin-arm64.zip`, setupName].map((name) => {
    const bytes = readFileSync(join(dist, name));
    return { name, size: bytes.length, digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, state: 'uploaded' };
});
const DRAFT_COMMIT = 'f'.repeat(40);
const RELEASE_LIST = [
    { id: 1, draft: true, tag_name: `v${V}` },
    { id: 2, draft: true, tag_name: `v${V}` },                          // a second draft of this tag
    { id: 3, draft: false, tag_name: 'v1.0.0' },
    { id: 4, draft: true, tag_name: 'v1.3.0-nightly.20261007.3' },      // yesterday's failed attempt
    { id: 5, draft: true, tag_name: 'v1.1.0' },                         // someone's hand-made stable draft
    { id: 6, draft: false, tag_name: 'v1.3.0-nightly.20261006.1' },     // a published nightly
];
const fakeGitHub = async (draftAssets, cmd) => {
    const seen = [];
    const server = createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            seen.push(`${req.method} ${req.url}${body ? ` ${body}` : ''}`);
            const send = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(json === undefined ? '' : JSON.stringify(json)); };
            if (req.method === 'GET' && req.url === '/repos/o/r/releases/1') {
                return send(200, { id: 1, draft: true, tag_name: `v${V}`, target_commitish: DRAFT_COMMIT, assets: draftAssets });
            }
            if (req.method === 'GET' && req.url.startsWith('/repos/o/r/releases?')) return send(200, RELEASE_LIST);
            if (req.method === 'DELETE') return send(204);
            if (req.method === 'PATCH') return send(200, {});
            return send(404, {});
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
        const run = ['clean-drafts', 'unpublished'].includes(cmd[0]) ? cmd : ['publish', '--dir', dist, '--version', V, '--ref', DRAFT_COMMIT, '--release-id', '1', ...cmd];
        const child = spawn(process.execPath, [join(repoRoot, 'tools', 'release.mjs'), ...run], {
            env: { ...process.env, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 'x', GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '' },
        });
        const status = await new Promise((resolve) => child.on('close', resolve));
        return { status, seen };
    } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    }
};
let pub = await fakeGitHub(builtFiles, ['--latest', 'false']);
check('publish exits 0 when every file is attached intact', pub.status, 0);
check('…deletes the leftover draft of the same tag, and only that one', pub.seen.filter((s) => s.startsWith('DELETE')), ['DELETE /repos/o/r/releases/2']);
check('…then makes it public, Latest as the plan says', pub.seen.filter((s) => s.startsWith('PATCH')),
    ['PATCH /repos/o/r/releases/1 {"draft":false,"make_latest":"false"}']);
pub = await fakeGitHub(builtFiles.filter((f) => f.name !== 'manifest.json'), ['--latest', 'true']);
ok('a draft missing its manifest is not published', pub.status !== 0 && !pub.seen.some((s) => /^(PATCH|DELETE)/.test(s)), pub.seen.join(' | '));
pub = await fakeGitHub(builtFiles.filter((f) => f.name !== 'manifest.json.sig'), ['--latest', 'true']);
ok('a draft missing its signature is not published', pub.status !== 0 && !pub.seen.some((s) => /^(PATCH|DELETE)/.test(s)), pub.seen.join(' | '));
// The draft and the build agreeing is not enough when both lack a file: an
// unsigned release would pass that comparison.
{
    const sigBytes = readFileSync(join(dist, 'manifest.json.sig'));
    rmSync(join(dist, 'manifest.json.sig'));
    try {
        pub = await fakeGitHub(builtFiles.filter((f) => f.name !== 'manifest.json.sig'), ['--latest', 'true']);
        ok('a release built without a signature is not published, though the draft matches the build',
            pub.status !== 0 && !pub.seen.some((s) => /^(PATCH|DELETE)/.test(s)), pub.seen.join(' | '));
    } finally {
        writeFileSync(join(dist, 'manifest.json.sig'), sigBytes);
    }
}
pub = await fakeGitHub(builtFiles.map((f) => (f.name === zipName ? { ...f, digest: `sha256:${'0'.repeat(64)}` } : f)), ['--latest', 'true']);
ok('a draft whose zip has other bytes is not published', pub.status !== 0 && !pub.seen.some((s) => /^PATCH/.test(s)));
pub = await fakeGitHub(builtFiles, ['clean-drafts', '--tag', `v${V}`]);
check('before a nightly\'s draft is made, drafts of its tag and stale nightly drafts go; published releases and other drafts stay',
    [pub.status, pub.seen.filter((s) => s.startsWith('DELETE'))],
    [0, ['DELETE /repos/o/r/releases/1', 'DELETE /repos/o/r/releases/2', 'DELETE /repos/o/r/releases/4']]);
pub = await fakeGitHub(builtFiles, ['clean-drafts', '--tag', 'v1.1.0']);
check('a stable run clears only its own tag\'s draft, never a nightly draft another run may be publishing',
    [pub.status, pub.seen.filter((s) => s.startsWith('DELETE'))], [0, ['DELETE /repos/o/r/releases/5']]);
pub = await fakeGitHub(builtFiles, ['clean-drafts', '--tag', 'v1.0.0']);
ok('a tag that is already published is refused, and nothing is deleted',
    pub.status !== 0 && !pub.seen.some((s) => s.startsWith('DELETE')));

// `gates-passed` asks GitHub the way verify does: Gates' two checks on the
// commit by name, then the workflow run behind each check suite. Anything it
// cannot read answers false, and exits 0: the suites then run as before.
{
    const sha = 'a'.repeat(40);
    const checkRun = (id, name) => ({ id, name, head_sha: sha, status: 'completed', conclusion: 'success', app: { slug: 'github-actions' }, check_suite: { id: 77 } });
    const askGates = async (respond, { extra = [] } = {}) => {
        const seen = [];
        const server = createServer((req, res) => {
            seen.push(`${req.method} ${req.url}`);
            const answer = respond(req.url);
            if (!answer) return; // never answered
            const [status, json] = answer;
            res.writeHead(status, { 'content-type': 'application/json' });
            res.end(JSON.stringify(json));
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        try {
            const child = spawn(process.execPath, [join(repoRoot, 'tools', 'release.mjs'), 'gates-passed', '--sha', sha, ...extra], {
                env: { ...process.env, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 'x', GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '' },
                // Only a hang guard: a lookup that ignores its deadline waits
                // 60 s per call; every case here answers far sooner.
                timeout: 20_000,
            });
            let stdout = '';
            child.stdout.on('data', (d) => { stdout += d; });
            const status = await new Promise((resolve) => child.on('close', resolve));
            return { status, stdout, seen };
        } finally {
            server.closeAllConnections();
            await new Promise((resolve) => server.close(resolve));
        }
    };
    const green = (url) => {
        if (url.startsWith(`/repos/o/r/commits/${sha}/check-runs?check_name=Node%2024%20on%20ubuntu-latest&`)) return [200, { check_runs: [checkRun(1, 'Node 24 on ubuntu-latest')] }];
        if (url.startsWith(`/repos/o/r/commits/${sha}/check-runs?check_name=Node%2024%20on%20windows-latest&`)) return [200, { check_runs: [checkRun(2, 'Node 24 on windows-latest')] }];
        if (url.startsWith('/repos/o/r/actions/runs?check_suite_id=77&')) return [200, { workflow_runs: [{ event: 'push', path: '.github/workflows/gates.yml', head_sha: sha }] }];
        return [404, {}];
    };
    let g = await askGates(green);
    ok('gates-passed answers true when Gates passed the commit on its push', g.status === 0 && /^passed=true$/m.test(g.stdout), g.stdout.trim() || g.seen.join(' | '));
    g = await askGates((url) => (url.includes('/actions/runs') ? [200, { workflow_runs: [{ event: 'pull_request', path: '.github/workflows/gates.yml', head_sha: sha }] }] : green(url)));
    ok('…false when the green checks came from a pull request run', g.status === 0 && /^passed=false$/m.test(g.stdout), g.stdout.trim());
    g = await askGates(() => [403, { message: 'Resource not accessible by integration' }]);
    ok('…false, exiting 0, when GitHub refuses to answer', g.status === 0 && /^passed=false$/m.test(g.stdout) && /403/.test(g.stdout), g.stdout.trim());
    g = await askGates((url) => {
        const [status, json] = green(url);
        return url.includes('windows-latest') ? [status, { ...json, total_count: 101 }] : [status, json];
    });
    ok('…false when a check name has more runs than one page holds (the newest may be on the next)',
        g.status === 0 && /^passed=false$/m.test(g.stdout) && /101/.test(g.stdout), g.stdout.trim());
    g = await askGates(green, { extra: ['--deadline-ms', '-1'] });
    ok('…false, exiting 0, when the deadline given is out of range', g.status === 0 && /^passed=false$/m.test(g.stdout), g.stdout.trim());
    // A call GitHub never answers: the CLI's deadline must reach the request
    // itself and end it. Without it the call waits out a 60 s default and the
    // hang guard above kills the child (status null).
    g = await askGates(() => null, { extra: ['--deadline-ms', '300'] });
    ok('…false, exiting 0, when a call never answers: the deadline ends the request itself',
        g.status === 0 && /^passed=false$/m.test(g.stdout), `status ${g.status} ${g.stdout.trim()}`);

    // The deadline, with no clock: lookUpGates through a stand-in transport
    // that records the signal each call carries. One deadline holds the whole
    // lookup only if every call carries the same signal, and once it fires no
    // further call is made.
    // `answered(n)` runs after call n has its answer: the deadline can fire
    // between two calls, the way a timer would.
    const stubGet = (calls, answered = () => {}) => async (path, options = {}) => {
        calls.push({ path, signal: options.signal });
        if (options.signal?.aborted) throw options.signal.reason;
        const [status, json] = green(`/repos/o/r${path}`);
        if (status !== 200) throw new Error(`GitHub answered ${status}`);
        answered(calls.length);
        return json;
    };
    let calls = [];
    const deadline = new AbortController();
    let v = await lookUpGates({ sha, get: stubGet(calls), signal: deadline.signal });
    ok('lookUpGates: three calls, every one carrying the one deadline it was given',
        v.passed === true && calls.length === 3 && calls.every((c) => c.signal === deadline.signal),
        `${v.reason} | ${calls.map((c) => (c.signal === deadline.signal ? 'same' : 'other')).join(',')}`);
    calls = [];
    const fired = new AbortController();
    v = await lookUpGates({ sha, get: stubGet(calls, (n) => { if (n === 2) fired.abort(new Error('deadline passed')); }), signal: fired.signal });
    ok('…false when the deadline fires mid-lookup, and the call after it is never made',
        v.passed === false && /deadline passed/.test(v.reason) && calls.length === 2, `${v.reason} | ${calls.length} calls`);
}

// The plan, image and release jobs run tools/release.mjs straight after the
// checkout, with no `npm ci`: everything it imports must be Node's own or
// another file of this set. A package import there fails only on GitHub.
// desktop/updateCore.js is on the list for a second reason: the desktop
// updater runs it from a bare copy with nothing else beside it.
// server/appPlacement.js names where a macOS package keeps its app.
const NO_INSTALL = ['tools/release.mjs', 'tools/lib/releaseChannel.mjs', 'tools/lib/releaseReview.mjs', 'server/version.js', 'server/versionOrder.js', 'desktop/updateCore.js', 'server/appPlacement.js'];
const importsOf = (file) => [...readFileSync(join(repoRoot, file), 'utf8').matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
const foreign = NO_INSTALL.flatMap((file) => importsOf(file)
    .filter((spec) => !spec.startsWith('node:'))
    .filter((spec) => !NO_INSTALL.includes(join(dirname(file), spec).replace(/\\/g, '/')))
    .map((spec) => `${file} → ${spec}`));
check('the release tool needs no npm install (Node built-ins and its own files only)', foreign, []);

// `stamp` rewrites the two files in the working tree it is run in.
const stampDir = join(scratch, 'stamp');
mkdirSync(stampDir);
writeFileSync(join(stampDir, 'package.json'), pkgText);
writeFileSync(join(stampDir, 'package-lock.json'), lockText);
r = cli(['stamp', '1.3.0-nightly.20261008.1'], stampDir);
check('stamp exits 0', r.status, 0);
check('stamp wrote package.json', JSON.parse(readFileSync(join(stampDir, 'package.json'), 'utf8')).version, '1.3.0-nightly.20261008.1');
r = cli(['stamp', 'banana'], stampDir);
ok('stamp refuses a version that is not semver', r.status !== 0);

// `promote` reads package.json and CHANGELOG.md AT the nightly's commit, not
// the working tree: main may have moved on since that nightly.
const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const repo = join(scratch, 'repo');
mkdirSync(repo);
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'config', 'user.email', 'gate@example.invalid');
git(repo, 'config', 'user.name', 'gate');
git(repo, 'config', 'commit.gpgsign', 'false');
const commit = (msg, files2) => {
    for (const [name, body] of Object.entries(files2)) writeFileSync(join(repo, name), body);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', msg);
    return git(repo, 'rev-parse', 'HEAD').stdout.trim();
};
const oneSha = commit('one', { 'package.json': '{"version":"1.1.0"}\n', 'CHANGELOG.md': '## [1.1.0]\n\nx\n' });
git(repo, 'tag', 'v1.1.0');
// The release review (tools/lib/releaseReview.mjs): each commit the
// promotions below build is the record's own commit, the record alone, having
// read everything after v1.1.0 up to the commit before it. So they are judged
// on what they test, not refused for a missing review.
const REVIEW_FILE = '.github/release-reviews/1.2.0.md';
mkdirSync(join(repo, '.github', 'release-reviews'), { recursive: true });
let reviewEdits = 0;
const reviewed = (swept, open = 'none') => ({
    [REVIEW_FILE]: `# Release review, 1.2.0\n\nversion: 1.2.0\nfrom: v1.1.0\nswept: ${swept}\nopen: ${open}\n\n## Found and fixed\n\nedit ${++reviewEdits}\n`,
});
const review = (subject = 'Release review') => commit(subject, reviewed(git(repo, 'rev-parse', 'HEAD').stdout.trim()));
commit('release', { 'package.json': '{"version":"1.2.0"}\n', 'CHANGELOG.md': '## [1.2.0]\n\ny\n\n## [1.1.0]\n\nx\n' });
const releaseSha = review();
git(repo, 'tag', 'v1.2.0-nightly.20261008.1');
// main has moved on to the NEXT release since: promoting must not read this.
commit('next release', { 'package.json': '{"version":"1.3.0"}\n', 'CHANGELOG.md': '## [1.3.0]\n\nw\n\n## [1.2.0]\n\ny\n\n## [1.1.0]\n\nx\n' });

const fakeApi = join(scratch, 'releases.json');
writeFileSync(fakeApi, JSON.stringify([
    { tag_name: 'v1.2.0-nightly.20261008.1', draft: false, prerelease: true, published_at: '2026-10-08T06:00:00Z' },
]));
const NIGHTLY_TAG = 'v1.2.0-nightly.20261008.1';
const promote = (extra = [], env = {}) => cli(['promote', '--releases-file', fakeApi, '--main', 'main', ...extra], repo, env);
r = promote(['--nightly', NIGHTLY_TAG]);
check('promote exits 0 for a release commit\'s nightly', r.status, 0);
ok('promote names the nightly\'s commit, not main\'s head', r.stdout.includes(`ref=${releaseSha}`), r.stdout.trim().replace(/\n/g, ' · '));
ok('promote answers the version from that commit, not main\'s 1.3.0', /version=1\.2\.0\n/.test(r.stdout));
r = promote(['--nightly', NIGHTLY_TAG, '--now', '2026-10-09T18:00:00Z']);
ok('promote of a nightly out for a day and a half refuses, saying when it can go',
    r.status !== 0 && /came out 36 hours ago.*released from 2026-10-11 06:00 UTC/s.test(r.stderr), (r.stderr || '').trim());
r = promote(['--nightly', '']);
ok('promote with no nightly named refuses (the stable input left empty)', r.status !== 0 && /Name the nightly/.test(r.stderr), (r.stderr || '').trim());
r = promote(['--nightly', 'v1.2.0-nightly.20261009.1']);
ok('promote of a nightly that was never published refuses', r.status !== 0 && /not a published nightly/.test(r.stderr), (r.stderr || '').trim());
r = cli(['promote', '--releases-file', fakeApi, '--nightly', NIGHTLY_TAG], repo);
ok('promote fails closed when origin/main is not in the clone (never falls back to HEAD)',
    r.status !== 0 && /origin\/main is not in this clone/.test(r.stderr), (r.stderr || '').trim());

// A fix for 1.2.0 found while it was tried: a release branch started at the
// nightly's commit, the fix on it. main has moved on meanwhile.
git(repo, 'branch', 'release/1.2', releaseSha);
git(repo, 'checkout', '-q', 'release/1.2');
const fixSha = commit('Fix what 1.2.0 broke', { 'fix.txt': 'fixed\n' });
const fixHead = review('Review the fix');
git(repo, 'checkout', '-q', 'main');
const summaryFile = join(scratch, 'summary.md');
writeFileSync(summaryFile, '');
r = promote(['--nightly', NIGHTLY_TAG], { GITHUB_STEP_SUMMARY: summaryFile });
ok('with release/1.2, promote builds the branch\'s head, not the nightly\'s commit nor main\'s',
    r.status === 0 && r.stdout.includes(`ref=${fixHead}`) && /version=1\.2\.0\n/.test(r.stdout), (r.stdout + r.stderr).trim().replace(/\n/g, ' · '));
ok('…and the run\'s summary lists what the branch adds after the nightly',
    readFileSync(summaryFile, 'utf8').includes(`\`${fixSha.slice(0, 7)}\` Fix what 1.2.0 broke`), readFileSync(summaryFile, 'utf8'));

mkdirSync(join(repo, 'tools'), { recursive: true });
commit('pipeline change', { 'tools/release.mjs': '// a newer CLI\n' });
r = promote(['--nightly', NIGHTLY_TAG]);
ok('promote refuses when the release pipeline changed on main since the release branch, and says to cherry-pick it',
    r.status !== 0 && /pipeline changed.*tools\/release\.mjs.*Cherry-pick that change onto release\/1\.2/s.test(r.stderr), (r.stderr || '').trim());
git(repo, 'checkout', '-q', 'release/1.2');
mkdirSync(join(repo, 'tools'), { recursive: true });
commit('pipeline change', { 'tools/release.mjs': '// a newer CLI\n' });
const pickedSha = review();
git(repo, 'checkout', '-q', 'main');
r = promote(['--nightly', NIGHTLY_TAG]);
ok('…and promotes once the branch carries it', r.status === 0 && r.stdout.includes(`ref=${pickedSha}`), (r.stdout + r.stderr).trim().replace(/\n/g, ' · '));
// The other scripts main's release.yml runs are named in the summary when the
// built commit has different ones, never refused: they build that commit's code.
mkdirSync(join(repo, '.github', 'workflows'), { recursive: true });
const workflow = { '.github/workflows/release.yml': 'steps:\n  - run: bash tools/smoke.sh\n  - run: node tools/perf.json\n' };
commit('workflow', { ...workflow, 'tools/smoke.sh': 'echo new\n' });
git(repo, 'checkout', '-q', 'release/1.2');
mkdirSync(join(repo, '.github', 'workflows'), { recursive: true });
commit('workflow', { ...workflow, 'tools/smoke.sh': 'echo old\n' });
const workflowPicked = review();
git(repo, 'checkout', '-q', 'main');
writeFileSync(summaryFile, '');
r = promote(['--nightly', NIGHTLY_TAG], { GITHUB_STEP_SUMMARY: summaryFile });
ok('a script release.yml runs that differs on the branch is named in the summary, and the stable still goes ahead',
    r.status === 0 && r.stdout.includes(`ref=${workflowPicked}`) && /differ from main's[^]*- `tools\/smoke\.sh`/.test(readFileSync(summaryFile, 'utf8'))
    && !readFileSync(summaryFile, 'utf8').includes('perf.json'), (r.stderr + readFileSync(summaryFile, 'utf8')).trim());
// main merged into the branch brings its untried commits along: refuse.
git(repo, 'checkout', '-q', 'release/1.2');
const merged = git(repo, 'merge', '-q', '--no-edit', '-X', 'ours', 'main');
git(repo, 'checkout', '-q', 'main');
r = promote(['--nightly', NIGHTLY_TAG]);
ok('a release branch with main merged into it is refused, naming main\'s commits',
    merged.status === 0 && r.status !== 0 && /release\/1\.2 holds \d+ commits of main after v1\.2\.0-nightly\.20261008\.1.*cherry-pick/s.test(r.stderr),
    `${merged.stderr}${r.stdout}${r.stderr}`.trim());
git(repo, 'branch', '-q', '-f', 'release/1.2', workflowPicked);
r = promote(['--nightly', NIGHTLY_TAG]);
ok('…and goes ahead again once the branch holds only its own commits', r.status === 0, (r.stdout + r.stderr).trim());
ok('…and its summary says what the release review read', /Reviewed: everything from v1\.1\.0 to `[0-9a-f]{7}`/.test(readFileSync(summaryFile, 'utf8')),
    readFileSync(summaryFile, 'utf8'));

// The release review: after it, only its own pull request may land.
git(repo, 'checkout', '-q', 'release/1.2');
const lateSha = commit('A late fix nobody reviewed', { 'late.txt': 'late\n' });
git(repo, 'checkout', '-q', 'main');
r = promote(['--nightly', NIGHTLY_TAG]);
ok('a commit after the review that changes code is refused, by name and file',
    r.status !== 0 && /1 commit after the reviewed [0-9a-f]{7} was never reviewed: [0-9a-f]{7} A late fix nobody reviewed \(late\.txt\)/.test(r.stderr), (r.stderr || '').trim());
git(repo, 'checkout', '-q', 'release/1.2');
const resweptSha = commit('Review the late fix', reviewed(lateSha));
git(repo, 'checkout', '-q', 'main');
r = promote(['--nightly', NIGHTLY_TAG]);
ok('…and goes ahead once the review read it too ("swept" moved forward)', r.status === 0 && r.stdout.includes(`ref=${resweptSha}`),
    (r.stdout + r.stderr).trim().replace(/\n/g, ' · '));
git(repo, 'checkout', '-q', 'release/1.2');
commit('Review and a little more', { ...reviewed(lateSha), 'sneak.js': 'more\n' });
git(repo, 'checkout', '-q', 'main');
r = promote(['--nightly', NIGHTLY_TAG]);
ok('a commit that edits the record and changes anything else is refused too: the review\'s own pull request is the record alone',
    r.status !== 0 && /1 commit after the reviewed [0-9a-f]{7} was never reviewed: [0-9a-f]{7} Review and a little more \(sneak\.js\)/.test(r.stderr), (r.stderr || '').trim());
// A merge after the review brings in what it merges: refused, though it
// changes no file of its own (a branch that only edits the record, merged).
git(repo, 'branch', '-q', '-f', 'release/1.2', resweptSha);
git(repo, 'checkout', '-q', '-b', 'side', resweptSha);
commit('Side work', { 'side.txt': 'side\n' });
git(repo, 'checkout', '-q', 'release/1.2');
commit('Record edit', reviewed(lateSha));
const mergedSide = git(repo, 'merge', '-q', '--no-ff', '--no-edit', 'side');
git(repo, 'checkout', '-q', 'main');
git(repo, 'branch', '-q', '-D', 'side');
r = promote(['--nightly', NIGHTLY_TAG]);
ok('a merge after the review is refused with what it brought in',
    mergedSide.status === 0 && r.status !== 0 && /Side work \(side\.txt\)/.test(r.stderr) && /Merge branch 'side' into release\/1\.2 \(side\.txt\)/.test(r.stderr),
    `${mergedSide.stderr}${r.stderr}`.trim());
git(repo, 'branch', '-q', '-f', 'release/1.2', resweptSha);
git(repo, 'checkout', '-q', 'release/1.2');
commit('A finding still open', reviewed(lateSha, '1 finding'));
git(repo, 'checkout', '-q', 'main');
r = promote(['--nightly', NIGHTLY_TAG]);
ok('a review that lists an open finding is refused', r.status !== 0 && /says "open: 1 finding"/.test(r.stderr), (r.stderr || '').trim());
git(repo, 'branch', '-q', '-f', 'release/1.2', workflowPicked);
git(repo, 'branch', '-q', '-D', 'release/1.2');
r = promote(['--nightly', NIGHTLY_TAG]);
ok('with no release branch, promote refuses when the release pipeline changed on main since the nightly',
    r.status !== 0 && /pipeline changed.*tools\/release\.mjs/.test(r.stderr), (r.stderr || '').trim());
git(repo, 'branch', 'release/1.2', `${releaseSha}~1`);
r = promote(['--nightly', NIGHTLY_TAG]);
ok('a release branch started before the nightly is refused',
    r.status !== 0 && /release\/1\.2 does not contain v1\.2\.0-nightly\.20261008\.1/.test(r.stderr), (r.stderr || '').trim());

// release.yml's plan, for the commit the promotion chose: on a release branch
// it publishes as a stable release; a commit on neither main nor its own
// branch is refused. The checkout there has both as origin/ refs.
git(repo, 'branch', '-q', '-f', 'release/1.2', pickedSha);
git(repo, 'update-ref', 'refs/remotes/origin/main', 'main');
git(repo, 'update-ref', 'refs/remotes/origin/release/1.2', 'release/1.2');
const resolveAs = (version, ref) => cli(['resolve'], repo, {
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF_NAME: 'main', GITHUB_SHA: git(repo, 'rev-parse', 'main').stdout.trim(),
    IN_CHANNEL: 'stable', IN_VERSION: version, IN_REF: ref, IN_PREVIOUS: NIGHTLY_TAG,
});
r = resolveAs('1.2.0', pickedSha);
ok('resolve publishes a stable release from its release branch', r.status === 0 && /publish=true/.test(r.stdout) && r.stdout.includes(`ref=${pickedSha}`), (r.stdout + r.stderr).trim().replace(/\n/g, ' · '));
r = resolveAs('1.3.0', pickedSha);
ok('…but not as another line\'s version', r.status !== 0 && /not on main or on release\/1\.3/.test(r.stderr), (r.stderr || '').trim());
// A stable release by any path (here: a commit on main, as a tag pushed by
// hand would be) passes the same review check.
r = resolveAs('1.3.0', git(repo, 'rev-parse', 'main').stdout.trim());
ok('resolve refuses a stable release with no release review, naming the file and the range',
    r.status !== 0 && /no release review \(\.github\/release-reviews\/1\.3\.0\.md\).*since v1\.1\.0/s.test(r.stderr), (r.stderr || '').trim());
const resolvePushed = (tag, sha) => cli(['resolve'], repo, { GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: tag, GITHUB_SHA: sha });
r = resolvePushed('v1.2.0', pickedSha);
ok('a stable tag pushed by hand on its release branch passes when the branch carries its review',
    r.status === 0 && /publish=true/.test(r.stdout) && /channel=stable/.test(r.stdout), (r.stdout + r.stderr).trim().replace(/\n/g, ' · '));
r = resolvePushed('v1.3.0', git(repo, 'rev-parse', 'main').stdout.trim());
ok('…and one pushed on main with no review is refused like any other stable release',
    r.status !== 0 && /no release review \(\.github\/release-reviews\/1\.3\.0\.md\)/.test(r.stderr), (r.stderr || '').trim());
r = resolvePushed('v1.3.0-rc.1', git(repo, 'rev-parse', 'main').stdout.trim());
ok('…while a prerelease tag needs none', r.status === 0 && /prerelease=true/.test(r.stdout), (r.stdout + r.stderr).trim().replace(/\n/g, ' · '));

writeFileSync(fakeApi, JSON.stringify([]));
r = promote(['--nightly', NIGHTLY_TAG]);
ok('promote with no nightly fails', r.status !== 0, (r.stderr || '').trim());

// `plan` on the same repository: nothing published yet, so a nightly is due,
// and main's package.json (1.3.0, ahead of the 1.1.0 tag) sets its numbers.
// Earlier runs of the workflow come from a saved answer too: no network here.
const fakeRuns = join(scratch, 'runs.json');
writeFileSync(fakeRuns, JSON.stringify({ total_count: 0, workflow_runs: [] }));
const plan = (...extra) => cli(['plan', '--releases-file', fakeApi, '--runs-file', fakeRuns, '--now', '2026-10-08T18:23:00Z', ...extra], repo);
r = plan();
check('plan exits 0', r.status, 0);
ok('plan publishes when there is no nightly yet', /publish=true/.test(r.stdout), r.stdout.trim().replace(/\n/g, ' · '));
ok('plan versions it from package.json and the tags', /version=1\.3\.0-nightly\.20261008\.2\b/.test(r.stdout));
git(repo, 'update-ref', 'refs/remotes/origin/release/1.3', 'main');
r = plan();
ok('once release/1.3 is cut, main\'s nightlies are numbered for 1.4.0, above the stable 1.3.0 still to come',
    /version=1\.4\.0-nightly\.20261008\.2\b/.test(r.stdout), r.stdout.trim().replace(/\n/g, ' · '));
git(repo, 'update-ref', '-d', 'refs/remotes/origin/release/1.3');
const run = (event, conclusion, id) => ({ event, conclusion, html_url: `https://github.com/o/r/actions/runs/${id}`, created_at: '2026-10-08T17:23:00Z' });
writeFileSync(fakeRuns, JSON.stringify({ workflow_runs: [run('schedule', 'failure', 7)] }));
r = plan();
ok('plan backs off a commit whose scheduled nightly failed, and links the run', /publish=false/.test(r.stdout) && /actions\/runs\/7/.test(r.stdout));
writeFileSync(fakeRuns, JSON.stringify({ workflow_runs: [run('schedule', 'timed_out', 8)] }));
ok('…and one that timed out', /publish=false/.test(plan().stdout));
writeFileSync(fakeRuns, JSON.stringify({ workflow_runs: [run('workflow_run', 'failure', 11)] }));
r = plan();
ok('…and one started by main\'s passing Gates run', /publish=false/.test(r.stdout) && /actions\/runs\/11/.test(r.stdout));
writeFileSync(fakeRuns, JSON.stringify({ workflow_runs: [run('workflow_dispatch', 'failure', 9), run('schedule', 'success', 10)] }));
ok('a failed run BY HAND (a refused "stable") does not stop the nightly', /publish=true/.test(plan().stdout));
writeFileSync(fakeRuns, JSON.stringify({ workflow_runs: [] }));

writeFileSync(fakeApi, JSON.stringify([
    { tag_name: 'v1.2.0-nightly.20261008.1', draft: false, prerelease: true, published_at: '2026-10-08T15:00:00Z' },
]));
r = plan();
ok('plan skips inside the six hours', /publish=false/.test(r.stdout), r.stdout.trim().replace(/\n/g, ' · '));
r = plan('--force');
ok('plan --force publishes the new commit anyway', /publish=true/.test(r.stdout));

// ---------------------------------------------------------------------------
// 6. The workflows say what this suite assumes
// ---------------------------------------------------------------------------
console.log('\n--- the workflows ---');

// LF whatever the checkout: a Windows clone has CRLF, and `.` stops at the `\r`.
const readYml = (name) => readFileSync(join(repoRoot, '.github', 'workflows', name), 'utf8').replace(/\r\n/g, '\n');
const nightlyYml = readYml('nightly.yml');
const releaseYml = readYml('release.yml');
ok('nightly runs on a schedule', /\n {2}schedule:\n(?: {4}#.*\n)* {4}- cron: '[^']+'/.test(nightlyYml));
ok('nightly runs are serialised and never cancelled mid-publish',
    /concurrency:[\s\S]*?cancel-in-progress:\s*false/.test(nightlyYml));
ok('nightly decides with this script, not inline YAML', /tools\/release\.mjs plan/.test(nightlyYml));
ok('the stable dispatch promotes with this script', /tools\/release\.mjs promote/.test(nightlyYml));
ok('…the nightly it names, from the run\'s input',
    /\n {6}nightly:\n {8}description: [^\n]+\n {8}type: string\n/.test(nightlyYml)
    && nightlyYml.includes('NIGHTLY: ${{ inputs.nightly }}') && nightlyYml.includes('node tools/release.mjs promote --nightly "$NIGHTLY"'));
ok('Gates tests every push to a release branch, whose head a stable is built from',
    /\n {2}push:\n {4}branches: \[[^\]]*'release\/\*\*'/.test(readYml('gates.yml')));
ok('nightly refuses to publish from a branch other than main', /refs\/heads\/main/.test(nightlyYml));
ok('a hand-pushed tag never builds a nightly (they come from the schedule only)',
    /'!v\*-nightly\.\*'/.test(releaseYml));
// The publish step's own `files:` block, not any mention elsewhere.
const publishStep = releaseYml.slice(releaseYml.indexOf('uses: softprops/action-gh-release'));
const filesBlock = (/files: \|\r?\n((?: {12}\S.*\r?\n)+)/.exec(publishStep)?.[1] || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
check('every release carries the zips, the Windows installer, SHA256SUMS, the manifest and its signature',
    filesBlock, ['release/*.zip', 'release/*-setup.exe', 'release/SHA256SUMS', 'release/manifest.json', 'release/manifest.json.sig']);
// The installer is built and checked where the Windows zip is, and travels
// with it to the release job.
{
    const desktopJob = releaseYml.slice(releaseYml.indexOf('\n  desktop:'), releaseYml.indexOf('\n  release:'));
    const builtAt = desktopJob.indexOf('node tools/build-installer.mjs');
    const checkedAt = desktopJob.indexOf('node tools/installer-check.mjs');
    ok('the Windows desktop job builds the installer after packaging, then installs and removes it',
        desktopJob.indexOf('node tools/build-desktop.mjs') < builtAt && builtAt < checkedAt
        && (desktopJob.slice(desktopJob.lastIndexOf('\n      - ', builtAt), builtAt).match(/if: runner\.os == 'Windows'/g) || []).length === 1
        && (desktopJob.slice(desktopJob.lastIndexOf('\n      - ', checkedAt), checkedAt).match(/if: runner\.os == 'Windows'/g) || []).length === 1, desktopJob.slice(builtAt - 200, checkedAt + 80));
    ok('…and uploads it beside the zip', /path: \|\r?\n {12}release\/\*\.zip\r?\n {12}release\/\*-setup\.exe\r?\n/.test(desktopJob));
}
// The signing key is an environment secret: release-stable has a required
// reviewer, so a stable release waits for one person's Approve before its
// key can be read; release-nightly has none; a dry run gets an environment
// with no key at all. The publishing job is the one that runs in it.
const releaseJob = releaseYml.slice(releaseYml.indexOf('\n  release:'), releaseYml.indexOf('\n  image-tags:'));
ok('the publishing job runs in its channel\'s environment, a dry run in one with no key',
    /\n {4}environment:\n {6}name: \$\{\{ needs\.plan\.outputs\.publish != 'true' && 'release-dry-run' \|\| needs\.plan\.outputs\.channel == 'stable' && 'release-stable' \|\| 'release-nightly' \}\}\n/.test(releaseJob));
const signStepAt = releaseJob.indexOf('tools/release.mjs sign');
ok('the manifest is signed after it is written and before the draft is made',
    signStepAt > releaseJob.indexOf('tools/release.mjs assets') && signStepAt < releaseJob.indexOf('uses: softprops/action-gh-release'));
const keyRefs = releaseYml.match(/secrets\.RELEASE_SIGNING_KEY/g) || [];
const signStep = releaseJob.slice(releaseJob.lastIndexOf('\n      - ', signStepAt), releaseJob.indexOf('\n      - ', signStepAt));
ok('the key reaches one step only, the one that signs, and only when it publishes',
    keyRefs.length === 1 && signStep.includes("RELEASE_SIGNING_KEY: ${{ needs.plan.outputs.publish == 'true' && secrets.RELEASE_SIGNING_KEY || '' }}"), signStep);
ok('a dry run signs with a throwaway key, a publishing run never does',
    signStep.includes("THROWAWAY: ${{ needs.plan.outputs.publish != 'true' && '--throwaway' || '' }}") && /sign --dir release --channel "\$CHANNEL" \$THROWAWAY/.test(signStep));
// Attesting needs a token that can mint OIDC tokens. Its own job, so the job
// that holds the signing key and runs on every pull request never has one.
const jobPermissions = (job) => Object.fromEntries([...((/\n {4}permissions:\n((?: {6}[a-z-]+: [a-z]+.*\n)+)/.exec(job) || [])[1] || '').matchAll(/ {6}([a-z-]+): ([a-z]+)/g)].map((m) => [m[1], m[2]]));
const attestAt = releaseYml.indexOf('\n  attest:');
const nextJob = /\r?\n {2}[a-z][\w-]*:/g;
nextJob.lastIndex = attestAt + 1;
const attestJob = releaseYml.slice(attestAt, nextJob.exec(releaseYml)?.index ?? releaseYml.length);
ok('a published release attests the build provenance of its zips and its Windows installer, in a job of its own after the release',
    releaseYml.includes('\n  attest:') && /uses: actions\/attest-build-provenance@[0-9a-f]{40}/.test(attestJob)
    && /subject-path: \|\r?\n {12}release\/\*\.zip\r?\n {12}release\/\*-setup\.exe(\r?\n|$)/.test(attestJob)
    && /needs: \[plan, release\]/.test(attestJob) && /needs\.plan\.outputs\.publish == 'true'/.test(attestJob)
    && jobPermissions(attestJob)['id-token'] === 'write' && jobPermissions(attestJob).attestations === 'write', attestJob);
ok('…and the signing job holds no OIDC token', !jobPermissions(releaseJob)['id-token'], JSON.stringify(jobPermissions(releaseJob)));
// nightly.yml calls release.yml; a caller must grant every permission the
// called jobs ask for, read as well as write, or the nightly fails before it
// starts.
const callerJob = nightlyYml.slice(nightlyYml.indexOf('\n  release:'), nightlyYml.indexOf('uses: ./.github/workflows/release.yml'));
const granted = jobPermissions(callerJob);
const asked = [...releaseYml.split(/\n(?=  [a-z-]+:\n)/)].flatMap((job) => Object.entries(jobPermissions(job)));
const covers = (have, want) => have === 'write' || (have === 'read' && want === 'read');
const ungranted = [...new Set(asked.filter(([scope, level]) => !covers(granted[scope], level)).map(([s, l]) => `${s}: ${l}`))];
ok('nightly grants the release workflow every permission its jobs ask for', asked.length > 0 && ungranted.length === 0, `not granted: ${ungranted.join(', ')}`);
// A called workflow's environment secret reads as '' unless the caller passes
// its secrets on (actions/runner#4453); seven nightlies failed at signing so.
// The calling job is the file's last, so it runs to the end.
const callingJob = nightlyYml.slice(nightlyYml.indexOf('\n  release:'));
ok('nightly passes its secrets to the release workflow, or the signing key reads empty',
    /\n {4}uses: \.\/\.github\/workflows\/release\.yml\n/.test(callingJob) && /\n {4}secrets: inherit\n/.test(callingJob), callingJob);
ok('the plan job decides with releasePlan', /tools\/release\.mjs resolve/.test(releaseYml));
const draftStep = releaseYml.slice(releaseYml.indexOf('uses: softprops/action-gh-release'), releaseYml.indexOf('tools/release.mjs publish'));
ok('the release is created as a draft', /\n\s*draft: true\n/.test(draftStep));
ok('…after the drafts a failed attempt left are cleared',
    releaseYml.indexOf('tools/release.mjs clean-drafts --tag "$TAG"') > 0
    && releaseYml.indexOf('tools/release.mjs clean-drafts') < releaseYml.indexOf('uses: softprops/action-gh-release'));
const refusal = releaseYml.indexOf('tools/release.mjs unpublished --tag "$TAG"');
ok('…a published tag is refused before the image is built too, whose version keeps meaning the image people have',
    (await fakeGitHub(builtFiles, ['unpublished', '--tag', 'v1.0.0'])).status !== 0 && (await fakeGitHub(builtFiles, ['unpublished', '--tag', `v${V}`])).status === 0
    && refusal > 0 && refusal < releaseYml.indexOf('\n  verify:'));
ok('…and published by the step that checks its files, with Latest from the plan',
    /tools\/release\.mjs publish --dir release --version "\$VERSION" --ref "\$REF" --release-id "\$RELEASE_ID" --latest "\$LATEST"/.test(releaseYml)
    && /LATEST: \$\{\{ needs\.plan\.outputs\.latest \}\}/.test(releaseYml));
// The image: one native build per architecture, pushed by digest with no tag,
// then joined under the exact version and nothing else.
const archJob = releaseYml.slice(releaseYml.indexOf('\n  image-arch:'), releaseYml.indexOf('\n  image:'));
const imageJob = releaseYml.slice(releaseYml.indexOf('\n  image:'), releaseYml.indexOf('\n  desktop:'));
ok('each architecture builds on a runner of its own kind, none under emulation',
    /- arch: amd64\n\s+runner: ubuntu-24\.04\n/.test(archJob) && /- arch: arm64\n\s+runner: ubuntu-24\.04-arm\n/.test(archJob)
    && /runs-on: \$\{\{ matrix\.runner \}\}/.test(archJob) && /platforms: linux\/\$\{\{ matrix\.arch \}\}/.test(archJob)
    && !/setup-qemu/.test(releaseYml), archJob.slice(0, 400));
ok('…a real release pushes each one by digest only, a dry run loads it and pushes nothing',
    archJob.includes("outputs: ${{ needs.plan.outputs.publish == 'true' && format('type=image,name={0},push-by-digest=true,name-canonical=true,push=true', steps.name.outputs.image) || '' }}")
    && archJob.includes("load: ${{ needs.plan.outputs.publish != 'true' }}")
    && archJob.includes("tags: ${{ needs.plan.outputs.publish != 'true' && steps.meta.outputs.tags || '' }}")
    && !/\n\s+push: /.test(archJob));
ok('…each one is started and its first visit checked before its digest is handed on',
    archJob.indexOf('tools/first-visit-smoke.sh') > archJob.indexOf('id: build')
    && archJob.indexOf('name: image-digest-${{ matrix.arch }}') > archJob.indexOf('tools/first-visit-smoke.sh'));
ok('the joined image is tagged with its exact version only, from both digests, and hands its digest on',
    /needs: \[plan, image-arch\]/.test(imageJob)
    && /docker buildx imagetools create -t "\$image:\$VERSION" "\$\{sources\[@\]\}"/.test(imageJob)
    && /"\$\{#sources\[@\]\}" != 2/.test(imageJob)
    && /digest: \$\{\{ steps\.join\.outputs\.digest \}\}/.test(imageJob)
    && (imageJob.match(/ -t /g) || []).length === 1
    && !/value=latest|value=nightly|:latest|:nightly/.test(archJob + imageJob), imageJob.slice(0, 400));
// verify: the suites are skipped only on Gates' word for this exact commit,
// and only in a run that publishes; the version check always runs.
const verifyJob = releaseYml.slice(releaseYml.indexOf('\n  verify:'), releaseYml.indexOf('\n  image-arch:'));
const verifySteps = verifyJob.split('\n      - ').slice(1);
const gatesStep = verifySteps.find((s) => s.includes('tools/release.mjs gates-passed'));
ok('verify asks whether Gates passed the planned commit, and only when it publishes',
    !!gatesStep && /^id: gates\n/.test(gatesStep) && gatesStep.includes("if: needs.plan.outputs.publish == 'true'")
    && gatesStep.includes('REF: ${{ needs.plan.outputs.ref }}') && gatesStep.includes('--sha "$REF"')
    && jobPermissions(verifyJob).checks === 'read' && jobPermissions(verifyJob).actions === 'read', gatesStep);
const suiteSteps = ['npm ci', 'npx tsc --noEmit', 'node --check', 'npm test', 'npm run build'].map((cmd) => verifySteps.find((s) => s.includes(cmd)));
ok('…each step Gates already ran is skipped on that answer alone',
    suiteSteps.every((s) => s && s.includes("if: steps.gates.outputs.passed != 'true'")), suiteSteps.map((s) => (s || 'MISSING').split('\n')[0]).join(' | '));
const versionStep = verifySteps.find((s) => s.includes('tools/release.mjs check-version'));
ok('…and the version check runs whatever Gates said', !!versionStep && !/\n\s+if:/.test(versionStep), versionStep);
// The names it looks for are the names Gates' jobs carry: a matrix name with
// its values filled in, or a job named outright.
{
    const gatesYml = readYml('gates.yml');
    const shown = new Set([...gatesYml.matchAll(/\n {4}name: (.+)\n/g)].map((m) => m[1].trim().replace(/^['"]|['"]$/g, '')));
    const os = (/\n\s+os: \[([^\]]*)\]/.exec(gatesYml)?.[1] || '').split(',').map((s) => s.trim().replace(/['"]/g, '')).filter(Boolean);
    const node = (/\n\s+node: \[([^\]]*)\]/.exec(gatesYml)?.[1] || '').split(',').map((s) => s.trim().replace(/['"]/g, '')).filter(Boolean);
    for (const name of [...shown]) {
        if (!name.includes('${{')) continue;
        for (const o of os) for (const n of node) shown.add(name.replace('${{ matrix.os }}', o).replace('${{ matrix.node }}', n));
    }
    const absent = GATES_CHECKS.filter((n) => !shown.has(n));
    ok('Gates (gates.yml) still makes every check verify takes as its word', absent.length === 0, `absent: ${absent.join(', ')}`);
    ok('…and runs on pushes to main, so a squash-merged commit is tested as it is', /\n {2}push:\n {4}branches: \[[^\]]*\bmain\b/.test(gatesYml));
}
const tagsJob = releaseYml.slice(releaseYml.indexOf('\n  image-tags:'));
ok('the moving image tags move after the release is published, from the plan',
    /needs: \[plan, image, release\]/.test(tagsJob) && /needs\.release\.result == 'success'/.test(tagsJob)
    && /MOVING: \$\{\{ needs\.plan\.outputs\.moving_tags \}\}/.test(tagsJob));
ok('no checkout leaves the token in .git/config',
    (releaseYml.match(/uses: actions\/checkout@/g) || []).length === (releaseYml.match(/persist-credentials: false/g) || []).length
    && (nightlyYml.match(/uses: actions\/checkout@/g) || []).length === (nightlyYml.match(/persist-credentials: false/g) || []).length);
// The concurrency group and the plan job's `if` are GitHub expressions; their
// operators (== != && || and parentheses, quoted strings) read the same in JS,
// so they are evaluated here over the events that matter rather than matched
// as text, which would pass with an operator or a parenthesis changed.
const expression = (text) => text.replace(/\s+/g, ' ').trim();
const evaluate = (expr, github, inputs = {}) =>
    new Function('github', 'inputs', 'format', `return (${expr});`)(github, inputs, (f, ...a) => f.replace(/\{(\d+)\}/g, (_, i) => String(a[i])));
const groupText = /\n {2}group: >-\n((?: {4}.*\n)+)/.exec(nightlyYml)?.[1] || '';
const groupExpr = expression(/^\s*release-\$\{\{([\s\S]*)\}\}\s*$/.exec(groupText)?.[1] || 'null');
const planIf = expression(/\n {2}plan:\n {4}if: >-\n((?: {6}.*\n)+)/.exec(nightlyYml)?.[1] || 'null');
const gatesRun = (over = {}) => ({
    event_name: 'workflow_run', repository: 'o/r', run_id: 99,
    event: { workflow_run: { conclusion: 'success', head_branch: 'main', head_repository: { full_name: 'o/r' }, event: 'push', ...over } },
});
const events = {
    'the schedule': [{ event_name: 'schedule', repository: 'o/r', run_id: 99 }, true],
    'a passing push run on main': [gatesRun(), true],
    'a passing dispatched run on main (the merge robot)': [gatesRun({ event: 'workflow_dispatch' }), true],
    'a failed run on main': [gatesRun({ conclusion: 'failure' }), false],
    'a cancelled run on main': [gatesRun({ conclusion: 'cancelled' }), false],
    'a fork\'s pull request from its own branch named main': [gatesRun({ head_repository: { full_name: 'fork/r' }, event: 'pull_request' }), false],
    'a fork\'s branch named main, even if the event read push': [gatesRun({ head_repository: { full_name: 'fork/r' } }), false],
    'a pull request run of this repository': [gatesRun({ event: 'pull_request' }), false],
    'a run on another branch': [gatesRun({ head_branch: 'release/1.7' }), false],
};
for (const [name, [github, goes]] of Object.entries(events)) {
    check(`plan ${goes ? 'goes on' : 'is skipped'} after ${name}`, !!evaluate(planIf, github), goes);
    check(`…and its run queues ${goes ? 'as the nightly' : 'in a group of its own'}`,
        evaluate(groupExpr, github), goes ? 'nightly' : 'turned-away-99');
}
const dispatch = { event_name: 'workflow_dispatch', repository: 'o/r', run_id: 99 };
check('nightly and stable queue separately, so a scheduled tick cannot replace a pending stable run',
    [evaluate(groupExpr, dispatch, { channel: 'stable' }), evaluate(groupExpr, dispatch, { channel: 'nightly' })], ['stable', 'nightly']);
check('a run by hand always plans', !!evaluate(planIf, dispatch), true);
ok('every automatic run asks for the nightly channel, by hand only the input picks',
    nightlyYml.includes("CHANNEL: ${{ github.event_name == 'workflow_dispatch' && inputs.channel || 'nightly' }}"));
ok('nightly also starts when Gates finishes on main',
    /\n {2}workflow_run:\n(?: {4}#.*\n)* {4}workflows: \[Gates\]\n {4}types: \[completed\]\n {4}branches: \[main\]\n/.test(nightlyYml));
ok('a build is stamped with its version before it is packaged',
    (releaseYml.match(/tools\/release\.mjs stamp/g) || []).length >= 2);

try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold a handle */ }

console.log(`\n${pass} passed, ${fail} failed`);
// exitCode, not exit(): the process ends when its last handle has closed
// rather than in the middle of one closing.
process.exitCode = fail ? 1 : 0;
