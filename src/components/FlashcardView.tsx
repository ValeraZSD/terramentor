import { useState, useRef, useEffect } from 'react';
import { api } from '../api';
import { useStore } from '../store';
import { focusIsLost } from '../utils/a11y';
import { Flashcard } from '../types';
import { parseCardMedia } from './CardMedia';
import CardFace from './CardFace';
import FlashcardEditor from './FlashcardEditor';
import { ArrowLeft, ThumbsUp, Pencil, Undo2 } from 'lucide-react';
import { Button } from './ui/Button';
import ProgressBar from './ui/ProgressBar';
import { useReviewQueue } from '../hooks/useReviewQueue';
import { useFlashcardKeys } from '../hooks/useFlashcardKeys';
import { useStudyClock } from '../hooks/useStudyClock';
import { computeNextInterval, requeueAt, isCardGone, retryOrNew, keepsItsDate, ReviewRating, UnsentRating } from '../utils/srs';
import { whyRatingStays } from './flashcards/ratingStays';
import { gapInWords } from '../utils/comesBack';
import { useProjectRetention } from '../utils/projectRetention';
import { useTranslation } from 'react-i18next';
import { dayLabel } from '../utils/locale';
import { RATING_ORDER, RATING_STYLES } from './flashcards/ratingStyles';
import { cx } from './ui/vocabulary';
import { RatingButton } from './flashcards/RatingButton';
import SessionAnswers from './flashcards/SessionAnswers';
import { answeredCards, type SessionAnswer } from './flashcards/answeredCards';
import { useConfirmPress } from '../hooks/useConfirmPress';
import { useServerDown } from '../hooks/useServerDown';
import { RateLaterNote } from './ConnectionLine';
import { lostWithServer, serverDown } from '../utils/serverReach';

interface Props {
    flashcards: Flashcard[];
    onClose: () => void;
    onDelete: (id: number) => void;
}

export default function FlashcardView({ flashcards: given, onClose, onDelete }: Props) {
    // The run's cards, fixed as it opens: the queue counts by position, and the
    // caller takes a deleted card out of its own list, which would move every
    // card after it up one and skip the next.
    const [flashcards, setFlashcards] = useState(given);
    /** Deleted on the way: they stay in the run's list and are not counted as reviewed. */
    const [removed, setRemoved] = useState<number[]>([]);
    /** The same by card, for a second run: the caller's list may still hold them. */
    const gone = useRef(new Set<number>());
    /** Every answer given, for the counts and lists the run ends on. */
    const [answers, setAnswers] = useState<SessionAnswer[]>([]);
    const answer = (rating: ReviewRating, keptDate = false) => setAnswers(all => [...all, { id: all.length, index: queue.index, rating, keptDate }]);
    const { t } = useTranslation();
    const queue = useReviewQueue(flashcards.length);
    /**
     * The scheduler state each rated card had before its rating, so the step can
     * be taken back. Same mechanism as the full review session — a mis-tap must
     * not be permanent on one surface and recoverable on the other, and for the
     * same reason it is a STACK rather than a map keyed by card index: with
     * (re)learning steps a card is rated more than once per session, and a map
     * lets the second snapshot overwrite the first.
     */
    // `snapshot: null` = a rating that wrote nothing (a card you knew before
    // its day), so undoing it only steps back.
    const undoSnapshots = useRef<{ index: number; snapshot: Record<string, unknown> | null }[]>([]);
    const [undoing, setUndoing] = useState(false);
    const addToast = useStore(s => s.addToast);
    /**
     * A rating or an undo is on its way to the server. A REF, not state: two
     * presses inside one frame (a double click, a key and a click) both run
     * before a re-render, and both would read a `saving` state as false.
     */
    const writing = useRef(false);
    /** The rating write that failed, resent as-is if the same card gets the same rating (`retryOrNew`). */
    const unsent = useRef<UnsentRating | null>(null);
    const [saving, setSaving] = useState(false);
    // Ratings are not kept for later while the computer is gone: a rating
    // carries the card's next state, and sent later it could write over a
    // review done on the computer meanwhile.
    const down = useServerDown();
    const [editing, setEditing] = useState(false);
    const [edits, setEdits] = useState<Record<number, Flashcard>>({});
    const stored = flashcards[queue.index];
    // A card edited in this session is shown as edited without a reload —
    // `flashcards` is owned by the caller and only refetched when the session
    // closes, so the local override is what keeps the card on screen honest.
    const currentCard = stored ? { ...stored, ...(edits[stored.id] ?? {}) } : stored;
    // A topic's cards belong to the course open in the panel.
    const projectId = useStore(s => s.currentProjectId);
    const retention = useProjectRetention(projectId);
    const media = parseCardMedia(currentCard?.media);
    const confirmRate = useConfirmPress<ReviewRating>(`${currentCard?.id}:${queue.flipped}`);
    // A card not due yet offers two outcomes, not four: Hard, Good and Easy
    // would all keep its date, so three tiles saying the same thing become one
    // "Knew it" (a Good). Keys 2-4 press it; 1 is Again.
    const notDueYet = !!currentCard && keepsItsDate(currentCard, 'good');
    const ratings: ReviewRating[] = notDueYet ? ['again', 'good'] : RATING_ORDER;
    // A run through one topic's cards is a session like the full review: it
    // owns the study clock, including while one of its cards is being edited.
    useStudyClock(
        currentCard && !queue.isComplete && queue.waitingUntil === null ? { nodeId: currentCard.node_id, activity: 'cards' } : null,
        { layer: 'session' },
    );

    /**
     * The server no longer has this card: out of the run and out of Undo. It is
     * still in `flashcards` (indices must stay stable), so a step back to it
     * would offer to restore a row that is not there. The other cards' steps
     * stay. The caller owns the list and its own bookkeeping.
     */
    const dropCard = (...cards: number[]) => {
        for (const index of cards) { gone.current.add(flashcards[index].id); onDelete(flashcards[index].id); }
        setRemoved(all => [...all, ...cards]);
        undoSnapshots.current = undoSnapshots.current.filter(s => !cards.includes(s.index));
        queue.drop(...cards);
    };

    const handleRate = async (rating: ReviewRating) => {
        if (!currentCard || queue.isComplete || writing.current) return;
        // Decided at the press, not at the render: a card can fall due between
        // the flip and the press, and a due card is reviewed and written, so
        // its "Knew it" is then a Good like any other.
        if (keepsItsDate(currentCard, rating)) {
            undoSnapshots.current.push({ index: queue.index, snapshot: null });
            answer(rating, true);
            queue.advance(null);
            return;
        }
        // A rating that writes needs the computer (greyed out while it is gone).
        if (serverDown()) return;
        writing.current = true;
        setSaving(true);
        try {
            // Built inside the try: a card whose stored state the scheduler
            // cannot read throws here, and outside it the lock stayed on for
            // the rest of the session.
            const { update, snapshot } = retryOrNew(unsent, currentCard, rating, retention);
            const saved = await api.updateFlashcard(currentCard.id, update);
            unsent.current = null;
            // The saved row is folded into `edits` for the same reason the
            // session surface keeps its array in step: a card on a (re)learning
            // ladder is rated again in this same session, and computing that
            // second rating from the pre-review state would restart the ladder.
            // `edits` is already the local-override layer `currentCard` reads.
            setEdits(prev => ({ ...prev, [currentCard.id]: { ...currentCard, ...saved } }));
            // Only a rating the server took moves the session, and only it gets
            // an undo. A failed one does not advance, or a session could end
            // "all reviewed" over ratings that were never stored; the card
            // stays on screen to be rated again, as in the full session.
            undoSnapshots.current.push({ index: queue.index, snapshot });
            answer(rating);
            queue.advance(requeueAt(update));
        } catch (e: any) {
            // Deleted in another window or on another device since this run
            // opened: rating it again can never work, so the run goes on.
            if (isCardGone(e)) {
                unsent.current = null;
                dropCard(queue.index);
                addToast('info', t("Flashcard deleted"));
                return;
            }
            // The computer is gone: the line under the header says so and the
            // ratings grey out until it answers. No toast per press.
            if (!(await lostWithServer(e))) addToast('error', t("Failed to update card"), e?.message);
        } finally {
            writing.current = false;
            setSaving(false);
        }
    };

    /** Put the previous card's schedule back and return to it. */
    const handleUndo = async () => {
        // Undo writes too: greyed while the computer is gone, like the ratings.
        if (writing.current || !queue.canGoBack || serverDown()) return;
        const step = undoSnapshots.current[undoSnapshots.current.length - 1];
        if (!step) return;
        const card = flashcards[step.index];
        writing.current = true;
        setUndoing(true);
        try {
            if (card && step.snapshot) {
                const restored = await api.updateFlashcard(card.id, step.snapshot as Partial<Flashcard>);
                setEdits(prev => ({ ...prev, [card.id]: { ...card, ...(prev[card.id] ?? {}), ...restored } }));
            }
            // Popped after the write lands, so a failed restore leaves the step
            // on the stack and the screen honest.
            undoSnapshots.current.pop();
            setAnswers(all => { const last = all.map(a => a.index).lastIndexOf(step.index); return all.filter((_, i) => i !== last); });
            queue.back();
        } catch (e: any) {
            const stays = whyRatingStays(e);
            if (isCardGone(e)) {
                // Deleted since it was rated, in another tab or on another
                // device: nothing to give back, so the card leaves the run.
                dropCard(step.index);
                addToast('info', t("Flashcard deleted"), stays ? t(stays) : undefined);
            } else if (stays) {
                // Rated again since, in another tab or on another device: that
                // rating stands and this one can no longer be taken back, so
                // the step leaves the undo stack — the one before it still undoes.
                undoSnapshots.current.pop();
                queue.forgetLast();
                addToast('error', t("Couldn't undo that"), t(stays));
            } else {
                addToast('error', t("Couldn't undo that"), e?.message);
            }
        } finally {
            writing.current = false;
            setUndoing(false);
        }
    };

    // Focus follows the run for a keyboard, as in the review session: the flip
    // takes away the Reveal button that held it, so it moves to the ratings,
    // and a rating brings the next card's Reveal button. Only from where the
    // run left it, never out of a control the learner moved to.
    const revealRef = useRef<HTMLButtonElement>(null);
    const ratingsRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const active = document.activeElement;
        const lost = focusIsLost(active);
        if (queue.flipped) { if (lost) ratingsRef.current?.focus(); }
        else if (lost || ratingsRef.current?.contains(active)) revealRef.current?.focus();
    }, [queue.flipped, currentCard?.id]);

    const runRef = useRef<HTMLDivElement>(null);
    useFlashcardKeys({
        within: runRef,
        enabled: !editing,
        flipped: queue.flipped,
        // The Complete screen still holds the last card, unseen: Space and 1-4
        // would flip and rate it. Undo stays: it is the way back from a mis-tap.
        onFlip: () => { if (!queue.isComplete) queue.setFlipped(f => !f); },
        onRate: queue.isComplete ? undefined : (i) => {
            const rating = ratings[i] ?? 'good';
            confirmRate.press(rating, () => handleRate(rating));
        },
        onUndo: () => void handleUndo(),
    });

    // The run's own cards: the caller's list can grow meanwhile, when more are being made.
    // One deleted on the way is counted neither as done nor in the number to do.
    const total = flashcards.length - removed.length;

    if (queue.isComplete) {
        const reviewed = total;
        const goods = answers.filter(a => a.rating === 'good' && !removed.includes(a.index));
        const answered = answeredCards(answers, removed);
        const missed = answered.filter(c => c.ratings.includes('again'));
        // As they were saved: a card rated in this run is not due again yet.
        const again = (cards: Flashcard[]) => { setFlashcards(cards.map(c => ({ ...c, ...edits[c.id] }))); setRemoved([]); setAnswers([]); undoSnapshots.current = []; queue.reset(); };
        return (
            <div ref={runRef} className="p-4 space-y-6">
                <Button size="sm" variant="quiet" onClick={onClose} icon={<ArrowLeft className="w-4 h-4" aria-hidden="true" />} className="-ms-2.5">
                    {t("Back")}
                </Button>

                <div className="text-center py-12">
                    <div className="w-20 h-20 mx-auto bg-green-100 dark:bg-green-900/30 rounded-full flex items-center justify-center mb-4">
                        <ThumbsUp className="w-10 h-10 text-green-500" />
                    </div>
                    <h2 className="text-xl font-bold text-slate-800 dark:text-slate-100">{t("Session complete")}</h2>
                    {reviewed > 0 && (
                        <p className="text-slate-500 dark:text-slate-400 mt-2">{t("You reviewed all {{length}} flashcards", { count: reviewed, length: reviewed })}</p>
                    )}
                    <div className="mt-6">
                        <SessionAnswers answered={answered} cardAt={i => ({ ...flashcards[i], ...edits[flashcards[i].id] })}
                            projectId={projectId ?? undefined} goodSays={goods.length && goods.every(a => a.keptDate) ? t("Knew it") : undefined} held={() => writing.current} />
                    </div>

                    <div className="flex gap-3 mt-8 justify-center">
                        {/* An undo landing in the new run would open it on the old card. */}
                        <Button disabled={undoing}
                            onClick={() => again(missed.length ? missed.map(c => flashcards[c.index]) : given.filter(c => !gone.current.has(c.id)))}>
                            {missed.length ? t("Practise the {{count}} you missed", { count: missed.length }) : t("Study again")}
                        </Button>
                        <Button variant="primary" onClick={onClose}>
                            {t("Done")}
                        </Button>
                    </div>
                </div>
            </div>
        );
    }

    if (!currentCard) return null;

    return (
        <div ref={runRef} className="p-4 space-y-4 h-full flex flex-col [@media(max-height:44rem)]:space-y-2 [@media(max-height:44rem)]:py-2 [@media(max-height:30rem)]:space-y-1 [@media(max-height:30rem)]:py-1">
            <div className="flex items-center justify-between">
                <Button size="sm" variant="quiet" onClick={onClose} icon={<ArrowLeft className="w-4 h-4" aria-hidden="true" />} className="-ms-2.5">
                    {t("Exit")}
                </Button>
                <div className="flex items-center gap-3">
                    {queue.canGoBack && (
                        <Button
                            size="sm"
                            variant="quiet"
                            onClick={() => void handleUndo()}
                            busy={undoing}
                            disabled={down}
                            aria-label={t("Undo the last rating")}
                            title={t("Go back to the previous card and take back its rating")}
                            icon={<Undo2 className="w-4 h-4" aria-hidden="true" />}
                        >
                            {t("Undo")}
                        </Button>
                    )}
                    {/* A card rated Again, Hard or Good can be due again within minutes: it is not
                        counted yet, and without these words the press seemed to do nothing. */}
                    {queue.pendingCount > 0 && (
                        <span className={cx('flex items-center gap-1 rounded-md px-1.5 py-0.5 text-help font-medium', RATING_STYLES.again.tint, RATING_STYLES.again.color)}>
                            <RATING_STYLES.again.icon className="h-3 w-3 shrink-0" aria-hidden="true" />
                            {t("{{count}} coming back", { count: queue.pendingCount })}
                        </span>
                    )}
                    <span className="text-sm text-slate-500 dark:text-slate-400">
                        {t("{{min}} of {{length}}", { min: Math.max(1, queue.place - removed.length), length: total })}
                    </span>
                </div>
            </div>

            {/* Every answer moves it, and it is full only when no card is left
                to come back. */}
            <ProgressBar value={queue.progress - removed.length} max={total} decorative />

            {/* Card. CONTENT, not a button, as in the review session: a
                button's children are read as one name, the card's own audio
                button sat inside it (a control inside a control), and turning
                it over was said only as "pressed". A click still turns it, for
                the pointer; the keyboard and a screen reader use Reveal answer
                below, or Space. */}
            {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a pointer shortcut; Reveal answer is the control */}
            <div
                data-card-plate
                onClick={() => queue.setFlipped(f => !f)}
                className="flex-1 min-h-[12.5rem] [@media(max-height:30rem)]:min-h-[10rem] cursor-pointer select-none rounded-2xl"
            >
                {/* One surface in the theme's colour on both sides — accent is
                    for the answer line and the controls, not for the plate. */}
                {/* The plate is bounded and its CONTENT scrolls — same rule as
                    the full review session. `min-h-full` centres a short card
                    and simply stops applying once the card is taller than the
                    plate, instead of overflowing out of both ends. */}
                <div data-card-scroll className={`h-full overflow-y-auto overscroll-contain p-4 sm:p-6 [@media(max-height:44rem)]:py-2 [@media(max-height:30rem)]:!py-1 rounded-2xl border-2 transition-colors duration-300 bg-white dark:bg-slate-800 ${queue.flipped
                    ? 'border-accent/40'
                    : 'border-slate-200 dark:border-slate-600'
                    }`}>
                    <div className="flex flex-col items-center justify-center min-h-full text-center">
                        <span className="text-xs text-slate-500 dark:text-slate-400 mb-4 [@media(max-height:44rem)]:mb-1 [@media(max-height:30rem)]:mb-0">
                            {queue.flipped ? t("Answer") : t("Question")}
                        </span>
                        {/* A dedicated review session is the one place Anki's
                            autoplay is right: the learner opened it, and on a
                            listening card the clip IS the question. The polite
                            region reads each new card, and its answer on the
                            flip, once. */}
                        <div aria-live="polite" className="w-full">
                            <CardFace
                                front={currentCard.front}
                                back={currentCard.back}
                                extra={currentCard.extra}
                                extraFront={currentCard.extra_front}
                                say={currentCard.say}
                                covers={currentCard.covers}
                                flipped={queue.flipped}
                                media={media}
                                autoPlay
                                size="review"
                            />
                        </div>
                    </div>
                </div>
            </div>

            {/* Actions. Before the flip, a real button turns the card (the
                plate above is content) and covers the row the ratings will
                fill, as in the review session: the card keeps its height when
                it turns, and the ratings land where the button was. */}
            <div className="mx-auto w-full max-w-2xl space-y-3">
                    {/* Greyed ratings say why where the question stood; a card
                        not due yet keeps its date on a known answer, unsent.
                        Before the flip the line only holds its height. */}
                    {queue.flipped && down && !notDueYet ? <RateLaterNote className="text-sm" /> : (
                        <p className="text-center text-sm text-slate-500 dark:text-slate-400" aria-hidden={!queue.flipped}>
                            {!queue.flipped ? ' ' : notDueYet
                                ? t("Not due yet: if you knew it, it keeps its date.")
                                : t("How well did you know this?")}
                        </p>
                    )}
                    <div data-rating-row className="relative">
                    {!queue.flipped && (
                        <Button ref={revealRef} variant="neutral" size="lg" block onClick={() => queue.setFlipped(true)}
                            className="absolute inset-0 z-10 h-full">
                            {t("Reveal answer")}
                        </Button>
                    )}
                    <div ref={ratingsRef} role="group" aria-label={t("How well did you know this?")} tabIndex={-1} aria-hidden={!queue.flipped}
                        data-rating-grid={notDueYet ? undefined : ''}
                        className={`${notDueYet ? 'flex gap-2 ' : ''}outline-none ${queue.flipped ? '' : 'invisible'}`}>
                        {ratings.map(rating => {
                            const days = notDueYet ? 0 : computeNextInterval(currentCard, rating, new Date(), retention).intervalDays;
                            return (
                            <RatingButton
                                key={rating}
                                rating={rating}
                                label={notDueYet && rating === 'good' ? t("Knew it") : undefined}
                                when={notDueYet
                                    // Not two intervals: one is the run re-asking, the
                                    // other the date the card already had.
                                    ? (rating === 'again'
                                        ? t("Back in this run")
                                        : t("Still due {{day}}", { day: dayLabel(currentCard.next_review ?? '') }))
                                    : gapInWords(days)}
                                onClick={() => confirmRate.press(rating, () => handleRate(rating))}
                                armed={confirmRate.confirm ? confirmRate.armed === rating : undefined}
                                // A rating that writes waits for the computer; a
                                // "Knew it" that keeps the card's date writes nothing.
                                disabled={!queue.flipped || saving || (down && !keepsItsDate(currentCard, rating))}
                                tabIndex={queue.flipped ? 0 : -1}
                                className="flex-1"
                            />
                            );
                        })}
                    </div>
                    </div>
            </div>

            {/* Fix it where you met it — editing and deleting are the same
                door, because a card you want gone and a card you want corrected
                are noticed at the same moment and by the same glance. */}
            <Button size="sm" variant="quiet" onClick={() => { if (!writing.current) setEditing(true); }} icon={<Pencil className="w-4 h-4" aria-hidden="true" />} className="self-center">
                {t("Edit this card")}
            </Button>

            {editing && currentCard && (
                <FlashcardEditor
                    card={currentCard}
                    onClose={() => setEditing(false)}
                    onSaved={saved => setEdits(prev => ({ ...prev, [saved.id]: saved }))}
                    onDeleted={ids => dropCard(...ids.map(id => flashcards.findIndex(c => c.id === id)).filter(i => i >= 0))}
                />
            )}
        </div>
    );
}