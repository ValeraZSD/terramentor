// server/imageHeader.js — what a picture is, read off its first bytes, before
// anything decodes it: its format, its width and height, and whether it moves.
// A decoder is asked to draw a picture only after its size is known to fit.

/**
 * A GIF's sides: the canvas its header names or, where the first frame reaches
 * past it, that frame. Browsers and decoders make room for the frame, so the
 * header alone would let a picture of any size through a limit.
 */
function gifSize(buf) {
    let width = buf.readUInt16LE(6), height = buf.readUInt16LE(8);
    let p = 13 + (buf[10] & 0x80 ? 3 * 2 ** ((buf[10] & 7) + 1) : 0);
    // Extensions (0x21) stand before the frame (0x2c): a label, then blocks up to an empty one.
    while (buf[p] === 0x21) {
        p += 2;
        while (buf[p]) p += buf[p] + 1;
        p++;
    }
    if (buf[p] === 0x2c && p + 9 <= buf.length) {
        width = Math.max(width, buf.readUInt16LE(p + 1) + buf.readUInt16LE(p + 5));
        height = Math.max(height, buf.readUInt16LE(p + 3) + buf.readUInt16LE(p + 7));
    }
    return { width, height };
}

/** Width and height read off a picture's header, or nulls. */
export function imageSize(buf) {
    try {
        if (buf[0] === 0x89 && buf[1] === 0x50) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
        if (buf.slice(0, 3).toString('latin1') === 'GIF') return gifSize(buf);
        if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') {
            const fmt = buf.slice(12, 16).toString('latin1');
            if (fmt === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
            if (fmt === 'VP8L') {
                const b = buf.readUInt32LE(21);
                return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
            }
            if (fmt === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
        }
        if (buf[0] === 0xff && buf[1] === 0xd8) {
            let p = 2;
            while (p + 9 < buf.length) {
                if (buf[p] !== 0xff) { p++; continue; }
                const marker = buf[p + 1];
                // Walked as the decoder walks it (libjpeg's next_marker): a
                // marker may be padded with any number of 0xFF fill bytes, a
                // stuffed FF 00 is skipped, and TEM (01), RSTn (d0-d7), SOI and
                // EOI carry no length. Read as a length, any of them jumps into a
                // segment's payload, where an embedded thumbnail's frame would be
                // taken for the picture's.
                if (marker === 0xff) { p++; continue; }
                if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { p += 2; continue; }
                // The scan starts at SOS: a frame not met before it is no frame.
                if (marker === 0xda) break;
                const len = buf.readUInt16BE(p + 2);
                // Every start-of-frame marker but DHT (c4), JPG (c8) and DAC (cc).
                if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
                    return { width: buf.readUInt16BE(p + 7), height: buf.readUInt16BE(p + 5) };
                }
                p += 2 + len;
            }
        }
    } catch { /* a header we cannot read is a size we do not know */ }
    return { width: null, height: null };
}

/** More boxes on one level than a real AVIF has: a file of empty ones must not hold up the server. */
const MAX_BOXES = 10_000;
/** The boxes of an AVIF file between two places: `{ type, from, to }`, `from` past the box's own header. */
function* boxesOf(buf, from, to) {
    for (let p = from, left = MAX_BOXES; p + 8 <= to && left > 0; left--) {
        const long = buf.readUInt32BE(p) === 1, size = long ? Number(buf.readBigUInt64BE(p + 8)) : buf.readUInt32BE(p) || to - p;
        if (size < 8 || p + size > to) return;
        yield { type: buf.toString('latin1', p + 4, p + 8), from: p + (long ? 16 : 8), to: p + size };
        p += size;
    }
}

/**
 * An AVIF's sides as it is shown, a quarter turn (`irot`) included. A file holds
 * several pictures (the tiles of a large one, a mask, a thumbnail), each with a
 * size: the main one's (`pitm`) is wanted.
 */
function avifSize(buf) {
    const inside = (box, type, skip = 0) => {
        if (box) for (const b of boxesOf(buf, box.from + skip, box.to)) if (b.type === type) return b;
    };
    try {
        const meta = inside({ from: 0, to: buf.length }, 'meta'), pitm = inside(meta, 'pitm', 4), iprp = inside(meta, 'iprp', 4), ipma = inside(iprp, 'ipma');
        const properties = [...boxesOf(buf, inside(iprp, 'ipco').from, inside(iprp, 'ipco').to)];
        const main = buf[pitm.from] ? buf.readUInt32BE(pitm.from + 4) : buf.readUInt16BE(pitm.from + 4);
        const wideIds = buf[ipma.from] > 0, wide = buf[ipma.from + 3] & 1;
        let p = ipma.from + 8;
        for (let left = buf.readUInt32BE(ipma.from + 4); left > 0 && p < ipma.to; left--) {
            const id = wideIds ? buf.readUInt32BE(p) : buf.readUInt16BE(p), held = buf[p + (wideIds ? 4 : 2)];
            p += wideIds ? 5 : 3;
            const own = Array.from({ length: held }, (_, i) => properties[(wide ? buf.readUInt16BE(p + i * 2) & 0x7fff : buf[p + i] & 0x7f) - 1]).filter(Boolean);
            p += held * (wide ? 2 : 1);
            if (id !== main) continue;
            const size = own.find(b => b.type === 'ispe'), turn = own.find(b => b.type === 'irot');
            const width = buf.readUInt32BE(size.from + 4), height = buf.readUInt32BE(size.from + 8);
            return turn && buf[turn.from] & 1 ? { width: height, height: width } : { width, height };
        }
    } catch { /* a header we cannot read is a size we do not know */ }
    return { width: null, height: null };
}

/** A JPEG's EXIF orientation, 1 to 8; 1 when it says none. */
function jpegOrientation(buf) {
    try {
        for (let p = 2; p + 4 < buf.length && buf[p] === 0xff;) {
            const marker = buf[p + 1];
            if (marker === 0xff) { p++; continue; }
            if (marker === 0xda || marker === 0xd9) break;
            const len = buf.readUInt16BE(p + 2);
            if (marker === 0xe1 && buf.slice(p + 4, p + 8).toString('latin1') === 'Exif') {
                const t = p + 10, end = p + 2 + len;
                const little = buf.slice(t, t + 2).toString('latin1') === 'II';
                const u16 = (at) => (little ? buf.readUInt16LE(at) : buf.readUInt16BE(at));
                const dir = t + (little ? buf.readUInt32LE(t + 4) : buf.readUInt32BE(t + 4));
                for (let i = 0, n = u16(dir); i < n; i++) {
                    const at = dir + 2 + i * 12;
                    if (at + 12 > end) break;
                    if (u16(at) === 0x0112) { const v = u16(at + 8); return v >= 1 && v <= 8 ? v : 1; }
                }
                return 1;
            }
            p += 2 + len;
        }
    } catch { /* a tag we cannot read is no turn */ }
    return 1;
}

/**
 * Width and height as a browser shows the picture: a photo stored on its side
 * is stood up first. A place on a picture (server/pictureCovers.js) is a place
 * on this one. Nulls for a kind whose header this module does not read.
 */
export function shownSize(buf) {
    if (buf.length >= 26 && buf[0] === 0x42 && buf[1] === 0x4d && buf.readUInt32LE(14) >= 40) {
        // A negative height is a picture stored from the top down.
        return { width: Math.abs(buf.readInt32LE(18)), height: Math.abs(buf.readInt32LE(22)) };
    }
    // `avis` is an AVIF that moves; the store takes both (server/fileKinds.js).
    if (/^ftypavi[fs]$/.test(buf.toString('latin1', 4, 12))) return avifSize(buf);
    const { width, height } = imageSize(buf);
    return buf[0] === 0xff && jpegOrientation(buf) >= 5 ? { width: height, height: width } : { width, height };
}

/**
 * A still photo's header: `{ type, width, height, animated }` for a JPEG, a
 * PNG or a WebP, null for anything else. `animated` is an APNG (an `acTL`
 * chunk before the first image data) or an animated WebP (the VP8X animation
 * flag): a decoder draws such a picture's first frame only, so a moving
 * picture is refused rather than shown as a still the learner did not choose.
 * @param {Buffer} buf
 */
export function stillPhotoHeader(buf) {
    if (!buf || buf.length < 32) return null;
    const ascii = (at, text) => buf.slice(at, at + text.length).toString('latin1') === text;
    let type = null;
    let animated = false;
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) type = 'jpeg';
    else if (buf[0] === 0x89 && ascii(1, 'PNG\r\n\x1a\n')) {
        type = 'png';
        // Chunks: length (4), name (4), data, crc (4). acTL must come before IDAT.
        let p = 8;
        while (p + 8 <= buf.length) {
            const name = buf.slice(p + 4, p + 8).toString('latin1');
            if (name === 'acTL') { animated = true; break; }
            if (name === 'IDAT' || name === 'IEND') break;
            p += 12 + buf.readUInt32BE(p);
        }
    } else if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) {
        type = 'webp';
        if (ascii(12, 'VP8X')) animated = (buf[20] & 0x02) !== 0;
    }
    if (!type) return null;
    const { width, height } = imageSize(buf);
    return { type, width, height, animated };
}
