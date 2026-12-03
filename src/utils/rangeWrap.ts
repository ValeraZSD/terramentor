// Where a date range may wrap on a narrow line.

/** Space or no-space separators `Intl` puts between the two ends of a range:
 *  "–" (en, nl, pl, sv), "~" (ko), "～" (ja). A plain "-" only when spaced:
 *  bare, it sits inside numeric dates ("2026-11-16"). */
const SPACED = /\u00A0([–—~～-])\u00A0/g;
const BARE = /([–—~～])(?=\S)/g;

/** A range label ("Nov 16, 2026 – Jan 11, 2027") that wraps only after its
 *  separator, never inside a date ("Nov 16, 2026 – Jan" over "11, 2027"):
 *  every space becomes a no-break space, the separator is followed by a
 *  normal space, or by a zero-width one where the locale writes it bare
 *  ("16 lis 2026–11 sty 2027", "2026/11/16～2027/01/11"). */
export function wrapAfterSeparator(label: string): string {
    return label
        .replace(/\s+/g, '\u00A0')
        .replace(SPACED, '\u00A0$1 ')
        .replace(BARE, '$1\u200B');
}
