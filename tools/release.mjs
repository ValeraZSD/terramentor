#!/usr/bin/env node
/**
 * The release workflows' decisions and files, as one script the gates can run.
 *
 *   node tools/release.mjs plan [--force] [--now ISO]      should the schedule publish main now, and as what
 *   node tools/release.mjs promote --nightly TAG           the stable release that nightly (and its release/X.Y) becomes,
 *                                                          once its release review is in (tools/lib/releaseReview.mjs)
 *   node tools/release.mjs resolve                         what release.yml builds (event + inputs from env)
 *   node tools/release.mjs gates-passed --sha SHA          did the Gates workflow already pass this commit's push
 *   node tools/release.mjs check-version --channel C --version V
 *   node tools/release.mjs stamp <version>                 write the version into package.json + lock
 *   node tools/release.mjs assets --dir release --channel C --version V --commit SHA
 *   node tools/release.mjs sign --dir release --channel C [--throwaway]   manifest.json → manifest.json.sig (key in RELEASE_SIGNING_KEY)
 *   node tools/release.mjs notes --channel C --version V --sha SHA [--since TAG] [--out FILE]
 *   node tools/release.mjs clean-drafts --tag vV               delete drafts a failed attempt left
 *   node tools/release.mjs publish --dir release --version V --ref SHA --release-id ID --latest true|false
 *
 * `plan` and `promote` read the repository's releases from the GitHub API
 * (`GITHUB_TOKEN` if set, anonymous otherwise; `--releases-file` reads a saved
 * response instead) and everything else from git in the current directory, so
 * run them from a full clone with tags. Answers go to stdout as `key=value`
 * lines and, inside Actions, to `$GITHUB_OUTPUT` and the job summary.
 *
 * The decisions themselves are in tools/lib/releaseChannel.mjs; this file only
 * collects their inputs. Run `plan` on your own machine to see what the next
 * scheduled run would do: it publishes nothing.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, createReadStream, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { basename, join } from 'node:path';
import {
    buildManifest, checkBuildVersion, highestStable, isSemver, latestNightly, namedNightly, nightlyBase, nightlyDecision,
    releaseBranch, versionCore, workflowScripts,
    nightlyNotes, nightlyVersion, promotion, releaseBody, releasePlan, sha256sums, stampedPackage, utcDate, assetPlatform, installerAsset,
    draftProblems, lookUpGates,
} from './lib/releaseChannel.mjs';
import { gatherReview, reviewCheck, reviewPath } from './lib/releaseReview.mjs';
import { repoSlug } from '../server/version.js';
import { MAC_APP_IN_BUNDLE } from '../server/appPlacement.js';
import {
    entryBytes, readCentralDirectory, readEndRecord, RELEASE_KEYS, SIGNATURE_NAME, TAIL_BYTES, topFolder, verifySignedManifest,
} from '../desktop/updateCore.js';

const [command, ...rest] = process.argv.slice(2);
const args = { _: [] };
for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) { args._.push(a); continue; }
    const key = a.slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) args[key] = true;
    else { args[key] = next; i++; }
}

function git(...gitArgs) {
    const r = spawnSync('git', gitArgs, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`git ${gitArgs.join(' ')}: ${(r.stderr || '').trim()}`);
    return r.stdout.trim();
}
const gitOk = (...gitArgs) => spawnSync('git', gitArgs, { encoding: 'utf8' }).status === 0;
const gitTry = (...gitArgs) => { try { return git(...gitArgs); } catch { return null; } };

const repo = () => args.repo || process.env.GITHUB_REPOSITORY || repoSlug();
const tagsHere = () => git('tag', '-l').split('\n').map((t) => t.trim()).filter(Boolean);
const commitOf = (tag) => {
    const sha = gitTry('rev-parse', `${tag}^{commit}`);
    if (!sha) throw new Error(`${tag} is a published release but not a tag in this clone; fetch the tags (actions/checkout with fetch-depth: 0).`);
    return sha;
};

/** One GitHub API call for this repository, with GITHUB_TOKEN when there is
 *  one. GITHUB_API_URL is what Actions itself sets; the gates point it at a
 *  local stand-in. `signal` lets a caller hold several calls to one deadline;
 *  without one, each call gets 60 seconds. */
async function github(path, { method = 'GET', body, signal = AbortSignal.timeout(60_000) } = {}) {
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    const api = process.env.GITHUB_API_URL || 'https://api.github.com';
    const res = await fetch(`${api}/repos/${repo()}${path}`, {
        method,
        headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'terramentor-release',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal,
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} to ${method} ${path}`);
    return res.status === 204 ? null : res.json();
}

async function releases() {
    if (args['releases-file']) return JSON.parse(readFileSync(args['releases-file'], 'utf8'));
    // One page of the newest hundred is enough: the newest nightly is among
    // them unless a hundred stable releases came after it.
    return github('/releases?per_page=100');
}

/** The published nightly release with this tag, or null: asked by tag, so a
 *  nightly a patch release is cut from months later is still found. */
async function nightlyRelease(tag) {
    if (args['releases-file']) return namedNightly(await releases(), tag);
    try {
        return namedNightly([await github(`/releases/tags/${encodeURIComponent(tag)}`)], tag);
    } catch (e) {
        if (/answered 404 /.test(e.message)) return null;
        throw e;
    }
}

/** Events that start the Nightly workflow by themselves: the hourly schedule and
 *  a Gates run finishing on main. */
const AUTOMATIC = new Set(['schedule', 'workflow_run']);

/** The newest AUTOMATIC run of the Nightly workflow on this commit that failed
 *  or timed out, as `{url, at}`, or null. Runs by hand never count. Unknown (no
 *  permission, no network) reads as none: the backoff saves emails and runner
 *  time, and must never be why a nightly is skipped. */
async function failedRunOn(sha) {
    try {
        // One query per event, so runs by hand on the same commit never push an
        // automatic one off the page. A run's head_sha is GITHUB_SHA, the commit
        // the plan job checks out, for a Gates-started run as for a scheduled one.
        const bodies = args['runs-file']
            ? [JSON.parse(readFileSync(args['runs-file'], 'utf8'))]
            : await Promise.all([...AUTOMATIC].map((event) =>
                github(`/actions/workflows/nightly.yml/runs?head_sha=${sha}&event=${event}&status=completed&per_page=20`)));
        const run = bodies.flatMap((body) => body?.workflow_runs || [])
            .filter((r) => AUTOMATIC.has(r.event) && ['failure', 'timed_out', 'startup_failure'].includes(r.conclusion))
            .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
        return run ? { url: run.html_url, at: run.created_at } : null;
    } catch (e) {
        process.stderr.write(`could not read earlier runs (${e.message}); not backing off\n`);
        return null;
    }
}

/** main as fetched from GitHub. No fallback to HEAD: "is this commit on main"
 *  must fail closed, and a checkout made by a release workflow always has it. */
function mainRef() {
    const ref = args.main || 'origin/main';
    if (!gitOk('rev-parse', '--verify', '--quiet', `${ref}^{commit}`)) {
        throw new Error(`${ref} is not in this clone, so nothing can be shown to be on main; fetch it (actions/checkout with fetch-depth: 0).`);
    }
    return ref;
}

/** The files a promotion runs from two commits at once: release.yml from main,
 *  the script it calls from the commit being built. */
const PIPELINE_FILES = ['.github/workflows/release.yml', 'tools/release.mjs', 'tools/lib/releaseChannel.mjs', 'tools/lib/releaseReview.mjs'];

/** Print the answers, and hand them to the workflow when there is one. */
function answer(values, summary) {
    const lines = Object.entries(values).map(([k, v]) => `${k}=${v}`);
    process.stdout.write(`${lines.join('\n')}\n`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
    if (summary && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
}

async function plan() {
    const now = args.now ? Date.parse(args.now) : Date.now();
    const headSha = args.sha || git('rev-parse', 'HEAD');
    const tags = tagsHere();
    const packageVersion = JSON.parse(git('show', `${headSha}:package.json`)).version;
    const found = latestNightly(await releases());
    let last = null, lastIsAncestor = false;
    if (found) {
        last = { ...found, sha: commitOf(found.tag) };
        lastIsAncestor = gitOk('merge-base', '--is-ancestor', last.sha, headSha);
    }
    const failedOnHead = args.force ? null : await failedRunOn(headSha);
    const decision = nightlyDecision({ last, headSha, lastIsAncestor, now, force: !!args.force, failedOnHead });
    // The release branches on the remote (origin/release/X.Y): a cut one moves
    // main's nightlies on to the next minor (nightlyBase).
    const lines = (gitTry('for-each-ref', '--format=%(refname)', 'refs/remotes/origin/release/') || '')
        .split('\n').filter(Boolean).map((r) => r.replace(/^refs\/remotes\/origin\//, ''));
    const version = nightlyVersion({ base: nightlyBase({ packageVersion, tags, lines }), date: utcDate(now), tags });
    const stable = highestStable(tags);
    const previous = last?.tag || (stable ? `v${stable}` : '');
    answer(
        { publish: decision.publish, version, ref: headSha, previous, reason: decision.reason },
        `### Nightly\n\n${decision.publish ? '**Publishing**' : '**Skipping**'} \`${version}\` from \`${headSha.slice(0, 7)}\`: ${decision.reason}\n`,
    );
    if (decision.stuck) {
        process.stderr.write(`${process.env.GITHUB_ACTIONS ? '::error::' : ''}${decision.reason}\n`);
        process.exitCode = 1;
    }
}

async function promote() {
    const tags = tagsHere();
    const requested = typeof args.nightly === 'string' ? args.nightly.trim() : '';
    const found = requested ? await nightlyRelease(requested) : null;
    const nightly = found ? { tag: found.tag, sha: commitOf(found.tag), publishedAt: found.publishedAt } : null;
    const main = mainRef();
    const onMain = !!nightly && gitOk('merge-base', '--is-ancestor', nightly.sha, main);
    const show = (sha, file) => gitTry('show', `${sha}:${file}`);
    const nightlyPkgVersion = nightly ? JSON.parse(show(nightly.sha, 'package.json') || '{}').version : null;
    // Its release branch, beside main on the same remote (origin/release/X.Y),
    // when one has been started.
    let line = null;
    if (nightly && versionCore(nightlyPkgVersion)) {
        const name = releaseBranch(nightlyPkgVersion);
        const lineSha = gitTry('rev-parse', '--verify', '--quiet', `${main.replace(/main$/, name)}^{commit}`);
        if (lineSha) {
            const containsNightly = gitOk('merge-base', '--is-ancestor', nightly.sha, lineSha);
            const log = containsNightly ? git('log', '--no-merges', '--format=%H%x09%s', `${nightly.sha}..${lineSha}`) : '';
            const commits = log ? log.split('\n').map((l) => { const [sha, ...s] = l.split('\t'); return { sha, subject: s.join('\t') }; }) : [];
            // Commits after the nightly that main also has: merged in, not cherry-picked.
            const after = containsNightly ? git('rev-list', lineSha, `^${nightly.sha}`) : '';
            const own = containsNightly ? git('rev-list', lineSha, `^${nightly.sha}`, `^${main}`) : '';
            const ownSet = new Set(own.split('\n').filter(Boolean));
            const fromMain = after.split('\n').filter((s) => s && !ownSet.has(s));
            line = { name, sha: lineSha, containsNightly, commits, fromMain };
        }
    }
    const built = line?.containsNightly ? line.sha : nightly?.sha;
    const changed = built ? git('diff', '--name-only', built, main, '--', ...PIPELINE_FILES) : '';
    // The other scripts main's release.yml runs from the built commit. They may
    // rightly differ (they build that commit's code), so they are named, not refused.
    const scripts = workflowScripts(gitTry('show', `${main}:.github/workflows/release.yml`) || '')
        .filter((f) => !PIPELINE_FILES.includes(f));
    const scriptsDiffer = built && scripts.length ? git('diff', '--name-only', built, main, '--', ...scripts).split('\n').filter(Boolean) : [];
    const p = promotion({
        requested,
        nightly,
        onMain,
        nightlyVersion: nightlyPkgVersion,
        line,
        packageVersion: built ? JSON.parse(show(built, 'package.json') || '{}').version : null,
        tags,
        changelog: (built && show(built, 'CHANGELOG.md')) || '',
        pipelineChanged: changed.split('\n').filter(Boolean),
        now: args.now ? Date.parse(args.now) : Date.now(),
    });
    // The release review (tools/lib/releaseReview.mjs): the code since the last
    // stable release was read as a whole, and nothing landed after that but
    // the review's own pull request.
    const review = reviewCheck(gatherReview({ git, gitOk, gitTry, built: p.sha, version: p.version, tags }));
    const late = review.late.length
        ? `after it only the record and the ${review.late.length} file${review.late.length === 1 ? '' : 's'} it names as fixed: `
            + `${review.late.slice(0, 20).map((f) => `\`${f}\``).join(', ')}${review.late.length > 20 ? ', ...' : ''}`
        : 'nothing after it but the record';
    const reviewed = `\n\nReviewed: everything from ${review.from === 'none' ? 'the first commit' : review.from} to `
        + `\`${review.swept.slice(0, 7)}\` (\`${reviewPath(p.version)}\`), ${late}.\n`;
    const from = p.line ? `${p.from} through ${p.line}` : p.from;
    const fixes = p.fixes.length
        ? `\n\n${p.line} adds ${p.fixes.length} commit${p.fixes.length === 1 ? '' : 's'} after ${p.from}:\n\n${p.fixes.map((c) => `- \`${c.sha.slice(0, 7)}\` ${c.subject}`).join('\n')}\n`
        : p.line ? `\n\n${p.line} adds nothing after ${p.from}.\n` : '';
    const differ = scriptsDiffer.length
        ? `\n\nThese scripts the release workflow runs differ from main's; if a build step fails on how it calls one, `
          + `cherry-pick main's change to it:\n\n${scriptsDiffer.map((f) => `- \`${f}\``).join('\n')}\n`
        : '';
    answer(
        { publish: true, version: p.version, ref: p.sha, previous: p.from, reason: `Promoting ${from} (${p.sha}) as ${p.tag}.` },
        `### Stable\n\nPromoting **${p.from}**${p.line ? ` through **${p.line}**` : ''} (\`${p.sha.slice(0, 7)}\`) as **${p.tag}**.${fixes}${reviewed}${differ}\n`,
    );
}

/** release.yml's plan: what this run builds, read from the event and the
 *  workflow_call inputs in the environment. */
function resolve() {
    const env = process.env;
    const candidate = env.IN_VERSION ? env.IN_REF : env.GITHUB_SHA;
    const main = gitOk('rev-parse', '--verify', '--quiet', 'origin/main^{commit}') ? 'origin/main' : null;
    // A stable release may also come from its own release branch.
    const version = env.IN_VERSION || String(env.GITHUB_REF_NAME || '').replace(/^v/, '');
    const line = versionCore(version) ? `origin/${releaseBranch(version)}` : null;
    const onLine = !!candidate && !!line && gitOk('rev-parse', '--verify', '--quiet', `${line}^{commit}`)
        && gitOk('merge-base', '--is-ancestor', candidate, line);
    const { movingTags, ...plan } = releasePlan({
        event: env.GITHUB_EVENT_NAME,
        refName: env.GITHUB_REF_NAME,
        sha: env.GITHUB_SHA,
        input: { channel: env.IN_CHANNEL, version: env.IN_VERSION, ref: env.IN_REF, previous: env.IN_PREVIOUS },
        dry: { version: env.DRY_VERSION, previous: env.DRY_PREVIOUS },
        tags: tagsHere(),
        onMain: !!candidate && !!main && gitOk('merge-base', '--is-ancestor', candidate, main),
        onLine,
    });
    // Every path to a stable release passes the review check, a tag pushed by
    // hand too; a prerelease tag (v1.3.0-rc.1) moves nothing and needs none.
    if (plan.publish && plan.channel === 'stable' && !plan.prerelease) {
        reviewCheck(gatherReview({ git, gitOk, gitTry, built: plan.ref, version: plan.version, tags: tagsHere() }));
    }
    answer({ ...plan, moving_tags: movingTags.join(' '), built_at: git('show', '-s', '--format=%cI', plan.ref) });
}

/**
 * Whether the Gates workflow already ran the guard suite on `--sha` and passed
 * (lookUpGates in tools/lib/releaseChannel.mjs), as `passed=true|false`. Any
 * answer GitHub cannot give (no permission, no network, an error) is `false`,
 * and the release runs the suite itself: this only ever saves time. The whole
 * lookup shares one deadline, 60 seconds (`--deadline-ms` sets it for the
 * gates), so a slow API costs a minute at most before the suite runs.
 */
async function gatesPassedCmd() {
    const sha = String(args.sha || '');
    let verdict;
    try {
        // Inside the try: a deadline out of range is an error like any other.
        const signal = AbortSignal.timeout(Number(args['deadline-ms']) || 60_000);
        verdict = await lookUpGates({ sha, signal, get: (path, options) => github(path, options) });
    } catch (e) {
        verdict = { passed: false, reason: `Could not read the checks of ${sha} (${e.message}).` };
    }
    const next = verdict.passed ? 'The guard suites are not run again here.' : 'Running the guard suites here.';
    answer({ passed: verdict.passed, reason: verdict.reason }, `### Gates\n\n${verdict.reason} ${next}\n`);
}

/** The files a release carries: the zips, the Windows installer, SHA256SUMS
 *  and manifest.json in `dir`. */
async function releaseFiles(dir, version) {
    const names = readdirSync(dir).filter((n) => assetPlatform(n, version) || installerAsset(n, version)
        || n === 'SHA256SUMS' || n === 'manifest.json' || n === SIGNATURE_NAME);
    const files = [];
    for (const name of names) files.push({ name, size: statSync(join(dir, name)).size, sha256: await sha256(join(dir, name)) });
    return files;
}

/**
 * Before the draft is made: refuse a tag that is already published, and
 * delete the drafts an earlier attempt left.
 *
 * A published release is never rebuilt in place. The release action would turn
 * it back into a draft to upload the new files, and if the check after that
 * failed, a release people had already installed would vanish from the update
 * check. Delete the release on GitHub first if it really has to be rebuilt.
 *
 * Deleted: any draft of this tag, so the action makes a fresh one on this
 * run's commit instead of reusing a stale one, and, when this run is itself a
 * nightly, any other nightly draft (a retry after midnight has a new version,
 * so its old draft would never be cleared otherwise). Nightly runs queue one
 * at a time; a stable run must not touch nightly drafts, since one may be
 * between its draft and its publish step right now.
 */
async function cleanDrafts() {
    const all = await releases();
    if (all.some((r) => !r.draft && r.tag_name === args.tag)) {
        throw new Error(`${args.tag} is already published. A published release is not rebuilt in place; delete it on GitHub first if it must be.`);
    }
    const nightlyRun = /-nightly\./.test(args.tag || '');
    for (const r of all) {
        if (r.draft && (r.tag_name === args.tag || (nightlyRun && /-nightly\./.test(r.tag_name || '')))) {
            await github(`/releases/${r.id}`, { method: 'DELETE' });
            process.stdout.write(`deleted a leftover draft of ${r.tag_name} (${r.id})\n`);
        }
    }
}

/**
 * Make the draft release public, after checking that every file built here
 * is attached to it intact and that its tag will land on the planned commit.
 * Another draft of the same tag (a second one the release action made) is
 * deleted first, so the release a reader finds is the one that was checked.
 */
async function publish() {
    const id = Number(args['release-id']);
    if (!Number.isInteger(id) || id <= 0) throw new Error('--release-id is required');
    const release = await github(`/releases/${id}`);
    const files = await releaseFiles(args.dir, args.version);
    const problems = draftProblems({ release, files, ref: args.ref });
    // A draft that matches a build missing one of these would still pass the
    // comparison above; an install could not take that release.
    for (const name of ['manifest.json', SIGNATURE_NAME]) {
        if (!files.some((f) => f.name === name)) problems.push(`${name} is not in ${args.dir}`);
    }
    if (problems.length) throw new Error(`Not publishing ${release?.tag_name}: ${problems.join('; ')}`);
    for (const other of await releases()) {
        if (other.draft && other.tag_name === release.tag_name && other.id !== id) {
            await github(`/releases/${other.id}`, { method: 'DELETE' });
            process.stdout.write(`deleted a leftover draft of ${other.tag_name} (${other.id})\n`);
        }
    }
    await github(`/releases/${id}`, { method: 'PATCH', body: { draft: false, make_latest: args.latest === 'true' ? 'true' : 'false' } });
    answer({ published: release.tag_name }, `### Published\n\n${release.tag_name}, every file checked against this build.\n`);
}

function checkVersion() {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    const reason = checkBuildVersion({ channel: args.channel, version: args.version, packageVersion: pkg.version });
    if (reason) throw new Error(reason);
    process.stdout.write(`${args.channel} ${args.version} agrees with package.json ${pkg.version}\n`);
}

function stamp() {
    const version = args._[0];
    if (!isSemver(version)) throw new Error(`"${version}" is not a semver version`);
    const out = stampedPackage({
        packageJson: readFileSync('package.json', 'utf8'),
        packageLock: readFileSync('package-lock.json', 'utf8'),
        version,
    });
    writeFileSync('package.json', out.packageJson);
    writeFileSync('package-lock.json', out.packageLock);
    process.stdout.write(`package.json and package-lock.json now say ${version}\n`);
}

const sha256 = (file) => new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
});

/**
 * The package's own file list (`files.json`, written by build-desktop), as the
 * manifest names it: its path, size and hash. That hash is what lets an
 * installed copy take single files out of the zip and still check each one
 * against the release (server/appUpdate.js). Read with the updater's own zip
 * reader, so the two can never disagree about where a file is. A package
 * without one (built before the list existed) gets none, and the updater
 * offers that release as a download instead.
 *
 * `{ files }` for a package that is the app folder (Windows, Linux),
 * `{ bundle: { root, files } }` for a macOS package, whose app sits inside
 * `Terramentor.app/Contents/Resources/app` with its list beside it
 * (desktop/updateCore.js fileListRef says why the two are separate keys).
 */
function fileListOf(zipPath) {
    const buf = readFileSync(zipPath);
    const end = readEndRecord(buf.subarray(Math.max(0, buf.length - TAIL_BYTES)), buf.length);
    const entries = readCentralDirectory(buf.subarray(end.offset, end.offset + end.size), end.offset);
    const top = topFolder(entries);
    const describe = (entry) => {
        const bytes = entryBytes(entry, buf.subarray(entry.start, entry.end));
        return { path: 'files.json', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    };
    const flat = entries.find((e) => e.name === `${top}files.json`);
    if (flat) return { files: describe(flat) };
    const inBundle = new RegExp(`^${top.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^/]+\\.app/${MAC_APP_IN_BUNDLE})/files\\.json$`);
    const listed = entries.filter((e) => inBundle.test(e.name));
    if (listed.length > 1) throw new Error(`${basename(zipPath)} holds more than one app bundle`);
    if (listed.length === 1) return { bundle: { root: inBundle.exec(listed[0].name)[1], files: describe(listed[0]) } };
    return {};
}

async function assets() {
    const dir = args.dir;
    const zips = readdirSync(dir).filter((n) => assetPlatform(n, args.version));
    if (!zips.length) throw new Error(`No Terramentor-${args.version}-<platform>.zip in ${dir}`);
    const files = [];
    for (const name of zips) {
        const path = join(dir, name);
        files.push({ name, size: statSync(path).size, sha256: await sha256(path), ...fileListOf(path) });
    }
    const manifest = buildManifest({
        repo: repo(), channel: args.channel, version: args.version, commit: args.commit,
        builtAt: args['built-at'] || new Date().toISOString(),
        // The expiry counts from now, not from the commit's date: a promotion
        // or a tag on an old commit would otherwise start out expired.
        issuedAt: args['issued-at'] || new Date().toISOString(), files,
    });
    writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    const own = { name: 'manifest.json', size: statSync(join(dir, 'manifest.json')).size, sha256: await sha256(join(dir, 'manifest.json')) };
    // The installer is hashed with the rest, and only here: the manifest is
    // what an installed copy updates from, and that is always the zip.
    const installers = [];
    for (const name of readdirSync(dir).filter((n) => installerAsset(n, args.version))) {
        installers.push({ name, size: statSync(join(dir, name)).size, sha256: await sha256(join(dir, name)) });
    }
    writeFileSync(join(dir, 'SHA256SUMS'), sha256sums([...files, ...installers, own]));
    const table = [...files, ...installers].map((f) => `| ${f.name} | ${(f.size / 1e6).toFixed(1)} MB | \`${f.sha256.slice(0, 16)}…\` |`).join('\n');
    answer({ manifest: join(dir, 'manifest.json') }, `### Assets\n\n| file | size | sha256 |\n|---|---|---|\n${table}\n`);
}

/**
 * manifest.json.sig: an Ed25519 signature of manifest.json's exact bytes, which
 * is what an installed copy checks before it downloads anything else
 * (desktop/updateCore.js verifySignedManifest). The private key comes from
 * RELEASE_SIGNING_KEY (PKCS#8 PEM), a secret of the `release-<channel>`
 * environment the publishing job runs in; it is read from the environment
 * only, never written to disk and never printed.
 *
 * The key must be one RELEASE_KEYS lists for this channel, and the result must
 * pass the app's own check: a secret swapped between the two environments, or
 * a key the app does not carry yet, would publish a release no installed copy
 * can take, so it fails the build here instead. `--trust FILE` replaces the
 * list, for the gates. A dry run (`--throwaway`) has no key and signs with
 * one made for the run, so the step itself is still exercised.
 */
function signManifest() {
    const channel = args.channel;
    const bytes = readFileSync(join(args.dir, 'manifest.json'));
    const manifest = JSON.parse(bytes.toString('utf8'));
    if (manifest.channel !== channel) throw new Error(`The manifest is a ${manifest.channel} release; refusing to sign it as ${channel}.`);
    const pem = process.env.RELEASE_SIGNING_KEY || '';
    let privateKey, keys, id;
    if (args.throwaway) {
        if (pem.trim()) throw new Error('--throwaway is for a dry run, which has no signing key, and this run has one.');
        const pair = generateKeyPairSync('ed25519');
        privateKey = pair.privateKey;
        id = 'a throwaway key (dry run, not trusted by any install)';
        keys = [{ id, channel, key: pair.publicKey.export({ format: 'jwk' }).x }];
    } else {
        if (!pem.trim()) throw new Error(`No signing key: RELEASE_SIGNING_KEY is empty. Does this job run in the release-${channel} environment?`);
        // The key's text is never part of an error message.
        try { privateKey = createPrivateKey(pem); } catch { throw new Error('RELEASE_SIGNING_KEY is not a private key in PEM form.'); }
        if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('RELEASE_SIGNING_KEY is not an Ed25519 key.');
        const x = createPublicKey(privateKey).export({ format: 'jwk' }).x;
        const trusted = args.trust ? JSON.parse(readFileSync(args.trust, 'utf8')) : RELEASE_KEYS;
        const listed = trusted.find((k) => k.key === x && k.channel === channel);
        if (!listed) {
            throw new Error(`The signing key is not one this app lists for ${channel} releases (desktop/updateCore.js RELEASE_KEYS), so no installed copy could take this release.`);
        }
        id = listed.id;
        keys = trusted;
    }
    const sig = cryptoSign(null, bytes, privateKey);
    // What an installed copy will do with it, before anything is published.
    verifySignedManifest(bytes, sig, { keys, channels: [channel] });
    writeFileSync(join(args.dir, SIGNATURE_NAME), sig);
    answer({ signed: id }, `### Signed\n\nmanifest.json, with ${id}.\n`);
}

/** The release body: CHANGELOG section (stable) or commits since the last
 *  nightly (nightly), then the install text for this exact tag. */
function notes() {
    const channel = args.channel || 'nightly';
    let nightlyText = '';
    if (channel === 'nightly') {
        const since = args.since && gitOk('rev-parse', '--verify', '--quiet', `${args.since}^{commit}`) ? args.since : null;
        const range = since ? `${since}..${args.sha}` : args.sha;
        const log = git('log', '--no-merges', '--format=%H%x09%s', ...(since ? [] : ['-n', '30']), range);
        const commits = log ? log.split('\n').map((l) => { const [sha, ...s] = l.split('\t'); return { sha, subject: s.join('\t') }; }) : [];
        nightlyText = nightlyNotes({ version: args.version, sha: args.sha, since, commits });
    }
    const changelog = channel === 'stable' ? gitTry('show', `${args.sha}:CHANGELOG.md`) || '' : '';
    const body = releaseBody({ channel, version: args.version, repo: repo(), changelog, nightlyText });
    if (args.out) writeFileSync(args.out, body);
    else process.stdout.write(body);
}

// exitCode, never exit(): after a fetch, ending the process while its socket is
// still closing trips a libuv assertion on Windows and turns a clean refusal
// into a crash with the wrong exit code.
const commands = { plan, promote, resolve, 'gates-passed': gatesPassedCmd, 'check-version': checkVersion, stamp, assets, sign: signManifest, notes, 'clean-drafts': cleanDrafts, publish };
if (!commands[command]) {
    process.stderr.write(`usage: node tools/release.mjs ${Object.keys(commands).join('|')} …\n`);
    process.exitCode = 2;
} else {
    try {
        await commands[command]();
    } catch (e) {
        process.stderr.write(`${process.env.GITHUB_ACTIONS ? '::error::' : ''}${e.message}\n`);
        process.exitCode = 1;
    }
}
