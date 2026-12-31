// tools/project-forms-gates.mjs — the plan panel, the import zone and the pace line say what is true.
//
// Run:  node tools/project-forms-gates.mjs
//
// WHY. Four things in the forms around a project were wrong, each one visible
// to a learner:
//   - the schedule dialog stays mounted and only set a field when the project HAD
//     a value, so after "Remove schedule" the dialog opened again with the removed
//     dates in it, and one press of Generate made the schedule they had deleted;
//   - an import with two or more warnings glued them into one run-on sentence;
//   - the import zone took a second file while one was importing (two copies),
//     and never cleared its file input, so choosing the same file again after a
//     failed import did nothing;
//   - the course header's pace said one thing in its words and another in its
//     colour; it now shows the verdict alone (the band and one line).
// A date marked "cannot move" is read-only in the panel, has no Remove, and a
// Save sends the mark the box shows; a pace that cannot be read says so.
// The REAL components and the real store are bundled into jsdom; the store's
// writes are spies and the network is a fake `fetch`.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import { useStore } from './src/store';
            import ScheduleModal from './src/components/ScheduleModal';
            import ProjectImportZone from './src/components/ProjectImportZone';
            import PaceIndicator from './src/components/PaceIndicator';
            import AnkiImportModal from './src/components/AnkiImportModal';
            import PaceHistory from './src/components/plan/PaceHistory';
            import WordListModal from './src/components/WordListModal';
            import AddPaperDialog from './src/components/mockExam/AddPaperDialog';
            import PracticeCard from './src/components/feed/PracticeCard';
            import { canReloadNow } from './src/utils/freshness';
            import { MemoryRouter } from 'react-router-dom';
            import { api } from './src/api';
            import { createElement as h, act } from 'react'; import { createRoot } from 'react-dom/client';
            const mount = (el, node) => { const root = createRoot(el); act(() => root.render(node)); return root; };
            window.__gate = { useStore, mount, act, h, ScheduleModal, ProjectImportZone, PaceIndicator, AnkiImportModal, PaceHistory, WordListModal, AddPaperDialog, PracticeCard, MemoryRouter, canReloadNow, api };`,
        resolveDir: root, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.css': 'empty', '.svg': 'dataurl' },
})).outputFiles[0].text;

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };

/** A jsdom page with the bundle loaded; `fetch` answers what `answer(url)` says. */
function page(answer = () => ({ ok: true, status: 200, body: {} })) {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only' });
    const w = dom.window;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.Headers = Headers;
    const fetched = [];
    w.fetch = (url) => {
        fetched.push(String(url));
        const r = answer(String(url));
        if (r instanceof Promise) return r.then(x => ({ ok: x.ok, status: x.status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => x.body, text: async () => JSON.stringify(x.body) }));
        return Promise.resolve({ ok: r.ok, status: r.status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => r.body, text: async () => JSON.stringify(r.body) });
    };
    w.eval(bundle);
    return { w, g: w.__gate, host: w.document.getElementById('root'), fetched };
}

// ---------------------------------------------------------------------------
section('the schedule dialog starts from the project it opens on');
{
    const { w, g, host } = page();
    const dated = { id: 1, name: 'Physics', kind: 'curriculum', start_date: '2026-11-01', deadline: '2027-02-01', study_days: '[2,4]' };
    const undated = { id: 2, name: 'Chemistry', kind: 'curriculum', start_date: null, deadline: null, study_days: null };
    const calls = [];
    g.useStore.setState({
        showScheduleModal: false, scheduleModalProjectId: 1, projects: [dated, undated], tree: [], paceData: null,
        setShowScheduleModal: () => { }, scheduleProject: async (...a) => { calls.push(a); return true; },
    });
    g.mount(host, g.h(g.ScheduleModal));
    const dates = () => [...w.document.querySelectorAll('input[type="date"]')];
    const days = () => [...w.document.querySelectorAll('[data-day-toggle]')].filter(b => b.getAttribute('aria-pressed') === 'true').length;
    const open = async (id, projects) => {
        await g.act(async () => { g.useStore.setState({ showScheduleModal: false }); await settle(); });
        await g.act(async () => { g.useStore.setState({ scheduleModalProjectId: id, ...(projects ? { projects } : {}), showScheduleModal: true }); await settle(); });
    };

    await open(1);
    check('a dated project opens with its deadline and its study days', dates().length === 2 && dates()[1].value === '2027-02-01' && days() === 2,
        `deadline ${dates()[1]?.value}, ${days()} days on`);
    check('...and its start date', dates()[0]?.value === '2026-11-01', `start "${dates()[0]?.value}"`);

    await open(1, [{ ...dated, start_date: null, deadline: null, study_days: null }, undated]);
    check('after the schedule is removed, the dialog opens with an empty deadline', dates()[1]?.value === '', `deadline "${dates()[1]?.value}"`);
    check('...and not the removed start date', !!dates()[0]?.value && dates()[0].value !== '2026-11-01', `start "${dates()[0]?.value}"`);
    check('...and the default study days (Mon-Fri), not the removed ones', days() === 5, `${days()} days on`);

    await open(1, [dated, undated]);
    await open(2);
    check('an unscheduled second project does not show the first one\'s deadline', dates()[1]?.value === '', `deadline "${dates()[1]?.value}"`);
    check('...nor its start date', !!dates()[0]?.value && dates()[0].value !== '2026-11-01', `start "${dates()[0]?.value}"`);

    // A project the store does not hold yet (a refetch in flight): the dialog
    // opens on the defaults, not on the project before it, then fills in.
    await open(1, [dated, undated]);
    await open(3);
    // The plan panel shows nothing until it holds the project, so there is no
    // field that could carry the last project's dates.
    check('a project the store does not hold yet shows no fields, never the last project\'s',
        dates().length === 0 && w.document.querySelectorAll('[data-day-toggle]').length === 0,
        `${dates().length} date fields: ${dates().map(d => d.value).join(', ')}`);
    const maths = { id: 3, name: 'Maths', kind: 'curriculum', start_date: '2026-12-01', deadline: '2027-03-01', study_days: '[6]' };
    await g.act(async () => { g.useStore.setState({ projects: [dated, undated, maths] }); await settle(); });
    check('...and fills in when the project arrives', dates()[1]?.value === '2027-03-01' && dates()[0]?.value === '2026-12-01' && days() === 1,
        `start "${dates()[0]?.value}", deadline "${dates()[1]?.value}", ${days()} days on`);
    w.close();
}

// ---------------------------------------------------------------------------
section('a date marked "cannot move" is read-only in the panel and has no Remove');
{
    const { w, g, host } = page((url) => /\/pace(\?|$)/.test(url)
        ? { ok: false, status: 500, body: { error: 'down' } }
        : { ok: true, status: 200, body: {} });
    const exam = { id: 7, name: 'Physics', kind: 'curriculum', start_date: '2026-11-01', deadline: '2027-02-01', study_days: '[1,2,3,4,5]', deadline_fixed: 1 };
    const calls = [];
    g.useStore.setState({
        showScheduleModal: false, scheduleModalProjectId: 7, projects: [exam], tree: [], paceData: null,
        setShowScheduleModal: () => { }, scheduleProject: async (...a) => { calls.push(a); return true; },
    });
    g.mount(host, g.h(g.ScheduleModal));
    await g.act(async () => { g.useStore.setState({ showScheduleModal: true }); await settle(); });
    const doc = w.document;
    const deadlineField = () => doc.querySelectorAll('input[type="date"]')[1];
    const buttons = () => [...doc.querySelectorAll('button')].map(b => b.textContent.trim());
    const box = () => doc.querySelector('[role="dialog"] [role="checkbox"], [role="dialog"] input[type="checkbox"]');
    check('the locked deadline is read-only', deadlineField()?.readOnly === true, `readOnly ${deadlineField()?.readOnly}`);
    check('...and the footer has no Remove schedule', !buttons().includes('Remove schedule'), buttons().join(' | '));
    check('a pace that cannot be read says so, with a way to try again',
        doc.querySelector('[role="dialog"] [role="alert"]')?.textContent.includes('Could not read your pace.') && buttons().includes('Try again'),
        doc.querySelector('[role="dialog"]')?.textContent.slice(0, 200));
    // Untick, then Save: the write names the lock as off, so the server lets it go.
    await g.act(async () => { box()?.click(); await settle(); });
    check('unticking frees the field', deadlineField()?.readOnly === false, `readOnly ${deadlineField()?.readOnly}`);
    const saveBtn = [...doc.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save');
    await g.act(async () => { saveBtn?.click(); await settle(); });
    check('Save sends the mark the box shows', calls.length === 1 && calls[0][1]?.deadlineFixed === false, JSON.stringify(calls));
    w.close();
}
{
    // Untick, type a new date, tick again, one Save: the typed date goes, locked.
    const { w, g, host } = page((url) => /\/pace(\?|$)/.test(url)
        ? { ok: false, status: 500, body: { error: 'down' } }
        : { ok: true, status: 200, body: {} });
    const exam = { id: 9, name: 'Biology', kind: 'curriculum', start_date: '2026-11-01', deadline: '2027-02-01', study_days: '[1,2,3,4,5]', deadline_fixed: 1 };
    const calls = [];
    g.useStore.setState({
        showScheduleModal: false, scheduleModalProjectId: 9, projects: [exam], tree: [], paceData: null,
        setShowScheduleModal: () => { }, scheduleProject: async (...a) => { calls.push(a); return true; },
    });
    g.mount(host, g.h(g.ScheduleModal));
    await g.act(async () => { g.useStore.setState({ showScheduleModal: true }); await settle(); });
    const doc = w.document;
    const box = () => doc.querySelector('[role="dialog"] [role="checkbox"], [role="dialog"] input[type="checkbox"]');
    const deadlineField = () => doc.querySelectorAll('input[type="date"]')[1];
    await g.act(async () => { box()?.click(); await settle(); });
    await g.act(async () => {
        const set = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
        set.call(deadlineField(), '2027-03-01');
        deadlineField().dispatchEvent(new w.Event('input', { bubbles: true }));
        await settle();
    });
    await g.act(async () => { box()?.click(); await settle(); });
    check('re-ticking keeps the typed date in the field', deadlineField()?.value === '2027-03-01' && deadlineField()?.readOnly === true,
        `${deadlineField()?.value} readOnly ${deadlineField()?.readOnly}`);
    const saveBtn = [...doc.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save');
    await g.act(async () => { saveBtn?.click(); await settle(); });
    check('…and Save sends it with the mark on', calls.length === 1 && calls[0][1]?.deadline === '2027-03-01' && calls[0][1]?.deadlineFixed === true,
        JSON.stringify(calls));
    w.close();
}
{
    // Untick and tick again with nothing typed, then the saved date moves on
    // another device: the locked field follows the saved date, not the one the
    // panel opened with.
    const { w, g, host } = page((url) => /\/pace(\?|$)/.test(url)
        ? { ok: false, status: 500, body: { error: 'down' } }
        : { ok: true, status: 200, body: {} });
    const exam = { id: 10, name: 'History', kind: 'curriculum', start_date: '2026-11-01', deadline: '2027-02-01', study_days: '[1,2,3,4,5]', deadline_fixed: 1 };
    g.useStore.setState({
        showScheduleModal: false, scheduleModalProjectId: 10, projects: [exam], tree: [], paceData: null,
        setShowScheduleModal: () => { }, scheduleProject: async () => true,
    });
    g.mount(host, g.h(g.ScheduleModal));
    await g.act(async () => { g.useStore.setState({ showScheduleModal: true }); await settle(); });
    const doc = w.document;
    const box = () => doc.querySelector('[role="dialog"] [role="checkbox"], [role="dialog"] input[type="checkbox"]');
    const deadlineField = () => doc.querySelectorAll('input[type="date"]')[1];
    await g.act(async () => { box()?.click(); await settle(); });
    await g.act(async () => { box()?.click(); await settle(); });
    await g.act(async () => { g.useStore.setState({ projects: [{ ...exam, deadline: '2027-04-01' }] }); await settle(); });
    check('untick, tick again, nothing typed: the locked field follows a saved date that moved',
        deadlineField()?.value === '2027-04-01' && deadlineField()?.readOnly === true,
        `${deadlineField()?.value} readOnly ${deadlineField()?.readOnly}`);
    w.close();
}
{
    // The mark untouched, a study day changed, and the date locked meanwhile
    // (another device): Save must not send the stale "not locked" it opened with.
    const { w, g, host } = page((url) => /\/pace(\?|$)/.test(url)
        ? { ok: false, status: 500, body: { error: 'down' } }
        : { ok: true, status: 200, body: {} });
    const course = { id: 8, name: 'Chemistry', kind: 'curriculum', start_date: '2026-11-01', deadline: '2027-02-01', study_days: '[1,2,3,4,5]', deadline_fixed: 0 };
    const calls = [];
    g.useStore.setState({
        showScheduleModal: false, scheduleModalProjectId: 8, projects: [course], tree: [], paceData: null,
        setShowScheduleModal: () => { }, scheduleProject: async (...a) => { calls.push(a); return true; },
    });
    g.mount(host, g.h(g.ScheduleModal));
    await g.act(async () => { g.useStore.setState({ showScheduleModal: true }); await settle(); });
    const doc = w.document;
    await g.act(async () => { doc.querySelectorAll('[data-day-toggle]')[5]?.click(); await settle(); });
    await g.act(async () => { g.useStore.setState({ projects: [{ ...course, deadline_fixed: 1 }] }); await settle(); });
    const saveBtn = [...doc.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save');
    await g.act(async () => { saveBtn?.click(); await settle(); });
    check('a save that never touched the mark does not name it, so a lock set meanwhile stays',
        calls.length === 1 && !('deadlineFixed' in calls[0][1]) && calls[0][1].deadline === '2027-02-01', JSON.stringify(calls));
    w.close();
}

// The panel is the one place a course's dates change, so it carries what the
// card's old date fields did: the alert waits for a whole year, and Remove
// schedule confirms, writes and closes.
section('the plan panel: a year typed digit by digit, and Remove schedule');
{
    const { w, g, host } = page((url) => /\/pace(\?|$)/.test(url)
        ? { ok: false, status: 500, body: { error: 'down' } }
        : { ok: true, status: 200, body: {} });
    const course = { id: 11, name: 'Geology', kind: 'curriculum', start_date: '2026-11-01', deadline: '2027-02-01', study_days: '[1,2,3,4,5]', deadline_fixed: 0 };
    const removed = [], closes = [], asked = [];
    g.useStore.setState({
        showScheduleModal: false, scheduleModalProjectId: 11, projects: [course], tree: [], paceData: null,
        setShowScheduleModal: (v) => { closes.push(v); g.useStore.setState({ showScheduleModal: v }); },
        scheduleProject: async () => true,
        showConfirm: async (opts) => { asked.push(opts); return true; },
        removeSchedule: async (...a) => { removed.push(a); return true; },
    });
    g.mount(host, g.h(g.ScheduleModal));
    await g.act(async () => { g.useStore.setState({ showScheduleModal: true }); await settle(); });
    const doc = w.document;
    const deadlineField = () => doc.querySelectorAll('input[type="date"]')[1];
    const alertSaid = () => [...doc.querySelectorAll('[role="dialog"] [role="alert"]')].some(a => /before the start/.test(a.textContent));
    const type = async (value) => {
        await g.act(async () => {
            const set = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
            set.call(deadlineField(), value);
            deadlineField().dispatchEvent(new w.Event('input', { bubbles: true }));
            await settle();
        });
    };
    const partial = [];
    for (const year of ['0002', '0020', '0202']) { await type(`${year}-02-01`); partial.push(alertSaid()); }
    check('a year typed digit by digit raises no alert on each digit', partial.every(x => !x), partial.join(' '));
    check('…while the field is marked wrong all along', deadlineField()?.getAttribute('aria-invalid') === 'true');
    await type('2026-02-01');
    check('a whole year before the start says so', alertSaid());
    await type('2027-02-01');
    const remove = [...doc.querySelectorAll('button')].find(b => b.textContent.trim() === 'Remove schedule');
    check('a course with dates offers Remove schedule', !!remove);
    await g.act(async () => { remove?.click(); await settle(); });
    check('Remove schedule asks first', asked.length === 1 && asked[0].confirmLabel === 'Remove schedule', JSON.stringify(asked));
    check('…then removes that course\'s schedule', removed.length === 1 && removed[0][0] === 11, JSON.stringify(removed));
    check('…and closes the panel', closes.at(-1) === false, JSON.stringify(closes));
    w.close();
}
{
    // A course with no topics and no cards yet: the scheduler refuses it
    // ("Add topics first"), so its dates go as a plain course write.
    const { w, g, host } = page((url) => /\/pace(\?|$)/.test(url)
        ? { ok: false, status: 500, body: { error: 'down' } }
        : { ok: true, status: 200, body: {} });
    const empty = { id: 12, name: 'Astronomy', kind: 'curriculum', start_date: null, deadline: null, study_days: '[1,2,3,4,5]', deadline_fixed: 0, topic_count: 0, card_count: 0 };
    const scheduled = [], written = [];
    g.useStore.setState({
        showScheduleModal: false, scheduleModalProjectId: 12, projects: [empty], tree: [], paceData: null,
        setShowScheduleModal: () => { },
        scheduleProject: async (...a) => { scheduled.push(a); return true; },
        updateProject: async (...a) => { written.push(a); return true; },
    });
    g.mount(host, g.h(g.ScheduleModal));
    await g.act(async () => { g.useStore.setState({ showScheduleModal: true }); await settle(); });
    const doc = w.document;
    await g.act(async () => {
        const set = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
        const [from, to] = doc.querySelectorAll('input[type="date"]');
        set.call(from, '2027-01-04'); from.dispatchEvent(new w.Event('input', { bubbles: true }));
        set.call(to, '2027-06-01'); to.dispatchEvent(new w.Event('input', { bubbles: true }));
        await settle();
    });
    const saveBtn = [...doc.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save');
    await g.act(async () => { saveBtn?.click(); await settle(); });
    check('a course with nothing to lay out yet still saves its dates, as a plain write',
        scheduled.length === 0 && written.length === 1 && written[0][0] === 12
            && written[0][1].start_date === '2027-01-04' && written[0][1].deadline === '2027-06-01' && written[0][1].study_days === '[1,2,3,4,5]',
        JSON.stringify({ scheduled, written }));
    w.close();
}

// ---------------------------------------------------------------------------
section('an import with several warnings keeps them apart');
const asFile = (name) => new File(['{"project":{"name":"Course"},"nodes":[]}'], name, { type: 'application/json' });
/** A mounted zone whose server accepts a course; `hold` keeps the import pending. */
function zone({ hold = false, fail = false } = {}) {
    let finish;
    const imports = () => p.fetched.filter(u => /\/import$/.test(u)).length;
    const p = page((url) => {
        if (/course-updates/.test(url)) return { ok: false, status: 404, body: { error: 'not a course update' } };
        if (/\/import$/.test(url)) {
            if (fail) return { ok: false, status: 400, body: { error: 'refused' } };
            const done = { ok: true, status: 200, body: { id: 9, name: 'Course', warnings: ['First note.', 'Second note.'] } };
            return hold ? new Promise(r => { finish = () => r(done); }) : done;
        }
        return { ok: true, status: 200, body: {} };
    });
    const toasts = [], opened = [];
    p.g.useStore.setState({
        addToast: (...a) => toasts.push(a), loadProjects: async () => { }, openProject: (id) => opened.push(id),
    });
    p.g.mount(p.host, p.g.h(p.g.ProjectImportZone, { onDone: () => { } }));
    const el = p.w.document.querySelector('[role="button"]');
    const input = p.w.document.querySelector('input[type="file"]');
    let clicks = 0;
    input.click = () => { clicks++; };
    const assigned = [];
    Object.defineProperty(input, 'value', { configurable: true, get: () => '', set: (v) => { assigned.push(v); } });
    const drop = async (file) => {
        const ev = new p.w.Event('drop', { bubbles: true, cancelable: true });
        Object.defineProperty(ev, 'dataTransfer', { value: { files: [file] } });
        await p.g.act(async () => { el.dispatchEvent(ev); await settle(); });
    };
    const pick = async (file) => {
        Object.defineProperty(input, 'files', { configurable: true, value: [file] });
        await p.g.act(async () => { input.dispatchEvent(new p.w.Event('change', { bubbles: true })); await settle(); });
    };
    const click = async () => { await p.g.act(async () => { el.click(); await settle(); }); };
    return { p, toasts, opened, imports, drop, pick, click, assigned, clicks: () => clicks, finish: async () => { await p.g.act(async () => { finish(); await settle(); }); } };
}
{
    const z = zone();
    await z.drop(asFile('course.json'));
    const t = z.toasts.find(a => a[0] === 'info');
    check('two warnings reach the toast on separate lines', t?.[2] === 'First note.\nSecond note.', JSON.stringify(t?.[2]));
    z.p.w.close();
}

section('the import zone takes one file at a time');
{
    const z = zone({ hold: true });
    await z.drop(asFile('one.json'));
    await z.drop(asFile('two.json'));
    check('a second drop while one imports starts no second import', z.imports() === 1, `${z.imports()} imports`);
    await z.pick(asFile('three.json'));
    check('...nor does a second pick', z.imports() === 1, `${z.imports()} imports`);
    await z.click();
    check('...and a click does not open the file picker again', z.clicks() === 0, `${z.clicks()} picker opens`);
    await z.finish();
    await z.click();
    check('once it is done, a click opens the picker again', z.clicks() === 1, `${z.clicks()} picker opens`);
    z.p.w.close();
}

section('choosing the same file again after a failed import works');
{
    const z = zone({ fail: true });
    await z.pick(asFile('broken.json'));
    check('the import failed and said so', z.toasts.some(a => a[0] === 'error'), JSON.stringify(z.toasts));
    check('the file input was emptied, so the same file fires `change` next time', z.assigned.includes(''), JSON.stringify(z.assigned));
    z.p.w.close();
}

// ---------------------------------------------------------------------------
section('the course header names the verdict, never the plan\'s day count');
{
    // The header once counted days against the plan, and a drift under half a
    // day read "On plan" in amber. It now shows the verdict on the learner's
    // own pace; the old plan fields are still in the payload and must not leak.
    const { w, g, host } = page();
    const verdict = {
        unit: 'topics', band: 'under_pace', early: false, open: 3, deadline: '2026-11-08', daysLeft: 7,
        needed: 3, recent: 1, best: 4, bestStretch: null, fits: null, weeksOfData: 8, quietWeeks: 0,
        ranges: { recent: null, best: null }, owner: 'learner', fixed: false, offers: [],
    };
    g.useStore.setState({
        paceData: {
            hasSchedule: true, paceStatus: 'falling_behind', expectedProgress: 40, actualProgress: 34,
            startDate: '2026-11-01', deadline: '2026-11-08', drift: 6, totalDays: 7, verdict,
        },
    });
    g.mount(host, g.h(g.PaceIndicator, { full: true }));
    const text = host.textContent;
    check('the header shows the verdict and its reason', /Behind schedule/.test(text) && /Topics needed a week: 3\./.test(text), text);
    check('...and no day count or "On plan"', !/On plan|days? (behind|ahead)|\d+d (behind|ahead)/.test(text), text);
    // Still "has a schedule" and the old fields: only the verdict says no date.
    await g.act(async () => { g.useStore.setState({ paceData: { ...g.useStore.getState().paceData, verdict: { ...verdict, band: 'no_date' } } }); await settle(); });
    check('a course with no date shows nothing there', host.textContent === '', host.textContent);
    w.close();
}

// ---------------------------------------------------------------------------
// The server answers 404 for a project that is not there (deleted in another
// window, or a first press whose reply was lost). The list must still be read
// again, or the card of a course that no longer exists stays on the page.
section('a delete of a project already gone still refreshes the list');
{
    const { w, g, fetched } = page((url) => /\/api\/projects\/7$/.test(url)
        ? { ok: false, status: 404, body: { error: 'Course not found' } }
        : /\/api\/projects(\?|$)/.test(url) ? { ok: true, status: 200, body: [] } : { ok: true, status: 200, body: {} });
    g.useStore.setState({ projects: [{ id: 7, name: 'Gone already', kind: 'curriculum' }], toasts: [] });
    await g.useStore.getState().deleteProject(7);
    await settle();
    check('the list is asked for again after the 404', fetched.some(u => /\/api\/projects(\?|$)/.test(u)), fetched.join(', '));
    check('…and the gone course is no longer listed', !g.useStore.getState().projects.some(p => p.id === 7),
        JSON.stringify(g.useStore.getState().projects));
    w.close();
}

section('a delete that fails while the server is down shows one error toast');
{
    const { w, g } = page(() => ({ ok: false, status: 503, body: { error: 'Service unavailable' } }));
    g.useStore.setState({ projects: [{ id: 7, name: 'Still here', kind: 'curriculum' }], toasts: [] });
    await g.useStore.getState().deleteProject(7);
    await settle();
    const errors = g.useStore.getState().toasts.filter(t => t.type === 'error');
    check('one error toast, the delete\'s own (the list re-read stays quiet)',
        errors.length === 1 && /delete/i.test(errors[0]?.message || errors[0]?.title || ''), JSON.stringify(errors));
    w.close();
}

section('undoing an Anki import whose course is already gone closes the importer');
{
    const { w, g, host, fetched } = page((url) => /\/api\/import\/anki\/commit$/.test(url)
        ? { ok: true, status: 200, body: { projectId: 9, name: 'Fixture deck', imported: 1, skipped: 0, skipReasons: {}, decks: 1 } }
        : /\/api\/projects\/9$/.test(url) ? { ok: false, status: 404, body: { error: 'Course not found' } }
            : /\/api\/projects(\?|$)/.test(url) ? { ok: true, status: 200, body: [] } : { ok: true, status: 200, body: {} });
    // The upload is XHR (progress events); the rest is fetch.
    g.api.inspectAnkiDeck = async () => ({
        stagingId: 'staged-1', suggestedName: 'Fixture deck', warnings: [],
        stats: { notes: 1, cards: 1, skipped: 0, withImages: 0, withSounds: 0, decks: [{ name: 'Fixture deck', count: 1 }], noteTypes: [], skipReasons: {} },
        samples: [{ front: 'de hond', back: 'the dog', deck: 'Fixture deck', cloze: false, noteType: 'Basic', media: { front: [], back: [] } }],
    });
    g.useStore.setState({ projects: [{ id: 1, name: 'Blue one', color: '#3b82f6' }], toasts: [], ankiImportFile: new w.File(['x'], 'deck.apkg') });
    let closed = 0;
    // The look for the deck's name comes after Import was pressed.
    let suggest, about;
    const sent = [], put = [], commit = g.api.commitAnkiImport;
    g.api.courseLook = (name) => { about = name; return new Promise(r => { suggest = r; }); };
    g.api.commitAnkiImport = (body) => { sent.push(body); return commit(body); };
    g.api.updateProject = async (id, look) => { put.push([id, look]); return {}; };
    g.mount(host, g.h(g.AnkiImportModal, { open: true, onClose: () => { closed++; } }));
    await g.act(async () => { await settle(); });
    const button = (re) => [...w.document.querySelectorAll('button')].find(b => re.test(b.textContent || ''));
    await g.act(async () => { button(/^Import/)?.click(); await settle(); });
    check('a deck is imported with a book, in a colour the library does not wear', sent[0]?.icon === 'book' && /^#/.test(sent[0].color) && !/^#3b82f6$/i.test(sent[0].color), JSON.stringify(sent));
    await g.act(async () => { suggest?.({ look: { icon: 'languages', color: '#ec4899' } }); await settle(); });
    check('…and wears the look its name was given once that comes', about === 'Fixture deck' && JSON.stringify(put) === JSON.stringify([[9, { icon: 'languages', color: '#ec4899' }]]), JSON.stringify([about, put]));
    const undo = button(/^Undo$/);
    check('the import reaches its done screen with an Undo button', !!undo, [...w.document.querySelectorAll('button')].map(b => b.textContent).join(' | '));
    const before = fetched.length;
    await g.act(async () => { undo?.click(); await settle(); });
    check('Undo meeting a 404 closes the importer (the course is gone either way)', closed === 1,
        `closed ${closed}; on screen: ${w.document.querySelector('[role="alert"]')?.textContent ?? host.textContent.slice(0, 200)}`);
    check('…and reads the project list again', fetched.slice(before).some(u => /\/api\/projects(\?|$)/.test(u)), fetched.slice(before).join(', '));
    w.close();
}

// ---------------------------------------------------------------------------
section('the page does not load itself again under a form that holds a chosen file or work');
{
    // Back from the camera or the file picker the page may hear of a newer build.
    // A reload then would throw away what was just chosen (`holdReload`).
    const { w, g, host } = page((url) => ({ ok: true, status: 200, body: /paper\/capability/.test(url) ? { vision: true }
        : /paper\/solution/.test(url) ? { referenceSolution: 'x = 2' } : /languages/.test(url) ? [] : {} }));
    const button = (re) => [...w.document.querySelectorAll('button')].find(b => re.test(b.textContent || ''));
    /** What `canReloadNow` says before, with the work in the form, and once the form is gone. */
    const held = async (node, fill) => {
        const said = [g.canReloadNow()];
        const root = g.mount(host, g.h(g.MemoryRouter, null, node));
        await g.act(async () => { await settle(); });
        await g.act(async () => { await fill?.(); await settle(); });
        w.document.activeElement?.blur();
        said.push(g.canReloadNow());
        await g.act(async () => { root.unmount(); await settle(); });
        said.push(g.canReloadNow());
        return said.join(' ');
    };
    const want = 'true false true';
    g.api.inspectAnkiDeck = async () => ({
        stagingId: 'staged-2', suggestedName: 'Fixture deck', warnings: [],
        stats: { notes: 1, cards: 1, skipped: 0, withImages: 0, withSounds: 0, decks: [{ name: 'Fixture deck', count: 1 }], noteTypes: [], skipReasons: {} },
        samples: [],
    });
    g.useStore.setState({ projects: [], toasts: [], ankiImportFile: new w.File(['x'], 'deck.apkg') });
    let got = await held(g.h(g.AnkiImportModal, { open: true, onClose() { } }));
    check('an Anki deck that was read', got === want, got);

    g.useStore.setState({ wordListOpen: true });
    got = await held(g.h(g.WordListModal), async () => {
        const box = w.document.querySelector('textarea');
        Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value').set.call(box, 'hond;dog');
        box.dispatchEvent(new w.Event('input', { bubbles: true }));
    });
    check('a word list', got === want, got);

    got = await held(g.h(g.AddPaperDialog, { projectId: 1, topics: [], documents: [], onClose() { }, onAdded() { } }), async () => {
        const box = w.document.querySelector('[role="dialog"] input:not([type="file"])');
        Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(box, 'Exam 2025');
        box.dispatchEvent(new w.Event('input', { bubbles: true }));
    });
    check('an exam paper', got === want, got);

    const card = { type: 'practice', key: 'p1', feedItemId: 1, mode: 'text', title: 'Solve', prompt: 'Solve for x.', rubric: [{ id: 'a', text: 'Isolates x', weight: 1 }], projectId: 1, nodeId: 1, nodeTitle: 'Algebra' };
    got = await held(g.h(g.PracticeCard, { card, done: false, onDone() { } }), () => { button(/solution|mark/i)?.click(); });
    check('an exercise on paper being marked', got === want, got);
    w.createImageBitmap = () => new Promise(() => { });
    got = await held(g.h(g.PracticeCard, { card: { ...card, key: 'p2' }, done: false, onDone() { } }), () => {
        const input = w.document.querySelector('input[type="file"]');
        Object.defineProperty(input, 'files', { value: [new w.File(['x'], 'work.jpg', { type: 'image/jpeg' })] });
        input.dispatchEvent(new w.Event('change', { bubbles: true }));
    });
    check('a photo of the work that is still being read', got === want, got);
    w.close();
}

// ---------------------------------------------------------------------------
section('the pace chart keeps working when its series gets shorter under a picked day');
{
    // The last day of a 10-day series is picked from the keyboard; a save that
    // moved the start then hands the chart 5 days. The picked day is no longer
    // on the chart: it must not be read from the shorter series.
    const { w, g, host } = page();
    const today = '2026-12-02';
    const days = (n) => Array.from({ length: n }, (_, i) => ({
        day: new Date(Date.parse(`${today}T00:00:00Z`) - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10), done: i,
    }));
    const props = (n) => ({ chart: { points: days(n), ahead: null }, facts: { startDay: -(n - 1), endDay: 100, dateDay: 90 }, unit: 'topics', total: 20, today, deadline: '2027-03-01' });
    const errors = [];
    let root;
    try { root = g.mount(host, g.h(g.PaceHistory, props(10))); } catch (e) { errors.push(String(e)); }
    const slider = () => w.document.querySelector('[role="slider"]');
    await g.act(async () => { slider()?.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'End', bubbles: true })); await settle(); });
    check('End picks the last of the 10 days', slider()?.getAttribute('aria-valuenow') === '9', `valuenow ${slider()?.getAttribute('aria-valuenow')}`);
    try { await g.act(async () => { root?.render(g.h(g.PaceHistory, props(5))); await settle(); }); } catch (e) { errors.push(String(e)); }
    check('…and a 5-day series after it renders, reading today, not the gone day 9',
        errors.length === 0 && slider()?.getAttribute('aria-valuenow') === '4' && /Today/.test(slider()?.getAttribute('aria-valuetext') ?? ''),
        errors.join(' | ') || `valuenow ${slider()?.getAttribute('aria-valuenow')}, text "${slider()?.getAttribute('aria-valuetext')}"`);
    w.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
