// Whether a picture's corners show something its edges do not.
//
// A picture cut to a rounded box (a dialog, a card) keeps whatever was behind
// the rounding: four dark or coloured wedges where the page should be. The
// test is the picture's own pixels, not the code that made it: each corner is
// compared with the edges that meet there, a little way along each. When both
// edges agree with each other and the corner differs from both, the corner is
// a patch of something else. A transparent corner is what a rounded box
// should leave, so it passes.

const OPAQUE = 128; // alpha at or above which a pixel is seen
const DIFFERS = 40; // largest channel step that still reads as the same colour
const AGREES = 24; // how close the two edge samples must be to call the edge one colour

const step = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

/**
 * The corners of an RGBA image that show a patch unlike both edges meeting
 * there. `data` is the RGBA bytes, row by row. Returns the corners' names.
 */
export function strayCorners({ data, width, height }) {
    const at = (x, y) => { const i = (y * width + x) * 4; return [data[i], data[i + 1], data[i + 2], data[i + 3]]; };
    // Far enough along the edge to clear any rounding a box draws, near enough
    // to stay on the same strip of the picture.
    const along = Math.min(Math.max(32, Math.round(Math.min(width, height) * 0.04)), Math.floor(Math.min(width, height) / 3));
    const inset = 2; // off the outermost row, which antialiasing or a border may tint
    const corners = {
        'top-left': [0, 0, 1, 1],
        'top-right': [width - 1, 0, -1, 1],
        'bottom-left': [0, height - 1, 1, -1],
        'bottom-right': [width - 1, height - 1, -1, -1],
    };
    const stray = [];
    for (const [name, [cx, cy, dx, dy]] of Object.entries(corners)) {
        const corner = at(cx + dx * inset, cy + dy * inset);
        if (corner[3] < OPAQUE) continue;
        const sideways = at(cx + dx * along, cy + dy * inset);
        const down = at(cx + dx * inset, cy + dy * along);
        if (sideways[3] < OPAQUE || down[3] < OPAQUE) continue;
        if (step(sideways, down) <= AGREES && step(corner, sideways) > DIFFERS && step(corner, down) > DIFFERS) stray.push(name);
    }
    return stray;
}

/** The same, for a picture file any browser can show (PNG, WebP, JPEG, GIF: its first frame). */
export async function strayCornersOf(file) {
    const { loadImage, createCanvas } = await import('@napi-rs/canvas');
    const img = await loadImage(file);
    const canvas = createCanvas(img.width, img.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return strayCorners(ctx.getImageData(0, 0, img.width, img.height));
}
