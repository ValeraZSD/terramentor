// server/pictureSearches.js — a learner's words as searches an archive answers.
//
// The archive is in English and names its files plainly, so "Het hart" finds
// little there and "human heart diagram" much. A connected model turns the
// words into one to three such searches. It adds nothing that is needed: with
// no model, a slow one or an answer that cannot be read, the caller searches
// for the words as they are.

import { AI_PROMPTS, generateResponse } from './ai.js';
import { readReplyObject } from './jsonRepair.js';
import { statementCache } from './statements.js';

const stmt = statementCache();

/** The learner is waiting for pictures: past this their own words are searched for. */
export const PICTURE_SEARCH = { limitMs: 20_000 };
const MAX_SEARCHES = 3;
const MAX_WORDS = 8;
const MAX_CHARS = 80;

const oneLine = (s, n) => String(s ?? '').replace(/["\s]+/g, ' ').trim().slice(0, n);

/** A model's reply as searches: short plain phrases, each once. */
export function readSearches(raw) {
    const list = readReplyObject(raw, undefined, o => 'searches' in o)?.searches;
    const seen = new Set();
    return (Array.isArray(list) ? list : []).filter(s => typeof s === 'string' && !/https?:|www\./i.test(s))
        .map(s => oneLine(s, 200))
        .filter(s => /\p{L}/u.test(s) && s.length <= MAX_CHARS && s.split(' ').length <= MAX_WORDS)
        .filter(s => !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()))
        .slice(0, MAX_SEARCHES);
}

/** One to three English searches for the words, or none when no model wrote any. */
export async function writePictureSearches(words, { nodeId = null, signal } = {}) {
    const at = nodeId == null ? null : stmt(`SELECT n.title AS topic, up.title AS section, p.name AS course FROM live_nodes n
        JOIN live_projects p ON p.id = n.project_id LEFT JOIN live_nodes up ON up.id = n.parent_id WHERE n.id = ?`).get(nodeId);
    const { system, user } = AI_PROMPTS.picture_searches({
        words: oneLine(words, 120), topic: oneLine(at?.topic, 200), section: oneLine(at?.section, 200), course: oneLine(at?.course, 200),
    });
    try {
        return readSearches(await generateResponse(user, system, [], {
            callId: 'covers.picture_searches', job: 'small', operation: 'search_words', temperature: 0.2, timeout: PICTURE_SEARCH.limitMs, signal,
        }));
    } catch (err) {
        if (signal?.aborted) throw err;
        return [];
    }
}
