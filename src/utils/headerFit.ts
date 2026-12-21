/**
 * How the app's top bar spends its width: the logo and then the places (or, in
 * a course, its name) on the left; the search and the app's actions on the
 * right.
 *
 * The header is as wide as the PAGE column, not the window: the assistant docks
 * beside it at a width the learner drags (up to 60% of the screen), so a
 * 1280px window can leave a 760px header, and a 1024px one about 410px. A
 * rail that scrolled with a fade at its edge would, at those widths, cut
 * "Schedule" to "Schedul" and hide Atlas entirely, which reads as a rendering
 * fault. So the bar gives things up in a fixed order, each step only when the
 * one before it is not enough, and never cuts a tab:
 *
 *   1. the logo loses its word and is the mark alone;
 *   2. the search shrinks to its magnifier;
 *   3. the mark goes too: a place to go outranks a picture;
 *   4. the tabs that still do not fit move into a "More" menu, the tab you
 *      are on always staying in the rail;
 *   5. with no room for even that tab beside "More", the menu button itself
 *      takes the tab's name ("Atlas ▾") and its menu lists every tab. A
 *      bare "More" there named the page you were on nowhere on screen.
 *
 * Pure arithmetic on measured widths (px), so a gate can drive it.
 */
export interface BarRoom {
    /** The header's content width, padding removed. */
    inner: number;
    /** The gap between any two neighbours in the header. */
    gap: number;
    /** The logo with its word, and as the mark alone. */
    logo: number;
    mark: number;
    /** The search button with its words and shortcut, and as its icon alone. */
    search: number;
    searchIcon: number;
    /** What stands around the search (the update, the assistant, Settings), at its natural width. */
    right: number;
}

export interface HeaderRoom extends BarRoom {
    /** Each tab's natural width, in rail order, and the gap between two. */
    tabs: number[];
    tabGap: number;
    /** The "More" button. */
    more: number;
}

export type LogoForm = 'full' | 'mark' | 'none';

export interface BarFit {
    logo: LogoForm;
    /** The search is drawn as its icon alone. */
    searchIcon: boolean;
}

export interface HeaderFit extends BarFit {
    /** Indices of the tabs drawn in the rail, in rail order; the rest go in More. */
    shown: number[];
    /** Step 5: the rail is one menu button named after the active tab. */
    switcher: boolean;
}

/** Sub-pixel widths are measured as fractions; half a pixel is not an overflow. */
const SLACK = 0.5;

/** Steps 1 to 3, fullest first. */
const STEPS: BarFit[] = [
    { logo: 'full', searchIcon: false },
    { logo: 'mark', searchIcon: false },
    { logo: 'mark', searchIcon: true },
    { logo: 'none', searchIcon: true },
];

/** What a step leaves between the logo and the search. */
function middle({ inner, gap, logo, mark, search, searchIcon, right }: BarRoom, step: BarFit): number {
    const brand = step.logo === 'full' ? logo + gap : step.logo === 'mark' ? mark + gap : 0;
    return inner - brand - gap - (step.searchIcon ? searchIcon : search) - gap - right;
}

/**
 * The bar beside a back arrow and, in a course, its name. `left` is their
 * natural width, the name whole; `least` is what they keep before the search
 * loses its words or the mark goes. A name longer than the bar is cut whatever
 * is given up, so only the logo's word makes way for all of it.
 */
export function fitTitle(room: BarRoom, left: number, least: number): BarFit {
    if (left <= middle(room, STEPS[0]) + SLACK) return STEPS[0];
    const need = Math.min(left, least);
    return STEPS.slice(1).find(step => need <= middle(room, step) + SLACK) ?? STEPS[STEPS.length - 1];
}

export function fitHeader(room: HeaderRoom, active: number): HeaderFit {
    const { tabs, tabGap, more } = room;
    const all = tabs.map((_, i) => i);
    const width = (shown: number[]) =>
        shown.reduce((sum, i) => sum + tabs[i], 0) + tabGap * Math.max(0, shown.length - 1);
    const rail = width(all);

    const step = STEPS.find(s => rail <= middle(room, s) + SLACK);
    if (step) return { ...step, shown: all, switcher: false };

    const last = STEPS[STEPS.length - 1];
    const left = middle(room, last);
    // The first k tabs, the active one swapped in for the last when it would
    // otherwise be hidden; the More button follows the rail after one gap.
    for (let k = tabs.length - 1; k > 0; k--) {
        let shown = all.slice(0, k);
        if (active >= 0 && !shown.includes(active)) shown = [...all.slice(0, k - 1), active];
        if (width(shown) + tabGap + more <= left + SLACK) return { ...last, shown, switcher: false };
    }
    // The last step, so it is taken even when the name does not fit whole:
    // the button truncates its label rather than fall back to "More".
    return { ...last, shown: [], switcher: active >= 0 };
}
