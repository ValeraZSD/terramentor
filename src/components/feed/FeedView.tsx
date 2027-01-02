import { CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore, scopeKey, setFeedReaderFront } from '../../store';
import type { FeedCard, LessonWrite } from '../../types';
import { courseBlocks, groupCards, groupLead, type ChapterCard, type FeedGroup, type StandaloneCard } from './courseBlocks';
import CourseBlock from './CourseBlock';
import FeedHeader from './FeedHeader';
import ChapterGroup, { ChapterSection, lessonParts } from './ChapterGroup';
import { CheckpointCard, FlashcardFeedCard, LessonCard, MockSittingScreen, PracticeCard, QuestionCard } from './feedCards';
import BuildingFeed from './BuildingFeed';
import RevisitCard from './RevisitCard';
import ExternalSearchButton from '../ExternalSearchButton';
import NoticeCard from './NoticeCard';
import { useTopicCardsRun, type TopicCardsRun } from './topicCardsRun';
import LookBackCard from './LookBackCard';
import StreamRoundHeader from './StreamRoundHeader';
import LessonsEnd from './LessonsEnd';
import { STREAM_SCROLL_MARGIN as CARD_SCROLL_MARGIN, StandaloneHeading, StreamCourse, StreamTopic } from './streamCourse';
import OnboardingCard from './OnboardingCard';
import { stepTargets } from './onboardingSteps';
import LibraryNoticeCard from './LibraryNoticeCard';
import AiSetupCard from './AiSetupCard';
import AboutYouCard from './AboutYouCard';
import AccountCard from './AccountCard';
import ArrivingCourses from './ArrivingCourses';
import BreakCard from '../breaks/BreakCards';
import type { useBreaks } from '../breaks/useBreaks';
import StartHereCard from './StartHereCard';
import { isRunLive, useCreationRuns } from '../creation/creationRuns';
import { LessonBeingWritten, LessonWriteFailed } from './LessonPending';
import { READER_AT_END, feedGenSignal, lessonPending, streamWait } from '../../utils/feedPlacement';
import { ArrowLeft, Dumbbell, FolderOpen, History, Layers, Loader2, ListTree, MonitorOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { k } from '../../i18n/key';
import ActionLine from '../ui/ActionLine';
import { Button } from '../ui/Button';
import { findNode, getNodePath } from '../../utils/tree';
import { feedCardActivity, type StudyActivity } from '../../utils/studyTime';
import { useStudyClock } from '../../hooks/useStudyClock';
import { useServerDown } from '../../hooks/useServerDown';
import { useOnCopy } from '../../offline/cardsAsked';
import { useFilesHere } from '../../offline/media';
import { ContentLang } from '../../utils/contentLang';
import { motionReduced } from '../../utils/accessibility';
import { scrollIntoViewWithin, scrollPageTo } from '../../utils/scrollWithin';
import { flashElement } from '../../utils/flash';
import { useItemReports } from '../../utils/itemReportStore';
import { feedRowRef, questionRef } from '../../utils/itemReports';
import OwnLine from '../ui/OwnLine';
import { LoadFailedPage } from '../LoadFailed';
import { percent } from '../../utils/percent';

/**
 * The home page: a vertical learning feed, read like a book.
 *
 * Consecutive cards for the same topic (lesson parts, their questions, the
 * closing checkpoint) are grouped into one CHAPTER — a single container with
 * one running header — instead of a stack of look-alike cards that each repeat
 * the project and topic name. Cards from elsewhere (a due flashcard, a recall
 * from a decaying topic, a notice) stay standalone: they ARE interruptions, and
 * looking like one is the point.
 *
 * Answering/rating marks an item done in place (items never unmount or reorder
 * — no scroll jumps) and auto-scrolls the next one into view. Paging is
 * exclude-key based: the sentinel near the end fetches the next batch.
 */

/**
 * The end of the home feed, once: a notice in the stream may have said either.
 * A device that holds only some of the courses sends no numbers of the day, and
 * does not say that there is nothing left (engine/across.js).
 */
const HOME_ENDS = [
    k("That's everything for now — come back later or open a course to go deeper."),
    k("That's everything for now from the courses on this device. Your other courses are on your computer."),
];
/** The notices of a day off and of cards that wait for the computer end the stream in their own words. */
const ENDED = [...HOME_ENDS, 'Nothing is planned and your reviews wait.', 'Cards that ask with a picture or a sound wait for your computer.'];

/**
 * ONE STREAM, FOUR SCOPES — the same component draws all of them, because
 * they are the same stream with a different WHERE clause (`composeFeed`,
 * server/feed.js). No argument is the home feed over the whole library;
 * `studyProjectId` is one course, taught by the same urgency rules;
 * `studyNodeId` is one topic or section with the schedule ignored; with
 * `practising`, saved questions from the course's weakest topics under it.
 *
 * What differs is chrome: a scoped stream trades today's activity strip for a
 * header naming what is being studied and the way back, drops the first-run
 * cards, and ends by saying what was finished instead of "come back later".
 */
export default function FeedView(props: {
    studyNodeId?: number | null;
    studyProjectId?: number | null;
    practising?: boolean;
    /** The learner's days off and the plan for coming back, for Today. */
    breaks: ReturnType<typeof useBreaks>;
}) {
    const topicCards = useStore(s => s.feedTopicCards);
    const { offer, run } = useTopicCardsRun(props.studyNodeId != null || props.studyProjectId != null ? topicCards : null);
    return <><FeedPage {...props} cardsRun={offer} />{run}</>;
}

function FeedPage({ studyNodeId = null, studyProjectId = null, practising = false, breaks, cardsRun }: {
    studyNodeId?: number | null;
    studyProjectId?: number | null;
    practising?: boolean;
    breaks: ReturnType<typeof useBreaks>;
    cardsRun: TopicCardsRun | null;
}) {
    const { t: tr } = useTranslation();
    const studying = !practising && studyNodeId != null;
    const courseStudying = !practising && !studying && studyProjectId != null;
    const scoped = studying || courseStudying || practising;
    const openProject = useStore(s => s.openProject);
    const feedScope = useStore(s => s.feedScope);
    const tree = useStore(s => s.tree);
    const currentProjectId = useStore(s => s.currentProjectId);
    const projects = useStore(s => s.projects);
    // The course being written, if any: a run this window started or reattached
    // to, else a project the server still marks as generating. '' = a course
    // with no name yet (a run from a link or file names itself later).
    const writingCourse = useCreationRuns(s => {
        const live = s.order.map(k => s.runs[k]).find(r => isRunLive(r));
        return live ? live.name.trim() : null;
    }) ?? projects.find(p => p.ai_generating === 1)?.name ?? null;
    const studyNode = studying ? findNode(tree, studyNodeId) : null;
    const studyPath = studying ? getNodePath(tree, studyNodeId).slice(0, -1) : [];
    const studyProject = scoped ? projects.find(p => p.id === currentProjectId) ?? null : null;
    // A stream loaded for another scope (the home feed, another topic, another
    // course) must not be drawn under this header while the right one is on
    // its way. Compared by KEY — a fresh scope object is a different object.
    const wantScope = practising ? `practice:${studyProjectId}:${studyNodeId ?? 0}` : studying
        ? `node:${studyNodeId}`
        : courseStudying ? `project:${studyProjectId}` : '';
    const scopeMatches = scopeKey(feedScope) === wantScope;
    const feedCards = useStore(s => s.feedCards);
    const firstCourseWriting = writingCourse != null && feedCards.every(c => c.kind === 'notice');
    // "Create your first course" only to a library with no course at all: one
    // whose courses are all finished or archived has an empty Today too.
    // Before the list arrives an empty `projects` says nothing, so neither
    // message shows until it does.
    const projectsLoaded = useStore(s => s.projectsLoaded);
    const startHere = writingCourse != null || (projectsLoaded && projects.length === 0);
    const noActiveCourse = !startHere && projectsLoaded;
    const feedHeader = useStore(s => s.feedHeader);
    const feedLoading = useStore(s => s.feedLoading);
    const feedLoadError = useStore(s => s.feedLoadError);
    const feedExhausted = useStore(s => s.feedExhausted);
    const feedDone = useStore(s => s.feedDone);
    // A part reported before it was read is done but not read (LessonCard).
    const reportsByRef = useItemReports(s => s.byRef);
    const isReported = useCallback((card: FeedCard) => {
        const ref = card.kind === 'lesson' ? feedRowRef(card.feedItemId) : null;
        return ref != null && reportsByRef[ref] != null;
    }, [reportsByRef]);
    // A lesson opening on its questions is where the stream stops until they
    // are answered or skipped: the cards after it ask those same questions
    // again, after the part, and shown under the round they would be asked
    // twice on one screen. Paging waits too (no sentinel below).
    // While an end card draws a filled button of its own, the way onward under it is outlined.
    const endCardOpen = useStore(s => s.feedCards.some(c => c.kind === 'checkpoint' && s.endCardFilled[c.key]));
    const roundAt = feedCards.findIndex(c => c.kind === 'lesson' && !!c.preQuestions?.length && !feedDone[c.key]);
    const roundOpen = roundAt >= 0;
    const feedTransfers = useStore(s => s.feedTransfers);
    const feedPlacements = useStore(s => s.feedPlacements);
    const loadFeed = useStore(s => s.loadFeed);
    const extendFeed = useStore(s => s.extendFeed);
    const pullFeedUpdates = useStore(s => s.pullFeedUpdates);
    // The feed sends no "nothing to study" notice while a course is written, so
    // an empty Today must ask again once the writing ends, or it would keep
    // showing the card's empty state beside a course that now exists.
    const wasWriting = useRef(writingCourse != null);
    useEffect(() => {
        const now = writingCourse != null;
        if (wasWriting.current && !now && !scoped) void pullFeedUpdates({ force: true });
        wasWriting.current = now;
    }, [writingCourse, scoped, pullFeedUpdates]);
    const retryLessonWrite = useStore(s => s.retryLessonWrite);
    const retryStreamLessonWrite = useStore(s => s.retryStreamLessonWrite);
    const setView = useStore(s => s.setView);
    const openProjectNode = useStore(s => s.openProjectNode);
    const setFeedFocusItem = useStore(s => s.setFeedFocusItem);
    const setWorkspaceView = useStore(s => s.setWorkspaceView);
    const studyProjectFeed = useStore(s => s.studyProject);
    const weakest = useStore(s => s.feedWeakest);
    const practiseMore = useStore(s => s.practiseMore);
    const feedAnswers = useStore(s => s.feedAnswers);
    // What the learner answered on this page of practice; a question reported or not marked counts neither way.
    const asked = practising ? feedCards.filter(c => c.kind === 'question'
        && reportsByRef[feedRowRef(c.feedItemId) ?? questionRef(c.question) ?? ''] == null) : [];
    const marked = asked.filter(c => feedDone[c.key] && feedAnswers[c.key] && !feedAnswers[c.key].unsure);
    const roundOver = asked.every(c => feedDone[c.key]);
    const score = roundOver && marked.length > 0 ? tr("{{score}} of {{total}} right", { score: marked.filter(c => feedAnswers[c.key].correct).length, total: marked.length }) : null;

    // The background lesson generator's state, if it is working right now.
    // Selected as PRIMITIVES on purpose: the task list is replaced ~4×/s while
    // any generation streams, so a selector returning the task object would
    // re-render the whole feed at that rate. `genSignal` changes only when the
    // generator moves to another item — which is exactly when a new card exists.
    const generating = useStore(s => s.aiTasks.some(t => t.kind === 'feed' && t.status === 'running'));
    const generatingPct = useStore(s => s.aiTasks.find(t => t.kind === 'feed' && t.status === 'running')?.progress.percent ?? null);
    const genSignal = useStore(s => feedGenSignal(s.aiTasks));
    const lessonWrite = useStore(s => s.feedLessonWrite);
    const lessonWrites = useStore(s => s.feedLessonWrites);

    const cardRefs = useRef(new Map<string, HTMLElement>());
    const sentinelRef = useRef<HTMLDivElement | null>(null);

    const setCardRef = useCallback((key: string) => (el: HTMLElement | null) => {
        if (el) cardRefs.current.set(key, el);
        else cardRefs.current.delete(key);
    }, []);

    // A card the stream scrolls to stops this far down: the height of the
    // feed's strip, which scrolls away with the page (only a course block's
    // header pins: CourseBlock). Its height changes with the viewport (the
    // chip row wraps on a phone), so measure it and publish it as --feed-top
    // rather than guessing an offset that fits one breakpoint only.
    const headerWrapRef = useRef<HTMLDivElement | null>(null);
    const [headerHeight, setHeaderHeight] = useState(0);
    const resting = !scoped && !!breaks.data?.current;
    useEffect(() => {
        const el = headerWrapRef.current;
        if (!el) return;
        const observer = new ResizeObserver(() => setHeaderHeight(el.offsetHeight));
        observer.observe(el);
        setHeaderHeight(el.offsetHeight);
        return () => observer.disconnect();
    }, [feedHeader]);

    // Advance = smooth-scroll the next item into view and move focus to it
    // (screen readers land on it; sighted keyboard users too).
    const cardsRef = useRef(feedCards);
    cardsRef.current = feedCards;
    const advanceFrom = useCallback((key: string) => {
        const cards = cardsRef.current;
        const idx = cards.findIndex(c => c.key === key);
        if (idx < 0) return;
        const next = cards[idx + 1];
        if (!next) return;
        const el = cardRefs.current.get(next.key);
        if (el) moveToCard(el);
    }, []);

    // A Getting started step's "Go to the ...": the same move to a card, and
    // one breath of the accent ring round it, so the eye lands on the card the
    // step meant and not merely somewhere further down the page.
    const showCard = useCallback((key: string) => {
        const el = cardRefs.current.get(key);
        if (!el) return;
        moveToCard(el);
        flashElement(el);
    }, []);

    // More practice: its button leaves with the score, so the reader is taken to the first new question.
    const moreFrom = useRef<number | null>(null);
    useEffect(() => {
        if (moreFrom.current == null || feedCards.length <= moreFrom.current) return;
        const el = cardRefs.current.get(feedCards[moreFrom.current].key);
        moreFrom.current = null;
        if (el) moveToCard(el);
    }, [feedCards]);

    const markFeedCardDone = useStore(s => s.markFeedCardDone);
    const handleDone = useCallback((key: string) => {
        markFeedCardDone(key);
        // Let the done-state paint first, then glide to the next item.
        requestAnimationFrame(() => advanceFrom(key));
        // A topic closed: the writer moves on to the next one now, and its
        // lesson is asked for at once rather than at the next task signal.
        if (key.startsWith('checkpoint-')) void pullFeedUpdates({ force: true });
    }, [markFeedCardDone, advanceFrom, pullFeedUpdates]);

    // Where new teaching goes when a page is merged (`deliverAhead`): the
    // first card below the reader's screen, measured at that moment; none
    // below it means they are at the end of what is loaded.
    useEffect(() => {
        setFeedReaderFront(() => {
            const bottom = Math.min(window.innerHeight, scrollerRef.current?.getBoundingClientRect().bottom ?? Infinity);
            let front: string | null = null;
            let top = Infinity;
            for (const [key, el] of cardRefs.current) {
                const r = el.getBoundingClientRect();
                if (r.top >= bottom && r.top < top) { top = r.top; front = key; }
            }
            return front ?? (cardRefs.current.size ? READER_AT_END : null);
        });
        return () => setFeedReaderFront(null);
    }, []);

    // Back on the tab after a while: lessons written meanwhile come now, not
    // at the writer's next signal, which may never come if it finished.
    useEffect(() => {
        const onVisible = () => { if (document.visibilityState === 'visible') void pullFeedUpdates(); };
        document.addEventListener('visibilitychange', onVisible);
        return () => document.removeEventListener('visibilitychange', onVisible);
    }, [pullFeedUpdates]);

    // Infinite extension: fetch the next batch while the reader approaches the
    // end. The store appends only unseen keys, so this is jank-free.
    useEffect(() => {
        const sentinel = sentinelRef.current;
        if (!sentinel || feedExhausted) return;
        const observer = new IntersectionObserver(entries => {
            if (entries.some(e => e.isIntersecting)) void extendFeed();
        }, { rootMargin: '800px 0px' });
        observer.observe(sentinel);
        return () => observer.disconnect();
        // `feedLoading` is a dep so the observer is rebuilt when a fetch settles:
        // extendFeed no-ops while one is in flight, and IntersectionObserver only
        // fires on a CHANGE in intersection — without this, a background pull
        // landing while the sentinel is already on screen would stall paging.
    }, [extendFeed, feedExhausted, feedCards.length, feedLoading, roundOpen, resting]);

    // Which card is the reader actually on? The assistant is reachable from
    // here, and on this page there is no selected node to tell it what "this"
    // means — so track the topmost card that is genuinely on screen and publish
    // its feed_items id. Only the id travels; the server reads the row.
    //
    // Topmost-visible, not most-visible: while scrolling through a long lesson
    // the card under the reader's eyes is the one whose top edge is highest
    // above the fold, and a taller card further down would otherwise win on
    // area alone.
    useEffect(() => {
        const observer = new IntersectionObserver(() => {
            let best: { top: number; id: number } | null = null;
            for (const [key, el] of cardRefs.current) {
                const rect = el.getBoundingClientRect();
                if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
                const card = cardsRef.current.find(c => c.key === key);
                const id = card && 'feedItemId' in card ? card.feedItemId : null;
                if (!id) continue;
                if (!best || rect.top < best.top) best = { top: rect.top, id };
            }
            setFeedFocusItem(best?.id ?? null);
        }, { threshold: [0, 0.25, 0.5] });
        for (const el of cardRefs.current.values()) observer.observe(el);
        return () => observer.disconnect();
    }, [feedCards, setFeedFocusItem]);

    // Leaving the feed clears it — a stale "they are reading X" is worse than
    // nothing, because the assistant would answer confidently about the wrong
    // screen.
    useEffect(() => () => setFeedFocusItem(null), [setFeedFocusItem]);

    // Which topic the study clock is running for: the card a third of the way
    // down the reading area, below the header — where the eyes are while
    // reading, so a lesson whose last line is still showing at the top does
    // not keep the time once the next card fills the screen. A gap between
    // cards goes to the nearest one. Measured on scroll, a frame at a time,
    // and kept as a KEY so a scroll that stays on one card renders nothing.
    const scrollerRef = useRef<HTMLDivElement | null>(null);
    const [clockKey, setClockKey] = useState('');
    /** Without the computer, and read from the courses on this device. */
    const onCopy = useOnCopy();
    /** The files on this device: with them a card stops waiting, or starts to. */
    const filesHere = useFilesHere();

    // A look back opened from its card (LookBackCard) runs in place of the
    // stream, on the course mock's own screen, which keeps the clock itself;
    // closing it reloads the stream, so the card is gone once it is finished
    // and says Continue if it is not.
    const [lookBack, setLookBack] = useState<{ sittingId: number; projectId: number } | null>(null);
    const openLookBack = useCallback((sittingId: number, projectId: number) => setLookBack({ sittingId, projectId }), []);
    const closeLookBack = useCallback(() => { setLookBack(null); void loadFeed(feedScope); }, [loadFeed, feedScope]);
    useEffect(() => {
        const scroller = scrollerRef.current;
        if (!scroller) { setClockKey(''); return; }
        let frame = 0;
        const measure = () => {
            frame = 0;
            const box = scroller.getBoundingClientRect();
            const line = box.top + headerHeight + (box.height - headerHeight) * 0.3;
            let best: FeedCard | null = null;
            let bestDistance = Infinity;
            for (const [key, el] of cardRefs.current) {
                const r = el.getBoundingClientRect();
                const distance = r.top > line ? r.top - line : r.bottom < line ? line - r.bottom : 0;
                if (distance < bestDistance) {
                    bestDistance = distance;
                    best = cardsRef.current.find(c => c.key === key) ?? null;
                }
            }
            // A card that waits for the computer (FlashcardFeedCard) is nothing to study.
            const waitsHere = !!best && !!cardRefs.current.get(best.key)?.querySelector('[data-waits]');
            const activity = best && !waitsHere ? feedCardActivity(best.kind) : null;
            const nodeId = !best ? null : best.kind === 'flashcard' ? best.card.node_id : best.kind === 'notice' || best.kind === 'lookback' || best.kind === 'reviews' ? null : best.nodeId;
            setClockKey(activity && nodeId != null ? `${nodeId}|${activity}` : '');
        };
        const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
        schedule();
        scroller.addEventListener('scroll', schedule, { passive: true });
        window.addEventListener('resize', schedule);
        return () => {
            cancelAnimationFrame(frame);
            scroller.removeEventListener('scroll', schedule);
            window.removeEventListener('resize', schedule);
        };
    }, [feedCards, headerHeight, onCopy, filesHere]);
    const [clockNode, clockActivity] = clockKey.split('|');
    useStudyClock(clockKey && !lookBack ? { nodeId: Number(clockNode), activity: clockActivity as StudyActivity } : null);

    // First load (deep-link/refresh straight to '/' before applyRoute fired).
    // On the study and practice pages applyRoute loads the scoped stream itself.
    useEffect(() => {
        if (studying || practising) return;
        if (!feedHeader && !feedLoading && feedCards.length === 0) void loadFeed();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // The computer could not be reached, so the stream came back empty: it is
    // loaded again the moment the computer answers, rather than left saying
    // there is nothing to study.
    const down = useServerDown();
    const wasDown = useRef(false);
    useEffect(() => {
        if (down) { wasDown.current = true; return; }
        if (!wasDown.current) return;
        wasDown.current = false;
        const s = useStore.getState();
        if (s.feedCards.length === 0 && !s.feedLoading) void loadFeed(s.feedScope);
    }, [down, loadFeed]);

    // Pick up lessons as the generator writes them, instead of making the reader
    // reload the page to discover them. The task's detail line changes when it
    // moves to the next item — which means the previous one just landed — so it
    // doubles as the "something new exists" signal; the status change catches the
    // final item when the burst ends. `pullFeedUpdates` throttles the rest.
    useEffect(() => {
        if (!genSignal) return;
        void pullFeedUpdates();
    }, [genSignal, pullFeedUpdates]);

    // A lesson slot waits on the writer, and no task moves when AI is switched
    // off or its model changed: ask again then, or the slot would keep saying
    // "writing" with nothing writing behind it. So does a course's lessons-end
    // line saying its next part is being written or could not be (Set up AI
    // and back, say).
    const aiConfigRev = useStore(s => s.aiConfigRev);
    const courseNext = useStore(s => s.feedCourseNext);
    const topicCards = useStore(s => s.feedTopicCards);
    const waiting = topicCards?.waiting ?? 0;
    const waitingOnWrite = useRef(false);
    waitingOnWrite.current = lessonWrite != null || Object.keys(lessonWrites).length > 0
        || Object.values(courseNext).some(n => n.state === 'writing' || n.state === 'failed');
    useEffect(() => {
        if (!aiConfigRev || !waitingOnWrite.current) return;
        void pullFeedUpdates();
    }, [aiConfigRev, pullFeedUpdates]);

    // On the home and course streams: a topic whose first lesson is being
    // written is drawn as "Writing the lesson" in place of its Overview, and
    // its course's later topics wait under it (`streamWait`).
    const wait = useMemo(() => streamWait(studying ? [] : feedCards, lessonWrites), [studying, feedCards, lessonWrites]);
    const shownCards = useMemo(() => {
        const upTo = roundAt < 0 ? feedCards : feedCards.slice(0, roundAt + 1);
        return wait.hidden.size ? upTo.filter(c => !wait.hidden.has(c.key)) : upTo;
    }, [feedCards, roundAt, wait]);
    // A course's Study that opens on such a topic is that wait and nothing
    // else, as a topic's own page is: there is nothing to read above it yet.
    const leadCard = courseStudying ? shownCards.find(c => c.kind !== 'notice') : undefined;
    const leadWrite = leadCard ? wait.slots.get(leadCard.key) : undefined;
    const groups = useMemo(() => groupCards(shownCards), [shownCards]);
    // Today: one course at a time, each under its own header (courseBlocks.ts).
    const blocks = useMemo(() => courseBlocks(groups), [groups]);

    // The tallest course heading on the page: a long name wraps, and what
    // scrolls into view must stop below whichever heading is pinned.
    const [courseHeading, setCourseHeading] = useState(0);
    useEffect(() => {
        const headings = [...(scrollerRef.current?.querySelectorAll<HTMLElement>('[data-course-heading]') ?? [])];
        const measure = () => setCourseHeading(Math.max(0, ...headings.map(h => h.offsetHeight)));
        const observer = new ResizeObserver(measure);
        headings.forEach(h => observer.observe(h));
        measure();
        return () => observer.disconnect();
    }, [blocks, scoped, lookBack]);
    // Where each checklist step can be done: over the cards as Today draws
    // them (course by course), less a lesson drawn as "being written".
    const onboardingTargets = useMemo(() => {
        if (scoped) return null;
        const drawn = blocks.flatMap(b => b.groups.flatMap((g): FeedCard[] => g.type === 'single' ? [g.card] : g.cards))
            .filter(c => !wait.slots.has(c.key));
        return stepTargets(drawn, feedDone, projects);
    }, [scoped, blocks, wait, feedDone, projects]);
    // The topic's first lesson, still being written or failed to be: the page
    // shows that and nothing else until it lands.
    // Not on a finished topic's page: its Overview stays, and the card under
    // it says the lesson is being written (RevisitCard).
    const revisiting = lessonWrite != null && feedCards.some(c => c.kind === 'revisit' && c.nodeId === lessonWrite.nodeId);
    const pending = studying && !revisiting && lessonPending(feedCards, lessonWrite);
    const revisitWriting = feedCards.some(c => c.kind === 'revisit' && c.writing);

    // The header of a TOPIC stream, and only a topic stream.
    //
    // It exists to say what is being studied, and on a course stream nothing
    // it said was news: the app header already carries the project's name, so
    // "Studying the whole course / <name>" printed that name twice one row
    // apart, and its two controls were both duplicates — Back went to the
    // Dashboard tab (a place the reader had usually never been, arriving from
    // the grid's Study button) and "Topics" went where the Outline tab goes. A
    // whole sticky row of chrome over a reading surface for that. So a course
    // stream now has the home feed's shape exactly: cards, nothing above them.
    //
    // A topic stream keeps it, because there its title and path are the only
    // thing on screen saying WHICH topic, and "up" is a real move: out to the
    // whole course, which is the scope above this one. Details (the topic's
    // own page, notes and tutor) is a different destination, so the two
    // buttons never lead to the same place.
    const studyHeader = studying ? (
        // Drawn on the page like the home feed's strip (FeedHeader): it
        // scrolls away with the page, so a fill would only hide the pattern.
        <div className="w-full max-w-2xl mx-auto px-4">
            <div className="py-2.5 flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-700">
                <Button
                    size="sm"
                    variant="quiet"
                    onClick={() => studyProjectFeed(currentProjectId ?? 0)}
                    className="shrink-0"
                    title={tr("Back to the whole course")}
                    aria-label={tr("Back to the whole course")}
                    icon={<ArrowLeft className="w-4 h-4" aria-hidden="true" />}
                >
                    {/* Says WHERE: a bare "Back" over a topic opened from the
                        course stream read as a browser step, not as "out to
                        every topic of this course". */}
                    <span className="hidden sm:inline">{tr("Back to the whole course")}</span>
                </Button>
                {/* Keeps room for its words: at a large text size the two buttons after it take a line of their own. */}
                <div className="min-w-[6rem] flex-1">
                    <p className="text-caption font-medium text-slate-500 dark:text-slate-400 truncate">
                        <OwnLine>{[studyProject?.name, ...studyPath.map(n => n.title)].filter(Boolean).join(' › ')}</OwnLine>
                    </p>
                    {/* Whole on a phone too, over two lines: no card under it says the title again. */}
                    <h1 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-white line-clamp-2 break-words">
                        {studyNode ? <bdi>{studyNode.title}</bdi> : tr("Study")}
                    </h1>
                </div>
                <div className="ms-auto flex shrink-0 items-center gap-2">
                    {studyNode && <ExternalSearchButton title={studyNode.title} context={studyProject?.name} variant="icon" />}
                    <Button
                        size="sm"
                        variant="quiet"
                        onClick={() => openProjectNode(currentProjectId ?? 0, studyNodeId)}
                        className="shrink-0"
                        title={tr("Open this topic's details and notes")}
                        icon={<ListTree className="w-4 h-4" aria-hidden="true" />}
                    >
                        {tr("Details")}
                    </Button>
                </div>
            </div>
        </div>
    ) : practising ? <PracticeHeader section={weakest?.title} /> : null;

    if (lookBack) {
        return (
            <div className="h-full flex flex-col bg-slate-100 dark:bg-slate-900">
                <ContentLang projectId={lookBack.projectId}>
                    <MockSittingScreen sittingId={lookBack.sittingId} onClose={closeLookBack} />
                </ContentLang>
            </div>
        );
    }

    // Empty because the load failed or the computer could not be reached, not
    // because the course has nothing: the same state as every other screen,
    // under the course's own header. The store toasts no failure with no
    // cards on screen, so "Nothing to study" here would hide it. Before the
    // spinner: with the computer gone a course's scope never resolves, and
    // "Building your feed…" would spin for the whole outage.
    const failedPage = (
        <LoadFailedPage className={scoped ? 'flex-1' : 'h-full'} title={tr("Couldn't load your feed")} waiting={tr("Waiting for your feed")} error={feedLoadError} onRetry={() => loadFeed(useStore.getState().feedScope)} />
    );
    const failedHere = feedCards.length === 0 && ((down && !topicCards?.behind && !(onCopy && topicCards?.total)) || (feedLoadError != null && !feedLoading && (!scoped || scopeMatches)));
    if (failedHere && scoped) {
        return (
            <div className="h-full flex flex-col page-canvas">
                {studyHeader}
                {failedPage}
            </div>
        );
    }
    if (failedHere && !feedHeader) return failedPage;

    if ((feedLoading && feedCards.length === 0) || (scoped && !scopeMatches)) {
        return <BuildingFeed />;
    }

    // The topic's first lesson is being written, or failed to be: nothing to
    // read yet, so the page says that and holds no card (see LessonPending.tsx).
    if (pending) {
        return (
            <div className="h-full flex flex-col page-canvas">
                {studyHeader}
                {lessonWrite?.state === 'failed'
                    ? <LessonWriteFailed write={lessonWrite} title={studyNode?.title} onRetry={retryLessonWrite} />
                    : <LessonBeingWritten title={studyNode?.title} />}
            </div>
        );
    }
    if (leadCard?.kind === 'lesson' && leadWrite) {
        return (
            <div className="h-full flex flex-col bg-slate-100 dark:bg-slate-900">
                {leadWrite.state === 'failed'
                    ? <LessonWriteFailed write={leadWrite} title={leadCard.nodeTitle} onRetry={() => retryStreamLessonWrite(leadWrite.nodeId)} />
                    : <LessonBeingWritten title={leadCard.nodeTitle} />}
            </div>
        );
    }

    const missedButton = cardsRun?.missed && (
        <Button busy={cardsRun.busy} onClick={() => void cardsRun.missed?.()}>{tr("Practise the {{count}} you missed", { count: topicCards?.missed.length })}</Button>
    );
    // A topic with cards and nothing due is not an empty topic, and a course
    // whose only news is a notice still has the cards the day's limits hold.
    if (cardsRun && (studying ? feedCards.length === 0 : feedExhausted && !generating && feedCards.every(c => c.kind === 'notice'))) {
        return (
            <div className="h-full flex flex-col page-canvas">
                {studyHeader}
                <div className="flex-1 flex items-center justify-center">
                    <div className="text-center max-w-sm px-6">
                        <Layers className="w-12 h-12 mx-auto mb-3 text-muted" aria-hidden="true" />
                        <p className="text-balance text-lg font-medium text-strong">
                            {!waiting ? topicCards?.behind ? tr("The cards left here wait for your computer") : tr("No card of this topic is due today")
                                : studying ? tr("{{count}} cards of this topic wait for another day", { count: waiting })
                                    : tr("{{count}} cards of “{{topic}}” wait for another day", { count: waiting, topic: topicCards?.title })}
                        </p>
                        <p className="text-body text-secondary mt-1 mb-4">
                            {waiting ? tr("A few cards come each day, so they do not all fall due together. You can also study these now.")
                                : topicCards?.behind ? tr("They ask with a picture or a sound. You can study them once your computer can be reached.") : tr("Each card comes back on its own day.")}
                        </p>
                        <div className="flex flex-wrap justify-center gap-2">
                            <Button variant="primary" busy={cardsRun.busy} onClick={() => void cardsRun.open()}>{cardsRun.label}</Button>
                            {missedButton}
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    if (practising && feedCards.length === 0) {
        return (
            <div className="h-full flex flex-col page-canvas">
                <div className="flex-1 flex items-center justify-center">
                    <div className="text-center max-w-sm px-6">
                        <Dumbbell className="w-12 h-12 mx-auto mb-3 text-muted" aria-hidden="true" />
                        <h1 className="text-balance text-lg font-medium text-strong">{tr("Nothing here needs practice right now")}</h1>
                        <p className="text-body text-secondary mt-1 mb-4">{tr("Topics you find hard show up here as you answer their questions.")}</p>
                        <Button variant="primary" onClick={() => openProject(studyProjectId ?? 0)}>{tr("Back to the course")}</Button>
                    </div>
                </div>
            </div>
        );
    }

    if (scoped && feedCards.length === 0) {
        return (
            <div className="h-full flex flex-col page-canvas">
                {studyHeader}
                <div className="flex-1 flex items-center justify-center">
                    <div className="text-center max-w-sm px-6">
                        {topicCards?.behind ? <MonitorOff className="w-12 h-12 mx-auto mb-3 text-muted" aria-hidden="true" /> : <FolderOpen className="w-12 h-12 mx-auto mb-3 text-slate-300 dark:text-slate-600" />}
                        <p className="text-balance text-lg font-medium text-slate-700 dark:text-slate-200">
                            {topicCards?.behind ? tr("The cards left here wait for your computer") : studying ? tr("Nothing to study here yet") : tr("Nothing to study in this course yet")}
                        </p>
                        <p className="text-balance text-sm text-slate-500 dark:text-slate-400 mt-1 mb-4">
                            {topicCards?.behind ? tr("They ask with a picture or a sound. You can study them once your computer can be reached.") : studying
                                ? tr("This topic has no overview, notes, saved questions or cards yet. With an AI model on, its lessons are being written now — they appear here as they are ready.")
                                : tr("No topic in this course has an overview, notes, saved questions or cards yet. With an AI model on, its lessons are being written now — they appear here as they are ready.")}
                        </p>
                        <Button
                            variant="primary"
                            onClick={() => studying
                                ? (topicCards?.behind ? studyProjectFeed(currentProjectId ?? 0) : openProjectNode(currentProjectId ?? 0, studyNodeId))
                                : setWorkspaceView('tree')}
                        >
                            {studying ? (topicCards?.behind ? tr("Keep studying this course") : tr("Open topic details")) : tr("See every topic in this course")}
                        </Button>
                    </div>
                </div>
            </div>
        );
    }

    if (!feedHeader && feedCards.length === 0) return failedPage;

    // No cards at all with a healthy header = nothing to study and no projects
    // (composeFeed emits an all-clear notice whenever projects exist).
    // A day off is the page below, with cards or without: its card is how the
    // learner ends it.
    if (feedCards.length === 0 && feedHeader && !resting) {
        const startHereStep = (
            <>
                <div className="flex-[2]" aria-hidden="true" />
                <StartHereCard writing={writingCourse} />
                <div className="flex-[3]" aria-hidden="true" />
            </>
        );
        const noCourses = (
            <div className="text-center max-w-sm mx-auto px-6 py-8">
                <FolderOpen className="w-12 h-12 mx-auto mb-3 text-slate-300 dark:text-slate-600" />
                <p className="text-lg font-medium text-slate-700 dark:text-slate-200">{tr("No active courses yet")}</p>
                <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 mb-4">
                    {tr("Create a course and your feed will fill itself.")}
                </p>
                <Button variant="primary" onClick={() => setView('projects')}>
                    {tr("Go to Courses")}
                </Button>
            </div>
        );
        return (
            // The first run is THIS screen. A new library is empty (no seeded
            // tutorial project, which could only ever be English whatever
            // language the interface had already switched itself to), so this is
            // the very first thing anyone sees — and centring one button
            // in an empty page put the setup card and the checklist, the two
            // things that say what the app is for, on a screen nobody had
            // reached yet.
            <div className="h-full overflow-y-auto page-canvas">
                {/* A column as tall as the page, so the Start here step can sit
                    in its middle (a little above, where the eye lands) while
                    the notices above it stay at the top; the bottom padding
                    keeps it clear of the task dock. */}
                <div
                    className="max-w-2xl mx-auto px-4 pt-4 min-h-full flex flex-col gap-5"
                    style={{ paddingBottom: 'calc(1rem + var(--task-dock-h, 0px))' }}
                >
                    {/* The library warning first: on this one screen it outranks
                        everything, because the empty library it explains is the
                        screen itself — and "Create your first course" below it
                        would be the wrong next step in the wrong library. */}
                    {!scoped && <LibraryNoticeCard />}
                    {!scoped && <AiSetupCard />}
                    {/* One next step, not a checklist of five: make a course, or
                        wait for the one being written (composeFeed sends no
                        "nothing to study" notice while it is). */}
                    {!scoped && writingCourse != null && startHereStep}
                    {!scoped && writingCourse == null && <ArrivingCourses>{startHere ? startHereStep : noActiveCourse && noCourses}</ArrivingCourses>}
                    {scoped && noCourses}
                </div>
            </div>
        );
    }

    const renderGroup = (group: FeedGroup) => group.type === 'chapter' ? (
        <ChapterGroup
            // Not the head card's key: a new version of part 1 changes it, and the
            // whole card, the part being read included, was built again.
            key={group.continued ? group.head.key : `chapter-${group.head.nodeId}`}
            projectColor={group.head.projectColor}
            projectName={group.head.projectName}
            projectId={group.head.projectId}
            nodeTitle={group.head.nodeTitle}
            continued={group.continued}
            onOpenNode={() => openProjectNode(group.head.projectId, group.head.nodeId)}
            nodeId={group.head.nodeId}
            transfer={feedTransfers[group.head.nodeId] ?? null}
            placement={feedPlacements[group.head.nodeId] ?? null}
            taughtOut={group.cards.some(c => c.kind === 'checkpoint')}
            // The chapter's own checkpoint knows the configured gate
            // mode; a chapter still mid-teaching has no checkpoint
            // yet, and advisory is the app default.
            gateMode={group.cards.find(c => c.kind === 'checkpoint')?.gateMode}
            parts={lessonParts(feedCards, group.head.nodeId, feedDone, isReported)}
        >
            {group.cards.map((card, i) => (
                <ChapterSection key={card.key} innerRef={setCardRef(card.key)}>
                    {/* A run of questions is labelled at its head
                        and nowhere else (QuestionCard.labelled). */}
                    {wait.slots.has(card.key)
                        ? <StreamLessonSlot write={wait.slots.get(card.key)!} onRetry={retryStreamLessonWrite} />
                        : renderChapterCard(card, !!feedDone[card.key], handleDone,
                            group.cards[i - 1]?.kind !== 'question',
                            runDone(group.cards, i, feedDone),
                            !group.continued)}
                </ChapterSection>
            ))}
        </ChapterGroup>
    ) : group.type === 'review' ? (
        // The round says how long it is at its head and where it ends at its
        // foot (a labelled rule under the last card): the cards in it carry
        // no badge of their own, so without the foot the lesson after it
        // reads as one more of them.
        <section key={`review-${group.cards[0].key}`} className="space-y-2 pb-2">
            {/* A topic missed on a look back or a mock is back the next day,
                not after a while: the header says which kind the round holds. */}
            <StreamRoundHeader
                icon={History}
                title={group.cards.every(c => c.slipped)
                    ? tr("Recall: what you missed recently")
                    : group.cards.some(c => c.slipped)
                        ? tr("Recall: what you missed recently and earlier topics")
                        : tr("Recall: what you haven't practiced in a while")}
                detail={tr("{{count}} questions", { count: group.cards.length })}
            />
            <div className="space-y-5">
                {group.cards.map(card => (
                    <div
                        key={card.key}
                        ref={setCardRef(card.key)}
                        tabIndex={-1}
                        style={{ scrollMarginTop: CARD_SCROLL_MARGIN }}
                        // `relative`: a card's hidden (`sr-only`, absolute)
                        // lines are placed against the card, inside the feed's
                        // scroller, never at the page's foot.
                        className="relative outline-none"
                    >
                        {renderStandalone(card, !!feedDone[card.key], handleDone, openLookBack)}
                    </div>
                ))}
            </div>
            <p className="flex items-center gap-3 pt-4 text-sm text-slate-600 dark:text-slate-400">
                <span className="h-px flex-1 bg-slate-300 dark:bg-slate-700" aria-hidden="true" />
                {tr('End of recall')}
                <span className="h-px flex-1 bg-slate-300 dark:bg-slate-700" aria-hidden="true" />
            </p>
        </section>
    ) : (
        <div
            key={group.card.key}
            ref={setCardRef(group.card.key)}
            tabIndex={-1}
            style={{ scrollMarginTop: CARD_SCROLL_MARGIN }}
            // `relative`, as the cards above: hidden lines stay inside the feed.
            className="relative outline-none"
        >
            {group.card.kind === 'lookback' || group.card.kind === 'reviews'
                ? renderStandalone(group.card, !!feedDone[group.card.key], handleDone, openLookBack)
                : <StandaloneHeading>{renderStandalone(group.card, !!feedDone[group.card.key], handleDone, openLookBack)}</StandaloneHeading>}
        </div>
    );

    return (
        // A course's or topic's page names its course in its header: the cards
        // under it do not repeat that line (streamCourse.ts). On Today each
        // course block names its course in its own header (CourseBlock).
        <StreamCourse.Provider value={scoped ? studyProject?.name ?? null : null}>
        <StreamTopic.Provider value={studying && studyNode ? studyNode.id : null}>
        <div
            ref={scrollerRef}
            className={`h-full overflow-y-auto page-canvas ${resting ? 'flex flex-col' : ''}`}
            // On Today a course header is pinned at the top: a control that
            // takes focus scrolls into view below it, not under it.
            style={{ '--feed-top': `${headerHeight}px`, scrollPaddingTop: scoped ? undefined : `calc(${courseHeading}px + 0.5rem)` } as CSSProperties}
        >
            <div ref={headerWrapRef}>
                {/* The scoped header REPLACES the activity strip. Keeping the
                    home feed's chrome on a course stream would head it with
                    today's date and another project's deadline chip, with
                    nothing on screen saying which course was being taught or
                    how to get back. */}
                {scoped ? studyHeader : (feedHeader && <FeedHeader header={feedHeader} resting={resting} />)}
            </div>
            {/* A fixed bottom padding would only guess at how tall the task dock
                is, and the dock floats over the last card whenever it is taller
                than the guess — and the last card is usually a lesson being read.
                `TaskDock` publishes its MEASURED height (0px when nothing is
                running), so reserve that. */}
            <div
                // On a day off its card is the only thing here, in the middle of the page.
                className={resting ? 'flex flex-1 flex-col justify-center px-4 py-4' : 'max-w-2xl mx-auto px-4 py-4 space-y-5'}
                style={{ paddingBottom: resting ? 'calc(1rem + var(--task-dock-h, 0px))' : 'calc(3rem + var(--task-dock-h, 0px))' }}
            >
                {/* First-run guidance. Renders nothing once the loop has been run
                    once, or once dismissed — so it costs returning learners a
                    single cheap request and no pixels. */}
                {/* The designed "no model reachable" state: says what still works,
                    what a model adds, and which size to run. Nothing once AI answers
                    or once the learner chooses to go without. */}
                {!scoped && !resting && <AiSetupCard />}
                {!scoped && <BreakCard breaks={breaks} />}
                {/* A first course still being written, with nothing on Today but
                    notices: say where its first lesson will appear, in place of
                    the checklist. The lesson's own card replaces it. */}
                {resting ? null : !scoped && firstCourseWriting ? <StartHereCard writing={writingCourse} /> : !scoped && onboardingTargets && <OnboardingCard targets={onboardingTargets} onShow={showCard} atTop={() => !scrollerRef.current?.scrollTop} />}
                {!scoped && !resting && <AboutYouCard />}
                {!scoped && !resting && <AccountCard />}
                {resting ? null : scoped ? groups.map(renderGroup) : blocks.map(block => {
                    const lead = groupLead(block.groups[0]);
                    if (block.course == null || lead.kind === 'notice') {
                        return <div key={`block-${lead.key}`} className="space-y-5">{block.groups.map(renderGroup)}</div>;
                    }
                    const name = lead.kind === 'flashcard' ? lead.card.project_name : lead.projectName;
                    const color = lead.kind === 'flashcard' ? lead.card.project_color : lead.projectColor;
                    return (
                        <CourseBlock
                            // By its course, as a chapter by its topic.
                            key={`block-${block.continued ? lead.key : block.course}`}
                            name={name}
                            color={color}
                            icon={projects.find(p => p.id === block.course)?.icon}
                            continued={block.continued}
                            onOpen={() => openProject(block.course!)}
                        >
                            {block.groups.map(renderGroup)}
                        </CourseBlock>
                    );
                })}
                {practising && <p className="sr-only" role="status">{score}</p>}
                {!resting && roundAt < 0 && <div ref={sentinelRef} aria-hidden="true" />}
                {!resting && roundAt < 0 && feedLoading && feedCards.length > 0 && (
                    <div className="flex justify-center py-4">
                        <Loader2 className="w-5 h-5 text-slate-400 animate-spin" />
                    </div>
                )}
                {/* A lesson slot on the page already says what comes next:
                    no "Writing more lessons" or "That's everything" under it. */}
                {!resting && roundAt < 0 && feedExhausted && feedCards.length > 0 && wait.slots.size === 0 && (
                    // A finished topic's new version is said on its own card,
                    // where its parts land; nothing more is appended below.
                    practising ? roundOver && (
                        <div className="text-center py-6 space-y-3">
                            {score && <p className="text-heading font-semibold text-strong">{score}</p>}
                            {!weakest?.left && <p className="text-body text-secondary">{tr("No more practice for now")}</p>}
                            <ActionLine className="justify-center">
                                {!!weakest?.left && <Button variant="primary" busy={feedLoading} onClick={() => { moreFrom.current = feedCards.length; practiseMore(); }}>{tr("More practice")}</Button>}
                                <Button variant={weakest?.left ? 'neutral' : 'primary'} onClick={() => openProject(studyProjectId ?? 0)}>{tr("Back to the course")}</Button>
                            </ActionLine>
                        </div>
                    ) : generating && !revisitWriting ? (
                        // Reaching the end while the generator is mid-burst is not
                        // a dead end — the next lessons are minutes away and will
                        // append themselves. Say so, rather than "come back later".
                        <p className="flex items-center justify-center gap-2 text-center text-sm text-slate-500 dark:text-slate-400 py-4">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                            {tr("Writing more lessons")}
                            {generatingPct != null && <span className="tabular-nums">· {percent(generatingPct)}</span>}
                            <span className="hidden sm:inline">{tr("— they'll appear here as they're ready.")}</span>
                        </p>
                    ) : scoped ? (
                        /* The end of a scope is a JUNCTION, not a dead end.
                           Offering only the topic's own details page and the
                           way home would make a learner who wanted to keep
                           going on this course leave it, re-enter it and hunt
                           for the next unlearned topic by hand.
                           The first button continues the COURSE, in the
                           same stream, without a decision to make. */
                        <div className="text-center py-6 space-y-3">
                            {/* A stream that is nothing but the server's notice
                                ("This course has no topics yet…") has already
                                said why it is empty; a second sentence under it
                                only repeats it. The ways onward stay. */}
                            {!feedCards.every(c => c.kind === 'notice') && (
                                <p className="text-sm text-slate-600 dark:text-slate-300">
                                    {/* How it is finished is the end card's to say. */}
                                    {studying
                                        ? waiting ? tr("{{count}} more cards of this topic wait for another day.", { count: waiting }) : tr("That's all of this topic.")
                                        : waiting ? tr("{{count}} more cards of “{{topic}}” wait for another day.", { count: waiting, topic: topicCards?.title })
                                            : tr("That's everything this course has ready right now.")}
                                </p>
                            )}
                            {/* Two at most: the cards of this page come before the ways out of it. */}
                            <ActionLine className="justify-center">
                                {cardsRun && <Button variant={waiting && !endCardOpen ? 'primary' : 'neutral'} busy={cardsRun.busy} onClick={() => void cardsRun.open()}>{cardsRun.label}</Button>}
                                {missedButton}
                                {studying && !missedButton && currentProjectId != null && (
                                    <Button variant={endCardOpen || waiting ? 'neutral' : 'primary'} onClick={() => studyProjectFeed(currentProjectId)}>
                                        {tr("Keep studying this course")}
                                    </Button>
                                )}
                                {/* A topic's details are one press away in its header. */}
                                {!studying && !missedButton && <Button onClick={() => setWorkspaceView('tree')}>{tr("See every topic in this course")}</Button>}
                                {!cardsRun && (
                                    <Button onClick={() => setView('today')}>
                                        {tr("Back to the feed")}
                                    </Button>
                                )}
                            </ActionLine>
                        </div>
                    ) : !feedCards.some(c => c.kind === 'notice' && ENDED.includes(c.message)) && (
                        <p className="text-center text-sm text-slate-500 dark:text-slate-400 py-4">
                            {tr(HOME_ENDS[feedHeader && !feedHeader.stats ? 1 : 0])}
                        </p>
                    )
                )}
            </div>
        </div>
        </StreamTopic.Provider>
        </StreamCourse.Provider>
    );
}

/** Over practice of a course's weakest topics: what it is and which section they are in. The bar above names the course and leads back to it. */
function PracticeHeader({ section }: { section?: string | null }) {
    const { t } = useTranslation();
    return (
        <div className="w-full max-w-2xl mx-auto px-4">
            <div className="pt-gutter pb-2">
                <h1 className="text-heading font-semibold text-strong">{t("Practise your weakest topics")}</h1>
                {section && <p className="text-help text-secondary"><OwnLine>{section}</OwnLine></p>}
            </div>
        </div>
    );
}

/**
 * Bring a card to the top and give it focus (screen readers land on it). In
 * the feed's own scroller where it has one (a desktop: the stream scrolls
 * under the header and beside the assistant), so nothing above it can move;
 * the window only where the stream IS the page (a phone).
 */
function moveToCard(el: HTMLElement) {
    const behavior = motionReduced() ? 'auto' : 'smooth';
    if (!scrollIntoViewWithin(el, { boundary: document.body, block: 'start', behavior })) {
        scrollPageTo(el, { block: 'start', behavior });
    }
    el.focus({ preventScroll: true });
}

/**
 * A topic's lesson slot on the home or course stream (`streamWait`): the
 * chapter's header already names the topic, so the slot names only what is
 * happening, as a topic's own page does (LessonPending.tsx).
 */
function StreamLessonSlot({ write, onRetry }: { write: LessonWrite; onRetry: (nodeId: number) => Promise<void> }) {
    return write.state === 'failed'
        ? <LessonWriteFailed write={write} onRetry={() => onRetry(write.nodeId)} />
        : <LessonBeingWritten />;
}

/** Whether every question in the run starting at `i` is answered: the run's one label ticks for all of them. */
function runDone(cards: ChapterCard[], i: number, done: Record<string, boolean>) {
    let j = i;
    while (j < cards.length && cards[j].kind === 'question') {
        if (!done[cards[j].key]) return false;
        j++;
    }
    return j > i;
}

function renderChapterCard(card: ChapterCard, done: boolean, onDone: (key: string) => void, labelled = true, labelDone = done, offerEarlier = true) {
    return <ContentLang projectId={card.projectId}>{chapterCard(card, done, onDone, labelled, labelDone, offerEarlier)}</ContentLang>;
}

function chapterCard(card: ChapterCard, done: boolean, onDone: (key: string) => void, labelled: boolean, labelDone: boolean, offerEarlier: boolean) {
    switch (card.kind) {
        case 'lesson':
            return <LessonCard card={card} done={done} onDone={onDone} offerEarlier={offerEarlier} />;
        case 'question':
            return <QuestionCard card={card} done={done} onDone={onDone} inChapter labelled={labelled} labelDone={labelDone} />;
        case 'checkpoint':
            return <CheckpointCard card={card} done={done} onDone={onDone} />;
        case 'practice':
            return <PracticeCard card={card} done={done} onDone={onDone} />;
        case 'revisit':
            return <RevisitCard card={card} />;
    }
}

type OpenLookBack = (sittingId: number, projectId: number) => void;

function renderStandalone(card: StandaloneCard, done: boolean, onDone: (key: string) => void, onOpenLookBack: OpenLookBack) {
    // The lessons' end is the interface speaking, not the course's content.
    const projectId = card.kind === 'flashcard' ? card.card.project_id : card.kind === 'reviews' ? null : 'projectId' in card ? card.projectId : null;
    return <ContentLang projectId={projectId}>{standaloneCard(card, done, onDone, onOpenLookBack)}</ContentLang>;
}

function standaloneCard(card: StandaloneCard, done: boolean, onDone: (key: string) => void, onOpenLookBack: OpenLookBack) {
    switch (card.kind) {
        case 'flashcard':
            return <FlashcardFeedCard card={card} done={done} onDone={onDone} />;
        case 'question':
        case 'recall':
        case 'reask':
            return <QuestionCard card={card} done={done} onDone={onDone} />;
        case 'notice':
            return <NoticeCard card={card} />;
        case 'lookback':
            return <LookBackCard card={card} done={done} onDone={onDone} onOpen={onOpenLookBack} />;
        case 'reviews':
            return <CourseLessonsEnd projectId={card.projectId} />;
    }
}

/**
 * Where a course's lessons end and its cards begin, with what comes next for
 * that course (`feedCourseNext`): Try again retries its next part, Start it now
 * opens the next topic's own page.
 */
function CourseLessonsEnd({ projectId }: { projectId: number }) {
    const courseNext = useStore(s => s.feedCourseNext[projectId]);
    const retryCourseNext = useStore(s => s.retryCourseNext);
    const studyNode = useStore(s => s.studyNode);
    return (
        <LessonsEnd
            next={courseNext}
            onRetry={() => retryCourseNext(projectId)}
            onStart={nodeId => studyNode(projectId, nodeId)}
        />
    );
}
