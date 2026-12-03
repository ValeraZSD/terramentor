import { create } from 'zustand';
import { api } from '../api';

/**
 * Whether About you (the `user_profile` row) has anything in it, for the
 * assistant's "Uses About you" line. Read when the drawer opens and again after
 * a line is added or taken back from a chat; a screen that writes the row
 * itself (Settings, the welcome screen) says what it wrote (`noteAboutYou`),
 * so a drawer docked beside it never shows a stale line.
 */
export const useAboutYou = create<{ filled: boolean | null }>(() => ({ filled: null }));

/** About you was just saved as `text`. */
export function noteAboutYou(text: string): void {
    useAboutYou.setState({ filled: !!text.trim() });
}

export function refreshAboutYou(): void {
    api.getSettings()
        .then(s => useAboutYou.setState({ filled: !!String(s.user_profile ?? '').trim() }))
        .catch(() => { /* the line waits for the next read */ });
}
