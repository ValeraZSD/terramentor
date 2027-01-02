#!/usr/bin/env node
// One-click desktop updates: the download, the checks and the swap, end to end.
//
//   node tools/app-update-gates.mjs
//
// No network and no real install. A stand-in GitHub on loopback serves a
// release's manifest.json and zip (with or without Range support, whole or cut
// short, honest or corrupted), and small fake app folders play two installed
// versions. Four parts:
//
//   1. desktop/updateCore.js — what it refuses (paths, manifests, file lists)
//      and the zip reader against a zip built the way build-desktop builds one.
//   2. server/appUpdate.js `stageUpdate` — the delta download takes ONLY the
//      changed files; no Range → the whole zip; a cut whole-zip download
//      resumes from its `.part`; a corrupted file, a corrupted zip, a manifest
//      for another version or pointing elsewhere: refused, nothing staged.
//   3. desktop/updater.js as a REAL process from a runner copy, the way the
//      launcher starts it: swap in and start (the portable `data/` folder and
//      the library pointer untouched); a version that dies on start is rolled
//      back and the old one started again; a tampered staging area is refused
//      before anything moves. Plus a swap, and its undo, cut short anywhere.
//   4. The channel: a release staged while the copy followed one channel is
//      installed only while the channel it follows takes that release, by the
//      server (installState, Restart) and by the updater (its plan's channels);
//      a switch mid-download stops a download the new channel does not take.

import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign as edSign } from 'node:crypto';
import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import JSZip from 'jszip';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'app-update-gates-'));
const PLATFORM = `${process.platform}-${process.arch}`;
const TAG = (v) => `v${v}`;

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${detail})`}`);
};
const throwsWith = async (fn, re) => {
    try { await fn(); return `did not throw`; } catch (e) { return re.test(`${e.kind || ''} ${e.message}`) ? true : `${e.kind || ''} ${e.message}`; }
};

// --- the stand-in GitHub --------------------------------------------------------------
const files = new Map();               // url path → Buffer
const served = { bytes: 0, requests: [] };
// `cutPart`: the .part file a cut download writes (see the cut below).
// `redirect`: answer every release file the way GitHub does, with a 302 to a
// file host on ANOTHER origin (the second server below), under a token good for
// `tokenUses` requests, as GitHub's signed addresses expire. `delayMs` holds
// each of the file host's answers back, so reads that overlap are seen to.
const behaviour = { ranges: true, cutAfter: null, cutPart: null, stall: false, redirect: false, tokenUses: Infinity, delayMs: 0, faultFrom: 0 };
const fileHost = { requests: [], tokens: new Map(), inFlight: 0, maxInFlight: 0, rangeReads: 0 };
const stalled = [];
const server = createServer((req, res) => {
    served.requests.push({ url: req.url, range: req.headers.range || null });
    if (behaviour.redirect && files.has(decodeURIComponent(req.url))) {
        const token = randomBytes(6).toString('hex');
        fileHost.tokens.set(token, behaviour.tokenUses);
        res.statusCode = 302;
        res.setHeader('Location', `${hostOrigin}/f/${token}${req.url}`);
        return res.end();
    }
    respond(req, res, decodeURIComponent(req.url));
});
const hostServer = createServer((req, res) => {
    fileHost.requests.push({ url: req.url, range: req.headers.range || null });
    const m = /^\/f\/([0-9a-f]+)(\/.*)$/.exec(req.url);
    const left = m ? fileHost.tokens.get(m[1]) : 0;
    if (!left) { res.statusCode = 403; return res.end(); }
    fileHost.tokens.set(m[1], left - 1);
    fileHost.maxInFlight = Math.max(fileHost.maxInFlight, ++fileHost.inFlight);
    res.on('close', () => { if (--fileHost.inFlight === 0) fileHost.whenIdle?.(); });
    // `faultFrom`: the Nth Range read at the host gets bytes of the right
    // length but wrong, and every read after it is held open until the client
    // lets go. The manifest and its signature come whole and are not counted.
    const nth = req.headers.range ? ++fileHost.rangeReads : 0;
    if (behaviour.faultFrom && nth > behaviour.faultFrom) return;
    if (behaviour.faultFrom && nth === behaviour.faultFrom) {
        const rm = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
        const len = rm ? Number(rm[2]) - Number(rm[1]) + 1 : 0;
        res.statusCode = 206;
        res.setHeader('Content-Range', `bytes ${rm?.[1]}-${rm?.[2]}/${files.get(decodeURIComponent(m[2]))?.length}`);
        return setTimeout(() => res.end(Buffer.alloc(len, 0x5a)), 100);
    }
    setTimeout(() => respond(req, res, decodeURIComponent(m[2])), behaviour.delayMs);
});
function respond(req, res, path) {
    const body = files.get(path);
    if (!body) { res.statusCode = 404; return res.end(); }
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    if (m && behaviour.ranges) {
        const start = Number(m[1]), end = m[2] ? Number(m[2]) : body.length - 1;
        res.statusCode = 206;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${body.length}`);
        const part = body.subarray(start, end + 1);
        served.bytes += part.length;
        return res.end(part);
    }
    res.statusCode = 200;
    res.setHeader('Content-Length', body.length);
    if (behaviour.stall && !req.headers.range && /\.zip$/.test(path)) {
        // Headers and a first piece, then nothing more: a connection that hangs.
        // Only the whole-package download: a stalled manifest or range probe
        // waits out its own longer limit and never reaches the download's.
        res.write(body.subarray(0, 1000));
        stalled.push(res);
        return;
    }
    if (behaviour.cutAfter != null) {
        // Send part of it, then drop the connection: a download cut midway.
        // The download itself (not the manifest, not the one-byte probe) is
        // dropped only once the client has written some of it: dropped at
        // once, a busy runner kept nothing (#121's CI, "the first 0 bytes are
        // kept"), and the resume after it had nothing to resume from.
        const part = body.subarray(0, behaviour.cutAfter);
        served.bytes += part.length;
        const waitFor = !req.headers.range && part.length < body.length ? behaviour.cutPart : null;
        res.write(part, async () => {
            const since = Date.now();
            const written = () => (existsSync(waitFor) ? statSync(waitFor).size : 0);
            while (waitFor && written() === 0 && Date.now() - since < 10_000) await new Promise((r) => setTimeout(r, 5));
            res.destroy();
        });
        return;
    }
    served.bytes += body.length;
    res.end(body);
}
await new Promise((r) => server.listen(0, '127.0.0.1', r));
await new Promise((r) => hostServer.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const hostOrigin = `http://127.0.0.1:${hostServer.address().port}`;
const REPO = `${origin}/ValeraZSD/terramentor`;
process.env.UPDATE_REPO_URL = REPO;     // read when server/version.js loads, below
const dl = (v, name) => `/ValeraZSD/terramentor/releases/download/${encodeURIComponent(TAG(v))}/${encodeURIComponent(name)}`;

const core = await import('../desktop/updateCore.js');
const appUpdate = await import('../server/appUpdate.js');

// --- release keys ---------------------------------------------------------------------------
// Made here, for this run only: the real keys' private halves live in GitHub
// environments and never on a test machine. The stand-in releases are signed
// with these, and every copy of updateCore.js the gate installs trusts them in
// place of the real list, the way a build would carry its own.
const gateKey = (id, channel) => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    return { privateKey, entry: { id, channel, key: publicKey.export({ format: 'jwk' }).x } };
};
const STABLE_KEY = gateKey('gate-stable', 'stable');
const NIGHTLY_KEY = gateKey('gate-nightly', 'nightly');
const STRANGER_KEY = gateKey('gate-stranger', 'stable');      // trusted by nobody
const GATE_KEYS = [STABLE_KEY.entry, NIGHTLY_KEY.entry];
const signWith = (k, bytes) => edSign(null, bytes, k.privateKey);
const KEY_LIST = /export const RELEASE_KEYS = Object\.freeze\(\[[\s\S]*?\]\);/;
const withGateKeys = (source) => source.replace(KEY_LIST, `export const RELEASE_KEYS = Object.freeze(${JSON.stringify(GATE_KEYS)});`);
// Far from any clock the gate runs under, either way.
const FAR_FUTURE = '2099-01-01T00:00:00.000Z';
const LONG_AGO = '2001-01-01T00:00:00.000Z';

// --- fake app versions --------------------------------------------------------------------
// What a packaged copy holds that matters here: package.json (the version the
// updater compares), build.json (what marks a copy as packaged), files.json,
// the modules the updater runner copies, a pile of files that do NOT change
// between versions (the "node_modules"), and app.js — the stand-in for the real
// launcher, which answers /api/desktop/status like the real one.
// It answers the instance challenge the way the real server does (server/
// instanceKey.js `instanceProof`, computed here by hand so the fixture does not
// depend on the module it checks) — when it was handed the key file. Started
// without one, it is the stand-in the updater must not accept: everything in
// its answer is right except the proof it cannot make.
const SERVE = `// Like the real public probe (server/desktop.js probeStatus), no version.
const key = keyFile ? Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'hex') : null;
http.createServer((q, s) => {
    const body = { app: 'terramentor', desktop: true, libraryId: 'gate-library' };
    const nonce = new URL(q.url, 'http://x').searchParams.get('nonce');
    if (key && nonce) body.proof = createHmac('sha256', key).update('terramentor-instance\\n' + nonce + '\\n' + q.socket.localPort).digest('hex');
    s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(body));
}).listen(Number(port), '127.0.0.1');
setTimeout(() => process.exit(0), 60000);`;
// A version that cannot start writes its reason where the updater looks (launcher.js
// \`fatal\` on trial) and stays alive, the way the tray did while it held an
// error box: the updater must end the trial on the file, not wait out its limit.
const FAILS = `writeFileSync(new URL('./.update/start-failed.txt', import.meta.url), 'The server failed to start.');
setInterval(() => {}, 1000);`;
// A start that finds the app's single-instance lock still held (the tray of a
// start that stepped aside mid-swap) hands itself on and ends with 0, serving
// nothing. This one does that the first time; each start notes, one line
// each, whether the updater marked it as its own, and when it began.
// 'always' never serves: the lock's holder never lets go. 'crash' ends with 1
// at once and writes no reason, as a server that dies hard does.
const HANDS_OFF = (mode) => `const handed = new URL('./handed-off.txt', import.meta.url);
appendFileSync(new URL('./start-env.txt', import.meta.url), String(process.env.TERRAMENTOR_UPDATER_START) + '\\n');
appendFileSync(new URL('./starts-${mode}.txt', import.meta.url), Date.now() + '\\n');
if (${mode === 'crash'}) process.exit(1);
if (${mode === 'always'} || !existsSync(handed)) { writeFileSync(handed, 'once'); process.exit(0); }`;
// A start still at work on a large library: its lock says so and is touched,
// and it answers after 5 s. 'hung': a lock last touched ten minutes ago, and no answer.
const SLOW = (mode) => `const lock = ${JSON.stringify(join(scratch, 'start.lock'))};
writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), state: 'starting', token: 'x' }));
const touch = (ago) => utimesSync(lock, Date.now() / 1000 - ago, Date.now() / 1000 - ago);
if (${mode === 'hung'}) { touch(600); await new Promise((r) => setTimeout(r, 60000)); }
for (let i = 0; i < 25; i++) { touch(0); await new Promise((r) => setTimeout(r, 200)); }`;
const APP_JS = (dies, handsOff = false, slow = false) => `import http from 'node:http';
import { createHmac } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
const [port, pidFile, keyFile] = process.argv.slice(2);
${handsOff ? HANDS_OFF(handsOff) : ''}
writeFileSync(pidFile, String(process.pid));
${slow ? SLOW(slow) : ''}
${dies ? FAILS : SERVE}
`;

const SHARED = Array.from({ length: 120 }, () => randomBytes(6144).toString('base64'));

function makeApp(dir, version, { dies = false, changed = 'one', handsOff = false, slow = false } = {}) {
    // Windows lets a just-killed process hold its folder for a moment.
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    const put = (rel, text) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); };
    put('package.json', JSON.stringify({ name: 'terramentor', version, type: 'module' }));
    put('build.json', JSON.stringify({ version, commit: 'gate' }));
    put('app.js', APP_JS(dies, handsOff, slow));
    for (const f of ['server/version.js', 'server/versionOrder.js', 'desktop/recover.js']) put(f, readFileSync(join(repoRoot, f)));
    put('server/instanceKey.js', readFileSync(join(repoRoot, 'server/instanceKey.js')));
    put('desktop/updateCore.js', withGateKeys(readFileSync(join(repoRoot, 'desktop/updateCore.js'), 'utf8')));
    put('desktop/updater.js', readFileSync(join(repoRoot, 'desktop/updater.js')));
    put('dist/index.html', `<p>${version} ${changed}</p>`);
    put(`dist/assets/chunk-${version}.js`, `export const v = ${JSON.stringify(version)};`);
    // 120 files of 8 KB that every version shares: what a delta must not fetch.
    // Incompressible, so they weigh in the zip what they would in a real one.
    SHARED.forEach((text, i) => put(`node_modules/pkg${i}/index.js`, text));
    makeAppList(dir, version);
}

/** files.json for a folder, by build-desktop's rule (every file but itself). */
function makeAppList(dir, version) {
    const list = [];
    const walk = (d) => {
        for (const f of readdirSync(d).sort()) {
            const p = join(d, f);
            if (statSync(p).isDirectory()) { walk(p); continue; }
            const rel = relative(dir, p).split(sep).join('/');
            if (rel === 'files.json') continue;
            list.push({ path: rel, size: statSync(p).size, sha256: createHash('sha256').update(readFileSync(p)).digest('hex') });
        }
    };
    walk(dir);
    writeFileSync(join(dir, 'files.json'), JSON.stringify({ schema: 1, version, platform: PLATFORM, files: list }));
}

/** Zip a folder the way tools/build-desktop.mjs does (streamed, data
 *  descriptors, DEFLATE 6, one top folder). */
async function zipApp(dir, top) {
    const zip = new JSZip();
    const walk = (d) => {
        for (const f of readdirSync(d).sort()) {
            const p = join(d, f);
            if (statSync(p).isDirectory()) { walk(p); continue; }
            zip.file(`${top}/${relative(dir, p).split(sep).join('/')}`, readFileSync(p));
        }
    };
    walk(dir);
    return zip.generateAsync({ type: 'nodebuffer', streamFiles: true, compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

const sha = (b) => createHash('sha256').update(b).digest('hex');

/** Put a manifest on the stand-in as release `version`'s, signed with `key`
 *  (none: no manifest.json.sig at all), the way release.mjs sign does it: the
 *  signature covers the exact bytes served. */
function putManifest(version, manifest, key = STABLE_KEY) {
    const bytes = Buffer.from(JSON.stringify(manifest));
    files.set(dl(version, 'manifest.json'), bytes);
    if (key) files.set(dl(version, 'manifest.json.sig'), signWith(key, bytes));
    else files.delete(dl(version, 'manifest.json.sig'));
    return bytes;
}

/** Publish `version` from `dir` on the stand-in: zip + signed manifest. */
async function publish(version, dir, { zipBytes, channel = 'stable', key = channel === 'nightly' ? NIGHTLY_KEY : STABLE_KEY, expires = FAR_FUTURE, bundle = null } = {}) {
    const name = `Terramentor-${version}-${PLATFORM}.zip`;
    const zip = zipBytes || await zipApp(dir, `Terramentor-${version}-${PLATFORM}`);
    // `bundle`: the app folder sits at that path inside the package (macOS:
    // Terramentor.app/Contents/Resources/app), as release.mjs describes it.
    const list = readFileSync(join(dir, ...(bundle ? bundle.split('/') : []), 'files.json'));
    const listRef = { path: 'files.json', size: list.length, sha256: sha(list) };
    const manifest = {
        schema: 1, app: 'Terramentor', channel, version, tag: TAG(version), expires,
        assets: { [PLATFORM]: { name, url: `${REPO}/releases/download/${TAG(version)}/${name}`, size: zip.length, sha256: sha(zip), ...(bundle ? { bundle: { root: bundle, files: listRef } } : { files: listRef }) } },
    };
    files.set(dl(version, name), zip);
    putManifest(version, manifest, key);
    return { zip, manifest, latest: { version, tag: TAG(version), channel, manifestUrl: `${REPO}/releases/download/${TAG(version)}/manifest.json` } };
}

// =============================================================================================
console.log('\n1. updateCore: what it refuses');
check('safeRelPath keeps a plain path', core.safeRelPath('dist/a.js') === 'dist/a.js');
for (const bad of ['../x', 'a/../b', '/etc/x', 'C:/x', 'a\\b', '', 'a//b', './a']) check(`safeRelPath refuses ${JSON.stringify(bad)}`, core.safeRelPath(bad) === null);
const fl = (files) => JSON.stringify({ schema: 1, version: '1.0.0', files });
const h = 'a'.repeat(64);
check('file list: a path out of the folder is refused', await throwsWith(() => core.parseFileList(fl([{ path: '../evil', size: 1, sha256: h }])), /unsafely/) === true);
check('file list: reaching into data/ is refused', await throwsWith(() => core.parseFileList(fl([{ path: 'data/terramentor.db', size: 1, sha256: h }])), /never touches/) === true);
check('file list: the library pointer is refused', await throwsWith(() => core.parseFileList(fl([{ path: 'library-location.txt', size: 1, sha256: h }])), /never touches/) === true);
check('file list: a duplicate (case-folded) is refused', await throwsWith(() => core.parseFileList(fl([{ path: 'A.js', size: 1, sha256: h }, { path: 'a.js', size: 1, sha256: h }])), /twice/) === true);
check('file list: another version\'s list is refused', await throwsWith(() => core.parseFileList(fl([]), { version: '2.0.0' }), /not 2\.0\.0/) === true);

const prefix = `${REPO}/releases/download/`;
const pkg = `Terramentor-1.4.1-${PLATFORM}.zip`;
const goodManifest = {
    schema: 1, app: 'Terramentor', version: '1.4.1', tag: 'v1.4.1',
    assets: { [PLATFORM]: { name: pkg, url: `${prefix}v1.4.1/${pkg}`, size: 10, sha256: h, files: { path: 'files.json', size: 5, sha256: h } } },
};
const am = (patch, want = {}) => () => core.assertManifest({ ...goodManifest, ...patch }, { version: '1.4.1', tag: 'v1.4.1', platform: PLATFORM, downloadPrefix: prefix, ...want });
check('manifest: the offered version passes', core.assertManifest(goodManifest, { version: '1.4.1', tag: 'v1.4.1', platform: PLATFORM, downloadPrefix: prefix }).size === 10);
check('manifest: another version is refused', await throwsWith(am({ version: '1.4.2' }), /offered 1\.4\.1/) === true);
check('manifest: a package outside this repository is refused', await throwsWith(am({ assets: { [PLATFORM]: { ...goodManifest.assets[PLATFORM], url: 'https://evil.example/T.zip' } } }), /outside/) === true);
check('manifest: another tag\'s folder is refused', await throwsWith(am({ assets: { [PLATFORM]: { ...goodManifest.assets[PLATFORM], url: `${prefix}v9.9.9/T.zip` } } }), /outside/) === true);
// A URL is judged as it will be fetched: normalised, then inside this release's
// own folder as one plain file name. Each of these starts with the right prefix.
const leaving = [
    `${prefix}v1.4.1/../../../../other/repo/releases/download/v1.4.1/T.zip`,
    `${prefix}v1.4.1/./T.zip`,
    `${prefix}v1.4.1/%2e%2e/%2e%2e/x/T.zip`,
    `${prefix}v1.4.1/%2E%2E/T.zip`,
    `${prefix}v1.4.1/..%2f..%2fx%2fT.zip`,
    `${prefix}v1.4.1/..%5c..%5cT.zip`,
    `${prefix}v1.4.1/..\\..\\x\\T.zip`,
    `${prefix}v1.4.1/sub/T.zip`,
    `${prefix}v1.4.1/T.zip?x=1`,
    `${prefix}v1.4.1/T.zip#x`,
    `${prefix}v1.4.1/`,
    prefix.replace('://', '://user@') + 'v1.4.1/T.zip',
];
for (const url of leaving) {
    check(`manifest: a package URL that leaves the release's folder is refused: ${url.slice(prefix.length)}`,
        await throwsWith(am({ assets: { [PLATFORM]: { ...goodManifest.assets[PLATFORM], url } } }), /outside/) === true);
}
// The server keeps its own copy of the rule (the Docker image ships no desktop/):
// both copies give the same answer on every case.
const { releaseAssetUrl: serverRule } = await import('../server/version.js');
const ruleCases = [...leaving, `${prefix}v1.4.1/T.zip`, `${prefix}v1.4.1/manifest.json`, `${prefix}v9.9.9/T.zip`, 'https://evil.example/T.zip', 'not a url', ''];
const disagree = ruleCases.filter((u) => (core.releaseAssetUrl?.(u, { downloadPrefix: prefix, tag: 'v1.4.1' }) ?? 'missing') !== (serverRule?.(u, { downloadPrefix: prefix, tag: 'v1.4.1' }) ?? 'missing'));
check('the server and the updater judge a release URL alike', typeof core.releaseAssetUrl === 'function' && typeof serverRule === 'function' && disagree.length === 0, disagree.join(' | '));
check('…and both accept this release\'s own files', !!core.releaseAssetUrl?.(`${prefix}v1.4.1/T.zip`, { downloadPrefix: prefix, tag: 'v1.4.1' })
    && !!serverRule?.(`${prefix}v1.4.1/manifest.json`, { downloadPrefix: prefix, tag: 'v1.4.1' }));
check('manifest: no checksum is refused', await throwsWith(am({ assets: { [PLATFORM]: { ...goodManifest.assets[PLATFORM], sha256: 'nope' } } }), /checksum/) === true);
check('manifest: another platform only is refused', await throwsWith(am({ assets: { 'plan9-mips': goodManifest.assets[PLATFORM] } }), /no package/) === true);
// The package is the one file release.mjs names for this version and platform,
// and the URL fetches that file: a name or a URL for any other file of the same
// release (another platform's zip, the manifest, SHA256SUMS) is refused.
const withAsset = (patch) => am({ assets: { [PLATFORM]: { ...goodManifest.assets[PLATFORM], ...patch } } });
for (const [why, patch] of [
    ['another platform\'s package', { name: 'Terramentor-1.4.1-plan9-mips.zip', url: `${prefix}v1.4.1/Terramentor-1.4.1-plan9-mips.zip` }],
    ['another version\'s package', { name: `Terramentor-1.4.0-${PLATFORM}.zip`, url: `${prefix}v1.4.1/Terramentor-1.4.0-${PLATFORM}.zip` }],
    ['a name with a path in it', { name: `../${pkg}` }],
    ['no name', { name: undefined }],
    ['a URL to another file than the one named', { url: `${prefix}v1.4.1/SHA256SUMS` }],
]) check(`manifest: ${why} is refused`, await throwsWith(withAsset(patch), /this version's package/) === true);
// A macOS package keeps its app inside Terramentor.app, so its file list is
// named under `bundle` with the folder it is relative to, and never as `files`:
// a copy that reads only `files` (1.4.0) sends the person to the download page
// instead of staging a tree laid out another way.
{
    const MAC_ROOT = 'Terramentor.app/Contents/Resources/app';
    const { files: listRef, ...noList } = goodManifest.assets[PLATFORM];
    const withBundle = (bundle, extra = {}) => am({ assets: { [PLATFORM]: { ...noList, bundle, ...extra } } });
    check('manifest: a package with its app inside a bundle passes',
        (() => { try { return withBundle({ root: MAC_ROOT, files: listRef })().bundle.root === MAC_ROOT; } catch (e) { return e.message; } })() === true);
    for (const [why, bundle, extra] of [
        ['a bundle and a top-level file list at once', { root: MAC_ROOT, files: listRef }, { files: listRef }],
        ['a bundle path that leaves the package', { root: '../x', files: listRef }],
        ['an absolute bundle path', { root: '/Applications/Terramentor.app', files: listRef }],
        ['a bundle path that is not a bundle\'s app folder', { root: 'Terramentor.app/Contents', files: listRef }],
        ['a bundle with no file list', { root: MAC_ROOT }],
        ['a bundle whose file list has no checksum', { root: MAC_ROOT, files: { ...listRef, sha256: 'x' } }],
        ['a bundle that is not an object', 'Terramentor.app'],
    ]) check(`manifest: ${why} is refused`, await throwsWith(withBundle(bundle, extra), /cannot read/) === true);
    check('fileListRef: a bundle\'s list is read below its folder', JSON.stringify(core.fileListRef?.({ bundle: { root: MAC_ROOT, files: listRef } }))
        === JSON.stringify({ root: `${MAC_ROOT}/`, files: listRef }));
    check('fileListRef: a flat package\'s list is read at the top', JSON.stringify(core.fileListRef?.({ files: listRef })) === JSON.stringify({ root: '', files: listRef }));
    check('fileListRef: no list, nothing to stage', core.fileListRef?.(noList) === null);
}
const asked = (url, name) => [core.releaseAssetUrl(url, { downloadPrefix: prefix, tag: 'v1.4.1', name }), serverRule(url, { downloadPrefix: prefix, tag: 'v1.4.1', name })];
check('both rules hold a URL to the file name asked for', JSON.stringify([
    asked(`${prefix}v1.4.1/manifest.json`, 'manifest.json'), asked(`${prefix}v1.4.1/SHA256SUMS`, 'manifest.json'), asked(`${prefix}v1.4.1/${pkg}`, 'manifest.json'),
]) === JSON.stringify([[`${prefix}v1.4.1/manifest.json`, `${prefix}v1.4.1/manifest.json`], [null, null], [null, null]]));

// A zip entry inflates to the size its directory claims and no further: a few
// kilobytes that would inflate to gigabytes are refused before they are held.
{
    const lfh = Buffer.alloc(30); lfh.writeUInt32LE(0x04034b50, 0);
    const big = deflateRawSync(Buffer.alloc(4 * 1024 * 1024));
    const entry = (usize) => ({ name: 'x', method: 8, csize: big.length, usize });
    check('zip reader refuses an entry that inflates past its stated size', await throwsWith(() => core.entryBytes(entry(1000), Buffer.concat([lfh, big])), /./) === true);
    check('zip reader refuses an entry that inflates short of its stated size', await throwsWith(() => core.entryBytes(entry(5 * 1024 * 1024), Buffer.concat([lfh, big])), /./) === true);
    check('…and returns one that inflates to exactly its size', core.entryBytes(entry(4 * 1024 * 1024), Buffer.concat([lfh, big])).length === 4 * 1024 * 1024);
}

const groups = core.coalesce([{ start: 0, end: 10 }, { start: 20, end: 30 }, { start: 10_000_000, end: 10_000_010 }], { gap: 100 });
check('coalesce merges near ranges and keeps a far one apart', groups.length === 2 && groups[0].end === 30 && groups[0].entries.length === 2);
check('coalesce caps a request', core.coalesce([{ start: 0, end: 10 }, { start: 11, end: 30 }], { gap: 100, max: 20 }).length === 2);

// =============================================================================================
console.log('\n1b. updateCore: the release signature');
// A release is installed only if manifest.json is signed, byte for byte, by a
// key this version lists FOR THE CHANNEL the manifest names, and has not
// expired. A stable install follows stable releases only; a nightly one both.
{
    const NOW = Date.parse('2030-06-01T00:00:00Z');
    const body = (patch = {}) => Buffer.from(JSON.stringify({ ...goodManifest, channel: 'stable', expires: FAR_FUTURE, ...patch }));
    const verify = (bytes, sig, opts = {}) => () => core.verifySignedManifest(bytes, sig, { keys: GATE_KEYS, channels: ['stable'], now: NOW, ...opts });
    const good = body();
    check('the real key list names a stable and a nightly key, each a 32-byte Ed25519 key',
        Array.isArray(core.RELEASE_KEYS) && ['stable', 'nightly'].every((c) => core.RELEASE_KEYS.some((k) => k.channel === c))
        && core.RELEASE_KEYS.every((k) => typeof k.id === 'string' && Buffer.from(k.key || '', 'base64url').length === 32),
        JSON.stringify(core.RELEASE_KEYS));
    check('the real key list is the one the gate replaces in the copies it installs', KEY_LIST.test(readFileSync(join(repoRoot, 'desktop/updateCore.js'), 'utf8')));
    check('a stable manifest signed with the stable key passes, and is what it parses to',
        (() => { try { return verify(good, signWith(STABLE_KEY, good))().version === '1.4.1'; } catch (e) { return e.message; } })() === true);
    check('no signature: refused', await throwsWith(verify(good, null), /^origin .*not signed/) === true);
    check('an empty signature: refused', await throwsWith(verify(good, Buffer.alloc(0)), /^origin .*not signed/) === true);
    const flipped = Buffer.from(good); flipped[flipped.indexOf('1.4.1')] = '2'.charCodeAt(0);
    check('one byte of the manifest changed after signing: refused', await throwsWith(verify(flipped, signWith(STABLE_KEY, good)), /^origin .*signature/) === true);
    check('signed by a key this version does not list: refused', await throwsWith(verify(good, signWith(STRANGER_KEY, good)), /^origin .*signature/) === true);
    check('a stable manifest signed with the NIGHTLY key: refused (that key cannot speak for stable)',
        await throwsWith(verify(good, signWith(NIGHTLY_KEY, good), { channels: ['stable', 'nightly'] }), /^origin .*another channel/) === true);
    const nightly = body({ channel: 'nightly' });
    check('a nightly manifest, rightly signed, on a stable install: refused', await throwsWith(verify(nightly, signWith(NIGHTLY_KEY, nightly)), /^origin .*nightly/) === true);
    check('…and on a nightly install: accepted', (() => { try { return verify(nightly, signWith(NIGHTLY_KEY, nightly), { channels: ['stable', 'nightly'] })().channel === 'nightly'; } catch (e) { return e.message; } })() === true);
    check('a stable manifest on a nightly install: accepted', (() => { try { return !!verify(good, signWith(STABLE_KEY, good), { channels: ['stable', 'nightly'] })(); } catch (e) { return e.message; } })() === true);
    const old = body({ expires: LONG_AGO });
    check('an expired manifest: refused, and the person is sent to the release page', await throwsWith(verify(old, signWith(STABLE_KEY, old)), /^manual .*expired/) === true);
    for (const expires of [undefined, 'soon', 12345]) {
        const b = body({ expires });
        check(`an expiry that is ${JSON.stringify(expires)}: refused`, await throwsWith(verify(b, signWith(STABLE_KEY, b)), /^origin .*expiry/) === true);
    }
    check('a signature over bytes that are not JSON: refused', await throwsWith(verify(Buffer.from('nope'), signWith(STABLE_KEY, Buffer.from('nope'))), /^origin /) === true);
}

// =============================================================================================
console.log('\n2. server/appUpdate.js: download and stage');
const appA = join(scratch, 'installed');
const srcB = join(scratch, 'src-1.4.1');
const srcC = join(scratch, 'src-1.4.2');
makeApp(appA, '1.4.0');
makeApp(srcB, '1.4.1', { changed: 'two' });
makeApp(srcC, '1.4.2', { dies: true });
const B = await publish('1.4.1', srcB);

// The zip reader against a JSZip archive (data descriptors, one top folder).
{
    const end = core.readEndRecord(B.zip.subarray(Math.max(0, B.zip.length - core.TAIL_BYTES)), B.zip.length);
    const entries = core.readCentralDirectory(B.zip.subarray(end.offset, end.offset + end.size), end.offset);
    const top = core.topFolder(entries);
    const e = entries.find((x) => x.name === `${top}package.json`);
    const fileEntries = entries.filter((x) => !x.name.endsWith('/'));
    check('zip reader finds every file under one top folder', top === `Terramentor-1.4.1-${PLATFORM}/` && fileEntries.length === JSON.parse(readFileSync(join(srcB, 'files.json'))).files.length + 1, `${fileEntries.length}`);
    check('zip reader returns a file\'s exact bytes', core.entryBytes(e, B.zip.subarray(e.start, e.end)).equals(readFileSync(join(srcB, 'package.json'))));
}

// The app's own default is netSafety's safeFetch, which refuses loopback (proved
// below); the stand-in GitHub lives on loopback, so the gate brings plain fetch.
const loopback = (url, init) => fetch(url, init);
// Staging judges expiry at a pinned instant, between LONG_AGO and FAR_FUTURE.
const STAGE_NOW = Date.parse('2030-06-01T00:00:00Z');
const stage = (opts) => appUpdate.stageUpdate({ appRoot: appA, current: '1.4.0', platform: PLATFORM, fetchImpl: loopback, releaseKeys: GATE_KEYS, now: STAGE_NOW, ...opts });
check('by default every download request goes through the outbound guard (it refuses this loopback stand-in)',
    await throwsWith(() => appUpdate.stageUpdate({ appRoot: appA, current: '1.4.0', platform: PLATFORM, latest: { version: '1.4.1', tag: 'v1.4.1', manifestUrl: `${REPO}/releases/download/v1.4.1/manifest.json` } }), /private or loopback/) === true);
const nextDir = join(appA, '.update', 'next');

served.bytes = 0;
const ready = await stage({ latest: B.latest });
const nodeModulesBytes = 120 * 8200;
check('delta: staged and checked', ready.mode === 'delta' && existsSync(join(appA, '.update', 'ready.json')));
check(`delta: downloaded ${served.bytes} bytes of a ${B.zip.length}-byte zip (the shared files were not fetched)`, served.bytes < B.zip.length / 3 && served.bytes < nodeModulesBytes / 4, `${served.bytes}`);
check('delta: the staged tree matches the release, file for file', await core.verifyTree(nextDir, core.parseFileList(readFileSync(join(srcB, 'files.json'), 'utf8'))) === null);
check('delta: the installed app was not touched', JSON.parse(readFileSync(join(appA, 'package.json'))).version === '1.4.0');
check('installState reports it ready', appUpdate.installState({ appRoot: appA, current: '1.4.0' }).phase === 'ready');

// Overtaken: a release newer than the staged one came out after the download
// (22 Oct 2026: 1.3.0-nightly.20261022.1 staged at 06:49, .2 out at 10:31,
// and Restart at 11:59 still installed .1). The staged copy is no longer
// "ready", so Restart cannot install it, and the panel offers the newer one.
{
    const newer = { version: '1.4.2', tag: 'v1.4.2', manifestUrl: `${REPO}/releases/download/v1.4.2/manifest.json` };
    const st = appUpdate.installState({ appRoot: appA, current: '1.4.0', latest: newer });
    check('a staged version a newer release overtook is not ready, and is named', [st.phase, st.overtaken].join() === 'idle,1.4.1', `${st.phase},${st.overtaken}`);
    check('…the same version as the newest is still ready', appUpdate.installState({ appRoot: appA, current: '1.4.0', latest: { version: '1.4.1' } }).phase === 'ready');
    // A nightly published before its manifest is attached cannot be staged;
    // it must not strand the good copy already on disk.
    check('…a newer release with nothing to stage does not overtake it', appUpdate.installState({ appRoot: appA, current: '1.4.0', latest: { version: '1.4.2' } }).phase === 'ready');
    // The newer one's download failed (GitHub down, a manifest 404): the
    // staged copy is still the one Restart can install.
    const asked = [];
    appUpdate.startDownload({ latest: newer, appRoot: appA, current: '1.4.0', fetchImpl: async (url) => { asked.push(String(url)); throw new TypeError('fetch failed'); }, log: {} });
    for (let i = 0; i < 500 && appUpdate.installState({ appRoot: appA, current: '1.4.0' }).phase === 'downloading'; i++) await new Promise((r) => setTimeout(r, 10));
    const afterFail = appUpdate.installState({ appRoot: appA, current: '1.4.0', latest: newer });
    check('…nor does one whose download just failed (at its manifest)', [afterFail.phase, afterFail.overtaken].join() === 'ready,' && asked.join() === [newer.manifestUrl, `${newer.manifestUrl}.sig`].join(), `${afterFail.phase},${afterFail.overtaken} asked ${asked.join()}`);
    check('…and the staged copy survived the failed attempt', existsSync(join(appA, '.update', 'ready.json')));

    // Restart pressed in two tabs at once: one updater, both told "restarting".
    appUpdate.resetForTests();
    let runs = 0;
    let stays = null;
    appUpdate.setUpdateInstaller((request) => { runs++; stays = request.windowStays; });
    const press = () => appUpdate.requestInstall({ appRoot: appA, current: '1.4.0', deployment: 'desktop' });
    const a = press();
    const b = press();
    await new Promise((r) => setTimeout(r, 400));
    check('two Restart presses at once start the updater once, and both hear "restarting"', [a.ok, b.ok, runs].join() === 'true,true,1', `${a.ok},${b.ok},${runs} ${JSON.stringify(a)}`);
    // A window left open for nobody is a window beside the new one, so the
    // launcher closes it unless the press says its page waits.
    const unsaid = stays;
    appUpdate.resetForTests();
    appUpdate.setUpdateInstaller((request) => { stays = request.windowStays; });
    appUpdate.requestInstall({ appRoot: appA, current: '1.4.0', deployment: 'desktop', windowStays: true });
    await new Promise((r) => setTimeout(r, 400));
    check('the launcher hears that the window stays only when the press says so', [unsaid, stays].join() === 'false,true', `${unsaid},${stays}`);
    appUpdate.resetForTests();

    // The updater could not even be copied out (a full disk): the launcher's
    // note names the version and the code, so the page says which update and
    // why in plain words instead of "The update to  could not be installed".
    const full = Object.assign(new Error('ENOSPC: no space left on device, copyfile'), { code: 'ENOSPC' });
    const note = core.startFailure?.({ version: '1.4.1' }, full, new Date('2026-12-16T22:41:08Z'));
    writeFileSync(join(appA, '.update', 'result.json'), JSON.stringify(note ?? {}));
    const shown = appUpdate.installState({ appRoot: appA, current: '1.4.0' }).result;
    check('an updater that could not start leaves a failed result naming the version and the code',
        shown?.ok === false && shown.step === 'updater' && shown.to === '1.4.1' && shown.code === 'ENOSPC' && shown.at === '2026-12-16T22:41:08.000Z', JSON.stringify(shown));
    check('…whose reason says the disk is full, not its system code', /disk is full/.test(shown?.reason || '') && !/ENOSPC/.test(shown?.reason || ''), shown?.reason);
    const other = core.startFailure?.({ version: '1.4.1' }, Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }), new Date());
    check('…and any other cause keeps its code in the reason', other?.code === 'EPERM' && /EPERM/.test(other?.reason || ''), JSON.stringify(other));
    rmSync(join(appA, '.update', 'result.json'), { force: true });

    // Restart pressed again a few seconds after that failure, inside the
    // two-tab window: the failure ends the window, so the updater is tried
    // again instead of a "restarting" answer that nothing follows.
    appUpdate.resetForTests();
    let tries = 0;
    appUpdate.setUpdateInstaller(() => { tries++; });
    const T = Date.parse('2026-12-16T22:41:00Z');
    const first = appUpdate.requestInstall({ appRoot: appA, current: '1.4.0', deployment: 'desktop', now: T });
    await new Promise((r) => setTimeout(r, 400));
    const failedAt = new Date(T + 4000);
    writeFileSync(join(appA, '.update', 'result.json'), JSON.stringify(core.startFailure({ version: '1.4.1' }, full, failedAt)));
    const again = appUpdate.requestInstall({ appRoot: appA, current: '1.4.0', deployment: 'desktop', now: T + 6000 });
    await new Promise((r) => setTimeout(r, 400));
    check('Restart pressed again right after an updater that could not start tries the updater again', [first.ok, again.ok, tries].join() === 'true,true,2', `${first.ok},${again.ok},${tries}`);
    check('…and the press names the failure it follows, so the page can tell the next one from it', first.before === null && again.before === failedAt.toISOString(), `${first.before} ${again.before}`);
    const third = appUpdate.requestInstall({ appRoot: appA, current: '1.4.0', deployment: 'desktop', now: T + 7000 });
    await new Promise((r) => setTimeout(r, 400));
    check('…while a press right after that retry, with no new failure, still starts nothing more', third.ok && tries === 2, `${third.ok},${tries}`);
    rmSync(join(appA, '.update', 'result.json'), { force: true });

    // The retry lands in the same millisecond the failure was written: the
    // failure opens the window for that one retry only, so a second tab a
    // moment later is the two-tab case again and starts nothing.
    appUpdate.resetForTests();
    tries = 0;
    appUpdate.setUpdateInstaller(() => { tries++; });
    appUpdate.requestInstall({ appRoot: appA, current: '1.4.0', deployment: 'desktop', now: T });
    await new Promise((r) => setTimeout(r, 400));
    writeFileSync(join(appA, '.update', 'result.json'), JSON.stringify(core.startFailure({ version: '1.4.1' }, full, new Date(T + 250))));
    const same = appUpdate.requestInstall({ appRoot: appA, current: '1.4.0', deployment: 'desktop', now: T + 250 });
    const next = appUpdate.requestInstall({ appRoot: appA, current: '1.4.0', deployment: 'desktop', now: T + 251 });
    await new Promise((r) => setTimeout(r, 400));
    check('one failure lets one retry through, even a retry in the same millisecond', [same.ok, next.ok, tries].join() === 'true,true,2', `${same.ok},${next.ok},${tries}`);
    rmSync(join(appA, '.update', 'result.json'), { force: true });
    appUpdate.resetForTests();
}

// What changed travels with the staged copy, so the version it installs can
// say so after the restart without asking GitHub (installState.notes).
{
    rmSync(join(appA, '.update'), { recursive: true, force: true });
    const notes = { releases: [{ version: '1.4.1', title: null, items: ['A change'], more: 0, libraries: 0 }, { version: '1.3.9', items: ['Old'] }], omitted: 0 };
    await stage({ latest: { ...B.latest, notes } });
    const kept = JSON.parse(readFileSync(join(appA, '.update', 'notes.json'), 'utf8'));
    check('staging keeps the notes of the versions it brings, none older', kept.to === '1.4.1' && kept.from === '1.4.0' && kept.releases.map((n) => n.version).join() === '1.4.1', JSON.stringify(kept));
    check('…and the version they lead to reads them as its own', appUpdate.installState({ appRoot: appA, current: '1.4.1' }).notes?.releases?.[0]?.items?.[0] === 'A change');
    check('…which the version before it does not', appUpdate.installState({ appRoot: appA, current: '1.4.0' }).notes === null);
}

// Unchanged files are hashed once, not for every update (checkedFiles.js); one
// touched since is read again, and a damaged one (same size, other bytes) is
// fetched, not carried forward. `hashed` counts the installed files read.
{
    const upd = join(appA, '.update');
    const record = join(upd, 'checked.json');
    const again = (o) => { rmSync(join(upd, 'next'), { recursive: true, force: true }); rmSync(join(upd, 'next.version'), { force: true }); return stage({ latest: B.latest, ...o }); };
    rmSync(upd, { recursive: true, force: true });
    const old = Date.now() / 1000 - 3600;
    const installed = JSON.parse(readFileSync(join(appA, 'files.json'), 'utf8')).files;
    for (const f of installed) utimesSync(join(appA, ...f.path.split('/')), old, old);
    const victim = join(appA, 'node_modules', 'pkg9', 'index.js');
    const good = readFileSync(victim);

    const steps = [];
    const first = await stage({ latest: B.latest, onProgress: (p) => steps.push(p) });
    check('the first update reads every installed file it keeps', first.hashed >= SHARED.length, `${first.hashed}`);
    check('the progress of the whole job only goes up, and ends at 1', steps.length > 3 && steps.every((p, i) => p.progress >= (steps[i - 1]?.progress ?? 0)) && steps.at(-1).progress === 1, JSON.stringify(steps.at(-1)));
    check('…and never stands at the last check while there is still work', steps.every((p) => p.step === 'finishing' || p.progress === null || p.progress < 0.95), JSON.stringify(steps.find((p) => p.step !== 'finishing' && p.progress >= 0.95)));
    check('…and names the download by its own bytes', steps.at(-1).received === steps.at(-1).total && steps.at(-1).total > 0 && steps.at(-1).total < B.zip.length / 3, JSON.stringify(steps.at(-1)));
    const second = await again();
    check('the next one reads none of them again', second.hashed === 0 && second.mode === 'delta', `${second.hashed}`);
    check('…and what it staged is the release', await core.verifyTree(nextDir, core.parseFileList(readFileSync(join(srcB, 'files.json'), 'utf8'))) === null);

    const bad = Buffer.from(good);
    bad[10] ^= 0x01;
    writeFileSync(victim, bad);
    const third = await again();
    check('a file changed since is read again, found out and downloaded', third.hashed === 1 && readFileSync(join(nextDir, 'node_modules', 'pkg9', 'index.js')).equals(good), `${third.hashed}`);
    rmSync(victim);                      // a link to it may stand in the staging area
    writeFileSync(victim, good);
    // The clock the look is timed by stands still, at the file's own time.
    const clock = Date.now, written = clock();
    Date.now = () => written;
    utimesSync(victim, written / 1000, written / 1000);
    const fresh = [(await again()).hashed, (await again()).hashed];
    Date.now = clock;
    check('a file written a moment ago is never taken on its time alone', fresh.join() === '1,1', fresh.join());
    // Counted from the look at it, not from the end of a long read.
    const { openCheckedFiles } = await import('../server/checkedFiles.js');
    const slow = openCheckedFiles(record), at = statSync(victim, { bigint: true }), then = Number(at.mtimeMs);
    const knows = [1_000, 3_000].map((after) => { slow.add(at, 'x', then + after); return slow.has(at, 'x'); });
    check('…however long the reading of it took', knows.join() === 'false,true', knows.join());
    utimesSync(victim, old, old);
    await again();
    // Nothing calls back once a failure has been handed over, and a record that
    // cannot be written costs the record, not the update.
    let calls = 0;
    const staged = core.parseFileList(readFileSync(join(srcB, 'files.json'), 'utf8'));
    const told = await throwsWith(() => core.verifyTree(nextDir, staged, { onHashed: () => { calls++; throw new Error('unreadable'); } }), /unreadable/);
    const then8 = calls;
    await new Promise((r) => setTimeout(r, 200));
    check('a check that fails ends whole before it says so', told === true && calls === then8 && calls <= 8, `${told}, ${then8} then ${calls}`);
    mkdirSync(`${record}.part`);
    check('…and a record that cannot be written is let go', (await again()).hashed === 0);
    rmSync(`${record}.part`, { recursive: true });
    writeFileSync(record, '{ not json');
    check('a record that cannot be read costs a reading, not the update', (await again()).hashed >= SHARED.length);

    // Read ahead while the update is only offered, without the network.
    rmSync(upd, { recursive: true, force: true });
    appUpdate.setUpdateInstaller(() => {});
    served.requests.length = 0;
    const ahead = await appUpdate.getReadyToUpdate({ appRoot: appA, deployment: 'desktop', rest: 1 });
    check('an offered update has the installed files read ahead of the press', ahead === installed.length && served.requests.length === 0 && !existsSync(nextDir), `${ahead} of ${installed.length}, ${served.requests.length} requests`);
    const pressed = await stage({ latest: B.latest });
    check('…so the press reads none of them', pressed.hashed === 0, `${pressed.hashed}`);

    // Pressed halfway: what was read is written then, and nothing after it over
    // what the download writes. Stopped a little later until it had read some.
    let halfway;
    for (let ms = 2; ms < 2000; ms = Math.ceil(ms * 1.3)) {
        rmSync(upd, { recursive: true, force: true });
        mkdirSync(upd);
        appUpdate.setUpdateInstaller(() => {});   // the reset below forgets it
        halfway = appUpdate.getReadyToUpdate({ appRoot: appA, deployment: 'desktop', rest: 1 });
        await new Promise((r) => setTimeout(r, ms));
        appUpdate.resetForTests();
        if (existsSync(record)) break;
        await halfway;
    }
    const learned = Object.keys(JSON.parse(readFileSync(record, 'utf8')).files).length, empty = '{"schema":1,"files":{}}';
    writeFileSync(record, empty);
    await halfway;
    check('a press in the middle keeps what was read so far, and nothing is written after it', learned > 0 && learned < installed.length && readFileSync(record, 'utf8') === empty, `${learned} of ${installed.length}`);
    appUpdate.resetForTests();
    check('a copy that cannot update itself reads nothing ahead', await appUpdate.getReadyToUpdate({ appRoot: appA, deployment: 'docker' }) === 0);
}

// GitHub answers a release download with a 302 to its file host, another
// origin. Every desktop update from 1.4.0 to 1.9.0 downloaded the whole
// package because of it: netSafety dropped Range on that hop, the host sent
// the whole file, and the delta fell back to the full zip.
{
    const zipPath = dl('1.4.1', `Terramentor-1.4.1-${PLATFORM}.zip`);
    const atGitHub = () => served.requests.filter((q) => q.url === zipPath).length;
    const atHost = () => fileHost.requests.filter((q) => q.url.endsWith(zipPath));
    const fresh = () => {
        rmSync(join(appA, '.update'), { recursive: true, force: true });
        served.requests.length = 0;
        fileHost.requests.length = 0;
        fileHost.maxInFlight = 0;
        fileHost.rangeReads = 0;
    };
    behaviour.redirect = true;

    // The app's own fetch, end to end: a child with the outbound guard opened
    // to loopback (it is read once, when netSafety loads), since this process
    // proves above that the guard refuses the stand-in.
    fresh();
    const script = `const [root, appRoot, latest, keys, now, platform] = process.argv.slice(1);
const { stageUpdate } = await import(new URL('server/appUpdate.js', root).href);
try {
    const r = await stageUpdate({ appRoot, current: '1.4.0', platform, latest: JSON.parse(latest), releaseKeys: JSON.parse(keys), now: Number(now) });
    console.log(JSON.stringify({ mode: r.mode, bytes: r.bytes }));
} catch (e) { console.log(JSON.stringify({ error: e.message, kind: e.kind })); }`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, pathToFileURL(repoRoot + sep).href, appA, JSON.stringify(B.latest), JSON.stringify(GATE_KEYS), String(STAGE_NOW), PLATFORM],
        { env: { ...process.env, ALLOW_PRIVATE_FETCH: '1', UPDATE_REPO_URL: REPO }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    await new Promise((r) => child.on('close', r));
    let real = {};
    try { real = JSON.parse(out.trim().split('\n').pop()); } catch { /* shown below */ }
    check('through safeFetch and a redirect to another host, an update downloads only what changed', real.mode === 'delta' && real.bytes < B.zip.length / 3, out.trim().slice(0, 300));
    check('…and every read reached the file host with its Range', atHost().length > 0 && atHost().every((q) => q.range), JSON.stringify(atHost().slice(0, 3)));

    // GitHub once, then the file host directly: a read that follows the 302
    // again is two connections where one does.
    fresh();
    let r = await stage({ latest: B.latest });
    check('the redirect is followed once: later reads go to the file host directly', r.mode === 'delta' && atGitHub() === 1 && atHost().length > 2, `${r.mode}; ${atGitHub()} at GitHub, ${atHost().length} at the host`);

    // The file host's address expires (GitHub signs it for minutes): a refused
    // one is asked of GitHub again, never the whole package.
    fresh();
    behaviour.tokenUses = 2;
    r = await stage({ latest: B.latest });
    check('an expired file-host address is asked of GitHub again, and the update stays a delta', r.mode === 'delta' && atGitHub() > 1 && atHost().every((q) => q.range), `${r.mode}; ${atGitHub()} at GitHub`);
    check('…and what it staged is the release', await core.verifyTree(nextDir, core.parseFileList(readFileSync(join(srcB, 'files.json'), 'utf8'))) === null);
    behaviour.tokenUses = Infinity;

    // Reads overlap: each is its own connection, and fifty in a row spent
    // more time connecting than receiving.
    fresh();
    behaviour.delayMs = 150;
    r = await stage({ latest: B.latest });
    check('the changed files are read several at a time', r.mode === 'delta' && fileHost.maxInFlight >= 2 && fileHost.maxInFlight <= 4, `${fileHost.maxInFlight} at once`);
    behaviour.delayMs = 0;

    // One read arrives damaged while the others hang: the update fails at
    // once with the damage, not after the others' two-minute limits. The
    // first three Range reads are the size probe, the zip's tail and the file
    // list; the fourth is the first changed file's.
    fresh();
    behaviour.faultFrom = 4;
    const faultStarted = Date.now();
    let faultErr = null;
    try { await stage({ latest: B.latest }); } catch (e) { faultErr = e; }
    const faultMs = Date.now() - faultStarted;
    behaviour.faultFrom = 0;
    check('a damaged read stops the reads still in flight: the update fails at once, naming the damage',
        faultErr?.kind === 'hash' && /is damaged in the package|does not match the release/.test(faultErr.message) && faultMs < 10_000 && fileHost.rangeReads > 4,
        `${faultErr?.kind}: ${faultErr?.message}; ${faultMs} ms; ${fileHost.rangeReads} range reads`);
    // The host sees each held read closed by the client, a moment after the
    // throw: awaited as that event, with a cap far below the reads' own
    // two-minute limit, which is what an unaborted read would take.
    if (fileHost.inFlight > 0) {
        let cap;
        await Promise.race([
            new Promise((r) => { fileHost.whenIdle = r; }),
            new Promise((r) => { cap = setTimeout(r, 10_000); }),
        ]);
        clearTimeout(cap);
        fileHost.whenIdle = null;
    }
    check('…and none of those reads is left open at the file host', fileHost.inFlight === 0, `${fileHost.inFlight} still open`);
    behaviour.redirect = false;
}

// A .gz or .br twin is its file compressed the build's way
// (server/staticTwins.js): made here once the file is staged, not downloaded.
// One the build made otherwise is downloaded after all.
{
    const { twinsSync } = await import('../server/staticTwins.js');
    const { brotliCompressSync } = await import('node:zlib');
    const srcT = join(scratch, 'src-1.4.5');
    makeApp(srcT, '1.4.5', { changed: 'twins' });
    // Text that compresses about as a JavaScript chunk does.
    const words = Array.from({ length: 400 }, () => randomBytes(4).toString('hex'));
    const text = (n) => {
        const pick = randomBytes(n * 2);
        return Array.from({ length: n }, (_, i) => `${words[pick.readUInt16LE(i * 2) % words.length]}${i % 11 ? ' ' : ';\n'}`).join('');
    };
    const big = Buffer.from(`/* 1.4.5 */ ${text(60_000)}`);
    const odd = Buffer.from(`/* 1.4.5 */ ${text(30_000)}`);
    writeFileSync(join(srcT, 'dist/assets/big.js'), big);
    const t = twinsSync(big);
    writeFileSync(join(srcT, 'dist/assets/big.js.gz'), t.gz);
    writeFileSync(join(srcT, 'dist/assets/big.js.br'), t.br);
    writeFileSync(join(srcT, 'dist/assets/odd.js'), odd);
    writeFileSync(join(srcT, 'dist/assets/odd.js.br'), brotliCompressSync(odd));     // quality 11: not the build's way
    makeAppList(srcT, '1.4.5');
    const T = await publish('1.4.5', srcT);
    const end = core.readEndRecord(T.zip.subarray(Math.max(0, T.zip.length - core.TAIL_BYTES)), T.zip.length);
    const entries = core.readCentralDirectory(T.zip.subarray(end.offset, end.offset + end.size), end.offset);
    const entry = (rel) => entries.find((e) => e.name.endsWith(`/${rel}`));
    const read = (e) => served.requests.some((q) => {
        const m = /^bytes=(\d+)-(\d+)$/.exec(q.range || '');
        return m && Number(m[1]) < e.end && Number(m[2]) >= e.start;
    });
    rmSync(join(appA, '.update'), { recursive: true, force: true });
    served.requests.length = 0;
    const r = await stage({ latest: T.latest });
    check('a twin made the build\'s way is made here, not downloaded', r.mode === 'delta' && !read(entry('dist/assets/big.js.gz')) && !read(entry('dist/assets/big.js.br')) && read(entry('dist/assets/big.js')),
        `${r.mode}; gz ${read(entry('dist/assets/big.js.gz'))}, br ${read(entry('dist/assets/big.js.br'))}`);
    check('…one made another way is downloaded', read(entry('dist/assets/odd.js.br')));
    check('…and counted, for the log line that says so', r.twinsDownloaded === 1, String(r.twinsDownloaded));
    check('…and the staged tree is the release, file for file', await core.verifyTree(nextDir, core.parseFileList(readFileSync(join(srcT, 'files.json'), 'utf8'))) === null);
    rmSync(join(appA, '.update'), { recursive: true, force: true });
}

// A second run for the same version keeps what is staged.
served.bytes = 0;
await stage({ latest: B.latest });
check(`delta resume: a second run fetched only the table of contents (${served.bytes} bytes)`, served.bytes <= core.TAIL_BYTES + 65536);

// A package that is a valid zip but whose file is not the release's: the zip
// and its size are what the manifest says, the file inflates cleanly, and only
// the per-file hash can tell. Then the same with its file list rewritten to
// match: only the manifest's hash of the list can tell.
{
    const tampered = join(scratch, 'tampered');
    cpSync(srcB, tampered, { recursive: true });
    const html = readFileSync(join(tampered, 'dist', 'index.html'), 'utf8');
    writeFileSync(join(tampered, 'dist', 'index.html'), html.replace('two', 'evi'));       // same length
    const top = `Terramentor-1.4.1-${PLATFORM}`;
    const pub = async (zip, listBytes) => {
        const m = JSON.parse(JSON.stringify(B.manifest));
        Object.assign(m.assets[PLATFORM], { size: zip.length, sha256: sha(zip) });
        if (listBytes) m.assets[PLATFORM].files = { path: 'files.json', size: listBytes.length, sha256: sha(listBytes) };
        files.set(dl('1.4.1', B.manifest.assets[PLATFORM].name), zip);
        // Signed: what is tested here is the chain BELOW the signature.
        putManifest('1.4.1', m);
    };
    rmSync(join(appA, '.update'), { recursive: true, force: true });
    await pub(await zipApp(tampered, top));                       // files.json still the release's
    check('a file that inflates cleanly but is not the release\'s: refused by its hash', await throwsWith(() => stage({ latest: B.latest }), /^hash .*index\.html does not match the release/) === true);
    makeAppList(tampered, '1.4.1');                                // the list now agrees with the file…
    await pub(await zipApp(tampered, top), readFileSync(join(srcB, 'files.json')));   // …the manifest does not
    rmSync(join(appA, '.update'), { recursive: true, force: true });
    check('a file list rewritten to match: refused by the manifest\'s hash of it', await throwsWith(() => stage({ latest: B.latest }), /^hash .*file list does not match the release manifest/) === true);
    files.set(dl('1.4.1', B.manifest.assets[PLATFORM].name), B.zip);
    putManifest('1.4.1', B.manifest);
    rmSync(join(appA, '.update'), { recursive: true, force: true });
}

// Corrupted: one changed file's bytes inside the zip altered, manifest unchanged.
{
    rmSync(join(appA, '.update'), { recursive: true, force: true });
    const bad = Buffer.from(B.zip);
    const end = core.readEndRecord(bad.subarray(bad.length - core.TAIL_BYTES > 0 ? bad.length - core.TAIL_BYTES : 0), bad.length);
    const e = core.readCentralDirectory(bad.subarray(end.offset, end.offset + end.size), end.offset).find((x) => x.name.endsWith('dist/index.html'));
    bad[e.end - 20] ^= 0xff;                         // inside its compressed data
    files.set(dl('1.4.1', B.manifest.assets[PLATFORM].name), bad);
    check('corrupted file in the zip: refused as a mismatch', await throwsWith(() => stage({ latest: B.latest }), /^hash /) === true);
    check('corrupted file in the zip: nothing marked ready', !existsSync(join(appA, '.update', 'ready.json')));
    // Without ranges the whole zip is downloaded, and its hash catches it.
    behaviour.ranges = false;
    check('corrupted whole zip: refused by the manifest hash', await throwsWith(() => stage({ latest: B.latest }), /hash .*does not match the release manifest/) === true);
    check('corrupted whole zip: the bad download is deleted', !existsSync(join(appA, '.update', 'download', `${B.manifest.assets[PLATFORM].name}.part`)));
    files.set(dl('1.4.1', B.manifest.assets[PLATFORM].name), B.zip);
}

// No Range support: the whole zip, then unpacked and checked.
rmSync(join(appA, '.update'), { recursive: true, force: true });
served.bytes = 0;
const full = await stage({ latest: B.latest });
check('no Range support: falls back to the whole zip, staged and checked', full.mode === 'full' && served.bytes >= B.zip.length);
check('no Range support: the zip is deleted once unpacked', !existsSync(join(appA, '.update', 'download')));

// The same refusal on a connection that drops straight after it: the body has
// already failed when the probe lets it go. Letting go of it must not be read
// as a network failure; the cut-midway case below met exactly this on a busy
// runner (#121's CI: the probe gave up and the whole zip was never asked for).
rmSync(join(appA, '.update'), { recursive: true, force: true });
const probeDropped = (url, init) => (init?.headers?.Range === 'bytes=0-0'
    ? Promise.resolve(new Response(new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) }), { status: 200 }))
    : fetch(url, init));
const afterDrop = await stage({ latest: B.latest, fetchImpl: probeDropped }).catch((e) => ({ mode: `threw ${e.kind || ''} ${e.message}` }));
check('no Range support on a dropped connection: still falls back to the whole zip', afterDrop.mode === 'full', afterDrop.mode);

// Cut midway, then resumed from the .part file.
rmSync(join(appA, '.update'), { recursive: true, force: true });
behaviour.cutAfter = Math.floor(B.zip.length / 2);
const partFile = join(appA, '.update', 'download', `${B.manifest.assets[PLATFORM].name}.part`);
behaviour.cutPart = partFile;
check('cut midway: reported as a network failure', await throwsWith(() => stage({ latest: B.latest }), /^network /) === true);
const kept = existsSync(partFile) ? statSync(partFile).size : 0;
check(`cut midway: the first ${kept} bytes are kept`, kept > 0 && kept <= behaviour.cutAfter);
behaviour.cutAfter = null;
behaviour.cutPart = null;
behaviour.ranges = true;           // the resume itself is a Range request
served.requests.length = 0;
// A server that answers ranges would take the delta path; force the whole-zip
// path the cut download was on by refusing ranges ONLY for the 1-byte probe.
const probeRefusing = (url, init) => (init?.headers?.Range === 'bytes=0-0'
    ? Promise.resolve(new Response('', { status: 200 })) : fetch(url, init));
const resumed = await stage({ latest: B.latest, fetchImpl: probeRefusing });
const resumeReq = served.requests.find((r) => r.range && r.range !== 'bytes=0-0');
check('cut midway: the retry resumes where it stopped', resumed.mode === 'full' && resumeReq?.range === `bytes=${kept}-`, JSON.stringify(resumeReq));

// Ranges refused halfway: the bar goes on from where it stood.
{
    rmSync(join(appA, '.update'), { recursive: true, force: true });
    const seen = [];
    let reads = 0;
    const thenRefusing = (url, init) => (init?.headers?.Range && seen.some((p) => p.progress > 0) && ++reads
        ? Promise.resolve(new Response('', { status: 416 })) : fetch(url, init));
    const half = await stage({ latest: B.latest, chunkBytes: 1024, fetchImpl: thenRefusing, onProgress: (p) => seen.push(p) });
    const at = seen.findIndex((p) => p.mode === 'full'), stood = seen[at - 1]?.progress;
    check('ranges refused halfway: the whole zip carries the bar on, never back', half.mode === 'full' && reads > 0 && stood > 0 && seen.slice(at).every((p, i) => p.progress >= (seen[at + i - 1]?.progress ?? 0)) && seen.at(-1).progress > 0.999, JSON.stringify([half.mode, reads, stood, seen[at], seen.at(-1)]));

    // The other read ends late, so the reuse beside it, cut off by the refusal,
    // ends first: what counts is still the refusal, not the cut.
    rmSync(join(appA, '.update'), { recursive: true, force: true });
    let working = false, late = 0;
    const oneRefused = async (url, init) => {
        if (!working || !init?.headers?.Range) return fetch(url, init);
        if (late++) await new Promise((r) => setTimeout(r, 300));
        return new Response('', { status: 416 });
    };
    const whole = await stage({ latest: B.latest, fetchImpl: oneRefused, onProgress: () => { working = true; } }).catch((e) => ({ mode: e.name }));
    check('…also when the reuse of files ends before the last read does', whole.mode === 'full' && late > 1, JSON.stringify([whole.mode, late]));
}

// Large reads go in pieces, each its own request (a changed runtime is ~80 MB
// in one entry, and one request for it could not finish on a slow line).
rmSync(join(appA, '.update'), { recursive: true, force: true });
served.requests.length = 0;
const chunked = await stage({ latest: B.latest, chunkBytes: 16 * 1024 });
const rangeRequests = served.requests.filter((r) => r.range).length;
check(`a large read is split into pieces (${rangeRequests} range requests) and still staged and checked`, chunked.mode === 'delta' && rangeRequests > 8
    && await core.verifyTree(nextDir, core.parseFileList(readFileSync(join(srcB, 'files.json'), 'utf8'))) === null, `${rangeRequests}`);

// A file host that answers one partial request with a 429 or a 503 is busy, not
// range-less: the read is retried and the delta goes on, instead of the whole
// package being downloaded for a hiccup. Only a 416 (or a 200 that ignores the
// range, above) means there are no ranges.
for (const status of [429, 503]) {
    rmSync(join(appA, '.update'), { recursive: true, force: true });
    served.requests.length = 0;
    let busy = true;
    const busyOnce = (url, init) => {
        if (busy && init?.headers?.Range === 'bytes=0-0') { busy = false; return Promise.resolve(new Response('', { status })); }
        return fetch(url, init);
    };
    const afterBusy = await stage({ latest: B.latest, fetchImpl: busyOnce }).catch((e) => ({ mode: `threw ${e.kind || ''} ${e.message}` }));
    const wholeZip = served.requests.filter((r) => !r.range && /\.zip$/.test(decodeURIComponent(r.url))).length;
    check(`a ${status} on one partial request is retried and the delta goes on, not the whole package`, afterBusy.mode === 'delta' && wholeZip === 0, `${afterBusy.mode}, ${wholeZip} whole-zip requests`);
}
// An answer that will not change (416, or a 4xx or 501 the host keeps giving)
// still means no ranges: the whole zip, as before.
for (const status of [416, 403, 404, 501]) {
    rmSync(join(appA, '.update'), { recursive: true, force: true });
    const refusing = (url, init) => (init?.headers?.Range === 'bytes=0-0' ? Promise.resolve(new Response('', { status })) : fetch(url, init));
    const afterRefusal = await stage({ latest: B.latest, fetchImpl: refusing }).catch((e) => ({ mode: `threw ${e.kind || ''} ${e.message}` }));
    check(`a ${status} to a partial request still means no ranges: the whole zip`, afterRefusal.mode === 'full', afterRefusal.mode);
}

// One of the eight checking workers failing stops the others, and the step
// fails only once all of them have: otherwise the rest keep linking files into
// the staging folder while the panel shows "failed", and Try again races them.
// The failure is the first unchanged file's staging path being a folder.
{
    const upd = join(appA, '.update');
    rmSync(upd, { recursive: true, force: true });
    mkdirSync(join(upd, 'next', 'app.js', 'keep'), { recursive: true });
    writeFileSync(join(upd, 'next.version'), '1.4.1');
    const linked = () => {
        const dir = join(upd, 'next', 'node_modules');
        return existsSync(dir) ? readdirSync(dir).filter((d) => existsSync(join(dir, d, 'index.js'))).length : 0;
    };
    const failure = await stage({ latest: B.latest }).then(() => null, (e) => e);
    const atFailure = linked();
    await new Promise((r) => setTimeout(r, 600));
    const later = linked();
    check('a failing checking worker ends the step with its error', !!failure, String(failure?.message));
    check(`no worker keeps staging files after the step has failed (${atFailure} at the failure, ${later} after)`, later === atFailure && later < SHARED.length, `${atFailure} -> ${later}`);
    rmSync(upd, { recursive: true, force: true });
}

// A connection that stops sending ends with a failure instead of hanging.
rmSync(join(appA, '.update'), { recursive: true, force: true });
behaviour.ranges = false;
behaviour.stall = true;
{
    // Only the whole-package download stalls (the stub's `stall`), so it is the
    // 400 ms idle limit that must end it: well inside 20 s, where the range
    // probe's own limit (120 s) or a small file's (30 s) cannot have.
    const t0 = Date.now();
    const ended = await throwsWith(() => stage({ latest: B.latest, idleMs: 400 }), /^network .*stopped responding/);
    const ms = Date.now() - t0;
    check('a stalled download ends as "stopped responding" instead of hanging', ended === true, String(ended));
    check(`…ended by the download's idle limit, not a longer one (${ms} ms)`, ms < 20_000, `${ms} ms`);
}
behaviour.stall = false;
behaviour.ranges = true;
for (const r of stalled) r.destroy();

// Refusals before any download.
// 1.4.1's manifest in 1.4.9's folder: the URL is right, what it says is not.
// Its signature travels with it and is good: a signed manifest is still only
// the release it names.
files.set(dl('1.4.9', 'manifest.json'), files.get(dl('1.4.1', 'manifest.json')));
files.set(dl('1.4.9', 'manifest.json.sig'), files.get(dl('1.4.1', 'manifest.json.sig')));
check('a manifest for another version is refused, signature and all', await throwsWith(() => stage({ latest: { ...B.latest, version: '1.4.9', tag: 'v1.4.9', manifestUrl: `${REPO}/releases/download/v1.4.9/manifest.json` } }), /^origin .*offered 1\.4\.9/) === true);
files.delete(dl('1.4.9', 'manifest.json'));
files.delete(dl('1.4.9', 'manifest.json.sig'));
check('a manifest URL in another release\'s folder is refused', await throwsWith(() => stage({ latest: { ...B.latest, version: '1.4.9', tag: 'v1.4.9', manifestUrl: B.latest.manifestUrl } }), /^manual /) === true);
served.requests.length = 0;
check('a "manifest" URL naming another file of the release is refused, nothing fetched',
    await throwsWith(() => stage({ latest: { ...B.latest, manifestUrl: `${REPO}/releases/download/v1.4.1/Terramentor-1.4.1-${PLATFORM}.zip` } }), /^manual /) === true
    && served.requests.length === 0);
check('a manifest URL outside this repository is refused',await throwsWith(() => stage({ latest: { ...B.latest, manifestUrl: 'https://evil.example/manifest.json' } }), /^manual /) === true);
// A manifest URL that starts right and normalises into another repository's
// release, where an honest-looking manifest and package wait: refused before
// anything is fetched.
{
    const elsewhere = '/other/repo/releases/download/v1.4.1/';
    const other = { ...B.manifest, assets: { [PLATFORM]: { ...B.manifest.assets[PLATFORM], url: `${REPO}/releases/download/v1.4.1/../../../../../other/repo/releases/download/v1.4.1/O.zip` } } };
    files.set(`${elsewhere}manifest.json`, Buffer.from(JSON.stringify(other)));
    files.set(`${elsewhere}O.zip`, B.zip);
    rmSync(join(appA, '.update'), { recursive: true, force: true });
    served.requests.length = 0;
    const got = await throwsWith(() => stage({ latest: { ...B.latest, manifestUrl: `${REPO}/releases/download/v1.4.1/../../../../../other/repo/releases/download/v1.4.1/manifest.json` } }), /^manual /);
    check('a manifest URL that normalises out of the release\'s folder is refused, nothing fetched', got === true && served.requests.length === 0,
        `${got}; fetched ${served.requests.map((r) => r.url).join(', ')}`);
    files.delete(`${elsewhere}manifest.json`);
    files.delete(`${elsewhere}O.zip`);
}
// The signature, at staging: checked before anything but the manifest and its
// signature is fetched, and nothing is staged for a release that fails it.
{
    const fresh = () => { rmSync(join(appA, '.update'), { recursive: true, force: true }); served.requests.length = 0; };
    const onlyManifest = () => served.requests.every((r) => /manifest\.json(\.sig)?$/.test(r.url));
    const nothingStaged = () => !existsSync(join(appA, '.update', 'ready.json'));

    fresh();
    putManifest('1.4.1', B.manifest, null);
    check('staging: an unsigned release is refused, nothing staged, no package fetched',
        await throwsWith(() => stage({ latest: B.latest }), /^origin .*not signed/) === true && nothingStaged() && onlyManifest(), served.requests.map((r) => r.url).join());
    fresh();
    putManifest('1.4.1', B.manifest, STRANGER_KEY);
    check('staging: a release signed by an unknown key is refused', await throwsWith(() => stage({ latest: B.latest }), /^origin .*signature/) === true && nothingStaged() && onlyManifest());
    fresh();
    files.set(dl('1.4.1', 'manifest.json.sig'), signWith(STABLE_KEY, Buffer.from(JSON.stringify({ ...B.manifest, version: '1.4.0' }))));
    check('staging: a signature of other bytes is refused', await throwsWith(() => stage({ latest: B.latest }), /^origin .*signature/) === true && nothingStaged());
    fresh();
    putManifest('1.4.1', { ...B.manifest, expires: LONG_AGO });
    check('staging: an expired release is refused and sent to the release page', await throwsWith(() => stage({ latest: B.latest }), /^manual .*expired/) === true && nothingStaged());
    fresh();
    putManifest('1.4.1', { ...B.manifest, expires: '2030-01-01T00:00:00.000Z' });
    check('staging: expiry is judged at the instant it is given, not the machine\'s clock', await throwsWith(() => stage({ latest: B.latest }), /^manual .*expired on 2030-01-01/) === true && nothingStaged());
    fresh();
    putManifest('1.4.1', B.manifest);
    check('staging: the app\'s own keys are the default, and they are not the gate\'s', await throwsWith(() => appUpdate.stageUpdate({ appRoot: appA, current: '1.4.0', platform: PLATFORM, fetchImpl: loopback, latest: B.latest }), /^origin .*signature/) === true);
    fresh();
    putManifest('1.4.1', { ...B.manifest, channel: 'nightly' }, NIGHTLY_KEY);
    check('staging: a stable install refuses a nightly release', await throwsWith(() => stage({ latest: B.latest }), /^origin .*nightly/) === true && nothingStaged());
    fresh();
    // A release with no manifest is not a connection problem: the panel
    // would say "check the internet connection" for `network`.
    const manifestBytes = files.get(dl('1.4.1', 'manifest.json'));
    files.delete(dl('1.4.1', 'manifest.json'));
    check('staging: a release whose manifest is missing (404) is sent to the release page, not blamed on the connection',
        await throwsWith(() => stage({ latest: B.latest }), /^manual .*no manifest/) === true && nothingStaged());
    files.set(dl('1.4.1', 'manifest.json'), manifestBytes);
    fresh();
    const sigDown = (url, init) => (/\.sig$/.test(String(url)) ? Promise.resolve(new Response('busy', { status: 503 })) : loopback(url, init));
    check('staging: GitHub failing on the signature is a network failure that names the signature',
        await throwsWith(() => stage({ latest: B.latest, fetchImpl: sigDown }), /^network GitHub answered 503 for the release's signature/) === true && nothingStaged());
    fresh();
    // An endless "signature": refused once it passes the cap, not read whole first.
    let pulled = 0;
    const endless = () => new ReadableStream({ pull(c) { pulled += 65536; c.enqueue(new Uint8Array(65536)); if (pulled >= 256 * 1024 * 1024) c.close(); } });
    const sigHuge = (url, init) => (/\.sig$/.test(String(url)) ? Promise.resolve(new Response(endless(), { status: 200 })) : loopback(url, init));
    const huge = await throwsWith(() => stage({ latest: B.latest, fetchImpl: sigHuge }), /^origin .*signature is implausibly large/);
    check('staging: an oversized signature is refused as it arrives, not buffered whole', huge === true && pulled < 8 * 1024 * 1024 && nothingStaged(), `${huge}; read ${pulled} bytes`);
    fresh();
    const nightlyStaged = await stage({ latest: { ...B.latest, channel: 'nightly' } }).then((r) => r.version, (e) => e.message);
    check('staging: a nightly install takes it', nightlyStaged === '1.4.1', nightlyStaged);
    fresh();
    putManifest('1.4.1', { ...B.manifest, channel: 'stable' }, NIGHTLY_KEY);
    check('staging: a "stable" release signed with the nightly key is refused, even on a nightly install', await throwsWith(() => stage({ latest: { ...B.latest, channel: 'nightly' } }), /^origin .*another channel/) === true && nothingStaged());
    fresh();
    const bytes = putManifest('1.4.1', B.manifest);
    await stage({ latest: B.latest });
    check('staging keeps the signed manifest and its signature, byte for byte, for the updater to check again',
        existsSync(join(appA, '.update', 'manifest.json')) && readFileSync(join(appA, '.update', 'manifest.json')).equals(bytes)
        && readFileSync(join(appA, '.update', 'manifest.json.sig')).equals(files.get(dl('1.4.1', 'manifest.json.sig'))));
    fresh();
}
check('an older version is refused', await throwsWith(() => stage({ latest: B.latest, current: '1.5.0' }), /no newer version/) === true);
check('not enough disk space is refused before downloading', await throwsWith(() => stage({ latest: B.latest, freeBytes: () => 10, fetchImpl: probeRefusing }), /^space /) === true);

// "Stop download": back to available, not a failure, and nothing reported.
{
    rmSync(join(appA, '.update'), { recursive: true, force: true });
    // A server that never answers; like real fetch, an already-aborted signal rejects at once.
    const hanging = (url, init) => new Promise((_, reject) => {
        if (init.signal.aborted) return reject(init.signal.reason);
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
    });
    appUpdate.startDownload({ latest: B.latest, appRoot: appA, current: '1.4.0', fetchImpl: hanging, log: {} });
    const during = appUpdate.installState({ appRoot: appA, current: '1.4.0' }).phase;
    const stopped = appUpdate.cancelDownload();
    await new Promise((r) => setTimeout(r, 50));
    const after = appUpdate.installState({ appRoot: appA, current: '1.4.0' });
    check('stop download: a running download stops and the button is back to "available"', during === 'downloading' && stopped && after.phase === 'idle' && after.error === null, JSON.stringify({ during, stopped, phase: after.phase }));
}

check('a checkout cannot install', appUpdate.installSupport({ appRoot: repoRoot, deployment: 'desktop', hasInstaller: true }).reason === 'checkout');
check('docker cannot install', appUpdate.installSupport({ appRoot: appA, deployment: 'docker', hasInstaller: true }).reason === 'docker');
check('a copy not started by the launcher cannot install', appUpdate.installSupport({ appRoot: appA, deployment: 'desktop', hasInstaller: false }).reason === 'no-launcher');
check('a packaged copy with a file list can install', appUpdate.installSupport({ appRoot: appA, deployment: 'desktop', hasInstaller: true }).supported === true);

// =============================================================================================
console.log('\n2c. a macOS package: the app inside Terramentor.app');
// The zip holds README.txt and Terramentor.app; the app folder is
// Terramentor.app/Contents/Resources/app, and that folder is what an installed
// copy updates. Info.plist and the bundle's executable sit outside it and are
// never staged or replaced.
const MAC_ROOT = 'Terramentor.app/Contents/Resources/app';
const macBundle = join(scratch, 'mac', 'Applications', 'Terramentor.app');
const macApp = join(macBundle, ...MAC_ROOT.split('/').slice(1));
const macSrc = join(scratch, 'mac-src-1.5.0');
let M;
{
    const dressBundle = (bundle, version) => {
        writeFileSync(join(bundle, 'Contents', 'Info.plist'), `<plist>${version}</plist>`);
        mkdirSync(join(bundle, 'Contents', 'MacOS'), { recursive: true });
        writeFileSync(join(bundle, 'Contents', 'MacOS', 'Terramentor'), `#!/bin/bash\n# ${version}\n`);
    };
    makeApp(macApp, '1.4.0');
    dressBundle(macBundle, '1.4.0');
    makeApp(join(macSrc, ...MAC_ROOT.split('/')), '1.5.0', { changed: 'two' });
    dressBundle(join(macSrc, 'Terramentor.app'), '1.5.0');
    writeFileSync(join(macSrc, 'README.txt'), 'Drag Terramentor into Applications.');
    M = await publish('1.5.0', macSrc, { bundle: MAC_ROOT });
    const wantList = () => core.parseFileList(readFileSync(join(macSrc, ...MAC_ROOT.split('/'), 'files.json'), 'utf8'));
    const macNext = join(macApp, '.update', 'next');
    const stageMac = (latest) => appUpdate.stageUpdate({ appRoot: macApp, current: '1.4.0', platform: PLATFORM, fetchImpl: loopback, releaseKeys: GATE_KEYS, now: STAGE_NOW, latest });
    const outsideStaged = () => ['README.txt', 'Terramentor.app', 'Contents', 'Info.plist', 'MacOS'].filter((f) => existsSync(join(macNext, f)));

    served.bytes = 0;
    const delta = await stageMac(M.latest);
    check('bundle, delta: staged', delta.mode === 'delta', JSON.stringify(delta));
    check('bundle, delta: the staged tree is the app folder from inside the bundle, file for file', await core.verifyTree(macNext, wantList()) === null);
    check('bundle, delta: nothing from outside the app folder is staged', outsideStaged().length === 0, outsideStaged().join());
    check(`bundle, delta: only what changed was fetched (${served.bytes} of ${M.zip.length} bytes)`, served.bytes < M.zip.length / 3, `${served.bytes}`);
    check('bundle, delta: the installed copy was not touched', JSON.parse(readFileSync(join(macApp, 'package.json'), 'utf8')).version === '1.4.0');

    rmSync(join(macApp, '.update'), { recursive: true, force: true });
    behaviour.ranges = false;
    try {
        const full = await stageMac(M.latest);
        check('bundle, whole zip: staged', full.mode === 'full', JSON.stringify(full));
        check('bundle, whole zip: the staged tree is the app folder, file for file', await core.verifyTree(macNext, wantList()) === null);
        check('bundle, whole zip: nothing from outside the app folder is staged', outsideStaged().length === 0, outsideStaged().join());
    } finally {
        behaviour.ranges = true;
    }

    // A copy laid out one way is never updated from a package laid out the other.
    rmSync(join(appA, '.update'), { recursive: true, force: true });
    check('a flat copy offered a bundle package: sent to the download page',
        await throwsWith(() => stage({ latest: M.latest }), /^manual .*packaged differently/) === true);
    check('…and nothing was staged', !existsSync(join(appA, '.update', 'ready.json')));
    rmSync(join(macApp, '.update'), { recursive: true, force: true });
    check('a bundle copy offered a flat package: sent to the download page',
        await throwsWith(() => stageMac(B.latest), /^manual .*packaged differently/) === true);

    // A package holding an app file its signed list does not name is refused
    // by both paths, not quietly trimmed to the list by the delta one.
    const macSrcExtra = join(scratch, 'mac-src-1.5.1');
    makeApp(join(macSrcExtra, ...MAC_ROOT.split('/')), '1.5.1', { changed: 'three' });
    dressBundle(join(macSrcExtra, 'Terramentor.app'), '1.5.1');
    writeFileSync(join(macSrcExtra, ...MAC_ROOT.split('/'), 'unlisted.js'), 'export {};');
    const X = await publish('1.5.1', macSrcExtra, { bundle: MAC_ROOT });
    rmSync(join(macApp, '.update'), { recursive: true, force: true });
    check('bundle, delta: an app file missing from the list is refused',
        await throwsWith(() => stageMac(X.latest), /^hash unlisted\.js is in the package but not in its file list/) === true);
    rmSync(join(macApp, '.update'), { recursive: true, force: true });
    behaviour.ranges = false;
    try {
        check('bundle, whole zip: the same file is refused',
            await throwsWith(() => stageMac(X.latest), /^hash unlisted\.js is in the package but not in its file list/) === true);
    } finally {
        behaviour.ranges = true;
    }
    check('…and nothing was staged', !existsSync(join(macApp, '.update', 'ready.json')));

    // Installing: the permissions answer inside a bundle, never a test write.
    const mac = (appRoot, writable) => appUpdate.installSupport({ appRoot, deployment: 'desktop', hasInstaller: true, platform: 'darwin', writable });
    rmSync(join(macApp, '.update'), { recursive: true, force: true });
    let probed = 0;
    check('a bundle in Applications can install', mac(macApp, () => { probed++; return true; }).supported === true);
    check('…asked by permission, once, with no test file written', probed === 1 && !existsSync(join(macApp, '.update')), `${probed}`);
    check('a bundle in a folder this account cannot write: read-only', mac(macApp, () => false).reason === 'read-only');
    const translocated = join(scratch, 'private', 'var', 'folders', 'xy', 'T', 'AppTranslocation', '0F1E2D3C', 'd', 'Terramentor.app', ...MAC_ROOT.split('/').slice(1));
    makeApp(translocated, '1.4.0');
    check('a translocated bundle: says so, and is never probed', mac(translocated, () => { throw new Error('probed'); }).reason === 'translocated');
}

// =============================================================================================
console.log('\n3. desktop/updater.js: swap, start, roll back');
// The portable library and the pointer must survive every swap untouched.
mkdirSync(join(appA, 'data'), { recursive: true });
writeFileSync(join(appA, 'data', 'terramentor.db'), 'the library');
writeFileSync(join(appA, 'library-location.txt'), 'D:/elsewhere');

// A port the system hands out as free, not one from a fixed range: other suites
// run beside this one, and their servers must not answer the updater's probe.
const port = await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const free = probe.address().port; probe.close(() => resolve(free)); });
});
const pidFile = join(scratch, 'app.pid');
// The library's instance key, where the launcher would name it in the plan.
const keyFile = join(scratch, 'instance.key');
writeFileSync(keyFile, `${randomBytes(32).toString('hex')}\n`);
// `channels`: what the launcher writes for the channel the copy follows when
// Restart is pressed (absent: a plan that names none).
function runUpdater({ proofless = false, timeoutMs = 15_000, channels, app = appA } = {}) {
    // The runner layout the launcher builds (desktop/launcher.js startUpdater).
    const runner = join(app, '.update', 'runner');
    rmSync(runner, { recursive: true, force: true });
    mkdirSync(join(runner, 'desktop'), { recursive: true });
    mkdirSync(join(runner, 'server'), { recursive: true });
    cpSync(join(app, 'desktop', 'updater.js'), join(runner, 'desktop', 'updater.js'));
    cpSync(join(app, 'desktop', 'updateCore.js'), join(runner, 'desktop', 'updateCore.js'));
    for (const f of ['server/version.js', 'server/versionOrder.js', 'desktop/recover.js']) cpSync(join(app, f), join(runner, f));
    if (existsSync(join(app, 'server', 'instanceKey.js'))) cpSync(join(app, 'server', 'instanceKey.js'), join(runner, 'server', 'instanceKey.js'));
    writeFileSync(join(runner, 'package.json'), '{"type":"module"}');
    // `proofless` starts the app without the key: it answers with the right
    // library id and no proof, which is what anything else on the port can do.
    const appArgs = [join(app, 'app.js'), String(port), pidFile, ...(proofless ? [] : [keyFile])];
    const plan = {
        appRoot: app, waitPids: [], ports: [port], libraryId: 'gate-library', timeoutMs,
        relaunch: { target: process.execPath, args: appArgs },
        instanceKeyFile: keyFile,
        startLockFile: join(scratch, 'start.lock'),
        logFile: join(scratch, 'updater.log'),
        ...(channels !== undefined ? { channels } : {}),
    };
    writeFileSync(join(runner, 'plan.json'), JSON.stringify(plan));
    const r = spawnSync(process.execPath, [join(runner, 'desktop', 'updater.js'), join(runner, 'plan.json')], { cwd: runner, encoding: 'utf8', timeout: 60_000 });
    return { ...r, result: JSON.parse(readFileSync(join(app, '.update', 'result.json'), 'utf8')) };
}
/** Stop the fake app the updater started. After a refused update the updater
 *  starts the old version without waiting for it, so wait for its pid first. */
const killApp = async () => {
    // The app creates the file before it writes its pid, so a busy machine can
    // show it empty: that reads as pid 0, and killing pid 0 ends this process
    // (Windows) or its whole process group. Wait for a real pid.
    let pid = 0;
    for (let i = 0; i < 50; i++) {
        try { pid = Number(readFileSync(pidFile, 'utf8')); } catch { pid = 0; }
        if (Number.isInteger(pid) && pid > 0) break;
        await new Promise((r) => setTimeout(r, 100));
    }
    if (Number.isInteger(pid) && pid > 0) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    rmSync(pidFile, { force: true });
};
const installedVersion = (app = appA) => JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version;

// 3a. A good update (1.4.1 is staged from section 2).
await stage({ latest: B.latest });
// What the update before this one left: set aside by the swap, removed once 1.4.1 answers.
mkdirSync(join(appA, '.update', 'previous', 'runtime'), { recursive: true });
writeFileSync(join(appA, '.update', 'previous', 'runtime', 'older.txt'), 'the version before the last');
let run = runUpdater();
check('swap: the updater installed 1.4.1 and it answered', run.result.ok === true && installedVersion() === '1.4.1', run.stdout + run.stderr);
// This plan names no channels (as a hand-written one would): either is taken, and the log says so.
check('a plan that names no channels takes either, and the log says so', /the plan names no channels; taking releases of either/.test(run.stdout));
check('swap: the old version is kept for rollback', JSON.parse(readFileSync(join(appA, '.update', 'previous', 'package.json'), 'utf8')).version === '1.4.0');
check('swap: the old file list goes with it, the new one takes its place', JSON.parse(readFileSync(join(appA, '.update', 'previous', 'files.json'), 'utf8')).version === '1.4.0'
    && JSON.parse(readFileSync(join(appA, 'files.json'), 'utf8')).version === '1.4.1');
check('swap: the portable library and the pointer were not moved', readFileSync(join(appA, 'data', 'terramentor.db'), 'utf8') === 'the library' && existsSync(join(appA, 'library-location.txt')));
check('swap: the staging area and the journal are cleaned up', !existsSync(join(appA, '.update', 'next')) && !existsSync(join(appA, '.update', 'swap.json')) && !existsSync(join(appA, '.update', 'ready.json')));
check('swap: the copy from the update before is gone once the new version answered, and only it',
    !readdirSync(join(appA, '.update')).some((n) => n.startsWith('previous.old-')) && !existsSync(join(appA, '.update', 'previous', 'runtime', 'older.txt')), readdirSync(join(appA, '.update')).join());
await killApp();

// 3a-mac. The same swap inside a macOS bundle: the app folder is replaced, the
// bundle around it (Info.plist, the executable) is left as it was.
{
    await appUpdate.stageUpdate({ appRoot: macApp, current: '1.4.0', platform: PLATFORM, latest: M.latest, fetchImpl: loopback, releaseKeys: GATE_KEYS, now: STAGE_NOW });
    const macRun = runUpdater({ app: macApp });
    check('bundle swap: the updater installed 1.5.0 inside the bundle and it answered', macRun.result.ok === true && installedVersion(macApp) === '1.5.0', macRun.stdout + macRun.stderr);
    check('bundle swap: the new file list is the bundle\'s', JSON.parse(readFileSync(join(macApp, 'files.json'), 'utf8')).version === '1.5.0');
    check('bundle swap: Info.plist and the executable are the installed bundle\'s own',
        readFileSync(join(macBundle, 'Contents', 'Info.plist'), 'utf8') === '<plist>1.4.0</plist>'
        && readFileSync(join(macBundle, 'Contents', 'MacOS', 'Terramentor'), 'utf8').includes('# 1.4.0'));
    check('bundle swap: nothing from outside the package\'s app folder arrived', !existsSync(join(macApp, 'README.txt')) && !existsSync(join(macApp, 'Terramentor.app')));
    await killApp();
}

// 3b. 1.4.2 dies on start: rolled back to 1.4.1, which is started again.
const C = await publish('1.4.2', srcC);
await appUpdate.stageUpdate({ appRoot: appA, current: '1.4.1', platform: PLATFORM, latest: C.latest, fetchImpl: loopback, releaseKeys: GATE_KEYS, now: STAGE_NOW });
run = runUpdater();
check('failed start: rolled back to 1.4.1', run.result.ok === false && run.result.step === 'start' && run.result.failed === '1.4.2' && installedVersion() === '1.4.1', JSON.stringify(run.result));
check('failed start: ended on the version\'s own report, which the note carries', /stopped while starting/.test(run.result.reason) && run.result.said === 'The server failed to start.', JSON.stringify(run.result));
check('failed start: 1.4.1 is running again', (run.stdout || '').includes('1.4.1 is running again'), run.stdout);
check('failed start: the library was not moved', readFileSync(join(appA, 'data', 'terramentor.db'), 'utf8') === 'the library');
check('failed start: the restored copy keeps its own file list, so it can still update itself', existsSync(join(appA, 'files.json'))
    && JSON.parse(readFileSync(join(appA, 'files.json'), 'utf8')).version === '1.4.1'
    && appUpdate.installSupport({ appRoot: appA, deployment: 'desktop', hasInstaller: true }).supported === true);
check('failed start: no update is offered as ready any more', !existsSync(join(appA, '.update', 'ready.json')));
await killApp();

// 3c. A staged file altered after the download: refused before anything moves.
await appUpdate.stageUpdate({ appRoot: appA, current: '1.4.1', platform: PLATFORM, latest: C.latest, fetchImpl: loopback, releaseKeys: GATE_KEYS, now: STAGE_NOW });
writeFileSync(join(appA, '.update', 'next', 'dist', 'index.html'), 'tampered');
run = runUpdater();
check('tampered staging: refused at verify, nothing changed', run.result.ok === false && run.result.step === 'verify' && installedVersion() === '1.4.1', JSON.stringify(run.result));
check('tampered staging: the staging area is thrown away', !existsSync(join(appA, '.update', 'next')));
await killApp();

// 3d. Power lost at any moment of a swap: the next start of the app, by the
// file a person opens, is the old version, whole. That file is run for real
// (desktop/wrappers/), and the cut is a process that ends at the n-th rename.
{
    const wrapper = process.platform === 'win32' ? 'Terramentor.cmd' : 'terramentor.sh';
    const runtime = process.platform === 'win32' ? 'node.exe' : 'node';
    const wrapperText = readFileSync(join(repoRoot, 'desktop', 'wrappers', wrapper), 'utf8').replace(/\r?\n/g, process.platform === 'win32' ? '\r\n' : '\n');
    const app = join(scratch, 'power'), upd = join(app, '.update'), ownNode = join(scratch, runtime);
    cpSync(process.execPath, ownNode);
    const version = (dir, v) => {
        for (const [f, text] of Object.entries({ 'Terramentor.exe': v, [wrapper]: `${wrapperText}${process.platform === 'win32' ? 'rem' : '#'} ${v}`, 'desktop/launcher.js': `console.log('started ${v}');`,
            'package.json': JSON.stringify({ version: v, type: 'module' }), 'dist/index.html': v, 'server/index.js': v, [`only-${v}/x`]: v })) {
            mkdirSync(dirname(join(dir, f)), { recursive: true });
            writeFileSync(join(dir, f), text);
        }
        chmodSync(join(dir, wrapper), 0o755);
        link(dir);
    };
    const link = (dir) => { mkdirSync(join(dir, 'runtime')); linkSync(ownNode, join(dir, 'runtime', runtime)); };
    const tree = (dir) => readdirSync(dir, { recursive: true }).map(String).filter((f) => !f.startsWith('.update')).sort()
        .map((f) => `${f}:${statSync(join(dir, f)).isFile() && !f.endsWith(runtime) ? readFileSync(join(dir, f), 'utf8') : ''}`).join('|');
    const names = ['Terramentor.cmd', 'Terramentor.exe', 'desktop', 'dist', 'only-6.0.0', 'package.json', 'runtime', 'server', 'terramentor.sh'];
    const go = { appRoot: app, nextDir: join(upd, 'next'), previousDir: join(upd, 'previous'), names, journalFile: join(upd, 'swap.json') };
    const fresh = () => {
        rmSync(app, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
        version(app, '6.0.0');
        version(join(upd, 'next'), '6.0.1');
        return [tree(app), tree(join(upd, 'next'))].join();
    };
    /** The swap from 6.0.0 to 6.0.1, ended at rename `cut`. The journal is then what `after` makes of it. */
    const cutAt = (cut, after = () => {}) => {
        fresh();
        for (const f of ['desktop/updateCore.js', 'desktop/recover.js']) { mkdirSync(join(upd, 'runner', 'desktop'), { recursive: true }); cpSync(join(repoRoot, f), join(upd, 'runner', f)); }
        link(join(upd, 'runner'));
        writeFileSync(join(upd, 'runner', 'package.json'), '{"type":"module"}');
        const before = tree(app);
        const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { renameSync, writeFileSync } from 'node:fs';
            const core = await import(${JSON.stringify(pathToFileURL(join(repoRoot, 'desktop', 'updateCore.js')).href)});
            writeFileSync(${JSON.stringify(join(upd, 'updater.pid'))}, process.pid + ' ' + Date.now());
            let n = 0;
            await core.swapIn({ ...${JSON.stringify(go)}, rename: (a, b) => { if (n++ === ${cut}) process.exit(9); renameSync(a, b); } });`], { encoding: 'utf8' });
        after(join(upd, 'swap.json'));
        return { before, finished: r.status === 0, err: r.stderr };
    };
    const startIt = () => {
        const w = join(app, wrapper);
        const r = process.platform === 'win32' ? spawnSync('cmd.exe', ['/d', '/c', w], { encoding: 'utf8' }) : spawnSync(w, [], { encoding: 'utf8' });
        return `${r.stdout ?? ''}${r.stderr ?? ''}${r.error?.message ?? ''}`.trim().slice(0, 300);
    };
    const bad = [];
    let cuts = 0;
    for (let done = false; !done; cuts++) {
        const c = cutAt(cuts), said = startIt(), result = core.readJson(join(upd, 'result.json'));
        done = c.finished || cuts > 40;
        if (!said.includes('started 6.0.0') || tree(app) !== c.before || existsSync(join(upd, 'swap.json')) || existsSync(join(upd, 'updater.pid'))
            || result?.step !== 'start' || result.failed !== '6.0.1' || !existsSync(join(upd, 'next', 'dist', 'index.html'))) bad.push(`${cuts}: ${said || c.err}`);
    }
    check('power lost at any rename of a swap, or right after it: the next start is the old version, whole', cuts > 10 && bad.length === 0, `${cuts} cuts; ${bad.join(' / ').slice(0, 900)}`);
    // Updaters before this one wrote the journal without waiting for the disk: it may be there and empty.
    const torn = cutAt(8, (jf) => writeFileSync(jf, ''));
    check('...also when the cut left the journal empty', startIt().includes('started 6.0.0') && tree(app) === torn.before);
    // While the updater is at work, a start leaves the files to it.
    cutAt(5);
    writeFileSync(join(upd, 'updater.pid'), `${process.pid} ${Date.now()}`);
    const moving = tree(app);
    check('...and a start while the updater is at work leaves the files and the window to it', startIt() === '' && tree(app) === moving && existsSync(join(upd, 'swap.json')));
    check('an updater that wrote its mark before the computer started is not at work', core.updaterRunning(upd) === true
        && core.updaterRunning(upd, Date.now(), Date.now() + 60_000) === false);
    // The new version had answered; only the cleaning up was cut off.
    cutAt(99);
    writeFileSync(join(upd, 'result.json'), JSON.stringify({ ok: true, to: '6.0.1', at: new Date().toISOString() }));
    check('an update that had already worked is kept', startIt().includes('started 6.0.1') && !existsSync(join(upd, 'swap.json')));
    // The undo cut short as well, and the app's folder then under another name
    // (a drive with another letter): what a person opens is there all the time,
    // and the next start ends the undo. `old`: the journal of 2.0.1 and before.
    const jf = go.journalFile, elsewhere = join(scratch, 'power-moved');
    for (const old of [false, true]) {
        const wrong = [];
        let cut = 0;
        for (let whole = false; !whole && cut < 40; cut++) {
            const before = fresh(), { moves } = await core.swapIn(go);
            if (old) writeFileSync(jf, JSON.stringify({ moves: moves.map(({ from, to }) => ({ from, to })) }));
            let n = 0;
            whole = await core.recoverSwap(upd, { rename: (a, b) => { if (n++ === cut) throw new Error('cut'); renameSync(a, b); } }).then(() => true, () => false);
            const startable = ['Terramentor.exe', wrapper].every((f) => existsSync(join(app, f)));
            renameSync(app, elsewhere);
            await core.recoverSwap(join(elsewhere, '.update'));
            const after = [tree(elsewhere), tree(join(elsewhere, '.update', 'next'))].join();
            if (!startable || after !== before || existsSync(join(elsewhere, '.update', 'swap.json')) || core.readJson(join(elsewhere, '.update', 'result.json'))?.failed !== '6.0.1') wrong.push(`${cut}${startable ? '' : ' nothing to open'}`);
            rmSync(elsewhere, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
        }
        check(`power lost at any rename of an undo${old ? ', from an older journal' : ''}: the app can be opened, and is then the old version, whole`, cut > 10 && wrong.length === 0, `${cut} cuts; wrong: ${wrong.join(', ')}`);
    }
    fresh();
    await core.swapIn(go);
    mkdirSync(join(upd, 'result.json'));
    check('the journal stays until the note about the undo is written', await core.recoverSwap(upd).then(() => false, () => existsSync(jf)));
    rmSync(join(upd, 'result.json'), { recursive: true });
    await core.recoverSwap(upd);
    check('the note allows the old version a changed library, and is over once that newer version runs', core.wentBackFrom?.(upd, '6.0.0') === '6.0.1'
        && core.wentBackFrom(upd, '6.0.1') === null && core.wentBackFrom(upd, '6.0.0') === null);
    // The fourth rename fails with an error no retry can help: the swap undoes itself at once.
    const before = fresh();
    let calls = 0;
    const result = await throwsWith(() => core.swapIn({ ...go, rename: (a, b) => { if (++calls === 4) throw Object.assign(new Error('busy'), { code: 'EIO' }); renameSync(a, b); } }), /busy/);
    check('a locked file mid-swap: the swap is undone and the old version stands, whole', result === true
        && [tree(app), tree(go.nextDir)].join() === before && readdirSync(go.previousDir).length === 0);
}

// 3e1. A program of the app still runs: Windows does not write over it, but it can be renamed away.
{
    const [app, next] = ['held', 'held-next'].map((d) => join(scratch, d));
    for (const [dir, v] of [[app, 'old'], [next, 'new']]) { mkdirSync(dir); writeFileSync(join(dir, 'Terramentor.exe'), v); }
    const overRunning = (a, b) => { if (b === join(app, 'Terramentor.exe') && existsSync(b)) throw Object.assign(new Error('in use'), { code: 'EPERM' }); renameSync(a, b); };
    const text = (...p) => readFileSync(join(...p), 'utf8');
    const journal = await core.swapIn({ appRoot: app, nextDir: next, previousDir: join(scratch, 'held-prev'), names: ['Terramentor.exe'], journalFile: join(scratch, 'held.json'), rename: overRunning });
    const now = text(app, 'Terramentor.exe');
    await core.undoSwap({ journal, rename: overRunning });
    check('an entry point that still runs is replaced, and put back', [now, text(app, 'Terramentor.exe'), text(next, 'Terramentor.exe')].join() === 'new,old,new');
}

// 3e2. A start that came while the files were moving steps aside. Such a start
// read some modules from the old version and some from the new: it served the
// old server's rules to the new window, which was refused ("Cross-origin
// request refused") and reloaded without end. The journal says when the swap
// ended; a start before that moment leaves the start to the updater.
{
    const upd = join(scratch, 'midswap', '.update');
    rmSync(join(scratch, 'midswap'), { recursive: true, force: true });
    mkdirSync(join(upd, 'next'), { recursive: true });
    const jf = join(upd, 'swap.json');
    const alive = () => true;
    const asks = (journal, startedAt, updaterAlive = alive) => {
        if (journal === null) rmSync(jf, { force: true }); else writeFileSync(jf, JSON.stringify(journal));
        return core.startsMidSwap({ updateDir: upd, startedAt, updaterAlive });
    };
    const ended = 1_000_000;
    check('a start with no swap under way goes ahead', asks(null, 5) === false);
    check('a start before the swap ended steps aside', asks({ moves: [], swappedAt: ended }, ended - 1) === true);
    check('...and one from the moment it ended goes ahead (the updater\'s own start)', asks({ moves: [], swappedAt: ended }, ended) === false);
    check('a journal with no updater left is a swap cut short, not one under way', asks({ moves: [], swappedAt: ended }, ended - 1, () => false) === false);
    // A journal from an updater that does not mark the end: judged from the files.
    const made = join(scratch, 'midswap', 'made');
    writeFileSync(made, 'x');
    const missing = join(scratch, 'midswap', 'not-yet');
    check('an unmarked swap with a recorded move not yet made is under way', asks({ moves: [{ from: 'a', to: made }, { from: 'b', to: missing }] }, 5) === true);
    writeFileSync(join(upd, 'next', 'server'), 'still to move');
    check('an unmarked swap with files left to move is under way', asks({ moves: [{ from: 'a', to: made }] }, 5) === true);
    rmSync(join(upd, 'next', 'server'));
    check('an unmarked swap with every move made and nothing left is over', asks({ moves: [{ from: 'a', to: made }] }, 5) === false);
    // The mark itself: swapIn writes it into the journal once the last rename is made.
    const app = join(scratch, 'marked');
    makeApp(app, '5.0.0');
    const next = join(scratch, 'marked-next');
    makeApp(next, '5.0.1');
    const names = core.appTopLevel(core.parseFileList(readFileSync(join(app, 'files.json'), 'utf8')));
    const markJf = join(scratch, 'marked.json');
    const seen = [];
    const SWAPPED = 1_700_000_000_000;
    // The update before this one left its copy in `previous`. Deleting a whole
    // app there took 0.6-0.7 s of the restart; it is renamed aside instead,
    // and removed once the new version answers.
    const olderPrev = join(scratch, 'marked-prev');
    mkdirSync(join(olderPrev, 'runtime'), { recursive: true });
    writeFileSync(join(olderPrev, 'runtime', 'older.txt'), 'the version before the last');
    const journal = await core.swapIn({ appRoot: app, nextDir: next, previousDir: olderPrev, names, journalFile: markJf, now: () => SWAPPED,
        rename: (a, b) => { seen.push(JSON.parse(readFileSync(markJf, 'utf8')).swappedAt); renameSync(a, b); } });
    const after = JSON.parse(readFileSync(markJf, 'utf8'));
    check('the journal names no end while files are moving, and the end once the last one moved',
        seen.length === after.moves.length && seen.every((s) => s === undefined) && after.swappedAt === SWAPPED, JSON.stringify({ seen, swappedAt: after.swappedAt }));
    const asideDir = `${olderPrev}.old-${SWAPPED}`;
    check('the swap sets the copy before the last update aside instead of deleting it',
        existsSync(join(asideDir, 'runtime', 'older.txt')) && existsSync(join(olderPrev, 'package.json')) && !existsSync(join(olderPrev, 'runtime', 'older.txt')));
    // sweepAside reads the folder `previous` lives in: here a folder of its
    // own, holding this test's aside and two names it must leave alone.
    const sweepRoot = join(scratch, 'sweep');
    mkdirSync(sweepRoot, { recursive: true });
    renameSync(asideDir, join(sweepRoot, `previous.old-${SWAPPED}`));
    mkdirSync(join(sweepRoot, 'previous.older'), { recursive: true });
    mkdirSync(join(sweepRoot, 'previous'), { recursive: true });
    await core.sweepAside(sweepRoot);
    check('…and sweepAside removes it, and nothing else', readdirSync(sweepRoot).sort().join() === 'previous,previous.older', readdirSync(sweepRoot).join());
    // A swap done but its journal's last write lost (a disk error, a lock): the
    // files are the new version's and stay so; the journal is judged from them.
    const app3 = join(scratch, 'marked3');
    makeApp(app3, '5.0.0');
    const next3 = join(scratch, 'marked3-next');
    makeApp(next3, '5.0.1');
    const jf3 = join(scratch, 'marked3.json');
    let swapErr = null;
    try {
        await core.swapIn({ appRoot: app3, nextDir: next3, previousDir: join(scratch, 'marked3-prev'), names, journalFile: jf3,
            rename: (a, b) => {
                renameSync(a, b);
                // After the last move, the journal's place turns into a folder: its next write fails.
                if (readdirSync(next3).filter((n) => !core.NEVER_MOVED.has(n)).length === 0) { rmSync(jf3, { force: true }); mkdirSync(jf3); }
            } });
    } catch (e) { swapErr = e; }
    check('a swap whose closing journal write fails still ends with the new version in place',
        swapErr === null && installedVersion(app3) === '5.0.1', String(swapErr));
    rmSync(jf3, { recursive: true, force: true });
    // A rollback moves files again: the mark goes before the first move back.
    // Seeded with the mark, whatever swapIn wrote, so the check reads undoSwap alone.
    writeFileSync(markJf, JSON.stringify({ ...journal, swappedAt: SWAPPED }));
    const during = [];
    await core.undoSwap({ journal: { ...journal, swappedAt: SWAPPED }, journalFile: markJf, rename: (a, b) => {
        during.push(JSON.parse(readFileSync(markJf, 'utf8')).swappedAt);
        renameSync(a, b);
    } });
    check('a rollback drops the end mark before it moves anything back', during.length > 0 && during.every((s) => s === undefined), JSON.stringify(during));
    // The mark is only a hint: a journal that cannot be rewritten does not stop
    // the undo. Seeded with the mark, so the rewrite is tried and fails; it
    // fails when undoSwap lets that write's error through.
    const app2 = join(scratch, 'marked2');
    makeApp(app2, '5.0.0');
    const next2 = join(scratch, 'marked2-next');
    makeApp(next2, '5.0.1');
    const journal2 = await core.swapIn({ appRoot: app2, nextDir: next2, previousDir: join(scratch, 'marked2-prev'), names, journalFile: join(scratch, 'marked2.json') });
    let undoErr = null;
    try {
        await core.undoSwap({ journal: { ...journal2, swappedAt: SWAPPED }, journalFile: join(scratch, 'no-such-folder', 'marked2.json') });
    } catch (e) { undoErr = e; }
    check('a rollback whose journal cannot be rewritten still puts every file back',
        undoErr === null && installedVersion(app2) === '5.0.0', String(undoErr));
    // ...and a start during that rollback, the mark still in the journal, sees the files moving.
    const movedBack = join(scratch, 'midswap', 'moved-back');
    check('a marked journal with a move undone is a swap under way, whatever the clocks say',
        asks({ moves: [{ from: 'a', to: made }, { from: 'b', to: movedBack }], swappedAt: ended }, ended + 1) === true);
    // A journal caught mid-rewrite (the updater writes it before each move) cannot be read.
    writeFileSync(jf, '{"moves":[{"from":');
    check('an unreadable journal while the updater is at work: the start steps aside',
        core.startsMidSwap({ updateDir: upd, startedAt: ended + 1, updaterAlive: alive }) === true);
    check('...and with no updater left, the start goes ahead (the launcher undoes what is left)',
        core.startsMidSwap({ updateDir: upd, startedAt: ended + 1, updaterAlive: () => false }) === false);
    rmSync(jf, { force: true });
    check('the updater\'s own start goes ahead whatever the clocks say',
        asks({ moves: [], swappedAt: ended }, 0) === true
        && core.startsMidSwap({ updateDir: upd, startedAt: 0, updaterAlive: alive, env: { TERRAMENTOR_UPDATER_START: '1' } }) === false);
    const launcher = readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8');
    const main = launcher.slice(launcher.indexOf('// --- main'));
    check('the launcher asks before it looks for a running copy, and leaves without starting one',
        main.indexOf('startedMidSwap()') > 0 && main.indexOf('startedMidSwap()') < main.indexOf('settleStart(')
        && /startedMidSwap\(\)\) \{[^}]*process\.exit\(0\)/.test(main));
    // build.json, which `packaged` reads, is among the first names a swap moves.
    check('...whether or not build.json is in place at that moment: neither swap check waits on `packaged`',
        /\(async \(\) => \{(?:\s*\/\/[^\n]*)*\s*await finishInterruptedSwap\(\);\s*if \(await startedMidSwap\(\)\) \{/.test(main));
}

// 3f. A staged version that is not newer than the installed one is refused
// by the updater itself, whatever the server staged.
{
    const older = join(appA, '.update', 'next');
    rmSync(join(appA, '.update'), { recursive: true, force: true });
    makeApp(older, '1.3.0');
    const list = readFileSync(join(older, 'files.json'));
    const listRef = { path: 'files.json', size: list.length, sha256: sha(list) };
    writeFileSync(join(appA, '.update', 'ready.json'), JSON.stringify({ schema: 1, version: '1.3.0', files: listRef }));
    // A real, signed 1.3.0: what is refused is its age, not its signature.
    const name = `Terramentor-1.3.0-${PLATFORM}.zip`;
    const signed = Buffer.from(JSON.stringify({ schema: 1, app: 'Terramentor', channel: 'stable', version: '1.3.0', tag: 'v1.3.0', expires: FAR_FUTURE,
        assets: { [PLATFORM]: { name, url: `${REPO}/releases/download/v1.3.0/${name}`, size: 1, sha256: h, files: listRef } } }));
    writeFileSync(join(appA, '.update', 'manifest.json'), signed);
    writeFileSync(join(appA, '.update', 'manifest.json.sig'), signWith(STABLE_KEY, signed));
    const r = runUpdater();
    check('an older staged version: refused at verify, nothing changed', r.result.ok === false && r.result.step === 'verify' && /not newer/.test(r.result.reason) && installedVersion() === '1.4.1', JSON.stringify(r.result));
    await killApp();
}

// 3g. An installed file list the updater cannot read does not stop it half way
// (the app has already closed by then): it swaps by the new list, here into
// 1.4.2, which fails to start, and the rollback runs to the end.
{
    rmSync(join(appA, '.update'), { recursive: true, force: true });
    await appUpdate.stageUpdate({ appRoot: appA, current: '1.4.1', platform: PLATFORM, latest: C.latest, fetchImpl: loopback, releaseKeys: GATE_KEYS, now: STAGE_NOW });
    const good = readFileSync(join(appA, 'files.json'));
    writeFileSync(join(appA, 'files.json'), '{ not json');
    const r = runUpdater();
    check('an unreadable installed file list: the update still runs to a result', r.result.step === 'start' && r.result.failed === '1.4.2' && installedVersion() === '1.4.1', JSON.stringify(r.result));
    writeFileSync(join(appA, 'files.json'), good);
    await killApp();
}

// 3i. The updater checks the signature again, from the signed manifest the
// server kept, and takes the file list's hash from THAT, never from
// ready.json (which the server writes). Each case: refused before anything moves.
{
    const upd = join(appA, '.update');
    const restage = async () => {
        rmSync(upd, { recursive: true, force: true });
        await appUpdate.stageUpdate({ appRoot: appA, current: '1.4.1', platform: PLATFORM, latest: C.latest, fetchImpl: loopback, releaseKeys: GATE_KEYS, now: STAGE_NOW });
    };
    const refused = async (name, tamper, re) => {
        await restage();
        await tamper();
        const r = runUpdater();
        check(`updater: ${name}: refused at verify, nothing changed`, r.result.ok === false && r.result.step === 'verify' && re.test(r.result.reason) && installedVersion() === '1.4.1', JSON.stringify(r.result));
        await killApp();
    };
    const resign = (manifest, key = STABLE_KEY) => {
        const bytes = Buffer.from(JSON.stringify(manifest));
        writeFileSync(join(upd, 'manifest.json'), bytes);
        writeFileSync(join(upd, 'manifest.json.sig'), signWith(key, bytes));
    };
    await refused('no signature beside the staged manifest', () => rmSync(join(upd, 'manifest.json.sig'), { force: true }), /not signed/);
    await refused('no staged manifest at all', () => rmSync(join(upd, 'manifest.json'), { force: true }), /no release manifest to check/);
    await refused('a signature that does not match', () => { const s = readFileSync(join(upd, 'manifest.json.sig')); s[0] ^= 0xff; writeFileSync(join(upd, 'manifest.json.sig'), s); }, /signature/);
    await refused('a manifest signed by an unknown key', () => resign(C.manifest, STRANGER_KEY), /signature/);
    await refused('an expired manifest', () => resign({ ...C.manifest, expires: LONG_AGO }), /expired/);
    await refused('another release\'s signed manifest (1.4.1) beside 1.4.2\'s files', () => resign(B.manifest), /signed manifest \(1\.4\.1\) does not match the staged update \(1\.4\.2\)/);
    await refused('a signed manifest with no package for this computer', () => resign({ ...C.manifest, assets: { 'plan9-mips': C.manifest.assets[PLATFORM] } }), /names no file list for this computer/);
    // The staged tree and its list rewritten to agree, and ready.json pointed at
    // the new list: everything the server writes says yes; only the signed
    // manifest's hash of the list says no.
    await refused('a staged tree, its file list and ready.json rewritten to agree', () => {
        const next = join(upd, 'next');
        writeFileSync(join(next, 'dist', 'index.html'), 'rewritten');
        makeAppList(next, '1.4.2');
        const list = readFileSync(join(next, 'files.json'));
        const ready = JSON.parse(readFileSync(join(upd, 'ready.json'), 'utf8'));
        writeFileSync(join(upd, 'ready.json'), JSON.stringify({ ...ready, files: { path: 'files.json', size: list.length, sha256: sha(list) } }));
    }, /file list/);
    rmSync(upd, { recursive: true, force: true });
}

// 3g2. "Up" is a server that PROVES it holds the library's key, not one that
// answers with the library's id. 1.4.3 starts fine but without the key, so
// what answers on the port says everything right and cannot make the proof:
// the updater must treat that as a version that never came up and put 1.4.1
// back, rather than declare it healthy and throw the working copy away.
{
    rmSync(join(appA, '.update'), { recursive: true, force: true });
    const srcD = join(scratch, 'src-1.4.3');
    makeApp(srcD, '1.4.3');
    const D = await publish('1.4.3', srcD);
    await appUpdate.stageUpdate({ appRoot: appA, current: '1.4.1', platform: PLATFORM, latest: D.latest, fetchImpl: loopback, releaseKeys: GATE_KEYS, now: STAGE_NOW });
    const r = runUpdater({ proofless: true, timeoutMs: 4_000 });
    check('a server that cannot prove the instance key is not taken for the new version',
        r.result.ok === false && r.result.step === 'start' && r.result.failed === '1.4.3' && installedVersion() === '1.4.1', JSON.stringify(r.result));
    await killApp();
}

// 3g2b. A new version still preparing a large library when the limit passes is
// waited for while it touches its start lock, and rolled back once it does not.
{
    const appS = join(scratch, 'slow');
    makeApp(appS, '1.4.1');
    const update = async (from, to, slow) => {
        const src = join(scratch, `src-${to}`);
        makeApp(src, to, { slow });
        await appUpdate.stageUpdate({ appRoot: appS, current: from, platform: PLATFORM, latest: (await publish(to, src)).latest, fetchImpl: loopback, releaseKeys: GATE_KEYS, now: STAGE_NOW });
        const r = runUpdater({ app: appS, timeoutMs: 2_000 });
        await killApp();
        return r.result;
    };
    const slow = await update('1.4.1', '1.4.7', 'works');
    check('a start still at work past the limit is waited for, and the update stands', slow.ok === true && slow.startedInMs > 5000 && installedVersion(appS) === '1.4.7', JSON.stringify(slow));
    const hung = await update('1.4.7', '1.4.8', 'hung');
    check('…one whose lock is no longer touched is rolled back at the limit', hung.ok === false && /did not start within [2-9] seconds/.test(hung.reason) && installedVersion(appS) === '1.4.7', JSON.stringify(hung));
}

// 3g3. The new version's start hands itself on to a copy still holding the
// app's single-instance lock (the tray of a start that stepped aside mid-swap)
// and ends with 0. The updater starts it again rather than roll a good update
// back, and marks every start it makes as its own.
{
    const appH = join(scratch, 'handoff');
    makeApp(appH, '1.4.1');
    const srcE = join(scratch, 'src-1.4.4');
    makeApp(srcE, '1.4.4', { handsOff: 'once' });
    const E = await publish('1.4.4', srcE);
    await appUpdate.stageUpdate({ appRoot: appH, current: '1.4.1', platform: PLATFORM, latest: E.latest, fetchImpl: loopback, releaseKeys: GATE_KEYS, now: STAGE_NOW });
    const r = runUpdater({ app: appH, timeoutMs: 15_000 });
    check('a start that handed itself on is made again, and the update stands',
        r.result.ok === true && installedVersion(appH) === '1.4.4' && existsSync(join(appH, 'handed-off.txt')) && /handed itself on/.test(r.stdout), JSON.stringify(r.result) + r.stdout);
    const lines = (f) => { try { return readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
    check('the updater marks each start it makes as its own, the first and the one after the hand-off',
        JSON.stringify(lines(join(appH, 'start-env.txt'))) === '["1","1"]', JSON.stringify(lines(join(appH, 'start-env.txt'))));
    await killApp();
    // A holder that never lets go (or a person's own start still coming up):
    // the version is started three times in all, and the wait runs to its
    // limit instead of ending at the first hand-off.
    const srcF = join(scratch, 'src-1.4.5');
    makeApp(srcF, '1.4.5', { handsOff: 'always' });
    const F = await publish('1.4.5', srcF);
    await appUpdate.stageUpdate({ appRoot: appH, current: '1.4.4', platform: PLATFORM, latest: F.latest, fetchImpl: loopback, releaseKeys: GATE_KEYS, now: STAGE_NOW });
    rmSync(join(appH, 'starts-always.txt'), { force: true });
    rmSync(join(appH, 'start-env.txt'), { force: true });
    // The third start comes about 5 s in; the limit leaves a busy machine room.
    const g = runUpdater({ app: appH, timeoutMs: 12_000 });
    // Written beside the version's app.js, a file the rollback does not move;
    // one line a start, the time it began, read off the starts themselves.
    const at = lines(join(appH, 'starts-always.txt')).map(Number);
    check('a start handed on every time: started three times in all, then the wait runs to its limit',
        g.result.ok === false && /did not start within/.test(g.result.reason) && at.length === 3 && installedVersion(appH) === '1.4.4',
        `${at.length} starts, ${JSON.stringify(g.result)}`);
    // Lower bounds only: a busy machine makes the gaps longer, never shorter.
    check('...each again only after its wait: 1 s after the first ended, then 4 s after the second',
        at.length === 3 && at[1] - at[0] >= 1000 && at[2] - at[1] >= 4000, JSON.stringify(at.slice(1).map((t, i) => t - at[i])));
    // Four lines: the three starts of 1.4.5, then 1.4.4's after the rollback (it notes its starts too).
    check('...and every one of them marked as the updater\'s own, the restored version\'s start too',
        JSON.stringify(lines(join(appH, 'start-env.txt'))) === '["1","1","1","1"]', JSON.stringify(lines(join(appH, 'start-env.txt'))));
    await killApp();
    // A start that fails with a code (a crash that wrote no reason) is no
    // hand-off: it is not started again, and the rollback comes at once (the
    // reason is the exit, not the limit). A control: the updater before the
    // retries ended its wait on any exit too. It fails when a non-zero exit
    // is retried (`run().code() !== 0` dropped in waitHealthy: 3 starts).
    const srcG = join(scratch, 'src-1.4.6');
    makeApp(srcG, '1.4.6', { handsOff: 'crash' });
    const G = await publish('1.4.6', srcG);
    await appUpdate.stageUpdate({ appRoot: appH, current: '1.4.4', platform: PLATFORM, latest: G.latest, fetchImpl: loopback, releaseKeys: GATE_KEYS, now: STAGE_NOW });
    rmSync(join(appH, 'starts-crash.txt'), { force: true });
    const c = runUpdater({ app: appH, timeoutMs: 30_000 });
    const crashStarts = lines(join(appH, 'starts-crash.txt')).length;
    check('a start that ends with an error code is rolled back at once, not started again',
        c.result.ok === false && /stopped while starting/.test(c.result.reason) && crashStarts === 1 && installedVersion(appH) === '1.4.4',
        `${crashStarts} starts, ${JSON.stringify(c.result)}`);
    await killApp();
    // After a rollback the old version is started once: its tray ends with 0
    // after showing why it could not start, and a second start shows that again.
    // A control too: the updater before the retries started it once as well.
    // It fails when the restored version gets retries (`restart` passed to its waitHealthy: 3 starts).
    const appR = join(scratch, 'rollback-once');
    makeApp(appR, '1.5.0', { handsOff: 'always' });
    const srcR = join(scratch, 'src-1.5.1');
    makeApp(srcR, '1.5.1', { dies: true });
    const R = await publish('1.5.1', srcR);
    await appUpdate.stageUpdate({ appRoot: appR, current: '1.5.0', platform: PLATFORM, latest: R.latest, fetchImpl: loopback, releaseKeys: GATE_KEYS, now: STAGE_NOW });
    const back = runUpdater({ app: appR, timeoutMs: 15_000 });
    const oldStarts = lines(join(appR, 'starts-always.txt')).length;
    check('after a rollback the old version is started once, even when it ends with 0',
        back.result.ok === false && installedVersion(appR) === '1.5.0' && oldStarts === 1, `${oldStarts} starts, ${JSON.stringify(back.result)}`);
}

// 3h. "Updated" lasts until the next launch: a server that starts drops a
// result that worked if it was written before that process began, and keeps
// one that failed, which still asks for a press. Fixed times, no clock.
{
    const app = join(scratch, 'expire');
    const file = join(app, '.update', 'result.json');
    const startedAt = Date.parse('2026-10-26T12:00:00Z');
    const put = (r) => writeFileSync(file, JSON.stringify(r));
    const expire = () => appUpdate.expireResult({ appRoot: app, startedAt });
    mkdirSync(join(app, '.update'), { recursive: true });
    put({ ok: true, from: '1.4.0', to: '1.4.1', at: '2026-10-26T11:59:59Z' });
    expire();
    check('a later launch drops an update that worked', !existsSync(file));
    put({ ok: true, from: '1.4.0', to: '1.4.1', at: '2026-10-26T12:00:05Z' });
    expire();
    check('...but not one written after it began (a second launch while the new version started)', existsSync(file));
    put({ ok: true, from: '1.4.0', to: '1.4.1' });
    expire();
    check('...and a success with no time is an old one', !existsSync(file));
    put({ ok: false, step: 'start', failed: '1.4.2', to: '1.4.2', at: '2026-10-26T11:00:00Z' });
    expire();
    check('...and keeps one that failed', existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).ok === false);
    writeFileSync(file, '{ not json');
    let threw = false;
    try { expire(); } catch { threw = true; }
    const unreadableKept = existsSync(file);
    rmSync(file, { force: true });
    try { expire(); } catch { threw = true; }
    check('an unreadable result is left alone and an absent one is fine, never a throw', unreadableKept && !threw);
    const index = readFileSync(join(repoRoot, 'server', 'index.js'), 'utf8');
    check('the server calls it when it starts', /^[^/\n]*\bexpireResult\(\)/m.test(index));
    // An open page asks again only while the journal is there, so the result
    // goes first: written after the journal, it landed after the asking stopped.
    const updater = readFileSync(join(repoRoot, 'desktop', 'updater.js'), 'utf8');
    const good = updater.slice(updater.indexOf('if (up.ok) {'));
    check('the updater writes a success before it removes the journal', good.includes('finish(') && good.indexOf('finish(') < good.indexOf('rmSync(journalFile'));
}

// =============================================================================================
console.log('\n4. A release staged on one channel, after a switch to the other');
// 28 Oct 2026 (CodeRabbit on #129): a copy that had downloaded a nightly and
// was then switched to Stable still installed that nightly on Restart, because
// nothing staged said which channel it came from. A copy on Stable takes
// stable releases only, one on Nightly both (the rule staging checks); a
// staged release counts only while the channel followed NOW takes it.
{
    const upd = join(appA, '.update');
    rmSync(upd, { recursive: true, force: true });
    appUpdate.resetForTests();
    // What PUT /api/updates/channel changes. The server registers the setting
    // as this reader (server/routes/system.js); here it is a variable.
    let following = 'nightly';
    appUpdate.setChannelReader?.(() => following);
    const from = installedVersion();                 // 1.4.1, left by section 3
    const stageOn = (latest) => appUpdate.stageUpdate({ appRoot: appA, current: from, platform: PLATFORM, latest, fetchImpl: loopback, releaseKeys: GATE_KEYS, now: STAGE_NOW });
    const state = () => appUpdate.installState({ appRoot: appA, current: from, deployment: 'desktop' });
    // One Restart press with a fresh latch (two presses inside 15 s are one).
    // An answered press hands over 250 ms later: wait for the hand-over itself,
    // up to 5 s. A refused one is given that 250 ms and a margin, to see that
    // no hand-over follows. `meanwhile` runs between the answer and the hand-over.
    const press = async (meanwhile = () => {}, now = undefined) => {
        appUpdate.resetForTests();
        const runs = [];
        let handed;
        const handover = new Promise((r) => { handed = r; });
        appUpdate.setUpdateInstaller((request) => { runs.push(request); handed(); });
        const out = appUpdate.requestInstall({ appRoot: appA, current: from, deployment: 'desktop', now });
        meanwhile();
        await Promise.race([handover, new Promise((r) => setTimeout(r, out.ok ? 5000 : 600))]);
        return { out, runs };
    };
    const NV = '1.5.0-nightly.20261101.1';
    const srcN = join(scratch, 'src-nightly');
    makeApp(srcN, NV);
    const N = await publish(NV, srcN, { channel: 'nightly' });
    const nightlyOffer = { ...N.latest, prerelease: true };

    await stageOn(nightlyOffer);
    const readyFile = () => JSON.parse(readFileSync(join(upd, 'ready.json'), 'utf8'));
    check('staging records the channel of the release it staged, from the signed manifest', readyFile().channel === 'nightly', JSON.stringify(readyFile().channel));
    check('on Nightly the staged nightly is ready', state().phase === 'ready' && state().version === NV, `${state().phase} ${state().version}`);

    following = 'stable';
    const off = state();
    check('switched to Stable: the staged nightly is not ready to install', off.phase !== 'ready' && off.version === null, `${off.phase} ${off.version}`);
    // A newer stable release offered meanwhile: a nightly Stable does not take
    // is not "overtaken" by it either (that would name it in the panel).
    const offNewer = appUpdate.installState({ appRoot: appA, current: from, deployment: 'desktop', latest: { version: '1.6.0', manifestUrl: 'http://127.0.0.1:1/manifest.json' } });
    check('…and is not offered as overtaken by a newer stable release either', offNewer.overtaken === null && offNewer.phase !== 'ready', `${offNewer.phase} ${offNewer.overtaken}`);
    let p = await press();
    check('…Restart refuses it and starts no updater', p.out.ok === false && p.out.status === 409 && p.runs.length === 0, `${JSON.stringify(p.out)} runs ${p.runs.length}`);
    check('…and the staged files stay on disk', existsSync(join(upd, 'ready.json')) && existsSync(join(upd, 'next', 'files.json')));

    following = 'nightly';
    check('switched back to Nightly before Restart: the same staged copy is ready again', state().phase === 'ready' && state().version === NV, `${state().phase} ${state().version}`);
    p = await press();
    check('…Restart hands the updater the channels the copy follows', p.out.ok === true && JSON.stringify(p.runs.map((r) => r?.channels)) === '[["stable","nightly"]]', JSON.stringify(p.runs));
    // The hand-over is the press's, with the channels its check was made
    // with: the page has already been told it is restarting. Read again at the
    // hand-over, they made the updater refuse the release after the app had
    // closed for it. The route refuses a switch in that window
    // (update-channel-gates); here the setting moves under it regardless.
    // A pinned instant, not the clock: the latch is 15 s, and a slow runner
    // between the press and the check must not decide it.
    const PRESSED_AT = Date.parse('2026-11-01T12:00:00.000Z');
    p = await press(() => { following = 'stable'; }, PRESSED_AT);
    check('a switch to Stable just after Restart was answered: the updater gets the press\'s channels',
        p.out.ok === true && JSON.stringify(p.runs.map((r) => r?.channels)) === '[["stable","nightly"]]', JSON.stringify(p.runs));
    check('…and the hand-over counts as pending, which is what the route refuses a switch on',
        appUpdate.installPending?.(PRESSED_AT + 1_000) === true && appUpdate.installPending?.(PRESSED_AT + 15_001) === false,
        `${appUpdate.installPending?.(PRESSED_AT + 1_000)} ${appUpdate.installPending?.(PRESSED_AT + 15_001)}`);
    following = 'nightly';

    // The updater on its own, whatever the server said: a plan that names
    // Stable (written by hand, or by a server whose ready.json was wrong) and a
    // signed manifest that says nightly. It runs on a copy of the installed
    // folder, so a version that installs the nightly leaves this one as it was.
    const appOnStable = join(scratch, 'installed-on-stable');
    rmSync(appOnStable, { recursive: true, force: true });
    cpSync(appA, appOnStable, { recursive: true });
    let r = runUpdater({ app: appOnStable, channels: ['stable'] });
    check('the updater, told the copy follows Stable, refuses a staged nightly before anything moves',
        r.result.ok === false && r.result.step === 'verify' && /nightly channel/.test(r.result.reason || '') && installedVersion(appOnStable) === from, `${JSON.stringify(r.result)}; installed ${installedVersion(appOnStable)}`);
    await killApp();
    // Refused for its channel, not for damage: it stays staged, so a switch
    // back to Nightly makes it ready again with nothing to download.
    const keptOn = (app) => existsSync(join(app, '.update', 'ready.json')) && existsSync(join(app, '.update', 'next', 'files.json'));
    check('…and leaves it staged, since nothing about it is damaged', keptOn(appOnStable));
    // A list that is there but not a valid one is read as Stable's, the
    // narrower, and refused by the channel check (the staging stays), not by
    // the key check.
    const appBadList = join(scratch, 'installed-bad-list');
    rmSync(appBadList, { recursive: true, force: true });
    cpSync(appA, appBadList, { recursive: true });
    for (const bad of [['beta'], [], ['stable', 'x'], 'nightly', null]) {
        r = runUpdater({ app: appBadList, channels: bad });
        check(`the updater, handed the channel list ${JSON.stringify(bad)}, takes Stable's alone`,
            r.result.ok === false && /nightly channel/.test(r.result.reason || '') && installedVersion(appBadList) === from && /not a valid one/.test(r.stdout) && keptOn(appBadList),
            `${JSON.stringify(r.result)}; installed ${installedVersion(appBadList)}; kept ${keptOn(appBadList)}`);
        await killApp();
    }
    // A plan with no list at all (one written by hand) takes either channel,
    // as every updater before this one did: the same staged nightly installs.
    // Section 3's check of this case installs a stable release, which a
    // fallback to Stable alone would pass too.
    r = runUpdater({ app: appBadList });
    check('the updater, handed a plan with no channel list, installs the staged nightly and says why',
        r.result.ok === true && installedVersion(appBadList) === NV && /the plan names no channels; taking releases of either/.test(r.stdout),
        `${JSON.stringify(r.result)}; installed ${installedVersion(appBadList)}`);
    await killApp();
    // A ready.json whose channel the signed manifest contradicts: the server
    // offered it by the wrong label, so keeping it would have Restart offered
    // and refused again and again. Thrown away, as a damaged one is.
    // (An updater that installed the nightly above left nothing staged here.)
    const ready0 = existsSync(join(appOnStable, '.update', 'ready.json')) ? JSON.parse(readFileSync(join(appOnStable, '.update', 'ready.json'), 'utf8')) : null;
    if (ready0) {
        writeFileSync(join(appOnStable, '.update', 'ready.json'), JSON.stringify({ ...ready0, channel: 'stable' }));
        r = runUpdater({ app: appOnStable, channels: ['stable'] });
        await killApp();
    }
    check('a staged nightly labelled stable in ready.json is refused on Stable and thrown away',
        !!ready0 && r.result.ok === false && /nightly channel/.test(r.result.reason || '') && installedVersion(appOnStable) === from && !existsSync(join(appOnStable, '.update', 'ready.json')),
        ready0 ? `${JSON.stringify(r.result)}; ready.json ${existsSync(join(appOnStable, '.update', 'ready.json'))}` : 'nothing was left staged to relabel');

    // A stable release staged by a copy on Nightly (the nightly channel offers
    // the newest of both): its channel is the release's, not the one followed
    // while it downloaded, so a switch to Stable keeps it ready.
    rmSync(upd, { recursive: true, force: true });
    const srcS = join(scratch, 'src-1.4.5');
    makeApp(srcS, '1.4.5');
    const S = await publish('1.4.5', srcS);
    following = 'nightly';
    await stageOn({ ...S.latest, channel: 'nightly', prerelease: false });
    following = 'stable';
    check('a stable release staged on Nightly is still ready after a switch to Stable', readyFile().channel === 'stable' && state().phase === 'ready' && state().version === '1.4.5', `${readyFile().channel} ${state().phase}`);
    p = await press();
    check('…and Restart hands the updater Stable alone', p.out.ok === true && JSON.stringify(p.runs.map((x) => x?.channels)) === '[["stable"]]', JSON.stringify(p.runs));

    // A ready.json written by a version before this one names no channel: only
    // a copy on Nightly, which takes either, reads it as ready.
    const legacy = readyFile();
    delete legacy.channel;
    writeFileSync(join(upd, 'ready.json'), JSON.stringify(legacy));
    check('a staged copy that names no channel is not ready on Stable', state().phase !== 'ready', state().phase);
    following = 'nightly';
    check('…and is on Nightly', state().phase === 'ready', state().phase);

    // A switch in the middle of a download. The manifest has arrived and been
    // checked; the package does not come.
    // `atPackage()` resolves once the package has been asked for.
    let reachedPackage = () => {};
    const atPackage = () => new Promise((res) => {
        const t = setTimeout(res, 5000);
        reachedPackage = () => { clearTimeout(t); res(); };
    });
    const hangsAtPackage = (url, init) => (/\.zip$/.test(decodeURIComponent(String(url)))
        ? new Promise((_, reject) => {
            reachedPackage();
            if (init.signal.aborted) return reject(init.signal.reason);
            init.signal.addEventListener('abort', () => reject(init.signal.reason));
        })
        : loopback(url, init));
    rmSync(upd, { recursive: true, force: true });
    const NV2 = '1.5.0-nightly.20261101.2';
    const srcN2 = join(scratch, 'src-nightly-2');
    makeApp(srcN2, NV2);
    const N2 = await publish(NV2, srcN2, { channel: 'nightly' });
    appUpdate.resetForTests();
    served.requests.length = 0;
    following = 'nightly';
    appUpdate.startDownload({ latest: { ...N2.latest, prerelease: true }, appRoot: appA, current: from, fetchImpl: hangsAtPackage, log: {}, releaseKeys: GATE_KEYS, now: STAGE_NOW });
    await atPackage();
    const during = state().phase;
    following = 'stable';
    appUpdate.channelChanged?.({ log: {} });
    await new Promise((res) => setTimeout(res, 50));
    const stopped = state();
    check('a switch to Stable while a nightly downloads stops that download, as Stop download does',
        during === 'downloading' && stopped.phase === 'idle' && stopped.error === null, `${during} → ${stopped.phase} ${JSON.stringify(stopped.error)}`);
    check('…and keeps what it had, so switching back and pressing again continues it', existsSync(join(upd, 'next.version')) && readFileSync(join(upd, 'next.version'), 'utf8') === NV2);
    appUpdate.cancelDownload();
    await new Promise((res) => setTimeout(res, 50));

    // Back on Nightly the press finishes it; a switch to Stable after that
    // leaves the panel naming nothing, rather than the nightly it downloaded.
    following = 'nightly';
    appUpdate.startDownload({ latest: { ...N2.latest, prerelease: true }, appRoot: appA, current: from, fetchImpl: loopback, log: {}, releaseKeys: GATE_KEYS, now: STAGE_NOW });
    for (let i = 0; i < 500 && state().phase === 'downloading'; i++) await new Promise((res) => setTimeout(res, 20));
    const finished = state();
    following = 'stable';
    appUpdate.channelChanged?.({ log: {} });
    const named = state();
    check('a nightly that finished downloading, then a switch to Stable: nothing ready and no version named',
        finished.phase === 'ready' && finished.version === NV2 && named.phase === 'idle' && named.version === null, `${finished.phase} ${finished.version} → ${named.phase} ${named.version}`);

    // A stable release downloading on Nightly (which offers the newest of
    // both), then a switch to Stable: Stable takes it, so the download goes on.
    rmSync(upd, { recursive: true, force: true });
    appUpdate.resetForTests();
    following = 'nightly';
    appUpdate.startDownload({ latest: { ...S.latest, channel: 'nightly', prerelease: false }, appRoot: appA, current: from, fetchImpl: hangsAtPackage, log: {}, releaseKeys: GATE_KEYS, now: STAGE_NOW });
    await atPackage();
    following = 'stable';
    const changed = appUpdate.channelChanged?.({ log: {} });
    await new Promise((res) => setTimeout(res, 50));
    check('a stable release downloading on Nightly goes on after a switch to Stable', state().phase === 'downloading' && changed === false, `${state().phase} ${changed}`);
    appUpdate.cancelDownload();
    await new Promise((res) => setTimeout(res, 50));

    // Stopped after its last network read: the whole package arrives anyway
    // (this stand-in ignores the abort, as a body already read does) and is
    // staged. The job is forgotten, so on Stable the panel names nothing.
    rmSync(upd, { recursive: true, force: true });
    appUpdate.resetForTests();
    following = 'nightly';
    behaviour.ranges = false;                       // the whole zip: one read, after which nothing checks the abort
    let stoppedAtPackage = false;
    const switchesAtPackage = (url, init) => {
        if (/\.zip$/.test(decodeURIComponent(String(url))) && !init?.headers?.Range && !stoppedAtPackage) {
            stoppedAtPackage = true;
            following = 'stable';
            appUpdate.channelChanged?.({ log: {} });
            const { signal: _ignored, ...rest } = init;
            return loopback(url, rest);
        }
        return loopback(url, init);
    };
    appUpdate.startDownload({ latest: { ...N2.latest, prerelease: true }, appRoot: appA, current: from, fetchImpl: switchesAtPackage, log: {}, releaseKeys: GATE_KEYS, now: STAGE_NOW });
    for (let i = 0; i < 500 && !existsSync(join(upd, 'ready.json')); i++) await new Promise((res) => setTimeout(res, 20));
    await new Promise((res) => setTimeout(res, 50));
    behaviour.ranges = true;
    const late = state();
    check('a download stopped by a switch to Stable that finishes anyway: staged, nothing ready, no version named',
        stoppedAtPackage && existsSync(join(upd, 'ready.json')) && late.phase === 'idle' && late.version === null, `${stoppedAtPackage} ${late.phase} ${late.version}`);
    following = 'nightly';
    check('…and on Nightly again it is ready', state().phase === 'ready' && state().version === NV2, `${state().phase} ${state().version}`);

    // The launcher writes what requestInstall hands it into the plan.
    const launcher = readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8');
    const starter = launcher.slice(launcher.indexOf('function startUpdater'), launcher.indexOf('function finishInterruptedSwap'));
    // A plan key read from startUpdater's own parameter, not a comment that names it.
    const param = /function startUpdater\((\w+)\)/.exec(starter)?.[1];
    check('the launcher passes the press\'s channels into the updater\'s plan',
        /setUpdateInstaller\(\((\w+)\)\s*=>[\s\S]{0,200}?startUpdater\(\1\)/.test(launcher)
        && !!param && new RegExp(`^\\s*channels:\\s*${param}\\?\\.channels\\b`, 'm').test(starter), 'desktop/launcher.js');
    check('…and starts the new version knowing whether a window waits for it',
        !!param && new RegExp(`if \\(${param}\\?\\.windowStays\\) (\\w+)\\.push\\(WINDOW_STAYS_FLAG\\);[\\s\\S]*?relaunch:[\\s\\S]*?\\.\\.\\.\\1\\b`).test(starter)
        && /if \(has\(WINDOW_STAYS_FLAG\)\)/.test(launcher), 'desktop/launcher.js');

    // And a copy on Nightly installs its nightly, end to end.
    rmSync(upd, { recursive: true, force: true });
    following = 'nightly';
    await stageOn(nightlyOffer);
    r = runUpdater({ channels: ['stable', 'nightly'] });
    check('the updater, told the copy follows Nightly, installs the staged nightly', r.result.ok === true && installedVersion() === NV, `${JSON.stringify(r.result)}; installed ${installedVersion()}`);
    await killApp();
    appUpdate.resetForTests();
    appUpdate.setChannelReader?.(null);
}

server.close();
hostServer.close();
// Windows lets a just-killed process hold its folder for a moment.
try { rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch (e) { console.log(`  (scratch not removed: ${e.code})`); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
