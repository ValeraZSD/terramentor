import type { Flashcard } from '../../types';
import FlashcardView from '../FlashcardView';
import PictureRun from '../covers/PictureRun';

/** A run through a topic's cards over its page. Loaded when it is opened (`../overlays.tsx`): cards draw Markdown and KaTeX. */
export default function CardsOverPage({ cards, onClose }: { cards: Flashcard[]; onClose: () => void }) {
    return <PictureRun onClose={onClose}><FlashcardView flashcards={cards} onClose={onClose} onDelete={() => {}} /></PictureRun>;
}
