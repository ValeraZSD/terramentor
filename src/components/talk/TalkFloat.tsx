import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ListChecks, MessageSquare, X } from 'lucide-react';
import { Button, IconButton } from '../ui/Button';
import { followVisualViewport, PanelPopover, popoverBounds, type Box } from '../ui/Popover';
import { onDialogs, openDialogs } from '../../hooks/useDialogFocus';
import { useStudyClock } from '../../hooks/useStudyClock';
import { useStore } from '../../store';
import { isRtl } from '../../utils/direction';
import { learnerPage, onLearnerMove } from '../../utils/learnerPage';
import { useUsd } from '../live/PastSessions';
import { clearPrepared, clearTalkNotice, endTalk, lostShown, pauseTalk, preparedCount, showPrepared, switchMic, talkMode, talkMs, talkPageMoved, talkRuns, tellTalkPage, useTalk } from './talk';
import { placeAt, savedSpot, saveSpot, spotAt } from './floatPlace';
import LostWords, { useLostWords } from './LostWords';
import PauseButton from './PauseButton';
import TalkOrb from './TalkOrb';
import { useAssistantCovered } from './useAssistantCovered';
import { usePreparedWords, useTalkOver, useTalkProblem, useTalkTopic, useTalkWords } from './useTalkWords';

/**
 * What a talk needs on every screen: one small control that floats over all of
 * them, dialogs and full-screen views too, and what a screen reader is told.
 * Nothing else in the app draws a talk that goes on, so no screen gives it room.
 * It steps aside where the talk itself is in sight, in the open assistant.
 * An exam or a check of what you know has no tutor in it: starting one pauses
 * the talk and puts the control away. Always mounted, so it also claims the
 * study clock for the topic talked about, and tells the tutor of each page the
 * learner goes to.
 */
export default function TalkFloat({ accent }: { /** The colour of the course on screen: this floats outside the page that carries it. */ accent?: CSSProperties }) {
    const phase = useTalk(s => s.phase);
    const nodeId = useTalk(s => s.nodeId);
    const tested = useStore(s => s.examFocus || s.masteryGate.isOpen || s.placement.isOpen);
    const covered = useAssistantCovered();
    const inSight = useStore(s => s.assistantOpen) && !covered;
    const { of: over } = useTalkOver();
    /** "Show" was pressed, and the assistant is still busy with something else: until it can, what waits stays in sight. */
    const coming = useTalk(s => s.showPrepared && preparedCount(s) > 0);
    /** Why the talk ended or did not begin was read in the assistant: the control has it no more. */
    const [read, setRead] = useState<object | null>(null);
    useEffect(() => { if (inSight && over) setRead(over); }, [inSight, over]);
    const ended = !!over && over !== read;
    const says = useTalk(s => s.phase !== 'idle' || preparedCount(s) > 0 || s.lost.some(lostShown)) || ended;

    useStudyClock(nodeId === null ? null : { nodeId, activity: 'questions' }, { enabled: phase === 'live' && nodeId !== null, layer: 'session' });
    useEffect(() => { if (tested && phase === 'live') void pauseTalk(); }, [tested, phase]);
    useEffect(() => { tellTalkPage(learnerPage); return onLearnerMove(() => talkPageMoved()); }, []);
    return <><Said />{says && !tested && (!inSight || coming) && <Control accent={accent} way={covered ? 'covered' : inSight ? 'open' : 'free'} />}</>;
}

/**
 * Said aloud with the assistant closed or covered: what the learner has to
 * know, never whose turn it is. With it open, only a change, whose box its silent
 * log shows to the eye alone: until it is in view, and long enough to be read out. Beside the page, not in it: a
 * card review makes the page inert, and nothing in an inert page is read out.
 */
const TOLD_MS = 5000;
function Said() {
    const { t } = useTranslation();
    const covered = useAssistantCovered();
    const idle = useTalk(s => s.phase === 'idle');
    const prepared = useTalk(s => preparedCount(s) > 0);
    const newest = useTalk(s => Math.max(0, ...s.prepared.map(b => b.id)));
    const waits = usePreparedWords();
    const panelOpen = useStore(s => s.assistantOpen) && !covered;
    const news = useTalkNews();
    const [told, setTold] = useState({ id: 0, words: '' });
    useEffect(() => {
        if (prepared) { setTold({ id: newest, words: waits }); return; }
        const id = setTimeout(() => setTold(was => ({ ...was, words: '' })), TOLD_MS);
        return () => clearTimeout(id);
    }, [prepared, newest, waits]);
    // A new element for each change: the same words put in again would not be read out.
    return createPortal(<p role="status" data-talk-said="" className="sr-only"><span key={prepared ? newest : told.id}>{panelOpen ? (prepared ? waits : told.words) : prepared ? [waits, news].filter(Boolean).join(' ') : news || (idle ? '' : t("The talk goes on."))}</span></p>, document.body);
}

/** That the talk paused, lost its microphone or its link, ended by itself, did not begin or lost words; nothing while it simply goes on. */
function useTalkNews(): string {
    const mode = useTalk(talkMode);
    const idle = useTalk(s => s.phase === 'idle');
    const { head } = useTalkWords();
    const { words: end } = useTalkOver();
    const lost = useLostWords();
    const problem = useTalkProblem();
    return idle ? [end, ...lost?.lines ?? []].filter(Boolean).join(' ') : mode === 'paused' || mode === 'mic-off' || mode === 'reconnecting' ? [head, problem].filter(Boolean).join('. ') : problem;
}

/** The part of the screen it may stand in: above a phone's places and the task row over them. */
function room(): Box {
    const box = popoverBounds();
    const root = document.documentElement;
    const px = (name: string) => parseFloat(root.style.getPropertyValue(name)) || 0;
    const bar = px('--phone-nav-h') + px('--phone-task-h');
    // The bar's height counts the safe area, which is out of the box already.
    return { ...box, bottom: box.bottom - Math.max(0, bar - (parseFloat(getComputedStyle(root).getPropertyValue('--safe-bottom')) || 0)) };
}

/** How far a press may slip and still be one: a finger rolls. */
const SLIP = { mouse: 4, touch: 10 };
const STEP = 16, BIG_STEP = 64;
const ID = 'talk-float', PANEL_ID = `${ID}-panel`;

/** The assistant can be opened from here; it is open; or it would open under what covers the screen. */
type Way = 'free' | 'open' | 'covered';

/** The round button: dragged anywhere, by a finger, a mouse or the arrow keys; pressed, it opens what can be done. */
function Control({ accent, way }: { accent?: CSSProperties; way: Way }) {
    const { t } = useTranslation();
    const { head } = useTalkWords();
    const runs = useTalk(s => s.phase !== 'idle');
    const prepared = useTalk(s => preparedCount(s) > 0);
    const news = useTalkNews();
    const lost = useTalk(s => s.phase === 'idle' && s.lost.some(lostShown));
    const waits = usePreparedWords();
    const problem = useTalkProblem();
    const { words: over } = useTalkOver();
    /** Not for a microphone that was missing in a talk now over. */
    const warns = lost || (!!problem && (runs || over === problem));
    const box = useRef<HTMLDivElement>(null);
    const button = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [spot, setSpot] = useState(savedSpot);
    /** Where it was put last: a finger lifts before the screen has drawn its last move. */
    const put = useRef(spot);
    const [at, setAt] = useState<{ left: number; top: number } | null>(null);
    const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
    /** The last press became a drag: the click a browser may still send for it, a moment after a finger lifts, opens nothing. */
    const slid = useRef(false);
    const [dragged, setDragged] = useState(false);

    const measure = useCallback(() => {
        const el = box.current;
        if (!el) return;
        const next = placeAt(spot, el.offsetWidth, room(), isRtl());
        setAt(was => (was && was.left === next.left && was.top === next.top ? was : next));
    }, [spot]);
    useLayoutEffect(measure, [measure]);
    useEffect(() => {
        window.addEventListener('resize', measure);
        const unfollow = followVisualViewport(measure);
        // The bar at a phone's foot, the interface's scale and its direction are all written on the root.
        const root = new MutationObserver(measure);
        root.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'dir', 'class'] });
        return () => { window.removeEventListener('resize', measure); unfollow(); root.disconnect(); };
    }, [measure]);

    // A dialog says of itself that nothing else is there to be read: it names this and its panel as its own.
    useEffect(() => {
        let owner: Element | undefined, count = 0;
        const own = () => {
            const modal = openDialogs().filter(d => d.matches('[aria-modal="true"]')), top = modal[modal.length - 1];
            // One that opens over the panel takes its place.
            if (modal.length > count) setOpen(false);
            count = modal.length;
            if (top === owner) return;
            // A widget in full screen is in the browser's top layer, over any z-index: this joins it there.
            const el = box.current;
            if (el?.showPopover) {
                el.popover = top?.popover ? 'manual' : null;
                if (top?.popover) el.showPopover();
            }
            owner?.removeAttribute('aria-owns');
            top?.setAttribute('aria-owns', `${ID} ${PANEL_ID}`);
            owner = top;
        };
        own();
        const stop = onDialogs(own);
        return () => { stop(); owner?.removeAttribute('aria-owns'); };
    }, []);

    // Gone with the keyboard on it (the talk ended, the words were put away): the dialog under it goes on, or the assistant's button.
    useLayoutEffect(() => {
        const el = box.current;
        return () => {
            if (!el?.contains(document.activeElement) && !panel.current?.closest('[data-panel-popover]')?.contains(document.activeElement)) return;
            requestAnimationFrame(() => {
                if (document.activeElement !== document.body) return;
                (openDialogs().pop() ?? document.querySelector<HTMLElement>('[data-assistant]'))?.focus({ preventScroll: true });
            });
        };
    }, []);

    const move = (left: number, top: number) => {
        const next = spotAt(left, top, box.current!.offsetWidth, room(), isRtl(), put.current);
        put.current = next;
        setSpot(next);
        return next;
    };
    const onPointerDown = (e: PointerEvent<HTMLElement>) => {
        if (e.button !== 0 || !e.isPrimary || !at) return;
        slid.current = false;
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer has nothing to capture */ }
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, ...at };
    };
    const onPointerMove = (e: PointerEvent) => {
        const d = drag.current;
        if (d?.id !== e.pointerId) return;
        const dx = e.clientX - d.x, dy = e.clientY - d.y;
        if (!slid.current) {
            if (Math.hypot(dx, dy) < (e.pointerType === 'mouse' ? SLIP.mouse : SLIP.touch)) return;
            slid.current = true;
            setDragged(true);
            setOpen(false);
        }
        move(d.left + dx, d.top + dy);
    };
    const onPointerEnd = (e: PointerEvent) => {
        if (drag.current?.id !== e.pointerId) return;
        drag.current = null;
        if (!slid.current) return;
        setDragged(false);
        saveSpot(put.current);
    };
    const onKeyDown = (e: KeyboardEvent) => {
        const by = e.shiftKey ? BIG_STEP : STEP;
        const to = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] }[e.key];
        if (!to || !at || e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        setOpen(false);
        saveSpot(move(at.left + to[0], at.top + to[1]));
    };

    const how = t("Drag it, or press the arrow keys, to move it.");
    return createPortal(
        <div ref={box} id={ID} data-over-dialogs="" className={`fixed z-[115] under-lists ${dragged ? 'cursor-grabbing' : ''}`}
            style={{ ...accent, left: at?.left ?? 0, top: at?.top ?? 0, visibility: at ? undefined : 'hidden' }}>
            <IconButton
                ref={button}
                data-talk-way=""
                data-dragged={dragged || undefined}
                size="lg"
                round
                label={[t("Talk with the tutor"), runs ? head : news, runs && problem, prepared && waits].filter(Boolean).join('. ')}
                title={`${t("Talk with the tutor")}. ${how}`}
                aria-description={how}
                aria-haspopup="dialog"
                aria-expanded={open}
                // A key's click counts no presses.
                onClick={e => { if (!e.detail || !slid.current) setOpen(o => !o); }}
                onKeyDown={onKeyDown}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerEnd}
                onPointerCancel={onPointerEnd}
                onLostPointerCapture={onPointerEnd}
                // A mouse press leaves the keyboard where it is: Space goes on turning the cards under it.
                onMouseDown={e => e.preventDefault()}
                style={{ touchAction: 'none', cursor: dragged ? 'grabbing' : undefined }}
                className={`!bg-popover border border-popover shadow-lg transition-shadow ${dragged ? 'shadow-2xl' : ''}`}
                icon={runs ? <TalkOrb size={1.875} place="way" /> : prepared ? <ListChecks className="h-5 w-5 text-accent-fg" /> : <MessageSquare className={`h-5 w-5 ${warns ? 'text-warning' : 'text-accent-fg'}`} />}
            />
            {(prepared || problem || !runs) && <span data-talk-waits="" aria-hidden="true" className="pointer-events-none absolute end-0 top-0 rounded-full bg-popover p-0.5"><span className={`block h-3 w-3 rounded-full ${warns ? 'bg-warning' : 'bg-accent-fg'}`} /></span>}
            <Panel open={open} onClose={() => setOpen(false)} anchorRef={button} inside={panel} at={at} way={way} />
        </div>,
        document.body,
    );
}

/** "4:12": how long the talk has run, moving while it does. */
function TalkTime() {
    const runs = useTalk(talkRuns);
    useTalk(s => s.liveAt);
    const [, tick] = useState(0);
    useEffect(() => {
        if (!runs) return;
        const id = setInterval(() => tick(n => n + 1), 1000);
        return () => clearInterval(id);
    }, [runs]);
    const s = Math.floor(talkMs(useTalk.getState()) / 1000);
    return <bdi className="tabular-nums">{`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`}</bdi>;
}

/** Opened: what the talk is doing, its time and cost, what waits for the learner, and the ways on. */
function Panel({ open, onClose, anchorRef, inside, at, way }: { open: boolean; onClose: () => void; anchorRef: RefObject<HTMLButtonElement | null>; inside: RefObject<HTMLDivElement | null>; at: unknown; way: Way }) {
    const { t } = useTranslation();
    const usd = useUsd();
    const id = useId();
    const phase = useTalk(s => s.phase);
    const spent = useTalk(s => s.usd);
    const prepared = useTalk(s => preparedCount(s) > 0);
    const { head } = useTalkWords();
    const waits = usePreparedWords();
    const topic = useTalkTopic();
    const { words: end } = useTalkOver();
    const problem = useTalkProblem();
    const noMic = useTalk(s => s.problem?.kind === 'mic-blocked' || s.problem?.kind === 'mic-missing');
    const openAssistant = useStore(s => s.openAssistant);
    const assistantOpen = useStore(s => s.assistantOpen);
    const lost = useTalk(s => s.lost.some(lostShown));
    const runs = phase !== 'idle';
    // A line put away takes its button with it: the keyboard stays in the panel.
    useEffect(() => { if (open && document.activeElement === document.body) inside.current?.closest<HTMLElement>('[data-panel-popover]')?.focus({ preventScroll: true }); }, [open, inside, runs, prepared, lost, problem]);
    const toTalk = () => {
        // The assistant gives the keyboard back where it was, and this goes as it opens: its own button stays. One out of sight takes no focus.
        document.querySelectorAll<HTMLElement>('[data-assistant]').forEach(el => el.focus({ preventScroll: true }));
        onClose();
        openAssistant();
    };
    const toOpen = way === 'free' && <IconButton size="sm" onClick={toTalk} label={t("Open the talk")} icon={<MessageSquare className="h-4 w-4" aria-hidden="true" />} />;
    const ACTION = { className: 'flex-1 min-w-fit' } as const;
    return (
        <PanelPopover id={PANEL_ID} open={open} onClose={onClose} anchorRef={anchorRef} label={t("Talk with the tutor")} describedBy={id} align="end" clear anchorAt={at} layer="z-[115]" width="w-72">
            <div ref={inside} className="space-y-3">
                {runs && (
                    <div className="flex items-start gap-2">
                        <div id={id} className="min-w-0 flex-1">
                            <p className="break-words text-body font-semibold text-strong">{head}</p>
                            <p className="break-words text-help text-secondary">
                                {phase !== 'starting' && <><TalkTime /> · <bdi className="tabular-nums">{usd(spent)}</bdi></>}
                                {phase !== 'starting' && topic && ' · '}{topic && <bdi>{topic}</bdi>}
                            </p>
                        </div>
                        {toOpen}
                    </div>
                )}
                {runs && problem && (
                    <div data-talk-problem="" className="space-y-2 rounded-lg bg-warning-soft py-1.5 pe-1.5 ps-3">
                        <div className="flex items-start gap-2">
                            <p className="min-w-0 flex-1 break-words py-1 text-help text-normal">{problem}</p>
                            <IconButton size="sm" variant="quiet" onClick={clearTalkNotice} label={t("Dismiss")} icon={<X className="h-4 w-4" aria-hidden="true" />} />
                        </div>
                        {noMic && <Button size="sm" variant="neutral" onClick={() => switchMic(true)}>{t("Try again")}</Button>}
                    </div>
                )}
                {!runs && (
                    <div className="flex items-start gap-2">
                        <p id={id} className="min-w-0 flex-1 break-words text-body font-semibold text-strong">{end || t("The talk has ended.")}</p>
                        {!lost && !prepared && <>{toOpen}<IconButton size="sm" variant="quiet" onClick={clearTalkNotice} label={t("Dismiss")} icon={<X className="h-4 w-4" aria-hidden="true" />} /></>}
                    </div>
                )}
                {prepared && (
                    <div data-talk-line="prepared" className="rounded-lg bg-inset py-1.5 pe-1.5 ps-3 text-help text-normal">
                        <div className="flex items-start gap-2">
                            <ListChecks className="mt-1.5 h-4 w-4 shrink-0 text-accent-fg" aria-hidden="true" />
                            <p className="min-w-0 flex-1 break-words py-1">{waits}</p>
                            <IconButton size="sm" variant="quiet" onClick={clearPrepared} label={t("Dismiss")} icon={<X className="h-4 w-4" aria-hidden="true" />} />
                        </div>
                        {way === 'free' ? <div className="mb-1 ps-6"><Button size="sm" variant="neutral" onClick={() => { showPrepared(); toTalk(); }}>{t("Show")}</Button></div>
                            : way === 'covered' && !assistantOpen && <p className="mb-1 ps-6 break-words text-secondary">{t("Close this screen first, then open the assistant.")}</p>}
                    </div>
                )}
                {!runs && <LostWords className="rounded-lg px-3">{toOpen}</LostWords>}
                {runs && (
                    <div className="flex flex-wrap gap-2">
                        {phase !== 'starting' && <PauseButton {...ACTION} />}
                        <Button {...ACTION} variant="neutral" onClick={() => { onClose(); void endTalk(); }}>{phase === 'starting' ? t("Cancel") : t("End the talk")}</Button>
                    </div>
                )}
            </div>
        </PanelPopover>
    );
}
