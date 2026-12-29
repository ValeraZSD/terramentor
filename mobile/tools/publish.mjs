#!/usr/bin/env node
// Makes the folder a site hands out a newer client from, for apps that are already installed.
//
//   node mobile/tools/publish.mjs --new-key <private key file> --public <public key file>
//   node mobile/tools/publish.mjs --dist <built client> --key <private key file> --out <folder> [--as-new]
//
// Runs on the operator's own computer: the site gets the folder, never the key.
//
//   <out>/build.json       the first line is a signature in base64, the rest is the list
//                          (app-shell.json of prepare.mjs, and each file's size as it is sent)
//   <out>/files/<sha256>   every file of this build and of the one before it, with a .gz beside it
//                          when that is smaller
//
// The signature is ECDSA on P-256 with SHA-256 over every byte after the first line. The app checks
// it before it reads anything (SignedList.java), against the public keys it was built with.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { prepare } from './prepare.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '../android/app');
// The key of the apps people have. A debug build's key has to be named with --app-key.
export const APP_KEYS = [join(APP, 'release-build-key.pem')];

const derOf = (key) => key.export({ type: 'spki', format: 'der' });

function readKey(file) {
    const text = readFileSync(file, 'utf8');
    // createPrivateKey's own message is about the format; this one is about the usual mistake.
    if (!text.includes('PRIVATE KEY-----')) throw new Error(`${file} is not a private key`);
    const key = createPrivateKey(text);
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails.namedCurve !== 'prime256v1') throw new Error(`${file} is not a P-256 key`);
    return key;
}

/** A file holds one key, or two while the app is on its way from one to the next. */
function publicKeys(files) {
    return files.flatMap((file) => readFileSync(file, 'utf8').match(/-----BEGIN PUBLIC KEY-----[^-]+-----END PUBLIC KEY-----/g) ?? []).map((pem) => createPublicKey(pem));
}

function readPublished(out, keys) {
    const file = join(out, 'build.json');
    if (!existsSync(file)) return null;
    const whole = readFileSync(file);
    const end = whole.indexOf('\n');
    const bytes = whole.subarray(end + 1);
    const signature = Buffer.from(whole.subarray(0, Math.max(end, 0)).toString('latin1'), 'base64');
    if (!keys.some((key) => verify('sha256', bytes, key, signature))) throw new Error(`${file} has no signature of this app's keys. Choose another folder`);
    return JSON.parse(bytes);
}

export async function publish({ dist, out, key, appKeys = APP_KEYS, asNew = false }) {
    const secret = readKey(key);
    const missing = appKeys.find((file) => !existsSync(file));
    if (missing) throw new Error(`no app would take this: there is no public key in ${missing}`);
    const known = publicKeys(appKeys);
    const own = derOf(createPublicKey(secret));
    if (!known.some((k) => derOf(k).equals(own))) throw new Error(`no app would take this: the public half of ${key} is not in ${appKeys.join(' or ') || 'any file'}`);

    // Two at once would clear away each other's files. A run that was ended from outside leaves it behind.
    const lock = join(out, '.lock');
    mkdirSync(out, { recursive: true });
    try {
        mkdirSync(lock);
    } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        throw new Error(`Another publish is at work in this folder. If none is, delete ${lock}`);
    }
    try {
        return await publishLocked({ dist, out, secret, known, asNew });
    } finally {
        rmSync(lock, { recursive: true, force: true });
    }
}

async function publishLocked({ dist, out, secret, known, asNew }) {
    const last = readPublished(out, known);
    const checkNewer = (number, before) => {
        if (before && number <= before.number) throw new Error('This client is not newer than the published one, so no app would take it. To go back to it on purpose, add --as-new');
    };
    const now = Math.floor(Date.now() / 1000);
    const work = join(out, 'work');
    rmSync(work, { recursive: true, force: true });
    try {
        const { buildId } = await prepare({ dist, out: work, ...(asNew && { number: now }) });
        const list = JSON.parse(readFileSync(join(work, 'app-shell.json'), 'utf8'));
        if (list.number > now + 60) throw new Error('index.html is from the future: set the clock, then build again');
        checkNewer(list.number, last);

        const files = join(out, 'files');
        mkdirSync(files, { recursive: true });
        for (const [path, file] of Object.entries(list.files)) {
            const bytes = readFileSync(join(work, 'client', path));
            if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error(`${path} changed while it was read`);
            const packed = gzipSync(bytes, { level: 9 });
            const smaller = packed.length < bytes.length;
            file.wire = smaller ? packed.length : bytes.length;
            put(join(files, file.sha256), bytes);
            if (smaller) put(join(files, `${file.sha256}.gz`), packed);
        }
        const bytes = Buffer.from(JSON.stringify(list));
        // The folder may have been written to from elsewhere meanwhile, by a copy for example.
        checkNewer(list.number, readPublished(out, known));
        // Last, so that the folder never names a file it does not have.
        put(join(out, 'build.json'), Buffer.concat([Buffer.from(`${sign('sha256', bytes, secret).toString('base64')}\n`), bytes]));

        const wanted = new Set([list, last].flatMap((l) => (l ? Object.values(l.files).map((f) => f.sha256) : [])));
        for (const name of readdirSync(files)) if (!wanted.has(name.replace(/\.gz$/, ''))) rmSync(join(files, name));
        const news = Object.values(list.files).filter((f) => !last || !Object.values(last.files).some((l) => l.sha256 === f.sha256));
        return { buildId, number: list.number, count: Object.keys(list.files).length, news: news.length, wire: news.reduce((sum, f) => sum + f.wire, 0) };
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
}

function put(file, bytes) {
    writeFileSync(`${file}.new`, bytes);
    renameSync(`${file}.new`, file);
}

export function newKey({ file, publicFile }) {
    for (let folder = dirname(resolve(file)); ; folder = dirname(folder)) {
        if (existsSync(join(folder, '.git'))) throw new Error(`The private key must be outside every repository, and ${folder} is one`);
        if (folder === dirname(folder)) break;
    }
    for (const place of [file, publicFile]) if (existsSync(place)) throw new Error(`${place} exists already`);
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    for (const place of [file, publicFile]) mkdirSync(dirname(resolve(place)), { recursive: true });
    writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
    writeFileSync(publicFile, publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx' });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const { values } = parseArgs({ options: {
        'new-key': { type: 'string' }, public: { type: 'string' },
        dist: { type: 'string' }, key: { type: 'string' }, out: { type: 'string' }, 'app-key': { type: 'string', multiple: true }, 'as-new': { type: 'boolean' },
    } });
    try {
        if (values['new-key'] && values.public) {
            newKey({ file: values['new-key'], publicFile: values.public });
            console.log(`Private key: ${resolve(values['new-key'])}\nKeep a copy of it somewhere safe: without it, installed apps get no newer client.\nPublic half: ${resolve(values.public)}`);
        } else if (values.dist && values.key && values.out) {
            const done = await publish({ dist: resolve(values.dist), out: resolve(values.out), key: values.key, appKeys: values['app-key'], asNew: values['as-new'] });
            console.log(`Client ${done.buildId}, number ${done.number}: ${done.count} files, ${done.news} of them new (${(done.wire / 1e6).toFixed(1)} MB to download)`);
        } else {
            console.error('Usage: node mobile/tools/publish.mjs --dist <built client> --key <private key file> --out <folder> [--app-key <public key file>] [--as-new]\n'
                + '       node mobile/tools/publish.mjs --new-key <private key file> --public <public key file>');
            process.exit(2);
        }
    } catch (error) {
        console.error(error.message);
        process.exit(1);
    }
}
