import { useState, type CSSProperties, type SyntheticEvent } from 'react';
import { barSides, meanColour, rgbCss } from '../utils/photoFill';

/** Pixels read for the fill colour: the photo drawn this many pixels on its long side. */
const SAMPLE = 64;

/** The photo's mean colour, read at SAMPLE size, or null when the browser will not hand the pixels over. */
function photoColour(img: HTMLImageElement): string | null {
    const long = Math.max(img.naturalWidth, img.naturalHeight);
    if (!long) return null;
    const w = Math.max(1, Math.round(img.naturalWidth * SAMPLE / long));
    const h = Math.max(1, Math.round(img.naturalHeight * SAMPLE / long));
    try {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0, w, h);
        const c = meanColour(ctx.getImageData(0, 0, w, h).data, w, 0, 0, w, h);
        return c ? rgbCss(c) : null;
    } catch {
        return null;
    }
}

/**
 * One photo in a tile of a set shape (`tile`, width / height). A photo of
 * (nearly) the tile's shape fills it; any other is shown whole, and the bars
 * beside or above it take the photo's mean colour (grey until it is read).
 * Keyed by its source where it is used, so a new photo starts afresh.
 */
export function PhotoTile({ src, alt, width, height, tile, onError }: {
    src: string; alt: string; width: number | null; height: number | null; tile: number;
    onError?: () => void;
}) {
    const known = width && height && width > 0 && height > 0 ? width / height : null;
    const [ratio, setRatio] = useState<number | null>(known);
    const [colour, setColour] = useState<string | null>(null);
    const sides = ratio ? barSides(ratio, tile) : null;

    const onLoad = (e: SyntheticEvent<HTMLImageElement>) => {
        const img = e.currentTarget;
        const shape = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : null;
        if (shape && !known) setRatio(shape);
        if (shape && barSides(shape, tile)) setColour(photoColour(img));
    };

    // In dark theme the colour is taken a fifth of the way to black, so a
    // bright photo's fill does not glow against the dark page.
    const painted = !!(sides && colour);
    const fills = ratio !== null && sides === null;
    return (
        // Capped by width, never by height, so the tile keeps the shape its bars were worked out for.
        <div style={{ aspectRatio: tile, maxWidth: `calc(min(28rem, 55vh) * ${tile})`, ...(painted ? { '--fill': colour } as CSSProperties : {}) }}
            className={`w-full overflow-hidden rounded-xl flex items-center justify-center ${painted
                ? 'bg-[color:var(--fill)] dark:bg-[color:color-mix(in_srgb,var(--fill)_80%,black)]'
                : 'bg-slate-200 dark:bg-slate-800'}`}>
            <img
                src={src}
                alt={alt}
                width={width && width > 0 ? width : undefined}
                height={height && height > 0 ? height : undefined}
                decoding="async"
                onLoad={onLoad}
                onError={onError}
                className={fills ? 'block h-full w-full object-cover' : 'block w-auto h-auto max-w-full max-h-full'}
            />
        </div>
    );
}
