// Where a talk's words live: the assistant's own conversations.
//
// A talk is a conversation of the one assistant, held aloud. Each finished turn
// becomes an ordinary message (server/chatConversations.js), so it is listed,
// searched, synced and deleted like any other, and the learner can go on by
// typing. The conversation is made with the first words, not with the press on
// Talk: a talk nobody said anything in leaves nothing behind.

import db from '../database.js';
import { conversationTitle } from '../chatConversations.js';
import { settingsBefore } from '../assistantSettings.js';
import { resolveCitations } from '../citations.js';
import { notifyChatChanged } from '../chatEvents.js';
import { getSetting } from '../settingsStore.js';
import { LIVE_1_PRICE } from '../live/price.js';
import { asWords } from './changes.js';

/** Messages of an earlier conversation a talk that goes on with it is told of. */
const EARLIER_MESSAGES = 20;

/** The conversation's latest messages as talk turns, or null when there is no such conversation. @param {number} conversationId */
export function earlierTurns(conversationId) {
    if (!db.prepare('SELECT 1 FROM chat_conversations WHERE id = ?').get(conversationId)) return null;
    const rows = /** @type {{ role: string, content: string }[]} */ (db.prepare(`
        SELECT role, content FROM chat_messages WHERE conversation_id = ? AND role IN ('user', 'assistant') AND declined IS NULL ORDER BY id DESC LIMIT ?
    `).all(conversationId, EARLIER_MESSAGES));
    return rows.reverse().map(r => ({ role: r.role, text: r.role === 'assistant' ? asWords(r.content) : r.content })).filter(r => r.text.trim());
}

/**
 * Keeps one talk's turns. `conversationId`: the conversation it goes on with, or null for a new one.
 * @param {{ nodeId: number | null, conversationId?: number | null, title: string }} opts
 */
export function createTalkStore({ nodeId, conversationId = null, title }) {
    let id = conversationId;
    const stamp = JSON.stringify({ provider: 'gemini', model: LIVE_1_PRICE.model });
    /** The conversation was deleted since. */
    const gone = () => id !== null && !db.prepare('SELECT 1 FROM chat_conversations WHERE id = ?').get(id);
    const write = db.transaction(
        /**
         * @param {import('./session.js').Turn} turn @param {import('./session.js').Passage[]} passages
         * @returns {{ id: number, conversationId: number, content: string }}
         */
        (turn, passages) => {
            const now = new Date().toISOString();
            // Deleted while the talk ran: what is said next starts a new one.
            let into = gone() ? null : id;
            if (into === null) {
                // The topic can be deleted for good meanwhile; what is said about it is still kept.
                const about = nodeId !== null && db.prepare('SELECT 1 FROM nodes /* with deleted */ WHERE id = ?').get(nodeId) ? nodeId : null;
                into = Number(db.prepare('INSERT INTO chat_conversations (title, node_id, created_at, updated_at) VALUES (?, ?, ?, ?)')
                    .run(conversationTitle(title), about, now, now).lastInsertRowid);
            }
            // The tutor's own words are speech: a marker in them would be text the app acts on. The learner's
            // are drawn as plain text, so they stay as they are.
            const boxes = (turn.prepared ?? []).flatMap(p => p.text ?? []);
            const content = turn.role === 'assistant'
                ? resolveCitations(`${turn.text.replace(/\[(?=\[)/g, '[ ').replace(/`/g, '\'')}${turn.cut ? ' …' : ''}${turn.cited.map(n => ` [[src:${n}]]`).join('')}${boxes.map(b => `\n\n${b}`).join('')}`.trimStart(), passages).text
                : turn.text;
            const rows = [
                ...turn.searched.map(s => ({ ...(s.row ?? { tool: 'find_in_course', arg: s.query, ...(s.found === null ? { failed: true } : { count: s.found }) }), at: { reasoning: 0, content: s.at ?? 0 } })),
                ...(turn.prepared ?? []).flatMap(p => (p.row ? { ...p.row, at: { reasoning: 0, content: turn.text.length } } : [])),
            ];
            const actions = rows.length ? JSON.stringify(rows) : null;
            // A look prepared aloud waits for its press, like every other change: `held` is the page's word for it.
            const before = turn.role === 'assistant' && boxes.length ? settingsBefore(content, (/** @type {string} */ key, /** @type {any} */ fallback) => getSetting(key, fallback)) : null;
            // What was heard is never offered back as words the learner wrote; a typed turn is all theirs (server/rememberLine.js).
            const messageId = Number(db.prepare('INSERT INTO chat_messages (conversation_id, role, content, actions, generated_by, untyped, settings_before) VALUES (?, ?, ?, ?, ?, ?, ?)')
                .run(into, turn.role, content, actions, turn.role === 'assistant' ? stamp : null, turn.role === 'user' ? JSON.stringify(turn.typed ? [] : [content]) : null,
                    before ? JSON.stringify({ ...before, held: true }) : null).lastInsertRowid);
            db.prepare('UPDATE chat_conversations SET updated_at = ? WHERE id = ?').run(now, into);
            return { id: messageId, conversationId: into, content };
        });
    return {
        conversationId: () => id,
        gone,
        /**
         * Throws when the library did not take it; nothing of it is kept then.
         * @param {import('./session.js').Turn} turn @param {import('./session.js').Passage[]} passages
         */
        keep(turn, passages) {
            const stored = write(turn, passages);
            // Only once it is written: a write undone takes its new conversation with it, and the number may
            // go to another one.
            id = stored.conversationId;
            return stored;
        },
        /** Other windows showing the conversation read it again. */
        tell() { if (id !== null) notifyChatChanged(id); },
    };
}
