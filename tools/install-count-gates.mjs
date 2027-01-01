// tools/install-count-gates.mjs — counting the copies in use
// (server/installCount.js, docs/SECURITY.md "Counting installs").
//
// Run:  node tools/install-count-gates.mjs
//
// Why these are asserted:
//
//  * A PROMISE ABOUT WHAT LEAVES THE COMPUTER. The fields, when each is sent,
//    and that nothing is sent before the person was told (or said yes, where
//    the law wants a yes) are public promises. A regression here sends data.
//
//  * OFF MEANS OFF. The switch, the environment, and a message already on its
//    way when the switch is pressed.
//
//  * WHO IS NEVER COUNTED. A checkout, a build somebody made, a hosted site, a
//    CI machine. A miss here makes the number useless and asks the wrong people.
//
// No network: the receiver is a server on loopback, or a function.

import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'install-count-gates-'));
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
for (const k of ['CI', 'DO_NOT_TRACK', 'TERRAMENTOR_COUNT', 'TERRAMENTOR_COUNT_URL', 'TERRAMENTOR_COUNT_FROM', 'TERRAMENTOR_RELEASE', 'TERRAMENTOR_DESKTOP', 'TERRAMENTOR_DOCKER', 'TERRAMENTOR_EXTENSION']) delete process.env[k];

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`);
};

const { asksFirst, countable, createInstallCount, systemName, versionName, COUNT_FROM } = await import('../server/installCount.js');

const DETAILS = { version: '2.1.0', system: 'Windows 11', chip: 'x64' };
const NL = { zone: 'Europe/Amsterdam', languages: 'nl-NL', language: 'nl' };
const DE = { zone: 'Europe/Berlin', languages: 'de-DE', language: 'de' };

/** One copy on a scratch folder: its clock, its receiver, and what it sent. */
let copies = 0;
function copy({ day = '2027-03-01', welcomed = true, env = {}, answer = async () => 200, file = join(scratch, `copy-${++copies}.json`) } = {}) {
    const at = { now: Date.parse(`${day}T10:00:00Z`) };
    const sent = [];
    const state = { welcomed };
    const count = createInstallCount({
        file, env, now: () => at.now, details: () => DETAILS, mayCount: () => true, welcomed: () => state.welcomed,
        post: async (message, stillOn) => { stillOn(); sent.push(message); return answer(message, sent.length); },
    });
    return {
        count, sent, file, state,
        on: (d, hour = 10) => { at.now = Date.parse(`${d}T${String(hour).padStart(2, '0')}:00:00Z`); },
        open: async (place = NL) => { const s = count.opened(place); await count.settled(); return s; },
    };
}

// ---------------------------------------------------------------------------
console.log('\n--- one message a day, and what is in it ---');
{
    const c = copy({ day: '2027-02-10', welcomed: false });
    check('the first look at a new copy: the welcome says it, no line over the app', [(await c.open()).ask, c.sent.length], ['notice', 0]);
    c.count.told('done', NL);
    await c.count.settled();
    check('…and before the welcome is over nothing is sent', c.sent, []);
    c.state.welcomed = true;
    await c.open();
    check('the first message of a new copy', c.sent, [{
        first: true, newThisWeek: true, newThisMonth: true, openedAfterDays: [], since: '2027-02', ...DETAILS, language: 'nl',
    }]);
    c.on('2027-02-10', 23);
    await c.open();
    check('opened again that day: nothing more', c.sent.length, 1);

    c.on('2027-02-11');
    await c.open();
    check('the next day says that it was opened a day after the first, and no more about the computer', c.sent[1],
        { first: false, newThisWeek: false, newThisMonth: false, openedAfterDays: [1], since: '2027-02' });
    c.on('2027-02-12');
    await c.open();
    check('an ordinary day carries nothing but that', c.sent[2], { first: false, newThisWeek: false, newThisMonth: false, openedAfterDays: [] });
    c.on('2027-02-15');
    await c.open();
    check('Monday is a new week', c.sent[3], { first: false, newThisWeek: true, newThisMonth: false, openedAfterDays: [] });
    c.on('2027-03-20');
    await c.open();
    check('a month later: the new month carries the version and system again, and both marks it passed', c.sent[4],
        { first: false, newThisWeek: true, newThisMonth: true, openedAfterDays: [7, 30], since: '2027-02', ...DETAILS, language: 'nl' });
    c.on('2027-03-21');
    await c.open();
    check('a mark is said once', c.sent[5], { first: false, newThisWeek: false, newThisMonth: false, openedAfterDays: [] });
    c.on('2028-03-21');
    await c.open();
    check('a year later the same month number is still a new month', [c.sent[6].newThisMonth, c.sent[6].openedAfterDays], [true, [90, 365]]);
}
{
    // 31 December 2027 is a Friday: the week runs on to Sunday 2 January.
    const c = copy({ day: '2027-12-31' });
    c.count.told('done', NL);
    await c.count.settled();
    for (const d of ['2028-01-01', '2028-01-02', '2028-01-03']) { c.on(d); await c.open(); }
    check('a week that runs over New Year is one week', c.sent.map(m => m.newThisWeek), [true, false, false, true]);
    check('…and the month is a new one', c.sent.map(m => m.newThisMonth), [true, true, false, false]);
}

// ---------------------------------------------------------------------------
console.log('\n--- told first, or asked first ---');
{
    const c = copy();
    check('a copy in use before counting is told, with a line', (await c.open()).ask, 'notice');
    check('…and sends nothing before the line was on the screen', c.sent, []);
    c.count.told('shown', NL);
    await c.count.settled();
    check('…nor at the moment it is', c.sent, []);
    c.on('2027-03-02', 9);
    check('the line stays until answered', (await c.open()).ask, 'notice');
    check('…and for a day nothing is sent, so there is time to turn it off', c.sent, []);
    c.count.told('shown', NL);
    c.on('2027-03-02', 10);
    await c.open();
    check('…an opening a day after the line first came counts, as a copy from before', c.sent.map(m => m.since), ['earlier']);
    c.count.told('done', NL);
    check('OK: the line is gone', c.count.status(NL).ask, null);
}
{
    const c = copy();
    await c.open();
    c.count.told('done', NL);
    await c.count.settled();
    check('OK counts at once', c.sent.length, 1);
}
{
    const c = copy();
    check('in Germany the app asks', (await c.open(DE)).ask, 'question');
    c.count.told('shown', DE);
    c.count.told('done', DE);
    c.on('2027-03-02');
    await c.open(DE);
    check('…and being told is no answer there', [c.sent.length, c.count.status(DE).on], [0, false]);
    c.count.choose(true, DE);
    await c.count.settled();
    check('a yes counts', [c.sent.length, c.count.status(DE).on, c.count.status(DE).ask], [1, true, null]);
}
{
    const c = copy();
    await c.open(DE);
    c.count.choose(false, DE);
    c.on('2027-04-02');
    await c.open(DE);
    await c.open(NL);
    check('a no is a no, asked once, wherever the computer goes', [c.sent.length, c.count.status(DE).ask, c.count.status(NL).ask], [0, null, null]);
}
{
    const c = copy();
    await c.open();
    c.count.told('done', NL);
    await c.count.settled();
    c.on('2027-03-02');
    check('told in the Netherlands, opened in Germany: asked there', (await c.open(DE)).ask, 'question');
    check('…and not counted until the yes', c.sent.length, 1);
    // Another device of the same person, or the same laptop on a journey.
    c.count.told('done', NL);
    c.on('2027-03-04');
    check('…and a window elsewhere does not do without that yes', [(await c.open(NL)).ask, c.sent.length, c.count.status(NL).on], ['question', 1, false]);
    c.count.choose(true, NL);
    await c.count.settled();
    check('…which can be given there', c.sent.length, 2);
}
{
    check('Germany, Austria, Ireland, Finland, Sweden, Norway and Spain are asked',
        ['Europe/Berlin', 'Europe/Busingen', 'Europe/Vienna', 'Europe/Dublin', 'Europe/Helsinki', 'Europe/Stockholm', 'Europe/Oslo', 'Atlantic/Azores', 'Asia/Nicosia', 'Europe/Madrid', 'Atlantic/Canary', 'Africa/Ceuta']
            .map(zone => asksFirst({ zone, languages: 'en-US' })), Array(12).fill(true));
    check('the Netherlands, France, Italy, the UK, Switzerland and the rest of the world are told',
        ['Europe/Amsterdam', 'Europe/Paris', 'Europe/Rome', 'Europe/London', 'Europe/Zurich', 'Europe/Kyiv', 'America/New_York', 'Asia/Tokyo']
            .map(zone => asksFirst({ zone, languages: 'en-US' })), Array(8).fill(false));
    check('the regions of the languages count too: a computer in Brussels or Copenhagen can say "Paris"',
        ['nl-BE', 'da-DK,da;q=0.9', 'en,de-DE;q=0.8', 'en-US, nl-BE;q=0.5'].map(languages => asksFirst({ zone: 'Europe/Paris', languages })), Array(4).fill(true));
    check('…a header that names no such region, or nothing at all, does not', ['fr-FR,fr;q=0.9,en-US;q=0.8', '*', '', undefined].map(languages => asksFirst({ zone: 'Europe/Paris', languages })), Array(4).fill(false));
    check('a zone that names no place is asked', [asksFirst({ zone: 'UTC', languages: 'en-US' }), asksFirst({ zone: 'Etc/GMT-1', languages: 'nl-NL' }), asksFirst({}), asksFirst({ zone: 7 })],
        [true, true, true, true]);
}

// ---------------------------------------------------------------------------
console.log('\n--- off means off ---');
{
    const c = copy();
    await c.open();
    c.count.choose(false, NL);
    c.on('2027-03-05');
    await c.open();
    check('switched off: nothing is sent', [c.sent.length, c.count.status(NL).on], [0, false]);
    c.count.choose(true, NL);
    await c.count.settled();
    check('switched on again: counted', c.sent.length, 1);
}
for (const env of [{ TERRAMENTOR_COUNT: 'off' }, { TERRAMENTOR_COUNT: 'False ' }, { DO_NOT_TRACK: '1' }, { DO_NOT_TRACK: 'true' }]) {
    const c = copy({ env });
    const s = await c.open();
    c.count.told('done', NL);
    c.count.choose(true, NL);
    await c.count.settled();
    check(`${Object.entries(env)[0].join('=')} in the environment wins over the switch, and nobody is asked`, [c.sent.length, s.ask, s.on, c.count.status(NL).byEnvironment], [0, null, false, true]);
    const later = copy({ file: c.file });
    check('…and a switch pressed meanwhile is not a yes for the day it is taken out', [(await later.open()).ask, later.sent.length], ['notice', 0]);
}
{
    // The switch pressed while the message waits for the name to resolve.
    let release;
    const reached = [];
    const file = join(scratch, 'in-flight.json');
    const count = createInstallCount({
        file, env: {}, now: () => Date.parse('2027-03-01T10:00:00Z'), details: () => DETAILS, mayCount: () => true, welcomed: () => true,
        post: async (message, stillOn) => { await new Promise(r => { release = r; }); stillOn(); reached.push(message); return 200; },
    });
    count.opened(NL);
    count.told('done', NL);
    count.choose(false, NL);
    release();
    await count.settled();
    check('a message not yet on the wire when the switch is pressed never leaves', reached, []);
    check('…and the no stands', JSON.parse(readFileSync(file, 'utf8')).choice, 'off');
}

{
    // "Set up later": the line comes on the screen just before the app says it was opened.
    const c = copy();
    c.count.told('shown', NL);
    await c.open();
    check('the line has only just come on the screen: nothing is sent', c.sent, []);
    const again = copy({ file: c.file });
    await again.open();
    check('…nor after the app is closed and started again', again.sent, []);
}

// ---------------------------------------------------------------------------
console.log('\n--- a receiver that does not answer ---');
{
    const answers = [500, 200];
    const c = copy({ answer: async () => answers.shift() ?? 200 });
    await c.open();
    c.count.told('done', NL);
    await c.count.settled();
    await c.open();
    check('a refused message is not tried again at once', c.sent.length, 1);
    c.on('2027-03-01', 12);
    await c.open();
    check('…but an hour later, still as the first', c.sent.map(m => m.first), [true, true]);
    c.on('2027-03-01', 14);
    await c.open();
    check('…and then the day is done', c.sent.length, 2);
}
{
    const c = copy({ answer: async () => { throw new Error('offline'); } });
    await c.open();
    c.count.told('done', NL);
    await c.count.settled();
    check('offline: the day stays open', JSON.parse(readFileSync(c.file, 'utf8')).last ?? null, null);
}
{
    // Nothing can be remembered: a message a day would become one an opening.
    const c = copy({ file: join(scratch, 'no-such-folder', 'count.json') });
    await c.open();
    c.count.told('done', NL);
    await c.open();
    check('a folder that cannot be written sends nothing', c.sent, []);
    let said = 'saved';
    try { c.count.choose(false, NL); } catch { said = 'not saved'; }
    check('…and an answer it cannot keep is not taken for saved', said, 'not saved');
}
{
    const c = copy();
    writeFileSync(c.file, '{"choice": "off", ');
    const s = await c.open();
    c.count.told('done', NL);
    await c.count.settled();
    check('a file that cannot be read may have held a no, so it is one', [s.ask, s.on, c.sent.length], [null, false, 0]);
    const odd = [];
    for (const text of ['null', '[]', '"off"', '7', '']) { writeFileSync(c.file, text); const at = await c.open(); odd.push([at.ask, at.on]); }
    check('…and so is one that holds something else', [odd, c.sent.length], [Array(5).fill([null, false]), 0]);
}
{
    // Two systems on one computer can leave its clock an hour or two apart.
    const c = copy({ day: '2027-03-01' });
    c.count.choose(true, NL);
    await c.count.settled();
    c.on('2027-02-28', 23);
    await c.open();
    c.on('2027-03-01', 12);
    await c.open();
    check('a clock set back over midnight does not count the day, week and month again', c.sent.length, 1);
    c.on('2027-02-10');
    await c.open();
    check('…and one that was weeks ahead does not stop the counting', c.sent.length, 2);
}

// ---------------------------------------------------------------------------
console.log('\n--- which copies are counted ---');
{
    const yes = { deployment: 'desktop', build: { release: true }, extended: false, env: {}, day: COUNT_FROM };
    check('a released desktop app', countable(yes), true);
    check('the released Docker image', countable({ ...yes, deployment: 'docker', build: null, env: { TERRAMENTOR_RELEASE: '1' } }), true);
    check('never a checkout, source, a desktop build or image somebody made, a hosted site, a CI machine, or a day before the start', [
        { ...yes, deployment: 'git', build: null }, { ...yes, deployment: 'source', build: null }, { ...yes, build: null }, { ...yes, build: { commit: 'abc' } },
        { ...yes, deployment: 'docker', build: null }, { ...yes, extended: true }, { ...yes, env: { CI: 'true' } }, { ...yes, day: '2027-01-31' },
    ].map(countable), Array(8).fill(false));
}
{
    const file = join(scratch, 'not-counted.json');
    const count = createInstallCount({ file, env: {}, now: () => Date.parse('2027-03-01T10:00:00Z'), details: () => DETAILS, mayCount: () => false, welcomed: () => true, post: async () => { throw new Error('sent'); } });
    check('a copy that is not counted is asked nothing and keeps no file', [count.opened(NL), existsSync(file)], [{ counts: false }, false]);
}
{
    check('system names', [
        systemName({ deployment: 'desktop', platform: 'win32', release: '10.0.22631' }), systemName({ deployment: 'desktop', platform: 'win32', release: '10.0.19045' }),
        systemName({ deployment: 'desktop', platform: 'darwin', macos: '15.2.1' }), systemName({ deployment: 'desktop', platform: 'darwin' }),
        systemName({ deployment: 'desktop', platform: 'linux', release: '6.8.0-51-generic' }), systemName({ deployment: 'docker', platform: 'linux' }),
        systemName({ deployment: 'desktop', platform: 'freebsd' }),
    ], ['Windows 11', 'Windows 10', 'macOS 15', 'macOS', 'Linux', 'Docker', 'other']);
    check('a nightly says which release it leads to, not which build it is', [versionName('2.1.0'), versionName('2.1.0-nightly.20270105.2'), versionName('odd')], ['2.1.0', '2.1.0-nightly', 'other']);
}

// ---------------------------------------------------------------------------
console.log('\n--- the whole way: the page, the server, the wire ---');
{
    const wire = [];
    const receiver = createServer((req, res) => {
        let body = '';
        req.on('data', d => { body += d; }).on('end', () => {
            wire.push({ method: req.method, url: req.url, headers: req.headers, body });
            res.writeHead(204).end();
        });
    });
    await new Promise(r => receiver.listen(0, '127.0.0.1', r));
    Object.assign(process.env, {
        TERRAMENTOR_DOCKER: '1', TERRAMENTOR_RELEASE: '1', TERRAMENTOR_COUNT_FROM: '2027-01-01', ALLOW_PRIVATE_FETCH: '1',
        TERRAMENTOR_COUNT_URL: `http://127.0.0.1:${receiver.address().port}/site/count`,
    });
    const { createApp } = await import('../server/app.js');
    const { installCount } = await import('../server/routes/installCount.js');
    const { setSettingValue } = await import('../server/settingsStore.js');
    setSettingValue('welcome_done', 'true');
    const server = await new Promise(r => { const s = createApp().listen(0, '127.0.0.1', () => r(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    // A browser in Germany, as every call of the page says it (src/api.ts).
    const inGermany = { 'X-Time-Zone': 'Europe/Berlin', 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8' };
    const call = async (method, path, body, headers = {}) => {
        const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', Origin: base, ...inGermany, ...headers }, body: JSON.stringify(body) });
        await installCount.settled();
        return { status: res.status, body: await res.json() };
    };
    const first = await call('POST', '/api/install-count/opened');
    check('the page opens: the copy is asked about, and nothing leaves', [first.status, first.body.ask, first.body.controls, wire.length], [200, 'question', true, 0]);
    const far = await call('PUT', '/api/install-count', { on: true }, { 'X-Forwarded-For': '203.0.113.9' });
    check('somebody from outside who is not let in cannot answer for the owner', [far.status, wire.length], [401, 0]);
    const yes = await call('PUT', '/api/install-count', { on: true });
    check('a yes sends one message', [yes.body.on, wire.length], [true, 1]);
    const said = JSON.parse(wire[0]?.body || '{}');
    check('…with these fields and no others', Object.keys(said).sort(), ['chip', 'first', 'language', 'newThisMonth', 'newThisWeek', 'openedAfterDays', 'since', 'system', 'version']);
    check('…the language being the one the app is read in', said.language, 'de');
    check('…to one address, as JSON', [wire[0]?.method, wire[0]?.url, wire[0]?.headers['content-type']], ['POST', '/site/count', 'application/json']);
    check('…and headers that say no more: no version, no cookie, no place, no library', [wire[0]?.headers['user-agent'], wire[0]?.headers.cookie, /Berlin|de-DE|install-count-gates/i.test(JSON.stringify(wire[0]))],
        ['Terramentor', undefined, false]);
    await call('POST', '/api/install-count/opened');
    check('the page opened again the same day sends nothing', wire.length, 1);
    await new Promise(r => server.close(r));
    await new Promise(r => receiver.close(r));
}

// ---------------------------------------------------------------------------
console.log('\n--- the page, when an answer is not kept ---');
{
    const { JSDOM } = await import('jsdom');
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
    // React's act() opens one a call and leaves it open, which would keep this process alive.
    const channels = [];
    globalThis.MessageChannel = class extends MessageChannel { constructor() { super(); channels.push(this); } };
    const answers = [], toasts = [];
    globalThis.__count = {
        api: { countOpened: () => answers.shift()(), setInstallCount: () => answers.shift()() },
        addToast: (kind) => toasts.push(kind),
    };
    const standIns = { '../api': 'export const api = globalThis.__count.api;', '../i18n': 'export default { t: (s) => s };',
        '../phoneApp': 'export const phoneApp = () => null;', '../store': 'export const useStore = { getState: () => globalThis.__count };' };
    const probe = {
        contents: `import { act, createElement } from 'react'; import { createRoot } from 'react-dom/client';
            import * as hook from './src/hooks/useInstallCount';
            function Probe() { hook.useCountOpenings(true); const s = hook.useInstallCount(); return String(hook.useCountAsk()) + ' ' + (s ? s.on : 'unknown'); }
            export const { chooseCount, countOpening } = hook; export { act };
            export const mount = () => createRoot(document.getElementById('root')).render(createElement(Probe));`,
        resolveDir: process.cwd(), loader: 'tsx',
    };
    const { build } = await import('esbuild');
    const page = async (name, ...first) => {
        answers.length = toasts.length = 0;
        answers.push(...first);
        const outfile = join(scratch, `page-${name}.mjs`);
        await build({ stdin: probe, bundle: true, format: 'esm', outfile, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"development"' },
            plugins: [{ name: 'stand-ins', setup(b) {
                b.onResolve({ filter: /^\.\.\// }, a => (standIns[a.path] ? { path: a.path, namespace: 'stand-in' } : undefined));
                b.onLoad({ filter: /.*/, namespace: 'stand-in' }, a => ({ contents: standIns[a.path], loader: 'js' }));
            } }] });
        const app = await import(pathToFileURL(outfile).href);
        document.getElementById('root').replaceWith(Object.assign(document.createElement('div'), { id: 'root' }));
        await app.act(async () => app.mount());
        return { ...app, shows: () => document.getElementById('root').textContent, back: () => app.act(async () => { window.dispatchEvent(new window.Event('focus')); }) };
    };
    const ok = (ask, on) => async () => ({ counts: true, controls: true, ask, on, details: {} });
    const fails = async () => { throw new Error('500'); };

    const told = await page('notice', ok('notice', true), fails);
    await told.act(() => told.chooseCount(false));
    check('"Don\'t count" that could not be kept: the line stays, and says so', [told.shows(), toasts], ['notice true', ['error']]);
    const asked = await page('question', ok('question', false), fails);
    await asked.act(() => asked.chooseCount(false));
    check('a question whose no could not be kept is not put up again on this page: nothing is sent without a yes', [asked.shows(), toasts], ['null false', ['error']]);

    let refuse;
    const late = await page('late', ok(null, true), () => new Promise((_, no) => { refuse = no; }), ok(null, false));
    await late.act(async () => {
        const answer = late.chooseCount(false);
        late.countOpening();
        await new Promise(r => setTimeout(r));
        refuse(new Error('500'));
        await answer;
    });
    check('what the server said since is not overwritten by a failed answer', [late.shows(), toasts], ['null false', ['error']]);

    const away = await page('away', fails, ok('notice', true));
    check('a server that did not answer: nothing is known yet', away.shows(), 'null unknown');
    await away.back();
    check('…and the next look at the page asks it again', away.shows(), 'notice true');
    for (const c of channels) c.port1.close();
    dom.window.close();
}

const { default: db } = await import('../server/database.js');
db.close();
rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
// exitCode, not exit(): exit() while fetch's socket is still closing trips a
// libuv assertion on Windows (UV_HANDLE_CLOSING).
process.exitCode = fail ? 1 : 0;
