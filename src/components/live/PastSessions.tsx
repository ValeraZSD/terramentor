import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight } from 'lucide-react';
import { api } from '../../api';
import { Button, IconButton } from '../ui/Button';
import RecordDialog from './RecordDialog';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { uiLocale } from '../../utils/locale';
import type { LivePastSession } from './liveTypes';

const NO_BREAK = String.fromCharCode(160);

// From this width (rem, so larger text counts) the button's words fit beside the date and the
// cost in every language (the French ones are the longest); below it the button is a chevron.
const WORDS_REM = 28;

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
 * Shown under the Labs switch once there is one (mount it with at least one: the list is measured).
 */
export default function PastSessions({ sessions, onRecordGone }: { sessions: LivePastSession[]; onRecordGone: (id: number) => void }) {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    const usd = useUsd();
    const [open, setOpen] = useState<LivePastSession | null>(null);

    const listRef = useRef<HTMLUListElement>(null);
    const px = useElementWidth(listRef);
    const words = px >= WORDS_REM * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);

    return (
        <div>
            <h3 className="mb-1 text-sm font-semibold text-normal">{t("Past sessions")}</h3>
            <ul ref={listRef} className="grid max-h-72 grid-cols-[minmax(0,1fr)_auto_auto] divide-y divide-line overflow-y-auto">
                {sessions.map((s) => {
                    const minutes = Math.round(s.liveMs / 60000);
                    const length = s.liveMs < 60000 ? t("under a minute") : t("{{n}} min", { n: fmt(minutes) });
                    const parts = [length, t("{{n}} replies", { count: s.replies, n: fmt(s.replies) })];
                    if (s.marks > 0) parts.push(t("{{n}} marks", { count: s.marks, n: fmt(s.marks) }));
                    // The cost and the button beside the date and counts, each in a column every row
                    // shares, so the costs line up whether or not a session kept a record.
                    return (
                        <li key={s.id} className="col-span-3 grid grid-cols-subgrid items-center py-2">
                            <div className="min-w-0">
                                <p className="text-sm text-strong">{when(s.startedAt)}</p>
                                <p className="text-sm text-muted">{parts.join(' · ')}</p>
                            </div>
                            <p className="ps-3 text-end text-sm tabular-nums text-strong">{usd(s.usd)}</p>
                            {s.recorded && (
                                <div className="flex justify-end ps-3">
                                    {words
                                        ? <Button size="sm" variant="neutral" onClick={() => setOpen(s)}>{t("Open record")}</Button>
                                        : <IconButton size="sm" variant="neutral" label={t("Open record")} icon={<ChevronRight className="h-4 w-4" aria-hidden="true" />} onClick={() => setOpen(s)} />}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
            <p className="mt-1 text-sm text-muted">{t("Costs are worked out from Google's prices. Your Google bill is the exact figure.")}</p>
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
