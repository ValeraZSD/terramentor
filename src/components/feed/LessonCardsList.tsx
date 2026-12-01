import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RotateCcw } from 'lucide-react';
import { api } from '../../api';
import { useStore } from '../../store';
import { Button } from '../ui/Button';
import { Explain } from '../ui/Disclosure';

type LessonCard = Awaited<ReturnType<typeof api.getLessonCards>>['cards'][number];

/**
 * The words (a language course) or terms (any other) a topic's lesson turned
 * into cards (server/lessonCards.js), at the topic's end: how many, which, and
 * a Remove on each. Closed, it is one line; nothing at all while the lesson
 * made none.
 *
 * Remove is the card's ordinary soft delete, so the card leaves Today and the
 * review queue at once, the course never writes that word again, and Undo
 * brings it back with its review history. A removed row stays in the list
 * until the card is mounted again, so a slip is one press to take back.
 *
 * `refresh` changes when the card's facts are asked again: the cards are
 * written in the background once the lesson is, so a card mounted before them
 * finds them on the next answer.
 */
export default function LessonCardsList({ nodeId, refresh = 0 }: { nodeId: number; refresh?: number }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [cards, setCards] = useState<LessonCard[]>([]);
    const [words, setWords] = useState(false);
    const [removed, setRemoved] = useState<Set<number>>(() => new Set());
    const [busy, setBusy] = useState<number | null>(null);

    const removedRef = useRef(removed);
    removedRef.current = removed;

    useEffect(() => {
        let stale = false;
        api.getLessonCards(nodeId).then(r => {
            if (stale) return;
            // Keep the rows removed here: the server no longer lists them.
            setCards(prev => {
                const gone = prev.filter(c => removedRef.current.has(c.id) && !r.cards.some(n => n.id === c.id));
                return [...r.cards, ...gone].sort((a, b) => a.id - b.id);
            });
            setWords(r.words);
        }).catch(() => { });
        return () => { stale = true; };
    }, [nodeId, refresh]);

    if (!cards.length) return null;
    const kept = cards.length - removed.size;

    const remove = async (id: number) => {
        setBusy(id);
        try {
            await api.deleteFlashcard(id);
            setRemoved(prev => new Set(prev).add(id));
        } catch (e: any) {
            addToast('error', t("Couldn't remove the card"), e?.message);
        } finally {
            setBusy(null);
        }
    };
    const undo = async (id: number) => {
        setBusy(id);
        try {
            await api.restoreDeleted('flashcards', id);
            setRemoved(prev => { const next = new Set(prev); next.delete(id); return next; });
        } catch (e: any) {
            addToast('error', t("Couldn't bring the card back"), e?.message);
        } finally {
            setBusy(null);
        }
    };

    return (
        <Explain
            className="mb-3"
            summary={words
                ? t("{{count}} words from this lesson are now cards", { count: kept })
                : t("{{count}} terms from this lesson are now cards", { count: kept })}
        >
            <p className="mb-2">{t("They come back on Today for review. Remove any you don't want to practise.")}</p>
            <ul className="divide-y divide-slate-200 dark:divide-slate-700">
                {cards.map(c => {
                    const gone = removed.has(c.id);
                    return (
                        <li key={c.id} className="flex items-center gap-3 py-1.5">
                            <div className={`min-w-0 flex-1 ${gone ? 'line-through text-slate-500 dark:text-slate-400' : ''}`}>
                                <p className={`font-medium ${gone ? '' : 'text-slate-800 dark:text-slate-100'}`}>{c.term || c.front}</p>
                                <p>{c.back}</p>
                            </div>
                            {gone ? (
                                <Button size="sm" variant="quiet" className="shrink-0" busy={busy === c.id}
                                    icon={<RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />} onClick={() => undo(c.id)}>
                                    {t("Undo")}
                                </Button>
                            ) : (
                                <Button size="sm" className="shrink-0" busy={busy === c.id} onClick={() => remove(c.id)}
                                    aria-label={t("Remove “{{term}}”", { term: c.term || c.front })}>
                                    {t("Remove")}
                                </Button>
                            )}
                        </li>
                    );
                })}
            </ul>
        </Explain>
    );
}
