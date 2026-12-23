// server/pagePhoto.js — the learner's own photo behind the page: kept, and
// drawn in the look they picked (server/pagePhotoLooks.js says what each is).
//
// The photo is device-scoped like the rest of the background (settingsSchema
// `page_pattern_photo` names it): one computer's wallpaper, not the library's.
// It lives in its own folder beside the vault's blobs, `<vault>/page-photo/`,
// which no sweep walks (they read the blob stores' two-letter shards only).
//
//   <id>.webp         the photo as kept: decoded, at most PHOTO_EDGE on its long
//                     side, re-encoded, so no byte the learner's file carried
//                     (camera metadata, a place, anything hidden in it) is kept
//                     or served. `id` is the sha256 of these bytes.
//   renders/…webp     each look drawn for a width, a mode and an ink, made on
//                     first ask and kept (the most recent RENDER_KEEP of them),
//                     so a page load is a file read, never a redraw.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { dataPaths } from './paths.js';
import { makePrivateDir, PRIVATE_FILE_MODE } from './privateFiles.js';
import { stillPhotoHeader } from './imageHeader.js';
import { askForRoom } from './storageRoom.js';
import { INK_LOOKS, PHOTO_LOOKS, dotsAlpha, lightness, linesAlpha, paintInk, softPixels, tintAlpha, wavesAlpha } from './pagePhotoLooks.js';

/** The long side of the photo as kept, in pixels: sharp on a 1440p screen at 1.5x. */
export const PHOTO_EDGE = 2560;
/** The largest upload taken, and the body around it. The client sends the
 *  photo already redrawn to PHOTO_EDGE (a few megabytes at most); the rest of
 *  the room is for a client that does not. */
export const PHOTO_UPLOAD_BYTES = 20 * 1024 * 1024;
export const PHOTO_BODY_CAP = PHOTO_UPLOAD_BYTES + 64 * 1024;
/** A picture larger than this is not decoded at all: its pixels alone would
 *  take a gigabyte of memory before anything could shrink them. */
export const PHOTO_MAX_SIDE = 16384;
export const PHOTO_MAX_PIXELS = 50_000_000;
/** The widths a look is drawn at: a preview card, a page, a large page. */
export const RENDER_WIDTHS = Object.freeze([320, 1280, 2560]);
/** Renders kept on disk, most recently used first. */
export const RENDER_KEEP = 48;
/** A photo uploaded this recently is never pruned: the setting naming it may
 *  not have been written yet. */
export const PRUNE_GRACE_MS = 10 * 60 * 1000;
/** Bumped when a look's drawing changes, so no render of the old one is
 *  served. The client puts it in each address (pagePattern.ts
 *  `PHOTO_LOOKS_VERSION`), so no browser keeps showing the old one either. */
export const LOOKS_VERSION = 2;

export const PHOTO_ID_RE = /^[a-f0-9]{64}$/;
const INK_RE = /^[0-9a-f]{6}(?:-[0-9a-f]{6}){3}$|^[0-9a-f]{6}$/;

/** Why a photo was refused: `reason` is what the client words. */
export class PhotoError extends Error {
    constructor(reason, status = 400) {
        super(reason);
        this.reason = reason;
        this.status = status;
    }
}

const rootDir = () => path.join(dataPaths().vaultRoot, 'page-photo');
const rendersDir = () => path.join(rootDir(), 'renders');
const photoPath = (id) => path.join(rootDir(), `${id}.webp`);

/** Write a file whole or not at all, readable by this account only. */
function writeWhole(file, bytes) {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
        // A full disk can fail the write halfway: its part goes too.
        fs.writeFileSync(tmp, bytes, { mode: PRIVATE_FILE_MODE });
        fs.renameSync(tmp, file);
    } catch (err) {
        try { fs.unlinkSync(tmp); } catch { /* already gone */ }
        throw err;
    }
}

// One photo is decoded or drawn at a time: each holds a full-size picture's
// pixels, and two at once on a small machine can run it out of memory.
let queue = Promise.resolve();
function oneAtATime(work) {
    const run = queue.then(work, work);
    queue = run.catch(() => {});
    return run;
}

/**
 * Keep a photo: check it before decoding, redraw it at most PHOTO_EDGE on its long side, store
 * that. Returns its id and size. Throws a PhotoError the learner can be told.
 * @param {Buffer} buf the uploaded bytes
 * @param {{ keep?: string[] }} [opts] photo ids the pruning must leave (the one the setting names)
 */
export async function storePhoto(buf, { keep = [] } = {}) {
    const head = stillPhotoHeader(buf);
    if (!head) throw new PhotoError('unsupported');
    if (head.animated) throw new PhotoError('animated');
    if (!head.width || !head.height) throw new PhotoError('unreadable');
    if (head.width > PHOTO_MAX_SIDE || head.height > PHOTO_MAX_SIDE || head.width * head.height > PHOTO_MAX_PIXELS) {
        throw new PhotoError('too_big', 413);
    }
    return oneAtATime(async () => {
        let img;
        try { img = await loadImage(buf); } catch { throw new PhotoError('unreadable'); }
        if (!img.width || !img.height) throw new PhotoError('unreadable');
        // The header's size, held to what was decoded: a header that lied is not drawn on.
        if (img.width * img.height > PHOTO_MAX_PIXELS) throw new PhotoError('too_big', 413);
        const scale = Math.min(1, PHOTO_EDGE / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = createCanvas(w, h);
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, w, h);
        const bytes = await canvas.encode('webp', 90);
        const id = crypto.createHash('sha256').update(bytes).digest('hex');
        makePrivateDir(rootDir());
        if (!fs.existsSync(photoPath(id))) {
            askForRoom({ store: 'page-photo', hash: id, size: bytes.length });
            writeWhole(photoPath(id), bytes);
        }
        // The same photo again is uploaded now too: no prune takes it before
        // the setting that is about to name it is written.
        else try { const now = new Date(); fs.utimesSync(photoPath(id), now, now); } catch { /* kept by `keep` below */ }
        prunePhotos([id, ...keep]);
        return { id, width: w, height: h };
    });
}

/**
 * Delete every photo but `keep` (and any uploaded in the last PRUNE_GRACE_MS),
 * and every render of a photo deleted. One wallpaper is ever in use; a photo
 * replaced or removed is not kept on the learner's disk.
 * @param {string[]} keep
 */
export function prunePhotos(keep, now = Date.now()) {
    const kept = new Set(keep.filter(id => PHOTO_ID_RE.test(id)));
    /** A write's part left by a crash (writeWhole removes its own on a failure). */
    const staleTmp = (file) => {
        try { if (now - fs.statSync(file).mtimeMs >= PRUNE_GRACE_MS) fs.unlinkSync(file); } catch { /* the next prune */ }
    };
    let names = [];
    try { names = fs.readdirSync(rootDir()); } catch { return; }
    for (const name of names) {
        const file = path.join(rootDir(), name);
        if (name.endsWith('.tmp')) { staleTmp(file); continue; }
        const m = /^([a-f0-9]{64})\.webp$/.exec(name);
        if (!m || kept.has(m[1])) continue;
        try {
            if (now - fs.statSync(file).mtimeMs < PRUNE_GRACE_MS) { kept.add(m[1]); continue; }
            fs.unlinkSync(file);
        } catch { /* gone already, or busy: the next prune */ }
    }
    let renders = [];
    try { renders = fs.readdirSync(rendersDir()); } catch { return; }
    for (const name of renders) {
        if (name.endsWith('.tmp')) { staleTmp(path.join(rendersDir(), name)); continue; }
        if (kept.has(name.slice(0, 64))) continue;
        try { fs.unlinkSync(path.join(rendersDir(), name)); } catch { /* the next prune */ }
    }
}

/**
 * Delete one photo and its renders (the learner's Remove), then any other photo
 * not in `keep`. The client writes the setting first, so a Remove for a photo
 * the setting still names follows a failed save: it stays. Queued with the
 * renders so a look being drawn finishes first; run beside it, its drawing
 * would be written after the photo was gone.
 * @param {string} id
 * @param {string[]} [keep]
 */
export function removePhoto(id, keep = []) {
    return oneAtATime(async () => {
        if (!PHOTO_ID_RE.test(id)) return false;
        if (keep.includes(id)) { prunePhotos(keep); return false; }
        let gone = false;
        try { fs.unlinkSync(photoPath(id)); gone = true; } catch { /* not there */ }
        let renders = [];
        try { renders = fs.readdirSync(rendersDir()); } catch { /* none drawn */ }
        for (const name of renders) {
            if (name.startsWith(id)) try { fs.unlinkSync(path.join(rendersDir(), name)); } catch { /* the next prune */ }
        }
        prunePhotos(keep.filter(k => k !== id));
        return gone;
    });
}

export const hasPhoto = (id) => PHOTO_ID_RE.test(id) && fs.existsSync(photoPath(id));

/**
 * What a render request asks for, checked, or null. Every part becomes part
 * of a file name, so each is one of a fixed set or a strict pattern.
 * @param {{ id?: string, look?: string, w?: unknown, dark?: unknown, ink?: unknown, page?: unknown }} q
 */
export function renderRequest({ id, look, w, dark, ink, page }) {
    if (!PHOTO_ID_RE.test(String(id)) || !PHOTO_LOOKS.includes(String(look))) return null;
    const asked = Number(w);
    if (!RENDER_WIDTHS.includes(asked)) return null;
    const inked = INK_LOOKS.includes(String(look));
    const inkText = String(ink ?? '').toLowerCase();
    const pageText = String(page ?? '').toLowerCase();
    if (inked && (!INK_RE.test(inkText) || !/^[0-9a-f]{6}$/.test(pageText))) return null;
    return {
        id: String(id),
        look: String(look),
        // Asked wider than the look is drawn, it is the widest it is drawn: one
        // file, whichever the screen asked for.
        width: Math.min(asked, LOOK_MAX_WIDTH[String(look)]),
        // Only an ink look is drawn per mode and per colour; the photo and its
        // soft look are the same picture in both.
        dark: inked && (dark === '1' || dark === 1 || dark === true),
        inks: inked ? inkText.split('-').map(h => `#${h}`) : [],
        page: inked ? `#${pageText}` : '',
    };
}

/**
 * The widest each look is drawn. The photo itself is sharp up to the kept size; the soft look has
 * no detail to show; the ink looks, faint behind their veil, gain little from more pixels and cost
 * a lot, and are worked out on the server's one thread.
 */
export const LOOK_MAX_WIDTH = Object.freeze({ original: 2560, soft: 1280, tinted: 1280, lines: 1280, waves: 1280, dots: 1280 });

const renderName = (r) => `${r.id}-${r.look}-${r.width}${r.inks.length ? `-${r.dark ? 'd' : 'l'}-${r.page.slice(1)}-${r.inks.map(i => i.slice(1)).join('')}` : ''}-v${LOOKS_VERSION}.webp`;

/**
 * The file of a look drawn for a request (from `renderRequest`), drawn now if
 * it is not on disk yet. Null when the photo is gone, or when `wanted` says the
 * asker has gone by its turn (a page that moved on to another colour): each
 * drawing holds the server's one thread, so none is drawn for nobody.
 * @param {ReturnType<typeof renderRequest>} r
 * @param {{ wanted?: () => boolean }} [opts]
 */
export async function renderFile(r, { wanted = () => true } = {}) {
    // A drawing of a photo that is gone is never served, kept or not.
    if (!hasPhoto(r.id)) return null;
    const file = path.join(rendersDir(), renderName(r));
    if (fs.existsSync(file)) {
        // Most recently used, for the trim below.
        const now = new Date();
        try { fs.utimesSync(file, now, now); } catch { /* still served */ }
        return file;
    }
    return oneAtATime(async () => {
        if (!hasPhoto(r.id)) return null;
        if (fs.existsSync(file)) return file;
        if (!wanted()) return null;
        const img = await loadImage(photoPath(r.id));
        const bytes = await drawLook(img, r);
        makePrivateDir(rendersDir());
        writeWhole(file, bytes);
        trimRenders();
        return file;
    });
}

/** Keep the RENDER_KEEP most recently used renders. */
function trimRenders() {
    let names = [];
    try { names = fs.readdirSync(rendersDir()).filter(n => n.endsWith('.webp')); } catch { return; }
    if (names.length <= RENDER_KEEP) return;
    const aged = names.map(name => {
        try { return { name, at: fs.statSync(path.join(rendersDir(), name)).mtimeMs }; } catch { return { name, at: 0 }; }
    }).sort((a, b) => b.at - a.at);
    for (const { name } of aged.slice(RENDER_KEEP)) {
        try { fs.unlinkSync(path.join(rendersDir(), name)); } catch { /* the next trim */ }
    }
}

/** The look's long side for a requested width (a photo narrower than that is drawn at its own). */
const fitTo = (img, width) => {
    const scale = Math.min(1, width / Math.max(img.width, img.height));
    return { w: Math.max(1, Math.round(img.width * scale)), h: Math.max(1, Math.round(img.height * scale)) };
};

/** A canvas holding the photo drawn at w×h. */
function drawn(img, w, h) {
    const c = createCanvas(w, h);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    return c;
}

/** Long side of the small copy the soft look is blurred at. */
const SOFT_EDGE = 96;
/** The soft look's blur, in pixels of that small copy. */
const SOFT_SIGMA = 2.5;
/** The tint's blur, in pixels of a drawing INK_EDGE long. */
const TINT_SIGMA = 0.8;
/** How much larger the lines and dots are drawn for a width under INK_EDGE:
 *  a card's drawing is made at the page's size and shrunk, and marks spaced
 *  for the page would shrink under two pixels apart and print a flat grey. */
const markScale = (width) => (width < INK_EDGE ? INK_EDGE / width : 1);
/** The long side the ink looks are found at, whatever the width asked. */
const INK_EDGE = 1280;
/** The lines' and the waves' spacing, and the dots' grid, in pixels of a
 *  drawing INK_EDGE long (shown about 1.5x on a 1920-wide screen). */
const LINE_PERIOD = 5;
const DOT_CELL = 7;

/**
 * One look of a photo as WebP bytes.
 * @param {import('@napi-rs/canvas').Image} img
 * @param {{ look: string, width: number, dark: boolean, inks: string[], page: string }} r
 */
export async function drawLook(img, { look, width, dark, inks, page }) {
    if (look === 'original') {
        const { w, h } = fitTo(img, width);
        return drawn(img, w, h).encode('webp', 85);
    }
    if (look === 'soft') {
        const { w, h } = fitTo(img, width);
        const small = fitTo(img, SOFT_EDGE);
        const sc = drawn(img, small.w, small.h);
        const sctx = sc.getContext('2d');
        const px = softPixels(sctx.getImageData(0, 0, small.w, small.h).data, small.w, small.h, SOFT_SIGMA);
        const data = sctx.createImageData(small.w, small.h);
        data.data.set(px);
        sctx.putImageData(data, 0, 0);
        // Drawn up with smoothing, which is itself the last of the blur.
        return drawn(sc, w, h).encode('webp', 80);
    }
    // Found at the page's size and drawn down for a card, so a card's tone is
    // read from the same detail as the page's (its marks are drawn larger,
    // `markScale`). A smaller photo is drawn up to that size first.
    const up = INK_EDGE / Math.max(img.width, img.height);
    const work = { w: Math.max(1, Math.round(img.width * up)), h: Math.max(1, Math.round(img.height * up)) };
    const c = drawn(img, work.w, work.h);
    const ctx = c.getContext('2d');
    const lum = lightness(ctx.getImageData(0, 0, work.w, work.h).data);
    const scale = markScale(width);
    const alpha = look === 'lines' ? linesAlpha(lum, work.w, work.h, dark, { period: LINE_PERIOD * scale })
        : look === 'waves' ? wavesAlpha(lum, work.w, work.h, dark, { period: LINE_PERIOD * scale })
        : look === 'dots' ? dotsAlpha(lum, work.w, work.h, dark, { cell: DOT_CELL * scale })
        : tintAlpha(lum, work.w, work.h, dark, TINT_SIGMA);
    const out = ctx.createImageData(work.w, work.h);
    paintInk(alpha, work.w, work.h, inks, page, out.data);
    ctx.putImageData(out, 0, 0);
    const down = Math.min(1, width / INK_EDGE);
    if (down === 1) return c.encode('webp', 85);
    return drawn(c, Math.max(1, Math.round(work.w * down)), Math.max(1, Math.round(work.h * down))).encode('webp', 85);
}
