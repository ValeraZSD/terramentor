#!/usr/bin/env node
// Does the app know a cloud model can see a photo?
//
// Before 2026-10-01 every OpenAI-compatible endpoint answered 'maybe', and
// 'auto' reads 'maybe' as no — so on OpenRouter the paper card ALWAYS said
// "No vision model is configured", under models whose catalogue lists `image`
// (xiaomi/mimo-v2.6-pro, z-ai/glm-5.3-flash, measured that day). The probe now
// reads `/models/<id>/endpoints` on the endpoint the learner configured.
//
// What is held here, against a stub catalogue on loopback and a scratch
// library set IN-PROCESS (a shell prefix has silently failed to apply before):
//   - the catalogue's word becomes 'listed' / 'no', silence stays 'maybe';
//   - a verdict and a missing route are cached, a 429 / 503 / dead socket is
//     not (one blip must not pin a model for ten minutes);
//   - a model id that would walk the URL fetches nothing;
//   - paper marking accepts 'listed', PDF recovery does NOT — it
//     runs unattended, and 'listed' there would send every page of every
//     upload to a billed model on its own.
// No model, no internet.

import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';

const scratch = mkdtempSync(join(tmpdir(), 'vision-capability-gates-'));
process.env.DB_PATH = join(scratch, 'scratch.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
for (const k of ['AI_PROVIDER', 'AI_BASE_URL', 'AI_MODEL', 'AI_API_KEY', 'OPENAI_API_KEY']) delete process.env[k];

const hits = new Map(); // model → requests seen
let busyLeft = 1;
/** Told the model of each Ollama `show` once the stub has the request in hand,
 *  so a check can stop its run after the request left, by order, not a timer. */
let onShow = null;
/** Every model a `show` asked about; `onShow` and `onShowDropped` (told of a
 *  `show` its asker dropped before the answer came) get its number in this
 *  list too, so a check follows its own request, not an earlier one's late
 *  hang-up. */
const shown = [];
let onShowDropped = null;
/** Every model an Ollama picture call was sent to, and told of each. */
const chatted = [];
let onChat = null;
/** Told of a picture call its asker dropped before the answer came. */
let onChatDropped = null;
const server = createServer((req, res) => {
    const m = /^\/v1\/models\/(.+)\/endpoints$/.exec(req.url);
    const model = m ? decodeURIComponent(m[1]) : req.url;
    hits.set(model, (hits.get(model) || 0) + 1);
    const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const arch = (inputs) => ({ data: { id: model, architecture: { input_modalities: inputs }, endpoints: [] } });
    // Ollama's own word on a model; one model's answer never comes.
    if (req.url === '/api/show') {
        let raw = '';
        req.on('data', (c) => { raw += c; });
        req.on('end', () => {
            const asked = JSON.parse(raw || '{}').model;
            const n = shown.push(asked);
            res.on('close', () => { if (!res.writableEnded) onShowDropped?.(asked, n); });
            onShow?.(asked, n);
            if (asked === 'stall') return;
            json(200, { capabilities: asked === 'llava-stub' ? ['completion', 'vision'] : ['completion'] });
        });
        return;
    }
    // An Ollama picture call: which model was sent the picture, then a failure
    // the next model in a list is asked to fix.
    if (req.url === '/api/chat') {
        let raw = '';
        req.on('data', (c) => { raw += c; });
        req.on('end', () => {
            const asked = JSON.parse(raw || '{}').model;
            chatted.push(asked);
            res.on('close', () => { if (!res.writableEnded) onChatDropped?.(asked); });
            onChat?.(asked);
            if (asked === 'slow-eye') return;
            json(500, { error: 'the model failed' });
        });
        return;
    }
    if (model === 'vendor/seeing') return json(200, arch(['text', 'image']));
    if (model === 'vendor/blind') return json(200, arch(['text']));
    if (model === 'vendor/mute') return json(200, { data: { id: model, endpoints: [] } });
    if (model === 'vendor/busy') return busyLeft-- > 0 ? json(429, { error: 'slow down' }) : json(200, arch(['text', 'image']));
    if (model === 'vendor/down') return json(503, { error: 'down' });
    return json(404, { error: 'no such route' });
});
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const PORT = server.address().port;

const db = (await import('../server/database.js')).default;
const ai = await import('../server/ai.js');
const paper = await import('../server/paper.js');

const setting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
setting.run('ai_provider', 'openai');
setting.run('ai_openai_base_url', `http://127.0.0.1:${PORT}/v1`);
setting.run('ai_enabled', 'true');
const useModel = (m) => setting.run('ai_openai_model', m);

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

try {
    console.log('\n--- the catalogue body, read alone ---');
    const v = ai.catalogueVisionVerdict;
    check('image in input_modalities → listed', v({ data: { architecture: { input_modalities: ['text', 'image'] } } }) === 'listed');
    check('text only → no', v({ data: { architecture: { input_modalities: ['text'] } } }) === 'no');
    check('no architecture → null (unknown, not no)', v({ data: { endpoints: [] } }) === null);
    check('an empty list → null', v({ data: { architecture: { input_modalities: [] } } }) === null);
    check('junk → null', v(null) === null && v('x') === null && v({ data: { architecture: { input_modalities: 'image' } } }) === null);

    console.log('\n--- the probe, against the stub catalogue ---');
    check('a model the catalogue says sees → listed', await ai.visionAvailability('vendor/seeing') === 'listed');
    check('...asked once', hits.get('vendor/seeing') === 1);
    check('...and cached: a second call asks nothing', await ai.visionAvailability('vendor/seeing') === 'listed' && hits.get('vendor/seeing') === 1);
    check('a text-only model → no', await ai.visionAvailability('vendor/blind') === 'no');
    check('a catalogue that says nothing → maybe', await ai.visionAvailability('vendor/mute') === 'maybe');
    check('an endpoint without the route (404) → maybe', await ai.visionAvailability('local-model') === 'maybe');
    await ai.visionAvailability('local-model');
    check('...and that answer is cached', hits.get('local-model') === 1, `hits ${hits.get('local-model')}`);
    check('a 429 → maybe for this call', await ai.visionAvailability('vendor/busy') === 'maybe');
    check('...and NOT cached: the next call asks again and gets listed', await ai.visionAvailability('vendor/busy') === 'listed' && hits.get('vendor/busy') === 2);
    await ai.visionAvailability('vendor/down');
    await ai.visionAvailability('vendor/down');
    check('a 503 is never cached', hits.get('vendor/down') === 2, `hits ${hits.get('vendor/down')}`);
    const before = [...hits.values()].reduce((a, b) => a + b, 0);
    check('a model id that walks the URL → maybe', await ai.visionAvailability('../../keys') === 'maybe');
    check('...and fetches nothing', [...hits.values()].reduce((a, b) => a + b, 0) === before);

    console.log('\n--- an Ollama probe ends with the run that asks ---');
    const ollama = { enabled: true, provider: 'ollama', ollamaUrl: `http://127.0.0.1:${PORT}`, model: 'llava-stub' };
    check('an Ollama model that says it sees → yes', await ai.visionAvailability('llava-stub', ollama) === 'yes');
    const stop = new AbortController();
    let stallAsked = false;
    onShow = (asked) => { if (asked === 'stall') { stallAsked = true; stop.abort(); } };
    // Raced against 5 s of its own, so a probe that ignores the stop fails here instead of hanging the suite.
    const stalled = await Promise.race([ai.visionAvailability('stall', { ...ollama, model: 'stall' }, { signal: stop.signal }),
        new Promise((r) => setTimeout(() => r('still waiting'), 5000).unref())]);
    onShow = null;
    check('a probe whose answer never comes ends when the run asking is stopped, as a no', stallAsked && stalled === 'no', `${stalled}, asked: ${stallAsked}`);
    // A picture call on Ollama first asks whether its model thinks; that answer
    // never comes, and the run asking is stopped meanwhile.
    for (const [k, v] of [['ai_provider', 'ollama'], ['ai_ollama_url', `http://127.0.0.1:${PORT}`], ['ai_model', 'stall']]) setting.run(k, v);
    const halt = new AbortController();
    let thinkAsked = false;
    // The question itself is dropped too: the stub hears its asker hang up.
    let thinkShow = null;
    const dropped = new Promise((r) => { onShowDropped = (asked, n) => { if (n === thinkShow) r('dropped'); }; });
    onShow = (asked, n) => { if (asked === 'stall') { thinkAsked = true; thinkShow = n; halt.abort(Object.assign(new Error('Cancelled'), { name: 'AbortError' })); } };
    const halted = await Promise.race([
        ai.transcribeImageToText(Buffer.from('a page'), { signal: halt.signal }).then(() => 'answered', (e) => e?.name || 'failed'),
        new Promise((r) => setTimeout(() => r('still waiting'), 5000).unref())]);
    const hungUp = await Promise.race([dropped, new Promise((r) => setTimeout(() => r('still open'), 5000).unref())]);
    onShow = null;
    onShowDropped = null;
    check('...and a picture call stopped while its model is asked whether it thinks ends then, as stopped', thinkAsked && halted === 'AbortError', `${halted}, asked: ${thinkAsked}`);
    check('...and its question whether the model thinks is dropped with it', hungUp === 'dropped', hungUp);
    // A stopped question is no answer: nothing is kept, and the next call asks again.
    const askedBefore = shown.filter((m) => m === 'stall').length;
    const again = new AbortController();
    onShow = (asked) => { if (asked === 'stall') again.abort(); };
    const thinks = await Promise.race([ai.modelSupportsThinking('stall', { ...ollama, model: 'stall' }, again.signal),
        new Promise((r) => setTimeout(() => r('still waiting'), 5000).unref())]);
    onShow = null;
    // The picture is with the model, which is still at work when the run stops:
    // the request is closed, so the model does not work on for nobody.
    setting.run('ai_model', 'slow-eye');
    const leave = new AbortController();
    const chatDropped = new Promise((r) => { onChatDropped = (asked) => { if (asked === 'slow-eye') r('dropped'); }; });
    onChat = (asked) => { if (asked === 'slow-eye') leave.abort(Object.assign(new Error('Cancelled'), { name: 'AbortError' })); };
    const left = await Promise.race([
        ai.transcribeImageToText(Buffer.from('a page'), { signal: leave.signal }).then(() => 'answered', (e) => e?.name || 'failed'),
        new Promise((r) => setTimeout(() => r('still waiting'), 5000).unref())]);
    const chatHungUp = await Promise.race([chatDropped, new Promise((r) => setTimeout(() => r('still open'), 5000).unref())]);
    onChat = null;
    onChatDropped = null;
    chatted.length = 0;
    check('...and a picture call stopped while the model works on it closes its request', left === 'AbortError' && chatHungUp === 'dropped', `${left}, ${chatHungUp}`);
    setting.run('ai_provider', 'openai');
    check('...and nothing is kept of the stopped question: the next call asks the model again',
        thinks === false && shown.filter((m) => m === 'stall').length === askedBefore + 1, `${thinks}, asked ${shown.filter((m) => m === 'stall').length - askedBefore} more time(s)`);
    const stopped = await ai.transcribeImageToText(Buffer.from('not a photo'), { seenOnly: 'listed', signal: AbortSignal.abort() })
        .then(() => 'answered', (e) => e?.name);
    check('...and a picture call from a stopped run asks no model what it sees', stopped === 'AbortError', String(stopped));

    console.log('\n--- a picture no longer wanted is sent to no model ---');
    const conns = await import('../server/aiConnections.js');
    const jobs = await import('../server/aiJobs.js');
    const eyes = conns.addConnection({ kind: 'ollama', baseUrl: `http://127.0.0.1:${PORT}`, model: 'first-eye' });
    jobs.setJobRoute('vision', [{ connectionId: eyes, model: 'first-eye' }, { connectionId: eyes, model: 'second-eye' }]);
    const ask = (options) => ai.transcribeImageToText(Buffer.from('a photo'), options).then(() => 'answered', (e) => e?.name || 'failed');
    const sentTo = () => JSON.stringify(chatted);
    // Wanted no more while the first model is asked whether it thinks (first,
    // while that answer is not kept yet): no model is sent the picture.
    let want = true;
    onShow = (asked) => { if (asked === 'first-eye') want = false; };
    const midProbe = await ask({ wanted: () => want });
    onShow = null;
    check('a picture no longer wanted while its model is asked whether it thinks is sent to no model',
        midProbe === 'UnwantedError' && sentTo() === '[]' && shown.includes('first-eye'), `${midProbe}, sent to ${sentTo()}`);
    chatted.length = 0;
    const plain = await ask({});
    check('...a picture call whose first model fails is sent to the next one', sentTo() === '["first-eye","second-eye"]', `${plain}, sent to ${sentTo()}`);
    // Wanted no more while the first model has the picture: the second is not sent it.
    want = true;
    chatted.length = 0;
    onChat = (asked) => { if (asked === 'first-eye') want = false; };
    const midCall = await ask({ wanted: () => want });
    onChat = null;
    check('...and one no longer wanted while the first model has it is not sent to the next', midCall === 'UnwantedError' && sentTo() === '["first-eye"]', `${midCall}, sent to ${sentTo()}`);
    jobs.setJobRoute('vision', []);

    console.log('\n--- who may act on "listed" ---');
    useModel('vendor/seeing');
    const seeing = await paper.decidePaperVision();
    check('paper marking: a listed model is used', seeing.use === 'yes' && seeing.model === 'vendor/seeing', JSON.stringify(seeing));
    useModel('vendor/blind');
    check('paper marking: a text-only model is not', (await paper.decidePaperVision()).use === 'no');
    useModel('local-model');
    check('paper marking: an unknown one is not (auto)', (await paper.decidePaperVision()).use === 'no');
    // The control: the rule this replaced, given the same verdict.
    const preFixRule = (cap) => (cap === 'yes' ? 'yes' : 'no');
    check('the pre-fix rule turned a listed model down (the control)', preFixRule('listed') === 'no');

    const src = (f) => readFileSync(new URL(`../server/${f}`, import.meta.url), 'utf8');
    check("PDF recovery does not (it runs unattended)", !src('pdfRecovery.js').includes("'listed'")
        && /cap === 'yes' \? 'yes' : 'no'/.test(src('pdfRecovery.js')));
} finally {
    server.closeAllConnections();
    server.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
// Let the loop drain rather than calling process.exit — the same reason as
// ai-routing-gates.mjs: tearing down while a handle is still closing aborts
// Node on Windows (`!(handle->flags & UV_HANDLE_CLOSING)`, exit 127), which
// reads as a failed suite with every check green.
process.exitCode = fail ? 1 : 0;
setTimeout(() => {
    try { db.close(); } catch { /* already closed */ }
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the OS will */ }
}, 50).unref();
