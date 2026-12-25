import { useEffect, useRef, type ComponentProps } from 'react';
import { useStore } from '../../store';
import { useBreaks } from '../breaks/useBreaks';
import { ChunkFailure } from '../RouteChunk';
import BuildingFeed from './BuildingFeed';
import FeedView from './FeedView';
import { cardCode, useCardCode } from './feedCards';

/**
 * The stream, once it can be drawn: `FeedView` with cards on it is mounted only
 * when the code of those cards is here (`feedCards.tsx`).
 *
 * Around `FeedView` rather than inside it, because the stream measures and
 * watches its cards in effects that run when the cards change; the code landing
 * later would change what is on the page without running them. Mounted after,
 * it finds everything in place. Nothing is lost: before its first cards the
 * stream has no reader's place to keep.
 *
 * Today waits for the learner's days off the same way, but only when its header
 * says there is something to wait for: on a day off the stream would show and be
 * taken away again. On any other day it does not: that answer queues behind the
 * other screens' code (`App.tsx`), seconds on a slow phone. Nor is a stream
 * taken away that is there: this device draws one of its own while the computer
 * is gone, and only the computer's header says that there is something to wait for.
 */
export default function FeedScreen(props: Omit<ComponentProps<typeof FeedView>, 'breaks'>) {
    const today = props.studyNodeId == null && props.studyProjectId == null;
    const date = useStore(s => s.feedHeader?.date);
    const away = useStore(s => !!s.feedHeader?.away);
    // Read again on a new day and after each thing done: a share of the reviews gets smaller as they are answered.
    const breaks = useBreaks(today, useStore(s => `${date}:${s.feedHeader?.stats?.itemsDoneToday}:${away}`));
    const { waiting, error } = useCardCode(useStore(s => s.feedCards));
    // With a course there will be cards: their code comes beside the stream
    // rather than after it.
    const hasCourse = useStore(s => s.projects.length > 0);
    useEffect(() => { if (hasCourse) void cardCode.preload(); }, [hasCourse]);
    if (error) return <ChunkFailure error={error} />;
    const there = useRef(false);
    const wait = waiting || (today && away && !breaks.asked && !there.current);
    useEffect(() => { there.current ||= !wait && date != null; }, [wait, date]);
    if (wait) return <BuildingFeed />;
    // Read before the computer went quiet: the days off can be over since.
    const over = date != null && !!breaks.data?.current && breaks.data.current.back <= date;
    return <FeedView {...props} breaks={over ? { ...breaks, data: null } : breaks} />;
}
