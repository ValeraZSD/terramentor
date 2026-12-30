/**
 * The screen of ONE creation run: the course as lights that come on, on the
 * learner's own globe, while it is written (`CreationGlobe`), over whatever page
 * the reader is on. Opened from the New course form, the task dock, a project card
 * or the header; closing it never stops the run (the dock keeps showing it), and a
 * second run has a screen of its own.
 *
 * The picture fills the window. Over it stand only:
 *
 *  - the corners: Outline (what is written and done, to be read: `RunDetails`),
 *    Stop, which asks first, and the ✕, which stops nothing;
 *  - the block at the bottom: the course's name, what is being written now, one
 *    bar, the count with the time left, and the way on (`runFoot`). It keeps
 *    one height, so the planet above it never has to be laid out again.
 *
 * One count: the block says how many topics the globe SHOWS as written
 * (`landed`), not what the run reported, so the two change in the same frame.
 * The word "ready" waits for the last topics to land (`said`) the same way.
 *
 * The picture says nothing to a screen reader: the phases stand beside it as a
 * list. Everyone sees that list where there is no map to show: a connection that
 * gives topics no places, a globe that cannot be drawn, a window without room.
 *
 * The screen comes in whole over the form it was started from: ground, words and
 * buttons in one fade. Leaving for the course, the words go at the press, the
 * course's page is made ready behind the planet, which then comes a little nearer
 * and lets it through. Every other way out is a short fade.
 */
import { type CSSProperties, lazy, type ReactNode, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CheckCircle2, Circle, CircleDashed, CirclePause, ExternalLink, ListTree, Loader2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { useAccentVars } from '../../hooks/useAccentVars';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { useElementHeight, useElementWidth } from '../../hooks/useElementWidth';
import { usePhoneNav } from '../../hooks/usePhoneNav';
import { BASE_ROOT_PX, useRootFontSize } from '../../hooks/useRootFontSize';
import { useStudyClock } from '../../hooks/useStudyClock';
import { withModel } from '../../api';
import { isDarkTheme, useStore } from '../../store';
import { motionReduced } from '../../utils/accessibility';
import { isolate, isRtl } from '../../utils/direction';
import { addCreditUrl, failureFix, settingsKey, tooLong, failureIsCalm } from '../../utils/failureCause';
import { checkFreshness } from '../../utils/freshness';
import { confirmUnreachable } from '../../utils/serverReach';
import { ErrorBoundary } from '../ErrorBoundary';
import { isChunkLoadError } from '../RouteChunk';
import { Button, ButtonLink, IconButton } from '../ui/Button';
import OwnLine from '../ui/OwnLine';
import ProgressBar from '../ui/ProgressBar';
import { cx } from '../ui/vocabulary';
import type { GlobeLook } from './CreationGlobe';
import { ChangeParts, useLeftOut } from './LeftOutParts';
import { stoppedWords, useRunProgress } from './CreationProgress';
import PartsQuestion, { untilTime } from './PartsQuestion';
import RunDetails from './RunDetails';
import { globeInk } from './globe/globeInk';
import { foldScene, type PhaseStand, phaseStands, type SceneFrame, type SceneMemory } from './sceneState';
import { useFirstLesson } from './useFirstLesson';
import {
    type CreationRun, canRetry, cancelCreationRun, closeCreationView, continueCreationRun,
    footOffersStudy, isRunLive, leaveToSetUp, reopenFormFrom, retryCreationRun, runFoot, takeOpening, useCreationRuns,
} from './creationRuns';

/** The library's globe is a good deal of code: it comes on its own, and the page is watched on without it. */
const loadGlobe = () => import('./CreationGlobe');
const CreationGlobe = lazy(loadGlobe);

/** Whether this computer is set up to give topics their places by meaning, as it last said. */
let setUp: boolean | null = null;
/** Whether the model for it answered when it was last asked: one that does not would have the globe come only to go again. */
let answered = true;
/** Courses the globe has shown. One failed answer, while the model is busy, does not take it from them. */
const shown = new Set<number>();
const givesPlaces = (course: number | null) => setUp && (answered || (course !== null && shown.has(course)));
let asking: Promise<void> | null = null;
const readSetUp = (): Promise<void> => api.getEmbeddingStatus({ probe: false }).then(s => { setUp = s.config.enabled && s.config.vecAvailable && !s.refused; }, () => { });
/** With `probe` the model itself is asked, by one request at a time, and never while places are switched off. */
const askForPlaces = (probe: boolean): Promise<void> => {
    if (!probe) return readSetUp();
    return asking ??= readSetUp().then(() => {
        if (setUp) return api.getEmbeddingStatus({ probe }).then(s => { answered = s.probe?.ok !== false; }, () => { answered = false; });
    }).finally(() => { asking = null; });
};
/** Asked, and the globe's code fetched, while the form that opens this screen is on show. */
export const prepareRunView = () => askForPlaces(false).then(() => {
    if (!setUp) return;
    void loadGlobe().catch(() => { });
    void askForPlaces(true);
});

/** `pressed`: the words have begun to go and the page under it is still the old
 *  one. From `waiting` on it is no dialog any more: the next page is opened.
 *  `passing`: the planet lets that page through. `fading`: closed. */
type Going = 'open' | 'pressed' | 'waiting' | 'passing' | 'fading';

const FADE_MS = 220;
/** The planet comes nearer, and lets the course's page through, in this long. */
const PASS_MS = 380;
/** How long the planet is held for the next page. */
const READY_MS = 1800;
/** The words are seen to go before the next page is made: making it can hold the browser up. */
const PRESS_MS = 110;
/** The screen has come in after 0.2 s; a browser that never says so is not waited for. */
const COVER_MS = 400;
/** Less room than this above the words holds no planet: the list is shown. */
const LEAST_ROOM = 130;
/** A window lower than this and at least this wide has the words beside the planet, not under it. */
const LOW = 480;
const WIDE = 640;
/** In widths of the standard text size. */
const NARROW = 280;
/** A window being resized: the picture is made again once it rests. */
const RESIZE_MS = 150;
/** Stands in a phrase for the name, which is drawn as an element of its own. */
const NAME = '\uFFFC';

const box = (r: DOMRect) => ({ x: r.left, y: r.top, w: r.width, h: r.height });

/** Follows a value once it has rested for a moment. */
function useSettled(value: string, ms: number): string {
    const [settled, setSettled] = useState(value);
    useEffect(() => {
        if (value === settled) return;
        const id = window.setTimeout(() => setSettled(value), ms);
        return () => window.clearTimeout(id);
    }, [value, settled, ms]);
    return settled;
}

/** The size in one word; the first one there is counts at once. */
function useSettledSize(width: number, height: number): string {
    const now = [width, height].join('x');
    const settled = useSettled(now, RESIZE_MS);
    const measured = useRef(false);
    if (settled === now && width > 0 && height > 0) measured.current = true;
    return measured.current ? settled : now;
}

export default function CreationRunView() {
    const viewing = useCreationRuns(s => s.viewing);
    const run = useCreationRuns(s => (s.viewing ? s.runs[s.viewing] : undefined));
    return viewing && run ? <RunScreen key={viewing} run={run} /> : null;
}

function RunScreen({ run }: { run: CreationRun }) {
    const { t, i18n } = useTranslation();
    const navigate = useAppNavigate();
    const openProject = useStore(s => s.openProject);
    const studyProject = useStore(s => s.studyProject);
    const showConfirm = useStore(s => s.showConfirm);
    const addToast = useStore(s => s.addToast);
    const dark = isDarkTheme(useStore(s => s.theme));
    // A run met on another device, or after a reload, came without its colour.
    const ofCourse = useStore(s => s.projects.find(p => p.id === run.projectId)?.color);
    const accent = useAccentVars(run.color || ofCourse);
    const phone = usePhoneNav();
    const em = useRootFontSize() / BASE_ROOT_PX;

    const progress = useRunProgress(run);
    const { fmt } = progress;
    const live = isRunLive(run);
    // Asked only where a foot can offer Study: a course, live or finished.
    const firstLesson = useFirstLesson(run?.projectId ?? null, footOffersStudy(run));

    // ---- the scene's memory of this run: when each thing came
    const openedAt = useRef(performance.now());
    const memory = useRef<SceneMemory | null>(null);
    const folded = useRef<CreationRun | null>(null);
    const [frame, setFrame] = useState<SceneFrame>({ landed: 0, said: false, begun: false });
    if (folded.current !== run) {
        // Second 0 is the first picture: what comes while it is being made is there with it.
        const seconds = frame.begun ? Math.max(0, (performance.now() - openedAt.current) / 1000) : 0;
        memory.current = foldScene(memory.current, run, seconds);
        folded.current = run;
    }
    const m = memory.current!;

    // ---- the learner's own globe, or the plain list
    const pageTint = useStore(s => s.pageTint);
    /** Whether the course can be shown on it. Null while it is being asked. */
    const [mapped, setMapped] = useState(() => givesPlaces(run.projectId));
    /** A globe is drawn, and not the list. */
    const onGlobe = useRef(false);
    /** A part of this course has its place on it: a planet without one has not shown the course. */
    const placed = useRef(false);
    /** The globe said there is no map after all. */
    const unmapped = useRef(false);
    // Asked once, as the screen opens.
    useEffect(() => {
        let gone = false;
        // A globe that stands is told so by the server itself, and gives way to the list as it comes.
        const course = run.projectId;
        void askForPlaces(course === null || !shown.has(course)).then(() => {
            // The course may have got its number, and its places, since the question went out.
            const gives = givesPlaces(folded.current?.projectId ?? course) ?? false;
            if (!gone && !unmapped.current && (gives || !placed.current)) setMapped(gives);
        });
        return () => { gone = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const root = useRef<HTMLDivElement>(null);
    const width = useElementWidth(root);
    const height = useElementHeight(root);
    /** Large letters on a small screen: names no longer fit on the land, and one button gives up its word. */
    const narrow = width > 0 && width / em < NARROW;
    const beside = height > 0 && height / em < LOW && width / em >= WIDE;
    const tight = height > 0 && height < 700;
    // A long failure needs more room than the block keeps: the planet gives it in
    // steps, so a word more or less changes nothing.
    const [{ extra }, setExtra] = useState({ extra: 0, for: '' });
    const sized = useSettledSize(width, height);
    const shape = [sized, phone, tight, beside, em, i18n.language].join('|');
    const envKey = [pageTint, shape, extra, dark, accent?.['--accent-rgb' as keyof CSSProperties], motionReduced(), Math.min(window.devicePixelRatio || 1, 2)].join('|');
    const accentRgb = useMemo(() => {
        const own = String(accent?.['--accent-rgb' as keyof CSSProperties] ?? '').trim();
        const v = (own || getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb')).trim().split(/[\s,]+/).map(Number);
        return [v[0] / 255, v[1] / 255, v[2] / 255] as [number, number, number];
    }, [accent]);
    // The page's tint is in the globe's colours, which are read off the document.
    const ink = useMemo(() => globeInk(dark), [dark, pageTint]); // eslint-disable-line react-hooks/exhaustive-deps
    /** The layout that had no room for a picture; another one is asked again. */
    const [noRoom, setNoRoom] = useState<string | null>(null);
    const pictured = mapped !== false && !narrow && noRoom !== envKey;
    /** The window and the buttons in it whose words together are wider than it: the Outline's goes, as on a narrow one. */
    const [crowded, setCrowded] = useState('');
    const head = useRef<HTMLDivElement>(null);
    const buttons = [width, em, i18n.language, phone, run.status].join('|');
    useLayoutEffect(() => {
        const row = head.current;
        if (row && row.scrollWidth > row.clientWidth) setCrowded(buttons);
    }, [buttons]);
    const wordless = narrow || crowded === buttons;
    /** The list stood here: a picture that comes later takes up where the run is, and nothing arrives a second time. */
    const listed = useRef(false);
    useEffect(() => {
        if (pictured) return;
        listed.current = true;
        onGlobe.current = placed.current = false;
        setFrame({ landed: m.done, said: m.end === 'complete', begun: true });
    }, [pictured, m.done, m.end]);
    // Until the first picture is drawn the words say what the run says.
    const drawn = pictured && onGlobe.current && frame.begun;
    const landed = drawn ? frame.landed : m.done;
    const said = drawn ? frame.said : m.end === 'complete';
    /** Written to the end, and the last topics still on their way to their places. */
    const landing = run.status === 'complete' && !said;

    // ---- opening: the form this screen was started from goes when it is covered
    const opening = useRef(takeOpening(run.key));
    const [covered, setCovered] = useState(false);
    useEffect(() => {
        if (covered) { opening.current?.covered?.(); return; }
        const id = window.setTimeout(() => setCovered(true), COVER_MS);
        return () => window.clearTimeout(id);
    }, [covered]);
    const gone = useRef(false);
    useEffect(() => {
        gone.current = false;
        return () => {
            gone.current = true;
            // Not when React only takes the screen down to put it up again (StrictMode).
            const { covered: letGo } = opening.current ?? {};
            window.setTimeout(() => { if (gone.current) letGo?.(); });
        };
    }, []);

    // ---- leaving
    const [going, setGoing] = useState<Going>('open');
    const [details, setDetails] = useState(false);
    /** The parts the run asks about, open: by itself once the screen stands there, and from its button. */
    const [choosing, setChoosing] = useState(true);
    const { question } = run;
    useEffect(() => { if (question?.id) setChoosing(true); }, [question?.id]);
    const open = going === 'open';
    const held = open || going === 'pressed';
    const ahead = useRef<{ go: () => void; ready: () => boolean } | null>(null);
    const titleId = useId();
    // The first way out taken is the one it goes by.
    const leave = useCallback((how: Going) => { setDetails(false); setGoing(was => was === 'open' ? how : was); }, []);
    const close = useCallback(() => leave('fading'), [leave]);
    useDialogFocus(held, root, { onEscape: close, onBack: close });
    // Watching a course being written is not studying it.
    useStudyClock(null, { enabled: held, layer: 'dialog' });
    useEffect(() => {
        if (going === 'fading' || going === 'passing') {
            const id = window.setTimeout(closeCreationView, going === 'passing' ? PASS_MS : FADE_MS);
            return () => window.clearTimeout(id);
        }
        if (going !== 'pressed' && going !== 'waiting') return;
        // The next page is let through when it stands there with its content,
        // not with its spinner.
        const from = performance.now();
        let id = requestAnimationFrame(function look() {
            if (going === 'pressed' && performance.now() - from >= PRESS_MS) {
                setGoing('waiting');
                ahead.current?.go();
            } else if (going === 'waiting' && (ahead.current?.ready() || performance.now() - from > READY_MS)) setGoing(pictured ? 'passing' : 'fading');
            else id = requestAnimationFrame(look);
        });
        return () => cancelAnimationFrame(id);
    }, [going, pictured]);

    const goInto = (id: number, go: () => void, comes: (s: ReturnType<typeof useStore.getState>) => boolean) => {
        if (!open) return;
        ahead.current = {
            go,
            ready: () => { const s = useStore.getState(); return s.currentProjectId === id && !s.loading && !comes(s); },
        };
        leave('pressed');
    };
    const goToProject = (id: number) => goInto(id, () => void openProject(id), s => s.dashboardLoading);
    // Leaving never stops a live run: the course is studied while it is written.
    const startStudying = (id: number) => goInto(id, () => studyProject(id), s => s.feedLoading || s.feedScope?.id !== id);
    const setUpAI = () => { leaveToSetUp(run.key); navigate('/settings#ai'); };
    /** A button that went when it was pressed leaves the keyboard on this screen. */
    const keepFocus = () => { if ((document.activeElement ?? document.body) === document.body) root.current?.focus({ preventScroll: true }); };
    const stop = async () => {
        const ok = await showConfirm({
            title: t("Stop creating this course?"),
            message: run.projectId == null ? t("Nothing is written yet, so there is nothing to save.") : t("What is written so far is saved as a course. You can continue creating it later."),
            // Short: the title says what stops, and two words each wrapped in
            // a dialog this narrow.
            confirmLabel: t("Stop"),
            cancelLabel: t("Keep going"),
            variant: 'warning',
        });
        if (ok) cancelCreationRun(run.key);
        // Ended meanwhile: the button it was asked from is gone.
        window.setTimeout(keepFocus);
    };

    // ---- what the globe has to know of the page
    const words = useRef<HTMLDivElement>(null);
    const starts = useRef<HTMLDivElement>(null);
    const ends = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const el = words.current;
        if (!el) return;
        const keeps = parseFloat(getComputedStyle(el).minHeight) || 0;
        const needs = Math.max(0, Math.ceil((el.offsetHeight - keeps - 16) / 48));
        // Room once given stays while the run stands where it does: a line that
        // wraps now and then would have the planet laid out again each time.
        const now = [shape, run.status].join('|');
        setExtra(was => was.for !== now || needs > was.extra ? { extra: needs, for: now } : was);
    });

    /** A globe has stood on this screen. */
    const stood = useRef(false);
    /** What was once shown as written stays written, and a course once ready is ready: the globe and the
     *  list count a topic at moments of their own. */
    const follow = (now: SceneFrame, stands: boolean) => {
        stood.current = onGlobe.current = true;
        placed.current = stands;
        if (stands && run.projectId !== null) shown.add(run.projectId);
        const { done, end } = memory.current!;
        setFrame(was => ({ begun: true, landed: Math.max(now.landed, Math.min(was.landed, done)), said: now.said || (was.said && end === 'complete') }));
    };
    // The planet can stand before the course has its number.
    useEffect(() => {
        if (run.projectId !== null && placed.current) shown.add(run.projectId);
    }, [run.projectId]);
    const noGlobe = () => {
        unmapped.current = true;
        if (run.projectId !== null) shown.delete(run.projectId);
        setMapped(false);
        // One that never came is not missed: the list is the screen then.
        if (pictured && stood.current) addToast('info', t("The globe cannot be drawn right now."));
    };

    const look = (): GlobeLook | null => {
        const el = root.current, text = words.current, a = starts.current?.getBoundingClientRect(), b = ends.current?.getBoundingClientRect();
        if (!el || !text || !a || !b || !el.clientWidth || !el.clientHeight) return null;
        const w = el.clientWidth, h = el.clientHeight;
        const at = text.getBoundingClientRect();
        const top = at.top;
        const fieldTop = phone || beside ? Math.max(a.bottom, b.bottom) + 8 : 24;
        const [left, right] = a.left <= b.left ? [a, b] : [b, a];
        const room = beside ? h - 10 - fieldTop : top - (tight ? 16 : 24) - fieldTop;
        if (room < LEAST_ROOM) return null;
        const rtl = isRtl();
        return {
            w, h, dark, phone, em, still: motionReduced(),
            accent: accentRgb,
            beside,
            quiet: beside ? box(at) : { x: phone ? 0 : w / 2 - 260 * em, y: top - 12, w: phone ? w : 520 * em, h: h - top + 12 },
            field: !beside ? { x: 0, y: fieldTop, w, h: room }
                : { x: rtl ? at.right : 0, y: fieldTop, w: rtl ? w - at.right : at.left, h: room },
            edge: [left.width ? left.right : 0, right.width ? w - right.left : 0],
            buttons: Math.max(a.bottom, b.bottom) + 8,
        };
    };
    const phrases = (): PhaseWords => ({
        none: t("Not written yet"),
        planning: t("Planning"),
        writing: t("Writing"),
        stopped: t("Stopped here"),
        stoppedAt: (n, total) => t("Stopped at {{n}} of {{total}}", { n: fmt(n), total: fmt(total) }),
        some: (n, total) => total ? t("{{n}} of {{total}} written", { n: fmt(n), total: fmt(total) }) : t("{{n}} topics written", { count: n, n: fmt(n) }),
        all: n => t("{{n}} topics written", { count: n, n: fmt(n) }),
    });

    // ---- the words
    const leftOut = useLeftOut(run);
    const stands = phaseStands(m);
    const inWork = stands.find(p => p.current && p.state !== 'done');
    const { current, label, timeLeft, why, short, buildCount } = progress;
    const count = (): string | null => {
        if (!m.total) return buildCount();
        const about = { n: fmt(landed), total: fmt(m.total.n) };
        return m.total.exact ? t("Topics: {{n}} of {{total}}", about) : t("Topics: {{n}} of about {{total}}", about);
    };
    const written = t("{{n}} topics written", { count: landed, n: fmt(landed) });

    let now: ReactNode;
    let meta: string | null = null;
    let bar: number | null = null;
    /** At work with no bar to show for it yet: a turning mark says it is alive. */
    let busy = false;
    /** The words and the bar of the render before: what an end waits with, and what the bar does not go back behind. */
    const kept = useRef<{ now: ReactNode; bar: number | null }>({ now: null, bar: null });
    /** Ended before the course was whole: what happened, in sentences. */
    let ended: string[] | null = null;
    /** The same for a screen reader: whole at once, not again for each topic that lands. */
    let told: ReactNode = null;
    if (run.status === 'complete') {
        now = short ? t("Short course ready") : t("Course fully created!");
        meta = [landed > 0 ? written : null, progress.took].filter(Boolean).join(' · ');
    } else if (live && question) {
        now = t("Which parts should it teach?");
        meta = t("Goes on with the ticked parts at {{time}}", { time: untilTime(question) });
    } else if (live) {
        const building = m.tree.length > 0 && current === 'build';
        now = !building ? (current === 'queued' ? t("Waiting for another course to be written") : label(current, false))
            : m.active ? <Named phrase={t("Writing: {{title}}", { title: NAME })} name={m.active.title} />
                : inWork && !inWork.plain ? <Named phrase={t("Planning: {{title}}", { title: NAME })} name={inWork.title} />
                    : label(current, false);
        meta = current === 'queued' ? (run.queuePosition != null ? t("Place in line: {{n}}", { n: fmt(run.queuePosition) }) : null)
            // The reason for more time stands in the count's place for a while.
            : [why ?? (building ? count() : null), timeLeft ?? (short ? null : t("Estimating time left…"))].filter(Boolean).join(' · ');
        const share = building ? progress.track?.share ?? null : null;
        // The topics it stands for are those the count says.
        bar = share === null || !drawn || !m.total ? share : Math.max(kept.current.bar ?? 0, Math.min(share, landed / m.total.n));
        busy = bar === null && current !== 'queued';
    } else {
        // What did not happen, and why in one sentence; the raw message is in
        // the task bar's technical details, for anyone who has to report it.
        const stopped = run.status === 'error' ? stoppedWords(run, t) : null;
        now = stopped ? stopped.title : t("Creation stopped");
        const wrong = stopped?.why ?? null;
        const saved = (n: number) => run.projectId == null || !m.tree.length ? null : n > 0
            ? t("{{n}} topics were written before it stopped, and all of them are saved.", { count: n, n: fmt(n) })
            : t("What was written before it stopped is saved.");
        // What is saved is saved, also a topic whose light is still on its way.
        ended = [wrong, saved(m.done)].filter((s): s is string => !!s);
        told = [now, ...ended].join(' ');
    }
    // Until the last topics have landed the block keeps the words it had, and the
    // count and the bar go up with them.
    if (landing) {
        now = kept.current.now;
        meta = count();
        bar = Math.max(kept.current.bar ?? 0, m.total ? landed / m.total.n : 1);
    } else kept.current = { now, bar: drawn ? bar : null };

    const foot = runFoot(run, firstLesson === true);
    const retry = canRetry(run);
    // Stop, Continue, Try again and the buttons for the parts of the files go when they are pressed, or while they have the keyboard.
    // Under the Outline the keyboard is the Outline's.
    useEffect(() => { if (open && !details) keepFocus(); }, [open, details, run.status, foot, pictured, narrow, question?.id, !leftOut.length]);
    // The chips wear the picture's colours, so the pointer shows on them as light, not as another fill.
    const hover = dark ? 'can-hover:hover:brightness-150 active:brightness-200' : 'can-hover:hover:brightness-90 active:brightness-75';
    const plain = { size: 'lg', className: cx(ACTION, hover), style: { background: ink.chip, color: ink.ink } } as const;
    // A failed run's one button that helps (`failureFix`). None while AI is
    // paused: sending it again changes nothing.
    const fix = run.failure ? failureFix(run.failure) : 'again';
    const creditUrl = fix === 'credit' ? addCreditUrl(run.failure) : null;
    // The way on has two places, one under the other, kept from the start: a button that is there never
    // moves for the one that comes. Start Studying is the upper one, and what may be said or opened
    // instead is under it. Only a course known to have no lesson when it ended has Go to Course on top, for good:
    // so Go to Course waits for that answer, and one that does not come leaves it the lower place.
    const offersStudy = foot === 'live-study' || foot === 'finished-study';
    const atEnd = (foot === 'finished' || foot === 'finished-study') && !landing;
    const [noAnswer, setNoAnswer] = useState(false);
    useEffect(() => {
        if (!atEnd || firstLesson !== null) return;
        const timer = window.setTimeout(() => setNoAnswer(true), 1500);
        return () => window.clearTimeout(timer);
    }, [atEnd, firstLesson]);
    const offersCourse = atEnd && (firstLesson !== null || noAnswer);
    const upper = useRef<'study' | 'course' | null>(null);
    if (!upper.current && (offersStudy || offersCourse)) upper.current = offersStudy || firstLesson === null ? 'study' : 'course';
    const courseFirst = upper.current === 'course';
    const place = (top: boolean) => {
        const at = cx('col-start-1 w-60 self-start max-w-full animate-fade-in', top ? 'row-start-1' : 'row-start-2');
        return top ? { variant: 'primary', size: 'lg', className: at } as const : { ...plain, className: cx(at, hover) };
    };
    const studyButton = offersStudy && <Button key="study" {...place(!courseFirst)} onClick={() => startStudying(run.projectId!)}>{t("Start Studying")}</Button>;
    const courseButton = offersCourse && <Button key="course" {...place(courseFirst)} onClick={() => goToProject(run.projectId!)}>{t("Go to Course")}</Button>;
    // Asked before there is a plan: the button that opens the question stands where Start Studying comes later.
    const asked = place(true);
    const askButton = live && question && <Button {...asked} className={cx(asked.className, choosing && 'invisible')} onClick={() => setChoosing(true)}>{t("Choose parts")}</Button>;
    /** Failed with not one part written: there is no half course to open. */
    const nothingMade = run.status === 'error' && !m.tree.length;
    const again = (how: 'primary' | 'plain') => {
        const look = how === 'primary' ? { variant: 'primary', size: 'lg', className: ACTION } as const : plain;
        return foot === 'continue' ? (
            <Button {...look} onClick={() => withModel(() => continueCreationRun(run.key))}>{nothingMade ? t("Try again") : t("Continue creating")}</Button>
        ) : retry ? (
            <Button {...look} onClick={() => withModel(() => retryCreationRun(run.key))}>{t("Try again")}</Button>
        ) : null;
    };
    const helps = creditUrl ? (
        <ButtonLink variant="primary" size="lg" className={ACTION} href={creditUrl} target="_blank" rel="noopener noreferrer" trailing={<ExternalLink className="h-4 w-4" aria-hidden="true" />}>{t("Add credits")}</ButtonLink>
    ) : fix === 'settings' && run.failure ? (
        <Button variant="primary" size="lg" className={ACTION} onClick={setUpAI}>{t(settingsKey(run.failure))}</Button>
    ) : fix === 'wait' ? null : again('primary');
    // Paid, the reader comes back to this screen; set up, to the task bar or the form (`leaveToSetUp`).
    // With nothing made yet, no model at all or too much material goes Back to
    // the form instead, still holding what was typed and the files to thin out.
    const toForm = foot === 'setup' && !!run.failure && (!!run.failure.noModel || tooLong(run.failure));
    const thenAgain = creditUrl || (fix === 'settings' && !toForm) ? again('plain') : null;
    const chip = { variant: 'neutral', size: 'lg', className: hover, style: { background: ink.chip, color: ink.ink } } as const;

    const press = open && 'pointer-events-auto';

    return createPortal((
        <div
            ref={root}
            tabIndex={-1}
            role="dialog"
            aria-modal={held || undefined}
            aria-labelledby={titleId}
            data-creation-screen={going}
            className={cx(
                'fixed inset-0 z-50 overflow-hidden outline-none transition-opacity',
                going === 'passing' ? 'duration-[380ms] ease-in' : 'duration-200',
                !covered && 'animate-fade-in',
                // Until the next page is ready, a second press lands on the picture.
                (going === 'fading' || going === 'passing') && 'pointer-events-none opacity-0',
                !pictured && 'bg-canvas',
            )}
            style={pictured ? { ...accent, background: ink.water } : accent}
            onAnimationEnd={e => { if (e.target === e.currentTarget) setCovered(true); }}
        >
            {pictured && (
                <div className={cx('absolute inset-0 isolate transition-transform duration-[380ms] ease-in', going === 'passing' && 'scale-[1.06]')}>
                    {/* Its code may not come (the app was updated under this page), and the run is watched on without it. */}
                    <ErrorBoundary
                        componentName="CreationGlobe"
                        fallback={() => null}
                        onError={error => {
                            if (isChunkLoadError(error)) { void confirmUnreachable(); void checkFreshness(true); }
                            noGlobe();
                        }}
                    >
                        <Suspense fallback={null}>
                            <CreationGlobe
                                memory={memory} openedAt={openedAt} look={look} envKey={envKey} width={width} height={height}
                                projectId={run.projectId ?? null} color={run.color || ofCourse || null}
                                resumed={listed.current} leaving={going === 'passing'}
                                onFrame={follow} onNone={noGlobe} onNoRoom={() => setNoRoom(envKey)}
                            />
                        </Suspense>
                    </ErrorBoundary>
                </div>
            )}

            <div
                // Out of the keyboard's reach too: a second Enter must not start over.
                inert={!open}
                className={cx('absolute inset-0 flex flex-col safe-px-3 safe-pt-3 transition-opacity duration-200', tight ? 'safe-pb-2.5' : 'safe-pb-6', !open && 'opacity-0',
                    // A press between the words is one on the picture.
                    (pictured || !open) && 'pointer-events-none')}
                style={pictured ? { color: ink.ink } : undefined}
            >
                {/* There before its words are: a status that arrives with them is often not read out. */}
                <p role="status" className="sr-only">{ended ? told : run.status === 'complete' && !landing ? now : null}</p>
                <div ref={head} className={cx('flex shrink-0 items-start justify-between', wordless ? 'gap-1.5' : 'gap-2')}>
                    <div ref={starts} className={cx('flex shrink-0', wordless ? 'gap-1.5' : 'gap-2', press)}>
                        {wordless
                            ? <IconButton {...chip} label={t("Outline")} icon={<ListTree className="h-5 w-5" />} onClick={() => setDetails(true)} />
                            : <Button {...chip} icon={<ListTree className="h-5 w-5" aria-hidden="true" />} onClick={() => setDetails(true)}>{t("Outline")}</Button>}
                    </div>
                    <div ref={ends} className={cx('flex shrink-0', wordless ? 'gap-1.5' : 'gap-2', press)}>
                        {live && !landing && (
                            <Button {...chip} aria-label={t("Stop creating")} onClick={stop}>{phone ? t("Stop") : t("Stop creating")}</Button>
                        )}
                        <IconButton {...chip} label={live ? t("Close — creation carries on") : t("Close")} icon={<X className="h-5 w-5" />} onClick={close} />
                    </div>
                </div>

                <div className={cx('flex min-h-0 flex-1', beside ? 'gap-4' : 'flex-col', (beside || !pictured) && 'overflow-y-auto')}>
                    <Phases stands={stands} words={phrases} shown={!pictured} comes={live} beside={beside} />

                    <div className={cx('flex shrink-0 justify-center px-1', beside ? 'my-auto ms-auto w-[44%]' : pictured ? 'mt-auto' : 'mb-auto')}>
                        <div ref={words} className={cx(press, 'flex w-full flex-col items-center text-center', phone ? 'max-w-md' : 'max-w-xl', tight ? 'min-h-[13.25rem]' : 'min-h-[13.625rem]')}>
                            <CourseName id={titleId} name={run.name} />
                            {ended ? (
                                <div className="mt-1 flex w-full flex-1 flex-col">
                                    <p className="flex items-center justify-center gap-1.5 text-body font-semibold">
                                        {run.status === 'error' && (run.failure && failureIsCalm(run.failure)
                                            ? <CirclePause className="h-5 w-5 shrink-0" aria-hidden="true" />
                                            : <AlertCircle className="h-5 w-5 shrink-0 text-warning" aria-hidden="true" />)}
                                        {now}
                                    </p>
                                    {ended.map(s => <p key={s} className="text-balance break-words text-body">{s}</p>)}
                                </div>
                            ) : (
                                <>
                                    <div className="mt-1 flex min-h-[2.5rem] w-full flex-col items-center justify-between">
                                        <div className={cx('w-full text-body', run.status === 'complete' && !landing && 'font-semibold')}>
                                            {busy ? (
                                                <div className="flex items-center justify-center gap-2">
                                                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                                                    <div className="min-w-0">{now}</div>
                                                </div>
                                            ) : now}
                                        </div>
                                        {bar != null && <ProgressBar value={Math.round(bar * 100)} minVisible={2} label={t("Topics written")} size="sm" className="w-60 max-w-full" />}
                                    </div>
                                    <p className={cx('min-h-6 text-body font-semibold tabular-nums', tight ? 'mt-1.5' : 'mt-2')}>{meta}</p>
                                    {leftOut.length > 0 && (
                                        // Named here, since the way on goes past the Outline, which lists them all. From the
                                        // plan on: a line that came with the end would push the button away.
                                        <>
                                            <p className="line-clamp-2 text-balance break-words text-body">{t("Not in this course: {{titles}}", { titles: leftOut.map(isolate).join('\u00a0· ') })}</p>
                                            {/* Its room is kept while the course is made: it comes when nothing may move any more. */}
                                            <div className="mt-2 flex min-h-8 justify-center touch:min-h-11">
                                                {atEnd && run.projectId != null && <ChangeParts projectId={run.projectId} look={{ style: chip.style, className: hover }} />}
                                            </div>
                                        </>
                                    )}
                                </>
                            )}
                            {ended ? <div className={cx('flex max-w-full flex-wrap items-stretch justify-center gap-2', tight ? 'mt-2.5' : 'mt-3.5')}>
                                {creditUrl || thenAgain ? (
                                    <>
                                        {thenAgain}
                                        {helps}
                                    </>
                                ) : foot === 'continue' ? (
                                    // Stopped with a course half written: finishing it is
                                    // the way on, and what is there can be opened as it is.
                                    <>
                                        {!nothingMade && <Button {...plain} onClick={() => goToProject(run.projectId!)}>{t("Open Partial Course")}</Button>}
                                        {helps}
                                    </>
                                ) : foot === 'setup' ? (
                                    // A run that stopped before it made a project: the one
                                    // thing that helps, or back to the form, still holding
                                    // what was typed.
                                    <>
                                        <Button {...plain} onClick={() => { reopenFormFrom(run.key); navigate('/projects', { state: { create: true } }); }}>{t("Back")}</Button>
                                        {helps}
                                    </>
                                ) : null}
                            </div> : (
                                <div className={cx('grid w-full grid-rows-[repeat(2,minmax(2.75rem,auto))] justify-items-center gap-2', tight ? 'mt-2.5' : 'mt-3.5')}>
                                    {askButton || (courseFirst ? [courseButton, studyButton] : [studyButton, courseButton])}
                                    <Note shown={live && !offersStudy && !question}>{t("You can close this. The creation carries on.")}</Note>
                                    <Note shown={live && offersStudy && !question}>{t("You can start or close this. The creation carries on.")}</Note>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            {details && <RunDetails run={run} onClose={() => setDetails(false)} />}
            {question && <PartsQuestion key={question.id} runKey={run.key} question={question} isOpen={choosing && open && covered} onClose={() => setChoosing(false)} />}
        </div>
    ), document.body);
}

/** Buttons on the picture share one line; where they need two, each fills its own. */
const ACTION = 'min-w-0 grow';

/** One wording of the line under the button. Each keeps its room while the other is read, and after. */
function Note({ shown, children }: { shown: boolean; children: ReactNode }) {
    return <p aria-hidden={!shown || undefined} className={cx('col-start-1 row-start-2 text-balance text-body transition-opacity duration-200', !shown && 'pointer-events-none select-none opacity-0')}>{children}</p>;
}

/** "Writing: NAME": the name runs in its own direction and is cut at its own end. */
function Named({ phrase, name }: { phrase: string; name: string }) {
    const [before, after] = phrase.split(NAME);
    return (
        <p className="flex justify-center gap-1" title={name}>
            {before && <span className="shrink-0">{before.trim()}</span>}
            <span key={name} className="min-w-0 truncate"><OwnLine>{name}</OwnLine></span>
            {after?.trim() && <span className="shrink-0">{after.trim()}</span>}
        </p>
    );
}

const NAME_SIZES = ['1.5rem', '1.375rem', '1.25rem', '1.125rem'];

/** The course's name on one line: a long one gets smaller before it is cut. */
function CourseName({ id, name }: { id: string; name: string }) {
    const el = useRef<HTMLHeadingElement>(null);
    const width = useElementWidth(el);
    const em = useRootFontSize();
    useLayoutEffect(() => {
        const h = el.current;
        if (!h) return;
        for (const size of NAME_SIZES) {
            h.style.fontSize = size;
            if (h.scrollWidth <= h.clientWidth) break;
        }
    }, [name, width, em]);
    return <h2 id={id} ref={el} dir="auto" title={name} className="w-full truncate text-title">{name}</h2>;
}

const STAND_ICON: Record<PhaseStand['state'], ReactNode> = {
    done: <CheckCircle2 className="h-5 w-5 shrink-0 text-success" aria-hidden="true" />,
    stopped: <AlertCircle className="h-5 w-5 shrink-0 text-warning" aria-hidden="true" />,
    planning: <Loader2 className="h-5 w-5 shrink-0 animate-spin text-accent-fg" aria-hidden="true" />,
    writing: <Loader2 className="h-5 w-5 shrink-0 animate-spin text-accent-fg" aria-hidden="true" />,
    some: <Circle className="h-5 w-5 shrink-0 text-faint" aria-hidden="true" />,
    none: <CircleDashed className="h-5 w-5 shrink-0 text-faint" aria-hidden="true" />,
};

/** What a phase says of itself. */
interface PhaseWords {
    none: string;
    planning: string;
    writing: string;
    stopped: string;
    stoppedAt: (n: number, total: number) => string;
    /** `total` is 0 while the phase has no exact number yet. */
    some: (n: number, total: number) => string;
    all: (n: number) => string;
}

/** The course in words: for a screen reader, and for everyone where there is no picture. There it stands right
 *  over the page's words, the two of them in the middle, and its room is kept until it comes. */
function Phases({ stands, words, shown, comes, beside }: { stands: PhaseStand[]; words: () => PhaseWords; shown: boolean; comes: boolean; beside: boolean }) {
    const { t } = useTranslation();
    const w = words();
    const says = (p: PhaseStand) => p.state === 'done' ? w.all(p.of)
        : p.state === 'stopped' ? (p.n && p.n < p.of ? w.stoppedAt(p.n, p.of) : w.stopped)
            : p.state === 'some' ? w.some(p.n, p.of)
                : p.state === 'writing' ? w.writing : p.state === 'planning' ? w.planning : w.none;
    if (!stands.length) return shown && !beside ? <div className={cx('mt-auto shrink', comes && 'h-[16.75rem]')} /> : null;
    return (
        <ol
            aria-label={t("Phases")}
            className={shown
                ? cx('list-scroll mx-auto min-h-24 w-full self-stretch max-w-xl divide-y divide-line overflow-y-auto px-1', beside ? 'mb-3 mt-2 flex-1' : 'mb-6 mt-auto')
                : 'sr-only'}
        >
            {stands.map(p => (
                <li key={p.id} aria-current={p.current ? 'step' : undefined} className="flex items-center gap-row py-row">
                    {STAND_ICON[p.current && p.state === 'some' ? 'writing' : p.state]}
                    <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
                        <span dir="auto" className="min-w-0 shrink grow basis-36 break-words text-body text-strong">{p.title}</span>
                        <span className="text-help tabular-nums text-secondary">{says(p)}</span>
                    </span>
                </li>
            ))}
        </ol>
    );
}
