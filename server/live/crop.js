// A closer look for the live teacher: the newest frame of the shared window,
// cut to the box the teacher named (0 to 1000 across the picture) and
// enlarged so small text reads at the engine's resolution.

/** The long edge of a close-up. */
const CLOSE_UP_EDGE = 1024;
/** Never enlarge more than this: past it the pixels only get bigger. */
const MAX_SCALE = 4;
/** The widest or tallest frame taken. The page sends at most 1600 px; a few
 *  hundred bytes of JPEG can claim 65535 x 65535, which would take gigabytes
 *  to decode for a closer look (4096 x 4096 decodes to 64 MB). */
export const MAX_FRAME_EDGE = 4096;

/** Start-of-frame markers (baseline, progressive, lossless, arithmetic); C4, C8 and CC are other segments. */
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/**
 * The size a JPEG says it has, from its start-of-frame header, without decoding
 * it; null when no header is found before the picture data.
 * @param {Buffer} jpeg
 * @returns {{ width: number, height: number } | null}
 */
export function jpegSize(jpeg) {
    let i = 2;
    while (i + 3 < jpeg.length) {
        if (jpeg[i] !== 0xff) return null;
        const marker = jpeg[i + 1];
        if (marker === 0xff) { i++; continue; } // fill byte
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
        if (marker === 0xd9 || marker === 0xda) return null; // end, or the picture data
        const length = jpeg.readUInt16BE(i + 2);
        if (SOF.has(marker)) {
            if (i + 9 > jpeg.length) return null;
            return { height: jpeg.readUInt16BE(i + 5), width: jpeg.readUInt16BE(i + 7) };
        }
        if (length < 2) return null;
        i += 2 + length;
    }
    return null;
}

/**
 * @param {Buffer} jpeg
 * @param {{ top: number, left: number, bottom: number, right: number }} box
 * @returns {Promise<Buffer>}
 */
export async function cropFrame(jpeg, box) {
    const size = jpegSize(jpeg);
    if (!size || size.width > MAX_FRAME_EDGE || size.height > MAX_FRAME_EDGE) throw new Error('not a frame that can be enlarged');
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
