import { useTranslation } from 'react-i18next';
import CardText from './CardText';
import { splitWordReading, hasRichCardText, contextSentence, stripCardMarkup } from '../utils/cardText';

/** A line with markup, readings and spacing removed, for telling twins apart. */
const bareLine = (s: string) => stripCardMarkup(s).replace(/\s+/g, ' ').trim().toLowerCase();
import CardExtra from './CardExtra';
import { useMemo, useRef, type ReactNode } from 'react';
import CardMedia, { CardMediaSides, CardAudioProvider, LineClipsButton, SpeakLineButton, useAnswerInView, useHasLocalVoice, type CardMediaRef } from './CardMedia';
import { useContentLang, useCourseLanguages } from '../utils/contentLang';
import { contentDirection } from '../utils/direction';
import { spokenLine } from '../utils/pronunciation';
import { isVoiceClip, lineKey, parseSpeechMarks } from '../../server/speechMarks.js';
import { isPhotoPromptCard } from '../utils/photoCard';
import { parseCovers } from '../utils/covers';
import CoverFace from './covers/CoverFace';
import { PhotoCredit } from './TopicPhoto';

interface Props {
    front: string;
    back: string;
    extra?: string | null;
    /** Supporting lines the deck's author printed on the QUESTION side (the
     *  example sentence, for a vocabulary deck). Read from the card template at
     *  import; absent for cards nothing said this about. */
    extraFront?: string | null;
    flipped: boolean;
    media: CardMediaSides;
    /** The card's speech marks (`flashcards.say`), as stored. See below. */
    say?: string | null;
    /** The drawing of a card that asks for a covered part of its picture (`flashcards.covers`), as stored. */
    covers?: string | null;
    /** Play this side's clips as soon as it is shown. See CardMedia. */
    autoPlay?: boolean;
    /** The question side never spoke by itself here (the feed), so the flip
     *  says the question's recordings first, then the answer's. */
    sayQuestion?: boolean;
    size?: 'feed' | 'review';
    /** One of many in a list to read (`AnsweredCardsDialog`), not a card to
     *  turn: both sides at once, the lines start-aligned, the question strong
     *  and the answer plain under it. Goes with `flipped`. */
    inList?: boolean;
}

/**
 * What is actually written on a flashcard, on whichever side is showing.
 *
 * ## The question does not leave when the answer arrives
 *
 * Flipping does not replace the front with the back: a bare answer such as
 * "(not) very, (not) much" gives no sign of which word it is the meaning OF.
 * That is fine for a two-word card you just looked at and wrong the moment
 * anything else is on screen — a picture, three supporting lines, two audio
 * clips — because by the time you have read all of it the prompt is gone and
 * there is nothing to check the answer AGAINST. Anki keeps the question at the
 * top of the answer, above a rule, and it is right: an answer is only meaningful
 * next to its question.
 *
 * The question keeps the SAME typography on both sides. Redrawing it smaller on
 * the flip would move every line under it, and a review session is a rhythm of
 * flips — a card that resizes itself twice a second is exhausting to read.
 *
 * ## This is CONTENT. It does not fit itself to a box.
 *
 * A face that is `h-full` with `shrink-0` words and a `flex-1 min-h-0` media
 * region squeezes the media region below the height its own children need, and
 * `justify-center` on an overflowing flex column overflows in BOTH directions —
 * so the audio row rides UP over the last lines of the example sentence and the
 * picture spills past the bottom of the card. Nothing can scroll to any of it,
 * because the overflow is inside a fixed-height flex box and the page cannot
 * reach it either. A card with two clips and a picture is the normal case, not
 * an edge one.
 *
 * So the face does not fit itself. It is a plain column of content, the SURFACE it
 * sits on scrolls (see `GlobalFlashcardReview`, `FlashcardView`), and the
 * picture is capped at a readable size instead of being handed the slack. A
 * short card is still centred, because the scroll container centres content that
 * fits; a long one scrolls inside the card while the rating buttons stay put.
 *
 * The three review surfaces (session, node panel, feed) all render through here
 * so they cannot drift apart; only the type scale differs.
 */
export default function CardFace({ covers, ...props }: Props) {
    const drawing = useMemo(() => parseCovers(covers), [covers]);
    const picture = drawing && props.media.front.find(m => m.kind === 'image');
    if (!drawing || !picture) return <WordsFace {...props} />;
    return <CoverFace covers={drawing} picture={picture} heading={props.front} name={props.back} note={props.extra} flipped={props.flipped} size={props.size ?? 'review'} inList={props.inList} />;
}

/** A card of words, with whatever pictures and recordings go with them. */
function WordsFace({ front, back, extra, extraFront, flipped, media, say, autoPlay = false, sayQuestion = false, size = 'review', inList = false }: Omit<Props, 'covers'>) {
    const review = size === 'review';
    const lang = useContentLang();
    // A review session is read at arm's length for an hour at a time, and
    // answers may carry furigana whose ruby is a fraction of the body size —
    // so the body size is what decides whether the reading is legible at all.
    const big = review ? 'text-xl sm:text-2xl leading-relaxed' : 'text-base leading-relaxed';
    // The card's lines are centred, so each box is as wide as its longest
    // word; `anywhere` lets a word wider than the panel (a URL, a long Korean
    // word kept whole) break rather than run off the card.
    const wrap = '[overflow-wrap:anywhere]';
    // In a list a line is as wide as the list, so right-to-left text starts at its edge.
    const width = inList ? 'w-full' : 'max-w-lg';
    const question = inList ? 'text-body font-semibold text-strong' : `${big} text-slate-800 dark:text-slate-100`;
    const answer = inList ? 'text-body text-normal' : `${big} text-accent-fg font-medium`;
    // What a credited photo opens under: the answer, once it is on screen.
    const photoTitle = flipped ? stripCardMarkup(back) : undefined;
    const sideMedia = flipped ? media.back : media.front;
    const onBoth = flipped ? media.back.filter(m => m.kind === 'image' && media.front.some(f => f.hash === m.hash)) : [];
    const stays = inList ? [] : onBoth;
    const answerLine = useRef<HTMLParagraphElement>(null);
    useAnswerInView(answerLine, stays.length > 0, `${front}\n${back}\n${stays[0]?.hash}`);
    const { t, i18n } = useTranslation();
    // A card whose front is only the photo asked about (server/photoCards.js).
    const photoPrompt = isPhotoPromptCard(front, media);
    // **A clip sits beside the line it was written on.** The importer records
    // that line as `at`; here each clip is matched to the line it names (with
    // markup and readings stripped from both sides) and rendered right after
    // it, so the line is the button's label. A clip naming no visible line
    // keeps the old place, the row under the words. Playback state is one
    // engine for the whole side (`CardAudioProvider`), so the buttons can be
    // anywhere in the face and autoplay still runs the clips in deck order.
    const sideAudio = sideMedia.filter(m => m.kind === 'audio');
    // The answer side still shows the question, so the question's recordings
    // keep their buttons there (as Anki's replay buttons do). The flip does not
    // play them again where the question side already spoke; with
    // `sayQuestion` it says them first. Only a clip that names a line can find
    // it; in a list the question has a place for the others too, under its words.
    const questionAudio = flipped ? media.front.filter(m => m.kind === 'audio' && (m.at || inList)) : [];
    const openingAudio = sayQuestion ? [...questionAudio, ...sideAudio] : sideAudio;
    const replayAudio = sayQuestion ? [] : questionAudio;
    const anchored = new Map<string, CardMediaRef[]>();
    for (const clip of [...sideAudio, ...questionAudio]) {
        const k = clip.at ? bareLine(clip.at) : '';
        if (!k) continue;
        const list = anchored.get(k) ?? [];
        list.push(clip);
        anchored.set(k, list);
    }
    const placed = new Set<CardMediaRef>();
    const clipsFor = (line: string): CardMediaRef[] => {
        const list = anchored.get(bareLine(line)) ?? [];
        for (const c of list) placed.add(c);
        return list;
    };
    // **A line in the language the course teaches can be said.** Where the
    // card carries no recording of a line, a speaker beside it says it with
    // the device's own voice for that language, when the device has one; a
    // recording always wins over the device's voice.
    //
    // **Which lines, and which words, is the card's own call when it has one.**
    // A card the model wrote in a language course carries speech marks
    // (`say`, server/speechMarks.js, checked when the card was written): then
    // exactly the marked lines speak, saying the marked words. A card with
    // none (an Anki import, an older course, a hand-made card) falls back to
    // `spokenLine`, the rules that guess from scripts and labels.
    const langs = useCourseLanguages();
    const voiced = useHasLocalVoice(langs?.learning);
    const marks = parseSpeechMarks(say);
    const markOf = new Map((marks ?? []).map(m => [lineKey(m.at), m]));
    // A question-side line printed again among the answer's lines (see the
    // twins below) is one line in two copies: a mark naming either copy speaks
    // beside whichever is drawn.
    const twinOf = new Map<string, string>();
    if (marks && extraFront) {
        const authoredByBare = new Map(extraFront.split('\n').filter(l => l.trim()).map(l => [bareLine(l), l]));
        for (const l of (extra ?? '').split('\n')) {
            const a = l.trim() ? authoredByBare.get(bareLine(l)) : undefined;
            if (a) { twinOf.set(lineKey(l), a); twinOf.set(lineKey(a), l); }
        }
    }
    const sayFor = (line: string): { text: string; lang?: string } | null => {
        if (!langs) return null;
        if (marks) return markOf.get(lineKey(line)) ?? markOf.get(lineKey(twinOf.get(lineKey(line)) ?? '')) ?? null;
        const said = spokenLine(line, langs);
        return said ? { text: said } : null;
    };
    const speakerFor = (line: string) => {
        if (!langs || !voiced) return null;
        const said = sayFor(line);
        if (!said) return null;
        const lang = said.lang ?? langs.learning;
        // Keyed by what it says: a review screen keeps this face mounted from card
        // to card, and a button reused for another card's line would carry on
        // the last card's speech (and, below, its turn between voices).
        return <SpeakLineButton key={`say:${lang}:${said.text}`} text={said.text} lang={lang} />;
    };
    // One button per line, however many recordings it carries (two voices
    // saying the same words share it, see `LineClipsButton`). Named by the
    // words it says: the recording's own, else the line's mark or rules, else
    // the whole line.
    const lineButton = (line: string): ReactNode => {
        const clips = clipsFor(line);
        const name = clips.find(c => c.say)?.say || sayFor(line)?.text || stripCardMarkup(line).trim();
        if (clips.length) return <LineClipsButton key={`clips:${clips.map(c => c.hash).join(',')}`} items={clips} label={name} />;
        return speakerFor(line);
    };

    // The word's own reading belongs ON the word, not on a loose line under the
    // answer (see `splitWordReading`). Answer side only: on the question side it
    // would hand over half of what is being asked for.
    const { reading, rubyWord, rest } = flipped
        ? splitWordReading(front, extra)
        : { reading: null as string | null, rubyWord: null as string | null, rest: extra ?? '' };

    // The word in use, on the question side.
    //
    // **What the deck's author put there beats anything inferred from the text.**
    // `extraFront` is read straight off the card TEMPLATE at import — one
    // question is `{{Word}}` then `{{Sentence}}`, which is the whole reason Anki
    // shows the sentence on the front. `contextSentence` is the fallback for a
    // card that carries no such statement (hand-made, AI-written, or a template
    // the importer could not read), and it has to GUESS which supporting line
    // was the example by matching the word against it — which is why it lost
    // する, whose sentence uses します and shares no prefix with it.
    //
    // **The question-side line stays with the question on the answer side too.**
    // Anki shows the back as the whole front above a rule, then the answer:
    // "French / Hello — Bonjour". Dropping the line on flip left "Spanish —
    // Adiós" with "Goodbye" three lines further down among the other
    // translations, i.e. the thing being asked for filed under the answer.
    // The deck also prints that same field in the answer's supporting lines,
    // so it is taken OUT of `rest` — matched with markup and readings stripped,
    // and when the deck's answer-side copy is the richer one (a sentence
    // with furigana against the plain one on the front) that copy is the one
    // shown, since this is the side readings belong on.
    const authored = extraFront?.trim() || '';
    let context: string | null = null;
    let restLines = rest;
    if (!flipped) {
        context = authored || contextSentence(front, extra);
    } else if (authored) {
        const keys = new Set(authored.split('\n').map(bareLine).filter(Boolean));
        const kept: string[] = [];
        const twins: string[] = [];
        for (const line of (rest ?? '').split('\n')) {
            (keys.has(bareLine(line)) ? twins : kept).push(line);
        }
        context = twins.length ? twins.join('\n') : authored;
        restLines = kept.join('\n');
    }

    // Everything below is rendered inside the provider, and the anchored
    // clips are consumed as their lines render; what is left over goes to the
    // media region. That has to be computed AFTER the lines, so the region's
    // list is built as a function and read last.
    const frontSound = lineButton(front);
    const contextLines = (context ?? '').split('\n').filter(l => l.trim());
    const contextRows = contextLines.map((line, i) => (
        <p key={i} className={`${review ? 'text-lg sm:text-xl' : 'text-sm'} ${width} ${wrap} leading-relaxed text-slate-600 dark:text-slate-300`}>
            <span><CardText content={line} hideReadings={!flipped} tail={lineButton(line)} /></span>
        </p>
    ));
    const backSound = flipped ? lineButton(back) : null;
    // The opening sequence says each DRAWN line once. Clips naming a line that
    // is not on this side sit in the row under the card, a button each, and
    // each is played.
    const drawn = new Set([front, ...contextLines, ...(flipped ? [back, ...(restLines ?? '').split('\n')] : [])].map(bareLine).filter(Boolean));
    const lineOf = (c: CardMediaRef) => {
        const k = c.at ? bareLine(c.at) : '';
        return drawn.has(k) ? k : '';
    };

    return (
        <CardAudioProvider items={openingAudio} replay={replayAudio} autoPlay={autoPlay} lineOf={lineOf}>
        <div lang={lang} className={`flex w-full min-w-0 flex-col ${inList ? 'items-start gap-1.5 text-start' : `items-center text-center ${review ? 'gap-4' : 'gap-3'}`}`}>
            {/* The question — on the front as the prompt, on the back as the
                thing the answer belongs to. On the back, Read aloud skips it
                and reads only the answer (as Anki and Quizlet do): the learner
                heard the question a moment ago. `contents` keeps the gap. */}
            <div data-read-skip={flipped || undefined} className="contents">
            {(!inList || photoPrompt || front.trim()) && <p dir={contentDirection(front)} className={`${question} ${width} ${wrap} ${reading || rubyWord ? 'leading-[2.1]' : ''}`}>
                <span>
                    {photoPrompt
                        // A photo card has no words on its front: the question is
                        // the app's, so it is in the interface's language.
                        ? <span lang={i18n.language}>{t("Which one is this?")}</span>
                        : rubyWord
                        // The deck's per-kanji form of the word, rendered through the
                        // ordinary parser so each reading lands on its own character.
                        ? <CardText content={rubyWord} tail={frontSound} />
                        : reading && !hasRichCardText(front)
                            ? <CardText content={front} reading={reading} tail={frontSound} />
                            : <CardText content={front} tail={frontSound} />}
                </span>
            </p>}

            {contextRows}
            </div>
            {/* The question's own picture, above the answer to it: named by it, no
                longer the thing to guess. A clip with a line drawn further down is
                that line's, which claims it only after this has rendered. */}
            {inList && <MediaRegion media={media.front.filter(m => !lineOf(m)).map(m => (m.prompt ? { ...m, prompt: false } : m))} placed={placed} size={size} fit title={photoTitle} />}
            {/* A picture on both sides is the question's: it stays where it was, and the answer comes in under it. */}
            {stays.length > 0 && <MediaRegion media={stays} placed={placed} size={size} fit={false} title={photoTitle} />}

            {flipped && (
                <>
                    {/* Each side in the direction most of its words are in
                        (`contentDirection`): a Persian card that opens with a Latin
                        term stays right to left. */}
                    <p ref={answerLine} dir={contentDirection(back)} className={`${answer} ${width} ${wrap}`}>
                        <span><CardText content={back} tail={backSound} /></span>
                    </p>
                    {/* The line divides the answer from the notes under it: no notes, no line. */}
                    {(restLines ?? '').trim() && !inList && <hr className="w-16 border-t border-slate-300 dark:border-slate-600" />}
                    <CardExtra text={restLines} size={size} className={inList ? '' : 'max-w-lg text-center'} soundFor={lineButton} />
                </>
            )}

            {/* The media region is NOT a click sink. Stopping every click and
                keypress that reaches it would keep a pressed clip from also
                flipping the card, but it would swallow taps on the empty
                space around the media too. Only the play/stop BUTTONS are interactive,
                so only they stop propagation (see CardMedia); an image is inert
                and clicking it should flip like any other part of the card. */}
            <MediaRegion media={sideMedia.filter(m => !onBoth.includes(m))} placed={placed} size={size} fit={inList} title={photoTitle} />
            {/* Who spoke a person's recording: under the answer, as a photo's credit is. */}
            {flipped && !inList && [...media.front, ...media.back].filter((c, i, all) => c.kind === 'audio' && c.credit && all.findIndex(o => o.hash === c.hash) === i).map(c => (
                <div key={`by:${c.hash}`} data-read-skip className="w-fit max-w-full text-caption text-muted" dir="auto">
                    <PhotoCredit photo={c.credit!} recording />
                </div>
            ))}
            {/* A clip a computer made says so, in the same place. */}
            {flipped && !inList && [...media.front, ...media.back].some(c => c.kind === 'audio' && isVoiceClip(c)) && (
                <p data-read-skip lang={i18n.language} dir={i18n.dir()} className="text-caption text-muted">{t("Read by a computer voice")}</p>
            )}
        </div>
        </CardAudioProvider>
    );
}

/**
 * The pictures, plus whichever clips found no line to sit beside. Its own
 * component so `placed` is read AFTER the lines above have rendered and
 * claimed their clips — a sibling expression in the same JSX would evaluate
 * before them.
 */
function MediaRegion({ media, placed, size, fit, title }: { media: CardMediaRef[]; placed: Set<CardMediaRef>; size: 'feed' | 'review'; fit: boolean; title?: string }) {
    const rest = media.filter(m => m.kind !== 'audio' || !placed.has(m));
    if (!rest.length) return null;
    return (
        <div className={fit ? 'w-fit max-w-full py-1' : 'flex w-full min-w-0 justify-center'}>
            <CardMedia media={rest} size={size} title={title} />
        </div>
    );
}
