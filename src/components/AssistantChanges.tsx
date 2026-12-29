import { Fragment, useEffect, useSyncExternalStore } from 'react';
import { ArrowRight, Check, Link2, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { useNumberFormat } from '../hooks/useNumberFormat';
import { useStore } from '../store';
import type { AiAction, AssistantChange, SaidValue } from '../types';
import { listFormat } from '../utils/locale';
import { ActionBlock, ActionState, ActionToggle } from './ActionBlock';
import { useLasting } from '../hooks/useLasting';
import { percent } from '../utils/percent';

/**
 * The settings and search links an answer changed, or prepared for a press.
 *
 * The server made or prepared each of them while the answer was written
 * (server/settingActions.js) and stored it on the lookup's own row, so nothing
 * here runs because it was drawn: a row says where its change stands and offers
 * the one press that is true of it. A press sends the change back as it was
 * drawn, and the server judges it again; when what it replaces is no longer
 * there, nothing is written and the row redraws from what is.
 *
 * The other settings block, `SettingChanges`, is for the looks an answer names
 * with a marker, which this page itself applies.
 */

type State = 'waiting' | 'applied' | 'undone' | 'same' | 'kept' | 'gone' | 'failed';
interface Standing {
    change: AssistantChange;
    state: State;
    /** The record Undo takes back. */
    edit?: number;
    busy?: boolean;
    /** Why the last press wrote nothing. */
    note?: string;
}

/**
 * What became of each change, for the life of the page and outside the row that
 * draws it: a message is drawn again when its provisional id becomes the stored
 * one, and a press may still be on its way then.
 */
const standings = new Map<string, Standing>();
const listeners = new Set<() => void>();
const put = (ref: string, next: Standing) => {
    standings.set(ref, next);
    for (const heard of listeners) heard();
};
const subscribe = (heard: () => void) => {
    listeners.add(heard);
    return () => { listeners.delete(heard); };
};

const startOf = (change: AssistantChange): Standing => ({ change, state: change.state, edit: change.edit });
const sameSaid = (a?: SaidValue, b?: SaidValue) => JSON.stringify(a) === JSON.stringify(b);

/** Changes whose writes this page has already read back, so a redrawn message does not ask again. */
const adopted = new Set<string>();

/**
 * Bring what the server saved for an answer to the screens here, once each. Called
 * as the lookups arrive and not when the answer settles: one that breaks off after
 * its change has still made it.
 */
export function adoptSaved(actions: AiAction[] | null | undefined): void {
    const news = changesOf(actions).filter(c => c.state === 'applied' && !adopted.has(c.ref));
    if (!news.length) return;
    for (const c of news) adopted.add(c.ref);
    void useStore.getState().adoptAssistantChanges(news);
}

/** Where a change stands on the server's record: null when it holds none, undefined when it could not be asked. */
const recorded = (sent: AssistantChange): Promise<Standing | null | undefined> => api.getAssistantEdit(sent.ref).then(({ edit: found }) => (found ? {
    change: found.from ? { ...sent, from: found.from } : sent,
    state: !found.undone ? 'applied' : found.gone ? 'gone' : found.kept?.length ? 'kept' : 'undone',
    edit: found.id,
} : null), () => undefined);

async function apply(sent: AssistantChange, failTitle: string, noAnswer: string): Promise<void> {
    const at = standings.get(sent.ref) ?? startOf(sent);
    if (at.busy) return;
    put(sent.ref, { ...at, busy: true, note: undefined });
    try {
        const { change } = await api.applyAssistantSetting(at.change);
        put(sent.ref, { change, state: 'applied', edit: change.edit });
        void useStore.getState().adoptAssistantChanges([change]);
    } catch (e) {
        const { status, data } = e as { status?: number; data?: { change?: AssistantChange | null; gone?: boolean; same?: boolean } };
        const now = data?.change;
        const message = e instanceof Error ? e.message : String(e);
        // Nothing left to press. By this very row's earlier press, whose answer was lost? Then it has its Undo.
        const settled = async (end: Standing) => {
            put(sent.ref, end);
            const own = await recorded(at.change);
            if (own?.state !== 'applied') return;
            put(sent.ref, own);
            void useStore.getState().adoptAssistantChanges([at.change]);
        };
        if (status === 409 && data?.gone) return settled({ ...at, state: 'gone' });
        if (status === 409 && now) {
            // Already as asked, by another hand: nothing left to press.
            const done = now.what === 'setting' ? sameSaid(now.from, now.to) : now.what === 'link_add' ? data.same === true : (now.what === 'link_switch' && now.link?.url === at.change.link?.url);
            return done ? settled({ change: now, state: 'same' }) : put(sent.ref, { change: now, state: 'waiting', note: message });
        }
        // No answer at all: it may have been made before the connection went. The record says.
        const made = status === undefined ? await recorded(at.change) : null;
        if (made?.state === 'applied') {
            put(sent.ref, made);
            void useStore.getState().adoptAssistantChanges([at.change]);
            return;
        }
        // Nobody to ask either: whether it was made is not known, so the row does not say.
        if (made === undefined) return put(sent.ref, { ...at, state: 'waiting', note: noAnswer });
        put(sent.ref, { ...at, state: 'failed' });
        useStore.getState().addToast('error', failTitle, message);
    }
}

async function undo(sent: AssistantChange, failTitle: string, noAnswer: string): Promise<void> {
    const at = standings.get(sent.ref) ?? startOf(sent);
    if (at.busy || at.edit == null) return;
    put(sent.ref, { ...at, busy: true, note: undefined });
    try {
        const r = await api.undoAssistantEdit(at.edit);
        put(sent.ref, { ...at, state: r.gone ? 'gone' : r.kept?.length ? 'kept' : 'undone' });
        void useStore.getState().adoptAssistantChanges([at.change]);
    } catch (e) {
        const now = (e as { status?: number }).status === undefined ? await recorded(at.change) : null;
        if (now && now.edit === at.edit && now.state !== 'applied') {
            put(sent.ref, now);
            void useStore.getState().adoptAssistantChanges([at.change]);
            return;
        }
        // Nobody to ask: it may be undone, so the row says neither.
        if (now === undefined) return put(sent.ref, { ...at, note: noAnswer });
        put(sent.ref, { ...at, note: undefined });
        useStore.getState().addToast('error', failTitle, e instanceof Error ? e.message : String(e));
    }
}

/** A value as the settings page says it. */
function Value({ of: said }: { of: SaidValue }) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const words = said.list ? listFormat(said.list.map(name => t(name)))
        : said.k ? t(said.k, said.n === undefined ? {} : { n: num(said.n) })
            : said.colour ? said.colour
                : said.n === undefined ? said.text ?? ''
                    : said.unit === 'percent' ? percent(said.n) : num(said.n);
    return (
        <span className="inline-flex max-w-full items-center gap-1.5">
            {said.colour && <span aria-hidden="true" className="h-3.5 w-3.5 shrink-0 rounded-full border border-control" style={{ backgroundColor: said.colour }} />}
            <bdi className="min-w-0 break-words">{words}</bdi>
        </span>
    );
}

/** An address broken over lines at its own joints: a site cut inside a word reads as another site. */
const atJoints = (text: string) => text.split(/(?=[./?&#])/).map((part, i) => <Fragment key={i}>{i > 0 && <wbr />}{part}</Fragment>);

/** The address a link opens, whole, with the site it belongs to standing out from the rest. */
function Address({ url }: { url: string }) {
    const [, scheme = '', host = '', rest = url] = url.match(/^(https?:\/\/)([^/?#]*)(.*)$/i) ?? [];
    return (
        <p className="text-help text-muted">
            <bdi dir="ltr" className="[overflow-wrap:anywhere]">{scheme}<span className="text-normal">{atJoints(host)}</span><wbr />{atJoints(rest)}</bdi>
        </p>
    );
}

function ChangeRow({ change: sent, fresh }: { change: AssistantChange; fresh: boolean }) {
    const { t } = useTranslation();
    const standing = useSyncExternalStore(subscribe, () => standings.get(sent.ref));
    const { change, state, edit, busy, note } = standing ?? startOf(sent);
    const slow = useLasting(!!busy, 400);
    const { ref } = sent;

    // An answer opened again: whether it was pressed or taken back since is on record.
    useEffect(() => {
        if (fresh || standings.has(ref)) return;
        // Not reached: it stands as it was stored; a press is judged by the server.
        void recorded(sent).then(found => { if (found && !standings.has(ref)) put(ref, found); });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ref, fresh]);

    const { what, link } = change;
    const name = what === 'setting' ? t(change.label ?? '') : link?.name ?? '';
    const [from, to]: (SaidValue | undefined)[] = what === 'setting' ? [change.from, change.to]
        : what === 'link_switch' ? [{ k: change.enabled ? 'Off' : 'On' }, { k: change.enabled ? 'On' : 'Off' }] : [];
    const words = what === 'link_add' ? { icon: Plus, press: t("Add"), before: t("Not added yet"), after: t("Added"), same: t("Already one of your search links") }
        : what === 'link_remove' ? { icon: Trash2, press: t("Remove"), before: t("Not removed yet"), after: t("Removed"), same: '' }
            : { icon: Check, press: t("Apply"), before: t("Not changed yet"), after: t("Applied"), same: t("Already like this") };
    const applied = state === 'applied';
    // What became of the press, and no more: the line at the top of the panel says the connection is gone.
    const noAnswer = t("No answer yet. Try again.");
    const pressable = applied ? edit != null : state === 'waiting' || state === 'undone' || state === 'failed';

    return (
        <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
            <div className="min-w-0 flex-[1_1_9rem] space-y-0.5">
                <p className="flex flex-wrap items-center gap-x-2 text-help leading-6 text-normal">
                    <bdi className="font-medium text-strong">{name}</bdi>
                    {to && (
                        <span className="inline-flex max-w-full flex-wrap items-center gap-x-1.5">
                            {from && !sameSaid(from, to) && (
                                <>
                                    <Value of={from} />
                                    <ArrowRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted" />
                                    <span className="sr-only">{t("becomes")}</span>
                                </>
                            )}
                            <Value of={to} />
                        </span>
                    )}
                </p>
                {/* Whole, never a host alone: this is where the words of a search go. */}
                {link && (what !== 'link_switch' || change.enabled) && <Address url={link.url} />}
                <div role="status">
                    {applied && note ? <ActionState tone="warning">{note}</ActionState>
                        : applied ? <ActionState tone="done">{words.after}</ActionState>
                        : state === 'undone' ? <ActionState plain>{t("Undone")}</ActionState>
                            : state === 'same' ? <ActionState>{words.same}</ActionState>
                                : state === 'kept' ? <ActionState plain>{t("Kept: it was changed again since.")}</ActionState>
                                    : state === 'gone' ? <ActionState plain>{t("No longer one of your search links")}</ActionState>
                                        : state === 'failed' ? <ActionState tone="warning">{t("Not changed")}</ActionState>
                                            : note ? <ActionState tone="warning">{note}</ActionState>
                                                : <ActionState tone="waiting">{words.before}</ActionState>}
                </div>
            </div>
            {pressable && (
                <div className="ms-auto flex max-w-full">
                    <ActionToggle
                        done={applied} again={state === 'undone' || state === 'failed'} busy={slow}
                        icon={words.icon} label={words.press} steady describe={name}
                        againLabel={state === 'failed' ? t("Try again") : what === 'link_add' ? t("Add again") : what === 'link_remove' ? words.press : undefined}
                        onDo={() => void apply(sent, t("Could not apply the change"), noAnswer)}
                        onUndo={() => void undo(sent, t("Could not undo the change"), noAnswer)}
                    />
                </div>
            )}
        </li>
    );
}

/** The changes a turn's lookups carry, in the order they were asked for. */
export const changesOf = (actions: AiAction[] | null | undefined): AssistantChange[] =>
    (actions ?? []).flatMap(a => (a.change?.ref ? [a.change] : []));

export default function AssistantChanges({ actions, fresh }: {
    actions: AiAction[] | null | undefined;
    /** This page watched the answer arrive: what it saved is news to the screens here. */
    fresh: boolean;
}) {
    const { t } = useTranslation();
    const changes = changesOf(actions);
    const saved = changes.filter(c => c.state === 'applied').map(c => c.ref).join();

    useEffect(() => {
        if (fresh) adoptSaved(actions);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [saved, fresh]);

    const settings = changes.filter(c => c.what === 'setting');
    const links = changes.filter(c => c.what !== 'setting');
    return (
        <>
            {[{ key: 'settings', icon: SlidersHorizontal, heading: t("Settings"), rows: settings }, { key: 'links', icon: Link2, heading: t("Search links"), rows: links }]
                .filter(box => box.rows.length > 0)
                .map(box => (
                    <ActionBlock key={box.key} icon={box.icon} heading={box.heading} data-assistant-changes={box.key}>
                        <ul className="divide-y divide-hairline">
                            {box.rows.map(c => <ChangeRow key={c.ref} change={c} fresh={fresh} />)}
                        </ul>
                    </ActionBlock>
                ))}
        </>
    );
}
