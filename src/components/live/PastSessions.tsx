import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { Button } from '../ui/Button';
import RecordDialog from './RecordDialog';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { uiLocale } from '../../utils/locale';
import type { LivePastSession } from './liveTypes';

const NO_BREAK = String.fromCharCode(160);

/** "USD 0.12", in the reader's number style; the cost of a session is a few cents, so two decimals. */
export function useUsd() {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    // The currency and its amount stay on one line.
    return (usd: number) => t("USD {{amount}}", { amount: fmt(usd, { decimals: 2 }) }).replace(/ /g, NO_BREAK);
}

/** "19 Dec 2026, 14:03" (or "Dec 19, 2026, 3:02 PM") in the interface language. */
function when(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat(uiLocale(), { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(d);
}

/** The past sessions, read once `active` (the panel is shown); none until read, or when the read fails. */
export function usePastSessions(active: boolean) {
    const [sessions, setSessions] = useState<LivePastSession[]>([]);
    useEffect(() => {
        if (!active) return;
        let gone = false;
        api.liveHistory().then((h) => { if (!gone) setSessions(h.sessions); }).catch(() => { });
        return () => { gone = true; };
    }, [active]);
    /** Session `id` no longer has a record. */
    const recordGone = useCallback((id: number) => setSessions(list => list.map(s => (s.id === id ? { ...s, recorded: false } : s))), []);
    return { sessions, recordGone };
}

/**
 * The screen teacher's past sessions, newest first: when, how long, how many replies and marks,
 * and what each cost on the learner's Gemini key at Google's prices (server/live/history.js).
 * Shown under the Labs switch once there is one.
 */
export default function PastSessions({ sessions, onRecordGone }: { sessions: LivePastSession[]; onRecordGone: (id: number) => void }) {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    const usd = useUsd();
    const [open, setOpen] = useState<LivePastSession | null>(null);

    if (sessions.length === 0) return null;
    return (
        <div>
            <h3 className="mb-1 text-sm font-semibold text-slate-700 dark:text-slate-200">{t("Past sessions")}</h3>
            <ul className="max-h-72 divide-y divide-slate-200 overflow-y-auto dark:divide-slate-700">
                {sessions.map((s) => {
                    const minutes = Math.round(s.liveMs / 60000);
                    const length = s.liveMs < 60000 ? t("under a minute") : t("{{n}} min", { n: fmt(minutes) });
                    const parts = [length, t("{{n}} replies", { count: s.replies, n: fmt(s.replies) })];
                    if (s.marks > 0) parts.push(t("{{n}} marks", { count: s.marks, n: fmt(s.marks) }));
                    // The date and the cost on one line, the counts under it; the record's button
                    // sits beside the counts, or under them where the panel is narrow.
                    return (
                        <li key={s.id} className="py-2">
                            <div className="flex items-baseline justify-between gap-3">
                                <p className="min-w-0 text-sm text-slate-800 dark:text-slate-100">{when(s.startedAt)}</p>
                                <p className="shrink-0 text-sm tabular-nums text-slate-800 dark:text-slate-100">{usd(s.usd)}</p>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                                <p className="text-sm text-slate-600 dark:text-slate-400">{parts.join(' · ')}</p>
                                {s.recorded && <Button size="sm" variant="neutral" onClick={() => setOpen(s)}>{t("Open record")}</Button>}
                            </div>
                        </li>
                    );
                })}
            </ul>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{t("Costs are worked out from Google's prices. Your Google bill is the exact figure.")}</p>
            {open && (
                <RecordDialog
                    id={open.id}
                    title={t("Session of {{when}}", { when: when(open.startedAt) })}
                    onClose={() => setOpen(null)}
                    // A deletion that ends after its dialog was closed and another record opened leaves that one open.
                    onDeleted={() => { onRecordGone(open.id); setOpen(o => (o?.id === open.id ? null : o)); }}
                />
            )}
        </div>
    );
}
