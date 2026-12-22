import { useEffect, type ComponentProps } from 'react';
import { useStore } from '../../store';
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
 */
export default function FeedScreen(props: ComponentProps<typeof FeedView>) {
    const { waiting, error } = useCardCode(useStore(s => s.feedCards));
    // With a course there will be cards: their code comes beside the stream
    // rather than after it.
    const hasCourse = useStore(s => s.projects.length > 0);
    useEffect(() => { if (hasCourse) void cardCode.preload(); }, [hasCourse]);
    if (error) return <ChunkFailure error={error} />;
    if (waiting) return <BuildingFeed />;
    return <FeedView {...props} />;
}
