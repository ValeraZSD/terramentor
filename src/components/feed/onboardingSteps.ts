import type { FeedCard, Project } from '../../types';
import type { HelpGuide } from '../ui/HelpMark';
import { cardCourse } from './courseBlocks';

export type StepKey = 'project' | 'schedule' | 'lesson' | 'answer' | 'prove';

/**
 * Where each step of the first-run checklist can be done from Today, so the
 * step's button goes there instead of leaving the learner to work it out.
 * Null where Today has nothing for it: the step then shows no button, never
 * one that goes nowhere.
 */
export interface StepTargets {
    /** The course a deadline would be set on: the first one on Today without a plan. */
    course: { id: number; name: string } | null;
    /** The first lesson part on Today not yet read. */
    lesson: string | null;
    /** The first question on Today not yet answered. */
    question: string | null;
    /** A topic's end card on Today: it offers the check (`CheckpointCard`). */
    checkpoint: string | null;
    /** The first topic read on Today, whose check opens directly when its end
     *  card is not on the page. None while nothing there is read: a check on
     *  a topic not yet taught would test material not yet seen. */
    topic: { nodeId: number; title: string; projectId: number } | null;
}

/** How long after the last change on Today the checklist asks the server again. */
export const RECHECK_MS = 400;

/** A plan is a start and a deadline (the server's `schedule` step reads the same). */
const planned = (p: Project) => !!(p.start_date && p.deadline);
const live = (p: Project) => !p.status || p.status === 'active';

/**
 * Pure over what Today shows (`cards`, in order), what is already done on it
 * (`done`, the feed's own map) and the course list.
 *
 * A kept lesson (`saved`) is a topic already taught, re-read from its page: it
 * is never where a first lesson is read or a first check taken. A question is
 * a question or recall card, never the round a lesson asks before its first
 * part: those answers are not evidence (`pre_questions`), so answering one
 * would never tick the step. The check goes only to a topic the learner has
 * read on Today.
 */
export function stepTargets(cards: FeedCard[], done: Record<string, boolean>, projects: Project[]): StepTargets {
    const open = (c: FeedCard) => !done[c.key];
    const teaching = cards.filter((c): c is Extract<FeedCard, { kind: 'lesson' }> => c.kind === 'lesson' && !c.saved);

    const lesson = teaching.find(open)?.key ?? null;
    const question = cards.find(c => (c.kind === 'question' || c.kind === 'recall') && open(c))?.key ?? null;
    const checkpoint = cards.find(c => c.kind === 'checkpoint' && open(c))?.key ?? null;
    const read = teaching.find(c => !open(c));
    const topic = read ? { nodeId: read.nodeId, title: read.nodeTitle, projectId: read.projectId } : null;

    const unplanned = (id: number) => projects.find(p => p.id === id && live(p) && !planned(p));
    let course: Project | undefined;
    for (const c of cards) {
        // `cardCourse`: a flashcard names its course as `card.project_id`.
        const id = cardCourse(c);
        if (id == null) continue;
        course = unplanned(id);
        if (course) break;
    }
    course ??= projects.find(p => live(p) && !planned(p));

    return { course: course ? { id: course.id, name: course.name } : null, lesson, question, checkpoint, topic };
}

/**
 * The clip each step's (?) offers, once one is recorded: a file under
 * `public/guides/` with its captions beside it, one file per language, for example
 * `schedule: { src: '/guides/deadline.mp4', captions: { en: '/guides/deadline.en.vtt' }, seconds: 22 }`.
 * A step with no clip offers none.
 */
export const STEP_GUIDES: Partial<Record<StepKey, HelpGuide>> = {};
