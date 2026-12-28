#!/usr/bin/env node
// Whether a release build still has what the page calls by name.
//
//   node mobile/tools/release-check.mjs <app-release.apk>
//
// On Windows dexdump cannot read an apk: unpack it and give classes.dex instead.
//
// A release is shortened and renamed (R8), a debug build is not. Capacitor finds a plugin's methods
// by their names and their annotation, so a rule that went missing shows only in a release.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const [apk] = process.argv.slice(2);
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
if (!apk || !sdk) {
    console.error('Usage: node mobile/tools/release-check.mjs <app-release.apk>, with ANDROID_HOME set');
    process.exit(2);
}
const tools = join(sdk, 'build-tools');
const newest = readdirSync(tools).toSorted((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
const dump = spawnSync(join(tools, newest, 'dexdump'), ['-a', apk], { encoding: 'utf8', maxBuffer: 1 << 30 });
if (dump.error || dump.status !== 0) {
    console.error(dump.error?.message ?? dump.stderr);
    process.exit(1);
}

const page = readFileSync(new URL('../../src/phoneApp.ts', import.meta.url), 'utf8');
// A form with files goes the browser's own way on Android (takesForms in src/phoneApp.ts).
const called = [.../METHODS[^=]*= \[([\s\S]*?)\]/.exec(page)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]).filter((name) => !name.startsWith('upload'));

// The annotations of a class are printed in a part of their own, before the part that names it: the number ties them.
const parts = dump.stdout.replaceAll('\r\n', '\n').split(/^(?=Class #\d+ )/m);
const numberOf = (part) => /^Class #\d+ /.exec(part)?.[0];
const number = numberOf(parts.find((part) => /Class descriptor\s*: 'Lcom\/terramentor\/app\/PhonePlugin;'/.test(part)) ?? '');
const plugin = parts.filter((part) => number && numberOf(part) === number).join('');
const annotated = new Set([...plugin.matchAll(/^Annotations on method #\d+ '(\w+)'\n((?:  .*\n)*)/gm)].filter(([, , notes]) => notes.includes('Lcom/getcapacitor/PluginMethod;')).map((m) => m[1]));
const gone = called.filter((name) => !annotated.has(name));
if (gone.length) {
    console.error(`The release has no plugin method ${gone.join(', ')} for the page to call`);
    process.exit(1);
}
console.log(`The release has the ${called.length} plugin methods the page calls`);
