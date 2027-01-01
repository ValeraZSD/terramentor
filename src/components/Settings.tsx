import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useAppNavigate } from '../hooks/useAppNavigate';
import { ChevronLeft } from 'lucide-react';
import { ListRow, ListSection } from './ui/List';
import { Button } from './ui/Button';
import { useTranslation } from 'react-i18next';
import { useSettingsSnapshot } from './settings/settingsSnapshot';
import LearningSettings from './settings/LearningSettings';
import GeneralSettings from './settings/GeneralSettings';
import AccessibilitySettings from './settings/AccessibilitySettings';
import WebSettings from './settings/WebSettings';
import DevicesSettings from './settings/DevicesSettings';
import LibrarySettings from './settings/LibrarySettings';
import AISettings from './settings/AISettings';
import SyncSettings from './settings/SyncSettings';
import { PHONE_LIBRARY_SUMMARY, SETTINGS_SECTIONS, SETTINGS_SUBPAGES, sectionShown, settingsPlaceOf, TWO_PANE_REM, type SettingsSection, type SettingsSubPage } from './settings/sections';
import { SubPageContext } from './settings/SubPage';
import { useSyncState } from '../hooks/useSyncState';
import { revealSetting } from '../utils/settingTarget';
import { useElementWidth } from '../hooks/useElementWidth';
import { useRootFontSize } from '../hooks/useRootFontSize';
import { useAppBack } from '../utils/appBack';
import { usePhoneNav } from '../hooks/usePhoneNav';
import UpdateCard from './update/UpdateCard';
import { phoneApp } from '../phoneApp';

/**
 * The Settings screen: which section is open, and how a reader moves between
 * them. The section is the address (`/settings#ai`, `#ai/labs-screen-teacher`
 * for one row in it); nothing else holds it. A page INSIDE a section
 * (`settings/SubPage.tsx`: the visuals, the records) is an address too,
 * `/settings#visuals`, and is opened and left the same way, one level deeper.
 *
 * Two shapes, chosen by Settings' OWN width (`TWO_PANE_REM`), the way every
 * phone and tablet settings app does it:
 *  - narrow (a phone, a narrow window): one pane at a time. `/settings` is a
 *    list of the sections; a row opens its section as a page of its own,
 *    a history entry, so the phone's back returns to the list. On a section
 *    the header's back arrow goes UP to the list (`useAppBack`), even when a
 *    link elsewhere in the app opened it.
 *  - wide: the rail beside the open section, `/settings` showing General.
 *    Choosing in the rail REPLACES the address, as a split view does: the
 *    browser's back leaves Settings rather than replaying the rail.
 *
 * An inner page is a history entry in both shapes: it is somewhere the reader
 * went, and back returns to the row it was opened from, where it was. Leaving
 * one by the rail keeps the section it was opened from one step back.
 *
 * Each section is its own component in `settings/`; they stay MOUNTED and are
 * toggled with `hidden`, so an autosave in flight and a connection check
 * survive moving between them.
 */
export default function Settings() {
    const { t: tr } = useTranslation();
    const location = useLocation();
    const navigate = useAppNavigate();

    const scrollerRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(scrollerRef);
    const rootPx = useRootFontSize();
    // Width 0 is "not measured yet" (the first render, a test without layout):
    // the wide shape, which shows every section's name.
    const narrow = width > 0 && width < TWO_PANE_REM * rootPx;
    const phone = usePhoneNav();

    const { tab, target, section: named, sub, address } = settingsPlaceOf(location.hash);
    // "Account & sync" is offered only where this copy can connect. A link to
    // it is followed while that is not known yet, so it does not open General
    // first and then jump.
    const sync = useSyncState();
    const sections = SETTINGS_SECTIONS.filter(s => sectionShown(s.id, sync));
    const chosen = named && (sectionShown(named, sync) || (named === 'sync' && sync === null)) ? named : null;
    // What the content area shows: the chosen section, else General beside the
    // rail, else (narrow, nothing chosen) the list and no section.
    const shown: SettingsSection | null = chosen ?? (narrow ? null : 'general');
    /** This page was opened from the one above it, which is the entry before it. */
    const fromUp = (location.state as { fromUp?: boolean } | null)?.fromUp === true;

    // One level up: from an inner page to its section, from a section to the
    // list. Opened from there, that is the entry before this one, so going back
    // keeps the history a phone expects; opened from a link, the level above
    // takes this entry's place.
    const up = () => {
        if (fromUp) navigate(-1);
        else navigate(sub ? `/settings#${chosen}` : '/settings', { replace: true, chosen: true });
    };
    const open = (s: SettingsSection) => {
        if (s === chosen) { if (sub) up(); return; }
        if (narrow) navigate(`/settings#${s}`, { state: { fromUp: true } });
        else navigate(`/settings#${s}`, { replace: true, chosen: true });
    };
    // Where the section was scrolled to when an inner page was opened from it.
    const leftAt = useRef(0);
    const openSub = (s: SettingsSubPage) => {
        if (!sub) leftAt.current = scrollerRef.current?.scrollTop ?? 0;
        // From another inner page the entry before is that page, not the section.
        navigate(`/settings#${s}`, { state: { fromUp: sub === null } });
    };
    const openSubNow = useRef(openSub);
    openSubNow.current = openSub;
    const inner = useMemo(() => ({ sub, open: (s: SettingsSubPage) => openSubNow.current(s) }), [sub]);
    useAppBack(sub || (narrow && chosen) ? () => { up(); return true; } : null);

    // An address from before these pages is rewritten to where those settings
    // are now: an old section (`#data`, `#search`), or a row that has moved to
    // an inner page since the link was made (`#library/recently-deleted`).
    const moved = address !== '' && address !== tab;
    useEffect(() => {
        if (moved) navigate(`/settings#${address}${target ? `/${target}` : ''}`, { replace: true, state: location.state });
        // The hash too: an address typed into the bar after the first load is a
        // new hash under the same key ("default"), and must be rewritten as well.
    }, [location.key, location.hash]);  // eslint-disable-line react-hooks/exhaustive-deps

    // A section is a new page: it opens at its top, and so does the list on
    // the way back. A section returned to from its own inner page is where it
    // was left. Layout effect, so the old offset is never painted.
    const page = `${shown ?? ''}/${sub ?? ''}`;
    const scrolledPage = useRef<{ shown: SettingsSection | null; sub: SettingsSubPage | null } | null>(null);
    useLayoutEffect(() => {
        const prev = scrolledPage.current;
        scrolledPage.current = { shown, sub };
        const returned = prev?.sub && !sub && prev.shown === shown;
        if (scrollerRef.current) scrollerRef.current.scrollTop = returned ? leftAt.current : 0;
        if (!sub) leftAt.current = 0;
    }, [page]);  // eslint-disable-line react-hooks/exhaustive-deps
    // One setting the link pointed at (`#jobs/embeddings`), brought into view and
    // flashed once its page is showing, a frame later so the page that
    // was `hidden` a moment ago has a layout. Keyed on the navigation and the
    // hash, so the same link followed twice flashes twice and an address typed
    // into the bar is followed too. The target then leaves the
    // address: a reload is a visit to the section, not a second arrival.
    // The wait for a row outlives that rewrite (it is the same section), and
    // ends when the reader leaves the section or Settings.
    const stopReveal = useRef<() => void>(() => {});
    useEffect(() => {
        if (!target || !chosen || moved) return;
        const raf = requestAnimationFrame(() => {
            stopReveal.current();
            stopReveal.current = revealSetting(target, scrollerRef.current);
            navigate(`/settings#${address}`, { replace: true, state: location.state });
        });
        return () => cancelAnimationFrame(raf);
    }, [location.key, location.hash]);  // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => () => stopReveal.current(), [page]);

    // Read once here and handed to the sections that start from it.
    const snapshot = useSettingsSnapshot();

    const current = SETTINGS_SECTIONS.find(s => s.id === shown);
    // Narrow with a section open, the page is that section and its name is the
    // title; everywhere else the page is Settings.
    const onSectionPage = narrow && current != null;
    const subLabel = sub ? tr(SETTINGS_SUBPAGES[sub].label) : null;

    // Narrow, the row pressed is gone once its page opens, and focus would fall
    // to the body: a screen reader would announce nothing and Tab would start
    // over from the top of the app. So focus follows the page: the title of the
    // section opened, or the row of the section just left on the way back. Only
    // on a move between pages of the narrow shape, never on the first load or a
    // resize between the two shapes. An inner page does the same in both shapes:
    // its row is gone there too.
    const headingRef = useRef<HTMLHeadingElement>(null);
    const listRef = useRef<HTMLElement>(null);
    const subHeadingRef = useRef<HTMLHeadingElement>(null);
    const lastPage = useRef<{ shown: SettingsSection | null; sub: SettingsSubPage | null; narrow: boolean } | null>(null);
    useEffect(() => {
        const prev = lastPage.current;
        lastPage.current = { shown, sub, narrow };
        if (!prev || prev.narrow !== narrow || (prev.shown === shown && prev.sub === sub)) return;
        const focus = (el: HTMLElement | null | undefined) => el?.focus({ preventScroll: true });
        if (sub) focus(narrow ? headingRef.current : subHeadingRef.current);
        else if (prev.sub && prev.shown === shown) {
            // The row on the page now showing: a hidden page may link there too.
            const opener = [...(scrollerRef.current?.querySelectorAll<HTMLElement>(`[data-opens="${prev.sub}"]`) ?? [])]
                .find(el => !el.closest('[hidden]'));
            focus(opener ?? (narrow ? headingRef.current : null));
        } else if (!narrow) return;
        else if (shown) focus(headingRef.current);
        else if (prev.shown) focus(listRef.current?.querySelector<HTMLElement>(`[data-section="${prev.shown}"]`));
    }, [page, narrow]);  // eslint-disable-line react-hooks/exhaustive-deps

    return (
        // The scrollbar's room is kept whether or not the section is long, so
        // opening a short one never moves the measured width across the line
        // between the two shapes.
        <div ref={scrollerRef} className="h-full overflow-auto [scrollbar-gutter:stable] page-canvas [--lane:28rem]" data-settings-root>
            {/* THE COLUMN IS A MEASURE, NOT THE SCREEN. A setting is its name
                on the left and its control on the right, so the column's width
                is the distance the eye travels from one to the other: 624px at
                most (56rem less the 12rem rail, the 2rem gap and the padding),
                centred on a wide screen. Panels that measure their own box take
                the shape that width gives them: five background tiles across,
                and the provider list as one column. The column wraps
                `text-pretty` (inherited, so every description in it does), so
                a two-line description at this width does not end on one word
                ("contrast.", "minutes."). */}
            <div className={`max-w-4xl mx-auto pb-12 text-pretty ${narrow ? 'p-4' : 'p-6'}`}>
                <div className={narrow ? 'mb-4' : 'mb-6'}>
                    <h1 ref={headingRef} tabIndex={-1} className="text-title text-strong focus:outline-none">
                        {onSectionPage ? subLabel ?? tr(current.label) : tr("Settings")}
                    </h1>
                </div>

                {/* What the mark on the phone's Settings place is about: on the
                    list, or beside the rail everywhere but on Library & about,
                    which has the same button in its Updates row. */}
                {phone && (narrow ? !current : shown !== 'library') && <UpdateCard />}

                <div className={narrow ? '' : 'flex items-start gap-8'}>
                    {narrow ? (
                        // THE LIST: one row per section, its name, what it
                        // holds, and a chevron that says a page opens.
                        !current && (
                            <nav ref={listRef} aria-label={tr("Settings sections")}>
                                <ListSection list className="mb-0">
                                    {sections.map(s => {
                                        const Icon = s.icon;
                                        return (
                                            <ListRow
                                                key={s.id}
                                                icon={<Icon />}
                                                label={tr(s.label)}
                                                hint={tr(s.id === 'library' && phoneApp() ? PHONE_LIBRARY_SUMMARY : s.summary)}
                                                onOpen={() => open(s.id)}
                                                data-row
                                                data-section={s.id}
                                            />
                                        );
                                    })}
                                </ListSection>
                            </nav>
                        )
                    ) : (
                        // THE RAIL, beside the section; the open one is lit.
                        <nav aria-label={tr("Settings sections")} className="flex flex-col gap-1 w-48 shrink-0 sticky top-2">
                            {sections.map(s => {
                                const active = shown === s.id;
                                const Icon = s.icon;
                                return (
                                    <button
                                        key={s.id}
                                        type="button"
                                        data-tab
                                        data-section={s.id}
                                        onClick={() => open(s.id)}
                                        aria-current={active ? 'page' : undefined}
                                        className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium text-start transition ${active
                                            ? 'bg-accent/10 text-accent-fg'
                                            : 'text-secondary can-hover:hover:bg-fill-page/60'}`}
                                    >
                                        <Icon className="w-4 h-4 shrink-0" />
                                        {tr(s.label)}
                                    </button>
                                );
                            })}
                        </nav>
                    )}

                    {/* A section's first caption stands on the line of the rail's
                        first item (20px of text in its 36px), and a section that
                        opens on a card has its top edge at the item's. */}
                    <div className={`flex-1 min-w-0 ${narrow || sub ? '' : '[&>div>section:first-child>h2:first-child]:pt-2 [&>div>div:first-child>section:first-child>h2:first-child]:pt-2'}`}>
                        {/* Beside the rail an inner page says where it is and
                            the way up; narrow, the title and the header's
                            arrow already do. */}
                        {!narrow && current && subLabel && (
                            <div className="mb-4">
                                <Button variant="quiet" size="sm" className="-ms-3" onClick={up} data-up icon={<ChevronLeft className="w-4 h-4" aria-hidden="true" />}>
                                    {tr(current.label)}
                                </Button>
                                <h2 ref={subHeadingRef} tabIndex={-1} data-subpage-title className="mt-1 text-heading text-strong focus:outline-none">{subLabel}</h2>
                            </div>
                        )}
                        <SubPageContext.Provider value={inner}>
                        <GeneralSettings active={shown === 'general'} />
                        <SyncSettings active={shown === 'sync'} />
                        <AccessibilitySettings active={shown === 'accessibility'} />
                        <LearningSettings active={shown === 'learning'} snapshot={snapshot} />
                        <AISettings active={shown === 'ai'} snapshot={snapshot} />
                        <WebSettings active={shown === 'web'} snapshot={snapshot} />
                        <DevicesSettings active={shown === 'devices'} />
                        <LibrarySettings active={shown === 'library'} />
                        </SubPageContext.Provider>
                    </div>
                </div>
            </div>
        </div>
    );
}
