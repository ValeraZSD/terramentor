import { useEffect, useRef } from 'react';
import { Mic, MicOff, Pause } from 'lucide-react';
import { talkMode, useTalk } from './talk';
import { drawOrb, onTalkFrame, openCanvas, ORB_ROOM, readColours, type OrbMemory } from './talkMotion';

const SPILL = `${-(ORB_ROOM - 1) * 50}%`;
const ROOM = `${ORB_ROOM * 100}%`;

/**
 * The running talk as one picture: who is speaking, from which way its waves
 * go, and whether the microphone is on, from its mark. Only a picture: the
 * control it stands in carries the words. Drawn outside React (`talkMotion`).
 */
export default function TalkOrb({ size, place, beside = false }: {
    /** Across, in rem: it grows with the interface. */
    size: number;
    /** `way`: on the control that floats over the page; `bar`: in the talk itself. The flight goes from one to the other (TalkGuide). */
    place?: 'way' | 'bar';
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
            if (canvas) drawOrb(canvas.c, canvas.w, f, colours(), memory, beside);
        });
    }, [beside]);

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
