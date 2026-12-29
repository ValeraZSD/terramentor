// tools/toast-gates.mjs — how long a notification lives, and what keeps it alive.
//
// Run:  node tools/toast-gates.mjs          (the working tree)
//       node tools/toast-gates.mjs --head   (HEAD's store and Toast, to watch the
//                                            cases fail on the pre-fix code)
//
// WHY. A toast that vanishes after 4 s whatever it said fails the reader. An error that explains why a save did not happen is the one
// message the learner must be able to finish reading — and to copy from, which
// means getting a pointer or the keyboard onto it — and a 4 s clock gave a
// second-language reader no time to do either.
//   - an error lives 8 s, anything else 4 s;
//   - the countdown stops while the toast is hovered OR holds focus, and resumes
//     with what was left (never a blink) once neither is true;
//   - an identical toast still collapses into the first and restarts its clock,
//     and a bump during a hover does not start a clock under the pointer.
// The REAL store and the REAL ToastContainer are bundled into jsdom; time is a
// virtual clock installed after the bundle loads (React's scheduler captured the
// real timers at load and keeps them), so a case advances it by hand.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const HEAD = process.argv.includes('--head');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

const headFiles = {
    name: 'head-files',
    setup(build) {
        if (!HEAD) return;
        build.onLoad({ filter: /[\\/]src[\\/](store\.ts|components[\\/]Toast\.tsx)$/ }, (args) => {
            const rel = args.path.slice(root.length + 1).replace(/\\/g, '/');
            return {
                contents: execFileSync('git', ['show', `HEAD:${rel}`], { cwd: root, encoding: 'utf8' }),
                loader: rel.endsWith('.tsx') ? 'tsx' : 'ts',
            };
        });
    },
};
const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import { useStore } from './src/store'; import { setDeviceReplies } from './src/api';
            import ToastContainer from './src/components/Toast';
            import { createElement, act } from 'react'; import { createRoot } from 'react-dom/client';
            const mount = (el) => {
                const root = createRoot(el);
                act(() => root.render(createElement(ToastContainer)));
                return root;
            };
            window.__gate = { useStore, setDeviceReplies, mount, act };`,
        resolveDir: root, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [headFiles],
})).outputFiles[0].text;

/** A fresh store, a mounted container and a virtual clock. `advance(ms)` fires what falls due. */
function fresh() {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only' });
    const w = dom.window;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.eval(bundle);
    const { useStore, mount, act } = w.__gate;
    const root = mount(w.document.getElementById('root'));

    let now = 1_000_000, seq = 0;
    const timers = new Map();
    w.Date.now = () => now;
    w.setTimeout = (fn, ms = 0) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; };
    w.clearTimeout = (id) => { timers.delete(id); };
    const advance = (ms) => {
        const end = now + ms;
        for (;;) {
            let next = null;
            for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next.t.at)) next = { id, t };
            if (!next) break;
            timers.delete(next.id);
            now = Math.max(now, next.t.at);
            act(() => next.t.fn());
        }
        now = end;
    };
    const fire = (el, type, init = {}) => act(() => { el?.dispatchEvent(new w.MouseEvent(type, { bubbles: true, cancelable: true, relatedTarget: null, ...init })); });
    return {
        w, act, advance, pending: () => timers.size,
        add: (type, message, details) => act(() => useStore.getState().addToast(type, message, details)),
        toasts: () => useStore.getState().toasts,
        has: (message) => useStore.getState().toasts.some(t => t.message === message),
        // The box the pointer is over: the live region's child, the card itself.
        card: () => w.document.querySelector('[role="alert"], [role="status"]')?.firstElementChild,
        hover: (el) => fire(el, 'mouseover'),
        unhover: (el) => fire(el, 'mouseout'),
        focus: (el) => act(() => { el?.focus(); }),
        blur: (el) => act(() => { el?.blur(); }),
        dismissButton: () => w.document.querySelector('button[aria-label="Dismiss notification"]'),
        unmount: () => { act(() => root.unmount()); w.close(); },
    };
}

// ---------------------------------------------------------------------------
section('how long a toast lives depends on what it says');
{
    const s = fresh();
    s.add('success', 'Saved'); s.add('info', 'FYI'); s.add('error', 'Could not save');
    s.advance(3900);
    check('at 3.9 s all three are still up', s.has('Saved') && s.has('FYI') && s.has('Could not save'));
    s.advance(200);
    check('a success is gone at 4 s', !s.has('Saved'));
    check('an info is gone at 4 s', !s.has('FYI'));
    check('an error is still up at 4.1 s', s.has('Could not save'));
    s.advance(3800);
    check('an error is still up at 7.9 s', s.has('Could not save'));
    s.advance(200);
    check('an error is gone at 8.1 s', !s.has('Could not save'));
    s.unmount();
}
{
    const s = fresh();
    s.add('error', 'Failed to create item', 'SQLITE_CONSTRAINT: a long reason');
    s.advance(5000);
    check('an error that carries details lives as long as any error', s.has('Failed to create item'));
    s.advance(3100);
    check('…and goes at 8 s', !s.has('Failed to create item'));
    s.unmount();
}

section('a hovered toast does not count down');
{
    const s = fresh();
    s.add('success', 'Saved');
    s.advance(3000);
    s.hover(s.card());
    s.advance(60_000);
    check('a minute under the pointer and it is still there', s.has('Saved'));
    s.unmount();
}
{
    const s = fresh();
    s.add('error', 'Could not save');
    s.advance(7500);
    s.hover(s.card());
    s.advance(30_000);
    s.unhover(s.card());
    s.advance(1400);
    check('after the pointer leaves, what was left is given back (not a blink)', s.has('Could not save'));
    s.advance(300);
    check('…and then it goes', !s.has('Could not save'));
    s.unmount();
}
{
    const s = fresh();
    s.add('success', 'Saved');
    s.advance(1000);
    s.hover(s.card()); s.unhover(s.card());
    s.advance(2900);
    check('a quick hover does not reset the clock: 1 s + 2.9 s and it is still up', s.has('Saved'));
    s.advance(700);
    check('…and gone once the original 4 s has passed', !s.has('Saved'));
    s.unmount();
}

section('a toast holding keyboard focus does not count down');
{
    const s = fresh();
    s.add('success', 'Saved');
    s.advance(3000);
    s.focus(s.dismissButton());
    s.advance(60_000);
    check('focus on its dismiss button keeps it up', s.has('Saved'));
    s.blur(s.dismissButton());
    s.advance(1600);
    check('focus leaving lets it finish', !s.has('Saved'));
    s.unmount();
}
{
    const s = fresh();
    s.add('success', 'Saved');
    s.focus(s.dismissButton());
    s.hover(s.card());
    s.unhover(s.card());
    s.advance(60_000);
    check('the pointer leaving while focus is still inside does not restart the clock', s.has('Saved'));
    s.blur(s.dismissButton());
    s.advance(4100);
    check('…it resumes when focus leaves too', !s.has('Saved'));
    s.unmount();
}

section('an identical toast still collapses into the first and restarts its clock');
{
    const s = fresh();
    s.add('success', 'Saved', '20 topics moved.');
    s.advance(3000);
    s.add('success', 'Saved', '2 topics moved.');
    check('one toast, counted twice, that says what the newest one did', s.toasts().length === 1 && s.toasts()[0].count === 2 && s.toasts()[0].details === '2 topics moved.', JSON.stringify(s.toasts()));
    s.advance(3000);
    check('the bump restarted the clock (6 s in, still up)', s.has('Saved'));
    s.advance(1100);
    check('…and it ends 4 s after the bump', !s.has('Saved'));
    s.unmount();
}
{
    const s = fresh();
    s.add('error', 'Could not save');
    s.advance(2000);
    s.hover(s.card());
    s.advance(5000);
    s.add('error', 'Could not save');
    s.advance(60_000);
    check('a duplicate arriving under the pointer does not start a clock beneath it', s.has('Could not save') && s.toasts()[0].count === 2);
    s.unhover(s.card());
    s.advance(7900);
    check('after the pointer leaves the bump\'s full 8 s is there', s.has('Could not save'));
    s.advance(300);
    check('…and it ends', !s.has('Could not save'));
    s.unmount();
}

section('dismissing leaves nothing behind');
{
    const s = fresh();
    s.add('success', 'Saved');
    s.hover(s.card());
    s.act(() => s.dismissButton()?.click());
    check('the toast is gone', s.toasts().length === 0);
    check('and no timer is left to remove a later one early', s.pending() === 0, `${s.pending()} pending`);
    s.add('success', 'Saved');
    s.advance(3900);
    check('an identical toast added afterwards gets its own full 4 s', s.has('Saved'));
    s.unmount();
}

section('a course moved to another view says where, by name, and Undo brings it back');
{
    const s = fresh();
    let row = { id: 7, name: 'Lenses', status: 'active', icon: 'book', color: '#5dac7a', description: '' };
    let links = [], down = false, downAfter = false;
    const wrote = [];
    const { useStore } = s.w.__gate;
    s.w.Headers = Headers;
    s.w.fetch = async (url, init = {}) => {
        const body = init.body ? JSON.parse(init.body) : null;
        if (body) { wrote.push(body); down ||= downAfter; if (downAfter) useStore.setState(s => ({ projects: s.projects.map(p => ({ ...p, name: 'Optics' })) })); }
        else if (down) throw new TypeError('Failed to fetch');
        if (/projects\/7$/.test(url)) row = { ...row, ...body };
        if (/resources$/.test(url) && body) links = [{ id: 3, ...body }];
        const json = /title$/.test(url) ? { ...links[0], title: 'How lenses bend light' } : /resources/.test(url) ? (body ? links[0] : links) : /projects\/7$/.test(url) ? row : [row];
        return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => json, text: async () => JSON.stringify(json) };
    };
    const run = (fn) => s.act(async () => { await fn(); for (let i = 0; i < 9; i++) await new Promise(r => setImmediate(r)); });
    const press = (label) => run(() => [...s.w.document.querySelectorAll('button')].find(b => b.textContent.trim() === label)?.click());
    const change = (updates) => run(() => useStore.getState().updateProject(7, updates));
    useStore.setState({ projects: [row], selectedNodeId: 5 });
    for (const [to, says] of [['archived', '"Lenses" moved to Archived'], ['completed', '"Lenses" moved to Finished']]) {
        await change({ status: to });
        s.advance(7000);
        check(`${says}, and there is time to press Undo`, s.has(says) && row.status === to, JSON.stringify(s.toasts()));
        await press('Undo');
        check('…and Undo puts it back, writing nothing else', row.status === 'active' && JSON.stringify(wrote.at(-1)) === '{"status":"active"}' && useStore.getState().projects[0].status === 'active', JSON.stringify(wrote));
        s.act(() => useStore.setState({ toasts: [] }));
    }
    await change({ status: 'archived' });
    row = { ...row, status: 'completed' };   // in another window: this one has not heard
    const before = wrote.length;
    await press('Undo');
    check('a course moved again since is left where it is', wrote.length === before, JSON.stringify(wrote));
    for (const only of [false, true]) {
        const old = { ...row, status: 'completed' };
        s.act(() => useStore.setState({ toasts: [], projects: [old] }));
        await change({ status: 'archived' });
        down = true;
        if (only) s.w.__gate.setDeviceReplies(async () => ({ ok: true, status: 200, headers: new Headers({ 'x-study-engine': 'only' }), json: async () => [old] }));
        await press('Undo');
        s.w.__gate.setDeviceReplies(null);
        down = false;
        check(`…and so is one that may have been, when ${only ? "only this device's older copy answers" : 'the list cannot be read'}`, JSON.stringify(wrote.at(-1)) === '{"status":"archived"}' && useStore.getState().projects[0].status === 'archived', JSON.stringify([wrote.at(-1), useStore.getState().projects]));
    }
    s.act(() => useStore.setState({ toasts: [] }));
    await change({ status: 'completed' });
    downAfter = true;
    await press('Undo');
    down = downAfter = false;
    check('an Undo that was saved shows, though the list cannot be read after it, and a name saved meanwhile stays', row.status === 'archived' && useStore.getState().projects[0].status === 'archived' && useStore.getState().projects[0].name === 'Optics', JSON.stringify(useStore.getState().projects));
    s.act(() => useStore.setState({ toasts: [] }));
    await change({ name: 'Lenses and light' });
    await change({});
    check('a new name shows on the card, and a form saved as it was opened changed nothing: no notice', s.toasts().length === 0 && row.name === 'Lenses and light', JSON.stringify(s.toasts()));
    await change({ content_language: 'nl' });
    check('a change the card does not show is said by the course\'s name', s.has('Changes to "Lenses and light" saved'), JSON.stringify(s.toasts()));
    await run(() => useStore.getState().createResource({ node_id: 5, title: 'optics.example', url: 'https://optics.example/a' }, { nameByPage: true }));
    check('a pasted link stands by its site\'s name, then its page\'s', wrote.at(-1)?.title === 'optics.example' && useStore.getState().resources[0]?.title === 'How lenses bend light', JSON.stringify(useStore.getState().resources));
    s.unmount();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
