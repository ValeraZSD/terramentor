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
import { READS } from './reads.js';

const files = [projects, nodes, feed, flashcards, decks, mastery, quizzes, studyDashboard, studyTime, itemReports, paper, photos, schedule, today];

/** The preferences that came along (server/offlineCopy.js). The computer's own reader sits beside its writers, sign-in and the network. */
const settings = { method: 'GET', path: '/api/settings', handlers: [(_req, res) => res.json(Object.fromEntries(db.prepare("SELECT key, value FROM settings WHERE key NOT GLOB 'word_list_pending_*'").raw().all()))] };

/** Every route of those files, in the order they are registered: `{ method, path, handlers }`. */
export const table = [settings, ...files.flatMap(file => Object.values(file)).filter(block => Array.isArray(block?.calls))
    .flatMap(block => block.calls).filter(({ args }) => typeof args[0] === 'string')
    .map(({ method, args: [path, ...handlers] }) => ({ method: method.toUpperCase(), path, handlers }))];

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
