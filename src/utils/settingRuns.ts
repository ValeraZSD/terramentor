import type { SettingKey } from './assistantSettings';

/**
 * What each assistant turn did to the settings, kept OUTSIDE the block that
 * shows it.
 *
 * The block remounts whenever its message does, and a message remounts at
 * least once in its life: it is drawn under a provisional id while the turn
 * settles, and a history reload (the panel re-reads the conversation every
 * time the tab comes back) swaps that for the database's id. When the
 * apply-once guard and the before-values lived in the component, the remount
 * claimed the turn a second time, read the ALREADY-CHANGED values as "before",
 * and its Undo restored what was on screen. An Undo pressed before the reload
 * was worse off still: the remount re-applied the change.
 *
 * Keyed by the turn (the drawer resolves both ids to the stored one), and held
 * for the life of the page. After a reload nothing is here: an old turn applies
 * nothing by itself, and what its rows offer is read from the settings as they
 * are now and from what the server stored with the answer.
 */
export type SettingValue = string | number;

/** What this page did with one change. Everything else is read from the live setting. */
export interface SettingRow {
    /** What the setting held before the change, for Undo. */
    before?: SettingValue;
    /** The last press here put it back. */
    undone?: boolean;
    /** A write is on its way: a second press does nothing until it answers. */
    busy?: boolean;
    /** The last apply did not hold: the write was refused, or never arrived. */
    failed?: boolean;
}

export type SettingRun = Partial<Record<SettingKey, SettingRow>>;

const runs = new Map<string, SettingRun>();
const listeners = new Set<() => void>();

const save = (turn: string, run: SettingRun) => {
    runs.set(turn, run);
    for (const heard of listeners) heard();
};

/** Claim a turn. True only the first time: the caller applies then, never again. */
export function beginRun(turn: string, before: Partial<Record<SettingKey, SettingValue>>): boolean {
    if (runs.has(turn)) return false;
    save(turn, Object.fromEntries(Object.entries(before).map(([key, value]) => [key, { before: value }])) as SettingRun);
    return true;
}

export function runOf(turn: string): SettingRun | undefined {
    return runs.get(turn);
}

export function patchRow(turn: string, key: SettingKey, patch: SettingRow): void {
    const run = runs.get(turn) ?? {};
    save(turn, { ...run, [key]: { ...run[key], ...patch } });
}

/** Once no write from a block is on its way: a settings read before that would answer with the old value. */
export function runsSettled(): Promise<void> {
    const busy = () => [...runs.values()].some(run => Object.values(run).some(row => row.busy));
    return new Promise(done => {
        if (!busy()) return done();
        const stop = subscribeRuns(() => { if (!busy()) { stop(); done(); } });
    });
}

/** For `useSyncExternalStore`: a run is replaced, never edited, so its identity is its version. */
export function subscribeRuns(heard: () => void): () => void {
    listeners.add(heard);
    return () => { listeners.delete(heard); };
}

/**
 * Where a change stands, read from what the setting holds NOW.
 *
 * Never from what the block remembers doing: the same setting can be changed in
 * Settings, by a later answer or on another device, and a row that went on
 * saying "Applied" then would be wrong about the screen beside it.
 */
export type SettingState = 'applied' | 'same' | 'undone' | 'failed' | 'other';

export function settingState(row: SettingRow, after: SettingValue, now: SettingValue, same: (a: SettingValue, b: SettingValue) => boolean): SettingState {
    if (same(now, after)) return row.before !== undefined && same(row.before, after) ? 'same' : 'applied';
    if (row.failed) return 'failed';
    if (row.undone && row.before !== undefined && same(now, row.before)) return 'undone';
    return 'other';
}
