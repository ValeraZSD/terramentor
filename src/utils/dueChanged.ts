/** What is due when has changed, or what the plan has for a day: a card reviewed, a topic done, cards or topics that left or came. */
export const DUE_CHANGED = 'terramentor:due-changed';
/** The same without the reviews: they leave the plan's days as they are. */
const PLAN_CHANGED = 'terramentor:plan-changed';

/** `'review'`: only a card's review moved, so the plan's days stand. */
export function dueChanged(what: 'review' | 'plan'): void {
    window.dispatchEvent(new Event(DUE_CHANGED));
    if (what === 'plan') window.dispatchEvent(new Event(PLAN_CHANGED));
}

/** Calls `moved` after every write that can move a day of the plan. */
export function onPlanChanged(moved: () => void): void {
    window.addEventListener(PLAN_CHANGED, moved);
}
