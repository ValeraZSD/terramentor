import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { useStore } from '../../store';
import { FeedCheckpointCard } from '../../types';
import { Award, CheckCircle2, ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button';
import ProgressBar from '../ui/ProgressBar';
import LessonCardsList from './LessonCardsList';
import { isReadyToProve } from '../../utils/tree';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useRootFontSize } from '../../hooks/useRootFontSize';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { useServerDown } from '../../hooks/useServerDown';
import { keptHere } from '../../offline/courses';

/**
 * Under this width (in rem) the two actions stack, each the card's width, the
 * primary on top: side by side they need about 27rem, and wrapped at their own
 * widths the primary landed alone on a second line at the far edge.
 */
const STACK_BELOW_REM = 28;

interface Props {
    card: FeedCheckpointCard;
    done: boolean;
    onDone: (key: string) => void;
}

/**
 * The chapter's closing section: the feed has served everything it has for this
 * node. Shows the learner's feed accuracy + BKT mastery and how the topic ends.
 *
 * While the gate is on and the topic is not proven, the mastery check IS how it
 * ends: the one primary, with one sentence saying what it is. Closing it
 * without the check stays one press away (Skip is always allowed; advisory may
 * also mark it done), as an outlined button that says it goes without the
 * check. Two outlined buttons of one size read as two equal ways out, and the
 * test looked skippable, so the check is the filled primary; a quiet way out,
 * with no edge, read as a caption. Proven, or with the gate off, completing is
 * the finish and leads. Guard: `tools/finish-topic-gates.mjs`.
 *
 * Without the computer only the check of a course kept on this device can be
 * taken; closing the topic any other way is the computer's to write, so those
 * buttons wait, greyed, and where none is left the card says for what.
 *
 * "Take the mastery check" opens the gate modal RIGHT HERE. Navigating into the
 * workspace instead would leave the learner staring at a node detail panel,
 * having to find the mastery check themselves — three taps and a lost scroll
 * position to reach the thing they just asked for. The modal is mounted in
 * Layout precisely so the feed can open it (see store.masteryGate).
 */
export default function CheckpointCard({ card: composed, done, onDone }: Props) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    // The card stands at the END of its topic from the moment every part is
    // written, so it is often composed before the parts above it are read and
    // its numbers are the topic's as it was then. Each SAVED answer in the
    // topic (`feedSavedByNode`, bumped after the write resolved) asks again,
    // and so does a passed mastery check (`done`): the check writes the
    // estimate the card shows, so without this the card said "Estimated
    // mastery 0%" beside "Topic completed".
    const savedHere = useStore(s => s.feedSavedByNode[composed.nodeId] ?? 0);
    const [live, setLive] = useState<Awaited<ReturnType<typeof api.getCheckpointFacts>> | null>(null);
    // The check modal closing on THIS topic asks again too: a pass, or a
    // retake of a topic marked done without it, is closed with the modal's own
    // buttons, which tell this card nothing.
    const gateOnHere = useStore(s => s.masteryGate.isOpen && s.masteryGate.nodeId === composed.nodeId);
    const [gateClosedHere, setGateClosedHere] = useState(0);
    const gateWasOnHere = useRef(false);
    useEffect(() => {
        if (gateOnHere) gateWasOnHere.current = true;
        else if (gateWasOnHere.current) { gateWasOnHere.current = false; setGateClosedHere(n => n + 1); }
    }, [gateOnHere]);
    // Refusals so far: facts asked for before a refusal must not clear it.
    const refusals = useRef(0);
    useEffect(() => {
        if (gateClosedHere === 0 && savedHere === 0 && !done) return;
        let stale = false;
        const seen = refusals.current;
        // Fresh facts supersede a refusal: the answers since may have proven it.
        api.getCheckpointFacts(composed.nodeId).then(f => {
            if (stale) return;
            setLive(f);
            if (refusals.current === seen) setGateMsg(null);
            // Proven since it was marked done (a retake passed): it reads as passed.
            if (f.eligible) setOverrodeHere(false);
        }).catch((e) => {
            // Its topic is gone: what was known of it here is not so any more.
            if (!stale && e?.status === 404) setLive(null);
        });
        return () => { stale = true; };
    }, [savedHere, gateClosedHere, done, composed.nodeId]);
    const card: FeedCheckpointCard = live ? { ...composed, ...live } : composed;
    const ready = card.isOverdue && isReadyToProve({ scheduled_end: card.scheduledEnd, provable: card.eligible });
    const addToast = useStore(s => s.addToast);
    const openMasteryGate = useStore(s => s.openMasteryGate);
    const skipNode = useStore(s => s.skipNode);
    const [saving, setSaving] = useState(false);
    const down = useServerDown();
    const checkAway = down && !keptHere(card.projectId);
    const [gateMsg, setGateMsg] = useState<{ advisory: boolean; masteryScore: number; threshold: number } | null>(null);
    // Skipped from this card: `done` alone would print "Topic completed".
    const [skippedHere, setSkippedHere] = useState(false);
    // Marked done from this card without the check: it must not read as passed.
    const [overrodeHere, setOverrodeHere] = useState(false);

    // A refusal names the mode the server is in, which beats the one this card
    // was composed under (the setting may have changed since).
    const gateMode = gateMsg ? (gateMsg.advisory ? 'advisory' : 'enforced') : card.gateMode;

    const startMasteryCheck = () => {
        // A topic closed without proof may still take it (the modal runs a retake).
        if (saving || (done && !unproven)) return;
        openMasteryGate(
            card.nodeId,
            card.nodeTitle,
            gateMode !== 'enforced',
            card.projectId,
            // The modal closes the topic three ways; only a pass reads as one.
            ({ outcome, proven }) => {
                if (outcome === 'skipped') setSkippedHere(true);
                else if (!proven) setOverrodeHere(true);
                onDone(card.key);
            },
        );
    };

    // What the gate counts, raised by right cards and drills up to a ceiling
    // under the line, so the bar agrees with "Not proven yet (N% …)"; the
    // stored estimate only on a payload from before the fields existed.
    const shown = card.shownScore ?? card.gateScore ?? card.masteryScore;
    const masteryPct = Math.round(shown * 100);
    // Practice moved the number: the line under the bar says how far it can.
    const practiceCounted = (card.practiceTotal ?? 0) > 0 && shown > (card.gateScore ?? shown);
    // Nothing answered that counts: one sentence, not an empty bar. Practice
    // gone wrong is an answer, and keeps its 0%.
    const noEstimate = shown === 0 && (card.practiceTotal ?? 0) === 0;
    const accuracyPct = card.feedTotal > 0 ? Math.round((card.feedCorrect / card.feedTotal) * 100) : null;

    const complete = async (override = false) => {
        if (saving || done) return;
        setSaving(true);
        try {
            await api.updateNode(card.nodeId, override
                ? { status: 'completed', override: true }
                : { status: 'completed' });
            addToast('success', t("\"{{nodeTitle}}\" completed", { nodeTitle: card.nodeTitle }));
            if (override) setOverrodeHere(true);
            onDone(card.key);
        } catch (e: any) {
            const data = e?.data;
            if (data?.mastery_gate) {
                refusals.current += 1;
                setGateMsg({
                    advisory: !!data.advisory,
                    masteryScore: data.mastery_score ?? card.masteryScore,
                    threshold: data.threshold ?? 0.85,
                });
            } else {
                addToast('error', t("Failed to complete topic"), e.message);
            }
        } finally {
            setSaving(false);
        }
    };

    // Skip bypasses the gate entirely (server-side) — always allowed, in every
    // gate mode, so it must stay reachable from this surface too, not just the
    // workspace's mastery check modal.
    const skip = async () => {
        if (saving || done) return;
        setSaving(true);
        try {
            const ok = await skipNode(card.nodeId);
            if (ok) { setSkippedHere(true); onDone(card.key); }
        } finally {
            setSaving(false);
        }
    };

    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const rootPx = useRootFontSize();
    // 0 = not measured yet: side by side, which is what a wide card draws.
    const stack = width > 0 && width < STACK_BELOW_REM * rootPx;

    // How the topic closed, from the server's facts: the composed ones predate a
    // `done` set elsewhere (a passed check closes it too), fresh ones do not.
    // Fresh facts also cover a card mounted again on a feed it left: `done`
    // outlives the card, the two flags below do not.
    const statusKnown = live !== null || !done;
    const skipped = skippedHere || (statusKnown && card.nodeStatus === 'skipped');
    const completed = !skipped && (done || card.nodeStatus === 'completed');
    // The project's deadline can already be behind us (the server counts days
    // to it without a floor): "-12 days to the project deadline" is not a
    // sentence, so a passed deadline drops the count, and with it the " ·"
    // the lead-in carries to join the two.
    const deadlinePassed = !!card.deadline && card.deadline.daysLeft < 0;
    const deadlineLead = ready ? t("Ready to prove ·") : card.isOverdue ? t("This topic is behind schedule ·") : '';
    const deadlineLine = deadlinePassed ? deadlineLead.replace(/\s*·\s*$/, '') : deadlineLead;
    // Closed without proof: marked done here, or found completed while the
    // gate is on and the evidence does not pass.
    const unproven = overrodeHere
        || (statusKnown && card.nodeStatus === 'completed' && gateMode !== 'off' && !card.eligible);
    // The server refused a completion the card thought proven: it is not.
    const proven = card.eligible && !gateMsg;
    const checkLeads = gateMode !== 'off' && !proven;

    // One row, primary LAST; stacked on a narrow card the primary comes FIRST,
    // in the DOM too, so the tab order is the order on screen.
    const row = `flex gap-2 ${stack ? 'flex-col' : 'flex-wrap items-center justify-end'}`;
    const inOrder = (...buttons: React.ReactNode[]) => (stack ? buttons.reverse() : buttons);
    const checkButton = (variant: 'primary' | 'neutral') => (
        <Button key="check" variant={variant} block={stack} wrap={stack} onClick={startMasteryCheck} disabled={saving || checkAway}>
            {t("Take the mastery check")}
        </Button>
    );

    return (
        <div ref={rootRef} className="rounded-xl border border-accent/30 bg-accent/5 p-4">
            <p className="flex items-center gap-1.5 mb-3 text-caption font-semibold text-accent-fg">
                <Award className="w-3.5 h-3.5" aria-hidden="true" />
                {t("End of topic")}
            </p>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 mb-3">
                {accuracyPct != null && (
                    <div>
                        <p className="text-2xl font-bold text-strong tabular-nums">
                            {card.feedCorrect}/{card.feedTotal}
                        </p>
                        <p className="text-sm text-muted">{t("questions here ({{accuracyPct}}%)", { accuracyPct })}</p>
                    </div>
                )}
                <div className="flex-1 min-w-[140px]">
                    {noEstimate ? (
                        <p className="text-body text-secondary">
                            {t("No mastery estimate yet. It shows here after you practise this topic with cards or a test.")}
                        </p>
                    ) : (
                        <>
                            <div className="flex items-baseline justify-between mb-1">
                                <span className="text-help text-muted">{t("Estimated mastery")}</span>
                                <span className="text-help font-semibold text-strong tabular-nums">{masteryPct}%</span>
                            </div>
                            <ProgressBar value={masteryPct} decorative />
                        </>
                    )}
                    {/* Otherwise a healthy-looking bar sits next to a refusal to
                        complete and reads as a bug. Part of it was borrowed —
                        from a topic proven in another project or from a
                        placement answer — and a borrowed estimate can't close a
                        gate; only answers here can. Named by source, because
                        "a topic you proved elsewhere" is false of a placement. */}
                    {card.borrowedEstimate && (
                        <p className="mt-1 text-sm text-muted">
                            {card.borrowedFrom === 'placement'
                                ? t("Part of this came from your placement answer — answer a few here to make it count.")
                                : t("Part of this was carried over from a topic you proved elsewhere — answer a few here to make it count.")}
                        </p>
                    )}
                    {/* Cards and drills raised the bar: right answers count,
                        but only up to a ceiling under the line, and this line
                        says so, so the learner sees why the check finishes it. */}
                    {(practiceCounted || card.practiceLifted) && gateMode !== 'off' && (card.practiceTotal ?? 0) > 0 && (
                        <p className="mt-1 text-sm text-muted">
                            {t("Cards and drills: {{right}} of {{total}} right, counted up to {{ceiling}}%.", { right: num(card.practiceRight ?? 0), total: num(card.practiceTotal ?? 0), ceiling: num(Math.round((card.practiceCeiling ?? 0.6) * 100)) })}
                        </p>
                    )}
                </div>
            </div>

            <LessonCardsList nodeId={card.nodeId} refresh={savedHere + gateClosedHere} />

            {/* Late and already known well enough to pass: this card IS the
                check that closes it, so it says that, not "behind schedule"
                in red (`isReadyToProve`, src/utils/tree.ts). */}
            {card.deadline && (!deadlinePassed || deadlineLine) && (
                <p className={`text-xs mb-3 ${card.isOverdue && !ready
                    ? 'text-danger'
                    : 'text-muted'}`}
                >
                    {deadlineLine}
                    {!deadlinePassed && <>{deadlineLine && ' '}{t("{{count}} days to the course deadline", { count: card.deadline.daysLeft })}</>}
                </p>
            )}

            {completed && unproven ? (
                // Closed without proof (here, or earlier: how it was closed is
                // not stored, so the line says only what is true now). The
                // check stays on offer: passing it later proves the topic.
                <>
                    <p role="status" className="mb-3 text-sm text-secondary">{t("Completed, not proven yet")}</p>
                    <div className={row}>{checkButton('neutral')}</div>
                </>
            ) : completed ? (
                <p role="status" className="flex items-center gap-1.5 text-sm font-medium text-success">
                    <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                    {t("Topic completed")}
                </p>
            ) : skippedHere ? (
                <p role="status" className="text-sm text-secondary">{t("Skipped — moved on without proving it")}</p>
            ) : checkLeads ? (
                <>
                    {gateMsg && (
                        <p role="alert" className="flex items-center gap-1.5 mb-1 text-sm font-medium text-warning">
                            <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
                            {t("Not proven yet ({{round}}% of {{round2}}% needed)", { round: Math.round(gateMsg.masteryScore * 100), round2: Math.round(gateMsg.threshold * 100) })}
                        </p>
                    )}
                    <p className="mb-3 text-sm text-secondary">
                        {/* Advisory may close it without the check, so "pass it
                            to finish" would contradict the button beside it. */}
                        {skipped
                            ? t("Skipped — moved on without proving it")
                            : checkAway
                            ? t("You can finish this topic once your computer can be reached.")
                            : gateMode === 'advisory'
                                ? t("The mastery check is a short test on this topic. Pass it to show you know it.")
                                : t("The mastery check is a short test on this topic. Pass it to finish the topic.")}
                    </p>
                    {/* The ways out without the check: outlined, as they do
                        something, and named for what they do. Advisory may mark
                        it done; enforced may only skip it, and a topic already
                        skipped has neither. */}
                    <div className={row}>
                        {inOrder(
                            skipped ? null : gateMode === 'advisory' ? (
                                <Button key="out" block={stack} wrap={stack} onClick={() => complete(true)} busy={saving} disabled={down}>
                                    {t("Mark done without the check")}
                                </Button>
                            ) : (
                                <Button key="out" block={stack} wrap={stack} onClick={skip} busy={saving} disabled={down}>
                                    {t("Skip topic")}
                                </Button>
                            ),
                            checkButton('primary'),
                        )}
                    </div>
                </>
            ) : (
                // Proven, or the gate is off: completing is the finish. Proven,
                // the check stays beside it for anyone who wants the rep; with
                // the test switched off it is not offered (two strangers read a
                // test button there as a test they had to take, twice).
                <>
                    {(skipped || down) && (
                        <p className="mb-3 text-sm text-secondary">
                            {skipped ? t("Skipped — moved on without proving it") : t("You can finish this topic once your computer can be reached.")}
                        </p>
                    )}
                    <div className={row}>
                        {inOrder(
                            gateMode !== 'off' && checkButton('neutral'),
                            <Button key="complete" variant="primary" block={stack} wrap={stack} onClick={() => complete(false)} busy={saving} disabled={down}>
                                {t("Complete topic")}
                            </Button>,
                        )}
                    </div>
                </>
            )}
        </div>
    );
}
