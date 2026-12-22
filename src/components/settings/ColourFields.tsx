import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { parseSettingsHash, settingTargetId } from '../../utils/settingTarget';
import { DEFAULT_THEME_TINT, useStore } from '../../store';
import ColorField, { ACCENT_COLORS, THEME_TINTS } from '../ui/ColorField';
import SegmentedControl from '../ui/SegmentedControl';
import { tintSwatch } from '../../utils/themeRamp';
import { AppIconColour, AppIconShape, IconPreview } from './AppIconPanel';

type Target = 'page' | 'accent' | 'icon';

/** A colour's chip inside a segment. Its inset edge is darker than a palette
 *  chip's (`SWATCH_EDGE`, 12%): at 16px that edge vanished, and a white page
 *  on the switch's grey track read as nothing at all. A SQUARE, like the chips
 *  below it: a round white one beside a word read as an unticked radio button.
 *  16px, the size the icon's own preview is drawn at.
 *
 *  `page` draws it as a tiny window, a darker strip along its top: the page's
 *  usual colour is white, and a plain white square beside a word is a
 *  checkbox, which no amount of edge contrast changed. */
function Dot({ hex, page = false }: { hex: string; page?: boolean }) {
    return (
        <span
            aria-hidden="true"
            className="relative w-4 h-4 rounded overflow-hidden shrink-0 ring-1 ring-inset ring-strong"
            style={{ background: hex }}
        >
            {page && <span className="absolute inset-x-0 top-0 h-1 bg-mark" />}
        </span>
    );
}

/**
 * Settings → General → Colours and background: the page, the accent and the app
 * icon's tile, chosen in ONE palette.
 *
 * They were three palettes, two open and one inside a disclosure, which spent
 * about 330px of the card on 48 chips and still hid the third. The three are
 * already one family — the same sixteen names in the same slots, each at its
 * own rung (`palette-order-gates.mjs`) — so one palette with a switch above it
 * offers exactly what the three did. The switch carries each target's current
 * colour, so all three values stay visible while only one is being changed.
 *
 * The switch starts on the page every time the screen opens; which target was
 * last edited is not worth a stored setting. It spans the row and its segments
 * share it equally, so it never breaks into loose pills: "Icon", not "App
 * icon", because the longest translation of the latter ("Icono de la
 * aplicación") pushed the third segment onto a line of its own on a phone.
 *
 * Each target's one line sits under the switch, in the same place for all of
 * them, so it is read before a colour is pressed rather than beside the value
 * field after.
 *
 * The segments say "Background" and "Accent"; their FULL names name the palette for
 * a screen reader (the group round it) and are each segment's tooltip, since
 * the palette itself is called only "Colour" whichever target it serves.
 */
export function ColourChooser() {
    const { t: tr } = useTranslation();
    const [target, setTarget] = useState<Target>('page');
    // A link to the app icon (`#general/app-icon`, from search) opens its tab,
    // so the row it names is drawn for Settings to scroll to.
    const { hash } = useLocation();
    useEffect(() => {
        if (parseSettingsHash(hash).target === 'app-icon') setTarget('icon');
    }, [hash]);
    const theme = useStore(s => s.theme);
    const themeTint = useStore(s => s.themeTint);
    const accentColor = useStore(s => s.accentColor);
    const appIcon = useStore(s => s.appIcon);
    // One SHORT line per target, so the palette starts at the same height under
    // all three: a longer icon line ran to three lines at 390px and dropped its
    // palette 40px below the others.
    const line = target === 'page' ? tr("The last one has no tint.")
        : target === 'accent' ? tr("Courses keep their own colour.")
        : tr("On a PC the program file keeps its own icon.");
    const name: Record<Target, string> = {
        page: tr("Background colour"),
        accent: tr("Accent colour"),
        icon: tr("App icon"),
    };
    return (
        <div className="w-full">
            <SegmentedControl
                label={tr("Colours")}
                value={target}
                onChange={setTarget}
                block
                options={[
                    { value: 'page', title: name.page, label: <span className="inline-flex items-center gap-2"><Dot page hex={tintSwatch(theme, themeTint)} /><span className="whitespace-nowrap">{tr("Background")}</span></span> },
                    { value: 'accent', title: name.accent, label: <span className="inline-flex items-center gap-2"><Dot hex={accentColor} /><span className="whitespace-nowrap">{tr("Accent")}</span></span> },
                    { value: 'icon', title: name.icon, label: <span className="inline-flex items-center gap-2"><span className="inline-flex rounded ring-1 ring-strong"><IconPreview icon={appIcon} size={16} variant="tile" /></span><span className="whitespace-nowrap">{tr("Icon")}</span></span> },
                ]}
            />
            <p className="text-sm text-muted mt-2">{line}</p>
            {/* Padding held out by negative margins: the flash ring of a link
                to the app icon is drawn in it, clear of the swatches. */}
            <div id={target === 'icon' ? settingTargetId('app-icon') : undefined} className="mt-2 -mx-2 -mb-2 p-2" role="group" aria-label={name[target]}>
                {target === 'page' && <ThemeTintField />}
                {target === 'accent' && <AccentField />}
                {target === 'icon' && <><AppIconColour /><AppIconShape /></>}
            </div>
        </div>
    );
}

/**
 * The tint palette alone; the switch above it supplies its name and its line.
 *
 * THE CHIPS ARE DRESSED FOR THE MODE YOU ARE IN. The sixteen tints are stored
 * as pastels because a pastel is the LIGHT register — they are generated at one
 * lightness for exactly that reason (`THEME_TINTS`) — so in light mode the chip
 * is the value itself. In dark mode a
 * row of pastels would offer sixteen colours the app will never show you: the
 * same rose is a deep maroon.
 *
 * So a dark chip is that tint's own `700` — the rung the app paints its panels
 * and borders at, which is a surface a dark page really does carry. NOT the
 * page itself, and the reason is measured: the sixteen page colours in dark
 * mode sit 5 RGB units apart at their closest (Rose against Red), so a palette of pages is sixteen near-identical squares —
 * the one thing a picker may not be. What the PAGE looks like is the question
 * the two mode cards directly above answer, in full, for the tint chosen.
 */
export function ThemeTintField() {
    const { t: tr } = useTranslation();
    const theme = useStore(s => s.theme);
    const themeTint = useStore(s => s.themeTint);
    const setThemeTint = useStore(s => s.setThemeTint);
    // `tintSwatch` (themeRamp.ts) — and the hue-less pair, Ink and Paper, are
    // painted at the LIGHT panel rung in light mode: their stored value is the
    // depth end, and a true-black chip for a page that comes out light grey
    // would be wrong.
    const pageOf = useCallback((hex: string) => tintSwatch(theme, hex), [theme]);
    return (
        <ColorField
            value={themeTint}
            onChange={setThemeTint}
            colors={THEME_TINTS}
            swatch={pageOf}
            none={DEFAULT_THEME_TINT}
        />
    );
}

/** The accent palette alone; its name and its line come from the switch above it. */
export function AccentField() {
    const accentColor = useStore(s => s.accentColor);
    const setAccentColor = useStore(s => s.setAccentColor);
    return <ColorField value={accentColor} onChange={setAccentColor} colors={ACCENT_COLORS} />;
}
