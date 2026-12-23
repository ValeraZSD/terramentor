import { createContext, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import type { Citation } from '../types';
import { planLink } from '../utils/sameOrigin';
import { FOCUS_RING, cx } from './ui/vocabulary';

/** The citations of the text being drawn, and what a press on one does. */
export interface Cites {
    list: readonly Citation[];
    open: (index: number) => void;
}
export const CiteContext = createContext<Cites | null>(null);

const NUMBER = 'inline-flex h-[1.125rem] min-w-[1.125rem] items-center justify-center rounded-full px-1 text-xs font-medium leading-none tabular-nums text-secondary';

/** The number of a source, drawn the same after a sentence and on its chip in the Sources line. */
export function SourceNumber({ n }: { n: number }) {
    return <span className={cx(NUMBER, 'shrink-0 bg-fill')}>{n}</span>;
}

/**
 * The number after a sentence that came from a source: pressed, it opens the
 * words the sentence rests on. Not part of the text: a copied selection, Read
 * aloud and Explain leave it out (`data-cite`, `lessonSelection.ts`).
 */
export default function CiteNumber({ index }: { index: number }) {
    const { t } = useTranslation();
    const cites = useContext(CiteContext);
    const c = cites?.list[index];
    if (!cites || !c) return null;
    const n = c.entry + 1;
    // The pressable area is a finger's 24px around an 18px number.
    // Words that were not found are no proof, so their number is an outline.
    const shape = cx(NUMBER, c.text ? 'ms-0.5 bg-fill' : 'ms-1 border border-dashed border-strong', FOCUS_RING, 'relative align-[0.1em] no-underline transition-colors after:absolute after:-inset-[3px] after:rounded-full can-hover:hover:bg-fill-strong can-hover:hover:text-strong');
    // A page read on the web whose words were not found: the page itself.
    const plan = c.url && !c.text ? planLink(c.url, '') : null;
    if (plan && plan.kind !== 'away') return null;
    return (
        // A word joiner, so the number never starts a line without its sentence.
        <span className="select-none whitespace-nowrap" data-cite="" data-read-skip="">
            {'\u2060'}
            {plan ? (
                <a data-cite-number="" className={shape} href={plan.href} target="_blank" rel="noopener noreferrer"
                    aria-label={`${t("Source {{n}}: the exact words weren't found", { n })}. ${t("Open the page")}`}>{n}</a>
            ) : (
                <button type="button" data-cite-number="" className={shape} onClick={() => cites.open(index)}
                    aria-label={c.text ? t("Source {{n}}: show the passage", { n }) : t("Source {{n}}: the exact words weren't found", { n })}>{n}</button>
            )}
        </span>
    );
}
