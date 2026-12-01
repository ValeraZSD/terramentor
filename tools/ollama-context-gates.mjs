// tools/ollama-context-gates.mjs — every Ollama chat asks for enough context.
//
// Run:  node tools/ollama-context-gates.mjs
//
// What it holds (server/ollamaContext.js and the Ollama calls in server/ai.js):
//   - a call sends `options.num_ctx`, sized to hold its prompt and the answer:
//     a quiz-sized prompt gets 8,192, a lesson-sized one (~10,800 tokens)
//     16,384, an assistant-sized one (~21,000) 32,768, never more;
//   - a model never gets a smaller size than it was given before, so Ollama does
//     not reload it on every switch between short and long work; another model
//     (or the same name on another server) starts from its own need;
//   - pictures count toward the size;
//   - the plain call, the stream, the picture reading and the one-word key test
//     all send it, through a stub Ollama that records each request body;
//   - every `.chat(` call on an Ollama client in server/ sends a num_ctx.
//
// Why: Ollama gives a model 4,096 tokens on a card under 24 GiB unless the
// request asks for more, and cuts a longer prompt, so on an 8 GB card every
// lesson came back empty. Scratch DB and VAULT_ROOT, set in-process.

import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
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

const ctx = await import('../server/ollamaContext.js');
const { ollamaContextFor, resetOllamaContext, estimatePromptTokens } = ctx;

// Prompts sized by tokens, at the module's own three characters a token.
const prompt = (tokens) => [{ role: 'system', content: 'x'.repeat(tokens * 3) }, { role: 'user', content: 'go' }];

section('the size follows the work');
{
    resetOllamaContext();
    check('a quiz-sized prompt (1,400 tokens) gets 8,192', ollamaContextFor('h', 'quiz-model', prompt(1400)) === 8192);
    resetOllamaContext();
    check('a lesson-sized prompt (10,800 tokens) gets 16,384', ollamaContextFor('h', 'm', prompt(10800)) === 16384);
    resetOllamaContext();
    check('an assistant-sized prompt (21,000 tokens) gets 32,768', ollamaContextFor('h', 'm', prompt(21000)) === 32768);
    resetOllamaContext();
    check('a prompt bigger than every step gets the top step, never more', ollamaContextFor('h', 'm', prompt(90000)) === 32768);
    resetOllamaContext();
    check('a prompt that fits 8,192 alone but not with room for the answer moves up',
        ollamaContextFor('h', 'm', prompt(6000)) === 16384);
    const pics = [{ role: 'user', content: 'read this', images: ['a', 'b', 'c', 'd'] }];
    check('pictures count toward the prompt', estimatePromptTokens(pics) >= 4 * 1000, String(estimatePromptTokens(pics)));
}

section('a model is never shrunk');
{
    resetOllamaContext();
    ollamaContextFor('h', 'm', prompt(10800));
    check('after a lesson, a quiz on the same model keeps 16,384', ollamaContextFor('h', 'm', prompt(1400)) === 16384);
    check('...another model starts from its own need', ollamaContextFor('h', 'other', prompt(1400)) === 8192);
    check('...and the same name on another server does too', ollamaContextFor('h2', 'm', prompt(1400)) === 8192);
    ollamaContextFor('h', 'm', prompt(21000));
    check('...while a bigger prompt still moves it up', ollamaContextFor('h', 'm', prompt(10)) === 32768);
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
            const done = { model: 'local-model', created_at: new Date().toISOString(), done: true, done_reason: 'stop' };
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
    const lastChat = () => [...O.bodies].reverse().find(b => b.url === '/api/chat')?.json;
    resetOllamaContext();

    const plain = await ai.generateResponse('Write a quiz.', 'You write quizzes.', [], { operation: 'questions', job: 'questions' });
    check('a plain call sends num_ctx 8,192 for a short prompt', plain === 'answered' && lastChat()?.options?.num_ctx === 8192,
        JSON.stringify(lastChat()?.options));

    const lesson = 'y'.repeat(10800 * 3);
    await ai.generateResponse('Write the lesson.', lesson, [], { operation: 'lessons', job: 'lessons' });
    check('...and 16,384 for a lesson-sized one', lastChat()?.options?.num_ctx === 16384, JSON.stringify(lastChat()?.options));

    let streamed = '';
    for await (const part of ai.streamResponse('hi', 'short', [], { job: 'conversation' })) {
        if (part.type === 'content') streamed += part.content;
    }
    check('a stream sends it too, and keeps the size the model already has', streamed === 'streamed' && lastChat()?.options?.num_ctx === 16384,
        JSON.stringify(lastChat()?.options));

    await ai.transcribeImageToText(Buffer.from([137, 80, 78, 71]), { job: 'vision' });
    check('the picture reading sends it', lastChat()?.options?.num_ctx === 16384, JSON.stringify(lastChat()?.options));

    await ai.tinyReplyFor({ provider: 'ollama', ollamaUrl: url, model: 'local-model', enabled: true });
    check('the one-word key test sends it', lastChat()?.options?.num_ctx === 16384, JSON.stringify(lastChat()?.options));
    O.server.close();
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
        if (!/ollama|Ollama/.test(src)) continue;
        // An Ollama client's chat: `ollama.chat(`, `client.chat(` or `new Ollama(...).chat(`.
        for (const m of src.matchAll(/(\bollama|\bOllama\([^)]*\))\s*\.chat\(/g)) {
            calls++;
            const window = src.slice(Math.max(0, m.index - 1500), m.index + 600);
            if (!/num_ctx/.test(window)) missing.push(`${f.slice(serverDir.length + 1)}:${src.slice(0, m.index).split('\n').length}`);
        }
    }
    check(`every Ollama .chat( call names num_ctx (${calls} found)`, calls >= 4 && missing.length === 0, missing.join(', '));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
