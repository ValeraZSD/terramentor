// Bundles the phone's study engine (src/offline/engine/) into ONE worker file:
// the server's own study routes over SQLite's WebAssembly build.
//
// The server's modules are taken as they are. What a phone has not is replaced
// here, by name, in three ways:
//   - a server module in COMPUTER_ONLY becomes a generated one with the same
//     exports. What `engine/off/<name>.js` defines is used; a number or a text
//     is copied; anything else throws NeedsComputer when it is used;
//   - `node:` modules: five are written for the browser (`engine/node/`), the
//     rest throw in the same way;
//   - packages: only PACKAGES go in.
// A package that is on none of these lists fails the build, and so does a
// module in COMPUTER_ONLY that nothing asks for any more. Any other server
// module comes along: tools/study-engine-gates.mjs runs the file this returns
// and holds it to a size.

import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENGINE = join('src', 'offline', 'engine');

/** Server modules the phone goes without: models, files, the network, tasks, sync, sign-in, uploads. */
export const COMPUTER_ONLY = new Set([
    'activityLog', 'ai', 'aiJobs', 'ankiImport', 'atlas', 'courseUpdate', 'creationCalls', 'documentAssets', 'embeddings',
    'extract', 'feedGen', 'httpBody', 'linkReader', 'lookBack', 'netSafety', 'nodeEmbeddings', 'paths', 'photoMarks', 'searchBackends', 'searchWords', 'settingsTools', 'spokenLines', 'storageRoom',
    'syncChanges', 'tasks', 'vaultBlobs', 'vaultStorage', 'version', 'visualAuthor',
]);
/** Packages that go into the engine, and those that are replaced (`engine/off/<name>.js`, or absent with these names). */
const PACKAGES = new Set(['@sqlite.org/sqlite-wasm', 'json5', 'ts-fsrs', 'ts-fsrs/models/fsrs-7']);
const ABSENT_PACKAGES = { multer: ['default'], '@napi-rs/canvas': ['createCanvas', 'loadImage'] };

const BUILTINS = new Set(builtinModules.filter(m => !m.startsWith('_')));
const slashed = (p) => p.replace(/\\/g, '/');

/** What a module exports, by name, without running it. */
async function exportsOf(file) {
    const out = await build({ entryPoints: [file], bundle: false, write: false, format: 'esm', metafile: true, outdir: 'out', logLevel: 'silent', absWorkingDir: repoRoot });
    return Object.values(out.metafile.outputs)[0].exports;
}

const LITERAL = /^export const (\w+) = (-?[\d_.]+|'[^'\\\n]*'|"[^"\\\n]*");/gm;

/** A module with the exports `names` that has nothing of the real one but `off/<name>.js` and plain values. */
async function standIn(name, names, source = '') {
    const off = join(repoRoot, ENGINE, 'off', `${name}.js`);
    const made = existsSync(off) ? await exportsOf(off) : [];
    const stale = made.filter(n => !names.includes(n));
    if (stale.length) throw new Error(`${slashed(ENGINE)}/off/${name}.js has ${stale.join(', ')}, which the module it stands in for does not export`);
    const values = Object.fromEntries([...source.matchAll(LITERAL)].map(([, n, v]) => [n, v]));
    const rest = names.filter(n => !made.includes(n));
    const missing = rest.filter(n => !(n in values));
    return {
        contents: [
            made.length ? `export { ${made.join(', ')} } from ${JSON.stringify(slashed(off))};` : '',
            ...rest.filter(n => n in values).map(n => `export const ${n} = ${values[n]};`),
            missing.length ? `import { absent } from ${JSON.stringify(slashed(join(repoRoot, ENGINE, 'needsComputer.js')))};` : '',
            ...missing.map((n, i) => `const _${i} = /* @__PURE__ */ absent(${JSON.stringify(`${name}.${n}`)});`),
            missing.length ? `export { ${missing.map((n, i) => `_${i} as ${n}`).join(', ')} };` : '',
        ].join('\n'),
        absent: missing.map(n => `${name}.${n}`),
        off,
    };
}

/** The library's tables, indexes and triggers as this version of the server makes them (tools/lib/studySchema.mjs). */
function schemaOf() {
    return new Promise((done, fail) => {
        const child = spawn(process.execPath, [join(repoRoot, 'tools', 'lib', 'studySchema.mjs')], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        let out = '', err = '';
        child.stdout.on('data', d => { out += d; });
        child.stderr.on('data', d => { err += d; });
        child.on('error', fail);
        child.on('close', code => (code === 0 ? done(out.slice(out.indexOf('{'))) : fail(new Error(`the study engine's schema could not be made: ${err.slice(-2000)}`))));
    });
}

/**
 * `{ code, wasm, inputs, absent, modules }`: the worker's text, SQLite's file,
 * the absolute paths it was made of, what throws in it, and the server
 * modules in it.
 */
export async function buildStudyEngine({ minify = true } = {}) {
    const schemaText = await schemaOf();
    const absent = [];
    const watched = [];
    const met = new Set();
    const plugin = {
        name: 'study-engine',
        setup(b) {
            b.onResolve({ filter: /^engine:schema$/ }, () => ({ path: 'schema', namespace: 'schema' }));
            b.onLoad({ filter: /.*/, namespace: 'schema' }, () => ({ contents: schemaText, loader: 'json' }));

            b.onResolve({ filter: /.*/ }, async (args) => {
                if (args.kind === 'entry-point' || args.pluginData === 'real') return undefined;
                const { path } = args;
                if (!/^(\.|\/|[A-Za-z]:)/.test(path)) {
                    const builtin = path.replace(/^node:/, '');
                    if (BUILTINS.has(builtin)) {
                        const written = join(repoRoot, ENGINE, 'node', `${builtin}.js`);
                        return existsSync(written) ? { path: written } : { path: builtin, namespace: 'builtin' };
                    }
                    // What a package brings along is its own.
                    if (PACKAGES.has(path) || /[\\/]node_modules[\\/]/.test(args.importer)) return undefined;
                    if (path in ABSENT_PACKAGES) return { path, namespace: 'package' };
                    return { errors: [{ text: `The study engine would take in the package "${path}": decide in tools/lib/studyEngine.mjs what a phone does without it` }] };
                }
                const file = resolve(args.resolveDir, path);
                if (dirname(file) !== join(repoRoot, 'server')) return undefined;
                const name = basename(file, '.js');
                if (name === 'database') return { path: join(repoRoot, ENGINE, 'database.js') };
                return COMPUTER_ONLY.has(name) ? { path: file, namespace: 'computer' } : undefined;
            });

            const load = async (name, names, source) => {
                const s = await standIn(name, names, source);
                absent.push(...s.absent);
                if (existsSync(s.off)) watched.push(s.off);
                return { contents: s.contents, resolveDir: repoRoot, loader: 'js' };
            };
            b.onLoad({ filter: /.*/, namespace: 'computer' }, async ({ path }) => {
                watched.push(path);
                met.add(basename(path, '.js'));
                return load(basename(path, '.js'), await exportsOf(path), readFileSync(path, 'utf8').replace(/\r\n/g, '\n'));
            });
            b.onLoad({ filter: /.*/, namespace: 'builtin' }, async ({ path }) => load(path, Object.keys(await import(`node:${path}`)).filter(n => /^[\w$]+$/.test(n))));
            b.onLoad({ filter: /.*/, namespace: 'package' }, ({ path }) => load(path, ABSENT_PACKAGES[path]));
        },
    };
    const out = await build({
        entryPoints: [join(repoRoot, ENGINE, 'worker.js')],
        bundle: true,
        format: 'iife',
        platform: 'browser',
        target: 'es2022',
        inject: [join(repoRoot, ENGINE, 'env.js')],
        // Addresses beside a module: SQLite is handed its file, and nothing else here opens one.
        define: { 'import.meta.url': '"file:///engine.js"' },
        plugins: [plugin],
        minify,
        write: false,
        metafile: true,
        legalComments: 'eof',
        logLevel: 'silent',
        absWorkingDir: repoRoot,
    });
    const unmet = [...COMPUTER_ONLY].filter(name => !met.has(name));
    if (unmet.length) throw new Error(`Nothing in the study engine asks for ${unmet.join(', ')}: take it off COMPUTER_ONLY in tools/lib/studyEngine.mjs, with its file in engine/off/`);
    const inputs = Object.keys(out.metafile.inputs).filter(p => !/^\w+:/.test(p) || /^[A-Za-z]:[\\/]/.test(p));
    return {
        code: out.outputFiles[0].text,
        wasm: readFileSync(fileURLToPath(import.meta.resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm'))),
        inputs: [...inputs.map(p => resolve(repoRoot, p)), ...watched, join(repoRoot, 'server', 'database.js')],
        absent: absent.sort(),
        modules: inputs.filter(p => p.startsWith('server/')).sort(),
        metafile: out.metafile,
    };
}
