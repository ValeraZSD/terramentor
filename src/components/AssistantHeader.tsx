import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../store';
import type { AIStatus } from '../types';
import { useElementWidth } from '../hooks/useElementWidth';
import AiModelBadge from './AiModelBadge';
import { BrandMark } from './BrandMark';

/**
 * The assistant's header: its name, the model it talks to, its buttons.
 *
 * The model's name is always shown whole. It sits under the title while one
 * line holds it; a longer one gets a strip of its own across the panel, where
 * it wraps. Measured, not guessed from a length: the room differs with the
 * docked width, the interface scale and the font.
 *
 * `select-none` is load-bearing. A selection dragged out of the message list
 * extends to whatever is above it, so without this, reaching for one line of
 * an answer swallows the title and every message in between.
 *
 * `h-14` is the APP HEADER's height: docked, the two stand side by side and
 * their bottom borders read as one line, which is why a long name goes under
 * that border rather than making this bar taller.
 */
export default function AssistantHeader({ status, loading, about, children }: {
    status: AIStatus | null;
    loading: boolean;
    /** Who a running talk is with and what about. It has a voice of its own, so the model's name gives way to this. */
    about?: string;
    /** The buttons at the end. */
    children: ReactNode;
}) {
    const { t } = useTranslation();
    const iconDetailed = useStore(s => s.appIcon.style === 'full');
    const slotRef = useRef<HTMLDivElement>(null);
    const lineRef = useRef<HTMLDivElement>(null);
    const room = useElementWidth(slotRef);
    const needed = useElementWidth(lineRef);
    // 0 is "not measured yet". Half a pixel is rounding, not a cut letter.
    const fits = about !== undefined || !room || !needed || needed <= room + 0.5;

    return (
        <>
            <header className="flex [container-type:inline-size] h-14 items-center justify-between gap-2 px-4 border-b border-line shrink-0 select-none">
                <div className="flex flex-1 items-center gap-2 min-w-0">
                    {/* 20px in a 28px chip: the detailed cut's grid needs
                        ~20px to read as lines. It gives way where the panel
                        is too narrow for the title beside it (large text on a
                        phone), measured in rem so it follows the scale. */}
                    <span className="[@container_(max-width:18rem)]:hidden p-1 rounded-lg bg-accent/10 shrink-0">
                        <BrandMark grid={iconDetailed} className="w-5 h-5 text-accent-fg" />
                    </span>
                    <div ref={slotRef} className="relative min-w-0 flex-1">
                        <h2 className="font-semibold text-strong truncate leading-tight">{t("Assistant")}</h2>
                        {/* Its line is kept while the status is read: the title does not move when the name comes. */}
                        {about !== undefined && <p className="truncate text-caption font-medium text-secondary"><bdi>{about}</bdi></p>}
                        {about === undefined && !status && loading && <div aria-hidden="true" className="text-caption">&nbsp;</div>}
                        {about === undefined && fits && <AiModelBadge status={status} loading={loading} className="whitespace-nowrap" />}
                        {/* The line at its full length, to compare with the room. */}
                        <div aria-hidden="true" className="invisible absolute inset-x-0 top-0 h-0 overflow-hidden">
                            <div ref={lineRef} className="w-max whitespace-nowrap">
                                <AiModelBadge status={status} loading={false} measure />
                            </div>
                        </div>
                    </div>
                </div>
                {children}
            </header>
            {!fits && (
                <div data-model-strip="" className="shrink-0 select-none border-b border-hairline px-4 py-1.5">
                    <AiModelBadge status={status} loading={loading} className="[overflow-wrap:anywhere]" />
                </div>
            )}
        </>
    );
}
