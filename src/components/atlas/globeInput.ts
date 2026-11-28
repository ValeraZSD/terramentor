/**
 * What the atlas surface makes of a wheel, a key and a pointer press, kept
 * apart from `GlobeMap` so each rule can be asserted without a canvas
 * (`tools/atlas-world-gates.mjs`).
 */

/** Roughly one line of text, the size a line-mode wheel step stands for. */
const WHEEL_LINE_PX = 33;
/** One page-mode wheel step: a big step, but not a whole screen of zoom. */
const WHEEL_PAGE_PX = 400;

/**
 * A wheel event's vertical travel in pixels, whatever unit it came in.
 *
 * Most wheels report pixels (`deltaMode` 0), but Firefox and some mice report
 * lines (1) or pages (2). Read as pixels, a line-mode notch of 3 zoomed about
 * thirty times slower than the same notch elsewhere.
 */
export function wheelPixels(e: { deltaY: number; deltaMode: number }): number {
    if (e.deltaMode === 1) return e.deltaY * WHEEL_LINE_PX;
    if (e.deltaMode === 2) return e.deltaY * WHEEL_PAGE_PX;
    return e.deltaY;
}

export type GlobeKeyAction =
    | 'left' | 'right' | 'up' | 'down' | 'zoomIn' | 'zoomOut' | 'reset' | 'fullscreen';

const KEYS: Record<string, GlobeKeyAction> = {
    ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
    '+': 'zoomIn', '=': 'zoomIn', '-': 'zoomOut', '_': 'zoomOut',
    '0': 'reset', f: 'fullscreen',
};

/**
 * What a key press asks of the map, or null when it is not the map's.
 *
 * A press with Ctrl, Cmd or Alt held is the browser's or the system's: Ctrl
 * and minus is the page zoom, and the map taking it left a reader unable to
 * make the page smaller while the map had focus. AltGr is not a chord: on
 * Windows it reports Ctrl and Alt together, and some layouts type `+`, `-` or
 * `0` with it.
 */
export function globeKeyAction(e: {
    key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean;
    getModifierState?: (key: 'AltGraph') => boolean;
}): GlobeKeyAction | null {
    const altGr = !!e.getModifierState?.('AltGraph');
    if (!altGr && (e.ctrlKey || e.metaKey || e.altKey)) return null;
    return KEYS[e.key] ?? null;
}

/**
 * Whether a pointer press may drag or pick. Only the main button does: a
 * finger, a pen's tip, a left click. A right click opens the context menu, a
 * middle click scrolls, a pen's barrel button and eraser are not its tip, and
 * none of them may select the region under it.
 */
export function pressesMap(e: { button: number }): boolean {
    return e.button === 0;
}

/** A card held open over the map: which region, and which topic in it. */
export type HeldHit<R, T> =
    | { kind: 'region'; region: R; topic: null }
    | { kind: 'topic'; region: R; topic: T };

/**
 * A held card looked up again in a fresh layout: the same region (and topic)
 * as it is NOW, so a renamed region shows its new name, or null once it is
 * gone. A topic that moved to another region is followed there.
 */
export function resolveHeld<R extends { id: number; signature?: string }, T extends { id: number }>(
    held: HeldHit<R, T> | null,
    placed: readonly { region: R; topics: readonly { topic: T }[] }[],
): HeldHit<R, T> | null {
    if (!held) return null;
    // A region's id is its place in one build and is reused by another region
    // after a rebuild; its signature (the member set) is what stays the same.
    const sameRegion = (r: R) => (held.region.signature != null
        ? r.signature === held.region.signature : r.id === held.region.id);
    if (held.kind === 'region') {
        const p = placed.find(x => sameRegion(x.region));
        return p ? { kind: 'region', region: p.region, topic: null } : null;
    }
    const own = placed.find(x => sameRegion(x.region));
    for (const p of own ? [own, ...placed] : placed) {
        const t = p.topics.find(x => x.topic.id === held.topic.id);
        if (t) return { kind: 'topic', region: p.region, topic: t.topic };
    }
    return null;
}
