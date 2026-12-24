/**
 * Every word and number of the finished picture, chosen once: the screen and the
 * saved picture both read this and neither decides anything.
 */
import type { CompletionScene, ProjectCompletion } from '../../../types';
import { uiLocale } from '../../../utils/locale';
import { completionEyebrow, completionFootnote, completionStats, completionStory, type SummaryStat, type SummaryText } from '../summary';
import type { Built } from './build';
import { ringOf, type Ring } from './ring';
import { explain } from './words';

export interface Tale {
    eyebrow: string;
    name: string;
    finishedOn: string;
    /** The ring's own dates do not already say when it was finished. */
    undatedRing: boolean;
    stats: SummaryStat[];
    story: string;
    footnote: string;
    /** What the picture shows, a line for the land and one for the ring. */
    lines: string[];
    ring: Ring;
    /** The ring's two ends; empty when it is one closed bar. */
    from: string;
    to: string;
    /** The same two, with the year: a picture is looked at years later. */
    kept: [string, string];
}

/** Scripts whose marks above and below the letters need a taller line. */
export const tallScript = (text: string) => /[\u0900-\u0eff\u1000-\u109f\u1780-\u17ff]/.test(text);

/** `19:12` on the reader's clock. `24:00` is the end of the day, not the start of it. */
export function clockTime(time: string): string {
    const [h, m] = time.split(':').map(Number);
    return new Intl.DateTimeFormat(uiLocale(), { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })
        .format(new Date(Date.UTC(2000, 0, 1, h % 24, m)));
}

/** A day beside the ring, with its year when the course ran over a New Year. */
function ringDay(day: string, years: boolean): string {
    return new Intl.DateTimeFormat(uiLocale(), {
        day: 'numeric', month: 'short', ...(years && { year: 'numeric' }), timeZone: 'UTC',
    }).format(new Date(`${day}T00:00:00Z`));
}

export function taleOf(data: ProjectCompletion, scene: CompletionScene, { walk, plan }: Built, text: SummaryText): Tale {
    const ring = ringOf(scene);
    const years = ring.from.slice(0, 4) !== ring.to.slice(0, 4);
    const end = (v: string, year: boolean) => (ring.bars.length < 2 || !v ? '' : ring.unit === 'day' ? ringDay(v, year) : clockTime(v));
    return {
        eyebrow: completionEyebrow(data, text),
        name: data.project.name,
        finishedOn: data.span ? text.date(data.span.lastDay) : '',
        undatedRing: ring.bars.length < 2 || ring.unit !== 'day',
        stats: completionStats(data, text),
        story: completionStory(data, text),
        footnote: completionFootnote(data, text),
        lines: explain(plan, walk, ring, text, clockTime),
        ring, from: end(ring.from, years), to: end(ring.to, years), kept: [end(ring.from, true), end(ring.to, true)],
    };
}
