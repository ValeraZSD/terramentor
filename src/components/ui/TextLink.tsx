import type { ReactNode } from 'react';
import { cx, FOCUS_RING } from './vocabulary';

/**
 * A press inside a sentence, or a sentence that is one: it reads as a link in
 * the sentence's own type and size. The padding only takes the hit area to
 * 24px (44px for a finger) without moving the line.
 *
 * `name` becomes `data-link`, which tells the size gate this is running text
 * and not a control (`tools/control-gates.mjs`).
 */
export default function TextLink({ name, onClick, children }: { name: string; onClick: () => void; children: ReactNode }) {
    return (
        <button
            type="button"
            data-link={name}
            onClick={onClick}
            className={cx('-my-0.5 inline-block rounded py-0.5 font-medium text-accent-fg underline underline-offset-2 can-hover:hover:decoration-2 touch:-my-3 touch:py-3', FOCUS_RING)}
        >
            {children}
        </button>
    );
}
