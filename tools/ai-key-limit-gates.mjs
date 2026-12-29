// tools/ai-key-limit-gates.mjs — a key the learner connects can carry its own
// spending limit, and a limit that is used up is called by its name.
//
// Run:  node tools/ai-key-limit-gates.mjs
//
// A leaked or runaway key costs at most the limit set on it at the provider.
// The app sets no limit of its own; it only makes the provider's easy to find:
//   1  "Sign in with OpenRouter" asks openrouter.ai to prefill a credit limit
//      (and a label) on the key it makes; the learner sees it there and may
//      change or clear it before approving
//   2  the key field names where the limit is set for the three providers that
//      offer one (OpenRouter per key, OpenAI per project, Anthropic per
//      workspace), and says nothing for a model on the learner's own machine
//   3  a request refused because such a limit is spent reads as the limit, not
//      as a wrong key or a busy server, in a connection test and in a failure
//      record
//
// No model, no internet: `fetch` is replaced before any module loads by a spy
// that passes loopback through and refuses everything else, on a scratch
// library set in-process.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

const scratch = mkdtempSync(join(tmpdir(), 'ai-key-limit-gates-'));
process.env.DB_PATH = join(scratch, 'scratch.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
// The provider stub below is loopback, which netSafety.js refuses unless told
// otherwise. Read at module load, so set first.
process.env.ALLOW_PRIVATE_FETCH = '1';
for (const k of ['AI_EXTRA_BODY', 'AI_PROVIDER', 'AI_BASE_URL', 'AI_MODEL', 'AI_API_KEY', 'OPENAI_API_KEY']) delete process.env[k];

const realFetch = globalThis.fetch;
const offHost = [];
globalThis.fetch = async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    const host = new URL(href).hostname;
    if (host !== '127.0.0.1' && host !== 'localhost') { offHost.push(href); throw new Error('gate: no network'); }
    return realFetch(input, init);
};

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const listen = (srv) => new Promise(ok => srv.listen(0, '127.0.0.1', () => ok(srv.address().port)));

// The client modules, bundled from their .ts sources. k() marks a key for
// extraction and returns it unchanged; the real module would start i18next.
const esbuild = createRequire(import.meta.url)('esbuild');
async function loadTs(path) {
    const src = (await esbuild.build({
        entryPoints: [join(process.cwd(), path)],
        bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'silent',
        plugins: [{ name: 'k-only', setup(b) {
            b.onResolve({ filter: /[\\/]i18n$/ }, a => ({ path: a.path, namespace: 'k' }));
            b.onLoad({ filter: /.*/, namespace: 'k' }, () => ({ contents: 'export const k = (s) => s;', loader: 'js' }));
        } }],
    })).outputFiles[0].text;
    return import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
}

const conns = await import('../server/aiConnections.js');
const { createApp } = await import('../server/app.js');
const appServer = createServer(createApp());
const APP = await listen(appServer);
const post = (path, body) => realFetch(`http://127.0.0.1:${APP}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}).then(async r => ({ status: r.status, json: await r.json().catch(() => ({})) }));

try {
    // ── 1 ───────────────────────────────────────────────────────────────────
    console.log('\n1. "Sign in with OpenRouter" asks for a key with a credit limit');
    {
        const before = offHost.length;
        const start = await post('/api/ai/openrouter/start', { callbackUrl: `http://127.0.0.1:${APP}/connect/openrouter` });
        const url = start.json.url ? new URL(start.json.url) : null;
        check('the start answers with an openrouter.ai/auth address', start.status === 200 && url?.origin === 'https://openrouter.ai' && url?.pathname === '/auth', JSON.stringify(start.json));
        // OpenRouter's documented form for `limit`: a positive amount in US
        // dollars below 1,000,000 with at most two decimals. Anything else is
        // dropped there silently and the key gets no limit at all.
        const limit = url?.searchParams.get('limit');
        check('it asks for a credit limit, in the shape openrouter.ai accepts', /^\d{1,6}(\.\d{1,2})?$/.test(limit ?? '') && Number(limit) > 0, String(limit));
        check('the limit is USD 10', Number(limit) === 10, String(limit));
        // The dialog tells the learner the amount before they press Sign in.
        const said = /fills in a USD (\d+(?:\.\d+)?) spending limit/.exec(readFileSync('src/components/settings/connections/AddConnectionDialog.tsx', 'utf8'));
        check('the sign-in line names the same amount the sign-in asks for', said && Number(said[1]) === Number(limit), said ? `says ${said[1]}, asks ${limit}` : 'no amount in the sign-in line');
        check('it names the key, so it can be found on the keys page', (url?.searchParams.get('key_label') ?? '').length > 0, url?.search);
        check('…and keeps what the exchange needs', ['callback_url', 'code_challenge', 'state'].every(p => url?.searchParams.get(p)) && url?.searchParams.get('code_challenge_method') === 'S256', url?.search);
        check('starting fetched nothing (the browser goes there, not the server)', offHost.length === before, offHost.slice(before).join(', '));
        // The server is held open for the return; let it go for the next suite.
        (await import('../server/signInHold.js')).releaseHold?.('openrouter');
    }

    // ── 2 ───────────────────────────────────────────────────────────────────
    console.log('\n2. the key field names where a limit is set, for the providers that have one');
    {
        const providers = await loadTs('src/components/settings/connections/providers.ts');
        const link = (kind) => providers.limitLinkOf?.(kind) ?? null;
        // The expected pages, named here from the providers' own documentation,
        // not read back from the table under test.
        const EXPECTED = {
            openrouter: 'https://openrouter.ai/settings/keys',
            openai: 'https://platform.openai.com/settings/organization/limits',
            anthropic: 'https://platform.claude.com/settings/spend-limits',
        };
        for (const [kind, href] of Object.entries(EXPECTED)) {
            const l = link(kind);
            check(`${kind}: links its own limits page`, l?.url === href, JSON.stringify(l));
            check(`${kind}: names the site in words`, l?.site === new URL(href).hostname, JSON.stringify(l));
        }
        for (const kind of ['ollama', 'custom', 'chatgpt']) {
            check(`${kind}: no limit line (a local model costs nothing; a plan has its own line)`, link(kind) === null, JSON.stringify(link(kind)));
        }
        // That the dialog draws these links (and none for ollama or custom) is
        // checked on the mounted dialog in tools/dialog-gates.mjs.
    }

    // ── 3 ───────────────────────────────────────────────────────────────────
    console.log('\n3. a spent limit reads as the limit');
    {
        // The shapes the providers document for a spent limit. OpenRouter's
        // field is `error.metadata.limit_source`, beside a message that may not
        // say "limit" (its docs' example: "Budget limit exceeded (weekly
        // limit)…" for a guardrail); a key's own limit has no example message,
        // so the one below names no limit and only the field can tell.
        const orBudget = (source, status = 403) => JSON.stringify({ error: { code: status, message: 'Request refused. $10.00 of $10.00 used.', metadata: { limit_source: source, limit_usd: 10, spend_usd: 10 } } });
        const OR_KEY_LIMIT = orBudget('openrouter_key_limit');
        const OR_IN_FLIGHT = JSON.stringify({ error: { code: 402, message: 'This request would exceed your available credits given your current in-flight requests.', metadata: { reason: 'in_flight_budget_exhausted', limit_source: 'openrouter_in_flight_budget' } } });
        const OAI_PROJECT = '{"error":{"message":"You exceeded your project spend limit.","type":"insufficient_quota","code":"project_spend_limit_exceeded"}}';
        const OAI_ORG = '{"error":{"message":"Organization spend limit reached.","code":"organization_spend_limit_exceeded"}}';
        const ANTH_WORKSPACE = '{"type":"error","error":{"type":"invalid_request_error","message":"You have reached your specified workspace API usage limits. You will regain access on 2026-12-01 at 00:00 UTC."}}';

        // Every case goes through a stub provider, so the body is reduced
        // (httpBody.js errorSummary) exactly as a real refusal is before
        // anything classifies it. The stub lists one model, then answers every
        // reply with the body under test.
        const stub = { replies: 0, status: 200, body: '' };
        const stubSrv = createServer((req, res) => {
            if (req.url.endsWith('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"data":[{"id":"stub-model"}]}'); return; }
            stub.replies++;
            res.writeHead(stub.status, { 'content-type': 'application/json' });
            res.end(stub.body);
        });
        const STUB = await listen(stubSrv);
        const ai = await import('../server/ai.js');
        const testWith = async (status, body) => {
            Object.assign(stub, { replies: 0, status, body });
            return conns.testSettings({ ...ai.getAISettings(), provider: 'openai', baseUrl: `http://127.0.0.1:${STUB}/v1`, apiKey: 'sk-gate-1234', model: 'stub-model' });
        };
        for (const [label, status, body] of [
            ['OpenRouter\'s key limit (a 403) is the limit, not a wrong key', 403, OR_KEY_LIMIT],
            ['OpenRouter\'s guardrail budget too', 403, orBudget('openrouter_guardrail_budget')],
            ['OpenRouter\'s workspace budget too', 403, orBudget('openrouter_workspace_budget')],
            ['OpenAI\'s project limit (a 429) is the limit, not a busy server', 429, OAI_PROJECT],
            ['OpenAI\'s organization limit too', 429, OAI_ORG],
            ['Anthropic\'s workspace limit (a 400) is the limit', 400, ANTH_WORKSPACE],
        ]) {
            const tested = await testWith(status, body);
            check(label, !tested.ok && tested.step === 'reply' && tested.reason === 'spend_limit', JSON.stringify(tested));
        }
        // A spent limit sent as a 429 is an answer: waiting a few seconds and
        // asking twice more changes nothing.
        await testWith(429, OAI_ORG);
        check('…and the 429 is asked once, not three times', stub.replies === 1, `${stub.replies} replies asked for`);
        const inFlight = await testWith(402, OR_IN_FLIGHT);
        check('OpenRouter\'s in-flight budget (a short wait) is not called a limit', inFlight.reason !== 'spend_limit', JSON.stringify(inFlight));
        const plain403 = await testWith(403, '{"error":{"message":"Forbidden","code":403}}');
        check('a plain 403 is still a refused key', plain403.reason === 'key', JSON.stringify(plain403));
        const quota = await testWith(429, '{"error":{"code":"insufficient_quota"}}');
        check('a plain insufficient_quota is still no credit', quota.reason === 'credit', JSON.stringify(quota));
        stubSrv.close();

        // A job that fell over to its next model notes why, and the server's
        // own sentence for the refusal names the limit too. Both read the
        // reduced body the model call carries.
        const { errorSummary } = await import('../server/httpBody.js');
        const refusal = (status, body) => ({ httpStatus: status, responseBody: errorSummary(body) });
        const jobs = await import('../server/aiJobs.js');
        const clientError = await import('../server/clientError.js');
        const jobModels = await loadTs('src/components/settings/jobModels.ts');
        for (const [name, status, body] of [['OpenRouter', 403, OR_KEY_LIMIT], ['OpenAI', 429, OAI_PROJECT], ['Anthropic', 400, ANTH_WORKSPACE]]) {
            jobs.noteFallback('small', 0, refusal(status, body), 'model-a');
            const note = jobs.getFallbackNotes().small;
            check(`${name}: the fallback note says the limit`, note?.kind === 'limit' && jobModels.fallbackCause?.(note) === 'limit', JSON.stringify(note));
            const said = clientError.errorBody(refusal(status, body), 500);
            check(`${name}: the server's sentence names the limit, not the key or a wait`, /spending limit/.test(said?.messageKey ?? '') && !/your key|in a moment/.test(said?.messageKey ?? ''), JSON.stringify(said));
        }
        jobs.noteFallback('small', 0, refusal(429, '{"error":{"message":"slow down"}}'), 'model-a');
        check('a plain 429 fallback is still busy', jobModels.fallbackCause?.(jobs.getFallbackNotes().small) === 'busy', JSON.stringify(jobs.getFallbackNotes().small));
        check('a plain 403 sentence still points at the key', /accept your key/.test(clientError.errorBody(refusal(403, '{"error":{"message":"Forbidden"}}'), 500)?.messageKey ?? ''));

        const providers = await loadTs('src/components/settings/connections/providers.ts');
        const text = providers.FAILURE_TEXT?.spend_limit ?? '';
        check('a test that hit the limit has its own sentence', /spending limit/i.test(text) && !/copied/i.test(text), text);

        // The client's copy of the pattern says the same as the server's.
        const { SPEND_LIMIT_RE } = await import('../server/spendLimit.js');
        const clientSource = /const SPEND_LIMIT = \/(.+)\/(\w*);/.exec(readFileSync('src/utils/failureCause.ts', 'utf8'));
        check('the client reads a spent limit by the same pattern as the server',
            clientSource && clientSource[1].toLowerCase() === SPEND_LIMIT_RE.source.toLowerCase() && clientSource[2] === SPEND_LIMIT_RE.flags && SPEND_LIMIT_RE.flags.includes('i'),
            clientSource ? `${clientSource[1]} vs ${SPEND_LIMIT_RE.source}` : 'no SPEND_LIMIT literal in failureCause.ts');

        const { plainCause, failureFix } = await loadTs('src/utils/failureCause.ts');
        // The record as the chat client fills it (server/ai.js): the message
        // keeps the reduced body's first 300 characters, the body is kept whole.
        const inUse = (status, body) => {
            const reduced = errorSummary(body);
            return { message: `Chat request to https://example.test/v1 failed (${status}): ${reduced.slice(0, 300)}`, responseBody: reduced, httpStatus: status };
        };
        // A long message pushes OpenRouter's source past the message's cut.
        const OR_LONG = JSON.stringify({ error: { code: 403, message: `Request refused. ${'This key has spent what it may spend in this period. '.repeat(5)}`, metadata: { limit_source: 'openrouter_key_limit' } } });
        check('the long OpenRouter case does push the source past the message', !inUse(403, OR_LONG).message.includes('openrouter_key_limit'));
        for (const [name, status, body] of [['OpenRouter', 403, OR_KEY_LIMIT], ['OpenRouter, long message', 403, OR_LONG], ['OpenAI', 429, OAI_PROJECT], ['Anthropic', 400, ANTH_WORKSPACE]]) {
            const cause = plainCause(inUse(status, body))?.messageKey ?? '';
            check(`${name}: a job stopped by the limit says so`, /spending limit/i.test(cause), cause);
            check(`${name}: …and does not lead with Try again`, failureFix(inUse(status, body)) !== 'again');
        }
        check('a plain 403 in use is still the key', /didn't accept your key/.test(plainCause({ message: 'failed (403): Forbidden', httpStatus: 403 })?.messageKey ?? ''));

        // An account with no credit left, as each provider says it: the chat
        // card once printed the request line and the JSON body for it.
        const { addCreditUrl, providerWords } = await loadTs('src/utils/failureCause.ts');
        const OR_CREDITS = '{"error":{"message":"Insufficient credits. Add more using https://openrouter.ai/settings/credits","code":402,"source":"openrouter_credits"}}';
        const OR_SMALL = '{"error":{"message":"This request requires more credits, or fewer max_tokens. You requested up to 4096 tokens, but can only afford 1200.","code":402}}';
        const OAI_QUOTA = '{"error":{"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota","code":"insufficient_quota"}}';
        const ANTH_LOW = '{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}';
        const atOR = (status, body) => ({ ...inUse(status, body), endpoint: 'https://openrouter.ai/api/v1' });
        for (const [name, status, body] of [['OpenRouter 402', 402, OR_CREDITS], ['OpenRouter 402, a balance too small for the call', 402, OR_SMALL], ['OpenAI 429 insufficient_quota', 429, OAI_QUOTA], ['Anthropic 400', 400, ANTH_LOW]]) {
            const cause = plainCause(inUse(status, body))?.messageKey ?? '';
            check(`${name}: says the account is out of credit`, /out of credit/.test(cause), cause);
            const told = clientError.aiSentence({ httpStatus: status, responseBody: body })?.error ?? '';
            check(`${name}: …in the server's own answers too`, /out of credit/.test(told), told);
            check(`${name}: …and does not lead with Try again`, failureFix(inUse(status, body)) !== 'again');
        }
        const pause = { message: 'Paused', messageKey: 'Paused', final: true };
        check('a refusal said to be final offers no press; one that only lacks the yes to the model does',
            failureFix(pause) === 'wait' && failureFix({ ...pause, httpStatus: 403, modelPermission: true }) === 'again');
        check('OpenRouter out of credit links its own credits page', addCreditUrl(atOR(402, OR_CREDITS)) === 'https://openrouter.ai/settings/credits', addCreditUrl(atOR(402, OR_CREDITS)));
        check('…another endpoint gets no link, whatever its body names', addCreditUrl(inUse(402, OR_CREDITS)) === null);
        check('…nor does OpenRouter refusing for another reason', addCreditUrl(atOR(429, '{"error":{"message":"Rate limit exceeded"}}')) === null);
        const GEMINI_RATE = '{"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details. Please retry in 31s.","status":"RESOURCE_EXHAUSTED"}}';
        check('Gemini\'s free-tier rate limit is not read as an empty account', !/out of credit/.test(plainCause(inUse(429, GEMINI_RATE))?.messageKey ?? '') && failureFix(inUse(429, GEMINI_RATE)) === 'again', plainCause(inUse(429, GEMINI_RATE))?.messageKey);
        const PACE = { ...inUse(429, '{"error":{"message":"Too many tokens per minute"}}') };
        check('a pace of tokens a minute is a wait, not a request too long', /limiting requests/.test(plainCause(PACE)?.messageKey ?? '') && failureFix(PACE) === 'again', plainCause(PACE)?.messageKey);
        check('a spent limit is still a limit, not no credit', /spending limit/.test(plainCause(inUse(403, OR_KEY_LIMIT))?.messageKey ?? ''));
        // OpenRouter's 403 is about the request or the model; its 401 is the key.
        const MODERATED = '{"error":{"message":"Input was flagged","code":403}}';
        check('OpenRouter refusing a request is not blamed on the key', /didn't let this AI model answer/.test(plainCause(atOR(403, MODERATED))?.messageKey ?? '')
            && /didn't let this AI model answer/.test(clientError.aiSentence({ httpStatus: 403, responseBody: MODERATED, endpoint: 'https://openrouter.ai/api/v1' })?.messageKey ?? ''));
        check('…while its 401 is', /didn't accept the key/.test(plainCause(atOR(401, '{}'))?.messageKey ?? ''));
        check('a 408 is a model that took too long', /took too long/.test(plainCause(inUse(408, '{}'))?.messageKey ?? '') && /took too long/.test(clientError.aiSentence({ httpStatus: 408 })?.messageKey ?? ''));
        check('a server that is loading offers Try again, whatever its sentence names', failureFix({ message: 'The provider answered with an error. Check the address and the key, or try again in a minute.', httpStatus: 503 }) === 'again');
        check('a ChatGPT sign-in that ended goes to the settings, whatever its status', failureFix({ message: 'Your ChatGPT sign-in has ended.', httpStatus: 500 }) === 'settings');
        check('a ChatGPT plan used up for now offers Try again', failureFix({ message: 'x', responseBody: 'subscription_sharing_usage_limit_exceeded', httpStatus: 403 }) === 'again');
        // The course screen gets the message without the body.
        const { withAccountMark } = await import('../server/spendLimit.js');
        const cut = inUse(403, OR_LONG);
        check('a limit named past the message\'s cut still reaches a screen without the body', /spending limit/i.test(plainCause({ message: withAccountMark(cut.message, cut.responseBody), httpStatus: 403 })?.messageKey ?? ''));
        // A refusal the app has no words for keeps what the provider said,
        // without the request line and the JSON around it.
        const odd = inUse(418, '{"error":{"message":"The teapot is busy brewing."}}');
        check('an unknown refusal has no plain cause', plainCause(odd) === null, JSON.stringify(plainCause(odd)));
        check('…and shows the provider\'s own words', providerWords(odd) === 'The teapot is busy brewing.', providerWords(odd));
        check('…or the whole message when the body is not JSON', providerWords({ message: 'Chat request to x failed (418): short and stout', httpStatus: 418, responseBody: 'short and stout' }) === 'Chat request to x failed (418): short and stout');
    }
} finally {
    appServer.close();
    esbuild.stop?.();
    try { (await import('../server/database.js')).default.close(); } catch { /* already closed */ }
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the WAL a moment */ }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
