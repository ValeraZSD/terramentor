// three.js as one classic script, for the ```scene3d frame.
//
// A drawing's frame is an opaque-origin sandbox under `default-src 'none'`
// (renderScene3d.ts): it can run only the scripts written into its document,
// and a module script written there cannot import anything (no address to
// load, and no data: or blob: under its policy). three.js ships as ES modules
// only since the CommonJS build was dropped (0.18x), so it is bundled here
// into one IIFE that sets `window.THREE`, the shape p5 already has. The Vite
// plugin (tools/vite-plugin-three.mjs) serves this as `virtual:three-classic`,
// and tools/scene3d-gates.mjs builds the same text to run in a real browser.

import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** `{ code, inputs }`: the bundle's text and the absolute paths it was built from. */
export async function buildThreeClassic({ minify = true } = {}) {
    const out = await build({
        stdin: { contents: "export * from 'three';", resolveDir: repoRoot, loader: 'js' },
        bundle: true,
        format: 'iife',
        globalName: 'THREE',
        platform: 'browser',
        target: 'es2022',
        minify,
        write: false,
        metafile: true,
        legalComments: 'eof',
        logLevel: 'silent',
        absWorkingDir: repoRoot,
    });
    // Written into a <script> element: a `</script` in it would end the
    // element early and `<!--` changes how the rest is parsed. three.js holds
    // neither today; the escape keeps a later version safe if one ever does.
    const code = out.outputFiles[0].text.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
    return {
        code,
        inputs: Object.keys(out.metafile.inputs).filter((p) => !p.startsWith('<')).map((p) => resolve(repoRoot, p)),
    };
}
