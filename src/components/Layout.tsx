import { ReactNode, CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAppNavigate } from '../hooks/useAppNavigate';
import { useStore } from '../store';
import { ArrowLeft, ChevronDown, Loader2, MessageSquare, Settings } from 'lucide-react';
import SearchBar from './SearchBar';
import PhoneSearch from './PhoneSearch';
import { MenuItem, MenuPopover, menuTriggerKeys } from './ui/Popover';
import { Button, IconButton } from './ui/Button';
import { Chip } from './ui/Chip';
import { FOCUS_RING } from './ui/vocabulary';
import { fitHeader, fitTitle, type BarFit, type HeaderFit } from '../utils/headerFit';
import BrandLogo, { BrandLockup } from './BrandLogo';
import ToastContainer from './Toast';
import ConfirmDialog from './ConfirmDialog';
import WrapTopicDialog from './WrapTopicDialog';
import TaskDock from './TaskDock';
import UpdateControl from './update/UpdateControl';
import UpdateNotice from './update/UpdateNotice';
import AppPlacementNotice from './update/AppPlacementNotice';
import ExposedBanner from './ExposedBanner';
import HomeScreenTip from './HomeScreenTip';
import { AnkiImportModal, AssistantDrawer, CourseUpdateModal, MasteryGateModal, PlacementModal, SelectionExplain } from './overlays';
import ScheduleModalHost from './ScheduleModalHost';
import WordListModal from './WordListModal';
import CompletionSummary from './completion/CompletionSummary';
import { DEFAULT_WIDTH, DOCK_QUERY, MIN_WIDTH } from './assistantPanel';
import { useAICreationContext } from './aiCreationContext';
import CreationRunHost from './creation/CreationRunHost';
import { useAccentVars } from '../hooks/useAccentVars';
import { usePhysicalKeyboard } from '../utils/platform';
import { appMayTakeShortcut, shortcutLetter } from '../utils/escapeKey';
import { hasPageBehind, offerAppBack } from '../utils/appBack';
import { scrolledFromStart } from '../utils/direction';
import { scrollRailTo } from '../utils/scrollWithin';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useElementWidth } from '../hooks/useElementWidth';
import { useFinishedProjects } from '../hooks/useFinishedProjects';
import { useRootFontSize } from '../hooks/useRootFontSize';
import { useTranslation } from 'react-i18next';
import { ContentLang } from '../utils/contentLang';
import { ConnectionLine } from './ConnectionLine';
import TalkLine from './talk/TalkLine';
import TalkGuide from './talk/TalkGuide';
import TalkOrb, { TalkEdge } from './talk/TalkOrb';
import TalkWay, { useTalkAway, useTalkWayName } from './talk/TalkWay';
import { useTalkWord } from './talk/useTalkWords';
import { useServerDown } from '../hooks/useServerDown';
import PhoneNavBar, { useTyping } from './PhoneNavBar';
import { usePhoneNav } from '../hooks/usePhoneNav';
import { useLocation } from 'react-router-dom';
import { settingsPlaceOf } from './settings/sections';

const ASSISTANT_WIDTH_KEY = 'assistant.width';

/** What a course's name keeps of the top bar before the search loses its words. */
const NAME_KEEPS_REM = 12;

function storedAssistantWidth(): number {
    if (typeof localStorage === 'undefined') return DEFAULT_WIDTH;
    const raw = Number(localStorage.getItem(ASSISTANT_WIDTH_KEY));
    return Number.isFinite(raw) && raw >= MIN_WIDTH ? raw : DEFAULT_WIDTH;
}

/**
 * One of the top bar's own actions: its word beside the icon while the bar has
 * room (`barLabels`), the icon alone, named, when it has not. At the bar's
 * size, `md` (40px, 14px words), which the tabs, the search, the back arrow and
 * the update button share: at `sm` the words dropped to 12px beside 14px tabs.
 * `subtle` while its screen is the one open.
 */
function BarAction({ labelled, active = false, onClick, icon, text, label, title, assistant = false }: {
    labelled: boolean;
    active?: boolean;
    onClick: () => void;
    icon: ReactNode;
    text: string;
    /** The name when only the icon is drawn. */
    label: string;
    title?: string;
    /** The assistant's: what a line about a talk that ended points at (TalkGuide). */
    assistant?: boolean;
}) {
    const shared = { 'data-assistant': assistant ? '' : undefined };
    const variant = active ? 'subtle' : 'quiet';
    const current = active ? 'page' as const : undefined;
    return labelled
        ? <Button {...shared} variant={variant} icon={icon} title={title} aria-current={current} onClick={onClick} className="whitespace-nowrap">{text}</Button>
        : <IconButton {...shared} variant={variant} icon={icon} label={label} title={title ?? label} aria-current={current} onClick={onClick} />;
}

/** The assistant, or, while a talk goes on with the assistant closed, the talk: as wide as the longest of its
 *  words, so nothing in the bar moves as the state changes. */
function AssistantAction({ labelled, hasKeyboard }: { labelled: boolean; hasKeyboard: boolean }) {
    const { t } = useTranslation();
    const openAssistant = useStore(s => s.openAssistant);
    const talking = useTalkAway();
    const { label, title } = useTalkWayName();
    const { word, all } = useTalkWord();
    if (!talking) {
        return (
            <BarAction
                labelled={labelled}
                onClick={() => openAssistant()}
                icon={<MessageSquare className="w-4 h-4" aria-hidden="true" />}
                text={t("Assistant")}
                label={hasKeyboard ? t("Open the assistant (a)") : t("Open the assistant")}
                title={hasKeyboard ? t("Ask the assistant (a)") : t("Ask the assistant")}
                assistant
            />
        );
    }
    const orb = <TalkOrb size={1.75} place="way" beside={labelled} />;
    const shared = { 'data-talk-way': '', variant: 'quiet', title, 'aria-haspopup': 'dialog', onClick: () => openAssistant() } as const;
    return labelled ? (
        <Button {...shared} aria-label={label} icon={orb} className="whitespace-nowrap">
            <span className="grid ps-1 text-start">
                <span className="[grid-area:1/1]">{word}</span>
                {all.map(w => <span key={w} aria-hidden="true" className="invisible h-0 [grid-area:1/1]">{w}</span>)}
            </span>
        </Button>
    ) : <IconButton {...shared} label={label} icon={orb} />;
}

export default function Layout({ children }: { children: ReactNode }) {
    const { t, i18n } = useTranslation();
    const view = useStore(s => s.view);
    const setView = useStore(s => s.setView);
    const closeProject = useStore(s => s.closeProject);
    const selectNode = useStore(s => s.selectNode);
    const selectedNodeId = useStore(s => s.selectedNodeId);
    const projects = useStore(s => s.projects);
    const currentProjectId = useStore(s => s.currentProjectId);
    const startAiTaskFeed = useStore(s => s.startAiTaskFeed);
    const masteryGate = useStore(s => s.masteryGate);
    const closeMasteryGate = useStore(s => s.closeMasteryGate);
    const resolveMasteryGate = useStore(s => s.resolveMasteryGate);
    const ankiImportOpen = useStore(s => s.ankiImportOpen);
    const closeAnkiImport = useStore(s => s.closeAnkiImport);
    const placement = useStore(s => s.placement);
    const closePlacement = useStore(s => s.closePlacement);

    // The assistant is GLOBAL by definition: it exists to be usable without
    // first navigating somewhere, so it lives in the app frame rather than on
    // any one screen. Its open state is in the store, not here: screens deep in the
    // tree (the project dashboard's "ask about this project") open it with a
    // question already in the composer.
    const assistantOpen = useStore(s => s.assistantOpen);
    // While a mock exam is answered the header, the notices and the assistant
    // step aside: the exam draws its own bar (mockExam/ExamFrame). The header
    // is hidden, not unmounted, so its measured fit survives the round trip.
    const examFocus = useStore(s => s.examFocus);
    // In exam focus the no-connection line, while it shows, is what keeps
    // clear of a phone's notch; the exam's own bar under it then needs no
    // inset of its own (it would leave an empty band the notch's height).
    const serverDown = useServerDown();
    const lineAtTop = examFocus && serverDown;
    const openAssistant = useStore(s => s.openAssistant);
    const closeAssistant = useStore(s => s.closeAssistant);
    const [assistantWidth, setAssistantWidth] = useState(storedAssistantWidth);

    // On a wide screen the assistant DOCKS beside the page instead of covering
    // it: no backdrop, no dimming, both halves scroll on their own. That is the
    // whole point of a study assistant — you are reading the thing you want to
    // ask about, and a modal that hides it makes you close the answer to look at
    // the question. Narrow screens have no room for two columns, so there it
    // stays an overlay.
    // An exam hides the assistant, so nothing makes room for it then.
    const assistantDocked = useMediaQuery(DOCK_QUERY) && assistantOpen && !examFocus;
    // A width dragged in a wide window is kept, but drawn no wider than the
    // drag itself allows in THIS window (60%): a 1024px window must not lose
    // 800px of itself to a width set at 1920.
    // Only the drawn width is state, so a window being resized re-renders the
    // frame only while the cap actually bites, not on every resize event.
    const drawnFor = (stored: number) => typeof window === 'undefined'
        ? stored
        : Math.max(MIN_WIDTH, Math.min(stored, Math.round(window.innerWidth * 0.6)));
    const [drawnAssistantWidth, setDrawnAssistantWidth] = useState(() => drawnFor(assistantWidth));
    useEffect(() => {
        const update = () => setDrawnAssistantWidth(drawnFor(assistantWidth));
        update();
        window.addEventListener('resize', update);
        return () => window.removeEventListener('resize', update);
    }, [assistantWidth]);

    const resizeAssistant = (px: number) => {
        setAssistantWidth(px);
        try { localStorage.setItem(ASSISTANT_WIDTH_KEY, String(px)); } catch { /* private mode */ }
    };

    // Floating, viewport-positioned furniture (toasts, the task dock) has no way
    // to know a column was carved out of the right of the screen, so the width is
    // published as a CSS variable and those two offset themselves by it.
    useEffect(() => {
        const px = assistantDocked ? `${drawnAssistantWidth}px` : '0px';
        document.documentElement.style.setProperty('--assistant-w', px);
    }, [assistantDocked, drawnAssistantWidth]);

    // Only name a key on a device that has keys.
    const hasKeyboard = usePhysicalKeyboard();

    // Keyboard: `a` opens the assistant from anywhere. Ignored while typing,
    // so it never eats an "a" mid-sentence, and while a dialog or a review
    // session owns the keyboard (`appMayTakeShortcut`).
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            // The letter on any layout, Caps Lock included (`shortcutLetter`).
            // Shift combos are left alone by the rule.
            if (!appMayTakeShortcut(e)) return;
            const key = shortcutLetter(e);
            if (key === 'a') { e.preventDefault(); openAssistant(); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [openAssistant]);

    // Global feed of background AI generations — drives the TaskDock on every
    // surface (Today, projects grid, workspace, settings). Idempotent.
    useEffect(() => { startAiTaskFeed(); }, [startAiTaskFeed]);

    // The finished screen, once for every project that reached its end.
    useFinishedProjects();

    // Keep the current destination visible in the scrolling tab rail. Without
    // this, arriving at Atlas on a narrow phone leaves the rail parked at
    // "Today" with the tab you are actually on off the right edge — the same
    // "unreachable tab" problem in a different costume. The rail mounts and
    // unmounts as the window crosses the phone edge, hence `phoneNav` below.
    const phoneNav = usePhoneNav();
    const talking = useTalkAway();
    const typing = useTyping();
    // The full-screen map covers the header, so no Tab press goes under it.
    const mapFullscreen = useStore(s => s.mapFullscreen);
    const tabRailRef = useRef<HTMLElement | null>(null);
    useEffect(() => {
        // The rail alone: native scrollIntoView would also scroll the page.
        const rail = tabRailRef.current;
        scrollRailTo(rail?.querySelector<HTMLElement>(`[data-tab="${view}"]`), rail);
    }, [view, phoneNav]);

    // …and SAY that it scrolls. The rail hides its scrollbar (`.rail-scroll`),
    // which on a 375px phone left a tab sliced down the middle hard against
    // the search button — indistinguishable from the icons painting over the tab,
    // which is a bug this rail has actually had. A fade at whichever edge has
    // more behind it is the difference between "cut off" and "keeps going".
    const [railFade, setRailFade] = useState<'none' | 'start' | 'end' | 'both'>('none');
    useEffect(() => {
        const el = tabRailRef.current;
        if (!el) { setRailFade('none'); return; }
        const measure = () => {
            const start = scrolledFromStart(el) > 4;
            const end = scrolledFromStart(el) + el.clientWidth < el.scrollWidth - 4;
            setRailFade(start && end ? 'both' : start ? 'start' : end ? 'end' : 'none');
        };
        measure();
        el.addEventListener('scroll', measure, { passive: true });
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => { el.removeEventListener('scroll', measure); ro.disconnect(); };
    }, [view, phoneNav]);

    // Words beside the right-hand actions, when the header has the room.
    // Measured on the header itself, never `xl:`: the assistant docks beside
    // this column at a width the learner drags, so the same window has a much
    // narrower header with it open and the labels would take the tab rail's
    // room. 56rem is where the bar still holds them; a running AI-generation
    // pill, which sits in that group too, takes the room first.
    const headerRef = useRef<HTMLElement | null>(null);
    const headerWidth = useElementWidth(headerRef);
    const rootPx = useRootFontSize();

    const navigate = useAppNavigate();
    const currentProject = projects.find(p => p.id === currentProjectId);
    const { isProjectGenerating, openGenerationModal } = useAICreationContext();
    const isGenerating = currentProjectId ? isProjectGenerating(currentProjectId) : false;
    const barLabels = headerWidth >= 56 * rootPx && !(view === 'workspace' && isGenerating);
    // The words of what comes and goes (the update, a running generation) go by
    // the window's width, Tailwind's `md`. A bar narrower than that in a wide
    // window (the assistant docked beside it) takes them away as well, before a
    // tab has to move into More.
    const updateIconOnly = headerWidth > 0 && headerWidth < 48 * rootPx;

    const handleBack = () => {
        // In a workspace, "back" is a deterministic hierarchical step *up*, not
        // a browser-history rewind. Walking `history.go(-1)` here retraced every
        // node the user had visited inside the project one entry at a time, so a
        // single click rarely escaped the project. Instead: an open node detail
        // closes back to the workspace list; practice of the weakest topics to
        // the course page that offers it; a bare workspace exits to the
        // projects grid. Predictable regardless of how deep the history stack is.
        if (view === 'workspace') {
            const { workspaceView, setWorkspaceView } = useStore.getState();
            if (selectedNodeId != null) selectNode(null);
            else if (workspaceView === 'practice') setWorkspaceView('dashboard');
            else closeProject();
            return;
        }
        // A page with a level of its own (a Settings section on a phone) goes
        // up to it first; see utils/appBack.ts.
        if (offerAppBack()) return;
        // Other non-global surfaces (Settings): mirror the browser back button
        // when there's an in-app entry to return to, else fall home to Today.
        if (hasPageBehind()) navigate(-1);
        else setView('today');
    };

    // The global surfaces share a tab strip instead of a back arrow.
    const isGlobalView = view === 'today' || view === 'projects' || view === 'atlas';
    // On a phone the places are a bar at the bottom (PhoneNavBar), and the top
    // bar is the mark, the page's name and the search. Settings is one of the
    // places there, so it has no arrow until one of its sections is open.
    const location = useLocation();
    const settingsSection = view === 'settings' && settingsPlaceOf(location.hash).section != null;
    // One of the phone's places, not a page inside one: the logo's mark, and
    // room for the search as a field.
    const phoneField = isGlobalView || (view === 'settings' && !settingsSection);
    // No Schedule or Calendar tab: a course's dates are set in its plan panel
    // (its card's menu), and its plan is the verdict in the course's own header.
    const globalTabs = [
        { key: 'today' as const, label: t("Today") },
        { key: 'projects' as const, label: t("Courses") },
        { key: 'atlas' as const, label: t("Atlas") },
    ];

    // Where the learner is, in words: the window's title (read out on every
    // move by a screen reader, and what a tab or a task switcher shows) and
    // the page's h1 where no screen draws one of its own.
    const place = view === 'workspace' ? currentProject?.name
        : view === 'settings' ? t("Settings")
            : view === 'teacher' ? t("Screen teacher")
                : globalTabs.find((g) => g.key === view)?.label;
    const mainRef = useRef<HTMLElement | null>(null);
    // A new page says where it is: the tab title, one polite announcement (a
    // client-side route change is silent to a screen reader otherwise), and
    // focus in the content when the control that was pressed went away with the
    // old page. Focus that still lives somewhere (a tab, the tree, a dialog)
    // stays where it is.
    const [arrived, setArrived] = useState('');
    useEffect(() => {
        document.title = place ? `${place} · Terramentor` : 'Terramentor';
    }, [place]);
    // Announced and focused on a MOVE only: a renamed course or a new interface
    // language changes the words, not where the learner is. A course's name
    // arrives after its id, so the words are read when they are known.
    const where = `${view}:${view === 'workspace' ? currentProjectId ?? '' : ''}`;
    const announced = useRef('');
    useEffect(() => {
        if (!place || announced.current === where) return;
        const first = !announced.current;
        announced.current = where;
        if (first) return;
        setArrived(place);
        const active = document.activeElement;
        if ((!active || active === document.body) && !document.querySelector('[role="dialog"][aria-modal="true"]')) {
            mainRef.current?.focus({ preventScroll: true });
        }
    }, [place, where]);

    // What the bar shows at its OWN width (utils/headerFit.ts): the logo's word
    // goes first, then the search's place at the centre, then its words, then
    // the mark, then the tabs that still do not fit move into a "More" menu. Every input is a natural width, read
    // off the elements: the logo, the tabs and the More button from a hidden
    // row that is never squeezed, the actions by summing their own boxes, the
    // search as whichever form is drawn now. The other form's width is kept
    // from when it was drawn, per language, text size and keyboard.
    const searchWrapRef = useRef<HTMLDivElement | null>(null);
    const leftRef = useRef<HTMLDivElement | null>(null);
    const rightRef = useRef<HTMLDivElement | null>(null);
    const measureRef = useRef<HTMLDivElement | null>(null);
    const moreRef = useRef<HTMLButtonElement | null>(null);
    const [moreOpen, setMoreOpen] = useState(false);
    const [bar, setBar] = useState<BarFit | HeaderFit | null>(null);
    const fit = isGlobalView && bar && 'shown' in bar ? bar : null;
    const searchWidths = useRef<{ key: string; full?: number; icon?: number }>({ key: '' });
    const fitKey = `${i18n.language}|${rootPx}|${hasKeyboard}`;
    const activeTab = globalTabs.findIndex(tab => tab.key === view);
    const searchIcon = !!bar?.searchIcon;
    const projectName = currentProject?.name;
    useLayoutEffect(() => {
        if (phoneNav) return;
        const measure = () => {
            const header = headerRef.current, row = measureRef.current, left = leftRef.current, right = rightRef.current, searchEl = searchWrapRef.current;
            if (!header || !row || !left || !right || !searchEl || !header.clientWidth) return;
            const cache = searchWidths.current;
            if (cache.key !== fitKey) searchWidths.current = { key: fitKey };
            const searchNow = searchEl.getBoundingClientRect().width;
            if (searchIcon) searchWidths.current.icon = searchNow; else searchWidths.current.full = searchNow;
            const { full, icon } = searchWidths.current;
            // The words' width is not known yet (a new language): draw them once to learn it.
            if (full === undefined) { setBar(f => (f ? { ...f, searchIcon: false } : f)); return; }
            const gapOf = (el: Element) => parseFloat(getComputedStyle(el).columnGap) || 0;
            const widthOf = (el: Element) => el.getBoundingClientRect().width;
            const hs = getComputedStyle(header);
            // A note only a screen reader gets is out of the row (`sr-only`).
            const actions = [...right.children].filter(el => getComputedStyle(el).position !== 'absolute').map(widthOf).filter(w => w > 0);
            const [logo, mark, ...cells] = [...row.children].map(widthOf);
            const more = cells.pop() ?? 0;
            const room = {
                inner: header.clientWidth - parseFloat(hs.paddingLeft) - parseFloat(hs.paddingRight),
                gap: gapOf(header),
                // The name is never written out beside buttons that have lost their words.
                logo: barLabels ? logo : Infinity,
                mark,
                search: full,
                // Unseen yet: the touch floor, the widest the icon is drawn.
                searchIcon: icon ?? 44,
                right: actions.reduce((sum, w) => sum + w, 0) + gapOf(right) * Math.max(0, actions.length - 1),
            };
            let next: BarFit | HeaderFit;
            if (isGlobalView) {
                next = fitHeader({ ...room, tabs: cells, tabGap: gapOf(row), more }, activeTab);
            } else {
                // The name at its full length, on one line: it wraps onto a
                // second one, and a wrapped name's `scrollWidth` is only the
                // room it was given. Set and put back in one go, so no frame
                // draws it.
                const back = left.firstElementChild ? widthOf(left.firstElementChild) : 0;
                const h1 = left.querySelector('h1');
                const oneLine = (el: HTMLElement) => {
                    const was = el.style.whiteSpace;
                    el.style.whiteSpace = 'nowrap';
                    const w = el.scrollWidth;
                    el.style.whiteSpace = was;
                    return w;
                };
                const name = h1 ? oneLine(h1) : 0;
                const gap = name ? gapOf(left) : 0;
                next = fitTitle(room, back + gap + name, back + gap + NAME_KEEPS_REM * rootPx);
            }
            setBar(prev => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        };
        // The actions are watched one by one, and for arriving or leaving: the
        // update button appears a moment after the first measure. Missed, the
        // bar kept the fit from before the button and its rail ran "More" off
        // the edge.
        const ro = new ResizeObserver(measure);
        const observe = () => {
            ro.disconnect();
            for (const el of [headerRef.current, measureRef.current, searchWrapRef.current, ...(leftRef.current?.children ?? []), ...(rightRef.current?.children ?? [])]) if (el) ro.observe(el);
        };
        observe();
        measure();
        const mo = new MutationObserver(() => { observe(); measure(); });
        if (rightRef.current) mo.observe(rightRef.current, { childList: true });
        return () => { ro.disconnect(); mo.disconnect(); };
        // `barLabels` and `updateIconOnly` put words beside the icons, which changes their width
        // without resizing anything observed.
    }, [isGlobalView, phoneNav, view, projectName, fitKey, rootPx, activeTab, searchIcon, barLabels, updateIconOnly]);
    const shownTabs = fit ? fit.shown.map(i => globalTabs[i]) : globalTabs;
    // No room for the tab you are on beside "More": the menu button takes its
    // name and the menu lists every tab, that one ticked.
    const switcher = !!fit?.switcher && activeTab >= 0;
    const moreTabs = switcher ? globalTabs : fit ? globalTabs.filter((_, i) => !fit.shown.includes(i)) : [];
    // The bar widening until every tab fits takes the More button away; an
    // open flag left behind would reopen the menu, unasked, when it narrows.
    useEffect(() => { if (!moreTabs.length) setMoreOpen(false); }, [moreTabs.length]);

    // Theme the whole app around the current project's colour while in a
    // workspace; elsewhere (projects grid, settings) fall back to the default
    // accent defined in index.css.
    const workspaceAccent = useAccentVars(view === 'workspace' ? currentProject?.color : null);
    const accentStyle = workspaceAccent as CSSProperties | undefined;

    return (
        <div className="h-full flex bg-slate-100 dark:bg-slate-900" style={accentStyle}>
        <div className="flex-1 min-w-0 flex flex-col">
            {/* The first stop for Tab: past the header and its tab strip,
                straight to the screen. Hidden until it has focus. */}
            <a
                data-skip-link
                href="#main-content"
                onClick={(e) => { e.preventDefault(); mainRef.current?.focus(); }}
                className={`sr-only focus:not-sr-only focus:fixed focus:start-2 focus:top-2 focus:z-[100] focus:rounded-lg focus:bg-white dark:focus:bg-slate-800 focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-accent-fg focus:shadow-lg ${FOCUS_RING}`}
            >
                {t("Skip to content")}
            </a>
            <div className="sr-only" aria-live="polite" aria-atomic="true">{arrived}</div>
            {/* Three columns in normal flow: the logo and the places (in a
                course, its name), the search, the actions. `grow basis-0` on
                BOTH sides is what puts the search at the true centre, and it
                is on while both fit in half the row (`fitHeader`); past that
                the actions keep their own width and the left side gets the
                rest. An absolutely centred search would be painted over a
                long name. The course's name keeps `min-w-0` because it must
                truncate.

                The tab strip is a SCROLLING RAIL, and it has to be: a strip
                that cannot shrink, wider than the header, overflows the row
                and the actions, which cannot shrink either, are painted
                straight over the last tabs, making two destinations
                unreachable. A rail that scrolls keeps every tab reachable at
                any width, and the active one is scrolled into view on
                navigation so it is never the hidden one. */}
            {/* 3.5rem plus the top inset, padded by it: on a phone that draws the app
                under its status bar the bar's colour runs up behind the clock and
                its row starts below it, the same 56px as the assistant's header. */}
            <header ref={headerRef} inert={mapFullscreen} className={`relative h-[calc(3.5rem+var(--safe-top))] safe-pt-0 bg-white dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 ${examFocus ? 'hidden' : 'flex'} items-center gap-2 safe-px-2 sm:safe-px-4 shrink-0`}>
                {!phoneNav && talking && <TalkEdge side="bottom" />}
                {phoneNav ? (
                    // The phone's top bar: the mark, where you are, then the
                    // search, a field in the room the name leaves. A page one
                    // level down has the back arrow in the mark's place and
                    // the search as its icon, so its name keeps the room. The
                    // name never shortens while something loads; the places
                    // and the assistant are at the bottom, and an update is
                    // in Settings.
                    <>
                        <div className={`flex items-center gap-1 min-w-0 ${phoneField ? '' : 'flex-1'}`}>
                            {phoneField
                                ? <BrandLogo word={false} />
                                : <IconButton onClick={handleBack} label={t("Go back")} icon={<ArrowLeft className="w-4 h-4" aria-hidden="true" />} />}
                            {view === 'workspace' ? (
                                // The course's name, here and nowhere else on its
                                // pages: two lines before it is cut, since the end
                                // of a long name is often what tells two apart. The
                                // size stops growing with the scale where a word
                                // would no longer fit between the bar's icons.
                                <h1 title={currentProject?.name} dir="auto" className="min-w-0 own-text text-[clamp(0.875rem,4.6vw,1rem)] font-semibold leading-tight text-strong line-clamp-2 break-words">
                                    {currentProject?.name}
                                </h1>
                            ) : isGlobalView && place ? (
                                // The page's h1 says it to a screen reader.
                                <p aria-hidden="true" className="ps-1 text-lg font-semibold text-slate-900 dark:text-white truncate min-w-0">{place}</p>
                            ) : null}
                        </div>
                        <div className={`flex items-center gap-1 ${phoneField ? 'contents' : 'shrink-0'}`}>
                            {view === 'workspace' && isGenerating && currentProjectId != null && (
                                <Chip
                                    tone="accent"
                                    onClick={() => openGenerationModal(currentProjectId)}
                                    aria-label={t("AI generation in progress")}
                                    icon={<Loader2 className="w-3.5 h-3.5 shrink-0 motion-on:animate-spin" aria-hidden="true" />}
                                />
                            )}
                            {/* No update button here (a mark on Settings), but
                                its progress, spoken note and after-update note. */}
                            <UpdateControl noButton />
                            {phoneField ? <PhoneSearch atEnd={!typing} /> : <SearchBar iconOnly bare />}
                            {/* The bar with the assistant's place makes room for the keyboard. */}
                            {typing && <TalkWay />}
                        </div>
                    </>
                ) : (<>
                <div className="flex items-center gap-2 grow basis-0 min-w-0">
                {bar?.logo !== 'none' && <div className="me-2 shrink-0"><BrandLogo word={bar?.logo !== 'mark'} /></div>}
                <div ref={leftRef} className="flex items-center gap-3 flex-1 min-w-0">
                    {!isGlobalView && (
                        <IconButton onClick={handleBack} label={t("Go back")} icon={<ArrowLeft className="w-4 h-4" aria-hidden="true" />} />
                    )}
                    {isGlobalView ? (
                        <nav
                            aria-label={t("Main")}
                            ref={tabRailRef}
                            data-fade={railFade}
                            className="rail-scroll flex items-center gap-1 min-w-0 overflow-x-auto"
                        >
                            {shownTabs.map(tab => (
                                <button
                                    key={tab.key}
                                    onClick={() => setView(tab.key)}
                                    aria-current={view === tab.key ? 'page' : undefined}
                                    data-tab={tab.key}
                                    className={`h-10 px-2.5 touch:min-h-11 rounded-lg text-sm font-medium transition shrink-0 ${view === tab.key
                                        ? 'bg-accent/10 text-accent-fg'
                                        : 'text-slate-600 dark:text-slate-300 can-hover:hover:bg-slate-100 dark:can-hover:hover:bg-slate-700'}`}
                                >
                                    {tab.label}
                                </button>
                            ))}
                            {moreTabs.length > 0 && (
                                <button
                                    ref={moreRef}
                                    data-tab={switcher ? view : 'more'}
                                    aria-haspopup="menu"
                                    aria-expanded={moreOpen}
                                    aria-current={switcher ? 'page' : undefined}
                                    onClick={() => setMoreOpen(o => !o)}
                                    onKeyDown={menuTriggerKeys(() => setMoreOpen(true))}
                                    className={`flex items-center gap-1 h-10 px-2.5 touch:min-h-11 rounded-lg text-sm font-medium transition ${switcher
                                        ? 'min-w-0 bg-accent/10 text-accent-fg'
                                        : 'shrink-0 text-slate-600 dark:text-slate-300 can-hover:hover:bg-slate-100 dark:can-hover:hover:bg-slate-700'}`}
                                >
                                    <span className="min-w-0 truncate">{switcher ? globalTabs[activeTab].label : t("More")}</span>
                                    <ChevronDown className="w-4 h-4 shrink-0" aria-hidden="true" />
                                </button>
                            )}
                        </nav>
                    ) : (
                        // The Settings screen carries its own h1 (like Atlas and Schedule);
                        // naming it here as well put the word on screen twice, so the
                        // header holds only the back arrow there.
                        view === 'settings' ? null : (
                            <h1 title={view === 'workspace' ? currentProject?.name : undefined} dir="auto" className="min-w-0 own-text text-body font-semibold leading-tight text-strong line-clamp-2 break-words">
                                {view === 'workspace' && currentProject?.name}
                            </h1>
                        )
                    )}
                </div>
                </div>

                <div ref={searchWrapRef} className="shrink-0">
                    <SearchBar iconOnly={searchIcon} />
                </div>

                <div ref={rightRef} className={`flex items-center justify-end gap-2 shrink-0 ${bar?.centred ? 'grow basis-0' : ''}`}>
                    {view === 'workspace' && isGenerating && currentProjectId != null && (
                        // A status the reader can open, so a pill, not a
                        // button: it opens THIS project's run over the
                        // workspace.
                        <Chip
                            tone="accent"
                            onClick={() => openGenerationModal(currentProjectId)}
                            aria-label={t("AI generation in progress")}
                            icon={<Loader2 className="w-3.5 h-3.5 shrink-0 motion-on:animate-spin" aria-hidden="true" />}
                        >
                            <span className={updateIconOnly ? 'hidden' : 'hidden md:inline'}>{t("AI generation in progress")}</span>
                        </Chip>
                    )}
                    {/* What comes and goes stands first, so the buttons after
                        it never move. */}
                    <UpdateControl iconOnly={updateIconOnly} />
                    <AssistantAction labelled={barLabels} hasKeyboard={hasKeyboard} />
                    <BarAction
                        labelled={barLabels}
                        active={view === 'settings'}
                        onClick={() => setView('settings')}
                        icon={<Settings className="w-4 h-4" aria-hidden="true" />}
                        text={t("Settings")}
                        label={t("Settings")}
                    />
                </div>

                {/* The logo in both forms, the tabs and the More button at their
                    natural widths, for the measure above: never drawn, never
                    squeezed (`w-max` inside a box that clips it to nothing).
                    Horizontal classes only, the same as the real ones. */}
                <div className="absolute start-0 top-0 max-w-0 overflow-hidden invisible pointer-events-none" aria-hidden="true">
                    <div ref={measureRef} className="flex w-max gap-1">
                        <span className="pe-2"><span className="block px-1.5"><BrandLockup word /></span></span>
                        <span className="pe-2"><span className="block min-w-10 touch:min-w-11 px-1.5"><BrandLockup word={false} /></span></span>
                        {globalTabs.map(tab => (
                            <span key={tab.key} className="px-2.5 text-sm font-medium whitespace-nowrap">{tab.label}</span>
                        ))}
                        <span className="flex items-center gap-1 px-2.5 text-sm font-medium whitespace-nowrap">
                            {t("More")}
                            <ChevronDown className="w-4 h-4" />
                        </span>
                    </div>
                </div>
                <MenuPopover open={moreOpen && moreTabs.length > 0} onClose={() => setMoreOpen(false)} anchorRef={moreRef} label={switcher ? t("Main") : t("More")} align="start">
                    {moreTabs.map(tab => (
                        <MenuItem key={tab.key} current={tab.key === view} onSelect={() => { setMoreOpen(false); setView(tab.key); }}>{tab.label}</MenuItem>
                    ))}
                </MenuPopover>
                </>)}
            </header>

            {/* In normal flow, between the header and the content, so it can
                never cover the tab rail or a review session's rating buttons:
                the note after an update, or the one-time "check for updates?"
                question. The update itself lives in the header's button.
                Above it, for as long as it is true, that the app can be
                reached from other devices and has no password. Below it, once,
                that macOS is running a temporary copy of the app, and, in an
                iPhone's browser tab, how to put it on the Home Screen. First of
                all, while it lasts, that the computer cannot be reached: an
                exam in focus mode included, since nothing saves then either. */}
            <ConnectionLine atTop={examFocus} />
            {/* The last words of a talk that could not be saved: beside the
                line above, since both say something is gone on every screen. */}
            <TalkLine />
            {/* The full-screen map covers these too, buttons and all. */}
            <div className="contents" data-page-notices="" inert={mapFullscreen}>
                <ExposedBanner />
                {!examFocus && <UpdateNotice />}
                {!examFocus && <AppPlacementNotice />}
                {!examFocus && <HomeScreenTip />}
            </div>

            {/* On a phone the bar under the page keeps clear of the home
                indicator, so the page above it has no bottom edge to pad.
                Its own padding only: the variable stays, for the full-screen
                surfaces inside the page that do reach the bottom edge. */}
            <main ref={mainRef} id="main-content" tabIndex={-1} className={`flex-1 min-h-0 overflow-hidden safe-px-0 ${phoneNav && !examFocus ? '' : 'safe-pb-0'} outline-none`}
                style={lineAtTop ? { '--safe-top': '0px' } as CSSProperties : undefined}>
                {/* Today and Projects have a tab strip where a title
                    would be; Atlas and Settings draw their own h1. */}
                {isGlobalView && view !== 'atlas' && place && <h1 className="sr-only">{place}</h1>}
                {/* Inside a course, its text is in its own language. */}
                <ContentLang projectId={view === 'workspace' ? currentProjectId : null}>{children}</ContentLang>
            </main>

            {/* Global background-AI task bar. On a phone it is a row of the
                page, between the page and the places; elsewhere a card that
                floats at the foot of the page, wherever it is written. Kept
                out of an exam; the tasks run on and show again after. */}
            {!examFocus && <TaskDock />}
            {phoneNav && !examFocus && <PhoneNavBar />}

            {!examFocus && <TalkGuide />}
            <ToastContainer />
            <ConfirmDialog />
            <WrapTopicDialog />

            {/* The Mastery Gate ("mastery check") lives at the app root, not in the
                workspace: the learning feed's checkpoint opens it in place, and
                the feed is not inside a project. It carries its own projectId
                for exactly that reason. */}
            {masteryGate.isOpen && masteryGate.nodeId && masteryGate.projectId && (
                <MasteryGateModal
                    isOpen={masteryGate.isOpen}
                    onClose={() => {
                        // Closed without passing, perhaps after a failed check: the
                        // answers may have withdrawn a head start, which the tree's
                        // mark and "Next up" draw, so a loaded workspace re-reads
                        // both. A pass goes through resolveMasteryGate, which does.
                        const s = useStore.getState();
                        const pid = s.masteryGate.projectId;
                        closeMasteryGate();
                        if (pid != null && pid === s.currentProjectId) {
                            void s.refreshNodes();
                            void s.loadDashboard(pid);
                        }
                    }}
                    nodeId={masteryGate.nodeId}
                    nodeTitle={masteryGate.nodeTitle}
                    projectId={masteryGate.projectId}
                    advisory={masteryGate.advisory}
                    onPassed={(written, proven) => resolveMasteryGate('completed', proven, written)}
                    onMarkAnyway={() => resolveMasteryGate('completed')}
                    onSkip={() => resolveMasteryGate('skipped')}
                    onShowOnAtlas={() => {
                        // Over the page on a narrow screen, the assistant would cover the map.
                        if (!assistantDocked) closeAssistant();
                        navigate(`/atlas?topic=${masteryGate.nodeId}`);
                    }}
                />
            )}

            {/* The placement probe sits at the root for the same reason the gate
                does: it is offered from a project's dashboard, but a probe under
                way must survive navigating away from it. */}
            {placement.isOpen && placement.projectId && (
                <PlacementModal
                    isOpen={placement.isOpen}
                    onClose={closePlacement}
                    projectId={placement.projectId}
                    projectName={placement.projectName}
                />
            )}

            {/* A course's plan (start, deadline, study days): opened from the
                course's own pages and from Today's getting-started checklist,
                which is not inside a course. Its code loads on the first
                opening (`ScheduleModalHost`). */}
            <ScheduleModalHost />

            {/* Reachable from Settings and from the projects grid, so it is
                mounted at the root rather than inside either. */}
            <AnkiImportModal open={ankiImportOpen} onClose={closeAnkiImport} />
            <WordListModal />
            <CourseUpdateModal />

            {/* The finished-project screen, at the root for the same reason the
                gate is: a course can be finished from the feed, from a review
                session or from the tree, and none of those is a place to own it. */}
            <CompletionSummary />

            {/* Every AI project creation's screen, and the reattach after a
                reload — at the root, because a run is reached from the dock on
                any page and outlives the grid that started it. */}
            <CreationRunHost />

            {/* Explain on selected course text, for every region that marks
                itself (`explainRegion`): one host, so each new place a course
                is read needs its attributes and nothing more. Not in an exam:
                there it would be an answer key. */}
            {!examFocus && <SelectionExplain />}
        </div>

        {/* Outside the app column, so a docked assistant takes real layout space
            rather than painting over the page. */}
        <AssistantDrawer
            open={assistantOpen && !examFocus}
            onClose={closeAssistant}
            docked={assistantDocked}
            width={drawnAssistantWidth}
            onResize={resizeAssistant}
        />
        </div>
    );
}