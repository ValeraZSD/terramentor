import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { isCancelledRefusal } from '../../cancelledRefusal';
import { k } from '../../i18n';
import { useStore } from '../../store';
import { refreshSyncState } from '../../hooks/useSyncState';
import { Button } from '../ui/Button';
import { Explain } from '../ui/Disclosure';
import { SettingGroup, SettingRow } from '../ui/SettingRow';
import { StateRow } from './SettingsParts';
import type { SyncKeptItem, SyncRestoreState } from '../../types';

const TABLE_WORD: Record<string, string> = {
    projects: k("Course"), nodes: k("Topic"), flashcards: k("Card"), quizzes: k("Quiz"), documents: k("Document"),
    lessons: k("Lesson"), resources: k("Resource"), settings: k("Setting"), exam_papers: k("Exam paper"), node_photos: k("Photo"),
};
/** A kept field under the name its editor gives it (server/syncDriver.js `WRITTEN_COLUMNS`). */
const FIELD_WORD: Record<string, string> = {
    // A card's two sides as its editor names them: "Back" is the word of a Back button in most languages.
    name: k("Title"), title: k("Title"), part_title: k("Title"), front: k("Question"), back: k("Answer"),
    extra_front: k("Extra on the front"), extra: k("Extra on the back"),
    description: k("Description"), notes: k("My notes"), content: k("Text"), url: k("Link"),
};
const KEPT_REASON: Record<string, string> = {
    conflict: k("Changed on another device at the same time"),
    gone: k("Its course or topic was deleted on another device"),
    replaced: k("Replaced when you restored another version"),
    too_large: k("Too large to sync"),
    too_far_ahead: k("Saved while this computer's clock was ahead"),
};
/** Why an item has no Restore, and what to do instead (server/syncRestore.js). `no_text` holds nothing to read or copy. */
const NO_RESTORE: Partial<Record<SyncRestoreState, string>> = {
    same: k("Your course already has this text."),
    deleted: k("This is in Recently deleted. Put it back from there first."),
    topic_first: k("Its topic is on this list too. Restore the topic first."),
    no_place: k("The course or topic it belongs to is gone. Copy the text if you need it."),
    clock: k("Set the right date and time on this computer, then sync. After that you can restore this."),
    by_hand: k("This cannot be put back from here. Copy the text if you need it."),
};

/**
 * "Kept on this computer": text the account did not take, or that a Restore
 * replaced, kept so nothing is lost. An item goes back into its course with
 * one press where it can; where it cannot, the item says why instead of
 * showing a button that fails.
 */
export default function SyncKeptList({ active, press, count, locale }: { active: boolean; press: boolean; count: number; locale: string }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [items, setItems] = useState<SyncKeptItem[] | null>(null);
    // A list that did not load is not an empty list: the section stays, with Try again.
    const [failed, setFailed] = useState(false);
    // Only dismissals still on their way, by number and time: a later version can take a freed number.
    const [gone, setGone] = useState<Set<string>>(new Set());
    const [restoring, setRestoring] = useState<string | null>(null);

    const load = useCallback(async (stillWanted: () => boolean = () => true) => {
        try {
            const { kept } = await api.getSyncKept();
            if (stillWanted()) { setItems(kept); setFailed(false); }
        } catch {
            if (stillWanted()) setFailed(true);
        }
    }, []);
    useEffect(() => {
        if (!active) return;
        let live = true;
        void load(() => live);
        return () => { live = false; };
    }, [active, count, load]);

    const shown = (items ?? []).filter(i => !gone.has(keyOf(i)));
    if (!failed && items && shown.length === 0) return null;

    const dismiss = async (item: SyncKeptItem) => {
        const key = keyOf(item);
        setGone(s => new Set(s).add(key));
        let done = false;
        try { await api.forgetSyncKept(item); done = true; } catch { addToast('error', t("That did not go through. Try again.")); }
        if (done) setItems(list => list?.filter(i => keyOf(i) !== key) ?? list);
        setGone(s => { const n = new Set(s); n.delete(key); return n; });
        void refreshSyncState();
    };

    // The press stays shown until the list is read again: a Restore may leave
    // the text it replaced there, and changes what the other items can do.
    const restore = async (item: SyncKeptItem) => {
        setRestoring(keyOf(item));
        try {
            const r = await api.restoreSyncKept(item);
            if (r.ok) {
                addToast('success', t("Restored “{{title}}”", { title: nameOf(item, t) }),
                    r.replaced ? t("The text it replaced is on this list now.") : undefined);
            } else {
                const why = r.why === 'not_listed' ? k("This item is no longer on the list.") : NO_RESTORE[r.why];
                addToast('error', why ? t(why) : t("That did not go through. Try again."));
            }
        } catch (e: any) {
            if (!isCancelledRefusal(e?.message)) addToast('error', t("That did not go through. Try again."));
        }
        await Promise.all([load(), refreshSyncState(true)]);
        setRestoring(null);
    };

    // What the items are, then what each press does, while it is there to press.
    const intro = shown.length > 0 && [
        t("Text that did not go online or was replaced, kept here so nothing is lost."),
        press && shown.some(i => i.restore === 'ready') && t("Restore puts it back into your course, and the text it replaces moves to this list."),
        press && t("Dismiss takes an item off this list; nothing else changes."),
    ].filter(Boolean).join(' ');

    return (
        <SettingGroup title={t("Kept on this computer")} intro={intro}>
            {items === null && !failed && <StateRow busy label={t("Loading…")} />}
            {failed && <SettingRow label={t("Could not load this list")} control={<Button onClick={() => void load()}>{t("Try again")}</Button>} />}
            {shown.map(item => {
                const kind = t(TABLE_WORD[item.table] ?? k("Item"));
                const name = nameOf(item, t);
                // With no text of its own the kind heads the item; the line under it
                // does not say it again.
                const why = [item.title ? kind : null, t(KEPT_REASON[item.reason] ?? k("Not accepted by the server")), day(item.keptAt, locale)];
                const note = item.restore && NO_RESTORE[item.restore];
                return (
                    <SettingRow
                        key={keyOf(item)}
                        label={<span className="break-words">{name}</span>}
                        alignTop
                        detail={<>
                            <p>{why.filter(Boolean).join(' · ')}</p>
                            {note && <p>{t(note)}</p>}
                            {item.fields.length > 0 && (
                                <Explain summary={t("Show what was kept")} className="mt-1">
                                    <dl className="space-y-2">
                                        {item.fields.map(f => (
                                            <div key={f.column}>
                                                <dt className="text-caption font-medium text-muted">{t(FIELD_WORD[f.column] ?? k("Text"))}</dt>
                                                <dd className="whitespace-pre-wrap break-words text-help text-normal">{f.text}</dd>
                                            </div>
                                        ))}
                                    </dl>
                                </Explain>
                            )}
                        </>}
                        control={press ? (
                            <div className="flex gap-2 [&>*]:grow">
                                <Button size="sm" disabled={restoring !== null} aria-label={`${t("Dismiss")}: ${name}`} onClick={() => void dismiss(item)}>{t("Dismiss")}</Button>
                                {item.restore === 'ready' && (
                                    <Button size="sm" busy={restoring === keyOf(item)} disabled={restoring !== null}
                                        aria-label={`${t("Restore")}: ${name}`} onClick={() => void restore(item)}>{t("Restore")}</Button>
                                )}
                            </div>
                        ) : null}
                    />
                );
            })}
        </SettingGroup>
    );
}

const keyOf = (i: SyncKeptItem) => `${i.id} ${i.keptAt}`;
const nameOf = (i: SyncKeptItem, t: (key: string) => string) => i.title ?? t(TABLE_WORD[i.table] ?? k("Item"));
const day = (iso: string, locale: string) => new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
