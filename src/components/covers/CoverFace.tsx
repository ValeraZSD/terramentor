import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import CardText from '../CardText';
import CardExtra from '../CardExtra';
import type { CardMediaRef } from '../CardMedia';
import { creditedPicture, PhotoOpener } from '../TopicPhoto';
import { Button } from '../ui/Button';
import { useContentLang } from '../../utils/contentLang';
import { contentDirection } from '../../utils/direction';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { cx } from '../ui/vocabulary';
import { coverState, type CardCovers } from '../../utils/covers';
import { fitPictureHeight } from '../../utils/fitPicture';
import CoverLayer from './CoverLayer';

/** A learner's own picture names no author. */
const NO_CREDIT = { author: null, licence: null, licenceUrl: null, sourceUrl: null };

/** A note this high, about three lines, is seen without scrolling. */
const SHORT_NOTE_PX = 84;

/**
 * The picture's height on a review plate, set once for a card and not again when it turns: the
 * learner is looking at a place on it. A short note is given its room; a long one scrolls.
 */
function useSteadyHeight(img: HTMLImageElement | null, note: { current: HTMLElement | null }, on: boolean, beside: boolean, card: string) {
    useLayoutEffect(() => {
        const plate = img?.closest<HTMLElement>('[data-card-scroll]');
        if (!on || !img || !plate) return;
        const fit = () => {
            img.style.maxHeight = '';
            const full = img.offsetHeight;
            if (!full) return;
            const content = plate.firstElementChild as HTMLElement | null;
            const pad = getComputedStyle(plate);
            const room = plate.clientHeight - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom);
            // Its own height, not the least height that centres a short card.
            const high = (els: Element[]) => els.reduce((sum, el) => {
                const css = getComputedStyle(el);
                return sum + (el as HTMLElement).offsetHeight + parseFloat(css.marginTop) + parseFloat(css.marginBottom);
            }, 0);
            const parts = [...(content?.children ?? [])];
            if (beside) {
                img.style.maxHeight = `${Math.max(96, room - high(parts.filter(el => !el.contains(img))))}px`;
                return;
            }
            const used = high(parts);
            const noteHeight = note.current?.offsetHeight ?? 0;
            const beforeNote = fitPictureHeight(full, used - noteHeight - room);
            const withNote = fitPictureHeight(full, used - Math.max(0, noteHeight - SHORT_NOTE_PX) - room);
            // The note's room never comes out of a picture that is small already: then the note scrolls.
            const height = withNote >= full * 0.75 ? withNote : beforeNote;
            if (height < full) img.style.maxHeight = `${height}px`;
        };
        fit();
        img.addEventListener('load', fit);
        const watch = new ResizeObserver(fit);
        watch.observe(plate);
        return () => {
            watch.disconnect();
            img.removeEventListener('load', fit);
        };
    }, [img, note, on, beside, card]);
}

/**
 * A card that asks for one covered part of a picture, on the side showing.
 *
 * The picture is the question, so it stays where it is when the card turns: the
 * question's line becomes the part's name, the cover comes off in its place,
 * and nothing else moves. The other parts stay covered on the answer side (they
 * are the next cards' questions) until the learner lifts them.
 *
 * A press on the picture opens it full screen with its covers on
 * (`ImageViewer`): labels on a diagram are small on a phone.
 */
export default function CoverFace({ covers, picture, heading, name, note, flipped, size }: {
    covers: CardCovers;
    picture: CardMediaRef;
    heading: string;
    name: string;
    note?: string | null;
    flipped: boolean;
    size: 'feed' | 'review';
}) {
    const { t, i18n } = useTranslation();
    const num = useNumberFormat();
    const lang = useContentLang();
    const review = size === 'review';
    const [img, setImg] = useState<HTMLImageElement | null>(null);
    const [failed, setFailed] = useState(false);
    const [lifted, setLifted] = useState<ReadonlySet<number> | 'all'>(new Set());
    const noteRef = useRef<HTMLDivElement>(null);
    /** A phone on its side has no height for words over a picture: they stand beside it. */
    const beside = useMediaQuery('(max-height: 30rem) and (min-width: 36rem)') && review;
    useSteadyHeight(img, noteRef, review && !failed, beside, `${picture.hash}:${covers.ask}`);
    // The next card, and the same card asked again, start with every cover on.
    useEffect(() => { setLifted(new Set()); setFailed(false); }, [picture.hash, covers.ask, flipped]);

    const words = useMemo(() => {
        const own = covers.shapes.find(s => coverState(s, covers, false) === 'asked')!.at;
        const x = Math.round((own[0] + own[2]) * 50), y = Math.round((own[1] + own[3]) * 50);
        return { x, y };
    }, [covers]);
    const others = covers.hide === 'all' ? new Set(covers.shapes.filter(s => s.n !== covers.ask).map(s => s.n)).size : 0;
    const place = t("The part asked about is {{x}}% from the left of the picture and {{y}}% from the top.", { x: num(words.x), y: num(words.y) });
    const alt = [heading.trim(), t("Picture with a covered part."), place].filter(Boolean).join(' ');
    const question = t("Which part is this?");
    const line = `${review ? 'text-xl sm:text-2xl' : 'text-base'} leading-relaxed max-w-lg [overflow-wrap:anywhere]`;
    const layer = { covers, flipped, lifted };

    return (
        <div lang={lang} data-cover-card className={cx('w-full min-w-0 text-center', beside ? 'mx-auto grid max-w-2xl grid-cols-[minmax(0,1fr)_auto] items-center justify-items-center gap-x-6 gap-y-1' : 'flex flex-col items-center', !beside && (review ? 'gap-3' : 'gap-2'))}>
            <div className="contents">
                {heading.trim() && (
                    <p dir={contentDirection(heading)} data-read-skip={flipped || undefined} className={`${review ? 'text-base' : 'text-sm'} max-w-lg text-secondary [overflow-wrap:anywhere]`}>
                        <CardText content={heading} />
                    </p>
                )}
                {!flipped
                    ? <p lang={i18n.language} className={`${line} text-strong`}>{question}</p>
                    : name.trim()
                        ? <p dir={contentDirection(name)} className={`${line} font-medium text-accent-fg`}><CardText content={name} /></p>
                        : <p lang={i18n.language} className={`${line} text-secondary`}>{t("The part is uncovered on the picture.")}</p>}
            </div>
            {failed ? (
                <p role="status" className="flex items-center gap-2 rounded-lg bg-fill px-3 py-2 text-sm text-secondary">
                    <ImageOff className="h-4 w-4 shrink-0" aria-hidden="true" />{t("picture unavailable")}
                </p>
            ) : (
                <span dir="ltr" className={cx('relative block w-fit max-w-full', beside && 'col-start-2 row-span-4 row-start-1')}>
                    <PhotoOpener
                        className="rounded-lg"
                        picture={{
                            ...creditedPicture({ hash: picture.hash, width: covers.w, height: covers.h, ...NO_CREDIT, ...(picture.credit ?? {}) }, flipped && name.trim() ? name : heading.trim() || question),
                            ...(picture.credit ? {} : { footer: undefined }),
                            alt, covers: layer,
                        }}
                    >
                        <img
                            ref={setImg}
                            src={`/api/media/${picture.hash}`}
                            alt={alt}
                            width={covers.w ?? undefined}
                            height={covers.h ?? undefined}
                            draggable={false}
                            onError={() => setFailed(true)}
                            className={`block h-auto w-auto max-w-full rounded-lg bg-[rgb(var(--picture-page))] ${review ? 'max-h-[60vh]' : 'max-h-80'}`}
                        />
                    </PhotoOpener>
                    <CoverLayer {...layer} onLift={n => setLifted(was => (was === 'all' ? was : new Set([...was, n])))} />
                </span>
            )}
            {/* On a review plate the answer's button and note hold their place before the turn, so
                turning the card moves nothing. */}
            {(flipped || review) && !failed && others > 0 && (
                <Button size="sm" variant="neutral" aria-pressed={lifted === 'all'} className={flipped ? '' : 'invisible'} data-read-skip={flipped ? undefined : true}
                    onClick={e => { e.stopPropagation(); setLifted(lifted === 'all' ? new Set() : 'all'); }}>
                    {lifted === 'all' ? t("Cover the other parts") : t("Show the other parts")}
                </Button>
            )}
            {(flipped || review) && note?.trim() && (
                <div ref={noteRef} className={flipped ? '' : 'invisible'} aria-hidden={!flipped} data-read-skip={flipped ? undefined : true}>
                    <CardExtra text={note} size={size} className="max-w-lg text-center" />
                </div>
            )}
        </div>
    );
}
