import { type RefObject, useLayoutEffect, useState } from 'react';
import { useElementWidth } from './useElementWidth';
import { useRootFontSize } from './useRootFontSize';

/**
 * A group of buttons stands in one row when they fit the group's own width,
 * else in one even stack (each button `block`): a row that wraps leaves one
 * button alone, or two of different widths, on lines of their own. The row's
 * width is measured from the buttons themselves while they stand in a row,
 * again whenever what sizes them changes: `labels` (a language change) or the
 * text size. A group that mounted hidden measures once it has a width; until
 * then it is the row. Returns whether to stack.
 */
export function useRowOrStack(rowRef: RefObject<HTMLElement | null>, labels: string[]): boolean {
    const width = useElementWidth(rowRef);
    const rootPx = useRootFontSize();
    const sizedBy = [...labels, rootPx].join('\n');
    const [fit, setFit] = useState<{ sizedBy: string; px: number } | null>(null);
    const needPx = fit?.sizedBy === sizedBy ? fit.px : 0;
    useLayoutEffect(() => {
        const row = rowRef.current;
        if (needPx || !row) return;
        const buttons = Array.from(row.children) as HTMLElement[];
        const gap = parseFloat(window.getComputedStyle(row).columnGap) || 0;
        const px = buttons.reduce((sum, b) => sum + b.offsetWidth, 0) + gap * Math.max(0, buttons.length - 1);
        if (px > 0) setFit({ sizedBy, px });
    }, [rowRef, sizedBy, needPx, width]);
    return needPx > 0 && width > 0 && needPx > width + 0.5;
}
