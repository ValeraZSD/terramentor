/**
 * THE COLOUR TOKENS: what a colour is FOR, in light and in dark.
 *
 * One table, three readers:
 *   - `tailwind.config.js` writes each token as a CSS variable (light on `:root`,
 *     dark on `.dark`) and maps it to a class: `bg-surface`, `text-muted`,
 *     `border-line`, `text-danger`, `ring-focus`;
 *   - `tools/design-system-gates.mjs` measures every text token against the
 *     backgrounds it is drawn on, in every theme the app can be set to;
 *   - `DESIGN.md` says which token a new screen reaches for.
 *
 * A neutral token names a RUNG of the theme ramp (`src/utils/themeRamp.ts`), not
 * a colour, so tint, dark mode and "More contrast" reach it with no extra code:
 * the ramp's eleven variables are generated per theme and every token here is
 * `var(--c-slate-N)` underneath. A status token names a fixed Tailwind colour,
 * because red has to stay red whatever the page is tinted.
 *
 * A value is `rung` or `rung/alpha` (alpha in percent, as Tailwind writes it):
 * `'900/40'` is slate-900 at 40%, composited over whatever it sits on. Status
 * values are `colour-step` or `colour-step/alpha`. `accent` is the theme accent.
 * `@` before a rung reads it as it was before "More contrast" moved it
 * (`baseVarName` in themeRamp.ts): the dark FILLS that words sit on use it,
 * because More contrast lifts dark 600 and 700 toward the text for borders, and
 * a menu or a button painted there went pale under its own words.
 *
 * The pairs are the ones the app already drew most, measured over every `.tsx`
 * file before the tokens existed (text slate-500|400 was 417 sites, 600|300 175,
 * border 200|700 142, …), so moving a screen onto them changes nothing but its
 * class names.
 */

/** [light, dark] */
export type TokenPair = readonly [string, string];

export const BG_TOKENS = {
    /** The page behind the cards. */
    canvas: ['100', '900'],
    /** A card, a panel, a sheet: anything that sits on the canvas. */
    surface: ['white', '800'],
    /** A block inside a card: a quote, a resource row, a footer strip. Goes DOWN in dark. */
    inset: ['50', '900/40'],
    /** A header band on a card. */
    raised: ['50', '@700/30'],
    /** An editable field, the picked segment, an opened disclosure's body. */
    field: ['white', '900'],
    /** A menu or list box floating over the page. */
    popover: ['white', '@700'],
    /** A filled control at rest: the subtle button, a segmented track, a stepper's pressed arrow. */
    fill: ['100', '@700'],
    /** The same filled control under the pointer. */
    'fill-strong': ['200', '@600'],
    /** A filled control on the page rather than a card: one step further from
     *  the page's own colour (a segmented track, a side rail's hover). */
    'fill-page': ['200', '@700'],
    /** A row or a bordered button under the pointer. */
    hover: ['50', '@700/60'],
    /** The option under the pointer or the keyboard in a menu or list box. */
    highlight: ['100', '@600'],
    /** A control drawn in its edge colour: an off switch's track, a sheet's handle. */
    control: ['300', '600'],
    /** A mark on the accent fill: a switch's knob, a ticked radio's dot. */
    'on-accent': ['white', 'white'],
    /** The empty part of a progress bar or meter. */
    track: ['500/25', '400/20'],
    /** A neutral mark that carries no status: a bar's fill with no tone, a bullet. */
    mark: ['500', '400'],
    /** A disabled control. */
    disabled: ['200', '@700'],
    /** Behind a modal sheet. */
    scrim: ['black/50', 'black/50'],
} as const satisfies Record<string, TokenPair>;

export const TEXT_TOKENS = {
    /** Headings, names, values: the line the eye goes to first. */
    strong: ['900', 'white'],
    /** Body text and labels inside controls. */
    normal: ['700', '200'],
    /** A second line that still has to be read: a caption, an explanation. */
    secondary: ['600', '300'],
    /** Hints, counts, placeholders. The faintest colour words may take. */
    muted: ['500', '400'],
    /** Never words: a chevron, a decorative icon, a disabled option. */
    faint: ['400', '500'],
    /** On the accent fill (primary button, ticked switch). */
    'on-accent': ['white', 'white'],
    /** On a disabled fill. */
    disabled: ['600', '400'],
} as const satisfies Record<string, TokenPair>;

export const BORDER_TOKENS = {
    /** Between rows inside one card. */
    hairline: ['100', '700/60'],
    /** A card's or a section's edge, a footer rule. */
    line: ['200', '700'],
    /** A field's or a bordered button's edge. */
    control: ['300', '600'],
    /** The edge of something floating over the page: a menu, a list box, a sheet. */
    popover: ['300', '500'],
    /** An unticked radio's or check box's edge: 3:1 against its card. */
    strong: ['500', '400'],
    /** The outline round the picked swatch or tile. */
    selected: ['900', 'white'],
    /** A disabled control's edge. */
    disabled: ['200', '700'],
} as const satisfies Record<string, TokenPair>;

/** Fixed colours: every property (`text-danger`, `bg-danger-soft`, `border-danger-line`). */
export const STATUS_TOKENS = {
    /** Text and icons that say something went wrong or will be destroyed. */
    danger: ['red-700', 'red-300'],
    /** The fill of a red notice or chip, and of a Delete row in a menu under
     *  the pointer. Dark 950/30, not 900/20: red words on 900/20 in a menu are
     *  4.5:1 under the mint tint, on 950/30 5.4:1. */
    'danger-soft': ['red-50', 'red-950/30'],
    /** The edge of a red notice, chip or button. */
    'danger-line': ['red-300', 'red-800/80'],
    warning: ['amber-800', 'amber-400'],
    'warning-soft': ['amber-50', 'amber-900/20'],
    'warning-line': ['amber-200', 'amber-800/50'],
    /** 800, not 700: emerald-700 is 3.9:1 on the page under the lilac tints. */
    success: ['emerald-800', 'emerald-400'],
    'success-soft': ['emerald-50', 'emerald-900/20'],
    'success-line': ['emerald-200', 'emerald-800/50'],
    /** Dark 300, not 400: blue-400 is 4.4:1 on a card under the mint tint. */
    info: ['blue-700', 'blue-300'],
    /** Behind words something points at: the passage a source was cited for. */
    marked: ['yellow-200', 'yellow-800/60'],
    /** The keyboard focus ring: always the accent, the one in force where the
     *  ring is drawn (a course's, a project card's), so it has no variable of
     *  its own (`followsAccent`). */
    focus: ['accent', 'accent'],
} as const satisfies Record<string, TokenPair>;

export type BgToken = keyof typeof BG_TOKENS;
export type TextToken = keyof typeof TEXT_TOKENS;
export type BorderToken = keyof typeof BORDER_TOKENS;
export type StatusToken = keyof typeof STATUS_TOKENS;

/** The groups, each with the prefix of its CSS variables (`--color-bg-surface`). */
export const TOKEN_GROUPS = [
    { group: 'bg', tokens: BG_TOKENS as Record<string, TokenPair> },
    { group: 'text', tokens: TEXT_TOKENS as Record<string, TokenPair> },
    { group: 'border', tokens: BORDER_TOKENS as Record<string, TokenPair> },
    { group: 'status', tokens: STATUS_TOKENS as Record<string, TokenPair> },
] as const;

/**
 * A token that IS the accent is drawn straight from `--accent-rgb`, with no
 * `--color-…` variable between. A variable declared on `:root` takes its value
 * there, from the app's accent, and keeps it all the way down: a course, a
 * project card and a menu each set their own `--accent-rgb` on their own
 * element, and a ring drawn inside them would have stayed the app's colour.
 */
export const followsAccent = (pair: TokenPair) => pair.every(v => v === 'accent');

/** `--color-bg-surface`; a status token has no group in its name (`--color-danger`). */
export const tokenVar = (group: string, name: string) =>
    group === 'status' ? `--color-${name}` : `--color-${group}-${name}`;

const RUNG = /^(white|black|50|100|200|300|400|500|600|700|800|900)$/;

/**
 * One value as the CSS a variable holds: an RGB triplet, and its alpha (1 when
 * the value has none). `palette` is Tailwind's colour table, passed in so this
 * module stays free of build-time imports and can ship to the client.
 */
export function resolveValue(value: string, palette: Record<string, Record<string, string> | string>): { rgb: string; alpha: number } {
    const [ref, pct] = value.split('/');
    const alpha = pct === undefined ? 1 : Number(pct) / 100;
    if (ref === 'accent') return { rgb: 'var(--accent-rgb)', alpha };
    if (ref === 'black') return { rgb: '0 0 0', alpha };
    const rungVar = (r: string) => (r === 'white' ? '--c-white' : `--c-slate-${r}`);
    if (RUNG.test(ref)) return { rgb: `var(${rungVar(ref)})`, alpha };
    // The base rung falls back to the drawn one: before the store has written
    // the base variables (an older theme cache at boot) both are the same
    // unless More contrast is on.
    if (ref.startsWith('@') && RUNG.test(ref.slice(1))) {
        const v = rungVar(ref.slice(1));
        return { rgb: `var(${v.replace('--c-', '--c-base-')}, var(${v}))`, alpha };
    }
    const m = /^([a-z]+)-(\d{2,3})$/.exec(ref);
    const hex = m && typeof palette[m[1]] === 'object' ? (palette[m[1]] as Record<string, string>)[m[2]] : undefined;
    if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`designTokens: no colour "${value}"`);
    const n = parseInt(hex.slice(1), 16);
    return { rgb: `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`, alpha };
}

/**
 * The two declaration blocks, as `{ '--color-bg-surface': 'var(--c-white)', … }`.
 * A token with an alpha gets a second variable, `…-a`, which the Tailwind colour
 * multiplies into its own opacity, so `bg-inset/50` is half of the inset.
 */
export function tokenDeclarations(palette: Record<string, Record<string, string> | string>) {
    const light: Record<string, string> = {};
    const dark: Record<string, string> = {};
    for (const { group, tokens } of TOKEN_GROUPS) {
        for (const [name, [l, d]] of Object.entries(tokens)) {
            if (followsAccent([l, d])) continue;
            const v = tokenVar(group, name);
            const lv = resolveValue(l, palette);
            const dv = resolveValue(d, palette);
            light[v] = lv.rgb;
            dark[v] = dv.rgb;
            // Both sides get the alpha when either has one, so the dark value
            // can never leak into light through a nested `.dark` and back.
            if (lv.alpha !== 1 || dv.alpha !== 1) {
                light[`${v}-a`] = String(lv.alpha);
                dark[`${v}-a`] = String(dv.alpha);
            }
        }
    }
    return { light, dark };
}

/** The Tailwind colour for one token: every opacity modifier still works. */
export const tokenColor = (group: string, name: string) => {
    const pair = TOKEN_GROUPS.find(g => g.group === group)?.tokens[name];
    if (pair && followsAccent(pair)) return 'rgb(var(--accent-rgb) / <alpha-value>)';
    const v = tokenVar(group, name);
    return `rgb(var(${v}) / calc(var(${v}-a, 1) * <alpha-value>))`;
};

/** `{ surface: 'rgb(var(--color-bg-surface) / …)', … }` for one group. */
export const tokenColors = (group: 'bg' | 'text' | 'border' | 'status') => {
    const tokens = TOKEN_GROUPS.find(g => g.group === group)!.tokens;
    return Object.fromEntries(Object.keys(tokens).map(name => [name, tokenColor(group, name)]));
};
