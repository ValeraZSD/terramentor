// Finish the built files: the page's own boot scripts without their comments,
// then `tools/precompress.mjs` over everything.
//
// `closeBundle`, not `writeBundle`: the service worker is emitted by another
// plugin and the public/ directory is copied late, and both must be on disk
// before anything walks the tree.

import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { transformSync } from 'esbuild';
import { precompress } from './precompress.mjs';

// Copied from public/ as they are, so every page load fetched their comments, a
// third to two thirds of each file. Only comments and spacing go: they run before the app, in
// whatever browser opened the page, so no syntax is rewritten.
const BOOT_SCRIPTS = ['boot-guard.js', 'lang-boot.js', 'theme-boot.js'];

export function compressPlugin() {
    let outDir = 'dist';
    return {
        name: 'terramentor-precompress',
        apply: 'build',
        enforce: 'post',
        configResolved(config) {
            outDir = resolve(config.root, config.build.outDir);
        },
        closeBundle() {
            try {
                for (const name of BOOT_SCRIPTS) {
                    const file = join(outDir, name);
                    // Renamed into place: a write that stops halfway leaves the original whole.
                    writeFileSync(`${file}.tmp`, transformSync(readFileSync(file, 'utf8'), { minifyWhitespace: true, legalComments: 'none' }).code);
                    renameSync(`${file}.tmp`, file);
                }
                const { files, raw, br } = precompress(outDir);
                const kb = (n) => `${(n / 1024).toFixed(0)} kB`;
                console.log(`precompressed ${files} files — ${kb(raw)} → ${kb(br)} brotli`);
            } catch (err) {
                // Never fail a build over an optimisation: the server serves the
                // plain files when a twin is missing.
                console.warn(`precompress skipped: ${err.message}`);
            }
        },
    };
}
