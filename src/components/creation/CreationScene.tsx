/**
 * The islands on the creation screen: owns the canvas, its size, its frames
 * and its graphics memory. What is drawn is `sceneState.ts`, how is
 * `islands/islandsScene.js`.
 *
 * The scene is made for one size, one theme and one text size. When any of them
 * changes it is made again where it stands, without arriving a second time, and
 * comes in through the picture it replaces. A
 * browser that takes the graphics away gets one new try, and another each time a
 * picture has stood for a while (a phone takes them from every app it puts
 * aside); after that, and where there is no WebGL, `onNone` asks the screen for its plain list.
 */
import { type RefObject, useEffect, useRef, useState } from 'react';
import { cx } from '../ui/vocabulary';
import { createIslands, ENTER_S, type Islands, type IslandsEnv, islandsReady, LEAVE_S, prepareIslands } from './islands/islandsScene.js';
import { type SceneMemory, sceneAt } from './sceneState';

/** At most this many pixels: a 4K window is drawn a little softer, not slower. */
const MOST_PIXELS = 2.2e6;
/** A scene made again for another layout comes in through the one it replaces. */
const SWAP_MS = 320;
/** Width and height together changed by more than this part: another shape. */
const MISFIT = 0.15;
/** A browser that has not made the programs by then is asked for them anyway. */
const WAIT_MS = 6000;
/** After this long without a change a still picture is not drawn again. */
const REST_MS = 1500;
/** A picture that stood this long before the browser took it earns a new try. */
const STOOD_MS = 10_000;

type Ready = { canvas: HTMLCanvasElement; gl: WebGLRenderingContext };
interface Drawn { canvas: HTMLCanvasElement; scene: Islands }
const drop = (old: Drawn) => { old.scene.dispose(); old.canvas.remove(); };
let ready: Ready | null = null;
let dropTimer: number | undefined;

function newCanvas(): Ready | null {
    const canvas = document.createElement('canvas');
    try {
        const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
        return gl ? { canvas, gl } : null;
    } catch {
        return null;
    }
}

/**
 * Has the graphics programs made while the New course form is open, beside the
 * page, so that Create finds them there. Returns the way to give them back when
 * the form closes; a scene opened just after still takes them.
 */
export function prepareScene(): () => void {
    window.clearTimeout(dropTimer);
    if (!ready) {
        ready = newCanvas();
        if (ready) prepareIslands(ready.gl);
    }
    return dropSoon;
}

const giveBack = ({ gl }: Ready) => gl.getExtension('WEBGL_lose_context')?.loseContext();

function dropSoon() {
    window.clearTimeout(dropTimer);
    dropTimer = window.setTimeout(() => {
        if (ready) giveBack(ready);
        ready = null;
    }, 1500);
}

/** Taken and not drawn in: the next scene may take it, or it is given back. */
function keepCanvas(got: Ready) {
    if (ready) giveBack(got); else ready = got;
    dropSoon();
}

function takeCanvas(): Ready | null {
    window.clearTimeout(dropTimer);
    const kept = ready;
    ready = null;
    return kept && !kept.gl.isContextLost() ? kept : newCanvas();
}

export interface SceneFrame {
    /** Topics the islands show as written. */
    landed: number;
    /** The page may say the course is ready: its last topics have landed. */
    said: boolean;
    /** The first picture is drawn. */
    begun: boolean;
    /** The sea has come in over the page under it. */
    covers: boolean;
}

export default function CreationScene({ memory, openedAt, look, envKey, width, height, late, resumed, replaces, leaving, onPhase, onDrawn, onFrame, onLeft, onNone, onNoRoom }: {
    memory: RefObject<SceneMemory | null>;
    /** `performance.now()` at the scene's second 0; moved to its first frame. */
    openedAt: RefObject<number>;
    /** Measures the page as it is now: everything the scene has to know of it. */
    look: () => Omit<IslandsEnv, 'gl' | 'dpr'> | null;
    /** Changes whenever `look` would answer differently: size, theme, language. */
    envKey: string;
    /** The room there is now; 0 while it is not measured. */
    width: number;
    height: number;
    /** The page went on without the picture: it fades in, the sea already there. */
    late: boolean;
    /** The plain list stood here before: the picture takes up where the run is. */
    resumed: boolean;
    /** Another picture still stands over this one, and its going is this one's entrance. */
    replaces: boolean;
    leaving: boolean;
    /** An island was pressed: a way in for the pointer, the Outline button is the one for everyone. */
    onPhase: (id: string) => void;
    /** A picture for the page as it is now stands there. */
    onDrawn: () => void;
    onFrame: (frame: SceneFrame) => void;
    onLeft: () => void;
    onNone: () => void;
    /** The page as it is now has no room for a picture, or not for this many islands. */
    onNoRoom: () => void;
}) {
    const host = useRef<HTMLDivElement>(null);
    const live = useRef({ look, late, replaces, onPhase, onDrawn, onFrame, onLeft, onNone, onNoRoom });
    live.current = { look, late, replaces, onPhase, onDrawn, onFrame, onLeft, onNone, onNoRoom };
    const leaveAt = useRef<number | null>(null);
    const made = useRef(resumed ? 1 : 0);
    const lost = useRef(0);
    /** Pictures of an earlier layout, held until the next one is drawn. */
    const standing = useRef<Drawn[]>([]);
    /** Where the boat was in the last picture: it sails on from there in the next. */
    const boat = useRef<ReturnType<Islands['boat']>>(null);
    const sized = width > 0 && height > 0;
    /** The size the picture was made for. In a window of another shape (a phone
     *  turned) its names would lie across the page's words: it is only colours,
     *  out of focus, until the next one is there. */
    const [madeFor, setMadeFor] = useState<[number, number] | null>(null);
    const misfit = !!madeFor && sized && Math.abs(width / madeFor[0] - 1) + Math.abs(height / madeFor[1] - 1) > MISFIT;
    const misfits = useRef(misfit);
    misfits.current = misfit;
    if (leaving && leaveAt.current === null) leaveAt.current = performance.now();
    if (!leaving) leaveAt.current = null;

    useEffect(() => {
        const at = host.current;
        if (!at || !sized) return;
        let frame = 0;
        let scene: Islands | null = null;
        let canvas: HTMLCanvasElement | null = null;
        /** Taken, and nothing drawn in it yet. */
        let empty: Ready | null = null;

        const start = () => {
            const got = empty = takeCanvas();
            if (!got) { live.current.onNone(); return; }
            prepareIslands(got.gl);
            // Where the browser has never met the programs, making them takes a
            // second or more. The page is not held up for it.
            const from = performance.now();
            const wait = () => {
                if (islandsReady(got.gl) || performance.now() - from > WAIT_MS) begin(got);
                else frame = requestAnimationFrame(wait);
            };
            frame = requestAnimationFrame(wait);
        };
        const begin = (got: Ready) => {
            if (got.gl.isContextLost()) { empty = null; again(); return; }
            const env = live.current.look();
            if (!env) { keepCanvas(got); empty = null; live.current.onNoRoom(); return; }
            canvas = got.canvas;
            const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MOST_PIXELS / (env.w * env.h)));
            canvas.width = Math.round(env.w * dpr);
            canvas.height = Math.round(env.h * dpr);
            canvas.className = 'absolute inset-0 h-full w-full object-cover';
            canvas.addEventListener('webglcontextlost', onLost);
            canvas.addEventListener('click', onPress);
            canvas.addEventListener('pointermove', onMove);
            try {
                scene = createIslands(canvas, { ...env, gl: got.gl, dpr, boat: boat.current });
            } catch (e) { giveUp(e); return; }
            empty = null;
            // Its second 0 is its first frame, not the press: making it took a moment.
            const first = made.current++ === 0;
            const fades = first ? live.current.late : !standing.current.length && !live.current.replaces;
            if (first) openedAt.current = performance.now() - (fades ? ENTER_S * 1000 : 0);
            let shown: SceneMemory | null = null;
            let changedAt = 0;
            let told = '';
            /** Everything the run reported is in the picture. */
            let settled = false;
            const from = performance.now();
            let entrance: Animation | null = null;
            const draw = (now: number) => {
                frame = requestAnimationFrame(draw);
                if (lost.current && now - from > STOOD_MS) lost.current = 0;
                const m = memory.current;
                if (!m || !scene) return;
                if (m !== shown) { shown = m; changedAt = now; settled = false; }
                const left = leaveAt.current;
                // The sea runs off a picture that stands, not off one still coming in.
                if (left !== null) entrance?.finish();
                if (env.still && settled && left === null && now - changedAt > REST_MS) return;
                const t = Math.max(0, (now - openedAt.current) / 1000);
                const moment = sceneAt(m, t);
                const leave = left === null ? -1 : Math.max(0, (now - left) / 1000);
                try {
                    scene.draw({ ...moment, open: first ? m.open : 'mid', t, leave });
                } catch (e) { giveUp(e); return; }
                const said = { landed: scene.landed(), said: moment.said, begun: true, covers: env.still || !first || t >= ENTER_S };
                settled = said.landed >= m.done && (m.end !== 'complete' || said.said);
                const key = Object.values(said).join();
                if (key !== told) { told = key; live.current.onFrame(said); }
                if (leave >= (env.still ? 0.4 : LEAVE_S)) { cancelAnimationFrame(frame); live.current.onLeft(); }
            };
            draw(performance.now());
            if (!scene) return;
            at.append(canvas);
            setMadeFor([env.w, env.h]);
            live.current.onDrawn();
            for (const old of standing.current.splice(0)) {
                const gone = () => drop(old);
                if (misfits.current) { gone(); continue; }
                old.canvas.animate([{ opacity: 1 }, { opacity: 0 }], { duration: SWAP_MS, easing: 'ease-in-out', fill: 'forwards' }).finished.then(gone, gone);
            }
            if (fades) entrance = canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: SWAP_MS, easing: 'ease-out' });
        };
        const stop = () => {
            cancelAnimationFrame(frame);
            canvas?.removeEventListener('webglcontextlost', onLost);
            scene?.dispose();
            if (empty) giveBack(empty);
            canvas?.remove();
            empty = null;
            scene = null;
            canvas = null;
        };
        /** The plain list takes its place: for good, or where the islands only have no room, until the page has another size. */
        const giveUp = (e: unknown) => {
            if ((e as { noRoom?: boolean } | null)?.noRoom) { stop(); live.current.onNoRoom(); return; }
            console.warn('[creation] the scene could not be drawn', e);
            stop();
            live.current.onNone();
        };
        const under = (e: MouseEvent) => {
            if (!scene || !canvas) return null;
            const r = canvas.getBoundingClientRect();
            return scene.at(e.clientX - r.left, e.clientY - r.top);
        };
        const onPress = (e: MouseEvent) => { const id = under(e); if (id) live.current.onPhase(id); };
        const onMove = (e: PointerEvent) => { if (canvas && e.pointerType === 'mouse') canvas.style.cursor = under(e) ? 'pointer' : ''; };
        const onLost = (e: Event) => {
            e.preventDefault();
            boat.current = scene?.boat() ?? boat.current;
            stop();
            again();
        };
        const again = () => { if (lost.current++ === 0) start(); else live.current.onNone(); };
        start();
        // The last picture stays over the scene that is made next, and goes once
        // that one is drawn: gone before, the page under both showed through.
        return () => {
            cancelAnimationFrame(frame);
            if (empty) { keepCanvas(empty); return; }
            if (!canvas || !scene) return;
            canvas.removeEventListener('webglcontextlost', onLost);
            canvas.style.zIndex = '1';
            canvas.style.pointerEvents = 'none';
            boat.current = scene.boat() ?? boat.current;
            standing.current.push({ canvas, scene });
        };
    }, [envKey, sized, memory, openedAt]);
    useEffect(() => () => standing.current.splice(0).forEach(drop), []);

    return <div ref={host} className={cx('absolute inset-0 isolate transition-[filter,scale] duration-200', misfit && 'scale-125 blur-2xl')} aria-hidden="true" />;
}
