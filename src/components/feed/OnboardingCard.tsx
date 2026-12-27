import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../../api';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { useOpenMasteryCheck } from '../../hooks/useOpenMasteryCheck';
import { useStore } from '../../store';
import { useReloadWithAnswers } from '../LoadFailed';
import { Check, Compass, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton } from '../ui/Button';
import HelpMark from '../ui/HelpMark';
import { k } from '../../i18n';
import { RECHECK_MS, STEP_GUIDES, type StepKey, type StepTargets } from './onboardingSteps';

interface OnboardingStatus {
    dismissed: boolean;
    steps: Partial<Record<StepKey, boolean>>;
}

/**
 * Each step is one stage of the loop the app is built around, and each is
 * ticked by DOING the thing (GET /api/onboarding reads the real data), never
 * by pressing "next" on a tooltip.
 *
 * The stage names are deliberately not shown: a badge before each label would
 * be the only place those five words appear in the interface, naming the
 * app's own vocabulary to a reader with nothing to attach it to.
 *
 * `help` is for the two terms a label cannot carry. Strangers shown the card
 * did not know where a deadline is set or what it does, nor what completing
 * a topic asks of them; reading a lesson and answering a question explain
 * themselves, and a (?) on them would only repeat the label.
 */
const STEPS: { key: StepKey; label: string; help?: string }[] = [
    // Any course ticks this, so an imported course, a sample or an Anki deck counts.
    { key: 'project', label: k("Add a course") },
    {
        key: 'schedule', label: k("Set a deadline"),
        help: k("Pick the day you want to finish by, such as an exam. The app spreads the topics over your study days until then and shows whether you are on pace."),
    },
    { key: 'lesson', label: k("Read a lesson") },
    { key: 'answer', label: k("Answer a question") },
    {
        key: 'prove', label: k("Complete a topic"),
        help: k("Each topic ends with a mastery check, a short test on the whole topic. Pass it and the topic is complete. Miss some, and it explains each one and lets you take it again."),
    },
    // No "add your own material" step: many learners never upload a file, and
    // a step that is optional for them would keep the card from ever retiring.
];

/**
 * First-run guidance, at the top of Today: five steps, each with the button
 * that does it, or goes to where it is done.
 *
 * It was five lines with a sentence each and no button, folded to
 * "Getting started 1 / 5" once a course existed. Strangers shown it said the
 * same thing: "a to-do list I have to translate into actions myself", and none
 * of them would have opened the folded line. So it is always open, short
 * enough to sit above a lesson on a phone, and every step not done carries
 * its action:
 *   - Set a deadline: the course's plan, opened here on Today;
 *   - Read a lesson, Answer a question: Go to the lesson / question brings
 *     the card into view (one "Show me" on both read as the same button);
 *   - Complete a topic: Go to the check goes to the topic's end card when it
 *     is on Today, and otherwise Take the check opens the check on the first
 *     topic read here. Offered before a lesson is read, it read as a
 *     test on material not yet seen, so until then the row says "Read a
 *     lesson first" under its label. Said centred where the button goes,
 *     three of four strangers took it for a greyed-out button.
 * A step with nothing on Today to do it on shows no button, never one that
 * goes nowhere.
 *
 * The ticks follow what the learner does: each answer the server has saved,
 * each plan saved and each check closed makes it ask again. A checklist
 * finished during the visit stays, every row ticked, until the next visit;
 * one already finished, or dismissed, is not drawn at all.
 */
export default function OnboardingCard({ targets, onShow, atTop }: {
    targets: StepTargets;
    /** Bring Today's card with this key into view. */
    onShow: (key: string) => void;
    /** Is the reader at the top of Today, where a card that comes late pushes nothing away? */
    atTop: () => boolean;
}) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const openCheck = useOpenMasteryCheck();
    const setShowScheduleModal = useStore(s => s.setShowScheduleModal);
    const addToast = useStore(s => s.addToast);
    const [status, setStatus] = useState<OnboardingStatus | null>(null);
    const [hidden, setHidden] = useState(false);
    // Finished on arrival: nothing to show. Finished here: say so, ticked.
    const finishedOnArrival = useRef<boolean | null>(null);
    const ids = useId();

    // What can tick a step while Today is open. Answers count once the server
    // has saved them (`feedSavedByNode`), never when a card is optimistically
    // marked done: asked then, the server would still say no.
    const saved = useStore(s => Object.values(s.feedSavedByNode).reduce((a, b) => a + b, 0));
    const planned = useStore(s => s.projects.filter(p => p.start_date && p.deadline).length);
    const checking = useStore(s => s.masteryGate.isOpen);
    // A topic marked done on its end card ("Mark done without the check"):
    // the card is closed only after the server took the write.
    const endsClosed = useStore(s => Object.keys(s.feedDone).filter(key => key.startsWith('checkpoint-') && s.feedDone[key]).length);
    const signal = `${saved}|${planned}|${checking}|${endsClosed}`;

    // Only the latest answer counts: an older one arriving last would put
    // back a tick the learner has since earned.
    const asked = useRef(0);
    const sectionRef = useRef<HTMLElement>(null);
    const keepFocus = useRef(false);
    const load = () => {
        const n = ++asked.current;
        return api.getOnboarding()
            .then((s: OnboardingStatus) => {
                if (n !== asked.current) return;
                if (finishedOnArrival.current == null) {
                    // It comes late, and the reader has gone on meanwhile.
                    if (hidden && !atTop()) return;
                    finishedOnArrival.current = STEPS.every(st => s.steps[st.key]);
                    setHidden(false);
                }
                // Focus inside the card: a tick may take the focused button away.
                const at = document.activeElement;
                keepFocus.current = !!at && at !== sectionRef.current && !!sectionRef.current?.contains(at);
                setStatus(s);
            })
            .catch(() => { if (n === asked.current && finishedOnArrival.current == null) setHidden(true); });
    };

    // Shown and not finished on arrival: the only state a tick can still
    // change. Finished or dismissed, it asks the server nothing more.
    const showing = !hidden && !!status && !status.dismissed && !finishedOnArrival.current;
    useEffect(() => { void load(); }, []);
    const first = useRef(true);
    useEffect(() => {
        if (first.current) { first.current = false; return; }
        if (!showing) return;
        const id = window.setTimeout(() => void load(), RECHECK_MS);
        return () => window.clearTimeout(id);
    }, [signal]);

    // Opened without the computer, it had nothing to draw: it comes when that
    // is back, and what was done meanwhile ticks once those answers are there.
    const lost = hidden && finishedOnArrival.current == null;
    useReloadWithAnswers(lost, false, () => { if (showing || (lost && atTop())) return load(); }, !hidden && !status);

    // A tick that takes away the focused button (the plan saved after its
    // dialog handed focus back to "Choose a date"): focus would fall to the
    // page. The card takes it instead, so a keyboard keeps its place.
    useEffect(() => {
        if (!keepFocus.current) return;
        keepFocus.current = false;
        const at = document.activeElement;
        if ((!at || at === document.body) && sectionRef.current?.isConnected) sectionRef.current.focus({ preventScroll: true });
    }, [status]);

    // The same while the dialog is open: once the step ticks, the button is
    // gone and the dialog's hand-back finds no opener.
    const openedHere = useRef(false);
    const dialogOpen = useStore(s => s.showScheduleModal) || checking;
    useEffect(() => {
        if (dialogOpen || !openedHere.current) return;
        openedHere.current = false;
        const id = window.setTimeout(() => {
            const at = document.activeElement;
            if ((!at || at === document.body) && sectionRef.current?.isConnected) sectionRef.current.focus({ preventScroll: true });
        });
        return () => window.clearTimeout(id);
    }, [dialogOpen]);

    // Undo closes its toast, so the button pressed is gone too: focus goes to
    // the card it brought back. Both hand-backs leave the page where it is:
    // the card is back in the place the reader saw it go from.
    const focusOnReturn = useRef(false);
    useEffect(() => {
        if (!showing || !focusOnReturn.current) return;
        focusOnReturn.current = false;
        sectionRef.current?.focus({ preventScroll: true });
    }, [showing]);

    if (!showing) return null;

    const doneCount = STEPS.filter(s => status.steps[s.key]).length;

    // Dismissed for good, so a press by mistake can be taken back. A press the
    // server did not take says so: hidden, the card would be back next visit.
    const dismiss = async () => {
        setHidden(true);
        try { await api.dismissOnboarding(); } catch {
            focusOnReturn.current = true;
            setHidden(false);
            addToast('error', t("Could not save"));
            return;
        }
        addToast('info', t("Getting started is hidden."), undefined, {
            label: t("Undo"),
            run: async () => {
                try { await api.dismissOnboarding(false); } catch {
                    addToast('error', t("Couldn't undo that"));
                    return;
                }
                focusOnReturn.current = true;
                setStatus(s => s && { ...s, dismissed: false });
                setHidden(false);
                // Hidden, it asked nothing: a step done meanwhile ticks now.
                void load();
            },
        });
    };

    type Action = { text: string; run: () => void } | { note: string };
    const action = (key: StepKey): Action | null => {
        switch (key) {
            case 'project':
                return { text: t("New course"), run: () => navigate('/projects', { state: { create: true } }) };
            case 'schedule':
                return targets.course ? { text: t("Choose a date"), run: () => { openedHere.current = true; setShowScheduleModal(true, targets.course!.id); } } : null;
            case 'lesson':
                return targets.lesson ? { text: t("Go to the lesson"), run: () => onShow(targets.lesson!) } : null;
            case 'answer':
                return targets.question ? { text: t("Go to the question"), run: () => onShow(targets.question!) } : null;
            case 'prove': {
                // The end card offers the check and the other ways to finish,
                // in the learner's own gate mode: go to it when it is here.
                if (targets.checkpoint) return { text: t("Go to the check"), run: () => onShow(targets.checkpoint!) };
                // Said only where a lesson on Today can be read.
                if (!status.steps.lesson && targets.lesson) return { note: t("Read a lesson first") };
                // A topic read on Today (`stepTargets`), never one not yet taught.
                if (!targets.topic) return null;
                const { nodeId, title, projectId } = targets.topic;
                return { text: t("Take the check"), run: () => { openedHere.current = true; void openCheck(nodeId, title, projectId); } };
            }
        }
    };

    return (
        <section
            ref={sectionRef}
            aria-labelledby={`${ids}-title`}
            // Where focus goes when a dialog a step opened closes (above).
            tabIndex={-1}
            className="outline-none rounded-2xl border border-accent/30 canvas-card-accent px-4 sm:px-5 py-3"
        >
            <div className="flex items-center gap-3">
                <span className="p-1.5 rounded-lg bg-accent/10 shrink-0">
                    <Compass className="w-4 h-4 text-accent-fg" aria-hidden="true" />
                </span>
                <div className="flex-1 min-w-0">
                    <h2 id={`${ids}-title`} className="text-sm font-semibold text-slate-900 dark:text-white">
                        {t("Getting started")}
                    </h2>
                    <p className="text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                        {t("{{done}} of {{total}} done", { done: doneCount, total: STEPS.length })}
                    </p>
                </div>
                <IconButton
                    size="sm"
                    onClick={dismiss}
                    label={t("Dismiss getting started")}
                    title={t("Dismiss")}
                    icon={<X className="w-4 h-4" />}
                />
            </div>

            {/* One grid for the list and every row a subgrid of it, so the
                buttons form one column of one width (the widest), their
                edges lined up, whichever rows have one. role="list": Safari
                drops a styled list's semantics without it.
                On a card narrow for its text (the container's rem follows the
                interface scale) that column left the labels one word a line,
                so there the button goes under its label and fills the line, as
                `ui/ActionLine` does. Every label's line is then as high as one
                with a (?), so each button is as far from its own label. */}
            <div className="mt-2 [container-type:inline-size]">
            <ol role="list" className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-3 touch:gap-y-2 [@container_(max-width:20rem)]:grid-cols-[auto_minmax(0,1fr)]">
                {STEPS.map(step => {
                    const done = !!status.steps[step.key];
                    const act = done ? null : action(step.key);
                    const note = act && 'note' in act ? act.note : null;
                    const button = act && 'run' in act ? act : null;
                    const labelId = `${ids}-${step.key}`;
                    return (
                        <li key={step.key} className="col-span-full grid grid-cols-subgrid items-center min-h-10 touch:min-h-11">
                            <span
                                aria-hidden="true"
                                className={`w-5 h-5 shrink-0 rounded-full flex items-center justify-center ${done
                                    ? 'bg-emerald-600 text-white'
                                    : 'border-2 border-slate-500 dark:border-slate-400'}`}
                            >
                                {done && <Check className="w-3 h-3" />}
                            </span>
                            <span className={`${button ? '' : 'col-[2/-1]'} flex-1 min-w-0 flex items-center gap-1 [@container_(max-width:20rem)]:min-h-9 touch:[@container_(max-width:20rem)]:min-h-11 larger-ui:[@container_(max-width:20rem)]:min-h-11`}>
                                {/* The strike goes on the label, never on the row:
                                    text-decoration propagates to every child and is
                                    placed by the ancestor's font. */}
                                <span
                                    id={labelId}
                                    className={`text-sm font-medium ${note ? 'py-1 touch:py-2.5' : ''} ${done
                                        ? 'text-slate-600 dark:text-slate-400 line-through'
                                        : 'text-slate-800 dark:text-slate-100'}`}
                                >
                                    {t(step.label)}
                                    {done && <span className="sr-only"> ({t("done")})</span>}
                                </span>
                                {step.help && (
                                    <HelpMark topic={t(step.label)} guide={STEP_GUIDES[step.key]}>
                                        {t(step.help)}
                                    </HelpMark>
                                )}
                            </span>
                            {button && (
                                <Button size="sm" variant="neutral" onClick={button.run} aria-describedby={labelId} className="w-full [@container_(max-width:20rem)]:col-start-2 [@container_(max-width:20rem)]:mb-2 touch:[@container_(max-width:20rem)]:mb-0">
                                    {button.text}
                                </Button>
                            )}
                            {/* Why the step has no button yet: a second row of
                                the step, from the label's column on, so the circle
                                stays level with the label. The (?) beside the
                                label is taller than its text (a finger's
                                target), hence the pull up; a label with a note
                                has the same padding, so one of two lines keeps
                                clear of it. */}
                            {note && (
                                <span className="col-start-2 col-end-[-1] -mt-1 touch:-mt-2.5 pb-2 text-xs text-slate-600 dark:text-slate-400">
                                    {note}
                                </span>
                            )}
                        </li>
                    );
                })}
            </ol>
            </div>
        </section>
    );
}
