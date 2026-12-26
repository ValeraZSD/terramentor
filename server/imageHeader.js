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
