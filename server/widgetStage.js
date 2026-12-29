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

/** Words after which a slash opens a pattern, not a division. */
const BEFORE_PATTERN = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'await', 'yield', 'instanceof']);

/**
 * The code with every comment, string, pattern and template text blanked out,
 * each character in its place: what is left of an `import` is a real one, not
 * a word in a sentence the page says.
 * @param {string} src
 */
function codeOnly(src) {
    const blank = (/** @type {string} */ s) => s.replace(/[^\n]/g, ' ');
    // Each reads one piece from where it stands. A string or a pattern ends with its line.
    const comment = /\/\/[^\n]*|\/\*(?:[^*]|\*(?!\/))*(?:\*\/)?/y;
    const string = /(["'])(?:\\[\s\S]|(?!\1)[^\\\n])*\1?/y;
    const pattern = /\/(?:\\.|\[(?:\\.|[^\]\\\n]){0,200}\]|[^/\\[\n]){1,1000}\/[a-z]*/y;
    const text = /(?:\\[\s\S]|\$(?!\{)|[^\\`$])*/y;
    const word = /[\p{ID_Continue}$]+/yu;
    /** @param {RegExp} re @param {number} at */
    const read = (re, at) => { re.lastIndex = at; return re.exec(src)?.[0] ?? ''; };
    /** Braces open inside each `${…}` we are in. @type {number[]} */
    const inside = [];
    /** For each `(` open, whether it is the head of an `if` or a loop: a slash after that head opens a pattern. @type {boolean[]} */
    const heads = [];
    let out = '', last = '', i = 0;
    const template = () => {
        const s = read(text, i);
        out += blank(s);
        i += s.length;
        if (src[i] === '`') { out += '`'; i++; last = '`'; }
        else if (i < src.length) { out += '${'; i += 2; inside.push(0); last = '{'; }
    };
    while (i < src.length) {
        const c = src[i];
        let piece = '';
        if (c === '/' && (piece = read(comment, i))) out += blank(piece);
        else if (c === '"' || c === "'") {
            piece = read(string, i);
            const closed = piece.length > 1 && piece.endsWith(c);
            out += c + blank(piece.slice(1, closed ? -1 : undefined)) + (closed ? c : '');
            last = c;
        } else if (c === '/' && (!last || BEFORE_PATTERN.has(last) || (/^[^\p{ID_Continue}$)\]"'`]/u.test(last) && last !== '++' && last !== '--')) && (piece = read(pattern, i))) {
            out += blank(piece);
            last = ')';
        } else if ((piece = read(word, i))) {
            out += piece;
            // A name after a dot is a property, whatever word it is: `o.if() / 2` divides.
            last = last === '.' ? 'a' : piece;
        }
        else if (c === '`') { out += c; i++; template(); continue; }
        else if (c === '}' && inside.length && !inside[inside.length - 1]) { inside.pop(); out += c; i++; template(); continue; }
        else {
            piece = c;
            out += c;
            if (inside.length && (c === '{' || c === '}')) inside[inside.length - 1] += c === '{' ? 1 : -1;
            if (c === '(') heads.push(/^(?:if|while|for|with)$/.test(last));
            if (c === ')' && heads.pop()) last = 'else';
            else if (/\S/.test(c)) last = (c === '+' || c === '-') && last === c && src[i - 1] === c ? c + c : c;
        }
        i += piece.length;
    }
    return out;
}

// After the word: `import x from '…'`, `import '…'`, `export … from '…'`, and
// `import('…')`. The bounds keep a text of nothing but such words quick to read.
const STATIC_IMPORT = /\s*(?:[\w$*{][^'"`;()]{0,2000}?\bfrom\s*)?(['"])( +)\1/y;
const EXPORT_FROM = /\s*(?:\{[^}]{0,2000}\}|\*(?:\s+as\s+[\w$]+)?)\s*from\s*(['"])( +)\1/y;
const DYNAMIC_IMPORT = /\s*\(\s*(['"`])( +)\1/y;

/**
 * Where a script names a module, and whether it can only run as one.
 * @param {string} code
 */
function importsIn(code) {
    const plain = codeOnly(code);
    /** @type {{ from: number, to: number }[]} */
    const names = [];
    let module = false;
    for (const m of plain.matchAll(/(?<![.\w$])(import|export)\b/g)) {
        const after = m.index + m[0].length;
        let before = m.index - 1;
        while (before >= 0 && /[^\S\n]/.test(plain[before])) before--;
        const starts = before < 0 || /[;}\n]/.test(plain[before]);
        const statement = m[1] === 'import' ? STATIC_IMPORT : EXPORT_FROM;
        if (starts && (m[1] === 'import' ? /^\s*[\w$*{'"]/ : /^\s*[*{]/).test(plain.slice(after, after + 200))) module = true;
        for (const re of [...(starts ? [statement] : []), ...(m[1] === 'import' ? [DYNAMIC_IMPORT] : [])]) {
            re.lastIndex = after;
            const found = re.exec(plain);
            if (!found) continue;
            const to = after + found[0].length - 1;
            names.push({ from: to - found[2].length, to });
            break;
        }
    }
    return { names, module };
}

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
 * Where a script opens. A comment or a text field is matched whole and has no
 * `script` group: an example of a script in one is never run. So is a tag with
 * quoted attributes, whose text may look like either.
 */
export const scriptOpenings = () => /<!--(?:-?>|[\s\S]*?(?:-->|$))|<(textarea|title|style)\b[^<>]{0,2000}(?<!\/)>[\s\S]*?(?:<\/\1\b|$)|(?<script><script\b[^<>]{0,2000}>)|<[a-z][^<>"']{0,500}(?:(?:"[^"]{0,2000}"|'[^']{0,2000}')[^<>"']{0,500}){1,60}>/gi;

/**
 * The `type` a script's opening tag gives, and where it stands in the tag.
 * Attributes are read whole: `data-type`, or a value that says `type=`, is not it.
 * @param {string} tag
 */
export function scriptType(tag) {
    for (const m of tag.matchAll(/(?<=[\s"'/])([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g)) {
        if (m[1].toLowerCase() === 'type') return { value: (m[2] ?? m[3] ?? m[4] ?? '').trim(), from: m.index, to: m.index + m[0].length };
    }
    return null;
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
    let out = '';
    let done = 0;
    // Only script text is read: the word in a sentence on the page is not an import.
    const opening = scriptOpenings();
    const closing = /<\/script\b/gi;
    for (let open; (open = opening.exec(html));) {
        const tag = open.groups?.script;
        if (!tag) continue;
        const start = closing.lastIndex = opening.lastIndex;
        const end = closing.exec(html)?.index;
        if (end === undefined) break;
        opening.lastIndex = end;
        // A shader or data kept in a script tag is not code of the page's.
        const type = scriptType(tag);
        if (type?.value && !/^(?:module|(?:text|application)\/(?:java|ecma)script)$/i.test(type.value)) continue;
        const code = html.slice(start, end);
        const { names, module } = importsIn(code);
        // A script that imports runs only as a module, whether or not it says so.
        out += html.slice(done, open.index) + (!module ? tag : type ? `${tag.slice(0, type.from)}type="module"${tag.slice(type.to)}` : `${tag.slice(0, -1)} type="module">`);
        done = start;
        for (const { from, to } of names) {
            const spec = code.slice(from, to);
            const name = stageModuleName(spec);
            // A module the build makes itself, from a blob, is its own business.
            if (MODULES.has(name)) modules.add(name);
            else if (!/^blob:/.test(name)) unknown.add(spec);
            out += html.slice(done, start + from) + name;
            done = start + to;
        }
    }
    out += html.slice(done);
    return { html: out, modules: [...modules], unknown: [...unknown] };
}

/**
 * The libraries (not add-ons) a list of modules needs.
 * @param {string[]} modules
 */
export function stageLibrariesOf(modules) {
    return STAGE_LIBRARIES.filter((lib) => modules.some((m) => m === lib || (lib === 'three' && m.startsWith(ADDON))));
}
