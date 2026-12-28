// A card the learner writes: a question and an answer, each with words, a
// picture, a sound, or any of these together. No model is asked anything.
import db from './database.js';
import { sha256 } from './vaultStorage.js';
import { keepFile } from './storageRoom.js';
import { sniffMediaType } from './fileKinds.js';
import { CARD_SIDE_MAX, cardTopic } from './assistantWrites.js';
import { statusError } from './clientError.js';
import { freeMediaFiles } from './vaultBlobs.js';

/** The most one attached picture or sound may take. */
export const CARD_FILE_BYTES = 20 * 1024 * 1024;

/** @typedef {'front' | 'back'} Side */
/** @typedef {'image' | 'audio'} Kind */
/** @typedef {{ side: Side, kind: Kind, mime: string, buffer: Buffer, hash: string, name: string }} CardFile */
/** @typedef {{ id: number, front: string, back: string, media: string | null }} CardRow */

/** The form's file fields: the side and the kind each belongs to. */
export const CARD_FILES = ['front_image', 'front_audio', 'back_image', 'back_audio'];

/**
 * What an uploaded file is, by its first bytes. Refused when it is not the kind its field takes.
 * @param {string} field @param {{ buffer: Buffer, originalname?: string }} file @returns {CardFile}
 */
function readFile(field, file) {
    const [side, kind] = /** @type {[Side, Kind]} */ (field.split('_'));
    const type = sniffMediaType(file.buffer);
    // No browser but Safari draws HEIC; the page turns one into a JPEG where it can.
    if (!type || type.kind !== kind || type.ext === 'heic') {
        throw statusError(400, kind === 'image' ? 'That file is not a picture the app can show.' : 'That file is not a sound the app can play.');
    }
    // eslint-disable-next-line no-control-regex
    const name = String(file.originalname ?? '').replace(/^.*[\\/]/, '').replace(/[\u0000-\u001f\u007f]/g, '').slice(-200);
    return { side, kind, mime: type.mime, buffer: file.buffer, hash: sha256(file.buffer), name: name || `${kind}.${type.ext}` };
}

/** @param {string | null} media @param {Side} side */
const storedFiles = (media, side) => {
    try { return (/** @type {{ hash: string }[]} */ (JSON.parse(media ?? '')?.[side] ?? [])).map(m => m.hash).sort().join(); } catch { return ''; }
};
/** Two questions that read the same, however they are spaced or capitalised. @param {string} text */
const plain = (text) => text.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Add the learner's own card to a topic.
 *
 * Returns `{ card, existed }`; `existed` when the topic has this very card
 * already, so a card sent twice after a lost answer is not made twice. A card
 * with the same question and another answer is refused with 409 and `same`, the
 * card that is there, unless `again` says the learner saw it.
 *
 * Nothing is written, no file either, before every check has passed, and a
 * failure after that takes back the files it wrote.
 *
 * @param {{ nodeId: number | string, front?: unknown, back?: unknown, again?: boolean }} card
 * @param {Record<string, { buffer: Buffer, originalname?: string }>} [files]
 */
export function addNewCard({ nodeId, front, back, again = false }, files = {}) {
    const words = { front: String(front ?? '').trim(), back: String(back ?? '').trim() };
    const kept = CARD_FILES.filter(f => files[f]).map(f => readFile(f, files[f]));
    /** @param {Side} side @param {Kind} [kind] */
    const has = (side, kind) => kept.some(f => f.side === side && (!kind || f.kind === kind));
    if ((!words.front && !has('front')) || (!words.back && !has('back'))) throw statusError(400, 'A card needs a front and a back.');
    if (words.front.length > CARD_SIDE_MAX || words.back.length > CARD_SIDE_MAX) {
        // The form's fields stop there: only words hidden into a full answer pass it.
        throw Object.assign(new Error(`A card side is limited to ${CARD_SIDE_MAX} characters.`), { status: 400 });
    }
    const topic = /** @type {{ id: number, project_id: number }} */ (cardTopic(nodeId));
    // The answer is read beside the picture it is about, as on a photo card (server/photoCards.js).
    const asked = kept.find(f => f.side === 'front' && f.kind === 'image');
    if (asked && !has('back', 'image')) kept.push({ ...asked, side: 'back' });

    /** @param {Side} side */
    const hashes = (side) => kept.filter(f => f.side === side).map(f => f.hash).sort().join();
    // A card of a covered picture asks for a part of it (server/coverCards.js), not this question.
    const same = /** @type {CardRow[]} */ (db.prepare('SELECT * FROM live_flashcards flashcards WHERE node_id = ? AND cover_set IS NULL ORDER BY id').all(topic.id))
        .filter(c => plain(c.front) === plain(words.front) && storedFiles(c.media, 'front') === hashes('front'));
    const twin = same.find(c => c.front.trim() === words.front && c.back.trim() === words.back && storedFiles(c.media, 'back') === hashes('back'));
    if (twin) return { card: twin, existed: true };
    if (same.length && !again) {
        throw Object.assign(statusError(409, 'This topic already has a card with this question.'), { same: same[0] });
    }

    /** @param {CardFile} f */
    const entry = (f) => ({
        hash: f.hash, kind: f.kind, name: f.name,
        // The line it belongs to: its button stands beside those words.
        ...(f.kind === 'audio' && words[f.side] ? { at: words[f.side] } : {}),
        // The picture is the whole question, so nothing may read its name out.
        ...(f.kind === 'image' && f.side === 'front' && !words.front ? { prompt: true } : {}),
    });
    const media = kept.length
        ? JSON.stringify({ front: kept.filter(f => f.side === 'front').map(entry), back: kept.filter(f => f.side === 'back').map(entry) })
        : null;
    const insert = db.transaction(() => {
        const file = db.prepare('INSERT OR IGNORE INTO media_files (project_id, hash, filename, mime, kind, size) VALUES (?, ?, ?, ?, ?, ?)');
        for (const f of kept) file.run(topic.project_id, f.hash, f.name, f.mime, f.kind, f.buffer.length);
        // Every card starts new (next_review NULL): the scheduler decides when it is first shown.
        return Number(db.prepare('INSERT INTO flashcards (node_id, front, back, media) VALUES (?, ?, ?, ?)')
            .run(topic.id, words.front, words.back, media).lastInsertRowid);
    });
    /** @type {string[]} */
    const written = [];
    try {
        for (const f of kept) {
            if (keepFile('media', f.buffer).fresh) written.push(f.hash);
        }
        return { card: db.prepare('SELECT * FROM live_flashcards flashcards WHERE id = ?').get(insert()), existed: false };
    } catch (e) {
        // No room for the second file, or no row: the first one goes too.
        freeMediaFiles(written);
        throw e;
    }
}
