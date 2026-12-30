// "This is wrong": the one control every surface that tests or teaches the
// learner carries, in the same place (the item's top-right corner) and with the
// same look. Quiet at rest — a small flag that does not compete with the
// answer — and there both before an answer (a question with no right option
// must not force a guess that counts) and after one (a key that marked them
// wrong). The press asks in a dialog: a reason, an optional note, and what
// will happen. Afterwards the flag becomes a short "Reported" with Undo, and
// the learner's own card offers its editor.
//
// One endpoint behind it and behind the assistant's prepared report
// (`api.reportItem`); one store, so the item reads as reported everywhere.
//
// A flag in a corner is easy to miss: in the outside review all three
// strangers told "Not quite" about an answer they knew was right found
// nothing on the screen to press. So a wrong verdict also ends with a line,
// "Think the app got this one wrong? Report it" (`ReportLink`), and "Report it"
// opens the SAME flag's dialog: the flag and its line share a `ReportScope`.
//
// An assistant's answer (`msg:`) and an AI drawing (`vis:`) carry the same flag
// and dialog under their own names; the drawing's toolbar mounts the dialog
// itself (visuals/VisualBlock.tsx), as it folds into a menu.
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { Flag } from 'lucide-react';
import Modal from '../Modal';
import Radio from './Radio';
import Checkbox from '../Checkbox';
import { Button, IconButton } from './Button';
import { Field, TextArea } from './Field';
import TextLink from './TextLink';
import { cx } from './vocabulary';
import { api, newAttemptId } from '../../api';
import { clientExtension } from '../../clientExtension';
import { useStore } from '../../store';
import { useItemReports, useReportOn, useScreenItem } from '../../utils/itemReportStore';
import {
    REPORT_NOTE_MAX, REPORT_REASONS, quoteLine, reportText, type ItemReport, type ItemReportTarget, type ReportedVisual, type ReportKind,
    type ReportReason, type ReportSurface, type SentReport, type WrittenBy,
} from '../../utils/itemReports';
import { scrollIntoViewWithin } from '../../utils/scrollWithin';

/** The reasons, in the learner's words. */
export function reasonLabel(t: (s: string) => string, reason: ReportReason): string {
    switch (reason) {
        case 'wrong': return t('The answer or the content is wrong');
        case 'unclear': return t('It is unclear or ambiguous');
        case 'off_topic': return t('It is not about this topic');
        case 'offensive': return t('It is offensive or harmful');
        default: return t('Something else');
    }
}

/** The flag's name and its dialog's title. */
export function reportTitle(t: (s: string) => string, ref: string): string {
    if (ref.startsWith('msg:')) return t('Report this answer');
    if (ref.startsWith('vis:')) return t('Report this drawing');
    return t('This is wrong');
}

interface ReportItemProps {
    /** The item's ref (`utils/itemReports.ts`); null renders nothing. */
    itemRef: string | null;
    surface: ReportSurface;
    /** What the screen shows of the learner's answer — told to the assistant, never graded. */
    shown?: { answer?: string; correct?: boolean };
    /** Called once the report is filed (a session may move on) and after Undo. */
    onReported?: (report: ItemReport) => void;
    onUndone?: (report: ItemReport) => void;
    /** Opens the editor for the learner's own card. */
    onEdit?: () => void;
    /** The dialog opened or closed: a timed drill holds its clock while it is up. */
    onOpenChange?: (open: boolean) => void;
    /** The answer is not on the screen yet (a card not flipped, a drill item
     *  not answered): the dialog quotes the prompt only, or a learner who
     *  cancels has been shown the key. */
    hideKey?: boolean;
    /** One card of a scrolling feed: mounting does not tell the assistant
     *  this is the item on screen (every card mounts at once); an answer does. */
    inStream?: boolean;
    /** One row of a results list: told to the assistant, never as the item on screen. */
    listed?: boolean;
    className?: string;
}

/** The flag of a `ReportScope`: its item, and the way to open its dialog. */
interface ScopedFlag { ref: string; open: () => void }
const ScopeFlag = createContext<ScopedFlag | null>(null);
const ScopeRegister = createContext<Dispatch<SetStateAction<ScopedFlag | null>> | null>(null);

/**
 * One item's report controls: its flag and the line under its verdict. The
 * flag inside registers itself; `ReportLink` opens that flag's dialog, so
 * there is one dialog per item whichever of the two is pressed. Wrap one item
 * only (a results list wraps each row).
 */
export function ReportScope({ children }: { children: ReactNode }) {
    const [flag, setFlag] = useState<ScopedFlag | null>(null);
    return (
        <ScopeRegister.Provider value={setFlag}>
            <ScopeFlag.Provider value={flag}>{children}</ScopeFlag.Provider>
        </ScopeRegister.Provider>
    );
}

export default function ReportItem({ itemRef, surface, shown, onReported, onUndone, onEdit, onOpenChange, hideKey, inStream, listed, className }: ReportItemProps) {
    const { t } = useTranslation();
    const report = useItemReports(s => (itemRef ? s.byRef[itemRef] ?? null : null));
    const writer = useItemReports(s => (itemRef ? s.written[itemRef] ?? null : null));
    const [open, setOpenState] = useState(false);
    const setOpen = (next: boolean) => { setOpenState(next); onOpenChange?.(next); };
    // Filed from this dialog: the button that opened it (the flag, or the line's
    // "Report it") is gone, so the dialog has nowhere to hand focus back and
    // Undo takes it. A report that arrives any other way takes nothing.
    const [filedHere, setFiledHere] = useState(false);
    // The assistant knows its own answer: only what tests or teaches is listed to it.
    useScreenItem(itemRef?.startsWith('msg:') ? null : itemRef, shown, { inStream, listed, hideKey, surface });
    // Asked again when the store forgets who wrote it (a course update rewrote the item).
    const writerKnown = useItemReports(s => !itemRef || itemRef in s.written);
    useEffect(() => { if (itemRef) void useItemReports.getState().load([itemRef]); }, [itemRef, writerKnown]);
    // The line under the verdict opens THIS dialog, through the same setter
    // as the flag, so `onOpenChange` hears it (a timed drill holds its clock).
    const register = useContext(ScopeRegister);
    const openRef = useRef(setOpen);
    useLayoutEffect(() => { openRef.current = setOpen; });
    useLayoutEffect(() => {
        if (!register || !itemRef) return;
        const flag: ScopedFlag = { ref: itemRef, open: () => openRef.current(true) };
        register(flag);
        return () => register(f => (f === flag ? null : f));
    }, [register, itemRef]);
    if (!itemRef) return null;

    return (
        // Who wrote the item is said once per course (the course page) and in
        // this flag's dialog, not beside every item: a caption on each one
        // crowded every question. The machine-readable mark stays here.
        <span className={cx('inline-flex shrink-0 items-center', className)} data-ai-written={writer ? (writer.model ?? '') : undefined}>
            {report
                ? <ReportedNote report={report} onUndone={r => { setFiledHere(false); onUndone?.(r); }} onEdit={onEdit} takeFocus={filedHere} />
                : (
                    <IconButton
                        size="sm"
                        variant="quiet"
                        label={reportTitle(t, itemRef)}
                        icon={<Flag className="h-4 w-4" aria-hidden="true" />}
                        onClick={() => setOpen(true)}
                    />
                )}
            {open && (
                <ReportItemDialog
                    itemRef={itemRef}
                    surface={surface}
                    writer={writer}
                    hideKey={hideKey}
                    answered={shown?.correct !== undefined}
                    onClose={() => setOpen(false)}
                    onReported={r => { setFiledHere(true); setOpen(false); onReported?.(r); }}
                />
            )}
        </span>
    );
}

/**
 * The flag floated in the corner of its item's label line (an eyebrow, a
 * counter, a title), or of the text where an item has no such line. It never
 * takes a column beside the text: floated, only the first line makes room.
 * Never inside a question's own words: there it reads as part of the
 * question. The negative margins leave it
 * one line of height whatever its button is (32px, or 44px under a finger or
 * with Settings → General → larger text and buttons), so
 * the second line already has the full width; even top and bottom margins keep
 * it centred on that line. `FLAG_FLOAT` sits beside a 24px
 * line (text-base), `FLAG_FLOAT_SM` beside a 20px one (text-sm). The text beside
 * it must be plain blocks: a flex or overflow box is narrowed for its whole height.
 * In a chapter its box ends where the text and the buttons do, so the flags, the
 * header's icons and a lesson's thumbs stand in one column: no negative end margin.
 * Once reported it holds Undo, a button with an edge: it keeps its full height
 * there, or its edge crosses the words of the second line.
 */
export const FLAG_FLOAT = 'float-end ms-2 -my-1 touch:-my-2.5 larger-ui:-my-2.5 has-[[role=status]]:my-0 larger-ui:has-[[role=status]]:my-0';
export const FLAG_FLOAT_SM = 'float-end ms-2 -my-1.5 touch:-my-3 larger-ui:-my-3';
/** Beside a text-xs line: 16px, or 20px with larger text on (src/index.css). */
export const FLAG_FLOAT_XS = 'float-end ms-2 -my-2 touch:-my-3.5 larger-ui:-my-3';
/** At the end of a flex label row (an eyebrow, a counter): the row keeps its
 *  text's height (about 20px) whatever the button's size, as `FLAG_FLOAT_SM`. */
export const FLAG_IN_ROW = 'flex shrink-0 -my-1.5 touch:-my-3 larger-ui:-my-3';

/**
 * A model wrote this: said once where a whole course or set is shown (the
 * course page), not beside each item (a caption on every question was
 * clutter). Each item's flag carries `data-ai-written` and its dialog names
 * the model. Plain caption text, not a control: the model's name is on
 * hover, and a screen reader hears the one keyed sentence with it.
 */
export function WrittenByAi({ model }: { model: string | null }) {
    const { t } = useTranslation();
    const named = model ? t('Written by AI ({{model}})', { model }) : t('Written by AI');
    return (
        <span className="relative whitespace-nowrap" title={model ? named : undefined} data-ai-written="">
            <span aria-hidden="true">{t('Written by AI')}</span>
            <span className="sr-only">{named}</span>
        </span>
    );
}

/** The flag once pressed: what it did, and the way back. Shared with the assistant's proposal. */
export function ReportedNote({ report, onUndone, onEdit, takeFocus, className }: {
    report: ItemReport; onUndone?: (r: ItemReport) => void; onEdit?: () => void;
    /** Just filed from its dialog: Undo takes the focus the dialog cannot hand back. */
    takeFocus?: boolean;
    className?: string;
}) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [busy, setBusy] = useState(false);
    const undoButton = useRef<HTMLButtonElement>(null);
    useEffect(() => { if (takeFocus) undoButton.current?.focus({ preventScroll: true }); }, [takeFocus]);
    const undo = async () => {
        setBusy(true);
        try {
            const { report: back } = await undoItemReport(report.id);
            useItemReports.getState().setReport(back.ref, null);
            onUndone?.(back);
        } catch {
            addToast('error', t("Couldn't undo the report. Try again."));
        } finally {
            setBusy(false);
        }
    };
    return (
        <span className={cx('inline-flex flex-wrap items-center justify-end gap-1 text-caption text-secondary', className)} role="status">
            <Flag className="h-3.5 w-3.5 shrink-0 text-accent-fg" aria-hidden="true" />
            <span className="whitespace-nowrap">{t('Reported')}</span>
            {/* Worded, not bare icons: a pencil and a curved arrow beside
                "Reported" were read as decoration by people who had just
                pressed it. */}
            {report.editable && onEdit && (
                <Button size="sm" variant="neutral" className="ms-1" onClick={onEdit}>{t('Edit card')}</Button>
            )}
            <Button ref={undoButton} size="sm" variant="neutral" className="ms-1" aria-label={t('Undo report')} busy={busy} onClick={undo}>{t('Undo')}</Button>
        </span>
    );
}

/**
 * The line under a wrong verdict: "Think the app got this one wrong? Report it".
 * "Report it" opens the dialog of the flag in the same `ReportScope`; with no
 * flag there it draws nothing, so it can never file a report of its own. Once
 * the item stands reported it is the reported line, in the same type. The
 * surface decides WHEN: an answer the learner gave, marked wrong.
 */
export function ReportLink({ ask, className }: {
    /** The question before "Report it", where no answer was marked wrong. The caller has the live region. */
    ask?: string;
    className?: string;
}) {
    const { t } = useTranslation();
    const flag = useContext(ScopeFlag);
    const report = useReportOn(flag?.ref ?? null);
    if (!flag) return null;
    const line = cx('text-help text-secondary', className);
    // One live region for both lines, so a screen reader hears the line
    // change to what the report did once it is filed.
    if (report) return <p aria-live="polite" className={line}>{reportedLine(t, report)}</p>;
    return (
        <p aria-live={ask ? undefined : 'polite'} className={line}>
            {ask ?? t("Think the app got this one wrong?")}{' '}
            <TextLink name="report" onClick={flag.open}>{t("Report it")}</TextLink>
        </p>
    );
}

/** The one client call that undoes a report — the flag and the assistant's proposal both use it. */
export const undoItemReport = (id: number) => api.undoItemReport(id);

/** What a report does to this item, in one line: in the dialog before it is
 *  filed, and in a sitting where the item's answer would have been. */
export function reportedLine(t: (s: string) => string, target: Pick<ItemReportTarget, 'kind' | 'editable'> | null): string {
    if (!target) return t("It won't count for or against you, and you can undo this.");
    if (target.kind === 'card') {
        return target.editable
            ? t("Your card is set aside until you edit it. Its ratings won't count. You can undo this.")
            : t("The card is removed and its ratings won't count. You can undo this.");
    }
    if (target.kind === 'answer') return t("The assistant won't build on this answer. You can undo this.");
    if (target.kind === 'visual') return t("Reporting hides the drawing. You can undo this.");
    if (target.kind === 'lesson' || target.kind === 'paper') return t('It is taken off your feed. You can undo this.');
    return t("It won't count for or against you, and it won't be asked again. You can undo this.");
}

/**
 * The copy that goes to whoever runs this deployment, where somebody takes
 * reports (`clientExtension.reportTo`): the notice that says so, and its send.
 * Both hold the item as the learner sees it, never a key they have not seen,
 * so without the item, or its words (a card that is only a picture), there is
 * neither. A copy that was taken stays taken: a second press sends again only
 * what changed since. When that newer copy fails, `send` throws like a first
 * one, and `failure` never says that nothing went.
 */
export function useReportCopy(target: ItemReportTarget | null, { reason, note, withKey, model }: {
    reason: ReportReason; note: string | null; withKey: boolean; model: string | null;
}): { notice: ReactNode; send: () => Promise<boolean>; failure: (err: unknown) => ReportFailure } {
    const [id] = useState(newAttemptId);
    const taken = useRef<string | null>(null);
    const { reportTo } = clientExtension;
    const text = target?.item ? reportText(target, withKey) : '';
    const failure = (err: unknown): ReportFailure => {
        // The taker's own words, where it gave some.
        if ((err as { final?: boolean })?.final) return { why: 'refused', words: (err as Error).message };
        return { why: taken.current === null ? 'none' : 'copied' };
    };
    if (!reportTo || !target || !text) return { notice: null, send: async () => false, failure };
    const report: SentReport = { id, kind: target.kind, reason, note, text, model };
    const send = async () => {
        const said = JSON.stringify([reason, note, text]);
        if (taken.current === said) return true;
        if (await reportTo.send(report)) taken.current = said;
        return taken.current !== null;
    };
    return { notice: <reportTo.Notice report={report} />, send, failure };
}

/** Why a press left no report; `copied`: the copy went out, and only the filing may have failed. */
export type ReportFailure = { why: 'none' | 'unknown' | 'copied' } | { why: 'refused'; words: string };

export function failureLine(t: (s: string) => string, failure: ReportFailure): string {
    switch (failure.why) {
        case 'refused': return failure.words;
        case 'none': return t("Couldn't send the report. Nothing was changed.");
        case 'copied': return t("The report was sent, but it may not be saved in your library. Sending it again will not file it twice.");
        default: return t("Couldn't tell whether the report was sent. Sending it again will not file it twice.");
    }
}

export function ReportItemDialog({ itemRef, surface, writer, hideKey, answered = false, visual, onClose, onReported }: {
    itemRef: string; surface: ReportSurface; writer: WrittenBy | null; hideKey?: boolean;
    /** The screen shows a verdict, so the item's key is no secret any more. */
    answered?: boolean;
    /** The drawing a `vis:` ref names. */
    visual?: ReportedVisual;
    onClose: () => void; onReported: (r: ItemReport) => void;
}) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const group = useId();
    const [target, setTarget] = useState<ItemReportTarget | null>(() => (visual ? {
        ref: itemRef, kind: 'visual', nodeId: visual.nodeId ?? null, projectId: null,
        item: { kind: visual.kind, code: visual.code }, report: null, canRewrite: false, editable: false,
    } : null));
    const kind: ReportKind | null = target?.kind ?? (itemRef.startsWith('msg:') ? 'answer' : null);
    const [reason, setReason] = useState<ReportReason>('wrong');
    const [note, setNote] = useState('');
    const [rewrite, setRewrite] = useState(true);
    const [busy, setBusy] = useState(false);
    // Cancel stays live while a report is in flight and cannot stop it. A
    // report that lands after the dialog is gone is still stored (it WAS
    // filed, so the flag shows it) but is not announced to the host: it must
    // not pull focus onto Undo or move a session on after a cancel.
    const alive = useRef(true);
    useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
    // Said inside the dialog: a toast sits under a dialog opened over the
    // mastery check or a drill, and the typed note must survive a failed send.
    const [failed, setFailed] = useState<ReportFailure | null>(null);
    // The dialog's last line, below the fold on a short window: a press that
    // failed out of sight reads as a button that does nothing.
    const failedLine = useRef<HTMLParagraphElement>(null);
    useEffect(() => {
        if (failed) scrollIntoViewWithin(failedLine.current, { boundary: failedLine.current?.closest<HTMLElement>('[role="dialog"]') ?? null, padding: 16 });
    }, [failed]);

    const [loading, setLoading] = useState<'asked' | 'failed' | null>(visual ? null : 'asked');
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (itemRef.startsWith('vis:')) return;
        let live = true;
        setLoading('asked');
        api.itemReportTarget(itemRef)
            .then(tg => { if (live) { setTarget(tg); setLoading(null); } })
            .catch(() => { if (live) setLoading('failed'); });
        return () => { live = false; };
    }, [itemRef, attempt]);

    const testing = kind === 'question' || kind === 'probe';
    const copy = useReportCopy(target, {
        reason, note: note.trim() || null, withKey: testing ? answered : !hideKey, model: writer?.model ?? null,
    });
    // The dialog works without the item. Where a copy goes out it waits for it:
    // pressed sooner, Report would file without the notice and without the copy.
    const waiting = !!clientExtension.reportTo && loading !== null;

    const send = async () => {
        setBusy(true);
        setFailed(null);
        // Sent first: when that fails nothing is filed, so pressing again does both.
        let copied = false;
        try { copied = await copy.send(); }
        catch (err) {
            setFailed(copy.failure(err));
            setBusy(false);
            return;
        }
        try {
            const { report } = await api.reportItem({ ref: itemRef, reason, note: note.trim() || null, surface, ...(visual ? { visual } : {}) });
            let filed = report;
            // Only where the server offered it: with AI off a new question
            // or card cannot be written, and the box was not shown.
            // A cancelled dialog starts no rewrite (an AI job nobody is waiting on).
            if (alive.current && rewrite && target?.canRewrite && report.canRewrite && !report.rewrite) {
                try { filed = (await api.rewriteItemReport(report.id)).report; }
                catch { addToast('error', t("Reported, but a new one couldn't be started.")); }
            }
            useItemReports.getState().setReport(filed.ref, filed);
            if (alive.current) onReported(filed);
        } catch {
            // The answer may be what was lost, with the report filed: asked,
            // a saved report reads as filed; nothing saved means nothing
            // changed; no answer at all means it is not known which.
            const saved = await api.itemReportTarget(itemRef).then(tg => tg.report, () => undefined);
            if (saved && !saved.undoneAt) {
                useItemReports.getState().setReport(saved.ref, saved);
                if (alive.current) onReported(saved);
                return;
            }
            setFailed({ why: copied ? 'copied' : saved === undefined ? 'unknown' : 'none' });
            setBusy(false);
        }
    };

    return (
        <Modal isOpen onClose={onClose} title={reportTitle(t, itemRef)} maxWidth="max-w-md" layer="z-[65]" footer={<>
            <Button variant="quiet" onClick={onClose}>{t('Cancel')}</Button>
            <Button variant="primary" busy={busy} disabled={waiting} onClick={send}>{t('Report')}</Button>
        </>}>
            <div className="space-y-4">
                {target?.item && <ItemQuote item={target.item} kind={target.kind} hideKey={hideKey} />}
                {/* Who wrote it: said here, where a learner doubting the item looks. */}
                {writer && (
                    <p className="text-caption text-muted">
                        {writer.model ? t('Written by AI ({{model}})', { model: writer.model }) : t('Written by AI')}
                    </p>
                )}
                {/* Above the form: the foot of the dialog is below the fold on a small phone. */}
                {copy.notice}
                {waiting && loading === 'failed' && (
                    <div className="flex flex-wrap items-center gap-3">
                        <p role="alert" className="text-help text-danger">{t("Couldn't load this item.")}</p>
                        <Button size="sm" variant="neutral" onClick={() => setAttempt(n => n + 1)}>{t('Try again')}</Button>
                    </div>
                )}
                <fieldset>
                    <legend className="mb-2 text-help font-medium text-strong">{t("What's wrong with it?")}</legend>
                    <div className="space-y-1">
                        {REPORT_REASONS.filter(r => r !== 'off_topic' || kind !== 'answer').map(r => (
                            <label key={r} className="flex min-h-10 cursor-pointer items-center gap-3 rounded-lg px-2 hover:bg-hover">
                                <Radio name={`report-reason-${group}`} value={r} checked={reason === r} onChange={() => setReason(r)} />
                                <span className="text-help text-normal">{reasonLabel(t, r)}</span>
                            </label>
                        ))}
                    </div>
                </fieldset>
                <Field label={reason === 'offensive' || kind === 'visual' ? t('Anything to add? (optional)') : t('What is right? (optional)')}>
                    {id => (
                        <TextArea
                            id={id}
                            rows={3}
                            value={note}
                            maxLength={REPORT_NOTE_MAX}
                            onChange={e => setNote(e.target.value)}
                        />
                    )}
                </Field>
                {target?.canRewrite && (
                    <label className="flex cursor-pointer items-center gap-3 text-help text-normal">
                        <Checkbox checked={rewrite} onChange={setRewrite} />
                        {t('Write a new one to replace it')}
                    </label>
                )}
                <p className="text-help text-secondary">{reportedLine(t, target)}</p>
                {failed && <p ref={failedLine} role="alert" className="text-help text-danger">{failureLine(t, failed)}</p>}
            </div>
        </Modal>
    );
}

/** The item as the app holds it, a few lines, so the learner sees what they are reporting. */
export function ItemQuote({ item, kind, hideKey = false }: { item: Record<string, unknown>; kind: string; hideKey?: boolean }) {
    const text = (k: string) => (typeof item[k] === 'string' ? (item[k] as string) : '');
    if (kind === 'photo') return <PhotoQuote hash={text('hash')} subject={hideKey ? '' : text('subject')} />;
    const lines = kind === 'card' ? [text('front'), hideKey ? '' : text('back')]
        : kind === 'drill' ? [text('prompt'), hideKey ? '' : text('answer')]
        : kind === 'lesson' || kind === 'answer' ? [text('text')]
        : kind === 'paper' ? [text('brief')]
        : [text('question')];
    const shown = lines.map(quoteLine).filter(Boolean);
    if (!shown.length) return null;
    return (
        <blockquote className="rounded-lg border-s-4 border-control bg-inset px-3 py-2 text-help text-normal">
            {shown.map((l, i) => <p key={i} className="line-clamp-3 break-words">{l}</p>)}
        </blockquote>
    );
}

/** A reported photo: the photo itself, and its example's name once the learner has picked. */
function PhotoQuote({ hash, subject }: { hash: string; subject: string }) {
    const { t } = useTranslation();
    if (!/^[a-f0-9]{64}$/.test(hash)) return null;
    return (
        <div className="flex items-center gap-3 rounded-lg border-s-4 border-control bg-inset px-3 py-2 text-help text-normal">
            <img src={`/api/media/${hash}`} alt={subject || t("Photo to recognise")} className="h-16 w-auto max-w-[8rem] shrink-0 rounded object-cover" />
            {subject && <p className="min-w-0 line-clamp-3 break-words">{subject}</p>}
        </div>
    );
}
