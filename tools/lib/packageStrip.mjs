// Files in a packaged app's node_modules that nothing runs: source maps, type
// declarations, readmes, better-sqlite3's C sources (needed only to compile
// it again, and the package ships the compiled module), its compiled modules
// for the other platforms (eight ship, ~17 MB, one is loaded), and the browser
// builds of onnxruntime-web (130 of its 145 MB; Node loads three files). The
// image strips that last one too (`node packageStrip.mjs --engine`). Measured on the
// 1.6.0 nightly for Windows: 48.8 MB of maps, 9.7 MB of SQLite source, 7.1 MB
// of declarations and 2.7 MB of readmes in a 210 MB node_modules.
//
// Licence and notice files stay whatever their extension: the packages'
// licences ask for their text to travel with the code.

import { readdirSync, lstatSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KEEP_NAME = /^(licen[cs]e|licence|notice|copying|authors|patents)([.-]|$)/i;

/** The platform a package runs on, named as better-sqlite3 names its binaries
 *  (`win32-x64`, `linuxmusl-arm64`). The package runs the very Node that built
 *  it (build-desktop.mjs copies `process.execPath`), so that is the build's own
 *  platform. `musl` is true only for a Linux Node linked against musl. */
export function buildTarget(platform, arch, musl) {
    return `${platform === 'linux' && musl ? 'linuxmusl' : platform}-${arch}`;
}

/** A musl Node's report header names no glibc version. Asked on Linux only;
 *  with no report at all, the official (glibc) Node build is assumed. */
function runsOnMusl() {
    if (process.platform !== 'linux') return false;
    const header = process.report?.getReport?.()?.header;
    return Boolean(header) && !header.glibcVersionRuntime;
}

export const BUILD_TARGET = buildTarget(process.platform, process.arch, runsOnMusl());

/** What `import 'onnxruntime-web'` loads in Node: its entry, the engine's loader
 *  and the engine. Every other file of the package is a build for browsers. */
const ENGINE_FILES = new Set(['package.json', 'dist/ort.node.min.mjs', 'dist/ort-wasm-simd-threaded.mjs', 'dist/ort-wasm-simd-threaded.wasm']);
const ENGINE = 'onnxruntime-web/';

/** True when a path under node_modules (forward slashes, no leading
 *  `node_modules/`) is a file the app never reads. `target` is the platform
 *  the package runs on: better-sqlite3 (13 on) ships a compiled module for
 *  every platform in `prebuilds/<target>.node`, and only this one is loaded. */
export function strippable(rel, target = BUILD_TARGET) {
    const name = rel.slice(rel.lastIndexOf('/') + 1);
    if (KEEP_NAME.test(name)) return false;
    if (/^better-sqlite3\/(deps|src)\//.test(rel)) return true;
    if (rel === 'better-sqlite3/binding.gyp') return true;
    if (rel.startsWith(ENGINE)) return !ENGINE_FILES.has(rel.slice(ENGINE.length));
    if (/^better-sqlite3\/prebuilds\/[^/]+\.node$/.test(rel)) return name !== `${target}.node`;
    if (name.endsWith('.map')) return true;
    if (/\.d\.[cm]?ts$/.test(name)) return true;
    if (/\.(md|markdown)$/i.test(name)) return true;
    return false;
}

/** Throws when an installed onnxruntime-web lacks a file Node loads: a release that
 *  names them otherwise would be stripped down to nothing that runs. */
function engineIsWhole(nodeModules) {
    const dir = join(nodeModules, ENGINE);
    if (!existsSync(dir)) return;
    for (const f of ENGINE_FILES) if (!existsSync(join(dir, f))) throw new Error(`onnxruntime-web has no ${f}; refusing to strip it`);
}

/** Delete every strippable file under `nodeModules`; returns what went. Throws,
 *  deleting nothing, when better-sqlite3 ships no module for `target`: the
 *  strip would otherwise leave the package without its database driver. With
 *  `only`, a package's name, just that package is stripped. */
export function stripNodeModules(nodeModules, target = BUILD_TARGET, only = '') {
    engineIsWhole(nodeModules);
    const prebuilds = join(nodeModules, 'better-sqlite3', 'prebuilds');
    if (!only && existsSync(prebuilds) && !existsSync(join(prebuilds, `${target}.node`))) {
        throw new Error(`better-sqlite3 ships no prebuilds/${target}.node; refusing to strip the others`);
    }
    let files = 0;
    let bytes = 0;
    // Returns true when the folder is left empty, so it goes too.
    const walk = (dir, rel) => {
        let left = 0;
        for (const e of readdirSync(dir, { withFileTypes: true })) {
            const p = join(dir, e.name);
            const r = rel ? `${rel}/${e.name}` : e.name;
            if (e.isSymbolicLink()) { left++; continue; }
            if (e.isDirectory()) {
                if (walk(p, r)) rmSync(p, { recursive: true, force: true }); else left++;
                continue;
            }
            if (!strippable(r, target)) { left++; continue; }
            bytes += lstatSync(p).size;
            rmSync(p, { force: true });
            files++;
        }
        return left === 0;
    };
    walk(join(nodeModules, only), only);
    return { files, bytes };
}

// The Dockerfile's step: node packageStrip.mjs --engine <node_modules>
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--engine') {
    const { files, bytes } = stripNodeModules(process.argv[3], BUILD_TARGET, 'onnxruntime-web');
    console.log(`stripped ${files} browser files of onnxruntime-web (${(bytes / 1024 / 1024).toFixed(1)} MB)`);
}
