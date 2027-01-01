import { useCallback, useEffect, useRef, useState } from 'react';
import ReadAloudButton from '../ui/ReadAloudButton';
import ReadingLine from '../ui/ReadingLine';
import { explainRegion } from '../../utils/lessonSelection';
import { ExplainBack, PreQuestions } from './LessonPrompts';
import LessonRating from './LessonRating';
import { useStreamHeading } from './streamCourse';
import { useStore } from '../../store';
import { api, newAttemptId } from '../../api';
import Markdown from '../Markdown';
import { TopicPhotoFigure, TopicPhotoGrid } from '../TopicPhoto';
import { photoSegments } from '../../utils/photoMarkers';
import { pieceCitations } from '../../utils/citeMarks';
import { FlashcardDrillLauncher } from '../drills/DrillLauncher';
import { Explain } from '../ui/Disclosure';
import { Button } from '../ui/Button';
import ReportItem, { FLAG_FLOAT, FLAG_FLOAT_SM, ReportScope, reportedLine } from '../ui/ReportItem';
import { feedRowRef } from '../../utils/itemReports';
import { flashElement } from '../../utils/flash';
import { scrollIntoViewWithin } from '../../utils/scrollWithin';
import { useReportOn, useSetAside } from '../../utils/itemReportStore';
import { useKeptFeedAnswer } from '../../utils/keptAnswers';
import { KeptNote } from '../AnswerNotes';
import { FeedLessonCard, FeedReadPart } from '../../types';
import { uiLocale } from '../../utils/locale';
import { ArrowDown, ArrowLeft, CheckCircle2, Info, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface Props {
    card: FeedLessonCard;
    done: boolean;
    onDone: (key: string) => void;
    /** False in a "continued" chapter: the parts before this one are further
     *  up the same stream, so offering them again would be a second copy. */
    offerEarlier?: boolean;
}

/**
 * The parts of this topic read on an earlier visit, behind one line above the
 * part that picks it up again.
 *
 * The stream serves what is unread, so a topic left on part 2 came back as
 * "Part 3 of 3" — a part that says "the wavefront picture from Part 1 still
 * holds" with no way on the screen to see Part 1. The text is fetched when the
 * line is opened, never with the feed: most readers never need it.
 */
function EarlierParts({ card }: { card: FeedLessonCard }) {
    const { t } = useTranslation();
    const PartHeading = useStreamHeading(4);
    const known = card.readBefore ?? [];
    const [parts, setParts] = useState<FeedReadPart[] | null>(null);
    const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
    if (known.length === 0) return null;

    const from = known[0].partIndex;
    const to = known[known.length - 1].partIndex;
    const lastRead = known[known.length - 1].readAt;
    const date = lastRead
        ? new Intl.DateTimeFormat(uiLocale(), { day: 'numeric', month: 'short' }).format(new Date(lastRead))
        : null;
    const titles = known
        .filter(p => p.partTitle)
        .map(p => `${p.partIndex}. ${p.partTitle}`)
        .join(' · ');

    const load = async () => {
        setState('loading');
        try {
            const res = await api.getReadLessonParts(card.nodeId, card.partIndex);
            setParts(res.parts);
            setState('idle');
        } catch {
            setState('error');
        }
    };

    return (
        <Explain
            className="mb-3"
            onToggle={e => { if (e.currentTarget.open && !parts && state !== 'loading') void load(); }}
            summary={
                <>
                    {/* The line says what pressing it does NOW: open, "show
                        again" above parts already on the screen reads as a
                        second copy waiting somewhere. */}
                    <span className="[details[open]>summary_&]:hidden">
                        {from === to
                            ? t("Show part {{n}} again", { n: from })
                            : t("Show parts {{from}}–{{to}} again", { from, to })}
                    </span>
                    <span className="hidden [details[open]>summary_&]:inline">
                        {from === to
                            ? t("Hide part {{n}}", { n: from })
                            : t("Hide parts {{from}}–{{to}}", { from, to })}
                    </span>
                    {/* A space, not a margin: when the date wraps under the
                        line on a phone, a margin indents it. */}
                    {date && ' '}
                    {date && (
                        <span className="inline-block whitespace-nowrap font-normal text-slate-500 dark:text-slate-400">
                            {t("read {{date}}", { date })}
                        </span>
                    )}
                    {/* What those parts WERE, while closed: a line that only
                        counted the parts would leave Part 3 met "cold". The
                        titles are already in the payload; no model, no fetch. */}
                    {titles && (
                        <span className="block [details[open]>summary_&]:hidden font-normal text-slate-500 dark:text-slate-400 line-clamp-2">
                            {titles}
                        </span>
                    )}
                </>
            }
        >
            {state === 'loading' && (
                <p className="flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    {t("Loading…")}
                </p>
            )}
            {state === 'error' && (
                <div className="flex flex-wrap items-center gap-3">
                    <p>{t("These parts could not be loaded.")}</p>
                    <Button size="sm" onClick={() => void load()}>{t("Try again")}</Button>
                </div>
            )}
            {parts && parts.length === 0 && (
                <p>{t("These parts are no longer kept.")}</p>
            )}
            {parts?.map(p => {
                const { heading, body } = splitLessonHeading(p.markdown ?? '', p.partTitle);
                return (
                    <section key={p.partIndex} data-explainable="" className="py-3 first:pt-1 border-t border-slate-200 dark:border-slate-700 first:border-t-0">
                        <p className="text-2xs font-semibold text-accent-fg">
                            {t("Part {{n}} of {{total}}", { n: p.partIndex, total: p.partCount ?? card.partCount })}
                        </p>
                        {heading && (
                            <PartHeading className="text-base sm:text-lg font-semibold text-slate-900 dark:text-white leading-snug mb-2">
                                {heading}
                            </PartHeading>
                        )}
                        <Markdown
                            content={body}
                            nodeId={card.nodeId}
                            className="text-[0.9375rem] sm:text-base leading-7 text-slate-700 dark:text-slate-200"
                            autoBuild={false}
                            surface="feed-lesson-read"
                            citations={pieceCitations(p.citations, headingOf(p.markdown ?? '', body), body)}
                        />
                    </section>
                );
            })}
        </Explain>
    );
}

// Letters, their marks and digits of ANY script: an ASCII-only class reduced
// every Cyrillic or Greek title to '', so two different titles compared equal.
// Marks stay because Devanagari, Thai and Arabic words can differ only in them.
const norm = (s: string) => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
/** Two titles that say the same words; one with no words at all restates nothing. */
const sameTitle = (a: string, b: string) => a === b || (norm(a) !== '' && norm(a) === norm(b));

/** What `splitLessonHeading` took off the top: a sentence said there and in the body is counted twice. */
const headingOf = (markdown: string, body: string) => markdown.slice(0, markdown.length - body.length);

/**
 * Split the lesson's own leading heading off its body.
 *
 * The generator emits the part title as an H1/H2 at the top of the markdown AND
 * reports it as `partTitle`, so the old card printed it twice ("Part 3 of 4 ·
 * Frequency and Period Explained" directly above a "Frequency and Period
 * Explained" heading). One heading per part: the leading heading is dropped when
 * it restates `partTitle`, and promoted to the section heading when there is no
 * `partTitle` to begin with. A heading that says something *different* is real
 * content and stays in the body.
 */
export function splitLessonHeading(markdown: string, partTitle: string | null): {
    heading: string | null;
    body: string;
} {
    const match = markdown.match(/^\s*#{1,3}[ \t]+(.+?)[ \t]*(?:\n|$)/);
    const leading = match?.[1]?.trim();
    if (!leading) return { heading: partTitle, body: markdown };
    if (!partTitle) return { heading: leading, body: markdown.slice(match![0].length) };
    if (sameTitle(leading, partTitle)) return { heading: partTitle, body: markdown.slice(match![0].length) };
    return { heading: partTitle, body: markdown };
}

/**
 * A lesson part inside a chapter: generated teaching markdown (visual fences +
 * KaTeX render through the shared Markdown pipeline) or, degraded, the node's
 * own notes. The topic and project live in the chapter header above — this only
 * says which part it is.
 */
export default function LessonCard({ card, done, onDone, offerEarlier = true }: Props) {
    const { t } = useTranslation();
    const Heading = useStreamHeading(3);
    const consumeFeedCard = useStore(s => s.consumeFeedCard);
    const repairFeedVisual = useStore(s => s.repairFeedVisual);

    const { heading, body } = splitLessonHeading(card.markdown, card.partTitle);
    const placed = new Map((card.photos ?? []).map(p => [p.uuid, p]));
    // Assembled in code, so each must be a real key: a hardcoded "PART 1 OF 3"
    // would sit above translated chrome, and no coverage report could see it.
    const label = card.partCount > 1
        ? t("Part {{n}} of {{total}}", { n: card.partIndex, total: card.partCount })
        : card.degraded ? t("Topic overview") : null;
    const newVersion = card.newVersion ? t("New version") : null;

    // A save that fails opens the card again (the store takes `done` back), so
    // this same button is the retry, with the same attempt id. The stream moves
    // on only once the save has landed or waits, as a question card's does:
    // advancing first scrolled the reader past a lesson that then reopened out
    // of sight. With no reply for a while, or the computer gone, it waits on
    // this device and is sent by itself later (`offline/answerSender.ts`): the
    // part is read, and says where that is kept.
    const kept = useKeptFeedAnswer(card.key);
    const [attemptId] = useState(() => kept?.id ?? newAttemptId());
    const [weakExplain, setWeakExplain] = useState(false);
    const handleContinue = async () => {
        if (read) return;
        const saved = await consumeFeedCard(card.key, {
            kind: 'lesson',
            feedItemId: card.feedItemId,
            nodeId: card.nodeId,
            result: { read: true },
            attemptId,
        });
        if (saved) onDone(card.key);
    };

    // A lesson written for the feed is a row and can be reported; a topic's
    // own Overview served as a reading card (no row) is the learner's to edit.
    const reportRef = feedRowRef(card.feedItemId);
    // Reported, it stays on screen with its Undo, but it is not "Read": the
    // report took it out of what the learner has read.
    const reported = useReportOn(reportRef);
    // Reported before it was read, it is marked done so the stream moves on;
    // an Undo anywhere gives it back unread, as the server does (`useSetAside`).
    const unmarkFeedCardDone = useStore(s => s.unmarkFeedCardDone);
    const release = useCallback(() => unmarkFeedCardDone(card.key), [unmarkFeedCardDone, card.key]);
    const { aside, setAside } = useSetAside(reportRef, card.key, !!reported, release);
    const read = done && !aside;
    const bodyRef = useRef<HTMLDivElement>(null);
    // The Overview has no row to report: nothing in the corner. A model that
    // wrote it is named once, on the course page; the article keeps the
    // machine-readable mark.
    const flag = !reportRef ? null : (
        <span className="inline-flex items-center gap-1">
            <ReadAloudButton target={bodyRef} />
            <ReportItem
                itemRef={reportRef}
                surface="lesson"
                inStream
                // Taken off the feed: the stream moves on past it.
                onReported={() => { if (!done) setAside(); onDone(card.key); }}
            />
        </span>
    );

    // Questions asked before the part: the part's text waits behind them until
    // they are answered or skipped, so the guess comes first.
    // Held on the card in the store, not in local state: settled once, a
    // remount (away and back) must not ask the round again.
    const settlePreQuestions = useStore(s => s.settlePreQuestions);
    // A kept part of a finished topic is read again, never asked about first.
    const asking = !done && !card.saved && (card.preQuestions?.length ?? 0) > 0;
    const studyNode = useStore(s => s.studyNode);
    // A new version stands as read since the old one was; that day was the old text's.
    const readOn = card.saved && card.readAt && !card.newVersion
        ? new Intl.DateTimeFormat(uiLocale(), { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(card.readAt))
        : null;
    const articleRef = useRef<HTMLElement>(null);
    // A new version took the old one's place, maybe above or below what is
    // being read: the ring waits until the part is well in view, and nothing
    // scrolls to it.
    useEffect(() => {
        const part = card.newVersion ? articleRef.current?.closest<HTMLElement>('.chapter-section') : null;
        if (!part) return;
        const seen = new IntersectionObserver((entries) => {
            if (!entries.some(e => e.isIntersecting)) return;
            seen.disconnect();
            flashElement(part);
        }, { rootMargin: '-25% 0px' });
        seen.observe(part);
        return () => seen.disconnect();
    }, [card.newVersion]);
    // To the top of this part inside whatever scrolls it (the page on a phone).
    const toTop = () => {
        const el = articleRef.current;
        if (!el) return;
        if (!scrollIntoViewWithin(el, { boundary: document.body, block: 'start', padding: 16 })) {
            window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + window.scrollY - 16) });
        }
    };
    const reread = () => {
        toTop();
        articleRef.current?.focus({ preventScroll: true });
    };
    // The pressed button is gone once the part renders: move focus and view to
    // the part's top, or a phone is left mid-way down where the questions were.
    const finishAsking = () => {
        settlePreQuestions(card.key);
        requestAnimationFrame(reread);
    };

    // Asked at the end of a part's own card, read or not (the earlier parts
    // folded above a card have none); never of a part the learner reported,
    // which is out of the lesson.
    const rate = card.lessonId != null && !reported
        ? <LessonRating lessonId={card.lessonId} rating={card.rating ?? null} />
        : null;

    return (
        // One item: the line under a weak explain-back verdict opens this
        // part's own flag.
        <ReportScope>
        {/* Select a piece of the text, press Explain (or, with no model, make
            a card of a term): the one host in the layout serves this region.
            Nothing happens on the selection alone. */}
        <article ref={articleRef} tabIndex={-1} className="outline-none" data-ai-written={!reportRef && card.writtenBy ? (card.writtenBy.model ?? '') : undefined} {...explainRegion(card.nodeId, card.nodeTitle, 'lesson')}>
            {/* Where this topic picks up from, on its first part: the lesson
                before it opens on its own page. */}
            {card.previousTopic && (
                <Button
                    size="sm"
                    wrap
                    icon={<ArrowLeft className="w-4 h-4" aria-hidden="true" />}
                    onClick={() => studyNode(card.projectId, card.previousTopic!.nodeId)}
                    className="mb-3 max-w-full"
                >
                    {t("Previous topic: {{title}}", { title: card.previousTopic.title })}
                </Button>
            )}
            {offerEarlier && <EarlierParts card={card} />}
            {(label || newVersion || heading) && (
                // The flag floats in the corner: as a column, read aloud and
                // the flag narrowed every line of a long heading.
                <div className="mb-3 flow-root">
                    {/* Over a label, the flag takes the label's line alone, so the
                        heading below keeps the full width. */}
                    {flag && <div className={label || newVersion ? FLAG_FLOAT_SM : FLAG_FLOAT}>{flag}</div>}
                    <div>
                        {/* Body-adjacent size, not small print: at text-2xs a
                            learner read "Part 1 of 2" past and took the end of
                            part 1 for the end of the lesson. */}
                        {(label || newVersion) && (
                            <p className="text-sm font-semibold text-accent-fg">{[label, newVersion].filter(Boolean).join(' · ')}</p>
                        )}
                        {heading && (
                            <Heading className="text-lg sm:text-xl font-semibold text-slate-900 dark:text-white leading-snug">
                                {heading}
                            </Heading>
                        )}
                    </div>
                </div>
            )}

            {asking ? (
                <PreQuestions card={card} onDone={finishAsking} />
            ) : (<>
            {/* With no heading row the flag floats in the text's top-right
                corner, so it does not take a line of its own. */}
            <div className="flow-root">
            {!(label || newVersion || heading) && flag && <div className={FLAG_FLOAT}>{flag}</div>}
            {/* Said before the lesson, not after it: a learner who has already
                copied a step down does not re-read it for a footnote. */}
            {card.checkFault && (
                // Inline, not a flex row: a flex box beside the floated flag
                // would be narrowed for its whole height.
                <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">
                    <Info className="me-2 inline-block w-4 h-4 align-[-3px] text-slate-400 dark:text-slate-500" aria-hidden="true" />
                    {card.checkFault === 'math'
                        ? t("A second check could not confirm every calculation in this part. Work the steps through yourself.")
                        : card.checkFault === 'fact'
                            ? t("A second check could not confirm every statement in this part. Check anything you rely on against another source.")
                            : t("A second check found the text disagreeing with its diagram here. Where they differ, go by the diagram.")}
                </p>
            )}

            <ReadingLine>
            <div ref={bodyRef} data-explainable="" className="[--bleed:var(--card-pad)]">
            {/* A topic learned by sight: the text is cut where it places a
                photo, and the photo is drawn there from the card's own list
                (a marker naming a photo the card does not carry draws nothing). */}
            {photoSegments(body).map((seg, i, all) => 'photo' in seg ? (
                placed.get(seg.photo) && (
                    <div key={`p${i}`} className="my-5">
                        <TopicPhotoFigure photo={placed.get(seg.photo)!} />
                    </div>
                )
            ) : (
                <Markdown
                    key={`t${i}`}
                    content={seg.text}
                    nodeId={card.nodeId}
                    className="text-[0.9375rem] sm:text-base leading-7 text-slate-700 dark:text-slate-200"
                    autoRepair={card.source === 'generated' && !done}
                    // Widgets in the feed are pre-compiled by feedGen, so a cached
                    // build renders instantly. Never start one on view: that would
                    // block the learner mid-scroll on an LLM call. A spec that
                    // missed its pre-build shows a "Build widget" button instead.
                    autoBuild={false}
                    surface="feed-lesson"
                    citations={pieceCitations(card.citations, [headingOf(card.markdown, body), ...all.slice(0, i).map(s => ('text' in s ? s.text : ''))].join('\n'), seg.text)}
                    onRepaired={(original, repaired) => repairFeedVisual(card.key, original, repaired)}
                />
            ))}
            {card.photoStrip && card.photoStrip.length > 0 && (
                <TopicPhotoGrid photos={card.photoStrip} className="mt-5" />
            )}
            </div>
            </ReadingLine>
            </div>

            {/* Degradation path: with no AI-authored drill in the markdown, offer a
                practice drill synthesised from the node's own flashcards (renders
                nothing if there are too few). Once per topic, on the last part. */}
            {card.degraded && card.partIndex >= card.partCount && (
                <FlashcardDrillLauncher nodeId={card.nodeId} nodeTitle={card.nodeTitle} />
            )}

            {card.explainBack && !card.saved && card.feedItemId != null && !reported && (
                <ExplainBack feedItemId={card.feedItemId} onVerdict={v => setWeakExplain(v === 'weak' || v === 'asking')} />
            )}

            {rate && (read || card.saved) && <div className="mt-5 [container-type:inline-size]">{rate}</div>}
            {reported ? (
                <p className="mt-4 text-sm text-slate-600 dark:text-slate-400">{reportedLine(t, reported)}</p>
            ) : card.saved ? (
                // Read again, nothing to press: the topic is finished.
                readOn && (
                    <p className="mt-4 flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-400">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        {t("Read on {{date}}", { date: readOn })}
                    </p>
                )
            ) : read && kept ? (
                <KeptNote className="mt-4" />
            ) : read ? (
                <p className="mt-4 flex items-center gap-1.5 text-sm font-medium text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    {/* A part that is not the last says a part is still to
                        come: the same bare "Read" under part 1 of 2 read as
                        the whole lesson done. */}
                    {card.partIndex < card.partCount
                        ? t("Part {{n}} of {{total}} read. Part {{next}} is next.", { n: card.partIndex, total: card.partCount, next: card.partIndex + 1 })
                        : t("Read")}
                </p>
            ) : (
                // One line on a wide card; a narrow one stacks them, each its
                // full width, so every edge is shared.
                <div className="mt-5 [container-type:inline-size]">
                    <div className="flex flex-col gap-3 [@container_(min-width:30rem)]:flex-row [@container_(min-width:30rem)]:items-start [@container_(min-width:30rem)]:justify-end">
                        {/* From the top: the line a thumb-down adds moves no button. */}
                        {rate && <div className="min-w-0 [@container_(min-width:30rem)]:me-auto">{rate}</div>}
                        {/* Under "Not there yet" a primary "Got it" read as the
                            right answer to a wrong one: the way on stays, quietly,
                            and says what it is. Two buttons rather than a variant
                            prop, so each state's group is read whole by the
                            button-group check. */}
                        {weakExplain ? (
                            <Button onClick={handleContinue} trailing={<ArrowDown className="w-4 h-4" aria-hidden="true" />}>
                                {t("Continue anyway")}
                            </Button>
                        ) : (
                            <Button variant="primary" onClick={handleContinue} trailing={<ArrowDown className="w-4 h-4" aria-hidden="true" />}>
                                {t("Got it, continue")}
                            </Button>
                        )}
                    </div>
                </div>
            )}
            </>)}
        </article>
        </ReportScope>
    );
}
