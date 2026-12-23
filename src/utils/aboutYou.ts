import { create } from 'zustand';
import { api } from '../api';

/**
 * Whether About you (the `user_profile` row) has anything in it, for the
 * assistant's "Uses About you" line. Read when the drawer opens and again after
 * a line is added or taken back from a chat; a screen that writes the row
 * itself (Settings, the welcome screen) says what it wrote (`noteAboutYou`),
 * so a drawer docked beside it never shows a stale line. `saves` counts those
 * saves: a "Remember this?" card that found its line already there asks again.
 * `offers`: the switch in Settings, once it was pressed in this window; a card
 * on screen goes when it is turned off.
 */
export const useAboutYou = create<{ filled: boolean | null; saves: number; offers: boolean | null }>(() => ({ filled: null, saves: 0, offers: null }));

// Each note or read takes a number; a read's answer lands only if nothing
// newer came first, so a slow read never puts back what a save just changed.
let latest = 0;

/** About you was just saved as `text`. */
export function noteAboutYou(text: string): void {
    latest++;
    useAboutYou.setState(s => ({ filled: !!text.trim(), saves: s.saves + 1 }));
}

export function refreshAboutYou(): void {
    const mine = ++latest;
    api.getSettings()
        .then(s => { if (mine === latest) useAboutYou.setState({ filled: !!String(s.user_profile ?? '').trim() }); })
        .catch(() => { /* the line waits for the next read */ });
}
