import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../../store';
import { motionReduced } from '../../utils/accessibility';
import { popoverBounds } from '../ui/Popover';
import { FOCUS_RING } from '../ui/vocabulary';
import { preparedCount, useTalk } from './talk';
import { useTalkEnd, useTalkWords } from './useTalkWords';

/** The one on top, where several screens lie over each other. */
function onTop(selector: string): HTMLElement | null {
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
        const r = el.getBoundingClientRect();
        if (!r.width) continue;
        const hit = document.elementFromPoint?.(r.left + r.width / 2, r.top + r.height / 2);
        const button = el.closest('button') ?? el;
        if (hit && button.contains(hit)) return el;
    }
    return null;
}

const FLIGHT_MS = 460;

/** What a line about the talk points at: its orb, on the bar or on a screen that covers it, else the assistant's button. */
const PLACES = ['[data-talk-way=""]', '[data-talk-way="here"]', '[data-assistant]'];
export const place = () => PLACES.reduce<HTMLElement | null>((found, selector) => found ?? onTop(selector), null);

/** The orb goes from `from` to `to` in a low arc, with a short trail; `land` is hidden until it is there. */
function fly(from: DOMRect, to: DOMRect, land: HTMLElement): void {
    const accent = getComputedStyle(land).getPropertyValue('--accent-rgb');
    const mid = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    const a = mid(from), b = mid(to);
    // Bent to one side, so it curves in rather than slides.
    const bend = { x: (a.x + b.x) / 2 + (b.y - a.y) * 0.18, y: (a.y + b.y) / 2 - Math.abs(b.x - a.x) * 0.18 };
    const steps = Array.from({ length: 13 }, (_, i) => {
        const p = i / 12, q = 1 - p;
        const x = q * q * a.x + 2 * q * p * bend.x + p * p * b.x, y = q * q * a.y + 2 * q * p * bend.y + p * p * b.y;
        const size = from.width + (to.width - from.width) * p;
        return { transform: `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${size / 40})` };
    });
    land.style.opacity = '0';
    const show = () => { land.style.opacity = ''; };
    for (let i = 3; i >= 0; i--) {
        const dot = document.createElement('div');
        dot.setAttribute('aria-hidden', 'true');
        dot.setAttribute('data-talk-flight', '');
        dot.style.cssText = `position:fixed;left:0;top:0;width:40px;height:40px;border-radius:50%;pointer-events:none;z-index:70;background:rgb(${accent} / ${[1, 0.35, 0.2, 0.1][i]})`;
        document.body.appendChild(dot);
        const run = dot.animate?.(steps, { duration: FLIGHT_MS, delay: i * 28, easing: 'cubic-bezier(0.45, 0, 0.15, 1)', fill: 'both' });
        const over = () => { dot.remove(); if (i === 0) show(); };
        if (run) { run.onfinish = over; run.oncancel = over; } else over();
    }
}

/** Once per browser: how the talk goes on is learned the first time it does. */
const SEEN_KEY = 'terramentor-talk-goes-on-seen';
const seen = () => { try { return localStorage.getItem(SEEN_KEY) === '1'; } catch { return false; } };
const HINT_MS = 8000;
/** The hint is in sight: the delay and the length of `animate-talk-hint` (index.css). */
const IN_SIGHT_MS = 660;

/**
 * What ties the talk in the assistant to the orb on the assistant's button: the
 * orb flies from one to the other as the assistant closes and opens, a line
 * beside the button says once that the talk goes on there, and another says
 * when a talk paused or ended by itself while the assistant was closed.
 */
export default function TalkGuide() {
    const { t } = useTranslation();
    const panelOpen = useStore(s => s.assistantOpen);
    const phase = useTalk(s => s.phase);
    const why = useTalk(s => s.why);
    const live = phase === 'live';
    const { head } = useTalkWords();
    const end = useTalkEnd();
    const over = useTalk(s => s.over);
    /** The line under the header says that a change waits: its buttons stand where this one would. */
    const waits = useTalk(s => preparedCount(s) > 0);
    const [text, setText] = useState('');
    const onShown = useRef(() => { });
    /** The pause or the end the learner has been told of, here or in the assistant. */
    const told = useRef<unknown>(null);

    useEffect(() => {
        let next = 0;
        const stop = useStore.subscribe((s, before) => {
            if (s.assistantOpen === before.assistantOpen || useTalk.getState().phase === 'idle' || motionReduced()) return;
            // Heard before the screen changes: where the orb is now is where it leaves from.
            const from = onTop(`[data-talk-orb="${s.assistantOpen ? 'way' : 'bar'}"]`)?.getBoundingClientRect();
            if (!from) return;
            let tries = 0;
            const land = () => {
                const to = onTop(`[data-talk-orb="${s.assistantOpen ? 'bar' : 'way'}"]`);
                if (to) fly(from, to.getBoundingClientRect(), to);
                else if (tries++ < 10) next = requestAnimationFrame(land);
            };
            cancelAnimationFrame(next);
            next = requestAnimationFrame(land);
        });
        return () => { stop(); cancelAnimationFrame(next); };
    }, []);

    const paused = phase === 'paused' && (why === 'limit' || why === 'quiet');
    const runs = phase !== 'idle';
    useEffect(() => {
        const news = paused ? why : !runs && end ? over : null;
        if (panelOpen || !news) told.current = news;
        if (panelOpen || waits) { setText(''); return; }
        if (news && news !== told.current) {
            setText(paused ? head : end);
            onShown.current = () => { told.current = news; };
        } else if (live && !seen()) {
            setText(t("The talk goes on. Press here to pause or end it."));
            onShown.current = () => { try { localStorage.setItem(SEEN_KEY, '1'); } catch { /* private mode: said again next time */ } };
        } else setText('');
        // Said when it happens, not again when its words change.
    }, [panelOpen, paused, runs, live, waits, !!end]);
    useEffect(() => {
        if (!text) return;
        const timer = setTimeout(() => setText(''), HINT_MS);
        return () => clearTimeout(timer);
    }, [text]);

    return text ? <Bubble text={text} onShown={() => onShown.current()} onDone={() => setText('')} /> : null;
}

/** A line with a point at the talk's button, over the page and gone by itself. Its press is that button's. */
function Bubble({ text, onShown, onDone }: { text: string; onShown: () => void; onDone: () => void }) {
    const ref = useRef<HTMLDivElement>(null);
    const [at, setAt] = useState<{ left: number; top: number; tip: number; under: boolean } | null>(null);
    const said = useRef({ onShown, onDone });
    said.current = { onShown, onDone };
    useLayoutEffect(() => {
        let misses = 0;
        let sight: ReturnType<typeof setTimeout> | undefined;
        const follow = () => {
            // Its full size: what is on screen is smaller while it opens.
            const box = ref.current && { width: ref.current.offsetWidth, height: ref.current.offsetHeight };
            const way = place();
            // Pressed, and its panel is open: the line has done its work.
            if (way?.closest('button')?.getAttribute('aria-expanded') === 'true') { said.current.onDone(); return; }
            const to = way?.getBoundingClientRect();
            // The button may be a moment behind the screen that brings it; a screen without one has nothing to point at.
            if (!box || !to) { clearTimeout(sight); sight = undefined; if (++misses > 5) said.current.onDone(); return; }
            misses = 0;
            const screen = popoverBounds();
            const x = to.left + to.width / 2;
            const left = Math.max(screen.left + 8, Math.min(screen.right - box.width - 8, x - box.width / 2));
            const under = to.top - screen.top < box.height + 24;
            const next = { left, top: under ? to.bottom + 10 : to.top - box.height - 14, tip: Math.max(16, Math.min(box.width - 16, x - left)), under };
            setAt(was => (was && JSON.stringify(was) === JSON.stringify(next) ? was : next));
            sight ??= setTimeout(() => said.current.onShown(), IN_SIGHT_MS);
        };
        follow();
        const timer = setInterval(follow, 150);
        return () => { clearInterval(timer); clearTimeout(sight); };
    }, [text]);
    return (
        <div ref={ref} data-talk-hint=""
            className={`fixed z-[65] w-max max-w-[min(18rem,calc(100vw-1rem))] rounded-xl bg-accent px-3.5 py-2.5 text-start text-help font-medium text-on-accent shadow-lg animate-talk-hint`}
            style={{ left: at?.left ?? 0, top: at?.top ?? 0, visibility: at ? undefined : 'hidden', transformOrigin: at ? `${at.tip}px ${at.under ? '0%' : '100%'}` : undefined }}>
            <button type="button" onClick={() => { const to = place(); onShown(); onDone(); (to?.closest('button') ?? to)?.click(); }} className={`text-start after:absolute after:inset-0 ${FOCUS_RING}`}>{text}</button>
            {at && <span aria-hidden="true" className="absolute h-3 w-3 rotate-45 bg-accent" style={{ left: at.tip - 6, [at.under ? 'top' : 'bottom']: -5 }} />}
        </div>
    );
}
