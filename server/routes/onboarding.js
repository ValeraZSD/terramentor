// /api/onboarding: the first-run checklist.
import { errorBody } from '../clientError.js';
import db, { NOT_REPORTED } from '../database.js';
import { getSetting } from '../settingsStore.js';
import { WORK_LEAF } from '../today.js';
import { routeTable } from './routeTable.js';

const app = routeTable('onboarding');

// ONBOARDING
//
// A new install needs something that says what the feed, the gate and the vault
// are for. This is deliberately NOT a tour — no coach marks, no "next" buttons over a UI
// nobody asked to be walked through. It is a checklist of the five things that
// make the loop work, each one satisfied by DOING it, computed from real data.
// Uploading your own material is not one of them: many learners never do, and
// the card retires only when every step is done.
// So it disappears by being used, and it cannot claim you did something you
// didn't. The copy lives on the client; the server only answers "done or not".
// Asked again after every saved answer while the checklist shows: each
// statement is prepared once, and each step stops at its first row instead of
// counting a whole table.
const stmts = {};
const count = (sql) => (stmts[sql] ??= db.prepare(sql)).get()?.c ?? 0;
const any = (sql) => count(`SELECT EXISTS(${sql}) c`) > 0;

app.get('/api/onboarding', (req, res) => {
    try {

        // "A project of your own": a new library starts empty, so the only
        // project anyone has is one they made.
        const ownProjects = count('SELECT COUNT(*) c FROM live_projects projects');

        res.json({
            dismissed: getSetting('onboarding_dismissed', 'false') === 'true',
            steps: {
                project: ownProjects > 0,
                schedule: any('SELECT 1 FROM live_projects projects WHERE start_date IS NOT NULL AND deadline IS NOT NULL'),
                // Read in ANY scope: the home stream and a course's Study page
                // are one stream. Never from `feed_items` alone, which is a
                // cache (a finished topic's rows go at startup, and a topic's
                // Overview read as a card has none), so the kept stamp first;
                // the rows still answer for a read written by an older build
                // since this one's last start (a downgrade and back).
                // Not the study clock's reading time: a lesson merely left on
                // screen in an idle tab logs it, which is not reading one.
                lesson: getSetting('first_lesson_read_at', '') !== ''
                    || any(`SELECT 1 FROM feed_items WHERE kind = 'lesson' AND consumed_at IS NOT NULL AND ${NOT_REPORTED()}`),
                answer: any('SELECT 1 FROM mastery_evidence'),
                // "Complete a topic": a topic completed, by passing its check
                // or by marking it done. Not a check merely taken: one failed
                // left the step ticked beside a topic still open.
                // A topic: a work leaf (`WORK_LEAF`), never a section or a note.
                prove: any(`SELECT 1 FROM live_nodes n WHERE n.status = 'completed' AND ${WORK_LEAF}`),
            },
        });
    } catch (err) {
        // An error, never "dismissed": the card asks again after each saved
        // answer, and that answer would hide it for the visit. The card shows
        // nothing for a first read that fails, so the feed is never blocked.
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
