import { create } from 'zustand';
import { api } from '../api';

/**
 * Whether About you (the `user_profile` row) has anything in it, for the
 * assistant's "Uses About you" line. Read when the drawer opens and again after
 * a line is added or taken back from a chat; Settings writes it directly, and
 * the next open reads that.
 */
export const useAboutYou = create<{ filled: boolean | null }>(() => ({ filled: null }));

export function refreshAboutYou(): void {
    api.getSettings()
        .then(s => useAboutYou.setState({ filled: !!String(s.user_profile ?? '').trim() }))
        .catch(() => { /* the line waits for the next read */ });
}
