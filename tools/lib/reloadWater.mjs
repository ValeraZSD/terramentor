// Bundles the water a reload is done behind (src/reloadWater/film.ts) into ONE
// plain script, `/reload-water.js`.
//
// A file of its own, not a part of the app: the page after a reload runs it
// before its first paint, when no module of the app has loaded, and a worker is
// started from the same address. The Vite plugin (tools/vite-plugin-reload-water.mjs)
// puts it in the build and serves it in development; tools/reload-water-gates.mjs
// runs the same bundle.

import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const RELOAD_WATER = 'reload-water.js';

export async function buildReloadWater({ minify = true } = {}) {
    const out = await build({
        entryPoints: [join(repoRoot, 'src', 'reloadWater', 'film.ts')],
        bundle: true,
        format: 'iife',
        platform: 'browser',
        target: 'es2020',
        minify,
        write: false,
        legalComments: 'none',
        logLevel: 'silent',
        absWorkingDir: repoRoot,
    });
    return out.outputFiles[0].text;
}
