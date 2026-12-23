// server/mediaDescribe.js — what is in the picture, in words.
//
// Undescribed images are invisible to the tutor (a card whose question is a photograph
// reads as an empty question) and give a screen reader only the deck's `alt` or the
// filename. One description serves both, so it is stored on the FILE, once (a picture
// used by forty cards is described once).
//
// Rules:
// 1. A human's words beat a model's. A deck author's `alt` is stored as the
//    description at import and never overwritten by a generated one; `described_by`
//    records which it was.
// 2. Vision must be verified, not assumed: `decidePaperVision` is reused. A text-only
//    model behind an OpenAI-compatible endpoint invents an image rather than refusing,
//    and an invented description would be read to a blind learner and fed to the tutor
//    as fact.
// 3. An unreachable model leaves the work pending, never done: a failure writes
//    nothing, so the next run retries it. A failure is never cached as a definitive
//    answer.
//
// It runs on its own serial chain, like embeddings.js and feedGen, not the tasks FIFO:
// a local vision model is single-slot, and a sweep must never sit in front of the
// learner's chat turn.

import db from './database.js';
import { mediaStorage } from './vaultStorage.js';
import { sniffMediaType } from './fileKinds.js';
import { transcribeImageToText, aiProvenance, withAnswerScope } from './ai.js';
import { decidePaperVision } from './paper.js';
import * as tasks from './tasks.js';
import { catalogLanguage } from './creationLanguage.js';
import { checkDescription, descriptionLanguage } from './descriptionCheck.js';
import { k, publicMessage } from './clientError.js';
import { MEDIA_IN_USE, inUseMediaRow } from './liveMedia.js';

/** Kept short on purpose: this is read aloud and pasted into prompts. */
const DESCRIBE_PROMPT = `Describe this image in one or two plain sentences, for someone who cannot see it.

Rules:
- Say what is actually visible. Do not guess at what it is "for" or what lesson it belongs to.
- If it contains text, quote the text exactly — that is usually the most important thing in it.
- No preamble ("This image shows..."), no markdown, no bullet points. Just the description.
- If the image is blank, corrupt, or you cannot make anything out, reply with exactly: UNREADABLE`;

/**
 * The prompt, told which language to write in when one is known. A card's text
 * carries its course's `lang`, and a screen reader picks its voice from it, so
 * a description in another language is read out in the wrong voice.
 */
export function describePrompt(language) {
    const name = catalogLanguage(language)?.name;
    return name
        ? `${DESCRIBE_PROMPT}\n- Write the description in ${name}. Text in the image is still quoted exactly as written, in its own language.`
        : DESCRIBE_PROMPT;
}

/**
 * The language a picture's description is written in: the declared language of
 * its course (the one being swept, `projectId`, else its first row). '' when
 * the course declares none: no language is asked for or checked.
 */
let languageStmt = null;
export function describeLanguageFor(hash, projectId = null) {
    // Prepared once: the sweep asks this for every picture.
    languageStmt ??= db.prepare(`SELECT p.content_language AS lang FROM media_files m
        LEFT JOIN live_projects p ON p.id = m.project_id
        WHERE m.hash = ? ORDER BY (m.project_id = ?) DESC, m.id LIMIT 1`);
    return descriptionLanguage(languageStmt.get(hash, projectId)?.lang);
}

const MAX_DESCRIPTION = 600;

/**
 * Pictures whose last model answer the gate refused (this process only): the
 * sweep asks them last. In memory so a restart gives each a fresh place. The
 * value is a counter: the one refused longest ago is retried first.
 */
const refusedBefore = new Map();
let refusalSeq = 0;

/** Who wrote a description: 'author' (the deck's alt), 'learner' (an edit here), 'vision' (a model). */
const HUMAN_SOURCES = new Set(['author', 'learner']);

/** Strip what a screen reader would read out as noise, and bound the length. */
export function cleanDescription(value) {
    const text = String(value ?? '')
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        // Zero-width and direction marks: invisible, and read out or reorder text.
        .replace(/[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\u061C]+/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    // By characters, so the cut never splits an emoji into half a pair.
    return [...text].slice(0, MAX_DESCRIPTION).join('').trim();
}

/**
 * The learner's own description of a picture, written over whatever was there.
 * It is theirs from then on: `described_by = 'learner'`, no model named, and
 * no sweep or forced re-run replaces it. An empty text clears the description,
 * which hands the picture back to the sweep.
 */
export function setLearnerDescription(hash, value) {
    const exists = db.prepare(`SELECT 1 FROM media_files WHERE hash = ? AND kind = 'image' LIMIT 1`).get(hash);
    if (!exists) return { ok: false, reason: k('no such picture') };
    const clean = cleanDescription(value);
    if (!clean) {
        db.prepare('UPDATE media_files SET description = NULL, described_by = NULL, generated_by = NULL WHERE hash = ?').run(hash);
        return { ok: true, description: null, described_by: null };
    }
    db.prepare(`UPDATE media_files SET description = ?, described_by = 'learner', generated_by = NULL WHERE hash = ?`).run(clean, hash);
    return { ok: true, description: clean, described_by: 'learner' };
}

// Only files a live card or question bank of the row's course shows
// (liveMedia.js): a deleted course's pictures are not listed, counted or swept.
const IN_USE = '(project_id, hash) IN (SELECT project_id, hash FROM media_in_use)';

/**
 * Pictures with their descriptions, one row per file, model-written first
 * (those need checking).
 *
 * The next page asks for rows `after` a row's `cursor`, not an offset:
 * correcting a description moves it, and the rows behind would shift up and
 * never be shown.
 */
export function listDescriptions({ projectId = null, offset = 0, limit = 50, after = null } = {}) {
    // One whole ROW per file (its first), never columns mixed from several:
    // a file used by two projects has a row each, and an author's text must
    // not be shown under another row's "written by AI".
    const where = projectId ? `WHERE kind = 'image' AND ${IN_USE} AND project_id = ?` : `WHERE kind = 'image' AND ${IN_USE}`;
    const args = projectId ? [projectId] : [];
    const at = /^([01])\.([01])\.(\d+)$/.exec(String(after ?? ''));
    const past = at ? 'WHERE v < ? OR (v = ? AND (e < ? OR (e = ? AND id > ?)))' : '';
    const pastArgs = at ? [+at[1], +at[1], +at[2], +at[2], +at[3]] : [];
    return listDescriptionsStmt(where, past).all(
        ...args, ...pastArgs, Math.max(1, Math.min(200, limit | 0)), at ? 0 : Math.max(0, offset | 0),
    ).map(({ v, e, id, ...row }) => ({ ...row, cursor: `${v}.${e}.${id}` }));
}

const listStatements = new Map();
function listDescriptionsStmt(where, past) {
    const key = `${where}|${past}`;
    if (!listStatements.has(key)) {
        listStatements.set(key, db.prepare(`
            WITH ${MEDIA_IN_USE}
            SELECT * FROM (
                SELECT id, hash, filename, description, described_by, generated_by,
                       (described_by IS 'vision') AS v, (description IS NULL) AS e
                FROM media_files
                WHERE id IN (SELECT MIN(id) FROM media_files ${where} GROUP BY hash)
            ) ${past}
            ORDER BY v DESC, e DESC, id
            LIMIT ? OFFSET ?
        `));
    }
    return listStatements.get(key);
}

export function pendingDescriptions(projectId = null) {
    // One row per FILE, as in `listDescriptions`: a description is written to the
    // file, so a second row would only come back "already described".
    const where = projectId ? `WHERE kind = ? AND ${IN_USE} AND project_id = ?` : `WHERE kind = ? AND ${IN_USE}`;
    const args = projectId ? ['image', projectId] : ['image'];
    return db.prepare(`
        WITH ${MEDIA_IN_USE}
        SELECT hash, filename, mime FROM media_files
        WHERE id IN (SELECT MIN(id) FROM media_files ${where} GROUP BY hash)
          AND (description IS NULL OR description = '')
        ORDER BY id
    `).all(...args);
}

export function describeStats(projectId = null) {
    const clause = projectId ? `WHERE ${IN_USE} AND project_id = ?` : `WHERE ${IN_USE}`;
    const args = projectId ? [projectId] : [];
    const row = db.prepare(`
        WITH ${MEDIA_IN_USE}
        SELECT
            SUM(kind = 'image') AS images,
            SUM(kind = 'image' AND description IS NOT NULL AND description != '') AS described,
            SUM(kind = 'image' AND described_by = 'author') AS byAuthor,
            SUM(kind = 'image' AND described_by = 'vision') AS byVision,
            SUM(kind = 'image' AND described_by = 'learner') AS byLearner
        FROM media_files
        WHERE id IN (SELECT MIN(id) FROM media_files ${clause} GROUP BY hash)
    `).get(...args);
    return {
        images: row?.images ?? 0,
        described: row?.described ?? 0,
        byAuthor: row?.byAuthor ?? 0,
        byVision: row?.byVision ?? 0,
        byLearner: row?.byLearner ?? 0,
        pending: (row?.images ?? 0) - (row?.described ?? 0),
    };
}

/**
 * Describe one image. Returns `{ ok, description, reason }`.
 *
 * `force` re-describes an existing model description; a person's text (author
 * or learner) is never overwritten.
 */
export async function describeMedia(hash, { force = false, model, signal, projectId = null } = {}) {
    // A file only deleted cards or banks show is not sent to a model.
    // The row read is one a live card or bank uses, the swept course's first.
    const row = inUseMediaRow(hash, projectId);
    if (!row) return { ok: false, reason: k('no such media') };
    if (row.kind !== 'image') return { ok: false, reason: k('only images can be described') };
    // A person's words (the deck author's alt, or the learner's correction)
    // stay, even on a forced re-run: a model never overwrites them.
    if (row.description && (!force || HUMAN_SOURCES.has(row.described_by))) {
        return { ok: true, description: row.description, reason: 'already described' };
    }

    let bytes;
    try {
        bytes = mediaStorage.readBuffer(hash);
    } catch {
        return { ok: false, reason: k('the file is missing from the media store') };
    }
    // The bytes decide, not the row: a row can come from another copy
    // (syncFiles.js), and only a picture goes to the vision model.
    const sniffed = sniffMediaType(bytes);
    if (sniffed?.kind !== 'image') return { ok: false, reason: k('only images can be described') };

    // The language of the course that uses it, not of whichever row is first.
    const language = describeLanguageFor(hash, row.project_id);
    let text;
    try {
        text = await transcribeImageToText(bytes, {
            callId: 'vision.describe',
            prompt: describePrompt(language),
            mime: sniffed.mime,
            model,
            timeout: 90_000,
            signal,
        });
    } catch (err) {
        // Nothing is written: an unreachable model leaves this pending for the next
        // run.
        // The route sends this to the learner: no path, endpoint or provider body.
        return { ok: false, reason: err?.message ? publicMessage(err) : k('the vision model did not answer') };
    }

    // The same cleaning a learner's edit gets: control and direction marks go, and
    // the cut is by characters.
    const cleaned = cleanDescription(text);
    if (!cleaned || /^unreadable$/i.test(cleaned)) {
        return { ok: false, reason: k('the model could not make out this image') };
    }
    // Then the gate (descriptionCheck.js): a refusal, a description of nothing
    // or one in the wrong language is not stored, and the picture stays pending.
    const verdict = checkDescription(cleaned, { language });
    if (!verdict.ok) {
        refusedBefore.set(hash, ++refusalSeq);
        return { ok: false, reason: verdict.reason, messageKey: verdict.messageKey, refused: verdict.code };
    }
    refusedBefore.delete(hash);
    const clean = verdict.text;

    // `described_by` is the mechanism the stats count; `generated_by` names the
    // model.
    // The model call can take 90 s, and a person may write a description
    // meanwhile: their text wins, so the write lands only where none stands.
    // A deleted course's row is left as it was.
    const wrote = db.prepare(`UPDATE media_files SET description = ?, described_by = ?, generated_by = ?
        WHERE hash = ? AND (description IS NULL OR description = '' OR described_by = 'vision')
          AND project_id IN (SELECT id FROM live_projects)`)
        .run(clean, 'vision', aiProvenance({ job: 'vision' }), hash);
    if (wrote.changes === 0) {
        // The text that won, not the one read before the model was asked.
        const now = inUseMediaRow(hash, row.project_id);
        return { ok: true, description: now?.description ?? null, reason: 'already described' };
    }
    return { ok: true, description: clean };
}

let chain = Promise.resolve();
let running = null;          // { projectId, total, done, failed, cancel }

export function describeProgress() {
    if (!running) return { running: false };
    const { projectId, total, done, failed } = running;
    return { running: true, projectId, total, done, failed };
}

export function cancelDescribeSweep() {
    if (running) running.cancel = true;
}

/**
 * Stop a sweep after this many failures in a row: an unreachable model fails
 * every picture, so the third failure already says so.
 */
const MAX_CONSECUTIVE_FAILURES = 3;

/**
 * The pictures a sweep asks for, in order. Those whose last answer the gate
 * refused go last, the one refused longest ago first: they stay pending, and
 * in id order the same first three would be asked again on every run and stop
 * it (three failures in a row) before any other picture was tried.
 */
export function sweepOrder(projectId = null) {
    const all = pendingDescriptions(projectId);
    const refused = all.filter(p => refusedBefore.has(p.hash))
        .sort((a, b) => refusedBefore.get(a.hash) - refusedBefore.get(b.hash));
    return [...all.filter(p => !refusedBefore.has(p.hash)), ...refused];
}

export async function startDescribeSweep(projectId = null) {
    if (running) return { started: false, reason: 'already running' };

    const pending = sweepOrder(projectId);
    if (!pending.length) return { started: false, reason: 'nothing to describe' };

    // Checked before reporting "started", not inside the chain: with a text-only
    // model this is the ordinary outcome, and a sweep that claims to start and
    // then dies silently leaves a progress bar that never moves.
    //
    // `running` is taken before that await: a second press or tab would
    // otherwise pass the check, register a second task and replace the first
    // one's progress object.
    running = { projectId, total: pending.length, done: 0, failed: 0, cancel: false };
    let vision;
    try {
        vision = await decidePaperVision();
    } catch (err) {
        running = null;
        throw err;
    }
    const { use, model } = vision;
    if (use !== 'yes') {
        running = null;
        return {
            started: false,
            reason: 'No verified vision model is available. Set one under Settings → AI & Models → Model jobs → PDF math recovery, which this shares.',
        };
    }

    const handle = tasks.registerExternal({
        kind: 'media_describe',
        label: `Describing ${pending.length} image${pending.length === 1 ? '' : 's'}`,
        labelKey: 'Describing {{count}} images',
        labelParams: { count: pending.length },
        // The sweep is started from Settings → AI & Models.
        origin: { surface: 'settings', detail: 'ai' },
        projectId,
        cancel: () => cancelDescribeSweep(),
    });

    chain = chain.then(async () => {
        let consecutive = 0;
        for (const item of pending) {
            if (running?.cancel) break;
            // Its own record of who answered: the row it writes names the
            // model that read THIS picture (ai.js `withAnswerScope`).
            const res = await withAnswerScope(() => describeMedia(item.hash, { model, projectId }));
            if (res.ok) { running.done++; consecutive = 0; }
            else { running.failed++; consecutive++; }
            const pct = Math.round(((running.done + running.failed) / running.total) * 100);
            // Refusals count toward the stop: a model answering in the wrong
            // language would otherwise be asked for every picture and store
            // nothing. The stop says why.
            const stop = consecutive >= MAX_CONSECUTIVE_FAILURES;
            const message = `${running.done} described, ${running.failed} failed`;
            handle.update({
                progress: pct, percent: pct,
                message: stop && res.reason ? `${message}. Stopped: ${res.reason}` : message,
                messageKey: 'Pictures described: {{done}}, failed: {{failed}}',
                params: { done: running.done, failed: running.failed },
            });
            if (stop) break;
            // Yield: better-sqlite3 is synchronous and this process serves SSE.
            await new Promise(r => setImmediate(r));
        }
        handle.finish();
        running = null;
    }).catch(err => {
        console.warn('[Media] describe sweep failed:', err.message);
        try { handle.fail(err.message, err); } catch { }
        running = null;
    });

    return { started: true, total: pending.length };
}

// The tutor's view of a card's media is in `mediaContext.js`, which reads only
// the database; that keeps `ai.js` from importing a module that imports it
// back. Consumers import it from there; this file does not re-export it.
