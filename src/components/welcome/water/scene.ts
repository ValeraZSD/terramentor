/**
 * The water of the first entry: it wells up out of the button that was
 * pressed, stands over the page with the app's mark and one line in it, and
 * gathers in the New course button, where it stays.
 *
 * This only draws. A frame is a function of the times it is given and of
 * nothing else; when what happens is decided in `entryWater.ts`, and the water
 * at rest in the button is kept going by `LivingWater.tsx`. One scene does
 * both: at the end its canvas moves into the button.
 */
import { FRAGMENT } from './shader';
import { clamp, ease } from './ease';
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
}
export interface Moment {
    /** Seconds since the press. */
    t: number;
    /** Seconds since the water was let go; -1 before. */
    gone: number;
    /** Seconds since the line may be read; -1 before. */
    said: number;
    from: Box;
    /** The pressed button is not in the accent, so the water comes from under it. */
    plain?: boolean;
    /** The button it runs into; without one it runs off over the lower edge. */
    home: Box | null;
}

type Four = [number, number, number, number];
/** A box in page heights, y up, x from the middle. */
interface Vessel { x: number; y: number; w: number; h: number; r: number }

/** What a frame tells the shader; the names are shader.ts's, the values here are the sea at rest over the page. */
const still = () => ({
    B: [0, 0], E: [1, 1, 1, 1] as Four, D: [0, 0], S: [0, 0, 0], P: [0, 1, 0], R: [0, 0], Z: [0, 0, 0, 0] as Four, V: 0,
    size: -1, neck: .06, film: 0, stand: 0, squeeze: 1, deep: 0, dim: 0, kept: 0, pu: 0, re: 0, gs: 1,
    fa: 0, ff: 0, fw: .056, li: .34, dp: 0, dw: 1, sink: 0, far: 1,
});

/** How high the falling sea stands, `i` of the way through the gathering, and when it has come down to a height. */
const level = (i: number) => 1.24 - 1.74 * pow(i, 1.55);
const downAt = (y: number) => pow((1.24 - y) / 1.74, 1 / 1.55);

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

    /** Whether a frame can be drawn now. Asks without waiting where the browser can say; false for good when it failed. */
    ready(): boolean {
        if (this.built) return !this.gl.isContextLost();
        const { gl, program } = this, async = gl.getExtension('KHR_parallel_shader_compile');
        if (async && !gl.getProgramParameter(program, async.COMPLETION_STATUS_KHR)) return false;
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
        const { gl, program, look } = this, { page, line } = look, none = new Uint8Array(4);
        this.asp = page.w / page.h;
        gl.useProgram(program);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        const { water, lace } = tiles();
        this.picture('W', 0, water, TILE, TILE); this.picture('L', 1, lace, TILE, TILE);
        if (line) {
            const set = words(line.text, { ...line, page: page.w, size: page.w < 700 ? 25 : 32 });
            this.words = { w: set.room / 2 / page.h, h: set.room / 2 / page.h * WORDS_H / WORDS_W, below: set.below / page.h };
            this.markSize = min(.1, this.asp * .2);
            this.picture('M', 2, mark(512, line.detailedMark), 512, 512); this.picture('T', 3, set.picture, WORDS_W, WORDS_H);
        } else { this.picture('M', 2, none, 2, 2); this.picture('T', 3, none, 2, 2); }
        this.colours(look.accent, look.dark);
        this.set('sz', this.markSize); this.set('up', .22);
        this.shape();
    }

    private shape() {
        this.set('cp', 1 / this.look.page.h); this.set('wd', clamp(1.9 - .9 * this.asp, 1, 1.7));
    }

    /** The window became taller or lower (a phone's address bar); the width is the same. */
    resize(h: number) {
        const { page } = this.look, k = page.h / h;
        this.look = { ...this.look, page: { w: page.w, h } }; this.asp = page.w / h;
        this.words = { w: this.words.w * k, h: this.words.h * k, below: this.words.below * k };
        this.shape();
    }

    /** The page changed its theme or its accent. */
    colours(accent: Rgb, dark: boolean) {
        this.gl.useProgram(this.program);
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

    private get wide() { return this.look.page.w / this.look.page.h > .8; }

    /** The two moments of a button in the falling sea, as parts of the gathering: its water begins to show; it is on its own. */
    private marks(b: Vessel): [number, number] {
        const foot = b.y - b.h;
        if (this.wide) return [downAt(b.y + b.h), downAt(foot) + .06];
        const first = downAt(foot - .6 * b.h);
        return [first, first + .15 + .21 * max(0, foot)];
    }

    /** Seconds from letting go until the button has its water, which is when its label may show. */
    landsAfter(home: Box): number { return this.marks(this.vessel(home))[1] * TIMES.gather; }

    /** It wells up in the button first, then runs, and is still running when it passes the corners. */
    private arrive(t: number, b: Vessel, plain: boolean) {
        const f = still(), { asp } = this;
        // how far it has to go from here; it runs on past an edge that is near
        const reach = [b.x + asp / 2, asp / 2 - b.x, b.y, 1 - b.y], big = max(...reach);
        f.E = reach.map((v) => max(v, big * .72)) as Four;
        const mean = (f.E[0] + f.E[1] + f.E[2] + f.E[3]) / 4, i = t / TIMES.enter, run = i * i * 1.22 / (i + .22);
        f.B = [b.x, b.y]; f.size = 1.5 * mean * min(run, 1.4); f.deep = 1.6 * ease(.75, 1.7, i); f.stand = .012 * ease(0, .1, t);
        // a button that is not in the accent does not turn into water: it wells up from under the finger
        if (plain) { f.stand = -1; f.size += .02 * ease(0, .12, t); }
        f.squeeze = 1 + 2.4 * pow(max(0, 1 - i), 2);
        f.fa = ease(0, .12, t) * (1 - ease(1, 1.5, i)); f.ff = f.fa * ease(.16, .55, i); f.li = .34 * ease(.55, 1.2, i); f.dp = 1 - ease(.55, 1.25, i);
        f.far = ease(.05, .9, f.size / mean);
        return f;
    }

    /** The pull: slow, then faster. On a tall page the whole sea draws together into the button. On a wide one it drains
     *  off below, and the button keeps what stood in it. What the button has kept rocks, and comes to rest. */
    private gather(x: number, b: Vessel) {
        const f = still(), { asp, wide } = this, j = x / TIMES.gather, i = min(1, j), top = b.y + b.h, foot = b.y - b.h;
        const [first, own] = this.marks(b), y = x - (wide ? own - .05 : own) * TIMES.gather, side = b.x > .2 ? -1 : 1;
        f.B = [b.x, b.y - .3]; f.R = [.16 * ease(0, .25, i) * (1 - .4 * i), .1 * ease(0, .3, i) * (1 - ease(.5, .9, i))];
        f.fa = ease(.05, .3, i) * (1 - ease(.92, 1.02, j)); f.ff = f.fa * (1 - .35 * ease(.6, .95, i));
        f.neck = .004 + .04 * ease(0, .3, i) * (1 - ease(own - .01, own + .03, i));
        if (wide) {
            f.P = [level(j), 1, 1]; f.kept = 1 - ease(own - .06, own + .08, j); f.re = ease(first - .1, first, j);
            f.stand = .004 * ease(0, .5, i) * (1 - ease(own, own + .25, j));
            f.film = .11 * ease(.12, .4, i) * (1 - ease(.8, .95, j));
            f.squeeze = 1 + 1.1 * ease(first - .1, .92, j); f.gs = 1 - .35 * f.kept;
        } else {
            const start = first - .14, span = own - start, k = max(0, (j - start) / span), k1 = min(1, k), past = min(.4, k - k1), smooth = k1 * k1 * (3 - 2 * k1);
            const high = level(start), speed = -1.74 * 1.55 * pow(start, .55) * span;
            const upper = k > 0 ? mix(high, top + .006, smooth) + speed * k1 * (1 - k1) * (1 - k1) - past : level(j), lower = mix(-.14, foot - .006, pow(k1, 1.25)) + past;
            f.P = [upper, 3, 1]; f.R = [f.R[0] * (1 - .94 * ease(.5, 1, k1)), f.R[1] * (1 - ease(.5, .95, k1))];
            f.Z = [lower, .16 * side * ease(0, .5, k1) * (1 - ease(.6, 1, k1)), .22 * ease(0, .3, k1) * (1 - .95 * ease(.55, 1, k1)),
                b.w * 1.02 + (asp * .5 + .5) * (1 - pow(max(0, (k1 - .35) / .65), 1.7))];
            f.pu = .95 * ease(.15, .75, k1); f.re = ease(own - .085, own + .005, j);
            f.stand = -.07 * (1 - ease(own - .07, own, j)) + .008 * ease(own - .03, own, j) * (1 - ease(own, own + .25, j));
            f.film = .11 * ease(.12, .4, i) * (1 - ease(own - .1, own + .1, j)) * (1 - ease(0, .04, y));
            f.squeeze = 1 + 1.1 * ease(.02, .95, i); f.gs = f.squeeze / 2.1;
        }
        f.deep = 1.6 * (1 - ease(.15, .92, i)); f.dim = .32 * ease(.1, .4, i) * (1 - ease(.72, .95, i));
        f.li = .34 + .1 * f.re - .24 * ease(0, .4, i) * (1 - f.re); f.dp = ease(.05, .5, i); f.dw = ease(.02, .45, i);
        f.D = [0, .42 * ease(.1, .9, i) + (wide ? .82 * (f.squeeze - 1) : 0)];
        const rock = ease(-.2, .06, y) * exp(-max(0, y) * 3.4);
        f.S = [b.h * .62 * rock * sin(y * 11.5 + .5), b.h * .22 * rock * sin(y * 19 + 1), b.h * .3 * ease(-.22, 0, y) * exp(-max(0, y) * 7)];
        // the mark and the words go down with it, but not as fast
        f.sink = (.35 * (.56 - b.y - f.D[1]) / f.squeeze + .35 * b.y + .65 * .56 - b.y) * f.squeeze + b.y + f.D[1] - .56;
        f.far = ease(.05, .9, 1.5 * (1 - pow(i, 1.7)));
        return f;
    }

    /** No button to go to: it runs off over the lower edge. */
    private leave(x: number, b: Vessel) {
        const f = still(), i = min(1, x / TIMES.leave), rock = ease(0, .2, i) * (1 - .6 * ease(.5, 1, i));
        f.V = .05 * ease(0, .15, i); f.deep = 1.6 * (1 - ease(.2, 1, i)); f.S = [.36 * rock * sin(1.2 + x * 2.1), .17 * rock * sin(x * 4.3), 0];
        f.B = [0, b.y]; f.E = [9, 9, 1, 1]; f.neck = .01; f.stand = 1.13 * (1 - pow(i, 2)) - .14 * i;
        f.fa = ease(0, .1, i); f.ff = f.fa; f.film = .1 * ease(.1, .4, i); f.li = .34 * (1 - ease(0, .5, i)); f.dp = ease(0, .55, i);
        return f;
    }

    draw({ t, gone, said, from, plain = false, home }: Moment) {
        const { page } = this.look, { w, h } = page, go = gone >= 0;
        const b = this.vessel(!go ? from : home ?? { x: -w, y: h * 1.12, w: 3 * w, h: h * .1, r: 0 });
        const f = !go ? this.arrive(t, b, plain) : home ? this.gather(gone, b) : this.leave(gone, b);
        const dw = max(said < 0 ? 1 : 1 - ease(0, .55, said), go ? f.dw : 0), set = this.set.bind(this);
        set('G', b.x, b.y, b.w, b.h); set('H', b.r, f.stand, f.squeeze); set('B', ...f.B); set('E', ...f.E); set('D', ...f.D);
        set('O', f.size, f.neck, f.film); set('S', ...f.S); set('P', ...f.P); set('R', ...f.R); set('Z', ...f.Z); set('V', f.V);
        set('deep', f.deep); set('kept', f.kept); set('pu', f.pu); set('gs', f.gs); set('re', f.re); set('sd', go ? 1 : .35);
        set('t', t); set('dn', .12 * t); set('lg', .88 - f.dim + .05 * sin(t * 1.3)); set('li', f.li); set('fa', f.fa); set('ff', f.ff);
        set('fw', go && !home ? .056 : .016 + .04 * f.far); set('wo', min(.16, (go ? .2 : .34) * max(f.size, 0)));
        set('dp', f.dp); set('dw', dw);
        set('uFade', ...[12, 8, 7].map((n) => exp(-pow(f.dp, 3) * n))); set('uFadeW', ...[10, 6, 5].map((n) => exp(-dw * dw * n)));
        const lean = .05 * sin(t * 1.4), up = go ? 0 : 1;
        set('Q', .008 * sin(t * 1.5), .06 + .008 * sin(t * 2.1) + f.sink - .25 * up * f.dp, sin(lean), cos(lean));
        set('X', 0, .56 - this.markSize - .06 - .012 / this.asp - this.words.below + f.sink + .004 * sin(t * 1.9 + 1) - .05 * up * dw, this.words.w, this.words.h);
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

    dispose() { this.canvas.remove(); this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}
