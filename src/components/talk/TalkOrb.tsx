import { useEffect, useRef } from 'react';
import { Mic, MicOff, Pause } from 'lucide-react';
import { talkMode, useTalk } from './talk';
import { drawEdge, drawOrb, onTalkFrame, openCanvas, ORB_ROOM, readColours, type OrbMemory } from './talkMotion';

const SPILL = `${-(ORB_ROOM - 1) * 50}%`;
const ROOM = `${ORB_ROOM * 100}%`;

/**
 * The running talk as one picture: who is speaking, from which way its waves
 * go, and whether the microphone is on, from its mark. Only a picture: the
 * control it stands in carries the words. Drawn outside React (`talkMotion`).
 */
export default function TalkOrb({ size, place, over = false, beside = false }: {
    /** Across, in rem: it grows with the interface. */
    size: number;
    /** `way`: on a button that leads to the talk; `bar`: in the talk itself. The flight goes from one to the other (TalkGuide). */
    place?: 'way' | 'bar';
    /** A word stands right under it. */
    over?: boolean;
    /** Words stand right beside it. */
    beside?: boolean;
}) {
    const mode = useTalk(talkMode);
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        const colours = readColours(el);
        const memory: OrbMemory = { motes: [], loud: false };
        return onTalkFrame(f => {
            const canvas = openCanvas(el);
            if (canvas) drawOrb(canvas.c, canvas.w, f, colours(), memory, { over, beside });
        });
    }, [over, beside]);

    // Speaking and thinking are drawn with the orb, live.
    const mark = mode === 'paused' ? 'pause' : mode === 'mic-off' ? 'off' : mode === 'speaking' || mode === 'thinking' || mode === 'looking' ? null : 'mic';
    const filled = mode !== 'paused' && mode !== 'mic-off' && mode !== 'starting' && mode !== 'reconnecting';
    const icon = (shown: boolean) => `absolute h-1/2 w-1/2 transition-opacity duration-200 ${shown ? '' : 'opacity-0'}`;
    return (
        <span data-talk-orb={place} data-talk-mode={mode} aria-hidden="true"
            className={`relative grid shrink-0 place-items-center ${filled ? 'text-on-accent' : 'text-secondary'}`} style={{ width: `${size}rem`, height: `${size}rem` }}>
            <canvas ref={ref} className="pointer-events-none absolute max-w-none" style={{ insetInlineStart: SPILL, top: SPILL, width: ROOM, height: ROOM }} />
            <Mic className={icon(mark === 'mic')} />
            <MicOff className={icon(mark === 'off')} />
            <Pause className={icon(mark === 'pause')} />
        </span>
    );
}

/**
 * The edge of the bar the orb stands in, alive: it carries the voice along the
 * bar, away from the orb or toward it, and lies flat in silence. Takes no press
 * and no room; its parent is the bar, whose colours it draws in. `over`: drawn
 * in a page that lies over the bar's edge instead, on that bar's border.
 */
export function TalkEdge({ side, over = false }: { side: 'top' | 'bottom'; over?: boolean }) {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        const colours = readColours(el);
        return onTalkFrame(f => {
            const canvas = openCanvas(el);
            // Looked up each time: the bar leaves for the keyboard and comes back as a new one.
            const bar = over ? document.querySelector<HTMLElement>('[data-phone-nav]') : el.parentElement;
            // A task row stands between the page and the bar: the bar's own edge is in sight then.
            if (!bar || (over && bar.getBoundingClientRect().top > el.getBoundingClientRect().bottom)) return;
            const orb = bar.querySelector('[data-talk-orb="way"]')?.getBoundingClientRect();
            if (!canvas || !orb?.width) return;
            const x = orb.left + orb.width / 2 - el.getBoundingClientRect().left;
            drawEdge(canvas.c, canvas.w, canvas.h, f, colours(bar), { x, rise: side === 'top' ? 7 : 0, down: side === 'bottom' });
        });
    }, [side, over]);
    return <canvas ref={ref} data-talk-edge="" data-side={side} aria-hidden="true" className={`pointer-events-none absolute inset-x-0 z-10 w-full ${over ? '-bottom-px h-5' : side === 'top' ? 'bottom-full h-5' : 'top-full h-3'}`} />;
}
