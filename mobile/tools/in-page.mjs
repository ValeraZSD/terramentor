#!/usr/bin/env node
// Runs JavaScript in the page of a debug build and prints what it gives, as JSON.
//
//   node mobile/tools/in-page.mjs "<expression, may be awaited>" [--app <package>]
//
// Needs adb on the PATH and one phone or emulator (ANDROID_SERIAL picks one).
// Only a debug build opens its web view to this.
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { app: { type: 'string', default: 'com.terramentor.app.dev' } } });
if (positionals.length !== 1) {
    console.error('Usage: node mobile/tools/in-page.mjs "<expression>" [--app <package>]');
    process.exit(2);
}
const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8' }).trim();

let port = null;
try {
    const pid = adb('shell', 'pidof', values.app).split(/\s+/)[0];
    port = adb('forward', 'tcp:0', `localabstract:webview_devtools_remote_${pid}`);
    const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const page = pages.find((p) => p.type === 'page');
    if (!page) throw new Error('the app shows no page');
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    const answer = await new Promise((resolve, reject) => {
        const late = setTimeout(() => reject(new Error('no answer within 30 seconds')), 30_000);
        socket.onerror = () => reject(new Error('the page could not be reached'));
        socket.onopen = () => socket.send(JSON.stringify({
            id: 1,
            method: 'Runtime.evaluate',
            params: { expression: positionals[0], awaitPromise: true, returnByValue: true, userGesture: true, replMode: true },
        }));
        socket.onmessage = (message) => {
            const data = JSON.parse(message.data);
            if (data.id !== 1) return;
            clearTimeout(late);
            resolve(data);
        };
    });
    socket.close();
    const failure = answer.error ?? answer.result.exceptionDetails;
    if (failure) throw new Error(failure.exception?.description ?? failure.message ?? failure.text);
    console.log(JSON.stringify(answer.result.result.value ?? null, null, 1));
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
} finally {
    if (port) adb('forward', '--remove', `tcp:${port}`);
}
