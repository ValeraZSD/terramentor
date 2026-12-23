#!/usr/bin/env node
// palette-order-gates.mjs — three palettes behind one switch on one card, and
// they are the same sixteen colours read at three rungs.
//
// Settings → Appearance asks three colour questions behind one switch: what
// colour the PAGE is, what the ACCENT is, and what the app ICON's tile is. Each
// had its own list, written at its own time, in its own order — so a reader
// switching between them found amber in the eleventh slot, then the twelfth,
// then not at all, and three grids that plainly were not the same family.
//
// The fix is not a shared constant (they are genuinely different colours: a
// tint is a pastel, an accent carries white label text at 700, a tile is read
// at 16px and is 900). It is a shared ORDER and shared NAMES, which is exactly
// the kind of sameness no per-list check can see. Hence this file, like
// `control-gates.mjs` and the sameness half of `color-gates.mjs`.
//
// The names are read off the comment beside each hex, which is also what makes
// them maintainable: the comment is the assertion.
//
//   node tools/palette-order-gates.mjs
//   node tools/palette-order-gates.mjs --json

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const findings = [];
let checked = 0;
const ok = (name, cond, detail) => { checked++; if (!cond) findings.push({ name, detail }); };

/** Every `'#rrggbb', // Name` line inside one array literal, in order. */
function palette(src, name) {
    const body = new RegExp(`(?:export )?const ${name} = \\[([\\s\\S]*?)\\n\\];`).exec(src)?.[1];
    if (!body) return null;
    return [...body.matchAll(/'(#[0-9a-fA-F]{6})',\s*\/\/\s*([A-Za-z]+)/g)]
        .map((m) => ({ hex: m[1], name: m[2] }));
}

const FIELD = read('src/components/ui/ColorField.tsx');
const ICON = read('src/components/settings/AppIconPanel.tsx');

const LISTS = [
    ['THEME_TINTS', palette(FIELD, 'THEME_TINTS')],
    ['ACCENT_COLORS', palette(FIELD, 'ACCENT_COLORS')],
    ['ICON_BACKGROUNDS', palette(ICON, 'ICON_BACKGROUNDS')],
];

for (const [name, list] of LISTS) {
    ok(`${name} is readable, with a name beside every swatch`,
        !!list && list.length === 16,
        list ? `found ${list.length} named swatches, expected 16` : 'array literal not found');
}

if (LISTS.every(([, l]) => l && l.length === 16)) {
    const [tints, accents, tiles] = LISTS.map(([, l]) => l);
    const names = (l) => l.map((x) => x.name).join(' · ');

    ok('the accent row and the tint row are the same sixteen names, in order',
        names(tints) === names(accents),
        `tints:   ${names(tints)}\n        accents: ${names(accents)}`);
    ok('the icon row is too',
        names(tints) === names(tiles),
        `tints: ${names(tints)}\n        tiles: ${names(tiles)}`);

    // The last two slots are the achromatic pair, in both senses: they are what
    // a reader reaches for when they want NO colour, and they are the only two
    // that differ in kind between the lists (an accent cannot be white — see
    // `color-gates.mjs` — so its pale end is the lightest grey that still
    // carries white text).
    ok('the achromatic pair is last, and in the same two places in all three',
        tints.slice(14).map((x) => x.name).join() === 'Ink,Paper'
        && accents.slice(14).map((x) => x.name).join() === 'Ink,Paper'
        && tiles.slice(14).map((x) => x.name).join() === 'Ink,Paper',
        `${tints.slice(14).map(x => x.name)} / ${accents.slice(14).map(x => x.name)} / ${tiles.slice(14).map(x => x.name)}`);

    for (const [name, list] of LISTS) {
        ok(`${name} holds no duplicate`,
            new Set(list.map((x) => x.hex)).size === 16,
            'two identical chips are two ways to pick one colour');
        ok(`${name} is lowercase hex`,
            list.every((x) => x.hex === x.hex.toLowerCase()),
            list.filter((x) => x.hex !== x.hex.toLowerCase()).map((x) => x.hex).join(' '));
    }

    // …and the three are drawn at DIFFERENT rungs, which is the other half of
    // the design: if two lists ever converge on the same values, one of them has
    // stopped doing its job.
    const same = tints.filter((t, i) => t.hex === accents[i].hex && t.name !== 'Ink' && t.name !== 'Paper');
    ok('a tint and an accent of the same name are not the same colour',
        same.length === 0,
        `${same.map((x) => x.name).join(' ')} are identical in both lists — a page is not a button`);
}

// ONE COMPONENT DRAWS ALL THREE. The rule this file is about only holds if the
// rows are also the same SHAPE, and that is `ColorField`'s job, not a
// coincidence of three call sites.
ok('all three rows are the one ColorField',
    /colors=\{THEME_TINTS\}/.test(read('src/components/settings/ColourFields.tsx'))
    && /colors=\{ACCENT_COLORS\}/.test(read('src/components/settings/ColourFields.tsx'))
    && /<ColorField/.test(ICON),
    'a hand-written swatch grid beside two ColorFields is how one of them becomes the bad one');

// AND ONE PLACE TO CHOOSE THEM. The three palettes were three rows, two open
// and the icon's behind a disclosure; they are one row now, a switch over one
// palette (`ColourChooser`). Settings mounts that row and none of the three
// fields on its own, so a fourth colour row cannot grow back beside it.
{
    const chooserFile = read('src/components/settings/ColourFields.tsx');
    // The function's own body, up to the next top-level declaration: a field
    // named in a comment or in another component must not satisfy this.
    const chooser = (chooserFile.match(/export function ColourChooser\(\)[\s\S]*?\r?\n\}\r?\n/) || [''])[0]
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const general = read('src/components/settings/GeneralSettings.tsx')
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
    ok('the Colours row switches one palette between the three targets',
        /<SegmentedControl\b/.test(chooser)
        && /target === 'page' && <ThemeTintField \/>/.test(chooser)
        && /target === 'accent' && <AccentField \/>/.test(chooser)
        && /target === 'icon' && <><AppIconColour \/><AppIconShape \/><\/>/.test(chooser),
        'ColourChooser must draw ONE of the page, accent and icon palettes, chosen by its switch, and the icon\'s cut and corners with its palette');
    ok('the chooser draws no palette outside the switch',
        (chooser.match(/<(ThemeTintField|AccentField|AppIconColour|ColorField)\b/g) || []).length === 3,
        'a fourth palette in ColourChooser, drawn whatever the switch says');
    ok('Appearance mounts the chooser and no palette of its own',
        /<ColourChooser \/>/.test(general)
        && !/<(ThemeTintField|AccentField|AppIconColour|AppIconPanel|ColorField)\b/.test(general),
        'a second colour row on the Appearance card');
}

// ---------------------------------------------------------------------------
// AND THE WORDS FOR THEM. The assistant can be asked for an accent by name, and
// the model is handed that list of names in its prompt. Both are mirrors of
// `ACCENT_COLORS` and both had drifted away from it: the validator held fourteen
// entries including `cyan` and `slate`, which the picker has no swatch for, and
// neither it nor the prompt knew `sky` or `fuchsia`, which it does. Asking for a
// sky accent returned null — no chip, no change — straight after a model told to
// say what it had changed.
//
// The names come off the comment beside each hex, which `palette()` already
// reads, so there is nothing to keep in step by hand.
{
    const accents = palette(FIELD, 'ACCENT_COLORS');
    const table = read('src/utils/assistantSettings.ts');
    const body = /const ACCENT_NAMES: Record<string, string> = \{([\s\S]*?)\n\};/.exec(table)?.[1] || '';
    const named = new Map([...body.matchAll(/(\w+):\s*'(#[0-9a-fA-F]{6})'/g)]
        .map((m) => [m[1].toLowerCase(), m[2].toLowerCase()]));
    ok('the assistant names every accent the picker draws, and no others',
        accents && named.size === accents.length
        && accents.every((a) => named.get(a.name.toLowerCase()) === a.hex.toLowerCase()),
        `picker: ${accents?.map((a) => a.name.toLowerCase()).join(' · ')} | assistant: ${[...named.keys()].join(' · ')}`);

    // The page tints the same way: "sky" here and Sky in Settings are one
    // colour, or the block names a swatch the picker does not tick.
    const tints = palette(FIELD, 'THEME_TINTS');
    const tintBody = /const TINT_NAMES: Record<string, string> = \{([\s\S]*?)\n\};/.exec(table)?.[1] || '';
    const tintNamed = [...tintBody.matchAll(/(\w+):\s*'(#[0-9a-fA-F]{6})'/g)].map((m) => `${m[1]} ${m[2]}`.toLowerCase());
    ok('the assistant names every page tint the picker draws, at its hex',
        tints && tintNamed.join() === tints.map((x) => `${x.name} ${x.hex}`.toLowerCase()).join(),
        `picker: ${tints?.map((x) => `${x.name} ${x.hex}`).join(' · ')} | assistant: ${tintNamed.join(' · ')}`);

    // The prompt is the model's whole view of what it may ask for. A name the
    // validator accepts but the prompt never mentions is a setting the learner
    // can only reach by guessing; one the prompt offers and the validator
    // refuses is the silence above.
    const prompt = read('server/ai.js');
    const line = /- accent_color — a colour name \(([^)]*)\)/.exec(prompt)?.[1] || '';
    const offered = line.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    ok('the prompt offers exactly the names the validator accepts',
        offered.length === named.size && offered.every((n) => named.has(n)),
        `prompt: ${offered.join(' · ')}`);
}

// ---------------------------------------------------------------------------
// AND THE NAMES A CHIP IS CALLED (UX-29). The word beside each hex is also a value
// now — `PALETTE_NAMES` / `PROJECT_NAMES` in ColorField, drawn through t() as the chip's
// accessible name — so the comment and the value are two copies of one fact. They
// are held to each other here, slot for slot, for all four lists.
{
    const namesOf = (name) => {
        const body = new RegExp(`const ${name} = \\[([\\s\\S]*?)\\n\\];`).exec(FIELD)?.[1] ?? '';
        return [...body.matchAll(/k\("([A-Za-z]+)"\)/g)].map((m) => m[1]);
    };
    const shared = namesOf('PALETTE_NAMES');
    const project = namesOf('PROJECT_NAMES');
    const commented = (l) => l.map((x) => x.name).join(' · ');
    for (const [name, list] of LISTS) {
        ok(`${name}: the names a chip is called are the comments' names, slot for slot`,
            !!list && shared.join(' · ') === commented(list),
            `comments: ${list && commented(list)}\n        PALETTE_NAMES: ${shared.join(' · ')}`);
    }
    const projectList = palette(FIELD, 'PROJECT_COLORS');
    ok('PROJECT_COLORS: likewise',
        !!projectList && project.length === 16 && project.join(' · ') === commented(projectList),
        `comments: ${projectList && commented(projectList)}\n        PROJECT_NAMES: ${project.join(' · ')}`);
    ok('the icon row is handed the shared names (its list lives in the icon panel)',
        /names=\{PALETTE_NAMES\}/.test(ICON), 'without them the tiles are read out by hex');
}

// ---------------------------------------------------------------------------
// THE DEFAULT IS A CHIP. A setting nobody has changed is drawn as its default,
// and a palette whose own default is not among its chips ticks nothing: the
// learner cannot see what they have, and the only way back after trying a chip
// is typing a hex. The accent's default stayed `#0E7490` when its first slot
// became Sky, so it fell out of the grid; the page (Paper) and the icon (Ink)
// never did. Every copy of the accent default is read here, because a CSS or
// server fallback that disagrees paints one colour before boot and another after.
{
    const hexOf = (src, re) => (re.exec(src)?.[1] || '').toLowerCase();
    const tripletHex = (s) => s ? '#' + s.trim().split(/\s+/).map((n) => Number(n).toString(16).padStart(2, '0')).join('') : '';
    const accents = palette(FIELD, 'ACCENT_COLORS')?.map((x) => x.hex.toLowerCase()) || [];
    const tints = palette(FIELD, 'THEME_TINTS')?.map((x) => x.hex.toLowerCase()) || [];
    const tiles = palette(ICON, 'ICON_BACKGROUNDS')?.map((x) => x.hex.toLowerCase()) || [];
    const store = read('src/store.ts');
    const copies = {
        'src/store.ts DEFAULT_ACCENT_COLOR': hexOf(store, /const DEFAULT_ACCENT_COLOR = '(#[0-9a-fA-F]{6})'/),
        'server/assistantSettings.js DEFAULT_ACCENT': hexOf(read('server/assistantSettings.js'), /const DEFAULT_ACCENT = '(#[0-9a-fA-F]{6})'/),
        'src/utils/color.ts DEFAULT_ACCENT_RGB': tripletHex(/export const DEFAULT_ACCENT_RGB = '([\d ]+)'/.exec(read('src/utils/color.ts'))?.[1]),
        'src/index.css :root --accent-rgb': tripletHex(/:root\s*\{[^}]*?--accent-rgb:\s*([\d ]+);/.exec(read('src/index.css'))?.[1]),
        'tools/contrast-audit.mjs accent (light)': hexOf(read('tools/contrast-audit.mjs'), /^\s*accent: \{ light: '(#[0-9a-fA-F]{6})'/m),
    };
    // The fallbacks a module paints with when the CSS variable cannot be read:
    // every one of them, wherever it sits in the file.
    const atlas = read('src/components/atlas/atlasColors.ts');
    const atlasFallbacks = [...atlas.matchAll(/hexToRgb\(accentHex\) \|\| \[([\d, ]+)\]/g)].map((m) => tripletHex(m[1].replace(/,/g, ' ')));
    atlasFallbacks.forEach((v, i) => { copies[`src/components/atlas/atlasColors.ts fallback ${i + 1}`] = v; });
    const visuals = read('src/components/visuals/palette.ts');
    [...visuals.matchAll(/cssVar\('--accent(?:-fg)?-rgb', '([\d ]+)'\)/g)]
        .forEach((m, i) => { copies[`src/components/visuals/palette.ts cssVar fallback ${i + 1}`] = tripletHex(m[1]); });
    const theDefault = copies['src/store.ts DEFAULT_ACCENT_COLOR'];
    ok('every copy of the default accent is one colour',
        atlasFallbacks.length === 1 && Object.keys(copies).length === 8
            && Object.values(copies).every((v) => v && v === theDefault),
        Object.entries(copies).map(([k, v]) => `${k}: ${v || 'not found'}`).join('\n        '));
    const fgDark = {
        'src/utils/color.ts DEFAULT_ACCENT_FG_DARK_RGB': tripletHex(/export const DEFAULT_ACCENT_FG_DARK_RGB = '([\d ]+)'/.exec(read('src/utils/color.ts'))?.[1]),
        'src/index.css .dark --accent-fg-rgb': tripletHex(/\.dark\s*\{[^}]*?--accent-fg-rgb:\s*([\d ]+);/.exec(read('src/index.css'))?.[1]),
        'tools/contrast-audit.mjs accent-fg (dark)': hexOf(read('tools/contrast-audit.mjs'), /'accent-fg': \{ light: '#[0-9a-fA-F]{6}', dark: '(#[0-9a-fA-F]{6})'/),
    };
    ok('every copy of the default accent\'s dark text colour is one colour',
        Object.values(fgDark).every((v) => v && v === Object.values(fgDark)[0]),
        Object.entries(fgDark).map(([k, v]) => `${k}: ${v || 'not found'}`).join('\n        '));
    ok('the default accent is the FIRST accent chip, so it shows as chosen where the palette starts',
        accents[0] === theDefault, `${theDefault} is not ${accents[0] || 'the first chip'}`);
    const tint = hexOf(store, /export const DEFAULT_THEME_TINT = '(#[0-9a-fA-F]{6})'/);
    ok('the default page tint is one of the tint chips', !!tint && tints.includes(tint), `${tint || 'not found'}`);
    const tile = hexOf(read('server/iconArt.js'), /export const DEFAULT_BACKGROUND = '(#[0-9a-fA-F]{6})'/);
    ok('the default icon tile is one of the tile chips', !!tile && tiles.includes(tile), `${tile || 'not found'}`);
}

// A FORMER DEFAULT STILL READS AS THE DEFAULT. A library can hold the old
// default without the learner ever picking it (undoing an assistant's accent
// change writes back the in-memory default), so both readers map it to
// today's, and the client and server lists agree.
{
    const { isFormerDefaultAccent, FORMER_DEFAULT_ACCENTS } = await import(pathToFileURL(path.join(ROOT, 'src/utils/color.ts')).href);
    const { readSettable } = await import(pathToFileURL(path.join(ROOT, 'server/assistantSettings.js')).href);
    const theDefault = /const DEFAULT_ACCENT_COLOR = '(#[0-9a-fA-F]{6})'/.exec(read('src/store.ts'))?.[1].toLowerCase();
    const serverList = /const FORMER_DEFAULT_ACCENTS = \[([^\]]*)\]/.exec(read('server/assistantSettings.js'))?.[1]
        .match(/#[0-9a-fA-F]{6}/g)?.map((s) => s.toLowerCase()) || [];
    ok('the client and the server know the same former default accents, and #0e7490 is one',
        Array.isArray(FORMER_DEFAULT_ACCENTS) && FORMER_DEFAULT_ACCENTS.includes('#0e7490')
            && serverList.join() === [...FORMER_DEFAULT_ACCENTS].join(),
        `client ${FORMER_DEFAULT_ACCENTS} · server ${serverList}`);
    ok('a stored former default reads as one (any case), a chosen colour does not',
        isFormerDefaultAccent?.('#0E7490') === true && isFormerDefaultAccent('rgb(14 116 144)') === true
            && isFormerDefaultAccent(theDefault) === false && isFormerDefaultAccent('#123456') === false);
    ok('the store loads a stored former default as today\'s default',
        /settings\.accent_color && !isFormerDefaultAccent\(settings\.accent_color\)\s*\?\s*settings\.accent_color : DEFAULT_ACCENT_COLOR/.test(read('src/store.ts')),
        'src/store.ts must pass accent_color through isFormerDefaultAccent');
    const row = (v) => readSettable((k) => (k === 'accent_color' ? v : null)).accent_color;
    ok('the server reports a stored former default as today\'s default, and a chosen colour as itself',
        row('#0E7490') === theDefault && row(null) === theDefault && row('#123456') === '#123456',
        `#0E7490 -> ${row('#0E7490')}, none -> ${row(null)}, #123456 -> ${row('#123456')}`);
}

// AND THE THREE TARGETS LINE UP. Page and Accent each have one line under the
// switch and the palette under it; the icon had none, so its palette jumped a
// line up on every switch, and its one sentence (what a change reaches) trailed
// as a three-line paragraph under the corners instead. Every target now has its
// line in the same place, and nothing of the icon's is written after its controls.
{
    const chooserFile = read('src/components/settings/ColourFields.tsx');
    const chooser = (chooserFile.match(/export function ColourChooser\(\)[\s\S]*?\r?\n\}\r?\n/) || [''])[0]
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const lineExpr = /const line = ([\s\S]*?);\r?\n/.exec(chooser)?.[1] || '';
    ok('every target of the Colours switch has its line under the switch',
        !/\bnull\b|\bundefined\b|''/.test(lineExpr) && (lineExpr.match(/\btr\(/g) || []).length === 3,
        `const line = ${lineExpr || 'not found'}`);
    // One line on a phone too: the 311px column at 390 holds about 44 characters
    // of text-sm; the icon's 112-character line ran to three and dropped its
    // palette 40px (measured 3 Dec 2026).
    const lines = [...lineExpr.matchAll(/\btr\("([^"]*)"\)/g)].map((m) => m[1]);
    ok('each target\'s line fits one line on a phone (40 characters or fewer)',
        lines.length === 3 && lines.every((l) => l.length <= 40),
        lines.map((l) => `${l.length}: ${l}`).join('\n        '));
    ok('the line is drawn for every target, not only when there is one',
        !/\{line && /.test(chooser),
        'a line drawn only when present lets one target skip it again');
    const shape = (ICON.match(/export function AppIconShape\(\)[\s\S]*?\r?\n\}\r?\n/) || [''])[0]
        .replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\/.*$/gm, '');
    ok('the icon writes no paragraph after its controls',
        !!shape && !/<p\b/.test(shape),
        'its sentence belongs in the line under the switch, where Page and Accent put theirs');
}

// ---------------------------------------------------------------------------
// AND THE TICK CAN BE SEEN ON EVERY CHIP. The chosen chip carries a tick; it
// was always white, so on the page's own default, the white chip, it measured
// 1:1 and the ring alone said which colour was chosen. The tick's ink is picked
// per chip (`tickInkOn`, color.ts), and every chip of every palette, as it is
// painted in light and in dark, must carry a tick at 3:1 (WCAG 1.4.11).
{
    const { relLum, hexToRgb, tickInkOn, TICK_INK } = await import(pathToFileURL(path.join(ROOT, 'src/utils/color.ts')).href);
    const { tintSwatch } = await import(pathToFileURL(path.join(ROOT, 'src/utils/themeRamp.ts')).href);
    const ratio = (a, b) => {
        const [x, y] = [relLum(hexToRgb(a)), relLum(hexToRgb(b))].sort((p, q) => q - p);
        return (x + 0.05) / (y + 0.05);
    };
    ok('ColorField draws its tick in the ink tickInkOn picks for the chip',
        typeof tickInkOn === 'function' && TICK_INK.dark === '#000000' && TICK_INK.light === '#ffffff'
            && /<Check[\s\S]{0,500}?tickInkOn\(swatch\(color\)\) === 'dark'\s*\?\s*'text-black [^']*'\s*:\s*'text-white /.test(FIELD),
        'a tick in one fixed ink vanishes on a chip of the same lightness');
    const project = palette(FIELD, 'PROJECT_COLORS') || [];
    const chips = [];
    for (const mode of ['light', 'dark']) {
        for (const { hex, name } of LISTS[0][1] || []) chips.push([`page ${name} (${mode})`, tintSwatch(mode, hex)]);
    }
    for (const [label, list] of [['accent', LISTS[1][1]], ['icon', LISTS[2][1]], ['project', project]]) {
        for (const { hex, name } of list || []) chips.push([`${label} ${name}`, hex]);
    }
    const faint = typeof tickInkOn === 'function'
        ? chips.map(([label, bg]) => [label, bg, ratio(TICK_INK[tickInkOn(bg)], bg)]).filter(([, , r]) => !(r >= 3))
        : chips;
    ok(`the tick reaches 3:1 on all ${chips.length} chips, light and dark`,
        chips.length >= 64 && !faint.length,
        faint.slice(0, 6).map(([l, bg, r]) => `${l} ${bg}${r ? ` ${r.toFixed(2)}:1` : ''}`).join(', ') + (faint.length > 6 ? ` and ${faint.length - 6} more` : ''));
}

// ---------------------------------------------------------------------------
const json = process.argv.includes('--json');
if (json) {
    console.log(JSON.stringify({ checked, findings }, null, 2));
} else {
    const C = { r: '\x1b[31m', g: '\x1b[32m', d: '\x1b[2m', b: '\x1b[1m', x: '\x1b[0m' };
    console.log(`\n${C.b}The three palettes${C.x} ${C.d}(one order, three rungs)${C.x}\n`);
    if (!findings.length) {
        console.log(`  ${C.g}${checked} passed, 0 failed${C.x}\n`);
    } else {
        console.log(`  ${checked - findings.length} passed, ${C.r}${findings.length} failed${C.x}\n`);
        for (const f of findings) console.log(`  ${C.r}fail${C.x} ${f.name}\n        ${C.d}${f.detail}${C.x}`);
        console.log('');
    }
}
process.exit(findings.length ? 1 : 0);
