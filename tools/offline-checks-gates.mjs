#!/usr/bin/env node
/**
 * tools/offline-checks-gates.mjs — a mastery check handed in while the computer
 * cannot be reached.
 *
 *   node tools/offline-checks-gates.mjs [--root DIR]
 *
 * - handed in with no reply it is kept and sent later as that sitting (same
 *   attempt id, answers as given), and its result shown when it comes; one kept
 *   by an earlier page has the open course read again;
 * - one this device has judged itself takes the computer's word when that
 *   comes, on the dialog or, once closed, in a toast and on the topic's card;
 *   a reply that was lost, or went to another tab, is asked for again;
 * - one begun and not handed in when the computer went is kept, and opened
 *   again it is as it was left.
 *
 * The page is tools/lib/answerPage.mjs, which also says what --root is for.
 */
import {
    finish, has, check, json, KEPT, SAVED, MCQ, COMMON, QCARD, LCARD, page, keptFeed, memoryDisk
} from './lib/answerPage.mjs';

// ---------------------------------------------------------------------------
console.log('--- the mastery check: handed in with no reply, it keeps its sitting ---');
const DRAW = '/api/nodes/3/mastery-check/draw';
const CHECK = '/api/projects/1/mastery/mastery-check';
const drawn = (questions, more = {}) => ({ size: questions.length, bankSize: questions.length, unverified: 0, minQuestions: 4, status: 'in_progress', questions, ...more });
/** In a notice a topic's name keeps its own direction (U+2068 .. U+2069), or an English one takes the full stop of an Arabic sentence with it. */
const DONE_SAID = /^"\u2068Word order\u2069" completed$/;
const NOT_AFTER_ALL = /^You have not passed the mastery check of "\u2068Word order\u2069" after all: its questions or the pass mark have changed on your computer since this course was downloaded\./;
/** One more than a check needs, so one can be reported. */
const FIVE = [0, 1, 2, 3, 4].map(MCQ);
/** The check open on `questions`, each choice answered. */
async function openCheck(p, { questions = [0, 1, 2, 3].map(MCQ), pick = () => '4', ...props } = {}) {
    const m = p.mount(p.h(p.g.M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { }, onPassed() { }, ...props }));
    await p.wait(300);
    const body = p.w.document.body;
    for (let i = 0; i < questions.length; i++) {
        await p.click(p.buttons(body, pick(i))[0]);
        if (i < questions.length - 1) await p.click(p.buttons(body, 'Next')[0]);
    }
    return { m, body, text: () => body.textContent, submit: async () => { await p.click(p.buttons(body, 'Submit mastery check')[0]); await p.wait(300); } };
}
{
    const p = page({ routes: {
        [DRAW]: () => json(drawn(FIVE)),
        [CHECK]: () => json({ passed: true, pass_threshold: 0.8, completed: true }),
    } });
    const c = await openCheck(p, { questions: FIVE });
    p.net.mode = 'gone';
    await c.submit();
    const first = p.sent(CHECK)[0];
    const kept = p.kept();
    check('a check whose connection went is kept on this device, once', kept.length === 1 && kept[0].kind === 'check' && kept[0].body?.attemptId === first?.body?.attemptId && kept[0].id === first?.name && KEPT.test(c.text()),
        `${JSON.stringify(kept.map(k => [k.kind, k.id]))} :: ${c.text().slice(-300)}`);
    // The learner tries to change the last answer before the computer is back.
    const options = ['3', '4', '5', '6'].map(o => p.buttons(c.body, o)[0]).filter(Boolean);
    check('...and the answers given are locked', options.length === 4 && options.every(b => b.disabled), options.map(b => b.disabled).join(','));
    await p.click(p.buttons(c.body, '3')[0]);
    // A question reported meanwhile leaves the check on screen, not the one handed in.
    await p.g.act(async () => { p.g.useItemReports.setState(s => ({ byRef: { ...s.byRef, [`q:${MCQ(0).uuid}`]: { id: 1, ref: `q:${MCQ(0).uuid}`, kind: 'question', nodeId: 3, projectId: 1, reason: 'wrong_key', note: null, surface: 'mastery_check', createdAt: '2026-01-01T00:00:00.000Z', undoneAt: null } } })); });
    await p.comeBack(700);
    const sends = p.sent(CHECK).map(r => r.body);
    check('...sent by itself once the computer is back: every send the sitting as it was given', sends.length > 1 && new Set(sends.map(b => JSON.stringify([b.attemptId, b.score, b.total, b.review?.map(r => r.answer)]))).size === 1 && sends[0].total === 5 && sends[0].review?.[4]?.answer === '4',
        JSON.stringify(sends.map(b => [b.attemptId, b.score, b.total])));
    check('...its result is shown, and nothing is kept any more', /Mastery check passed/.test(c.text()) && p.kept().length === 0, `${p.kept().length} kept :: ${c.text().slice(0, 300)}`);
    c.m.done();
    p.close();
}
{
    // Kept by an earlier page, and sent by this one: the course on screen is
    // read again, and a course it finished is celebrated.
    const check1 = { id: 'check1', seq: 1, at: Date.now() - 60_000, kind: 'check', method: 'POST', path: '/projects/1/mastery/mastery-check', subject: 'check:3', body: { nodeId: 3, attemptId: 'check1', score: 4, total: 4, questions: [], asked: [], review: [] } };
    const PASSED = { passed: true, pass_threshold: 0.8, completed: true, proven_score: 4, proven_total: 4 };
    const FAILED = { passed: false, pass_threshold: 0.8, completed: false, proven_score: 2, proven_total: 4 };
    // `told`: what the learner was told of it when it was handed in.
    for (const [what, reply, told, says] of [
        ['passed, as the learner was told', PASSED, { topic: 'Word order', passed: true }, null],
        ['passed, of which the learner knew nothing', PASSED, { topic: 'Word order' }, DONE_SAID],
        ['passed, and kept by an earlier build', PASSED, undefined, DONE_SAID],
        ['passed, where the learner was told that it was not', PASSED, { topic: 'Word order', passed: false }, DONE_SAID],
        ['not passed, as the learner was told', FAILED, { topic: 'Word order', passed: false }, null],
        ['not passed, of which the learner knew nothing', FAILED, { topic: 'Word order' }, /^You have not passed the mastery check of "\u2068Word order\u2069" yet: 2 of 4 right\.$/],
        ['not passed, where the learner was told that it was', FAILED, { topic: 'Word order', passed: true }, NOT_AFTER_ALL],
        ['no check after all', { passed: false, unproven: true, proven_total: 0, pass_threshold: 0.8 }, undefined, /Too few of this topic's questions/],
    ]) {
        const p = page({ storage: { 'terramentor.answer.check1': JSON.stringify({ ...check1, ...(told ? { shown: told } : {}) }) }, mode: 'gone', routes: { [CHECK]: () => json(reply), '/api/projects/1/nodes': () => json([]) } });
        p.g.useStore.setState({ currentProjectId: 1, nodes: [{ id: 3, project_id: 1, parent_id: null, title: 'Word order', status: 'in_progress' }] });
        await p.wait(200);
        await p.comeBack(900);
        const asked = p.net.log.filter(r => r.method === 'GET').map(r => r.path);
        check(`a check kept by an earlier page, ${what}: sent once and forgotten`, p.sent(CHECK).length === 1 && p.kept().length === 0, `${p.sent(CHECK).length} sent, ${p.kept().length} kept`);
        check('...and the open course is read again after it', asked.includes('/api/projects/1/nodes') && p.net.log.findIndex(r => r.path === CHECK) < p.net.log.map(r => r.path).lastIndexOf('/api/projects/1/nodes'), asked.join(' '));
        const said = p.g.useStore.getState().toasts;
        const over = asked.some(a => /completion/.test(a));
        const words = JSON.stringify(said.map(t => [t.type, t.message, t.details]));
        check(says ? '...what it came to is said, once, with its topic' : '...nothing is said', says ? said.length === 1 && says.test(said[0].message) && `${said[0].message} ${said[0].details}`.includes('Word order') : said.length === 0, words);
        check(reply.passed ? '...and a finished course is looked for' : '...and no finished course is looked for', over === reply.passed, asked.join(' '));
        p.close();
    }
    // The reply comes apart on its way: only the next page knows that it had to be heard.
    let calls = 0;
    const p = page({ storage: { 'terramentor.answer.check1': JSON.stringify({ ...check1, shown: { topic: 'Word order', passed: true } }) }, mode: 'gone', routes: { [CHECK]: () => (++calls === 1 ? new Response('{"passed":fal', { status: 200, headers: { 'Content-Type': 'application/json' } }) : json(FAILED)), '/api/projects/1/nodes': () => json([]) } });
    await p.wait(200);
    await p.comeBack(900);
    const said = p.g.useStore.getState().toasts.map(t => t.message);
    check('a check kept by an earlier page, whose reply is lost: asked for again under its name, and said', calls === 2 && p.sent(CHECK).every(r => r.body.attemptId === 'check1') && p.kept().length === 0 && said.length === 1 && NOT_AFTER_ALL.test(said[0]), `${calls} calls, ${p.kept().length} kept :: ${said.join(' | ')}`);
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- a check judged on this device, and then by the computer ---');
const HERE = { passed: true, pass_threshold: 0.8, completed: true, proven_score: 4, proven_total: 4 };
const NOT_HERE = { passed: false, pass_threshold: 0.8, completed: false, proven_score: 2, proven_total: 4 };
const THERE_NOT = { passed: false, pass_threshold: 0.8, completed: false, proven_score: 2, proven_total: 3 };
const THERE = { passed: true, pass_threshold: 0.5, completed: true, proven_score: 2, proven_total: 4 };
const NO_CHECK = { passed: false, unproven: true, proven_total: 2, pass_threshold: 0.8 };
/** Which of the two results counts, and why, beside the score this device had shown. */
const DIFFERENT = /This device counted \d+ of \d+ right\. Your computer's result counts: the questions or the pass mark have changed there since this course was downloaded\./;
const ENDCARD = { ...COMMON, nodeId: 3, key: 'checkpoint-3', kind: 'checkpoint', nodeStatus: 'in_progress', gateMode: 'advisory', masteryScore: 0, eligible: false, feedCorrect: 0, feedTotal: 0, isOverdue: false, scheduledEnd: null, deadline: null, cards: { due: 0, total: 0 } };
const FACTS = '/api/feed/nodes/3/checkpoint';
/** A page whose check has been handed in with the connection cut, judged here as `here`; the computer's reply is `there`. The topic's end card is beside it. */
async function judgedHere(here, there, { routes = {}, pick, storage, take, ...ways } = {}) {
    const p = page({ storage, routes: { [DRAW]: () => json(drawn([0, 1, 2, 3].map(MCQ))), [CHECK]: there, '/api/projects/1/nodes': () => json([{ id: 3, project_id: 1, parent_id: null, title: 'Word order', status: 'in_progress' }]), ...routes } });
    p.g.act(() => p.g.useStore.setState({ currentProjectId: 1, nodes: [{ id: 3, project_id: 1, parent_id: null, title: 'Word order', status: 'in_progress' }], feedCards: [ENDCARD] }));
    p.deviceSays(here);
    if (take) p.w.__deviceTake = take;
    const { openMasteryGate, resolveMasteryGate, closeMasteryGate } = p.g.useStore.getState();
    const shut = () => { closeMasteryGate(); c.m.done(); };
    p.g.act(() => openMasteryGate(3, 'Word order', true, 1, () => p.g.useStore.getState().markFeedCardDone('checkpoint-3')));
    const c = await openCheck(p, { pick, ...ways, onClose: () => shut(), onPassed: (written) => { void resolveMasteryGate('completed', true, written); c.m.done(); } });
    p.net.mode = 'gone';
    await c.submit();
    return Object.assign(c, { p, said: () => p.g.useStore.getState().toasts.map(t => [t.message, t.details].filter(Boolean).join(' / ')), done: () => !!p.g.useStore.getState().feedDone['checkpoint-3'] });
}
const says = (reply) => () => json(reply);
for (const [what, here, there, shows, hides] of [
    ['passed here, not by the computer', HERE, says(THERE_NOT), [/Not Yet MasteredThis device counted 4 of 4 right\./, /You scored 2\/3 \(67%\)/, DIFFERENT, SAVED], [/Mastery check passed/, /marked completed/]],
    ['not passed here, but by the computer', NOT_HERE, says(THERE), [/Mastery check passedThis device counted 2 of 4 right\./, /You scored 2\/4 \(50%\)/, /marked completed/, DIFFERENT, SAVED], [/Not Yet Mastered/, /Skip topic/]],
    ['passed here, and no check for the computer', HERE, says(NO_CHECK), [/Too few of this topic's questions/], [/Mastery check passed/, /marked completed/]],
    ['passed here and by the computer', HERE, says(HERE), [/Mastery check passed/, /You scored 4\/4/, /marked completed/, SAVED], [DIFFERENT]],
]) {
    const c = await judgedHere(here, there, here === NOT_HERE ? { pick: (i) => (i < 2 ? '4' : '3') } : {});
    check(`${what}: this device's word is shown first`, (here.passed ? /Mastery check passed/ : /Not Yet Mastered/).test(c.text()) && KEPT.test(c.text()), c.text().slice(0, 300));
    await c.p.comeBack(700);
    const text = c.text();
    check('...and the computer\'s in its place once that is back', shows.every(r => r.test(text)) && !hides.some(r => r.test(text)), text.slice(0, 500));
    check('...with nothing beside the dialog', c.said().length === 0, c.said().join(' | '));
    check('...sent once', c.p.sent(CHECK).filter((r, i, all) => all.findIndex(o => o.body.attemptId === r.body.attemptId) === i).length === 1 && c.p.kept().length === 0, `${c.p.kept().length} kept`);
    const passed = /Mastery check passed/.test(text);
    await c.p.click(c.p.buttons(c.body, passed ? 'Continue' : 'Close')[0]);
    await c.p.wait(200);
    check(`...closed, the topic's card is ${passed ? 'done' : 'open'}`, c.done() === passed, JSON.stringify(c.p.g.useStore.getState().feedDone));
    c.p.close();
}
{
    // Open in the course as it was downloaded, and finished on the computer since.
    const waysPast = { advisory: true, onSkip() { }, onMarkAnyway() { } };
    const open = await judgedHere(HERE, says(THERE_NOT), waysPast);
    await open.p.comeBack(700);
    check('control: a topic that is open there can be passed by', /Skip topic/.test(open.text()) && /Mark done without the check/.test(open.text()), open.text().slice(-300));
    open.p.close();
    const c = await judgedHere(HERE, says({ ...THERE_NOT, completed: true }), { ...waysPast, routes: { [FACTS]: () => json({ nodeStatus: 'completed', eligible: true }) } });
    const card = c.p.mount(c.p.h(function End() {
        return c.p.h(c.p.g.M.CheckpointCard, { card: c.p.g.useStore(s => s.feedCards[0]), done: c.p.g.useStore(s => !!s.feedDone['checkpoint-3']), onDone() { } });
    }));
    await c.p.comeBack(700);
    check('passed here, not by the computer, and completed there: it is said that the topic stays so', /Not Yet Mastered/.test(c.text()) && /The topic stays completed/.test(c.text()), c.text().slice(0, 500));
    check('...and nothing in the dialog passes it by', !/Skip topic|Mark done without the check/.test(c.text()) && c.p.buttons(c.body, 'Retry the mastery check').length === 1, c.p.buttons(c.body).map(b => b.textContent).join(' | '));
    // Opened from the stream, where no other course's outline is read again.
    c.p.g.act(() => c.p.g.useStore.setState({ currentProjectId: 2, toasts: [] }));
    await c.p.click(c.p.buttons(c.body, 'Study More')[0]);
    await c.p.wait(200);
    check('...closed, nothing says that this check completed it', c.said().length === 0 && !c.done(), JSON.stringify([c.said(), c.done()]));
    check('...and its card has it completed, from the computer', /Topic completed/.test(card.host.textContent), card.host.textContent.slice(0, 300));
    c.p.close();
}
{
    // The computer has five of the ten left. One it may not have counted is reported on its result.
    const TEN = [...Array(10).keys()].map(MCQ);
    const p = page({ routes: { [DRAW]: () => json(drawn(TEN)), [CHECK]: says({ passed: false, pass_threshold: 0.8, completed: false, proven_score: 3, proven_total: 5 }), '/api/projects/1/nodes': () => json([]), '/api/nodes/3': () => json({ id: 3 }) } });
    p.deviceSays({ ...HERE, proven_score: 8, proven_total: 10 });
    const c = await openCheck(p, { questions: TEN, pick: (i) => (i < 8 ? '4' : '3') });
    p.net.mode = 'gone';
    await c.submit();
    check('control: eight of ten, passed here', /Mastery check passed/.test(c.text()) && /You scored 8\/10/.test(c.text()), c.text().slice(0, 300));
    await p.comeBack(700);
    await p.g.act(async () => { p.g.useItemReports.setState(s => ({ byRef: { ...s.byRef, [`q:${MCQ(8).uuid}`]: { id: 1, ref: `q:${MCQ(8).uuid}`, kind: 'question', nodeId: 3, projectId: 1, reason: 'wrong_key', note: null, surface: 'mastery_check', createdAt: '2026-01-01T00:00:00.000Z', undoneAt: null } } })); });
    await p.wait(100);
    check('a question reported on the computer\'s result of fewer questions does not make a pass of it', /Not Yet Mastered/.test(c.text()) && /You scored 3\/5 \(60%\)/.test(c.text()) && !/Mastery check passed/.test(c.text()), c.text().slice(0, 400));
    p.close();
}
{
    // It says which five it counted: four of the first eight, all right, and one of the two wrong ones.
    const TEN = [...Array(10).keys()].map(MCQ);
    const counted = [0, 1, 2, 3, 8].map(i => MCQ(i).uuid);
    const report = (p, i) => p.g.act(async () => { p.g.useItemReports.setState(s => ({ byRef: { ...s.byRef, [`q:${MCQ(i).uuid}`]: { id: i + 1, ref: `q:${MCQ(i).uuid}`, kind: 'question', nodeId: 3, projectId: 1, reason: 'wrong_key', note: null, surface: 'mastery_check', createdAt: '2026-01-01T00:00:00.000Z', undoneAt: null } } })); });
    for (const away of [false, true]) {
        const p = page({ routes: { [DRAW]: () => json(drawn(TEN)), [CHECK]: says({ passed: true, pass_threshold: 0.8, completed: true, proven_score: 4, proven_total: 5, counted }), '/api/projects/1/nodes': () => json([]), '/api/nodes/3': () => json({ id: 3 }) } });
        if (away) p.deviceSays({ ...HERE, proven_score: 8, proven_total: 10, counted: TEN.map(q => q.uuid) });
        const c = await openCheck(p, { questions: TEN, pick: (i) => (i < 8 ? '4' : '3') });
        if (away) p.net.mode = 'gone';
        await c.submit();
        if (away) await p.comeBack(700);
        const has = (score, passed) => c.text().includes(`You scored ${score}`) && (passed ? /Mastery check passed/ : /Not Yet Mastered/).test(c.text());
        const how = away ? 'judged on this device first' : 'handed in to the computer';
        check(`control: the computer counted five of the ten, ${how}`, has('4/5 (80%)', true), c.text().slice(0, 300));
        await report(p, 5);
        check('...one it had left out is reported: the result stands', has('4/5 (80%)', true), c.text().slice(0, 300));
        await report(p, 8);
        check('...a wrong one it counted: out of its count', has('4/4 (100%)', true), c.text().slice(0, 300));
        await p.g.act(async () => { p.g.useItemReports.setState({ byRef: {} }); });
        await report(p, 0);
        check('...a right one it counted: the check is not passed any more', has('3/4 (75%)', false), c.text().slice(0, 300));
        await report(p, 1);
        check('...and with too few left it is no check', !/You scored/.test(c.text()) || !/Mastery check passed/.test(c.text()), c.text().slice(0, 300));
        p.close();
    }
}
{
    // Continue is pressed on this device's pass while the computer's word is on its way.
    let word = null, held = false;
    const reads = [];
    const OUTLINE = [{ id: 3, project_id: 1, parent_id: null, title: 'Word order', status: 'in_progress' }];
    const c = await judgedHere(HERE, () => new Promise((ok) => { word = () => ok(json(THERE_NOT)); }), { routes: { [FACTS]: () => json({ nodeStatus: 'in_progress' }), '/api/projects/1/nodes': () => (held ? new Promise((ok) => { reads.push(() => ok(json(OUTLINE))); }) : json(OUTLINE)) } });
    await c.p.comeBack(300);
    check('control: sent, and no word yet', !!word && /Mastery check passed/.test(c.text()), c.text().slice(0, 200));
    held = true;
    await c.p.click(c.p.buttons(c.body, 'Continue')[0]);
    await c.p.wait(50);
    const reading = reads.length;
    await c.p.g.act(async () => { word(); });
    await c.p.wait(100);
    held = false;
    await c.p.g.act(async () => { for (const r of reads) r(); });
    await c.p.wait(100);
    check('a fail that comes while the dialog closes on this device\'s pass: the topic\'s card is open', reading > 0 && !c.done(), JSON.stringify([reading, c.p.g.useStore.getState().feedDone]));
    c.p.close();
}
{
    // The engine takes a while to start, and the computer is back before it has.
    let started = null;
    const c = await judgedHere(null, says(THERE_NOT), { take: () => new Promise((ok) => { started = () => ok({ status: 200, headers: {}, text: JSON.stringify(HERE) }); }) });
    await c.p.comeBack(700);
    check('fixture: the computer has judged it before this device has', !!started && c.p.kept().length === 0 && !/Mastery check passed|Not Yet Mastered/.test(c.text()), c.text().slice(0, 200));
    await c.p.g.act(async () => { started(); });
    await c.p.wait(200);
    check('...then the computer\'s word is the only one shown', /Not Yet Mastered/.test(c.text()) && /You scored 2\/3/.test(c.text()) && !DIFFERENT.test(c.text()), c.text().slice(0, 300));
    c.p.close();
}
{
    // Refused before it had a result, handed in again under its name without the computer, and taken then.
    let taken = false;
    const c = await judgedHere(null, () => (taken ? json(THERE_NOT) : json({ error: 'Not a check.' }, 400)));
    const name = c.p.kept()[0]?.id;
    check('handed in, it no longer says what comes after Submit', /You get the result once/.test(c.text()) && !/after you submit/.test(c.text()), c.text().slice(-500));
    await c.p.comeBack(700);
    check('...refused, it can be handed in again, and it says so again', !!name && /after you submit/.test(c.text()) && c.p.buttons(c.body, 'Submit mastery check')[0]?.disabled === false, c.text().slice(-300));
    taken = true;
    c.p.deviceSays(HERE);
    c.p.net.mode = 'gone';
    await c.submit();
    check('fixture: ...under the same name, and judged here now', c.p.kept().some(k => k.id === name && k.refused === undefined) && /Mastery check passed/.test(c.text()), `${JSON.stringify(c.p.kept().map(k => [k.id === name, k.refused]))} :: ${c.text().slice(0, 200)}`);
    c.p.g.setDeviceReplies((url, init, network) => (/\/api\/feed\?/.test(url) && c.p.net.mode === 'gone' ? Promise.resolve(new Response(JSON.stringify({ items: [ENDCARD], header: { stats: null }, exhausted: true, lessonWrites: {}, courseNext: {} }), { status: 200, headers: { 'Content-Type': 'application/json', 'x-study-engine': '1' } })) : network()));
    await c.p.goAway();
    await c.p.g.act(async () => { await c.p.g.useStore.getState().loadFeed({ kind: 'node', id: 3 }); });
    await c.p.wait();
    check('...a feed opened now has the topic\'s card done', c.p.g.useStore.getState().feedCards.some(x => x.key === 'checkpoint-3') && c.done(), JSON.stringify([c.p.g.useStore.getState().feedCards.map(x => x.key), c.p.g.useStore.getState().feedDone]));
    await c.p.comeBack(700);
    check('a check refused once and taken later: the computer\'s word is shown', /Not Yet Mastered/.test(c.text()) && DIFFERENT.test(c.text()), c.text().slice(0, 300));
    c.p.close();
}
{
    // Drawn from the course kept here, which has too few questions that can be marked without the computer.
    const p = page({ mode: 'gone', routes: { [DRAW]: () => json(drawn([0, 1, 2, 3].map(MCQ))) } });
    p.g.setDeviceReplies((url, init, ask) => (p.net.mode === 'gone' && new URL(url, 'http://localhost/').pathname === DRAW
        ? Promise.resolve(new Response(JSON.stringify(drawn([0, 1].map(MCQ), { needsComputer: 6 })), { status: 200, headers: { 'Content-Type': 'application/json', 'x-study-engine': '1' } }))
        : ask()));
    await p.goAway();
    let closed = 0;
    const m = p.mount(p.h(p.g.M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { closed++; }, onPassed() { } }));
    await p.wait(300);
    const body = p.w.document.body;
    check('a check with too few questions for this device says that it needs the computer', /so this check needs it\. It loads by itself once your computer can be reached\./.test(body.textContent), body.textContent.slice(0, 300));
    check('...and offers to close it, not to try what cannot work yet', p.buttons(body, 'Try again').length === 0 && p.buttons(body, 'Close').some(b => b.textContent.trim() === 'Close'), p.buttons(body).map(b => b.textContent).join(' | '));
    await p.click(p.buttons(body, 'Close').find(b => b.textContent.trim() === 'Close'));
    check('...which it does', closed === 1, closed);
    await p.comeBack(700);
    check('...with the computer back it loads by itself', /Question 1 of 4/.test(body.textContent), body.textContent.slice(0, 300));
    m.done();
    p.close();
}
const TO_PROVE = 'The mastery check is optional: a short test that shows if you know this topic.';
{
    // The computer says that it is not passed, and is gone again before the course here is a newer one.
    const c = await judgedHere(HERE, says(THERE_NOT));
    c.p.g.setDeviceReplies((url, init, network) => {
        if (c.p.net.mode !== 'gone' || new URL(url, 'http://localhost/').pathname !== FACTS) return network();
        return Promise.resolve(new Response(JSON.stringify({ nodeStatus: 'completed', eligible: true }), { status: 200, headers: { 'Content-Type': 'application/json', 'x-study-engine': '1' } }));
    });
    await c.p.click(c.p.buttons(c.body, 'Continue')[0]);
    // Each look at the clock finds it a little later.
    let now = Date.now();
    c.p.w.Date.now = () => ++now;
    await c.p.comeBack(700);
    check('fixture: sent, and not passed there', c.p.kept().length === 0 && c.said().some(m => NOT_AFTER_ALL.test(m)) && !c.done(), c.said().join(' | '));
    await c.p.goAway();
    const card = c.p.mount(c.p.h(function End() {
        return c.p.h(c.p.g.M.CheckpointCard, { card: c.p.g.useStore(s => s.feedCards[0]), done: c.p.g.useStore(s => !!s.feedDone['checkpoint-3']), onDone() { } });
    }));
    await c.p.wait(300);
    const line = card.host.querySelector('[data-topic-end]')?.textContent;
    check('...and gone again: the card goes by what the computer said, not by this device', line === 'You can finish this topic once your computer can be reached.', line);
    c.p.close();
}
{
    // Its first send is never answered, and the second is at once.
    let calls = 0;
    const settled = [];
    const p = page({ routes: { [DRAW]: () => json(drawn([0, 1, 2, 3].map(MCQ))), [CHECK]: () => (++calls === 1 ? new Promise(() => { }) : json(HERE)) } });
    p.g.onAnswerSettled(({ answer, outcome }) => settled.push([answer.kind, outcome]));
    const c = await openCheck(p);
    await c.submit();
    for (let i = 0; i < 20 && !/Mastery check passed/.test(c.text()); i++) await p.wait(300);
    check('the first send hangs and the second is answered: its result is shown', calls === 2 && /Mastery check passed/.test(c.text()), `${calls} calls :: ${c.text().slice(0, 200)}`);
    check('...and nothing of it waits here any more', p.kept().length === 0 && JSON.stringify(settled) === '[["check","recorded"]]', `${p.kept().length} kept, ${JSON.stringify(settled)}`);
    p.close();
}
for (const [what, there, says_, done, facts, ends] of [
    ['not by the computer', says(THERE_NOT), NOT_AFTER_ALL, false, { nodeStatus: 'in_progress' }, TO_PROVE],
    ['and no check for the computer', says(NO_CHECK), /Too few of this topic's questions.*Word order/, false, { nodeStatus: 'in_progress' }, TO_PROVE],
    ['and refused', () => json({ error: 'That topic no longer exists.' }, 404), /Failed to save your progress.*no longer exists/, false, null, 'This topic is closed.'],
    ['and by the computer', says(HERE), null, true, { nodeStatus: 'completed', eligible: true }, 'Topic completed: your answers prove you know it.'],
    ['not by the computer, of a topic that is completed there', says({ ...THERE_NOT, completed: true }), NOT_AFTER_ALL, true, { nodeStatus: 'completed', eligible: false }, 'Completed, but not proven yet: pass the mastery check to prove it.'],
]) {
    const c = await judgedHere(HERE, there, { routes: { [FACTS]: () => (facts ? json(facts) : json({ error: 'Topic not found' }, 404)) } });
    await c.p.click(c.p.buttons(c.body, 'Continue')[0]);
    await c.p.wait(100);
    const card = c.p.mount(c.p.h(function End() {
        const is = c.p.g.useStore(s => !!s.feedDone['checkpoint-3']);
        const now = c.p.g.useStore(s => s.feedCards[0]);
        return c.p.h(c.p.g.M.CheckpointCard, { card: now, done: is, onDone() { } });
    }));
    await c.p.wait();
    const line = () => card.host.querySelector('[data-topic-end]')?.textContent;
    // No facts reach a card on this page while the computer is away: it says only that much.
    check(`passed here, ${what}, with the dialog closed before: the topic's card is done at first`, c.done() && line() === 'This topic is closed.', line());
    // What was said when it was closed is not what is looked at.
    c.p.g.act(() => c.p.g.useStore.setState({ toasts: [] }));
    await c.p.comeBack(700);
    const said = c.said();
    check(says_ ? '...and the learner is told, once' : '...and nothing is said', says_ ? said.length === 1 && says_.test(said[0]) : said.length === 0, said.join(' | '));
    check(`...and the card ${done ? 'stays done' : 'is open again'}, and says "${ends}"`, c.done() === done && line() === ends, line());
    if (what === 'not by the computer') {
        await c.p.wait(4_500);
        check('...for as long as it takes to read', c.said().length === 1, `${c.said().length} left`);
    }
    c.p.close();
}
{
    // The computer completes the topic with the check. Asked before it has that, it would have the topic open.
    let judged = false;
    const c = await judgedHere(HERE, async () => { await new Promise(ok => setTimeout(ok, 150)); judged = true; return json(HERE); }, { routes: { [FACTS]: () => json({ nodeStatus: judged ? 'completed' : 'in_progress', eligible: judged }) } });
    const card = c.p.mount(c.p.h(function End() {
        return c.p.h(c.p.g.M.CheckpointCard, { card: c.p.g.useStore(s => s.feedCards[0]), done: c.p.g.useStore(s => !!s.feedDone['checkpoint-3']), onDone() { } });
    }));
    await c.p.click(c.p.buttons(c.body, 'Continue')[0]);
    const line = () => card.host.querySelector('[data-topic-end]')?.textContent;
    const seen = new Set([line()]);
    new c.p.w.MutationObserver(() => seen.add(line())).observe(card.host, { subtree: true, childList: true, characterData: true });
    await c.p.comeBack(700);
    check('passed here, and the computer comes back: the card never has the topic open on the way', line() === 'Topic completed: your answers prove you know it.' && ![...seen].some(l => l === TO_PROVE || /prove you know this topic/.test(l)), [...seen].join(' | '));
    c.p.close();
}
{
    // By its topic the page knows what the computer said before of that one alone is old now.
    const heard = [];
    const p = page({ routes: { '/api/feed/consume': () => json({ ok: true }) } });
    p.w.addEventListener('terramentor:evidence-changed', (e) => heard.push([e.detail?.path, JSON.parse(e.detail?.body ?? '{}').nodeId]));
    const { payload } = keptFeed('told1', QCARD.key);
    await p.g.act(async () => { await p.g.useStore.getState().consumeFeedCard(QCARD.key, payload); });
    check('an answer that the computer took is told with its topic', Number.isInteger(payload.nodeId) && JSON.stringify(heard) === JSON.stringify([['/feed/consume', payload.nodeId]]), JSON.stringify([payload.nodeId, heard]));
    p.close();
}
for (const status of [503, 429]) {
    // The computer is back and answers what is read from it, but cannot save the check yet.
    let busy = true;
    const c = await judgedHere(HERE, () => (busy ? json({ error: 'Try again later.' }, status) : json(HERE)), { routes: { [FACTS]: () => json({ nodeStatus: busy ? 'in_progress' : 'completed', eligible: !busy }) } });
    const card = c.p.mount(c.p.h(function End() {
        return c.p.h(c.p.g.M.CheckpointCard, { card: c.p.g.useStore(s => s.feedCards[0]), done: c.p.g.useStore(s => !!s.feedDone['checkpoint-3']), onDone() { } });
    }));
    await c.p.click(c.p.buttons(c.body, 'Continue')[0]);
    const line = () => card.host.querySelector('[data-topic-end]')?.textContent;
    const seen = new Set();
    new c.p.w.MutationObserver(() => seen.add(line())).observe(card.host, { subtree: true, childList: true, characterData: true });
    await c.p.comeBack(1_200);
    const asked = c.p.sent(FACTS, 'GET').length;
    check(`passed here, and the computer cannot save it yet (${status}): the card asks it, and does not have the topic open`, c.p.kept().length === 1 && asked > 0 && c.done() && line() === 'This topic is closed.' && ![...seen].some(l => l === TO_PROVE) && c.p.buttons(card.host, 'Take the mastery check').length === 0, `${c.p.kept().length} kept, asked ${asked} times :: ${[...seen].join(' | ')}`);
    busy = false;
    for (let i = 0; i < 40 && c.p.kept().length; i++) await c.p.wait(500);
    await c.p.wait(300);
    check('...and says how it was closed once it is saved', c.p.kept().length === 0 && line() === 'Topic completed: your answers prove you know it.', `${c.p.kept().length} kept :: ${line()}`);
    c.p.close();
}
{
    // The word that it is recorded comes, and what it came to does not, three times.
    let calls = 0;
    const c = await judgedHere(HERE, () => (++calls <= 3 ? new Response('{"passed":fal', { status: 200, headers: { 'Content-Type': 'application/json' } }) : json(THERE_NOT)));
    await c.p.comeBack(1_000);
    check('the computer\'s reply is lost on its way: this device\'s word stays for now', calls >= 1 && calls <= 3 && /Mastery check passed/.test(c.text()) && c.p.kept().length === 0, `${calls} calls, ${c.p.kept().length} kept :: ${c.text().slice(0, 200)}`);
    // The app draws the dialog again all the while.
    for (let i = 0; i < 34 && calls < 4; i++) { await c.p.wait(500); c.p.g.act(() => c.m.root.render(c.p.h(c.p.g.MemoryRouter, null, c.p.h(c.p.g.M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { }, onPassed() { } })))); }
    await c.p.wait(300);
    const asked = c.p.sent(CHECK);
    check('...and it is asked for again, under the same name, until it comes', calls === 4 && new Set(asked.map(r => r.body.attemptId)).size === 1 && /Not Yet Mastered/.test(c.text()), `${calls} calls :: ${c.text().slice(0, 200)}`);
    await c.p.wait(6_000);
    check('...and then no more', calls === 4, `${calls} calls`);
    c.p.close();
}
{
    // Another tab of the app sends it: gone from the store, with no word of what it came to.
    const c = await judgedHere(HERE, says(THERE_NOT));
    const [one] = c.p.kept();
    check('fixture: judged here, and kept with what the learner was told', one?.shown?.passed === true && one.shown.topic === 'Word order', JSON.stringify(one?.shown));
    // Nothing but the computer's word draws this line again.
    const line = c.p.mount(c.p.h(function Said() {
        const outcome = c.p.g.checks.useCheckSaid(one.id);
        return c.p.h('i', null, outcome ? `passed: ${outcome.passed}` : 'nothing yet');
    }));
    c.p.w.localStorage.removeItem(`terramentor.answer.${one.id}`);
    await c.p.g.act(async () => { c.p.w.dispatchEvent(new c.p.w.StorageEvent('storage', { key: 'terramentor.answers', newValue: `1 ${one.id}` })); });
    await c.p.wait(200);
    check('...which this tab reads', c.p.kept().length === 0 && /Mastery check passed/.test(c.text()) && line.host.textContent === 'nothing yet', `${c.p.kept().length} kept, ${line.host.textContent}`);
    await c.p.comeBack(900);
    check('...and whatever shows a check hears what the computer said', line.host.textContent === 'passed: false', line.host.textContent);
    check('sent by another tab: what it came to is asked for, and shown', c.p.sent(CHECK).filter(r => r.name === null && r.body.attemptId === one.id).length === 1 && /Not Yet Mastered/.test(c.text()) && DIFFERENT.test(c.text()), `${JSON.stringify(c.p.sent(CHECK).map(r => [r.name, r.body.attemptId]))} :: ${c.text().slice(0, 300)}`);
    c.p.close();
}
{
    // Nobody here can judge it: handed in, it is locked, and says when the result comes.
    let there = says(NOT_HERE);
    const c = await judgedHere(null, () => there());
    check('a check this device cannot judge: kept, with no result, and it is said when that comes', KEPT.test(c.text()) && /You get the result once your computer has the check/.test(c.text()) && !/Mastery check passed|Not Yet Mastered/.test(c.text()), c.text().slice(-400));
    there = () => json({ error: 'That topic no longer exists.' }, 404);
    await c.p.comeBack(700);
    check('...refused: the dialog says so and why, and the answers can be handed in again', /Your answers were not saved \(That topic no longer exists\.\)/.test(c.text()) && !c.p.buttons(c.body, 'Submit mastery check')[0]?.disabled && c.said().length === 0, `${c.said().join(' | ')} :: ${c.text().slice(-400)}`);
    there = says(HERE);
    const [first] = c.p.sent(CHECK);
    await c.submit();
    const sends = c.p.sent(CHECK);
    check('...and are, under the same name', sends.at(-1).body.attemptId === first.body.attemptId && /Mastery check passed/.test(c.text()) && c.p.kept().length === 0, `${JSON.stringify(sends.map(r => r.body.attemptId))} :: ${c.text().slice(0, 200)}`);
    c.p.close();
}
{
    // Handed in with the computer there, which counts one question fewer than it asked.
    const p = page({ routes: { [DRAW]: () => json(drawn(FIVE)), [CHECK]: says({ passed: true, pass_threshold: 0.8, completed: true, proven_score: 4, proven_total: 4 }) } });
    const c = await openCheck(p, { questions: FIVE });
    await c.submit();
    check('the score shown is the one the computer counted', /You scored 4\/4 \(100%\)/.test(c.text()) && !DIFFERENT.test(c.text()), c.text().slice(0, 300));
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- a finished topic of a downloaded course, and the computer back ---');
for (const [what, theirs, left] of [
    ['', [{ ...COMMON, key: 'revisit-5', kind: 'revisit', saved: 1, practice: 0, canWrite: true, writing: false }], ['fi-12', 'revisit-5']],
    [', whose lesson has changed', [{ ...COMMON, key: 'revisit-5-changed', kind: 'revisit', saved: 1, practice: 0, canWrite: true, writing: false, changed: true }], ['fi-12', 'revisit-5-changed']],
    [', where the topic is open', [{ ...LCARD, key: 'fi-13', feedItemId: 13, partIndex: 2 }], ['fi-12', 'fi-13']],
]) {
    const MINE = [{ ...LCARD, key: 'fi-12', saved: true }, { ...COMMON, key: 'revisit-5', kind: 'revisit', saved: 1, practice: 0, canWrite: false, writing: false, needsComputer: true }];
    const p = page({ routes: { '/api/feed': () => json({ items: theirs, header: { stats: null }, exhausted: true, lessonWrites: {}, courseNext: {} }) } });
    p.g.act(() => p.g.useStore.setState({ feedCards: MINE, feedScope: { kind: 'node', id: 5 } }));
    await p.g.act(async () => { await p.g.useStore.getState().continueFeed(); });
    await p.wait();
    const now = p.g.useStore.getState().feedCards;
    check(`the card under its lesson is the computer's then${what}, in its place`, JSON.stringify(now.map(c => c.key)) === JSON.stringify(left) && !now.some(c => c.needsComputer), JSON.stringify(now.map(c => [c.key, c.needsComputer])));
    const card = now.find(c => c.kind === 'revisit');
    if (card) {
        const m = p.mount(p.h(p.g.M.RevisitCard, { card }));
        await p.wait();
        check('...and a new version can be written from it', !p.buttons(m.host, 'Write a new version')[0]?.disabled && !/once your computer can be reached/.test(m.host.textContent), m.host.textContent);
    }
    p.close();
}
for (const [what, before, after, whose] of [
    // An answer above it says that it is saved, and the end card is pushed below the screen.
    ['further up', '#reader-at-end', 'checkpoint-5', 'its own'],
    ['further down', 'checkpoint-5', '#reader-at-end', 'its own'],
    ['where it was', 'checkpoint-5', 'checkpoint-5', 'the computer\'s'],
]) {
    // The reader's screen ends elsewhere when the computer's page comes than when it was asked for.
    const end = { ...ENDCARD, nodeId: 5, key: 'checkpoint-5' }, more = { ...LCARD, key: 'fi-20', feedItemId: 20, partIndex: 2 };
    let reply = null, held = null, front = before;
    const p = page({ routes: { '/api/feed': () => new Promise((ok) => { reply = () => ok(json({ items: [{ ...end, feedTotal: 9 }, more].filter(c => !held.includes(c.key)), header: { stats: null }, exhausted: true, lessonWrites: {}, courseNext: {} })); }) } });
    const ask = p.w.fetch;
    p.w.fetch = (url, init) => { if (/\/api\/feed\?/.test(url)) held = (new URL(url, 'http://localhost/').searchParams.get('exclude') ?? '').split(','); return ask(url, init); };
    p.g.setFeedReaderFront(() => front);
    p.g.act(() => p.g.useStore.setState({ feedCards: [{ ...LCARD, key: 'fi-12', saved: true }, end], feedScope: { kind: 'node', id: 5 } }));
    let done = null;
    await p.g.act(async () => { done = p.g.useStore.getState().continueFeed(); for (let i = 0; i < 20 && !reply; i++) await new Promise(ok => setTimeout(ok, 10)); });
    front = after;
    await p.g.act(async () => { reply(); await done; });
    const cards = p.g.useStore.getState().feedCards, now = cards.map(c => c.key);
    check(`the reader's screen ends ${what} when the computer's page comes: no card is lost, none is there twice`, JSON.stringify(now) === JSON.stringify(['fi-12', 'fi-20', 'checkpoint-5']), JSON.stringify([held, now]));
    check(`...and what the reader has not seen is ${whose}`, (cards.at(-1).feedTotal === 9) === (whose !== 'its own'), JSON.stringify(cards.at(-1)));
    p.close();
}
for (const [what, verdict, theirs, left] of [
    // The computer has the topic finished only once it has the check that finished it here.
    ['passed there too', HERE, { ...COMMON, nodeId: 3, key: 'revisit-3', kind: 'revisit', saved: 1, practice: 0, canWrite: true, writing: false }, ['fi-12', 'revisit-3']],
    ['not passed there', THERE_NOT, { ...LCARD, nodeId: 3, key: 'fi-13', feedItemId: 13, partIndex: 2 }, ['fi-12', 'fi-13']],
]) {
    const feedOf = (items) => ({ items, header: { stats: null }, exhausted: true, lessonWrites: {}, courseNext: {} });
    const MINE = [{ ...LCARD, nodeId: 3, key: 'fi-12', saved: true }, { ...COMMON, nodeId: 3, key: 'revisit-3', kind: 'revisit', saved: 1, practice: 0, canWrite: false, writing: false, needsComputer: true }];
    let judged = false;
    const p = page({ routes: {
        [DRAW]: () => json(drawn([0, 1, 2, 3].map(MCQ))),
        [CHECK]: () => { judged = true; return json(verdict); },
        '/api/projects/1/nodes': () => json([]),
        // Asked too early it has nothing under the lesson: the topic is open there, with its end card.
        '/api/feed': () => json(feedOf(judged ? [theirs] : [])),
    } });
    p.g.setFeedReaderFront(() => null);
    p.g.setDeviceReplies((url) => (p.net.mode === 'gone' && /\/api\/feed\?/.test(url) ? Promise.resolve(new Response(JSON.stringify(feedOf(MINE)), { status: 200, headers: { 'Content-Type': 'application/json', 'x-study-engine': '1' } })) : null));
    p.deviceSays(HERE);
    const c = await openCheck(p);
    p.net.mode = 'gone';
    await c.submit();
    c.m.done();
    await p.goAway();
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed({ kind: 'node', id: 3 }); });
    await p.wait();
    const cards = () => p.g.useStore.getState().feedCards;
    check(`control: a check passed here waits (${what}), and the finished topic's card is this device's`, p.kept().map(k => k.kind).join() === 'check' && cards().some(x => x.key === 'revisit-3' && x.needsComputer), JSON.stringify([p.kept().map(k => k.kind), cards().map(x => [x.key, x.needsComputer])]));
    const from = p.net.log.length;
    await p.comeBack(1_500);
    const asked = p.net.log.slice(from).map(r => r.path);
    const [sent, read] = [asked.findIndex(x => x.endsWith('/mastery/mastery-check')), asked.findIndex(x => x === '/api/feed')];
    check(`the computer gets the check before it is asked for the feed, ${what}`, sent >= 0 && read > sent, asked.join(' | '));
    check('...and what stands under the lesson is what it makes of the topic then', JSON.stringify(cards().map(x => x.key)) === JSON.stringify(left) && !cards().some(x => x.needsComputer), JSON.stringify(cards().map(x => [x.key, x.needsComputer])));
    p.close();
}
{
    // The computer is back, and cannot save the check at once.
    const feedOf = (items) => ({ items, header: { stats: null }, exhausted: true, lessonWrites: {}, courseNext: {} });
    const mine = { ...COMMON, nodeId: 3, key: 'revisit-3', kind: 'revisit', saved: 1, practice: 0, canWrite: false, writing: false, needsComputer: true };
    let busy = true, judged = false;
    const p = page({ routes: {
        [DRAW]: () => json(drawn([0, 1, 2, 3].map(MCQ))),
        [CHECK]: () => { if (busy) return json({ error: 'The library is busy.' }, 503); judged = true; return json(HERE); },
        '/api/projects/1/nodes': () => json([]),
        '/api/feed': () => json(feedOf(judged ? [{ ...mine, canWrite: true, needsComputer: undefined }] : [])),
    } });
    p.g.setFeedReaderFront(() => null);
    p.g.setDeviceReplies((url) => (p.net.mode === 'gone' && /\/api\/feed\?/.test(url) ? Promise.resolve(new Response(JSON.stringify(feedOf([{ ...LCARD, nodeId: 3, key: 'fi-12', saved: true }, mine])), { status: 200, headers: { 'Content-Type': 'application/json', 'x-study-engine': '1' } })) : null));
    p.deviceSays(HERE);
    const c = await openCheck(p);
    p.net.mode = 'gone';
    await c.submit();
    c.m.done();
    await p.goAway();
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed({ kind: 'node', id: 3 }); });
    const cards = () => JSON.stringify(p.g.useStore.getState().feedCards.map(x => [x.key, !!x.needsComputer]));
    await p.comeBack(1_500);
    check('the computer cannot save the check yet: the card under the lesson stays as it was', p.kept().length === 1 && p.sent('/api/feed', 'GET').length > 0 && cards() === '[["fi-12",false],["revisit-3",true]]', `${p.kept().length} kept :: ${cards()}`);
    busy = false;
    for (let i = 0; i < 24 && p.kept().length; i++) await p.wait(500);
    await p.wait(500);
    check('...and is the computer\'s once that has it', p.kept().length === 0 && cards() === '[["fi-12",false],["revisit-3",false]]', `${p.kept().length} kept :: ${cards()}`);
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- a check begun, and not handed in when the computer went ---');
{
    const MAY_CLOSE = 'Your answers are kept on this device, so you can close this check and submit it later. Only your computer can mark it.';
    const OPEN_OR_LOST = 'Keep this check open, or your answers are lost.';
    /** The day in one piece: a line never ends inside it. */
    const FROM_BEFORE = /Your answers from [^,\s]+\u00a0[^,\s]+, not submitted yet/;
    const PASSED = { passed: true, pass_threshold: 0.8, completed: true };
    const routes = (more = {}) => ({ [DRAW]: () => json(drawn(FIVE)), [CHECK]: () => json(PASSED), ...more });
    const begun = (disk) => disk.rows('terramentor-checks', 'checks');
    const waiting = (disk) => disk.rows('terramentor-answers', 'answers');
    /** The check opened, nothing pressed. */
    const reopen = async (p, props = {}) => openCheck(p, { questions: [], ...props });
    let shut = 0;
    /** Three of five answered with the computer there, the second one wrong, the fourth once it has gone; then the page is closed. */
    const leave = async (disk) => {
        const p = page({ disk, routes: routes() });
        shut = 0;
        const c = await openCheck(p, { questions: FIVE.slice(0, 3), pick: (i) => (i === 1 ? '3' : '4'), onClose() { shut++; } });
        const online = begun(disk).length;
        await p.goAway();
        const atOnce = c.text();
        await p.click(p.buttons(c.body, 'Next')[0]);
        await p.click(p.buttons(c.body, '4')[0]);
        await p.wait();
        return { p, c, online, atOnce };
    };
    {
        const disk = memoryDisk();
        const { p, c, online, atOnce } = await leave(disk);
        check('with the computer there nothing of a begun check is kept', online === 0, online);
        check('the computer goes: the dialog says that the answers are kept and that it may be closed', atOnce.includes(MAY_CLOSE) && !atOnce.includes(OPEN_OR_LOST), atOnce.slice(-300));
        const [row] = begun(disk);
        check('...and they are, the one given since too', begun(disk).length === 1 && JSON.stringify(row.answers) === '{"0":"4","1":"3","2":"4","3":"4"}' && row.questions.length === 5, JSON.stringify(row)?.slice(0, 300));
        // Escape closes the dialog only while nothing typed would go with it.
        await p.g.act(async () => { p.w.document.activeElement.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
        check('...so Escape closes it too', shut === 1, shut);
        c.m.done();
        p.close();

        const q = page({ disk, routes: routes({ [DRAW]: () => json(drawn([5, 6, 7, 8].map(MCQ))) }) });
        const again = await reopen(q);
        check('opened again on another day: the same check, at the question not answered yet, and it says from when the answers are', FROM_BEFORE.test(again.text()) && /Question 5 of 5/.test(again.text()) && /4\/5 answered/.test(again.text()), again.text().slice(0, 300));
        await q.click(q.buttons(again.body, '4')[0]);
        await again.submit();
        const [sent] = q.sent(CHECK);
        check('...handed in with every answer as it was given', q.sent(CHECK).length === 1 && sent.body.score === 4 && sent.body.total === 5 && sent.body.review.map(r => r.answer).join() === '4,3,4,4,4', JSON.stringify(sent?.body)?.slice(0, 300));
        check('...each with the time it took then, not none', sent?.body.review.slice(0, 4).every(r => r.timing.shownMs > 0) === true, JSON.stringify(sent?.body.review.map(r => r.timing)));
        check('...and it is kept no longer', begun(disk).length === 0, JSON.stringify(begun(disk)).slice(0, 300));
        again.m.done();
        const fresh = await reopen(q);
        check('...so the next one is a new draw', /Question 1 of 4/.test(fresh.text()) && !FROM_BEFORE.test(fresh.text()), fresh.text().slice(0, 300));
        fresh.m.done();
        q.close();
    }
    {
        const { p, c } = await leave(memoryDisk());
        const button = (label) => p.buttons(c.body, label).find(b => b.textContent.trim() === label);
        const ways = () => ['Submit mastery check', 'Close'].map(l => (button(l) ? (button(l).disabled ? 'grey' : 'on') : 'none')).join();
        await p.click(button('Next'));
        const unanswered = ways();
        await p.click(p.buttons(c.body, '4')[0]);
        await p.wait();
        check('every question answered, the way on is to close the check, not a Submit that does nothing', ways() === 'none,on', ways());
        check('...before that a second press on Next closes nothing', unanswered === 'grey,none', unanswered);
        check('...and nothing on it warns', !c.body.querySelector('[data-unchecked-note]'), c.text().slice(-300));
        await p.click(button('Close'));
        check('...it closes', shut === 1, shut);
        await p.comeBack(100);
        check('...and it is Submit again once the computer is back', ways() === 'on,none', ways());
        p.close();
    }
    {
        // Closed, the end of its topic says that it is there: the button alone reads like a new one.
        const disk = memoryDisk();
        const { p, c } = await leave(disk);
        const gate = (isOpen) => p.g.act(async () => { p.g.useStore.setState(s => ({ masteryGate: { ...s.masteryGate, isOpen, nodeId: 3 } })); });
        await gate(true);
        const ends = (card) => p.mount(p.h(p.g.M.CheckpointCard, { card, done: false, onDone() { } }));
        const mine = ends(ENDCARD), other = ends({ ...ENDCARD, key: 'checkpoint-4', nodeId: 4 });
        await p.click(p.buttons(c.body, 'Next')[0]);
        c.m.done();
        await gate(false);
        await p.wait();
        check('the check closed: the end of its topic says from when the answers are, and that of another topic does not', FROM_BEFORE.test(mine.host.textContent) && !FROM_BEFORE.test(other.host.textContent), JSON.stringify([mine, other].map(m => m.host.textContent)));
        const offers = (m) => ['Take the mastery check', 'Continue the mastery check'].map(l => p.buttons(m.host, l).length).join();
        check('...and its button goes on with it, where the other takes a new one', offers(mine) === '0,1' && offers(other) === '1,0', JSON.stringify([mine, other].map(offers)));
        await p.comeBack(100);
        await gate(true);
        const again = await reopen(p);
        await p.click(p.buttons(again.body, '4')[0]);
        await again.submit();
        await gate(false);
        await p.wait();
        check('...and no longer once it is handed in', p.sent(CHECK).length === 1 && !FROM_BEFORE.test(mine.host.textContent) && !/Continue the mastery/.test(mine.host.textContent), mine.host.textContent);
        p.close();
    }
    {
        const disk = memoryDisk();
        disk.broken = true;
        const { p, c, atOnce } = await leave(disk);
        check('a device that cannot keep them: the dialog says to keep the check open, not that they are kept', c.text().includes(OPEN_OR_LOST) && !c.text().includes(MAY_CLOSE) && !atOnce.includes(MAY_CLOSE), c.text().slice(-300));
        await p.click(p.buttons(c.body, 'Next')[0]);
        await p.click(p.buttons(c.body, '4')[0]);
        await p.wait();
        check('...as an alert, and with no button to close it in the place of Submit', c.body.querySelector('[data-unchecked-note]')?.getAttribute('role') === 'alert' && p.buttons(c.body, 'Submit mastery check')[0]?.disabled === true && !p.buttons(c.body, 'Close').some(b => b.textContent.trim() === 'Close'), c.text().slice(-300));
        p.close();
    }
    {
        // Killed between the send and its reply: the computer may have it. The
        // check is handed in under the name it was kept by, so it cannot count twice.
        const disk = memoryDisk();
        const { p, c } = await leave(disk);
        p.net.routes[CHECK] = () => new Promise(() => { });
        await p.comeBack(100);
        await p.click(p.buttons(c.body, 'Next')[0]);
        await p.click(p.buttons(c.body, '4')[0]);
        await c.submit();
        const [first] = p.sent(CHECK);
        const [row] = begun(disk);
        check('fixture: handed in, and the page is closed before the computer has said that it has it', !!first && waiting(disk).some(a => a.kind === 'check') && row?.id === first.body.attemptId, JSON.stringify([first?.body.attemptId, row?.id, waiting(disk).map(a => a.kind)]));
        p.close();

        // Its answer went, and only the begun check is left.
        const left = memoryDisk();
        left.put('terramentor-checks', 'checks', 'id', row);
        const r = page({ disk: left, routes: routes() });
        const same = await reopen(r);
        await same.submit();
        const said = (body) => JSON.stringify([body.attemptId, body.score, body.total, body.review.map(a => [a.answer, a.correct])]);
        check('...handed in again it is the same sitting, which the computer counts once', r.sent(CHECK).length === 1 && said(r.sent(CHECK)[0].body) === said(first.body), JSON.stringify(r.sent(CHECK).map(s => said(s.body))));
        r.close();

        // The next page sends the answer that waits before the topic is opened.
        const both = memoryDisk();
        both.put('terramentor-checks', 'checks', 'id', row);
        both.put('terramentor-answers', 'answers', 'id', waiting(disk).find(a => a.kind === 'check'));
        const s = page({ disk: both, routes: routes({ [DRAW]: () => json(drawn([5, 6, 7, 8].map(MCQ))) }) });
        await s.wait(300);
        const later = await reopen(s);
        check('...sent by the next page as it starts, it is not offered again as one that was never submitted', s.sent(CHECK).length === 1 && /Question 1 of 4/.test(later.text()) && !FROM_BEFORE.test(later.text()) && begun(both).length === 0, JSON.stringify([s.sent(CHECK).length, begun(both).length]) + later.text().slice(0, 200));
        s.close();

        const q = page({ disk, routes: routes({ [DRAW]: () => json(drawn([5, 6, 7, 8].map(MCQ))) }), mode: 'gone' });
        q.g.setDeviceReplies((url, init, network) => (q.net.mode === 'gone' && new URL(url, 'http://localhost/').pathname === DRAW
            ? Promise.resolve(new Response(JSON.stringify(drawn([5, 6, 7, 8].map(MCQ))), { status: 200, headers: { 'Content-Type': 'application/json', 'x-study-engine': '1' } }))
            : network()));
        await q.goAway();
        const next = await reopen(q);
        check('...and while it waits to be sent, the next check is a new draw', /Question 1 of 4/.test(next.text()) && !FROM_BEFORE.test(next.text()), next.text().slice(0, 300));
        check('...of which nothing is written while nothing is answered', begun(disk).length === 0, JSON.stringify(begun(disk)).slice(0, 300));
        q.close();
    }
    {
        // An older copy of the library put back hands numbers out again.
        const disk = memoryDisk();
        const { p } = await leave(disk);
        p.close();
        const [row] = begun(disk);
        for (const [uuid, says] of [['another', false], ['its-own', true]]) {
            const there = memoryDisk();
            there.put('terramentor-checks', 'checks', 'id', { ...row, uuid: 'its-own' });
            const q = page({ disk: there, routes: routes({ '/api/projects/1/nodes': () => json([{ id: 3, uuid, project_id: 1, parent_id: null, title: 'Word order', status: 'in_progress' }]) }) });
            await q.g.act(async () => { await q.g.api.getNodes(1); });
            const c = await reopen(q);
            check(says ? '...and to the topic they were given in they are' : 'the answers of another topic, which had this number, are not shown', FROM_BEFORE.test(c.text()) === says, c.text().slice(0, 300));
            q.close();
        }
    }
    {
        const disk = memoryDisk();
        const { p, c } = await leave(disk);
        c.m.done();
        p.net.mode = 'up';
        let skipped = 0;
        const again = await reopen(p, { onSkip: () => { skipped++; } });
        await p.click(p.buttons(again.body, 'Skip topic')[0]);
        await p.wait();
        check('a topic skipped from the check opened again: nothing of it is kept', skipped === 1 && begun(disk).length === 0, JSON.stringify([skipped, begun(disk).length]));
        p.close();
    }
    {
        const disk = memoryDisk();
        const { p, c } = await leave(disk);
        c.m.done();
        p.net.routes[CHECK] = () => { throw new TypeError('Failed to fetch'); };
        await p.comeBack(100);
        const again = await reopen(p);
        await p.click(p.buttons(again.body, '4')[0]);
        const before = FROM_BEFORE.test(again.text());
        await again.submit();
        check('handed in and not judged yet, it does not say any more that its answers are not submitted', before && KEPT.test(again.text()) && !FROM_BEFORE.test(again.text()), again.text().slice(0, 200) + again.text().slice(-300));
        p.close();
    }
    {
        // The disk would not say what is on it: a new check, and the old one stays.
        const disk = memoryDisk();
        const { p } = await leave(disk);
        p.close();
        const [row] = begun(disk);
        const q = page({ disk, routes: routes({ [DRAW]: () => json(drawn([5, 6, 7, 8].map(MCQ))) }) });
        await q.wait();
        disk.unreadable = true;
        const c = await reopen(q);
        disk.unreadable = false;
        await q.click(q.buttons(c.body, '4')[0]);
        await q.goAway();
        await q.wait();
        check('the disk cannot be read when the check is opened: nothing is written over the answers it may hold', /Question 1 of 4/.test(c.text()) && begun(disk).some(b => b.id === row.id && JSON.stringify(b.answers) === JSON.stringify(row.answers)), JSON.stringify(begun(disk)).slice(0, 300));
        check('...and what is answered now is kept beside them', begun(disk).length === 2 && c.text().includes(MAY_CLOSE), JSON.stringify(begun(disk).map(b => b.answers)) + c.text().slice(-300));
        q.close();
        const r = page({ disk, routes: routes() });
        const last = await reopen(r, { onSkip() { } });
        const first = last.text();
        await r.click(r.buttons(last.body, 'Skip topic')[0]);
        last.m.done();
        await r.wait();
        const again = await reopen(r);
        check('...and the next time both are there, the later one first', /1\/4 answered/.test(first) && /4\/5 answered/.test(again.text()), first.slice(0, 200) + again.text().slice(0, 200));
        r.close();
    }
    {
        // The disk falls silent after the first answers were written.
        const disk = memoryDisk();
        const { p, c } = await leave(disk);
        const before = c.text().includes(MAY_CLOSE);
        disk.silent = true;
        await p.click(p.buttons(c.body, '3')[0]);
        await p.wait(1_500);
        check('an answer that is not on the disk yet: the dialog does not go on saying that they are kept', before && !c.text().includes(MAY_CLOSE), c.text().slice(-300));
        shut = 0;
        await p.g.act(async () => { p.w.document.activeElement.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
        check('...and Escape does not take it away', shut === 0, shut);
        await p.wait(4_000);
        check('...and once the disk has not taken it, that the check is to be kept open', c.text().includes(OPEN_OR_LOST), c.text().slice(-300));
        p.close();
    }
    {
        const disk = memoryDisk();
        const { p, c } = await leave(disk);
        disk.silent = true;
        for (const pick of ['3', '4', '5', '3', '4']) { await p.click(p.buttons(c.body, pick)[0]); await p.wait(400); }
        check('...not either while the learner goes on answering', !c.text().includes(MAY_CLOSE), c.text().slice(-300));
        p.close();
    }
    {
        // Two tabs on one check, each answering a question of its own.
        const disk = memoryDisk();
        const { p, c } = await leave(disk);
        const q = page({ disk, routes: routes() });
        const other = await reopen(q);
        await p.click(p.buttons(c.body, 'Next')[0]);
        await p.click(p.buttons(c.body, '4')[0]);
        await p.wait();
        const said = c.text().includes(MAY_CLOSE);
        await q.click(q.buttons(other.body, 'Previous')[0]);
        await q.click(q.buttons(other.body, '3')[0]);
        await q.wait();
        check('a check open in two tabs: what the one was told is kept is not written over by the other', said && begun(disk).length === 1 && JSON.stringify(begun(disk)[0].answers) === '{"0":"4","1":"3","2":"4","3":"3","4":"4"}', JSON.stringify([said, begun(disk).map(b => b.answers)]));
        q.close();
        p.close();
    }
    {
        // Two tabs on one check. The second one hands it in.
        const disk = memoryDisk();
        const { p, c } = await leave(disk);
        const q = page({ disk, routes: routes() });
        const other = await reopen(q);
        await q.click(q.buttons(other.body, '4')[0]);
        await other.submit();
        check('fixture: a check open in two tabs, handed in from one', FROM_BEFORE.test(c.text()) === false && q.sent(CHECK).length === 1 && begun(disk).length === 0, JSON.stringify([q.sent(CHECK).length, begun(disk).length]));
        await p.click(p.buttons(c.body, 'Next')[0]);
        await p.click(p.buttons(c.body, '3')[0]);
        await p.wait();
        check('...answered further in the other, it is not kept again, and that tab does not say so', begun(disk).length === 0 && c.text().includes(OPEN_OR_LOST) && !c.text().includes(MAY_CLOSE), c.text().slice(-300));
        await p.comeBack(100);
        await c.submit();
        check('...and handed in there too it is still one sitting for the computer', p.sent(CHECK).length === 1 && p.sent(CHECK)[0].body.attemptId === q.sent(CHECK)[0].body.attemptId, JSON.stringify([p.sent(CHECK), q.sent(CHECK)].map(s => s.map(r => r.body.attemptId))));
        q.close();
        p.close();
    }
    for (const [what, draw] of [['does not answer', () => new Promise(() => { })], ['fails', () => json({ error: 'broken' }, 500)]]) {
        const disk = memoryDisk();
        const { p } = await leave(disk);
        p.close();
        const q = page({ disk, routes: routes({ [DRAW]: draw }) });
        const c = await reopen(q);
        check(`opened again while the computer ${what}: the kept check is there all the same`, FROM_BEFORE.test(c.text()) && /4\/5 answered/.test(c.text()), c.text().slice(0, 300));
        q.close();
    }
    {
        // The computer would not take it, and an answer is changed before it is sent again.
        const disk = memoryDisk();
        const { p, c } = await leave(disk);
        p.net.routes[CHECK] = () => json({ error: 'broken' }, 400);
        await p.comeBack(100);
        await p.click(p.buttons(c.body, 'Next')[0]);
        await p.click(p.buttons(c.body, '4')[0]);
        await c.submit();
        check('one the computer will not take stays kept', /were not saved/.test(c.text()) && begun(disk).length === 1 && Object.keys(begun(disk)[0].answers).length === 5, c.text().slice(-300));
        p.net.routes[CHECK] = () => json(PASSED);
        await p.click(p.buttons(c.body, '3')[0]);
        await c.submit();
        const ids = p.sent(CHECK).map(s => s.body.attemptId);
        check('...changed and taken, it is kept no longer, under neither name', new Set(ids).size === 2 && begun(disk).length === 0, JSON.stringify([ids, begun(disk).map(b => b.id)]));
        p.close();
    }
    {
        // No room for the answer that waits either: the begun check is the only copy.
        const disk = memoryDisk();
        const { p, c } = await leave(disk);
        p.deviceSays(PASSED);
        await p.click(p.buttons(c.body, 'Next')[0]);
        await p.click(p.buttons(c.body, '4')[0]);
        await p.wait();
        disk.broken = 'terramentor-answers';
        p.w.Storage.prototype.setItem = () => { throw new p.w.DOMException('full', 'QuotaExceededError'); };
        await p.comeBack(50);
        p.net.routes[CHECK] = () => { throw new TypeError('Failed to fetch'); };
        await c.submit();
        await p.wait();
        check('handed in on a device that has no room for the answer: the begun check stays, the only copy there is', waiting(disk).length === 0 && begun(disk).length === 1, JSON.stringify([waiting(disk).length, begun(disk).length]));
        c.m.done();
        const next = await reopen(p);
        check('...also when the topic is opened again, which shows a new draw', begun(disk).length === 1 && !FROM_BEFORE.test(next.text()), JSON.stringify(begun(disk).length) + next.text().slice(0, 200));
        p.close();
    }
    {
        // The browser puts localStorage on the disk up to a minute late.
        const disk = memoryDisk();
        const { p, c } = await leave(disk);
        p.deviceSays(PASSED);
        await p.click(p.buttons(c.body, 'Next')[0]);
        await p.click(p.buttons(c.body, '4')[0]);
        await p.wait();
        disk.broken = 'terramentor-answers';
        await p.comeBack(50);
        p.net.routes[CHECK] = () => { throw new TypeError('Failed to fetch'); };
        await c.submit();
        await p.wait();
        check('handed in while the disk will not take the answer: the begun check stays as long as only localStorage has it', p.kept().some(a => a.kind === 'check') && begun(disk).length === 1, JSON.stringify([p.kept().map(a => a.kind), begun(disk).length]));
        disk.broken = false;
        p.net.routes[CHECK] = () => json(PASSED);
        p.net.mode = 'gone';
        await p.comeBack(1_500);
        check('...and goes when the computer has it', p.sent(CHECK).length > 1 && begun(disk).length === 0, JSON.stringify([p.sent(CHECK).length, begun(disk).length]));
        p.close();
    }
    {
        // Its row could not be taken away when it was handed in.
        const disk = memoryDisk();
        const { p, c } = await leave(disk);
        await p.click(p.buttons(c.body, 'Next')[0]);
        await p.click(p.buttons(c.body, '4')[0]);
        await p.wait();
        disk.broken = 'terramentor-checks';
        await p.comeBack(100);
        await c.submit();
        await p.wait();
        const left = begun(disk).length;
        disk.broken = false;
        c.m.done();
        p.net.routes[DRAW] = () => json(drawn([5, 6, 7, 8].map(MCQ)));
        const next = await reopen(p);
        check('a check handed in whose row could not be removed is not offered again, and the row goes then', left === 1 && /Question 1 of 4/.test(next.text()) && !FROM_BEFORE.test(next.text()) && begun(disk).length === 0, JSON.stringify([left, begun(disk).length]) + next.text().slice(0, 200));
        p.close();
    }
    {
        // Two of five reported leave too few for a check; one of them is taken back.
        const disk = memoryDisk();
        const { p, c } = await leave(disk);
        const reported = (...items) => p.g.act(async () => { p.g.useItemReports.setState({ byRef: Object.fromEntries(items.map(i => [`q:${MCQ(i).uuid}`, { id: i + 1, ref: `q:${MCQ(i).uuid}`, kind: 'question', nodeId: 3, projectId: 1, reason: 'wrong', note: null, surface: 'mastery_check', createdAt: '2026-01-01T00:00:00.000Z', undoneAt: null }])) }); });
        await reported(0, 1);
        await p.wait();
        const none = begun(disk).length;
        await reported(0);
        await p.wait();
        check('a check that became too short, and is long enough again: it is kept again, and it says so', none === 0 && begun(disk).length === 1 && Object.keys(begun(disk)[0].answers).length === 4 && c.text().includes(MAY_CLOSE), JSON.stringify([none, begun(disk).map(b => b.answers)]) + c.text().slice(-250));
        p.close();
    }
    {
        // Explain on two of five leaves too few for a check, and only a new one helps.
        const disk = memoryDisk();
        const { p, c } = await leave(disk);
        const explain = async (i) => {
            const at = c.body.querySelector('[data-explain-item]');
            await p.g.act(async () => { at.dispatchEvent(new p.w.CustomEvent(p.g.EXPLAIN_HELP_EVENT, { bubbles: true })); });
            return Number(at.getAttribute('data-explain-item')) === i;
        };
        const one = await explain(3);
        await p.wait();
        check('Explain pressed on a question is kept with it', one && JSON.stringify(begun(disk)[0]?.helped) === '[3]', JSON.stringify(begun(disk)[0]?.helped));
        await p.click(p.buttons(c.body, 'Next')[0]);
        const two = await explain(4);
        await p.wait();
        check('...and a check that cannot be made any more is not', two && begun(disk).length === 0, JSON.stringify(begun(disk)).slice(0, 200));
        p.close();
    }
}

finish();
