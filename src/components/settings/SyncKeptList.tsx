import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, File, FileText, Image, Layers, Link2, ListChecks, SlidersHorizontal, StickyNote } from 'lucide-react';
import type { MutableRefObject } from 'react';
import type { LucideIcon } from 'lucide-react';
import { api } from '../../api';
import { isCancelledRefusal } from '../../cancelledRefusal';
import { k } from '../../i18n';
import { useStore } from '../../store';
import { copyText } from '../../utils/clipboard';
import { refreshSyncState } from '../../hooks/useSyncState';
import { Button } from '../ui/Button';
import { Explain } from '../ui/Disclosure';
import { SettingGroup, SettingRow } from '../ui/SettingRow';
import { StateRow } from './SettingsParts';
import { SETTINGS_INDEX } from '../../../server/settingsIndex.js';
import type { SyncKeptItem, SyncRestoreState } from '../../types';

const TABLE_WORD: Record<string, string> = {
    projects: k("Course"), nodes: k("Topic"), flashcards: k("Card"), quizzes: k("Quiz"), documents: k("Document"),
    lessons: k("Lesson"), resources: k("Resource"), settings: k("Setting"), exam_papers: k("Exam paper"), node_photos: k("Photo"),
};
const TABLE_ICON: Record<string, LucideIcon> = {
    projects: BookOpen, nodes: FileText, flashcards: Layers, quizzes: ListChecks, documents: File, lessons: StickyNote,
    resources: Link2, settings: SlidersHorizontal, exam_papers: ListChecks, node_photos: Image,
};
/** Where the note says to copy the text, a Copy stands where others have Restore. */
const COPIED_BY_HAND: (SyncRestoreState | undefined)[] = ['no_place', 'by_hand'];
/** Restore can bring the item back, now or once what it waits for is over. */
const COMES_BACK: (SyncRestoreState | undefined)[] = ['ready', 'topic_first', 'clock', 'deleted'];
/** A kept field under the name its editor gives it (server/syncDriver.js `WRITTEN_COLUMNS`). */
const FIELD_WORD: Record<string, string> = {
    // A card's two sides as its editor names them: "Back" is the word of a Back button in most languages.
    name: k("Title"), title: k("Title"), part_title: k("Title"), front: k("Question"), back: k("Answer"),
    extra_front: k("Extra on the front"), extra: k("Extra on the back"),
    description: k("Description"), notes: k("My notes"), content: k("Text"), value: k("Text"), url: k("Link"),
};
/** Those an item takes its name from (server/syncDriver.js `titleOf`). */
const NAMING = ['name', 'title', 'front'];
const KEPT_REASON: Record<string, string> = {
    conflict: k("Changed on another device at the same time"),
    gone: k("Deleted on another device"),
    replaced: k("Replaced when you restored another version"),
    too_large: k("Too large to sync"),
    too_far_ahead: k("Saved while this computer's clock was ahead"),
};
/** Why an item has no Restore, and what to do instead (server/syncRestore.js). */
const NO_RESTORE: Partial<Record<SyncRestoreState, string>> = {
    same: k("Your course already has this text."),
    deleted: k("This is in Recently deleted. Put it back from there first."),
    topic_first: k("Its topic is on this list too. Restore the topic first."),
    no_place: k("The course or topic it belongs to is gone. Copy the text if you need it."),
    clock: k("Restore works again once this computer's date and time are right and it has synced."),
    by_hand: k("This cannot be put back from here. Copy the text if you need it."),
    no_text: k("Your text is not affected, so there is nothing to put back."),
};

/**
 * "Kept on this computer": text the account did not take, or that a Restore
 * replaced, kept so nothing is lost. An item goes back into its course with
 * one press where it can; where it cannot, the item says why instead of
 * showing a button that fails.
 */
export default function SyncKeptList({ active, press, count, changes, locale, pressed }: {
    active: boolean; press: boolean; count: number; changes?: number; locale: string;
    /** True from a press until its row's successor has the keyboard: with no row left, the panel takes it. */
    pressed: MutableRefObject<boolean>;
}) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const showConfirm = useStore(s => s.showConfirm);
    const [items, setItems] = useState<SyncKeptItem[] | null>(null);
    // A list that did not load is not an empty list: the section stays, with Try again.
    const [failed, setFailed] = useState(false);
    // Only dismissals still on their way, by number and time: a later version can take a freed number.
    const [gone, setGone] = useState<Set<string>>(new Set());
    // By item: a press holds its own row only, or one press greyed the whole list for a moment.
    const [restoring, setRestoring] = useState<Set<string>>(new Set());

    // Two presses read the list twice: only the newest read is shown.
    const newest = useRef<Promise<unknown> | null>(null);
    const load = useCallback(async (stillWanted: () => boolean = () => true) => {
        const read = api.getSyncKept();
        newest.current = read;
        const wanted = () => read === newest.current && stillWanted();
        try {
            const { kept } = await read;
            if (wanted()) { setItems(kept); setFailed(false); }
        } catch {
            if (wanted()) setFailed(true);
        }
        // A press lets go of its row only once the list on screen is the newest.
        while (read !== newest.current) {
            const later: Promise<unknown> | null = newest.current;
            await later?.catch(() => {});
            if (later === newest.current) break;
        }
    }, []);
    // Read again too when a round changed the courses (`changes`): what an item
    // can do, and what the course holds in its place, may be other now.
    useEffect(() => {
        if (!active) return;
        let live = true;
        void load(() => live);
        return () => { live = false; };
    }, [active, count, changes, load]);

    // The pressed button goes with its row, and the keyboard's place with it:
    // on to the row that took its place, at what only opens.
    const box = useRef<HTMLDivElement>(null);
    const rowsNow = () => [...(box.current?.querySelectorAll<HTMLElement>('[data-setting-row]') ?? [])];
    const placeOf = (el: Element | null) => rowsNow().findIndex(r => r.contains(el));
    const [refocus, setRefocus] = useState(-1);
    useEffect(() => {
        if (refocus < 0) return;
        setRefocus(-1);
        if (rowsNow().length > 0) pressed.current = false;
        if (document.activeElement && document.activeElement !== document.body) return;
        const rows = rowsNow();
        const row = rows[Math.min(refocus, rows.length - 1)];
        (row?.querySelector<HTMLElement>('summary') ?? row?.querySelector<HTMLElement>('button:not([disabled])'))?.focus({ preventScroll: true });
    }, [refocus, pressed]);

    const shown = (items ?? []).filter(i => !gone.has(keyOf(i)));
    if (!failed && items && shown.length === 0) return null;

    const dismiss = async (item: SyncKeptItem, place: number) => {
        // Asked wherever text goes, also where the course has it as well: that was
        // true when the list was read, and this may be the only copy by now.
        // A card of pictures and sounds has no text, and goes for good all the same.
        const ask = item.fields.length > 0
            ? { title: t("Delete the kept text?"), message: t("“{{title}}” leaves this list, and its kept text cannot be brought back. Your courses stay as they are.", { title: nameOf(item, t) }) }
            : item.table === 'flashcards' && COMES_BACK.includes(item.restore) ? { title: t("Delete this card?"), message: t("This cannot be undone.") } : null;
        if (ask && !(await showConfirm({ ...ask, confirmLabel: t("Delete"), variant: 'danger' }))) return;
        const key = keyOf(item);
        pressed.current = true;
        setGone(s => new Set(s).add(key));
        let done = false;
        try { await api.forgetSyncKept(item); done = true; } catch { addToast('error', t("That did not go through. Try again.")); }
        if (done) setItems(list => list?.filter(i => keyOf(i) !== key) ?? list);
        setGone(s => { const n = new Set(s); n.delete(key); return n; });
        setRefocus(place);
        void refreshSyncState();
    };

    // The press stays shown until the list is read again: a Restore may leave
    // the text it replaced there, and changes what the other items can do.
    const restore = async (item: SyncKeptItem, place: number) => {
        const key = keyOf(item);
        pressed.current = true;
        setRestoring(s => new Set(s).add(key));
        try {
            const r = await api.restoreSyncKept(item);
            if (r.ok) {
                addToast('success', r.replaced
                    ? t("Restored “{{title}}”. The text it replaced is on this list now.", { title: nameOf(item, t) })
                    : t("Restored “{{title}}”", { title: nameOf(item, t) }));
            } else {
                const why = r.why === 'not_listed' ? k("This item is no longer on the list.") : NO_RESTORE[r.why];
                addToast('error', why ? t(why) : t("That did not go through. Try again."));
            }
        } catch (e: any) {
            if (!isCancelledRefusal(e?.message)) addToast('error', t("That did not go through. Try again."));
        }
        await Promise.all([load(), refreshSyncState(true)]);
        setRestoring(s => { const n = new Set(s); n.delete(key); return n; });
        setRefocus(place);
    };

    const copy = async (item: SyncKeptItem) => {
        if (await copyText(item.fields.map(f => f.text).join('\n\n'))) addToast('success', t("Copied"));
        else addToast('error', t("Could not copy"));
    };

    // What the items are, then what each press does, while it is there to press.
    const intro = shown.length > 0 && [
        t("Text that did not go online or was replaced, kept here so nothing is lost."),
        press && shown.some(i => i.restore === 'ready') && t("Restore puts it back into your course, and the text it replaces moves to this list."),
        // Said once: the same clock holds every item.
        press && shown.some(i => i.restore === 'clock') && t(NO_RESTORE.clock!),
        press && t("Dismiss deletes the kept text; your courses stay as they are."),
    ].filter(Boolean).join(' ');

    return (
        <div ref={box}>
        <SettingGroup title={t("Kept on this computer")} intro={intro} apart>
            {items === null && !failed && <StateRow busy label={t("Loading…")} />}
            {failed && <SettingRow label={t("Could not load this list")} control={<Button onClick={() => void load()}>{t("Try again")}</Button>} />}
            {shown.map(item => {
                const kind = t(TABLE_WORD[item.table] ?? k("Item"));
                const name = nameOf(item, t);
                const reason = t(KEPT_REASON[item.reason] ?? k("Not accepted by the server"));
                // Why there is no Restore, where there could be one.
                const no = press && !(item.table === 'settings' && item.restore === 'no_text') && item.restore && item.restore !== 'clock' && NO_RESTORE[item.restore];
                const note = no && (item.restore === 'topic_first' && item.topic
                    ? t("Its topic “{{topic}}” is on this list too. Restore that first.", { topic: item.topic }) : t(no));
                const Icon = TABLE_ICON[item.table] ?? File;
                // The name over it says a title already; alone, it is what was kept.
                const read = item.fields.filter(f => (press && f.now) || f.text !== name || !NAMING.includes(f.column) || item.fields.length === 1);
                const held = restoring.has(keyOf(item));
                return (
                    <SettingRow
                        key={keyOf(item)}
                        icon={<Icon />}
                        label={<span className="break-words">{name}</span>}
                        alignTop
                        detail={<>
                            {/* What and when on one line, why on the next: in one line the date
                                broke off alone. An item headed by its kind does not say it
                                again. */}
                            <p>{name !== kind && `${kind} · `}<span className="whitespace-nowrap">{day(item.keptAt, locale)}</span></p>
                            {/* The stronger line is the one that says what to do. */}
                            <p className={note ? undefined : 'text-secondary'}>{reason}</p>
                            {note && <p className="text-secondary">{note}</p>}
                        </>}
                        // Its text stands under the name's: `ps-7` and the summary's own
                        // chevron are as wide as the icon and its gap. On a narrow card
                        // the row starts all of it at the icon's edge.
                        body={read.length > 0 && (
                            <Explain bare summary={t("Show what was kept")} className="-my-1.5 ps-7 open:mb-0">
                                <div className="space-y-6">
                                    {read.map(f => (
                                        // Two texts side by side where both have room to be read; one under the
                                        // other, they stay nearer each other than the next field, and
                                        // no nearer than an empty line inside a text.
                                        <dl key={f.column} className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-x-6 gap-y-5">
                                            <div className="min-w-0">
                                                <dt className="text-caption font-medium text-muted">
                                                    {/* Beside the course's text, both read as what is there now. */}
                                                    {press && f.now ? t("Kept: {{field}}", { field: t(FIELD_WORD[f.column] ?? k("Text")) }) : t(FIELD_WORD[f.column] ?? k("Text"))}
                                                </dt>
                                                <dd className="whitespace-pre-wrap break-words text-help text-normal">{f.text}</dd>
                                            </div>
                                            {press && f.now && (
                                                <div className="min-w-0">
                                                    <dt className="text-caption font-medium text-muted">{t("In your course now")}</dt>
                                                    <dd className="whitespace-pre-wrap break-words text-help text-normal">{f.now}</dd>
                                                </div>
                                            )}
                                        </dl>
                                    ))}
                                </div>
                            </Explain>
                        )}
                        control={press ? (
                            // One width for one button or two, so on a narrow card every row's go under
                            // its text, and fill that line: two in halves, one alone.
                            <div className="flex min-w-32 justify-end gap-2 [[data-under-name]_&>*]:flex-1">
                                {item.restore === 'ready' && (
                                    <Button size="sm" disabled={held} aria-busy={held || undefined}
                                        aria-label={`${t("Restore")}: ${name}`} onClick={e => void restore(item, placeOf(e.currentTarget))}>{t("Restore")}</Button>
                                )}
                                {COPIED_BY_HAND.includes(item.restore) && item.fields.length > 0 && (
                                    <Button size="sm" aria-label={`${t("Copy")}: ${name}`} onClick={() => void copy(item)}>{t("Copy")}</Button>
                                )}
                                {/* Last in every row: where one item has Dismiss, the next must not have Restore. */}
                                <Button size="sm" disabled={held} aria-label={`${t("Dismiss")}: ${name}`} onClick={e => void dismiss(item, placeOf(e.currentTarget))}>{t("Dismiss")}</Button>
                            </div>
                        ) : null}
                    />
                );
            })}
        </SettingGroup>
        </div>
    );
}

const keyOf = (i: SyncKeptItem) => `${i.id} ${i.keptAt}`;
const settingName = (key?: string) => SETTINGS_INDEX.find(e => key !== undefined && e.keys?.includes(key))?.label;
const nameOf = (i: SyncKeptItem, t: (key: string) => string) => i.title ?? t(settingName(i.setting) ?? TABLE_WORD[i.table] ?? k("Item"));
const day = (iso: string, locale: string) => new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
