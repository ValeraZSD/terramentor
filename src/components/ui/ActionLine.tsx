import type { ReactNode } from 'react';
import { cx } from './vocabulary';

/**
 * THE BUTTONS THAT STAND ON A LINE OF THEIR OWN, under what they act on.
 *
 * On a narrow card (a phone, a side panel) they fill that line: one button
 * takes all of it, two share it equally, and one that cannot fit beside the
 * other goes under it and takes that line. Left at its own width, a lone
 * button ended wherever its word did, under fields and rows that all end at
 * the card's edge, and in the next language it ended somewhere else. From
 * 30rem up each keeps its own width, where a stretched one would be a bar
 * across a desktop card: at the start of the line, or at its `end` for what
 * sends or closes the thing above (Answer, Save, Continue).
 *
 * It reads its own width, never the window's: `max-width` is a huge number
 * under 30rem and a negative one (read as 0) over it, where `min-w-fit` holds
 * the button at its words.
 *
 * Beside a text in a wrapping row, give the text `ACTION_LINE_TEXT`: beside it
 * the buttons keep their own width, and once they wrap under it the line is
 * theirs. A dialog's foot is not this: its buttons sit at the end
 * (`DialogFooter`).
 */
export default function ActionLine({ children, end, className }: { children: ReactNode; end?: boolean; className?: string }) {
    return (
        <div
            data-action-line=""
            className={cx('flex min-w-0 grow flex-wrap items-center gap-2 [&>*]:min-w-fit [&>*]:max-w-[calc((30rem-100%)*999)] [&>*]:flex-1', end && 'justify-end', className)}
        >
            {children}
        </div>
    );
}

/** The text an `ActionLine` stands beside: it takes the row's spare width, so
 *  the buttons get none of it until they have a line of their own. */
export const ACTION_LINE_TEXT = 'min-w-0 flex-[999_1_12rem]';
