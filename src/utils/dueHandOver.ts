// The phone's reminder and widget count from the due times the page hands to
// the app: once at start, then after answers given since. A hand-over that
// fails says nothing and goes with the next one. Nothing here runs in a browser.
import { api, CARD_REVIEWED } from '../api';
import { phoneApp } from '../phoneApp';
import { phoneSignedOut } from '../phoneSession';

/** Reviews have changed since the last hand-over. */
let changed = false;
let busy = false;
/** Asked for while one was under way: the answers it was read without go next. */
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

/** Notes every review, and hands them over when the app leaves the screen. Returns the stop. */
export function watchReviews(): () => void {
    const reviewed = () => { changed = true; };
    const hidden = () => { if (document.visibilityState === 'hidden') handOverReviews(); };
    window.addEventListener(CARD_REVIEWED, reviewed);
    document.addEventListener('visibilitychange', hidden);
    return () => {
        window.removeEventListener(CARD_REVIEWED, reviewed);
        document.removeEventListener('visibilitychange', hidden);
    };
}
