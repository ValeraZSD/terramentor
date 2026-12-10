/**
 * The tag `Intl` gets for an interface language: the language itself, plus the
 * Gregorian calendar and Western digits wherever Intl would pick others.
 *
 * Every date the app stores and draws is Gregorian, and i18next prints a
 * `{{count}}` in Western digits. Intl's default for Persian is the Solar Hijri
 * calendar in Persian digits, and for Thai the Buddhist era: a December
 * calendar grid came out headed آذر (a month that starts on 22 November), with
 * counts on the same screen in two kinds of digits. Asking Intl what it would
 * choose, rather than listing languages, keeps a language added later right
 * too. No imports, so `tools/i18n-gates.mjs` can run it as it is.
 */
const tags = new Map<string, string>();

export function intlTag(code: string): string {
    let tag = tags.get(code);
    if (tag) return tag;
    const extensions: string[] = [];
    try {
        if (new Intl.DateTimeFormat(code).resolvedOptions().calendar !== 'gregory') extensions.push('ca-gregory');
        if (new Intl.NumberFormat(code).resolvedOptions().numberingSystem !== 'latn') extensions.push('nu-latn');
    } catch {
        // An engine that does not know the code formats it as its default; the
        // plain code is the best that can be said.
    }
    tag = extensions.length ? `${code}-u-${extensions.join('-')}` : code;
    tags.set(code, tag);
    return tag;
}
