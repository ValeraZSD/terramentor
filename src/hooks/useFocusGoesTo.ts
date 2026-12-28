import { useLayoutEffect, useRef, type RefObject } from 'react';

/** For what goes away with the focus in it, a button that ends its own row: `to` gets the focus then, or it would fall to the page's start. */
export function useFocusGoesTo<T extends HTMLElement>(to: RefObject<HTMLElement | null>): RefObject<T | null> {
    const ref = useRef<T>(null);
    useLayoutEffect(() => {
        const mine = ref.current;
        return () => { if (mine?.contains(document.activeElement)) to.current?.focus({ preventScroll: true }); };
    }, [to]);
    return ref;
}
