// tools/lib/releaseReview.mjs — the release review a stable release waits for.
//
// A nightly is main as it is; a stable release is the one a stranger installs
// and keeps. Every pull request is reviewed on its own, but nobody had read
// what a release adds AS A WHOLE: two changes that are each fine can open a
// door together, and a change merged an hour before the cut had seen no
// nightly at all. So a stable release now needs a record, in the release
// itself, that the code since the last stable release was read for security
// problems, and that nothing landed after that reading except the review's
// own pull request.
//
// The record is `.github/release-reviews/X.Y.Z.md`, plain markdown with four
// lines the pipeline reads:
//
//   version: 1.10.0
//   from: v1.9.0          the last stable release before this one ("none" for the first)
//   swept: <40-hex sha>   the commit the review read up to
//   open: none            no finding left unfixed
//
// Everything else in the file is for people: what was read, how, what was
// found and fixed. A finding that is not fixed and can be exploited goes to a
// private security advisory, never into this file, which is public.
//
// `reviewCheck` decides; `gatherReview` collects its inputs from git and takes
// the git helpers as arguments, so the release script, the review tool and the
// gates (tools/release-gates.mjs) all run the same code.
import { compareVersions } from '../../server/version.js';
import { highestStable } from './releaseChannel.mjs';

export const REVIEW_DIR = '.github/release-reviews';
export const reviewPath = (version) => `${REVIEW_DIR}/${version}.md`;
const SHA40 = /^[0-9a-f]{40}$/;
const STABLE_TAG = /^v\d+\.\d+\.\d+$/;
const BOM = String.fromCharCode(0xfeff);

/**
 * The stable release a review of `version` starts from: the newest stable tag
 * below it, by version, not by history. A release is cut on its own branch
 * (release/X.Y, where its review record lands), so its tag is not in main's
 * history, and the next release still starts from it: `git diff vPREV built`
 * is what an update from it brings. A patch on an older line (1.2.1 after
 * 1.3.0) starts from its own line's last release, 1.2.0.
 */
export function previousStableFor(tags, version) {
    return highestStable(tags.filter((t) => STABLE_TAG.test(t) && compareVersions(t.slice(1), version) < 0));
}

/** The four lines the pipeline reads, the first of each, above the first
 *  `## ` section: an example in the prose below never counts. */
export function parseReview(text) {
    const fields = {};
    let body = String(text ?? '');
    if (body.startsWith(BOM)) body = body.slice(1);
    for (const line of body.split(/\r?\n/)) {
        if (line.startsWith('## ')) break;
        const m = /^(version|from|swept|open):\s*(.*?)\s*$/.exec(line);
        if (m && !(m[1] in fields)) fields[m[1]] = m[2];
    }
    return fields;
}

/** The files the record names as fixed: each backticked name under its
 *  `## Found and fixed` section, and only there, so a file the record merely
 *  mentions (what was read, an example) never lets a late change through. */
export function namedFixes(text) {
    const named = new Set();
    let fixes = false;
    for (const line of String(text ?? '').split(/\r?\n/)) {
        if (line.startsWith('## ')) fixes = /^## Found and fixed\s*$/i.test(line);
        else if (fixes) for (const m of line.matchAll(/`([^`\s]+)`/g)) named.add(m[1]);
    }
    return named;
}

/**
 * Whether the stable release `version`, built from `at`, has its review.
 * Throws with a message for the person who pressed the button; returns
 * `{ from, swept }` when it does.
 *
 * `text` is the record at the built commit (null: no such file).
 * `previousStable` is the newest stable version below `version`
 * (`previousStableFor`: "1.9.0"), or null for the first. `sweptIsCommit` and `sweptContained`
 * say whether the record's `swept` names a commit here, and one the built
 * commit contains. `unswept` is every commit after `swept` up to the built one
 * that does not edit the record: `[{ sha, subject }]`. `unnamed` is every file
 * those commits change, other than the record, that the record does not name
 * under "Found and fixed" (`namedFixes`): what lands after the review is the
 * record and the fixes it names, nothing else. `late` is every file changed
 * after `swept` other than the record; it is returned so the approver sees it.
 */
export function reviewCheck({ version, at, text, previousStable, sweptIsCommit, sweptContained, unswept = [], unnamed = [], late = [] }) {
    const path = reviewPath(version);
    const from = previousStable ? `v${previousStable}` : 'none';
    const since = previousStable ? `since v${previousStable}` : 'in it';
    if (text == null) {
        throw new Error(`${at} has no release review (${path}). A stable release waits until the code it adds ${since} `
            + 'has been read for security problems as a whole: run `node tools/release-review.mjs pack`, review what it lists, '
            + 'and merge the record with its fixes as the release\'s last pull request. Then run this again.');
    }
    const f = parseReview(text);
    if (f.version !== version) {
        throw new Error(`${path} says "version: ${f.version ?? ''}", not ${version}.`);
    }
    if (f.from !== from) {
        throw new Error(`${path} says the review started at "${f.from ?? ''}", but the stable release before ${version} is ${from}. `
            + `Review everything ${since} and write "from: ${from}".`);
    }
    if (!SHA40.test(f.swept || '')) {
        throw new Error(`${path} needs "swept:" with the full commit the review read up to (40 hex characters), not "${f.swept ?? ''}".`);
    }
    const short = f.swept.slice(0, 7);
    if (!sweptIsCommit) throw new Error(`${path} names ${short} as reviewed, which is not a commit in this repository.`);
    if (!sweptContained) {
        throw new Error(`${path} names ${short} as reviewed, but ${at} does not contain it: the review read some other line of work.`);
    }
    if (unswept.length) {
        const n = unswept.length;
        const list = unswept.slice(0, 3).map((c) => `${c.sha.slice(0, 7)} ${c.subject}`).join('; ');
        throw new Error(`${n} commit${n === 1 ? '' : 's'} after the reviewed ${short} ${n === 1 ? 'was' : 'were'} never reviewed: `
            + `${list}${n > 3 ? '; ...' : ''}. After the review, only its own pull request (the one that edits ${path}) may land. `
            + 'Review these too, move "swept:" to the newest of them, then run this again.');
    }
    if (unnamed.length) {
        const n = unnamed.length;
        throw new Error(`${n} file${n === 1 ? '' : 's'} changed after the reviewed ${short} ${n === 1 ? 'is' : 'are'} not named in ${path}: `
            + `${unnamed.slice(0, 5).join(', ')}${n > 5 ? ', ...' : ''}. After the review, only the record and the fixes it names may land: `
            + 'name each fixed file in backticks under "Found and fixed", or review the change and move "swept:" past it.');
    }
    if (String(f.open).toLowerCase() !== 'none') {
        throw new Error(`${path} says "open: ${f.open ?? ''}". A stable release ships with no finding left open: fix it, `
            + 'or, if it is not a real problem, say why in the record; then write "open: none".');
    }
    return { from, swept: f.swept, late };
}

/**
 * The inputs of `reviewCheck` for the commit `built`, read with the caller's
 * git helpers: `git` throws on failure, `gitOk` answers a status, `gitTry`
 * returns null on failure. `tags` is every tag in the clone.
 */
export function gatherReview({ git, gitOk, gitTry, built, version, tags }) {
    const text = gitTry('show', `${built}:${reviewPath(version)}`);
    const previousStable = previousStableFor(tags, version);
    const { swept } = parseReview(text);
    const sweptIsCommit = SHA40.test(swept || '') && gitOk('cat-file', '-e', `${swept}^{commit}`);
    const sweptContained = sweptIsCommit && gitOk('merge-base', '--is-ancestor', swept, built);
    let unswept = [], unnamed = [], late = [];
    if (sweptContained) {
        const lines = (args) => (git(...args) || '').split('\n').filter(Boolean);
        const touching = new Set(lines(['rev-list', `${swept}..${built}`, '--', reviewPath(version)]));
        unswept = lines(['log', '--format=%H%x09%s', `${swept}..${built}`])
            .map((l) => { const [sha, ...s] = l.split('\t'); return { sha, subject: s.join('\t') }; })
            .filter((c) => !touching.has(c.sha));
        const fixes = namedFixes(text);
        late = lines(['diff', '--name-only', '--no-renames', swept, built]).filter((f) => f !== reviewPath(version));
        unnamed = late.filter((f) => !fixes.has(f));
    }
    return { version, at: built.slice(0, 7), text, previousStable, sweptIsCommit, sweptContained, unswept, unnamed, late };
}

// ---------------------------------------------------------------------------
// The review pack: what a reviewer (a person or a model) reads first.
// ---------------------------------------------------------------------------

/** Where a changed file is read, most sensitive first. The first match wins. */
export const REVIEW_AREAS = Object.freeze([
    ['Boundaries: who may call what, and what may leave the machine', [
        /^server\/(originGuard|netSafety|secrets|settingsSchema|auth|devices|urlSafety|curriculumSchema|runnerFrame|extension|signInHold|liveMedia|app)\.js$/,
        /^server\/routes\//, /^SECURITY\.md$/,
    ]],
    ['Updater, desktop and install', [/^desktop\//, /^server\/(version|updates?[A-Za-z]*)\.js$/, /^installer\//]],
    ['The library: schema, migrations, files on disk', [/^server\/(database|db[A-Za-z]*|paths|vault[A-Za-z]*|backup[A-Za-z]*)\.js$/, /^server\/migrations\//]],
    ['Release pipeline and CI', [/^\.github\//, /^tools\/(release|build-|sign|npm-audit)/, /^tools\/lib\/release/, /^Dockerfile$/, /^docker-compose/]],
    ['Dependencies', [/^package(-lock)?\.json$/]],
    ['Server, other', [/^server\//, /^mcp\//]],
    ['Screens', [/^src\/(?!locales\/)/, /^public\//, /^index\.html$/]],
    ['Tests, docs, translations and the rest', [/./]],
]);

export function areaOf(file) {
    for (const [name, patterns] of REVIEW_AREAS) if (patterns.some((p) => p.test(file))) return name;
    return REVIEW_AREAS[REVIEW_AREAS.length - 1][0];
}

/** Added lines worth a reviewer's eye first. Each is a lead, not a verdict. */
export const HOT_SPOTS = Object.freeze([
    ['starts a process', /\b(child_process|spawnSync|execFileSync|execSync|execFile|spawn)\s*\(|(?<![.\w])exec\s*\(\s*[`'"]/],
    ['runs text as code', /\beval\s*\(|new\s+Function\s*\(/],
    ['puts HTML into the page', /dangerouslySetInnerHTML|\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|\bsrcdoc\b/],
    ['calls out over the network', /\bfetch\s*\(|\bhttps?\.(request|get)\s*\(|new\s+WebSocket\s*\(/],
    ['adds an API route', /\b(router|app)\.(get|post|put|patch|delete|all)\s*\(\s*['"`]/],
    ['builds SQL from a template', /\.(prepare|exec)\s*\(\s*`[^`]*\$\{/],
    ['deletes files', /\b(rmSync|unlinkSync|rmdirSync)\s*\(|\bfs\.(rm|unlink|rmdir)\s*\(/],
    ['joins a path from a request', /\b(join|resolve)\s*\([^)]*\breq\.(params|query|body)/],
    ['reads a secret from the environment', /process\.env\.[A-Z0-9_]*(KEY|TOKEN|SECRET|PASSWORD)/],
    ['changes a browser security header', /Content-Security-Policy|Access-Control-Allow|X-Frame-Options|frame-ancestors/],
    ['gives a workflow more trust', /pull_request_target|\bpermissions:\s*write-all|contents:\s*write|id-token:\s*write/],
]);

/**
 * The hot spots in a unified diff (`git diff -U0`): `[{ file, line, kind, text }]`,
 * added lines only. A file under a test fixture is skipped: its job is to hold
 * the very lines this looks for.
 */
export function hotSpots(diffText) {
    const found = [];
    // A file's header runs from its `diff --git` line to its first hunk; only
    // there is a `+++ ` line the file's name (an added line may start "++ ").
    let file = null, line = 0, header = false;
    for (const raw of String(diffText || '').split('\n')) {
        if (raw.startsWith('diff --git ')) { header = true; file = null; continue; }
        if (header && raw.startsWith('+++ ')) { file = raw.slice(4).replace(/^b\//, '').replace(/\t$/, ''); continue; }
        const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
        if (hunk) { header = false; line = Number(hunk[1]); continue; }
        if (header) continue;
        if (!file || file === '/dev/null' || /(^|\/)(fixtures?|__fixtures__)\//.test(file)) continue;
        if (raw.startsWith('+')) {
            const text = raw.slice(1);
            for (const [kind, pattern] of HOT_SPOTS) {
                if (pattern.test(text)) found.push({ file, line, kind, text: text.trim().slice(0, 160) });
            }
            line++;
        }
    }
    return found;
}

/** What changed in the dependencies between two package.json + lockfile pairs. */
export function dependencyChanges({ fromPkg, toPkg, fromLock, toLock }) {
    const deps = (p) => ({ ...(p?.dependencies || {}), ...(p?.optionalDependencies || {}) });
    const devDeps = (p) => p?.devDependencies || {};
    const diff = (a, b) => {
        const out = [];
        for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
            if (!(name in a)) out.push({ name, change: 'added', to: b[name] });
            else if (!(name in b)) out.push({ name, change: 'removed', from: a[name] });
            else if (a[name] !== b[name]) out.push({ name, change: 'changed', from: a[name], to: b[name] });
        }
        return out.sort((x, y) => x.name.localeCompare(y.name));
    };
    const installed = (lock) => {
        const map = {};
        // Keyed by where it is installed: a second, nested copy of a name
        // already in the tree is a new package to read, not a version change.
        // The same version from another tarball (its integrity changed) is a
        // change too, shown as the version with "(other source)".
        for (const [path, info] of Object.entries(lock?.packages || {})) {
            if (!path || !info?.version) continue;
            map[path.replace(/^node_modules\//, '').replaceAll('/node_modules/', ' > ')] = `${info.version}\u0000${info.integrity || info.resolved || ''}`;
        }
        return map;
    };
    const shown = (v) => v?.split('\u0000')[0];
    const locked = diff(installed(fromLock), installed(toLock)).map((c) => {
        const out = { ...c };
        if ('from' in c) out.from = shown(c.from);
        if ('to' in c) out.to = shown(c.to);
        if (c.change === 'changed' && out.from === out.to) out.to = `${out.to} (other source)`;
        return out;
    });
    return {
        runtime: diff(deps(fromPkg), deps(toPkg)),
        dev: diff(devDeps(fromPkg), devDeps(toPkg)),
        lockAdded: locked.filter((c) => c.change === 'added'),
        lockChanged: locked.filter((c) => c.change === 'changed'),
        lockRemoved: locked.filter((c) => c.change === 'removed'),
    };
}
