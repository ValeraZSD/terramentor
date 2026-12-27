import { useEffect, useLayoutEffect, useRef, useState, useMemo } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useAppNavigate } from '../hooks/useAppNavigate';
import { useStore } from '../store';
import { isAppleOS, modShortcut, usePhysicalKeyboard } from '../utils/platform';
import { usePhoneNav } from '../hooks/usePhoneNav';
import { useSyncState } from '../hooks/useSyncState';
import { sectionShown } from './settings/sections';
import { shortcutLetter } from '../utils/escapeKey';
import { scrollIntoViewWithin } from '../utils/scrollWithin';
import { useDialogFocus } from '../hooks/useDialogFocus';
import type {
    SearchResultItem,
    SearchProjectResult,
    SearchNodeResult,
    SearchResourceResult,
    SearchDocumentResult,
    SearchSettingResult,
} from '../types';
import {
    Search, X, Folder, FileText, Link, BookOpen, Settings as SettingsIcon,
    Loader2, RefreshCw, ExternalLink, MessageSquare, CornerDownLeft,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { k } from '../i18n';
import { Button, IconButton } from './ui/Button';
import { safeHref } from '../utils/url';
import { capResults } from '../utils/searchCap';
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

function getItemSubtitle(item: SearchResultItem): string {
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
    isSelected,
    onSelect,
    onOpenLink,
    onFocusLink,
}: {
    item: SearchResultItem;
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

    const subtitle = getItemSubtitle(item);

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
            <div className="flex-1 min-w-0">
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
    const currentProjectId = useStore(s => s.currentProjectId);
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
    const instantResults = useMemo(() => {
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
                    score: nameMatch ? 0.9 : 0.5,
                });
            }
        }

        // Topics by title: the outline carries no topic's text, and the
        // library's search below matches Overviews and notes.
        for (const n of nodes) {
            if (currentProjectId && n.project_id !== currentProjectId) continue;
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
                    score: 0.85,
                });
            }
        }

        return results.sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 15);
    }, [query, projects, nodes, currentProjectId]);

    // Combine backend results with instant results, deduplicating by type+id+title
    const allResults = useMemo(() => {
        if (!searchResults) return instantResults;

        const combined: SearchResultItem[] = [];
        const seen = new Set<string>();

        for (const item of [
            ...searchResults.projects,
            ...searchResults.nodes,
            ...searchResults.resources,
            ...searchResults.documents,
            // A row drawn only where there are keys, only beside the phone's
            // bottom bar, or on a page this copy leaves out, is not offered
            // where it is not drawn.
            ...(searchResults.settings ?? []).filter(s => {
                const needs = settingEntry(s.id)?.needs;
                return needs === 'keyboard' ? hasKeyboard : needs === 'bottom-bar' ? phoneNav : needs === 'sync' ? syncShown : true;
            }),
        ]) {
            const itemId = item.type === 'node'
                ? (item as SearchNodeResult).nodeId
                : item.type === 'resource'
                    ? (item as SearchResourceResult).nodeId
                    : item.type === 'document'
                        ? (item as SearchDocumentResult).documentId
                        : item.type === 'setting'
                            ? (item as SearchSettingResult).id
                            : item.projectId;
            const key = `${item.type}-${itemId}-${item.title}`;
            if (!seen.has(key)) {
                seen.add(key);
                combined.push(item);
            }
        }

        for (const item of instantResults) {
            const itemId = item.type === 'node'
                ? (item as SearchNodeResult).nodeId
                : item.type === 'project'
                    ? (item as SearchProjectResult).projectId
                    : 0;
            const key = `${item.type}-${itemId}-${item.title}`;
            if (!seen.has(key)) {
                seen.add(key);
                combined.push(item);
            }
        }

        return capResults(combined, 30);
    }, [searchResults, instantResults, hasKeyboard, phoneNav, syncShown]);

    // Trigger backend search on debounced query
    useEffect(() => {
        if (debouncedQuery.trim().length >= 2) {
            performSearch(debouncedQuery);
        }
    }, [debouncedQuery, performSearch]);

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
        // so no manual openProject/expand/select dance is required here.
        if (item.type === 'project') {
            navigate(`/project/${item.projectId}`);
        } else if (item.type === 'node') {
            const nodeItem = item as SearchNodeResult;
            navigate(`/project/${nodeItem.projectId}/tree/${nodeItem.nodeId}`);
        } else if (item.type === 'resource') {
            const resItem = item as SearchResourceResult;
            navigate(`/project/${resItem.projectId}/tree/${resItem.nodeId}`);
        } else if (item.type === 'document') {
            const docItem = item as SearchDocumentResult;
            navigate(docItem.nodeId
                ? `/project/${docItem.projectId}/tree/${docItem.nodeId}`
                : `/project/${docItem.projectId}`);
        } else if (item.type === 'setting') {
            // Settings opens the page, scrolls to the row, flashes it and
            // puts the focus on its control (`revealSetting`).
            navigate((item as SearchSettingResult).href);
        }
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

    // Group results by category for display
    const groupedResults = useMemo(() => {
        const groups: Record<string, SearchResultItem[]> = {};
        for (const item of allResults) {
            const key = item.type;
            if (!groups[key]) groups[key] = [];
            groups[key].push(item);
        }
        return groups;
    }, [allResults]);

    // Flattened in *display* (grouped) order — keyboard navigation walks this so
    // the highlight moves one visible row at a time instead of following the
    // score-sorted order of `allResults` (which interleaves categories).
    const displayResults = useMemo(
        () => Object.values(groupedResults).flat(),
        [groupedResults]
    );

    const totalResults = displayResults.length;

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
                <div className="fixed inset-0 z-[9999]">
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
                                    className="flex-1 bg-transparent text-slate-900 dark:text-white placeholder-slate-400 outline-none text-base"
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
                                    Object.entries(groupedResults).map(([category, items]) => {
                                        const catConfig = CATEGORIES.find(c => c.key === category);
                                        if (!catConfig || items.length === 0) return null;
                                        const CatIcon = catConfig.icon;

                                        return (
                                            <div key={category}>
                                                <div className={`px-4 py-2 text-xs font-semibold ${catConfig.bg} ${catConfig.color} sticky top-0 z-10`}>
                                                    <span className="flex items-center gap-1.5">
                                                        <CatIcon className="w-3 h-3" />
                                                        {tr(catConfig.label)}
                                                        <span className="text-slate-500 dark:text-slate-400 font-normal">({items.length})</span>
                                                    </span>
                                                </div>
                                                {items.map((item, idx) => {
                                                    const globalIdx = displayResults.indexOf(item);
                                                    return (
                                                        <div key={`${category}-${idx}`} data-selected={globalIdx === selectedIndex}>
                                                            <ResultItem
                                                                item={item}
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