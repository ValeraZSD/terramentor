import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { useStore } from '../../store';
import type { Flashcard, TopicCards } from '../../types';
import { isReportedCard } from '../../utils/srs';
import { lostWithServer } from '../../utils/serverReach';
import PictureRun from '../covers/PictureRun';
import FlashcardView from '../FlashcardView';

/** New, or due now: what `waiting` counts (`topicCardsLeft`, server/feed.js). */
const owed = (c: Flashcard) => !c.next_review || Date.parse(c.next_review) <= Date.now();

/**
 * The run behind a topic's own page: its waiting cards, or all of them when
 * none wait. The day's limits spread cards over days, which is right for most
 * of them and wrong before an exam, so the page offers to go on now.
 */
export function useTopicCardsRun(cards: TopicCards | null): { label: string; open: () => Promise<void>; busy: boolean; run: ReactNode } | null {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const loadFeed = useStore(s => s.loadFeed);
    const [run, setRun] = useState<Flashcard[] | null>(null);
    const [busy, setBusy] = useState(false);
    if (!cards || (!cards.total && !run)) return null;

    const open = async () => {
        setBusy(true);
        try {
            const all = (await Promise.all(cards.nodeIds.map(api.getFlashcards))).flat().filter(c => !isReportedCard(c));
            const waiting = all.filter(owed);
            const list = cards.waiting && waiting.length ? waiting : all;
            if (list.length) setRun(list);
        } catch (e: any) {
            if (!(await lostWithServer(e))) addToast('error', t("Couldn't load these cards"), e?.message);
        } finally {
            setBusy(false);
        }
    };
    const close = () => {
        setRun(null);
        // What was rated is no longer waiting.
        void loadFeed(useStore.getState().feedScope);
    };
    return {
        label: cards.waiting ? t("Study them now") : t("Practise all"),
        open,
        busy,
        run: run && <PictureRun onClose={close}><FlashcardView flashcards={run} onClose={close} onDelete={() => {}} /></PictureRun>,
    };
}
