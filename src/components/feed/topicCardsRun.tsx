import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { useStore } from '../../store';
import type { Flashcard, TopicCards } from '../../types';
import { cardsAsRated, owed } from '../../offline/ratings';
import { isReportedCard } from '../../utils/srs';
import { lostWithServer } from '../../utils/serverReach';
import { CardsOverPage } from '../overlays';

/**
 * The run behind a topic's own page: its waiting cards, or all of them when
 * none wait. The day's limits spread cards over days, which is right for most
 * of them and wrong before an exam, so the page offers to go on now. `missed`
 * runs the ones answered Again today, which the stream itself never lists.
 *
 * `run` is drawn in one place, whatever the page behind it shows: that page
 * changes while the cards are answered, and a run drawn inside one of its
 * states would start again or go with it.
 */
export interface TopicCardsRun { label: string; open: () => Promise<void>; missed: (() => Promise<void>) | null; busy: boolean }

export function useTopicCardsRun(cards: TopicCards | null): { offer: TopicCardsRun | null; run: ReactNode } {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const loadFeed = useStore(s => s.loadFeed);
    const [run, setRun] = useState<Flashcard[] | null>(null);
    const [busy, setBusy] = useState(false);
    const start = async (nodeIds: number[], pick: (all: Flashcard[]) => Flashcard[]) => {
        setBusy(true);
        try {
            const all = (await cardsAsRated(async () => (await Promise.all(nodeIds.map(api.getFlashcards))).flat())).filter(c => !isReportedCard(c));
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
    const over = run && <CardsOverPage cards={run} onClose={close} />;
    if (!cards?.total) return { offer: null, run: over };
    return { run: over, offer: {
        label: cards.waiting ? t("Study them now") : t("Practise all"),
        // Owed is what `waiting` counts (`topicCardsLeft`, server/feed.js).
        open: () => start(cards.nodeIds, all => { const waiting = all.filter(owed); return cards.waiting && waiting.length ? waiting : all; }),
        missed: cards.missed.length ? () => start(cards.nodeIds, all => all.filter(c => cards.missed.includes(c.id))) : null,
        busy,
    } };
}
