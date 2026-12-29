/** What a renderer throws where 3D cannot be drawn: the shell reads the first word and starts no repair. */
export const NO_WEBGL = 'NOWEBGL: this device or browser cannot draw 3D here (WebGL 2 is unavailable).';

/**
 * Whether this browser can draw a scene at all: no WebGL 2, no scene, and
 * nothing to repair. A yes is kept for the page load, a no asked again (a
 * context lost for a moment is not a browser without WebGL 2), and the
 * context opened to ask is given back at once: a browser keeps only so many,
 * and drops the oldest.
 */
let webgl2: boolean | null = null;
export function webgl2Missing(): boolean {
    if (webgl2 !== true) {
        try {
            const gl = document.createElement('canvas').getContext('webgl2');
            webgl2 = !!gl;
            gl?.getExtension('WEBGL_lose_context')?.loseContext();
        } catch {
            webgl2 = false;
        }
    }
    return !webgl2;
}
