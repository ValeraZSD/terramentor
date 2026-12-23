// /api/breaks: the learner's days off, and the reviews shared out after days
// away (server/daysOff.js, server/catchUp.js). Every write answers with the
// whole view, so a screen never shows a plan the server does not have.
import { breaksView, previewDaysOff } from '../breaks.js';
import { moreToday, spreadPreview, spreadReviews } from '../catchUp.js';
import { apiError, errorBody, keyed, KeyedError } from '../clientError.js';
import { addDaysOff, endDaysOff, removeDaysOff, studyOnDayOff } from '../daysOff.js';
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

app.post('/api/breaks', (req, res) => answer(res, () => {
    addDaysOff(req.body?.first, req.body?.last, studyToday());
    return breaksView();
}));

const spread = (daysOf, make) => (req, res) => {
    const days = daysOf(req);
    if (!Number.isInteger(days) || days < 1 || days > HORIZON) return res.status(400).json(apiError(`days must be a whole number from 1 to ${HORIZON}`));
    answer(res, () => make(days));
};
app.get('/api/breaks/spread', spread(req => Number(req.query.days), spreadPreview));
app.post('/api/breaks/spread', spread(req => req.body?.days, (days) => { spreadReviews(days); return breaksView(); }));

app.post('/api/breaks/more', (_req, res) => answer(res, () => { moreToday(); return breaksView(); }));

const change = (write) => (req, res) => {
    answer(res, () => {
        if (write(Number(req.params.id), studyToday(), { whole: req.query.whole === '1' })) return breaksView();
        res.status(404);
        return keyed('These days off are no longer in your plan.');
    });
};
app.delete('/api/breaks/:id', change(removeDaysOff));
app.post('/api/breaks/:id/end', change(endDaysOff));
app.post('/api/breaks/:id/study', change(studyOnDayOff));

export const routes = app.takeRoutes();
