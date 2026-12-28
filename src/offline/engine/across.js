// Where the phone's reply is not the server's. What counts more than the phone
// has is left out: it would be a smaller number in the same words. A date
// judged by the learner's pace over every course is not judged. And what the
// server says about its model is not true here: the engine has none, whatever
// the computer has.

/** In place of "AI is off" and "choose a model": what the stream is made of here. */
const AWAY = 'Without your computer, the feed shows lessons already written, your notes, saved questions and reviews.';
const spoken = (item) => (item.key === 'notice-ai' ? { ...item, message: AWAY, away: true }
    : item.kind === 'revisit' ? { ...item, needsComputer: true } : item);

/** The card about days off is the computer's, and Today would wait for it (`FeedScreen`). */
const without = header => ({ ...header, away: false });
/** On every phone: study time is counted on topics since deleted too, and those stay on the computer. By route, the reply without it. */
export const NEVER_HERE = {
    '/api/feed': reply => ({ ...reply, header: without(reply.header), items: reply.items.map(spoken) }),
    '/api/feed/header': without,
    '/api/study-time': ({ todayMs: _, ...reply }) => reply,
    '/api/today/activity': reply => ({ ...reply, time: null }),
};

/** In place of what says that nothing is left: here that is true of these courses only. */
const NO_MORE = "That's everything for now from the courses on this device. Your other courses are on your computer.";
const ENDS = new Set(['notice-clear', 'notice-today', 'notice-empty']);
/** On a day off, which is one in every course. */
const DAY_OFF = 'Nothing is planned and your reviews wait.';
const ofThese = (item) => (ENDS.has(item.key) ? { ...item, message: item.message === DAY_OFF ? DAY_OFF : NO_MORE, away: true } : item);
/** The stream of every course. With nothing on its first page, the page would say that there is no course to study. */
const homeStream = (items, { exclude }) => (items.length || exclude ? items.map(ofThese) : [{ key: 'notice-clear', kind: 'notice', message: NO_MORE, away: true }]);

const uncounted = ({ topics: _, reviews: __, ...header }) => ({ ...header, stats: null });
/** On a phone that holds only some of the courses the learner studies. Null when nothing would be left. */
export const WITHOUT_EVERY_COURSE = {
    // The feed of one course or topic says so of that one, and is right.
    '/api/feed': (reply, query) => ({ ...reply, header: uncounted(reply.header), items: query.projectId || query.nodeId ? reply.items : homeStream(reply.items, query) }),
    '/api/feed/header': uncounted,
    '/api/feed/consume': ({ stats: _, ...reply }) => reply,
    '/api/today/activity': () => null,
};
/** By the pace the computer also holds courses back, and those are not late. */
const unjudged = header => ({ ...header, deadline: null, catchUp: { active: false, overdueLeaves: 0, projects: [] } });
/** On a phone without every course the learner's pace is read from: those done with and put away are part of it (server/pace.js). */
export const WITHOUT_THE_RECORD = {
    '/api/feed': reply => ({ ...reply, header: unjudged(reply.header) }),
    '/api/feed/header': unjudged,
    '/api/projects/:id/pace': ({ workOverTime: _, ...pace }) => ({ ...pace, verdict: null, learnerPace: null, weekSoFar: null, workSoFar: null }),
    '/api/schedule/overview': reply => ({ ...reply, projects: reply.projects.map(p => ({ ...p, verdict: null })) }),
};
