import { useMemo, useRef, useState } from 'react';
import { Check, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../../store';
import {
    PAGE_PATTERN_IDS, PAGE_PATTERNS, DEFAULT_PATTERN_STRENGTH, MIN_PATTERN_STRENGTH,
    MAX_PATTERN_STRENGTH, PATTERN_STRENGTH_STEP, pagePatternImage, patternInk,
    MIN_PATTERN_SIZE, MAX_PATTERN_SIZE, PATTERN_SIZE_STEP, DEFAULT_PATTERN_SIZE,
    MIN_PATTERN_SPACING, MAX_PATTERN_SPACING, PATTERN_SPACING_STEP, DEFAULT_PATTERN_SPACING,
    type PatternColour, type PatternColourMode,
} from '../../utils/pagePattern';
import { SegmentedControl } from '../ui/SegmentedControl';
import ColorField, { PROJECT_COLORS } from '../ui/ColorField';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useRootFontSize } from '../../hooks/useRootFontSize';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import Slider from '../ui/Slider';
import { IconButton } from '../ui/Button';
import { useRovingGrid } from '../ui/useRovingGrid';
import { SettingNote } from '../ui/SettingRow';
import { resolveContrast } from '../../utils/accessibility';
import { cx, FOCUS_RING } from '../ui/vocabulary';
import { k } from '../../i18n';

/** A card's narrowest width and the gap between cards, in rem. */
const CARD_MIN_REM = 6.5;
const GAP_REM = 0.75;

/** The cards draw their pattern at full strength, whatever the page uses: a
 *  card drawn at 10 would be a blank square, and the choice here is WHICH
 *  drawing. How strong it is shows on the page behind this card, live. */
const PREVIEW_STRENGTH = MAX_PATTERN_STRENGTH;

/** The cards draw the tile at three fifths of its page size (12rem of 20). */
const PREVIEW_SCALE = 0.6;

/** The container width, in rem, under which each control line puts its label above it. */
const STACK_REM = 28;

const LABEL = 'shrink-0 text-sm text-slate-700 dark:text-slate-200';

/**
 * Settings → General → Appearance → Background: which drawing fills the page
 * around a screen's content, how strongly, how large, how far apart, and in
 * what colour.
 *
 * One card per pattern, in the theme cards' shape: the card is a piece of the
 * page as it would look, in the current mode, tint and colour, so a green page
 * shows green leaves before anything is pressed. "No pattern" is a card too,
 * the page with nothing on it, since that is what most people keep.
 *
 * Strength, size and spacing are three sliders in one shape (name, track, the
 * number, a way back to the default), so their tracks start and end at one x
 * and a drag shows on the page behind the screen as it happens: the thumb and
 * the drawing glide with the hand, then settle on the 5% stop that is saved. The colour
 * follows the page by default; one colour or a four-corner gradient is a
 * switch away, and each keeps its colours when you switch back. All of it
 * appears with a pattern and goes with No pattern, the way a messenger shows
 * its wallpaper intensity only for a patterned wallpaper. The cards keep the
 * default size and spacing, as they keep full strength: they show which
 * drawing, and the page behind shows the rest live.
 */
export function PageBackground() {
    const { t: tr } = useTranslation();
    const theme = useStore(s => s.theme);
    const tint = useStore(s => s.themeTint);
    const chosen = useStore(s => s.pagePattern);
    const strength = useStore(s => s.patternStrength);
    const setPagePattern = useStore(s => s.setPagePattern);
    const setPatternStrength = useStore(s => s.setPatternStrength);
    const size = useStore(s => s.patternSize);
    const setPatternSize = useStore(s => s.setPatternSize);
    const spacing = useStore(s => s.patternSpacing);
    const setPatternSpacing = useStore(s => s.setPatternSpacing);
    const colour = useStore(s => s.patternColour);
    const setPatternColour = useStore(s => s.setPatternColour);
    // Higher contrast draws no pattern (store.ts), so the choice is kept but
    // the strength has nothing to act on: say why instead. A contrast that
    // follows the system re-renders this when the system changes its answer.
    const contrastPref = useStore(s => s.a11y.contrast);
    const systemMore = useMediaQuery('(prefers-contrast: more)');
    const contrastMore = contrastPref === 'system' ? systemMore : resolveContrast(contrastPref) === 'more';
    const rootPx = useRootFontSize();

    const images = useMemo(
        () => new Map(PAGE_PATTERN_IDS.map(id => [id, pagePatternImage(id, theme, tint, PREVIEW_STRENGTH, undefined, undefined, colour, rootPx * PREVIEW_SCALE)])),
        [theme, tint, colour, rootPx],
    );
    const cardSize = colour.mode === 'gradient' ? '100% 100%' : `${20 * PREVIEW_SCALE}rem ${20 * PREVIEW_SCALE}rem`;

    // One choice of ten is a radio group, one stop on the tab path, moved
    // through with the arrows like the colour swatches above it. Up and Down
    // move a row, so the hook needs the row length the grid actually drew:
    // the same arithmetic as `auto-fill` on the grid's own width.
    const gridRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(gridRef);
    const columns = width > 0
        ? Math.max(1, Math.floor((width + GAP_REM * rootPx) / ((CARD_MIN_REM + GAP_REM) * rootPx)))
        : 1;
    // Under this width a label and its control no longer fit one line in
    // German or Russian, so each label goes above its control.
    const stacked = width > 0 && width < STACK_REM * rootPx;
    const { itemProps } = useRovingGrid({
        count: PAGE_PATTERN_IDS.length,
        index: PAGE_PATTERN_IDS.indexOf(chosen),
        columns,
        onSelect: i => void setPagePattern(PAGE_PATTERN_IDS[i]),
    });

    return (
        <div className="space-y-3">
            {/* Cards keep a width a name fits in, and as many sit on a line as
                the card holding them has room for (its width, not the window's). */}
            <div
                ref={gridRef}
                role="radiogroup"
                aria-label={tr("Background")}
                className="grid"
                style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${CARD_MIN_REM}rem, 1fr))`, gap: `${GAP_REM}rem` }}
            >
                {PAGE_PATTERN_IDS.map((id, i) => {
                    const selected = chosen === id;
                    const image = images.get(id);
                    return (
                        <button
                            key={id}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            onClick={() => void setPagePattern(id)}
                            {...itemProps(i)}
                            className={cx(
                                'relative flex min-h-[5.5rem] items-end p-1.5 text-start rounded-xl border-2 overflow-hidden transition bg-slate-100 dark:bg-slate-900',
                                FOCUS_RING,
                                selected
                                    ? 'border-accent-fg ring-2 ring-accent-fg/30'
                                    : 'border-slate-200 dark:border-slate-700 can-hover:hover:border-slate-300 dark:can-hover:hover:border-slate-600',
                            )}
                            // The drawing fills the card to its edges, at three fifths
                            // of its page size, so a card this small still holds
                            // several shapes. A gradient spans the whole card.
                            style={image ? { backgroundImage: image, backgroundSize: cardSize, backgroundPosition: 'center', backgroundRepeat: colour.mode === 'gradient' ? 'no-repeat' : 'repeat' } : undefined}
                        >
                            {/* The name and the tick sit on solid labels, so they
                                read on any drawing at any strength. The tick takes
                                the top corner, so choosing a card never squeezes
                                its name onto two lines. */}
                            <span className="min-w-0 rounded-md bg-white dark:bg-slate-800 px-1.5 py-0.5 text-sm font-semibold leading-snug break-words hyphens-auto text-slate-900 dark:text-slate-50 shadow-sm">
                                {id === 'none' ? tr("No pattern") : tr(PAGE_PATTERNS[id].label)}
                            </span>
                            {selected && (
                                <span aria-hidden="true" className="absolute top-1.5 end-1.5 rounded-md bg-white dark:bg-slate-800 p-1 shadow-sm">
                                    <Check className="w-3.5 h-3.5 text-accent-fg" />
                                </span>
                            )}
                        </button>
                    );
                })}
            </div>
            {chosen !== 'none' && contrastMore && (
                <SettingNote className="px-0.5">{tr("Off while Contrast is Higher (Settings → Accessibility).")}</SettingNote>
            )}
            {chosen !== 'none' && !contrastMore && (
                // One label column for the lines, so their controls start at one
                // edge; on a narrow container each label sits above its control
                // instead, which then has the whole width.
                <div className={stacked ? 'space-y-3 px-0.5' : 'grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-3 px-0.5'}>
                    <SliderLine
                        stacked={stacked}
                        name={tr("Strength")}
                        label={tr("Pattern strength")}
                        min={MIN_PATTERN_STRENGTH} max={MAX_PATTERN_STRENGTH} step={PATTERN_STRENGTH_STEP}
                        value={strength} fallback={DEFAULT_PATTERN_STRENGTH}
                        onChange={v => void setPatternStrength(v)}
                        resetLabel={tr("Reset pattern strength to {{value}}%", { value: DEFAULT_PATTERN_STRENGTH })}
                    />
                    <SliderLine
                        stacked={stacked}
                        name={tr("Size")}
                        label={tr("Pattern size")}
                        min={MIN_PATTERN_SIZE} max={MAX_PATTERN_SIZE} step={PATTERN_SIZE_STEP}
                        value={size} fallback={DEFAULT_PATTERN_SIZE}
                        onChange={v => void setPatternSize(v)}
                        resetLabel={tr("Reset pattern size to {{value}}%", { value: DEFAULT_PATTERN_SIZE })}
                    />
                    <SliderLine
                        stacked={stacked}
                        name={tr("Spacing")}
                        label={tr("Pattern spacing")}
                        min={MIN_PATTERN_SPACING} max={MAX_PATTERN_SPACING} step={PATTERN_SPACING_STEP}
                        value={spacing} fallback={DEFAULT_PATTERN_SPACING}
                        onChange={v => void setPatternSpacing(v)}
                        resetLabel={tr("Reset pattern spacing to {{value}}%", { value: DEFAULT_PATTERN_SPACING })}
                    />
                    <div className={stacked ? 'space-y-1' : 'contents'}>
                        <span aria-hidden="true" className={LABEL}>{tr("Colour")}</span>
                        <SegmentedControl<PatternColourMode>
                            label={tr("Pattern colour")}
                            value={colour.mode}
                            onChange={mode => void setPatternColour({ ...colour, mode })}
                            options={[
                                { value: 'page', title: tr("A deeper shade of the page colour"), label: <Chip label={tr("Page")} paint={patternInk(theme, tint, strength).ink} /> },
                                { value: 'solid', label: <Chip label={tr("One colour")} paint={colour.solid} /> },
                                { value: 'gradient', label: <Chip label={tr("Gradient")} paint={cornerLayers(colour.corners)} /> },
                            ]}
                            // The width of the slider rows above it, like the
                            // Page / Accent / Icon switch over the colours.
                            block
                        />
                    </div>
                    {colour.mode === 'solid' && (
                        <div className={stacked ? '' : 'col-span-2'} role="group" aria-label={tr("Pattern colour")}>
                            <ColorField
                                value={colour.solid}
                                onChange={hex => void setPatternColour({ ...colour, solid: hex })}
                                colors={PROJECT_COLORS}
                            />
                        </div>
                    )}
                    {colour.mode === 'gradient' && (
                        <div className={stacked ? '' : 'col-span-2'}>
                            <GradientCorners colour={colour} onChange={next => void setPatternColour(next)} />
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

/** One slider line: its name, the track, the number and a way back to the
 *  default, the same for all three so their tracks share both ends. */
function SliderLine({ stacked, name, label, min, max, step, value, fallback, onChange, resetLabel }: {
    stacked: boolean; name: string; label: string; min: number; max: number; step: number;
    value: number; fallback: number; onChange: (v: number) => void; resetLabel: string;
}) {
    return (
        <div className={stacked ? 'space-y-1' : 'contents'}>
            <span aria-hidden="true" className={LABEL}>{name}</span>
            <div className="flex items-center gap-3 min-w-0">
                <Slider
                    min={min} max={max} step={step} value={value}
                    // The thumb and the page behind slide with the hand; the
                    // number and what is saved stay on the 5% stops.
                    glide
                    onChange={onChange}
                    label={label}
                    valueText={`${value}%`}
                    className="flex-1 min-w-[6rem]"
                />
                <span aria-hidden="true" className="shrink-0 w-[3.25rem] text-end text-sm tabular-nums text-slate-700 dark:text-slate-200">{`${value}%`}</span>
                <IconButton
                    variant="neutral"
                    onClick={() => onChange(fallback)}
                    disabled={value === fallback}
                    label={resetLabel}
                    icon={<RotateCcw className="w-4 h-4" aria-hidden="true" />}
                />
            </div>
        </div>
    );
}

/** A segment's word with a small square of what it paints: one colour, or
 *  the four-corner blend drawn the way the page draws it. */
function Chip({ label, paint }: { label: string; paint: string | CornerLayers }) {
    return (
        <span className="inline-flex items-center gap-2">
            <span
                aria-hidden="true"
                className="relative w-4 h-4 rounded shrink-0 overflow-hidden shadow-[inset_0_0_0_1px_rgb(0_0_0/0.35)] dark:shadow-[inset_0_0_0_1px_rgb(255_255_255/0.4)]"
                style={{ background: typeof paint === 'string' ? paint : paint.bottom }}
            >
                {typeof paint !== 'string' && <TopLayer paint={paint.top} />}
            </span>
            {/* One line: a label that does not fit makes the switch stand its
                segments apart (SegmentedControl), never breaks inside one. */}
            <span className="whitespace-nowrap">{label}</span>
        </span>
    );
}

interface CornerLayers { top: string; bottom: string }

/** The four-corner blend as CSS: the bottom edge's colours, under the top
 *  edge's fading out downwards (the same blend the page draws in SVG). Left
 *  and right are the page's own, in every writing direction. */
function cornerLayers(corners: PatternColour['corners']): CornerLayers {
    const [tl, tr, br, bl] = corners;
    return {
        top: `linear-gradient(to right, ${tl}, ${tr})`,
        bottom: `linear-gradient(to right, ${bl}, ${br})`,
    };
}

/** The top edge's colours, fading out downwards over the bottom edge's. */
function TopLayer({ paint }: { paint: string }) {
    const fade = 'linear-gradient(to bottom, #000, transparent)';
    return <span aria-hidden="true" className="absolute inset-0" style={{ background: paint, maskImage: fade, WebkitMaskImage: fade }} />;
}

/** The corner buttons in reading order, which the arrows follow, each with the
 *  corner it sets (`corners` is held clockwise from the top left). The box is
 *  `dir="ltr"`, so start is the left edge in every interface language. */
const CORNERS = [
    { corner: 0, at: 'top-2 start-2', name: k("Top left") },
    { corner: 1, at: 'top-2 end-2', name: k("Top right") },
    { corner: 3, at: 'bottom-2 start-2', name: k("Bottom left") },
    { corner: 2, at: 'bottom-2 end-2', name: k("Bottom right") },
] as const;

/**
 * The gradient's four colours, picked where they land: a box the shape of a
 * page, blended the way the page will be, with one button at each corner. The
 * chosen corner is edited in the palette under it, the same palette as one
 * colour, so there is one way to pick a colour on this screen.
 */
function GradientCorners({ colour, onChange }: { colour: PatternColour; onChange: (next: PatternColour) => void }) {
    const { t: tr } = useTranslation();
    const [pick, setPick] = useState(0);
    const corner = CORNERS[pick].corner;
    const { top, bottom } = cornerLayers(colour.corners);
    // Two by two: the arrows move along a row and between the rows.
    const { itemProps } = useRovingGrid({ count: CORNERS.length, index: pick, columns: 2, onSelect: setPick });
    return (
        <div className="space-y-3">
            {/* Left to right as the page is, so the arrows match what they move between;
                as wide as the rows above it, like the page it stands for. */}
            <div dir="ltr" role="radiogroup" aria-label={tr("Gradient corners")} className="relative h-36 w-full rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700" style={{ background: bottom }}>
                <TopLayer paint={top} />
                {CORNERS.map((c, i) => {
                    const on = pick === i;
                    return (
                        <button
                            key={c.name}
                            type="button"
                            role="radio"
                            aria-checked={on}
                            aria-label={tr(c.name)}
                            onClick={() => setPick(i)}
                            {...itemProps(i)}
                            className={cx(
                                'absolute w-11 h-11 rounded-lg grid place-items-center border-2 shadow-sm transition',
                                c.at,
                                FOCUS_RING,
                                on ? 'border-white ring-2 ring-slate-900/60 dark:ring-white/70' : 'border-white/70 can-hover:hover:border-white',
                            )}
                            style={{ background: colour.corners[c.corner] }}
                        >
                            {on && <span className="rounded-md bg-white dark:bg-slate-800 p-0.5 shadow-sm"><Check aria-hidden="true" className="w-3.5 h-3.5 text-accent-fg" /></span>}
                        </button>
                    );
                })}
            </div>
            <div role="group" aria-label={tr(CORNERS[pick].name)}>
                <ColorField
                    value={colour.corners[corner]}
                    onChange={hex => {
                        const corners = [...colour.corners] as PatternColour['corners'];
                        corners[corner] = hex;
                        onChange({ ...colour, corners });
                    }}
                    colors={PROJECT_COLORS}
                />
            </div>
        </div>
    );
}
