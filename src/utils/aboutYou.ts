import { create } from 'zustand';
import { api } from '../api';

/**
 * Whether About you (the `user_profile` row) has anything in it, for the
 * assistant's "Uses About you" line. Read when the drawer opens and again after
 * a line is added or taken back from a chat; a screen that writes the row
 * itself (Settings, `saveAboutYou`) says what it wrote (`noteAboutYou`),
 * so a drawer docked beside it never shows a stale line. `saves` counts those
 * saves: a "Remember this?" card that found its line already there asks again.
 */
export const useAboutYou = create<{ filled: boolean | null; saves: number }>(() => ({ filled: null, saves: 0 }));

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
 * Add these words to About you: the welcome's step and Today's card. The text
 * is read first, since another tab or a chat may have written it meanwhile;
 * words it holds already are not added twice. `instead` is what the same field
 * saved before: still the whole text, it is replaced rather than added to.
 * False when there is no room: nothing is cut and nothing is written.
 */
export async function saveAboutYou(words: string, instead = ''): Promise<boolean> {
    const mine = words.trim();
    const before = String((await api.getSettings()).user_profile ?? '').trim();
    const next = !before || before === instead ? mine
        : !mine || holds(before, mine) ? before
        : `${before}\n${mine}`;
    if (next !== before) {
        if (next.length > PROFILE_MAX) return false;
        await api.setSetting('user_profile', next);
    }
    noteAboutYou(next);
    return true;
}

export function refreshAboutYou(): void {
    const mine = ++latest;
    api.getSettings()
        .then(s => { if (mine === latest) useAboutYou.setState({ filled: !!String(s.user_profile ?? '').trim() }); })
        .catch(() => { /* the line waits for the next read */ });
}
