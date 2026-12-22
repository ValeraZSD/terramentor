import { createContext, useContext, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ListRow } from '../ui/List';
import { SETTINGS_SUBPAGES, type SettingsSubPage } from './sections';

/**
 * A PAGE INSIDE A SECTION.
 *
 * A section shows what most people came for, and what is long or rare is one
 * row down: "Colours and background" opens the palettes, "Visuals" the list of
 * kinds. A section that drew everything at once was up to six phone screens
 * long, and the setting looked for was somewhere in it.
 *
 * Each is an address of its own (`/settings#colours`), named in
 * `server/settingsIndex.js` with the section it is inside, so the search, the
 * assistant and an old link all land on the page that holds the row now.
 *
 *   MainPage     what the section itself shows
 *   SubPage      one page inside it
 *   SubPageRow   the row that opens one: its name, what is there or what it is
 *                set to, and a chevron
 *
 * Every page stays MOUNTED and is toggled with `hidden`, like the sections: a
 * save in flight and a half-written answer survive moving between them.
 */
export const SubPageContext = createContext<{
    /** The page open inside the section, or null on the section itself. */
    sub: SettingsSubPage | null;
    open: (sub: SettingsSubPage) => void;
}>({ sub: null, open: () => { } });

/** Which page inside a section is open: for a panel that loads or plays only
 *  while it is on screen. */
export const useSubPage = () => useContext(SubPageContext).sub;

/** Puts the keyboard on the open page's title: for a control that is about to
 *  leave the page it was pressed on, which would drop the focus to the body. */
export function focusPageTitle() {
    [...document.querySelectorAll<HTMLElement>('[data-subpage-title], [data-settings-title]')]
        .reverse().find(el => el.getClientRects().length > 0)?.focus({ preventScroll: true });
}

export function MainPage({ active, children }: { active: boolean; children: ReactNode }) {
    const { sub } = useContext(SubPageContext);
    return <div hidden={!active || sub !== null}>{children}</div>;
}

export function SubPage({ id, active, children }: { id: SettingsSubPage; active: boolean; children: ReactNode }) {
    const { sub } = useContext(SubPageContext);
    return <div hidden={!active || sub !== id} data-subpage={id}>{children}</div>;
}

export function SubPageRow({ to, label, hint, value }: {
    to: SettingsSubPage;
    /** The page's own name, unless the row says it another way. */
    label?: ReactNode;
    hint?: ReactNode;
    value?: ReactNode;
}) {
    const { t: tr } = useTranslation();
    const { open } = useContext(SubPageContext);
    return (
        <ListRow
            label={label ?? tr(SETTINGS_SUBPAGES[to].label)}
            hint={hint}
            value={value}
            onOpen={() => open(to)}
            data-opens={to}
        />
    );
}
