import { useTranslation } from 'react-i18next';
import { useStore, MIN_UI_SCALE, MAX_UI_SCALE, DEFAULT_UI_SCALE, UI_SCALE_STEP } from '../../store';
import { RotateCcw } from 'lucide-react';
import { IconButton } from '../ui/Button';
import { Select } from '../ui/Field';
import Stepper from '../ui/Stepper';
import Slider from '../ui/Slider';
import { SettingGroup, SettingRow } from '../ui/SettingRow';
import { ListSection } from '../ui/List';
import { MainPage, SubPage, SubPageRow } from './SubPage';
import { languageLabel } from '../../i18n';
import { ThemeCards, LanguageList } from './AppearanceControls';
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
    const { t: tr, i18n } = useTranslation();
    // Theme, the colours and UI language are their own components (ThemeCards,
    // ColourChooser, LanguageList), which read the store themselves.
    const uiScale = useStore(s => s.uiScale);
    const setUiScale = useStore(s => s.setUiScale);
    const numberFormat = useStore(s => s.numberFormat);
    const setNumberFormat = useStore(s => s.setNumberFormat);
    const largerUi = useStore(s => s.a11y.largerUi);
    const setA11y = useStore(s => s.setA11y);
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
            <MainPage active={active}>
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
                                    className="flex-1 min-w-[5.5rem]"
                                />
                                <span className="flex shrink-0 items-center gap-3">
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
                                </span>
                            </div>
                        }
                    />
                    {/* The other half of "these letters are too small": the
                        size moves everything, this one lifts what is smaller
                        than the rest and makes every button bigger. */}
                    <SettingRow
                        id={settingTargetId('larger-ui')}
                        label={tr("Larger text and buttons")}
                        hint={tr("Small text grows to normal size, and every button gets bigger so it is easier to press.")}
                        control={<Switch checked={largerUi} onChange={on => void setA11y('largerUi', on)} label={tr("Larger text and buttons")} />}
                    />
                    <SubPageRow to="colours" hint={tr("Background colour, accent, app icon, pattern or photo")} />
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

            {/* LANGUAGE & REGION — the interface language and how numbers
                are written. They are one group for the same reason every
                desktop OS groups them: they are both "how this app should
                read where I live".

                The language here is the CHROME, never the content — a
                Dutch course stays Dutch under an English interface and
                the reverse. 'auto' follows the browser's language list,
                and the choice is applied before the round trip, like the
                theme. */}
                <SettingGroup title={tr("Language & region")}>
                    {/* The language is chosen from a list behind the row: each
                        in its own name, twenty of them. */}
                    <SubPageRow to="language" value={languageLabel(i18n.language, i18n.language)} />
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
            </MainPage>

            {/* What colour the app is, and what is drawn behind it: one page,
                because the drawing is drawn in the colours chosen above it. */}
            <SubPage id="colours" active={active}>
                <ListSection>
                    <SettingRow id={settingTargetId('colours')} label={tr("Colours")} block control={<ColourChooser />} />
                    <SettingRow id={settingTargetId('background')} label={tr("Background pattern or photo")} block control={<PageBackground />} />
                </ListSection>
            </SubPage>

            <SubPage id="language" active={active}>
                <LanguageList />
            </SubPage>
        </>
    );
}
