import { Check, CircleDashed, Info, X, type LucideIcon } from 'lucide-react';

/**
 * How a graded answer is drawn. Four looks, one meaning each, on every
 * surface that reads a verdict back (the feed question, a results row):
 *   - correct: green, a tick;
 *   - partial: amber, a dashed circle. Half right (a required part right,
 *     another missing, nothing false). It is scored exactly as wrong;
 *   - unsure: neutral, an info mark. The checker could not tell either way;
 *   - wrong: red, a cross.
 * Each look has its own icon and its own words, so colour is never the only
 * signal. The amber and the info mark are explain-back's (LessonPrompts.tsx)
 * for the same roles: part of the way there, and not marked.
 */
export type VerdictKind = 'correct' | 'partial' | 'unsure' | 'wrong';

export function verdictKind(v: { correct: boolean; partial?: boolean; unsure?: boolean }): VerdictKind {
    if (v.correct) return 'correct';
    if (v.unsure) return 'unsure';
    return v.partial ? 'partial' : 'wrong';
}

export const VERDICT_LOOK: Record<VerdictKind, {
    icon: LucideIcon;
    /** The coloured rule down a verdict's left edge. */
    rule: string;
    /** The headline and the learner's own answer. */
    text: string;
    /** A round badge holding the icon (a results row). */
    badge: string;
}> = {
    correct: {
        icon: Check,
        rule: 'border-emerald-500 dark:border-emerald-500',
        text: 'text-emerald-700 dark:text-emerald-300',
        badge: 'bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-400',
    },
    partial: {
        icon: CircleDashed,
        rule: 'border-amber-400 dark:border-amber-500',
        text: 'text-amber-700 dark:text-amber-300',
        badge: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
    },
    unsure: {
        icon: Info,
        rule: 'border-slate-300 dark:border-slate-600',
        text: 'text-slate-700 dark:text-slate-200',
        badge: 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
    },
    wrong: {
        icon: X,
        rule: 'border-red-400 dark:border-red-500',
        text: 'text-red-700 dark:text-red-300',
        badge: 'bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400',
    },
};
