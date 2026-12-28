/**
 * Shorter names for a course's views, for the phone's one row of them only.
 *
 * That row draws its names only when every one fits its cell whole
 * (`useWordsFit`), so a single long name leaves all five as bare icons. A
 * language is listed here when its full names do not fit a 390px phone; every
 * other screen, title and sentence keeps the full name from the locale file,
 * and a screen reader hears it on this row too (`rowName`).
 *
 * A short name is a word a learner would look for that page under, never a
 * clipped stem, and never the name of its neighbour.
 */
const ROW_NAMES: Record<string, Record<string, string>> = {
    // tracking
    fr: { Dashboard: 'Suivi' },
    // overview
    ar: { Dashboard: 'نظرة عامة' },
    // files
    he: { Vault: 'קבצים' },
    // files; plan (the noun)
    id: { Vault: 'Berkas', Plan: 'Rencana' },
    // progress; table of contents (概要 would read as the outline)
    ja: { Dashboard: '進捗', Outline: '目次' },
    // progress
    ro: { Dashboard: 'Progres' },
    // overview
    sv: { Dashboard: 'Översikt' },
    // overview; documents; plan (the noun)
    vi: { Dashboard: 'Tổng quan', Vault: 'Tài liệu', Plan: 'Kế hoạch' },
};

export interface RowName {
    /** The word drawn under the icon. */
    word: string;
    /** The full name, for a screen reader, where the row draws a shorter one. */
    full: string | null;
    /** The full name says the word already, whole (not as part of a longer one),
     *  so the word is not read twice. */
    contained: boolean;
}

/** `key` is the English name (the locale key), `full` its translation. */
export function rowName(language: string, key: string, full: string): RowName {
    const word = ROW_NAMES[language]?.[key];
    if (!word || word === full) return { word: full, full: null, contained: false };
    const spoken = (text: string) => ` ${text.toLocaleLowerCase(language)} `;
    return { word, full, contained: spoken(full).includes(spoken(word)) };
}
