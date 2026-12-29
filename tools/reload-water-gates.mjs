#!/usr/bin/env node
/**
 * "Reload" on the update card, behind water.
 *
 *   1. The water's own time runs on across the page change: no jump in how far
 *      it has drifted, nor in how fast.
 *   2. What lies over the page (src/reloadWater/film.ts), on the page that is
 *      left and on the one that comes: what a long wait says and when, that a
 *      line stays long enough to be read, who has the keys and the focus, and
 *      that a record nobody finished covers nothing.
 *   3. The decisions (src/utils/reloadWater.ts): ONE load, and only from a
 *      server that is there. Away, answering 5xx or gone between two questions,
 *      nothing is loaded, and the page comes back as it was.
 *   4. `/reload-water.js` is one plain script that runs before the app does.
 *
 * The graphics are a stand-in (no WebGL here); times are the test's own clock.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM, VirtualConsole } from 'jsdom';
import { buildReloadWater } from './lib/reloadWater.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (name, good, detail = '') => {
    if (good) { pass++; console.log(`  ok    ${name}`); } else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};
const check = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const scratch = mkdtempSync(join(tmpdir(), 'reload-water-gates-'));
const realTimeout = globalThis.setTimeout, realNow = Date.now;
/** Everything that needs no time. */
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };

/** A clock that stands still until it is moved, from one due timer to the next. */
function handClock(at) {
    let now = at, timers = [], id = 0;
    return {
        now: () => now,
        setTimeout: (fn, ms = 0, ...a) => { timers.push({ id: ++id, at: now + Math.max(0, ms || 0), run: () => fn(...a) }); return id; },
        clearTimeout: (which) => { timers = timers.filter((t) => t.id !== which); },
        setInterval(fn, ms) {
            const mine = ++id, again = () => { timers.push({ id: mine, at: now + ms, run: () => { again(); fn(); } }); };
            again();
            return mine;
        },
        async to(until, done = () => false) {
            for (;;) {
                await settle();
                if (done()) return true;
                const next = timers.reduce((a, b) => (!a || b.at < a.at ? b : a), null);
                if (!next || next.at > until) { now = Math.max(now, until); return false; }
                timers = timers.filter((t) => t !== next);
                now = Math.max(now, next.at);
                next.run();
            }
        },
    };
}

console.log('--- 1. the water runs on across the page change ---');
{
    const outfile = join(scratch, 'clock.mjs');
    await build({ entryPoints: [join(root, 'src/reloadWater/clock.ts')], outfile, bundle: true, format: 'esm', logLevel: 'silent' });
    const { START, HELD, flowAt, rateAt, turn } = await import(pathToFileURL(outfile).href);
    const held = turn(START, 1.1, HELD, .15), on = turn(held, 1.27, 1, .5);
    const at = (t) => (t < 1.1 ? START : t < 1.27 ? held : on), near = (a, b) => Math.abs(a - b) < 1e-9;
    ok('each page takes over at the same place and speed', near(flowAt(START, 1.1), flowAt(held, 1.1)) && near(rateAt(START, 1.1), rateAt(held, 1.1)) && near(flowAt(held, 1.27), flowAt(on, 1.27)) && near(rateAt(held, 1.27), rateAt(on, 1.27)));
    let worst = 0, back = false;
    for (let t = .5; t < 3; t += 1 / 60) {
        const step = flowAt(at(t + 1 / 60), t + 1 / 60) - flowAt(at(t), t);
        back ||= step <= 0;
        worst = Math.max(worst, step * 60);
    }
    ok('it never stands, turns back or runs faster than it did', !back && worst < 1 + 1e-6, `fastest ${worst}`);
    ok('what it says of its speed is how fast it goes', [1.15, 1.2, 1.4, 1.9].every((t) => Math.abs((flowAt(at(t), t + 1e-5) - flowAt(at(t), t - 1e-5)) / 2e-5 - rateAt(at(t), t)) < 1e-3));

    // The soonest a page can change, and the 160 ms its last picture may stand there.
    const pour = join(scratch, 'pour.mjs');
    await build({ entryPoints: [join(root, 'src/components/welcome/water/pour.ts')], outfile: pour, bundle: true, format: 'esm', logLevel: 'silent' });
    const { pourIn, pourOut, POUR } = await import(pathToFileURL(pour).href);
    for (const [name, asp] of [['computer', 1.6], ['phone', .46]]) {
        const [a, b] = [.92, 1.08].map((t) => pourIn(t, { x: .05, y: .88, w: .045, h: .025, r: .01 }, asp));
        ok(`on a ${name} it does not turn darker in one step there`, Math.abs(a.deep - b.deep) < .1 && a.dp === b.dp, `${a.deep} to ${b.deep}`);

        // One tongue leads, and no two are level: side by side they are legs.
        const falling = Array.from({ length: 33 }, (_, n) => pourIn(.06 + n * .02, { x: .05, y: .88, w: .045, h: .025, r: .01 }, asp));
        const midway = [.22, .28, .34].map((t) => pourIn(t, { x: .05, y: .88, w: .045, h: .025, r: .01 }, asp).J.map((j) => j[1]).sort((p, q) => p - q));
        ok(`on a ${name} one tongue leads and the others follow, each at its own height`, midway.every(([p, q, r]) => q - p > .06 && r - q > .02), midway.map((l) => l.map((y) => y.toFixed(2)).join('/')).join(' '));
        ok(`on a ${name} each gets thinner towards its end once it is on its way`, [.28, .36, .44].every((t) => pourIn(t, { x: .05, y: .88, w: .045, h: .025, r: .01 }, asp).J.every(([, y, end, root]) => y > .7 || root > end * 1.8)), JSON.stringify(pourIn(.36, { x: .05, y: .88, w: .045, h: .025, r: .01 }, asp).J));
        ok(`on a ${name} each falls faster and faster`, [0, 1, 2].every((k) => { const y = falling.map((f) => f.J[k][1]); return y.at(-1) < .3 && y.every((v, n) => n < 2 || y[n - 2] >= .88 || v - y[n - 1] < y[n - 1] - y[n - 2] - 1e-5); }));
        // It is poured, not blown up: it opens to the width of the page while it is still high, and then one front runs down.
        const reach = (t) => { const f = pourIn(t, { x: .05, y: .88, w: .045, h: .025, r: .01 }, asp); return { top: f.B[1] + f.E[3], front: f.B[1] - f.E[2], left: .05 - f.E[0], right: .05 + f.E[1] }; };
        const wide = reach(.4);
        ok(`on a ${name} it is as wide as the page while its front is still high`, wide.left < -asp / 2 && wide.right > asp / 2 && wide.top > 1 && wide.front > .25, JSON.stringify(wide));
        const fronts = falling.map((_, n) => reach(.06 + n * .02).front);
        ok(`on a ${name} the front only goes down, and past the lower edge`, fronts.every((y, n) => !n || y < fronts[n - 1]) && fronts.at(-1) < 0);
        const first = pourIn(0,{ x: .05, y: .88, w: .045, h: .025, r: .01 }, asp);
        ok(`on a ${name} the first picture has a size to divide by`, first.E.every((e) => e > 0) && first.size > 0 && first.size < .001, JSON.stringify(first.E));
        ok(`on a ${name} there is nothing of them before the press`, first.J.every((j) => j[2] < .002 && j[3] < .002));
        const rises = falling.map((f) => f.sink - f.D[1]);
        ok(`on a ${name} the water runs down inside and leaves the mark to rise`, rises.every((y, n) => !n || y >= rises[n - 1] - 1e-9) && falling[0].D[1] < -.2 && pourIn(1, { x: .05, y: .88, w: .045, h: .025, r: .01 }, asp).D[1] === 0);
    }

    // Leaving: the mark (a tenth of the page from its middle to its rim) goes down with the water, and the edge never cuts it.
    const roof = [], way = [];
    for (let x = 0; x < POUR.leave; x += .01) {
        const f = pourOut(x, true), line = f.stand + f.B[1] + .05, mark = .56 + f.sink - f.D[1];
        way.push(mark);
        if (mark > -.1) roof.push(line - mark - .1);
    }
    ok('the mark leaves whole, under the edge of the water', Math.min(...roof) > .08, `${Math.min(...roof)}`);
    ok('it only ever goes down, and is off the page at the end', way.every((y, i) => !i || y <= way[i - 1] + 1e-9) && way.at(-1) < -.1, `${way.at(-1)}`);
}

console.log('\n--- 2. what lies over the page ---');
const FILM = (await build({
    entryPoints: [join(root, 'src/reloadWater/film.ts')], bundle: true, write: false, format: 'iife', target: 'es2020', logLevel: 'silent',
    plugins: [{
        name: 'no-webgl', setup(b) {
            b.onResolve({ filter: /water\/scene$/ }, (a) => ({ path: a.path, namespace: 'stub' }));
            b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
                contents: `export const Water = { in: (canvas) => window.__noWebGL ? null : ({ canvas, ready: () => !window.__lost, place() {}, resize() {}, colours() {}, dispose() {},
                    cost: () => window.__cost ?? 1, draw: (m) => { window.__drawn.push({ ...m }); } }) };`,
            }));
        },
    }],
})).outputFiles[0].text;
const KEY = 'terramentor:reload-water';
const LINES = { still: 'Still updating', long: 'Taking longer.', again: 'Try again', label: 'Loading the new version' };
const T0 = Date.UTC(2026, 0, 5, 9);
/** A page with the film's script run in it. `kept`: what the page before left in this tab. */
function page({ kept = null, at = T0, globals = {}, first = () => { } } = {}) {
    const loads = [], quiet = new VirtualConsole();
    // jsdom loads no page: that it was asked to is what it reports
    quiet.on('jsdomError', (e) => { if (/navigation/.test(e.message)) loads.push(e.message); });
    const dom = new JSDOM('<!doctype html><html style="font-family: Page Font"><head></head><body><div id="root"><button id="reload">Reload</button><input id="field"></div></body></html>', { url: 'http://app.test/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: quiet });
    const w = dom.window, clock = handClock(at);
    Object.assign(w, { __drawn: [], setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, setInterval: clock.setInterval, clearInterval: clock.clearTimeout, requestAnimationFrame: (f) => clock.setTimeout(() => f(clock.now() - at), 1000 / 60), cancelAnimationFrame: clock.clearTimeout }, globals);
    w.Date.now = clock.now;
    w.console.warn = () => { };
    Object.defineProperty(w.performance, 'timeOrigin', { value: at, configurable: true });
    Object.defineProperty(w.performance, 'now', { value: () => clock.now() - at, configurable: true });
    if (kept) w.sessionStorage.setItem(KEY, typeof kept === 'string' ? kept : JSON.stringify(kept));
    first(w);
    w.eval(FILM);
    const doc = w.document, film = w.terramentorReload, over = () => doc.querySelector('[data-reload-water]');
    const shown = (el) => !!el && !el.hidden && el.style.opacity === '1';
    return {
        w, doc, film, over, clock, loads,
        /** Seconds from this page's start. */
        to: (s, done) => clock.to(at + s * 1000, done),
        line: () => { const o = over(), words = o?.querySelector('[role=status]'); return [shown(words) ? words.textContent : '', shown(o?.querySelector('button:not([aria-hidden])')) ? 'button' : ''].filter(Boolean).join(' + '); },
        again: () => over().querySelector('button:not([aria-hidden])'),
        record: () => JSON.parse(w.sessionStorage.getItem(KEY) || 'null'),
        key(key) { const e = new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }); (doc.activeElement ?? doc.body).dispatchEvent(e); return e; },
        close: () => w.close(),
    };
}
/** The Reload button pressed on a page whose water is ready. */
async function pressed(options) {
    const p = page(options), heard = [];
    p.film.ready(true, true);
    await p.to(.2);
    p.doc.getElementById('reload').focus();
    let covered = 0;
    const from = p.clock.now();
    p.since = (s, done) => p.clock.to(from + s * 1000, done);
    if (p.film.able) void p.film.start({ button: p.doc.getElementById('reload'), lines: LINES, again: () => heard.push('again'), stop: () => heard.push('stop') }).then(() => { covered = (p.clock.now() - from) / 1000; });
    await settle();
    return Object.assign(p, { heard, covered: () => covered });
}
{
    const p = await pressed();
    ok('the press covers the page, and says to a screen reader what it is', p.film.active && p.over()?.getAttribute('aria-label') === LINES.label && p.over().getAttribute('aria-modal') === 'true');
    ok('the page underneath is out of reach, and the focus is on what covers it', p.doc.getElementById('root').inert === true && p.doc.activeElement === p.over());
    await p.since(1.2);
    ok('covered within the second', p.covered() > .8 && p.covered() < 1, String(p.covered()));
    let through = 0;
    p.doc.addEventListener('keydown', () => through++);
    p.key('k'); const tab = p.key('Tab');
    ok('a shortcut of the page does nothing under it, and Tab stays', through === 0 && tab.defaultPrevented);
    await p.since(2.9 + .86);
    check('three seconds are quiet', p.line(), '');
    await p.since(3.2 + .86);
    check('then it says it is still at it', p.line(), LINES.still);
    await p.since(10.6 + .86);
    check('after ten, that it takes longer, with something to press', p.line(), `${LINES.long} + button`);
    ok('...which Tab reaches', !p.key('Tab').defaultPrevented);
    p.again().focus();
    p.again().click();
    await p.since(10.6 + .86 + .4);
    check('Try again asks again, under the same water', [p.heard, p.line(), p.film.active], [['again'], '', true]);
    ok('...without losing the focus to the page', p.doc.activeElement === p.over());
    await p.since(10.6 + .86 + 2.8);
    check('...and the wait begins anew', p.line(), '');
    await p.since(10.6 + .86 + 3.4);
    check('......with the same words', p.line(), LINES.still);
    p.key('Escape');
    check('Escape is heard', p.heard, ['again', 'stop']);
    void p.film.leave();
    const lineWent = await p.since(20, () => p.line() === '');
    ok('a line that has just come is not snatched away', lineWent && p.clock.now() - (T0 + 200) >= (10.6 + .86 + 3) * 1000 + 1000);
    await p.since(20, () => !p.film.active);
    ok('it leaves the page as it was, with the focus back on the button', !p.over() && p.doc.getElementById('root').inert === false && p.doc.activeElement?.id === 'reload' && p.record() === null);
    p.close();
}
const loadedAfter = async (seconds, load = .15) => {
    const before = await pressed();
    await before.since(seconds);
    await Promise.all([before.film.carry(), before.since(seconds + 1, () => before.record()?.loads === 1)]);
    const wasSaying = before.line(), last = before.w.__drawn.at(-1), at = before.clock.now(), kept = before.w.sessionStorage.getItem(KEY);
    before.close();
    const after = page({ kept, at: at + load * 1000 });
    return { after, wasSaying, last, kept: JSON.parse(kept), at };
};
{
    const { after: p, last } = await loadedAfter(1.1);
    ok('the page after is covered before anything else of it runs', p.film.active && !!p.over() && p.w.__drawn.length > 0);
    ok('...by the same water, a moment on', p.w.__drawn[0].t > last.t && p.w.__drawn[0].t - last.t < .3 && p.w.__drawn[0].flow > last.flow && p.w.__drawn[0].flow - last.flow < .8 * (p.w.__drawn[0].t - last.t), JSON.stringify([last, p.w.__drawn[0]]));
    ok('...in the font of the page before', /Page Font/.test(p.over().style.fontFamily));
    ok('...and that page is out of reach', p.doc.getElementById('root').inert === true);
    let left = false;
    void p.film.leave().then(() => { left = true; });
    await p.to(3, () => left);
    ok('told the app is there, it goes and leaves nothing behind', left && !p.over() && !p.doc.getElementById('root').inert && p.record() === null);
    const flows = p.w.__drawn.map((m) => m.flow), steps = flows.slice(1).map((f, i) => f - flows[i]);
    ok('...without a jump on its way', steps.every((s) => s >= 0 && s < 1.05 / 60), String(Math.max(...steps)));
    p.close();
}
{
    const { after: p, wasSaying } = await loadedAfter(6);
    check('a line goes on over the new page', [wasSaying, p.line()], [LINES.still, LINES.still]);
    void p.film.leave();
    await p.to(.1);
    check('...and its second is not counted again there', p.line(), '');
    p.close();
}
{
    // the page came, and its app does not: the server went away again
    const { after: p } = await loadedAfter(1.1);
    const asked = [], worker = new EventTarget();
    Object.defineProperty(p.w.navigator, 'serviceWorker', { value: worker, configurable: true });
    let there = false;
    p.w.fetch = async (path) => { asked.push(path); if (!there) throw new TypeError('Failed to fetch'); return { status: 200 }; };
    await p.to(12);
    check('on the page after, a long wait has the same words and button', p.line(), `${LINES.long} + button`);
    p.again().click();
    await p.to(16);
    check('Try again there asks the server first, and loads nothing from one that is gone', [asked, p.loads.length, p.film.active], [['/api/build'], 0, true]);
    there = true;
    await p.to(23.5);
    p.again().click();
    await p.to(24);
    check('...and does once it is back', [asked.length, p.loads.length], [2, 1]);
    // the new version's worker takes over only now, and the load goes with the old one
    worker.dispatchEvent(new Event('controllerchange'));
    await p.to(24.2);
    check('a load lost to that worker is not asked for in the same moment', p.loads.length, 1);
    await p.to(24.5);
    worker.dispatchEvent(new Event('controllerchange'));
    await p.to(26);
    check('...but once more, and only once', p.loads.length, 2);
    p.close();
}
{
    const { after: p } = await loadedAfter(1.1), worker = new EventTarget();
    Object.defineProperty(p.w.navigator, 'serviceWorker', { value: worker, configurable: true });
    p.w.fetch = async () => ({ status: 200 });
    await p.to(12);
    p.again().click();
    await p.to(12.6);
    worker.dispatchEvent(new Event('controllerchange'));
    p.key('Escape');
    await p.to(16);
    check('...and not at all when nobody waits any more', [p.film.active, p.loads.length], [false, 1]);
    p.close();
}
{
    // Try again is answered, and the page it asks for never comes
    const { after: p } = await loadedAfter(1.1);
    let stops = 0;
    p.w.stop = () => { stops++; };
    p.w.fetch = async () => ({ status: 200 });
    await p.to(28);
    p.again().click();
    await p.to(31);
    check('Try again late on the page after gives it the whole time anew', [p.loads.length, p.film.active], [1, true]);
    await p.to(57);
    const stayed = [p.film.active, stops];
    await p.to(63, () => !p.film.active);
    check('...and a page that never comes is not left to come later, over one in use', [stayed, p.film.active, stops], [[true, 0], false, 1]);
    p.close();

    const { after: q } = await loadedAfter(1.1);
    q.w.stop = () => { stops++; };
    q.doc.getElementById('field').setAttribute('data-first-focus', '');
    void q.film.leave();
    await q.to(4, () => !q.film.active);
    check('a page that came is left alone, with the focus where its screen wants it', [stops, q.doc.activeElement.id], [1, 'field']);
    q.close();

    // the water still runs off while the learner goes on to another field
    const { after: r } = await loadedAfter(1.1), next = r.doc.createElement('input');
    r.doc.getElementById('field').setAttribute('data-first-focus', '');
    r.doc.getElementById('field').after(next);
    void r.film.leave();
    let moved = false;
    await r.to(4, () => {
        if (!moved && r.doc.activeElement.id === 'field') { moved = r.film.active; next.focus(); }
        return !r.film.active;
    });
    check('...and a field gone to meanwhile keeps the focus', [moved, r.film.active, r.doc.activeElement === next], [true, false, true]);
    r.close();
}
{
    // reloaded by hand while the water is still on its way over the page
    const p = await pressed();
    await p.since(.4);
    p.w.dispatchEvent(new p.w.Event('pagehide'));
    const kept = p.record(), at = p.clock.now();
    p.close();
    const after = page({ kept, at: at + 150 });
    await after.to(1);
    check('left before it was covered: the wait counts from the press', after.line(), '');
    after.close();
}
{
    // the server came back while the line was on its way in
    const { after: p, kept, at } = await loadedAfter(.86 + 3.1);
    ok('no page is changed in the middle of words coming', at - kept.shown >= 350, String(at - kept.shown));
    void p.film.leave();
    await p.to(.5);
    check('...and a line that came just before stays its second', p.line(), LINES.still);
    p.close();
}
{
    const p = page();
    p.film.ready(true, true);
    await p.to(.2);
    void p.film.start({ button: p.doc.getElementById('reload'), lines: LINES, again() { }, stop() { } });
    p.w.dispatchEvent(new p.w.Event('pagehide'));
    ok('a page left before a drop was drawn leaves no record', p.record() === null);
    p.close();
}
{
    const { after, kept } = await loadedAfter(1.1);
    after.close();
    for (const [why, record] of [['six minutes old', { ...kept, time: T0 - 6 * 60_000 }], ['of a page that keeps loading', { ...kept, time: T0, loads: 5 }], ['that cannot be read', '{']]) {
        const p = page({ kept: record });
        ok(`a record ${why} covers nothing, and is dropped`, !p.film.active && !p.over() && p.record() === null);
        p.close();
    }
    const p = page({ kept: { ...kept, time: T0 } });
    await p.to(29);
    const still = p.film.active;
    await p.to(40, () => !p.film.active);
    ok('an app that never says it is there gets its page back after half a minute', still && !p.film.active && !p.over());
    p.close();
}
for (const [why, globals] of [['without WebGL', { __noWebGL: true }], ['on a graphics card too slow for it', { __cost: 40 }]]) {
    const p = await pressed({ globals });
    ok(`${why} there is no water to press`, !p.film.able && !p.film.active);
    p.close();
}
{
    const p = await pressed();
    await p.since(2);
    p.w.__lost = true;
    await p.since(2.2);
    ok('graphics that are taken away leave a plain sea, never the bare page', p.film.active && !p.over().querySelector('canvas') && /gradient/.test(p.over().style.background));
    void p.film.leave();
    await p.since(4, () => !p.film.active);
    ok('...which still goes', !p.film.active && !p.over());
    p.close();
}

{
    // the shader never gets ready after the press, and the server is there
    const p = page();
    p.film.ready(true, true);
    await p.to(.2);
    p.w.__lost = true;
    let covered = 0;
    void p.film.start({ button: p.doc.getElementById('reload'), lines: LINES, again() { }, stop() { } }).then(() => { covered = p.clock.now(); });
    await p.to(5.5);
    check('no first picture: the page is covered by the plain sea all the same, and says what it does', [covered - T0 - 200, p.line(), !!p.over().querySelector('canvas')], [1500, LINES.still, false]);
    await Promise.all([p.film.carry(), p.to(6)]);
    const kept = p.record();
    ok('...and the record of it counts from the press, not from 1970', kept.pace.t < 10 && kept.pace.flow < 10 && kept.said.t < 10, JSON.stringify([kept.pace, kept.said]));
    p.close();
    const after = page({ kept, at: T0 + 6200 });
    await after.to(1);
    const m = after.w.__drawn, end = m.at(-1);
    ok('...so the next page has water that drifts, dark behind the words', m[0].flow < 10 && end.flow > m[0].flow && end.said > .5, JSON.stringify([m[0], end]));
    after.close();
}
{
    // the graphics go between the press and the first picture
    const p = page();
    p.film.ready(true, true);
    await p.to(.2);
    let asked = 0, warned = 0, covered = 0;
    Object.defineProperty(p.w, '__lost', { get: () => asked++ > 0 });
    p.w.console.warn = () => { warned++; };
    void p.film.start({ button: p.doc.getElementById('reload'), lines: LINES, again() { }, stop() { } }).then(() => { covered = p.clock.now(); });
    await p.to(3);
    ok('water lost before its first picture is not waited for', covered > 0 && covered - T0 - 200 < 200, String(covered - T0 - 200));
    check('...it is lost once, and the words of the button go with it', [warned, p.over().querySelectorAll('[aria-hidden]').length], [1, 0]);
    p.close();
}
for (const [why, losesIt] of [['a worker that draws takes over from the page', false], ['a worker that stops as it takes over leaves the page its own water', true]]) {
    const { after, kept, at } = await loadedAfter(1.1), workers = [];
    after.close();
    const p = page({
        kept, at: at + 150, first: (w) => {
            w.OffscreenCanvas = class { getContext() { return { getExtension: () => null }; } };
            w.HTMLCanvasElement.prototype.transferControlToOffscreen = function () { this.dataset.worker = ''; return {}; };
            w.Worker = class { constructor() { workers.push(this); } postMessage() { } terminate() { } };
        },
    });
    const canvases = () => [...p.over().querySelectorAll('canvas')].map((c) => ('worker' in c.dataset ? 'worker' : 'page'));
    await p.to(.3);
    workers[0].onmessage({ data: { drawn: kept.zero } });
    await p.to(.4);
    const both = canvases();
    if (losesIt) workers[0].onmessage({ data: { lost: 'the graphics were taken away' } });
    await p.to(1);
    check(why, [workers.length, both, canvases()], [1, ['page', 'worker'], [losesIt ? 'page' : 'worker']]);
    p.close();
}

console.log('\n--- 3. one load, and only from a server that is there ---');
{
    const outfile = join(scratch, 'decide.mjs');
    await build({
        stdin: { contents: `export * from './reloadWater'; export { afterUpdateMoment } from './updateMoment';`, resolveDir: join(root, 'src/utils'), loader: 'ts' }, outfile, bundle: true, format: 'esm', target: 'es2022', logLevel: 'silent',
        define: { 'import.meta.env.DEV': 'false' },
        plugins: [{
            name: 'stubs', setup(b) {
                b.onResolve({ filter: /(\/i18n|useDesktop|\/accessibility|\/installUpdate)$/ }, (a) => ({ path: a.path, namespace: 'stub' }));
                b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export default { t: (s) => s }; export const pingNow = () => {}; export const motionReduced = () => globalThis.__reduced; export const installNewBuild = () => { globalThis.__plain++; };' }));
            },
        }],
    });
    let n = 0;
    /** `server(k, seconds)`: the k-th answer to "are you there?": true, false (gone), or a status. `during`: what the person does, by second.
     *  `answers`: whether the load the page asks for ever ends it. `takenOver`: so long after a load is asked for, a
     *  new worker takes the page over, and that load is lost with the old one that carried it: the first load, or with `answers` false each. */
    const reload = async ({ server = () => true, during = {}, answers = true, takenOver = null, reduced = false, able = true, hidden = false, breaks = false, forced = false }) => {
        const clock = handClock(T0), seen = { loads: 0, at: [], film: [], asked: 0, stopped: 0 };
        let press, loaded = false;
        const film = {
            active: false, able,
            ready: (on) => { seen.film.push(on ? 'made' : 'put away'); },
            start: (p) => { if (breaks) throw new Error('x'); press = p; film.active = true; seen.film.push('start'); return new Promise((r) => clock.setTimeout(r, 860)); },
            carry: async () => { seen.film.push('carry'); }, leave: async () => { film.active = false; seen.film.push('leave'); }, drop: () => { film.active = false; seen.film.push('drop'); },
        };
        const secs = () => (clock.now() - T0) / 1000;
        globalThis.__plain = 0; globalThis.__reduced = reduced;
        globalThis.window = { terramentorReload: film, addEventListener: () => {}, matchMedia: () => ({ matches: forced }), stop: () => { seen.stopped++; }, location: { reload: () => {
            seen.loads++; seen.at.push(secs());
            if (takenOver !== null && (seen.loads === 1 || !answers)) clock.setTimeout(() => worker.dispatchEvent(new Event('controllerchange')), takenOver);
            else if (answers) loaded = true;
        } } };
        globalThis.document = { visibilityState: hidden ? 'hidden' : 'visible', querySelector: () => null };
        globalThis.location = { hostname: 'pc.example' };
        const worker = new EventTarget();
        Object.defineProperty(globalThis, 'navigator', { value: { serviceWorker: worker }, configurable: true, writable: true });
        globalThis.fetch = async (path) => {
            if (path !== '/api/build') return { ok: true, status: 200, text: async () => '<html></html>', json: async () => ({}) };
            const there = server(++seen.asked, secs());
            if (!there) throw new TypeError('Failed to fetch');
            return { ok: there === true, status: there === true ? 200 : there, json: async () => ({ buildId: 'new' }) };
        };
        globalThis.setTimeout = clock.setTimeout; Date.now = clock.now;
        try {
            const { loadReloadWater, reloadThroughWater, afterUpdateMoment } = await import(`${pathToFileURL(outfile).href}?run=${++n}`);
            await loadReloadWater(true);
            seen.film.length = 0;
            reloadThroughWater({});
            // the new version is seen meanwhile, which outside the water loads the page by itself
            afterUpdateMoment(() => { seen.heard = true; });
            // a page that is being replaced hears nothing more
            for (const [s, what] of Object.entries(during)) { await clock.to(T0 + s * 1000, () => loaded); if (!loaded) press[what](); }
            await clock.to(T0 + 90_000, () => loaded || seen.film.includes('leave'));
            seen.end = secs();
            // what was still on its way when the wait ended would come now
            await clock.to(clock.now() + 1000, () => loaded);
            await settle();
            seen.plain = globalThis.__plain;
        } finally { globalThis.setTimeout = realTimeout; Date.now = realNow; delete globalThis.document; delete globalThis.window; }
        return seen;
    };
    const plain = await reload({});
    check('a server that is there: covered, then one load', [plain.loads, plain.film, plain.at[0] >= .86 && plain.at[0] < 1], [1, ['start', 'carry'], true]);
    const away = await reload({ server: () => false });
    check('a server that is gone: no load at all, and the page comes back with its card ready', [away.loads, away.film], [0, ['start', 'leave', 'made']]);
    ok('...after half a minute', away.end >= 30 && away.end < 32, String(away.end));
    const broken = await reload({ server: () => 500 });
    check('...nor from one that answers 500', [broken.loads, broken.film], [0, ['start', 'leave', 'made']]);
    const back = await reload({ server: (_, s) => s > 6 });
    check('a server that comes back is loaded from once, soon after', [back.loads, back.at[0] >= 6 && back.at[0] < 7], [1, true]);
    const between = await reload({ server: (k, s) => k === 1 || s > 6 });
    check('one that goes while the files are fetched is not loaded from either', [between.loads, between.at[0] >= 6], [1, true]);
    const again = await reload({ server: (_, s) => s > 41, during: { 20: 'again' } });
    check('Try again gives it the whole time anew', [again.loads, again.film.includes('leave')], [1, false]);
    ok('...and no page loads itself afterwards, because of what was heard under water', !away.heard && !broken.heard);
    const late = await reload({ server: (_, s) => s > 28.6, answers: false });
    check('a page asked for in the last moment gets its time to come', [late.loads, late.end - late.at[0] >= 10], [1, true]);
    const given = await reload({ server: () => false, during: { 4: 'stop' } });
    check('Escape ends the wait at once', [given.loads, given.film, given.end < 4.1], [0, ['start', 'leave', 'made'], true]);
    const hang = await reload({ answers: false });
    check('a page that never comes is not asked for twice, and the wait has an end', [hang.loads, hang.stopped, hang.film, hang.end >= 30 && hang.end < 32], [1, 1, ['start', 'carry', 'leave', 'made'], true]);
    const lost = await reload({ takenOver: 20 });
    check('a load that is lost to the worker taking over is asked for once more, at once', [lost.loads, lost.at[1] - lost.at[0] > .2 && lost.at[1] - lost.at[0] < 1, lost.film], [2, true, ['start', 'carry']]);
    const twice = await reload({ takenOver: 20, answers: false });
    check('...and only once more', [twice.loads, twice.film.at(-1), twice.end < 32], [2, 'made', true]);
    const left = await reload({ takenOver: 100, answers: false, during: { 1.1: 'stop' } });
    check('...and not at all when the person goes back to the page just after the worker took over', [left.loads, left.at[0] + .1 < 1.1 && left.at[0] + .4 > 1.1, left.film.at(-1)], [1, true, 'made']);
    const retry = await reload({ answers: false, during: { 12: 'again' } });
    ok('...but is, once, when Try again is pressed', retry.loads === 2 && retry.at[1] >= 12 && retry.at[1] < 13, JSON.stringify(retry.at));
    for (const [why, how] of [['motion switched off', { reduced: true }], ['forced colours', { forced: true }], ['water that is not ready', { able: false }], ['a tab nobody looks at', { hidden: true }]]) {
        const p = await reload({ ...how, during: {} });
        check(`${why}: the press reloads as before`, [p.plain, p.loads, p.film], [1, 0, []]);
    }
    const breaks = await reload({ breaks: true });
    check('water that breaks at the press: the same', [breaks.plain, breaks.film], [1, ['drop']]);
}

console.log('\n--- 4. one plain script ---');
{
    const code = await buildReloadWater();
    ok('it holds no import, and is small enough to wait for before the first paint', !/\bimport\s*[({'"]|\bexport\b/.test(code) && code.length < 45_000, `${code.length} bytes`);
    const run = (kept) => {
        const dom = new JSDOM('<!doctype html><html><head></head></html>', { url: 'http://app.test/', runScripts: 'outside-only' });
        dom.window.console.warn = () => { };
        dom.window.HTMLCanvasElement.prototype.getContext = () => null;
        if (kept) dom.window.sessionStorage.setItem(KEY, kept);
        dom.window.eval(code);
        const out = { api: typeof dom.window.terramentorReload?.start, active: dom.window.terramentorReload?.active, over: !!dom.window.document.querySelector('[data-reload-water]') };
        dom.window.close();
        return out;
    };
    check('it runs with nothing of the app there, and covers nothing by itself', run(), { api: 'function', active: false, over: false });
    const kept = JSON.stringify({ v: 1, time: Date.now(), zero: Date.now() - 1100, pace: { t: 0, flow: 0, from: 1, to: 1, over: 1 }, said: { on: false, t: 0, was: 0 }, from: { x: 0, y: 0, w: 9, h: 9, r: 0 }, page: { w: 390, h: 844 }, scale: 1, dark: true, accent: [0, .4, .6], detailedMark: true, lines: LINES, line: 0, shown: 0, since: Date.now(), font: 'x', dir: 'ltr', loads: 1 });
    check('a page that can draw no water still stays covered until the app is there', run(kept), { api: 'function', active: true, over: true });
}

try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold a handle */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
