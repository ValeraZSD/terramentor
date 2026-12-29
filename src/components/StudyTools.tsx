import { useState, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { refreshCourse, useStore } from '../store';
import { api, EVIDENCE_CHANGED } from '../api';
import { Quiz, Flashcard } from '../types';
import FlashcardView from './FlashcardView';
import FlashcardEditor from './FlashcardEditor';
import CoverEditor from './covers/CoverEditor';
import PictureRun from './covers/PictureRun';
import NewCard from './flashcards/NewCard';
import Modal from './Modal';
import MathText from './MathText';
import { parseCardMedia } from './CardMedia';
import QuestionStem from './QuestionStem';
import AnswerInput from './answer/AnswerInput';
import { Button, IconButton } from './ui/Button';
import QuestionsProgress, { questionsStep, useStepTitle, type QuestionsStep } from './QuestionsProgress';
import { LoadFailed, useReloadOnReturn } from './LoadFailed';
import { fromDevice } from '../offline/fromDevice';
import { Field, TextInput, Select } from './ui/Field';
import { MenuItem, MenuPopover, menuTriggerKeys } from './ui/Popover';
import { ChevronDown, Plus, Loader2, Trash2, RotateCcw, Pencil, Eye, Image as ImageIcon, Layers } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNumberFormat } from '../hooks/useNumberFormat';
import { isReportedCard } from '../utils/srs';
import { cardRows } from '../utils/covers';
import { useAskedNow } from '../offline/cardsAsked';
import { cardsAsRated } from '../offline/ratings';
import { uiLocale } from '../utils/locale';
import { cx, FOCUS_RING } from './ui/vocabulary';

interface Props {
    nodeId: number;
    /** The topic's title: a set named after its topic does not print it again. */
    topicTitle: string;
}

type QuestionType = 'multiple_choice' | 'true_false' | 'both' | 'code' | 'sequence' | 'assemble';
type ListKind = 'questions' | 'cards';

/**
 * A set's own questions. Sets written before this tab could carry copies of
 * other topics' questions for review (`isGhost`); listed and counted here they
 * would read as this topic's own.
 */
const ownQuestions = (quiz: Quiz) => quiz.questions.filter(q => !q.isGhost);

/**
 * A card in the list: its front over its back. A card whose front is only a
 * picture (a photo card, server/photoCards.js) shows the picture small beside
 * its back instead of an empty first line.
 */
function CardRowText({ card }: { card: Flashcard }) {
    const media = parseCardMedia(card.media);
    const picture = card.front.trim() ? undefined : media.front.find(m => m.kind === 'image');
    if (picture) {
        // A topic's photo cards share one answer, the topic, so the row is named
        // by its first supporting line (the example's name) when it has one.
        const name = (card.extra ?? '').split('\n')[0].trim();
        return (
            <div className="flex items-center gap-3">
                {/* The name beside it says what it is. */}
                <img src={`/api/media/${picture.hash}`} alt="" loading="lazy" decoding="async"
                    className="h-12 w-16 shrink-0 rounded-lg object-cover bg-slate-200 dark:bg-slate-800" />
                <div className="min-w-0">
                    <p className="font-medium text-slate-700 dark:text-slate-200 text-sm line-clamp-2 break-words">
                        <MathText content={name || card.back.trim() || media.back[0]?.name || ''} />
                    </p>
                    {name && (
                        <p className="text-slate-500 dark:text-slate-400 text-sm mt-1 line-clamp-1 break-words">
                            <MathText content={card.back} />
                        </p>
                    )}
                </div>
            </div>
        );
    }
    return (
        <>
            <p className="font-medium text-slate-700 dark:text-slate-200 text-sm line-clamp-2 break-words">
                {/* A side that is only a picture or a sound goes by its file's name. */}
                <MathText content={card.front.trim() || media.front[0]?.name || ''} />
            </p>
            <p className="text-slate-500 dark:text-slate-400 text-sm mt-1 line-clamp-2 break-words">
                <MathText content={card.back.trim() || media.back[0]?.name || ''} />
            </p>
        </>
    );
}

/**
 * The cards of one picture with covered parts, as one row: they are edited
 * together, and nineteen rows under one picture would bury the topic's others.
 */
function PictureRowText({ cards }: { cards: Flashcard[] }) {
    const { t } = useTranslation();
    const picture = parseCardMedia(cards[0].media).front.find(m => m.kind === 'image');
    const names = cards.map(c => c.back.trim()).filter(Boolean).join(', ');
    const count = t("{{count}} cards from a picture", { count: cards.length });
    return (
        <div className="flex items-center gap-3">
            {picture && (
                <img src={`/api/media/${picture.hash}`} alt="" loading="lazy" decoding="async"
                    className="h-12 w-16 shrink-0 rounded-lg bg-[rgb(var(--picture-page))] object-contain" />
            )}
            <div className="min-w-0">
                <p dir="auto" className="line-clamp-2 break-words text-help font-medium text-strong">{cards[0].front.trim() || count}</p>
                {cards[0].front.trim() && <p className="mt-1 text-help text-muted">{t("{{count}} cards", { count: cards.length })}</p>}
                {names && <p dir="auto" className="mt-1 line-clamp-1 break-words text-help text-muted">{names}</p>}
            </div>
        </div>
    );
}

/**
 * A topic's questions and cards, in one tab: see them, edit them, make more.
 *
 * There is no quiz to take here and no score. The topic's Study (the panel
 * header) serves these questions and the due cards in its stream, and the
 * mastery check is the topic's proof; a second sitting with its own "Best: 90%"
 * was a second proof path beside the check, and a re-take of the same five
 * questions measured the five questions. What stays is one run through ALL of
 * the topic's cards, due or not, for the night before an exam: Study serves
 * only the due ones, and every flashcard app keeps this (Anki's custom study,
 * RemNote's Practice All, Mochi's Cram, Quizlet's sets).
 */
export default function StudyTools({ nodeId, topicTitle }: Props) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const addToast = useStore(s => s.addToast);
    const showConfirm = useStore(s => s.showConfirm);

    const [quizzes, setQuizzes] = useState<Quiz[]>([]);
    const [flashcards, setFlashcards] = useState<Flashcard[]>([]);
    const [loading, setLoading] = useState(false);
    // Which list is being written to, so only that section's button spins
    // and the other stays usable as a view.
    const [generating, setGenerating] = useState<'questions' | 'cards' | null>(null);
    // Characters thought and written so far: whether either is over zero says
    // which step the line under the section names.
    const [thinkingChars, setThinkingChars] = useState(0);
    const [progressChars, setProgressChars] = useState(0);
    const [step, setStep] = useState<QuestionsStep | null>(null);
    const stepTitle = useStepTitle();
    /** A run is open: in the panel, or over the page when its cards ask about pictures. */
    const [practising, setPractising] = useState<false | 'panel' | 'page'>(false);

    // Question generation options
    const [showQuizOptions, setShowQuizOptions] = useState(false);
    const [questionCount, setQuestionCount] = useState(5);
    const [questionType, setQuestionType] = useState<QuestionType>('both');

    // A set's questions with their key
    const [viewingQuiz, setViewingQuiz] = useState<Quiz | null>(null);

    // Cards written by hand.
    const [writing, setWriting] = useState(false);
    const wrote = useRef(false);

    // Flashcard edit modal
    const [editingFlashcard, setEditingFlashcard] = useState<Flashcard | null>(null);

    // "More cards": the two other ways to get some, and the picture one's dialog.
    const [cardMenu, setCardMenu] = useState(false);
    const cardMenuRef = useRef<HTMLButtonElement>(null);
    const [fromPicture, setFromPicture] = useState(false);

    // Abort controller for an in-flight question/card generation stream.
    // Generation is a *background task* (it keeps running server-side and shows
    // in the task dock), so aborting here only DETACHES this component's SSE
    // connection — it never cancels the work. Detaching on node-switch / unmount
    // is what keeps us from leaking one open HTTP connection per fired task and
    // exhausting the browser's per-origin connection pool.
    const genAbortRef = useRef<AbortController | null>(null);

    useEffect(() => {
        loadFirst();
    }, [nodeId]);

    // Detach the generation stream when the node changes or the panel unmounts.
    // (The task itself is unaffected; reopening the node reloads its finished
    // questions and cards via loadData.)
    useEffect(() => {
        return () => {
            genAbortRef.current?.abort();
            genAbortRef.current = null;
        };
    }, [nodeId]);

    // Each list is read on its own, so one that fails leaves the other usable,
    // and a failed one says so with a retry instead of claiming to be empty.
    // Only the newest read of a list may set it: reads land in any order (a
    // run's close and a generation's refresh can cross). A delete or edit made
    // while a read was out also voids that read, which is repeated: its answer
    // predates the change and would bring a deleted card or set back.
    const latestRead = useRef<Record<ListKind, number>>({ questions: 0, cards: 0 });
    const writes = useRef<Record<ListKind, number>>({ questions: 0, cards: 0 });
    /** Each list's failure, for its reason; null while the list is good. */
    const [failed, setFailed] = useState<Record<ListKind, unknown>>({ questions: null, cards: null });
    /** A list that was read once: a later read that is `quiet` leaves it as it is when it fails. */
    const listed = useRef<Record<ListKind, boolean>>({ questions: false, cards: false });
    /** A list on screen is a downloaded course's. */
    const fromHere = useRef<Record<ListKind, boolean>>({ questions: false, cards: false });
    const readList = async (kind: ListKind, { quiet = false } = {}) => {
        for (let attempt = 0; attempt < 3; attempt++) {
            const read = ++latestRead.current[kind];
            const revision = writes.current[kind];
            try {
                const data = kind === 'questions' ? await api.getQuizzes(nodeId) : await cardsAsRated(() => api.getFlashcards(nodeId));
                if (latestRead.current[kind] !== read) return;
                if (writes.current[kind] !== revision) continue;
                if (kind === 'questions') setQuizzes(data as Quiz[]);
                else setFlashcards(data as Flashcard[]);
                listed.current[kind] = true;
                fromHere.current[kind] = fromDevice(data);
                setFailed(prev => ({ ...prev, [kind]: null }));
                return;
            } catch (error) {
                if (latestRead.current[kind] !== read || (quiet && listed.current[kind])) return;
                console.error(`Failed to load the topic's ${kind}:`, error);
                setFailed(prev => ({ ...prev, [kind]: error ?? new Error('') }));
                return;
            }
        }
        // Every attempt was voided by a write made while it was out: the list
        // on screen may be stale, so offer the retry rather than leave it.
        if (!quiet || !listed.current[kind]) setFailed(prev => ({ ...prev, [kind]: new Error('') }));
    };
    // The dashboard can stand beside this panel, with its own count of the course's cards.
    // Once for a whole save: the cards of one picture come here one by one.
    const recounting = useRef(false);
    const recountCourse = () => {
        if (recounting.current) return;
        recounting.current = true;
        queueMicrotask(() => {
            recounting.current = false;
            const s = useStore.getState();
            if (s.currentProjectId != null && s.dashboardData) void s.loadDashboard(s.currentProjectId);
        });
    };
    const noteWrite = (kind: ListKind) => {
        writes.current[kind]++;
        recountCourse();
    };

    // The first read shows a spinner; a refresh keeps the lists on screen.
    const loadData = async (only?: ListKind) => {
        const kinds: ListKind[] = only ? [only] : ['questions', 'cards'];
        await Promise.all(kinds.map(kind => readList(kind)));
    };
    // A list the computer never answered for comes back by itself with it.
    useReloadOnReturn(failed.questions != null || failed.cards != null || fromHere.current.questions || fromHere.current.cards, () => loadData(), loading);
    const loadFirst = async () => {
        setLoading(true);
        await loadData();
        setLoading(false);
    };
    // The cards are rated and edited in other places while this panel stays open: a session over it,
    // the feed beside it, a phone. A run or an edit from the old list would undo that. Not during a
    // run of its own, which reads the list as it closes. Once per burst; a failed read keeps the list.
    const running = useRef(false);
    running.current = !!practising;
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const changed = () => {
            clearTimeout(timer);
            timer = setTimeout(() => { if (!running.current) void readList('cards', { quiet: true }); }, 250);
        };
        window.addEventListener(EVIDENCE_CHANGED, changed);
        window.addEventListener('focus', changed);
        return () => { clearTimeout(timer); window.removeEventListener(EVIDENCE_CHANGED, changed); window.removeEventListener('focus', changed); };
    }, [nodeId]);

    /** Writes a set, or with `join` follows the one already being written for this topic. */
    const generateQuestions = async (join = false) => {
        genAbortRef.current?.abort();
        const controller = new AbortController();
        genAbortRef.current = controller;
        setGenerating('questions');
        setThinkingChars(0);
        setProgressChars(0);
        setStep(null);
        try {
            // No review questions from other, fading topics (includeGhosts):
            // they were there to be credited by a quiz sitting, which is gone,
            // and in this list they would read as this topic's own questions.
            // Fading topics come back through the stream's own review round.
            await api.streamGenerateQuiz(
                nodeId, questionCount, questionType, false,
                (chars) => setProgressChars(chars),
                controller.signal,
                (chars) => setThinkingChars(chars),
                (phase, _waited, detail) => { const now = questionsStep(phase, detail); if (now && !controller.signal.aborted) setStep(now); },
                { joinOnly: join },
            );
            await loadData('questions');
            if (!join) addToast('success', t("Questions generated"));
            setShowQuizOptions(false);
        } catch (error: any) {
            // A detach (node switch / unmount) isn't a failure — the task keeps
            // running in the dock.
            if (controller.signal.aborted) { /* detached */ }
            // Over by the time it was joined, or it ended without a set: the list
            // has what there is, and the task bar says how the run went.
            else if (join) await loadData('questions');
            // A run that began and failed is a row in the task bar, with the way to fix it.
            else if (!error.inTaskBar) addToast('error', t("Your questions weren't made"), error.message);
        } finally {
            if (genAbortRef.current === controller) genAbortRef.current = null;
            if (!controller.signal.aborted) setGenerating(null);
        }
    };

    // Back on this panel while the topic's questions are still being written, by
    // this panel or by its mastery check: show how far they are.
    const writingTask = useStore(s => s.aiTasks.find(task => task.nodeId === nodeId
        && (task.kind === 'quiz' || task.kind === 'mastery_check')
        && (task.status === 'running' || task.status === 'queued'))?.id);
    useEffect(() => {
        if (writingTask && !genAbortRef.current) void generateQuestions(true);
        // Cards being written hold the one stream; joined when they are done.
    }, [writingTask, generating === 'cards']);

    const handleGenerateFlashcards = async () => {
        genAbortRef.current?.abort();
        const controller = new AbortController();
        genAbortRef.current = controller;
        setGenerating('cards');
        setThinkingChars(0);
        setProgressChars(0);
        try {
            await api.streamGenerateFlashcards(
                nodeId, 10,
                (chars) => setProgressChars(chars),
                (chars) => setThinkingChars(chars),
                controller.signal,
            );
            await loadData('cards');
            addToast('success', t("Flashcards generated!"));
        } catch (error: any) {
            if (!controller.signal.aborted && !error.inTaskBar) addToast('error', t("Your flashcards weren't made"), error.message);
        } finally {
            if (genAbortRef.current === controller) genAbortRef.current = null;
            if (!controller.signal.aborted) setGenerating(null);
        }
    };

    // What the section being written to is doing: "Thinking…" until the first
    // words arrive, then "Writing…".
    const generationStep = progressChars > 0 ? t("Writing…") : thinkingChars > 0 ? t("Thinking…") : t("Starting…");

    // Two sets can read the same: "5 questions", both titled after the topic.
    // Then each says when it was made, on its row, in its buttons' description
    // and in the delete question, so each names one set. A second set made in
    // the same minute is told apart by its place.
    const madeAt = useMemo(() => {
        const sameRow = new Map<string, Quiz[]>();
        for (const quiz of quizzes) {
            const named = quiz.title.trim().toLowerCase() !== topicTitle.trim().toLowerCase();
            const key = `${ownQuestions(quiz).length}|${named ? quiz.title.trim().toLowerCase() : ''}`;
            sameRow.set(key, [...(sameRow.get(key) ?? []), quiz]);
        }
        const out = new Map<number, string>();
        const format = new Intl.DateTimeFormat(uiLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        for (const group of sameRow.values()) {
            if (group.length < 2) continue;
            const taken = new Map<string, number>();
            for (const quiz of group) {
                const at = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(quiz.created_at) ? quiz.created_at : `${quiz.created_at.replace(' ', 'T')}Z`);
                const when = Number.isFinite(at) ? format.format(at) : '';
                const n = (taken.get(when) ?? 0) + 1;
                taken.set(when, n);
                out.set(quiz.id, n > 1 || !when ? `${when} (${num(n)})`.trim() : when);
            }
        }
        return out;
    }, [quizzes, topicTitle, num]);

    // A bin beside an eye is one slip away: both deletes ask first, as the
    // card editor's does.
    const handleDeleteQuiz = async (quiz: Quiz) => {
        const when = madeAt.get(quiz.id);
        const ok = await showConfirm({
            title: when
                ? t("Delete the {{count}} questions made {{when}}?", { count: ownQuestions(quiz).length, when })
                : t("Delete these {{count}} questions?", { count: ownQuestions(quiz).length }),
            message: t("You can bring them back from Recently deleted in Settings."),
            confirmLabel: t("Delete"),
            variant: 'danger',
        });
        if (!ok) return;
        const quizId = quiz.id;
        try {
            await api.deleteQuiz(quizId);
            noteWrite('questions');
            setQuizzes(prev => prev.filter(q => q.id !== quizId));
            addToast('success', t("Questions deleted"));
        } catch (error: any) {
            addToast('error', t("Could not delete the questions"), error.message);
        }
    };

    const handleDeleteFlashcard = async (id: number) => {
        const ok = await showConfirm({
            title: t("Delete this card?"),
            message: t("You can bring it back, with its review history, from Recently deleted in Settings."),
            confirmLabel: t("Delete"),
            variant: 'danger',
        });
        if (!ok) return;
        try {
            await api.deleteFlashcard(id);
            noteWrite('cards');
            setFlashcards(prev => prev.filter(f => f.id !== id));
            addToast('success', t("Flashcard deleted"));
        } catch (error: any) {
            addToast('error', t("The card wasn't deleted"), error.message);
        }
    };

    const bringPictureBack = async (node: number, ids: number[]) => {
        try {
            // One of them brings the whole picture back (server/softDelete.js).
            await api.restoreDeleted('flashcards', ids[0]);
            const back = (await api.getFlashcards(node)).filter(c => ids.includes(c.id));
            keepFlashcards(back);
        } catch (error: any) {
            addToast('error', t("Couldn't undo that"), error.message);
        }
    };

    const handleDeletePicture = async (cards: Flashcard[]) => {
        const ok = await showConfirm({
            title: t("Delete the {{count}} cards of this picture?", { count: cards.length }),
            message: t("You can bring them back, with their review history, from Recently deleted in Settings."),
            confirmLabel: t("Delete"),
            variant: 'danger',
        });
        if (!ok) return;
        try {
            const { ids } = await api.deleteCoverSet(cards[0].id);
            forgetFlashcards(ids);
            addToast('success', t("Cards deleted"), undefined, { label: t("Undo"), run: () => bringPictureBack(cards[0].node_id, ids) });
        } catch (error: any) {
            addToast('error', t("Could not delete the cards"), error.message);
        }
    };

    /** Rows already gone from the server — stop counting them here. */
    const forgetFlashcards = (ids: number[]) => {
        noteWrite('cards');
        setFlashcards(prev => prev.filter(f => !ids.includes(f.id)));
    };
    /** A saved card takes its row's place; one that is new goes last. */
    const keepFlashcards = (saved: Flashcard[]) => {
        noteWrite('cards');
        setFlashcards(prev => [
            ...prev.map(f => saved.find(s => s.id === f.id) ?? f),
            ...saved.filter(s => !prev.some(f => f.id === s.id)),
        ]);
    };
    // The run ends with its last card: left on, it would reopen by itself the
    // moment "More cards" wrote new ones.
    // A reported card is parked until it is fixed: Study does not show it and
    // a rating on it is refused, so the run leaves it out too.
    const askedNow = useAskedNow();
    const open = flashcards.filter(c => !isReportedCard(c));
    const runnable = open.filter(askedNow);
    // A run under way outlasts the computer: it lets go of what it cannot ask by itself.
    useEffect(() => {
        if (open.length === 0) setPractising(false);
    }, [open.length]);

    /** The run's cards as they are now. */
    const seen = useRef<Record<number, Flashcard>>({});
    /** Finished or stopped half way, by its own button or the dialog's: the cards rated in it are saved. */
    const endRun = () => {
        // What the run left, for a computer that cannot be asked now.
        const left = seen.current;
        setFlashcards(prev => prev.map(c => ({ ...c, ...left[c.id] })));
        setPractising(false);
        void loadData();
        recountCourse();
    };
    const run = practising && open.length > 0 && (
        <FlashcardView
            flashcards={runnable.length ? runnable : open}
            onSeen={now => { seen.current = now; }}
            onClose={endRun}
            onDelete={id => forgetFlashcards([id])}
        />
    );
    if (run && practising === 'panel') return run;

    if (loading) {
        return (
            <div className="flex items-center justify-center py-12 text-slate-500 dark:text-slate-400">
                <Loader2 className="w-5 h-5 animate-spin me-2" />
                {t("Loading...")}
            </div>
        );
    }

    // A section's heading with its one way to add more on the same line:
    // making more is reached for now and then, so it is a small button there
    // rather than a full-width bar above the list.
    // Under it, one line on where the section's items are used: a list you
    // can only view and delete reads as a dead end without it.
    const sectionHead = (id: string, title: string, action: ReactNode, use: string) => (
        <div className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id={id} className="text-sm font-semibold text-slate-700 dark:text-slate-200">{title}</h3>
                <div className="flex flex-wrap items-center gap-2">{action}</div>
            </div>
            <p className="text-sm text-slate-500 dark:text-slate-400">{use}</p>
        </div>
    );

    return (
        <div className="p-4 space-y-6">
            <section aria-labelledby={`questions-${nodeId}`} data-section="questions" className="space-y-3">
                {sectionHead(`questions-${nodeId}`, t("Questions"), (
                    <Button
                        size="sm"
                        variant="neutral"
                        onClick={() => setShowQuizOptions(v => !v)}
                        disabled={generating !== null}
                        aria-expanded={showQuizOptions}
                        icon={<Plus className="w-4 h-4" />}
                    >
                        {t("More questions")}
                    </Button>
                ), t("Study asks a few of these each day."))}

                {/* In place of the options: they cannot be changed until it is done. */}
                {generating === 'questions' && (
                    <div className="p-4 bg-surface border border-line rounded-xl space-y-3">
                        <div className="flex items-center gap-2 font-medium text-secondary">
                            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent-fg" aria-hidden="true" />
                            <p role="status">{step ? stepTitle(step) : generationStep}</p>
                        </div>
                        {step && <QuestionsProgress step={step} />}
                        <p className="text-sm text-muted">
                            {t("Each question is checked before you see it, and one that fails is replaced. You can leave and come back.")}
                        </p>
                    </div>
                )}

                {showQuizOptions && generating !== 'questions' && (
                    <div className="p-4 bg-slate-50 dark:bg-slate-900/40 rounded-xl space-y-4">
                        <Field label={t("Number of Questions")}>
                            {id => (
                                <TextInput
                                    id={id}
                                    type="number"
                                    min={1}
                                    max={20}
                                    value={questionCount}
                                    onChange={e => setQuestionCount(Math.max(1, Math.min(20, parseInt(e.target.value) || 5)))}
                                />
                            )}
                        </Field>

                        <Field label={t("Question Type")}>
                            {id => (
                                <Select
                                    id={id}
                                    value={questionType}
                                    onChange={v => setQuestionType(v as QuestionType)}
                                >
                                    <option value="both">{t("Multiple Choice & True/False")}</option>
                                    <option value="multiple_choice">{t("Multiple Choice Only (Pick 1 of 4)")}</option>
                                    <option value="true_false">{t("True/False Only")}</option>
                                    <option value="code">{t("Write code")}</option>
                                    <option value="sequence">{t("Put steps in order")}</option>
                                    <option value="assemble">{t("Build from pieces")}</option>
                                </Select>
                            )}
                        </Field>

                        <div className="flex gap-2">
                            <Button variant="quiet" onClick={() => setShowQuizOptions(false)}>
                                {t("Cancel")}
                            </Button>
                            <Button
                                variant="primary"
                                className="flex-1"
                                onClick={() => void generateQuestions()}
                                disabled={generating === 'cards'}
                            >
                                {t("Generate {{count}} questions", { count: questionCount })}
                            </Button>
                        </div>
                    </div>
                )}

                {failed.questions != null && (
                    <LoadFailed compact title={t("Couldn't load these questions")} waiting={t("Waiting for these questions")} error={failed.questions} onRetry={() => loadData('questions')} />
                )}
                {quizzes.length === 0 ? (
                    !showQuizOptions && generating !== 'questions' && failed.questions == null && <p className="text-sm text-slate-500 dark:text-slate-400">{t("No questions yet")}</p>
                ) : (
                    <ul className="space-y-2">
                        {quizzes.map(quiz => {
                            // A set is usually titled after its topic, which the
                            // panel's header already names: then the row is its size.
                            const named = quiz.title.trim().toLowerCase() !== topicTitle.trim().toLowerCase();
                            const when = madeAt.get(quiz.id);
                            // Both buttons are described by the row's own lines, so
                            // a screen reader hears which set they act on.
                            const rowText = [`set-${quiz.id}-size`, named && `set-${quiz.id}-title`, when && `set-${quiz.id}-made`].filter(Boolean).join(' ');
                            return (
                            <li
                                key={quiz.id}
                                className="flex items-center justify-between gap-2 p-3 bg-slate-50 dark:bg-slate-900/40 rounded-xl"
                            >
                                <div className="min-w-0 flex-1">
                                    <p id={`set-${quiz.id}-size`} className="font-medium text-slate-700 dark:text-slate-200">
                                        {t("{{length}} questions", { count: ownQuestions(quiz).length, length: ownQuestions(quiz).length })}
                                    </p>
                                    {named && (
                                        <p id={`set-${quiz.id}-title`} className="text-sm text-slate-500 dark:text-slate-400 mt-1 truncate">
                                            {quiz.title}
                                        </p>
                                    )}
                                    {when && (
                                        <p id={`set-${quiz.id}-made`} className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                                            {t("Made {{when}}", { when })}
                                        </p>
                                    )}
                                </div>
                                <div className="flex items-center gap-2 flex-shrink-0">
                                    {/* A word, not a bare eye beside the bin: learners did not know what the eye did. */}
                                    <Button size="sm" variant="quiet" onClick={() => setViewingQuiz(quiz)} aria-label={t("View questions")} aria-describedby={rowText} icon={<Eye className="w-4 h-4" />}>
                                        {t("View")}
                                    </Button>
                                    <IconButton size="sm" onClick={() => handleDeleteQuiz(quiz)} label={t("Delete these questions")} aria-describedby={rowText} icon={<Trash2 className="w-4 h-4" />} />
                                </div>
                            </li>
                            );
                        })}
                    </ul>
                )}
            </section>

            <section aria-labelledby={`cards-${nodeId}`} data-section="cards" className="space-y-3">
                {sectionHead(`cards-${nodeId}`, t("Cards"), (
                    <>
                        {/* Every card of the topic, due or not, once through:
                            Study serves only the due ones, and this is the run
                            before an exam. A small button beside More cards,
                            not a bar: it is reached for now and then, and the
                            panel's Study is the everyday door. */}
                        {runnable.length > 0 && (
                            <Button
                                size="sm"
                                variant="neutral"
                                icon={<RotateCcw className="w-4 h-4" />}
                                onClick={() => setPractising(runnable.some(c => c.covers) ? 'page' : 'panel')}
                            >
                                {t("Practise all")}
                            </Button>
                        )}
                        <span className="flex items-center gap-1">
                            <Button size="sm" variant="neutral" onClick={() => setWriting(true)} icon={<Plus className="w-4 h-4" />}>
                                {t("New card")}
                            </Button>
                            <IconButton
                                ref={cardMenuRef}
                                size="sm"
                                variant="neutral"
                                label={t("More cards")}
                                busy={generating === 'cards'}
                                onClick={() => setCardMenu(o => !o)}
                                onKeyDown={menuTriggerKeys(() => setCardMenu(true))}
                                aria-haspopup="menu"
                                aria-expanded={cardMenu}
                                icon={<ChevronDown className="w-4 h-4" />}
                            />
                        </span>
                        <MenuPopover open={cardMenu} onClose={() => setCardMenu(false)} anchorRef={cardMenuRef} label={t("More cards")} align="end">
                            {/* While questions are written the model is busy with them; a picture needs no model. */}
                            {generating === null && (
                                <MenuItem icon={<Layers className="w-4 h-4" />} onSelect={() => { setCardMenu(false); void handleGenerateFlashcards(); }}>{t("Generate cards about this topic")}</MenuItem>
                            )}
                            <MenuItem icon={<ImageIcon className="w-4 h-4" />} onSelect={() => { setCardMenu(false); setFromPicture(true); }}>{t("Make cards from a picture")}</MenuItem>
                        </MenuPopover>
                    </>
                ), runnable.length > 0
                    ? t("Study shows each card on the day it is due. Practise all goes through every one now.")
                    : t("Study shows each card on the day it is due."))}
                {generating === 'cards' && <p role="status" className="text-sm text-secondary">{generationStep}</p>}

                {failed.cards != null && (
                    <LoadFailed compact title={t("Couldn't load these cards")} waiting={t("Waiting for these cards")} error={failed.cards} onRetry={() => loadData('cards')} />
                )}
                {flashcards.length === 0 ? (
                    failed.cards == null && <p className="text-sm text-slate-500 dark:text-slate-400">{t("No flashcards yet")}</p>
                ) : (
                    // No inner scroll box and no height cap: the tab that
                    // hosts this is already `flex-1 overflow-auto`, so a
                    // 400px lid gave a stunted, separately-scrolling list
                    // with dead space under it however tall the panel was.
                    // One scroll region per screen — this list is content,
                    // and the panel scrolls it.
                    <ul className="space-y-2">
                        {cardRows(flashcards).map(({ card, picture }) => (
                            <li
                                key={card.id}
                                className="p-3 bg-slate-50 dark:bg-slate-900/40 rounded-xl group"
                            >
                                <div className="flex items-start justify-between gap-2">
                                    {/* Two lines, not one. Truncating to a
                                        single line made a set of cards that
                                        legitimately share an opening ("What
                                        are the boundary conditions for a…")
                                        render as identical rows — the words
                                        that tell them apart were exactly the
                                        ones cut off, so the list could not be
                                        used to find a card. */}
                                    <div className="min-w-0 flex-1 overflow-hidden">
                                        {picture ? (
                                            <button type="button" data-row title={t("Edit")} onClick={() => setEditingFlashcard(card)} className={cx('block w-full rounded-lg text-start', FOCUS_RING)}>
                                                <PictureRowText cards={picture} />
                                            </button>
                                        ) : <CardRowText card={card} />}
                                    </div>
                                    <div className="flex items-center gap-1 flex-shrink-0 transition-opacity can-hover:opacity-0 can-hover:group-hover:opacity-100 can-hover:focus-within:opacity-100">
                                        <IconButton size="sm" onClick={() => setEditingFlashcard(card)} label={t("Edit")} icon={<Pencil className="w-4 h-4" />} />
                                        <IconButton size="sm" onClick={() => (picture ? handleDeletePicture(picture) : handleDeleteFlashcard(card.id))} label={t("Delete")} icon={<Trash2 className="w-4 h-4" />} />
                                    </div>
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            {/* A set's questions with their key */}
            <Modal
                isOpen={!!viewingQuiz}
                onClose={() => setViewingQuiz(null)}
                title={viewingQuiz?.title || t("Questions")}
                footer={(
                    <Button onClick={() => setViewingQuiz(null)}>
                        {t("Close")}
                    </Button>
                )}
            >
                {/* The dialog's body is the one scroller; Close stays in its foot. */}
                <div className="space-y-4">
                    <p>{t("Correct answers:")}</p>
                    {(viewingQuiz ? ownQuestions(viewingQuiz) : []).map((q, idx) => (
                        <div key={idx} className="p-4 bg-slate-50 dark:bg-slate-900/40 rounded-xl">
                            <div className="flex items-start gap-3">
                                <span className="flex-shrink-0 w-6 h-6 rounded-full bg-accent/10 text-accent-fg flex items-center justify-center text-sm font-medium">
                                    {idx + 1}
                                </span>
                                <div className="flex-1 min-w-0">
                                    <div className="font-medium text-slate-700 dark:text-slate-200">
                                        <QuestionStem content={q.question} nodeId={viewingQuiz?.node_id} surface="quiz" media={q.media} mediaSize="review" />
                                    </div>

                                    {/* The key, shown as the answered question would look:
                                        the winning option painted, the solution highlighted,
                                        the steps in their right order. One rendering for every
                                        format, so a new one previews without a new branch. */}
                                    <div className="mt-2">
                                        <AnswerInput
                                            question={q}
                                            value={q.correct_answer}
                                            onChange={() => {}}
                                            result={{ correct: true, answer: q.correct_answer }}
                                        />
                                    </div>

                                    {q.explanation && (
                                        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400 italic">
                                            <MathText content={q.explanation} />
                                        </p>
                                    )}
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            </Modal>

            {writing && (
                <NewCard
                    places={[{ id: nodeId, title: topicTitle }]}
                    draftKey={`topic.${nodeId}`}
                    note={topicTitle}
                    onAdded={card => {
                        noteWrite('cards');
                        setFlashcards(prev => [...prev.filter(f => f.id !== card.id), card]);
                        wrote.current = true;
                    }}
                    onRemoved={id => forgetFlashcards([id])}
                    onClose={() => {
                        setWriting(false);
                        // The course's own counts, beside this panel on a wide screen.
                        if (wrote.current) refreshCourse().catch(() => { /* the next load of the page has them */ });
                        wrote.current = false;
                    }}
                />
            )}
            {editingFlashcard && (
                <FlashcardEditor
                    card={editingFlashcard}
                    onClose={() => setEditingFlashcard(null)}
                    onSaved={saved => keepFlashcards([saved])}
                    onDeleted={forgetFlashcards}
                />
            )}
            {run && <PictureRun onClose={endRun}>{run}</PictureRun>}
            {fromPicture && <CoverEditor nodeId={nodeId} topicTitle={topicTitle} onClose={() => setFromPicture(false)} onSaved={keepFlashcards} />}
        </div>
    );
}
