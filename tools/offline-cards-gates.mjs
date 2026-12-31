#!/usr/bin/env node
/**
 * tools/offline-cards-gates.mjs — flashcards rated while the computer cannot
 * be reached.
 *
 *   node tools/offline-cards-gates.mjs [--root DIR]
 *
 * - cards are rated all the same, in the feed and in the full-screen review,
 *   and a rating is taken back all the same; the screen says it is not saved
 *   yet. The full-screen review says why itself, since it covers the header;
 * - with little or no room to store them, the note under a card or a question
 *   says whether the page may be closed, and a new build of the app loads only
 *   when it may;
 * - a review of a downloaded course asks the computer, once that is back, which
 *   cards are still due; an edit sends only what it changed.
 *
 * The page is tools/lib/answerPage.mjs, which also says what --root is for.
 */
import {
    finish, check, json, gone, KEPT, MAY_CLOSE, KEEP_OPEN, SAVED, LINE, QCARD, LCARD, CONSUME, STATS,
    diskOf, page, feedCard
} from './lib/answerPage.mjs';

/** The page imports these. `run-gates --changed` finds a suite for them only where the suite names them itself. */
export const SOURCES = [
    'src/store.ts', 'src/utils/freshness.ts', 'src/utils/serverReach.ts', 'src/utils/itemReportStore.ts', 'src/utils/scrollWithin.ts',
    'src/offline/answerSender.ts', 'src/components/ui/Popover.tsx',
];

// Our own words for the states.
const RATINGS_KEPT = /ratings saved on this device\. they're sent when the app is open and your computer is on/i;
const RATINGS_SAVED = /ratings saved on your computer/i;
// The note's colour and icon. "Sent when the app is open" and "keep this page open" ask
// for opposite things, so one may not look like the other.
const noteLook = (host) => {
    const note = host.querySelector('[data-kept-note]');
    return { warns: !!note?.classList.contains('text-warning'), icon: note?.querySelector('svg')?.innerHTML ?? '' };
};

// ---------------------------------------------------------------------------
console.log('--- flashcards ---');
const FC = {
    id: 9, front: 'de fiets', back: 'the bicycle', project_id: 1, node_id: 5, project_name: 'Dutch', project_color: '#3b82f6', node_title: 'Words',
    ease_factor: 2.5, interval_days: 3, repetitions: 2, next_review: '2026-12-01T00:00:00.000Z', last_reviewed: '2026-11-28T00:00:00.000Z',
    stability: 3, difficulty: 5, state: 2, lapses: 0, media: null,
};
const FCARD = { key: 'flashcard:9', kind: 'flashcard', isNew: false, card: FC };
const ticked = (host) => !!host.querySelector('[aria-label="Completed"]');
const ratingButtons = (host) => [...host.querySelectorAll('button[data-rating]')];
{
    const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC) } });
    const c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await p.goAway();
    await p.click(c.host.querySelector('[data-card-plate]'));
    await p.wait();
    const rates = ratingButtons(c.host);
    check('fixture: the feed flashcard flips to its four ratings', rates.length === 4, `${rates.length} ratings`);
    check('computer gone: the feed card can be rated all the same', rates.length > 0 && rates.every(b => !b.disabled), rates.map(b => b.disabled).join(','));
    await p.click(rates[2]);
    await p.wait(200);
    const mine = p.kept();
    check('...the rating is kept on this device, and nothing is toasted', mine.length === 1 && mine[0].kind === 'rating' && mine[0].body.rating != null && p.toasts().length === 0,
        `${JSON.stringify(mine.map(a => a.kind))}; ${p.toasts().join(' | ')}`);
    check('...the card says it is not saved yet, and has no tick', KEPT.test(c.host.textContent) && !ticked(c.host), `${ticked(c.host)} ${c.host.textContent.slice(-200)}`);
    await p.comeBack();
    const puts = p.sent('/api/ai/flashcards/9', 'PUT');
    check('...and it is sent by itself, once, under its name, when the computer answers', puts.length === 1 && puts[0].name === mine[0]?.id && p.kept().length === 0,
        `${puts.length} sent, ${p.kept().length} kept`);
    check('...after which the card says that it is saved, and has its tick', !KEPT.test(c.host.textContent) && SAVED.test(c.host.textContent) && ticked(c.host), c.host.textContent.slice(-200));
    await p.click(p.buttons(c.host, 'Undo')[0]);
    await p.wait(200);
    check('...taken back, it says nothing more', p.sent('/api/ai/flashcards/9', 'PUT').length === 2 && !SAVED.test(c.host.textContent) && !ticked(c.host), c.host.textContent.slice(-200));
    await p.click(ratingButtons(c.host)[2]);
    await p.wait(200);
    check('...nor of a rating the computer took at once', p.sent('/api/ai/flashcards/9', 'PUT').length === 3 && ticked(c.host) && !SAVED.test(c.host.textContent), c.host.textContent.slice(-200));
    p.close();
}
{
    // Rated and taken back while the computer is gone: neither has anything to
    // tell it. The undo goes all the same, for the rating may have got there.
    const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC) } });
    const c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await p.goAway();
    await p.click(c.host.querySelector('[data-card-plate]'));
    await p.wait();
    await p.click(ratingButtons(c.host)[2]);
    await p.wait(200);
    const name = p.kept()[0]?.id;
    await p.click(p.buttons(c.host, 'Undo')[0] ?? p.buttons(c.host, 'Undo the last rating')[0]);
    await p.wait(200);
    check('a rating taken back while the computer is gone: only the undo is kept, by the rating\'s name',
        !!name && p.kept().length === 1 && p.kept()[0].body.undo_answer === name && p.toasts().length === 0, `${JSON.stringify(p.kept().map(a => a.body))}; ${p.toasts().join(' | ')}`);
    check('...and the card can be rated again', !KEPT.test(c.host.textContent) && ratingButtons(c.host).every(b => !b.disabled), c.host.textContent.slice(-200));
    p.close();
}
{
    // One answer waits, on the disk. The next is on its first send and in no
    // storage yet: to close the page now would lose it.
    const p = page({ disk: diskOf([], 0, 600), routes: { [CONSUME]: () => json({ error: 'busy' }, 500), '/api/ai/flashcards/9': () => new Promise(() => { }) } });
    p.w.Storage.prototype.setItem = () => { throw new p.w.DOMException('no room', 'QuotaExceededError'); };
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    const next = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(1_000);
    check('an answer waits, on the disk alone: the page may be closed', MAY_CLOSE.test(c.host.textContent), c.host.textContent.slice(-160));
    const calm = noteLook(c.host);
    await p.click(next.host.querySelector('[data-card-plate]'));
    await p.click(ratingButtons(next.host)[2]);
    await p.wait(100);
    check('...until the next one is given and not written yet: the page is to stay open', KEEP_OPEN.test(c.host.textContent) && !MAY_CLOSE.test(c.host.textContent), c.host.textContent.slice(-160));
    const warning = noteLook(c.host);
    check('...in the warning colour, which the other note is not', warning.warns && !calm.warns, JSON.stringify([calm.warns, warning.warns]));
    check('...and with an icon of its own', !!calm.icon && !!warning.icon && calm.icon !== warning.icon, `${calm.icon} | ${warning.icon}`);
    await p.wait(800);
    check('...and once that is on the disk too it may be closed again', MAY_CLOSE.test(c.host.textContent) && !KEEP_OPEN.test(c.host.textContent), c.host.textContent.slice(-160));
    p.close();
}
{
    // What waits is stored. Of the minutes of study the learner is told nothing,
    // so a storage that has no room for them does not make the answers unsaved.
    const p = page({ routes: { [CONSUME]: () => json({ error: 'busy' }, 500), '/api/study-time': () => json({ error: 'busy' }, 500) } });
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    p.w.Storage.prototype.setItem = () => { throw new p.w.DOMException('no room', 'QuotaExceededError'); };
    await p.g.act(() => p.g.giveAnswer({ kind: 'study-time', id: 'st000001', method: 'POST', path: '/study-time', subject: 'study-time:st000001', body: { flushId: 'st000001', entries: [] } }));
    await p.wait(300);
    check('minutes that no storage takes do not make a stored answer unsaved', !p.g.canReloadNow() && MAY_CLOSE.test(c.host.textContent) && !KEEP_OPEN.test(c.host.textContent), c.host.textContent.slice(-160));
    p.close();
}
{
    // An answer the server refused while no storage had room for it: it is not
    // sent from here again, so staying on the page does not save it.
    let says = 500;
    const p = page({ routes: { [CONSUME]: () => json({ error: 'busy' }, 500), '/api/ai/flashcards/8': () => json({ error: 'no such card' }, says) } });
    const setItem = p.w.Storage.prototype.setItem;
    p.w.Storage.prototype.setItem = () => { throw new p.w.DOMException('no room', 'QuotaExceededError'); };
    await p.g.act(() => p.g.giveAnswer({ kind: 'rating', method: 'PUT', path: '/ai/flashcards/8', subject: 'card:8', body: { rating: 'good' } }));
    says = 404;
    await p.comeBack();
    p.w.Storage.prototype.setItem = setItem;
    const c = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.click(p.buttons(c.host, '4')[0]);
    await p.wait(300);
    check('one refused before does not make the next answer, which is stored, unsaved', p.toasts().some(m => /^Your progress wasn't saved$/.test(m)) && MAY_CLOSE.test(c.host.textContent) && !KEEP_OPEN.test(c.host.textContent), `${p.toasts().join(' | ')}; ${c.host.textContent.slice(-160)}`);
    check('...nor keeps a new build of the app from loading', p.g.canReloadNow());
    p.close();
}
{
    // A rating that waited is refused when it is sent at last: its card was
    // deleted on the computer meanwhile. Nothing on it may look saved.
    for (const away of [false, true]) {
        let says = 200;
        const p = page({ routes: { '/api/ai/flashcards/9': () => (says === 200 ? json(FC) : json({ error: 'Card not found' }, says)) } });
        // The topic's end lists what was answered Again today. `away`: it was already, before this rating.
        const before = away ? [FC.id] : [];
        p.g.act(() => p.g.useStore.setState({ feedCards: [FCARD], feedTopicCards: { nodeIds: [FC.node_id], total: 3, waiting: 0, missed: before } }));
        const missed = () => p.g.useStore.getState().feedTopicCards.missed.join();
        const card = () => p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
        let c = card();
        await p.wait();
        await p.goAway();
        await p.click(c.host.querySelector('[data-card-plate]'));
        await p.wait();
        await p.click(ratingButtons(c.host)[0]);
        await p.wait(200);
        const stream = () => p.g.useStore.getState().feedCards.length;
        check(`fixture: a card rated Again${away ? ', and scrolled away' : ''}: it waits, and comes back further down`, p.kept().length === 1 && stream() === 2, `${p.kept().length} kept, ${stream()} in the stream`);
        check('...and its topic offers it to practise again, once', missed() === `${FC.id}`, missed());
        if (away) c.done();
        says = 404;
        await p.comeBack();
        if (away) { c = card(); await p.wait(); }
        check('a rating refused in the end is said, once', p.toasts().filter(m => /^Your progress wasn't saved$/.test(m)).length === 1, p.toasts().join(' | '));
        check('...and its card has no tick', !ticked(c.host) && !p.g.useStore.getState().feedDone[FCARD.key]);
        check(`...and it is ${away ? 'still one to practise again, for the time before' : 'not one to practise again'}`, missed() === before.join(), missed());
        if (!away) {
            check('...no word on when it comes back, and nothing to undo', !/coming back|next review/i.test(c.host.textContent) && p.buttons(c.host, 'Undo').length === 0, c.host.textContent.slice(-200));
            check('...it can be rated again', ratingButtons(c.host).length === 4 && ratingButtons(c.host).every(b => !b.disabled));
            check('...and the copy the rating put further down is gone', stream() === 1, `${stream()} in the stream`);
        }
        p.close();
    }
}
for (const [asks, ask] of [['the stream read again', s => s.loadFeed(s.feedScope)], ['the next page', s => s.extendFeed()], ['new teaching', s => s.pullFeedUpdates({ force: true })], ['the computer back', s => s.continueFeed()]]) {
    // A page of the stream asked for before a rating, or before one was taken back, comes after it.
    let bring;
    const p = page({ routes: { '/api/feed': () => new Promise(ok => { bring = missed => ok(json({ date: '2026-12-02', header: { stats: STATS }, items: [], exhausted: true, topicCards: { nodeIds: [FC.node_id], total: 3, waiting: 0, missed } })); }) } });
    const s = () => p.g.useStore.getState();
    const again = { ...FCARD, key: 'flashcard:9-again1' };
    const fresh = () => p.g.act(() => p.g.useStore.setState({ feedCards: [FCARD, again], feedExhausted: false, feedLoading: false, feedTopicCards: { nodeIds: [FC.node_id], total: 3, waiting: 0, missed: [] } }));
    const during = async (does, server) => {
        fresh();
        let done;
        await p.g.act(async () => { done = ask(s()); });
        await p.wait(30);
        p.g.act(does);
        await p.g.act(async () => { bring(server); await done; });
        return s().feedTopicCards?.missed.join();
    };
    check(`${asks}: a card missed meanwhile stays among those to practise again`, await during(() => s().feedCardRated(FCARD.key, 'r1', 'again'), []) === '9', s().feedTopicCards?.missed.join());
    check('...and one whose rating was taken back meanwhile does not come back', await during(() => s().feedRatingGone('r1'), [9]) === '', s().feedTopicCards?.missed.join());
    check('...what the page says of what happened before it was asked for stands', await during(() => { }, [9]) === '9', s().feedTopicCards?.missed.join());
    {
        // Rated with the computer gone: a page that comes before the rating was sent cannot know of it.
        const q = page({ routes: p.net.routes });
        const t = () => q.g.useStore.getState();
        q.g.act(() => q.g.useStore.setState({ feedCards: [FCARD], feedExhausted: false, feedLoading: false, feedTopicCards: { nodeIds: [FC.node_id], total: 3, waiting: 0, missed: [] } }));
        q.net.routes[`/api/ai/flashcards/${FC.id}`] = () => new Promise(() => { });
        const c = q.mount(q.h(feedCard(q, q.g.M.FlashcardFeedCard, FCARD)));
        await q.wait();
        await q.goAway();
        await q.click(c.host.querySelector('[data-card-plate]'));
        await q.wait();
        await q.click(ratingButtons(c.host)[0]);
        await q.wait(200);
        const was = t().feedTopicCards.missed.join();
        q.net.mode = 'up';
        let done;
        await q.g.act(async () => { done = ask(t()); });
        await q.wait(30);
        await q.g.act(async () => { bring([]); await done; });
        check('...and one missed before it was asked for, whose rating still waits, stays too', was === '9' && q.kept().length === 1 && t().feedTopicCards?.missed.join() === '9', `${was} | ${q.kept().length} | ${t().feedTopicCards?.missed.join()}`);
        // The Again of an earlier time has arrived. The rating that waits is another one.
        q.g.act(() => q.g.useStore.setState(st => ({ feedCards: [FCARD], feedExhausted: false, feedLoading: false, feedTopicCards: { ...st.feedTopicCards, missed: [] } })));
        q.g.act(() => t().feedCardRated(FCARD.key, 'arrived', 'again'));
        await q.g.act(async () => { done = ask(t()); });
        await q.wait(30);
        await q.g.act(async () => { bring([]); await done; });
        check('...but not for another rating of the card that waits', q.kept().length === 1 && t().feedTopicCards?.missed.join() === '', `${q.kept().length} | ${t().feedTopicCards?.missed.join()}`);
        q.close();
    }
    if (asks === 'the next page') {
        // One card stands in the stream twice, and both are answered Again.
        fresh();
        const list = () => s().feedTopicCards.missed.join();
        p.g.act(() => { s().feedCardRated(FCARD.key, 'r2', 'again'); s().feedCardRated(again.key, 'r3', 'again'); });
        p.g.act(() => s().feedRatingGone('r2'));
        const one = list();
        p.g.act(() => s().feedRatingGone('r3'));
        check('a card answered Again twice leaves the list with the second one taken back, not the first', one === '9' && list() === '', `${one} | ${list()}`);
    }
    p.close();
}
{
    // One card stands in the stream twice, and its words are corrected on the first, reported before.
    const report = { id: 1, ref: 'card:9', kind: 'card', nodeId: 5, projectId: 1, reason: 'wrong', note: null, surface: 'review', createdAt: '2026-12-01T00:00:00.000Z', undoneAt: null, item: null, editable: true, canRewrite: false, rewrite: null };
    const copy = { ...FCARD, key: 'flashcard:9-again1', card: { ...FC, stability: 1, state: 3, review_count: 4 } };
    const p = page({ routes: { '/api/ai/flashcards/9': (_, body) => json({ ...FC, ...body }), '/api/item-reports': () => json({ reports: [report], written: {} }) } });
    p.g.act(() => p.g.useStore.setState({ feedCards: [FCARD, copy] }));
    const c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait(300);
    await p.click(p.buttons(c.host, 'Edit card')[0]);
    await p.wait();
    const fields = [...p.w.document.querySelectorAll('[role="dialog"] textarea')];
    p.typeInto(fields[0], 'het rijwiel');
    await p.click(p.buttons(p.w.document.querySelector('[role="dialog"]'), 'Save')[0]);
    await p.wait(200);
    const now = p.g.useStore.getState().feedCards[1].card;
    check('a card corrected in the stream is corrected where it stands again, with the schedule it has there', now.front === 'het rijwiel' && now.stability === 1 && now.state === 3 && now.review_count === 4, JSON.stringify(now));
    p.close();
}
{
    // The same, told by another tab of the app: it sent this rating, was
    // refused, and has written that down where this tab reads it.
    const p = page({ routes: { '/api/ai/flashcards/9': () => json({ error: 'Card not found' }, 404), [CONSUME]: () => json({ error: 'Card not found' }, 404) } });
    p.g.act(() => p.g.useStore.setState({ feedCards: [FCARD] }));
    const c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    const q = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    await p.wait();
    await p.goAway();
    await p.click(c.host.querySelector('[data-card-plate]'));
    await p.wait();
    await p.click(ratingButtons(c.host)[2]);
    await p.click(p.buttons(q.host, '4')[0]);
    await p.wait(300);
    const given = p.kept();
    check('fixture: a rating and an answer wait', given.map(a => a.kind).sort().join() === 'feed,rating' && KEPT.test(c.host.textContent) && KEPT.test(q.host.textContent), JSON.stringify(given.map(a => a.kind)));
    for (const a of given) p.w.localStorage.setItem(`terramentor.answer.${a.id}`, JSON.stringify({ ...a, refused: 'Card not found', refusedAt: Date.now() }));
    await p.g.act(async () => { p.w.dispatchEvent(new p.w.StorageEvent('storage', { key: 'terramentor.answers' })); });
    await p.wait(300);
    check('refused by way of another tab: the card has no tick and can be rated again', !ticked(c.host) && !/next review/i.test(c.host.textContent) && p.buttons(c.host, 'Undo').length === 0
        && ratingButtons(c.host).length === 4 && ratingButtons(c.host).every(b => !b.disabled), c.host.textContent.slice(-200));
    check('...the question can be sent again', !p.g.useStore.getState().feedDone[QCARD.key] && p.buttons(q.host, 'Continue').length === 1, q.host.textContent.slice(-200));
    const said = p.toasts().filter(m => /^Your progress wasn't saved$/.test(m)).length;
    await p.comeBack();
    check('...this tab says so too, and does not ask the server again', said >= 1 && p.toasts().filter(m => /^Your progress wasn't saved$/.test(m)).length === said && p.sent('/api/ai/flashcards/9', 'PUT').length === 0 && p.sent(CONSUME).length === 0,
        `${said} said; ${p.toasts().join(' | ')}`);
    p.close();
}
{
    // A card rated Again and its copy further down rated too: what is refused
    // is the rating of one of them, or of both.
    for (const firstSaved of [true, false]) {
        let says = 200;
        const p = page({ routes: { '/api/ai/flashcards/9': () => (says === 200 ? json({ id: 9 }) : json({ error: 'Card not found' }, says)) } });
        p.g.act(() => p.g.useStore.setState({ feedCards: [FCARD], feedHeader: { stats: { ...STATS, itemsDoneToday: 0 } } }));
        const made = new Map();
        const typeOf = (card) => made.get(card.key) ?? made.set(card.key, feedCard(p, p.g.M.FlashcardFeedCard, card)).get(card.key);
        const Stream = () => p.g.useStore(s => s.feedCards).map(card => p.h('div', { key: card.key, 'data-k': card.key }, p.h(typeOf(card))));
        const s = p.mount(p.h(Stream));
        const of = (key) => s.host.querySelector(`[data-k="${key}"]`);
        const rate = async (key, i) => { await p.click(of(key).querySelector('[data-card-plate]')); await p.wait(); await p.click(ratingButtons(of(key))[i]); await p.wait(200); };
        await p.wait();
        if (!firstSaved) await p.goAway();
        await rate(FCARD.key, 0);
        if (firstSaved) await p.goAway();
        await rate(`${FCARD.key}-again1`, 2);
        const state = () => { const st = p.g.useStore.getState(); return [st.feedCards.map(c => c.key).join(), Object.keys(st.feedDone).sort().join(), st.feedHeader.stats.cardsReviewedToday, st.feedHeader.stats.itemsDoneToday].join(' / '); };
        const both = `${FCARD.key},${FCARD.key}-again1`;
        check(`fixture: a card and its copy, both rated, ${firstSaved ? 'the first with the computer there' : 'neither sent'}`, state() === `${both} / ${both} / 2 / 2`, state());
        const looks = () => [FCARD.key, `${FCARD.key}-again1`].map(key => `${ticked(of(key)) ? 'tick' : 'none'} ${KEPT.test(of(key).textContent) ? 'kept' : 'quiet'}`).join(', ');
        const want = `${firstSaved ? 'tick quiet' : 'none kept'}, none kept`;
        check('...each says of its own rating whether it waits', looks() === want, looks());
        // Scrolled away and back: mounted again from nothing.
        const cards = p.g.useStore.getState().feedCards;
        p.g.act(() => p.g.useStore.setState({ feedCards: [] }));
        p.g.act(() => p.g.useStore.setState({ feedCards: cards }));
        await p.wait();
        check('...and so when it is scrolled back to', looks() === want, looks());
        says = 404;
        await p.comeBack(800);
        if (firstSaved) check('the copy\'s rating is refused: the copy is open again, and the card above keeps its own, and its tick', state() === `${both} / ${FCARD.key} / 1 / 1` && ticked(of(FCARD.key)), state());
        else check('both are refused: the card is open again, its copy is gone and neither is counted', state() === `${FCARD.key} /  / 0 / 0` && !ticked(of(FCARD.key)), state());
        p.close();
    }
}
{
    // The header counts a rating from the moment it is given. The computer does
    // not until it has it, and its word on the count comes in between.
    const counts = (n, cards) => ({ itemsDoneToday: n, cardsReviewedToday: cards, newCardsIntroducedToday: 0 });
    const shown = (p) => { const st = p.g.useStore.getState().feedHeader.stats; return `${st.itemsDoneToday} ${st.cardsReviewedToday}`; };
    let has = counts(0, 0);
    const p = page({ routes: {
        [CONSUME]: () => { has = counts(has.itemsDoneToday + 1, has.cardsReviewedToday); return json({ ok: true, stats: has }); },
        '/api/ai/flashcards/9': () => { has = counts(has.itemsDoneToday + 1, has.cardsReviewedToday + 1); return json(FC); },
        '/api/feed': () => json({ date: '2026-12-02', header: { date: '2026-12-02', stats: has }, items: [QCARD, FCARD], exhausted: true }),
    } });
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed(); });
    const q = p.mount(p.h(feedCard(p, p.g.M.QuestionCard, QCARD)));
    const c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await p.goAway();
    await p.click(p.buttons(q.host, '4')[0]);
    await p.wait();
    const rate = async () => { if (!ratingButtons(c.host).some(b => b.tabIndex === 0)) await p.click(c.host.querySelector('[data-card-plate]')); await p.wait(); await p.click(ratingButtons(c.host)[2]); await p.wait(200); };
    await rate();
    check('fixture: a question and a card answered with the computer gone, the card counted', p.kept().length === 2 && shown(p) === '1 1', `${p.kept().length} kept, ${shown(p)}`);
    await p.comeBack(600);
    check('both arrive, the question first: the card is still counted', p.kept().length === 0 && shown(p) === '2 1', shown(p));

    // The computer is there and cannot write a rating just now.
    p.net.routes['/api/ai/flashcards/9'] = (_, body) => (body.undo_answer ? json(FC) : json({ error: 'busy' }, 500));
    await p.click(p.buttons(c.host, 'Undo')[0]);
    await p.wait(200);
    has = counts(1, 0);
    check('fixture: taken back, it is counted no more', shown(p) === '1 0', shown(p));
    await rate();
    await p.g.act(async () => { await p.g.useStore.getState().loadFeed(); });
    check('a stream loaded while a rating waits counts it', p.kept().length === 1 && shown(p) === '2 1', `${p.kept().length} kept, ${shown(p)}`);
    await p.click(p.buttons(c.host, 'Undo')[0]);
    await p.wait(200);
    check('...and taken back, the count is the computer\'s own', shown(p) === '1 0', shown(p));
    p.close();
}
{
    // A rating that waits is taken back, and the computer is slow to say so: it
    // was never saved, so the card has no tick in between.
    const p = page({ routes: { '/api/ai/flashcards/9': (_, body) => (body.undo_answer ? new Promise(() => { }) : json({ error: 'busy' }, 500)) } });
    const c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await p.click(c.host.querySelector('[data-card-plate]'));
    await p.wait();
    await p.click(ratingButtons(c.host)[2]);
    await p.wait(300);
    const before = [KEPT.test(c.host.textContent), ticked(c.host)];
    await p.click(p.buttons(c.host, 'Undo')[0] ?? p.buttons(c.host, 'Undo the last rating')[0]);
    await p.wait(100);
    check('a waiting rating being taken back: no tick while the computer thinks', before.join() === 'true,false' && p.sent('/api/ai/flashcards/9', 'PUT').some(r => r.body.undo_answer) && !ticked(c.host),
        `${before} then tick ${ticked(c.host)}`);
    p.close();
}
{
    // A rating lost while the computer is there (a blip): it goes again by
    // itself under the same name, so the server can tell one that already
    // landed from a second review.
    let calls = 0;
    const p = page({ routes: { '/api/ai/flashcards/9': () => { calls++; if (calls === 1) gone(); return json(FC); } } });
    const c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await p.click(c.host.querySelector('[data-card-plate]'));
    await p.wait();
    const good = () => ratingButtons(c.host).find(b => /Good/.test(b.textContent));
    await p.click(good());
    await p.wait(600);
    const puts = p.sent('/api/ai/flashcards/9', 'PUT');
    check('a feed rating lost on the way goes again by itself: the same review, the same name',
        puts.length === 2 && !!puts[0].name && puts[0].name === puts[1].name && puts[0].body?.last_reviewed === puts[1].body?.last_reviewed && p.kept().length === 0,
        `${puts.map(r => r.name).join(' vs ')}; ${p.kept().length} kept`);
    p.close();
}
{
    const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC) } });
    p.mount(p.h(p.g.M.GlobalFlashcardReview, { fetchCards: async () => [FC], onClose() { } }));
    await p.wait(300);
    await p.goAway();
    const surface = p.w.document.querySelector('[role="region"]');
    check('fixture: the full-screen review is up', !!surface && /de fiets/.test(surface.textContent), surface?.textContent.slice(0, 120) ?? 'no surface');
    check('computer gone: the full-screen review says why itself (it covers the header)', LINE.test(surface?.textContent ?? ''), surface?.textContent.slice(0, 200));
    await p.click(p.buttons(p.w.document.body, 'Reveal answer')[0]);
    await p.wait();
    const rates = ratingButtons(p.w.document.body);
    check('...its card can be rated all the same', rates.length === 4 && rates.every(b => !b.disabled), rates.map(b => b.disabled).join(','));
    await p.g.act(async () => { p.w.document.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: '3', bubbles: true })); });
    await p.wait(200);
    check('...by its key too: the rating is kept, nothing is toasted', p.kept().filter(a => a.kind === 'rating').length === 1 && p.toasts().length === 0,
        `${p.kept().length} kept; ${p.toasts().join(' | ')}`);
    check('...and the review says that ratings are still to be saved', RATINGS_KEPT.test(surface?.textContent ?? ''), surface?.textContent.slice(-200));
    await p.comeBack();
    const end = p.w.document.querySelector('[role="region"]')?.textContent ?? '';
    check('...and then, on its last screen, that they are', p.kept().length === 0 && RATINGS_SAVED.test(end) && !KEPT.test(end), end.slice(0, 300));
    p.close();
}
for (const [view, surface] of [['full-screen', 'GlobalFlashcardReview'], ['topic', 'FlashcardView']]) {
    // Two of four cards rated while the computer is gone. It takes both, or the first alone.
    const four = [9, 10, 11, 12].map(id => ({ ...FC, id, front: `card ${id}` }));
    for (const refused of [false, true]) {
        const says = new Map();
        const p = page({ routes: Object.fromEntries(four.map(card => [`/api/ai/flashcards/${card.id}`, () => (says.get(card.id) ? json({ error: 'Card not found' }, 404) : json(card))])) });
        p.mount(p.h(p.g.M[surface], { fetchCards: async () => four, flashcards: four, onClose() { }, onDelete() { } }));
        await p.wait(300);
        const body = p.w.document.body, words = () => body.textContent;
        const rate = async () => { await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body)[2]); await p.wait(200); };
        await p.goAway();
        await rate();
        await rate();
        check(`fixture: ${view} review, two ratings wait${refused ? ', one of a card that is gone' : ''}`, p.kept().length === 2 && RATINGS_KEPT.test(words()) && /card 11/.test(words()), `${p.kept().length} kept; ${words().slice(-200)}`);
        if (refused) says.set(9, true);
        await p.comeBack(600);
        if (refused) {
            check('...the computer refuses one: the review does not call the ratings saved', p.toasts().some(m => /^Your progress wasn't saved$/.test(m)) && !KEPT.test(words()) && !SAVED.test(words()), `${p.toasts().join(' | ')}; ${words().slice(-200)}`);
            p.close();
            continue;
        }
        check('...the computer takes both: the review says that they are saved', p.kept().length === 0 && RATINGS_SAVED.test(words()) && !KEPT.test(words()), words().slice(-200));
        await p.goAway();
        await p.click(p.buttons(body, 'Undo the last rating')[0]);
        await p.wait(200);
        check('...but not while the taking back of the last one waits', p.kept().map(a => a.kind).join() === 'undo' && /card 10/.test(words()) && !SAVED.test(words()), `${JSON.stringify(p.kept().map(a => a.kind))}; ${words().slice(-200)}`);
        await p.comeBack(600);
        check('...nor once it is taken back', p.kept().length === 0 && !SAVED.test(words()), words().slice(-200));
        await rate();
        check('...nor of one that the computer takes at once', /card 11/.test(words()) && p.kept().length === 0 && !SAVED.test(words()), words().slice(-200));
        await p.goAway();
        await rate();
        await p.comeBack(600);
        check('...and says it again of one that waits after that', RATINGS_SAVED.test(words()), words().slice(-200));
        p.close();
    }
}
{
    // The stream serves a card again under the same key. Rated a second time,
    // with the computer gone, it speaks of that rating also when mounted again.
    const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC), '/api/feed': () => json({ date: '2026-12-02', header: { date: '2026-12-02', stats: STATS }, items: [FCARD], exhausted: true }) } });
    const load = () => p.g.act(async () => { await p.g.useStore.getState().loadFeed(); });
    const rate = async (c) => { await p.click(c.host.querySelector('[data-card-plate]')); await p.wait(); await p.click(ratingButtons(c.host)[2]); await p.wait(200); };
    await load();
    let c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await rate(c);
    const first = ticked(c.host) && p.kept().length === 0;
    c.done();
    await load();
    await p.goAway();
    c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    await rate(c);
    check('fixture: a card of the stream rated, served again and rated with the computer gone', first && p.kept().length === 1 && KEPT.test(c.host.textContent), `${first} ${p.kept().length} kept; ${c.host.textContent.slice(-200)}`);
    c.done();
    c = p.mount(p.h(feedCard(p, p.g.M.FlashcardFeedCard, FCARD)));
    await p.wait();
    check('...mounted again, it still says that its rating waits', KEPT.test(c.host.textContent), c.host.textContent.slice(-200));
    p.close();
}
for (const [view, surface, whole] of [['full-screen', 'GlobalFlashcardReview', 'You reviewed 1 flashcard'], ['topic', 'FlashcardView', 'You reviewed 1 flashcard']]) {
    // Two cards rated with the computer gone. One was reported there meanwhile,
    // so its rating is refused: the card is not deleted, and was not reviewed.
    const two = [9, 10].map(id => ({ ...FC, id, front: `card ${id}` }));
    const p = page({ routes: Object.fromEntries(two.map(card => [`/api/ai/flashcards/${card.id}`, () => (card.id === 9 ? json({ error: 'This card is reported.', conflict: 'reported' }, 409) : json(card))])) });
    p.mount(p.h(p.g.M[surface], { fetchCards: async () => two, flashcards: two, onClose() { }, onDelete() { } }));
    await p.wait(300);
    const body = p.w.document.body, words = () => body.textContent;
    await p.goAway();
    for (let i = 0; i < 2; i++) { await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body)[2]); await p.wait(200); }
    check(`fixture: ${view} review, both cards rated and both ratings wait`, p.kept().length === 2 && /Session complete/.test(words()) && !words().includes(whole), `${p.kept().length} kept; ${words().slice(-200)}`);
    await p.comeBack(600);
    check('...one is refused, of a card that is reported: it is not among the reviewed', p.toasts().some(m => /^Your progress wasn't saved$/.test(m)) && words().includes(whole), `${p.toasts().join(' | ')}; ${words().slice(-200)}`);
    p.close();
}
for (const [view, surface] of [['full-screen', 'GlobalFlashcardReview'], ['topic', 'FlashcardView']]) {
    // Missed with the computer there, so it comes round again; reported on
    // another device before its second rating: the first one counts all the same.
    const missed = (card) => ({ ...card, state: 3, lapses: 1, last_reviewed: new Date().toISOString(), next_review: new Date(Date.now() + 600e3).toISOString() });
    const two = [9, 10].map(id => ({ ...FC, id, front: `card ${id}` }));
    const p = page({ routes: Object.fromEntries(two.map(card => [`/api/ai/flashcards/${card.id}`, (_, body) => (card.id !== 9 ? json(card) : body?.rating > 1 ? json({ error: 'This card is reported.', conflict: 'reported' }, 409) : json(missed(card)))])) });
    p.mount(p.h(p.g.M[surface], { fetchCards: async () => two, flashcards: two, onClose() { }, onDelete() { } }));
    await p.wait(300);
    const body = p.w.document.body, words = () => body.textContent;
    const rate = async (which) => { await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body).at(which)); await p.wait(200); };
    await rate(0);
    await rate(2);
    const again = /card 9/.test(words());
    await p.goAway();
    await rate(2);
    check(`fixture: ${view} review, a missed card is asked again, and its second rating waits`, again && p.kept().length === 1, `${again} ${p.kept().length} kept; ${words().slice(-200)}`);
    // On from the learning step too, where the rating leaves one.
    if (p.buttons(body, 'Reveal answer')[0]) await rate(2);
    await p.comeBack(600);
    check('...which is refused: the card is still among the reviewed, for its first', p.toasts().some(m => /^Your progress wasn't saved$/.test(m)) && /Session complete/.test(words()) && /You reviewed (all )?2 flashcards/.test(words()), `${p.toasts().join(' | ')}; ${words().slice(-200)}`);
    p.close();
}
{
    // A card not due yet is missed with the computer gone, and refused later.
    // Taken back, it is known after all: that writes nothing, and it was reviewed.
    const early = { ...FC, front: 'card 9', next_review: '2099-01-01T00:00:00.000Z' };
    const p = page({ routes: { '/api/ai/flashcards/9': () => json({ error: 'This card is reported.', conflict: 'reported' }, 409) } });
    const m = p.mount(p.h(p.g.M.FlashcardView, { flashcards: [early], onClose() { }, onDelete() { } }));
    await p.wait(300);
    const press = async (which) => { await p.click(p.buttons(m.host, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(m.host).at(which)); await p.wait(200); };
    await p.goAway();
    await press(0);
    await p.click(m.host.querySelector('button[aria-label="Undo the last rating"]') ?? p.buttons(m.host, 'Undo the last rating')[0]);
    await p.wait(200);
    await press(0);
    await p.comeBack(600);
    const refused = p.toasts().some(t => /^Your progress wasn't saved$/.test(t));
    p.net.routes['/api/ai/flashcards/9'] = () => json(early);
    await p.click(m.host.querySelector('button[aria-label="Undo the last rating"]') ?? p.buttons(m.host, 'Undo the last rating')[0]);
    await p.wait(300);
    const back = ratingButtons(m.host).length;
    await press(-1);
    check('a rating refused later and taken back, the card then known: it is among the reviewed', refused && back === 2 && /You reviewed 1 flashcard/.test(m.host.textContent), `${refused} ${back}; ${m.host.textContent.slice(-200)}`);
    p.close();
}
{
    // A card reviewed, then studied again with the computer gone. The second
    // rating is refused later: what this round has rated does not count.
    const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC) } });
    const m = p.mount(p.h(p.g.M.FlashcardView, { flashcards: [FC], onClose() { }, onDelete() { } }));
    await p.wait(300);
    const press = async () => { await p.click(p.buttons(m.host, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(m.host)[2]); await p.wait(200); };
    await press();
    const first = /You reviewed 1 flashcard/.test(m.host.textContent) && p.kept().length === 0;
    await p.click(p.buttons(m.host, 'Study again')[0]);
    await p.wait();
    p.net.routes['/api/ai/flashcards/9'] = () => json({ error: 'This card is reported.', conflict: 'reported' }, 409);
    await p.goAway();
    await press();
    check('fixture: a card reviewed, studied again, and its second rating waits', first && p.kept().length === 1 && /You reviewed 1 flashcard/.test(m.host.textContent), `${first} ${p.kept().length} kept; ${m.host.textContent.slice(-200)}`);
    await p.comeBack(600);
    check('...which is refused: this round has reviewed no card', p.toasts().some(t => /^Your progress wasn't saved$/.test(t)) && /Session complete/.test(m.host.textContent) && !/You reviewed/.test(m.host.textContent), `${p.toasts().join(' | ')}; ${m.host.textContent.slice(-200)}`);
    p.close();
}
{
    // Two cards rated with the computer gone, one of them missed. The run through the missed one is of
    // that card alone when the other's rating is refused at last.
    const two = [9, 10].map(id => ({ ...FC, id, front: `card ${id}` }));
    const p = page({ routes: { '/api/ai/flashcards/9': () => json({ error: 'This card is reported.', conflict: 'reported' }, 409), '/api/ai/flashcards/10': () => json(two[1]) } });
    const m = p.mount(p.h(p.g.M.FlashcardView, { flashcards: two, onClose() { }, onDelete() { } }));
    await p.wait(300);
    const press = async (which) => { await p.click(p.buttons(m.host, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(m.host).at(which)); await p.wait(200); };
    await p.goAway();
    await press(-1);
    await press(0);
    for (let i = 0; i < 4 && !/Session complete/.test(m.host.textContent); i++) await press(-1);
    await p.click(p.buttons(m.host, 'Practise the 1 card you missed')[0]);
    await p.wait();
    const alone = /1 of 1/.test(m.host.textContent) && p.kept().length > 1;
    await p.comeBack(600);
    const refused = p.toasts().some(t => /^Your progress wasn't saved$/.test(t));
    for (let i = 0; i < 4 && !/Session complete/.test(m.host.textContent); i++) await press(-1);
    check('a rating of the run before, refused in this one: this run still counts its own card', alone && refused && /You reviewed (all )?1 flashcard/.test(m.host.textContent), `${alone} ${refused}; ${m.host.textContent.slice(-200)}`);
    p.close();
}
{
    // A picture's cards are saved together: the course beside the panel is counted once for them.
    const covers = n => JSON.stringify({ ask: n, hide: 'all', w: 800, h: 600, shapes: [1, 2, 3].map(k => ({ n: k, kind: 'box', at: [k / 5, 0.1, k / 5 + 0.1, 0.2], name: `part ${k}` })) });
    const cards = [1, 2, 3].map(n => ({ ...FC, id: 20 + n, front: '', back: `part ${n}`, covers: covers(n), cover_set: 's', media: JSON.stringify({ front: [{ hash: 'a'.repeat(64), kind: 'image' }], back: [] }) }));
    const set = { cardId: 21, nodeId: 5, picture: { hash: 'a'.repeat(64), w: 800, h: 600 }, hide: 'all', heading: '', note: '', revision: 'r1', highest: 3, shapes: JSON.parse(covers(1)).shapes, cards: [1, 2, 3].map(n => ({ id: 20 + n, n, name: `part ${n}` })) };
    // The list is read again a moment after a save, and has the saved cards then.
    let now = cards;
    const p = page({ routes: {
        '/api/ai/flashcards/5': () => json(now), '/api/ai/quizzes/5': () => json([]),
        '/api/covered-pictures/21': (_, body) => {
            if (!body) return json(set);
            now = cards.map(c => ({ ...c, front: body.heading }));
            return json({ ...set, ...body, rows: now, added: 0, removed: 0 });
        },
    } });
    let counted = 0;
    p.g.act(() => p.g.useStore.setState({ currentProjectId: 1, dashboardData: {}, loadDashboard: async () => { counted++; } }));
    const m = p.mount(p.h(p.g.M.StudyTools, { nodeId: 5, topicTitle: 'Words' }));
    await p.wait(300);
    await p.click(m.host.querySelector('[data-row]'));
    await p.wait(200);
    const dialog = p.w.document.querySelector('[role="dialog"]');
    p.typeInto(dialog.querySelector('input:not([type])') ?? dialog.querySelector('input'), 'The bicycle');
    await p.click(p.buttons(dialog, 'Save')[0]);
    for (let i = 0; i < 50 && !/The bicycle/.test(m.host.textContent); i++) await p.wait(100);
    await p.wait(100);
    check('the three cards of a picture saved together count the course once', p.sent('/api/covered-pictures/21', 'PUT').length === 1 && /The bicycle/.test(m.host.textContent) && counted === 1, `${p.sent('/api/covered-pictures/21', 'PUT').length} saves, ${counted} counts; ${m.host.textContent.slice(0, 200)}`);
    p.close();

    // Edited in a run that is closed with Escape while the list cannot be read again, then a card
    // of the picture deleted from a run of another one alone.
    {
        let now = cards, lists = true;
        const r = page({ routes: {
            '/api/ai/flashcards/5': () => (lists ? json(now) : json({ error: 'busy' }, 500)), '/api/ai/quizzes/5': () => json([]),
            ...Object.fromEntries(cards.map(c => [`/api/ai/flashcards/${c.id}`, (_, body) => json({ ...now.find(x => x.id === c.id), ...body, review_count: 1, state: 2 })])),
            ...Object.fromEntries(cards.map(c => [`/api/covered-pictures/${c.id}`, (_, body) => {
                if (!body) return json({ ...set, cardId: c.id, heading: now[0].front, cards: set.cards.filter(x => now.some(y => y.id === x.id)) });
                now = now.filter(x => body.shapes.some(s => s.n === x.id - 20)).map(x => ({ ...x, front: body.heading }));
                return json({ ...set, ...body, cardId: c.id, cards: set.cards.filter(x => now.some(y => y.id === x.id)), rows: now, added: 0, removed: 0 });
            }])),
        } });
        const doc = r.w.document, dialogs = () => [...doc.querySelectorAll('[role="dialog"]')];
        const s = r.mount(r.h(r.g.M.StudyTools, { nodeId: 5, topicTitle: 'Words' }));
        await r.wait(300);
        const start = async () => { await r.click(r.buttons(s.host, 'Practise all')[0]); await r.wait(200); };
        const editCard = async (does) => {
            await r.click(r.buttons(doc.body, 'Edit this card')[0]);
            await r.wait(200);
            await does(dialogs().at(-1));
            await r.click(r.buttons(dialogs().at(-1), 'Save')[0]);
            await r.wait(200);
        };
        await start();
        await editCard(d => r.typeInto(d.querySelector('input:not([type])') ?? d.querySelector('input'), 'The bicycle'));
        lists = false;
        r.g.act(() => { (doc.activeElement ?? doc.body).dispatchEvent(new r.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
        await r.wait(300);
        check('a run closed with Escape leaves its edited cards in the list, which cannot be read again', dialogs().length === 0 && /The bicycle/.test(s.host.textContent), `${dialogs().length} dialogs; ${s.host.textContent.slice(0, 200)}`);
        lists = true;
        await start();
        const rate = async (last) => { await r.click(r.buttons(doc.body, 'Reveal answer')[0]); await r.wait(); const all = ratingButtons(doc.body); await r.click(last ? all.at(-1) : all[0]); await r.wait(200); };
        await rate(false);
        for (let i = 0; i < 6 && !/Session complete/.test(doc.body.textContent); i++) await rate(true);
        await r.click(r.buttons(doc.body, 'Practise the 1 card you missed')[0]);
        await r.wait(200);
        const alone = /1 of 1/.test(doc.body.textContent);
        await editCard(async (d) => { await r.click(d.querySelector('[data-cover-part="2"] button')); });
        await rate(true);
        const ended = /Session complete/.test(doc.body.textContent);
        await r.click(r.buttons(doc.body, 'Study again')[0]);
        await r.wait(200);
        check('a card deleted from a run it was not in stays out of the next run too', alone && ended && now.length === 2 && /1 of 2/.test(doc.body.textContent), `${alone} ${ended} ${now.length}; ${doc.body.textContent.slice(-300)}`);
        r.close();
    }

    // The same in the stream, where another card of the picture was rated since: its schedule there stands.
    const report = { id: 1, ref: 'card:21', kind: 'card', nodeId: 5, projectId: 1, reason: 'wrong', note: null, surface: 'review', createdAt: '2026-12-01T00:00:00.000Z', undoneAt: null, item: null, editable: true, canRewrite: false, rewrite: null };
    const q = page({ routes: {
        '/api/covered-pictures/21': (_, body) => json(body ? { ...set, ...body, rows: cards.map(c => ({ ...c, front: body.heading, stability: 30, review_count: 9 })), added: 0, removed: 0 } : set),
        '/api/item-reports': () => json({ reports: [report], written: {} }),
    } });
    const stream = cards.map(c => ({ ...FCARD, key: `flashcard:${c.id}`, card: { ...c, stability: 4, review_count: 3 } }));
    q.g.act(() => q.g.useStore.setState({ feedCards: stream }));
    const f = q.mount(q.h(feedCard(q, q.g.M.FlashcardFeedCard, stream[0])));
    await q.wait(300);
    await q.click(q.buttons(f.host, 'Edit card')[0]);
    await q.wait(200);
    const editor = q.w.document.querySelector('[role="dialog"]');
    q.typeInto(editor.querySelector('input:not([type])') ?? editor.querySelector('input'), 'The bicycle');
    await q.click(q.buttons(editor, 'Save')[0]);
    await q.wait(200);
    const others = q.g.useStore.getState().feedCards.slice(1).map(c => [c.card.front, c.card.stability, c.card.review_count]);
    check('the other cards of a picture saved in the stream take its words and keep the schedule they have there', JSON.stringify(others) === JSON.stringify([['The bicycle', 4, 3], ['The bicycle', 4, 3]]), JSON.stringify(others));
    q.close();
}
{
    // A topic's cards practised with the computer gone, and practised again. The
    // list cannot be read in between: it is the one this device has rated.
    const FCS = [{ ...FC, front: 'card 9' }];
    const p = page({ routes: { '/api/ai/flashcards/5': () => json(FCS), '/api/ai/quizzes/5': () => json([]), '/api/ai/flashcards/9': () => json(FC) } });
    const m = p.mount(p.h(p.g.M.StudyTools, { nodeId: 5, topicTitle: 'Words' }));
    await p.wait(300);
    const start = () => p.click(p.buttons(m.host, 'Practise all')[0]);
    await p.goAway();
    await start();
    await p.click(p.buttons(m.host, 'Reveal answer')[0]);
    await p.wait();
    await p.click(ratingButtons(m.host)[2]);
    await p.wait(200);
    check('fixture: a topic\'s card practised with the computer gone', p.kept().length === 1 && /Session complete/.test(m.host.textContent), `${p.kept().length} kept; ${m.host.textContent.slice(-200)}`);
    await p.click(p.buttons(m.host, 'Done')[0]);
    await p.wait(300);
    await start();
    await p.click(p.buttons(m.host, 'Reveal answer')[0]);
    await p.wait();
    const offered = ratingButtons(m.host).map(b => b.textContent).join(' | ');
    check('...practised again, it is a card rated a moment ago: not due, so to know it writes nothing', ratingButtons(m.host).length === 2 && /Knew it/.test(offered), offered);
    p.close();
}
for (const [view, surface, again] of [['full-screen', 'GlobalFlashcardReview', 'Review again'], ['topic', 'FlashcardView', 'Study again']]) {
    // Another round after the last screen. What it says is about its own
    // ratings, and about those that still wait.
    for (const waits of [false, true]) {
        const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC) } });
        let round = 0;
        const next = { ...FC, id: 10, front: 'de stoel' };
        p.mount(p.h(p.g.M[surface], { fetchCards: async () => [round++ ? next : FC], flashcards: [FC], onClose() { }, onDelete() { } }));
        await p.wait(300);
        const body = p.w.document.body, words = () => body.textContent;
        const knewIt = () => [...body.querySelectorAll('button')].find(b => /^Knew it/.test(b.textContent));
        await p.goAway();
        await p.click(p.buttons(body, 'Reveal answer')[0]);
        await p.wait();
        await p.click(ratingButtons(body)[2]);
        await p.wait(200);
        if (!waits) await p.comeBack(600);
        check(`fixture: ${view} review, the last screen says that the rating ${waits ? 'waits' : 'is saved'}`, p.buttons(body, again).length === 1 && (waits ? RATINGS_KEPT : RATINGS_SAVED).test(words()), words().slice(-200));
        await p.click(p.buttons(body, again)[0]);
        await p.wait(300);
        const asks = p.buttons(body, 'Reveal answer').length === 1;
        if (waits) {
            await p.click(p.buttons(body, 'Reveal answer')[0]);
            await p.wait();
            // The topic's own card is not due yet and says that instead, so there the last screen does.
            if (knewIt()) { await p.click(knewIt()); await p.wait(200); }
            check('...another round: the rating before it still waits, and that is said', asks && RATINGS_KEPT.test(words()), words().slice(-200));
            await p.comeBack(600);
            check('...until it is saved', p.kept().length === 0 && RATINGS_SAVED.test(words()), words().slice(-200));
            p.close();
            continue;
        }
        check('...another round: nothing is called saved in it', asks && !SAVED.test(words()), words().slice(-200));
        if (surface === 'FlashcardView') {
            // A card that is not due yet: "Knew it" writes nothing.
            const before = p.sent('/api/ai/flashcards/9', 'PUT').length;
            await p.click(p.buttons(body, 'Reveal answer')[0]);
            await p.wait();
            await p.click(knewIt());
            await p.wait(200);
            check('...nor on its last screen when it rated nothing', p.buttons(body, again).length === 1 && p.sent('/api/ai/flashcards/9', 'PUT').length === before && !SAVED.test(words()), words().slice(-200));
        }
        p.close();
    }
}
{
    // The computer is slow with a rating, which is then taken back; its word on the rating comes last.
    let free;
    const two = [FC, { ...FC, id: 10, front: 'de stoel' }];
    const p = page({ routes: { '/api/ai/flashcards/9': (_, body) => (body.undo_answer ? json(FC) : new Promise((ok) => { free = () => ok(json(FC)); })) } });
    p.mount(p.h(p.g.M.GlobalFlashcardReview, { fetchCards: async () => two, onClose() { } }));
    await p.wait(300);
    const body = p.w.document.body, words = () => body.textContent;
    await p.click(p.buttons(body, 'Reveal answer')[0]);
    await p.wait();
    await p.click(ratingButtons(body)[2]);
    await p.wait(2_900);
    check('fixture: a rating the computer is slow with is kept', p.kept().length === 1 && /ratings saved on this device/i.test(words()) && /de stoel/.test(words()), words().slice(-200));
    await p.click(p.buttons(body, 'Undo the last rating')[0]);
    await p.wait(300);
    free();
    await p.wait(300);
    // Turned, so that the card is drawn again.
    await p.g.act(async () => { p.w.document.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true })); });
    await p.wait();
    check('a rating taken back before the computer has answered it is never called saved', /de fiets/.test(words()) && p.kept().length === 0 && !SAVED.test(words()) && !KEPT.test(words()), words().slice(-200));
    p.close();
}
for (const [view, surface] of [['full-screen', 'GlobalFlashcardReview'], ['topic', 'FlashcardView']]) {
    // The computer is back and slow. While it has the first rating the second is
    // pressed, and the word on the first comes while the second is on its way.
    const three = [9, 10, 11].map(id => ({ ...FC, id, front: `card ${id}` }));
    const free = new Map();
    let slow = false;
    const p = page({ routes: Object.fromEntries(three.map(card => [`/api/ai/flashcards/${card.id}`, () => (slow ? new Promise((ok) => { free.set(card.id, () => ok(json(card))); }) : json(card))])) });
    p.mount(p.h(p.g.M[surface], { fetchCards: async () => three, flashcards: three, onClose() { }, onDelete() { } }));
    await p.wait(300);
    const body = p.w.document.body, words = () => body.textContent;
    const rate = async () => { await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body)[2]); await p.wait(200); };
    await p.goAway();
    await rate();
    slow = true;
    await p.comeBack(300);
    await rate();
    check(`fixture: ${view} review, a rating that waited and the next one are both on their way`, free.size === 2 && p.kept().length === 2, `${[...free.keys()]}; ${p.kept().length} kept`);
    free.get(9)();
    await p.wait(200);
    check('...the first is saved: nothing is called saved while the second is on its way', p.kept().length === 1 && !SAVED.test(words()), words().slice(-200));
    free.get(10)();
    await p.wait(300);
    check('...both are, and the review says so', p.kept().length === 0 && RATINGS_SAVED.test(words()), words().slice(-200));
    p.close();
}
for (const last of ['taken back', 'taken at once']) {
    // The first of two ratings is saved after something newer: the second was
    // taken back, or the computer took that one first.
    const three = [9, 10, 11].map(id => ({ ...FC, id, front: `card ${id}` }));
    let busy = last === 'taken at once';
    const p = page({ routes: Object.fromEntries(three.map(card => [`/api/ai/flashcards/${card.id}`, () => (busy && card.id === 9 ? json({ error: 'busy' }, 500) : json(card))])) });
    p.mount(p.h(p.g.M.GlobalFlashcardReview, { fetchCards: async () => three, onClose() { } }));
    await p.wait(300);
    const body = p.w.document.body, words = () => body.textContent;
    const rate = async () => { await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body)[2]); await p.wait(200); };
    if (!busy) await p.goAway();
    await rate();
    await rate();
    if (!busy) { await p.click(p.buttons(body, 'Undo the last rating')[0]); await p.wait(200); }
    check(`fixture: the first of two ratings waits, the last was ${last}`, p.kept().filter(a => a.kind === 'rating').length === 1 && /ratings saved on this device/i.test(words()), `${JSON.stringify(p.kept().map(a => a.kind))}; ${words().slice(-200)}`);
    busy = false;
    await p.comeBack(600);
    check('...the review says when it is saved', p.kept().length === 0 && RATINGS_SAVED.test(words()) && !KEPT.test(words()), words().slice(-200));
    await rate();
    check('...and no longer once another is given', p.kept().length === 0 && !SAVED.test(words()), words().slice(-200));
    p.close();
}
{
    // One card rated with the computer there; then it goes. The undo is an
    // answer too.
    const FC2 = { ...FC, id: 10, front: 'de stoel', back: 'the chair' };
    const p = page({ routes: { '/api/ai/flashcards/9': () => json(FC), '/api/ai/flashcards/10': () => json(FC2) } });
    p.mount(p.h(p.g.M.GlobalFlashcardReview, { fetchCards: async () => [FC, FC2], onClose() { } }));
    await p.wait(300);
    await p.click(p.buttons(p.w.document.body, 'Reveal answer')[0]);
    await p.wait();
    await p.click(ratingButtons(p.w.document.body)[2]);
    await p.wait(300);
    const undo = () => p.buttons(p.w.document.body, 'Undo the last rating')[0];
    check('fixture: after a rating with the computer there, Undo is offered', !!undo() && !undo().disabled, `undo=${!!undo()} disabled=${undo()?.disabled}`);
    const given = p.sent('/api/ai/flashcards/9', 'PUT')[0];
    await p.goAway();
    check('computer gone: Undo is still offered', !!undo() && !undo().disabled, `disabled=${undo()?.disabled}`);
    await p.click(undo());
    await p.wait(200);
    check('...it brings the card back, and is kept to be sent', /de fiets/.test(p.w.document.body.textContent) && p.kept().length === 1
        && p.kept()[0].body.undo_answer === given?.name && p.toasts().length === 0, `${JSON.stringify(p.kept().map(a => a.body))}; ${p.toasts().join(' | ')}`);
    check('...the card is asked again, with no word on what is saved', /How well did you know this/.test(p.w.document.body.textContent) && !/saved on this device|saved yet/i.test(p.w.document.body.textContent), p.w.document.body.textContent.slice(-200));
    await p.comeBack();
    const puts = p.sent('/api/ai/flashcards/9', 'PUT');
    check('...and goes once, naming the rating, when the computer answers', puts.length === 2 && puts[1].body?.undo_answer === given?.name && p.kept().length === 0,
        `${puts.length} sent, ${p.kept().length} kept`);
    p.close();
}

console.log('--- a downloaded course, and the computer is back ---');
for (const [view, again] of [['due', false], ['due', true], ['deck', false]]) {
    // Five cards of the copy. One is rated here; two are reviewed on the
    // computer meanwhile, and one of those is on the screen. `again`: the
    // review is opened anew with that rating still waiting.
    const five = [9, 10, 11, 12, 13].map(id => ({ ...FC, id, front: `card ${id}` }));
    const DECK = { project: { id: 1, name: 'Dutch', color: '#3b82f6', icon: '', kind: 'deck', description: '' }, totals: { new: 0, learning: 0, young: 5, mature: 0, relearning: 0, cards: 5 }, askable: 5, dueReviews: 5, newAvailable: 0, newRemaining: 0, newPerDay: 20, introducedToday: 0, reviewed: 5, lapsed: 0, seen: 5, forecast: { days: [], beyond: 0 }, stages: [], matureDays: 21, currentStageId: null, desiredRetention: 0.9 };
    const path = view === 'due' ? '/api/projects/1/flashcards/due' : '/api/projects/1/deck/queue';
    const reply = (cards) => json(view === 'due' ? cards : { cards, counts: DECK, reviews: cards.length, fresh: 0 });
    const there = five.filter(card => [11, 13].includes(card.id));
    const p = page({ routes: { ...Object.fromEntries(five.map(card => [`/api/ai/flashcards/${card.id}`, () => json(card)])), [path]: () => reply(there), '/api/projects/1/deck': () => json(DECK) } });
    const here = (url) => { const at = new URL(url, 'http://localhost/').pathname; const res = at === path ? reply(five) : at === '/api/projects/1/deck' ? json(DECK) : null; res?.headers.set('x-study-engine', '1'); return res; };
    p.g.setDeviceReplies((url, init, network) => { const res = p.net.mode === 'gone' ? here(url) : null; return res ? Promise.resolve(res) : network(); });
    await p.goAway();
    const open = async () => { const m = p.mount(view === 'due' ? p.h(p.g.M.GlobalFlashcardReview, { projectId: 1, onClose() { } }) : p.h(p.g.M.CardsPanel, { projectId: 1, studyNow: true })); await p.wait(400); return m; };
    const opened = await open();
    const body = p.w.document.body;
    const front = () => /card (\d+)/.exec(body.querySelector('[role="region"]')?.textContent ?? '')?.[1] ?? 'none';
    const rate = async () => { const was = front(); await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body)[2]); await p.wait(200); return was; };
    const asked = [await rate()];
    if (again) { opened.done(); await open(); }
    check(`fixture: a review (${view}${again ? ', opened again' : ''}) of the copy, with one rated and the next on the screen`, asked[0] === '9' && front() === '10' && p.sent(path, 'GET').length === 0, `${asked}, ${front()}`);
    await p.comeBack(600);
    check('...the computer is asked, and the card on the screen stays', p.sent(path, 'GET').length === 1 && front() === '10', `${p.sent(path, 'GET').length} asked, ${front()}`);
    for (let i = 0; i < 5 && ratingButtons(body).length + p.buttons(body, 'Reveal answer').length; i++) asked.push(await rate());
    check('...of those to come, only what is still due there is asked', asked.join() === '9,10,11,13', asked.join());
    const end = body.querySelector('[role="region"]')?.textContent ?? '';
    check('...and the count at the end is of those rated in it', new RegExp(`reviewed ${again ? 3 : 4} flashcards`).test(end), end.slice(0, 300));
    await p.goAway();
    await p.comeBack(600);
    check('...asked once: these cards are the computer\'s now', p.sent(path, 'GET').length === 1, `${p.sent(path, 'GET').length} asked`);
    p.close();
}
{
    // Skipped in the copy, and reviewed on the computer meanwhile. Then a copy
    // with nothing due, of a course that has two due by now.
    const five = [9, 10, 11, 12, 13].map(id => ({ ...FC, id, front: `card ${id}` }));
    const path = '/api/projects/1/flashcards/due';
    for (const [here, there] of [[five, [11, 13]], [[], [9, 10]]]) {
        const p = page({ routes: { ...Object.fromEntries(five.map(card => [`/api/ai/flashcards/${card.id}`, () => json(card)])), [path]: () => json(five.filter(card => there.includes(card.id))) } });
        p.g.setDeviceReplies((url, init, network) => { if (p.net.mode !== 'gone' || new URL(url, 'http://localhost/').pathname !== path) return network(); const res = json(here); res.headers.set('x-study-engine', '1'); return Promise.resolve(res); });
        await p.goAway();
        p.mount(p.h(p.g.M.GlobalFlashcardReview, { projectId: 1, onClose() { } }));
        await p.wait(400);
        const body = p.w.document.body;
        const said = () => body.querySelector('[role="region"]')?.textContent ?? '';
        const front = () => /card (\d+)/.exec(said())?.[1] ?? 'none';
        if (!here.length) {
            check('fixture: the copy has no card due', /No cards due/.test(said()), said().slice(0, 200));
            await p.comeBack(600);
            check('...and the two that are due on the computer come', front() === '9' && !/No cards due/.test(said()), said().slice(0, 200));
            p.close();
            continue;
        }
        const label = (b) => b.getAttribute('aria-label') ?? b.textContent.trim();
        await p.click(p.buttons(body, 'More')[0]);
        await p.click([...body.querySelectorAll('button, [role="menuitem"]')].find(b => /^Skip this card/.test(label(b))));
        await p.wait(150);
        check('fixture: the first card is skipped, the second is on the screen', front() === '10' && /1 skipped/.test(body.textContent), `${front()}; ${[...body.querySelectorAll('button')].map(label)}`);
        await p.comeBack(600);
        const undo = p.buttons(body, 'Undo the last rating')[0];
        check('...reviewed elsewhere: Undo does not bring it back', p.sent(path, 'GET').length === 1 && front() === '10' && (!undo || undo.disabled), `${front()}, undo ${!!undo} ${undo?.disabled}`);
        check('...nor is it counted as skipped', !/\d skipped/.test(body.textContent), body.textContent.slice(0, 200));
        const asked = [];
        for (let i = 0; i < 5 && ratingButtons(body).length + p.buttons(body, 'Reveal answer').length; i++) { asked.push(front()); await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body)[2]); await p.wait(200); }
        check('...and the end counts those rated', asked.join() === '10,11,13' && /reviewed 3 flashcards/.test(said()), `${asked}; ${said().slice(0, 200)}`);
        p.close();
    }
    {
        // One rated, the next skipped, and that one is gone: the step back is the rating's.
        const p = page({ routes: { ...Object.fromEntries(five.map(card => [`/api/ai/flashcards/${card.id}`, () => json(card)])), [path]: () => json([five[2]]) } });
        p.g.setDeviceReplies((url, init, network) => { if (p.net.mode !== 'gone' || new URL(url, 'http://localhost/').pathname !== path) return network(); const res = json(five.slice(0, 3)); res.headers.set('x-study-engine', '1'); return Promise.resolve(res); });
        await p.goAway();
        p.mount(p.h(p.g.M.GlobalFlashcardReview, { projectId: 1, onClose() { } }));
        await p.wait(400);
        const body = p.w.document.body;
        const front = () => /card (\d+)/.exec(body.querySelector('[role="region"]')?.textContent ?? '')?.[1] ?? 'none';
        const takenBack = () => p.sent('/api/ai/flashcards/9', 'PUT').filter(r => r.body.undo_answer).length;
        await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body)[2]); await p.wait(200);
        await p.click(p.buttons(body, 'More')[0]);
        await p.click([...body.querySelectorAll('button, [role="menuitem"]')].find(b => /^Skip this card/.test(b.getAttribute('aria-label') ?? b.textContent.trim())));
        await p.wait(150);
        await p.comeBack(600);
        check('fixture: one rated, one skipped, the third on the screen', front() === '11' && p.sent('/api/ai/flashcards/9', 'PUT').length === 1 && !takenBack(), `${front()}, ${p.sent('/api/ai/flashcards/9', 'PUT').length} sent`);
        await p.click(p.buttons(body, 'Undo the last rating')[0]);
        await p.wait(300);
        check('...Undo goes to the rated one, and takes its rating back', front() === '9' && takenBack() === 1, `${front()}, ${takenBack()} taken back`);
        p.close();
    }
    {
        // The first is reported and passed, another was reviewed on the computer meanwhile. The
        // pass taken back and the report undone, the first is rated, and counts like any other.
        const p = page({ routes: { ...Object.fromEntries(five.map(card => [`/api/ai/flashcards/${card.id}`, () => json(card)])), [path]: () => json([five[1]]) } });
        p.g.setDeviceReplies((url, init, network) => { if (p.net.mode !== 'gone' || new URL(url, 'http://localhost/').pathname !== path) return network(); const res = json(five.slice(0, 3)); res.headers.set('x-study-engine', '1'); return Promise.resolve(res); });
        await p.goAway();
        p.mount(p.h(p.g.M.GlobalFlashcardReview, { projectId: 1, onClose() { } }));
        await p.wait(400);
        const body = p.w.document.body;
        const said = () => body.querySelector('[role="region"]')?.textContent ?? '';
        const front = () => /card (\d+)/.exec(said())?.[1] ?? 'none';
        const report = (row) => p.g.act(async () => { p.g.useItemReports.getState().setReport('card:9', row && { id: 1, ref: 'card:9', reason: 'wrong', createdAt: '2026-12-03T10:00:00.000Z', undoneAt: null, rewrite: null }); });
        await report(true);
        await p.click(p.buttons(body, 'Next card')[0]);
        await p.comeBack(600);
        check('fixture: the reported card is passed, and the third is no longer due', front() === '10' && p.sent(path, 'GET').length === 1, front());
        await p.click(p.buttons(body, 'Undo the last rating')[0]);
        await p.wait(200);
        await report(null);
        const asked = [];
        for (let i = 0; i < 5 && ratingButtons(body).length + p.buttons(body, 'Reveal answer').length; i++) { asked.push(front()); await p.click(p.buttons(body, 'Reveal answer')[0]); await p.wait(); await p.click(ratingButtons(body)[2]); await p.wait(200); }
        check('...the pass taken back is that card\'s, and the end counts both that were rated', asked.join() === '9,10' && /reviewed 2 flashcards/.test(said()) && /(^|\D)2 Good/.test(said()), `${asked}; ${said().slice(0, 200)}`);
        p.close();
    }
}
{
    // Pictures are not in a download: a run under way asks no more of those cards once the computer is gone.
    const HERE = { 'terramentor.courses': JSON.stringify([{ uuid: 'c1', id: 1, name: 'Dutch', tag: 't', at: 0, size: 1 }]) };
    const shown = { front: [{ hash: 'a'.repeat(64), kind: 'image' }], back: [] };
    const run = [FC, { ...FC, id: 31, front: '', back: 'a bone', media: JSON.stringify(shown) }, { ...FC, id: 32, front: 'de trein', back: 'the train' }];
    for (const [name, storage, wants] of [['of a course kept here', HERE, ['de fiets', 'de trein']], ['with no course kept here', {}, ['de fiets', '', 'de trein']]]) {
        for (const [where, view] of [['topic', 'FlashcardView'], ['day', 'GlobalFlashcardReview']]) {
            const p = page({ storage, routes: Object.fromEntries(run.map(c => [`/api/ai/flashcards/${c.id}`, () => json(c)])) });
            const m = p.mount(p.h(p.g.M[view], { flashcards: run, fetchCards: async () => run, onClose() { }, onDelete() { } }));
            await p.wait();
            await p.goAway();
            await p.wait(60);
            const body = p.w.document.body, asked = [];
            for (let i = 0; i < 6 && !/Session complete|All caught up|reviewed/i.test(body.textContent); i++) {
                asked.push(run.find(c => c.front && body.textContent.includes(c.front))?.front ?? '');
                await p.click(p.buttons(body, 'Reveal answer')[0] ?? body.querySelector('[data-card-plate]'));
                await p.wait();
                await p.click(ratingButtons(body)[2]);
                await p.wait(60);
            }
            check(`the computer goes in a run of a ${where}, ${name}: ${wants.length} cards are asked`, asked.join('|') === wants.join('|'), `${asked.join('|')}; ${m.host.textContent.slice(0, 160)}`);
            p.close();
        }
    }
}
{
    const storage = { 'terramentor.courses': JSON.stringify([{ uuid: 'c1', id: 1, name: 'Dutch', tag: 't', at: 0, size: 1, holds: { topics: 1, lessons: 1, files: true } }]) };
    const picture = (id) => ({ ...FC, id, front: '', back: `bone ${id}`, media: JSON.stringify({ front: [{ hash: 'a'.repeat(64), kind: 'image' }], back: [] }) });
    const NEED = /waits? for your computer/;
    {
        const p = page({ storage, routes: { '/api/ai/flashcards/9': () => json(FC) } });
        const cards = [picture(41), FC].map(card => ({ key: `fc-${card.id}`, kind: 'flashcard', isNew: false, card }));
        p.g.useStore.setState({ feedCards: cards, feedLoading: false, feedExhausted: true, feedHeader: { date: '2026-12-02', stats: STATS, catchUp: { active: false, overdueLeaves: 0, projects: [] }, deadline: null }, feedScope: null, projects: [{ id: 1, name: 'Dutch', color: '#3b82f6' }] });
        const f = p.mount(p.h(p.g.M.FeedView, { breaks: { data: null } })), plates = () => p.buttons(f.host, 'Reveal answer').length;
        await p.wait();
        const seen = [plates()];
        await p.goAway();
        seen.push(plates());
        check('...and says what it waits for, in its place', NEED.test(f.host.querySelectorAll('[data-card-plate]')[0].textContent), f.host.textContent.slice(0, 200));
        await p.comeBack();
        seen.push(plates());
        await p.click(p.buttons(f.host, 'Reveal answer')[0]);
        await p.goAway();
        await p.click(f.host.querySelector('[data-card-plate]'));
        seen.push(plates());
        check('a feed page that holds a picture card: it is not asked while the computer is gone, one turned already can be turned back', seen.join() === '2,1,2,2', seen.join());
        p.close();
    }
    const topic = (total, behind = 3) => (g) => { g.useStore.setState({ feedCards: [], feedLoading: false, feedExhausted: true, feedScope: { kind: 'node', id: 5 }, feedTopicCards: { nodeIds: [5], total, waiting: 0, missed: [], behind } }); return [g.M.FeedView, { studyNodeId: 5, breaks: { data: null } }]; };
    for (const [what, path, said, view, title = /The cards left here wait for your computer/, not = /Study ahead|Waiting for your feed|on its own day/] of [
        ['a topic', '', {}, topic(0)],
        ['a topic with word cards for another day', '', {}, topic(2)], ['a topic with no picture', '', {}, topic(2, 0), /No card of this topic is due today/, /wait for your computer|Waiting for your feed/],
        ['a deck', '/api/projects/1/deck', { project: { id: 1, name: 'Bones', kind: 'deck' }, totals: { new: 3, learning: 0, young: 0, mature: 0, cards: 3 }, askable: 0, behind: 3, dueReviews: 0, newAvailable: 0, newRemaining: 0, newPerDay: 20, introducedToday: 0, reviewed: 0, seen: 0, forecast: { days: [], beyond: 0 }, stages: [], matureDays: 21, desiredRetention: 0.9 }, (g) => [g.M.CardsPanel, { projectId: 1 }]],
    ]) {
        const p = page({ storage });
        p.g.setDeviceReplies((url, init, network) => { if (p.net.mode !== 'gone' || new URL(url, 'http://localhost/').pathname !== path) return network(); const res = json(said); res.headers.set('x-study-engine', '1'); return Promise.resolve(res); });
        await p.goAway();
        const m = p.mount(p.h(...view(p.g)));
        await p.wait();
        const text = m.host.textContent;
        check(`${what} says what its cards of today wait for, and offers none`, title.test(text) && !not.test(text), text.slice(0, 200));
        p.close();
    }
    {
        // The whole topic asks with pictures: the run under way stays, with its own end.
        const cards = [picture(51), picture(52)];
        const p = page({ storage, routes: { '/api/ai/flashcards/5': () => json(cards), '/api/ai/quizzes/5': () => json([]), '/api/ai/flashcards/51': () => json(cards[0]) } });
        const m = p.mount(p.h(p.g.M.StudyTools, { nodeId: 5, topicTitle: 'Bones' }));
        await p.wait();
        await p.click(p.buttons(m.host, 'Study')[0] ?? [...m.host.querySelectorAll('button')].find(b => /^(Study|Practise)/.test(b.textContent.trim())));
        await p.wait();
        const body = p.w.document.body;
        await p.click(p.buttons(body, 'Reveal answer')[0] ?? body.querySelector('[data-card-plate]'));
        await p.wait();
        const before = ratingButtons(body).length;
        await p.goAway();
        const after = ratingButtons(body).length;
        await p.click(ratingButtons(body)[0]);
        await p.wait(60);
        check('the computer goes in a run of pictures alone: the card on the screen is missed, and does not come back', before === 4 && after === 4 && /Session complete/.test(body.textContent) && NEED.test(body.textContent) && p.kept().length === 1, `${before} ${after}; ${body.textContent.slice(0, 200)}`);
        p.close();
    }
    for (const view of ['FlashcardView', 'GlobalFlashcardReview']) for (const [what, run, first, now = ''] of [
        ['as a rating is on its way', [FC, picture(71), { ...FC, id: 72, front: 'de trein' }], 2],
        ['with a missed picture still to come back', [picture(71), FC, { ...FC, id: 72, front: 'de trein' }], 0],
        ...(view === 'FlashcardView' ? [['with a missed one that has words by now', [picture(71), FC], 0, 'het huis']] : []),
    ]) {
        const ladder = { ...picture(71), front: now, state: 3, lapses: 1, last_reviewed: new Date().toISOString(), next_review: new Date(Date.now() + 60_000).toISOString() };
        let fail = null;
        const routes = Object.fromEntries(run.map(c => [`/api/ai/flashcards/${c.id}`, () => json(c.id === 71 ? ladder : c)]));
        if (first === 2) routes['/api/ai/flashcards/9'] = () => new Promise((_, no) => { fail = () => no(new TypeError('Failed to fetch')); });
        const p = page({ storage, routes });
        p.mount(p.h(p.g.M[view], { flashcards: run, fetchCards: async () => run, onClose() { }, onDelete() { } }));
        await p.wait();
        const body = p.w.document.body, asked = [];
        const rate = async (n) => {
            asked.push(run.find(c => c.front && body.textContent.includes(c.front))?.id ?? 71);
            await p.click(p.buttons(body, 'Reveal answer')[0] ?? body.querySelector('[data-card-plate]'));
            await p.wait();
            await p.click(ratingButtons(body)[n]);
            await p.wait(60);
        };
        await rate(first);
        await p.goAway();
        fail?.();
        for (let i = 0; i < 100 && !ratingButtons(body).some(b => !b.disabled) && !p.buttons(body, 'Reveal answer').length && !/Session complete/.test(body.textContent); i++) await p.wait(100);
        await p.wait();
        for (let i = 0; i < 6 && !/Session complete/.test(body.textContent); i++) await rate(2);
        check(`${view}: the computer goes ${what}, and no picture is asked`, asked.join() === (now ? '71,9,71' : first ? '9,72' : '71,9,72') && /Session complete/.test(body.textContent) && /wait for your computer/.test(body.textContent) === !!first, `${asked}; ${body.textContent.slice(0, 200)}`);
        p.close();
    }
    {
        const cards = [picture(71), picture(73), FC], p = page({ storage, routes: Object.fromEntries([picture(71), picture(73), FC].map(c => [`/api/ai/flashcards/${c.id}`, () => json(c)])) });
        p.mount(p.h(p.g.M.GlobalFlashcardReview, { fetchCards: async () => cards, onClose() { } }));
        await p.wait();
        const body = p.w.document.body, stays = [], look = async () => { await p.wait(60); stays.push(!/de fiets|Session complete/.test(body.textContent)); };
        const press = async (words) => { await p.click(p.buttons(body, words)[0]); await p.wait(60); };
        await p.g.act(async () => { p.g.useItemReports.getState().setReport('card:71', { id: 1, ref: 'card:71', reason: 'wrong', createdAt: '2026-12-03T10:00:00.000Z', undoneAt: null, rewrite: null }); });
        await press('Next card');
        await p.goAway();
        await look();
        await press('Reveal answer');
        await p.click(ratingButtons(body)[2]);
        await look();
        await press('Undo the last rating');
        await p.g.act(async () => { p.w.document.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true })); });
        await look();
        check('the computer goes after a picture card was passed: the one on the screen stays, also when an undo brings it back and it is turned again', stays.join() === 'true,false,true' && !ratingButtons(body).some(b => b.tabIndex === 0), `${stays}; ${body.textContent.slice(0, 200)}`);
        p.close();
    }
    for (const [what, fetched, wants] of [['of nothing', [], 0], ['with one picture card missed', [picture(61)], 1]]) {
        const p = page({ storage, routes: { '/api/ai/flashcards/61': () => json(picture(61)) } });
        p.mount(p.h(p.g.M.GlobalFlashcardReview, { fetchCards: async () => fetched, onClose() { } }));
        await p.wait();
        const body = p.w.document.body;
        for (let i = 0; i < 6 && ratingButtons(body).length + p.buttons(body, 'Reveal answer').length; i++) {
            await p.click(p.buttons(body, 'Reveal answer')[0]);
            await p.wait();
            await p.click(ratingButtons(body)[i ? 2 : 0]);
            await p.wait(60);
        }
        const offered = () => [...body.querySelectorAll('button')].filter(b => /you missed/.test(b.textContent)).length;
        const online = offered();
        await p.goAway();
        check(`a session ${what}: without the computer nothing says that all is up to date, nor offers a picture`, online === wants && offered() === 0 && !/up to date/.test(body.textContent) && (wants > 0 || NEED.test(body.textContent)), `${online} ${offered()}; ${body.textContent.slice(0, 260)}`);
        p.close();
    }
}
{
    // The end of the stream of every course: a device with some of them does not say that there is nothing left.
    const LEFT = "That's everything for now — come back later or open a course to go deeper.";
    const HERE = "That's everything for now from the courses on this device. Your other courses are on your computer.";
    const notice = (message) => ({ key: 'notice-clear', kind: 'notice', message });
    for (const [what, stats, cards, says] of [
        ['with every course', STATS, [LCARD], LEFT],
        ['with some of the courses', null, [LCARD], HERE],
        ['with some of the courses, and a notice that says it', null, [notice(HERE)], HERE],
        ['with every course, and a notice that says it', STATS, [notice(LEFT)], LEFT],
        ['with every course again, after this device said its own', STATS, [notice(HERE)], HERE],
        ['on a day off, which has its own words', null, [notice('Nothing is planned and your reviews wait.')], undefined],
    ]) {
        const p = page();
        p.g.useStore.setState({ feedCards: cards, feedLoading: false, feedExhausted: true, feedHeader: { date: '2026-12-02', stats, catchUp: { active: false, overdueLeaves: 0, projects: [] }, deadline: null }, feedScope: null, projects: [{ id: 1, name: 'Dutch', color: '#3b82f6', kind: 'curriculum', status: 'active' }], projectsLoaded: true });
        const f = p.mount(p.h(p.g.M.FeedView, { breaks: { data: null } }));
        await p.wait();
        const lines = f.host.textContent.match(/That's everything for now[^.]*\.(?: Your other courses are on your computer\.)?/g) ?? [];
        check(`the home feed's end, ${what}: ${says ? 'said once, and of what is here' : 'nothing more is said'}`, lines.length === (says ? 1 : 0) && lines[0] === says, JSON.stringify(lines));
        p.close();
    }
}
{
    // What the screen has may be older than what the computer has: another
    // field of it was changed there meanwhile.
    const LINK = { id: 3, node_id: 5, title: 'A grammar', url: 'https://example.org/a', type: 'article', position: 0, completed: 0 };
    const p = page({ routes: { '/api/resources/3': (_, body) => json({ ...LINK, ...body }), '/api/ai/flashcards/9': (_, body) => json({ ...FC, ...body }) } });
    p.g.act(() => p.g.useStore.setState({ resources: [LINK] }));
    const list = p.mount(p.h(p.g.M.ResourceList, { nodeId: 5 }));
    await p.wait();
    await p.click(p.buttons(list.host, 'Edit')[0]);
    p.typeInto([...list.host.querySelectorAll('input')].find(i => i.value === LINK.title), 'A better grammar');
    await p.click(p.buttons(list.host, 'Save')[0]);
    await p.wait();
    const put = p.sent('/api/resources/3', 'PUT');
    const opens = [];
    for (const [text, settings] of [['Lenses', {}], ['https://optics.example', {}], ['https://optics.example', { lesson_reads_links: 'false' }], ['https://optics.example', { ai_enabled: 'false' }]]) {
        p.net.routes['/api/settings'] = () => json(settings);
        for (const typed of ['', text]) { p.typeInto(list.host.querySelector('input[placeholder^="Paste"]'), typed); await p.wait(); }
        opens.push(list.host.textContent.includes('opens this page once'));
    }
    check('a link typed is said to be opened, and only where it is', opens.join() === 'false,true,false,false', opens.join());
    check('a link renamed: its new name is sent, not the address and kind the screen had', put.length === 1 && JSON.stringify(put[0].body) === '{"title":"A better grammar"}', JSON.stringify(put.map(r => r.body)));
    list.done();
    p.mount(p.h(p.g.M.FlashcardEditor, { card: FC, onClose() { }, onSaved() { }, onDeleted() { } }));
    await p.wait();
    p.typeInto([...p.w.document.querySelectorAll('textarea')].find(i => i.value === FC.back), 'the bike');
    await p.click(p.buttons(p.w.document.body, 'Save')[0]);
    await p.wait();
    const card = p.sent('/api/ai/flashcards/9', 'PUT');
    check('an answer rewritten: it is sent, not the question the screen had', card.length === 1 && JSON.stringify(card[0].body) === '{"back":"the bike"}', JSON.stringify(card.map(r => r.body)));
    p.close();
}

finish();
