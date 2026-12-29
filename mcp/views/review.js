// mcp/views/review.js — a card review session in the host's window.
//
// The app's review session (ReviewSession, useReviewQueue) in a smaller frame.
// The back stays on the server until the answer is revealed, ratings are the
// app scheduler's, and a card rated Again comes back in the same session.
(() => {
    const { h, icon, t, dirOf, own, mount, showError, textOf, callTool, tellModel } = TM;

    const RATINGS = [['again', 'Again'], ['hard', 'Hard'], ['good', 'Good'], ['easy', 'Easy']];
    const state = {
        sitting: null,
        phase: 'waiting',
        view: null,
        busy: false,
        notice: '',
        told: false,
        project: '',
    };

    TM.start({ name: 'terramentor-card-review', onToolResult });
    render();

    function onToolResult(result) {
        const meta = (result && result._meta) || {};
        TM.setAppLanguage(meta['terramentor/language']);
        const sitting = meta['terramentor/sitting'];
        if (typeof sitting !== 'string' || !sitting) {
            state.phase = meta['terramentor/nothing'] === 'no_cards' ? 'empty' : 'message';
            state.message = textOf(result);
            return render();
        }
        if (sitting === state.sitting) return;
        state.sitting = sitting;
        state.phase = 'loading';
        render();
        run('review_next', {});
    }

    async function run(tool, args) {
        if (state.busy) return;
        state.busy = true;
        try {
            let view = await callTool(tool, { sitting: state.sitting, ...args });
            // A rating's answer is the rating; the next card is asked for at once.
            if (tool === 'review_rate') view = await callTool('review_next', { sitting: state.sitting });
            if (tool === 'review_undo' && view.undone === false) {
                state.notice = view.reason === 'deleted'
                    ? t('This card has been deleted since, so that rating stays.')
                    : t('This card was reviewed again since, so that rating stays.');
                view = await callTool('review_next', { sitting: state.sitting });
            }
            state.view = view;
            // The finished session has no card to name its course; keep the last one's.
            if (view.card && view.card.project) state.project = view.card.project;
            state.phase = view.done ? 'done' : 'card';
            // An Undo after the end reopens the session: what the model was
            // told is one rating out of date, so it hears the counts now and
            // again when the session ends.
            if (tool === 'review_undo' && view.undone === true && state.told && !view.done) {
                state.told = false;
                tellModel(`The learner took back their last rating and is reviewing again: ${view.rated} rating${view.rated === 1 ? '' : 's'} so far, `
                    + `${finished(view)} of ${view.total} cards done.`,
                { rated: view.rated, reviewed: finished(view), total: view.total, done: false });
            }
            if (view.done && !state.told) {
                state.told = true;
                tellModel(`The learner finished the card review: ${view.rated} rating${view.rated === 1 ? '' : 's'}, `
                    + `${finished(view)} of ${view.total} cards done${view.waiting ? `, ${view.waiting.count} still being learned` : ''}. Terramentor scheduled each card.`,
                { rated: view.rated, reviewed: finished(view), total: view.total });
            }
        } catch (err) {
            state.notice = String((err && err.message) || err);
        } finally {
            state.busy = false;
        }
        render();
    }

    const reveal = () => state.view && state.view.card && !state.view.revealed && run('review_reveal', { presentationId: state.view.card.presentationId });
    const rate = (rating) => state.view && state.view.revealed && run('review_rate', { presentationId: state.view.card.presentationId, rating });
    const undo = () => state.view && state.view.undoable && run('review_undo', { presentationId: state.view.undoable });

    // The app's keys: Space reveals, 1–4 rate, Z or Ctrl+Z takes the last rating back.
    document.addEventListener('keydown', (e) => {
        if (e.altKey || state.busy || !state.view || (state.phase !== 'card' && state.phase !== 'done')) return;
        if (e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
        if (e.ctrlKey || e.metaKey || state.phase !== 'card') return;
        // Space on a focused button presses that button (Undo), not the shortcut.
        const onOtherButton = e.target.closest && e.target.closest('button') && e.target.dataset.focus !== 'reveal';
        if (e.key === ' ' && !state.view.revealed) { if (!onOtherButton) { e.preventDefault(); reveal(); } }
        else if (/^[1-4]$/.test(e.key) && state.view.revealed) { e.preventDefault(); rate(RATINGS[Number(e.key) - 1][0]); }
    });

    function progress(v) {
        const bar = h('div', { class: 'bar', role: 'progressbar', 'aria-label': t('Flashcard Review'), 'aria-valuemin': 0, 'aria-valuemax': v.total, 'aria-valuenow': v.reviewed }, h('div', { class: 'bar-fill' }));
        bar.firstChild.style.setProperty('width', `${v.total ? (v.reviewed / v.total) * 100 : 0}%`);
        return bar;
    }

    function header(v) {
        const course = (v && v.card && v.card.project) || state.project;
        return h('header', { class: 'head head-row' },
            h('div', {},
                h('p', { class: 'eyebrow' }, t('Flashcard Review')),
                course ? h('h1', { class: 'title' }, own(course)) : null),
            h('div', { class: 'head-side' },
                v ? h('span', { class: 'muted' }, `${v.reviewed}/${v.total}`) : null,
                // As in the app's own review: a worded button, there only
                // while a rating can be taken back, never a greyed icon.
                v && v.undoable ? h('button', {
                    type: 'button', class: 'button with-icon', 'data-focus': 'undo', disabled: state.busy,
                    'aria-label': t('Undo the last rating'), title: `${t('Undo the last rating')} (Z)`, onClick: undo,
                }, icon('undo'), h('span', {}, t('Undo'))) : null));
    }

    function cardScreen(v) {
        const c = v.card;
        const notice = state.notice ? h('p', { class: 'notice', role: 'status', dir: dirOf(state.notice) }, state.notice) : null;
        state.notice = '';
        return [
            header(v),
            progress(v),
            notice,
            h('section', { class: 'card', tabindex: -1, 'data-autofocus': '' },
                h('p', { class: 'eyebrow' }, c.topic ? own(c.topic) : t('Question')),
                h('p', { class: 'card-front', dir: dirOf(c.front) }, c.front),
                c.extraFront ? h('p', { class: 'muted', dir: dirOf(c.extraFront) }, c.extraFront) : null,
                c.hasMedia ? h('p', { class: 'notice', dir: 'ltr' }, 'This card has a picture or sound, which only Terramentor plays.') : null,
                v.revealed ? h('hr', { class: 'rule' }) : null,
                v.revealed ? h('p', { class: 'card-back', dir: dirOf(c.back) }, c.back) : null,
                v.revealed && c.extra ? h('p', { class: 'muted', dir: dirOf(c.extra) }, c.extra) : null),
            v.revealed
                ? h('section', { class: 'rate' },
                    h('p', { class: 'muted center' }, t('How well did you know this?')),
                    h('div', { class: 'ratings' }, RATINGS.map(([key, label], i) => h('button', {
                        type: 'button', class: `button rating rating-${key}`, 'data-focus': `rate-${key}`, disabled: state.busy,
                        title: `${t(label)} (${i + 1})`, onClick: () => rate(key),
                    }, h('span', {}, t(label)), h('span', { class: 'hint' }, said((v.gaps || v.intervals || {})[key], gapInWords))))))
                : h('footer', { class: 'actions single' },
                    h('button', { type: 'button', class: 'button primary wide', 'data-focus': 'reveal', disabled: state.busy, title: `${t('Reveal answer')} (Space)`, onClick: reveal }, t('Reveal answer'))),
        ];
    }

    // The view and the app can be of different versions: the connector runs on
    // through an update of the app. An older app sends an interval as text and
    // no `finished`.
    const said = (gap, inWords) => (gap && typeof gap === 'object' ? inWords(gap) : gap || '');
    const finished = (v) => v.finished ?? v.reviewed;

    /** The view's language for Intl, in the Western digits every {{count}} uses (Persian would bring its own). */
    const intlTag = () => `${document.documentElement.lang || 'en'}-u-nu-latn`;

    /** "2 months" under a rating, "in 9 minutes" in a sentence: the app's own words (src/utils/comesBack.ts), in the view's language. */
    function gapInWords({ n, unit }) {
        return new Intl.NumberFormat(intlTag(), { style: 'unit', unit: unit.slice(0, -1), unitDisplay: 'long' }).format(n);
    }
    function comesBackIn({ n, unit }) {
        return new Intl.RelativeTimeFormat(intlTag(), { numeric: 'always' }).format(n, unit);
    }

    function doneScreen(v) {
        const notice = state.notice ? h('p', { class: 'notice', role: 'status', dir: dirOf(state.notice) }, state.notice) : null;
        state.notice = '';
        return [
            header(v),
            progress(v),
            notice,
            h('section', { class: 'outcome is-pass', tabindex: -1, 'data-autofocus': '' },
                h('span', { class: 'outcome-mark', 'aria-hidden': 'true' }, icon('check')),
                h('div', {},
                    h('h2', { class: 'outcome-title' }, t('Session complete')),
                    // Cards finished, not ratings: a card rated Again comes back and is rated twice.
                    finished(v) > 0 ? h('p', {}, t('You reviewed {{count}} flashcards', { count: finished(v) })) : null,
                    v.waiting ? h('p', { class: 'muted' }, t('{{count}} cards are still being learned and come back {{readyIn}}.', { count: v.waiting.count, readyIn: said(v.waiting.readyInGap || v.waiting.readyIn, comesBackIn) })) : null)),
            v.waiting
                ? h('footer', { class: 'actions single' },
                    h('button', { type: 'button', class: 'button', 'data-focus': 'anyway', disabled: state.busy, onClick: () => { state.told = false; run('review_next', { anyway: true }); } }, t('Show them now anyway', { count: v.waiting.count })))
                : null,
        ];
    }

    function render() {
        switch (state.phase) {
            case 'waiting':
            case 'loading':
                if (state.notice) { const n = state.notice; state.notice = ''; return showError(n); }
                return mount(h('p', { class: 'muted loading' }, t('Loading…')));
            case 'empty':
                return mount(h('header', { class: 'head' }, h('p', { class: 'eyebrow' }, t('Flashcard Review')), h('h1', { class: 'title', tabindex: -1, 'data-autofocus': '' }, t('No cards due'))),
                    h('p', { class: 'muted', dir: dirOf(state.message) }, state.message || ''));
            case 'message':
                return mount(h('header', { class: 'head' }, h('p', { class: 'eyebrow' }, t('Flashcard Review'))), h('p', { class: 'notice', tabindex: -1, 'data-autofocus': '', dir: dirOf(state.message) }, state.message || ''));
            case 'done':
                return mount(...doneScreen(state.view));
            default:
                return mount(...cardScreen(state.view));
        }
    }
})();
