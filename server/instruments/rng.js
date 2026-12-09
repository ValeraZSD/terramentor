// server/instruments/rng.js — the seeded generator the harness draws with (knob
// values, seeds, the order options are served in). The instrument's own `rng`
// is the same generator (sfc32), defined inside the sandbox from its source
// (sandbox.js), with `int`, `pick` and `shuffle`; `weighted` is the harness's
// own, for drawing knobs. The two never share state.

import { createHash } from 'node:crypto';

/** Four 32-bit words from any label, for seeding. */
export function seedWords(label) {
    const h = createHash('sha256').update(String(label)).digest();
    return [h.readUInt32LE(0), h.readUInt32LE(4), h.readUInt32LE(8), h.readUInt32LE(12)];
}

/** SFC32: small, fast, and the same numbers on every engine. */
export function sfc32(a, b, c, d) {
    const next = () => {
        a |= 0; b |= 0; c |= 0; d |= 0;
        const t = (((a + b) | 0) + d) | 0;
        d = (d + 1) | 0;
        a = b ^ (b >>> 9);
        b = (c + (c << 3)) | 0;
        c = (c << 21) | (c >>> 11);
        c = (c + t) | 0;
        return (t >>> 0) / 4294967296;
    };
    for (let i = 0; i < 12; i++) next();
    return next;
}

/** A seeded generator: `int`, `pick` and `shuffle` as an instrument's `rng` has them, and `weighted`. */
export function seededRng(label) {
    const next = sfc32(...seedWords(label));
    const rng = () => next();
    rng.int = (min, max) => min + Math.floor(next() * (max - min + 1));
    rng.pick = (arr) => arr[Math.floor(next() * arr.length)];
    rng.shuffle = (arr) => {
        const a = Array.from(arr);
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(next() * (i + 1));
            [a[i], a[j]] = [a[j], a[i]];
        }
        return a;
    };
    rng.weighted = (values, weights) => {
        // Scaled to the largest first: weights too small to multiply by
        // (5e-324) draw in their proportions like any others.
        const top = Math.max(...weights);
        const scaled = weights.map((w) => w / top);
        const total = scaled.reduce((s, w) => s + w, 0);
        let r = next() * total;
        for (let i = 0; i < values.length; i++) {
            r -= scaled[i];
            if (r < 0) return values[i];
        }
        return values.at(-1);
    };
    return rng;
}
