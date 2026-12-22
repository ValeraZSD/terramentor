#!/usr/bin/env node
// design-system-gates.mjs — screens are drawn in the colour TOKENS, and the
// tokens are readable in every theme a learner can pick.
//
// The tokens (src/utils/designTokens.ts, DESIGN.md) name what a colour is FOR:
// `bg-surface`, `text-muted`, `border-line`, `text-danger`. Dark mode, the
// page tint and "More contrast" reach them through the theme ramp, so a screen
// written in them needs no `dark:` twin and cannot pick a grey the theme does
// not know. Four parts:
//
//   1. THE RATCHET. Raw neutral colour classes (`text-slate-500`, `bg-white`,
//      `border-gray-200`), `dark:` variants, hex colours and text under 12px
//      (`text-2xs`, `text-[11px]`) are counted per file and held to
//      tools/design-system-baseline.json. A count may fall, never rise: the old
//      screens keep their debt until they move, a new line adds none. A file
//      that moved must lower its entry in the same change, so the debt it shed
//      cannot come back: `node tools/design-system-gates.mjs --update` (it never
//      raises one). Comments are not counted.
//   2. THE CONTRACT. Every token is a class Tailwind generates, a variable the
//      light AND the dark block declare (on `:root` and again on
//      `.page-canvas`, whose page pattern retints a rung), and a name DESIGN.md
//      lists. A token that is the accent has no variable: its class reads
//      `--accent-rgb` where it is drawn, as a course or a card sets its own.
//   3. THE CONTRAST. Every text token on every background it is drawn on, and
//      the status colours on the page, a card, a field and their soft fills,
//      in light and dark, untinted and in each of the sixteen tints, with and
//      without "More contrast": words at least 4.5:1; the strong and selected
//      edges 3:1. Every other token is in NOT_MEASURED with its reason; a
//      token in neither place fails.
//
//   4. NO BOX IN A BOX. An item of a topic's card in the study stream (its end,
//      an exercise on paper) draws no frame of its own: `ChapterGroup` is the
//      box and `ChapterSection` the hairline between items. A control keeps its
//      edge; a container with a border and rounded corners fails.
//
//   node tools/design-system-gates.mjs            the checks
//   node tools/design-system-gates.mjs --update   lower the baseline to today's counts
//   node tools/design-system-gates.mjs --json

import { readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import postcss from 'postcss';
import { parse } from '@babel/parser';
import tailwindcss from 'tailwindcss';
import loadConfig from 'tailwindcss/loadConfig.js';
import palette from 'tailwindcss/colors.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// CRLF to LF: Windows CI checks the files out with CRLF.
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const BASELINE = 'tools/design-system-baseline.json';

const findings = [];
let checked = 0;
const ok = (name, cond, detail) => { checked++; if (!cond) findings.push({ name, detail }); };

const { TOKEN_GROUPS, BG_TOKENS, TEXT_TOKENS, BORDER_TOKENS, STATUS_TOKENS, tokenVar } =
    await import('../src/utils/designTokens.ts');
const { themeVars, RUNGS, varName, baseVarName } = await import('../src/utils/themeRamp.ts');

// ---------------------------------------------------------------------------
// 1. The ratchet.
// ---------------------------------------------------------------------------
// The properties a colour class can set. `border-t-`, `ring-offset-` and the
// like are the property with a side or a part in between.
const PROP = '(?:bg|text|border|ring|divide|outline|from|via|to|fill|stroke|placeholder|decoration|caret|shadow|accent)(?:-[a-z]+)?';
const NEUTRAL = new RegExp(`(?<![\\w-])${PROP}-(?:(?:slate|gray|zinc|neutral|stone)-(?:50|[1-9]00|950)|white|black)(?![\\w-])`, 'g');
// The variant is glued to its class; `dark: boolean` and `{ dark: '#111' }`
// are TypeScript.
const DARK = /(?<![\w-])dark:(?=[^\s'"`,;)}])/g;
// Six- or eight-digit hex anywhere (a style, a constant), three- or four-digit
// only as an arbitrary class value: in quotes it could be a `#add` route.
const HEX = /#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?(?![\w-])|\[#[0-9a-fA-F]{3,4}\]/g;
const TINY = /(?<![\w-])text-(?:2xs|3xs|\[(?:[0-9]|1[01])(?:\.\d+)?px\])(?![\w-])/g;
const KINDS = { raw: NEUTRAL, dark: DARK, hex: HEX, tiny: TINY };

// A comment is not drawn: "no `dark:` twin" in a note must not count. The
// parser finds them, so `accept="image/*"` or a URL in a string or in JSX text
// is code, not the start of a comment. Comments become spaces. Text that does
// not parse is counted whole: more, never less. A `.ts` file is parsed without
// JSX, where `<Foo>bar` is a type assertion.
function uncommented(text, file = 'x.tsx') {
    let comments;
    try {
        const plugins = file.endsWith('.tsx') ? ['typescript', 'jsx'] : ['typescript'];
        comments = parse(text, { sourceType: 'module', plugins, errorRecovery: true }).comments;
    } catch {
        return text;
    }
    if (!comments?.length) return text;
    let out = '';
    let at = 0;
    for (const { start, end } of comments) {
        out += text.slice(at, start) + text.slice(start, end).replace(/[^\n]/g, ' ');
        at = end;
    }
    return out + text.slice(at);
}

export function countDebt(text, file) {
    const out = {};
    const code = uncommented(text, file);
    for (const [kind, re] of Object.entries(KINDS)) {
        const n = (code.match(re) ?? []).length;
        if (n) out[kind] = n;
    }
    return out;
}

// The token a raw class most likely meant: the one whose LIGHT value is that
// rung, in the class's own family. The message names it, so the fix is a
// rename rather than a search.
const FAMILY = { bg: BG_TOKENS, text: TEXT_TOKENS, border: BORDER_TOKENS, ring: BORDER_TOKENS, divide: BORDER_TOKENS, outline: BORDER_TOKENS };
function suggest(cls) {
    const m = /(?:^|:)([a-z]+)(?:-[a-z]+)?-(?:(?:slate|gray|zinc|neutral|stone)-(\d+)|(white|black))$/.exec(cls.replace(/\/\d+$/, ''));
    if (!m) return null;
    const tokens = FAMILY[m[1]];
    if (!tokens) return null;
    const rung = m[2] ?? m[3];
    const hits = Object.entries(tokens).filter(([, [light]]) => light === rung).map(([name]) => `${m[1]}-${name}`);
    return hits.length ? hits.slice(0, 3).join(' / ') : null;
}

// What is scanned: every .ts and .tsx file under src, since a class string can
// live in any module (`ui/vocabulary.ts`, `utils/aiStatus.ts`). Not the
// translations (words, no classes) nor type declarations, nor the two files the
// tokens are made from (their hex IS the palette).
const SOURCES = new Set(['src/utils/themeRamp.ts', 'src/utils/designTokens.ts']);
function scanFiles() {
    const out = [];
    const walk = (dir) => {
        for (const name of readdirSync(path.join(ROOT, dir))) {
            const rel = `${dir}/${name}`;
            if (statSync(path.join(ROOT, rel)).isDirectory()) { if (rel !== 'src/locales') walk(rel); }
            else if (/\.tsx?$/.test(rel) && !rel.endsWith('.d.ts') && !SOURCES.has(rel)) out.push(rel);
        }
    };
    walk('src');
    return out.sort();
}

const counts = Object.fromEntries(scanFiles().map((f) => [f, countDebt(read(f), f)]).filter(([, c]) => Object.keys(c).length));

// The counter must count, or the ratchet holds nothing.
{
    const sample = 'bg-white dark:bg-slate-800 text-slate-500 can-hover:hover:border-gray-200/60 border-[#abcdef] text-2xs '
        + 'text-[11px] bg-surface text-muted border-line whitespace-nowrap text-white-ish #add style={{ color: "#1a2b3c" }}';
    const c = countDebt(sample);
    ok('the ratchet counts raw neutrals, dark: variants, hex and text under 12px, and no token',
        c.raw === 4 && c.dark === 1 && c.hex === 2 && c.tiny === 2,
        `counted ${JSON.stringify(c)} in the control line, expected raw 4, dark 1, hex 2, tiny 2`);
    const notes = countDebt('/* no dark: twin, not text-slate-500 */ {/* bg-white */}\n  // dark:bg-slate-800\nconst u = "https://x.test/a"; // text-2xs\nbg-white');
    ok('a comment is not counted, a class after one is',
        JSON.stringify(notes) === '{"raw":1}', `counted ${JSON.stringify(notes)} in the comment line, expected {"raw":1}`);
    // A comment opener inside a string or JSX text is code: the classes after
    // it are drawn and counted; the real JSX comment further on is not.
    const strings = countDebt('const a = <div><input accept="image/*" className="text-slate-500" />see https://x.test // here\n'
        + '<p className="dark:text-slate-400 text-2xs">x</p>{/* bg-white */}</div>;\nconst s = "a // b"; const k = "bg-white";');
    ok('a comment opener inside a string or JSX text hides nothing',
        JSON.stringify(strings) === '{"raw":3,"dark":1,"tiny":1}', `counted ${JSON.stringify(strings)}, expected {"raw":3,"dark":1,"tiny":1}`);
    // A .ts type assertion `<Foo>bar` is not JSX: the file still parses and its comments still drop.
    const assertion = countDebt('const x = <string>y; // text-slate-500\n/* bg-white */ const c = "bg-white";', 'src/x.ts');
    ok('a .ts file with a type assertion parses, so its comments are not counted',
        JSON.stringify(assertion) === '{"raw":1}', `counted ${JSON.stringify(assertion)}, expected {"raw":1}`);
    const typed = countDebt('function f(dark: boolean) { return { light: 1, dark: 2, "x": dark ? "dark:p-1" : "" }; }');
    ok('a parameter or a key named dark is not a dark: variant',
        JSON.stringify(typed) === '{"dark":1}', `counted ${JSON.stringify(typed)}, expected {"dark":1}`);
    ok('the ratchet names the token a raw class meant',
        suggest('text-slate-500') === 'text-muted' && suggest('dark:bg-white')?.startsWith('bg-surface'),
        `text-slate-500 -> ${suggest('text-slate-500')}, bg-white -> ${suggest('dark:bg-white')}`);
}

const baseline = JSON.parse(read(BASELINE));
if (process.argv.includes('--update')) {
    // Lower only. A file whose count went UP, or a new file with any, fails
    // below instead; a file that is gone or clean drops out. An empty baseline
    // is the one exception: the first run takes today's counts.
    const first = Object.keys(baseline).length === 0;
    const next = {};
    for (const [file, c] of Object.entries(counts)) {
        const was = baseline[file] ?? {};
        const kept = {};
        for (const kind of Object.keys(KINDS)) {
            const v = first ? (c[kind] ?? 0) : Math.min(c[kind] ?? 0, was[kind] ?? 0);
            if (v) kept[kind] = v;
        }
        if (Object.keys(kept).length) next[file] = kept;
    }
    const sorted = Object.fromEntries(Object.keys(next).sort().map((k) => [k, next[k]]));
    writeFileSync(path.join(ROOT, BASELINE), `${JSON.stringify(sorted, null, 1)}\n`);
    const total = (b) => Object.values(b).reduce((s, c) => s + Object.values(c).reduce((a, n) => a + n, 0), 0);
    console.log(`${BASELINE}: ${Object.keys(baseline).length} files, ${total(baseline)} counted -> ${Object.keys(sorted).length} files, ${total(sorted)}`);
    Object.keys(baseline).forEach((k) => delete baseline[k]);
    Object.assign(baseline, sorted);
}

const rises = [];
const falls = [];
for (const [file, c] of Object.entries(counts)) {
    const was = baseline[file] ?? {};
    for (const kind of Object.keys(KINDS)) {
        const n = c[kind] ?? 0;
        const b = was[kind] ?? 0;
        if (n > b) rises.push({ file, kind, b, n });
        else if (n < b) falls.push(`${file}: ${kind} ${b} -> ${n}`);
    }
}
for (const file of Object.keys(baseline)) if (!(file in counts)) falls.push(`${file}: clean or gone`);
const fell = falls.length;
const WHAT = { raw: 'raw neutral colour classes', dark: '`dark:` variants', hex: 'hex colours', tiny: 'text classes under 12px' };
const examples = (file, kind) => {
    const found = [...new Set(uncommented(read(file), file).match(KINDS[kind]) ?? [])].slice(0, 4);
    return found.map((cls) => {
        const s = kind === 'raw' ? suggest(cls) : null;
        return s ? `${cls} (-> ${s})` : cls;
    }).join(', ');
};
ok('no file has more raw colours, dark: variants, hex or tiny text than its baseline', rises.length === 0,
    rises.map((r) => `${r.file}: ${WHAT[r.kind]} ${r.b} -> ${r.n} (e.g. ${examples(r.file, r.kind)}). Use the tokens in DESIGN.md: one class, no dark: twin. A renamed file: move its entry in ${BASELINE}`).join('\n        '));

// A file that moved holds its gain: its entry comes down with it, or the debt
// it shed could come back unseen.
ok('the baseline is lowered to every file that now carries less', falls.length === 0,
    `${falls.slice(0, 8).join('\n        ')}${falls.length > 8 ? `\n        and ${falls.length - 8} more` : ''}\n        Run: node tools/design-system-gates.mjs --update`);

// The primitives are the vocabulary every screen copies: nothing in
// src/components/ui/ may carry a `dark:` twin or a raw grey but the few the
// baseline names (a swatch's own edge, a video's black, the danger confirm).
const uiDebt = Object.entries(counts).filter(([f]) => f.startsWith('src/components/ui/'));
ok('the primitives in ui/ stay on the tokens (their baseline is the whole allowance)',
    uiDebt.every(([f]) => baseline[f]), `ui files with debt and no baseline: ${uiDebt.filter(([f]) => !baseline[f]).map(([f]) => f).join(', ')}`);

// ---------------------------------------------------------------------------
// 2. The contract: a class, a variable in both themes, a line in DESIGN.md.
// ---------------------------------------------------------------------------
const config = loadConfig(path.join(ROOT, 'tailwind.config.js'));
const PREFIX = { bg: ['bg'], text: ['text'], border: ['border', 'ring', 'divide', 'outline'], status: ['text', 'bg', 'border', 'ring'] };
const wanted = [];
for (const { group, tokens } of TOKEN_GROUPS) {
    for (const name of Object.keys(tokens)) for (const p of PREFIX[group]) wanted.push(`${p}-${name}`);
}
const css = (await postcss([tailwindcss({ ...config, content: [{ raw: wanted.join(' '), extension: 'html' }] })])
    .process('@tailwind base;\n@tailwind utilities;', { from: undefined })).css;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
// `.divide-line > :not([hidden]) ~ …`: the class, then anything but more name.
const missingClass = wanted.filter((cls) => !new RegExp(`\\.${escapeRe(cls)}(?![\\w-])[^{}]*\\{`).test(css));
ok('every token is a Tailwind class', missingClass.length === 0, `no rule for: ${missingClass.join(', ')}`);

// A token's name on a property it is not for (`ring-surface`: rings take the
// border tokens) is no class at all, and `ring-2` then draws Tailwind's blue.
const NAMES = [...new Set(TOKEN_GROUPS.flatMap(({ tokens }) => Object.keys(tokens)))].sort((a, b) => b.length - a.length);
const USE = new RegExp(`(?<![\\w-])(?:bg|text|border|ring|ring-offset|divide|outline|from|via|to)-(?:${NAMES.join('|')})(?![\\w-])`, 'g');
const used = new Map();
for (const f of scanFiles()) for (const [cls] of uncommented(read(f)).matchAll(USE)) if (!used.has(cls)) used.set(cls, f);
const usedCss = (await postcss([tailwindcss({ ...config, content: [{ raw: [...used.keys()].join(' '), extension: 'html' }] })])
    .process('@tailwind utilities;', { from: undefined })).css;
const noRule = [...used].filter(([cls]) => !new RegExp(`\\.${escapeRe(cls)}(?![\\w-])[^{}]*\\{`).test(usedCss));
ok('a token is used only on a property it has a class for', used.size > 20 && noRule.length === 0,
    noRule.map(([cls, f]) => `${cls} (${f})`).join(', ') || `only ${used.size} token classes found`);

const block = (selector) => {
    const m = new RegExp(`(?:^|\\})\\s*${escapeRe(selector)}\\s*\\{([^}]*)\\}`).exec(css);
    return m ? m[1] : '';
};
const LIGHT = block(':root,\n.page-canvas') || block(':root, .page-canvas');
const DARK_BLOCK = block('.dark,\n.dark .page-canvas') || block('.dark, .dark .page-canvas');
const undeclared = [];
const accentTokens = [];
for (const { group, tokens } of TOKEN_GROUPS) {
    for (const [name, pair] of Object.entries(tokens)) {
        // Picked by the table's own words, not by `followsAccent`, the code under test.
        if (pair.some((v) => v.split('/')[0] === 'accent')) { accentTokens.push([group, name]); continue; }
        const v = tokenVar(group, name);
        if (!LIGHT.includes(`${v}:`)) undeclared.push(`${v} (light)`);
        if (!DARK_BLOCK.includes(`${v}:`)) undeclared.push(`${v} (dark)`);
    }
}
ok('every token variable is declared for light and dark, on :root and .page-canvas',
    LIGHT !== '' && DARK_BLOCK !== '' && undeclared.length === 0,
    LIGHT && DARK_BLOCK ? `missing: ${undeclared.join(', ')}` : 'the token blocks are not in the built CSS (a safelist entry gone?)');

// A variable on `:root` holding `var(--accent-rgb)` is worked out THERE, from the
// app's accent, so a ring inside a course would stay the app's colour.
const accentLeaks = accentTokens.flatMap(([group, name]) => {
    const rules = PREFIX[group].map((p) => new RegExp(`\\.${p}-${name}(?![\\w-])[^{}]*\\{([^}]*)\\}`).exec(css)?.[1] ?? '');
    return [
        ...(LIGHT.includes(`${tokenVar(group, name)}:`) || DARK_BLOCK.includes(`${tokenVar(group, name)}:`) ? [`${tokenVar(group, name)} is declared`] : []),
        ...rules.filter((r) => !/var\(--accent-rgb\)/.test(r)).map(() => `a ${group}:${name} class reads no --accent-rgb`),
    ];
});
ok('an accent token reads --accent-rgb where it is drawn (a course or a card sets its own), through no variable of its own',
    accentTokens.length > 0 && accentLeaks.length === 0, accentLeaks.join(', ') || 'no accent token found');

const DESIGN = read('DESIGN.md');
// Named as a class in backticks, in any family the group has: `bg-inset`,
// `ring-control`, `text-danger`.
const unlisted = TOKEN_GROUPS.flatMap(({ group, tokens }) => Object.keys(tokens)
    .filter((name) => !new RegExp(`\`(?:${PREFIX[group].join('|')})-${name}\``).test(DESIGN))
    .map((name) => `${group}:${name}`));
ok('DESIGN.md names every token', unlisted.length === 0, `not in DESIGN.md: ${unlisted.join(', ')}`);

// ---------------------------------------------------------------------------
// 3. The contrast, in every theme a learner can set.
// ---------------------------------------------------------------------------
const lum = ([r, g, b]) => {
    const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
export const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const over = ([r, g, b, a], [R, G, B]) => [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a)];

// A token's value as RGBA in one theme: the ramp's rung, or Tailwind's colour.
function rgba(value, vars) {
    const [ref, pct] = value.split('/');
    const a = pct === undefined ? 1 : Number(pct) / 100;
    if (ref === 'black') return [0, 0, 0, a];
    if (RUNGS.includes(ref)) return [...vars[varName(ref)].split(' ').map(Number), a];
    if (ref.startsWith('@')) return [...vars[baseVarName(ref.slice(1))].split(' ').map(Number), a];
    const m = /^([a-z]+)-(\d+)$/.exec(ref);
    const hex = palette[m[1]][m[2]];
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
}

const FIELD_SRC = read('src/components/ui/ColorField.tsx');
const TINTS = [...(/export const THEME_TINTS = \[([\s\S]*?)\n\];/.exec(FIELD_SRC)?.[1] ?? '').matchAll(/'(#[0-9a-f]{6})'/g)].map((m) => m[1]);
ok('the tint shortlist is readable from the source', TINTS.length === 16, `found ${TINTS.length} tints, expected 16`);

// Each background with what it sits on (an alpha token is composited over it).
const ON = { canvas: null, surface: 'canvas', inset: 'surface', raised: 'surface', field: 'surface', popover: 'canvas',
    highlight: 'popover', hover: 'surface', fill: 'surface', 'fill-strong': 'surface', 'fill-page': 'canvas' };
const WORDS = ['strong', 'normal', 'secondary', 'muted'];
// Where each kind of words is drawn. Muted is a hint, never on a menu or a
// control's fill; a row's hint steps up to secondary under the pointer or a
// press (`hover`, `fill`: ui/List, ui/Disclosure). Under the pointer or the keys (`highlight`, `fill-strong`)
// the words step up to normal or strong: a Select's instruction row, a
// segmented button. The status words are on cards, fields and their own fill.
const PAIRS = [
    ...['canvas', 'surface', 'inset', 'raised', 'field'].flatMap((bg) => WORDS.map((t) => ['text', t, bg])),
    ...['popover', 'hover', 'fill', 'fill-page'].flatMap((bg) => ['strong', 'normal', 'secondary'].map((t) => ['text', t, bg])),
    ...['highlight', 'fill-strong'].flatMap((bg) => ['strong', 'normal'].map((t) => ['text', t, bg])),
];
const STATUS_WORDS = ['danger', 'warning', 'success', 'info'];
const SOFT = { danger: 'danger-soft', warning: 'warning-soft', success: 'success-soft' };
const EDGES = ['strong', 'selected'];
// The backgrounds status words and the edges are measured on.
const STATUS_ON = ['canvas', 'surface', 'field'];
const EDGE_ON = ['surface', 'field'];

// Every token is measured below or named here with the reason it is not, so a
// new token cannot ship believed-checked: add its pairs, or a line here.
const NOT_MEASURED = {
    bg: { control: 'an off switch or empty box; its edge carries it', 'on-accent': 'a knob on the accent, which the learner picks',
        track: 'the empty part of a bar', mark: 'a dot or tick beside words', disabled: 'disabled, exempt in WCAG 1.4.3',
        scrim: 'behind a modal' },
    text: { faint: 'a chevron, a decorative icon; as words only when disabled, exempt in WCAG 1.4.3', 'on-accent': 'words on the accent, which the learner picks',
        disabled: 'disabled, exempt in WCAG 1.4.3' },
    border: { hairline: 'between rows in one card', line: "a card's edge; the fill carries it", control: "a field's edge; its label and fill carry it",
        popover: "a menu's edge over its shadow", disabled: 'disabled, exempt in WCAG 1.4.3' },
    status: { 'danger-line': 'an edge beside status words', 'warning-line': 'an edge beside status words',
        'success-line': 'an edge beside status words', focus: 'the focus ring is the accent, which the learner picks' },
};
{
    const measured = {
        // A background counts only when a pair is measured ON it: being listed
        // in ON (what it is composited over) measures nothing.
        bg: new Set([...PAIRS.map(([, , b]) => b), ...STATUS_ON, ...EDGE_ON]),
        text: new Set(PAIRS.map(([, t]) => t)),
        border: new Set(EDGES),
        status: new Set([...STATUS_WORDS, ...Object.values(SOFT)]),
    };
    const groups = { bg: BG_TOKENS, text: TEXT_TOKENS, border: BORDER_TOKENS, status: STATUS_TOKENS };
    const loose = Object.entries(groups).flatMap(([g, table]) => Object.keys(table)
        .filter((k) => !measured[g].has(k) && !(k in NOT_MEASURED[g])).map((k) => `${g} ${k}`));
    ok('every token is measured or named in NOT_MEASURED with a reason', loose.length === 0,
        `${loose.join(', ')}: add its contrast pairs, or a NOT_MEASURED line saying why not`);
    const stale = Object.entries(NOT_MEASURED).flatMap(([g, m]) => Object.keys(m).filter((k) => !(k in groups[g]) || measured[g].has(k)).map((k) => `${g} ${k}`));
    ok('NOT_MEASURED names only tokens that exist and are not measured', stale.length === 0, stale.join(', '));
}

function measureTheme(mode, tint, more, tokens = { BG_TOKENS, TEXT_TOKENS, BORDER_TOKENS, STATUS_TOKENS }) {
    const vars = themeVars(mode, tint, more);
    const i = mode === 'light' ? 0 : 1;
    const bgCache = {};
    const bg = (name) => {
        if (bgCache[name]) return bgCache[name];
        const c = rgba(tokens.BG_TOKENS[name][i], vars);
        const under = ON[name] ? bg(ON[name]) : [255, 255, 255];
        return (bgCache[name] = over(c, under));
    };
    const fails = [];
    const need = (what, fg, back, min) => {
        const r = ratio(fg, back);
        if (r < min) fails.push({ what, r, min });
    };
    for (const [, t, b] of PAIRS) need(`text-${t} on bg-${b}`, over(rgba(tokens.TEXT_TOKENS[t][i], vars), bg(b)), bg(b), 4.5);
    for (const s of STATUS_WORDS) {
        const fg = (back) => over(rgba(tokens.STATUS_TOKENS[s][i], vars), back);
        for (const b of STATUS_ON) need(`text-${s} on bg-${b}`, fg(bg(b)), bg(b), 4.5);
        // Its own fill, on a card; danger also in a menu (a Delete row under
        // the pointer), the one status a menu row has.
        for (const under of SOFT[s] ? (s === 'danger' ? ['surface', 'popover'] : ['surface']) : []) {
            const soft = over(rgba(tokens.STATUS_TOKENS[SOFT[s]][i], vars), bg(under));
            need(`text-${s} on bg-${SOFT[s]} over bg-${under}`, fg(soft), soft, 4.5);
        }
    }
    for (const e of EDGES) {
        for (const b of EDGE_ON) need(`border-${e} on bg-${b}`, over(rgba(tokens.BORDER_TOKENS[e][i], vars), bg(b)), bg(b), 3);
    }
    return fails;
}

const themes = [];
for (const mode of ['light', 'dark']) for (const tint of [null, ...TINTS]) for (const more of [false, true]) themes.push([mode, tint, more]);
// One line per pair: how many themes it fails in, and the worst of them.
const byPair = new Map();
for (const [mode, tint, more] of themes) {
    for (const f of measureTheme(mode, tint, more)) {
        const theme = `${mode}${tint ? ` ${tint}` : ''}${more ? ' more-contrast' : ''}`;
        const p = byPair.get(f.what) ?? { n: 0, worst: f, theme, min: f.min };
        p.n++;
        if (f.r < p.worst.r) Object.assign(p, { worst: f, theme });
        byPair.set(f.what, p);
    }
}
ok(`every token pair is readable in all ${themes.length} themes (2 modes x 17 tints x more contrast)`,
    byPair.size === 0, [...byPair].map(([what, p]) =>
        `${what}: under ${p.min}:1 in ${p.n} theme(s), worst ${p.worst.r.toFixed(2)}:1 (${p.theme})`).join('\n        '));

// Control: a token table with muted text one rung too faint must fail, or the
// measurement measures nothing.
{
    const faint = { ...TEXT_TOKENS, muted: ['400', '600'] };
    const fails = measureTheme('light', null, false, { BG_TOKENS, TEXT_TOKENS: faint, BORDER_TOKENS, STATUS_TOKENS });
    ok('the contrast check fails muted text drawn one rung too faint', fails.some((f) => f.what === 'text-muted on bg-surface'),
        `with muted at slate-400 the check found: ${fails.map((f) => f.what).join('; ') || 'nothing'}`);
}

// ---------------------------------------------------------------------------
// 4. No box in a box.
// ---------------------------------------------------------------------------
{
    const CONTAINER = /<(div|section|details|aside|ul|ol|li|p|blockquote)\b[^<]*?className=(?:"([^"]*)"|\{`([^`]*)`)/g;
    const framed = (src) => [...src.matchAll(CONTAINER)].map((m) => m[2] ?? m[3])
        .filter((c) => /(^|\s)rounded-(md|lg|xl|2xl)(\s|$)/.test(c) && /(^|\s)border(-2)?(\s|$)/.test(c));
    for (const item of ['CheckpointCard', 'PracticeCard']) {
        const boxes = framed(read(`src/components/feed/${item}.tsx`));
        ok(`${item} draws no box inside the topic's card`, boxes.length === 0, boxes.join('\n        '));
    }
    ok('the box check fails a framed container', framed('<div ref={r} className="space-y-3 rounded-xl border border-accent/30 bg-accent/5 p-4">').length === 1
        && framed('<div className="space-y-3">').length === 0, 'the pattern reads no frame');
}

// ---------------------------------------------------------------------------
const json = process.argv.includes('--json');
const total = Object.values(counts).reduce((s, c) => s + Object.values(c).reduce((a, n) => a + n, 0), 0);
if (json) {
    console.log(JSON.stringify({ checked, findings, debt: { files: Object.keys(counts).length, total } }, null, 2));
} else {
    const C = { r: '\x1b[31m', g: '\x1b[32m', d: '\x1b[2m', b: '\x1b[1m', x: '\x1b[0m' };
    console.log(`\n${C.b}The design system${C.x} ${C.d}(tokens, not raw greys; readable in every theme)${C.x}\n`);
    console.log(`  ${C.d}debt: ${total} raw colours, dark: variants, hex and tiny text in ${Object.keys(counts).length} files${fell ? `; ${fell} count(s) under the baseline, \`--update\` locks them in` : ''}${C.x}`);
    if (!findings.length) {
        console.log(`  ${C.g}${checked} passed, 0 failed${C.x}\n`);
    } else {
        console.log(`  ${checked - findings.length} passed, ${C.r}${findings.length} failed${C.x}\n`);
        for (const f of findings) console.log(`  ${C.r}fail${C.x} ${f.name}\n        ${C.d}${f.detail}${C.x}`);
        console.log('');
    }
}
process.exit(findings.length ? 1 : 0);
