import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { api } from '../../api';
import Modal from '../Modal';
import { Button } from '../ui/Button';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useStore } from '../../store';
import MarksLayer from './MarksLayer';
import type { LiveHelpLevel, LiveMark, LiveRecordEntry } from './liveTypes';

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
        case 'missed': return typeof x.what === 'string';
        case 'clear': case 'look': case 'state': case 'cut': return true;
        default: return false;
    }
}

/** The marks drawn on picture `n` at `i`: those made before the record's next picture that name it. One that names none (an older record, or a picture there was no room for) stays in words. */
function marksOn(entries: LiveRecordEntry[], i: number, n: number): LiveMark[] {
    const marks: LiveMark[] = [];
    for (let k = i + 1; k < entries.length; k++) {
        const e = entries[k];
        if (e.kind === 'picture') break;
        if (e.kind === 'mark' && e.n === n) marks.push(e.mark);
    }
    return marks;
}

/** The window as the teacher saw it, with the marks it made there. */
function RecordPicture({ src, marks }: { src: string; marks: LiveMark[] }) {
    const { t } = useTranslation();
    const box = useRef<HTMLDivElement>(null);
    const width = useElementWidth(box);
    // Height over width, known once the picture has loaded.
    const [shape, setShape] = useState(0);
    return (
        <div className="overflow-hidden rounded-lg border border-line">
            <div ref={box} className="relative">
                <img src={src} alt={t("The window as the teacher saw it")} loading="lazy" decoding="async" className="block w-full"
                    onLoad={(e) => { const i = e.currentTarget; if (i.naturalWidth) setShape(i.naturalHeight / i.naturalWidth); }} />
                {shape > 0 && <MarksLayer marks={marks} width={width} height={width * shape} still />}
            </div>
        </div>
    );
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
    const showConfirm = useStore(s => s.showConfirm);
    const [entries, setEntries] = useState<LiveRecordEntry[] | null>(null);
    const [failed, setFailed] = useState(false);
    // Bumped by Try again, so the same record is asked for once more.
    const [asked, setAsked] = useState(0);
    const [deleting, setDeleting] = useState(false);
    const [deleteFailed, setDeleteFailed] = useState(false);

    useEffect(() => {
        let gone = false;
        setFailed(false);
        // A record file that is not a list of entries reads as failed, so it can still be deleted.
        api.liveRecord(id).then((r) => {
            if (gone) return;
            if (Array.isArray(r?.entries)) setEntries(r.entries.filter(readable));
            else setFailed(true);
        }).catch(() => { if (!gone) setFailed(true); });
        return () => { gone = true; };
    }, [id, asked]);

    const levelName = (l: LiveHelpLevel) => (l === 'ask' ? t("Only when I ask") : l === 'coach' ? t("Coach me") : t("When I'm stuck"));
    const markName = (k: string) => (k === 'point' ? t("a dot") : k === 'ring' ? t("a ring") : k === 'arrow' ? t("an arrow") : k === 'label' ? t("a caption") : k === 'sketch' ? t("a sketch") : k);

    const remove = async () => {
        const sure = await showConfirm({
            title: t("Delete this record"),
            message: t("This cannot be undone."),
            confirmLabel: t("Delete"),
            variant: 'danger',
        });
        if (!sure) return;
        setDeleting(true);
        setDeleteFailed(false);
        try { await api.liveRecordDelete(id); onDeleted(); }
        catch { setDeleteFailed(true); setDeleting(false); }
    };

    const line = (e: LiveRecordEntry, i: number, all: LiveRecordEntry[]): React.ReactNode => {
        switch (e.kind) {
            case 'you': return <p className="text-secondary"><span className="font-semibold">{t("You")}: </span>{e.text}</p>;
            case 'teacher': return <p className="text-strong"><span className="font-semibold">{t("Teacher")}: </span>{e.text}</p>;
            case 'picture': return <RecordPicture src={api.liveRecordPicture(id, e.n)} marks={marksOn(all, i, e.n)} />;
            case 'missed': return <p className="text-muted">{t("Did not find: {{what}}", { what: e.what })}</p>;
            case 'cut': return <p className="text-muted">{t("Interrupted")}</p>;
            case 'mark': return <p className="text-normal">{e.mark.kind === 'sketch' ? t("Sketched: {{what}}", { what: e.mark.why || markName('sketch') }) : t("Marked: {{what}}", { what: e.mark.why || e.mark.text || markName(e.mark.kind) })}</p>;
            case 'clear': return <p className="text-muted">{t("Cleared its marks")}</p>;
            case 'note': return <p className="text-normal">{t("Noted: {{text}}", { text: e.text })}</p>;
            case 'look': return <p className="text-muted">{t("Looked closer at part of the window")}</p>;
            case 'state':
                if (e.level) return <p className="text-muted">{t("Speaks up: {{level}}", { level: levelName(e.level) })}</p>;
                if (e.state === 'paused' && e.why === 'limit') return <p className="text-muted">{t("Paused at your spending limit")}</p>;
                if (e.state === 'paused') return <p className="text-muted">{t("Paused")}</p>;
                if (e.state === 'live') return <p className="text-muted">{t("Resumed")}</p>;
                if (e.state === 'ended' && e.why === 'teacher') return <p className="text-muted">{t("The teacher ended the session")}</p>;
                if (e.state === 'ended') return <p className="text-muted">{t("Ended")}</p>;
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
                    {/* Not opened, trying again is what helps; the cross closes it. */}
                    {failed
                        ? <Button variant="primary" onClick={() => setAsked(n => n + 1)}>{t("Try again")}</Button>
                        : <Button variant="primary" onClick={onClose}>{t("Close")}</Button>}
                </>
            )}
        >
            {deleteFailed && <p role="alert" className="mb-3 text-sm text-warning">{t("The record wasn't deleted. Try again.")}</p>}
            {failed ? (
                <p role="alert" className="py-10 text-center text-secondary">{t("This record couldn't be opened.")}</p>
            ) : !entries ? (
                <div className="flex flex-col items-center gap-3 py-10 text-muted" aria-busy="true">
                    <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
                    <p>{t("Opening the record")}</p>
                </div>
            ) : (
                <ol className="space-y-3 text-sm">
                    {entries.map((e, i) => {
                        const content = line(e, i, entries);
                        return content ? (
                            <li key={i} className="flex gap-3">
                                <span className="w-10 shrink-0 pt-px text-end tabular-nums text-muted">{at(e.t)}</span>
                                <div className="min-w-0 flex-1">{content}</div>
                            </li>
                        ) : null;
                    })}
                </ol>
            )}
        </Modal>
    );
}
