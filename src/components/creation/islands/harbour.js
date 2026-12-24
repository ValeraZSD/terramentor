// Where the islands stand on a sea of this size, and how their names are broken
// into lines in any script.
import { clamp, hash, lab, mix } from './kit.js';

// ---- where things stand: the order one reads in. A tall screen is read from the top down, by turns on the left and on the right; a wide one from left to right, then the next row.
// The islands are made as large as they can be with all their names and counts under them. lab: [width, height] of what stands under each island; ext: how far each one reaches up, down, left and right, in half widths
const columns = (n, tall, fh) =>
    tall ? (n > (fh < 420 ? 8 : 10) ? 3 : n > 1 ? 2 : 1) : n < 5 ? n : n < 11 ? Math.ceil(n / 2) : Math.ceil(n / 3);
function harbour(n, tall, f, foot, sd, lab, ext, crowd, hang = 0) {
    // hang: how far the sign of the phase in work reaches below its name. It needs no room of its own: the island below is not begun while it hangs there, so no landmark stands in that water yet
    const j = (i, k) => hash((sd * 91 + i * 7 + k * 131) | 0) - 0.5,
        cols = columns(n, tall, f.h),
        rows = Math.ceil(n / cols),
        zig = cols === 2 && tall,
        cell = f.w / cols;
    if (n === 1) {
        const r = Math.min(f.w * 0.36, f.h * 0.42, (foot - f.y - 30 - lab[0][1]) / 1.5);
        return { R: r, list: [[f.x + f.w * 0.5, Math.min(f.y + f.h * 0.5, foot - lab[0][1] - r * 0.72), r, f.x + f.w * 0.5]] };
    }
    const lean = zig ? 0 : (j(1, 9) > 0 ? 1 : -1) * cell * 0.06,
        size = (i) =>
            (zig ? mix(0.95, 1.05, i / (n - 1)) : rows > 1 ? mix(0.95, 1.05, Math.floor(i / cols) / (rows - 1)) : 1) * (1 + 0.06 * j(i, 1)),
        gap = crowd ? (hang ? 7 : 3) : tall ? 9 : rows > 2 ? 14 : 24,
        head = crowd ? 15 : tall ? 14 : 16,
        over = (a, b, c, d) => b > c && a < d; // head: room for the landmark above the coast
    const put = (R) => {
        const o = [];
        let low = 0;
        for (let i = 0; i < n; i++) {
            const r = R * size(i),
                c = i % cols,
                row = (i / cols) | 0,
                m = row === rows - 1 ? n - cols * row : cols,
                [a, b, l, q] = ext[i].map((v) => v * r),
                up = a + head,
                lw = lab[i][0] / 2;
            let x = zig
                ? f.x + f.w * (0.5 + (c ? 1 : -1) * (n < 4 ? 0.2 : 0.25)) + j(i, 2) * 6
                : f.x + f.w / 2 + (c - (m - 1) / 2) * cell + (rows > 1 && m === cols ? (row % 2 ? 1 : -1) * lean : 0) + j(i, 2) * cell * 0.05;
            x = clamp(x, f.x + l + 7, f.x + f.w - q - 7);
            const lx = clamp(
                hang ? (zig ? f.x + f.w * (0.5 + (c ? 1 : -1) * 0.25) : f.x + f.w / 2 + (c - (m - 1) / 2) * cell) : x,
                f.x + lw + 9,
                f.x + f.w - lw - 8,
            );
            let y = (tall ? f.y : f.y + 12 + (row || (c && c < cols - 1) ? 0 : 24)) + up; // the corner buttons stay free
            for (let k = 0; k < i; k++) {
                const p = o[k];
                if (!zig && p.row === row) continue; // land keeps clear of the names above it and names keep clear of land and names beside them; only land may stand before land
                if (over(x - l, x + q, p.lx - p.lw - 3, p.lx + p.lw + 3)) y = Math.max(y, p.low + gap + up);
                if (over(x - l, x + q, p.x - p.l, p.x + p.q)) y = Math.max(y, p.y + p.b + up);
                if (over(lx - lw - 5, lx + lw + 5, p.lx - p.lw, p.lx + p.lw)) y = Math.max(y, p.low - b);
                if (over(lx - lw - 3, lx + lw + 3, p.x - p.l, p.x + p.q)) y = Math.max(y, p.y + p.b - b);
            }
            if (zig && i) y = Math.max(y, o[i - 1].y + r * (crowd ? 0.22 : 0.34));
            o.push({ x, y, r, lx, l, q, b, lw, row, low: 0 });
            if (!zig && (c === m - 1 || i === n - 1)) {
                const top = Math.max(...o.filter((p) => p.row === row).map((p) => p.y));
                for (const p of o)
                    if (p.row === row) {
                        const k = o.indexOf(p);
                        p.y = top + (rows === 1 ? (k % 2 === (sd > 0.5 ? 1 : 0) ? 0.3 : 0) * p.r : 5 + 10 * j(k, 3));
                        p.low = p.y + p.b + 3 + lab[k][1];
                    }
            } // a row is a row, but no ruler laid it
            else if (zig) o[i].low = y + b + 3 + lab[i][1];
        }
        for (const p of o) low = Math.max(low, p.low + hang);
        return { o, low };
    };
    let a = 4,
        b = zig ? f.w * (n < 4 ? 0.27 : crowd ? 0.245 : 0.232) : Math.min(cell * (n < 5 ? 0.43 : 0.385), f.h * 0.36),
        best = put(a);
    {
        const q = put(b);
        if (q.low <= foot) {
            a = b;
            best = q;
        }
    }
    for (let k = 0; k < 11 && b - a > 0.3; k++) {
        const m = (a + b) / 2,
            q = put(m);
        if (q.low <= foot) {
            a = m;
            best = q;
        } else b = m;
    }
    const S = Math.max(0, foot - best.low);
    return {
        R: a,
        list: best.o.map((p, i) => [
            p.x,
            p.y + S * (zig ? 0.04 + (0.92 * i) / (n - 1) : rows === 1 ? 0.45 : 0.1 + (0.78 * p.row) / (rows - 1)),
            p.r,
            p.lx,
        ]),
    };
}
// ---- letters: which way a name is written (its first real letter says it), where it may be broken, and its smallest parts, so that none is ever cut through
const wayOf = (s) => {
    const m = /\p{L}/u.exec(s);
    return m && /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u.test(m[0]) ? 'rtl' : 'ltr';
};
const segs = (g) => {
        try {
            return new Intl.Segmenter(undefined, { granularity: g });
        } catch {
            return null;
        }
    },
    SEG = segs('grapheme'),
    SEGW = segs('word'),
    CLOSE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const letters = (s) =>
    SEG ? Array.from(SEG.segment(s), (x) => x.segment) : s.match(/\P{M}(?:\p{M}|[\ufe0e\ufe0f\u{1f3fb}-\u{1f3ff}]|\u200d\P{M})*/gu) || [];
// the parts a name may be broken between: its words; in writing without spaces the words a dictionary finds (or the single signs); with `more` also after a hyphen or a stroke
function pieces(s, more) {
    const o = [];
    for (const w of s.match(/\S+\s*/gu) || []) {
        if (CLOSE.test(w)) {
            let first = true;
            for (const x of SEGW ? SEGW.segment(w) : letters(w).map((segment) => ({ segment, isWordLike: /[\p{L}\p{N}]/u.test(segment) }))) {
                if (first || x.isWordLike) o.push(x.segment);
                else o[o.length - 1] += x.segment;
                first = false;
            }
        } else if (more) o.push(...w.match(/[^-\u2010\u2013\/]+(?:[-\u2010\u2013\/]+\s*)?|[-\u2010\u2013\/]+\s*/gu));
        else o.push(w);
    }
    return o;
}
const spiral = (i, n, turn, out) => {
    const r = n === 1 ? 0 : out * Math.sqrt((i + (n < 4 ? 0.75 : 0.45)) / n),
        a = turn + i * 2.39996;
    return [Math.cos(a) * r, Math.sin(a) * r];
};
// an island's parts: round a bay, close together, or in a chain
function parts(kind, i, n, turn) {
    if (n < 3 || kind === 1) return spiral(i, n, turn, 0.6);
    const k = ((i + 0.5) / n) * 2 - 1;
    if (kind === 0) {
        const a = turn + k * 2.05,
            r = 0.6 + 0.06 * Math.sin(i * 2.4);
        return [Math.cos(a) * r, Math.sin(a) * r];
    }
    return [k * 0.84, 0.36 * Math.sin(k * 2.6 + turn)];
}
const turnTo = (a, b, k) => {
    let d = (b - a) % 6.28318;
    if (d > 3.14159) d -= 6.28318;
    if (d < -3.14159) d += 6.28318;
    return a + d * k;
};

export {
    columns, harbour, wayOf, letters, pieces, spiral, parts, turnTo,
};
