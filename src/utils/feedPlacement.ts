import type { FeedCard, LessonWrite } from '../types';

/**
 * The background pull's throttle, trailing. A signal that "something new
 * exists" inside the window (or while a page is still in flight, composed
 * before the new thing was written) is not dropped: it becomes ONE pull at the
 * end of the window. Dropped, the generator's last tick of a burst usually fell
 * inside the window of the tick before it, and the lesson it announced stayed
 * off the open page until some later signal or a reload.
 * `admit` answers whether the caller may pull now; when not, `retry` runs once,
 * later, and goes through `admit` again.
 */
export function pullGate(minMs: number, clock: { now: () => number; later: (fn: () => void, ms: number) => void } = {
    now: () => Date.now(),
    later: (fn, ms) => { setTimeout(fn, ms); },
}) {
    let last = -Infinity;
    let pending = false;
    return function admit({ busy = false, force = false }: { busy?: boolean; force?: boolean }, retry: () => void): boolean {
        const t = clock.now();
        const wait = busy ? minMs : force ? 0 : Math.max(0, last + minMs - t);
        if (wait === 0) { last = t; return true; }
        if (!pending) {
            pending = true;
            clock.later(() => { pending = false; retry(); }, wait);
        }
        return false;
    };
}

/** The topic a teaching card belongs to (flashcards are placed by the page's order). */
const topicOf = (c: FeedCard): number | null =>
    c.kind !== 'flashcard' && 'nodeId' in c && typeof c.nodeId === 'number' ? c.nodeId : null;

/** A card the page draws inside its topic's chapter (FeedView's `isChapterCard`):
 *  a landed lesson goes after one of these, never after a recall card drawn
 *  on its own. */
const chapterTopicOf = (c: FeedCard): number | null =>
    c.kind === 'lesson' || c.kind === 'question' || c.kind === 'checkpoint' || c.kind === 'practice' || c.kind === 'revisit'
        ? topicOf(c) : null;

/** A card a finished topic's page holds in place: a kept lesson part (or the
 *  Overview standing in for one) or the card under them. */
const savedSlotOf = (c: FeedCard): string | null =>
    c.kind === 'revisit' ? `r:${c.nodeId}`
        : c.kind === 'lesson' && c.saved ? `p:${c.nodeId}:${c.partIndex}` : null;

/**
 * A pulled page on a finished or skipped topic's page, before the rest is
 * placed (`placeCheckpoints`). Its kept lesson and the card under it are
 * drawn in place, never appended:
 * - a fresh revisit card replaces the one on screen ("Writing a new
 *   version" becomes the card with its presses again);
 * - a fresh kept part replaces the one with the same part number, so a new
 *   version lands where the old text was read (and part 1 of a first lesson
 *   where the Overview stood in for it). It carries `newVersion`, which the
 *   card shows: the text changed under the same heading;
 * - a kept part with nothing to replace goes just above the revisit card.
 * Returns what is left to place. The cards it replaced are not sent as held
 * afterwards: the revisit card goes back to its first key once the writing
 * ends, and the server must be free to send it again.
 */
export function placeSaved(held: FeedCard[], fresh: FeedCard[]): { cards: FeedCard[]; rest: FeedCard[] } {
    const out = [...held];
    const rest: FeedCard[] = [];
    for (const c of fresh) {
        const slot = savedSlotOf(c);
        if (!slot) { rest.push(c); continue; }
        const at = out.findIndex(o => savedSlotOf(o) === slot);
        if (at >= 0) {
            const old = out[at];
            out[at] = c.kind === 'lesson' && old.kind === 'lesson' && !old.degraded && (old.key !== c.key || old.newVersion) ? { ...c, newVersion: true } : c;
            continue;
        }
        const under = c.kind === 'lesson' ? out.findIndex(o => o.kind === 'revisit' && o.nodeId === c.nodeId) : -1;
        if (under >= 0) out.splice(under, 0, c);
        else rest.push(c);
    }
    return { cards: out, rest };
}

/**
 * Merge a pulled page into the stream. Everything held keeps its order, and a
 * topic's checkpoint stays the END of its chapter:
 * - a pulled checkpoint goes straight after the last card its topic already
 *   has on screen; when this page carries teaching cards of that topic too,
 *   the server's order already ends the chapter and it is appended in place;
 * - a pulled teaching card of a topic whose checkpoint is on screen goes in
 *   just before that checkpoint (a lesson written while the page held only the
 *   Overview standing in for it), never under it.
 * - a pulled teaching card of a slot topic (`slotTopic`, one or several),
 *   whose first lesson the page was waiting on (`lessonPending`, or a
 *   stream's `streamWait`), goes after the topic's own chapter cards, not
 *   under a flashcard or another topic served after them. With
 *   `replaceStandIn` (true for every slot topic, or a list of them: the page
 *   showed "Writing the lesson", so the Overview standing in for it was never
 *   on screen) the written lesson takes that stand-in's place, as a reload
 *   would serve it.
 * Anything else is appended in the page's order.
 */
export function placeCheckpoints(
    held: FeedCard[], fresh: FeedCard[],
    slotTopic: number | readonly number[] | null = null,
    replaceStandIn: boolean | readonly number[] = false,
): FeedCard[] {
    const out = [...held];
    const pulledTopics = new Set<number>();
    const slots = new Set(slotTopic == null ? [] : typeof slotTopic === 'number' ? [slotTopic] : slotTopic);
    const standInOf = (topic: number) => out.find(c => c.kind === 'lesson' && c.nodeId === topic && c.degraded);
    // A slot topic's stand-in goes once a written lesson of it came, never for
    // a lone question.
    const replacing = new Map<number, FeedCard>();
    for (const topic of replaceStandIn === true ? slots : replaceStandIn === false ? [] : replaceStandIn) {
        const standIn = slots.has(topic) && fresh.some(c => c.kind === 'lesson' && c.nodeId === topic && !c.degraded)
            ? standInOf(topic) : undefined;
        if (standIn) replacing.set(topic, standIn);
    }
    // The last card placed for each slot topic: the next one goes after it.
    const lastPlaced = new Map<number, string>();
    const slotIndex = (topic: number): number => {
        const last = lastPlaced.get(topic);
        if (last != null) return out.findIndex(o => o.key === last) + 1;
        const standIn = replacing.get(topic);
        if (standIn) return out.indexOf(standIn);
        for (let i = out.length - 1; i >= 0; i--) {
            if (chapterTopicOf(out[i]) === topic) return i + 1;
        }
        return -1;
    };
    for (const c of fresh) {
        const topic = topicOf(c);
        if (c.kind === 'checkpoint') {
            let at = -1;
            if (!pulledTopics.has(c.nodeId)) {
                // After the topic's own chapter, never after a recall card of
                // the same topic: that one sits in the review round at the
                // top, and a checkpoint there would cut the round in two.
                for (let i = out.length - 1; i >= 0; i--) {
                    if (chapterTopicOf(out[i]) === c.nodeId) { at = i; break; }
                }
            }
            if (at < 0) out.push(c);
            else out.splice(at + 1, 0, c);
            continue;
        }
        // Flashcards are skipped here as in the lookup above: a pulled card of
        // topic 1 must not send checkpoint-1 below topic 2's cards. So is a
        // recall card: it opens its course's round, never goes into a chapter.
        if (c.kind === 'flashcard' || topic == null || chapterTopicOf(c) == null) { out.push(c); continue; }
        pulledTopics.add(topic);
        const end = out.findIndex(o => o.kind === 'checkpoint' && o.nodeId === topic);
        const at = end < 0 && slots.has(topic) ? slotIndex(topic) : -1;
        if (end >= 0) out.splice(end, 0, c);
        else if (at >= 0) { out.splice(at, 0, c); lastPlaced.set(topic, c.key); }
        else out.push(c);
    }
    const gone = new Set(replacing.values());
    return gone.size ? out.filter(c => !gone.has(c)) : out;
}

/** The course a teaching card belongs to. */
const courseOf = (c: FeedCard): number | null =>
    c.kind !== 'flashcard' && 'projectId' in c && typeof c.projectId === 'number' ? c.projectId : null;

/** The course of any card, a flashcard's included; a notice belongs to none. */
const anyCourseOf = (c: FeedCard): number | null =>
    c.kind === 'flashcard' ? c.card.project_id ?? null : courseOf(c);

/**
 * `deliverAhead`'s front when a feed page is open and no card is below the
 * reader's screen: they are at the end of what is loaded. Not a card key.
 */
export const READER_AT_END = '#reader-at-end';

/**
 * New teaching on a home or course stream, after `placeCheckpoints`, moved to
 * where the reader will meet it. `unseen`: the keys the reader has not had on
 * screen (the pulled page, and the cards a landed lesson stops hiding);
 * `front`: the first card below their screen, `READER_AT_END` when no card is
 * (they are at the end of what is loaded), null when no feed page is open.
 * - New teaching of the course they are reading that is below their screen
 *   and before the course's `reviews` marker stays: that is the lessons' own
 *   order (the next page of a long run of lessons, a part placed before its
 *   checkpoint).
 * - The rest of it, above their screen (where a slot they passed put it) or
 *   past the marker, goes after the course's last teaching card ahead of
 *   them, else just below their screen (after the review round that opens
 *   the block): never after the cards they still have to scroll through.
 *   That run is the course's whole block, flashcards and recall cards in it
 *   included: the page puts a card between every three or four teaching
 *   cards, and a run cut at one put part 2 above part 1. New teaching that
 *   stayed in that run and the teaching that moves keep the course's order
 *   (a passed slot's lesson before the topic it hid).
 * - Another course's new teaching that landed above them goes to the end of
 *   the stream, never into this course's cards; one further down stays.
 * - Nothing else moves: not a card they have seen, not a flashcard.
 * `unshown`: the cards the page did not draw before this merge, waiting under
 * a topic's "Writing the lesson" (`streamWait`). They were never on screen,
 * so they are below the reader too, even with no card drawn after them, and
 * the ones after a course's new teaching move with it, in the course's order.
 */
export function deliverAhead(cards: FeedCard[], unseen: ReadonlySet<string>, front: string | null, unshown: ReadonlySet<string> = new Set()): FeedCard[] {
    if (front == null || !unseen.size) return cards;
    const f = front === READER_AT_END ? cards.length : cards.findIndex(c => c.key === front);
    if (f < 0) return cards;
    // The first slot below the screen: unseen cards placed between the last
    // card the reader had on screen and `front` are below it already, and so
    // are the cards that waited undrawn there. Without these a new course's
    // first lesson went below its next topics, and the last of them became
    // the "Writing the lesson" that hid it.
    let below = f;
    while (below > 0 && (unseen.has(cards[below - 1].key) || unshown.has(cards[below - 1].key))) below--;
    const course = (below > 0 ? anyCourseOf(cards[below - 1]) : null) ?? (f < cards.length ? anyCourseOf(cards[f]) : null);
    const teaches = (c: FeedCard) => course != null && chapterTopicOf(c) != null && courseOf(c) === course;
    // The course's block from `from` on: up to another course's card (a
    // notice belongs to none and does not end it).
    const blockEnd = (list: FeedCard[], from: number) => {
        let i = from;
        while (i < list.length && (anyCourseOf(list[i]) ?? course) === course) i++;
        return i;
    };
    // New teaching stays from `below` up to the marker, or to the block's
    // end without one; with the marker above the screen, none stays.
    const marker = cards.findIndex(c => c.key === `reviews-${course}`);
    const end = blockEnd(cards, below);
    const keepEnd = marker < 0 ? end : marker < below ? below : Math.min(marker, end);
    // A course's undrawn topics after its new teaching go with it: left
    // behind above it, the first still waiting became the "Writing the
    // lesson" that hid the lesson (a drawn card between them and the screen
    // stops the walk above). Never drawn, so moving them moves nothing the
    // reader saw.
    const firstNew = new Map<number | null, number>();
    cards.forEach((c, i) => {
        if (unseen.has(c.key) && chapterTopicOf(c) != null && !firstNew.has(courseOf(c))) firstNew.set(courseOf(c), i);
    });
    const carried = (c: FeedCard, i: number) => unshown.has(c.key) && i > (firstNew.get(courseOf(c)) ?? Infinity);
    const isNew = (c: FeedCard, i: number) => unseen.has(c.key) || carried(c, i);
    const ahead: FeedCard[] = [];
    const toEnd: FeedCard[] = [];
    cards.forEach((c, i) => {
        if (!isNew(c, i) || chapterTopicOf(c) == null) return;
        if (teaches(c)) {
            if (i < below || i >= keepEnd) ahead.push(c);
        } else if (i < below && unseen.has(c.key)) toEnd.push(c);
    });
    // Another course's teaching sent to the end takes all its undrawn topics
    // along, below the screen too, in the course's order.
    const sent = new Set(toEnd.map(courseOf));
    if (sent.size) {
        const going = new Set(toEnd);
        toEnd.splice(0, toEnd.length, ...cards.filter((c, i) => going.has(c)
            || (!teaches(c) && carried(c, i) && chapterTopicOf(c) != null && sent.has(courseOf(c)))));
    }
    if (!ahead.length && !toEnd.length) return cards;
    const moving = new Set([...ahead, ...toEnd]);
    const out = cards.filter(c => !moving.has(c));
    // After the course's last teaching card from below the screen on, in its
    // block; with none there, just below the screen, past the look-back offer
    // and review round that open the block (a lesson inside the round splits
    // it in two). Counted from `below`, not `front`: another course's card
    // that landed in between starts that course's block.
    let fo = 0;
    for (let i = 0; i < below; i++) if (!moving.has(cards[i])) fo++;
    let at = fo;
    const opens = (c: FeedCard) => (c.kind === 'lookback' || (c.kind === 'recall' && c.review === true)) && courseOf(c) === course;
    while (at < out.length && opens(out[at])) at++;
    for (let i = at, e = blockEnd(out, fo); i < e; i++) if (teaches(out[i])) at = i + 1;
    // Each moving card goes before the first new teaching it came before in
    // the course (kept where the page put it, between the screen and `at`);
    // the rest at `at`. No other card is passed over.
    const order = new Map(cards.map((c, i) => [c, i] as const));
    const run: FeedCard[] = [];
    let k = 0;
    for (const c of out.slice(fo, at)) {
        if (isNew(c, order.get(c)!) && teaches(c)) {
            while (k < ahead.length && order.get(ahead[k])! < order.get(c)!) run.push(ahead[k++]);
        }
        run.push(c);
    }
    run.push(...ahead.slice(k));
    out.splice(fo, at - fo, ...run);
    out.push(...toEnd);
    return out;
}

/**
 * The reader's front (`deliverAhead`) in a merged stream: the card itself,
 * or, when the merge replaced it (the "Writing the lesson" slot just below
 * the screen, whose lesson came), the first card after it that is still
 * there, else `READER_AT_END`. Without it a pull that landed that lesson
 * moved nothing else.
 */
export function frontIn(before: FeedCard[], after: FeedCard[], front: string | null): string | null {
    if (front == null || front === READER_AT_END) return front;
    const kept = new Set(after.map(c => c.key));
    if (kept.has(front)) return front;
    const i = before.findIndex(c => c.key === front);
    if (i < 0) return null;
    for (let j = i + 1; j < before.length; j++) if (kept.has(before[j].key)) return before[j].key;
    return READER_AT_END;
}

/**
 * The keys a merged page shows the reader for the first time (`deliverAhead`):
 * the pulled cards, and the cards that were hidden behind a topic's "Writing
 * the lesson" (`streamWait`) and are not after it. `writes`: the write states
 * before the page; `writesAfter`: the ones it brought (required: the old ones
 * passed again would hide that a wait ended). A topic it no longer waits on
 * (closed, AI off) stops hiding its course's next topics even with no lesson
 * landed.
 */
export function unseenAfterMerge(
    fresh: FeedCard[], before: FeedCard[], after: FeedCard[],
    writes: Readonly<Record<number, LessonWrite>>, writesAfter: Readonly<Record<number, LessonWrite>>,
): Set<string> {
    const out = new Set(fresh.map(c => c.key));
    const stillHidden = streamWait(after, writesAfter).hidden;
    for (const k of streamWait(before, writes).hidden) if (!stillHidden.has(k)) out.add(k);
    return out;
}

/**
 * What the home and course streams draw while a topic's first lesson is being
 * written (`lessonWrites`, by topic, from the server's `streamLessonWriter`):
 * - `slots`: the Overview standing in for that lesson, by card key, with its
 *   state. The page draws "Writing the lesson" (or why it could not be, with
 *   Try again) in its place, never the Overview with a "Got it, continue"
 *   over a lesson that does not exist yet;
 * - `hidden`: every teaching card of that course after the first such slot.
 *   A course is read in order, so its next topics wait under the lesson being
 *   written, as the topic's own page waits (`lessonPending`). Other courses
 *   and the recall round are not held back.
 * A written lesson on screen ends a topic's wait, whatever the state says.
 */
export function streamWait(cards: FeedCard[], writes: Readonly<Record<number, LessonWrite>> | null | undefined): {
    slots: Map<string, LessonWrite>;
    hidden: Set<string>;
} {
    const slots = new Map<string, LessonWrite>();
    const hidden = new Set<string>();
    if (!writes || !Object.keys(writes).length) return { slots, hidden };
    const waitingCourses = new Set<number>();
    for (const c of cards) {
        if (chapterTopicOf(c) == null) continue;
        const course = courseOf(c);
        if (course != null && waitingCourses.has(course)) { hidden.add(c.key); continue; }
        if (c.kind !== 'lesson' || !c.degraded) continue;
        const write = writes[c.nodeId];
        if (!write || hasLesson(cards, c.nodeId)) continue;
        slots.set(c.key, write);
        if (course != null) waitingCourses.add(course);
    }
    return { slots, hidden };
}

/**
 * The slot topics a pulled page is placed with (`placeCheckpoints`): on a
 * topic's own page its one topic, replaced while the page waits on it
 * (`lessonPending`); on a stream every topic drawn as "Writing the lesson"
 * (replaced), and every topic whose stand-in a lesson already replaced, so
 * the parts written after its first go with its chapter, not to the end.
 */
export function pullSlots(cards: FeedCard[], write: LessonWrite | null, writes: Readonly<Record<number, LessonWrite>>, replaced: readonly string[]): {
    slots: number[];
    replace: number[];
} {
    if (write) return { slots: [write.nodeId], replace: lessonPending(cards, write) ? [write.nodeId] : [] };
    const waiting = new Set([...streamWait(cards, writes).slots.values()].map(w => w.nodeId));
    const landed = replaced.map(k => /^read-(\d+)$/.exec(k)).filter((m): m is RegExpExecArray => !!m).map(m => Number(m[1]));
    return { slots: [...new Set([...waiting, ...landed])], replace: [...waiting] };
}

/**
 * The stream's write states a pulled page brings, as `pulledLessonWrite` does
 * for one topic: a page asked for before Try again (`retriedSince`) keeps the
 * topic's current state over its stale `failed`. The same for what comes next
 * at each course's marker (`courseNext`, by course).
 */
export function pulledLessonWrites<W extends { state: string }>(
    pulled: Readonly<Record<number, W>> | null | undefined,
    current: Readonly<Record<number, W>>,
    retriedSince: boolean,
): Record<number, W> {
    const out: Record<number, W> = {};
    for (const [id, w] of Object.entries(pulled ?? {})) {
        const keep = retriedSince && w.state === 'failed' ? current[Number(id)] : w;
        if (keep) out[Number(id)] = keep;
    }
    return out;
}

/**
 * What a page sends as held: every card on screen, plus the stand-in a landed
 * lesson replaced (`replaceStandIn`). The server reads a held `read-N` as "this
 * chapter closed over a stand-in, so what is written since still comes"
 * (composeFeed's `closedOverStandIn`); without it the question written just
 * after the lesson was refused once the checkpoint was held. The cards come last, in page order:
 * the server counts what follows a missed question (server/reask.js).
 */
export function heldKeys(cards: FeedCard[], replaced: readonly string[]): string[] {
    return [...replaced, ...cards.map(c => c.key)];
}

/** Keys a merge left out of the held cards: the stand-in a lesson replaced. */
export function replacedKeys(before: FeedCard[], after: FeedCard[]): string[] {
    const kept = new Set(after.map(c => c.key));
    return before.filter(c => !kept.has(c.key)).map(c => c.key);
}

/** The written lesson of a topic on screen (not the Overview standing in for it). */
const hasLesson = (cards: FeedCard[], nodeId: number) =>
    cards.some(c => c.kind === 'lesson' && c.nodeId === nodeId && !c.degraded);

/**
 * The topic's first lesson is being written, or failed to be, and is not on
 * screen: the page shows "Writing the lesson" (or why it could not be, with
 * Try again) instead of the stream (no "Got it, continue" over an Overview
 * with no lesson behind it, no junction, no "Writing more lessons · 0%"). A
 * topic with no Overview at all is the same wait. The state comes only on the
 * topic's own page (`composeFeed`'s `lessonWrite`). A lesson that landed ends
 * it on the same render, whatever the state still says.
 */
export function lessonPending(cards: FeedCard[], write: LessonWrite | null): boolean {
    return write != null && !hasLesson(cards, write.nodeId);
}

/**
 * The lesson state a pulled page brings. A page asked for before Try again was
 * pressed (`retriedSince`) was composed before the writer started again: its
 * `failed` is stale and would put the failure back over "Writing the lesson".
 */
export function pulledLessonWrite(pulled: LessonWrite | null | undefined, current: LessonWrite | null, retriedSince: boolean): LessonWrite | null {
    return retriedSince && pulled?.state === 'failed' ? current : (pulled ?? null);
}

/**
 * What the page pulls on: every background-writer task's state, newest
 * included. A failed burst's task stays listed for minutes as the OLDEST one,
 * and a signal read from it alone never moved while the retry wrote the lesson.
 */
export function feedGenSignal(tasks: { kind: string; status: string; progress: { percent?: number | null; message?: string | null } }[]): string {
    return tasks
        .filter(t => t.kind === 'feed')
        .map(t => `${t.status}|${t.progress.percent ?? ''}|${t.progress.message ?? ''}`)
        .join(';');
}
