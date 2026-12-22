import plugin from 'tailwindcss/plugin';
import palette from 'tailwindcss/colors.js';
import { tokenColors, tokenDeclarations } from './src/utils/designTokens.ts';

// The colour tokens (src/utils/designTokens.ts, DESIGN.md). Each group is a
// class family of its own: `bg-surface`, `text-muted`, `border-line`. A status
// colour (`danger`, `warning-soft`, `focus`) is a colour of every property.
const bg = tokenColors('bg');
const text = tokenColors('text');
const border = tokenColors('border');
const status = tokenColors('status');

/** @type {import('tailwindcss').Config} */
export default {
    content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
    // A base rule on a class is kept only when that class is a candidate in the
    // content; the token blocks below are on `.dark` and `.page-canvas`, so name
    // them here rather than trust that some file still spells them out.
    safelist: ['dark', 'page-canvas'],
    darkMode: 'class',
    theme: {
        extend: {
            backgroundColor: bg,
            gradientColorStops: bg,
            ringOffsetColor: bg,
            textColor: text,
            borderColor: border,
            ringColor: border,
            outlineColor: border,
            spacing: {
                // Named steps for the four gaps every screen repeats.
                stack: '0.5rem',    // between a label and its control, a heading and its card
                row: '0.75rem',     // a row's top and bottom padding
                gutter: '1rem',     // a card's side padding, the page edge on a phone
                section: '1.5rem',  // between two sections
            },
            colors: {
                ...status,
                // Theme accent — resolves to the current project's colour inside a
                // workspace, and to a neutral blue-cyan everywhere else. Driven by the
                // `--accent-rgb` CSS variable (space-separated RGB triplet) so every
                // Tailwind opacity modifier (bg-accent/10, ring-accent/60, …) works.
                accent: 'rgb(var(--accent-rgb) / <alpha-value>)',
                // Accent for *text* — same as `accent` on light surfaces, lightened in
                // dark mode (see index.css / Layout) so accent text always clears AA.
                'accent-fg': 'rgb(var(--accent-fg-rgb) / <alpha-value>)',
                // Surface palette is variable-driven so a theme can retint the app
                // without touching the ~1200 hardcoded `slate`/`white` sites. A theme
                // is a MODE and a TINT (`src/utils/themeRamp.ts`), and the twelve
                // variables are GENERATED from that pair and written as an inline style
                // on `<html>` — there are no per-theme stylesheet overrides, which
                // `theme-ramp-gates.mjs` asserts. `index.css`'s `:root` holds the
                // untinted ramp as the pre-script fallback and nothing else.
                // Triplets (space-separated RGB) keep every opacity modifier working.
                white: 'rgb(var(--c-white) / <alpha-value>)',
                slate: {
                    50: 'rgb(var(--c-slate-50) / <alpha-value>)',
                    100: 'rgb(var(--c-slate-100) / <alpha-value>)',
                    200: 'rgb(var(--c-slate-200) / <alpha-value>)',
                    300: 'rgb(var(--c-slate-300) / <alpha-value>)',
                    400: 'rgb(var(--c-slate-400) / <alpha-value>)',
                    500: 'rgb(var(--c-slate-500) / <alpha-value>)',
                    600: 'rgb(var(--c-slate-600) / <alpha-value>)',
                    700: 'rgb(var(--c-slate-700) / <alpha-value>)',
                    800: 'rgb(var(--c-slate-800) / <alpha-value>)',
                    900: 'rgb(var(--c-slate-900) / <alpha-value>)',
                },
            },
            // The small print under Tailwind's `xs` (12px): badges, keycaps,
            // eyebrows, captions. In REM so `ui_scale` reaches it — written as
            // `text-[11px]` / `text-[10px]` it stayed 11px at 160% beside 22px
            // body text. A bare size with no line-height,
            // exactly what the arbitrary class set, so 100% renders unchanged.
            // `typography-gates.mjs` refuses a px font size in a class name.
            //
            // The three sizes under body text read a variable first: Settings →
            // Accessibility → "Larger text and buttons" raises all three to the
            // body size in one place (index.css, `html[data-larger-ui]`), every
            // `sm:`/`touch:` variant of them included. Unset, each is its old
            // size, so the default app renders unchanged.
            fontSize: {
                xs: ['var(--text-xs, 0.75rem)', { lineHeight: 'var(--text-xs-leading, 1rem)' }], // 12px at 100%
                // Named type roles (DESIGN.md). `title` heads a page, `heading` a
                // section, `body` is what a phone reads (16px), `help` the line
                // under a setting (one step under body, never `text-xs`),
                // `caption` the smallest words the app has (12px, raised by
                // "Larger text and buttons" like `xs`).
                title: ['1.5rem', { lineHeight: '2rem', fontWeight: '700' }],
                heading: ['1.125rem', { lineHeight: '1.75rem', fontWeight: '600' }],
                body: ['1rem', { lineHeight: '1.5rem' }],
                help: ['0.875rem', { lineHeight: '1.25rem' }],
                caption: ['var(--text-xs, 0.75rem)', { lineHeight: 'var(--text-xs-leading, 1rem)' }],
                '2xs': 'var(--text-2xs, 0.6875rem)', // 11px at 100%
                '3xs': 'var(--text-3xs, 0.625rem)',  // 10px at 100%
            },
            animation: {
                'glow-pulse': 'glow-pulse 2s ease-in-out infinite',
            },
            keyframes: {
                'glow-pulse': {
                    '0%, 100%': { boxShadow: '0 0 8px rgba(16, 185, 129, 0.4), 0 0 20px rgba(16, 185, 129, 0.2)' },
                    '50%': { boxShadow: '0 0 16px rgba(16, 185, 129, 0.6), 0 0 40px rgba(16, 185, 129, 0.4)' },
                },
            },
        },
    },
    plugins: [
        // The tokens' variables. Declared again on `.page-canvas` because a
        // variable that names another resolves where it is declared: the canvas
        // retints `--c-slate-500` under a page pattern (index.css), and a token
        // resolved on `:root` alone would never see it.
        plugin(({ addBase }) => {
            const { light, dark } = tokenDeclarations(palette);
            addBase({ ':root, .page-canvas': light, '.dark, .dark .page-canvas': dark });
        }),
        // Input-capability variants. A width breakpoint is NOT a proxy for
        // "has a mouse": a phone rotated to landscape clears `sm:`, so any
        // affordance hidden until `:hover` became unreachable there. Gate those
        // on the pointer itself instead.
        //   can-hover:  a precise, hovering pointer (mouse/trackpad)
        //   touch:      no hover at all (finger/pen) — show controls outright
        plugin(({ addVariant }) => {
            addVariant('can-hover', '@media (hover: hover) and (pointer: fine)');
            addVariant('touch', '@media (hover: none)');
            // Motion follows Settings → Accessibility, not the media query
            // alone: `data-motion` on <html> is the reader's choice already
            // combined with the system's (src/utils/accessibility.ts), so a
            // reader who turned motion off in the app gets none even when the
            // system allows it, and the other way round. New names, because
            // Tailwind's own `motion-safe`/`motion-reduce` cannot be redefined
            // (its media-query versions win); tools/accessibility-settings-gates.mjs keeps
            // those two out of src/.
            addVariant('motion-on', 'html:not([data-motion="reduce"]) &');
            addVariant('motion-off', 'html[data-motion="reduce"] &');
            // Settings → Accessibility → larger text and buttons: every control
            // is 44px tall whatever the pointer (src/index.css), so spacing that
            // `touch:` adjusts for a 44px button needs the same step here.
            addVariant('larger-ui', 'html[data-larger-ui] &');
        }),
        // Safe-area insets: the status bar, the island, the home indicator and,
        // held sideways, the rounded corners of a phone. `index.html` asks for
        // the whole screen (`viewport-fit=cover`, a translucent status bar), so
        // a surface that touches an edge draws under them unless it pads.
        //   safe-p{,x,y,t,r,b,l}-N   padding of at least N, more where a
        //                            screen edge is covered: max(N, inset)
        //   safe-p{s,e}-N            the same at the line's start or end
        //                            (the right-hand side in right to left)
        //   safe-{top,bottom}-N      an offset N clear of the covered strip:
        //                            N + inset (a floating chip, a toast)
        // The insets are `--safe-*` in `index.css` (env(), 0px on a plain
        // screen), so off a phone every one of these is exactly its base.
        // `safe-area-gates.mjs` fails a fixed surface on an edge without one.
        plugin(({ matchUtilities, theme }) => {
            // Widest first, so `safe-p-4 safe-pb-0` lets the one side win, the
            // way `p-4 pb-0` does.
            const side = { '': ['top', 'right', 'bottom', 'left'], x: ['left', 'right'], y: ['top', 'bottom'], t: ['top'], r: ['right'], b: ['bottom'], l: ['left'], s: ['start'], e: ['end'] };
            const cap = s => ({ start: 'InlineStart', end: 'InlineEnd' })[s] ?? s[0].toUpperCase() + s.slice(1);
            const values = theme('spacing');
            for (const [key, edges] of Object.entries(side)) {
                matchUtilities({
                    [`safe-p${key}`]: v => Object.fromEntries(edges.map(e => [`padding${cap(e)}`, `max(${v}, var(--safe-${e}))`])),
                }, { values });
            }
            for (const e of ['top', 'bottom']) {
                matchUtilities({ [`safe-${e}`]: v => ({ [e]: `calc(${v} + var(--safe-${e}))` }) }, { values });
            }
        }),
    ],
};