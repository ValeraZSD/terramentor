/**
 * The stage a ```widget build runs on: what its document may import, and the
 * mark that says a stored build was written for it.
 *
 * One list for three readers: the server refuses an import the frame does not
 * have (`stageImports`, used by finalizeWidgetHtml), the bundler builds exactly
 * these modules (tools/lib/stageLibs.mjs), and the page hands a build only the
 * libraries it imports (src/components/visuals/widgetStage.ts).
 *
 * No imports: the client reads this file too.
 */

/** three.js add-ons in the frame, by their path under `three/addons/`. */
export const THREE_ADDONS = [
    'controls/OrbitControls.js', 'controls/TrackballControls.js', 'controls/DragControls.js',
    'postprocessing/EffectComposer.js', 'postprocessing/RenderPass.js', 'postprocessing/ShaderPass.js',
    'postprocessing/OutputPass.js', 'postprocessing/UnrealBloomPass.js', 'postprocessing/BokehPass.js',
    'postprocessing/AfterimagePass.js', 'postprocessing/OutlinePass.js', 'postprocessing/GTAOPass.js',
    'postprocessing/SMAAPass.js', 'postprocessing/FilmPass.js',
    'environments/RoomEnvironment.js',
    'geometries/RoundedBoxGeometry.js', 'geometries/ParametricGeometry.js', 'geometries/ConvexGeometry.js',
    'geometries/DecalGeometry.js',
    'objects/Sky.js', 'objects/Water.js', 'objects/Water2.js', 'objects/MarchingCubes.js', 'objects/Reflector.js',
    'objects/Lensflare.js',
    'renderers/CSS2DRenderer.js', 'renderers/CSS3DRenderer.js',
    'lines/Line2.js', 'lines/LineMaterial.js', 'lines/LineGeometry.js', 'lines/LineSegments2.js',
    'lines/LineSegmentsGeometry.js',
    'math/ImprovedNoise.js', 'math/SimplexNoise.js', 'math/MeshSurfaceSampler.js', 'math/Lut.js',
    'curves/CurveExtras.js',
    'shaders/FXAAShader.js', 'shaders/VignetteShader.js',
    'utils/BufferGeometryUtils.js',
];

/** The libraries by the name a build imports. `three` also carries its add-ons. */
export const STAGE_LIBRARIES = ['three', 'd3', 'katex', 'matter-js', 'world'];

const ADDON = 'three/addons/';
const MODULES = new Set([...STAGE_LIBRARIES, ...THREE_ADDONS.map((a) => ADDON + a)]);

// Written by the server right after the doctype. A build without it was made
// for the older frame (one inline script, recoloured by the host) and is still
// shown there.
const STAGE_MARK = '<!--stage:3-->';

/** @param {string} html */
export function markStageBuild(html) {
    return html.replaceAll(STAGE_MARK, '').replace(/^(?:\s*<!doctype[^>]*>)?/i, (/** @type {string} */ doctype) => doctype + STAGE_MARK);
}

/** @param {unknown} html */
export function isStageBuild(html) {
    return /^\s*(?:<!doctype[^>]*>)?<!--stage:3-->/i.test(String(html ?? ''));
}

// `import x from '…'`, `import '…'` and `export … from '…'` where a statement
// starts (so not in a comment's prose), and `import('…')` anywhere.
const SPECIFIER = /((?<=(?:^|[;}\n])\s*)(?:import\b\s*(?:[\w$*{][^'"`;()]*?\bfrom\s*)?|export\s*(?:\{[^}]*\}|\*(?:\s+as\s+[\w$]+)?)\s*from\s*)|(?<![.\w$])import\s*\(\s*)(['"`])([^'"`\n]+)\2/g;

/**
 * The bare name behind a CDN address or an alias a model writes from habit, or the name unchanged.
 * @param {string} specifier
 */
export function stageModuleName(specifier) {
    let s = String(specifier).trim();
    const cdn = /^(?:https?:)?\/\/(?:cdn\.jsdelivr\.net\/npm|unpkg\.com|esm\.sh|cdn\.skypack\.dev|esm\.run|ga\.jspm\.io\/npm:|cdnjs\.cloudflare\.com\/ajax\/libs)\/?(.+)$/i.exec(s);
    if (cdn) s = cdn[1].replace(/[?#].*$/, '').replace(/@v?\d[\w.-]*/, '').replace(/\/\+esm$/, '');
    const addon = /^three(?:\.js)?\/(?:addons|examples\/jsm)\/(.+?)(?:\.js)?$/.exec(s);
    if (addon) return `${ADDON}${addon[1]}.js`;
    if (!cdn) return s;
    if (/^three(?:\.js)?(?:\/|$)/.test(s)) return 'three';
    if (/^d3(?:\/|$)/.test(s)) return 'd3';
    if (/^katex(?:\/|$)/i.test(s) && !/\/contrib\//.test(s)) return 'katex';
    if (/^matter-js(?:\/|$)/.test(s)) return 'matter-js';
    return specifier;
}

/**
 * Only script text is read for imports: the word in a sentence on the page is not one.
 * @param {string} html
 * @param {(code: string) => string} edit
 */
function inScripts(html, edit) {
    return html.replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script\b[^>]*>)/gi, (/** @type {string} */ _all, /** @type {string} */ open, /** @type {string} */ body, /** @type {string} */ close) => {
        // A shader or data kept in a script tag is not code of the page's.
        const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(open)?.[1] ?? '';
        if (type && !/^(?:module|(?:text|application)\/(?:java|ecma)script)$/i.test(type)) return _all;
        const code = edit(body);
        // A script that imports runs only as a module, whether or not it says so.
        const module = /(?:^|[;}\n])\s*(?:import\b\s*[\w$*{'"]|export\b\s*[*{])/.test(code) && !type;
        return (module ? open.replace(/>$/, ' type="module">') : open) + code + close;
    });
}

/**
 * The document with every import written by the name the frame knows, and what
 * it imports. `unknown` names what the frame does not have.
 * @param {string} html
 */
export function stageImports(html) {
    /** @type {Set<string>} */
    const modules = new Set();
    /** @type {Set<string>} */
    const unknown = new Set();
    const out = inScripts(html, (code) => code.replace(SPECIFIER, (_all, head, quote, spec) => {
        const name = stageModuleName(spec);
        // A module the build makes itself, from a blob, is its own business.
        if (MODULES.has(name)) modules.add(name);
        else if (!/^blob:/.test(name) && !name.includes('${')) unknown.add(spec);
        return `${head}${quote}${name}${quote}`;
    }));
    return { html: out, modules: [...modules], unknown: [...unknown] };
}

/**
 * The libraries (not add-ons) a list of modules needs.
 * @param {string[]} modules
 */
export function stageLibrariesOf(modules) {
    return STAGE_LIBRARIES.filter((lib) => modules.some((m) => m === lib || (lib === 'three' && m.startsWith(ADDON))));
}
