import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight } from 'lucide-react';
import { api } from '../../api';
import { Button } from '../ui/Button';
import RecordDialog from './RecordDialog';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { uiLocale } from '../../utils/locale';
import type { LivePastSession } from './liveTypes';

const NO_BREAK = String.fromCharCode(160);

// From this width (rem, so larger text counts) the button carries its words beside the date and
// the cost; below it the longest ones (French) would squeeze the date, so it is a chevron.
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

/** The past sessions, read once `active` (the panel is shown); none until read, or when the read fails.
 *  `switchRefused`, `recordRefused`: this server refuses the Labs switch, or the one that keeps
 *  records (false until read). */
export function usePastSessions(active: boolean) {
    const [sessions, setSessions] = useState<LivePastSession[]>([]);
    const [switchRefused, setSwitchRefused] = useState(false);
    const [recordRefused, setRecordRefused] = useState(false);
    useEffect(() => {
        if (!active) return;
        let gone = false;
        api.liveHistory().then((h) => { if (!gone) { setSessions(h.sessions); setSwitchRefused(h.switchRefused); setRecordRefused(h.recordRefused); } }).catch(() => { });
        return () => { gone = true; };
    }, [active]);
    /** Session `id` no longer has a record. */
    const recordGone = useCallback((id: number) => setSessions(list => list.map(s => (s.id === id ? { ...s, recorded: false } : s))), []);
    return { sessions, switchRefused, recordRefused, recordGone };
}

/**
 * The past sessions of the screen teacher and of spoken talks, newest first: when, how long, how many replies and marks,
 * and what each cost on the learner's Gemini key at Google's prices (server/live/history.js).
 * Shown under the Labs switch once there is one (mount it with at least one: the list is measured).
 */
export default function PastSessions({ sessions, onRecordGone }: { sessions: LivePastSession[]; onRecordGone: (id: number) => void }) {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    const usd = useUsd();
    const [open, setOpen] = useState<LivePastSession | null>(null);

    // The box around the list, not the list: the list's own width changes with its scrollbar,
    // which the button's shape can bring in and take away.
    const boxRef = useRef<HTMLDivElement>(null);
    const headingRef = useRef<HTMLHeadingElement>(null);
    const px = useElementWidth(boxRef);
    const words = px >= WORDS_REM * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);

    // A deleted record takes its row's button with it, and the focus that was on it or was to go
    // back to it: that goes to the list's heading instead of the top of the page.
    const focusHeading = useRef(false);
    useEffect(() => {
        if (!focusHeading.current) return;
        focusHeading.current = false;
        const lost = !document.activeElement || document.activeElement === document.body;
        if (!open && lost) headingRef.current?.focus({ preventScroll: true });
    }, [open, sessions]);

    return (
        <div ref={boxRef}>
            <h3 ref={headingRef} tabIndex={-1} className="mb-1 text-sm font-semibold text-normal outline-none">{t("Past sessions")}</h3>
            <ul className="grid max-h-72 grid-cols-[minmax(0,1fr)_auto_auto] divide-y divide-line overflow-y-auto">
                {sessions.map((s) => {
                    const minutes = Math.round(s.liveMs / 60000);
                    const length = s.liveMs < 60000 ? t("under a minute") : t("{{n}} min", { n: fmt(minutes) });
                    const parts = [length, t("{{n}} replies", { count: s.replies, n: fmt(s.replies) })];
                    if (s.mode === 'talk') parts.unshift(t("Talk with the tutor"));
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
                                    {/* One element in both shapes, so focus stays on it when the width changes. */}
                                    <Button size="sm" variant="neutral" className={words ? undefined : 'touch:min-w-11'} aria-label={`${t("Open record")}, ${when(s.startedAt)}`} title={words ? undefined : t("Open record")} onClick={() => setOpen(s)}>
                                        {words ? t("Open record") : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                                    </Button>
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
                    onDeleted={() => {
                        focusHeading.current = true;
                        onRecordGone(open.id);
                        setOpen(o => (o?.id === open.id ? null : o));
                    }}
                />
            )}
        </div>
    );
}
