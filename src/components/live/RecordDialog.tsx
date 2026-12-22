import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { api } from '../../api';
import Modal from '../Modal';
import { Button } from '../ui/Button';
import type { LiveHelpLevel, LiveRecordEntry } from './liveTypes';

/** "1:05" from the session's start. */
function at(ms: number): string {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** An entry this dialog can draw; anything else in a damaged record file is skipped. */
function readable(e: unknown): e is LiveRecordEntry {
    if (!e || typeof e !== 'object') return false;
    const x = e as Record<string, unknown>;
    if (typeof x.t !== 'number' || !Number.isFinite(x.t)) return false;
    const words = (v: unknown) => v === undefined || v === null || typeof v === 'string';
    switch (x.kind) {
        case 'you': case 'teacher': case 'note': return typeof x.text === 'string';
        case 'picture': return Number.isInteger(x.n);
        case 'mark': {
            const m = x.mark as Record<string, unknown> | null;
            return !!m && typeof m === 'object' && words(m.why) && words(m.text) && typeof m.kind === 'string';
        }
        case 'clear': case 'look': case 'state': return true;
        default: return false;
    }
}

/**
 * One kept record of a screen-teacher session (server/live/record.js), read top to bottom: what
 * each side said, the window as the teacher saw it at each reply, its marks and other tools, and
 * the pauses. Delete removes the record; the session stays in the list with its cost.
 */
export default function RecordDialog({ id, title, onClose, onDeleted }: {
    id: number;
    title: string;
    onClose: () => void;
    onDeleted: () => void;
}) {
    const { t } = useTranslation();
    const [entries, setEntries] = useState<LiveRecordEntry[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [deleteFailed, setDeleteFailed] = useState(false);

    useEffect(() => {
        let gone = false;
        // A record file that is not a list of entries reads as failed, so it can still be deleted.
        api.liveRecord(id).then((r) => {
            if (gone) return;
            if (Array.isArray(r?.entries)) setEntries(r.entries.filter(readable));
            else setFailed(true);
        }).catch(() => { if (!gone) setFailed(true); });
        return () => { gone = true; };
    }, [id]);

    const levelName = (l: LiveHelpLevel) => (l === 'ask' ? t("Only when I ask") : l === 'coach' ? t("Coach me") : t("When I'm stuck"));
    const markName = (k: string) => (k === 'point' ? t("a dot") : k === 'ring' ? t("a ring") : k === 'arrow' ? t("an arrow") : k === 'label' ? t("a caption") : k);

    const remove = async () => {
        setDeleting(true);
        setDeleteFailed(false);
        try { await api.liveRecordDelete(id); onDeleted(); }
        catch { setDeleteFailed(true); setDeleting(false); }
    };

    const line = (e: LiveRecordEntry): React.ReactNode => {
        switch (e.kind) {
            case 'you': return <p className="text-slate-600 dark:text-slate-300"><span className="font-semibold">{t("You")}: </span>{e.text}</p>;
            case 'teacher': return <p className="text-slate-900 dark:text-slate-100"><span className="font-semibold">{t("Teacher")}: </span>{e.text}</p>;
            case 'picture': return (
                <img src={api.liveRecordPicture(id, e.n)} alt={t("The window as the teacher saw it")} loading="lazy" decoding="async"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700" />
            );
            case 'mark': return <p className="text-slate-700 dark:text-slate-300">{t("Marked: {{what}}", { what: e.mark.why || e.mark.text || markName(e.mark.kind) })}</p>;
            case 'clear': return <p className="text-slate-600 dark:text-slate-400">{t("Cleared its marks")}</p>;
            case 'note': return <p className="text-slate-700 dark:text-slate-300">{t("Noted: {{text}}", { text: e.text })}</p>;
            case 'look': return <p className="text-slate-600 dark:text-slate-400">{t("Looked closer at part of the window")}</p>;
            case 'state':
                if (e.level) return <p className="text-slate-600 dark:text-slate-400">{t("Speaks up: {{level}}", { level: levelName(e.level) })}</p>;
                if (e.state === 'paused') return <p className="text-slate-600 dark:text-slate-400">{t("Paused")}</p>;
                if (e.state === 'live') return <p className="text-slate-600 dark:text-slate-400">{t("Resumed")}</p>;
                if (e.state === 'ended') return <p className="text-slate-600 dark:text-slate-400">{t("Ended")}</p>;
                return null;
        }
    };

    return (
        <Modal
            isOpen
            onClose={onClose}
            title={title}
            maxWidth="max-w-2xl"
            footer={(
                <>
                    <Button variant="neutral" busy={deleting} disabled={!entries && !failed} onClick={() => void remove()}>{t("Delete this record")}</Button>
                    <Button variant="primary" onClick={onClose}>{t("Close")}</Button>
                </>
            )}
        >
            {deleteFailed && <p role="alert" className="mb-3 text-sm text-red-700 dark:text-red-300">{t("The record was not deleted. Try again.")}</p>}
            {failed ? (
                <p className="py-10 text-center text-slate-600 dark:text-slate-400">{t("This record could not be opened.")}</p>
            ) : !entries ? (
                <div className="flex flex-col items-center gap-3 py-10 text-slate-600 dark:text-slate-400" aria-busy="true">
                    <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
                    <p>{t("Opening the record")}</p>
                </div>
            ) : (
                <ol className="space-y-3 text-sm">
                    {entries.map((e, i) => {
                        const content = line(e);
                        return content ? (
                            <li key={i} className="flex gap-3">
                                <span className="w-10 shrink-0 pt-px text-end tabular-nums text-slate-500 dark:text-slate-400">{at(e.t)}</span>
                                <div className="min-w-0 flex-1">{content}</div>
                            </li>
                        ) : null;
                    })}
                </ol>
            )}
        </Modal>
    );
}
