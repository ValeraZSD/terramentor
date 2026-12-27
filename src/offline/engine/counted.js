// Which answers the copies here have in them already. The page gives the engine
// every answer it knows of, for a course may have been downloaded before the
// computer took them. Two courses are downloaded at different times, so one copy
// can name an answer whose course is here as it was before it: only the copy of
// the course an answer is about says whether it is in it.
import db from '../../../server/database.js';

const courseOfTopic = db.prepare('SELECT project_id FROM nodes WHERE id = ? /* with deleted */').pluck();
const topicOfCard = db.prepare('SELECT node_id FROM flashcards WHERE id = ? /* with deleted */').pluck();
const found = (stmt, id) => (Number.isInteger(Number(id ?? NaN)) ? stmt.get(Number(id)) : undefined);

function headerOf(raw) {
    try { return JSON.parse(raw) ?? {}; } catch { return {}; }
}

/** The course an answer is about, by its header, its address and its body; undefined when none of them says. */
function courseOf(route, { id, projectId, nodeId }, { node, card }, body) {
    if (projectId !== undefined) return Number(projectId);
    const topic = found(topicOfCard, card?.[0] ?? (route === '/api/ai/flashcards/:id' ? id : null))
        ?? node?.[0] ?? nodeId ?? (/\/nodes\/:id/.test(route) ? id : body.nodeId);
    return found(courseOfTopic, topic);
}

/**
 * `copies`: the downloads. Resolves a request with what of its body still
 * counts here, or null when all of it is in the copies: then only the
 * computer has the reply it got.
 */
export function uncounted(copies) {
    const by = new Map(copies.map(c => [c.course.id, new Set(c.counted)]));
    const has = (course, id) => typeof id === 'string' && (by.get(course)?.has(id) ?? [...by.values()].some(ids => ids.has(id)));
    return (route, params, header, body) => {
        // Time is sent for several topics at once, and they may be of several courses.
        if (route === '/api/study-time' && Array.isArray(body.entries)) {
            const entries = body.entries.filter(e => !has(found(courseOfTopic, e?.nodeId), body.flushId));
            return entries.length || !body.entries.length ? { ...body, entries } : null;
        }
        const named = headerOf(header);
        const course = courseOf(route, params, named, body);
        return has(course, named.id) || has(course, body.attemptId) ? null : body;
    };
}
