// Where a row goes when the view is moved to it (useReadingScroll `toRow`).
// Pure, so the gates can measure it without a browser.

interface Box { top: number; height: number }

/**
 * How far to scroll so `row` sits in a view whose top is `viewTop` and whose
 * height is `viewHeight`: a third of the way down, or centred when it is
 * nearly the view's height, never closer than 16 px to the top. A `spot`
 * inside the row that must show (the word a search found) and would not with
 * the row placed so is put a third of the way down instead. A spot with no
 * size (inside something hidden) is no place and is ignored.
 */
export function rowScrollBy(viewTop: number, viewHeight: number, row: Box, spot?: Box & { width?: number }): number {
    const room = viewHeight - row.height;
    const offset = Math.max(16, Math.min(viewHeight / 3, room / 2));
    const by = row.top - viewTop - offset;
    if (!spot || (!spot.height && !spot.width)) return by;
    const lands = spot.top - viewTop - by;
    if (lands >= 16 && lands + spot.height <= viewHeight - 16) return by;
    return spot.top - viewTop - viewHeight / 3;
}
