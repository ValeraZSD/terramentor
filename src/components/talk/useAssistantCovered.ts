import { useSyncExternalStore } from 'react';
import { useStore } from '../../store';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { DOCK_QUERY } from '../assistantPanel';
import { onDialogs, openDialogs } from '../../hooks/useDialogFocus';

/** Takes the whole screen: a dialog, or a card review, which keeps the keyboard as one. A small panel or a menu does not. */
const covers = (dialog: HTMLElement) => dialog.matches('[aria-modal="true"], [data-owns-keyboard]') && !dialog.matches('[data-assistant-overlay]');
const covered = () => openDialogs().some(covers);

/** A dialog or a full-screen view lies over the assistant: what it shows is not seen, and opening it would show nothing. */
export function useAssistantCovered(): boolean {
    const byDialog = useSyncExternalStore(onDialogs, covered);
    // The full-screen map is no dialog, and lies over the assistant only where that is docked beside the page.
    const docks = useMediaQuery(DOCK_QUERY);
    const byMap = useStore(s => s.mapFullscreen);
    return byDialog || (byMap && docks);
}
