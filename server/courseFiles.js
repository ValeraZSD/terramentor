// What a course file carries out and brings back in, shared by the JSON doors and the .studyvault bundle.
import db from './database.js';
import { readProjectSetting } from './projectSettings.js';
import { sanitizeQuestionMedia } from './agentic.js';
import { normalizeQuestionFormat } from './answerFormats.js';
import { questionDefects } from './feedQuality.js';
import { importedQuestion, portableQuestion } from './questionTrust.js';
import { setNewPerDay } from './decks.js';
import { mediaStorage } from './vaultStorage.js';
import { releaseUuid } from './softDelete.js';
import { PHOTO_BYTES, PHOTO_MIMES } from './topicPhotos.js';
import { syncPhotoCards } from './photoCards.js';
import { parseSpeechMarks, speechMarksColumn } from './speechMarks.js';
import { lazyStatement } from './statements.js';
import { coveredPicture, coversColumn, coversForFile, pictureCredit } from './pictureCovers.js';
import { setInFile } from './coverSets.js';

/**
 * The model id out of a stored `generated_by` (`{"provider","model"}` or
 * `{"model","via":"import"}`). The model alone: the provider says how THIS
 * machine reaches its model, which a shared course must not carry.
 */
const provenanceModel = (stored) => {
    if (!stored) return null;
    try {
        const model = JSON.parse(stored)?.model;
        return typeof model === 'string' && model.trim() ? model.trim() : null;
    } catch { return null; }
};

/**
 * `exportedQuestions` below: a topic's graded questions in the shape the
 * importer reads back.
 * Always exported (authored course content); `quiz_attempts` never travel.
 * Several quizzes on one topic flatten into one array, so a round trip merges
 * them into one quiz.
 * Ghosts (copies of OTHER topics' questions) and repeats of a uuid already
 * written are left out, or the importer reports a duplicate.
 * A model-written question carries `generated_by` (model id alone): the file's
 * own mark, else the model of the quiz row. A person's question carries none.
 */
// The export walks every node, so per-node statements are compiled once on
// first use, not per node (a large course would otherwise block the server).
const quizzesOfNode = lazyStatement('SELECT questions, generated_by FROM live_quizzes quizzes WHERE node_id = ? ORDER BY id');
// A card made from a photo stays home: the photo travels, and the importing
// library makes its card again (server/photoCards.js).
const cardsOfNode = lazyStatement('SELECT uuid, front, back, extra, extra_front, media, say, covers, cover_set, generated_by FROM live_flashcards flashcards WHERE node_id = ? AND photo_uuid IS NULL ORDER BY id');
const resourcesOfNode = lazyStatement('SELECT uuid, title, url, type, completed FROM live_resources resources WHERE node_id = ? ORDER BY position');
const cardMediaOfProject = lazyStatement(`SELECT f.media FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
    WHERE n.project_id = ? AND f.media IS NOT NULL`);
// The photos a live topic of the course holds (server/topicPhotos.js).
const photoMediaOfProject = lazyStatement(`SELECT ph.hash FROM node_photos ph JOIN live_nodes n ON n.id = ph.node_id
    WHERE n.project_id = ? AND ph.status = 'found' AND ph.hash IS NOT NULL`);

const exportedResourceRows = (nodeId) => resourcesOfNode().all(nodeId);

/**
 * `children(parentId)` over rows already in position order: grouped once,
 * looked up per node.
 */
const childrenLookup = (nodes) => {
    const byParent = new Map();
    for (const n of nodes) {
        const key = n.parent_id ?? null;
        if (!byParent.has(key)) byParent.set(key, []);
        byParent.get(key).push(n);
    }
    return (parentId) => byParent.get(parentId ?? null) || [];
};

const exportedQuestions = (nodeId) => {
    const rows = quizzesOfNode().all(nodeId);
    const out = [];
    const written = new Set();
    for (const row of rows) {
        try {
            const parsed = JSON.parse(row.questions);
            if (!Array.isArray(parsed)) continue;
            const rowModel = provenanceModel(row.generated_by);
            for (const q of parsed) {
                if (!q || typeof q !== 'object' || q.isGhost) continue;
                if (q.uuid) {
                    if (written.has(q.uuid)) continue;
                    written.add(q.uuid);
                }
                // The verification RECORD stays home (`unverified`,
                // `verifiedAt`). Only `unchecked: true` travels
                // (server/questionTrust.js `portableQuestion`) and the importer
                // stamps it again; otherwise a round trip would turn an
                // unconfirmed question into proof.
                const content = portableQuestion(q);
                const model = content.generated_by || rowModel;
                out.push(model ? { ...content, generated_by: model } : content);
            }
        } catch { /* a quiz whose JSON no longer parses is not exportable; the rest are */ }
    }
    return out.length ? out : undefined;
};

/**
 * The cards a topic carries, as the file format writes them: text fields and
 * media BY NAME, never the schedule (that is learner progress). `mediaNames` is
 * the export's hash → file-name map (the bundle streams those files under
 * `media/<name>`); the plain JSON export passes none, so its cards name no
 * files.
 */
const exportedFlashcards = (nodeId, mediaNames = null) => {
    const rows = cardsOfNode().all(nodeId);
    if (!rows.length) return undefined;
    return rows.map(r => {
        // The uuid is the card's identity across machines: what lets a later
        // edition of the course update this card instead of adding a twin.
        const card = { uuid: r.uuid || undefined, front: r.front, back: r.back };
        if (!card.uuid) delete card.uuid;
        const model = provenanceModel(r.generated_by);
        if (model) card.generated_by = model;
        if (r.extra) card.extra = r.extra;
        if (r.extra_front) card.extra_front = r.extra_front;
        // What it says aloud, as the model that wrote it marked it (`[]` too:
        // "nothing to say" is a mark, not an absence).
        const say = r.say == null ? null : parseSpeechMarks(r.say);
        if (say) card.say = say;
        // The plain file writes them too, without the picture: a newer edition
        // can then tell a covered card from one its author took out.
        const covers = r.covers ? coversForFile(r) : null;
        if (covers) card.covers = covers;
        if (mediaNames && r.media) {
            let parsed = null;
            try { parsed = JSON.parse(r.media); } catch { parsed = null; }
            const media = {};
            for (const side of ['front', 'back']) {
                const refs = Array.isArray(parsed?.[side]) ? parsed[side] : [];
                const named = refs.filter(m => m?.hash && mediaNames.has(m.hash)).map(m => ({
                    name: mediaNames.get(m.hash),
                    kind: m.kind,
                    ...(m.alt ? { alt: m.alt } : {}),
                    ...(m.at ? { at: m.at } : {}),
                    ...(m.say ? { say: m.say } : {}),
                    ...(pictureCredit(m.credit) ? { credit: pictureCredit(m.credit) } : {}),
                }));
                if (named.length) media[side] = named;
            }
            if (Object.keys(media).length) card.media = media;
        }
        return card;
    });
};

/**
 * One file name per media blob a project's cards reference. The stored name
 * is the author's (`media_files.filename`), which two different files may
 * share; a collision keeps the first and prefixes the rest with their hash,
 * so every entry in the bundle's `media/` folder is one file. Only the files
 * the exported (live) cards and live topics' photos name: a file only deleted
 * cards show stays home.
 */
const projectMediaNames = (projectId) => {
    const rows = db.prepare('SELECT hash, filename, mime, kind FROM media_files WHERE project_id = ? ORDER BY id').all(projectId);
    const named = new Set();
    for (const raw of cardMediaOfProject().pluck().all(projectId)) {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { continue; }
        for (const side of ['front', 'back']) {
            for (const m of Array.isArray(parsed?.[side]) ? parsed[side] : []) if (typeof m?.hash === 'string') named.add(m.hash);
        }
    }
    for (const hash of photoMediaOfProject().pluck().all(projectId)) named.add(hash);
    const names = new Map();
    const used = new Set();
    for (const r of rows) {
        if (!r.hash || !named.has(r.hash) || !mediaStorage.exists(r.hash)) continue;
        const base = String(r.filename || r.hash).replace(/[\\/]/g, '_').replace(/\.\./g, '_').slice(0, 180) || r.hash;
        const name = used.has(base) ? `${r.hash.slice(0, 12)}-${base}` : base;
        used.add(name);
        names.set(r.hash, name);
    }
    return { names, rows: rows.filter(r => names.has(r.hash)) };
};

/**
 * A supplied uuid is honoured only if it is free.
 *
 * The column is UNIQUE, so importing the same course twice would otherwise abort
 * inside the transaction. Free: keep it. Taken: pass NULL and let database.js's
 * AFTER INSERT trigger mint one, since a second copy on the same machine is a
 * different row. A uuid only a deleted row holds is freed first (softDelete.js
 * `releaseUuid`).
 */
const uuidTaken = new Map();
const claimUuid = (table, uuid) => {
    if (!uuid) return null;
    releaseUuid(table, uuid);
    let taken = uuidTaken.get(table);
    if (!taken) { taken = db.prepare(`SELECT 1 FROM ${table} WHERE uuid = ?`); uuidTaken.set(table, taken); }
    return taken.get(uuid) ? null : uuid;
};

/**
 * What `normalizeImportTree` needs before it accepts a node's `questions`.
 *
 * `curriculumSchema.js` imports nothing (`tools/import-gates.mjs` applies its rules
 * without a database) and all three of these reach `database.js`, so they are handed
 * in. One object for both import doors: a course is vetted the same either way.
 */
const IMPORT_QUESTION_DEPS = { normalizeQuestionFormat, questionDefects, sanitizeQuestionMedia };

/**
 * Insert a tree that `normalizeImportTree` has already cleaned. Shared by both
 * import paths.
 *
 * @param {(node: object, newNodeId: number, path: string[]) => void} [onNode]
 *   The bundle importer builds its title-path → id map here for re-linking
 *   documents.
 */
function insertImportedTree(newProjectId, nodes, onNode, { mediaByName = null } = {}) {
    // A finished topic keeps the date its file carries; a file without one
    // leaves it empty: a missing record, never a false one.
    const insertNode = db.prepare(`
        INSERT INTO nodes (project_id, parent_id, title, description, notes, status, is_note, position, uuid, role, completed_at, generated_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertResource = db.prepare(`
        INSERT INTO resources (node_id, title, url, type, completed, position, uuid)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    // `generated_by` stays NULL: it means which of OUR calls produced the row,
    // and filling it with the importer would make a hand-authored course look
    // AI-written. What a FILE claims is kept as its claim: a question keeps
    // `generated_by` inside its JSON; a card or topic that names one stores
    // `{"model","via":"import"}`, so re-exporting keeps the mark.
    const insertQuiz = db.prepare(`
        INSERT INTO quizzes (node_id, title, questions, generated_by) VALUES (?, ?, ?, NULL)
    `);
    // Every card starts NEW: no schedule travels. `media` is stored by hash,
    // built from the file's names through the bundle importer's map; a name
    // that resolved to nothing is dropped and counted.
    const insertCard = db.prepare(`
        INSERT INTO flashcards (node_id, front, back, extra, extra_front, media, generated_by, uuid, say, covers, cover_set)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const declaredBy = (model) => (model ? JSON.stringify({ model, via: 'import' }) : null);
    // A topic's photos (server/topicPhotos.js): one whose file the bundle
    // carried keeps its credit; the rest keep their example, so the topic page
    // can search again. The file's model claim is kept as for cards and carried
    // to the photo's card (server/photoCards.js).
    const insertPhoto = db.prepare(`
        INSERT INTO node_photos (node_id, position, subject, search, shows, answer, status, hash, width, height,
            file_title, author, licence, licence_url, source_url, generated_by, marks, marked_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // The photo's file carries the course's words for it, so it reads aloud
    // and is not queued as an undescribed card picture.
    const describePhoto = db.prepare(`
        UPDATE media_files SET description = ?, described_by = 'author'
        WHERE project_id = ? AND hash = ? AND (description IS NULL OR description = '')
    `);
    const photoAlt = (subject, shows) => (shows ? `${subject}. ${shows}` : subject).slice(0, 1000);
    let cardCount = 0;
    let unresolvedMedia = 0;
    let withoutPicture = 0;
    const resolveMedia = ({ media, front }) => {
        if (!media) return null;
        const out = {};
        for (const side of ['front', 'back']) {
            const kept = [];
            for (const m of media[side] || []) {
                const found = mediaByName?.get(m.name);
                if (!found) { unresolvedMedia++; continue; }
                kept.push({ hash: found.hash, kind: found.kind, name: m.name, alt: m.alt || '', ...(side === 'front' && found.kind === 'image' && !front ? { prompt: true } : {}), ...(m.at ? { at: m.at } : {}), ...(m.say ? { say: m.say } : {}), ...(m.credit ? { credit: m.credit } : {}) });
            }
            if (kept.length) out[side] = kept;
        }
        return Object.keys(out).length ? JSON.stringify(out) : null;
    };

    const walk = (node, parentId, position, parentPath) => {
        const path = [...parentPath, node.title];
        const result = insertNode.run(
            newProjectId, parentId, node.title, node.description, node.notes,
            node.status, node.is_note, position, claimUuid('nodes', node.uuid), node.role,
            node.completed_at ?? null, declaredBy(node.generated_by),
        );
        const newNodeId = result.lastInsertRowid;
        if (onNode) onNode(node, newNodeId, path);

        node.resources.forEach((resource, idx) => {
            insertResource.run(newNodeId, resource.title, resource.url, resource.type,
                resource.completed, idx, claimUuid('resources', resource.uuid));
        });
        // The topic's practice, as ONE saved quiz: that is what a quiz is here
        // (the set the mastery check reuses and the Tests tab lists). An author
        // who wants two sets writes two topics. A question marked `unchecked:
        // true` is stored pending (questionTrust.js `importedQuestion`), so
        // this library's verifier checks it before it counts.
        if (node.questions.length) {
            insertQuiz.run(newNodeId, node.title, JSON.stringify(node.questions.map(q => importedQuestion(q))));
        }
        for (const card of node.flashcards || []) {
            let media = resolveMedia(card);
            if (card.covers) {
                // Without its picture the card would ask nothing.
                const picture = coveredPicture(media, card.covers);
                if (!picture) { withoutPicture++; continue; }
                media = JSON.stringify(picture);
            }
            insertCard.run(newNodeId, card.front, card.back, card.extra, card.extra_front, media,
                declaredBy(card.generated_by), claimUuid('flashcards', card.uuid), speechMarksColumn(card.say),
                card.covers ? coversColumn(card.covers) : null, card.covers ? setInFile(newProjectId, card.covers, media) : null);
            cardCount++;
        }
        const markModel = (model) => (model ? { model, via: 'import' } : null);
        (node.photos || []).forEach((p, idx) => {
            // Only a file of a kind the app keeps a photo as: a course file
            // could name its audio or a huge picture as a "photo".
            const file = p.media && p.credit ? mediaByName?.get(p.media) : null;
            const found = file && file.kind === 'image' && PHOTO_MIMES.has(file.mime)
                && !(file.size > PHOTO_BYTES) ? file : null;
            const c = found ? p.credit : {};
            insertPhoto.run(newNodeId, idx, p.subject, p.search || '', p.shows || '', p.answer || null, found ? 'found' : 'none',
                found?.hash ?? null, c.width ?? null, c.height ?? null, c.file_title ?? null, c.author ?? null,
                c.licence ?? null, c.licence_url ?? null, c.source_url ?? null, declaredBy(p.generated_by),
                found && p.marks ? JSON.stringify(p.marks) : null,
                found && p.marks ? JSON.stringify({ placed: markModel(p.marked_by), checked: markModel(p.marks_checked_by) }) : null);
            if (found) describePhoto.run(photoAlt(p.subject, p.shows), newProjectId, found.hash);
        });
        node.children.forEach((child, idx) => walk(child, newNodeId, idx, path));
    };

    nodes.forEach((node, idx) => walk(node, null, idx, []));
    // The photos it brought get their cards, like photos found here.
    syncPhotoCards(newProjectId);
    return { cardCount, unresolvedMedia, withoutPicture };
}

/**
 * A project's new-cards-per-day dial, for the export; null when the learner
 * never set one, so a file carries the author's choice and never the default
 * of whatever machine exported it.
 */
function newPerDaySetting(projectId) {
    const raw = readProjectSetting('deck_new_per_day_', projectId);
    const n = Number.parseInt(raw ?? '', 10);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * What an imported course asked for its cards (e.g. Anki's twenty a day for a
 * large language deck). Written once to the per-project setting the deck screen
 * edits, never by faking `kind`.
 */
function applyImportedCardDial(projectId, project, cardCount) {
    if (!cardCount || !Number.isFinite(project.new_per_day)) return;
    setNewPerDay(projectId, project.new_per_day);
}

export { IMPORT_QUESTION_DEPS, applyImportedCardDial, childrenLookup, claimUuid, exportedFlashcards, exportedQuestions, exportedResourceRows, insertImportedTree, newPerDaySetting, projectMediaNames, provenanceModel };
