// "This is wrong" on one item, the client half (server/itemReports.js).
//
// A ref names the item the way the server resolves it — the client says WHICH
// item, never what it says:
//   fi:<feedItemId>        a feed row (question, lesson, paper exercise)
//   q:<uuid>               a bank question, wherever it is asked
//   card:<id>              a flashcard
//   probe:<probeId>:<i>    a placement question
//   drill:<node>:<drill>:<item>   one item of a drill
//   photo:<uuid>           a topic's photo, asked "which one is this?"
//   msg:<id>               an answer of the assistant's
//   vis:<hash>             an AI drawing, by its kind and code

import { toPlainText } from './plainMath';

/** The fixed reasons, in the order the dialog lists them. The server's REPORT_REASONS. */
export const REPORT_REASONS = ['wrong', 'unclear', 'off_topic', 'offensive', 'other'] as const;
export type ReportReason = typeof REPORT_REASONS[number];

export const REPORT_NOTE_MAX = 1000;

/** Where a report was sent from: the server's closed REPORT_SURFACES. */
export type ReportSurface =
    | 'feed' | 'quiz' | 'mastery_check' | 'placement' | 'drill' | 'review' | 'lesson' | 'paper' | 'topic' | 'assistant' | 'mock' | 'sight';

export type ReportKind = 'question' | 'lesson' | 'paper' | 'card' | 'drill' | 'probe' | 'photo' | 'answer' | 'visual';

export interface ItemReport {
    id: number;
    ref: string;
    kind: ReportKind;
    nodeId: number | null;
    projectId: number | null;
    reason: ReportReason;
    note: string | null;
    surface: ReportSurface | null;
    createdAt: string;
    undoneAt: string | null;
    /** The item as it was when reported. */
    item: Record<string, unknown> | null;
    /** The learner's own card: offered for editing instead of a rewrite. */
    editable: boolean;
    canRewrite: boolean;
    rewrite: { state: 'requested' | 'running' | 'done' | 'failed' | 'edited'; at?: string; taskId?: string } | null;
}

/** A model wrote the item (`writtenBy`, server/itemReports.js); `model` null when its row predates the stamp. */
export interface WrittenBy {
    model: string | null;
}

export interface ItemReportTarget {
    ref: string;
    kind: ReportKind;
    nodeId: number | null;
    projectId: number | null;
    item: Record<string, unknown> | null;
    report: ItemReport | null;
    canRewrite: boolean;
    editable: boolean;
}

/** The copy of a report for whoever runs the deployment: this and nothing else. */
export interface SentReport {
    /** One per dialog or prepared report: a second try of a send whose answer was lost is the same report. */
    id: string;
    kind: ReportKind;
    reason: ReportReason;
    note: string | null;
    /** The item as the notice shows it being sent. */
    text: string;
    /** The model that wrote it, where its row says. */
    model: string | null;
}

/** A drawing has no row of its own, so its report brings its code (`visualRef`). */
export interface ReportedVisual { kind: string; code: string; nodeId?: number; messageId?: number }

const SENT_TEXT_MAX = 20_000;

/**
 * The item in words, for `SentReport.text`. `withKey`: its answer is already on
 * the learner's screen. Before that the text leaves it out, because the notice
 * shows the text.
 */
export function reportText(target: Pick<ItemReportTarget, 'kind' | 'item'>, withKey: boolean): string {
    const item = target.item ?? {};
    const text = (k: string) => (typeof item[k] === 'string' ? (item[k] as string).trim() : '');
    const key = (k: string) => (withKey ? text(k) : '');
    const options = Array.isArray(item.options) ? item.options.filter(o => typeof o === 'string').map(o => `- ${o}`).join('\n') : '';
    const parts: Partial<Record<ReportKind, string[]>> = {
        card: [text('front'), key('back')],
        drill: [text('prompt'), key('answer')],
        lesson: [text('text')],
        answer: [text('text')],
        paper: [text('brief')],
        visual: [text('kind'), text('code')],
        photo: [text('topic'), key('subject')],
    };
    return (parts[target.kind] ?? [text('question'), options, key('correct_answer'), key('explanation')])
        .filter(Boolean).join('\n\n').slice(0, SENT_TEXT_MAX);
}

/**
 * One text of an item as a line to read in a quote: no Markdown or math marks,
 * a code block as an ellipsis. Inline code keeps its letters (`__init__`). A
 * line's own `>`, `-`, `+` or number stays: "> 5 V" and "- 5" mean something.
 */
export function quoteLine(text: string): string {
    // Each piece of inline code waits behind a character the text does not hold.
    let held = 0xe100;
    while (text.includes(String.fromCharCode(held))) held += 1;
    const mark = String.fromCharCode(held);
    const code: string[] = [];
    const words = text
        .replace(/```[\s\S]*?```/g, '…')
        .replace(/(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\])|^[ \t]*(?:#{1,6}|\*)[ \t]+/gm, '$1')
        .replace(/`([^`\n]+)`/g, (_, c: string) => { code.push(c); return mark; });
    return toPlainText(words).split(mark).map((part, i) => part + (code[i] ?? '')).join('');
}

const REF = /^(?:fi:\d{1,12}|q:[A-Za-z0-9-]{8,64}|photo:[A-Za-z0-9-]{8,64}|card:\d{1,12}|probe:\d{1,12}:\d{1,3}|drill:\d{1,12}:(?:f[0-9a-f]{8}|cards):(?:i[0-9a-f]{8}|c\d{1,12})|msg:\d{1,12}|vis:[0-9a-f]{8}-[0-9a-z]{1,6})$/;

/** Is this a ref the server can resolve? The same shapes as `parseRef` there. */
export function isItemRef(ref: unknown): ref is string {
    return typeof ref === 'string' && REF.test(ref.trim());
}

/** A bank question by its uuid, else the feed row it was served from. */
export function questionRef(q: { uuid?: string | null } | null | undefined, feedItemId?: number | null): string | null {
    if (q?.uuid && isItemRef(`q:${q.uuid}`)) return `q:${q.uuid}`;
    if (Number.isInteger(feedItemId) && (feedItemId as number) > 0) return `fi:${feedItemId}`;
    return null;
}

export const feedRowRef = (feedItemId: number | null | undefined): string | null =>
    Number.isInteger(feedItemId) && (feedItemId as number) > 0 ? `fi:${feedItemId}` : null;

export const cardRef = (cardId: number | null | undefined): string | null =>
    Number.isInteger(cardId) && (cardId as number) > 0 ? `card:${cardId}` : null;

export const probeRef = (probeId: number | null | undefined, index: number): string | null =>
    Number.isInteger(probeId) && Number.isInteger(index) ? `probe:${probeId}:${index}` : null;

export const photoRef = (uuid: string | null | undefined): string | null =>
    uuid && isItemRef(`photo:${uuid}`) ? `photo:${uuid}` : null;

/** An answer of the assistant's, once it is stored (a live one has a negative id). */
export const answerRef = (messageId: number | null | undefined): string | null =>
    Number.isInteger(messageId) && (messageId as number) > 0 ? `msg:${messageId}` : null;

/** A drawing by its kind and code: the server's `visualKey` (FNV-1a over both, and the code's length). */
export function visualRef(kind: string, code: string): string {
    const s = `${kind}\u0000${code}`;
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return `vis:${h.toString(16).padStart(8, '0')}-${code.length.toString(36)}`;
}

/** A flashcard on a review screen. One made from a topic's photo is reported as that photo:
 *  "wrong" is about the picture, which leaves practice with the card (server/itemReports.js). */
export const flashcardRef = (card: { id: number; photo_uuid?: string | null } | null | undefined): string | null =>
    photoRef(card?.photo_uuid) || cardRef(card?.id);

export const drillRef = (nodeId: number | null | undefined, drillKey: string | null | undefined, itemKey: string): string | null => {
    const ref = `drill:${nodeId}:${drillKey}:${itemKey}`;
    return isItemRef(ref) ? ref : null;
};

/**
 * What the item on the learner's screen was, for the assistant: its ref and
 * what the screen showed (their answer, right or wrong). The server reads the
 * item's own text; nothing else here is quoted to the model as fact.
 */
export interface ScreenItem {
    ref: string;
    answer?: string;
    correct?: boolean;
    /** Whether the item's key is on the screen (a card turned over, a drill
     *  item's feedback). Until it is, or an answer is, the server keeps the key
     *  from the assistant. */
    keyShown?: boolean;
    /** Set by an open mock exam's own listing, whose questions the server
     *  keeps keyless whatever else the entry says; the same question listed
     *  by a quiz or the feed is not held back. */
    surface?: 'mock';
}

/**
 * Where a flashcard in the feed stands. `feedDone` is the feed's own mark and
 * outlives the card (leaving the feed and coming back mounts it again with
 * nothing local); `rated` and `setAsideHere` are this mount's: a rating made
 * here, and a report seen holding the card here. `holds` is a report standing
 * on it that is not settled by an edit.
 *
 * A card the feed marked done is done, so a rated card never offers its
 * ratings twice; the one exception is a card this mount set aside for a
 * report that no longer holds (undone, or the learner fixed their card),
 * which is open to rate until it is rated. A report filed from the assistant
 * never marks the feed, so a holding report shuts the ratings by itself:
 * `locked` is what the rating buttons and the flip go by.
 */
export function feedCardLock({ feedDone, rated, holds, deleted, setAsideHere }: {
    feedDone: boolean; rated: boolean; holds: boolean; deleted: boolean; setAsideHere: boolean;
}): { done: boolean; locked: boolean } {
    const done = feedDone && (!setAsideHere || rated || holds || deleted);
    return { done, locked: done || holds || deleted };
}
