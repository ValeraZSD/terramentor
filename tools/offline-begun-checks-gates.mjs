#!/usr/bin/env node
/**
 * tools/offline-begun-checks-gates.mjs — a mastery check begun and not handed
 * in when the computer went.
 *
 *   node tools/offline-begun-checks-gates.mjs [--root DIR]
 *
 * Its answers are kept on this device, and opened again it is as it was left;
 * "kept" is said only once they are on the disk; it counts once, whatever two
 * tabs, a page that died or a full disk do. The page is
 * tools/lib/answerPage.mjs, which also says what --root is for.
 */
import {
    finish, check, json, KEPT, MCQ, page, memoryDisk, DRAW, CHECK, drawn, openCheck, ENDCARD
} from './lib/answerPage.mjs';

/** One more than a check needs, so one can be reported. */
const FIVE = [0, 1, 2, 3, 4].map(MCQ);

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
    /** Waited for by what is seen, not for a set time: a busy machine reads its disk late. */
    const until = async (p, seen) => { for (let i = 0; i < 100 && !seen(); i++) await p.wait(50); };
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
        const ways = () => ['Submit mastery check', 'Save for later'].map(l => (button(l) ? (button(l).disabled ? 'grey' : 'on') : 'none')).join();
        await p.click(button('Next'));
        const unanswered = ways();
        await p.click(p.buttons(c.body, '4')[0]);
        await p.wait();
        check('every question answered, the way on is to save the check for later, not a Submit that does nothing', ways() === 'none,on', ways());
        check('...before that a second press on Next closes nothing', unanswered === 'grey,none', unanswered);
        check('...and nothing on it warns', !c.body.querySelector('[data-unchecked-note]'), c.text().slice(-300));
        await p.click(button('Save for later'));
        check('...it closes', shut === 1, shut);
        await p.comeBack(100);
        check('...and it is Submit again once the computer is back', ways() === 'on,none', ways());
        p.close();
    }
    {
        // A course that is kept here: this device marks five of six, and the computer all of them.
        const OPEN = { ...MCQ(8), type: 'short_answer', question: 'Why four?', options: undefined, correct_answer: 'Two and two.' };
        const FILL = { ...MCQ(9), type: 'fill_in', question: 'Two and two is ___.', options: undefined };
        const p = page({ disk: memoryDisk(), routes: routes({ [DRAW]: () => json(drawn([OPEN, { ...OPEN, uuid: 'open-2', question: 'Why not five?' }, ...FIVE.slice(0, 4), FILL])) }) });
        p.deviceSays({ ...PASSED, proven_score: 5, proven_total: 5 });
        shut = 0;
        const c = await openCheck(p, { questions: [], onClose() { shut++; } });
        // Not before: as it starts, the page goes by the courses on its disk.
        p.w.localStorage.setItem('terramentor.courses', JSON.stringify([{ uuid: 'c1', id: 1, tag: 't' }]));
        const box = () => c.body.querySelector('[role="dialog"] textarea, [role="dialog"] input:not([type="radio"])');
        p.typeInto(box(), 'Both are two.');
        await p.click(p.buttons(c.body, 'Next')[0]);
        p.typeInto(box(), 'That is one more.');
        for (let i = 0; i < 4; i++) { await p.click(p.buttons(c.body, 'Next')[0]); await p.click(p.buttons(c.body, '4')[0]); }
        await p.goAway();
        await p.click(p.buttons(c.body, 'Next')[0]);
        p.typeInto(box(), '4');
        await p.wait();
        const both = () => ['Submit mastery check', 'Save for later'].map(l => p.buttons(c.body, l).map(b => (/bg-accent|bg-primary/.test(b.className) ? 'main' : 'plain')).join('+') || 'none').join();
        check('two answers only the computer marks: now or later, and the main button is the one that leaves none out', both() === 'plain,main' && /2 of these answers can only be marked on your computer/.test(c.text()), `${both()} ${c.text().slice(-300)}`);
        await p.g.act(async () => { box().dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
        await p.wait(300);
        check('...Enter in the last answer does not choose', !/Mastery check passed/.test(c.text()) && p.sent(CHECK).length === 0 && shut === 0, c.text().slice(0, 300));
        const explained = async (back) => {
            for (let i = 0; i < back; i++) await p.click(p.buttons(c.body, 'Previous')[0]);
            await p.g.act(async () => { c.body.querySelector('[data-explain-item]').dispatchEvent(new p.w.CustomEvent(p.g.EXPLAIN_HELP_EVENT, { bubbles: true })); });
            for (let i = 0; i < back; i++) await p.click(p.buttons(c.body, 'Next')[0]);
        };
        await explained(5);
        check('...with Explain on one of them the other can still wait, and the two left out now are the two the result names', both() === 'plain,main' && /2 of these answers can only be marked on your computer/.test(c.text()), `${both()} ${c.text().slice(-300)}`);
        await explained(6);
        check('...and with Explain on both waiting adds nothing: it is Submit alone', both() === 'main,none' && !/only be marked on your computer/.test(c.text()), `${both()} ${c.text().slice(-300)}`);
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
        await until(p, () => FROM_BEFORE.test(mine.host.textContent));
        check('the check closed: the end of its topic says from when the answers are, and that of another topic does not', FROM_BEFORE.test(mine.host.textContent) && !FROM_BEFORE.test(other.host.textContent), JSON.stringify([mine, other].map(m => m.host.textContent)));
        const offers = (m) => ['Take the mastery check', 'Continue the mastery check'].map(l => p.buttons(m.host, l).length).join();
        check('...and its button goes on with it, where the other takes a new one', offers(mine) === '0,1' && offers(other) === '1,0', JSON.stringify([mine, other].map(offers)));
        await p.comeBack(100);
        await gate(true);
        const again = await reopen(p);
        await until(p, () => p.buttons(again.body, '4')[0]);
        await p.click(p.buttons(again.body, '4')[0]);
        await again.submit();
        await gate(false);
        await until(p, () => !FROM_BEFORE.test(mine.host.textContent));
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
        check('...as an alert, and with no button to save it for later', c.body.querySelector('[data-unchecked-note]')?.getAttribute('role') === 'alert' && p.buttons(c.body, 'Submit mastery check')[0]?.disabled === true && p.buttons(c.body, 'Save for later').length === 0, c.text().slice(-300));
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
        check('one the computer will not take stays kept', /weren't saved/.test(c.text()) && begun(disk).length === 1 && Object.keys(begun(disk)[0].answers).length === 5, c.text().slice(-300));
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
