/** How long the flash lasts: matches `.setting-flash` in index.css. */
const FLASH_MS = 1200;

/** Each flashed element's pending removal. */
const timers = new WeakMap<HTMLElement, number>();

/**
 * One breath of the accent ring round `el` (`.setting-flash`): where a link
 * or a button sent the reader, said by the place itself. Settings flashes the
 * row a link named; Today flashes the card a checklist step's button went to.
 * A colour fade, not a movement, so it stays under reduced motion.
 */
export function flashElement(el: HTMLElement): void {
    // A second flash before the first ends restarts it, and its own timer
    // decides when the ring goes: the first one's would cut it short.
    window.clearTimeout(timers.get(el));
    el.classList.remove('setting-flash');
    void el.offsetWidth;
    el.classList.add('setting-flash');
    timers.set(el, window.setTimeout(() => el.classList.remove('setting-flash'), FLASH_MS + 100));
}
