import { useCallback, useEffect, useRef, useState } from 'react';
import ReadAloudButton from '../ui/ReadAloudButton';
import { useConfirmPress } from '../../hooks/useConfirmPress';
import { useTapGuard } from '../../hooks/useTapGuard';
import { explainRegion } from '../../utils/lessonSelection';
import { api } from '../../api';
import { useStore } from '../../store';
import { focusIsLost } from '../../utils/a11y';
import { Button } from '../ui/Button';
import { Undo2 } from 'lucide-react';
import FeedCardShell from './FeedCardShell';
import { parseCardMedia } from '../CardMedia';
import CardFace from '../CardFace';
import { FeedFlashcardCard } from '../../types';
import { computeSrsUpdate, computeNextInterval, spokenInterval, requeueAt, retryOrNew, ReviewRating, UnsentRating } from '../../utils/srs';
import { whyRatingStays } from '../flashcards/ratingStays';
import { comesBackIn, gapInWords } from '../../utils/comesBack';
import { useServerDown } from '../../hooks/useServerDown';
import { RateLaterNote } from '../ConnectionLine';
import { lostWithServer, serverDown } from '../../utils/serverReach';
import { useProjectRetention } from '../../utils/projectRetention';
import { useTranslation } from 'react-i18next';
import { RATING_ORDER, RATING_STYLES } from '../flashcards/ratingStyles';
import { RatingButton } from '../flashcards/RatingButton';
import ReportItem, { FLAG_FLOAT_XS, reportedLine } from '../ui/ReportItem';
import FlashcardEditor from '../FlashcardEditor';
import { cardRef, feedCardLock } from '../../utils/itemReports';
import { useItemReports, useReportOn, useSetAside } from '../../utils/itemReportStore';
import type { Flashcard } from '../../types';

interface Props {
    card: FeedFlashcardCard;
    done: boolean;
    onDone: (key: string) => void;
}

/**
 * One SRS flashcard inline in the feed — flip, rate, move on. Persists through
 * `computeSrsUpdate` → `PUT /api/ai/flashcards/:id`; the feed's daily caps count
 * it via last_reviewed/review_count, no consume call.
 *
 * **"Again" puts the card back into the stream** (`requeueFeedCard`), because a
 * (re)learning step schedules it minutes out and a stream that only re-serves on
 * the next load would drop the repetition on the floor. The copy above stays
 * where it is, marked done — the feed never moves a card the reader has passed.
 */
export default function FlashcardFeedCard({ card, done: feedDone, onDone }: Props) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const feedHeader = useStore(s => s.feedHeader);
    const updateFeedStats = useStore(s => s.updateFeedStats);
    const requeueFeedCard = useStore(s => s.requeueFeedCard);
    const [turned, setTurned] = useState(false);
    const faceRef = useRef<HTMLDivElement>(null);
    // A click turns the card only when it was a tap: the end of a selection
    // drag on the answer (to Explain a word of it, or copy it) is a click too,
    // and so is a press that only lets such a selection go.
    const plateTap = useTapGuard(useCallback(() => setTurned(f => !f), []), false, true);
    const confirmRate = useConfirmPress<ReviewRating>(`${card.key}:${turned}`);
    const [saving, setSaving] = useState(false);
    const [ratedWith, setRatedWith] = useState<ReviewRating | null>(null);
    const [editing, setEditing] = useState(false);
    const [edited, setEdited] = useState<Flashcard | null>(null);
    const [deleted, setDeleted] = useState(false);
    // A rating needs the computer: greyed out while it cannot be reached (the
    // line under the header says why). Not kept for later: the rating carries
    // the card's next state, and sent later it could write over a review done
    // on the computer meanwhile. Flipping and reading still work.
    const down = useServerDown();
    /** The rating write that failed, resent as-is if the same rating is pressed again (`retryOrNew`). */
    const unsent = useRef<UnsentRating | null>(null);
    /** The card's schedule before the rating that landed: what Undo writes back. */
    const beforeRating = useRef<{ snapshot: Record<string, unknown>; isNew: boolean; missed: boolean } | null>(null);
    const [undoing, setUndoing] = useState(false);
    const [refocus, setRefocus] = useState(false);
    /** A rating or an Undo on its way: a second press before the first re-renders sends nothing. */
    const writing = useRef(false);

    // The text the learner corrected is the text shown, without a reload.
    const fc = edited ? { ...card.card, ...edited } : card.card;
    const retention = useProjectRetention(fc.project_id);
    const media = parseCardMedia(fc.media);

    // A report takes the card off the stream unrated. Once it no longer holds
    // (undone, or settled by an edit, as in the review session) the card is
    // open to rate again, rather than ticked off with no rating behind the tick.
    // A rated card stays done when the feed mounts it again (`feedCardLock`),
    // and one its report set aside unrated is open again even when that report
    // was undone while the feed was closed (`useSetAside`).
    const ref = cardRef(fc.id);
    const standing = useReportOn(ref);
    const holds = !!standing && standing.rewrite?.state !== 'edited';
    const unmarkFeedCardDone = useStore(s => s.unmarkFeedCardDone);
    const release = useCallback(() => unmarkFeedCardDone(card.key), [unmarkFeedCardDone, card.key]);
    const { aside, setAside } = useSetAside(ref, card.key, holds, release);
    const { done, locked } = feedCardLock({ feedDone, rated: ratedWith !== null, holds, deleted, setAsideHere: aside });
    // A rated card the feed mounts again shows its answer: there is no turning it any more.
    const flipped = turned || (locked && !holds && !deleted);

    // The flip takes away the Reveal button that held focus, so focus moves to
    // the ratings, and back to Reveal answer when the card is turned back from
    // there. Only on a flip, never as a card scrolls in: a feed card never
    // takes focus by arriving.
    const revealRef = useRef<HTMLButtonElement>(null);
    const ratingsRef = useRef<HTMLDivElement>(null);
    const lastFlipped = useRef(flipped);
    useEffect(() => {
        if (lastFlipped.current === flipped) return;
        lastFlipped.current = flipped;
        const active = document.activeElement;
        if (flipped) { if (focusIsLost(active)) ratingsRef.current?.focus(); }
        else if (focusIsLost(active) || ratingsRef.current?.contains(active)) revealRef.current?.focus();
    }, [flipped]);

    const handleSaved = (saved: Flashcard) => {
        // The cards of one picture are saved together; this is one of them.
        if (saved.id !== fc.id) return;
        setEdited(saved);
        // An edit settles the report on the server: ask, so the card opens again.
        if (ref && useItemReports.getState().byRef[ref]) void useItemReports.getState().refresh([ref]);
    };

    const handleRate = async (rating: ReviewRating) => {
        if (locked || saving || writing.current || serverDown()) return;
        writing.current = true;
        setSaving(true);
        try {
            // The write that failed, again, when the same rating is pressed
            // again: recomputed, it would carry a new review stamp and count a
            // review that did land (and only lost its reply) twice.
            const { update, snapshot } = retryOrNew(unsent, fc, rating, retention);
            const saved = await api.updateFlashcard(fc.id, update);
            unsent.current = null;
            const { feedTopicCards, feedCardMissed } = useStore.getState();
            const missed = rating === 'again' && !feedTopicCards?.missed.includes(fc.id);
            if (missed) feedCardMissed(fc, true);
            beforeRating.current = { snapshot, isNew: !!card.isNew, missed };
            setRatedWith(rating);
            // A rating that leaves the card on a (re)learning ladder schedules it
            // minutes away, so it belongs later in THIS scroll rather than in
            // whenever-the-feed-next-loads. The saved row travels with it, or the
            // next rating would be computed from the state before this one.
            const back = requeueAt(update);
            if (back !== null) requeueFeedCard(card.key, { ...fc, ...saved }, back);
            // Optimistic header tick — the server recounts on the next consume.
            if (feedHeader) {
                updateFeedStats({
                    ...feedHeader.stats,
                    itemsDoneToday: feedHeader.stats.itemsDoneToday + 1,
                    cardsReviewedToday: feedHeader.stats.cardsReviewedToday + 1,
                    newCardsIntroducedToday: feedHeader.stats.newCardsIntroducedToday + (card.isNew ? 1 : 0),
                });
            }
            onDone(card.key);
        } catch (e: any) {
            // The computer is gone: the line under the header says so, and the
            // ratings are greyed out until it answers again. No toast per press.
            if (await lostWithServer(e)) return;
            addToast('error', t("Failed to save review"), e.message);
        } finally {
            writing.current = false;
            setSaving(false);
        }
    };

    /**
     * Take the rating back, as Undo does in a review session: a tap on the
     * wrong tile (a phone, a thumb) is otherwise final. The card's schedule
     * before the rating is written back, a copy the rating put further down
     * the stream goes, the header's count steps back, and the ratings are
     * offered again with focus on them.
     */
    const handleUndo = async () => {
        const before = beforeRating.current;
        if (!before || writing.current || serverDown()) return;
        writing.current = true;
        setUndoing(true);
        try {
            const restored = await api.updateFlashcard(fc.id, before.snapshot as Partial<Flashcard>);
            beforeRating.current = null;
            setEdited({ ...fc, ...restored });
            useStore.getState().dropRequeuedFeedCards(card.key);
            if (before.missed) useStore.getState().feedCardMissed(fc, false);
            const header = useStore.getState().feedHeader;
            if (header) {
                const s = header.stats;
                updateFeedStats({
                    ...s,
                    itemsDoneToday: Math.max(0, s.itemsDoneToday - 1),
                    cardsReviewedToday: Math.max(0, s.cardsReviewedToday - 1),
                    newCardsIntroducedToday: Math.max(0, s.newCardsIntroducedToday - (before.isNew ? 1 : 0)),
                });
            }
            setRatedWith(null);
            unmarkFeedCardDone(card.key);
            setRefocus(true);
        } catch (e: any) {
            if (await lostWithServer(e)) return;
            const stays = whyRatingStays(e);
            if (stays) {
                // Rated again since, here further down or on another device,
                // or deleted there: this rating stands.
                beforeRating.current = null;
                addToast('error', t("Couldn't undo that"), t(stays));
            } else {
                addToast('error', t("Couldn't undo that"), e?.message);
            }
        } finally {
            writing.current = false;
            setUndoing(false);
        }
    };
    // The Undo button that held focus is gone: the ratings it brought back take it.
    useEffect(() => {
        if (!refocus || locked) return;
        setRefocus(false);
        if (focusIsLost(document.activeElement)) ratingsRef.current?.focus();
    }, [refocus, locked]);

    return (
        <FeedCardShell
            projectColor={fc.project_color}
            projectName={fc.project_name}
            nodeTitle={fc.node_title || t("Flashcard")}
            // A card met twice in one scroll needs to say WHY, or the second
            // copy reads as a duplicate the feed failed to dedupe rather than as
            // the repetition that was just asked for.
            // The flag and read aloud float at the end of this short line, under
            // the chip: beside the title they took two thirds of a phone's card,
            // and on a row of their own they left that row empty. The card's
            // other controls stay outside the face it is about.
            subtitle={(
                <>
                    <span className={`${FLAG_FLOAT_XS} -me-1.5 flex items-center gap-2`}>
                        <ReadAloudButton key={String(flipped)} target={faceRef} />
                        <ReportItem itemRef={ref} surface="review" onReported={() => { if (!done) setAside(); onDone(card.key); }}
                            onEdit={() => setEditing(true)} hideKey={!flipped} inStream />
                    </span>
                    {card.requeuedAt
                        ? t("Back for another look")
                        : card.isNew ? t("New card — first look") : t("Review")}
                </>
            )}
            badge={card.requeuedAt ? (
                // A new card on its first steps comes back after Good too: only a card that was forgotten is relearned.
                fc.state === 3 ? (
                    <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300">{t("Relearning")}</span>
                ) : (
                    <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-accent/10 text-accent-fg">{t("In learning")}</span>
                )
            ) : card.isNew ? (
                <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-accent/10 text-accent-fg">{t("New")}</span>
            ) : undefined}
            // The tick says "rated, done"; a card set aside by its report
            // already says "Reported", and a tick beside it read as "fixed".
            done={done && !holds}
        >
            {/* The face is CONTENT, not a button: a button's children are read
                as one name, the face's own audio button sat inside it, and the
                flip was said only as "pressed". A click still turns it, for the
                pointer; the keyboard and a screen reader use Reveal answer. */}
            {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a pointer shortcut; Reveal answer is the control */}
            <div
                data-card-plate
                {...(locked ? {} : plateTap)}
                className={`min-h-[120px] p-5 rounded-xl border-2 transition-colors duration-300 bg-slate-50 dark:bg-slate-900/40 ${locked ? '' : 'cursor-pointer'} ${flipped
                    ? 'border-accent/40'
                    : 'border-slate-200 dark:border-slate-600'}`}
            >
                <div className="flex flex-col items-center justify-center text-center min-h-[80px]">
                    <span className="text-xs text-slate-500 dark:text-slate-400 mb-2">
                        {flipped ? t("Answer") : t("Question")}
                    </span>
                    {/* autoPlay only once the learner has flipped: in the feed a
                        card arrives by SCROLLING, and a page that starts talking
                        because something drifted into view is hostile. The front's
                        clip has a button and waits to be pressed; the flip then
                        says the question first (`sayQuestion`), since nothing
                        said it yet. The polite region reads the answer once
                        on the flip. */}
                    {/* Explain on a word of the card, its front too: before
                        the flip the model gets the selected words alone. The
                        rating stays the learner's own, made knowing it. */}
                    <div ref={faceRef} aria-live="polite" className="w-full" data-explainable=""
                        {...explainRegion(fc.node_id, fc.node_title, 'card', { unanswered: !flipped })}>
                        <CardFace
                            front={fc.front}
                            back={fc.back}
                            extra={fc.extra}
                            extraFront={fc.extra_front}
                            say={fc.say}
                            covers={fc.covers}
                            flipped={flipped}
                            media={media}
                            autoPlay={turned}
                            sayQuestion
                            size="feed"
                        />
                    </div>
                </div>
            </div>

            {/* Before the flip, Reveal answer covers the row the ratings will
                fill, as in the review session: the card keeps its height when
                it turns, and the ratings land where the button was. */}
            {!locked && (
                <div data-rating-row className="relative mt-3">
                {!flipped && (
                    <Button ref={revealRef} variant="neutral" size="lg" block onClick={() => setTurned(true)}
                        className="absolute inset-0 z-10 h-full">
                        {t("Reveal answer")}
                    </Button>
                )}
                <div ref={ratingsRef} role="group" aria-label={t("How well did you know this?")} tabIndex={-1} aria-hidden={!flipped}
                    data-rating-grid className={`outline-none ${flipped ? '' : 'invisible'}`}>
                    {/* The sub-label is a MINUTE COUNT only where a minute count
                        means something, and in a feed it doesn't. A rating that
                        leaves the card on the (re)learning ladder schedules it
                        1, 6 or 10 minutes out, but the feed doesn't run a clock:
                        `requeueFeedCard` appends the copy a few cards down and
                        it comes back when the reader scrolls to it. Printing
                        "1 minute" against "10 minutes" offers a choice between two waits
                        that will both be "however long the next three cards
                        take" — so the ladder rungs say "soon" and only a
                        day-scale interval, which really is a date, keeps its
                        number. A review SESSION is the opposite case and still
                        shows the minutes: there the timer is real. */}
                    {RATING_ORDER.map(rating => {
                        const { label } = RATING_STYLES[rating];
                        const next = computeNextInterval(fc, rating, new Date(), retention);
                        const words = spokenInterval(next.intervalDays, t);
                        return (
                            <RatingButton
                                key={rating}
                                rating={rating}
                                when={next.learning ? t("soon") : gapInWords(next.intervalDays)}
                                onClick={() => confirmRate.press(rating, () => handleRate(rating))}
                                armed={confirmRate.confirm ? confirmRate.armed === rating : undefined}
                                disabled={!flipped || saving || down}
                                tabIndex={flipped ? 0 : -1}
                                title={next.learning
                                    ? t("{{label}} — comes back further down this feed (scheduled {{exact}})", { label: t(label), exact: words })
                                    : t("{{label}} — next review in {{exact}}", { label: t(label), exact: words })}
                            />
                        );
                    })}
                </div>
                </div>
            )}
            {/* Greyed ratings say why under them. */}
            {flipped && !locked && down && <RateLaterNote className="mt-2 text-sm" />}
            {holds && standing && (
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 text-center">{reportedLine(t, standing)}</p>
            )}
            {deleted && !standing && (
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 text-center">{t("Card deleted")}</p>
            )}
            {done && ratedWith && (
                <div className="mt-2 flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
                    <p className="text-sm text-slate-500 dark:text-slate-400 text-center">
                        {requeueAt(computeSrsUpdate(fc, ratedWith, new Date(), retention)) !== null
                            // "Next review in 10 minutes" is true and useless here: it reads
                            // as a date, and what the learner needs to know is that
                            // the card is coming back before they finish scrolling.
                            // The exact step was in brackets and is gone with the
                            // minute counts on the buttons, for the same reason.
                            ? t("Coming back later in this feed")
                            : t("Next review {{when}}", { when: comesBackIn(computeNextInterval(fc, ratedWith, new Date(), retention).intervalDays) })}
                    </p>
                    {/* A report or a delete since takes the card out of reach: nothing to write back to. */}
                    {beforeRating.current && !holds && !deleted && (
                        <Button size="sm" variant="quiet" onClick={() => void handleUndo()} busy={undoing} disabled={down}
                            icon={<Undo2 className="w-4 h-4" aria-hidden="true" />}>
                            {t("Undo")}
                        </Button>
                    )}
                </div>
            )}
            {editing && (
                <FlashcardEditor
                    card={fc}
                    onClose={() => setEditing(false)}
                    onSaved={handleSaved}
                    onDeleted={ids => {
                        if (!ids.includes(fc.id)) return;
                        setDeleted(true);
                        beforeRating.current = null;
                        if (ref) void useItemReports.getState().refresh([ref]);
                    }}
                />
            )}
        </FeedCardShell>
    );
}
