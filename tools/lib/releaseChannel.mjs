// The decisions behind the nightly and stable release channels, as plain
// functions of their inputs (tags, releases, package.json, the clock), so
// tools/release-gates.mjs can drive every branch without GitHub or git.
// tools/release.mjs gathers the inputs and is the only caller.
//
// The model: a schedule publishes main as a prerelease when there
// is something new and the last one is at least six hours old, and a stable
// release PROMOTES the commit of a nightly the maintainer names (the one that
// was tried), so what reaches everyone is the code nightly users already ran.
// main keeps moving meanwhile. A fix that release needs goes onto its own
// branch, `release/X.Y`, started at that nightly's commit, and the stable is
// then built from that branch. One difference: the stable version is not
// stamped on at release time. It is the version package.json carries at that
// commit, written by an ordinary release pull request with its CHANGELOG line,
// so main, the tag and the running app never disagree about what 1.2.0 is.

import { compareVersions } from '../../server/version.js';
import { BUNDLE_ROOT, safeRelPath } from '../../desktop/updateCore.js';

/** The schedule never publishes twice inside this window. */
export const NIGHTLY_GAP_MS = 6 * 60 * 60 * 1000;

/**
 * How long a stable release waits after the nightly it is cut from, so the
 * people on the Nightly channel meet that build first. Nothing else waits:
 * main keeps merging and publishing nightlies (numbered for the next minor
 * once the cut's release branch exists, see nightlyBase), and the release's
 * review and its fixes on release/X.Y happen inside these days. A patch
 * release built from its release/X.Y branch after X.Y.0 does not wait: it
 * carries fixes only, and a security fix must reach stable installs at once.
 * A tag pushed by hand (release.yml's `resolve`) names no nightly and skips
 * the wait; only the maintainer can push one (docs/RELEASING.md).
 */
export const STABLE_WAIT_MS = 3 * 24 * 60 * 60 * 1000;

/** How long a release's manifest stays installable with one click, by
 *  channel, counted from when the manifest is written. A nightly is replaced
 *  whenever main moves, so a month is generous; a stable release has to
 *  outlast the longest gap between two of them. Past it, an install offered
 *  that release is sent to the release page instead, until the next one. */
export const MANIFEST_LIFETIME_DAYS = Object.freeze({ stable: 365, nightly: 30 });

/** How long the schedule leaves a commit whose scheduled nightly failed. */
export const FAILED_RETRY_MS = 24 * 60 * 60 * 1000;

const STABLE_TAG = /^v(\d+\.\d+\.\d+)$/;
const NIGHTLY_TAG = /^v(\d+\.\d+\.\d+)-nightly\.(\d{8})\.(\d+)$/;
const NIGHTLY_VERSION = /^(\d+\.\d+\.\d+)-nightly\.\d{8}\.\d+$/;
const CORE = /^v?(\d+)\.(\d+)\.(\d+)/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const maxVersion = (a, b) => (compareVersions(a, b) >= 0 ? a : b);

/** `1.2.3-rc.1` → `1.2.3`; null for anything that is not X.Y.Z-shaped. */
export function versionCore(v) {
    const m = CORE.exec(String(v || ''));
    return m ? `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}` : null;
}

export const isSemver = (v) => SEMVER.test(String(v || ''));

/** The newest plain `vX.Y.Z` tag, as `X.Y.Z`. A tag counts even without a
 *  release behind it: v1.1.0 failed its build and published nothing, and a
 *  nightly that previewed "1.1.0" afterwards would preview a number that can
 *  never ship. */
export function highestStable(tags) {
    let best = null;
    for (const t of tags) {
        const m = STABLE_TAG.exec(t);
        if (m && (!best || compareVersions(m[1], best) > 0)) best = m[1];
    }
    return best;
}

export function nextMinor(core) {
    const [maj, min] = versionCore(core).split('.').map(Number);
    return `${maj}.${min + 1}.0`;
}

/**
 * The X.Y.Z a nightly previews: the next minor after the newest stable tag,
 * unless package.json is already further ahead (a release pull request has
 * merged and its tag is not cut yet, or a major is coming), and the minor
 * after package.json's once that release has its own release/X.Y branch.
 *
 * Never below the next minor, even when package.json says otherwise: a patch
 * release commit (1.3.1 after 1.3.0) must not pull nightlies back from the
 * 1.4.0 previews nightly installs already run, or they would be "ahead" of
 * every nightly that follows.
 */
export function nightlyBase({ packageVersion, tags, lines = [] }) {
    const pkg = versionCore(packageVersion);
    if (!pkg) throw new Error(`package.json version "${packageVersion}" is not X.Y.Z`);
    const stable = highestStable(tags);
    const base = stable ? maxVersion(pkg, nextMinor(stable)) : pkg;
    // The cut: package.json's release has its own branch (`lines`, the
    // release/X.Y branches that exist) and no tag yet. That release now ships
    // from its branch, days later, and main has moved past it; a nightly still
    // numbered X.Y.Z-nightly would sort below the stable X.Y.Z, so a Nightly
    // install would be offered it: an older build, across any migration since.
    // (Once vX.Y.Z is tagged, the stable rule above already gives the next
    // minor; the release-branch ruleset forbids deleting the branch, so the
    // numbering never goes back.)
    return lines.includes(releaseBranch(pkg)) ? maxVersion(base, nextMinor(pkg)) : base;
}

/** `<base>-nightly.<YYYYMMDD>.<N>`, N counting that day's nightlies whatever
 *  their base, from the highest one seen, so a version is never reused even
 *  when a release pull request moves the base mid-day. */
export function nightlyVersion({ base, date, tags }) {
    let n = 0;
    for (const t of tags) {
        const m = NIGHTLY_TAG.exec(t);
        if (m && m[2] === date) n = Math.max(n, Number(m[3]));
    }
    return `${base}-nightly.${date}.${n + 1}`;
}

/** `YYYYMMDD` in UTC — the date in a nightly's version is GitHub's, not a time zone's. */
export const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10).replaceAll('-', '');

/** The newest published nightly in a `GET /releases` page, by publication time. */
export function latestNightly(releases) {
    const nightlies = (releases || [])
        .filter((r) => r && !r.draft && r.published_at && NIGHTLY_TAG.test(r.tag_name || ''))
        .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at));
    if (!nightlies.length) return null;
    return { tag: nightlies[0].tag_name, publishedAt: nightlies[0].published_at };
}

/**
 * Whether the schedule publishes now. `last` is the latest nightly with its
 * commit, `lastIsAncestor` whether main contains that commit.
 *
 * "Nothing new" is checked before "too soon": a run that would skip either way
 * should say the reason that does not go away by waiting. `force` (a manual
 * run) skips the wait and the failure backoff, and nothing else; an unchanged
 * commit is never published twice, whoever asks.
 *
 * `stuck` means main no longer contains the last nightly's commit (its history
 * was rewritten). Nothing can be published "since" it, and skipping quietly
 * would stop nightlies with a green tick for ever, so the run fails instead,
 * every time, before any backoff can quiet it.
 *
 * `failedOnHead` (`{url, at}`) is a SCHEDULED run that already failed or timed
 * out on this very commit. The schedule waits a day before trying it again:
 * each attempt rebuilds everything and each failure is another email, while a
 * failure that was GitHub's own (an API error) still heals by itself. Runs by
 * hand do not count (a refused "stable" must not stop the nightly that would
 * build its commit), and a run by hand retries at once.
 */
export function nightlyDecision({ last, headSha, lastIsAncestor, now, force = false, failedOnHead = null }) {
    if (last && last.sha === headSha) return { publish: false, reason: `main has nothing new since ${last.tag}.` };
    if (last && !lastIsAncestor) {
        return {
            publish: false,
            stuck: true,
            reason: `main does not contain ${last.tag}'s commit, so there is no "since" to publish. main's history was rewritten; look at it.`,
        };
    }
    if (failedOnHead && !force && now - Date.parse(failedOnHead.at) < FAILED_RETRY_MS) {
        return {
            publish: false,
            reason: `The scheduled nightly of this commit failed (${failedOnHead.url}); the schedule tries it again after `
                + `${new Date(Date.parse(failedOnHead.at) + FAILED_RETRY_MS).toISOString()} or on a new commit. Run Nightly by hand to retry now.`,
        };
    }
    if (!last) return { publish: true, reason: 'No nightly has been published yet.' };
    const due = Date.parse(last.publishedAt) + NIGHTLY_GAP_MS;
    if (now < due && !force) {
        return { publish: false, reason: `${last.tag} is under six hours old; the next nightly is due after ${new Date(due).toISOString()}.` };
    }
    return { publish: true, reason: `main has new commits since ${last.tag}${force && now < due ? ' (manual run, the six-hour wait skipped)' : ''}.` };
}

/**
 * The stable release the nightly named `requested` becomes, or an Error saying
 * why not. `nightly` is that published nightly with its commit.
 *
 * `line` is its release branch (`release/X.Y`, X.Y from `nightlyVersion`,
 * package.json at the nightly) when one exists: `{ name, sha, containsNightly,
 * commits }`, `commits` being what the branch adds after the nightly. With a
 * line, the stable is built from the branch's head, which must contain the
 * nightly; without one, from the nightly's own commit.
 *
 * Its version is package.json's at the commit built (`packageVersion`, and
 * `changelog` from there too): a release pull request (version bump plus its
 * CHANGELOG line) has to have merged and been built by a nightly before there
 * is anything to promote. The refusals are written to be read in the Actions
 * log by the person who pressed the button.
 */
export function promotion({
    requested, nightly, onMain, nightlyVersion, line = null, packageVersion, tags, changelog, pipelineChanged = [], now,
}) {
    if (!requested) {
        throw new Error('Name the nightly to release (the "nightly" input, its tag, e.g. v1.2.0-nightly.20261008.1): '
            + 'the one that was tried. The latest is not assumed, because main keeps moving while a release is checked.');
    }
    if (!NIGHTLY_TAG.test(requested)) throw new Error(`"${requested}" is not a nightly's tag (vX.Y.Z-nightly.YYYYMMDD.N).`);
    if (!nightly) throw new Error(`${requested} is not a published nightly release, so there is no build of it to promote.`);
    if (!onMain) throw new Error(`${nightly.tag}'s commit ${nightly.sha} is not on main; only main is released.`);
    const stable = highestStable(tags);
    if (line && !line.containsNightly) {
        // Most often the nightly is older than the release pull request, and
        // the branch is the previous release's: say that, not the branch.
        if (stable && versionCore(nightlyVersion) && compareVersions(versionCore(nightlyVersion), stable) <= 0) {
            throw new Error(`package.json at ${nightly.tag} says ${nightlyVersion}, which is not newer than the latest stable ${stable}. `
                + 'Merge a release pull request first, let a nightly build it, then name that nightly.');
        }
        throw new Error(`${line.name} does not contain ${nightly.tag}'s commit ${nightly.sha}. A release branch starts at the `
            + 'nightly that was tried; name the nightly it was started from.');
    }
    // A fix reaches the branch as a cherry-pick, a new commit. A commit that is
    // also main's arrived by merging main in, and brings untried work with it.
    if (line?.fromMain?.length) {
        throw new Error(`${line.name} holds ${line.fromMain.length} commit${line.fromMain.length === 1 ? '' : 's'} of main after `
            + `${nightly.tag} (${line.fromMain.slice(0, 3).map((s) => s.slice(0, 7)).join(', ')}${line.fromMain.length > 3 ? ', ...' : ''}), `
            + 'so main was merged into it. A release branch takes cherry-picked fixes only; start it again at the nightly '
            + 'and cherry-pick the fixes.');
    }
    const at = line ? `${line.name} (${line.sha.slice(0, 7)})` : nightly.tag;
    // release.yml comes from main, the scripts it runs from the commit being
    // built. They must be the same files, or main's workflow calls an older
    // tools/release.mjs with flags it does not know.
    if (pipelineChanged.length) {
        throw new Error(`The release pipeline changed on main since ${at} (${pipelineChanged.join(', ')}). `
            + (line
                ? `Cherry-pick that change onto ${line.name} too, then run this again.`
                : `Name a nightly of the current main instead, or start ${releaseBranch(nightlyVersion || packageVersion)} at `
                  + `${nightly.tag} and cherry-pick the change onto it.`));
    }
    const v = String(packageVersion || '');
    if (!/^\d+\.\d+\.\d+$/.test(v)) {
        throw new Error(`package.json at ${at} says "${v}"; a stable release needs a plain X.Y.Z.`);
    }
    if (line && releaseBranch(v) !== line.name) {
        throw new Error(`package.json on ${line.name} says ${v}, which is not a version of that line.`);
    }
    if (stable && compareVersions(v, stable) <= 0) {
        throw new Error(
            `package.json at ${at} says ${v}, which is not newer than the latest stable ${stable}. `
            + 'Merge a release pull request first (the version in package.json and its CHANGELOG.md line), '
            + 'let a nightly build it (or run Nightly by hand), then promote.');
    }
    // An existing tag v<v> needs no check of its own: it makes the newest
    // stable at least v, so the refusal above has already fired.
    if (!String(changelog || '').includes(`## [${v}]`)) {
        throw new Error(`CHANGELOG.md at ${at} has no "## [${v}]" section; the release notes are that section.`);
    }
    // The wait (STABLE_WAIT_MS). A patch skips it only when it is built from
    // its line's own branch after that line's X.Y.0: the branch holds the
    // tried nightly plus cherry-picked fixes and nothing else, whereas a
    // "patch" built from main would carry everything main gained, untried.
    const [maj, min, patch] = v.split('.');
    const fixesOnly = patch !== '0' && !!line && tags.includes(`v${maj}.${min}.0`);
    if (!fixesOnly) {
        const published = Date.parse(nightly.publishedAt || '');
        if (!Number.isFinite(published)) throw new Error(`${nightly.tag} has no publish time to count the wait from.`);
        if (!Number.isFinite(now)) throw new Error('No current time to count the wait to (is --now a date?).');
        if (now - published < STABLE_WAIT_MS) {
            const hours = Math.max(0, Math.floor((now - published) / 3_600_000));
            const ready = Math.ceil((published + STABLE_WAIT_MS) / 60_000) * 60_000;
            const from = new Date(ready).toISOString().slice(0, 16).replace('T', ' ');
            throw new Error(`${nightly.tag} came out ${hours} hour${hours === 1 ? '' : 's'} ago. A stable release goes out at least `
                + `${STABLE_WAIT_MS / 86_400_000} days after the nightly it is cut from, so the people on Nightly meet that build first; `
                + `main does not wait meanwhile. It can be released from ${from} UTC. A patch release built from its `
                + `release/${maj}.${min} branch after v${maj}.${min}.0 does not wait.`);
        }
    }
    return {
        version: v, tag: `v${v}`, sha: line ? line.sha : nightly.sha, from: nightly.tag,
        line: line ? line.name : '', fixes: line ? line.commits || [] : [],
    };
}

/** The branch a release's own fixes go to: `release/X.Y` for any X.Y.Z. */
export function releaseBranch(version) {
    const core = versionCore(version);
    if (!core) throw new Error(`"${version}" is not a version`);
    return `release/${core.split('.').slice(0, 2).join('.')}`;
}

/** The repository scripts a workflow runs, by the paths it names under tools/
 *  (`tools/x.mjs`, `tools/x.sh`; data files such as `.json` are not scripts). */
export function workflowScripts(workflowText) {
    const found = String(workflowText || '').match(/\btools\/[\w./-]+\.(?:mjs|js|cjs|sh|ps1)\b/g) || [];
    return [...new Set(found)].sort();
}

/** The published nightly release with this tag, as `{ tag, publishedAt }`, or null. */
export function namedNightly(releases, tag) {
    const r = (releases || []).find((x) => x && !x.draft && x.published_at && x.tag_name === tag && NIGHTLY_TAG.test(tag || ''));
    return r ? { tag: r.tag_name, publishedAt: r.published_at } : null;
}

/**
 * What release.yml builds, from how it was started: called by nightly.yml with
 * `input`, a pull request (a dry run, versioned by `dry`, the `plan` answer for
 * that commit), or a pushed tag.
 *
 * Only a plain stable X.Y.Z that is not older than every other stable tag
 * becomes the repository's Latest release and moves the `latest` image and its
 * minor and major lines: a hotfix tagged on an older line (1.2.1 after 1.3.0) is
 * published, but `docker compose pull` must not go backwards for it. A nightly
 * moves `nightly`; a suffixed tag (v1.3.0-rc.1) is a prerelease and moves
 * nothing. `movingTags` are those image tags.
 *
 * Anything that publishes must be a commit on main (`onMain`), or, for a
 * stable release, on that version's own release branch (`onLine`: release/X.Y
 * contains it): a tag pushed on any other branch, or a run started on one, is
 * refused here rather than released. A nightly is main's alone.
 */
export function releasePlan({ event, refName, sha, input = {}, dry = {}, tags = [], onMain = false, onLine = false }) {
    let channel, version, ref, previous, publish;
    if (input.version) {
        ({ channel, version, ref } = input);
        previous = input.previous || '';
        publish = true;
    } else if (event === 'pull_request') {
        channel = 'nightly'; version = dry.version; ref = sha; previous = dry.previous || ''; publish = false;
    } else {
        channel = 'stable'; version = String(refName || '').replace(/^v/, ''); ref = sha; previous = ''; publish = true;
    }
    if (channel !== 'stable' && channel !== 'nightly') throw new Error(`Unknown channel: ${channel}`);
    if (!isSemver(version)) throw new Error(`"${version}" is not a version to release`);
    if (!/^[0-9a-f]{40}$/.test(ref || '')) throw new Error(`"${ref}" is not a commit`);
    if (publish && !onMain && !(channel === 'stable' && onLine)) {
        throw new Error(channel === 'stable'
            ? `${ref} is not on main or on ${releaseBranch(version)}; only main and a release's own branch are released.`
            : `${ref} is not on main; only main is released.`);
    }
    const prerelease = channel === 'nightly' || version.includes('-');
    const newestOther = highestStable(tags.filter((t) => t !== `v${version}`));
    const latest = channel === 'stable' && !prerelease && (!newestOther || compareVersions(version, newestOther) >= 0);
    const minor = version.split('.').slice(0, 2).join('.');
    // The major line too, for an image pinned to `:1`.
    const major = version.split('.')[0];
    return {
        channel, version, tag: `v${version}`, ref, previous, publish, prerelease, latest, minor,
        movingTags: latest ? ['latest', minor, major] : channel === 'nightly' ? ['nightly'] : [],
    };
}

/**
 * What is wrong with a draft release before it is published, or [] when
 * nothing is: every local file uploaded, at its size, and (where GitHub has
 * computed one) with the same SHA-256. The release is created as a draft and
 * made public only after this, so a failed upload never leaves a published
 * release without its zips or its manifest.
 */
export function draftProblems({ release, files, ref }) {
    const problems = [];
    if (!release || release.draft !== true) problems.push('the release is not a draft any more');
    // Publishing creates the tag at target_commitish: it must be the commit
    // these files were built from, not one an older draft carried.
    if (ref && release?.target_commitish !== ref) problems.push(`its tag would go on ${release?.target_commitish}, not on ${ref}`);
    const uploaded = new Map((release?.assets || []).map((a) => [a.name, a]));
    for (const f of files) {
        const a = uploaded.get(f.name);
        if (!a) { problems.push(`${f.name} was not uploaded`); continue; }
        if (a.state && a.state !== 'uploaded') problems.push(`${f.name} is ${a.state}`);
        if (a.size !== f.size) problems.push(`${f.name} is ${a.size} bytes there, ${f.size} here`);
        if (a.digest && a.digest !== `sha256:${f.sha256}`) problems.push(`${f.name}'s hash differs from the file built here`);
    }
    for (const name of uploaded.keys()) {
        if (!files.some((f) => f.name === name)) problems.push(`${name} is attached but was not built here`);
    }
    return problems;
}

/** The checks of the Gates workflow (.github/workflows/gates.yml) that run the
 *  whole guard suite, by the names GitHub shows for them. A rename there
 *  without one here costs time, never safety: a release that cannot find them
 *  runs the suite itself. */
export const GATES_CHECKS = Object.freeze(['Node 24 on ubuntu-latest', 'Node 24 on windows-latest']);
export const GATES_WORKFLOW = '.github/workflows/gates.yml';
/** Run events whose checks test the commit itself, not a merge of it with a base. */
const TESTS_THE_COMMIT = new Set(['push', 'workflow_dispatch']);

/**
 * Whether the Gates workflow already passed the guard suite on exactly `sha`,
 * so a release of that commit can skip running it again: `{ passed, reason }`.
 *
 * `checkRuns` are the check runs GitHub holds for `sha`; `runsBySuite` maps a
 * check suite's id to the workflow run that made it. A check counts only when
 * GitHub Actions made it, in a run of the Gates workflow started by a PUSH of
 * that very commit, or dispatched on it (the merge robot's merges start no push
 * run, so it dispatches one on main; both kinds test the commit's own tree). A
 * pull request's run does not count: it tests a merge
 * commit and reports on the head, so a check named here can be green on a
 * commit whose own tree was never tested. Each named check's newest run must
 * have finished with success; one still running, failed, cancelled or missing
 * means no. A check of that name whose workflow run cannot be found is no
 * when it is newer than that success: it may be Gates' own newer attempt.
 */
export function gatesPassed({ sha, checkRuns = [], runsBySuite = {}, names = GATES_CHECKS }) {
    if (!/^[0-9a-f]{40}$/.test(sha || '')) return { passed: false, reason: `"${sha}" is not a commit.` };
    for (const name of names) {
        const named = checkRuns.filter((c) => c?.name === name && c.head_sha === sha && c.app?.slug === 'github-actions');
        const ours = named.filter((c) => {
            const run = runsBySuite[c.check_suite?.id];
            return !!run && TESTS_THE_COMMIT.has(run.event) && run.path === GATES_WORKFLOW && run.head_sha === sha;
        });
        if (!ours.length) return { passed: false, reason: `Gates has no "${name}" check from a push or dispatch of ${sha.slice(0, 7)}.` };
        const newest = ours.reduce((a, b) => (b.id > a.id ? b : a));
        const untraced = named.find((c) => c.id > newest.id && !runsBySuite[c.check_suite?.id]);
        if (untraced) {
            return { passed: false, reason: `A newer "${name}" check on ${sha.slice(0, 7)} (${untraced.id}) has no workflow run GitHub could name.` };
        }
        if (newest.status !== 'completed') return { passed: false, reason: `Gates' "${name}" on ${sha.slice(0, 7)} is ${newest.status}, not finished.` };
        if (newest.conclusion !== 'success') return { passed: false, reason: `Gates' "${name}" on ${sha.slice(0, 7)} concluded ${newest.conclusion}.` };
    }
    return { passed: true, reason: `Gates passed ${sha.slice(0, 7)} on its push or a dispatch: ${names.join(', ')}.` };
}

/**
 * Read from GitHub what gatesPassed needs for `sha`, then decide: `{ passed, reason }`.
 * `get(path, { signal })` makes one API call under `/repos/<owner>/<repo>`.
 * Every call gets the same `signal`, so one deadline holds the whole lookup;
 * once it fires no further call is made. Anything GitHub cannot answer, the
 * deadline included, is `passed: false`; so is a lookup given no `signal`.
 */
export async function lookUpGates({ sha, get, signal, names = GATES_CHECKS }) {
    try {
        if (!signal) throw new Error('no deadline was given');
        const call = (path) => {
            signal.throwIfAborted();
            return get(path, { signal });
        };
        const checkRuns = [];
        for (const name of names) {
            const body = await call(`/commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}&filter=all&per_page=100`);
            const page = body?.check_runs || [];
            // The newest check must be among those read; past one page it may not be.
            if ((body?.total_count ?? page.length) > page.length) {
                throw new Error(`${body.total_count} "${name}" checks, more than one page`);
            }
            checkRuns.push(...page);
        }
        const runsBySuite = {};
        const suites = new Set(checkRuns.map((c) => c?.check_suite?.id).filter(Boolean));
        for (const id of suites) {
            const runs = await call(`/actions/runs?check_suite_id=${id}&per_page=1`);
            if (runs?.workflow_runs?.[0]) runsBySuite[id] = runs.workflow_runs[0];
        }
        return gatesPassed({ sha, checkRuns, runsBySuite, names });
    } catch (e) {
        return { passed: false, reason: `Could not read the checks of ${sha} (${e.message}).` };
    }
}

/** Null when the build may carry `version`; otherwise the reason it may not. */
export function checkBuildVersion({ channel, version, packageVersion }) {
    if (channel === 'stable') {
        return version === packageVersion
            ? null
            : `Release version ${version} does not match package.json version ${packageVersion}.`;
    }
    const m = NIGHTLY_VERSION.exec(version);
    if (!m) return `${version} is not a nightly version (X.Y.Z-nightly.YYYYMMDD.N).`;
    if (compareVersions(m[1], versionCore(packageVersion)) < 0) {
        return `Nightly ${version} would sort below package.json version ${packageVersion}.`;
    }
    return null;
}

/** package.json and package-lock.json text with the version replaced and
 *  nothing else touched. Both files are npm's own `JSON.stringify(_, null, 2)`
 *  output, so a parse and re-serialise keeps every other byte. */
export function stampedPackage({ packageJson, packageLock, version }) {
    const pkg = JSON.parse(packageJson);
    pkg.version = version;
    const lock = JSON.parse(packageLock);
    lock.version = version;
    if (lock.packages?.['']) lock.packages[''].version = version;
    return {
        packageJson: `${JSON.stringify(pkg, null, 2)}\n`,
        packageLock: `${JSON.stringify(lock, null, 2)}\n`,
    };
}

/** `Terramentor-<version>-<platform>-<arch>.zip` → `<platform>-<arch>`. Read
 *  from the prefix, since a nightly version has dashes of its own. */
export function assetPlatform(name, version) {
    const prefix = `Terramentor-${version}-`;
    if (!name.startsWith(prefix) || !name.endsWith('.zip')) return null;
    const rest = name.slice(prefix.length, -'.zip'.length);
    return /^[a-z0-9]+-[a-z0-9]+$/.test(rest) ? rest : null;
}

/** `Terramentor-<version>-win32-<arch>-setup.exe` → `win32-<arch>`: the
 *  Windows installer (tools/build-installer.mjs). A release carries it beside
 *  the zips and SHA256SUMS hashes it, but the update manifest never names it:
 *  a copy it installed updates from the zip like any other. */
export function installerAsset(name, version) {
    const prefix = `Terramentor-${version}-`;
    if (!name.startsWith(prefix) || !name.endsWith('-setup.exe')) return null;
    const rest = name.slice(prefix.length, -'-setup.exe'.length);
    return /^win32-[a-z0-9]+$/.test(rest) ? rest : null;
}

/**
 * manifest.json, attached to every release. What an updater needs and nothing
 * it would have to scrape: which channel and version this is, and for each
 * platform the one file to download with the size and SHA-256 it must match.
 * `schema` moves when a field changes meaning, so a reader can refuse a shape
 * it does not know rather than guess. `issuedAt` is when the manifest is
 * written, which the expiry counts from; `builtAt` is the commit's date.
 */
export function buildManifest({ repo, channel, version, commit, builtAt, issuedAt, files }) {
    const tag = `v${version}`;
    // The channel decides which key may sign the manifest (desktop/updateCore.js
    // RELEASE_KEYS), so it is one of the two or nothing.
    if (!MANIFEST_LIFETIME_DAYS[channel]) throw new Error(`"${channel}" is not a release channel (stable or nightly)`);
    const assets = {};
    for (const f of files) {
        const platform = assetPlatform(f.name, version);
        if (!platform) throw new Error(`${f.name} is not a desktop package for ${version}`);
        if (assets[platform]) throw new Error(`Two packages for ${platform}; the manifest names one file per platform twice`);
        if (!/^[0-9a-f]{64}$/.test(f.sha256)) throw new Error(`${f.name}: "${f.sha256}" is not a sha256 hex digest`);
        const listOk = (l) => l && l.path === 'files.json' && /^[0-9a-f]{64}$/.test(l.sha256) && l.size > 0;
        if (f.files !== undefined && !listOk(f.files)) {
            throw new Error(`${f.name}: its file list is not described as {path: "files.json", size, sha256}`);
        }
        // A macOS package: the app inside its bundle (the updater's own rule),
        // the list beside the app. The root passes the reader's own path check
        // (desktop/updateCore.js), so nothing is signed that a client refuses.
        if (f.bundle !== undefined && (f.files !== undefined || !f.bundle || typeof f.bundle.root !== 'string'
            || safeRelPath(f.bundle.root) !== f.bundle.root || !BUNDLE_ROOT.test(f.bundle.root) || !listOk(f.bundle.files))) {
            throw new Error(`${f.name}: its app bundle is not described as {root: "<name>.app/Contents/Resources/app", files: {path: "files.json", size, sha256}}`);
        }
        assets[platform] = {
            name: f.name,
            url: `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(f.name)}`,
            size: f.size,
            sha256: f.sha256,
            // The package's per-file hashes (files.json inside it), which is
            // what a one-click update fetches single files against. Under
            // `bundle` for a macOS package, so a version that predates bundles
            // offers it as a download (desktop/updateCore.js fileListRef).
            ...(f.files ? { files: f.files } : {}),
            ...(f.bundle ? { bundle: { root: f.bundle.root, files: f.bundle.files } } : {}),
        };
    }
    const issued = Date.parse(issuedAt);
    if (!Number.isFinite(issued)) throw new Error(`"${issuedAt}" is not the time the manifest was issued`);
    return {
        schema: 1,
        app: 'Terramentor',
        channel,
        version,
        tag,
        commit,
        builtAt,
        // An installed copy refuses this manifest after this time, so a signed
        // release cannot be served to it forever: a stale or withdrawn one
        // stops being installable by itself (desktop/updateCore.js).
        expires: new Date(issued + MANIFEST_LIFETIME_DAYS[channel] * 86_400_000).toISOString(),
        releaseUrl: `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`,
        image: `ghcr.io/${repo.toLowerCase()}:${version}`,
        assets,
    };
}

/** The `sha256sum -c` file: `<hex>  <name>`, sorted by name. */
export function sha256sums(files) {
    return [...files]
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        .map((f) => `${f.sha256}  ${f.name}\n`)
        .join('');
}

/**
 * The CHANGELOG.md section for `version`: the lines under `## [version]` up to
 * the next `## ` heading, with one blank line kept between blocks and none at
 * either end. '' when there is none. The blank line is what ends a markdown
 * list: without it, the line after the last highlight is read as part of that
 * highlight.
 *
 * The heading is matched as a literal prefix, never as a regex built from the
 * version: that reads `[1.0.0]` as a character class and matches nothing, and a
 * version string carries two kinds of regex metacharacter. Any `## ` line ends
 * the section, because the run-up heading ("## Before 1.0") has no brackets.
 */
export function changelogSection(text, version) {
    const lines = String(text || '').split(/\r?\n/);
    const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
    if (start === -1) return '';
    const after = lines.slice(start + 1);
    const end = after.findIndex((l) => l.startsWith('## '));
    return (end === -1 ? after : after.slice(0, end))
        .map((l) => (l.trim() ? l : ''))
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/^\n+|\n+$/g, '');
}

/**
 * The highlights a changelog section opens with: the section's bold headline,
 * a sentence on a line of its own, a blank line, then the `- ` lines, then a
 * blank line and the rest of the release's line. null when the section is not
 * shaped so (a `**Highlights**` label is not a headline).
 *
 * The headline stays first because an installed app reads the published body
 * with the parser of its own version (`releaseNote` in `server/version.js`):
 * every version takes the first bold run of the body's prose as the title, so
 * any other first line becomes the title of the release it is told about.
 */
export function highlightsOf(section) {
    const lines = String(section || '').split('\n');
    if (!/^\*\*[^*]+[.!?]\*\*$/.test(lines[0] || '') || lines[1] !== '') return null;
    const items = [];
    let i = 2;
    for (; i < lines.length && lines[i].startsWith('- '); i++) items.push(lines[i].slice(2).trim());
    if (!items.length || lines[i] !== '' || !(lines[i + 1] || '').trim()) return null;
    return items;
}

const NOTES_MAX = 60000;

/**
 * The GitHub Release body: the notes, then how to install this exact release.
 * A stable release's notes are its CHANGELOG section, and a missing section
 * says so in a sentence rather than shipping a blank release (a maintainer
 * notices the sentence, not the blank).
 */
export function releaseBody({ channel, version, repo, changelog, nightlyText }) {
    const tag = `v${version}`;
    const raw = `https://raw.githubusercontent.com/${repo}/${tag}/docker-compose.yml`;
    const image = `ghcr.io/${repo.toLowerCase()}`;
    // GitHub refuses a release body over 125,000 characters, and a refused
    // body fails the release after everything else has been built. The cap
    // leaves room for the install text below.
    const full = channel === 'nightly'
        ? nightlyText.trim()
        : changelogSection(changelog, version) || `No changelog entry for ${version}.`;
    const notes = full.length > NOTES_MAX ? `${full.slice(0, NOTES_MAX)}\n\n…` : full;
    const docker = channel === 'nightly'
        ? [
            '**Docker:** the image is `' + image + ':' + version + '`, and `' + image + ':nightly` always',
            'follows the newest nightly. To run nightlies, change `:latest` to `:nightly` in your',
            '`docker-compose.yml`, then `docker compose pull && docker compose up -d`.',
        ]
        : [
            '**Docker:**',
            '',
            '```bash',
            `curl -O ${raw}`,
            'docker compose up -d                          # then open http://127.0.0.1:3001',
            'docker compose pull && docker compose up -d   # to update',
            '```',
            '',
            'The first visit shows *Connect this device*: press *Running it on a server with no screen?',
            'Use its setup code*, enter the code `docker compose logs app` prints, and choose a password.',
        ];
    return [
        notes,
        '',
        '---',
        '',
        `**Windows:** \`Terramentor-${version}-win32-x64-setup.exe\` installs the app for`,
        'your account only (no administrator needed), adds it to the Start menu and',
        'to Settings → Apps, and opens `.studyvault` course files by double-click.',
        '',
        '**Desktop app, nothing to install:** download the zip for your system',
        'below (`win32-x64` for Windows, `darwin-arm64` for a Mac with Apple',
        'Silicon, `linux-x64` for Linux), unpack it anywhere, and start',
        '`Terramentor.exe` or `./terramentor.sh`; on a Mac, drag',
        '`Terramentor.app` into Applications and open it there (if macOS blocks',
        'it the first time: System Settings → Privacy & Security → Open Anyway).',
        'Your library lives',
        'in your user data folder, so updating by hand is unpacking the next zip',
        'and deleting the old folder, or dragging the new app over the old one.',
        `Details: [docs/DESKTOP.md](https://github.com/${repo}/blob/${tag}/docs/DESKTOP.md).`,
        '`SHA256SUMS` lists the hash of every file here, and `manifest.json` gives',
        'the same for each platform in a form a program can read.',
        '',
        ...docker,
        '',
        '**From a git checkout:** `git pull && npm install && npm run build`.',
        '',
        'None of these touches your library. When a new version has to change',
        'the database, the app copies the file first, next to the original.',
        '',
    ].join('\n');
}

/** A nightly's release notes: what it is, and the commit subjects since the
 *  previous nightly (or the last stable tag when it is the first). */
export function nightlyNotes({ version, sha, since, commits }) {
    const lines = [
        `Nightly build ${version} of \`${sha.slice(0, 7)}\` on \`main\`, published automatically. `
        + 'It passed the same checks as every pull request and nothing more, so keep the latest stable '
        + 'release for a library you depend on. The update check offers nightlies only to installs set '
        + 'to the Nightly channel.',
        '',
    ];
    if (commits.length) {
        lines.push(since ? `Changes since ${since}:` : 'Changes:', '');
        for (const c of commits) lines.push(`- ${c.subject} (${c.sha.slice(0, 7)})`);
    } else {
        lines.push(since ? `No commits since ${since}.` : 'No commit list for this build.');
    }
    return `${lines.join('\n')}\n`;
}
