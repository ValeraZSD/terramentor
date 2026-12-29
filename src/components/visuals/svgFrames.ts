/**
 * Frames of an animated SVG, as still pictures.
 *
 * A browser will not rasterize a live, animated SVG element, and an SVG
 * loaded into an <img> runs its own clock from zero — so "the frame at
 * t = 3.2s" cannot be asked for directly. But SMIL allows a NEGATIVE begin:
 * an animation that began 3.2 seconds before the document started is, at the
 * document's time zero, exactly where it would be at 3.2s. So each frame is
 * its own document — the scene with every `begin` shifted by -t — drawn to a
 * canvas the instant it loads. The browser does the SMIL; nothing here
 * re-implements values/keyTimes/keySplines/mpath.
 *
 * Shared by the GIF export (src/utils/exportVisual.ts) and the animation
 * renderer's motion probe, which is why it carries no encoder.
 */
import { parseClockSeconds, parseViewBox } from './svgLabelFit';

/**
 * Marks a part of a live drawing that only answers a pointer or a key (the
 * graph's key-point dots): it is hidden by page CSS, which a saved file loses.
 */
export const SCREEN_ONLY_ATTR = 'data-screen-only';

/** A copy of the drawing for a file, without its screen-only parts. */
export function cloneForFile(svg: SVGSVGElement): SVGSVGElement {
    const clone = svg.cloneNode(true) as SVGSVGElement;
    for (const el of Array.from(clone.querySelectorAll(`[${SCREEN_ONLY_ATTR}]`))) el.remove();
    return clone;
}

/**
 * The scene as it stands `t` seconds into its loop, as a standalone SVG
 * document string. An `indefinite` or event/syncbase begin is left alone
 * (nothing here starts those, so the scene never shows them either).
 */
export function svgDocumentAtTime(svg: SVGSVGElement, t: number, width: number, height: number): string {
    const clone = cloneForFile(svg);
    for (const a of Array.from(clone.querySelectorAll('animate, animateTransform, animateMotion, set'))) {
        const raw = a.getAttribute('begin');
        const parts = String(raw ?? '0s').split(';').map(s => s.trim()).filter(Boolean);
        const shifted = parts.map(p => {
            const secs = parseClockSeconds(p);
            return secs == null ? p : `${(secs - t).toFixed(3)}s`;
        });
        a.setAttribute('begin', shifted.join('; ') || `${(-t).toFixed(3)}s`);
    }
    // The renderer's pause rule and its play/pause class have no place in a file.
    clone.classList.remove('vb-anim-paused');
    clone.removeAttribute('class');
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(width));
    clone.setAttribute('height', String(height));
    dropScreenStyle(clone);
    return new XMLSerializer().serializeToString(clone);
}

/**
 * A file keeps the page's colours a drawing names (palette.ts themeSvgColors
 * writes them on the root) and nothing else of its on-screen style: without
 * them var(--w-fg) fills black and a var(--w-muted) line is not drawn at all.
 */
export function dropScreenStyle(clone: SVGSVGElement): void {
    const kept = Array.from(clone.style).filter((name) => name.startsWith('--w-')).map((name) => [name, clone.style.getPropertyValue(name)]);
    clone.removeAttribute('style');
    for (const [name, value] of kept) clone.style.setProperty(name, value);
}

export function loadSvgImage(doc: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([doc], { type: 'image/svg+xml;charset=utf-8' }));
        const img = new Image();
        img.onload = () => { resolve(img); setTimeout(() => URL.revokeObjectURL(url), 0); };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('the drawing could not be rasterized.')); };
        img.src = url;
    });
}

/** Pixel size of the picture for a requested width, from the viewBox's aspect. */
export function pictureSize(svg: SVGSVGElement, width: number): { w: number; h: number } {
    const vb = parseViewBox(svg.getAttribute('viewBox'));
    const aspect = vb ? vb.h / vb.w : 0.6;
    const w = Math.max(160, Math.round(width));
    return { w, h: Math.max(60, Math.round(w * aspect)) };
}

/** One frame of an animation as an image source, `t` seconds into the loop. */
export async function previewFrame(svg: SVGSVGElement, width: number, t = 0): Promise<{ img: HTMLImageElement; w: number; h: number }> {
    const { w, h } = pictureSize(svg, width);
    const img = await loadSvgImage(svgDocumentAtTime(svg, t, w, h));
    return { img, w, h };
}

/** Does the scene animate by CSS (`@keyframes`, `animation`, `animation-name`)? */
export function hasCssAnimation(svg: Element): boolean {
    const css = Array.from(svg.querySelectorAll('style')).map(s => s.textContent ?? '').join('\n')
        + Array.from(svg.querySelectorAll('[style]')).map(e => e.getAttribute('style') ?? '').join('\n');
    return /@keyframes|animation(-name)?\s*:/.test(css);
}

/**
 * Does anything in this scene move at all?
 *
 * Samples a few instants of the loop at thumbnail size and compares the
 * pixels. A scene whose every frame is identical is not a subtle animation,
 * it is a broken one — every SMIL element in it is being ignored — and until
 * now that rendered as a perfectly good still picture with pause and replay
 * buttons under it. Returns null when the probe itself could not run (an
 * image that will not decode), so a probe failure never blocks a render.
 *
 * Only SMIL can be shifted in time: a CSS `@keyframes` animation, which the
 * sanitizer accepts, is drawn at its time zero in every frame. So a scene
 * with no SMIL is not probed (null), and identical frames in a scene that
 * also has CSS animation prove nothing (null, not false).
 */
export async function probeMotion(svg: SVGSVGElement, loopSeconds: number): Promise<boolean | null> {
    return (await probeFrames(svg, loopSeconds)).moves;
}

/** The instants of the loop the probe looks at, as shares of it. */
const PROBE_SHARES = [0, 0.3, 0.55, 0.8];

/**
 * The motion probe's frames, read twice: does anything move (`moves`, as
 * `probeMotion` says it), and which instant shows the most of the scene
 * (`poster`, seconds into the loop).
 *
 * A drawing held still before the reader presses Play is held on `poster`.
 * Its time zero is often the emptiest moment of all: a scene that draws
 * itself in, a curve that grows, a label that fades up. "Most of the scene"
 * is ink: pixels that differ from the corner pixel, which is the scene's
 * background or the transparent page. The earliest frame within 5% of the
 * most ink wins, so a scene that only moves things around keeps its start.
 * A scene animated by CSS cannot be shifted in time here, so it is held at
 * its start (0), as it is when the probe cannot run.
 */
export async function probeFrames(svg: SVGSVGElement, loopSeconds: number): Promise<{ moves: boolean | null; poster: number }> {
    const hasSmil = svg.querySelector('animate, animateTransform, animateMotion, set') != null;
    if (!hasSmil) return { moves: null, poster: 0 };
    const hasCss = hasCssAnimation(svg);
    try {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return { moves: null, poster: 0 };
        const { w, h } = pictureSize(svg, 160);
        canvas.width = w;
        canvas.height = h;
        let first: Uint8ClampedArray | null = null;
        let moves = false;
        const ink: number[] = [];
        const differs = (a: Uint8ClampedArray, i: number, b: Uint8ClampedArray, j: number) =>
            Math.abs(a[i] - b[j]) + Math.abs(a[i + 1] - b[j + 1]) + Math.abs(a[i + 2] - b[j + 2]) + Math.abs(a[i + 3] - b[j + 3]) > 24;
        for (const share of PROBE_SHARES) {
            const img = await loadSvgImage(svgDocumentAtTime(svg, share * loopSeconds, w, h));
            ctx.clearRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            const data = ctx.getImageData(0, 0, w, h).data;
            let drawn = 0;
            for (let i = 0; i < data.length; i += 4) {
                if (differs(data, i, data, 0)) drawn++;
                if (first && !moves && differs(data, i, first, i)) moves = true;
            }
            ink.push(drawn);
            if (!first) first = data;
        }
        const most = Math.max(...ink);
        const at = hasCss || most === 0 ? 0 : ink.findIndex(n => n >= most * 0.95);
        return { moves: moves ? true : hasCss ? null : false, poster: PROBE_SHARES[Math.max(0, at)] * loopSeconds };
    } catch {
        return { moves: null, poster: 0 };
    }
}
