// When a card comes back, in plain words: "2 months" under a rating, "in 2
// months" inside a sentence.
//
// Written by `Intl` in the interface language, so word order, plurals and the
// preposition are the language's own and no locale file carries them. The
// number is whole: "1.8 months" is not how anyone says a date, and the
// scheduler's own answer is a day, not a tenth of a month.

import { uiLocale } from './locale';
import { plainStep } from './srs';

/** The number held to its unit when the text wraps. */
const held = (text: string) => text.replace(/(\p{Nd}) /gu, '$1\u00a0');

/**
 * The line under a rating: "2 months". No preposition, so in every language it
 * is one short line on a phone and four ratings stay the same height.
 * `days` is fractional, from `computeNextInterval`.
 */
export function gapInWords(days: number): string {
    const { n, unit } = plainStep(days);
    return held(new Intl.NumberFormat(uiLocale(), { style: 'unit', unit: unit.slice(0, -1), unitDisplay: 'long' }).format(n));
}

/** The same gap for a sentence: "Next review in 2 months". */
export function comesBackIn(days: number): string {
    const { n, unit } = plainStep(days);
    // `always`: "in 1 day", never "tomorrow".
    return held(new Intl.RelativeTimeFormat(uiLocale(), { numeric: 'always', style: 'long' }).format(n, unit));
}
