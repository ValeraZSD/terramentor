import { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { api } from '../../api';
import { onAnswerSettled } from '../../offline/answerSender';
import { QUIET } from '../../offline/answerStore';
import { useStore } from '../../store';
import type { BreaksData } from './breakData';

// One copy for the whole app: days off added in a course's plan, in Settings or
// by the assistant show on Today at once.
const useData = create<{ data: BreaksData | null; asked: boolean }>(() => ({ data: null, asked: false }));
let newest = 0;

const load = () => {
    const mine = ++newest;
    // Refused, the screen goes on without it.
    api.getBreaks().then(data => { if (mine === newest) useData.setState({ data, asked: true }); }, () => useData.setState({ asked: true }));
};

// An answer that waited for the computer was counted on screen when it was given:
// `stamp` does not move again when it arrives. Several arrive one after another,
// and are asked about once.
let soon: ReturnType<typeof setTimeout> | undefined;
onAnswerSettled(({ answer, watched }) => {
    if (watched || QUIET.has(answer.kind) || !useData.getState().asked) return;
    clearTimeout(soon);
    soon = setTimeout(load, 300);
});

/**
 * The learner's days off and the plan for coming back, with the writes on them.
 * `stamp`: what the answer depends on beside the writes here (the day, the cards
 * answered); it is read again when that changes.
 */
export function useBreaks(on = true, stamp: string | number = '') {
    const { t } = useTranslation();
    const data = useData(s => s.data);
    /** Has the first answer come? Until then a screen cannot know it is a day off. */
    const asked = useData(s => s.asked);
    useEffect(() => { if (on) load(); }, [on, stamp]);
    /** One write: the view it made once it is stored, null when it is refused, which is said. */
    const write = useCallback(async (call: Promise<BreaksData>): Promise<BreaksData | null> => {
        const before = useData.getState().data;
        try {
            const data = await call;
            newest++;
            useData.setState({ data, asked: true });
            const askedFor = (d: BreaksData | null) => JSON.stringify([d?.current ?? null, d?.catchUp?.todayLeft ?? null]);
            // It is stored: a screen that could not be read again does not undo that.
            useStore.getState().planMoved(askedFor(before) !== askedFor(data)).catch(() => { });
            return data;
        } catch (err) {
            useStore.getState().addToast('error', t("Your plan was not changed"), err instanceof Error ? err.message : undefined);
            // Refused because the plan is not what this screen shows: another window or computer changed it.
            load();
            return null;
        }
    }, [t]);
    return { data, asked, write, load };
}
