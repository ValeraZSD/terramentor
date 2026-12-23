import { useStore } from '../store';
import { useMediaQuery } from './useMediaQuery';

/**
 * Where the app's places move to a bar at the bottom of the screen: a window
 * narrower than 640px, which is a phone held upright (and a phone-sized split
 * screen). A phone on its side is wider than that and keeps the top bar's tabs,
 * so a short screen does not lose a second strip to navigation (Material keeps
 * its bottom bar for compact widths and moves to a rail beyond them).
 *
 * The same edge as Tailwind's `sm`, so a class written `sm:` changes where
 * this does.
 */
export const PHONE_NAV_QUERY = 'not all and (min-width: 640px)';

export function usePhoneNav(): boolean {
    return useMediaQuery(PHONE_NAV_QUERY);
}

/** A topic opened on a phone fills the screen (`Workspace`), over the bar of
 *  places and the task bar's row in the page. */
export function useTopicOverPage(): boolean {
    const phone = usePhoneNav();
    return useStore(s => s.view === 'workspace' && s.selectedNodeId != null) && phone;
}
