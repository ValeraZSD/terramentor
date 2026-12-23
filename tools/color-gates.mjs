#!/usr/bin/env node
// color-gates.mjs — choosing a colour is one control, and the chip must not lie.
//
// Two colour pickers can each look fine on their own and still disagree (a
// tick, a value field, a focus ring, a `ring-offset` whose gap is painted — a
// pale halo on Warm and on Black). No per-element check sees a disagreement,
// so half of this file is sameness, like control-gates.
//
// The other half is what a per-element check cannot see at all: a project's
// colour is not painted as chosen. It becomes `--accent-rgb` through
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
 * up grading the argument for why `grid-cols-4 sm:` and `ring-offset` are
 * wrong, not the code.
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
const COLOR_SRC = read('src/utils/color.ts');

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
ok('the swatch grid lives in exactly one component',
    PROJECT_COLORS && ACCENT_COLORS,
    'src/components/ui/ColorField.tsx must export PROJECT_COLORS and ACCENT_COLORS');

const COLOR_INPUTS = [
    'src/components/ProjectFormFields.tsx',
    'src/components/settings/ColourFields.tsx',
    'src/components/ui/ColorField.tsx',
];
for (const rel of COLOR_INPUTS) {
    const src = code(rel);
    const owns = rel.endsWith('ColorField.tsx');
    ok(`${rel} does not hand-roll a colour input`,
        owns === src.includes('type="color"'),
        owns ? 'ColorField is the one place a colour is entered' : 'use <ColorField>, not a second <input type="color">');
}

// The halo rule: the offset on a `ring` is PAINTED (`--tw-ring-offset-color`,
// white by default), which is wrong on three of the four themes, so the
// selection mark is an `outline`, whose offset gap is transparent.
for (const rel of ['src/components/ui/ColorField.tsx', 'src/components/IconPicker.tsx']) {
    const src = code(rel);
    ok(`${rel} marks the selection with an outline, not a painted ring offset`,
        !/ring-offset-(?!0)/.test(src) && /outline-offset-2/.test(src),
        'ring-offset paints its gap; outline-offset leaves it transparent');
}

// A viewport breakpoint deciding the shape of something that is also mounted in
// a 448px dialog on a 1200px screen is the container-width bug, again.
//
// "The class is `grid-cols-8` and nothing else" would hold only while the
// count is fixed. `ColorField` has a `dense` mode (half-width chips for the
// app icon's tile palette: sixteen across where there is room, eight where
// there is not), and a count that CHANGES is fine; the fault this guards
// against is a count that changes with the VIEWPORT. So: no responsive grid
// variant anywhere, and a count that is not the constant has to come from a
// measurement of the component's own box.
for (const rel of ['src/components/ui/ColorField.tsx', 'src/components/IconPicker.tsx']) {
    const src = code(rel);
    const responsive = [...src.matchAll(/\b(?:sm|md|lg|xl|2xl):grid-cols-\S*/g)].map((m) => m[0]);
    ok(`${rel} lets no viewport breakpoint set its column count`,
        responsive.length === 0, `found ${responsive.join(', ')}`);
    const fixed = [...src.matchAll(/\bgrid-cols-\d+/g)].map((m) => m[0]);
    const computed = /gridTemplateColumns/.test(src);
    ok(`${rel} draws either one fixed count or one it measured`,
        (fixed.length > 0 || computed) && (!computed || /ResizeObserver/.test(src)),
        computed ? 'a computed count with no ResizeObserver behind it' : `found ${fixed.join(', ') || 'no grid'}`);
}

// ---------------------------------------------------------------------------
// 1b. The wide shape: the palette is a BLOCK and the value stands beside it.
//
// The chips DO take the slack now — eight fixed squares left 180-odd px of a
// 736px settings card empty, three times over, once per colour row. But they
// take it between a floor and a CEILING, which is the whole difference from
// the stripe this rule was written about: an unbounded `1fr` column takes
// whatever it is given, and sixteen swatches across a settings card with the
// value they belong to on a line underneath is what that looked like.
//
// The fault worth a gate is ARITHMETIC, not taste. The shape is chosen by
// comparing the control's own box against a sum of the pieces — and the pieces
// are a different size on a finger (the 44px touch floor) than under a mouse.
// Choose the shape for the mouse's chip while drawing the finger's and the row
// does not fit: the field is pushed off the card. So the numbers are read out
// of the component that ships and the sum is re-run here.
// ---------------------------------------------------------------------------
const rem = (name) => {
    const m = new RegExp(`const ${name} = ([\\d.]+);`).exec(FIELD_SRC);
    return m ? Number(m[1]) : NaN;
};
const B = {
    cols: rem('BESIDE_COLUMNS'), chip: rem('CHIP_REM'), chipTouch: rem('CHIP_TOUCH_REM'),
    gap: rem('BESIDE_GAP_REM'),
    row: rem('ROW_GAP_REM'), valueMin: rem('VALUE_MIN_REM'),
};
ok('the wide shape states its measurements where they can be read',
    Object.values(B).every(Number.isFinite), JSON.stringify(B));

/** What the component demands before it will lay the row out, in rem. */
const threshold = (chip) =>
    B.cols * chip + (B.cols - 1) * B.gap + B.row + B.valueMin;
/** What the row actually DRAWS: the value column is `basis-44`, 11rem, and does not grow. */
const drawn = (chip) =>
    B.cols * chip + (B.cols - 1) * B.gap + B.row + 11;
for (const [who, chip] of [['a mouse', B.chip], ['a finger', B.chipTouch]]) {
    ok(`the row it chooses for ${who} fits the field it draws`,
        drawn(chip) <= threshold(chip),
        `needs ${drawn(chip)}rem, asks for ${threshold(chip)}rem`);
}
ok('a finger asks for more room than a mouse, because its chips are bigger',
    threshold(B.chipTouch) > threshold(B.chip),
    'the touch floor is drawn but not paid for');

// The three boxes this control is really mounted in, measured in Edge:
// a 736px settings card past 1100px, a 612px one at 900px, a 348px
// phone. A `ui_scale` of 160% is the fourth case — the sum is rem, so a bigger
// root font raises the bar rather than overflowing the card.
const fits = (px, root, touch) => px >= threshold(touch ? B.chipTouch : B.chip) * root;
ok('a 736px card takes the wide shape under either pointer',
    fits(736, 16, false) && fits(736, 16, true));
ok('a 612px card takes it under either pointer, now the eyedropper is not in the row',
    fits(612, 16, false) && fits(612, 16, true));
ok('a 570px box takes it under a mouse and not under a finger',
    fits(570, 16, false) && !fits(570, 16, true));
// Beside the palette each chip row is also a row of the value column (the
// field, then the eyedropper), so a chip is never shorter than a field.
ok('beside the value a chip is never shorter than the field it stands level with (2.5rem, `h-10`)',
    B.chip >= 2.5 && B.chipTouch >= 2.75, `chip ${B.chip}rem, touch ${B.chipTouch}rem`);
ok('a 348px phone takes it under neither',
    !fits(348, 16, false) && !fits(348, 16, true));
ok('and the bar rises with ui_scale rather than the row overflowing',
    !fits(736, 25.6, false), 'at 160% the same card no longer holds the row');

{
    const src = code('src/components/ui/ColorField.tsx');
    ok('the chips grow, but between a floor and a ceiling',
        /minmax\(\$\{chip\}rem, 1fr\)/.test(src)
        && /maxWidth:\s*`\$\{groupRem\(Math\.max\(chip, CHIP_MAX_REM\)\)\}rem`/.test(src),
        'an unbounded 1fr column beside the field is the stripe again');
    // The floor is the size a chip is DRAWN at: "Larger text and buttons" sets a
    // least width of its own, and only ever raises it.
    ok('and the floor is never under the chip the pointer asks for',
        /useState\(touch \? CHIP_TOUCH_REM : CHIP_REM\)/.test(src)
        && /Math\.max\(touch \? CHIP_TOUCH_REM : CHIP_REM,/.test(src),
        'a measured floor may raise the constant, never lower it');
    ok('a grown chip is still a square',
        /beside \? 'w-full aspect-square'/.test(src),
        'width without height turns eight swatches into eight bricks');
    // The palette group is the only thing in the row that grows. Two `flex-1`
    // children split the free space in the ratio of their grow factors — not
    // "fill the first, then the second" — which gave the group 272px to hold
    // 298px of chips: the tracks overflowed and the eyedropper was drawn on top
    // of the fifteenth swatch (Edge, 736px card).
    ok('the value field does not compete with the chips for the slack',
        /shrink-0 basis-44/.test(src) && !/flex-1 basis-44/.test(src),
        'a growing value field is how the row ended before the card did');
    ok('…and the palette group carries a real floor, not just min-w-0',
        /minWidth:\s*`\$\{groupRem\(chip\)\}rem`/.test(src),
        'min-w-0 lets a flex child be squeezed under its own content');
    // The eyedropper stands with the value it sets, beside the field, in both
    // shapes. At the end of the palette, block-high, it read as a seventeenth chip.
    ok('the eyedropper stands with the value in both shapes, not after the chips',
        (src.match(/\{pipette\}/g) || []).length === 2 && !/\{beside && pipette\}/.test(src)
        && /\{field\}\s*\{pipette\}/.test(src) && (src.match(/\{field\}\s*\{pipette\}/g) || []).length === 2,
        'a copy beside the chips is the seventeenth swatch again');
    // An ordinary outlined button with a square of the colour: a button FILLED
    // with the colour put black ink on a mid blue, which read poorly.
    const pipetteLabel = src.slice(src.indexOf('const pipette = ('), src.indexOf('</label>', src.indexOf('const pipette = (')));
    ok('the eyedropper says what it does, on the app\'s own outlined button, with a square of the colour',
        /<span className="min-w-0 text-center">\{t\("Pick any colour"\)\}<\/span>/.test(src)
        && /CONTROL_BASE, CONTROL_VARIANT\.neutral/.test(pipetteLabel)
        && !/style=\{\{ backgroundColor: swatch\(swatchValue\) \}\}\s*>/.test(pipetteLabel.split('<span')[0])
        && /aria-hidden="true"[\s\S]*?style=\{\{ backgroundColor: swatch\(swatchValue\) \}\}/.test(pipetteLabel),
        'a bare colour block gives no hint that it opens a picker; a filled one reads poorly on mid colours');
    // Its words in a long language are wider than the value column: a fixed
    // height and `truncate` cut them. On its own line the floor is a control's,
    // beside the palette the chip row's.
    ok('…and says it whole in every language: a second line, never an ellipsis',
        /'min-h-10 py-1 touch:min-h-11'/.test(pipetteLabel) && !/(?<![\w-])h-10\b/.test(pipetteLabel) && !/\btruncate\b/.test(pipetteLabel),
        'a fixed-height label cuts a long translation');
    // Beside the palette the value column is as tall as the palette and split
    // into its two rows at its gap: the field level with the first row of chips,
    // the eyedropper with the second. No strip under the chips, none under the
    // button. On its own line the two share the palette's width, split at its gap.
    ok('…and beside the palette the field and the eyedropper are its two chip rows, edge for edge',
        /className="grid min-w-0 shrink-0 basis-44 self-stretch"/.test(src)
        && /gridTemplateRows: 'repeat\(2, minmax\(min-content, 1fr\)\)', rowGap: `\$\{BESIDE_GAP_REM\}rem`/.test(src)
        && /beside \? 'h-full min-h-0'/.test(pipetteLabel),
        'a value column as tall as its own content leaves a strip under the chips or the button');
    ok('…and on its own line they are the palette\'s two halves, split at its gap',
        /<div className="grid grid-cols-2" style=\{\{ gap: half \? DENSE_GAP : GAP \}\}>/.test(src),
        'a field of its own width leaves the button hanging short of the chips\' edge');
}

// ---------------------------------------------------------------------------
// 2. The palettes.
// ---------------------------------------------------------------------------
for (const [name, palette] of [['PROJECT_COLORS', PROJECT_COLORS], ['ACCENT_COLORS', ACCENT_COLORS]]) {
    if (!palette) continue;
    ok(`${name} divides evenly into the 8-column grid`,
        palette.length % 8 === 0,
        `${palette.length} swatches leaves an orphan row`);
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
ok('utils/color.ts clamps the starting lightness into the band',
    /Math\.min\(0\.98, Math\.max\(0\.02, l0\)\)/.test(COLOR_SRC),
    'without it a colour that BEGINS at a bound breaks out of the loop unchanged');

// ---------------------------------------------------------------------------
// 3. The value field takes what the sentence beside it promises.
// ---------------------------------------------------------------------------
// Run the shipped parser, rather than trusting the hint: the hint is the
// contract the learner reads.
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
ok('the hint names exactly the notations the parser takes',
    /Hex, rgb\(\) or hsl\(\)/.test(FIELD_SRC), 'the sentence beside the field is the contract');

// ---------------------------------------------------------------------------
// 4. The dialog previews the result rather than only the chip.
// ---------------------------------------------------------------------------
const FORM_SRC = read('src/components/ProjectFormFields.tsx');
ok('the project dialog previews the painted accent, not just the swatch',
    FORM_SRC.includes('accentSolidTriplet'),
    'all 16 project swatches paint a different colour than the chip — show it');
// The preview pill stands for the project card's own primary button, so it wears that
// button's word. It read "Continue", which in a dialog is the next step of the dialog.
{
    const cardWord = /title=\{t\("Study \{\{name\}\}"[\s\S]*?\{t\("([^"]+)"\)\}\s*<\/(?:button|Button)>/.exec(read('src/components/ProjectCard.tsx'))?.[1];
    // The preview is `AppearancePreview`'s last span; read inside that function so
    // other components added to the file cannot move the match.
    const previewSrc = FORM_SRC.slice(FORM_SRC.indexOf('function AppearancePreview'));
    const pill = /aria-hidden="true"\s*>\s*\{t\("([^"]+)"\)\}\s*<\/span>\s*<\/div>\s*\);\s*\}/.exec(previewSrc)?.[1];
    ok('the preview pill reads what the project card\'s primary button reads',
        !!cardWord && pill === cardWord,
        `card: ${JSON.stringify(cardWord)}, preview pill: ${JSON.stringify(pill)}`);
}
ok('the project dialog offers the colours the library already holds',
    /library=\{/.test(FORM_SRC),
    'an imported colour outside the palette is otherwise unrecoverable');
// The "used by another project" dots are gone: unexplained they were noise, and
// the legend that explained them was clutter. The prop stays in ColorField; the
// project picker does not pass it.
ok('the project picker marks no swatch as taken',
    !/inUse=\{/.test(FORM_SRC),
    'the dots were removed on purpose; see the comment on ProjectColorField');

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
