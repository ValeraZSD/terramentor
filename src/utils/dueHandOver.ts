// The phone's reminder and widget count from the due times and the plan's days
// the page hands to the app: once at start, then after a change since. A hand-over that
// fails says nothing and goes with the next one. Nothing here runs in a browser.
import { api } from '../api';
import { DUE_CHANGED } from './dueChanged';
import { phoneApp } from '../phoneApp';
import { phoneSignedOut } from '../phoneSession';

/** What is due when has changed since the last hand-over. */
let changed = false;
let busy = false;
/** Asked for while one was under way: what it was read without goes next. */
let again = false;

export function handOverDueTimes(): void {
    const phone = phoneApp();
    if (!phone || phoneSignedOut()) return;
    if (busy) { again = true; return; }
    busy = true;
    changed = again = false;
    void api.getDueTimes()
        .then((due) => phone.setDue({ due }))
        .catch(() => { changed = true; })
        .finally(() => {
            busy = false;
            if (again && changed) handOverDueTimes();
        });
}

/** After a review session, or on the way to the background: only what is new. */
export function handOverReviews(): void {
    if (changed) handOverDueTimes();
}

/** Notes every change, and hands it over when the app leaves the screen. Returns the stop. */
export function watchReviews(): () => void {
    const moved = () => { changed = true; };
    const hidden = () => { if (document.visibilityState === 'hidden') handOverReviews(); };
    window.addEventListener(DUE_CHANGED, moved);
    document.addEventListener('visibilitychange', hidden);
    return () => {
        window.removeEventListener(DUE_CHANGED, moved);
        document.removeEventListener('visibilitychange', hidden);
    };
}
