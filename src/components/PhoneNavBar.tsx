import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { House, BookOpen, Map as MapIcon, MessageSquare, Settings } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useStore } from '../store';
import { useTopicOverPage } from '../hooks/usePhoneNav';
import { FOCUS_RING } from './ui/vocabulary';
import { useCanHover } from '../utils/platform';
import { updateView } from './update/updateView';
import { useWordsFit } from '../hooks/useWordsFit';
import TalkOrb, { TalkEdge } from './talk/TalkOrb';
import { useTalkAway, useTalkWayName } from './talk/TalkWay';
import { useTalkWord } from './talk/useTalkWords';

type Place = 'today' | 'projects' | 'atlas' | 'settings';

/** A cell as wide as its word, never under a thumb's width. */
const PACKED_CELL = 'flex-auto shrink-0 min-w-[44px]';

/** A field that brings up the on-screen keyboard (a date or a colour opens a
 *  picker instead, and a read-only field nothing). */
function takesTyping(el: Element | null): boolean {
    if (!(el instanceof HTMLElement)) return false;
    if (el.isContentEditable) return true;
    if (el instanceof HTMLTextAreaElement) return !el.readOnly;
    if (!(el instanceof HTMLInputElement) || el.readOnly) return false;
    return !['button', 'checkbox', 'color', 'date', 'datetime-local', 'file', 'hidden', 'image', 'month', 'radio', 'range', 'reset', 'submit', 'time', 'week'].includes(el.type);
}

/** The assistant covers the bar, so typing in it takes no rows from anything;
 *  kept, the bar still holds the button that opened it, and the focus goes
 *  back there when it closes. */
const inAssistant = (el: Element | null) => !!el?.closest('[data-assistant-overlay]');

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
export function useTyping(): boolean {
    const touch = !useCanHover();
    const [typing, setTyping] = useState(() => touch && takesTyping(document.activeElement) && !inAssistant(document.activeElement) && keyboardUp());
    useEffect(() => {
        if (!touch) { setTyping(false); return; }
        const update = () => {
            const field = takesTyping(document.activeElement);
            if (!field) noteRestHeight();
            setTyping(field && !inAssistant(document.activeElement) && keyboardUp());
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
 * Courses, Atlas and Settings, always reachable, inside a course too (a
 * course belongs to Courses, so that one is lit there), and last the
 * assistant, which opens over the page instead of leaving it: a button that
 * opens a dialog, never the current place. Phone only (`usePhoneNav`); a wider
 * window keeps them all in the top bar.
 *
 * While a talk goes on with the assistant closed, the assistant's place shows
 * it: the orb where its icon was, the state in one word where its name was,
 * and the bar's edge carrying the voice. A press leads back to the talk.
 *
 * In normal flow under the page, never `fixed`: the page's last row ends above
 * it and nothing scrolls under it. It publishes its height as `--phone-nav-h`
 * so the few things that float at the bottom edge (a sheet menu) stand on it;
 * the task bar sits in the same flow, right above it.
 */
export default function PhoneNavBar() {
    const { t } = useTranslation();
    const view = useStore(s => s.view);
    const setView = useStore(s => s.setView);
    const status = useStore(s => s.updateStatus);
    const iconsOnly = useStore(s => s.phoneNavIconsOnly);
    const assistantOpen = useStore(s => s.assistantOpen);
    const openAssistant = useStore(s => s.openAssistant);
    const typing = useTyping();
    const overTopic = useTopicOverPage();
    const mapFullscreen = useStore(s => s.mapFullscreen);
    const ref = useRef<HTMLElement | null>(null);

    useEffect(() => {
        const root = document.documentElement;
        const el = ref.current;
        // Under an open topic there is nothing of it to keep clear of.
        if (!el || typing || overTopic) { root.style.setProperty('--phone-nav-h', '0px'); return; }
        const publish = () => root.style.setProperty('--phone-nav-h', `${el.offsetHeight}px`);
        publish();
        const ro = new ResizeObserver(publish);
        ro.observe(el);
        return () => { ro.disconnect(); root.style.setProperty('--phone-nav-h', '0px'); };
    }, [typing, overTopic]);

    // Something to do about an update: the Settings place carries the mark,
    // and Settings → Library & about holds the button.
    const update = updateView(status);
    const updateWaits = status?.controls !== false && (update.kind === 'available' || update.kind === 'ready' || update.kind === 'failed');

    const here: Place | null = view === 'workspace' ? 'projects'
        : view === 'today' || view === 'projects' || view === 'atlas' || view === 'settings' ? view : null;
    const cells: { key: Place | 'assistant'; label: string; icon: LucideIcon }[] = [
        { key: 'today', label: t("Today"), icon: House },
        { key: 'projects', label: t("Courses"), icon: BookOpen },
        { key: 'atlas', label: t("Atlas"), icon: MapIcon },
        { key: 'settings', label: t("Settings"), icon: Settings },
        { key: 'assistant', label: t("Assistant"), icon: MessageSquare },
    ];

    // Each place says its name under its icon: a house, a folder and a folded
    // map each have more than one fair reading, and the word settles it.
    // Each word whole, on one line: in equal cells where the longest fits its
    // fifth of the bar, else in cells as wide as their words with the spare
    // room shared out ("Налаштування" beside "Атлас"), else the icons alone
    // (`useWordsFit`); the icons alone too when the learner chose them
    // (Settings → General). Without words the bar is shorter and the current
    // place's mark a full circle, not the pill a word sits under.
    const ghostRef = useRef<HTMLDivElement | null>(null);
    const packedRef = useRef<HTMLDivElement | null>(null);
    const wordsKey = `${cells.map(c => c.label).join('|')}|${typing}`;
    const fitsEqual = useWordsFit(ghostRef, wordsKey);
    const fitsPacked = useWordsFit(packedRef, wordsKey);
    const words = (fitsEqual || fitsPacked) && !iconsOnly;
    const packed = words && !fitsEqual;

    // The state's words are never what the bar is measured by: a talk that starts changes no other cell. Where
    // one of them would not fit the cell, the assistant keeps its name.
    const talking = useTalkAway();
    const talkName = useTalkWayName();
    const { word, all } = useTalkWord();
    const talkRef = useRef<HTMLSpanElement | null>(null);
    const talkFits = useWordsFit(talkRef, `${all.join('|')}|${talking}|${words}|${packed}|${typing}`);

    if (typing) return null;
    return (
        <nav
            ref={ref}
            aria-label={t("Main")}
            data-phone-nav=""
            // Covered by the full-screen map: no Tab press goes under it.
            inert={mapFullscreen}
            data-cells={packed ? 'packed' : 'equal'}
            className="relative shrink-0 flex bg-white dark:bg-slate-800 border-t border-slate-200 dark:border-slate-700 safe-px-1 safe-pb-0"
        >
            <div ref={ghostRef} aria-hidden="true" className="absolute inset-x-0 top-0 grid grid-cols-5 safe-px-1 overflow-hidden invisible pointer-events-none">
                {cells.map(p => (
                    <span key={p.key} className="min-w-0">
                        <span data-word="" className="block px-0.5 text-center text-xs font-semibold leading-tight whitespace-nowrap">{p.label}</span>
                    </span>
                ))}
            </div>
            <div ref={packedRef} aria-hidden="true" className="absolute inset-x-0 top-0 safe-px-1 overflow-hidden invisible pointer-events-none">
                <div data-word="" className="flex whitespace-nowrap">
                    {cells.map(p => <span key={p.key} className={`${PACKED_CELL} text-center text-xs font-semibold leading-tight`}><span className="px-1">{p.label}</span></span>)}
                </div>
            </div>
            {talking && <TalkEdge side="top" />}
            {cells.map(({ key, label, icon: Icon }) => {
                const on = here === key;
                const talk = key === 'assistant' && talking;
                const mark = key === 'settings' && updateWaits;
                return (
                    <button
                        key={key}
                        type="button"
                        data-tab=""
                        data-place={key}
                        data-assistant={key === 'assistant' ? '' : undefined}
                        aria-haspopup={key === 'assistant' ? 'dialog' : undefined}
                        aria-expanded={key === 'assistant' ? assistantOpen : undefined}
                        // In a course, Courses is the place it belongs to, not this page.
                        data-talk-way={talk ? '' : undefined}
                        aria-label={talk ? talkName.label : undefined}
                        aria-current={on ? (view === key ? 'page' : 'true') : undefined}
                        onClick={() => (key === 'assistant' ? openAssistant() : setView(key))}
                        className={`group relative flex ${packed ? PACKED_CELL : 'min-w-0 flex-1 basis-0'} flex-col items-center justify-center gap-1 ${words ? 'pt-2 pb-1.5 min-h-16' : 'min-h-14'} rounded-lg ${FOCUS_RING}`}
                    >
                        <span data-place-mark="" className={`relative flex shrink-0 items-center justify-center ${packed ? 'h-8 w-full max-w-14' : words ? 'h-8 w-14 max-w-full' : 'aspect-square w-full max-w-11'} rounded-full transition-colors ${on
                            ? 'bg-accent/15 text-accent-fg'
                            : 'text-slate-600 dark:text-slate-300 group-active:bg-slate-100 dark:group-active:bg-slate-700 can-hover:group-hover:bg-slate-100 dark:can-hover:group-hover:bg-slate-700'}`}>
                            {talk ? <span className={words ? '-translate-y-0.5' : undefined}><TalkOrb size={2.25} place="way" over={words} /></span> : <Icon className="w-6 h-6" strokeWidth={on ? 2.25 : 1.75} aria-hidden="true" />}
                            {mark && <span data-update-dot className={`absolute ${words ? 'top-0.5 end-3' : 'top-1.5 end-1.5'} w-2.5 h-2.5 rounded-full bg-accent-fg ring-2 ring-white dark:ring-slate-800`} aria-hidden="true" />}
                        </span>
                        {/* Its name either way: under the icon, or for a screen reader. */}
                        <span className={words
                            ? `max-w-full ${packed ? 'px-1' : 'px-0.5'} text-center text-xs leading-tight whitespace-nowrap ${on ? 'font-semibold text-accent-fg' : 'font-medium text-slate-600 dark:text-slate-300'}`
                            : 'sr-only'}>
                            {talk && words ? <>
                                <span className="invisible">{label}</span>
                                <span ref={talkRef} data-talk-word="" className="absolute inset-x-0 bottom-1.5 overflow-hidden">
                                    <span className="block text-center">{talkFits ? word : label}</span>
                                    {all.map(w => <span key={w} data-word="" aria-hidden="true" className="invisible block h-0 px-0.5">{w}</span>)}
                                </span>
                            </> : label}
                        </span>
                        {mark && <span className="sr-only">, {t("Update available")}</span>}
                    </button>
                );
            })}
        </nav>
    );
}
