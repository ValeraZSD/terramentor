// /api/ai/assistant and /api/ai/conversations: the app's one chat.
//
// The assistant takes the open topic's whole context from the page it is asked
// on (server/pageContext.js), so no topic needs a chat of its own, and keeps a
// list of conversations (server/chatConversations.js).
import db from '../database.js';
import * as tasks from '../tasks.js';
import { readChatStamp } from '../ai.js';
import { readSettingsBefore } from '../assistantSettings.js';
import { runChatTurn, withActions } from '../chatTurn.js';
import { buildPageContext } from '../pageContext.js';
import { conversationTitle } from '../chatConversations.js';
import { listConversations, searchConversations } from '../chatSearch.js';
import {
    ATTACH_MAX_FILES, attachmentsByMessage, deleteConversationAttachments, getAttachment, unavailableAttachments,
} from '../chatAttachments.js';
import { chatPhotosByMessage, deleteConversationPhotos } from '../chatPhotos.js';
import { notifyChatChanged } from '../chatEvents.js';
import { talkRunsIn } from '../live/inUse.js';
import { attachTaskStream } from './taskStream.js';
import { routeTable } from './routeTable.js';
import { apiError, keyed } from '../clientError.js';

const app = routeTable('chat');

/** A new conversation, titled by its first question, remembering the topic it began on. */
function createConversation(title, nodeId) {
    const now = new Date().toISOString();
    return Number(db.prepare('INSERT INTO chat_conversations (title, node_id, created_at, updated_at) VALUES (?, ?, ?, ?)')
        .run(title, nodeId ?? null, now, now).lastInsertRowid);
}

/**
 * The parts of a message the learner did not type (pasted or dropped text, a
 * prefilled question), as the composer reported them: text only, at most 20. An
 * edited span is kept. One entry per paste, so a copy edited afterwards is
 * still noticed. A tapped answer is untyped whole.
 *
 * No `untyped` field says nothing about what was typed: null, and none of it
 * counts as theirs. Read by server/rememberLine.js.
 */
function untypedSpans(message, spans, picked) {
    if (picked) return message.trim() ? [message] : [];
    if (!Array.isArray(spans)) return null;
    const kept = spans.filter(s => typeof s === 'string' && s.trim());
    // More, or longer, than a row should hold: the whole message counts as
    // not typed, never the part a cut would have left out.
    if (kept.length > 20 || kept.some(s => s.length > 20000)) return message.trim() ? [message] : [];
    return kept;
}

/** A turn's title: its question, or — a message of files alone — its first file's name. */
function turnTitle(message, attachmentIds) {
    return conversationTitle(message) || conversationTitle(getAttachment(attachmentIds[0])?.name || '');
}

/** A conversation whose only turn produced nothing did not happen either. */
function dropIfEmpty(conversationId) {
    db.prepare(`
        DELETE FROM chat_conversations
        WHERE id = ? AND NOT EXISTS (SELECT 1 FROM chat_messages WHERE conversation_id = ?)
    `).run(conversationId, conversationId);
}

function turnRunningIn(conversationId) {
    const t = tasks.findActive({ kind: 'today_chat' });
    return !!t && t.publicMeta?.conversationId === conversationId;
}

app.post('/api/ai/assistant/stream', (req, res) => {
    const { message = '', context } = req.body || {};
    // Files from the composer (server/chatAttachments.js), by id. A message may
    // be files alone — a photo with no words is a question too.
    const attachments = Array.isArray(req.body?.attachments)
        ? [...new Set(req.body.attachments.map(Number).filter(Number.isInteger))]
        : [];
    if (attachments.length > ATTACH_MAX_FILES) {
        return res.status(400).json(keyed('A message may carry at most {{count}} files.', { count: ATTACH_MAX_FILES }));
    }
    if (!String(message).trim() && !attachments.length) {
        return res.status(400).json(apiError('Missing required field: message'));
    }
    // A file is sent once: an id that is unknown, swept, or already another
    // message's is refused by name, so the composer can mark exactly those.
    const missing = unavailableAttachments(attachments);
    if (missing.length) {
        return res.status(409).json({ ...keyed('An attached file is no longer available. Remove it and attach it again.'), missing });
    }
    // One turn at a time across every conversation: they share one model, and
    // a second question while one is still generating must reattach to it,
    // not fork a parallel turn against stale history.
    if (tasks.findActive({ kind: 'today_chat' })) {
        return res.status(409).json(keyed('The assistant is still answering. Wait for it to finish or stop it first.'));
    }
    // Two writers would mix their questions and answers in one history.
    if (talkRunsIn(Number(req.body.conversationId))) return res.status(409).json(keyed('A talk is running in this conversation. End it first.'));
    // The client sends only WHERE it is (a view name and ids). The description
    // is built from the database, so the prompt can never be fed prose the
    // client made up about a topic that does not exist.
    const page = buildPageContext(context);
    // An unknown id (deleted on another device, or a first turn that failed and
    // took its conversation with it) starts a new conversation rather than
    // failing the question.
    const asked = Number(req.body.conversationId);
    const known = Number.isInteger(asked) && db.prepare('SELECT 1 FROM chat_conversations WHERE id = ?').get(asked);
    const title = turnTitle(message, attachments);
    const conversationId = known ? asked : createConversation(title, page.nodeId);
    const { task } = tasks.createTask({
        kind: 'today_chat',
        // The chip's kind already says "Assistant"; the label says which
        // question, the way a quiz's chip names its topic.
        label: title,
        origin: { surface: 'assistant' },
        // `picked`: an answer pressed under the assistant's question; the
        // drawer retries a failed one without touching the composer.
        meta: { message: String(message), conversationId, attachments, ...(req.body.picked === true ? { picked: true } : {}) },
        run: async ({ emit, signal }) => {
            try {
                return await runChatTurn({
                    conversationId, message: String(message), page, attachments,
                    untyped: untypedSpans(String(message), req.body.untyped, req.body.picked === true),
                    picked: req.body.picked === true,
                    emit, signal, timeZone: req.body.timeZone,
                    acceptLanguage: req.headers['accept-language'],
                });
            } finally {
                if (!known) dropIfEmpty(conversationId);
            }
        },
    });
    attachTaskStream(req, res, task.id);
});

// Newest first; with `?q=`, the conversations that hold its words, best first
// (server/chatSearch.js). A search is a read: nothing goes to the activity log.
app.get('/api/ai/conversations', (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    res.json(q.trim() ? searchConversations(q) : listConversations());
});

app.get('/api/ai/conversations/:id/messages', (req, res) => {
    const id = Number(req.params.id);
    if (!db.prepare('SELECT 1 FROM chat_conversations WHERE id = ?').get(id)) {
        return res.status(404).json(keyed('Conversation not found'));
    }
    const messages = db.prepare(`
        SELECT id, role, content, reasoning, actions, citations, created_at, generated_by, asked_with, settings_before
        FROM chat_messages
        WHERE conversation_id = ?
        ORDER BY created_at, id
    `).all(id);
    const files = attachmentsByMessage(id);
    const photos = chatPhotosByMessage(id);
    res.json(messages.map(({ generated_by, asked_with, settings_before, ...m }) => ({
        ...withActions(m),
        answered_by: readChatStamp(generated_by),
        asked_with: readChatStamp(asked_with),
        settings_before: readSettingsBefore(settings_before),
        ...(files.has(m.id) ? { attachments: files.get(m.id) } : {}),
        ...(photos.has(m.id) ? { photos: photos.get(m.id) } : {}),
    })));
});

app.delete('/api/ai/conversations/:id', (req, res) => {
    const id = Number(req.params.id);
    if (turnRunningIn(id)) {
        return res.status(409).json(keyed('The assistant is still answering in this conversation. Stop it first.'));
    }
    // It holds the words too, and would go on with them.
    if (talkRunsIn(id)) return res.status(409).json(keyed('A talk is running in this conversation. End it first.'));
    const removed = db.transaction(() => {
        db.prepare('DELETE FROM chat_messages WHERE conversation_id = ?').run(id);
        return db.prepare('DELETE FROM chat_conversations WHERE id = ?').run(id).changes;
    })();
    if (!removed) return res.status(404).json(keyed('Conversation not found'));
    // Its files and the photos its answers showed go with it, and their bytes
    // unless a library document holds them.
    // Each on its own: one that throws never keeps the other's files.
    try { deleteConversationAttachments(id); } catch (e) { console.error('[chat] could not free the conversation\'s files:', e.message); }
    try { deleteConversationPhotos(id); } catch (e) { console.error('[chat] could not free the conversation\'s photos:', e.message); }
    res.json({ success: true });
});

// Overwrite a stored message's content, so a repaired visual block persists.
// Content-only; role and conversation are immutable here.
app.put('/api/ai/chat/message/:id', (req, res) => {
    const id = Number(req.params.id);
    const { content, from } = req.body || {};
    if (typeof content !== 'string' || !content.trim()) {
        return res.status(400).json(apiError('content (non-empty string) required'));
    }
    const row = db.prepare('SELECT conversation_id FROM chat_messages WHERE id = ?').get(id);
    if (!row) return res.status(404).json(keyed('Message not found'));
    db.prepare('UPDATE chat_messages SET content = ? WHERE id = ?').run(content, id);
    // Every other device showing this conversation reloads it (the task feed
    // carries the news), so a repair made on one reaches all of them. `from`
    // names the window that wrote it, which already shows the new text and
    // skips its own echo: reloading there could land between two repairs of
    // one message and put the first one's broken spec back on screen.
    notifyChatChanged(row.conversation_id, typeof from === 'string' && /^[0-9a-f]{8,64}$/.test(from) ? from : null);
    res.json({ success: true });
});

export const routes = app.takeRoutes();
