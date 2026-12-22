#!/usr/bin/env node
// Puts a built web client into the phone app.
//
//   node mobile/tools/prepare.mjs --dist <built client> [--out <assets folder>]
//
// Writes <out>/client/ (the files) and <out>/app-shell.json: the files with
// their hashes and types, the client's screens, and the headers each document
// is served with. The app serves what is on this list and nothing else
// (RequestRule.java). The headers and the two frame documents come from the
// server's own modules, so the app's pages run under the same policy as the site's.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { stampedBuildId } from '../../server/buildId.js';
import { FILE_HEADERS, PAGE_HEADERS } from '../../server/pageHeaders.js';
import { RUNNER_FRAME_PATH, sendRunnerFrame } from '../../server/runnerFrame.js';
import { SANDBOX_FRAME_PATH, sendSandboxFrame } from '../../server/sandboxFrame.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = join(HERE, '..', 'android', 'app', 'src', 'main', 'assets');

const TYPES = {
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

export async function prepare({ dist, out = DEFAULT_OUT, screens = JSON.parse(readFileSync(join(HERE, '../../src/appRoutes.json'), 'utf8')) }) {
    checkScreens(screens);
    const page = join(dist, 'index.html');
    if (!existsSync(page)) throw new Error(`No index.html in ${dist}: build the client first`);
    const html = readFileSync(page, 'utf8');
    const buildId = stampedBuildId(html);
    if (!buildId) throw new Error('index.html carries no build id');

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
            cpSync(join(dist, path), to);
            add(path, readFileSync(to));
        }
        for (const [path, answer] of Object.entries(made)) {
            writeFileSync(join(work, path), answer.body);
            add(path, Buffer.from(answer.body));
        }
        for (const [, path] of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
            if (!files[path]) throw new Error(`index.html names ${path}, which is not in the build`);
        }
        const shell = join(out, 'app-shell.json');
        rmSync(join(out, 'client'), { recursive: true, force: true });
        renameSync(work, join(out, 'client'));
        writeFileSync(shell, JSON.stringify({ v: 1, buildId, screens, headers, files }, null, 1) + '\n');
        return { buildId, count: Object.keys(files).length, bytes: Object.values(files).reduce((sum, f) => sum + f.size, 0) };
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({ options: { dist: { type: 'string' }, out: { type: 'string' } } });
    if (!values.dist) {
        console.error('Usage: node mobile/tools/prepare.mjs --dist <built client> [--out <assets folder>]');
        process.exit(2);
    }
    try {
        const { buildId, count, bytes } = await prepare({ dist: resolve(values.dist), out: values.out && resolve(values.out) });
        console.log(`Client ${buildId}: ${count} files, ${(bytes / 1e6).toFixed(1)} MB`);
    } catch (error) {
        console.error(error.message);
        process.exit(1);
    }
}
