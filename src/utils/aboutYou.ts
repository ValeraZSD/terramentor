import { create } from 'zustand';
import { api } from '../api';

/**
 * Whether About you (the `user_profile` row) has anything in it, for the
 * assistant's "Uses About you" line. Read when the drawer opens and again after
 * a line is added or taken back from a chat; a screen that writes the row
 * itself (Settings, `saveAboutYou`) says what it wrote (`noteAboutYou`),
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

export const PROFILE_MAX = 3000;     // Settings' own cap on the learner profile

/** Are these words whole lines of the text already? Compared as the server
 *  compares a remembered line (server/rememberLine.js): no edge spaces, any case. */
const holds = (text: string, words: string) => {
    const lines = (s: string) => `\n${s.split('\n').map(l => l.trim().toLowerCase()).join('\n')}\n`;
    return lines(text).includes(lines(words));
};

/**
 * Write these words into About you: the welcome's step and Today's card. The
 * text is read first, since another tab or a chat may have written it
 * meanwhile: the words are added to that, and not twice. `instead` is the text
 * the same field last showed as saved: where it is still the whole text, the
 * words replace it (or, empty, clear it). Resolves with the text as it now
 * stands, or null when there is no room: nothing is cut, nothing is written.
 */
export async function saveAboutYou(words: string, instead = ''): Promise<string | null> {
    const mine = words.trim();
    const before = String((await api.getSettings()).user_profile ?? '').trim();
    const next = !before || before === instead ? mine
        : !mine || holds(before, mine) ? before
        : `${before}\n${mine}`;
    if (next !== before) {
        if (next.length > PROFILE_MAX) return null;
        await api.setSetting('user_profile', next);
    }
    noteAboutYou(next);
    return next;
}

/** The switch for suggested lines was changed outside its page: read where it stands. */
export async function refreshOffers(): Promise<void> {
    const on = (await api.getSettings().catch(() => null))?.remember_offers;
    if (on !== undefined) useAboutYou.setState({ offers: on === 'true' });
}

export function refreshAboutYou(): void {
    const mine = ++latest;
    api.getSettings()
        .then(s => { if (mine === latest) useAboutYou.setState({ filled: !!String(s.user_profile ?? '').trim() }); })
        .catch(() => { /* the line waits for the next read */ });
}
