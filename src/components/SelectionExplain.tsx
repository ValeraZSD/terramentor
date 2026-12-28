import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Layers, Loader2, MessageCircleQuestion } from 'lucide-react';
import { api } from '../api';
import type { AIStatus } from '../types';
import Markdown from './Markdown';
import MathText from './MathText';
import AiDisclosure from './AiDisclosure';
import ActionLine from './ui/ActionLine';
import { Button } from './ui/Button';
import { TextArea } from './ui/Field';
import { SelectionSurface, endOutsidePress } from './ui/Popover';
import { useBackClose } from '../hooks/dialogHistory';
import { trapTab } from '../hooks/useDialogFocus';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { failureText } from '../utils/failureText';
import { isTextEntry } from '../utils/escapeKey';
import { isAIUsable } from '../utils/aiStatus';
import {
    readLessonSelection, selectionRegion, SELECTION_MAX, EXPLAIN_HELP_EVENT,
    type ExplainKind, type LessonSelection, type ReadingPart, type SelectionRefusal,
} from '../utils/lessonSelection';

/**
 * Select a piece of a course's text, then press Explain: what it means, in one
 * to three sentences, beside the text. A short term can then become a card.
 *
 * WHERE: mounted ONCE, in the layout, and offered on any region
 * `explainRegion()` marks (a lesson, a question in the feed, the mastery
 * check, placement or a drill, a list of answers looked back on, a topic's
 * Overview, Material or the learner's notes, a flashcard in the feed or a
 * review), for its `data-explainable` text, inside a dialog too.
 * The region names the topic, so the answer is told the right course.
 * Not in a mock exam (`examFocus`), which keeps a real exam's conditions.
 *
 * A QUESTION NOT ANSWERED YET IS EXPLAINED TOO (and a card before its back is
 * shown): the learner may not know a word the question is asked in. Such a
 * region is `unanswered`: the model gets the selected words and their
 * sentence, never the options or the rest of the question, and is told not to
 * answer it; the region hears of the press (`EXPLAIN_HELP_EVENT`), so the
 * answer that follows is recorded as helped, not as evidence.
 *
 * NOTHING HAPPENS ON THE SELECTION ITSELF. Selecting is also how people copy,
 * look a word up in the system's own menu, or just keep their place, and a
 * model call on every selection would spend the learner's money on all of
 * those. The selection only offers the button; the press asks.
 *
 * Under a finger the phone draws its own Copy / Select all menu by the
 * selection, and a page cannot add a button to it; Chrome on Android may also
 * lay its search bar over the foot of the page. The offer stands by the
 * selection, clear of both (`placeTouchOffer`); the opened panel is a bar along
 * the bottom, and the press clears the selection so neither stays over it.
 * With a mouse it is a small popover under the selection, where the eye is.
 *
 * The answer is stored nowhere (not in the assistant's history either), and
 * this surface claims no study time: it is a look-up inside the page, whose
 * own clock is already running.
 *
 * With no model to ask, there is no Explain (it would only fail); a short term
 * can still become a card whose meaning the learner writes.
 */

/** Where the selection goes in the locale's quote marks, split around it. */
const QUOTE_SLOT = String.fromCharCode(0xE000);

/**
 * The selection as the panel quotes it: each formula drawn as it was in its
 * sentence (the reading keeps its TeX apart, `parts`), every word printed as
 * it is, never read as markdown or maths: a dollar sign stays a dollar sign.
 */
function Quote({ parts }: { parts: ReadingPart[] }) {
    return <>{parts.map((p, i) => (p.math
        ? <MathText key={i} content={`$${p.text}$`} inline />
        : <Fragment key={i}>{p.text}</Fragment>))}</>;
}

/**
 * Whether the conversation job has a model: a "ready" is kept for 15 seconds,
 * asked on a selection. Only a yes is kept: a "no model" is asked again on the
 * next selection, so a model connected a moment ago offers Explain at once, and
 * a status request that failed does not swap Explain for "Make a card".
 */
let readyAt = 0;
let readyAsk: Promise<boolean | null> | null = null;
function aiReady(): Promise<boolean | null> {
    if (readyAsk && Date.now() - readyAt < 15_000) return readyAsk;
    readyAt = Date.now();
    const ask: Promise<boolean | null> = api.getAIStatus()
        .then((s: AIStatus) => {
            const ready = !!s && s.enabled && s.available !== false && (s.chatReady ?? isAIUsable(s)) === true;
            if (!ready && readyAsk === ask) readyAsk = null;
            return ready;
        })
        .catch(() => { if (readyAsk === ask) readyAsk = null; return null; });
    readyAsk = ask;
    return ask;
}

type Phase = 'offer' | 'explaining' | 'answer' | 'failed' | 'write';
type CardState = { kind: 'idle' } | { kind: 'busy' } | { kind: 'added'; existed: boolean } | { kind: 'refused'; text: string };
/** The topic the selected text belongs to, read from its region. */
type Topic = { nodeId: number; title: string; kind: ExplainKind };

export default function SelectionExplain() {
    const { t } = useTranslation();
    const touch = useMediaQuery('(pointer: coarse)');
    const [sel, setSel] = useState<LessonSelection | SelectionRefusal | null>(null);
    const [topic, setTopic] = useState<Topic | null>(null);
    const [ready, setReady] = useState<boolean | null>(null);
    const [phase, setPhaseState] = useState<Phase>('offer');
    const [answer, setAnswer] = useState('');
    const [error, setError] = useState('');
    // Pressed on a question whose answer the surface then leaves out
    // (`explainRegion` `uncounted`): the panel says so.
    const [uncounted, setUncounted] = useState(false);
    const [meaning, setMeaning] = useState('');
    const [card, setCard] = useState<CardState>({ kind: 'idle' });
    const boxRef = useRef<HTMLDivElement>(null);
    const rangeRef = useRef<Range | null>(null);
    // The region the selection was made in: focus goes back to it on close.
    const regionRef = useRef<HTMLElement | null>(null);
    const pressing = useRef(false);
    const dragging = useRef(false);
    const asked = useRef(0);
    // Read by the selection listener at once: a press that clears the page's
    // selection must not be taken for the learner deselecting, in the moment
    // before the listener is re-made with the new phase.
    const phaseRef = useRef<Phase>('offer');
    const setPhase = useCallback((p: Phase) => { phaseRef.current = p; setPhaseState(p); }, []);

    const open = sel !== null && topic !== null && (phase !== 'offer' || ready !== null);

    const close = useCallback(() => {
        asked.current++;
        setSel(null);
        setTopic(null);
        setPhase('offer');
        setAnswer('');
        setError('');
        setMeaning('');
        setCard({ kind: 'idle' });
        rangeRef.current = null;
    }, [setPhase]);

    // Closed from the keyboard or its own Close button: focus goes back to the
    // text it was opened on, not to the top of the page. A region that holds
    // no focus of its own (a question, a card, a topic's text) takes it for
    // this once and lets it go on blur, so a later click there focuses nothing
    // new (a card's flip moves focus on to its ratings only when focus is lost).
    const dismiss = useCallback(() => {
        const at = document.activeElement;
        if (!at || at === document.body || boxRef.current?.contains(at)) {
            const region = regionRef.current;
            if (region?.isConnected) {
                if (!region.hasAttribute('tabindex')) {
                    region.setAttribute('tabindex', '-1');
                    region.style.outline = 'none';
                    region.addEventListener('blur', () => {
                        region.removeAttribute('tabindex');
                        region.style.removeProperty('outline');
                    }, { once: true });
                }
                region.focus({ preventScroll: true });
            } else if (at instanceof HTMLElement && boxRef.current?.contains(at)) at.blur();
        }
        close();
    }, [close]);

    // Follow the selection while only the offer is showing. Once a press has
    // started something, the panel holds what was selected then, and a phone
    // clearing its selection on the tap does not take the answer away.
    useEffect(() => {
        const onChange = () => {
            // A press, or focus moved into the offer (Tab), may clear the
            // page's selection: the offer keeps what was selected. While a
            // mouse is still dragging out the selection nothing is offered
            // yet, so the popover never lands under the pointer mid-drag.
            if (pressing.current || dragging.current || phaseRef.current !== 'offer' || boxRef.current?.contains(document.activeElement)) return;
            const s = window.getSelection();
            const region = selectionRegion(s);
            const read = region ? readLessonSelection(s, region.element) : null;
            if (!region || !read) { setSel(null); setTopic(null); rangeRef.current = null; return; }
            rangeRef.current = s && s.rangeCount ? s.getRangeAt(0).cloneRange() : null;
            regionRef.current = region.element;
            setTopic(was => (was && was.nodeId === region.nodeId && was.title === region.title && was.kind === region.kind
                ? was : { nodeId: region.nodeId, title: region.title, kind: region.kind }));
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
    }, []);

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
            const region = regionRef.current;
            // Nothing drawn (no model and a passage, say), or a dialog opened
            // over it: the key is not this surface's. The dialog its text sits
            // in (a mastery check, a review) is under it, not over it.
            if (!box || [...document.querySelectorAll('[aria-modal="true"]')].some(d => !box.contains(d) && !(region && d.contains(region)))) return;
            const inside = box.contains(document.activeElement);
            const at = document.activeElement;
            // On the running talk's control, which Tab goes by on its way round this panel. Its own, open, takes its keys first.
            const onTalk = !!at?.closest('[data-over-dialogs]') && !document.getElementById('talk-float-panel');
            // A key pressed in the selected text's region, on the dialog or
            // page around it, or with focus nowhere; one in a field or panel
            // elsewhere is that field's.
            const fromLesson = !e.defaultPrevented && !e.isComposing && !isTextEntry(e.target)
                && (at === document.body || (!!region && !!at && (region.contains(at) || at.contains(region))));
            // In a dialog, or the review session that covers the page (a
            // portal beside `#root` keeping Tab as a dialog does), Tab walks
            // this panel's own buttons: their trap would pull it back in at
            // the first press.
            const page = document.getElementById('root');
            const covered = !!region && (!!region.closest('[aria-modal="true"]') || (!!page && !page.contains(region)));
            if (e.key === 'Tab' && (inside || onTalk) && covered) {
                trapTab(e, box);
                e.stopPropagation();
                return;
            }
            if (e.key === 'Escape') {
                if (e.isComposing || (!inside && !onTalk && !fromLesson)) return;
                // One Escape closes the topmost thing only: this, not a dialog
                // under it; claimed, so a page's own Escape does not also act.
                e.preventDefault();
                e.stopPropagation();
                dismiss();
            } else if (e.key === 'Tab' && !e.shiftKey && !inside && fromLesson) {
                const first = boxRef.current?.querySelector<HTMLElement>('button:not([disabled]), textarea');
                if (first) { e.preventDefault(); first.focus(); }
            }
        };
        // A finger's tap beside the panel is spent on closing it, as beside a
        // menu (`endOutsidePress`): with the selection already let go, its
        // click would otherwise turn the card or open the notes' editor.
        const onDown = (e: PointerEvent) => {
            if (phase === 'offer' || boxRef.current?.contains(e.target as Node)) return;
            // The running talk's control floats over this too: pausing the talk leaves it open.
            if ((e.target as Element | null)?.closest?.('[data-over-dialogs], [data-panel-popover]')) return;
            close();
            endOutsidePress(e);
        };
        document.addEventListener('keydown', onKey, true);
        document.addEventListener('pointerdown', onDown, true);
        return () => { document.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onDown, true); };
    }, [open, phase, close, dismiss]);

    // The phone's Back closes an opened panel, as Escape does; the offer alone
    // holds no history entry.
    useBackClose(open && phase !== 'offer', dismiss);

    if (!open || !sel || !topic) return null;
    const refused = sel === 'visual';
    const chosen = refused ? null : sel;
    const [quoteOpen, quoteClose = ''] = t("“{{text}}”", { text: QUOTE_SLOT }).split(QUOTE_SLOT);
    const canExplain = !!ready && !!chosen;
    const canWrite = ready === false && !!chosen?.term;
    // Nothing this surface could do: no bar at all. A refusal is said only
    // where Explain would otherwise be offered.
    if (phase === 'offer' && !canExplain && !canWrite && !(refused && ready)) return null;

    // Under a finger the phone's own menu, the selection's handles and
    // Chrome's search bar stay up as long as the selection does, over the
    // panel at the foot of the screen. The panel holds the text: let it go.
    const leaveSelection = () => {
        if (touch) window.getSelection()?.removeAllRanges();
    };

    const explain = async () => {
        if (!chosen || chosen.tooLong) return;
        // Read at the press, not at the selection: the item may have been
        // answered (or a second try opened) with its text still selected.
        const region = regionRef.current;
        const unanswered = !!region?.hasAttribute('data-explain-unanswered');
        // Told before the model is asked: the help is given at the press,
        // whether or not the answer comes back.
        if (unanswered && region?.isConnected) region.dispatchEvent(new CustomEvent(EXPLAIN_HELP_EVENT, { bubbles: true }));
        setUncounted(unanswered && !!region?.hasAttribute('data-explain-uncounted'));
        const mine = ++asked.current;
        const { text, sentence, part } = chosen;
        setPhase('explaining');
        leaveSelection();
        setError('');
        try {
            const res = await api.explainSelection(topic.nodeId, text, sentence, unanswered ? '' : part, topic.kind, unanswered);
            if (mine !== asked.current) return;
            setAnswer(res.explanation);
            setPhase('answer');
        } catch (e) {
            if (mine !== asked.current) return;
            setError(failureText(e, t("Could not reach the AI to explain this.")));
            setPhase('failed');
        }
    };

    // The sentence is read later from the range kept when the text was
    // selected, which letting the page's selection go leaves alone.
    const write = () => {
        setPhase('write');
        leaveSelection();
    };

    const addCard = async (back: string, byLearner: boolean) => {
        if (!chosen || !back.trim()) return;
        // Closed before the write came back: its result belongs to nothing on screen.
        const mine = asked.current;
        setCard({ kind: 'busy' });
        try {
            const { front, extra } = chosen.card;
            const res = await api.addAssistantCard({ nodeId: topic.nodeId, front, back: back.trim(), extra, byLearner });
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

    // A drill launched from a lesson knows its topic but not the topic's name.
    const cardLine = card.kind === 'added'
        ? (card.existed ? t("This topic already has that card.") : topic.title ? t("Card added to {{topic}}.", { topic: topic.title }) : t("Card added."))
        : card.kind === 'refused' ? card.text : null;

    // A lone button floats on its own shadow: a bordered button inside a
    // bordered surface is a box in a box. A line of text beside it keeps the surface.
    // It takes the surface's fill too: an outline alone lets the lesson's text
    // show through it.
    const lone = phase === 'offer' && !refused && !chosen?.tooLong;
    const chip = lone ? 'shadow-lg bg-white dark:bg-slate-700' : undefined;

    const body = phase === 'offer' ? (
        <div className={`flex flex-wrap items-center gap-2 ${lone ? '' : 'p-1.5'}`}>
            {refused ? (
                <p className="px-2 py-1 text-sm text-slate-600 dark:text-slate-300">
                    {t("Explain works on the text, not on a drawing.")}
                </p>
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
                    onClick={write}
                    icon={<Layers className="w-4 h-4" aria-hidden="true" />}
                >
                    {t("Make a card")}
                </Button>
            )}
        </div>
    ) : (
        <div className="flex flex-col gap-3 p-3 sm:p-4 max-h-[50dvh] overflow-y-auto">
            <p className="text-sm font-semibold text-slate-900 dark:text-white line-clamp-2 break-words">
                {quoteOpen}<Quote parts={chosen?.parts ?? []} />{quoteClose}
            </p>
            {uncounted && phase !== 'write' && (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                    {t("Your answer to this question will not count toward your progress.")}
                </p>
            )}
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
                        nodeId={topic.nodeId}
                        autoBuild={false}
                        className="text-[0.9375rem] leading-6 text-slate-700 dark:text-slate-200"
                    />
                </div>
                <AiDisclosure className="!justify-start !text-start" />
            </>)}
            {/* Saved: the meaning as the card now holds it, not a greyed field
                that reads as broken or as a hint. */}
            {phase === 'write' && card.kind === 'added' && (
                <p className="text-[0.9375rem] leading-6 text-slate-700 dark:text-slate-200 whitespace-pre-line">{meaning.trim()}</p>
            )}
            {phase === 'write' && card.kind !== 'added' && (
                <label className="flex flex-col gap-1.5 text-sm text-slate-700 dark:text-slate-200">
                    {t("What it means")}
                    <TextArea
                        rows={3}
                        value={meaning}
                        maxLength={2000}
                        onChange={e => setMeaning(e.target.value)}
                        disabled={card.kind === 'busy'}
                    />
                </label>
            )}
            {cardLine && (
                // Green only for a card that was made; one already there changed nothing.
                <p className={`text-sm ${card.kind === 'refused' ? 'text-amber-700 dark:text-amber-400'
                    : card.kind === 'added' && card.existed ? 'text-slate-600 dark:text-slate-300'
                    : 'text-emerald-700 dark:text-emerald-400'}`} role="status">{cardLine}</p>
            )}
            <ActionLine end>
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
            </ActionLine>
        </div>
    );

    return (
        <SelectionSurface
            open
            rangeRef={rangeRef}
            surfaceRef={boxRef}
            touch={touch}
            framed={!lone}
            label={t("Selected text")}
            role={phase === 'offer' ? 'toolbar' : 'dialog'}
            className={phase === 'offer' ? 'w-max' : touch ? '' : 'w-[24rem]'}
            {...hold}
        >
            {body}
        </SelectionSurface>
    );
}
