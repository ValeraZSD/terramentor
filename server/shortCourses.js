// server/shortCourses.js — a small course: one level of topics, as many as
// courseSize.js SHORT_TOPICS allows.
//
// The New course window's Create form takes any mix of files and links. When
// the run judges the input small (courseShape.js), the course is short: topics
// sized by the material, each taught from its own part of it (`node_sources`),
// no dates, and a standing place in the feed (feed.js `isStanding`). The
// assistant's short-course cards create one directly.
//
// A link is READ first (`readSource`) and staged like a file
// (stagedDocuments.js), so the learner sees its title and size before anything
// is made. A link that cannot be read says why (linkReader.js READ_REASONS). A
// title alone is never a source, except "Use its title as the name" on a video
// with no captions.
//
// Writing is ONE model call (`AI_PROMPTS.short_course`) with the material
// inside the SOURCES boundary (sourceMaterial.js `shortBlock`), within the
// creation run (`writeShortCourseNow`). `projects.made_from` says where a
// course came from. Whether a run is still writing a course is
// `creation_finished` (creationState.js), never `made_from`.

import db from './database.js';
import { AI_PROMPTS, aiProvenance, aiConfigured } from './ai.js';
import { parseCreationJson } from './agentic.js';
import { promptTitle } from './citations.js';
import { structureCall } from './creationCalls.js';
import { languagesFromAcceptHeader, resolveCreationLanguage } from './creationLanguage.js';
import { getLanguage, getUiLanguage, withLearning } from './language.js';
import { findLearningLanguage } from './learningLanguage.js';
import { parseLink, readLink, wordCount } from './linkReader.js';
import { scheduleNodeSync } from './nodeEmbeddings.js';
import { projectColour, projectIconName } from './projectFields.js';
import { addProvenanceFields } from './projectIdentity.js';
import { scheduleSearchWords } from './searchWords.js';
import { getSetting } from './settingsStore.js';
import { askFirstLessons } from './feedGen.js';
import { creationSources, hasSources, leaveOut, leftOutTitles, sectionRefs, shortBlock, sourceRanges, subtree, withoutSourceRefs } from './sourceMaterial.js';
import { buildSourceMap, pageSpans, withoutPageMarks } from './sourceMap.js';
import { claimStaged, discardStaged, loadStaged, stagedLanguage, stagedSummary, stageFile } from './stagedDocuments.js';
import * as tasks from './tasks.js';
import vaultStorage from './vaultStorage.js';
import { KeyedError, errorFields, k } from './clientError.js';
import { SHORT_TOPICS } from './courseSize.js';
import { shortTopicsWithin, windowOf } from './courseTime.js';
import { onlyParts, partsLeft } from './fileParts.js';
import { placeComparison, saveComparison, topicNumber } from './comparisonTopics.js';

/**
 * The bounds of a short course: under `minWords` a source is too little; over
 * `maxWords` it is a book.
 */
export const SHORT = { minWords: 250, maxWords: 40000, minTopics: SHORT_TOPICS[0], maxTopics: SHORT_TOPICS[1] };

/**
 * How many topics a source of `words` words makes: one sitting per topic,
 * growing more slowly than the source does.
 */
export function topicCountFor(words) {
    const n = Math.round(1.2 * Math.sqrt(Math.max(0, Number(words) || 0) / 300));
    return Math.min(SHORT.maxTopics, Math.max(SHORT.minTopics, n));
}

/** `'too-small'` (a note), `'ok'` or `'too-big'` (a book). */
export function sizeOf(words) {
    if (words < SHORT.minWords) return 'too-small';
    if (words > SHORT.maxWords) return 'too-big';
    return 'ok';
}

/** A short-course failure the route answers with: a status and a body. */
export class ShortCourseError extends KeyedError {
    constructor(status, key, extra = {}, params = undefined) {
        super(key, params);
        this.status = status;
        this.extra = extra;
    }
}

/** Reasons that are not the source's fault: said in the server's own words. */
const NOT_ITS_FAULT = { no_room: 413, not_kept: 500 };
/** A source that was read but could not be kept, as the refusal of the course. */
const notKept = (read) => Object.assign(
    new ShortCourseError(NOT_ITS_FAULT[read.reason], read.messageKey ?? read.error, { reason: read.reason }, read.params), { expose: true });

/** A video transcript's time marks, which are not words. */
const TIME_MARK = /\[\d{1,2}:\d\d(?::\d\d)?\]\s*/g;
const wordsOf = (text) => wordCount(withoutPageMarks(String(text || '')).replace(TIME_MARK, ' '));
/** A source's words as a short course counts them: no page or time marks. */
export const sourceWords = wordsOf;
/** The words of the parts in `src`, each once: an outer part's text holds its own parts'. */
export const partWords = (src) => src.docs.reduce((n, d) => {
    const outer = src.sections.filter(s => s.doc === d.n && s.depth === 0);
    return n + (outer.every(s => s.start != null) ? outer.reduce((m, s) => m + wordsOf(d.text.slice(s.start, s.end ?? d.text.length)), 0) : wordsOf(d.text));
}, 0);

/** A file name a page or a transcript is kept under in the vault. */
const fileNameFor = (title, ext) => `${String(title || 'source').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'source'}.${ext}`;

/** The first words of a part, for the § line that opens it. */
function partTitle(text) {
    const line = withoutPageMarks(text).replace(TIME_MARK, '').split('\n')
        .map(l => l.replace(/^\s*(?:#{1,6}\s+|[-*>]\s+)/, '').trim())
        .find(Boolean) || '';
    const words = line.split(/\s+/).filter(Boolean);
    return words.length > 9 ? `${words.slice(0, 9).join(' ')}…` : words.join(' ');
}

/**
 * Parts for a source with no headings to follow: a short course still cites
 * the part each topic teaches, so the text is cut in reading order, by pages
 * where it has them, else at paragraph, line or sentence ends, into twice as
 * many parts as it will have topics (a topic may take two).
 */
export function partsOf(text, words) {
    const want = Math.min(12, Math.max(2, topicCountFor(words) * 2));
    const spans = pageSpans(text);
    if (spans.length >= 2) {
        const per = Math.ceil(spans.length / want);
        const out = [];
        for (let i = 0; i < spans.length; i += per) {
            const group = spans.slice(i, i + per);
            const start = group[0].start;
            const end = group[group.length - 1].end;
            const first = group[0].page, last = group[group.length - 1].page;
            out.push({ depth: 0, title: partTitle(text.slice(start, end)) || (first === last ? `Page ${first}` : `Pages ${first}–${last}`), from: first, to: last, start, end });
        }
        return out;
    }
    const len = text.length;
    const breaksAt = (re) => [...text.matchAll(re)].map(m => m.index + m[0].length).filter(b => b > 0 && b < len);
    let breaks = breaksAt(/\n[ \t]*\n/g);
    if (breaks.length < want - 1) breaks = breaksAt(/\n/g);
    if (breaks.length < want - 1) breaks = breaksAt(/[.!?…]["'”’)]?\s+/g);
    const cuts = [0];
    for (let k = 1; k < want; k++) {
        const target = (len * k) / want;
        const last = cuts[cuts.length - 1];
        let best = null;
        for (const b of breaks) {
            if (b <= last) continue;
            if (best == null || Math.abs(b - target) < Math.abs(best - target)) best = b;
        }
        if (best != null) cuts.push(best);
    }
    cuts.push(len);
    const out = [];
    for (let i = 0; i + 1 < cuts.length; i++) {
        const slice = text.slice(cuts[i], cuts[i + 1]);
        if (!slice.trim()) continue;
        out.push({ depth: 0, title: partTitle(slice) || `Part ${out.length + 1}`, from: null, to: null, start: cuts[i], end: cuts[i + 1] });
    }
    return out;
}

const setStagedStmt = () => db.prepare('UPDATE staged_documents SET title = ?, source_map = ?, origin = ? WHERE id = ?');

/**
 * A staged source made ready for a short course: its title, the parts a
 * topic can cite, and where it came from. Returns the summary Read shows.
 */
function finishStaging(stagedId, origin) {
    const row = loadStaged([stagedId])[0];
    if (!row) throw new ShortCourseError(404, 'The source is no longer staged.');
    const map = { ...row.map };
    const title = String(origin.title || map.title || row.title).slice(0, 500);
    const words = wordsOf(row.content);
    if (!map.sections.length) {
        map.sections = partsOf(row.content, words);
        map.method = 'parts';
    }
    map.title = title;
    setStagedStmt().run(title, JSON.stringify(map), JSON.stringify(origin), stagedId);
    const size = sizeOf(words);
    return {
        ok: true,
        stagedId,
        kind: origin.kind,
        title,
        url: origin.url ?? null,
        host: origin.host ?? null,
        file: origin.file ?? null,
        words,
        pages: row.page_count ?? null,
        minutes: origin.minutes ?? null,
        captions: origin.captions ?? null,
        short: !!origin.short,
        size,
        topics: topicCountFor(words),
        sections: map.sections.length,
        method: map.method,
        language: origin.language ?? null,
        // Writing it needs a model; reading it did not.
        ai: aiConfigured(),
        // The source as the New course window lists its material: a link read
        // there goes to the creation with the files, by this id.
        staged: stagedSummary(loadStagedRow(stagedId)),
        // A book: its chapters to pick a few from (the assistant's card).
        ...(size === 'too-big' ? {
            chapters: chaptersOf(row.content, map),
            // The chapters picked must come to this many words, and no more
            // than this, as any source must.
            minWords: SHORT.minWords,
            maxWords: SHORT.maxWords,
        } : {}),
        // Too little: how much a course needs, so the screen can say so.
        ...(size === 'too-small' ? { minWords: SHORT.minWords } : {}),
    };
}

const loadStagedRow = (id) => db.prepare('SELECT * FROM staged_documents WHERE id = ?').get(id);

/**
 * The level a book's chapters sit at: from the top, the first level that cuts
 * it into at least three parts, none too long for a short course. A book whose
 * top level is its title and one heading over the whole text ("PRIDE AND
 * PREJUDICE") has its chapters one level down. Failing that, the first level
 * with three parts; failing that, the top.
 */
function chapterLevel(text, map) {
    const depths = [...new Set(map.sections.map(s => s.depth))].sort((a, b) => a - b);
    const partsAt = (d) => map.sections.filter(s => s.depth === d && s.start != null);
    const wordsIn = (s) => wordsOf(text.slice(s.start, s.end ?? text.length));
    return depths.find(d => partsAt(d).length >= 3 && partsAt(d).every(s => wordsIn(s) <= SHORT.maxWords))
        ?? depths.find(d => partsAt(d).length >= 3)
        ?? depths[0];
}

/** A book's chapters (see chapterLevel), each with its own words, to pick from. */
function chaptersOf(text, map, level = chapterLevel(text, map)) {
    const out = [];
    map.sections.forEach((s, i) => {
        if (s.depth !== level || s.start == null) return;
        const end = s.end ?? text.length;
        out.push({ part: i, title: String(s.title || '').slice(0, 200), from: s.from ?? null, to: s.to ?? null, words: wordsOf(text.slice(s.start, end)) });
    });
    return out.slice(0, 200);
}

/** The map cut to the chosen chapters and everything under them. */
function pickParts(text, map, picks) {
    const want = new Set((Array.isArray(picks) ? picks : []).map(Number).filter(Number.isInteger));
    if (!want.size) return null;
    const level = chapterLevel(text, map);
    const keep = [];
    let inside = false;
    map.sections.forEach((s, i) => {
        // A heading at the chapters' level or above closes the one before.
        if (s.depth <= level) inside = s.depth === level && want.has(i);
        if (inside) keep.push(s);
    });
    return keep.length ? { ...map, sections: keep } : null;
}

/** Stage bytes as a file; a file with no text says so and keeps nothing. */
async function stageBytes(buffer, filename, hint, { pasted = false } = {}) {
    const staged = await stageFile(buffer, filename, Date.now(), { hint, pasted });
    // Said in its own words: they name the numbers and what makes room.
    if (NOT_ITS_FAULT[staged.reason]) return { ok: false, reason: staged.reason, fix: null, title: staged.title, ...errorFields(staged) };
    if (!staged.ok) return { ok: false, reason: staged.reason === 'no_text' ? 'no_text' : 'unreadable', fix: null, title: staged.title };
    return staged;
}

const fileKind = (fileType) => (fileType === 'pdf' ? 'pdf' : 'file');

/**
 * Read a source and stage it. `{ url }` is read from the web (linkReader.js);
 * `{ transcript, title, url? }` is a transcript the learner pasted (from a
 * video whose captions could not be read); `{ buffer, filename }` a file.
 * Unreadable comes back `{ ok: false, reason, fix, title? }` and stages
 * nothing.
 */
export async function readSource({ url, transcript, title, buffer, filename } = {}, { acceptLanguage = '', signal } = {}) {
    const hint = getUiLanguage() || languagesFromAcceptHeader(acceptLanguage)[0] || null;
    if (typeof transcript === 'string' && transcript.trim()) {
        const text = transcript.replace(/\r\n?/g, '\n').trim().slice(0, 400_000);
        const link = url ? parseLink(url) : null;
        const at = link?.ok ? link : null;
        const name = String(title || '').trim().slice(0, 300) || partTitle(text) || 'Transcript';
        const staged = await stageBytes(Buffer.from(text, 'utf8'), fileNameFor(name, 'txt'), hint, { pasted: true });
        if (!staged.ok) return staged;
        return finishStaging(staged.id, {
            kind: at?.video || !at ? 'video' : 'page',
            title: name,
            url: at ? at.url : null,
            host: at ? at.host : null,
            pasted: true,
        });
    }
    if (buffer) {
        const staged = await stageBytes(buffer, filename || 'file', hint);
        if (!staged.ok) return staged;
        return finishStaging(staged.id, { kind: fileKind(staged.file_type), title: staged.suggestedTitle || staged.title, file: String(filename || '').slice(0, 300) || null });
    }
    if (typeof url !== 'string' || !url.trim()) throw new ShortCourseError(400, 'A link, a transcript or a file is required.');
    const r = await readLink(url, { lang: hint?.code || 'en', signal });
    if (!r.ok) return { ok: false, reason: r.reason, fix: r.fix ?? null, title: r.title || null, url: r.url || null, host: r.host || null };
    if (r.kind === 'pdf' || r.kind === 'file') {
        const staged = await stageBytes(r.buffer, r.filename, hint);
        if (!staged.ok) return { ...staged, url: r.url, host: r.host };
        return finishStaging(staged.id, {
            kind: fileKind(staged.file_type),
            title: staged.suggestedTitle || staged.title,
            url: r.url,
            host: r.host,
            file: r.filename,
        });
    }
    // A page or a video's captions: kept in the vault as the text it was
    // read as, a page as markdown (its headings are what its parts follow).
    const isVideo = r.kind === 'video';
    const body = isVideo || /^#{1,6}\s/.test(r.text) ? r.text : `# ${r.title}\n\n${r.text}`;
    const staged = await stageBytes(Buffer.from(body, 'utf8'), fileNameFor(r.title, isVideo ? 'txt' : 'md'), hint);
    if (!staged.ok) return { ...staged, url: r.url, host: r.host };
    return finishStaging(staged.id, {
        kind: r.kind,
        title: r.title,
        url: r.url,
        host: r.host,
        ...(isVideo ? { minutes: r.minutes, captions: r.captions, short: !!r.short, language: r.language || null } : {}),
    });
}

// ---- creating one ----------------------------------------------------------------------

const cleanLine = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** The topics the assistant showed the learner, kept as shown: as many
 *  distinct titles as a short course holds (SHORT). Fewer are no proposal, and
 *  the model plans the course itself. */
function proposedTopics(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const t of raw) {
        const title = cleanLine(typeof t === 'string' ? t : t?.title, 200);
        if (title && !out.includes(title)) out.push(title);
    }
    return out.length >= SHORT.minTopics ? out.slice(0, SHORT.maxTopics) : [];
}

/** What `made_from` keeps of a staged source's origin: where it came from, never its text. */
function madeFromOf(origin, title = '') {
    const out = { kind: origin.kind };
    if (origin.url) out.url = origin.url;
    if (origin.host) out.host = origin.host;
    if (origin.file) out.file = origin.file;
    if (origin.minutes) out.minutes = origin.minutes;
    // A source with no site or file to name it (a transcript pasted with no
    // link) is named by its title on the course's card.
    if (!out.host && !out.file && title) out.title = String(title).slice(0, 300);
    return out;
}

const parseJson = (s) => { try { return JSON.parse(s || 'null'); } catch { return null; } };

/** The language a short course is written in: the learner's, as a new course
 *  decides it. `explicit`: the New course window's own choice, when made. */
function courseLanguage({ name, description = '', filesLanguage, acceptLanguage, explicit = '' }) {
    const appLanguage = getUiLanguage();
    const browserLanguages = languagesFromAcceptHeader(acceptLanguage);
    const typed = findLearningLanguage({ name, description });
    const choice = resolveCreationLanguage({
        explicit,
        name,
        description,
        filesLanguage,
        uiLanguage: appLanguage || browserLanguages[0] || null,
        appLanguage,
        browserLanguages,
        profile: getSetting('user_profile', ''),
        learning: typed.named,
    });
    const learning = typed.named && typed.named !== choice.code ? typed.named : '';
    return { code: choice.code, learning, lang: withLearning(choice.lang, getLanguage(learning)) };
}

/**
 * Make a short course and start writing it. One of:
 *   `{ stagedId }`            a source Read staged;
 *   `{ url }`                 a link (the assistant's), read and built in one press;
 *   `{ attachmentId }`        a file attached in the assistant chat;
 *   `{ fromTopic: { title } }` "Write it from the title": no source at all.
 * `name` and `topics` are what the assistant showed, kept as shown.
 * Returns `{ projectId, taskId }`; throws a `ShortCourseError`.
 */
export async function createShortCourse(body = {}, { acceptLanguage = '', origin = { surface: 'projects' }, signal } = {}) {
    const { stagedId, url, attachmentId, fromTopic } = body || {};
    const given = cleanLine(body?.name, 500);
    const proposed = proposedTopics(body?.topics);

    // `once` (the assistant's card, drawn again on every re-read of the
    // conversation): a second press finds the course the first one made, by
    // its name and its source, before anything is read again.
    if (body?.once && given) {
        const existing = existingShortCourse({ name: given, url, attachmentId });
        if (existing) return { projectId: existing, taskId: null, existed: true };
    }

    let staged = null;
    let readHere = false;
    let fromAttachment = null;
    let topicTitle = '';
    if (fromTopic && typeof fromTopic === 'object') {
        topicTitle = typeof fromTopic.title === 'string' ? cleanLine(fromTopic.title, 300) : '';
        if (!topicTitle) throw new ShortCourseError(400, 'A topic needs a title.');
    } else if (typeof stagedId === 'string' && stagedId) {
        staged = loadStaged([stagedId])[0] || null;
        if (!staged) throw new ShortCourseError(404, 'That source is no longer staged. Read it again.');
    } else if (attachmentId != null && attachmentId !== '') {
        const att = db.prepare('SELECT name, file_hash FROM chat_attachments WHERE id = ?').get(Number(attachmentId) || 0);
        const bytes = att?.file_hash ? vaultStorage.readBuffer(att.file_hash) : null;
        if (!bytes) throw new ShortCourseError(404, 'That file is no longer in the conversation.');
        if (!aiConfigured()) throw new ShortCourseError(409, 'No AI is connected.', { reason: 'no_ai' });
        const read = await readSource({ buffer: bytes, filename: att.name }, { acceptLanguage });
        if (NOT_ITS_FAULT[read.reason]) throw notKept(read);
        if (!read.ok) throw new ShortCourseError(422, 'That file has no text to build a course from.', { reason: read.reason, fix: read.fix });
        staged = loadStaged([read.stagedId])[0];
        readHere = true;
        fromAttachment = Number(attachmentId);
    } else if (typeof url === 'string' && url.trim()) {
        if (!aiConfigured()) throw new ShortCourseError(409, 'No AI is connected.', { reason: 'no_ai' });
        const read = await readSource({ url }, { acceptLanguage, signal });
        if (NOT_ITS_FAULT[read.reason]) throw notKept(read);
        if (!read.ok) throw new ShortCourseError(422, 'That link could not be read.', { reason: read.reason, fix: read.fix, title: read.title });
        staged = loadStaged([read.stagedId])[0];
        readHere = true;
    } else {
        throw new ShortCourseError(400, 'A short course is made from a source: a link, a file or a transcript.');
    }
    if (!aiConfigured()) throw new ShortCourseError(409, 'No AI is connected.', { reason: 'no_ai' });

    const sourceOrigin = staged ? (parseJson(staged.origin) || { kind: fileKind(staged.file_type), file: staged.original_filename }) : null;
    const sourceTitle = staged ? (staged.map.title || staged.title) : topicTitle;
    const madeFrom = staged ? madeFromOf(sourceOrigin, sourceTitle) : { kind: 'topic', title: topicTitle };
    const name = given || sourceTitle;
    const language = courseLanguage({
        name: given,
        filesLanguage: staged ? stagedLanguage(staged.content, getUiLanguage()) : null,
        acceptLanguage,
    });
    // A few chapters of a book: only those reach the model and are cited.
    const picked = staged && body?.parts != null ? pickParts(staged.content, staged.map, body.parts) : null;
    // A source this request read itself is not left staged by a refusal.
    const refuse = (status, message, extra) => {
        if (readHere) discardStaged(staged.id);
        throw new ShortCourseError(status, message, extra);
    };
    if (staged && body?.parts != null && !picked) refuse(400, k('Pick at least one chapter.'));
    // A page or a transcript is a text file in the vault; the model is told
    // what it really is.
    const asKind = sourceOrigin && ['page', 'video'].includes(sourceOrigin.kind) && staged.file_type === 'text' ? sourceOrigin.kind : staged?.file_type;
    const src = staged ? creationSources([{ ...staged, map: picked || staged.map, file_type: asKind }]) : null;
    if (picked) src.docs[0].picked = true;
    const words = !staged ? 0 : picked
        ? chaptersOf(staged.content, picked, Math.min(...picked.sections.map(s => s.depth))).reduce((n, c) => n + c.words, 0)
        : wordsOf(staged.content);
    // What a Retry needs to write the same course again: the chapters picked
    // (as character ranges of the text, which the source map rebuilt from the
    // same text finds again) and the topics the assistant showed.
    if (picked) madeFrom.parts = chapterRanges(staged.content, picked);
    if (proposed.length) madeFrom.topics = proposed;
    // Which file of the chat it was: another file of the same name in another
    // conversation is another source.
    if (fromAttachment) madeFrom.attachment = fromAttachment;

    // A book is a few of its chapters or a full course, whichever door it came
    // in by: the strip asks before Create, the assistant's card does not. Every
    // chapter of a book picked is still the whole book.
    if (staged && sizeOf(words) === 'too-big') {
        refuse(413, picked ? k('Too much for one short course: pick fewer chapters.')
            : k('This source is too long for one short course: make a course of it with New course on Courses.'), { reason: 'too_big' });
    }
    // A source under the floor is a note, not three topics, whichever door it
    // came in by: the strip offers no Create for it, the card can still send it.
    // Chapters picked are measured as what was picked.
    if (staged && sizeOf(words) === 'too-small') {
        refuse(400, picked ? k('Too little for a course: pick a longer chapter, or more of them.') : k('Too little for a course.'), { reason: 'too_small' });
    }

    // A second press of the same card that came in while the first was still
    // reading its source: from here to the INSERT nothing waits, so asking
    // again now is the last word.
    if (body?.once && given) {
        const existing = existingShortCourse({ name: given, url, attachmentId });
        if (existing) {
            if (readHere) discardStaged(staged.id);
            return { projectId: existing, taskId: null, existed: true };
        }
    }

    const projectId = Number(db.prepare(`INSERT INTO projects
        (name, description, color, icon, position, content_language, learning_language, ai_generating, generated_by, made_from)
        VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM live_projects projects), ?, ?, 1, NULL, ?)`)
        .run(name.slice(0, 500), '', projectColour(body?.color) || '#3B82F6', projectIconName(body?.icon) || 'book',
            language.code, language.learning, JSON.stringify(madeFrom)).lastInsertRowid);
    return buildOrFail(projectId, () => {
        const claimed = staged ? claimStaged([staged.id], projectId) : new Map();
        const documentIdOf = (n) => claimed.get(src?.docs[n - 1]?.stagedId) ?? null;
        return startBuild({
            projectId, name: name.slice(0, 500), keepName: !!given, title: sourceTitle, proposed, src, documentIdOf,
            fromTopic: !staged, lang: language.lang, origin, words,
        });
    });
}

/**
 * Staged rows as the model is shown them: a page or a transcript is a text
 * file in the vault, and the prompt says what it really is.
 */
export function asSourceRows(rows = []) {
    return rows.map(row => {
        const origin = parseJson(row.origin);
        return origin && ['page', 'video'].includes(origin.kind) && row.file_type === 'text' ? { ...row, file_type: origin.kind } : row;
    });
}

/**
 * Write a short course NOW, inside a creation run (routes/createProject.js),
 * when the New course window's input was judged to be a short course
 * (courseShape.js): its name, goal, colour, icon and language, and its
 * material, any number of staged files and links, or none (then it is
 * written from the name, like "Write it from the title").
 *
 * The one model call comes FIRST and the course is made only from its answer,
 * in one transaction: a failed or cancelled call leaves no half-made course,
 * only the staged material, which the window takes back on "Back".
 * `goal` becomes its description; `asked` is all the learner typed, a wish typed
 * as the name too, and what the topics are chosen for.
 * Returns `{ projectId, name, topics: [{ title, description }], leftOut }`, the last
 * being the parts of the files the goal did not ask for. `choose` puts the ones
 * the model is unsure of to the learner (routes/createProject.js `run.choose`).
 */
export async function writeShortCourseNow({ choose = null, name = '', goal = '', asked = goal, color = '', icon = '', language: explicit = '', rows = [], acceptLanguage = '', signal, answered = {}, time = null, fill = false } = {}) {
    const given = cleanLine(name, 500);
    const shown = asSourceRows(rows);
    const src = creationSources(shown);
    const withText = hasSources(src);
    const words = withText ? src.docs.reduce((n, d) => n + wordsOf(d.text), 0) : 0;
    const firstRow = withText ? shown.find(r => r.id === src.docs[0].stagedId) : null;
    const title = given || (firstRow ? (firstRow.map.title || firstRow.title) : '');
    if (!title) throw new ShortCourseError(400, 'A short course needs a name or some material.');
    const longest = withText ? shown.reduce((best, r) => (!best || r.content.length > best.content.length ? r : best), null) : null;
    // A creation run hands over the language it already resolved; otherwise
    // the learner's choice (or none) is resolved here the short courses' way.
    const language = explicit && typeof explicit === 'object' ? explicit : courseLanguage({
        name: given,
        description: cleanLine(goal, 2000),
        filesLanguage: longest ? stagedLanguage(longest.content, getUiLanguage()) : null,
        acceptLanguage,
        explicit: typeof explicit === 'string' ? explicit : '',
    });
    const most = shortTopicsWithin(SHORT.maxTopics, time);
    const write = async (from, words, narrowed) => {
        const sources = withText ? shortBlock(from, { goal: narrowed ? asked : '' }) : null;
        const prompt = AI_PROMPTS.short_course(promptTitle(title), {
            // With a date, no more than fit before it; `fill`: the subject is
            // bigger than that, so the course takes the whole room (courseTime.js).
            topics: fill ? most : shortTopicsWithin(withText ? topicCountFor(words) : 4, time),
            proposed: [], fromTopic: !withText, lang: language.lang, sources, goal: asked, time,
        });
        const text = await structureCall(prompt, { signal, label: 'Short course', answered, callId: 'short.write_now' });
        if (signal?.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
        const parsed = parseCreationJson(text);
        return { parsed, items: topicsFrom(parsed, { src: withText ? from : null, proposed: [], shown: sources?.shown, most, narrowed }) };
    };
    let { parsed, items } = await write(src, words, !!asked);
    const chosen = withText && asked && items.length >= SHORT.minTopics
        ? await choose?.(src, items.flatMap(t => t.sections), items.leftOut.length ? sectionRefs(parsed?.unsure, src) : []) : null;
    if (chosen) {
        // What the first answer neither taught nor left out is front or back matter: no part to name.
        const named = new Set([...items.flatMap(t => t.sections), ...items.leftOut].flatMap(id => subtree(src, id)));
        const unnamed = src.sections.filter(s => subtree(src, s.id).length === 1 && !named.has(s.id)).map(s => s.id);
        // Written again from the learner's parts alone, cited by their numbers in the whole files.
        const only = onlyParts(src, chosen);
        ({ parsed, items } = await write(only, partWords(only), false));
        for (const t of items) t.sections = t.sections.map(id => only.byId.get(id).was);
        items.leftOut = partsLeft(src, chosen, unnamed);
    }
    const leftOut = leftOutTitles(src, items.leftOut);
    // Under three topics is not a short course; the run builds it in phases.
    if (items.length < SHORT.minTopics) throw new Error(`The model wrote ${items.length} topics for this short course.`);

    // Everything it was shown left out (the source was cut to fit): the plan in
    // phases sees every part.
    if (leftOut.length && !items.some(t => t.sections.length)) throw new Error('The short course leaves out every part it was shown.');

    // Where it came from: the first source, and how many more there were.
    const firstOrigin = firstRow ? (parseJson(firstRow.origin) || { kind: fileKind(firstRow.file_type), file: firstRow.original_filename }) : null;
    const madeFrom = firstOrigin ? madeFromOf(firstOrigin, firstRow.map?.title || firstRow.title) : { kind: 'topic', title: title.slice(0, 300) };
    if (src.docs.length > 1) madeFrom.sources = src.docs.length;
    const startName = title.slice(0, 500);
    let projectId = null;
    const afterCommit = [];
    db.transaction(() => {
        projectId = Number(db.prepare(`INSERT INTO projects
            (name, description, color, icon, position, content_language, learning_language, ai_generating, generated_by, made_from, start_date, deadline, study_days)
            VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM live_projects projects), ?, ?, 0, NULL, ?, ?, ?, ?)`)
            .run(startName, String(goal || '').trim().slice(0, 5000), projectColour(color) || '#3B82F6', projectIconName(icon) || 'book',
                language.code, language.learning, JSON.stringify(madeFrom), ...windowOf(time)).lastInsertRowid);
        // Every staged row goes into the course, a scan with no text included,
        // as a course in phases keeps them. One another creation claimed while
        // this one waited on the model throws, and the course is not written.
        const claimed = rows.length ? claimStaged(rows.map(r => r.id), projectId, afterCommit, { all: true }) : new Map();
        const documentIdOf = (n) => claimed.get(src.docs[n - 1]?.stagedId) ?? null;
        writeCourse({ projectId, items, parsed, keepName: !!given, startName, src: withText ? src : null, documentIdOf, answered });
    })();
    for (const job of afterCommit) job();
    const finalName = db.prepare('SELECT name FROM live_projects WHERE id = ?').get(projectId)?.name || startName;
    return { projectId, name: finalName, topics: items.map(t => ({ title: t.title, description: t.description })), leftOut };
}

/**
 * Start a course's build; if starting it throws, the course is left as one
 * whose writing failed (not "being written" forever), so its card offers
 * Try again, and the error goes on to the caller.
 */
function buildOrFail(projectId, start) {
    try {
        return { projectId, taskId: start() };
    } catch (err) {
        db.prepare('UPDATE projects SET ai_generating = 0 WHERE id = ?').run(projectId);
        throw err;
    }
}

/** The picked chapters as `[start, end]` character ranges of the text. */
function chapterRanges(text, picked) {
    const level = Math.min(...picked.sections.map(s => s.depth));
    return picked.sections.filter(s => s.depth === level && s.start != null).map(s => [s.start, s.end ?? text.length]);
}

/** The short course already made under `name` from this link or chat file, if one was. */
function existingShortCourse({ name, url, attachmentId }) {
    const link = typeof url === 'string' && url.trim() ? parseLink(url) : null;
    const place = link?.ok ? sourcePlace(link.url) : null;
    const attId = attachmentId != null && attachmentId !== '' ? Number(attachmentId) || 0 : null;
    const file = attId ? db.prepare('SELECT name FROM chat_attachments WHERE id = ?').get(attId)?.name ?? null : null;
    if (!place && !file) return null;
    for (const row of db.prepare('SELECT id, made_from FROM live_projects projects WHERE made_from IS NOT NULL AND name = ? ORDER BY id DESC').all(name)) {
        const from = parseJson(row.made_from) || {};
        if (place ? sourcePlace(from.url) === place : (!from.url && from.attachment === attId && from.file === file)) return row.id;
    }
    return null;
}

/**
 * Which source a link is, for "was a course made from it": a YouTube video by
 * its id, anything else by host, port, path and query, `www.`/`m.` and a trailing
 * slash aside. The client's twin is `sourcePlace` in src/utils/assistantWrites.ts
 * (the card's "Already one of your short courses"); the two must agree, and
 * tools/short-course-gates.mjs holds them to it.
 */
export function sourcePlace(u) {
    try {
        const x = new URL(String(u ?? '').trim());
        if (!/^https?:$/.test(x.protocol)) return null;
        const host = x.hostname.toLowerCase().replace(/^(?:www|m)\./, '');
        const video = host === 'youtu.be' ? x.pathname.slice(1)
            : host === 'youtube.com' ? (x.searchParams.get('v') || x.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1] || '')
                : '';
        if (/^[\w-]{11}$/.test(video)) return `youtube:${video}`;
        // Each name and value encoded again: decoded, `?a=1%26b%3D2` and `?a=1&b=2` read the same.
        const query = [...x.searchParams].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
        // An explicit port is another service on the host (URL leaves the scheme's own port empty).
        return `${host}${x.port ? `:${x.port}` : ''}${x.pathname.replace(/\/+$/, '')}${query ? `?${query}` : ''}`;
    } catch { return null; }
}

/** Write a short course's topics: one model call, as a background task. */
function startBuild({ projectId, name, keepName, title, proposed, src, documentIdOf, fromTopic, lang, origin, words = 0 }) {
    const color = db.prepare('SELECT color FROM live_projects projects WHERE id = ?').get(projectId)?.color || null;
    const count = proposed.length || (src ? topicCountFor(words) : 4);
    const { task } = tasks.createTask({
        kind: 'short_course',
        label: 'Short course',
        labelKey: 'Short course',
        projectId,
        projectName: name.slice(0, 500),
        projectColor: color,
        origin: { ...origin, projectId },
        run: async ({ emit, signal }) => {
            try {
                emit({ phase: 'outline', message: 'Writing the topics…', messageKey: 'Writing the topics…', percent: 10 });
                const sources = src ? shortBlock(src) : null;
                const prompt = AI_PROMPTS.short_course(promptTitle(title), {
                    topics: count, proposed, fromTopic, lang, sources,
                });
                const answered = {};
                const text = await structureCall(prompt, { signal, label: 'Short course', answered, callId: 'short.build' });
                // Deleted while its one call ran: there is nothing to write
                // into, and nothing went wrong.
                if (!db.prepare('SELECT 1 FROM live_projects projects WHERE id = ?').get(projectId)) {
                    emit({ phase: 'done', percent: 100 });
                    return { projectId, topics: 0 };
                }
                const parsed = parseCreationJson(text);
                const items = topicsFrom(parsed, { src, proposed, shown: sources?.shown });
                // Under three topics is not a short course: it is left failed, with Retry.
                if (!items.length) throw new KeyedError('The model wrote no topics for this short course.');
                if (items.length < SHORT.minTopics) throw new KeyedError('The model wrote too few topics for this short course.');
                writeCourse({ projectId, items, parsed, keepName, startName: name.slice(0, 500), src, documentIdOf, answered });
                // Its first lessons are written next, ahead of the look-ahead.
                askFirstLessons(projectId);
                emit({ phase: 'done', percent: 100 });
                return { projectId, topics: items.length };
            } finally {
                db.prepare('UPDATE projects SET ai_generating = 0 WHERE id = ?').run(projectId);
            }
        },
    });
    // A build cancelled while still queued never runs, so neither does its
    // `finally`: the course would stay "building" and Retry would refuse it.
    tasks.subscribe(task.id, (evt) => {
        if (evt?.cancelled) db.prepare('UPDATE projects SET ai_generating = 0 WHERE id = ?').run(projectId);
    });
    return task.id;
}

/** The topics from the model's answer: titles clean of § marks, cut to `most`,
 *  each citing parts of the source (in order, when the model cited none). A part
 *  only a cut topic cited goes to the last kept one, so no part is left without a topic.
 *  A topic that compares others comes last and carries `compares`
 *  (comparisonTopics.js `placeComparison`).
 *  `shown`: the § ids the model was shown, when the source was cut short. */
export function topicsFrom(parsed, { src, proposed, shown, most = SHORT.maxTopics, narrowed = false }) {
    const raw = Array.isArray(parsed?.topics) ? parsed.topics : Array.isArray(parsed) ? parsed : [];
    let items = raw.map((t, i) => ({
        n: i + 1,
        title: cleanLine(withoutSourceRefs(typeof t === 'string' ? t : t?.title, src), 200),
        description: String(withoutSourceRefs(t?.description ?? '', src)).trim().slice(0, 2000),
        sections: sectionRefs(t?.sections, src),
        compares: t?.compares,
    })).filter(t => t.title);
    if (proposed.length) {
        // The assistant's titles are the ones the learner said yes to; the
        // model's answer gives their Overviews and parts, matched by title,
        // else by position.
        // A listed topic the model marked as comparing others keeps the mark,
        // its numbers turned from the model's list into the listed order.
        const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        // Each answer item is one listed topic's at most: title matches claim
        // theirs first, then a topic with none takes the item at its place,
        // else the next one no title claimed, so one model number never
        // stands for two listed topics.
        const claimed = new Set();
        const claim = (t) => { if (t) claimed.add(t); return t || null; };
        const matches = proposed.map(p => claim(items.find(t => !claimed.has(t) && norm(t.title) === norm(p))));
        matches.forEach((m, i) => {
            if (!m) matches[i] = claim(items[i] && !claimed.has(items[i]) ? items[i] : items.find(t => !claimed.has(t)));
        });
        const listed = new Map(matches.map((m, i) => [m?.n, i + 1]).filter(([n]) => n != null));
        items = proposed.map((p, i) => {
            const match = matches[i];
            const compares = Array.isArray(match?.compares) ? match.compares.map(c => listed.get(topicNumber(c))).filter(Boolean) : undefined;
            return { n: i + 1, title: p, description: match?.description || '', sections: match?.sections || [], compares };
        });
    }
    let leftOut = [];
    if (narrowed && hasSources(src)) {
        const asked = leaveOut(src, items.map(t => t.sections), sectionRefs(parsed?.left_out, src));
        leftOut = asked.leftOut;
        items.forEach((t, i) => { t.sections = asked.claims[i]; });
    }
    const cited = new Set(items.flatMap(t => t.sections));
    items = placeComparison(items, most);
    if (hasSources(src)) {
        // A topic that cites nothing is given the parts at its place in the
        // reading order, so its lesson is still taught from the source: only
        // parts the model was shown, never ones its topics were written without
        // or the goal left out, nor a part around one.
        const seen = Array.isArray(shown) ? new Set(shown) : null;
        const unasked = new Set(leftOut.flatMap(id => subtree(src, id)));
        const ids = src.sections.map(s => s.id).filter(id => (!seen || seen.has(id)) && !subtree(src, id).some(x => unasked.has(x)));
        items.forEach((t, i) => {
            if (t.sections.length) return;
            const a = Math.floor((i * ids.length) / items.length);
            const b = Math.max(a + 1, Math.floor(((i + 1) * ids.length) / items.length));
            t.sections = ids.slice(a, b);
        });
        for (const t of items) for (const id of t.sections) cited.delete(id);
        // A comparison teaches from the topics it compares, not from parts of its own.
        const last = items.findLast(t => !t.compares);
        if (last && cited.size) last.sections = [...last.sections, ...cited];
    }
    // Rides on the list: the parts the learner's goal does not ask for.
    items.leftOut = leftOut;
    return items;
}

function writeCourse({ projectId, items, parsed, keepName, startName, src, documentIdOf, answered }) {
    const provenance = aiProvenance({ job: 'courses', answered });
    const insertNode = db.prepare(`INSERT INTO nodes (project_id, parent_id, title, description, notes, status, is_note, position, generated_by)
        VALUES (?, NULL, ?, ?, '', 'not_started', 0, ?, ?)`);
    const insertSource = db.prepare('INSERT INTO node_sources (node_id, document_id, page_from, page_to, char_from, char_to) VALUES (?, ?, ?, ?, ?, ?)');
    const name = cleanLine(parsed?.name, 200);
    const description = String(parsed?.description ?? '').trim().slice(0, 5000);
    db.transaction(() => {
        const ids = [];
        items.forEach((it, idx) => {
            const nodeId = insertNode.run(projectId, it.title, it.description, idx, provenance).lastInsertRowid;
            ids.push(Number(nodeId));
            if (hasSources(src)) {
                for (const r of sourceRanges(src, it.sections, documentIdOf)) {
                    insertSource.run(nodeId, r.documentId, r.pageFrom, r.pageTo, r.charFrom, r.charTo);
                }
            }
        });
        items.forEach((it, idx) => {
            if (Array.isArray(it.compares)) saveComparison(ids[idx], it.compares.map(i => ids[i]));
        });
        const fields = [];
        const prev = db.prepare('SELECT generated_by, description FROM live_projects projects WHERE id = ?').get(projectId);
        // Compare-and-set as well: a name the learner gave it while it was
        // being written is theirs.
        if (name && !keepName && db.prepare('UPDATE projects SET name = ? WHERE id = ? AND name = ?').run(name, projectId, startName).changes) {
            fields.push('name');
        }
        // Compare-and-set: a description the learner wrote while it was being
        // written stays theirs.
        if (description && !prev?.description) {
            db.prepare("UPDATE projects SET description = ? WHERE id = ? AND description = ''").run(description, projectId);
            fields.push('description');
        }
        const stamp = addProvenanceFields(prev?.generated_by, fields);
        if (stamp) db.prepare('UPDATE projects SET generated_by = ? WHERE id = ?').run(stamp, projectId);
        // Written whole, so finished (server/creationState.js): no run in
        // phases is waiting to fill these topics in. Every door comes here,
        // a Retry included.
        const leftOut = leftOutTitles(src, items.leftOut);
        db.prepare('UPDATE projects SET creation_finished = 1, left_out = ? WHERE id = ?').run(leftOut.length ? JSON.stringify(leftOut) : null, projectId);
    })();
    scheduleNodeSync();
    scheduleSearchWords();
}

/**
 * Write a short course again after its one call failed or was stopped (it
 * has no topics): from the documents it already holds, or from its topic.
 */
export function retryShortCourse(projectId, { origin = { surface: 'projects' } } = {}) {
    const p = db.prepare('SELECT id, name, made_from, ai_generating, content_language, learning_language FROM live_projects projects WHERE id = ?').get(Number(projectId) || 0);
    const madeFrom = parseJson(p?.made_from);
    if (!p || !madeFrom) throw new ShortCourseError(404, 'No such short course.');
    if (p.ai_generating || tasks.findActive({ kind: 'short_course', projectId: p.id })) throw new ShortCourseError(409, 'It is being written now.');
    if (db.prepare('SELECT 1 FROM live_nodes nodes WHERE project_id = ? AND is_note = 0 LIMIT 1').get(p.id)) throw new ShortCourseError(409, 'It already has its topics.');
    if (!aiConfigured()) throw new ShortCourseError(409, 'No AI is connected.', { reason: 'no_ai' });
    const docs = db.prepare('SELECT id, title, content, file_type, original_filename, page_count FROM live_documents documents WHERE project_id = ? ORDER BY id').all(p.id);
    let src = null;
    let documentIdOf = () => null;
    // The chapters picked when it was made: only those are written again.
    const ranges = Array.isArray(madeFrom.parts) ? madeFrom.parts.filter(r => Array.isArray(r) && r.length === 2 && r.every(Number.isInteger)) : [];
    const inPicked = (s) => s.start != null && ranges.some(([a, b]) => s.start >= a && s.start < b);
    let words = docs.reduce((n, d) => n + wordsOf(d.content), 0);
    if (madeFrom.kind !== 'topic') {
        if (!docs.length) throw new ShortCourseError(409, 'Its source is no longer in the course.');
        const rows = docs.map(d => {
            const map = buildSourceMap({ text: d.content, kind: d.file_type, filename: d.original_filename || d.title });
            if (!map.sections.length) {
                map.sections = partsOf(d.content, wordsOf(d.content));
                map.method = 'parts';
            }
            map.title = d.title;
            return { id: `doc:${d.id}`, title: d.title, file_type: d.file_type, content: d.content, page_count: d.page_count, map };
        });
        const kept = ranges.length && rows.length === 1 ? rows[0].map.sections.filter(inPicked) : [];
        // Its chapters not found again (any one of them): writing the whole book,
        // or fewer chapters than were picked, is not a retry.
        if (ranges.length && !ranges.every(([a, b]) => kept.some(s => s.start >= a && s.start < b))) {
            throw new ShortCourseError(409, 'Its chapters could not be found in its source again.');
        }
        if (kept.length) {
            rows[0].map = { ...rows[0].map, sections: kept };
            words = ranges.reduce((n, [a, b]) => n + wordsOf(rows[0].content.slice(a, b)), 0);
        }
        src = creationSources(rows);
        if (kept.length) src.docs[0].picked = true;
        // Source n is the n-th document WITH text (a scan without is left out),
        // so it is found by its row, not by its place among all documents.
        const idOf = new Map(rows.map((r, i) => [r.id, docs[i].id]));
        documentIdOf = (n) => idOf.get(src.docs[n - 1]?.stagedId) ?? null;
    }
    const lang = withLearning(getLanguage(p.content_language) || getLanguage('en'), getLanguage(p.learning_language));
    db.prepare('UPDATE projects SET ai_generating = 1 WHERE id = ?').run(p.id);
    const generated = parseJson(db.prepare('SELECT generated_by FROM live_projects projects WHERE id = ?').get(p.id)?.generated_by);
    const keepName = !(generated?.fields || []).includes('name');
    // The first source the model is shown, not a scan with no text before it.
    const title = madeFrom.kind === 'topic' ? madeFrom.title : (src?.docs[0]?.title || docs[0]?.title || p.name);
    return buildOrFail(p.id, () => startBuild({
        projectId: p.id, name: p.name, keepName, title, proposed: proposedTopics(madeFrom.topics), src, documentIdOf,
        fromTopic: madeFrom.kind === 'topic', lang, origin, words,
    }));
}

/** Drop a source Read staged and the learner did not use. */
export function discardSource(stagedId) {
    return discardStaged(stagedId);
}

/**
 * `readSource` for a client that may leave before the answer: when `signal`
 * fired while it read (the window closed, the row removed), nobody will claim
 * or discard what was staged, so it goes now rather than at the daily sweep,
 * and null comes back.
 */
export async function readSourceFor(input, opts = {}) {
    const out = await readSource(input, opts);
    if (opts.signal?.aborted && out?.ok && out.stagedId) {
        discardStaged(out.stagedId);
        return null;
    }
    return out;
}
