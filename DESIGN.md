---
name: Terramentor
format: DESIGN.md (google-labs-code/design.md, alpha); the code is the truth, this file names it
colors:
  source: src/utils/designTokens.ts        # one table: CSS variables, Tailwind classes, the contrast gate
  themes: light, dark, 16 page tints, "More contrast", any accent colour
typography:
  title:   { size: 1.5rem,   line: 2rem,    weight: 700 }
  heading: { size: 1.125rem, line: 1.75rem, weight: 600 }
  body:    { size: 1rem,     line: 1.5rem }
  help:    { size: 0.875rem, line: 1.25rem }
  caption: { size: 0.75rem,  line: 1rem }   # rises with "Larger text and buttons"
spacing: { stack: 0.5rem, row: 0.75rem, gutter: 1rem, section: 1.5rem }
rounded: { control: lg, card: xl, chip: full }
components: src/components/ui/
gates: tools/design-system-gates.mjs, tools/control-gates.mjs, tools/rtl-gates.mjs, tools/quiet-status-gates.mjs
---

# Terramentor design system

For anyone, person or agent, writing a screen. Read this before adding a class.
The rules hold in every theme the learner can set: light or dark, sixteen
page tints, "More contrast", any accent colour, interface scale 80-160%,
larger text, right to left. A screen written in the tokens and primitives
below gets all of that without writing any theme code itself.

## Overview

- **Name a colour by what it is for, never by its value.** `bg-surface`, not
  `bg-white dark:bg-slate-800`. A token has a light and a dark value and reads
  the theme ramp (`src/utils/themeRamp.ts`), so tint and "More contrast" reach
  it with no code. No `dark:` twin is ever needed for a token.
- **Use a primitive from `src/components/ui/` before writing markup.** A
  primitive owns its look: pass words, an icon, a handler, a `variant`, never a
  colour or padding class. Need a different look? Add a variant to the
  primitive.
- **The gate counts the old way.** `tools/design-system-gates.mjs` counts raw
  greys (`slate-`, `gray-`, `zinc-`, `neutral-`, `stone-`, `white`, `black`),
  `dark:` variants, hex colours (six or eight digits, or in a class) and text
  under 12px in every `.ts` and `.tsx`
  file under `src` (comments aside), against `tools/design-system-baseline.json`.
  A count may fall, never rise, and a fall is written down in the same change:
  after moving a file onto the tokens, `node tools/design-system-gates.mjs --update`.

Borrowed, and from where: foreground/background pairs, `muted` and `ring`
(shadcn/ui); one ladder of numbered steps per hue, each with a job (Radix
Colors); surface containers and `outline` against `outline-variant` (here
`line` against `hairline`) (Material 3); the inset grouped list and its label
tiers (Apple's grouped tables and `label`/`secondaryLabel`).

## Colors

Backgrounds, `bg-*`, from the page up:

| token | for |
|---|---|
| `bg-canvas` | the page behind the cards |
| `bg-surface` | a card, panel or sheet on the page |
| `bg-inset` | a block inside a card (a quote, a footer strip); goes DOWN in dark |
| `bg-raised` | a header band on a card |
| `bg-field` | a text field, the picked segment, an opened disclosure's body |
| `bg-popover` | a menu or list box over the page |
| `bg-highlight` | the menu option under the pointer or the keys |
| `bg-fill` / `bg-fill-strong` | a filled control at rest / under the pointer (`subtle` button, segmented track) |
| `bg-fill-page` | the same fill sitting on the page instead of a card |
| `bg-hover` | a row or bordered button under the pointer |
| `bg-control` | a control drawn in edge colour (an off switch's track, a sheet's handle) |
| `bg-on-accent` | a mark on the accent (a switch's knob) |
| `bg-track` / `bg-mark` | the empty part of a bar / a neutral mark with no status |
| `bg-disabled` | a disabled control |
| `bg-scrim` | behind a modal sheet |

Words, `text-*`, strongest first: `text-strong` (headings, names, values),
`text-normal` (body, labels in controls), `text-secondary` (a line that must
still be read), `text-muted` (hints, counts, placeholders: the faintest words
may take), `text-faint` (a chevron, a decorative icon; words only when they are
switched off: a disabled option, a disabled `quiet` button),
`text-on-accent`, `text-disabled`. On a menu, a control's fill or a row under
the pointer use `text-secondary` or stronger, never `text-muted`.

Edges (`border-*`, also `ring-*`, `divide-*`, `outline-*`): `border-hairline`
between rows in one card, `border-line` a card's or section's edge,
`border-control` a field's or bordered button's edge, `border-popover` the edge
of something floating, `border-strong` an unticked radio or check box (3:1),
`border-selected` the outline round a picked swatch, `border-disabled`.

Status, any property: `text-danger`, `bg-danger-soft`, `border-danger-line`;
`text-warning`, `bg-warning-soft`, `border-warning-line`; `text-success`,
`bg-success-soft`, `border-success-line`; `text-info`. Status colours mean
status and nothing else. `bg-marked` is behind words something points at (the
passage a source was cited for), under `text-strong`. Focus is always `ring-focus` (the accent), through
`FOCUS_RING` in `ui/vocabulary.ts`.

**The action colour is the accent** (`bg-accent`, `text-accent-fg`): the
primary button, the chosen tab or option, links. One primary per screen. Inside
a course, and on its card, the accent is that course's colour (`Layout` and
`ProjectCard` set `--accent-rgb` on their own element). So a token that is the
accent has no variable of its own: `ring-focus` reads `--accent-rgb` where it
is drawn, and a variable declared on `:root` would have kept the app's colour.

Marks drawn on a photo are the one thing no theme changes: the photo is the
same in all of them. They take `--photo-mark` (the yellow line), `--photo-mark-dark`
(its rim and the label's chip) and `--photo-mark-text`, set once in `index.css`.
A cover on a picture card is the same: the part asked for is `--photo-mark` with a
"?" in the dark rim, the others are the pale `--cover` with a `--cover-edge` line.

The gate measures, in all 68 themes (2 modes x 17 tints x "More contrast"):
every text tier on each background it is drawn on, each status colour on
`canvas`, `surface` and `field`, and danger, warning and success on their own
soft fill, at least 4.5:1;
`border-strong` and `border-selected` on `surface` and `field`, at least 3:1.
Every other token (`border-control`, a field's edge; `bg-track`, `bg-mark`, the
disabled pair, the accent ones) is named with its reason in the gate's
`NOT_MEASURED` list, and a token in neither place fails the gate.

## Typography

| class | size | for |
|---|---|---|
| `text-title` | 24px bold | a page's title (one `h1`) |
| `text-heading` | 18px semibold | a section heading |
| `text-body` | 16px | what a phone reads: body text, a row's name |
| `text-help` | 14px | the line under a setting, a hint, a caption over a group |
| `text-caption` | 12px (14px with larger text) | metadata, a badge. Never a sentence |

On a phone, body text (a paragraph, a row's name) is at least 16px and a help
line is one step under it; nothing is under 12px (`text-2xs` and
`text-3xs` are counted as debt). All sizes are rem, so interface scale grows
the whole interface. Group captions are sentence case, never upper case
(`GROUP_CAPTION`; `style-lint.mjs --only caps`).

## Layout

Spacing has four named steps: `stack` 0.5rem (a label and its control, a
caption and its card), `row` 0.75rem (a row's top and bottom padding),
`gutter` 1rem (a card's side padding, the page edge on a phone), `section`
1.5rem (between sections). Layout follows the container's width, never the
screen's (`useElementWidth`). Sides are `start`/`end`
(`ms-`, `pe-`, `text-start`), never left/right (`rtl-gates.mjs`).

**A settings page** is a column of cards, and every card is built the same way:

- One topic per card, its caption above it on the page. What belongs together
  stays on one page, even when that page scrolls; a list or a tool that is read
  by itself opens from a row (`settings/SubPage.tsx`).
- A row is the name and one help line at the start, the control at the end. All
  cards share one text edge and one control edge.
- A choice of a few that need a sentence each is `ChoiceRows`: rows, never
  framed cards side by side.
- A form stays closed behind its button ("Change password") and opens in that
  row's place; its result is said there too. So at rest no field asks for a
  password, and no `primary` stands on the page for something done once a year.
- A row that leaves for another page ends in a chevron; a web page opens from a
  link with the outside arrow.

Places: Today `/`, Projects `/projects`, Atlas `/atlas`, Teacher `/teacher`,
Settings `/settings` (`src/App.tsx`).

## Elevation & Depth

Depth is the surface ladder, not shadows: canvas, then a `shadow-sm` card on
it, then a popover with `border-popover` and a shadow. In dark mode an inset
goes down toward the page, never toward its parent. No box in a box, no card in
a card: an item inside a card is parted from its neighbours by a hairline and
space, never by a frame or a tint of its own. The one exception is an `Explain`
the reader has opened: a thin outline, no fill, one level deep.

## Shapes

Controls are `rounded-lg`, cards and panels `rounded-xl`, chips and bars
`rounded-full`. Control heights: `sm` 32px, `md` 40px, `lg` 44px; a button or
field is at least 44px on a touch screen (`touch:min-h-11`). Smaller by design:
a `Chip` (one line of text in a strip), in-row `SegmentedControl` segments,
`Stepper` arrows (inside its 44px box), half-height colour swatches (36px) and
the welcome's arrow strip (a taller one hides more text; a swipe does the same).

## Components

| primitive | use it for | not for |
|---|---|---|
| `Button`, `IconButton`, `ButtonLink`, `IconLink` | every action: `primary` (once a screen), `neutral`, `subtle`, `quiet` (a dismissal), `danger` | a link inside text |
| `ListSection` + `ListRow` (`ui/List.tsx`) | a grouped list of rows that open a page (chevron) or show a value | a row holding a control |
| `ChoiceRows` (`ui/List.tsx`) | one of a few that each need a sentence: the radio, the name, what it means | short words that fit one line (`SegmentedControl`), a long list (`Select`) |
| `ListSection tiles` + `TILE` (`ui/List.tsx`) | items that ARE a picture (the Visuals samples), two across where the section has room; under that width the same items are rows with a small picture | items made of words |
| `SettingGroup apart` + `SettingRow icon` + `body` | items that are each a thing with its own text and presses (the versions kept by sync): a card each, the text at the card's full width | settings, which share one card |
| `AddRow` (`ui/List.tsx`) | the last row of a list the reader can add to; it names what it adds ("Add a search link") and the form opens in its place | a separate button under the list, or "Add one" |
| `SettingGroup` + `SettingRow` | a row with a control on the right (switch, select, stepper); one that does not fit goes under its name and fills the line, a switch stays at the end | a row that opens a page |
| `Switch`, `Radio`, `SegmentedControl`, `Select`, `Stepper`, `Slider` | on/off, one of a few, one of many, a number, a range | inventing a toggle from a button |
| `SwitchLine` | a switch right beside its name, on a card of a few choices (the welcome) | a list of settings (`SettingRow`) |
| `Select asButton` | a choice in a page's corner, a button as wide as what it shows (the welcome's language) | a form or a settings row |
| `Field`, `TextInput`, `TextArea`, `PasswordInput` | text entry; every key or password is `PasswordInput` | |
| `ActionLine` | buttons on a line of their own: they fill and share a narrow line, and keep their own width from 30rem, at the start or (`end`) the end. A button that stops short of its column fails `tools/axe-gates.mjs` | a dialog's foot (`DialogFooter`) |
| `ColorField` | every colour choice | |
| `Chip`, `ChipLink` | a small label or filter | a button's job |
| `MenuPopover` + `MenuItem`, `PanelPopover` | a menu of actions, a panel over the page | a dialog's job |
| `Dialog` parts, `BottomSheet` | a modal (actions pinned in `DialogFooter`), a phone sheet | non-modal help |
| `Explain`, `ExpandableSection` | text or settings that stay closed until asked | the only copy of an error |
| `HelpMark` | a (?) beside a term its label cannot explain | |
| `ProgressBar`, `ProgressTrack` | any bar that fills from the left | |
| `ReportItem` | the "this is wrong" flag on any taught or tested item | |
| `ScrollShade`, `Reveal`, `OwnLine`, `ReadingLine`, `ReadAloudButton`, `PlayOverlay` | as named in each file's header | |

Each file's header says why it looks the way it does.

## When the app speaks

Put one question to every status, count, badge and notice: **what would the
reader do differently for knowing this, now?** Nothing: leave it out. Something,
but only when it goes wrong: say it then, once. Only when they ask: one press away.

- **A mark on every row marks none.** A row says what sets it apart: the file
  that failed, the cards that are due. What is true of all of them is silent.
- **A control is its own answer.** A switch that moved has saved; only a save
  that was refused speaks, and the control goes back.
- **A success toast needs a reason**: the result is on another screen, a wait of
  minutes ended, a press asked a question (Test), or it carries Undo.
  `tools/quiet-status-gates.mjs` holds the list, a reason per file.
- **A failure is always said**, with what to do next. So is anything unsent,
  left out or changed on the way in. Quiet is never hidden.
- **Do it and offer Undo.** Ask first only when there is no way back, or when
  more goes than the press named.
- **Say it once, where the reader is looking.** A panel that shows the result
  needs no toast. A screen reader hears it through `announce`
  (`src/utils/a11y.ts`), and a label says what the eye reads from a colour.

## Do's and Don'ts

- Do write `text-muted`; don't write `text-slate-500 dark:text-slate-400`.
- Do pass `variant="danger"`; don't colour a button red by hand.
- Do put a new colour need into `designTokens.ts` with its reason, and add
  the pairs it is drawn on to `tools/design-system-gates.mjs` (or a
  `NOT_MEASURED` line saying why not): the gate fails a token that is neither,
  then measures its pairs in every theme.
- Do say a failure in three parts: what did not happen ("Your course isn't
  finished yet"), why in one plain sentence, and the one button that helps,
  with "Try again" beside a fix made elsewhere
  (`failureReason` and `failureFix` in `src/utils/failureCause.ts`). A failure
  is amber; red is for deleting, and for the small dot of a connection that
  does not answer. Paused, closed or offline is not a failure
  and raises no alarm.
- Don't put a status code, an address, a model's raw reply or `e.message` on a
  screen (`failureText`): they wait under a closed "Technical details".
- Don't use a status colour for decoration, or the accent for anything that is
  not the action, the choice or a link.
- Don't hide a theme decision in a component: if it needs `dark:`, it needs a
  token.
