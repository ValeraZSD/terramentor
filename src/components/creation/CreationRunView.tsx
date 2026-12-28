/**
 * The screen of ONE creation run: the course as islands that rise while it is
 * written (`CreationScene`), over whatever page the reader is on. Opened from
 * the New course form, the task dock, a project card or the header; closing it
 * never stops the run (the dock keeps showing it), and a second run has a
 * screen of its own.
 *
 * The picture fills the window. Over it stand only:
 *
 *  - the corners: Outline (what is written and done, to be read: `RunDetails`),
 *    Stop, which asks first, and the ✕, which stops nothing;
 *  - the block at the bottom: the course's name, what is being written now, one
 *    bar, the count with the time left, and the way on (`runFoot`). It keeps
 *    one height, so the sea above it never has to be laid out again.
 *
 * One count: the block says how many topics the islands SHOW as written
 * (`landed`), not what the run reported, so the two change in the same frame.
 * The word "ready" waits for the last topics to land (`said`) the same way.
 *
 * The picture says nothing to a screen reader: the phases stand beside it as a
 * list, which is also what everyone sees where no picture can be drawn.
 *
 * Leaving for the course, the words go at the press, the course's page is made
 * ready behind the sea, and the tide then runs out over it. Every other way out
 * is a short fade.
 */
import { type CSSProperties, lazy, type ReactNode, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, CheckCircle2, Circle, CircleDashed, CirclePause, ExternalLink, Globe2, ListTree, Loader2, Palmtree, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { useAccentVars } from '../../hooks/useAccentVars';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { useElementHeight, useElementWidth } from '../../hooks/useElementWidth';
import { usePhoneNav } from '../../hooks/usePhoneNav';
import { BASE_ROOT_PX, useRootFontSize } from '../../hooks/useRootFontSize';
import { useStudyClock } from '../../hooks/useStudyClock';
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
import { SegmentedControl } from '../ui/SegmentedControl';
import { cx } from '../ui/vocabulary';
import CreationScene, { type SceneFrame } from './CreationScene';
import { listFormat } from '../../utils/locale';
import { ChangeParts, useLeftOut } from './LeftOutParts';
import { stoppedWords, useRunProgress } from './CreationProgress';
import PartsQuestion, { untilTime } from './PartsQuestion';
import RunDetails from './RunDetails';
import { globeInk } from './globe/globeInk';
import { type IslandsEnv, type IslandWords, seaInk } from './islands/islandsScene.js';
import { foldScene, openingOf, type PhaseStand, phaseStands, type SceneMemory } from './sceneState';
import { useFirstLessonWritten } from './useFirstLesson';
import {
    type CreationRun, canRetry, cancelCreationRun, closeCreationView, continueCreationRun,
    footOffersStudy, isRunLive, leaveToSetUp, reopenFormFrom, retryCreationRun, runFoot, takeOpening, useCreationRuns,
} from './creationRuns';

/** Only for who picks it: the library's globe is a good deal of code. */
const CreationGlobe = lazy(() => import('./CreationGlobe'));

/** Whether this computer gives topics their places by meaning, as it last said. The switch between the
 *  pictures takes room beside the buttons: known before the screen opens, the first picture leaves it free. */
let givesPlaces: boolean | null = null;
export const askForPlaces = () => api.getEmbeddingStatus({ probe: false }).then(
    s => { givesPlaces = s.config.enabled && s.config.vecAvailable && !s.refused; }, () => { });

/** `pressed`: the words have begun to go and the page under it is still the old
 *  one. From `waiting` on it is no dialog any more: the next page is opened. */
type Going = 'open' | 'pressed' | 'waiting' | 'ebbing' | 'fading';

const FADE_MS = 220;
/** The tide has run out by then, or never will. */
const EBB_MOST_MS = 2500;
/** How long the sea is held for the next page. */
const READY_MS = 1800;
/** The words are seen to go before the next page is made: making it can hold the browser up. */
const PRESS_MS = 110;
/** A picture that takes longer to come is not waited for: the words come first, on plain water. */
const LATE_MS = 400;
/** The plain water stands after 0.2 s; a browser that never says so is not waited for. */
const FLOOD_MS = 400;
/** The picture that was there goes over the one that comes. */
const SWITCH_MS = 300;
/** Less open water than this holds no islands with their names: the list is shown. */
const LEAST_SEA = 130;
/** A window lower than this and at least this wide has the words beside the sea, not under it. */
const LOW = 480;
const WIDE = 640;
/** In widths of the standard text size. */
const NARROW = 280;
/** A window being resized: the picture is made again once it rests. */
const RESIZE_MS = 150;
/** Stands in a phrase for the name, which is drawn as an element of its own. */
const NAME = '\uFFFC';

/** The picture another one takes the place of. `goes`: that one is drawn, and this one goes. `under`: it
 *  was the newer, and stays whole beneath the one that comes back over it. */
type Before = { turn: number; globe: boolean; goes: boolean; under: boolean };

const nothing = () => {};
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
    const firstLesson = useFirstLessonWritten(run?.projectId ?? null, footOffersStudy(run));

    // ---- the scene's memory of this run: when each thing came
    const openedAt = useRef(performance.now());
    const memory = useRef<SceneMemory | null>(null);
    const folded = useRef<CreationRun | null>(null);
    const [frame, setFrame] = useState<SceneFrame>({ landed: 0, said: false, begun: false, covers: false });
    if (folded.current !== run) {
        // Second 0 is the first picture: what comes while it is being made is there with it.
        const seconds = frame.begun ? Math.max(0, (performance.now() - openedAt.current) / 1000) : 0;
        memory.current = foldScene(memory.current, run, seconds, memory.current?.open ?? openingOf(run, Date.now()));
        folded.current = run;
    }
    const m = memory.current!;

    // ---- which picture: the islands, or the learner's own globe
    // What is chosen here stays here, also when it could not be saved for the next time.
    const [picked, setPicked] = useState(() => useStore.getState().creationView);
    const pick = useStore(s => s.setCreationView);
    const pageTint = useStore(s => s.pageTint);
    /** Null while it is being asked. */
    const [mapped, setMapped] = useState(givesPlaces);
    /** A globe is drawn. */
    const begun = useRef(false);
    /** The globe said there is no map after all. */
    const unmapped = useRef(false);
    useEffect(() => {
        let gone = false;
        // A globe that stands is told so by the server itself, and gives way to the islands as they come.
        void askForPlaces().then(() => { if (!gone && !unmapped.current && (givesPlaces || !begun.current)) setMapped(givesPlaces ?? false); });
        return () => { gone = true; };
    }, []);
    const globe = picked === 'globe' && mapped !== false;
    begun.current = globe && frame.begun;
    /** Pressed on this screen: a picture that then cannot come is not left without a word, nor is one that stood there. */
    const pressed = useRef(false);

    const [drawable, setDrawable] = useState(true);
    const root = useRef<HTMLDivElement>(null);
    const width = useElementWidth(root);
    const height = useElementHeight(root);
    /** Large letters on a small screen: names no longer fit under islands, and one button gives up its word. */
    const narrow = width > 0 && width / em < NARROW;
    const beside = height > 0 && height / em < LOW && width / em >= WIDE;
    const tight = height > 0 && height < 700;
    // A long failure needs more room than the block keeps: the sea gives it in
    // steps, so a word more or less changes nothing.
    const [{ extra }, setExtra] = useState({ extra: 0, for: '' });
    const sized = useSettledSize(width, height);
    const shape = [sized, phone, tight, beside, em, i18n.language].join('|');
    const envOf = (ofGlobe: boolean) => [ofGlobe && `globe ${pageTint}`, !!mapped, shape, extra, dark, accent?.['--accent-rgb' as keyof CSSProperties], motionReduced(), Math.min(window.devicePixelRatio || 1, 2)].join('|');
    const envKey = envOf(globe);
    const accentRgb = useMemo(() => {
        const own = String(accent?.['--accent-rgb' as keyof CSSProperties] ?? '').trim();
        const v = (own || getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb')).trim().split(/[\s,]+/).map(Number);
        return [v[0] / 255, v[1] / 255, v[2] / 255] as [number, number, number];
    }, [accent]);
    // The page's tint is in the globe's colours, which are read off the document.
    const inkOf = (ofGlobe: boolean) => ofGlobe ? globeInk(dark) : seaInk(accentRgb, dark);
    const next = useMemo(() => inkOf(globe), [globe, accentRgb, dark, pageTint]); // eslint-disable-line react-hooks/exhaustive-deps
    // The words change colour with the picture they stand on, not before it.
    const [drawnInk, setDrawnInk] = useState(next);
    /** The layout that had no room for a picture; another one is asked again. */
    const [noRoom, setNoRoom] = useState<string | null>(null);
    const pictured = (globe || drawable) && !narrow && noRoom !== envKey;
    /** The window and the buttons in it whose words together are wider than it: the Outline's goes, as on a narrow one. */
    const [crowded, setCrowded] = useState('');
    const head = useRef<HTMLDivElement>(null);
    const buttons = [width, em, i18n.language, phone, mapped, run.status, pictured].join('|');
    useLayoutEffect(() => {
        const row = head.current;
        if (row && row.scrollWidth > row.clientWidth) setCrowded(buttons);
    }, [buttons]);
    const wordless = narrow || crowded === buttons;
    /** The plain water of a late picture has come in: before, the page shows through it. */
    const [flooded, setFlooded] = useState(false);
    const listed = useRef(false);
    /** The picture chosen now, by number, and the one it takes the place of: that one stands until the
     *  other is drawn, and then goes. Without it the page was empty in between. */
    const [turn, setTurn] = useState(0);
    const [before, setBefore] = useState<Before | null>(null);
    const goes = before?.goes ? before.turn : null;
    useEffect(() => {
        if (goes === null) return;
        const id = window.setTimeout(() => setBefore(null), SWITCH_MS);
        return () => window.clearTimeout(id);
    }, [goes]);
    useEffect(() => {
        if (pictured) return;
        setBefore(null);
        // A picture that comes later takes up here: nothing arrives a second time.
        listed.current = true;
        // The list hides the page already: the water behind that picture does not fade in from it.
        setFlooded(true);
        setFrame({ landed: m.done, said: m.end === 'complete', begun: true, covers: true });
    }, [pictured, m.done, m.end]);
    // Nothing is drawn yet when a picture takes the list's place: the words keep the colours of now.
    useLayoutEffect(() => { if (pictured) setDrawnInk(next); }, [pictured]); // eslint-disable-line react-hooks/exhaustive-deps
    const sea = pictured ? drawnInk : next;
    // Until the first picture is drawn the words say what the run says.
    const drawn = pictured && frame.begun;
    const landed = drawn ? frame.landed : m.done;
    const said = drawn ? frame.said : m.end === 'complete';
    /** Written to the end, and the last topics still on their way to their places. */
    const landing = run.status === 'complete' && !said;

    // ---- opening: the words come once the sea is there, and the form this
    // screen grew out of goes when it is covered
    const opening = useRef(takeOpening(run.key));
    // The globe does not come out of the button: it rises over a plain page.
    const [late, setLate] = useState(globe);
    const covered = !pictured || (late ? flooded : frame.covers);
    useEffect(() => {
        if (late || covered || frame.begun) return;
        const id = window.setTimeout(() => setLate(true), LATE_MS);
        return () => window.clearTimeout(id);
    }, [late, covered, frame.begun]);
    useEffect(() => {
        if (!late || flooded) return;
        const id = window.setTimeout(() => setFlooded(true), FLOOD_MS);
        return () => window.clearTimeout(id);
    }, [late, flooded]);
    useEffect(() => { if (covered) opening.current?.covered?.(); }, [covered]);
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
    /** The Outline over the sea: open, or open at one phase. */
    const [details, setDetails] = useState<boolean | string>(false);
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
    // Only a picture that stands there can run out; before it, the page fades.
    const standing = useRef(false);
    if (!pictured) standing.current = false;
    // Nor does one that is still changing places with another: both go with the page.
    const two = useRef(false);
    two.current = !!before;
    useEffect(() => {
        if (going === 'fading' || going === 'ebbing') {
            // The tide says when it is out. One that never does (the window has no
            // size any more) must not leave the screen over the page for good.
            const id = window.setTimeout(closeCreationView, going === 'ebbing' && pictured ? EBB_MOST_MS : FADE_MS);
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
            } else if (going === 'waiting' && (ahead.current?.ready() || performance.now() - from > READY_MS)) setGoing(standing.current && !two.current ? 'ebbing' : 'fading');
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

    // ---- what the scene has to know of the page
    const words = useRef<HTMLDivElement>(null);
    const starts = useRef<HTMLDivElement>(null);
    const ends = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const el = words.current;
        if (!el) return;
        const keeps = parseFloat(getComputedStyle(el).minHeight) || 0;
        const needs = Math.max(0, Math.ceil((el.offsetHeight - keeps - 16) / 48));
        // Room once given stays while the run stands where it does: a line that
        // wraps now and then would have the sea made again each time.
        const now = [shape, run.status].join('|');
        setExtra(was => was.for !== now || needs > was.extra ? { extra: needs, for: now } : was);
    });

    /** How many pictures there were, and which of them is chosen: known in the press, not a frame later. */
    const turns = useRef(0);
    const chosen = useRef(0);
    /** The picture that is seen, and what each of them last said it shows: the page counts and is coloured
     *  by the one that is seen, also while another is on its way. */
    const seen = useRef(0);
    const frames = useRef(new Map<number, SceneFrame>());
    /** What was once shown as written stays written, and a course once ready is ready: the pictures count a
     *  topic at moments of their own. */
    const follow = (of: number) => {
        const now = frames.current.get(of), { done, end } = memory.current!;
        if (now && of === seen.current) setFrame(was => ({
            begun: true, landed: Math.max(now.landed, Math.min(was.landed, done)),
            said: now.said || (was.said && end === 'complete'), covers: now.covers || was.covers,
        }));
    };
    /** The other picture takes up where the run is, under this one until it is drawn. */
    const change = (toGlobe: boolean) => {
        listed.current = true;
        setFlooded(true);
        if (before?.globe === toGlobe) {
            // It is still there. Fading already, it comes back the way it went.
            setBefore(before.goes ? { turn, globe, goes: true, under: !before.under } : null);
            setTurn(chosen.current = before.turn);
            standing.current = true;
            seen.current = before.turn;
            setDrawnInk(inkOf(toGlobe));
            follow(before.turn);
            return;
        }
        chosen.current = turns.current += 1;
        if (standing.current) setBefore({ turn, globe, goes: false, under: false });
        else seen.current = chosen.current;
        standing.current = false;
        setTurn(chosen.current);
    };
    const show = (view: typeof picked) => {
        if ((view === 'globe') === globe) return;
        pressed.current = true;
        setPicked(view);
        change(view === 'globe');
        void pick(view);
    };
    /** A picture for the page as it is now stands there. */
    const stood = (p: { turn: number; globe: boolean }) => {
        if (p.turn === chosen.current) {
            standing.current = true;
            seen.current = p.turn;
            follow(p.turn);
            setBefore(was => was && was.turn !== p.turn ? { ...was, goes: true } : was);
        }
        if (p.turn === seen.current) setDrawnInk(inkOf(p.globe));
    };

    const look = (): Omit<IslandsEnv, 'gl' | 'dpr'> & { buttons: number } | null => {
        const el = root.current, text = words.current, a = starts.current?.getBoundingClientRect(), b = ends.current?.getBoundingClientRect();
        if (!el || !text || !a || !b || !el.clientWidth || !el.clientHeight) return null;
        const w = el.clientWidth, h = el.clientHeight;
        const at = text.getBoundingClientRect();
        const top = at.top;
        const fieldTop = phone || beside ? Math.max(a.bottom, b.bottom) + 8 : 24;
        const [left, right] = a.left <= b.left ? [a, b] : [b, a];
        const room = beside ? h - 10 - fieldTop : top - (tight ? 16 : 24) - fieldTop;
        const rtl = isRtl();
        if (room < LEAST_SEA) return null;
        const from = opening.current;
        return {
            w, h, dark, phone, em, rtl, still: motionReduced(),
            font: getComputedStyle(el).fontFamily,
            accent: accentRgb,
            beside,
            quiet: beside ? box(at) : { x: phone ? 0 : w / 2 - 260 * em, y: top - 12, w: phone ? w : 520 * em, h: h - top + 12 },
            field: !beside ? { x: 0, y: fieldTop, w, h: room }
                : { x: rtl ? at.right : 0, y: fieldTop, w: rtl ? w - at.right : at.left, h: room },
            edge: [left.width ? left.right : 0, right.width ? w - right.left : 0],
            buttons: Math.max(a.bottom, b.bottom) + 8,
            origin: from?.at ?? { x: w / 2, y: h - 60, w: 120, h: 40, r: 10, fill: null },
            seed: run.seed,
            words: phrases(),
        };
    };
    const phrases = (): IslandWords => ({
        none: t("Not written yet"),
        planning: t("Planning"),
        writing: t("Writing"),
        stopped: t("Stopped here"),
        stoppedAt: (n, total) => t("Stopped at {{n}} of {{total}}", { n: fmt(n), total: fmt(total) }),
        some: (n, total) => total ? t("{{n}} of {{total}} written", { n: fmt(n), total: fmt(total) }) : t("{{n}} topics written", { count: n, n: fmt(n) }),
        of: (n, total) => t("{{n}} of {{total}}", { n: fmt(n), total: fmt(total) }),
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
        bar = building ? progress.track?.share ?? null : null;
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
        const sentences = (n: number) => [wrong, saved(n)].filter((s): s is string => !!s);
        ended = sentences(landed);
        told = [now, ...sentences(m.done)].join(' ');
    }
    // Until the last topics have landed the block keeps the words it had, and the
    // count and the bar go up with them.
    const kept = useRef({ now, bar });
    if (landing) {
        now = kept.current.now;
        meta = count();
        bar = Math.max(kept.current.bar ?? 0, m.total ? landed / m.total.n : 1);
    } else kept.current = { now, bar };

    const foot = runFoot(run, firstLesson);
    const retry = canRetry(run);
    // Stop, Continue and Try again go when they are pressed, and the switch where there is no map after all.
    // Under the Outline the keyboard is the Outline's.
    useEffect(() => { if (open && !details) keepFocus(); }, [open, details, run.status, foot, mapped, pictured, narrow]);
    // Its key keeps it the same button when Go to Course comes up beside it.
    const study = <Button key="study" variant="primary" size="lg" className={ACTION} onClick={() => startStudying(run.projectId!)}>{t("Start Studying")}</Button>;
    // The chips wear the sea's colours, so the pointer shows on them as light, not as another fill.
    const hover = dark ? 'can-hover:hover:brightness-150 active:brightness-200' : 'can-hover:hover:brightness-90 active:brightness-75';
    const plain = { size: 'lg', className: cx(ACTION, hover), style: { background: sea.chip, color: sea.ink } } as const;
    // A failed run's one button that helps (`failureFix`). None while AI is
    // paused: sending it again changes nothing.
    const fix = run.failure ? failureFix(run.failure) : 'again';
    const creditUrl = fix === 'credit' ? addCreditUrl(run.failure) : null;
    /** Failed with not one part written: there is no half course to open. */
    const nothingMade = run.status === 'error' && !m.tree.length;
    const again = (how: 'primary' | 'plain') => {
        const look = how === 'primary' ? { variant: 'primary', size: 'lg', className: ACTION } as const : plain;
        return foot === 'continue' ? (
            <Button {...look} onClick={() => continueCreationRun(run.key)}>{nothingMade ? t("Try again") : t("Continue creating")}</Button>
        ) : retry ? (
            <Button {...look} onClick={() => retryCreationRun(run.key)}>{t("Try again")}</Button>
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
    const chip = { variant: 'neutral', size: 'lg', className: hover, style: { background: sea.chip, color: sea.ink } } as const;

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
                'fixed inset-0 z-50 overflow-hidden outline-none transition-opacity duration-200',
                // Until the next page is ready, a second press lands on the sea.
                (going === 'fading' || going === 'ebbing') && 'pointer-events-none',
                (going === 'fading' || (going === 'ebbing' && !pictured)) && 'opacity-0',
                !pictured && 'bg-canvas',
            )}
            style={accent}
        >
            {pictured && (late || frame.covers) && going !== 'ebbing' && <div data-plain-water className={cx('absolute -inset-1 transition-colors duration-300', !flooded && 'animate-fade-in')} style={{ background: sea.water }} onAnimationEnd={() => setFlooded(true)} />}
            {pictured && (
                <div className="absolute inset-0 isolate">
                    {/* In the order they came: a picture that changed places in the page would lose its fade. */}
                    {[{ turn, globe, goes: false, under: false }, ...(before ? [before] : [])].sort((a, b) => a.turn - b.turn).map(p => {
                        const now = p.turn === turn;
                        const its = {
                            memory, openedAt, look, envKey: envOf(p.globe), width, height, resumed: listed.current,
                            replaces: now && !!before,
                            leaving: now && going === 'ebbing',
                            onDrawn: () => stood(p),
                            onFrame: (says: SceneFrame) => { frames.current.set(p.turn, says); follow(p.turn); },
                            onLeft: closeCreationView,
                            onNoRoom: now ? () => setNoRoom(envKey) : nothing,
                        };
                        const noGlobe = (ever: boolean) => {
                            if (!now) return;
                            if (ever) { unmapped.current = true; setMapped(false); }
                            setPicked('islands');
                            change(false);
                            if (pressed.current || frame.begun) addToast('info', t("The globe cannot be drawn right now."));
                        };
                        return (
                            <div
                                key={p.turn}
                                className={cx('absolute inset-0 transition-opacity duration-300', !now && 'pointer-events-none', before && now === before.under && 'z-10', p.goes && !p.under && 'opacity-0')}
                                // The globe goes out behind the words: without a ground of its own the islands stood there at once.
                                style={before && p.globe ? { background: inkOf(true).water } : undefined}
                            >
                                {p.globe ? (
                                    // Its code may not come (the app was updated under this page), and the run is watched on without it.
                                    <ErrorBoundary
                                        componentName="CreationGlobe"
                                        fallback={() => null}
                                        onError={error => {
                                            if (isChunkLoadError(error)) { void confirmUnreachable(); void checkFreshness(true); }
                                            noGlobe(false);
                                        }}
                                    >
                                        <Suspense fallback={null}>
                                            <CreationGlobe {...its} projectId={run.projectId ?? null} onNone={noGlobe} />
                                        </Suspense>
                                    </ErrorBoundary>
                                ) : (
                                    <CreationScene
                                        {...its}
                                        late={late}
                                        onPhase={id => { if (open && covered) setDetails(id); }}
                                        onNone={() => { if (now) setDrawable(false); }}
                                    />
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            <div
                // Out of the keyboard's reach too: a second Enter must not start over.
                inert={!open}
                className={cx('absolute inset-0 flex flex-col safe-px-3 safe-pt-3 transition-opacity duration-200', tight ? 'safe-pb-2.5' : 'safe-pb-6', (!open || !covered) && 'opacity-0',
                    // A press between the words is one on the picture.
                    (pictured || !open) && 'pointer-events-none')}
                style={pictured ? { color: sea.ink } : undefined}
            >
                {/* There before its words are: a status that arrives with them is often not read out. */}
                <p role="status" className="sr-only">{ended ? told : run.status === 'complete' && !landing ? now : null}</p>
                <div ref={head} className={cx('flex shrink-0 items-start justify-between', wordless ? 'gap-1.5' : 'gap-2')}>
                    <div ref={starts} className={cx('flex shrink-0', wordless ? 'gap-1.5' : 'gap-2', press)}>
                        {wordless
                            ? <IconButton {...chip} label={t("Outline")} icon={<ListTree className="h-5 w-5" />} onClick={() => setDetails(true)} />
                            : <Button {...chip} icon={<ListTree className="h-5 w-5" aria-hidden="true" />} onClick={() => setDetails(true)}>{t("Outline")}</Button>}
                        {mapped && !narrow && (pictured || !drawable) && (
                            <div className="flex shrink-0 rounded-lg" style={{ background: sea.chip, color: sea.ink }}>
                                <SegmentedControl
                                    track={false}
                                    label={t("How the course is shown")}
                                    value={globe ? 'globe' : 'islands'}
                                    onChange={show}
                                    options={[
                                        { value: 'islands', label: <PictureName icon={<Palmtree className="h-5 w-5" aria-hidden="true" />} name={t("Islands")} short={phone || wordless} />, title: t("Islands") },
                                        { value: 'globe', label: <PictureName icon={<Globe2 className="h-5 w-5" aria-hidden="true" />} name={t("Globe")} short={phone || wordless} />, title: t("Globe") },
                                    ]}
                                />
                            </div>
                        )}
                    </div>
                    <div ref={ends} className={cx('flex shrink-0', wordless ? 'gap-1.5' : 'gap-2', press)}>
                        {live && !landing && (
                            <Button {...chip} aria-label={t("Stop creating")} onClick={stop}>{phone ? t("Stop") : t("Stop creating")}</Button>
                        )}
                        <IconButton {...chip} label={live ? t("Close — creation carries on") : t("Close")} icon={<X className="h-5 w-5" />} onClick={close} />
                    </div>
                </div>

                <div className={cx('flex min-h-0 flex-1', beside ? 'gap-4' : 'flex-col', (beside || !pictured) && 'overflow-y-auto')}>
                    <Phases stands={stands} words={phrases} shown={!pictured} />

                    <div className={cx('flex shrink-0 justify-center px-1', beside ? 'my-auto ms-auto w-[44%]' : 'mt-auto')}>
                        <div ref={words} className={cx(press, 'flex w-full flex-col items-center text-center', phone ? 'max-w-md' : 'max-w-xl', tight ? 'min-h-[11.5rem]' : 'min-h-[12.25rem]')}>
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
                                    {run.status === 'complete' && !landing && leftOut.length > 0 && (
                                        // Named here, since the way on goes past the Outline, which lists them all.
                                        <>
                                            <p className="line-clamp-2 text-balance break-words text-body">{t("Not in this course: {{titles}}", { titles: listFormat(leftOut.map(isolate)) })}</p>
                                            {run.projectId != null && <ChangeParts projectId={run.projectId} look={{ style: chip.style, className: cx(hover, 'mt-2') }} />}
                                        </>
                                    )}
                                </>
                            )}
                            <div className={cx('flex max-w-full flex-wrap items-stretch justify-center gap-2', tight ? 'mt-2.5' : 'mt-3.5')}>
                                {landing ? foot === 'finished-study' && study : question ? (
                                    <Button variant="primary" size="lg" className={cx(ACTION, choosing && 'invisible')} onClick={() => setChoosing(true)}>{t("Choose parts")}</Button>
                                ) : creditUrl || thenAgain ? (
                                    <>
                                        {thenAgain}
                                        {helps}
                                    </>
                                ) : foot === 'live-study' ? (
                                    // The first lesson is written: studying is the way
                                    // on, and leaving for it stops nothing.
                                    study
                                ) : foot === 'continue' ? (
                                    // Stopped with a course half written: finishing it is
                                    // the way on, and what is there can be opened as it is.
                                    <>
                                        {!nothingMade && <Button {...plain} onClick={() => goToProject(run.projectId!)}>{t("Open Partial Course")}</Button>}
                                        {helps}
                                    </>
                                ) : foot === 'finished' ? (
                                    <Button key="course" variant="primary" size="lg" className={ACTION} onClick={() => goToProject(run.projectId!)}>{t("Go to Course")}</Button>
                                ) : foot === 'finished-study' ? (
                                    // Each button is the one it was: a key pressed on it still lands, and none takes the other's colour.
                                    <>
                                        <Button key="course" {...plain} onClick={() => goToProject(run.projectId!)}>{t("Go to Course")}</Button>
                                        {study}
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
                            </div>
                            {live && !question && <p className={cx('text-balance text-body', foot === 'live-study' && (tight ? 'mt-1' : 'mt-2'))}>{t("You can close this. The creation carries on.")}</p>}
                        </div>
                    </div>
                </div>
            </div>

            {details && <RunDetails run={run} at={typeof details === 'string' ? Number(details.slice(1)) : null} onClose={() => setDetails(false)} />}
            {question && <PartsQuestion key={question.id} runKey={run.key} question={question} isOpen={choosing && open && covered} onClose={() => setChoosing(false)} />}
        </div>
    ), document.body);
}

/** One of the two pictures: its sign, and its name where there is room. */
function PictureName({ icon, name, short }: { icon: ReactNode; name: string; short: boolean }) {
    return <span className="flex items-center gap-1.5">{icon}<span className={short ? 'sr-only' : undefined}>{name}</span></span>;
}

/** Buttons on the water share one line; where they need two, each fills its own. */
const ACTION = 'min-w-0 grow';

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

/** The islands in words: for a screen reader, and for everyone where there is no picture. */
function Phases({ stands, words, shown }: { stands: PhaseStand[]; words: () => IslandWords; shown: boolean }) {
    const { t } = useTranslation();
    const w = words();
    const says = (p: PhaseStand) => p.state === 'done' ? w.all(p.of)
        : p.state === 'stopped' ? (p.n && p.n < p.of ? w.stoppedAt(p.n, p.of) : w.stopped)
            : p.state === 'some' ? w.some(p.n, p.of)
                : p.state === 'writing' ? w.writing : p.state === 'planning' ? w.planning : w.none;
    if (!stands.length) return null;
    return (
        <ol
            aria-label={t("Phases")}
            className={shown
                ? 'list-scroll mx-auto mb-3 mt-2 min-h-24 w-full self-stretch max-w-xl flex-1 divide-y divide-hairline overflow-y-auto px-1'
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
