/**
 * THE GROUPED LIST: a heading, then one card of rows with hairlines between them.
 *
 * The shape every phone settings screen is built from (iOS's inset grouped
 * table, Android's preference category): a quiet caption, one surface, and rows
 * that are a name on the left and what it is or does on the right. Three kinds of
 * row live in it:
 *
 *   ListRow     a row that OPENS something (a page, a section: it ends in a
 *               chevron) or SHOWS something (a value on the right). The whole
 *               row is the target.
 *   ChoiceRow   one of a list to choose from (the interface languages): the
 *               whole row chooses it, and the one in use carries the tick.
 *   SettingRow  a row with a CONTROL on the right (`ui/SettingRow.tsx`), which
 *               measures whether the control still fits beside its name.
 *
 * Both own their look: a caller passes words, an icon and a handler, never a
 * colour, a padding or a class. A screen that needs a list that looks
 * different needs a new primitive here, not a `className`.
 *
 * Tokens (DESIGN.md): the card is `bg-surface` on the page's `bg-canvas`, the
 * rows are parted by `divide-hairline`, the name is `text-strong` at body size
 * and the hint `text-muted` one step under it. A row is at least 44px tall: the
 * phone's touch target, whatever the text inside it.
 */
import React, { createContext, useContext } from 'react';
import { Check, ChevronRight } from 'lucide-react';
import { cx } from './vocabulary';

/**
 * A GROUP'S CAPTION IS NOT SHOUTED.
 *
 * No `text-transform: uppercase`. In Cyrillic, for one, it is actively harder
 * to read: capitals lose the ascenders and descenders that give a word its
 * silhouette, so a heading in capitals is a grey brick where the same words in
 * sentence case are a shape. The rule holds for every label in the app, not just this
 * one — guard: `tools/settings-vocabulary-gates.mjs`.
 *
 * Sentence case, not Title Case: the caption is translated into every
 * language the app ships, and Title Case is an English typographic rule that is
 * simply wrong in Russian, Dutch, Spanish and most of the rest. One rule that
 * holds everywhere beats a rule that looks right in one locale.
 *
 * Losing the capitals costs the caption some of its weight, so the colour
 * takes it back: `text-secondary` (slate-600) on the light page is 7.0:1
 * against `text-muted`'s 4.8:1, and slate-300 on the dark page is 11.6:1.
 */
export const GROUP_CAPTION = 'mb-stack px-1 text-help font-semibold text-secondary';

/** A paragraph that explains: a setting's help, a group's intro. Read at the
 *  help size (14px), set apart by colour, never shrunk to 12px. */
export const NOTE_TEXT = 'text-help text-muted';

/** The card the rows sit in. No `overflow-hidden`: a focus ring or an open
 *  list box inside a row must not be clipped, so the first and last rows round
 *  their own corners instead (`ROW_CORNERS`, `ITEM_CORNERS`). */
const LIST_CARD = 'divide-y divide-hairline rounded-xl bg-surface shadow-sm';

/** A row's own fill (hover, press) follows the card's rounded corners: the
 *  row is the card's child, or its `<li>` is. */
const ROW_CORNERS = 'first:rounded-t-xl last:rounded-b-xl';
const ITEM_CORNERS = '[li:first-child>&]:rounded-t-xl [li:last-child>&]:rounded-b-xl';

/** A row's hint and value. Muted on the card; on the hover or press fill muted
 *  drops to 3.4:1 under a tint in dark, so there they step up a tier. */
const ROW_NOTE = 'text-help text-muted can-hover:group-hover/row:text-secondary group-active/row:text-secondary';

/** Every row's box: at least a thumb tall, name first. */
const ROW_BOX = 'flex w-full min-h-11 items-center gap-3.5 px-gutter text-start';
const ROW_SHAPE = cx(ROW_BOX, 'py-row');

/** A row that is one big button: its fill under the pointer, its focus ring. */
const ROW_PRESS = 'group/row transition-colors can-hover:hover:bg-hover active:bg-fill focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus';

/** Inside a `list` section the rows are `<li>`s of a `<ul>`. */
const InList = createContext(false);

export function ListSection({ id, heading, intro, footer, list = false, className, children }: {
    /** For a link into Settings (`utils/settingTarget.ts`) to find it. */
    id?: string;
    /** The caption over the card, an `<h2>`. Leave it out when the page's own
     *  title already names the list (a page that is only this list). */
    heading?: React.ReactNode;
    /** One short paragraph between the caption and the card. */
    intro?: React.ReactNode;
    /** One short line under the card. */
    footer?: React.ReactNode;
    /** Rows that are items of a list (a menu of pages) rather than settings:
     *  the card is a `<ul>`, each row an `<li>`, so a screen reader says how
     *  many there are. */
    list?: boolean;
    /** Spacing from the page around it, never colour or padding: those are
     *  the list's own. It REPLACES the default `mb-section` (`mb-0` for the
     *  last section): two margin classes on one element are settled by the
     *  stylesheet's order, not by which was written last. */
    className?: string;
    children: React.ReactNode;
}) {
    const Card = list ? 'ul' : 'div';
    return (
        <section id={id} className={className || 'mb-section'}>
            {/* A caption, not a headline: it labels the card below it rather
                than announcing a chapter. Still an h2: the page's outline is
                what a screen reader navigates by. */}
            {heading && <h2 className={GROUP_CAPTION}>{heading}</h2>}
            {intro && (
                <div className="mb-stack px-1">
                    <p className={NOTE_TEXT}>{intro}</p>
                </div>
            )}
            <InList.Provider value={list}>
                <Card className={LIST_CARD}>{children}</Card>
            </InList.Provider>
            {footer && <p className={cx('mt-stack px-1', NOTE_TEXT)}>{footer}</p>}
        </section>
    );
}

/** `data-*` attributes pass through to the row's own element: a test or a
 *  focus-return looks a row up by them. */
type DataAttributes = { [key: `data-${string}`]: string | boolean | undefined };

export function ListRow({ label, hint, icon, value, onOpen, id, ...data }: {
    /** The row's name. */
    label: React.ReactNode;
    /** At most one line under the name: what is inside, or what it is set to. */
    hint?: React.ReactNode;
    /** A Lucide icon, drawn in a tile of the accent. Every row of a list has
     *  one or none does. */
    icon?: React.ReactNode;
    /** What the thing is now, on the right (a language, a version number, a
     *  count). It wraps in under half the row, so a long one never squeezes
     *  the name. */
    value?: React.ReactNode;
    /** The row opens a page or a section: the whole row is a button and ends
     *  in a chevron. */
    onOpen?: () => void;
    id?: string;
} & DataAttributes) {
    const inList = useContext(InList);
    const body = (
        <>
            {icon && (
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent-fg [&>svg]:h-5 [&>svg]:w-5" aria-hidden="true">
                    {icon}
                </span>
            )}
            <span className="min-w-0 flex-1">
                <span className="block text-body font-medium text-strong">{label}</span>
                {hint && <span className={cx('block', ROW_NOTE)}>{hint}</span>}
            </span>
            {value !== undefined && value !== null && (
                <span className={cx('max-w-[45%] text-end', ROW_NOTE)}>{value}</span>
            )}
            {/* Mirrored in right to left by index.css, with every chevron. */}
            {onOpen && <ChevronRight className="h-5 w-5 shrink-0 text-faint" aria-hidden="true" />}
        </>
    );
    const row = onOpen ? (
        <button
            type="button"
            id={id}
            onClick={onOpen}
            className={cx(ROW_SHAPE, inList ? ITEM_CORNERS : ROW_CORNERS, ROW_PRESS)}
            {...data}
        >
            {body}
        </button>
    ) : (
        <div id={id} className={ROW_SHAPE} {...data}>{body}</div>
    );
    return inList ? <li>{row}</li> : row;
}

/** One of a list to choose from, applied as it is pressed. The tick's place is
 *  kept on every row, so choosing one moves nothing. Tighter than a setting's
 *  row: a list of twenty is scanned, and each is one line. */
export function ChoiceRow({ label, value, selected, onChoose }: {
    label: React.ReactNode;
    /** The same thing said another way, at the end of the row. */
    value?: React.ReactNode;
    selected: boolean;
    onChoose: () => void;
}) {
    const inList = useContext(InList);
    const row = (
        <button
            type="button"
            aria-current={selected || undefined}
            onClick={onChoose}
            className={cx(ROW_BOX, 'py-2', inList ? ITEM_CORNERS : ROW_CORNERS, ROW_PRESS)}
        >
            <span className="min-w-0 flex-1 text-body font-medium text-strong">{label}</span>
            {value && <span className={ROW_NOTE}>{value}</span>}
            <Check className={cx('h-5 w-5 shrink-0 text-accent-fg', !selected && 'invisible')} aria-hidden="true" />
        </button>
    );
    return inList ? <li>{row}</li> : row;
}
