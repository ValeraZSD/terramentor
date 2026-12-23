import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, CalendarOff, Layers, type LucideIcon } from 'lucide-react';
import { api } from '../../api';
import { todayStr } from '../../utils/tree';
import { ActionBlock, ActionFoot, ActionState, ActionToggle } from '../ActionBlock';
import BreakSummary from './BreakSummary';
import { dayCount, dayRange, longDay, type BreaksData, type CatchUpChoice, type DaysOffPreview } from './breakData';
import { useBreaks } from './useBreaks';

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

function Box({ icon, heading, title, detail, children, action, done, settled = false, onAct, onUndo }: {
    icon: LucideIcon; heading: string; title: string; detail: string; children?: ReactNode;
    /** The press, and what stands beside Undo once it is done. No action: nothing to press. */
    action: string | null; done: string | null;
    /** Nothing to do: it is like this already. */
    settled?: boolean;
    onAct: () => Promise<boolean>; onUndo: () => Promise<boolean>;
}) {
    const { t } = useTranslation();
    const [busy, setBusy] = useState(false);
    const run = async (press: () => Promise<boolean>) => { setBusy(true); await press(); setBusy(false); };
    return (
        <ActionBlock icon={icon} heading={heading}>
            <div className="space-y-3 p-3">
                <div>
                    <p className="text-body font-semibold text-strong">{title}</p>
                    <p className="text-sm text-muted">{detail}</p>
                </div>
                {children}
            </div>
            {(done || action || settled) && (
                <ActionFoot state={done ? <ActionState tone="done">{done}</ActionState> : settled ? <ActionState>{t("Already like this")}</ActionState> : null}>
                    {!settled && <ActionToggle done={!!done} busy={busy} icon={Check} label={action ?? ''} onDo={() => void run(onAct)} onUndo={() => void run(onUndo)} />}
                </ActionFoot>
            )}
        </ActionBlock>
    );
}

function DaysOffBox({ first, last }: BreakProposal) {
    const { t } = useTranslation();
    const { data, write } = useBreaks();
    const [seen, setSeen] = useState<DaysOffPreview | null>(null);
    /** Why these days cannot be added: some of them are days off already. */
    const [refusal, setRefusal] = useState<string | null>(null);
    const saved = data?.breaks.find(b => b.first === first && b.last === last);
    /** Added by a press here: Undo takes out every day of it. Later, the days that passed stay. */
    const [pressed, setPressed] = useState(false);
    // An old conversation: these days are over, or were never real.
    const over = last < first || last < todayStr();
    const taken = data?.breaks.map(b => b.id).join();
    useEffect(() => {
        if (over || saved) return;
        api.previewDaysOff(first, last).then(d => { setSeen(d); setRefusal(null); }, (err: Error) => { setSeen(null); setRefusal(err.message); });
    }, [first, last, over, saved, taken]);
    const refused = saved || over ? null : refusal;
    if (last < first) return null;
    return (
        <Box icon={CalendarOff} heading={t("Days off")} title={dayRange(first, last)} detail={t("{{count}} days off", { count: dayCount(first, last) })}
            action={over || refused ? null : t("Add days off")} done={saved ? t("Added") : null}
            onAct={() => write(api.addDaysOff(first, last)).then(ok => { setPressed(ok); return ok; })} onUndo={() => write(api.removeDaysOff(saved!.id, pressed))}>
            {refused ? <p className="text-sm text-muted">{refused}</p> : seen && !over ? <BreakSummary preview={seen} today={todayStr()} /> : null}
        </Box>
    );
}

function CatchUpBox({ days }: { days: number }) {
    const { t } = useTranslation();
    const { data, write } = useBreaks();
    const plan = data?.catchUp;
    const [choice, setChoice] = useState<CatchUpChoice | null>(null);
    /** The speed before the press, for Undo. */
    const [before, setBefore] = useState<number | null>(null);
    const waiting = !!plan;
    useEffect(() => { if (waiting) api.previewSpread(days).then(setChoice, () => setChoice(null)); }, [days, waiting]);
    if (!plan || !choice) return null;
    const spread = (n: number, next: number | null) => write(api.spreadReviews(n) as Promise<BreaksData>).then(ok => { if (ok) setBefore(next); return ok; });
    return (
        <Box icon={Layers} heading={t("How fast to catch up")}
            title={choice.days === 1 ? t("Catch up today") : t("Catch up in {{count}} days", { count: choice.days })}
            detail={choice.days === 1 ? t("{{count}} cards, all today", { count: choice.perDay }) : t("{{count}} cards a day until {{day}}", { count: choice.perDay, day: longDay(choice.until) })}
            action={t("Set this pace")} settled={before == null && plan.days === choice.days} done={before != null ? t("Pace set") : null}
            onAct={() => spread(days, plan.days)} onUndo={() => spread(before!, null)} />
    );
}
