// Takes the photos named in server/removedPhotos.js out of this library: the
// topic's photo, its card, a picture with covered parts, a photo under an
// answer, the credit with each, and the stored file once nothing names it. The
// topic offers Look again.
//
// The file goes, not the learner's work. A card that still asks and answers
// without the picture stays, with its schedule. One that does not is taken off
// the learner's hands like a reported one (`BY_APP`), its answers kept; only a
// photo card never answered goes for good, so that the next photo gets its own.
// The same bytes the learner added themselves carry no such credit and stay.

import db from './database.js';
import { freeMediaFiles, freeVaultBlobs } from './vaultBlobs.js';
import { isRemoved, removedFiles } from './removedPhotos.js';
import { BY_APP, purge, softDelete } from './softDelete.js';
import { statementCache } from './statements.js';

const stmt = statementCache();

/** The file a credit's source page on Commons is of, by either form of its address. @param {any} source */
function titleOf(source) {
    try {
        const u = new URL(source);
        return u.host === 'commons.wikimedia.org' ? u.searchParams.get('title') ?? decodeURIComponent(u.pathname.replace(/^\/wiki\//, '')) : '';
    } catch { return ''; }
}

/** Still named in the course of this `media_files` row: by a card or a question, a deleted one too, or a topic's photo. */
const NAMED = `EXISTS (SELECT 1 FROM nodes n /* with deleted */ JOIN flashcards f /* with deleted */ ON f.node_id = n.id
        WHERE n.project_id = media_files.project_id AND f.media IS NOT NULL AND instr(f.media, media_files.hash) > 0)
    OR EXISTS (SELECT 1 FROM nodes n /* with deleted */ JOIN quizzes q /* with deleted */ ON q.node_id = n.id
        WHERE n.project_id = media_files.project_id AND instr(q.questions, media_files.hash) > 0)
    OR EXISTS (SELECT 1 FROM nodes n /* with deleted */ JOIN node_photos p ON p.node_id = n.id
        WHERE n.project_id = media_files.project_id AND p.hash = media_files.hash)`;

/** Returns how many places held one. @param {Set<string>} [removed] */
export function dropRemovedPhotos(removed = removedFiles()) {
    if (!removed.size) return 0;
    const gone = (/** @type {unknown} */ source) => isRemoved(titleOf(source), removed);
    /** @type {any[]} */
    const photos = stmt('SELECT id, uuid, hash, file_title FROM node_photos WHERE file_title IS NOT NULL').all().filter((/** @type {any} */ r) => isRemoved(r.file_title, removed));
    /** @type {any[]} */
    const answers = stmt('SELECT id, file_hash, source_url FROM chat_photos').all().filter((/** @type {any} */ r) => gone(r.source_url));
    const ofPhoto = new Map(photos.map(r => [r.uuid, r.hash]));
    /** @type {any[]} */
    const cards = [];
    for (const r of /** @type {Iterable<any>} */ (stmt(`SELECT id, front, back, media, photo_uuid, cover_set FROM flashcards /* with deleted */
        WHERE media LIKE '%commons.wikimedia.org%'`).iterate())) {
        /** @type {any} */
        let media;
        try { media = JSON.parse(r.media); } catch { continue; }
        const side = (/** @type {string} */ name) => (Array.isArray(media?.[name]) ? media[name] : []);
        const hashes = new Set([...side('front'), ...side('back')].filter(m => gone(m?.credit?.sourceUrl)).map(m => m.hash));
        if (ofPhoto.has(r.photo_uuid)) hashes.add(ofPhoto.get(r.photo_uuid));
        if (!hashes.size) continue;
        const left = { ...media, front: side('front').filter((/** @type {any} */ m) => !hashes.has(m?.hash)), back: side('back').filter((/** @type {any} */ m) => !hashes.has(m?.hash)) };
        const has = (/** @type {'front' | 'back'} */ name) => !!String(r[name] || '').trim() || left[name].length > 0;
        cards.push({ ...r, hashes, left, whole: !r.cover_set && has('front') && has('back') });
    }
    if (!photos.length && !answers.length && !cards.length) return 0;
    const hashes = [...new Set([...photos.map(r => r.hash), ...cards.flatMap(c => [...c.hashes])].filter(Boolean))];
    db.transaction(() => {
        for (const r of photos) {
            stmt(`UPDATE node_photos SET status = 'none', hash = NULL, width = NULL, height = NULL, file_title = NULL, author = NULL,
                licence = NULL, licence_url = NULL, source_url = NULL, checked_by = NULL, marks = NULL, marked_by = NULL WHERE id = ?`).run(r.id);
        }
        for (const c of cards) {
            stmt('UPDATE flashcards SET media = ? WHERE id = ?').run(c.left.front.length || c.left.back.length ? JSON.stringify(c.left) : null, c.id);
            if (c.whole) continue;
            softDelete('flashcards', c.id, /** @type {any} */ ({ by: BY_APP }));
            // One the learner had deleted already: Restore would bring it back blank.
            stmt('UPDATE flashcards SET deleted_by = ? WHERE id = ?').run(BY_APP, c.id);
            if (!ofPhoto.has(c.photo_uuid) || stmt('SELECT 1 FROM review_log WHERE card_id = ? LIMIT 1').get(c.id)) continue;
            purge('flashcards', c.id);
            stmt('UPDATE node_photos SET card_made_at = NULL WHERE uuid = ?').run(c.photo_uuid);
        }
        for (const r of answers) stmt('DELETE FROM chat_photos WHERE id = ?').run(r.id);
        for (const hash of hashes) stmt(`DELETE FROM media_files WHERE hash = ? AND NOT (${NAMED})`).run(hash);
    })();
    freeMediaFiles(hashes);
    freeVaultBlobs(answers.map(r => r.file_hash));
    return photos.length + answers.length + cards.length;
}
