#!/usr/bin/env node
/**
 * Type-checks the server. Part of `npm run check`.
 *
 *   node tools/check-server-types.mjs          fail on a type error in any checked file
 *   node tools/check-server-types.mjs --tidy   also take finished files off the list
 *
 * Every file in `server/` is checked, a new one from its first line, except those
 * named in tools/unchecked-server-files.txt. The files stay plain JavaScript; where
 * TypeScript cannot work out a type, a JSDoc comment says it.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { judge, readList } from './lib/serverTypes.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const listFile = join(root, 'tools', 'unchecked-server-files.txt');
const text = readFileSync(listFile, 'utf8');
const unchecked = readList(text);

const tsc = join(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin', 'tsc');
const run = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.server.json', '--pretty', 'false'],
    { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const { errors, broken, clean } = judge(run.stdout ?? '', run.status, unchecked);

if (broken) {
    console.error(`TypeScript did not check the server (exit ${run.status}).\n${run.error?.message ?? ''}${run.stdout ?? ''}${run.stderr ?? ''}`);
    process.exit(1);
}
for (const e of errors) console.error(e);

const done = clean.filter((f) => existsSync(join(root, f)));
if (process.argv.includes('--tidy')) {
    const out = new Set(clean);
    writeFileSync(listFile, text.split('\n').filter((l) => !out.has(l.trim())).join('\n'));
    console.log(`${clean.length} taken off the list.`);
} else if (done.length) {
    console.log(`${done.length} listed ${done.length === 1 ? 'file has' : 'files have'} no type errors left; --tidy takes them off the list.`);
}
if (errors.length) {
    console.error(`\n${errors.length} type ${errors.length === 1 ? 'error' : 'errors'} in the server. CONTRIBUTING.md, "Type-checked server files", says how to give a value its type.`);
    process.exit(1);
}
console.log(`Server types: no errors. ${unchecked.length - clean.length} files are still on the list.`);
