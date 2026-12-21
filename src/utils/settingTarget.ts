import { scrollIntoViewWithin } from './scrollWithin';
import { flashElement } from './flash';
import { settingEntry } from '../../server/settingsIndex.js';

/**
 * A link INTO Settings: `/settings#<tab>/<target>`.
 *
 * `#ai` lands on a tab; `#ai/embeddings` also brings one setting to the top of
 * it and flashes it. The atlas's empty state said "Set up an embedding model"
 * and opened Settings on whatever tab was last open — the field it meant was
 * three screens down the AI tab, inside a closed row, and nothing on the way
 * said where. A reader who has to hunt for the control a button promised has
 * been sent to the wrong place.
 *
 * The element is found by id, `setting-<target>`, so a new destination is an
 * id on the row and nothing else.
 */
export function parseSettingsHash(hash: string): { tab: string; target: string | null } {
    const [tab = '', target = ''] = hash.replace(/^#/, '').split('/');
    return { tab, target: target || null };
}

export const settingTargetId = (target: string) => `setting-${target}`;

/** How long a link waits for its row before the row holding it: a page fills in after it mounts. */
const WAIT_MS = 1000;
const POLL_MS = 100;

/**
 * The row `target` names when it is drawn: in the page and shown (the tabs
 * Settings is not on are mounted `hidden`). With `open`, every closed
 * `<details>` around it is opened first: folded away, the row has no box, and
 * the rows under "Background, sign-in and quitting" could never be found. Only
 * the named row is opened that way, never a row tried as its holder. Where the
 * engine cannot say what it draws (`checkVisibility` missing), a row outside
 * `[hidden]` counts.
 */
function drawnRow(target: string, open = false): HTMLElement | null {
    const el = document.getElementById(settingTargetId(target));
    // A closed Collapse keeps its rows laid out but `inert`: the row is
    // neither seen nor reachable, so the row holding it is the answer.
    if (!el || el.closest('[hidden], [inert]')) return null;
    if (open) openAround(el, null);
    return typeof el.checkVisibility !== 'function' || el.checkVisibility() ? el : null;
}

/** Opens every closed `<details>` from `el` up to (not including) `until`. */
function openAround(el: HTMLElement, until: HTMLElement | null): void {
    for (let node: HTMLElement | null = el; node && node !== until; node = node.parentElement) {
        if (node instanceof HTMLDetailsElement && !node.open) node.open = true;
    }
}

/**
 * The target and then the rows that hold it while it is not drawn
 * (`within` in server/settingsIndex.js): "Model" is drawn only once a
 * connection is chosen, so a link to it lands on Connections before that.
 */
function targetChain(target: string): string[] {
    const chain: string[] = [];
    for (let id: string | undefined = target; id && !chain.includes(id); id = settingEntry(id)?.within) chain.push(id);
    return chain;
}

/**
 * Open, scroll to and flash one setting inside `scroller`, once it is drawn.
 *
 * The row is waited for (up to a second) because a page fills in after it
 * mounts, and a row the page does not draw now falls back to the row that
 * holds it. Every closed `<details>` holding it is opened first (the rows of
 * Model jobs are disclosures), because a target scrolled to while its body is
 * folded away lands the reader on a summary line and a chevron. Scrolling is
 * instant, not smooth: the flash is what carries the eye, and a smooth scroll
 * on a page that is still filling in arrives somewhere the content has since
 * moved from.
 *
 * Returns a cancel for the wait; nothing moves when no row turns up (a stale
 * link, or a section this build does not have).
 */
export function revealSetting(target: string, scroller: HTMLElement | null): () => void {
    if (!scroller) return () => {};
    const chain = targetChain(target);
    const started = Date.now();
    let timer = 0;
    let replace = 0;
    const attempt = () => {
        // The named row first; the row holding it only once the page has had
        // its time to draw the named one. That fallback is final: a named row
        // drawn later (Model, once the connections have loaded) is not jumped to.
        const waited = Date.now() - started >= WAIT_MS;
        const holders = chain.slice(1).map(id => drawnRow(id));
        const el = drawnRow(chain[0], true) ?? (waited ? holders.find(Boolean) ?? null : null);
        if (el) replace = show(el, scroller, holders.find(row => row && row !== el && row.contains(el)) ?? null);
        else if (!waited) timer = window.setTimeout(attempt, POLL_MS);
    };
    attempt();
    return () => { window.clearTimeout(timer); window.clearTimeout(replace); };
}

/** Place, focus and flash a found row; returns the timer of its one re-placing. */
function show(el: HTMLElement, scroller: HTMLElement, holder: HTMLElement | null): number {
    openAround(el, scroller);
    // The first row of a group is placed with its group's caption (and the
    // note under it) above it: at the very top, the caption was cut in half and
    // the row lost its heading. A part of a row (the app icon inside Colours)
    // is placed by the row that holds it: alone, it lost the title and tabs
    // that say what its swatches colour. Either only when it fits on screen.
    const room = scroller.clientHeight - 32;
    const place = () => {
        const anchor = holder && holder.getBoundingClientRect().height <= room ? holder : el;
        const box = anchor.getBoundingClientRect();
        const group = anchor.parentElement?.closest('section');
        const top = group?.getBoundingClientRect().top ?? box.top;
        const first = group?.querySelector('[id^="setting-"]');
        const leads = group && (box.top - top < CAPTION_ROOM || first === anchor || (first && anchor.contains(first)));
        const withCaption = leads && box.top - top + Math.min(box.height, room / 2) <= room;
        scrollIntoViewWithin(withCaption ? group : anchor, { boundary: scroller, block: 'start', padding: 16 });
    };
    place();
    // The tab may still be filling in (its settings arrive after it mounts), so
    // the row can move under the reader in the first moments. Re-place it once
    // — unless the reader has scrolled in between, which is theirs to keep.
    const settled = scroller.scrollTop;
    const replace = window.setTimeout(() => { if (Math.abs(scroller.scrollTop - settled) < 2) place(); }, 350);

    // A row with one control keeps the focus on it, so Space or an arrow
    // changes the setting that was asked for (the browser paints its ring only
    // after a keyboard arrival). Everything else is focused and released at
    // once, which still makes the next Tab start here: a row of several
    // controls, where the first may act on something else (Restore on the
    // newest deleted topic, under Recently deleted), a summary, whose square
    // ring outlived the flash, and a text field, which would raise a phone's
    // keyboard.
    // Only controls that are drawn: a hidden file input ahead of the buttons
    // (Import & Export) takes no focus, and the jump would leave it where it was.
    const controls = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)]
        .filter(c => typeof c.checkVisibility !== 'function' || c.checkVisibility());
    const focusable = controls[0];
    focusable?.focus({ preventScroll: true });
    if (focusable && (controls.length > 1 || focusable.tagName === 'SUMMARY' || isTextField(focusable))) focusable.blur();

    flashElement(el);
    return replace;
}

/** How far below its group's top a row may start and still count as the first. */
const CAPTION_ROOM = 64;
const FOCUSABLE = 'summary, a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
const NOT_TEXT = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file']);

function isTextField(el: HTMLElement): boolean {
    if (el instanceof HTMLTextAreaElement || el.isContentEditable) return true;
    return el instanceof HTMLInputElement && !NOT_TEXT.has(el.type);
}
