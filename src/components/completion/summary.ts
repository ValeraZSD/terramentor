/**
 * What the finished-project screen SAYS — chosen once, drawn twice.
 *
 * The screen and the downloadable poster are two shapes of the same facts
 * (`certificate.ts` explains why they are not the same object), and the fastest
 * way for two shapes to start lying about one thing is to let each pick its own
 * numbers. So the picking happens here: which statistics are worth a tile, in
 * what order, what the sentence under them says, and what the caption under the
 * chart says. Both surfaces render the result and neither decides anything.
 *
 * Every rule in here is a rule about ABSENCE. A project with no cards has no
 * "cards met" tile rather than a tile reading 0; a project nobody ever answered
 * a question in has no accuracy, because 0% and "never asked" are different
 * facts and only one of them is true. That is why the tile list is built rather
 * than laid out: the grid has to hold two tiles as well as it holds six.
 */
import type { ProjectCompletion } from '../../types';

export interface SummaryStat {
    /** Stable, for keys and for the gate to name a tile without its label. */
    key: string;
    value: string;
    label: string;
}

/** Above this the tiles stop being a glance and start being a table. */
export const MAX_STATS = 6;

export interface SummaryText {
    t: (key: string, vars?: Record<string, unknown>) => string;
    num: (value: number) => string;
    /** A date, long form, in the reader's language. */
    date: (day: string) => string;
    /** A date, short form, for a chart axis. */
    shortDate: (day: string, year?: boolean) => string;
    /** Milliseconds said as "5 hr, 20 min" (`formatStudyTime`); `compact` for a tile. */
    duration: (ms: number, compact?: boolean) => string;
}

/**
 * The tiles, in priority order, capped at six.
 *
 * The order is what a person asks in: how much of the thing did I get through,
 * then how much work was that, then how well did it go. Streaks and
 * proven-topic counts come last because they are the parts a
 * learner is least likely to be able to act on.
 */
export function completionStats(data: ProjectCompletion, text: SummaryText): SummaryStat[] {
    const { t, num } = text;
    const { topics, cards } = data.work;
    const e = data.effort;
    const out: SummaryStat[] = [];
    const add = (key: string, when: boolean, value: string, label: string) => {
        if (when && out.length < MAX_STATS) out.push({ key, value, label });
    };
    // The count is topics PROVEN, not topics in the project: a course finished
    // with eleven topics skipped did not finish 48 of them, and the skipped ones
    // are named in the sentence below rather than folded into a bigger number.
    // A count of zero gets no tile.
    add('topics', topics.completed > 0, num(topics.completed), t('topics finished', { count: topics.completed }));
    add('cards', cards.met > 0, num(cards.met), t('cards met', { count: cards.met }));
    // How much work that was, in the unit a person means by it. Only what the
    // study clock counted: for a course older than the clock the label says
    // since when, or part of its time would stand there as all of it.
    if (data.time && data.time.totalMs > 0) add('time', true, text.duration(data.time.totalMs, true), sinceLabel(data, text));
    add('reviews', e.reviews > 0, num(e.reviews), t('card reviews', { count: e.reviews }));
    add('answers', e.answers > 0, num(e.answers), t('questions answered', { count: e.answers }));
    add('accuracy', e.accuracy != null, `${Math.round((e.accuracy ?? 0) * 100)}%`, t('answered correctly'));
    // No tile says again what stands beside it: every topic proven is the first
    // tile, and the days studied are in the sentence, so is a run of all of them.
    add('proven', data.mastery.proven > 0 && data.mastery.proven !== topics.completed, num(data.mastery.proven), t('topics proven', { count: data.mastery.proven }));
    add('streak', aRun(data.span), num(data.span?.longestStreak ?? 0), t('most days in a row'));
    return out;
}

/** Days in a row, when that says more than "on every one of them". */
const aRun = (span: ProjectCompletion['span']): boolean => !!span && span.longestStreak > 1 && span.longestStreak < span.calendarDays;

function sinceLabel({ time, span }: ProjectCompletion, { t, shortDate }: SummaryText): string {
    if (!time?.partial || !time.since) return t('studied');
    const sameYear = time.since.slice(0, 4) === span?.lastDay.slice(0, 4);
    return t('timed since {{date}}', { date: shortDate(time.since, !sameYear) });
}

/**
 * The sentence under the tiles: how much of the time was study, and how that sat
 * against the plan. It names no date: the ends of the chart, or of the ring, do.
 */
export function completionStory({ span, schedule }: Pick<ProjectCompletion, 'span' | 'schedule'>, text: SummaryText): string {
    const { t, num } = text;
    const out: string[] = [];
    if (span) {
        const { calendarDays, studyDays } = span;
        const values = { days: num(calendarDays), studyDays: num(studyDays) };
        out.push(calendarDays < 2 ? t('Started and finished in one day.')
            : studyDays >= calendarDays ? t('Studied on every one of {{days}} days.', values)
                : t('Studied on {{studyDays}} of {{days}} days.', values));
    }
    // Late is stated, never scolded: the date was a plan, and a plan that
    // slipped is the ordinary way a course gets finished at all.
    const early = schedule?.daysEarly ?? null;
    if (early !== null) {
        out.push(early > 0 ? t('Finished {{days}} days early.', { count: early, days: num(early) })
            : early < 0 ? t('That is {{days}} days past the date you set.', { count: -early, days: num(-early) })
                : t('Exactly on the date you set.'));
    }
    return glued(out.join(' '));
}

/** Two dates need their year when they are not both of this one. */
export const withYears = (first: string, last: string, thisYear = new Date().getFullYear()): boolean =>
    first.slice(0, 4) !== last.slice(0, 4) || Number(last.slice(0, 4)) !== thisYear;

/** A number stays on the line of the word it counts. */
export const glued = (says: string) => says.replace(/(\d) (?=\p{L})/gu, '$1\u00a0');

/** What one bar of the chart is. */
export function chartLine({ days, measure }: NonNullable<ProjectCompletion['timeline']>, { t, num }: SummaryText): string {
    if (measure === 'time') {
        return days > 1 ? t('Each bar is {{days}} days, longer for more study.', { count: days, days: num(days) }) : t('Each bar is a day, longer for more study.');
    }
    return days > 1 ? t('Each bar is {{days}} days, longer when you did more.', { count: days, days: num(days) }) : t('Each bar is a day, longer when you did more.');
}

/** The line under the chart: the busiest day, the longest run, or both. */
export function completionCaption(data: ProjectCompletion, text: SummaryText): string {
    const { t, num, shortDate } = text;
    const span = data.span;
    if (!span) return '';
    const parts: string[] = [];
    // The longest day in TIME, which is not always the busiest in things done:
    // an afternoon on one hard chapter is a long day with three things in it.
    // First when the chart above is drawn in time, so the line names its
    // tallest bar.
    const best = data.time?.bestDay;
    const longest = best && best.ms > 0 && (data.time?.studyDays ?? 0) > 1
        ? t('Longest day {{date}} — {{time}}', { date: shortDate(best.date), time: text.duration(best.ms) })
        : '';
    const timeChart = data.timeline?.measure === 'time';
    if (timeChart && longest) parts.push(longest);
    // The busiest of one day is not a fact about anything. Two days at least,
    // or the line says nothing the sentence below has not already said. Not
    // under a chart of time either: its bars are minutes, not things.
    if (!timeChart && span.bestDay.count > 0 && span.studyDays > 1) {
        // Hoisted, and it has to be: `tools/lib/i18nKeys.mjs` reads the word
        // `count` anywhere in the options object as "this key has plural forms",
        // and `span.bestDay.count` inline was enough to make it demand
        // `_one`/`_other` — forms that can never fire in English, because
        // English loads no resources and the key IS the string.
        const busiest = num(span.bestDay.count);
        parts.push(t('Busiest day {{date}} — {{done}} things done', { count: busiest, date: shortDate(span.bestDay.date), done: busiest }));
    }
    // Not when a tile above already says it: the same run twice on one card.
    if (aRun(span) && !completionStats(data, text).some(s => s.key === 'streak')) {
        parts.push(t('{{days}} days in a row at the longest', { count: span.longestStreak, days: num(span.longestStreak) }));
    }
    if (!timeChart && longest) parts.push(longest);
    return parts.join(' · ');
}

/**
 * The honest footnote, or nothing.
 *
 * A topic closed as "skipped" counts toward 100% — that is the progress rule,
 * and deliberately so — but it was not proven, and a summary that folded those
 * into "48 topics finished" would be the one number on this screen that the
 * learner knows is wrong.
 */
export function completionFootnote(data: ProjectCompletion, text: SummaryText): string {
    const { skipped } = data.work.topics;
    return skipped > 0 ? text.t('{{skipped}} topics were skipped rather than proven.', { count: skipped, skipped: text.num(skipped) }) : '';
}

/** What the first of the two buttons does, said beside them. */
export const filingNote = ({ work }: ProjectCompletion, { t }: SummaryText): string => (work.cards.total > 0
    ? t('Moving it takes its cards out of your daily reviews. You can move it back at any time.')
    : t('Moving it takes it out of your daily study. You can move it back at any time.'));

/** What was finished is the cards: every topic was skipped, or one topic holds them all (server/completionScene.js). */
export const isDeck = ({ topics, cards }: ProjectCompletion['work']): boolean =>
    cards.met > 0 && !topics.completed && (topics.total < 2 || topics.skipped === topics.total);

/** "Course complete" or "Deck complete" — a collection of cards is not a course. */
export function completionEyebrow({ work }: ProjectCompletion, text: SummaryText): string {
    const { total } = work.topics;
    return !total || (total < 2 && isDeck(work)) ? text.t('Deck complete') : text.t('Course complete');
}
