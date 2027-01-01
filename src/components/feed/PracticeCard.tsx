import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { isCancelledRefusal } from '../../cancelledRefusal';
import { useStore } from '../../store';
import { announce } from '../../utils/a11y';
import Markdown from '../Markdown';
import MathText from '../MathText';
import {
    fileToImageData, scanToBlob, imageDataToCanvas, orderCorners,
    type Point, type Quad,
} from '../../utils/scan/warp';
import { isUnreached } from '../../utils/serverReach';
import { FeedPracticeCard, PaperGrade, PaperUnreadPoint } from '../../types';
import {
    Camera, Check, Loader2, PenLine, RefreshCw, ScanLine, X, Eye, AlertTriangle,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button';
import TextLink from '../ui/TextLink';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { Explain } from '../ui/Disclosure';
import ReportItem, { ReportLink, ReportScope } from '../ui/ReportItem';
import { feedRowRef } from '../../utils/itemReports';
import UncheckedKeyNote from '../UncheckedKeyNote';
import { explainRegion } from '../../utils/lessonSelection';
import { serverText } from '../../utils/serverText';
import { useAnswerClock } from '../../hooks/useAnswerClock';
import { holdReload } from '../../utils/freshness';
import { failureText } from '../../utils/failureText';

interface Props {
    card: FeedPracticeCard;
    done: boolean;
    onDone: (key: string) => void;
}

/** Corner handles start inset from the frame — a page rarely fills the shot. */
const DEFAULT_INSET = 0.08;

type Phase = 'brief' | 'adjust' | 'grading' | 'result' | 'selfmark';

/**
 * "Now do it on paper."
 *
 * The one card in the feed that asks the learner to put the phone down. They
 * work the exercise by hand, photograph it, and the app perspective-corrects the
 * shot client-side (src/utils/scan/warp.ts) before a vision model reads it and
 * the main model marks it against the authored rubric.
 *
 * Two things here are deliberate and worth not "simplifying" later:
 *
 * 1. The camera is offered ONLY when the server reports a vision model it
 *    actually trusts. Otherwise the card leads with self-marking instead. An
 *    invitation to photograph work that will then be graded by a model that
 *    cannot see it produces a confident, fabricated grade — far worse than
 *    honestly saying "mark this yourself against the worked solution".
 *
 * 2. An unreadable photo does NOT consume the card or record a score. A bad
 *    shot is not a wrong answer, and charging the learner's mastery estimate for
 *    a lighting problem would teach them to distrust the whole system. The same
 *    holds for a photo that shows only part of the work: nothing is marked yet,
 *    and the card says which places it could not read (`unread`) and asks for a
 *    clearer photo of them. The server keeps what it read.
 */
export default function PracticeCard({ card, done, onDone }: Props) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const repairFeedVisual = useStore(s => s.repairFeedVisual);
    const keepUnread = useStore(s => s.keepUnread);
    // The exercise's time on screen, and its time to answer: up to the photo
    // of the work, or to opening the solution to mark it (`utils/answerClock.ts`).
    const clock = useAnswerClock(card.key);

    const [phase, setPhase] = useState<Phase>('brief');
    const [visionAvailable, setVisionAvailable] = useState<boolean | null>(null);
    const [source, setSource] = useState<ImageData | null>(null);
    const [quad, setQuad] = useState<Quad | null>(null);
    const [grade, setGrade] = useState<PaperGrade | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    // Why the last photo was not marked. Apart from `problem`: a send that failed
    // says nothing about the photo, so it is not shown over the unread points.
    const [photoWhy, setPhotoWhy] = useState<string | null>(null);
    const [unread, setUnread] = useState<PaperUnreadPoint[]>(card.unread ?? []);
    // The corners this photo was sent with when it could not be read, or null for
    // a photo not sent yet. While they stand, sending it again gets the same answer.
    const [refused, setRefused] = useState<Quad | null>(null);
    const [solution, setSolution] = useState<string | null>(null);
    const [selfMarked, setSelfMarked] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState(false);
    // The server's word on the mark, not the card's: a later audit can confirm
    // the exercise while the learner works it, and then the mark counts.
    const [unproven, setUnproven] = useState(false);
    // The photo and the ticks are on this page alone until they are sent.
    const holding = busy || (phase !== 'brief' && phase !== 'result');
    useEffect(() => (holding ? holdReload('paper-exercise') : undefined), [holding]);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const previewRef = useRef<HTMLDivElement>(null);
    const noticeRef = useRef<HTMLDivElement>(null);
    const submitRef = useRef<HTMLButtonElement>(null);
    const dragging = useRef<number | null>(null);

    // Ask once whether marking by photo is even possible here, so the primary
    // button is right the first time rather than failing after the learner has
    // already taken a picture.
    useEffect(() => {
        let alive = true;
        api.getPaperCapability()
            .then(cap => { if (alive) setVisionAvailable(cap.vision); })
            .catch(() => { if (alive) setVisionAvailable(false); });
        return () => { alive = false; };
    }, []);

    // The notice stands above the photo and the buttons below it, so on a phone
    // the answer to "Scan & submit" would be off screen.
    useEffect(() => { if (refused || problem) noticeRef.current?.focus(); }, [refused, problem]);

    // The button that opened the picker goes with the photo before it.
    useEffect(() => { if (source) submitRef.current?.focus({ preventScroll: true }); }, [source]);

    const totalWeight = useMemo(
        () => card.rubric.reduce((sum, r) => sum + (r.weight || 1), 0),
        [card.rubric],
    );

    // --- Capture ------------------------------------------------------------

    const onFilePicked = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        // Reset immediately: picking the SAME file twice (retake after a bad
        // scan) fires no change event unless the value is cleared.
        event.target.value = '';
        if (!file) return;

        setBusy(true);
        setProblem(null);
        setPhotoWhy(null);
        try {
            const image = await fileToImageData(file);
            clock.input();
            setSource(image);
            setRefused(null);
            const ix = image.width * DEFAULT_INSET;
            const iy = image.height * DEFAULT_INSET;
            setQuad([
                { x: ix, y: iy },
                { x: image.width - ix, y: iy },
                { x: image.width - ix, y: image.height - iy },
                { x: ix, y: image.height - iy },
            ]);
            setPhase('adjust');
        } catch (err: any) {
            console.error(err);
            setProblem(t("That photo couldn't be read. Take it again."));
        } finally {
            setBusy(false);
        }
    };

    // Draw the captured photo into the preview canvas whenever it changes.
    const canvasHostRef = useCallback((host: HTMLDivElement | null) => {
        if (!host || !source) return;
        host.replaceChildren(imageDataToCanvas(source));
        const canvas = host.firstElementChild as HTMLCanvasElement;
        canvas.style.width = '100%';
        canvas.style.height = 'auto';
        canvas.style.display = 'block';
        canvas.style.borderRadius = '0.5rem';
    }, [source]);

    // --- Corner dragging ----------------------------------------------------
    // Pointer events (not mouse/touch pairs) so one code path covers finger,
    // stylus and mouse — this is used on a phone far more than on a desktop.

    const pointToImage = (clientX: number, clientY: number): Point | null => {
        const host = previewRef.current;
        if (!host || !source) return null;
        const rect = host.getBoundingClientRect();
        const scale = source.width / rect.width;
        return {
            x: Math.max(0, Math.min(source.width, (clientX - rect.left) * scale)),
            y: Math.max(0, Math.min(source.height, (clientY - rect.top) * scale)),
        };
    };

    const onHandleDown = (index: number) => (e: React.PointerEvent) => {
        e.preventDefault();
        (e.target as Element).setPointerCapture(e.pointerId);
        dragging.current = index;
    };

    const onHandleMove = (e: React.PointerEvent) => {
        if (dragging.current === null || !quad) return;
        const point = pointToImage(e.clientX, e.clientY);
        if (!point) return;
        const next = [...quad] as Quad;
        next[dragging.current] = point;
        setQuad(next);
    };

    const onHandleUp = (e: React.PointerEvent) => {
        if (dragging.current === null) return;
        try { (e.target as Element).releasePointerCapture(e.pointerId); } catch { /* already released */ }
        dragging.current = null;
    };

    /** Nudge a corner with the keyboard — the handles must not be mouse-only. */
    const onHandleKey = (index: number) => (e: React.KeyboardEvent) => {
        if (!quad || !source) return;
        const step = e.shiftKey ? 20 : 4;
        const deltas: Record<string, [number, number]> = {
            ArrowLeft: [-step, 0], ArrowRight: [step, 0],
            ArrowUp: [0, -step], ArrowDown: [0, step],
        };
        const delta = deltas[e.key];
        if (!delta) return;
        e.preventDefault();
        const next = [...quad] as Quad;
        next[index] = {
            x: Math.max(0, Math.min(source.width, next[index].x + delta[0])),
            y: Math.max(0, Math.min(source.height, next[index].y + delta[1])),
        };
        setQuad(next);
    };

    // --- Submit -------------------------------------------------------------

    const submitScan = async () => {
        if (!source || !quad || busy) return;
        setBusy(true);
        setProblem(null);
        setPhotoWhy(null);
        setRefused(null);
        setPhase('grading');
        try {
            // Re-order before warping: nothing stops a learner dragging one
            // handle past another, and the resulting self-intersecting quad
            // warps to garbage without erroring. Sorting by angle turns a
            // bowtie back into the page outline they clearly meant.
            const blob = await scanToBlob(source, orderCorners(quad), card.mode);
            const result = await api.gradePaperAttempt(card.feedItemId, blob, clock.read());

            if (result.status === 'graded') {
                setGrade(result.grade);
                setUnproven(result.unproven === true);
                setPhase('result');
                onDone(card.key);
                return;
            }
            if (result.status === 'no_vision') {
                setVisionAvailable(false);
                setProblem(result.reason);
                setPhase('brief');
                return;
            }
            // 'unreadable' / 'error' — the exercise stays live and retakeable.
            if (result.status === 'unreadable') {
                const why = serverText({ error: result.reason, messageKey: result.messageKey }) ?? result.reason;
                setUnread(result.unread ?? []);
                keepUnread(card.key, result.unread ?? []);
                // The marker gave no reading of it: this same photo may be sent again.
                if (result.again) setProblem(why);
                else { setPhotoWhy(why); setRefused(quad); }
                announce(why);
            } else {
                setProblem(serverText(result) ?? null);
            }
            setPhase('adjust');
        } catch (err: any) {
            // "Not now" to the model question is an answer, not a problem.
            if (!isCancelledRefusal(err.message)) setProblem(isUnreached(err)
                ? t("Couldn't reach your computer, so this answer wasn't checked. Your photo is still here. Check your connection, then send it again.")
                : failureText(err, t("The photo wasn't marked. Try again.")));
            setPhase('adjust');
        } finally {
            setBusy(false);
        }
    };

    const openSelfMark = async () => {
        setBusy(true);
        setProblem(null);
        try {
            if (!source) clock.input();
            const { referenceSolution } = await api.getPaperSolution(card.feedItemId);
            setSolution(referenceSolution);
            setPhase('selfmark');
        } catch (err: any) {
            if (!isCancelledRefusal(err.message)) setProblem(failureText(err, t("Couldn't open the solution. Try again.")));
        } finally {
            setBusy(false);
        }
    };

    const submitSelfMark = async () => {
        if (busy) return;
        setBusy(true);
        try {
            const result = await api.selfGradePaperAttempt(card.feedItemId, selfMarked.size, clock.read());
            // The exercise went (or was marked elsewhere) while this one was
            // open: nothing was recorded, so the card must not say it was.
            if (result.status === 'error') {
                setProblem(serverText(result) ?? null);
                return;
            }
            setUnproven(result.unproven === true);
            onDone(card.key);
            setPhase('result');
            announce(t("Recorded. Compare your working against the solution above — the gaps you found are what to practise next."));
        } catch (err: any) {
            setProblem(failureText(err, t("That wasn't saved. Try again.")));
        } finally {
            setBusy(false);
        }
    };

    const toggleSelfPoint = (id: string) => {
        setSelfMarked(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    };

    // --- Render -------------------------------------------------------------

    // Where to point the camera. The rubric's own wording stands in only when no
    // place was given: "the value of y is right" reads as a verdict.
    const places = [...new Set(card.rubric.flatMap(({ id, point }) => unread.filter(u => u.id === id).map(u => u.comment || point)))];
    const sentAsIs = refused !== null && refused === quad;
    // What the last photo did not show is said until another one is chosen.
    const aboutPhoto = !problem && !done && (phase === 'brief' || (phase === 'adjust' && refused !== null));
    const askAgain = aboutPhoto && unread.length > 0 && visionAvailable !== false;
    const placeList = (
        <ul className="space-y-2 font-medium text-strong">
            {places.map(place => <li key={place}><MathText content={place} /></li>)}
        </ul>
    );
    const retake = (
        <Button key="retake" variant={sentAsIs ? 'primary' : undefined} onClick={() => fileInputRef.current?.click()} disabled={busy}>
            {t("Retake photo")}
        </Button>
    );

    const modeLabel = card.mode === 'document' ? t("Written work") : t("Drawing / construction");

    return (
        // No FeedCardShell here. This is a CHAPTER card — ChapterGroup already
        // draws the rounded border, the accent bar down the left, the background
        // and the project/topic header. Wrapping it in the shell as well nested a
        // bordered card with its own accent bar inside the chapter's, and
        // repeated the topic title. The shell is for STANDALONE cards
        // (flashcard, recall); QuestionCard's `inChapter` prop exists for the
        // same reason. Nor a frame of its own, nor one round a part of it: the
        // chapter is the box, and its hairline parts this from its neighbours.
        // The one outline inside it is an `Explain` the reader has opened.
        //
        // One item: the flag in the header and the line under a marked
        // result open the same dialog.
        <ReportScope>
            {/* Explain on the brief's words (`SelectionExplain`); before the
                result the model is told not to solve it. Worked on paper and
                marked on its rubric, the exercise is not one answer a look-up
                can give away, so nothing is taken out of its marks. */}
            <div data-explainable=""
                {...explainRegion(card.nodeId, card.nodeTitle, 'question', { unanswered: phase !== 'result' })}>
                {/* When the end group is too wide for the label, it takes the row
                    above it (reverse rows, so cross-end is the top). */}
                <div className="flex flex-wrap-reverse items-end justify-between gap-x-3 gap-y-2 mb-3">
                    <p className="flex items-center gap-1.5 text-2xs font-semibold text-accent-fg">
                        <PenLine className="w-3.5 h-3.5" aria-hidden="true" />
                        {t("On paper · {{modeLabel}}", { modeLabel })}
                    </p>
                    <div className="ms-auto flex items-center gap-2 shrink-0">
                        <span className="text-2xs font-medium px-2 py-0.5 rounded-full bg-accent/10 text-accent-fg whitespace-nowrap">
                            {t("{{totalWeight}} marks", { count: totalWeight, totalWeight })}
                        </span>
                        {done && <Check className="w-4 h-4 text-emerald-500" aria-label={t("Completed")} />}
                        <ReportItem
                            itemRef={feedRowRef(card.feedItemId)}
                            surface="paper"
                            inStream
                            onReported={() => onDone(card.key)}
                            className="-my-1.5"
                        />
                    </div>
                </div>

                <div className="prose prose-slate dark:prose-invert max-w-none prose-sm sm:prose-base">
                    {/* The brief is the only part of this card that lives in the
                        cached row, so it is the only one whose repair can be
                        written back. `autoBuild` stays off for the same reason the
                        lesson card keeps it off: nothing compiles mid-scroll. */}
                    <Markdown
                        content={card.brief}
                        nodeId={card.nodeId}
                        surface="feed-practice"
                        autoBuild={false}
                        onRepaired={(original, repaired) => repairFeedVisual(card.key, original, repaired)}
                    />
                </div>

                {card.materials && (
                    <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
                        <span className="font-medium">{t("You'll need:")}</span> <MathText content={card.materials} />
                    </p>
                )}

                {card.unchecked && phase !== 'result' && <UncheckedKeyNote subject="paper" className="mt-3" />}

                {/* Collapsed by default, and the prompt forbids answers inside a
                    rubric point (AI_PROMPTS.paper_exercise rule 4b).
                    Both matter, and the prompt is the real fix: a model left to its
                    own devices writes "correctly calculates 0.277°" as a criterion,
                    which hands over the answer to an exercise the learner has not
                    started. Withholding reference_solution is pointless if the
                    marking scheme restates it. `Explain` is a native <details>, so the disclosure is
                    keyboard- and screen-reader-correct for free. */}
                {phase !== 'result' && (
                    <Explain className="mt-4" summary={<>
                        {t("What you'll be marked on")}
                        {' '}
                        <span className="font-normal text-muted">
                            {t("({{length}} points)", { count: card.rubric.length, length: card.rubric.length })}
                        </span>
                    </>}>
                        <ul className="space-y-1.5">
                            {card.rubric.map(point => (
                                <li key={point.id} className="flex gap-2 text-sm text-slate-600 dark:text-slate-300">
                                    <span className="text-slate-500 dark:text-slate-400 shrink-0">•</span>
                                    <span><MathText content={point.point} />{point.weight > 1 && <span className="text-slate-500 dark:text-slate-400"> {t("({{weight}} marks)", { count: point.weight, weight: point.weight })}</span>}</span>
                                </li>
                            ))}
                        </ul>
                    </Explain>
                )}

                <div ref={noticeRef} tabIndex={-1} className="outline-none">
                    {(problem || askAgain || (aboutPhoto && photoWhy)) && (
                        <div className="mt-4 flex gap-2">
                            <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" aria-hidden="true" />
                            <div className="min-w-0 text-sm">
                                <p className="text-warning">{problem ?? photoWhy ?? t("Part of your work could not be read, so it is not marked yet.")}</p>
                                {askAgain && (
                                    <>
                                        <div className="mt-2">{placeList}</div>
                                        <p className="mt-2 text-secondary">{t("Take a clearer photo of that part. The rest is read and kept.")}</p>
                                    </>
                                )}
                            </div>
                        </div>
                    )}
                </div>

                {/* --- Phase: brief ------------------------------------------------ */}
                {/* Mounted in every phase: "Retake" in the adjust phase opens
                    this picker too, and a picker that only exists in the brief
                    phase is gone by then. */}
                <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={onFilePicked}
                    className="hidden"
                    aria-hidden="true"
                    tabIndex={-1}
                />
                {phase === 'brief' && !done && (
                    <div className="mt-4 flex flex-wrap gap-2">
                        {visionAvailable !== false && (
                            <Button
                                variant="primary"
                                onClick={() => fileInputRef.current?.click()}
                                busy={busy || visionAvailable === null}
                                icon={<Camera className="w-4 h-4" aria-hidden="true" />}
                            >
                                {t("Photograph my work")}
                            </Button>
                        )}
                        <Button onClick={openSelfMark} disabled={busy} icon={<Eye className="w-4 h-4" aria-hidden="true" />}>
                            {visionAvailable === false ? t("Show solution & mark it myself") : t("Mark it myself")}
                        </Button>
                    </div>
                )}

                {visionAvailable === false && phase === 'brief' && (
                    <p className="mt-2 text-2xs text-slate-500 dark:text-slate-400">
                        {t("No vision model is configured, so photos can't be marked automatically. Set one under Settings → AI & Models to turn this on.")}{' '}
                        <TextLink name="ai-settings" onClick={() => navigate('/settings#ai')}>{t("Open AI settings")}</TextLink>
                    </p>
                )}

                {/* --- Phase: adjust corners --------------------------------------- */}
                {phase === 'adjust' && source && quad && (
                    <div className="mt-4">
                        {!refused && (
                            <div className="mb-2 space-y-2 text-sm text-secondary">
                                {/* A close-up has no page corners, and must still say what it is of. */}
                                {unread.length > 0 && <div><p>{t("Still to read:")}</p>{placeList}</div>}
                                <p>
                                    {unread.length > 0
                                        ? t("Drag the four corners around that part. The rest is read and kept.")
                                        : t("Drag the four corners onto the corners of your page.")}
                                </p>
                            </div>
                        )}
                        {/* The photo is not mirrored in right to left: its corners are
                            placed, and moved by arrow keys, in its own left-to-right space. */}
                        <div
                            ref={previewRef}
                            dir="ltr"
                            className="relative touch-none select-none"
                            onPointerMove={onHandleMove}
                            onPointerUp={onHandleUp}
                            onPointerCancel={onHandleUp}
                        >
                            <div ref={canvasHostRef} />
                            <svg
                                className="absolute inset-0 w-full h-full pointer-events-none"
                                viewBox={`0 0 ${source.width} ${source.height}`}
                                preserveAspectRatio="none"
                                aria-hidden="true"
                            >
                                <polygon
                                    points={quad.map(p => `${p.x},${p.y}`).join(' ')}
                                    fill="rgb(var(--accent-rgb) / 0.15)"
                                    stroke="rgb(var(--accent-rgb))"
                                    strokeWidth={Math.max(2, source.width / 300)}
                                />
                            </svg>
                            {quad.map((point, index) => (
                                <button data-handle
                                    key={index}
                                    onPointerDown={onHandleDown(index)}
                                    onKeyDown={onHandleKey(index)}
                                    aria-label={t("Corner {{n}} — drag or use arrow keys", { n: index + 1 })}
                                    // White in BOTH themes on purpose: this handle sits on top of
                                    // the learner's photo, not on an app surface, and a photo of a
                                    // page is bright regardless of what theme the app is in.
                                    className="absolute w-8 h-8 -ms-4 -mt-4 rounded-full bg-white dark:bg-white border-2 border-accent shadow-md touch-none focus:outline-none focus:ring-2 focus:ring-accent focus:ring-offset-1"
                                    style={{
                                        left: `${(point.x / source.width) * 100}%`,
                                        top: `${(point.y / source.height) * 100}%`,
                                    }}
                                />
                            ))}
                        </div>
                        {/* Clear of the lower corner handles, which hang below the photo. */}
                        <div className="mt-6 flex flex-wrap gap-2">
                            {refused && retake}
                            <Button ref={submitRef} variant={sentAsIs ? undefined : 'primary'} onClick={submitScan} disabled={busy || sentAsIs}>
                                {t("Scan & submit")}
                            </Button>
                            {!refused && retake}
                            <Button variant="quiet" onClick={() => { setPhase('brief'); setSource(null); setQuad(null); setProblem(null); }}>
                                {t("Cancel")}
                            </Button>
                        </div>
                    </div>
                )}

                {/* --- Phase: grading --------------------------------------------- */}
                {phase === 'grading' && (
                    <div className="mt-4 flex items-center gap-3 text-sm text-slate-600 dark:text-slate-300">
                        <Loader2 className="w-4 h-4 animate-spin text-accent-fg" />
                        <span>{t("Reading your working, then marking it — this takes a moment.")}</span>
                    </div>
                )}

                {/* --- Phase: self-mark ------------------------------------------- */}
                {/* Stays on screen after Record: the "Recorded" line below points
                    back to it. */}
                {(phase === 'selfmark' || (phase === 'result' && !grade && solution !== null)) && (
                    <div className="mt-4 border-t border-hairline pt-4">
                        <p className="text-xs font-semibold text-slate-700 dark:text-slate-200 mb-2">{t("Worked solution")}</p>
                        <div className="prose prose-slate dark:prose-invert max-w-none prose-sm">
                            {/* Fetched on demand, never cached in the card, so a
                                repair here has no row to persist into — surface
                                and node are carried for a feedback report only. */}
                            <Markdown content={solution || ''} nodeId={card.nodeId} surface="paper-solution" autoBuild={false} />
                        </div>
                    </div>
                )}
                {phase === 'selfmark' && (
                    <div>
                        <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
                            {/* An unchecked exercise's ticks tune nothing: its mark writes no evidence. */}
                            {card.unchecked
                                ? t("Tick each point your paper actually shows.")
                                : t("Tick each point your paper actually shows. Be honest — this only tunes what the app teaches you next.")}
                        </p>
                        <ul className="mt-2 space-y-1.5">
                            {card.rubric.map(point => {
                                const ticked = selfMarked.has(point.id);
                                return (
                                    <li key={point.id}>
                                        <button data-row="rubric-point"
                                            onClick={() => toggleSelfPoint(point.id)}
                                            aria-pressed={ticked}
                                            className="w-full flex items-start gap-2 text-start p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700/40"
                                        >
                                            <span className={`mt-0.5 w-4 h-4 rounded border shrink-0 flex items-center justify-center ${ticked
                                                ? 'bg-accent border-accent'
                                                : 'border-slate-300 dark:border-slate-600'}`}>
                                                {ticked && <Check className="w-3 h-3 text-white" />}
                                            </span>
                                            <span className="text-xs text-slate-700 dark:text-slate-200"><MathText content={point.point} /></span>
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                        <div className="mt-3 flex gap-2">
                            <Button variant="primary" onClick={submitSelfMark} busy={busy}>
                                {t("Record {{size}} of {{length}}", { size: selfMarked.size, length: card.rubric.length })}
                            </Button>
                            <Button variant="quiet" onClick={() => setPhase('brief')}>
                                {t("Back")}
                            </Button>
                        </div>
                    </div>
                )}

                {/* --- Phase: result ---------------------------------------------- */}
                {phase === 'result' && grade && (
                    <div className="mt-4">
                        <div className="flex items-baseline gap-2 mb-3">
                            <span className="text-2xl font-bold text-slate-900 dark:text-white">
                                {grade.score}<span className="text-slate-500 dark:text-slate-400">/{grade.total}</span>
                            </span>
                            <span className="text-sm text-slate-500 dark:text-slate-400">{t("on your paper")}</span>
                        </div>
                        {unproven && <UncheckedKeyNote subject="paper-marked" className="mb-3" />}
                        <ul className="space-y-2">
                            {grade.results.map(result => (
                                <li key={result.id} className="flex gap-2">
                                    {result.met
                                        ? <Check className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" aria-label={t("Met")} />
                                        : <X className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" aria-label={t("Not met")} />}
                                    <div className="min-w-0">
                                        <p className="text-xs font-medium text-slate-700 dark:text-slate-200"><MathText content={result.point} /></p>
                                        {result.comment && (
                                            <p className="text-sm text-slate-500 dark:text-slate-400"><MathText content={result.comment} /></p>
                                        )}
                                    </div>
                                </li>
                            ))}
                        </ul>
                        {/* A point the marker said is not met: the learner may
                            know better. Self-marked work (no `grade`) asks
                            nothing; the learner was the marker. */}
                        {grade.results.some(r => !r.met) && <ReportLink className="mt-3" />}
                        {grade.feedback && (
                            <div className="mt-3 prose prose-slate dark:prose-invert max-w-none prose-sm">
                                <Markdown content={grade.feedback} nodeId={card.nodeId} surface="paper-feedback" autoBuild={false} />
                            </div>
                        )}
                        {grade.nextAction && (
                            <p className="mt-3 text-xs text-slate-700 dark:text-slate-200">
                                <span className="font-medium">{t("Next:")}</span> <MathText content={grade.nextAction} />
                            </p>
                        )}
                    </div>
                )}

                {phase === 'result' && !grade && unproven && <UncheckedKeyNote subject="paper-marked" className="mt-4" />}
                {phase === 'result' && !grade && (
                    <p className={`${unproven ? 'mt-2' : 'mt-4'} text-sm text-slate-600 dark:text-slate-300`}>
                        {t("Recorded. Compare your working against the solution above — the gaps you found are what to practise next.")}
                    </p>
                )}
            </div>
        </ReportScope>
    );
}
