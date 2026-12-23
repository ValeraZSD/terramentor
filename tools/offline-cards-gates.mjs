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
 * - a review of a downloaded course asks the computer, once that is back, which
 *   cards are still due; an edit sends only what it changed.
 *
 * The page is tools/lib/answerPage.mjs, which also says what --root is for.
 */
import {
    finish, check, json, gone, KEPT, MAY_CLOSE, KEEP_OPEN, SAVED, LINE, QCARD, LCARD, CONSUME, STATS,
    diskOf, page, feedCard
} from './lib/answerPage.mjs';

// Our own words for the states.
const RATINGS_KEPT = /ratings kept on this device\. you can close this page\. they're sent once your computer is on and this page is open/i;
const RATINGS_SAVED = /ratings saved on your computer/i;
// The note's colour and icon. "You can close this page" and "keep it open" ask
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
const ticked = (host) => !!host.querySelector('[aria-label="Done"]');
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
    check('one refused before does not make the next answer, which is stored, unsaved', p.toasts().some(m => /failed to save/i.test(m)) && MAY_CLOSE.test(c.host.textContent) && !KEEP_OPEN.test(c.host.textContent), `${p.toasts().join(' | ')}; ${c.host.textContent.slice(-160)}`);
    check('...nor keeps a new build of the app from loading', p.g.canReloadNow());
    p.close();
}
{
    // A rating that waited is refused when it is sent at last: its card was
    // deleted on the computer meanwhile. Nothing on it may look saved.
    for (const away of [false, true]) {
        let says = 200;
        const p = page({ routes: { '/api/ai/flashcards/9': () => (says === 200 ? json(FC) : json({ error: 'Card not found' }, says)) } });
        p.g.act(() => p.g.useStore.setState({ feedCards: [FCARD] }));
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
        if (away) c.done();
        says = 404;
        await p.comeBack();
        if (away) { c = card(); await p.wait(); }
        check('a rating refused in the end is said, once', p.toasts().filter(m => /failed to save/i.test(m)).length === 1, p.toasts().join(' | '));
        check('...and its card has no tick', !ticked(c.host) && !p.g.useStore.getState().feedDone[FCARD.key]);
        if (!away) {
            check('...no word on when it comes back, and nothing to undo', !/coming back|next review/i.test(c.host.textContent) && p.buttons(c.host, 'Undo').length === 0, c.host.textContent.slice(-200));
            check('...it can be rated again', ratingButtons(c.host).length === 4 && ratingButtons(c.host).every(b => !b.disabled));
            check('...and the copy the rating put further down is gone', stream() === 1, `${stream()} in the stream`);
        }
        p.close();
    }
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
    const said = p.toasts().filter(m => /failed to save/i.test(m)).length;
    await p.comeBack();
    check('...this tab says so too, and does not ask the server again', said >= 1 && p.toasts().filter(m => /failed to save/i.test(m)).length === said && p.sent('/api/ai/flashcards/9', 'PUT').length === 0 && p.sent(CONSUME).length === 0,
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
        says = 404;
        await p.comeBack(800);
        if (firstSaved) check('the copy\'s rating is refused: the copy is open again, and the card above keeps its own, and its tick', state() === `${both} / ${FCARD.key} / 1 / 1` && ticked(of(FCARD.key)), state());
        else check('both are refused: the card is open again, its copy is gone and neither is counted', state() === `${FCARD.key} /  / 0 / 0` && !ticked(of(FCARD.key)), state());
        p.close();
    }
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
            check('...the computer refuses one: the review does not call the ratings saved', p.toasts().some(m => /failed to save/i.test(m)) && !KEPT.test(words()) && !SAVED.test(words()), `${p.toasts().join(' | ')}; ${words().slice(-200)}`);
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
    check('fixture: a rating the computer is slow with is kept', p.kept().length === 1 && /ratings kept on this device/i.test(words()) && /de stoel/.test(words()), words().slice(-200));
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
    check(`fixture: the first of two ratings waits, the last was ${last}`, p.kept().filter(a => a.kind === 'rating').length === 1 && /ratings kept on this device/i.test(words()), `${JSON.stringify(p.kept().map(a => a.kind))}; ${words().slice(-200)}`);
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
    check('...the card is asked again, with no word on what is saved', /How well did you know this/.test(p.w.document.body.textContent) && !/kept on this device|saved yet/i.test(p.w.document.body.textContent), p.w.document.body.textContent.slice(-200));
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
    const DECK = { project: { id: 1, name: 'Dutch', color: '#3b82f6', icon: '', kind: 'deck', description: '' }, totals: { new: 0, learning: 0, young: 5, mature: 0, relearning: 0, cards: 5 }, dueReviews: 5, newAvailable: 0, newRemaining: 0, newPerDay: 20, introducedToday: 0, reviewed: 5, lapsed: 0, seen: 5, forecast: { days: [], beyond: 0 }, stages: [], matureDays: 21, currentStageId: null, desiredRetention: 0.9 };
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
    ]) {
        const p = page();
        p.g.useStore.setState({ feedCards: cards, feedLoading: false, feedExhausted: true, feedHeader: { date: '2026-12-02', stats, catchUp: { active: false, overdueLeaves: 0, projects: [] }, deadline: null }, feedScope: null, projects: [{ id: 1, name: 'Dutch', color: '#3b82f6', kind: 'curriculum', status: 'active' }], projectsLoaded: true });
        const f = p.mount(p.h(p.g.M.FeedView));
        await p.wait();
        const lines = f.host.textContent.match(/That's everything for now[^.]*\.(?: Your other courses are on your computer\.)?/g) ?? [];
        check(`the home feed's end, ${what}: said once, and of what is here`, lines.length === 1 && lines[0] === says, JSON.stringify(lines));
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
