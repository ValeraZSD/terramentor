import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { Explain } from '../ui/Disclosure';
import CardText from '../CardText';
import { textDirection } from '../../utils/direction';

type LessonCard = Awaited<ReturnType<typeof api.getLessonCards>>['cards'][number];

/**
 * Under the word or term. A word: its meaning, the card's answer. A term: the
 * card's question, since its answer alone ("Water.") does not say which card
 * it is.
 */
function secondLine(c: LessonCard, words: boolean): string {
    return words || !c.term ? c.back : c.front;
}

/** A word with more letters than this in one run takes a whole row of a word list, so it is not cut mid-word. */
const LONG_WORD = 12;

/** Is a run of letters in this text longer than `LONG_WORD`? ("arbeidsongeschiktheidsverzekering") */
function hasLongWord(text: string): boolean {
    return text.split(/\s+/).some(w => Array.from(w).length > LONG_WORD);
}

/**
 * One card of the list. Its lines are card text, drawn as a card draws them
 * (CardText): a formula, an emphasised word, a reading over its kanji, never
 * the `$`, `**` or brackets they are written with. The tile is written in its
 * word's direction (`textDirection`), so an Arabic or Hebrew word and its
 * meaning both sit on the right whatever the interface language; the meaning
 * still reads in its own direction (an inline `dir="auto"`, isolated), so
 * "house (bayt)" keeps its brackets where they belong. In a word list a long
 * word takes the whole row.
 */
export function LessonCardTile({ card: c, words }: { card: LessonCard; words: boolean }) {
    const head = c.term || c.front;
    const dir = textDirection(head);
    return (
        <li dir={dir} className={`min-w-0 rounded-lg bg-accent/10 px-3 py-2 ${words && hasLongWord(head) ? 'col-span-full' : ''}`}>
            <div className="font-medium text-slate-800 [overflow-wrap:anywhere] dark:text-slate-100"><CardText content={head} /></div>
            <div className="[overflow-wrap:anywhere]"><span dir="auto"><CardText content={secondLine(c, words)} /></span></div>
        </li>
    );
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
                ? t("{{count}} words added to your daily review", { count })
                : t("{{count}} terms added to your daily review", { count })}
        >
            {/* Words are short, so more fit a row (two on a phone); a term carries its question.
                A long word's row leaves no hole: a later short word fills it (dense).
                Flat tinted tiles, no border: they show cards, they are not buttons. */}
            <ul className={`grid gap-2 ${words
                ? 'grid-flow-row-dense [grid-template-columns:repeat(auto-fill,minmax(min(calc(50%_-_0.25rem),8rem),1fr))]'
                : '[grid-template-columns:repeat(auto-fill,minmax(min(100%,14rem),1fr))]'}`}>
                {cards.map(c => <LessonCardTile key={c.id} card={c} words={words} />)}
            </ul>
        </Explain>
    );
}
