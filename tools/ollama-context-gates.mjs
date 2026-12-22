// tools/ollama-context-gates.mjs — every Ollama chat asks for enough context.
//
// Run:  node tools/ollama-context-gates.mjs
//
// What it holds (server/ollamaContext.js and the Ollama calls in server/ai.js):
//   - a call sends `options.num_ctx`, sized to hold its prompt and the answer.
//     The sizes are pinned on prompt lengths measured from the app itself
//     (1 Dec 2026, the model bench's cases through a recording Ollama): a quiz
//     prompt is ~5,800 characters and gets 8,192; a lesson prompt is
//     30,000-30,150 characters (~7,200 tokens in local tokenizers, ~10,800 in
//     Claude's) and gets 16,384, or 32,768 for a model that thinks first (a
//     thinking 9B spent 5,000-11,500 tokens on a lesson); an assistant turn
//     (~21,000 Claude tokens, ~60,000 characters) gets 32,768;
//   - Chinese, Japanese and Korean text counts more per character than English;
//   - pictures count toward the size; a prompt past every step gets the top one;
//   - a model never gets a smaller size than it was given before, so Ollama does
//     not reload it on every switch between short and long work; another model
//     (or the same name on another server) starts from its own need, and a
//     trailing slash on the address is the same server;
//   - the plain call, the stream, the picture reading and the one-word key test
//     each send the size their OWN messages need, through a stub Ollama that
//     records each request body;
//   - every `.chat(` or `.generate(` call in a server file that uses Ollama
//     sends a num_ctx.
//
// Why: Ollama gives a model 4,096 tokens on a card under 24 GiB unless the
// request asks for more, and cuts a longer prompt, so on an 8 GB card every
// lesson came back empty. Scratch DB and VAULT_ROOT, set in-process.

import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'ollama-context-gates-'));
process.env.DB_PATH = join(scratch, 'scratch.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
for (const k of ['AI_PROVIDER', 'AI_BASE_URL', 'AI_MODEL', 'AI_OLLAMA_URL', 'AI_API_KEY', 'OPENAI_API_KEY', 'AI_EXTRA_BODY']) delete process.env[k];

let fail = 0;
let pass = 0;
function check(name, ok, detail = '') {
    if (ok) { pass++; console.log(`  ok   ${name}`); }
    else { fail++; console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
}
const section = (s) => console.log(`\n${s}`);

const { ollamaContextFor, resetOllamaContext } = await import('../server/ollamaContext.js');

// A prompt of `chars` characters of plain English-like text (or of `ch`).
const prompt = (chars, ch = 'x') => [{ role: 'system', content: ch.repeat(chars) }, { role: 'user', content: 'go' }];
const fresh = (msgs, opts) => { resetOllamaContext(); return ollamaContextFor('http://h', 'm', msgs, opts); };

section('the size follows the work');
{
    check('a quiz prompt (5,800 characters) gets 8,192', fresh(prompt(5800)) === 8192, String(fresh(prompt(5800))));
    check('a lesson prompt (30,150 characters) gets 16,384', fresh(prompt(30150)) === 16384, String(fresh(prompt(30150))));
    check('...and 32,768 when the model thinks first', fresh(prompt(30150), { thinking: true }) === 32768);
    check('an assistant turn (60,000 characters) gets 32,768', fresh(prompt(60000)) === 32768, String(fresh(prompt(60000))));
    check('a 300,000-character prompt gets 131,072', fresh(prompt(300000)) === 131072, String(fresh(prompt(300000))));
    check('a prompt past every step gets the top step, never more', fresh(prompt(2_000_000)) === 131072);
    check('a prompt of 20,000 characters, which fits 8,192 alone but not with the answer, moves up', fresh(prompt(20000)) === 16384);
    check('6,000 characters of Japanese count as a token each: 16,384, where 6,000 of English or Russian get 8,192',
        fresh(prompt(6000, '学')) === 16384 && fresh(prompt(6000)) === 8192 && fresh(prompt(6000, 'ж')) === 8192,
        `${fresh(prompt(6000, '学'))} / ${fresh(prompt(6000))} / ${fresh(prompt(6000, 'ж'))}`);
    const pics = [{ role: 'user', content: 'read this', images: Array(5).fill('a') }];
    check('pictures count toward the size (five pictures, a short line: 16,384)', fresh(pics) === 16384, String(fresh(pics)));
}

section('a model is never shrunk');
{
    resetOllamaContext();
    ollamaContextFor('http://h', 'm', prompt(30150));
    check('after a lesson, a quiz on the same model keeps 16,384', ollamaContextFor('http://h', 'm', prompt(5800)) === 16384);
    check('...the same server written with a trailing slash is the same', ollamaContextFor('http://h/', 'm', prompt(5800)) === 16384);
    check('...another model starts from its own need', ollamaContextFor('http://h', 'other', prompt(5800)) === 8192);
    check('...and the same name on another server does too', ollamaContextFor('http://h2', 'm', prompt(5800)) === 8192);
    ollamaContextFor('http://h', 'm', prompt(60000));
    check('...while a bigger prompt still moves it up', ollamaContextFor('http://h', 'm', prompt(10)) === 32768);
}

section('every Ollama call sends it');
{
    const O = { bodies: [] };
    O.server = createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            let json = null;
            try { json = JSON.parse(body); } catch { /* not JSON */ }
            O.bodies.push({ url: req.url, json });
            if (req.url === '/api/show') { // a model named thinking-* says it can think
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ capabilities: ['completion', 'vision', ...(/^thinking-/.test(json?.model) ? ['thinking'] : [])] }));
                return;
            }
            const done ={ model: 'local-model', created_at: new Date().toISOString(), done: true, done_reason: 'stop' };
            if (json?.stream) {
                res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
                res.write(`${JSON.stringify({ ...done, done: false, message: { role: 'assistant', content: 'streamed' } })}\n`);
                res.end(`${JSON.stringify({ ...done, message: { role: 'assistant', content: '' } })}\n`);
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ...done, message: { role: 'assistant', content: 'answered' } }));
        });
    });
    await new Promise((r) => O.server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${O.server.address().port}`;
    process.env.AI_PROVIDER = 'ollama';
    process.env.AI_OLLAMA_URL = url;
    process.env.AI_MODEL = 'local-model';

    const ai = await import('../server/ai.js');
    const sent = () => [...O.bodies].reverse().find(b => b.url === '/api/chat')?.json?.options?.num_ctx;
    const lesson = 'y'.repeat(30150);

    resetOllamaContext();
    const plain = await ai.generateResponse('Write a quiz.', 'You write quizzes.', [], { operation: 'questions', job: 'questions' });
    check('a plain call sends num_ctx 8,192 for a short prompt', plain === 'answered' && sent() === 8192, String(sent()));
    resetOllamaContext();
    await ai.generateResponse('Write the lesson.', lesson, [], { operation: 'lessons', job: 'lessons' });
    check('...and 16,384 for a lesson prompt', sent() === 16384, String(sent()));

    resetOllamaContext();
    let streamed = '';
    for await (const part of ai.streamResponse('hi', lesson, [], { job: 'conversation' })) {
        if (part.type === 'content') streamed += part.content;
    }
    check('a stream sends the size its own messages need', streamed === 'streamed' && sent() === 16384, String(sent()));

    // A tool loop that falls over to Ollama mid-turn brings another model's
    // reasoning, and the app's own note of who wrote it, with its messages.
    for await (const _ of ai.streamResponse([
        { role: 'user', content: 'q' },
        { role: 'assistant', content: null, tool_calls: [], reasoning_content: 'secret', reasoning_details: [{ type: 'reasoning.encrypted', data: 'x' }], reasoning_model: 'm' },
        { role: 'assistant', content: 'no reasoning', reasoning_model: 'm' },
    ], '', [], { job: 'conversation' })) { /* only the request matters */ }
    const fell = [...O.bodies].reverse().find(b => b.url === '/api/chat')?.json?.messages;
    check('...and none of another model\'s reasoning', fell?.length === 3 && !/reasoning_/.test(JSON.stringify(fell)), JSON.stringify(fell));

    // The page reading may write up to 8,192 tokens (its num_predict), so the
    // room after the prompt covers that, not the usual 4,096.
    const chat = () => [...O.bodies].reverse().find(b => b.url === '/api/chat')?.json;
    const png = Buffer.from([137, 80, 78, 71]);
    resetOllamaContext();
    await ai.transcribeImageToText(png, { job: 'vision' });
    check('a page reading leaves room for the 8,192 tokens it may write: 16,384',
        sent() === 16384 && chat()?.options?.num_predict === 8192, JSON.stringify(chat()?.options));
    resetOllamaContext();
    await ai.transcribeImageToText(png, { job: 'vision', prompt: lesson });
    check('...and a long instruction moves it up to 32,768', sent() === 32768, String(sent()));
    resetOllamaContext();
    await ai.transcribeImageToText(png, { job: 'vision', model: 'thinking-vision' });
    check('a model that thinks by default reads the page with thinking off',
        chat()?.model === 'thinking-vision' && chat()?.think === false, JSON.stringify({ model: chat()?.model, think: chat()?.think }));
    await ai.transcribeImageToText(png, { job: 'vision' });
    check('...and a model that cannot think is sent no think field', chat()?.model === 'local-model' && !('think' in (chat() || {})),
        JSON.stringify({ model: chat()?.model, think: chat()?.think }));

    resetOllamaContext();
    const tiny = { provider: 'ollama', ollamaUrl: url, model: 'local-model', enabled: true };
    await ai.tinyReplyFor(tiny);
    check('the one-word key test sends 8,192 on a fresh model', sent() === 8192, String(sent()));
    await ai.generateResponse('Write the lesson.', lesson, [], { operation: 'lessons', job: 'lessons' });
    await ai.tinyReplyFor(tiny);
    check('...and keeps the 16,384 a lesson gave the same model', sent() === 16384, String(sent()));
    // Closed and awaited, keep-alive sockets included: exiting while a socket
    // is still closing aborts Node on Windows under load (libuv async.c assertion).
    O.server.closeAllConnections();
    await new Promise((r) => O.server.close(r));
}

section('no Ollama chat in server/ without it');
{
    const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'server');
    const files = [];
    const walk = (d) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
            if (e.isDirectory()) walk(join(d, e.name));
            else if (e.name.endsWith('.js')) files.push(join(d, e.name));
        }
    };
    walk(serverDir);
    const missing = [];
    let calls = 0;
    for (const f of files) {
        const src = readFileSync(f, 'utf8');
        // A file that talks to Ollama through its client; any client variable's chat or generate.
        if (!/from\s+['"](\.\/ollamaClient\.js|ollama)['"]/.test(src)) continue;
        for (const m of src.matchAll(/\.(chat|generate)\(/g)) {
            calls++;
            const window = src.slice(Math.max(0, m.index - 1500), m.index + 600);
            if (!/num_ctx/.test(window)) missing.push(`${f.slice(serverDir.length + 1)}:${src.slice(0, m.index).split('\n').length}`);
        }
    }
    check(`every Ollama .chat( / .generate( call names num_ctx (${calls} found)`, calls >= 4 && missing.length === 0, missing.join(', '));
}

console.log(`\n${pass} passed, ${fail} failed`);
// Ended, not killed: process.exit() while better-sqlite3's or a socket's handle
// is still closing aborts Node on Windows (`UV_HANDLE_CLOSING`, win/async.c) and
// exits 127 after every check passed (as tools/ai-routing-gates.mjs does).
process.exitCode = fail ? 1 : 0;
try { (await import('../server/database.js')).default.close(); } catch { /* already closed */ }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows file locks */ }
