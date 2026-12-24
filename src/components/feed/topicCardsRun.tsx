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
 * of them and wrong before an exam, so the page offers to go on now. `missed`
 * runs the ones answered Again today, which the stream itself never lists.
 */
export function useTopicCardsRun(cards: TopicCards | null): { label: string; open: () => Promise<void>; missed: (() => Promise<void>) | null; busy: boolean; run: ReactNode } | null {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const loadFeed = useStore(s => s.loadFeed);
    const [run, setRun] = useState<Flashcard[] | null>(null);
    const [busy, setBusy] = useState(false);
    if (!cards || (!cards.total && !run)) return null;

    const start = async (pick: (all: Flashcard[]) => Flashcard[]) => {
        setBusy(true);
        try {
            const all = (await Promise.all(cards.nodeIds.map(api.getFlashcards))).flat().filter(c => !isReportedCard(c));
            const list = pick(all);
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
        open: () => start(all => { const waiting = all.filter(owed); return cards.waiting && waiting.length ? waiting : all; }),
        missed: cards.missed.length ? () => start(all => all.filter(c => cards.missed.includes(c.id))) : null,
        busy,
        run: run && <PictureRun onClose={close}><FlashcardView flashcards={run} onClose={close} onDelete={() => {}} /></PictureRun>,
    };
}
