import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { Explain } from '../ui/Disclosure';

type LessonCard = Awaited<ReturnType<typeof api.getLessonCards>>['cards'][number];

/**
 * Under the word or term. A word: its meaning, the card's answer. A term: the
 * card's question, since its answer alone ("Water.") does not say which card
 * it is.
 */
function secondLine(c: LessonCard, words: boolean): string {
    return words || !c.term ? c.back : c.front;
}

/**
 * The words (a language course) or terms (any other) a topic's lesson turned
 * into cards (server/lessonCards.js), at the topic's end: how many, and each
 * as a small card, as many to a row as the width holds. Closed, it is one
 * line; nothing at all while the lesson made none. A card the learner does
 * not want is deleted with the course's other cards, and leaves this list.
 *
 * `refresh` changes when the card's facts are asked again: the cards are
 * written in the background once the lesson is, so a card mounted before them
 * finds them on the next answer.
 */
export default function LessonCardsList({ nodeId, refresh = 0 }: { nodeId: number; refresh?: number }) {
    const { t } = useTranslation();
    const [cards, setCards] = useState<LessonCard[]>([]);
    const [words, setWords] = useState(false);

    useEffect(() => {
        let stale = false;
        api.getLessonCards(nodeId).then(r => {
            if (stale) return;
            setCards([...r.cards].sort((a, b) => a.id - b.id));
            setWords(r.words);
        }).catch(() => { });
        return () => { stale = true; };
    }, [nodeId, refresh]);

    if (!cards.length) return null;
    const count = cards.length;

    return (
        <Explain
            className="mb-3"
            summary={words
                ? t("{{count}} words from this lesson are now cards", { count })
                : t("{{count}} terms from this lesson are now cards", { count })}
        >
            <p className="mb-2">{t("They join your daily review.", { count })}</p>
            {/* Words are short, so more fit a row (two on a phone); a term carries its question. */}
            <ul className={`grid gap-2 ${words
                ? '[grid-template-columns:repeat(auto-fill,minmax(min(calc(50%_-_0.25rem),8rem),1fr))]'
                : '[grid-template-columns:repeat(auto-fill,minmax(min(100%,14rem),1fr))]'}`}>
                {cards.map(c => (
                    <li key={c.id} className="min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-800">
                        <p className="font-medium text-slate-800 [overflow-wrap:anywhere] dark:text-slate-100">{c.term || c.front}</p>
                        <p className="[overflow-wrap:anywhere]">{secondLine(c, words)}</p>
                    </li>
                ))}
            </ul>
        </Explain>
    );
}
