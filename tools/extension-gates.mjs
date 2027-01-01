// tools/extension-gates.mjs — the optional extension point (server/extension.js,
// src/clientExtension.ts): where a module may come from, and that every hook
// does what its comment says, proved on the REAL app.
//
// Run:  node tools/extension-gates.mjs
//
// createApp() on a loopback port against a scratch library (DB_PATH,
// VAULT_ROOT and DATA_DIR set in-process, before the first import). The
// fixture modules are written into the scratch folder.
//
//   1. Where a module comes from. Only server/extension.js reads
//      TERRAMENTOR_EXTENSION, only server/index.js loads it, and the repository
//      ships no client module.
//   2. Loading. With none named there are no hooks and trust proxy is loopback;
//      a module that names a hook the server does not have, gives one of the
//      wrong type, exports no object, or is named by a relative path is refused.
//   2b. The child-process slot. A real isolated child waits for the hook's
//      release, the release is called once after the child ran (also when it
//      failed), and a hook that throws, rejects or gives no release refuses
//      that run without holding up the next.
//   3. Every hook, through the app: the request guard runs first, the sign-in
//      hook decides a request and adds its fields to the 401 and the status,
//      a refused setting is not written (and a refused provider makes the
//      model status say the model is fixed), the update controls and their row go away, trust
//      proxy follows it, a given setup code is checked and never printed, the
//      model chain and the model fetch are wrapped, a sign-in hook's odd answer
//      fails the request, and a final refusal keeps its own sentence, is sent
//      once through a real model call and falls over to no other model.
//   4. Start. A real `node server/index.js` refuses to start on the module's
//      start problem and on an unknown hook, before anything listens; with a
//      quiet start and a socket of its own it listens there.

import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, existsSync, lstatSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'extension-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
// The credentials file too: a gate below deletes it, and an inherited
// SECRETS_PATH names the operator's real one.
process.env.SECRETS_PATH = join(scratch, 'test.secrets.json');
process.env.HOST = '127.0.0.1';
delete process.env.TERRAMENTOR_EXTENSION;
delete process.env.AUTH_ALLOW_OPEN_REMOTE;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

// --- 1. where a module comes from -------------------------------------------
console.log('\n--- 1. where a module comes from ---');
{
    const serverFiles = (dir) => readdirSync(join(repoRoot, dir), { withFileTypes: true }).flatMap((e) => {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) return e.name === 'node_modules' ? [] : serverFiles(rel);
        return /\.(m?js|cjs)$/.test(e.name) ? [rel] : [];
    });
    const files = [...serverFiles('server'), ...serverFiles('desktop')];
    const readers = files.filter((f) => readFileSync(join(repoRoot, f), 'utf8').includes('TERRAMENTOR_EXTENSION'));
    ok('only server/extension.js reads TERRAMENTOR_EXTENSION', readers.length === 1 && readers[0] === 'server/extension.js', readers.join(', '));
    const loaders = files.filter((f) => /\bloadExtension\(/.test(readFileSync(join(repoRoot, f), 'utf8')) && f !== 'server/extension.js');
    ok('only server/index.js loads it, once', loaders.length === 1 && loaders[0] === 'server/index.js'
        && (readFileSync(join(repoRoot, 'server/index.js'), 'utf8').match(/\bloadExtension\(/g) || []).length === 1, loaders.join(', '));
    const shipped = readdirSync(join(repoRoot, 'src', 'extensions')).filter((n) => n !== 'README.md');
    ok('the repository ships no client module and no texts (src/extensions/ holds its README only)', shipped.length === 0, shipped.join(', '));
    const client = readFileSync(join(repoRoot, 'src', 'clientExtension.ts'), 'utf8');
    const i18n = readFileSync(join(repoRoot, 'src', 'i18n', 'index.ts'), 'utf8');
    ok('the client reads that folder at build time only', client.includes("import.meta.glob<{ default?: ClientExtension }>('./extensions/*.{ts,tsx}', { eager: true })")
        && i18n.includes("import.meta.glob<{ default: Record<string, string> }>('../extensions/texts/*.json', { eager: true })"));
}

// --- 2. loading ----------------------------------------------------------------
console.log('\n--- 2. loading ---');
const B = new URL('../server/', import.meta.url).href;
const ext = await import(B + 'extension.js');
{
    const none = await ext.loadExtension();
    ok('with none named there are no hooks', Object.keys(none).length === 0 && Object.keys(ext.extension()).length === 0 && Object.isFrozen(ext.extension()));
    const misspelt = join(scratch, 'misspelt.mjs');
    writeFileSync(misspelt, 'export default { startProblem: () => null, authenticte: () => null };\n');
    let refused = '';
    try { await ext.loadExtension(misspelt); } catch (e) { refused = e.message; }
    ok('a hook the server does not have is refused by name', /names hooks this server does not have: authenticte/.test(refused), refused);
    const bare = join(scratch, 'bare.mjs');
    writeFileSync(bare, 'export const startProblem = () => null;\n');
    refused = '';
    try { await ext.loadExtension(bare); } catch (e) { refused = e.message; }
    ok('a module with no default object is refused', /has no default export object/.test(refused), refused);
    const mistyped = join(scratch, 'mistyped.mjs');
    writeFileSync(mistyped, "export default { requestGuard: true, listenPath: 5, serverControls: 'no', trustProxy: 'loopback', fileRefusal: 'full', rememberOffers: 'off' };\n");
    refused = '';
    try { await ext.loadExtension(mistyped); } catch (e) { refused = e.message; }
    ok('a hook of the wrong type is refused by name', /wrong type: requestGuard, listenPath, serverControls, fileRefusal, rememberOffers$/.test(refused), refused);
    refused = '';
    try { await ext.loadExtension('extension.mjs'); } catch (e) { refused = e.message; }
    ok('a relative path is refused, before anything is loaded', /is not an absolute path/.test(refused), refused);
    const badTrust = join(scratch, 'bad-trust.mjs');
    writeFileSync(badTrust, "export default { trustProxy: 'nonsense' };\n");
    refused = '';
    try { await ext.loadExtension(badTrust); } catch (e) { refused = e.message; }
    ok('a trustProxy value Express refuses is refused at load, not at the first request', /trustProxy value Express refuses/.test(refused), refused);
    ok('...and none of them left a hook behind, nor a setting this server keeps to itself', Object.keys(ext.extension()).length === 0 && ext.refusedSettings().length === 0 && !ext.offeredHere().accounts && !ext.offeredHere().extended);

    // No module: the app trusts a forwarded address from loopback only, as always.
    const plainApp = (await import(B + 'app.js')).createApp();
    ok('with no module, trust proxy is loopback', plainApp.get('trust proxy') === 'loopback', String(plainApp.get('trust proxy')));
}

// --- 2b. the child-process slot ------------------------------------------------
console.log('\n--- 2b. the child-process slot ---');
{
    const { runIsolated } = await import(B + 'isolatedProcess.js');
    const child = join(scratch, 'slot-child.mjs');
    writeFileSync(child, `import { writeFileSync } from 'node:fs';
import { serveIsolated } from ${JSON.stringify(B + 'isolatedProcess.js')};
serveIsolated(async ({ marker, fail, sleepMs }) => {
    if (sleepMs) await new Promise((r) => { setTimeout(r, sleepMs); });
    writeFileSync(marker, 'ran');
    if (fail) throw new Error('the child says no');
    return { pid: process.pid };
});
`);
    const slotFile = join(scratch, 'slot.mjs');
    writeFileSync(slotFile, 'export default { childSlot: (ask) => globalThis.__slot(ask) };\n');
    let loadedSlot = '';
    try { await ext.loadExtension(slotFile); } catch (e) { loadedSlot = e.message; }
    ok('childSlot is a hook this server has', !loadedSlot, loadedSlot);
    const limits = { heapMb: 64, timeoutMs: 30_000, messages: { timeout: 'timeout', outOfMemory: 'memory', reply: 'reply', stopped: (how) => `stopped ${how}` } };
    const marker = (n) => join(scratch, `slot-marker-${n}`);
    const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
    const settled = (p, ms) => Promise.race([p.then(() => true, () => true), pause(ms).then(() => false)]);
    // A run resolves on the child's reply; its release comes when the child
    // has exited, a moment later. Wait for it, then a little longer for a
    // second one that must not come. Waits are ceilings on the monotonic
    // clock (a wall-clock step cannot cut one short); no assertion reads time.
    const now = () => performance.now();
    const releasedOnce = async (list) => {
        for (const end = now() + 10_000; !list.length && now() < end;) await pause(20);
        await pause(100);
        return list.length === 1;
    };

    const asked = [];
    const released = [];
    let give = null;
    globalThis.__slot = (ask) => { asked.push(ask); return new Promise((r) => { give = r; }); };
    const run = runIsolated(child, { marker: marker(1) }, limits);
    const early = await settled(run, 1500);
    ok('the hook is asked with the child\'s heap ceiling and what it runs', asked.length === 1 && asked[0].heapMb === 64 && asked[0].what === 'slot-child.mjs', JSON.stringify(asked));
    ok('...and no child starts until the hook hands over a release', !early && !existsSync(marker(1)) && typeof give === 'function');
    give?.(() => released.push(existsSync(marker(1))));
    const result = await run.catch((e) => ({ error: e.message }));
    ok('the child runs once it has a release, and the release is called once, after the child ran',
        result?.pid > 0 && existsSync(marker(1)) && await releasedOnce(released) && released[0] === true, JSON.stringify({ result, released }));

    released.length = 0;
    globalThis.__slot = () => () => released.push('failed run');
    let failed = '';
    try { await runIsolated(child, { marker: marker(2), fail: true }, limits); } catch (e) { failed = e.message; }
    ok('a child that fails releases its slot once too', /the child says no/.test(failed) && await releasedOnce(released), JSON.stringify({ failed, released }));

    // A child that cannot start (no program to start it with) never ran: the
    // error says so, apart from a run that failed, and the slot goes back once.
    released.length = 0;
    globalThis.__slot = () => () => released.push('not started');
    const realExec = process.execPath;
    let unstarted = null;
    process.execPath = join(scratch, 'no-such-node.exe');
    try { await runIsolated(child, { marker: marker('unstarted') }, limits); } catch (e) { unstarted = e; } finally { process.execPath = realExec; }
    ok('a child that cannot start is said never to have started, and releases its slot once',
        unstarted?.notStarted === true && !existsSync(marker('unstarted')) && await releasedOnce(released), JSON.stringify({ e: unstarted?.message, notStarted: unstarted?.notStarted, released }));

    for (const [label, hook, said] of [
        ['throws', () => { throw new Error('All slots on this machine are taken'); }, /All slots on this machine are taken/],
        ['rejects', async () => { throw new Error('Over the machine\'s cap'); }, /Over the machine's cap/],
        ['gives no release function', () => 5, /childSlot gave no release function/],
    ]) {
        globalThis.__slot = hook;
        const at = marker(`refused-${label.length}`);
        let refused = '';
        let unstartedHere = false;
        try { await runIsolated(child, { marker: at }, limits); } catch (e) { refused = e.message; unstartedHere = e?.notStarted === true; }
        ok(`a hook that ${label} refuses that run, and no child starts`, said.test(refused) && !existsSync(at), refused);
        ok('...and the refusal says the child never started, keeping the hook\'s words', unstartedHere, JSON.stringify({ refused, notStarted: unstartedHere }));
    }
    released.length = 0;
    globalThis.__slot = () => () => released.push('next');
    const next = await runIsolated(child, { marker: marker(5) }, limits).catch((e) => ({ error: e.message }));
    ok('...without holding up the next run', next?.pid > 0 && await releasedOnce(released), JSON.stringify({ next, released }));

    // A hook that never hands over a release would hold every later run of
    // every kind behind it: the run waits for it only so long.
    released.length = 0;
    let late = null;
    globalThis.__slot = () => new Promise((r) => { late = r; });
    const stuckAt = marker('stuck');
    let stuck = '';
    const waited = runIsolated(child, { marker: stuckAt }, { ...limits, slotWaitMs: 300 }).catch((e) => { stuck = e.message; });
    const gaveUp = await settled(waited, 3000);
    ok('a hook that never hands over a release gives the run up after its wait, saying the machine is busy, and no child starts',
        gaveUp && /busy/i.test(stuck) && !existsSync(stuckAt), JSON.stringify({ gaveUp, stuck }));
    late?.(() => released.push('late'));
    await waited;
    ok('...and a release it hands over after that is given straight back, with still no child',
        await releasedOnce(released) && released[0] === 'late' && !existsSync(stuckAt), JSON.stringify(released));
    released.length = 0;
    globalThis.__slot = () => () => released.push('after');
    const after = await runIsolated(child, { marker: marker(6) }, limits).catch((e) => ({ error: e.message }));
    ok('...and the next run goes ahead', after?.pid > 0 && await releasedOnce(released), JSON.stringify({ after, released }));

    // A run queued behind a child that is only running waits its full time
    // once it reaches the head, however long its turn took to come.
    released.length = 0;
    globalThis.__slot = () => new Promise((r) => { setTimeout(() => r(() => released.push('slow hook')), 50); });
    const longRun = runIsolated(child, { marker: marker('long'), sleepMs: 1200 }, { ...limits, slotWaitMs: 400 });
    const behind = runIsolated(child, { marker: marker('behind') }, { ...limits, slotWaitMs: 400 });
    const [longDone, behindDone] = await Promise.all([longRun, behind].map((p) => p.catch((e) => ({ error: e.message }))));
    for (const end = now() + 5000; released.length < 2 && now() < end;) await pause(20);
    ok('a run whose turn came only after a child ran longer than its wait still gets its slot from a hook that answers in a moment',
        longDone?.pid > 0 && behindDone?.pid > 0 && existsSync(marker('behind')) && released.length === 2, JSON.stringify({ longDone, behindDone, released }));

    // Runs queued behind a hook that stopped answering are turned away at
    // once after the first one's wait: about one wait for all, not one each.
    // One wait for all takes about 4.5 s, one each 12 s; the 10 s ceiling
    // leaves room for a machine that stalls.
    released.length = 0;
    const lates = [];
    globalThis.__slot = () => new Promise((r) => { lates.push(r); });
    const queuedAt = now();
    const queued = [1, 2, 3].map((n) => runIsolated(child, { marker: marker(`queued-${n}`) }, { ...limits, slotWaitMs: 4000 }).then(() => 'ran', (e) => e.message));
    const allGone = await settled(Promise.all(queued), 10_000);
    const took = Math.round(now() - queuedAt);
    const said = await Promise.race([Promise.all(queued), pause(8000).then(() => [])]);
    ok('runs queued behind a hook that stopped answering are all turned away within about one wait, not one wait each, and none starts a child',
        allGone && said.length === 3 && said.every((m) => /busy/i.test(m)) && [1, 2, 3].every((n) => !existsSync(marker(`queued-${n}`))), JSON.stringify({ took, said }));
    // Still silent: a hook that has a slot free but answers after a short
    // read of its own (not within the same tick) still hands it over.
    const quick = [];
    globalThis.__slot = () => new Promise((r) => { setTimeout(() => r(() => quick.push('quick')), 30); });
    const quickRun = await runIsolated(child, { marker: marker('quick') }, { ...limits, slotWaitMs: 1500 }).catch((e) => ({ error: e.message }));
    ok('...while it is silent, a run whose hook answers within a moment still gets its slot', quickRun?.pid > 0 && await releasedOnce(quick), JSON.stringify({ quickRun, quick }));
    for (const r of lates) r(() => released.push('late'));
    for (const end = now() + 2000; released.length < lates.length && now() < end;) await pause(20);
    ok('...each of them still asked the hook, and every release it hands over late is given straight back',
        lates.length === 3 && released.length === 3, JSON.stringify({ asked: lates.length, released }));
    released.length = 0;
    globalThis.__slot = () => new Promise((r) => { setTimeout(() => r(() => released.push('after queue')), 600); });
    const afterQueue = await runIsolated(child, { marker: marker(7) }, { ...limits, slotWaitMs: 1500 }).catch((e) => ({ error: e.message }));
    ok('...and once the hook answers again, the next run waits its full time for a slot', afterQueue?.pid > 0 && await releasedOnce(released), JSON.stringify({ afterQueue, released }));

    const badSlot = join(scratch, 'bad-slot.mjs');
    writeFileSync(badSlot, 'export default { childSlot: 5 };\n');
    let refused = '';
    try { await ext.loadExtension(badSlot); } catch (e) { refused = e.message; }
    ok('a childSlot that is not a function is refused at load', /wrong type: childSlot$/.test(refused), refused);
}

// --- 3. every hook, through the app -------------------------------------------
console.log('\n--- 3. every hook, through the app ---');
const fixture = join(scratch, 'hooks.mjs');
writeFileSync(fixture, `
globalThis.__extensionSeen = [];
export default {
    trustProxy: false,
    requestGuard(req, res, next) {
        if (req.headers['x-refuse'] === '1') return res.status(418).json({ error: 'guarded' });
        next();
    },
    authenticate(req) {
        globalThis.__authAsked = (globalThis.__authAsked || 0) + 1;
        const who = req.headers['x-person'];
        if (who === 'in') return { signedIn: true };
        if (who === 'out') return { signedIn: false, fields: { signInPath: '/elsewhere', authRequired: false, authenticated: true, enabled: false } };
        if (who === 'odd') return false;
        return null;
    },
    setupCode: () => globalThis.__setupCode ?? 'abcd-1234',
    settingRefusal(spec, key) {
        if (globalThis.__refusalThrows) throw new Error('refusal hook broke');
        if (key === 'theme_tint' || key === 'feed_due_per_day') return 'Not on this copy';
        if (globalThis.__labsRefused && key === 'labs_screen_teacher') return 'Not on this copy';
        if (globalThis.__recordRefused && key === 'labs_screen_teacher_record') return 'Not on this copy';
        if (globalThis.__fixedModel && ['ai_provider', 'atlas_naming_model', 'embedding_enabled', 'pdf_recovery_vision_model', 'labs_talk_limit'].includes(key) && spec != null) return 'Not on this copy';
        return null;
    },
    serverControls: false,
    modelChain(chain, job, operation) {
        globalThis.__chainAsked?.push(job + ':' + operation);
        if (globalThis.__chainBroken) throw new TypeError('chain hook broke');
        if (globalThis.__chainAnswer !== undefined) return globalThis.__chainAnswer;
        if (globalThis.__passThrough) return chain;
        if ((job === 'conversation' && globalThis.__chainFinal) || globalThis.__chainFinal === job || globalThis.__chainFinal === 'all') {
            throw Object.assign(new Error('Paused until June'), { final: true, messageKey: 'Paused until {{when}}', params: { when: 'June' } });
        }
        if (job === 'vision') throw Object.assign(new Error('no vision now'), { unavailable: true });
        if (globalThis.__finalMode || globalThis.__shortFinal || globalThis.__verifyFinal) return [{ ...chain[0], provider: 'openai', baseUrl: 'http://127.0.0.1:9/v1', model: 'final-model', enabled: true }];
        return chain.map((s) => ({ ...s, model: 'swapped-' + job }));
    },
    modelFetch: (inner, settings) => async (url, init) => {
        globalThis.__extensionSeen.push(String(url));
        if (globalThis.__finalMode) {
            throw Object.assign(new Error('Paused until June'), { final: true, messageKey: 'Paused until {{when}}', params: { when: 'June' }, httpStatus: 503 });
        }
        if (globalThis.__shortFinal) {
            // A course run: the shape call says "short", the short course is
            // refused for good, and any other call is one the run should not make.
            const body = String(init?.body || '');
            const kind = body.includes('You decide what shape a new course takes') ? 'shape' : body.includes('SHORT COURSE') ? 'short' : 'other';
            globalThis.__shortCalls.push(kind);
            if (kind === 'short' || (kind === 'shape' && globalThis.__shapeFinal)) throw Object.assign(new Error('Paused until June'), { final: true, messageKey: 'Paused until {{when}}', params: { when: 'June' }, httpStatus: 503 });
            if (kind === 'other') return new Response('{"error":{"message":"not part of this gate"}}', { status: 400, headers: { 'Content-Type': 'application/json' } });
            const content = '\`\`\`json\\n{"shape": "short"}\\n\`\`\`';
            if (/"stream"\\s*:\\s*true/.test(body)) {
                return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\\n\\ndata: [DONE]\\n\\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
            }
            return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 5 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (globalThis.__verifyFinal) {
            // A paper exercise is written, and the audit of it is refused for good.
            const body = String(init?.body || '');
            const kind = body.includes('You set ONE exercise') ? 'exercise' : 'audit';
            globalThis.__verifyCalls.push(kind);
            if (kind === 'audit') throw Object.assign(new Error('Paused until June'), { final: true, messageKey: 'Paused until {{when}}', params: { when: 'June' }, httpStatus: 503 });
            const content = JSON.stringify({
                mode: 'document',
                brief: 'Solve the equation 2x + 3 = 11 and show each step of your working.',
                materials: '',
                rubric: [1, 2, 3, 4].map((n) => ({ id: 'r' + n, point: 'Step ' + n + ' of the working is shown', weight: 1 })),
                reference_solution: 'Subtract 3 from both sides: 2x = 8. Divide both sides by 2: x = 4.',
            });
            if (/"stream"\\s*:\\s*true/.test(body)) {
                return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\\n\\ndata: [DONE]\\n\\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
            }
            return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 5 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return inner(url, init);
    },
};
`);
await ext.loadExtension(fixture);

const { default: db, DB_PATH } = await import(B + 'database.js');
if (!DB_PATH.startsWith(scratch)) { console.error(`refusing: the library is ${DB_PATH}, not the scratch one`); process.exit(2); }
const { createApp } = await import(B + 'app.js');
const auth = await import(B + 'auth.js');
const aiJobs = await import(B + 'aiJobs.js');
const aiWire = await import(B + 'aiWire.js');
const tasks = await import(B + 'tasks.js');
const embeddings = await import(B + 'embeddings.js');
const clientError = await import(B + 'clientError.js');
const ai = await import(B + 'ai.js');
const feedGen = await import(B + 'feedGen.js');

const app = createApp();
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const port = server.address().port;

function call(path, { method = 'GET', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json', Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, ...headers } }, (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { text += c; });
            res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, headers: res.headers, json, text }); });
        });
        req.on('error', reject);
        if (body !== undefined) req.write(JSON.stringify(body));
        req.end();
    });
}

{
    ok('trust proxy is the module\'s', app.get('trust proxy') === false, String(app.get('trust proxy')));

    const guarded = await call('/api/auth/status', { headers: { 'X-Refuse': '1' } });
    ok('the request guard runs first, before the public auth routes', guarded.status === 418 && guarded.json?.error === 'guarded', `${guarded.status}`);

    const plain = await call('/api/projects');
    ok('a request the sign-in hook leaves alone meets the password gate as before (no password, this machine: in)', plain.status === 200, `${plain.status}`);
    const out = await call('/api/projects', { headers: { 'X-Person': 'out' } });
    ok('signed out by the hook: 401, authRequired, with its fields (which cannot override the core ones)', out.status === 401 && out.json?.authRequired === true && out.json?.signInPath === '/elsewhere' && out.json?.messageKey === 'Sign in again', JSON.stringify(out.json));
    const odd = await call('/api/projects', { headers: { 'X-Person': 'odd' } });
    ok('a sign-in hook answering neither null nor { signedIn } fails the request, never lets it by', odd.status === 500, `${odd.status}`);
    const status = await call('/api/auth/status', { headers: { 'X-Person': 'out' } });
    ok('...and the auth status says so, with the same fields (which cannot override enabled or authenticated)', status.status === 200 && status.json?.enabled === true && status.json?.authenticated === false && status.json?.signInPath === '/elsewhere', JSON.stringify(status.json));
    const asked = globalThis.__authAsked;
    const one = { headers: { 'x-person': 'in' } };
    const first = auth.extensionAuth(one);
    const again = auth.extensionAuth(one);
    ok('the sign-in hook is asked once per request, its answer kept', globalThis.__authAsked - asked === 1 && first?.signedIn === true && again === first, `asked ${globalThis.__authAsked - asked}`);
    const inside = await call('/api/projects', { headers: { 'X-Person': 'in' } });
    ok('signed in by the hook: through', inside.status === 200, `${inside.status}`);

    // The hook's refusal is final on the auth routes mounted before the gate
    // too: no API key, no connected device, turns it round.
    const apiKey = auth.regenerateApiKey();
    const bearer = { authorization: `Bearer ${apiKey}` };
    const keyOut = await call('/api/auth/apikey', { headers: { 'X-Person': 'out', ...bearer } });
    ok('signed out by the hook, with the API key as a bearer: the key route refuses (401)', keyOut.status === 401 && !keyOut.json?.apiKey, `${keyOut.status} ${JSON.stringify(keyOut.json)}`);
    const turned = await call('/api/auth/apikey/regenerate', { method: 'POST', headers: { 'X-Person': 'out', ...bearer } });
    ok('...and cannot make a new key', turned.status === 401 && auth.getApiKey() === apiKey, `${turned.status}`);
    ok('...nor does the key count as the password for it', auth.hasPasswordCredential({ headers: { 'x-person': 'out', ...bearer } }) === false);
    ok('...nor a connected device as a way in', auth.isRequestAuthenticated({ headers: { 'x-person': 'out' }, remoteAccess: { how: 'device' } }) === false);
    const keyIn = await call('/api/auth/apikey', { headers: { 'X-Person': 'in' } });
    ok('signed in by the hook, no password of the app\'s own: the key route answers', keyIn.status === 200 && keyIn.json?.apiKey === apiKey, `${keyIn.status} ${JSON.stringify(keyIn.json)}`);

    // The other auth routes the gate does not cover: a refused request, even
    // from this machine, gets no device key, sets no first password and ends
    // no sessions. Signing out stays open.
    const devicesMod = await import(B + 'devices.js');
    const offer = devicesMod.createPairingOffer();
    const paired = await call('/api/auth/pair', { method: 'POST', headers: { 'X-Person': 'out' }, body: { code: offer.code } });
    ok('signed out by the hook: a pairing code gets it no device (401), and the code is not spent',
        paired.status === 401 && !/sp_dev=/.test(String(paired.headers['set-cookie'] ?? '')) && (await call('/api/auth/pair', { method: 'POST', body: { code: offer.code } })).status === 200,
        `${paired.status} ${JSON.stringify(paired.json)}`);
    const kept = devicesMod.listDevices().length;
    const ended = await call('/api/auth/sign-out-everywhere', { method: 'POST', headers: { 'X-Person': 'out' } });
    ok('...ends no connected device', ended.status === 401 && devicesMod.listDevices().length === kept && kept > 0, `${ended.status}, ${kept} -> ${devicesMod.listDevices().length}`);
    const firstPw = await call('/api/auth/setup', { method: 'POST', headers: { 'X-Person': 'out' }, body: { password: 'a long first password' } });
    const setByRefused = auth.isAuthEnabled();
    if (setByRefused) auth.clearAuth();
    ok('...and sets no first password', firstPw.status === 401 && !setByRefused, `${firstPw.status} ${JSON.stringify(firstPw.json)}`);
    ok('...while signing out still answers', (await call('/api/auth/logout', { method: 'POST', headers: { 'X-Person': 'out' } })).status === 200);
    devicesMod.removeDevicesExcept?.(null);

    const refused = await call('/api/settings/theme_tint', { method: 'PUT', body: { value: '#336699' } });
    const stored = db.prepare("SELECT value FROM settings WHERE key = 'theme_tint'").get();
    ok('a setting the module refuses: 403 with its keyed sentence, nothing written', refused.status === 403 && refused.json?.messageKey === 'Not on this copy' && !stored, JSON.stringify(refused.json));
    const { parseValue } = await import('../server/settingChanges.js');
    ok('...and the assistant is given that reason, not "a bad value"', parseValue('feed_due_per_day', '40').refused === 'Not on this copy' && parseValue('feed_new_per_project', '40').value === '40', JSON.stringify(parseValue('feed_due_per_day', '40')));
    const allowed = await call('/api/settings/theme', { method: 'PUT', body: { value: 'dark' } });
    ok('...and the others are written as before', allowed.status === 200, JSON.stringify(allowed.json));

    // A deployment that sets the model itself refuses the provider row; the
    // status says so, so the first-run screens do not offer a setup that the
    // server would refuse.
    const free = await call('/api/ai/status');
    ok('the model status says the library chooses its own model when the module allows it', free.status === 200 && free.json?.modelFixed === false, JSON.stringify(free.json?.modelFixed));
    const freeList = await call('/api/ai/connections');
    ok('...and so does the connections list Settings draws', freeList.status === 200 && freeList.json?.modelFixed === false && Array.isArray(freeList.json?.connections), JSON.stringify(freeList.json?.modelFixed));
    // The screen teacher's Labs rows, as the search box finds them and as the assistant reads them.
    const LABS_ROWS = ['labs-screen-teacher', 'labs-screen-teacher-record', 'labs-screen-teacher-limit'];
    const { readSettings } = await import('../server/settingsTools.js');
    const labsFound = async () => {
        const answers = await Promise.all(['screen teacher', 'keep a record of each session', 'spending limit for one session'].map((q) => call(`/api/search?q=${encodeURIComponent(q)}`)));
        const ids = answers.flatMap((a) => (a.json?.settings ?? []).map((s) => s.id));
        return LABS_ROWS.filter((id) => ids.includes(id)).length;
    };
    const labsRead = () => LABS_ROWS.filter((id) => readSettings(id).count === 1).length;
    let labsFree, labsWithFixed, labsRefused, labsThrew, foundFree, foundRefused, readFree, readRefused, recordRefused, foundNoRecord, readNoRecord, fixed, fixedList, fixedWrite, fixedAuth, modelRefused, refusalThrew, threwList;
    const modelRead = () => ['ai-model', 'job-models', 'atlas-names', 'embeddings', 'labs-talk-limit'].filter((id) => readSettings(id).count === 1).length;
    const modelFree = modelRead();
    try {
        labsFree = await call('/api/live/history');
        foundFree = await labsFound();
        readFree = labsRead();
        globalThis.__fixedModel = true;
        labsWithFixed = await call('/api/live/history');
        fixed = await call('/api/ai/status');
        fixedList = await call('/api/ai/connections');
        fixedWrite = await call('/api/settings/ai_provider', { method: 'PUT', body: { value: 'ollama' } });
        fixedAuth = await call('/api/auth/status', { headers: { 'X-Person': 'out' } });
        modelRefused = [modelRead(), /this server sets the AI model/.test(JSON.stringify(readSettings('ai-connections'))) && /pdf_math_recovery = (?!.*pdf_recovery_vision_model)/.test(JSON.stringify(readSettings('pdf-math')))];
        globalThis.__fixedModel = false;
        globalThis.__labsRefused = true;
        labsRefused = await call('/api/live/history');
        foundRefused = await labsFound();
        readRefused = labsRead();
        globalThis.__labsRefused = false;
        globalThis.__recordRefused = true;
        recordRefused = await call('/api/live/history');
        foundNoRecord = await labsFound();
        readNoRecord = labsRead();
        globalThis.__recordRefused = false;
        globalThis.__refusalThrows = true;
        labsThrew = await call('/api/live/history');
        refusalThrew = await call('/api/ai/status');
        threwList = await call('/api/ai/connections');
    } finally {
        globalThis.__fixedModel = globalThis.__labsRefused = globalThis.__recordRefused = globalThis.__refusalThrows = false;
    }
    ok('...and fixed when the module refuses the provider setting, as that write is, on the connections list too', [fixed, fixedList].every((r) => r.status === 200 && r.json?.modelFixed === true) && fixedWrite.status === 403, JSON.stringify([fixed.json?.modelFixed, fixedList.json?.modelFixed, fixedWrite.status]));
    ok('...and a refusal hook that throws leaves both answering, as not fixed', [refusalThrew, threwList].every((r) => r.status === 200 && r.json?.modelFixed === false), JSON.stringify([refusalThrew, threwList].map((r) => [r.status, r.json?.modelFixed])));
    ok('...the page is told which settings are refused, also before signing in, and the assistant offers no row for them and knows who sets the model',['ai_provider', 'embedding_enabled', 'theme_tint'].every((key) => fixedAuth.json?.refused?.includes(key)) && !fixedAuth.json.refused.includes('theme') && modelFree === 5 &&modelRefused[0] === 0 && modelRefused[1],JSON.stringify({ refused: fixedAuth.json?.refused, modelFree, modelRefused }));
    ok('where the module signs people in, the app\'s own ways in and the statistics switch are not offered; its password row still is', ['connect-phone', 'tailscale', 'api-key', 'install-count'].every((id) => readSettings(id).count === 0) && readSettings('password').count === 1);

    ok('the Labs switch reads as refused only when the module refuses that row, not when it fixes the model',
        labsFree.json?.switchRefused === false && labsWithFixed.json?.switchRefused === false && labsRefused.json?.switchRefused === true && labsThrew.status === 200 && labsThrew.json?.switchRefused === false,
        JSON.stringify([labsFree, labsWithFixed, labsRefused, labsThrew].map((r) => [r.status, r.json?.switchRefused])));
    ok('...and the record switch is asked about on its own', labsFree.json?.recordRefused === false && labsRefused.json?.recordRefused === false && recordRefused.json?.recordRefused === true && recordRefused.json?.switchRefused === false, JSON.stringify([labsFree, labsRefused, recordRefused].map((r) => r.json?.recordRefused)));
    ok('...the search box and the assistant offer the screen teacher\'s Labs rows, and neither where the switch is refused',
        foundFree === 3 && readFree === 3 && foundRefused === 0 && readRefused === 0, JSON.stringify({ foundFree, readFree, foundRefused, readRefused }));
    ok('...and all but the record row where the record switch alone is refused', foundNoRecord === 2 && readNoRecord === 2, JSON.stringify({ foundNoRecord, readNoRecord }));

    // The status names the assistant's model, which asks the chain hook.
    globalThis.__chainBroken = true;
    let chainThrew, probe = null;
    try {
        chainThrew = await call('/api/ai/status');
        try { aiJobs.firstChoice('conversation'); } catch (e) { probe = e; }
    } finally { globalThis.__chainBroken = false; }
    ok('a chain hook that breaks costs the status only the name of the chat model', probe instanceof TypeError && chainThrew.status === 200 && chainThrew.json?.chatModel === null, `${probe} ${chainThrew.status} ${JSON.stringify(chainThrew.json?.chatModel)}`);

    // A spent allowance: the job has a model, and the module refuses every call
    // for now. An invitation to start a course asks for the second.
    {
        const up = { available: true, models: [{ name: aiJobs.firstChoice('courses')?.model }] };
        const open = aiJobs.jobOpen('courses', up);
        globalThis.__chainFinal = 'courses';
        let spent, shut;
        try { spent = await call('/api/ai/status'); shut = aiJobs.jobOpen('courses', up); } finally { globalThis.__chainFinal = false; }
        ok('a course can be started now with a model that answers, and not while the module refuses them all', open === true && shut === false && spent.status === 200 && spent.json?.coursesReady === true && spent.json?.coursesNow === false,
            JSON.stringify([open, shut, spent.json?.coursesReady, spent.json?.coursesNow]));
    }

    // A chat turn the module refuses reaches no model: the question, asked
    // again word for word, keeps the one it was really sent to.
    {
        const asked = JSON.stringify({ provider: 'openai', model: 'asked-before', host: 'example.com' });
        const conv = Number(db.prepare("INSERT INTO chat_conversations (title, created_at, updated_at) VALUES ('Paused', ?, ?)").run(new Date().toISOString(), new Date().toISOString()).lastInsertRowid);
        const question = Number(db.prepare("INSERT INTO chat_messages (conversation_id, role, content, asked_with) VALUES (?, 'user', 'Why?', ?)").run(conv, asked).lastInsertRowid);
        db.prepare("INSERT INTO settings (key, value) VALUES ('ai_enabled', 'true') ON CONFLICT(key) DO UPDATE SET value = 'true'").run();
        const mainRows = [['ai_provider', 'openai'], ['ai_openai_base_url', 'http://127.0.0.1:9/v1'], ['ai_openai_model', 'main-model']];
        for (const [k, v] of mainRows) db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
        globalThis.__chainFinal = true;
        let paused;
        try { paused = await call('/api/ai/assistant/stream', { method: 'POST', body: { message: 'Why?', conversationId: conv, timeZone: 'UTC' } }); } finally { globalThis.__chainFinal = false; }
        const left = db.prepare('SELECT id, asked_with FROM chat_messages WHERE conversation_id = ?').all(conv);
        db.prepare('DELETE FROM chat_messages WHERE conversation_id = ?').run(conv);
        db.prepare('DELETE FROM chat_conversations WHERE id = ?').run(conv);
        for (const [k] of mainRows) db.prepare('DELETE FROM settings WHERE key = ?').run(k);
        db.prepare("DELETE FROM settings WHERE key IN ('ai_enabled', 'ai_active_connection')").run();
        db.prepare('DELETE FROM ai_connections').run();
        ok('a chat turn the module refuses leaves the question with the model it was sent to before', /Paused/.test(paused.text) && left.length === 1 && left[0].id === question && left[0].asked_with === asked, `${paused.status} ${paused.text.slice(-200)} ${JSON.stringify(left)}`);
    }

    const [updates, { searchSettings }] = [await call('/api/updates'), await import('../server/settingsSearch.js')];
    ok('serverControls false: no update controls, even on this machine, and no Updates row in Settings, its search or the assistant', updates.status === 200 && updates.json?.controls === false && updates.json.offered === false && readSettings('version').count === 1 && readSettings('updates').count === 0 && !searchSettings('updates', { lang: 'en' }).some((r) => r.id === 'updates'), JSON.stringify([updates.json?.controls, updates.json?.offered, readSettings('updates').context]));

    const logged = [];
    const log = console.log;
    console.log = (...a) => { logged.push(a.join(' ')); };
    let code;
    try { code = auth.announceSetupCode(); } finally { console.log = log; }
    ok('a given setup code is never printed', code === null && !logged.some((l) => /abcd|ABCD/.test(l)), logged.join(' | '));
    ok('...and is the one a remote first password is checked against', auth.checkSetupCode('ABCD-1234') && auth.checkSetupCode(' abcd-1234 ') && !auth.checkSetupCode('ABCD-1235'));
    // Withdrawn: the server's own code takes over, and the given one is
    // neither accepted nor printed.
    globalThis.__setupCode = '';
    const withdrawn = [];
    console.log = (...a) => { withdrawn.push(a.join(' ')); };
    let own;
    try { own = auth.announceSetupCode(); } finally { console.log = log; }
    ok('a withdrawn setup code is no longer accepted', !auth.checkSetupCode('ABCD-1234'));
    ok('...nor printed: the server\'s own code is', typeof own === 'string' && own !== 'ABCD-1234' && auth.checkSetupCode(own) && !withdrawn.some((l) => /ABCD-1234/i.test(l)), withdrawn.join(' | '));
    // A code given as a Promise is no code: never the string it would print as.
    globalThis.__setupCode = Promise.resolve('abcd-1234');
    ok('a setup code answered as a Promise is not accepted as "[object Promise]"', !auth.checkSetupCode('[object Promise]') && !auth.checkSetupCode('abcd-1234'));
    globalThis.__setupCode = undefined;
    auth.clearSetupCode();

    const chain = aiJobs.chainFor('courses');
    ok('the model chain is the module\'s', chain.length > 0 && chain.every((s) => s.model === 'swapped-courses'), JSON.stringify(chain.map((s) => s.model)));
    ok('...and a new array keeps the chain\'s route stamp', chain.listsSet?.job === 'courses' && typeof chain.listsSet?.at === 'string' && !Object.keys(chain).includes('listsSet'), JSON.stringify(chain.listsSet));
    globalThis.__chainAnswer = Object.freeze([Object.freeze({ provider: 'openai', baseUrl: 'http://127.0.0.1:9/v1', model: 'frozen', enabled: true })]);
    let frozen = null;
    try { frozen = aiJobs.chainFor('courses'); } catch (e) { frozen = e; }
    globalThis.__chainAnswer = undefined;
    ok('...a frozen list too, which the module keeps unchanged', Array.isArray(frozen) && frozen[0]?.model === 'frozen' && frozen.listsSet?.job === 'courses', String(frozen?.message ?? JSON.stringify(frozen?.listsSet)));
    // Nothing is connected in this library: a hook that only looks at the
    // chain and hands it back must not send it to the default address.
    globalThis.__passThrough = true;
    let passedOn = null;
    try { passedOn = aiJobs.chainFor('courses'); } catch (e) { passedOn = e; }
    globalThis.__passThrough = false;
    ok('...a chain handed back as it came, with nothing connected, is refused as "no model"', passedOn?.noModel === true && passedOn?.final === true, String(passedOn?.message ?? JSON.stringify(passedOn)));
    // One job holds a course's outline and its lessons: the operation tells them apart.
    globalThis.__chainAsked = [];
    globalThis.__finalMode = true;
    const { generateResponse, streamResponse, streamProjectThinking } = await import(B + 'ai.js');
    for (const operation of ['structure', 'authoring']) await generateResponse('x', '', [], { operation }).catch(() => { });
    try { for await (const _ of streamResponse('x', '', [], { job: 'courses', operation: 'instruments' })); } catch { /* the fetch hook refuses it */ }
    try { for await (const _ of streamResponse('x', '', [], { job: 'courses' })); } catch { /* the same */ }
    // The planning notes an outline is written from say so themselves.
    try { for await (const _ of streamProjectThinking('x', '')); } catch { /* the same */ }
    aiJobs.firstChoice('courses');
    globalThis.__finalMode = false;
    ok('...told the operation a call names, whole or streamed, and none where none is named',
        globalThis.__chainAsked.join() === 'courses:structure,courses:authoring,courses:instruments,courses:undefined,courses:planning_notes,courses:undefined', globalThis.__chainAsked.join());
    globalThis.__chainAsked = undefined;
    let thrown = null;
    try { aiJobs.chainFor('vision'); } catch (e) { thrown = e; }
    ok('...it may refuse a job', thrown?.unavailable === true);
    const head = aiJobs.firstChoice('vision');
    ok('...and a capability probe then reads "no model" instead of failing', head?.unavailable === true);
    globalThis.__chainFinal = true;
    let finalHead = null;
    try { finalHead = aiJobs.firstChoice('conversation'); } catch (e) { finalHead = e; }
    globalThis.__chainFinal = false;
    ok('...the same for a final refusal of a job', finalHead?.unavailable === true, String(finalHead?.message ?? ''));
    for (const [label, answer] of [['an empty list', []], ['a list holding no connection', [null]], ['no list', 'x']]) {
        globalThis.__chainAnswer = answer;
        let bad = null;
        try { aiJobs.chainFor('courses'); } catch (e) { bad = e; }
        ok(`a model chain answering ${label} is an error, not a call to nowhere`, /answered no list of connections/.test(bad?.message ?? ''), String(bad?.message));
    }
    globalThis.__chainAnswer = undefined;

    const fake = async () => new Response('{"data":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    const send = aiWire.wireFetch({ provider: 'openai', baseUrl: 'http://127.0.0.1:9/v1', model: 'm' }, { fetchImpl: fake });
    const res = await send('http://127.0.0.1:9/v1/models', { method: 'GET', headers: {} });
    ok('every model request goes through the module\'s fetch, and its answer comes back', res.status === 200 && globalThis.__extensionSeen.includes('http://127.0.0.1:9/v1/models'), globalThis.__extensionSeen.join(', '));

    const finalErr = Object.assign(new Error('Paused until next month'), { final: true, messageKey: 'Paused until {{when}}', params: { when: 'June' }, httpStatus: 503 });
    ok('a final refusal keeps its own keyed sentence for the page', JSON.stringify(tasks.finalSentence(finalErr)) === JSON.stringify({ final: true, messageKey: 'Paused until {{when}}', params: { when: 'June' } }));
    ok('...any other error carries none', Object.keys(tasks.finalSentence(Object.assign(new Error('x'), { messageKey: 'x' }))).length === 0);
    const pathy = tasks.finalSentence(Object.assign(new Error('x'), { final: true, messageKey: 'Paused for {{who}}', params: { who: 'the copy at /home/alex/library/terramentor.db', n: 3 } }));
    ok('...with a path in a value replaced, as a route sends it', pathy.messageKey === 'Paused for {{who}}' && pathy.params?.who === 'the copy at <path>' && pathy.params?.n === 3, JSON.stringify(pathy));
    const keyPath = tasks.finalSentence(Object.assign(new Error('x'), { final: true, messageKey: 'Cannot open /srv/libraries/one/terramentor.db' }));
    ok('...and a key that quotes a path sent as no key', keyPath.final === true && keyPath.messageKey === undefined, JSON.stringify(keyPath));
    // A task that ends on a final refusal: the line and the record the page
    // reads carry the filled sentence without the path.
    const { task: refusedTask } = tasks.createTask({ kind: 'gate', label: 'gate', origin: { surface: 'feed' }, run: async () => {
        throw Object.assign(new Error('Paused for the copy at /home/alex/library/terramentor.db'), { final: true, messageKey: 'Paused for {{who}}', params: { who: 'the copy at /home/alex/library/terramentor.db' } });
    } });
    for (let i = 0; i < 100 && tasks.listTasks().find((t) => t.id === refusedTask.id)?.status !== 'error'; i++) await new Promise((r) => setTimeout(r, 10));
    const refusedRow = tasks.listTasks().find((t) => t.id === refusedTask.id);
    ok('...and a task ending on it says the sentence with the path replaced, in its line and its record',
        refusedRow?.status === 'error' && !/alex/.test(`${refusedRow.error} ${refusedRow.failure?.message}`) && /<path>/.test(refusedRow.failure?.message ?? ''),
        `${refusedRow?.status} | ${refusedRow?.error} | ${refusedRow?.failure?.message}`);
    tasks.dismissTask?.(refusedTask.id);
    ok('...falls over to no other model, where the same status otherwise would', !aiJobs.fallsOver(finalErr) && aiJobs.fallsOver(Object.assign(new Error('x'), { httpStatus: 503 })));
    ok('...and leaves a document waiting for a model rather than broken', embeddings.isUnavailable(finalErr) === true);
    ok('...and a feed card waiting rather than retried', feedGen.isTransient(finalErr) === false && feedGen.isTransient(Object.assign(new Error('x'), { httpStatus: 503 })) === true);
    ok('...and an endpoint failure says its own sentence too', clientError.endpointBody(null, finalErr)?.messageKey === 'Paused until {{when}}', JSON.stringify(clientError.endpointBody(null, finalErr)));
    ok('...and a route answering with it says its own sentence, not "the endpoint answered 503"', clientError.errorBody(finalErr, 500)?.messageKey === 'Paused until {{when}}', JSON.stringify(clientError.errorBody(finalErr, 500)));

    // The same refusal thrown by the module's fetch, through a real model call.
    globalThis.__finalMode = true;
    const before = globalThis.__extensionSeen.length;
    let called = null;
    try { await ai.generateResponse('Say ready.', '', [], { job: 'courses', operation: 'default' }); } catch (e) { called = e; }
    globalThis.__finalMode = false;
    const sent = globalThis.__extensionSeen.length - before;
    ok('a final refusal from the module\'s fetch, through a real model call: sent once, never retried', sent === 1 && called?.final === true, `sent ${sent}, ${called?.message}`);

    // Every model held back: the status is "paused" before a job is started.
    globalThis.__chainFinal = 'all';
    let heldStatus;
    try { heldStatus = (await call('/api/ai/status')).json; } finally { globalThis.__chainFinal = false; }
    ok('with every model held back the status is paused, in the refusal\'s own words', heldStatus?.paused === true && heldStatus.available === false && heldStatus.messageKey === 'Paused until {{when}}' && heldStatus.params?.when === 'June', JSON.stringify(heldStatus));
    globalThis.__chainFinal = 'conversation';
    let oneHeld;
    try { oneHeld = (await call('/api/ai/status')).json; } finally { globalThis.__chainFinal = false; }
    ok('...and not while one of them still goes out', !oneHeld?.paused, JSON.stringify(oneHeld));

    // A final refusal of the short course refuses the course: it is not
    // built in phases instead, which the same refusal would meet call by call.
    db.prepare("INSERT INTO settings (key, value) VALUES ('ai_enabled', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    globalThis.__shortFinal = true;
    globalThis.__shortCalls = [];
    let run;
    try { run = await call('/api/ai/create-project', { method: 'POST', body: { name: 'Index funds', description: 'A short look at index funds.' } }); } finally { globalThis.__shortFinal = false; }
    const frames = String(run.text || '').split('\n\n').filter((b) => b.startsWith('data: ')).map((b) => { try { return JSON.parse(b.slice(6)); } catch { return {}; } });
    ok('a short course refused for good is not built in phases instead', globalThis.__shortCalls.includes('short') && !globalThis.__shortCalls.includes('other') && !frames.some((f) => f.phase === 'sized' && f.by === 'fallback'),
        `${globalThis.__shortCalls.join(',')} | ${frames.map((f) => `${f.phase}/${f.shape ?? ''}/${f.by ?? ''}`).join(' ')}`);
    // The same refusal one call earlier, on the call that decides the shape.
    globalThis.__shortFinal = true;
    globalThis.__shapeFinal = true;
    globalThis.__shortCalls = [];
    let shaped;
    try { shaped = await call('/api/ai/create-project', { method: 'POST', body: { name: 'Index funds', description: 'A short look at index funds.' } }); } finally { globalThis.__shortFinal = false; globalThis.__shapeFinal = false; }
    const shapeFrames = String(shaped.text || '').split('\n\n').filter((b) => b.startsWith('data: ')).map((b) => { try { return JSON.parse(b.slice(6)); } catch { return {}; } });
    ok('...nor is a course whose shape call was refused for good', globalThis.__shortCalls.join(',') === 'shape' && !shapeFrames.some((f) => f.phase === 'sized' && f.by === 'fallback'),
        `${globalThis.__shortCalls.join(',')} | ${shapeFrames.map((f) => `${f.phase}/${f.shape ?? ''}/${f.by ?? ''}`).join(' ')}`);

    // A final refusal of a widget build leaves the widget unrecorded and ends
    // the run, rather than asking for the same widget again at once.
    const course = db.prepare("INSERT INTO projects (name) VALUES ('Waves')").run().lastInsertRowid;
    const topic = db.prepare("INSERT INTO nodes (project_id, title) VALUES (?, 'Wave speed')").run(course).lastInsertRowid;
    db.prepare("INSERT INTO feed_items (node_id, kind, seq, content) VALUES (?, 'plan', 0, '{\"parts\":[]}')").run(topic);
    const lesson = db.prepare("INSERT INTO feed_items (node_id, kind, seq, content) VALUES (?, 'lesson', 1, ?)").run(topic, 'Waves move.\n\n```widget\nA slider for the wave speed.\n```\n').lastInsertRowid;
    globalThis.__finalMode = true;
    const sentBefore = globalThis.__extensionSeen.length;
    let widgetErr = null;
    try { await feedGen.generateForNode(topic); } catch (e) { widgetErr = e; } finally { globalThis.__finalMode = false; }
    const widgetMeta = JSON.parse(db.prepare('SELECT meta FROM feed_items WHERE id = ?').get(lesson).meta || '{}');
    ok('a widget build refused for good: asked once, the run ends with the refusal, the widget not marked failed',
        widgetErr?.final === true && globalThis.__extensionSeen.length - sentBefore === 1 && !widgetMeta.widget?.failed,
        `sent ${globalThis.__extensionSeen.length - sentBefore}, ${widgetErr?.message}, ${JSON.stringify(widgetMeta)}`);

    // The same at each feed step that records a failure for good: placing a
    // bank's questions by part, the mastery check written ahead, the paper
    // exercise. A refusal of the copy is no verdict on the topic.
    const refusedStep = async (title, seed) => {
        const node = db.prepare("INSERT INTO nodes (project_id, title) VALUES (?, ?)").run(course, title).lastInsertRowid;
        const plan = seed(node);
        globalThis.__finalMode = true;
        const before = globalThis.__extensionSeen.length;
        let err = null;
        try { await feedGen.generateForNode(node); } catch (e) { err = e; } finally { globalThis.__finalMode = false; }
        const meta = JSON.parse(db.prepare('SELECT meta FROM feed_items WHERE id = ?').get(plan).meta || '{}');
        return { err, sent: globalThis.__extensionSeen.length - before, meta };
    };
    const lessonRow = (node, seq, status = 'ready') =>
        db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, status) VALUES (?, 'lesson', ?, 'A part.', ?)").run(node, seq, status);
    const placed = await refusedStep('Wave length', (node) => {
        const plan = db.prepare("INSERT INTO feed_items (node_id, kind, seq, content) VALUES (?, 'plan', 0, ?)").run(node, JSON.stringify({ parts: [{ title: 'One' }, { title: 'Two' }] })).lastInsertRowid;
        lessonRow(node, 1);
        const qs = [1, 2, 3, 4].map((n) => ({ uuid: `bank-${node}-${n}`, type: 'multiple_choice', question: `Question ${n}?`, options: ['Yes', 'No'], correct_answer: 'Yes' }));
        db.prepare("INSERT INTO quizzes (node_id, title, questions) VALUES (?, 'Bank', ?)").run(node, JSON.stringify(qs));
        return plan;
    });
    ok('placing a bank by part, refused for good: asked once, the run ends with the refusal, the map not marked failed',
        placed.err?.final === true && placed.sent === 1 && placed.meta.bankParts === undefined, `sent ${placed.sent}, ${placed.err?.message}, ${JSON.stringify(placed.meta)}`);
    const checked = await refusedStep('Wave height', (node) => {
        const plan = db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, meta) VALUES (?, 'plan', 0, ?, ?)").run(node, JSON.stringify({ parts: [{ title: 'One' }] }), JSON.stringify({ headStart: { parts: 1 } })).lastInsertRowid;
        lessonRow(node, 1, 'consumed');
        return plan;
    });
    ok('a mastery check written ahead, refused for good: the run ends with the refusal, the check not marked skipped',
        checked.err?.final === true && checked.meta.skippedCheck === undefined, `sent ${checked.sent}, ${checked.err?.message}, ${JSON.stringify(checked.meta)}`);
    const practised = await refusedStep('Wave energy', (node) => {
        const plan = db.prepare("INSERT INTO feed_items (node_id, kind, seq, content) VALUES (?, 'plan', 0, ?)").run(node, JSON.stringify({ parts: [{ title: 'One' }] })).lastInsertRowid;
        lessonRow(node, 1);
        db.prepare("INSERT INTO feed_items (node_id, kind, seq, content) VALUES (?, 'question', 2, '{}')").run(node);
        return plan;
    });
    ok('a paper exercise refused for good: asked once, the run ends with the refusal, the exercise not marked skipped',
        practised.err?.final === true && practised.sent === 1 && practised.meta.skippedPractice === undefined, `sent ${practised.sent}, ${practised.err?.message}, ${JSON.stringify(practised.meta)}`);
    // Only the second call refused: the exercise is written, its audit is
    // refused for good. That is no missing verdict: the exercise is not kept
    // unverified and the refused model is not asked again.
    const paper = await import(B + 'paper.js');
    const audited = db.prepare("INSERT INTO nodes (project_id, title) VALUES (?, 'Wave period')").run(course).lastInsertRowid;
    globalThis.__verifyFinal = true;
    globalThis.__verifyCalls = [];
    let auditErr = null;
    let exercise;
    try { exercise = await paper.generatePaperExercise(audited, 'Wave period'); } catch (e) { auditErr = e; } finally { globalThis.__verifyFinal = false; }
    ok('an exercise whose audit is refused for good: not kept unverified, the audit asked once, the run ends with the refusal',
        auditErr?.final === true && exercise === undefined && globalThis.__verifyCalls.join(',') === 'exercise,audit',
        `${globalThis.__verifyCalls.join(',')} | ${auditErr?.message} | ${JSON.stringify(exercise)?.slice(0, 120)}`);

    // The credentials backup and restore a module may use: a linked credentials
    // file is read and replaced where it points, as the app's own writes do;
    // neither writes through a link at the other end.
    const secrets = await import(B + 'secrets.js');
    const file = secrets.secretsFile();
    const target = join(scratch, 'target.secrets.json');
    writeFileSync(target, '{"format":"terramentor-secrets","version":1,"secrets":{"a":"1"}}');
    ok('the credentials file the gate replaces is the scratch one', file.startsWith(scratch), file);
    if (!file.startsWith(scratch)) { console.error(`refusing: the credentials file is ${file}, not a scratch one`); process.exit(2); }
    rmSync(file, { force: true });
    let linked = true;
    try { symlinkSync(target, file, 'file'); } catch { linked = false; }
    if (!linked) console.log('  (link checks skipped: this account cannot make a link)');
    else {
        const backup = join(scratch, 'backup.secrets.json');
        ok('a backup of a linked credentials file copies the file it points to', secrets.copyCredentialsTo(backup) === true && readFileSync(backup, 'utf8') === readFileSync(target, 'utf8'));
        const victim = join(scratch, 'victim.txt');
        writeFileSync(victim, 'untouched');
        const planted = join(scratch, 'planted.secrets.json');
        symlinkSync(victim, planted, 'file');
        let refused = '';
        try { secrets.copyCredentialsTo(planted); } catch (e) { refused = e.code || e.message; }
        ok('a backup never writes through a link at its destination', refused === 'EEXIST' && readFileSync(victim, 'utf8') === 'untouched', refused);
        // A link planted at the fixed name the restore once used: the restore
        // makes its own new file under a fresh name and never touches that one
        // (the old code removed it first). The create flags and the flush are
        // not pinned here: a gate cannot see them from outside.
        const plantedRestore = `${target}.restoring`;
        symlinkSync(victim, plantedRestore, 'file');
        const from = join(scratch, 'from.secrets.json');
        writeFileSync(from, '{"format":"terramentor-secrets","version":1,"secrets":{}}');
        secrets.replaceCredentialsFrom(from);
        const beside = readdirSync(dirname(target)).filter((n) => n.startsWith(basename(target) + '.') && n.endsWith('.tmp'));
        let plantedKept = false;
        try { plantedKept = lstatSync(plantedRestore).isSymbolicLink(); } catch { /* removed */ }
        ok('a restore lands where the link points, the link kept, nothing written through a link, no temporary file left',
            readFileSync(victim, 'utf8') === 'untouched' && readFileSync(target, 'utf8') === readFileSync(from, 'utf8')
            && lstatSync(file).isSymbolicLink() && beside.length === 0, JSON.stringify(beside));
        ok('...and the file at the old fixed name is left as it was, not removed or used', plantedKept && readFileSync(victim, 'utf8') === 'untouched');
        rmSync(`${target}.restoring`, { force: true });
        const fromLink = join(scratch, 'from-link.secrets.json');
        symlinkSync(victim, fromLink, 'file');
        refused = '';
        try { secrets.replaceCredentialsFrom(fromLink); } catch (e) { refused = e.message; }
        ok('a restore refuses a backup that is a link', /is a link/.test(refused) && readFileSync(target, 'utf8') === readFileSync(from, 'utf8'), refused);
        // A link whose target is missing: the restore creates the target, the link stays.
        const missing = join(scratch, 'missing.secrets.json');
        rmSync(file, { force: true });
        symlinkSync(missing, file, 'file');
        secrets.replaceCredentialsFrom(from);
        let stillLink = false;
        try { stillLink = lstatSync(file).isSymbolicLink(); } catch { /* gone */ }
        let landed = '';
        try { landed = readFileSync(missing, 'utf8'); } catch { /* not written */ }
        ok('a restore through a link to a missing file writes that file and keeps the link', stillLink && landed === readFileSync(from, 'utf8'), `link ${stillLink}, target ${landed ? 'written' : 'absent'}`);
        rmSync(file, { force: true });
        symlinkSync(target, file, 'file');
    }
}
server.close();

// --- 4. start --------------------------------------------------------------------
console.log('\n--- 4. start ---');
function start(moduleFile, waitFor, ms = 60_000) {
    const dir = mkdtempSync(join(scratch, 'start-'));
    const env = { ...process.env, DB_PATH: join(dir, 'test.db'), VAULT_ROOT: join(dir, 'vault'), DATA_DIR: dir, SECRETS_PATH: join(dir, 'test.secrets.json'), PORT: '0', HOST: '127.0.0.1', TERRAMENTOR_EXTENSION: moduleFile, NODE_ENV: 'production' };
    return new Promise((resolve) => {
        const child = spawn(process.execPath, [join(repoRoot, 'server', 'index.js')], { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        let done = false;
        const finish = (code) => { if (done) return; done = true; clearTimeout(timer); child.kill(); resolve({ code, out }); };
        const timer = setTimeout(() => finish('timeout'), ms);
        const seen = (c) => { out += c; if (waitFor && waitFor.test(out)) finish('seen'); };
        child.stdout.setEncoding('utf8').on('data', seen);
        child.stderr.setEncoding('utf8').on('data', seen);
        child.on('exit', (code) => finish(code));
    });
}
{
    const refuse = join(scratch, 'refuse.mjs');
    writeFileSync(refuse, "export default { startProblem: () => 'the fixture says no' };\n");
    const r = await start(refuse);
    ok('a start problem stops the server before it listens', r.code === 1 && /Refusing to start: the fixture says no/.test(r.out) && !/Server running at|listening on its socket/.test(r.out), `${r.code} ${r.out.slice(-300)}`);

    for (const [label, thrown] of [['an Error with no message', 'new Error()'], ['an empty string', "''"]]) {
        const file = join(scratch, `throws-${label.length}.mjs`);
        writeFileSync(file, `export default { startProblem: () => { throw ${thrown}; } };\n`);
        const t = await start(file, /Server running at/);
        ok(`a start problem hook that throws ${label} stops the server too`, t.code === 1 && /Refusing to start/.test(t.out) && !/Server running at/.test(t.out), `${t.code} ${t.out.slice(-300)}`);
    }

    const misspelt = join(scratch, 'misspelt.mjs');
    const m = await start(misspelt);
    ok('so does a hook the server does not have', m.code === 1 && /Refusing to start: TERRAMENTOR_EXTENSION: .* names hooks this server does not have: authenticte/.test(m.out) && !/Server running at/.test(m.out), `${m.code} ${m.out.slice(-300)}`);

    const sock = process.platform === 'win32' ? `\\\\.\\pipe\\tm-extension-gates-${process.pid}` : join(scratch, 'app.sock');
    const quiet = join(scratch, 'quiet.mjs');
    writeFileSync(quiet, `export default { quietStart: true, listenPath: ${JSON.stringify(sock)} };\n`);
    const q = await start(quiet, /Server listening on its socket/);
    ok('a quiet start on a socket of its own: no start-up model work, listening there and on no port',
        q.code === 'seen' && /Quiet start: start-up model work is not started/.test(q.out) && !/Server running at/.test(q.out), `${q.code} ${q.out.slice(-300)}`);
    if (process.platform !== 'win32' && existsSync(sock)) rmSync(sock, { force: true });
}

try { db.close(); } catch { /* already closed */ }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold a file a moment longer */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
