import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, CalendarOff, Layers, type LucideIcon } from 'lucide-react';
import { api } from '../../api';
import { todayStr } from '../../utils/tree';
import { ActionBlock, ActionFoot, ActionState, ActionToggle } from '../ActionBlock';
import BreakSummary from './BreakSummary';
import { dayCount, dayRange, longDay, type CatchUpChoice } from './breakData';
import { useBreaks } from './useBreaks';
import { useDaysOffPreview } from './useDaysOffPreview';

export interface BreakProposal { first: string; last: string }

/** Days off, and a speed for catching up, that the assistant prepared: what they do, and the press that sets them. */
export function BreakProposals({ breaks, catchUps }: { breaks: BreakProposal[]; catchUps: number[] }) {
    return (
        <>
            {breaks.map(b => <DaysOffBox key={b.first + b.last} first={b.first} last={b.last} />)}
            {catchUps.map(days => <CatchUpBox key={days} days={days} />)}
        </>
    );
}

function Box({ icon, heading, title, detail, children, action, done, settled = false, ready = true, onAct, onUndo }: {
    icon: LucideIcon; heading: string; title: string; detail: string; children?: ReactNode;
    /** The press, and what stands beside Undo once it is done. No action: nothing to press. */
    action: string | null; done: string | null;
    /** Nothing to do: it is like this already. */
    settled?: boolean;
    /** False until what the press does is on screen. */
    ready?: boolean;
    onAct: () => Promise<unknown>; onUndo: () => Promise<unknown>;
}) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const run = async (press: () => Promise<unknown>) => { setBusy(true); await press(); setBusy(false); };
    // The new plan is on screen a moment before the press knows it made it:
    // until then the button stays, with the focus on it.
    const still = settled && !busy;
    return (
        <ActionBlock icon={icon} heading={heading}>
            <div className="space-y-3 p-3">
                <div>
                    <p className="text-body font-semibold text-strong">{title}</p>
                    <p className="text-sm text-muted">{detail}</p>
                </div>
                {children}
            </div>
            {(done || action || still) && (
                <ActionFoot state={done ? <ActionState tone="done">{done}</ActionState> : still ? <ActionState>{t("Already like this")}</ActionState> : null}>
                    {!still && <ActionToggle done={!!done} busy={busy} disabled={!done && !ready} icon={Check} label={action ?? ''} onDo={() => void run(onAct)} onUndo={() => void run(onUndo)} />}
                </ActionFoot>
            )}
        </ActionBlock>
    );
}

function DaysOffBox({ first, last }: BreakProposal) {
    const { t } = useTranslation();
    const { data, write } = useBreaks();
    const saved = data?.breaks.find(b => b.first === first && b.last === last);
    /** The days off a press here added, by id: Undo is for those, never for the same dates set elsewhere. */
    const [added, setAdded] = useState<number | null>(null);
    const mine = saved != null && saved.id === added;
    // An old conversation: these days are over, or were never real.
    const over = last < first || last < todayStr();
    const { seen, refusal, ready } = useDaysOffPreview({ first, last }, !over && !saved);
    const refused = saved || over ? null : refusal;
    const add = async () => {
        const now = await write(api.addDaysOff(first, last));
        setAdded(now?.breaks.find(b => b.first === first && b.last === last)?.id ?? null);
    };
    if (last < first) return null;
    return (
        <Box icon={CalendarOff} heading={t("Days off")} title={dayRange(first, last)} detail={t("{{count}} days off", { count: dayCount(first, last) })}
            action={over || refused ? null : t("Add days off")} done={mine ? t("Added") : null} settled={!!saved && !mine} ready={ready}
            onAct={add} onUndo={() => write(api.removeDaysOff(added!, true))}>
            {refused ? <p className="text-sm text-muted">{refused}</p> : seen && !over ? <BreakSummary preview={seen} today={todayStr()} /> : null}
        </Box>
    );
}

function CatchUpBox({ days }: { days: number }) {
    const { t } = useTranslation();
    const { data, write } = useBreaks();
    const plan = data?.catchUp;
    const [choice, setChoice] = useState<CatchUpChoice | null>(null);
    /** The plan before the press here and the one it made: Undo stands while that one is in force. */
    const [made, setMade] = useState<{ from: string; to: string } | null>(null);
    const pressed = made != null && made.from === plan?.stored;
    // Read again with the plan: a card reviewed since is not in it any more.
    useEffect(() => {
        if (!data?.catchUp) return;
        let live = true;
        api.previewSpread(days).then(c => { if (live) setChoice(c); }, () => { if (live) setChoice(null); });
        return () => { live = false; };
    }, [days, data]);
    if (!plan || !choice) return null;
    const set = async () => {
        const now = await write(api.spreadReviews(days));
        if (now?.catchUp) setMade({ from: now.catchUp.stored, to: plan.stored });
    };
    return (
        <Box icon={Layers} heading={t("How fast to catch up")}
            title={choice.days === 1 ? t("Catch up today") : t("Catch up in {{count}} days", { count: choice.days })}
            detail={choice.days === 1 ? t("{{count}} cards, all today", { count: choice.perDay }) : t("{{count}} cards a day until {{day}}", { count: choice.perDay, day: longDay(choice.until) })}
            action={t("Set this pace")} settled={!pressed && plan.days === choice.days} done={pressed ? t("Pace set") : null}
            onAct={set} onUndo={() => write(api.undoSpread(made!.from, made!.to))} />
    );
}
