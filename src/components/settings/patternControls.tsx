import { RotateCcw } from 'lucide-react';
import Slider from '../ui/Slider';
import { IconButton } from '../ui/Button';
import type { PatternColour } from '../../utils/pagePattern';

/** The pieces Settings → Background and its design editor share: a slider
 *  line and a colour switch's chip, one shape on both screens. */

export const LABEL = 'shrink-0 text-sm text-normal';

/** One slider line: its name, the track, the number and a way back to the
 *  default, the same on every line so their tracks share both ends. The number
 *  is the slider's own (0 to 100), with `unit` after it where one means
 *  something (degrees). Its box is as wide as the longest number the line can
 *  show and no wider, so it reads as the track's; `room` is that length for a
 *  group whose lines differ, or their tracks would end in different places. */
export function SliderLine({ stacked, name, label, min, max, step, value, fallback, onChange, resetLabel, unit = '', room, glide = true }: {
    stacked: boolean; name: string; label: string; min: number; max: number; step: number;
    value: number; fallback: number; onChange: (v: number) => void; resetLabel: string; unit?: string; room?: number; glide?: boolean;
}) {
    const said = `${value}${unit}`;
    const chars = room ?? Math.max(...[min, max].map(n => `${n}${unit}`.length));
    return (
        <div className={stacked ? 'space-y-1' : 'contents'}>
            <span aria-hidden="true" className={LABEL}>{name}</span>
            {/* With large text the number and the reset go under the track. */}
            <div className="flex flex-wrap items-center gap-3 min-w-0">
                <Slider
                    min={min} max={max} step={step} value={value}
                    // The thumb and the page behind slide with the hand; the
                    // number and what is saved stay on the stops.
                    glide={glide}
                    onChange={onChange}
                    label={label}
                    valueText={said}
                    className="flex-1 min-w-[6rem]"
                />
                <span className="ms-auto flex shrink-0 items-center gap-3">
                    <span aria-hidden="true" data-slider-value="" style={{ width: `${chars}ch` }} className="shrink-0 text-end text-sm tabular-nums text-normal">{said}</span>
                    <IconButton
                        variant="neutral"
                        onClick={() => onChange(fallback)}
                        disabled={value === fallback}
                        label={resetLabel}
                        icon={<RotateCcw className="w-4 h-4" aria-hidden="true" />}
                    />
                </span>
            </div>
        </div>
    );
}

/** A segment's word with a small square of what it paints: one colour, or
 *  the four-corner blend drawn the way the page draws it. */
export function Chip({ label, paint }: { label: string; paint: string | CornerLayers }) {
    return (
        <span className="inline-flex items-center gap-2">
            <span
                aria-hidden="true"
                className="relative w-4 h-4 rounded shrink-0 overflow-hidden ring-1 ring-inset ring-strong"
                style={{ background: typeof paint === 'string' ? paint : paint.bottom }}
            >
                {typeof paint !== 'string' && <TopLayer paint={paint.top} />}
            </span>
            {/* One line: a label that does not fit makes the switch stand its
                segments apart (SegmentedControl), never breaks inside one. */}
            <span className="whitespace-nowrap">{label}</span>
        </span>
    );
}

export interface CornerLayers { top: string; bottom: string }

/** The four-corner blend as CSS: the bottom edge's colours, under the top
 *  edge's fading out downwards (the same blend the page draws in SVG). Left
 *  and right are the page's own, in every writing direction. */
export function cornerLayers(corners: PatternColour['corners']): CornerLayers {
    const [tl, tr, br, bl] = corners;
    return {
        top: `linear-gradient(to right, ${tl}, ${tr})`,
        bottom: `linear-gradient(to right, ${bl}, ${br})`,
    };
}

/** The top edge's colours, fading out downwards over the bottom edge's. */
export function TopLayer({ paint }: { paint: string }) {
    const fade = 'linear-gradient(to bottom, #000, transparent)';
    return <span aria-hidden="true" className="absolute inset-0" style={{ background: paint, maskImage: fade, WebkitMaskImage: fade }} />;
}
