import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { House, FolderOpen, Map as MapIcon, Settings } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useStore } from '../store';
import { FOCUS_RING } from './ui/vocabulary';
import { useCanHover } from '../utils/platform';
import { updateView } from './update/updateView';
import { useWordsFit } from '../hooks/useWordsFit';

type Place = 'today' | 'projects' | 'atlas' | 'settings';

/** A field that brings up the on-screen keyboard (a date or a colour opens a
 *  picker instead, and a read-only field nothing). */
function takesTyping(el: Element | null): boolean {
    if (!(el instanceof HTMLElement)) return false;
    if (el.isContentEditable) return true;
    if (el instanceof HTMLTextAreaElement) return !el.readOnly;
    if (!(el instanceof HTMLInputElement) || el.readOnly) return false;
    return !['button', 'checkbox', 'color', 'date', 'datetime-local', 'file', 'hidden', 'image', 'month', 'radio', 'range', 'reset', 'submit', 'time', 'week'].includes(el.type);
}

/** The window's height with no keyboard, per width (a turn of the phone is a
 *  new width), so a browser that shrinks the window for the keyboard is read
 *  the same as one that shrinks only the visual viewport. Taken afresh
 *  whenever no text field has the focus (no keyboard then), so a window
 *  made shorter at the same width (a split screen) is not read as a
 *  keyboard. */
const restHeight = { width: 0, height: 0 };

function noteRestHeight() {
    restHeight.width = window.innerWidth;
    restHeight.height = window.innerHeight;
}

/** Whether the on-screen keyboard takes part of the screen. Without
 *  `visualViewport` there is no telling, so a focused field is taken as typing. */
function keyboardUp(): boolean {
    const vv = window.visualViewport;
    if (!vv) return true;
    if (restHeight.width !== window.innerWidth) { restHeight.width = window.innerWidth; restHeight.height = 0; }
    restHeight.height = Math.max(restHeight.height, window.innerHeight);
    return restHeight.height - vv.height * vv.scale > 150;
}

/** True while the on-screen keyboard is up for a text field on a touch
 *  screen: a bar above it would only take rows from what is being typed
 *  (Android hides its bottom bar there too). The keyboard, not the focus alone:
 *  Android's Back closes the keyboard and leaves the field focused, and the
 *  places must come back then. */
function useTyping(): boolean {
    const touch = !useCanHover();
    const [typing, setTyping] = useState(() => touch && takesTyping(document.activeElement) && keyboardUp());
    useEffect(() => {
        if (!touch) { setTyping(false); return; }
        const update = () => {
            const field = takesTyping(document.activeElement);
            if (!field) noteRestHeight();
            setTyping(field && keyboardUp());
        };
        update();
        let timer = 0;
        // After the move, so a focus going from one field to the next never
        // shows the bar for a frame.
        const out = () => { window.clearTimeout(timer); timer = window.setTimeout(update, 0); };
        const vv = window.visualViewport;
        document.addEventListener('focusin', update);
        document.addEventListener('focusout', out);
        vv?.addEventListener('resize', update);
        window.addEventListener('resize', update);
        return () => {
            window.clearTimeout(timer);
            document.removeEventListener('focusin', update);
            document.removeEventListener('focusout', out);
            vv?.removeEventListener('resize', update);
            window.removeEventListener('resize', update);
        };
    }, [touch]);
    return typing;
}

/**
 * The app's places at the bottom of a phone, where the thumb is: Today,
 * Projects, Atlas and Settings, always reachable, inside a course too (a
 * course belongs to Projects, so that one is lit there). Phone only
 * (`usePhoneNav`); a wider window keeps them in the top bar.
 *
 * In normal flow under the page, never `fixed`: the page's last row ends above
 * it and nothing scrolls under it. It publishes its height as `--phone-nav-h`
 * so the few things that float at the bottom edge (the task dock) stand on it.
 */
export default function PhoneNavBar() {
    const { t } = useTranslation();
    const view = useStore(s => s.view);
    const setView = useStore(s => s.setView);
    const status = useStore(s => s.updateStatus);
    const iconsOnly = useStore(s => s.phoneNavIconsOnly);
    const typing = useTyping();
    const ref = useRef<HTMLElement | null>(null);

    useEffect(() => {
        const root = document.documentElement;
        const el = ref.current;
        if (!el || typing) { root.style.setProperty('--phone-nav-h', '0px'); return; }
        const publish = () => root.style.setProperty('--phone-nav-h', `${el.offsetHeight}px`);
        publish();
        const ro = new ResizeObserver(publish);
        ro.observe(el);
        return () => { ro.disconnect(); root.style.setProperty('--phone-nav-h', '0px'); };
    }, [typing]);

    // Something to do about an update: the Settings place carries the mark,
    // and Settings → Library & about holds the button.
    const update = updateView(status);
    const updateWaits = status?.controls !== false && (update.kind === 'available' || update.kind === 'ready' || update.kind === 'failed');

    const here: Place | null = view === 'workspace' ? 'projects'
        : view === 'today' || view === 'projects' || view === 'atlas' || view === 'settings' ? view : null;
    const places: { key: Place; label: string; icon: LucideIcon }[] = [
        { key: 'today', label: t("Today"), icon: House },
        { key: 'projects', label: t("Projects"), icon: FolderOpen },
        { key: 'atlas', label: t("Atlas"), icon: MapIcon },
        { key: 'settings', label: t("Settings"), icon: Settings },
    ];

    // Each place says its name under its icon: a house, a folder and a folded
    // map each have more than one fair reading, and the word settles it.
    // Each word whole, on one line, in a quarter of the bar, or the icons
    // alone (`useWordsFit`); the icons alone too when the learner chose them
    // (Settings → General). Without words the bar is shorter and the current
    // place's mark a full circle, not the pill a word sits under.
    const ghostRef = useRef<HTMLDivElement | null>(null);
    const fits = useWordsFit(ghostRef, `${places.map(p => p.label).join('|')}|${typing}`);
    const words = fits && !iconsOnly;

    if (typing) return null;
    return (
        <nav
            ref={ref}
            aria-label={t("Main")}
            data-phone-nav=""
            className="relative shrink-0 grid grid-cols-4 bg-white dark:bg-slate-800 border-t border-slate-200 dark:border-slate-700 safe-px-1 safe-pb-0"
        >
            <div ref={ghostRef} aria-hidden="true" className="absolute inset-x-0 top-0 grid grid-cols-4 safe-px-1 overflow-hidden invisible pointer-events-none">
                {places.map(p => (
                    <span key={p.key} className="min-w-0">
                        <span data-word="" className="block px-0.5 text-center text-xs font-semibold leading-tight whitespace-nowrap">{p.label}</span>
                    </span>
                ))}
            </div>
            {places.map(({ key, label, icon: Icon }) => {
                const on = here === key;
                const mark = key === 'settings' && updateWaits;
                return (
                    <button
                        key={key}
                        type="button"
                        data-tab=""
                        data-place={key}
                        // In a course, Projects is the place it belongs to, not this page.
                        aria-current={on ? (view === key ? 'page' : 'true') : undefined}
                        onClick={() => setView(key)}
                        className={`group flex min-w-0 flex-col items-center justify-center gap-1 ${words ? 'pt-2 pb-1.5 min-h-16' : 'min-h-14'} rounded-lg ${FOCUS_RING}`}
                    >
                        <span data-place-mark="" className={`relative flex shrink-0 items-center justify-center ${words ? 'h-8 w-14 max-w-full' : 'h-11 w-11'} rounded-full transition-colors ${on
                            ? 'bg-accent/15 text-accent-fg'
                            : 'text-slate-600 dark:text-slate-300 group-active:bg-slate-100 dark:group-active:bg-slate-700 can-hover:group-hover:bg-slate-100 dark:can-hover:group-hover:bg-slate-700'}`}>
                            <Icon className="w-6 h-6" strokeWidth={on ? 2.25 : 1.75} aria-hidden="true" />
                            {mark && <span data-update-dot className={`absolute ${words ? 'top-0.5 end-3' : 'top-1.5 end-1.5'} w-2.5 h-2.5 rounded-full bg-accent-fg ring-2 ring-white dark:ring-slate-800`} aria-hidden="true" />}
                        </span>
                        {/* Its name either way: under the icon, or for a screen reader. */}
                        <span className={words
                            ? `max-w-full px-0.5 text-center text-xs leading-tight whitespace-nowrap ${on ? 'font-semibold text-accent-fg' : 'font-medium text-slate-600 dark:text-slate-300'}`
                            : 'sr-only'}>
                            {label}
                        </span>
                        {mark && <span className="sr-only">, {t("Update available")}</span>}
                    </button>
                );
            })}
        </nav>
    );
}
