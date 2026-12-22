/** The faces nearly every formula is set in: letters, digits and signs, and the
 *  large sizes. An integral sign or a tall bracket has no other face to be
 *  drawn in meanwhile: it is a gap in the formula until its own arrives.
 *  `tools/vite-plugin-sw.mjs` keeps the same ones for offline. */
const FACES = ['1em KaTeX_Main', 'italic 1em KaTeX_Math', '1em KaTeX_Size1', '1em KaTeX_Size2', '1em KaTeX_Size3', '1em KaTeX_Size4'];
/** Text is worth more than its last fonts on a slow connection. */
const PATIENCE_MS = 1500;

/**
 * Resolves once KaTeX's main faces can be drawn with, or after `PATIENCE_MS`.
 * Call it after KaTeX's stylesheet has loaded; before, the faces have no names.
 */
export async function mathFonts(): Promise<void> {
    if (typeof document === 'undefined' || !document.fonts?.load) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
        Promise.all(FACES.map(face => document.fonts.load(face))).catch(() => undefined),
        new Promise((resolve) => { timer = setTimeout(resolve, PATIENCE_MS); }),
    ]);
    clearTimeout(timer);
}
