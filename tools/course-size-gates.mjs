// tools/course-size-gates.mjs — an AI-created course is the size the learner
// asked for, and no phase writes again what another already has.
//
// Run:  node tools/course-size-gates.mjs [--server <dir>]
//
// A course on one calculus topic, with the goal "I want to understand it", came
// back as 8 phases, 89 sections and 811 topics. Nothing budgeted the
// size: the phase plan named no count, a phase's sections no count, and the
// per-section topic prompt (taken by every phase wider than BATCH_MAX, five of
// the eight) no count at all, so those phases wrote 9 to 14 topics a section.
// And each phase's sections were written by a call that saw only that phase,
// so "Building New Series from Known Ones" was written in phases 3, 4 and 8.
//
// This asserts, against the real routes on a scratch library and a stub model
// on loopback that answers every level with MORE than it was asked for and
// with repeats (nothing billed, nothing leaves the machine):
//
//   1. the plan's size reaches every prompt as a range: the phase plan offers
//      the three sizes, a phase's sections and a section's topics (batched and
//      per section) are asked for in the size's range;
//   2. the counts hold whatever the model answers: phases, sections a phase
//      and topics a section are cut to the top of the range;
//   3. a later phase's sections are written with the course plan and the
//      earlier phases' sections in view, and a section or topic title the
//      course already has is not written twice;
//   4. a plan that names no size is a standard course;
//   5. a continued creation knows the size from the phases it finds and shows
//      the phase it writes the sections that already exist;
//   6. a repeat is judged on letters of any script: two Cyrillic titles are
//      not "the same" because neither has a Latin letter.
//
// `--server <dir>` runs it against another copy of server/ (the pre-change
// code), where it must fail.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const B = argOf('--server')
    ? pathToFileURL(resolve(argOf('--server')) + '/').href
    : new URL('../server/', import.meta.url).href;

const scratch = mkdtempSync(join(tmpdir(), 'course-size-gates-'));
// In-process, before any import reaches database.js: never the real library.
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 400)}` : ''}`); }
};

// ---- the stub model: always too much, always with repeats -----------------------
const bodies = [];
let sizeAnswer = 'small';     // what the phase plan says; null = says nothing
let brokenPhase = null;       // a phase whose sections come back unusable
const stage = (system) =>
    system.includes('review the name and description') ? 'identity'
    : system.includes('Write out your thoughts') ? 'thinking'
    : system.includes('Summarize this learning project') ? 'summary'
    : system.includes('top-level categories') ? 'categories'
    : system.includes('Create sub-topics (elements)') ? 'elements'
    : system.includes('for EVERY topic') ? 'sub_batch'
    : system.includes('detailed sub-elements (leaf nodes)') ? 'sub_one'
    : system.includes('You plan a SHORT COURSE') ? 'short'
    : system.includes('what shape a new course takes') ? 'shape'
    : 'other';

const PHASES = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'];
const phaseOf = (user) => (user.match(/Learning Phase: (\w+)/) || [])[1] || '';

function answer(st, user) {
    if (st === 'identity') return JSON.stringify({ keep_name: true, name: '', keep_description: true, description: '', reason: 'both are good' });
    if (st === 'shape') return '{"shape": "phased"}';
    if (st === 'thinking') return 'Plan: one chapter.';
    if (st === 'summary') return 'A course on one chapter.';
    // Twelve topics, whatever it is asked for.
    if (st === 'short') return JSON.stringify({ name: 'S', description: 'D', topics: Array.from({ length: 12 }, (_, i) => ({ title: `Step ${i + 1} of it`, description: 'd' })) });
    if (st === 'categories') {
        // Six phases, the last a repeat of the first's title.
        const categories = [...PHASES.slice(0, 5), 'Alpha'].map(t => ({ title: t, description: `About ${t}` }));
        return JSON.stringify(sizeAnswer ? { size: sizeAnswer, categories } : { categories });
    }
    if (st === 'elements') {
        const p = phaseOf(user);
        if (p === brokenPhase) return 'Sorry, no sections today.';
        // Beta has one section, so its topics take the per-section prompt.
        if (p === 'Beta') return JSON.stringify({ elements: [{ title: 'Beta only', description: 'One' }] });
        // Seven sections: the first the same in every phase (worded the same
        // but for case and punctuation after the first phase), the second a
        // short label a course may rightly have in every phase.
        const shared = p === 'Alpha' ? 'Building on shared ideas' : 'building on SHARED ideas!';
        const elements = [shared, 'Review', ...[1, 2, 3, 4, 5].map(i => `${p} section ${i}`)].map(t => ({ title: t, description: `About ${t}` }));
        return JSON.stringify({ elements });
    }
    if (st === 'sub_batch') {
        const listed = [...user.matchAll(/^\d+\. (.+?)(?: — .*)?$/gm)].map(m => m[1]);
        // Twelve topics a section: the first the same in every section, the
        // second a short label every section may rightly have.
        return JSON.stringify({ topics: listed.map(title => ({
            element: title,
            subElements: ['Practising the repeated idea', 'Worked examples', ...Array.from({ length: 10 }, (_, i) => `${title} topic ${i + 1}`)]
                .map(t => ({ title: t, description: t })),
        })) });
    }
    if (st === 'sub_one') {
        const at = (user.match(/CURRENT TOPIC to expand: (.+)/) || [])[1] || 'x';
        return JSON.stringify({ subElements: Array.from({ length: 12 }, (_, i) => ({ title: `${at} leaf ${i + 1}`, description: 'd' })) });
    }
    return null;
}

const stub = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
        if (req.url.endsWith('/models')) {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
        }
        const body = JSON.parse(raw || '{}');
        const msgs = body.messages || [];
        const system = msgs.find(m => m.role === 'system')?.content || '';
        const user = msgs.filter(m => m.role === 'user').map(m => m.content).join('\n');
        const st = stage(system);
        bodies.push({ stage: st, system, user });
        const content = answer(st, user);
        if (content == null) {
            res.writeHead(400, { 'content-type': 'application/json' });
            return res.end('{"error":{"message":"stub: not part of this gate"}}');
        }
        if (body.stream) {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            return res.end();
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 20 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

// ---- the real app on a scratch library ------------------------------------------
const { default: db } = await import(`${B}database.js`);
const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
setSetting.run('ai_enabled', 'true');
setSetting.run('creation_find_resources', 'false');   // no web search from a gate
setSetting.run('embedding_enabled', 'false');
setSetting.run('ui_language', 'en');
const { createApp } = await import(`${B}app.js`);
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

async function stream(path, payload) {
    bodies.length = 0;
    const res = await fetch(`${base}${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    const frames = [];
    if (res.ok) {
        for (const line of (await res.text()).split('\n\n')) if (line.startsWith('data: ')) frames.push(JSON.parse(line.slice(6)));
    }
    const id = frames.find(f => f.projectId)?.projectId ?? payload.projectId;
    return { status: res.status, frames, id, bodies: bodies.slice() };
}

/** The project's outline as phases → sections → topic titles. */
function outlineOf(projectId) {
    const rows = db.prepare('SELECT id, parent_id, title FROM nodes WHERE project_id = ? AND is_note = 0 ORDER BY position').all(projectId);
    const kids = (pid) => rows.filter(r => r.parent_id === pid);
    return kids(null).map(p => ({ title: p.title, sections: kids(p.id).map(s => ({ title: s.title, topics: kids(s.id).map(t => t.title) })) }));
}

const PAYLOAD = { name: 'One chapter', description: 'I want to understand one chapter of a subject for my exam.', content_language: '' };

// ---- 1-3. a small course, asked for too much ------------------------------------
console.log('\n=== the plan says "small"; the model answers every level with too much ===');
sizeAnswer = 'small';
let r = await stream('/api/ai/create-project', PAYLOAD);
ok('the creation completes', r.frames.some(f => f.phase === 'complete'), JSON.stringify(r.frames.at(-1)));
let tree = outlineOf(r.id);
const sections = tree.flatMap(p => p.sections);
const topics = sections.flatMap(s => s.topics);
console.log(`  (written: ${tree.length} phases, ${sections.length} sections, ${topics.length} topics)`);

const cats = r.bodies.find(b => b.stage === 'categories');
ok('the phase plan offers the three sizes with their phase ranges',
    /"small"[^\n]*2 to 4 phases/.test(cats?.system) && /"standard"[^\n]*3 to 6 phases/.test(cats?.system) && /"full"[^\n]*5 to 10 phases/.test(cats?.system),
    cats?.system.slice(0, 600));
ok('the phase plan asks for "size" in its reply', /"size":/.test(cats?.system));

ok('six phases offered, a small course keeps four', tree.length === 4, tree.map(p => p.title).join(', '));
ok('a repeated phase title is not written twice', new Set(tree.map(p => p.title)).size === tree.length);
ok('no phase has more than four sections', tree.every(p => p.sections.length <= 4), tree.map(p => p.sections.length).join(','));
ok('no section has more than five topics', sections.every(s => s.topics.length <= 5), sections.map(s => s.topics.length).join(','));
ok('the per-section path is cut too (Beta\'s one section)',
    (tree.find(p => p.title === 'Beta')?.sections[0]?.topics.length ?? 99) <= 5,
    JSON.stringify(tree.find(p => p.title === 'Beta')));

const els = r.bodies.filter(b => b.stage === 'elements');
ok('every sections prompt asks for 2 to 4 of them', els.length >= 4 && els.every(b => b.system.includes('Write 2 to 4 elements')),
    els.map(b => b.system.slice(0, 260)).join(' | '));
const batch = r.bodies.filter(b => b.stage === 'sub_batch');
ok('the batched topics prompt asks for 3 to 5 a section', batch.length > 0 && batch.every(b => b.system.includes('3 to 5 per topic')), batch[0]?.system.slice(0, 500));
const one = r.bodies.filter(b => b.stage === 'sub_one');
ok('the per-section topics prompt asks for 3 to 5', one.length > 0 && one.every(b => b.system.includes('Write 3 to 5 sub-elements')), one[0]?.system.slice(0, 900));

const elFor = (p) => els.find(b => phaseOf(b.user) === p);
ok('the first phase\'s sections prompt lists no earlier sections', !elFor('Alpha')?.user.includes('SECTIONS EARLIER PHASES'));
const gamma = elFor('Gamma')?.user || '';
ok('a later phase sees every section the earlier phases kept',
    gamma.includes('SECTIONS EARLIER PHASES ALREADY TEACH')
    && tree[0].sections.every(s => gamma.includes(s.title)) && gamma.includes('Beta only'),
    gamma.slice(0, 900));
ok('…and the whole course plan, itself marked, the dropped phases not in it',
    /COURSE PLAN[\s\S]*1\. Alpha[\s\S]*2\. Beta[\s\S]*3\. Gamma {2}<- THIS PHASE[\s\S]*4\. Delta/.test(gamma) && !gamma.includes('Epsilon'),
    gamma.slice(0, 900));
const gammaBatch = batch.find(b => phaseOf(b.user) === 'Gamma')?.user || '';
ok('a later phase\'s topics prompt lists the earlier sections too', gammaBatch.includes('SECTIONS EARLIER PHASES ALREADY TEACH') && gammaBatch.includes('Alpha section 1'));

const sharedCount = sections.filter(s => /shared ideas/i.test(s.title)).length;
ok('a section every phase wrote again is written once', sharedCount === 1, `${sharedCount} copies`);
ok('a topic every section wrote again is written once', topics.filter(t => t === 'Practising the repeated idea').length === 1);
const multi = tree.filter(p => p.sections.length > 1);
ok('a short label ("Review") stays in every phase that has it', multi.length >= 3 && multi.every(p => p.sections.some(s => s.title === 'Review')),
    tree.map(p => p.sections.map(s => s.title).join('|')).join(' / '));
const batchedSections = tree.filter(p => p.title !== 'Beta').flatMap(p => p.sections);
ok('…and a short topic label ("Worked examples") in every section that has it',
    batchedSections.every(s => s.topics.includes('Worked examples')), batchedSections.map(s => s.topics.length).join(','));
ok('the per-section topics prompt lists the earlier phases\' sections too',
    one.some(b => phaseOf(b.user) === 'Beta' && b.user.includes('SECTIONS EARLIER PHASES ALREADY TEACH') && tree[0].sections.every(s => b.user.includes(s.title))),
    one[0]?.user.slice(0, 900));
ok('the plan\'s format shows no size as the example\'s answer', !/"size": "(small|standard|full)"/.test(cats?.system || ''));

// ---- 4. a plan that names no size -----------------------------------------------
console.log('\n=== the plan names no size ===');
sizeAnswer = null;
r = await stream('/api/ai/create-project', { ...PAYLOAD, name: 'No size named' });
tree = outlineOf(r.id);
ok('a plan with no size is a standard course: up to six phases', tree.length === 5, `${tree.length} phases`);
ok('…sections asked for 3 to 5', r.bodies.filter(b => b.stage === 'elements').every(b => b.system.includes('Write 3 to 5 elements')));
ok('…and at most five a phase', tree.every(p => p.sections.length <= 5), tree.map(p => p.sections.length).join(','));

// ---- 5. a continued creation ----------------------------------------------------
console.log('\n=== a creation stopped at a phase, then continued ===');
sizeAnswer = 'small';
brokenPhase = 'Gamma';
r = await stream('/api/ai/create-project', { ...PAYLOAD, name: 'Continued' });
ok('the first run ends with a phase left empty', r.frames.some(f => f.phase === 'error') && outlineOf(r.id).find(p => p.title === 'Gamma')?.sections.length === 0,
    JSON.stringify(r.frames.at(-1)));
brokenPhase = null;
const before = outlineOf(r.id);
const c = await stream('/api/ai/continue-creation', { projectId: r.id });
ok('the continued run completes', c.frames.some(f => f.phase === 'complete'), JSON.stringify(c.frames.at(-1)));
const cg = c.bodies.find(b => b.stage === 'elements' && phaseOf(b.user) === 'Gamma');
ok('it asks the phase it writes for the size its phases imply (four phases: 2 to 4)', !!cg && cg.system.includes('Write 2 to 4 elements'), cg?.system.slice(0, 300));
ok('…and shows it the sections the earlier phases already have',
    !!cg && before[0].sections.every(s => cg.user.includes(s.title)) && cg.user.includes('Beta only'), cg?.user.slice(0, 900));
const after = outlineOf(r.id);
const gammaAfter = after.find(p => p.title === 'Gamma');
ok('the section the course already has is not written again',
    gammaAfter.sections.length > 0 && !gammaAfter.sections.some(s => /shared/i.test(s.title)), JSON.stringify(gammaAfter.sections.map(s => s.title)));
ok('…nor a topic it already has',
    gammaAfter.sections.every(s => s.topics.length > 0 && !s.topics.includes('Practising the repeated idea')),
    JSON.stringify(gammaAfter.sections.map(s => s.topics)));

// ---- 6. titles in any script ----------------------------------------------------
console.log('\n=== a repeat is judged on letters of any script ===');
let keepNew = null, sizeForPhaseCount = null;
try { ({ keepNew, sizeForPhaseCount } = await import(`${B}courseSize.js`)); } catch { /* the old tree has no such module */ }
const kept = (titles, seen = []) => (keepNew ? keepNew(titles.map(title => ({ title })), new Set(seen), 9).map(t => t.title) : null);
ok('two different Cyrillic titles are both kept', kept(['Ряды Тейлора', 'Радиус сходимости'])?.length === 2);
ok('the same Cyrillic title, cased and punctuated differently, is kept once', kept(['Ряды Тейлора', 'ряды тейлора!'])?.length === 1);
ok('a sign is part of a title: C#, C++ and C are three', kept(['Introduction to C#', 'Introduction to C++', 'Introduction to C'])?.length === 3);
ok('…and Na+ is not Na, nor e^-x e^x', kept(['Na+', 'Na', 'Derivative of e^x', 'Derivative of e^-x'])?.length === 4);
ok('a mark is part of a word: कि and का are two', kept(['कि', 'का'])?.length === 2);
ok('a list whose every title the course already has is kept whole, not emptied',
    kept(['Working with series again', 'Bounding the remainder term'], ['working with series again', 'bounding the remainder term'])?.length === 2);
ok('…but keeps one of each sibling title in it',
    kept(['Working with series again', 'working with series again!', 'Bounding the remainder term'], ['working with series again', 'bounding the remainder term'])?.length === 2);
ok('a specific title the course has is dropped, a fresh one beside it kept',
    JSON.stringify(kept(['Working with series again', 'Something new here'], ['working with series again'])) === '["Something new here"]');
ok('a continued course of 4 phases is small, of 5 standard, of 7 full',
    sizeForPhaseCount?.(4) === 'small' && sizeForPhaseCount?.(5) === 'standard' && sizeForPhaseCount?.(7) === 'full');

// With files: an item the cut leaves out keeps its parts on a kept one.
let keepFiled = null;
try { ({ keepFiled } = await import(`${B}creationStages.js`)); } catch { /* old tree */ }
const fakeSrc = { docs: [{}] };
const all = [{ title: 'a', sections: [1] }, { title: 'b', sections: '2, 3' }, { title: 'c', sections: ['§4'] }];
const folded = keepFiled?.(fakeSrc, all, all.slice(0, 1));
ok('with files, a section cut by the range hands its parts to the last kept one',
    JSON.stringify(folded?.[0]?.sections) === JSON.stringify([1, '2', '3', '§4']), JSON.stringify(folded));
const twin = [{ title: 'Seed depth', sections: [1] }, { title: 'Watering', sections: [2] }, { title: 'seed depth', sections: [3] }];
const toTwin = keepFiled?.(fakeSrc, twin, twin.slice(0, 2));
ok('…and a dropped repeat hands its parts to the kept item of the same title, not the last',
    JSON.stringify(toTwin?.map(t => t.sections)) === JSON.stringify([[1, 3], [2]]), JSON.stringify(toTwin));
ok('…and without files nothing is added', keepFiled?.(null, all.map(x => ({ ...x })), [{ title: 'a', sections: [1] }])?.[0]?.sections.length === 1);

// ---- several sections' topics in one answer --------------------------------------
console.log('\n=== each section gets its own topics back ===');
let placeBatch = null;
try { ({ validateSubElementBatch: placeBatch } = await import(`${B}creationStages.js`)); } catch { /* old tree */ }
// What section i holds, as "i:topic"; `named` is how the answer calls each group.
const filed = (titles, groups) => {
    const got = placeBatch?.({ topics: groups.map(([element, topic]) => ({ element, subElements: topic ? [{ title: topic, description: '' }] : [] })) }, titles.map(title => ({ title })));
    return titles.map((_, i) => got?.get(i)?.map(s => s.title).join() ?? '-').join(' | ');
};
for (const [script, titles] of [
    ['Cyrillic', ['Введение', 'Клетка', 'Генетика']], ['Greek', ['Εισαγωγή', 'Κύτταρο', 'Γενετική']], ['Arabic', ['مقدمة', 'الخلية', 'الوراثة']],
    ['Chinese', ['导论', '细胞', '遗传学']], ['Hindi', ['परिचय', 'कोशिका', 'आनुवंशिकी']], ['English', ['Introduction', 'The cell', 'Genetics']],
]) {
    const groups = titles.map((t, i) => [t, `topic ${i}`]);
    ok(`${script} titles: every section keeps its own`, filed(titles, groups) === 'topic 0 | topic 1 | topic 2', filed(titles, groups));
    ok('…also when the answer is in another order', filed(titles, [groups[2], groups[0], groups[1]]) === 'topic 0 | topic 1 | topic 2', filed(titles, [groups[2], groups[0], groups[1]]));
}
ok('two sections with one title take their groups in order', filed(['Practice', 'Theory', 'Practice'], [['Practice', 'a'], ['Theory', 'b'], ['Practice', 'c']]) === 'a | b | c');
ok('titles that differ by a sign are two titles', filed(['C++', 'C', 'C#'], [['C#', 'sharp'], ['C', 'plain'], ['C++', 'plus']]) === 'plus | plain | sharp');
ok('a reworded title keeps its place', filed(['Один', 'Два', 'Три'], [['Один', 'a'], ['Второй', 'b'], ['Три', 'c']]) === 'a | b | c');
ok('…and a reworded title in an answer that skips a section is asked again, not guessed',
    filed(['One', 'Two', 'Three'], [['One', 'a'], ['Third', 'c']]) === 'a | - | -', filed(['One', 'Two', 'Three'], [['One', 'a'], ['Third', 'c']]));
ok('…nor by its place in an answer the named titles show was reordered',
    filed(['One', 'Two', 'Three', 'Four'], [['Second', 'b'], ['Fourth', 'd'], ['One', 'a'], ['Three', 'c']]) === 'a | - | c | -'
    && filed(['One', 'Two', 'Three', 'Four'], [['Fourth', 'd'], ['Third', 'c'], ['Two', 'b'], ['First', 'a']]) === '- | b | - | -');
ok('a section answered twice does not fill its neighbour', filed(['One', 'Two', 'Three'], [['One', 'a'], ['One', 'more of a'], ['Three', 'c']]) === 'a | - | c');

// ---- 7. a course with a date ----------------------------------------------------
console.log('\n=== the learner names the day they need it by ===');
const DAY = 86400e3;
// The server has been sent no time zone here, so its day is UTC's.
const inDays = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const rowOf = (id) => db.prepare('SELECT start_date, deadline, study_days FROM projects WHERE id = ?').get(id);
const topicCount = (id) => { const t = outlineOf(id); return t.flatMap(p => p.sections).flatMap(s => s.topics).length; };
const catsOf = (run) => run.bodies.find(b => b.stage === 'categories')?.system || '';
const sectionsAsked = (run) => [...new Set(run.bodies.filter(b => b.stage === 'elements').map(b => b.system.match(/Write (\d+ to \d+) elements/)?.[1]))].join();
// Weekdays between two dates, both counted, walked a day at a time here so the
// app's own arithmetic is not its own oracle.
const weekdays = (from, to) => { let n = 0; for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d = new Date(+d + DAY)) if (d.getUTCDay() % 6) n++; return n; };

sizeAnswer = 'full';
const dated = async (name, days, extra = {}) => stream('/api/ai/create-project', { ...PAYLOAD, name, deadline: inDays(days), ...extra });
const none = await stream('/api/ai/create-project', { ...PAYLOAD, name: 'No date' });
ok('with no date no prompt speaks of time', none.bodies.length > 5 && !none.bodies.some(b => /TIME:/.test(b.system + b.user)));
ok('…and the course has no dates', rowOf(none.id).start_date === null && rowOf(none.id).deadline === null);

const two = await dated('Two months', 61);
const room = weekdays(inDays(0), inDays(61));
ok('two months: the date is the course\'s own deadline, from today, on a five-day week',
    JSON.stringify(rowOf(two.id)) === JSON.stringify({ start_date: inDays(0), deadline: inDays(61), study_days: '[1,2,3,4,5]' }), JSON.stringify(rowOf(two.id)));
ok('…the plan is told the date, the study days and the room', catsOf(two).includes(inDays(61)) && catsOf(two).includes(`${room} study days, room for about ${room} topics`), catsOf(two).match(/TIME:[^\n]*/)?.[0]);
ok('…so are the planning notes', two.bodies.some(b => b.stage === 'thinking' && /TIME:/.test(b.user)));
ok(`…and a model that overfills every level leaves no more than the ${room} topics that fit`, topicCount(two.id) > 20 && topicCount(two.id) <= room, topicCount(two.id));

const year = await dated('A year', 365);
ok('a year asks for more than two months: more phases offered, more sections a phase',
    /"full"[^\n]*5 to ([7-9]|10) phases/.test(catsOf(year)) && !/"full"[^\n]*5 to ([6-9]|10) phases/.test(catsOf(two)) && sectionsAsked(two) === '3 to 3' && sectionsAsked(year) === '3 to 6', [catsOf(two).match(/"full"[^\n]*/)?.[0], catsOf(year).match(/"full"[^\n]*/)?.[0], sectionsAsked(two), sectionsAsked(year)].join(' | '));
ok('…and writes a larger course from the same answers', topicCount(year.id) > topicCount(two.id), `${topicCount(two.id)} against ${topicCount(year.id)}`);

const month = await dated('A month', 31);
ok('a month offers no size too big for it, and a plan answering one is held to what fits',
    !/"full":/.test(catsOf(month)) && topicCount(month.id) <= weekdays(inDays(0), inDays(31)), `${topicCount(month.id)} topics; ${catsOf(month).match(/SIZE:[\s\S]*?TIME/)?.[0]}`);

const near = await dated('Two weeks', 11);
const nearRoom = weekdays(inDays(0), inDays(11));
ok('two weeks are too short for phases: Auto writes a short course that uses the room',
    near.frames.some(f => f.phase === 'sized' && f.shape === 'short' && f.by === 'date') && new RegExp(`Write ${nearRoom} topics`).test(near.bodies.find(b => b.stage === 'short')?.system), near.bodies.find(b => b.stage === 'short')?.system.slice(0, 500));
ok('…and keeps no more than that of a reply with twelve', db.prepare('SELECT COUNT(*) AS n FROM nodes WHERE project_id = ?').get(near.id).n === nearRoom, nearRoom);
const nearPrompt = near.bodies.find(b => b.stage === 'short')?.system || '';
ok('…and its prompt speaks of no phases to share the room', /WHOLE course\. Fit/.test(nearPrompt) && !/every phase/.test(nearPrompt), nearPrompt.match(/TIME:[^\n]*/)?.[0]);
// Six topics, one part each, cut to three: every part is still taught, and the
// comparison is not the topic that takes the parts left over.
const { topicsFrom } = await import(`${B}shortCourses.js`);
const six = { docs: [{}], sections: [1, 2, 3, 4, 5, 6].map(id => ({ id })), byId: new Map([1, 2, 3, 4, 5, 6].map(id => [id, { id }])) };
const citing = (compares) => ({ topics: six.sections.map(({ id }) => ({ title: `Part ${id}`, description: 'd', sections: [id], ...(id === 6 && compares ? { compares } : {}) })) });
const threeOf = topicsFrom?.(citing(), { src: six, proposed: [], most: 3 }) || [];
ok('a short course cut to its date still teaches every part its topics cited', threeOf.length === 3 && JSON.stringify(threeOf.flatMap(t => t.sections).sort()) === '[1,2,3,4,5,6]', JSON.stringify(threeOf));
const compared = topicsFrom?.(citing([1, 2]), { src: six, proposed: [], most: 3 }) || [];
ok('…the parts left over going to a topic, never to the comparison', JSON.stringify(compared.map(t => t.sections)) === '[[1],[2,3,4,5],[6]]', JSON.stringify(compared));
const { shapeByDate } = await import(`${B}courseShape.js`);
const judgedBy = (by) => shapeByDate('auto', { shape: 'phased', by }, { fit: 9 });
ok('the whole room is asked for only when the model judged the subject bigger than it', judgedBy('model').fill === true && judgedBy('fallback').shape === 'short' && !judgedBy('fallback').fill, JSON.stringify([judgedBy('model'), judgedBy('fallback')]));
ok('…with the same date on it', rowOf(near.id).deadline === inDays(11) && rowOf(near.id).start_date === inDays(0));
const long = await dated('Long, soon', 11, { size: 'full' });
ok('a Long course for the same day is still made, at its smallest', long.frames.some(f => f.phase === 'complete') && sectionsAsked(long) === '3 to 3' && topicCount(long.id) <= 27 && /keep every count at its fewest/.test(catsOf(long)), topicCount(long.id));

const past = await dated('Yesterday', -1);
ok('a day that has passed is refused before anything is asked of the model', past.status === 400 && !past.bodies.some(b => b.stage !== 'other'), past.status);
ok('…and so is a value that is no date', (await stream('/api/ai/create-project', { ...PAYLOAD, name: 'x', deadline: 'soon' })).status === 400);

brokenPhase = 'Gamma';
const cut = await dated('Dated, continued', 61);
brokenPhase = null;
const resumed = await stream('/api/ai/continue-creation', { projectId: cut.id });
ok('a dated course continued after a stop keeps to its room', resumed.frames.some(f => f.phase === 'complete') && topicCount(cut.id) <= room, topicCount(cut.id));

// Stopped right after the phase plan: four phases read back as a small course,
// which is a size of two phases with more in each.
sizeAnswer = 'standard';
const bare = await dated('Dated, only its phases', 61);
db.prepare('DELETE FROM nodes WHERE project_id = ? AND parent_id IS NOT NULL').run(bare.id);
db.prepare('UPDATE projects SET creation_finished = 0 WHERE id = ?').run(bare.id);
const barePhases = outlineOf(bare.id).length;
const filled = await stream('/api/ai/continue-creation', { projectId: bare.id });
ok('…and so does one stopped with nothing but its phases', filled.frames.some(f => f.phase === 'complete') && barePhases >= 4 && topicCount(bare.id) > 12 && topicCount(bare.id) <= room, JSON.stringify([filled.status, barePhases, topicCount(bare.id), room, filled.frames.map(f => f.phase + (f.error || "")).join()]));
sizeAnswer = 'full';

const hand = await (await fetch(`${base}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'By hand', deadline: inDays(61) }) })).json();
ok('a course made without a model takes the date too', hand.start_date === inDays(0) && hand.deadline === inDays(61), JSON.stringify([hand.start_date, hand.deadline]));

const briefFor = async (body) => (await (await fetch(`${base}/api/authoring/outline-brief`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subject: 'Optics', ...body }) })).json()).prompt;
const datedBrief = await briefFor({ deadline: inDays(61) });
ok('a chatbot\'s prompt names the date and the room, and has no such line without one',
    datedBrief.includes(`needed by ${inDays(61)}: ${room} study days`) && !/\*\*Time:\*\*/.test(await briefFor({})), datedBrief.match(/\*\*Time[^\n]*/)?.[0]);

// The learner's own week, once they have set one.
db.prepare("UPDATE projects SET study_days = '[1,3,6]' WHERE id = ?").run(hand.id);
const pace = await (await fetch(`${base}/api/pace/new-course`)).json();
ok('the form is told the study week of the newest dated course, and no pace before there is a record',
    JSON.stringify(pace.studyDays) === '[1,3,6]' && pace.perWeek === null && pace.today === inDays(0), JSON.stringify(pace));
let T = null;
try { T = await import(`${B}courseTime.js`); } catch { /* the old tree has no such module */ }
const span = (over) => T?.courseTime({ from: '2026-01-05', deadline: '2026-03-01', ...over });   // eight whole weeks
ok('eight weeks of five days are 40 topics, of three days 24', span({})?.fit === 40 && span({ studyDays: [1, 3, 6] })?.fit === 24);
ok('a record moves that within bounds: ten a week 80, one a week 20, a hundred a week 120',
    span({ perWeek: 10 })?.fit === 80 && span({ perWeek: 1 })?.fit === 20 && span({ perWeek: 100 })?.fit === 120, [10, 1, 100].map(perWeek => span({ perWeek })?.fit).join());
ok('phases already written share the room between them', T && [2, 4, 7, 12].every(made => ['small', 'standard', 'full'].every(size => {
    const least = { small: 6, standard: 9, full: 9 }[size] * made;
    return [10, 44, 90, 300].every(fit => { const r = T.rangesWithin(size, fit, made); return r.phases[1] === made && made * r.sections[1] * r.topics[1] <= Math.max(fit, least); });
})));
ok('the form\'s count for a long course is the most any long size may hold by then', T?.topicsByDate('full', { fit: 50 }) === 48, T?.topicsByDate('full', { fit: 50 }));
ok('no cut course holds more than fits, down to its size\'s fewest', T && ['small', 'standard', 'full', 'medium'].every(size => {
    const [fewest] = [{ small: 12, standard: 27, full: 45, medium: 12 }[size]];
    return Array.from({ length: 400 }, (_, i) => i + 1).every(fit => {
        const r = T.rangesWithin(size, fit);
        const top = r.phases[1] * r.sections[1] * r.topics[1];
        return top <= Math.max(fit, fewest) && ['phases', 'sections', 'topics'].every(l => r[l][0] <= r[l][1]);
    });
}));

await new Promise(r2 => server.close(r2));
await new Promise(r2 => stub.close(r2));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
