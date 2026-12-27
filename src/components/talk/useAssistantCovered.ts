import { useSyncExternalStore } from 'react';
import { onDialogs, openDialogs } from '../../hooks/useDialogFocus';

/** Takes the whole screen: a dialog, or a card review, which keeps the keyboard as one. A small panel or a menu does not. */
const covers = (dialog: HTMLElement) => dialog.matches('[aria-modal="true"], [data-owns-keyboard]') && !dialog.matches('[data-assistant-overlay]');
const covered = () => openDialogs().some(covers);

/** A dialog or a full-screen view lies over the assistant: what it shows is not seen, and opening it would show nothing. */
export const useAssistantCovered = () => useSyncExternalStore(onDialogs, covered);
