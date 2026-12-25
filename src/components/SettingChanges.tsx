import { useLayoutEffect, useSyncExternalStore } from 'react';
import { ArrowRight, Check, SlidersHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { useStore } from '../store';
import {
    isColourSetting, sameSettingValue, settingName, settingValueName, storedSettingValue, type SettingChange, type SettingKey,
} from '../utils/assistantSettings';
import { beginRun, patchRow, runOf, settingState, subscribeRuns, type SettingValue } from '../utils/settingRuns';
import { A11Y_KEYS, type A11yPrefs } from '../utils/accessibility';
import { ActionBlock, ActionState, ActionToggle } from './ActionBlock';
import { useLasting } from '../hooks/useLasting';

type Store = ReturnType<typeof useStore.getState>;

/** Settings row → store field, for the accessibility rows. */
const A11Y_FIELD_OF = Object.fromEntries(
    Object.entries(A11Y_KEYS).map(([field, row]) => [row, field]),
) as Record<string, keyof A11yPrefs>;

/** What a setting holds now, written as the marker writes it (a switch is `on`/`off`). */
function heldNow(s: Store, key: SettingKey): SettingValue {
    switch (key) {
        // The CHOICE, not the mode it resolves to: undoing "dark" on a library
        // that followed the system follows the system again.
        case 'theme': return s.themeChoice;
        case 'theme_tint': return s.themeTint;
        case 'accent_color': return s.accentColor;
        case 'ui_scale': return s.uiScale;
        case 'ui_language': return s.uiLanguage;
        case 'number_format': return s.numberFormat;
        case 'key_shortcuts': return s.keyShortcuts ? 'on' : 'off';
        default: {
            const v = s.a11y[A11Y_FIELD_OF[key]];
            return typeof v === 'boolean' ? (v ? 'on' : 'off') : v;
        }
    }
}

/** Write one setting through the setter its own control in Settings calls. */
async function write(s: Store, key: SettingKey, value: SettingValue): Promise<void> {
    switch (key) {
        case 'theme': return s.setTheme(value as never);
        case 'theme_tint': return s.setThemeTint(String(value));
        case 'accent_color': return s.setAccentColor(String(value));
        case 'ui_scale': return s.setUiScale(Number(value));
        case 'ui_language': return s.setUiLanguage(String(value));
        case 'number_format': return s.setNumberFormat(String(value));
        case 'key_shortcuts': return s.setKeyShortcuts(value === 'on');
        default: {
            const field = A11Y_FIELD_OF[key];
            const held = s.a11y[field];
            const next = typeof held === 'boolean' ? value === 'on' : typeof held === 'number' ? Number(value) : String(value);
            return s.setA11y(field, next as never);
        }
    }
}

/**
 * Put one setting to a value and record how it went. Each on its own: one that
 * is refused leaves the others applied, and says so on its own row.
 *
 * A setter resolves whether or not the save arrived (the store puts the old
 * value back and says why), so what the setting holds afterwards is the answer.
 */
async function put(turn: string, key: SettingKey, value: SettingValue, press: 'arrived' | 'apply' | 'undo', heldIn?: number): Promise<void> {
    const undoing = press === 'undo';
    const s = useStore.getState();
    const from = heldNow(s, key);
    // A press on Apply starts from what is there now, so Undo brings THAT back;
    // the change as it arrived keeps the `before` it was claimed with.
    patchRow(turn, key, { busy: true, failed: false, undone: undoing, ...(press === 'apply' ? { before: from } : {}) });
    let threw: unknown = null;
    try { await write(s, key, value); } catch (e) { threw = e; }
    const held = heldNow(useStore.getState(), key);
    const refused = !sameSettingValue(key, held, value) && sameSettingValue(key, held, from);
    patchRow(turn, key, { busy: false, failed: refused && !undoing, ...(refused && undoing ? { undone: false } : {}) });
    // For the next turn's "undo that". Without it the change stands, and Undo here still knows.
    if (heldIn && sameSettingValue(key, held, value)) void api.noteSettingPressed(undoing ? { messageId: heldIn, key, was: value, undone: true } : { messageId: heldIn, key, was: from }).catch(() => { });
    if (threw) s.addToast('error', settingName(key), threw instanceof Error ? threw.message : String(threw));
}

/** A value by name, with its swatch where it is a colour. */
function Value({ of: key, value }: { of: SettingKey; value: SettingValue }) {
    return (
        <span className="inline-flex max-w-full items-center gap-1.5">
            {isColourSetting(key) && (
                <span aria-hidden="true" className="h-3.5 w-3.5 shrink-0 rounded-full border border-control" style={{ backgroundColor: String(value) }} />
            )}
            <bdi className="min-w-0 break-words">{settingValueName(key, value)}</bdi>
        </span>
    );
}

function SettingRow({ change, turn, claimed, stored, heldIn }: { change: SettingChange; turn: string; claimed: boolean; stored?: unknown; heldIn?: number }) {
    const { t } = useTranslation();
    const { key, value: after } = change;
    const now = useStore(s => heldNow(s, key));
    const run = useSyncExternalStore(subscribeRuns, () => runOf(turn));
    const own = run?.[key];
    // This page's own record, else what the server stored with the answer.
    const before = own?.before ?? storedSettingValue(key, stored) ?? undefined;
    const slow = useLasting(!!own?.busy, 400);
    const state = settingState({ ...own, before }, after, now, (a, b) => sameSettingValue(key, a, b));
    const name = settingName(key);
    const applying = !claimed || slow;

    return (
        <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
            <div className="min-w-0 flex-[1_1_9rem] space-y-0.5">
                <p className="flex flex-wrap items-center gap-x-2 text-help leading-6 text-normal">
                    <span className="font-medium text-strong">{name}</span>
                    <span className="inline-flex max-w-full flex-wrap items-center gap-x-1.5">
                        {before !== undefined && state !== 'same' && (
                            <>
                                <Value of={key} value={before} />
                                <ArrowRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted" />
                                <span className="sr-only">{t("becomes")}</span>
                            </>
                        )}
                        <Value of={key} value={after} />
                    </span>
                </p>
                {/* Always one line of state, so a press never moves what is under it. */}
                <div role="status">
                    {applying ? <ActionState tone="busy">{t("Applying…")}</ActionState>
                        : state === 'applied' ? <ActionState tone="done">{t("Applied")}</ActionState>
                            : state === 'same' ? <ActionState>{t("Already like this")}</ActionState>
                                : state === 'failed' ? <ActionState tone="warning">{t("Not changed")}</ActionState>
                                    : state === 'undone' ? <ActionState plain>{t("Undone")}</ActionState>
                                        : <ActionState plain><bdi>{t("Now: {{value}}", { value: settingValueName(key, now) })}</bdi></ActionState>}
                </div>
            </div>
            {claimed && state !== 'same' && !(state === 'applied' && before === undefined) && (
                <div className="ms-auto flex max-w-full">
                    <ActionToggle
                        done={state === 'applied'} again={state === 'undone' || state === 'failed'} busy={slow}
                        icon={Check} label={t("Apply")} againLabel={state === 'failed' ? t("Try again") : undefined} steady
                        describe={name}
                        // The ledger's own flag, not this render's: two presses
                        // in one frame are one write.
                        onDo={() => { if (!runOf(turn)?.[key]?.busy) void put(turn, key, after, 'apply', heldIn); }}
                        onUndo={() => { if (!runOf(turn)?.[key]?.busy && before !== undefined) void put(turn, key, before, 'undo', heldIn); }}
                    />
                </div>
            )}
        </li>
    );
}

/**
 * The settings an answer changed: each one with what it was, what it is, and
 * the way back and forth.
 *
 * APPLIED, not offered. Everything on the whitelist (utils/assistantSettings.ts)
 * is visible the instant it lands, so a confirm step would ask the learner to
 * approve a change they can simply SEE. WITH AN UNDO, not a toast: the change
 * was made on a model's reading of a sentence, so a wrong one is a normal
 * outcome, and the way back has to stand next to what caused it and still be
 * there a minute later.
 *
 * Applied exactly ONCE per turn, guarded by the ledger in `settingRuns.ts`
 * rather than by the value having changed: re-reading yesterday's conversation
 * must not re-apply yesterday's changes, and a learner who undid one must not
 * find it re-applied when the message remounts. `record` is that re-read: it
 * changes nothing by itself. Its rows still say where each setting stands NOW
 * and offer the press that is true of it, since both are read from the setting
 * and not from what the answer once did.
 */
export default function SettingChanges({ changes, turnKey, record = false, stored, heldIn }: {
    changes: SettingChange[];
    /** Stable per message; the apply-once guard is keyed on it. */
    turnKey: string;
    record?: boolean;
    /** What each setting held before this answer, as the server stored it. */
    stored?: Record<string, unknown> | null;
    /** The stored message, when the server held its settings back: a press is kept with it. */
    heldIn?: number;
}) {
    const { t } = useTranslation();
    const run = useSyncExternalStore(subscribeRuns, () => runOf(turnKey));

    // Before the paint, so the block is never seen offering what it is about to do.
    useLayoutEffect(() => {
        if (record || !changes.length || runOf(turnKey)) return;
        const s = useStore.getState();
        // The server's note of what each held outranks this screen: on a second
        // device the change may be here already, and "before" is not what it is now.
        const before = changes.map(c => [c.key, storedSettingValue(c.key, stored?.[c.key]) ?? heldNow(s, c.key)]);
        if (!beginRun(turnKey, Object.fromEntries(before))) return;
        for (const c of changes) if (!sameSettingValue(c.key, heldNow(s, c.key), c.value)) void put(turnKey, c.key, c.value, 'arrived');
        // `changes` is derived from the message text, which is stable for a
        // given turn: keying the guard on it is what makes this safe against
        // the re-renders a streaming panel does constantly.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [turnKey, record]);

    if (!changes.length) return null;
    return (
        <ActionBlock icon={SlidersHorizontal} heading={t("Settings")} data-setting-changes="">
            <ul className="divide-y divide-hairline">
                {changes.map(c => (
                    <SettingRow key={c.key} change={c} turn={turnKey} claimed={record || !!run} stored={stored?.[c.key]} heldIn={heldIn} />
                ))}
            </ul>
        </ActionBlock>
    );
}
