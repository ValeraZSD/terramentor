import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { settingTargetId } from '../../utils/settingTarget';
import { RotateCcw, Trash2 } from 'lucide-react';
import { useStore } from '../../store';
import { announce } from '../../utils/a11y';
import { api } from '../../api';
import type { DeletedItem } from '../../types';
import { k } from '../../i18n';
import { dayLabel } from '../../utils/locale';
import ActionLine, { ACTION_LINE_TEXT } from '../ui/ActionLine';
import { Button } from '../ui/Button';
import { useReloadOnReturn } from '../LoadFailed';
import { SettingNote } from '../ui/SettingRow';

const KIND_LABEL: Record<DeletedItem['kind'], string> = {
    course: k("Course"), deck: k("Deck"), topic: k("Topic"), note: k("Note"), link: k("Link"), card: k("Card"), quiz: k("Quiz"),
};
/** A picture's cards deleted in one go are one row, named by the picture's title. */
const kindOf = (item: DeletedItem, tr: TFunction) => item.cards ? tr("{{count}} cards from a picture", { count: item.cards }) : tr(KIND_LABEL[item.kind]);

/** Rows drawn before "Show all": a deleted card is one row each, and there can be hundreds. */
const FIRST = 20;

/**
 * Settings → Library & about → Recently deleted. A delete anywhere in the app
 * keeps the row (server/softDelete.js); here the learner brings it back, with
 * everything that went with it, or empties the list for good.
 */
export default function RecentlyDeletedSection({ active }: { active: boolean }) {
    const { t: tr } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const showConfirm = useStore(s => s.showConfirm);
    const loadProjects = useStore(s => s.loadProjects);
    const [items, setItems] = useState<DeletedItem[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [all, setAll] = useState(false);
    const [restoring, setRestoring] = useState<string | null>(null);
    const [emptying, setEmptying] = useState(false);

    const [reading, setReading] = useState(false);
    /** Only the latest read speaks: an older one failing after a newer one came
     *  back would grey Restore and Empty over a list that is there. */
    const readSeq = useRef(0);
    const load = useCallback(async () => {
        const mine = ++readSeq.current;
        setReading(true);
        try {
            const { items: list } = await api.listDeleted();
            if (mine !== readSeq.current) return;
            setItems(list);
            setFailed(false);
        } catch {
            if (mine === readSeq.current) setFailed(true);
        } finally {
            if (mine === readSeq.current) setReading(false);
        }
    }, []);
    // Read each time the section is opened: something may have been deleted since.
    useEffect(() => { if (active) void load(); }, [active, load]);
    // A read the computer never answered is asked again when it does; one
    // still out at the return is asked again if it then fails.
    useReloadOnReturn(active && failed, load, reading);

    const restore = async (item: DeletedItem) => {
        const key = `${item.table}:${item.id}`;
        setRestoring(key);
        try {
            await api.restoreDeleted(item.table, item.id);
            addToast('success', tr("Restored “{{title}}”", { title: item.title || kindOf(item, tr) }));
            await Promise.all([load(), loadProjects({ silent: true })]);
        } catch (e: any) {
            addToast('error', tr("Could not restore “{{title}}”", { title: item.title || kindOf(item, tr) }),
                e?.data?.code === 'parent_deleted' ? tr("What it was in is deleted too. Restore that first.") : e?.message);
            void load();
        } finally {
            setRestoring(null);
        }
    };

    const empty = async () => {
        if (!items?.length) return;
        if (!(await showConfirm({
            title: tr("Empty Recently deleted?"),
            message: tr("{{count}} items are removed for good, with everything in them. This cannot be undone.", { count: items.length }),
            confirmLabel: tr("Empty"),
            variant: 'danger',
        }))) return;
        setEmptying(true);
        try {
            // The list is newest first: nothing deleted after what was shown goes.
            await api.emptyDeleted(items[0].deletedAt);
            announce(tr("Nothing deleted"));
            await load();
        } catch (e: any) {
            addToast('error', tr("Could not empty Recently deleted"), e?.message);
        } finally {
            setEmptying(false);
        }
    };

    const shown = items ? (all ? items : items.slice(0, FIRST)) : [];
    return (
        <section id={settingTargetId('recently-deleted')}>
            <div className="mb-2 px-1">
                <SettingNote>
                    {tr("What you delete stays here, with everything in it, until you empty this list.")}
                </SettingNote>
            </div>
            <div className="bg-surface rounded-xl shadow-sm">
                {shown.length > 0 && (
                    <ul className="divide-y divide-hairline">
                        {shown.map(item => {
                            const key = `${item.table}:${item.id}`;
                            return (
                                <li key={key} className="flex items-center gap-4 px-4 py-3">
                                    <div className="min-w-0 flex-1">
                                        <p className="break-words font-medium text-strong">
                                            {item.title || kindOf(item, tr)}
                                        </p>
                                        <p className="text-sm text-muted">
                                            {[item.title || !item.cards ? kindOf(item, tr) : null, item.projectName, tr("Deleted {{date}}", { date: dayLabel(item.deletedAt) })]
                                                .filter(Boolean).join(' · ')}
                                        </p>
                                    </div>
                                    <Button
                                        className="shrink-0"
                                        busy={restoring === key}
                                        disabled={failed || emptying || (restoring !== null && restoring !== key)}
                                        onClick={() => void restore(item)}
                                        icon={<RotateCcw className="w-4 h-4" aria-hidden="true" />}
                                    >
                                        {tr("Restore")}
                                    </Button>
                                </li>
                            );
                        })}
                    </ul>
                )}
                {items && items.length > FIRST && !all && (
                    <div className="border-t border-hairline px-4 py-2">
                        <Button variant="quiet" size="sm" onClick={() => setAll(true)}>
                            {tr("Show all")}
                        </Button>
                    </div>
                )}
                {/* The same foot as the records below: what is here on the left, the one action on the right. */}
                <div className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 ${shown.length ? 'border-t border-hairline' : ''}`}>
                    <p className={`${ACTION_LINE_TEXT} text-sm text-muted`}>
                        {failed ? tr("Could not load this view")
                            : items === null ? tr("Checking…")
                                : items.length === 0 ? tr("Nothing deleted")
                                    : tr("{{count}} deleted items", { count: items.length })}
                    </p>
                    <ActionLine>
                        <Button
                            variant="danger"
                            busy={emptying}
                            disabled={failed || !items?.length || restoring !== null}
                            onClick={() => void empty()}
                            icon={<Trash2 className="w-4 h-4" aria-hidden="true" />}
                        >
                            {tr("Empty")}
                        </Button>
                    </ActionLine>
                </div>
            </div>
        </section>
    );
}
