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
import { useElementWidth } from '../../hooks/useElementWidth';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useRootFontSize } from '../../hooks/useRootFontSize';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { cx } from '../ui/vocabulary';
import { coverState, type CardCovers } from '../../utils/covers';
import { fitPictureHeight } from '../../utils/fitPicture';
import CoverLayer from './CoverLayer';

/** A learner's own picture names no author. */
const NO_CREDIT = { author: null, licence: null, licenceUrl: null, sourceUrl: null };

/** Words beside the picture stand in a column at least this wide, in px. */
const WORDS_PX = 224;
const GAP_PX = 24;
/** In the feed, from this width: the words' column, the gap and a picture still worth looking at. */
const SIDE_BY_SIDE_REM = 32;
/** What the words, the button and the gaps take above and below the picture, about. */
const STACKED_WORDS_PX = 150;

/** The room a card has on its plate, in px, padding and the plate's own label left out. */
function roomOf(plate: HTMLElement, face: HTMLElement) {
    const pad = getComputedStyle(plate);
    // The plate's own words over the card ("Question"), where it has them inside.
    let label = 0;
    for (const el of plate.firstElementChild?.children ?? []) {
        if (el.contains(face)) continue;
        const css = getComputedStyle(el);
        label += (el as HTMLElement).offsetHeight + parseFloat(css.marginTop) + parseFloat(css.marginBottom);
    }
    return {
        w: plate.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight),
        h: plate.clientHeight - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom) - label,
    };
}

/**
 * How a card stands on a review plate: its words over the picture or beside
 * it, whichever shows the picture clearly larger, and the picture's height.
 * Both are set from the plate and the card, never from the side showing: the
 * learner is looking at a place on the picture when the card turns.
 *
 * A note is given its room when that leaves the picture a good size. Else the
 * card scrolls to it, and its first line and a half show, so it is not missed.
 */
function useSteadyPicture(face: HTMLElement | null, img: HTMLImageElement | null, note: { current: HTMLElement | null }, on: boolean, aspect: number, card: string) {
    const [beside, setBeside] = useState(false);
    useLayoutEffect(() => {
        const plate = face?.closest<HTMLElement>('[data-card-scroll]');
        if (!on || !face || !plate) return;
        const choose = () => {
            const { w, h } = roomOf(plate, face);
            const stacked = Math.min(h - STACKED_WORDS_PX, w / aspect);
            setBeside(Math.min(h, (w - WORDS_PX - GAP_PX) / aspect) > Math.max(96, stacked) * 1.15);
        };
        choose();
        const watch = new ResizeObserver(choose);
        watch.observe(plate);
        return () => watch.disconnect();
    }, [face, on, aspect]);
    useLayoutEffect(() => {
        const plate = face?.closest<HTMLElement>('[data-card-scroll]');
        if (!on || !face || !img || !plate) return;
        const fit = () => {
            const { h } = roomOf(plate, face);
            const box = img.closest<HTMLElement>('[data-cover-picture]')!;
            box.style.alignSelf = '';
            if (beside) {
                img.style.maxHeight = `${Math.max(96, h)}px`;
                // Words longer than the plate scroll past the picture, which stays in sight.
                if (face.offsetHeight > h + 1) box.style.alignSelf = 'start';
                return;
            }
            img.style.maxHeight = '';
            const full = img.offsetHeight;
            if (!full) return;
            const noteHeight = note.current?.offsetHeight ?? 0;
            const over = face.offsetHeight - h;
            const whole = fitPictureHeight(full, over);
            const peek = Math.min(noteHeight, 40);
            let height = whole >= full * 0.7 ? whole : fitPictureHeight(full, over - noteHeight + peek);
            // Large text on a small screen: the button goes under the edge too, its top half in sight.
            if (height < full * 0.6) {
                const below = face.offsetHeight - (box.offsetTop - face.offsetTop) - box.offsetHeight;
                height = fitPictureHeight(full, over - below + Math.min(below, 32));
            }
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
    }, [face, img, note, on, beside, card]);
    return on && beside;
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
export default function CoverFace({ covers, picture, heading, name, note, flipped, size, inList = false }: {
    covers: CardCovers;
    picture: CardMediaRef;
    heading: string;
    name: string;
    note?: string | null;
    flipped: boolean;
    size: 'feed' | 'review';
    /** One of many in a list to read: small, start-aligned, the part's name under the picture. */
    inList?: boolean;
}) {
    const { t, i18n } = useTranslation();
    const num = useNumberFormat();
    const lang = useContentLang();
    const review = size === 'review';
    const [img, setImg] = useState<HTMLImageElement | null>(null);
    const [failed, setFailed] = useState(false);
    const [lifted, setLifted] = useState<ReadonlySet<number> | 'all'>(new Set());
    const [face, setFace] = useState<HTMLDivElement | null>(null);
    const noteRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(useMemo(() => ({ current: face }), [face]));
    const rem = useRootFontSize();
    // A phone on its side has room for the words or the picture, not for one over the other.
    const low = useMediaQuery('(max-height: 30rem)') && width >= SIDE_BY_SIDE_REM * rem && !review && !inList && !failed;
    const steady = useSteadyPicture(face, img, noteRef, review && !failed, covers.w && covers.h ? covers.w / covers.h : 4 / 3, `${picture.hash}:${covers.ask}`);
    const beside = steady || low;
    /** Everything under the picture is laid out from the start too, where it moves the picture or the plate. */
    const held = review || low;
    /** Both sides' words are, wherever the card turns: a name of more lines than the question would push the picture down. */
    const heldWords = !inList;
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
    const answer = inList ? 'font-semibold text-strong' : 'font-medium text-accent-fg';
    const layer = { covers, flipped, lifted };

    return (
        <div ref={setFace} lang={lang} data-cover-card={beside ? 'beside' : 'over'}
            className={cx('w-full min-w-0', beside
                ? 'grid text-center grid-cols-[minmax(14rem,20rem)_auto] grid-rows-[1fr_auto_auto_auto_auto_1fr] items-center justify-center justify-items-center gap-x-6'
                : cx('flex flex-col', inList ? 'items-start gap-1.5 text-start' : 'items-center text-center', !inList && (review ? 'gap-3' : 'gap-2')))}>
            {heading.trim() && (
                <p dir={contentDirection(heading)} data-read-skip={flipped || undefined} className={cx(review ? 'text-base' : 'text-sm', 'max-w-lg text-secondary [overflow-wrap:anywhere]', beside && 'row-start-2 mb-2')}>
                    <CardText content={heading} />
                </p>
            )}
            {/* The question and the answer lie in one place, as high as the higher of the two. */}
            <div className={cx('grid items-center [&>*]:[grid-area:1/1]', inList ? 'order-1' : 'justify-items-center', beside && 'row-start-3')}>
                {(!flipped || heldWords) && (
                    <p lang={i18n.language} className={cx(line, 'text-strong', flipped && 'invisible')} aria-hidden={flipped || undefined} data-read-skip={flipped || undefined}>{question}</p>
                )}
                {(flipped || heldWords) && (name.trim()
                    ? <p dir={contentDirection(name)} className={cx(line, answer, !flipped && 'invisible')} aria-hidden={!flipped || undefined} data-read-skip={!flipped || undefined}><CardText content={name} /></p>
                    : <p lang={i18n.language} className={cx(line, 'text-secondary', !flipped && 'invisible')} aria-hidden={!flipped || undefined} data-read-skip={!flipped || undefined}>{t("The answer is on the picture")}</p>)}
            </div>
            {failed ? (
                <p role="status" className="flex items-center gap-2 rounded-lg bg-fill px-3 py-2 text-sm text-secondary">
                    <ImageOff className="h-4 w-4 shrink-0" aria-hidden="true" />{t("picture unavailable")}
                </p>
            ) : (
                <span dir="ltr" data-cover-picture data-marked-frame className={cx('block w-fit max-w-full', beside ? 'sticky top-0 col-start-2 row-span-6 row-start-1' : 'relative')}>
                    <PhotoOpener
                        className="rounded-lg"
                        picture={{
                            ...creditedPicture({ hash: picture.hash, width: covers.w, height: covers.h, ...NO_CREDIT, ...(picture.credit ?? {}) }, flipped && name.trim() ? name : heading.trim() || question),
                            ...(picture.credit ? {} : { footer: undefined }),
                            alt, covers: <CoverLayer {...layer} />,
                        }}
                    >
                        {/* In the feed a tall window gives the picture what the card's other parts leave of it, and the bar at the foot of a small one. */}
                        <img
                            ref={setImg}
                            src={`/api/media/${picture.hash}`}
                            alt={alt}
                            width={covers.w ?? undefined}
                            height={covers.h ?? undefined}
                            draggable={false}
                            onError={() => setFailed(true)}
                            className={`block h-auto w-auto max-w-full rounded-lg bg-[rgb(var(--picture-page))] ${review ? (beside ? '' : 'max-h-[60vh]') : inList ? 'max-h-48' : low ? 'max-h-[45dvh]' : 'max-h-[clamp(20rem,100dvh-34rem,34rem)] lg:max-h-[clamp(20rem,100dvh-30rem,34rem)]'}`}
                        />
                    </PhotoOpener>
                    <CoverLayer {...layer} onLift={n => setLifted(was => (was === 'all' ? was : new Set([...was, n])))} />
                </span>
            )}
            {/* Where the words are held, the answer's button and note hold their place before the turn, so
                turning the card moves nothing. */}
            {(flipped || held) && !inList && !failed && others > 0 && (
                <Button size="sm" variant="neutral" aria-pressed={lifted === 'all'} className={cx(!flipped && 'invisible', beside && 'row-start-5 mt-4')} data-read-skip={flipped ? undefined : true}
                    onClick={e => { e.stopPropagation(); setLifted(lifted === 'all' ? new Set() : 'all'); }}>
                    {lifted === 'all' ? t("Cover the other parts") : t("Show the other parts")}
                </Button>
            )}
            {(flipped || held) && note?.trim() && (
                <div ref={noteRef} className={cx(!flipped && 'invisible', inList && 'order-2', beside && 'row-start-4 mt-2')} aria-hidden={!flipped} data-read-skip={flipped ? undefined : true}>
                    <CardExtra text={note} size={size} className={inList ? '' : 'max-w-lg text-center'} />
                </div>
            )}
        </div>
    );
}
