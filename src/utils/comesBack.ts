// When a card comes back, in plain words: "in 2 months", "через 2 місяці".
//
// Written by `Intl.RelativeTimeFormat` in the interface language, so word
// order, plurals and the preposition are the language's own and no locale file
// carries them. The number is whole: "in 1.8 months" is not how anyone says a
// date, and the scheduler's own answer is a day, not a tenth of a month.

import { uiLocale } from './locale';
import { plainStep, type IntervalUnit as Unit } from './srs';

const formats = new Map<string, Intl.RelativeTimeFormat>();
function relativeFormat(locale: string): Intl.RelativeTimeFormat {
    let fmt = formats.get(locale);
    if (!fmt) {
        // `always`: "in 1 day", never "tomorrow", so four buttons read alike.
        fmt = new Intl.RelativeTimeFormat(locale, { numeric: 'always', style: 'long' });
        formats.set(locale, fmt);
    }
    return fmt;
}

/** "in 2 months", with the number held to its unit when the phrase wraps. */
function phrase(n: number, unit: Unit): string {
    return relativeFormat(uiLocale()).format(n, unit).replace(/(\p{Nd}) /gu, '$1\u00a0');
}

/** When a card `days` away (fractional, from `computeNextInterval`) comes back. */
export function comesBackIn(days: number): string {
    const { n, unit } = plainStep(days);
    return phrase(n, unit);
}

const longest = new Map<string, string>();
/**
 * The longest phrase a rating button can carry in this language. The button
 * keeps that much height whatever it says, so in a language whose months take
 * two lines the ratings do not move between a card due in days and the next.
 */
export function longestComesBack(): string {
    const locale = uiLocale();
    let text = longest.get(locale);
    if (text === undefined) {
        // One and two as well: Arabic writes them as words, longer than its numbers.
        text = ([['minutes', 10], ['hours', 12], ['days', 28], ['months', 11], ['years', 10]] as [Unit, number][])
            .flatMap(([unit, most]) => [1, 2, most].map(n => phrase(n, unit)))
            .reduce((a, b) => (b.length > a.length ? b : a));
        longest.set(locale, text);
    }
    return text;
}
