// The task dock, driven the way a finger drives it.
//
// Three things are asserted here, each of them broken in a way no unit could
// see, because each piece was individually correct.
//
//  1. THE ✕ MUST REMOVE THE CHIP, LOCALLY, NOW. Dismiss used to send the DELETE
//     and wait for the server's next task snapshot to bring back a list without
//     it. On a desktop that is one round trip; on a phone it can be a minute,
//     because the OS drops a backgrounded SSE socket without ever raising an
//     error and the reader only finds out when it times out. So the store
//     removes it first and lets the snapshot confirm, and a snapshot that still
//     carries a dismissed task (they are coalesced over 250ms, so one sent just
//     before the DELETE landed still lists it) must not put the chip back.
//
//     "Now" is not "this instant" any more — the row plays a short exit (the
//     words fade, then it collapses) and is in the DOM for about a third of a
//     second after the press. What must be true on the PRESS frame is
//     that it has stopped being a control: hidden from the accessibility tree,
//     taking no clicks, unpressable a second time. What must be true after the
//     exit is that it is gone and the server has been told — on the dock's own
//     clock, having never waited for an answer. That is what is asserted below;
//     a dismiss that waits for the server fails it just as it always did.
//
//  1b. A FINISHED TASK CLEARS ITSELF, and the countdown lives in the DOCK, not
//     in the row: several tasks are drawn as one row, so a timer inside a row
//     never fires for anything in the closed list. Timed from the server's
//     `finishedAt`, so it is not restarted by a re-sort or by opening the list.
//
//  1c. SEVERAL TASKS ARE ONE ROW, and on a phone the bar is a row OF THE PAGE.
//     Three chips in a floating box over an empty band, with two 28px buttons
//     side by side, was what a phone drew for one finished task; the bar now
//     says one thing, once, and covers nothing.
//
//  2. THE FAILURE DIALOG MUST NOT BE INSIDE THE DOCK. The dock is `fixed` WITH
//     a transform on it, and a transform makes that element the containing
//     block for every fixed descendant — so a dialog rendered in place resolves
//     `inset-0` to the dock's pill rather than to the screen, which is how the
//     reader ended up with the footer buttons on screen and the failure itself
//     off it. The invariant is about the DOM, not about pixels.
//
//  3. EVERY KIND THE SERVER CAN START HAS A NAME. A kind the client does not
//     know still draws a chip — it just draws it as the generic "AI task", so
//     the gap is invisible from either side: the server is right, the dock is
//     right, and the reader is told nothing. `KIND_LABEL` is keyed by the union
//     in `src/types.ts`, so tsc catches a kind added there and never named; but
//     nothing kept that union honest against the SERVER, and `media_describe`,
//     `srs_optimize` and `visual` were unnamed for as long as they existed.
//     So the kinds are read out of the source that creates the tasks, and one
//     chip of each is pushed through the real dock.
//
// No model, no network, no database: `src/api` is stubbed, everything else is
// the real module.
//
// Run:  node tools/dock-harness/run.mjs

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { serverFiles, readServer } from '../lib/serverSource.mjs';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const { JSDOM } = require('jsdom');

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`);
};

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    pretendToBeVisual: true, url: 'http://localhost/',
});
const { window } = dom;
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event',
    'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
    'localStorage', 'sessionStorage']) {
    try { globalThis[k] = window[k]; }
    catch { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.ResizeObserver = globalThis.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
// A wide window with a mouse until `setPhone(true)`: then narrower than 640px and touch.
let onPhone = false;
const mediaWatchers = new Set();
window.matchMedia = q => ({
    media: q,
    get matches() { return /not all and \(min-width: 640px\)/.test(q) ? onPhone : /hover: hover/.test(q) ? !onPhone : false; },
    addEventListener(_t, fn) { mediaWatchers.add(fn); }, removeEventListener(_t, fn) { mediaWatchers.delete(fn); },
    addListener(fn) { mediaWatchers.add(fn); }, removeListener(fn) { mediaWatchers.delete(fn); },
});
globalThis.fetch = async () => { throw new Error('the harness makes no network calls'); };

// --- the stub network --------------------------------------------------------
// Every call the store makes here is recorded; `dismissTask` can be told to
// fail, which is the "it is still running, you may not dismiss it" answer.
const calls = [];
let dismissFails = false;
const firstLessons = new Set();
const noAnswer = new Set(), lateAnswer = new Set();
globalThis.__api = {
    dismissTask: async (id) => {
        calls.push(['dismiss', id]);
        // Answering on a later tick, as a request does: the point of the
        // assertion after this is that the chip goes BEFORE the answer.
        await new Promise(r => setTimeout(r, 5));
        if (dismissFails) throw new Error('Task is still active — cancel it first');
        return { success: true };
    },
    cancelTask: async (id) => { calls.push(['cancel', id]); return { success: true }; },
    // The record resolves an origin's node id to its title the way the
    // assistant's topic chips do; the task itself carries no title.
    resolveNodeLabels: async (ids) => ids.filter(id => id === 42).map(id => ({
        id, title: 'Doppler Effect for Sound and Light', projectId: 7, projectName: 'Physics', status: 'in_progress', projectStatus: 'active', kind: 'topic',
    })),
    // Whether a course's Study opens on a written lesson yet.
    getFirstLesson: async (id) => {
        if (noAnswer.has(id)) throw new Error('no answer');
        if (lateAnswer.has(id)) await new Promise(() => { });
        return { nodeId: 1, written: firstLessons.has(id) };
    },
    // The task feed, held open: the harness pushes snapshots through the real
    // reader instead of a server, and never ends the stream — which is also
    // what a phone's dropped socket looks like from in here.
    streamTaskList: async (onList) => {
        globalThis.__pushTasks = (list) => act(() => onList(list));
        return new Promise(() => { });
    },
};

const task = (over = {}) => ({
    id: 't1', kind: 'atlas', label: 'Naming 60 regions', status: 'done',
    queuePosition: 0, projectColor: '#4F46E5', createdAt: '2026-09-09T21:12:00.000Z',
    progress: { percent: 100, content: 0, thinking: 0, phase: '', message: '' },
    ...over,
});

await require('esbuild').build({
    entryPoints: [join(here, 'entry.tsx')],
    bundle: true, format: 'cjs', platform: 'browser', jsx: 'automatic', loader: { '.css': 'empty' },
    outfile: join(here, 'bundle.cjs'), logLevel: 'warning',
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{
        name: 'api-stub',
        setup(build) {
            // The store's own `./api` — the only thing that would leave the
            // process. Everything else (the store, the dock, i18n) is real.
            // `../api` too: the record's title lookup (hooks/useOriginTitle)
            // reaches it from one directory down, the first-lesson question from two.
            build.onResolve({ filter: /^(\.\.?\/)+api$/ }, () => ({ path: 'api-stub', namespace: 'stub' }));
            build.onLoad({ filter: /^api-stub$/, namespace: 'stub' }, () => ({
                contents: `export const goToSiteSignIn = () => {};
                export const EVIDENCE_CHANGED = 'terramentor:evidence-changed';
                export const setSignedOutHandler = () => {};
                export const withModel = (start) => { start(); };
                export const newAttemptId = () => Math.random().toString(36).slice(2, 14);
                export const api = new Proxy({}, {
                    get: (_t, k) => (globalThis.__api[k] || (async () => { throw new Error('no stub for api.' + String(k)); })),
                });`,
                loader: 'js',
            }));
            // The dock's own dialogs come through `overlays.tsx`, as in the app. What
            // else that file opens is not part of this page.
            build.onResolve({ filter: /^\.\/(AssistantDrawer|MasteryGateModal|PlacementModal|AnkiImportModal|SelectionExplain|feed\/\w+)$/ },
                (a) => (/overlays\.tsx$/.test(a.importer) ? { path: 'other-overlay', namespace: 'stub' } : undefined));
            build.onLoad({ filter: /^other-overlay$/, namespace: 'stub' }, () => ({
                contents: 'export default () => null; export const cardCode = { preload: async () => {} };', loader: 'js',
            }));
        },
    }],
});

require('./bundle.cjs');
const act = globalThis.__act;
const store = globalThis.__store;
const settle = async () => { await act(async () => { await new Promise(r => setTimeout(r, 25)); }); };

globalThis.__mount(window.document.getElementById('root'));

const $$ = (sel) => [...window.document.querySelectorAll(sel)];
// Each task's own row; the row that stands for several is `summary()`.
const chips = () => $$('[data-task-open]').map(b => b.textContent);
const summary = () => $$('[data-task-summary]')[0] ?? null;
const setPhone = (on) => act(() => { onPhone = on; for (const fn of [...mediaWatchers]) fn({ matches: on }); });
// What the reader can still see and press: a chip mid-exit is in the DOM but is
// aria-hidden, so it is not one of these.
const liveChips = () => $$('[data-task-open]')
    .filter(b => !b.closest('[aria-hidden="true"]')).map(b => b.textContent);
const click = (el) => act(() => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
const dismissButton = () => $$('button').find(b => (b.getAttribute('aria-label') || '').startsWith('Dismiss'));
// Long enough for the exit (140ms fade + 200ms collapse) to finish and the
// store call behind it to land.
const afterExit = async () => { await act(async () => { await new Promise(r => setTimeout(r, 450)); }); };

console.log('\n--- the ✕ on a finished task ---------------------------------------');

// Through the real feed reader, not by setting state: the snapshot path is half
// of what is being tested.
store.getState().startAiTaskFeed();
await settle();
globalThis.__pushTasks([task()]);
check('the chip arrives on a snapshot', chips().length, 1);

const x = dismissButton();
check('a finished chip carries a Dismiss button, not Cancel', !!x, true);
await click(x);
// The press frame: it is on its way out and is no longer anything the reader
// can reach — no second press, no announcement, no click through to a task that
// is being cleared.
check('the chip stops being a control the moment it is pressed', liveChips().length, 0);
check('it is still drawn, mid-exit', chips().length, 1);
check('...and takes no more clicks', $$('[aria-hidden="true"] > [style*="pointer-events: none"]').length, 1);
await settle();
// 25ms in: the exit is still playing, and — the thing that matters — the dock
// has not been waiting on the network either way.
check('the server has not been asked yet, and nothing waits on it', calls, []);
await afterExit();
check('the chip is gone when the exit ends', chips().length, 0);
check('...and the server was told', calls, [['dismiss', 't1']]);

// The server coalesces its list over 250ms, so a snapshot already in flight when
// the ✕ was pressed still carries the task. Putting the chip back for a quarter
// of a second reads as the button having failed.
globalThis.__pushTasks([task()]);
check('a snapshot from before the DELETE does not bring it back', chips().length, 0);
// Once the server agrees it is gone, the dock stops filtering it — so an id the
// server reuses (or a task genuinely recreated) is not suppressed forever.
globalThis.__pushTasks([]);
globalThis.__pushTasks([task({ label: 'Naming 12 regions' })]);
check('a task the server lists again after that IS shown', chips().length, 1);
globalThis.__pushTasks([]);

console.log('\n--- when the server refuses ----------------------------------------');
dismissFails = true;
calls.length = 0;
globalThis.__pushTasks([task({ id: 't2', status: 'error', error: 'failed' })]);
check('the chip is on screen', chips().length, 1);
await click(dismissButton());
check('it goes at once, on the reader\'s word', liveChips().length, 0);
await afterExit();
check('...and comes back when the server says no', liveChips().length, 1);
check('the server was asked', calls, [['dismiss', 't2']]);
dismissFails = false;
globalThis.__pushTasks([]);

console.log('\n--- the ✕ on a running task asks first --------------------------------');
// One slip on a small ✕ used to throw away a long job. Now it asks, the safe
// answer has the focus, and only "Stop" reaches the server.
calls.length = 0;
const stopButton = () => $$('button').find(b => (b.getAttribute('aria-label') || '').startsWith('Stop '));
const confirmBox = () => $$('[role=dialog]').find(d => (d.textContent || '').includes('Stop this task?'));
const answer = (label) => click($$('[role=dialog] button').find(b => b.textContent === label));
for (const status of ['running', 'queued']) {
    globalThis.__pushTasks([task({ id: 't9', label: 'Your next lessons', status, progress: { percent: 40, content: 0, thinking: 0, phase: '', message: '' } })]);
    const stop = stopButton();
    check(`a ${status} chip carries a Stop button`, !!stop, true);
    await click(stop);
    await settle();
    check(`pressing it on a ${status} task asks first`, !!confirmBox(), true);
    check('...naming the task', (confirmBox()?.textContent || '').includes('Your next lessons'), true);
    check('...with the focus on the answer that keeps it', window.document.activeElement?.textContent, 'Keep going');
    check('...and nothing has been stopped yet', calls, []);
    await answer('Keep going');
    await settle();
    check('"Keep going" closes the question', !!confirmBox(), false);
    check('...and stops nothing', calls, []);
    check('...and the chip is still there', liveChips().length, 1);
    await click(stopButton());
    await settle();
    await act(() => (window.document.activeElement ?? window.document.body).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await settle();
    check('Escape closes it', !!confirmBox(), false);
    check('...and stops nothing either', calls, []);
    await click(stopButton());
    await settle();
    await answer('Stop');
    await settle();
    check(`"Stop" stops the ${status} task`, calls, [['cancel', 't9']]);
    calls.length = 0;
    globalThis.__pushTasks([]);
}
// The job can finish while the question is open: there is nothing left to
// stop, so the question goes, and the finished task is not marked cancelled.
globalThis.__pushTasks([task({ id: 't11', label: 'Your next lessons', status: 'running' })]);
await click(stopButton());
await settle();
globalThis.__pushTasks([task({ id: 't11', label: 'Your next lessons', status: 'done' })]);
await settle();
check('the question closes when the task ends under it', !!confirmBox(), false);
check('...asks the server nothing', calls, []);
check('...and the finished task is not marked cancelled', store.getState().aiTasks.find(t => t.id === 't11')?.status, 'done');
globalThis.__pushTasks([]);
// The task can leave the list altogether: the chip goes, and so does its question.
globalThis.__pushTasks([task({ id: 't12', label: 'Your next lessons', status: 'running' })]);
await click(stopButton());
await settle();
globalThis.__pushTasks([]);
await settle();
check('the question closes when its task leaves the list', !!confirmBox(), false);
check('...and nothing was stopped', calls, []);
// Another question asked over this one answers this one "no".
globalThis.__pushTasks([task({ id: 't13', label: 'Your next lessons', status: 'running' })]);
await click(stopButton());
await settle();
let other;
await act(async () => { other = store.getState().showConfirm({ title: 'Something else?', message: 'x', confirmLabel: 'Yes', cancelLabel: 'No' }); });
await settle();
check('a second question replaces this one', [!!confirmBox(), $$('[role=dialog]').some(d => d.textContent.includes('Something else?'))], [false, true]);
await answer('Yes');
await settle();
check('...and its "yes" stops nothing here', calls, []);
check('...which got its own answer', await Promise.race([other, Promise.resolve('pending')]), true);
{
    // In the store itself: the replaced caller hears "no" instead of waiting forever.
    let first, second;
    await act(async () => { first = store.getState().showConfirm({ title: 'A?', message: 'a' }); });
    await act(async () => { second = store.getState().showConfirm({ title: 'B?', message: 'b' }); });
    check('a question asked over another answers the first "no"', await Promise.race([first, Promise.resolve('pending')]), false);
    await act(async () => { store.getState().hideConfirm(false); });
    await second;
}
await click(stopButton());
await settle();
check('the ✕ asks again afterwards', !!confirmBox(), true);
await answer('Keep going');
await settle();
globalThis.__pushTasks([]);
globalThis.__pushTasks([task({ id: 't10', status: 'done' })]);
await click(dismissButton());
await settle();
check('a finished chip is still dismissed without a question', !!$$('[role=dialog]').length, false);
await afterExit();
calls.length = 0;
globalThis.__pushTasks([]);

console.log('\n--- several tasks are one row, which opens into the list ------------');
calls.length = 0;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const done = (id, label, finishedMs) => task({
    id, label, status: 'done', createdAt: ago(finishedMs + 1000), finishedAt: ago(finishedMs),
});
const labels = () => $$('[data-task-row]').map(r => r.querySelector('[data-task-open]').textContent);
const order = (...names) => { const l = labels(); return names.map(n => l.findIndex(t => t.includes(n))); };

const queue = [
    task({ id: 'q5', label: 'Queued five', status: 'queued', queuePosition: 4, finishedAt: null }),
    task({ id: 'r1', label: 'Running now', status: 'running', queuePosition: null, finishedAt: null, progress: { percent: 40, content: 0, thinking: 0, phase: '', message: '' } }),
    task({ id: 'q3', label: 'Queued three', status: 'queued', queuePosition: 2, finishedAt: null }),
    task({ id: 'q2', label: 'Queued two', status: 'queued', queuePosition: 1, finishedAt: null }),
];
globalThis.__pushTasks(queue);
check('five tasks or two, the closed bar is one row with one button',
    [chips().length, $$('[data-task-bar] button').length, !!summary()], [0, 1, true]);
check('...which says how many', summary()?.textContent.includes('4 AI tasks'), true);
check('...and how the running one is going', summary()?.textContent.includes('40%') && summary()?.textContent.includes('Running now'), true);
check('...and says it is closed', summary()?.getAttribute('aria-expanded'), 'false');
await click(summary());
check('a press opens the list, every task in it', chips().length, 4);
check('...the running one first, then the queue in its own order', order('Running now', 'Queued two', 'Queued three', 'Queued five'), [0, 1, 2, 3]);
check('...and the row says it is open', summary()?.getAttribute('aria-expanded'), 'true');
await act(() => summary().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
check('Escape closes the list', [chips().length, summary()?.getAttribute('aria-expanded')], [0, 'false']);
// "Finished" while something still runs reads as all of it finished: what runs
// is what the row says, a course being written first; then what just landed.
globalThis.__pushTasks([...queue, done('d9', 'Fresh result', 500)]);
check('a result that lands while something runs does not take the row', summary()?.textContent, '5 AI tasks40% · Running now');
const writing = task({ id: 'c1', kind: 'create_project', label: 'Ancient Rome', status: 'running', createdAt: '2026-09-09T21:13:00.000Z', finishedAt: null, progress: { percent: 29, content: 0, thinking: 0, phase: '', message: '' } });
globalThis.__pushTasks([...queue, done('d9', 'Fresh result', 500), writing]);
check('a course being written is named before any other work', summary()?.textContent, '6 AI tasks29% · Ancient Rome');
globalThis.__pushTasks([queue[0], done('d9', 'Fresh result', 500)]);
check('with nothing running, a result that just landed is what the row says', summary()?.textContent, '2 AI tasksFinished · Fresh result');
// One the last run of the app left behind is not news: it waits for its ✕.
const leftBehind = task({ id: 'i1', label: 'Left behind', status: 'error', error: 'The app stopped before this finished.', finishedAt: ago(900000), failure: { interrupted: true, message: 'The app stopped before this finished.', kind: 'atlas', label: 'Left behind', causes: [], produced: { contentChars: 0, thinkingChars: 0 } } });
globalThis.__pushTasks([...queue, leftBehind]);
check('one left over from the last run does not take that place', summary()?.textContent.includes('Running now'), true);
globalThis.__pushTasks([leftBehind]);
check('alone, it says why it stopped, once, and no second state beside it',
    [chips()[0].split('The app was closed or restarted').length - 1, chips()[0].includes('Not finished')], [1, false]);
check('...and its button does not call it a failure either', (n => [n.includes('failed'), n.includes('The app was closed or restarted')])(
    $$('[data-task-open]')[0].getAttribute('aria-label')), [false, true]);
// A failure is not hidden by a result that lands after it, nor what is still
// running by either: the row says how far that has got.
{
    const also = () => $$('[data-task-also]')[0]?.textContent ?? null;
    const failed = task({ id: 'f9', label: 'Broken one', status: 'error', error: 'x', finishedAt: ago(5000) });
    globalThis.__pushTasks([]);
    globalThis.__pushTasks([...queue, failed, done('d9', 'Fresh result', 500)]);
    check('a failure is what the closed row says, whatever landed after it', summary()?.textContent.includes('Not finished · Broken one'), true);
    check('...with how far the running one has got beside it', [also(), $$('[data-task-progress]').length], ['Running40%', 1]);
    globalThis.__pushTasks(queue);
    check('...and not twice when the running one is what the row says', also(), null);
    globalThis.__pushTasks([failed, done('d9', 'Fresh result', 500)]);
    check('...nor when nothing runs', [also(), $$('[data-task-progress]').length], [null, 0]);
    const why = 'The model stopped answering halfway through the third region. Check that it is still running, then start the names again from the Atlas.';
    globalThis.__pushTasks([]);
    globalThis.__pushTasks([{ ...failed, error: why }]);
    check('why it failed is on the row, all of it, and not on a line cut at its end',
        [$$('[data-task-open]')[0].textContent.includes(why), $$('[data-task-open] .truncate').some(e => e.textContent.includes(why))], [true, false]);
    globalThis.__pushTasks([]);
}
// Two tasks become one: the bar is that task's row again, not an open list of one.
globalThis.__pushTasks(queue.slice(0, 2));
await click(summary());
globalThis.__pushTasks(queue.slice(1, 2));
check('with one task left the bar is that task\'s own row', [chips().length, !!summary()], [1, false]);

{
    const seen = () => [$$('[data-task-bar]')[0].style.opacity, $$('[data-task-bar]')[0].hasAttribute('inert')].join();
    act(() => globalThis.__runs.setState({ rising: true }));
    const under = seen();
    act(() => globalThis.__runs.setState({ rising: false }));
    check('the card is neither seen nor pressed while the screen of a new course grows over the form', [under, seen()], ['0,true', '1,false']);
}

console.log('\n--- a course was just written, and the app goes on by itself ---------');
{
    const own = (id, kind, job, over = {}) => task({ id, kind, label: `Job ${id}`, status: 'running', finishedAt: null, projectColor: '#EF4444',
        origin: { surface: 'app', job }, progress: { percent: 19, content: 0, thinking: 0, phase: '', message: `${id}` }, ...over });
    const MUSIC = { projectId: 7, projectName: 'Music theory' }, CHESS = { projectId: 8, projectName: 'Chess openings' };
    const write = (id, course, over = {}) => task({ id, kind: 'create_project', label: course.projectName, status: 'running', finishedAt: null,
        projectColor: '#EF4444', origin: { surface: 'projects' }, progress: { percent: 60, content: 0, thinking: 0, phase: '', message: '' }, ...course, ...over });
    const landed = { status: 'done', finishedAt: ago(0) };
    const lessons = own('l1', 'feed', 'feed', MUSIC), map = own('m1', 'embed', 'index_topics'), words = own('s1', 'search_words', 'search_words');
    const show = async (list) => { globalThis.__pushTasks(list); await settle(); };
    // The bar looks at the clock twice a second: a wait is the clock put forward.
    const later = async (ms) => {
        const real = Date.now;
        Date.now = () => real() + ms;
        await act(async () => { await new Promise(r => setTimeout(r, 1600)); });
        Date.now = real;
        await settle();
    };
    /** Nothing to do for long enough: a course just written is no news any more. */
    const forget = async () => { await show([]); await later(25000); };
    const button = () => summary() ?? $$('[data-task-open]')[0];
    /** What goes to the lesson, while the bar says there is one. */
    const study = () => $$('[data-task-study]')[0] ?? null;
    const said = () => [study(), button()].map(b => b?.textContent ?? '').join('');
    const lines = () => $$('[data-task-progress]').length;
    const tint = () => button().parentElement.style.getPropertyValue('--accent-rgb');
    firstLessons.clear();

    await forget();
    await show([write('c1', MUSIC), lessons]);
    check('while it is being written the bar speaks of the writing', [said().includes('2 AI tasks'), said().includes('study now')], [true, false]);

    // The writing ends and the first lesson is there.
    firstLessons.add(7);
    await show([write('c1', MUSIC), { ...lessons, progress: { ...lessons.progress, message: 'next' } }]);
    await show([write('c1', MUSIC, landed), lessons, map, words]);
    check('written, with a first lesson: the learner can study, and what goes on is named with its course',
        said(), 'You can study nowPreparing more lessons and practice · Music theory');
    check('...with no percentage and no line of progress', [said().includes('%'), lines()], [false, 0]);
    const readyTint = tint();
    await click(summary());
    check('...and a press opens every task, each with how far it has got', [chips().length, lines() > 0, said()], [4, true, '4 AI tasks']);
    await click(summary());
    await forget();
    globalThis.__pushTasks([own('x', 'visual', 'feed', { projectColor: null })]);
    const appTint = tint();
    globalThis.__pushTasks([own('x', 'visual', 'feed')]);
    check('...in the colour of the app, not of the course', [readyTint === appTint, tint() === appTint], [true, false]);
    await forget();

    // The finished row clears itself, then the small jobs end.
    await show([write('c1', MUSIC, landed), lessons, map]);
    await show([lessons, map]);
    check('it goes on saying so when the finished row has cleared itself', said(), 'You can study nowPreparing more lessons and practice · Music theory');
    await show([lessons]);
    check('one task left says the same, on a row that still opens and still stops',
        [said(), $$('button').some(b => b.getAttribute('aria-label') === `Stop ${lessons.label}`), lines()],
        ['You can study nowPreparing more lessons and practice · Music theory', true, 0]);
    // The lesson writer lets the small jobs go first and looks again seconds later: nothing runs in between.
    const ended = (t, id) => ({ ...t, id, ...landed });
    await show([ended(words, 's2'), ended(map, 'm2')]);
    check('...and the bar goes on saying it meanwhile', said(), 'You can study nowMusic theory');
    await show([{ ...lessons, id: 'l2' }, ended(words, 's2')]);
    check('a moment in which nothing runs does not end it: the lesson writer comes back to the same course',
        said(), 'You can study nowPreparing more lessons and practice · Music theory');
    // Their rows can clear themselves before it is back.
    await show([]);
    await later(9000);
    await show([{ ...lessons, id: 'l3' }, map]);
    check('...nor does an empty list in between', said(), 'You can study nowPreparing more lessons and practice · Music theory');
    await show([ended(map, 'm3')]);
    check('...and one finished row says it too, with the way to the lesson', [said(), !!study()], ['You can study nowMusic theory', true]);
    check('...and no second way, to what that job made', $$('[data-task-bar] button').some(b => b.textContent === 'Open'), false);
    // The dock clears a finished row by itself, unless a pointer is on the bar.
    const point = (type) => $$('[data-task-bar]')[0].dispatchEvent(new window.PointerEvent(type, { bubbles: true, pointerType: 'mouse' }));
    point('pointerover');
    await later(25000);
    check('...for as long as a pointer keeps it there', [said(), !!study()], ['You can study nowMusic theory', true]);
    point('pointerout');
    // Two pauses are two, however long together.
    const real = Date.now;
    await show([]);
    await later(12000);
    Date.now = () => real() + 12000;
    await show([map]);
    await show([]);
    await later(12000);
    Date.now = () => real() + 24000;
    await show([map, words]);
    Date.now = real;
    check('two pauses that are together longer than one may last are still two', said(), 'You can study nowMusic theory');
    // A tab nobody looks at is woken once a minute: the pause is measured all the same.
    await show([ended(map, 'm4'), { ...ended(words, 's4'), status: 'error', error: 'x' }]);
    check('a failure beside a finished job is spoken of', said().includes('study now'), false);
    await show([]);
    { const real = Date.now; Date.now = () => real() + 25000; globalThis.__pushTasks([map, words]); Date.now = real; }
    await settle();
    check('a longer pause ends it, also where no timer ran meanwhile', said().includes('2 AI tasks'), true);
    await show([write('c1', MUSIC, landed), lessons, map]);
    await show([map, words]);
    check('with only small jobs left it still says so, by the name the course was written under', said(), 'You can study nowMusic theory');
    act(() => globalThis.__store.setState({ projects: [{ id: 7, name: 'Music theory' }, { id: 5, name: 'Human anatomy' }] }));
    await settle();
    check('...and the same once the list has it', said(), 'You can study nowMusic theory');
    await show([{ ...lessons, projectId: 5, projectName: 'Human anatomy' }, map]);
    check('...also when the lesson writer has gone on to another course', said(), 'You can study nowMusic theory');

    // While it says so, its words are the way to the lesson and its arrow opens the list.
    const went = [];
    act(() => globalThis.__store.setState({ _navigate: (to) => { went.push(to); } }));
    const pressStudy = async () => { await click(study()); await settle(); const to = went.splice(0).join(); return [to, chips().length]; };
    const parts = () => $$('[data-task-bar] button').map(b => b.getAttribute('aria-label') ?? b.textContent);
    await show([lessons, map, words]);
    check('the bar is two buttons, the lesson first, each with a name of its own', parts(), ['You can study now: Start studying Music theory', '3 AI tasks']);
    check('...a press on its words opens the first lesson of the course it names, and no list', await pressStudy(), ['/project/7/study', 0]);
    await click(summary());
    check('...a press on its arrow opens the list and goes nowhere', [chips().length, went.length, summary().getAttribute('aria-expanded')], [3, 0, 'true']);
    check('...which has no way to the lesson in the foot that closes it', !!study(), false);
    act(() => summary().focus());
    await click(summary());
    check('...and the keyboard stays on the arrow through both', [chips().length, document.activeElement === summary()], [0, true]);
    act(() => study().focus());
    await show([lessons]);
    check('with one task left the words still go there, and the keyboard is still on them', [document.activeElement === study(), await pressStudy()], [true, ['/project/7/study', 1]]);
    check('...the arrow opens that task, and Stop stays the last', parts().map(n => n.split(' ')[0]), ['You', 'Open', 'Stop']);
    await click($$('[data-task-open]')[0]);
    check('...with its record', [!!$$('[role=dialog]').length, went.length], [true, 0]);
    const closeRecord = async () => {
        act(() => dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        await settle();
    };
    await closeRecord();
    firstLessons.delete(7);
    check('...and so do its words when the lesson is not there any more', [await pressStudy(), $$('[role=dialog]').length], [['', 1], 1]);
    firstLessons.add(7);
    await closeRecord();
    for (const [what, task] of [['an app job', map], ['a job for another course', { ...map, projectId: 5, projectName: 'Human anatomy' }]]) {
        await show([lessons, task]);
        await show([task]);
        check(`${what} is all that is left: the words name the course they go to`, [said(), await pressStudy()], ['You can study nowMusic theory', ['/project/7/study', 1]]);
    }
    check('...and a screen reader hears that line too', document.getElementById(study().getAttribute('aria-describedby'))?.textContent, 'Music theory');
    await show([lessons, map]);
    for (const [why, gone] of [['its lesson is being written again', () => firstLessons.delete(7)], ['the course is gone', () => noAnswer.add(7)]]) {
        gone();
        act(() => study().focus());
        check(`pressed when ${why}: the list, and no page`, await pressStudy(), ['', 2]);
        check('...with the keyboard on the button that closes it', document.activeElement === summary(), true);
        await click(summary());
        firstLessons.add(7); noAnswer.delete(7);
    }
    lateAnswer.add(7);
    await click(study()); await click(study());
    await act(() => new Promise(r => setTimeout(r, 1500)));
    check('an answer that does not come: it goes by what the bar says, once', went.splice(0), ['/project/7/study']);
    await click(study()); await click(summary());
    await act(() => new Promise(r => setTimeout(r, 1500)));
    check('the arrow pressed while it waits: the list, and the page stays', [chips().length, went.splice(0)], [2, []]);
    await click(summary());
    const walk = (path) => act(() => { dom.window.history.pushState({}, '', path); dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate')); });
    const wasAt = dom.window.location.pathname;
    await click(study()); walk('/today');
    await act(() => new Promise(r => setTimeout(r, 1500)));
    check('gone to another page while it waits: the reader stays there', went.splice(0), []);
    walk(wasAt);
    lateAnswer.delete(7);
    await show([lessons, { ...map, status: 'error', error: 'x', finishedAt: ago(0) }]);
    check('a failure, and any other state, is one button that opens the list', [!!study(), parts().length], [false, 1]);
    await show([lessons, map]);

    // On that course's own pages the bar speaks of that course alone, small and in the corner.
    const at = async (path) => {
        act(() => { dom.window.history.pushState({}, '', path); dom.window.dispatchEvent(new dom.window.PopStateEvent('popstate')); });
        await settle();
    };
    const card = () => $$('[data-task-bar]')[0];
    const wide = () => card().className.includes('w-[22rem]');
    const corner = () => !card().className.includes('left-1/2') && card().style.transform === '' && card().style.insetInlineEnd !== '';
    const DASH = '/project/7/dashboard', ELSE = '/project/70/dashboard';
    const roomFor = () => ['--task-dock-h', '--phone-task-h'].map(v => dom.window.document.documentElement.style.getPropertyValue(v));
    const keyOn = (on) => act(() => { if (on) summary().focus(); else summary().blur(); });
    const failed = { ...map, status: 'error', error: 'x', finishedAt: ago(0) };
    const anatomy = { ...lessons, id: 'l5', projectId: 5, projectName: 'Human anatomy' };

    for (const small of [false, true]) {
        const where = small ? 'phone' : 'computer';
        await at('/');
        setPhone(small);
        await show([lessons, map]);
        check(`${where}: on other pages the bar says the course can be studied`, said().includes('You can study now'), true);
        await at(DASH);
        check('...on its own pages there is none', !!card(), false);
        check('...and nothing keeps room for one', roomFor(), ['0px', '0px']);
        await at('/project/7/study');
        check('...on any of them', !!card(), false);
        await show([lessons]);
        check('...with one task left', !!card(), false);
        await show([anatomy, map]);
        check('...with the lesson writer on another course', !!card(), false);
        await show([anatomy, failed]);
        check('...a job that fails is shown there', [!!card(), said().includes('Not finished')], [true, true]);
        await show([anatomy, lessons]);
        await later(0);
        check('...and when the failure is gone, so is the bar', !!card(), false);
        await show([lessons, task({ id: 'q9', kind: 'quiz', label: 'My quiz', status: 'running', finishedAt: null, origin: { surface: 'topic', nodeId: 3, projectId: 7 } })]);
        check('...something the learner asked for is shown there', !!card(), true);
        await show([lessons, map]);
        await later(0);
        check('...until it is over', !!card(), false);
        const over = { status: 'done', finishedAt: new Date().toISOString() };
        await show([{ ...lessons, id: `l-${where}`, ...over }, { ...map, id: `m-${where}`, ...over }]);
        await later(0);
        check('...the work that ends well is no news there', !!card(), false);
        await show([lessons, map]);
        await at(ELSE);
        check('...and every other page still speaks of the work', said().includes('You can study now'), true);
    }
    setPhone(false);

    // While it is written, and until its first lesson is there, its pages do speak of it.
    await at('/');
    await forget();
    const SONG = { projectId: 11, projectName: 'Songwriting' }, first = { ...lessons, ...SONG }, OWN = '/project/11/dashboard';
    await at(OWN);
    await show([write('c6', SONG), first]);
    check('opened while it is being written, the course page shows how far that is', said().includes('2 AI tasks'), true);
    await show([write('c6', SONG, landed), { ...first, progress: { ...first.progress, message: 'the first' } }, map]);
    check('...then that its first lesson is being written, small and in the corner', [wide(), corner(), said()], [false, true, 'Writing your first lessonSongwriting']);
    check('...in the direction of its name, not of the interface', $$('[data-task-bar] [data-own-line]').map(x => x.textContent), ['Songwriting']);
    await click(summary());
    check('...a press opens every task', [wide(), corner(), chips().length], [true, true, 3]);
    await click(summary());
    firstLessons.add(11);
    await show([{ ...first, progress: { ...first.progress, message: 'the next one' } }, map]);
    check('the first lesson is there: the bar says so', said(), 'You can study nowSongwriting');
    check('...and goes there', await pressStudy(), ['/project/11/study', 0]);
    await at('/project/11/study');
    check('...but not from the lessons themselves, where a press would do nothing', [said(), !!study()], ['You can study nowSongwriting', false]);
    await at(OWN);
    await later(6000);
    check('...for as long as any finished task stays', !!card(), true);
    keyOn(true);
    await later(20000);
    check('...and not from under the keyboard', !!card(), true);
    keyOn(false);
    await later(40000);
    check('...then it goes by itself', !!card(), false);
    await at(ELSE);
    await click(summary());
    await at(OWN);
    check('a list that is open stays open over the page', chips().length, 2);
    await click(summary());
    await later(0);
    check('...and goes when it is closed', !!card(), false);

    // What held the bar on one page holds nothing on the next.
    // A new id each time: a row that has cleared itself does not come back.
    const isWriting = (id) => show([write(id, SONG), first]);
    const hasEnded = (id, ...more) => show([write(id, SONG, landed), { ...first, progress: { ...first.progress, message: 'the next one' } }, map, ...more]);
    const mouse = (type) => act(() => {
        const e = new dom.window.MouseEvent(type, { bubbles: true });
        Object.defineProperty(e, 'pointerType', { value: 'mouse' });
        card().dispatchEvent(e);
    });
    await at(ELSE);
    mouse('pointerover');
    await at(OWN);
    await isWriting('c7');
    await hasEnded('c7');
    await later(20000);
    check('a pointer that was on the bar of another page does not keep this one', !!card(), false);
    await isWriting('c8');
    await hasEnded('c8');
    mouse('pointerover');
    await later(20000);
    check('...while one that is on it does', !!card(), true);
    mouse('pointerout');
    await later(40000);
    check('...until it leaves', !!card(), false);

    // Two courses just written, straight from the pages of one to those of the other.
    await hasEnded('c8', write('c9', MUSIC, landed));
    await isWriting('c10');
    await hasEnded('c10');
    check('its writing has just ended: the page says so', !!card(), true);
    await at(DASH);
    check('...the page of the other new course has no bar', !!card(), false);
    await at(OWN);
    check('...and back on the first that is no news any more', !!card(), false);

    // The one task left is for another course: a row of its own, not the summary.
    const other = { ...first, ...MUSIC };
    await show([other, failed]);
    keyOn(true);
    await show([other]);
    check('the failure is gone and one task for another course is left: a row, with the keyboard on it',
        [!!summary(), document.activeElement === $$('[data-task-open]')[0]], [false, true]);
    await later(20000);
    check('...which stays for as long as the keyboard is there', !!card(), true);
    act(() => document.activeElement.blur());
    const goes = () => $$('[data-task-open]')[0]?.closest('[aria-hidden="true"]');
    for (let i = 0; i < 100 && card() && !goes(); i++) await act(() => new Promise(r => setTimeout(r, 10)));
    check('...then fades, out of reach of the pointer and of Tab',
        [goes()?.firstElementChild.style.pointerEvents, goes()?.hasAttribute('inert')], ['none', true]);
    await later(20000);
    check('...and is gone', !!card(), false);

    await forget();
    await show([write('c1', MUSIC, landed), lessons, map]);
    await show([lessons, map]);
    await at('/project/70/dashboard');
    check("on another course's page it is the card", [wide(), corner(), said().includes('You can study now')], [true, false, true]);
    await at('/');

    check('the course page it stands over leaves its last tools room to scroll clear of it',
        /<div className="[^"]*sm:pb-\[calc\([^"]*var\(--task-dock-h/.test(readFileSync(join(here, '../../src/components/StudyDashboard.tsx'), 'utf8')), true);

    // A failure is never talked over.
    await show([lessons, { ...map, status: 'error', error: 'x', finishedAt: ago(0) }, words]);
    check('one job failed: the bar says that', [said().includes('Not finished'), said().includes('study now')], [true, false]);
    await show([lessons, words]);
    check('...and is calm again when the failed row is gone', said().includes('You can study now'), true);
    const cut = task({ id: 'old', kind: 'quiz', label: 'An old quiz', status: 'error', error: 'x', finishedAt: ago(86400000), failure: { interrupted: true }, origin: { surface: 'topic', nodeId: 3, projectId: 5 } });
    await show([lessons, words, cut]);
    check('what an earlier run of the app left unfinished is no failure: it waits in the list', said().includes('You can study now'), true);
    await show([cut]);
    await later(25000);
    await show([lessons, words, cut]);
    check('...and with nothing beside it the course is no longer a new one', said().includes('study now'), false);
    await show([write('c1b', MUSIC, landed), lessons, words]);
    await show([lessons, task({ id: 'q1', kind: 'quiz', label: 'My quiz', status: 'queued', queuePosition: 1, finishedAt: null, origin: { surface: 'topic', nodeId: 3, projectId: 7 } })]);
    check('something the learner asked for is spoken of as a task', said().includes('study now'), false);

    // Two courses at once.
    await show([lessons, write('c2', CHESS)]);
    check('a second course being written takes the bar', [said().includes('2 AI tasks'), said().includes('study now')], [true, false]);
    await show([write('c2', CHESS, landed), { ...lessons, ...CHESS }, map]);
    check('two written, the lessons on one that has none yet: that is what it says', said(), 'Writing your first lessonChess openings');
    firstLessons.add(8);
    await show([write('c2', CHESS, landed), { ...lessons, ...CHESS, progress: { ...lessons.progress, message: 'moved on' } }, map]);
    check('...and once it has one, that course is named', said(), 'You can study nowPreparing more lessons and practice · Chess openings');
    await show([lessons, map]);
    check('...or the other, when the lessons are on that', said(), 'You can study nowPreparing more lessons and practice · Music theory');

    // The question is about the topic the learner is on, so it can turn to no again.
    firstLessons.delete(7);
    await show([{ ...lessons, progress: { ...lessons.progress, message: 'a later topic' } }, map]);
    check('a later topic without its lesson is not called the first lesson', said(), 'Preparing more lessons and practiceMusic theory');
    await forget();
    noAnswer.add(9);
    const ART = { projectId: 9, projectName: 'Drawing' };
    await show([write('c4', ART, landed), { ...lessons, ...ART }, map]);
    check('while nobody knows whether the first lesson is there, neither is said', said(), 'Preparing more lessons and practiceDrawing');
    await forget();

    // A course that is deleted while the work on it still runs.
    const POETRY = { projectId: 10, projectName: 'Poetry' };
    firstLessons.add(10);
    const list = (...ids) => act(() => globalThis.__store.setState({ projects: ids.map(id => ({ id, name: `Course ${id}` })) }));
    list(8);
    await show([write('c5', POETRY, landed), { ...lessons, ...POETRY }, map]);
    check('a new course the list has not loaded yet is spoken of', said().includes('You can study now'), true);
    await show([{ ...lessons, projectId: 5, projectName: 'Human anatomy' }, map]);
    check('...by its own name, with the lesson writer on another course', said(), 'You can study nowPoetry');
    await show([write('c5', POETRY, landed), { ...lessons, ...POETRY }, map]);
    list(8, 10);
    await settle();
    check('...and still is once the list has it', said().includes('You can study now'), true);
    list(8);
    await settle();
    check('...and is not, from the moment it is deleted', [said().includes('study now'), said().includes('3 AI tasks')], [false, true]);
    await show([{ ...lessons, ...POETRY }, map]);
    check('...nor while its last work runs on', said().includes('2 AI tasks'), true);
    list(8, 10);
    await show([write('c5b', POETRY, landed), { ...lessons, ...POETRY }, map]);
    await show([]);
    list(8);
    await show([map, words]);
    check('...also when it was deleted in a pause', said().includes('2 AI tasks'), true);
    list();
    await forget();

    // It ends with the work it is about.
    await forget();
    await show([lessons, map]);
    check('when that work is over, the next is a task like any other', said().includes('2 AI tasks'), true);
    await forget();
    await show([write('c3', MUSIC)]);
    await show([write('c3', MUSIC, { status: 'cancelled', finishedAt: ago(0) }), lessons]);
    check('a course whose writing was stopped is not called ready', said().includes('study now') || said().includes('first lesson'), false);
    await forget();
}

console.log('\n--- a row says each thing once --------------------------------------');
const rowText = (over) => { globalThis.__pushTasks([]); globalThis.__pushTasks([task({ id: 'w1', ...over })]); return chips()[0]; };
const ASTRO = { projectId: 7, projectName: 'Astronomy for Beginners' };
check('a running task: its title, how far, and whose it is',
    rowText({ label: 'Cards for Mars', status: 'running', finishedAt: null, ...ASTRO, progress: { percent: 40, content: 0, thinking: 0, phase: '', message: '' } }), 'Cards for Mars40% · Astronomy for Beginners');
check('a finished one: finished, in one word', rowText({ finishedAt: ago(0) }), 'Naming 60 regionsFinished · Atlas');
check('a queued one says it waits', rowText({ status: 'queued', queuePosition: 1, finishedAt: null }), 'Naming 60 regionsWaiting its turn · Atlas');
check('a failed one says why', rowText({ status: 'error', error: 'The model did not answer.', finishedAt: ago(0) }), 'Naming 60 regionsNot finished · The model did not answer.');
check('a course already in the title is not said again',
    rowText({ kind: 'bulk', label: 'Study material · Astronomy for Beginners', finishedAt: ago(0), ...ASTRO }), 'Study material · Astronomy for BeginnersFinished');
const line = () => $$('[data-task-progress]').length;
rowText({ status: 'running', finishedAt: null, progress: { percent: 0, content: 0, thinking: 0, phase: '', message: '' } });
const withPercent = line();
rowText({ status: 'running', finishedAt: null, progress: { percent: null, content: 1200, thinking: 0, phase: '', message: '' } });
check('the progress line is drawn where there is a percentage, and nowhere else', [withPercent, line()], [1, 0]);

console.log('\n--- the way to a finished result ------------------------------------');
const openResult = () => $$('[data-task-row] button').find(b => b.textContent === 'Open');
window.history.pushState({}, '', '/project/99/dashboard');
rowText({ finishedAt: ago(0) });
check('a task finished somewhere else carries "Open"', openResult()?.getAttribute('aria-label'), 'Open the atlas');
{
    const went = [];
    act(() => { store.getState().setNavigate((to) => { went.push(String(to)); }); });
    await click(openResult());
    check('...which goes there', went, ['/atlas']);
    act(() => { store.getState().setNavigate(null); });
}
rowText({ status: 'running', finishedAt: null });
check('a running one does not', !!openResult(), false);
rowText({ status: 'error', error: 'x', finishedAt: ago(0) });
check('nor a failed one', !!openResult(), false);
window.history.pushState({}, '', '/atlas');
rowText({ finishedAt: ago(0) });
check('nor one whose place is the page already open', !!openResult(), false);
window.history.pushState({}, '', '/');
globalThis.__pushTasks([]);

console.log('\n--- on a phone the bar is a row of the page -------------------------');
{
    const root = window.document.documentElement.style;
    Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return this.matches('[data-task-list]') ? 200 : this.matches('[data-task-bar]') ? 56 + (this.querySelector('[data-task-list]') ? 200 : 0) : 0; } });
    globalThis.__pushTasks([task({ finishedAt: ago(0) })]);
    const bar = () => $$('[data-task-bar]')[0];
    globalThis.__pushTasks([]);
    globalThis.__pushTasks([task({ finishedAt: ago(0) })]);
    check('on a wide window it floats and publishes the height it covers',
        [/\bfixed\b/.test(bar().className), root.getPropertyValue('--task-dock-h'), root.getPropertyValue('--phone-task-h')], [true, '56px', '0px']);
    globalThis.__pushTasks(queue);
    await click(summary());
    // The harness has no layout, so the change of size is said by hand.
    await setPhone(true); await setPhone(false);
    check('an open list moves nothing on the page: the closed height stands', [!!$$('[data-task-list]')[0], root.getPropertyValue('--task-dock-h')], [true, '56px']);
    globalThis.__pushTasks([task({ finishedAt: ago(0) })]);
    await setPhone(true);
    check('on a phone it is in the page flow', [/\bfixed\b/.test(bar().className), bar().style.transform], [false, '']);
    check('...so it covers nothing, and only what stands on the bottom bars counts it',
        [root.getPropertyValue('--task-dock-h'), root.getPropertyValue('--phone-task-h')], ['0px', '56px']);
    // Typing: the keyboard has the rows, but a countdown and a landing go on.
    const field = window.document.body.appendChild(window.document.createElement('input'));
    await act(async () => { field.focus(); });
    check('it gives its row up while the keyboard is up', [!!bar(), root.getPropertyValue('--phone-task-h')], [false, '0px']);
    globalThis.__pushTasks([task({ id: 'ty', label: 'Landed unseen', finishedAt: ago(11000) })]);
    await act(async () => { await new Promise(r => setTimeout(r, 1500)); });
    check('...and a finished task still clears itself then', store.getState().aiTasks.length, 0);
    await act(async () => { field.blur(); await new Promise(r => setTimeout(r, 5)); });
    field.remove();
    // The open list lies over the page there, so a press on the page closes it.
    globalThis.__pushTasks(queue);
    await click(summary());
    check('the list opens over the page', [chips().length, !!$$('[data-task-list]')[0]?.className.includes('absolute')], [4, true]);
    await act(() => window.document.body.dispatchEvent(new window.Event('pointerdown', { bubbles: true })));
    check('...and a press outside closes it', chips().length, 0);
    // The dimmed page is part of the bar, so it is not "outside" to that
    // listener. It goes on the click, not on the press: gone by then, the
    // click would land on whatever the page has under it.
    await click(summary());
    const scrim = () => $$('[data-task-scrim]')[0];
    await act(() => scrim().dispatchEvent(new window.Event('pointerdown', { bubbles: true })));
    check('a finger down on the dimmed page leaves it there', !!scrim(), true);
    await click(scrim());
    check('...and the tap closes the list', [chips().length, !!scrim()], [0, false]);
    // A topic opened on a phone ends above this row and the places: work
    // started there is seen there, and the row stays where it was.
    const nav = { view: store.getState().view, selectedNodeId: store.getState().selectedNodeId };
    await act(async () => { store.setState({ view: 'workspace', selectedNodeId: 9 }); });
    check('under an open topic it stays a row of the page, and publishes its height for the topic to end above',
        [/\bfixed\b/.test(bar().className), root.getPropertyValue('--phone-task-h')], [false, '56px']);
    await act(async () => { store.setState(nav); });
    // The full-screen map lies over the row, but not over an open list.
    await act(async () => { store.setState({ mapFullscreen: true }); });
    check('under the full-screen map the row takes no Tab press', bar().hasAttribute('inert'), true);
    await click(summary());
    check('...an open list, which stands over the map, does', bar().hasAttribute('inert'), false);
    await click(summary());
    await setPhone(false);
    check('...and so does the card on a wide window', bar().hasAttribute('inert'), false);
    await act(async () => { store.setState({ mapFullscreen: false }); });
    delete window.HTMLElement.prototype.offsetHeight;
    globalThis.__pushTasks([]);
}

console.log('\n--- the open list: its order, the way out of it, and the keyboard ---');
{
    const { document } = window;
    const run = (id, label) => task({ id, label, status: 'running', finishedAt: null });
    const after = (a, b) => !!(a.compareDocumentPosition(b) & window.Node.DOCUMENT_POSITION_FOLLOWING);
    for (const phone of [false, true]) {
        await setPhone(phone);
        globalThis.__pushTasks([run('o1', 'First'), run('o2', 'Second')]);
        await click(summary());
        check(`${phone ? 'phone' : 'wide'}: the list follows the button that opens it, so Tab goes into it`, after(summary(), $$('[data-task-list]')[0]), true);
        globalThis.__pushTasks([]);
    }
    await setPhone(false);

    const went = [];
    act(() => { store.getState().setNavigate((to) => { went.push(String(to)); }); });
    globalThis.__pushTasks([task({ id: 'o3', label: 'Finished one', finishedAt: ago(0) }), run('o4', 'Going on')]);
    await click(summary());
    await click($$('[data-task-open]').find(b => b.textContent.includes('Finished one')));
    await click($$('[data-task-go]')[0]);
    check('going to the place from the record closes the list too', [went, $$('[role=dialog]').length, $$('[data-task-list]').length], [['/atlas'], 0, 0]);
    act(() => { store.getState().setNavigate(null); });
    globalThis.__pushTasks([]);

    // One row becomes the summary when a second task starts, and back.
    globalThis.__pushTasks([task({ id: 'o5', label: 'Read by keyboard', finishedAt: ago(0) })]);
    act(() => $$('[data-task-open]')[0].focus());
    globalThis.__pushTasks([task({ id: 'o5', label: 'Read by keyboard', finishedAt: ago(0) }), run('o6', 'Another')]);
    check('a second task takes the row: the keyboard is on the summary', !!summary() && document.activeElement === summary(), true);
    globalThis.__pushTasks([run('o6', 'Another')]);
    check('...and it is on the last row once one is left', !!document.activeElement?.hasAttribute('data-task-open'), true);
    globalThis.__pushTasks([task({ id: 'o5', label: 'Read by keyboard', finishedAt: ago(11000) }), run('o6', 'Another')]);
    act(() => document.activeElement.blur());
    await act(async () => { await new Promise(r => setTimeout(r, 1800)); });
    check('...and a row it was on, taken away, no longer holds that task', store.getState().aiTasks.map(t => t.id), ['o6']);
    globalThis.__pushTasks([run('o6', 'Another'), run('o7', 'Third')]);
    check('a keyboard that was elsewhere is not pulled in', document.activeElement === document.body, true);
    globalThis.__pushTasks([]);

    // Clearing a row by keyboard: the next Tab starts from the row beside it.
    const on = () => document.activeElement?.closest('[data-task-row]')?.querySelector('[data-task-open]')?.textContent.slice(0, 3) ?? document.activeElement?.tagName;
    const clear = async (name) => {
        const x = $$('[data-task-row]').find(r => r.textContent.includes(name)).querySelector('button[aria-label^="Dismiss"]');
        act(() => x.focus());
        await click(x);
    };
    globalThis.__pushTasks([done('x1', 'One', 100), done('x2', 'Two', 200), done('x3', 'Six', 300)]);
    await click(summary());
    await clear('Two');
    check('a row cleared by keyboard hands it to the row below', on(), 'Six');
    await afterExit();
    await clear('Six');
    check('...the last one to the row above', on(), 'One');
    await afterExit();
    check('...and with one task left it is on that task\'s own row', [on(), !!summary()], ['One', false]);
    act(() => document.activeElement.blur());
    globalThis.__pushTasks([]);

    // A record or a question outlives its row; the keyboard comes back to the bar.
    for (const [what, open] of [['record', () => $$('[data-task-open]')[0]], ['Stop question', () => $$('button[aria-label^="Stop "]')[0]]]) {
        globalThis.__pushTasks([run('y1', 'First')]);
        const b = open();
        act(() => b.focus());
        await click(b);
        await settle();
        globalThis.__pushTasks([run('y1', 'First'), run('y2', 'Second')]);
        await settle();
        await act(() => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        await settle();
        check(`closing a ${what} whose row is gone puts the keyboard on the summary`, [$$('[role=dialog]').length, !!summary() && document.activeElement === summary()], [0, true]);
        act(() => document.activeElement.blur());
        globalThis.__pushTasks([]);
    }

    // The summary under the keyboard holds the countdown, as a row does.
    globalThis.__pushTasks([done('z1', 'Old', 11000), run('z2', 'Going')]);
    act(() => summary().focus());
    await act(async () => { await new Promise(r => setTimeout(r, 1800)); });
    check('the summary under the keyboard keeps what it speaks for', store.getState().aiTasks.length, 2);
    act(() => document.activeElement.blur());
    await act(async () => { await new Promise(r => setTimeout(r, 1800)); });
    check('...and lets it go after', store.getState().aiTasks.length, 1);
    globalThis.__pushTasks([]);
}

globalThis.__pushTasks([queue[1]]);
// The progress text the chips redraw must not sit inside a live region, or a
// screen reader reads every redraw out over whatever it was reading.
const progressChip = $$('[data-task-open]').find(b => b.textContent.includes('Running now'));
check('the bar is a labelled group', progressChip?.closest('[aria-label="Background AI tasks"]')?.getAttribute('role'), 'group');
check('no chip is inside a live region',
    $$('[data-task-open]').filter(b => b.closest('[role="status"], [role="log"], [role="alert"], [aria-live]')).length, 0);

// With no live region on the bar, a task that lands is said once through the
// page's announcer, and its progress never is. The announcer fills 100 ms
// after it is asked, so each look waits past that.
const said = async () => {
    await act(async () => { await new Promise(r => setTimeout(r, 150)); });
    return document.querySelector('[data-announcer]')?.textContent ?? '';
};
const hush = () => { const r = document.querySelector('[data-announcer]'); if (r) r.textContent = ''; };
hush();
globalThis.__pushTasks([task({ id: 'a1', label: 'Outline for Optics', status: 'running', finishedAt: null,
    progress: { percent: 10, content: 0, thinking: 0, phase: '', message: '' } })]);
globalThis.__pushTasks([task({ id: 'a1', label: 'Outline for Optics', status: 'running', finishedAt: null,
    progress: { percent: 60, content: 0, thinking: 0, phase: '', message: '' } })]);
check('a running task\'s progress is not announced', await said(), '');
globalThis.__pushTasks([task({ id: 'a1', label: 'Outline for Optics', status: 'done', finishedAt: ago(0) })]);
check('a task that finishes is announced', await said(), 'Outline for Optics: Finished');
hush();
globalThis.__pushTasks([task({ id: 'a1', label: 'Outline for Optics', status: 'done', finishedAt: ago(0) })]);
check('...once, not on the next snapshot', await said(), '');
globalThis.__pushTasks([task({ id: 'a2', label: 'Lessons for Waves', status: 'queued', finishedAt: null })]);
globalThis.__pushTasks([task({ id: 'a2', label: 'Lessons for Waves', status: 'error', finishedAt: ago(0) })]);
check('a task that fails is announced', await said(), 'Lessons for Waves: Not finished');
hush();
globalThis.__pushTasks([task({ id: 'a3', label: 'Already landed', status: 'done', finishedAt: ago(0) })]);
check('a task first seen already finished is not announced', await said(), '');
globalThis.__pushTasks([task({ id: 'a4', label: 'Stopped by hand', status: 'running', finishedAt: null })]);
globalThis.__pushTasks([task({ id: 'a4', label: 'Stopped by hand', status: 'cancelled', finishedAt: ago(0) })]);
check('a cancelled task is not announced', await said(), '');
globalThis.__pushTasks([
    task({ id: 'a5', label: 'Cards for Optics', status: 'running', finishedAt: null }),
    task({ id: 'a6', label: 'Cards for Waves', status: 'running', finishedAt: null }),
]);
globalThis.__pushTasks([
    task({ id: 'a5', label: 'Cards for Optics', status: 'done', finishedAt: ago(0) }),
    task({ id: 'a6', label: 'Cards for Waves', status: 'done', finishedAt: ago(0) }),
]);
const both = await said();
check('two tasks landing together are both announced',
    both.includes('Cards for Optics: Finished') && both.includes('Cards for Waves: Finished'), true);
globalThis.__pushTasks([]);
await settle();

// Finished tasks read newest first: the result that just landed is what you
// came to look at.
globalThis.__pushTasks([
    done('d1', 'Oldest result', 5000),
    done('d3', 'Middle result', 3000),
    done('d5', 'Newest result', 1000),
]);
check('the closed row says the newest result', summary()?.textContent.includes('Newest result'), true);
await click(summary());
check('and the list is newest first', order('Newest result', 'Middle result', 'Oldest result'), [0, 1, 2]);
await click(summary());

console.log('\n--- a finished chip clears itself ----------------------------------');
calls.length = 0;
// The countdown is read from the server's own `finishedAt`, so a chip can be
// handed to the dock already old. 10s for a result, 30s for a failure: a
// failure is the one the reader has to decide something about.
globalThis.__pushTasks([
    task({ id: 'k1', label: 'Still running', status: 'running', queuePosition: null, finishedAt: null }),
    done('k2', 'Long done', 11000),
    task({ id: 'k3', label: 'Just failed', status: 'error', error: 'failed', createdAt: ago(12000), finishedAt: ago(11000) }),
    task({ id: 'k4', label: 'Failed a while ago', status: 'error', error: 'failed', createdAt: ago(32000), finishedAt: ago(31000) }),
]);
check('all four are in the list', store.getState().aiTasks.length, 4);
await act(async () => { await new Promise(r => setTimeout(r, 1800)); });
const left = store.getState().aiTasks.map(t => t.id).sort();
check('the 10s result cleared, and so did the failure past 30s', left, ['k1', 'k3']);
check('a running task is never cleared', store.getState().aiTasks.some(t => t.id === 'k1'), true);
check('a failure inside its 30s is still there', store.getState().aiTasks.some(t => t.id === 'k3'), true);
check('each one was dismissed exactly once', calls.length, 2);

console.log('\n--- a task the closed bar does not draw still clears -----------------');
// The countdown lives in the dock, not in the row: a closed bar draws one row
// for all of them, so a timer inside a row would never fire for the rest.
calls.length = 0;
globalThis.__pushTasks([]);
globalThis.__pushTasks([1, 2, 3, 4, 5].map(n => done(`c${n}`, `Result ${n}`, 11000 + n * 500)));
check('five results, none of them drawn as a row', chips().length, 0);
await act(async () => { await new Promise(r => setTimeout(r, 1800)); });
check('all five cleared', store.getState().aiTasks.length, 0);

console.log('\n--- the countdown is held while it is being read --------------------');
calls.length = 0;
globalThis.__pushTasks([done('h1', 'Under the pointer', 11000)]);
const chipButton = $$('button').find(b => (b.getAttribute('aria-label') || '').startsWith('Open'));
act(() => { chipButton.focus(); });
await act(async () => { await new Promise(r => setTimeout(r, 1800)); });
check('a held chip is not cleared out from under the reader', store.getState().aiTasks.length, 1);
act(() => { chipButton.blur(); });
await act(async () => { await new Promise(r => setTimeout(r, 1800)); });
check('...and goes once the hold is released', store.getState().aiTasks.length, 0);

// The pointer on the bar holds ALL of it: a row that goes would move the next
// one under the pointer. A finger is no pointer that rests anywhere.
const pointer = (type, pointerType) => act(() => {
    const e = new window.MouseEvent(type, { bubbles: true });
    Object.defineProperty(e, 'pointerType', { value: pointerType });
    $$('[data-task-bar]')[0].dispatchEvent(e);
});
globalThis.__pushTasks([done('h2', 'One', 11000), done('h3', 'Two', 11000)]);
await pointer('pointerover', 'mouse');
await act(async () => { await new Promise(r => setTimeout(r, 1800)); });
check('nothing goes while the mouse is on the bar', store.getState().aiTasks.length, 2);
await pointer('pointerout', 'mouse');
await pointer('pointerover', 'touch');
await act(async () => { await new Promise(r => setTimeout(r, 1800)); });
check('...and a tap does not hold it for good', store.getState().aiTasks.length, 0);
// The record is the dock's, not the row's: a second task turns the row it was
// opened from into the summary, and the record must stay.
globalThis.__pushTasks([task({ id: 'h4', label: 'Being read', status: 'running', finishedAt: null })]);
await click($$('[data-task-open]')[0]);
globalThis.__pushTasks([task({ id: 'h4', label: 'Being read', finishedAt: ago(11000) }), task({ id: 'h5', label: 'Another', status: 'running', finishedAt: null })]);
await act(async () => { await new Promise(r => setTimeout(r, 1500)); });
check('an open record survives its row being folded away, and holds the countdown',
    [$$('[role=dialog]').length, store.getState().aiTasks.length], [1, 2]);
act(() => (window.document.activeElement ?? window.document.body).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
globalThis.__pushTasks([]);

console.log('\n--- the failure dialog is not inside the transformed dock -----------');
// `feed`, because that is the chain that authors a paper exercise — a `kind`
// nothing creates draws the generic fallback the section below exists to
// forbid, so the fixture must name a real one.
const failing = task({
    id: 't3', kind: 'feed', label: 'Doppler exercise', status: 'error', error: 'failed',
    failure: {
        id: 'f1', kind: 'feed', label: 'Doppler exercise', at: Date.now() - 5000,
        message: 'The model did not answer.', phase: 'generating', lastMessage: '',
        model: 'local-model', provider: 'ollama', endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
        httpStatus: 500, code: 'ECONNRESET', elapsedMs: 4200,
        produced: { contentChars: 137, thinkingChars: 0 },
        causes: ['socket hang up'], stack: 'Error: socket hang up\n    at x',
        responseBody: '{"error":"upstream exited"}',
    },
});
globalThis.__pushTasks([failing]);
// Looked up with the dock on screen — it renders nothing at all when no task
// is listed, and the sections above leave the list empty.
const dock = $$('div').find(d => d.style && d.style.transform && d.style.transform.includes('translateX'));
check('the dock carries the transform that causes this', !!dock, true);
check('no dialog before the chip is clicked', $$('[role=dialog]').length, 0);
await click($$('button').find(b => (b.getAttribute('aria-label') || '').startsWith('Why')));
const dialog = $$('[role=dialog]')[0];
check('the dialog opens', !!dialog, true);
check('it is NOT inside the transformed dock', dock.contains(dialog), false);
check('its backdrop is a direct child of body',
    dialog.parentElement.parentElement === window.document.body, true);
const reasonOf = (d) => d?.querySelector('[data-failure-reason]')?.textContent ?? '';
const shutDetails = (d) => { const s = [...(d?.querySelectorAll('button, summary') ?? [])].find(e => e.textContent.includes('Technical details')); return s ? (s.closest('details') ? !s.closest('details').open : s.getAttribute('aria-expanded') === 'false') : null; };
check('the dialog says in one plain sentence why it failed', reasonOf(dialog), 'The AI model had a problem on its side. Try again in a moment.');
check('what the endpoint wrote waits under closed details', shutDetails(dialog), true);
// A real key press starts at the focused element and bubbles through the
// document, where the shared dialog stack listens; one sent to `window` skips it.
act(() => (window.document.activeElement ?? window.document.body).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
check('Escape closes it', $$('[role=dialog]').length, 0);

console.log('\n--- a failure says one plain thing and gives the one button that helps ---');
{
    const PAUSED = 'AI is paused for now. What you have keeps working.';
    const RAW = 'Chat request to https://openrouter.ai/api/v1 failed (402): {"error":{"message":"Insufficient credits"}}';
    const failedCourse = (over, projectId) => task({ id: 'p1', kind: 'create_project', label: 'Bridges', status: 'error', error: over.message, projectId, finishedAt: ago(1000),
        failure: { kind: 'create_project', label: 'Bridges', at: new Date().toISOString(), phase: null, lastMessage: null, produced: null, causes: [], stack: null, ...over } });
    const CASES = [
        ['no credit left', { message: RAW, httpStatus: 402, endpoint: 'https://openrouter.ai/api/v1', responseBody: '{"error":{"message":"Insufficient credits"}}' }, /Your OpenRouter account is out of credit/, ['Try again', 'Add credits']],
        ['a refused key', { message: 'Chat request to https://openrouter.ai/api/v1 failed (401): {}', httpStatus: 401 }, /didn't accept your key/, ['Try again', 'Open AI settings']],
        ['a refused OpenRouter key', { message: 'x', httpStatus: 401, endpoint: 'https://openrouter.ai/api/v1' }, /OpenRouter didn't accept the key/, ['Try again', 'Open AI settings']],
        ['no model chosen', { message: 'No model selected — choose or install one in Settings → AI & Models' }, /No AI model is chosen yet/, ['Try again', 'Set up AI']],
        ['OpenRouter out of reach', { message: 'fetch failed', endpoint: 'https://openrouter.ai/api/v1' }, /Can't reach OpenRouter\. Check your internet connection/, ['Close', 'Try again']],
        ['a cause the app has no words for', { message: 'Chat request to https://x.example/v1 failed (400): {"detail":"tool_choice"}', httpStatus: 400 }, /Something unexpected stopped it/, ['Close', 'Try again']],
        ['AI paused on purpose', { message: PAUSED, messageKey: PAUSED, final: true }, /AI is paused/, ['Close']],
    ];
    const PROGRAM = /https?:|\d{3}|[{}]/;
    for (const [what, over, words, buttons] of CASES) {
        globalThis.__pushTasks([]);
        // The course has its row, and this page never held its run: what a reload leaves.
        globalThis.__pushTasks([failedCourse(over, 7)]);
        const row = chips()[0] ?? '';
        const calm = !!over.final;
        check(`${what}: the row says it in words, with no address, number or JSON`, [words.test(row), PROGRAM.test(row)], [true, false]);
        check(`...with ${calm ? 'a pause mark, not a warning' : 'an amber warning, not a red one'}`,
            ['.lucide-circle-pause', 'svg.text-warning', 'svg.text-danger'].map(s => !!$$(`[data-task-open] ${s}`).length), [calm, !calm, false]);
        await click($$('button').find(b => (b.getAttribute('aria-label') || '').startsWith('Why')));
        const d = $$('[role=dialog]')[0];
        check('...the dialog says the same, in one sentence of its own', [words.test(reasonOf(d)), PROGRAM.test(reasonOf(d)), shutDetails(d)], [true, false, true]);
        const foot = [...(d?.querySelectorAll('button, a[href]') ?? [])].filter(b => !b.closest('details') && b.textContent.trim()).map(b => b.textContent.trim());
        check('...and its foot holds a way out or another try, and at most the one button that helps', foot, buttons);
        act(() => (window.document.activeElement ?? window.document.body).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    }
    globalThis.__pushTasks([]);
    globalThis.__pushTasks([task({ id: 'fc', kind: 'flashcards', label: 'Why we forget', status: 'error', error: 'x', finishedAt: ago(1000), failure: { kind: 'flashcards', label: 'Why we forget', causes: [], message: RAW, httpStatus: 402, endpoint: 'https://openrouter.ai/api/v1' } })]);
    check('work on a topic says what of it was not made', chips()[0], "Why we forgetYour flashcards weren't made · Your OpenRouter account is out of credit. Add credit there, then try again.");
    // AI is paused, and the app was working for itself or the chat already says it.
    const feedTask = (surface, failure) => task({ id: `p-${surface}`, kind: 'feed', label: 'Lessons', status: 'error', error: failure.message, finishedAt: ago(1000), origin: { surface }, failure: { kind: 'feed', causes: [], ...failure } });
    for (const [surface, what] of [['app', 'job the app started for itself'], ['assistant', 'chat turn']]) {
        globalThis.__pushTasks([]);
        globalThis.__pushTasks([feedTask(surface, { message: PAUSED, messageKey: PAUSED, final: true })]);
        check(`a paused ${what} puts no row in the bar`, chips().length, 0);
    }
    globalThis.__pushTasks([]);
    globalThis.__pushTasks([feedTask('app', { message: 'x', httpStatus: 500 })]);
    check('nor do lessons written ahead that broke: their place on the page says it', chips().length, 0);
    globalThis.__pushTasks([]);
    globalThis.__pushTasks([{ ...feedTask('app', { message: 'x', httpStatus: 500 }), kind: 'embed' }]);
    check('...while other work of the app that broke does', chips().length, 1);
    globalThis.__pushTasks([]);
}

console.log('\n--- every kind the server can start has a name ----------------------');
// The kinds, read out of the calls that create them rather than from a list
// someone has to remember to update. A ternary contributes both of its arms
// (`kind: masteryCheck ? 'mastery_check' : 'quiz'`) — which is exactly the shape a
// grep for `kind: '…'` misses. `tasks.js` is the registry itself: its own
// `kind` is the parameter, not a job.
// Every server module, routes/ included.
const taskModules = serverFiles().filter(n => n !== 'tasks.js');
const serverKinds = new Set();
for (const file of taskModules) {
    const src = readServer(file);
    for (const call of src.matchAll(/(?:createTask|registerExternal)\s*\(\s*\{/g)) {
        const kindExpr = src.slice(call.index, call.index + 600).match(/kind:\s*([^\n]*)/);
        if (!kindExpr) { fail++; console.log(` FAIL  ${file}: a task is created with no kind on it`); continue; }
        for (const literal of kindExpr[1].matchAll(/'([a-z_]+)'/g)) serverKinds.add(literal[1]);
    }
}
// A floor, not the count: a new kind must not make this assertion fail, but a
// scan that has quietly stopped matching must.
check('the scan reaches the calls that start tasks', serverKinds.size >= 16, true);

globalThis.__pushTasks([]);
const unnamed = [];
for (const kind of [...serverKinds].sort()) {
    globalThis.__pushTasks([task({
        id: `n-${kind}`, kind, label: 'A job', status: 'running',
        queuePosition: null, finishedAt: null,
    })]);
    // The chip draws the kind under the label and repeats it in the button's
    // own name: "Open <kind> task: <label> (<detail>)".
    const button = $$('button').find(b => (b.getAttribute('aria-label') || '').startsWith('Open'));
    const named = button ? button.getAttribute('aria-label') : '';
    if (!named || named.includes('ai task')) unnamed.push(kind);
    globalThis.__pushTasks([]);
}
check('no kind falls through to the generic "AI task"', unnamed, []);

console.log('\n--- a chip is coloured by its OWN project ---------------------------');
// THE DOT IS THE ONLY THING ON A CHIP THAT SAYS WHICH COURSE THE WORK IS FOR,
// so it must not track the reader. The dock is `position: fixed` at the
// bottom of the screen, so it inherits `--accent-rgb` from wherever it lands in
// the tree — which is inside the open project's subtree on a dashboard and
// outside it on the library feed. The same "Your next lessons" chip would
// otherwise be blue on one screen and orange on the next.
//
// Two halves, and a fix to either alone leaves the bug: the chip has to scope
// the accent to its own task, AND the task has to carry a colour to scope it to.
{
    const chipSrc = readFileSync(join(here, '..', '..', 'src', 'components', 'TaskDock.tsx'), 'utf8');
    // The pair of variables is derived in one place now (`useAccentVars`, which
    // also resolves the SURFACE the accent's text lands on from the theme's
    // tint); what has to hold here is unchanged — the chip names the colour it
    // wants rather than taking whatever the dock landed in.
    check('the chip scopes the accent to its task rather than inheriting it',
        /useAccentVars\(color\)/.test(chipSrc)
        && /const color = projectColor \|\| appAccent/.test(chipSrc), true);
    // The fallback is the APP accent read from the store, never the ambient CSS
    // variable — the variable is the bug.
    check('nothing in the dock falls back to the ambient var(--accent-rgb)',
        /rgb\(var\(--accent-rgb\)\)/.test(chipSrc), false);

    // …and the server side: a task that names a project must name its colour.
    // A `projectId` with no `projectColor` is a chip that has a course and
    // cannot say which.
    const colourless = [];
    for (const file of taskModules) {
        const src = readServer(file);
        for (const call of src.matchAll(/(?:createTask|registerExternal)\s*\(\s*\{/g)) {
            const body = src.slice(call.index, call.index + 700);
            const end = body.indexOf('\n    });');
            const args = body.slice(0, end === -1 ? 700 : end);
            // The lookahead holds the spaces too: `\s*(?!null)` backtracks to
            // zero spaces and reads `projectId: null` as a project.
            const named = /\bprojectId:(?!\s*null\b)/.test(args);
            const coloured = /\bprojectColor:/.test(args);
            // `setProject` later is the other way to say it — the feed sweep
            // walks the whole library, so it has no one project for its lifetime
            // and hands over the one it is on at each step.
            const handsOver = /\.setProject\(/.test(src);
            if (named && !coloured && !handsOver) {
                colourless.push(`${file}: ${(args.match(/kind:\s*[^\n,]+/) || ['?'])[0]}`);
            }
        }
    }
    check('every task that names a project names its colour', colourless, []);
}

console.log('\n--- a press on a chip is never nothing ------------------------------');
// THE BAR WAS DECORATION FOR MOST OF WHAT IT SHOWED. `openAiTask` was a switch
// over nine kinds; the server starts nineteen. The other ten — indexing, region
// naming, PDF recovery, image descriptions, interval tuning, the widget and
// visual builders, bulk generation, placement, capture — drew a chip, drew a
// label, drew a percentage, and did absolutely nothing when pressed. A switch
// with no default is silent from both sides: the server was right, the dock was
// right, and the reader learned to stop pressing.
//
// So: every kind the server can start, pressed, in both shapes it can arrive in
// — carrying its project and node, and carrying neither, which is what a visual
// repaired inside a feed card or a document indexed on upload actually looks
// like. Each press must OPEN the task's own record, and the record's button
// must go where the work is.
const routes = [];
act(() => { store.getState().setNavigate((to) => { routes.push(String(to)); }); });
// Every way out runs through `openAiTask` (a creation run opens its screen
// without a route, so counting routes alone would not see it leave).
let openCalls = 0;
const realOpenAiTask = store.getState().openAiTask;
act(() => { store.setState({ openAiTask: (t) => { openCalls++; return realOpenAiTask(t); } }); });
// Pressed from a page none of these tasks belongs to: jsdom starts on '/',
// which IS the home feed, and the record offers no button to where you are.
const ELSEWHERE = '/project/99/dashboard';
window.history.pushState({}, '', ELSEWHERE);
const escape = () => act(() => (window.document.activeElement ?? window.document.body).dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
const openButton = () => $$('button').find(b => (b.getAttribute('aria-label') || '').startsWith('Open'));

// A task as the dock really sees a running one: started a minute ago, four
// tenths of the way through, no estimate of its own.
const runningTask = (over = {}) => task({
    id: 'p1', status: 'running', queuePosition: null, finishedAt: null,
    startedAt: ago(60000), createdAt: ago(65000),
    progress: { percent: 40, content: 0, thinking: 0, phase: '', message: 'topic 4 of 10' },
    ...over,
});

// THE CHIP OPENS THE RECORD; THE RECORD GOES THERE. The dock floats over a
// lesson half read or an answer half typed, and a chip that navigated on press
// took the reader off that page for a glance at a number. So a press is two
// steps, and both are pinned: the chip itself moves nothing (`jumped`), and the
// record's own button (`data-task-go`) goes where the work is (`routes`).
const press = async (over) => {
    globalThis.__pushTasks([]);
    act(() => { store.setState({ assistantOpen: false }); });
    globalThis.__pushTasks([runningTask(over)]);
    routes.length = 0;
    openCalls = 0;
    const button = openButton();
    if (!button) return { routes: [], assistant: false, dialog: false, jumped: false, missing: true };
    await click(button);
    const jumped = openCalls > 0 || routes.length > 0 || store.getState().assistantOpen === true;
    const dialog = $$('[role=dialog]')[0] || null;
    const text = dialog ? dialog.textContent : '';
    const go = dialog?.querySelector('[data-task-go]');
    if (go) await click(go);
    const out = {
        routes: [...routes],
        assistant: store.getState().assistantOpen === true,
        dialog: !!dialog,
        jumped,
        text,
    };
    if ($$('[role=dialog]').length) escape();
    return out;
};

const deadPresses = [];
const jumps = [];
for (const kind of [...serverKinds].sort()) {
    for (const [shape, ids] of [
        ['carrying its ids', { projectId: 7, nodeId: 42 }],
        ['carrying neither', { projectId: null, nodeId: null }],
    ]) {
        const r = await press({ kind, ...ids });
        if (!r.dialog) deadPresses.push(`${kind} ${shape}`);
        if (r.jumped) jumps.push(`${kind} ${shape}`);
    }
}
check('every kind the server can start opens its record when pressed', deadPresses, []);
check('no chip press leaves the page by itself', jumps, []);

// And WHERE each one goes, pinned — a mapping that silently drifts to the wrong
// screen is the same bug wearing a coat.
check('a quiz opens its topic', (await press({ kind: 'quiz', projectId: 7, nodeId: 42 })).routes, ['/project/7/tree/42']);
check('an assistant turn opens the assistant, not a page', await press({ kind: 'today_chat', projectId: null, nodeId: null }).then(r => ({ routes: r.routes, assistant: !!r.assistant })), { routes: [], assistant: true });
check('bulk generation opens the project', (await press({ kind: 'bulk', projectId: 7, nodeId: null })).routes, ['/project/7/dashboard']);
check('the feed opens the home page', (await press({ kind: 'feed', projectId: null, nodeId: null })).routes, ['/']);
check('region naming opens the atlas', (await press({ kind: 'atlas', projectId: null, nodeId: null })).routes, ['/atlas']);
check('indexing opens the panel that runs it', (await press({ kind: 'embed', projectId: null, nodeId: null })).routes, ['/settings#jobs']);
check('interval tuning opens its own panel', (await press({ kind: 'srs_optimize', projectId: null, nodeId: null })).routes, ['/settings#tuning']);

// The planner is a DRAWER over whatever is on screen: reaching it must open the
// drawer and navigate nowhere. Sending the reader to '/' instead would take them
// off their page and still not open the one thing they pressed the chip for.
const planner = await press({ kind: 'today_chat', projectId: null, nodeId: null });
check('the planner opens the assistant', planner.assistant, true);
check('...and navigates nowhere', planner.routes, []);

// A background job with nothing to open falls through to its own record rather
// than swallowing the press.
const orphan = await press({ kind: 'visual', projectId: null, nodeId: null });
check('a visual with no topic opens its record instead', [orphan.dialog, orphan.routes.length], [true, 0]);

console.log('\n--- the record says when it started and how long is left ------------');
// The two facts the chip has no room for. The estimate is derived here (this
// task reports no etaMs of its own): a minute in at 40% has about another
// minute and a half to go.
const detail = await press({ kind: 'embed', projectId: null, nodeId: null });
check('the chip opens the record', detail.dialog, true);
check('it says when the task started', detail.text.includes('1 min ago'), true);
check('it says how long is left', /about\s*2 min/.test(detail.text), true);
check('it says what the job is doing now', detail.text.includes('topic 4 of 10'), true);
check('a running task can be stopped from it', detail.text.includes('Stop this task'), true);
// The record also carries the way out: a job with a home says where, and a job
// the app started by itself says it has none rather than offering a button that
// goes nowhere. `orphan` is the visual with no topic, pressed above.
check('a record names the screen the job belongs to', detail.text.includes('Open Settings'), true);
check('...and one with no screen says so', orphan.text.includes('no screen it came from'), true);

// Same dialog, same containing-block trap as the failure record: the dock is
// `fixed` WITH a transform on it, so anything `fixed` rendered inside it
// resolves `inset-0` to the dock's own pill rather than to the screen.
globalThis.__pushTasks([]);
globalThis.__pushTasks([runningTask({ kind: 'embed', projectId: null, nodeId: null })]);
const dock2 = $$('div').find(d => d.style && d.style.transform && d.style.transform.includes('translateX'));
await click(openButton());
const record = $$('[role=dialog]')[0];
check('the record opens', !!record, true);
check('it is NOT inside the transformed dock', dock2.contains(record), false);
escape();
check('Escape closes it', $$('[role=dialog]').length, 0);

// A finished task is a record too — and the control on it is Dismiss, not Stop.
globalThis.__pushTasks([]);
globalThis.__pushTasks([task({ id: 'p2', status: 'done', finishedAt: ago(1000), createdAt: ago(9000), startedAt: ago(8000) })]);
await click(openButton());
const settled = $$('[role=dialog]')[0];
check('a finished task opens a record too', !!settled, true);
check('...whose control is Dismiss, not Stop', [settled.textContent.includes('Dismiss'), settled.textContent.includes('Stop this task')], [true, false]);
check('...and it offers no estimate for work that is over', /Time left/.test(settled.textContent), false);
escape();
globalThis.__pushTasks([]);

console.log('\n--- the estimate, measured against its own arithmetic ---------------');
// A wrong number here is worse than no number: the reader plans around it. So
// the function answers only when it has evidence, and says nothing otherwise.
const { taskEta, durationParts } = globalThis.__place;
const at = (over) => runningTask(over);
check('a job that times itself is believed',
    taskEta(at({ progress: { percent: 5, content: 0, thinking: 0, phase: '', message: '', etaMs: 42000 } })),
    { ms: 42000, measured: true });
// The clock is INJECTED: read live, the milliseconds between building the
// task and judging it land in the answer (90002 on a slow CI runner).
const CLOCK = Date.now();
check('a percentage and a clock make an estimate',
    taskEta(at({ startedAt: new Date(CLOCK - 60000).toISOString(), progress: { percent: 40, content: 0, thinking: 0, phase: '', message: '' } }), CLOCK),
    { ms: 90000, measured: false });
check('...but not for a course whose own time has not settled yet',
    taskEta(at({ kind: 'create_project', startedAt: new Date(CLOCK - 60000).toISOString(), progress: { percent: 4, content: 0, thinking: 0, phase: '', message: '', etaMs: null } }), CLOCK), null);
check('nothing is estimated from 0%',
    taskEta(at({ progress: { percent: 0, content: 0, thinking: 0, phase: '', message: '' } })), null);
check('nor from three seconds of evidence',
    taskEta(at({ startedAt: ago(3000), progress: { percent: 2, content: 0, thinking: 0, phase: '', message: '' } })), null);
check('nor for a task that has not started',
    taskEta(at({ status: 'queued', startedAt: null, queuePosition: 2 })), null);
check('nor for one that is over',
    taskEta(at({ status: 'done', finishedAt: ago(10) })), null);
// No unit is ever inflected — "1 minutes" is a bug in twelve languages at once.
check('a span is written without plurals', [
    durationParts(4000).key, durationParts(95000).key, durationParts(3600000).key, durationParts(5000000).key,
], ['{{n}} s', '{{n}} min', '{{n}} h', '{{h}} h {{m}} min']);

console.log('\n--- every task records where it came from ----------------------------');
// The record must not GUESS the place from the kind and the ids: a widget
// built under an assistant answer carries neither, and a guess would say "The
// app started this one by itself" about a build the learner watched begin
// under their own question. The place is known when the task is made, so every
// call that makes one must say it.
{
    const originless = [];
    for (const file of taskModules) {
        const src = readServer(file);
        for (const call of src.matchAll(/(?:createTask|registerExternal)\s*\(\s*\{/g)) {
            const body = src.slice(call.index, call.index + 900);
            const end = body.indexOf('\n    });');
            const args = body.slice(0, end === -1 ? 900 : end);
            if (!/\borigin\s*[:,]/.test(args)) originless.push(`${file}: ${(args.match(/kind:\s*[^\n,]+/) || ['?'])[0]}`);
        }
    }
    check('every createTask / registerExternal call passes an origin', originless, []);

    // The server keeps a closed vocabulary and integer ids — a request cannot
    // put a title, a prompt or anything else on the record.
    const tasksMod = await import(new URL('../../server/tasks.js', import.meta.url).href);
    const n = tasksMod.normalizeOrigin;
    check('an origin keeps its surface, detail and ids',
        n({ surface: 'topic', detail: 'overview', nodeId: 42, projectId: '7' }), { surface: 'topic', detail: 'overview', projectId: 7, nodeId: 42 });
    check('an unknown surface is no origin at all', n({ surface: 'Doppler Effect for Sound and Light' }), null);
    check('text in an id, an unknown detail and a smuggled title are dropped',
        n({ surface: 'topic', nodeId: 'Doppler', detail: 'my notes', title: 'Doppler', messageId: -3 }), { surface: 'topic' });
    check('the tutor is no longer a surface (it is the assistant now)', n({ surface: 'tutor', nodeId: 4 }), null);
    check('a job is only kept for the app\'s own work', [n({ surface: 'app', job: 'feed' }), n({ surface: 'assistant', job: 'feed' })],
        [{ surface: 'app', job: 'feed' }, { surface: 'assistant' }]);
    const { task } = tasksMod.createTask({ kind: 'widget', label: 'W', origin: { surface: 'assistant', messageId: 9 }, run: () => new Promise(() => { }) });
    const listed = tasksMod.listTasks().find(t => t.id === task.id);
    check('the dock\'s snapshot carries it', listed?.origin, { surface: 'assistant', messageId: 9 });
    tasksMod.cancelTask(task.id);
    const ext = tasksMod.registerExternal({ kind: 'feed', label: 'Your next lessons', origin: { surface: 'app', job: 'feed' }, cancel: () => { } });
    ext.setOrigin({ surface: 'app', job: 'feed', nodeId: 42, projectId: 7 });
    check('a job that walks many topics says which one it is on now',
        tasksMod.listTasks().find(t => t.id === ext.id)?.origin, { surface: 'app', job: 'feed', projectId: 7, nodeId: 42 });
    const stepOf = () => { const p = tasksMod.listTasks().find(t => t.id === ext.id).progress; return [p.message, p.messageKey ?? null, p.params ?? null]; };
    ext.update({ message: 'Page 2 of 9', messageKey: 'Page {{page}} of {{total}}', params: { page: 2, total: 9 } });
    check('a step keeps its key and values, for the dock to say in the interface language', stepOf(), ['Page 2 of 9', 'Page {{page}} of {{total}}', { page: 2, total: 9 }]);
    ext.update({ message: 'a line with no key' });
    check('…and a step without one does not keep the last step\'s', stepOf(), ['a line with no key', null, null]);
    ext.fail('model refused');
    check('…and the failure record carries it too', tasksMod.listTasks().find(t => t.id === ext.id)?.failure?.origin, { surface: 'app', job: 'feed', projectId: 7, nodeId: 42 });
}

// The record says where, in words, and its button goes there.
const settleLabels = async () => {
    const there = () => $$('[role=dialog]')[0]?.querySelector('[data-task-origin]');
    // Where it came from is asked for by name: a busy machine takes longer than one turn over it.
    for (let i = 0; i < 40 && (i < 1 || !there()); i++) await act(async () => { await new Promise(r => setTimeout(r, 30)); });
};
{
    // The widget from the report: built under an assistant answer, no project.
    globalThis.__pushTasks([]);
    act(() => { store.setState({ assistantOpen: false }); });
    globalThis.__pushTasks([runningTask({ id: 'o1', kind: 'widget', label: 'Wavefront crowding = Doppler shift', projectId: null, nodeId: null, origin: { surface: 'assistant', messageId: 12 } })]);
    routes.length = 0;
    await click(openButton());
    await settleLabels();
    let dialog = $$('[role=dialog]')[0];
    check('a widget built under an assistant answer says so', dialog?.textContent.includes('Started from the assistant.'), true);
    check('…and no longer says it came from nowhere', dialog?.textContent.includes('no screen it came from'), false);
    const openBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent.includes('Open the assistant'));
    check('…and offers to open the assistant', !!openBtn, true);
    await click(openBtn);
    check('…which opens the drawer and navigates nowhere', [store.getState().assistantOpen, routes], [true, []]);
    if ($$('[role=dialog]').length) escape();

    // The feed generator, on a named topic.
    globalThis.__pushTasks([]);
    globalThis.__pushTasks([runningTask({ id: 'o2', kind: 'feed', label: 'Your next lessons', projectId: 7, nodeId: null, origin: { surface: 'app', job: 'feed', projectId: 7, nodeId: 42 } })]);
    routes.length = 0;
    await click(openButton());
    await settleLabels();
    dialog = $$('[role=dialog]')[0];
    const said = dialog?.querySelector('[data-task-origin]')?.textContent ?? '';
    check('the feed generator says what it is preparing, by name',
        said, 'Prepared by the app for your feed: “Doppler Effect for Sound and Light”.');
    const studyBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent.includes("Open the topic's study feed"));
    await click(studyBtn);
    check('…and opens that topic\'s own stream', routes, ['/project/7/study/42']);
    if ($$('[role=dialog]').length) escape();

    // Pressed FROM that stream, the record offers no button to the page the
    // reader is already on: it would do nothing when pressed.
    window.history.pushState({}, '', '/project/7/study/42');
    await click(openButton());
    await settleLabels();
    dialog = $$('[role=dialog]')[0];
    check('…and offers no way to the page the reader is already on',
        [!!dialog, !!dialog?.querySelector('[data-task-go]'), dialog?.textContent.includes('Stop this task')], [true, false, true]);
    if ($$('[role=dialog]').length) escape();
    window.history.pushState({}, '', ELSEWHERE);

    // The same rule for every place that is a page, and for the drawer: does
    // the record offer its button when pressed from `path`?
    const offersGo = async (path, over, assistantOpen = false) => {
        window.history.pushState({}, '', path);
        globalThis.__pushTasks([]);
        act(() => { store.setState({ assistantOpen }); });
        globalThis.__pushTasks([runningTask(over)]);
        await click(openButton());
        const d = $$('[role=dialog]')[0];
        const offered = !!d?.querySelector('[data-task-go]');
        if ($$('[role=dialog]').length) escape();
        window.history.pushState({}, '', ELSEWHERE);
        act(() => { store.setState({ assistantOpen: false }); });
        return offered;
    };
    const quizOn42 = { kind: 'quiz', projectId: 7, nodeId: 42 };
    check('a topic\'s task pressed on that topic offers no button to it',
        [await offersGo('/project/7/tree/42', quizOn42), await offersGo('/project/7/tree/42/', quizOn42), await offersGo('/project/7/tree/43', quizOn42)],
        [false, false, true]);
    const embed = { kind: 'embed', projectId: null, nodeId: null };
    check('a settings panel counts only under its own section',
        [await offersGo('/settings', embed, false), await offersGo('/settings#jobs', embed), await offersGo('/settings#ai', embed)],
        [true, false, true]);
    const planner = { kind: 'today_chat', projectId: null, nodeId: null };
    check('"Open the assistant" is offered only while the drawer is shut',
        [await offersGo(ELSEWHERE, planner, false), await offersGo(ELSEWHERE, planner, true)], [true, false]);
    const bulk = { kind: 'bulk', projectId: 7, nodeId: null };
    check('a project\'s task counts on that project\'s dashboard only',
        [await offersGo('/project/7/dashboard', bulk), await offersGo('/project/7/tree/42', bulk)], [false, true]);
    const atlas = { kind: 'atlas', projectId: null, nodeId: null };
    check('a page with no section counts on that page only',
        [await offersGo('/atlas', atlas), await offersGo('/atlas#x', atlas), await offersGo(ELSEWHERE, atlas)], [false, false, true]);
    check('a section\'s own sub-anchor still counts as that section',
        [await offersGo('/settings#jobs/embeddings', embed), await offersGo('/settings#jobsx', embed)], [false, true]);
    check('a creation run is offered even from the projects page',
        await offersGo('/projects', { kind: 'create_project', projectId: null, nodeId: null }), true);

    // Back or Forward while the record is open moves the reader without
    // closing it; the button follows where they now are.
    window.history.pushState({}, '', '/project/7/tree/43');
    globalThis.__pushTasks([]);
    globalThis.__pushTasks([runningTask(quizOn42)]);
    await click(openButton());
    const goShown = () => !!$$('[role=dialog]')[0]?.querySelector('[data-task-go]');
    const before = goShown();
    window.history.pushState({}, '', '/project/7/tree/42');
    await act(() => window.dispatchEvent(new window.PopStateEvent('popstate')));
    check('the record\'s button follows Back/Forward while it is open', [before, goShown()], [true, false]);
    if ($$('[role=dialog]').length) escape();
    window.history.pushState({}, '', ELSEWHERE);

    // One address per page: where the record's button goes is the address its
    // "already here" check compares, for every kind and both id shapes.
    const { taskPlace: placeOf, placeRoute: routeOf } = globalThis.__place;
    const drift = [];
    for (const kind of [...serverKinds].sort()) {
        for (const ids of [{ projectId: 7, nodeId: 42 }, { projectId: null, nodeId: null }]) {
            const t = runningTask({ kind, ...ids });
            const place = placeOf(t);
            const want = place ? routeOf(place) : null;
            if (!want) continue;
            const got = (await press({ kind, ...ids })).routes;
            if (JSON.stringify(got) !== JSON.stringify([want])) drift.push(`${kind} ${ids.projectId}: ${got} vs ${want}`);
        }
    }
    check('every page place is reached by the address the record compares', drift, []);

    // The row is ONE control plus its ✕, and the control says it opens a dialog.
    globalThis.__pushTasks([]);
    globalThis.__pushTasks([runningTask(quizOn42)]);
    const chipEl = openButton()?.parentElement;
    check('a running task\'s row holds exactly two buttons: open and ✕',
        chipEl ? [...chipEl.querySelectorAll('button')].length : -1, 2);
    check('the chip button announces a dialog', openButton()?.getAttribute('aria-haspopup'), 'dialog');

    // A failure that came with no report opens the record, which carries the
    // error text, rather than a press that opens nothing.
    globalThis.__pushTasks([]);
    const lostAt = ago(1000);
    globalThis.__pushTasks([task({ id: 'o4', kind: 'quiz', label: 'Lost one', status: 'error', error: 'the model went away', failure: null, finishedAt: lostAt })]);
    await click(openButton());
    dialog = $$('[role=dialog]')[0];
    check('a failure with no report opens the record with its error',
        [!!dialog, !!dialog?.textContent.includes('the model went away')], [true, true]);
    if ($$('[role=dialog]').length) escape();
    // Its report can arrive on a later snapshot with nothing else changed; the
    // chip must re-render, or the press keeps opening the record.
    globalThis.__pushTasks([task({ id: 'o4', kind: 'quiz', label: 'Lost one', status: 'error', error: 'the model went away', failure: { stage: 'generate', summary: 'Gone', detail: '', fixes: [] }, finishedAt: lostAt })]);
    check('a report arriving later turns the chip into "Why … failed"',
        !!$$('button').find(b => (b.getAttribute('aria-label') || '').startsWith('Why')), true);
    globalThis.__pushTasks([]);

    // A drawing repaired inside a topic's Overview goes back to the topic.
    check('an Overview repair opens its topic',
        (await press({ kind: 'visual', projectId: 7, nodeId: 42, origin: { surface: 'topic', detail: 'overview', projectId: 7, nodeId: 42 } })).routes,
        ['/project/7/tree/42']);

    // A failure says where it came from as well, and goes back there.
    globalThis.__pushTasks([]);
    act(() => { store.setState({ assistantOpen: false }); });
    globalThis.__pushTasks([task({
        id: 'o3', kind: 'widget', label: 'Wavefront crowding', status: 'error', error: 'failed', projectId: null, nodeId: null,
        origin: { surface: 'assistant' },
        failure: {
            kind: 'widget', label: 'Wavefront crowding', at: Date.now() - 5000, message: 'The build is not an HTML document.',
            origin: { surface: 'assistant' }, phase: null, lastMessage: null, model: 'm', provider: 'p', endpoint: null,
            httpStatus: null, code: null, elapsedMs: 1000, produced: { contentChars: 10, thinkingChars: 0 }, causes: [], stack: null,
            responseBody: null, rawResponse: null,
        },
    })]);
    await click($$('button').find(b => (b.getAttribute('aria-label') || '').startsWith('Why')));
    const failDialog = $$('[role=dialog]')[0];
    check('the failure record says where the failed task came from', failDialog?.textContent.includes('Started from the assistant.'), true);
    const back = failDialog && [...failDialog.querySelectorAll('button')].find(b => b.textContent.includes('Open the assistant'));
    await click(back);
    check('…and its button goes back there', store.getState().assistantOpen, true);
    if ($$('[role=dialog]').length) escape();

    // A question that failed stands under itself in the open chat; the bar says it once that is closed.
    const asked = { message: 'x', kind: 'today_chat', label: 'What is a schema?', at: Date.now() - 5000 };
    globalThis.__pushTasks([task({ id: 'o5', kind: 'today_chat', label: asked.label, status: 'error', error: 'x', projectId: null, nodeId: null, failure: asked })]);
    const inBar = () => $$('[data-dock]').some(b => b.textContent.includes(asked.label));
    const whileOpen = inBar();
    act(() => { store.setState({ assistantOpen: false }); });
    check('a failed question is in the bar only while the assistant is closed', [whileOpen, inBar()], [false, true]);
    globalThis.__pushTasks([]);
}

console.log('\n--- a snapshot that says nothing new ---------------------------------');
// Four snapshots a second arrive while a model writes, each parsed into new
// objects. What did not move keeps its object, and a list where nothing moved
// is not written at all.
{
    const copy = (v) => JSON.parse(JSON.stringify(v));
    const at = (content) => ({ percent: null, content, thinking: 0, phase: '', message: '' });
    const running = task({ id: 's1', kind: 'today_chat', status: 'running', finishedAt: null, meta: { conversationId: 7 }, progress: at(10) });
    const waiting = task({ id: 's2', kind: 'short_course', status: 'queued', finishedAt: null, progress: at(0) });
    globalThis.__pushTasks([running, waiting]);
    let writes = 0;
    const stop = store.subscribe(() => { writes++; });
    const first = store.getState().aiTasks;
    globalThis.__pushTasks(copy([running, waiting]));
    check('the same list again writes nothing', [writes, store.getState().aiTasks === first], [0, true]);
    const moved = { ...running, progress: at(25) };
    globalThis.__pushTasks(copy([moved, waiting]));
    const second = store.getState().aiTasks;
    check('progress on one task is written once', [writes, second[0].progress.content], [1, 25]);
    check('...and the other keeps its object', second[1] === first[1], true);
    const { taskStateKey } = globalThis.__taskList;
    check('counting up does not move the state key', taskStateKey(first, 'today_chat'), taskStateKey(second, 'today_chat'));
    globalThis.__pushTasks(copy([waiting, moved]));
    check('a new order is a change', store.getState().aiTasks.map(t => t.id), ['s2', 's1']);
    globalThis.__pushTasks(copy([waiting, { ...moved, status: 'done', finishedAt: ago(0) }]));
    check('a finished task moves the key', taskStateKey(store.getState().aiTasks, 'today_chat'), 's1:done:7');
    check('...of its own kind only', taskStateKey(store.getState().aiTasks, 'short_course'), 's2:queued:');
    globalThis.__pushTasks(copy([waiting]));
    check('a task that left is gone', store.getState().aiTasks.map(t => t.id), ['s2']);
    stop();
    globalThis.__pushTasks([]);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
