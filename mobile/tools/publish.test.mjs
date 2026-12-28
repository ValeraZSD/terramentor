// The folder a site hands out newer clients from: node --test "mobile/tools/*.test.mjs"
//
// A small made-up client goes through publish.mjs with a key made here. What the
// app checks of the result is in android/app/src/test/.../BuildsTest.java, on the
// folder this file wrote with WRITE_FIXTURE=1.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { TYPES } from './prepare.mjs';
import { APP_KEYS, newKey, publish } from './publish.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '../android/app/src');
const FIXTURE = join(APP, 'test/resources/published');
const root = mkdtempSync(join(tmpdir(), 'tm-publish-'));
after(() => rmSync(root, { recursive: true, force: true }));

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const LONG = 'export const words = "the same words again and again";\n'.repeat(200);
const at = (date) => Date.parse(date) / 1000;

let made = 0;
function client({ time = '2026-12-01T10:00:00Z', files = {} } = {}) {
    const dist = join(root, `dist-${++made}`);
    const all = {
        'index.html': '<!doctype html><html><head><meta name="build-id" content="0123456789abcdef"></head><body></body></html>',
        'theme-boot.js': 'boot()',
        'assets/index-AbC1.js': LONG,
        ...files,
    };
    for (const [name, text] of Object.entries(all)) {
        mkdirSync(dirname(join(dist, name)), { recursive: true });
        writeFileSync(join(dist, name), text);
    }
    utimesSync(join(dist, 'index.html'), at(time), at(time));
    return dist;
}

function keyPair(type = 'ec', options = { namedCurve: 'prime256v1' }) {
    const { privateKey, publicKey } = generateKeyPairSync(type, options);
    const place = join(root, `key-${++made}`);
    writeFileSync(`${place}.pem`, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    writeFileSync(`${place}.pub.pem`, publicKey.export({ type: 'spki', format: 'pem' }));
    return { key: `${place}.pem`, appKeys: [`${place}.pub.pem`], publicKey };
}
const ours = keyPair();
const folder = () => join(root, `out-${++made}`);

function read(out) {
    const whole = readFileSync(join(out, 'build.json'));
    const end = whole.indexOf(10);
    const bytes = whole.subarray(end + 1);
    return { signature: Buffer.from(whole.subarray(0, end).toString(), 'base64'), bytes, list: JSON.parse(bytes) };
}

test('a signed list, and every file under its hash', async () => {
    const out = folder();
    await publish({ dist: client(), out, ...ours });
    const { signature, bytes, list } = read(out);

    assert.ok(verify('sha256', bytes, ours.publicKey, signature));
    assert.ok(!verify('sha256', Buffer.concat([bytes, Buffer.from(' ')]), ours.publicKey, signature));
    assert.equal(list.v, 1);
    assert.equal(list.number, at('2026-12-01T10:00:00Z'));
    assert.equal(list.built, '2026-12-01T10:00:00.000Z');
    assert.match(String(list.oldestShell), /^\d+$/);
    assert.deepEqual(readdirSync(out).sort(), ['build.json', 'files']);
    for (const [path, file] of Object.entries(list.files)) {
        const stored = readFileSync(join(out, 'files', file.sha256));
        assert.equal(sha(stored), file.sha256, path);
        assert.equal(stored.length, file.size, path);
        const packed = join(out, 'files', `${file.sha256}.gz`);
        if (existsSync(packed)) assert.deepEqual(gunzipSync(readFileSync(packed)), stored, path);
        assert.equal(file.wire, existsSync(packed) ? readFileSync(packed).length : file.size, path);
        assert.ok(file.wire <= file.size, path);
    }
    assert.ok(existsSync(join(out, 'files', `${list.files['/assets/index-AbC1.js'].sha256}.gz`)));
    assert.ok(!existsSync(join(out, 'files', `${list.files['/theme-boot.js'].sha256}.gz`)));
});

test('the number only grows, and an older client can go out again as a new one', async () => {
    const out = folder();
    const older = client({ time: '2026-12-01T10:00:00Z', files: { 'assets/a-1.js': 'one' } });
    const newer = client({ time: '2026-12-02T10:00:00Z', files: { 'assets/a-2.js': 'two' } });
    await publish({ dist: newer, out, ...ours });
    const before = readFileSync(join(out, 'build.json'));
    for (const dist of [older, newer]) await assert.rejects(publish({ dist, out, ...ours }), /--as-new/);
    assert.deepEqual(readFileSync(join(out, 'build.json')), before);

    const now = Date.now() / 1000;
    await publish({ dist: older, out, asNew: true, ...ours });
    const { list } = read(out);
    assert.ok(list.number >= Math.floor(now) && list.number <= now + 60);
    assert.ok(list.files['/assets/a-1.js']);
    assert.equal(list.built, '2026-12-01T10:00:00.000Z');

    // Such a number would shut every later build out.
    await assert.rejects(publish({ dist: client({ time: '2099-01-01T00:00:00Z' }), out: folder(), ...ours }), /clock/);
});

test('a phone in the middle of the last build still finds its files; older ones go', async () => {
    const out = folder();
    const has = (text) => existsSync(join(out, 'files', sha(text)));
    for (const [day, text] of [['01', 'one'], ['02', 'two'], ['03', 'three']]) {
        await publish({ dist: client({ time: `2026-12-${day}T10:00:00Z`, files: { [`assets/a-${day}.js`]: text } }), out, ...ours });
    }
    assert.ok(!has('one'));
    assert.ok(has('two') && has('three'));
});

test('one at a time, and never back to an older list', async () => {
    const out = folder();
    const older = client({ time: '2026-12-01T10:00:00Z' });
    const newer = client({ time: '2026-12-02T10:00:00Z', files: { 'assets/b-1.js': 'two' } });
    const first = publish({ dist: older, out, ...ours });
    await assert.rejects(publish({ dist: newer, out, ...ours }), /\.lock/);
    await first;
    assert.equal(read(out).list.number, at('2026-12-01T10:00:00Z'));

    // One that failed leaves the way free.
    await assert.rejects(publish({ dist: older, out, ...ours }), /--as-new/);
    await publish({ dist: newer, out, ...ours });
    assert.deepEqual(readdirSync(out).sort(), ['build.json', 'files']);

    // A list that came into the folder by another way, while this one was at work.
    const other = folder();
    await publish({ dist: client({ time: '2026-12-09T10:00:00Z' }), out: other, ...ours });
    const late = publish({ dist: client({ time: '2026-12-08T10:00:00Z' }), out, ...ours });
    cpSync(join(other, 'build.json'), join(out, 'build.json'));
    await assert.rejects(late, /newer/);
    assert.equal(read(out).list.number, at('2026-12-09T10:00:00Z'));
});

test('only a key the app knows signs', async () => {
    const other = keyPair();
    const rsa = keyPair('rsa', { modulusLength: 2048 });
    const p384 = keyPair('ec', { namedCurve: 'secp384r1' });
    const out = folder();
    await assert.rejects(publish({ dist: client(), out, key: other.key, appKeys: ours.appKeys }), /no app would take/);
    await assert.rejects(publish({ dist: client(), out, key: ours.key, appKeys: [] }), /no app would take/);
    for (const wrong of [rsa, p384]) await assert.rejects(publish({ dist: client(), out, ...wrong }), /P-256/);
    await assert.rejects(publish({ dist: client(), out, key: ours.appKeys[0], appKeys: ours.appKeys }), /private key/);
    assert.ok(!existsSync(join(out, 'build.json')));
    // The next key: an app that knows both takes either.
    await publish({ dist: client(), out, key: other.key, appKeys: [...ours.appKeys, ...other.appKeys] });
});

test("a debug build's key is taken only when it is named", () => {
    // An app from a store has the release key alone: it would refuse the folder and never get a newer client.
    assert.deepEqual(APP_KEYS.map((file) => basename(file)), ['release-build-key.pem']);
});

test('a folder with a list of somebody else is left alone', async () => {
    const out = folder();
    await publish({ dist: client(), out, ...ours });
    const whole = readFileSync(join(out, 'build.json'), 'utf8').replace('"v":1', '"v": 1');
    writeFileSync(join(out, 'build.json'), whole);
    await assert.rejects(publish({ dist: client({ time: '2026-12-05T10:00:00Z' }), out, ...ours }), /signature/);
    assert.equal(readFileSync(join(out, 'build.json'), 'utf8'), whole);
});

test('a new key stays outside every repository and is never written over', () => {
    const place = join(root, 'operator', 'build.key');
    const half = join(root, 'operator', 'build.pub.pem');
    newKey({ file: place, publicFile: half });
    assert.match(readFileSync(place, 'utf8'), /^-----BEGIN PRIVATE KEY-----/);
    assert.match(readFileSync(half, 'utf8'), /^-----BEGIN PUBLIC KEY-----/);
    assert.throws(() => newKey({ file: place, publicFile: join(root, 'x.pem') }), /exists/);
    assert.throws(() => newKey({ file: join(root, 'other.key'), publicFile: half }), /exists/);
    assert.ok(!existsSync(join(root, 'other.key')));
    assert.throws(() => newKey({ file: join(HERE, 'build.key'), publicFile: join(root, 'y.pem') }), /repository/);
    assert.ok(!existsSync(join(HERE, 'build.key')));
});

test('the command says what it did and never shows the key', () => {
    const run = (...args) => spawnSync(process.execPath, [join(HERE, 'publish.mjs'), ...args], { encoding: 'utf8' });
    const place = join(root, 'cli', 'build.key');
    const half = join(root, 'cli', 'build.pub.pem');
    const out = folder();
    const said = [run('--new-key', place, '--public', half), run('--dist', client(), '--key', place, '--app-key', half, '--out', out), run('--dist', client(), '--key', place, '--app-key', half, '--out', out), run()];
    assert.deepEqual(said.map((r) => r.status), [0, 0, 1, 2], said.map((r) => r.stderr).join('\n'));
    assert.match(said[1].stdout, /Client 0123456789abcdef/);
    const secret = readFileSync(place, 'utf8').split('\n')[1];
    const text = said.map((r) => r.stdout + r.stderr).join('') + readdirSync(out, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath, e.name), 'latin1')).join('');
    assert.ok(!text.includes(secret));
});

test('the app reads what this tool writes', async () => {
    const out = folder();
    const dist = client();
    await publish({ dist, out, ...ours });
    if (process.env.WRITE_FIXTURE) {
        rmSync(FIXTURE, { recursive: true, force: true });
        mkdirSync(FIXTURE, { recursive: true });
        cpSync(join(out, 'build.json'), join(FIXTURE, 'build.json'));
        cpSync(ours.appKeys[0], join(FIXTURE, 'key.pem'));
    }
    // Java's tests read the stored one: it must still have the shape of a new one.
    const shape = (list) => ({ ...list, files: Object.fromEntries(Object.entries(list.files).map(([path, f]) => [path, Object.keys(f)])), oldestShell: 0 });
    assert.deepEqual(shape(read(FIXTURE).list), shape(read(out).list), 'write it again: WRITE_FIXTURE=1 node --test mobile/tools/publish.test.mjs');

    const java = readFileSync(join(APP, 'main/java/com/terramentor/app/BuildList.java'), 'utf8');
    const types = Object.fromEntries([...java.matchAll(/Map\.entry\("(\.\w+)", "([^"]+)"\)/g)].map((m) => [m[1], m[2]]));
    assert.deepEqual(types, TYPES);
    const names = new Set(Object.values(read(out).list.headers).flatMap(Object.keys));
    for (const name of names) assert.ok(java.includes(`"${name}"`), `BuildList.java does not know the header ${name}`);
});
