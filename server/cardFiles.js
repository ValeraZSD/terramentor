// Cards whose question is a file: a topic's photo (photoCards.js), a covered
// part of a picture (coverCards.js), and any card without words on its front,
// which shows or plays what it asks about.
//
// A downloaded course brings its pictures and sounds after its text
// (src/offline/media.ts), and one may not arrive. Without the file such a card
// can only be guessed, and the guess would move its next review. So where its
// file is not there it is not asked, and not counted among what is due; it is as
// due as before once the file is there. The page asks the same of a card in hand
// (src/offline/cardsAsked.ts).

/**
 * Is this card's question a file?
 * @param {{ photo_uuid?: string | null, covers?: string | null, front?: string | null }} card
 */
export const asksWithFile = (card) => card.photo_uuid != null || card.covers != null || !String(card.front ?? '').trim();

/**
 * Are the files a card asks with all here: those of its front?
 * @param {unknown} media the card's `media` column, as text or read
 * @param {(hash: string) => boolean} has
 */
export function frontHere(media, has) {
    try {
        const front = (typeof media === 'string' ? JSON.parse(media) : /** @type {any} */ (media))?.front;
        return Array.isArray(front) && front.length > 0 && front.every(m => typeof m?.hash === 'string' && has(m.hash));
    } catch { return false; }
}

/** Is this file here? Null: every file is, on the computer. @type {((hash: string) => boolean) | null} */
let here = null;
/**
 * This library has only some of its pictures and sounds (downloaded courses,
 * src/offline/engine): `has` says which, and `files_here(media)` is SQL over it.
 * @param {(hash: string) => boolean} has
 */
export function filesStayBehind(has) { here = has; }

/** What `trim()` takes off in JavaScript, for SQLite: by itself it takes spaces alone. */
const BLANK = `char(${[9, 10, 11, 12, 13, 32, 160, 5760, ...Array.from({ length: 11 }, (_, k) => 8192 + k), 8232, 8233, 8239, 8287, 12288, 65279].join()})`;

/**
 * SQL: can this card be asked here? Built when the query is, never at load.
 * @param {string} alias
 */
export const askableSql = (alias) => (here === null ? '1' : `((${alias}.photo_uuid IS NULL AND ${alias}.covers IS NULL AND TRIM(${alias}.front, ${BLANK}) <> '') OR files_here(${alias}.media))`);
/**
 * The same for a card in hand.
 * @param {Parameters<typeof asksWithFile>[0] & { media?: unknown }} card
 */
export const isAskable = (card) => here === null || !asksWithFile(card) || frontHere(card.media, here);
