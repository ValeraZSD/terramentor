// server/fileKinds.js — what a stored file is, worked out from its bytes.
//
// A file's name, extension or row says what someone claimed it is; only the
// bytes say what a browser would make of it. Card media are served under the
// type found here (routes/media.js), originals only when the bytes agree with
// the kind their row names (routes/documents.js), and a file that arrives from
// another copy (syncFiles.js) is refused unless its bytes are a kind its store
// holds.
//
// No imports: the sync code and the routes both read it.

// Magic bytes decide the type. The extension is attacker-controlled and often
// wrong, so it is never consulted.

const startsWith = (buf, bytes, offset = 0) =>
    bytes.every((b, i) => buf[offset + i] === b);

const ascii = (buf, offset, text) =>
    [...text].every((ch, i) => buf[offset + i] === ch.charCodeAt(0));

/**
 * What this actually is, from its first bytes. Returns null for anything not
 * recognised, which is what gets it dropped rather than served.
 */
export function sniffMediaType(buf) {
    if (!buf || buf.length < 12) return null;

    if (startsWith(buf, [0xff, 0xd8, 0xff])) return { kind: 'image', mime: 'image/jpeg', ext: 'jpg' };
    if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: 'image', mime: 'image/png', ext: 'png' };
    if (startsWith(buf, [0x47, 0x49, 0x46, 0x38])) return { kind: 'image', mime: 'image/gif', ext: 'gif' };
    if (ascii(buf, 0, 'RIFF') && ascii(buf, 8, 'WEBP')) return { kind: 'image', mime: 'image/webp', ext: 'webp' };
    if (startsWith(buf, [0x42, 0x4d])) return { kind: 'image', mime: 'image/bmp', ext: 'bmp' };
    // AVIF / HEIC share the ISO-BMFF `ftyp` box; the brand distinguishes them.
    if (ascii(buf, 4, 'ftyp')) {
        // Spelt from the bytes: the page reads a chosen file here too, and has no Buffer.
        const brand = String.fromCharCode(...buf.subarray(8, 12));
        if (brand === 'avif' || brand === 'avis') return { kind: 'image', mime: 'image/avif', ext: 'avif' };
        if (brand.startsWith('hei') || brand.startsWith('mif')) return { kind: 'image', mime: 'image/heic', ext: 'heic' };
        // The same box starts MP4/M4A audio.
        if (brand === 'M4A ' || brand === 'M4B ' || brand.startsWith('mp4') || brand === 'isom') {
            return { kind: 'audio', mime: 'audio/mp4', ext: 'm4a' };
        }
    }
    // SVG is not accepted: it is a script host and these files are served from
    // the app's own origin.
    if (ascii(buf, 0, '<svg') || (ascii(buf, 0, '<?xml') && buf.slice(0, 200).includes('<svg'))) return null;

    if (ascii(buf, 0, 'ID3')) return { kind: 'audio', mime: 'audio/mpeg', ext: 'mp3' };
    // A bare MPEG frame sync — an MP3 with no ID3 tag at all.
    if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return { kind: 'audio', mime: 'audio/mpeg', ext: 'mp3' };
    if (ascii(buf, 0, 'OggS')) return { kind: 'audio', mime: 'audio/ogg', ext: 'ogg' };
    if (ascii(buf, 0, 'fLaC')) return { kind: 'audio', mime: 'audio/flac', ext: 'flac' };
    if (ascii(buf, 0, 'RIFF') && ascii(buf, 8, 'WAVE')) return { kind: 'audio', mime: 'audio/wav', ext: 'wav' };

    return null;
}


/** Kinds an original (documents.file_type) is read as, and the first bytes each must have. */
const ORIGINAL_KINDS = ['pdf', 'docx', 'xlsx', 'pptx', 'text', 'jpg', 'png', 'webp'];

const isPdf = (buf) => buf.length >= 5 && buf.toString('latin1', 0, 5) === '%PDF-';
// "PK\x03\x04", or the empty / spanned-archive markers PK\x05\x06 / PK\x07\x08.
const isZip = (buf) => buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07);
// A UTF-16 text file carries a byte-order mark and a NUL in every other byte.
const isUtf16 = (buf) => buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe && !(buf[2] === 0 && buf[3] === 0))
    || (buf[0] === 0xfe && buf[1] === 0xff));

/**
 * Plain text or binary, from the head: a NUL byte, or more than one in ten
 * bytes a control character other than tab, line feed, form feed, carriage
 * return and escape, is binary.
 */
export function looksBinary(buf) {
    const n = Math.min(buf.length, 8000);
    if (n === 0) return false;
    let suspicious = 0;
    for (let i = 0; i < n; i++) {
        const b = buf[i];
        if (b === 0) return true;
        if (b < 9 || (b > 13 && b < 27) || (b > 27 && b < 32)) suspicious++;
    }
    return suspicious / n > 0.1;
}

/**
 * What an original is, from its first bytes (8,000 are enough): `pdf`,
 * `zip` (an Office file), `jpg`, `png`, `webp`, `text`; null for any other
 * binary, which no route serves as anything but a download.
 */
export function originalKind(buf) {
    if (!buf || !buf.length) return null;
    if (isPdf(buf)) return 'pdf';
    if (isZip(buf)) return 'zip';
    // Only a picture's signature decides here: the sound and BMP tests are
    // loose enough that text ("ID3 ...", "BM...", a UTF-16 mark) passes them.
    const media = sniffMediaType(buf);
    if (media && ['jpg', 'png', 'webp'].includes(media.ext)) return media.ext;
    if (isUtf16(buf) || !looksBinary(buf)) return 'text';
    return null;
}

/** Whether bytes of `kind` (originalKind) may be served as an original's `fileType`. */
export function kindAgrees(fileType, kind) {
    if (!ORIGINAL_KINDS.includes(fileType) || kind == null) return false;
    return ['docx', 'xlsx', 'pptx'].includes(fileType) ? kind === 'zip' : kind === fileType;
}
