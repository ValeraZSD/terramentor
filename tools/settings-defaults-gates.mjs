#!/usr/bin/env node
/**
 * The endpoint Settings shows is the endpoint the server uses.
 *
 * With nothing saved, server/ai.js talks to `DEFAULT_OLLAMA_URL` or
 * `DEFAULT_OPENAI_BASE_URL`. Settings starts its two address fields on those
 * and shows them as the placeholder, from a copy in
 * src/components/settings/aiDefaults.ts (the page cannot import the server
 * module). The copy had drifted: Settings started on http://127.0.0.1:8888/v1,
 * one developer's llama-swap port, while the server fell back to another
 * address, so a fresh install displayed an endpoint it was not using and ticked
 * a preset chip for it.
 *
 * And ONE copy of each default in the page. The welcome screen's model step
 * carried the Ollama address as a second literal, which can drift exactly as
 * the first one did; any `:11434` outside aiDefaults.ts fails.
 *
 *   node tools/settings-defaults-gates.mjs
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.isAbsolute(rel) ? rel : path.join(ROOT, rel), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
    cond ? pass++ : fail++;
    console.log(`${cond ? '  ok  ' : ' FAIL '} ${name}${cond || !detail ? '' : `  — ${detail}`}`);
};
const constant = (src, name) => new RegExp(`const ${name} = '([^']+)'`).exec(src)?.[1] ?? null;

const server = read('server/ai.js');
const client = read('src/components/settings/aiDefaults.ts');
const settings = read('src/components/settings/AISettings.tsx');

for (const name of ['DEFAULT_OLLAMA_URL', 'DEFAULT_OPENAI_BASE_URL']) {
    const s = constant(server, name);
    const c = constant(client, name);
    ok(`server/ai.js declares ${name}`, !!s);
    ok(`aiDefaults.ts mirrors ${name} (${s})`, !!s && s === c, `server ${s}, page ${c}`);
}

// An address is typed only in the Connect dialog, and both
// its starting value and its placeholder come from the SERVER's own table of
// connection kinds (GET /api/ai/connections → `kinds`), so the page holds no
// address of its own to drift. Read off the files, so a literal typed back in
// fails.
const dialog = read('src/components/settings/connections/AddConnectionDialog.tsx');
const kindsSrc = read('server/aiConnections.js');
ok('the Connect dialog starts the address field on the server\'s default for that kind',
    /setAddress\([^)]*kinds\?\.\[/.test(dialog) && /placeholder=\{kinds\?\.\[kind\]\?\.baseUrl\}/.test(dialog));
ok('…and holds no address literal of its own', !/['"`]https?:\/\/(127\.0\.0\.1|localhost)/.test(dialog));
ok('the Ollama kind\'s address IS the server default, not a copy of it', /ollama:\s*\{\s*baseUrl:\s*DEFAULT_OLLAMA_URL/.test(kindsSrc));
ok('the Settings panel names no address at all', !/https?:\/\//.test(settings.replace(/https:\/\/ollama\.com\/library/g, '')));

// No developer's private port anywhere in the page. 8888 is llama-swap as one
// machine runs it; llama-swap's own default is 8080.
const walk = (dir) => readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? (f === 'locales' ? [] : walk(p)) : /\.(ts|tsx)$/.test(f) ? [p] : [];
});
const privatePort = walk(path.join(ROOT, 'src')).filter((f) => /127\.0\.0\.1:8888|localhost:8888/.test(read(f)));
ok('no source file names 127.0.0.1:8888', privatePort.length === 0, privatePort.map((f) => path.relative(ROOT, f)).join(', '));

// ONE copy of the Ollama default in the page: every other file imports it.
// Matched on the port, so `localhost:11434` or a trailing slash is a copy too.
const ollamaPort = /:(\d+)\/?$/.exec(constant(client, 'DEFAULT_OLLAMA_URL') || '')?.[1];
const copies = ollamaPort ? walk(path.join(ROOT, 'src'))
    .filter((f) => path.basename(f) !== 'aiDefaults.ts')
    .filter((f) => new RegExp(`(127\\.0\\.0\\.1|localhost|\\[::1\\]):${ollamaPort}\\b`).test(read(f))) : ['(no port read)'];
ok(`no second literal copy of the Ollama default (:${ollamaPort}) outside aiDefaults.ts`, copies.length === 0,
    copies.map((f) => path.relative(ROOT, f)).join(', '));

// Two kinds at one address would be one connection twice — except a ChatGPT
// plan, which shares api.openai.com with an API key and is told apart by its
// protocol (`format`). So the pair (address, protocol) must be distinct.
const kindRows = [...kindsSrc.matchAll(/^\s+\w+: \{ baseUrl: ([^,]+),([^\n]*)\},?$/gm)]
    .map((m) => `${m[1]}|${/format: '(\w+)'/.exec(m[2])?.[1] ?? ''}`);
ok('every connection kind is a distinct address and protocol', kindRows.length >= 6 && new Set(kindRows).size === kindRows.length,
    kindRows.join(' '));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
