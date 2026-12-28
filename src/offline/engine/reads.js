// The reads a downloaded course answers, as the server registers them. On its
// own, because the page asks it before it decides whether to wait for a
// connection, long before the engine is needed (src/offline/deviceReplies.ts).
//
// Those not here need the computer: they write, ask a model, or read what a
// download leaves out.
export const READS = [
    '/api/projects', '/api/projects/:id', '/api/projects/:projectId/nodes',
    '/api/nodes/:id/text', '/api/nodes/:nodeId/resources',
    '/api/feed', '/api/feed/header', '/api/feed/nodes/:id/lesson', '/api/feed/nodes/:nodeId/read-parts', '/api/feed/nodes/:nodeId/checkpoint',
    '/api/ai/flashcards/:nodeId', '/api/ai/flashcards/:nodeId/from-lesson',
    '/api/projects/:projectId/flashcards', '/api/projects/:projectId/flashcards/due', '/api/flashcards/due',
    '/api/projects/:projectId/deck', '/api/projects/:projectId/deck/queue', '/api/projects/:projectId/deck/retention-forecast',
    '/api/nodes/:nodeId/mastery', '/api/nodes/:nodeId/evidence', '/api/nodes/:nodeId/drill-scores',
    '/api/projects/:projectId/mastery', '/api/projects/:projectId/daily-plan', '/api/projects/:projectId/ghost-questions',
    '/api/ai/quizzes/:nodeId', '/api/nodes/:nodeId/mastery-check/draw', '/api/ai/quizzes/:quizId/draw', '/api/projects/:projectId/quizzes',
    '/api/projects/:projectId/study-dashboard', '/api/projects/:id/pace',
    '/api/study-time/nodes/:id', '/api/study-time/projects/:id',
    '/api/item-reports', '/api/item-reports/target', '/api/item-reports/:id',
    '/api/paper/capability', '/api/paper/:feedItemId/solution',
    '/api/nodes/:id/photos', '/api/projects/:id/photo-practice', '/api/projects/:id/photo-practice/round',
    '/api/today/activity', '/api/today/sittings/:evidenceId', '/api/schedule/overview', '/api/settings',
];

/** Rows made here are numbered from this on, so that no number of theirs is one of the computer's. */
export const NUMBERED_FROM = 1_000_000_000;

const patterns = new Map();
/** The `:id` parts of `route`, a registered path, as `path` has them; null when it is another path. */
export function paramsOf(route, path) {
    let p = patterns.get(route);
    if (!p) {
        const names = [];
        const source = route.split('/').map(part => (part[0] === ':' ? (names.push(part.slice(1)), '([^/]+)') : part.replace(/[^\w-]/g, '\\$&'))).join('/');
        patterns.set(route, p = { names, at: new RegExp(`^${source}/?$`) });
    }
    const found = p.at.exec(path);
    return found && Object.fromEntries(p.names.map((name, i) => [name, decodeURIComponent(found[i + 1])]));
}

/** Is `path` a read that could be answered here? */
export const isRead = (path) => READS.some(route => paramsOf(route, path) !== null);
