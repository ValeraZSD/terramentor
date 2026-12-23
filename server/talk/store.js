// Where a talk's words live: the assistant's own conversations.
//
// A talk is a conversation of the one assistant, held aloud. Each finished turn
// becomes an ordinary message (server/chatConversations.js), so it is listed,
// searched, synced and deleted like any other, and the learner can go on by
// typing. The conversation is made with the first words, not with the press on
// Talk: a talk nobody said anything in leaves nothing behind.

import db from '../database.js';
import { conversationTitle } from '../chatConversations.js';
import { resolveCitations } from '../citations.js';
import { notifyChatChanged } from '../chatEvents.js';
import { LIVE_1_PRICE } from '../live/price.js';

/** Messages of an earlier conversation a talk that goes on with it is told of. */
const EARLIER_MESSAGES = 20;

/** The conversation's latest messages as talk turns, or null when there is no such conversation. @param {number} conversationId */
export function earlierTurns(conversationId) {
    if (!db.prepare('SELECT 1 FROM chat_conversations WHERE id = ?').get(conversationId)) return null;
    const rows = /** @type {{ role: string, content: string }[]} */ (db.prepare(`
        SELECT role, content FROM chat_messages WHERE conversation_id = ? AND role IN ('user', 'assistant') ORDER BY id DESC LIMIT ?
    `).all(conversationId, EARLIER_MESSAGES));
    return rows.reverse().filter(r => r.content.trim()).map(r => ({ role: r.role, text: r.content }));
}

/**
 * Keeps one talk's turns. `conversationId`: the conversation it goes on with, or null for a new one.
 * @param {{ nodeId: number | null, conversationId?: number | null, title: string }} opts
 */
export function createTalkStore({ nodeId, conversationId = null, title }) {
    let id = conversationId;
    const stamp = JSON.stringify({ provider: 'gemini', model: LIVE_1_PRICE.model });
    return {
        conversationId: () => id,
        /**
         * @param {import('./session.js').Turn} turn @param {import('./session.js').Passage[]} passages
         * @returns {{ id: number, conversationId: number, content: string }}
         */
        keep: db.transaction((turn, passages) => {
            const now = new Date().toISOString();
            // Deleted while the talk ran: what is said next starts a new one.
            if (id !== null && !db.prepare('SELECT 1 FROM chat_conversations WHERE id = ?').get(id)) id = null;
            if (id === null) {
                id = Number(db.prepare('INSERT INTO chat_conversations (title, node_id, created_at, updated_at) VALUES (?, ?, ?, ?)')
                    .run(conversationTitle(title), nodeId, now, now).lastInsertRowid);
            }
            // The tutor's own words are speech: a marker in them would be text the app acts on.
            const spoken = turn.text.replace(/\[(?=\[)/g, '[ ').replace(/`/g, '\'');
            const content = turn.role === 'assistant'
                ? resolveCitations(`${spoken}${turn.cut ? ' …' : ''}${turn.cited.map(n => ` [[src:${n}]]`).join('')}`, passages).text
                : spoken;
            const at = { reasoning: 0, content: 0 };
            const actions = turn.searched.length
                ? JSON.stringify(turn.searched.map(s => ({ tool: 'find_in_library', arg: s.query, ...(s.found === null ? { failed: true } : { count: s.found }), at })))
                : null;
            // Heard, not typed: none of it is offered back as words the learner wrote (server/rememberLine.js).
            const messageId = Number(db.prepare('INSERT INTO chat_messages (conversation_id, role, content, actions, generated_by, untyped) VALUES (?, ?, ?, ?, ?, ?)')
                .run(id, turn.role, content, actions, turn.role === 'assistant' ? stamp : null, turn.role === 'user' && !turn.typed ? JSON.stringify([content]) : null).lastInsertRowid);
            db.prepare('UPDATE chat_conversations SET updated_at = ? WHERE id = ?').run(now, id);
            return { id: messageId, conversationId: id, content };
        }),
        /** Other windows showing the conversation read it again. */
        tell() { if (id !== null) notifyChatChanged(id); },
    };
}
