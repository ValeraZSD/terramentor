#!/usr/bin/env node
// page-photo-gates.mjs — the learner's own photo behind the page (Settings →
// General → Appearance → Background → Your photo).
//
// The photo is uploaded, kept re-encoded (no byte of the file it came from),
// and drawn by the server in a look: unchanged, soft, tinted, lines, waves or
// dots, the last four in the page's own colours. This suite holds each part to what it claims,
// with its own oracle where one exists:
//
//   1. THE LOOKS (server/pagePhotoLooks.js). The blur keeps a picture's mass (a
//      flat picture stays flat, a point spreads to a total of one); lines, waves
//      and dots print the tone in marks, the right way round in each mode, a
//      grey as marks and not a flat grey, a card's marks still marks once
//      shrunk; the tint's ink runs from none
//      to all, the right way round in each mode; the painted page is opaque, the
//      page colour where there is no ink and the ink where there is all of it,
//      a gradient's corners in their corners.
//   2. WHAT IS TAKEN (server/imageHeader.js). A JPEG, PNG and WebP are read by
//      their bytes, a JPEG's size at its own frame past fill bytes and markers
//      with no length, an APNG or an animated WebP is a moving picture, an SVG
//      or anything else is not a photo; the client (src/utils/attachImage.ts
//      `isMovingPicture`) knows a moving picture, a GIF's too, before it
//      redraws it, and reads one as the server does.
//   3. WHAT IS DRAWN (server/pagePhoto.js renderRequest). Every part of a
//      request becomes part of a file name, so each is checked: the id, the
//      look, the width (one of three), and an ink look's page and inks; a look
//      asked wider than it is drawn is the widest it is drawn.
//   4. THE PIECES AGREE. Every address the client makes (src/utils/pagePattern.ts
//      `pagePhotoUrl`) the server takes; the setting's validator takes exactly
//      the photo's row; the boot script replays the photo's address before the
//      first paint and nothing else that looks like one; the stylesheet lays the
//      photo under the pattern's own veils.
//   5. TEXT STAYS READABLE. Muted text over the darkest (in dark mode the
//      lightest) colour the photo can put under it, through the page colour
//      Strength lays over it and the veil, clears AA wherever the plain page
//      did, in every shipped tint, both modes, every strength and look.
//   6. THE REAL ROUTES, on a scratch library: an upload is kept re-encoded under
//      its hash with no byte of its metadata, each look and each mode and
//      colour is served as a WebP of its own the browser may keep, a moving
//      picture, a non-photo and a picture too large to open are refused with
//      a reason the client words, Remove deletes the photo and its renders.
//      Then the queue and the disk: Remove waits for a look being drawn, a
//      drawing of a photo that is gone is never served, a look nobody waits
//      for is not drawn, a re-upload restarts the prune's grace, a crashed
//      write's part is swept, the most recent RENDER_KEEP drawings are kept.
//   7. THE SETTINGS CARD (src/components/settings/PageBackground.tsx): twelve
//      cards in fixed lines the arrows know, the photo card opening the picker
//      only when pressed, a pick that brings no photo putting the card before
//      back, Remove keeping the focus, a colour dragged drawn when it rests,
//      and the controls that belong to a photo under it.
//
//   node tools/page-photo-gates.mjs

import { mkdtempSync, readFileSync, rmSync, existsSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { crc32 } from 'node:zlib';
import vm from 'node:vm';
import { bundleTs } from './lib/bundleTs.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Line ends as LF, so the source checks read the same on a CRLF checkout.
const read = (rel) => readFileSync(join(root, rel), 'utf8').replace(/\r\n/g, '\n');

// A scratch library, set in this process before any server module reads it.
const scratch = mkdtempSync(join(tmpdir(), 'page-photo-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 500)}` : ''}`); }
};

const { blur, linesAlpha, wavesAlpha, dotsAlpha, quantile, tintAlpha, paintInk, softPixels, PHOTO_LOOKS: SERVER_LOOKS, INK_LOOKS: SERVER_INK_LOOKS } =
    await import(pathToFileURL(join(root, 'server/pagePhotoLooks.js')).href);
const { stillPhotoHeader } = await import(pathToFileURL(join(root, 'server/imageHeader.js')).href);
const {
    renderRequest, renderFile, drawLook, storePhoto, removePhoto, prunePhotos, RENDER_WIDTHS, RENDER_KEEP, PRUNE_GRACE_MS, LOOK_MAX_WIDTH, LOOKS_VERSION, drawnByWorker,
} = await import(pathToFileURL(join(root, 'server/pagePhoto.js')).href);
const { SETTINGS, settingScope } = await import(pathToFileURL(join(root, 'server/settingsSchema.js')).href);
const { createCanvas, loadImage } = await import('@napi-rs/canvas');

// ---- 1. the looks ----------------------------------------------------------------
console.log('\n1. the looks: mass kept, tone printed in marks, opaque paint');
{
    const w = 61, h = 47;
    const flat = new Float32Array(w * h).fill(0.6);
    const drift = [];
    for (const sigma of [0.8, 1.4, 3, 9]) {
        const out = blur(flat, w, h, sigma);
        const worst = out.reduce((m, v) => Math.max(m, Math.abs(v - 0.6)), 0);
        if (worst > 1e-5) drift.push(`sigma ${sigma}: off by ${worst}`);
    }
    ok('blur · a flat picture stays flat at every radius', drift.length === 0, drift.join('; '));
    const point = new Float32Array(w * h);
    point[23 * w + 30] = 1;
    const mass = [];
    for (const sigma of [0.8, 1.4, 3]) {
        const out = blur(point, w, h, sigma);
        const sum = out.reduce((s, v) => s + v, 0);
        // Centred: the point's own pixel is the highest, and its neighbours
        // either side match (a small blur can be a flat top, so a tie is fine).
        const c = 23 * w + 30;
        const centred = out[c] === Math.max(...out) && Math.abs(out[c - 1] - out[c + 1]) < 1e-7 && Math.abs(out[c - w] - out[c + w]) < 1e-7;
        if (Math.abs(sum - 1) > 1e-3 || !centred) mass.push(`sigma ${sigma}: total ${sum.toFixed(4)}, centre ${out[c]}, sides ${out[c - 1]} / ${out[c + 1]}`);
    }
    ok('blur · a point away from the edges spreads to a total of one, centred where it was', mass.length === 0, mass.join('; '));

    const values = Float32Array.from({ length: 10000 }, (_, i) => (i * 7919) % 10000 / 10000);
    const q = [0.12, 0.5, 0.9].map((share) => [share, quantile(values, share)]);
    const offQ = q.filter(([share, v]) => Math.abs(values.filter((x) => x < v).length / values.length - share) > 0.002);
    ok('quantile · the value under which that share of the values lie', offQ.length === 0, offQ.map(([s, v]) => `${s}: ${v}`).join('; '));

    // Lines, waves and dots print the photo's TONE in marks (an engraving, a
    // halftone), so each is held to that: light and dark the right way round in
    // each mode, a middle grey printed as marks (full ink and none, not a flat
    // grey), the ink growing with the tone, and a plain photo a plain grey.
    const MARKS = { lines: linesAlpha, waves: wavesAlpha, dots: dotsAlpha };
    const W = 210, H = 140;
    // Lightness rising left to right, 0 to 1.
    const ramp2 = Float32Array.from({ length: W * H }, (_, i) => (i % W) / (W - 1));
    const bandInk = (alpha) => Array.from({ length: 7 }, (_, b) => {
        let s = 0, n = 0;
        for (let y = 0; y < H; y++) for (let x = b * 30; x < b * 30 + 30; x++) { s += alpha[y * W + x]; n++; }
        return s / n;
    });
    for (const [name, draw] of Object.entries(MARKS)) {
        const darkBands = bandInk(draw(ramp2, W, H, true));
        const lightBands = bandInk(draw(ramp2, W, H, false));
        const rises = darkBands.every((v, b) => b === 0 || v > darkBands[b - 1]);
        const falls = lightBands.every((v, b) => b === 0 || v < lightBands[b - 1]);
        ok(`${name} · ink follows the tone: the light parts on a dark page, the dark parts on a light one`,
            rises && falls && darkBands[6] - darkBands[0] > 0.6 && lightBands[0] - lightBands[6] > 0.6,
            `dark ${darkBands.map((v) => v.toFixed(2)).join(' ')}, light ${lightBands.map((v) => v.toFixed(2)).join(' ')}`);
        const plain = draw(new Float32Array(W * H).fill(0.5), W, H, true);
        const mean = plain.reduce((s, v) => s + v, 0) / plain.length;
        const full = plain.filter((v) => v > 0.95).length / plain.length;
        const none = plain.filter((v) => v < 0.05).length / plain.length;
        ok(`${name} · a plain grey photo prints as a grey in marks: about half ink, some full and some none`,
            mean > 0.3 && mean < 0.7 && full > 0.1 && none > 0.1,
            `mean ${mean.toFixed(2)}, full ${(full * 100).toFixed(0)}%, none ${(none * 100).toFixed(0)}%`);
        // Half black, half white: away from the edge, no tone prints at most a
        // faint hairline and a full tone nearly solid ink (the texture left at
        // both ends is the look's, see `engraved` and `dotsAlpha`).
        const halves = draw(Float32Array.from({ length: W * H }, (_, i) => (i % W < W / 2 ? 0 : 1)), W, H, true);
        let noneSum = 0, fullSum = 0, side = 0;
        for (let y = 0; y < H; y++) for (let x = 10; x < W / 2 - 25; x++) {
            noneSum += halves[y * W + x];
            fullSum += halves[y * W + (W - 1 - x)];
            side++;
        }
        ok(`${name} · no tone prints at most a hairline, and a full tone nearly solid ink`, noneSum / side < 0.1 && fullSum / side > 0.9,
            `none ${(noneSum / side).toFixed(2)}, full ${(fullSum / side).toFixed(2)}`);
    }
    {
        const bent = wavesAlpha(ramp2, W, H, true), level = wavesAlpha(ramp2, W, H, true, { bend: 0 });
        const moved = bent.reduce((s, v, i) => s + Math.abs(v - level[i]), 0) / bent.length;
        ok('waves · the lines bend with the tone', moved > 0.15, `differs from level lines by ${moved.toFixed(2)}`);
    }
    // A card's drawing is shrunk four times: its marks, drawn four times as
    // large, still print as marks once shrunk, where the page's would be grey.
    {
        const big = linesAlpha(new Float32Array(W * H).fill(0.5), W, H, true, { period: 20 });
        const shrunk = Array.from({ length: (W / 4) * (H / 4) }, (_, j) => {
            const x0 = (j % (W / 4)) * 4, y0 = Math.floor(j / (W / 4)) * 4;
            let s = 0; for (let y = y0; y < y0 + 4; y++) for (let x = x0; x < x0 + 4; x++) s += big[y * W + x];
            return s / 16;
        });
        const spread = Math.max(...shrunk) - Math.min(...shrunk);
        ok('lines · marks drawn larger for a card still print as marks once shrunk', spread > 0.6, `shrunk spread ${spread.toFixed(2)}`);
    }

    const ramp = Float32Array.from({ length: 101 }, (_, i) => i / 100);
    const light = tintAlpha(ramp, 101, 1, false, 0);
    const dark = tintAlpha(ramp, 101, 1, true, 0);
    ok('tint · on a light page black takes all the ink and white none', Math.abs(light[0] - 1) < 1e-6 && Math.abs(light[100]) < 1e-6,
        `black ${light[0]}, white ${light[100]}`);
    ok('tint · on a dark page white takes all the ink and black none', Math.abs(dark[100] - 1) < 1e-6 && Math.abs(dark[0]) < 1e-6,
        `black ${dark[0]}, white ${dark[100]}`);
    ok('tint · the ink follows the lightness one way', [...light].every((v, i) => i === 0 || v <= light[i - 1] + 1e-6),
        'a lighter grey took more ink than a darker one');

    const alpha = Float32Array.from({ length: 4 * 3 }, (_, i) => [0, 1, 0.5][i % 3]);
    const one = paintInk(alpha, 4, 3, ['#204060'], '#f0f4f8');
    const px = (buf, i) => [buf[i * 4], buf[i * 4 + 1], buf[i * 4 + 2], buf[i * 4 + 3]];
    ok('paint · no ink is the page colour, opaque', px(one, 0).join() === '240,244,248,255', px(one, 0).join());
    ok('paint · all the ink is the ink, opaque', px(one, 1).join() === '32,64,96,255', px(one, 1).join());
    ok('paint · every pixel is opaque', [...Array(12).keys()].every((i) => one[i * 4 + 3] === 255), 'a pixel with alpha under 255');
    const full = new Float32Array(5 * 4).fill(1);
    const four = paintInk(full, 5, 4, ['#ff0000', '#00ff00', '#0000ff', '#ffff00'], '#000000');
    ok('paint · a gradient puts each corner\'s ink in its corner (clockwise from the top left)',
        px(four, 0).slice(0, 3).join() === '255,0,0' && px(four, 4).slice(0, 3).join() === '0,255,0'
        && px(four, 19).slice(0, 3).join() === '0,0,255' && px(four, 15).slice(0, 3).join() === '255,255,0',
        [0, 4, 19, 15].map((i) => px(four, i).slice(0, 3).join()).join(' | '));

    const rgba = new Uint8ClampedArray(8 * 8 * 4);
    for (let i = 0; i < 64; i++) rgba.set([200, 40, 40, 255], i * 4);
    const soft = softPixels(rgba, 8, 8, 2);
    const s0 = px(soft, 27);
    ok('soft · the colours stay, a little less saturated, opaque', s0[3] === 255 && s0[0] < 200 && s0[0] > 150 && s0[1] > 40 && s0[1] < 90, s0.join());
}

// ---- 2. what is taken ------------------------------------------------------------
console.log('\n2. what is taken: still photos by their bytes');
const pictureBytes = async (type, w = 320, h = 200) => {
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#1e3a5f');
    g.addColorStop(1, '#f4d58d');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#2b2b2b';
    ctx.fillRect(w * 0.3, h * 0.3, w * 0.4, h * 0.4);
    return Buffer.from(await canvas.encode(type, type === 'png' ? undefined : 90));
};
const PNG = await pictureBytes('png');
const JPEG = await pictureBytes('jpeg');
const WEBP = await pictureBytes('webp');
/** The same PNG with an animation chunk before its image data: an APNG. */
const apngOf = (png) => {
    const data = Buffer.alloc(8);
    data.writeUInt32BE(2, 0);
    const body = Buffer.concat([Buffer.from('acTL', 'latin1'), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(8);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
    const ihdrEnd = 8 + 12 + 13;
    return Buffer.concat([png.subarray(0, ihdrEnd), len, body, crc, png.subarray(ihdrEnd)]);
};
/** A WebP header with the extended chunk's animation flag set. */
const animatedWebp = () => {
    const b = Buffer.alloc(64);
    b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(56, 4); b.write('WEBP', 8, 'latin1');
    b.write('VP8X', 12, 'latin1'); b.writeUInt32LE(10, 16); b[20] = 0x02;
    b.writeUIntLE(319, 24, 3); b.writeUIntLE(199, 27, 3);
    return b;
};
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200"/></svg>');
/** The JPEG with `extra` bytes between its start marker and its first segment. */
const jpegWith = (extra) => Buffer.concat([JPEG.subarray(0, 2), Buffer.from(extra), JPEG.subarray(2)]);
/** The JPEG with one more segment, `marker` and its payload, first after its start marker. */
const jpegWithSegment = (marker, payload) => {
    const seg = Buffer.from([0xff, marker, 0, 0]);
    seg.writeUInt16BE(payload.length + 2, 2);
    return Buffer.concat([JPEG.subarray(0, 2), seg, payload, JPEG.subarray(2)]);
};
/** The JPEG carrying an EXIF segment (APP1) with `text` in it, as a camera's photo does. */
const jpegWithExif = (text) => jpegWithSegment(0xe1, Buffer.concat([Buffer.from('Exif', 'latin1'), Buffer.from([0, 0]), Buffer.from(text, 'latin1')]));
/** A GIF of `frames` frames of one pixel, each after the timing block an animation gives it. */
const gifOf = (frames) => {
    const parts = [Buffer.from('GIF89a', 'latin1'), Buffer.from([1, 0, 1, 0, 0x80, 0, 0]), Buffer.from([0, 0, 0, 255, 255, 255])];
    for (let i = 0; i < frames; i++) {
        parts.push(Buffer.from([0x21, 0xf9, 4, 0, 10, 0, 0, 0])); // graphics control: a delay
        parts.push(Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0])); // the frame, no colours of its own
        parts.push(Buffer.from([2, 2, 0x4c, 0x01, 0])); // code size, one data block, its end
    }
    parts.push(Buffer.from([0x3b]));
    return Buffer.concat(parts);
};
{
    for (const [name, bytes, type] of [['JPEG', JPEG, 'jpeg'], ['PNG', PNG, 'png'], ['WebP', WEBP, 'webp']]) {
        const head = stillPhotoHeader(bytes);
        ok(`header · a ${name} is a still ${type} of its size`, head?.type === type && head.animated === false && head.width === 320 && head.height === 200,
            JSON.stringify(head));
    }
    ok('header · an APNG is a moving picture', stillPhotoHeader(apngOf(PNG))?.animated === true, JSON.stringify(stillPhotoHeader(apngOf(PNG))));
    ok('header · an animated WebP is a moving picture', stillPhotoHeader(animatedWebp())?.animated === true, JSON.stringify(stillPhotoHeader(animatedWebp())));
    ok('header · an SVG is not a photo', stillPhotoHeader(SVG) === null, JSON.stringify(stillPhotoHeader(SVG)));
    ok('header · a few bytes are not a photo', stillPhotoHeader(Buffer.from([0xff, 0xd8, 0xff])) === null && stillPhotoHeader(null) === null, 'taken');
    // Read as a length, a fill byte or a marker that has none jumped into a
    // segment's payload, where an embedded thumbnail's frame was taken for
    // the picture's (its size passed the limit, the real one was decoded).
    const sizeOf = (bytes) => { const h = stillPhotoHeader(bytes); return h ? `${h.width}x${h.height}` : 'none'; };
    ok('header · a JPEG with fill bytes before a marker is read at its own frame', sizeOf(jpegWith([0xff, 0xff])) === '320x200', sizeOf(jpegWith([0xff, 0xff])));
    ok('header · a JPEG with a marker that has no length is read at its own frame', sizeOf(jpegWith([0xff, 0x01, 0xff, 0xd0])) === '320x200', sizeOf(jpegWith([0xff, 0x01, 0xff, 0xd0])));
    // The decoder skips a stuffed FF 00; read as a length, it jumped on to a
    // decoy frame planted in a comment while the decoder read the real one.
    ok('header · a JPEG with a stuffed FF 00 before its segments is read at its own frame', sizeOf(jpegWith([0xff, 0x00])) === '320x200', sizeOf(jpegWith([0xff, 0x00])));
    // A segment length under 2 is no length: the decoder skips nothing past
    // the two length bytes (libjpeg skip_variable), and the walk steps over
    // those bytes (00 00, 00 01) one by one to the same place.
    const shortSegs = [[0xff, 0xe1, 0, 0], [0xff, 0xe1, 0, 1]].map((s) => sizeOf(jpegWith(s)));
    ok('header · a JPEG segment of length 0 or 1 is read on from where the decoder reads on', shortSegs.every((s) => s === '320x200'), shortSegs.join(', '));
    const thumbFrame = Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 8, 0, 8, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
    const withThumb = jpegWithSegment(0xe1, Buffer.concat([Buffer.from('Exif', 'latin1'), Buffer.from([0, 0]), thumbFrame]));
    ok('header · a frame inside an EXIF thumbnail is not the picture\'s', sizeOf(withThumb) === '320x200', sizeOf(withThumb));
    // The scan starts at SOS; a frame after it is bytes the decoder never reads as one.
    const scanFirst = jpegWithSegment(0xda, Buffer.from([1, 1, 0, 0, 63, 0]));
    ok('header · a JPEG whose scan starts before any frame has no size', sizeOf(scanFirst) === 'nullxnull', sizeOf(scanFirst));
    // The client redraws every photo before it is sent (prepareImage
    // `always`), which keeps a moving picture's first frame: it has to know
    // one first, or the server never sees it move.
    const attachDir = mkdtempSync(join(tmpdir(), 'page-photo-attach-'));
    let attach = null;
    try {
        attach = await bundleTs('src/utils/attachImage.ts', attachDir, { what: 'moving pictures', needs: ['isMovingPicture'] });
    } finally {
        try { rmSync(attachDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
    if (attach) {
        const cases = [['a JPEG', JPEG, false], ['a PNG', PNG, false], ['a WebP', WEBP, false], ['an APNG', apngOf(PNG), true],
            ['an animated WebP', animatedWebp(), true], ['a GIF of one frame', gifOf(1), false], ['a GIF of two frames', gifOf(2), true]];
        const wrong = cases.filter(([, bytes, moves]) => attach.isMovingPicture(new Uint8Array(bytes)) !== moves).map(([name]) => name);
        ok('client · a moving picture is known before it is redrawn to its first frame', wrong.length === 0, `wrong: ${wrong.join(', ')}`);
        const disagree = cases.filter(([, bytes]) => {
            const head = stillPhotoHeader(bytes);
            return head && head.animated !== attach.isMovingPicture(new Uint8Array(bytes));
        }).map(([name]) => name);
        ok('client · the client and the server read a picture\'s movement alike', disagree.length === 0, `disagree: ${disagree.join(', ')}`);
    }
}

// ---- 3. what is drawn --------------------------------------------------------------
console.log('\n3. what is drawn: each part of a request checked');
const ID = 'a'.repeat(64);
{
    const base = { id: ID, look: 'tinted', w: '1280', dark: '0', ink: '336699', page: 'f1f5f9' };
    ok('request · a full ink request is taken', renderRequest(base)?.inks?.join() === '#336699' && renderRequest(base).page === '#f1f5f9', JSON.stringify(renderRequest(base)));
    const refused = [
        ['an id that is not a hash', { ...base, id: 'A'.repeat(64) }],
        ['a path in the id', { ...base, id: `../${'a'.repeat(61)}` }],
        ['a look the app does not draw', { ...base, look: 'sepia' }],
        ['a width not on the list', { ...base, w: '1000' }],
        ['an ink look without its page', { ...base, page: undefined }],
        ['an ink look without its ink', { ...base, ink: undefined }],
        ['an ink that is not a colour', { ...base, ink: 'zz0000' }],
        ['five inks', { ...base, ink: ['111111', '222222', '333333', '444444', '555555'].join('-') }],
    ].filter(([, q]) => renderRequest(q) !== null).map(([name]) => name);
    ok('request · anything outside the fixed shapes is refused', refused.length === 0, `taken: ${refused.join(', ')}`);
    ok('request · four inks are a gradient', renderRequest({ ...base, ink: '111111-222222-333333-444444' })?.inks?.length === 4, 'not taken');
    ok('request · an ink look is drawn per mode', renderRequest({ ...base, dark: '1' })?.dark === true && renderRequest(base)?.dark === false,
        `dark=1 ${renderRequest({ ...base, dark: '1' })?.dark}, dark=0 ${renderRequest(base)?.dark}`);
    ok('request · the photo and its soft look are one picture in both modes', renderRequest({ ...base, look: 'original', dark: '1', ink: undefined, page: undefined })?.dark === false
        && renderRequest({ ...base, look: 'soft', dark: '1' })?.inks?.length === 0, 'mode or ink kept for a look drawn without them');
    const clamped = RENDER_WIDTHS.flatMap((w) => SERVER_LOOKS.map((look) => [w, look, renderRequest({ ...base, look, w: String(w) })?.width]))
        .filter(([w, look, got]) => got !== Math.min(w, LOOK_MAX_WIDTH[look]));
    ok('request · a look asked wider than it is drawn is the widest it is drawn', clamped.length === 0, JSON.stringify(clamped));
}

// ---- 4. the pieces agree -----------------------------------------------------------
console.log('\n4. the pieces agree: client addresses, the setting, the boot script, the stylesheet');
const bundleDir = mkdtempSync(join(tmpdir(), 'page-photo-bundle-'));
let client;
try {
    client = await bundleTs('src/utils/pagePattern.ts', bundleDir, {
        what: 'page photo',
        needs: ['PHOTO_LOOKS', 'INK_LOOKS', 'PHOTO_LOOK_NAMES', 'NO_PAGE_PHOTO', 'clampPagePhoto', 'storedPagePhoto', 'photoShown', 'photoHide',
            'photoWidthFor', 'pagePhotoUrl', 'photoVeils', 'CANVAS_MUTED', 'PHOTO_LOOKS_VERSION', 'DEFAULT_PATTERN_COLOUR', 'MIN_PATTERN_STRENGTH', 'MAX_PATTERN_STRENGTH', 'PATTERN_STRENGTH_STEP'],
        plugins: [{
            name: 'stubs',
            setup(b) {
                b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
                b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const k = (s) => s;', loader: 'js', resolveDir: root }));
            },
        }],
    });
} finally {
    try { rmSync(bundleDir, { recursive: true, force: true }); } catch { /* best effort */ }
}
const { themeRamp } = await import(pathToFileURL(join(root, 'src/utils/themeRamp.ts')).href);
const FIELD_SRC = read('src/components/ui/ColorField.tsx');
const TINTS = [...(/export const THEME_TINTS = \[([\s\S]*?)\n\];/.exec(FIELD_SRC)?.[1] ?? '').matchAll(/'(#[0-9a-f]{6})'/g)].map((m) => m[1]);
ok('the tint shortlist is readable from the source', TINTS.length >= 8, `found ${TINTS.length}`);
const COLOURS = client ? [
    client.DEFAULT_PATTERN_COLOUR,
    { ...client.DEFAULT_PATTERN_COLOUR, mode: 'solid', solid: '#dc2626' },
    { ...client.DEFAULT_PATTERN_COLOUR, mode: 'gradient', corners: ['#2563eb', '#16a34a', '#facc15', '#9333ea'] },
] : [];
if (client) {
    const { PHOTO_LOOKS, INK_LOOKS, PHOTO_LOOK_NAMES, clampPagePhoto, storedPagePhoto, photoShown, photoHide, photoWidthFor, pagePhotoUrl,
        MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH, PATTERN_STRENGTH_STEP } = client;
    ok('looks · the client and the server name the same looks, and the same ink looks',
        PHOTO_LOOKS.join() === SERVER_LOOKS.join() && INK_LOOKS.join() === SERVER_INK_LOOKS.join(),
        `client ${PHOTO_LOOKS.join()} / ${INK_LOOKS.join()}, server ${SERVER_LOOKS.join()} / ${SERVER_INK_LOOKS.join()}`);
    const schemaLooks = (read('server/settingsSchema.js').match(/const PHOTO_LOOK_IDS = \[([^\]]*)\]/)?.[1] ?? '')
        .split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
    ok('looks · the settings writer accepts exactly the server\'s looks', schemaLooks.join() === SERVER_LOOKS.join(),
        `settingsSchema ${schemaLooks.join()}, server ${SERVER_LOOKS.join()}`);
    ok('looks · the client names the server\'s drawing version, so a look drawn anew is fetched anew',
        client.PHOTO_LOOKS_VERSION === LOOKS_VERSION, `client ${client.PHOTO_LOOKS_VERSION}, server ${LOOKS_VERSION}`);
    ok('looks · every look has a name', PHOTO_LOOKS.every((look) => typeof PHOTO_LOOK_NAMES[look] === 'string' && PHOTO_LOOK_NAMES[look]), 'a look without a name');
    ok('row · a stored photo reads back as stored', clampPagePhoto(storedPagePhoto({ id: ID, look: 'lines' })).id === ID
        && clampPagePhoto(storedPagePhoto({ id: ID, look: 'lines' })).look === 'lines', 'round trip lost a part');
    ok('row · a broken row is no photo', [null, '', '{', '{"id":"x","look":"lines"}', '{"id":"' + ID + '","look":"sepia"}']
        .map(clampPagePhoto).every((p, i) => (i < 4 ? p.id === '' : p.id === ID && p.look === 'original')),
        JSON.stringify([null, '', '{'].map(clampPagePhoto)));

    const levels = [];
    for (let s = MIN_PATTERN_STRENGTH; s <= MAX_PATTERN_STRENGTH + 1e-9; s += PATTERN_STRENGTH_STEP) levels.push(photoShown(s));
    ok('strength · more strength always shows more of the photo', levels.every((v, i) => i === 0 || v > levels[i - 1]), levels.join(', '));
    ok('strength · a trace at the weakest, never the bare photo at the strongest', levels[0] > 0 && levels[0] <= 0.1 && levels.at(-1) < 1 && levels.at(-1) >= 0.8,
        `${levels[0]} to ${levels.at(-1)}`);
    ok('strength · the page colour hides what does not show', levels.every((v, i) => Math.abs(photoHide(MIN_PATTERN_STRENGTH + i * PATTERN_STRENGTH_STEP) - (1 - v)) < 0.002),
        'photoHide is not 1 - photoShown');
    ok('width · a small screen asks for the smaller picture, a large or dense one the larger',
        photoWidthFor(1366, 1) === 1280 && photoWidthFor(1920, 1) === 2560 && photoWidthFor(1280, 2) === 2560 && photoWidthFor(1440, 0) === 1280,
        [photoWidthFor(1366, 1), photoWidthFor(1920, 1), photoWidthFor(1280, 2), photoWidthFor(1440, 0)].join());

    // Every address the client can make, the server takes, and draws what it names.
    const refusedUrls = [], wrongPage = [];
    for (const look of PHOTO_LOOKS) for (const mode of ['light', 'dark']) for (const tint of TINTS) for (const colour of COLOURS) for (const width of RENDER_WIDTHS) {
        const url = pagePhotoUrl({ id: ID, look }, mode, tint, colour, width);
        const u = new URL(url, 'http://x');
        const [, , , id, urlLook] = u.pathname.split('/');
        const q = Object.fromEntries(u.searchParams);
        const r = renderRequest({ id, look: urlLook, ...q });
        if (!r || q.v !== String(LOOKS_VERSION)) refusedUrls.push(url);
        else if (INK_LOOKS.includes(look) && r.page !== themeRamp(mode, tint)[mode === 'dark' ? '900' : '100'].toLowerCase()) wrongPage.push(`${url} page ${r.page}`);
    }
    ok('address · every address the client makes, the server takes', refusedUrls.length === 0, refusedUrls.slice(0, 3).join(' | '));
    ok('address · an ink look is drawn on the page colour the page has', wrongPage.length === 0, wrongPage.slice(0, 3).join(' | '));
    ok('address · no photo, no address', pagePhotoUrl({ id: '', look: 'original' }, 'light', TINTS[0], COLOURS[0], 1280) === null, 'an address for no photo');

    // The boot script, run against a fake page: what it paints is what it does.
    const BOOT = read('public/theme-boot.js');
    const bootRun = (pagePattern, pagePhotoHide = 0.4) => {
        const props = new Map(), attrs = new Map(), asked = [];
        const style = { setProperty: (k, v) => props.set(k, v), fontSize: '' };
        const rootEl = { style, classList: { toggle() { } }, setAttribute: (k, v) => attrs.set(k, v), removeAttribute: (k) => attrs.delete(k) };
        const cache = { theme: 'light', themeChoice: 'light', themeVars: {}, pagePatternId: 'photo', pagePattern, pagePhotoHide, pageVeilNarrow: 0.5, pageVeilLane: 0.8 };
        vm.runInNewContext(BOOT, {
            document: { documentElement: rootEl, querySelector: () => null },
            localStorage: { getItem: (k) => (k === 'terramentor-theme' ? JSON.stringify(cache) : null) },
            window: { matchMedia: () => ({ matches: false }) },
            Image: class { set src(v) { asked.push(v); } },
            JSON,
        });
        return { image: props.get('--page-pattern'), hide: props.get('--page-photo-hide'), id: attrs.get('data-page-pattern'), asked };
    };
    const url = pagePhotoUrl({ id: ID, look: 'tinted' }, 'light', TINTS[0], COLOURS[2], 1280);
    const painted = bootRun(`url("${url}")`);
    ok('boot · the cached photo is painted before the first frame, at its strength', painted.image === `url("${url}")` && painted.id === 'photo' && painted.hide === '0.4',
        JSON.stringify(painted));
    ok('boot · and asked for at once, while the app loads', painted.asked.length === 1 && painted.asked[0] === url, JSON.stringify(painted.asked));
    const foreign = [
        'url("https://example.com/api/page-photo/' + ID + '/tinted?w=1280")',
        'url("/api/page-photo/' + ID.toUpperCase() + '/tinted?w=1280")',
        'url("/api/page-photo/' + ID + '/tinted?w=1280\\") url(x")',
        'url("/api/other/' + ID + '/tinted?w=1280")',
        'url("javascript:alert(1)")',
    ].filter((u) => bootRun(u).image !== undefined || bootRun(u).asked.length > 0);
    ok('boot · nothing else that looks like a photo is painted or asked for', foreign.length === 0, foreign.join(' | '));
    ok('boot · a strength that is not a share is not replayed', bootRun(`url("${url}")`, 7).hide === undefined, `--page-photo-hide ${bootRun(`url("${url}")`, 7).hide}`);
}
{
    const accepts = (v) => { try { SETTINGS.page_pattern_photo.validate(v); return true; } catch { return false; } };
    ok('setting · the photo row takes no photo and a photo in each look',
        accepts(JSON.stringify({ id: '', look: 'original' })) && SERVER_LOOKS.every((look) => accepts(JSON.stringify({ id: ID, look }))), 'a real row refused');
    const wrong = [
        { id: 'x', look: 'original' }, { id: ID, look: 'sepia' }, { id: ID, look: 'lines', extra: 1 }, { id: 7, look: 'lines' }, [ID],
    ].filter((v) => accepts(JSON.stringify(v)));
    ok('setting · and nothing else', wrong.length === 0, JSON.stringify(wrong));
    ok('setting · the photo is the device\'s, like the rest of the background', settingScope('page_pattern_photo') === settingScope('page_pattern'),
        `${settingScope('page_pattern_photo')} vs ${settingScope('page_pattern')}`);
    ok('setting · the page pattern can be the photo', (() => { try { SETTINGS.page_pattern.validate('photo'); return true; } catch { return false; } })(), 'photo refused');
}
{
    const CSS = read('src/index.css');
    const body = /html\[data-page-pattern="photo"\] \.page-canvas\s*\{([^}]*)\}/.exec(CSS)?.[1] ?? '';
    const flat = (text) => (text ?? '').replace(/\s+/g, ' ').trim();
    const image = flat(/background-image:([^;]*);/.exec(body)?.[1]);
    ok('css · the photo lies under the pattern\'s own two veils and the page colour, in that order',
        /^var\(--page-veil-layers\), linear-gradient\(var\(--page-photo-veil\), var\(--page-photo-veil\)\), var\(--page-pattern\)$/.test(image), image);
    ok('css · the veils keep their sizes, the photo covers the canvas', flat(/background-size:([^;]*);/.exec(body)?.[1]) === 'var(--page-veil-sizes), 100% 100%, cover',
        flat(/background-size:([^;]*);/.exec(body)?.[1]));
    const veil = (dark) => new RegExp(`html${dark ? '\\.dark' : ''}\\[data-page-pattern="photo"\\] \\.page-canvas\\s*\\{[^}]*--page-photo-veil:\\s*rgb\\(var\\(--c-slate-${dark ? 900 : 100}\\) / var\\(--page-photo-hide`).test(CSS);
    ok('css · the colour over the photo is the page\'s, in each mode', veil(false) && veil(true), 'not slate-100 light / slate-900 dark at --page-photo-hide');
    const photoAt = CSS.search(/html\[data-page-pattern="photo"\] \.page-canvas/);
    const plainAt = CSS.search(/html\[data-page-pattern\]\[data-contrast="more"\] \.page-canvas/);
    ok('css · more contrast still clears the photo (its rule comes after)', photoAt >= 0 && plainAt > photoAt, `photo at ${photoAt}, contrast at ${plainAt}`);
    // Light mode's muted text over a photo is the shade its veils are worked
    // out for (the rule every pattern canvas shares); dark mode keeps its own.
    const muted = /html:not\(\.dark\)\[data-page-pattern(?:="photo")?\] \.page-canvas\s*\{\s*--c-slate-500:\s*var\(--c-slate-(\d+)\);\s*\}/.exec(CSS)?.[1];
    ok('css · light mode\'s muted text over the photo is the shade its veils are worked out for, dark mode keeps its own',
        Boolean(client) && muted === client.CANVAS_MUTED.light && client.CANVAS_MUTED.dark === '400', `css ${muted}, veils ${client?.CANVAS_MUTED?.light}/${client?.CANVAS_MUTED?.dark}`);
}

// ---- 5. text stays readable ------------------------------------------------------
console.log('\n5. text stays readable over the photo');
if (client) {
    const { PHOTO_LOOKS, INK_LOOKS, CANVAS_MUTED, photoShown, photoVeils, pagePhotoUrl, MIN_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH, PATTERN_STRENGTH_STEP } = client;
    const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const lum = (rgb) => {
        const [r, g, b] = rgb.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
    const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
    // Any colour a photo can hold: every grey, and the corners of the colour cube.
    const ANY = [...Array.from({ length: 52 }, (_, i) => [i * 5, i * 5, i * 5]),
        [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [0, 255, 255], [255, 0, 255]];
    const short = [];
    for (const mode of ['light', 'dark']) for (const tint of TINTS) {
        const ramp = themeRamp(mode, tint);
        const page = hexToRgb(ramp[mode === 'dark' ? '900' : '100']);
        // The canvas's muted text while a photo is behind it (index.css, checked in 4).
        const muted = hexToRgb(ramp[CANVAS_MUTED[mode]]);
        const plain = ratio(muted, page);
        const need = plain >= 4.5 ? 4.5 : plain * 0.97;
        for (const look of PHOTO_LOOKS) for (const colour of (INK_LOOKS.includes(look) ? COLOURS : COLOURS.slice(0, 1))) {
            // An ink look is the page and its inks (opaque), as the address names
            // them; the strongest ink is the ink itself. The rest can be anything.
            let under = ANY;
            if (INK_LOOKS.includes(look)) {
                const ink = new URL(pagePhotoUrl({ id: ID, look }, mode, tint, colour, 1280), 'http://x').searchParams.get('ink').split('-').map((h) => hexToRgb(`#${h}`));
                under = ink.length === 4
                    ? [0, 0.25, 0.5, 0.75, 1].flatMap((u) => [0, 0.5, 1].map((v) => mix(mix(ink[0], ink[1], u), mix(ink[3], ink[2], u), v)))
                    : ink;
            }
            for (let s = MIN_PATTERN_STRENGTH; s <= MAX_PATTERN_STRENGTH + 1e-9; s += PATTERN_STRENGTH_STEP) {
                const shown = photoShown(s);
                const veils = photoVeils(mode, tint, s, { id: ID, look }, colour);
                for (const [where, veil] of [['column', veils.lane], ['phone', veils.narrow]]) {
                    const worst = Math.min(...under.map((x) => ratio(muted, mix(mix(page, x, shown), page, veil))));
                    if (worst < need - 0.01) short.push(`${mode} ${tint} ${look} ${colour.mode} strength ${s} ${where}: ${worst.toFixed(2)} < ${need.toFixed(2)}`);
                }
            }
        }
    }
    ok('contrast · muted text over the photo clears AA wherever the plain page does', short.length === 0, `${short.length} short: ${short.slice(0, 4).join('; ')}`);
    // The same Strength shows the photo alike in both modes: the share of it
    // that reaches the eye (shown, less the veil over it) in light mode is at
    // least three quarters of dark mode's, on a phone and in the column.
    const unlike = [];
    for (const tint of TINTS) for (let s = MIN_PATTERN_STRENGTH; s <= MAX_PATTERN_STRENGTH + 1e-9; s += PATTERN_STRENGTH_STEP) {
        const seen = (mode) => {
            const veils = photoVeils(mode, tint, s, { id: ID, look: 'original' }, COLOURS[0]);
            return { phone: photoShown(s) * (1 - veils.narrow), column: photoShown(s) * (1 - veils.lane) };
        };
        const light = seen('light'), dark = seen('dark');
        for (const where of ['phone', 'column']) {
            if (light[where] < dark[where] * 0.75) unlike.push(`${tint} strength ${s} ${where}: ${(light[where] * 100).toFixed(1)}% vs ${(dark[where] * 100).toFixed(1)}%`);
        }
    }
    ok('contrast · the same Strength shows the photo alike in light and dark mode', unlike.length === 0, `${unlike.length} unlike: ${unlike.slice(0, 4).join('; ')}`);
}

// ---- 6. the real routes ------------------------------------------------------------
console.log('\n6. the real routes on a scratch library');
const { default: db } = await import('../server/database.js');
if (!/page-photo-gates-/.test(process.env.DB_PATH)) throw new Error('refusing to run against a library that is not the scratch one');
db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('ui_language', 'en');
const { createApp } = await import('../server/app.js');
const server = createServer(createApp());
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const photoDir = join(process.env.VAULT_ROOT, 'page-photo');
try {
    const upload = async (bytes, name = 'photo.png') => {
        const form = new FormData();
        form.append('photo', new Blob([bytes]), name);
        const res = await fetch(`${base}/api/page-photo`, { method: 'POST', body: form });
        let body = null;
        try { body = await res.json(); } catch { /* not json */ }
        return { status: res.status, body };
    };
    const PLACE = 'GPS 52.3676N 4.9041E serial-0042';
    const up = await upload(jpegWithExif(PLACE), 'holiday.jpg');
    ok('upload · a photo is kept and named by a hash', up.status === 200 && /^[a-f0-9]{64}$/.test(up.body?.id ?? '') && up.body.width === 320,
        JSON.stringify(up));
    const id = up.body?.id;
    const kept = id ? readFileSync(join(photoDir, `${id}.webp`)) : Buffer.alloc(0);
    ok('upload · what is kept is a re-encoded WebP, not the file sent', kept.subarray(8, 12).toString('latin1') === 'WEBP' && !kept.equals(JPEG),
        `${kept.length} bytes`);
    ok('upload · the camera\'s metadata is not kept', kept.length > 0 && !kept.includes(Buffer.from('serial-0042', 'latin1')) && !kept.includes(Buffer.from('Exif', 'latin1')),
        'the place the photo was taken is in the file kept');
    // Its header says 20000 x 20000: refused before a decoder is asked for 1.6 GB.
    const hugePng = Buffer.from(PNG);
    hugePng.writeUInt32BE(20000, 16);
    hugePng.writeUInt32BE(20000, 20);
    const huge = await upload(hugePng, 'huge.png');
    ok('upload · a picture too large to open is refused by its header', huge.status === 413 && huge.body?.reason === 'too_big', JSON.stringify(huge));
    const pictureType = (b) => (b.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : '');
    const looks = {};
    const cardBytes = {};
    for (const look of SERVER_LOOKS) {
        const q = SERVER_INK_LOOKS.includes(look) ? '&dark=0&page=f1f5f9&ink=336699' : '';
        const res = await fetch(`${base}/api/page-photo/${id}/${look}?w=320${q}`);
        const bytes = Buffer.from(await res.arrayBuffer());
        cardBytes[look] = bytes;
        looks[look] = { status: res.status, type: res.headers.get('content-type'), cache: res.headers.get('cache-control'), sniff: res.headers.get('x-content-type-options'), drawn: pictureType(bytes) };
    }
    const badLooks = Object.entries(looks).filter(([, r]) => r.status !== 200 || !r.drawn || r.type !== r.drawn || r.sniff !== 'nosniff' || !/private/.test(r.cache ?? '') || !/immutable/.test(r.cache ?? ''));
    ok('render · every look is served as the picture it is, kept privately for good by the browser', badLooks.length === 0, JSON.stringify(badLooks));
    // A card is the page's drawing made small: lines found at a card's own
    // size are under a pixel wide, and the card came back blank.
    const inkShare = async (bytes) => {
        const img = await loadImage(bytes);
        const c = createCanvas(img.width, img.height);
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const px = ctx.getImageData(0, 0, img.width, img.height).data;
        let inked = 0;
        for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i] - 0xf1) + Math.abs(px[i + 1] - 0xf5) + Math.abs(px[i + 2] - 0xf9) > 60) inked++;
        return inked / (px.length / 4);
    };
    const cardInk = cardBytes.lines?.length ? await inkShare(cardBytes.lines) : 0;
    ok('render · the lines card draws the lines, not a blank page', cardInk > 0.005, `${(cardInk * 100).toFixed(2)}% of the card inked`);
    // A grey ramp drawn as each marked look's card: in its middle grey the
    // card still shows marks, pixels of page and pixels of ink, where marks
    // spaced for the page would shrink into a flat grey.
    {
        const ramp = createCanvas(1280, 640);
        const rctx = ramp.getContext('2d');
        const grad = rctx.createLinearGradient(0, 0, 1280, 0);
        grad.addColorStop(0, '#000000');
        grad.addColorStop(1, '#ffffff');
        rctx.fillStyle = grad;
        rctx.fillRect(0, 0, 1280, 640);
        const rampImg = await loadImage(await ramp.encode('png'));
        const flat = [];
        for (const look of ['lines', 'waves', 'dots']) {
            const img = await loadImage(await drawLook(rampImg, { look, width: 320, dark: false, inks: ['#336699'], page: '#f1f5f9' }));
            const c = createCanvas(img.width, img.height);
            const ctx = c.getContext('2d');
            ctx.drawImage(img, 0, 0);
            const px = ctx.getImageData(0, 0, img.width, img.height).data;
            let page = 0, ink = 0, n = 0;
            for (let y = 0; y < img.height; y++) for (let x = Math.round(img.width * 0.35); x < img.width * 0.65; x++, n++) {
                const i = (y * img.width + x) * 4;
                if (Math.abs(px[i] - 0xf1) + Math.abs(px[i + 1] - 0xf5) + Math.abs(px[i + 2] - 0xf9) < 60) page++;
                if (Math.abs(px[i] - 0x33) + Math.abs(px[i + 1] - 0x66) + Math.abs(px[i + 2] - 0x99) < 90) ink++;
            }
            if (img.width !== 320 || page / n < 0.1 || ink / n < 0.1) flat.push(`${look} ${img.width} wide, page ${(page / n * 100).toFixed(0)}%, ink ${(ink / n * 100).toFixed(0)}%`);
        }
        ok('render · a card of lines, waves or dots still shows its marks', flat.length === 0, flat.join('; '));
    }
    const noPage = await fetch(`${base}/api/page-photo/${id}/lines?w=320&dark=0&ink=336699`);
    ok('render · an ink look without its page is refused', noPage.status === 400, `${noPage.status}`);
    // A photo a pixel tall or wide is still a photo: kept, and every look drawn.
    const thinBad = [];
    for (const [w, h] of [[3000, 1], [1, 3000]]) {
        const thin = createCanvas(w, h);
        const tctx = thin.getContext('2d');
        tctx.fillStyle = '#336699';
        tctx.fillRect(0, 0, w, h);
        tctx.fillStyle = '#f1f5f9';
        tctx.fillRect(0, 0, Math.ceil(w / 2), Math.ceil(h / 2));
        const t = await upload(await thin.encode('png'), 'thin.png');
        if (t.status !== 200) { thinBad.push(`${w}x${h} upload ${t.status} ${JSON.stringify(t.body)}`); continue; }
        for (const look of SERVER_LOOKS) {
            const q = SERVER_INK_LOOKS.includes(look) ? '&dark=0&page=f1f5f9&ink=336699' : '';
            const res = await fetch(`${base}/api/page-photo/${t.body.id}/${look}?w=1280${q}`);
            const bytes = Buffer.from(await res.arrayBuffer());
            if (res.status !== 200 || !pictureType(bytes)) thinBad.push(`${w}x${h} ${look} ${res.status}`);
        }
    }
    ok('upload · a photo a pixel tall or wide is kept and every look is drawn', thinBad.length === 0, thinBad.join('; '));
    const missing = await fetch(`${base}/api/page-photo/${'b'.repeat(64)}/original?w=320`);
    ok('render · a photo not kept is a 404 with words', missing.status === 404 && (await missing.json()).messageKey === 'No such photo', `${missing.status}`);

    const moving = await upload(apngOf(PNG), 'loop.png');
    ok('upload · a moving picture is refused with its reason', moving.status === 400 && moving.body?.reason === 'animated' && moving.body?.messageKey === 'This picture moves. Use a still photo.',
        JSON.stringify(moving));
    const svg = await upload(SVG, 'drawing.png');
    ok('upload · a drawing named .png is not a photo', svg.status === 400 && svg.body?.reason === 'unsupported' && svg.body?.messageKey === 'Use a JPEG, PNG or WebP photo.',
        JSON.stringify(svg));
    const none = await fetch(`${base}/api/page-photo`, { method: 'POST', body: new FormData() });
    ok('upload · nothing sent is refused', none.status === 400, `${none.status}`);

    const renders = () => (existsSync(join(photoDir, 'renders')) ? readdirSync(join(photoDir, 'renders')).filter((f) => f.startsWith(id)) : []);
    ok('render · each look drawn is kept for the next load', renders().length === SERVER_LOOKS.length, `${renders().length} renders`);
    // Light and dark, or two colours, shared one file name: one was served for the other.
    await (await fetch(`${base}/api/page-photo/${id}/tinted?w=320&dark=1&page=0f172a&ink=336699`)).arrayBuffer();
    await (await fetch(`${base}/api/page-photo/${id}/tinted?w=320&dark=0&page=f1f5f9&ink=993366`)).arrayBuffer();
    ok('render · each mode and each colour is a drawing of its own', renders().length === SERVER_LOOKS.length + 2, `${renders().length} renders`);
    // The worker keeps where the ink goes and paints it again in the next
    // colour: a second colour must be the drawing a fresh start makes of it.
    {
        const photoImg = await loadImage(readFileSync(join(photoDir, `${id}.webp`)));
        const wrong = [];
        for (const look of SERVER_INK_LOOKS) for (const dark of [true, false]) {
            const ask = `${base}/api/page-photo/${id}/${look}?w=320&dark=${dark ? 1 : 0}&page=203040&ink=`;
            await (await fetch(`${ask}aa5511`)).arrayBuffer();
            const again = Buffer.from(await (await fetch(`${ask}11cc88`)).arrayBuffer());
            const fresh = Buffer.from(await drawLook(photoImg, { look, width: 320, dark, inks: ['#11cc88'], page: '#203040' }));
            if (!again.equals(fresh)) wrong.push(`${look} ${dark ? 'dark' : 'light'}`);
        }
        ok('render · another colour of a look is the same drawing as one made fresh', wrong.length === 0, wrong.join(', '));
        ok('render · the looks are drawn off the server\'s thread', drawnByWorker() >= 16, `${drawnByWorker()} drawn by the worker`);
        const kept = () => readdirSync(join(photoDir, 'renders')).length;
        const before = kept();
        const draft = await fetch(`${base}/api/page-photo/${id}/lines?w=1280&dark=0&page=f1f5f9&ink=123456&draft=1`);
        const draftBytes = Buffer.from(await draft.arrayBuffer());
        ok('render · a draft for a colour being dragged is drawn and not kept', draft.status === 200 && !!pictureType(draftBytes) && kept() === before
            && !/immutable/.test(draft.headers.get('cache-control') ?? ''), `${draft.status}, ${kept() - before} kept`);
    }
    const nameIt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    nameIt.run('page_pattern_photo', JSON.stringify({ id, look: 'original' }));
    const delNamed = await fetch(`${base}/api/page-photo/${id}`, { method: 'DELETE' });
    const delNamedBody = await delNamed.json();
    ok('remove · the photo the setting still names is not removed through the route',
        delNamed.status === 200 && delNamedBody.removed === false && existsSync(join(photoDir, `${id}.webp`)) && renders().length > 0,
        `${delNamed.status} ${JSON.stringify(delNamedBody)}, ${renders().length} renders`);
    nameIt.run('page_pattern_photo', JSON.stringify({ id: '', look: 'original' }));
    const del = await fetch(`${base}/api/page-photo/${id}`, { method: 'DELETE' });
    ok('remove · the photo and every render of it leave the disk', del.status === 200 && !existsSync(join(photoDir, `${id}.webp`)) && renders().length === 0,
        `${del.status}, ${renders().length} renders left`);
    const badDel = await fetch(`${base}/api/page-photo/..%2F..%2Ftest.db`, { method: 'DELETE' });
    ok('remove · only a photo id is removed', badDel.status === 400 && existsSync(process.env.DB_PATH), `${badDel.status}`);

    // The queue and the disk, through the module the routes use.
    const old = new Date(Date.now() - 2 * PRUNE_GRACE_MS);
    const ink = { w: '320', dark: '0', ink: '336699', page: 'f1f5f9' };
    // Run beside a drawing, Remove deleted the photo, then the drawing was
    // written, and served from then on.
    const a = await storePhoto(PNG);
    const [drawnFile, removed] = await Promise.all([renderFile(renderRequest({ id: a.id, look: 'lines', ...ink })), removePhoto(a.id)]);
    ok('queue · Remove waits for a look being drawn, then deletes that drawing too',
        typeof drawnFile === 'string' && removed === true && !existsSync(drawnFile), `drawn ${drawnFile}, removed ${removed}`);
    // The route keeps the photo the setting names: a Remove sent while the
    // setting still names it (a save that failed, or has not landed) left the
    // setting naming a photo that was gone, and every look a 404.
    const named = await storePhoto(PNG);
    const namedLook = await renderFile(renderRequest({ id: named.id, look: 'original', w: '320' }));
    const namedRemoved = await removePhoto(named.id, [named.id]);
    ok('remove · the photo the setting still names is kept, with its drawings',
        namedRemoved === false && existsSync(join(photoDir, `${named.id}.webp`)) && !!namedLook && existsSync(namedLook),
        `removed ${namedRemoved}, photo ${existsSync(join(photoDir, `${named.id}.webp`))}, drawing ${!!namedLook && existsSync(namedLook)}`);
    await removePhoto(named.id);
    const b = await storePhoto(WEBP);
    const rb = renderRequest({ id: b.id, look: 'original', w: '320' });
    const fileB = await renderFile(rb);
    rmSync(join(photoDir, `${b.id}.webp`));
    ok('render · a drawing of a photo that is gone is never served', !!fileB && existsSync(fileB) && (await renderFile(rb)) === null,
        'a drawing of a removed photo was served');
    const c = await storePhoto(JPEG);
    const unwanted = await renderFile(renderRequest({ id: c.id, look: 'soft', w: '320' }), { wanted: () => false });
    ok('queue · a look nobody waits for any more is not drawn',
        unwanted === null && !readdirSync(join(photoDir, 'renders')).some((n) => n.startsWith(`${c.id}-soft`)), `drawn: ${unwanted}`);
    // Uploaded again, the photo is new again: the grace that keeps it until
    // the setting names it starts over.
    utimesSync(join(photoDir, `${c.id}.webp`), old, old);
    const again = await storePhoto(JPEG);
    ok('upload · the same photo uploaded again is not pruned before the setting names it',
        again.id === c.id && Date.now() - statSync(join(photoDir, `${c.id}.webp`)).mtimeMs < PRUNE_GRACE_MS, 'kept with its old time');
    const staleRoot = join(photoDir, `${c.id}.webp.1.deadbeef.tmp`);
    const staleRender = join(photoDir, 'renders', `${c.id}-soft-320-v${LOOKS_VERSION}.webp.1.deadbeef.tmp`);
    const writing = join(photoDir, `${c.id}.webp.2.cafef00d.tmp`);
    for (const f of [staleRoot, staleRender, writing]) writeFileSync(f, 'part');
    utimesSync(staleRoot, old, old);
    utimesSync(staleRender, old, old);
    prunePhotos([c.id]);
    ok('prune · a write\'s part left by a crash is swept, one being written is not',
        !existsSync(staleRoot) && !existsSync(staleRender) && existsSync(writing), `left: ${[staleRoot, staleRender].filter(existsSync).join(', ')}`);
    rmSync(writing);
    const filler = Array.from({ length: RENDER_KEEP + 2 }, (_, i) => join(photoDir, 'renders', `${c.id}-old-${i}-v${LOOKS_VERSION}.webp`));
    for (const f of filler) { writeFileSync(f, 'x'); utimesSync(f, old, old); }
    const newest = await renderFile(renderRequest({ id: c.id, look: 'original', w: '320' }));
    const left = readdirSync(join(photoDir, 'renders')).filter((n) => /\.(webp|jpg)$/.test(n));
    ok('render · the most recently used drawings are kept, RENDER_KEEP of them', left.length === RENDER_KEEP && !!newest && existsSync(newest), `${left.length} kept`);
    await removePhoto(c.id);
} finally {
    await new Promise((r) => server.close(r));
}

// ---- 7. the settings card ----------------------------------------------------------
console.log('\n7. the settings card');
{
    const PB = read('src/components/settings/PageBackground.tsx');
    ok('card · twelve cards on fixed lines: four, three or two', /PAGE_PATTERN_IDS\.map\(\(id, i\) => \(\s*<PictureCard/.test(PB)
        && /gridTemplateColumns: `repeat\(\$\{columns\}, minmax\(0, 1fr\)\)`/.test(PB) && /return fits\(4\) \? 4 : fits\(3\) \? 3 : 2;/.test(PB),
        'the grid is not drawn in the columns columnsFor picks');
    ok('card · the arrows move by the line the grid draws', /useRovingGrid\(\{\s*count: PAGE_PATTERN_IDS\.length,[\s\S]{0,80}?columns,/.test(PB),
        'useRovingGrid is not given the grid\'s own columns');
    ok('card · an arrow only selects; a press opens the picker for a card with no photo',
        /onSelect: i => select\(PAGE_PATTERN_IDS\[i\]\)/.test(PB) && /if \(id === 'photo' && noPhoto && !uploading\) pickPhoto\(chosen\);/.test(PB),
        'an arrow would open the picker, or a press would not');
    // The press chooses the card before the picker opens; closing the picker
    // with no file left it ticked with nothing in it.
    ok('card · a picker closed without a photo puts back the card chosen before',
        /addEventListener\('cancel', onCancel\)/.test(PB)
        && /s\.pagePattern === 'photo' && !s\.patternPhoto\.id\) void s\.setPagePattern\(back\)/.test(PB)
        && /onClick=\{\(\) => pickPhoto\(\)\}/.test(PB),
        'a cancelled picker leaves Your photo chosen with no photo');
    const takeBody = /const takePhoto = async \(file: File \| undefined, back: PagePatternId \| null\) => \{([\s\S]*?)\n    \};\n/.exec(PB)?.[1] ?? '';
    // A refused or failed pick left Your photo ticked with nothing in it, as a closed picker once did.
    // A save that failed after the upload rolled the photo back to none and
    // threw nothing, so the catch never ran.
    ok('card · a pick that brings no photo puts back the card chosen before: none, moving, unreadable, failed to send or to save',
        (takeBody.match(/putBack\(back\)/g) ?? []).length === 5 && /if \(!file\) return putBack\(back\);/.test(takeBody)
        && /await setPatternPhoto\(\{ id, look: before\.look \}\);[\s\S]{0,200}?if \(useStore\.getState\(\)\.patternPhoto\.id !== id\) return putBack\(back\);/.test(takeBody)
        && /catch \(err\) \{[^}]*putBack\(back\);/.test(takeBody) && /void takePhoto\(file, back\)/.test(PB),
        'a failed pick leaves Your photo chosen with no photo');
    ok('card · a moving picture is refused before it is redrawn to its first frame',
        takeBody.indexOf('isMovingPicture(') > -1 && takeBody.indexOf('isMovingPicture(') < takeBody.indexOf('prepareImage('),
        'redrawn before it is checked, or not checked');
    // Remove takes away the block it stands in: the focus fell to the top of the page.
    ok('card · Remove leaves the focus on the card now chosen',
        /focusChosen\.current = true;\s*await setPagePattern\('none'\);/.test(PB)
        && /querySelector<HTMLElement>\('\[role="radio"\]\[aria-checked="true"\]'\)\?\.focus\(\);\s*\}, \[chosen\]\);/.test(PB),
        'the focus is not moved after Remove');
    // No pattern refused: the photo card is back, so its photo stays named and kept.
    ok('card · Remove keeps the photo when No pattern could not be saved',
        /await setPagePattern\('none'\);\s*(\/\/[^\n]*\n\s*)*if \(useStore\.getState\(\)\.pagePattern !== 'none'\) \{ focusChosen\.current = false; return; \}\s*await setPatternPhoto\(\{ id: '', look: photo\.look \}\);/.test(PB),
        'the photo is cleared and deleted with the photo card still chosen');
    // Changed at once, the page stood blank until its picture was drawn, and
    // the cards came in after it.
    const STORE = read('src/store.ts');
    // A picture here arrives when the test says so.
    const asked = new Map();
    globalThis.Image = class { decode() { return new Promise((r) => asked.set(this.src, r)); } };
    const painter = await bundleTs('src/utils/pagePainter.ts', scratch, { what: 'the page changing in one step', needs: ['repaint'] });
    if (painter) {
        const log = [];
        const step = (name, page, cards = [`url("${name}-card")`], quick = true) => painter.repaint({ page: page && `url("${page}")`, cards, quick, paint: (all) => log.push(`${name}${all ? '+cards' : ''}`), paintCards: () => log.push(`${name} cards`) });
        const settle = () => new Promise((r) => setTimeout(r, 20));
        step('first', 'a');
        await settle();
        const waited = log.length === 0;
        step('second', 'b');
        step('third', 'c');
        for (const src of ['first-card', 'a', 'b', 'second-card', 'third-card', 'c']) { asked.get(src)?.(); await settle(); }
        ok('page · a change waits for its picture, the newest one wins, and the cards come with it', waited && log.at(-1)?.startsWith('third') && log.join().includes('third+cards') && !log.some((l) => l.startsWith('second')), JSON.stringify(log));
        log.length = 0;
        step('plain', null, []);
        await settle();
        ok('page · a page with no picture to fetch changes at once', log[0]?.startsWith('plain') === true, JSON.stringify(log));
        step('slow', 'never');
        await settle();
        log.length = 0;
        step('none', null, [], false);
        await settle();
        ok('page · a choice made while a slow picture loads does not wait for it', log[0] === 'none+cards', JSON.stringify(log));
    }
    ok('store · theme, tint, pattern and colour all change the page through that one step',
        ['setTheme', 'setPagePattern', 'setPatternPhoto'].every((f) => new RegExp(`\\n    ${f}: async[\\s\\S]{0,900}?paintPage\\(get\\);`).test(STORE))
        && ['setThemeTint', 'setPatternColour'].every((f) => new RegExp(`\\n    ${f}: async[\\s\\S]{0,900}?paintColour\\(get\\);`).test(STORE))
        && /const dragging = now - lastColourChangeAt < DRAG_REST_MS;/.test(STORE) && /paintPage\(get, dragging\);/.test(STORE) && /page: pagePicture\(mode, tint, pref\.colour, dragging\),/.test(STORE),
        'a drag asks for kept pictures, or a setting changes the page before its picture is ready');
    ok('card · a photo is redrawn before it is sent, and the one it replaces removed only once the new one is saved',
        /prepareImage\(file, \{ maxEdge: 2560, always: true \}\)/.test(PB)
        && /if \(useStore\.getState\(\)\.patternPhoto\.id !== id\) return putBack\(back\);\s*if \(before\.id && before\.id !== id\) \{\s*void api\.removePagePhoto\(before\.id\)/.test(PB),
        'the upload order changed');
    ok('card · Strength is the one slider a photo shares; size and spacing are a tile\'s', (PB.match(/<SliderLine\b/g) ?? []).length === 3
        && /\{isTile && <>\s*<SliderLine[\s\S]*?name=\{tr\("Size"\)\}/.test(PB), 'Size or Spacing shows for a photo');
    ok('card · the colour switch shows for a photo only in an ink look', /const showColour = isTile \|\| \(isPhoto && INK_LOOKS\.includes\(photo\.look\)\);/.test(PB),
        'colour shown for a look drawn without ink');
    // useElementWidth measures once, when its component mounts: the looks
    // appear only with a photo, so measured from the card they read 0 for good
    // and stood four in a row on a phone.
    const mainBody = /export function PageBackground\(\) \{([\s\S]*?)\n\}\n/.exec(PB)?.[1] ?? '';
    const looksBody = /function PhotoLooks\([\s\S]*?\n\}\n/.exec(PB)?.[0] ?? '';
    ok('card · the looks are measured by the part that mounts with them',
        (mainBody.match(/useElementWidth\(/g) ?? []).length === 1 && /useElementWidth\(gridRef\)/.test(mainBody)
        && /useElementWidth\(ref\)/.test(looksBody) && /<PhotoLooks\b/.test(mainBody),
        'a width measured on an element that is not there when its component mounts');
}

db.close();
try { rmSync(scratch, { recursive: true, force: true, maxRetries: 3 }); } catch { /* the runner removes its temp folder */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
