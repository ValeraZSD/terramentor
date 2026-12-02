// src/components/creation/problemStyle.ts — how material that is NOT added
// looks in the New course window's refused rows. The problem is said ONCE per
// group: a red heading with one warning mark, over tinted rows. The reasons
// under it are read, not alarms: plain dark text, darker than the grey line of
// a file that went in. A mark on every item, then a red sentence on every item,
// read as the same alarm repeated. Amber stays for a file kept with a caveat
// (no text in it). The window is the one place that names them: the build
// screen after Create does not list them again.

/** The group's heading. */
export const PROBLEM_TONE = 'text-red-700 dark:text-red-300';
/** The reason under a refused item's name. */
export const PROBLEM_REASON = 'text-slate-700 dark:text-slate-200';
/** A refused row. */
export const PROBLEM_BOX = 'border-red-200 bg-red-50 dark:border-red-900/70 dark:bg-red-950/40';
