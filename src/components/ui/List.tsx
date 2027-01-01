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
 *   ChoiceRows  one of a few, a row each: the radio, the name, what it means.
 *   AddRow      the last row of a list the reader can add to.
 *   SettingRow  a row with a CONTROL on the right (`ui/SettingRow.tsx`), which
 *               measures whether the control still fits beside its name.
 *
 * All three own their look: a caller passes words, an icon and a handler, never a
 * colour, a padding or a class. A screen that needs a list that looks
 * different needs a new primitive here, not a `className`.
 *
 * Tokens (DESIGN.md): the card is `bg-surface` on the page's `bg-canvas`, the
 * rows are parted by `divide-hairline`, the name is `text-strong` at body size
 * and the hint `text-muted` one step under it. A row is at least 44px tall: the
 * phone's touch target, whatever the text inside it.
 */
import React, { createContext, useContext, useId } from 'react';
import { ChevronRight, Plus } from 'lucide-react';
import Radio from './Radio';
import { cx } from './vocabulary';

/**
 * A GROUP'S CAPTION IS NOT SHOUTED.
 *
 * No `text-transform: uppercase`. In Cyrillic, for one, it is actively harder
 * to read: capitals lose the ascenders and descenders that give a word its
 * silhouette, so a heading in capitals is a grey brick where the same words in
 * sentence case are a shape. The rule holds for every label in the app, not just this
 * one — report: `tools/style-lint.mjs --only caps`.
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
export const GROUP_CAPTION = 'mb-stack text-help font-semibold text-secondary';

/** A paragraph that explains: a setting's help, a group's intro. Read at the
 *  help size (14px), set apart by colour, never shrunk to 12px. */
export const NOTE_TEXT = 'text-help text-muted';

/** The card the rows sit in. No `overflow-hidden`: a focus ring or an open
 *  list box inside a row must not be clipped, so the first and last rows round
 *  their own corners instead (`ROW_CORNERS`, `ITEM_CORNERS`). */
const LIST_CARD = 'divide-y divide-hairline rounded-xl bg-surface shadow-sm';
/** Rows that are each a thing of their own (a version kept, with what it says
 *  and two presses) stand apart: a card each, the page between them. A hairline
 *  between rows this tall read as one more line of the row above. */
const APART_CARDS = 'flex flex-col gap-stack [&>*]:rounded-xl [&>*]:bg-surface [&>*]:shadow-sm';

/** The tile a row's icon stands in. */
export const ROW_TILE = 'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent-fg [&>svg]:h-5 [&>svg]:w-5';

/** One item of a `tiles` section: the list's surface with a line round it, since
 *  a picture's ground can be the page's own colour in dark. An odd last item takes
 *  the whole line. */
export const TILE = 'rounded-xl border bg-surface shadow-sm last:odd:col-span-2';

/** A row's own fill (hover, press) follows the card's rounded corners: the
 *  row is the card's child, or its `<li>` is. */
const ROW_CORNERS = 'first:rounded-t-xl last:rounded-b-xl';
const ITEM_CORNERS = '[li:first-child>&]:rounded-t-xl [li:last-child>&]:rounded-b-xl';

/** A row's hint and value. Muted on the card; on the hover or press fill muted
 *  drops to 3.4:1 under a tint in dark, so there they step up a tier. */
const ROW_NOTE = 'text-help text-muted can-hover:group-hover/row:text-secondary group-active/row:text-secondary';

/** A hint and a value share the row's line while each has half of 16rem. In
 *  less, a paragraph beside a value is a column of single words (a phone at the
 *  largest text size), so there the value goes under it. */
const NOTES_SHARE = 'flex items-center gap-3.5 [@container_(max-width:16rem)]:block';
const VALUE_SHARES = 'max-w-[50%] text-end [@container_(max-width:16rem)]:block [@container_(max-width:16rem)]:max-w-none [@container_(max-width:16rem)]:text-start';

/** Every row's box: at least a thumb tall, name first. */
const ROW_SHAPE = 'flex w-full min-h-11 items-center px-gutter py-row text-start';

/** A row that is one big button: its fill under the pointer, its focus ring. */
const ROW_PRESS = 'group/row transition-colors can-hover:hover:bg-hover active:bg-fill focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus';

/** Inside a `list` section the rows are `<li>`s of a `<ul>`. */
const InList = createContext(false);

export function ListSection({ id, heading, intro, footer, list = false, apart = false, tiles = false, className, children }: {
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
    /** A card for each row instead of one card for all (`APART_CARDS`). */
    apart?: boolean;
    /** The items stand as cards two across, not as rows of one card: for items
     *  that ARE a picture, where the section has room to show it large. Each item
     *  then draws its own surface (`TILE`). */
    tiles?: boolean;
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
                <div className="mb-stack">
                    <p className={NOTE_TEXT}>{intro}</p>
                </div>
            )}
            <InList.Provider value={list}>
                <Card className={tiles ? 'grid grid-cols-2 gap-3' : apart ? APART_CARDS : LIST_CARD}>{children}</Card>
            </InList.Provider>
            {footer && <p className={cx('mt-stack', NOTE_TEXT)}>{footer}</p>}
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
    /** What the thing is now, on the right (a version number, a count). It
     *  wraps in under half the row, so a long one never squeezes the name, and
     *  goes under a hint that has no room beside it. */
    value?: React.ReactNode;
    /** The row opens a page or a section: the whole row is a button and ends
     *  in a chevron. */
    onOpen?: () => void;
    id?: string;
} & DataAttributes) {
    const inList = useContext(InList);
    const words = (
        <span className="block min-w-0 flex-1">
            <span className="block text-body font-medium text-strong">{label}</span>
            {hint && <span className={cx('block', ROW_NOTE)}>{hint}</span>}
        </span>
    );
    const valued = value !== undefined && value !== null;
    const body = (
        <>
            {icon && (
                <span className={ROW_TILE} aria-hidden="true">
                    {icon}
                </span>
            )}
            {valued && hint ? (
                <span className="min-w-0 flex-1 [container-type:inline-size]">
                    <span className={NOTES_SHARE}>
                        {words}
                        <span className={cx(VALUE_SHARES, ROW_NOTE)}>{value}</span>
                    </span>
                </span>
            ) : (
                <>
                    {words}
                    {valued && <span className={cx('max-w-[45%] text-end', ROW_NOTE)}>{value}</span>}
                </>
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
            className={cx(ROW_SHAPE, 'gap-3.5', inList ? ITEM_CORNERS : ROW_CORNERS, ROW_PRESS)}
            {...data}
        >
            {body}
        </button>
    ) : (
        <div id={id} className={cx(ROW_SHAPE, 'gap-3.5')} {...data}>{body}</div>
    );
    return inList ? <li>{row}</li> : row;
}

/** A choice's fill under the pointer follows the card's corners when the choices
 *  are the card's first or last thing. */
const CHOICE_CORNERS = '[:first-child>&:first-child]:rounded-t-xl [:last-child>&:last-child]:rounded-b-xl';
/** The same fill for choices inside padding of their own: behind the row and a
 *  little past its text, so the text keeps the padding's edge. */
const CHOICE_FILL = "relative isolate before:absolute before:-inset-x-2 before:inset-y-0 before:-z-10 before:rounded-lg before:transition-colors can-hover:hover:before:bg-hover active:before:bg-fill";

/**
 * One of a few, where each needs a line to say what it means: a row each, the
 * radio at the start, the names and the lines all at one edge.
 *
 * Never a frame round each choice: three framed cards side by side in a settings
 * card were a box in a box, gave each text a third of the line, and put their
 * texts at three heights as soon as one name wrapped. Choices that are a word
 * each are a `SegmentedControl`; more than five are a `Select`.
 */
export function ChoiceRows<T extends string>({ label, name, value, options, onChange, flush = false }: {
    /** What is being chosen, for a screen reader: the caption over the card says
     *  it to the eye. */
    label: string;
    /** Groups the radios (`ui/Radio.tsx`). */
    name: string;
    value: T;
    options: readonly { value: T; label: React.ReactNode; hint?: React.ReactNode; tag?: React.ReactNode }[];
    onChange: (value: T) => void;
    /** The choices stand inside something that has its own side padding. */
    flush?: boolean;
}) {
    const id = useId();
    return (
        <div role="radiogroup" aria-label={label} className="divide-y divide-hairline">
            {options.map(o => (
                <label
                    key={o.value}
                    className={cx('group/row flex min-h-11 cursor-pointer items-start gap-3 py-row', flush ? CHOICE_FILL : cx('px-gutter transition-colors can-hover:hover:bg-hover active:bg-fill', CHOICE_CORNERS))}
                >
                    {/* The circle is level with the name's line: 18px in its 24. */}
                    <Radio
                        name={name}
                        value={o.value}
                        className="mt-[0.1875rem]"
                        checked={value === o.value}
                        // The name alone: the label holds the hint too, and it would be read twice.
                        aria-labelledby={`${id}-${o.value}-name`}
                        aria-describedby={o.hint ? `${id}-${o.value}` : undefined}
                        onChange={() => onChange(o.value)}
                    />
                    <span className="min-w-0 flex-1">
                        <span id={`${id}-${o.value}-name`} className="flex flex-wrap items-center gap-x-2 text-body font-medium text-strong">
                            {o.label}
                            {o.tag && <span className="rounded bg-accent/10 px-1.5 py-0.5 text-caption font-medium text-accent-fg">{o.tag}</span>}
                        </span>
                        {o.hint && <span id={`${id}-${o.value}`} className={cx('block', ROW_NOTE)}>{o.hint}</span>}
                    </span>
                </label>
            ))}
        </div>
    );
}

/** The last row of a list the reader can add to: the whole row adds one, and
 *  its plus stands where the rows above it have their icons. Its words name
 *  what is added ("Add a search link"), since the row is read on its own. */
export function AddRow({ label, onAdd, buttonRef }: {
    label: React.ReactNode;
    onAdd: () => void;
    buttonRef?: React.Ref<HTMLButtonElement>;
}) {
    const inList = useContext(InList);
    const row = (
        <button ref={buttonRef} type="button" onClick={onAdd} className={cx(ROW_SHAPE, 'gap-3', inList ? ITEM_CORNERS : ROW_CORNERS, ROW_PRESS)}>
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-fill text-accent-fg" aria-hidden="true">
                <Plus className="h-5 w-5" />
            </span>
            <span className="min-w-0 flex-1 text-body font-medium text-accent-fg">{label}</span>
        </button>
    );
    return inList ? <li>{row}</li> : row;
}
