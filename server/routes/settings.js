// /api/settings and /api/activity: the settings rows and the local activity log.
import db from '../database.js';
import { isSecretSettingKey, ownerPresent } from '../auth.js';
import { writeSettingChecked } from '../settingsWriter.js';
import {
    activityStats, clearActivityLog, logActivity, readActivity,
} from '../activityLog.js';
import { activityExport } from '../studySummary.js';
import { knownTimeZone } from '../chatContext.js';
import { offersRemembering } from '../rememberOffers.js';
import { routeTable } from './routeTable.js';
import { errorBody, KeyedError, keyed } from '../clientError.js';

const app = routeTable('settings');

app.get('/api/settings', (req, res) => {
    try {
        // A word list's work left (up to 5,000 words) is the server's own
        // queue; no screen reads it, so it is not read or sent on every load.
        const settings = db.prepare("SELECT * FROM settings WHERE key NOT GLOB 'word_list_pending_*'").all();
        const result = {};
        // Never expose secrets through the generic dump, which anything
        // reaching the app's origin can read. Auth rows are managed via
        // /api/auth/*, the provider key via /api/ai/key (/api/ai/status says
        // only whether one is saved).
        settings.forEach(s => { if (!isSecretSettingKey(s.key)) result[s.key] = s.value; });
        // The switch shows what holds before the learner has touched it.
        result.remember_offers ??= String(offersRemembering());
        res.json(result);
    } catch (err) {
        console.error('[Settings] DB error:', err.message);
        res.status(500).json({ ...keyed('Failed to load settings'), detail: err.message });
    }
});

// Judged and stored by server/settingsWriter.js, the one writer: only what
// server/settingsSchema.js lists as the client's, never a credential, and
// what decides where requests go only from this computer or with the password.
app.put('/api/settings/:key', (req, res) => {
    try {
        writeSettingChecked(req.params.key, req.body?.value, { owner: ownerPresent(req) });
    } catch (e) {
        if (e instanceof KeyedError && e.status) return res.status(e.status).json(errorBody(e, e.status));
        throw e;
    }
    res.json({ success: true });
});

// THE LOCAL ACTIVITY LOG: read, export, clear. Nothing here reaches the
// network; the export is a file the person downloads and decides what to do
// with.

app.get('/api/activity', (req, res) => {
    const { limit, level, area, before } = req.query;
    res.json({
        stats: activityStats(),
        events: readActivity({
            limit: limit ? Number(limit) : 50,
            level: level ? String(level) : null,
            area: area ? String(area) : null,
            before: before ? Number(before) : null,
        }),
    });
});

app.get('/api/activity/export', (req, res) => {
    // Streamed, not built: the cap is 20k rows and this runs on the machine the
    // app is already the heaviest thing on.
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="terramentor-activity-${stamp}.log"`);
    try {
        // The study summary (counts only) first, then the events.
        // The button is a plain link (no X-Time-Zone header), so the page puts
        // its zone in the URL; an unknown name falls back to the stored zone.
        const timeZone = knownTimeZone(typeof req.query.tz === 'string' ? req.query.tz : '') ?? undefined;
        for (const chunk of activityExport({ timeZone })) res.write(chunk);
        res.end();
    } catch (e) {
        // Headers are already out by then, so there is no status left to send;
        // saying so INSIDE the file beats a truncated download that looks whole.
        res.end(`\n# export failed: ${e.message}\n`);
    }
});

app.delete('/api/activity', (req, res) => {
    const ok = clearActivityLog();
    logActivity({ area: 'server', event: 'activity.cleared' });
    res.json({ success: ok });
});

export const routes = app.takeRoutes();
