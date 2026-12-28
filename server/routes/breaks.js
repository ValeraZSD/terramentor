// /api/breaks: the learner's days off, and the reviews shared out after days
// away (server/daysOff.js, server/catchUp.js). Every write answers with the
// whole view, so a screen never shows a plan the server does not have.
import { breaksView, previewDaysOff } from '../breaks.js';
import { moreToday, restorePlan, spreadPreview, spreadReviews } from '../catchUp.js';
import { apiError, errorBody, keyed, KeyedError } from '../clientError.js';
import { addDaysOff, backToday, removeDaysOff, removeEach, studyOnDayOff } from '../daysOff.js';
import { HORIZON } from '../daysOffModel.js';
import { studyToday } from '../studyDay.js';
import { routeTable } from './routeTable.js';

const app = routeTable('breaks');

const answer = (res, make) => {
    try {
        res.json(make());
    } catch (err) {
        const status = err instanceof KeyedError ? 400 : 500;
        if (status === 500) console.error('[Breaks]', err);
        res.status(status).json(errorBody(err, status));
    }
};

app.get('/api/breaks', (_req, res) => answer(res, () => breaksView()));

app.get('/api/breaks/preview', (req, res) => answer(res, () => previewDaysOff(req.query.first, req.query.last, {
    without: String(req.query.without ?? '').split(',').filter(Boolean).map(Number),
})));

// One edit of the plan, one write: the ids in `without` come out as the new dates go in.
app.post('/api/breaks', (req, res) => answer(res, () => {
    const { first, last } = req.body ?? {};
    const without = Array.isArray(req.body?.without) ? req.body.without : [];
    if (first == null && last == null && without.length) removeEach(without, studyToday());
    else addDaysOff(first, last, studyToday(), { without });
    return breaksView();
}));

const spread = (daysOf, make) => (req, res) => {
    const days = daysOf(req);
    if (!Number.isInteger(days) || days < 1 || days > HORIZON) return res.status(400).json(apiError(`days must be a whole number from 1 to ${HORIZON}`));
    answer(res, () => make(days));
};
app.get('/api/breaks/spread', spread(req => Number(req.query.days), spreadPreview));
// The pile was finished, or days off began, since the screen that asks was drawn: it is told so.
const caughtUp = (res, write) => {
    if (write()) return breaksView();
    res.status(409);
    return keyed('Your catch-up plan has changed since then.');
};
app.post('/api/breaks/spread', (req, res) => spread(r => r.body?.days, days => caughtUp(res, () => spreadReviews(days)))(req, res));
app.post('/api/breaks/spread/undo', (req, res) => answer(res, () => caughtUp(res, () => restorePlan(req.body?.from, req.body?.to))));
app.post('/api/breaks/more', (_req, res) => answer(res, () => caughtUp(res, moreToday)));

const change = (write) => (req, res) => {
    answer(res, () => {
        if (write(Number(req.params.id), studyToday(), { whole: req.query.whole === '1' })) return breaksView();
        res.status(404);
        return keyed('These days off are no longer in your plan.');
    });
};
app.delete('/api/breaks/:id', change(removeDaysOff));
app.post('/api/breaks/:id/end', change(backToday));
app.post('/api/breaks/:id/study', change(studyOnDayOff));

export const routes = app.takeRoutes();
