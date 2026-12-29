// Cards whose question is a file: a topic's photo (photoCards.js), a covered
// part of a picture (coverCards.js), and any card without words on its front,
// which shows or plays what it asks about.
//
// A downloaded course has no pictures or sounds in it: files stay on the
// computer (offlineCopy.js). Without the file such a card can only be guessed,
// and the guess would move its next review. So where there are no files it is not
// asked, and not counted among what is due; it is as due as before once the
// computer is there. The page asks the same of a card in hand
// (src/offline/cardsAsked.ts).

/**
 * Is this card's question a file?
 * @param {{ photo_uuid?: string | null, covers?: string | null, front?: string | null }} card
 */
export const asksWithFile = (card) => card.photo_uuid != null || card.covers != null || !String(card.front ?? '').trim();

let files = true;
/** This library has no pictures or sounds (downloaded courses, src/offline/engine). */
export function filesStayBehind() { files = false; }

/** What `trim()` takes off in JavaScript, for SQLite: by itself it takes spaces alone. */
const BLANK = `char(${[9, 10, 11, 12, 13, 32, 160, 5760, ...Array.from({ length: 11 }, (_, k) => 8192 + k), 8232, 8233, 8239, 8287, 12288, 65279].join()})`;

/**
 * SQL: can this card be asked here? Built when the query is, never at load.
 * @param {string} alias
 */
export const askableSql = (alias) => (files ? '1' : `(${alias}.photo_uuid IS NULL AND ${alias}.covers IS NULL AND TRIM(${alias}.front, ${BLANK}) <> '')`);
/**
 * The same for a card in hand.
 * @param {Parameters<typeof asksWithFile>[0]} card
 */
export const isAskable = (card) => files || !asksWithFile(card);
