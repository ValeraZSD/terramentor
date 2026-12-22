/** The faces nearly every formula is set in: letters, digits and signs. */
const FACES = ['1em KaTeX_Main', 'italic 1em KaTeX_Math'];
/** Text is worth more than its last two fonts on a slow connection. */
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
