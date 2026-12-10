import { InputHTMLAttributes, KeyboardEvent, useEffect, useRef, useState } from 'react';
import { cx } from './vocabulary';
import { useSettingHint } from './settingHint';
import { motionReduced } from '../../utils/accessibility';
import { glideSettled, glideStep } from '../../utils/glide';
import { inlineArrow } from '../../utils/direction';

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange' | 'className'> {
    value: number;
    min: number;
    max: number;
    step?: number;
    onChange: (next: number) => void;
    /** Accessible name. Required — a slider with no name announces only a number. */
    label: string;
    /** Spoken instead of the raw number ("120 percent" rather than "120"). */
    valueText?: string;
    className?: string;
    /** The thumb moves smoothly instead of hopping from stop to stop: under a
     *  pointer it follows the hand, and `onChange` gets every value in between
     *  so what it controls can follow too; on release, and on a key or a
     *  change from outside, it springs to the stop. The value it comes to rest
     *  on, and every value a key or a release sends, is still a stop. */
    glide?: boolean;
}

/**
 * The app's range slider. Everything visual lives in `.app-slider`
 * (`src/index.css`), which explains why; this only computes the fill stop and
 * keeps the platform's keyboard behaviour intact.
 *
 * That keyboard behaviour is deliberately unchanged: ←/↓ and →/↑ step by
 * `step`, PageUp/PageDown jump by a tenth of the range, Home/End go to the
 * ends. Without `glide` the browser does it. With `glide` the element has to
 * take any value (a range input rounds its value to its step, so a thumb on its
 * way between two stops would hop to one), and the browser would then step by
 * 1, so `stepKey` does the same keys with the same steps itself.
 */
export default function Slider({ value, min, max, step = 1, onChange, label, valueText, className, glide = false, onKeyDown, onPointerDown, ...rest }: Props) {
    const thumb = useGlidingThumb(glide, value);
    const pct = max > min ? ((thumb.at - min) / (max - min)) * 100 : 0;
    const rowHint = useSettingHint();
    const snap = (n: number) => Math.min(max, Math.max(min, min + Math.round((n - min) / step) * step));

    // A release ends the drag wherever the pointer is by then (off the track,
    // off the window), and the thumb springs to the stop nearest where it was
    // let go. The release is listened for from the press itself, not from an
    // effect after the next render, so a press and release quicker than a
    // render still end the drag.
    const latest = useRef({ onChange, snap, thumb });
    latest.current = { onChange, snap, thumb };
    const ending = useRef<(() => void) | null>(null);
    const listenForRelease = () => {
        if (ending.current) return;
        const end = () => {
            window.removeEventListener('pointerup', end);
            window.removeEventListener('pointercancel', end);
            ending.current = null;
            const { onChange: send, snap: toStop, thumb: t } = latest.current;
            const at = t.heldAt();
            t.release();
            if (at !== null) send(toStop(at));
        };
        ending.current = end;
        window.addEventListener('pointerup', end);
        window.addEventListener('pointercancel', end);
    };
    // Going away mid-drag (the page closed under the hand): the listeners go,
    // and what the slider controls still gets the stop.
    useEffect(() => () => { ending.current?.(); }, []);

    return (
        <input
            type="range"
            min={min}
            max={max}
            step={glide ? 'any' : step}
            value={thumb.at}
            onPointerDown={e => {
                onPointerDown?.(e);
                if (glide && e.button === 0) { thumb.hold(thumb.at); listenForRelease(); }
            }}
            onKeyDown={e => {
                onKeyDown?.(e);
                if (!glide || e.defaultPrevented) return;
                const next = stepKey(e, value, min, max, step);
                if (next === null) return;
                e.preventDefault();
                if (next !== value) onChange(next);
            }}
            onChange={e => {
                const n = Number(e.target.value);
                if (!glide) { onChange(n); return; }
                // The keys are handled above. A held pointer is followed. Any
                // other change (a screen reader's swipe) goes to a stop, and at
                // least one stop in its direction: with step="any" a swipe moves
                // the value by a hundredth of the range, which would round back
                // to where it was. At an end there is nowhere to go: nothing is sent.
                if (thumb.heldAt() !== null) { thumb.hold(n); onChange(n); return; }
                const to = snap(n);
                const next = to !== value ? to : Math.min(max, Math.max(min, value + Math.sign(n - value) * step));
                if (next !== value) onChange(next);
            }}
            aria-label={label}
            aria-valuetext={valueText}
            aria-describedby={rowHint}
            style={{ ['--fill' as string]: `${pct}%` }}
            className={cx('app-slider', className)}
            {...rest}
        />
    );
}

/** The stop a key moves a slider to, from the stop it is on, as the browser
 *  does it for a range input: arrows one step (→ is down in a right-to-left
 *  layout), PageUp/PageDown a tenth of the range but at least one step,
 *  Home/End the ends. Null for any other key, and for a key held with Alt,
 *  Ctrl or Meta, which stays the browser's and the system's (Alt+← is Back). */
function stepKey(e: KeyboardEvent<HTMLInputElement>, value: number, min: number, max: number, step: number): number | null {
    if (e.altKey || e.ctrlKey || e.metaKey) return null;
    const big = Math.max(step, Math.round((max - min) / 10 / step) * step);
    let next: number;
    switch (inlineArrow(e.key, e.currentTarget)) {
        case 'ArrowUp': next = value + step; break;
        case 'ArrowDown': next = value - step; break;
        case 'ArrowRight': next = value + step; break;
        case 'ArrowLeft': next = value - step; break;
        case 'PageUp': next = value + big; break;
        case 'PageDown': next = value - big; break;
        case 'Home': next = min; break;
        case 'End': next = max; break;
        default: return null;
    }
    return Math.min(max, Math.max(min, next));
}

/** Where a gliding thumb is drawn: under the pointer while held, else on its
 *  way to `value` on the spring the page behind uses (`utils/glide.ts`). */
function useGlidingThumb(on: boolean, value: number) {
    const [shown, setShown] = useState(value);
    const [held, setHeld] = useState<number | null>(null);
    // Also kept outside state: the input event of a press can come before the
    // render that the press's own hold() asked for.
    const heldNow = useRef<number | null>(null);
    const pos = useRef({ value, velocity: 0 });
    useEffect(() => {
        if (!on || held !== null) return;
        if (motionReduced()) { pos.current = { value, velocity: 0 }; setShown(value); return; }
        let frame = 0, last = performance.now();
        const tick = (now: number) => {
            const next = glideStep(pos.current, value, (now - last) / 1000);
            last = now;
            pos.current = glideSettled(next, value) ? { value, velocity: 0 } : next;
            setShown(pos.current.value);
            if (pos.current.value !== value) frame = requestAnimationFrame(tick);
        };
        if (pos.current.value !== value) frame = requestAnimationFrame(tick);
        else setShown(value);
        return () => cancelAnimationFrame(frame);
    }, [on, value, held]);
    return {
        at: on ? (held ?? shown) : value,
        held,
        heldAt: () => heldNow.current,
        /** Hold the thumb at a pointer's value. */
        hold(n: number) { heldNow.current = n; pos.current = { value: n, velocity: 0 }; setHeld(n); },
        /** Let go: it glides from where it was held (drawn there until the
         *  first frame of the glide, never back where it was before the drag). */
        release() { if (heldNow.current !== null) setShown(heldNow.current); heldNow.current = null; setHeld(null); },
    };
}
