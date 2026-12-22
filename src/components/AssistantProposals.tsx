import { useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
    AlertTriangle, ArrowUpRight, BookmarkPlus, Bug, Check, ExternalLink, Flag, Layers, Lightbulb, Link2, Loader2,
    Folder, FolderPlus, ListTree, MessageSquareWarning, MoveRight, Pencil, PenLine, Plus, RotateCcw, ShieldCheck, SkipForward, Trash2, Undo2, UserRound,
} from 'lucide-react';
import { refreshAboutYou, useAboutYou } from '../utils/aboutYou';
import Checkbox from './Checkbox';
import { ItemQuote, ReportedNote, reasonLabel, reportedLine, undoItemReport } from './ui/ReportItem';
import { keyWasShown, reportWriteMark, useItemReports } from '../utils/itemReportStore';
import type { ItemReport, ItemReportTarget } from '../utils/itemReports';
import { FileGlyph } from './attachments/AttachmentChips';
import { api } from '../api';
import { useStore } from '../store';
import { useOpenMasteryCheck } from '../hooks/useOpenMasteryCheck';
import Markdown from './Markdown';
import { Button } from './ui/Button';
import ReportProblemDialog from './ReportProblemDialog';
import { ProjectIcon, PROJECT_ICONS } from './ProjectIcon';
import { useLanguages } from './ProjectFormFields';
import {
    linkOf, liveOutcome, similarFront, shortCourseMade, shownAddress, PROJECT_FIELDS, type CardProposal, type CheckTarget, type CourseDraftProposal, type LinkProposal,
    type OutlineProposal, type ProjectEditProposal, type ProjectField, type ReportProposal, type SaveProposal, type ShortCourseProposal, type TopicEditProposal,
    type WrongProposal,
} from '../utils/assistantWrites';
import { REPORT_FORMS } from '../utils/report';
import { accentSolidTriplet } from '../utils/color';
import { projectColourName } from '../../server/projectFields.js';
import { useCreationRuns } from './creation/creationRuns';
import { useNumberFormat } from '../hooks/useNumberFormat';
import { listFormat, uiLocale } from '../utils/locale';
import { k } from '../i18n';
import { cx } from './ui/vocabulary';
import { freeColour } from '../utils/freeColour';
import { fileNotice } from '../utils/serverText';
import { readReason } from './shortCourses/readReasons';
import { useElementWidth } from '../hooks/useElementWidth';
import { useRootFontSize } from '../hooks/useRootFontSize';
import type { TFunction } from 'i18next';
import type { AssistantCheck, AssistantEditKind, ChatAttachment, OutlineFacts, OutlinePlace, OutlinePlan, OutlineStep } from '../types';
import { compareCheck, type CompareCardProposal, type DiffRun } from '../utils/compareBlocks';
import { diffWords, type WordPart } from '../utils/wordDiff';
import { MarkedText, PairSeam } from './CompareCard';

/**
 * What the assistant PREPARED, drawn under its answer for the learner to press
 * (src/utils/assistantWrites.ts). Nothing here happens on the model's say-so.
 *
 * Every title on these controls came back from the database through
 * /api/nodes/labels; a topic id the model invented resolves to nothing and its
 * proposal is not drawn, the same silence an invented `[[open:…]]` gets.
 */

/** A topic id resolved by the drawer. */
export interface TopicLabel {
    id: number;
    projectId: number;
    title: string;
    projectName: string;
    status?: string;
    projectStatus?: string;
    /** Only a `topic` takes a check; a card hangs on a topic or a deck's stage. */
    kind?: 'topic' | 'section' | 'note' | 'stage';
}

/**
 * What happened to each proposal, for the life of the page. The drawer redraws
 * a turn under a new key when a history reload swaps its provisional id for
 * the stored one; kept in the component, "Added" would turn back into "Add".
 */
const outcomes = new Map<string, { state: 'added' | 'existed' | 'undone' | 'kept' | 'saved' | 'opened'; cardId?: number; nodeId?: number; projectId?: number; seen?: boolean }>();

/** Open the app's own mastery check on a topic. The gate mode is read on the press. */
export function CheckButtons({ checks, labels }: { checks: CheckTarget[]; labels: Record<number, TopicLabel> }) {
    const { t } = useTranslation();
    const openMasteryCheck = useOpenMasteryCheck();
    // A check is taken on a topic: a section, a note or a deck's stage draws
    // nothing, the same silence an invented id gets.
    const resolved = checks.map(c => labels[c.nodeId]).filter((l): l is TopicLabel => l?.kind === 'topic');
    if (!resolved.length) return null;
    const open = (l: TopicLabel) => openMasteryCheck(l.id, l.title, l.projectId);
    return (
        <div className="flex flex-col items-start gap-1.5">
            {resolved.map(l => (
                // A topic title can be any length and a phone's drawer is 390px:
                // the label truncates, and the whole of it is the tooltip.
                <Button
                    key={l.id} variant="neutral" className="max-w-full"
                    icon={<ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />}
                    onClick={() => open(l)} title={`${l.title} · ${l.projectName}`}
                >
                    {/* A completed topic's check is a retake: it stays completed whatever the score. */}
                    <span className="min-w-0 truncate">{l.status === 'completed'
                        ? t("Retake the mastery check: {{topic}}", { topic: l.title })
                        : t("Take the mastery check: {{topic}}", { topic: l.title })}</span>
                </Button>
            ))}
        </div>
    );
}

/**
 * What a check said, beside the button it unlocks (alone in the foot when it
 * refused the item). `undefined` is a check still
 * running; a verdict's reason is the server's (English, like its other notes).
 */
function CheckLine({ check, what }: { check: AssistantCheck | null | undefined; what: 'card' | 'link' }) {
    const { t } = useTranslation();
    if (check === null) return null;
    if (check === undefined) {
        return (
            <p className="inline-flex items-center gap-1.5 text-sm text-slate-500 dark:text-slate-400">
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                {what === 'card' ? t("Checking the answer…") : t("Opening the page…")}
            </p>
        );
    }
    // A passed check says nothing: the button being there is the result.
    if (check.verdict === 'ok') return null;
    // A preview never opens the model's address (server/assistantChecks.js
    // `peekLink`); the Save press does, and this line says so.
    if (check.unopened) {
        return (
            <p className="text-sm text-slate-500 dark:text-slate-400">
                {t("Saving checks that the page opens.")}
            </p>
        );
    }
    if (check.verdict === 'disputed') {
        return (
            <p className="inline-flex items-start gap-1.5 text-sm text-amber-700 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                {what === 'card' && check.detail?.answer
                    ? t("Not offered: this answer looks wrong. A second AI, not shown it, answered “{{answer}}”, and when shown both answers it chose that one.", { answer: check.detail.answer })
                    : t("Not offered: {{reason}}.", { reason: check.reason })}
            </p>
        );
    }
    return (
        <p className="inline-flex items-start gap-1.5 text-sm text-slate-500 dark:text-slate-400">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
            {t("Not checked: {{reason}}.", { reason: check.reason })}
        </p>
    );
}

/**
 * Each item's own check, kept for the page's life. `ids` name exactly what is
 * asked, one per item and in the order `ask` answers them: an item is given
 * only the verdict asked about it, so a card a growing message adds waits for
 * its own check instead of borrowing an earlier card's. Undefined = still
 * checking.
 */
const checkByItem = new Map<string, AssistantCheck>();
/** Which request gave each item its verdict: an older one answering late never replaces a newer one's. */
const checkRequestOf = new Map<string, number>();
let lastCheckRequest = 0;
/** Every mounted preview, told when a verdict lands, even one from a request it has moved on from. */
const checkListeners = new Set<() => void>();
function useChecks(ids: readonly string[], ask: () => Promise<AssistantCheck[]>, enabled: boolean): (AssistantCheck | undefined)[] {
    const key = JSON.stringify(ids);
    const [, settled] = useReducer((n: number) => n + 1, 0);
    useEffect(() => { checkListeners.add(settled); return () => { checkListeners.delete(settled); }; }, []);
    // A failed request is not kept for the page: a later mount asks again.
    const [failed, setFailed] = useState<{ key: string; check: AssistantCheck } | null>(null);
    useEffect(() => {
        if (!enabled || ids.every(id => checkByItem.has(id))) return;
        let live = true;
        const request = ++lastCheckRequest;
        ask()
            .then(list => {
                ids.forEach((id, i) => {
                    if (!list[i] || (checkRequestOf.get(id) ?? 0) > request) return;
                    checkByItem.set(id, list[i]);
                    checkRequestOf.set(id, request);
                });
                checkListeners.forEach(notify => notify());
            })
            // The request itself failed: say so for each item it asked about rather than spin for ever.
            .catch(e => { if (live) setFailed({ key, check: { verdict: 'unchecked', reason: e instanceof Error ? e.message : String(e) } }); });
        return () => { live = false; };
        // `ask` is rebuilt every render; the ids say what it asks about.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, enabled]);
    return ids.map(id => checkByItem.get(id) ?? (failed?.key === key ? failed.check : undefined));
}

type CardOutcome = NonNullable<ReturnType<typeof outcomes.get>>;
type CardToAdd = { front: string; back: string; extra?: string | null };

/**
 * Add and Undo for one card the assistant offered, through its one card door
 * (`POST /api/assistant/cards`): a prepared ```card and a side-by-side pair
 * both go this way. `label` null is a topic that did not resolve: nothing is
 * asked about it, and the caller draws nothing.
 */
function useCardAdd(key: string, card: CardToAdd, label: TopicLabel | null) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [outcome, setOutcome] = useState(() => outcomes.get(key));
    const [busy, setBusy] = useState(false);
    const record = (o: CardOutcome) => { outcomes.set(key, o); setOutcome(o); };
    // The model cannot see this topic's cards, so it may reword one the
    // learner already has; the preview names it before Add is pressed.
    const [similar, setSimilar] = useState<string | null>(null);
    const nodeId = label?.id ?? null;
    useEffect(() => {
        if (nodeId == null) return;
        let live = true;
        api.getFlashcards(nodeId)
            .then(existing => { if (live) setSimilar(similarFront(card.front, existing.map(c => c.front))); })
            .catch(() => { /* no hint is not a failure */ });
        return () => { live = false; };
    }, [nodeId, card.front]);
    const inactive = label?.projectStatus != null && label.projectStatus !== 'active';

    const add = async () => {
        if (nodeId == null) return;
        setBusy(true);
        try {
            const r = await api.addAssistantCard({ nodeId, front: card.front, back: card.back, extra: card.extra ?? null });
            record({ state: r.existed ? 'existed' : 'added', cardId: r.id });
        } catch (e) {
            addToast('error', t("Could not add the card"), e instanceof Error ? e.message : String(e));
        } finally { setBusy(false); }
    };
    const undo = async () => {
        if (!outcome?.cardId) return;
        setBusy(true);
        try {
            // Removed only while nobody has studied it: a reviewed card keeps
            // its history, and deleting it is the card editor's job.
            const r = await api.undoAssistantCard(outcome.cardId);
            record(r.kept ? { ...outcome, state: 'kept' } : { state: 'undone' });
        } catch (e) {
            addToast('error', t("Could not remove the card"), e instanceof Error ? e.message : String(e));
        } finally { setBusy(false); }
    };
    return { outcome, busy, similar, inactive, add, undo };
}

/** Add card with what the check said beside it, then Added / Undo: the foot of every offered card. */
function CardAddFoot({ state, check, className = '' }: { state: ReturnType<typeof useCardAdd>; check: AssistantCheck | undefined; className?: string }) {
    const { t } = useTranslation();
    const { outcome, busy, similar, inactive, add, undo } = state;
    return (
        <>
            {!outcome && (similar || inactive) && (
                <div className={`${className} space-y-1 text-sm text-slate-500 dark:text-slate-400`}>
                    {similar && <p>{t("You already have a similar card: “{{front}}”", { front: similar })}</p>}
                    {inactive && <p>{t("This course is not active, so the card will not come up in your reviews.")}</p>}
                </div>
            )}
            {/* The check's result stands beside the button it unlocks; the
                button itself says the card is not added yet. Where the row
                is too narrow the line wraps ABOVE the button (wrap-reverse):
                under it, it reads as what pressing did. */}
            <div className={`${className} flex ${outcome ? 'flex-wrap' : 'flex-wrap-reverse'} items-center gap-2 empty:hidden`}>
                {(!outcome || outcome.state === 'undone') && check?.verdict === 'disputed' ? (!outcome && <CheckLine check={check} what="card" />) : !outcome || outcome.state === 'undone' ? (
                    <>
                        <Button size="sm" variant="neutral" icon={<Layers className="w-3.5 h-3.5" aria-hidden="true" />} busy={busy} disabled={check === undefined} onClick={add}>{t("Add card")}</Button>
                        {!outcome && <CheckLine check={check} what="card" />}
                        {outcome?.state === 'undone' && <span className="text-sm text-slate-500 dark:text-slate-400">{t("Removed")}</span>}
                    </>
                ) : outcome.state === 'existed' ? (
                    <span className="inline-flex items-center gap-1.5 text-sm text-slate-500 dark:text-slate-400">
                        <Check className="w-4 h-4" aria-hidden="true" />{t("Already one of your cards")}
                    </span>
                ) : outcome.state === 'kept' ? (
                    <span className="inline-flex items-start gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                        <Check className="w-4 h-4 mt-0.5 shrink-0 text-accent-fg" aria-hidden="true" />
                        {t("Kept: you have reviewed this card since, so its history stays. To delete it, open it where you review it.")}
                    </span>
                ) : (
                    <>
                        <span className="inline-flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                            <Check className="w-4 h-4 text-accent-fg" aria-hidden="true" />{t("Added")}
                        </span>
                        <Button size="sm" variant="quiet" icon={<RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />} busy={busy} onClick={undo}>{t("Undo")}</Button>
                    </>
                )}
            </div>
        </>
    );
}

function CardPreview({ card, label, turnKey, index, check }: { card: CardProposal; label: TopicLabel; turnKey: string; index: number; check: AssistantCheck | undefined }) {
    const { t } = useTranslation();
    const state = useCardAdd(`${turnKey}:card:${index}`, card, label);
    const { outcome } = state;

    return (
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
            <div className="flex items-center gap-2 px-3 pt-2.5 text-sm text-slate-500 dark:text-slate-400">
                <Layers className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">
                    {t("New card for {{topic}}", { topic: label.title })}
                    <span> · {label.projectName}</span>
                </span>
            </div>
            <div className="px-3 py-2 space-y-2">
                <Markdown content={card.front} className="text-sm leading-6 font-medium text-slate-800 dark:text-slate-100" />
                <div className="border-t border-slate-200 dark:border-slate-700" />
                {/* A back the check rejected is still shown — the learner may
                    want to see what was claimed — but never as an answer. */}
                <Markdown
                    content={card.back}
                    className={check?.verdict === 'disputed' && !outcome
                        ? 'text-sm leading-6 text-slate-500 dark:text-slate-400 line-through'
                        : 'text-sm leading-6 text-slate-700 dark:text-slate-200'}
                />
                {card.extra && <Markdown content={card.extra} className="text-sm leading-6 text-slate-500 dark:text-slate-400" />}
            </div>
            <div className="px-3 pb-3 space-y-2">
                <CardAddFoot state={state} check={check} />
            </div>
        </div>
    );
}

/**
 * Add card under a side-by-side pair that names a topic
 * (src/components/CompareCard.tsx): the pair is the preview, so this is only
 * where the card goes, the check, and the press. The same cold check as a
 * prepared card runs first; a translation is also asked the other way round,
 * since a cold answer to the front proves only the back (`compareCheck`).
 */
export function CompareCardAdd({ card, labels, turnKey }: { card: CompareCardProposal; labels: Record<number, TopicLabel>; turnKey: string }) {
    const { t } = useTranslation();
    const resolved = labels[card.nodeId];
    // `topic: 4:17` names the course too: a node of another course is no card.
    const label = (resolved?.kind === 'topic' || resolved?.kind === 'stage') && resolved.projectId === card.projectId ? resolved : null;
    const key = `${turnKey}:compare:${card.nodeId}:${card.front}\u0000${card.back}:note:${card.extra ?? ''}`;
    const asked = [{ nodeId: card.nodeId, front: card.front, back: card.back }];
    if (card.reverse) asked.push({ nodeId: card.nodeId, ...card.reverse });
    // One request per direction: in one, the checker would read each
    // direction's answer as the other's question, and neither pass is cold.
    // Keyed by exactly what is asked: a reverse that changes is asked again.
    const checks = useChecks(asked.map(c => `${key}:check:${JSON.stringify(c)}`), () => Promise.all(asked.map(c => api.checkAssistantProposals({ cards: [c] }).then(r => r.cards[0]))), label != null);
    const check = compareCheck(checks, card.reverse !== null, {
        reverse: why => (why ? t("asked the other way round, {{reason}}", { reason: why }) : t("asked the other way round, a second AI disagreed")),
        unchecked: why => (why ? t("the translation could not be checked ({{reason}})", { reason: why }) : t("the translation could not be checked")),
    }) as AssistantCheck | undefined;
    const state = useCardAdd(key, card, label);
    if (!label) return null;
    return (
        <div className="not-prose space-y-2">
            <p className="inline-flex max-w-full items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
                <Layers className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate" title={`${label.title} · ${label.projectName}`}>
                    {t("As a card for {{topic}}", { topic: label.title })}
                    <span> · {label.projectName}</span>
                </span>
            </p>
            <CardAddFoot state={state} check={check} />
        </div>
    );
}

/** Each proposed card as a preview with an Add button — once it is checked. */
export function CardProposals({ cards, labels, turnKey }: { cards: CardProposal[]; labels: Record<number, TopicLabel>; turnKey: string }) {
    const shown = cards.map((card, i) => ({ card, i, label: labels[card.nodeId] }))
        .filter(x => x.label?.kind === 'topic' || x.label?.kind === 'stage');
    // All of a message's cards in one request: the server asks one cold pass
    // per topic rather than one per card. Each card is named by what is asked
    // about it, so the verdict it shows is its own.
    const checks = useChecks(shown.map(x => `${turnKey}:card:${JSON.stringify([x.card.nodeId, x.card.front, x.card.back])}`),
        () => api.checkAssistantProposals({ cards: shown.map(x => ({ nodeId: x.card.nodeId, front: x.card.front, back: x.card.back })) }).then(r => r.cards),
        shown.length > 0);
    if (!shown.length) return null;
    return (
        <div className="space-y-2">
            {shown.map((x, k) => (
                <CardPreview key={x.i} card={x.card} label={x.label!} turnKey={turnKey} index={x.i}
                    check={checks[k]} />
            ))}
        </div>
    );
}

// ---------------------------------------------------------------------------
// Changes to a course, a topic's title, a saved page, a new course
// ---------------------------------------------------------------------------

type EditOutcome = {
    state: 'applied' | 'undone';
    editId: number;
    /** What the preview showed before Apply: the "before" side of an applied change. */
    before: Record<string, string | number | null>;
    /** Fields Undo left alone because the learner changed them since; absent when
     *  that is not known (an Undo read back after a reload, one already done
     *  elsewhere, a deleted target). */
    kept?: string[];
};
const editOutcomes = new Map<string, EditOutcome>();

/** `source` names the block in a STORED message; a turn still under its
 *  provisional id has none yet, and its Undo lives for the page only. */
const sourceOf = (turnKey: string, kind: string, index: number) => (/^\d+$/.test(turnKey) ? `${turnKey}:${kind}:${index}` : null);

const sameValue = (a: unknown, b: unknown) => String(a ?? '') === String(b ?? '');

/**
 * The shared half of every Apply/Undo preview: the target's values now, the
 * record of an Apply (found again after a reload by `source`), and the three
 * presses. A target that does not exist draws nothing.
 */
function useAppliedChange({ kind, targetId, projectId, changes, outcomeKey, source }: {
    kind: AssistantEditKind; targetId: number; projectId?: number;
    changes: Record<string, string | number>; outcomeKey: string; source: string | null;
}) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const loadProjects = useStore(s => s.loadProjects);
    const [current, setCurrent] = useState<Record<string, string | number> | null | 'missing'>(null);
    const [outcome, setOutcomeState] = useState<EditOutcome | undefined>(() => editOutcomes.get(outcomeKey));
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    const setOutcome = (o: EditOutcome) => { editOutcomes.set(outcomeKey, o); setOutcomeState(o); };

    useEffect(() => {
        let live = true;
        api.getAssistantTarget(kind, targetId)
            .then(v => { if (live) setCurrent(v); })
            .catch(() => { if (live) setCurrent('missing'); });
        // A preview drawn again after a reload: its Apply is on record.
        if (!editOutcomes.has(outcomeKey) && source) {
            api.getAssistantEdit(source)
                .then(({ edit }) => {
                    if (!live || !edit || edit.kind === 'outline') return;
                    setOutcome({ state: edit.undone ? 'undone' : 'applied', editId: edit.id, before: edit.before });
                })
                .catch(() => { /* no record is a fresh preview */ });
        }
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [kind, targetId, outcomeKey, source]);

    const fields = Object.keys(changes);
    const values = current && current !== 'missing' ? current : null;
    const inPlace = !!values && fields.every(f => sameValue(values[f], changes[f]));

    const apply = async () => {
        if (!values) return;
        setBusy(true);
        setNote(null);
        try {
            const expect = Object.fromEntries(fields.map(f => [f, values[f]]));
            const r = await api.applyAssistantEdit({ kind, targetId, projectId, changes, expect, source });
            setCurrent(r.current);
            if (!r.unchanged && r.id != null) setOutcome({ state: 'applied', editId: r.id, before: expect });
            if (kind === 'project' || kind === 'topic') void loadProjects({ silent: true });
        } catch (e) {
            const data = (e as { data?: { stale?: string[]; current?: Record<string, string | number> } }).data;
            if (data?.stale && data.current) {
                // Something moved since the preview was drawn: show it as it is
                // now, and let the learner decide again.
                setCurrent(data.current);
                setNote(t("Nothing was changed: this was edited after the assistant wrote its suggestion. The box now shows it as it is now; press the button again to replace that."));
            } else {
                addToast('error', t("Could not apply the change"), e instanceof Error ? e.message : String(e));
            }
        } finally { setBusy(false); }
    };
    const undo = async () => {
        if (!outcome) return;
        setBusy(true);
        try {
            const r = await api.undoAssistantEdit(outcome.editId);
            if (r.current) setCurrent(r.current);
            setOutcome({ ...outcome, state: 'undone', kept: r.kept });
            if (kind === 'project' || kind === 'topic') void loadProjects({ silent: true });
        } catch (e) {
            addToast('error', t("Could not undo the change"), e instanceof Error ? e.message : String(e));
        } finally { setBusy(false); }
    };
    return { current: values, missing: current === 'missing', outcome, busy, note, inPlace, apply, undo };
}

/** Something moved since the preview was drawn: Apply would now replace a newer
 *  value, so this is said as loudly as a refusal. */
function StaleNote({ text }: { text: string }) {
    return (
        <p className="inline-flex items-start gap-1.5 text-sm text-amber-700 dark:text-amber-300">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
            {text}
        </p>
    );
}

/** Apply, Applied + Undo, Undone + Apply: the foot of every change preview. */
function ApplyFoot({ outcome, busy, inPlace, canApply, onApply, onUndo, applyLabel, appliedLabel }: {
    outcome: EditOutcome | undefined; busy: boolean; inPlace: boolean; canApply: boolean;
    onApply: () => void; onUndo: () => void; applyLabel: string; appliedLabel: string;
}) {
    const { t } = useTranslation();
    if (outcome?.state === 'applied') {
        return (
            <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
                <span className="inline-flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                    <Check className="w-4 h-4 text-accent-fg" aria-hidden="true" />{appliedLabel}
                </span>
                <Button size="sm" variant="quiet" icon={<RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />} busy={busy} onClick={onUndo}>{t("Undo")}</Button>
            </div>
        );
    }
    // Nothing left to apply (every field refused) is not "already like this".
    if (!canApply) return null;
    if (inPlace && !outcome) {
        return (
            <p className="inline-flex items-center gap-1.5 px-3 pb-3 text-sm text-slate-500 dark:text-slate-400">
                <Check className="w-4 h-4" aria-hidden="true" />{t("Already like this")}
            </p>
        );
    }
    return (
        <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
            <Button size="sm" variant="neutral" icon={<Check className="w-3.5 h-3.5" aria-hidden="true" />} busy={busy} disabled={inPlace} onClick={onApply}>{applyLabel}</Button>
            {/* The heading and the button say nothing is done yet; after an
                Undo the same button is back, so say why. An Undo that kept
                fields changed since says so above, and "back as it was"
                would contradict it. An Undo read back after a reload has
                no `kept` on record, so it claims nothing. */}
            {outcome?.state === 'undone' && outcome.kept?.length === 0 && (
                <span className="text-sm text-slate-500 dark:text-slate-400">{t("Undone: it is back as it was.")}</span>
            )}
        </div>
    );
}

/** A course's tile as its card draws it: the colour made safe for white, the drawing on it. */
function CourseTile({ icon, color, size = 'md' }: { icon: string | null | undefined; color: string | null | undefined; size?: 'sm' | 'md' }) {
    return (
        <span
            className={`flex shrink-0 items-center justify-center rounded-lg text-white ${size === 'sm' ? 'h-7 w-7' : 'h-9 w-9'}`}
            style={{ backgroundColor: `rgb(${accentSolidTriplet(String(color || '#3B82F6'))})` }}
            aria-hidden="true"
        >
            <ProjectIcon icon={icon} className={size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
        </span>
    );
}

const ICON_LABEL = new Map(PROJECT_ICONS.map(d => [d.name, d.label]));

const STATUS_WORDS: Record<string, string> = { active: k("Active"), completed: k("Finished"), archived: k("Archived") };
const FIELD_LABEL = new Map<string, string>([
    ['name', k("Name")], ['icon', k("Icon")], ['color', k("Colour")], ['description', k("Description")],
    ['status', k("Status")], ['new_per_day', k("New cards a day")],
]);

/** Two versions of a text as runs, the words the other side lacks marked on each. */
function markedPair(before: string, after: string): [DiffRun[], DiffRun[]] {
    const d = diffWords(before, after);
    // Neighbouring marked parts join into one run, across a space the diff
    // matched between them, so "in a café" is one highlight, not three with
    // gaps between them.
    const runs = (parts: WordPart[]): DiffRun[] => parts.reduce<DiffRun[]>((out, p, i) => {
        const changed = p.mark || (/^\s+$/.test(p.text) && !!parts[i - 1]?.mark && !!parts[i + 1]?.mark);
        const last = out[out.length - 1];
        if (last && last.changed === changed) last.text += p.text;
        else out.push({ text: p.text, changed });
        return out;
    }, []);
    return [runs(d.before), runs(d.after)];
}

/** One changed thing in a pair: drawn on the now side and the after side. */
interface PairRow { key: string; label?: string; before: ReactNode; after: ReactNode }

/**
 * A suggested change drawn the way the assistant's side-by-side card draws a
 * fix (CompareCard.tsx): "Now" beside "After you apply" with the arrow line
 * between them, only what changes in it, and only the words that change
 * marked (struck red on the left, green on the right), so both sides read
 * alike and the difference is the marks. Side by side where the box has room,
 * one above the other where it does not (a phone's drawer); measured on the
 * box, never the window.
 */
function ChangePair({ applied, rows }: { applied: boolean; rows: PairRow[] }) {
    const { t } = useTranslation();
    const ref = useRef<HTMLDivElement>(null);
    const id = useId();
    const width = useElementWidth(ref);
    const rootPx = useRootFontSize();
    // About 10rem of text in each column once the padding, the line and the
    // room beside the arrow are taken: a tile and a short name side by side.
    const wide = width > 0 && width >= 26 * rootPx;
    // Once applied, the box is a record: "Before" and "After", never "Now".
    const names = applied ? [t("Before"), t("After")] : [t("Now"), t("After you apply")];
    const side = (i: 0 | 1, className: string) => (
        <div role="group" aria-labelledby={`${id}-side-${i}`} data-change-side={i} className={`min-w-0 ${className}`}>
            <p id={`${id}-side-${i}`} className="flex min-h-8 items-center text-xs font-medium text-slate-500 dark:text-slate-400">{names[i]}</p>
            <div className="space-y-2">
                {rows.map(r => (
                    // A course's own words may run the other way from the interface.
                    <div key={r.key} dir="auto" className="min-w-0 break-words text-sm text-slate-800 dark:text-slate-100">
                        {r.label && <p className="text-xs text-slate-500 dark:text-slate-400">{r.label}</p>}
                        {i === 0 ? r.before : r.after}
                    </div>
                ))}
            </div>
        </div>
    );
    return (
        <div ref={ref} data-change-pair className={cx('border-y border-slate-200 dark:border-slate-700', wide && 'grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]')}>
            {side(0, wide ? 'px-3 pt-1 pb-3 pe-5' : 'px-3 pt-1 pb-4')}
            <PairSeam wide={wide} flow={0} tallNames={false} />
            {side(1, wide ? 'px-3 pt-1 pb-3 ps-5' : 'px-3 pt-4 pb-3')}
        </div>
    );
}

/** A text's two versions, each with the words the other lacks marked. */
function markedTexts(before: string, after: string, className = ''): [ReactNode, ReactNode] {
    const [a, b] = markedPair(before, after);
    return [
        <div className={className}><MarkedText runs={a} mark="del" /></div>,
        <div className={className}><MarkedText runs={b} mark="ins" /></div>,
    ];
}

/** A topic's title as a pair's one row. */
function titleRow(before: string, after: string): PairRow {
    const [a, b] = markedTexts(before, after, 'font-medium');
    return { key: 'title', before: a, after: b };
}

type CourseValues = Record<string, string | number | null | undefined>;

/**
 * What a course change changes, as rows of a pair: the course's tile and name
 * when either changes (a new look is also said in words, since a colour two
 * shades from the old one is easy to miss), then each other changed field
 * under its name. Nothing that stays the same is drawn twice.
 */
function courseRows(t: TFunction, was: CourseValues, will: CourseValues, changed: Set<string>, num: (n: number) => string): PairRow[] {
    const rows: PairRow[] = [];
    const look = changed.has('icon') || changed.has('color');
    const words = (v: CourseValues) => {
        const colour = projectColourName(String(v.color ?? ''));
        const label = ICON_LABEL.get(String(v.icon ?? ''));
        return `${label ? t(label) : String(v.icon ?? '')}, ${colour ? t(colour) : String(v.color ?? '')}`;
    };
    const text = markedTexts;
    if (changed.has('name') || look) {
        const [nameA, nameB] = text(String(was.name ?? ''), String(will.name ?? ''), 'font-semibold');
        const [lookA, lookB] = look ? text(words(was), words(will), 'text-slate-600 dark:text-slate-300') : [null, null];
        const course = (v: CourseValues, name: ReactNode, lookWords: ReactNode) => (
            <div className="flex min-w-0 items-center gap-2.5">
                <CourseTile icon={String(v.icon ?? '')} color={String(v.color ?? '')} />
                <div className="min-w-0">{name}{lookWords}</div>
            </div>
        );
        rows.push({ key: 'course', before: course(was, nameA, lookA), after: course(will, nameB, lookB) });
    }
    if (changed.has('description')) {
        const a = String(was.description ?? '').trim();
        const b = String(will.description ?? '').trim();
        const none = <p className="italic text-slate-500 dark:text-slate-400">{t("No description")}</p>;
        const [da, db] = text(a, b);
        rows.push({ key: 'description', label: t(FIELD_LABEL.get('description')!), before: a ? da : none, after: b ? db : none });
    }
    if (changed.has('status')) {
        const say = (v: CourseValues) => t(STATUS_WORDS[String(v.status)] ?? String(v.status ?? ''));
        const [sa, sb] = text(say(was), say(will));
        rows.push({ key: 'status', label: t(FIELD_LABEL.get('status')!), before: sa, after: sb });
    }
    if (changed.has('new_per_day')) {
        const [pa, pb] = text(num(Number(was.new_per_day)), num(Number(will.new_per_day)));
        rows.push({ key: 'new_per_day', label: t(FIELD_LABEL.get('new_per_day')!), before: pa, after: pb });
    }
    return rows;
}

function ProjectChangePreview({ proposal, turnKey, index }: { proposal: ProjectEditProposal; turnKey: string; index: number }) {
    const { t } = useTranslation();
    const outcomeKey = `${turnKey}:project:${index}`;
    const change = useAppliedChange({
        kind: 'project', targetId: proposal.projectId, changes: proposal.changes as Record<string, string | number>,
        outcomeKey, source: sourceOf(turnKey, 'project', index),
    });
    const num = useNumberFormat();
    if (change.missing || !change.current) return null;
    const now = change.current;
    // The before side: what Apply replaced, once it has; until then, now.
    const was = (f: string) => (change.outcome?.state === 'applied' && f in change.outcome.before ? change.outcome.before[f] : now[f]);
    const willBe = (f: string) => (f in proposal.changes ? proposal.changes[f as ProjectField] : was(f));
    const look = 'icon' in proposal.changes || 'color' in proposal.changes;
    const fields = PROJECT_FIELDS.filter(f => f in proposal.changes && f !== 'icon' && f !== 'color');
    // A change that is only the course's status is named by what it does.
    const onlyStatus = fields.length === 1 && fields[0] === 'status' && !look;
    const nextStatus = String(willBe('status'));
    const onlyName = fields.length === 1 && fields[0] === 'name' && !look;
    const applyLabel = onlyStatus
        // Verbs with their object: "Archive" alone is already the NOUN in six
        // of the locales (the grid's section).
        ? (nextStatus === 'archived' ? t("Archive the course") : nextStatus === 'completed' ? t("Mark the course finished") : t("Restore the course"))
        : onlyName ? t("Rename the course") : t("Apply");
    // The course as it was named when the change was suggested; once applied,
    // the box is a record of a change made, not a suggestion.
    const courseName = String(change.outcome?.state === 'applied' ? was('name') : now.name);
    const rows = courseRows(
        t,
        Object.fromEntries(PROJECT_FIELDS.map(f => [f, was(f)])),
        Object.fromEntries(PROJECT_FIELDS.map(f => [f, willBe(f)])),
        new Set(Object.keys(proposal.changes)),
        num,
    );

    return (
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
            <div className="flex items-center gap-2 px-3 pt-2.5 text-sm text-slate-500 dark:text-slate-400">
                <Pencil className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">{change.outcome?.state === 'applied'
                    ? t("Changed “{{course}}”", { course: courseName })
                    : t("Suggested change for “{{course}}”", { course: courseName })}</span>
            </div>
            {/* What was asked for and refused, before the pair: read after
                it, the pair had already promised the missing icon. */}
            <div className="px-3 pt-2 space-y-2 empty:hidden">
                {proposal.refused.map(r => (
                    <p key={r.field} className="inline-flex items-start gap-1.5 text-sm text-amber-700 dark:text-amber-300">
                        <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                        {r.field === 'icon' ? t("“{{value}}” is not one of the app's icons, so the icon stays as it is.", { value: r.value })
                            : r.field === 'color' ? t("“{{value}}” is not a colour the app can paint, so the colour stays as it is.", { value: r.value })
                                : t("“{{value}}” is not a value the app accepts for this, so it stays as it is.", { value: r.value })}
                    </p>
                ))}
            </div>
            {/* Every field refused: the notes above say so, and an empty pair
                would promise a change. */}
            {rows.length > 0 && (
                <div className="mt-2">
                    <ChangePair applied={change.outcome?.state === 'applied'} rows={rows} />
                </div>
            )}
            <div className="px-3 pt-3 space-y-2 empty:hidden">
                {'status' in proposal.changes && nextStatus !== String(was('status')) && nextStatus !== 'active' && (
                    <p className="text-sm text-slate-600 dark:text-slate-300">
                        {nextStatus === 'archived'
                            ? t("An archived course leaves your lists and your reviews. Nothing in it is deleted, and it can be restored.")
                            : t("A finished course moves to Finished. Nothing in it is deleted.")}
                    </p>
                )}
                {change.note && <StaleNote text={change.note} />}
                {change.outcome?.state === 'undone' && !!change.outcome.kept?.length && (
                    <p className="text-sm text-slate-600 dark:text-slate-300">
                        {t("Kept what you changed since: {{fields}}. The rest is back as it was.", {
                            fields: change.outcome.kept.map(f => t(FIELD_LABEL.get(f) ?? f)).join(', '),
                        })}
                    </p>
                )}
            </div>
            <div className="pt-3 empty:hidden">
                <ApplyFoot
                    outcome={change.outcome} busy={change.busy} inPlace={change.inPlace}
                    canApply={Object.keys(proposal.changes).length > 0}
                    onApply={change.apply} onUndo={change.undo}
                    applyLabel={applyLabel} appliedLabel={t("Applied")}
                />
            </div>
        </div>
    );
}

/** Each proposed change to a course, as before → after with Apply. */
export function ProjectChangeProposals({ projects, turnKey }: { projects: ProjectEditProposal[]; turnKey: string }) {
    if (!projects.length) return null;
    return (
        <div className="space-y-2">
            {projects.map((p, i) => <ProjectChangePreview key={i} proposal={p} turnKey={turnKey} index={i} />)}
        </div>
    );
}

function TopicChangePreview({ proposal, label, turnKey, index }: { proposal: TopicEditProposal; label: TopicLabel; turnKey: string; index: number }) {
    const { t } = useTranslation();
    const change = useAppliedChange({
        kind: 'topic', targetId: proposal.nodeId, projectId: proposal.projectId, changes: { title: proposal.title },
        outcomeKey: `${turnKey}:topic:${index}`, source: sourceOf(turnKey, 'topic', index),
    });
    if (change.missing || !change.current) return null;
    const was = change.outcome?.state === 'applied' ? change.outcome.before.title : change.current.title;
    return (
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
            <div className="flex items-center gap-2 px-3 pt-2.5 text-sm text-slate-500 dark:text-slate-400">
                <Pencil className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">{t("Rename a topic in {{course}}", { course: label.projectName })}</span>
            </div>
            <div className="mt-2">
                <ChangePair applied={change.outcome?.state === 'applied'} rows={[titleRow(String(was ?? ''), proposal.title)]} />
            </div>
            <div className="px-3 pt-3 space-y-2 empty:hidden">
                {change.note && <StaleNote text={change.note} />}
                {change.outcome?.state === 'undone' && !!change.outcome.kept?.length && (
                    <p className="text-sm text-slate-600 dark:text-slate-300">{t("Kept: you renamed it again since.")}</p>
                )}
            </div>
            <div className="pt-3 empty:hidden">
                <ApplyFoot
                    outcome={change.outcome} busy={change.busy} inPlace={change.inPlace} canApply
                    onApply={change.apply} onUndo={change.undo}
                    applyLabel={t("Rename")} appliedLabel={t("Renamed")}
                />
            </div>
        </div>
    );
}

/** Each proposed topic title, as before → after with Rename. */
export function TopicChangeProposals({ topics, labels, turnKey }: { topics: TopicEditProposal[]; labels: Record<number, TopicLabel>; turnKey: string }) {
    const shown = topics.map((p, i) => ({ p, i, label: labels[p.nodeId] }))
        .filter(x => x.label && x.label.projectId === x.p.projectId);
    if (!shown.length) return null;
    return (
        <div className="space-y-2">
            {shown.map(x => <TopicChangePreview key={x.i} proposal={x.p} label={x.label!} turnKey={turnKey} index={x.i} />)}
        </div>
    );
}

// ---------------------------------------------------------------------------
// A course's outline: topics added, moved, re-described, removed or skipped
// ---------------------------------------------------------------------------

type OutlineOutcome = { state: 'applied' | 'undone'; editId: number; steps: OutlineStep[]; kept?: string[] };
const outlineOutcomes = new Map<string, OutlineOutcome>();

const HELD_STATUS: Record<string, string> = { in_progress: k("Started"), completed: k("Done"), skipped: k("Skipped") };

/** What a topic holds of the learner's, in words: "Started · 3 cards met · Your notes". */
function heldWords(t: TFunction, num: (n: number) => string, f: OutlineFacts | undefined): string | null {
    if (!f?.hasState) return null;
    const out: string[] = [];
    if (HELD_STATUS[f.status]) out.push(t(HELD_STATUS[f.status]));
    if (f.cardsSeen) out.push(t("{{count}} cards met", { count: f.cardsSeen }));
    if (f.answers) out.push(t("{{answers}} answers given", { count: f.answers, answers: num(f.answers) }));
    if (f.chats) out.push(t("{{chats}} chats", { count: f.chats, chats: num(f.chats) }));
    if (f.notes) out.push(t("Your notes"));
    // Study time or a file of the learner's, with nothing above to name.
    if (!out.length) out.push(t("Your study time or files"));
    return out.join(' · ');
}

const ADDED = 'text-emerald-700 dark:text-emerald-300';
const DELETED = 'text-red-700 dark:text-red-300';
const QUIET = 'text-slate-500 dark:text-slate-400';
const MUTED = 'text-sm text-slate-600 dark:text-slate-300';

const ROW_ICON = { section: FolderPlus, add: Plus, move: MoveRight, describe: Pencil, remove: Trash2, skip: SkipForward } as const;
/** What each row is, for a screen reader: sighted learners read it from the icon and the colour. */
const ROW_WORD = { section: k("New section"), add: k("New topic"), move: k("Moved"), describe: k("New description"), remove: k("Deleted"), skip: k("Skipped") } as const;

/** `fate` is the delete or skip of an existing section whose contents also change: it heads the group. */
type OutlineGroup = { key: string; place: OutlinePlace | null; head: OutlineStep | null; fate?: OutlineStep; becomes: boolean; items: OutlineItem[] };
type OutlineItem = { step: OutlineStep } | { group: OutlineGroup; at?: boolean };

const placeKey = (p: OutlinePlace | null | undefined) => (p == null ? 'root' : p.new ? `new:${p.title}` : `id:${p.id}`);

/**
 * The steps drawn by section: each section named once, its changes under it
 * in the order the block gives them, so no row has to say where it goes. A
 * new section sits inside the section it is made in; a section that is
 * deleted or skipped while its contents change sits where it is, struck.
 */
function outlineTree(steps: OutlineStep[]): OutlineGroup {
    const root: OutlineGroup = { key: 'root', place: null, head: null, becomes: false, items: [] };
    const groups = new Map<string, OutlineGroup>([['root', root]]);
    const groupOf = (p: OutlinePlace | null | undefined): OutlineGroup => {
        const key = placeKey(p);
        let g = groups.get(key);
        if (!g) {
            g = { key, place: p ?? null, head: null, becomes: false, items: [] };
            groups.set(key, g);
            root.items.push({ group: g });
        }
        return g;
    };
    for (const s of steps) {
        if (!s.ok) continue;
        if (s.op === 'section') {
            const place: OutlinePlace = { id: null, new: true, title: s.title ?? '' };
            const g: OutlineGroup = { key: placeKey(place), place, head: s, becomes: false, items: [] };
            groups.set(g.key, g);
            groupOf(s.parent).items.push({ group: g });
        } else {
            groupOf(s.parent).items.push({ step: s });
        }
        if (s.becomesSection) groupOf(s.becomesSection).becomes = true;
    }
    // A section deleted or skipped while a topic in it changes: one heading, not a
    // folder that reads as staying plus a struck row elsewhere.
    const moved = new Set<OutlineGroup>();
    for (const holder of groups.values()) {
        holder.items = holder.items.map((it): OutlineItem => {
            if (!('step' in it) || (it.step.op !== 'remove' && it.step.op !== 'skip') || it.step.node == null) return it;
            const g = groups.get(`id:${it.step.node}`);
            if (!g || g === holder) return it;
            g.fate = it.step;
            moved.add(g);
            return { group: g, at: true };
        });
    }
    // Its first place was at the top, where its first change put it.
    root.items = root.items.filter(x => !('group' in x) || !moved.has(x.group) || x.at);
    return root;
}

/** The ok steps in the order the tree draws them. */
function treeOrder(g: OutlineGroup): OutlineStep[] {
    const out: OutlineStep[] = [];
    if (g.head) out.push(g.head);
    if (g.fate) out.push(g.fate);
    for (const it of g.items) out.push(...('group' in it ? treeOrder(it.group) : [it.step]));
    return out;
}

function OutlineTreeItems({ items, applied, explained, nested }: { items: OutlineItem[]; applied: boolean; explained: Set<OutlineStep>; nested?: boolean }) {
    return (
        <ul className={cx('space-y-1', nested && 'ms-2 border-s border-slate-200 ps-4 dark:border-slate-700')}>
            {items.map((it, i) => ('group' in it
                ? <OutlineTreeGroup key={it.group.key} group={it.group} applied={applied} explained={explained} />
                : <OutlineTreeRow key={i} step={it.step} applied={applied} explained={explained} />))}
        </ul>
    );
}

/** A section: new ones green, the course's own ones quiet, the changes inside under it. */
function OutlineTreeGroup({ group, applied, explained }: { group: OutlineGroup; applied: boolean; explained: Set<OutlineStep> }) {
    const { t } = useTranslation();
    const made = !!group.head;
    const Icon = made ? FolderPlus : Folder;
    if (group.fate) {
        return (
            <OutlineTreeRow step={group.fate} applied={applied} explained={explained} group={group.place?.title ?? ''}>
                {group.items.length > 0 && <OutlineTreeItems items={group.items} applied={applied} explained={explained} nested />}
            </OutlineTreeRow>
        );
    }
    return (
        <li {...(made ? { 'data-outline-step': 'section', 'data-ok': 'yes' } : {})} data-outline-group={group.place?.title ?? ''}>
            <div className="flex items-start gap-2 py-1">
                <Icon className={cx('mt-0.5 h-4 w-4 shrink-0', made ? ADDED : QUIET)} aria-hidden="true" />
                <p dir="auto" className={cx('min-w-0 break-words text-sm font-medium', made ? ADDED : 'text-slate-700 dark:text-slate-200')}>
                    {made && <span className="sr-only">{t(ROW_WORD.section)}: </span>}
                    {group.place?.title}
                    {group.becomes && <span className={cx('font-normal', QUIET)}> · {t("becomes a section")}</span>}
                </p>
            </div>
            {group.items.length > 0 && <OutlineTreeItems items={group.items} applied={applied} explained={explained} nested />}
        </li>
    );
}

/** One topic's change: what happens to it, said by its colour and icon, with the detail under it. */
function OutlineTreeRow({ step: s, applied, explained, group, children }: { step: OutlineStep; applied: boolean; explained: Set<OutlineStep>; group?: string; children?: ReactNode }) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const Icon = ROW_ICON[s.op] ?? Pencil;
    const tone = s.op === 'add' ? ADDED : s.op === 'remove' ? DELETED : 'text-slate-800 dark:text-slate-100';
    const held = heldWords(t, num, s.facts);
    const where: string[] = [];
    if (s.op === 'move') {
        if (s.from !== undefined && placeKey(s.from) !== placeKey(s.parent)) {
            where.push(s.from ? t("from “{{from}}”", { from: s.from.title }) : t("from the top level"));
        }
        if (s.anchor) where.push(s.anchor.where === 'after' ? t("after “{{other}}”", { other: s.anchor.title }) : t("before “{{other}}”", { other: s.anchor.title }));
    }
    if (s.op === 'remove' && s.section) where.push(t("with everything in it"));
    // Asked to delete, kept: the one surprise on the card, so it is said on the row itself.
    if (s.op === 'skip') where.push(s.asked === 'remove' ? t("skipped instead of deleted") : t("skipped"));
    const topics = Array.isArray(s.topics) ? s.topics : [];
    // A skip of one topic names what it holds on its own line; a section's skip lists each topic.
    const alone = s.op === 'skip' && topics.length === 1 && topics[0].id === s.node;
    return (
        <li data-outline-step={s.op} data-ok="yes" {...(group !== undefined ? { 'data-outline-group': group } : {})} className="flex gap-2 py-1">
            <Icon className={cx('mt-0.5 h-4 w-4 shrink-0', s.op === 'add' ? ADDED : s.op === 'remove' ? DELETED : QUIET)} aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-1">
                <p dir="auto" className="break-words text-sm">
                    <span className="sr-only">{t(ROW_WORD[s.op])}: </span>
                    {s.op === 'remove'
                        ? <del className={cx('font-medium', tone)}>{s.title}</del>
                        : <span className={cx('font-medium', tone)}>{s.title}</span>}
                    {where.length > 0 && <span className={QUIET}> · {where.join(' · ')}</span>}
                </p>
                {s.op === 'add' && s.description && <p dir="auto" className={MUTED}>{s.description}</p>}
                {s.op === 'describe' && (() => {
                    const [was, will] = markedTexts(String(s.was ?? '').trim(), String(s.description ?? ''));
                    return (
                        <div className="grid gap-1.5">
                            <div dir="auto" className="min-w-0 break-words text-sm text-slate-800 dark:text-slate-100">
                                <p className="text-xs text-slate-500 dark:text-slate-400">{applied ? t("Before") : t("Now")}</p>
                                {String(s.was ?? '').trim() ? was : <p className="italic text-slate-500 dark:text-slate-400">{t("No description")}</p>}
                            </div>
                            <div dir="auto" className="min-w-0 break-words text-sm text-slate-800 dark:text-slate-100">
                                <p className="text-xs text-slate-500 dark:text-slate-400">{applied ? t("After") : t("After you apply")}</p>
                                {will}
                            </div>
                        </div>
                    );
                })()}
                {s.op === 'describe' && !!s.clears && (
                    <p className={MUTED}>{t("What you have read of its lesson stays; the rest is written again for the new description.")}</p>
                )}
                {s.op === 'skip' && explained.has(s) && (
                    <p className={MUTED}>{s.asked === 'remove'
                        ? t("It holds your progress, so it stays in the outline and is no longer offered to study.")
                        : t("It stays in the outline and is no longer offered to study.")}</p>
                )}
                {s.op === 'skip' && (alone
                    ? heldWords(t, num, topics[0].facts) && <p className={MUTED}>{heldWords(t, num, topics[0].facts)}</p>
                    : topics.length > 0 && (
                        <ul className="space-y-0.5">
                            {topics.map(x => {
                                const words = heldWords(t, num, x.facts);
                                return (
                                    <li key={x.id} dir="auto" className="text-sm text-slate-700 dark:text-slate-200">
                                        <span className="font-medium">{x.title}</span>
                                        {words && <span className="text-slate-500 dark:text-slate-400"> · {words}</span>}
                                    </li>
                                );
                            })}
                        </ul>
                    ))}
                {(s.op === 'move' || s.op === 'describe') && held && (
                    <p className={MUTED}>{t("Your progress in it stays: {{what}}", { what: held })}</p>
                )}
                {children}
            </div>
        </li>
    );
}

/** The skips that carry the one sentence saying what a skip does: the first of each kind. */
function firstSkips(steps: OutlineStep[]): Set<OutlineStep> {
    const out = new Set<OutlineStep>();
    const seen = new Set<string>();
    for (const s of steps) {
        if (!s.ok || s.op !== 'skip') continue;
        const kind = s.asked === 'remove' ? 'asked' : 'plain';
        if (!seen.has(kind)) { seen.add(kind); out.add(s); }
    }
    return out;
}

/** The steps that cannot be done, once, under one heading at the foot of the card. */
function OutlineRefused({ steps }: { steps: OutlineStep[] }) {
    const { t } = useTranslation();
    if (!steps.length) return null;
    return (
        <div data-outline-refused className="px-3 pt-3">
            <p className="flex items-center gap-1.5 text-sm font-medium text-amber-700 dark:text-amber-300">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                {t("Not done")}
            </p>
            <ul className="mt-1 space-y-1 ps-[1.375rem]">
                {steps.map((s, i) => {
                    // The kind of step for a screen reader; no icon, since a grey + here would read as "added".
                    return (
                        <li key={i} data-outline-step={s.op} data-ok="no">
                            <p dir="auto" className="min-w-0 break-words text-sm text-slate-700 dark:text-slate-200">
                                {ROW_WORD[s.op] && <span className="sr-only">{t(ROW_WORD[s.op])}: </span>}
                                {s.title && <span className="font-medium">{s.title}: </span>}
                                {t(s.reason ?? '', s.params ?? {})}
                            </p>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

function OutlinePreview({ proposal, turnKey, index }: { proposal: OutlineProposal; turnKey: string; index: number }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const loadProjects = useStore(s => s.loadProjects);
    const refreshNodes = useStore(s => s.refreshNodes);
    const courseName = useStore(s => s.projects.find(p => p.id === proposal.projectId)?.name);
    const outcomeKey = `${turnKey}:outline:${index}`;
    const source = sourceOf(turnKey, 'outline', index);
    const [plan, setPlan] = useState<OutlinePlan | null | 'missing'>(null);
    const [outcome, setOutcomeState] = useState<OutlineOutcome | undefined>(() => outlineOutcomes.get(outcomeKey));
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    const setOutcome = (o: OutlineOutcome) => { outlineOutcomes.set(outcomeKey, o); setOutcomeState(o); };
    const opsKey = JSON.stringify(proposal.ops);
    const liveRef = useRef(true);
    const readPlan = () => api.previewAssistantOutline({ projectId: proposal.projectId, ops: proposal.ops })
        .then(p => { if (liveRef.current) setPlan(p); })
        .catch(() => { if (liveRef.current) setPlan('missing'); });

    useEffect(() => {
        liveRef.current = true;
        // A preview drawn again after a reload: its Apply is on record, and the
        // record, not a new plan, is what it shows.
        const recorded = !outlineOutcomes.has(outcomeKey) && source
            ? api.getAssistantEdit(source).then(r => r.edit).catch(() => null)
            : Promise.resolve(null);
        void recorded.then(edit => {
            if (!liveRef.current) return;
            if (edit?.kind === 'outline') setOutcome({ state: edit.undone ? 'undone' : 'applied', editId: edit.id, steps: edit.after.steps ?? [] });
            const known = edit?.kind === 'outline' ? (edit.undone ? 'undone' : 'applied') : outlineOutcomes.get(outcomeKey)?.state;
            if (known !== 'applied') void readPlan();
        });
        return () => { liveRef.current = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [outcomeKey, source, opsKey]);

    const applied = outcome?.state === 'applied';
    const current = plan && plan !== 'missing' ? plan : null;
    // The course gone, or a plan that cannot be read: nothing to offer, unless
    // an Apply or Undo is on record (its steps and what Undo kept still show).
    if (!outcome && !current) return null;
    const steps = applied || !current ? outcome!.steps : current.steps;
    const course = courseName ?? current?.course ?? '';

    // The course's hub too, when it is the one open: a skip, a move or a delete
    // changes its "Next up" and its progress.
    const reload = () => {
        void loadProjects({ silent: true });
        void refreshNodes();
        const s = useStore.getState();
        if (s.currentProjectId === proposal.projectId && s.dashboardData) void s.loadDashboard(proposal.projectId);
    };
    const apply = async () => {
        if (!current) return;
        setBusy(true);
        setNote(null);
        try {
            const r = await api.applyAssistantOutline({ projectId: proposal.projectId, ops: proposal.ops, stamp: current.stamp, source });
            setOutcome({ state: 'applied', editId: r.id, steps: r.steps });
            setNote(null);
            reload();
        } catch (e) {
            const err = e as { status?: number; data?: { preview?: OutlinePlan } };
            if (err.status === 409 && err.data?.preview) {
                // The course moved since the preview was drawn: show what Apply
                // would do now, and let the learner decide again.
                setPlan(err.data.preview);
                setNote(t("Nothing was applied: the course changed after the assistant wrote this. The list now shows what Apply will do; check it, then press Apply again."));
            } else {
                addToast('error', t("Could not apply the change"), e instanceof Error ? e.message : String(e));
            }
        } finally { setBusy(false); }
    };
    const undo = async () => {
        if (!outcome) return;
        setBusy(true);
        setNote(null);
        try {
            const r = await api.undoAssistantEdit(outcome.editId);
            setOutcome({ ...outcome, state: 'undone', kept: r.gone ? undefined : r.kept });
            reload();
            // Apply again needs a plan of the course as it is after the Undo.
            await readPlan();
        } catch (e) {
            addToast('error', t("Could not undo the change"), e instanceof Error ? e.message : String(e));
        } finally { setBusy(false); }
    };

    return (
        <div data-outline-preview className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
            <div className="flex items-start gap-2 px-3 pt-2.5 text-sm text-slate-500 dark:text-slate-400">
                <ListTree className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                {/* The course's name in full: on a phone it is most of the line. */}
                <span dir="auto" className="min-w-0 break-words">{applied
                    ? t("Changed the outline of “{{course}}”", { course })
                    : t("Suggested changes to the outline of “{{course}}”", { course })}</span>
            </div>
            {steps.some(s => s.ok) && (
                <div className="mt-2 border-y border-slate-200 px-3 py-2 dark:border-slate-700">
                    {(() => {
                        const tree = outlineTree(steps);
                        return <OutlineTreeItems items={tree.items} applied={applied} explained={firstSkips(treeOrder(tree))} />;
                    })()}
                    {steps.some(s => s.ok && s.op === 'remove') && (
                        <p className={cx('mt-2', MUTED)}>{t("Deleted parts can be brought back from Recently deleted in Settings.")}</p>
                    )}
                </div>
            )}
            <OutlineRefused steps={steps.filter(s => !s.ok)} />
            <div className="px-3 pt-3 space-y-2 empty:hidden">
                {note && <StaleNote text={note} />}
                {/* With no plan to apply again the foot is empty: say it here. */}
                {outcome?.state === 'undone' && !current && outcome.kept?.length === 0 && (
                    <p className="text-sm text-slate-500 dark:text-slate-400">{t("Undone: it is back as it was.")}</p>
                )}
                {outcome?.state === 'undone' && !!outcome.kept?.length && (
                    <p className="text-sm text-slate-600 dark:text-slate-300">
                        {t("Kept as they are now: {{titles}}. The rest is back as it was.", { titles: listFormat(outcome.kept) })}
                    </p>
                )}
            </div>
            <div className="pt-3 empty:hidden">
                <ApplyFoot
                    // A refused Apply after an Undo: its note says what happened, not "Undone".
                    outcome={outcome && !(note && outcome.state === 'undone') ? { state: outcome.state, editId: outcome.editId, before: {}, kept: outcome.kept } : undefined}
                    busy={busy} inPlace={false} canApply={applied || !!current?.steps.some(s => s.ok)}
                    onApply={apply} onUndo={undo}
                    applyLabel={t("Apply")} appliedLabel={t("Applied")}
                />
            </div>
        </div>
    );
}

/** Each proposed change to a course's outline: every step judged, applied as one on the press, with Undo. */
export function OutlineProposals({ outlines, turnKey }: { outlines: OutlineProposal[]; turnKey: string }) {
    if (!outlines.length) return null;
    return (
        <div className="space-y-2">
            {outlines.map((o, i) => <OutlinePreview key={i} proposal={o} turnKey={turnKey} index={i} />)}
        </div>
    );
}

type LinkOutcome = { state: 'saved' | 'existed' | 'undone'; editId?: number; title?: string };
const linkOutcomes = new Map<string, LinkOutcome>();
const linkOpened = new Map<string, AssistantCheck>();

function LinkPreview({ link, label, turnKey, index, check: previewed }: { link: LinkProposal; label: TopicLabel; turnKey: string; index: number; check: AssistantCheck | undefined }) {
    const { t } = useTranslation();
    const key = `${turnKey}:link:${index}`;
    // What Save found when it opened the page outranks the preview's "not
    // opened yet", across remounts too: a page that turned out missing says
    // so and loses its button, and one saved unchecked says it was not checked.
    const [opened, setOpenedState] = useState<AssistantCheck | undefined>(() => linkOpened.get(key));
    const setOpened = (c: AssistantCheck) => { linkOpened.set(key, c); setOpenedState(c); };
    const check = opened ?? previewed;
    const addToast = useStore(s => s.addToast);
    const source = sourceOf(turnKey, 'link', index);
    const [outcome, setOutcomeState] = useState<LinkOutcome | undefined>(() => linkOutcomes.get(key));
    const [busy, setBusy] = useState(false);
    const setOutcome = (o: LinkOutcome) => { linkOutcomes.set(key, o); setOutcomeState(o); };
    useEffect(() => {
        if (linkOutcomes.has(key) || !source) return;
        let live = true;
        api.getAssistantEdit(source)
            .then(({ edit }) => { if (live && edit && edit.kind !== 'outline') setOutcome({ state: edit.undone ? 'undone' : 'saved', editId: edit.id, title: String(edit.after.title ?? '') }); })
            .catch(() => { });
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, source]);

    // The page's own title once it was opened; the model's name for it until then.
    const title = outcome?.title || check?.detail?.title || link.title || link.url;
    const save = async () => {
        setBusy(true);
        try {
            const r = await api.saveAssistantLink({ projectId: link.projectId, nodeId: link.nodeId, url: link.url, title: link.title, source });
            if (r.check) setOpened(r.check);
            setOutcome(r.existed ? { state: 'existed' } : { state: 'saved', editId: r.id, title: r.title });
        } catch (e) {
            const found = (e as { data?: { check?: AssistantCheck } })?.data?.check;
            if (found) setOpened(found);
            addToast('error', t("Could not save the link"), e instanceof Error ? e.message : String(e));
        } finally { setBusy(false); }
    };
    const undo = async () => {
        if (!outcome?.editId) return;
        setBusy(true);
        try {
            await api.undoAssistantEdit(outcome.editId);
            setOutcome({ ...outcome, state: 'undone' });
        } catch (e) {
            addToast('error', t("Could not remove the link"), e instanceof Error ? e.message : String(e));
        } finally { setBusy(false); }
    };
    const refused = check?.verdict === 'disputed';

    return (
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
            <div className="flex items-center gap-2 px-3 pt-2.5 text-sm text-slate-500 dark:text-slate-400">
                <Link2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">{t("A page for {{topic}}", { topic: label.title })}<span> · {label.projectName}</span></span>
            </div>
            <div className="px-3 py-2 space-y-1">
                <p className="text-sm leading-6 font-medium text-slate-800 dark:text-slate-100 break-words">{title}</p>
                {/* A page that is not there is not a place to send anyone:
                    its address stays as text. */}
                <p className="text-sm">
                    {refused ? (
                        <span className="block truncate text-slate-500 dark:text-slate-400">{link.url.replace(/^https?:\/\//, '')}</span>
                    ) : (
                        <a
                            href={link.url} target="_blank" rel="noopener noreferrer"
                            className="inline-flex max-w-full items-center gap-1 text-accent-fg hover:underline"
                        >
                            <span className="min-w-0 truncate">{link.url.replace(/^https?:\/\//, '')}</span>
                            <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        </a>
                    )}
                </p>
                {outcome?.state === 'saved' && opened && opened.verdict !== 'ok' && (
                    <div className="pt-1"><CheckLine check={opened} what="link" /></div>
                )}
            </div>
            <div className={`flex ${outcome ? 'flex-wrap' : 'flex-wrap-reverse'} items-center gap-2 px-3 pb-3 empty:hidden`}>
                {outcome?.state === 'saved' ? (
                    <>
                        <span className="inline-flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                            <Check className="w-4 h-4 text-accent-fg" aria-hidden="true" />{t("Saved on the topic")}
                        </span>
                        <Button size="sm" variant="quiet" icon={<RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />} busy={busy} onClick={undo}>{t("Undo")}</Button>
                    </>
                ) : outcome?.state === 'existed' ? (
                    <span className="inline-flex items-center gap-1.5 text-sm text-slate-500 dark:text-slate-400">
                        <Check className="w-4 h-4" aria-hidden="true" />{t("Already saved on this topic")}
                    </span>
                ) : refused ? (!outcome && <CheckLine check={check} what="link" />) : (
                    <>
                        <Button size="sm" variant="neutral" icon={<Link2 className="w-3.5 h-3.5" aria-hidden="true" />} busy={busy} disabled={check === undefined} onClick={save}>{t("Save link")}</Button>
                        {/* Beside the button it unlocks, like a card's check. The
                            page is opened by the Save press, so that is when the
                            line says "Opening the page…"; the preview's own
                            look-up opens nothing and shows nothing while it runs. */}
                        {!outcome && <CheckLine check={busy ? undefined : (check ?? null)} what="link" />}
                        {outcome?.state === 'undone' && <span className="text-sm text-slate-500 dark:text-slate-400">{t("Removed")}</span>}
                    </>
                )}
            </div>
        </div>
    );
}

// `kept`: Undo found the document renamed or moved since, so it stayed — and
// the place is where it is NOW.
type SaveOutcome = { state: 'saved' | 'existed' | 'undone' | 'kept'; editId?: number; projectId?: number; nodeId?: number | null };
const saveOutcomes = new Map<string, SaveOutcome>();

/** The heading of a prepared save — where it goes — or null when the place does not exist. */
function saveHeading(t: (k: string, o?: Record<string, unknown>) => string, to: SaveProposal['to'], labels: Record<number, TopicLabel>, projects: { id: number; name: string }[]): string | null {
    if (to.kind === 'topic') {
        const l = labels[to.nodeId];
        return l && l.projectId === to.projectId ? t("Save to {{place}}", { place: `${l.title} · ${l.projectName}` }) : null;
    }
    const name = projects.find(p => p.id === to.projectId)?.name;
    return name ? t("Save to {{place}}", { place: name }) : null;
}

function SavePreview({ save, attachment, heading, turnKey, index, conversationId, onOpen }: {
    save: SaveProposal; attachment: ChatAttachment; heading: string; turnKey: string; index: number;
    conversationId: number | null; onOpen: (projectId: number, nodeId: number | null) => void;
}) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const key = `${turnKey}:save:${index}`;
    const source = sourceOf(turnKey, 'save', index);
    const [outcome, setOutcomeState] = useState<SaveOutcome | undefined>(() => saveOutcomes.get(key));
    const [busy, setBusy] = useState(false);
    const [whole, setWhole] = useState(false);
    // The words go into the library as they are, so all of them can be read
    // first: cut to four lines, with "Show all" whenever the cut hid something.
    const descRef = useRef<HTMLParagraphElement>(null);
    const [cut, setCut] = useState(false);
    useLayoutEffect(() => {
        const el = descRef.current;
        if (el && !whole) setCut(el.scrollHeight > el.clientHeight + 1);
    }, [save.description, whole]);
    const setOutcome = (o: SaveOutcome) => { saveOutcomes.set(key, o); setOutcomeState(o); };
    useEffect(() => {
        if (saveOutcomes.has(key) || !source) return;
        let live = true;
        api.getAssistantEdit(source)
            .then(({ edit }) => {
                if (!live || !edit || edit.kind === 'outline') return;
                setOutcome(edit.undone && edit.kept?.length && edit.current
                    ? { state: 'kept', editId: edit.id, projectId: edit.current.projectId, nodeId: edit.current.nodeId }
                    : { state: edit.undone ? 'undone' : 'saved', editId: edit.id, projectId: Number(edit.after.projectId), nodeId: edit.after.nodeId == null ? null : Number(edit.after.nodeId) });
            })
            .catch(() => { });
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, source]);

    // A picture is saved with words, or a later search has nothing to find it by.
    const needsWords = attachment.kind === 'image' && !save.description.trim();
    const title = save.title || attachment.name;
    const doSave = async () => {
        setBusy(true);
        try {
            const r = await api.saveAssistantAttachment(attachment.id, {
                projectId: save.to.projectId,
                nodeId: save.to.kind === 'topic' ? save.to.nodeId : null,
                title: save.title, description: save.description, conversationId, source,
            });
            setOutcome(r.existed
                ? { state: 'existed', projectId: r.projectId, nodeId: r.nodeId ?? null }
                : { state: 'saved', editId: r.id, projectId: r.projectId, nodeId: r.nodeId ?? null });
        } catch (e) {
            addToast('error', ...fileNotice(t("Could not save the file"), e));
        } finally { setBusy(false); }
    };
    const undo = async () => {
        if (!outcome?.editId) return;
        setBusy(true);
        try {
            const r = await api.undoAssistantEdit(outcome.editId);
            const now = r.current;
            setOutcome(r.kept?.includes('attachment')
                ? { ...outcome, state: 'kept', projectId: now?.projectId == null ? outcome.projectId : Number(now.projectId), nodeId: now?.nodeId == null ? null : Number(now.nodeId) }
                : { ...outcome, state: 'undone' });
        } catch (e) {
            addToast('error', t("Could not remove the file"), e instanceof Error ? e.message : String(e));
        } finally { setBusy(false); }
    };

    return (
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
            <div className="flex items-center gap-2 px-3 pt-2.5 text-sm text-slate-500 dark:text-slate-400">
                <BookmarkPlus className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">{heading}</span>
            </div>
            <div className="flex gap-3 px-3 py-2">
                {attachment.kind === 'image' ? (
                    <img src={api.attachmentFileUrl(attachment.id)} alt="" className="w-16 h-16 shrink-0 rounded-lg object-cover border border-slate-200 dark:border-slate-600" />
                ) : (
                    <span className="flex items-center justify-center w-16 h-16 shrink-0 rounded-lg bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-200">
                        <FileGlyph fileType={attachment.fileType} name={attachment.name} className="w-6 h-6" />
                    </span>
                )}
                <div className="min-w-0 space-y-1">
                    <p className="text-sm leading-6 font-medium text-slate-800 dark:text-slate-100 break-words">{title}</p>
                    {save.description && (
                        <>
                            <p ref={descRef} className={cx('text-sm leading-6 text-slate-700 dark:text-slate-200 whitespace-pre-line break-words', !whole && 'line-clamp-3')}>{save.description}</p>
                            {(cut || whole) && (
                                <Button size="sm" variant="quiet" onClick={() => setWhole(w => !w)}>{whole ? t("Show less") : t("Show all")}</Button>
                            )}
                        </>
                    )}
                    {needsWords && <p className="text-sm text-amber-700 dark:text-amber-300">{t("A picture is saved with words saying what it shows, and none came with this one. Ask the assistant to describe it.")}</p>}
                </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
                {outcome?.state === 'saved' ? (
                    <>
                        <span className="inline-flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                            <Check className="w-4 h-4 text-accent-fg" aria-hidden="true" />{t("Saved to the library")}
                        </span>
                        {outcome.projectId != null && <Button size="sm" variant="quiet" icon={<ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />} onClick={() => onOpen(outcome.projectId!, outcome.nodeId ?? null)}>{t("Open")}</Button>}
                        <Button size="sm" variant="quiet" icon={<RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />} busy={busy} onClick={undo}>{t("Undo")}</Button>
                    </>
                ) : outcome?.state === 'existed' ? (
                    <>
                        <span className="inline-flex items-center gap-1.5 text-sm text-slate-500 dark:text-slate-400">
                            <Check className="w-4 h-4" aria-hidden="true" />{t("Already saved there")}
                        </span>
                        {outcome.projectId != null && <Button size="sm" variant="quiet" icon={<ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />} onClick={() => onOpen(outcome.projectId!, outcome.nodeId ?? null)}>{t("Open")}</Button>}
                    </>
                ) : outcome?.state === 'kept' ? (
                    <>
                        <span className="inline-flex items-start gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                            <Check className="w-4 h-4 mt-0.5 shrink-0 text-accent-fg" aria-hidden="true" />
                            {t("Kept: you renamed or moved it since it was saved, so it stays in the library. To delete it, open it there.")}
                        </span>
                        {outcome.projectId != null && <Button size="sm" variant="quiet" icon={<ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />} onClick={() => onOpen(outcome.projectId!, outcome.nodeId ?? null)}>{t("Open")}</Button>}
                    </>
                ) : (
                    <>
                        <Button size="sm" variant="neutral" icon={<BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />} busy={busy} disabled={needsWords} onClick={doSave}>{t("Save")}</Button>
                        {!outcome && <span className="text-sm text-slate-500 dark:text-slate-400">{t("Nothing is saved until you press Save.")}</span>}
                        {outcome?.state === 'undone' && <span className="text-sm text-slate-500 dark:text-slate-400">{t("Removed")}</span>}
                    </>
                )}
            </div>
        </div>
    );
}

/**
 * Files from this conversation the assistant prepared to keep in the library,
 * each with the words it wrote for it — saved only on the press. A file that is
 * not this conversation's, or a place that does not exist, draws nothing.
 */
export function SaveProposals({ saves, attachments, labels, turnKey, conversationId, onOpen }: {
    saves: SaveProposal[];
    attachments: Map<number, ChatAttachment>;
    labels: Record<number, TopicLabel>;
    turnKey: string;
    conversationId: number | null;
    onOpen: (projectId: number, nodeId: number | null) => void;
}) {
    const { t } = useTranslation();
    const projects = useStore(s => s.projects);
    const shown = saves.map((s, i) => ({ s, i, att: attachments.get(s.attachmentId), heading: saveHeading(t, s.to, labels, projects) }))
        .filter((x): x is { s: SaveProposal; i: number; att: ChatAttachment; heading: string } => !!x.att && !!x.heading);
    if (!shown.length) return null;
    return (
        <div className="space-y-2">
            {shown.map(x => (
                <SavePreview key={x.i} save={x.s} attachment={x.att} heading={x.heading} turnKey={turnKey} index={x.i} conversationId={conversationId} onOpen={onOpen} />
            ))}
        </div>
    );
}

type RememberCheck = Awaited<ReturnType<typeof api.checkRememberLine>>;
/**
 * The check and the press, per offered sentence, for the life of the page (like
 * `outcomes`). "Already in About you" is not kept: Settings may take the line
 * out, so a card drawn again asks again.
 */
const rememberChecks = new Map<string, RememberCheck>();
const keepCheck = (key: string, c: RememberCheck) => {
    if (c.why === 'off') rememberChecks.delete(key); // offered again once they are on
    else if (!c.existed) rememberChecks.set(key, c);
};
/** `gone`: Undo found the line already taken out; Add is offered again, with no "Removed". */
const rememberOutcomes = new Map<string, 'added' | 'undone' | 'gone'>();
/** The edit each card's Add wrote: its Undo takes back that line, never another card's. */
const rememberEdits = new Map<string, number>();

/**
 * A sentence the learner wrote about themselves, offered as a line of About
 * you. The server decides whether it may be offered at all: words the learner
 * typed in this conversation, none of the kinds About you never holds. Until
 * it says yes, nothing is drawn, and a refusal or a failed check draws nothing
 * either: a sentence that was not theirs is never put in front of them.
 */
export function RememberProposals({ remembers, turnKey, conversationId, onEdit }: {
    remembers: string[];
    turnKey: string;
    conversationId: number | null;
    /** Open About you in Settings. */
    onEdit: () => void;
}) {
    if (!remembers.length || conversationId == null) return null;
    return (
        <div className="space-y-2">
            {remembers.map((sentence, i) => (
                <RememberPreview key={i} sentence={sentence} turnKey={turnKey} index={i} conversationId={conversationId} onEdit={onEdit} />
            ))}
        </div>
    );
}

function RememberPreview({ sentence, turnKey, index, conversationId, onEdit }: {
    sentence: string; turnKey: string; index: number; conversationId: number; onEdit: () => void;
}) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const key = `${conversationId}:${turnKey}:remember:${index}:${sentence}`;
    const [check, setCheckState] = useState<RememberCheck | undefined>(() => rememberChecks.get(key));
    const setCheck = (c: RememberCheck) => { keepCheck(key, c); setCheckState(c); };
    const [outcome, setOutcomeState] = useState(() => rememberOutcomes.get(key));
    const setOutcome = (o: 'added' | 'undone' | 'gone') => { rememberOutcomes.set(key, o); setOutcomeState(o); };
    const [busy, setBusy] = useState(false);
    // A save of About you elsewhere (Settings beside a docked drawer) may have
    // taken the line out: an "Already in About you" card asks again.
    const saves = useAboutYou(s => s.saves);
    const offers = useAboutYou(s => s.offers);
    useEffect(() => {
        if (rememberChecks.has(key)) return;
        let live = true;
        api.checkRememberLine({ conversationId, sentence })
            .then(r => { keepCheck(key, r); if (live) setCheckState(r); })
            .catch(() => { /* no verdict, no offer */ });
        return () => { live = false; };
    }, [key, conversationId, sentence, saves, offers]);
    // Turned off in Settings meanwhile: no card but one whose line was added, for its Undo.
    if (check?.verdict !== 'ok' || (offers === false && outcome !== 'added')) return null;

    const add = async () => {
        setBusy(true);
        try {
            const r = await api.addRememberLine({ conversationId, sentence });
            if (r.existed) setCheck({ verdict: 'ok', existed: true });
            else {
                if (r.edit != null) rememberEdits.set(key, r.edit);
                setOutcome('added');
            }
            refreshAboutYou();
        } catch (e) {
            // Refused on the second look (a sentence checked before the
            // rules changed): it goes, with the reason in the toast. A check
            // that could not run this time ('unchecked') keeps the card: the
            // next press may get a verdict.
            const why = (e as { status?: number; data?: { why?: string } })?.status === 409 ? (e as { data?: { why?: string } }).data?.why : undefined;
            if (why && why !== 'unchecked') setCheck({ verdict: 'refused', why });
            addToast('error', t("Could not add it to About you"), e instanceof Error ? e.message : String(e));
        } finally { setBusy(false); }
    };
    const undo = async () => {
        setBusy(true);
        try {
            const edit = rememberEdits.get(key);
            const r = edit == null ? { gone: true } : await api.undoRememberLine(edit);
            // Already taken out (in Settings, meanwhile): nothing was removed
            // now, so the card says so instead of "Removed".
            if (r.gone) addToast('info', t("That line was no longer in About you"));
            setOutcome(r.gone ? 'gone' : 'undone');
            refreshAboutYou();
        } catch (e) {
            addToast('error', t("Could not take it out of About you"), e instanceof Error ? e.message : String(e));
        } finally { setBusy(false); }
    };
    const editButton = (
        <Button size="sm" variant="quiet" icon={<Pencil className="w-3.5 h-3.5" aria-hidden="true" />} onClick={onEdit}>{t("Edit")}</Button>
    );

    return (
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
            <div className="flex items-center gap-2 px-3 pt-2.5 text-sm text-slate-500 dark:text-slate-400">
                <UserRound className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0">{t("Remember this?")}</span>
            </div>
            <p className="px-3 py-2 text-sm leading-6 font-medium text-slate-800 dark:text-slate-100 break-words">{sentence}</p>
            <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
                {check.existed && outcome !== 'added' ? (
                    <>
                        <span className="inline-flex items-center gap-1.5 text-sm text-slate-500 dark:text-slate-400">
                            <Check className="w-4 h-4" aria-hidden="true" />{t("Already in About you")}
                        </span>
                        {editButton}
                    </>
                ) : outcome === 'added' ? (
                    <>
                        <span className="inline-flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                            <Check className="w-4 h-4 text-accent-fg" aria-hidden="true" />{t("Added to About you")}
                        </span>
                        <Button size="sm" variant="quiet" icon={<RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />} busy={busy} onClick={undo}>{t("Undo")}</Button>
                        {editButton}
                    </>
                ) : (
                    <>
                        <Button size="sm" variant="neutral" icon={<Plus className="w-3.5 h-3.5" aria-hidden="true" />} busy={busy} onClick={add}>{t("Add to About you")}</Button>
                        {outcome === 'undone' && <span className="text-sm text-slate-500 dark:text-slate-400">{t("Removed")}</span>}
                    </>
                )}
            </div>
        </div>
    );
}

/** Each page the assistant found worth keeping on a topic — opened when Save is pressed. */
export function LinkProposals({ links, labels, turnKey }: { links: LinkProposal[]; labels: Record<number, TopicLabel>; turnKey: string }) {
    const shown = links.map((l, i) => ({ l, i, label: labels[l.nodeId] }))
        .filter(x => x.label && x.label.projectId === x.l.projectId);
    const checks = useChecks(shown.map(x => `${turnKey}:link:${x.l.url}`),
        () => api.checkAssistantProposals({ links: shown.map(x => x.l.url) }).then(r => r.links),
        shown.length > 0);
    if (!shown.length) return null;
    return (
        <div className="space-y-2">
            {shown.map((x, k) => (
                <LinkPreview key={x.i} link={x.l} label={x.label!} turnKey={turnKey} index={x.i}
                    check={checks[k]} />
            ))}
        </div>
    );
}

/** A language's name in the interface's language, asked of `Intl` (the catalog's English name where it has none). */
function displayLanguage(code: string, fallback: string) {
    try {
        const name = new Intl.DisplayNames([uiLocale()], { type: 'language' }).of(code);
        if (name && name !== code) return name;
    } catch { /* an unknown code: the catalog's name */ }
    return fallback;
}

/**
 * A new course the assistant drafted. Nothing is written from here: the button
 * opens the New course dialog filled in, where the learner can change any of
 * it, add their files, and press Create.
 */
export function CourseDraftProposals({ courses, onOpen }: { courses: CourseDraftProposal[]; onOpen: () => void }) {
    const { t } = useTranslation();
    const languages = useLanguages(courses.some(c => !!c.language));
    if (!courses.length) return null;
    const languageOf = (raw: string | null) => {
        if (!raw) return null;
        const v = raw.trim().toLowerCase();
        return languages.find(l => l.code.toLowerCase() === v || l.name.toLowerCase() === v) ?? null;
    };
    return (
        <div className="space-y-2">
            {courses.map((c, i) => {
                const lang = languageOf(c.language);
                const open = () => {
                    useCreationRuns.setState({
                        draft: { name: c.name, description: c.goal, color: c.color ?? '', icon: c.icon ?? '', language: lang?.code ?? '', documents: [] },
                    });
                    onOpen();
                };
                return (
                    <div key={i} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
                        <div className="flex items-center gap-2 px-3 pt-2.5 text-sm text-slate-500 dark:text-slate-400">
                            <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
                            {t("A new course")}
                        </div>
                        <div className="px-3 py-2 space-y-2">
                            <div className="flex items-center gap-2.5">
                                <CourseTile icon={c.icon} color={c.color} />
                                <p className="min-w-0 text-sm font-medium text-slate-800 dark:text-slate-100 break-words">{c.name || t("Untitled course")}</p>
                            </div>
                            {c.goal && <p className="text-sm leading-6 text-slate-700 dark:text-slate-200 whitespace-pre-line break-words">{c.goal}</p>}
                            {lang && <p className="text-sm text-slate-500 dark:text-slate-400">{t("Lessons written in {{language}}", { language: displayLanguage(lang.code, lang.name) })}</p>}
                            {/* The dialog's own button, named as it is labelled there. */}
                            <p className="text-sm text-slate-500 dark:text-slate-400">{t("Nothing is created until you press “{{create}}” in the dialog, which then writes the course.", { create: t("Create with AI") })}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
                            <Button size="sm" variant="neutral" icon={<Plus className="w-3.5 h-3.5" aria-hidden="true" />} onClick={open}>{t("Open in New course")}</Button>
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

/**
 * A short course from one source in this chat (server/shortCourses.js): a
 * file attached here or a link the learner gave. Create reads the source and
 * makes the course at once (POST /api/short-courses), keeping the name and the
 * topics shown here; it appears among the Projects page's short courses with
 * its topics being written. Nothing is asked in between, because there is
 * nothing left to fill in. `once`: this card is drawn again on every re-read
 * of the conversation, and a second press finds the course the first made.
 */
export function ShortCourseProposals({ shorts, attachments, turnKey, onOpen }: {
    shorts: ShortCourseProposal[];
    attachments: Map<number, ChatAttachment>;
    turnKey: string;
    onOpen: () => void;
}) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const projects = useStore(s => s.projects);
    const loadProjects = useStore(s => s.loadProjects);
    const [, redraw] = useState(0);
    const [busy, setBusy] = useState<string | null>(null);
    if (!shorts.length) return null;

    const create = async (s: ShortCourseProposal, source: { attachmentId: number } | { url: string }, key: string) => {
        setBusy(key);
        try {
            const r = await api.createShortCourse({
                ...source, name: s.name, topics: s.topics, icon: s.icon, color: freeColour(projects), via: 'assistant', once: true,
            });
            outcomes.set(key, { state: r.existed ? 'existed' : 'saved', projectId: r.projectId });
            redraw(n => n + 1);
            // The refresh marks the course seen even if this card is gone by
            // then (Open closed the drawer), so a later delete is noticed; a
            // failed refresh leaves the old list, which marks nothing.
            void loadProjects({ silent: true }).then(() => { liveOutcome(outcomes.get(key), useStore.getState().projects); });
        } catch (e) {
            const err = e as { data?: { reason?: string } } & Error;
            const reason = err.data?.reason;
            addToast('error', t("Could not create the short course"),
                reason === 'no_ai' ? t("Writing it needs an AI connection.")
                    : reason === 'too_big' ? t("It is too long for one short course. Add it with New course on Courses: it becomes a course in phases.")
                    : reason === 'too_small' ? t("Too little for a course.")
                    : reason ? readReason({ ...err.data, reason }, t)
                        : err.message);
        } finally {
            setBusy(null);
        }
    };

    return (
        <div className="space-y-2">
            {shorts.map((s, i) => {
                const key = `${turnKey}:short:${i}`;
                const fileId = Number(s.from.match(/^\s*(?:file|attachment)?\s*#?(\d+)\s*$/i)?.[1] ?? NaN);
                const att = Number.isFinite(fileId) ? attachments.get(fileId) : undefined;
                // The whole address the app will open, not just its site: a
                // link with words of this conversation in its query is seen.
                // A link typed without https is still a link (the server adds it too).
                const link = att ? null : linkOf(s.from);
                const address = link ? shownAddress(link) : null;
                const fromLine = att
                    ? (att.pages ? t("From {{name}} · {{count}} pages", { name: att.name, count: att.pages }) : t("From {{name}}", { name: att.name }))
                    : t("From {{name}}", { name: address || s.from });
                // Only a file of this conversation or a web address: anything
                // else in `from` is not a source the app could read.
                const source = att ? { attachmentId: att.id } : link && address ? { url: link } : null;
                // Pressed here, its course not deleted since.
                const made = liveOutcome(outcomes.get(key), projects);
                // Pressed here, or made earlier (the conversation read again):
                // then the card says so rather than offering Create twice.
                const earlier = made ? undefined : (source ? shortCourseMade(projects, s, att ? { id: att.id, name: att.name } : null) : undefined);
                const state = made?.state === 'saved' ? 'saved' : (made?.state === 'existed' || earlier) ? 'existed' : null;
                // The colour Create will give it (the next one free), then the one it got.
                const colour = earlier?.color ?? (made ? projects.find(p => p.id === made.projectId)?.color : freeColour(projects));
                return (
                    <div key={key} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
                        <div className="flex items-center gap-2 px-3 pt-2.5 text-sm text-slate-500 dark:text-slate-400">
                            <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
                            {t("A short course")}
                        </div>
                        <div className="px-3 py-2 space-y-2">
                            <div className="flex items-center gap-2.5">
                                <CourseTile icon={s.icon} color={colour} />
                                <div className="min-w-0">
                                    <p className="text-sm font-medium text-slate-800 dark:text-slate-100 break-words">{s.name}</p>
                                    <p className={cx('flex gap-1.5 text-sm text-slate-500 dark:text-slate-400 min-w-0', att ? 'items-center' : 'items-start')}>
                                        {att ? <FileGlyph fileType={att.fileType} name={att.name} className="w-3.5 h-3.5 shrink-0" /> : <Link2 className="w-3.5 h-3.5 shrink-0 mt-[0.1875rem]" aria-hidden="true" />}
                                        <span className={att ? 'truncate' : 'break-all'} data-short="address">{fromLine}</span>
                                    </p>
                                </div>
                            </div>
                            <ol className="list-decimal ps-5 text-sm leading-6 text-slate-700 dark:text-slate-200">
                                {s.topics.map((topic, n) => <li key={n}>{topic}</li>)}
                            </ol>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
                            {state ? (
                                <>
                                    {state === 'saved' ? (
                                        <span className="inline-flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                                            <Check className="w-4 h-4 text-accent-fg" aria-hidden="true" />{t("Created. Its topics are being written.")}
                                        </span>
                                    ) : (
                                        <span className="inline-flex items-center gap-1.5 text-sm text-slate-500 dark:text-slate-400">
                                            <Check className="w-4 h-4" aria-hidden="true" />{t("Already one of your short courses")}
                                        </span>
                                    )}
                                    <Button size="sm" variant="quiet" icon={<ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />} onClick={onOpen}>{t("Open")}</Button>
                                </>
                            ) : source ? (
                                <Button size="sm" variant="neutral" icon={<PenLine className="w-3.5 h-3.5" aria-hidden="true" />} busy={busy === key} disabled={busy !== null && busy !== key} onClick={() => void create(s, source, key)}>
                                    {t("Create short course")}
                                </Button>
                            ) : (
                                <span className="text-sm text-slate-500 dark:text-slate-400">
                                    {Number.isFinite(fileId) ? t("That file is no longer in this conversation.") : t("The app cannot read this source.")}
                                </span>
                            )}
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

const REPORT_ICON = { bug: Bug, content: MessageSquareWarning, idea: Lightbulb } as const;

/**
 * A problem report the assistant drafted from what the learner told it, in
 * their words. Review opens the app's own Report a problem dialog, filled in:
 * they read it, change it, and only then does "Continue on GitHub" open the
 * issue form — and even that sends nothing from the app, GitHub gets the text
 * when they submit it there. So there is no Undo and no dedupe: nothing was
 * written, and pressing Review on a re-read conversation is harmless.
 */
export function ReportProposals({ reports, turnKey }: { reports: ReportProposal[]; turnKey: string }) {
    const { t } = useTranslation();
    const [openIndex, setOpenIndex] = useState<number | null>(null);
    const [, redraw] = useState(0);
    if (!reports.length) return null;
    return (
        <div className="space-y-2">
            {reports.map((report, i) => {
                const key = `${turnKey}:report:${i}`;
                const form = REPORT_FORMS[report.kind];
                const Icon = REPORT_ICON[report.kind];
                // The first answer the draft has, as a glimpse; the dialog has all of it.
                const first = form.fields.find(f => report.fields[f.id]);
                const opened = outcomes.get(key)?.state === 'opened';
                return (
                    <div key={key} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
                        <div className="flex items-center gap-2 px-3 pt-2.5 text-sm text-slate-500 dark:text-slate-400">
                            <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                            <span className="min-w-0 truncate">{t("Draft report: {{kind}}", { kind: t(form.name) })}</span>
                        </div>
                        <div className="px-3 py-2 space-y-1">
                            {report.title && (
                                <p className="text-sm leading-6 font-medium text-slate-800 dark:text-slate-100 break-words">{report.title}</p>
                            )}
                            {first && (
                                <p className="text-sm leading-6 text-slate-600 dark:text-slate-300 whitespace-pre-line break-words line-clamp-3">
                                    {report.fields[first.id]}
                                </p>
                            )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
                            <Button size="sm" variant="neutral" icon={<Icon className="w-3.5 h-3.5" aria-hidden="true" />} onClick={() => setOpenIndex(i)}>
                                {t("Review report")}
                            </Button>
                            {opened && (
                                <span className="inline-flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                                    <Check className="w-4 h-4 text-accent-fg" aria-hidden="true" />{t("Opened on GitHub")}
                                </span>
                            )}
                        </div>
                        <ReportProblemDialog
                            open={openIndex === i}
                            onClose={() => setOpenIndex(null)}
                            prefill={report}
                            draftKey={`assistant:${key}`}
                            onOpened={() => { outcomes.set(key, { state: 'opened' }); redraw(n => n + 1); }}
                        />
                    </div>
                );
            })}
        </div>
    );
}

const statusOf = (e: unknown) => (e && typeof e === 'object' && 'status' in e ? (e as { status?: number }).status : undefined);
/** A report on the learner's own card that their edit settled: it no longer stands, and has no Undo. */
const settledByEdit = (r: ItemReport) => r.rewrite?.state === 'edited';

/**
 * An item on the learner's screen the assistant checked and found wrong, or a
 * report it offers to take back. The preview is the item as the SERVER holds
 * it (`/item-reports/target`), never the model's retelling of it; Report sends
 * the same request the item's own flag sends, with `surface: 'assistant'`, and
 * the one store then shows it as reported on the item too. A re-read
 * conversation asks the server again, so a report already filed, or undone,
 * is drawn as it stands rather than offered twice.
 */
export function WrongProposals({ wrongs, turnKey }: { wrongs: WrongProposal[]; turnKey: string }) {
    if (!wrongs.length) return null;
    return (
        <div className="space-y-2">
            {wrongs.map((w, i) => ('undo' in w
                ? <UndoReportPreview key={`${turnKey}:wrong:${i}`} reportId={w.undo} />
                : <WrongPreview key={`${turnKey}:wrong:${i}`} proposal={w} />))}
        </div>
    );
}

function ProposalShell({ icon, heading, children }: { icon: ReactNode; heading: string; children: ReactNode }) {
    return (
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
            <div className="flex items-center gap-2 px-3 pt-2.5 text-sm text-slate-500 dark:text-slate-400">
                {icon}
                <span className="min-w-0 truncate">{heading}</span>
            </div>
            {children}
        </div>
    );
}

function WrongPreview({ proposal }: { proposal: Extract<WrongProposal, { ref: string }> }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [target, setTarget] = useState<ItemReportTarget | null>(null);
    const [loading, setLoading] = useState(true);
    const [gone, setGone] = useState(false);
    const [rewrite, setRewrite] = useState(proposal.rewrite);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState<'none' | 'unknown' | null>(null);
    // The press files what the server previewed, so it waits for the preview;
    // a preview that did not load says so and is asked for again.
    const [attempt, setAttempt] = useState(0);
    const [previewFailed, setPreviewFailed] = useState(false);
    const ref = target?.ref ?? proposal.ref;
    const report = useItemReports(s => s.byRef[ref] ?? null);
    // A card not turned over, a drill item not answered: the preview keeps its
    // answer back, as the item's own dialog does (`hideKey`).
    const keySeen = useItemReports(s => keyWasShown(s.screen, proposal.ref) || (!!target && keyWasShown(s.screen, target.ref)));

    useEffect(() => {
        let live = true;
        setLoading(true);
        setPreviewFailed(false);
        const mark = reportWriteMark();
        api.itemReportTarget(proposal.ref)
            .then(tg => {
                if (!live) return;
                setTarget(tg);
                // What the server says stands, here and on the item's own flag,
                // unless a report was filed or undone while it was on its way.
                useItemReports.getState().setReportSince(tg.ref, tg.report, mark);
            })
            .catch(e => {
                if (!live) return;
                if (statusOf(e) === 404) setGone(true);
                else setPreviewFailed(true);
            })
            .finally(() => { if (live) setLoading(false); });
        return () => { live = false; };
    }, [proposal.ref, attempt]);

    const press = async () => {
        setBusy(true);
        setFailed(null);
        try {
            const { report: filed } = await api.reportItem({ ref: proposal.ref, reason: proposal.reason, note: proposal.note, surface: 'assistant' });
            let out: ItemReport = filed;
            if (rewrite && target?.canRewrite && filed.canRewrite && !filed.rewrite) {
                try { out = (await api.rewriteItemReport(filed.id)).report; }
                catch { addToast('error', t("Reported, but a new one couldn't be started.")); }
            }
            useItemReports.getState().setReport(out.ref, out);
        } catch (e) {
            if (statusOf(e) === 404) { setGone(true); return; }
            // As in the item's own dialog: a lost answer may have filed it.
            const saved = await api.itemReportTarget(proposal.ref).then(tg => tg.report, () => undefined);
            if (saved && !saved.undoneAt) useItemReports.getState().setReport(saved.ref, saved);
            else setFailed(saved === undefined ? 'unknown' : 'none');
        } finally {
            setBusy(false);
        }
    };

    return (
        <ProposalShell icon={<Flag className="w-4 h-4 shrink-0" aria-hidden="true" />} heading={t('This is wrong')}>
            <div className="px-3 py-2 space-y-2">
                {target?.item && <ItemQuote item={target.item} kind={target.kind} hideKey={!keySeen} />}
                <p className="text-sm leading-6 font-medium text-slate-800 dark:text-slate-100">{reasonLabel(t, proposal.reason)}</p>
                {proposal.note && (
                    <p className="text-sm leading-6 text-slate-600 dark:text-slate-300 whitespace-pre-line break-words">{proposal.note}</p>
                )}
                {!report && !gone && target?.canRewrite && (
                    <label className="flex cursor-pointer items-center gap-3 text-sm text-slate-800 dark:text-slate-100">
                        <Checkbox checked={rewrite} onChange={setRewrite} />
                        {t('Write a new one to replace it')}
                    </label>
                )}
                {!report && !gone && target && (
                    <p className="text-sm text-slate-600 dark:text-slate-400">{reportedLine(t, target)}</p>
                )}
                {failed && (
                    <p role="alert" className="text-sm text-red-700 dark:text-red-300">
                        {failed === 'none'
                            ? t("Couldn't send the report. Nothing was changed.")
                            : t("Couldn't tell whether the report was sent. Sending it again will not file it twice.")}
                    </p>
                )}
            </div>
            <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
                {gone ? (
                    <p className="text-sm text-slate-600 dark:text-slate-300">{t('That item is not here any more.')}</p>
                ) : report ? (
                    <ReportedNote report={report} />
                ) : previewFailed && !target ? (
                    <>
                        <p role="alert" className="text-sm text-slate-600 dark:text-slate-300">{t("Couldn't load this item.")}</p>
                        <Button size="sm" variant="neutral" onClick={() => setAttempt(n => n + 1)}>{t('Try again')}</Button>
                    </>
                ) : (
                    <Button size="sm" variant="neutral" icon={<Flag className="w-3.5 h-3.5" aria-hidden="true" />} busy={busy || loading}
                        disabled={!target} onClick={press}>
                        {t('Report')}
                    </Button>
                )}
            </div>
        </ProposalShell>
    );
}

function UndoReportPreview({ reportId }: { reportId: number }) {
    const { t } = useTranslation();
    const [report, setReport] = useState<ItemReport | null>(null);
    const [gone, setGone] = useState(false);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    // Undone anywhere — the item's own flag, another turn — reads as undone here.
    // A card edited since its report settled it: there is nothing to undo.
    const onItem = useItemReports(s => (report ? s.byRef[report.ref] : undefined));
    const standing = !!report && !report.undoneAt && !settledByEdit(report) && (onItem === undefined || onItem?.id === report.id);
    // An Undo gives the item back to be studied: its answer stays back unless the learner saw it.
    const keySeen = useItemReports(s => !!report && keyWasShown(s.screen, report.ref));

    useEffect(() => {
        let live = true;
        const mark = reportWriteMark();
        api.getItemReport(reportId)
            .then(({ report: r }) => {
                if (!live) return;
                setReport(r);
                if (!r.undoneAt && !settledByEdit(r)) useItemReports.getState().setReportSince(r.ref, r, mark);
            })
            .catch(e => { if (live && statusOf(e) === 404) setGone(true); });
        return () => { live = false; };
    }, [reportId]);

    const press = async () => {
        setBusy(true);
        setFailed(false);
        try {
            const { report: back } = await undoItemReport(reportId);
            useItemReports.getState().setReport(back.ref, null);
            setReport(back);
        } catch (e) {
            // Edited since this was shown: the server refuses (409) and the
            // report, asked again, says why.
            const settled = statusOf(e) === 409 ? await api.getItemReport(reportId).then(x => x.report, () => null) : null;
            if (settled) setReport(settled);
            else setFailed(true);
        } finally {
            setBusy(false);
        }
    };

    // Headed like the report card it takes back, so the button below is the
    // one place the words "Undo report" appear.
    const icon = <Flag className="w-4 h-4 shrink-0" aria-hidden="true" />;
    if (gone) {
        return (
            <ProposalShell icon={icon} heading={t('This is wrong')}>
                <p className="px-3 py-2.5 text-sm text-slate-600 dark:text-slate-300">{t('That report is not here any more.')}</p>
            </ProposalShell>
        );
    }
    return (
        <ProposalShell icon={icon} heading={t('This is wrong')}>
            <div className="px-3 py-2 space-y-2">
                {report?.item && <ItemQuote item={report.item} kind={report.kind} hideKey={!keySeen} />}
                {report && <p className="text-sm leading-6 text-slate-600 dark:text-slate-300">{reasonLabel(t, report.reason)}</p>}
                {failed && (
                    <p role="alert" className="text-sm text-red-700 dark:text-red-300">{t("Couldn't undo the report. Try again.")}</p>
                )}
            </div>
            <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
                {report && !standing && settledByEdit(report) ? (
                    <p className="text-sm text-slate-600 dark:text-slate-300" role="status">
                        {t("You edited this card after reporting it, so there is nothing to undo.")}
                    </p>
                ) : report && !standing ? (
                    <span className="inline-flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-300" role="status">
                        <Check className="w-4 h-4 text-accent-fg" aria-hidden="true" />{t('Report undone')}
                    </span>
                ) : (
                    <Button size="sm" variant="neutral" icon={<Undo2 className="w-3.5 h-3.5" aria-hidden="true" />} busy={busy || !report} onClick={press}>
                        {t('Undo report')}
                    </Button>
                )}
            </div>
        </ProposalShell>
    );
}
