// tools/lesson-visual-brief-gates.mjs — an animation written as a scene brief
// survives the lesson's visual check.
//
// Run:  node tools/lesson-visual-brief-gates.mjs
//
// WHY. The lesson prompt asks for an ```animation as a short SCENE BRIEF in
// plain words, which the specialist pass (server/visualAuthor.js) draws when
// the card is shown. The lesson's visual check (`vetLessonVisuals`,
// server/feedQuality.js) was written for finished specs: it removed any
// animation with no SMIL element as "nothing moves", and a brief has no markup
// at all, so every animation written the way the prompt asks was deleted
// before a learner saw it. The model judge that compares a finished spec with
// its prose has nothing to read in a brief either.
//
// What this holds:
//   1. `vetLessonVisuals` keeps a brief word for word and asks no model about it;
//   2. a finished SVG in which nothing moves is still removed, with no model call;
//   3. CONTROL: a finished SVG that moves still goes to the model judge, so the
//      stub below is wired and a skipped call in 1 means something;
//   4. a new lesson written through feedGen with a brief is stored with it.
//
// Scratch library, a stub model on loopback through the app's own
// AI_BASE_URL override; nothing reaches a real model or the real library.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';

const scratch = mkdtempSync(join(tmpdir(), 'lesson-visual-brief-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');

let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
    if (ok) { pass++; console.log(`  ok    ${name}`); }
    else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};
const section = (name) => console.log(`\n${name}`);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const PROSE = 'A transverse wave moves energy along a rope while each piece of the rope only moves up and down. The wave speed is the wavelength times the frequency, v = f * lambda, so at a fixed speed a higher frequency gives a shorter wavelength.';
const BRIEF_BODY = 'A horizontal rope runs across the scene with a sine-shaped wave on it. The wave travels from left to right at a steady speed. One red dot sits on the rope and only bobs up and down as the crests pass it. The learner should notice that the dot never travels sideways: the wave moves, the rope does not.';
const BRIEF = '```animation\n' + BRIEF_BODY + '\n```';
const STATIC_SVG = '```animation\n<svg viewBox="0 0 360 120" xmlns="http://www.w3.org/2000/svg"><path d="M0 60 Q45 20 90 60 T180 60 T270 60 T360 60" fill="none" stroke="#333"/><circle cx="90" cy="60" r="5" fill="red"/></svg>\n```';
const MOVING_SVG = '```animation\n<svg viewBox="0 0 360 120" xmlns="http://www.w3.org/2000/svg"><path d="M0 60 Q45 20 90 60 T180 60 T270 60 T360 60" fill="none" stroke="#333"/><circle cx="90" cy="60" r="5" fill="red"><animate attributeName="cy" values="60;20;60;100;60" dur="2s" repeatCount="indefinite"/></circle></svg>\n```';
const lesson = (...blocks) => [PROSE, ...blocks, 'The same rule holds for sound in air.'].join('\n\n');

// ---------------------------------------------------------------------------
// The stub model. Each caller is told apart by its system prompt.
// ---------------------------------------------------------------------------
const seen = [];
let writerDraft = '';
const VISUAL_CHECK = 'You check whether a visual and the text around it agree';
const visualChecks = () => seen.filter(s => s.system.includes(VISUAL_CHECK));
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        const msgs = (() => { try { return JSON.parse(body).messages || []; } catch { return []; } })();
        const system = msgs.find(m => m.role === 'system')?.content || '';
        const user = msgs.find(m => m.role === 'user')?.content || '';
        seen.push({ system, user });
        let content = null;
        if (system.includes(VISUAL_CHECK)) {
            content = JSON.stringify({ verdict: 'ok', reason: '' });
        } else if (system.includes('curriculum designer')) {
            content = JSON.stringify({ parts: [{ title: 'Waves on a rope', focus: 'What moves in a wave.' }, { title: 'Wave speed', focus: 'v = f * lambda.' }] });
        } else if (system.includes('writing ONE segment')) {
            content = writerDraft;
        } else if (system.includes('checking ONE segment of a lesson')) {
            content = JSON.stringify({ verdict: 'ok', quote: '', reason: '' });
        }
        if (content == null) { res.writeHead(400, { 'content-type': 'application/json' }); res.end('{"error":{"message":"stub: not part of this gate"}}'); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 50 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

const B = new URL('../server/', import.meta.url).href;
const { default: db } = await import(B + 'database.js');
if (!String(db.name).startsWith(scratch)) { console.error(`refusing to run: the database is ${db.name}, not the scratch library`); process.exit(2); }
db.prepare(`INSERT INTO settings (key, value) VALUES ('ai_enabled', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
const { vetLessonVisuals } = await import(B + 'feedQuality.js');
const { generateForNode } = await import(B + 'feedGen.js');
const { isVisualBrief } = await import(B + 'visualAuthor.js');

section('0. the fixtures are what they claim to be');
{
    const body = (block) => block.split('\n').slice(1, -1).join('\n');
    check('the brief reads as a brief to the specialist pass', isVisualBrief('animation', body(BRIEF)));
    check('both SVG fixtures read as finished specs', !isVisualBrief('animation', body(STATIC_SVG)) && !isVisualBrief('animation', body(MOVING_SVG)));
}

section('1. a scene brief is kept and no model judges it');
{
    seen.length = 0;
    const out = await vetLessonVisuals(lesson(BRIEF), 'Waves on a rope');
    check('the brief is still in the lesson, word for word', out.markdown.includes(BRIEF), out.markdown.slice(0, 200));
    check('nothing is reported removed', out.removed.length === 0, JSON.stringify(out.removed));
    check('the visual check is never called for it', visualChecks().length === 0, `${visualChecks().length} calls`);
    check('it is not reported as unchecked either', out.unchecked.length === 0 && out.disputes.length === 0, JSON.stringify(out));
}

section('2. a finished SVG in which nothing moves is still removed');
{
    seen.length = 0;
    const out = await vetLessonVisuals(lesson(STATIC_SVG), 'Waves on a rope');
    check('the still SVG is gone', !out.markdown.includes('<svg') && !out.markdown.includes('```animation'), out.markdown);
    check('…with its reason', out.removed.length === 1 && out.removed[0].kind === 'animation' && /nothing in the scene actually moves/.test(out.removed[0].reason), JSON.stringify(out.removed));
    check('…and no model is asked about it', visualChecks().length === 0, `${visualChecks().length} calls`);
}

section('3. CONTROL — a finished SVG that moves still goes to the judge');
{
    seen.length = 0;
    const out = await vetLessonVisuals(lesson(MOVING_SVG), 'Waves on a rope');
    check('the visual check is called once', visualChecks().length === 1, `${visualChecks().length} calls`);
    check('…with the SVG in front of it', visualChecks()[0]?.user.includes('<animate attributeName="cy"'));
    check('an ok verdict keeps it', out.markdown.includes(MOVING_SVG) && out.removed.length === 0);
}

section('4. a brief beside a still SVG: the brief stays, the SVG goes');
{
    seen.length = 0;
    const out = await vetLessonVisuals(lesson(BRIEF, STATIC_SVG), 'Waves on a rope');
    check('brief kept, still SVG removed', out.markdown.includes(BRIEF) && !out.markdown.includes('<svg') && out.removed.length === 1, JSON.stringify(out.removed));
    check('no model call for either', visualChecks().length === 0, `${visualChecks().length} calls`);
}

section('5. a new lesson written with a brief is stored with it');
{
    const project = Number(db.prepare(`INSERT INTO projects (name, content_language) VALUES ('Waves', 'en')`).run().lastInsertRowid);
    const node = Number(db.prepare('INSERT INTO nodes (project_id, title, description) VALUES (?, ?, ?)').run(project, 'Transverse waves', 'How a wave moves along a rope.').lastInsertRowid);
    writerDraft = lesson(BRIEF);
    seen.length = 0;
    const ac = new AbortController();
    try {
        await generateForNode(node, { signal: ac.signal, onStep: (l) => { if (l !== 'outline' && l !== 'lesson 1') ac.abort(); } });
    } catch { /* the abort after part one, by design */ }
    const row = db.prepare(`SELECT content FROM feed_items WHERE node_id = ? AND kind = 'lesson' ORDER BY seq LIMIT 1`).get(node);
    check('the writer was asked for the part', seen.some(s => s.system.includes('writing ONE segment')));
    check('the stored lesson carries the brief', !!row && row.content.includes(BRIEF_BODY), row ? row.content.slice(0, 300) : 'no lesson row');
    check('the visual check was never called on the way', visualChecks().length === 0, `${visualChecks().length} calls`);
}

db.close();
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* a locked WAL on Windows; the OS temp sweep takes it */ }
console.log(`\n${pass} passed, ${fail} failed`);
// exitCode, not exit(): exit() while fetch's keep-alive socket to the stub is
// still closing trips a libuv assertion on Windows (UV_HANDLE_CLOSING).
process.exitCode = fail ? 1 : 0;
stub.closeAllConnections?.();
stub.close();
