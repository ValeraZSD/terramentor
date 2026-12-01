// src/components/creation/problemStyle.ts — how material that is NOT added
// looks, wherever it is listed: the New course window's refused rows and the
// build screen's "not added" box. A tinted box, the reason in red, and ONE
// warning mark on the group's heading (never one per item); never grey text
// that reads like a file that went in. One colour, one meaning: amber stays
// for a file kept with a caveat (no text in it).

/** The reason and the heading. */
export const PROBLEM_TONE = 'text-red-700 dark:text-red-300';
/** The box: a refused row, or the build screen's list. */
export const PROBLEM_BOX = 'border-red-200 bg-red-50 dark:border-red-900/70 dark:bg-red-950/40';
