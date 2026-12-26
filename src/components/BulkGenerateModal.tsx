import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { api } from '../api';
import type { BulkCandidate, BulkJobStatus, BulkKind } from '../types';
import { todayStr } from '../utils/tree';
import { durationParts } from '../utils/taskPlace';
import { serverText } from '../utils/serverText';
import { failureText, plainReason } from '../utils/failureText';
import { useTapGuard } from '../hooks/useTapGuard';
import {
    AlertTriangle, CheckCircle2, ChevronDown, Layers, Loader2, Pause, Search,
    ShieldCheck, X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import Checkbox from './Checkbox';
import { Button, IconButton } from './ui/Button';
import { SegmentedControl } from './ui/SegmentedControl';
import ProgressBar from './ui/ProgressBar';
import { SHEET_OVERLAY, SHEET_PANEL } from './ui/Dialog';
import OwnLine from './ui/OwnLine';

/**
 * "Make me the material for all of this" — the exam-week button.
 *
 * Three things shape the design.
 *
 *  1. THE KINDS ARE NOT PEERS. A node's saved questions ARE its mastery check
 *     bank (`MasteryGateModal` reads every non-ghost question the node owns and
 *     only generates when it finds none), so generating questions pre-loads the
 *     one assessment that decides whether a topic counts as proven, sized to
 *     clear the gate. It is called a mastery check here, not a "Quiz", and the
 *     card says what it unlocks: the gate opens instantly instead of generating
 *     while you wait.
 *  2. A FLAT LIST OF LEAVES IS NOT A CHOICE. Real curricula name half their
 *     leaves "Introduction", so the picker groups by top-level section with a
 *     select-the-whole-section control and a search box. "Everything in
 *     Electricity and Magnetism" is one tap, which is what a learner actually
 *     means by "generate for this phase".
 *  3. THE COST IS STATED IN WHAT WILL HAPPEN, NOT IN MINUTES. The job pauses
 *     whenever the assistant is used, so a duration is a promise the app cannot
 *     keep. The footer says how many topics and how many generations, and that
 *     it runs in the background. The live "~x left" reads the run in progress,
 *     for someone who has already pressed the button.
 *
 * Once running, the job belongs to the server: closing this dialog, navigating
 * away or reloading changes nothing, and material is committed topic by topic.
 */

type Preset = 'open' | 'overdue' | 'missing' | 'all' | 'none';

/** How often a live run is asked for its progress, and the longest wait between
 *  two asks after a poll failed. */
const POLL_MS = 1500;
const POLL_RETRY_MAX_MS = 15000;

const QUESTION_CHOICES = [6, 10, 15];
const CARD_CHOICES = [5, 10, 15];

/** "~4 min" / "~1 h 10 min" — never seconds, which imply a precision we lack.
 *  The ETA is rounded to whole minutes and then written by `durationParts`, so
 *  the units are the translated ones. */
function etaParts(ms: number) {
    return durationParts(Math.max(1, Math.round(ms / 60000)) * 60000);
}

const isOpen = (c: BulkCandidate) => c.status !== 'completed' && c.status !== 'skipped';

export default function BulkGenerateModal({ projectId, onClose }: { projectId: number; onClose: () => void }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [candidates, setCandidates] = useState<BulkCandidate[] | null>(null);
    const [max, setMax] = useState(60);
    const [selected, setSelected] = useState<Set<number>>(new Set());
    const [kinds, setKinds] = useState<BulkKind[]>(['flashcards', 'mastery_check']);
    const [questionCount, setQuestionCount] = useState(10);
    const [cardCount, setCardCount] = useState(10);
    const [skipExisting, setSkipExisting] = useState(true);
    const [query, setQuery] = useState('');
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
    const [job, setJob] = useState<BulkJobStatus | null>(null);
    const [starting, setStarting] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [capped, setCapped] = useState(false);
    // `Modal`'s contract: focus in and back, Tab kept inside, Escape (it had
    // none), the counted scroll lock.
    const dialogRef = useRef<HTMLDivElement>(null);
    useDialogFocus(true, dialogRef, { onEscape: () => onClose() });
    // A backdrop TAP, not any click that lands there: a selection dragged out
    // of the search box lifts over the backdrop (see `Modal`).
    const backdrop = useTapGuard(onClose, true);
    // Bumped when a run ends, so the list is read again: the rows it wrote
    // material for no longer count as missing, and the topics past the cap of
    // one pass become reachable without closing the dialog.
    const [reload, setReload] = useState(0);
    // Whether the last poll saw a run in progress. A ref, so a run that ends
    // between two polls (or before the first) still triggers the re-read, and
    // the poll effect restarting does not forget it.
    const wasRunning = useRef(false);
    // The picker has been given its opening selection once; a re-read after
    // that keeps what the learner lined up.
    const opened = useRef(false);

    const today = todayStr();

    useEffect(() => {
        let alive = true;
        api.getBulkCandidates(projectId)
            .then(res => {
                if (!alive) return;
                setLoadError(null);
                setCandidates(res.candidates);
                setMax(res.max);
                // Default = still-open topics that are actually missing something.
                // Selecting work already done is how a learner spends twenty
                // minutes of GPU time on nothing.
                const want = res.candidates.filter(c => isOpen(c) && (!c.gateReady || c.flashcards === 0));
                if (!opened.current) {
                    opened.current = true;
                    setSelected(new Set(want.slice(0, res.max).map(c => c.nodeId)));
                    setCapped(want.length > res.max);
                } else {
                    // The run just written material for some rows: drop those
                    // from the learner's picks, keep the rest as they were.
                    const missing = new Set(want.map(c => c.nodeId));
                    setSelected(prev => new Set([...prev].filter(id => missing.has(id))));
                }
            })
            .catch(e => { if (alive) setLoadError(failureText(e, t("That did not go through. Try again."))); });
        return () => { alive = false; };
    }, [projectId, reload]);

    // Poll the server's job while one is live. The job is server-owned, so this
    // also picks up a run started before this dialog was even opened.
    useEffect(() => {
        let alive = true;
        let timer: number | undefined;
        let retryMs = POLL_MS;
        const tick = async () => {
            try {
                const status = await api.getBulkStatus();
                if (!alive) return;
                retryMs = POLL_MS;
                setJob(status);
                const isRunning = status?.status === 'running';
                if (wasRunning.current && !isRunning) setReload(n => n + 1);
                wasRunning.current = isRunning;
                if (isRunning) timer = window.setTimeout(tick, POLL_MS);
            } catch {
                // A dropped request or a restarting server must not freeze the
                // run panel on its last number: ask again, a little later each
                // time, for as long as the dialog is open.
                if (!alive) return;
                timer = window.setTimeout(tick, retryMs);
                retryMs = Math.min(retryMs * 2, POLL_RETRY_MAX_MS);
            }
        };
        void tick();
        return () => { alive = false; if (timer) window.clearTimeout(timer); };
    }, [starting]);

    /** Does this topic still need the currently-chosen kinds? Mirrors `needsKind`. */
    const needs = useCallback((c: BulkCandidate) =>
        kinds.some(k => k === 'mastery_check' ? !c.gateReady : c.flashcards === 0), [kinds]);

    const applyPreset = useCallback((preset: Preset) => {
        if (!candidates) return;
        const pick = (fn: (c: BulkCandidate) => boolean) => {
            const hits = candidates.filter(fn);
            setCapped(hits.length > max);
            return new Set(hits.slice(0, max).map(c => c.nodeId));
        };
        if (preset === 'none') { setCapped(false); setSelected(new Set()); }
        else if (preset === 'all') setSelected(pick(() => true));
        else if (preset === 'open') setSelected(pick(isOpen));
        else if (preset === 'missing') setSelected(pick(c => isOpen(c) && needs(c)));
        else setSelected(pick(c => !!c.scheduledEnd && c.scheduledEnd <= today && isOpen(c)));
    }, [candidates, max, today, needs]);

    const toggle = (nodeId: number) => {
        // A tick past the cap is refused, and the "At most …" line is what
        // says why: without it the box just does not tick.
        if (!selected.has(nodeId) && selected.size >= max) { setCapped(true); return; }
        setSelected(prev => {
            const next = new Set(prev);
            if (next.has(nodeId)) next.delete(nodeId);
            else next.add(nodeId);
            return next;
        });
    };

    /** The section checkbox: all of its rows, as many as the cap leaves room for. */
    const toggleSection = (rows: BulkCandidate[], allOn: boolean) => {
        const next = new Set(selected);
        if (allOn) rows.forEach(r => next.delete(r.nodeId));
        else rows.forEach(r => { if (next.size < max) next.add(r.nodeId); });
        if (!allOn && rows.some(r => !next.has(r.nodeId))) setCapped(true);
        setSelected(next);
    };

    /** Rows that survive the search box, grouped under their top-level section. */
    const groups = useMemo<Array<[string, BulkCandidate[]]>>(() => {
        if (!candidates) return [];
        const q = query.trim().toLowerCase();
        const rows = q
            ? candidates.filter(c => `${c.title} ${c.path}`.toLowerCase().includes(q))
            : candidates;
        const bySection = new Map<string, BulkCandidate[]>();
        for (const c of rows) {
            const key = c.section || t("Topics");
            if (!bySection.has(key)) bySection.set(key, []);
            bySection.get(key)!.push(c);
        }
        return [...bySection.entries()];
    }, [candidates, query, t]);

    // The honest cost of pressing the button: one model call per topic per
    // kind, minus whatever "only what's missing" takes off. Counted, not timed.
    const plan = useMemo(() => {
        if (!candidates) return { topics: 0, calls: 0, skipped: 0 };
        let calls = 0, topics = 0, skipped = 0;
        for (const c of candidates) {
            if (!selected.has(c.nodeId)) continue;
            const todo = kinds.filter(k => !skipExisting || (k === 'mastery_check' ? !c.gateReady : c.flashcards === 0));
            if (!todo.length) { skipped++; continue; }
            topics++;
            calls += todo.length;
        }
        return { topics, calls, skipped };
    }, [candidates, selected, kinds, skipExisting]);

    const running = job?.status === 'running';

    const start = async () => {
        setStarting(true);
        try {
            const status = await api.startBulkGeneration({
                projectId, nodeIds: [...selected], kinds, questionCount, cardCount, skipExisting,
            });
            setJob(status);
            wasRunning.current = status?.status === 'running';
            addToast('info', t("Generating study material"),
                t("It runs in the background and pauses whenever you use the assistant. You can close this."));
        } catch (e: any) {
            addToast('error', t("Could not start"), e.message);
        } finally {
            setStarting(false);
        }
    };

    const cancel = async () => {
        try {
            await api.cancelBulkGeneration();
            addToast('info', t("Stopped"), t("Everything generated so far is saved."));
        } catch (e: any) {
            addToast('error', t("Could not stop it"), e.message);
        }
    };

    const toggleKind = (k: BulkKind) => setKinds(prev =>
        prev.includes(k) ? prev.filter(x => x !== k) : [...prev, k]);

    return (
        <div
            className={`fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 ${SHEET_OVERLAY}`}
            {...backdrop}
        >
            <div
                ref={dialogRef}
                tabIndex={-1}
                role="dialog"
                aria-modal="true"
                aria-label={t("Generate study material")}
                className={`bg-white dark:bg-slate-800 rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-3xl h-[92dvh] sm:h-auto modal-shell flex flex-col overflow-hidden outline-none ${SHEET_PANEL}`}
            >
                <header className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-slate-700">
                    <div className="flex items-center gap-3 min-w-0">
                        <span className="w-10 h-10 rounded-xl bg-accent/15 flex items-center justify-center shrink-0">
                            <Layers className="w-5 h-5 text-accent-fg" aria-hidden="true" />
                        </span>
                        <div className="min-w-0">
                            <h2 className="font-semibold text-slate-900 dark:text-white leading-tight">{t("Generate study material")}</h2>
                            <p className="text-sm text-slate-500 dark:text-slate-400">
                                {t("Mastery checks and flashcards for many topics at once")}
                            </p>
                        </div>
                    </div>
                    <IconButton size="sm" onClick={onClose} label={t("Close")} tooltip={false} icon={<X className="w-5 h-5" />} />
                </header>

                {job && (running || job.done > 0) && (
                    <RunPanel job={job} running={!!running} onCancel={cancel} />
                )}

                <div className="flex-1 overflow-y-auto">
                    {/* 1 — what to make */}
                    <section className="px-5 py-4 space-y-3">
                        <StepLabel n={1} title={t("What to make")} />
                        <div className="grid sm:grid-cols-2 gap-3">
                            <KindCard
                                active={kinds.includes('mastery_check')}
                                onClick={() => toggleKind('mastery_check')}
                                icon={<ShieldCheck className="w-4 h-4" />}
                                label={t("Mastery check")}
                                blurb={t("Questions that prove the topic. Written now, so the check opens at once when you want it.")}
                                countLabel={t("questions")}
                                choices={QUESTION_CHOICES}
                                value={questionCount}
                                onValue={setQuestionCount}
                            />
                            <KindCard
                                active={kinds.includes('flashcards')}
                                onClick={() => toggleKind('flashcards')}
                                icon={<Layers className="w-4 h-4" />}
                                label={t("Flashcards")}
                                blurb={t("Facts worth keeping. They join the daily review queue and are scheduled from the first answer.")}
                                countLabel={t("cards")}
                                choices={CARD_CHOICES}
                                value={cardCount}
                                onValue={setCardCount}
                            />
                        </div>
                    </section>

                    {/* 2 — which topics */}
                    <section className="px-5 pb-2 space-y-3">
                        <StepLabel n={2} title={t("Which topics")} />

                        <div className="flex flex-wrap items-center gap-2">
                            <label className="relative flex-1 min-w-[10rem]">
                                <Search className="w-3.5 h-3.5 absolute start-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                                <input
                                    value={query}
                                    onChange={e => setQuery(e.target.value)}
                                    placeholder={t("Search topics")}
                                    aria-label={t("Search topics")}
                                    className="w-full ps-8 pe-3 py-2 text-sm rounded-xl border border-slate-300 dark:border-slate-600 bg-transparent text-slate-700 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-accent/50"
                                />
                            </label>
                            <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300 px-1 min-h-[44px]">
                                <Checkbox checked={skipExisting} onChange={setSkipExisting} />
                                {t("Only what’s missing")}
                            </label>
                        </div>

                        <div className="flex items-center gap-2 text-xs overflow-x-auto rail-scroll -mx-1 px-1">
                            {([['missing', t("Missing material")], ['open', t("Still open")], ['overdue', t("Overdue")], ['all', t("Everything")], ['none', t("None")]] as const)
                                .map(([p, label]) => (
                                    <Button key={p} size="sm" onClick={() => applyPreset(p)} className="shrink-0">
                                        {label}
                                    </Button>
                                ))}
                            <span className="ms-auto shrink-0 text-slate-500 dark:text-slate-400 tabular-nums">
                                {selected.size}/{candidates?.length ?? 0}
                            </span>
                        </div>

                        {capped && (
                            <p className="text-sm text-amber-600 dark:text-amber-400">
                                {t("At most {{max}} topics at a time. Make the rest afterwards.", { max })}
                            </p>
                        )}
                    </section>

                    <div className="px-3 pb-2">
                        {loadError && (
                            <div role="alert" className="p-4 flex flex-wrap items-center gap-3">
                                <p className="text-sm text-warning">{loadError}</p>
                                <Button size="sm" onClick={() => { setLoadError(null); setReload(n => n + 1); }}>{t("Try again")}</Button>
                            </div>
                        )}
                        {!candidates && !loadError && (
                            <div className="p-6 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-slate-400" /></div>
                        )}
                        {candidates?.length === 0 && (
                            <p className="p-4 text-sm text-slate-500 dark:text-slate-400">
                                {t("This course has no topics to generate for yet.")}
                            </p>
                        )}
                        {candidates && candidates.length > 0 && groups.length === 0 && (
                            <p className="p-4 text-sm text-slate-500 dark:text-slate-400">
                                {t("No topic matches “{{query}}”.", { query })}
                            </p>
                        )}
                        {groups.map(([section, rows]) => {
                            const on = rows.filter(r => selected.has(r.nodeId)).length;
                            const shut = collapsed.has(section);
                            return (
                                <div key={section} className="mb-1">
                                    <div className="flex items-center gap-2 px-2 sticky top-0 bg-white dark:bg-slate-800 z-10">
                                        <Checkbox
                                            checked={on === rows.length && rows.length > 0}
                                            indeterminate={on > 0 && on < rows.length}
                                            onChange={() => toggleSection(rows, on === rows.length)}
                                            aria-label={t("Select every topic in {{section}}", { section })}
                                        />
                                        <button data-disclosure="section"
                                            onClick={() => setCollapsed(prev => {
                                                const next = new Set(prev);
                                                if (!next.delete(section)) next.add(section);
                                                return next;
                                            })}
                                            aria-expanded={!shut}
                                            className="flex-1 min-w-0 flex items-center gap-1.5 text-start text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-accent-fg transition py-2.5"
                                        >
                                            <ChevronDown className={`w-3.5 h-3.5 shrink-0 transition-transform ${shut ? '-rotate-90 rtl:rotate-90' : ''}`} />
                                            <span className="truncate">{section}</span>
                                            <span className="shrink-0 font-normal normal-case tabular-nums text-slate-500 dark:text-slate-400">
                                                {on}/{rows.length}
                                            </span>
                                        </button>
                                    </div>
                                    {!shut && rows.map(c => (
                                        <TopicRow
                                            key={c.nodeId}
                                            c={c}
                                            section={section}
                                            on={selected.has(c.nodeId)}
                                            kinds={kinds}
                                            skipExisting={skipExisting}
                                            onToggle={() => toggle(c.nodeId)}
                                        />
                                    ))}
                                </div>
                            );
                        })}
                    </div>
                </div>

                <footer className="px-5 py-4 border-t border-slate-200 dark:border-slate-700 flex flex-wrap items-center gap-3">
                    <p className="text-sm text-slate-500 dark:text-slate-400 min-w-0 flex-1">
                        {plan.calls === 0
                            ? kinds.length === 0
                                ? t("Pick at least one kind of material.")
                                : t("Nothing missing in the topics you picked.")
                            : <>
                                <span className="font-medium text-slate-700 dark:text-slate-200">
                                    {t("{{count}} topics", { count: plan.topics })}
                                </span>
                                {plan.skipped > 0 && <> {t("· {{skipped}} already covered", { skipped: plan.skipped })}</>}
                                <span className="block">{t("Runs in the background and pauses while other work is running.")}</span>
                            </>}
                    </p>
                    <Button variant="quiet" onClick={onClose}>
                        {t("Close")}
                    </Button>
                    <Button variant="primary" onClick={start} disabled={running || plan.calls === 0} busy={starting}>
                        {running ? t("Running…") : t("Generate")}
                    </Button>
                </footer>
            </div>
        </div>
    );
}

/** The live run. It does not replace the picker — the next pass can be lined up. */
function RunPanel({ job, running, onCancel }: { job: BulkJobStatus; running: boolean; onCancel: () => void }) {
    const { t } = useTranslation();
    const eta = job.etaMs != null ? etaParts(job.etaMs) : null;
    return (
        <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40">
            <div className="flex items-center gap-2 text-sm">
                {running
                    ? (job.waiting
                        ? <Pause className="w-4 h-4 text-amber-500 shrink-0" />
                        : <Loader2 className="w-4 h-4 text-accent-fg animate-spin shrink-0" />)
                    : <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />}
                <span className="font-medium text-slate-700 dark:text-slate-200 tabular-nums">
                    {job.done}/{job.total}
                </span>
                <span className="text-slate-500 dark:text-slate-400 truncate">
                    {job.waiting
                        ? t("paused until other work is done")
                        : job.current
                            ? `${job.current.title} — ${job.current.kind === 'mastery_check' ? t("mastery check") : t("flashcards")}`
                            : job.status === 'cancelled' ? t("stopped — everything finished is saved")
                                : t("finished")}
                </span>
                {running && eta && (
                    <span className="ms-auto shrink-0 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {t("~{{duration}} left", { duration: t(eta.key, eta.params) })}
                    </span>
                )}
                {running && (
                    <Button size="sm" variant="danger" onClick={onCancel} className={`shrink-0 ${job.etaMs != null ? '' : 'ms-auto'}`}>
                        {t("Stop")}
                    </Button>
                )}
            </div>
            <ProgressBar value={job.total ? Math.round((job.done / job.total) * 100) : 0} size="sm" decorative className="mt-2" />
            {job.failed > 0 && (
                <p className="mt-2 text-sm text-amber-600 dark:text-amber-400 flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                    <span>
                        {t("Topics skipped: {{n}}", { n: job.failed })}
                        {job.failures[0] && plainReason(serverText(job.failures[0])) ? ` — ${job.failures[0].title}: ${plainReason(serverText(job.failures[0]))}` : ''}
                    </span>
                </p>
            )}
        </div>
    );
}

function StepLabel({ n, title }: { n: number; title: string }) {
    return (
        <h3 className="flex items-center gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
            <span className="w-5 h-5 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center text-3xs">
                {n}
            </span>
            {title}
        </h3>
    );
}

/**
 * One kind, its role, and its size. The count lives INSIDE the card because a
 * number in a shared toolbar has to be labelled twice over to say what it
 * counts — and it only means anything while that kind is selected.
 */
function KindCard({ active, onClick, icon, label, blurb, countLabel, choices, value, onValue }: {
    active: boolean; onClick: () => void; icon: React.ReactNode; label: string; blurb: string;
    countLabel: string; choices: number[]; value: number; onValue: (n: number) => void;
}) {
    return (
        <div
            className={`rounded-2xl border transition ${active
                ? 'bg-accent/10 border-accent/40'
                : 'border-slate-200 dark:border-slate-700'}`}
        >
            <button data-tile="material-kind"
                type="button"
                aria-pressed={active}
                onClick={onClick}
                className="w-full text-start p-3 flex items-start gap-3"
            >
                <span className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${active
                    ? 'bg-accent text-white'
                    : 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400'}`}>
                    {icon}
                </span>
                <span className="min-w-0">
                    <span className={`block text-sm font-medium ${active
                        ? 'text-accent-fg' : 'text-slate-700 dark:text-slate-200'}`}>
                        {label}
                    </span>
                    <span className="block text-sm text-slate-500 dark:text-slate-400 mt-0.5">{blurb}</span>
                </span>
            </button>
            {active && (
                <div className="px-3 pb-3 flex items-center gap-2">
                    <span className="text-sm text-slate-500 dark:text-slate-400">{countLabel}</span>
                    <SegmentedControl
                        size="sm"
                        label={countLabel}
                        value={value}
                        options={choices.map(n => ({ value: n, label: <span className="tabular-nums">{n}</span> }))}
                        onChange={onValue}
                    />
                </div>
            )}
        </div>
    );
}

/**
 * One topic. The chips say what it HAS in the vocabulary of the gate — "check
 * ready" means its mastery check can already run, which is the only fact that
 * decides whether generating for it is worth a model call.
 */
function TopicRow({ c, section, on, kinds, skipExisting, onToggle }: {
    c: BulkCandidate; section: string; on: boolean; kinds: BulkKind[];
    skipExisting: boolean; onToggle: () => void;
}) {
    const { t } = useTranslation();
    const sub = c.path.startsWith(section) ? c.path.slice(section.length).replace(/^\s*›\s*/, '') : c.path;
    const covered = kinds.length > 0
        && kinds.every(k => k === 'mastery_check' ? c.gateReady : c.flashcards > 0);
    return (
        <label
            className={`flex items-center gap-3 px-3 py-2 min-h-[44px] rounded-xl cursor-pointer transition ${on ? 'bg-accent/10' : 'hover:bg-slate-100 dark:hover:bg-slate-700/50'
                }`}
        >
            <Checkbox checked={on} onChange={onToggle} />
            <span className="min-w-0 flex-1">
                <span className="block text-sm text-slate-800 dark:text-slate-100 truncate"><OwnLine>{c.title}</OwnLine></span>
                {sub && <span className="block text-sm text-slate-500 dark:text-slate-400 truncate">{sub}</span>}
            </span>
            <span className="shrink-0 flex items-center gap-1.5 text-2xs">
                {c.flashcards > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 tabular-nums">
                        {t("{{count}} cards", { count: c.flashcards })}
                    </span>
                )}
                {c.gateReady ? (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
                        {t("check ready")}
                    </span>
                ) : c.questions > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 tabular-nums">
                        {t("{{count}} questions", { count: c.questions })}
                    </span>
                )}
                {covered && skipExisting && on && <span className="text-amber-500">{t("skip")}</span>}
            </span>
        </label>
    );
}
