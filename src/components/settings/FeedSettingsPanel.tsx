import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { settingTargetId } from '../../utils/settingTarget';
import { api } from '../../api';
import { switchSaver } from '../../utils/switchSaver';
import { useStore } from '../../store';
import Switch from '../ui/Switch';
import Stepper from '../ui/Stepper';
import { Button } from '../ui/Button';
import { SettingRow } from '../ui/SettingRow';
import { ListSection } from '../ui/List';

/**
 * Settings → Learning → "Your feed" and "Ready before you get there": the dials
 * behind the home stream, and what is made for it in advance.
 *
 * Each of these is a setting (`getFeedSettings` on the server clamps them),
 * shown with the sentence that says what it changes, because "focus total: 6"
 * is a number and "teach six topics at once" is a decision. The defaults are
 * the feed's own constants, so a learner who never opens this gets a sensible
 * feed.
 */

type NumberKey = 'feed_focus_total' | 'feed_focus_per_project' | 'feed_due_per_day' | 'feed_new_per_project' | 'feed_recall_per_batch' | 'feed_max_parts';
type BoolKey = 'feed_practice' | 'feed_widgets' | 'feed_prepare_check' | 'feed_prepare_cards' | 'feed_draw_ahead';

const NUMBER_DEFAULTS: Record<NumberKey, number> = {
    feed_focus_total: 6,
    feed_focus_per_project: 3,
    feed_due_per_day: 60,
    feed_new_per_project: 10,
    feed_recall_per_batch: 4,
    feed_max_parts: 5,
};
const NUMBER_BOUNDS: Record<NumberKey, [number, number]> = {
    feed_focus_total: [1, 20],
    feed_focus_per_project: [1, 10],
    feed_due_per_day: [0, 500],
    feed_new_per_project: [0, 100],
    feed_recall_per_batch: [0, 10],
    feed_max_parts: [1, 5],
};

const DEFAULT_NUMS = Object.fromEntries(Object.entries(NUMBER_DEFAULTS).map(([k, v]) => [k, String(v)])) as Record<NumberKey, string>;

/** The switches each page shows, for its own reset. */
const PAGE_SWITCHES: Record<'feed' | 'ahead', BoolKey[]> = {
    feed: ['feed_practice'],
    ahead: ['feed_draw_ahead', 'feed_widgets', 'feed_prepare_check', 'feed_prepare_cards'],
};

export default function FeedSettingsPanel({ page, active }: { page: 'feed' | 'ahead'; active: boolean }) {
    const { t: tr } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [nums, setNums] = useState<Record<NumberKey, string>>(DEFAULT_NUMS);
    const [bools, setBools] = useState<Record<BoolKey, boolean>>(
        { feed_practice: true, feed_widgets: true, feed_prepare_check: true, feed_prepare_cards: true, feed_draw_ahead: true });
    const [loaded, setLoaded] = useState(false);

    const load = useCallback(async () => {
        try {
            const s = await api.getSettings();
            setNums(prev => {
                const next = { ...prev };
                for (const k of Object.keys(NUMBER_DEFAULTS) as NumberKey[]) {
                    // 0 is a real stored value where the lower bound is 0 (it turns that
                    // part of the feed off), so only a number that failed to parse falls
                    // back to the default. A stored number is shown as the server reads
                    // it, inside the same bounds (a 0 where the bound is 1 reads as 1).
                    if (s[k] !== undefined && s[k] !== '') {
                        const stored = parseInt(s[k], 10);
                        const [lo, hi] = NUMBER_BOUNDS[k];
                        next[k] = String(Number.isFinite(stored) ? Math.max(lo, Math.min(hi, stored)) : NUMBER_DEFAULTS[k]);
                    }
                }
                return next;
            });
            setBools({
                feed_practice: !(s.feed_practice === 'false' || s.feed_practice === '0'),
                feed_widgets: !(s.feed_widgets === 'false' || s.feed_widgets === '0'),
                feed_prepare_check: !(s.feed_prepare_check === 'false' || s.feed_prepare_check === '0'),
                feed_prepare_cards: !(s.feed_prepare_cards === 'false' || s.feed_prepare_cards === '0'),
                feed_draw_ahead: !(s.feed_draw_ahead === 'false' || s.feed_draw_ahead === '0'),
            });
            setLoaded(true);
        } catch { /* keep the defaults on screen */ }
    }, []);
    useEffect(() => { if (active && !loaded) void load(); }, [active, loaded, load]);

    const setNumber = async (key: NumberKey, value: number) => {
        const [lo, hi] = NUMBER_BOUNDS[key];
        const clamped = Math.max(lo, Math.min(hi, Math.round(value)));
        setNums(prev => ({ ...prev, [key]: String(clamped) }));
        try {
            await api.setSetting(key, String(clamped));
        } catch (e: any) {
            addToast('error', tr("Failed to save"), e.message);
        }
    };
    /** What the field currently holds, as a number the buttons and the bounds can use. */
    const numberValue = (key: NumberKey) => {
        const n = parseInt(nums[key], 10);
        return Number.isFinite(n) ? n : NUMBER_DEFAULTS[key];
    };
    // One saver per switch: a failed save puts it back where the stored value is.
    const boolSavers = useRef(new Map<BoolKey, ReturnType<typeof switchSaver>>()).current;
    const saveBool = async (key: BoolKey, value: boolean) => {
        let save = boolSavers.get(key);
        if (!save) boolSavers.set(key, save = switchSaver());
        try {
            await save(value, on => setBools(prev => ({ ...prev, [key]: on })), () => api.setSetting(key, value ? 'true' : 'false'));
        } catch (e: any) {
            addToast('error', tr("Failed to save"), e.message);
        }
    };
    /** Puts back what THIS page shows, and nothing the other one does. */
    const resetPage = async () => {
        const numbers = page === 'feed' ? Object.keys(NUMBER_DEFAULTS) as NumberKey[] : [];
        const switches = PAGE_SWITCHES[page];
        if (numbers.length) setNums(DEFAULT_NUMS);
        setBools(prev => ({ ...prev, ...Object.fromEntries(switches.map(key => [key, true])) }));
        try {
            await Promise.all([
                ...numbers.map(key => api.setSetting(key, String(NUMBER_DEFAULTS[key]))),
                ...switches.map(key => api.setSetting(key, 'true')),
            ]);
            addToast('success', tr("Saved"), tr("Feed settings reset to their defaults."));
        } catch (e: any) {
            addToast('error', tr("Failed to save"), e.message);
        }
    };

    /**
     * A dial, on the app's one Stepper (`ui/Stepper.tsx`) rather than a second
     * hand-built one. The native `type=number` spinner is still hidden inside
     * it, for the reason it always was: two 6px OS-drawn arrows that ignore the
     * theme and cannot be hit with a finger.
     */
    /** `target` is the row's id for a link into Settings (`settingTargetId`). */
    const numberRow = (key: NumberKey, label: string, help?: string, target?: string) => {
        const [lo, hi] = NUMBER_BOUNDS[key];
        // A ±1 button is useless over a 0–500 range, so the step follows it.
        const step = hi > 100 ? 5 : 1;
        const id = `feed-${key}`;
        return (
            <SettingRow
                id={target}
                label={label}
                hint={help}
                htmlFor={id}
                control={
                    <Stepper
                        id={id}
                        label={label}
                        value={numberValue(key)}
                        min={lo}
                        max={hi}
                        step={step}
                        onChange={n => void setNumber(key, n)}
                    />
                }
            />
        );
    };
    /**
     * An on/off dial: the same row as a number, with the app's one Switch on
     * the right, under number rows whose control is on the right too, so one
     * kind of setting reads as one kind. The name alone is the label, so a tap
     * in the middle of the explanation changes nothing.
     */
    const boolRow = (key: BoolKey, label: string, help: string, target?: string) => {
        const id = `feed-${key}`;
        return (
            <SettingRow
                id={target}
                label={label}
                hint={help}
                htmlFor={id}
                control={<Switch id={id} label={label} checked={bools[key]} onChange={v => void saveBool(key, v)} />}
            />
        );
    };

    const reset = (
        <Button variant="quiet" onClick={() => void resetPage()}>
            {tr("Reset to defaults")}
        </Button>
    );

    // What is made while you do something else, before you reach it.
    if (page === 'ahead') {
        return (
            <>
                <ListSection>
                {/* A lesson's animation drawn when the reader scrolls to it
                    meant watching a model draw it there and then. Drawn
                    ahead, the next lessons' first, before more are written. */}
                {boolRow('feed_draw_ahead', tr("Draw a lesson's animations ahead of time"), tr("Animations and simulations are ready when you reach them. Off saves the model call each one costs."), settingTargetId('feed-draw-ahead'))}
                {/* Named for WHEN, not what: "Interactive widgets in lessons"
                    read as the same switch as the AI section's "Interactive
                    widgets" kind, which says whether the tutor may draw one
                    at all. This one builds a topic's widget ahead of time. */}
                {boolRow('feed_widgets', tr("Build a topic's widget ahead of time"), tr("One hands-on widget per topic, where it helps. Off saves the model call it costs."), settingTargetId('feed-widgets'))}
                {/* THE WAIT THESE REMOVE IS REAL: a mastery check that generates
                    its questions the moment you open it ends every topic on a
                    spinner. Written ahead, in the
                    background, after everything the reader is actually looking
                    at — and only for the topics the feed is already teaching. */}
                {boolRow('feed_prepare_check', tr("Write the mastery check ahead of time"), tr("So the check opens at once instead of while you wait."), settingTargetId('feed-prepare-check'))}
                {boolRow('feed_prepare_cards', tr("Write flashcards ahead of time"), tr("A few cards per taught topic. They start appearing in your feed."), settingTargetId('feed-prepare-cards'))}
                </ListSection>
                {reset}
            </>
        );
    }
    return (
        <>
            <ListSection heading={tr("How much at once")}>
                {numberRow('feed_focus_total', tr("Topics taught at once"), tr("The open topics your feed goes round."), settingTargetId('feed-topics'))}
                {numberRow('feed_focus_per_project', tr("…of which from one course"), tr("Keeps one busy course from filling every slot."))}
                {numberRow('feed_due_per_day', tr("Flashcard reviews per day"), tr("Due cards over this number wait for the next day."), settingTargetId('feed-reviews'))}
                {numberRow('feed_new_per_project', tr("New flashcards per course per day"), tr("Cards you have never seen. A deck can set its own."), settingTargetId('feed-new-cards'))}
                {numberRow('feed_recall_per_batch', tr("Recall questions per batch"), tr("From topics you mastered a while ago. 0 is off."), settingTargetId('feed-recall'))}
            </ListSection>
            <ListSection heading={tr("What is generated for a topic")} footer={tr("Changes apply to the next batch of cards; lessons already written are kept.")}>
                {numberRow('feed_max_parts', tr("Lesson parts per topic, at most"), tr("A small topic gets fewer."), settingTargetId('feed-parts'))}
                {/* THIS AND THE WIDGET ROW BELOW ARE PERMISSION, NOT A PROMISE. On is the AI
                    being allowed to add one; whether a given topic gets one is
                    its own decision — some subjects cannot be worked by hand at
                    all, and a topic with nothing to vary has no widget in it. A
                    row that said "after a topic's lessons, one exercise" read as
                    a guarantee, and every topic that arrived without one then
                    looked like a fault. */}
                {boolRow('feed_practice', tr("Paper exercises"), tr("Work one by hand and photograph it for marking. Many topics get none."), settingTargetId('feed-paper'))}
            </ListSection>
            {reset}
        </>
    );
}
