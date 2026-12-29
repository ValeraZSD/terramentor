import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { Play, Pause, Square, Volume2, ImageOff } from 'lucide-react';
import { onActivateKey } from '../utils/a11y';
import { currentSpeaker, localVoicesFor, speak, stopSpeaking, subscribeSpeaking, watchVoices } from '../utils/readAloud';
import { useStore } from '../store';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { storedInfo as keptInfo, forgetStoredInfo } from '../utils/mediaDescriptions';
import type { MediaInfo } from '../types';
import { imageAltText, needsStoredDescription } from './cardImageAlt';
import type { PhotoCreditFields } from '../types';
import { PhotoOpener, creditedPicture } from './TopicPhoto';
import { FOCUS_RING } from './ui/vocabulary';
import { fitPictureHeight, scrollToAnswer } from '../utils/fitPicture';
import { heldFileUrl } from '../utils/unsavedFiles';

/**
 * The pictures and audio attached to one side of a flashcard.
 *
 * Media is structured data on the card (`flashcards.media`), not markdown in its
 * text, for three reasons:
 *
 *   1. **There is no markdown for a sound**, and an `<audio>` tag would have to be
 *      let through the shared sanitizer (`markdownSanitize.ts`) that every AI and
 *      IMPORTED string passes.
 *   2. **Card text is not ours to rewrite**: injected image syntax would make an
 *      imported deck's underscores and brackets parse as formatting.
 *   3. **Media must be enumerable** for the blob store's orphan sweep, which a hash
 *      inside prose is not.
 *
 * A clip carrying `at` (the card line the importer found it on) is drawn as a
 * button right after that line, which is its label; only clips with no line fall
 * back to the row under the card. So playback state lives in a PROVIDER around the
 * whole face (`CardAudioProvider`: the `<audio>` elements in deck order, which one
 * plays, the autoplay chain). `CardMedia` alone (the import preview) provides its
 * own.
 *
 * Autoplay is the caller's decision (`autoPlay`): right in a review session, where
 * the sound is the question; in the feed only on the learner's own flip, never on
 * scroll. Every clip also has a real button, since browsers refuse playback without
 * a gesture.
 */

export interface CardMediaRef {
    hash: string;
    kind: 'image' | 'audio';
    name?: string;
    alt?: string;
    /** The line of card text this clip was written on, if the deck placed it on one. */
    at?: string;
    /** The picture IS the question (a photo card's front): nothing may describe it by its answer. */
    prompt?: boolean;
    /** A topic photo's credit (server/photoCards.js): on the side that names it, the photo opens full screen with it. */
    credit?: PhotoCreditFields;
    /** The words the clip says (its card's speech mark), when the course named them. */
    say?: string;
}

export interface CardMediaSides {
    front: CardMediaRef[];
    back: CardMediaRef[];
}

/**
 * Validate one flat list of media references.
 *
 * The list comes from imports and other direct writers, so a malformed entry drops
 * out rather than reach `<img src>` or throw in a review. `hash` must match the
 * media endpoint's own format (`MEDIA_HASH_RE` in server/routes/media.js): anything but a
 * bare hash could carry a path or scheme into the URL built here.
 */
export function parseMediaList(raw: unknown): CardMediaRef[] {
    let v: any = raw;
    if (typeof raw === 'string') {
        try { v = JSON.parse(raw); } catch { return []; }
    }
    if (!Array.isArray(v)) return [];
    return v.filter(r => r && typeof r.hash === 'string' && /^[a-f0-9]{64}$/.test(r.hash)
        && (r.kind === 'image' || r.kind === 'audio'));
}

/**
 * Parse the `media` column (a JSON string from every endpoint). Malformed media
 * renders as none, never a crash.
 */
export function parseCardMedia(raw: unknown): CardMediaSides {
    const empty: CardMediaSides = { front: [], back: [] };
    if (!raw) return empty;
    let obj: any = raw;
    if (typeof raw === 'string') {
        try { obj = JSON.parse(raw); } catch { return empty; }
    }
    return { front: parseMediaList(obj?.front), back: parseMediaList(obj?.back) };
}

const srcFor = (hash: string) => heldFileUrl(hash) ?? `/api/media/${hash}`;

// A file's stored description, looked up once per file per page load; what is
// kept and what is asked again is `utils/mediaDescriptions.ts`.
function storedInfo(hash: string): Promise<MediaInfo | null> {
    return keptInfo(hash, api.mediaInfo);
}
/** Drop a file's cached description after it was edited, so the next card reads the new one. */
export function forgetMediaInfo(hash: string) {
    forgetStoredInfo(hash);
}

// ---- playback: one engine per card side --------------------------------------

interface AudioEngine {
    items: CardMediaRef[];
    playing: number | null;
    toggle: (index: number) => void;
    /** Silence every clip: the device's voice is about to speak a line. */
    stop: () => void;
}

/** The provider that is playing: several cards can be on one screen, and one sound plays at a time. */
let sounding: { owner: object; stop: () => void } | null = null;

const AudioCtx = createContext<AudioEngine | null>(null);

/**
 * Owns this side's `<audio>` elements and which clip is playing. The opening
 * sequence goes in deck order, as in Anki (the word, then its sentence), one
 * clip per line (below).
 *
 * `lineOf` names the card line a clip belongs to ('' for none). A line may carry
 * the same words in two voices; the opening sequence says each line ONCE, with
 * its first clip, and the line's button holds the rest (`LineClipsButton`).
 *
 * `replay` are clips with a button on this side that the opening sequence never
 * plays: the question's recordings on the answer side, heard a moment ago.
 */
export function CardAudioProvider({ items: own, replay, autoPlay = false, lineOf, children }: {
    items: CardMediaRef[];
    replay?: CardMediaRef[];
    autoPlay?: boolean;
    lineOf?: (item: CardMediaRef) => string;
    children: ReactNode;
}) {
    const items = replay?.length ? [...own, ...replay] : own;
    const [playing, setPlaying] = useState<number | null>(null);
    const refs = useRef<(HTMLAudioElement | null)[]>([]);
    // Whether this run is the side's opening sequence, which chains clip to clip.
    // A PRESSED clip plays once and stops.
    const chaining = useRef(false);
    // The clip this run last started: a late failure of an older attempt acts on nothing.
    const current = useRef<number | null>(null);
    const key =`${own.length}:${items.map(i => i.hash).join(',')}`;
    // The opening sequence: every clip in deck order, but a line already said is skipped.
    const sequence = useMemo(() => {
        const said = new Set<string>();
        const out: number[] = [];
        own.forEach((item, i) => {
            const line = lineOf?.(item) ?? '';
            if (line && said.has(line)) return;
            if (line) said.add(line);
            out.push(i);
        });
        return out;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);

    const stopAll = () => {
        refs.current.forEach(a => { if (a) { a.pause(); a.currentTime = 0; } });
        chaining.current = false;
        current.current = null;
        if (sounding?.owner === refs) sounding = null;
        setPlaying(null);
    };

    const play =(i: number, { chain = false } = {}) => {
        refs.current.forEach((a, j) => { if (a && j !== i) { a.pause(); a.currentTime = 0; } });
        const el = refs.current[i];
        if (!el) return;
        // One sound at a time: a clip silences a line the device was saying.
        stopSpeaking();
        if (sounding && sounding.owner !== refs) sounding.stop();
        sounding = { owner: refs, stop: stopAll };
        el.currentTime = 0;
        chaining.current = chain;
        current.current = i;
        setPlaying(i);
        // A rejected play() is autoplay policy, or this clip paused before it
        // started because another was pressed; the button still works. Only
        // this clip's state is cleared: the pressed one may be playing now.
        // A source that cannot load rejects too (NotSupportedError), and a clip
        // that failed once does so with no second error event: that is a load
        // failure, handled like one.
        el.play().catch((err: unknown) => {
            if ((err as { name?: string } | null)?.name === 'NotSupportedError') failed(i);
            else setPlaying(p => (p === i ? null : p));
        });
    };

    // A clip that cannot load does not end the opening sequence: the line's next
    // voice says it instead, else the next line. Reached from the error event and
    // from a rejected play(), often both for one failure: only the attempt still
    // current acts, so the fallback runs once.
    const failed = (i: number) => {
        if (current.current !== i || !chaining.current) { setPlaying(p => (p === i ? null : p)); return; }
        const line = lineAt(i);
        const other = line ? own.findIndex((_, j) => j > i && lineAt(j) === line) : -1;
        if (other >= 0) play(other, { chain: true });
        else advance(i);
    };

    // After clip `i`: the next of the opening sequence, but only when THIS run
    // began as one. Not `autoPlay`, which stays true for the whole card.
    // A line's other voice stands in for its sequence clip, so its step is the line's.
    const lineAt = (i: number) => (i < own.length ? lineOf?.(own[i]) ?? '' : '');
    const advance = (i: number) => {
        const line = lineAt(i);
        const step = sequence.findIndex(s => s === i || (!!line && lineAt(s) === line));
        const next = step >= 0 ? sequence[step + 1] : undefined;
        if (next !== undefined && chaining.current) play(next, { chain: true });
        else { chaining.current = false; current.current = null; setPlaying(null); }
    };

    // Settings → Accessibility can turn the opening sequence off: sound that
    // starts by itself talks over a screen reader. Every clip keeps its button.
    const autoAllowed = useStore(s => s.a11y.cardAudioAutoplay);
    useEffect(() => {
        if (autoPlay && autoAllowed && sequence.length) play(sequence[0], { chain: true });
        else stopAll();
        return stopAll;
        // Re-runs when the side changes (a new set of hashes), never on re-render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, autoPlay, autoAllowed]);

    const engine = useMemo<AudioEngine>(() => ({
        items,
        playing,
        toggle: (i) => (playing === i ? stopAll() : play(i)),
        stop: () => { if (playing !== null) stopAll(); },
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [key, playing]);

    return (
        <AudioCtx.Provider value={engine}>
            {items.map((item, i) => (
                <audio
                    key={`${item.hash}-${i}`}
                    ref={el => { refs.current[i] = el; }}
                    src={srcFor(item.hash)}
                    preload="none"
                    onEnded={() => advance(i)}
                    onError={() => failed(i)}
                />
            ))}
            {children}
        </AudioCtx.Provider>
    );
}

/** Where a clip sits in the engine's list: the same object, else the same file. */
const clipIndex = (engine: AudioEngine, item: CardMediaRef) => {
    const index = engine.items.indexOf(item);
    return index >= 0 ? index : engine.items.findIndex(x => x.hash === item.hash);
};

/**
 * One clip's button in the row under the card, for a clip that names no line.
 * `number` is its place in that row when the row holds more than one; the
 * engine's list is no guide, it also holds the clips placed beside lines.
 */
export function AudioClipButton({ item, number }: { item: CardMediaRef; number?: number }) {
    const { t } = useTranslation();
    const engine = useContext(AudioCtx);
    if (!engine) return null;
    const index = clipIndex(engine, item);
    if (index < 0) return null;
    const isPlaying = engine.playing === index;
    const name = item.at || item.name || `Clip ${number ?? 1}`;
    return (
        <button
            type="button"
            data-media-control
            // Only the button stops propagation (play must not flip the card);
            // the region around it must not, or tapping the card stops flipping.
            onClick={e => { e.stopPropagation(); engine.toggle(index); }}
            onKeyDown={e => { e.stopPropagation(); onActivateKey(() => engine.toggle(index))(e); }}
            aria-label={isPlaying ? t("Stop: {{name}}", { name }) : t("Play: {{name}}", { name })}
            title={item.name || undefined}
            className={`inline-flex shrink-0 items-center justify-center gap-2 rounded-full text-sm font-medium transition-colors px-3 py-2 min-h-[44px] ${soundFill(isPlaying)}`}
        >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            {number
                ? <span>{number}</span>
                : <Volume2 className="w-4 h-4" aria-hidden="true" />}
        </button>
    );
}

/**
 * The one button after a card line that carries recordings of itself. `label`
 * is the line, which is what a screen reader hears. A line recorded in two
 * voices still has ONE button: each press says it in the next voice, so a
 * learner hears the same words from more than one speaker, and after the
 * opening sequence said the line, the first press is the other voice.
 */
export function LineClipsButton({ items, label }: { items: CardMediaRef[]; label: string }) {
    const { t } = useTranslation();
    const engine = useContext(AudioCtx);
    const [turn, setTurn] = useState(0);
    const indexes = engine ? items.map(item => clipIndex(engine, item)).filter(i => i >= 0) : [];
    const sounding = engine && engine.playing !== null ? indexes.indexOf(engine.playing) : -1;
    // Whichever of this line's clips was heard last, the next press is the one after it.
    useEffect(() => {
        if (sounding >= 0) setTurn(sounding + 1);
    }, [sounding]);
    if (!engine || !indexes.length) return null;
    const isPlaying = sounding >= 0;
    const press = () => engine.toggle(isPlaying ? indexes[sounding] : indexes[turn % indexes.length]);
    return (
        <button
            type="button"
            data-media-control
            onClick={e => { e.stopPropagation(); press(); }}
            aria-label={isPlaying ? t("Stop: {{name}}", { name: label }) : t("Play: {{name}}", { name: label })}
            title={isPlaying ? t("Stop: {{name}}", { name: label }) : t("Play: {{name}}", { name: label })}
            className={lineSoundClass(isPlaying)}
        >
            {isPlaying ? <Square className="w-4 h-4" aria-hidden="true" /> : <Volume2 className="w-4 h-4" aria-hidden="true" />}
        </button>
    );
}

const soundFill = (on: boolean) => (on
    ? 'bg-accent text-white'
    : 'bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-600');

/**
 * The round button after a card line, one look whatever makes the sound: a
 * recording the card carries, or the device's own voice. A learner hears "this
 * line, said"; which of the two is behind it is not theirs to tell apart.
 * It flows inline after the line's last word, and is held to that word's row
 * only when mounted as `CardText`'s `tail` (see `LineTail`): on its own a
 * button may wrap onto a row between two lines. On touch the press area grows to 44 px through an invisible ring
 * (`before:`), not the circle: a 44 px circle inside a line of text would push
 * that row half a line away from the one above it. (With "Larger text and
 * buttons" on, every button's floor is 44 px, this one too: that setting asks
 * for bigger targets over a tight line.) A native button with no key handler of
 * its own: Enter and Space press it, and the card's flip ignores keys pressed
 * on a control inside it (`onActivateKey`).
 */
const lineSoundClass = (on: boolean) =>
    `relative inline-flex shrink-0 items-center justify-center rounded-full text-sm font-medium transition-colors h-8 w-8 align-middle ms-2 [touch-action:manipulation] select-none ${FOCUS_RING} touch:before:absolute touch:before:-inset-1.5 touch:before:content-[''] ${soundFill(on)}`;

/** Whether this device has a voice of its own for `lang`. Follows the voice list, which loads late. */
export function useHasLocalVoice(lang: string | null | undefined): boolean {
    return useSyncExternalStore(watchVoices, () => !!lang && localVoicesFor(lang).length > 0, () => false);
}

/**
 * The device's own voice saying one line of a language course's card, for a
 * line the card has no recording of. `text` is what to say (the line's words in
 * the learned language, `utils/pronunciation.ts`), and also the button's name:
 * a label before it in another language ("Пример: …") is not said, so it is
 * not named either. Local voices only, as everywhere in the app
 * (`utils/readAloud.ts`): the caller shows this only when the device has one
 * for `lang`.
 */
export function SpeakLineButton({ text, lang }: { text: string; lang: string }) {
    const { t } = useTranslation();
    const rate = useStore(s => s.a11y.speechRate);
    const engine = useContext(AudioCtx);
    const id = useId();
    const speaking = useSyncExternalStore(subscribeSpeaking, currentSpeaker) === id;
    // The card moved on: whatever this line was saying ends with it.
    useEffect(() => () => { if (currentSpeaker() === id) stopSpeaking(); }, [id]);
    const press = () => {
        if (speaking) { stopSpeaking(); return; }
        engine?.stop();
        sounding?.stop();
        speak(id, text, lang, rate);
    };
    return (
        <button
            type="button"
            data-media-control
            data-read-skip
            onClick={e => { e.stopPropagation(); press(); }}
            aria-label={speaking ? t("Stop: {{name}}", { name: text }) : t("Play: {{name}}", { name: text })}
            title={speaking ? t("Stop: {{name}}", { name: text }) : t("Play: {{name}}", { name: text })}
            className={lineSoundClass(speaking)}
        >
            {speaking ? <Square className="w-4 h-4" aria-hidden="true" /> : <Volume2 className="w-4 h-4" aria-hidden="true" />}
        </button>
    );
}

// ---- the media region under the words ---------------------------------------

interface Props {
    media: CardMediaRef[];
    /** Start playing audio as soon as this side is shown. See the note above. */
    autoPlay?: boolean;
    /**
     * Image size: largest in a review session, smallest in the import preview,
     * where a picture only shows that media came across.
     */
    size?: 'feed' | 'review' | 'preview';
    /** What the card says its picture is (its answer): the name a credited photo opens under. */
    title?: string;
    className?: string;
}

export default function CardMedia(props: Props) {
    const engine = useContext(AudioCtx);
    if (engine) return <MediaRegion {...props} />;
    // On its own (the import preview) this side's clips are its whole list.
    const audio = props.media.filter(m => m.kind === 'audio');
    return (
        <CardAudioProvider items={audio} autoPlay={props.autoPlay}>
            <MediaRegion {...props} />
        </CardAudioProvider>
    );
}

function MediaRegion({ media, size = 'feed', title, className = '' }: Props) {
    const images = useMemo(() => media.filter(m => m.kind === 'image'), [media]);
    const audio = useMemo(() => media.filter(m => m.kind === 'audio'), [media]);
    if (!media.length) return null;

    return (
        // `w-full min-w-0` so a wide child is constrained by the card.
        // Clips before pictures, as Anki draws them: audio belongs to the words
        // above, the picture to the whole card.
        // Not `h-full justify-center`: centring in a box too short overflows both
        // ways, over the text above (see CardFace). The card scrolls instead.
        <div className={`flex w-full min-w-0 flex-col items-center gap-3 ${className}`}>
            {audio.length > 0 && (
                <div className="flex flex-wrap items-center justify-center gap-2 shrink-0">
                    {audio.map((item, i) => <AudioClipButton key={`${item.hash}-${i}`} item={item} number={audio.length > 1 ? i + 1 : undefined} />)}
                </div>
            )}
            {images.map((m, i) => <CardImage key={`${m.hash}-${i}`} item={m} size={size} title={title} />)}
        </div>
    );
}

/**
 * On a card whose plate is too short for it (`data-card-scroll`, the review
 * plates), the picture gives up the missing height, keeping its shape, down to
 * half its own (fitPictureHeight); past that the plate scrolls as before. So
 * the back's picture is seen whole under its answer, not cut by the ratings.
 * Measured with the picture at its usual size each time, so the plate growing
 * or shrinking (a flip, a resize, new text) fits it again without feeding on
 * itself. Keyed on the element: a flip can swap the <img> (the back's opener
 * wraps it), and the new one must be fitted, not the detached old one.
 */
function useFitInCard(img: HTMLImageElement | null, on: boolean) {
    useLayoutEffect(() => {
        const plate = img?.closest<HTMLElement>('[data-card-scroll]');
        if (!on || !img || !plate) return;
        let frame = 0;
        const fit = () => {
            img.style.maxHeight = '';
            const full = img.offsetHeight;
            if (!full) return;
            const over = plate.scrollHeight - plate.clientHeight;
            if (over > 0) img.style.maxHeight = `${fitPictureHeight(full, over)}px`;
        };
        const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit); };
        fit();
        img.addEventListener('load', later);
        const watch = new ResizeObserver(later);
        watch.observe(plate);
        if (plate.firstElementChild) watch.observe(plate.firstElementChild);
        // Shorter text on the next side leaves both boxes the same size (the
        // content is min-h-full), so a change of content refits too.
        const edits = new MutationObserver(later);
        edits.observe(plate, { childList: true, subtree: true, characterData: true });
        return () => {
            cancelAnimationFrame(frame);
            watch.disconnect();
            edits.disconnect();
            img.removeEventListener('load', later);
            img.style.maxHeight = '';
        };
    }, [img, on]);
}

/** Room kept around an answer that was scrolled to, in px. */
const ANSWER_GAP = 16;

/**
 * An answer under the question's picture may be below the end of a short
 * plate, even with the picture at its smallest: scroll the plate to it when the
 * card turns, and back to the start when it leaves. `card` names the card, for
 * a surface that keeps its face mounted from one to the next.
 */
export function useAnswerInView(answer: RefObject<HTMLElement | null>, on: boolean, card: string) {
    useLayoutEffect(() => {
        const line = answer.current;
        const plate = line?.closest<HTMLElement>('[data-card-scroll]');
        if (!on || !line || !plate) return;
        let frame = 0;
        const show = () => {
            const box = line.getBoundingClientRect();
            const start = plate.getBoundingClientRect().top - plate.scrollTop;
            plate.scrollTop = scrollToAnswer(box.top - start - ANSWER_GAP, box.bottom - start + ANSWER_GAP, plate.clientHeight);
        };
        // After the picture was fitted (useFitInCard), which a load does a frame later.
        const next = (then: () => void) => { cancelAnimationFrame(frame); frame = requestAnimationFrame(then); };
        const loaded = () => next(() => next(show));
        next(show);
        plate.addEventListener('load', loaded, true);
        return () => {
            cancelAnimationFrame(frame);
            plate.removeEventListener('load', loaded, true);
            plate.scrollTop = 0;
        };
    }, [answer, on, card]);
}

function CardImage({ item, size, title }: { item: CardMediaRef; size: 'feed' | 'review' | 'preview'; title?: string }) {
    const { t } = useTranslation();
    const [failed, setFailed] = useState(false);
    const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
    useFitInCard(imgEl, size === 'review' && !failed);
    const [info, setInfo] = useState<MediaInfo | null>(null);
    useEffect(() => {
        if (!needsStoredDescription(item)) return;
        let live = true;
        void storedInfo(item.hash).then(found => { if (live) setInfo(found); });
        return () => { live = false; };
    }, [item.hash, item.alt, item.prompt]);

    // Never `alt=""`: a card picture is content. See imageAltText for the order.
    const alt = imageAltText(item, info, description => t("AI description: {{description}}", { description }), t("Photo to recognise"));

    if (failed) {
        return (
            <div className="flex max-w-full items-center gap-2 text-xs text-slate-600 dark:text-slate-300 px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800">
                <ImageOff className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate" title={(!item.prompt && item.name) || undefined}>
                    {item.name && !item.prompt ? `${item.name} — ` : ''}{t("picture unavailable")}
                </span>
            </div>
        );
    }
    const img = (
        <img
            ref={setImgEl}
            src={srcFor(item.hash)}
            alt={alt}
            title={(!item.prompt && item.alt) || undefined}
            loading="lazy"
            decoding="async"
            onError={() => setFailed(true)}
            // No plate behind it: deck art is mostly transparent, and a tinted box
            // invents a frame. A plain height cap the plate may lower (useFitInCard),
            // since the card scrolls (see CardFace).
            className={`max-w-full rounded-xl object-contain ${size === 'review' ? 'max-h-64 sm:max-h-80' : size === 'preview' ? 'max-h-32' : 'max-h-56'
                }`}
        />
    );
    if (!item.credit || size === 'preview') return img;
    // A topic photo on the side that names it opens full screen, its credit
    // there (TopicPhoto.tsx). The press is the button's own, so it does not
    // turn the card (useTapGuard), and nor does a press in the viewer.
    const name = item.alt?.trim() || title?.trim() || info?.description?.trim() || alt;
    return (
        <PhotoOpener picture={creditedPicture({ hash: item.hash, ...item.credit }, name)} className="rounded-xl">
            {img}
        </PhotoOpener>
    );
}
