// /api/today: the home page's data, the day's ledger and one sitting from it.
// (The assistant's chat is in routes/chat.js.)
import { buildTodayActivity, buildTodayData } from '../today.js';
import { dueTimes, reviewStart } from '../dueTimes.js';
import { getGateConfig } from '../settingsStore.js';
import { getSittingReview } from '../sittingReview.js';
import { routeTable } from './routeTable.js';
import { errorBody, keyed } from '../clientError.js';

const app = routeTable('today');

app.get('/api/today', (req, res) => {
    try {
        res.json(buildTodayData({ decayDays: getGateConfig().decayDays }));
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// When reviews come due, for a phone's reminder and widget, and what the
// all-courses review screen opens with (server/dueTimes.js).
app.get('/api/due-times', (req, res) => {
    try {
        res.json(dueTimes());
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

app.get('/api/review', (req, res) => {
    try {
        res.json(reviewStart());
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// The ledger behind the feed header's chips: every card answered, question
// graded, lesson read and topic closed today, each with its own timestamp.
// `date` is optional and defaults to the learner's today (server/studyDay.js).
// Years 1000–9998 only: Date.UTC moves years below 100 into the 1900s, and the
// day after 31 Dec 9999 has no four-digit year to name it.
const LEDGER_DATE = /^(\d{4})-\d{2}-\d{2}$/;
app.get('/api/today/activity', (req, res) => {
    try {
        const m = typeof req.query.date === 'string' ? LEDGER_DATE.exec(req.query.date) : null;
        const date = m && Number(m[1]) >= 1000 && Number(m[1]) <= 9998 ? req.query.date : undefined;
        res.json(buildTodayActivity(date));
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// One row of that ledger, opened: the questions a check or a quiz asked, the
// learner's answers, which were right (server/sittingReview.js).
app.get('/api/today/sittings/:evidenceId', (req, res) => {
    const evidenceId = Number(req.params.evidenceId);
    if (!Number.isInteger(evidenceId)) return res.status(400).json(keyed('Invalid sitting id'));
    const review = getSittingReview(evidenceId);
    if (!review) return res.status(404).json(keyed('No review was kept for this sitting'));
    res.json(review);
});

export const todayRoutes = app.takeRoutes();
