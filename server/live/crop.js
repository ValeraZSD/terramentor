// A closer look for the live teacher: the newest frame of the shared window,
// cut to the box the teacher named (0 to 1000 across the picture) and
// enlarged so small text reads at the engine's resolution.

/** The long edge of a close-up. */
const CLOSE_UP_EDGE = 1024;
/** Never enlarge more than this: past it the pixels only get bigger. */
const MAX_SCALE = 4;

/**
 * @param {Buffer} jpeg
 * @param {{ top: number, left: number, bottom: number, right: number }} box
 * @returns {Promise<Buffer>}
 */
export async function cropFrame(jpeg, box) {
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const img = await loadImage(jpeg);
    const sx = Math.floor(img.width * box.left / 1000);
    const sy = Math.floor(img.height * box.top / 1000);
    const sw = Math.max(1, Math.ceil(img.width * (box.right - box.left) / 1000));
    const sh = Math.max(1, Math.ceil(img.height * (box.bottom - box.top) / 1000));
    const scale = Math.min(MAX_SCALE, CLOSE_UP_EDGE / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    const canvas = createCanvas(w, h);
    canvas.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
    return canvas.encode('jpeg', 88);
}
