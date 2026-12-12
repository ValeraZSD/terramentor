/**
 * A picture made ready to attach, in the browser, before it is uploaded.
 *
 *   - A phone photo is redrawn as a JPEG no larger than `MAX_EDGE` on its
 *     long edge. Three things come of that: a 12-megapixel photo uploads as a
 *     few hundred kilobytes instead of several megabytes; the photo's own
 *     rotation is baked in (`imageOrientation: 'from-image'`), where a model
 *     reading the raw bytes would read a sideways page sideways; and the
 *     camera's metadata — the place it was taken — is not sent anywhere.
 *   - A HEIC photo copied off an iPhone is converted the same way when the
 *     browser can draw it (Safari can); when it cannot, the caller refuses it
 *     with the reason, because no model here is sent HEIC.
 *   - A screenshot (PNG, WebP) small enough is sent untouched, so its text
 *     stays sharp; a GIF is never redrawn (that would drop its frames).
 *
 * Returns null when the browser cannot draw the picture at all.
 */
export const MAX_EDGE = 2048;
/** A PNG or WebP above this is redrawn even when it is not too wide. */
const REDRAW_BYTES = 4 * 1024 * 1024;

const isHeic = (f: File) => /\.(heic|heif)$/i.test(f.name) || /image\/hei[cf]/i.test(f.type);
const isJpeg = (f: File) => /\.jpe?g$/i.test(f.name) || f.type === 'image/jpeg';
const isGif = (f: File) => /\.gif$/i.test(f.name) || f.type === 'image/gif';

/**
 * Whether a picture moves: an APNG (an `acTL` chunk before its image data),
 * an animated WebP (the extended header's animation flag) or a GIF of more
 * than one frame. A redraw keeps the first frame only, so a caller that
 * redraws every picture (`always`) refuses these before it does; the server
 * reads a PNG and a WebP the same way (server/imageHeader.js).
 */
export function isMovingPicture(bytes: Uint8Array): boolean {
    const at = (i: number, text: string) => [...text].every((ch, j) => bytes[i + j] === ch.charCodeAt(0));
    if (bytes[0] === 0x89 && at(1, 'PNG')) {
        // Chunks: length (4), name (4), data, crc (4).
        for (let p = 8; p + 8 <= bytes.length;) {
            if (at(p + 4, 'acTL')) return true;
            if (at(p + 4, 'IDAT') || at(p + 4, 'IEND')) return false;
            p += 12 + (bytes[p] * 2 ** 24 + bytes[p + 1] * 2 ** 16 + bytes[p + 2] * 2 ** 8 + bytes[p + 3]);
        }
        return false;
    }
    if (at(0, 'RIFF') && at(8, 'WEBP')) return at(12, 'VP8X') && (bytes[20] & 0x02) !== 0;
    if (at(0, 'GIF')) return gifFrames(bytes) > 1;
    return false;
}

/** A GIF's frames, counted to two: its blocks are walked, never decoded. */
function gifFrames(b: Uint8Array): number {
    const table = (packed: number) => (packed & 0x80 ? 3 * (2 << (packed & 7)) : 0);
    let p = 13 + table(b[10]);
    const skipSubBlocks = () => {
        while (p < b.length && b[p] !== 0) p += b[p] + 1;
        p++;
    };
    let frames = 0;
    while (p < b.length) {
        const block = b[p];
        if (block === 0x21) { p += 2; skipSubBlocks(); continue; } // an extension: its label, then its data
        if (block !== 0x2c) break; // the trailer, or bytes that are no block
        if (++frames > 1) break;
        p += 10 + table(b[p + 9]) + 1; // the frame's header, its colours, the code size
        skipSubBlocks();
    }
    return frames;
}

function jpegName(name: string): string {
    return `${name.replace(/\.[^.]+$/, '') || 'photo'}.jpg`;
}

export async function prepareImage(
    file: File,
    /** `always`: every picture is redrawn (a photo kept for the page background
     *  carries no byte of the file it came from), and one the browser cannot
     *  draw is null. */
    { maxEdge = MAX_EDGE, always = false }: { maxEdge?: number; always?: boolean } = {},
): Promise<{ blob: Blob; name: string } | null> {
    if (isGif(file) && !always) return { blob: file, name: file.name };
    let bitmap: ImageBitmap;
    try {
        bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
        return isHeic(file) || always ? null : { blob: file, name: file.name };
    }
    try {
        const long = Math.max(bitmap.width, bitmap.height);
        const redraw = always || isHeic(file) || isJpeg(file) || long > maxEdge || file.size > REDRAW_BYTES;
        if (!redraw) return { blob: file, name: file.name };
        const scale = Math.min(1, maxEdge / long);
        const w = Math.max(1, Math.round(bitmap.width * scale));
        const h = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        const unchanged = always ? null : { blob: file as Blob, name: file.name };
        if (!ctx) return unchanged;
        // A transparent screenshot drawn onto JPEG would go black behind it.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(bitmap, 0, 0, w, h);
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.88));
        return blob ? { blob, name: jpegName(file.name) } : unchanged;
    } finally {
        bitmap.close();
    }
}
