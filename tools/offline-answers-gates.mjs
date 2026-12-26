#!/usr/bin/env node
/**
 * tools/offline-answers-gates.mjs — what the screens show and send when a
 * learner answers while the computer cannot be reached.
 *
 *   node tools/offline-answers-gates.mjs [--root DIR]
 *
 * A phone keeps its page after the computer behind it went to sleep. The line
 * under the header (connection-line-gates.mjs) says why every request fails;
 * this suite is about the answers given meanwhile, as the screens show them.
 * How they are kept and sent is waiting-answers-gates.mjs. Rating a card has
 * offline-cards-gates.mjs; how a feed that loads shows rated cards is here.
 *
 * - a feed question answered, or a lesson part marked read, says it is not
 *   saved yet; the answer survives a remount and a reload, and is sent by
 *   itself, once, under one name, when the computer answers (and on the next
 *   start); one the server will not take is said, and never given up in silence;
 * - a drill round is kept and sent later, with one id, and a typed drill
 *   answer is not sent to a checker that is gone; the drill says why itself,
 *   since it covers the header;
 * - a mastery check whose save got no reply keeps that sitting (same attempt
 *   id, answers as sent) until a reply comes;
 * - an update's reload waits while answers are open on a screen;
 * - code questions, the explain-back check and the assistant's Send are
 *   greyed out while the computer is gone; a scoped stream does not say there
 *   is nothing to study.
 *
 * The page is tools/lib/answerPage.mjs, which also says what --root is for.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    finish, ROOT, check, json, gone, diskOf, page, KEPT, MAY_CLOSE_GONE, MAY_CLOSE, KEEP_OPEN, SAVED, LINE,
    UNCHECKED, MCQ, QCARD, LCARD, CONSUME, STATS, feedCard
} from './lib/answerPage.mjs';

/** The page imports these. `run-gates --changed` finds a suite for them only where the suite names them itself. */
export const SOURCES = [
    'src/store.ts', 'src/utils/freshness.ts', 'src/utils/serverReach.ts', 'src/utils/itemReportStore.ts', 'src/utils/scrollWithin.ts',
    'src/offline/answerSender.ts', 'src/components/ui/Popover.tsx',
];

// ---------------------------------------------------------------------------
console.log('--- a feed question answered while the computer is gone ---');
{
    const p = page({ routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    await p.goAway();
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    const first = p.kept()[0];
    check('the answer is kept on this device, with an attempt id', p.kept().length === 1 && !!first?.body?.attemptId && first.body.attemptId === first.id, JSON.stringify(p.kept()));
    check('the card says where the answer is kept, that the page can be closed, and that the computer has to be on', MAY_CLOSE_GONE.test(c.host.textContent), c.host.textContent.slice(0, 200));
    check('...and no toast for it (the line already says why)', p.toasts().length === 0, p.toasts().join(' | '));
    // Away and back: the card is mounted again from nothing.
    c.done();
    const again = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    check('mounted again, the card still shows the answer as not saved yet', KEPT.test(again.host.textContent), again.host.textContent.slice(0, 200));
    const beforeBack = p.storageCopy();
    await p.comeBack();
    const resent = p.sent(CONSUME);
    check('the computer answers again: the answer is sent by itself, once, with that attempt id',
        resent.length === 1 && !!first && resent[0].body?.attemptId === first.id && resent[0].body?.key === QCARD.key && p.kept().length === 0,
        resent.map(r => r.body?.attemptId).join(', ') || 'nothing sent');
    check('...and the card says that it is saved, in place of that it is not', !KEPT.test(again.host.textContent) && SAVED.test(again.host.textContent), again.host.textContent.slice(0, 200));
    p.close();

    // A reload while the computer is gone: a new page with the same storage.
    {
        const r = page({ storage: beforeBack, mode: 'gone' });
        await r.goAway();
        const card = r.mount(r.h(feedCard(r, r.g.M.QuestionCard, QCARD)));
        await r.wait();
        check('after a reload, the card shows the kept answer as not saved yet', KEPT.test(card.host.textContent), card.host.textContent.slice(0, 200));
        r.close();
    }
    // The next start with the computer there sends it, once.
    {
        const r = page({ storage: beforeBack, routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
        await r.wait(300);
        const boot = r.sent(CONSUME);
        check('the next start with the computer there sends the kept answer, with its attempt id',
            boot.length === 1 && !!first && boot[0].body?.attemptId === first.id, boot.map(b => b.body?.attemptId).join(', ') || 'nothing sent');
        const after = r.storageCopy();
        r.close();
        const r2 = page({ storage: after, routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
        await r2.wait(300);
        check('...and the start after that sends nothing again', r2.sent(CONSUME).length === 0, `${r2.sent(CONSUME).length} sent`);
        r2.close();
    }
}
for (const second of ['refused', 'slow']) {
    // Saved after it had waited, and later served again under the same key (a
    // question brought back): what was said of the first answer is not said of
    // the next.
    let says = () => json({ ok: true, stats: STATS }), free;
    const p = page({ routes: { [CONSUME]: () => says() } });
    const card = { ...QCARD, key: 'savedq-7-0', feedItemId: null };
    await p.goAway();
    const first = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, card)));
    await p.wait();
    await p.click(p.buttons(first.host, '4')[0]);
    await p.wait(300);
    await p.comeBack();
    check('fixture: a question answered offline is saved, and the card says so', p.kept().length === 0 && SAVED.test(first.host.textContent), first.host.textContent.slice(-200));
    first.done();
    p.g.act(() => p.g.useStore.setState({ feedDone: {} }));
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, card)));
    await p.wait();
    says = second === 'refused' ? () => json({ error: 'Card not found' }, 404) : () => new Promise((ok) => { free = () => ok(json({ ok: true, stats: STATS })); });
    await p.click(p.buttons(c.host, '3')[0]);
    await p.wait(300);
    if (second === 'refused') check('...served again, and that answer refused: it does not look saved, and can be sent again', p.toasts().includes("Your progress wasn't saved") && !SAVED.test(c.host.textContent) && p.buttons(c.host, 'Continue').length === 1, c.host.textContent.slice(-200));
    else {
        check('...served again, and that answer still on its way: it is not called saved', p.kept().length === 1 && !SAVED.test(c.host.textContent), c.host.textContent.slice(-200));
        await p.wait(2_600);
        check('...it is kept once that takes long, and saved when the word comes', KEPT.test(c.host.textContent) && !SAVED.test(c.host.textContent), c.host.textContent.slice(-200));
        free();
        await p.wait(300);
        check('...and then it says so again', SAVED.test(c.host.textContent) && p.kept().length === 0, c.host.textContent.slice(-200));
    }
    p.close();
}
{
    // Another tab of the app sends what was answered in this one: the last card
    // its topic teaches, so the topic's checkpoint is there to be had.
    const COUNTED = { ...STATS, itemsDoneToday: 7 };
    const p = page({ routes: { [CONSUME]: () => json({ ok: true, stats: STATS }), '/api/feed/header': () => json({ stats: COUNTED }) } });
    p.g.act(() => p.g.useStore.setState({ feedCards: [QCARD], feedHeader: { stats: { ...STATS, itemsDoneToday: 0 } } }));
    await p.goAway();
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    const other = page({ storage: p.storageCopy(), routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    // What that tab writes and removes, as a browser tells this one.
    const told = [];
    const proto = other.w.Storage.prototype, set = proto.setItem, remove = proto.removeItem;
    proto.setItem = function (key, value) { set.call(this, key, value); told.push([key, String(value)]); };
    proto.removeItem = function (key) { remove.call(this, key); told.push([key, null]); };
    await other.wait(400);
    check('fixture: the other tab sends the answer', other.sent(CONSUME).length === 1 && other.kept().length === 0 && told.length > 0, `${other.sent(CONSUME).length} sent`);
    // It is there for this tab too, which has not asked again yet.
    p.net.mode = 'up';
    for (const [key, value] of told) {
        if (value === null) p.w.localStorage.removeItem(key); else p.w.localStorage.setItem(key, value);
        await p.g.act(async () => { p.w.dispatchEvent(new p.w.StorageEvent('storage', { key, newValue: value })); });
    }
    await p.wait(300);
    check('sent by another tab: the card here says that it is saved', SAVED.test(c.host.textContent) && !KEPT.test(c.host.textContent) && p.sent(CONSUME).length === 0, c.host.textContent.slice(-200));
    await p.g.act(async () => { p.w.dispatchEvent(new p.w.Event('online')); });
    await p.wait(300);
    check('...its topic hears of it here as well, and the topic\'s next card is asked for', p.g.useStore.getState().feedSavedByNode[QCARD.nodeId] === 1 && p.sent('/api/feed', 'GET').length === 1,
        `${p.g.useStore.getState().feedSavedByNode[QCARD.nodeId]} told, ${p.sent('/api/feed', 'GET').length} asked`);
    check('...and what was done today is counted here too', p.g.useStore.getState().feedHeader.stats.itemsDoneToday === 7, JSON.stringify(p.g.useStore.getState().feedHeader.stats));
    other.close();
    p.close();
}
{
    // The app is locked while an answer waits, and unlocked on the same page.
    let locked = true;
    const p = page({ routes: { [CONSUME]: () => (locked ? json({ error: 'Sign in', authRequired: true }, 401) : json({ ok: true, stats: STATS })), '/api/auth/login': () => { locked = false; return json({ ok: true }); } } });
    p.g.act(() => p.g.useStore.setState({ authEnabled: true }));
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    const before = p.sent(CONSUME).length;
    p.g.act(() => p.g.useStore.setState({ authenticated: false }));
    check('fixture: an answer met by the lock waits', before > 0 && p.kept().length === 1, `${before} sent, ${p.kept().length} kept`);
    await p.g.act(async () => { await p.g.useStore.getState().login('open'); });
    await p.wait(300);
    check('unlocked: it is sent at once, not at the end of its pause', p.sent(CONSUME).length === before + 1 && p.kept().length === 0 && SAVED.test(c.host.textContent), `${p.sent(CONSUME).length - before} sent, ${p.kept().length} kept`);
    p.close();
}
{
    // Control: the server is there and refuses the save. It says so, and the
    // card opens again to be sent again; nothing is kept.
    const p = page({ routes: { [CONSUME]: () => json({ error: 'Card not found' }, 404) } });
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    check('control: a save the server refuses toasts, offers Continue, and says nothing about later',
        p.toasts().includes("Your progress wasn't saved") && p.buttons(c.host, 'Continue').length === 1 && !KEPT.test(c.host.textContent) && p.kept().length === 0,
        `${p.toasts().join(' | ')} :: ${c.host.textContent.slice(0, 160)}`);
    p.close();
}
{
    // The server is there and cannot write just now: that is not a refusal.
    const p = page({ routes: { [CONSUME]: () => json({ error: 'database is locked' }, 500) } });
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    check('a save the server could not write just now is kept, and the card says so, with no toast',
        p.kept().length === 1 && KEPT.test(c.host.textContent) && p.toasts().length === 0, `${p.kept().length} kept; ${p.toasts().join(' | ')}`);
    check('...and that the page can be closed, not that the computer cannot be reached, which it can', MAY_CLOSE.test(c.host.textContent) && !LINE.test(c.host.textContent), c.host.textContent.slice(0, 200));
    p.net.routes[CONSUME] = () => json({ ok: true, stats: STATS });
    await p.comeBack();
    const names = new Set(p.sent(CONSUME).map(r => r.name));
    check('...and goes later under the same name', p.sent(CONSUME).length >= 2 && names.size === 1 && p.kept().length === 0 && !KEPT.test(c.host.textContent),
        `${p.sent(CONSUME).length} sent, ${names.size} names, ${p.kept().length} kept`);
    p.close();
}

{
    // A browser that stores nothing for this app: the answer lives in the page.
    const p = page({ routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    p.w.Storage.prototype.setItem = () => { throw new p.w.DOMException('no room', 'QuotaExceededError'); };
    await p.goAway();
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    const before = p.g.canReloadNow();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    check('a device that cannot store the answer: the card asks to keep the page open, and promises nothing else',
        p.kept().length === 0 && KEEP_OPEN.test(c.host.textContent) && !KEPT.test(c.host.textContent), c.host.textContent.slice(0, 200));
    check('...and one toast says why', p.toasts().length === 1 && /couldn't store your answer.*keep this page open/i.test(p.toasts()[0]), p.toasts().join(' | '));
    const held = !p.g.canReloadNow();
    await p.comeBack();
    check('...the page still open, it is sent once and the card says nothing more', p.sent(CONSUME).length === 1 && !KEPT.test(c.host.textContent), `${p.sent(CONSUME).length} sent`);
    check('...and the app does not reload itself onto a new build in between', before && held && p.g.canReloadNow(), `${before}, held ${held}, after ${p.g.canReloadNow()}`);
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- a lesson part marked read while the computer is gone ---');
{
    const p = page({ routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    await p.goAway();
    const c = p.mount(p.h(feedCard(p, p.g.M.LessonCard, LCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, 'Got it, continue')[0]);
    await p.wait(300);
    const first = p.kept()[0];
    check('"Got it" keeps the read on this device', p.kept().length === 1 && !!first?.body?.attemptId, JSON.stringify(p.kept()));
    check('the part says it is not saved yet', KEPT.test(c.host.textContent), c.host.textContent.slice(-200));
    check('...with no toast', p.toasts().length === 0, p.toasts().join(' | '));
    await p.comeBack();
    const resent = p.sent(CONSUME);
    check('the computer answers again: the read is sent by itself, once, with that attempt id',
        resent.length === 1 && !!first && resent[0].body?.attemptId === first.id, resent.map(r => r.body?.attemptId).join(', ') || 'nothing sent');
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- sending what was kept, by this build or the one before ---');
// Where the build before kept them, all in one list: they go like the others.
const KEPT_KEY = 'terramentor.keptAnswers';
const keptFeed = (id, key) => ({ kind: 'feed', id, key, payload: { key, kind: 'question', feedItemId: 21, nodeId: 5, result: { correct: true }, attemptId: id } });
{
    // The first kept answer fails on the server (its topic deleted on the
    // computer meanwhile, say); the one behind it still goes.
    const storage = { [KEPT_KEY]: JSON.stringify([keptFeed('stuck1', 'question:21'), keptFeed('fine1', 'question:22')]) };
    const p = page({ storage, routes: { [CONSUME]: (_, body) => (body?.key === 'question:21' ? json({ error: 'FOREIGN KEY constraint failed' }, 500) : json({ ok: true, stats: STATS })) } });
    await p.wait(300);
    const left = p.kept();
    check('an answer the server fails to write does not hold up the ones kept after it',
        p.sent(CONSUME).some(r => r.body?.attemptId === 'fine1') && left.length === 1 && left[0].id === 'stuck1',
        `sent ${p.sent(CONSUME).map(r => r.body?.attemptId).join(',')}; left ${left.map(a => a.id).join(',')}`);
    check('...and no toast yet: it is tried again later', p.toasts().length === 0, p.toasts().join(' | '));
    // Said in few letters, as in some languages: how long it stays does not go by its length.
    const STUCK = "Your computer can't save your answers right now. They are kept on this device and sent once it can save them and this page is open.";
    p.g.i18n.addResource('en', 'translation', STUCK, "Kept on this device for now. Can't be saved yet.");
    const timers = [], realTimeout = p.w.setTimeout.bind(p.w);
    p.w.setTimeout = (fn, ms, ...rest) => { timers.push(ms); return realTimeout(fn, ms, ...rest); };
    for (let i = 0; i < 7; i++) await p.comeBack(60);
    p.w.setTimeout = realTimeout;
    const tries = p.sent(CONSUME).filter(r => r.body?.attemptId === 'stuck1').length;
    check('...and is never given up: eight failed sends later it is still kept', tries >= 8 && p.kept().length === 1,
        `${tries} tries, ${p.kept().length} left`);
    check('...by then one toast has said that some answers cannot be saved now, and are kept', p.toasts().length === 1 && /kept on this device for now.*can't be saved yet/i.test(p.toasts()[0]), p.toasts().join(' | '));
    check('...and stays as long as an error does, eight seconds', timers.includes(8_000), [...new Set(timers)].join(', '));
    p.net.routes[CONSUME] = () => json({ ok: true, stats: STATS });
    await p.comeBack(100);
    check('...until the server can write it', p.kept().length === 0, `${p.kept().length} left`);
    p.close();
}
{
    const storage = { [KEPT_KEY]: JSON.stringify([keptFeed('gone1', 'question:23')]) };
    const p = page({ storage, routes: { [CONSUME]: () => json({ error: 'Card not found' }, 404) } });
    await p.wait(300);
    check('a kept answer the server refuses (its card is gone) is said, and stays here with the reason',
        p.toasts().includes("Your progress wasn't saved") && p.kept().length === 1 && p.kept()[0].refused === 'Card not found',
        `${JSON.stringify(p.kept().map(a => a.refused))}; ${p.toasts().join(' | ')}`);
    for (let i = 0; i < 4; i++) await p.comeBack(60);
    check('...it is not sent again on every occasion, nor said twice', p.sent(CONSUME).length === 1 && p.toasts().length === 1,
        `${p.sent(CONSUME).length} sent; ${p.toasts().join(' | ')}`);
    const later = p.storageCopy();
    p.close();
    // Its card may have come back out of the bin: each start asks once.
    const r = page({ storage: later, routes: { [CONSUME]: () => json({ error: 'Card not found' }, 404) } });
    await r.wait(300);
    for (let i = 0; i < 2; i++) await r.comeBack(60);
    check('...the next start asks once more, and says nothing when the reply is the same', r.sent(CONSUME).length === 1 && r.toasts().length === 0 && r.kept().length === 1,
        `${r.sent(CONSUME).length} sent; ${r.toasts().join(' | ')}; ${r.kept().length} kept`);
    r.close();
    const back = page({ storage: later, routes: { [CONSUME]: () => json({ ok: true, stats: STATS }) } });
    await back.wait(300);
    check('...and one the server takes by then is saved', back.sent(CONSUME).length === 1 && back.kept().length === 0, `${back.sent(CONSUME).length} sent, ${back.kept().length} kept`);
    back.close();
}
{
    // The app is locked (it asks for its password first): every send gets a
    // 401 until the learner unlocks it, however many starts that takes.
    const storage = { [KEPT_KEY]: JSON.stringify([keptFeed('locked1', 'question:24')]) };
    const p = page({ storage, routes: { [CONSUME]: () => json({ error: 'Sign in first', authRequired: true }, 401) } });
    await p.wait(300);
    for (let i = 0; i < 6; i++) await p.comeBack(60);
    const left = p.kept();
    check('a locked app is no refusal: after seven sends the answer is still kept, with no toast',
        p.sent(CONSUME).length >= 7 && left.length === 1 && left[0].refused === undefined && p.toasts().length === 0,
        `${p.sent(CONSUME).length} sent; left ${JSON.stringify(left.map(a => [a.id, a.refused]))}; ${p.toasts().join(' | ')}`);
    p.close();
}
{
    // A kept entry whose card text was damaged in storage (or written by a
    // build that stored it differently) still sends, and the card still draws.
    const bad = { ...keptFeed('odd1', QCARD.key), shown: { correct: true, answer: { text: 'Paris' } } };
    const p = page({ storage: { [KEPT_KEY]: JSON.stringify([bad]) }, mode: 'gone' });
    await p.goAway();
    let drew = true;
    try {
        const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
        await p.wait();
        drew = KEPT.test(c.host.textContent);
    } catch { drew = false; }
    check('a kept answer with a damaged "shown" still draws its card as not saved yet', drew);
    p.close();
}
{
    // A question card's key names a place in its bank; a report on the
    // computer can put another question there.
    const kept = { ...keptFeed('moved1', QCARD.key), payload: { ...keptFeed('moved1', QCARD.key).payload, uuid: MCQ(0).uuid } };
    const p = page({ storage: { [KEPT_KEY]: JSON.stringify([kept]) }, mode: 'gone' });
    await p.goAway();
    const other = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, { ...QCARD, question: MCQ(1) })));
    await p.wait();
    check('a kept answer is not shown on another question that took its card\'s place', !KEPT.test(other.host.textContent) && !p.buttons(other.host, '4')[0]?.disabled,
        other.host.textContent.slice(0, 200));
    other.done();
    const same = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    check('control: on its own question it is', KEPT.test(same.host.textContent), same.host.textContent.slice(0, 200));
    p.close();
}
{
    // The send of an answer, one kept from before or one given now, and a feed
    // load run at once. The stream was composed before the send landed, so it
    // serves the card again.
    const race = async (status, now = false) => {
        let answerSend, answerFeed;
        const routes = {
            [CONSUME]: () => new Promise(r => { answerSend = () => r(status === 200 ? json({ ok: true, stats: STATS }) : json({ error: 'Card not found' }, status)); }),
            '/api/feed': () => new Promise(r => { answerFeed = () => r(json({ date: '2026-12-02', header: { stats: STATS }, items: [QCARD], exhausted: true })); }),
        };
        const p = page({ storage: now ? {} : { [KEPT_KEY]: JSON.stringify([keptFeed('race1', QCARD.key)]) }, routes });
        await p.wait(50);
        let loading;
        if (now) await p.g.act(async () => { void p.g.useStore.getState().consumeFeedCard(QCARD.key, keptFeed('race2', QCARD.key).payload); });
        await p.g.act(async () => { loading = p.g.useStore.getState().loadFeed(); });
        await p.wait(30);
        await p.g.act(async () => { answerSend?.(); });
        await p.wait(30);
        await p.g.act(async () => { answerFeed?.(); await loading; });
        await p.wait(30);
        const done = !!p.g.useStore.getState().feedDone[QCARD.key];
        const fired = !!answerSend && !!answerFeed;
        p.close();
        return { done, fired };
    };
    const refused = await race(404);
    check('a kept answer refused while the feed loads leaves its card open, not done',
        refused.fired && !refused.done, JSON.stringify(refused));
    const gone = await race(404, true);
    check('...and so does one given now, which is not kept after its refusal', gone.fired && !gone.done, JSON.stringify(gone));
    const saved = await race(200);
    check('control: one saved while the feed loads is done on the stream composed before it landed',
        saved.fired && saved.done, JSON.stringify(saved));
}
{
    // What is on the disk when the page opens, and the stream that serves its card.
    const waits = { id: 'disk1', seq: 1, kind: 'feed', method: 'POST', path: '/feed/consume', body: { ...keptFeed('disk1', QCARD.key).payload }, subject: `feed:${QCARD.key}`, shown: { correct: true, answer: '4' } };
    const routes = { '/api/feed': () => json({ date: '2026-12-02', header: { stats: STATS }, items: [QCARD], exhausted: true }), [CONSUME]: () => json({ error: 'busy' }, 500) };
    const load = async (disk) => {
        const p = page({ disk, routes });
        await p.g.act(async () => { await p.g.useStore.getState().loadFeed(); });
        const done = !!p.g.useStore.getState().feedDone[QCARD.key];
        p.close();
        return done;
    };
    check('an answer that is on the disk alone: a feed loaded before the disk was read shows its card done', await load(diskOf([waits], 300)));
    check('...and one the computer has refused leaves its card open after a reload', !await load(diskOf([{ ...waits, refused: 'Card not found', refusedAt: Date.now() }], 0)));
    check('control: with nothing on the disk the card is open', !await load(diskOf([], 300)));
}
{
    // Refused, then given once more on the same card, and kept this time.
    const p = page({ routes: { '/api/feed': () => json({ date: '2026-12-02', header: { stats: STATS }, items: [QCARD], exhausted: true }), [CONSUME]: () => json({ error: 'Card not found' }, 404) } });
    const give = () => p.g.act(async () => { await p.g.useStore.getState().consumeFeedCard(QCARD.key, keptFeed('twice1', QCARD.key).payload); });
    await give();
    check('refused while the learner is there: nothing is kept', p.kept().length === 0 && !p.g.useStore.getState().feedDone[QCARD.key]);
    p.net.routes[CONSUME] = () => json({ error: 'busy' }, 500);
    await give();
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed(); });
    check('...given again under the same name and kept: a stream loaded since shows the card done', p.kept().length === 1 && !!p.g.useStore.getState().feedDone[QCARD.key], `${p.kept().length} kept`);
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- a feed composed before the answers that wait here ---');
{
    // The computer answers, and cannot write just now: what was given stays here
    // while the stream comes in as it was without it.
    const busy = () => json({ error: 'database is locked' }, 500);
    const HOUR = 3600e3;
    const iso = (t) => new Date(t).toISOString();
    const flash = (id) => ({ key: `flashcard:${id}`, kind: 'flashcard', isNew: false, card: { id, front: 'f', back: 'b', project_id: 1, node_id: 5, state: 2, review_count: 2, stability: 3, next_review: iso(Date.now() - 48 * HOUR), last_reviewed: iso(Date.now() - 96 * HOUR) } });
    const rated = (id, seq, next) => ({ id: `rating${id}`, seq, kind: 'rating', method: 'PUT', path: `/ai/flashcards/${id}`, subject: `card:${id}`, at: Date.now() - HOUR, body: { rating: 3 },
        shown: { state: 2, stability: 9, review_count: 3, last_reviewed: iso(Date.now() - HOUR), next_review: next } });
    const later = iso(Date.now() + 72 * HOUR), sooner = iso(Date.now() - 50 * 60e3);
    const waiting = [
        { id: 'asked1', seq: 1, kind: 'pre-questions', method: 'POST', path: '/feed/nodes/5/pre-questions', subject: 'pre-questions:5', body: { outcome: 'answered', items: [] } },
        rated(31, 2, later), rated(32, 3, sooner),
    ];
    const preQuestions = [{ question: MCQ(0), ref: null }];
    const items = [{ ...LCARD, preQuestions }, { ...LCARD, key: 'lesson:13', feedItemId: 13, nodeId: 6, preQuestions }, flash(31), flash(32), flash(33)];
    const p = page({
        storage: Object.fromEntries(waiting.map(a => [`terramentor.answer.${a.id}`, JSON.stringify(a)])),
        routes: {
            '/api/feed/nodes/5/pre-questions': busy, '/api/ai/flashcards/31': busy, '/api/ai/flashcards/32': busy,
            '/api/feed': () => json({ date: '2026-12-02', header: { stats: STATS }, items, exhausted: true }),
        },
    });
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed(); });
    await p.wait(30);
    const { feedCards, feedDone } = p.g.useStore.getState();
    const of = (key) => feedCards.find(c => c.key === key);
    check('fixture: the answers wait and the whole stream is in', p.kept().length === 3 && feedCards.length === items.length, `${p.kept().length} kept, ${feedCards.length} cards`);
    check('opening questions answered here are not asked again', of('lesson:12') && !of('lesson:12').preQuestions, JSON.stringify(of('lesson:12')?.preQuestions));
    check('control: another topic still asks its own', of('lesson:13')?.preQuestions?.length === 1, JSON.stringify(of('lesson:13')?.preQuestions));
    check('a card rated here onto a later day is done, with the date of its rating', feedDone['flashcard:31'] && of('flashcard:31')?.card.next_review === later && of('flashcard:31').card.review_count === 3,
        `${!!feedDone['flashcard:31']} ${of('flashcard:31')?.card.next_review}`);
    check('a card rated here that is due again is asked again, from where its rating left it', !feedDone['flashcard:32'] && of('flashcard:32')?.card.next_review === sooner && of('flashcard:32').card.stability === 9,
        `${!!feedDone['flashcard:32']} ${of('flashcard:32')?.card.next_review}`);
    check('control: a card not rated here is as the computer sent it', !feedDone['flashcard:33'] && of('flashcard:33')?.card.review_count === 2, JSON.stringify(of('flashcard:33')?.card));
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- drills ---');
const SPEC = { key: 'drill-a', nodeId: 5, title: 'Doppler', modes: ['type'], items: [{ prompt: 'Wavelength gets longer', answer: 'Receding' }, { prompt: 'Siren pitch rises', answer: 'Approaching' }] };
const DRILL = '/api/nodes/5/mastery/drill';
/** Plays a whole round, each item answered right (the round deals them shuffled). */
async function playRound(p, host) {
    await p.click([...host.querySelectorAll('button')].find(b => b.textContent.includes('Start drill')));
    await p.wait();
    for (let i = 0; i < SPEC.items.length; i++) {
        const input = host.querySelector('input');
        if (!input) break;
        const item = SPEC.items.find(it => host.textContent.includes(it.prompt));
        p.typeInto(input, item?.answer ?? '');
        await p.click(p.buttons(host, 'Check')[0]);
        await p.wait(150);
        const next = p.buttons(host, 'Next')[0] ?? p.buttons(host, 'See results')[0];
        if (next) await p.click(next);
        await p.wait(1600);
    }
}
{
    const p = page({ routes: { [DRILL]: () => json({ mastery_score: 0.6 }) } });
    const m = p.mount(p.h(p.g.M.DrillModal, { spec: SPEC, onClose() { } }));
    await p.wait();
    await p.goAway();
    const dialog = p.w.document.querySelector('[role="dialog"]');
    check('computer gone: the drill says why itself (it covers the header)', LINE.test(dialog?.textContent ?? ''), dialog?.textContent.slice(0, 200));
    await playRound(p, m.host);
    const first = p.kept()[0];
    check('the finished round is kept on this device', p.kept().length === 1 && first?.kind === 'drill', `${JSON.stringify(p.kept())} :: ${m.host.textContent.slice(0, 200)}`);
    /** How often the topic's cards were told that an answer of it is saved, and so read their numbers again. */
    const told = () => p.g.useStore.getState().feedSavedByNode[SPEC.nodeId] ?? 0;
    check('...and no card of the topic is told that it is saved', told() === 0, `${told()}`);
    await p.comeBack();
    const resent = p.sent(DRILL);
    check('...and sent once the computer answers',
        resent.length === 1 && resent[0].body?.score === 2 && resent[0].body?.total === 2, resent.map(r => JSON.stringify(r.body)).join(' | ') || 'nothing sent');
    check('...with the round\'s own id, so it is written once',
        !!first?.body?.attemptId && resent[0]?.body?.attemptId === first.body.attemptId && resent[0]?.name === first.id, `${first?.body?.attemptId} vs ${resent[0]?.body?.attemptId}`);
    check('...and the topic\'s cards are told, once', told() === 1, `${told()}`);
    p.close();
}
{
    const p = page();
    const m = p.mount(p.h(p.g.M.DrillModal, { spec: SPEC, onClose() { } }));
    await p.wait();
    await p.goAway();
    await p.click([...m.host.querySelectorAll('button')].find(b => b.textContent.includes('Start drill')));
    await p.wait();
    const input = m.host.querySelector('input');
    if (input) p.typeInto(input, 'it moves away');
    await p.click(p.buttons(m.host, 'Check')[0]);
    await p.wait(200);
    check('computer known gone: a typed drill answer is not sent to the checker', !!input && p.sent('/api/ai/check-answer').length === 0,
        p.net.log.map(r => r.path).join(' '));
    check('...it says it cannot be checked and keeps the answer', UNCHECKED.test(m.host.textContent) && m.host.querySelector('input')?.value === 'it moves away',
        m.host.textContent.slice(0, 200));
    await p.comeBack();
    check('...and the note goes when the computer answers again', !UNCHECKED.test(m.host.textContent), m.host.textContent.slice(0, 200));
    p.close();
}

{
    // One lost request while the computer is there (a blip): the round is not
    // dropped, it goes again at once, with its id.
    let calls = 0;
    const p = page({ routes: { [DRILL]: () => { calls++; if (calls === 1) gone(); return json({ mastery_score: 0.6 }); } } });
    const m = p.mount(p.h(p.g.M.DrillModal, { spec: SPEC, onClose() { } }));
    await p.wait();
    await playRound(p, m.host);
    await p.wait(300);
    const posts = p.sent(DRILL);
    check('a round whose save was lost in a blip is sent again at once, with the same id',
        posts.length === 2 && !!posts[0].body?.attemptId && posts[1].body?.attemptId === posts[0].body.attemptId && p.kept().length === 0,
        `${posts.map(r => r.body?.attemptId).join(' vs ')}; ${p.kept().length} kept`);
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- each kind of answer says which topic its number stood for ---');
{
    // Only the reply that brought the stream says it (`topics`): a number alone
    // can stand for another topic once an older copy of the library is put back.
    const asking = { ...LCARD, preQuestions: [{ feedItemId: 21, question: MCQ(1) }] };
    const p = page({ routes: { '/api/feed': () => json({ date: '2026-12-02', header: { stats: STATS }, items: [QCARD, asking], exhausted: true, topics: { [SPEC.nodeId]: 'topic-5' } }) } });
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed(); });
    await p.wait(30);
    await p.goAway();
    const question = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(question.host, '4')[0]);
    await p.wait(300);
    const part = p.mount(p.h(feedCard(p, p.g.M.LessonCard, asking)));
    await p.wait();
    await p.click(p.buttons(part.host, 'Skip to the part')[0]);
    await p.wait(300);
    const drill = p.mount(p.h(p.g.M.DrillModal, { spec: SPEC, onClose() { } }));
    await p.wait();
    await playRound(p, drill.host);
    const named = (kind) => p.kept().filter(a => a.kind === kind).map(a => a.node);
    for (const [kind, what] of [['feed', 'a question of the stream'], ['pre-questions', 'the opening questions of a part'], ['drill', 'a drill round']])
        check(`${what}: kept with the topic's own name`, JSON.stringify(named(kind)) === '[[5,"topic-5"]]', `${JSON.stringify(named(kind))} of ${p.kept().map(a => a.kind).join(' ')}`);
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- the mastery check: a save with no reply keeps its sitting ---');
{
    const questions = [0, 1, 2, 3].map(MCQ);
    const p = page({ routes: {
        '/api/nodes/3/mastery-check/draw': () => json({ size: 4, bankSize: 4, unverified: 0, minQuestions: 4, status: 'in_progress', questions }),
        '/api/projects/1/mastery/mastery-check': () => json({ passed: true, pass_threshold: 0.8, completed: true }),
    } });
    const m = p.mount(p.h(p.g.M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { }, onPassed() { } }));
    await p.wait(300);
    const body = p.w.document.body;
    for (let i = 0; i < 4; i++) {
        await p.click(p.buttons(body, '4')[0]);
        if (i < 3) await p.click(p.buttons(body, 'Next')[0]);
    }
    p.net.mode = 'gone';
    await p.click(p.buttons(body, 'Submit mastery check')[0]);
    await p.wait(300);
    const first = p.sent('/api/projects/1/mastery/mastery-check')[0];
    check('fixture: the sitting was sent and got no reply', !!first?.body?.attemptId && /weren'?t saved|can'?t be checked/.test(body.textContent), `id=${first?.body?.attemptId} :: ${body.textContent.slice(-300)}`);
    // The learner tries to change the last answer before the computer is back.
    const options = ['3', '4', '5', '6'].map(o => p.buttons(body, o)[0]).filter(Boolean);
    check('while no reply has come, the answers sent are locked', options.length === 4 && options.every(b => b.disabled), options.map(b => b.disabled).join(','));
    await p.click(p.buttons(body, '3')[0]);
    await p.comeBack();
    await p.click(p.buttons(body, 'Submit mastery check')[0]);
    await p.wait(300);
    const second = p.sent('/api/projects/1/mastery/mastery-check')[1];
    check('sent again, it is the same sitting: same attempt id, same score',
        !!second && second.body?.attemptId === first?.body?.attemptId && second.body?.score === first?.body?.score,
        `${first?.body?.attemptId} ${first?.body?.score} vs ${second?.body?.attemptId} ${second?.body?.score}`);
    check('...and the answers on screen are the ones sent (not editable until a reply)',
        second?.body?.review?.[3]?.answer === '4', JSON.stringify(second?.body?.review?.[3]?.answer));
    m.done();
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- an update reload waits for open answers ---');
{
    const questions = [0, 1, 2, 3].map(MCQ);
    const p = page({ routes: { '/api/nodes/3/mastery-check/draw': () => json({ size: 4, bankSize: 4, unverified: 0, minQuestions: 4, status: 'in_progress', questions }) } });
    check('control: nothing open, a reload may go', p.g.canReloadNow());
    const m = p.mount(p.h(p.g.M.MasteryGateModal, { isOpen: true, nodeId: 3, nodeTitle: 'Word order', projectId: 1, onClose() { }, onPassed() { } }));
    await p.wait(300);
    await p.click(p.buttons(p.w.document.body, '4')[0]);
    p.w.document.activeElement?.blur?.();
    check('a mastery check with an answer given holds the reload', !p.g.canReloadNow());
    m.done();
    check('...and lets it go once closed', p.g.canReloadNow());

    const open = { type: 'short_answer', question: 'Translate: "the bicycle"', correct_answer: 'de fiets', explanation: '' };
    // As a feed card holds it: the verdict comes back down as `graded`.
    const Held = () => {
        const [graded, setGraded] = p.g.React.useState(null);
        return p.h(p.g.M.InlineQuestion, { question: open, nodeId: 5, graded, onGraded: setGraded });
    };
    const q = p.mount(p.h(Held));
    await p.wait();
    const box = q.host.querySelector('textarea, input');
    if (box) p.typeInto(box, 'de fiets');
    box?.blur?.();
    check('a feed question with a typed, unchecked answer holds the reload', !!box && !p.g.canReloadNow());
    p.net.routes['/api/ai/check-answer'] = () => json({ correct: true, graded: true, explanation: '' });
    await p.click(p.buttons(q.host, 'Check answer')[0]);
    await p.wait(300);
    check('...and lets it go once the answer is checked', p.sent('/api/ai/check-answer').length === 1 && p.g.canReloadNow(),
        `${p.sent('/api/ai/check-answer').length} checks; ${q.host.textContent.slice(0, 160)}`);
    q.done();

    const MOCK = {
        sitting: { id: 77, paperId: 4, question: null, status: 'in_progress', timeAllowed: 0, elapsed: 0, running: true, timeUp: false, startedAt: '2026-12-02T10:00:00Z', finishedAt: null },
        paper: { id: 4, projectId: 1, source: 'course', title: 'Dutch mock', questions: 1, passRight: null, lookBack: false },
        exam: null,
        course: { questions: [{ partId: 501, nodeId: 5, n: 1, ref: null, question: open, answer: null, later: false }], answered: 0, left: 1, later: 0 },
        result: null,
    };
    p.net.mode = 'gone';
    const mock = p.mount(p.h(p.g.M.CourseMockScreen, { detail: MOCK, onChange() { }, onLeave() { } }));
    await p.wait();
    const mbox = mock.host.querySelector('textarea, input[type="text"]');
    if (mbox) p.typeInto(mbox, 'de fiets');
    await p.wait(1500);
    mbox?.blur?.();
    check('a mock with an answer not yet saved holds the reload', !!mbox && !p.g.canReloadNow(), mbox ? '' : mock.host.textContent.slice(0, 200));
    const stored = p.storageCopy();
    p.close();

    // A reload of the same mock (the computer still gone, then back): the answer is there and goes.
    const r = page({ storage: stored, mode: 'gone' });
    const again = r.mount(r.h(r.g.M.CourseMockScreen, { detail: MOCK, onChange() { }, onLeave() { } }));
    await r.wait();
    const rbox = again.host.querySelector('textarea, input[type="text"]');
    check('reopened, the mock shows the answer that was not saved', rbox?.value === 'de fiets', JSON.stringify(rbox?.value));
    r.net.routes['/api/mock-exams/77/answer'] = () => json({ answered: 1, left: 0, later: 0 });
    await r.comeBack(800);
    const saves = r.net.log.filter(x => x.method !== 'GET' && /\/77\//.test(x.path) && x.body?.answer === 'de fiets');
    check('...and sends it once the computer answers', saves.length >= 1, r.net.log.map(x => `${x.method} ${x.path}`).join(' '));
    check('...after which the reload may go, and nothing of it is left stored',
        r.g.canReloadNow() && !Object.keys(r.storageCopy()).some(k => /mockUnsent/.test(k) && r.w.localStorage.getItem(k) !== '{}' && r.w.localStorage.getItem(k) !== '[]'),
        JSON.stringify(r.storageCopy()));
    r.close();
}

// ---------------------------------------------------------------------------
console.log('--- greyed out while the computer is gone ---');
{
    const p = page();
    p.g.useStore.setState({ codeRunner: true });
    const code = { type: 'code', language: 'javascript', question: 'Write add(a, b).', correct_answer: 'function add(a, b) { return a + b; }',
        tests: [{ call: 'add(1, 2)' }, { call: 'add(2, 3)' }, { call: 'add(0, 0)' }] };
    const q = p.mount(p.h(p.g.M.InlineQuestion, { question: code, nodeId: 5, graded: null, onGraded() { } }));
    await p.wait();
    await p.goAway();
    check('a code question the runner grades is greyed out too (the runner page comes from the computer)',
        UNCHECKED.test(q.host.textContent) && !!p.buttons(q.host, 'Check answer')[0]?.disabled, q.host.textContent.slice(0, 200));
    q.done();

    const e = p.mount(p.h(p.g.M.ExplainBack, { feedItemId: 12 }));
    await p.wait();
    const ta = e.host.querySelector('textarea');
    if (ta) p.typeInto(ta, 'The verb moves to second place.');
    const btn = p.buttons(e.host, 'Check my explanation')[0];
    check('the explain-back check is greyed out, the reason beside it', !!btn?.disabled && UNCHECKED.test(e.host.textContent), `disabled=${btn?.disabled}; ${e.host.textContent.slice(0, 200)}`);
    p.close();
}
{
    const p = page();
    p.g.useStore.setState({ feedCards: [], feedLoading: false, feedHeader: { stats: STATS }, feedScope: { kind: 'project', id: 1 }, projects: [{ id: 1, name: 'Dutch', color: '#3b82f6', kind: 'curriculum', status: 'active' }], currentProjectId: 1 });
    await p.goAway();
    const f = p.mount(p.h(p.g.M.FeedView, { studyProjectId: 1 }));
    await p.wait();
    check('a course stream emptied by the lost computer does not say there is nothing to study, only that it loads later',
        !/Nothing to study/.test(f.host.textContent) && /Waiting for your feed/.test(f.host.textContent)
        && /loads by itself once your computer/.test(f.host.textContent), f.host.textContent.slice(0, 200));
    f.done();
    p.close();
}
{
    // The server refused the course stream: no cards, and the store toasts
    // nothing with none on screen, so the page must say it.
    const p = page({ routes: { '/api/feed': () => json({ error: 'The library is being restored' }, 500) } });
    p.g.useStore.setState({ feedCards: [], feedLoading: false, feedHeader: { stats: STATS }, feedScope: { kind: 'project', id: 1 }, projects: [{ id: 1, name: 'Dutch', color: '#3b82f6', kind: 'curriculum', status: 'active' }], currentProjectId: 1 });
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed({ kind: 'project', id: 1 }); });
    const f = p.mount(p.h(p.g.M.FeedView, { studyProjectId: 1 }));
    await p.wait();
    check('a course stream the server refused says it could not load, with the reason, not "Nothing to study"',
        !/Nothing to study/.test(f.host.textContent) && /Couldn't load your feed/.test(f.host.textContent)
        && /The library is being restored/.test(f.host.textContent), f.host.textContent.slice(0, 200));
    f.done();
    p.close();
}
{
    const header = { date: '2026-12-02', stats: STATS, catchUp: { active: false, overdueLeaves: 0, projects: [] }, deadline: null };
    const p = page({ routes: { '/api/feed': () => json({ date: '2026-12-02', header, items: [], exhausted: true, projectId: 1 }) } });
    p.g.useStore.setState({ feedCards: [], feedLoading: false, feedHeader: { stats: STATS }, feedScope: { kind: 'project', id: 1 }, projects: [{ id: 1, name: 'Dutch', color: '#3b82f6', kind: 'curriculum', status: 'active' }], currentProjectId: 1 });
    const f = p.mount(p.h(p.g.M.FeedView, { studyProjectId: 1 }));
    await p.wait();
    check('control: with the computer there, an empty course stream says so', /Nothing to study/.test(f.host.textContent), f.host.textContent.slice(0, 200));
    f.done();
    p.close();
}

{
    // The assistant: the computer answers its chat; while it is gone, Send is
    // greyed out (a message typed stays in the box) and the panel over the
    // page says why itself.
    const p = page({ routes: { '/api/ai/chat/status': () => json({ chatReady: true, configured: true, ok: true }) } });
    const a = p.mount(p.h(p.g.M.AssistantDrawer, { open: true, onClose() { }, docked: false, width: 400, onResize() { } }));
    await p.wait(300);
    const box = p.w.document.querySelector('[aria-label="Message to the assistant"]');
    if (box) p.typeInto(box, 'What is inversion?');
    const send = () => p.buttons(p.w.document.body, 'Send')[0];
    check('control: with the computer there, Send takes a typed message', !!box && !!send() && !send().disabled, `box=${!!box} send=${send()?.disabled}`);
    await p.goAway();
    check('computer gone: the assistant\'s Send is greyed out, the message kept', !!send()?.disabled && box?.value === 'What is inversion?', `send=${send()?.disabled}`);
    check('...and the panel over the page says why', LINE.test(p.w.document.body.textContent));
    a.done();
    p.close();
}

// ---------------------------------------------------------------------------
console.log('--- the drill route writes a round once, however often it is sent ---');
{
    const scratch = mkdtempSync(join(tmpdir(), 'offline-answers-gates-'));
    process.env.DB_PATH = join(scratch, 'test.db');
    process.env.VAULT_ROOT = join(scratch, 'vault');
    process.env.DATA_DIR = scratch;
    const imp = (p) => import(pathToFileURL(join(ROOT, p)).href);
    const db = (await imp('server/database.js')).default;
    if (!/offline-answers-gates-/.test(db.name)) throw new Error('refusing to run against a library that is not the scratch one');
    const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    setSetting.run('ai_enabled', 'false');
    setSetting.run('embedding_enabled', 'false');
    const project = Number(db.prepare("INSERT INTO projects (name) VALUES ('Dutch')").run().lastInsertRowid);
    const addNode = (title) => Number(db.prepare("INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, NULL, ?, 0)").run(project, title).lastInsertRowid);
    const a = addNode('Word order'), b = addNode('Plurals');
    const { createApp } = await imp('server/app.js');
    const server = createServer(createApp());
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    // node:http with no agent: Node's own fetch keeps a pool alive, and exiting
    // with it open trips a libuv assertion on Windows.
    const send = (node, body) => new Promise((done, failed) => {
        const req = httpRequest(`${base}/api/nodes/${node}/mastery/drill`, { method: 'POST', agent: false, headers: { 'content-type': 'application/json' } }, (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { text += c; });
            res.on('end', () => done({ status: res.statusCode, text }));
        });
        req.on('error', failed);
        req.end(JSON.stringify(body));
    });
    const post = async (node, body) => (await send(node, body)).status;
    const rounds = (node) => db.prepare("SELECT COUNT(*) AS n FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'drill'").get(node).n;
    const round = { score: 3, total: 4, attemptId: 'round0001' };
    const first = await post(a, round), second = await post(a, round);
    check('the same round sent twice is written once', first === 200 && second === 200 && rounds(a) === 1, `${first}/${second}, ${rounds(a)} rounds`);
    const bare = await post(a, { score: 2, total: 4 });
    check('control: a round with no id (a page from before) is still written', bare === 200 && rounds(a) === 2, `${bare}, ${rounds(a)} rounds`);
    const bad = await post(a, { score: 2, total: 4, attemptId: 'not an id!' });
    check('a malformed id is refused, nothing written', bad === 400 && rounds(a) === 2, `${bad}, ${rounds(a)} rounds`);
    const reused = await post(b, round);
    check('the same id for another topic is refused, nothing written', reused === 409 && rounds(b) === 0, `${reused}, ${rounds(b)} rounds`);
    const gone = await post(999999, { score: 1, total: 2, attemptId: 'round0002' });
    check('a round for a topic that is gone is refused for good (404), not failed as a 500 the phone would retry', gone === 404, `${gone}`);
    // A round the server wrote, whose reply never reached the phone, is sent
    // again after its topic was deleted: it answers with what was recorded.
    const c = addNode('Articles');
    const kept = { score: 2, total: 3, attemptId: 'round0003' };
    const written = await send(c, kept);
    db.prepare('UPDATE nodes SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), c);
    const again = await send(c, kept);
    check('a recorded round resent after its topic was deleted gets its stored outcome (200), not a 404',
        written.status === 200 && again.status === 200 && again.text === written.text && rounds(c) === 1,
        `${written.status} ${written.text.slice(0, 80)} / ${again.status} ${again.text.slice(0, 80)}, ${rounds(c)} rounds`);
    const fresh = await send(c, { score: 1, total: 3, attemptId: 'round0004' });
    check('control: a NEW round for the deleted topic is still refused (404)', fresh.status === 404 && rounds(c) === 1, `${fresh.status}, ${rounds(c)} rounds`);
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
    db.close();
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the file a moment */ }
}

finish();
