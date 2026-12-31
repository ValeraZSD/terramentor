// A headless Chromium with as many tabs as a suite asks for, over the DevTools
// protocol, that can be killed and started again on the same profile.
//
// Every tab is a window of its own and nothing of it is throttled: a tab in the
// background of another would run its timers once a second.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const FLAGS = ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio', '--disable-sync',
    '--disable-background-networking', '--disable-component-update', '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--lang=en-US', '--edge-skip-compat-layer-relaunch',
    '--remote-debugging-port=0'];
/** Longer than any command takes on a slow runner. A promise the page never settles then fails where it stands, and does not hold up the whole suite. */
const LIMIT_MS = 120_000;
/** What Chromium ends with when another one has the profile. */
const PROFILE_IN_USE = 21;

/**
 * Start `exe` on `profile`, a folder of the caller's.
 * `more`: flags beside its own. `timeZone`: the zone every tab is in, instead of this computer's.
 */
export async function startTabs(exe, profile, { more = [], timeZone = null, tries = 20 } = {}) {
    const portFile = join(profile, 'DevToolsActivePort');
    rmSync(portFile, { force: true });
    // One that was killed opens its pages again by itself, beside those a suite asks for.
    // Not waited for with the process standing still, here and in `kill`: a suite's server is often in it, and every other page would find it silent.
    await rm(join(profile, 'Default', 'Sessions'), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    // A Linux CI runner refuses Chromium's own process sandbox.
    const flags = process.platform === 'linux' && process.env.CI ? ['--no-sandbox', ...FLAGS] : FLAGS;
    // Edge started with this variable starts itself again without it, and the process here would end at once.
    const { __COMPAT_LAYER: _, ...env } = process.env;
    const proc = spawn(exe, [...flags, ...more, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore', env });
    const exited = new Promise((r) => proc.once('exit', r));
    let gone = null, inUse = false;
    proc.once('error', (err) => { gone = err; });
    proc.once('exit', (code) => { inUse = code === PROFILE_IN_USE; gone ??= new Error(`the browser exited (${code})`); });
    let address = null;
    for (let i = 0; i < 600 && !address && !gone; i++) {
        const [port, path] = existsSync(portFile) ? readFileSync(portFile, 'utf8').split('\n') : [];
        if (port && path) address = `ws://127.0.0.1:${port}${path}`;
        else await sleep(100);
    }
    if (!address) {
        proc.kill();
        // One that was killed a moment ago may not have let go of it.
        if (inUse && tries > 0) { await sleep(500); return startTabs(exe, profile, { more, timeZone, tries: tries - 1 }); }
        throw gone ?? new Error(`${exe} did not open a DevTools port`);
    }

    const ws = new WebSocket(address);
    await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = () => bad(new Error('the DevTools socket did not open')); });
    let next = 0;
    const pending = new Map();
    const tabs = new Map();
    /** The command with this number, which waits no longer. */
    const settle = (id) => { const p = pending.get(id); clearTimeout(p?.late); pending.delete(id); return p; };
    ws.onclose = () => { for (const id of [...pending.keys()]) settle(id).bad(new Error('the browser is gone')); };
    ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.method === 'Runtime.exceptionThrown') {
            const d = m.params.exceptionDetails;
            tabs.get(m.sessionId)?.errors.push(d.exception?.description ?? d.text);
        }
        // Another page: what the one before it did not get is no longer the reason.
        if (m.method === 'Page.frameNavigated' && !m.params.frame.parentId) tabs.get(m.sessionId)?.lost.splice(0);
        if (m.method === 'Log.entryAdded' && m.params.entry.source === 'network') tabs.get(m.sessionId)?.lost.push(`${m.params.entry.text} ${m.params.entry.url ?? ''}`);
        const p = m.id === undefined ? null : settle(m.id);
        if (!p) return;
        if (m.error) p.bad(new Error(`${m.error.message} (${p.method})`)); else p.ok(m.result);
    };
    const send = (method, params = {}, sessionId = undefined) => new Promise((ok, bad) => {
        if (ws.readyState !== WebSocket.OPEN) return bad(new Error(`the browser is gone (${method})`));
        const id = ++next;
        const late = setTimeout(() => settle(id)?.bad(new Error(`no reply in ${LIMIT_MS / 1000} s: ${method} ${(params.expression ?? params.url ?? '').slice(0, 300)}`)), LIMIT_MS);
        pending.set(id, { ok, bad, method, sessionId, late });
        ws.send(JSON.stringify({ id, method, params, sessionId }));
    });

    async function open(url) {
        const { targetId } = await send('Target.createTarget', { url: 'about:blank', newWindow: true });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        /** `lost`: what the page asked for and did not get, `unreached`: why the last address did not come, both in the browser's words. */
        const errors = [], lost = [];
        let unreached = '';
        tabs.set(sessionId, { errors, lost });
        await send('Page.enable', {}, sessionId);
        await send('Runtime.enable', {}, sessionId);
        await send('Log.enable', {}, sessionId);
        if (timeZone) await send('Emulation.setTimezoneOverride', { timezoneId: timeZone }, sessionId);
        /** Run `fn` in the page with these arguments (JSON) and return what it resolves to. */
        const run = async (fn, ...args) => {
            const r = await send('Runtime.evaluate', { expression: `(${fn})(${args.map(a => JSON.stringify(a) ?? 'undefined').join(', ')})`, awaitPromise: true, returnByValue: true }, sessionId);
            if (r.exceptionDetails) {
                const said = r.exceptionDetails.exception?.description ?? r.exceptionDetails.text;
                // A page whose script never came, or a tab that went back past the app, fails far from the cause: name it.
                const at = await send('Runtime.evaluate', { expression: 'location.href', returnByValue: true }, sessionId).then((r) => r.result.value ?? '', () => '');
                const away = at !== '' && !at.startsWith('http');
                const missing = [at.startsWith('chrome-error') && unreached, ...(said.startsWith('ReferenceError') ? lost.slice(-3) : [])].filter(Boolean);
                const why = [away && `the tab is at ${at}`, missing.length && `not loaded: ${missing.join('; ')}`].filter(Boolean);
                throw new Error([said, ...why].join('\n    '));
            }
            return r.result.value;
        };
        /** Go to `to` and wait until the new page has loaded. */
        const go = async (to) => {
            const ask = async () => { const r = await send('Page.navigate', { url: to }, sessionId); unreached = r.errorText ? `${r.errorText} ${to}` : ''; return r.loaderId; };
            let loaderId = await ask(), at;
            for (let i = 1; i <= 1200; i++) {
                at = (await send('Page.getFrameTree', {}, sessionId)).frameTree.frame;
                if (at.loaderId === loaderId) {
                    if (await run(() => document.readyState).catch(() => '') === 'complete') return;
                } else if (i % 100 === 0) {
                    // The page being left may step back in its history a moment later, as when a dialog closes.
                    // Where that comes just as the new page takes over, the tab returns to the old one.
                    console.log(`  (went to ${to} again: the tab was at ${at.url})`);
                    loaderId = await ask();
                }
                await sleep(25);
            }
            throw new Error(`${to} did not load: the tab is at ${at.url}`);
        };
        /** Give the page a window of this size, in CSS pixels. */
        const size = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
        /** What it is still asked by then never gets a reply. */
        const close = async () => { await send('Target.closeTarget', { targetId }).catch(() => { }); for (const [id, p] of pending) if (p.sessionId === sessionId) settle(id); };
        /** Run `fn` in every page of this tab from now on, before the page's own scripts. */
        const first = (fn) => send('Page.addScriptToEvaluateOnNewDocument', { source: `(${fn})()` }, sessionId);
        await go(url);
        return { run, go, close, size, first, errors };
    }

    /** End every process of it at once, as a phone that kills an app does: nothing is told and nothing is written. */
    const kill = async () => {
        if (process.platform === 'win32') await new Promise((r) => { spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).once('error', r).once('exit', r); });
        else proc.kill('SIGKILL');
        await Promise.race([exited, sleep(10_000)]);
    };
    const close = async () => {
        await Promise.race([send('Browser.close').catch(() => { }), sleep(3_000)]);
        await Promise.race([exited, sleep(5_000)]);
        if (!gone) await kill();
    };
    /** The address of every page there is, whoever opened it. */
    const pages = async () => (await send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page').map((t) => t.url);
    return { open, kill, close, pages };
}
