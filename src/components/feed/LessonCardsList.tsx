import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RotateCcw } from 'lucide-react';
import { api } from '../../api';
import { useStore } from '../../store';
import { Button } from '../ui/Button';
import { Explain } from '../ui/Disclosure';

type LessonCard = Awaited<ReturnType<typeof api.getLessonCards>>['cards'][number];

const plain = (s: string | null | undefined) => String(s ?? '').trim().toLowerCase();

/**
 * Under the term: what the card asks. A word card's front is the word itself,
 * so it shows the meaning; a term card's front is its question, and its answer
 * alone ("Water.") says nothing about which card it is.
 */
function secondLine(c: LessonCard): string {
    return c.term && plain(c.front) !== plain(c.term) ? c.front : c.back;
}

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
    // Several rows may be in flight at once: one row's answer must not free another's button.
    const [busy, setBusy] = useState<Set<number>>(() => new Set());
    // The row whose button was just pressed (Remove, Undo): focus goes back to
    // it, now reading Undo or Remove, since disabling it while busy dropped it.
    const [focusRow, setFocusRow] = useState<number | null>(null);
    const buttons = useRef(new Map<number, HTMLButtonElement>());

    const removedRef = useRef(removed);
    removedRef.current = removed;

    useEffect(() => {
        if (focusRow == null) return;
        buttons.current.get(focusRow)?.focus();
        setFocusRow(null);
    }, [focusRow, removed]);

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

    const working = (id: number, on: boolean) => setBusy(prev => {
        const next = new Set(prev);
        if (on) next.add(id); else next.delete(id);
        return next;
    });
    const remove = async (id: number) => {
        working(id, true);
        try {
            await api.deleteFlashcard(id);
            setRemoved(prev => new Set(prev).add(id));
        } catch (e: any) {
            // Gone already (removed in another window): what was asked for is done.
            if (e?.status === 404) setRemoved(prev => new Set(prev).add(id));
            else addToast('error', t("Couldn't remove the card"), e?.message);
        } finally {
            working(id, false);
            // The button was disabled while busy, which drops focus: give it back.
            setFocusRow(id);
        }
    };
    const undo = async (id: number) => {
        working(id, true);
        try {
            await api.restoreDeleted('flashcards', id);
            setRemoved(prev => { const next = new Set(prev); next.delete(id); return next; });
        } catch (e: any) {
            addToast('error', t("Couldn't bring the card back"), e?.message);
        } finally {
            working(id, false);
            setFocusRow(id);
        }
    };
    const keep = (id: number) => (el: HTMLButtonElement | null) => {
        if (el) buttons.current.set(id, el); else buttons.current.delete(id);
    };

    return (
        <Explain
            className="mb-3"
            summary={words
                ? t("{{count}} words from this lesson are now cards", { count: kept })
                : t("{{count}} terms from this lesson are now cards", { count: kept })}
        >
            <p className="mb-2">{t("They come back on Today for review. Remove any you don't want to practise.", { count: kept })}</p>
            <ul className="divide-y divide-slate-200 dark:divide-slate-700">
                {cards.map(c => {
                    const gone = removed.has(c.id);
                    return (
                        <li key={c.id} className="flex items-center gap-3 py-1.5">
                            <div className={`min-w-0 flex-1 ${gone ? 'line-through text-slate-500 dark:text-slate-400' : ''}`}>
                                <p className={`font-medium ${gone ? '' : 'text-slate-800 dark:text-slate-100'}`}>{c.term || c.front}</p>
                                <p>{secondLine(c)}</p>
                            </div>
                            {gone ? (
                                <Button ref={keep(c.id)} size="sm" variant="quiet" className="shrink-0" busy={busy.has(c.id)}
                                    icon={<RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />} onClick={() => undo(c.id)}
                                    aria-label={t("Undo removing “{{term}}”", { term: c.term || c.front })}>
                                    {t("Undo")}
                                </Button>
                            ) : (
                                <Button ref={keep(c.id)} size="sm" className="shrink-0" busy={busy.has(c.id)} onClick={() => remove(c.id)}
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
