import { useSyncExternalStore } from 'react';
import type { QuizQuestion } from '../../types';
import { useStore } from '../../store';
import { markedNumber, typedNumber } from '../../../server/typedNumber.js';
import { getNumberPreference, num, subscribeNumberPreference } from '../../utils/numberFormat';
import { gradeLocally } from '../../utils/grading';
import { parseNumber, prettyUnit } from './formats';

/**
 * What the app made of a number while it can still be changed.
 *
 * `typedNumber` (shared with the server) reads the text. This decides whether
 * the learner has to hear about it: nothing for a number that is plainly what
 * was typed, the reading for one that is not, and a question for characters
 * that are two numbers ("1,250") or none. Those two are not marked until the
 * learner has settled them (`needsSettling`): a right answer marked wrong for
 * how it was written teaches nothing.
 *
 * The key is never looked at. Asking only when one of the two readings is
 * right would tell the learner that one of them is.
 */
export type NumberReading =
    | { state: 'plain' }
    | { state: 'read'; shown: string }
    /** Two numbers; `text` is what the box holds once that one is picked. */
    | { state: 'ask'; options: { shown: string; text: string }[] }
    | { state: 'unreadable' };

type NumberQuestion = Pick<QuizQuestion, 'type' | 'question' | 'unit'>;

const PLAIN: NumberReading = { state: 'plain' };
const RAISED = '⁰¹²³⁴⁵⁶⁷⁸⁹';

/** The reader's own decimal mark: their number style, else the interface language's. */
const ownMark = () => (num(1.5, { decimals: 1 }).includes(',') ? ',' : '.');

/**
 * Every decimal mark this learner has reason to type: their own, and the one
 * of the language the course is in. Someone reading English material in a Dutch
 * interface has both.
 */
export function decimalMarks(courseLanguage?: string | null): string {
    let course = '';
    try {
        if (courseLanguage) course = new Intl.NumberFormat(courseLanguage).formatToParts(1.5).find(p => p.type === 'decimal')?.value ?? '';
    } catch { /* not a language code: it says nothing about its numbers */ }
    const own = ownMark();
    return own + (/^[.,]$/.test(course) && course !== own ? course : '');
}

/**
 * A number written so that no country reads it as another one: a thin space
 * between thousands from five digits on, the reader's decimal mark, "≈" where
 * it was cut short.
 */
export function plainlyWritten(value: number): string {
    const size = Math.abs(value);
    const sign = value < 0 ? '-' : '';
    const mark = ownMark();
    if (size >= 1e12 || (size > 0 && size < 1e-3)) {
        const [digits, power] = Number(size.toPrecision(6)).toExponential().split('e');
        const raised = [...String(Number(power))].map(c => (c === '-' ? '⁻' : RAISED[Number(c)])).join('');
        return `${sign}${digits.replace('.', mark)} × 10${raised}`;
    }
    const cut = size < 1 ? Number(size.toPrecision(4)) : Number(size.toFixed(4));
    const [whole, part] = String(cut).split('.');
    const grouped = whole.length > 4 ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f') : whole;
    return `${Math.abs(cut - size) > 1e-12 * size ? '≈ ' : ''}${sign}${grouped}${part ? mark + part : ''}`;
}

/** The typed text with its thousands mark taken out, or the number itself where that does not read back as `value`. */
function withoutThousands(text: string, value: number): string {
    const bare = text.replace(/(^|[^\d.,])([1-9]\d{0,2})[.,](\d{3})(?![\d.,]*\d)/g, '$1$2$3');
    return typedNumber(bare)?.value === value ? bare : String(value).replace('.', ownMark());
}

// Texts a learner has said mean the decimal they look like ("3.142" is not
// 3142), for as long as the page is open. The text itself does not change, so
// the choice is kept beside it.
const settled = new Set<string>();
let version = 0;
const listeners = new Set<() => void>();
const settledKey = (question: NumberQuestion, text: string) => `${question.question}\n${text.trim()}`;

/** The learner picked the reading `text` has. */
export function settleAsTyped(question: NumberQuestion, text: string): void {
    settled.add(settledKey(question, text));
    version++;
    for (const listener of listeners) listener();
}

const squash = (unit: string) => unit.replace(/[\s^()·*]/g, '');

/** What the learner should be told about `text` in the box of `question`. */
export function readingOf(question: NumberQuestion, text: string, marks: string): NumberReading {
    if (question.type !== 'numeric' || !text.trim()) return PLAIN;
    const read = typedNumber(text);
    if (!read) return { state: 'unreadable' };
    const picked = read.other !== null && settled.has(settledKey(question, text));
    // A separator mark is settled when every convention at hand uses it for
    // decimals. "2 × 105" has no such mark, so it is always asked.
    const known = read.mark !== '' && marks === read.mark;
    if (read.other !== null && !picked && !known) {
        return {
            state: 'ask',
            options: [
                { shown: plainlyWritten(read.other), text: withoutThousands(text, read.other) },
                { shown: plainlyWritten(read.value), text },
            ],
        };
    }
    const otherUnit = read.unit !== '' && squash(prettyUnit(read.unit)) !== squash(prettyUnit(question.unit));
    if (!read.worked && !picked && !otherUnit && !(read.mark === ',' && !marks.includes(','))) return PLAIN;
    const unit = otherUnit ? prettyUnit(question.unit).trim() : '';
    return { state: 'read', shown: plainlyWritten(read.value) + (unit ? `\u00a0${unit}` : '') };
}

/** Is this answer still to be settled by the learner, so that it cannot be marked yet? */
export function needsSettling(question: NumberQuestion, text: string, marks: string): boolean {
    const { state } = readingOf(question, text, marks);
    return state === 'ask' || state === 'unreadable';
}

/**
 * How an answer already marked was read, where that is worth saying. An answer
 * marked before numbers were read this way can carry a verdict this reading
 * does not explain: then nothing is said.
 */
export function markedReading(question: QuizQuestion, text: string, correct: boolean, marks: string): NumberReading {
    const reading = readingOf(question, text, marks);
    if (reading.state === 'plain' || gradeLocally(question, text) !== correct) return PLAIN;
    // Marked as the stored key's own text, and not as the number read here: that is not said either.
    if (markedNumber(text, question.correct_answer, parseNumber(question.correct_answer)) !== (typedNumber(text)?.value ?? null)) return PLAIN;
    return reading.state === 'ask' ? { state: 'read', shown: reading.options[1].shown } : reading;
}

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    const off = subscribeNumberPreference(listener);
    return () => { listeners.delete(listener); off(); };
};
const snapshot = () => `${version} ${getNumberPreference()}`;

/** `decimalMarks` for a course on screen; the caller renders again when a reading is settled. */
export function useDecimalMarks(projectId?: number | null): string {
    useSyncExternalStore(subscribe, snapshot, snapshot);
    const course = useStore(s => (projectId == null ? null : s.projects.find(p => p.id === projectId)));
    // The course is not loaded yet: how it writes a decimal is unknown, so neither mark is taken as settled.
    return course === undefined ? '.,' : decimalMarks(course?.content_language);
}
