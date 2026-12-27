// Does a window that never shows the app get noticed, recover, and leave a
// trace? Four parts, each run for real against stubs:
//
//   1. public/boot-guard.js, the first script index.html runs: a page whose
//      UI has not come up in time is reported to the server, repaired once
//      (the origin's service workers and caches dropped, then a reload), and
//      after that shows the learner a plain way out.
//   2. POST /api/boot-report (server/bootReport.js): one sanitised log line.
//   3. The desktop window watch (server/desktop.js): a window that opens
//      removes the marker that lets the launcher skip clearing, and only that
//      window's page starting the build on disk writes it back; a window that
//      never starts it is logged.
//   4. desktop/lib.js clearStaleWindowContent: before its server listens (so
//      before any window can open on it), the launcher drops the profile's
//      saved pages (service worker, caches) when the build changed or the
//      last window never started it.
//
// No browser, no network, no real profile: jsdom, stub timers, a temp folder.
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import express from 'express';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
function check(name, got, want) {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; console.log(`  ok   ${name}`); }
    else { fail++; console.log(`  FAIL ${name}\n         got  ${g}\n         want ${w}`); }
}
function ok(name, cond, detail = '') {
    if (cond) { pass++; console.log(`  ok   ${name}`); }
    else { fail++; console.log(`  FAIL ${name}${detail ? `\n         ${detail}` : ''}`); }
}
const flush = () => new Promise((r) => setImmediate(r));
const guardPath = join(repoRoot, 'public', 'boot-guard.js');
const guardSource = existsSync(guardPath) ? readFileSync(guardPath, 'utf8') : null;

console.log('\n--- the boot guard: a page that never shows the app --------------------');
ok('public/boot-guard.js exists', guardSource !== null);

/** A clock the test moves by hand: timers fire in order, promises settle between them. */
function fakeClock() {
    let now = 1_000_000, seq = 0;
    const timers = new Map();
    const add = (fn, ms, every) => { const id = ++seq; timers.set(id, { at: now + Math.max(0, Number(ms) || 0), fn, every }); return id; };
    return {
        Date: { now: () => now },
        setTimeout: (fn, ms) => add(fn, ms, 0),
        setInterval: (fn, ms) => add(fn, ms, Math.max(1, Number(ms) || 1)),
        clearTimeout: (id) => { timers.delete(id); },
        clearInterval: (id) => { timers.delete(id); },
        async advance(ms) {
            const end = now + ms;
            for (;;) {
                let due = null;
                for (const [id, t] of timers) if (t.at <= end && (!due || t.at < due[1].at)) due = [id, t];
                if (!due) break;
                const [id, t] = due;
                now = t.at;
                if (t.every) t.at += t.every; else timers.delete(id);
                t.fn();
                await flush(); await flush();
            }
            now = end;
            await flush(); await flush();
        },
    };
}

/**
 * One page: index.html's shape (the build id stamped at the top of the head,
 * the guard the first script, an empty #root), or `doc`, the guard run with
 * stubs for everything it may touch, and handles on what it did.
 */
function page({ build = 'aaaa1111bbbb2222', lang = 'en', serverBuild = 'cccc3333dddd4444', reachable = true, session = {}, cachesHang = false, doc = null, storage = 'works' } = {}) {
    const meta = build ? `<meta name="build-id" content="${build}">` : '';
    const dom = new JSDOM(doc ?? `<!doctype html><html lang="${lang}"><head>${meta}<script src="/boot-guard.js"></script></head><body><div id="root"></div></body></html>`,
        { url: 'http://app.test/', runScripts: 'outside-only' });
    const { window } = dom;
    const clock = fakeClock();
    const did = { reloads: 0, beacons: [], probes: 0, unregistered: 0, cachesDeleted: [], told: 0 };
    // The page's own code, which puts back what a repair dropped (src/sw-register.ts).
    window.addEventListener('terramentor:repaired', () => { did.told++; });
    const store = new Map(Object.entries(session));
    // 'works'; 'throws' (storage refused, as with every site's data blocked);
    // 'drops' (a write that does not stick, as when the quota is full).
    const refused = () => { throw Object.assign(new Error('The operation is insecure.'), { name: 'SecurityError' }); };
    const sessionStorage = storage === 'throws' ? { getItem: refused, setItem: refused, removeItem: refused } : {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { if (storage === 'works') store.set(k, String(v)); },
        removeItem: (k) => { store.delete(k); },
    };
    const never = () => new Promise(() => { });
    const navigator = {
        sendBeacon: (url, body) => { did.beacons.push({ url, body }); return true; },
        serviceWorker: {
            controller: { scriptURL: 'http://app.test/sw.js' },
            getRegistrations: async () => [{ unregister: async () => { did.unregistered++; return true; } }],
        },
    };
    const caches = {
        keys: cachesHang ? never : async () => ['terramentor-old', 'terramentor-new'],
        delete: async (k) => { did.cachesDeleted.push(k); return true; },
    };
    const fetch = (url) => {
        if (String(url).startsWith('/api/build')) {
            did.probes++;
            if (reachable === 'hang') return never();
            if (reachable === 'refused') return Promise.resolve({ ok: false, status: 401, json: async () => ({ error: 'locked' }) });
            // A proxy in front (tailscale serve, nginx) answering for a server that is not there.
            if (reachable === 'proxy-down') return Promise.resolve({ ok: false, status: 502, json: async () => { throw new SyntaxError('not JSON'); } });
            if (!reachable) return Promise.reject(new TypeError('Failed to fetch'));
            return Promise.resolve({ ok: true, json: async () => ({ buildId: serverBuild }) });
        }
        return Promise.reject(new TypeError(`unexpected fetch ${url}`));
    };
    const location = { origin: 'http://app.test', href: 'http://app.test/', reload: () => { did.reloads++; } };
    if (guardSource !== null) {
        const run = window.eval(`(function (location, navigator, fetch, caches, sessionStorage, setTimeout, setInterval, clearTimeout, clearInterval, Date, Blob) {\n${guardSource}\n})`);
        run(location, navigator, fetch, caches, sessionStorage, clock.setTimeout, clock.setInterval, clock.clearTimeout, clock.clearInterval, clock.Date, Blob);
    }
    let ready = 'complete';
    Object.defineProperty(window.document, 'readyState', { get: () => ready, configurable: true });
    const reports = async () => Promise.all(did.beacons.map(async (b) => ({ url: b.url, type: b.body?.type, ...JSON.parse(await b.body.text()) })));
    return {
        window, clock, did, store, reports,
        setReady: (v) => { ready = v; },
        setReachable: (v) => { reachable = v; },
        mount: () => { window.document.getElementById('root').appendChild(window.document.createElement('main')); },
        panel: () => window.document.querySelector('[data-boot-guard]'),
        failLoad: (src) => {
            const s = window.document.createElement('script');
            s.src = src;
            window.document.head.appendChild(s);
            s.dispatchEvent(new window.Event('error'));
        },
    };
}

if (guardSource !== null) {
    {
        const p = page({ build: null });
        await p.clock.advance(120_000);
        check('without a build id (the dev server) it does nothing', [p.did.probes, p.did.beacons.length, p.did.reloads, !!p.panel()], [0, 0, 0, false]);
    }
    {
        const p = page();
        await p.clock.advance(2_000);
        p.mount();
        await p.clock.advance(120_000);
        check('a page that comes up in time: no probe, no report, no reload, no panel', [p.did.probes, p.did.beacons.length, p.did.reloads, !!p.panel()], [0, 0, 0, false]);
    }
    {
        const p = page();
        await p.clock.advance(9_000);
        check('no screen after 9 s: still waiting', [p.did.probes, p.did.reloads], [0, 0]);
        await p.clock.advance(12_000);
        const [r] = await p.reports();
        check('no screen in time: one report', p.did.beacons.length, 1);
        check('...to the report endpoint, as JSON', [r?.url, r?.type], ['/api/boot-report', 'application/json']);
        check('...naming the reason, both builds and the worker', [r?.reason, r?.page, r?.server, r?.worker, r?.repaired], ['timeout', 'aaaa1111bbbb2222', 'cccc3333dddd4444', '/sw.js', false]);
        ok('...and how long it waited', typeof r?.waitedMs === 'number' && r.waitedMs >= 15_000 && r.waitedMs <= 21_000, String(r?.waitedMs));
        check('then it drops the service workers and caches and reloads, once', [p.did.unregistered, p.did.cachesDeleted.length, p.did.reloads], [1, 2, 1]);
        check('...and has nobody to tell', p.did.told, 0);
        ok('...and remembers, for this tab, that it tried', p.store.has('terramentor:boot-repair'));
        check('no panel while a repair is under way', !!p.panel(), false);
    }
    {
        const p = page({ session: { 'terramentor:boot-repair': '1' }, lang: 'ru' });
        await p.clock.advance(21_000);
        const [r] = await p.reports();
        check('already repaired in this tab: reported as such', [r?.reason, r?.repaired], ['timeout', true]);
        check('...no second automatic reload', p.did.reloads, 0);
        const panel = p.panel();
        ok('...a panel with a way out instead', !!panel);
        ok('...in the page\'s language', /Этот экран нужно перезагрузить/.test(panel?.textContent ?? ''), panel?.textContent);
        const button = panel?.querySelector('button');
        ok('...whose button says what it does', /Перезагрузить/.test(button?.textContent ?? ''), button?.textContent);
        button?.click();
        // The repair can take seconds (a hung cache storage): the press must
        // show, as the app shows a disabled control (src/components/ui/
        // vocabulary.ts DISABLED_FILL): a flat slate fill, never a faded copy.
        check('a pressed button shows it is switched off: the app\'s flat disabled fill, not opacity',
            [button?.disabled, button?.style.background, button?.style.opacity, button?.style.cursor], [true, 'rgb(var(--c-slate-200, 231 231 231))', '', 'default']);
        button?.dispatchEvent(new p.window.Event('pointerenter'));
        check('...and hovering it does not bring the accent back', button?.style.background, 'rgb(var(--c-slate-200, 231 231 231))');
        await p.clock.advance(10_000);
        check('the button repairs and reloads', [p.did.unregistered, p.did.cachesDeleted.length, p.did.reloads], [1, 2, 1]);
    }
    {
        const p = page();
        await p.clock.advance(1_000);
        p.failLoad('http://app.test/assets/index-9DjLzhyR.js');
        await p.clock.advance(3_000);
        const [r] = await p.reports();
        check('a script of ours that fails to load is reported at once', r?.reason, 'load-error');
        ok('...with the file it could not load', /\/assets\/index-9DjLzhyR\.js/.test(r?.detail ?? ''), r?.detail);
        check('...and repaired at once', p.did.reloads, 1);
    }
    {
        const p = page();
        await p.clock.advance(1_000);
        p.failLoad('https://elsewhere.test/x.js');
        await p.clock.advance(3_000);
        check('someone else\'s script failing is not our page failing', [p.did.beacons.length, p.did.reloads], [0, 0]);
    }
    {
        const p = page({ reachable: false });
        await p.clock.advance(30_000);
        check('server unreachable (offline): nothing is dropped, nothing reloads by itself', [p.did.unregistered, p.did.cachesDeleted.length, p.did.reloads], [0, 0, 0]);
        ok('...the panel shows', !!p.panel());
        p.panel()?.querySelector('button')?.click();
        await p.clock.advance(5_000);
        check('...and its button is a plain reload that keeps the offline copy', [p.did.cachesDeleted.length, p.did.reloads], [0, 1]);
    }
    {
        // A locked app (a password, or the desktop's owner proof) refuses to
        // name its build to a page with no session: it is still there.
        const p = page({ reachable: 'refused' });
        await p.clock.advance(21_000);
        const [r] = await p.reports();
        check('a server that refuses the probe is a server that is there: reported and repaired', [r?.reason, r?.server, p.did.reloads], ['timeout', '', 1]);
    }
    {
        // A proxy's 5xx is not the server: dropping the caches then would
        // reload onto the proxy's error page and lose the offline copy.
        const p = page({ reachable: 'proxy-down' });
        await p.clock.advance(30_000);
        check('a proxy answering 502 for a server that is not there: nothing dropped, nothing reloads by itself',
            [p.did.unregistered, p.did.cachesDeleted.length, p.did.reloads], [0, 0, 0]);
        ok('...the panel shows', !!p.panel());
        p.panel()?.querySelector('button')?.click();
        await p.clock.advance(5_000);
        check('...and its button is a plain reload that keeps the offline copy', [p.did.cachesDeleted.length, p.did.reloads], [0, 1]);
    }
    {
        // The repair takes seconds (here a cache storage that hangs, 3 s):
        // an app that comes up meanwhile must not be reloaded under the
        // learner, nor reported as recovered by a repair that did not run.
        const p = page({ cachesHang: true });
        await p.clock.advance(15_500);
        check('the repair is under way', [p.did.beacons.length, p.did.unregistered, p.did.reloads], [1, 1, 0]);
        p.mount();
        await p.clock.advance(1_000);
        // The repair still runs (its cache step is bounded at 3 s): a reload
        // in that time must not find the flag and take the next load for one
        // that follows a repair.
        ok('the tab forgets the attempt as soon as the app is up', !p.store.has('terramentor:boot-repair'));
        // It would put back what is dropped a moment later.
        check('...and the app is told nothing while the repair runs', p.did.told, 0);
        await p.clock.advance(10_000);
        check('an app that comes up during the repair is not reloaded', p.did.reloads, 0);
        check('...but told, once, that its worker and its saved pages are gone', p.did.told, 1);
        check('...nor reported as recovered', (await p.reports()).map((r) => r.reason), ['timeout']);
        ok('...and the tab forgets the attempt', !p.store.has('terramentor:boot-repair'));
    }
    {
        const p = page({ reachable: 'hang' });
        await p.clock.advance(30_000);
        ok('a probe that never answers is given up on: the panel shows', !!p.panel());
    }
    {
        const p = page({ cachesHang: true });
        await p.clock.advance(40_000);
        check('a cache storage that hangs does not stop the repair\'s reload', p.did.reloads, 1);
    }
    {
        const p = page();
        p.setReady('interactive');
        await p.clock.advance(25_000);
        check('still loading at the deadline: it waits on', p.did.beacons.length, 0);
        await p.clock.advance(25_000);
        check('...up to a cap', (await p.reports())[0]?.reason, 'timeout');
    }
    // The guard runs while the parser is still inside <head>: what it can see
    // is the document up to its own tag. The real index.html, stamped the way
    // the build stamps it and cut there, is that moment; the build id must
    // already be in it, or a boot script that fails or hangs next is never
    // noticed (the guard would take the page for the dev server's).
    {
        const { stampBuildId } = await import('../server/buildId.js');
        const stamped = stampBuildId(readFileSync(join(repoRoot, 'index.html'), 'utf8'));
        const cut = stamped.indexOf('<script src="/boot-guard.js"');
        ok('the stamped index.html still runs the boot guard', cut > 0);
        const failing = page({ doc: stamped.slice(0, cut) });
        failing.setReady('loading');
        await failing.clock.advance(1_000);
        failing.failLoad('http://app.test/lang-boot.js');
        await failing.clock.advance(3_000);
        check('a boot script after the guard that fails to load is reported and repaired',
            [(await failing.reports())[0]?.reason, failing.did.reloads], ['load-error', 1]);
        const hung = page({ doc: stamped.slice(0, cut) });
        hung.setReady('loading');
        await hung.clock.advance(50_000);
        check('...and one that never arrives, at the cap', (await hung.reports())[0]?.reason, 'timeout');
        ok('the stamp goes before the guard, and the charset stays within the first 1024 bytes',
            stamped.indexOf('<meta charset') < 1024 && stamped.indexOf('<meta name="build-id"') < cut);
    }
    // Storage that refuses (every site's data blocked) or drops the write: a
    // repair it cannot remember would reload the page forever.
    for (const storage of ['throws', 'drops']) {
        const p = page({ storage });
        await p.clock.advance(21_000);
        await p.clock.advance(10_000);
        check(`session storage that ${storage === 'throws' ? 'refuses' : 'drops the write'}: reported, no reload by itself, the panel instead`,
            [p.did.beacons.length, p.did.reloads, !!p.panel()], [1, 0, true]);
        p.panel()?.querySelector('button')?.click();
        await p.clock.advance(10_000);
        check('...whose button still repairs and reloads', [p.did.unregistered, p.did.reloads], [1, 1]);
    }
    {
        const p = page({ session: { 'terramentor:boot-repair': '1' } });
        await p.clock.advance(3_000);
        p.mount();
        await p.clock.advance(2_000);
        const [r] = await p.reports();
        check('a page that comes up after a repair says so', r?.reason, 'recovered');
        ok('...and forgets the attempt', !p.store.has('terramentor:boot-repair'));
    }
    {
        const p = page({ session: { 'terramentor:boot-repair': '1' } });
        await p.clock.advance(21_000);
        ok('the panel is up', !!p.panel());
        p.mount();
        await p.clock.advance(1_000);
        check('a page that comes up late takes the panel down', !!p.panel(), false);
    }
    {
        // The panel can stay up for a long time: the server it found then
        // may be gone when Reload is pressed (the laptop went offline).
        const p = page({ session: { 'terramentor:boot-repair': '1' } });
        await p.clock.advance(21_000);
        p.setReachable(false);
        p.panel()?.querySelector('button')?.click();
        await p.clock.advance(10_000);
        check('Reload asks for the server again: gone now, so nothing is dropped, a plain reload',
            [p.did.unregistered, p.did.cachesDeleted.length, p.did.reloads], [0, 0, 1]);
    }
    {
        const p = page({ session: { 'terramentor:boot-repair': '1' }, cachesHang: true });
        await p.clock.advance(21_000);
        p.panel()?.querySelector('button')?.click();
        await p.clock.advance(1_000);
        p.mount();
        await p.clock.advance(10_000);
        check('an app that comes up while Reload repairs is left running', p.did.reloads, 0);
        check('...and told as well', p.did.told, 1);
    }
    {
        const p = page({ session: { 'terramentor:boot-repair': '1' } });
        await p.clock.advance(21_000);
        p.setReachable('hang');
        p.panel()?.querySelector('button')?.click();
        await p.clock.advance(1_000);
        p.mount();
        await p.clock.advance(10_000);
        check('an app that comes up while Reload asks for a server that is gone: nothing dropped, nothing to tell, no reload',
            [p.did.unregistered, p.did.cachesDeleted.length, p.did.told, p.did.reloads], [0, 0, 0, 0]);
    }

    // The panel's two strings are the app's own translations, copied: the
    // guard runs before the app's code, so it cannot ask i18n for them.
    {
        const table = guardSource.match(/var TEXT = (\{[\s\S]*?\});/)?.[1];
        let parsed = null;
        try { parsed = JSON.parse(table); } catch { /* reported below */ }
        ok('the guard carries a JSON table of its strings', parsed !== null);
        const locales = readdirSync(join(repoRoot, 'src', 'locales')).filter((f) => f.endsWith('.json'));
        const want = Object.fromEntries(locales.map((f) => {
            const j = JSON.parse(readFileSync(join(repoRoot, 'src', 'locales', f), 'utf8'));
            return [f.replace('.json', ''), [j['This screen needs a reload'], j['Reload']]];
        }));
        const sorted = (o) => (o ? Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b))) : o);
        const copied = parsed && Object.fromEntries(Object.entries(parsed).map(([lang, words]) => [lang, words.slice(0, 2)]));
        check('...equal to the locale files, every language', sorted(copied), sorted(want));
        // A blank window after an update reads as everything lost; the panel
        // says the courses and progress are safe, in every app language.
        const missingSafe = Object.keys(want).filter((lang) => !(typeof parsed?.[lang]?.[2] === 'string' && parsed[lang][2].trim()));
        check('...and says the courses and progress are safe in every one of them', missingSafe, []);
        const leftInEnglish = Object.keys(want).filter((lang) => lang !== 'en' && parsed?.[lang]?.[2] === parsed?.en?.[2]);
        check('...each in its own language, not the English copied', leftInEnglish, []);
    }
}

console.log('\n--- the report endpoint ------------------------------------------------');
let bootReport = null;
try { bootReport = await import('../server/bootReport.js'); } catch (e) { console.log(`  (server/bootReport.js: ${e.message})`); }
ok('server/bootReport.js exists', bootReport !== null);
if (bootReport) {
    const lines = [];
    let clock = 5_000_000;
    const app = express();
    app.use(express.json({ limit: '64kb' }));
    app.use(bootReport.createBootReportRouter({ log: (l) => lines.push(l), now: () => clock }));
    const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const url = `http://127.0.0.1:${server.address().port}/api/boot-report`;
    const post = (body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    try {
        let res = await post({ reason: 'timeout', waitedMs: 15020, page: 'aaaa1111bbbb2222', server: 'cccc3333dddd4444', worker: '/sw.js', repaired: false, detail: 'ChunkLoadError: x' });
        check('a report is accepted with no body', res.status, 204);
        check('...and logged as one line', lines.length, 1);
        ok('...that names the window, the reason, both builds and the worker',
            /^\[window\] /.test(lines[0] ?? '') && /15 s/.test(lines[0]) && /aaaa1111bbbb2222/.test(lines[0]) && /cccc3333dddd4444/.test(lines[0]) && /\/sw\.js/.test(lines[0]), lines[0]);
        lines.length = 0;
        res = await post({ reason: 'anything', page: 'aaaa' });
        check('a reason outside the list is refused', [res.status, lines.length], [400, 0]);
        res = await post({ reason: 'load-error', page: 'not hex!', server: '<b>', worker: 'https://evil.test/x\n', detail: `a\nb\u0007${'x'.repeat(900)}` });
        check('a messy report is still taken', res.status, 204);
        ok('...but logged on one line, without control bytes', lines.length === 1 && !/[\u0000-\u001f\u007f]/.test(lines[0]), JSON.stringify(lines[0]));
        ok('...with no build id that is not one, and no outside address', !/not hex|<b>|evil\.test/.test(lines[0]), lines[0]);
        ok('...and the detail cut short', lines[0].length < 400, String(lines[0].length));
        lines.length = 0;
        res = await post({ reason: 'recovered', page: 'aaaa1111bbbb2222', server: 'aaaa1111bbbb2222' });
        ok('a recovery is logged too', res.status === 204 && /^\[window\] /.test(lines[0] ?? ''), lines[0]);
        lines.length = 0;
        for (let i = 0; i < 40; i++) await post({ reason: 'timeout', page: 'aaaa' });
        ok('a flood is cut to a few lines', lines.length > 0 && lines.length <= 20, String(lines.length));
        clock += 3_600_000;
        lines.length = 0;
        await post({ reason: 'timeout', page: 'aaaa' });
        check('...and logging resumes later', lines.length, 1);
        for (let i = 0; i < 40; i++) await post({ reason: 'timeout', page: 'aaaa' });
        clock -= 7_200_000;
        lines.length = 0;
        await post({ reason: 'timeout', page: 'aaaa' });
        check('...and after the clock is set back, too', lines.length, 1);
    } finally {
        server.close();
    }
    const appSource = readFileSync(join(repoRoot, 'server', 'app.js'), 'utf8');
    ok('app.js reads its body with the small public parser', /PUBLIC_JSON_PATHS = \[[^\]]*'\/api\/boot-report'/.test(appSource));
    const at = (s) => appSource.indexOf(s);
    ok('...and mounts it before the password check', at('createBootReportRouter(') > 0 && at('createBootReportRouter(') < at("app.use('/api', requireAuth)"));
}

console.log('\n--- the desktop window watch -------------------------------------------');
const desktopModule = await import('../server/desktop.js');
const { createDesktop } = desktopModule;
{
    const profileDir = mkdtempSync(join(tmpdir(), 'tm-window-watch-'));
    const marker = join(profileDir, 'window-build.txt');
    let clock = 9_000_000;
    let build = 'b2b2b2b2b2b2b2b2';
    const lines = [];
    const saved = { log: console.log, warn: console.warn };
    console.log = (...a) => { if (String(a[0]).startsWith('[window]')) lines.push(a.join(' ')); else saved.log(...a); };
    console.warn = (...a) => { if (String(a[0]).startsWith('[window]')) lines.push(`WARN ${a.join(' ')}`); else saved.warn(...a); };
    const app = express();
    app.use(express.json());
    let d;
    try {
        d = createDesktop({
            dataDir: null, dbPath: null, version: '9.9.9', port: () => 0,
            getSetting: (k, f) => f, setSetting: () => { }, onShutdown: () => { },
            now: () => clock, buildId: () => build, profileDir,
            // In the app: the request carries the owner cookie the launch set.
            fromWindow: (req) => req.get('x-gate-window') === '1',
        });
        app.use(d.publicRouter);
        const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
        const ping = (body, { window = true } = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/desktop/ping`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', ...(window ? { 'X-Gate-Window': '1' } : {}) }, body: JSON.stringify(body),
        });
        const markerNames = () => (existsSync(marker) ? readFileSync(marker, 'utf8').trim() : null);
        try {
            ok('the lifecycle has a hook for "a window opened"', typeof d.windowOpened === 'function');
            clock += 120_000; d.tick();
            check('no window opened (a start behind the tray): no warning', lines, []);

            // A window of this build started here before: the launcher trusts
            // the profile. A new window takes that trust away until its own
            // page starts, so one that never does (closed blank, the app quit
            // within the minute) leaves nothing for the next launcher to trust.
            writeFileSync(marker, 'b2b2b2b2b2b2b2b2\n');
            const beforeLaunch = desktopModule.ownWindowSeen?.();
            d.windowOpened?.();
            // Its page has said nothing yet, and it must not be closed as the
            // window an update left behind.
            check('the launcher hears of a window as it comes in, before its page speaks', [beforeLaunch, desktopModule.ownWindowSeen?.()], [false, true]);
            check('a window opening removes the marker until its page starts', markerNames(), null);
            clock += 5_000;
            await ping({ clientId: 'w1', build: 'a1a1a1a1a1a1a1a1' });
            check('a page of the OLD build pinging is not a start', [lines, markerNames()], [[], null]);
            clock += 60_000; d.tick();
            ok('a window that has not started the build on disk in a minute is logged',
                lines.length === 1 && /^WARN \[window\]/.test(lines[0]) && /b2b2b2b2b2b2b2b2/.test(lines[0]) && /a1a1a1a1a1a1a1a1/.test(lines[0]), lines.join(' | '));
            clock += 60_000; d.tick();
            check('...once, and still no marker', [lines.length, markerNames()], [1, null]);

            lines.length = 0;
            d.windowOpened?.();
            clock += 3_000;
            await ping({ clientId: 'phone', build: 'b2b2b2b2b2b2b2b2' }, { window: false });
            check('a ping from a page that is not the window (a phone, another browser) is not its start', [lines, markerNames()], [[], null]);
            await ping({ clientId: 'w2', build: 'b2b2b2b2b2b2b2b2' });
            ok('the page of the build on disk is logged as started', lines.length === 1 && /^\[window\]/.test(lines[0]) && /b2b2b2b2b2b2b2b2/.test(lines[0]), lines.join(' | '));
            check('...and the marker names that build', markerNames(), 'b2b2b2b2b2b2b2b2');
            await ping({ clientId: 'w2', build: 'b2b2b2b2b2b2b2b2' });
            clock += 120_000; d.tick();
            check('...once, and no warning after it', lines.length, 1);

            lines.length = 0;
            d.windowOpened?.();
            await ping({ clientId: 'w3' });
            await ping({ clientId: 'w3', build: 'nope; rm -rf' });
            clock += 61_000; d.tick();
            ok('a ping with no build, or a garbled one, does not count as a start', lines.length === 1 && /no page has reported/.test(lines[0]), lines.join(' | '));
            check('...and leaves no marker', markerNames(), null);

            // A second window (a later launch on the running app) shares the
            // first one's cookie: the first window's heartbeat is not the
            // second one starting.
            lines.length = 0;
            d.windowOpened?.();
            await ping({ clientId: 'w4', build: 'b2b2b2b2b2b2b2b2' });
            check('a first window starts', [lines.length, markerNames()], [1, 'b2b2b2b2b2b2b2b2']);
            lines.length = 0;
            d.windowOpened?.();
            clock += 5_000;
            await ping({ clientId: 'w4', build: 'b2b2b2b2b2b2b2b2' });
            check('a second window opens: the first one\'s heartbeat is not its start', [lines, markerNames()], [[], null]);
            await ping({ clientId: 'w5', build: 'b2b2b2b2b2b2b2b2' });
            ok('...its own page is', lines.length === 1 && /^\[window\]/.test(lines[0]), lines.join(' | '));
            check('...and the marker names the build again', markerNames(), 'b2b2b2b2b2b2b2b2');

            // After an update the window it was asked in stays, and this run
            // opened none. Without its marker the next start would clear the
            // pages the update has just stored.
            build = 'c3c3c3c3c3c3c3c3'; lines.length = 0;
            const kept = createDesktop({
                dataDir: null, dbPath: null, version: '9.9.10', port: () => 0,
                getSetting: (k, f) => f, setSetting: () => { }, onShutdown: () => { },
                now: () => clock, buildId: () => build, profileDir, fromWindow: (req) => req.get('x-gate-window') === '1',
            });
            const next = express().use(express.json(), kept.publicRouter);
            const again = await new Promise((r) => { const s = next.listen(0, '127.0.0.1', () => r(s)); });
            try {
                const beat = (body, { window = true } = {}) => fetch(`http://127.0.0.1:${again.address().port}/api/desktop/ping`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json', ...(window ? { 'X-Gate-Window': '1' } : {}) }, body: JSON.stringify(body),
                });
                // The launcher opens another window unless this one speaks; a
                // phone speaking is not it.
                await beat({ clientId: 'phone', build }, { window: false });
                const afterPhone = desktopModule.ownWindowSeen?.();
                await beat({ clientId: 'w5', build: 'b2b2b2b2b2b2b2b2' });
                check('the launcher hears of the window that stayed from its own ping, not a phone\'s', [afterPhone, desktopModule.ownWindowSeen?.()], [false, true]);
                const before = markerNames();
                await beat({ clientId: 'w6', build });
                check('a window that stayed open through an update marks the new build once its page runs it', [before, markerNames(), lines.length], ['b2b2b2b2b2b2b2b2', 'c3c3c3c3c3c3c3c3', 1]);
            } finally { kept.stop?.('gate done'); again.close(); }
        } finally {
            server.close();
        }
    } finally {
        console.log = saved.log;
        console.warn = saved.warn;
        d?.stop?.('gate done');
        rmSync(profileDir, { recursive: true, force: true });
    }
    const appSource = readFileSync(join(repoRoot, 'server', 'app.js'), 'utf8');
    // Whether a launch was proven is asked of the real route in
    // tools/owner-proof-gates.mjs; here, that app.js asks it at all.
    ok('app.js tells the lifecycle a window opened only when its launch proof was taken',
        /app\.use\('\/api\/auth\/launch'[\s\S]{0,200}if \(res\.locals\.ownerWindow\) windowOpened/.test(appSource)
        && !/\b(?:windowOpened|desktop\.windowOpened)\?\.\(\);?\s*next\(\)/.test(appSource));
    ok('...and hands it the build and the profile', /buildId:\s*\(\)\s*=>/.test(appSource) && /profileDir:\s*process\.env\.TERRAMENTOR_BROWSER_PROFILE/.test(appSource));
    // The same cookie decides whose press may leave the window open through an
    // update: a phone's says nothing about the window on the computer.
    ok('an update leaves the window open only for a press made in it',
        /windowStays:\s*req\.body\?\.stays === true && ownerWindowCookie\(req\)/.test(readFileSync(join(repoRoot, 'server', 'routes', 'system.js'), 'utf8')));
    ok('...and counts only the window\'s own pings (the owner cookie, read without spending a proof)',
        /fromWindow:\s*\(req\)\s*=>\s*ownerWindowCookie\(req\)/.test(appSource));
    const api = readFileSync(join(repoRoot, 'src', 'desktopApi.ts'), 'utf8');
    ok('the page sends its build with each ping', /JSON\.stringify\(\{ clientId, build \}\)/.test(api));
}

console.log('\n--- the launcher clears what the last build left in the profile ---------');
const lib = await import('../desktop/lib.js');
ok('desktop/lib.js has clearStaleWindowContent', typeof lib.clearStaleWindowContent === 'function');
// The window an update left open holds the profile when the new version starts,
// so nothing is cleared then; one opened in its place must not start from what
// kept the first one silent.
ok('a window opened in place of one that stayed silent starts from cleared pages too',
    /closeWindows\(\);\s*await profileFree\(profileDir\);\s*clearSavedPages\(\);\s*openWindow\(/.test(readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8')));
ok('...and profileInUse', typeof lib.profileInUse === 'function');
if (typeof lib.clearStaleWindowContent === 'function') {
    const STALE = ['Service Worker', 'Cache', 'Code Cache', 'GPUCache'];
    const KEPT = ['Local Storage', 'IndexedDB', 'Network', 'Preferences'];
    const make = ({ marker } = {}) => {
        const dir = mkdtempSync(join(tmpdir(), 'tm-profile-'));
        for (const name of [...STALE, ...KEPT]) {
            if (name === 'Preferences') { mkdirSync(join(dir, 'Default'), { recursive: true }); writeFileSync(join(dir, 'Default', name), '{}'); continue; }
            mkdirSync(join(dir, 'Default', name, 'inner'), { recursive: true });
            writeFileSync(join(dir, 'Default', name, 'inner', 'f'), 'x');
        }
        if (marker) writeFileSync(join(dir, 'window-build.txt'), `${marker}\n`);
        return dir;
    };
    const left = (dir) => readdirSync(join(dir, 'Default')).sort();
    const free = () => false;
    {
        const dir = make();
        const r = lib.clearStaleWindowContent({ profileDir: dir, build: 'b2b2', inUse: free });
        check('no marker (the first start of this build): the saved pages go', r.cleared.sort(), [...STALE].sort());
        // Renamed at once, deleted later: deleting them here held the start of
        // every new build back by a second.
        ok('...renamed aside at once, the delete left for after the window opens',
            STALE.every((n) => !existsSync(join(dir, 'Default', n))) && r.asides?.length === STALE.length && r.asides.every((p) => existsSync(p)));
        await lib.removeAsides(r.asides);
        check('...and everything the learner keeps stays', left(dir), [...KEPT].sort());
        rmSync(dir, { recursive: true, force: true });
    }
    {
        const dir = make({ marker: 'a1a1' });
        check('a marker of another build: they go too', lib.clearStaleWindowContent({ profileDir: dir, build: 'b2b2', inUse: free }).cleared.length, STALE.length);
        rmSync(dir, { recursive: true, force: true });
    }
    {
        const dir = make({ marker: 'b2b2' });
        const r = lib.clearStaleWindowContent({ profileDir: dir, build: 'b2b2', inUse: free });
        check('the marker of this build (its window started): nothing goes', [r.cleared, left(dir).length], [[], STALE.length + KEPT.length]);
        rmSync(dir, { recursive: true, force: true });
    }
    {
        const dir = make();
        const r = lib.clearStaleWindowContent({ profileDir: dir, build: 'b2b2', inUse: () => true });
        check('a browser still running on the profile: nothing is touched', [r.cleared, r.why, left(dir).length], [[], 'in use', STALE.length + KEPT.length]);
        rmSync(dir, { recursive: true, force: true });
    }
    {
        const dir = mkdtempSync(join(tmpdir(), 'tm-profile-'));
        check('a profile never used: nothing to do, no error', lib.clearStaleWindowContent({ profileDir: dir, build: 'b2b2', inUse: free }).cleared, []);
        check('no build known: nothing to do', lib.clearStaleWindowContent({ profileDir: dir, build: null, inUse: free }).cleared, []);
        rmSync(dir, { recursive: true, force: true });
    }
    {
        const dir = make({ marker: 'b2b2' });
        mkdirSync(join(dir, 'Default', 'Service Worker.stale-123', 'x'), { recursive: true });
        await lib.removeAsides(lib.clearStaleWindowContent({ profileDir: dir, build: 'b2b2', inUse: free }).asides);
        mkdirSync(join(dir, 'Default', 'Extension State.stale-5', 'x'), { recursive: true });
        await lib.removeAsides(lib.clearStaleWindowContent({ profileDir: dir, build: 'b2b2', inUse: free }).asides);
        ok('a folder an earlier clearing could not finish removing is swept', !existsSync(join(dir, 'Default', 'Service Worker.stale-123')));
        ok('...and only one of the folders it clears: a browser folder that happens to end so stays', existsSync(join(dir, 'Default', 'Extension State.stale-5')));
        rmSync(dir, { recursive: true, force: true });
    }
}
if (typeof lib.profileInUse === 'function') {
    const err = (code) => () => { throw Object.assign(new Error(code), { code }); };
    check('Windows: a lockfile that cannot be removed means a browser holds the profile',
        lib.profileInUse('/p', { platform: 'win32', fs: { rmSync: err('EBUSY') } }), true);
    check('...EPERM too', lib.profileInUse('/p', { platform: 'win32', fs: { rmSync: err('EPERM') } }), true);
    check('...no lockfile: free', lib.profileInUse('/p', { platform: 'win32', fs: { rmSync: err('ENOENT') } }), false);
    check('...one removed: free', lib.profileInUse('/p', { platform: 'win32', fs: { rmSync: () => { } } }), false);
    // A browser told to close is there for a moment longer.
    const leaving = async (looks) => {
        let clock = Date.UTC(2026, 0, 5, 9), n = 0;
        const free = await lib.profileFree('/p', { ms: 5_000, inUse: () => ++n <= looks, now: () => clock, pause: async () => { clock += 100; } });
        return [free, n];
    };
    check('a browser on its way out is waited for', await leaving(7), [true, 8]);
    check('...and one that stays is not waited for without end', await leaving(Infinity), [false, 51]);
    const posix = (link, alive) => lib.profileInUse('/p', { platform: 'linux', hostname: 'box', fs: { readlinkSync: link }, alive });
    check('POSIX: a SingletonLock naming a live process here means in use', posix(() => 'box-4242', () => true), true);
    check('...a dead one: free', posix(() => 'box-4242', () => false), false);
    check('...no lock: free', posix(err('ENOENT'), () => true), false);
    check('...a lock it cannot read: in use, to be safe, as on Windows', posix(err('EACCES'), () => false), true);
    check('...a lock that is not a link: in use, to be safe', posix(err('EINVAL'), () => false), true);
    check('...another machine\'s lock (a shared home): in use, to be safe', posix(() => 'other-4242', () => false), true);
    for (const cut of ['box-', 'box-0', 'box--1', 'box-12x', 'box-1e3', 'box-99999999999999999999'])
        check(`...a lock with no usable process id (${cut}): in use, to be safe`, posix(() => cut, () => false), true);
}
{
    const src = readFileSync(join(repoRoot, 'desktop', 'launcher.js'), 'utf8');
    const at = (s) => src.indexOf(s);
    ok('the launcher names the profile to the server before it starts it',
        at('process.env.TERRAMENTOR_BROWSER_PROFILE') > 0 && at('process.env.TERRAMENTOR_BROWSER_PROFILE') < at("join(appRoot, 'server', 'index.js')"));
    // Once the server listens, a second launch finds it (settleStart asks
    // find() before the start lock) and opens its own window on the profile:
    // the clearing must be done by then.
    const clears = at('clearSavedPages();');
    const opensThere = at('openWindow(address, running.status');
    // The last of each: the first is the window opened in place of a silent one.
    const opensOwn = src.lastIndexOf('openWindow(await windowAddress(ready.url');
    const serverImport = at("import(pathToFileURL(join(appRoot, 'server', 'index.js'))");
    ok('...and clears the profile in the run that will serve the app, before its server listens',
        serverImport > 0 && clears > at('await settleStart(') && clears < serverImport);
    ok('...never from a launch that only opens a window on a running app',
        opensThere > 0 && clears > opensThere);
    ok('...and deletes what it set aside only after it opened its own window',
        opensOwn > 0 && src.lastIndexOf('sweepAsidesSoon();') > opensOwn);
    // `--check` starts a server too, and leaves the profile alone: the
    // clearing sits inside the block that `checkOnly` skips.
    const block = at('if (!checkOnly) {');
    let depth = 0, end = -1;
    for (let i = src.indexOf('{', block); i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) { end = i; break; }
    }
    ok('...and never from a --check run', block > 0 && clears > block && clears < end, `block ${block}-${end}`);
    // Under the desktop's owner proof /api/build answers only the window,
    // which holds the cookie; the launcher holds none. Read the file instead.
    ok('...naming the build from dist/index.html, as the server does, not over HTTP',
        /clearStaleWindowContent\(\{ profileDir, build: buildIdOf\(join\(appRoot, 'dist', 'index\.html'\)\) \}\)/.test(src) && !/\/api\/build/.test(src));
}

console.log('\n--- the page fallback: a build file that is not on disk -----------------');
// A shell of the previous build (a worker's cached page, a tab left open over
// an update) asks for hashed files this build no longer has. Answered with the
// page, as every other unknown path is, the browser refused it as a script
// ("MIME type text/html") and a worker kept that page under the script's name.
// A 404 is the honest answer: the page's own error paths (the boot guard, the
// lazy-route reload) see a missing file, and no cache keeps a page as a script.
{
    const fallback = existsSync(join(repoRoot, 'server', 'shellFallback.js'))
        ? await import('../server/shellFallback.js') : null;
    ok('server/shellFallback.js exists', !!fallback);
    if (fallback) {
        const dist = mkdtempSync(join(tmpdir(), 'tm-shell-'));
        writeFileSync(join(dist, 'index.html'), '<!doctype html><title>shell</title>');
        const app = express();
        app.use(fallback.createShellFallback(dist));
        app.use((req, res) => res.status(418).end());   // what the fallback passed on
        const srv = app.listen(0, '127.0.0.1');
        await new Promise((r) => srv.once('listening', r));
        const get = async (path, method = 'GET') => {
            const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method });
            return { status: r.status, type: r.headers.get('content-type') || '', cache: r.headers.get('cache-control') || '', body: await r.text() };
        };
        const deep = await get('/projects/12/topics/4');
        ok('a deep link gets the page', deep.status === 200 && /^text\/html/.test(deep.type) && deep.body.includes('<title>shell</title>'), `${deep.status} ${deep.type}`);
        check('...never kept by a cache', deep.cache, 'no-store');
        const script = await get('/assets/index-gone.js');
        check('a hashed file this build does not have is a 404', script.status, 404);
        ok('...and not the page', !/text\/html/.test(script.type) && !script.body.includes('<title>shell</title>'), `${script.type} ${script.body.slice(0, 60)}`);
        check('...never kept by a cache either', script.cache, 'no-store');
        check('a stylesheet too', (await get('/assets/index-gone.css')).status, 404);
        // The boot scripts keep their names; one missing from a broken install
        // must not come back as the page either, nor any script or stylesheet
        // a page asks for by a name that ends like one (no route of the app does).
        check('a missing boot script is a 404', (await get('/boot-guard.js')).status, 404);
        check('...and any other missing script, module, stylesheet, source map or wasm',
            await Promise.all(['/x/y.mjs', '/styles.css', '/assets2/a.js.map', '/m.wasm', '/LANG-BOOT.JS'].map(async (p) => (await get(p)).status)), [404, 404, 404, 404, 404]);
        check('a route of the app with a dot in it still gets the page', (await get('/project/12/notes/v1.2')).status, 200);
        check('the API is left to its own routes', (await get('/api/nothing')).status, 418);
        check('...and so is anything but a GET', (await get('/projects', 'POST')).status, 418);
        await new Promise((r) => srv.close(r));
        rmSync(dist, { recursive: true, force: true });
    }
    const appSrc = readFileSync(join(repoRoot, 'server', 'app.js'), 'utf8');
    ok('server/app.js answers unknown paths through createShellFallback',
        /app\.use\(createShellFallback\(distDir\)\)/.test(appSrc) && !/res\.sendFile\(path\.join\(distDir, 'index\.html'\)/.test(appSrc));
}

console.log(`\nwindow-start gates: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
