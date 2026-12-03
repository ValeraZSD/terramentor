import { useLayoutEffect } from 'react';

/**
 * While `active`, the app's page (`#root`) is `inert`: a surface that covers
 * the whole screen (the review session) is the only thing a screen reader's
 * browse mode can read or press. Keeping Tab inside it (`useDialogFocus`) is
 * not enough there: browse mode moves by its own keys, walked out of the
 * session into the page behind and pressed what it found.
 *
 * Only `#root`: the session, notices and the task dock are portals beside it
 * in `<body>`, so they stay reachable. That is why `useDialogFocus` does not do
 * this for every dialog: a dialog's portal is beside `#root` too, but a dialog
 * is drawn over a page the learner may still need to read around it.
 *
 * A layout effect, so it is lifted before the surface's focus contract hands
 * focus back to the button that opened it (an inert button takes no focus).
 * Counted: two covers at once leave the page inert until both have gone, and a
 * page that was inert before the first stays so.
 */
let covers = 0;
let wasInert = false;

export function useInertPage(active: boolean): void {
    useLayoutEffect(() => {
        if (!active) return;
        const page = document.getElementById('root');
        if (!page) return;
        if (covers++ === 0) {
            wasInert = page.hasAttribute('inert');
            page.setAttribute('inert', '');
        }
        return () => {
            if (--covers > 0) return;
            covers = 0;
            if (!wasInert) page.removeAttribute('inert');
        };
    }, [active]);
}
