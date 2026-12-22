/** What is due when has changed, or what the plan has for a day: a card reviewed, a topic done, cards or topics that left or came. */
export const DUE_CHANGED = 'terramentor:due-changed';

/** `'review'`: only a card's review moved, so the plan's days stand. */
export function dueChanged(what: 'review' | 'plan'): void {
    window.dispatchEvent(new CustomEvent(DUE_CHANGED, { detail: what }));
}

/** Calls `moved` after every write that can move a day of the plan. */
export function onPlanChanged(moved: () => void): void {
    window.addEventListener(DUE_CHANGED, (e) => { if ((e as CustomEvent).detail !== 'review') moved(); });
}
