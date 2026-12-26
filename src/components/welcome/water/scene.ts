/**
 * The water of the first entry: it wells up out of the button that was
 * pressed, stands over the page with the app's mark and one line in it, and
 * gathers in the New course button, where it stays.
 *
 * This only draws. A frame is a function of the times it is given and of
 * nothing else; when what happens is decided in `entryWater.ts`, and the water
 * at rest in the button is kept going by `LivingWater.tsx`. One scene does
 * both: at the end its canvas moves into the button. The way into the button
 * is in `landing.ts`. A page that reloads is covered by the same water
 * (`src/reloadWater`), whose way in and out is in `pour.ts`.
 */
import { FRAGMENT } from './shader';
import { clamp, ease } from './ease';
import { LABEL, OWN, rock, shape, still, type Vessel } from './landing';
import { pourIn, pourOut } from './pour';
import { TILE, WORDS_H, WORDS_W, mark, palette, tiles, toLinear, words, type Rgb } from './textures';

const { cos, exp, max, min, pow, sin } = Math;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

/** Seconds: over the page; until the line may come; to read it; into the button; off the page without one. */
export const TIMES = { enter: .82, rise: .12, read: 1.55, gather: 1.8, leave: 1.6 };

/** A box of the page in css px; `r`: the radius of its corners. */
export interface Box { x: number; y: number; w: number; h: number; r: number }
export interface Look {
    page: { w: number; h: number };
    dark: boolean;
    /** The colour of the button, 0 to 1. */
    accent: Rgb;
    /** The line in the water and how it is set; without it only the water in a button is drawn. */
    line?: { text: string; font: string; lang: string; rtl: boolean; detailedMark: boolean };
    /** The water a reload is done behind (pour.ts): the mark in it, and dark room for words the page lays over it. */
    pours?: { detailedMark: boolean };
}
export interface Moment {
    /** Seconds since the press. */
    t: number;
    /** The time the water itself is at, where that is not `t`: how far it has drifted. */
    flow?: number;
    /** Seconds since the water was let go; -1 before. */
    gone: number;
    /** Seconds since the line may be read; -1 before. */
    said: number;
    from: Box;
    /** The button it runs into; without one it runs off over the lower edge. */
    home: Box | null;
}

export class Water {
    private at: Record<string, WebGLUniformLocation | null> = {};
    private built = false;
    private words = { w: 0, h: 0, below: 0 };
    private markSize = 1;
    private asp = 1;

    private constructor(readonly canvas: HTMLCanvasElement, private gl: WebGLRenderingContext, private program: WebGLProgram, private look: Look) { }

    /** Null where the browser cannot draw it. The shader is still being made when this returns: ask `ready`. */
    static in(canvas: HTMLCanvasElement, look: Look): Water | null {
        const gl = canvas.getContext('webgl', { antialias: false, depth: false });
        const program = gl?.createProgram();
        if (!gl || !program) return null;
        // the first call asks the browser to compile beside the page, not in it
        gl.getExtension('KHR_parallel_shader_compile');
        for (const [kind, source] of [[gl.VERTEX_SHADER, 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}'], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
            const shader = gl.createShader(kind);
            if (!shader) return null;
            gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
        }
        gl.linkProgram(program);
        return new Water(canvas, gl, program, look);
    }

    /** Whether a frame can be drawn now. Asks without waiting where the browser can say; false for good when it failed.
     *  `wait`: hold everything until it is made, for a picture that has to be there now. */
    ready(wait = false): boolean {
        if (this.built) return !this.gl.isContextLost();
        const { gl, program } = this, async = gl.getExtension('KHR_parallel_shader_compile');
        if (async && !wait && !gl.getProgramParameter(program, async.COMPLETION_STATUS_KHR)) return false;
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
        this.build();
        this.built = true;
        return true;
    }

    private set(name: string, ...v: number[]) {
        const { gl, at } = this;
        const where = name in at ? at[name] : (at[name] = gl.getUniformLocation(this.program, name));
        if (v.length === 1) gl.uniform1f(where, v[0]); else if (v.length === 2) gl.uniform2f(where, v[0], v[1]);
        else if (v.length === 3) gl.uniform3f(where, v[0], v[1], v[2]); else gl.uniform4f(where, v[0], v[1], v[2], v[3]);
    }

    private picture(name: string, unit: number, data: Uint8Array, w: number, h: number) {
        const { gl } = this, kind = gl.TEXTURE_2D, format = data.length > w * h ? gl.RGBA : gl.LUMINANCE;
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(kind, gl.createTexture());
        gl.uniform1i(gl.getUniformLocation(this.program, name), unit);
        gl.texImage2D(kind, 0, format, w, h, 0, format, gl.UNSIGNED_BYTE, data);
        gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        if (unit < 2) return;
        // the mark and the words come up out of the deep, blurred: they need their smaller copies, and do not repeat
        gl.generateMipmap(kind);
        gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(kind, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(kind, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }

    private build() {
        const { gl, program, look } = this, { line, pours } = look, none = new Uint8Array(4);
        gl.useProgram(program);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        const { water, lace } = tiles();
        this.picture('W', 0, water, TILE, TILE); this.picture('L', 1, lace, TILE, TILE);
        const { page } = look, detailed = (line ?? pours)?.detailedMark;
        this.picture('M', 2, detailed === undefined ? none : mark(512, detailed), detailed === undefined ? 2 : 512, detailed === undefined ? 2 : 512);
        if (line) {
            const set = words(line.text, { ...line, page: page.w, size: page.w < 340 ? 23 : page.w < 700 ? 25 : 32 });
            this.words = { w: set.room / 2 / page.h, h: set.room / 2 / page.h * WORDS_H / WORDS_W, below: set.below / page.h };
            this.picture('T', 3, set.picture, WORDS_W, WORDS_H);
        } else this.picture('T', 3, none, 2, 2);
        this.colours(look.accent, look.dark);
        this.set('up', .22);
        this.shape();
    }

    private shape() {
        const { page, pours } = this.look;
        this.asp = page.w / page.h; this.markSize = min(.1, this.asp * .2);
        // the page's own words lie there: one line, two at the most
        if (pours) this.words = { w: min(page.w * .86, 620) / 2 / page.h, h: 64 / page.h, below: 0 };
        this.set('sz', this.markSize); this.set('cp', 1 / page.h); this.set('wd', clamp(1.9 - .9 * this.asp, 1, 1.7));
    }

    /** The window became taller or lower (a phone's address bar). With words in it the width is the same. */
    resize(h: number, w = this.look.page.w) {
        const { page } = this.look, k = page.h / h;
        this.look = { ...this.look, page: { w, h } };
        this.words = { w: this.words.w * k, h: this.words.h * k, below: this.words.below * k };
        this.shape();
    }

    /** The page changed its theme or its accent. */
    colours(accent: Rgb, dark: boolean) {
        this.gl.useProgram(this.program); this.look = { ...this.look, accent, dark };
        palette(accent, dark).forEach((c, i) => this.set('c' + ['Deep', 'Mid', 'Dark', 'Sky', 'Sun', 'Glow', 'Mark'][i], ...c));
        this.set('cBtn', ...toLinear(accent)); this.set('lt', dark ? 0 : 1);
    }

    /** Which piece of the page the canvas shows, and how many of its pixels make one css px. */
    place(box: { x: number; y: number; w: number; h: number }, scale: number) {
        const { canvas, gl, look: { page } } = this, w = max(1, Math.round(box.w * scale)), h = max(1, Math.round(box.h * scale)), k = w / box.w;
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        gl.viewport(0, 0, w, h);
        this.set('C', (box.x - page.w / 2) * k, (page.h - box.y - box.h) * k, page.h * k); this.set('px', 1 / (page.h * k));
    }

    private vessel({ x, y, w, h, r }: Box): Vessel {
        const { page } = this.look;
        return { x: (x + w / 2 - page.w / 2) / page.h, y: 1 - (y + h / 2) / page.h, w: w / 2 / page.h, h: h / 2 / page.h, r: r / page.h };
    }

    /** On a wide page the button is small, and the body that wells out of it stands alone for longer. */
    private get wide() { return this.asp > .8; }

    /** Seconds from letting go until the button has its water, which is when its label may show. */
    landsAfter(): number { return LABEL * TIMES.gather; }

    /** It breaks out of the button, uneven and foaming from the first moment, then runs, and is still running when it passes the corners. */
    private arrive(t: number, b: Vessel) {
        const f = still(), { asp } = this;
        // how far it has to go from here; it runs on past an edge that is near
        const reach = [b.x + asp / 2, asp / 2 - b.x, b.y, 1 - b.y], big = max(...reach);
        f.E = reach.map((v) => max(v, big * .72)) as typeof f.E;
        const mean = (f.E[0] + f.E[1] + f.E[2] + f.E[3]) / 4, i = t / TIMES.enter, run = i * i * 1.22 / (i + .22), { wide } = this;
        // the page under it changes at i = 1: between a phone and a wide page its corners are further away, and high waves would still leave one bare
        const calm = mix(.2, .62, ease(.47, .72, asp));
        f.sd = .35; f.wo = wide ? mix(.46, .34, ease(.1, .45, i)) : mix(.46, .32, ease(.1, .7, i)) * (1 - calm * ease(.5, .8, i));
        f.B = [b.x, b.y]; f.size = 1.5 * mean * min(run, 1.4) + .03 * ease(0, .1, t); f.deep = 1.6 * ease(.75, 1.7, i); f.stand = -1;
        // short waves in its edge, small as it is at first, that run up with it, and foam on its upper side.
        // on a wide page it soon runs to every side, and foams on all of them: there short waves would stand out of it like thumbs
        f.K = [0, .7 * (wide ? 1 - ease(.12, .45, i) : 1), 1 - .8 * i, max(1, pow((wide ? .6 : .85) / (f.size + .04), .55))];
        f.squeeze = 1 + 2.4 * pow(max(0, 1 - i), 2);
        f.fa = ease(0, .05, t) * (1 - ease(1, 1.5, i)); f.ff = f.fa * (1 + 1.4 * (1 - ease(.1, .6, i))); f.li = .34 * ease(.55, 1.2, i); f.dp = 1 - ease(.55, 1.25, i);
        f.far = ease(.05, .9, f.size / mean);
        return f;
    }

    /** Slow, then faster, into the button. There it rocks, and comes to rest. */
    private gather(x: number, b: Vessel) {
        const f = still(), j = x / TIMES.gather, i = min(1, j), y = x - OWN * TIMES.gather;
        f.fa = ease(.05, .3, i) * (1 - ease(.92, 1.02, j)); f.ff = f.fa * (1 - .35 * ease(.6, .95, i));
        f.neck = .004 + .04 * ease(0, .3, i) * (1 - ease(OWN - .01, OWN + .03, i));
        f.deep = 1.6 * (1 - ease(.15, .92, i)); f.dim = .32 * ease(.1, .4, i) * (1 - ease(.72, .95, i));
        f.dp = ease(.05, .5, i); f.dw = ease(.02, .45, i); f.D = [0, .42 * ease(.1, .9, i)];
        shape(f, b, j, this.asp);
        f.li = .34 + .1 * f.re - .24 * ease(0, .4, i) * (1 - f.re);
        const high = rock(y) * exp(-max(0, y) * 3.4);
        f.S = [b.h * .62 * high * sin(y * 11.5 + .5), b.h * .22 * high * sin(y * 19 + 1)];
        // the mark and the words go down with it, but not as fast
        f.sink = (.35 * (.56 - b.y - f.D[1]) / f.squeeze + .35 * b.y + .65 * .56 - b.y) * f.squeeze + b.y + f.D[1] - .56;
        f.far = ease(.05, .9, 1.5 * (1 - pow(i, 1.7)));
        return f;
    }

    /** No button to go to: it runs off over the lower edge. */
    private leave(x: number, b: Vessel) {
        const f = still(), i = min(1, x / TIMES.leave), rock = ease(0, .2, i) * (1 - .6 * ease(.5, 1, i));
        f.V = .05 * ease(0, .15, i); f.deep = 1.6 * (1 - ease(.2, 1, i)); f.S = [.36 * rock * sin(1.2 + x * 2.1), .17 * rock * sin(x * 4.3)];
        f.B = [0, b.y]; f.E = [9, 9, 1, 1]; f.neck = .01; f.stand = 1.13 * (1 - pow(i, 2)) - .14 * i;
        f.fa = ease(0, .1, i); f.ff = f.fa; f.film = .1 * ease(.1, .4, i); f.li = .34 * (1 - ease(0, .5, i)); f.dp = ease(0, .55, i);
        return f;
    }

    draw({ t, flow = t, gone, said, from, home }: Moment) {
        const { page, pours, dark } = this.look, { w, h } = page, go = gone >= 0;
        const b = this.vessel(!go ? from : home ?? { x: -w, y: h * 1.12, w: 3 * w, h: h * .1, r: 0 });
        const f = pours ? (go ? pourOut(gone, !dark) : pourIn(t, b, this.asp)) : !go ? this.arrive(t, b) : home ? this.gather(gone, b) : this.leave(gone, b);
        const dw = max(said < 0 ? 1 : 1 - ease(0, .55, said), go && !pours ? f.dw : 0), set = this.set.bind(this);
        set('G', b.x, b.y, b.w, b.h); set('H', b.r, f.stand, f.squeeze); set('B', ...f.B); set('E', ...f.E); set('D', ...f.D);
        set('O', f.size, f.neck, f.film); set('S', ...f.S); set('K', ...f.K); f.J.forEach((v, n) => set(`J[${n}]`, ...v)); set('V', f.V);
        set('deep', f.deep); set('pu', f.pu); set('gs', f.gs); set('re', f.re); set('sd', f.sd); set('sk', .3 * f.sd * f.shade * (dark ? 1 : .2));
        set('t', flow); set('dn', .12 * flow); set('lg', .88 - f.dim + .05 * sin(flow * 1.3)); set('li', f.li); set('fa', f.fa); set('ff', f.ff);
        set('fw', go && !home ? .056 : .016 + .04 * f.far); set('wo', min(go || (this.wide && !pours) ? .16 : .24, f.wo * max(f.size, 0)));
        set('dp', f.dp); set('dw', dw);
        set('uFade', ...[12, 8, 7].map((n) => exp(-pow(f.dp, 3) * n))); set('uFadeW', ...[10, 6, 5].map((n) => exp(-dw * dw * n)));
        const lean = .05 * sin(flow * 1.4), up = go ? 0 : 1;
        set('Q', .008 * sin(flow * 1.5), .06 + .008 * sin(flow * 2.1) + f.sink - .25 * up * f.dp, sin(lean), cos(lean));
        set('X', 0, .56 - this.markSize - .06 - .012 / this.asp - this.words.below + f.sink + .004 * sin(flow * 1.9 + 1) - .05 * up * dw, this.words.w, this.words.h);
        this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
    }

    /** Milliseconds one frame takes, waited for. */
    cost(frame: Moment): number {
        const { gl } = this, one = new Uint8Array(4), wait = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
        this.draw(frame); wait();
        const began = performance.now();
        this.draw(frame); wait();
        return performance.now() - began;
    }

    /** A worker's canvas (src/reloadWater) is not on a page to be taken off. */
    dispose() { this.canvas.remove?.(); this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}
