// What the phone answers: the server's own study routes, and which of them.
// Loaded after the database is open (engine.js): these modules prepare their
// statements as they load.
import { LATE_ANSWERS } from '../../../server/answerTime.js';
import db from '../../../server/database.js';
import * as decks from '../../../server/routes/decks.js';
import * as feed from '../../../server/routes/feed.js';
import * as flashcards from '../../../server/routes/flashcards.js';
import * as itemReports from '../../../server/routes/itemReports.js';
import * as mastery from '../../../server/routes/mastery.js';
import * as nodes from '../../../server/routes/nodes.js';
import * as paper from '../../../server/routes/paper.js';
import * as photos from '../../../server/routes/photos.js';
import * as projects from '../../../server/routes/projects.js';
import * as quizzes from '../../../server/routes/quizzes.js';
import * as schedule from '../../../server/routes/schedule.js';
import * as studyDashboard from '../../../server/routes/studyDashboard.js';
import * as studyTime from '../../../server/routes/studyTime.js';
import * as today from '../../../server/routes/today.js';

const files = [projects, nodes, feed, flashcards, decks, mastery, quizzes, studyDashboard, studyTime, itemReports, paper, photos, schedule, today];

/** The preferences that came along (server/offlineCopy.js). The computer's own reader sits beside its writers, sign-in and the network. */
const settings = { method: 'GET', path: '/api/settings', handlers: [(_req, res) => res.json(Object.fromEntries(db.prepare('SELECT key, value FROM settings').raw().all()))] };

/** Every route of those files, in the order they are registered: `{ method, path, handlers }`. */
export const table = [settings, ...files.flatMap(file => Object.values(file)).filter(block => Array.isArray(block?.calls))
    .flatMap(block => block.calls).filter(({ args }) => typeof args[0] === 'string')
    .map(({ method, args: [path, ...handlers] }) => ({ method: method.toUpperCase(), path, handlers }))];

/**
 * The reads the phone answers, as they are registered. Those not here need the
 * computer: they write, ask a model, or read what a download leaves out.
 */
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
    '/api/today/activity', '/api/schedule/overview', '/api/settings',
];

/** May the phone run this request? A read of the list, or an answer that can be sent later. */
export const runsHere = (method, route, path) => (method === 'GET' ? READS.includes(route)
    : LATE_ANSWERS.some(([m, pattern]) => m === method && pattern.test(path.slice('/api'.length))));

const COURSE = 'SELECT 1 FROM projects WHERE id = ? /* with deleted */';
const TOPIC = 'SELECT 1 FROM nodes WHERE id = ? /* with deleted */';
/**
 * Are the course and the topic a request names on this phone? Many routes
 * answer about one they do not know with an empty list, which here would say
 * that the course has nothing in it.
 */
export function isHere(route, { id, projectId, nodeId }) {
    const named = [[COURSE, projectId], [TOPIC, nodeId]];
    if (/^\/api\/projects\/:id/.test(route)) named.push([COURSE, id]);
    if (/\/nodes\/:id/.test(route)) named.push([TOPIC, id]);
    return named.every(([sql, number]) => number == null || !!db.prepare(sql).get(Number(number)));
}
