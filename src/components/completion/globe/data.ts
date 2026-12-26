/**
 * What the server and the atlas say about a finished course, as the globe reads
 * it: the walk in finishing order, the outline, and the library's map.
 */
import { api } from '../../../api';
import type { AtlasData, CompletionScene, ProjectCompletion } from '../../../types';
import { courseHues } from '../../atlas/atlasColors';
import { countryColor } from '../../atlas/cityLook';
import { capPoint, tangentBasis, topicOffset, unit3 } from '../../atlas/globeProjection';
import { isDeck } from '../summary';
import type { Built, Job } from './build';
import { sum } from './sphere';
import { LEAST_ON_MAP, type Region, type Step, type Walk } from './types';
import type { Outline } from './world';

/** Fields small enough to count, few enough to see. */
const MOST_FIELDS = 64;
const HANDFULS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];

const DAY_MS = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);

/** A deck has no topics: a field is a handful of cards, a country a week or a longer stretch of the deck. */
function deckWalk(cards: NonNullable<CompletionScene['cards']>): { walk: Walk; outline: Outline } {
    const total = sum(cards.map(c => c.n));
    const cardsPerField = HANDFULS.find(p => total / p <= MOST_FIELDS) ?? Math.ceil(total / MOST_FIELDS);
    const dated = cards.filter(c => c.day).map(c => c.day!);
    const first = dated[0];
    const stretch = first ? Math.max(7, Math.ceil((daysBetween(first, dated[dated.length - 1]) + 1) / 7)) : 7;
    const steps: Step[] = [];
    let q = 0;
    let through = cards[0]?.n ?? 0;
    for (let met = 0; met < total; met += cardsPerField) {
        const last = Math.min(total, met + cardsPerField);
        while (through < last) through += cards[++q].n;
        const { day } = cards[q];
        steps.push({
            id: steps.length + 1, title: '', section: null,
            sectionId: day ? Math.floor(daysBetween(first, day) / stretch) : 0,
            day, ms: null, counts: last - met, at: null,
        });
    }
    return {
        walk: { deck: true, steps, skipped: [], headings: [], cardsPerField },
        outline: steps.map(s => ({ id: s.id, section: s.sectionId })),
    };
}

/** The course as a walk, or null when nothing in it was finished. */
export function walkOf(scene: CompletionScene): { walk: Walk; outline: Outline } | null {
    if (scene.cards) return scene.cards.length ? deckWalk(scene.cards) : null;
    const steps = scene.topics.filter(t => !t.skipped).map((t): Step => ({
        id: t.id, title: t.title, section: t.section, sectionId: t.sectionId, day: t.day, ms: t.ms, counts: 1, at: null,
    }));
    if (!steps.length) return null;
    return {
        walk: { deck: false, steps, skipped: scene.topics.filter(t => t.skipped).map(t => t.id), headings: scene.headings, cardsPerField: 1 },
        outline: [...scene.topics].sort((a, b) => a.order - b.order).map(t => ({ id: t.id, section: t.sectionId })),
    };
}

/** The library's countries where Terra puts them, in the colours it gives them. */
export function regionsOf({ regions }: AtlasData, projectId: number): Region[] {
    const hues = courseHues(regions.flatMap(r => r.projects.map(p => ({ id: p.id, color: p.color }))));
    return regions.map(region => {
        const u = unit3(region.u);
        const [e1, e2] = tangentBasis(u);
        const ground = (dark: boolean) => countryColor(region, 'course', hues, '', dark);
        return {
            id: region.id, u, cap: region.cap,
            topics: region.topics.map(topic => {
                const [ox, oy] = topicOffset(region, topic);
                return { id: topic.id, u: capPoint(u, e1, e2, ox, oy, region.cap) };
            }),
            ground: { light: ground(false), dark: ground(true) },
            others: region.topics.some(t => t.projectId !== projectId),
        };
    });
}

export interface GlobeData extends Built { scene: CompletionScene }

/** Everything the globe needs, or a rejection: then the plain summary is shown. */
export async function globeData(data: ProjectCompletion, brief: boolean, signal: AbortSignal): Promise<GlobeData> {
    signal.throwIfAborted();
    const id = data.project.id;
    // The three things it waits for start together: the map is not asked for only
    // after the course has answered, nor the worker's code only after the map.
    const worker = new Worker(new URL('./globeWorker.ts', import.meta.url), { type: 'module' });
    // Nothing is waited for once the worker is broken or the screen is gone.
    const over = new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        worker.onerror = () => reject(new Error('the globe could not be worked out'));
    });
    const gather = async (): Promise<GlobeData> => {
        const asked = api.getCompletionScene(id);
        // Finishing a topic makes the server work the map out again, seconds for a
        // large library. A map that is late or cannot be had is no reason to show
        // another planet: the course would have a different one every time.
        // A topic closed by its cards is walked, and is not among the completed ones.
        const { total, skipped } = data.work.topics;
        const mapped = isDeck(data.work) || total - skipped < LEAST_ON_MAP ? null : api.getAtlas();
        mapped?.catch(() => { });
        const scene = await asked;
        const course = walkOf(scene);
        if (!course) throw new Error('nothing of this course was finished');
        const map = course.walk.deck ? null : await mapped;
        const regions = map?.available ? regionsOf(map, id) : null;
        const built = await new Promise<Built>((resolve, reject) => {
            worker.onmessage = ({ data: said }: MessageEvent<{ built?: Built; error?: string }>) =>
                (said.built ? resolve(said.built) : reject(new Error(said.error)));
            worker.postMessage({ ...course, regions, brief } satisfies Job);
        });
        return { scene, ...built };
    };
    try {
        return await Promise.race([over, gather()]);
    } finally {
        worker.terminate();
    }
}
