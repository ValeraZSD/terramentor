// A headless Chromium with as many tabs as a suite asks for, over the DevTools
// protocol, that can be killed and started again on the same profile.
//
// Every tab is a window of its own and nothing of it is throttled: a tab in the
// background of another would run its timers once a second.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const FLAGS = ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio', '--disable-sync',
    '--disable-background-networking', '--disable-component-update', '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--lang=en-US', '--edge-skip-compat-layer-relaunch',
    '--remote-debugging-port=0'];
/** What Chromium ends with when another one has the profile. */
const PROFILE_IN_USE = 21;

/**
 * Start `exe` on `profile`, a folder of the caller's.
 * `more`: flags beside its own. `timeZone`: the zone every tab is in, instead of this computer's.
 */
export async function startTabs(exe, profile, { more = [], timeZone = null, tries = 20 } = {}) {
    const portFile = join(profile, 'DevToolsActivePort');
    rmSync(portFile, { force: true });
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
    ws.onclose = () => { for (const p of pending.values()) p.bad(new Error('the browser is gone')); pending.clear(); };
    ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.method === 'Runtime.exceptionThrown') {
            const d = m.params.exceptionDetails;
            tabs.get(m.sessionId)?.errors.push(d.exception?.description ?? d.text);
        }
        const p = m.id === undefined ? null : pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        if (m.error) p.bad(new Error(`${m.error.message} (${p.method})`)); else p.ok(m.result);
    };
    const send = (method, params = {}, sessionId = undefined) => new Promise((ok, bad) => {
        if (ws.readyState !== WebSocket.OPEN) return bad(new Error(`the browser is gone (${method})`));
        pending.set(++next, { ok, bad, method });
        ws.send(JSON.stringify({ id: next, method, params, sessionId }));
    });

    async function open(url) {
        const { targetId } = await send('Target.createTarget', { url: 'about:blank', newWindow: true });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        const errors = [];
        tabs.set(sessionId, { errors });
        await send('Page.enable', {}, sessionId);
        await send('Runtime.enable', {}, sessionId);
        if (timeZone) await send('Emulation.setTimezoneOverride', { timezoneId: timeZone }, sessionId);
        /** Run `fn` in the page with these arguments (JSON) and return what it resolves to. */
        const run = async (fn, ...args) => {
            const r = await send('Runtime.evaluate', { expression: `(${fn})(${args.map(a => JSON.stringify(a) ?? 'undefined').join(', ')})`, awaitPromise: true, returnByValue: true }, sessionId);
            if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
            return r.result.value;
        };
        /** Go to `to` and wait until the new page has loaded. */
        const go = async (to) => {
            const { loaderId } = await send('Page.navigate', { url: to }, sessionId);
            for (let i = 0; i < 1200; i++) {
                const at = await send('Page.getFrameTree', {}, sessionId);
                if (at.frameTree.frame.loaderId === loaderId && await run(() => document.readyState).catch(() => '') === 'complete') return;
                await sleep(25);
            }
            throw new Error(`${to} did not load`);
        };
        const close = () => send('Target.closeTarget', { targetId }).catch(() => { });
        /** Give the page a window of this size, in CSS pixels. */
        const size = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
        /** Run `fn` in every page of this tab from now on, before the page's own scripts. */
        const first = (fn) => send('Page.addScriptToEvaluateOnNewDocument', { source: `(${fn})()` }, sessionId);
        await go(url);
        return { run, go, close, size, first, errors };
    }

    /** End every process of it at once, as a phone that kills an app does: nothing is told and nothing is written. */
    const kill = async () => {
        if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        else proc.kill('SIGKILL');
        await Promise.race([exited, sleep(10_000)]);
    };
    const close = async () => {
        await Promise.race([send('Browser.close').catch(() => { }), sleep(3_000)]);
        await Promise.race([exited, sleep(5_000)]);
        if (!gone) await kill();
    };
    return { open, kill, close };
}
