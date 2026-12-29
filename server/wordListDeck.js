// server/wordListDeck.js — a pasted or opened word list becomes a deck
// (`projects.kind = 'deck'`).
//
// The learner's own words are written at once, in one transaction: every row
// with a translation becomes a card. This needs no model.
//
// Every card of a list with a known language says which of its lines a voice
// reads (`flashcards.say`, server/speechMarks.js): the word and its example,
// never the meaning. This writer knows which field is in which language, so no
// model is asked, and two languages in one script are told apart. A single word
// of a list the assistant chose also gets a person's recording where Wikimedia
// Commons has one (server/wordRecordings.js).
//
// A model adds, afterwards as a background task and only once checked: an
// example sentence for each card that has none, and a translation for each row
// that gave only a word (it becomes a card only when its translation passes).
// Both go through `checkItemKeys` (server/feedQuality.js): a translation is
// answered cold from the word alone; an example is read with its word in bold
// and the checker says what the word means THERE. An item needs a verdict from
// a check whose passes all ran, and must pass: no verdict is not a pass, so an
// unchecked model line is never shown.
//
// The work left lives in a per-project settings row
// (`word_list_pending_<uuid>`), rewritten in the same transaction as each
// batch's cards, so a restart resumes it (`resumeWordListWork`) and never
// writes a card twice. A word with no verdict, or disputed, in MAX_TRIES rounds
// stays in the row for the next run; after MAX_RUNS runs it is parked: kept,
// not asked for. Only an example sentence for an existing card is given up on.
// Cancelling pauses the row, and only the deck page's Continue
// (`continueWordList`) resumes it, unparking everything. `wordListStatus` lists
// what waits.
//
// A list the assistant proposed (`createAskedDeck`) starts one step earlier:
// its row holds `ask` (what the list is for, how many words) and no items, and
// the run first has a model choose the words (server/wordChoice.js). Nobody
// has seen those words, so one whose meaning is disputed or unusable is left
// out; one the check could not judge waits as above. While they are being
// chosen the deck is empty: a cancel takes it away again (`stopWordList`), as
// does a run that ends without one word to put in it.
//
// A deck on any other subject is the same row, task and stops, with `subject`
// in the row: its things are chosen and its cards written, with a photo where
// the learner wanted one, by server/deckSubject.js. More things are chosen than
// cards were asked for, since some fall out (`want`, `made`), and photos nobody
// could be asked for wait in the row like words.

import db from './database.js';
import { aiProvenance, generateResponse, aiMayWork } from './ai.js';
import { parseObjectResponse } from './agentic.js';
import { checkItemKeys, isShortKey } from './feedQuality.js';
import { MIN_SPLIT, planStages } from './deckStructure.js';
import { chooseThings, PHOTO_BATCH, runBatch as runSubjectBatch, stampWith } from './deckSubject.js';
import { roleForStage, ROLE_TOPIC } from './nodeRole.js';
import { getLanguage } from './language.js';
import { clearProjectSetting, readProjectSetting, writeProjectSetting } from './projectSettings.js';
import { k, KeyedError } from './clientError.js';
import * as tasks from './tasks.js';
import { BRACKETS, chooseWords, ownedWords, wordKey } from './wordChoice.js';
import { addRecordings } from './wordRecordings.js';
import { speakDeck } from './spokenLines.js';
import { normalizeSpeechMarks, speechMarksColumn } from './speechMarks.js';
import { BY_APP, softDelete } from './softDelete.js';
import { scheduleNodeSync } from './nodeEmbeddings.js';
import { DECK_PHOTO_MAX, parseWordList, WORD_ABOUT_MAX, wordAskCount, WORD_LIST_MAX_CHARS, WORD_FIELD_MAX } from '../src/utils/wordList.ts';

export const PENDING_PREFIX = 'word_list_pending_';

/** Words per model call: one call writes this many sentences. */
export const BATCH = 20;
/** Rounds within one run an item may go without a verdict. */
export const MAX_TRIES = 3;
/** Runs a word with no checked meaning is asked for before it is parked. */
export const MAX_RUNS = 3;
/** The longest example sentence kept. */
export const EXAMPLE_MAX = 240;

export class WordListError extends KeyedError {
    constructor(status, key, params) {
        super(key, params);
        this.status = status;
    }
}

// Statements prepared once, on first use (the module loads before the schema
// exists in some tools).
const stmts = {};
const stmt = (name, sql) => (stmts[name] ??= db.prepare(sql));
const liveProject = () => stmt('liveProject', 'SELECT 1 FROM live_projects projects WHERE id = ?');
const projectRow = () => stmt('projectRow', 'SELECT name, color FROM live_projects projects WHERE id = ?');

/** The `say` of a card of this list: its word and its example, as the learned language's voice reads them. */
function marksOf({ front, back, extra }, language) {
    if (!language) return null;
    const raw = [front, ...String(extra ?? '').split('\n')].filter(line => line.trim()).map(line => ({
        at: line, text: line.replace(BRACKETS, ' ').replace(/\s+/g, ' ').replace(/ ([.,!?;:])/g, '$1').trim(),
    }));
    return speechMarksColumn(normalizeSpeechMarks(raw, { front, back, extra }, language).marks);
}

function readPending(projectId) {
    const raw = readProjectSetting(PENDING_PREFIX, projectId);
    if (!raw) return null;
    try {
        const p = JSON.parse(raw);
        return p && Array.isArray(p.items) ? p : null;
    } catch {
        return null;
    }
}

function writePending(projectId, pending) {
    if (!pending.items.length && !pending.ask) clearProjectSetting(PENDING_PREFIX, projectId);
    else writeProjectSetting(PENDING_PREFIX, projectId, JSON.stringify(pending));
}

/** Does this row still hold work: words to choose, or items to write? */
const hasWork = (p) => !!p && (!!p.ask || p.items.length > 0);

/** How many cards a deck on a subject may still get. */
const roomIn = (p) => Math.max(0, (p.want ?? Infinity) - (p.made ?? 0));

/** Would a start take this row up: something to ask for, not held, and a model? */
const canStart = (p) => !!p && !p.paused && (!!p.ask || p.items.some(it => !it.parked)) && aiMayWork();

/** Set while a resume of every waiting deck is due (`scheduleWordListResume`). */
let resumeTimer = null;

/** How many items of this deck still wait for the model, parked ones included. */
export function pendingCount(projectId) {
    const p = readPending(projectId);
    return p ? p.items.length : 0;
}

/**
 * What the deck page says about work left, or null: `words` with no meaning yet
 * (no card), `sentences` owed to cards, `running` (or about to: a start or a
 * new model has it next), and `held` (cancelled or all
 * parked: waits for the learner, not a model). `choosing`: the words of an
 * asked-for list are not chosen yet, and `words` is how many were asked for.
 * Of a deck on another subject (`subject`) the cards not written yet are the
 * `words`, and `photos` says how many of what waits needs a photo.
 */
export function wordListStatus(projectId) {
    const p = readPending(projectId);
    if (!hasWork(p)) return null;
    const running = !!tasks.findByDedupeKey(`word-list:${projectId}`) || (!!resumeTimer && canStart(p));
    if (p.ask) {
        return { words: p.ask.count, sentences: 0, running, held: !!p.paused, choosing: true, ...(p.subject ? { subject: true } : {}) };
    }
    const noCard = p.items.filter(it => !it.cardId).length;
    // Some of the things chosen are spare ones.
    const words = p.subject ? Math.min(noCard, roomIn(p)) : noCard;
    const sentences = p.items.length - noCard;
    return {
        words,
        sentences,
        // With a photo as the question a card not written yet is one that waits for its photo.
        ...(p.subject ? { subject: true, photos: sentences + (p.pictures === 'front' ? words : 0), unwritten: p.pictures === 'front' ? 0 : words } : {}),
        running,
        held: !!p.paused || p.items.every(it => it.parked),
    };
}

/** One node as the app made it: its id and its words. The row's `parts` hold these,
 *  so a part the learner renamed or described no longer matches its own. */
const PART = `(id || char(10) || title || char(10) || COALESCE(description, ''))`;
const partOf = (id) => stmt('partOf', `SELECT ${PART} FROM nodes /* with deleted */ WHERE id = ?`).pluck().get(id);

/** A cancel: the row stays, and nothing starts it again but the learner. */
function pauseWordList(projectId) {
    const p = readPending(projectId);
    if (p && !p.paused) writePending(projectId, { ...p, paused: true });
}

/**
 * An asked-for deck no card is in goes away, unless the learner put something
 * in it. True when it went. `parts` are the nodes the app made: any other, one
 * they renamed or described, and a text, link, file, quiz or card, is the
 * learner's, one they deleted too (it can be brought back only while the deck
 * is there), and so are the deck's new name, a description and a date. `why` (`owned`, `none` or
 * `stopped`) goes in the record of the press, for the card in the chat.
 */
function dropEmptyDeck(projectId, { parts, name }, why) {
    const kept = stmt('anythingIn', `SELECT EXISTS (SELECT 1 FROM nodes /* with deleted */ WHERE project_id = :id
            AND (${PART} NOT IN (SELECT value FROM json_each(:parts)) OR length(trim(COALESCE(notes, ''))) > 0))
        OR EXISTS (SELECT 1 FROM flashcards f JOIN nodes n ON n.id = f.node_id /* with deleted */ WHERE n.project_id = :id)
        OR EXISTS (SELECT 1 FROM resources r JOIN nodes n ON n.id = r.node_id /* with deleted */ WHERE n.project_id = :id)
        OR EXISTS (SELECT 1 FROM quizzes q JOIN nodes n ON n.id = q.node_id /* with deleted */ WHERE n.project_id = :id)
        OR EXISTS (SELECT 1 FROM documents d LEFT JOIN nodes n ON n.id = d.node_id /* with deleted */ WHERE d.project_id = :id OR n.project_id = :id)
        OR EXISTS (SELECT 1 FROM live_projects p WHERE p.id = :id AND (p.name <> COALESCE(:name, p.name)
            OR length(trim(COALESCE(p.description, ''))) > 0 OR length(COALESCE(p.start_date, '')) > 0 OR length(COALESCE(p.deadline, '')) > 0))`)
        .pluck().get({ id: projectId, parts: JSON.stringify(parts ?? []), name: name ?? null });
    if (kept) return false;
    db.transaction(() => {
        clearProjectSetting(PENDING_PREFIX, projectId);
        softDelete('projects', projectId, { by: BY_APP });
        stmt('sayWhy', "UPDATE assistant_edits SET after = json_set(after, '$.ended', ?) WHERE kind = 'word_list' AND target_id = ?").run(why, projectId);
    })();
    return true;
}

/**
 * A deck no word came for that stays, since the learner put something in it:
 * back to its wish, held, so its page still says what it waits for and only
 * their Continue asks again. The stages made for the words go, except one the
 * learner used, for something they deleted since too: the next words bring their own.
 */
function holdWish(projectId, { items: _items, wish, ...pending }) {
    db.transaction(() => {
        const unused = stmt('unusedStages', `SELECT n.id FROM live_nodes n WHERE n.project_id = :id AND n.parent_id IS NOT NULL
            AND n.id IN (SELECT id FROM nodes /* with deleted */ WHERE project_id = :id AND ${PART} IN (SELECT value FROM json_each(:parts))) AND length(trim(COALESCE(n.notes, ''))) = 0
            AND NOT EXISTS (SELECT 1 FROM nodes c /* with deleted */ WHERE c.parent_id = n.id)
            AND NOT EXISTS (SELECT 1 FROM flashcards f /* with deleted */ WHERE f.node_id = n.id)
            AND NOT EXISTS (SELECT 1 FROM resources r /* with deleted */ WHERE r.node_id = n.id)
            AND NOT EXISTS (SELECT 1 FROM quizzes q /* with deleted */ WHERE q.node_id = n.id)
            AND NOT EXISTS (SELECT 1 FROM documents d /* with deleted */ WHERE d.node_id = n.id)`)
            .pluck().all({ id: projectId, parts: JSON.stringify(pending.parts ?? []) });
        for (const id of unused) softDelete('nodes', id, { by: BY_APP });
        writePending(projectId, { ...pending, ask: pending.ask ?? wish, items: [], paused: true });
    })();
}

/**
 * A cancel: a deck still waiting for its first word is taken away, any other is
 * paused. So is one deleted meanwhile: restored, it still knows its wish.
 */
function stopWordList(projectId) {
    const p = readPending(projectId);
    if (p?.ask && liveProject().get(projectId) && dropEmptyDeck(projectId, p, 'stopped')) return;
    pauseWordList(projectId);
}

/**
 * Make a deck from a word list; returns what was written and what waits.
 * `translateTo`: catalog code for written translations. `wordLanguage`: the
 * list's own language, when known. `examples`: write a sentence per card.
 */
export function createWordListDeck({
    name, text, color = '#3B82F6', icon = 'book', wordLanguage = null, translateTo = 'en', examples = true,
} = {}) {
    const source = String(text ?? '');
    if (source.length > WORD_LIST_MAX_CHARS) {
        throw new WordListError(413, 'This list is longer than {{limit}} characters. Split it into smaller lists.', { limit: WORD_LIST_MAX_CHARS.toLocaleString('en-US') });
    }
    const parsed = parseWordList(source);
    if (!parsed.rows.length) throw new WordListError(400, 'There are no words in this list to make cards from.');

    const projectName = String(name || '').trim().slice(0, 200) || 'Word list';
    const learning = getLanguage(wordLanguage)?.code ?? null;
    const target = getLanguage(translateTo)?.code ?? 'en';
    const withExamples = examples !== false;

    // Card order is list order; stages cut it into runs
    // (server/deckStructure.js).
    const cards = parsed.rows.map((row, i) => ({ ...row, order: i }));

    const insertProject = stmt('insertProject',
        'INSERT INTO projects (name, description, color, icon, position, kind, learning_language) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const insertNode = stmt('insertNode',
        'INSERT INTO nodes (project_id, parent_id, title, description, position, role) VALUES (?, ?, ?, ?, ?, ?)');
    const insertCard = stmt('insertListCard', 'INSERT INTO flashcards (node_id, front, back, extra, say) VALUES (?, ?, ?, ?, ?)');

    const run = db.transaction(() => {
        const pos = stmt('nextPos', 'SELECT COALESCE(MAX(position), -1) + 1 AS p FROM live_projects projects').get().p;
        const projectId = Number(insertProject.run(projectName, '', color, icon, pos, 'deck', learning).lastInsertRowid);
        const root = Number(insertNode.run(projectId, null, projectName, '', 0, ROLE_TOPIC).lastInsertRowid);
        const nodeOf = new Map();
        const stages = planStages(cards, { deckName: projectName });
        if (!stages.length) for (const c of cards) nodeOf.set(c, root);
        for (const stage of stages) {
            const id = Number(insertNode.run(projectId, root, stage.title.slice(0, 200), stage.description, stage.position,
                roleForStage(stage)).lastInsertRowid);
            for (const c of stage.cards) nodeOf.set(c, id);
        }
        const items = [];
        let written = 0;
        for (const c of cards) {
            const nodeId = nodeOf.get(c);
            if (c.translation) {
                const cardId = Number(insertCard.run(nodeId, c.word, c.translation, c.example || null,
                    marksOf({ front: c.word, back: c.translation, extra: c.example }, learning)).lastInsertRowid);
                written++;
                if (withExamples && !c.example) items.push({ cardId, nodeId, word: c.word, translation: c.translation });
            } else {
                items.push({ cardId: null, nodeId, word: c.word, translation: null, example: c.example || null });
            }
        }
        const pending = { v: 1, translateTo: target, wordLanguage: learning, examples: withExamples, items };
        if (items.length) writeProjectSetting(PENDING_PREFIX, projectId, JSON.stringify(pending));
        return { projectId, written, stages: stages.length, pending };
    });

    const { projectId, written, stages, pending } = run();
    // Nothing for a model to write, or none to write it: no task will reach
    // the voice, so the cards already here are read now.
    if (!canStart(pending)) void speakDeck(projectId, learning);
    return {
        projectId,
        name: projectName,
        cards: written,
        stages,
        skipped: parsed.problemCount + parsed.overLimit - (parsed.overLimit ? 1 : 0),
        problems: parsed.problems,
        overLimit: parsed.overLimit,
        // Rows with no translation: cards only once a model writes and checks one.
        waitingTranslation: pending.items.filter(i => !i.cardId).length,
        waitingExample: pending.items.filter(i => i.cardId).length,
    };
}

/**
 * Make the deck of a list the assistant proposed: empty, with what was asked
 * for in its row. `startWordListWork` chooses the words and writes the cards.
 * With no `wordLanguage` it is a deck on any subject, its cards written in
 * `translateTo`: `pictures` is the side a photo goes on (`front`, `back` or
 * null), `besides` a deck or course whose cards it leaves out.
 */
export function createAskedDeck({ name, about = '', count, color = '#3B82F6', wordLanguage = null, translateTo = 'en', pictures = null, besides = null }) {
    const subject = wordLanguage ? {} : { subject: true, examples: false, pictures, besides };
    return db.transaction(() => {
        const pos = stmt('nextPos', 'SELECT COALESCE(MAX(position), -1) + 1 AS p FROM live_projects projects').get().p;
        const projectId = Number(stmt('insertProject',
            'INSERT INTO projects (name, description, color, icon, position, kind, learning_language) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(name, '', color, 'book', pos, 'deck', wordLanguage).lastInsertRowid);
        const root = Number(stmt('insertNode', 'INSERT INTO nodes (project_id, parent_id, title, description, position, role) VALUES (?, ?, ?, ?, ?, ?)')
            .run(projectId, null, name, '', 0, ROLE_TOPIC).lastInsertRowid);
        if (!wordLanguage) stmt('writtenIn', 'UPDATE projects SET content_language = ? WHERE id = ?').run(translateTo, projectId);
        writePending(projectId, {
            v: 1, translateTo, wordLanguage, examples: true, ...subject, chosen: true, parts: [partOf(root)], name, about: about.slice(0, WORD_ABOUT_MAX),
            ask: { count: Math.min(wordAskCount(count), subject.pictures ? DECK_PHOTO_MAX : Infinity) }, items: [],
        });
        return { projectId };
    })();
}

/**
 * Start (or join) the task that writes what the deck still waits for. Returns
 * the task, or null when there is nothing to do or no model to do it with.
 */
export function startWordListWork(projectId, { origin = { surface: 'projects' } } = {}) {
    const pending = readPending(projectId);
    if (!canStart(pending)) return null;
    const project = projectRow().get(projectId);
    if (!project) return null;
    tasks.forgetFailed(`word-list:${projectId}`, { kind: 'flashcards', projectId });
    const { task } = tasks.createTask({
        kind: 'flashcards',
        label: project.name,
        projectId,
        projectName: project.name,
        projectColor: project.color,
        origin: { ...origin, projectId },
        dedupeKey: `word-list:${projectId}`,
        run: ({ emit, signal }) => runWordListWork(projectId, { emit, signal }),
        onQueuedCancel: () => stopWordList(projectId),
    });
    return task;
}

/**
 * The deck page's Continue: every word is asked for again (parked ones
 * included, their run count reset) and a paused row resumes. Returns the
 * task, or null (no model, or nothing waits).
 */
export function continueWordList(projectId, opts) {
    // A run already holds this row and writes it back when its batch ends: a
    // reset now would be overwritten. The page joins that run instead.
    const running = tasks.findByDedupeKey(`word-list:${projectId}`);
    // A run being cancelled is not joined: it pauses the row as it ends, and
    // the page offers Continue again once it has.
    if (running) return running.abort?.signal.aborted ? null : running;
    const p = readPending(projectId);
    if (!hasWork(p)) return null;
    const items = p.items.map(({ runs: _runs, parked: _parked, tries: _tries, ...it }) => it);
    const { paused: _paused, ...rest } = p;
    writePending(projectId, { ...rest, items });
    return startWordListWork(projectId, opts);
}

/** At boot: every deck whose word-list work a restart interrupted. */
export function resumeWordListWork() {
    if (!aiMayWork()) return 0;
    // GLOB, not LIKE: `_` in the prefix would be a LIKE wildcard.
    const rows = stmt('pendingKeys', "SELECT key FROM settings WHERE key GLOB 'word_list_pending_*'").pluck().all();
    const byUuid = stmt('byUuid', 'SELECT id FROM live_projects projects WHERE uuid = ?').pluck();
    let started = 0;
    for (const key of rows) {
        const id = byUuid.get(key.slice(PENDING_PREFIX.length));
        if (id && startWordListWork(id)) started++;
    }
    if (started) console.log(`[WordList] resuming ${started} deck(s)`);
    return started;
}

/** At boot, and when a model was connected or changed: words that waited for
 *  one are written now, not at the next start. Debounced, as one setup writes several rows. */
export function scheduleWordListResume({ delay = 2000 } = {}) {
    if (resumeTimer) clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => {
        resumeTimer = null;
        try { resumeWordListWork(); } catch (err) { console.warn('[WordList] resume failed:', err?.message); }
    }, delay);
    resumeTimer.unref?.();
}

const oneLine = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');

/** The bolded form in an example, or null unless there is exactly one, and no other asterisk. */
export function boldSpan(sentence) {
    const spans = [...sentence.matchAll(/\*\*([^*\n]+?)\*\*/g)];
    if (spans.length !== 1) return null;
    if (sentence.replace(spans[0][0], '').includes('*')) return null;
    return spans[0][1].trim() || null;
}

/**
 * A model's example sentence as a learner may see it, or null with nothing
 * kept: one line, one bolded form of the word, a few words long.
 */
export function usableExample(raw) {
    const s = oneLine(raw);
    if (!s || s.length > EXAMPLE_MAX) return null;
    if (!boldSpan(s)) return null;
    const plain = s.replace(/\*\*/g, '');
    if (wordCount(plain) < 3) return null;
    return { marked: s, plain };
}

// Words by the language's own rules: Japanese, Chinese or Thai write a
// sentence with no spaces, and a split on spaces would count it as one word.
// `und`, not the machine's own locale: the count is the same on every server.
const WORDS = new Intl.Segmenter('und', { granularity: 'word' });
const wordCount = (s) => [...WORDS.segment(s)].filter(seg => seg.isWordLike).length;

/**
 * A model's translation, or null: one line, and short enough for the check to
 * answer it from the word alone (a long key gets only the weaker pool pass).
 */
export function usableTranslation(raw) {
    const s = oneLine(raw);
    if (!s || s.length > WORD_FIELD_MAX || !isShortKey(s)) return null;
    return s;
}

export function wordListPrompt(batch, { translateTo, wordLanguage, examples = true, about = '' }) {
    const target = getLanguage(translateTo)?.name ?? 'English';
    const source = getLanguage(wordLanguage)?.name ?? null;
    const needT = batch.some(i => !i.translation);
    const needE = !!examples;
    const asks = [needE && 'write ONE example sentence', needT && (needE ? 'for a word marked (translate) its translation' : 'write the translation of each word marked (translate)')]
        .filter(Boolean).join(', and ');
    const keys = [needT && '"translation": "..."', needE && '"example": "..."'].filter(Boolean).join(', ');
    const rules = [
        'One entry per word, with its number.',
        needE && `"example": one short, natural, everyday sentence of 5 to 12 words${source ? ` in ${source}` : ', in the language the word itself is in'}, easy to read at level A2-B1. It uses the word in the meaning its translation gives. Put the form of the word used in the sentence between double asterisks, exactly once (for the word "lopen": "We **lopen** elke ochtend naar het station."). Use no other asterisks.`,
        needT && `"translation": only for a word marked (translate): its most common meaning in ${target}${about ? ' among the ones that fit what the list is for' : ''}, as a dictionary gives it, in at most a few words. Leave "translation" out for every other word.`,
        'No notes, no explanations, no other keys.',
    ].filter(Boolean);
    const system = `You help a language learner study a vocabulary list. For each numbered word, ${asks}.
CRITICAL: Output ONLY a JSON object:
{"items": [{"n": 1, ${keys}}, ...]}
Rules:
${rules.map((r, i) => `${i + 1}. ${r}`).join('\n')}`;
    const user = `${source ? `Words in ${source}` : 'Words'}, with their meaning in ${target}${about ? `. What the list is for: ${about}` : ''}:
${batch.map((it, k) => `${k + 1}. ${it.word}${it.translation ? ` = ${it.translation}` : ' (translate)'}`).join('\n')}`;
    return { system, user };
}

/**
 * One batch: ask, read, check, write. Returns counts, or `{ projectGone }`.
 * Items that got no verdict come back in `retry`; words whose written meaning
 * was disputed in `disputed`. `settle(counts)` runs inside the write
 * transaction, so the row of work left is written with the cards.
 */
async function runBatch(projectId, batch, pending, deckName, { signal, settle }) {
    if (pending.subject) return runSubjectBatch(projectId, batch, pending, deckName, { signal, settle, room: roomIn(pending) });
    if (!liveProject().get(projectId)) return { projectGone: true };
    const { system, user } = wordListPrompt(batch, pending);
    const resp = await generateResponse(user, system, [], { temperature: 0.4, signal, operation: 'questions', job: 'questions', callId: 'wordlist.batch' });
    // Deleted while the model wrote: no check is asked for it.
    if (!liveProject().get(projectId)) return { projectGone: true };
    const reply = parseObjectResponse(resp, { key: 'items' })?.items;
    const byN = new Map();
    if (Array.isArray(reply)) {
        reply.forEach((r, k) => {
            const n = Number.isInteger(r?.n) ? r.n : k + 1;
            if (n >= 1 && n <= batch.length && !byN.has(n)) byN.set(n, r);
        });
    }
    const target = getLanguage(pending.translateTo)?.name ?? 'English';
    const source = getLanguage(pending.wordLanguage)?.name ?? null;
    // What a chosen word means depends on what it was chosen for: "bank" in a
    // furniture list is not the one with money.
    const listName = pending.about ? `${deckName} (${pending.about})` : deckName;
    // Never the bare word: a meaning spelled like its word ("hotel") would read
    // to the check as an answer that repeats its question.
    const wordOf = (it) => (source ? `${it.word} (${source})` : `the word "${it.word}"`);

    const drafts = batch.map((it, k) => {
        const r = byN.get(k + 1);
        const wrote = !it.translation ? usableTranslation(r?.translation) : null;
        // The list's own sentence is kept; the model writes one only where there is none.
        const wantsExample = !!pending.examples && !it.example;
        const example = wantsExample ? usableExample(r?.example) : null;
        return { it, translation: it.translation || wrote, wroteTranslation: !!wrote, wantsExample, example };
    });

    const tCheck = drafts.filter(d => d.wroteTranslation);
    const tPassed = new Set();
    const tLeft = new Set();
    // Meanings the check could not judge (a pass failed, or gave no verdict).
    const tUnjudged = new Set(tCheck);
    if (tCheck.length) {
        const { gone, judgedEveryPass, failedPasses } = await checkItemKeys(deckName, {
            title: `${listName}: words and their meaning in ${target}`,
            promptLabel: `What does this word mean in ${target}?`,
            items: tCheck.map(d => ({ prompt: wordOf(d.it), answer: d.translation, distractors: [] })),
        }, { signal, exact: true });
        // A pass that failed decides nothing, for or against: the word is retried.
        if (!failedPasses) {
            tCheck.forEach((d, i) => {
                if (gone.has(i)) tLeft.add(d);
                else if (judgedEveryPass.has(i)) tPassed.add(d);
                else return;
                tUnjudged.delete(d);
            });
        }
    }
    if (!liveProject().get(projectId)) return { projectGone: true };
    const hasTranslation = (d) => !!d.it.translation || tPassed.has(d);

    // 2. Example sentences: what the bold word means THERE.
    // A meaning too long for the cold pass cannot check its sentence either:
    // that sentence is left out, not shown on the pool pass alone.
    const eLeft = new Set(drafts.filter(d => d.example && hasTranslation(d) && !isShortKey(d.translation)));
    const eCheck = drafts.filter(d => d.example && hasTranslation(d) && !eLeft.has(d));
    const ePassed = new Set();
    // Sentences the check could not judge (a pass failed, or no verdict):
    // they wait for a later run instead of being given up.
    const eUnjudged = new Set(eCheck);
    if (eCheck.length) {
        const { gone, judgedEveryPass, failedPasses } = await checkItemKeys(deckName, {
            title: `${listName}: example sentences`,
            promptLabel: `What does the word in bold mean in this sentence, in ${target}?`,
            items: eCheck.map(d => ({
                prompt: `${d.example.marked} (the word in bold is a form of "${d.it.word}")`,
                answer: d.translation, distractors: [],
            })),
        }, { signal, exact: true });
        // As above: with a pass failed, a sentence is neither written nor
        // left out, but asked for again once the check can be had.
        if (!failedPasses) {
            eCheck.forEach((d, i) => {
                if (gone.has(i)) eLeft.add(d);
                else if (judgedEveryPass.has(i)) ePassed.add(d);
                else return;
                eUnjudged.delete(d);
            });
        }
    }
    // A sentence or a meaning still owed, marked once the check (not the sentence)
    // failed in any round of this run: an unusable sentence after it does not
    // clear the mark.
    const owed = (d, it) => (eUnjudged.has(d) || tUnjudged.has(d) ? { ...it, checkDown: true } : it);

    // 3. Write. Per item, what passed is written; what was disputed is left
    // out and counted; what came back unusable or got no verdict is retried
    // (`retry`), never shown unchecked.
    const counts = { cards: 0, examples: 0, translationsLeftOut: 0, examplesLeftOut: eLeft.size, duplicates: 0, retry: [], disputed: [], made: [] };
    if (!liveProject().get(projectId)) return { projectGone: true };
    const insert = stmt('insert', 'INSERT INTO flashcards (node_id, front, back, extra, say, generated_by) VALUES (?, ?, ?, ?, ?, ?)');
    // Only while the card still says the meaning the sentence was checked
    // against: a back the learner edited meanwhile drops the sentence (asking
    // again would check it against the old meaning held in the pending row).
    const update = stmt('update', 'UPDATE flashcards SET extra = ?, say = ?, generated_by = ? WHERE id = ? AND extra IS NULL AND back = ?');
    const frontOf = stmt('frontOf', 'SELECT front FROM flashcards /* with deleted */ WHERE id = ?').pluck();
    const marks = (front, back, extra) => marksOf({ front, back, extra }, pending.wordLanguage);
    const liveNode = stmt('liveNode', 'SELECT 1 FROM live_nodes nodes WHERE id = ?');
    // The same word and meaning already a card of this deck (the list held
    // the word twice, once with a meaning): not written again.
    const sameCard = stmt('sameCard', `SELECT f.id, f.front, f.back, f.extra FROM live_flashcards f JOIN live_nodes nodes ON nodes.id = f.node_id
        WHERE nodes.project_id = ? AND f.front = ? AND lower(f.back) = lower(?) LIMIT 1`);
    const addExtra = stmt('addExtra', 'UPDATE flashcards SET extra = ?, say = ? WHERE id = ? AND extra IS NULL');
    db.transaction(() => {
        for (const d of drafts) {
            const exampleOk = ePassed.has(d);
            // A sentence still owed: wanted, not written, not disputed.
            const exampleOwed = d.wantsExample && !exampleOk && !eLeft.has(d);
            if (d.it.cardId) {
                if (exampleOk && update.run(d.example.plain, marks(frontOf.get(d.it.cardId), d.translation, d.example.plain), stampWith(['extra']), d.it.cardId, d.translation).changes) counts.examples++;
                else if (exampleOwed) counts.retry.push(owed(d, d.it));
                continue;
            }
            // The learner's word stays: a later run asks for its meaning again.
            if (tLeft.has(d)) { counts.translationsLeftOut++; counts.disputed.push(d.it); continue; }
            if (!tPassed.has(d)) { counts.retry.push(owed(d, d.it)); continue; }
            // Its topic was deleted: the learner removed those words with it.
            if (!liveNode.get(d.it.nodeId)) continue;
            const twin = sameCard.get(projectId, d.it.word, d.translation);
            if (twin) {
                // The list's own sentence still reaches the card that has none.
                if (d.it.example && twin.extra == null) addExtra.run(d.it.example, marks(twin.front, twin.back, d.it.example), twin.id);
                counts.duplicates++;
                continue;
            }
            const extra = exampleOk ? d.example.plain : (d.it.example || null);
            const cardId = Number(insert.run(d.it.nodeId, d.it.word, d.translation, extra, marks(d.it.word, d.translation, extra),
                stampWith([...(pending.chosen ? ['front'] : []), 'back', ...(exampleOk ? ['extra'] : [])])).lastInsertRowid);
            counts.cards++;
            counts.made.push({ cardId, front: d.it.word });
            if (exampleOk) counts.examples++;
            // The card is in; its sentence is asked for again on the next round.
            else if (exampleOwed) {
                counts.retry.push(owed(d, { cardId, nodeId: d.it.nodeId, word: d.it.word, translation: d.translation, tries: d.it.tries }));
            }
        }
        settle?.(counts);
    })();
    return counts;
}

/** A word with no checked meaning, kept for the next run (parked after MAX_RUNS). */
function keepForNextRun(it) {
    const { tries: _tries, checkDown: _down, ...rest } = it;
    const runs = (it.runs ?? 0) + 1;
    return runs >= MAX_RUNS ? { ...rest, runs, parked: true } : { ...rest, runs };
}

/** An item no verdict was reached on through no fault of its own: asked for again as if new. */
const fresh = ({ tries: _tries, checkDown: _down, ...it }) => it;

/** The next items to ask for together. A thing that needs a photo goes in a smaller batch, never with one that needs words. */
function nextBatch(queue, { subject, pictures }) {
    if (!subject || !pictures) return queue.slice(0, BATCH);
    const photo = (it) => pictures === 'front' || !!it.cardId;
    const other = queue.findIndex(it => photo(it) !== photo(queue[0]));
    return queue.slice(0, Math.min(other < 0 ? queue.length : other, photo(queue[0]) ? PHOTO_BATCH : BATCH));
}

/** A run that ends with nothing made, in words the task shows. */
const nothingMade = (key, params) => Object.assign(new WordListError(422, key, params), { final: true });
const NONE_KEPT = k('Nothing came back that could be used. The deck stays, because you put something in it.');

/**
 * The first step of an asked-for list: a model chooses the words, and they
 * replace the wish in the row in one write with the deck's stages. Returns the
 * row to go on with, or null when the deck is gone. With no word to put in it
 * the deck goes away too; one the learner put something in stays, held, with its
 * words not chosen. Either way the run says why.
 */
async function chooseListWords(projectId, pending, name, { emit, signal }) {
    emit({ percent: 2, phase: 'words', message: 'Choosing the cards…', messageKey: 'Choosing the cards…' });
    const { count } = pending.ask;
    const wanted = () => !!liveProject().get(projectId);
    // Spare things for the ones no card comes of, in a deck too small to have
    // stages: there the last stage would be left with nothing in it.
    const chosenWords = pending.subject
        ? await chooseThings({
            name, about: pending.about, language: pending.translateTo, pictures: pending.pictures, besides: pending.besides,
            count: Math.max(count, Math.min(MIN_SPLIT - 1, count + Math.ceil(count / 4))),
        }, { signal, wanted })
        : await chooseWords(
            { name, about: pending.about, count, language: pending.wordLanguage },
            { owned: ownedWords(pending.wordLanguage, { except: projectId }), signal, wanted });
    // Deleted meanwhile: brought back, it waits for the learner; nothing failed.
    if (!liveProject().get(projectId)) { pauseWordList(projectId); return null; }
    // Another list may have been chosen while this one was: its words are the learner's now.
    const taken = pending.subject ? null : ownedWords(pending.wordLanguage, { except: projectId });
    const words = taken ? chosenWords.words.filter(w => !taken.has(wordKey(w, pending.wordLanguage))).map(word => ({ word })) : chosenWords.things;
    if (!words.length) {
        const owned = !!taken && chosenWords.replies > 0 && (chosenWords.known > 0 || chosenWords.words.length > 0);
        if (!dropEmptyDeck(projectId, pending, owned ? 'owned' : 'none')) {
            holdWish(projectId, pending);
            throw owned
                ? nothingMade('You already have every word it came up with. The deck stays, because you put something in it.')
                : nothingMade(NONE_KEPT);
        }
        throw owned
            ? nothingMade('You already have every word it came up with, so no deck was made.')
            : nothingMade('Nothing came back that could be used, so no deck was made.');
    }
    const { ask: wish, ...rest } = pending;
    const next = db.transaction(() => {
        const first = stmt('firstNode', 'SELECT id FROM live_nodes nodes WHERE project_id = ? AND parent_id IS NULL ORDER BY position, id LIMIT 1').pluck().get(projectId);
        const root = first ?? Number(stmt('insertNode', 'INSERT INTO nodes (project_id, parent_id, title, description, position, role) VALUES (?, ?, ?, ?, ?, ?)')
                .run(projectId, null, name, '', 0, ROLE_TOPIC).lastInsertRowid);
        const cards = words.map((w, order) => ({ ...w, order }));
        const nodeOf = new Map(cards.map(c => [c, root]));
        const parts = [...(pending.parts ?? []), ...(first ? [] : [partOf(root)])];
        for (const stage of planStages(cards, { deckName: name })) {
            const id = Number(stmt('insertNode', 'INSERT INTO nodes (project_id, parent_id, title, description, position, role) VALUES (?, ?, ?, ?, ?, ?)')
                .run(projectId, root, stage.title.slice(0, 200), stage.description, stage.position, roleForStage(stage)).lastInsertRowid);
            parts.push(partOf(id));
            for (const c of stage.cards) nodeOf.set(c, id);
        }
        const chosen = { ...rest, wish, parts, ...(pending.subject ? { want: count, made: 0 } : {}),
            items: cards.map(c => ({ cardId: null, nodeId: nodeOf.get(c), word: c.word, ...(pending.subject ? { search: c.search } : { translation: null, example: null }) })) };
        writePending(projectId, chosen);
        return chosen;
    })();
    scheduleNodeSync();
    return next;
}

/**
 * The task body: every pending item, BATCH at a time, in up to MAX_TRIES
 * rounds (an item that came back unusable or unchecked goes into the next
 * round). After the last round a word with no checked meaning, and a card
 * still owed its sentence (also counted as `unchecked`), are kept for the next
 * run (`waiting`). The pending row is rewritten in each batch's
 * write transaction, so what is written is never asked for twice and a
 * restart resumes where it stopped. A deck deleted meanwhile stops the run.
 */
export async function runWordListWork(projectId, { emit = () => {}, signal } = {}) {
    let pending = readPending(projectId);
    const project = projectRow().get(projectId);
    if (!pending || !project) return { cards: 0, examples: 0 };
    if (pending.ask) {
        try {
            pending = await chooseListWords(projectId, pending, project.name, { emit, signal });
        } catch (err) {
            if (err?.name === 'AbortError' || signal?.aborted) {
                stopWordList(projectId);
                return { cancelled: true, cards: 0, examples: 0 };
            }
            // The wish stays in the row: the next start or a Continue asks again.
            throw err;
        }
        if (!pending) return { cards: 0, examples: 0 };
        emit({ percent: 5, phase: 'cards', message: 'Writing the cards…', messageKey: 'Writing the cards…' });
    }
    const parked = pending.items.filter(it => it.parked);
    const result = { cards: 0, examples: 0, translationsLeftOut: 0, examplesLeftOut: 0, unchecked: 0, waiting: 0, ...(pending.pictures ? { photos: 0, photosLeftOut: 0 } : {}) };
    let archiveDown = false;
    let done = 0;
    let queue = pending.items.filter(it => !it.parked);
    const total = queue.length;
    let later = [];
    let kept = [];
    // Recordings are looked for beside the writing, one batch after the other.
    const heard = { added: 0 };
    let recording = Promise.resolve();
    try {
        while (queue.length) {
            const batch = nextBatch(queue, pending);
            let next = null;
            const c = await runBatch(projectId, batch, pending, project.name, {
                signal,
                settle: (counts) => {
                    const nextLater = [...later];
                    const nextKept = [...kept];
                    let unchecked = 0;
                    for (const it of counts.retry) {
                        const tries = (it.tries ?? 0) + 1;
                        if (tries < MAX_TRIES) nextLater.push({ ...it, tries });
                        // A chosen word nobody saw is left out; one only the check failed on waits.
                        else if (!it.cardId) { if (!pending.chosen || it.checkDown) nextKept.push(keepForNextRun(it)); }
                        else {
                            unchecked++;
                            // A sentence the check could not judge waits like a word
                            // (the next run or a Continue asks again); one that came
                            // back unusable every time is given up.
                            if (it.checkDown) nextKept.push(keepForNextRun(it));
                        }
                    }
                    if (!pending.chosen) for (const it of counts.disputed) nextKept.push(keepForNextRun(it));
                    let nextQueue = queue.slice(batch.length);
                    const roundOver = !nextQueue.length;
                    if (roundOver) nextQueue = nextLater;
                    // Kept in the row: whether a card of the list was ever written, across restarts.
                    if (counts.cards) pending = { ...pending, wrote: true, ...(pending.subject ? { made: (pending.made ?? 0) + counts.cards } : {}) };
                    next = { queue: nextQueue, later: roundOver ? [] : nextLater, kept: nextKept, unchecked };
                    // The photo archive cannot be asked: everything waits as it is, for the next start or a Continue.
                    if (counts.down) next = { queue: [], later: [], kept: [...counts.retry.map(fresh), ...queue.slice(batch.length), ...later, ...kept], unchecked: 0 };
                    // As many cards as were asked for: the spare things go.
                    if (pending.subject && !roomIn(pending)) for (const part of ['queue', 'later', 'kept']) next[part] = next[part].filter(it => it.cardId);
                    // With the spare things gone the round can be over: what waits for its photo is next.
                    if (!next.queue.length) next = { ...next, queue: next.later, later: [] };
                    const left = pending.subject && !roomIn(pending) ? parked.filter(it => it.cardId) : parked;
                    writePending(projectId, { ...pending, items: [...next.queue, ...next.later, ...next.kept, ...left] });
                },
            });
            if (c.projectGone || !next) return result;
            result.cards += c.cards;
            // Words nobody pasted are a list the assistant proposed, whose card says recordings are looked for.
            if (pending.chosen && !pending.subject && c.made?.length) {
                recording = recording.then(() => addRecordings(projectId, c.made, pending.wordLanguage, { signal, state: heard }));
            }
            result.examples += c.examples;
            result.translationsLeftOut += c.translationsLeftOut;
            result.examplesLeftOut += c.examplesLeftOut;
            result.unchecked += next.unchecked;
            if ('photos' in result) { result.photos += c.photos ?? 0; result.photosLeftOut += c.photosLeftOut ?? 0; }
            archiveDown = !!c.down;
            ({ queue, later, kept } = next);
            done += batch.length;
            emit({ percent: Math.min(99, Math.round((done / Math.max(total, done + queue.length + later.length)) * 100)) });
        }
        result.waiting = pendingCount(projectId);
    } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
            // A pause, not a delete: a word with no meaning yet lives only in
            // this row, and the deck page offers to continue.
            pauseWordList(projectId);
            return { cancelled: true, ...result };
        }
        // A model that failed for good leaves the rest pending for the next start;
        // the cards already written are read without it.
        void recording.then(() => speakDeck(projectId, pending.wordLanguage, { signal }));
        throw err;
    } finally {
        // A stop ends it at once; it never throws.
        await recording;
    }
    // After the recordings: the server's voice reads only what has none.
    await speakDeck(projectId, pending.wordLanguage, { signal });
    // Cancelled while it read: what is still owed waits for a Continue, as above.
    if (signal?.aborted) {
        pauseWordList(projectId);
        return { cancelled: true, ...result };
    }
    // Not one chosen word passed: an empty deck is nothing to keep.
    if (pending.chosen && !result.cards && !hasWork(readPending(projectId)) && liveProject().get(projectId)) {
        if (dropEmptyDeck(projectId, pending, 'none')) throw nothingMade('Nothing came back that could be used, so no deck was made.');
        if (!pending.wrote && pending.wish) {
            holdWish(projectId, pending);
            throw nothingMade(NONE_KEPT);
        }
    }
    if (archiveDown && result.waiting) throw nothingMade('Wikimedia Commons did not answer. The cards that need a photo wait: press Continue in the deck to go on.');
    emit({ percent: 100 });
    return result;
}
