#!/usr/bin/env node
// Puts a built web client into the phone app.
//
//   node mobile/tools/prepare.mjs --dist <built client> [--out <assets folder>] [--ios]
//
// Writes <out>/client/ (the files) and <out>/app-shell.json: the files with
// their hashes and types, the client's screens, the headers each document is
// served with, and what tells two builds apart: `number`, which is higher for
// the newer one, and `oldestShell`, the lowest version code of the app it works
// in (oldestShell in mobile/package.json). publish.mjs sends the same list to
// apps that are already installed. The app serves what is on this list and nothing else
// (RequestRule.java). The headers and the two frame documents come from the
// server's own modules, so the app's pages run under the same policy as the site's.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { stampedBuildId } from '../../server/buildId.js';
import { FILE_HEADERS, PAGE_HEADERS, STUDY_ENGINE_FILE, STUDY_ENGINE_HEADERS } from '../../server/pageHeaders.js';
import { RUNNER_FRAME_PATH, sendRunnerFrame } from '../../server/runnerFrame.js';
import { SANDBOX_FRAME_PATH, sendSandboxFrame } from '../../server/sandboxFrame.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = join(HERE, '..', 'android', 'app', 'src', 'main', 'assets');

/** The client's list of licences (tools/vite-plugin-licenses.mjs), and what the app's own code adds to it: an iPhone's is Capacitor alone. */
const LICENSES = '/licenses.json';
const SHELL_PARTS = [
    { name: 'Capacitor', identifier: 'MIT', file: 'Capacitor.txt', url: 'https://github.com/ionic-team/capacitor' },
    { name: 'AndroidX', identifier: 'Apache-2.0', file: 'Apache-2.0.txt', url: 'https://github.com/androidx/androidx' },
    { name: 'Kotlin', identifier: 'Apache-2.0', file: 'Apache-2.0.txt', url: 'https://github.com/JetBrains/kotlin' },
    { name: 'kotlinx.coroutines', identifier: 'Apache-2.0', file: 'Apache-2.0.txt', url: 'https://github.com/Kotlin/kotlinx.coroutines' },
    { name: 'kotlinx.serialization', identifier: 'Apache-2.0', file: 'Apache-2.0.txt', url: 'https://github.com/Kotlin/kotlinx.serialization' },
    { name: 'JetBrains annotations', identifier: 'Apache-2.0', file: 'Apache-2.0.txt', url: 'https://github.com/JetBrains/java-annotations' },
    { name: 'JSpecify', identifier: 'Apache-2.0', file: 'Apache-2.0.txt', url: 'https://github.com/jspecify/jspecify' },
    { name: 'Guava, ListenableFuture', identifier: 'Apache-2.0', file: 'Apache-2.0.txt', url: 'https://github.com/google/guava' },
];

function withShellParts(text, ios) {
    const parts = SHELL_PARTS.filter(({ name }) => !ios || name === 'Capacitor').map(({ file, ...part }) => ({ ...part, text: readFileSync(join(HERE, '../licenses', file), 'utf8').trim() }));
    return JSON.stringify([...parts, ...JSON.parse(text)]);
}

/** The page with its stylesheet back in <head>, where it holds the first paint. The build puts it below the page's own
 *  start screen (tools/vite-plugin-start-screen.mjs), which the app does not draw: its mark is in the stylesheet
 *  (`data-starting`, src/index.css), and a paint before that is an empty page between the phone's mark and this one. */
export function withStylesFirst(html) {
    const links = /[ \t]*<link\b[^>]*\brel="stylesheet"[^>]*>\r?\n?/g;
    const found = html.match(links) ?? [];
    return html.replace(links, '').replace('</head>', () => `${found.map((l) => `    ${l.trim()}\n`).join('')}</head>`);
}

/** BuildList.java has the same list, and takes no other type. */
export const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.wasm': 'application/wasm',
    '.zip': 'application/zip',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
};

/** Also as in BuildList.java: the app refuses a list that breaks one of these, its own at every start. */
export const LIMITS = { files: 5000, bytes: 200_000_000 };
export const HEADERS = new Set(['Content-Security-Policy', 'Content-Security-Policy-Report-Only', 'X-Content-Type-Options', 'Referrer-Policy', 'Cache-Control']);

export function checkList({ files, headers }, limits = LIMITS) {
    const count = Object.keys(files).length;
    if (count > limits.files) throw new Error(`The client has ${count} files, and the app takes no more than ${limits.files}`);
    const bytes = Object.values(files).reduce((sum, f) => sum + f.size, 0);
    if (bytes > limits.bytes) throw new Error(`The client has ${(bytes / 1e6).toFixed(1)} MB, and the app takes no more than ${limits.bytes / 1e6}`);
    for (const [place, set] of Object.entries(headers)) {
        if (!set['Content-Security-Policy']) throw new Error(`The headers of ${place} have no policy`);
        for (const [name, value] of Object.entries(set)) {
            if (!HEADERS.has(name) || !/^[ -~]+$/.test(value)) throw new Error(`The app does not take the header ${name} of ${place}: ${value}`);
        }
    }
}

/** Not for the app: it has no service worker, reads no compressed twin and shows no source. */
const left = (path) => path === '/sw.js' || /\.(?:map|br|gz)$/.test(path);

/** What the server answers with one of its generated documents: the page's headers, then the handler's own changes. */
function answerOf(handler) {
    const headers = new Map(Object.entries(PAGE_HEADERS));
    let body = null;
    const nameOf = (name) => [...headers.keys()].find((k) => k.toLowerCase() === name.toLowerCase()) ?? name;
    const res = {
        setHeader: (name, value) => { headers.set(nameOf(name), value); return res; },
        removeHeader: (name) => { headers.delete(nameOf(name)); },
        type: () => res,
        send: (text) => { body = text; },
    };
    handler({}, res);
    return { headers: Object.fromEntries(headers), body };
}

function filesUnder(folder) {
    return readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => !entry.isDirectory())
        .map((entry) => '/' + relative(folder, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
}

function checkScreens(screens) {
    for (const screen of screens) {
        const first = /^\/([^/]*)/.exec(screen)?.[1];
        const good = /^\/(?:[\w-]+(?:\/(?::\w+|[\w-]+))*)?$/.test(screen) && !['api', 'site', 'assets', '__app'].includes(first);
        if (!good) throw new Error(`src/appRoutes.json has a path that cannot be a screen of the app: ${screen}`);
    }
}

/** The version code of the app, as app/build.gradle counts it. */
function versionCode(version) {
    const parts = /^(\d+)\.(\d{1,2})\.(\d{1,2})$/.exec(version);
    if (!parts) throw new Error(`mobile/package.json has a version that is not like 1.2.3: ${version}`);
    return Number(parts[1]) * 10000 + Number(parts[2]) * 100 + Number(parts[3]);
}

/** @param number which build is newer; by itself the second the client was built */
export async function prepare({ dist, out = DEFAULT_OUT, ios = false, screens = JSON.parse(readFileSync(join(HERE, '../../src/appRoutes.json'), 'utf8')), number, limits }) {
    checkScreens(screens);
    const page = join(dist, 'index.html');
    if (!existsSync(page)) throw new Error(`No index.html in ${dist}: build the client first`);
    const html = readFileSync(page, 'utf8');
    const buildId = stampedBuildId(html);
    if (!buildId) throw new Error('index.html carries no build id');
    const built = Math.floor(statSync(page).mtimeMs / 1000);
    const { oldestShell } = JSON.parse(readFileSync(join(HERE, '../package.json'), 'utf8'));

    const made = { [SANDBOX_FRAME_PATH]: answerOf(sendSandboxFrame), [RUNNER_FRAME_PATH]: answerOf(sendRunnerFrame) };
    const headers = { page: { ...PAGE_HEADERS }, file: { ...FILE_HEADERS } };
    for (const [path, answer] of Object.entries(made)) headers[path] = answer.headers;

    const work = join(out, 'client.new');
    rmSync(work, { recursive: true, force: true });
    try {
        const files = {};
        const add = (path, bytes) => {
            const type = TYPES[extname(path)];
            if (!type) throw new Error(`${path} has an ending the app has no type for`);
            files[path] = { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), type };
        };
        for (const path of filesUnder(dist).filter((p) => !left(p)).sort()) {
            // A plain name is the same in the address, on the disk and in the package.
            if (!/^(?:\/[\w-][\w.-]*)+$/.test(path)) throw new Error(`${path} has a name the app cannot serve`);
            if (path.endsWith('.html') && path !== '/index.html') throw new Error(`${path} has no headers of its own, so the app would show it without a policy`);
            const to = join(work, path);
            mkdirSync(dirname(to), { recursive: true });
            if (path === LICENSES) writeFileSync(to, withShellParts(readFileSync(join(dist, path), 'utf8'), ios));
            else if (path === '/index.html') writeFileSync(to, withStylesFirst(html));
            else cpSync(join(dist, path), to);
            add(path, readFileSync(to));
            if (STUDY_ENGINE_FILE.test(path)) headers[path] = { ...STUDY_ENGINE_HEADERS };
        }
        for (const [path, answer] of Object.entries(made)) {
            writeFileSync(join(work, path), answer.body);
            add(path, Buffer.from(answer.body));
        }
        for (const [, path] of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
            if (!files[path]) throw new Error(`index.html names ${path}, which is not in the build`);
        }
        checkList({ files, headers }, limits);
        const shell = join(out, 'app-shell.json');
        rmSync(join(out, 'client'), { recursive: true, force: true });
        renameSync(work, join(out, 'client'));
        writeFileSync(shell, JSON.stringify({
            v: 1, number: number ?? built, built: new Date(built * 1000).toISOString(), oldestShell: versionCode(oldestShell), buildId, screens, headers, files,
        }, null, 1) + '\n');
        return { buildId, count: Object.keys(files).length, bytes: Object.values(files).reduce((sum, f) => sum + f.size, 0) };
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({ options: { dist: { type: 'string' }, out: { type: 'string' }, ios: { type: 'boolean' } } });
    if (!values.dist) {
        console.error('Usage: node mobile/tools/prepare.mjs --dist <built client> [--out <assets folder>] [--ios]');
        process.exit(2);
    }
    try {
        const { buildId, count, bytes } = await prepare({ dist: resolve(values.dist), out: values.out && resolve(values.out), ios: values.ios });
        console.log(`Client ${buildId}: ${count} files, ${(bytes / 1e6).toFixed(1)} MB`);
    } catch (error) {
        console.error(error.message);
        process.exit(1);
    }
}
