// tools/lesson-reader-gates.mjs — one reader for a topic's lessons, and every
// prompt that should carry them carries them.
//
// Run:  node tools/lesson-reader-gates.mjs [--root <dir>]
//
// A topic's written lesson is what the learner was taught. The card writer,
// the question writers, the explanation of a missed answer, the assistant's
// topic page and the topic readers each read it, or did not, through code of
// their own. Asserted here, on a scratch library, with no model and no
// network:
//   1. every reader gives the same parts: a part the learner reported is in
//      none of them, the sources line is in none, a drill reads as its pairs;
//      a writer that is handed the whole lesson as its taught text is not
//      sent it a second time inside its context;
//   2. a feed question's answer check reads the parts before the question's
//      part, and its own part once;
//   3. the next part's writer reads the parts before it, and the course
//      context of the next topic only the parts the learner read;
//   4. the topic readers: `read_topic` and the agent read carry the lesson
//      when they ask for it, the agent read still no private notes, and a
//      read that does not ask gets none; the assistant's topic page carries
//      it;
//   5. caps: the lesson piece shares its cap evenly over the parts and says
//      where it cut; a lesson in a script of a token a character is held in
//      tokens, in the piece, in the mastery check's taught text and in the
//      card writer's source; under a call's budget the piece shrinks every
//      part alike and keeps its last part;
//   6. a review question from another topic is explained from that topic;
//   7. the contract: no known gap is left for this change.
//
// The parts are found by marker words written into the fixture, never by the
// code under test. `--root <dir>` runs the same assertions against another
// checkout's server/ and src/ (origin/main) to prove they fail there.

import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const ri = argv.indexOf('--root');
const ROOT = ri >= 0 ? resolve(argv[ri + 1]) : fileURLToPath(new URL('..', import.meta.url));
const B = pathToFileURL(join(ROOT, 'server') + '/').href;

const scratch = mkdtempSync(join(tmpdir(), 'lesson-reader-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
// No model is reached: nothing here asks one.
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = 'http://127.0.0.1:9/v1';
process.env.AI_MODEL = 'none';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${String(detail).slice(0, 400)})`}`);
};
const tryOr = (fn, fallback = '') => { try { return fn(); } catch (err) { return `${fallback}[threw: ${String(err?.message || err).slice(0, 160)}]`; } };
const count = (text, word) => String(text).split(word).length - 1;

const { default: db } = await import(B + 'database.js');
const { tokensOf } = await import(B + 'ollamaContext.js');
const pc = await import(B + 'promptContext.js');
const sm = await import(B + 'studyMaterial.js');
const feedGen = await import(B + 'feedGen.js');
const ls = await import(B + 'lessonSources.js');
const lc = await import(B + 'lessonCards.js');
const { readTopic } = await import(B + 'libraryReads.js');
const { agentTopic } = await import(B + 'agentReads.js');
const { buildPageContext } = await import(B + 'pageContext.js');
const { courseContextForNode } = await import(B + 'courseContext.js');
const ai = await import(B + 'ai.js');
const contract = await import(B + 'promptContract.js');

// ---- the fixture, by its own words -----------------------------------------------
const P1 = 'ZQPARTONE';
const P2 = 'ZQREPORTED';
const P3 = 'ZQPARTTHREE';
const SRC = 'ZQSOURCELINE';
const NOTES = 'ZQPRIVATENOTE';
const DQ = 'ZQDRILLPROMPT';
const DA = 'ZQDRILLANSWER';
const PAIR = `${DQ} -> ${DA}`;
const DRILL = '```drill\n' + JSON.stringify({ title: 'Words', items: [{ prompt: DQ, answer: DA }, { prompt: 'spin', answer: 'once per orbit' }] }) + '\n```';

const mkProject = (name) => db.prepare("INSERT INTO projects (name, description, status) VALUES (?, 'Learn how moons lock', 'active')").run(name).lastInsertRowid;
const mkNode = (pid, title, parent, position, extra = {}) => db.prepare(
    'INSERT INTO nodes (project_id, parent_id, title, description, notes, position, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
).run(pid, parent, title, extra.description ?? null, extra.notes ?? null, position, extra.status ?? 'not_started').lastInsertRowid;
const mkPlan = (nodeId, titles) => db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'plan', 0, ?, '{}', 'ready')")
    .run(nodeId, JSON.stringify({ parts: titles.map(title => ({ title, focus: title })) }));
const mkPart = (nodeId, i, text, { status = 'ready', reported = false, title = `Part ${i}` } = {}) => db.prepare(
    "INSERT INTO feed_items (node_id, kind, seq, content, meta, status, result, consumed_at) VALUES (?, 'lesson', ?, ?, ?, ?, ?, ?)",
).run(nodeId, 2 * i - 1, text, JSON.stringify({ partIndex: i, partTitle: title }), status,
    reported ? JSON.stringify({ reported: true }) : null, status === 'consumed' ? '2026-11-01T10:00:00.000Z' : null).lastInsertRowid;

const pid = mkProject('Moons');
const phase = mkNode(pid, 'Orbits', null, 0);
const section = mkNode(pid, 'Moons', phase, 0);
const T = mkNode(pid, 'Tidal locking', section, 0, { description: 'Why a moon ends up showing one face.', notes: `${NOTES}: the far side is dark.` });
const NEXT = mkNode(pid, 'Libration', section, 1, { description: 'How a locked moon still wobbles.' });
mkPlan(T, ['Spin', 'Bulge', 'Time']);
mkPart(T, 1, `${P1}: the planet raises a bulge on the moon, and the pull on it slows the spin.\n\n${DRILL}\n\nSo the near side stays near.\n\n---\nSources: ${SRC} Reading pack`, { status: 'consumed', title: 'Spin' });
mkPart(T, 2, `${P2}: a part the learner reported as wrong.`, { status: 'consumed', reported: true, title: 'Bulge' });
mkPart(T, 3, `${P3}: the time to lock grows with distance.`, { title: 'Time' });
// The question written for part 3 sits in the slot after it.
const Q3 = db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'question', 6, ?, ?, 'ready')")
    .run(T, JSON.stringify({ question: 'Why does it take longer far out?' }), JSON.stringify({ partIndex: 3, partTitle: 'Time' })).lastInsertRowid;

/** A reading of the lesson is right when it holds parts 1 and 3, the drill as its pair, and nothing reported or filed. */
const readsTheLesson = (name, text, { last = true } = {}) => {
    const t = String(text);
    const bad = [];
    if (!t.includes(P1)) bad.push('part 1 missing');
    if (last && !t.includes(P3)) bad.push('part 3 missing');
    if (t.includes(P2)) bad.push('the reported part is in it');
    if (t.includes(SRC)) bad.push('the sources line is in it');
    if (!t.includes(PAIR)) bad.push('the drill does not read as its pair');
    if (t.includes('```drill')) bad.push('the drill spec is in it');
    check(`${name}: the lesson, without the reported part or the sources line, its drill as pairs`, bad.length === 0, bad.join('; ') || t.slice(0, 200));
};

// ---- 1. one reading, every reader ------------------------------------------------
console.log('--- 1. every reader gives the same parts ---');
check('savedLessons.js exports the one lesson reader', typeof (await import(B + 'savedLessons.js')).lessonReading === 'function');
readsTheLesson('the topic context of a call that asks for the lesson', tryOr(() => pc.nodeContext(T, { lessons: true }).text));
check('...and a call that does not ask gets none of it', !tryOr(() => pc.nodeContext(T, {}).text).includes(P1));
readsTheLesson('the mastery check\'s taught text (taughtLesson)', tryOr(() => ls.taughtLesson(T, ai.TAUGHT_TEXT_CHARS ?? 16000)));
readsTheLesson('the card writer\'s lesson source (lessonCardSource)', tryOr(() => lc.lessonCardSource(T)));
{
    const p = tryOr(() => sm.buildFlashcardPrompt(T, 4, 'cards.write'), null);
    readsTheLesson('the card writer\'s prompt (cards.write)', typeof p === 'object' && p ? `${p.system}\n${p.user}` : p);
    readsTheLesson('...and its card check\'s source', typeof p === 'object' && p ? p.check?.source : p);
}
{
    // Every planned slot of T holds a part (part 2's is reported, and a
    // reported part still fills its slot: studyMaterial.js `checkLessons`), so
    // the check is written from the whole lesson, handed in once as taught
    // text and not again inside its topic context.
    const p = tryOr(() => sm.buildQuizPrompt(T, 3, 'both', 'material.check'), null);
    const text = typeof p === 'object' && p ? `${p.system}\n${p.user}` : String(p);
    readsTheLesson('the check writer\'s prompt (material.check)', text);
    check('...the lesson once, not as context and again as taught text', count(text, P1) === 1, `${count(text, P1)} times`);
}
{
    // A check written before the last planned part exists is scope-based: it
    // gets no part of the lesson at all, neither as taught text nor as context.
    const H = mkNode(pid, 'Half written', section, 4, { description: 'A topic whose lesson is half written.' });
    mkPlan(H, ['First', 'Second']);
    mkPart(H, 1, 'ZQHALFPART: the first of two parts.', { title: 'First' });
    const p = tryOr(() => sm.buildQuizPrompt(H, 3, 'both', 'material.check'), null);
    const text = typeof p === 'object' && p ? `${p.system}\n${p.user}` : String(p);
    check('a check on a half-written lesson gets no part of it', typeof p === 'object' && p && p.taught === '' && !text.includes('ZQHALFPART'), text.slice(0, 200));
}
readsTheLesson('the answer check\'s source (questionSource)', tryOr(() => ai.questionSource(T)));
check('...and none when its prompt carries the lesson already (lessons: false)', !tryOr(() => ai.questionSource(T, { lessons: false })).includes(P1));

// ---- 2. a feed question's check ----------------------------------------------------
console.log('--- 2. a feed question\'s answer check ---');
{
    const src = tryOr(() => feedGen.feedQuestionSource(Q3));
    check('a part-3 question\'s check reads part 1, written before it', src.includes(P1), src.slice(0, 200));
    check('...its own part once', count(src, P3) === 1, `${count(src, P3)} times`);
    check('...and not the reported part', !src.includes(P2));
    const bare = tryOr(() => feedGen.feedVerifySource(T, 'Time', `${P3}: the time to lock grows with distance.`));
    check('a check told no part number reads no other part: not part 1, not its own part twice', bare.includes(P3) && !bare.includes(P1) && count(bare, P3) === 1, `${count(bare, P3)} times`);
    // A row that names its part as text (written by hand or another tool) is
    // read by its slot's number, not left without the earlier parts.
    const setMeta = db.prepare('UPDATE feed_items SET meta = ? WHERE id = ?');
    setMeta.run(JSON.stringify({ partIndex: '3', partTitle: 'Time' }), Q3);
    const textual = tryOr(() => feedGen.feedQuestionSource(Q3));
    setMeta.run(JSON.stringify({ partIndex: 3, partTitle: 'Time' }), Q3);
    check('...a question whose row names its part as text still reads part 1', textual.includes(P1) && count(textual, P3) === 1, textual.slice(0, 120));
}

// ---- 3. the next part, the next topic ------------------------------------------------
console.log('--- 3. the next part\'s writer and the next topic\'s course context ---');
{
    const prior = tryOr(() => feedGen.collectPriorParts(T, [{ title: 'Spin' }, { title: 'Bulge' }, { title: 'Time' }], 3), []);
    const text = Array.isArray(prior) ? prior.map(p => `${p.title}\n${p.content}`).join('\n') : String(prior);
    check('the writer of part 3 reads part 1 under its title, not the reported part 2', text.includes(P1) && text.includes('Spin') && !text.includes(P2) && !text.includes(SRC), text.slice(0, 200));
    check('...and not part 3 itself', !text.includes(P3));
    const course = tryOr(() => courseContextForNode(NEXT));
    check('the next topic\'s course context reads the part the learner read', course.includes(P1) && course.includes(PAIR), course.slice(0, 300));
    check('...not the part not read yet, the reported one or the sources line', !course.includes(P3) && !course.includes(P2) && !course.includes(SRC));
}

// ---- 4. the topic readers ------------------------------------------------------------
console.log('--- 4. the topic readers ---');
{
    readsTheLesson('read_topic asked for the lesson', tryOr(() => readTopic(String(T), { lessons: true }).context));
    check('...and a read that does not ask gets none', !tryOr(() => readTopic(String(T)).context).includes(P1));
    // The lesson comes last, so a part written between two page reads only
    // lengthens the end: the text before it keeps its offsets.
    const withLesson = tryOr(() => readTopic(String(T), { lessons: true }).context);
    const at = (s) => withLesson.indexOf(s);
    check('...the lesson after the notes and the topics under it, so new parts do not move a page offset', at('THE LESSON WRITTEN') > at('PRIVATE NOTES') && at('PRIVATE NOTES') >= 0, `${at('PRIVATE NOTES')} / ${at('THE LESSON WRITTEN')}`);
    const aiToolsSrc = readFileSync(join(ROOT, 'server/aiTools.js'), 'utf8');
    check('the assistant\'s read_topic tool asks for it', /name: 'read_topic'[\s\S]{0,1200}?readTopic\([^)]*lessons: true/.test(aiToolsSrc));
    const agent = tryOr(() => agentTopic(String(T)).text);
    readsTheLesson('the agent API\'s topic read', agent);
    check('...still without the private notes', !agent.includes(NOTES));
    readsTheLesson('the assistant\'s topic page', tryOr(() => buildPageContext({ nodeId: T }).text));
    // Open on a feed card: the parts before it, the card itself quoted once,
    // and no part written ahead of it.
    const slot = (seq) => db.prepare('SELECT id FROM feed_items WHERE node_id = ? AND seq = ?').get(T, seq)?.id;
    const onPart1 = tryOr(() => buildPageContext({ feedItemId: slot(1) }).text);
    check('the assistant on the part-1 card: the card once, part 3 (written ahead) not at all', count(onPart1, P1) === 1 && !onPart1.includes(P3), `${count(onPart1, P1)} / ${count(onPart1, P3)}`);
    const onPart3 = tryOr(() => buildPageContext({ feedItemId: slot(5) }).text);
    check('...on the part-3 card: part 1 before it, the card once', onPart3.includes(P1) && count(onPart3, P3) === 1, `${count(onPart3, P3)} times`);
    const onQ3 = tryOr(() => buildPageContext({ feedItemId: Q3 }).text);
    check('...on the part-3 question: parts 1 and 3', onQ3.includes(P1) && onQ3.includes(P3) && !onQ3.includes(P2));
    // A topic in the bin has no lesson to read, as it has no other piece.
    const G = mkNode(pid, 'Gone topic', section, 5, { description: 'A topic that was deleted.' });
    mkPlan(G, ['Only']);
    mkPart(G, 1, 'ZQGONEPART: a part of a deleted topic.', { title: 'Only' });
    db.prepare("UPDATE nodes SET deleted_at = '2026-11-01T10:00:00.000Z' WHERE id = ?").run(G);
    const gone = [tryOr(() => pc.nodeContext(G, { lessons: true }).text), tryOr(() => pc.sourceFor(G, { lessons: true }).text), tryOr(() => ai.questionSource(G))];
    check('a deleted topic\'s lesson reaches no prompt', gone.every(t => !String(t).includes('ZQGONEPART')), gone.map(t => String(t).slice(0, 60)).join(' | '));
}

// ---- 5. caps -------------------------------------------------------------------------
console.log('--- 5. caps ---');
const L = mkNode(pid, 'Long lesson', section, 2, { description: 'A topic with a long lesson.' });
mkPlan(L, ['One', 'Two', 'Three']);
const LONG = (i) => `ZQLONG${i}START ` + `Part ${i} goes on about tidal braking at length. `.repeat(600) + ` ZQLONG${i}END`;
for (const i of [1, 2, 3]) mkPart(L, i, LONG(i), { title: ['One', 'Two', 'Three'][i - 1] });
const C = mkNode(pid, 'Chinese lesson', section, 3, { description: '一个很长的课。' });
mkPlan(C, ['一', '二']);
for (const i of [1, 2]) mkPart(C, i, `ZQCJK${i} ` + '月球被潮汐锁定，所以总是同一面朝向行星。'.repeat(1200), { title: ['一', '二'][i - 1] });
const CAP = pc.PIECE_TOKENS?.lessons;
{
    const piece = tryOr(() => pc.lessonsPiece(L), null);
    const text = piece && typeof piece === 'object' ? piece.text : String(piece);
    check('a long lesson piece holds every part\'s start', [1, 2, 3].every(i => text.includes(`ZQLONG${i}START`)), text.slice(0, 200));
    check('...within its cap', Number.isFinite(CAP) && tokensOf(text) <= CAP + 10, `${tokensOf(text)} tokens, cap ${CAP}`);
    check('...and says where it cut', /\[cut: \d+ of \d+ chars\]/.test(text));
    check('...and its manifest says so', piece?.cut === true);
    // At the edge: a lesson that just fits is sent whole and unmarked, one
    // token short of fitting it is cut and marked, and the flag follows the text.
    const all = tryOr(() => pc.lessonsPiece(T, { tokens: Infinity }), null);
    const need = tokensOf(all?.source ?? '');
    const fits = tryOr(() => pc.lessonsPiece(T, { tokens: need }), null);
    check('a lesson exactly at its cap is sent whole, unmarked', fits?.text === all?.source && fits?.cut === false && !/\[cut:/.test(fits?.text ?? ''), `${need} tokens`);
    const short = tryOr(() => pc.lessonsPiece(T, { tokens: need - 1 }), null);
    check('...one token under it, cut and marked, and flagged cut', short?.cut === true && /\[cut: \d+ of \d+ chars\]/.test(short?.text ?? '') && short?.text !== all?.source);
    check('...within the cap it was given', tokensOf(short?.text ?? '') <= need - 1 + 10, `${tokensOf(short?.text ?? '')} of ${need - 1}`);
    // A budget with no room for any part's text drops the piece, flagged cut,
    // rather than sending the headings alone.
    const tiny = tryOr(() => pc.lessonsPiece(L, { tokens: 60 }), null);
    check('a budget with room for no part\'s text drops the piece, flagged cut', tiny?.text === '' && tiny?.cut === true, JSON.stringify(tiny?.text ?? null).slice(0, 160));
    const roomy = tryOr(() => pc.lessonsPiece(L, { tokens: 400 }), null);
    check('...a budget with some room keeps every part\'s start', [1, 2, 3].every(i => (roomy?.text ?? '').includes(`ZQLONG${i}START`)), (roomy?.text ?? '').slice(0, 200));
    const shares = text.split(/PART \d+: /).slice(1).map(s => s.length);
    check('...sharing the cap evenly over the parts', shares.length === 3 && Math.max(...shares) - Math.min(...shares) < 80, shares.join(' / '));
    const cjk = tryOr(() => pc.lessonsPiece(C), null);
    const ctext = cjk && typeof cjk === 'object' ? cjk.text : String(cjk);
    check('a lesson in Chinese is held to the same estimated tokens', [1, 2].every(i => ctext.includes(`ZQCJK${i}`)) && tokensOf(ctext) <= CAP + 10, `${tokensOf(ctext)} tokens`);
    const taught = tryOr(() => ls.taughtLesson(C, ai.TAUGHT_TEXT_CHARS ?? 16000));
    check('the mastery check\'s taught text in Chinese is held in tokens too', Number.isFinite(ai.TAUGHT_TEXT_TOKENS) && tokensOf(taught) <= ai.TAUGHT_TEXT_TOKENS + 10 && taught.includes('ZQCJK2'),
        `${tokensOf(taught)} tokens, cap ${ai.TAUGHT_TEXT_TOKENS}`);
    const cards = tryOr(() => lc.lessonCardSource(C));
    check('...and so is the card writer\'s lesson source', Number.isFinite(lc.LESSON_CARD_SOURCE_TOKENS) && tokensOf(cards) <= lc.LESSON_CARD_SOURCE_TOKENS + 10 && cards.includes('ZQCJK2'),
        `${tokensOf(cards)} tokens, cap ${lc.LESSON_CARD_SOURCE_TOKENS}`);
    // A call with a small budget: the card writer's.
    const ctx = tryOr(() => pc.nodeContext(L, { call: 'cards.write', lessons: true }).text);
    check('under a call\'s budget the lesson keeps its last part', ctx.includes('ZQLONG3START') && ctx.includes('ZQLONG1START'), ctx.slice(0, 200));
    const shrunk = ctx.split(/PART \d+: /).slice(1).map(s => s.split('\n\n')[0].length);
    check('...every part cut alike', shrunk.length === 3 && Math.max(...shrunk) - Math.min(...shrunk) < 80, shrunk.join(' / '));
    check('...the cut said', /\[cut: \d+ of \d+ chars\]/.test(ctx));
    const budget = contract.CONTRACT['cards.write']?.context;
    check('...and the context within the row\'s budget', Number.isFinite(budget) && tokensOf(ctx) <= budget + 25, `${tokensOf(ctx)} of ${budget}`);
}

// ---- 6. a review question from another topic -------------------------------------
console.log('--- 6. a review question from another topic ---');
{
    const file = join(ROOT, 'src/utils/questionTopic.ts');
    const mod = existsSync(file) ? await import(pathToFileURL(file).href) : {};
    const topic = mod.questionTopic;
    const ghost = typeof topic === 'function' ? topic({ isGhost: true, ghostNodeId: 7, ghostNodeTitle: 'Orbital resonance' }, { nodeId: 3, nodeTitle: 'Tidal locking' }) : null;
    check('a missed review question is explained from its own topic', ghost?.nodeId === 7 && ghost?.nodeTitle === 'Orbital resonance', JSON.stringify(ghost));
    const own = typeof topic === 'function' ? topic({ isGhost: false }, { nodeId: 3, nodeTitle: 'Tidal locking' }) : null;
    check('...and the topic\'s own question from the topic', own?.nodeId === 3 && own?.nodeTitle === 'Tidal locking', JSON.stringify(own));
    const item = readFileSync(join(ROOT, 'src/components/answer/AnswerReviewItem.tsx'), 'utf8');
    check('the answered-question row hands that topic to its help', /questionTopic\(question/.test(item) && /<AnswerHelp\s+nodeId=\{helpTopic\.nodeId\}/.test(item));
}

// ---- 7. the contract ------------------------------------------------------------------
console.log('--- 7. the contract ---');
{
    const left = (contract.KNOWN_GAPS || []).filter(g => g.change === 'lessons');
    check('no known gap is left for the lesson reader', left.length === 0, left.map(g => `${g.call} ${g.piece}`).join(', '));
    const want = ['cards.write', 'explain.question', 'placement.write', 'paper.write', 'feed.question', 'verify.question', 'material.check', 'quiz.write'];
    const not = want.filter(id => contract.CONTRACT[id]?.pieces?.lessons !== true);
    check('every writer of questions or cards, and the answer check, is held to carrying the lesson', not.length === 0, not.join(', '));
}

console.log(`\n${pass} passed, ${fail} failed`);
db.close?.();
rmSync(scratch, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
