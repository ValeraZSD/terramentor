/**
 * THE CONTROL VOCABULARY.
 *
 * The app had a colour system (accent tokens, the surface ladder, four themes)
 * and no SIZE system, so every control was sized at its call site: 186 buttons
 * in 50 distinct shapes, five different heights on the Settings page alone
 * (28 / 32 / 40 / 44 / 48px). Each one was locally defensible and no two agreed,
 * which is what "a rainbow of variation" looks like from the outside.
 *
 * The rule these constants exist to enforce: **shape carries meaning**. Height
 * says how important the control is, radius says what KIND of thing it is, fill
 * says what it does. When those vary for any other reason the reader has to
 * re-read every row, and the real distinctions have nothing left to say them
 * with.
 *
 * Three heights, and that is the whole scale:
 *
 *   sm  32px  a control inside a dense row: a list row, a toolbar, a chip
 *             strip, a panel or pane header (where it may be that header's
 *             primary, like the topic panel's Study).
 *   md  40px  THE DEFAULT. Every button, field and select in a settings row,
 *             a panel, a card, a dialog footer, and the app's top bar (its
 *             tabs, search, actions and update button all at 40px: at `sm`
 *             their words were 12px beside the tabs' 14px).
 *   lg  44px  a narrow card that IS the screen and is pressed on a phone (the
 *             lock screens, the review session's own screens), and the
 *             fields of a form on such a card.
 *
 * Every size also carries `touch:min-h-11`, so a finger always gets its 44px
 * even where a mouse gets 32 or 40 — input capability is a media query here,
 * never a width breakpoint (see `can-hover:` / `touch:` in tailwind.config.js).
 *
 * Radius is a TYPE, not a taste:
 *   rounded-lg    every control (button, field, select, stepper, segment)
 *   rounded-xl    a panel or card — so a control never reads as a card
 *   rounded-full  a switch, a status pill, an avatar — things that are not boxes
 *
 * Focus is not optional and not a per-site decision: `FOCUS_RING` goes on every
 * interactive element. It uses no ring-offset on purpose — an offset paints the
 * ring's inner gap in `--tw-ring-offset-color` (white by default), which is
 * wrong on three of the four themes.
 *
 * ACTIONS THAT SIT TOGETHER LOOK ALIKE. One button can be right on its own and
 * still wrong beside its neighbour: a full-width 44px primary with an icon over
 * a small outlined one with none reads as two different apps. So an ACTION
 * GROUP — the buttons that end a dialog, a form, a card, a banner or an empty
 * state — follows four rules (`tools/action-group-gates.mjs`):
 *
 *   one size     every button in the group takes the same `size`;
 *   one width    all `block` (stacked, each at the card's edge) or none;
 *   one icon     a leading icon on every labelled button or on none;
 *   one primary  at most one `primary`, the thing the group is for.
 *
 * Which size and width:
 *   md, auto width   THE DEFAULT for every action group: a dialog's foot, a
 *                    card's actions, a banner, an empty state.
 *   lg + block       a narrow card that is the whole screen and is pressed on
 *                    a phone (the lock screens, the finished-project screen,
 *                    the review session's own screens): every action stacked
 *                    at the card's edge, every one framed (primary or neutral).
 *   sm               inside a dense row only (a list row, a toolbar, a chip
 *                    strip, a panel header, a notice strip in the app's own
 *                    chrome, which stacks against the 32px course header) —
 *                    never the group that ends a dialog or a card.
 *
 * Which fill: a dismissal (Cancel, Close, Later, Not now, Done) is `quiet`
 * only in a group that has a `primary`; anywhere else it is `neutral`, or
 * beside two outlined buttons it reads as text. A second real action is
 * `neutral`. A confirmed deletion is the one solid red (`confirmDanger`). A dismissal never carries an icon, so a group holding one carries
 * none — a trailing chevron or external-link arrow says where a button GOES and
 * is not an icon in this sense.
 *
 * Where: a group ENDS its surface, aligned to the end, the secondary before the
 * primary (the primary is last, under the reader's right hand). A tertiary
 * action that DOES something ("Remove schedule", "Mark done without the
 * check") is outlined (`neutral`, `danger` if it removes) at the group's size,
 * at the START of the same row — or, in a stacked group, last: quiet, with no
 * edge, it read as a caption. Never a smaller button tucked under the text.
 * In a dialog's footer only a way out may be quiet (dialog-footer-gates).
 *
 * A group that changes with state is written as a ternary (`a ? <X/> : <Y/>`),
 * so each state is one group; a shared shape is a props object spread on each
 * member (`const ACTION = { size: 'lg', block: true } as const`).
 */

/** Ring every interactive control shares. Keyboard-only, never on a mouse press. */
export const FOCUS_RING =
    'outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-0';

/** Base shape every control shares: layout, radius, weight, motion, touch floor. */
export const CONTROL_BASE =
    'inline-flex items-center justify-center gap-1.5 rounded-lg font-medium ' +
    'transition-colors [touch-action:manipulation] select-none ' +
    'disabled:cursor-default disabled:shadow-none ' + FOCUS_RING;

/**
 * A disabled control is a flat slate surface with slate text, not a faded copy
 * of itself. `opacity` took an accent button on a tinted page down to a pale
 * wash of the tint that nobody read as a button (the New project dialog's
 * footer); a grey fill with 6:1 text still reads as a control that is switched
 * off, whatever colour the page is. Per variant, because a `quiet` control has
 * no fill to replace. Said again under the pointer: `can-hover:` is a media
 * query, sorted after `disabled:`, so a variant's hover would otherwise light a
 * control that is switched off.
 */
export const DISABLED_FILL =
    'disabled:bg-disabled disabled:text-disabled disabled:border-disabled ' +
    'disabled:can-hover:hover:bg-disabled disabled:can-hover:hover:text-disabled disabled:can-hover:hover:border-disabled';

export type ControlSize = 'sm' | 'md' | 'lg';

/** Height + horizontal padding + type size. The ONLY three sizes in the app. */
export const CONTROL_SIZE: Record<ControlSize, string> = {
    sm: 'h-8 px-2.5 text-xs touch:min-h-11',
    md: 'h-10 px-3.5 text-sm touch:min-h-11',
    lg: 'h-11 px-4 text-sm',
};

/**
 * How far a `quiet` control that starts a row is pulled out, so that what is
 * seen of it (its icon's stroke, or its first letter) stands on the column's
 * edge. Its padding shows only under the pointer: without this, Back sat a
 * finger's width right of the text above it. The icon's own 24px box is
 * empty at the sides, hence the 2px more.
 */
export const EDGE_START: Record<ControlSize, { words: string; icon: string }> = {
    sm: { words: '-ms-2.5', icon: '-ms-3' },
    md: { words: '-ms-3.5', icon: '-ms-4' },
    lg: { words: '-ms-4', icon: '-ms-[1.125rem]' },
};

/** Square variant of the same scale, for a control that is only an icon. */
export const CONTROL_SIZE_ICON: Record<ControlSize, string> = {
    sm: 'h-8 w-8 touch:min-h-11 touch:min-w-11',
    md: 'h-10 w-10 touch:min-h-11 touch:min-w-11',
    lg: 'h-11 w-11',
};

/**
 * What a control DOES, in four fills plus danger. A screen should hold exactly
 * one `primary` — the thing you came to the screen to do.
 */
export type ControlVariant = 'primary' | 'neutral' | 'subtle' | 'quiet' | 'danger' | 'confirmDanger';

export const CONTROL_VARIANT: Record<ControlVariant, string> = {
    // The one action this screen is for. White on accent is the house pattern
    // (see the button-colour convention: saturated hues take white labels).
    primary: 'bg-accent text-on-accent can-hover:hover:bg-accent/90 active:bg-accent/80 shadow-sm ' + DISABLED_FILL,
    // The default. An outline, so it never competes with `primary` but still
    // reads as a control at rest — which a text-only button does not.
    neutral: 'border border-control text-normal can-hover:hover:bg-hover active:bg-fill ' + DISABLED_FILL,
    // A filled neutral, for a control that sits ON a card rather than in a row
    // of them (a toolbar button, a refresh beside a heading).
    subtle: 'bg-fill text-normal can-hover:hover:bg-fill-strong ' + DISABLED_FILL,
    // No resting chrome at all: only for an action whose meaning is carried by
    // its icon or its place (a close X, a row's overflow menu). Under the
    // pointer it takes the filled control's fill, since it has no edge to
    // carry a fainter wash.
    quiet: 'text-secondary can-hover:hover:bg-fill can-hover:hover:text-strong disabled:text-faint ' +
        'disabled:can-hover:hover:bg-transparent disabled:can-hover:hover:text-faint',
    // Destructive. Outline at rest — a solid red button invites the accident it
    // is warning about.
    danger: 'border border-danger-line text-danger can-hover:hover:bg-danger-soft ' + DISABLED_FILL,
    // The ONE solid red: the button that carries out a deletion the reader has
    // already asked for, in the dialog that asks "are you sure?". There it is
    // the dialog's primary, and as an outline it would read as quieter than
    // Cancel. Anywhere else, `danger`. Red in both themes, like the accent.
    confirmDanger: 'bg-red-600 text-on-accent can-hover:hover:bg-red-700 active:bg-red-800 shadow-sm ' + DISABLED_FILL,
};

/**
 * A FIELD (input, select, textarea) is not a button: it goes DOWN the surface
 * ladder, never up: `bg-field` (white, slate-900 in dark) on a `bg-surface`
 * panel. Adjacent fields must not disagree about this — one at slate-900 and
 * the other at slate-700 — which is why it is a constant.
 *
 * Its placeholder is `text-muted`, the faintest colour words may take (4.5:1):
 * a placeholder is often the only thing saying what goes in the box.
 */
export const FIELD_BASE =
    // No width here on purpose: `w-full` baked into the base beat a caller's
    // `w-auto` (Tailwind orders by its own stylesheet, not by class order), which
    // collapsed a filter box next to an auto-width select. Width is the caller's.
    'rounded-lg border border-control bg-field text-strong placeholder:text-muted ' +
    'transition-colors focus-visible:border-focus ' +
    'disabled:opacity-45 disabled:cursor-default ' + FOCUS_RING;

/** Field heights match the control scale so a row of both lines up exactly. */
export const FIELD_SIZE: Record<ControlSize, string> = {
    sm: 'h-8 px-2.5 text-xs touch:min-h-11',
    md: 'h-10 px-3 text-sm touch:min-h-11',
    lg: 'h-11 px-3.5 text-sm',
};

/** Join class strings, dropping the falsy ones. */
export const cx = (...parts: (string | false | null | undefined)[]) =>
    parts.filter(Boolean).join(' ');
