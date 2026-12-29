import { useEffect, useLayoutEffect, useRef, useState, useMemo } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useAppNavigate } from '../hooks/useAppNavigate';
import { openCourse, useStore } from '../store';
import { isAppleOS, modShortcut, usePhysicalKeyboard } from '../utils/platform';
import { usePhoneNav } from '../hooks/usePhoneNav';
import { useSyncState } from '../hooks/useSyncState';
import { sectionShown } from './settings/sections';
import { shortcutLetter } from '../utils/escapeKey';
import { scrollIntoViewWithin } from '../utils/scrollWithin';
import { useDialogFocus } from '../hooks/useDialogFocus';
import type {
    SearchResultItem,
    SearchResourceResult,
} from '../types';
import {
    Search, X, Folder, FileText, Link, BookOpen, Settings as SettingsIcon,
    Loader2, RefreshCw, ExternalLink, MessageSquare, CornerDownLeft,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { k } from '../i18n';
import { Button, IconButton } from './ui/Button';
import { safeHref } from '../utils/url';
import { settingEntry } from '../../server/settingsIndex.js';

function useDebounce<T>(value: T, delay: number): T {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        const timer = setTimeout(() => setDebounced(value), delay);
        return () => clearTimeout(timer);
    }, [value, delay]);
    return debounced;
}

// Category config (keys match SearchResultItem.type — singular)

const CATEGORIES = [
    { key: 'project' as const, label: k("Courses"), icon: Folder, color: 'text-accent-fg', bg: 'bg-[color-mix(in_srgb,rgb(var(--accent-rgb))_10%,white)] dark:bg-[color-mix(in_srgb,rgb(var(--accent-rgb))_10%,#1e293b)]' },
    { key: 'node' as const, label: k("Topics"), icon: FileText, color: 'text-blue-600 dark:text-blue-400', bg: 'bg-blue-50 dark:bg-blue-950' },
    { key: 'resource' as const, label: k("Resources"), icon: Link, color: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-50 dark:bg-emerald-950' },
    { key: 'document' as const, label: k("Documents"), icon: BookOpen, color: 'text-amber-600 dark:text-amber-400', bg: 'bg-amber-50 dark:bg-amber-950' },
    { key: 'setting' as const, label: k("Settings"), icon: SettingsIcon, color: 'text-secondary', bg: 'bg-canvas' },
];

/** Inside a course the heading says which half of the library a group is from. */
const HERE: Partial<Record<SearchResultItem['type'], string>> = {
    node: k("Topics in this course"), resource: k("Resources in this course"), document: k("Documents in this course"),
};
const ELSEWHERE: Partial<Record<SearchResultItem['type'], string>> = {
    node: k("Topics in other courses"), resource: k("Resources in other courses"), document: k("Documents in other courses"),
};

/** The project's colour; null for a setting, whose chip is the app's own grey. */
function getItemColor(item: SearchResultItem): string | null {
    switch (item.type) {
        case 'project': return item.color;
        case 'node': return item.projectColor || '#3B82F6';
        case 'resource': return item.projectColor || '#3B82F6';
        case 'document': return item.projectColor || '#3B82F6';
        case 'setting': return null;
    }
}

/** `here`: it stands under "in this course", so its course is not named again. */
function getItemSubtitle(item: SearchResultItem, here: boolean): string {
    if (here) return item.type === 'resource' ? item.nodeTitle || '' : '';
    switch (item.type) {
        case 'project':
            return '';
        case 'node':
            return item.projectName || '';
        case 'resource':
            if (item.projectName && item.nodeTitle) {
                return `${item.projectName} / ${item.nodeTitle}`;
            }
            return item.nodeTitle || item.projectName || '';
        case 'document':
            return item.projectName || '';
        case 'setting':
            // Where it lives: "Accessibility › Reading".
            return [item.pageLabel, item.groupLabel].filter(Boolean).join(' › ');
    }
}

function getItemSnippet(item: SearchResultItem): string {
    switch (item.type) {
        case 'project': return item.snippet;
        case 'node': return item.snippet;
        case 'resource': return item.snippet;
        case 'document': return item.snippet;
        // The other word that found it ("dark" for Theme); the title carries
        // its own highlight otherwise.
        case 'setting': return item.matched;
    }
}

/** Where a result's words were found, said whole: the field's own name
 *  ("description") is the server's word, and one glued into "in {{matchField}}"
 *  read in English in every language. A name or title says nothing new. */
const FOUND_IN: Record<string, string> = {
    description: k("in the description"), summary: k("in the summary"), notes: k("in the notes"),
    url: k("in the link"), content: k("in the text"),
};

function getItemMatchField(item: SearchResultItem): string {
    switch (item.type) {
        case 'project': return item.matchField;
        case 'node': return item.matchField;
        case 'resource': return item.matchField;
        case 'document': return item.matchField;
        // Its field names (keywords, path) mean nothing to a reader; the
        // matched word stands in the snippet instead.
        case 'setting': return '';
    }
}

function getItemMatchRanges(item: SearchResultItem): Array<{ start: number; end: number }> {
    switch (item.type) {
        case 'project': return item.matchRanges;
        case 'node': return item.matchRanges;
        case 'resource': return item.matchRanges;
        case 'document': return item.matchRanges;
        case 'setting': return item.matched ? [] : item.matchRanges;
    }
}

function HighlightedText({ text, ranges }: { text: string; ranges: Array<{ start: number; end: number }> }) {
    if (ranges.length === 0) return <>{text}</>;

    const parts: React.JSX.Element[] = [];
    let last = 0;
    let key = 0;

    for (const { start, end } of ranges) {
        if (start < last) continue;
        if (start > last) {
            parts.push(<span key={key++}>{text.slice(last, start)}</span>);
        }
        parts.push(
            <mark
                key={key++}
                className="bg-yellow-200 dark:bg-yellow-800/60 text-yellow-900 dark:text-yellow-100 rounded-sm"
            >
                {text.slice(start, end)}
            </mark>
        );
        last = end;
    }
    if (last < text.length) {
        parts.push(<span key={key++}>{text.slice(last)}</span>);
    }
    return <>{parts}</>;
}

function ResultItem({
    item,
    here,
    isSelected,
    onSelect,
    onOpenLink,
    onFocusLink,
}: {
    item: SearchResultItem;
    here: boolean;
    isSelected: boolean;
    onSelect: () => void;
    /** A resource's own address, opened only by its own button. */
    onOpenLink: (url: string) => void;
    onFocusLink: () => void;
}) {
    const { t: tr } = useTranslation();
    const cat = CATEGORIES.find(c => c.key === item.type) || CATEGORIES[1];
    const Icon = cat.icon;
    const color = getItemColor(item);

    const subtitle = getItemSubtitle(item, here);

    const snippet = getItemSnippet(item);
    const foundIn = FOUND_IN[getItemMatchField(item)] ?? '';
    // The server measures the ranges in the snippet when there is one and in
    // the title only when there is not, so they belong to that one text.
    const matchRanges = getItemMatchRanges(item);
    const titleRanges = snippet ? [] : matchRanges;

    // Only an address the app would link anywhere else (http/https, no
    // credentials); anything else gets no button at all.
    const link = item.type === 'resource' ? safeHref((item as SearchResourceResult).url) ?? '' : '';

    return (
        // The row is two siblings, never a button in a button: the main one opens the
        // item in the app (click and Enter), the link button is the only way out of it.
        <div
            className={`flex items-start border-b border-slate-100 dark:border-slate-700 last:border-0 ${isSelected
                ? 'bg-accent/10 ring-2 ring-inset ring-accent/60'
                : 'transition-colors hover:bg-slate-50 dark:hover:bg-slate-700/50'
                }`}
        >
        <button data-row="search-result"
            type="button"
            className="flex-1 min-w-0 flex items-start gap-3 px-4 py-3 text-start"
            onClick={onSelect}
        >
            <div
                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${color ? '' : 'bg-track/50'}`}
                style={color ? { backgroundColor: color + '20' } : undefined}
            >
                <Icon className={`w-4 h-4 ${color ? '' : 'text-muted'}`} style={color ? { color } : undefined} />
            </div>
            <div className="flex-1 min-w-0 self-center">
                <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                    <HighlightedText text={item.title} ranges={titleRanges} />
                </p>

                {(subtitle || foundIn) && (
                    <div className="flex items-center gap-2 mt-0.5">
                        {subtitle && (
                            <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
                                {subtitle}
                            </span>
                        )}
                        {foundIn && (
                            <>
                                {subtitle && (
                                    <span className="text-slate-300 dark:text-slate-600">·</span>
                                )}
                                <span className="text-xs text-slate-500 dark:text-slate-400">
                                    {tr(foundIn)}
                                </span>
                            </>
                        )}
                    </div>
                )}

                {snippet && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 line-clamp-2">
                        <HighlightedText text={snippet} ranges={matchRanges} />
                    </p>
                )}
            </div>
        </button>
        {link && (
            <IconButton
                size="sm"
                label={tr("Open “{{title}}” in a new tab", { title: item.title })}
                icon={<ExternalLink className="w-4 h-4" aria-hidden="true" />}
                className="mt-2.5 me-3"
                onFocus={onFocusLink}
                onClick={() => onOpenLink(link)}
            />
        )}
        </div>
    );
}

/** `iconOnly` is the top bar's call, made on its own width (`fitHeader`);
 *  left out, the words show from `sm` up. `bare` is the phone's top bar, where
 *  the magnifier is one icon among icons and rests unfilled like them. `field`
 *  fills its place and reads from the start, like the box it opens
 *  (`PhoneSearch`); a phone has no keys, so it draws no keycap. */
const byTitle = new Intl.Collator().compare;

/** The library's own score for a title holding every word (`matchField` in
 *  server/search.js, three times over for a title): the quick rows stand as its answer will, so the row
 *  Enter opens does not change when the answer lands. */
function titleScore(title: string, tokens: string[]): number {
    const text = title.toLowerCase();
    const scores: number[] = tokens.map(t => (text === t ? 1 : 0.8 - Math.min(text.indexOf(t) / text.length, 0.4) * 0.1));
    return 3 * scores.reduce((sum, n) => sum + n, 0) / scores.length;
}

export default function SearchBar({ iconOnly, bare, field }: { iconOnly?: boolean; bare?: boolean; field?: boolean } = {}) {
    const { t: tr } = useTranslation();
    const [isOpen, setIsOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [selectedIndex, setSelectedIndex] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const resultsRef = useRef<HTMLDivElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    // Keyboard hints are shown by *capability*, not screen width — a phone in
    // landscape clears `sm:` but still has no keys to press.
    const hasKeyboard = usePhysicalKeyboard();
    const phoneNav = usePhoneNav();
    const syncShown = sectionShown('sync', useSyncState());
    const keycap = hasKeyboard && !iconOnly && !field;

    const navigate = useAppNavigate();
    const projects = useStore(s => s.projects);
    const nodes = useStore(s => s.nodes);
    const course = useStore(openCourse);
    const setSearchTarget = useStore(s => s.setSearchTarget);
    const storedResults = useStore(s => s.searchResults);
    const searchResultsQuery = useStore(s => s.searchResultsQuery);
    const searchError = useStore(s => s.searchError);
    const searchLoading = useStore(s => s.searchLoading);
    const performSearch = useStore(s => s.performSearch);
    const setSearchOpen = useStore(s => s.setSearchOpen);
    const openAssistant = useStore(s => s.openAssistant);
    const examFocus = useStore(s => s.examFocus);

    const debouncedQuery = useDebounce(query, 300);
    // The library's answer is shown only for the query it answers: while a
    // new query waits on its debounce, the last one's matches would read as
    // this one's.
    const trimmedQuery = query.trim();
    const searchResults = searchResultsQuery === trimmedQuery ? storedResults : null;
    const searchFailed = searchError !== null && searchError === trimmedQuery;

    // Instant frontend fuzzy results (no network)
    const instantMatches = useMemo(() => {
        if (query.trim().length < 2) return [];
        const tokens = query.toLowerCase().trim().split(/\s+/).filter(t => t.length >= 2);
        if (tokens.length === 0) return [];

        const results: SearchResultItem[] = [];

        for (const p of projects) {
            const nameMatch = tokens.every(t => p.name.toLowerCase().includes(t));
            const descMatch = tokens.every(t => (p.description || '').toLowerCase().includes(t));
            if (nameMatch || descMatch) {
                results.push({
                    type: 'project',
                    projectId: p.id,
                    title: p.name,
                    color: p.color,
                    icon: p.icon,
                    matchField: nameMatch ? 'title' : 'description',
                    snippet: descMatch && !nameMatch ? (p.description || '').slice(0, 100) : '',
                    matchRanges: [],
                    score: nameMatch ? titleScore(p.name, tokens) : 1.5,
                });
            }
        }

        // Topics by title: the outline carries no topic's text, and the
        // library's search below matches Overviews and notes.
        for (const n of nodes) {
            if (tokens.every(t => n.title.toLowerCase().includes(t))) {
                const project = projects.find(p => p.id === n.project_id);
                results.push({
                    type: 'node',
                    projectId: n.project_id,
                    projectName: project?.name,
                    projectColor: project?.color,
                    nodeId: n.id,
                    title: n.title,
                    status: n.status,
                    matchField: 'title',
                    snippet: '',
                    matchRanges: [],
                    score: titleScore(n.title, tokens),
                });
            }
        }

        return results.sort((a, b) => (b.score || 0) - (a.score || 0) || byTitle(a.title, b.title));
    }, [query, projects, nodes]);
    const instantResults = useMemo(() => instantMatches.slice(0, 15), [instantMatches]);

    // The library's answer replaces the quick matches. It reads a query by its
    // words, so where it has no course or topic at all ("C++") the quick ones stay.
    const allResults = useMemo(() => {
        if (!searchResults) return instantResults;
        const quick = (type: SearchResultItem['type']) => instantResults.filter(r => r.type === type);
        // The library's answer has no notes: this course's stay, among its topics by score.
        const notes = new Set(nodes.filter(n => n.is_note).map(n => n.id));
        const quickNotes = instantMatches.filter(r => r.type === 'node' && notes.has(r.nodeId)).slice(0, 15);
        return [
            ...(searchResults.projects.length ? searchResults.projects : quick('project')),
            ...(searchResults.nodes.length
                ? [...searchResults.nodes, ...quickNotes].sort((a, b) => Number('fuzzy' in a) - Number('fuzzy' in b) || (b.score || 0) - (a.score || 0) || byTitle(a.title, b.title))
                : quick('node')),
            ...searchResults.resources,
            ...searchResults.documents,
            // A row drawn only where there are keys, only beside the phone's
            // bottom bar, or on a page this copy leaves out, is not offered
            // where it is not drawn.
            ...(searchResults.settings ?? []).filter(s => {
                const needs = settingEntry(s.id)?.needs;
                return needs === 'keyboard' ? hasKeyboard : needs === 'bottom-bar' ? phoneNav : needs === 'sync' ? syncShown : true;
            }),
        ];
    }, [searchResults, instantResults, instantMatches, nodes, hasKeyboard, phoneNav, syncShown]);

    // Trigger backend search on debounced query, and again in another course:
    // the answer puts the open one first.
    useEffect(() => {
        if (debouncedQuery.trim().length >= 2) {
            performSearch(debouncedQuery);
        }
    }, [debouncedQuery, course, performSearch]);

    // Reset selected index when results change
    useEffect(() => {
        setSelectedIndex(0);
    }, [allResults.length]);

    // Keyboard shortcuts
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            // The letter on any layout (`shortcutLetter`): Caps Lock reports
            // 'K', and on a Russian layout the same key types 'л'.
            if ((e.metaKey || e.ctrlKey) && shortcutLetter(e) === 'k') {
                e.preventDefault();
                setIsOpen(prev => !prev);
            }
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, []);

    // Ctrl+K opens the search over anything, a review session or a dialog too;
    // the assistant would open behind that, or on a page made inert. (The
    // full-screen map makes room for it.)
    const [overCover, setOverCover] = useState(false);
    useLayoutEffect(() => {
        if (!isOpen) return;
        setOverCover([...document.querySelectorAll('[data-owns-keyboard], [aria-modal="true"]')]
            .some(el => el !== panelRef.current && !el.matches('[data-assistant-overlay]')));
    }, [isOpen]);

    // Focus input when opening
    useEffect(() => {
        if (isOpen) {
            setTimeout(() => inputRef.current?.focus(), 50);
        }
    }, [isOpen]);

    // Auto-scroll selected item into view
    useEffect(() => {
        // The results list alone: native scrollIntoView would also scroll the page.
        const list = resultsRef.current;
        if (!list) return;
        scrollIntoViewWithin(list.querySelector<HTMLElement>('[data-selected="true"]'), { boundary: list, block: 'nearest' });
    }, [selectedIndex]);

    const handleClose = () => {
        setIsOpen(false);
        setQuery('');
        setSearchOpen(false);
    };

    // The shared dialog contract: Tab stays in the panel, Escape closes only
    // this when it is on top, focus goes back to the Search button. The input
    // takes focus on a touchscreen too — opening search IS asking to type.
    useDialogFocus(isOpen, panelRef, { onEscape: handleClose, initialFocus: inputRef });

    const handleResultClick = (item: SearchResultItem) => {
        // Navigate straight to the target URL. The router sync (applyRoute) loads
        // the project if needed and reveals the node (expanding its ancestors),
        // so no manual openProject/expand/select dance is required here. A file
        // or a link has no address of its own: the page it stands on opens or
        // shows it (`searchTarget`).
        setSearchTarget(item.type === 'document'
            ? { kind: 'document', id: item.documentId, title: item.title, projectId: item.projectId, words: trimmedQuery }
            : item.type === 'resource' ? { kind: 'resource', id: item.resourceId, nodeId: item.nodeId } : null);
        if (item.type === 'project') navigate(`/project/${item.projectId}`);
        else if (item.type === 'document') navigate(`/project/${item.projectId}/vault`);
        // Settings opens the page, scrolls to the row, flashes it and
        // puts the focus on its control (`revealSetting`).
        else if (item.type === 'setting') navigate(item.href);
        else navigate(`/project/${item.projectId}/tree/${item.nodeId}`);
        handleClose();
    };

    // The library has answered this very query, and with nothing: only then is
    // "No results" true.
    const foundNothing = trimmedQuery.length >= 2 && !searchFailed && searchResults !== null && allResults.length === 0;
    // A mock exam puts the assistant away until it ends (Layout), and Ctrl+K
    // still opens the search there.
    const offersAssistant = foundNothing && !examFocus && !overCover;

    // Asks the assistant the typed words: it sends them itself where it can, and
    // keeps them in its box where it cannot (no model, a draft waiting). The
    // search is closed first, on its own, so focus is back on what opened it
    // before the assistant takes note of where to return it.
    const askAssistant = () => {
        const question = trimmedQuery;
        flushSync(handleClose);
        openAssistant(question, { send: true });
    };

    // Keyboard navigation within results (walks display/grouped order)
    const handleKeyDown = (e: React.KeyboardEvent) => {
        // Keys inside an IME composition (Enter confirms the conversion) are the IME's;
        // Safari has already ended it by then, and says 229.
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSelectedIndex(i => Math.min(i + 1, displayResults.length - 1));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSelectedIndex(i => Math.max(i - 1, 0));
        } else if (e.key === 'Enter' && displayResults[selectedIndex]) {
            e.preventDefault();
            handleResultClick(displayResults[selectedIndex]);
        } else if (e.key === 'Enter' && offersAssistant) {
            e.preventDefault();
            askAssistant();
        }
    };

    // One group per kind, best first. Inside a course each kind stands twice:
    // this course's, then the other courses'. A course's own name and a setting
    // belong to neither half: they stand among this course's by their score.
    // Its near-misses go last of all when another course has a real match.
    const groups = useMemo(() => {
        const found = new Map<string, { key: string; type: SearchResultItem['type']; here: boolean; near: boolean; best: number; items: SearchResultItem[] }>();
        const isHere = (item: SearchResultItem) => course !== null && item.type in HERE && 'projectId' in item && item.projectId === course;
        const isNear = (item: SearchResultItem) => 'fuzzy' in item && !!item.fuzzy;
        const sureElsewhere = allResults.some(item => item.type in HERE && !isHere(item) && !isNear(item));
        for (const item of allResults) {
            const here = isHere(item), near = here && sureElsewhere && isNear(item);
            const key = `${near ? 'near' : here ? 'here' : 'library'}-${item.type}`;
            const group = found.get(key) ?? { key, type: item.type, here, near, best: 0, items: [] };
            group.items.push(item);
            group.best = Math.max(group.best, item.score || 0);
            found.set(key, group);
        }
        const all = [...found.values()].sort((a, b) => b.best - a.best);
        const near = all.filter(g => g.near), rest = all.filter(g => !g.near);
        const others = rest.some(g => g.here) ? rest.filter(g => !g.here && g.type in HERE) : [];
        return [...rest.filter(g => !others.includes(g)), ...others, ...near];
    }, [allResults, course]);

    // In display order: the arrow keys walk the rows as they stand.
    const displayResults = useMemo(() => groups.flatMap(g => g.items), [groups]);

    const totalResults = displayResults.length;
    // Said under the list while this course's matches fill it.
    const elsewhere = groups.some(g => g.here)
        ? groups.reduce((n, g) => n + (!g.here && g.type in HERE ? g.items.length : 0), 0)
        : 0;

    // The typed query stays in the box; Retry asks the library again for it.
    const retry = (
        <Button size="sm" icon={<RefreshCw className="w-4 h-4" aria-hidden="true" />} onClick={() => void performSearch(query)}>
            {tr("Retry")}
        </Button>
    );

    return (
        <>
            {/* The top bar's size (md), like every control in it. */}
            <Button
                variant={bare ? 'quiet' : 'subtle'}
                block={field}
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); setIsOpen(true); }}
                // The name is the visible words ("Search…" and, where it is
                // drawn, the keycap), so a voice user can say what they see;
                // the label stays for the icon-only button, which has none.
                aria-label={keycap ? `${tr("Search…")} ${modShortcut('K')}` : tr("Search…")}
                aria-keyshortcuts={hasKeyboard ? (isAppleOS() ? 'Meta+K' : 'Control+K') : undefined}
                icon={<Search className="w-4 h-4" aria-hidden="true" />}
                trailing={keycap
                    ? <kbd aria-hidden="true" className="px-1.5 py-0.5 text-xs bg-slate-200 dark:bg-slate-600 rounded">{modShortcut('K')}</kbd>
                    : undefined}
                className="touch:min-w-11"
            >
                <span className={field ? 'min-w-0 flex-1 truncate text-start' : iconOnly === undefined ? 'hidden sm:inline' : iconOnly ? 'hidden' : 'inline'}>{tr("Search…")}</span>
            </Button>

            {isOpen && createPortal(
                <div className="fixed inset-0 z-[112]">
                    <div className="absolute inset-0 bg-black/50" onClick={handleClose} />

                    <div className="absolute inset-0 flex items-start justify-center safe-pt-[10vh] safe-px-0 safe-pb-0 pointer-events-none">
                        <div
                            ref={panelRef}
                            role="dialog"
                            aria-modal="true"
                            aria-label={tr("Search")}
                            tabIndex={-1}
                            className="w-full max-w-2xl mx-4 bg-white dark:bg-slate-800 rounded-2xl shadow-2xl overflow-hidden pointer-events-auto outline-none"
                            onClick={e => e.stopPropagation()}
                        >
                            <div className="flex items-center gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-700">
                                <Search className="w-5 h-5 text-slate-400 shrink-0" />
                                <input
                                    ref={inputRef}
                                    type="text"
                                    value={query}
                                    onChange={e => setQuery(e.target.value)}
                                    onKeyDown={handleKeyDown}
                                    placeholder={tr("Search…")}
                                    className="flex-1 min-w-0 bg-transparent text-slate-900 dark:text-white placeholder-slate-400 outline-none text-base"
                                    autoComplete="off"
                                    autoCorrect="off"
                                    autoCapitalize="off"
                                    spellCheck={false}
                                />
                                {searchLoading && (
                                    <Loader2 className="w-4 h-4 text-accent-fg animate-spin shrink-0" />
                                )}
                                <IconButton
                                    size="sm"
                                    onClick={handleClose}
                                    label={tr("Close search")}
                                    icon={<X className="w-5 h-5" aria-hidden="true" />}
                                />
                            </div>

                            {/* The offer's row below takes its height from the list's,
                                so the box is never taller for it. */}
                            <div ref={resultsRef} className={`${offersAssistant ? 'max-h-[calc(60vh-6rem)]' : 'max-h-[60vh]'} overflow-auto`}>
                                {searchFailed && totalResults > 0 && (
                                    <div role="alert" className="flex items-center justify-between gap-3 px-4 py-2 border-b border-slate-200 dark:border-slate-700">
                                        <p className="text-sm text-slate-600 dark:text-slate-300">
                                            {tr("Couldn't search the library. These are quick matches only.")}
                                        </p>
                                        {retry}
                                    </div>
                                )}
                                {totalResults > 0 ? (
                                    groups.map(({ key, type, here, items }) => {
                                        const catConfig = CATEGORIES.find(c => c.key === type)!;
                                        const CatIcon = catConfig.icon;
                                        const half = course !== null && (here ? HERE : ELSEWHERE)[type];
                                        const label = half ? tr(half) : tr(catConfig.label);

                                        return (
                                            <div key={key}>
                                                <div className={`px-4 py-2 text-xs font-semibold ${catConfig.bg} ${catConfig.color} sticky top-0 z-10`}>
                                                    <span className="flex items-center gap-1.5">
                                                        <CatIcon className="w-3 h-3" />
                                                        {label}
                                                        <span className="text-slate-500 dark:text-slate-400 font-normal">({items.length})</span>
                                                    </span>
                                                </div>
                                                {items.map((item, idx) => {
                                                    const globalIdx = displayResults.indexOf(item);
                                                    return (
                                                        <div key={`${key}-${idx}`} data-selected={globalIdx === selectedIndex}>
                                                            <ResultItem
                                                                item={item}
                                                                here={here}
                                                                isSelected={globalIdx === selectedIndex}
                                                                onSelect={() => handleResultClick(item)}
                                                                onOpenLink={(url) => window.open(url, '_blank', 'noopener,noreferrer')}
                                                                onFocusLink={() => setSelectedIndex(globalIdx)}
                                                            />
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        );
                                    })
                                ) : searchFailed ? (
                                    <div role="alert" className="px-4 py-8 flex flex-col items-center gap-3 text-center">
                                        <p className="text-sm text-slate-600 dark:text-slate-300">
                                            {tr("Couldn't search the library.")}
                                        </p>
                                        {retry}
                                    </div>
                                ) : trimmedQuery.length >= 2 && searchResults === null ? (
                                    // Not answered yet: "No results" here would be a guess.
                                    <div className="px-4 py-8 text-center text-sm text-slate-500 dark:text-slate-400">
                                        {tr("Searching…")}
                                    </div>
                                ) : foundNothing ? (
                                    <div className={`px-4 pt-8 ${offersAssistant ? '' : 'pb-8'} text-center`}>
                                        <Search className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
                                        <p className="text-sm text-slate-500 dark:text-slate-400 break-words line-clamp-3">
                                            {tr("No results for “{{query}}”", { query })}
                                        </p>
                                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                                            {tr("Try different keywords or check for typos")}
                                        </p>
                                    </div>
                                ) : (
                                    <div className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                                        <p className="text-sm">{tr("Start typing to search…")}</p>
                                        <p className="text-xs mt-1 text-slate-500 dark:text-slate-400">
                                            {tr("Searches courses, topics, resources, documents and settings")}
                                        </p>
                                    </div>
                                )}
                            </div>

                            {/* Outside the scroll, so large text on a short screen never
                                hides it. With no AI connected the assistant opens on its
                                own "connect a model" notice, as from the top bar. */}
                            {offersAssistant && (
                                <div className="px-4 pt-4 pb-8 flex justify-center">
                                    <Button
                                        onClick={askAssistant}
                                        aria-keyshortcuts={hasKeyboard ? 'Enter' : undefined}
                                        icon={<MessageSquare className="w-4 h-4" aria-hidden="true" />}
                                        trailing={hasKeyboard
                                            ? <kbd aria-hidden="true" className="px-1 py-1 bg-fill rounded"><CornerDownLeft className="w-3.5 h-3.5" /></kbd>
                                            : undefined}
                                    >
                                        {tr("Ask the assistant")}
                                    </Button>
                                </div>
                            )}

                            {totalResults > 0 && (
                                <div className="px-4 py-2 border-t border-slate-200 dark:border-slate-700 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                                    <span>
                                        {tr("{{totalResults}} results", { count: totalResults, totalResults })}
                                        {elsewhere > 0 && ` · ${tr("{{n}} in other courses", { n: elsewhere })}`}
                                        {searchLoading && ` ${tr("· searching...")}`}
                                    </span>
                                    <div className={`items-center gap-3 ${hasKeyboard ? 'flex' : 'hidden'}`}>
                                        <span>
                                            <kbd className="px-1 py-0.5 bg-slate-100 dark:bg-slate-700 rounded">↑↓</kbd> {tr("navigate")}
                                        </span>
                                        <span>
                                            <kbd className="px-1 py-0.5 bg-slate-100 dark:bg-slate-700 rounded">↵</kbd> {tr("open")}
                                        </span>
                                        <span>
                                            <kbd className="px-1 py-0.5 bg-slate-100 dark:bg-slate-700 rounded">esc</kbd> {tr("close")}
                                        </span>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </>
    );
}