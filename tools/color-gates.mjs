#!/usr/bin/env node
// color-gates.mjs — choosing a colour is one control, and the chip must not lie.
//
// The real picker is mounted in jsdom: every chip is called by its colour's
// name, and the typed value follows a change made elsewhere.
//
// A project's colour is not painted as chosen. It becomes `--accent-rgb` through
// `accentSolidTriplet`, which darkens it until white label text clears AA — so
// the palette is only honest if every entry survives that with a readable button
// AND the dialog shows the result. Measured, not scanned: a source scan misses
// a divergence between two implementations, so these run the real functions
// over the real palettes.
//
//   node tools/color-gates.mjs
//   node tools/color-gates.mjs --json

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
/**
 * The same file with its prose removed: a scanner that reads the comments ends
 * up grading the argument for why `ring-inset` is wrong, not the code.
 */
const code = (rel) => read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')   // block comments, JSX ones included
    .replace(/^\s*\/\/.*$/gm, ' ');       // whole-line comments only, so a URL survives

const findings = [];
let checked = 0;
const ok = (name, cond, detail) => {
    checked++;
    if (!cond) findings.push({ name, detail });
};

// ---------------------------------------------------------------------------
// The palettes and the helpers, read out of the source they ship in.
// ---------------------------------------------------------------------------
const FIELD_SRC = read('src/components/ui/ColorField.tsx');

const paletteOf = (name) => {
    const m = new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\n\\];`).exec(FIELD_SRC);
    if (!m) return null;
    return [...m[1].matchAll(/'(#[0-9a-fA-F]{3,8})'/g)].map((x) => x[1]);
};
const PROJECT_COLORS = paletteOf('PROJECT_COLORS');
const ACCENT_COLORS = paletteOf('ACCENT_COLORS');

// The real helpers, imported from the app rather than reimplemented here: Node
// strips the types, and a copy of this arithmetic in the gate would be free to
// drift from the arithmetic that ships.
const { hexToRgb, rgbToHsl, accentSolidTriplet, parseCssColor } = await import('../src/utils/color.ts');

const relLum = ([r, g, b]) => {
    const f = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (a, b) => {
    const l1 = relLum(a), l2 = relLum(b);
    const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
    return (hi + 0.05) / (lo + 0.05);
};
const WHITE = [255, 255, 255];
/** What the app actually paints a button with, for a given chosen colour. */
const solid = (hex) => accentSolidTriplet(hex).split(' ').map(Number);

// ---------------------------------------------------------------------------
// 1. ONE picker.
// ---------------------------------------------------------------------------
ok('the picker exports the project and accent palettes',
    PROJECT_COLORS && ACCENT_COLORS,
    'src/components/ui/ColorField.tsx must export PROJECT_COLORS and ACCENT_COLORS');

const rem = (name) => {
    const m = new RegExp(`const ${name} = ([\\d.]+);`).exec(FIELD_SRC);
    return m ? Number(m[1]) : NaN;
};
const B = { chip: rem('CHIP_REM'), chipTouch: rem('CHIP_TOUCH_REM') };
// Beside the palette each chip row is also a row of the value column (the
// field, then the eyedropper), so a chip is never shorter than a field.
ok('beside the value a chip is never shorter than the field it stands level with (2.5rem, `h-10`)',
    B.chip >= 2.5 && B.chipTouch >= 2.75, `chip ${B.chip}rem, touch ${B.chipTouch}rem`);

// ---------------------------------------------------------------------------
// 2. The palettes.
// ---------------------------------------------------------------------------
for (const [name, palette] of [['PROJECT_COLORS', PROJECT_COLORS], ['ACCENT_COLORS', ACCENT_COLORS]]) {
    if (!palette) continue;
    ok(`${name} holds no duplicate`,
        new Set(palette.map((c) => c.toLowerCase())).size === palette.length,
        'two identical chips are two ways to pick one colour');
    ok(`${name} is all parseable 6-digit hex`,
        palette.every((c) => hexToRgb(c)),
        palette.filter((c) => !hexToRgb(c)).join(' '));
}

// An ACCENT swatch is painted as chosen, so it must already clear AA itself.
for (const c of ACCENT_COLORS || []) {
    ok(`accent ${c} carries white label text as chosen`,
        contrast(hexToRgb(c), WHITE) >= 4.5,
        `${contrast(hexToRgb(c), WHITE).toFixed(2)}:1 against white`);
}

// A PROJECT swatch is darkened first — and the result must be a real colour,
// never a near-white: a pale input can start outside the band, and painting a
// white chip as chosen is a white button with a white label.
for (const c of PROJECT_COLORS || []) {
    const s = solid(c);
    ok(`project ${c} still paints a readable button`,
        contrast(s, WHITE) >= 4.5,
        `becomes rgb(${s.join(' ')}) at ${contrast(s, WHITE).toFixed(2)}:1`);
}
// A chip must also RESEMBLE what it paints. The darkening is invisible at a
// glance for every current swatch (19 lightness points at the worst, amber) and
// enormous for anything pale: white moves 54. 25 points is the line, with
// headroom on both sides.
for (const c of PROJECT_COLORS || []) {
    const [, , lc] = rgbToHsl(...hexToRgb(c));
    const [, , ls] = rgbToHsl(...solid(c));
    ok(`project ${c} is close to the shade it paints`,
        lc - ls <= 0.25,
        `${((lc - ls) * 100).toFixed(1)} lightness points darker once painted`);
}

// And no two chips may paint the SAME button. The project palette is hue
// columns with a soft tone over a vivid one, and a soft tone that is merely
// LIGHTER is darkened onto its vivid partner by the step above — two chips,
// one colour (an orange and an amber pair landing 29 and 32 RGB units apart
// once painted). 40 is the line; the palette's closest pair sits above it.
{
    const pc = PROJECT_COLORS || [];
    let worst = { d: Infinity, a: '', b: '' };
    for (let i = 0; i < pc.length; i++) for (let j = i + 1; j < pc.length; j++) {
        const [a, b] = [solid(pc[i]), solid(pc[j])];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        if (d < worst.d) worst = { d, a: pc[i], b: pc[j] };
    }
    ok('no two project chips paint the same button',
        worst.d >= 40, `${worst.a} and ${worst.b} paint buttons ${worst.d.toFixed(0)} RGB units apart`);
}

// A colour within a whisker of the surface needs a drawn edge or it reads as a
// hole in the grid — slate is 1.41:1 against the dark panel it sits on.
for (const rel of ['src/components/ui/ColorField.tsx']) {
    ok(`${rel} draws an edge on every chip`,
        /shadow-\[inset_0_0_0_1px/.test(code(rel)),
        'a swatch the colour of its panel is invisible without one');
    // …and draws it in the SHADOW channel, because `ring-*` is the focus ring's
    // channel: an inset resting ring made the focus ring inset too.
    ok(`${rel} leaves the ring channel to the focus ring`,
        !/ring-inset/.test(code(rel)),
        'a resting inset ring swallows the keyboard focus indicator');
}

// And the extremes anybody can still TYPE into the value field must survive it.
for (const c of ['#ffffff', '#fff', '#000000', '#fffffe', '#010101']) {
    const s = solid(c);
    ok(`a typed ${c} is corrected to a readable button`,
        contrast(s, WHITE) >= 4.5,
        `becomes rgb(${s.join(' ')}) at ${contrast(s, WHITE).toFixed(2)}:1`);
}

// ---------------------------------------------------------------------------
// 3. The value field takes what the sentence beside it promises (hex, rgb(), hsl()).
// ---------------------------------------------------------------------------
const ACCEPT = [
    ['#0e7490', '#0e7490'], ['0e7490', '#0e7490'], ['#0E7490', '#0e7490'],
    ['#e74', '#ee7744'], ['e74', '#ee7744'],
    ['rgb(14 116 144)', '#0e7490'], ['rgb(14,116,144)', '#0e7490'], ['rgba(14, 116, 144, 0.5)', '#0e7490'],
    ['hsl(192 82% 31%)', '#0e7690'], ['hsl(192,82%,31%)', '#0e7690'],
    ['  #0e7490  ', '#0e7490'],
];
for (const [input, want] of ACCEPT) {
    const got = parseCssColor(input);
    ok(`the field reads ${JSON.stringify(input)}`, got === want, `got ${got}`);
}
// Null is the contract: a half-typed value must leave the text alone rather than
// snap the field to a guess under the cursor.
for (const input of ['', '   ', '#', '#12', '#12345', 'rebeccapurple', 'rgb(1 2)', 'hsl(a b c)', 'nope', '#gggggg']) {
    ok(`the field keeps ${JSON.stringify(input)} as text rather than guessing`,
        parseCssColor(input) === null, `got ${parseCssColor(input)}`);
}

// ---------------------------------------------------------------------------
// 4. The dialog previews the result rather than only the chip.
// ---------------------------------------------------------------------------
const FORM_SRC = read('src/components/ProjectFormFields.tsx');
ok('the project dialog previews the painted accent, not just the swatch',
    FORM_SRC.includes('accentSolidTriplet'),
    'all 16 project swatches paint a different colour than the chip — show it');
ok('the project dialog offers the colours the library already holds',
    /library=\{/.test(FORM_SRC),
    'an imported colour outside the palette is otherwise unrecoverable');

// ---------------------------------------------------------------------------
// 5. A chip is named for its colour, not for its hex (UX-29). A screen reader was
//    told "#b45309", and the tooltip said the same. The palettes already name each
//    swatch in the comment beside it; the name is now a value, drawn through t(),
//    and the hex stays as secondary text in the title. MOUNTED: the real ColorField
//    is bundled into jsdom and every chip of every palette is read back.
// ---------------------------------------------------------------------------
{
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    const esbuild = require('esbuild');
    const { JSDOM } = require('jsdom');
    const namesIn = (src, name) => {
        const body = new RegExp(`(?:export )?const ${name} = \\[([\\s\\S]*?)\\n\\];`).exec(src)?.[1] ?? '';
        return [...body.matchAll(/'(#[0-9a-fA-F]{6})',\s*\/\/\s*([A-Za-z]+)/g)].map((m) => ({ hex: m[1], name: m[2] }));
    };
    const ICON_SRC = read('src/components/settings/AppIconPanel.tsx');
    const PALETTES = [
        ['PROJECT_COLORS', namesIn(FIELD_SRC, 'PROJECT_COLORS')],
        ['ACCENT_COLORS', namesIn(FIELD_SRC, 'ACCENT_COLORS')],
        ['THEME_TINTS', namesIn(FIELD_SRC, 'THEME_TINTS')],
        ['ICON_BACKGROUNDS', namesIn(ICON_SRC, 'ICON_BACKGROUNDS')],
    ];
    const bundle = (await esbuild.build({
        stdin: {
            contents: `
                import * as F from './src/components/ui/ColorField';
                import { createElement, act } from 'react'; import { createRoot } from 'react-dom/client';
                window.__gate = { ColorField: F.default, PROJECT_COLORS: F.PROJECT_COLORS, ACCENT_COLORS: F.ACCENT_COLORS,
                    THEME_TINTS: F.THEME_TINTS, PALETTE_NAMES: F.PALETTE_NAMES, createElement, act, createRoot };`,
            resolveDir: ROOT, loader: 'tsx',
        },
        bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
        plugins: [{
            name: 'stubs',
            setup(b) {
                b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
                b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
                b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
                    loader: 'js', resolveDir: ROOT,
                    contents: args.path === 'i18n'
                        ? `export const k = (s) => s; export default { t: (s) => s, language: 'en' };`
                        : `export const useTranslation = () => ({ t: (s, o) => o ? s.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => o[n]) : s, i18n: { language: 'en' } });`,
                }));
            },
        }],
    })).outputFiles[0].text;

    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only' });
    const w = dom.window;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.eval(bundle);
    const g = w.__gate;
    const chips = (colors, extra = {}) => {
        const host = w.document.getElementById('root');
        const root = g.createRoot(host);
        g.act(() => root.render(g.createElement(g.ColorField, { value: colors[0], onChange() { }, colors, ...extra })));
        const out = [...host.querySelectorAll('[role="radio"]')].map((b) => ({ label: b.getAttribute('aria-label'), title: b.getAttribute('title') }));
        g.act(() => root.unmount());
        return out;
    };
    const FIELD_PROPS = {
        PROJECT_COLORS: {}, ACCENT_COLORS: {}, THEME_TINTS: {},
        // The icon panel owns its list, so it hands the shared names over by prop.
        ICON_BACKGROUNDS: { names: g.PALETTE_NAMES },
    };
    for (const [name, list] of PALETTES) {
        const colors = name === 'PROJECT_COLORS' ? g.PROJECT_COLORS : name === 'ACCENT_COLORS' ? g.ACCENT_COLORS
            : name === 'THEME_TINTS' ? g.THEME_TINTS : list.map((x) => x.hex);
        const got = chips(colors, FIELD_PROPS[name]);
        ok(`${name}: sixteen chips are drawn`, got.length === 16, `${got.length}`);
        ok(`${name}: every chip's accessible name is its colour name, in palette order`,
            got.length === 16 && got.every((c, i) => c.label === list[i]?.name),
            got.map((c) => c.label).join(' · '));
        ok(`${name}: the hex stays as secondary text in the title`,
            got.length === 16 && got.every((c, i) => c.title === `${list[i]?.name} (${list[i]?.hex.toLowerCase()})` || c.title === `${list[i]?.name} (${list[i]?.hex})`),
            got.map((c) => c.title).slice(0, 3).join(' | '));
    }
    // A colour another project holds is still said, now by name.
    {
        const got = chips(g.PROJECT_COLORS, { inUse: { [g.PROJECT_COLORS[11]]: 'Physics' } });
        ok('a chip another project uses says so, by colour name',
            got[11]?.label === 'Amber — used by Physics', got[11]?.label);
    }
    // The call site that hands the shared names to the icon's row.
    ok('the app icon\'s colour row is given the shared names',
        /names=\{PALETTE_NAMES\}/.test(ICON_SRC), 'its list lives in AppIconPanel.tsx, so the names travel by prop');

    // The typed value follows a change made elsewhere, even back to a colour this
    // field once sent itself: type #ff0000, pick a chip, then the stored value
    // returns to #ff0000 (the assistant, another tab). The field remembered
    // #ff0000 as "its own" forever and kept showing the chip's hex.
    {
        const host = w.document.getElementById('root');
        const root = g.createRoot(host);
        const draw = (value) => g.act(() => root.render(g.createElement(g.ColorField, {
            value, onChange(next) { sent.push(next); }, colors: g.ACCENT_COLORS,
        })));
        const sent = [];
        const chip = g.ACCENT_COLORS[3].toLowerCase();
        draw(chip);
        const input = host.querySelector('input[type="text"]');
        const setValue = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
        g.act(() => { setValue.call(input, '#ff0000'); input.dispatchEvent(new w.Event('input', { bubbles: true })); });
        ok('typing a colour sends it', sent.at(-1) === '#ff0000', JSON.stringify(sent));
        draw('#ff0000');
        draw(chip);
        ok('a chip picked after typing shows its hex', input.value === chip, input.value);
        draw('#ff0000');
        ok('a later change back to the typed colour is shown, not the chip\'s hex',
            input.value === '#ff0000', `field reads ${input.value}`);
        g.act(() => root.unmount());
    }
}

// ---------------------------------------------------------------------------
const json = process.argv.includes('--json');
if (json) {
    console.log(JSON.stringify({ checked, findings }, null, 2));
} else {
    const C = { r: '\x1b[31m', g: '\x1b[32m', d: '\x1b[2m', b: '\x1b[1m', x: '\x1b[0m' };
    console.log(`\n${C.b}Colour choosing${C.x} ${C.d}(one control, and a chip that tells the truth)${C.x}\n`);
    if (!findings.length) {
        console.log(`  ${C.g}${checked} passed, 0 failed${C.x}\n`);
    } else {
        console.log(`  ${checked - findings.length} passed, ${C.r}${findings.length} failed${C.x}\n`);
        for (const f of findings) console.log(`  ${C.r}fail${C.x} ${f.name}\n        ${C.d}${f.detail}${C.x}`);
        console.log('');
    }
}
process.exit(findings.length ? 1 : 0);
