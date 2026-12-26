import type { ComponentType } from 'react';
import type { FeedCard } from '../../types';
import { onDemand, useOnDemand } from '../onDemand';
import { mathFonts } from '../../utils/mathFonts';

/**
 * The stream's cards, loaded when there is one to draw.
 *
 * Course text needs Markdown and KaTeX, about a third of the app's JavaScript,
 * and the first visit has no course yet: the welcome and an empty Today draw
 * neither. So the cards are not in the first download. `FeedScreen` keeps
 * "Building your feed…" up until they are here (`useCardCode`), which that
 * screen is already showing while the stream itself is fetched: a lesson
 * appears once, whole, with its formulas set, never as raw text first.
 */
type Cards = typeof import('./cardCode');

export const cardCode = onDemand<Cards>(async () => {
    const code = await import('./cardCode');
    // KaTeX's faces are named by the stylesheet that came with the code. A
    // formula drawn before they arrive takes another face's widths, and the
    // line moves when they land.
    await mathFonts();
    return code;
});

/** Cards that are the interface speaking, drawn from the first download. */
const PLAIN = new Set<FeedCard['kind']>(['notice', 'revisit', 'reviews']);

/** Whether this stream can be drawn: `waiting` until its cards' code is here. */
export function useCardCode(cards: FeedCard[]): { waiting: boolean; error: Error | null } {
    const needed = cards.some(c => !PLAIN.has(c.kind));
    const { code, error } = useOnDemand(cardCode, needed);
    return { waiting: needed && !code, error: needed ? error : null };
}

/** One of the cards by name. Drawn only once `useCardCode` has stopped waiting. */
function card<P extends object>(pick: (code: Cards) => ComponentType<P>) {
    return function OnDemandCard(props: P) {
        const { code } = useOnDemand(cardCode, true);
        if (!code) return null;
        const Card = pick(code);
        return <Card {...props} />;
    };
}

export const LessonCard = card(c => c.LessonCard);
export const QuestionCard = card(c => c.QuestionCard);
export const FlashcardFeedCard = card(c => c.FlashcardFeedCard);
export const CheckpointCard = card(c => c.CheckpointCard);
export const PracticeCard = card(c => c.PracticeCard);
export const MockSittingScreen = card(c => c.MockSittingScreen);
export const ReviewSession = card(c => c.ReviewSession);
