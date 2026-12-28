// What the phone app carries of the web client: node --test "mobile/tools/*.test.mjs"
//
// A small made-up client goes through prepare.mjs, and the result is compared
// with what the server itself sends (server/app.js, sandboxFrame.js, runnerFrame.js).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import express from 'express';
import { HEADERS, LIMITS, checkList, prepare } from './prepare.mjs';
import { PAGE_HEADERS, STUDY_ENGINE_HEADERS } from '../../server/pageHeaders.js';
import { sendSandboxFrame } from '../../server/sandboxFrame.js';
import { sendRunnerFrame } from '../../server/runnerFrame.js';

const root = mkdtempSync(join(tmpdir(), 'tm-prepare-'));
after(() => rmSync(root, { recursive: true, force: true }));

const PAGE = '<!doctype html><html><head><meta name="build-id" content="0123456789abcdef"></head><body></body></html>';
const CLIENT = {
    'index.html': PAGE,
    'index.html.br': 'x',
    'sw.js': 'self.skipWaiting()',
    'sw.js.gz': 'x',
    'theme-boot.js': 'boot()',
    'icons/icon-192.png': 'png',
    'assets/index-AbC1.js': 'app()',
    'assets/index-AbC1.js.map': '{}',
    'assets/index-AbC1.js.gz': 'x',
    'assets/_virtual_x-1.js': 'worker()',
    'assets/core-1.wasm': 'wasm',
};

let made = 0;
function client(changes = {}) {
    const dist = join(root, `dist-${++made}`);
    for (const [name, text] of Object.entries({ ...CLIENT, ...changes })) {
        if (text === null) continue;
        mkdirSync(dirname(join(dist, name)), { recursive: true });
        writeFileSync(join(dist, name), text);
    }
    return { dist, out: join(root, `out-${made}`) };
}

// The one program in the repository that nobody can read. Its sum is at
// https://services.gradle.org/distributions/gradle-<version>-wrapper.jar.sha256
test("the Gradle wrapper is Gradle's own", () => {
    const wrapper = join(import.meta.dirname, '../android/gradle/wrapper');
    assert.equal(createHash('sha256').update(readFileSync(join(wrapper, 'gradle-wrapper.jar'))).digest('hex'), '3b8a25775a69158b5ad2b1d17a80a88dc7b40a352a73eb27d06c612a7ce68e98');
    assert.match(readFileSync(join(wrapper, 'gradle-wrapper.properties'), 'utf8'), /^distributionUrl=https\\:\/\/services\.gradle\.org\/distributions\/gradle-9\.8\.2-all\.zip$[^]*^distributionSha256Sum=[0-9a-f]{64}$/m);
});

test('the files of the build, and only those', async () => {
    const { dist, out } = client();
    mkdirSync(join(out, 'client'), { recursive: true });
    writeFileSync(join(out, 'client', 'old.js'), 'an older build');
    writeFileSync(join(out, 'other.txt'), 'not ours');
    await prepare({ dist, out });

    const shell = JSON.parse(readFileSync(join(out, 'app-shell.json'), 'utf8'));
    assert.equal(shell.v, 1);
    assert.equal(shell.buildId, '0123456789abcdef');
    assert.deepEqual(Object.keys(shell.files).sort(), ['/assets/_virtual_x-1.js', '/assets/core-1.wasm', '/assets/index-AbC1.js',
        '/icons/icon-192.png', '/index.html', '/runner.html', '/sandbox.html', '/theme-boot.js']);
    const copied = readdirSync(join(out, 'client'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
    assert.equal(copied, 8);
    assert.ok(existsSync(join(out, 'other.txt')));
    const bytes = readFileSync(join(out, 'client', 'assets', 'index-AbC1.js'));
    assert.deepEqual(shell.files['/assets/index-AbC1.js'], { size: 5, sha256: createHash('sha256').update(bytes).digest('hex'), type: 'text/javascript; charset=utf-8' });
    assert.equal(shell.files['/assets/core-1.wasm'].type, 'application/wasm');
    assert.ok(shell.screens.includes('/project/:projectId') && shell.screens.includes('/'));
});

test('the page waits for its stylesheet before the first paint', async () => {
    const { startScreenPlugin } = await import('../../tools/vite-plugin-start-screen.mjs');
    const link = '<link rel="stylesheet" crossorigin href="/assets/index-AbC1.css">';
    const source = PAGE.replace('</head>', `${link}</head>`).replace('<body>', '<body><div id="root"></div><div id="start"></div>');
    const page = startScreenPlugin().transformIndexHtml.handler(source);
    assert.ok(page.indexOf(link) > page.indexOf('</head>'), 'the build puts it below the start screen');
    const { dist, out } = client({ 'index.html': page, 'assets/index-AbC1.css': 'html{}' });
    await prepare({ dist, out });
    const carried = readFileSync(join(out, 'client', 'index.html'), 'utf8');
    assert.equal(carried.split(link).length, 2);
    assert.ok(carried.indexOf(link) < carried.indexOf('</head>'));
    assert.equal(carried.replace(/\s/g, ''), source.replace(/\s/g, ''), 'and changes nothing else');
    const { files } = JSON.parse(readFileSync(join(out, 'app-shell.json'), 'utf8'));
    assert.equal(files['/index.html'].sha256, createHash('sha256').update(carried).digest('hex'));
});

test("the client's list of licences, with the app's own parts before it", async () => {
    const client1 = [{ name: 'react', version: '19.2.0', identifier: 'MIT', text: 'MIT License' }];
    const { dist, out } = client({ 'licenses.json': JSON.stringify(client1) });
    await prepare({ dist, out });
    const bytes = readFileSync(join(out, 'client', 'licenses.json'));
    const list = JSON.parse(bytes);
    assert.deepEqual(list.at(-1), client1[0]);
    const text = (name) => list.find((part) => part.name === name)?.text ?? '';
    assert.match(text('Capacitor'), /Copyright \(c\) 2017-present Drifty Co\./);
    for (const name of ['AndroidX', 'Kotlin']) assert.match(text(name), /Apache License[\s\S]+END OF TERMS AND CONDITIONS/);
    for (const part of list.slice(0, -1)) assert.match(part.url, /^https:/, part.name);
    // The list the app checks its files against names the bytes it got, not the client's.
    const shell = JSON.parse(readFileSync(join(out, 'app-shell.json'), 'utf8'));
    assert.equal(shell.files['/licenses.json'].sha256, createHash('sha256').update(bytes).digest('hex'));
    await prepare({ dist, out, ios: true });
    assert.deepEqual(JSON.parse(readFileSync(join(out, 'client', 'licenses.json'), 'utf8')).map((part) => part.name), ['Capacitor', 'react']);
});

test('which of two builds is newer, and the oldest app it works in', async () => {
    const { dist, out } = client();
    utimesSync(join(dist, 'index.html'), 1_800_000_000, 1_800_000_000);
    await prepare({ dist, out });
    const shell = JSON.parse(readFileSync(join(out, 'app-shell.json'), 'utf8'));
    assert.equal(shell.number, 1_800_000_000);
    assert.equal(shell.built, '2027-01-15T08:00:00.000Z');
    const { version, oldestShell } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const code = (text) => text.split('.').reduce((sum, part) => sum * 100 + Number(part), 0);
    assert.equal(shell.oldestShell, code(oldestShell));
    assert.ok(shell.oldestShell <= code(version), 'no app of this version could run its own client');
});

test("the study engine keeps its own policy: it may run SQLite's WebAssembly and load nothing", async () => {
    const { dist, out } = client({ 'assets/study-engine-0a1b2c3d4e.js': 'study()' });
    await prepare({ dist, out });
    const shell = JSON.parse(readFileSync(join(out, 'app-shell.json'), 'utf8'));
    assert.deepEqual(shell.headers['/assets/study-engine-0a1b2c3d4e.js'], { ...STUDY_ENGINE_HEADERS });
    assert.equal(shell.headers['/assets/index-AbC1.js'], undefined);
});

test('every document has the headers and the text the server sends', async () => {
    const { dist, out } = client();
    await prepare({ dist, out });
    const shell = JSON.parse(readFileSync(join(out, 'app-shell.json'), 'utf8'));

    // The server's own handlers, behind the same first middleware as server/app.js.
    const app = express();
    app.use((req, res, next) => { for (const [k, v] of Object.entries(PAGE_HEADERS)) res.setHeader(k, v); next(); });
    app.get('/sandbox.html', sendSandboxFrame);
    app.get('/runner.html', sendRunnerFrame);
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise((r) => server.once('listening', r));
        for (const path of ['/sandbox.html', '/runner.html']) {
            const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`);
            assert.equal(readFileSync(join(out, 'client', path), 'utf8'), await res.text());
            for (const name of ['content-security-policy', 'content-security-policy-report-only', 'x-content-type-options', 'referrer-policy', 'cache-control']) {
                const ours = Object.entries(shell.headers[path]).find(([k]) => k.toLowerCase() === name)?.[1] ?? null;
                assert.equal(ours, res.headers.get(name), `${path} ${name}`);
            }
        }
    } finally {
        server.close();
    }
    assert.deepEqual(shell.headers.page, { ...PAGE_HEADERS });
    assert.match(shell.headers.page['Content-Security-Policy'], /script-src 'self'/);
    assert.doesNotMatch(shell.headers['/sandbox.html']['Content-Security-Policy'], /connect-src 'self'/);
});

// The app refuses a list that breaks one of these, its own at every start.
test('a list the app would refuse is not made', async () => {
    const { dist, out } = client();
    await prepare({ dist, out });
    const before = readFileSync(join(out, 'app-shell.json'), 'utf8');
    const list = JSON.parse(before);
    checkList(list);
    const count = Object.keys(list.files).length;
    const bytes = Object.values(list.files).reduce((sum, f) => sum + f.size, 0);
    checkList(list, { files: count, bytes });
    assert.throws(() => checkList(list, { files: count - 1, bytes }), /files/);
    assert.throws(() => checkList(list, { files: count, bytes: bytes - 1 }), /MB/);
    for (const [name, value, why] of [['Permissions-Policy', 'camera=()', /Permissions-Policy/], ['Referrer-Policy', 'caf\u00e9', /Referrer-Policy/],
        ['Referrer-Policy', 'a\r\nb: c', /Referrer-Policy/], ['Referrer-Policy', '', /Referrer-Policy/], ['Content-Security-Policy', undefined, /policy/]]) {
        for (const place of ['page', 'file', '/sandbox.html']) {
            const headers = { ...list.headers, [place]: { ...list.headers[place], [name]: value } };
            if (value === undefined) delete headers[place][name];
            assert.throws(() => checkList({ ...list, headers }), why, `${place} ${name}`);
        }
    }
    // And the tool itself asks.
    await assert.rejects(prepare({ dist, out, limits: { files: count - 1, bytes } }), /files/);
    assert.equal(readFileSync(join(out, 'app-shell.json'), 'utf8'), before);

    const java = readFileSync(new URL('../android/app/src/main/java/com/terramentor/app/BuildList.java', import.meta.url), 'utf8');
    const number = (name) => Number(new RegExp(`${name} = ([\\d_]+);`).exec(java)[1].replaceAll('_', ''));
    assert.deepEqual(LIMITS, { files: number('MOST_FILES'), bytes: number('MOST_BYTES') });
    const names = /HEADERS = Set\.of\(POLICY, ([^)]+)\)/.exec(java)[1].match(/[\w-]+/g);
    assert.deepEqual([...HEADERS].sort(), ['Content-Security-Policy', ...names].sort());
});

test('a build that cannot be served as it is stops the work and leaves the last one', async () => {
    const { dist, out } = client();
    await prepare({ dist, out });
    const before = readFileSync(join(out, 'app-shell.json'), 'utf8');
    for (const [changes, why] of [
        [{ 'about.html': '<p>' }, /about\.html.*headers/],
        [{ 'assets/x-1.xyz': 'x' }, /no type/],
        [{ 'assets/a b.js': 'x' }, /name/],
        [{ '.env': 'x' }, /name/],
        [{ 'index.html': '<!doctype html><head></head>' }, /build id/],
        [{ 'index.html': null }, /index\.html/],
        [{ 'index.html': PAGE.replace('</head>', '<script src="/assets/gone-1.js"></script></head>') }, /gone-1\.js/],
    ]) {
        const bad = client(changes);
        await assert.rejects(prepare({ dist: bad.dist, out }), why);
        assert.equal(readFileSync(join(out, 'app-shell.json'), 'utf8'), before);
        assert.ok(existsSync(join(out, 'client', 'theme-boot.js')));
    }
    await assert.rejects(prepare({ dist, out, screens: ['/', '/:any'] }), /screen/);
    await assert.rejects(prepare({ dist, out, screens: ['/', '/api/x'] }), /screen/);
});

test('a tap opens nothing while the data of an account goes, and does again after', () => {
    const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
    const part = (code, from) => { const at = code.indexOf(from); assert.ok(at >= 0, from); return code.slice(at, code.indexOf('\n    }\n', at)); };
    const java = read('../android/app/src/main/java/com/terramentor/app/MainActivity.java').replaceAll('\r\n', '\n');
    assert.match(part(java, 'private void open(String'), /if \([^)]*\bwiping\b[^)]*\) return;[\s\S]*loadUrl/);
    assert.match(part(java, 'private void wipe(Runnable'), /wiping = true;[\s\S]*Runnable gone = \(\) -> \{\s*wiping = false;[\s\S]*next\.run\(\)/);
    const swift = read('../ios/App/App/PhoneViewController.swift').replaceAll('\r\n', '\n');
    assert.match(part(swift, 'private func open(_'), /if [^{]*\bwiping\b[^{]*\{ return \}[\s\S]*load\(/);
    assert.match(part(swift, 'private func wipe(_'), /wiping = true[\s\S]*removeData\([\s\S]*wiping = false[\s\S]*next\(\)/);
});

test('the Android plugin has every method the page may call', () => {
    const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
    const names = [.../METHODS[^=]*= \[([\s\S]*?)\]/.exec(read('../../src/phoneApp.ts'))[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
    const has = [...read('../android/app/src/main/java/com/terramentor/app/PhonePlugin.java').matchAll(/@PluginMethod[^\n]*\s+public void (\w+)\(PluginCall/g)].map((m) => m[1]);
    // A form with files goes the browser's own way here (takesForms in src/phoneApp.ts).
    assert.deepEqual(has.toSorted(), names.filter((name) => !name.startsWith('upload')).toSorted());
});
