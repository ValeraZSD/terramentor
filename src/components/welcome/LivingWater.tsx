import { useEffect, useRef } from 'react';
import { api } from '../../api';
import { canStartCourse } from '../../utils/aiStatus';
import { motionReduced } from '../../utils/accessibility';
import { FRAME_MS, boxOf, entryHome, forcedColours, pageAccent, pageDark, type Arrived } from './entryWater';
import type { Water } from './water/scene';

/** The water may stand over the button's edge by this much, css px. */
const MARGIN = 6;
/** Thirty frames a second are enough for water at rest. */
const EVERY_MS = 32;

/**
 * Water in the button that starts the first course, behind its label: it is
 * there while a course can be started and the library has none, whether the learner
 * has just come through the welcome or opens the empty library again. It is
 * the button's child, and the button is `relative isolate`.
 *
 * Out of sight, in a hidden tab or behind a dialog (`paused`) it draws nothing,
 * and with motion switched off it stands still. Without WebGL, in forced
 * colours, or while no course can be started, the button is a plain one.
 */
export default function LivingWater({ paused }: { paused: boolean }) {
    const host = useRef<HTMLSpanElement>(null);
    const held = useRef(paused);
    const wake = useRef(() => { });
    useEffect(() => { held.current = paused; wake.current(); }, [paused]);

    useEffect(() => {
        const at = host.current, button = at?.closest('button');
        if (!at || !button) return;
        let water: Water | null = null, live = true, seen = true, frame = 0, last = 0, scale = 1, asked = false, painted = '';
        // Where the water's own clock stands; it does not run while nothing is drawn.
        let t = 20, gone = 60, from = boxOf(button);
        const forced = forcedColours();

        const drop = () => { water?.dispose(); water?.canvas.remove(); water = null; };
        const over = () => {
            const { x, y, w, h } = boxOf(button);
            return { x: x - MARGIN, y: y - MARGIN, w: w + 2 * MARGIN, h: h + 2 * MARGIN };
        };
        const draw = () => {
            // a graphics card that was reset: a plain button, until it is asked again
            if (!water?.ready()) { drop(); return; }
            const box = boxOf(button), look = `${pageDark()}|${pageAccent()}`;
            if (look !== painted) { painted = look; water.colours(pageAccent(), pageDark()); }
            water.place(over(), scale);
            water.draw({ t, gone, said: -1, from, home: box });
        };
        const runs = () => live && !!water && seen && !held.current && document.visibilityState === 'visible';
        const tick = (now: number) => {
            frame = 0;
            if (!runs() || motionReduced()) return;
            if (now - last >= EVERY_MS) {
                const step = Math.min(.1, (now - last) / 1000);
                t += step; gone += step; last = now;
                draw();
            }
            frame = requestAnimationFrame(tick);
        };
        const go = () => {
            if (!runs()) return;
            draw();
            if (!frame && !motionReduced()) { last = performance.now(); frame = requestAnimationFrame(tick); }
        };
        wake.current = go;
        const put = (w: Water) => {
            drop();
            if (forced.matches) { w.dispose(); return; }
            water = w;
            w.canvas.style.cssText = `position:absolute;left:-${MARGIN}px;top:-${MARGIN}px;width:calc(100% + ${2 * MARGIN}px);height:calc(100% + ${2 * MARGIN}px);max-width:none`;
            at.append(w.canvas);
            go();
        };

        /** Can a course be started? Asked when the page opens and when the learner comes back to it. */
        const ask = async () => {
            if (asked || coming) return;
            asked = true;
            await fetchWater().finally(() => { asked = false; });
        };
        const fetchWater = async () => {
            const able = await api.getAIStatus().then(canStartCourse, () => false);
            if (!live) return;
            if (!able) { drop(); return; }
            if (water || forced.matches) return;
            const scene = await import('./water/scene').catch(() => null);
            if (!scene || !live || water || forced.matches) return;
            const made = scene.Water.in(document.createElement('canvas'), { page: { w: window.innerWidth, h: window.innerHeight }, dark: pageDark(), accent: pageAccent() });
            if (!made) return;
            scale = Math.min(window.devicePixelRatio || 1, 2);
            for (let tries = 0; live && !made.ready() && tries < 100; tries++) await new Promise((r) => setTimeout(r, 100));
            if (!live || !made.ready()) { made.dispose(); return; }
            made.place(over(), scale);
            // too slow a graphics card: a plain button
            if (made.cost({ t, gone, said: -1, from, home: boxOf(button) }) > FRAME_MS) made.dispose();
            else {
                put(made);
                // the button is on view already
                if (!motionReduced()) made.canvas.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 500, easing: 'ease-out' });
            }
        };
        let coming = false;
        const home = entryHome({
            button,
            take: (arrived: Arrived | null) => {
                coming = false;
                // skipped, or left before the server answered: asked for itself
                if (!arrived) { void ask(); return; }
                ({ t, gone, from, scale } = arrived);
                put(arrived.water);
            },
        });
        coming = home.coming;
        void ask();

        const back = () => { if (document.visibilityState === 'visible') { go(); void ask(); } };
        document.addEventListener('visibilitychange', back);
        const recoloured = () => { if (forced.matches) drop(); else void ask(); };
        forced.addEventListener('change', recoloured);
        const sight = new IntersectionObserver((all) => { seen = all[all.length - 1].isIntersecting; go(); });
        sight.observe(button);
        const size = new ResizeObserver(go);
        size.observe(button);
        // the theme, the accent, and motion switched on or off
        const theme = new MutationObserver(go);
        theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-motion'] });
        return () => {
            live = false;
            cancelAnimationFrame(frame);
            document.removeEventListener('visibilitychange', back);
            forced.removeEventListener('change', recoloured);
            sight.disconnect(); size.disconnect(); theme.disconnect();
            home.gone();
            drop();
        };
    }, []);

    return <span ref={host} data-living-water="" aria-hidden="true" className="absolute inset-0 -z-10 pointer-events-none" />;
}
