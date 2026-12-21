import { useTranslation } from 'react-i18next';
import { useStore, MIN_UI_SCALE, MAX_UI_SCALE, DEFAULT_UI_SCALE, UI_SCALE_STEP } from '../../store';
import { RotateCcw } from 'lucide-react';
import { IconButton } from '../ui/Button';
import { Select } from '../ui/Field';
import Stepper from '../ui/Stepper';
import Slider from '../ui/Slider';
import { SettingGroup, SettingRow } from '../ui/SettingRow';
import { Explain } from '../ui/Disclosure';
import { ThemeCards, LanguageRow } from './AppearanceControls';
import { ColourChooser } from './ColourFields';
import { PageBackground } from './PageBackground';
import { NUMBER_STYLES, AUTO as NUMBER_AUTO, formatNumber } from '../../utils/numberFormat';
import { settingTargetId } from '../../utils/settingTarget';
import Switch from '../ui/Switch';
import { usePhoneNav } from '../../hooks/usePhoneNav';

// Theme picker data lives beside ThemeCards in AppearanceControls.tsx, shared
// with the welcome screen.

/** Settings → General: appearance, language and region. */
export default function GeneralSettings({ active }: { active: boolean }) {
    const { t: tr } = useTranslation();
    // Theme, the colours and UI language are their own components (ThemeCards,
    // ColourChooser, LanguageRow), which read the store themselves.
    const uiScale = useStore(s => s.uiScale);
    const setUiScale = useStore(s => s.setUiScale);
    const numberFormat = useStore(s => s.numberFormat);
    const setNumberFormat = useStore(s => s.setNumberFormat);
    const phoneNav = usePhoneNav();
    const phoneNavIconsOnly = useStore(s => s.phoneNavIconsOnly);
    const setPhoneNavIconsOnly = useStore(s => s.setPhoneNavIconsOnly);

    return (
        <>
            {/* APPEARANCE — three rows, no paragraphs. What each
                control does is visible the moment it is used: the
                theme repaints the page, the accent repaints this
                card, the size resizes the words you are reading. A
                sentence explaining any of that is a sentence
                describing what the reader can already see. The app
                icon is the exception, because it is the one choice
                whose effect is somewhere else — so it keeps its
                line, under the palette while the icon is chosen. */}
            <section className={active ? '' : 'hidden'}>
                <SettingGroup title={tr("Appearance")}>
                    <SettingRow id={settingTargetId('theme')} label={tr("Theme")} block control={<ThemeCards />} />
                    {/* UI SCALE. Not a font-size preference — it moves the
                        root font size, and this app's sizes are `rem`, so
                        the interface grows as a piece instead of becoming
                        large text in boxes built for small text. Three
                        controls over one number on one 40px line: drag it,
                        nudge it, or put it back. The stepper steps by 5
                        because the SLIDER does — at ±10 a value reached
                        with one could not be nudged back to itself with
                        the other. Reset is disabled at 100%, not hidden: a
                        control that appears and disappears moves
                        everything beside it. It sits second, under the
                        theme, because "the letters are too small" is the
                        most common reason to open Settings at all and it
                        must not wait below the colour swatches. */}
                    <SettingRow
                        id={settingTargetId('text-size')}
                        label={tr("Text & interface size")}
                        block
                        control={
                            // The slider is the one control here whose width IS its
                            // precision, so it takes the row and the stepper and reset
                            // keep their own size beside it.
                            <div className="flex flex-wrap items-center gap-3 w-full">
                                <Slider
                                    min={MIN_UI_SCALE}
                                    max={MAX_UI_SCALE}
                                    step={UI_SCALE_STEP}
                                    value={uiScale}
                                    onChange={v => void setUiScale(v)}
                                    label={tr("Interface size")}
                                    valueText={`${uiScale}%`}
                                    className="flex-1 min-w-[8rem]"
                                />
                                <Stepper
                                    value={uiScale}
                                    min={MIN_UI_SCALE}
                                    max={MAX_UI_SCALE}
                                    step={UI_SCALE_STEP}
                                    onChange={v => void setUiScale(v)}
                                    label={tr("Interface size")}
                                    suffix="%"
                                />
                                <IconButton
                                    variant="neutral"
                                    onClick={() => void setUiScale(DEFAULT_UI_SCALE)}
                                    disabled={uiScale === DEFAULT_UI_SCALE}
                                    label={tr("Reset to {{DEFAULT_UI_SCALE}}%", { DEFAULT_UI_SCALE })}
                                    icon={<RotateCcw className="w-4 h-4" aria-hidden="true" />}
                                />
                            </div>
                        }
                    />
                    {/* …and what colour it is: the page, the accent and
                        the app's own icon, in one palette with a switch
                        (ColourChooser). The theme answers light or dark;
                        this answers the other half. */}
                    <SettingRow
                        id={settingTargetId('colours')}
                        label={tr("Colours")}
                        block
                        control={<ColourChooser />}
                    />
                    {/* …and what is drawn on it: the page around a screen's
                        content, plain or patterned (PageBackground). Last,
                        because it is drawn in the colours chosen above. */}
                    <SettingRow
                        id={settingTargetId('background')}
                        label={tr("Background")}
                        block
                        control={<PageBackground />}
                    />
                    {/* Only where the bar is: a phone. A name that does not
                        fit drops all four to their icons anyway. */}
                    {phoneNav && (
                        <SettingRow
                            id={settingTargetId('bottom-bar-names')}
                            label={tr("Names in the bottom bar")}
                            hint={tr("Off: the icons alone, in a shorter bar.")}
                            control={<Switch checked={!phoneNavIconsOnly} onChange={on => void setPhoneNavIconsOnly(!on)} label={tr("Names in the bottom bar")} />}
                        />
                    )}
                </SettingGroup>
            </section>

            {/* LANGUAGE & REGION — the interface language and how numbers
                are written. They are one group for the same reason every
                desktop OS groups them: they are both "how this app should
                read where I live".

                The language here is the CHROME, never the content — a
                Dutch course stays Dutch under an English interface and
                the reverse. 'auto' follows the browser's language list,
                and the choice is applied before the round trip, like the
                theme. */}
            <section className={active ? '' : 'hidden'}>
                <SettingGroup title={tr("Language & region")}>
                    <SettingRow
                        id={settingTargetId('language')}
                        label={tr("Interface language")}
                        hint={tr("Lessons and questions follow each project's own language.")}
                        htmlFor="ui-language"
                        control={<LanguageRow id="ui-language" />}
                        more={
                            <Explain summary={tr("About the translations")}>
                                {/* What is TRUE here is that English is the
                                    source the other eleven were made from.
                                    It said "the only language written by a
                                    person", which claims an authorship the
                                    English text does not have either. */}
                                {tr("English is the app’s original language. The rest were translated from it by machine and then corrected by hand where mistakes were found. If you spot a sentence that reads wrong, corrections are welcome: each language is a single file in the app’s source.")}
                            </Explain>
                        }
                    />
                    {/* The options carry NO labels, in any language: the
                        example IS the option. "1.234,5" says what it does to
                        anyone who reads a number, where "point group, comma
                        decimal" has to be decoded — and it needs no
                        translating, so the twelve locale files do not grow a
                        row of near-identical sentences. */}
                    <SettingRow
                        id={settingTargetId('numbers')}
                        label={tr("Numbers")}
                        htmlFor="number-format"
                        control={
                            <Select
                                id="number-format"
                                fit
                                value={numberFormat}
                                onChange={v => void setNumberFormat(v)}
                                className="tabular-nums"
                            >
                                <option value={NUMBER_AUTO}>{tr("Same as the language")} ({formatNumber(1234.5, NUMBER_AUTO)})</option>
                                {NUMBER_STYLES.map(style => (
                                    <option key={style.id} value={style.id}>{style.id}</option>
                                ))}
                            </Select>
                        }
                    />
                </SettingGroup>
            </section>
        </>
    );
}
