// The assistant panel's measures, apart from the panel: the app frame reserves
// its column before the panel's own code is needed (`overlays.tsx`).

/**
 * Docked width, in px. The old panel was a phone-sized 26rem on every screen,
 * which on a desktop left a code block or a rendered chart in an answer wrapping
 * every few words. `DEFAULT_WIDTH` is the starting point; the learner drags the
 * edge from there and the choice is remembered.
 */
export const DEFAULT_WIDTH = 520;
export const MIN_WIDTH = 320;
/** Below this there isn't room for a page AND a panel, so the panel overlays. */
export const DOCK_QUERY = '(min-width: 1024px)';
