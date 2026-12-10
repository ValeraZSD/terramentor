// tools/version-gates.mjs — the release plumbing: version identity, the update
// check, the pre-migration snapshot, and the issue forms the app links to.
//
// Run:  node tools/version-gates.mjs
//
// Why these particular things are asserted rather than eyeballed:
//
//  * VERSION COMPARISON decides whether an install is told it is out of date.
//    Get it wrong in one direction and nobody ever hears about a release; wrong
//    in the other and every install nags forever. `0.10.0 > 0.9.0` is the
//    classic, and a string compare gets it backwards.
//
//  * A FAILED CHECK MUST NOT READ AS "UP TO DATE". Every model-dependent gate in
//    this project already fails toward doing less; the same rule applies to a
//    network answer that never arrived. `available` may only be true when a
//    newer version was actually seen.
//
//  * THE PACKED-REFS BRANCH of the commit reader fires on a fresh `git clone`
//    and on nothing else — never on a development machine, so it is exactly the
//    code that would ship broken. Driven here against a synthetic `.git`.
//
//  * THE PRE-MIGRATION SNAPSHOT is the only thing standing between a bad release
//    and somebody's library. Asserted against a real scratch database: once per
//    version change, never on a fresh install, never twice for the same upgrade.
//
//  * THE ISSUE FORMS are addressed by filename and field id from inside the app
//    (src/utils/report.ts). A renamed field does not error — it silently drops
//    the diagnostics out of every report filed through the button, which is the
//    whole reason the button exists.
//
//  * THE DOCKERFILE'S line continuations. An inline `#` is not a comment there,
//    and one swallowed the `\` on an ENV line, leaving the image unable to build
//    at all. Nothing in CI built the image, so nothing caught it.
//
//  * ONE NODE EVERYWHERE. A pin below a dependency's `engines` floor only makes
//    npm warn, so the Dockerfile, the workflows and .nvmrc are held to the
//    floor package.json declares, and that floor to the packages that ship.
//
// No model, no network, no dependency on the learner's own library.

import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { serverFiles, readServer } from './lib/serverSource.mjs';

const require = createRequire(import.meta.url);
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const scratch = mkdtempSync(join(tmpdir(), 'version-gates-'));

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`);
};
const ok = (name, cond, detail = '') => check(name + (detail ? ` — ${detail}` : ''), !!cond, true);

// A generated file that is missing is a FAILED ASSERTION, not a crash: the rest
// of the suite still has something to say, and the summary stays honest. Memoized
// so a file read twice reports its absence once.
const REGEN = {
    'CHANGELOG.md': 'write the section by hand — see "Releasing" in CONTRIBUTING.md',
};
const generated = new Map();
const readGenerated = (rel) => {
    if (!generated.has(rel)) {
        const p = join(repoRoot, rel);
        if (existsSync(p)) generated.set(rel, readFileSync(p, 'utf8'));
        else {
            ok(`${rel} exists`, false, `regenerate it with: ${REGEN[rel]}`);
            generated.set(rel, null);
        }
    }
    return generated.get(rel);
};
const git = (...args) => spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' });

const B = new URL('../server/', import.meta.url).href;
const {
    compareVersions, updateStatus, repoSlug, updateCommand, deployment,
    fetchLatestRelease, readGitCommit, appVersion, REPO_URL, userAgent, releaseNote, plainLine, NOTES_ITEMS,
} = await import(B + 'version.js');

// ---------------------------------------------------------------------------
// 1. Version ordering
// ---------------------------------------------------------------------------
console.log('\n--- compareVersions ---');

const newer = (a, b) => compareVersions(a, b) > 0;

check('0.9.1 is newer than 0.9.0', newer('0.9.1', '0.9.0'), true);
check('0.9.0 is not newer than 0.9.1', newer('0.9.0', '0.9.1'), false);
check('equal versions are neither', compareVersions('0.9.0', '0.9.0'), 0);
// The classic: a string compare says "0.10.0" < "0.9.0" because '1' < '9'.
check('0.10.0 is newer than 0.9.0 (numeric, not lexical)', newer('0.10.0', '0.9.0'), true);
check('1.0.0 is newer than 0.99.99', newer('1.0.0', '0.99.99'), true);
check('0.10.0 vs 0.10.0 with a v prefix is equal', compareVersions('v0.10.0', '0.10.0'), 0);
check('a leading v on both sides is ignored', compareVersions('v1.2.3', 'v1.2.3'), 0);
check('minor beats patch', newer('0.10.0', '0.9.99'), true);

// Prereleases: this is the whole stable/unstable mechanism, so it has to hold.
check('0.9.0 release beats its own rc', newer('0.9.0', '0.9.0-rc.1'), true);
check('0.9.0-rc.1 does not beat 0.9.0', newer('0.9.0-rc.1', '0.9.0'), false);
check('0.9.0-rc.2 beats 0.9.0-rc.1', newer('0.9.0-rc.2', '0.9.0-rc.1'), true);
check('a prerelease of a HIGHER version still beats the lower release',
    newer('0.10.0-rc.1', '0.9.0'), true);

// Anything unreadable must be inert, never "newer" — an install told it is
// behind by a parse accident nags forever and nobody can see why.
check('garbage is never newer', compareVersions('banana', '0.9.0'), 0);
check('an empty string is never newer', compareVersions('', '0.9.0'), 0);
check('null is never newer', compareVersions(null, '0.9.0'), 0);
check('a two-part version is never newer', compareVersions('1.2', '0.9.0'), 0);
check('nothing is newer than garbage', compareVersions('0.9.0', 'banana'), 0);

// ---------------------------------------------------------------------------
// 2. The verdict the banner reads
// ---------------------------------------------------------------------------
console.log('\n--- updateStatus: available may only be true when it is TRUE ---');

const rel = (v) => ({ version: v, tag: `v${v}`, name: null, url: 'https://x/y', publishedAt: null });

check('never checked → not available',
    updateStatus({ current: '0.9.0', latest: null, checkedAt: null, enabled: false }).available, false);
check('checked, no release published → not available',
    updateStatus({ current: '0.9.0', latest: null, checkedAt: 'now', enabled: true }).available, false);
check('same version → not available',
    updateStatus({ current: '0.9.0', latest: rel('0.9.0'), checkedAt: 'now', enabled: true }).available, false);
check('older release on the server → not available',
    updateStatus({ current: '0.9.1', latest: rel('0.9.0'), checkedAt: 'now', enabled: true }).available, false);
check('newer release → available',
    updateStatus({ current: '0.9.0', latest: rel('0.9.1'), checkedAt: 'now', enabled: true }).available, true);
// A failed check must not erase what was already known, and must not invent an
// answer either — the same rule the vision probe learned the hard way.
check('an error alongside a known newer release still reports it',
    updateStatus({ current: '0.9.0', latest: rel('0.9.1'), checkedAt: 'y', enabled: true, error: 'Timed out' }).available, true);
check('an error with nothing known reports nothing available',
    updateStatus({ current: '0.9.0', latest: null, checkedAt: null, enabled: true, error: 'Timed out' }).available, false);
check('the error is carried through for the UI to say so',
    updateStatus({ current: '0.9.0', latest: null, checkedAt: null, enabled: true, error: 'Timed out' }).error, 'Timed out');
check('a prerelease on the server does not make a release look old',
    updateStatus({ current: '0.9.0', latest: rel('0.9.0-rc.3'), checkedAt: 'now', enabled: true }).available, false);
check('enabled is reported as a boolean, not the raw setting',
    updateStatus({ current: '0.9.0', latest: null, checkedAt: null, enabled: 'on' }).enabled, true);

// ---------------------------------------------------------------------------
// 3. Repository identity and the update command
// ---------------------------------------------------------------------------
console.log('\n--- repo slug and update command ---');

check('slug is derived from the source URL', repoSlug(), 'ValeraZSD/terramentor');
ok('REPO_URL is https', /^https:\/\//.test(REPO_URL));
check('docker installs get the compose command',
    updateCommand('docker'), 'docker compose pull && docker compose up -d');
check('git checkouts get a pull, install and build',
    updateCommand('git'), 'git pull && npm install && npm run build');
// No command is an honest answer for an unpacked copy: there is no command that
// would work, and printing a git one to someone with no repository is worse.
check('an unpacked copy gets no command', updateCommand('source'), null);
check('a desktop build gets no command either — it is replaced by the next download', updateCommand('desktop'), null);
ok('deployment() answers one of the four kinds', ['docker', 'git', 'source', 'desktop'].includes(deployment()));

const me = appVersion();
ok('appVersion reports a semver-shaped version', /^\d+\.\d+\.\d+/.test(me.version), me.version);
ok('appVersion reports the Node it runs on', /^\d+\./.test(me.node));
check('appVersion carries the repo URL so the client needs no second copy', me.repoUrl, REPO_URL);
ok('appVersion never invents a commit', me.commit === null || /^[0-9a-f]{40}$/.test(me.commit));
check('the short commit is the first 7 of the long one',
    me.commit ? me.commitShort === me.commit.slice(0, 7) : me.commitShort === null, true);

// ---------------------------------------------------------------------------
// 4. Reading the commit out of .git, including the branch that only a fresh
//    clone takes
// ---------------------------------------------------------------------------
console.log('\n--- readGitCommit against synthetic repositories ---');

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const OTHER = '00112233445566778899aabbccddeeff00112233';

const mkGit = (name, files) => {
    const root = join(scratch, name);
    mkdirSync(join(root, '.git'), { recursive: true });
    for (const [rel, body] of Object.entries(files)) {
        const p = join(root, '.git', rel);
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, body);
    }
    return root;
};

// GIT_SHA (the container case) wins over everything, so it must be clear for
// these — otherwise a CI runner that sets it would make every case below pass
// for the wrong reason.
const savedSha = process.env.GIT_SHA;
delete process.env.GIT_SHA;

check('a loose ref is read',
    readGitCommit(mkGit('loose', { HEAD: 'ref: refs/heads/main\n', 'refs/heads/main': `${SHA}\n` })), SHA);
check('a detached HEAD is read straight off HEAD',
    readGitCommit(mkGit('detached', { HEAD: `${SHA}\n` })), SHA);
// The one that only happens on a fresh clone.
check('a packed ref is found when no loose ref exists',
    readGitCommit(mkGit('packed', {
        HEAD: 'ref: refs/heads/main\n',
        'packed-refs': `# pack-refs with: peeled fully-peeled sorted \n${OTHER} refs/heads/other\n${SHA} refs/heads/main\n`,
    })), SHA);
check('a loose ref wins over a stale packed one',
    readGitCommit(mkGit('both', {
        HEAD: 'ref: refs/heads/main\n',
        'refs/heads/main': `${SHA}\n`,
        'packed-refs': `${OTHER} refs/heads/main\n`,
    })), SHA);
check('a packed file with no matching ref returns null, not another branch',
    readGitCommit(mkGit('nomatch', {
        HEAD: 'ref: refs/heads/main\n',
        'packed-refs': `${OTHER} refs/heads/somethingelse\n`,
    })), null);
check('no .git at all returns null', readGitCommit(join(scratch, 'nothing-here')), null);
check('an unreadable .git returns null rather than throwing',
    readGitCommit(mkGit('broken', {})), null);

process.env.GIT_SHA = SHA;
check('GIT_SHA overrides the filesystem (the container case)',
    readGitCommit(join(scratch, 'nothing-here')), SHA);
if (savedSha === undefined) delete process.env.GIT_SHA; else process.env.GIT_SHA = savedSha;

// ---------------------------------------------------------------------------
// 5. The network call, against a stub — every failure shape
// ---------------------------------------------------------------------------
console.log('\n--- fetchLatestRelease (stubbed fetch, no network) ---');

const stub = (impl) => fetchLatestRelease(impl);
const jsonRes = (status, body) => async () => ({
    status, ok: status >= 200 && status < 300, json: async () => body,
});

let r = await stub(jsonRes(200, { tag_name: 'v0.9.1', name: 'Release', html_url: 'https://h/1', published_at: '2026-09-01T00:00:00Z' }));
check('a normal release parses', r.ok && r.latest.version, '0.9.1');
check('the v prefix is stripped from the version but kept on the tag',
    r.ok && r.latest.tag, 'v0.9.1');
check('the release URL is carried through', r.ok && r.latest.url, 'https://h/1');

// 404 is an ANSWER — no release has been published yet. Treating it as a failure
// would retry it every ten minutes for the life of the process.
r = await stub(jsonRes(404, {}));
check('404 is "no release yet", not a failure', [r.ok, r.latest], [true, null]);

r = await stub(jsonRes(500, {}));
check('a 5xx is a failure', r.ok, false);
ok('a 5xx failure names the status', /500/.test(r.error || ''), r.error);

r = await stub(jsonRes(403, {}));
check('a rate limit is a failure, not an answer', r.ok, false);

r = await stub(jsonRes(200, { note: 'no tag_name here' }));
check('a response with no tag is a failure, not a null release', r.ok, false);

r = await stub(async () => { throw new Error('fetch failed'); });
check('a transport error is caught, never thrown', r.ok, false);
check('a transport error keeps its message', r.error, 'fetch failed');

r = await stub(async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; });
check('a timeout says so in words', r.error, 'Timed out');

// The header GitHub requires, and the assertion that nothing else is sent: no
// install id, no machine name, nothing that could count one user across days.
let seenInit = null;
await stub(async (_url, init) => { seenInit = init; return { status: 404, ok: false, json: async () => ({}) }; });
ok('a User-Agent is sent (GitHub rejects requests without one)',
    /^Terramentor\//.test(seenInit?.headers?.['User-Agent'] || ''));
check('the request carries no body', seenInit?.body, undefined);
check('the request sends exactly two headers and no identifiers',
    Object.keys(seenInit?.headers || {}).sort(), ['Accept', 'User-Agent']);

// Every request the server makes in its own name says which version it is,
// from one helper: a version number typed into a header stays behind when the
// app moves on.
{
    const pkgVersion = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version;
    check('userAgent() names the app and the version package.json declares',
        typeof userAgent === 'function' ? userAgent() : 'no userAgent export', `Terramentor/${pkgVersion}`);
    check('userAgent(detail) puts the detail in brackets after it',
        typeof userAgent === 'function' ? userAgent('educational tool') : 'no userAgent export', `Terramentor/${pkgVersion} (educational tool)`);
    const typed = [];
    for (const rel of serverFiles()) {
        readServer(rel).split('\n').forEach((line, i) => {
            if (/['"`][^'"`]*Terramentor\/\d/.test(line)) typed.push(`server/${rel}:${i + 1}`);
        });
    }
    ok('no server module types a version into its User-Agent', typed.length === 0, typed.join(', '));
}

let seenUrl = null;
await stub(async (url) => { seenUrl = url; return { status: 404, ok: false, json: async () => ({}) }; });
check('it asks for /releases/latest, which excludes prereleases',
    seenUrl, 'https://api.github.com/repos/ValeraZSD/terramentor/releases/latest');
ok('it talks to api.github.com and nowhere else', seenUrl.startsWith('https://api.github.com/'));

// ---------------------------------------------------------------------------
// 6. The pre-migration snapshot, against a real database
// ---------------------------------------------------------------------------
console.log('\n--- pre-migration snapshot ---');

const dbDir = join(scratch, 'dbtest');
mkdirSync(dbDir, { recursive: true });
const dbPath = join(dbDir, 'lib.db');
const openDb = () => spawnSync(process.execPath, ['-e',
    "import('./server/database.js').then(m => { m.default.close(); });"],
    {
        cwd: repoRoot, encoding: 'utf8',
        env: { ...process.env, DB_PATH: dbPath, VAULT_ROOT: join(dbDir, 'vault') },
    });
const baks = () => readdirSync(dbDir).filter(f => f.endsWith('.bak')).sort();

openDb();
check('a brand-new database is not snapshotted (nothing to migrate from)', baks(), []);
openDb();
check('a restart at the same version does not snapshot again', baks(), []);

// Pretend the library was last opened by an older build.
const Db = require(join(repoRoot, 'node_modules', 'better-sqlite3'));
let h = new Db(dbPath);
h.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES ('app_version','0.8.0')").run();
h.close();

openDb();
check('a version change snapshots exactly once', baks().length, 1);
ok('the snapshot is named for the version it is a snapshot OF', baks()[0].includes('pre-0.8.0'), baks()[0]);

// A snapshot that cannot be opened is not a backup, it is a file.
h = new Db(join(dbDir, baks()[0]), { readonly: true });
const tables = h.prepare("SELECT count(*) c FROM sqlite_master WHERE type='table'").get().c;
const stamped = h.prepare("SELECT value FROM settings WHERE key='app_version'").get()?.value;
h.close();
ok('the snapshot is a readable database with the schema in it', tables > 20, `${tables} tables`);
check('the snapshot holds the PRE-upgrade state', stamped, '0.8.0');

openDb();
check('the stamp was rewritten, so the upgrade does not re-snapshot', baks().length, 1);

h = new Db(dbPath, { readonly: true });
check('the live database now records the current version',
    h.prepare("SELECT value FROM settings WHERE key='app_version'").get()?.value,
    JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version);
h.close();

// ---------------------------------------------------------------------------
// 7. The issue forms the app links to
// ---------------------------------------------------------------------------
console.log('\n--- issue forms ---');

const tplDir = join(repoRoot, '.github', 'ISSUE_TEMPLATE');
const reportSrc = readFileSync(join(repoRoot, 'src', 'utils', 'report.ts'), 'utf8');

// Every filename report.ts names must exist. A typo here is a 404 for a user who
// pressed "Report a problem" and has no idea what went wrong.
const named = [...reportSrc.matchAll(/'([a-z_]+\.yml)'/g)].map(m => m[1]);
ok('report.ts names three templates', named.length === 3, named.join(', '));
for (const f of named) {
    ok(`the form ${f} exists`, existsSync(join(tplDir, f)));
}

const forms = readdirSync(tplDir).filter(f => f.endsWith('.yml') && f !== 'config.yml');
for (const f of forms) {
    const y = readFileSync(join(tplDir, f), 'utf8');
    ok(`${f} declares a name`, /^name:\s*\S/m.test(y));
    ok(`${f} declares a description`, /^description:\s*\S/m.test(y));
    ok(`${f} declares a body`, /^body:/m.test(y));
    ok(`${f} labels its issues`, /^labels:/m.test(y));
}

// THE DRIFT THAT FAILS SILENTLY: the app pre-fills a field called `environment`
// through a URL parameter. GitHub ignores a parameter with no matching field, so
// renaming it does not error — it just quietly strips the version, the commit
// and the model out of every report filed through the button.
const prefilled = ['bug_report.yml', 'ai_content.yml'];
for (const f of prefilled) {
    ok(`${f} still has the id "environment" the app pre-fills`,
        /^\s+id:\s*environment\s*$/m.test(readFileSync(join(tplDir, f), 'utf8')));
}
// Since 2026-09-28 every field is pre-filled by its form id from REPORT_FORMS;
// tools/report-gates.mjs holds the whole registry to the templates.
ok('report.ts pre-fills a parameter named "environment"',
    /id: 'environment'/.test(reportSrc) || /params\.set\('environment'/.test(reportSrc));
// An idea is not about a build; sending a machine report with a feature request
// is noise, and its form has no such field.
ok('the idea form deliberately has no environment field',
    !/^\s+id:\s*environment\s*$/m.test(readFileSync(join(tplDir, 'feature_request.yml'), 'utf8')));

const cfg = readFileSync(join(tplDir, 'config.yml'), 'utf8');
ok('blank issues are off, so every report goes through a form',
    /blank_issues_enabled:\s*false/.test(cfg));
ok('config.yml offers somewhere to go for the things that are not issues',
    /contact_links:/.test(cfg));
// The route is the address SECURITY.md publishes. A link to GitHub's
// private-advisory form is a dead end for everyone but the owner while private
// vulnerability reporting is switched off on the repository, which it is, so
// the gate follows the link to its heading rather than trusting a URL shape.
const securityMd = readFileSync(join(repoRoot, 'SECURITY.md'), 'utf8');
ok('security reports are routed privately, not into the public tracker',
    /SECURITY\.md#reporting-a-vulnerability/.test(cfg)
    && /^## Reporting a vulnerability$/m.test(securityMd)
    && /Report privately[^\n]*@/.test(securityMd));

// ---------------------------------------------------------------------------
// 8. The Dockerfile's line continuations
// ---------------------------------------------------------------------------
console.log('\n--- Dockerfile continuation rules ---');

// A `#` is a comment in a Dockerfile ONLY at the start of a line. One placed
// mid-line swallowed the `\` on an ENV continuation, the instruction ended
// early, and the next assignment was parsed as an unknown instruction — the
// image could not build at all, and nothing in CI builds it.
const dockerfile = readFileSync(join(repoRoot, 'Dockerfile'), 'utf8').split(/\r?\n/);
let inContinuation = false;
let inlineComments = 0, danglingContinuations = 0;
for (const line of dockerfile) {
    const isCommentLine = /^\s*#/.test(line);
    const continues = /\\\s*$/.test(line);
    if ((inContinuation || /^[A-Z]+\s/.test(line)) && !isCommentLine) {
        // Strip anything quoted before looking for a `#`, so a legitimate hash
        // inside a string value is not mistaken for a comment.
        const bare = line.replace(/"[^"]*"/g, '""').replace(/'[^']*'/g, "''");
        const hash = bare.indexOf('#');
        if (hash > 0 && bare.slice(0, hash).trim()) inlineComments++;
        if (inContinuation && !continues && /^\s*[A-Za-z_][A-Za-z0-9_]*=/.test(line) === false) {
            // an instruction's last line: fine
        }
    }
    if (!isCommentLine) inContinuation = continues;
}
check('no instruction line carries an inline # (it is not a comment there)', inlineComments, 0);

// Directly: every assignment line inside the runtime ENV block but the last must
// end with a backslash.
const envStart = dockerfile.findIndex(l => /^ENV NODE_ENV=production/.test(l));
ok('the runtime ENV block is where it is expected', envStart >= 0);
const envLines = [];
for (let i = envStart; i < dockerfile.length; i++) {
    const l = dockerfile[i];
    if (/^\s*#/.test(l)) continue;
    envLines.push(l);
    if (!/\\\s*$/.test(l)) break;
}
danglingContinuations = envLines.slice(0, -1).filter(l => !/\\\s*$/.test(l)).length;
check('every ENV line but the last continues with a backslash', danglingContinuations, 0);
ok('the ENV block still sets VAULT_ROOT (the line the broken build dropped)',
    envLines.some(l => /VAULT_ROOT=/.test(l)));
ok('the ENV block still sets DB_PATH', envLines.some(l => /DB_PATH=/.test(l)));
ok('the image takes a GIT_SHA build arg, or a container cannot report its commit',
    /^ARG GIT_SHA/m.test(dockerfile.join('\n')));

// ---------------------------------------------------------------------------
// 9. What the container is allowed
// ---------------------------------------------------------------------------
// A tag is a pointer whoever can push to it may move; a digest is the bytes.
// The compose file is what a user runs, so its limits are the container's.
console.log('\n--- container pins and limits ---');
{
    const froms = dockerfile.filter(l => /^FROM\s/.test(l));
    ok('every base image is pinned by digest (and stays bookworm, never alpine)',
        froms.length >= 3 && froms.every(l => /^FROM node:\d+-bookworm-slim@sha256:[0-9a-f]{64}\s/.test(l)), froms.join(' | '));
    const df = dockerfile.join('\n');
    ok('the image still runs as the unprivileged node user, with a health check', /^USER node$/m.test(df) && /^HEALTHCHECK /m.test(df));
    const compose = readFileSync(join(repoRoot, 'docker-compose.yml'), 'utf8');
    const app = compose.slice(compose.indexOf('\n  app:'), compose.indexOf('\n  ollama:'));
    ok('the app is published to loopback only', /- "127\.0\.0\.1:\$\{HOST_PORT:-3001\}:3001"/.test(app));
    ok('the app\'s filesystem is read-only, with a memory-backed temp folder', /^\s+read_only: true$/m.test(app) && /^\s+- \/tmp:size=/m.test(app));
    ok('the app drops every capability and cannot gain privileges', /cap_drop:\s*\n\s+- ALL/.test(app) && /- no-new-privileges:true/.test(app));
    ok('the app has a memory and a process ceiling', /^\s+mem_limit: /m.test(app) && /^\s+pids_limit: /m.test(app));
    ok('the optional Ollama is a release pinned by digest, never latest',
        /image: ollama\/ollama:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}/.test(compose) && !/ollama\/ollama:latest/.test(compose));
    const dependabot = readFileSync(join(repoRoot, '.github/dependabot.yml'), 'utf8');
    ok('Dependabot raises the pinned digests', /package-ecosystem: docker\s*\n/.test(dependabot) && /package-ecosystem: docker-compose/.test(dependabot));
}

// ---------------------------------------------------------------------------
// 10. Release bookkeeping
// ---------------------------------------------------------------------------
console.log('\n--- changelog and release workflow ---');

const pkgVersion = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version;

// The changelog is meant to be TRACKED: release.yml lifts the release notes
// straight out of it and the README links to it. Ignored, it exists on one
// machine and nowhere else — which is the state that made this suite crash on a
// clean clone.
ok('CHANGELOG.md is not matched by .gitignore', git('check-ignore', '-q', 'CHANGELOG.md').status !== 0,
    'release.yml reads the changelog and the README links to it');

const changelog = readGenerated('CHANGELOG.md');
if (changelog) {
    ok(`CHANGELOG.md has a section for the version in package.json (${pkgVersion})`,
        changelog.includes(`## [${pkgVersion}]`));
}
// A stable release's notes are its CHANGELOG section, lifted out by
// tools/release.mjs with the function below, so the workflow and this suite
// run the same code on every platform. The two ways it can fail silently are
// pinned: a heading matched by a regex built from the version reads `[1.0.0]`
// as a character class and finds nothing, and a missing section must become a
// sentence, never a blank release body.
// LF whatever the checkout: a Windows clone has CRLF, and `.` stops at the `\r`.
const workflow = readFileSync(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8').replace(/\r\n/g, '\n');
const { changelogSection, highlightsOf, releaseBody } = await import('./lib/releaseChannel.mjs');
ok('the release workflow writes its notes with tools/release.mjs', /tools\/release\.mjs notes/.test(workflow));
if (changelog) {
    const notes = changelogSection(changelog, pkgVersion);
    ok(`the release notes for ${pkgVersion} come out non-empty (${notes.length} chars)`, notes.length > 0,
        'the GitHub Release for this tag would have a blank body');
    ok('the release notes stop at the next heading',
        !notes.split('\n').some((l) => l.startsWith('## ')));
}
check('the heading is matched literally: dots are not wildcards',
    changelogSection('## [1x0x0] - 2026-01-01\n\nwrong\n', '1.0.0'), '');
check('…and brackets are not a character class',
    changelogSection('## [1.0.0] - 2026-01-01\r\n\r\nright\r\n\r\n## Before 1.0\r\n\r\nolder\r\n', '1.0.0'), 'right');
check('a highlights list keeps the blank line that ends it, so the line after it is not folded into the last item',
    changelogSection('## [1.6.0] - 2026-11-25\r\n\r\n**Line.**\r\n\r\n- one\r\n- two\r\n\r\n\r\nAll of it.\r\n\r\n## [1.5.0]\r\n', '1.6.0'),
    '**Line.**\n\n- one\n- two\n\nAll of it.');
check('the highlights are the list under the bold headline, and stop at the blank line',
    JSON.stringify(highlightsOf('**Line.**\n\n- one\n- two\n\nAll of it.\n\n- not one')), '["one","two"]');
check('…and there are none when the headline is not first, or not alone on its line',
    [highlightsOf('**Highlights**\n\n- one\n\n**Line.** All of it.'), highlightsOf('**Line.** All of it.\n\n- one\n\nMore.'),
        highlightsOf('Intro.\n\n**Line.**\n\n- one\n\nMore.')].every((h) => h === null), true);
check('…nor when the list runs straight into the line, or nothing follows it',
    [highlightsOf('**Line.**\n\n- one\nAll of it.'), highlightsOf('**Line.**\n\n- one'), highlightsOf('**Line.**\n\n- one\n\n')]
        .every((h) => h === null), true);
ok('a missing changelog section becomes a sentence, not an empty release body',
    releaseBody({ channel: 'stable', version: '9.9.9', repo: 'o/r', changelog: '## [1.0.0]\n\nx\n', nightlyText: '' })
        .startsWith('No changelog entry for 9.9.9.'));
ok('the release workflow refuses a build whose version disagrees with package.json',
    /tools\/release\.mjs check-version/.test(workflow));
ok('a prerelease is flagged as one, so it never becomes "latest"',
    /prerelease:\s*\$\{\{\s*needs\.plan\.outputs\.prerelease\s*\}\}/.test(workflow));
const releaseJob = workflow.slice(workflow.indexOf('\n  release:'));
ok('the release is opened only after the gates, the image and the desktop packages',
    /needs:\s*\[plan, verify, image, desktop\]/.test(releaseJob));
ok('the desktop packages are attached to the release', /files:\s*\|\s*\n\s*release\/\*\.zip/.test(workflow));
// The image and the zips build after the gates; only a dry run (a pull
// request, publish=false) may build past a failed one.
const buildGuard = /needs:\s*\[plan, verify\]\s*\n(?:\s*#.*\n)*\s*if:.*needs\.verify\.result == 'success' \|\| needs\.plan\.outputs\.publish != 'true'/g;
check('nothing is published until the gates pass (image and desktop both wait for them)',
    (workflow.match(buildGuard) || []).length, 2);

// Every version the changelog documents must be a real, ordered release.
if (changelog) {
    const documented = [...changelog.matchAll(/^## \[(\d+\.\d+\.\d+[^\]]*)\]/gm)].map(m => m[1]);
    ok('the changelog documents at least one version', documented.length > 0, documented.join(', '));
    let ordered = true;
    for (let i = 1; i < documented.length; i++) {
        if (compareVersions(documented[i - 1], documented[i]) <= 0) ordered = false;
    }
    check('changelog versions run newest first', ordered, true);

    // From 1.6.0 on, a release's notes open with a short list of highlights
    // under the headline (CONTRIBUTING.md, "Releasing"). The one long line
    // names everything, and a reader skimming the release page, person or
    // search assistant, stops before the feature it came for.
    for (const v of documented.filter((d) => compareVersions(d, '1.6.0') >= 0)) {
        const section = changelogSection(changelog, v);
        const items = highlightsOf(section);
        // At most what the app lists before "N more": every highlight is shown.
        ok(`CHANGELOG.md ${v} opens with its headline, then 3 to ${NOTES_ITEMS} highlights`, items && items.length >= 3 && items.length <= NOTES_ITEMS,
            items ? `${items.length} found` : 'not a bold headline alone, a blank line, the "- " list, a blank line and the rest');
        const long = (items || []).filter((h) => h.length > 140);
        ok(`CHANGELOG.md ${v}: each highlight is one short line (140 characters at most)`, long.length === 0,
            long.map((h) => `${h.length}: ${h.slice(0, 60)}…`).join('; '));
        // What an installed app shows for this release, read from the body the
        // release would publish.
        const body = releaseBody({ channel: 'stable', version: v, repo: 'o/r', changelog, nightlyText: '' });
        const note = releaseNote({ tag_name: `v${v}`, body, prerelease: false }, { cap: Infinity });
        // The app shows text, not markdown: a link or code in a highlight reads as its words.
        check(`the app titles ${v} with its headline and lists its highlights`, JSON.stringify([note.title, note.items]),
            JSON.stringify([plainLine(section.split('\n')[0]).replace(/[.:]$/, ''), (items || []).map(plainLine)]));
    }
}

// ---------------------------------------------------------------------------
// 11. The diagnostics block — what a bug report is allowed to carry
// ---------------------------------------------------------------------------
console.log('\n--- report diagnostics (real src/utils/report.ts) ---');

const esbuild = require('esbuild');
const bundled = join(scratch, 'report.mjs');
await esbuild.build({
    // fileURLToPath, never `.pathname`: this repo's path contains a space, which
    // stays percent-encoded in a URL and esbuild cannot resolve it.
    entryPoints: [fileURLToPath(new URL('../src/utils/report.ts', import.meta.url))],
    bundle: true, format: 'esm', platform: 'node', outfile: bundled, logLevel: 'silent',
});
const { diagnostics, diagnosticsBlock, issueUrl } = await import(`file:///${bundled.replace(/\\/g, '/')}`);

const ctx = {
    version: {
        version: '0.9.0', commit: 'a'.repeat(40), commitShort: 'aaaaaaa', builtAt: null,
        node: '22.15.0', platform: 'linux-x64', deployment: 'docker',
        updateCommand: 'docker compose pull', repoUrl: 'https://github.com/o/r',
    },
    aiProvider: 'ollama', aiModel: 'qwen3:8b',
};
const d = diagnostics(ctx);
check('the block names the version', d.Version, '0.9.0');
check('the block names the commit', d.Commit, 'aaaaaaa');
check('the block names how it was installed', d.Install, 'docker');
check('the block names the model, which is the field an AI report turns on', d['AI model'], 'qwen3:8b');

// Absent facts are omitted, never guessed — the same rule `plainCause` follows.
const bare = diagnostics({ version: null, aiProvider: null, aiModel: null });
check('with no version known, no version fields are invented',
    Object.keys(bare).filter(k => ['Version', 'Commit', 'Install', 'Node'].includes(k)), []);
check('with no model configured, no model line is invented', bare['AI model'], undefined);

const block = diagnosticsBlock(ctx);
ok('the block is plain key: value lines', /^Version: 0\.9\.0$/m.test(block));
ok('a failure record is appended when one is offered',
    diagnosticsBlock({ ...ctx, failure: 'HTTP 500' }).includes('HTTP 500'));
ok('an over-long block is truncated rather than producing an unusable URL',
    diagnosticsBlock({ ...ctx, failure: 'x'.repeat(20000) }).length < 7000);

const url = issueUrl('https://github.com/o/r', 'bug', ctx);
ok('the issue URL targets the repo issue composer', url.startsWith('https://github.com/o/r/issues/new?'));
ok('the issue URL selects the bug FORM, not a blank issue', url.includes('template=bug_report.yml'));
// Read the parameter back the way a consumer does. `decodeURIComponent` alone
// is not enough: URLSearchParams encodes a space as `+`, so a naive decode
// yields "Version:+0.9.0" and the assertion fails while the code is correct.
ok('the issue URL carries the environment',
    (new URL(url).searchParams.get('environment') || '').includes('Version: 0.9.0'));
ok('the environment survives the round trip intact',
    (new URL(url).searchParams.get('environment') || '').includes('AI model: qwen3:8b'));
ok('a trailing slash on the repo URL does not double up',
    !issueUrl('https://github.com/o/r/', 'bug', ctx).includes('r//issues'));
ok('the AI-content form is reachable',
    issueUrl('https://github.com/o/r', 'content', ctx).includes('template=ai_content.yml'));
ok('an idea carries no machine report',
    !issueUrl('https://github.com/o/r', 'idea', ctx).includes('environment='));

// The privacy rule, asserted rather than trusted: nothing about what is being
// studied may reach a public issue tracker through this path.
const fields = Object.keys(diagnostics(ctx)).join(' ').toLowerCase();
for (const forbidden of ['project', 'topic', 'note', 'deck', 'path', 'file', 'user', 'name']) {
    ok(`no "${forbidden}" field in the diagnostics block`, !fields.includes(forbidden));
}

// ---------------------------------------------------------------------------
// 12. One Node everywhere
// ---------------------------------------------------------------------------
// The runtime is pinned in five kinds of place: package.json `engines`, the
// Dockerfile's base images, the CI matrix, the other workflows' setup-node
// (the release one is also the Node every desktop download ships, copied by
// tools/build-desktop.mjs), and .nvmrc. ts-fsrs 6, the FSRS-7 scheduler,
// declares Node 24, and nothing failed when a pin sat below a dependency's
// floor: npm only warns, the code mostly runs, and the gap stays invisible
// until the one call that needs the newer runtime. So the floor is checked
// against every installed package's own `engines`, and every pin against the
// floor and against the packages that LIST their majors (better-sqlite3).
console.log('\n--- one Node everywhere ---');
{
    const parse = (v) => { const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(v).trim()); return m ? [+m[1], +(m[2] ?? 0), +(m[3] ?? 0)] : null; };
    const cmp = (a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
    // One alternative of an `engines.node` range, read the way npm's semver
    // reads it: each comparator is a span of versions [lo, hi), and a
    // space-joined list is their overlap. A partial version counts what it
    // leaves out: "<=24" is "<25.0.0", ">24.1" is ">=24.2.0", "~24" is 24.x.
    // At major level (a pin like '24' means whichever 24.x the tool installs)
    // the question is whether any of that major is in the span.
    // null = a shape this reader does not know, reported rather than guessed.
    const partial = (s) => {
        const m = /^v?(\d+)(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:[-+][0-9A-Za-z.-]*)?$/.exec(s);
        if (!m) return null;
        const parts = [m[1], m[2], m[3]];
        const n = [0, 1, 2].find(i => parts[i] === undefined || /^[xX*]$/.test(parts[i])) ?? 3;
        if (parts.slice(n).some(p => p !== undefined && !/^[xX*]$/.test(p))) return null;   // "24.x.3"
        return { v: [0, 1, 2].map(i => (i < n ? +parts[i] : 0)), n };
    };
    // The first version past everything P names: 24 → 25.0.0, 24.1 → 24.2.0, 24.1.2 → 24.1.3.
    const past = ({ v, n }) => (n === 1 ? [v[0] + 1, 0, 0] : n === 2 ? [v[0], v[1] + 1, 0] : [v[0], v[1], v[2] + 1]);
    const span = (c) => {
        let m;
        if (c === '*' || /^[xX]$/.test(c)) return { lo: [0, 0, 0], hi: null };
        if ((m = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(c)) == null) return null;
        const p = partial(m[2]);
        if (!p) return null;
        switch (m[1] ?? '=') {
            case '>=': return { lo: p.v, hi: null };
            case '>': return { lo: past(p), hi: null };
            case '<': return { lo: [0, 0, 0], hi: p.v };
            case '<=': return { lo: [0, 0, 0], hi: past(p) };
            case '=': return { lo: p.v, hi: past(p) };
            case '~': return { lo: p.v, hi: p.n >= 2 ? [p.v[0], p.v[1] + 1, 0] : [p.v[0] + 1, 0, 0] };
            // "^0.x" narrows by minor; no Node range needs it.
            case '^': return p.v[0] > 0 ? { lo: p.v, hi: [p.v[0] + 1, 0, 0] } : null;
        }
        return null;
    };
    const inSpan = ({ lo, hi }, version, majorOnly) => {
        if (!majorOnly) return cmp(version, lo) >= 0 && (!hi || cmp(version, hi) < 0);
        // The span overlaps [M.0.0, M+1.0.0).
        const first = [version[0], 0, 0], next = [version[0] + 1, 0, 0];
        const from = cmp(lo, first) > 0 ? lo : first;
        const to = hi && cmp(hi, next) < 0 ? hi : next;
        return cmp(from, to) < 0;
    };
    const accepts = (alt, version, majorOnly) => {
        // ">= 18 < 25" is ">=18 <25": an operator may stand apart from its number.
        const a = alt.trim().replace(/([<>]=?|=|[\^~])\s+(?=v?\d)/g, '$1');
        if (a === '') return true;
        // "1.2.3 - 2" is ">=1.2.3 <=2".
        const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(a);
        const comparators = hyphen ? [`>=${hyphen[1]}`, `<=${hyphen[2]}`] : a.split(/\s+/);
        const spans = comparators.map(span);
        if (spans.some(s => s == null)) return null;
        const lo = spans.map(s => s.lo).reduce((x, y) => (cmp(x, y) >= 0 ? x : y));
        const tops = spans.map(s => s.hi).filter(Boolean);
        const hi = tops.length ? tops.reduce((x, y) => (cmp(x, y) <= 0 ? x : y)) : null;
        return inSpan({ lo, hi }, version, majorOnly);
    };
    const satisfies = (range, version, majorOnly = false) => {
        const alts = String(range).split('||').map(alt => accepts(alt, version, majorOnly));
        return alts.some(r => r === true) ? true : alts.some(r => r == null) ? null : false;
    };
    // The reader itself: a range it misreads would make every check below wrong
    // in a way that looks right, so the shapes npm packages declare are pinned.
    {
        const v = (s) => parse(s);
        const cases = [
            ['>= 18 < 25', '24.0.0', false, true], ['>=18 <25', '25.0.0', false, false], ['<25', '24.9.0', false, true],
            ['< 24', '24.0.0', false, false], ['<=24.5', '24.5.0', false, true], ['>=24', '22.19.0', false, false],
            ['^22.22.2 || ^24.15.0 || >=26.0.0', '24.0.0', false, false], ['^22.22.2 || ^24.15.0 || >=26.0.0', '24.15.0', false, true],
            ['^22.22.2 || ^24.15.0 || >=26.0.0', '24', true, true], ['6.* || 8.* || >= 10.*', '24.0.0', false, true],
            ['20.x || 22.x || 23.x || 24.x || 25.x', '26', true, false], ['~24.3.0', '24.4.0', false, false],
            // A partial version counts what it leaves out.
            ['~24', '24.5.0', false, true], ['<=24', '24.5.0', false, true], ['<=24', '25.0.0', false, false],
            ['>24.1', '24.1.5', false, false], ['>24.1', '24.2.0', false, true], ['>24', '24', true, false],
            ['6.* || 8.*', '8.1.0', false, true], ['24.*', '24', true, true], ['v24', '24.9.9', false, true],
            ['24.1.0', '24.1.1', false, false], ['>=1.2.3-beta', '24.0.0', false, true],
            ['1.2.3 - 2', '2.9.0', false, true], ['1.2.3 - 2', '3.0.0', false, false], ['>=24 <24', '24', true, false],
            // Shapes it does not read are said, not guessed.
            ['^0.2.3', '24.0.0', false, null], ['latest', '24.0.0', false, null],
        ];
        const wrong = cases.filter(([range, ver, major, want]) => satisfies(range, v(ver), major) !== want)
            .map(([range, ver, major, want]) => `"${range}" vs ${ver}${major ? ' (major)' : ''}: ${satisfies(range, v(ver), major)}, want ${want}`);
        ok('the engines reader answers each pinned range shape as npm does, or says it cannot read it', wrong.length === 0, wrong.join('; '));
    }

    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    const floor = parse(String(pkg.engines?.node ?? '').replace(/^>=\s*/, ''));
    ok('package.json declares a plain ">=" Node floor', floor && /^>=\s*\d/.test(pkg.engines?.node ?? ''), pkg.engines?.node);

    const fsrs = JSON.parse(readFileSync(join(repoRoot, 'node_modules', 'ts-fsrs', 'package.json'), 'utf8'));
    ok('ts-fsrs is 6 or newer (the release that carries FSRS-7)', (parse(fsrs.version)?.[0] ?? 0) >= 6, fsrs.version);

    // Every package the lockfile installs, with its declared range. Read from
    // the installed package.json, not the lockfile's copy: that is what npm
    // checks, and a lockfile written by an older npm can drop the field.
    const lock = JSON.parse(readFileSync(join(repoRoot, 'package-lock.json'), 'utf8'));
    const ranges = [];
    for (const key of Object.keys(lock.packages || {})) {
        if (!key) continue;
        const file = join(repoRoot, key, 'package.json');
        if (!existsSync(file)) continue;                     // an optional package for another platform
        let range;
        try { range = JSON.parse(readFileSync(file, 'utf8')).engines?.node; } catch { continue; }
        if (typeof range === 'string' && range.trim()) ranges.push({ name: key.replace(/^.*node_modules\//, ''), range, dev: lock.packages[key].dev === true });
    }
    ok('the installed packages were read (the check is not vacuous)', ranges.length > 20 && ranges.some(r => r.name === 'ts-fsrs' && !r.dev), `${ranges.length} ranges`);
    const unknown = ranges.filter(r => satisfies(r.range, floor) == null);
    ok('every engines range is one this check can read', unknown.length === 0, unknown.map(r => `${r.name} "${r.range}"`).join(', '));
    // `engines` is what the APP needs to run, so it answers to the packages
    // that ship. The test tooling may ask a newer minor (jsdom does), which
    // CONTRIBUTING.md says; the pins below install the newest of their major,
    // so they are held to the dev ranges too, at major level.
    const belowFloor = floor ? ranges.filter(r => !r.dev && satisfies(r.range, floor) === false) : ranges;
    ok(`the declared floor (${pkg.engines?.node}) satisfies every package that ships`, belowFloor.length === 0,
        belowFloor.map(r => `${r.name} wants "${r.range}"`).join(', '));
    const devAbove = floor ? ranges.filter(r => r.dev && satisfies(r.range, floor) === false) : [];
    if (devAbove.length) console.log(`        test tooling asks more than the floor: ${[...new Set(devAbove.map(r => `${r.name} "${r.range}"`))].join(', ')}`);

    // The pins, each with where it lives.
    const pins = [];
    for (const l of dockerfile) {
        const m = /^FROM node:(\d+)-/.exec(l);
        if (m) pins.push({ where: 'Dockerfile', major: +m[1] });
    }
    const wfDir = join(repoRoot, '.github', 'workflows');
    for (const f of readdirSync(wfDir).filter(n => /\.ya?ml$/.test(n))) {
        const text = readFileSync(join(wfDir, f), 'utf8');
        for (const m of text.matchAll(/node-version:\s*['"]?(\d+)/g)) pins.push({ where: f, major: +m[1] });
        for (const m of text.matchAll(/^\s*node:\s*\[([^\]]*)\]/gm)) {
            for (const v of m[1].split(',')) if (/\d/.test(v)) pins.push({ where: `${f} matrix`, major: parseInt(v.replace(/\D/g, ''), 10) });
        }
        for (const m of text.matchAll(/^\s*node:\s*['"](\d+)['"]/gm)) pins.push({ where: `${f} matrix`, major: +m[1] });
    }
    const nvmrc = join(repoRoot, '.nvmrc');
    if (existsSync(nvmrc)) pins.push({ where: '.nvmrc', major: parseInt(readFileSync(nvmrc, 'utf8'), 10) });
    ok('the pins were found: three base images, the CI matrix, the release job, .nvmrc',
        pins.filter(p => p.where === 'Dockerfile').length >= 3 && pins.some(p => p.where === 'gates.yml matrix')
            && pins.some(p => p.where === 'release.yml') && pins.some(p => p.where === '.nvmrc'),
        pins.map(p => `${p.where}:${p.major}`).join(' '));
    const low = pins.filter(p => !floor || !(p.major >= floor[0]));
    ok('no pin is below the declared floor', low.length === 0, low.map(p => `${p.where} pins ${p.major}`).join(', '));
    const outside = [];
    for (const p of pins) {
        for (const r of ranges) if (satisfies(r.range, [p.major, 0, 0], true) === false) outside.push(`${p.where} pins ${p.major}, ${r.name} wants "${r.range}"`);
    }
    ok('every pin is a Node every installed package accepts', outside.length === 0, [...new Set(outside)].slice(0, 6).join('; '));
    ok('the CI matrix runs the floor itself', pins.some(p => p.where === 'gates.yml matrix' && floor && p.major === floor[0]));

    // The Node every desktop download ships is the one the release's desktop
    // job runs: tools/build-desktop.mjs copies it into the package. A bare
    // major there took whatever 24 the runner had cached (24.22.3 on 8 Dec
    // 2026, with 24.24.0 out), and a different node.exe is ~35 MB of the next
    // update that nobody chose. So that job reads .nvmrc, and .nvmrc names one
    // exact version, which moves only by a commit.
    const nvmrcText = existsSync(nvmrc) ? readFileSync(nvmrc, 'utf8').trim() : '';
    const exact = /^\d+\.\d+\.\d+$/.test(nvmrcText) ? parse(nvmrcText) : null;
    ok('.nvmrc names one exact Node, x.y.z', !!exact, nvmrcText || 'no .nvmrc');
    const refuse = exact ? ranges.filter(r => !r.dev && satisfies(r.range, exact) === false) : [];
    ok('…one the declared floor and every package that ships accept', !!exact && (!floor || cmp(exact, floor) >= 0) && refuse.length === 0,
        refuse.map(r => `${r.name} wants "${r.range}"`).join(', '));
    const release = readFileSync(join(wfDir, 'release.yml'), 'utf8');
    const desktopJob = /^ {2}desktop:\s*\n([\s\S]*?)(?=^ {2}[\w-]+:\s*$)/m.exec(release)?.[1] || '';
    ok('the release desktop job takes its Node from .nvmrc, and from nothing else',
        /node-version-file:\s*['"]?\.nvmrc['"]?\s*$/m.test(desktopJob) && !/node-version:/.test(desktopJob),
        desktopJob ? desktopJob.match(/node-version[\w-]*:.*$/gm)?.map((l) => l.trim()).join(', ') || 'no setup-node' : 'no desktop job found');
}

// ---------------------------------------------------------------------------

try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the db */ }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
