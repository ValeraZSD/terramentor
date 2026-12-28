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

/** What a marker says after its number, piece by piece, as the server reads it (`PIECE` there, which says why). */
const PIECE_LINE = /(?:[^|[\]\r\n]|\[[^|[\]\r\n]*\]|\](?=\]\])|\[\[[ \t]*src[^|[\]\r\n]{0,80}\]\])*/.source;
const BOX = /\d[\d.]{0,7}(?:[ \t]{0,3},[ \t]{0,3}\d[\d.]{0,7}|[ \t]{1,3}\d[\d.]{0,7}){3}/.source;
const BLOCK_START = /[ \t]*(?:[-*+][ \t]|\d{1,9}[.)][ \t]|#{1,6}[ \t]|>|`{3}|~{3})/.source;
const PIECE_BREAK = `\\r?\\n(?=[ \\t]{0,20}(?:\\|[ \\t]{0,20})?${BOX}[ \\t]{0,20}(?:\\||\\]\\]|\\r?\\n)|(?!${BLOCK_START})[ \\t]{0,20}\\|?[^|[\\]\\r\\n]{0,80}(?:(?:\\[[^|[\\]\\r\\n]{0,40}\\])?(?:\\r?\\n[ \\t]{0,20})?\\]\\]|\\|[ \\t]{0,20}(?:\\r?\\n[ \\t]{0,20})?${BOX}))`;
const PIECE = `\\|${PIECE_LINE}(?:${PIECE_BREAK}${PIECE_LINE}){0,2}`;
/** A number the model wrote, not yet a stored photo: any digits, as the server reads them (`[[photo:0001]]` is photo 1), with or without its name and the parts it boxes. The spaces before it are read once, from the first: a long run of them held the page. */
const NUMBERED = new RegExp(`(?:(?<![ \\t])[ \\t]+)?\\[\\[\\s*photo\\s*:\\s*\\d+\\s*(?:${PIECE})*\\]\\][ \\t]*`, 'gi');
/** The start of one still arriving at the very end: `[[`, `[[pho`, `[[photo:1`. A few words on a new line may yet be its own, so they wait; the server keeps them where they were not. */
const ARRIVING_PIECE = `\\|${PIECE_LINE}(?:\\r?\\n(?!${BLOCK_START}|[ \\t]*\\r?\\n)[ \\t]{0,20}\\|?[^|[\\]\\r\\n]{0,80}){0,2}(?:\\]|\\[[^|[\\]\\r\\n]*\\]{0,2}|\\[\\[[^|[\\]\\r\\n]*\\]?)?`;
const ARRIVING = new RegExp(`\\[\\[(?:\\s*p(?:h(?:o(?:t(?:o(?:\\s*:(?:\\s*\\d+)?)?)?)?)?)?\\s*(?:\\]|(?:${PIECE})*(?:${ARRIVING_PIECE})?))?$`, 'i');

/** The text with every numbered photo marker taken out (and, `streaming`, a half-written one at its end). */
export function withoutPhotoDrafts(text: string, streaming = false): string {
    if (typeof text !== 'string' || !text.includes('[[')) return text;
    // One written inside a sentence leaves the space it stood between.
    let out = text.replace(NUMBERED, (m: string, at: number) => {
        const before = text[at - 1], after = text[at + m.length];
        const spaced = /^[ \t]|[ \t]$/.test(m);
        return spaced && before && after && !/\s/.test(before) && !/[\s.,;:!?)]/.test(after) ? ' ' : '';
    });
    if (streaming) out = out.replace(ARRIVING, '');
    return out === text ? text : out.replace(/\n{3,}/g, '\n\n');
}

const SRC = /^\/api\/ai\/photos\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Is this the app's own address for a kept chat photo? Nothing else is drawn. */
export const isChatPhotoSrc = (src: unknown): src is string => typeof src === 'string' && SRC.test(src);
