import { useState, useRef, useEffect } from 'react';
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
import { computeNextInterval, isCardGone, keepsItsDate, ReviewRating } from '../utils/srs';
import { whyRatingStays } from './flashcards/ratingStays';
import { gapInWords } from '../utils/comesBack';
import { askedNow, useCardsLeftBehind, useFilesAway } from '../offline/cardsAsked';
import { rateCard, stillWaiting, unrateCard, useRatingsWait, useRefusedMeanwhile, type GivenRating } from '../offline/ratings';
import { useProjectRetention } from '../utils/projectRetention';
import { ContentLang } from '../utils/contentLang';
import { useTranslation } from 'react-i18next';
import { dayLabel } from '../utils/locale';
import { RATING_ORDER } from './flashcards/ratingStyles';
import { RatingButton } from './flashcards/RatingButton';
import { RunPlace } from './flashcards/ComingBack';
import SessionAnswers from './flashcards/SessionAnswers';
import { answeredCards, type SessionAnswer } from './flashcards/answeredCards';
import { useConfirmPress } from '../hooks/useConfirmPress';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { KeptNote } from './AnswerNotes';

interface Props {
    flashcards: Flashcard[];
    /** `seen`: the cards this run rated, took back or edited, as it leaves them. */
    onClose: (seen: Record<number, Flashcard>) => void;
    onDelete: (id: number) => void;
    /** The same as `seen`, as it changes: for a caller that can close the run itself. */
    onSeen?: (seen: Record<number, Flashcard>) => void;
}

export default function FlashcardView({ flashcards: given, onClose: close, onDelete, onSeen }: Props) {
    // The run's cards, fixed as it opens: the queue counts by position, and the
    // caller takes a deleted card out of its own list, which would move every
    // card after it up one and skip the next.
    const [flashcards, setFlashcards] = useState(given);
    /** Deleted on the way: they stay in the run's list, by place, and are not in the number to do. */
    const [removed, setRemoved] = useState<number[]>([]);
    /** Cards left the run with the computer. */
    const [leftSome, setLeftSome] = useState(false);
    const filesAway = useFilesAway();
    /** Deleted on the way, or every rating of theirs refused: not counted as reviewed. */
    const [uncounted, setUncounted] = useState<number[]>([]);
    /** Every answer given that counts, for the counts and lists the run ends on. */
    const [answers, setAnswers] = useState<SessionAnswer[]>([]);
    const nextKept = useRef(0);
    /** One rating that moves the run on: `id` is its name, or one of its own when nothing was written. */
    const answered = (rating: ReviewRating, id: string, keptDate = false) => {
        setAnswers(all => [...all, { id, index: queue.index, rating, keptDate }]);
        setUncounted(prev => prev.filter(x => x !== currentCard.id));
    };
    const { t } = useTranslation();
    const queue = useReviewQueue(flashcards.length);
    /**
     * The ratings given, newest last, so each can be taken back. Same mechanism
     * as the full review session — a mis-tap must not be permanent on one
     * surface and recoverable on the other, and for the same reason it is a
     * STACK rather than a map keyed by card index: with (re)learning steps a
     * card is rated more than once per session, and a map lets the second
     * overwrite the first.
     */
    // `given: null` = a rating that wrote nothing (a card you knew before its
    // day), so undoing it only steps back.
    const undoSteps = useRef<{ index: number; id: string; given: GivenRating | null; refused?: boolean; uncounted?: boolean }[]>([]);
    const [undoing, setUndoing] = useState(false);
    const addToast = useStore(s => s.addToast);
    /**
     * A rating or an undo is on its way to the server. A REF, not state: two
     * presses inside one frame (a double click, a key and a click) both run
     * before a re-render, and both would read a `saving` state as false.
     */
    const writing = useRef(false);
    const [saving, setSaving] = useState(false);
    /** Every rating given in this run, by name, and those before it that wait: one that waits to be sent is said to. */
    const [ratingsGiven, setRatingsGiven] = useState<string[]>([]);
    const waits = useRatingsWait(ratingsGiven);
    const [editing, setEditing] = useState(false);
    /** The cards of one answer are listed over the end: that list does not change under the learner. */
    const [listing, setListing] = useState(false);
    const [edits, setEdits] = useState<Record<number, Flashcard>>({});
    const onClose = () => close(edits);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- told of the cards, not of a new callback
    useEffect(() => { onSeen?.(edits); }, [edits]);
    /** The run's cards as last saved, each in its own place. */
    const asSaved = flashcards.map(c => ({ ...c, ...edits[c.id] }));
    // A card edited in this session is shown as edited without a reload —
    // `flashcards` is owned by the caller and only refetched when the session
    // closes, so the local override is what keeps the card on screen honest.
    const currentCard = asSaved[queue.index];
    // A topic's cards belong to the course open in the panel; those of a session over several name theirs.
    const openProject = useStore(s => s.currentProjectId);
    const projectId = currentCard?.project_id ?? openProject;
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
     * stay. The caller owns the list and its own bookkeeping. Once per card:
     * one rated twice while the computer was away is refused twice.
     */
    const dropped = useRef(new Set<number>());
    const dropCard = (...places: number[]) => {
        const cards = places.filter(i => !dropped.current.has(flashcards[i].id));
        if (!cards.length) return;
        for (const i of cards) {
            dropped.current.add(flashcards[i].id);
            onDelete(flashcards[i].id);
        }
        const ids = cards.map(i => flashcards[i].id);
        // One that had left the run already is deleted now.
        setRemoved(prev => [...prev.filter(i => !cards.includes(i)), ...cards]);
        setUncounted(prev => [...prev.filter(id => !ids.includes(id)), ...ids]);
        undoSteps.current = undoSteps.current.filter(s => !cards.includes(s.index));
        queue.drop(...cards);
    };
    // Not done and not deleted: its day is what it was.
    useCardsLeftBehind(queue, asSaved, saving || undoing || editing || listing, left => {
        undoSteps.current = undoSteps.current.filter(s => !left.includes(s.index));
        setRemoved(prev => [...prev, ...left]);
        setLeftSome(true);
        setUncounted(prev => [...prev, ...left.map(i => flashcards[i].id)]);
    });
    useRefusedMeanwhile(saving || undoing || editing || listing, ({ cardId, name, gone }) => {
        const index = flashcards.findIndex(c => c.id === cardId);
        if (gone && index >= 0) return dropCard(index);
        // That answer counts nowhere.
        setAnswers(all => all.filter(a => a.id !== name));
        const ofCard = undoSteps.current.filter(s => s.index === index);
        for (const step of ofCard) if (step.given?.name === name) step.uncounted = true;
        // Another answer of the card may count. One of a run before this one is no card of this.
        if (index >= 0 && ratingsGiven.includes(name) && ofCard.every(s => s.uncounted)) setUncounted(prev => [...prev.filter(id => id !== cardId), cardId]);
    });

    const handleRate = async (rating: ReviewRating) => {
        if (!currentCard || queue.isComplete || writing.current) return;
        // Decided at the press, not at the render: a card can fall due between
        // the flip and the press, and a due card is reviewed and written, so
        // its "Knew it" is then a Good like any other.
        if (keepsItsDate(currentCard, rating)) {
            const id = `kept:${nextKept.current++}`;
            undoSteps.current.push({ index: queue.index, id, given: null });
            answered(rating, id, true);
            queue.advance(null);
            return;
        }
        writing.current = true;
        setSaving(true);
        try {
            const rated = await rateCard(currentCard, rating, retention);
            // The rated card is folded into `edits` for the same reason the
            // session surface keeps its array in step: a card on a (re)learning
            // ladder is rated again in this same session, and computing that
            // second rating from the pre-review state would restart the ladder.
            // `edits` is already the local-override layer `currentCard` reads.
            setEdits(prev => ({ ...prev, [currentCard.id]: rated.card }));
            setRatingsGiven(prev => [...prev, rated.given.name]);
            // A rating the server refuses throws above and does not move the
            // session, or it could end "all reviewed" over ratings that count
            // nowhere; the card stays on screen, as in the full session.
            undoSteps.current.push({ index: queue.index, id: rated.given.name, given: rated.given });
            answered(rating, rated.given.name);
            queue.advance(rated.backAt);
        } catch (e: any) {
            // Deleted in another window or on another device since this run
            // opened: rating it again can never work, so the run goes on.
            if (isCardGone(e)) {
                dropCard(queue.index);
                addToast('info', t("Flashcard deleted"));
                return;
            }
            addToast('error', t("Your rating wasn't saved. Rate the card again."), e?.message);
        } finally {
            writing.current = false;
            setSaving(false);
        }
    };

    /** Take the previous card's rating back and return to it. */
    const handleUndo = async () => {
        if (writing.current || !queue.canGoBack) return;
        const step = undoSteps.current[undoSteps.current.length - 1];
        if (!step) return;
        const card = flashcards[step.index];
        writing.current = true;
        setUndoing(true);
        try {
            if (card && step.given) {
                const restored = await unrateCard(step.given);
                setEdits(prev => ({ ...prev, [card.id]: { ...card, ...(prev[card.id] ?? {}), ...restored } }));
            }
            undoSteps.current.pop();
            setAnswers(all => all.filter(a => a.id !== step.id));
            queue.back();
        } catch (e: any) {
            const stays = whyRatingStays(e);
            if (isCardGone(e)) {
                // Deleted since it was rated, in another tab or on another
                // device: nothing to give back, so the card leaves the run.
                dropCard(step.index);
                addToast('info', t("Flashcard deleted"), stays ? t(stays) : undefined);
                return;
            }
            // Reported since: once the report is undone it can be taken back, so
            // the step stays. Refused twice, it makes way for the one under it.
            if (e?.data?.conflict === 'reported' && !step.refused) {
                step.refused = true;
                addToast('error', t("Couldn't undo that"), e?.message);
                return;
            }
            // The server will not take this one back, so the step leaves the
            // undo stack: the one before it still undoes. The advice to undo
            // the report goes with it.
            undoSteps.current.pop();
            queue.forgetLast();
            addToast('error', t("Couldn't undo that"), stays ? t(stays) : e?.data?.conflict === 'reported' ? undefined : e?.message);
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

    // Closed, the editor gives focus back to Edit, where Space would open it again: the run goes on from its own control.
    const wasEditing = useRef(false);
    useEffect(() => {
        if (wasEditing.current && !editing) (queue.flipped ? ratingsRef : revealRef).current?.focus();
        wasEditing.current = editing;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- only as the editor closes
    }, [editing]);

    /** A phone on its side: the card takes the height, and the controls stand in one row above it and one below. */
    const low = useMediaQuery('(max-height: 30rem)');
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
        const reviewed = flashcards.length - uncounted.length;
        const list = answeredCards(answers, removed);
        const goods = answers.filter(a => a.rating === 'good' && !removed.includes(a.index));
        const missed = list.filter(c => c.ratings.includes('again') && askedNow(asSaved[c.index]));
        // A deleted card stays out of it: the caller's list may still hold it.
        const next = missed.length ? missed.map(c => asSaved[c.index]) : given.filter(c => !dropped.current.has(c.id) && askedNow({ ...c, ...edits[c.id] }));
        /** Another run of these cards, as they were saved: one rated in this run is not due again yet. */
        const again = (cards: Flashcard[]) => {
            undoSteps.current = [];
            setFlashcards(cards.map(c => ({ ...c, ...edits[c.id] })));
            setRemoved([]);
            setLeftSome(false);
            setUncounted([]);
            setAnswers([]);
            setRatingsGiven(stillWaiting);
            queue.reset();
        };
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
                    {leftSome && filesAway && <p className="text-muted mt-1">{t("Cards that ask with a picture or a sound wait for your computer.")}</p>}
                    {waits && <KeptNote saved={waits === 'saved'} many={waits !== 'undo'} centred className="mt-3" />}
                    <div className="mt-6">
                        <SessionAnswers answered={list} cardAt={i => asSaved[i]} onListing={setListing}
                            projectId={projectId ?? undefined} goodSays={goods.length && goods.every(a => a.keptDate) ? t("Knew it") : undefined} held={() => writing.current} />
                    </div>

                    <div className="flex gap-3 mt-8 justify-center">
                        {/* An undo landing in the new run would open it on the old card. */}
                        {next.length > 0 && (
                            <Button disabled={undoing} onClick={() => again(next)}>
                                {missed.length ? t("Practise the {{count}} you missed", { count: missed.length }) : t("Study again")}
                            </Button>
                        )}
                        <Button variant="primary" onClick={onClose}>
                            {t("Done")}
                        </Button>
                    </div>
                </div>
            </div>
        );
    }

    if (!currentCard) return null;

    // Fix it where you met it: editing and deleting are the same door, because
    // a card you want gone and a card you want corrected are noticed at the
    // same moment and by the same glance.
    const edit = (
        <Button size="sm" variant="quiet" onClick={() => { if (!writing.current) setEditing(true); }} icon={<Pencil className="w-4 h-4" aria-hidden="true" />} className={low ? '' : 'self-center'}>
            {t("Edit this card")}
        </Button>
    );

    return (
        <div ref={runRef} className="p-4 space-y-4 h-full flex flex-col [@media(max-height:44rem)]:space-y-2 [@media(max-height:44rem)]:py-2 [@media(max-height:30rem)]:space-y-1 [@media(max-height:30rem)]:py-1">
            <div className="flex items-center justify-between">
                <Button size="sm" variant="quiet" edge onClick={onClose} icon={<ArrowLeft className="w-4 h-4" aria-hidden="true" />}>
                    {t("Exit")}
                </Button>
                <div className="flex items-center gap-3">
                    {low && edit}
                    {queue.canGoBack && (
                        <Button
                            size="sm"
                            variant="quiet"
                            onClick={() => void handleUndo()}
                            busy={undoing}
                            aria-label={t("Undo the last rating")}
                            title={t("Go back to the previous card and take back its rating")}
                            icon={<Undo2 className="w-4 h-4" aria-hidden="true" />}
                        >
                            {t("Undo")}
                        </Button>
                    )}
                    {/* The place stands at the edge, so it stays put as the words beside it come and go. */}
                    <div className="flex flex-row-reverse items-center gap-3">
                        <RunPlace queue={queue}>
                            <span className="text-sm text-muted">
                                {t("{{min}} of {{length}}", { min: Math.max(1, queue.place - removed.length), length: total })}
                            </span>
                        </RunPlace>
                    </div>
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
                            <ContentLang projectId={projectId}>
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
                            </ContentLang>
                        </div>
                    </div>
                </div>
            </div>

            {/* Actions. Before the flip, a real button turns the card (the
                plate above is content) and covers the row the ratings will
                fill, as in the review session: the card keeps its height when
                it turns, and the ratings land where the button was. */}
            <div className="mx-auto w-full max-w-2xl space-y-3 [@media(max-height:30rem)]:space-y-1">
                    {/* Before the flip the line only holds its height. While
                        ratings of this run wait to be sent it says so, on both
                        sides of the card; what one not due yet needs said
                        comes first. A phone on its side has no height for
                        it: the ratings' own words say the same. */}
                    {waits && !notDueYet ? <KeptNote saved={waits === 'saved'} many={waits !== 'undo'} centred /> : (
                        <p className="text-center text-sm text-slate-500 dark:text-slate-400 [@media(max-height:30rem)]:hidden" aria-hidden={!queue.flipped}>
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
                                disabled={!queue.flipped || saving}
                                tabIndex={queue.flipped ? 0 : -1}
                                className="flex-1"
                            />
                            );
                        })}
                    </div>
                    </div>
            </div>

            {!low && edit}

            {editing && currentCard && (
                <FlashcardEditor
                    card={currentCard}
                    onClose={() => setEditing(false)}
                    onSaved={saved => setEdits(prev => ({ ...prev, [saved.id]: saved }))}
                    onDeleted={(ids) => {
                        // The picture's other cards need not be in this run, but may be in the next one.
                        for (const id of ids) {
                            if (dropped.current.has(id) || flashcards.some(c => c.id === id)) continue;
                            dropped.current.add(id);
                            onDelete(id);
                        }
                        dropCard(...ids.map(id => flashcards.findIndex(c => c.id === id)).filter(i => i >= 0));
                    }}
                />
            )}
        </div>
    );
}