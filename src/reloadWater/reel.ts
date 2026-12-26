/**
 * Draws the water of a reload on one canvas, on the page's own thread or in a
 * worker (`film.ts` says which). What it shows is a function of the wall clock
 * and of what it was told, so two of them on two canvases show one picture.
 */
import { POUR } from '../components/welcome/water/pour';
import { Water, type Box, type Look, type Moment } from '../components/welcome/water/scene';
import { START, flowAt, type Pace } from './clock';

/** The slowest a frame may be drawn (60 a second leave 16 ms for everything). */
const FRAME_MS = 10;
const MOST_PIXELS = 1.6e6, MOST_SCALE = 1.5;
/** Frames in a row that came late before it draws fewer pixels, and the fewest. */
const LATE_FRAMES = 6, LATE_MS = 28, LEAST_SCALE = .45;
/** Seconds the water takes to darken behind words, and to clear again. */
export const WORDS = { in: .35, out: .25 };

/** Whether words are up, since which second of the film, and how dark it was then. */
export interface Said { on: boolean; t: number; was: number }
export const saidAt = (s: Said, t: number): number =>
    Math.min(1, Math.max(0, s.was + (s.on ? 1 / WORDS.in : -1 / WORDS.out) * Math.max(0, t - s.t)));

export interface Setup {
    look: Look;
    ratio: number;
    /** A film that is running already (the page before drew it): go on with it. */
    on?: { zero: number; from: Box; pace: Pace; said: Said; scale: number };
}
export type Order =
    | { go: Box; look: Look }
    | { pace: Pace }
    | { said: Said }
    | { size: { w: number; h: number } }
    | { leave: true };
export type News =
    /** It can be drawn fast enough, with this many pixels for each css px; or it cannot. */
    | { able: number }
    /** A first frame is up; the film's second 0 was at this time. */
    | { drawn: number }
    | { scale: number }
    | { leaving: true }
    | { gone: true }
    | { lost: string };

const { min, sqrt } = Math;
const most = (ratio: number, { w, h }: { w: number; h: number }) => min(ratio, MOST_SCALE, sqrt(MOST_PIXELS / (w * h)));
/** A frame's time, on the clock every page and worker shares. */
export const clock = (stamp = performance.now()): number => performance.timeOrigin + stamp;

export class Reel {
    private water: Water;
    private look: Look;
    private scale = 1;
    private from: Box | null = null;
    private zero = 0;
    private pace: Pace = START;
    private said: Said = { on: false, t: 0, was: 0 };
    private wantsToLeave = false;
    private leftAt = -1;
    private late = 0;
    private last = 0;
    private frame = 0;
    private timer = 0;
    private over = false;

    constructor(canvas: HTMLCanvasElement | OffscreenCanvas, private setup: Setup, private tell: (news: News) => void) {
        // An OffscreenCanvas has all the scene asks of a canvas.
        const water = Water.in(canvas as HTMLCanvasElement, setup.look);
        if (!water) throw new Error('no WebGL');
        this.water = water;
        this.look = setup.look;
        const { on } = setup;
        if (!on) { this.warm(0); return; }
        this.zero = on.zero; this.from = on.from; this.pace = on.pace; this.said = on.said; this.scale = on.scale;
    }

    /** Make the first picture now, holding everything until it is there. */
    now(): boolean {
        if (!this.water.ready(true)) return false;
        this.fill();
        this.draw(clock());
        return true;
    }
    /** Go on from there, a frame at a time. */
    run() {
        let told = false;
        const next = (stamp: number) => {
            if (this.over) return;
            this.frame = requestAnimationFrame(next);
            if (!told) {
                if (!this.water.ready()) return;
                this.fill();
                if (!this.zero) this.zero = clock(stamp);
            }
            if (!this.step(clock(stamp))) return;
            if (!told) { told = true; this.tell({ drawn: this.zero }); }
        };
        this.frame = requestAnimationFrame(next);
    }

    hear(order: Order) {
        if ('go' in order) {
            const { page, accent, dark } = this.look = order.look;
            this.water.colours(accent, dark);
            this.scale = min(this.scale, most(this.setup.ratio, page));
            this.from = order.go;
            this.run();
        } else if ('pace' in order) this.pace = order.pace;
        else if ('said' in order) this.said = order.said;
        else if ('size' in order) {
            const { w, h } = order.size;
            this.look = { ...this.look, page: { w, h } };
            this.scale = min(this.scale, most(this.setup.ratio, this.look.page));
            if (this.water.ready()) this.fill();
        } else this.wantsToLeave = true;
    }

    end() {
        if (this.over) return;
        this.over = true;
        cancelAnimationFrame(this.frame);
        clearTimeout(this.timer);
        this.water.dispose();
    }

    private fill() {
        const { page } = this.look;
        this.water.resize(page.h, page.w);
        this.water.place({ x: 0, y: 0, ...page }, this.scale);
    }

    private moment(t: number): Moment {
        const said = saidAt(this.said, t);
        return { t, flow: flowAt(this.pace, t), gone: this.leftAt < 0 ? -1 : t - this.leftAt, said: said > 0 ? .55 * said : -1, from: this.from!, home: null };
    }
    private draw(at: number) { this.water.draw(this.moment(Math.max(0, (at - this.zero) / 1000))); }

    /** One frame; false once there are no more. */
    private step(at: number): boolean {
        if (!this.water.ready()) { this.over = true; this.tell({ lost: 'the graphics were taken away' }); return false; }
        const t = Math.max(0, (at - this.zero) / 1000);
        if (this.wantsToLeave && this.leftAt < 0) { this.leftAt = t; this.tell({ leaving: true }); }
        if (this.leftAt >= 0 && t - this.leftAt >= POUR.leave) { this.over = true; cancelAnimationFrame(this.frame); this.tell({ gone: true }); return false; }
        this.slower(at);
        this.water.draw(this.moment(t));
        return true;
    }

    /** Late frames in a row: fewer pixels, never while the page shows beside the water's edge. */
    private slower(at: number) {
        const took = at - this.last;
        this.last = at;
        this.late = took > LATE_MS && took < 400 ? this.late + 1 : 0;
        if (this.late < LATE_FRAMES || this.leftAt >= 0 || this.scale <= LEAST_SCALE) return;
        this.late = 0;
        this.scale = Math.max(LEAST_SCALE, this.scale * .75);
        this.fill();
        this.tell({ scale: this.scale });
    }

    /** Before a press: made, and measured on the picture it will draw. A
     *  graphics card too slow for the whole page draws fewer pixels, or none. */
    private warm(tries: number) {
        this.timer = setTimeout(() => {
            if (this.over) return;
            // a shader this graphics card never gets ready
            if (tries > 200) { this.tell({ lost: 'the shader is not ready' }); return; }
            if (!this.water.ready()) { this.warm(tries + 1); return; }
            const { page } = this.look, full = most(this.setup.ratio, page);
            // the dearest picture there is: the page is covered, and the tongues are still drawn
            const over: Moment = { t: .7, gone: -1, said: .5, from: { x: page.w / 2, y: page.h / 8, w: 90, h: 40, r: 8 }, home: null };
            for (const scale of [full, full * .6]) {
                this.scale = scale;
                this.fill();
                if (this.water.cost(over) > FRAME_MS) continue;
                this.tell({ able: scale });
                return;
            }
            this.tell({ lost: 'too slow' });
        }, tries ? 60 : 0) as unknown as number;
    }
}
