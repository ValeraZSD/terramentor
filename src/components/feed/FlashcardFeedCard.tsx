import { useCallback, useEffect, useRef, useState } from 'react';
import ReadAloudButton from '../ui/ReadAloudButton';
import { useConfirmPress } from '../../hooks/useConfirmPress';
import { useTapGuard } from '../../hooks/useTapGuard';
import { explainRegion } from '../../utils/lessonSelection';
import { ratingOfFeedCard, useStore } from '../../store';
import { focusIsLost } from '../../utils/a11y';
import { Button } from '../ui/Button';
import { MonitorOff, Undo2 } from 'lucide-react';
import FeedCardShell from './FeedCardShell';
import { parseCardMedia } from '../CardMedia';
import CardFace from '../CardFace';
import type { FeedCard, FeedFlashcardCard } from '../../types';
import { computeSrsUpdate, computeNextInterval, spokenInterval, requeueAt, ReviewRating } from '../../utils/srs';
import { whyRatingStays } from '../flashcards/ratingStays';
import { comesBackIn, gapInWords } from '../../utils/comesBack';
import { useAskedNow } from '../../offline/cardsAsked';
import { onAnswerSettled } from '../../offline/answerSender';
import { rateCard, unrateCard, useCardWaits, type GivenRating } from '../../offline/ratings';
import { KeptNote } from '../AnswerNotes';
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
 * One SRS flashcard inline in the feed — flip, rate, move on. Rated through
 * `offline/ratings.ts`, with or without the computer; the feed's daily caps
 * count it via last_reviewed/review_count, no consume call.
 *
 * **"Again" puts the card back into the stream** (`requeueFeedCard`), because a
 * (re)learning step schedules it minutes out and a stream that only re-serves on
 * the next load would drop the repetition on the floor. The copy above stays
 * where it is, marked done — the feed never moves a card the reader has passed.
 */
export default function FlashcardFeedCard({ card, done: feedDone, onDone }: Props) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const requeueFeedCard = useStore(s => s.requeueFeedCard);
    const feedCardRated = useStore(s => s.feedCardRated);
    const feedRatingGone = useStore(s => s.feedRatingGone);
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
    const [edited, setEdited] = useState<{ of: Flashcard; card: Flashcard } | null>(null);
    const [deleted, setDeleted] = useState(false);
    /** The rating given here: what Undo takes back. */
    const [given, setGiven] = useState<GivenRating | null>(null);
    const [undoing, setUndoing] = useState(false);
    const [refocus, setRefocus] = useState(false);
    /** A rating or an Undo on its way: a second press before the first re-renders sends nothing. */
    const writing = useRef(false);

    // The text the learner corrected is the text shown, without a reload. Not over a newer one in the stream:
    // another card of the same picture may have been edited since.
    const fc = edited?.of === card.card ? { ...card.card, ...edited.card } : card.card;
    // Of this copy's own rating, also when the stream has mounted it again; by the card for one given before the page was loaded.
    const waits = useCardWaits(fc.id, given?.name ?? ratingOfFeedCard(card.key));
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
    // Its picture or sound stayed on the computer. One turned already is on the screen with it, also when it is turned back.
    const [wasTurned, setWasTurned] = useState(false);
    if (turned && !wasTurned) setWasTurned(true);
    const waitsForFile = !useAskedNow()(fc) && !wasTurned && !locked;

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
        // Every other place in the stream with this card shows it as saved too: the cards of one picture are saved
        // together, and a card answered Again stands in it twice. Each keeps the schedule it has there.
        const { front, back, extra, extra_front, say, media: files, covers, cover_set } = saved;
        const shown = { front, back, extra, extra_front, say, media: files, covers, cover_set };
        const stale = (c: FeedCard): c is FeedFlashcardCard => c.kind === 'flashcard' && c.card.id === saved.id && c.key !== card.key;
        useStore.setState(s => (s.feedCards.some(stale) ? { feedCards: s.feedCards.map(c => (stale(c) ? { ...c, card: { ...c.card, ...shown } } : c)) } : {}));
        if (saved.id !== fc.id) return;
        setEdited({ of: card.card, card: saved });
        // An edit settles the report on the server: ask, so the card opens again.
        if (ref && useItemReports.getState().byRef[ref]) void useItemReports.getState().refresh([ref]);
    };

    const handleRate = async (rating: ReviewRating) => {
        if (locked || saving || writing.current) return;
        writing.current = true;
        setSaving(true);
        try {
            const rated = await rateCard(fc, rating, retention);
            setGiven(rated.given);
            setRatedWith(rating);
            // A rating that leaves the card on a (re)learning ladder schedules it
            // minutes away, so it belongs later in THIS scroll rather than in
            // whenever-the-feed-next-loads. The rated card travels with it, or the
            // next rating would be computed from the state before this one.
            if (rated.backAt !== null) requeueFeedCard(card.key, rated.card, rated.backAt);
            feedCardRated(card.key, rated.given.name, rating);
            onDone(card.key);
        } catch (e: any) {
            addToast('error', t("Your rating wasn't saved. Rate the card again."), e.message);
        } finally {
            writing.current = false;
            setSaving(false);
        }
    };

    // A rating that waited and that the server then refuses (its card was
    // deleted on the computer, say): `store.ts` says so and opens the card
    // again, and here nothing may look saved.
    useEffect(() => (given ? onAnswerSettled((s) => {
        if (s.outcome !== 'refused' || s.watched || s.answer.id !== given.name) return;
        setGiven(null);
        setRatedWith(null);
    }) : undefined), [given]);

    /**
     * Take the rating back, as Undo does in a review session: a tap on the
     * wrong tile (a phone, a thumb) is otherwise final. This rating goes and no
     * other (a copy further down may have been rated since), the copy it put
     * down the stream goes with it, the header's count steps back, and the
     * ratings are offered again with focus on them.
     */
    const handleUndo = async () => {
        if (!given || writing.current) return;
        writing.current = true;
        setUndoing(true);
        try {
            const restored = await unrateCard(given);
            setEdited({ of: card.card, card: { ...fc, ...restored } });
            setGiven(null);
            setRatedWith(null);
            feedRatingGone(given.name);
            setRefocus(true);
        } catch (e: any) {
            const stays = whyRatingStays(e);
            // Deleted since, on another device: this rating stands, and Undo goes.
            if (stays) setGiven(null);
            addToast('error', t("Couldn't undo that"), stays ? t(stays) : e?.message);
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

    // One line and no more: several may stand under each other.
    if (waitsForFile && !editing) return (
        <p data-card-plate data-waits className="flex items-center gap-3 rounded-2xl border border-line bg-surface px-4 py-3 text-sm text-muted">
            <MonitorOff className="h-5 w-5 shrink-0" aria-hidden="true" />
            {t("This card asks with a picture or a sound, so it waits for your computer.")}
        </p>
    );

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
                    <span className={`${FLAG_FLOAT_XS} flex items-center gap-2`}>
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
            // already says "Reported", and a tick beside it read as "fixed". It
            // comes once the rating no longer waits, as on a question card, and
            // not while one is being taken back.
            done={done && !holds && waits !== 'rating' && !undoing}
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
            {!locked && !waitsForFile && (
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
                                disabled={!flipped || saving}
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
                    {given && !holds && !deleted && (
                        <Button size="sm" variant="quiet" onClick={() => void handleUndo()} busy={undoing}
                            icon={<Undo2 className="w-4 h-4" aria-hidden="true" />}>
                            {t("Undo")}
                        </Button>
                    )}
                </div>
            )}
            {done && !holds && waits && <KeptNote saved={waits === 'saved'} centred className="mt-2" />}
            {editing && (
                <FlashcardEditor
                    card={fc}
                    onClose={() => setEditing(false)}
                    onSaved={handleSaved}
                    onDeleted={ids => {
                        // The other cards of the picture that went with it: nothing is left there to answer.
                        const gone = ids.filter(id => id !== fc.id);
                        if (gone.length) useStore.setState(s => ({ feedCards: s.feedCards.filter(c => !(c.kind === 'flashcard' && gone.includes(c.card.id) && !s.feedDone[c.key])) }));
                        if (!ids.includes(fc.id)) return;
                        setDeleted(true);
                        setGiven(null);
                        if (ref) void useItemReports.getState().refresh([ref]);
                    }}
                />
            )}
        </FeedCardShell>
    );
}
