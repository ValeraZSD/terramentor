// Who am I, and is there a newer one? — the app's own identity, and the one
// optional outbound call in the whole product.
//
// Two separate jobs live here because they share the same question.
//
// IDENTITY. A bug report that says "latest" can mean a three-week-old clone or
// this morning's pull, and an update check has nothing to compare against
// without a version of its own. The version
// comes from package.json; the commit comes from `.git` (read directly, so no
// git binary is needed) or, in a container where there is no `.git`, from the
// GIT_SHA build argument the release workflow passes in.
//
// UPDATE CHECK. SECURITY.md makes a falsifiable promise — start the app, sit
// idle, capture the traffic, see nothing. That promise is why this is built the
// way it is:
//   * The manual check is a BUTTON. A press is not a ping, and an idle app that
//     is never pressed still makes zero connections, so the published
//     verification procedure stays true word for word.
//   * The automatic check is OPT-IN and ships OFF. Turning it on is the user
//     accepting one small outbound call every few hours (updatePoll.js), and
//     SECURITY.md names the schedule.
//   * The check is done by the SERVER, once, cached — not by each page load.
//     Otherwise a phone, a laptop and three open tabs are four calls for one
//     answer, and the count a packet capture shows would depend on how many
//     devices happened to be awake.
//   * It reads GitHub's public releases API and nothing else. No endpoint of
//     ours, so there is no server anywhere that learns an install exists.
//
// What it deliberately does NOT do is update anything. Three install shapes
// need three different commands, and an endpoint that runs `git pull &&
// npm install` on request is remote code execution wearing a helpful hat in an
// app whose whole pitch is a verifiable security posture. `updateCommand()`
// returns the right line for how THIS instance was installed, and a person runs
// it.

import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

/** Where the Corresponding Source lives. Also the update-check target, and the
 *  "Get the source code" link AGPL §13 requires. One definition: the client
 *  reads it off /api/version rather than holding a second copy that can drift. */
export const REPO_URL = process.env.UPDATE_REPO_URL || 'https://github.com/ValeraZSD/terramentor';

/** owner/repo, derived — the releases API wants the slug, humans want the URL. */
export function repoSlug() {
    const m = /^https?:\/\/[^/]+\/([^/]+)\/([^/#?]+)/.exec(REPO_URL);
    return m ? `${m[1]}/${m[2].replace(/\.git$/, '')}` : null;
}

/** The releases API. GitHub's; `UPDATE_API_URL` exists for the gates and the
 *  updater's sandbox, which stand a fake GitHub up on loopback. Like
 *  UPDATE_REPO_URL it is read from the environment only — nothing a request
 *  can set. */
const RELEASES_API = (process.env.UPDATE_API_URL || 'https://api.github.com').replace(/\/+$/, '');

/** Where this repository's release files are downloaded from. A manifest, and
 *  every file a manifest names, is accepted only from under here. */
export const downloadPrefix = () => `${REPO_URL.replace(/\/+$/, '').replace(/\.git$/, '')}/releases/download/`;

/** `url` if it is one file of release `tag` under `downloadPrefix`, else null:
 *  already in normal form, the prefix's exact origin, no user, query or
 *  fragment, and the tag's folder plus ONE plain file name (exactly `name`
 *  when given). A copy of desktop/updateCore.js `releaseAssetUrl` (the Docker
 *  image ships no desktop/); app-update-gates checks the two agree. */
export function releaseAssetUrl(url, { downloadPrefix: prefix = downloadPrefix(), tag, name: want }) {
    if (typeof url !== 'string' || typeof tag !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tag)) return null;
    if (/%2e|%2f|%5c|\\/i.test(url)) return null;
    let u, base;
    try { u = new URL(url); base = new URL(prefix); } catch { return null; }
    if (u.href !== url || u.origin !== base.origin || u.username || u.password || u.search || u.hash) return null;
    const folder = `${base.pathname.replace(/\/*$/, '/')}${tag}/`;
    if (!u.pathname.startsWith(folder)) return null;
    const name = u.pathname.slice(folder.length);
    if (want !== undefined && name !== want) return null;
    return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.includes('..') ? url : null;
}

// --- identity ---------------------------------------------------------------

let cached = null;

function readPackageVersion() {
    try {
        return JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version || '0.0.0';
    } catch {
        return '0.0.0';
    }
}

/**
 * How the server names itself to the services it calls: the app and its
 * version, nothing that tells one install from another. `detail` becomes the
 * bracketed comment after it.
 * @param {string} [detail]
 */
export function userAgent(detail) {
    const name = `Terramentor/${appVersion().version}`;
    return detail ? `${name} (${detail})` : name;
}

/**
 * The commit this is running, without shelling out to git.
 *
 * A clone has `.git/HEAD`, which is either a detached SHA or a `ref:` pointing
 * at a file under `.git/refs/`. A packed repository has no such file and the
 * ref lives in `.git/packed-refs` instead, which is the case for a fresh
 * `git clone` — so a reader that only knows loose refs reports "unknown" on
 * exactly the install everyone has.
 *
 * `root` is a parameter purely so the gates can drive it against a synthetic
 * `.git`: the packed-refs branch is the one that only fires on a fresh clone,
 * i.e. never on a development machine, which is precisely why it needs a test.
 */
export function readGitCommit(root = repoRoot) {
    if (/^[0-9a-f]{7,40}$/i.test(process.env.GIT_SHA || '')) return process.env.GIT_SHA.toLowerCase();
    try {
        const gitDir = join(root, '.git');
        if (!existsSync(gitDir)) return null;
        const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
        if (/^[0-9a-f]{40}$/i.test(head)) return head;           // detached
        const ref = head.replace(/^ref:\s*/, '');
        const loose = join(gitDir, ref);
        if (existsSync(loose)) return readFileSync(loose, 'utf8').trim();
        const packed = join(gitDir, 'packed-refs');              // a fresh clone
        if (existsSync(packed)) {
            for (const line of readFileSync(packed, 'utf8').split('\n')) {
                const m = /^([0-9a-f]{40})\s+(.+)$/.exec(line.trim());
                if (m && m[2] === ref) return m[1];
            }
        }
        return null;
    } catch {
        return null;
    }
}

/**
 * How this instance was installed — which is the only thing that decides what
 * "update" means. The explicit launcher marker is asked FIRST, because it is
 * the one signal a human set on purpose: inside a container that happens to
 * wrap a packaged desktop copy (CI sandboxes do), the container marker would
 * otherwise misreport it and the app would offer docker update advice.
 * Docker is then detected from the container marker rather than from an env
 * var we set ourselves, so it is still right when someone runs the image by
 * hand instead of through compose.
 */
export function deployment() {
    if (process.env.TERRAMENTOR_DESKTOP === '1') return 'desktop';
    if (existsSync('/.dockerenv') || process.env.TERRAMENTOR_DOCKER === '1') return 'docker';
    if (readBuildInfo()) return 'desktop';
    if (existsSync(join(repoRoot, '.git'))) return 'git';
    return 'source';
}

/**
 * The stamp `tools/build-desktop.mjs` writes into a packaged copy: which commit
 * the files came from and when, because a zip has no `.git` and "0.68.0" alone
 * does not distinguish a release build from a local build of the same tag plus
 * three commits. Absent everywhere else, and its absence is what marks a
 * checkout as a checkout.
 */
export function readBuildInfo(root = repoRoot) {
    try {
        const file = join(root, 'build.json');
        if (!existsSync(file)) return null;
        const info = JSON.parse(readFileSync(file, 'utf8'));
        return info && typeof info === 'object' ? info : null;
    } catch {
        return null;
    }
}

/** The command that actually updates THIS install. Shown, never run. */
export function updateCommand(kind = deployment()) {
    switch (kind) {
        case 'docker':
            return 'docker compose pull && docker compose up -d';
        case 'git':
            return 'git pull && npm install && npm run build';
        default:
            // A desktop build is replaced by downloading the next one (its data
            // lives outside the application folder, so replacing the folder is
            // the whole update); an unpacked copy likewise. Neither has a
            // command that would work, and printing a git one to someone with
            // no repository is worse than printing none.
            return null;
    }
}

/** Everything /api/version serves. Computed once — none of it changes at runtime. */
export function appVersion() {
    if (cached) return cached;
    const build = readBuildInfo();
    const commit = readGitCommit() || (build && /^[0-9a-f]{7,40}$/i.test(build.commit || '') ? build.commit : null);
    const kind = deployment();
    cached = {
        version: readPackageVersion(),
        commit: commit ? commit.slice(0, 40) : null,
        commitShort: commit ? commit.slice(0, 7) : null,
        builtAt: process.env.BUILD_TIME || build?.builtAt || null,
        node: process.versions.node,
        platform: `${process.platform}-${process.arch}`,
        deployment: kind,
        updateCommand: updateCommand(kind),
        repoUrl: REPO_URL,
    };
    return cached;
}

// --- version comparison ------------------------------------------------------

/**
 * Compare two release versions. Returns >0 when `a` is newer.
 *
 * Deliberately small rather than a dependency, and deliberately semver-shaped:
 * numeric fields compare as numbers (so 0.10.0 beats 0.9.0 — the string compare
 * that gets this wrong is the classic), and a PRERELEASE loses to the release of
 * the same numbers, which is the whole point of tagging `0.9.0-rc.1` for the
 * fast stuff and `0.9.0` for what you would point your own phone at.
 *
 * Prerelease fields compare one dot-separated field at a time, numbers as
 * numbers (semver §11). A nightly is `1.3.0-nightly.20261008.10`, and a plain
 * string compare puts that run BELOW `.9`, so the second nightly of a day with
 * double-digit runs would never be offered to anyone.
 */
export function compareVersions(a, b) {
    const parse = (v) => {
        const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(v || '').trim());
        if (!m) return null;
        return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : null };
    };
    const pa = parse(a), pb = parse(b);
    if (!pa || !pb) return 0;                       // unparseable: never "newer"
    for (let i = 0; i < 3; i++) {
        if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] - pb.nums[i];
    }
    if (!pa.pre && !pb.pre) return 0;
    if (!pa.pre) return 1;                          // release beats its prerelease
    if (!pb.pre) return -1;
    const numeric = /^\d+$/;
    for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
        const x = pa.pre[i], y = pb.pre[i];
        if (x === undefined) return -1;             // fewer fields sort first
        if (y === undefined) return 1;
        if (x === y) continue;
        const xn = numeric.test(x), yn = numeric.test(y);
        if (xn && yn) return Number(x) - Number(y);
        if (xn) return -1;                          // a number sorts below a word
        if (yn) return 1;
        return x < y ? -1 : 1;
    }
    return 0;
}

// --- the check ---------------------------------------------------------------

/** How long an answer stands before the automatic check asks again. Once a day
 *  missed nightlies for most of a day and, measured on a timer that does not
 *  run while the computer sleeps, a laptop could go days without asking. An
 *  unchanged answer comes back as an empty 304 (`fetchLatestRelease`). GitHub's
 *  answer carries each asset's download count, so between asks hours apart it
 *  has often changed and the full answer comes again: about 16 KB on Stable and
 *  415 KB on Nightly, measured 16 Nov 2026. */
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

/** After a failed check, the waits before the next tries; past the last one,
 *  the normal interval. A laptop's network is rarely up at boot, and a single
 *  retry left one that stayed offline ten minutes blind for a whole day. */
export const RETRY_DELAYS_MS = [10 * 60 * 1000, 30 * 60 * 1000, 60 * 60 * 1000];

/** The scheduled check's clock: how often it looks at the wall clock to see
 *  whether a check is due. A look is a comparison, no request. */
export const DUE_TICK_MS = 60 * 1000;

/** Back from sleep (the wall clock jumped further than a tick), an answer older
 *  than this is asked again straight away, as other desktop apps do when the
 *  lid opens, instead of waiting out the rest of the interval. */
export const WAKE_RECHECK_MS = 60 * 60 * 1000;

const FETCH_TIMEOUT_MS = 8000;

/** The last full answer per URL with its ETag. The next ask sends the ETag back
 *  (If-None-Match), and GitHub answers an unchanged release list with an empty
 *  304 instead of the whole list again (about 415 KB on Nightly). In memory
 *  only: after a restart the first ask is a full one. */
const lastBodies = new Map();

/**
 * Which releases an install is offered. `stable` is every full release and the
 * default. `nightly` adds the builds of main that .github/workflows/nightly.yml
 * publishes. A stored value that is neither reads as stable, so a typo can only
 * ever mean fewer offers, never more.
 */
export const UPDATE_CHANNELS = ['stable', 'nightly'];
export const updateChannel = (value) => (UPDATE_CHANNELS.includes(value) ? value : 'stable');

/** How many of the newest releases the nightly channel looks at: a week of
 *  nightlies at four a day, and the newest version is always among the newest
 *  created, because a nightly previews the next minor above every stable. */
const NIGHTLY_PAGE = 30;

/**
 * The newest release a nightly install can take: highest version among the
 * published full releases and nightlies. By version, not by date, so a stable
 * release promoted from an older nightly cannot make newer nightlies look old,
 * and a draft (never published) is never offered.
 *
 * Any other prerelease is skipped. `1.3.0-rc.1` sorts above every
 * `1.3.0-nightly.*` ("rc" > "nightly"), so an install that took it would be
 * stranded there, offered no nightly of 1.3.0 again; a hand-tagged candidate
 * stays what it always was here, published and installable but offered to no one.
 */
export function newestRelease(releases) {
    let best = null;
    for (const r of Array.isArray(releases) ? releases : []) {
        if (!onNightlyChannel(r)) continue;
        if (!best || compareVersions(r.tag_name, best.tag_name) > 0) best = r;
    }
    return best;
}

/** A release the nightly channel may offer: published, a version tag, and a
 *  full release or a nightly (see newestRelease for why no other prerelease). */
function onNightlyChannel(r) {
    if (!r || r.draft || typeof r.tag_name !== 'string') return false;
    if (!/^v?\d+\.\d+\.\d+/.test(r.tag_name)) return false;      // not a version tag: never offered
    return !r.prerelease || /-nightly\./.test(r.tag_name);
}

// --- what changed --------------------------------------------------------------

/** How much of the release notes the answer keeps: the newest releases, and
 *  every line of each up to a cap no nightly has reached (the longest, 32
 *  lines, was 1.3.0-nightly.20261022.3), so the window can show them all and
 *  fold the small ones rather than cut by merge order; and at most
 *  `NOTES_TOTAL` lines over all of them, since the answer carries every
 *  language and an open page asks for it every two minutes. Measured with
 *  70-character lines in twenty languages: ~23 KB for a ten-line nightly,
 *  ~72 KB for 32 lines, so ~130 KB at the 60-line total (it was ~540 KB at
 *  six full releases of 40). A line cut by either cap is counted in `more`,
 *  small ones before big; a release past the total in `omitted`. */
export const NOTES_RELEASES = 6;
export const NOTES_ITEMS = 40;
export const NOTES_TOTAL = 60;
/** A full release's sentence runs to ~300 characters; one cut in the middle
 *  says less than none. */
const NOTE_ITEM_CHARS = 480;

/** A library bump from Dependabot: true, and of no interest line by line. */
const LIBRARY_BUMP = /^bump(s)?\s/i;

export function plainLine(s) {
    let line = String(s)
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')          // [text](url) → text
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
    // A nightly's line ends in where it came from, "(#93) (c168aee)": a pull
    // request number and a commit, which say nothing to someone reading what
    // their app now does.
    for (let prev = ''; prev !== line;) {
        prev = line;
        line = line.replace(/\s*\((?:#\d+|[0-9a-f]{7,40})\)\s*$/i, '');
    }
    return line.length > NOTE_ITEM_CHARS ? `${line.slice(0, NOTE_ITEM_CHARS - 1).trimEnd()}…` : line;
}

/**
 * One release's notes, as the app shows them: an optional headline and a list
 * of short lines. The body GitHub holds is written for the release page:
 * after a rule (`---`) come the download, Docker and git instructions, which
 * an app that is installing the release does not need, so only what is
 * above the rule is read.
 *
 *   A nightly: the "- " lines (one per merged change); the sentence about
 *     nightlies and "Changes since …" are the page's, not news.
 *   A full release: a paragraph that opens with a bold headline. The headline
 *     is kept as one; the rest is split into its sentences, so a dense
 *     paragraph reads as a list. From 1.6.0 the headline stands alone and a
 *     list of highlights follows it: then the highlights are the list, and the
 *     paragraph's sentences are counted with the rest on the release page.
 *
 * Library bumps are counted, not listed: `libraries` says how many.
 *
 * A body may also carry its lines in every interface language (see
 * `notesI18nBlock`): then `local` holds, per language code, the headline and
 * the lines in that language; a line the translation marked as not news for a
 * learner (a build or test change) is left out and counted in `technical`;
 * and when the block sizes its lines, `sizes` says for each listed line
 * whether it is `big` (shown always) or `small` (folded under a count).
 */
export function releaseNote(release, { cap = NOTES_ITEMS } = {}) {
    const { dict, ...note } = parseNote(release);
    return capNote(note, note.items, dict, cap);
}

function parseNote(release) {
    const body = String(release?.body || '').replace(/\r\n?/g, '\n');
    // Spaces and tabs only around the rule: `\s*` there also eats newlines
    // and backtracks over a long run of blank lines.
    const above = body.split(/\n[ \t]*-{3,}[ \t]*(?:\n|$)/)[0];
    const bullets = [];
    const prose = [];
    for (const raw of above.split('\n')) {
        const m = /^\s*[-*]\s+(.*)$/.exec(raw);
        if (m) bullets.push(m[1]);
        else if (raw.trim()) prose.push(raw.trim());
    }
    // The headline alone on the first line and the highlights straight under it.
    const filled = above.split('\n').map((l) => l.trim()).filter(Boolean);
    const highlighted = /^\*\*[^*]+\*\*$/.test(filled[0] || '') && /^[-*]\s+/.test(filled[1] || '');
    let title = null;
    const lines = [];
    let unlisted = 0;
    if (!release?.prerelease && prose.length) {
        let text = prose.join(' ');
        const head = /^\*\*([^*]+)\*\*\s*/.exec(text);
        if (head) { title = plainLine(head[1]).replace(/[.:]$/, ''); text = text.slice(head[0].length); }
        // At a sentence end followed by a capital (or a bold label such as
        // "**Database:**"). Not at "e.g. a", nor inside "1.2.0".
        const sentences = text.split(/(?<=[.!?])\s+(?=\*\*|[A-Z])/).filter((s) => plainLine(s));
        if (highlighted) unlisted = sentences.length;
        else lines.push(...sentences);
    }
    lines.push(...bullets);
    let libraries = 0;
    const items = [];
    for (const line of lines) {
        const plain = plainLine(line);
        if (!plain) continue;
        if (LIBRARY_BUMP.test(plain)) { libraries++; continue; }
        items.push(plain);
    }
    return {
        version: String(release?.tag_name || '').replace(/^v/, ''),
        publishedAt: typeof release?.published_at === 'string' ? release.published_at : null,
        title,
        items,
        more: unlisted,
        libraries,
        dict: readNotesI18n(body),
    };
}

/** `items` of `note` cut to `cap`: the lines the translation dropped counted
 *  in `technical`, any past the cap in `more`, and `local` and `sizes` built
 *  for the lines kept. `sizes` only when the block sized at least one of
 *  them; a line it left unsized counts as big, so nothing goes unseen. */
function capNote(note, items, dict, cap) {
    const kept = dict ? items.filter((line) => dict[line] !== null) : items;
    // Past the cap the small lines go first; the window splits by size
    // anyway, so big-then-small changes nothing it shows.
    const small = (line) => dict?.[line]?.size === 'small';
    const shown = (kept.length > cap ? [...kept.filter((l) => !small(l)), ...kept.filter(small)] : kept).slice(0, cap);
    const out = { ...note, items: shown, more: note.more + Math.max(0, kept.length - cap), technical: items.length - kept.length };
    const local = dict ? localNotes(dict, note.title, shown) : null;
    if (local) out.local = local;
    if (dict && shown.some((line) => dict[line]?.size)) out.sizes = shown.map((line) => (dict[line]?.size === 'small' ? 'small' : 'big'));
    return out;
}

/**
 * The marker of the translations block: an HTML comment after the install
 * text, so the release page shows nothing of it and `releaseNote`, which
 * reads only above the rule, never lists it. Written by
 * `tools/release-notes-i18n.mjs` while the release is built, one model call
 * per release; a release without one is shown in English, as before.
 *
 * Inside: `{"v":1,"lines":{"<line as releaseNote reads it>": {"size": "big",
 * "en": "...", "ru": "...", ...} or null}}`, null for a line that is not news
 * for a learner. `size` is `big` (a change a learner would notice) or `small`
 * (polish); a block written before sizes has none, and an app from before
 * them reads only two- and three-letter keys, so it never takes `size` for
 * a language. `<` and `>` are escaped, so no line can close the comment.
 */
export const NOTES_I18N_MARK = 'terramentor-notes-i18n';
const NOTES_I18N_LANGS = 40;

export function notesI18nBlock(lines) {
    const json = JSON.stringify({ v: 1, lines }).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
    return `<!-- ${NOTES_I18N_MARK}\n${json}\n-->\n`;
}

/** The block's lines, checked: `{ size, text }` per line (or null), `text`
 *  only strings under a language code, each read as `plainLine` reads a
 *  line, so a translation can never carry more than an English line could;
 *  `size` only `big` or `small`, else null. Anything else is ignored. */
export function readNotesI18n(body) {
    const open = `<!-- ${NOTES_I18N_MARK}\n`;
    // A release edited on GitHub's page comes back with CRLF line ends;
    // `parseNote` already evens them out, a direct caller may not.
    const text = String(body || '').replace(/\r\n?/g, '\n');
    const at = text.lastIndexOf(open);
    if (at < 0) return null;
    const start = at + open.length;
    const end = text.indexOf('\n-->', start);
    if (end < 0) return null;
    let parsed;
    try { parsed = JSON.parse(text.slice(start, end)); } catch { return null; }
    if (parsed?.v !== 1 || !parsed.lines || typeof parsed.lines !== 'object' || Array.isArray(parsed.lines)) return null;
    const dict = Object.create(null);
    for (const [key, text] of Object.entries(parsed.lines)) {
        // A key is only looked up, never shown: it must equal the line as
        // `releaseNote` read it, so it is taken exactly as written.
        if (!key) continue;
        if (text === null) { dict[key] = null; continue; }
        if (!text || typeof text !== 'object' || Array.isArray(text)) continue;
        const langs = Object.create(null);
        for (const [lang, value] of Object.entries(text).slice(0, NOTES_I18N_LANGS)) {
            if (!/^[a-z]{2,3}$/.test(lang) || typeof value !== 'string') continue;
            const plain = plainLine(value);
            if (plain) langs[lang] = plain;
        }
        dict[key] = { size: text.size === 'big' || text.size === 'small' ? text.size : null, text: langs };
    }
    return Object.keys(dict).length ? dict : null;
}

/** Per language, the headline and lines in it. A language that lacks any
 *  shown line is left out, so a list never mixes two languages; a headline
 *  it lacks stays as written. Null when no language covers every line. */
function localNotes(dict, title, items) {
    const langs = new Set();
    for (const line of [title, ...items]) if (line && dict[line]) Object.keys(dict[line].text).forEach((l) => langs.add(l));
    const local = {};
    for (const lang of langs) {
        if (!items.every((line) => dict[line]?.text[lang])) continue;
        local[lang] = {
            title: title ? dict[title]?.text[lang] || title : null,
            items: items.map((line) => dict[line]?.text[lang] || line),
        };
    }
    return Object.keys(local).length ? local : null;
}

/**
 * What changed between `current` and the newest release on the channel: one
 * entry per release newer than `current`, newest first. Stable asks GitHub for
 * one release, so it can only describe that one; a nightly install gets every
 * nightly it has not run yet, from the list it already fetched. No request of
 * its own either way.
 */
export function notesSince(releases, current, { nightly = false } = {}) {
    const newer = (Array.isArray(releases) ? releases : [])
        .filter((r) => (nightly ? onNightlyChannel(r) : r && typeof r.tag_name === 'string'))
        .filter((r) => compareVersions(r.tag_name, current) > 0)
        .sort((a, b) => compareVersions(b.tag_name, a.tag_name));
    // A nightly lists the changes since the nightly its build compared against,
    // which is not always the one before it (1.3.0-nightly.20261022.3 repeats
    // every line of .22.2, .22.1 and .21.1). Read newest first, a line already
    // shown is not shown again, and a release left with nothing is dropped.
    // Newest first, each release takes what is left of `NOTES_TOTAL`; one with
    // no lines left to list (only a headline or library bumps) takes none, so
    // it is still shown once the lines run out.
    const seen = new Set();
    const kept = [];
    let omitted = 0;
    let room = NOTES_TOTAL;
    for (const { dict, ...n } of newer.map(parseNote)) {
        const fresh = n.items.filter((line) => !seen.has(line));
        fresh.forEach((line) => seen.add(line));
        const note = capNote(n, fresh, dict, NOTES_ITEMS);
        if (!(note.title || note.items.length || note.libraries)) continue;
        if (kept.length >= NOTES_RELEASES || (room <= 0 && note.items.length)) { omitted++; continue; }
        const fitted = note.items.length > room ? capNote(n, fresh, dict, room) : note;
        room -= fitted.items.length;
        kept.push(fitted);
    }
    return { releases: kept, omitted };
}

/**
 * Where a release's manifest.json is, or null. Only an asset of THIS
 * repository's release downloads is accepted: the manifest is what the
 * desktop updater checks a download against, so an answer pointing anywhere
 * else is dropped rather than passed on.
 */
function packageSize(release) {
    const name = `Terramentor-${String(release.tag_name).replace(/^v/, '')}-${process.platform}-${process.arch}.zip`;
    const asset = (Array.isArray(release.assets) ? release.assets : []).find((a) => a && a.name === name);
    return asset && Number.isSafeInteger(asset.size) && asset.size > 0 ? asset.size : null;
}

function manifestUrl(release) {
    const asset = (Array.isArray(release.assets) ? release.assets : [])
        .find((a) => a && a.name === 'manifest.json' && typeof a.browser_download_url === 'string');
    return asset ? releaseAssetUrl(asset.browser_download_url, { tag: String(release.tag_name), name: 'manifest.json' }) : null;
}

/**
 * Ask GitHub for the newest release on `channel`. Returns `{ok:true, latest}` or
 * `{ok:false, error}` — it never throws, because every caller is either a
 * background timer or a button, and neither may take the process or the request
 * down over a network hiccup.
 *
 * Stable asks `/releases/latest`: GitHub excludes prereleases and drafts from
 * it, so "which one is stable" needs no rule of ours — marking a release as a
 * prerelease is the whole mechanism. Nightly asks for the newest releases and
 * picks the highest version itself (newestRelease), since GitHub has no "latest
 * prerelease". Either way it is ONE request to the same host.
 *
 * No downgrade, by construction: what is returned is only ever offered when it
 * compares NEWER than the running version (updateStatus). An install switched
 * from nightly to stable keeps its nightly until a stable release passes it.
 *
 * Not through netSafety.js's safeFetch, by design: the host is the constant
 * api.github.com, so there is no target to vet (see that file's header).
 */
export async function fetchLatestRelease(fetchImpl = globalThis.fetch, { channel = 'stable', current = readPackageVersion() } = {}) {
    const slug = repoSlug();
    if (!slug) return { ok: false, error: 'No GitHub repository configured' };
    const nightly = updateChannel(channel) === 'nightly';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
        const url = nightly
            ? `${RELEASES_API}/repos/${slug}/releases?per_page=${NIGHTLY_PAGE}`
            : `${RELEASES_API}/repos/${slug}/releases/latest`;
        const cached = lastBodies.get(url);
        const res = await fetchImpl(url, {
            signal: ctrl.signal,
            headers: {
                // GitHub rejects an unidentified caller, and the version is the
                // only thing this sends — no install id, nothing that could be
                // counted as a distinct user across days.
                'User-Agent': userAgent(),
                Accept: 'application/vnd.github+json',
                // The ETag GitHub itself gave for the last answer: it names
                // that answer's content, not this install.
                ...(cached ? { 'If-None-Match': cached.etag } : {}),
            },
        });
        if (res.status === 404 && !nightly) {
            // No release published yet. An answer, not a failure — it must not
            // be retried every ten minutes for the life of the process. (The
            // list endpoint answers that with an empty list; a 404 there means
            // the repository is gone, which is a failure.)
            return { ok: true, latest: null };
        }
        let body;
        if (res.status === 304 && cached) {
            body = cached.body;
        } else {
            if (!res.ok) return { ok: false, error: `GitHub responded ${res.status}` };
            body = await res.json();
            const etag = typeof res.headers?.get === 'function' ? res.headers.get('etag') : null;
            if (etag && /^(W\/)?"[^"\r\n]{1,200}"$/.test(etag)) lastBodies.set(url, { etag, body });
            else lastBodies.delete(url);
        }
        if (nightly && !Array.isArray(body)) return { ok: false, error: 'Unexpected response' };
        const release = nightly ? newestRelease(body) : body;
        if (nightly && !release) return { ok: true, latest: null };
        if (!release || typeof release.tag_name !== 'string') return { ok: false, error: 'Unexpected response' };
        return {
            ok: true,
            latest: {
                version: release.tag_name.replace(/^v/, ''),
                tag: release.tag_name,
                name: typeof release.name === 'string' ? release.name : null,
                url: typeof release.html_url === 'string' ? release.html_url : `${REPO_URL}/releases`,
                publishedAt: typeof release.published_at === 'string' ? release.published_at : null,
                prerelease: release.prerelease === true,
                // Which question this answers, stored with it: an answer for one
                // channel must not be read back as the other's after a switch.
                channel: nightly ? 'nightly' : 'stable',
                manifestUrl: manifestUrl(release),
                // The size of this platform's whole package, from the same
                // answer (no extra request): the most an update can download,
                // shown before the person presses anything.
                packageSize: packageSize(release),
                // What changed since the running version, from the same answer.
                notes: notesSince(nightly ? body : [release], current, { nightly }),
            },
        };
    } catch (e) {
        return { ok: false, error: e.name === 'AbortError' ? 'Timed out' : (e.message || 'Network error') };
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Fold a stored check result and the running version into what the UI shows.
 *
 * `available` is false whenever there is nothing to compare — no check yet, no
 * release published, an unparseable version. A banner is a claim, and "I could
 * not tell" must never render as "you are behind".
 *
 * `ahead` is the other direction: this install runs something newer than the
 * newest release on its channel, which is where a nightly install lands when it
 * is switched to stable. Nothing is offered until a stable release passes it;
 * the flag lets the panel say so instead of "up to date".
 */
export function updateStatus({ current, latest, checkedAt, enabled, error, channel }) {
    const cmp = latest ? compareVersions(latest.version, current) : 0;
    return {
        enabled: !!enabled,
        channel: updateChannel(channel),
        current,
        latest: latest || null,
        available: cmp > 0,
        ahead: cmp < 0,
        checkedAt: checkedAt || null,
        error: error || null,
    };
}
