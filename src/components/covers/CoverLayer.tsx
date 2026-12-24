import { useId, type CSSProperties } from 'react';
import { coverState, type Cover, type CardCovers } from '../../utils/covers';

/**
 * The covers of a picture, drawn over it on a card. It fills the element it
 * sits in, which must be exactly the picture: covers are in fractions of it.
 *
 * The part asked about is the photo marks' yellow with a "?" in it, in a dark
 * rim that shows on any picture; the others are one pale, flat colour, so the
 * eye goes to the question. Never a blur: it read as a picture still loading.
 * The colours are the picture's, not the theme's (`--photo-mark*`, `--cover*`
 * in index.css), and a forced palette leaves them: a cover it repainted clear
 * would give the answer away.
 *
 * On the answer side a press on a cover lifts it (`onLift`). It is a pointer's
 * shortcut only: the button under the picture lifts them all, for a keyboard
 * and a screen reader, which gets the covers in words (`CoverFace`).
 */
export default function CoverLayer({ covers, flipped, lifted, onLift }: {
    covers: CardCovers;
    flipped: boolean;
    /** Covers taken off by the learner: their numbers, or all of them. */
    lifted?: ReadonlySet<number> | 'all';
    onLift?: (n: number) => void;
}) {
    // Drawn in the picture's own shape, so a circle stays round and a turned box square.
    const w = 1000, h = Math.round(1000 * (covers.h && covers.w ? covers.h / covers.w : 0.75));
    const held = (px: number): CSSProperties => ({ strokeWidth: `calc(${px}px / var(--mark-zoom, 1))` });
    // The question's rim lies outside its part: on a small label a rim drawn over the edge hid the
    // label it was there to show.
    const outside = `${useId()}-outside`;
    const off = (n: number) => flipped && (lifted === 'all' || !!lifted?.has(n));
    const drawn = covers.shapes
        .map((shape, i) => ({ shape, i, state: coverState(shape, covers, flipped) }))
        .filter(c => c.state && !(c.state === 'covered' && off(c.shape.n)));
    // The asked part is drawn last: a neighbour's cover never lies over it.
    const covered = drawn.filter(c => c.state === 'covered');
    const open = drawn.filter(c => c.state !== 'covered');
    return (
        <svg data-cover-layer aria-hidden="true" focusable="false" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none"
            className="pointer-events-none absolute inset-0 h-full w-full select-none overflow-visible forced-color-adjust-none">
            <mask id={outside} maskUnits="userSpaceOnUse" x={-w} y={-h} width={3 * w} height={3 * h}>
                <rect x={-w} y={-h} width={3 * w} height={3 * h} fill="white" />
                {open.map(({ shape, i }) => <CoverShape key={i} shape={shape} w={w} h={h} fill="black" />)}
            </mask>
            {/* On the answer side a neighbour's cover is cut where it lies over the answer. */}
            <g mask={flipped ? `url(#${outside})` : undefined}>
                {covered.map(({ shape, i }) => (
                    <CoverShape key={i} shape={shape} w={w} h={h} data-cover="covered"
                        fill="rgb(var(--cover))" stroke="rgb(var(--cover-edge))" vectorEffect="non-scaling-stroke" style={held(1)}
                        className={onLift && flipped ? 'pointer-events-auto cursor-pointer' : undefined}
                        onClick={onLift && flipped ? e => { e.stopPropagation(); onLift(shape.n); } : undefined} />
                ))}
            </g>
            {open.map(({ shape, i, state }) => {
                const asked = state === 'asked';
                const [x0, y0, x1, y1] = shape.at;
                const size = Math.min((y1 - y0) * h * 0.8, (x1 - x0) * w * 0.8, 90);
                return (
                    <g key={i} data-cover={state!}>
                        {asked && <CoverShape shape={shape} w={w} h={h} fill="rgb(var(--photo-mark))" />}
                        {/* Half of each line is masked away, so it shows at half its width. */}
                        <g mask={`url(#${outside})`}>
                            <CoverShape shape={shape} w={w} h={h} fill="none" stroke="rgb(var(--photo-mark-dark))"
                                strokeLinejoin="round" vectorEffect="non-scaling-stroke" style={held(asked ? 5 : 9)} />
                            {!asked && <CoverShape shape={shape} w={w} h={h} fill="none" stroke="rgb(var(--photo-mark))" strokeLinejoin="round" vectorEffect="non-scaling-stroke" style={held(6)} />}
                        </g>
                        {asked && (
                            <text x={(x0 + x1) / 2 * w} y={(y0 + y1) / 2 * h} fontSize={size} fontWeight={700} textAnchor="middle" dominantBaseline="central" fill="rgb(var(--photo-mark-dark))">?</text>
                        )}
                    </g>
                );
            })}
        </svg>
    );
}

/** One cover's outline, in a drawing `w` by `h`. */
export function CoverShape({ shape, w, h, ...rest }: { shape: Cover; w: number; h: number } & Omit<React.SVGProps<SVGElement>, 'ref' | 'points'>) {
    const props = rest as Record<string, unknown>;
    if (shape.kind === 'polygon' && shape.points) {
        return <polygon points={shape.points.map(([x, y]) => `${x * w},${y * h}`).join(' ')} {...props} />;
    }
    const [x0, y0, x1, y1] = shape.at;
    const cx = (x0 + x1) / 2 * w, cy = (y0 + y1) / 2 * h;
    const turn = shape.angle ? { transform: `rotate(${shape.angle} ${cx} ${cy})` } : {};
    return shape.kind === 'circle'
        ? <ellipse cx={cx} cy={cy} rx={(x1 - x0) / 2 * w} ry={(y1 - y0) / 2 * h} {...turn} {...props} />
        : <rect x={x0 * w} y={y0 * h} width={(x1 - x0) * w} height={(y1 - y0) * h} rx={6} {...turn} {...props} />;
}
