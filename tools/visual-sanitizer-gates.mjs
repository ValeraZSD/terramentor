// tools/visual-sanitizer-gates.mjs — the mechanical layer under the visual specs.
//
// Run:  node tools/visual-sanitizer-gates.mjs
//
// WHY. This repo's standing preference is a deterministic repair over a model
// round-trip: a sanitizer that fixes a class of mistake fixes it for every
// model, for free, forever, while a repair prompt fixes one instance and bills
// for it. These are the assertions for the fixes that are pure arithmetic over
// a spec — no DOM, no model, no network, so they can be asserted at all.
//
// The case that earned this file: a Doppler lesson's chart died with
// `Unrecognized signal name: "vs"`. Vega's expression language has no bare
// field references — an unqualified name is looked up as a SIGNAL — and the
// model had written `"calculate": "440*(343/(343-vs))"` one line under
// `"sequence": {…, "as": "vs"}`. The field name is declared in the spec itself,
// so this is not an ambiguity the app has to ask a model about.

import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const scratch = mkdtempSync(join(tmpdir(), 'visual-sanitizer-gates-'));
const out = join(scratch, 'vega.mjs');
await esbuild.build({
    entryPoints: [fileURLToPath(new URL('../src/components/visuals/sanitizeVega.ts', import.meta.url))],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'silent',
});
const { default: normalizeVegaLite, qualifyDatumFields, findUnboundEncodingField, sanitizeVegaExpression } = await import(pathToFileURL(out).href);

// The two sanitizers that read text and the one that reads a drawing, bundled
// the same way. The drawing's needs a DOM: a jsdom stands in for the page.
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><body></body>');
for (const k of ['window', 'document', 'DOMParser', 'XMLSerializer', 'Node', 'NodeFilter', 'SVGElement', 'CSSStyleSheet']) {
    globalThis[k] = k === 'window' ? dom.window : dom.window[k];
}
const bundle = async (src, name) => {
    const outfile = join(scratch, name);
    await esbuild.build({
        entryPoints: [fileURLToPath(new URL(src, import.meta.url))],
        bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
    });
    return import(pathToFileURL(outfile).href);
};
const svgAnim = await bundle('../src/components/visuals/sanitizeSvgAnim.ts', 'svg-anim.mjs');
const { sanitizeMermaid } = await bundle('../src/components/visuals/sanitizeMermaid.ts', 'mermaid.mjs');

let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
    if (ok) { pass++; console.log(`  ok    ${name}`); }
    else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};
const section = (name) => console.log(`\n${name}`);

section('Vega — a declared field referenced bare is a field, not a signal');
{
    // The exact spec that failed on screen, reduced to its load-bearing parts.
    const screenshot = {
        mark: 'line',
        data: { sequence: { start: -300, stop: 300, step: 10, as: 'vs' } },
        transform: [{ calculate: '440*(343/(343-vs))', as: 'f_obs' }],
        encoding: {
            x: { field: 'vs', type: 'quantitative', title: 'Source speed (m/s)' },
            y: { field: 'f_obs', type: 'quantitative', title: 'Observed frequency (Hz)' },
        },
    };
    const fixed = normalizeVegaLite(structuredClone(screenshot));
    check('the sequence field is bound in the calculate that uses it',
        fixed.transform[0].calculate === '440*(343/(343-datum.vs))', fixed.transform[0].calculate);

    // A field a transform PRODUCES is a field too, for every later expression.
    const chained = {
        mark: 'line',
        data: { sequence: { start: 0, stop: 10, step: 1, as: 'x' } },
        transform: [{ calculate: 'x * 2', as: 'y' }, { calculate: 'y + 1', as: 'z' }],
        encoding: { x: { field: 'x', type: 'quantitative' }, y: { field: 'z', type: 'quantitative' } },
    };
    const chainedOut = normalizeVegaLite(structuredClone(chained));
    check('a transform output is bound in a later expression',
        chainedOut.transform[0].calculate === 'datum.x * 2' && chainedOut.transform[1].calculate === 'datum.y + 1',
        JSON.stringify(chainedOut.transform));

    // Keys of inline `values` are fields as well.
    const inline = {
        mark: 'bar',
        data: { values: [{ year: 2020, sales: 5 }, { year: 2021, sales: 8 }] },
        transform: [{ filter: 'sales > 6' }],
        encoding: { x: { field: 'year', type: 'ordinal' }, y: { field: 'sales', type: 'quantitative' } },
    };
    check('an inline data key is bound inside a filter',
        normalizeVegaLite(structuredClone(inline)).transform[0].filter === 'datum.sales > 6');

    // AND THE OTHER HALF: this may only ever bind a name the data can satisfy.
    // A pass that qualified anything that looked like an identifier would break
    // every function call and every constant in the language.
    const fields = new Set(['vs', 'x', 'sin']);
    const table = [
        ['440*(343/(343-vs))', '440*(343/(343-datum.vs))', 'a bare field is qualified'],
        ['datum.vs * 2', 'datum.vs * 2', 'an already-qualified reference is untouched'],
        ['parent.vs', 'parent.vs', 'a reference through any other object is untouched'],
        ['sin(x)', 'sin(datum.x)', 'a function call keeps its name, its argument is qualified'],
        ['sin(vs) + cos(vs)', 'sin(datum.vs) + cos(datum.vs)', 'every occurrence is qualified'],
        ["format(vs, '.2f') + ' vs '", "format(datum.vs, '.2f') + ' vs '", 'a field name inside a string literal is left alone'],
        ['pow(x,2) + PI', 'pow(datum.x,2) + PI', 'a constant is not a field'],
        ['unknown * 3', 'unknown * 3', 'a name the spec never declares is left alone'],
        ['x', 'datum.x', 'a whole expression that is one field'],
    ];
    for (const [input, want, why] of table) {
        const got = qualifyDatumFields(input, fields);
        check(why, got === want, `${JSON.stringify(input)} → ${JSON.stringify(got)}`);
    }

    check('nothing is rewritten when the spec declares no fields',
        qualifyDatumFields('a + b', new Set()) === 'a + b');

    // A spec whose data source is a URL declares no field names here, so a bare
    // reference stays as written — guessing would be the cardinal sin.
    const remote = {
        mark: 'line',
        data: { url: 'https://example.invalid/d.json' },
        transform: [{ calculate: 'value * 2', as: 'doubled' }],
        encoding: { y: { field: 'doubled', type: 'quantitative' } },
    };
    check('an unknowable schema leaves an unrecognised name alone',
        normalizeVegaLite(structuredClone(remote)).transform[0].calculate === 'value * 2');
}

section('Vega — an exponent keeps the function it applies to');
{
    // `Math.sin(x) ** 2`: the operand could not include the function name, so
    // the paren group matched alone and the result was `sinpow((x),2)`, an
    // unknown function that sent the commonest "sin squared" to the repair loop.
    const table = [
        ['Math.sin(x) ** 2', 'pow(sin(x),2)', 'a call on the left'],
        ['2 ** Math.cos(x)', 'pow(2,cos(x))', 'a call on the right'],
        ['abs(x - 1) ** 2 + 3', 'pow(abs(x - 1),2) + 3', 'a call with spaces inside, and a tail'],
        ['x ** 2', 'pow(x,2)', 'a plain identifier'],
        ['datum.a ** (b+1)', 'pow(datum.a,(b+1))', 'a field and a paren group'],
        ['(a+b) ** 2', 'pow((a+b),2)', 'a bare paren group'],
        ['3 ** 2', 'pow(3,2)', 'two numbers'],
    ];
    for (const [input, want, why] of table) {
        const got = sanitizeVegaExpression(input);
        check(why, got === want, `${JSON.stringify(input)} → ${JSON.stringify(got)}`);
    }
}

section('Vega — a chart cannot set how it is drawn');
{
    // vega-embed lets usermeta.embedOptions win over the app's own options, and
    // parses the version in $schema with a semver that is slow on "vvvv…".
    const out = normalizeVegaLite({
        $schema: `https://vega.github.io/schema/vega-lite/${'v'.repeat(16_000)}.json`,
        usermeta: { embedOptions: { ast: false, actions: true } },
        mark: 'bar', title: 'Kept', data: { values: [{ a: 1 }] }, encoding: { x: { field: 'a', type: 'quantitative' } },
    });
    check('its usermeta, whose embedOptions would switch the interpreter off, is dropped', !('usermeta' in out), JSON.stringify(out.usermeta));
    check('its $schema is dropped', !('$schema' in out), String(out.$schema).slice(0, 60));
    check('…and the chart itself is kept', out.mark === 'bar' && out.title === 'Kept' && out.data?.values?.length === 1 && out.encoding?.x?.field === 'a', JSON.stringify(out));
    const renderer = readFileSync(new URL('../src/components/visuals/renderVega.ts', import.meta.url), 'utf8');
    check('the renderer names the Vega-Lite schema itself, whatever the chart said', /\n\s*spec\.\$schema = 'https:\/\/vega\.github\.io\/schema\/vega-lite\/v6\.json';/.test(renderer));
}

section('Vega — a dollar sign is only removed from maths');
{
    // Two currency signs in one title paired up and everything between them,
    // the unit included, lost its delimiters: "Cost (M) vs revenue (K)".
    const title = (t) => normalizeVegaLite({ mark: 'bar', title: t, data: { values: [{ a: 1 }] }, encoding: { x: { field: 'a', type: 'quantitative' } } }).title;
    const table = [
        ['Cost ($M) vs revenue ($K)', 'Cost ($M) vs revenue ($K)', 'two units in one title are left alone'],
        ['$5 and $10', '$5 and $10', 'two prices are left alone'],
        ['Price in $ per kg ($/kg)', 'Price in $ per kg ($/kg)', 'a bare dollar sign is left alone'],
        ['Speed $v_0$ over time', 'Speed v_0 over time', 'control: a subscript is maths'],
        ['Energy $E = mc^2$', 'Energy E = mc^2', 'control: a superscript is maths'],
        ['Angle $\\theta$ (rad)', 'Angle \\theta (rad)', 'control: a LaTeX command is maths'],
        ['$x$ against $t$', 'x against t', 'control: a single-letter symbol is maths'],
        ['Sum $x + y$', 'Sum x + y', 'a sum is maths'],
        ['Output $f(x)$', 'Output f(x)', 'a function call is maths'],
        ['Fit $a=b$', 'Fit a=b', 'an equation is maths'],
        ['Count $n=5$', 'Count n=5', 'an equation with a number is maths'],
        ['Slope $2x$', 'Slope 2x', 'a coefficient and a symbol is maths'],
        ['Revenue ($) vs cost_per_unit ($)', 'Revenue ($) vs cost_per_unit ($)', 'two empty currency signs around an underscore name are left alone'],
    ];
    for (const [input, want, why] of table) {
        const got = title(input);
        check(why, got === want, `${JSON.stringify(input)} → ${JSON.stringify(got)}`);
    }
}

section('Mermaid — a header above the diagram does not hide its kind');
{
    // `%%{init}%%`, a `%%` comment and `---` front matter are all supported,
    // and each one made the first non-blank line something other than
    // `flowchart`, so label quoting was skipped and `A[f(x)]` failed to parse.
    const quoted = 'A["f(x)"] --> B';
    const header = {
        directive: '%%{init: {"flowchart": {"curve": "basis"}}}%%',
        comment: '%% a note about (this)',
        frontMatter: '---\ntitle: Demo (draft)\nconfig:\n  flowchart:\n    curve: basis\n---',
        multiLine: '%%{init: {\n  "flowchart": {"curve": "basis"}\n}}%%',
        blanks: '\n\n%% one\n\n%% two',
    };
    for (const [name, head] of Object.entries(header)) {
        const got = sanitizeMermaid(`${head}\nflowchart TD\n  A[f(x)] --> B`);
        check(`[${name}] a flowchart under it still has its labels quoted`, got.includes(quoted), got);
        check(`control: [${name}] and the header is passed through exactly as written`, got.startsWith(head), got);
    }
    const seq = `${header.directive}\nsequenceDiagram\n  A->>B: f(x)`;
    check('control: a sequence diagram under a header is not touched', sanitizeMermaid(seq) === seq, sanitizeMermaid(seq));
    check('control: no header: unchanged behaviour', sanitizeMermaid('flowchart TD\n  A[f(x)] --> B').includes(quoted));
}

section('SVG animation — a stylesheet reference to the drawing\'s own #id survives');
{
    // A browser serialises `fill: url(#g)` back as `url("#g")`, and the pattern
    // that tested the character after an optional quote backtracked to "no
    // quote" and turned the quoted fragment into `none`: the gradient, marker or
    // clip silently disappeared. Attribute values are checked as written.
    const scene = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300">${inner}<circle cx="10" cy="10" r="5"><animate attributeName="cx" values="10;50;10" dur="2s" repeatCount="indefinite"/></circle></svg>`;
    const run = (inner) => new XMLSerializer().serializeToString(svgAnim.sanitizeAnimatedSvg(scene(inner)));
    for (const ref of ['url(#g)', 'url("#g")', "url('#g')", 'url( #g)', 'url( "#g")', "url( '#g' )"]) {
        const got = run(`<rect width="5" height="5" fill="${ref.replace(/"/g, '&quot;')}"/>`);
        check(`fill=${ref} is kept`, /fill="url\(\s*(&quot;|')?#g(&quot;|')?\s*\)"/.test(got), got);
    }
    const sheet = run('<style>rect { fill: url("#g"); stroke: url(\'#g\') }</style><rect width="5" height="5"/>');
    check('a quoted fragment in a stylesheet is kept', /fill:\s*url\(["']?#g["']?\)/.test(sheet) && /stroke:\s*url\(["']?#g["']?\)/.test(sheet), sheet);
    // And it is still the same boundary: nothing off-document gets through.
    for (const ref of ['url(https://tracker.example/p.svg#g)', 'url("https://tracker.example/p.svg#g")', "url('//tracker.example/p')", 'url( "http://tracker.example/p")', 'url("data:image/svg+xml,x#g")']) {
        const got = run(`<rect width="5" height="5" fill="${ref.replace(/"/g, '&quot;')}"/>`) + run(`<style>rect { fill: ${ref} }</style><rect width="5" height="5"/>`);
        check(`control: ${ref} is still refused`, !/tracker\.example|data:image/.test(got), got);
    }
    // The browser reads an escape as the letter it stands for, and closes a
    // bracket left open at the end of the value.
    for (const ref of ['\\75rl(https://tracker.example/p)', 'u\\72 l(https://tracker.example/p)', '\\55&#13;&#10;RL(https://tracker.example/p)', '\\url(https://tracker.example/p)', '\\69mage-set(&quot;https://tracker.example/p&quot; 1x)', 'url(https://tracker.example/p', 'url(&quot;https://tracker.example/p']) {
        const got = run(`<rect width="5" height="5" filter="${ref}"/><rect width="5" height="5" style="background-image: ${ref}"/><rect width="5" height="5"><set attributeName="fill" to="${ref}"/></rect>`);
        check(`${ref} names no address in an attribute, a style or an animation`, !/tracker\.example/.test(got), got);
    }
    const kept = run('<style>:root { --u: \\75rl(https://tracker.example/p); --w: \\69mage-set("https://tracker.example/p" 1x); --c: red } rect { fill: var(--c); stroke: var(--none, \\75 rl(https://tracker.example/p)) }</style><rect width="5" height="5"/>');
    check('a stylesheet value kept as written names no address either, and the rest of the sheet stays', !/tracker\.example/.test(kept) && kept.includes('var(--c)'), kept);
    // A quoted keyframes name and an escaped variable name can hold a whole rule.
    const named = run('<style>@keyframes "a{}body{background-image:\\\\75rl(https://tracker.example/p)}@keyframes b" { from { opacity: 0 } } rect { --a\\}body\\{fill\\:\\\\75rl\\(https\\:tracker.example\\): 1; fill: red }</style><rect width="5" height="5"/>');
    check('…nor does a name that holds a rule', !/tracker\.example/.test(named) && named.includes('fill: red'), named);
    const cut = run('<style>rect { --a: "url(x"; fill: red } rect:is(a) { --b: "} body { background: red } /*"; }</style><rect width="5" height="5"/>');
    check('…and a reference inside quotes does not cut the sheet open', cut.includes('fill: red') && /--b: "\} body/.test(cut) && !cut.includes('url('), cut);
    const label = run('<rect width="5" height="5" aria-label="\\alpha to \\beta" style="fill: red"/>');
    check('control: a backslash that names no address is kept', label.includes('\\alpha to \\beta'), label);
}

section('SVG animation — a relative font size in a stylesheet is left alone');
{
    // Only a bare number or px is a user unit. `0.8em` was read as 0.8 units,
    // raised to the floor and left in front of its real unit (`12pxem`), which
    // the browser drops, along with the size the author meant.
    const parse = (css) => new DOMParser().parseFromString(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300"><style>${css}</style><text x="5" y="20">label</text></svg>`,
        'image/svg+xml').documentElement;
    const keep = ['.a{font-size:0.8em}', '.a{font-size:1.2rem}', '.a{font:0.9em sans-serif}', '.a{font-size:90%}', '.a{font:italic 0.75rem/1.2 serif}'];
    for (const css of keep) {
        const svg = parse(css);
        const raised = svgAnim.floorLabelSizes(svg);
        check(`${css} is not rewritten`, raised === 0 && svg.querySelector('style').textContent === css,
            `${raised} raised → ${svg.querySelector('style').textContent}`);
        check(`${css} does not read as a tiny label`, svgAnim.smallestLabelUnits(svg) === 16, String(svgAnim.smallestLabelUnits(svg)));
    }
    const px = parse('.a{font-size:8px} .b{font:bold 9px sans-serif} .c{font-size:7}');
    svgAnim.floorLabelSizes(px);
    check('a px (or bare) size under the floor is still raised',
        px.querySelector('style').textContent === '.a{font-size:12px} .b{font:bold 12px sans-serif} .c{font-size:12px}',
        px.querySelector('style').textContent);
    const wide = parse('.a{font-size:20px} .b{font:bold 16px sans-serif} .c{font-size:0.8em}');
    wide.querySelector('text').setAttribute('font-size', '18'); svgAnim.scaleLabelSizes(wide, 0.5);
    check('words drawn smaller than their picture: every size in units shrinks, a relative one follows',
        wide.querySelector('style').textContent === '.a{font-size:10px} .b{font:bold 8px sans-serif} .c{font-size:0.8em}'
        && wide.querySelector('text').getAttribute('font-size') === '9' && wide.getAttribute('font-size') === '8', wide.outerHTML);
    const pair = [0, 1].map(() => { const s = parse('#fade{fill:url(#fade)} .x{--c:#fade} [id="fade.1"]{r:1}'); s.insertAdjacentHTML('beforeend', '<g id="fade" fill="#fade" aria-label="fade"/><use href="#fade" stroke="url(#fade)" begin="fade.end+1s"/><g id="fade.1"/><use href="#fade.1"/><use href="#fadeé"/>'); svgAnim.ownIds(s); return s; });
    const [one, two] = pair.map(s => s.querySelector('g').id), scene = pair[1].innerHTML;
    check('two scenes keep their own parts of one name; a colour or words spelled like it stay', one !== two && !two.includes('-') && ['id="ID"', 'href="#ID"', 'stroke="url(#ID)"', 'begin="ID.end+1s"', '#ID{fill:url(#ID)}', `[id="fade.1${two.slice(4)}"]`, `id="fade.1${two.slice(4)}"`, `href="#fade.1${two.slice(4)}"`, 'href="#fadeé"', '--c:#fade', 'fill="#fade"', 'aria-label="fade"'].every(t => scene.includes(t.replaceAll('ID', two))), scene);
    check('and still counted as the smallest label', svgAnim.smallestLabelUnits(parse('.a{font-size:8px}')) === 8);
}

section('SVG animation — a scene that moves by CSS keyframes is not called still');
{
    // Only SMIL `begin` can be shifted to sample a frame; a CSS animation is
    // drawn at its time zero in every sample. Identical frames from a CSS-only
    // scene sent a working animation to the repair loop as "nothing moves".
    // Every sample here rasterizes to the same pixels, as it would in a browser.
    const { probeMotion } = await bundle('../src/components/visuals/svgFrames.ts', 'svg-frames.mjs');
    const savedImage = globalThis.Image;
    const proto = dom.window.HTMLCanvasElement.prototype;
    const savedGetContext = proto.getContext;
    globalThis.Image = class { set src(_) { setTimeout(() => this.onload?.(), 0); } };
    proto.getContext = () => ({
        clearRect() {}, drawImage() {},
        getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(7) }),
    });
    try {
        const parse = (inner) => new DOMParser().parseFromString(
            `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300">${inner}</svg>`, 'image/svg+xml').documentElement;
        const cssOnly = parse('<style>@keyframes spin { to { transform: rotate(360deg) } } .w { animation: spin 2s infinite }</style><rect class="w" width="50" height="50"/>');
        check('a scene with only CSS keyframes is not judged still', await probeMotion(cssOnly, 2) === null);
        const both = parse('<style>@keyframes spin { to { transform: rotate(360deg) } } .w { animation: spin 2s infinite }</style><rect class="w" width="50" height="50"/><circle r="5"><animate attributeName="opacity" values="1;0.5;1" dur="2s" repeatCount="indefinite"/></circle>');
        check('identical frames in a scene that also has CSS animation prove nothing', await probeMotion(both, 2) === null);
        const smil = parse('<circle r="5"><animate attributeName="cx" values="10;50;10" dur="2s" repeatCount="indefinite"/></circle>');
        check('identical frames of a SMIL-only scene are still caught as still', await probeMotion(smil, 2) === false);
    } finally {
        globalThis.Image = savedImage;
        proto.getContext = savedGetContext;
    }
}

section('SVG animation: one rule for "animated by CSS", shared with the motion probe');
{
    // `animation-name` alone (the longhands, no shorthand) animates in a browser;
    // the sanitizer's own copy of the test only knew the shorthand and refused it
    // as "nothing is animated" while the probe's copy accepted it.
    let thrown = null;
    try {
        svgAnim.sanitizeAnimatedSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300"><style>.w { animation-name: spin; animation-duration: 2s }</style><rect class="w" width="50" height="50"/></svg>');
    } catch (e) { thrown = e; }
    check('a scene animated by animation-name alone is not refused as still', thrown === null, thrown?.message);
}

section('SVG animation: a scene\'s own play state never outranks the host\'s pause');
{
    // The host pauses a drawing with an `!important` sheet rule, and an
    // important declaration in a style attribute outranks every sheet rule, a
    // layered one too: the scene keeps its play state, not its `!important`.
    let out = null, thrown = null;
    try {
        out = svgAnim.sanitizeAnimatedSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300"><style>@keyframes pulse { to { opacity: 0.5 } }</style>'
            + '<circle cx="50" cy="50" r="20" style="animation: pulse 1s infinite !important"/>'
            + '<circle cx="150" cy="50" r="20" style="animation-name: pulse; animation-duration: 1s; animation-play-state: running !important"/></svg>');
    } catch (e) { thrown = e; }
    const styles = out ? [...out.querySelectorAll('circle')].map(c => c.style) : [];
    check('an inline animation-play-state, written out or in the animation shorthand, keeps its value but not its !important', styles.length === 2 && styles.every(s => s.getPropertyValue('animation-play-state') === 'running' && s.getPropertyPriority('animation-play-state') === ''), thrown?.message ?? styles.map(s => s.cssText).join(' | '));
    check('…and the rest of its animation, under the drawing\'s own keyframes name', styles.length === 2 && styles.every(s => /^pulse-\S+$/.test(s.getPropertyValue('animation-name'))), styles.map(s => s.getPropertyValue('animation-name')).join(' | '));

    // Each fixture below has its own result: a throw never leaves an earlier
    // fixture's drawing to be checked in its place.
    const sanitized = (markup) => {
        try { return { out: svgAnim.sanitizeAnimatedSvg(markup), thrown: null }; } catch (e) { return { out: null, thrown: e }; }
    };

    // The root <svg> carries a style attribute of its own, and the paused class
    // lands on it.
    const rooted = sanitized('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300" style="animation: pulse 2s infinite !important"><style>@keyframes pulse { to { opacity: 0.5 } }</style>'
        + '<circle cx="50" cy="50" r="20"/></svg>');
    const rs = (rooted.out?.localName === 'svg' ? rooted.out : rooted.out?.querySelector('svg'))?.style;
    check('the drawing\'s root svg loses an inline !important play state too, and animates by the drawing\'s own keyframes', !rooted.thrown && !!rs && rs.getPropertyValue('animation-play-state') === 'running' && rs.getPropertyPriority('animation-play-state') === '' && /^pulse-\S+$/.test(rs.getPropertyValue('animation-name')), rooted.thrown?.message ?? rs?.cssText);

    // With no <style> at all, an inline animation can still run, by a keyframes
    // name of the page's own (`spin`).
    const unstyled = sanitized('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300">'
        + '<circle cx="50" cy="50" r="20" style="animation: spin 1s linear infinite !important"/></svg>');
    const bare = unstyled.out?.querySelector('circle')?.style;
    check('a scene with no stylesheet loses an inline !important play state as well', !unstyled.thrown && !!bare && bare.getPropertyValue('animation-play-state') === 'running' && bare.getPropertyPriority('animation-play-state') === '', unstyled.thrown?.message ?? bare?.cssText);

    // `all: initial !important` sets the play state back to running, and
    // Chromium reads the longhand's own priority as '' under it (Edge 158).
    // Nothing can take it out and keep the rest as written, so the drawing goes
    // back to its author with the reason, before or after its animation, on an
    // element or on the root, and nothing of it is changed in silence.
    const svgWith = (rootStyle, circleStyle) => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300"' + (rootStyle ? ` style="${rootStyle}"` : '') + '><style>@keyframes pulse { to { opacity: 0.5 } }</style>'
        + `<circle cx="50" cy="50" r="20" style="${circleStyle}"/>`
        + '<circle cx="150" cy="50" r="20"><animate attributeName="r" values="20;25;20" dur="2s" repeatCount="indefinite"/></circle></svg>';
    const forced = [
        sanitized(svgWith('', 'all: initial !important; animation: pulse 1s infinite !important; fill: red !important')),
        sanitized(svgWith('', 'animation: pulse 1s infinite !important; all: initial !important')),
        sanitized(svgWith('all: unset !important', 'fill: red')),
    ];
    check('a style attribute that sets `all` with !important sends the drawing back, with the reason, wherever it stands', forced.every(r => !r.out && /`all` with !important/.test(r.thrown?.message || '')), forced.map(r => r.thrown?.message ?? 'accepted').join(' | '));

    // Without !important, `all` loses to the pause rule as any inline
    // declaration does, and the drawing comes through as written.
    const plainAll = sanitized(svgWith('', 'all: initial; animation: pulse 1s infinite; fill: red'));
    const pa = plainAll.out?.querySelector('circle')?.style;
    check('…and an `all` without !important comes through, its animation under the drawing\'s keyframes name', !plainAll.thrown && !!pa && /^pulse-\S+$/.test(pa.getPropertyValue('animation-name')) && pa.getPropertyValue('fill') === 'red' && pa.getPropertyPriority('animation-play-state') === '', plainAll.thrown?.message ?? pa?.cssText.slice(0, 300));
}

section('Vega — a chart is read on the axis and the page it has');
{
    const style = await bundle('../src/components/visuals/vegaStyle.ts', 'vega-style.mjs');
    const line = (x, years) => normalizeVegaLite({ mark: 'line', data: { values: years.map(year => ({ year, v: 1 })) }, encoding: { x: { field: 'year', ...x }, y: { field: 'v', type: 'quantitative' } } });
    for (const [said, x, years] of [['categories', { type: 'ordinal' }, [1950, 1990, 2025]], ['words', { type: 'nominal' }, ['1950', '1990', '2025']], ['dates', { type: 'temporal', timeUnit: 'year' }, [1950, 1990, 2025]]]) {
        const spec = line(x, years);
        style.straightenNumberAxis(spec);
        const got = spec.encoding.x;
        check(`years written as ${said} stand at their true distance under a line`, got.type === 'quantitative' && got.axis.format === 'd' && !('timeUnit' in got) && spec.data.values[0].year === 1950, JSON.stringify(got));
    }
    const kept = [line({ type: 'ordinal' }, ['Mon', 'Tue', 'Wed']), line({ type: 'temporal' }, ['2024-01-01', '2024-02-01', '2024-03-01']), { ...line({ type: 'ordinal' }, [1950, 1990, 2025]), mark: 'bar' }, line({ type: 'ordinal' }, [9, 10, 11, 12, 1, 2]), line({ type: 'ordinal', sort: 'descending' }, [1, 2, 3])];
    kept.forEach(style.straightenNumberAxis);
    check('…while names, real dates, the categories of a bar, a school year and a chosen order stay as written', kept.map(s => s.encoding.x.type).join() === 'ordinal,temporal,ordinal,ordinal,ordinal', kept.map(s => s.encoding.x.type).join());

    const banded = { layer: [
        { mark: 'rect', data: { values: [{ from: '2000', to: '2010' }] }, encoding: { x: { field: 'from', type: 'quantitative' }, x2: { field: 'to' } } },
        line({ type: 'quantitative' }, [1990, 2005, 2020]),
    ] };
    style.straightenNumberAxis(banded);
    const logged = line({ type: 'quantitative', scale: { type: 'log' } }, [1, 10, 100]);
    style.straightenNumberAxis(logged);
    check('a band behind a period leaves the axis on the data, and a chosen log scale stays', banded.layer.every(l => l.encoding.x.scale?.zero === false && l.encoding.x.axis.format === 'd') && banded.layer[0].data.values[0].to === 2010 && logged.encoding.x.scale.type === 'log', JSON.stringify([banded.layer.map(l => l.encoding), logged.encoding.x]));

    const twice = { mark: 'area', data: { values: [{ x: 1, y: 2 }, { x: 1, y: 2 }, { x: 1, y: 3 }] } };
    style.dropRepeatedRows(twice);
    const counted = { mark: 'area', data: { values: [{ x: 1 }, { x: 1 }] }, encoding: { y: { aggregate: 'count' } } };
    style.dropRepeatedRows(counted);
    check('a row written twice is stacked once, and counted twice', twice.data.values.length === 2 && counted.data.values.length === 2);

    const noted = normalizeVegaLite({
        data: { sequence: { start: 0, stop: 9, as: 't' } }, encoding: { x: { field: 't', type: 'quantitative' }, color: { field: 'who', type: 'nominal' } },
        layer: [
            { mark: 'line', transform: [{ calculate: 't*2', as: 'v' }, { calculate: "'a'", as: 'who' }], encoding: { y: { field: 'v', type: 'quantitative' } } },
            { mark: 'rule', data: { values: [{ v: 8 }] }, encoding: { y: { field: 'v', type: 'quantitative' } } },
        ],
    });
    check('a layer reaches the fields above it, and a note lets go of the channels it has no data for', noted.layer[0].transform[0].calculate === 'datum.t*2' && noted.layer[1].encoding.x === null && noted.layer[1].encoding.color === null, JSON.stringify(noted.layer));

    const over = normalizeVegaLite({ data: { values: [{ k: 'b', v: 2 }] }, encoding: { x: { field: 'k', type: 'nominal', sort: '-y' } }, layer: [
        { mark: 'text', encoding: { x: { field: 'k', type: 'nominal' }, y: { axis: null } } }, { mark: 'rule', data: { values: [{}] }, encoding: { x: { datum: 'b' } } }] });
    check('a layer keeps the shared order, and a mark at one value needs no field', !('sort' in over.layer[0].encoding.x) && !('y' in over.layer[0].encoding) && findUnboundEncodingField(over) === null, JSON.stringify(over.layer));

    const colours = await bundle('../src/components/visuals/mermaidColours.ts', 'mermaid-colours.mjs');
    const { contrastRatio, parseColor, authorColour, isPlainColour } = await bundle('../src/components/visuals/palette.ts', 'palette.mjs');
    for (const [name, bg, dark] of [['light', '#ffffff', false], ['dark', '#171717', true]]) {
        const page = { bg, fg: dark ? '#f5f5f5' : '#171717', muted: '#808080', border: '#808080', dark, series: Array(8).fill('#257de0') };
        const flow = colours.themeDiagramColours(sanitizeMermaid('flowchart TD\n A["Law"]:::green --> B["Dead"]:::mine\n classDef mine fill:#fee2e2,stroke:#dc2626'), page);
        const tones = [...flow.matchAll(/classDef (\w+) fill:(#\w+),stroke:#\w+,color:(#\w+)/g)];
        check(`a box's colour, named or written, has words that read on it (${name})`, tones.length === 2 && tones.every(m => contrastRatio(parseColor(m[2]), parseColor(m[3])) >= 4.5), flow);
        const ink = ['black', '#999999'].map(c => authorColour(c, page)), ramp = { mark: 'bar', encoding: { color: { field: 'v', type: 'quantitative', scale: { range: ['#deebf7', '#08519c'] } } } };
        style.themeChartColours(ramp, page);
        check(`black and grey stay two colours, and a ramp keeps its order (${name})`, ink[0] !== ink[1] && ramp.encoding.color.scale.range.join() === '#deebf7,#08519c', ink.join());
        const cell = { layer: [{ mark: 'rect', encoding: { color: { field: 'v', type: 'quantitative' } } }, { mark: { type: 'text', color: 'black' } }] }, above = { mark: { type: 'text', color: 'black' } }; [cell, above].forEach(c => style.themeChartColours(c, page));
        check(`black words stay black on a heatmap's cells, and follow the page elsewhere (${name})`, cell.layer[1].mark.color === 'black' && above.mark.color === page.fg, JSON.stringify([cell, above]));
        const band = /rect rgb\([^)]*\)/.exec(colours.themeDiagramColours('sequenceDiagram\n rect rgb(200, 220, 255)\n A->>B: hi\n end', page))?.[0];
        const ratio = band && contrastRatio(parseColor(band.slice(5)), parseColor(bg));
        check(`a pastel band is seen and stays quiet (${name})`, ratio > 1.08 && ratio < 2.5, `${band} ${ratio}`);
    }
    const styled = sanitizeMermaid('flowchart TD\n subgraph P["Phase"]\n A --> B\n end\n style A fill:#f96\n style Phase fill:#f96');
    check('a box\'s own style stays; one for a name nothing has, or in a timeline, is dropped', /style A /.test(styled) && !/style Phase/.test(styled) && !/style/.test(sanitizeMermaid('timeline\n 1990 : A\n style A fill:#f96')), styled);
    const page = { bg: '#ffffff', fg: '#171717', series: [] }, spaces = ' '.repeat(4000), began = Date.now();
    colours.themeDiagramColours(`flowchart TD\n class${spaces}!`, page); sanitizeMermaid(`sequenceDiagram\n participant${spaces}x\n${spaces}y`);
    const bare = colours.themeDiagramColours(`sequenceDiagram\n rect${spaces}\n A->>B: hi\n end`, page);
    check('a colour is a colour, never an address to load', ['red', '#ff0000', 'rgb(1 2 3 / 20%)'].every(isPlainColour) && !['url(https://a.example/x.png)', 'var(--x, url(//a.example))', 'red url(/api)'].some(isPlainColour) && parseColor('constructor') === null);
    const trend = normalizeVegaLite({ data: { values: [{ x: 1, y: 2 }] }, layer: [{ mark: 'line', transform: [{ regression: 'y', on: 'x', extent: [0, 10] }], encoding: { x: { field: 'x' }, y: { field: 'y' } } }] }); check('a trend line drawn over a set range keeps its regression', trend.layer[0].transform?.[0]?.regression === 'y', JSON.stringify(trend.layer));
    check('a band with no colour keeps its message, and a long run of spaces costs nothing', /A->>B: hi/.test(bare) && Date.now() - began < 1000, `${Date.now() - began} ms`);
}

rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
