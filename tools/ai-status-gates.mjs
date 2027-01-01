// tools/ai-status-gates.mjs — what the app says about its AI connection.
//
// Run:  node tools/ai-status-gates.mjs
//
// WHY. A new install has no model connected, and its settings rows hold only
// defaults — provider `ollama`, no model. The status rule had no word for
// "nothing connected", so it fell through to those defaults: the assistant's
// header named Ollama and its notice said "No model selected — choose a model
// in Settings", beside a home card asking the learner to connect a model, which
// reads as broken ("I never chose Ollama"). It is worst on a machine that
// happens to run Ollama, where the default address answers.
//
// So this boots the REAL app on a scratch library, with a stub Ollama and a
// stub OpenAI-compatible server on loopback (the default Ollama address
// answering is the worst case), reads `/api/ai/status` as the
// browser does, and hands each answer to the client's ONE status rule
// (`src/utils/aiStatus.ts`, bundled with esbuild). Every state is walked: a
// fresh library, AI off, an Ollama connection in use with no model yet, a
// working connection, an unreachable one, and the last connection removed.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'ai-status-gates-'));
process.env.DB_PATH = join(scratch, 'scratch.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
// The OpenAI-compatible model list goes through netSafety.js, which refuses
// loopback; the stub IS loopback. Read at module load, so set first.
process.env.ALLOW_PRIVATE_FETCH = '1';
for (const k of ['AI_EXTRA_BODY', 'AI_PROVIDER', 'AI_BASE_URL', 'AI_MODEL', 'AI_API_KEY', 'OPENAI_API_KEY', 'AI_OLLAMA_URL']) delete process.env[k];

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const listen = (srv) => new Promise(ok => srv.listen(0, '127.0.0.1', () => ok(srv.address().port)));

// ── stubs: an Ollama and an OpenAI-compatible server, each with one model ──
const json = (res, body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
// How many times each model list was fetched: the status is asked often, the list should not be.
const listed = { ollama: 0, openai: 0 };
const ollamaStub = createServer((req, res) => {
    if (req.url.startsWith('/api/tags')) { listed.ollama++; return json(res, { models: [{ name: 'stub:9b', model: 'stub:9b' }] }); }
    res.writeHead(404); res.end();
});
const openaiStub = createServer((req, res) => {
    if (req.url.startsWith('/v1/models')) { listed.openai++; return json(res, { object: 'list', data: [{ id: 'stub-model', object: 'model' }] }); }
    res.writeHead(404); res.end();
});
const OLLAMA = `http://127.0.0.1:${await listen(ollamaStub)}`;
const OPENAI = `http://127.0.0.1:${await listen(openaiStub)}/v1`;
// The default Ollama address, answering: a fresh library on a machine that runs
// Ollama. Env, because the library itself must stay untouched (no rows at all).
process.env.AI_OLLAMA_URL = OLLAMA;

// ── the client's status rule, bundled; i18n replaced by an English echo ────
const stub = join(scratch, 'i18n-stub.js');
writeFileSync(stub, "export const k = (s) => s;\nexport default { t: (k, o) => k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => (o && o[n] != null ? String(o[n]) : '')) };\n");
const outfile = join(scratch, 'aiStatus.mjs');
await esbuild.build({
    stdin: { contents: ['utils/aiStatus', 'utils/failureCause', 'utils/report', 'refusedSettings'].map((m) => `export * from './src/${m}.ts';`).join('\n'), resolveDir: repoRoot },
    bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
    plugins: [{ name: 'stub-i18n', setup(build) { build.onResolve({ filter: /(^|\/)i18n$/ }, () => ({ path: stub })); } }],
});
const S = await import(pathToFileURL(outfile).href);

// ── the real app, in-process ───────────────────────────────────────────────
const { default: db } = await import('../server/database.js');
const { createApp } = await import('../server/app.js');
const appServer = createServer(createApp());
const APP_PORT = await listen(appServer);
const api = (path, init = {}) => fetch(`http://127.0.0.1:${APP_PORT}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(init.headers || {}) } });
const status = async () => (await api('/api/ai/status')).json();
const put = (key, value) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);

/** Everything a surface shows about a status: the badge, the dot, the notice. */
const shown = (s) => {
    const health = S.aiHealth(s);
    const info = S.describeAIUnavailable(s);
    return { badge: S.providerLabel(s), dot: health.level, dotLabel: health.label, tooltip: health.detail, headline: info.headline, detail: info.detail, connect: !!info.connect, usable: S.isAIUsable(s) };
};
const CONNECT_HEADLINE = 'Connect an AI model';

console.log('\n--- a fresh library, nothing connected ---');
let s = await status();
// `ai_web_search` is the one row a new library is given: it names no model and no address.
check('the scratch library has no AI rows at all', db.prepare("SELECT COUNT(*) n FROM settings WHERE key LIKE 'ai\\_%' ESCAPE '\\' AND key <> 'ai_web_search'").get().n === 0);
check('…and the default Ollama address answers (the reviewers\' machine)', s.available === true, JSON.stringify({ available: s.available, error: s.error }));
let v = shown(s);
check('the server says nothing is connected, and the notice to connect a model, not to choose one', s.connected === false && v.headline === CONNECT_HEADLINE, JSON.stringify([s.connected, v.headline]));
check('…with the home card\'s way in (Connect OpenRouter / Other ways), in its words', v.connect === true && /OpenRouter takes one press to connect/.test(v.detail), v.detail);
check('no provider is named anywhere a surface shows', !/ollama/i.test(JSON.stringify(v)), JSON.stringify(v));
check('the badge says there is no AI model (not "Not connected", which read as no internet), its dot a warning, not an error', v.badge === 'No AI model' && v.dotLabel === 'No AI model' && v.dot === 'warning', JSON.stringify(v));

console.log('\n--- AI switched off ---');
put('ai_enabled', 'false');
v = shown(await status());
check('off outranks not connected: the off message, a grey dot, no connect buttons', v.headline === 'AI features are turned off' && v.dot === 'offline' && v.connect === false, JSON.stringify(v));
put('ai_enabled', 'true');

console.log('\n--- an Ollama connection in use, no model yet ---');
let r = await api('/api/ai/connections', { method: 'POST', body: JSON.stringify({ kind: 'ollama', baseUrl: OLLAMA }) });
const ollamaConn = await r.json();
check('adding it puts it in use', r.ok && ollamaConn.activeId === ollamaConn.id, JSON.stringify(ollamaConn));
s = await status();
v = shown(s);
check('connected: now it IS "choose a model", it names the server chosen, and has no connect buttons', s.connected === true && v.headline === 'No model selected' && v.badge === 'Ollama' && v.connect === false, JSON.stringify([s.connected, v]));

console.log('\n--- …with a model, working ---');
put('ai_model', 'stub:9b');
v = shown(await status());
check('usable, green, provider and model', v.usable && v.dot === 'online' && v.badge === 'Ollama' && /stub:9b/.test(v.tooltip), JSON.stringify(v));

console.log('\n--- an OpenAI-compatible connection in use, working ---');
r = await api('/api/ai/connections', { method: 'POST', body: JSON.stringify({ kind: 'custom', baseUrl: OPENAI }) });
const customConn = await r.json();
r = await api(`/api/ai/connections/${customConn.id}/use`, { method: 'POST' });
put('ai_openai_model', 'stub-model');
s = await status();
v = shown(s);
check('usable and green, named by its address', s.provider === 'openai' && v.usable && v.dot === 'online' && v.badge === 'Local', JSON.stringify({ provider: s.provider, ...v }));
{
    // The assistant asks on open, every minute, and as each answer starts and
    // ends; every ask listed the provider's models over the network.
    // The route's cache reads Date.now, and this server runs in this process:
    // the instant is pinned for the block, so a paused run (a loaded CI box)
    // cannot age the cached answer past HEALTH_OK_MS between the asks.
    const realNow = Date.now;
    const pinned = realNow();
    Date.now = () => pinned;
    try {
        await status(); // the cache filled at the pinned instant
        const before = listed.openai;
        await Promise.all([status(), status(), status(), status()]);
        for (let i = 0; i < 3; i++) await status();
        check('asked seven more times at once and in a row: the model list is not fetched again', listed.openai === before, `${listed.openai - before} more fetches`);
        put('ai_openai_model', 'stub-model-2');
        const after = (await status()).model;
        check('…but a change to the AI settings is a new question, answered at once', listed.openai === before + 1 && after === 'stub-model-2', `fetches ${listed.openai - before}, model ${after}`);
        put('ai_openai_model', 'stub-model');
    } finally {
        Date.now = realNow;
    }
}

console.log('\n--- who answers the assistant, by name ---');
{
    const main = await status();
    let who = S.chatAnswerer(main);
    check('no list of its own: the assistant answers with the main model', main.chatModel?.model === 'stub-model' && !who.ownModel && who.provider === 'Local' && who.model === 'stub-model', JSON.stringify({ chat: main.chatModel, who }));
    // A deployment that sets a model address ignores the jobs' own lists, by design: lift it for this case.
    delete process.env.AI_OLLAMA_URL;
    await api('/api/ai/jobs/conversation', { method: 'PUT', body: JSON.stringify({ route: [{ connectionId: customConn.id, model: 'stub-model-2' }] }) });
    const listed2 = await status();
    who = S.chatAnswerer(listed2);
    check('a list of its own, set in Settings: the status names its first model beside the main one', listed2.model === 'stub-model' && listed2.chatModel?.model === 'stub-model-2' && who.ownModel && who.model === 'stub-model-2', JSON.stringify({ main: listed2.model, chat: listed2.chatModel }));
    await api('/api/ai/jobs/conversation', { method: 'PUT', body: JSON.stringify({ route: [] }) });
    process.env.AI_OLLAMA_URL = OLLAMA;
    const chat = (host, model, provider = 'openai') => S.chatAnswerer({ ...main, chatModel: { provider, model, host } });
    who = chat('api.anthropic.com', 'claude-x');
    check('a list of its own: its first model is named, and marked as not the one checked', who.ownModel && who.provider === 'Anthropic' && who.model === 'claude-x', JSON.stringify(who));
    who = chat(null, 'gemma:9b', 'ollama');
    check('…also when that one runs on Ollama', who.ownModel && who.provider === 'Ollama', JSON.stringify(who));
    who = chat('api.anthropic.com', 'stub-model');
    check('the same model name at another provider is another model', who.ownModel && who.provider === 'Anthropic', JSON.stringify(who));
    const named = (baseUrl, more = {}) => S.providerLabel({ ...main, baseUrl, ...more });
    const got = [named('https://openrouter.ai/api/v1'), named('https://api.anthropic.com/v1'), named('https://api.openai.com/v1'), named('https://generativelanguage.googleapis.com/v1beta/openai'),
        named('https://api.openai.com/v1', { apiFormat: 'chatgpt' }), named('https://notopenai.com/v1'), named('http://192.168.1.20:8080/v1')];
    check('a known provider is named, an unknown address stays itself', JSON.stringify(got) === JSON.stringify(['OpenRouter', 'Anthropic', 'OpenAI', 'Google', 'ChatGPT', 'notopenai.com', '192.168.1.20']), JSON.stringify(got));
    who = S.chatAnswerer({ ...main, enabled: false, chatModel: { provider: 'openai', model: 'claude-x', host: 'api.anthropic.com' } });
    check('with AI off nothing else is named', !who.ownModel, JSON.stringify(who));
}

console.log('\n--- a connection in use that does not answer ---');
r = await api('/api/ai/connections', { method: 'POST', body: JSON.stringify({ kind: 'custom', baseUrl: 'http://127.0.0.1:9/v1', saveAnyway: true }) });
const deadConn = await r.json();
await api(`/api/ai/connections/${deadConn.id}/use`, { method: 'POST' });
put('ai_openai_model', 'stub-model');
s = await status();
v = shown(s);
check('red, "can\'t reach", the server\'s own reason, no connect buttons', s.connected === true && v.dot === 'error' && /^Can.t reach Local$/.test(v.headline) && /on this computer isn't running\. Open it/.test(v.detail) && !/127\.0|ECONN/.test(v.detail) && v.connect === false, JSON.stringify(v));
const paused = { ...s, paused: true, error: 'AI is paused for now.', messageKey: undefined };
const held = shown(paused);
check('AI held back on purpose is "Paused" with a grey dot, in its own words, with nothing to repair', held.dot === 'offline' && held.dotLabel === 'Paused' && held.headline === 'AI is paused for now.' && held.detail === '' && !held.connect && !held.usable, JSON.stringify(held));

console.log('\n--- where the server sets the model ---');
const broken = [{ message: 'x', httpStatus: 401 }, { message: 'Insufficient credits', httpStatus: 402, endpoint: 'https://openrouter.ai/api/v1' }, { message: 'x', httpStatus: 404 }, { message: 'No model selected' }];
const elsewhere = broken.map(S.failureFix);
S.setRefusedSettings(['ai_provider']);
const downs = [s, { ...s, connected: false }, { ...s, model: '' }].map(shown);
check('down, not connected or without a model: one sentence, nothing to connect, no server named', downs.every((d) => d.headline === "The AI can't be reached right now" && d.dot === 'error' && !d.connect && !/Settings|Local|ollama/i.test(d.headline + d.detail + d.tooltip)), JSON.stringify(downs));
check('…switched off is still the learner\'s switch, and a pause its own sentence', shown({ ...s, enabled: false }).dot === 'offline' && JSON.stringify(shown(paused)) === JSON.stringify(held));
check('no failure sends the learner to Settings or to pay, as each does elsewhere', JSON.stringify(elsewhere) === '["settings","credit","settings","settings"]' && broken.every((f) => S.failureFix(f) === 'again' && !S.addCreditUrl(f)) && S.failureFix({ message: 'x', noModel: true }) === 'again' && S.failureFix({ message: 'maximum context length is 8192 tokens', httpStatus: 400 }) === 'wait', JSON.stringify([elsewhere, broken.map(S.failureFix)]));
check('a problem report leaves out the unused defaults', !('AI provider' in S.diagnostics({ version: null, aiProvider: 'ollama', aiModel: 'm' })));
// Drawn for real: what leads to the AI settings elsewhere leads nowhere here.
const ways = join(scratch, 'ways.cjs');
const fake = { 'i18n$': 'export const k = (s) => s, currentLocale = () => "en"; export default { t: (s) => s, language: "en" };', 'react-i18next$': 'export const useTranslation = () => ({ t: (s) => s });', 'hooks/useAppNavigate$': 'export const useAppNavigate = () => () => {};', '/api$': 'export const api = {};', '/store$': 'export const useStore = () => () => {};' };
await esbuild.build({
    stdin: { contents: `import { createElement as h } from 'react'; import { renderToStaticMarkup as draw } from 'react-dom/server';
        import Link, { AiSettingsButton } from './src/components/AiSettingsLink'; import Waiting from './src/components/deck/WordListWaiting'; export { setRefusedSettings } from './src/refusedSettings';
        export const shown = () => [draw(h(Link, null, 'Set it')), draw(h(AiSettingsButton, { onLeave() {} }, 'Set it')), draw(h(Waiting, { projectId: 1, place: 'alone', onStarted() {}, status: { words: 2, sentences: 0, chosen: true, modelReady: false, running: false } }))];`, resolveDir: repoRoot, loader: 'tsx' },
    bundle: true, format: 'cjs', platform: 'node', jsx: 'automatic', outfile: ways, logLevel: 'silent',
    plugins: [{ name: 'fakes', setup(build) { for (const [end, contents] of Object.entries(fake)) { build.onResolve({ filter: new RegExp(end) }, () => ({ path: end, namespace: 'fake' })); } build.onLoad({ filter: /.*/, namespace: 'fake' }, ({ path }) => ({ contents: fake[path] })); } }],
});
const W = createRequire(import.meta.url)(ways);
const open = W.shown();
W.setRefusedSettings(['ai_provider']);
const shut = W.shown();
check('a link, a button and a waiting word list lead to the AI settings elsewhere, and not here', open.every((h) => /<button/.test(h)) && open[2].includes('Set up AI')
    && shut[0] === 'Set it' && shut[1] === '' && !shut[2].includes('Set up AI') && /<button[^>]*disabled=""/.test(shut[2]), JSON.stringify([open, shut]));
S.setRefusedSettings(undefined);

console.log('\n--- every connection removed ---');
for (const c of [deadConn, customConn, ollamaConn]) await api(`/api/ai/connections/${c.id}`, { method: 'DELETE' });
v = shown(s = await status());
check('back to nothing connected, said the same way as a fresh library', s.connected === false && v.headline === CONNECT_HEADLINE && v.connect && !/ollama/i.test(JSON.stringify(v)), JSON.stringify({ connected: s.connected, ...v }));

console.log('\n--- how long a status answer is kept ---');
{
    const { statusHealth, HEALTH_OK_MS, HEALTH_FAIL_MS } = await import('../server/ai.js');
    let t = 1_000_000;
    let calls = 0;
    let answer = { available: true, models: [] };
    const opts = { check: async () => { calls++; return answer; }, now: () => t };
    const settingsA = { provider: 'openai', baseUrl: 'http://a.example/v1', apiKey: 'k1' };
    await statusHealth(settingsA, opts);
    t += HEALTH_OK_MS - 1;
    await statusHealth(settingsA, opts);
    check('a reachable answer is reused until it is HEALTH_OK_MS old', calls === 1, `${calls} checks`);
    t += 1;
    await statusHealth(settingsA, opts);
    check('…and checked again after', calls === 2, `${calls} checks`);
    await statusHealth({ ...settingsA, apiKey: 'k2' }, opts);
    check('a different key is a different question', calls === 3, `${calls} checks`);
    await statusHealth({ ...settingsA, apiKey: 'k2' }, { ...opts, fresh: true });
    check('a check a person asked for (the settings button) always asks', calls === 4, `${calls} checks`);
    answer = { available: false, error: 'Nothing is listening' };
    const settingsB = { ...settingsA, baseUrl: 'http://b.example/v1' };
    await statusHealth(settingsB, opts);
    t += HEALTH_FAIL_MS - 1;
    await statusHealth(settingsB, opts);
    check('an unreachable answer is kept only HEALTH_FAIL_MS (a burst of asks), so "start it, retry" is fresh', calls === 5, `${calls} checks`);
    t += 1;
    answer = { available: true, models: [] };
    const back = await statusHealth(settingsB, opts);
    check('…then the server that came back is seen', calls === 6 && back.available === true, `${calls} checks`);
    let thrown = 0;
    const boom = { check: async () => { calls++; throw new Error('boom'); }, now: () => t };
    for (let i = 0; i < 2; i++) { try { await statusHealth({ provider: 'x' }, boom); } catch { thrown++; } }
    check('a check that throws is not remembered', thrown === 2 && calls === 8, `${thrown} thrown, ${calls} checks`);
    check('fresh course creation does not go through it', !/statusHealth/.test(readFileSync(join(repoRoot, 'server/routes/createProject.js'), 'utf8')));

    // A check already running at the press may predate the fix just made: theirs starts now.
    let release;
    const slow = { check: () => { calls++; return new Promise((r) => { release = r; }); }, now: () => t };
    const settingsC = { ...settingsA, baseUrl: 'http://c.example/v1' };
    const tick = () => new Promise((r) => setImmediate(r));
    const older = statusHealth(settingsC, slow);
    const joined = statusHealth(settingsC, slow);
    await tick();
    check('asks at the same time share one check', calls === 9 && joined === older, `${calls} checks`);
    const firstRelease = release;
    const pressed = statusHealth(settingsC, { ...slow, fresh: true });
    await tick();
    check('…but a pressed "check" does not join one already running', calls === 10 && pressed !== older, `${calls} checks`);
    firstRelease({ available: false });
    release({ available: true, models: [] });
    check('…and gets its own answer', (await pressed).available === true);
    await older;
}

for (const srv of [ollamaStub, openaiStub, appServer]) srv.close();
db.close();
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the WAL a moment */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
