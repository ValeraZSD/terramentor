// Deck projects: the deck view, its queue, teaching and deck settings.
import {
    buildDeckData, getNewPerDay, getRetention, retentionForecast, setNewPerDay, setRetention, studyQueue,
} from '../decks.js';
import { projectTeaches, setProjectTeaches } from '../nodeRole.js';
import {
    continueWordList, createWordListDeck, startWordListWork, WordListError, wordListStatus,
} from '../wordListDeck.js';
import { isSupportedLanguage } from '../language.js';
import { logActivity } from '../activityLog.js';
import { scheduleNodeSync } from '../nodeEmbeddings.js';
import { scheduleSearchWords } from '../searchWords.js';
import { requestOrigin } from './taskStream.js';
import { projectFieldError, requireProject } from './projectRows.js';
import { routeTable } from './routeTable.js';
import { apiError, errorBody, keyed } from '../clientError.js';
import { aiConfigured } from '../ai.js';

const app = routeTable('decks');

// Only for `projects.kind = 'deck'`; nothing else in the API branches on kind
// (see server/decks.js).

app.get('/api/projects/:projectId/deck', (req, res) => {
    const { projectId } = req.params;
    try {
        const data = buildDeckData(projectId, {
            forecastDays: Math.min(60, Math.max(7, Number.parseInt(req.query.days, 10) || 14)),
        });
        if (!data) return res.status(404).json(keyed('Course not found'));
        // Word-list decks: what still waits for a model or the learner.
        const wordList = wordListStatus(Number(projectId));
        res.json(wordList ? { ...data, wordList: { ...wordList, modelReady: aiConfigured() } } : data);
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// The session queue: owed reviews plus new cards up to the day's remaining
// allowance. Not `/flashcards/due`, which treats every never-reviewed card as due.
// How many days a study-ahead session may reach.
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
        // new cards are taken in deck order, so filtering a finished queue by
        // another stage yields nothing. See studyQueue.
        const stageRaw = req.query.stage ? Number.parseInt(req.query.stage, 10) : null;
        const stageId = Number.isFinite(stageRaw) ? stageRaw : null;
        // `ahead` is a capped horizon in DAYS: pulling a month forward would
        // hand over the whole deck and undo the scheduling.
        const aheadRaw = req.query.ahead ? Number.parseInt(req.query.ahead, 10) : 0;
        const aheadDays = Number.isFinite(aheadRaw) ? Math.max(0, Math.min(MAX_AHEAD_DAYS, aheadRaw)) : 0;
        const { reviews, fresh, counts } = studyQueue(projectId, { newLimit, stageId, aheadDays });
        res.json({ cards: [...reviews, ...fresh], counts, reviews: reviews.length, fresh: fresh.length });
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// Turn teaching on or off for one project. Off by default for an import (a big
// deck should not trigger background lesson plans), on for anything authored
// here. The learner can switch it either way.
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

// A scheduler simulation of daily answers per recall target; no model, nothing
// written.
app.get('/api/projects/:projectId/deck/retention-forecast', (req, res) => {
    const { projectId } = req.params;
    if (!requireProject(req, res)) return;
    try {
        res.json(retentionForecast(Number(projectId)));
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// A word list made into a deck (server/wordListDeck.js), read by the same
// reader as the dialog's preview. Rows with a translation become cards at once;
// a model's translations and examples follow as a task.
app.post('/api/decks/word-list', (req, res) => {
    const { name, text, color, icon, wordLanguage, translateTo, examples } = req.body || {};
    if (typeof text !== 'string') return res.status(400).json(apiError('text must be a string'));
    const unset = (v) => v === undefined || v === null || v === '';
    const fieldError = projectFieldError({ name: unset(name) ? undefined : name, color: unset(color) ? undefined : color, icon: unset(icon) ? undefined : icon });
    if (fieldError) return res.status(400).json(fieldError);
    for (const [k, v] of [['wordLanguage', wordLanguage], ['translateTo', translateTo]]) {
        if (!unset(v) && !isSupportedLanguage(v)) return res.status(400).json(apiError(`${k} is not a language this app knows`));
    }
    let made;
    try {
        made = createWordListDeck({
            name, text, color: unset(color) ? undefined : color, icon: unset(icon) ? undefined : icon,
            wordLanguage: unset(wordLanguage) ? null : wordLanguage,
            translateTo: unset(translateTo) ? 'en' : translateTo,
            examples: examples !== false,
        });
    } catch (err) {
        if (err instanceof WordListError) return res.status(err.status).json(errorBody(err, err.status));
        return res.status(500).json(errorBody(err));
    }
    // The deck is written: nothing after this may answer "try again", or a retry
    // makes a second deck.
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
        if (!aiConfigured()) return res.status(409).json(keyed('Connect an AI model in Settings to write them.'));
        const task = continueWordList(project.id, { origin: requestOrigin(req, { surface: 'project' }) });
        res.json({ taskId: task?.id ?? null });
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

export const routes = app.takeRoutes();
