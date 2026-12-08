// server/instruments/font.js — the one font an instrument's picture is drawn in.
//
// Noto Sans (SIL Open Font License 1.1, notice in THIRD_PARTY_NOTICES.md),
// regular and bold, shipped in server/instruments/fonts/ so every build has it.
// One font everywhere means a text box measured on one machine is the text box
// a learner sees on another, and a character it has no glyph for is refused
// by the checks rather than drawn as a box, or in whatever font the system
// happened to fall back to.

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'fonts');

export const FONT_FAMILY = 'Terramentor Instrument Sans';
export const FONT_FILES = Object.freeze([join(dir, 'NotoSans-Regular.ttf'), join(dir, 'NotoSans-Bold.ttf')]);

let registered = false;

/** Register both faces with the canvas library, once per process. */
export async function registerFont() {
    if (registered) return;
    const { GlobalFonts } = await import('@napi-rs/canvas');
    for (const file of FONT_FILES) {
        if (!GlobalFonts.registerFromPath(file, FONT_FAMILY)) throw new Error(`could not load the instrument font ${file}`);
    }
    registered = true;
}

// The code points a TrueType font maps to a glyph, read from its `cmap` table
// (format 12 when present, else format 4).
function cmapCoverage(buf) {
    const tables = buf.readUInt16BE(4);
    let cmap = -1;
    for (let i = 0; i < tables; i++) {
        const rec = 12 + i * 16;
        if (buf.toString('latin1', rec, rec + 4) === 'cmap') cmap = buf.readUInt32BE(rec + 8);
    }
    if (cmap < 0) throw new Error('font has no cmap table');
    const subtables = [];
    for (let i = 0, n = buf.readUInt16BE(cmap + 2); i < n; i++) {
        const rec = cmap + 4 + i * 8;
        const offset = cmap + buf.readUInt32BE(rec + 4);
        subtables.push({ platform: buf.readUInt16BE(rec), encoding: buf.readUInt16BE(rec + 2), format: buf.readUInt16BE(offset), offset });
    }
    const pick = subtables.find((s) => s.format === 12 && (s.platform === 3 || s.platform === 0))
        || subtables.find((s) => s.format === 4 && (s.platform === 3 || s.platform === 0));
    if (!pick) throw new Error('font has no Unicode cmap');
    const out = new Set();
    const at = pick.offset;
    if (pick.format === 12) {
        const groups = buf.readUInt32BE(at + 12);
        for (let g = 0; g < groups; g++) {
            const rec = at + 16 + g * 12;
            const start = buf.readUInt32BE(rec);
            const end = buf.readUInt32BE(rec + 4);
            const glyph = buf.readUInt32BE(rec + 8);
            for (let c = start; c <= end; c++) if (glyph + (c - start) !== 0) out.add(c);
        }
        return out;
    }
    const segments = buf.readUInt16BE(at + 6) / 2;
    const ends = at + 14;
    const starts = ends + segments * 2 + 2;
    const deltas = starts + segments * 2;
    const ranges = deltas + segments * 2;
    for (let s = 0; s < segments; s++) {
        const end = buf.readUInt16BE(ends + s * 2);
        const start = buf.readUInt16BE(starts + s * 2);
        const delta = buf.readInt16BE(deltas + s * 2);
        const rangeAt = ranges + s * 2;
        const range = buf.readUInt16BE(rangeAt);
        for (let c = start; c <= end && c !== 0xFFFF; c++) {
            let glyph;
            if (range === 0) glyph = (c + delta) & 0xFFFF;
            else {
                const g = buf.readUInt16BE(rangeAt + range + (c - start) * 2);
                glyph = g === 0 ? 0 : (g + delta) & 0xFFFF;
            }
            if (glyph !== 0) out.add(c);
        }
    }
    return out;
}

let coverage = null;

/** The code points both faces can draw. */
export function fontCoverage() {
    if (!coverage) {
        const [regular, bold] = FONT_FILES.map((f) => cmapCoverage(readFileSync(f)));
        coverage = new Set([...regular].filter((c) => bold.has(c)));
    }
    return coverage;
}
