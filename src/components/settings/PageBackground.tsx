import { useMemo, useRef } from 'react';
import { Check, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../../store';
import {
    PAGE_PATTERN_IDS, PAGE_PATTERNS, DEFAULT_PATTERN_STRENGTH, MIN_PATTERN_STRENGTH,
    MAX_PATTERN_STRENGTH, PATTERN_STRENGTH_STEP, pagePatternImage, type PatternSize, type PatternSpacing,
} from '../../utils/pagePattern';
import { SegmentedControl } from '../ui/SegmentedControl';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useRootFontSize } from '../../hooks/useRootFontSize';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import Slider from '../ui/Slider';
import { IconButton } from '../ui/Button';
import { useRovingGrid } from '../ui/useRovingGrid';
import { SettingNote } from '../ui/SettingRow';
import { resolveContrast } from '../../utils/accessibility';
import { cx, FOCUS_RING } from '../ui/vocabulary';

/** A card's narrowest width and the gap between cards, in rem. */
const CARD_MIN_REM = 6.5;
const GAP_REM = 0.75;

/** The cards draw their pattern at full strength, whatever the page uses: a
 *  card drawn at 10 would be a blank square, and the choice here is WHICH
 *  drawing. How strong it is shows on the page behind this card, live. */
const PREVIEW_STRENGTH = MAX_PATTERN_STRENGTH;

/** The container width, in rem, under which each control line puts its label above it. */
const STACK_REM = 28;

const LABEL = 'shrink-0 text-sm text-slate-700 dark:text-slate-200';

/**
 * Settings → General → Appearance → Background: which drawing fills the page
 * around a screen's content, and how strongly.
 *
 * One card per pattern, in the theme cards' shape: the card is a piece of the
 * page as it would look, in the current mode and tint, so a green page shows
 * green leaves before anything is pressed. "No pattern" is a card too, the page with
 * nothing on it, since that is what most people keep.
 *
 * The strength, size and spacing lines appear with a pattern and go with
 * No pattern, the way a messenger shows its wallpaper intensity only for a
 * patterned wallpaper. They sit under the cards, so appearing moves nothing
 * above them. The cards keep Medium size and Normal spacing, as they keep full
 * strength: they show which drawing, and the page behind shows the rest live.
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
    // Higher contrast draws no pattern (store.ts), so the choice is kept but
    // the strength has nothing to act on: say why instead. A contrast that
    // follows the system re-renders this when the system changes its answer.
    const contrastPref = useStore(s => s.a11y.contrast);
    const systemMore = useMediaQuery('(prefers-contrast: more)');
    const contrastMore = contrastPref === 'system' ? systemMore : resolveContrast(contrastPref) === 'more';

    const images = useMemo(
        () => new Map(PAGE_PATTERN_IDS.map(id => [id, pagePatternImage(id, theme, tint, PREVIEW_STRENGTH)])),
        [theme, tint],
    );

    // One choice of ten is a radio group, one stop on the tab path, moved
    // through with the arrows like the colour swatches above it. Up and Down
    // move a row, so the hook needs the row length the grid actually drew:
    // the same arithmetic as `auto-fill` on the grid's own width.
    const gridRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(gridRef);
    const rootPx = useRootFontSize();
    const columns = width > 0
        ? Math.max(1, Math.floor((width + GAP_REM * rootPx) / ((CARD_MIN_REM + GAP_REM) * rootPx)))
        : 1;
    // Under this width a label and three segments in German or Russian no
    // longer fit one line, so each label goes above its control.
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
                            // several shapes.
                            style={image ? { backgroundImage: image, backgroundSize: '12rem 12rem', backgroundPosition: 'center' } : undefined}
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
                // One label column for the three lines, so their controls start
                // at one edge; on a narrow container each label sits above its
                // control instead, which then has the whole width.
                <div className={stacked ? 'space-y-3 px-0.5' : 'grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-3 px-0.5'}>
                    <div className={stacked ? 'space-y-1' : 'contents'}>
                        <span aria-hidden="true" className={LABEL}>{tr("Strength")}</span>
                        <div className="flex items-center gap-3 min-w-0">
                            <Slider
                                min={MIN_PATTERN_STRENGTH}
                                max={MAX_PATTERN_STRENGTH}
                                step={PATTERN_STRENGTH_STEP}
                                value={strength}
                                onChange={v => void setPatternStrength(v)}
                                label={tr("Pattern strength")}
                                valueText={`${strength}%`}
                                className="flex-1 min-w-[6rem]"
                            />
                            {/* The number, as the interface size beside it shows its own. */}
                            <span aria-hidden="true" className="shrink-0 w-[3.25rem] text-end text-sm tabular-nums text-slate-700 dark:text-slate-200">{`${strength}%`}</span>
                            <IconButton
                                variant="neutral"
                                onClick={() => void setPatternStrength(DEFAULT_PATTERN_STRENGTH)}
                                disabled={strength === DEFAULT_PATTERN_STRENGTH}
                                label={tr("Reset pattern strength to {{value}}%", { value: DEFAULT_PATTERN_STRENGTH })}
                                icon={<RotateCcw className="w-4 h-4" aria-hidden="true" />}
                            />
                        </div>
                    </div>
                    {/* Three named steps, not a number: the middle one is the
                        default, so they need no reset of their own. */}
                    <div className={stacked ? 'space-y-1' : 'contents'}>
                        <span aria-hidden="true" className={LABEL}>{tr("Size")}</span>
                        <SegmentedControl<PatternSize>
                            label={tr("Pattern size")}
                            value={size}
                            onChange={v => void setPatternSize(v)}
                            options={[
                                { value: 'small', label: tr("Small") },
                                { value: 'medium', label: tr("Medium") },
                                { value: 'large', label: tr("Large") },
                            ]}
                            block={stacked}
                            className="justify-self-start"
                        />
                    </div>
                    <div className={stacked ? 'space-y-1' : 'contents'}>
                        <span aria-hidden="true" className={LABEL}>{tr("Spacing")}</span>
                        <SegmentedControl<PatternSpacing>
                            label={tr("Pattern spacing")}
                            value={spacing}
                            onChange={v => void setPatternSpacing(v)}
                            options={[
                                { value: 'close', label: tr("Closer") },
                                { value: 'normal', label: tr("Normal") },
                                { value: 'wide', label: tr("Wider") },
                            ]}
                            block={stacked}
                            className="justify-self-start"
                        />
                    </div>
                </div>
            )}
        </div>
    );
}
