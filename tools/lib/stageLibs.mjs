// The libraries a ```widget build may import, each as one classic script.
//
// The build's frame is an opaque-origin sandbox with no address to load from
// (server/sandboxFrame.js), so a library reaches it as text in its document.
// Each script here puts its modules into `window.__stage` by the name the build
// imports; widgetStage.ts then gives every name a module of its own through an
// import map, so the build writes plain `import * as THREE from 'three'`.
//
// The Vite plugin (tools/vite-plugin-stage.mjs) serves each as
// `virtual:stage/<name>`; tools/widget-stage-gates.mjs builds the same text.

import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { THREE_ADDONS } from '../../server/widgetStage.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);

/**
 * The world map, with Crimea in Ukraine. Natural Earth draws borders by who
 * holds the ground and files the peninsula under Russia; the international
 * border (UN General Assembly resolution 68/262) has it in Ukraine. It is a
 * polygon of its own in the data, so it is moved whole and dissolved into the
 * mainland. A later version of the data that no longer has it as one polygon
 * stops the build here instead of shipping the wrong map.
 */
export async function worldTopology() {
    const { mergeArcs, feature } = await import('topojson-client');
    const { geoContains } = await import('d3');
    const file = require.resolve('world-atlas/countries-50m.json');
    const topology = JSON.parse(readFileSync(file, 'utf8'));
    const countries = topology.objects.countries.geometries;
    const at = (id) => countries.findIndex((g) => g.id === id);
    const russia = countries[at('643')];
    const ukraine = countries[at('804')];
    const simferopol = [34.1, 44.95];
    const holds = (arcs) => geoContains(feature(topology, { type: 'Polygon', arcs }), simferopol);
    if (!geoContains(feature(topology, ukraine), simferopol)) {
        const crimea = russia.arcs.filter(holds);
        if (crimea.length !== 1 || russia.arcs.length < 2) throw new Error('world-atlas: Crimea is not one polygon of its own any more');
        russia.arcs = russia.arcs.filter((p) => p !== crimea[0]);
        const whole = mergeArcs(topology, [ukraine, { type: 'Polygon', arcs: crimea[0] }]);
        ukraine.type = whole.type;
        ukraine.arcs = whole.arcs;
    }
    return { topology, file };
}

const SOURCES = {
    three: () => "import * as core from 'three';\n"
        + THREE_ADDONS.map((a, i) => `import * as a${i} from 'three/examples/jsm/${a}';\n`).join('')
        + `export default { three: core, ${THREE_ADDONS.map((a, i) => `'three/addons/${a}': a${i}`).join(', ')} };`,
    d3: () => "import * as d3 from 'd3'; export default { d3 };",
    katex: () => "import katex from 'katex'; export default { katex: { default: katex, render: katex.render, renderToString: katex.renderToString } };",
    'matter-js': () => "import Matter from 'matter-js'; export default { 'matter-js': { default: Matter, ...Matter } };",
    world: () => `import { feature, mesh } from 'topojson-client';
        import topology from 'stage:world-data';
        const all = topology.objects.countries;
        const world = { countries: feature(topology, all), land: feature(topology, topology.objects.land), borders: mesh(topology, all, (a, b) => a !== b) };
        export default { world: { default: world, ...world } };`,
};

export const STAGE_BUNDLES = Object.keys(SOURCES);

/** KaTeX's stylesheet with its fonts written into it (woff2 only). */
function katexStyles() {
    const css = require.resolve('katex/dist/katex.min.css');
    return readFileSync(css, 'utf8').replace(/src:url\((fonts\/[\w-]+\.woff2)\)[^;}]*/g,
        (_all, font) => `src:url(data:font/woff2;base64,${readFileSync(join(dirname(css), font)).toString('base64')}) format("woff2")`);
}

/** `{ code, inputs }`: a library's classic script and the absolute paths it was built from. */
export async function buildStageLibrary(name, { minify = true } = {}) {
    const source = SOURCES[name];
    if (!source) throw new Error(`no stage library "${name}"`);
    const world = name === 'world' ? await worldTopology() : null;
    const out = await build({
        stdin: { contents: source(), resolveDir: repoRoot, loader: 'js' },
        bundle: true,
        format: 'iife',
        globalName: '__lib',
        platform: 'browser',
        target: 'es2022',
        minify,
        write: false,
        metafile: true,
        legalComments: 'eof',
        logLevel: 'silent',
        absWorkingDir: repoRoot,
        plugins: world ? [{
            name: 'world-data',
            setup(b) {
                b.onResolve({ filter: /^stage:world-data$/ }, (a) => ({ path: a.path, namespace: 'stage' }));
                b.onLoad({ filter: /.*/, namespace: 'stage' }, () => ({ contents: JSON.stringify(world.topology), loader: 'json' }));
            },
        }] : [],
    });
    const styles = name === 'katex'
        ? `(function(){var s=document.createElement('style');s.textContent=${JSON.stringify(katexStyles())};document.head.appendChild(s);})();`
        : '';
    // Kept out of the page's own names: the bundle is a function's local.
    const code = `(function(){${out.outputFiles[0].text}\nObject.assign(window.__stage=window.__stage||{},__lib.default);${styles}})();`
        // Written into a <script> element: see tools/lib/threeClassic.mjs.
        .replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
    return {
        code,
        inputs: [
            ...Object.keys(out.metafile.inputs).filter((p) => !p.startsWith('<') && !p.startsWith('stage:')).map((p) => resolve(repoRoot, p)),
            ...(world ? [world.file] : []),
        ],
    };
}
