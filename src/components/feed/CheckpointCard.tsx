import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, EVIDENCE_CHANGED } from '../../api';
import { useStore } from '../../store';
import { FeedCheckpointCard } from '../../types';
import { Award, CheckCircle2, ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button';
import LessonCardsList from './LessonCardsList';
import { EvidenceButton } from '../evidence/TopicEvidence';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useRootFontSize } from '../../hooks/useRootFontSize';
import { useServerDown } from '../../hooks/useServerDown';
import { keptHere } from '../../offline/courses';
import { fromDevice } from '../../offline/fromDevice';
import { sendWaiting } from '../../offline/answerSender';
import { begunCheck, begunDay } from '../../offline/begunChecks';
import { computerSaid, isClosed, passedOnItsWay, withTheComputersWord } from '../../offline/topicEnds';
import { useResultToCome } from '../../utils/keptAnswers';
import { useReloadOnReturn } from '../LoadFailed';
import { topicEnd, type TopicEndAction, type TopicEndState } from './topicEnd';

/**
 * Under this width (in rem) the two actions stack, each the card's width, the
 * primary on top: side by side they need about 27rem, and wrapped at their own
 * widths the primary landed alone on a second line at the far edge.
 */
const STACK_BELOW_REM = 28;

type Facts = Partial<Awaited<ReturnType<typeof api.getCheckpointFacts>>>;

/** What a card hears of a topic the computer no longer has: there is nothing to finish. */
const GONE: Facts = { eligible: false, evidenceCount: 0 };

/**
 * Cards this page has already drawn once, with the last facts each heard. The
 * feed keeps its cards while the learner is on another screen, so coming back
 * draws the same card again: it starts from what it last heard, not from what
 * it was composed with, and asks, because the topic may have been proven,
 * closed or its answer reported since. `listens`: see the report effect below.
 */
const DRAWN = new WeakMap<FeedCheckpointCard, { facts: Facts | null; listens: boolean }>();

interface Props {
    card: FeedCheckpointCard;
    done: boolean;
    onDone: (key: string) => void;
}

/**
 * The topic's closing section: the feed has served everything it has for this
 * node. One sentence says how the topic stands and one main button ends it,
 * with at most one other way (`topicEnd.ts` holds the table). No numbers: a
 * score, a bar and a deadline beside each other left the learner to work out
 * whether to prove the topic or move on. They are one press away, in the
 * evidence view.
 *
 * While the gate is on and the topic is not proven, the mastery check IS how it
 * ends: the one primary. Closing it without the check stays one press away
 * (Skip is always allowed; advisory may also mark it done), as an outlined
 * button that says it goes without the check. Two outlined buttons of one size
 * read as two equal ways out, and the test looked skippable; a quiet way out,
 * with no edge, read as a caption. Proven, or with the gate off, completing is
 * the finish, and the only button: a check offered beside a proof read as one
 * more test to take. A closed topic offers what is still open to it, and
 * does not shout. Guard: `tools/finish-topic-gates.mjs`.
 *
 * Without the computer only the check of a course kept on this device can be
 * taken; closing the topic any other way is the computer's to write. Those
 * buttons wait, greyed, in their place, and with the main one among them the
 * sentence says for what.
 *
 * "Take the mastery check" opens the gate modal RIGHT HERE. Navigating into the
 * workspace instead would leave the learner staring at a node detail panel,
 * having to find the mastery check themselves — three taps and a lost scroll
 * position to reach the thing they just asked for. The modal is mounted in
 * Layout precisely so the feed can open it (see store.masteryGate).
 */
export default function CheckpointCard({ card: composed, done, onDone }: Props) {
    const { t } = useTranslation();
    // The card stands at the END of its topic from the moment every part is
    // written, so it is often composed before the parts above it are read and
    // its facts are the topic's as it was then. Each SAVED answer in the
    // topic (`feedSavedByNode`, bumped after the write resolved) asks again,
    // and so does anything that closes the topic.
    const savedHere = useStore(s => s.feedSavedByNode[composed.nodeId] ?? 0);
    // Kept with the card they are about: a rebuilt feed can hand this place a
    // newly composed card, whose own facts are the newer ones. How a topic that
    // stays closed was closed is kept over it, until the facts it asks for land:
    // the new card may have been composed before that.
    const [heard, setHeard] = useState<{ card: FeedCheckpointCard; facts: Facts | null }>(() => ({ card: composed, facts: DRAWN.get(composed)?.facts ?? null }));
    const live = heard.card === composed || isClosed(heard.facts?.nodeStatus) ? heard.facts : null;
    // The check modal closing on THIS topic asks again too: a pass, or a
    // retake of a topic marked done without it, is closed with the modal's own
    // buttons, which tell this card nothing. So does the evidence view, where
    // a reported question leaves the score.
    const gateOnHere = useStore(s => s.masteryGate.isOpen && s.masteryGate.nodeId === composed.nodeId);
    const [asked, setAsked] = useState(() => (DRAWN.has(composed) ? 1 : 0));
    useEffect(() => { if (!DRAWN.has(composed)) DRAWN.set(composed, { facts: null, listens: false }); }, [composed]);
    const askAgain = () => setAsked(n => n + 1);
    const gateWasOnHere = useRef(false);
    useEffect(() => {
        if (gateOnHere) gateWasOnHere.current = true;
        else if (gateWasOnHere.current) { gateWasOnHere.current = false; askAgain(); }
    }, [gateOnHere]);
    // A check begun here and not handed in: the button that takes the check goes on with it.
    const [begunAt, setBegunAt] = useState<number | null>(null);
    useEffect(() => {
        if (gateOnHere) return;
        let stale = false;
        begunCheck(composed.nodeId, composed.projectId).then((left) => { if (!stale) setBegunAt(left?.at ?? null); }, () => { /* it is there when the check is opened */ });
        return () => { stale = true; };
    }, [gateOnHere, composed.nodeId, composed.projectId]);
    // Asking again while the evidence dialog is open could take its button away
    // (a report in it can void the last answer), and the dialog's Undo with it.
    const evidenceOpen = useRef(false);
    const onEvidenceOpen = (open: boolean) => {
        evidenceOpen.current = open;
        // A report made in there can be undone from its toast, after the view is closed.
        if (open) setListens(true);
        else askAgain();
    };
    // How this card closed the topic. It stands until facts asked for after it
    // land: the ones it was composed with predate it. The topic open again after
    // all is a new card (`reopenFeedTopic`) that is not done: it has closed nothing.
    const [closedHere, setClosedHere] = useState<'skipped' | 'unproven' | 'completed' | 'proven' | null>(null);
    // A new card that is open: nothing of the one before is so any more, nor will it be when this one is closed.
    if (!done && heard.card !== composed) {
        setHeard({ card: composed, facts: null });
        setClosedHere(null);
    }
    const [refusal, setRefused] = useState<{ card: FeedCheckpointCard; advisory: boolean } | null>(null);
    const refused = refusal?.card === composed ? refusal : null;
    // Refusals so far: facts asked for before a refusal must not clear it.
    const refusals = useRef(0);
    const card: FeedCheckpointCard = live ? { ...composed, ...live } : composed;
    // The computer has not answered since this card last asked: a course kept
    // on this device did, or nobody. It is asked once it is back, after what
    // was answered here has reached it.
    const [unheard, setUnheard] = useState(false);
    useReloadOnReturn(unheard, () => sendWaiting().finally(askAgain));
    useEffect(() => {
        if (asked === 0 && savedHere === 0 && !done) return;
        let stale = false;
        const seen = refusals.current;
        const at = Date.now();
        const hear = (f: Facts) => {
            setHeard({ card: composed, facts: f });
            const drawn = DRAWN.get(composed);
            // Asked before a refusal, they still call the topic proven.
            if (drawn) drawn.facts = refusals.current === seen ? f : { ...f, eligible: false };
            setClosedHere(null);
            // Fresh facts supersede a refusal: the answers since may have proven it.
            if (refusals.current === seen) setRefused(null);
        };
        api.getCheckpointFacts(composed.nodeId).then(f => {
            if (stale) return;
            const here = fromDevice(f);
            setUnheard(here);
            if (here) return hear(withTheComputersWord(composed, f));
            // Without the check that was passed here, what it says is from before that.
            if (passedOnItsWay(composed.nodeId) && !(f.nodeStatus === 'completed' && f.eligible)) return;
            computerSaid(composed.nodeId, f, at);
            hear(f);
        }).catch((e) => {
            if (stale) return;
            if (e?.status === 404) hear(GONE);
            else setUnheard(true);
        });
        return () => { stale = true; };
    }, [savedHere, asked, done, composed]);
    // A report anywhere can void the answer a proof rests on, and it is no answer
    // saved here: a card that says "your answers prove it" asks again, once per burst.
    // It keeps listening once the claim is gone, because the report can be undone.
    const [listens, setListens] = useState(() => DRAWN.get(composed)?.listens ?? false);
    if (!listens && (card.eligible || closedHere === 'proven')) setListens(true);
    useEffect(() => {
        if (!listens) return;
        const drawn = DRAWN.get(composed);
        if (drawn) drawn.listens = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const changed = () => {
            clearTimeout(timer);
            timer = setTimeout(() => { if (!evidenceOpen.current) askAgain(); }, 400);
        };
        window.addEventListener(EVIDENCE_CHANGED, changed);
        return () => { clearTimeout(timer); window.removeEventListener(EVIDENCE_CHANGED, changed); };
    }, [listens, composed]);
    const addToast = useStore(s => s.addToast);
    const openMasteryGate = useStore(s => s.openMasteryGate);
    const skipNode = useStore(s => s.skipNode);
    const [saving, setSaving] = useState(false);

    // A refusal names the mode the server is in, which beats the one this card
    // was composed under (the setting may have changed since).
    const gateMode = refused ? (refused.advisory ? 'advisory' : 'enforced') : card.gateMode;
    // The server refused a completion the card thought proven: it is not.
    const proven = closedHere === 'proven' || (card.eligible && !refused);

    const stateFromFacts = (): TopicEndState => {
        // Marked done in the feed, and this card has neither closed it nor
        // heard from the server: `done` outlives the card, how it closed does not.
        if (live === GONE || (done && !live)) return 'closed';
        if (card.nodeStatus === 'skipped') return 'skipped';
        if (card.nodeStatus === 'completed' || (done && !card.nodeStatus)) {
            return gateMode !== 'off' && !proven ? 'unproven' : 'completed';
        }
        return 'open';
    };
    const state: TopicEndState = closedHere === 'proven' ? 'completed' : closedHere ?? stateFromFacts();
    const end = topicEnd({
        state, gateMode, proven,
        refused: !!refused,
        checkFailed: card.checkFailed,
        practiceLifted: card.practiceLifted,
        borrowed: card.borrowedEstimate,
    });

    const down = useServerDown();
    const resultToCome = useResultToCome(card.nodeId);
    const away = (action: TopicEndAction) => down && (action !== 'check' || !keptHere(card.projectId));
    const waits = end.main !== null && away(end.main);
    const tone = waits ? 'plain' : end.tone;

    // The stream's own way onward is filled only while this card fills nothing.
    const filled = state === 'open' && end.main !== null && !waits;
    const setEndCardFilled = useStore(s => s.setEndCardFilled);
    useLayoutEffect(() => { setEndCardFilled(composed.key, filled); }, [composed.key, filled, setEndCardFilled]);

    const closed = (how: NonNullable<typeof closedHere>) => {
        setClosedHere(how);
        // Of a check that this device judged it has not said it yet: when it says otherwise, it is asked again (`onCheckJudged`).
        computerSaid(card.nodeId, { nodeStatus: how === 'skipped' ? 'skipped' : 'completed', eligible: how === 'proven' || proven });
        // Skipping proves nothing: a refusal stands until fresh facts land.
        if (how !== 'skipped') setRefused(null);
        // What it heard is from before this: drawn again too soon, it would offer to close the topic twice.
        const drawn = DRAWN.get(composed);
        if (drawn) drawn.facts = null;
        askAgain();
        if (!done) onDone(card.key);
    };

    const startMasteryCheck = () => {
        if (saving) return;
        openMasteryGate(
            card.nodeId,
            card.nodeTitle,
            gateMode !== 'enforced',
            card.projectId,
            // The modal closes the topic three ways; only a pass reads as one.
            ({ outcome, proven: passed }) => closed(outcome === 'skipped' ? 'skipped' : passed ? 'proven' : 'unproven'),
        );
    };

    const complete = async (override: boolean) => {
        if (saving) return;
        setSaving(true);
        try {
            await api.updateNode(card.nodeId, override
                ? { status: 'completed', override: true }
                : { status: 'completed' });
            addToast('success', t("\"{{nodeTitle}}\" completed", { nodeTitle: card.nodeTitle }));
            closed(override ? 'unproven' : 'completed');
        } catch (e: any) {
            const data = e?.data;
            if (data?.mastery_gate) {
                refusals.current += 1;
                setRefused({ card: composed, advisory: !!data.advisory });
                // Drawn again, it must not claim the proof the server just denied.
                const drawn = DRAWN.get(composed);
                if (drawn) drawn.facts = { ...live, eligible: false };
            } else {
                addToast('error', t("Your progress wasn't saved"), e.message);
            }
        } finally {
            setSaving(false);
        }
    };

    // Skip bypasses the gate entirely (server-side) — always allowed, in every
    // gate mode, so it must stay reachable from this surface too, not just the
    // workspace's mastery check modal.
    const skip = async () => {
        if (saving) return;
        setSaving(true);
        try {
            if (await skipNode(card.nodeId)) closed('skipped');
        } finally {
            setSaving(false);
        }
    };

    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const rootPx = useRootFontSize();
    // 0 = not measured yet: side by side, which is what a wide card draws.
    const stack = width > 0 && width < STACK_BELOW_REM * rootPx;

    const ACTIONS: Record<TopicEndAction, { label: string; run: () => void }> = {
        check: { label: begunAt === null ? t("Take the mastery check") : t("Continue the mastery check"), run: startMasteryCheck },
        complete: { label: t("Complete topic"), run: () => complete(false) },
        markDone: { label: t("Mark done without the check"), run: () => complete(true) },
        skip: { label: t("Skip topic"), run: skip },
    };
    const button = (action: TopicEndAction, variant: 'primary' | 'neutral') => (
        <Button
            key={action} variant={variant} block={stack} wrap={stack} onClick={ACTIONS[action].run}
            {...(action === 'check' ? { disabled: saving || away(action) } : { busy: saving, disabled: away(action) })}
        >
            {ACTIONS[action].label}
        </Button>
    );
    // One row, primary LAST; stacked on a narrow card the primary comes FIRST,
    // in the DOM too, so the tab order is the order on screen.
    const buttons = [
        end.other && button(end.other, 'neutral'),
        end.main && button(end.main, state === 'open' ? 'primary' : 'neutral'),
    ].filter(Boolean);
    if (stack) buttons.reverse();

    const Mark = tone === 'success' ? CheckCircle2 : tone === 'warning' ? ShieldAlert : null;
    return (
        // No frame of its own: the topic's card is the box, and a hairline already parts it from the lesson.
        <div ref={rootRef} className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <p className="flex items-center gap-1.5 text-caption font-semibold text-accent-fg">
                    <Award className="w-3.5 h-3.5" aria-hidden="true" />
                    {t("End of topic")}
                </p>
                {(card.evidenceCount ?? 0) > 0 && (
                    <EvidenceButton nodeId={card.nodeId} answers={card.evidenceCount!} onOpenChange={onEvidenceOpen} />
                )}
            </div>

            {/* Keyed by role: an alert is announced when it appears, a status when its text changes. */}
            <p
                key={tone === 'warning' ? 'alert' : 'status'}
                data-topic-end={state}
                role={tone === 'warning' ? 'alert' : 'status'}
                className={`flex items-start gap-2 text-body font-medium ${tone === 'success' ? 'text-success' : tone === 'warning' ? 'text-warning' : 'text-strong'}`}
            >
                {Mark && <Mark className="mt-1 w-4 h-4 shrink-0" aria-hidden="true" />}
                <span className="min-w-0 text-pretty">
                    {waits && state !== 'unproven' ? t("You can finish this topic once your computer can be reached.") : t(end.line)}
                </span>
            </p>
            {begunAt !== null && end.main === 'check' && (
                <p className="text-caption text-normal">{t("Your answers from {{date}}, not submitted yet", { date: begunDay(begunAt) })}</p>
            )}
            {resultToCome && !gateOnHere && <p className="text-caption text-normal">{t("You get the result once your computer has the check.")}</p>}

            {buttons.length > 0 && (
                <div className={`flex gap-2 ${stack ? 'flex-col' : 'flex-wrap items-center justify-end'}`}>{buttons}</div>
            )}

            {/* Last, so opening it moves no button. */}
            <LessonCardsList nodeId={card.nodeId} refresh={savedHere + asked} />
        </div>
    );
}
