/**
 * A course being written, as lights on the learner's own globe.
 *
 * The other picture of the creation screen (`CreationScene` is the islands), with
 * the same promises to it: it says when its first picture stands, how many topics
 * it shows as written, and asks for the islands where there is no map to show.
 *
 * The globe is the library's (`GlobeMap`), with every course that is on it. While
 * the course is written, the server gives its topics their places by meaning
 * (`/api/atlas/arrivals`), and new land comes in through the picture it replaces.
 * What is new on it is drawn over it: `globe/globeLights.ts`.
 *
 * The planet turns slowly while there is nothing to show, then faces the topic in work
 * (`globe/globeAim.ts`), and takes in the whole course at the end. Once the learner has turned it by hand
 * it is theirs, and nothing moves it any more.
 */
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { DEFAULT_THEME_TINT, useStore } from '../../store';
import type { AtlasArrivals, AtlasRegion } from '../../types';
import { atlasSurfaces } from '../../utils/themeSurfaces';
import { courseHues } from '../atlas/atlasColors';
import GlobeMap, { type GlobeMapHandle } from '../atlas/GlobeMap';
import type { SceneFrame } from './CreationScene';
import { aimAt } from './globe/globeAim';
import { createLights, landedAt, type Place, placeAt } from './globe/globeLights';
import { type SceneMemory, sceneAt } from './sceneState';

/** The planet comes in, and goes, in this long. */
const ENTER_MS = 900;
const LEAVE_MS = 380;
/** New land shows through the picture it replaces in this long. */
const LAND_MS = 900;
/** The planet comes to rest before its land changes, and the cities are waited for: never longer than this. */
const REST_MS = 2500;
const CITIES_MS = 4000;
/** A part that has no place yet is asked for again after this. */
const AGAIN_MS = 1500;
/** The topic in work is let this far from the middle of the view before the planet turns again. */
const CALM = 0.5;
/** Two changes of land are at least this far apart. */
const APART_MS = 1600;

export interface GlobeLook {
    w: number;
    h: number;
    dark: boolean;
    phone: boolean;
    still: boolean;
    em: number;
    font: string;
    accent: [number, number, number];
    beside: boolean;
    quiet: { x: number; y: number; w: number; h: number };
    field: { x: number; y: number; w: number; h: number };
}

const NONE: AtlasRegion[] = [];

export default function CreationGlobe({ memory, openedAt, projectId, look, envKey, width, height, resumed, leaving, onDrawn, onFrame, onLeft, onNone, onNoRoom }: {
    memory: RefObject<SceneMemory | null>;
    /** `performance.now()` at the scene's second 0; moved to its first frame. */
    openedAt: RefObject<number>;
    /** The course, once the run has made it. */
    projectId: number | null;
    look: () => GlobeLook | null;
    envKey: string;
    width: number;
    height: number;
    /** Another picture stood here before: this one takes up where the run is. */
    resumed: boolean;
    leaving: boolean;
    onDrawn: () => void;
    onFrame: (frame: SceneFrame) => void;
    onLeft: () => void;
    /** There is no map: this computer makes no vectors, or the model does not answer. */
    onNone: () => void;
    onNoRoom: () => void;
}) {
    const themeTint = useStore(s => s.pageTint);
    const accentColor = useStore(s => s.accentColor);
    const live = useRef({ onDrawn, onFrame, onLeft, onNone, onNoRoom, look });
    live.current = { onDrawn, onFrame, onLeft, onNone, onNoRoom, look };

    const globe = useRef<GlobeMapHandle | null>(null);
    const host = useRef<HTMLDivElement>(null);
    const over = useRef<HTMLCanvasElement>(null);
    const places = useRef(new Map<string, Place>());
    /** The course's nodes by the scene's names, as the newest map has them. */
    const nodes = useRef<{ id: number; path: string }[]>([]);
    const [regions, setRegions] = useState<AtlasRegion[] | null>(null);
    const [drift, setDrift] = useState(true);
    /** Something of the course is on the planet: from here on it is faced, not turned past. */
    const [aimed, setAimed] = useState(false);
    /** The still of the old land is up: a planet that moved under it would be seen twice. */
    const holding = useRef(false);
    const taken = useRef(false);
    const began = useRef<number | null>(null);
    const still = useRef(false);

    // ---- the page as it is now
    const [env, setEnv] = useState<GlobeLook | null>(null);
    useEffect(() => {
        if (!width || !height) return;
        const seen = live.current.look();
        if (!seen) { live.current.onNoRoom(); return; }
        still.current = seen.still;
        setEnv(seen);
        live.current.onDrawn();
    }, [envKey, width, height]);
    // Beside the words the planet has their side of the window for itself; above them it has the whole width.
    const box = env && (env.beside ? { left: env.field.x, width: env.field.w } : { left: 0, width: env.w });
    const inset = env && !env.beside ? Math.max(0, env.h - env.quiet.y) : 0;

    // ---- the library's map, and then the course's own places
    const now = useCallback(() => Math.max(0, (performance.now() - openedAt.current) / 1000), [openedAt]);
    const changedAt = useRef(-Infinity);

    /** Takes over where every node is now; what has just come begins here. */
    const readPlaces = useCallback((fresh: boolean) => {
        const g = globe.current;
        if (!g) return;
        const t = now();
        const plain = memory.current?.tree[0]?.plain;
        for (const { id, path } of nodes.current) {
            const u = g.placeOf(id);
            if (!u) continue;
            // A short course has one level, and the scene keeps its topics in one section of one phase.
            const key = plain ? `p0s0t${path.slice(1)}` : path;
            const was = places.current.get(key);
            if (!was) places.current.set(key, { u, from: u, movedAt: -1, at: fresh ? t : 0 });
            else if (was.u[0] !== u[0] || was.u[1] !== u[1] || was.u[2] !== u[2]) {
                places.current.set(key, { ...was, from: placeAt(was, t), u, movedAt: t });
            }
        }
    }, [memory, now]);

    useEffect(() => {
        let gone = false;
        const until = (ok: () => boolean, most: number) => new Promise<void>(done => {
            const from = performance.now();
            const look = () => { if (gone || ok() || performance.now() - from > most) done(); else requestAnimationFrame(look); };
            requestAnimationFrame(look);
        });
        const pause = (ms: number) => until(() => false, ms);

        /** New land comes in through a still of the old one. */
        const show = async (next: AtlasArrivals) => {
            const known = new Set(nodes.current.map(n => n.id));
            const canvas = globe.current?.canvas();
            const first = began.current === null || !canvas;
            let old: HTMLCanvasElement | null = null;
            if (!first) {
                await pause(Math.max(0, changedAt.current + APART_MS - performance.now()));
                setDrift(false);
                holding.current = true;
                await until(() => taken.current || !!globe.current?.settled(), REST_MS);
                if (gone) return;
                old = document.createElement('canvas');
                old.width = canvas.width;
                old.height = canvas.height;
                old.getContext('2d')?.drawImage(canvas, 0, 0);
                old.className = 'pointer-events-none absolute inset-0 h-full w-full';
                canvas.after(old);
            }
            nodes.current = next.nodes;
            setRegions(next.atlas.regions ?? NONE);
            // Two frames for the page to have it, then the cities, then the names among them:
            // the still of the old land goes when nothing under it is still coming.
            let frames = 0;
            await until(() => ++frames > 2 && !!globe.current?.citiesSettled() && (!old || taken.current || globe.current.settled()), CITIES_MS);
            if (gone) return;
            changedAt.current = performance.now();
            readPlaces(!first || next.nodes.some(n => !known.has(n.id)));
            const free = () => { holding.current = false; if (!gone) setDrift(true); };
            if (old) {
                const ends = () => { old.remove(); free(); };
                old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: taken.current ? 160 : LAND_MS, easing: 'ease-in-out', fill: 'forwards' }).finished.then(ends, ends);
            } else free();
        };

        const run = async () => {
            const course = projectId;
            if (regionsRef.current === null) {
                try {
                    const atlas = await api.getAtlas();
                    if (gone) return;
                    if (atlas.off) { live.current.onNone(); return; }
                    if (regionsRef.current === null) setRegions(atlas.regions ?? NONE);
                } catch { if (!gone) live.current.onNone(); return; }
            }
            if (course == null) return;
            let failed = 0, asked = '';
            while (!gone) {
                const m = memory.current;
                const wanted = m ? m.tree.flatMap(p => [...(p.plain ? [] : [p.id]), ...p.sections.flatMap(s => s.topics.map(t => t.id))]) : [];
                const missing = wanted.filter(id => !places.current.has(id));
                // One more look at the end: what the run wrote last is in it.
                const last = m?.end ? `end${wanted.length}` : '';
                if ((missing.length && missing.join() !== asked) || (last && last !== asked)) {
                    try {
                        const got = await api.mapArrivals(course);
                        if (gone) return;
                        if (!got.ready || got.atlas.off) {
                            if (++failed > 2) { live.current.onNone(); return; }
                        } else {
                            failed = 0;
                            await show(got);
                            const left = wanted.filter(id => !places.current.has(id));
                            asked = last || (left.length === missing.length ? missing.join() : '');
                        }
                    } catch { if (gone) return; if (++failed > 2) { live.current.onNone(); return; } }
                    if (m?.end && asked === last && last) return;
                }
                await pause(missing.length ? AGAIN_MS : 400);
            }
        };
        void run();
        return () => { gone = true; holding.current = false; };
    }, [projectId, memory, readPlaces]);
    const regionsRef = useRef(regions);
    regionsRef.current = regions;

    // ---- where the planet looks
    const faced = useRef('');
    const face = useCallback((m: SceneMemory) => {
        if (taken.current || !globe.current || !env) return;
        const aim = aimAt(m, places.current);
        if (!aim || aim.key === faced.current) return;
        const first = !faced.current;
        faced.current = aim.key;
        setAimed(true);
        // The next topic is often beside the last one: it is in view, and nothing has to turn.
        const view = globe.current.view();
        if (view && aim.main && !first) {
            const s = view.spot(aim.main), half = Math.min(view.R, view.cx, view.cy);
            if (s.front > 0 && Math.hypot(s.x - view.cx, s.y - view.cy) < half * CALM) return;
        }
        globe.current.face(aim.places, { omega: m.end !== null ? 1.1 : 1.3, closest: m.end !== null ? 1.35 : 1.9, instant: env.still });
    }, [env]);

    // ---- frames
    const lights = useMemo(() => env && box && createLights({
        w: box.width, h: env.h, dark: env.dark, still: env.still, em: env.em, font: env.font, accent: env.accent,
        ink: atlasSurfaces(env.dark).ink, ring: atlasSurfaces(env.dark).ring,
        top: env.beside ? 8 : Math.min(60, env.field.y + 4), bottom: env.beside ? env.h - 8 : env.quiet.y,
        // The rest of `box` follows from `env`.
    }), [env]); // eslint-disable-line react-hooks/exhaustive-deps
    const told = useRef('');
    const paint = useCallback(() => {
        const canvas = over.current, view = globe.current?.view(), m = memory.current;
        const g = canvas?.getContext('2d');
        if (!canvas || !g || !view || !m || !lights || !env || !box) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.round(box.width * dpr), h = Math.round(env.h * dpr);
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.globalAlpha = 1;
        g.globalCompositeOperation = 'source-over';
        g.clearRect(0, 0, box.width, env.h);
        lights.draw(g, view, sceneAt(m, now()), places.current, 1);
    }, [box, env, lights, memory, now]);
    const painter = useRef(paint);
    painter.current = paint;
    const faceNow = useRef(face);
    faceNow.current = face;

    const standing = regions !== null && env !== null;
    useEffect(() => {
        if (!standing) return;
        let frame = 0, drawnAt = 0;
        const tick = (t: number) => {
            frame = requestAnimationFrame(tick);
            const m = memory.current, g = globe.current;
            if (!m || !g?.view()) return;
            if (began.current === null) {
                began.current = performance.now();
                if (!resumed) openedAt.current = began.current;
                const el = host.current;
                if (el) el.animate(still.current ? [{ opacity: 0 }, { opacity: 1 }]
                    : [{ opacity: 0, transform: 'scale(.94)' }, { opacity: 1, transform: 'none' }], { duration: still.current ? 220 : ENTER_MS, easing: 'cubic-bezier(.2,.7,.2,1)' });
            }
            const moment = sceneAt(m, now());
            if (!holding.current) faceNow.current(m);
            // With reduced motion nothing moves by itself: a few pictures a second are enough for a fade.
            if (!still.current || t - drawnAt > 50) { drawnAt = t; painter.current(); }
            const said = { landed: landedAt(moment), said: moment.said, begun: true, covers: true };
            const key = Object.values(said).join();
            if (key !== told.current) { told.current = key; live.current.onFrame(said); }
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [standing, memory, now, openedAt, resumed]);

    // ---- leaving: the planet comes a little nearer and lets the page through
    useEffect(() => {
        if (!leaving) return;
        const el = host.current;
        if (!el) { live.current.onLeft(); return; }
        const done = () => live.current.onLeft();
        el.animate(still.current ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(1.06)' }],
            { duration: still.current ? 200 : LEAVE_MS, easing: 'ease-in', fill: 'forwards' }).finished.then(done, done);
    }, [leaving]);

    const hues = useMemo(() => courseHues((regions ?? NONE).flatMap(r => r.projects.map(p => ({ id: p.id, color: p.color })))), [regions]);
    const stage = useMemo(() => ({
        inset, drift: drift && !aimed && !leaving,
        lights: () => [...places.current.values()].map(p => p.u),
        onPaint: () => painter.current(),
        onTake: () => { taken.current = true; },
    }), [inset, drift, aimed, leaving]);
    const nothing = useCallback(() => {}, []);

    if (!env || !box || regions === null) return null;
    return (
        <div ref={host} data-creation-globe className="absolute inset-0 isolate" aria-hidden="true">
            {/* The page's words stand on the planet's lower part: it goes out there by itself. A sheet of the page's
                colour laid over it left faint lines across the page. */}
            <div className="absolute inset-y-0" style={env.beside ? box : { ...box, maskImage: `linear-gradient(to top, transparent ${Math.round(inset * 0.78)}px, #000 ${Math.round(inset) + 72}px)` }}>
                <GlobeMap
                    ref={globe}
                    regions={regions}
                    selectedId={null}
                    onSelect={nothing}
                    onOpenTopic={nothing}
                    matches={null}
                    dark={env.dark}
                    // A page without a colour of its own has a sea in the app's.
                    themeTint={themeTint === DEFAULT_THEME_TINT ? accentColor : themeTint}
                    accent={accentColor}
                    colorMode="course"
                    hues={hues}
                    trace={null}
                    journeyStep={null}
                    fullscreen={false}
                    onToggleFullscreen={nothing}
                    controls={false}
                    stage={stage}
                />
                <canvas ref={over} className="pointer-events-none absolute inset-0 h-full w-full" />
            </div>
        </div>
    );
}
