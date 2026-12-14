// /api/onboarding: the first-run checklist.
import { errorBody } from '../clientError.js';
import db, { NOT_REPORTED } from '../database.js';
import { getSetting } from '../settingsStore.js';
import { WORK_LEAF } from '../today.js';
import { routeTable } from './routeTable.js';

const app = routeTable('onboarding');

// A checklist of the steps that make the loop work, not a tour. Each is satisfied by
// doing it, computed from real data, so the card disappears by use and cannot claim
// unfinished work. Uploading material is not a step: many learners never do. The copy
// lives on the client; the server answers done or not.
// Asked again after every saved answer while the checklist shows, so each statement is
// prepared once and each step stops at its first row.
const stmts = {};
const count = (sql) => (stmts[sql] ??= db.prepare(sql)).get()?.c ?? 0;
const any = (sql) => count(`SELECT EXISTS(${sql}) c`) > 0;

app.get('/api/onboarding', (req, res) => {
    try {

        // A new library starts empty, so any project is the learner's own.
        const ownProjects = count('SELECT COUNT(*) c FROM live_projects projects');

        res.json({
            dismissed: getSetting('onboarding_dismissed', 'false') === 'true',
            steps: {
                project: ownProjects > 0,
                schedule: any('SELECT 1 FROM live_projects projects WHERE start_date IS NOT NULL AND deadline IS NOT NULL'),
                // Read in any scope (home and course streams are one). The kept
                // stamp comes first: `feed_items` is a cache, so rows alone
                // miss finished topics and Overview cards. Not the study
                // clock's reading time: an idle tab logs it.
                lesson: getSetting('first_lesson_read_at', '') !== ''
                    || any(`SELECT 1 FROM feed_items WHERE kind = 'lesson' AND consumed_at IS NOT NULL AND ${NOT_REPORTED()}`),
                answer: any('SELECT 1 FROM mastery_evidence'),
                // A topic completed, by passing its check or marking it done; a
                // failed check does not count. A topic is a work leaf
                // (`WORK_LEAF`), never a section or note.
                prove: any(`SELECT 1 FROM live_nodes n WHERE n.status = 'completed' AND ${WORK_LEAF}`),
            },
        });
    } catch (err) {
        // An error, never "dismissed": that would hide the card for the visit.
        // A failed first read shows nothing, so the feed is never blocked.
        console.error('[Onboarding] status failed:', err.message);
        res.status(500).json(errorBody(err));
    }
});

app.post('/api/onboarding/dismiss', (req, res) => {
    db.prepare("INSERT INTO settings (key, value) VALUES ('onboarding_dismissed', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(req.body?.dismissed === false ? 'false' : 'true');
    res.json({ success: true });
});

export const routes = app.takeRoutes();
