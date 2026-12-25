/**
 * A course being written, as islands that rise from the sea: one island a
 * phase, one house a topic, and a small boat that brings the light ashore.
 *
 * A height map (here, only the part that changed) -> light and shadows (GPU,
 * only that part) -> the still picture (ground, bed, houses, lamps: redrawn only
 * where something changed) -> the water over it (small, 30 a second) -> one
 * cheap pass that joins them -> names and boat -> the tide it comes in on, or
 * the lamp light it leaves in.
 *
 * It draws what `sceneState.ts` says and knows nothing of the run, the page or
 * the language: `env` (see islandsScene.d.ts) hands it all of that.
 */
import {
    ENTER, LEAVE, SAY, TH, F0, clamp, mix, mix3, ss, fr, hyp, hash, hid, pick, lch, lab, D2R, css, palette,
    water, fbm, lace,
} from './kit.js';
import {
    VS, BAKE, BASE, WATER, JOIN, ATLAS, BOAT, QV, QF, IN,
} from './shaders.js';
import {
    columns, harbour, wayOf, letters, pieces, spiral, parts, turnTo,
} from './harbour.js';

/** Seconds until the sea has come in over the page, and those it takes to leave. */
export const ENTER_S = ENTER;
export const LEAVE_S = LEAVE;

/** What each program is made of. The atlas is one program a kind of thing: one with all of them compiles for seconds. */
const PROGRAMS = {
    bake: [VS, BAKE],
    base: [VS, BASE],
    water: [VS, WATER],
    join: [VS, JOIN],
    quad: [QV, QF],
    boat: [VS, BOAT],
    in: [VS, IN],
};
for (let k = 0; k < 9; k++) PROGRAMS['m' + k] = [VS, `#define KD ${k}\n` + ATLAS];

const prepared = new WeakMap();
/**
 * Starts every program and asks none of them whether it is done, so the driver
 * makes them beside the page. Called while the form is open; `createIslands`
 * then finds them made.
 */
export function prepareIslands(gl) {
    let made = prepared.get(gl);
    if (made) return made;
    made = {};
    gl.getExtension('KHR_parallel_shader_compile');
    gl.getExtension('EXT_shader_texture_lod'); // the sources ask whether it is there
    for (const [name, sources] of Object.entries(PROGRAMS)) {
        const P = gl.createProgram();
        sources.forEach((source, i) => {
            const x = gl.createShader(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER);
            gl.shaderSource(x, source);
            gl.compileShader(x);
            gl.attachShader(P, x);
        });
        gl.bindAttribLocation(P, 0, 'a');
        gl.bindAttribLocation(P, 1, 'b');
        gl.linkProgram(P);
        made[name] = P;
    }
    // Sent off now: the browser keeps them back otherwise, and begins only when it is asked for one.
    gl.flush();
    prepared.set(gl, made);
    return made;
}

/** Whether the programs are made: asked before that, any question about one of them holds the page up. */
export function islandsReady(gl) {
    const x = gl.getExtension('KHR_parallel_shader_compile');
    return !x || gl.isContextLost() || Object.values(prepareIslands(gl)).every((P) => gl.getProgramParameter(P, x.COMPLETION_STATUS_KHR));
}

/** The colours of the page's own words over this sea, and of the water under them. */
export function seaInk(accent, dark) {
    const p = palette(accent, dark ? 1 : 0, 0);
    return {
        ink: css(dark ? [0.92, 0.95, 0.97] : p.ink.map((v) => v * 0.7)),
        chip: dark ? css(p.c3, 0.66) : 'rgba(250,251,250,.80)',
        water: css(p.cQ),
    };
}

export function createIslands(canvas, env) {
    const gl = env.gl,
        { w, h, dpr, dark, field, quiet, still } = env,
        rtl = !!env.rtl,
        floor = env.beside ? h : quiet.y, // where the free sea ends below: the page's words, or with those beside it the window
        EDGE = env.edge, // how far the buttons in the upper corners reach in from the left and from the right
        cw = canvas.width,
        ch = canvas.height,
        DK = dark ? 1 : 0;
    // ---- what makes this course's sea its own: side of the first island, light, land, buildings
    const cs = (k) => hid(env.seed || '', k),
        flip = !rtl, // the first island is where reading begins: until there is one the boat keeps to the other side of the sea
        mood = (cs(10) * 3) | 0,
        style = (cs(3) * 3) | 0,
        seed = cs(4),
        sx = cs(17) > 0.5 ? 1 : -1,
        tile = (cs(13) * 3) | 0;
    const pal = palette(env.accent, dark, mood, tile),
        tall = field.w < field.h * 1.15,
        U = 100 * clamp(Math.sqrt((field.w * field.h) / (tall ? 217000 : 716800)), 0.7, 2.4),
        FL = F0 * Math.max(h, 700),
        DIST = FL / U;
    const SUN = ((v) => v.map((x) => x / Math.hypot(...v)))(dark ? [0.66 * sx, 0.6, -0.46] : [0.7 * sx, 0.47, -0.48]);
    // ---- camera: looks down on the sea and holds still
    const cam0 = {
        ct: Math.cos(TH),
        st: Math.sin(TH),
        E: [0, DIST * Math.sin(TH), DIST * Math.cos(TH)],
        X: field.x + field.w / 2,
        Y: field.y + field.h * 0.5,
    };
    const project = (x, y, z, c = cam0) => {
        const vx = x - c.E[0],
            vy = y - c.E[1],
            vz = z - c.E[2],
            dz = -vy * c.st - vz * c.ct;
        return [c.X + (FL * vx) / dz, c.Y - (FL * (vy * c.ct - vz * c.st)) / dz, FL / dz];
    };
    const ground = (sx, sy) => {
        const c = cam0,
            u = (sx - c.X) / FL,
            v = (sy - c.Y) / FL,
            dy = -c.st - v * c.ct,
            dz = -c.ct + v * c.st,
            t = -c.E[1] / dy;
        return [u * t, c.E[2] + dz * t];
    };
    const tl = ground(0, 0),
        tr = ground(w, 0),
        bl = ground(0, floor + 30),
        X0 = Math.min(tl[0], bl[0]) - 0.1,
        X1 = Math.max(tr[0], -bl[0]) + 0.1,
        Z0 = tl[1] - 0.1,
        Z1 = bl[1];
    const texel = Math.max(1.85 / U, Math.sqrt(((X1 - X0) * (Z1 - Z0)) / 225000)),
        mw = Math.round((X1 - X0) / texel),
        mh = Math.round((Z1 - Z0) / texel),
        lw = Math.round(mw / 3),
        lh = Math.round(mh / 3);
    const Mp = [X0, Z0, 1 / (X1 - X0), 1 / (Z1 - Z0)],
        WS = dpr > 1.4 ? 0.5 : 0.75,
        ww = Math.round(cw * WS),
        wh = Math.round(ch * WS);
    // ---- gl helpers
    const progs = {},
        cur0 = {};
    let cur;
    const made = prepareIslands(gl);
    function prog(name) {
        const P = made[name];
        if (!gl.getProgramParameter(P, gl.LINK_STATUS) && !gl.isContextLost()) {
            const why = gl.getAttachedShaders(P).map((x) => gl.getShaderInfoLog(x)).join('');
            throw new Error(name + ': ' + (why || gl.getProgramInfoLog(P)));
        }
        P.u = {};
        progs[name] = P;
        use(name);
        for (const k in pal) if (k !== 'own') u(k, ...pal[k]);
        u('S', ...SUN);
        u('Cs', cam0.ct, cam0.st);
        u('dk', DK);
        u('YS', YS);
        u('Mp', ...Mp);
        u('Qy', floor);
        {
            const top = floor + (dark ? 30 : env.phone ? 4 : 14);
            u('Qc', w / 2, top + 1000, 0, 1000);
            u('Qb', 0);
            u('Qr', dark ? 140 : 70);
            u('Qw', quiet.x + quiet.w / 2, quiet.y + quiet.h * 0.46, quiet.w * (env.phone ? 0.95 : 0.72), quiet.h * 0.78);
        }
        for (const k in UNIT) gl.uniform1i(gl.getUniformLocation(P, k), UNIT[k]);
    }
    const UNIT = { H: 0, B: 1, L: 2, W: 3, N: 4, A: 5, T: 6, M: 7, K: 1, Q: 0 }; // K (the still picture) and Q (water) never meet B and H in one shader
    const bind = (unit, T) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, T);
    };
    const use = (n) => {
        cur = progs[n];
        gl.useProgram(cur);
    };
    const u = (n, ...a) => {
        if (!(n in cur.u)) cur.u[n] = gl.getUniformLocation(cur, n);
        if (cur.u[n]) gl['uniform' + a.length + 'f'](cur.u[n], ...a);
    };
    function tex(unit, tw, th, data, o = {}) {
        const T = gl.createTexture();
        bind(unit, T);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !!o.pre);
        if (o.canvas) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, o.canvas);
        else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, tw, th, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        const wr = o.wrap ? gl.REPEAT : gl.CLAMP_TO_EDGE;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wr);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wr);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, o.mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
        if (o.mip) gl.generateMipmap(gl.TEXTURE_2D);
        return T;
    }
    const target = (unit, tw, th) => {
        const T = tex(unit, tw, th, null),
            f = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, T, 0);
        return { f, w: tw, h: th, T };
    };
    const to = (t) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.f : null);
        gl.viewport(0, 0, t ? t.w : cw, t ? t.h : ch);
    };
    gl.getExtension('EXT_shader_texture_lod');
    const full = gl.createBuffer(),
        quads = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, full);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const screen = () => {
        gl.bindBuffer(gl.ARRAY_BUFFER, full);
        gl.enableVertexAttribArray(0);
        gl.disableVertexAttribArray(1);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const scissor = (r) => {
        if (!r) return gl.disable(gl.SCISSOR_TEST);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(r[0], r[1], Math.max(0, r[2] - r[0]), Math.max(0, r[3] - r[1]));
    };
    let YS = 0.15;
    // ---- tiles
    const NN = 256,
        nR = fbm(NN, 4, 5, 11),
        nG = fbm(NN, 24, 3, 500),
        nB = fbm(NN, 3, 5, 900),
        nA = lace(NN);
    {
        const o = new Uint8Array(NN * NN * 4);
        for (let i = 0; i < NN * NN; i++) {
            o[i * 4] = nR[i] * 255;
            o[i * 4 + 1] = nG[i] * 255;
            o[i * 4 + 2] = nB[i] * 255;
            o[i * 4 + 3] = nA[i] * 255;
        }
        tex(4, NN, NN, o, { wrap: 1, mip: 1 });
    }
    tex(3, 256, 256, water(), { wrap: 1, mip: 1 });
    // ---- height map, kept as sums so that one changing topic costs its own patch and no more
    const NPX = mw * mh,
        f32 = (n) => new Float32Array(n),
        aP = f32(NPX),
        aS = f32(NPX),
        aL = f32(NPX),
        aW = f32(NPX),
        aG = f32(NPX),
        aO = f32(NPX),
        lR = f32(lw * lh),
        lG = f32(lw * lh),
        lB = f32(lw * lh);
    const bytes = new Uint8Array(NPX * 4),
        lb = new Uint8Array(lw * lh * 4),
        wx = f32(NPX),
        wz = f32(NPX),
        rg = f32(NPX);
    const smp = (A, x, y) => {
        x = fr(x) * NN;
        y = fr(y) * NN;
        const a = x | 0,
            b = y | 0,
            f = x - a,
            g = y - b,
            r0 = b * NN,
            r1 = ((b + 1) % NN) * NN,
            a1 = (a + 1) % NN;
        return (A[r0 + a] * (1 - f) + A[r0 + a1] * f) * (1 - g) + (A[r1 + a] * (1 - f) + A[r1 + a1] * f) * g;
    };
    for (let j = 0; j < mh; j++)
        for (let i = 0; i < mw; i++) {
            const k = j * mw + i,
                x = X0 + (i + 0.5) * texel + seed * 7,
                z = Z0 + (j + 0.5) * texel + seed * 3;
            wx[k] = (smp(nR, x * 0.3, z * 0.3) - 0.5) * 0.62 + (smp(nR, x * 0.9 + 0.5, z * 0.9) - 0.5) * 0.2;
            wz[k] = (smp(nR, x * 0.3 + 0.37, z * 0.3 + 0.61) - 0.5) * 0.62 + (smp(nR, x * 0.9 + 0.2, z * 0.9 + 0.7) - 0.5) * 0.2;
            rg[k] = 1 - Math.abs(smp(nR, x * 0.52 + 0.2, z * 0.52) - 0.5) * 4;
        }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const hTex = tex(0, mw, mh, bytes),
        bT = target(1, mw, mh),
        lTex = tex(2, lw, lh, lb),
        stillT = target(1, cw, ch),
        waterT = target(0, ww, wh),
        sceneT = target(6, cw, ch);
    const LUT = f32(2049);
    for (let i = 0; i < 2049; i++) LUT[i] = 1 - Math.exp(-i / 256);
    // a hill or a pool of light, worked out once: which cells it touches and how much. A small one stays round its middle: the warp may bend it but never tear a piece off
    const sI = new Int32Array(NPX),
        sV = f32(NPX),
        none = { i: new Int32Array(0), v: f32(0), b: null };
    function hill(x, z, rx, rz, c, s, pw, warp) {
        const r = Math.max(rx, rz),
            near = warp && r < 0.42,
            m = near ? Math.min(r * 1.45, r + 0.45 * warp) : r + 0.45 * warp,
            i0 = Math.max(0, Math.floor((x - m - X0) / texel)),
            i1 = Math.min(mw - 1, Math.ceil((x + m - X0) / texel)),
            j0 = Math.max(0, Math.floor((z - m - Z0) / texel)),
            j1 = Math.min(mh - 1, Math.ceil((z + m - Z0) / texel));
        if (i1 < i0 || j1 < j0) return none;
        const ck = clamp(((x - X0) / texel) | 0, 0, mw - 1) + clamp(((z - Z0) / texel) | 0, 0, mh - 1) * mw,
            ox = wx[ck] * warp,
            oz = wz[ck] * warp,
            ca = c / rx,
            sa = s / rx,
            cb = c / rz,
            sb = s / rz,
            x1 = X0 + 0.5 * texel - x - ox;
        let n = 0; // the warp never moves the middle
        for (let j = j0; j <= j1; j++) {
            const Z1 = Z0 + (j + 0.5) * texel - z - oz,
                row = j * mw;
            for (let i = i0; i <= i1; i++) {
                const k = row + i;
                let X = x1 + i * texel,
                    Z = Z1;
                if (warp) {
                    X += wx[k] * warp;
                    Z += wz[k] * warp;
                }
                const a = X * ca + Z * sa,
                    b = Z * cb - X * sb;
                let v = 1 - a * a - b * b;
                if (near && v > 0) {
                    const p = x1 + ox + i * texel,
                        q = Z1 + oz,
                        e = (p * p + q * q) / (r * r) - 1;
                    if (e > 0) v -= e * 0.92;
                }
                if (v > 0) {
                    sI[n] = k;
                    sV[n++] = pw === 1 ? v : v * v;
                }
            }
        }
        return { i: sI.slice(0, n), v: sV.slice(0, n), b: [i0, j0, i1, j1], h: 1 };
    }
    // the small round shadows of one garden, all in one shape
    function clump(L) {
        let n = 0,
            b0 = mw,
            b1 = mh,
            b2 = -1,
            b3 = -1;
        for (const q of L) {
            if (q.main || q.d < 0) continue;
            const rx = q.s * 0.26,
                rz = q.s * 0.22,
                r = rx,
                i0 = Math.max(0, Math.floor((q.x - r - X0) / texel)),
                i1 = Math.min(mw - 1, Math.ceil((q.x + r - X0) / texel)),
                j0 = Math.max(0, Math.floor((q.z - r - Z0) / texel)),
                j1 = Math.min(mh - 1, Math.ceil((q.z + r - Z0) / texel));
            if (i1 < i0 || j1 < j0) continue;
            if (i0 < b0) b0 = i0;
            if (j0 < b1) b1 = j0;
            if (i1 > b2) b2 = i1;
            if (j1 > b3) b3 = j1;
            for (let j = j0; j <= j1; j++) {
                const b = (Z0 + (j + 0.5) * texel - q.z) / rz;
                for (let i = i0; i <= i1; i++) {
                    const a = (X0 + (i + 0.5) * texel - q.x) / rx,
                        v = 1 - a * a - b * b;
                    if (v > 0) {
                        sI[n] = j * mw + i;
                        sV[n++] = v;
                    }
                }
            }
        }
        return n ? { i: sI.slice(0, n), v: sV.slice(0, n), b: [b0, b1, b2, b3], h: 1 } : none;
    }
    function glow(x, z, rx, rn, rf) {
        // soft light; longer towards us (rn) than away (rf)
        const T = texel * 3,
            i0 = Math.max(0, Math.floor((x - rx - X0) / T)),
            i1 = Math.min(lw - 1, Math.ceil((x + rx - X0) / T)),
            j0 = Math.max(0, Math.floor((z - rf - Z0) / T)),
            j1 = Math.min(lh - 1, Math.ceil((z + rn - Z0) / T));
        if (i1 < i0 || j1 < j0) return none;
        let n = 0;
        for (let j = j0; j <= j1; j++)
            for (let i = i0; i <= i1; i++) {
                const X = (X0 + (i + 0.5) * T - x) / rx,
                    zz = Z0 + (j + 0.5) * T - z,
                    Z = zz / (zz > 0 ? rn : rf),
                    v = 1 - X * X - Z * Z;
                if (v > 0) {
                    sI[n] = j * lw + i;
                    sV[n++] = v * v;
                }
            }
        return { i: sI.slice(0, n), v: sV.slice(0, n), b: [i0, j0, i1, j1], h: 0 };
    }
    // what changed, as a few boxes: height map cells, light map cells, screen pixels
    const box = (L, b) => {
        if (!b) return;
        for (let i = 0; i < L.length; i++) {
            const o = L[i];
            if (o[0] <= b[2] + 6 && o[2] >= b[0] - 6 && o[1] <= b[3] + 6 && o[3] >= b[1] - 6) {
                L.splice(i, 1);
                return box(L, [Math.min(o[0], b[0]), Math.min(o[1], b[1]), Math.max(o[2], b[2]), Math.max(o[3], b[3])]);
            }
        }
        L.push(b.slice());
    };
    const most = (D, W, H) => D.length > 5 && D.reduce((a, b) => a + (b[2] - b[0]) * (b[3] - b[1]), 0) > W * H * 0.5; // many places that together are most of the picture: one pass over all of it is cheaper
    let dH = [[0, 0, mw - 1, mh - 1]],
        dL = [[0, 0, lw - 1, lh - 1]],
        dS = null; // null = everything
    const reach = SUN[1] / hyp(SUN[0], SUN[2]),
        far = Math.min(1.0, 0.2 / reach);
    function touch(x0, z0, x1, z1) {
        if (!dS) return;
        const a = [project(x0, 0, z0, cam0), project(x1, 0, z0, cam0), project(x0, 0, z1, cam0), project(x1, 0, z1, cam0)],
            X = a.map((v) => v[0]),
            Y = a.map((v) => v[1]),
            s = cw / w;
        box(dS, [
            Math.max(0, Math.floor((Math.min(...X) - 8) * s)),
            Math.max(0, Math.floor(ch - (Math.max(...Y) + 12) * s)),
            Math.min(cw, Math.ceil((Math.max(...X) + 8) * s)),
            Math.min(ch, Math.ceil(ch - (Math.min(...Y) - (34 * U) / 100) * s)),
        ]);
    }
    // land rises only where the dotted coast promised it: the gate closes at that line
    const raw = (k) => {
        const p = aP[k],
            a = p * 400,
            s = aS[k] * 409.6,
            q = p < 0.16 ? 0 : p > 0.52 ? 1 : (p - 0.16) / 0.36,
            l = aL[k] * 235.52 * q;
        let H = -1;
        if (a > 0) H += 0.72 * (a > 2047 ? 1 : LUT[a | 0]);
        if (s > 0) H += 0.22 * (s > 2047 ? 1 : LUT[s | 0]);
        if (p > 0) H += (p < 1 ? p : 1) * 0.17 * rg[k]; // the table is 256 steps to one; under water there are ridges and valleys already
        if (l > 0.1) {
            H += 1.3 * (l > 2047 ? 1 : LUT[l | 0]);
            if (H > 0) {
                const m = H * 1.6;
                H *= 1 + 0.32 * rg[k] * (m < 1 ? m : 1);
            }
        }
        return H;
    };
    // a terrace: every house stands on ground that is level right under it, at the height its middle had
    const pads = new Map(),
        flat = f32(NPX),
        meets = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
    function pad(id, x, z, r0, r1, m) {
        const o = pads.get(id),
            key = [x, z, r0].map((v) => v.toFixed(3)).join() + m;
        if (o) {
            o.seen = 1;
            if (o.key === key) return;
            box(dH, o.b);
        }
        const c = (x - X0) / texel - 0.5,
            d = (z - Z0) / texel - 0.5,
            R = r1 / texel,
            b = [
                Math.max(0, Math.floor(c - R)),
                Math.max(0, Math.floor(d - R)),
                Math.min(mw - 1, Math.ceil(c + R)),
                Math.min(mh - 1, Math.ceil(d + R)),
            ];
        pads.set(id, {
            key,
            c,
            d,
            r0: r0 / texel,
            r1: R,
            m,
            b,
            k: clamp(Math.round(c), 0, mw - 1) + clamp(Math.round(d), 0, mh - 1) * mw,
            seen: 1,
        });
        box(dH, b);
    }
    function pack() {
        for (const [k, o] of pads)
            if (!o.seen) {
                box(dH, o.b);
                pads.delete(k);
            }
        if (dH.length) {
            const D = dH.map((b) => b.slice());
            for (const o of pads.values()) if (D.some((b) => meets(b, o.b))) box(dH, o.b);
        }
        if (most(dH, mw, mh)) dH = [[0, 0, mw - 1, mh - 1]];
        for (const [x0, y0, x1, y1] of dH) {
            for (let j = y0; j <= y1; j++)
                for (let k = j * mw + x0, e = j * mw + x1; k <= e; k++) flat[k] = aP[k] === 0 && aS[k] === 0 ? -1 : raw(k); // open sea is most of it
            for (const o of pads.values())
                if (o.m > 0 && meets(o.b, [x0, y0, x1, y1])) {
                    const hc = Math.max(raw(o.k), 0.27);
                    for (let j = Math.max(y0, o.b[1]); j <= Math.min(y1, o.b[3]); j++)
                        for (let i = Math.max(x0, o.b[0]); i <= Math.min(x1, o.b[2]); i++) {
                            const u = i - o.c,
                                v = j - o.d,
                                r = Math.sqrt(u * u + v * v * 1.25);
                            if (r < o.r1) {
                                const k = j * mw + i;
                                flat[k] += (hc - flat[k]) * (1 - ss(o.r0, o.r1, r)) * o.m;
                            }
                        }
                }
            for (let j = y0; j <= y1; j++)
                for (let k = j * mw + x0, q = k * 4, e = j * mw + x1; k <= e; k++, q += 4) {
                    const H = flat[k];
                    if (H === -1 && aW[k] === 0 && aO[k] === 0) {
                        bytes[q] = 16;
                        bytes[q + 1] = 0;
                        bytes[q + 2] = bytes[q + 3] = 0;
                        continue;
                    }
                    let v = ((H + 1.2) * 20479.7 + 0.5) | 0;
                    v = v < 0 ? 0 : v > 65535 ? 65535 : v;
                    const W = aW[k],
                        O = aO[k];
                    let g = W > 0.0005 ? aG[k] / W : 0;
                    g = g < 0 ? 0 : g > 1 ? 1 : g;
                    bytes[q] = v >> 8;
                    bytes[q + 1] = v & 255;
                    bytes[q + 2] = (g * 255) | 0;
                    bytes[q + 3] = O <= 0 ? 0 : O >= 1 ? 255 : (O * 255) | 0;
                }
        }
        const send = (D, unit, T, W, B) => {
            let a = 1e9,
                b = -1;
            for (const q of D) {
                a = Math.min(a, q[1]);
                b = Math.max(b, q[3]);
            }
            if (b >= a) {
                bind(unit, T);
                gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, a, W, b - a + 1, gl.RGBA, gl.UNSIGNED_BYTE, B.subarray(a * W * 4, (b + 1) * W * 4));
            }
        };
        send(dH, 0, hTex, mw, bytes); // sent once, however many places changed
        if (dH.length) {
            bind(0, hTex);
            bind(1, null);
            use('bake');
            u('YS', YS);
            to(bT);
            u('R', mw, mh);
            u('tx', texel, texel);
            const p = Math.ceil(0.12 / texel),
                a = Math.ceil(far / texel);
            for (const [x0, y0, x1, y1] of dH) {
                const r = [
                    Math.max(0, x0 - (sx > 0 ? a : p)),
                    Math.max(0, y0 - p),
                    Math.min(mw, x1 + 1 + (sx > 0 ? p : a)),
                    Math.min(mh, y1 + 1 + p + ((a * 0.4) | 0)),
                ];
                scissor(r);
                screen();
                touch(X0 + r[0] * texel, Z0 + r[1] * texel, X0 + r[2] * texel, Z0 + r[3] * texel);
            }
            scissor();
        }
        for (const [x0, y0, x1, y1] of dL) {
            for (let j = y0; j <= y1; j++)
                for (let i = x0; i <= x1; i++) {
                    const k = j * lw + i,
                        q = k * 4;
                    lb[q] = Math.sqrt(clamp(lR[k])) * 255;
                    lb[q + 1] = Math.sqrt(clamp(lG[k])) * 255;
                    lb[q + 2] = clamp(lB[k]) * 255;
                }
            const T = texel * 3;
            touch(X0 + x0 * T, Z0 + y0 * T, X0 + (x1 + 1) * T, Z0 + (y1 + 1) * T);
        }
        send(dL, 2, lTex, lw, lb);
        dH = [];
        dL = [];
    }
    // ---- programs
    prog('bake');
    prog('base');
    u('sd', seed, cs(6));
    u('acw', pal.own);
    prog('water');
    prog('join');
    u('sx', sx);
    prog('quad');
    const calmC = pal.calmc,
        calmB = pal.calmb;
    u('calmc', ...calmC);
    u('calmb', ...calmB);
    prog('boat');
    gl.uniform1i(gl.getUniformLocation(cur, 'turns'), 99);
    prog('in');
    {
        // the first water has the colour of the button it comes out of
        const a = (env.origin.fill ?? env.accent).map((v) => v ** 2.2);
        u('acc', ...a);
    }
    // ---- the objects, each drawn once
    // eight landmarks (one for each phase, in this course's own order), the houses in five colours of roof, trees, and the five stages of a house being built
    const AW = 2048,
        AH = 1024,
        cells = [],
        SHAPES = [
            [1, 0],
            [2, 0],
            [1, 1],
            [2, 1],
            [1, -0.6],
            [1, 1.6],
            [2, -0.8],
            [2, 1.7],
        ],
        pickOf = (n, k) => {
            const a = Array.from({ length: n }, (_, i) => i);
            for (let i = n - 1; i > 0; i--) {
                const j = (cs(k + i) * (i + 1)) | 0;
                [a[i], a[j]] = [a[j], a[i]];
            }
            return a;
        };
    const roofs = pickOf(5, 40)
            .map(
                (i) =>
                    [
                        [0.52, 0.115, 36],
                        [0.5, 0.06, 250],
                        [0.66, 0.09, 82],
                        [0.54, 0.068, 168],
                        [0.6, 0.012, 80],
                    ][i],
            )
            .map(([L, C, H]) => lch(L + (dark ? 0.06 : 0), C, H * D2R)),
        marks = pickOf(8, 60);
    const MARK = 0,
        HOUSE = 8,
        TREE = 48,
        BUSH = 57,
        CAMP = 59,
        SITE = 60,
        isTree = (k) => k >= TREE && k < CAMP,
        LAMP = [0.46, 0.2, 0.42, 0.3, 0.2, 0.2, 0.4, 0.66]; // LAMP: how high the light of each landmark sits
    for (let i = 0; i < 8; i++) cells.push([(i % 4) * 256, (i >> 2) * 256, 256, 0, marks[i], roofs[i % 5]]);
    for (let c = 0; c < 5; c++) SHAPES.forEach(([k, s], i) => cells.push([1024 + i * 128, c * 128, 128, k, s, roofs[c]]));
    [
        [3, 0],
        [3, 1],
        [3, 2],
        [4, 0],
        [4, 1],
        [4, 2],
        [5, 0],
        [5, 1],
        [5, 2],
        [6, 0],
        [6, 1],
        [7, 0],
    ].forEach(([k, s], i) => cells.push([(i % 8) * 128, 512 + (i >> 3) * 128, 128, k, s, pal.roof]));
    const aT = target(5, AW, AH);
    {
        to(aT);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        for (const [x, y, z, k, s, roof] of cells) {
            if (progs['m' + k]) use('m' + k);
            else {
                prog('m' + k);
                u('sty', style);
            }
            scissor([x, y, x + z, y + z]);
            u('cell', x, y, z, 0);
            u('sd', s);
            u('roof', ...roof);
            screen();
        }
        scissor();
        bind(5, aT.T);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.deleteFramebuffer(aT.f);
    }
    // the houses in work, up to four of them, each in its own corner of a small picture that is drawn anew when the work has moved on
    const SZ = 256,
        siteT = target(5, SZ * 2, SZ * 2),
        siteKey = [];
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    prog('m8');
    u('sty', style);
    bind(5, aT.T);
    function build(works) {
        let any = false;
        for (const o of works) {
            const key = [o.shape, o.roof, o.bl, o.fin, o.hoist].join();
            if (siteKey[o.slot] === key) continue;
            siteKey[o.slot] = key;
            if (!any) {
                any = true;
                bind(5, null);
                to(siteT);
                use('m8');
            }
            const x = (o.slot & 1) * SZ,
                y = (o.slot >> 1) * SZ;
            scissor([x, y, x + SZ, y + SZ]);
            u('cell', x, y, SZ, 0);
            u('hk', SHAPES[o.shape][0]);
            u('sd', SHAPES[o.shape][1]);
            u('roof', ...roofs[o.roof]);
            u('bl', o.bl);
            u('fin', o.fin);
            u('hoist', ...o.hoist);
            screen();
        }
        if (any) {
            scissor();
            bind(5, siteT.T);
            gl.generateMipmap(gl.TEXTURE_2D);
            bind(5, aT.T);
        }
    }
    // ---- the phases, known all at once
    const INK = dark
        ? [[0.9, 0.93, 0.95], [0.56, 0.64, 0.7], mix3(pal.c3, [0, 0, 0], 0.8)]
        : [pal.ink.map((v) => v * 0.1), pal.ink.map((v) => v * 0.16), [1, 1, 1]]; // linear: names and counts, what is not begun, the letters on the sign of the phase in work
    const SIGN = dark ? [mix3(pal.lamp, [1, 1, 1], 0.12), mix3(pal.c0, [1, 1, 1], 0.6), [0.9, 0.2, 0.15]] : [mix3(pal.c3, pal.ink, 0.55), pal.ink.map((v) => v * 0.5), [0.42, 0.012, 0.012]]; // that sign by lamplight; where the learner stopped the writing; where it failed
    let lone = 0.15, // how high land stands before there is a plan
        harb = { key: null, list: [], ys: lone };
    const isOne = (tree) => tree.length === 1 && tree[0].plain;
    // what stands under each island: number and name, on one line or two, and never a number alone. Where there is room a line of its own says how much is written (full). Where it is tight that second line goes, for all islands alike (lean): a phase that is not begun is dim and dotted, one that is written has its tick before the name, and only the one in work has its sign, which hangs into the free water below it
    const typeOf = (z) => `600 ${z}px ${env.font}`,
        widths = new Map(),
        wide = (s, z = FS) => {
            const k = z + s;
            let v = widths.get(k);
            if (v == null) {
                pen.font = typeOf(z);
                widths.set(k, (v = pen.measureText(s).width));
            }
            return v;
        },
        crowdOf = (n) => tall && n > 5;
    function named(no, title, room, tick, top = FS) {
        // the name in the largest letters it fits in, broken where both lines come out shortest; what is too long even in the smallest ends in three dots
        const all = (more) => {
                const p = pieces(title.trim(), more);
                if (!p.length) p.push('');
                if (no) p[0] = no + ' ' + p[0];
                return p;
            },
            fit = (v) => v.trimEnd(),
            dots = (v, z, r) => {
                if (wide(fit(v), z) <= r) return fit(v);
                const L = letters(fit(v));
                while (L.length > 1 && wide(L.join('').replace(/[\s.,:;\u060c-]+$/u, '') + '\u2026', z) > r) L.pop();
                return L.join('').replace(/[\s.,:;\u060c-]+$/u, '') + '\u2026';
            };
        const SMALL = Math.max(12, FS - 3);
        for (let z = Math.max(SMALL, top); z >= SMALL; z--) {
            const one = fit(all().join(''));
            if (wide(one, z) + tick * 2 <= room) return { lines: [one], z };
            for (const p of [all(), all(true)]) {
                let best = room + 0.01,
                    two = null;
                for (let j = 1; j < p.length; j++) {
                    const a = fit(p.slice(0, j).join('')),
                        b = fit(p.slice(j).join('')),
                        m = Math.max(wide(a, z) + tick * 2, wide(b, z));
                    if (m < best) {
                        best = m;
                        two = [a, b];
                    }
                }
                if (two) return { lines: two, z };
            }
        }
        const p = all(true),
            z = SMALL,
            r = room - tick * 2;
        let j = 1;
        while (j < p.length && wide(fit(p.slice(0, j + 1).join('')), z) <= r) j++;
        const rest = p.slice(j).join('');
        return { lines: rest ? [dots(p.slice(0, j).join(''), z, r), dots(rest, z, room)] : [dots(p[0], z, r)], z, cut: true };
    }
    function labels(tree, n, lean) {
        const cell = field.w / columns(n, tall, field.h),
            crowd = crowdOf(n),
            room = n === 1 ? Math.min(340, field.w * 0.8) : tall ? cell - (lean ? 16 : cell < 150 ? 10 : 22) : Math.min(300, cell - 22),
            tick = lean ? TICKW : 0;
        most1 = room + 8;
        return tree.map((p, i) => {
            if (isOne(tree)) return { lines: [], w: Math.min(noneW, room), h: CH, crowd, z: FS, dir: 'ltr' };
            const l = named(n > 1 ? String(i + 1) : '', p.title, room, tick),
                W = l.lines.map((v) => wide(v, l.z));
            l.w = lean ? Math.max(W[0] + tick * 2, W[1] || 0) : Math.max(Math.min(noneW, room), ...W);
            l.h = l.lines.length * LH + (lean ? 1 : CH);
            return { ...l, w0: W[0], crowd, lean, dir: wayOf(p.title) };
        });
    }
    function plan(tree) {
        const n = tree.length,
            key = tree.map((p) => p.id + p.title).join('|');
        if (harb.key === key) return harb.list;
        const own = tree.map((p) => [hid(p.id + env.seed, 1) * 6.283, (hid(p.id + env.seed, 2) - 0.5) * 0.44]),
            foot = floor - (h > 760 ? 14 : 6),
            fld = tall && field.y < 60 ? { ...field, y: 60, h: field.h + field.y - 60 } : field; // a corner button never lies on an island
        const mirror = (L) => (rtl ? L.map((p) => [2 * field.x + field.w - p[0], p[1], p[2], 2 * field.x + field.w - p[3]]) : L),
            swap = (E) => (rtl ? E.map(([a, b, l, r]) => [a, b, r, l]) : E); // a page that is read from the right has its first island there
        const trial = (asp, lean) => {
            const lab = labels(tree, n, lean),
                isle = ([x, y, r, lx], i) => {
                    const c = ground(x, y),
                        k = project(c[0], 0, c[1], cam0)[2],
                        R = r / k / 1.1;
                    return {
                        i,
                        id: tree[i].id,
                        x: c[0],
                        z: c[1],
                        rx: R,
                        rz: R * asp,
                        turn: own[i][0],
                        axis: own[i][1],
                        sx: x,
                        sy: y,
                        lx,
                        r,
                        k,
                        lab: lab[i],
                        kind: (i + ((seed * 3) | 0)) % 3,
                    };
                };
            // a coast has its own shape, and the shape comes from the place: put them down, measure, put them down again
            let ext = tree.map(() => [0.78 * asp, 0.82 * asp, 1.05, 1.05]),
                best = null;
            for (let go = 0, was = null; go < 7; go++) {
                const H = harbour(
                    n,
                    tall,
                    fld,
                    foot,
                    seed,
                    lab.map((l) => [l.w, l.h]),
                    swap(ext),
                    crowdOf(n),
                    lean ? CH + 4 : 0,
                );
                H.list = mirror(H.list);
                const list = H.list.map(isle),
                    now = list.map(extent),
                    bad = amiss(list, now),
                    sum = bad.reduce((a, v) => a + v, 0);
                if (!best || sum < best.sum) best = { list, bad, sum, H: H.list };
                if (sum < 0.5) break;
                ext = now.map((e, i) => e.map((v, k) => (was ? Math.max(v, was[i][k]) : v)));
                was = now;
            }
            // what still does not fit after that gets a little smaller where it lies
            let { list, bad, sum, H } = best;
            for (let go = 0; go < 14 && sum >= 0.5; go++) {
                H = H.map((p, i) => (bad[i] ? [p[0], p[1], p[2] * 0.95, p[3]] : p));
                list = H.map(isle);
                bad = amiss(list, list.map(extent));
                sum = bad.reduce((a, v) => a + v, 0);
            }
            return { list, sum, size: list.reduce((a, f) => a + f.rx * Math.sqrt(asp), 0) - (sum >= 0.5 ? 9 : 0) };
        }; // broad low islands use a crowded screen better than round ones
        // the other way to use a low screen with many phases: the islands down both sides, each name beside its own island in the water between them. As large as they can be with every name whole
        const aside = (asp) => {
            const tick = TICKW,
                own2 = (i) => hash((seed * 91 + i * 7 + 131) | 0) - 0.5,
                right = (i) => !!(i % 2) !== rtl,
                hang2 = CH + 5,
                FL = Math.round((26 * U) / 100);
            let E = tree.map(() => [0.8 * asp, 0.8 * asp, 1.05, 1.05]),
                most = 0,
                spare = null;
            const lay = (R, m) => {
                const r = tree.map((_, i) => R * m[i] * (1 + 0.06 * own2(i))),
                    y0 = fld.y + 15 + E[0][0] * r[0],
                    p = (foot - hang2 - E[n - 1][1] * r[n - 1] - y0) / (n - 1),
                    X = tree.map((_, i) => {
                        const e = 8 + (own2(i + 40) + 0.5) * 4;
                        return right(i) ? fld.x + fld.w - e - E[i][3] * r[i] : fld.x + e + E[i][2] * r[i];
                    }),
                    Y = tree.map((_, i) => y0 + p * i);
                for (let i = 0; i + 2 < n; i++) if (2 * p - E[i][1] * r[i] - E[i + 2][0] * r[i + 2] < hang2 + 2) return null;
                const lh = Math.min(LH, (p - 2.5) / 2);
                if (lh < 14) return null;
                return { r, X, Y, p, lh };
            };
            for (
                let R = Math.min(fld.w * 0.22, 100), m = tree.map(() => 1), go = 0;
                R > 18;
                go++ > 5 ? ((R *= 0.95), (m = m.map(() => 1)), (go = 0)) : 0
            ) {
                let q = null,
                    L = null,
                    was = null;
                for (let k = 0; k < 4; k++) {
                    q = lay(R, m);
                    if (!q) break;
                    L = q.X.map((x, i) => {
                        const c = ground(x, q.Y[i]),
                            k = project(c[0], 0, c[1], cam0)[2],
                            a = q.r[i] / k / 1.1;
                        return {
                            i,
                            id: tree[i].id,
                            x: c[0],
                            z: c[1],
                            rx: a,
                            rz: a * asp,
                            turn: own[i][0],
                            axis: own[i][1],
                            sx: x,
                            sy: q.Y[i],
                            lx: x,
                            r: q.r[i],
                            k,
                            kind: (i + ((seed * 3) | 0)) % 3,
                        };
                    });
                    const now = L.map(extent);
                    E = was ? now.map((e, i) => e.map((v, j) => Math.max(v, was[i][j]))) : now;
                    was = E;
                }
                if (!q) {
                    go = 9;
                    continue;
                }
                const C = L.map((f) => rim(f, 72, 0.045)),
                    hit = (b) => C.some((c) => c.some(([x, y]) => x > b[0] - 3 && x < b[2] + 3 && y > b[1] - 1 && y < b[3] + 1));
                const { lh } = q,
                    low = L.reduce((a, f, i) => a + ((E[i][1] - E[i][0]) * f.r) / 2, 0) / n;
                if (C.some((c) => c.some(([x, y]) => x < fld.x + 3 || x > fld.x + fld.w - 3 || y < fld.y - 4 || y > foot - hang2 + 3))) {
                    go = 9;
                    continue;
                }
                let bad = 0,
                    cut = 0;
                const foots = C.map((c) => Math.max(...c.map((v) => v[1]))),
                    S = L.map((f, i) => {
                        const x = clamp(f.sx, 5 + PLATE, w - 5 - PLATE);
                        return [x - PLATE, foots[i] + 3, x + PLATE, foots[i] + 3 + CH];
                    });
                L.forEach((f, i) => {
                    const dir = right(i) ? -1 : 1,
                        half = lh + 1,
                        mid = f.sy + low; // the water beside it: from its own coast to the coasts across, which draw back above and below
                    const near = C[i].filter((v) => Math.abs(v[1] - mid) < half).map((v) => v[0] * dir),
                        from = Math.max(...near) + 5 + tick;
                    let to = right(i) ? -(fld.x + 8) : fld.x + fld.w - 8;
                    for (const j of [i - 1, i + 1])
                        if (C[j]) {
                            const v = C[j].filter((v) => Math.abs(v[1] - mid) < half + 2).map((v) => v[0] * dir);
                            if (v.length) to = Math.min(to, Math.min(...v) - 6);
                            if (S[j][1] < mid + half && S[j][3] > mid - half) to = Math.min(to, Math.min(S[j][0] * dir, S[j][2] * dir) - 4);
                        }
                    const room = to - from;
                    if (room < 64) {
                        bad++;
                        return;
                    }
                    const l = named(String(i + 1), tree[i].title, room, 0, Math.min(FS, Math.floor(lh / 1.15))),
                        w = Math.max(...l.lines.map((v) => wide(v, l.z))),
                        x0 = dir > 0 ? from : -from - w,
                        h = l.lines.length * lh;
                    if (l.cut) {
                        cut++;
                        for (const j of [i - 1, i, i + 1]) if (m[j]) m[j] *= 0.93;
                    }
                    f.lab = {
                        ...l,
                        w,
                        h,
                        lh,
                        w0: wide(l.lines[0], l.z),
                        crowd: true,
                        lean: true,
                        dir: wayOf(tree[i].title),
                        beside: dir > 0 ? 'left' : 'right',
                        x: x0 + w / 2,
                        y: mid - h / 2,
                    };
                });
                if (bad) {
                    go = 9;
                    continue;
                }
                const N = L.map((f) => [f.lab.x - f.lab.w / 2, f.lab.y, f.lab.x + f.lab.w / 2, f.lab.y + f.lab.h]);
                if (
                    N.some(
                        (b, i) =>
                            hit(b) ||
                            N.some((c, j) => j !== i && c[0] < b[2] && c[2] > b[0] && c[1] < b[3] + 0.5 && c[3] > b[1] - 0.5) ||
                            S.some((c, j) => c[0] < b[2] + 2 && c[2] > b[0] - 2 && c[1] < b[3] && c[3] > b[1]),
                    )
                ) {
                    go = 9;
                    continue;
                }
                const res = { list: L, sum: 0, size: L.reduce((a, f) => a + f.rx * Math.sqrt(asp), 0), cut };
                res.R = L.reduce((a, f) => a + f.r, 0) / n;
                if (!cut) return most && res.R < most * 0.72 ? spare : res;
                if (!most) most = res.R;
                if (!spare || cut < spare.cut) spare = res;
            }
            return spare;
        };
        const pickBest = (lean) =>
                (crowdOf(n) ? [0.8, 0.66, 0.56] : lean ? [0.8, 0.68] : [0.8])
                    .map((a) => trial(a, lean))
                    .reduce((a, b) => (b.size > a.size ? b : a)),
            mean = (o) => o.list.reduce((a, f) => a + f.r, 0) / n;
        let got = null;
        if (n < 2 || !crowdOf(n)) got = pickBest(false);
        if (n > 1 && (!got || got.sum >= 0.5 || mean(got) < (tall ? 52 : 50) || got.list.some((f) => f.lab.cut || f.lab.z < FS)))
            got = pickBest(true);
        if (crowdOf(n) && fld.w < 500) {
            const all = [0.8, 0.66, 0.56].map(aside).filter(Boolean);
            if (all.length) {
                const b = all.reduce((a, b) => (b.size > a.size ? b : a));
                if (mean(b) > mean(got) * 1.08) got = b;
            }
        }
        const { list } = got;
        harb = { key, list, ys: n ? 0.15 * clamp(list.reduce((a, f) => a + f.rx, 0) / n / 0.76, 0.72, 1.7) : lone };
        return list;
    }
    // how far a coast reaches up, down, left and right of its middle, in half widths
    function extent(f) {
        let a = 1e9,
            b = -1e9,
            c = 1e9,
            d = -1e9;
        for (const [x, y] of rim(f, 36, 0.06)) {
            if (x < a) a = x;
            if (x > b) b = x;
            if (y < c) c = y;
            if (y > d) d = y;
        }
        return [(f.sy - c) / f.r, (d - f.sy) / f.r, (f.sx - a) / f.r, (b - f.sx) / f.r];
    }
    // how many px each island and its name are in the way: of the edges, of the words, of the corner buttons, of the islands and names below them
    function amiss(L, E) {
        const o = L.map(() => 0),
            B = L.map((f, i) => {
                const y = f.sy + E[i][1] * f.r + 3;
                return [
                    f.sx - E[i][2] * f.r,
                    f.sy - E[i][0] * f.r,
                    f.sx + E[i][3] * f.r,
                    y - 3,
                    f.lx - f.lab.w / 2 - 4,
                    y,
                    f.lx + f.lab.w / 2 + 4,
                    y + f.lab.h,
                ];
            }),
            hang = L[0]?.lab.lean ? CH + 4 : 0,
            half = PLATE;
        B.forEach((b, i) => {
            o[i] +=
                Math.max(0, b[7] + hang - floor + (h > 760 ? 12 : 4)) +
                Math.max(0, field.x + (tall ? 3 : 10) - b[0]) +
                Math.max(0, b[2] - field.x - field.w + (tall ? 3 : 10)) +
                Math.max(0, (tall ? Math.max(60, field.y) : field.y) - 6 - b[1]) +
                (!tall && b[1] < 60 ? Math.max(0, EDGE[0] - b[0]) + Math.max(0, b[2] - w + EDGE[1]) : 0);
            B.forEach((c, j) => {
                if (j === i) return;
                if (c[0] < b[6] + 3 && c[2] > b[4] - 3 && c[3] > b[5]) {
                    const v = Math.max(0, b[7] + (tall ? 7 : 12) - c[1]);
                    if (v && c[1] > b[1]) {
                        o[i] += v;
                        o[j] += v;
                    }
                }
                if (hang && c[1] > b[1] && c[0] < L[i].lx + half && c[2] > L[i].lx - half) {
                    const v = Math.max(0, b[7] + hang + 3 - c[1]);
                    o[i] += v;
                    o[j] += v;
                }
                if (j > i && c[4] < b[6] + 5 && c[6] > b[4] - 5 && c[5] < b[7] + 2 && c[7] > b[5] - 2) {
                    o[i] += 4;
                    o[j] += 4;
                }
            });
        });
        return o;
    }
    // a place among n that may still become more: it glides from one arrangement to the next, never jumps
    function settle(list, t, f) {
        const times = [...new Set(list.map((x) => x.at))].sort((a, b) => a - b);
        return (i) => {
            let v = null;
            for (const a of times) {
                const n = list.filter((x) => x.at <= a).length;
                if (i >= n) continue;
                const q = f(i, n);
                if (!v) v = q;
                else {
                    const x = list.find((y) => y.at === a),
                        k = still ? 1 : ss(0, 1, (t - a) / x.atDur);
                    v = v.map((o, j) => mix(o, q[j], k));
                }
            }
            return v;
        };
    }
    const items = new Map(); // everything that is in the sums now
    const q9 = (v) => Math.round(v * 200) / 200;
    function put(id, geo, vals, make) {
        // vals: how much of it there is; make(): [shape, which sum, which val, times]
        let o = items.get(id);
        if (o && o.geo === geo && o.vals.every((v, i) => v === vals[i])) {
            o.seen = 1;
            return;
        }
        if (o && o.geo !== geo) {
            apply(
                o,
                o.vals.map((v) => -v),
            );
            o = null;
        }
        if (!o) {
            o = { geo, vals: vals.map(() => 0), parts: null };
            items.set(id, o);
            if (!vals.some((v) => v)) {
                o.seen = 1;
                return;
            }
        }
        if (!o.parts) o.parts = make();
        apply(
            o,
            o.vals.map((v, i) => vals[i] - v),
        );
        o.vals = vals;
        o.seen = 1;
    }
    function apply(o, d) {
        if (o.parts)
            for (const [K, A, q, m] of o.parts) {
                const k = d[q] * m;
                if (!k || !K.b) continue;
                const I = K.i,
                    V = K.v;
                for (let n = 0; n < I.length; n++) A[I[n]] += k * V[n];
                box(K.h ? dH : dL, K.b);
            }
    }
    // what stands on a topic's ground: its house, and the green that comes with it
    const gardens = new Map();
    const sizeOf = (f, x, rad) => clamp(rad * 0.98, 0.165, 0.44) * (0.88 + 0.24 * pick(x.id + env.seed, 11));
    function garden(f, x, x0, z0, rad, geo, sz) {
        let g = gardens.get(x.id);
        if (g && g.geo === geo) return g.list;
        const list = [],
            me = x.id + env.seed,
            H = (k) => pick(me, k);
        list.push({ k: HOUSE + (f.i % 5) * 8 + ((H(12) * 8) | 0), x: x0, z: z0, s: sz, d: 0, main: 1 });
        // a grove behind the house and at its sides, close together; before the door the ground stays open
        const sp = (f.i + ((seed * 5) | 0)) % 3,
            m = Math.round((9 + H(14) * 5) * clamp((rad / 0.3) ** 1.3, 1, 2.4)),
            c1 = -1.57 + (H(15) - 0.5) * 2.4,
            c2 = c1 + (H(16) > 0.5 ? 1 : -1) * mix(1.1, 1.9, H(17));
        for (let i = 0; i < m; i++) {
            const q = i % 3 ? c1 : c2,
                a = q + (H(20 + i) - 0.5) * 1.5,
                r = rad * mix(0.5, 1.02, H(30 + i)),
                bush = H(40 + i) > 0.74,
                alt = H(60 + i) > 0.85,
                dz = Math.sin(a);
            if (dz > 0.45) continue;
            const gx = x0 + Math.cos(a) * r,
                gz = z0 + dz * r * 0.85,
                gs = (bush ? 0.115 : 0.15) * mix(0.7, 1.3, H(70 + i)) * clamp(rad / 0.3, 0.8, 1.7);
            if (fits(gx, gz, gs, 0.52, 0.26) < 1) continue;
            list.push({
                k: bush ? BUSH + (i & 1) : TREE + (alt ? (sp + 1) % 3 : sp) * 3 + ((H(50 + i) * 3) | 0),
                x: gx,
                z: gz,
                s: gs,
                d: 0.25 + 0.8 * H(80 + i),
            });
        }
        gardens.set(x.id, { geo, list });
        return list;
    }
    const sigs = new Map();
    let things = [];
    const swift = (d) => (still ? 0.4 : d < 1 ? 0.34 : Math.min(1.7, d)); // in a time lapse things take less time, they never queue // things: to draw into the still picture
    // where one house stands: as near its wish as the neighbours that were there first and the coast allow
    const rise = (f, x, z) => {
        const k0 = clamp(((f.x - X0) / texel) | 0, 0, mw - 1) + clamp(((f.z - Z0) / texel) | 0, 0, mh - 1) * mw,
            k = clamp(((x - X0) / texel) | 0, 0, mw - 1) + clamp(((z - Z0) / texel) | 0, 0, mh - 1) * mw,
            c = Math.cos(f.axis),
            s = Math.sin(f.axis),
            X = x - f.x + (wx[k] - wx[k0]) * 0.9,
            Z = z - f.z + (wz[k] - wz[k0]) * 0.9,
            p = (X * c + Z * s) / (f.rx * 1.2),
            q = (Z * c - X * s) / (f.rz * 1.2);
        return 1 - p * p - q * q;
    };
    function stead(f, placed, x, z, s, big) {
        const w = big ? 0.3 : 0.37;
        let worst = 1;
        for (let n = 0; n < 8; n++) {
            worst = 1;
            for (const o of placed) {
                const dx = x - o[0],
                    dz = (z - o[1]) * 1.12,
                    d = hyp(dx, dz) || 0.001,
                    need = w * s + o[2];
                if (d < need) {
                    worst = Math.min(worst, d / need);
                    const k = ((need - d) / d) * 1.04;
                    x += dx * k;
                    z += (dz * k) / 1.12;
                }
            }
            let moved = 0;
            for (let i = 0; i < 9 && rise(f, x, z) < 0.4; i++) {
                x += (f.x - x) * 0.07;
                z += (f.z - z) * 0.07;
                moved = 1;
            }
            if (worst === 1 && !moved) break;
        }
        if (worst < 0.97 && !big) s *= Math.max(0.66, worst);
        placed.push([x, z, w * s]);
        return [x, z, s];
    }
    // a house keeps its place as long as its wish, its island and the houses before it are the same: worked out once
    const seats = new Map();
    function seat(f, placed, prev, id, x, z, s, rad, big) {
        let o = seats.get(id);
        if (
            o &&
            o.prev === prev &&
            o.x === x &&
            o.z === z &&
            o.s === s &&
            o.rad === rad &&
            o.fx === f.x &&
            o.fz === f.z &&
            o.rx === f.rx &&
            o.rz === f.rz &&
            o.ax === f.axis
        ) {
            placed.push(o.p);
            return o;
        }
        let q = stead(f, placed, x, z, s, big);
        for (let n = 0; n < 6 && fits(q[0], q[1], q[2], 0.6, 0.4) < 1 && rise(f, q[0], q[1] + f.rz * 0.07) > 0.3; n++) {
            placed.pop();
            q = stead(f, placed, q[0], q[1] + f.rz * 0.07, s, big);
        }
        q[2] *= clamp(fits(q[0], q[1], q[2], 0.6, 0.4), 0.5, 1); // under a caption it moves a little to the front, then gets smaller
        o = {
            prev,
            x,
            z,
            s,
            rad,
            fx: f.x,
            fz: f.z,
            rx: f.rx,
            rz: f.rz,
            ax: f.axis,
            q,
            p: placed.at(-1),
            geo: [q[0], q[1], rad].map((v) => v.toFixed(3)).join(),
        };
        seats.set(id, o);
        return o;
    }
    const foothold = (f) => {
        const l = f.lab,
            foot = coast(f, env.phone ? 8 : 10).foot,
            b = l.beside,
            x = b ? l.x : f.lx,
            y = b ? l.y : foot + 3,
            px = b ? clamp(f.sx, 5 + PLATE, w - 5 - PLATE) : x,
            cy = b ? foot + 2 : y + l.lines.length * LH,
            box = [x - l.w / 2 - 4, y, x + l.w / 2 + 4, y + l.h];
        return { x, y, px, cy, box, sign: l.lean ? [px - PLATE, cy, px + PLATE, cy + CH + 4] : null };
    };
    // nothing that stands on an island reaches into the caption of another one: how much of a thing (size s, hi times as high, wd times as wide to each side) fits under the captions above its foot
    let lids = { key: null, L: [] };
    const under = (a, b, y) => {
        if (lids.key !== harb.key)
            lids = {
                key: harb.key,
                L: harb.list
                    .filter((g) => g.lab.w)
                    .map((g) => {
                        const b = foothold(g).box;
                        return [b[0] + 4, b[2] - 4, b[1], b[3] + 5];
                    }),
            };
        let c = -1e9;
        for (const g of lids.L) if (b > g[0] && a < g[1] && y > g[2] && g[3] > c) c = g[3];
        return c;
    };
    function fits(x, z, s, hi, wd, corner) {
        const [X, Y, k] = project(x, (corner ? 2.0 : 1.3) * YS, z),
            a = X - wd * s * k - 3,
            b = X + wd * s * k + 3;
        let c = under(a, b, Y);
        if (corner && (a < EDGE[0] - 6 || b > w - EDGE[1] + 6)) c = Math.max(c, 58);
        return Math.min(1, (Y - c) / (hi * s * k));
    }
    // the last word, when the ground has its real height: how large a thing is drawn whose foot is at X, Y and whose size there is s px
    const room = (o, X, Y, s) => {
        const m = o[0] < HOUSE ? marks[o[0]] : -1,
            hi = m >= 0 ? HIGH[m] : 0.52,
            wd = m >= 0 ? WIDE[m] : 0.36,
            c = under(X - wd * s - 2, X + wd * s + 2, Y);
        const v = (Y - c) / (hi * s);
        return v >= 1 ? 1 : (isTree(o[0]) && v < 0.6) || v < 0.15 ? 0 : Math.max(0.2, v);
    };
    // where a landmark stands and how large it can be: on the back of its island, farther to the front where a caption hangs above it, never with its head behind a corner button
    const spires = new Map(),
        HIGH = [0.83, 0.6, 0.73, 0.69, 0.58, 0.68, 0.82, 0.89],
        WIDE = [0.21, 0.42, 0.38, 0.36, 0.44, 0.31, 0.3, 0.2]; // of each kind: height over its foot and half width, in its own size
    function spire(f, a, s) {
        const key = f.i + harb.key,
            had = spires.get(key);
        if (had) return had;
        const m = marks[f.i % 8];
        let best = null,
            top = -1e9;
        for (const dz of [-0.2, -0.12, -0.04, 0.05, 0.14, 0.24, 0.34, 0.44])
            for (const dx of [a, a * 0.5, 0.12, -0.12, 0.26, -0.26, 0.38, -0.38]) {
                const x = f.x + f.rx * dx,
                    z = f.z + f.rz * dz,
                    q = fits(x, z, s * 1.04, HIGH[m], WIDE[m], true),
                    v = q - (dz + 0.2) * 0.4 - Math.abs(dx) * 0.04;
                if (v > top + 0.002) {
                    top = v;
                    best = [x, z, s * clamp(q, 0.5, 1)];
                }
            }
        spires.set(key, best);
        return best;
    }
    // which phase the work is in, and how much of each is written, a sixth of a second ago: in that moment the words below the picture change too. A phase has its tick when its landmark stands; the last one keeps its sign until the page itself says ready
    const paceOf = (x, solo) => (solo ? 0.5 : swift(x.doneDur));
    function tally(st, va, solo) {
        const v = st.now - (still ? 0 : SAY),
            over = st.end && st.end !== 'complete';
        let cur = -1;
        const list = st.tree.map((p, i) => {
            const S = p.sections.filter((s) => s.at <= v),
                all = S.flatMap((s) => s.topics.filter((x) => x.at <= v)),
                n = all.filter((x) => (va[x.id] ?? 1e9) <= v).length,
                known =
                    S.length > 0 &&
                    S.length === p.sections.length &&
                    p.sections.every((s) => s.topics.length && s.topics.every((x) => x.at <= v)),
                full = known && n === all.length;
            if (cur < 0 && !full) cur = i;
            return {
                n,
                N: known ? all.length : 0,
                some: all.length > 0,
                up: full && (still || all.every((x) => st.now >= va[x.id] + 0.75 * paceOf(x, solo))),
            };
        });
        if (cur < 0 && list.length && !over && !(st.end === 'complete' && (st.said ?? st.endAge >= 0.3))) cur = list.length - 1;
        return { list, cur, over };
    }
    // the hoist beside a house in work: it lifts a load, swings it over the walls, sets it down, comes back for the next one, eight seconds a time, for as long as the topic takes. It says that somebody is at work and nothing about how far the work is; that is told by the house, which slows down
    const hoistAt = (e) => {
        if (still) return [0.5, 0.4];
        const v = fr(Math.max(0, e) / 8),
            q = (x, n) => Math.round(x * n) / n,
            up = ss(0.02, 0.3, v) * (1 - ss(0.76, 0.99, v)),
            over = ss(0.24, 0.48, v) * (1 - ss(0.7, 0.92, v)),
            set = ss(0.46, 0.56, v) * (1 - ss(0.62, 0.72, v));
        return [q(mix(0.98, 0.06, over), 80), q(mix(0.07, 0.56, up) - 0.1 * set, 160)];
    };
    function layout(st, t) {
        const soft = (d) => (still ? 0.4 : d),
            ph = plan(st.tree);
        for (const o of items.values()) o.seen = 0;
        for (const o of pads.values()) o.seen = 0;
        things = [];
        if (Math.abs((harb.ys || 0.15) - YS) > 0.001) {
            YS = harb.ys;
            if (items.size) {
                dH = [[0, 0, mw - 1, mh - 1]];
                dS = null;
            }
        }
        const stopped = st.end && st.end !== 'complete',
            sk = stopped ? ss(0, still ? 0.4 : 1.0, st.endAge) : 0;
        if (stopped) t = Math.min(t, st.now - st.endAge);
        const tH = stopped ? t + 0.3 * (1 - Math.exp(-st.endAge / 0.3)) : t; // after a stop nothing grows: written houses are simply there, the rest stays as it lies
        const haste = st.end === 'complete' && !still ? 0.85 * ss(0.0, 0.6, st.endAge) : 0,
            rest = stopped ? ss(0, still ? 0.4 : 0.75, st.endAge) : 0;
        const ev = [],
            lay = [],
            works = [];
        // somebody has landed: a tent, some crates, a lantern on its post
        const camp = (id, x, z, s, a) => {
            a = q9(a);
            id = 'c' + id;
            if (a > 0) {
                things.push([CAMP, x, z, s, a, 1, 0, 0]);
                put(id, x.toFixed(3) + z.toFixed(3), [a], () => [
                    [glow(x + 0.13 * s, z + s * 0.3, s * 2.0, s * 1.9, s * 1.2), lR, 0, 0.7],
                    [glow(x + 0.13 * s, z + s * 0.3, s * 0.28, s * 3.4, s * 0.1), lG, 0, 0.55],
                ]);
                pad(id, x, z, s * 0.36, s * 0.6, a);
                lay.push({ x, z, s, a, ox: 0.13, oy: 0.34 });
            }
            if ((sigs.get(id) || 0) !== a) {
                sigs.set(id, a);
                touch(x - s, z - s, x + s, z + s);
            }
        };
        const solo = st.end === 'complete' && !still && ph.length === 1 && st.tree[0].at > -900 && st.tree[0].at >= st.now - st.endAge - 0.02; // a tiny course arrives all at once with its end: its ground comes up round the bank the boat has found, and then the houses go up one after the other
        // the wait has its own land, and it is the course's first: where the first phase will be the water is shallow from the beginning, and as soon as it is known that there will be phases the banks of that island come up, with a real shore; when the first is dry somebody lands there and hangs up a lantern. The phase then only gives it its name (below). A course without phases has one island, in the middle: there the banks come up instead
        const planAt = st.tree.length ? st.tree[0].at : null,
            one = st.tree.length ? ph.length === 1 : st.short === true,
            sized = Math.max(0, Math.min(st.short == null ? 1e9 : st.sizedAt, planAt ?? 1e9)),
            single = st.short ? sized : planAt, // from when it is known that there is only one island
            waited = planAt == null || planAt > -900,
            swap = still ? 0.4 : 1.2,
            back = one ? null : st.wasShort, // begun as a short course: the island in the middle goes under again and the first place comes up
            gone = one ? (single < 0.2 ? 0 : 1 - ss(0, swap, t - single)) : back ? ss(0, swap, t - back.to) : 1;
        // how far bank j of the first island has come in the wait: nearly to the surface before anybody knows whether there will be phases, and out of the water after that
        const early = (j) => {
            if (!waited) return 0;
            const v = still
                ? (j < 3 ? 1 : 0) * (0.3 * ss(0, 0.4, t) + 0.7 * ss(0, 0.4, t - sized))
                : 0.3 * (1 - Math.exp(-Math.max(0, t - 0.5 - 0.5 * j) / 1.6)) + 0.7 * (1 - Math.exp(-Math.max(0, t - sized - 0.2 - 1.9 * j) / (j ? 3.4 : 2.2)));
            return v * gone;
        };
        // the four banks an island begins with, where its parts will be
        const banks = (f, id, up, w) => {
            const cx = Math.cos(f.axis),
                sn = Math.sin(f.axis),
                r = f.rx * 0.5;
            for (let j = 0; j < 4; j++) {
                const [g, camped] = up(j),
                    v = q9(g),
                    [ux, uz] = parts(f.kind, j, 4, f.turn),
                    X = f.x + (ux * cx - uz * sn) * f.rx,
                    Z = f.z + (ux * sn + uz * cx) * f.rz;
                if (v > 0)
                    put('n' + id + j, [X, Z, r].map((q) => q.toFixed(3)).join(), [v, 1], () => {
                        const q = hill(X, Z, r * 0.96, r * 0.76, 1, 0, 1, 1.0);
                        return [
                            [q, aL, 0, 1.15],
                            [q, aW, 0, 0.2],
                            [glow(X, Z, r * 2.1, r * 1.8, r * 2.2), lB, 1, 2.4],
                        ];
                    });
                if (!j && w) camp(id, X, Z, clamp(f.rx * 0.4, 0.26, 0.42), camped);
            }
        };
        if (waited) {
            const go = planAt == null ? 0 : t - planAt,
                off = planAt == null ? 1 : 1 - ss(0, still ? 0.4 : 0.62 * soft(st.tree[0].atDur * 1.9), go),
                come = (o) => ss(0.1, still ? 0.5 : 1.7, t - o),
                shallow = (id, o, k) => {
                    if (k > 0)
                        put(id, '', [k, 1], () => [
                            [hill(o.x, o.z, o.r * 2.9, o.r * 2.2, 1, 0, 2, 0.7), aP, 0, 0.95],
                            [hill(o.x, o.z, o.r * 1.8, o.r * 1.3, 1, 0, 2, 0.7), aS, 0, 0.15],
                            [glow(o.x, o.z, o.r * 2.4, o.r * 2.0, o.r * 2.4), lB, 1, 2.4],
                        ]);
                };
            shallow('bank', { x: first.x, z: first.z, r: first.rx * 0.6 }, q9(come(0) * off * gone));
            if (planAt == null || (one && gone > 0)) banks(first, one ? 'f' : 'p0', (j) => [early(j), ss(0.5, 0.66, early(0)) * gone * (1 - sk)], true);
            const mid = one ? 1 : back ? 1 - ss(0, swap, t - back.to) : 0;
            if (mid > 0) {
                const from = one ? single : back.from,
                    since = from < 0.6 ? 0 : from,
                    tw = (planAt == null ? t : Math.min(t, planAt + 1)) - since;
                shallow('bank1', bank, q9(come(since) * mid));
                let g0 = 0;
                shoals.forEach((o, j) => {
                    const g = q9(mid * (still ? (j < 3 ? ss(0, 0.4, t - since) : 0) : 1 - Math.exp(-Math.max(0, tw - o.t) / o.d)));
                    if (!j) g0 = g;
                    if (g > 0)
                        put('bank' + (j + 2), '', [g], () => [[hill(o.x, o.z, o.r * 0.86, o.r * 0.66, o.c, o.s, 1, 0.8), aL, 0, j ? 1.25 : 1.05]]);
                });
                camp('w', shoals[0].x, shoals[0].z, clamp(bank.r * 0.5, 0.24, 0.42), ss(0.5, 0.66, g0) * (planAt == null ? 1 : 1 - ss(0, 0.45, go)) * (1 - sk));
            }
        }
        const done = [];
        for (const p of st.tree) for (const s of p.sections) for (const x of s.topics) if (x.doneAt != null) done.push(x);
        done.sort((a, b) => a.doneAt - b.doneAt || a.n - b.n);
        const va = {},
            alone = {};
        for (let i = 0; i < done.length; ) {
            let j = i;
            while (j < done.length && done[j].doneAt - done[i].doneAt < 0.02) j++;
            const n = j - i,
                gap = solo ? Math.min(0.18, 0.9 / n) : Math.min(0.2, 0.8 / n) * (done[i].doneDur < 1 ? 0.3 : 1);
            for (let k = i; k < j; k++) {
                va[done[k].id] = done[k].doneAt + (still || done[k].doneAt < -900 ? 0 : (solo ? 0.16 : 0) + (k - i) * gap);
                alone[done[k].id] = n < 3;
            }
            i = j;
        } // what lands at one moment goes up one after the other
        const newest = done.at(-1),
            begun = {},
            begin = (x, p) => Math.max(x.at, p ? p.doneAt + p.doneDur * 0.3 : -1000),
            grown = (x, e) => {
                const v = 1 - Math.exp(-Math.max(0, e) / (3.4 * x.atDur));
                return still ? Math.floor(v * 6 + 0.5) / 6 : v;
            },
            lamps = {},
            since = {};
        done.forEach((x, i) => {
            since[x.id] = begin(x, done[i - 1]);
            const e = x.doneAt < -900 ? 0 : x.doneAt - begin(x, done[i - 1]);
            begun[x.id] = grown(x, e);
            lamps[x.id] = ss(0, 1, e / x.atDur);
        }); // how far its house has come: it slows down as it goes and never finishes by itself, only the topic that is written closes the roof
        const { list: cnt, cur } = tally(st, va, solo),
            wait = (d) => (still || d >= 1 ? 0 : SAY); // no ground before the name below it says what is going on there
        // when the work turns to each phase, and at what pace: the first as soon as there is a plan, every other one when the last topic of the one before it is written
        const starts = [];
        {
            let prev = null;
            st.tree.forEach((p, i) => {
                starts[i] = i ? prev : { t: p.at + (still ? 0 : 0.3 * p.atDur), d: p.atDur };
                const all = p.sections.flatMap((s) => s.topics),
                    l =
                        p.sections.length && p.sections.every((s) => s.topics.length) && all.every((x) => x.doneAt != null)
                            ? all.reduce((a, x) => (va[x.id] > va[a.id] ? x : a))
                            : null;
                prev = l && (i ? prev : 1) ? { t: va[l.id] + (still ? 0 : SAY), d: l.doneDur } : null;
            });
        }
        const upOf = (p) =>
            p.sections.length ? (solo || still ? 1 : q9(ss(0, 1, (t - p.sections[0].at) / soft(p.sections[0].atDur * 1.9) + haste))) : 0;
        st.tree.forEach((p, pi) => {
            let chair = null,
                sumM = 0;
            const placed = [],
                t0 = things.length,
                homes = [],
                f = ph[pi],
                go = starts[pi],
                a = q9(solo ? ss(0, 0.25, t - p.at) : ss(0, 1, (t - p.at - (still ? 0 : pi * 0.12 * p.atDur)) / soft(p.atDur * 1.6) + haste)),
                cx = Math.cos(f.axis),
                sn = Math.sin(f.axis);
            // what is not begun lies deeper than the place in work
            const awake = solo ? 1 : go && t > go.t ? q9(ss(0, 1, (t - go.t) / soft(go.d * 1.2) + haste)) : 0;
            put('p' + p.id, f.x + '', [q9(a * (mix(0.6, 0.84, awake) + 0.28 * Math.min(awake, upOf(p))))], () => [
                [hill(f.x, f.z, f.rx * 1.2, f.rz * 1.2, cx, sn, 1, 0.9), aP, 0, 1],
            ]);
            // when the last topic of a phase is written its landmark goes up: each phase has its own, and its own colour of roof. Its place is kept from the start, and its hill grows with every topic
            const every = p.sections.flatMap((s) => s.topics),
                whole = p.sections.length > 0 && p.sections.every((s) => s.topics.length) && every.every((x) => x.doneAt != null),
                [lx, lz, ls] = spire(f, (pick(p.id + env.seed, 5) - 0.5) * 0.36, clamp(f.rx * 0.78, 0.4, 1.05)),
                lastOne = whole ? every.reduce((a, x) => (va[x.id] > va[a.id] ? x : a)) : null,
                lAge = whole ? (t - va[lastOne.id]) / paceOf(lastOne, solo) : -1,
                lUp = !whole ? 0 : still ? ss(0, 1, lAge) : Math.max(sk, ss(0.35, 0.8, lAge)),
                lLit = !whole ? 0 : Math.max(sk, ss(0.8, 1.15, lAge));
            placed.push([lx, lz, 0.2 * ls]);
            f.mark = [lx, lz, ls];
            const secAt = settle(p.sections, t, (i, n) => [...parts(f.kind, i, n, f.turn), 1 / Math.sqrt(n)]);
            f.up = 0;
            f.at = p.at;
            f.pop = p.atDur;
            const spot = (ux, uz) => [f.x + (ux * cx - uz * sn) * f.rx, f.z + (ux * sn + uz * cx) * f.rz],
                mound = (X, Z, r) => () => {
                    const g = hill(X, Z, r * 1.28, r * 1.02, 1, 0, 2, 1.0);
                    return [
                        [hill(X, Z, r * 1.25, r * 1.1, 1, 0, 2, 0.7), aS, 0, 1],
                        [g, aL, 1, 0.5],
                        [g, aW, 1, 0.26],
                        [glow(X, Z, r * 2.1, r * 1.8, r * 2.2), lB, 2, 2.4],
                    ];
                };
            for (const s of p.sections) {
                const [ux, uz, sl] = secAt(s.i),
                    [X, Z] = spot(ux, uz),
                    r = f.rx * sl,
                    late = wait(s.atDur),
                    sd = s.atDur < 1 && !still ? 0.24 : soft(s.atDur * 1.9),
                    b = Math.max(
                        solo
                            ? ss(0, 0.3, t - s.at)
                            : ss(0, 1, (t - s.at - late - (still ? 0 : s.i * (late ? 0.02 : 0.22 * s.atDur))) / sd + haste),
                        s.topics.some((x) => x.doneAt != null) ? sk : 0,
                    ),
                    e = q9(b),
                    firm = still ? 1 : ss(0.35, 0.75, b);
                f.up = Math.max(f.up, b);
                // the ground of a section comes up as a low bank of sand; every topic that is written adds its own piece of land to it
                put('s' + s.id, [X, Z, r].map((v) => v.toFixed(3)).join(), [e * 0.9, e, e > 0 ? 1 : 0], mound(X, Z, r));
                const at = settle(s.topics, t, (i, n) => [...spiral(i, n, hid(s.id, 3) * 6.283, 0.66), 1 / Math.sqrt(Math.max(n, 2.6))]);
                for (const x of s.topics) {
                    const [vx, vz, tl2] = at(x.i),
                        j1 = pick(x.id, 1),
                        j2 = pick(x.id, 2),
                        rad = r * tl2 * 1.36,
                        at0 = (chair = seat(
                            f,
                            placed,
                            chair,
                            x.id,
                            X + vx * r * 0.93 + (j1 - 0.5) * r * 0.15,
                            Z + vz * r * 0.78 + (j2 - 0.5) * r * 0.13,
                            sizeOf(f, x, rad),
                            rad,
                            false,
                        )),
                        [x0, z0, hs] = at0.q,
                        geo = at0.geo;
                    const D = paceOf(x, solo),
                        age = x.doneAt == null ? -1 : Math.max(stopped || va[x.id] - x.doneAt < 0.02 ? 0 : -9, (t - va[x.id]) / D),
                        now = !!st.active && st.active.id === x.id;
                    // the house in work is the very house that will stand here: its ground first, then stone, frame, walls, roof. How far it is follows the seconds the topic takes; only the topic that is written puts the last tile on, folds the tools away and lights the windows
                    const far = age >= 0 ? begun[x.id] : now ? grown(x, t - begin(x, newest)) : 0,
                        work = age >= 0 ? lamps[x.id] : now ? ss(0, 1, (t - begin(x, newest)) / soft(x.atDur * 0.6)) : 0,
                        built = age >= 0 && far > 0.1 && !(sk > 0 && age > 1),
                        up = age < 0 ? 0 : built ? ss(0.5, 0.6, age) : still ? ss(0, 1, age) : Math.max(sk, ss(0.22, 0.62, age) * firm),
                        green =
                            age < 0
                                ? 0
                                : still
                                  ? ss(0, 1, age)
                                  : Math.max(sk, ss(x.doneDur < 1 ? 0.05 : 0.15, x.doneDur < 1 ? 0.5 : 1.3, age) * firm),
                        lit = age < 0 ? 0 : still ? up : Math.max(sk, ss(0.42, 0.66, age) * firm);
                    const site = still ? 0.5 * work : 0.62 * (1 - Math.exp(-3.6 * far)) * Math.min(1, work * 2),
                        mass = q9(age < 0 ? site : Math.max(site, ss(0, 0.3, age), sk));
                    sumM += mass; // while its house is being built the land under it already pushes out from the shore
                    const list = garden(f, x, x0, z0, rad, geo, hs),
                        M = list[0],
                        bright = q9(lit * 0.95),
                        big = Math.max(M.s * 1.55, Math.min(0.42, M.s * 2)),
                        zs = mix(big, M.s, ss(0.6, 1.25, age)),
                        shape = (M.k - HOUSE) % 8,
                        mir = SHAPES[shape][1] > 0.5 ? -1 : 1;
                    put('g' + x.id, geo, [mass, q9(Math.max(green, 0.2 * mass)), q9(up), bright, q9(green)], () => {
                        const g = hill(x0, z0, rad * 1.3, rad * 1.12, 1, 0, 2, 0.9),
                            o = [
                                [g, aL, 0, 0.74],
                                [g, aW, 1, 1],
                                [g, aG, 4, 1.3],
                                [hill(x0, z0, M.s * 0.3, M.s * 0.24, 1, 0, 1, 0), aO, 2, 0.16],
                            ];
                        o.push([clump(list), aO, 4, 0.22]);
                        o.push(
                            [glow(x0, z0 + M.s * 0.3, M.s * 1.35, M.s * 1.45, M.s * 0.85), lR, 3, 0.66],
                            [glow(x0, z0 + M.s * 0.3, M.s * 0.3, M.s * 3.0, M.s * 0.1), lG, 3, 0.46],
                        );
                        return o;
                    });
                    const hang = (now || built) && work > 0.01 ? q9(work * (1 - sk) * (1 - ss(0.4, 0.75, age))) : 0,
                        lxx = x0 - 0.36 * mir * big,
                        lzz = z0 + 0.17 * big;
                    if (hang > 0)
                        put('w' + x.id, geo, [hang], () => [
                            [glow(lxx, lzz + big * 0.25, big * 2.0, big * 1.9, big * 1.2), lR, 0, 0.72],
                            [glow(lxx, lzz + big * 0.2, big * 0.26, big * 3.2, big * 0.1), lG, 0, 0.55],
                        ]);
                    const plot = now ? Math.max(mass, q9(ss(0, 1, (t - begin(x, newest)) / soft(x.atDur * 0.55)))) : built ? 1 : mass;
                    pad(
                        x.id,
                        x0,
                        z0 + M.s * 0.03,
                        (now || built ? 0.34 * big : 0) + (now || built ? 0 : M.s * 0.4),
                        now || built ? big * 0.52 : M.s * 0.58,
                        plot,
                    );
                    if (hang > 0) lay.push({ x: x0, z: z0, s: zs, a: hang, ox: -0.36 * mir, oy: 0.215 });
                    homes.push([x0, z0, zs, Math.max(mass, work > 0.5 ? 1 : 0), false]);
                    const bl = Math.round(120 * (age >= 0 ? mix(0.97 * far, 1, ss(0, 0.34, age)) : 0.97 * far)) / 120,
                        fin = age >= 0 ? Math.round(20 * ss(0.28, 0.5, age)) / 20 : 0;
                    {
                        const sg = [mass, bl, fin, q9(work), age < 0 ? -1 : q9(Math.min(3, age)), bright, q9(firm), geo].join();
                        if (sigs.get(x.id) !== sg) {
                            sigs.set(x.id, sg);
                            const q = Math.max(M.s, big);
                            touch(x0 - rad - q, z0 - rad - q, x0 + rad + q, z0 + rad + q);
                        }
                    }
                    // only the topic in hand has its building site; what is not begun is sand or water, and the count says how much of it there is
                    if ((now || (built && age < 0.76)) && work > 0.01) {
                        const slot = x.n & 3;
                        const hoist = hoistAt(tH - (age >= 0 ? since[x.id] : begin(x, newest))),
                            hs = hoist.join();
                        if (sigs.get('h' + x.id) !== hs) {
                            sigs.set('h' + x.id, hs);
                            touch(x0 - 0.6 * big, z0 - 0.7 * big, x0 + 0.6 * big, z0 + 0.45 * big);
                        }
                        works.push({ slot, shape, roof: ((M.k - HOUSE) / 8) | 0, bl, fin, hoist });
                        things.push([SITE + slot, x0, z0 + 1e-4, zs, ss(0, 0.5, work) * (1 - ss(0.62, 0.75, age)), 1, 0, bright]);
                    }
                    for (const q of list) {
                        const v = q.main ? up : still ? up : Math.max(sk, ss(0.45 + 0.7 * q.d, 1.0 + 0.7 * q.d, age) * firm);
                        if (v > 0.004)
                            things.push([
                                q.k,
                                q.x,
                                q.z,
                                q.main && built ? zs : q.s,
                                ss(0, 0.25, v),
                                q.main && built
                                    ? 1
                                    : (q.main ? 0.5 : 0.25) * (1 - v) +
                                      v +
                                      (q.main && !still && sk === 0 ? 0.12 * ss(0.55, 1, v) * (1 - ss(0.7, 1.1, age)) : 0),
                                0,
                                q.main ? bright : 0,
                                q,
                            ]);
                    }
                    if (age >= 0 && age < 2.6 && !still && x.doneDur > 1 && alone[x.id]) ev.push({ x: x0, z: z0, age, s: M.s });
                }
            }
            // a phase that is being planned has its first ground before anything is known of it: bank after bank comes up where its parts will be, and on the first one stands the camp of those who will build here. The first phase takes over the banks of the wait, which lie where a course of the usual size begins: they go the short way to where it begins in this one
            const mine = !pi && !one && waited;
            if (mine || (go && !solo && t > go.t)) {
                const first1 = every.length ? Math.min(...every.map((x) => x.at)) : null,
                    away = first1 == null ? 0 : ss(0, still ? 0.4 : go.d < 1 ? 0.15 : 1.4, t - first1),
                    tau = go.d < 1 ? 0.12 : 5,
                    steps = clamp(Math.ceil(Math.hypot(f.x - first.x, f.z - first.z) / (0.5 * texel)), 1, 90), // no finer than the ground is drawn: every step makes it anew
                    k = mine ? Math.round(ss(0, still ? 0.01 : clamp(1.7 * p.atDur, 0.6, 2.6), t - p.at) * steps) / steps : 1,
                    at = k < 1 ? { ...f, x: mix(first.x, f.x, k), z: mix(first.z, f.z, k), rx: mix(first.rx, f.rx, k), rz: mix(first.rz, f.rz, k) } : f,
                    g = (j) =>
                        Math.max(
                            mine ? early(j) : 0,
                            t <= go.t ? 0 : still ? ss(0, 0.4, t - go.t) : 1 - Math.exp(-Math.max(0, t - go.t - go.d * (0.3 + 0.9 * j)) / tau),
                        );
                if (away < 1)
                    banks(at, p.id, (j) => [g(j) * (j ? 1 - f.up : 1 - away), ss(0.5, 0.66, g(0)) * (1 - away) * (1 - sk)], go.d >= 1 || still || mine);
            }
            {
                const base = q9(Math.max(sumM > 0 ? 0.85 * (1 - Math.exp(-sumM / 4)) : 0, whole ? Math.max(sk, ss(0, 0.3, lAge)) : 0));
                if (base > 0) {
                    const g = lx.toFixed(3) + ls.toFixed(3),
                        m = MARK + (pi % 8);
                    put('m' + p.id, g, [base, q9(lUp), q9(lLit)], () => {
                        const h = hill(lx, lz, ls * 0.62, ls * 0.5, 1, 0, 2, 0.9);
                        return [
                            [h, aL, 0, 0.85],
                            [h, aW, 0, 1],
                            [h, aG, 0, 1.2],
                            [hill(lx, lz, ls * 0.2, ls * 0.18, 1, 0, 1, 0), aO, 1, 0.5],
                            [glow(lx, lz + ls * 0.2, ls * 0.85, ls * 0.85, ls * 0.5), lR, 2, 0.5],
                        ];
                    });
                    pad('m' + p.id, lx, lz, ls * 0.22, ls * 0.42, base);
                    if (lUp > 0)
                        things.push([
                            m,
                            lx,
                            lz,
                            ls,
                            ss(0, 0.25, lUp),
                            0.3 + 0.7 * lUp + (still || sk ? 0 : 0.08 * ss(0.5, 1, lUp) * (1 - ss(0.95, 1.4, lAge))),
                            0,
                            q9(lLit * 0.95),
                        ]);
                    homes.push([lx, lz, ls, lUp, true]);
                    const sg = [base, q9(lUp), q9(lLit), q9(Math.min(2, lAge))].join() + g;
                    if (sigs.get('m' + p.id) !== sg) {
                        sigs.set('m' + p.id, sg);
                        touch(lx - ls * 0.8, lz - ls * 1.5, lx + ls * 0.8, lz + ls * 0.6);
                    }
                }
            }
            // no tree grows through walls, before a door or into the landmark: it is measured against the house as it is seen
            let sum = homes.length * 8;
            for (const o of homes) sum += o[3];
            for (let i = t0; i < things.length; i++) {
                const q = things[i];
                if (!isTree(q[0])) continue;
                const me = q[8];
                let k = 1;
                if (me && me.cs === chair && me.cm === sum) k = me.ck;
                else {
                    const tx = q[1],
                        tz = q[2],
                        ts = q[3];
                    for (let j = 0; j < homes.length; j++) {
                        const o = homes[j],
                            hs = o[2],
                            ax = tx - o[0],
                            az = tz - o[1],
                            lim = 0.5 * hs + 0.3 * ts;
                        if (ax > lim || ax < -lim || az < -0.34 * hs || az > 0.3 * hs + 0.66 * ts) continue;
                        const [hx, hz, , m, big] = o,
                            dx = Math.abs(q[1] - hx) / (hs * (big ? 0.24 : 0.36) + q[3] * 0.2),
                            dz = q[2] - hz,
                            a =
                                (1 - ss(0.85, 1.1, dx)) *
                                ss(-0.34, -0.22, dz / hs) *
                                (1 - ss(0.24 * hs + q[3] * 0.5, 0.3 * hs + q[3] * 0.66, dz));
                        k = Math.min(k, 1 - m * a);
                    }
                    if (me) {
                        me.cs = chair;
                        me.cm = sum;
                        me.ck = k;
                    }
                }
                if (k < 1) {
                    q[4] *= k;
                    q[5] *= k;
                }
            }
        });
        for (const [k, o] of items)
            if (!o.seen) {
                apply(
                    o,
                    o.vals.map((v) => -v),
                );
                items.delete(k);
            }
        pack();
        return { ph, rest, sk, lay, works, cnt, cur, solo, va, ev };
    }
    const Hs = (x, z) => {
        const i = clamp((x - X0) / texel - 0.5, 0, mw - 1.01),
            j = clamp((z - Z0) / texel - 0.5, 0, mh - 1.01),
            a = i | 0,
            b = j | 0,
            g = (q, r) => {
                const k = (r * mw + q) * 4,
                    h = ((bytes[k] * 256 + bytes[k + 1]) / 65535) * 3.2 - 1.2;
                return h > 0 ? h * (0.09 + 0.9 * h) : 0;
            };
        return mix(mix(g(a, b), g(a + 1, b), i - a), mix(g(a, b + 1), g(a + 1, b + 1), i - a), j - b) * YS;
    };
    // ---- names: the number, then the name, on a patch of calm water; under it how much is written
    const FS = Math.round(env.em * (env.phone ? 14 : 15 * clamp(U / 100, 1, 1.3))),
        LH = Math.round(FS * 1.26),
        CS = Math.round(env.em * (env.phone ? 13 : 14 * clamp(U / 100, 1, 1.3))),
        CH = Math.round(CS * 1.38);
    let names = { key: '', list: [] };
    const page = document.createElement('canvas'),
        pen = page.getContext('2d', { willReadFrequently: true }),
        font = typeOf(FS);
    pen.font = font;
    pen.measureText('0123456789 ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz,.:');
    // the counts: whole phrases in the language of the page, each written the first time it is needed into a row of one picture. Three inks: plain (what is there), soft (what is not begun), the ink of the sign on the phase in work
    const say = env.words,
        PAD = Math.round(CS * 0.62),
        TICKW = CS * 1.42,
        ROWS = 40,
        rows = new Map(),
        strip = document.createElement('canvas'),
        ink = strip.getContext('2d', { willReadFrequently: true }), // kept in memory: on the graphics card a phrase now and then came back empty, and stayed so
        rowH = CH + 4,
        rowW = 340;
    strip.width = Math.ceil(rowW * dpr);
    strip.height = Math.ceil(rowH * dpr);
    const stripT = tex(7, strip.width, strip.height * ROWS, null);
    const countFont = (z) => `600 ${z}px ${env.font}`;
    // a phrase as wide as the space under an island: in a language with longer words the letters get smaller, and only then is it cut
    let most1 = rowW - 4;
    const fitted = (text, tick) => {
        const room = Math.min(most1, rowW - 4) - (tick ? TICKW : 0);
        let z = CS;
        const width = (v) => {
            ink.font = countFont(z);
            return ink.measureText(v).width;
        };
        while (z > Math.max(11, CS - 3) && width(text) > room) z--;
        let v = text;
        if (width(v) > room) {
            const L = letters(text);
            while (L.length > 1 && width(L.join('').trimEnd() + '\u2026') > room) L.pop();
            v = L.join('').trimEnd() + '\u2026';
        }
        return { v, z, w: width(v) + (tick ? TICKW : 0) };
    };
    const drawTick = (g, X, y, r) => {
        const R = CS * 0.53;
        g.fillStyle = css(dark ? pal.lamp : INK[0]);
        g.beginPath();
        g.arc(X, y, R, 0, 7);
        g.fill();
        g.strokeStyle = dark ? css(mix3(pal.c3, [0, 0, 0], 0.55)) : '#fff';
        g.lineWidth = CS * 0.145;
        g.lineCap = g.lineJoin = 'round';
        g.beginPath();
        g.moveTo(X - R * 0.46, y + R * 0.04);
        g.lineTo(X - R * 0.1, y + R * 0.4);
        g.lineTo(X + R * 0.48, y - R * 0.34);
        g.stroke();
    };
    let turnOf = 0;
    // the row a phrase stands in, written now if it is new; the row longest unused makes room
    const rowOf = ({ row, tick, text }) => {
        const key = row + (tick ? '+' : '-') + Math.round(most1) + text;
        let o = rows.get(key);
        if (!o) {
            let slot = rows.size;
            if (slot >= ROWS) {
                const [oldest, v] = [...rows].reduce((a, b) => (b[1].used < a[1].used ? b : a));
                rows.delete(oldest);
                slot = v.slot;
            }
            const f = fitted(text, tick),
                g = ink;
            g.setTransform(dpr, 0, 0, dpr, 0, 0);
            g.clearRect(0, 0, rowW, rowH);
            g.font = countFont(f.z);
            g.textAlign = 'left';
            g.textBaseline = 'middle';
            g.direction = rtl ? 'rtl' : 'ltr';
            g.fillStyle = css(INK[row]);
            if (f.v) g.fillText(f.v, 2 + (tick && !rtl ? TICKW : 0), rowH / 2);
            if (tick) drawTick(g, 2 + CS * 0.53 + 0.5 + (rtl && f.v ? f.w - TICKW + CS * 0.36 : 0), rowH / 2);
            bind(7, stripT);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, slot * strip.height, gl.RGBA, gl.UNSIGNED_BYTE, strip);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            o = { slot, w: f.w, used: 0 };
            rows.set(key, o);
        }
        o.used = ++turnOf;
        return o;
    };
    const widthOf = (text) => fitted(text, false).w,
        noneW = Math.max(widthOf(say.none), widthOf(say.some(14, 20))),
        PLATE = Math.min(rowW, Math.max(...[say.stopped, say.planning, say.writing, say.of(88, 88)].map(widthOf))) / 2 + PAD;
    // what a phase says about itself: not begun; the one in work: planning, writing, how many of how many; all of them, with a tick
    const says = ({ n, N, some, up }, now, over) =>
        now && over
            ? { row: 2, text: n && N ? say.stoppedAt(n, N) : say.stopped }
            : now
              ? { row: 2, text: !n && !N ? (some ? say.writing : say.planning) : say.some(n, N) }
              : N && n >= N && up
                ? { row: 0, tick: true, text: say.all(N) }
                : n
                  ? { row: 0, text: say.some(n, N) }
                  : { row: 1, text: say.none };
    const signs = []; // the sign: a small lamp-coloured plate, one in the whole picture
    const written = (o, X, Y, a) => {
        const v = (o.slot * strip.height) / (strip.height * ROWS);
        quad(X, Y, X + rowW, Y + rowH, 0, v, (rowW * dpr) / strip.width, v + 1 / ROWS, a, 1);
    };
    function tell(o, line, a, plate) {
        if (a <= 0.004) return;
        const t = rowOf(line),
            g = (v) => Math.round(v * dpr) / dpr,
            sign = line.row === 2,
            y = o.cy + CH / 2 + (sign ? 1.5 : 0),
            x = g(o.px - t.w / 2);
        if (plate) {
            if (sign) signs.push([x + t.w / 2, g(y) - 0.5, t.w / 2 + PAD, CS * 0.8, a]);
            return;
        }
        written(t, x - 2, g(y - rowH / 2), a);
    }
    function label(tree, ph) {
        if (harb.key === names.key) return names;
        const list = ph.map((f, i) => {
            const l = f.lab,
                at = foothold(f);
            return {
                f,
                i,
                lines: l.lines,
                lean: l.lean,
                beside: l.beside,
                z: l.z,
                dir: l.dir,
                w0: l.w0 || 0,
                cut: !!l.cut,
                ...at,
                lh: l.lh || LH,
                tw: l.lines.length ? Math.max(...l.lines.map((v) => wide(v, l.z))) : 0,
                ways: ((B) => (at.sign ? [B, at.sign] : [B]))(
                    l.beside
                        ? [
                              at.box[0] - (l.beside === 'left' ? TICKW + 2 : 0),
                              at.box[1],
                              at.box[2] + (l.beside === 'right' ? TICKW + 2 : 0),
                              at.box[3],
                          ]
                        : at.box,
                ),
            };
        });
        // the places are known at once (the boat keeps clear of them); the letters are drawn a few frames later, just before they show, so the frame the plan arrives in stays short
        let Hh = 0,
            Ww = 2;
        for (const o of list) {
            o.v = Hh;
            o.bh = o.lines.length * o.lh + 6;
            o.bw = o.tw + 12;
            Hh += o.lines.length ? o.bh : 0;
            Ww = Math.max(Ww, o.bw);
        }
        const old = names.T,
            cW = Math.ceil(Ww * dpr),
            cH = Math.max(2, Math.ceil(Hh * dpr)),
            write = () => {
                const c = page,
                    g = pen;
                names.write = null;
                c.width = cW;
                c.height = cH;
                g.scale(dpr, dpr);
                g.textAlign = 'center';
                g.textBaseline = 'middle';
                g.fillStyle = css(INK[0]);
                for (const o of list) {
                    g.font = typeOf(o.z);
                    g.direction = o.dir;
                    o.lines.forEach((s, i) => {
                        const y = o.v + 3 + o.lh * (i + 0.5);
                        g.textAlign = o.beside || 'center';
                        g.fillText(s, o.beside ? (o.beside === 'left' ? 6 : o.bw - 6) : o.bw / 2, y);
                    });
                }
                g.direction = 'ltr';
                /* the page's own direction says nothing about a name */ if (old) gl.deleteTexture(old);
                names.T = tex(7, 0, 0, null, { canvas: c, pre: 1 });
            };
        names = { key: harb.key, list, T: old, write, W: cW / dpr, H: cH / dpr };
        return names;
    }
    // ---- what is still to come: the line of a coast, in small floats
    const coasts = new Map();
    // the line itself, seen on the screen: N points of the place where the ground may rise, looked for from outside in steps of dr
    function rim(f, N, dr) {
        const c = Math.cos(f.axis),
            s = Math.sin(f.axis),
            R = [],
            at = (x, z) => clamp(((x - X0) / texel) | 0, 0, mw - 1) + clamp(((z - Z0) / texel) | 0, 0, mh - 1) * mw,
            k0 = at(f.x, f.z),
            ox = wx[k0] * 0.9,
            oz = wz[k0] * 0.9,
            A = f.rx * 1.2,
            B = f.rz * 1.2,
            m = Math.round(N / 18);
        for (let i = 0; i < N; i++) {
            const a = (i / N) * 6.28318,
                ca = Math.cos(a) * A,
                sa = Math.sin(a) * B,
                dx = ca * c - sa * s,
                dz = ca * s + sa * c;
            let r = 1.35;
            for (; r > 0.5; r -= dr) {
                const x = f.x + dx * r,
                    z = f.z + dz * r,
                    k = at(x, z),
                    X = x - f.x + wx[k] * 0.9 - ox,
                    Z = z - f.z + wz[k] * 0.9 - oz,
                    p = (X * c + Z * s) / A,
                    q = (Z * c - X * s) / B;
                if (1 - p * p - q * q > 0.16) break;
            }
            R.push(r);
        }
        return R.map((_, i) => {
            let t = 0,
                w = 0;
            for (let k = -m; k <= m; k++) {
                const g = m + 1 - Math.abs(k);
                t += R[(i + k + N) % N] * g;
                w += g;
            }
            const a = (i / N) * 6.28318,
                r = t / w,
                u = Math.cos(a) * r * A,
                v = Math.sin(a) * r * B;
            return project(f.x + u * c - v * s, 0, f.z + u * s + v * c);
        });
    }
    function coast(f, step) {
        const key = f.id + [f.x, f.z, f.rx].map((v) => v.toFixed(3));
        let o = coasts.get(key);
        if (o) return o;
        const L = rim(f, 72, 0.045);
        L.push(L[0]);
        o = evenly(L, step);
        o.foot = Math.max(...L.map((v) => v[1]));
        coasts.set(key, o);
        return o;
    }
    function evenly(L, step) {
        let len = 0;
        for (let i = 1; i < L.length; i++) len += hyp(L[i][0] - L[i - 1][0], L[i][1] - L[i - 1][1]);
        const n = Math.max(2, Math.round(len / step)),
            o = [];
        let i = 1,
            a = 0;
        for (let k = 0; k < n; k++) {
            const at = (k / n) * len;
            for (;;) {
                const l = hyp(L[i][0] - L[i - 1][0], L[i][1] - L[i - 1][1]);
                if (a + l >= at || i === L.length - 1) {
                    const q = l ? (at - a) / l : 0;
                    o.push([mix(L[i - 1][0], L[i][0], q), mix(L[i - 1][1], L[i][1], q)]);
                    break;
                }
                a += l;
                i++;
            }
        }
        return o;
    }
    // ---- the boat's way: one long line round the coasts and the names, and how far along it the boat has come. The length is a sum of soft moves, so nothing jumps, however fast they follow each other
    const ways = new Map(),
        BS = tall ? 0.335 : 0.46;
    // before there is a plan it sails a ring round the middle of the sea: the one island of a short course comes up there, and a boat already on its way never stands on it
    const TURN = tall ? 0.22 : 0.27;
    const ring = (() => {
        const r = Math.min(field.w * 0.36, field.h * 0.42);
        return {
            x: field.x + field.w / 2,
            y: field.y + field.h * 0.5,
            rx: Math.min(tall ? r * 1.3 : r * 1.75, field.w / 2 - 0.5 * BS * U - 12),
            ry: r * 0.74 + (tall ? 40 : 34),
            a: (j) => 1.62 + j * TURN + 0.36 * TURN * (hash((j * 13 + seed * 999) | 0) - 0.5), // from in front of the middle, round the side where nothing rises yet
        };
    })();
    // the sandbank of the wait lies where the one island of a short course will rise; it is made of five banks that come up one after another
    const bank = (() => {
        const [x, y, r] = harbour(1, tall, field, floor - 14, seed, [[noneW, CH]], [[0.7, 0.7, 1, 1]]).list[0],
            c = ground(x, y);
        return { x: c[0], z: c[1], r: (r / project(c[0], 0, c[1], cam0)[2] / 1.1) * 0.56 };
    })();
    // where the first of the islands stands in a course of the usual five phases, as large as it is there
    const first = (() => {
        const L = plan(Array.from({ length: 5 }, (_, i) => ({ id: 'p' + i, i, title: 'nnnn nnnn', plain: false, sections: [] })));
        YS = harb.ys;
        lone = harb.ys;
        harb = { key: null, list: [], ys: YS };
        return L[0];
    })();
    const shoals = [1, 0.92, 0.88, 0.8, 0.74].map((k, j) => {
        const a = seed * 6.283 + j * 2.39996,
            q = j ? bank.r * (0.78 + 0.09 * j) : 0,
            b = a + 1.2;
        return {
            x: bank.x + Math.cos(a) * q * 1.15,
            z: bank.z + Math.sin(a) * q * 0.8,
            r: bank.r * k,
            c: Math.cos(b),
            s: Math.sin(b),
            t: j ? 1.2 + 2.3 * j : 0.8,
            d: j ? 3.6 : 3.2,
        };
    });
    const onRing = (a) => [ring.x + (flip ? -1 : 1) * Math.cos(a) * ring.rx, ring.y + Math.sin(a) * ring.ry],
        spot = (j) => onRing(ring.a(j));
    const arc = (j) => {
        const key = 'ring' + j;
        let o = ways.get(key);
        if (o) return o;
        const a = ring.a(j - 1),
            b = ring.a(j),
            P = [],
            S = [0];
        for (let i = 0; i <= 40; i++) P.push(ground(...onRing(mix(a, b, i / 40))));
        for (let i = 1; i <= 40; i++) S.push(S[i - 1] + hyp(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
        o = { P, S, len: S[40] };
        ways.set(key, o);
        return o;
    };
    const from = (([x, y]) => ground(x + (x > w / 2 ? -1 : 1) * w * (tall ? 0.46 : 0.22), y + (tall ? 118 : 90)))(spot(0));
    const S_AT = [0.12, 2.1, 4.6, 8.2, 13, 19, 26, 34, 43, 54, 70],
        S_DUR = [1.25, 1.5, 2.6, 3.4, 4, 4.4, 4.8, 5, 5, 5, 5];
    const HX = 0.5 * BS * U,
        HY = 0.36 * BS * U,
        SAIL = 0.74 * BS * U,
        G = env.phone ? 8 : Math.max(14, Math.round(w / 92)),
        gw = Math.ceil(w / G),
        gh = Math.ceil((floor + 6) / G),
        hq = new Float64Array(gw * gh * 8),
        hc = new Int32Array(gw * gh * 8);
    let sea = { key: null, C: null };
    function chart(ph) {
        // what a hull may cross: open sea 1, near a coast or over a name dear, over land almost never
        if (sea.key === names.key) return sea.C;
        const C = f32(gw * gh);
        sea = { key: names.key, C };
        for (let j = 0; j < gh; j++)
            for (let i = 0; i < gw; i++) {
                const x = (i + 0.5) * G,
                    y = (j + 0.5) * G;
                C[j * gw + i] =
                    1 +
                    (x < HX + 6 || x > w - HX - 6 ? 40 : 0) +
                    (y < 64 + SAIL ? (y - SAIL < 58 && (x < EDGE[0] + HX || x > w - EDGE[1] - HX) ? 400 : 12) : 0) +
                    (y > floor - 8 ? 60 : 0);
            }
        for (const f of ph) {
            const L = coast(f, env.phone ? 8 : 10),
                xs = L.map((v) => v[0]),
                ys = L.map((v) => v[1]),
                n = L.length,
                x0 = Math.min(...xs) - HX * 1.8,
                x1 = Math.max(...xs) + HX * 1.8,
                y0 = Math.min(...ys) - HY * 1.8 - 10,
                y1 = Math.max(...ys) + HY * 1.8;
            const i0 = Math.max(0, (x0 / G) | 0),
                i1 = Math.min(gw - 1, (x1 / G) | 0),
                j0 = Math.max(0, (y0 / G) | 0),
                j1 = Math.min(gh - 1, (y1 / G) | 0),
                W = i1 - i0 + 1,
                D = f32(W * (j1 - j0 + 1)).fill(81),
                I = new Uint8Array(D.length),
                rx = HX * 1.6,
                ry = HY * 1.6;
            for (let a = 0, b = n - 1; a < n; b = a++) {
                const ax = xs[a],
                    ay = ys[a],
                    bx = xs[b],
                    by = ys[b]; // each point of the coast says how near it is to the cells round it; each piece between two points turns over what lies left of it
                for (let j = Math.max(j0, ((ay - ry) / G - 0.5) | 0); j <= Math.min(j1, ((ay + ry) / G + 0.5) | 0); j++) {
                    const ey = ((j + 0.5) * G - ay) / HY;
                    for (let i = Math.max(i0, ((ax - rx) / G - 0.5) | 0); i <= Math.min(i1, ((ax + rx) / G + 0.5) | 0); i++) {
                        const ex = ((i + 0.5) * G - ax) / HX,
                            e = ex * ex + ey * ey,
                            q = (j - j0) * W + i - i0;
                        if (e < D[q]) D[q] = e;
                    }
                }
                for (let j = Math.max(j0, (Math.min(ay, by) / G - 1) | 0); j <= Math.min(j1, (Math.max(ay, by) / G) | 0); j++) {
                    const y = (j + 0.5) * G;
                    if (ay > y === by > y) continue;
                    const e = Math.min(i1, Math.ceil((((bx - ax) * (y - ay)) / (by - ay) + ax) / G - 0.5) - 1);
                    for (let i = i0; i <= e; i++) I[(j - j0) * W + i - i0] ^= 1;
                }
            }
            for (let j = j0; j <= j1; j++)
                for (let i = i0; i <= i1; i++) {
                    const q = (j - j0) * W + i - i0,
                        d = Math.sqrt(D[q]);
                    C[j * gw + i] += I[q]
                        ? d < 0.7 && ph.length > 6
                            ? 180 + 120 * d
                            : 600
                        : d < 1
                          ? 40 + 130 * (1 - d)
                          : d < 1.6
                            ? (1.6 - d) * 6
                            : 0;
                }
        }
        for (const B of names.list.flatMap((o) => o.ways)) {
            for (let j = Math.max(0, ((B[1] - 4) / G) | 0); j <= Math.min(gh - 1, ((B[3] + SAIL * 1.12) / G) | 0); j++)
                for (let i = Math.max(0, ((B[0] - HX) / G) | 0); i <= Math.min(gw - 1, ((B[2] + HX) / G) | 0); i++) C[j * gw + i] += 260;
        }
        return C;
    }
    const cellOf = (x, y) => clamp((x / G) | 0, 0, gw - 1) + clamp((y / G) | 0, 0, gh - 1) * gw,
        scr = (p) => project(p[0], 0, p[1], cam0);
    function route(a, b, ph) {
        // the cheapest way by water, then pulled smooth
        const key =
            [a, b]
                .flat()
                .map((v) => v.toFixed(3))
                .join() +
            '|' +
            ph.length +
            names.key;
        let o = ways.get(key);
        if (o) return o;
        const A = scr(a),
            B = scr(b);
        let P = [
                [A[0], A[1]],
                [B[0], B[1]],
            ],
            C = null;
        if (ph.length && names.key) {
            C = chart(ph);
            const n = gw * gh,
                D = f32(n).fill(1e9),
                from2 = new Int32Array(n).fill(-1),
                s = cellOf(A[0], A[1]),
                e = cellOf(B[0], B[1]),
                shut = new Uint8Array(n);
            D[s] = 0;
            const bx = e % gw,
                by = (e / gw) | 0;
            let N = 1;
            hq[0] = 0;
            hc[0] = s;
            while (N) {
                const c = hc[0],
                    zq = hq[--N],
                    zc = hc[N];
                for (let i = 0; ; ) {
                    let k = i * 2 + 1;
                    if (k >= N) {
                        hq[i] = zq;
                        hc[i] = zc;
                        break;
                    }
                    if (k + 1 < N && hq[k + 1] < hq[k]) k++;
                    if (hq[k] >= zq) {
                        hq[i] = zq;
                        hc[i] = zc;
                        break;
                    }
                    hq[i] = hq[k];
                    hc[i] = hc[k];
                    i = k;
                }
                if (c === e) break;
                if (shut[c]) continue;
                shut[c] = 1;
                const cx = c % gw,
                    cy = (c / gw) | 0;
                for (let dy = -1; dy <= 1; dy++)
                    for (let dx = -1; dx <= 1; dx++) {
                        const x = cx + dx,
                            y = cy + dy;
                        if ((!dx && !dy) || x < 0 || y < 0 || x >= gw || y >= gh) continue;
                        const m = y * gw + x;
                        if (shut[m]) continue;
                        const d = D[c] + (dx && dy ? 1.41421 : 1) * (C[m] + C[c]) * 0.5;
                        if (d < D[m] - 1e-6 && N < hq.length) {
                            D[m] = d;
                            from2[m] = c;
                            const ax = x - bx,
                                ay = y - by,
                                v = d + Math.sqrt(ax * ax + ay * ay);
                            let i = N++;
                            while (i) {
                                const p = (i - 1) >> 1;
                                if (hq[p] <= v) break;
                                hq[i] = hq[p];
                                hc[i] = hc[p];
                                i = p;
                            }
                            hq[i] = v;
                            hc[i] = m;
                        }
                    }
            }
            const W = [];
            for (let c = from2[e]; c >= 0 && c !== s; c = from2[c]) W.push([((c % gw) + 0.5) * G, (((c / gw) | 0) + 0.5) * G]);
            P = [P[0], ...W.reverse(), P[1]];
        }
        const pace = env.phone ? 8 : 12;
        P = evenly(P, pace).concat([P.at(-1)]);
        for (let k = env.phone ? 68 : 32; k--; )
            for (let i = 1; i < P.length - 1; i++) {
                const x = (P[i - 1][0] + P[i + 1][0]) / 2,
                    y = (P[i - 1][1] + P[i + 1][1]) / 2;
                if (C) {
                    const c = C[cellOf(x, y)];
                    if (c > 5 && c > C[cellOf(P[i][0], P[i][1])] + 0.5) continue;
                }
                P[i] = [x, y];
            }
        P = evenly(P, 7)
            .concat([P.at(-1)])
            .map((p) => ground(p[0], p[1]));
        const S = [0];
        for (let i = 1; i < P.length; i++) S.push(S[i - 1] + hyp(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
        o = { P, S, len: S.at(-1) };
        ways.set(key, o);
        return o;
    }
    const along = (o, d) => {
        const S = o.S,
            n = S.length;
        if (d <= 0) return o.P[0];
        if (d >= o.len) return o.P[n - 1];
        let i = Math.min(n - 1, (1 + (d / o.len) * (n - 1)) | 0);
        while (S[i] < d) i++;
        while (i > 1 && S[i - 1] > d) i--;
        const k = (d - S[i - 1]) / (S[i] - S[i - 1] || 1);
        return [mix(o.P[i - 1][0], o.P[i][0], k), mix(o.P[i - 1][1], o.P[i][1], k)];
    };
    function berth(ph, i, si, n, p0) {
        // in the water off the coast, before the ground where the writing is, clear of every name
        const f = ph[i],
            key = 'b' + i + '.' + si + '.' + n + (p0 && ph.length < 2 ? p0.map((v) => v.toFixed(2)).join() : '') + names.key;
        let b = ways.get(key);
        if (b) return b;
        const C = chart(ph),
            L = coast(f, env.phone ? 8 : 10),
            cx = Math.cos(f.axis),
            sn = Math.sin(f.axis),
            v = si < 0 ? [0, 0.2] : parts(f.kind, si, n, f.turn),
            home = si < 0 ? null : scr(berth(ph, i, -1, 0)),
            aim = scr([f.x + (v[0] * cx - v[1] * sn) * f.rx, f.z + (v[0] * sn + v[1] * cx) * f.rz]),
            p1 = p0 && scr(p0),
            near = ph[i + 1] || ph[i - 1] || (p1 && { sx: p1[0], sy: p1[1] });
        const reach = Math.max(...L.map((v) => hyp(v[0] - f.sx, v[1] - f.sy))) + HX * 1.6,
            shut = (x, y) =>
                ph.length > 1 &&
                (hyp(x - f.sx, y - f.sy) > reach + HX * 2 ||
                    C[cellOf(x, y)] > 175 ||
                    x < HX * 0.5 ||
                    x > w - HX * 0.5 ||
                    names.list.some((o) => o.ways.some((q) => x + HX > q[0] && x - HX < q[2] && y + 6 > q[1] && y - SAIL < q[3]))),
            away = (x, y) => (Math.max(0, hyp(x - f.sx, y - f.sy) - reach) / HX) * 12 + (shut(x, y) ? 30 : 0); // it lies at its own island, never at a neighbour's
        let best = 1e9;
        for (const o of [1, 1.6, 2.3])
            for (const [x, y] of L) {
                const dx = x - f.sx,
                    dy = y - f.sy,
                    l = hyp(dx, dy),
                    px = x + (dx / l) * (HX * 1.25 + G) * o,
                    py = y + (dy / l) * (HY + G) * o;
                if (py > floor - 6) continue;
                const c =
                    (o - 1) * 0.8 +
                    away(px, py) +
                    Math.min(C[cellOf(px, py)], 900) * 0.1 +
                    (px < HX + 16 || px > w - HX - 16 ? 40 : 0) +
                    (hyp(px - aim[0], py - aim[1]) / U) * 1.2 +
                    Math.max(0, 0.1 - dy / l) * 5 +
                    (home ? (hyp(px - home[0], py - home[1]) / U) * 0.8 : near ? (hyp(px - near.sx, py - near.sy) / U) * 0.5 : 0);
                if (c < best) {
                    best = c;
                    b = ground(px, py);
                }
            }
        if (best > 12)
            for (let k = 0; k < C.length; k++) {
                const px = ((k % gw) + 0.5) * G,
                    py = (((k / gw) | 0) + 0.5) * G,
                    c = Math.min(C[k], 900) * 0.1 + away(px, py) + (hyp(px - f.sx, py - f.sy) / U) * 1.6;
                if (py < floor - 6 && c < best - 4) {
                    best = c;
                    b = ground(px, py);
                }
            } // no free water at this coast: the nearest there is
        if (shut(...scr(b))) b.out = true; // no room for it here: it stays out of the picture until the next island
        ways.set(key, b);
        return b;
    }
    function legs(st, ph) {
        const L = [],
            planAt = st.tree.length ? st.tree[0].at : null;
        let p = from;
        const go = (t, d, q, pi, j, cut) => {
            if (L.length) t = Math.max(t, L.at(-1).t + 0.02);
            if (t > st.now) return;
            L.push({ t, d, a: p, b: q, pi, j, cut, old: t + d < st.now - 2.2 });
            p = q;
        }; // what lies further back than its wake is long is only counted as a length
        if (planAt == null || planAt > -900)
            for (let j = 0; j < S_AT.length; j++) {
                if (planAt != null && S_AT[j] > planAt) break;
                if (S_AT[j] > st.now + 1) break;
                go(S_AT[j], S_DUR[j], ground(...spot(j)), -1, j);
            }
        // it leaves for the next island in the moment the words turn to that phase. Sailing there takes some seconds; in a time lapse, where a whole phase takes one, its lantern goes out here and is lit there. While a phase is being planned it goes round the shoal, from one sounding to the next; while it is written it lies off the ground that is being built on
        let next = planAt;
        st.tree.forEach((q, i) => {
            if (next == null) return;
            const t0 = next,
                S = q.sections,
                slow = i ? next.d >= 1 : q.atDur >= 0.4,
                d0 = i ? next.d || 2 : q.atDur,
                at = i ? next.t : planAt;
            next = null;
            if (at > st.now) return;
            const all = S.flatMap((s) => s.topics),
                full = S.length && S.every((s) => s.topics.length) && all.every((x) => x.doneAt != null);
            if (full) {
                const l = all.reduce((a, x) => (x.doneAt > a.doneAt ? x : a));
                next = { t: l.doneAt + (still ? 0 : SAY), d: l.doneDur };
            }
            if (at < -900 && full && (next.t <= st.now || i === st.tree.length - 1)) {
                p = berth(ph, i, -1, 0, p);
                return;
            }
            const cut = i > 0 && !slow;
            go(at, cut ? 0.3 : d0 * (ph.length < 2 ? 1.4 : 2.1), berth(ph, i, -1, 0, p), i, 0, cut);
            if (cut || still || ph.length < 2) return;
            const arrive = L.at(-1).t + L.at(-1).d,
                first = all.length ? Math.min(...all.map((x) => x.at)) : 1e9;
            if (d0 >= 1)
                for (let k = 0; k < 6; k++) {
                    const t = arrive + 1.4 + k * 4.6;
                    if (t > Math.min(st.now, first - 0.5)) break;
                    go(t, 3.6, berth(ph, i, k % 3, 3), i);
                }
            let end = first;
            S.forEach((s, j) => {
                const mine = s.topics.length ? s.topics.reduce((a, x) => Math.max(a, x.doneAt ?? 1e9), 0) : 1e9,
                    dur = s.topics[0]?.atDur || 1,
                    l = L.at(-1),
                    leave = Math.max(end, l.t + l.d * 0.9);
                // written faster than it sails: it has left for the next island by then
                if (s.topics.length && end <= st.now && dur >= 1 && end > -900 && !(next && leave >= next.t))
                    go(leave, 4.2, berth(ph, i, j, S.length), i);
                end = Math.max(end, mine);
            });
        });
        for (const l of L)
            l.o = l.cut
                ? { P: [l.b, l.b], S: [0, 1e-4], len: 1e-4 }
                : l.old
                  ? { P: [l.a, l.b], S: [0, 1e-4 + hyp(l.b[0] - l.a[0], l.b[1] - l.a[1])], len: 1e-4 + hyp(l.b[0] - l.a[0], l.b[1] - l.a[1]) }
                  : l.j > 0
                    ? arc(l.j)
                    : route(l.a, l.b, l.pi < 0 ? [] : ph);
        // a way that would take it behind the edge of the screen or under a corner button is not sailed: its lantern goes out here and is lit there
        for (const l of L)
            if (!l.cut && !l.old && !still && l.pi >= 0 && !(l.j > 0)) {
                l.o.edge ??= l.o.P.some((p) => {
                    const [x, y] = scr(p);
                    return (
                        x < HX + 2 ||
                        x > w - HX - 2 ||
                        (y - SAIL < 58 && (x < EDGE[0] + HX || x > w - EDGE[1] - HX)) ||
                        names.list.some((o) =>
                            o.ways.some((b) => x + HX * 0.8 > b[0] && x - HX * 0.8 < b[2] && y + 4 > b[1] && y - SAIL + 4 < b[3]),
                        )
                    );
                });
                l.o.px ??= l.o.P.map(scr).reduce((s, p, i, A) => (i ? s + hyp(p[0] - A[i - 1][0], p[1] - A[i - 1][1]) : 0), 0);
                if (l.a.out || l.b.out || l.o.edge || l.o.px > l.d * 530) {
                    l.cut = true;
                    l.d = Math.min(l.d, 0.6);
                    l.o = { P: [l.b, l.b], S: [0, 1e-4], len: 1e-4 };
                }
            }
        let S = 0;
        for (const l of L) {
            l.s0 = S;
            S += l.o.len;
        }
        return L;
    }
    const going2 = (l, t) => (l.cut ? (t - l.t > l.d * 0.5 ? 1 : 0) : still ? (t - l.t > 0.2 ? 1 : 0) : ss(0.11, 1, (t - l.t) / l.d)),
        gone = (L, t) => {
            let d = 0;
            for (const l of L) {
                const k = going2(l, t);
                d = l.cut && k ? l.s0 + l.o.len : d + l.o.len * k;
            }
            return d;
        };
    const at2 = (L, d) => {
        if (!L.length) return from;
        for (const l of L) if (d <= l.s0 + l.o.len) return l.cut && d <= l.s0 ? l.a : along(l.o, d - l.s0);
        return L.at(-1).b;
    };
    function boatAt(L, t) {
        const d = gone(L, t),
            [x, z] = at2(L, d);
        let a = flip ? Math.PI + 0.3 : -0.3,
            rest = a,
            vis = 1;
        for (const l of L)
            if ((still || l.cut) && hyp(l.b[0] - l.a[0], l.b[1] - l.a[1]) > 0.05) {
                // its lantern goes out only for a way it does not sail, never where it stays
                const s = (t - l.t) / (still ? 0.4 : l.d);
                if (s > 0 && s < 1) vis = Math.min(vis, Math.abs(s * 2 - 1));
            }
        {
            const c = L.filter((l) => t >= l.t).at(-1);
            if (c && (c.a.out || c.b.out))
                vis = Math.min(vis, mix(c.a.out ? 0 : 1, c.b.out ? 0 : 1, clamp((t - c.t) / Math.min(c.d, 0.6), 0, 1)));
        }
        for (const l of L) {
            const s = (t - l.t) / l.d;
            if (s <= 0) continue;
            if (l.cut) {
                if (s > 0.5) a = rest;
                continue;
            }
            const m = clamp(d - l.s0, 0, l.o.len),
                p = along(l.o, m - 0.1),
                q = along(l.o, m + 0.1),
                far = ss(0.05, 0.3, l.o.len),
                dx = l.b[0] - l.a[0]; // it turns on the spot, then sails where it points; at its place it lies with its side to us
            if (Math.abs(dx) > 0.12) rest = dx > 0 ? -0.3 : Math.PI + 0.3;
            if (!still) a = turnTo(a, Math.atan2(p[1] - q[1], q[0] - p[0]), ss(0.06, 0.3, s) * far);
            a = turnTo(a, rest, still ? 1 : ss(0.74, 1.05, s));
        }
        const spd = still ? 0 : (d - gone(L, t - 0.04)) / 0.04;
        let to = flip ? -1 : 1;
        for (const l of L) {
            const s = (t - l.t) / l.d,
                dx = l.b[0] - l.a[0];
            if (!l.cut && s > 0 && Math.abs(dx) > 0.06) to = mix(to, dx > 0 ? 1 : -1, still ? 1 : ss(0.06, 0.28, s));
        }
        const up = Math.sin(a) < 0 ? -1 : 1,
            e = Math.atan2(Math.cos(a), Math.abs(Math.sin(a))),
            k = Math.tanh((e + 0.82 * to) / 0.08),
            lo = up < 0 ? 0.8 : 0.56,
            g = k * e - lo,
            e2 = k * (lo + (g + Math.sqrt(g * g + 0.012)) / 2); // it tacks: never straight away from us or at us, always so that one sees its side; it keeps the side of its leg through a small bend and goes through the wind quickly
        return {
            x,
            z,
            d,
            cut: L.reduce((m, l) => (l.cut && t - l.t > l.d * 0.5 ? l.s0 + l.o.len : m), 0),
            a: Math.atan2(up * Math.cos(e2), Math.sin(e2)),
            mv: ss(0.02, 0.3, spd),
            vis,
            dir: a,
        };
    }
    // ---- quads
    let buf = f32(36 * 64),
        nq = 0;
    const quad = (x0, y0, x1, y1, a, b, c, d, e, f) => {
        if ((nq + 1) * 36 > buf.length) {
            const o = buf;
            buf = f32(o.length * 2);
            buf.set(o);
        }
        let i = nq * 36;
        const B = buf,
            v = (X, Y, p, q) => {
                B[i++] = X;
                B[i++] = Y;
                B[i++] = p;
                B[i++] = q;
                B[i++] = e;
                B[i++] = f;
            };
        v(x0, y0, a, b);
        v(x1, y0, c, b);
        v(x0, y1, a, d);
        v(x0, y1, a, d);
        v(x1, y0, c, b);
        v(x1, y1, c, d);
        nq++;
    };
    function flush(mode, unit, keep) {
        if (!nq) return;
        use('quad');
        u('mode', mode);
        u('V', w, h);
        gl.uniform1i(gl.getUniformLocation(cur, 'A'), unit);
        gl.bindBuffer(gl.ARRAY_BUFFER, quads);
        gl.bufferData(gl.ARRAY_BUFFER, buf.subarray(0, nq * 36), gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 24, 0);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 24, 8);
        gl.enable(gl.BLEND);
        if (keep) gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, keep > 1 ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
        else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLES, 0, nq * 6);
        gl.disable(gl.BLEND);
        nq = 0;
    }
    const halo = (X, Y, r, a, core = 1) => quad(X - r, Y - r, X + r, Y + r, 0, 0, 1, 1, a, core);
    const view = () => {
        u('R', cw, ch);
        u('px', w / cw);
        u('Cm', cam0.X, cam0.Y, FL);
        u('E', ...cam0.E);
        u('Cs', cam0.ct, cam0.st);
    };
    // the still picture: only where something changed
    function paint(all, rest) {
        if (!all && dS && !dS.length) return;
        if (dS && most(dS, cw, ch)) dS = null;
        const R = all || !dS ? [[0, 0, cw, ch]] : dS;
        bind(0, hTex);
        bind(1, bT.T);
        to(stillT);
        use('base');
        view();
        u('YS', YS);
        u('rest', rest);
        for (const r of R) {
            scissor(r);
            screen();
        }
        const s2 = w / cw,
            L = [];
        for (const o of things) {
            const y = Hs(o[1], o[2]),
                green = isTree(o[0]),
                dry = green ? ss(0.01, 0.024, y) : ss(0.015, 0.06, y / YS);
            if (dry <= 0) continue;
            const [X, Y, k] = project(o[1], y, o[2]),
                s = o[3] * k * 1.5 * (green ? 0.4 + 0.6 * dry : 1);
            if (X + s < 0 || X - s > w || Y - s * 1.5 > h || Y + s < 0) continue;
            if (!R.some((r) => X + s > r[0] * s2 && X - s < r[2] * s2 && ch - (Y - s * 1.4) / s2 > r[1] && ch - (Y + s) / s2 < r[3]))
                continue;
            L.push([o, X, Y, s, green ? 1 : dry]);
        }
        L.sort((a, b) => a[0][2] - b[0][2] || a[0][1] - b[0][1]);
        const runs = [];
        for (const [o, X, Y, s, dry] of L) {
            const own = o[0] >= SITE,
                i = o[0] - SITE,
                [cx, cy, cz] = own ? [(i & 1) * SZ, (i >> 1) * SZ, SZ] : cells[o[0]],
                aw = own ? SZ * 2 : AW,
                ah = own ? SZ * 2 : AH,
                e = 0.75,
                S = s * o[5] * room(o, X, Y, (s * o[5]) / 1.5),
                u0 = (cx + e) / aw,
                u1 = (cx + cz - e) / aw,
                v0 = (cy + e) / ah,
                v1 = (cy + cz - e) / ah;
            if (runs.at(-1)?.[2] !== own) runs.push([nq, 0, own]);
            runs.at(-1)[1]++;
            quad(X - S / 2, Y + S * 0.22 - S, X + S / 2, Y + S * 0.22, o[6] ? u1 : u0, v1, o[6] ? u0 : u1, v0, o[4] * dry, 1);
        }
        const data = nq ? buf.slice(0, nq * 36) : null;
        nq = 0;
        for (const r of R) {
            scissor(r);
            for (const [a, n, own] of runs) {
                buf.set(data.subarray(a * 36, (a + n) * 36));
                nq = n;
                bind(5, own ? siteT.T : aT.T);
                flush(0, 5, 1);
            }
        }
        bind(5, aT.T);
        const lit = () => {
            for (const [o, X, Y, s] of L)
                if (o[7]) {
                    const big = o[0] < HOUSE,
                        z = s / 1.5;
                    halo(
                        X + (big ? 0 : 0.02 * z),
                        Y - z * (big ? LAMP[marks[o[0]]] * 0.8 : 0.1),
                        z * (big ? 0.55 : 0.74) * (0.7 + 0.3 * o[7]),
                        o[4] * clamp(o[7], 0, 1.35) * mix(0.62, 0.72, DK) * Math.min(1, 0.3 + 22 / z),
                        0.1,
                    );
                }
        };
        for (const r of R) {
            scissor(r);
            lit();
            flush(1, 5, 2);
        }
        scissor();
        dS = [];
    }
    let mark = '';

    const busy = (tree) => {
        let n = 0;
        for (const p of tree) for (const s of p.sections) n += s.topics.length;
        return n > 40;
    }; // a course of many small things: 20 changes a second are plenty
    function draw(state) {
        const now = state.t,
            st = { ...state, now };
        const lv = st.leave < 0 ? -1 : st.leave,
            going = lv >= 0 && !still,
            inn = st.open !== 'mid' && now < ENTER && !going && !still,
            through = inn || going,
            fine = through; // through: first into a texture, then the tide or the light
        // the still picture and the water each move on 30 times a second, by turns, so no frame carries both; a jump in time does both at once
        const rate = busy(st.tree) ? 20 : 30,
            tick = fine ? now : Math.floor(now * rate + 1e-4) / rate,
            wt = fine ? state.t : Math.floor(state.t * 30 + 0.5) / 30,
            hold = st.end && st.end !== 'complete' && !still ? st.endAge - 0.3 * (1 - Math.exp(-st.endAge / 0.3)) : 0,
            T = still ? 40 : state.t + 20 - hold,
            TW = still ? 40 : hold > 0 ? T : wt + 20,
            jump = Math.abs(now - (draw.last ?? -9)) > 0.05;
        draw.last = now;
        const back = inn && st.open === 'return',
            over = !!st.end && st.end !== 'complete',
            n0 = back ? Math.floor(now / 0.017) : 99,
            LY = layout(n0 < st.tree.length ? { ...st, tree: st.tree.map((p, i) => (i < n0 ? p : { ...p, sections: [] })) } : st, tick),
            { ph, rest, sk, ev, lay, works, cnt, cur: inWork, solo } = LY;
        let comp = st.end === 'complete' ? ss(still ? 0 : 0.1, still ? 0.4 : 1.2, st.endAge) : 0;
        label(st.tree, ph);
        const late = solo ? 1.15 : 0;
        if (solo) comp = ss(late, late + 0.9, st.endAge); // a tiny course first lets its topics land
        if (Math.abs(rest - (draw.rest || 0)) > 0.003) dS = null;
        draw.rest = rest;
        build(works);
        paint(false, rest);
        // the boat
        const stop = st.end && st.end !== 'complete' ? now - st.endAge : Infinity,
            L = n0 < 1 ? [] : legs(st, ph),
            tb = Math.min(now, Math.max(stop, L[0] ? L[0].t + L[0].d : 0)), // it stops with the run, but not on its way in: that starts beside the page's words
            b = boatAt(L, tb),
            calm = 1 - ss(0, 0.8, now - stop),
            bob = still ? 0 : 0.35 + 0.65 * calm,
            lan = 1 - 0.62 * rest;

        const here = inWork,
            hereAt = L.find((l) => l.pi === here)?.t ?? 0;
        const by = (0.01 * Math.sin(T * 1.25) - 0.006) * bob,
            roll = 0.055 * Math.sin(T * 0.93 + 1) * bob - 0.05 * b.mv,
            pit = 0.035 * Math.sin(T * 1.13) * bob;
        const dirX = Math.cos(b.a),
            dirZ = -Math.sin(b.a);
        // water
        const wk = TW + '|' + fine;
        if (wk !== mark || jump || still) {
            bind(1, stillT.T);
            bind(0, null);
            to(waterT);
            use('water');
            view();
            u('R', ww, wh);
            u('px', w / ww);
            u('t', TW);
            u('comp', comp);
            u('calm', 1 - 0.35 * rest);
            const f4 = (n, a) => u(n, ...a.map(([o, v]) => fr(o + v * TW)));
            f4('oA', [
                [0.1, 0.004],
                [0.2, 0.0062],
                [0.6, -0.0075],
                [0.3, 0.0054],
            ]);
            f4('oB', [
                [0.4, 0.01],
                [0.7, -0.0085],
                [0.2, -0.0046],
                [0.9, 0.006],
            ]);
            f4('oC', [
                [0.13, 0.00115],
                [0.4, 0.0007],
                [0.8, 0.0019],
                [0.5, -0.0006],
            ]);
            {
                const l = hyp(SUN[0], SUN[2] * 0.674);
                u('Fd', sx > 0 ? w : 0, field.y + field.h * (tall ? 0.06 : -0.02), -SUN[0] / l, (-SUN[2] * 0.674) / l);
                u('Fw', (tall ? 0.3 : 0.16) * w);
            } // the glints lie along the light, as the shadows do
            // its wake lasts as long as it sails: water older than a sailing boat would have left there is smooth again, so a boat that lies still has none after half a second
            {
                let mx = 0,
                    x0 = b.x,
                    x1 = b.x,
                    z0 = b.z,
                    z1 = b.z;
                const N = 9,
                    step = BS * 0.42,
                    ages = [],
                    ds = [];
                for (let i = 0; i < 30; i++) ds.push(gone(L, tb - 0.008 * i * i));
                for (let i = 0; i < N; i++) {
                    const d = b.d - i * step;
                    let k = 0;
                    while (k < 30 && ds[k] > d) k++;
                    ages.push(
                        k > 29 ? 99 : k ? mix(0.008 * (k - 1) * (k - 1), 0.008 * k * k, (ds[k - 1] - d) / (ds[k - 1] - ds[k] || 1)) : 0,
                    );
                    if (d < 0) ages[i] = 99;
                }
                for (let i = 0; i < N; i++) {
                    const p = at2(L, Math.max(b.cut, b.d - i * step)),
                        age = ages[i] + Math.max(0, now - tb),
                        am =
                            still || (i && b.d - i * step < b.cut)
                                ? 0
                                : Math.exp(-age / 1.5) *
                                  (1 - ss(0.5, 1.8, age - (i * step) / 0.9)) *
                                  ss(N - 1, 0, i) *
                                  (i ? 1 : ss(0, 0.5, b.mv)) *
                                  (age > 7 ? 0 : 1);
                    mx = Math.max(mx, am);
                    if (am > 0.01) {
                        x0 = Math.min(x0, p[0]);
                        x1 = Math.max(x1, p[0]);
                        z0 = Math.min(z0, p[1]);
                        z1 = Math.max(z1, p[1]);
                    }
                    const l = ((cur.wk ||= [])[i] ||= gl.getUniformLocation(cur, `wk[${i}]`));
                    gl.uniform4f(l, p[0], p[1], BS * (0.085 + 0.02 * i), am);
                }
                u('Wb', (x0 + x1) / 2, (z0 + z1) / 2, hyp(x1 - x0, z1 - z0) / 2 + BS * 1.1, mx);
            }
            u(
                'Bt',
                b.x,
                b.z,
                0,
                (still ? 1 : 0.93 + 0.07 * Math.sin(T * 1.7) * calm) *
                    lan *
                    b.vis *
                    mix(0.8, 1, DK) *
                    (inn ? 0.45 + 0.55 * ss(0.5, 1, now) : 1),
            );
            u('Bv', dirX, dirZ, b.mv, calm * (still ? 0 : 1));
            {
                const f = ph[inWork],
                    k =
                        f && !over && st.end !== 'complete'
                            ? ss(0.02, 0.3, now - hereAt) * (f.at > -900 ? ss(0.4, 1.2, (now - f.at) / f.pop) : 1)
                            : 0;
                if (f) {
                    u('Cu', f.x, f.z, f.rx * 1.42, f.rz * 1.5);
                    u('Cs2', Math.cos(f.axis), Math.sin(f.axis));
                }
                u('Ca', k * (still ? 0.8 : 0.88 + 0.06 * Math.sin(T * 1.05)));
            } // the shore of the island in work is lit
            screen();
            mark = wk;
        }
        // joined
        bind(1, stillT.T);
        bind(0, waterT.T);
        if (through) bind(6, null);
        to(through ? sceneT : null);
        use('join');
        u('R', cw, ch);
        u('px', w / cw);
        u('comp', comp);
        screen();
        // lights that live: the plot being written, a light going ashore
        const boatS = project(b.x, 0, b.z),
            la = b.a,
            ls = BS,
            lz = [b.x - 0.405 * ls * Math.cos(la), 0.385 * ls + by * ls, b.z + 0.405 * ls * Math.sin(la)],
            ln = project(...lz);
        // the lantern of a building site hangs on its post, and what it lights is the work: a pool of light that is seen from arm's length, and the lamp itself
        for (const o of lay) {
            if (o.a <= 0.004) continue;
            const y = Hs(o.x, o.z),
                dry = ss(0.015, 0.06, y / YS);
            if (dry <= 0) continue;
            const [X, Y, k] = project(o.x, y, o.z),
                z = o.s * k * Math.min(1, room([SITE], X, Y, o.s * k)),
                a = o.a * dry,
                x = X + (o.ox + (still ? 0 : 0.018 * Math.sin(T * 1.3) * calm)) * z,
                v = Y - o.oy * z,
                q = still ? 1 : 1 + (0.08 * Math.sin(T * 1.7) + 0.04 * Math.sin(T * 4.3)) * calm; // it hangs, so it swings a little
            halo(x, v + z * 0.1, Math.max(z * 1.35, env.phone ? 44 : 54), a * 0.4 * q, dark ? 0 : -1);
            halo(x, v, Math.max(z * 0.42, env.phone ? 13 : 16), a * 0.95 * q, 0.85);
        }
        // a house that has just been finished: its windows light the ground around it for a moment, large enough to be seen at arm's length
        for (const e of ev) {
            const v = ss(0.3, 0.62, e.age) * (1 - ss(0.8, 2.5, e.age)) * (1 - sk);
            if (v > 0.01) {
                const [X, Y, k] = project(e.x, Hs(e.x, e.z) + e.s * 0.12, e.z),
                    z = e.s * k;
                halo(
                    X,
                    Y,
                    Math.max(z * 1.7, env.phone ? 38 : 50) * (0.7 + 0.3 * ss(0.3, 0.9, e.age)),
                    v * (dark ? 0.58 : 0.75),
                    dark ? 0.3 : -1,
                );
            }
        }
        flush(1, 5);
        // names and counts lie on patches of calm water; the letters come last, above everything
        const here2 = (o) => {
            const p = st.tree[o.i];
            return ss(0, 1, (now - p.at - (still ? 0 : (0.45 + o.i * 0.1) * p.atDur)) / (still ? 0.4 : Math.min(0.45, p.atDur * 0.5)));
        };
        const patches = (m) => {
            for (const o of names.list) {
                const a = here2(o) * m * (dark ? 0.76 : 0.88);
                if (a <= 0.01) continue;
                const W = Math.round((o.box[2] - o.box[0]) / 2 + 34),
                    K = Math.round((o.box[3] - o.box[1]) / 2 + 17),
                    y = (o.box[1] + o.box[3]) / 2;
                quad(o.x - W, y - K, o.x + W, y + K, -W, -K, W, K, a, W * 2048 + K);
            }
            flush(4, 5);
        };
        if (!inn) patches(going ? 1 - ss(0, 0.12, lv) : 1);
        // the coasts that are still to come
        {
            const rd = (env.phone ? 1.35 : 1.55) * (env.dark ? 1 : 1.55);
            ph.forEach((f, i) => {
                const k = still ? ss(0, 0.4, now - f.at) : clamp((now - f.at - i * 0.12 * f.pop) / (f.pop * 1.5)),
                    a0 = k * (1 - ss(0.15, 0.7, f.up)) * (i === inWork && !over ? 1 - ss(0.0, 0.3, now - hereAt) : 1);
                if (a0 <= 0.01) return;
                const C = coast(f, env.phone ? 8 : 10),
                    nC = C.length,
                    r2 = rd;
                C.forEach(([X, Y], j) => {
                    const a = still ? k : ss(0, 0.3, k * 1.3 - j / nC);
                    if (a > 0.01) quad(X - r2, Y - r2, X + r2, Y + r2, 0, 0, 1, 1, Math.min(a, a0) * (env.dark ? 0.85 : 1), 0);
                });
            });
            flush(3, 5);
        }
        // the boat itself, only its own small square
        if (b.vis > 0.01) {
            const r = 0.62 * ls * boatS[2] * 1.15,
                q = cw / w,
                S = [
                    Math.floor((boatS[0] - r) * q),
                    Math.floor(ch - (boatS[1] + r * 0.5) * q),
                    Math.ceil((boatS[0] + r) * q),
                    Math.ceil(ch - (boatS[1] - r * 1.5) * q),
                ].map((v, i) => clamp(v, 0, i % 2 ? ch : cw));
            scissor(S);
            use('boat');
            view();
            u('Bo', b.x, by * ls, b.z, la);
            u('Bw', ls, roll, pit, lan * b.vis);
            u('hv', ss(0.04, 0.75, b.vis));
            {
                const s = clamp(Math.sin(b.a), -1, 1),
                    q = (s > 0 ? 0.37 * (Math.PI / 2 + Math.asin(s)) : 0.58 - 1.2 * ss(0, 0.72, -s)) * Math.tanh(Math.cos(b.a) / 0.07);
                /* coming towards us the boom lies on our side, or the sail would be seen from its edge */ u('Sl', Math.cos(q), Math.sin(q));
                let o = 0;
                for (const f of ph) if (f.up > 0 && b.z < f.z - f.rz * 0.25 && Math.abs(b.x - f.x) < f.rx * 1.6) o = 1;
                u('occ', o);
                bind(0, hTex);
                bind(1, stillT.T);
            } // the wind blows from us out to sea; the boom lies away from it, so the sail stands broad to us on either tack
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            screen();
            gl.disable(gl.BLEND);
            scissor();
            halo(ln[0], ln[1], 0.34 * ls * ln[2] * (still ? 1 : 0.97 + 0.05 * Math.sin(T * 1.7) * calm), lan * b.vis * mix(0.8, 0.95, DK));
            flush(1, 5);
        }
        const lines2 = cnt.map((c, i) => says(c, i === inWork, over));
        draw.landed = cnt.reduce((a, c) => a + c.n, 0);
        draw.places = () => ph.map((f, i) => ({ id: f.id, edge: coast(f, env.phone ? 8 : 10), name: names.list.find((o) => o.i === i) }));
        const words = (m) => {
            const L = names.list.map((o) => [o, here2(o) * m]).filter((v) => v[1] > 0),
                g = (v) => Math.round(v * dpr) / dpr;
            if (!L.length) return;
            names.write?.();
            // what each says below its name: always, or, where it is tight, only the phase in work; its sign goes over to the next one within a third of a second
            const turn = still ? 1 : ss(0, 0.3, now - hereAt),
                said = L.flatMap(([o, a]) =>
                    !o.lean
                        ? [[o, lines2[o.i], a]]
                        : o.i === inWork
                          ? [
                                [
                                    o,
                                    {
                                        row: 2,
                                        text: over ? say.stopped : cnt[o.i].N ? say.of(cnt[o.i].n, cnt[o.i].N) : lines2[o.i].text,
                                    },
                                    a * (over ? 1 : turn),
                                ],
                            ]
                          : o.i === inWork - 1 && turn < 1 && !over && cnt[o.i].n
                            ? [[o, { row: 2, text: say.of(cnt[o.i].n, cnt[o.i].N || cnt[o.i].n) }, a * (1 - turn)]]
                            : [],
                ),
                dim = (o) => {
                    const d = o.lean ? (dark ? 0.66 : 0.7) : dark ? 0.84 : 1;
                    return lines2[o.i].row === 1 ? d : o.i === inWork && !over ? mix(d, 1, turn) : 1;
                };
            signs.length = 0;
            for (const v of said) tell(...v, 1);
            if (signs.length) {
                use('quad');
                u('sign', ...SIGN[!over ? 0 : st.end === 'cancelled' ? 1 : 2]);
                u('glow', over || !dark ? 0 : 1);
                for (const [X, Y, W, K, a] of signs)
                    quad(
                        X - W - 14,
                        Y - K - 14,
                        X + W + 14,
                        Y + K + 14,
                        -W - 14,
                        -K - 14,
                        W + 14,
                        K + 14,
                        a,
                        Math.round(W * 10) * 2048 + Math.round(K * 10),
                    );
                flush(3, 5);
            }
            bind(7, names.T);
            for (const [o, a] of L)
                if (o.lines.length) {
                    const X = g(o.x - o.bw / 2),
                        Y = g(o.y - 3);
                    quad(X, Y, X + o.bw, Y + o.bh, 0, o.v / names.H, o.bw / names.W, (o.v + o.bh) / names.H, a * dim(o), 1);
                }
            flush(2, 7);
            for (const [, line, a] of said) if (a > 0.004) rowOf(line);
            bind(7, stripT);
            for (const v of said) tell(...v);
            for (const [o, a] of L)
                if (o.lean && lines2[o.i].tick) {
                    const t = rowOf({ row: 0, tick: true, text: '' }),
                        W = TICKW,
                        X = g(
                            o.beside
                                ? o.beside === 'left'
                                    ? o.x - o.tw / 2 - W
                                    : o.x + o.tw / 2 + CS * 0.32
                                : o.dir === 'rtl'
                                  ? o.x + o.w0 / 2 + CS * 0.32
                                  : o.x - o.w0 / 2 - W,
                        ),
                        Y = g(o.y + o.lh * 0.5 - rowH / 2);
                    written(t, X - 2, Y, a);
                }
            flush(2, 7);
        };
        if (!inn) words(going ? 1 - ss(0, 0.12, lv) : 1);
        if (still) {
            const a = (st.open === 'mid' ? 1 : ss(0, 0.4, now)) * (lv >= 0 ? 1 - ss(0, 0.4, lv) : 1);
            if (a < 1) {
                use('quad');
                gl.enable(gl.BLEND);
                gl.blendColor(0, 0, 0, a);
                gl.blendFunc(gl.ZERO, gl.CONSTANT_ALPHA);
                u('mode', 0);
                u('V', 1, 1);
                nq = 0;
                quad(0, 0, 1, 1, 0.5, 0.5, 0.5, 0.5, 0, 0);
                gl.bindBuffer(gl.ARRAY_BUFFER, quads);
                gl.bufferData(gl.ARRAY_BUFFER, buf.subarray(0, 36), gl.DYNAMIC_DRAW);
                gl.enableVertexAttribArray(0);
                gl.enableVertexAttribArray(1);
                gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 24, 0);
                gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 24, 8);
                gl.drawArrays(gl.TRIANGLES, 0, 6);
                gl.disable(gl.BLEND);
                nq = 0;
            }
        }
        if (going) {
            // the tide goes out: the same edge as the one it came in with, over the whole width, runs down off the page that stands ready behind it
            const x = clamp(lv / LEAVE),
                far = 60 + 0.05 * h;
            bind(6, sceneT.T);
            to(null);
            use('in');
            u('R', cw, ch);
            u('px', w / cw);
            u('O', w / 2, 2 * h, 1, 1);
            u('t', mix(0.97, 0.43, x)); // its clock runs back, so the water runs back too
            u('Bc', -999, -999, 1);
            u('Gv', 2 * w, 2 * h + far - (h + 2 * far) * (0.35 * x + 0.65 * x * x));
            u('Go', 1);
            u('Lp', mix(70, 26, DK)); // by night a wide lit lip is a pale ribbon across the page
            screen();
        }
        if (inn) {
            bind(6, sceneT.T);
            to(null);
            use('in');
            const o = env.origin,
                wo = ss(0.78, 1.0, now),
                i = now / 0.97,
                wide = w > h * 0.8,
                since = (from, to, bend) => Math.pow(Math.max(0, i - from) / (to - from), bend);
            u('R', cw, ch);
            u('px', w / cw);
            u('O', o.x, o.y, o.w / 2, o.h / 2);
            u('Go', 0);
            u('t', now);
            u('Rd', o.r);
            u('Lp', wide ? 70 : 48);
            u('Bc', boatS[0], boatS[1] - 0.3 * ls * boatS[2], 0.55 * ls * boatS[2]);
            {
                // How far it reaches to the left, the right, up and down. All sides at one speed would be one shape that gets larger;
                // it goes far past the sides, so the front is nearly level by the time it is at the upper corners.
                const head = h * (wide ? 0.03 + 0.1 * i : 0.02 + 0.05 * i) * ss(0, 0.12, i),
                    aside = (wide ? 3.2 : 7) * since(0.03, 0.76, 1.2),
                    along = wide ? 0 : o.w * 0.75 * ss(0, 0.1, i), // a button as wide as the page lets it out along its whole width
                    rise = o.y * 1.62 * since(0.1, 0.96, 1.4),
                    E = [head * 1.5 + along + o.x * aside, head * 1.5 + along + (w - o.x) * aside, head * 1.1 + rise, head + (h - o.y) * (wide ? 2.6 * since(0.02, 0.13, 0.7) : 1.4 * since(0.04, 0.4, 1.2)) + 2 * rise], // it falls out of the button first: with foam all round, it is a pond on the page
                    size = wide ? (E[0] + E[1] + E[2] + E[3]) / 4 : E[2] * 1.4;
                u('Ex', ...E.map((x) => Math.max(1, x)));
                // the waves of its edge: how small, how high, how far they have run
                u('Wv', Math.max(1, Math.pow((h * (wide ? 0.5 : 0.7)) / (size + 0.04 * h), 0.55)), h * Math.min(0.2, 0.05 + (0.35 * size) / h), h * 0.9 * i);
            }
            screen();
            if (wo > 0) {
                patches(wo);
                words(wo);
            }
        }
    }
    // every shader and every loop runs once now, unseen, so that nothing has to be made ready while the tide is coming in
    {
        const o = (id, i, x) => ({ id, i, title: 'x', at: -1000, atDur: 1, ...x }),
            tp = (n, d) => o('w0s0t' + n, n, { n, doneAt: d, doneDur: 1 }),
            tree = [0, 1, 2, 3, 4].map((i) =>
                o('w' + i, i, { at: 0.1, sections: i ? [] : [o('w0s0', 0, { topics: [tp(0, 0), tp(1, 2), tp(2, null)] })] }),
            ),
            a = tree[0].sections[0].topics[2],
            s = { tree, active: a, done: 2, end: null, endAge: -1, open: 'create', leave: -1 };
        for (const q of [
            { t: 0.5, tree: [] },
            { t: 0.8 },
            { t: 2.6 },
            { t: 3, end: 'complete', endAge: 0.6 },
            { t: 3, end: 'complete', endAge: 0.6, leave: 0.6 },
            { t: 0, tree: [] },
        ])
            draw({ ...s, ...q });
        mark = '';
        draw.last = -9;
        names.key = '';
        ways.clear();
        gardens.clear();
        sigs.clear();
        gl.finish();
    }
    return {
        draw,
        /** How many topics the islands show as written: what the page's line says too. */
        landed: () => draw.landed ?? 0,
        /** The phase whose island or name is at this place, or null over open water. */
        at(x, y) {
            let best = null,
                least = Infinity;
            for (const { id, edge, name: o } of draw.places?.() ?? []) {
                const xs = edge.map((v) => v[0]),
                    ys = edge.map((v) => v[1]),
                    cx = (Math.min(...xs) + Math.max(...xs)) / 2,
                    cy = (Math.min(...ys) + Math.max(...ys)) / 2,
                    d = hyp((x - cx) / (cx - Math.min(...xs) + 10), (y - cy) / (cy - Math.min(...ys) + 10)),
                    named = o?.lines.length && Math.abs(x - o.x) < o.bw / 2 + 6 && y > o.y - 6 && y < o.y + o.bh + 22;
                if (named) return id;
                if (d < 1 && d < least) {
                    best = id;
                    least = d;
                }
            }
            return best;
        },
        /** Gives the graphics memory back at once instead of when the page is swept. */
        dispose() {
            gl.getExtension('WEBGL_lose_context')?.loseContext();
        },
    };
}
