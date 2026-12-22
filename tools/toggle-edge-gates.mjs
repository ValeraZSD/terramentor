#!/usr/bin/env node
// toggle-edge-gates.mjs — an unticked radio or tickbox can be seen.
//
// `ui/Radio.tsx` and `Checkbox.tsx` draw their box as a 2px edge round a fill
// the colour of the card. Off, the edge IS the control: there is nothing else
// to see. It was `slate-300` on white, 1.48:1, where WCAG 1.4.11 asks 3:1 of
// the boundary that identifies a control. This gate reads the unticked class
// string out of both files and measures the edge, composited, against every
// surface the two are drawn on, in light and dark, under the untinted theme and
// each of the 16 tints (the slate ramp is re-coloured per tint by `themeRamp`).
// The same arithmetic runs first on the OLD edge, which must fail.
//
//   node tools/toggle-edge-gates.mjs
//   node tools/toggle-edge-gates.mjs --worst    # the tightest surface per file and mode

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const worstOnly = process.argv.includes('--worst');

const findings = [];
let checked = 0;
const ok = (name, cond, detail) => { checked++; if (!cond) findings.push({ name, detail }); return cond; };

const FLOOR = 3;
const FILES = ['src/components/ui/Radio.tsx', 'src/components/Checkbox.tsx'];

// Where a radio or a tickbox is drawn: settings cards and dialogs (white /
// slate-800), the page itself (slate-100 / slate-900), and the tinted panels
// inside a card (slate-50 / slate-900 at 40%, slate-700 at 50%).
const SURFACES = {
    light: { 'card': ['white'], 'page': ['100'], 'panel (slate-50)': ['white', '50'] },
    dark: { 'card': ['800'], 'page': ['900'], 'panel (slate-900/40)': ['800', '900/40'], 'panel (slate-700/50)': ['800', '700/50'] },
};

const { relLum } = await import(pathToFileURL(path.join(ROOT, 'src/utils/color.ts')).href);
const { themeRamp } = await import(pathToFileURL(path.join(ROOT, 'src/utils/themeRamp.ts')).href);
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const ratio = (a, b) => { const x = relLum(a), y = relLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const over = (top, alpha, base) => top.map((c, i) => c * alpha + base[i] * (1 - alpha));

const tintBody = /export const THEME_TINTS = \[([\s\S]*?)\n\];/.exec(read('src/components/ui/ColorField.tsx'))?.[1] || '';
const TINTS = ['#ffffff', ...[...tintBody.matchAll(/'(#[0-9a-fA-F]{6})'/g)].map((m) => m[1])];
ok('the 16 theme tints parse', TINTS.length === 17, `${TINTS.length - 1} tints`);

// An edge token (`border-strong`) holds its light and dark rung in
// `src/utils/designTokens.ts`: read it there, as the stylesheet does.
const { BORDER_TOKENS } = await import(pathToFileURL(path.join(ROOT, 'src/utils/designTokens.ts')).href);
/** `'500/40'` or `'@700'` → ['500', 0.4] / ['700', 1]: the rung and its alpha. */
const rungOf = (v) => { const [r, a] = v.replace(/^@/, '').split('/'); return [r, a ? Number(a) / 100 : 1]; };

/**
 * `border-slate-500 dark:border-slate-400` → { light: ['500', 1], dark: ['400', 1] };
 * `border-strong` → the same pair, out of the token table.
 */
function edgeOf(classes) {
    const res = {};
    for (const c of classes.split(/\s+/)) {
        const token = BORDER_TOKENS[c.match(/^border-([a-z-]+)$/)?.[1]];
        if (token) { res.light = rungOf(token[0]); res.dark = rungOf(token[1]); continue; }
        const m = c.match(/^(dark:)?border-(slate-(\d+)|white)(?:\/(\d+))?$/);
        if (m) res[m[1] ? 'dark' : 'light'] = [m[3] ?? 'white', m[4] ? Number(m[4]) / 100 : 1];
    }
    return res;
}

function surfaceOf(ramp, layers) {
    let s = null;
    for (const layer of layers) {
        const [name, a] = layer.split('/');
        const c = hexRgb(ramp[name] ?? ramp.white);
        s = s ? over(c, a ? Number(a) / 100 : 1, s) : c;
    }
    return s;
}

/** The least ratio of an edge over every surface and tint in one mode. */
function worstFor(edge, mode) {
    let worst = { r: Infinity, ctx: '' };
    for (const tint of TINTS) {
        const ramp = themeRamp(mode, tint);
        for (const [sname, layers] of Object.entries(SURFACES[mode])) {
            const surface = surfaceOf(ramp, layers);
            const r = ratio(over(hexRgb(ramp[edge[0]] ?? ramp.white), edge[1], surface), surface);
            if (r < worst.r) worst = { r, ctx: `tint ${tint}, on the ${sname}` };
        }
    }
    return worst;
}

// The negative control: the old edge, slate-300 in light, must measure under the floor.
{
    const old = worstFor(['300', 1], 'light');
    ok('control: the old slate-300 edge measures under 3:1 in light', old.r < FLOOR, old.r.toFixed(2));
}

for (const file of FILES) {
    const src = read(file);
    // The unticked branch of the box's class ternary: the string after `:` that
    // carries a border, a fill and their dark pair.
    const off = /\?\s*'border-accent[^']*'\s*:\s*'([^']+)'/.exec(src)?.[1];
    if (!ok(`${file}: the unticked box's classes are found`, !!off, 'expected `? \'border-accent …\' : \'border-… bg-…\'`')) continue;
    const edge = edgeOf(off);
    for (const mode of ['light', 'dark']) {
        if (!ok(`${file}: the unticked box has a ${mode} edge colour`, !!edge[mode], off)) continue;
        const w = worstFor(edge[mode], mode);
        if (worstOnly) console.log(`  ${file} ${mode}: ${w.r.toFixed(2)}:1 at worst (${w.ctx})`);
        ok(`${file}: the unticked edge is ${FLOOR}:1 or more on every ${mode} surface`, w.r >= FLOOR,
            `${w.r.toFixed(2)}:1 (${w.ctx}), edge ${mode === 'dark' ? 'dark:' : ''}border-slate-${edge[mode][0]}`);
    }
}

const C = { r: '\x1b[31m', g: '\x1b[32m', d: '\x1b[2m', b: '\x1b[1m', x: '\x1b[0m' };
console.log(`\n${C.b}The unticked radio and tickbox${C.x} ${C.d}(edge against every surface, ${FLOOR}:1)${C.x}\n`);
if (!findings.length) console.log(`  ${C.g}${checked} passed, 0 failed${C.x}\n`);
else {
    console.log(`  ${checked - findings.length} passed, ${C.r}${findings.length} failed${C.x}\n`);
    for (const f of findings) console.log(`  ${C.r}fail${C.x} ${f.name}\n        ${C.d}${f.detail}${C.x}`);
    console.log('');
}
process.exit(findings.length ? 1 : 0);
