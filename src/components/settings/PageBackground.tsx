import { useMemo } from 'react';
import { Check, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../../store';
import {
    PAGE_PATTERN_IDS, PAGE_PATTERNS, DEFAULT_PATTERN_STRENGTH, MIN_PATTERN_STRENGTH,
    MAX_PATTERN_STRENGTH, PATTERN_STRENGTH_STEP, pagePatternImage,
} from '../../utils/pagePattern';
import Slider from '../ui/Slider';
import { IconButton } from '../ui/Button';

/** How strongly the cards draw their pattern, whatever the page uses: a card
 *  drawn at 10 would be a blank square, and the choice here is WHICH drawing.
 *  How strong it is shows on the page around this card, live. */
const PREVIEW_STRENGTH = 70;

/**
 * Settings → General → Appearance → Background: which drawing fills the page
 * around a screen's content, and how strongly.
 *
 * One card per pattern, in the theme cards' shape: the card is a piece of the
 * page as it would look, in the current mode and tint, so a green page shows
 * green leaves before anything is pressed. "Plain" is a card too, the page with
 * nothing on it, since that is what most people keep.
 *
 * The strength line appears with a pattern and goes with Plain, the way a
 * messenger shows its wallpaper intensity only for a patterned wallpaper. It
 * sits under the cards, so appearing moves nothing above it.
 */
export function PageBackground() {
    const { t: tr } = useTranslation();
    const theme = useStore(s => s.theme);
    const tint = useStore(s => s.themeTint);
    const chosen = useStore(s => s.pagePattern);
    const strength = useStore(s => s.patternStrength);
    const setPagePattern = useStore(s => s.setPagePattern);
    const setPatternStrength = useStore(s => s.setPatternStrength);

    const images = useMemo(
        () => new Map(PAGE_PATTERN_IDS.map(id => [id, pagePatternImage(id, theme, tint, PREVIEW_STRENGTH)])),
        [theme, tint],
    );

    return (
        <div className="space-y-3">
            {/* Cards keep a width a name fits in, and as many sit on a line as
                the card holding them has room for (its width, not the window's). */}
            <div role="group" aria-label={tr("Background")} className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))]">
                {PAGE_PATTERN_IDS.map(id => {
                    const selected = chosen === id;
                    const image = images.get(id);
                    return (
                        <button
                            key={id}
                            type="button"
                            onClick={() => void setPagePattern(id)}
                            aria-pressed={selected}
                            className={`flex flex-col text-start rounded-xl border-2 overflow-hidden transition bg-slate-100 dark:bg-slate-900 ${selected
                                ? 'border-accent-fg ring-2 ring-accent-fg/30'
                                : 'border-slate-200 dark:border-slate-700 can-hover:hover:border-slate-300 dark:can-hover:hover:border-slate-600'}`}
                        >
                            {/* The drawing at three fifths of its page size, so a
                                card this small still holds several shapes. */}
                            <span
                                aria-hidden="true"
                                className="block h-16 w-full"
                                style={image ? { backgroundImage: image, backgroundSize: '12rem 12rem', backgroundPosition: 'center' } : undefined}
                            />
                            <span className="flex flex-1 items-start justify-between gap-1 px-2.5 py-1.5">
                                <span className="min-w-0 text-sm font-semibold leading-snug break-words hyphens-auto text-slate-900 dark:text-slate-50">
                                    {id === 'none' ? tr("Plain") : tr(PAGE_PATTERNS[id].label)}
                                </span>
                                {selected && <Check className="mt-0.5 w-4 h-4 shrink-0 text-accent-fg" aria-hidden="true" />}
                            </span>
                        </button>
                    );
                })}
            </div>
            {chosen !== 'none' && (
                <div className="flex items-center gap-3 px-0.5">
                    <span aria-hidden="true" className="shrink-0 text-sm text-slate-700 dark:text-slate-200">{tr("Strength")}</span>
                    <Slider
                        min={MIN_PATTERN_STRENGTH}
                        max={MAX_PATTERN_STRENGTH}
                        step={PATTERN_STRENGTH_STEP}
                        value={strength}
                        onChange={v => void setPatternStrength(v)}
                        label={tr("Pattern strength")}
                        valueText={`${strength}%`}
                        className="flex-1 min-w-[8rem]"
                    />
                    <IconButton
                        variant="neutral"
                        onClick={() => void setPatternStrength(DEFAULT_PATTERN_STRENGTH)}
                        disabled={strength === DEFAULT_PATTERN_STRENGTH}
                        label={tr("Reset to {{DEFAULT_UI_SCALE}}%", { DEFAULT_UI_SCALE: DEFAULT_PATTERN_STRENGTH })}
                        icon={<RotateCcw className="w-4 h-4" aria-hidden="true" />}
                    />
                </div>
            )}
        </div>
    );
}
