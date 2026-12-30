/**
 * A course being written, as lights on the learner's own globe.
 *
 * The picture of the creation screen (`CreationRunView`). It tells the page when its
 * first frame stands and how many topics it shows as written, and that there is no
 * map to show: the page has a plain list for that.
 *
 * The globe is the library's (`GlobeMap`), with every course that is on it. While
 * the course is written, the server gives its topics their places by meaning
 * (`/api/atlas/arrivals`), and new land comes in through the picture it replaces.
 * It is the planet of the Atlas, in the same colours: a topic's piece of land is bare ground until the topic is
 * written. The topics are lights as well (`globe/globeLights.ts`).
 *
 * The planet turns slowly while there is nothing to show, then keeps what is written in view,
 * with the topic in work (`globe/globeAim.ts`), and takes in the whole course at the end. Once the
 * learner has turned it by hand it is theirs, and nothing moves it any more.
 */
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { useStore } from '../../store';
import { namesOf } from './globe/globeNames';
import type { AtlasArrivals, AtlasRegion } from '../../types';
import { atlasSurfaces } from '../../utils/themeSurfaces';
import { accentHue } from '../atlas/atlasColors';
import GlobeMap, { type GlobeMapHandle, type StagePart, type StagePins } from '../atlas/GlobeMap';
import { prepareLand } from '../atlas/landBuild';
import { aimAt, type Look, lookFor } from './globe/globeAim';
import { answered, askDue, NOT_ASKED } from './globe/globeAsk';
import { colouredAt, createLights, landedAt, type Named, type Place, placeAt, planetHues, UNANSWERED_S } from './globe/globeLights';
import { type SceneFrame, type SceneMemory, sceneAt } from './sceneState';

/** The planet comes in in this long. */
const ENTER_MS = 900;
/** New land shows through the picture it replaces in this long. */
const LAND_MS = 900;
/** …and the first of the course in this long: the planet turns to it at once. */
const FIRST_LAND_MS = 320;
/** With reduced motion a picture still fades, briefly. */
const STILL_MS = 220;
/** The planet comes to rest before its land changes, or the same coast would be seen in two places at once.
 *  Its longest turn, half the planet round, is within a pixel of its end in eight seconds. */
const REST_MS = 9000;
const REST_PX = 1;
/** This near its end a turn is ended at a quicker pace: its last pixels take as long as all the others, and nobody sees them. */
const NEAR_PX = 48;
const STOP_OMEGA = 3.2;
/** The cities are waited for, never longer than this. */
const CITIES_MS = 4000;
/** New land is traced beside the page, and waited for this long at most: on the page's own thread it held up a phone for a second. */
const TRACE_MS = 4000;
/** A part that has no place yet is asked for again after this. */
const AGAIN_MS = 1500;
/** After an answer that failed the wait grows: a model that starts needs seconds, one that is away minutes. */
const FAILED_MS = [AGAIN_MS, 10_000, 30_000];
/** A globe that is not there yet is waited for this many times after an answer that failed. */
const TRIES = 1;
/** And one with nothing of the course on it this many: the lights are what it is there for. */
const BARE_TRIES = 2;
/** After the run is over a model that does not answer is asked this many times: nothing new is being written. */
const END_TRIES = 3;
/** A course that is on the map already is waited for this long before the planet comes in without it. */
const PATIENCE_MS = 1200;
/** The planet's lower edge goes out over this many pixels. */
const FADE_PX = 72;
/** A light this near the edge of its picture is cut by it. */
const EDGE_PX = 8;
/** Two changes of land are at least this far apart. */
const APART_MS = 1600;
/** This long after the last change of a run that is over, the lights are drawn only when the planet is. */
const QUIET_MS = 8000;

export interface GlobeLook {
    w: number;
    h: number;
    dark: boolean;
    phone: boolean;
    still: boolean;
    em: number;
    beside: boolean;
    quiet: { x: number; y: number; w: number; h: number };
    field: { x: number; y: number; w: number; h: number };
    /** Where the buttons at the top end, and how far they reach in from either side. */
    buttons: number;
    edge: [number, number];
}

const NONE: AtlasRegion[] = [];
/** Where the names of each run stand: the list may be shown in between. */
const PINS = new WeakMap<RefObject<SceneMemory | null>, StagePins>();
const pinsOf = (run: RefObject<SceneMemory | null>) => PINS.get(run) ?? PINS.set(run, new Map()).get(run)!;

/** The end each run was named at, for a planet that is shown again after it. */
const NAMED = new WeakMap<RefObject<SceneMemory | null>, number>();
/** What the planet showed last: closed and opened again, the screen comes with it and not empty. */
let last: { course: number; got: AtlasArrivals } | null = null;

export default function CreationGlobe({ memory, openedAt, projectId, color, look, envKey, width, height, resumed, leaving, onFrame, onNone, onNoRoom }: {
    memory: RefObject<SceneMemory | null>;
    /** `performance.now()` at the scene's second 0; moved to its first frame. */
    openedAt: RefObject<number>;
    /** The course, once the run has made it. */
    projectId: number | null;
    /** Its own colour: its land is painted from it, and so are the lights. */
    color: string | null;
    look: () => GlobeLook | null;
    envKey: string;
    width: number;
    height: number;
    /** The list stood here before: the globe takes up where the run is. */
    resumed: boolean;
    /** The course's page is being let through: the planet does not turn on by itself. */
    leaving: boolean;
    /** `placed`: a part of the course has its place on the land. */
    onFrame: (frame: SceneFrame, placed: boolean) => void;
    /** There is no globe to show. */
    onNone: () => void;
    onNoRoom: () => void;
}) {
    const themeTint = useStore(s => s.pageTint);
    const accentColor = useStore(s => s.accentColor);
    const live = useRef({ onFrame, onNone, onNoRoom, look });
    live.current = { onFrame, onNone, onNoRoom, look };

    const globe = useRef<GlobeMapHandle | null>(null);
    const host = useRef<HTMLDivElement>(null);
    const over = useRef<HTMLCanvasElement>(null);
    const names = useRef<HTMLCanvasElement>(null);
    const places = useRef(new Map<string, Place>());
    /** The course's nodes by the scene's names, as the newest map has them. */
    const nodes = useRef<AtlasArrivals['nodes']>([]);
    /** Those of them that are on the picture. */
    const shown = useRef(new Set<number>());
    const [regions, setRegions] = useState<AtlasRegion[] | null>(null);
    const [drift, setDrift] = useState(true);
    /** Something of the course is on the planet: from here on it is faced, not turned past. */
    const [aimed, setAimed] = useState(false);
    /** The still of the old land is up: a planet that moved under it would be seen twice. */
    const holding = useRef(false);
    /** It covers land that has come since. */
    const veiled = useRef(false);
    const taken = useRef(false);
    /** The end of the run whose last places are here. */
    const complete = useRef<number | null>(null);
    /** The parts the last answer knew and had no place for. */
    const unplaced = useRef(new Set<string>());
    /** The run is over and the planet has turned to the whole of it: every phase is named, each once. */
    const whole = useRef(false);
    const began = useRef<number | null>(null);
    /** The planet's first frame is drawn before its entrance starts: until then nobody sees it. */
    const [entered, setEntered] = useState(false);
    /** It comes in facing what is on it, without a turn. */
    const opening = useRef(false);
    const still = useRef(false);

    // ---- the page as it is now
    const [env, setEnv] = useState<GlobeLook | null>(null);
    useEffect(() => {
        if (!width || !height) return;
        const seen = live.current.look();
        if (!seen) { live.current.onNoRoom(); return; }
        still.current = seen.still;
        setEnv(seen);
    }, [envKey, width, height]);
    // Beside the words the planet has their side of the window for itself; above them it has the whole width.
    const box = env && (env.beside ? { left: env.field.x, width: env.field.w } : { left: 0, width: env.w });
    const inset = env && !env.beside ? Math.max(0, env.h - env.quiet.y) : 0;

    // ---- the library's map, and then the course's own places
    const now = useCallback(() => Math.max(0, (performance.now() - openedAt.current) / 1000), [openedAt]);
    const changedAt = useRef(-Infinity);
    /** Counts the times the places were read and one was new or another. */
    const readings = useRef(0);

    /** The scene's name of a node. A short course has one level, and the scene keeps its topics in one section of one phase. */
    const named = useCallback((path: string) => memory.current?.tree[0]?.plain ? `p0s0t${path.slice(1)}` : path, [memory]);
    /** Takes over where every node is now; what has just come begins here. */
    const readPlaces = useCallback((fresh: boolean) => {
        const g = globe.current;
        if (!g) return;
        let news = false;
        const t = now(), running = memory.current?.end === null;
        for (const { id, path, waits } of nodes.current) {
            const u = g.placeOf(id);
            if (!u) continue;
            const key = named(path), was = places.current.get(key);
            // A guest on another course's land may get its own yet: it is shown there only when the run is over.
            if (!was && waits && running) continue;
            shown.current.add(id);
            if (!was) places.current.set(key, { u, from: u, movedAt: -1, at: fresh ? t : 0 });
            else if (was.u[0] === u[0] && was.u[1] === u[1] && was.u[2] === u[2]) continue;
            else places.current.set(key, { ...was, from: still.current ? u : placeAt(was, t), u, movedAt: t });
            news = true;
        }
        if (news) { readings.current++; g.redraw(); }
    }, [named, now, memory]);

    useEffect(() => {
        let gone = false;
        /** The still of the old land, while it is on the page. */
        let old: HTMLCanvasElement | null = null;
        /** Which change of land is the newest: only that one lets the planet go again. */
        let shows = 0;
        const until = (ok: () => boolean, most: number) => new Promise<void>(done => {
            const from = performance.now();
            const look = () => { if (gone || ok() || performance.now() - from > most) done(); else requestAnimationFrame(look); };
            requestAnimationFrame(look);
        });
        // The frame after it: a page nobody sees asks for nothing.
        const pause = (ms: number) => new Promise<void>(done => { window.setTimeout(done, ms); }).then(() => until(() => true, 0));

        const traced = (land: AtlasRegion[]) => prepareLand(land, new Promise<void>(done => { window.setTimeout(done, TRACE_MS); }));

        /** New land comes in through a still of the old one. */
        const show = async (next: AtlasArrivals) => {
            const mine = ++shows, land = next.atlas.regions ?? NONE;
            await traced(land);
            if (gone) return;
            const known = new Set(nodes.current.map(n => n.id));
            const canvas = globe.current?.canvas();
            const first = began.current === null || !canvas, bare = !places.current.size;
            let veil: HTMLCanvasElement | null = null;
            if (!first) {
                await pause(Math.max(0, changedAt.current + APART_MS - performance.now()));
                if (gone) return;
                setDrift(false);
                holding.current = true;
                const by = performance.now() + REST_MS;
                await until(() => taken.current || !!globe.current?.atRest(NEAR_PX), REST_MS);
                if (gone) return;
                if (looked.current && !taken.current && globe.current?.atRest(NEAR_PX)) globe.current.face(looked.current.middle, looked.current.k, { omega: STOP_OMEGA, instant: still.current });
                await until(() => taken.current || !!globe.current?.atRest(REST_PX), by - performance.now());
                if (gone) return;
                old = veil = document.createElement('canvas');
                veil.width = canvas.width;
                veil.height = canvas.height;
                veil.getContext('2d')?.drawImage(canvas, 0, 0);
                veil.className = 'pointer-events-none absolute inset-0 h-full w-full';
                canvas.after(veil);
            }
            veiled.current = !!veil;
            nodes.current = next.nodes;
            if (projectId !== null) last = { course: projectId, got: next };
            setRegions(land);
            // Two frames for the page to have it, then the cities: the still of the old land goes when
            // nothing under it is still coming. The names lie over both, each in the place it had.
            let frames = 0;
            await until(() => ++frames > 2 && (veil && taken.current || !!(veil ? globe.current?.atRest(REST_PX) : globe.current?.citiesSettled())), CITIES_MS);
            if (gone) return;
            changedAt.current = performance.now();
            // The course's first land: nothing of it was in view, and what matters now is to see it.
            if (bare) holding.current = false;
            readPlaces(!first || next.nodes.some(n => !known.has(n.id)));
            veiled.current = false;
            const free = () => { if (gone || mine !== shows) return; holding.current = false; if (!taken.current) setDrift(true); };
            if (veil) {
                const ends = () => { veil.remove(); free(); };
                veil.animate([{ opacity: 1 }, { opacity: 0 }], { duration: taken.current ? 160 : still.current ? STILL_MS : bare ? FIRST_LAND_MS : LAND_MS, easing: 'ease-in-out', fill: 'forwards' }).finished.then(ends, ends);
            } else free();
        };

        let failed = 0;
        // An end is not slept through.
        const unlessEnded = (ms: number, was = memory.current?.end) => until(() => memory.current?.end !== was, ms);
        const later = (was?: SceneMemory['end']) => unlessEnded(FAILED_MS[Math.min(failed, FAILED_MS.length) - 1], was);

        const run = async () => {
            const course = projectId;
            // Opened over a course that is on the map: the planet comes in with it, not without it and then turning.
            let early: Promise<AtlasArrivals> | null = null;
            if (course != null && regionsRef.current === null && memory.current?.tree.some(p => p.sections.some(s => s.topics.some(t => t.doneAt !== null)))) {
                early = api.mapArrivals(course);
                early.catch(() => { /* Read where it is asked for. */ });
                const first = last?.course === course ? last.got : await Promise.race([
                    early.then(got => got.ready && !got.atlas.off ? got : null, () => null),
                    new Promise<null>(done => { window.setTimeout(done, PATIENCE_MS, null); }),
                ]);
                if (gone) return;
                if (first) {
                    await traced(first.atlas.regions ?? NONE);
                    if (gone) return;
                    nodes.current = first.nodes;
                    setRegions(regionsRef.current = first.atlas.regions ?? NONE);
                }
            }
            while (regionsRef.current === null) {
                try {
                    const atlas = await api.getAtlas({ names: false }); // The writer has the model.
                    if (gone) return;
                    if (atlas.off) { live.current.onNone(); return; }
                    await traced(atlas.regions ?? NONE);
                    if (gone) return;
                    setRegions(regionsRef.current = atlas.regions ?? NONE);
                    failed = 0;
                } catch {
                    if (gone) return;
                    if (++failed > TRIES) { live.current.onNone(); return; }
                    await later();
                    if (gone) return;
                }
            }
            if (course == null) return;
            const has = (id: string) => places.current.has(id);
            let asked = NOT_ASKED, atEnd = 0, ended = '', gaveUp = false;
            while (!gone) {
                const m = memory.current;
                const wanted = m ? m.tree.flatMap(p => [...(p.plain ? [] : [p.id]), ...p.sections.flatMap(s => s.topics.map(t => t.id))]) : [];
                const missing = wanted.filter(id => !has(id)), end = m && m.end !== null ? `${m.end}|${m.endedAt}|${wanted.length}` : '';
                if (end !== ended) { ended = end; atEnd = 0; }
                // Continued, what was given up at the end is asked for again, also with nothing new in it.
                if (gaveUp && !end) { gaveUp = false; asked = NOT_ASKED; }
                // With a place for each the names need not wait for the last answer.
                if (end && m && !missing.length) complete.current = m.endedAt;
                if (askDue(wanted, has, end, asked)) {
                    // It comes to rest while the answer is on its way.
                    if (!places.current.size) setDrift(false);
                    // The globe that stands stays, with the places it has: what is written since gets its own when the model is back.
                    let got: AtlasArrivals | null = null;
                    try {
                        // One that is on its way already is not asked for a second time.
                        const ask = early ?? api.mapArrivals(course);
                        early = null;
                        got = await ask;
                    } catch { /* As an answer that is not ready. */ }
                    if (gone) return;
                    if (got?.atlas.off) { live.current.onNone(); return; }
                    const without = (known?: Set<string>) => { unplaced.current = new Set(missing.filter(id => !has(id) && (!known || known.has(id)))); };
                    if (!got?.ready) {
                        // What has its place already is lit meanwhile.
                        const placed = new Set(got?.atlas.regions?.flatMap(r => r.topics.map(t => t.id)));
                        if (got?.nodes.some(n => placed.has(n.id) && !has(named(n.path)) && (end || !n.waits))) await show(got);
                        if (gone) return;
                        if (end) readPlaces(true);
                        // Only an answer says that a topic has no place: after a failed request it is waited for.
                        if (got) without();
                        // Nothing of the course has a place yet: the planet turns on until it is asked again.
                        if (!places.current.size && !taken.current) setDrift(true);
                        if (++failed > BARE_TRIES && !places.current.size && ![...nodes.current, ...(got?.nodes ?? [])].some(n => n.waits)) { live.current.onNone(); return; }
                        // Named with the places there are: the others may be long in coming.
                        if (end && m) complete.current = m.endedAt;
                        atEnd = end ? atEnd + 1 : 0;
                        if (atEnd >= END_TRIES) { asked = answered(wanted, has, end, missing.length); atEnd = 0; gaveUp = true; }
                        await later(m?.end);
                        continue;
                    }
                    failed = atEnd = 0;
                    await show(got);
                    without(new Set(got.nodes.map(n => named(n.path))));
                    const waits = new Set(got.nodes.filter(n => n.waits).map(n => named(n.path)));
                    asked = answered(wanted, has, end, missing.length, id => waits.has(id));
                }
                complete.current = end && m ? m.endedAt : null;
                // Never over: a run that ended can be continued on this same screen.
                await unlessEnded(missing.length ? AGAIN_MS : 400, m?.end);
            }
        };
        void run();
        return () => { gone = true; holding.current = veiled.current = false; old?.remove(); };
    }, [projectId, memory, named, readPlaces]);
    const regionsRef = useRef(regions);
    regionsRef.current = regions;

    // ---- where the planet looks
    const faced = useRef('');
    /** Where the planet was last turned to. */
    const looked = useRef<Look | null>(null);
    /** The window that look was for, and the planet's radius in it at zoom 1. */
    const shape = useRef({ window: '', one: 0 });
    const face = useCallback((m: SceneMemory) => {
        if (taken.current || !globe.current || !env) return;
        const aim = aimAt(m, places.current);
        const view = globe.current.view();
        if (!aim || !view) return;
        // The planet takes a frame or two to follow a window that changed its shape: its own middle and size
        // are in the key. So is the land, which can have moved a place.
        const one = view.R / view.k, size = `${env.w}x${env.h}`;
        const key = [aim.key, readings.current, size, Math.round(view.cx), Math.round(view.cy), Math.round(one)].join('|');
        if (key === faced.current) return;
        faced.current = key;
        setAimed(true);
        // Another window has other room, and is thought over again; a line more of words is not another window.
        const same = shape.current.window === size && Math.abs(one / shape.current.one - 1) < 0.05;
        if (!same) shape.current = { window: size, one };
        // The room between the page's buttons and its words, where a light can be seen whole.
        const foot = env.beside ? env.h - EDGE_PX : env.quiet.y - FADE_PX / 2;
        const next = lookFor(aim, {
            left: (view.cx - EDGE_PX) / one, right: (view.cx - EDGE_PX) / one,
            up: (view.cy - env.buttons) / one, down: (foot - view.cy) / one,
        }, same ? looked.current : null);
        if (!next) return;
        looked.current = next;
        globe.current.face(next.middle, next.k, { omega: m.end !== null ? 1.1 : 1.3, instant: env.still || opening.current });
    }, [env]);

    // ---- colours
    // No course changes its colour when the new one comes: that one takes a place that is free.
    const opened = useRef(regions);
    opened.current ??= regions;
    const known = !!opened.current?.some(r => r.projects.some(p => p.id === projectId));
    const hues = useMemo(() => planetHues(regions ?? NONE, projectId, color, known), [regions, projectId, color, known]);
    // The lights have the colour of its land, whatever land one of them stands on.
    const { h: hue, s: sat } = hues.get(projectId ?? -1) ?? accentHue(color ?? accentColor);

    // ---- frames
    const lights = useMemo(() => env && box && createLights({
        w: box.width, still: env.still, em: env.em, hue: { h: hue, s: sat },
        dark: env.dark, ring: atlasSurfaces(env.dark).ring, bottom: env.beside ? env.h - 8 : env.quiet.y,
        // The rest of `box` follows from `env`.
    }), [env, hue, sat]); // eslint-disable-line react-hooks/exhaustive-deps
    const told = useRef('');
    /** How far each part's land has its colour, and the picture that was drawn of it. */
    const colours = useRef({ of: new Map<number, number>(), key: '' });
    /** The names that are on the planet now: a light under one is dimmed. */
    const written = useRef<Named[]>([]);
    const paint = useCallback(() => {
        const canvas = over.current, view = globe.current?.view(), m = memory.current;
        const g = canvas?.getContext('2d');
        if (!canvas || !g || !view || !m || !env || !box) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.round(box.width * dpr), h = Math.round(env.h * dpr);
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.globalAlpha = 1;
        g.globalCompositeOperation = 'source-over';
        g.clearRect(0, 0, box.width, env.h);
        if (lights) lights.draw(g, view, sceneAt(m, now()), places.current, written.current);
    }, [box, env, lights, memory, now]);
    // The planet keeps its picture when only the page's height changes: the lights are drawn again with it.
    useEffect(() => { globe.current?.redraw(); }, [lights]);
    const painter = useRef(paint);
    painter.current = paint;
    const faceNow = useRef(face);
    faceNow.current = face;

    /** The frame we are in, and the last one the planet drew itself in, with the lights over it. */
    const turn = useRef({ frame: 0, painted: -1 });

    const standing = regions !== null && env !== null;
    useEffect(() => {
        if (!standing) return;
        let frame = 0, drawnAt = 0, shown: SceneMemory | null = null, shownAt = 0, built = true;
        const tick = (t: number) => {
            frame = requestAnimationFrame(tick);
            // A planet that moves draws the lights with itself, once a frame.
            const moves = turn.current.painted === turn.current.frame++;
            const m = memory.current, g = globe.current;
            if (!m || !g?.view()) return;
            if (began.current === null) {
                // Out of memory for a canvas, a browser gives no context: nothing was drawn, and nothing will be.
                if (!g.canvas()?.getContext('2d')) { cancelAnimationFrame(frame); live.current.onNone(); return; }
                began.current = performance.now();
                if (!resumed) openedAt.current = began.current;
                readPlaces(false);
                opening.current = places.current.size > 0;
                // Seen to its end before, it has its names already.
                whole.current = m.end !== null && NAMED.get(memory) === m.endedAt;
                setEntered(true);
                host.current?.animate(still.current ? [{ opacity: 0 }, { opacity: 1 }]
                    : [{ opacity: 0, transform: 'scale(.94)' }, { opacity: 1, transform: 'none' }], { duration: still.current ? STILL_MS : ENTER_MS, easing: 'cubic-bezier(.2,.7,.2,1)' });
            }
            // Cities that took longer than the land was held for move a place into their middle.
            const stands = g.citiesSettled();
            if (stands && !built && !holding.current) readPlaces(false);
            if (!stands || !holding.current) built = stands;
            const moment = sceneAt(m, now());
            // The planet is drawn again when a piece of land has more of its colour.
            const by = colouredAt(moment, places.current, still.current), of = new Map(nodes.current.map(n => [n.id, by.get(named(n.path)) ?? 0])), seen = [...of].join();
            if (seen !== colours.current.key) { colours.current = { of, key: seen }; g.redraw(); }
            if (!holding.current) faceNow.current(m);
            if (m.end === null) whole.current = false;
            else if (!whole.current && !holding.current && (complete.current === m.endedAt || moment.now - Math.max(0, m.endedAt) > UNANSWERED_S)) {
                readPlaces(true); whole.current = true; NAMED.set(memory, m.endedAt);
                // What was put somewhere before, and is not seen now, is placed anew.
                const pins = pinsOf(memory);
                for (const [name, it] of pins) if (!it.on && !it.at) pins.delete(name);
                g.redraw();
            }
            // The planet draws itself in its new place a frame later: the lights wait for it.
            if (opening.current) { opening.current = false; return; }
            if (m !== shown) { if (m.end !== shown?.end) g.redraw(); shown = m; shownAt = t; }
            const quiet = m.end !== null && t - Math.max(shownAt, changedAt.current) > QUIET_MS;
            if (quiet) setDrift(false);
            // With reduced motion nothing moves by itself: a few pictures a second are enough for a fade.
            else if (!moves && (!still.current || t - drawnAt > 50)) { drawnAt = t; painter.current(); }
            // It is ready when the last light is in, not while the planet is still being lit.
            const landed = landedAt(moment, places.current, unplaced.current, still.current);
            const said = { landed, said: moment.said && landed >= moment.done, begun: true };
            const placed = places.current.size > 0, key = [...Object.values(said), placed].join();
            if (key !== told.current) { told.current = key; live.current.onFrame(said, placed); }
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [standing, memory, now, openedAt, resumed, readPlaces, named]);
    // The canvases over the planet come back empty too, and not always before its own (`GlobeMap`).
    useEffect(() => {
        const stands = standing ? host.current : null, back = () => { globe.current?.redraw(); };
        stands?.addEventListener('contextrestored', back, true);
        return () => stands?.removeEventListener('contextrestored', back, true);
    }, [standing]);

    const covered = useMemo(() => {
        if (!env || !box) return [];
        // A phone's buttons leave no room between them; a wide window's stand in its corners.
        const [near, far] = env.phone ? [env.w, 0] : env.edge;
        return [{ x0: -box.left, x1: near + 8 - box.left }, { x0: env.w - far - 8 - box.left, x1: env.w - box.left }]
            .map(b => ({ ...b, y0: 0, y1: env.buttons }))
            // Nor is one written across the top of the page, which would cut it.
            .concat([{ x0: -box.left, x1: env.w - box.left, y0: -FADE_PX, y1: 4 }])
            // Where the planet goes out behind the page's words a name would be half a name.
            .concat(inset ? [{ x0: 0, x1: box.width, y0: env.h - inset - FADE_PX / 2, y1: env.h }] : []);
        // `box` and `inset` follow from `env`.
    }, [env]); // eslint-disable-line react-hooks/exhaustive-deps
    const parts = useRef({ key: '', of: NONE as AtlasRegion[] | null, list: [] as StagePart[] });
    const stage = useMemo(() => ({
        inset, drift: drift && !aimed && !leaving, course: projectId, shown: (id: number) => shown.current.has(id),
        written: (id: number) => colours.current.of.get(id) ?? 0,
        covered: () => covered,
        parts: () => {
            // The land that is seen has other places than the one that comes: its names wait for them.
            const m = memory.current;
            const key = `${readings.current}|${m?.tree.length}|${projectId}|${whole.current}`;
            if (parts.current.key !== key || parts.current.of !== regions) parts.current = { key, of: regions, list: namesOf(m?.tree ?? [], whole.current, places.current, projectId, regions ?? NONE, id => globe.current?.placeOf(id) ?? null) };
            return parts.current.list;
        },
        pins: pinsOf(memory),
        marks: () => [...places.current.values()].map(p => p.u),
        settled: () => whole.current,
        names: () => names.current,
        veiled: () => veiled.current,
        onPaint: (now: Named[]) => { written.current = now; turn.current.painted = turn.current.frame; painter.current(); },
        onTake: () => { taken.current = true; setDrift(false); },
    }), [inset, drift, aimed, leaving, covered, memory, projectId, regions]);
    const nothing = useCallback(() => {}, []);

    if (!env || !box || regions === null) return null;
    return (
        <div ref={host} data-creation-globe className="absolute inset-0 isolate" style={entered ? undefined : { opacity: 0, pointerEvents: 'none' }} aria-hidden="true">
            {/* The page's words stand on the planet's lower part: it goes out there by itself. A sheet of the page's
                colour laid over it left faint lines across the page. */}
            <div className="absolute inset-y-0" style={env.beside ? box : { ...box, maskImage: `linear-gradient(to top, transparent ${Math.round(inset * 0.78)}px, #000 ${Math.round(inset) + FADE_PX}px)` }}>
                <GlobeMap
                    ref={globe}
                    regions={regions}
                    selectedId={null}
                    onSelect={nothing}
                    onOpenTopic={nothing}
                    matches={null}
                    dark={env.dark}
                    themeTint={themeTint}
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
                <canvas ref={names} className="pointer-events-none absolute inset-0 h-full w-full" />
            </div>
        </div>
    );
}
