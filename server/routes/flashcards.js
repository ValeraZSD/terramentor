// Flashcards: generation, editing, and the due lists.
//
// Mounted in 4 blocks (see createApp in server/app.js), because the server
// registers other areas' routes between them and Express matches in registration
// order. A new route goes in the block it belongs with.
import multer from 'multer';
import db from '../database.js';
import { softDelete } from '../softDelete.js';
import { generateResponse, streamResponse } from '../ai.js';
import { buildFlashcardPrompt, finalizeFlashcards, taughtLanguage } from '../studyMaterial.js';
import * as tasks from '../tasks.js';
import { globalStudyQueue, studyQueue } from '../decks.js';
import { dueReviews } from '../dueTimes.js';
import { answerIsKept } from '../answerTime.js';
import { writeCard } from '../cardWrite.js';
import { addNewCard, CARD_FILE_BYTES, CARD_FILES } from '../newCard.js';
import { rejectOversizedBody } from '../uploadGuard.js';
import { lateCardWrite } from '../lateRating.js';
import { lessonCardsOf } from '../lessonCards.js';
import { attachTaskStream, nodeTaskInfo, requestOrigin } from './taskStream.js';
import { requireProject } from './projectRows.js';
import { routeTable } from './routeTable.js';
import { apiError, errorBody, keyed, publicBody } from '../clientError.js';

const app = routeTable('flashcards');

// Top-level category for each card's node, memoised per ancestor so a session
// of thousands of cards does not re-walk the same chain. `node_uuid` goes with
// it: what a page keeps with no connection names its topic by number and uuid.
const nodeParentStmt = db.prepare('SELECT id, title, parent_id FROM live_nodes nodes WHERE id = ?');
const nodeUuidStmt = db.prepare('SELECT uuid FROM live_nodes nodes WHERE id = ?').pluck();
function withTopCategory(cards) {
    const memo = new Map();
    const topOf = (id) => {
        if (id == null) return { categoryTitle: null, categoryId: null };
        if (memo.has(id)) return memo.get(id);
        let cur = nodeParentStmt.get(id);
        let depth = 0;
        let out = { categoryTitle: null, categoryId: null };
        while (cur && depth < 10) {
            if (cur.parent_id === null) { out = { categoryTitle: cur.title, categoryId: cur.id }; break; }
            cur = nodeParentStmt.get(cur.parent_id);
            depth++;
        }
        memo.set(id, out);
        return out;
    };
    return cards.map(card => ({ ...card, ...topOf(card.parent_id), node_uuid: nodeUuidStmt.get(card.node_id) }));
}

// finalizeFlashcards (server/studyMaterial.js) turns the model's output into
// saved rows for both endpoints.
app.post('/api/ai/flashcards', async (req, res) => {
    const { nodeId, count = 10 } = req.body;
    let aiResponse = null;
    try {
        const { system, user, manifest, check } = buildFlashcardPrompt(nodeId, count, 'cards.write');
        aiResponse = await generateResponse(user, system, [], { job: 'questions', callId: 'cards.write', manifest });
        res.json(await finalizeFlashcards(nodeId, aiResponse, { check }));
    } catch (error) {
        console.error('Flashcard generation error:', error);
        res.status(500).json({
            ...publicBody(error),
            rawResponse: aiResponse
        });
    }
});

// Streaming variant of /api/ai/flashcards: a background task that survives the
// client leaving, emitting reasoning and output lengths.
async function runFlashcardGeneration({ nodeId, count, emit, signal }) {
    let aiResponse = '';
    let thinkingChars = 0;
    try {
        const { system, user, manifest, check } = buildFlashcardPrompt(nodeId, count, 'cards.stream');
        for await (const part of streamResponse(user, system, [], { signal, temperature: 0.5, think: true, job: 'questions', callId: 'cards.stream', manifest })) {
            if (part && part.type === 'content' && part.content) {
                aiResponse += part.content;
                emit({ progress: aiResponse.length });
            } else if (part && part.type === 'thinking' && part.content) {
                thinkingChars += part.content.length;
                emit({ thinking: thinkingChars });
            }
        }
        return await finalizeFlashcards(nodeId, aiResponse, { signal, check });
    } catch (error) {
        if (signal.aborted) return { cancelled: true };
        console.error('Flashcard generation error:', error);
        if (error.rawResponse === undefined) error.rawResponse = aiResponse || null;
        throw error;
    }
}

app.post('/api/ai/flashcards/stream', (req, res) => {
    const { nodeId, count = 10 } = req.body;
    if (!nodeId) return res.status(400).json(apiError('Missing required field: nodeId'));
    const info = nodeTaskInfo(Number(nodeId));
    if (!info) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));

    const cardsOrigin = requestOrigin(req, { surface: 'topic', detail: 'flashcards', nodeId: Number(nodeId), projectId: info.projectId });
    const { task } = tasks.createTask({
        kind: 'flashcards',
        label: info.title,
        origin: cardsOrigin,
        nodeId: Number(nodeId),
        projectId: info.projectId,
        projectName: info.projectName,
        projectColor: info.projectColor,
        dedupeKey: `flashcards:${nodeId}`,
        run: ({ emit, signal }) => runFlashcardGeneration({ nodeId: Number(nodeId), count, emit, signal }),
    });
    attachTaskStream(req, res, task.id);
});

export const generationRoutes = app.takeRoutes();

app.get('/api/ai/flashcards/:nodeId', (req, res) => {
    const flashcards = db.prepare('SELECT * FROM live_flashcards flashcards WHERE node_id = ? ORDER BY created_at').all(req.params.nodeId);
    res.json(flashcards);
});

// Cards a topic's lesson made (server/lessonCards.js). `words`: the course
// teaches a language, so they are glossed words (the card writer's test).
app.get('/api/ai/flashcards/:nodeId/from-lesson', (req, res) => {
    const nodeId = Number(req.params.nodeId);
    res.json({ cards: lessonCardsOf(nodeId), words: !!taughtLanguage(nodeId) });
});

const cardUpload = multer({
    storage: multer.memoryStorage(),
    defParamCharset: 'utf8',
    limits: { fileSize: CARD_FILE_BYTES, files: CARD_FILES.length, fields: 1, fieldSize: 64 * 1024 },
}).fields(CARD_FILES.map(name => ({ name, maxCount: 1 })));

// A card the learner wrote (server/newCard.js), with its pictures and sounds
// in the same request: a file is kept only with its card.
app.post('/api/nodes/:id/flashcards', rejectOversizedBody(CARD_FILES.length * CARD_FILE_BYTES + 1024 * 1024), (req, res) => {
    cardUpload(req, res, (failed) => {
        if (failed?.code === 'LIMIT_FILE_SIZE') return res.status(413).json(keyed('A file is larger than {{mb}} MB.', { mb: CARD_FILE_BYTES / 1024 / 1024 }));
        if (failed) return res.status(400).json(errorBody(failed, 400));
        try {
            const { front, back, again } = JSON.parse(req.body?.data ?? '{}') ?? {};
            const files = Object.fromEntries(Object.entries(req.files ?? {}).map(([field, [file]]) => [field, file]));
            res.json(addNewCard({ nodeId: req.params.id, front, back, again: again === true }, files));
        } catch (err) {
            const status = err instanceof SyntaxError ? 400 : err?.status || 500;
            res.status(status).json({ ...errorBody(err, status), ...(err?.same ? { same: err.same } : {}) });
        }
    });
});

app.put('/api/ai/flashcards/:id', (req, res) => {
    // Write logic is in server/cardWrite.js, shared with the agent host's card
    // review. A rating the page kept, and an undo that names one, go through
    // server/lateRating.js.
    const body = req.body || {};
    const kept = answerIsKept() || body.undo_answer !== undefined;
    const { status, json } = kept ? lateCardWrite(Number(req.params.id), body) : writeCard(req.params.id, body);
    res.status(status).json(json);
});

app.delete('/api/ai/flashcards/:id', (req, res) => {
    if (!softDelete('flashcards', Number(req.params.id))) return res.status(404).json(keyed('Flashcard not found'));
    res.json({ success: true });
});

export const cardRoutes = app.takeRoutes();

app.get('/api/projects/:projectId/flashcards', (req, res) => {
    const { projectId } = req.params;
    if (!requireProject(req, res)) return;

    try {
        const flashcards = db.prepare(`
            SELECT f.*,
                n.title as node_title,
                n.parent_id
            FROM live_flashcards f
            JOIN live_nodes n ON n.id = f.node_id
            WHERE n.project_id = ?
            ORDER BY n.position, f.created_at
        `).all(projectId);

        const enriched = flashcards.map(card => {
            let categoryTitle = null;
            let categoryId = null;
            let currentId = card.parent_id;
            let depth = 0;
            while (currentId && depth < 10) {
                const parent = db.prepare('SELECT id, title, parent_id FROM live_nodes nodes WHERE id = ?').get(currentId);
                if (!parent) break;
                if (parent.parent_id === null) {
                    categoryTitle = parent.title;
                    categoryId = parent.id;
                    break;
                }
                currentId = parent.parent_id;
                depth++;
            }
            return { ...card, categoryTitle, categoryId };
        });

        res.json(enriched);
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

app.get('/api/projects/:projectId/flashcards/due', (req, res) => {
    const { projectId } = req.params;
    if (!requireProject(req, res)) return;

    try {
        // Same queue as the project's own screen: owed reviews, then the day's
        // remaining new cards. Counting `next_review IS NULL` as due would hand
        // a fresh curriculum every card on first press. See server/decks.js.
        const { reviews, fresh } = studyQueue(projectId);
        const enriched = withTopCategory([...reviews, ...fresh]);

        res.json(enriched);
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

export const projectCardRoutes = app.takeRoutes();

// Due cards across every active project, for the global review session; same
// shape as the per-project route. `?only=reviews`: what is owed and no new
// cards, for the screen that shows that number (/review).
app.get('/api/flashcards/due', (req, res) => {
    try {
        if (req.query.only === 'reviews') return res.json(withTopCategory(dueReviews()));
        // Every project introduces new cards through the same rationed queue
        // (server/decks.js); counting never-seen cards as due would dump them all
        // in one payload.
        const { reviews, fresh } = globalStudyQueue();
        const enriched = withTopCategory([...reviews, ...fresh]);

        res.json(enriched);
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

export const dueRoutes = app.takeRoutes();
