import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Layers, Loader2, MessageCircleQuestion } from 'lucide-react';
import { api } from '../../api';
import type { AIStatus } from '../../types';
import Markdown from '../Markdown';
import AiDisclosure from '../AiDisclosure';
import { Button } from '../ui/Button';
import { TextArea } from '../ui/Field';
import { FLOAT_LAYER, MENU_SURFACE, placePopover, popoverBounds } from '../ui/Popover';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { failureText } from '../../utils/failureText';
import { isAIUsable } from '../../utils/aiStatus';
import { readLessonSelection, SELECTION_MAX, type LessonSelection, type SelectionRefusal } from '../../utils/lessonSelection';

/**
 * Select a piece of a lesson, then press Explain: what it means, in one to
 * three sentences, beside the text. A short term can then become a card.
 *
 * NOTHING HAPPENS ON THE SELECTION ITSELF. Selecting is also how people copy,
 * look a word up in the system's own menu, or just keep their place, and a
 * model call on every selection would spend the learner's money on all of
 * those. The selection only offers the button; the press asks.
 *
 * Two shapes, by the pointer. Under a finger the phone draws its own Copy /
 * Look Up menu by the selection, and a page cannot add a button to it, so the
 * offer is a bar along the bottom of the screen, clear of that menu. With a
 * mouse it is a small popover under the selection, where the eye is.
 *
 * The answer is stored nowhere (not in the assistant's history either), and
 * this surface claims no study time: it is a look-up inside the lesson, whose
 * own clock is already running.
 *
 * With no model to ask, there is no Explain (it would only fail); a short term
 * can still become a card whose meaning the learner writes.
 */

/**
 * Whether the conversation job has a model: asked at most every 15 seconds, on
 * a selection. A status request that failed is not remembered, so one network
 * blip does not swap Explain for "Make a card".
 */
let readyAt = 0;
let readyAsk: Promise<boolean | null> | null = null;
function aiReady(): Promise<boolean | null> {
    if (readyAsk && Date.now() - readyAt < 15_000) return readyAsk;
    readyAt = Date.now();
    readyAsk = api.getAIStatus()
        .then((s: AIStatus) => !!s && s.enabled && s.available !== false && (s.chatReady ?? isAIUsable(s)) === true)
        .catch(() => { readyAsk = null; return null; });
    return readyAsk;
}

type Phase = 'offer' | 'explaining' | 'answer' | 'failed' | 'write';
type CardState = { kind: 'idle' } | { kind: 'busy' } | { kind: 'added'; existed: boolean } | { kind: 'refused'; text: string };

interface Props {
    nodeId: number;
    nodeTitle: string;
    /** The lesson; only text under a `data-explainable` element inside it is offered. */
    rootRef: RefObject<HTMLElement | null>;
}

export default function SelectionExplain({ nodeId, nodeTitle, rootRef }: Props) {
    const { t } = useTranslation();
    const touch = useMediaQuery('(pointer: coarse)');
    const [sel, setSel] = useState<LessonSelection | SelectionRefusal | null>(null);
    const [ready, setReady] = useState<boolean | null>(null);
    const [phase, setPhase] = useState<Phase>('offer');
    const [answer, setAnswer] = useState('');
    const [error, setError] = useState('');
    const [meaning, setMeaning] = useState('');
    const [card, setCard] = useState<CardState>({ kind: 'idle' });
    const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
    const boxRef = useRef<HTMLDivElement>(null);
    const rangeRef = useRef<Range | null>(null);
    const pressing = useRef(false);
    const dragging = useRef(false);
    const asked = useRef(0);

    const open = sel !== null && (phase !== 'offer' || ready !== null);

    const close = useCallback(() => {
        asked.current++;
        setSel(null);
        setPhase('offer');
        setAnswer('');
        setError('');
        setMeaning('');
        setCard({ kind: 'idle' });
        rangeRef.current = null;
    }, []);

    // Closed from the keyboard or its own Close button: focus goes back to the
    // lesson, not to the top of the page.
    const dismiss = useCallback(() => {
        const at = document.activeElement;
        if (!at || at === document.body || boxRef.current?.contains(at)) rootRef.current?.focus({ preventScroll: true });
        close();
    }, [close, rootRef]);

    // Follow the selection while only the offer is showing. Once a press has
    // started something, the panel holds what was selected then, and a phone
    // clearing its selection on the tap does not take the answer away.
    useEffect(() => {
        const onChange = () => {
            // A press, or focus moved into the offer (Tab), may clear the
            // page's selection: the offer keeps what was selected. While a
            // mouse is still dragging out the selection nothing is offered
            // yet, so the popover never lands under the pointer mid-drag.
            if (pressing.current || dragging.current || phase !== 'offer' || boxRef.current?.contains(document.activeElement)) return;
            const s = window.getSelection();
            const read = readLessonSelection(s, rootRef.current);
            if (!read) { setSel(null); rangeRef.current = null; return; }
            rangeRef.current = s && s.rangeCount ? s.getRangeAt(0).cloneRange() : null;
            setSel(read);
            void aiReady().then(r => { if (r !== null) setReady(r); });
        };
        const onDown = (e: PointerEvent) => {
            if (e.pointerType === 'mouse' && e.button === 0 && !boxRef.current?.contains(e.target as Node)) dragging.current = true;
        };
        // Released anywhere, a drag is over; so is a press that started on a
        // button here and was let go off it.
        const onUp = () => {
            const was = dragging.current;
            dragging.current = false;
            window.setTimeout(() => { pressing.current = false; }, 0);
            if (was) onChange();
        };
        document.addEventListener('selectionchange', onChange);
        document.addEventListener('pointerdown', onDown, true);
        document.addEventListener('pointerup', onUp, true);
        document.addEventListener('pointercancel', onUp, true);
        return () => {
            document.removeEventListener('selectionchange', onChange);
            document.removeEventListener('pointerdown', onDown, true);
            document.removeEventListener('pointerup', onUp, true);
            document.removeEventListener('pointercancel', onUp, true);
        };
    }, [phase, rootRef]);

    // Desktop: under the selection, kept on the screen, following a scroll.
    const reposition = useCallback(() => {
        const box = boxRef.current, range = rangeRef.current;
        if (touch || !box || !range) return;
        const rects = range.getClientRects();
        const r = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
        const anchor = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        const rtl = getComputedStyle(box).direction === 'rtl';
        const p = placePopover(anchor, { width: box.offsetWidth, height: box.offsetHeight }, popoverBounds(), { gap: 8, rtl });
        setPlace({ left: p.left, top: p.top });
    }, [touch]);
    useLayoutEffect(() => { if (open) reposition(); }, [open, phase, answer, card, sel, reposition]);
    useEffect(() => {
        if (!open || touch) return;
        window.addEventListener('scroll', reposition, true);
        window.addEventListener('resize', reposition);
        // The answer can grow after it first draws (a formula typesets late).
        const grows = typeof ResizeObserver === 'undefined' || !boxRef.current ? null : new ResizeObserver(() => reposition());
        if (grows && boxRef.current) grows.observe(boxRef.current);
        return () => {
            window.removeEventListener('scroll', reposition, true);
            window.removeEventListener('resize', reposition);
            grows?.disconnect();
        };
    }, [open, touch, reposition]);

    // After a press the panel takes the focus, so a keyboard or screen reader
    // follows the answer instead of being left on a button that is gone.
    // Only on leaving the offer: an answer that lands later never pulls the
    // focus back from wherever the learner moved it meanwhile.
    const lastPhase = useRef<Phase>('offer');
    useEffect(() => {
        const was = lastPhase.current;
        lastPhase.current = phase;
        if (was !== 'offer' || phase === 'offer') return;
        const box = boxRef.current;
        if (box && !box.contains(document.activeElement)) box.focus({ preventScroll: true });
    }, [phase]);

    // Escape closes; Tab with the text still selected goes to the offer, so a
    // keyboard reaches it from the selection; a press outside a panel closes it.
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            const box = boxRef.current;
            // Nothing drawn (no model and a passage, say), or a dialog opened
            // over it: the key is not this surface's.
            if (!box || [...document.querySelectorAll('[aria-modal="true"]')].some(d => !box.contains(d))) return;
            const inside = box.contains(document.activeElement);
            if (e.key === 'Escape') {
                // One Escape closes the topmost thing only: this, not a dialog under it.
                e.stopPropagation();
                dismiss();
            } else if (e.key === 'Tab' && !e.shiftKey && !inside) {
                const first = boxRef.current?.querySelector<HTMLElement>('button:not([disabled]), textarea');
                if (first) { e.preventDefault(); first.focus(); }
            }
        };
        const onDown = (e: PointerEvent) => {
            if (phase === 'offer' || boxRef.current?.contains(e.target as Node)) return;
            close();
        };
        document.addEventListener('keydown', onKey, true);
        document.addEventListener('pointerdown', onDown, true);
        return () => { document.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onDown, true); };
    }, [open, phase, close, dismiss]);

    if (!open || !sel) return null;
    const refused = sel === 'visual';
    const chosen = refused ? null : sel;
    const canExplain = !!ready && !!chosen;
    const canWrite = ready === false && !!chosen?.term;
    // Nothing this surface could do: no bar at all.
    if (phase === 'offer' && !canExplain && !canWrite && !(refused && ready)) return null;

    const explain = async () => {
        if (!chosen || chosen.tooLong) return;
        const mine = ++asked.current;
        setPhase('explaining');
        setError('');
        try {
            const res = await api.explainSelection(nodeId, chosen.text, chosen.sentence);
            if (mine !== asked.current) return;
            setAnswer(res.explanation);
            setPhase('answer');
        } catch (e) {
            if (mine !== asked.current) return;
            setError(failureText(e, t("Could not reach the AI to explain this.")));
            setPhase('failed');
        }
    };

    const addCard = async (back: string, byLearner: boolean) => {
        if (!chosen || !back.trim()) return;
        // Closed before the write came back: its result belongs to nothing on screen.
        const mine = asked.current;
        setCard({ kind: 'busy' });
        try {
            const res = await api.addAssistantCard({
                nodeId, front: chosen.text, back: back.trim(),
                extra: chosen.sentence !== chosen.text ? chosen.sentence : null,
                byLearner,
            });
            if (mine !== asked.current) return;
            setCard({ kind: 'added', existed: res.existed });
        } catch (e) {
            if (mine !== asked.current) return;
            setCard({ kind: 'refused', text: failureText(e, t("The card could not be added.")) });
        }
    };

    // Keep the page's selection while a mouse presses a BUTTON here: the
    // selection clears on mousedown's default, not pointerdown's. Text in the
    // answer stays selectable. The release is caught on the document,
    // wherever the pointer is let go.
    const hold = {
        onPointerDown: () => { pressing.current = true; },
        onMouseDown: (e: ReactMouseEvent) => {
            if ((e.target as HTMLElement).closest('button')) e.preventDefault();
        },
    };

    const frame = touch
        ? 'fixed inset-x-3 mx-auto max-w-md'
        : 'fixed max-w-[min(24rem,calc(100vw-1rem))]';
    const style = touch
        ? { bottom: 'calc(0.75rem + var(--task-dock-h, 0px) + var(--safe-bottom))' }
        : { left: place?.left ?? -9999, top: place?.top ?? -9999 };

    const cardLine = card.kind === 'added'
        ? (card.existed ? t("This topic already has that card.") : t("Card added to {{topic}}.", { topic: nodeTitle }))
        : card.kind === 'refused' ? card.text : null;

    // A lone button floats on its own shadow: a bordered button inside a
    // bordered surface is a box in a box. A line of text beside it keeps the surface.
    const lone = phase === 'offer' && !refused && !chosen?.tooLong;
    const chip = lone ? 'shadow-lg' : undefined;

    const body = phase === 'offer' ? (
        <div className={`flex flex-wrap items-center gap-2 ${lone ? '' : 'p-1.5'}`}>
            {refused ? (
                <p className="px-2 py-1 text-sm text-slate-600 dark:text-slate-300">{t("Explain works on the text, not on a drawing.")}</p>
            ) : canExplain ? (<>
                <Button
                    size={touch ? 'lg' : 'sm'}
                    variant="neutral"
                    className={chip}
                    disabled={chosen!.tooLong}
                    onClick={() => void explain()}
                    icon={<MessageCircleQuestion className="w-4 h-4" aria-hidden="true" />}
                >
                    {t("Explain")}
                </Button>
                {chosen!.tooLong && (
                    <p className="px-1 text-sm text-slate-600 dark:text-slate-300">{t("Select at most {{max}} characters to explain.", { max: SELECTION_MAX })}</p>
                )}
            </>) : (
                <Button
                    size={touch ? 'lg' : 'sm'}
                    variant="neutral"
                    className={chip}
                    onClick={() => setPhase('write')}
                    icon={<Layers className="w-4 h-4" aria-hidden="true" />}
                >
                    {t("Make a card")}
                </Button>
            )}
        </div>
    ) : (
        <div className="flex flex-col gap-3 p-3 sm:p-4 max-h-[50dvh] overflow-y-auto">
            <p className="text-sm font-semibold text-slate-900 dark:text-white line-clamp-2 break-words">
                {t("“{{text}}”", { text: chosen?.text ?? '' })}
            </p>
            {phase === 'explaining' && (
                <p className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300" role="status">
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    {t("Explaining…")}
                </p>
            )}
            {phase === 'failed' && (
                <p className="text-sm text-amber-700 dark:text-amber-400" role="alert">{error}</p>
            )}
            {phase === 'answer' && (<>
                <div aria-live="polite">
                    <Markdown
                        content={answer}
                        nodeId={nodeId}
                        autoBuild={false}
                        className="text-[0.9375rem] leading-6 text-slate-700 dark:text-slate-200"
                    />
                </div>
                <AiDisclosure className="!justify-start !text-start" />
            </>)}
            {phase === 'write' && (
                <label className="flex flex-col gap-1.5 text-sm text-slate-700 dark:text-slate-200">
                    {t("What it means")}
                    <TextArea
                        rows={3}
                        value={meaning}
                        maxLength={2000}
                        onChange={e => setMeaning(e.target.value)}
                        disabled={card.kind === 'busy' || card.kind === 'added'}
                    />
                </label>
            )}
            {cardLine && (
                <p className={`text-sm ${card.kind === 'refused' ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'}`} role="status">{cardLine}</p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
                {phase === 'failed' && (
                    <Button size="sm" onClick={() => void explain()}>{t("Try again")}</Button>
                )}
                {phase === 'answer' && chosen?.term && card.kind !== 'added' && (
                    <Button size="sm" busy={card.kind === 'busy'} onClick={() => void addCard(answer, false)}>
                        {t("Add as card")}
                    </Button>
                )}
                {phase === 'write' && card.kind !== 'added' && (
                    <Button size="sm" busy={card.kind === 'busy'} disabled={!meaning.trim()} onClick={() => void addCard(meaning, true)}>
                        {t("Add card")}
                    </Button>
                )}
                <Button size="sm" variant="quiet" onClick={dismiss}>{t("Close")}</Button>
            </div>
        </div>
    );

    return createPortal(
        <div
            ref={boxRef}
            role={phase === 'offer' ? 'toolbar' : 'dialog'}
            aria-label={t("Selected text")}
            tabIndex={-1}
            data-selection-explain=""
            className={`${frame} ${FLOAT_LAYER} ${lone ? 'rounded-lg' : MENU_SURFACE} outline-none ${phase === 'offer' ? (touch ? 'w-fit' : 'w-max') : touch ? '' : 'w-[24rem]'}`}
            style={style}
            {...hold}
        >
            {body}
        </div>,
        document.body,
    );
}
