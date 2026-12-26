import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight } from 'lucide-react';
import type { Flashcard } from '../../types';
import type { ReviewRating } from '../../utils/srs';
import { ContentLang } from '../../utils/contentLang';
import { contentDirection, isRtl } from '../../utils/direction';
import { flashcardRef } from '../../utils/itemReports';
import CardFace from '../CardFace';
import { parseCardMedia, type CardMediaRef } from '../CardMedia';
import Modal from '../Modal';
import ReportItem from '../ui/ReportItem';
import ScrollShade from '../ui/ScrollShade';
import { cx } from '../ui/vocabulary';
import { RATING_STYLES } from './ratingStyles';

export type ListedCard = Pick<Flashcard, 'id' | 'front' | 'back' | 'extra' | 'extra_front' | 'media' | 'say' | 'photo_uuid' | 'covers'> & { project_id?: number };

/**
 * The cards behind one count of the finish screen: each question with its
 * answer under it.
 *
 * A dialog and not a screen of its own, because it is as tall as its cards:
 * three cards on a whole screen were three rows over an empty page. No row
 * opens or closes: the question was answered a minute ago, so what is looked up
 * here is the answer, and one tap a card is a tap too many.
 */
export default function AnsweredCardsDialog({ rating, rows, projectId, goodSays, onClose }: {
    rating: ReviewRating;
    rows: { card: ListedCard; ratings: ReviewRating[] }[];
    /** The course the cards are from, when a card does not name its own. */
    projectId?: number;
    /** The Good button's own words in this run, when they were others. */
    goodSays?: string;
    onClose: () => void;
}) {
    const { t } = useTranslation();
    const { icon: Icon, tint, color } = RATING_STYLES[rating];
    const says = (r: ReviewRating) => (r === 'good' && goodSays) || t(RATING_STYLES[r].label);
    // The list takes the keyboard, so the arrow keys scroll it at once.
    const listRef = useRef<HTMLUListElement>(null);
    useEffect(() => { listRef.current?.parentElement?.focus({ preventScroll: true }); }, []);
    return (
        <Modal
            isOpen
            onClose={onClose}
            maxWidth="max-w-xl"
            fill
            title={says(rating)}
            note={t("{{count}} cards", { count: rows.length })}
            icon={<span className={cx('flex h-10 w-10 items-center justify-center rounded-xl', tint, color)}><Icon className="h-5 w-5" /></span>}
        >
            <ScrollShade
                // The ring is the frame's, over the shades: drawn on the list, they cut it off.
                frameClassName="flex min-h-24 flex-1 flex-col after:pointer-events-none after:absolute after:inset-0 after:rounded-b-2xl has-[>:focus-visible]:after:ring-2 has-[>:focus-visible]:after:ring-inset has-[>:focus-visible]:after:ring-focus"
                className="min-h-0 flex-1 overscroll-contain rounded-b-2xl px-6 py-4 outline-none"
                tabIndex={0}
                role="region"
                aria-label={says(rating)}
            >
                <ul ref={listRef} className="divide-y divide-hairline">
                    {rows.map(({ card, ratings }) => (
                        <li key={card.id} className="py-4 first:pt-1 last:pb-1">
                            {/* The flag in the row's corner, as every results list has it. "Reported"
                                and its Undo go under the card where they would leave its words no room,
                                and drop the flag's negative margins: a framed button shows them. */}
                            <div className="flex flex-wrap items-end justify-end gap-2">
                                <div className="min-w-0 flex-1 basis-28">
                                    <ContentLang projectId={card.project_id ?? projectId}>
                                        <ListedCardFace card={card} />
                                    </ContentLang>
                                    {ratings.length > 1 && <AnswersGiven ratings={ratings} says={says} dir={contentDirection(card.front || card.back)} />}
                                </div>
                                <ReportItem itemRef={flashcardRef(card)} surface="review" listed className="-me-2 -my-1 touch:-my-2.5 larger-ui:-my-2.5 has-[[role=status]]:m-0" />
                            </div>
                        </li>
                    ))}
                </ul>
            </ScrollShade>
        </Modal>
    );
}

function ListedCardFace({ card }: { card: ListedCard }) {
    const media = useMemo(() => {
        const { front, back } = parseCardMedia(card.media);
        // Both sides are on screen at once: a picture they share is shown once,
        // with the credit only the answer side carries (server/photoCards.js).
        const twin = (m: CardMediaRef, side: CardMediaRef[]) => side.find(o => o.hash === m.hash);
        return { front: front.map(m => ({ ...m, credit: m.credit ?? twin(m, back)?.credit })), back: back.filter(m => !twin(m, front)) };
    }, [card.media]);
    return <CardFace front={card.front} back={card.back} extra={card.extra} extraFront={card.extra_front} say={card.say} covers={card.covers} media={media} flipped size="feed" inList />;
}

/**
 * A card asked again: the answers it got, in the order given. The line
 * starts on the side the card's text does; the words and the arrow between
 * them read in the interface's direction, because the built stylesheet mirrors
 * an arrow by the page's language and never by the line it stands in.
 */
function AnswersGiven({ ratings, says, dir }: { ratings: ReviewRating[]; says: (r: ReviewRating) => string; dir?: 'ltr' | 'rtl' }) {
    return (
        <p dir={dir} className="mt-2 flex text-caption font-semibold">
            <span dir={isRtl() ? 'rtl' : 'ltr'} className="flex flex-wrap items-center gap-x-1.5">
                {ratings.map((r, i) => (
                    <span key={i} className="flex items-center gap-1.5">
                        {i > 0 && <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />}
                        <span className={RATING_STYLES[r].color}>{says(r)}</span>
                    </span>
                ))}
            </span>
        </p>
    );
}
