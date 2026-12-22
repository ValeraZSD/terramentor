/**
 * Photos in the assistant's answers (server/chatPhotos.js).
 *
 * The model places a photo by its number, `[[photo:N]]`; the server turns each
 * one it accepts into the photo's id on a line of its own when the answer is
 * stored (the lessons' `[[photo:<uuid>]]`, src/utils/photoMarkers.ts), and
 * hands the photos over with the message. So a NUMBER is never drawn: while
 * the answer arrives it is taken out, half-written ones included, and the
 * photo appears when the stored answer replaces the streamed one.
 */

/** What a marker says after its number, piece by piece, as the server reads it (`PIECE` there). */
const PIECE_LINE = /(?:(?!\]\](?!\])|\[\[|\][ \t]*\r?\n(?![ \t]*\|))[^|\r\n]|\[\[[ \t]*src[^[\]\r\n]{0,80}\]\])*/.source;
const PIECE_BREAK = /\r?\n(?![ \t]*(?:\r?\n|[-*+][ \t]|\d{1,9}[.)][ \t]|#{1,6}[ \t]|>|`{3}|~{3}))/.source;
const PIECE = `\\|${PIECE_LINE}(?:${PIECE_BREAK}${PIECE_LINE})?`;
/** A number the model wrote, not yet a stored photo: any digits, as the server reads them (`[[photo:0001]]` is photo 1), with or without its name and the parts it boxes. The spaces before it are read once, from the first: a long run of them held the page. */
const NUMBERED = new RegExp(`(?:(?<![ \\t])[ \\t]+)?\\[\\[\\s*photo\\s*:\\s*\\d+\\s*(?:${PIECE})*\\]\\][ \\t]*`, 'gi');
/** The start of one still arriving at the very end: `[[`, `[[pho`, `[[photo:1`. */
const ARRIVING = new RegExp(`\\[\\[(?:\\s*p(?:h(?:o(?:t(?:o(?:\\s*:(?:\\s*\\d+)?)?)?)?)?)?\\s*(?:\\]|(?:${PIECE})+(?:\\[\\[[^[\\]\\r\\n]*\\]?)?)?)?$`, 'i');

/** The text with every numbered photo marker taken out (and, `streaming`, a half-written one at its end). */
export function withoutPhotoDrafts(text: string, streaming = false): string {
    if (typeof text !== 'string' || !text.includes('[[')) return text;
    let out = text.replace(NUMBERED, '');
    if (streaming) out = out.replace(ARRIVING, '');
    return out === text ? text : out.replace(/\n{3,}/g, '\n\n');
}

const SRC = /^\/api\/ai\/photos\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Is this the app's own address for a kept chat photo? Nothing else is drawn. */
export const isChatPhotoSrc = (src: unknown): src is string => typeof src === 'string' && SRC.test(src);
