// Deck projects: the deck view, its queue, teaching and deck settings.
import {
    buildDeckData, getNewPerDay, getRetention, retentionForecast, setNewPerDay, setRetention, studyQueue,
} from '../decks.js';
import { projectTeaches, setProjectTeaches } from '../nodeRole.js';
import {
    continueWordList, createWordListDeck, startWordListWork, starterList, WordListError, wordListStatus,
} from '../wordListDeck.js';
import { aiReady } from '../shortCourses.js';
import { isSupportedLanguage } from '../language.js';
import { logActivity } from '../activityLog.js';
import { scheduleNodeSync } from '../nodeEmbeddings.js';
import { scheduleSearchWords } from '../searchWords.js';
import { requestOrigin } from './taskStream.js';
import { projectFieldError, requireProject } from './projectRows.js';
import { routeTable } from './routeTable.js';
import { apiError, errorBody, keyed } from '../clientError.js';

const app = routeTable('decks');

// DECK (card-collection projects)
//
// A deck answers different questions from a curriculum — see server/decks.js.
// These endpoints exist only for `projects.kind = 'deck'`; nothing else in the
// API branches on kind.

app.get('/api/projects/:projectId/deck', (req, res) => {
    const { projectId } = req.params;
    try {
        const data = buildDeckData(projectId, {
            forecastDays: Math.min(60, Math.max(7, Number.parseInt(req.query.days, 10) || 14)),
        });
        if (!data) return res.status(404).json(keyed('Project not found'));
        // A deck made from a word list: what still waits for a model or for
        // the learner, so no typed word is out of sight.
        const wordList = wordListStatus(Number(projectId));
        res.json(wordList ? { ...data, wordList: { ...wordList, modelReady: aiReady() } } : data);
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// The session queue: reviews that are actually owed, plus new cards up to the
// day's remaining allowance. Deliberately NOT `/flashcards/due`, which treats
// every never-reviewed card as due — right for a topic's handful of AI cards,
// but it would show an imported deck's owner every unseen card as due on day one.
// How far a "study ahead" session may reach into the future. Two weeks is
// enough to make an empty day studiable and short enough that the learner is
// still reviewing things they are about to need.
const MAX_AHEAD_DAYS = 14;

app.get('/api/projects/:projectId/deck/queue', (req, res) => {
    const { projectId } = req.params;
    if (!requireProject(req, res)) return;
    try {
        const limitParam = req.query.newLimit;
        const newLimit = limitParam == null || limitParam === ''
            ? null
            : Math.max(0, Number.parseInt(limitParam, 10) || 0);
        // The stage is passed INTO the queue, never used to filter its result:
        // the day's new cards are taken in deck order, so a finished queue holds
        // only the current stage's cards and filtering it by any other stage
        // yields nothing. See studyQueue.
        const stageRaw = req.query.stage ? Number.parseInt(req.query.stage, 10) : null;
        const stageId = Number.isFinite(stageRaw) ? stageRaw : null;
        // `ahead` is a horizon in DAYS, capped: pulling a month of reviews
        // forward would hand the learner the whole deck and undo the scheduling
        // they have earned. A deliberate session, not a new default.
        const aheadRaw = req.query.ahead ? Number.parseInt(req.query.ahead, 10) : 0;
        const aheadDays = Number.isFinite(aheadRaw) ? Math.max(0, Math.min(MAX_AHEAD_DAYS, aheadRaw)) : 0;
        const { reviews, fresh, counts } = studyQueue(projectId, { newLimit, stageId, aheadDays });
        res.json({ cards: [...reviews, ...fresh], counts, reviews: reviews.length, fresh: fresh.length });
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// Turn teaching on or off for one project.
//
// Off by default for an import: somebody who brings in a 5,000-card deck wants
// to study cards tonight, and 32 background lesson plans is a surprise, not a
// feature. On for anything authored here. The switch exists because the answer
// is the learner's, not the importer's: a deck with dozens of named subdecks
// can be a curriculum worth teaching, which a fixed default would rule out.
app.put('/api/projects/:projectId/teaching', (req, res) => {
    const { projectId } = req.params;
    if (!requireProject(req, res)) return;
    try {
        const on = req.body?.teaches;
        const teaches = on == null
            ? projectTeaches(projectId)
            : setProjectTeaches(projectId, !(on === false || on === 'false' || on === 0 || on === '0'));
        res.json({ teaches });
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

app.put('/api/projects/:projectId/deck/settings', (req, res) => {
    const { projectId } = req.params;
    if (!requireProject(req, res)) return;
    try {
        let retention = getRetention(projectId);
        if (req.body?.retention != null) {
            retention = setRetention(projectId, req.body.retention);
            if (retention == null) {
                return res.status(400).json(apiError('retention must be a number from 0.7 to 0.97'));
            }
        }
        const newPerDay = req.body?.newPerDay != null
            ? setNewPerDay(projectId, req.body.newPerDay)
            : getNewPerDay(projectId);
        res.json({ newPerDay, retention });
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// What each recall target would cost this course in answers a day, shown before
// one is saved. A simulation through the scheduler; no model, nothing written.
app.get('/api/projects/:projectId/deck/retention-forecast', (req, res) => {
    const { projectId } = req.params;
    if (!requireProject(req, res)) return;
    try {
        res.json(retentionForecast(Number(projectId)));
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// A WORD LIST made into a deck (server/wordListDeck.js). The text is read by
// the same reader the dialog's preview uses, so the cards are the rows the
// learner saw. Rows with a translation are cards at once; a model's
// translations and example sentences follow as a task, once checked.
app.get('/api/decks/word-list/starter/:id', (req, res) => {
    const list = starterList(req.params.id);
    if (!list) return res.status(404).json(keyed('There is no such starter list.'));
    res.json(list);
});

app.post('/api/decks/word-list', (req, res) => {
    const { name, text, color, wordLanguage, translateTo, examples } = req.body || {};
    if (typeof text !== 'string') return res.status(400).json(apiError('text must be a string'));
    const unset = (v) => v === undefined || v === null || v === '';
    const fieldError = projectFieldError({ name: unset(name) ? undefined : name, color: unset(color) ? undefined : color });
    if (fieldError) return res.status(400).json(fieldError);
    for (const [k, v] of [['wordLanguage', wordLanguage], ['translateTo', translateTo]]) {
        if (!unset(v) && !isSupportedLanguage(v)) return res.status(400).json(apiError(`${k} is not a language this app knows`));
    }
    let made;
    try {
        made = createWordListDeck({
            name, text, color: unset(color) ? undefined : color,
            wordLanguage: unset(wordLanguage) ? null : wordLanguage,
            translateTo: unset(translateTo) ? 'en' : translateTo,
            examples: examples !== false,
        });
    } catch (err) {
        if (err instanceof WordListError) return res.status(err.status).json(errorBody(err, err.status));
        return res.status(500).json(errorBody(err));
    }
    // The deck is written: nothing after this may answer "try again", or a
    // retry makes a second deck. Work left that fails to start waits in its row.
    let task = null;
    try {
        task = startWordListWork(made.projectId, { origin: requestOrigin(req, { surface: 'projects' }) });
    } catch (err) {
        console.warn('[WordList] model work did not start:', err?.message);
    }
    try {
        scheduleNodeSync();
        scheduleSearchWords();
        logActivity({ area: 'deck', event: 'deck.word_list', projectId: made.projectId, detail: `${made.cards} card(s), ${made.skipped} line(s) skipped` });
    } catch (err) {
        console.warn('[WordList] after the deck was made:', err?.message);
    }
    res.json({ ...made, taskId: task?.id ?? null, modelWork: !!task });
});

// The deck page's Continue: everything still waiting is asked for again.
app.post('/api/projects/:projectId/deck/word-list/continue', (req, res) => {
    const project = requireProject(req, res);
    if (!project) return;
    try {
        if (!wordListStatus(project.id)) return res.status(404).json(keyed('Nothing in this deck waits for a meaning or a sentence.'));
        if (!aiReady()) return res.status(409).json(keyed('Connect an AI model in Settings to write them.'));
        const task = continueWordList(project.id, { origin: requestOrigin(req, { surface: 'project' }) });
        res.json({ taskId: task?.id ?? null });
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

export const routes = app.takeRoutes();
