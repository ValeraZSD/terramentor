// The islands' small tools: numbers, seeds, colour (OKLCH in, linear light out)
// and the two tiles every picture is made of (waves, noise).

const ENTER = 1.0,
    LEAVE = 0.85,
    SAY = 0.17,
    TH = 0.74,
    F0 = 1500 / 844;
const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x),
    mix = (a, b, k) => a + (b - a) * k,
    mix3 = (a, b, k) => a.map((v, i) => mix(v, b[i], k));
const ss = (a, b, x) => {
        x = clamp((x - a) / (b - a));
        return x * x * (3 - 2 * x);
    },
    fr = (x) => x - Math.floor(x);
const hyp = (a, b) => Math.sqrt(a * a + b * b),
    HT = new Float32Array(4096);
for (let i = 0; i < 4096; i++) HT[i] = fr(Math.sin(i * 127.1 + 11.7) * 43758.5453);
const hash = (n) => HT[n & 4095];
const hid = (s, k = 0) => {
    let h = 2166136261 ^ (k * 7919);
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    h ^= h >>> 15;
    h = Math.imul(h, 2246822519);
    h ^= h >>> 13;
    return (h >>> 0) / 4294967296;
};

// the same for many questions about one thing: its name is read once
const seeds = new Map(),
    pick = (s, k) => {
        let h = seeds.get(s);
        if (h === undefined) {
            h = 2166136261;
            for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
            if (seeds.size > 4000) seeds.clear();
            seeds.set(s, h);
        }
        h = Math.imul(h ^ (k * 7919), 16777619);
        h ^= h >>> 15;
        h = Math.imul(h, 2246822519);
        h ^= h >>> 13;
        h = Math.imul(h, 3266489917);
        h ^= h >>> 16;
        return (h >>> 0) / 4294967296;
    };

// ---- colour: OKLCH in, linear light out
function lch(L, C, h) {
    for (let i = 0; i < 14; i++, C *= 0.9) {
        const a = C * Math.cos(h),
            b = C * Math.sin(h),
            l = (L + 0.3963 * a + 0.2158 * b) ** 3,
            m = (L - 0.1056 * a - 0.0639 * b) ** 3,
            s = (L - 0.0895 * a - 1.2915 * b) ** 3;
        var c = [4.0767 * l - 3.3077 * m + 0.231 * s, -1.2685 * l + 2.6098 * m - 0.3413 * s, -0.0042 * l - 0.7034 * m + 1.7076 * s];
        if (Math.min(...c) > -0.002 && Math.max(...c) < 1.02) break;
    }
    return c.map((v) => clamp(v));
}
function lab(rgb) {
    const c = rgb.map((v) => v ** 2.2),
        l = Math.cbrt(0.4122 * c[0] + 0.5363 * c[1] + 0.0515 * c[2]),
        m = Math.cbrt(0.2119 * c[0] + 0.6807 * c[1] + 0.1074 * c[2]),
        s = Math.cbrt(0.0883 * c[0] + 0.2817 * c[1] + 0.63 * c[2]);
    const a = 1.978 * l - 2.4286 * m + 0.4506 * s,
        b = 0.0259 * l + 0.7828 * m - 0.8087 * s;
    return { C: hyp(a, b), h: Math.atan2(b, a) };
}
const D2R = Math.PI / 180,
    srgb = (c) => c.map((v) => clamp(v) ** (1 / 2.2)),
    css = (c, a = 1) =>
        `rgba(${srgb(c)
            .map((v) => Math.round(v * 255))
            .join(',')},${a})`;
// the sea keeps the colour of a sea in every accent: it only leans. The accent itself lives in c0/c1 (shallows), sail, roofs.
function palette(rgb, dark, mood, tile = 0) {
    const c = lab(rgb),
        C = Math.min(0.15, c.C),
        h = c.h,
        H = (h / D2R + 360) % 360,
        cool = ss(135, 160, H) * ss(285, 262, H);
    const sea = ((cool ? mix(246, 238 + (H - 222) * 0.4, cool) : 246) - (dark ? 0 : 14) + [6, -4, -16][mood]) * D2R,
        tiles = [
            [0.47, 0.045, 195],
            [0.44, 0.03, 250],
            [0.51, 0.105, 36],
        ][tile],
        tileOf = (l, k) => mix3(lch(tiles[0] + l, tiles[1] * k, tiles[2] * D2R), lch(0.5 + l, C * 0.7, h), cool ? 0.1 : 0.35),
        sh = (d) => sea - d * D2R,
        live = (L, k, w) => mix3(lch(L, 0.085 * k, sh(cool ? 34 : 44)), lch(L, C * k, h + (cool ? mix(20, -26, ss(170, 225, H)) * D2R : 0)), w);
    const sun = mood ? 62 : 74;
    return dark
        ? {
              own: 1 - cool,
              c3: lch(mood ? 0.205 : 0.235, 0.058, sea),
              c2: lch(mood ? 0.33 : 0.35, 0.082, sh(6)),
              c1: live(0.54, 1.0, cool ? 0.45 : 0.06),
              c0: live(0.8, cool ? 0.86 : 0.62, cool ? 0.45 : 0.62),
              cQ: lch(0.172, 0.046, sea),
              calmc: lch(0.27, 0.042, sh(4)),
              calmb: lch(0.215, 0.042, sh(10)),
              sand: lch(0.84, 0.035, 88 * D2R),
              leaf: lch(0.4, 0.066, 152 * D2R),
              leaf2: lch(0.58, 0.085, 135 * D2R),
              rock: lch(0.64, 0.024, 225 * D2R),
              wall: lch(0.94, 0.035, 78 * D2R),
              roof: tileOf(-0.06, 0.75),
              wood: lch(0.4, 0.045, 58 * D2R),
              sail: mix3(lch(0.9, 0.04, 78 * D2R), lch(0.62, C * 1.1, h), cool ? 0.2 : 0.5),
              sun: lch(0.84, 0.042, 232 * D2R).map((v) => v * 1.0),
              sky: lch(0.5, 0.065, 246 * D2R).map((v) => v * 0.85),
              haze: mood === 1 ? lch(0.42, 0.062, 252 * D2R) : mood === 2 ? lch(0.46, 0.055, 198 * D2R) : lch(0.54, 0.034, 236 * D2R),
              foam: live(0.9, 0.3, cool ? 0.6 : 0.35),
              glit: lch(0.86, 0.06, 228 * D2R),
              lamp: lch(0.8, 0.135, (cool ? 68 : mix(68, clamp(H, 48, 78), 0.5)) * D2R),
              ink: [0.93, 0.95, 0.97],
          }
        : {
              own: 1 - cool,
              c3: lch(0.475, 0.092, sea),
              c2: lch(0.58, 0.098, sh(12)),
              c1: live(0.75, 0.95, cool ? 0.3 : 0.05),
              c0: live(0.92, 0.44, cool ? 0.3 : 0.58),
              cQ: lch(0.875, 0.042, sh(22)),
              calmc: lch(0.745, 0.058, sh(12)),
              calmb: lch(0.775, 0.066, sh(27)),
              sand: lch(0.87, 0.045, 80 * D2R),
              leaf: lch(0.37, 0.06, 145 * D2R),
              leaf2: lch(0.52, 0.078, 124 * D2R),
              rock: lch(0.7, 0.028, 70 * D2R),
              wall: lch(0.93, 0.028, 82 * D2R),
              roof: tileOf(0.04, 1.15),
              wood: lch(0.48, 0.05, 60 * D2R),
              sail: mix3(lch(0.93, 0.03, 82 * D2R), lch(0.6, C * 0.95, h), 0.62),
              sun: lch(0.9, 0.062, sun * D2R).map((v) => v * 1.75),
              sky: lch(0.74, 0.055, 226 * D2R).map((v) => v * 0.92),
              haze: mood === 1 ? lch(0.88, 0.045, 58 * D2R) : mood === 2 ? lch(0.89, 0.026, 110 * D2R) : lch(0.88, 0.036, 72 * D2R),
              foam: mix3([0.93, 0.95, 0.96], live(0.95, 0.3, cool ? 0.8 : 0.5), 0.4),
              glit: lch(0.96, 0.045, sun * D2R),
              lamp: lch(0.8, 0.155, 68 * D2R),
              ink: lch(0.21, 0.035, sea),
          };
}

// ---- tiles
// one tile of real water: slopes in RG, height in B, and in A the caustics its surface throws (as the update wave has it)
function water() {
    const N = 256,
        T = new Float32Array(N),
        hx = new Float32Array(N * N),
        gx = new Float32Array(N * N),
        gy = new Float32Array(N * N),
        ca = new Float32Array(N * N);
    let i, x, y, j;
    for (i = 0; i < N; i++) T[i] = Math.sin((i / N) * 6.28318);
    for (i = 0; i < 18; i++) {
        const ang = i * 2.39996 + 0.5;
        let k = 1.6 + 8.5 * (i / 17) ** 1.3;
        const kx = Math.round(Math.cos(ang) * k),
            ky = Math.round(Math.sin(ang) * k),
            ph = (hash(i + 50) * N) | 0;
        k = hyp(kx, ky) || 1;
        const am = k ** -1.75;
        for (y = 0; y < N; y++)
            for (x = 0; x < N; x++) {
                const a = kx * x + ky * y + ph,
                    c = T[(a + 64) & 255] * am;
                j = y * N + x;
                hx[j] += T[a & 255] * am;
                gx[j] += c * kx;
                gy[j] += c * ky;
            }
    }
    for (y = 0; y < N; y++)
        for (x = 0; x < N; x++) {
            j = y * N + x;
            const X = x + gx[j] * 4.6 + 512,
                Y = y + gy[j] * 4.6 + 512,
                xi = X | 0,
                yi = Y | 0,
                fx = X - xi,
                fy = Y - yi;
            const r0 = (yi & 255) * N,
                r1 = ((yi + 1) & 255) * N,
                c0 = xi & 255,
                c1 = (xi + 1) & 255;
            ca[r0 + c0] += (1 - fx) * (1 - fy);
            ca[r0 + c1] += fx * (1 - fy);
            ca[r1 + c0] += (1 - fx) * fy;
            ca[r1 + c1] += fx * fy;
        }
    const o = new Uint8Array(N * N * 4);
    for (i = 0; i < N * N; i++) {
        const l = i % N,
            up = (i + N) % (N * N),
            dn = (i - N + N * N) % (N * N),
            rt = i - l + ((l + 1) % N),
            lf = i - l + ((l + 255) % N),
            lum = (ca[i] * 2 + ca[up] + ca[dn] + ca[rt] + ca[lf]) / 6;
        o[i * 4] = clamp(128 + gx[i] * 52, 0, 255);
        o[i * 4 + 1] = clamp(128 + gy[i] * 52, 0, 255);
        o[i * 4 + 2] = clamp(128 + hx[i] * 62, 0, 255);
        o[i * 4 + 3] = 255 * (1 - Math.exp(-Math.max(0, lum - 1) * 0.42));
    }
    return o;
}
function fbm(N, base, oct, sd) {
    // tiling value noise, 0..1, mean .5
    const o = new Float32Array(N * N);
    let am = 0.5,
        tot = 0;
    for (let k = 0, n = base; k < oct; k++, n *= 2, am *= 0.52) {
        tot += am;
        for (let y = 0; y < N; y++) {
            const py = (y / N) * n,
                cy = Math.floor(py),
                v = ss(0, 1, py - cy),
                r0 = (cy % n) * n,
                r1 = ((cy + 1) % n) * n;
            for (let x = 0; x < N; x++) {
                const px = (x / N) * n,
                    cx = Math.floor(px),
                    u = ss(0, 1, px - cx),
                    a = cx % n,
                    b = (cx + 1) % n,
                    s = sd + k * 97;
                o[y * N + x] += am * mix(mix(hash(a + r0 + s), hash(b + r0 + s), u), mix(hash(a + r1 + s), hash(b + r1 + s), u), v);
            }
        }
    }
    for (let i = 0; i < N * N; i++) o[i] = clamp((o[i] / tot - 0.5) * 1.55 + 0.5);
    return o;
}
function lace(N) {
    // foam: walls between bubbles of two sizes
    const o = new Float32Array(N * N),
        n1 = fbm(N, 6, 3, 1);
    const cell = (px, py, n, sd) => {
        const cx = Math.floor(px),
            cy = Math.floor(py);
        let a = 9,
            b = 9;
        for (let j = -1; j < 2; j++)
            for (let i = -1; i < 2; i++) {
                const k = ((cx + i + n) % n) + ((cy + j + n) % n) * n + sd,
                    dx = cx + i + hash(k) - px,
                    dy = cy + j + hash(k + 777) - py,
                    q = Math.sqrt(dx * dx + dy * dy);
                if (q < a) {
                    b = a;
                    a = q;
                } else if (q < b) b = q;
            }
        return clamp(1 - (b - a) * 2.2);
    };
    for (let y = 0; y < N; y++)
        for (let x = 0; x < N; x++) {
            const i = y * N + x,
                c = n1[i],
                wx = fr(x / N + (c - 0.5) * 0.05),
                wy = fr(y / N + (c - 0.5) * 0.05);
            o[i] = clamp(cell(wx * 11, wy * 11, 11, 5) * 0.62 + cell(wx * 27, wy * 27, 27, 300) * 0.3 + (c - 0.5) * 0.5);
        }
    return o;
}

export {
    clamp, mix, hash, lab, ENTER, LEAVE, SAY, TH, F0, mix3, ss, fr, hyp, hid, pick, lch, D2R, css, palette,
    water, fbm, lace,
};
