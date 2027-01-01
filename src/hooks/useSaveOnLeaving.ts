import { useEffect, useRef } from 'react';

/**
 * Saves what a field that saves on blur still holds when its screen goes (Back,
 * a gesture, a shortcut): a field taken off the page tells nobody it lost the
 * caret. `save` writes nothing when nothing changed, as the blur itself.
 */
export function useSaveOnLeaving(save: () => void) {
    const latest = useRef(save);
    latest.current = save;
    useEffect(() => () => latest.current(), []);
}
