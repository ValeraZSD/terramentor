import { ReactNode, CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAppNavigate } from '../hooks/useAppNavigate';
import { useStore } from '../store';
import { ArrowLeft, ChevronDown, Loader2, MessageSquare, Settings } from 'lucide-react';
import SearchBar from './SearchBar';
import { MenuItem, MenuPopover, menuTriggerKeys } from './ui/Popover';
import { Button, IconButton } from './ui/Button';
import { Chip } from './ui/Chip';
import { FOCUS_RING } from './ui/vocabulary';
import { centresSearch, fitHeader, type HeaderFit } from '../utils/headerFit';
import ToastContainer from './Toast';
import ConfirmDialog from './ConfirmDialog';
import WrapTopicDialog from './WrapTopicDialog';
import TaskDock from './TaskDock';
import UpdateControl from './update/UpdateControl';
import UpdateNotice from './update/UpdateNotice';
import AppPlacementNotice from './update/AppPlacementNotice';
import ExposedBanner from './ExposedBanner';
import HomeScreenTip from './HomeScreenTip';
import MasteryGateModal from './MasteryGateModal';
import PlacementModal from './PlacementModal';
import ScheduleModalHost from './ScheduleModalHost';
import AnkiImportModal from './AnkiImportModal';
import WordListModal from './WordListModal';
import CourseUpdateModal from './CourseUpdateModal';
import CompletionSummary from './completion/CompletionSummary';
import AssistantDrawer, { DEFAULT_WIDTH, DOCK_QUERY, MIN_WIDTH } from './AssistantDrawer';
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
import { useRootFontSize } from '../hooks/useRootFontSize';
import { useTranslation } from 'react-i18next';
import { ContentLang } from '../utils/contentLang';
import OwnLine from './ui/OwnLine';
import { ConnectionLine } from './ConnectionLine';
import { useServerDown } from '../hooks/useServerDown';
import SelectionExplain from './SelectionExplain';
import PhoneNavBar from './PhoneNavBar';
import { usePhoneNav } from '../hooks/usePhoneNav';
import { useLocation } from 'react-router-dom';
import { parseSettingsHash } from '../utils/settingTarget';
import { sectionOf } from './settings/sections';

const ASSISTANT_WIDTH_KEY = 'assistant.width';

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
function BarAction({ labelled, active = false, onClick, icon, text, label, title }: {
    labelled: boolean;
    active?: boolean;
    onClick: () => void;
    icon: ReactNode;
    text: string;
    /** The name when only the icon is drawn. */
    label: string;
    title?: string;
}) {
    const variant = active ? 'subtle' : 'quiet';
    const current = active ? 'page' as const : undefined;
    return labelled
        ? <Button variant={variant} icon={icon} title={title} aria-current={current} onClick={onClick} className="whitespace-nowrap">{text}</Button>
        : <IconButton variant={variant} icon={icon} label={label} title={title ?? label} aria-current={current} onClick={onClick} />;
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

    // A project can reach its end down paths nothing here knows about — the last
    // card of a deck rated in the feed, an import that arrives already met, a
    // topic closed on another device. The store's own triggers catch the common
    // ones the instant they happen; this is the backstop, and it costs one
    // comparison per project over a list the app already has in hand. The float
    // is only a TRIGGER — `complete` is decided exactly, on the server.
    //
    // One at a time, and each one asked about ONCE. Taking only the first
    // candidate would be wrong: a finished project that is dismissed but left
    // in Active stays first in that list forever, so a second project
    // finishing behind it would never get its screen at all. The key carries the
    // progress with the id, so a project that drops below 100% and climbs back
    // is a new question rather than one already answered.
    const askedAbout = useRef(new Set<string>());
    const candidates = projects
        .filter(p => (p.status ?? 'active') === 'active' && (p.progress_fraction ?? 0) >= 0.999)
        .map(p => `${p.id}:${Math.round((p.progress_fraction ?? 0) * 1000)}`);
    const candidateKey = candidates.join(',');
    const completionOpen = useStore(s => s.completion != null);
    useEffect(() => {
        // Asking while one is on screen would waste the answer; the effect runs
        // again when this closes, and picks up the next.
        if (completionOpen) return;
        const next = candidates.find(key => !askedAbout.current.has(key));
        if (!next) return;
        askedAbout.current.add(next);
        useStore.getState().checkProjectCompletion(Number(next.split(':')[0]));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [candidateKey, completionOpen]);

    // …and if that landed mid review session, try again when it is over rather
    // than dropping the ending on the floor.
    const completionPending = useStore(s => s.completionPending);
    useEffect(() => {
        if (completionPending == null) return;
        const timer = setInterval(() => useStore.getState().checkProjectCompletion(completionPending), 1500);
        return () => clearInterval(timer);
    }, [completionPending]);

    // Keep the current destination visible in the scrolling tab rail. Without
    // this, arriving at Atlas on a narrow phone leaves the rail parked at
    // "Today" with the tab you are actually on off the right edge — the same
    // "unreachable tab" problem in a different costume. The rail mounts and
    // unmounts as the window crosses the phone edge, hence `phoneNav` below.
    const phoneNav = usePhoneNav();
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

    // Words beside the three right-hand icons, when the header has the room.
    // Measured on the header itself, never `xl:`: the assistant docks beside
    // this column at a width the learner drags, so the same window has a much
    // narrower header with it open and the labels (beside a search that
    // cannot shrink) would take the tab rail's half of the row. 56rem is where
    // each half still holds them; a running AI-generation pill, which sits in
    // that group too, takes the room first.
    const headerRef = useRef<HTMLElement | null>(null);
    const headerWidth = useElementWidth(headerRef);
    const rootPx = useRootFontSize();

    const navigate = useAppNavigate();
    const currentProject = projects.find(p => p.id === currentProjectId);
    const { isProjectGenerating, openGenerationModal } = useAICreationContext();
    const isGenerating = currentProjectId ? isProjectGenerating(currentProjectId) : false;
    const barLabels = headerWidth >= 56 * rootPx && !(view === 'workspace' && isGenerating);

    const handleBack = () => {
        // In a workspace, "back" is a deterministic hierarchical step *up*, not
        // a browser-history rewind. Walking `history.go(-1)` here retraced every
        // node the user had visited inside the project one entry at a time, so a
        // single click rarely escaped the project. Instead: an open node detail
        // closes back to the workspace list; a bare workspace exits to the
        // projects grid. Predictable regardless of how deep the history stack is.
        if (view === 'workspace') {
            if (selectedNodeId != null) selectNode(null);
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
    // bar is the page's name, the search and the assistant. Settings is one of
    // the places there, so it has no arrow until one of its sections is open.
    const location = useLocation();
    const settingsSection = view === 'settings' && sectionOf(parseSettingsHash(location.hash).tab) != null;
    const tabRail = isGlobalView && !phoneNav;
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

    // What the bar shows at its OWN width (`fitHeader`): centred search, then
    // the icons' spare room to the rail, then the search as its icon, then a
    // "More" menu for the tabs that still do not fit. Every input is a natural
    // width, read off the elements: the tabs and the More button from a hidden
    // row that is never squeezed, the icons by summing their own boxes, the
    // search as whichever form is drawn now. The other form's width is kept
    // from when it was drawn, per language, text size and keyboard.
    const searchWrapRef = useRef<HTMLDivElement | null>(null);
    const rightRef = useRef<HTMLDivElement | null>(null);
    const measureRef = useRef<HTMLDivElement | null>(null);
    const moreRef = useRef<HTMLButtonElement | null>(null);
    const [moreOpen, setMoreOpen] = useState(false);
    const [fit, setFit] = useState<HeaderFit | null>(null);
    const searchWidths = useRef<{ key: string; full?: number; icon?: number }>({ key: '' });
    const fitKey = `${i18n.language}|${rootPx}|${hasKeyboard}`;
    const activeTab = globalTabs.findIndex(tab => tab.key === view);
    const searchIcon = !!fit?.searchIcon;
    useLayoutEffect(() => {
        if (!tabRail) return;
        const measure = () => {
            const header = headerRef.current, row = measureRef.current, right = rightRef.current, searchEl = searchWrapRef.current;
            if (!header || !row || !right || !searchEl || !header.clientWidth) return;
            const cache = searchWidths.current;
            if (cache.key !== fitKey) searchWidths.current = { key: fitKey };
            const searchNow = searchEl.getBoundingClientRect().width;
            if (searchIcon) searchWidths.current.icon = searchNow; else searchWidths.current.full = searchNow;
            const { full, icon } = searchWidths.current;
            // The words' width is not known yet (a new language): draw them once to learn it.
            if (full === undefined) { setFit(f => (f ? { ...f, searchIcon: false } : f)); return; }
            const gapOf = (el: Element) => parseFloat(getComputedStyle(el).columnGap) || 0;
            const hs = getComputedStyle(header);
            const kids = [...right.children].map(el => el.getBoundingClientRect().width).filter(w => w > 0);
            const cells = [...row.children].map(el => el.getBoundingClientRect().width);
            const more = cells.pop() ?? 0;
            const next = fitHeader({
                inner: header.clientWidth - parseFloat(hs.paddingLeft) - parseFloat(hs.paddingRight),
                gap: gapOf(header),
                search: full,
                // Unseen yet: the touch floor, the widest the icon is drawn.
                searchIcon: icon ?? 44,
                right: kids.reduce((s, w) => s + w, 0) + gapOf(right) * Math.max(0, kids.length - 1),
                tabs: cells,
                tabGap: gapOf(row),
                more,
            }, activeTab);
            setFit(prev => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        };
        // The icons are watched one by one, and for arriving or leaving: the
        // update button appears a moment after the first measure, and the
        // group's own box does not change size while it is centred. Missed,
        // a phone kept the fit from before the button and its rail ran
        // "More" off the edge.
        const ro = new ResizeObserver(measure);
        const observe = () => {
            ro.disconnect();
            const right = rightRef.current;
            for (const el of [headerRef.current, measureRef.current, searchWrapRef.current, ...(right ? right.children : [])]) if (el) ro.observe(el);
        };
        observe();
        measure();
        const mo = new MutationObserver(() => { observe(); measure(); });
        if (rightRef.current) mo.observe(rightRef.current, { childList: true });
        return () => { ro.disconnect(); mo.disconnect(); };
        // `barLabels` puts words beside the icons, which changes their width
        // without resizing anything observed.
    }, [tabRail, fitKey, activeTab, searchIcon, barLabels]);
    // Off the global views the left side is the back arrow and, in a project,
    // its title. The search is centred when both sides fit in half the row,
    // measured at the bar's own width: Settings (no title) and a short project
    // name centre on a phone; a name that would be cut keeps the room instead.
    const leftRef = useRef<HTMLDivElement | null>(null);
    const [sideCentred, setSideCentred] = useState(false);
    const projectName = currentProject?.name;
    useLayoutEffect(() => {
        if (isGlobalView || phoneNav) return;
        const measure = () => {
            const header = headerRef.current, left = leftRef.current, right = rightRef.current, searchEl = searchWrapRef.current;
            if (!header || !left || !right || !searchEl || !header.clientWidth) return;
            const gapOf = (el: Element) => parseFloat(getComputedStyle(el).columnGap) || 0;
            // The title at its full length, on one line: it wraps onto a second
            // one, and a wrapped name's `scrollWidth` is only the room it was
            // given. Set and put back in one go, so no frame draws it.
            const oneLine = (h1: HTMLElement) => {
                const was = h1.style.whiteSpace;
                h1.style.whiteSpace = 'nowrap';
                const w = h1.scrollWidth;
                h1.style.whiteSpace = was;
                return w;
            };
            const natural = (kids: Element[]) => {
                const ws = kids.map(el => (el.tagName === 'H1' ? oneLine(el as HTMLElement) : el.getBoundingClientRect().width)).filter(w => w > 0);
                return ws.reduce((s, w) => s + w, 0);
            };
            const sum = (el: HTMLElement) => {
                const kids = [...el.children];
                const n = kids.filter(k => k.getBoundingClientRect().width > 0 || k.tagName === 'H1').length;
                return natural(kids) + gapOf(el) * Math.max(0, n - 1);
            };
            const hs = getComputedStyle(header);
            const next = centresSearch({
                inner: header.clientWidth - parseFloat(hs.paddingLeft) - parseFloat(hs.paddingRight),
                gap: gapOf(header),
                search: searchEl.getBoundingClientRect().width,
                left: sum(left),
                right: sum(right),
            });
            setSideCentred(next);
        };
        const ro = new ResizeObserver(measure);
        const observe = () => {
            ro.disconnect();
            for (const el of [headerRef.current, searchWrapRef.current, ...(leftRef.current?.children ?? []), ...(rightRef.current?.children ?? [])]) if (el) ro.observe(el);
        };
        observe();
        measure();
        const mo = new MutationObserver(() => { observe(); measure(); });
        if (rightRef.current) mo.observe(rightRef.current, { childList: true });
        return () => { ro.disconnect(); mo.disconnect(); };
    }, [isGlobalView, phoneNav, view, projectName, fitKey, barLabels]);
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
            {/* Three columns in normal flow — an absolutely centred search
                would paint on top of the tab strip on a phone. Instead the
                sides split the row with `basis-0`, so they take an equal half
                of the free space and the search sits at the true centre. The
                workspace title keeps `min-w-0` because it must truncate.

                The tab strip is a SCROLLING RAIL, and it has to be. A `min-w-fit`
                left column cannot compress below its text, so the search slides
                right of centre instead of overlapping it, which degrades
                gracefully only while the tabs actually fit. Once they do not,
                on a phone the strip is wider than the whole header, the row
                overflows and the bar's icons — which cannot
                shrink either — are painted straight over the last tabs,
                making two destinations unreachable. A rail that scrolls keeps
                every tab reachable at any width, and the active one is
                scrolled into view on navigation so it is never the hidden
                one. */}
            {/* 3.5rem plus the top inset, padded by it: on a phone that draws the app
                under its status bar the bar's colour runs up behind the clock and
                its row starts below it, the same 56px as the assistant's header. */}
            <header ref={headerRef} className={`h-[calc(3.5rem+var(--safe-top))] safe-pt-0 bg-white dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 ${examFocus ? 'hidden' : 'flex'} items-center ${phoneNav ? (view === 'workspace' ? 'safe-px-1' : 'safe-px-2') : 'gap-2 safe-px-2 sm:safe-px-4'} shrink-0`}>
                {phoneNav ? (
                    // The phone's top bar: where you are, then the two things
                    // asked from anywhere. Every control in it is a fixed-size
                    // icon that is there from the first frame, so the name
                    // never shortens while something loads; the places are
                    // at the bottom, and an update is in Settings. No gaps
                    // between them: each icon has its button's padding round it,
                    // and at a large text size a gap more broke the name mid-word.
                    <>
                        <div className="flex items-center flex-1 min-w-0">
                            {!isGlobalView && (view !== 'settings' || settingsSection) && (
                                <IconButton onClick={handleBack} label={t("Go back")} icon={<ArrowLeft className="w-4 h-4" aria-hidden="true" />} />
                            )}
                            {view === 'workspace' ? (
                                // The course's name, here and nowhere else on its
                                // pages: two lines before it is cut, since the end
                                // of a long name is often what tells two apart. The
                                // size stops growing with the scale where a word
                                // would no longer fit between the bar's icons.
                                <h1 title={currentProject?.name} dir="auto" className="min-w-0 text-[clamp(0.875rem,4.6vw,1rem)] font-semibold leading-tight text-strong line-clamp-2 break-words">
                                    {currentProject?.name}
                                </h1>
                            ) : isGlobalView && place ? (
                                // The page's h1 says it to a screen reader.
                                <p aria-hidden="true" className="ps-2 text-lg font-semibold text-slate-900 dark:text-white truncate min-w-0">{place}</p>
                            ) : null}
                        </div>
                        <div className="flex items-center shrink-0">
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
                            <SearchBar iconOnly bare />
                            <BarAction
                                labelled={false}
                                onClick={() => openAssistant()}
                                icon={<MessageSquare className="w-4 h-4" aria-hidden="true" />}
                                text={t("Assistant")}
                                label={hasKeyboard ? t("Open the assistant (a)") : t("Open the assistant")}
                                title={hasKeyboard ? t("Ask the assistant (a)") : t("Ask the assistant")}
                            />
                        </div>
                    </>
                ) : (<>
                <div ref={leftRef} className="flex items-center gap-1 sm:gap-3 grow basis-0 min-w-0">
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
                            <h1 title={view === 'workspace' ? currentProject?.name : undefined} dir="auto" className="min-w-0 text-body font-semibold leading-tight text-strong line-clamp-2 break-words">
                                {view === 'workspace' && currentProject?.name}
                            </h1>
                        )
                    )}
                </div>

                <div ref={searchWrapRef} className="shrink-0">
                    <SearchBar iconOnly={isGlobalView && fit ? fit.searchIcon : undefined} />
                </div>

                {/* `grow basis-0` on BOTH sides is what centres the search.
                    It is unconditionally right while the left side is the tab
                    rail. It is conditional on the other views: the icon side
                    cannot shrink below its three icons, so when half the row is
                    narrower than that it takes the difference out of the title
                    column — at a large UI scale even a short project name or
                    "Settings" would render as an ellipsis.

                    On the global views the rule is conditional for the opposite
                    reason. `grow basis-0` there splits the free space down the
                    middle, so on a phone the icon column is handed far more
                    room than three small icons need while the tab rail, which
                    holds all the destinations, gets the identical share and
                    shows only some of them. The icons cannot shrink and do not
                    want the room; giving it to the rail buys back most of
                    another tab.

                    But `shrink-0` at every width would leave the search glued
                    to the right-hand edge wherever there is room for all
                    three, a phone's Settings screen included. The binding constraint is the BAR's width, so
                    the rule is measured there (`centresSearch`), never keyed
                    on a viewport breakpoint: an `md:` rule left the search
                    right of centre on every phone, Settings included, where
                    there is no title to protect. */}
                <div
                    ref={rightRef}
                    className={`flex items-center gap-2 min-w-0 justify-end shrink-0 ${(isGlobalView ? !!fit?.centred : sideCentred) ? 'grow basis-0' : ''}`}
                >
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
                            <span className="hidden md:inline">{t("AI generation in progress")}</span>
                        </Chip>
                    )}
                    <UpdateControl />
                    <BarAction
                        labelled={barLabels}
                        onClick={() => openAssistant()}
                        icon={<MessageSquare className="w-4 h-4" aria-hidden="true" />}
                        text={t("Assistant")}
                        label={hasKeyboard ? t("Open the assistant (a)") : t("Open the assistant")}
                        title={hasKeyboard ? t("Ask the assistant (a)") : t("Ask the assistant")}
                    />
                    <BarAction
                        labelled={barLabels}
                        active={view === 'settings'}
                        onClick={() => setView('settings')}
                        icon={<Settings className="w-4 h-4" aria-hidden="true" />}
                        text={t("Settings")}
                        label={t("Settings")}
                    />
                </div>

                {/* The tabs and the More button at their natural widths, for
                    `fitHeader`: never drawn, never squeezed (`w-max` inside a
                    box that clips it to nothing). Horizontal classes only, the
                    same as the real ones above. */}
                {isGlobalView && (
                    <div className="absolute start-0 top-0 max-w-0 overflow-hidden invisible pointer-events-none" aria-hidden="true">
                        <div ref={measureRef} className="flex w-max gap-1">
                            {globalTabs.map(tab => (
                                <span key={tab.key} className="px-2.5 text-sm font-medium whitespace-nowrap">{tab.label}</span>
                            ))}
                            <span className="flex items-center gap-1 px-2.5 text-sm font-medium whitespace-nowrap">
                                {t("More")}
                                <ChevronDown className="w-4 h-4" />
                            </span>
                        </div>
                    </div>
                )}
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
            <ExposedBanner />
            {!examFocus && <UpdateNotice />}
            {!examFocus && <AppPlacementNotice />}
            {!examFocus && <HomeScreenTip />}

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

            {phoneNav && !examFocus && <PhoneNavBar />}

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
                    onPassed={(written) => resolveMasteryGate('completed', true, written)}
                    onMarkAnyway={() => resolveMasteryGate('completed')}
                    onSkip={() => resolveMasteryGate('skipped')}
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

            {/* Global background-AI task bar (replaces the old single-purpose
                floating creation card — creation is one chip among the rest).
                Kept out of an exam; the tasks run on and show again after. */}
            {!examFocus && <TaskDock />}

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