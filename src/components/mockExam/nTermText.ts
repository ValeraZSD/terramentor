/** The highest N-term taken, as on the server (server/mockExams.js readNTerm). */
export const MAX_N_TERM = 4;

/**
 * A typed N-term: null when empty, undefined when it is not one. Read as it is
 * published, "1,2", or with a point; "1," on the way to 1,2 is still a number.
 */
export function readNTerm(text: string): number | null | undefined {
    const typed = text.trim();
    if (typed === '') return null;
    if (!/^(?:\d[.,]?|\d?[.,]\d)$/.test(typed)) return undefined;
    const value = Number(typed.replace(',', '.'));
    return value <= MAX_N_TERM ? value : undefined;
}
