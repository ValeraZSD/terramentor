/** The highest N-term taken, as on the server (server/mockExams.js readNTerm). */
export const MAX_N_TERM = 4;

/** What no N-term amounts to on a 1 to 10 scale: points / total x 9 + 1 is the rule with N = 1. */
export const NO_N_TERM = 1;

/**
 * A typed N-term: null when empty, undefined when it is not one. Read as it is
 * published, "1,2", or with a point; "1," on the way to 1,2 is still a number.
 */
export function readNTerm(text: string): number | null | undefined {
    // The digits and decimal mark of an Arabic or Persian keyboard, too.
    const typed = text.trim()
        .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660))
        .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x6f0))
        .replace(/٫/g, '.');
    if (typed === '') return null;
    if (!/^(?:\d[.,]?|\d?[.,]\d)$/.test(typed)) return undefined;
    const value = Number(typed.replace(',', '.'));
    return value <= MAX_N_TERM ? value : undefined;
}

/** A sentence whose "N-term" never breaks at its hyphen. */
export const wholeNTerm = (sentence: string) => sentence.replace(/N-term/g, 'N\u2011term');

/** A paper whose grades were worked out without the N-term it could have, where one is asked for. */
export const usesNoNTerm = (paper: { nTerm: number | null; gradeMin: number | null; gradeMax: number | null }, dutch: boolean) =>
    dutch && paper.nTerm == null && paper.gradeMin === 1 && paper.gradeMax === 10;
