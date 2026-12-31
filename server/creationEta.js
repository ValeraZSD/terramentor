/**
 * Where an AI project creation run is, and how long it has left.
 *
 * Pure: no database, no clock of its own (every method takes `now`), so
 * `tools/generation-eta-gates.mjs` gates it without a server.
 *
 * TIME IS COUNTED IN CALLS. A run is a recipe of model calls whose counts become
 * known as it goes and whose durations differ by an order of magnitude: the phase
 * list, each phase's sections, each section's topics (or one batched call per
 * phase), each topic's link hunt (a web search plus two calls). Time left is Σ
 * (calls of each kind still to make) × (how long that kind takes), measured in
 * THIS run once it has timed one, seeded from earlier runs (`creation_avg_ms_*`,
 * durationAverages.js) until then.
 *
 * `snapshot().etaMs` is null until the shape is known (phase count, one phase's
 * sections, one section's topics) and every kind still to run has an average. The
 * client says 'estimating' for a null. It jumps from call to call, so what a
 * person is shown is `snapshot().left`, which follows it (timeLeft.js).
 *
 * Vocabulary: a PHASE is a top-level section, a SECTION is a node with children,
 * a TOPIC is a leaf. Server names: category / element / sub-element.
 */

import { aboutTopics, follow } from './timeLeft.js';

/** Every kind of timed call, in pipeline order. */
export const CREATION_OPS = ['thinking', 'summary', 'phases', 'sections', 'topics_batch', 'topics', 'links'];

/** The settings key a kind's rolling average lives under. */
export const avgSettingKey = (kind) => `creation_avg_ms_${kind}`;

/**
 * The stages a person sees, in order. `queued` exists only while the run waits
 * for a free model slot; `done` is the finish line.
 */
export const CREATION_STAGES = ['queued', 'think', 'prepare', 'outline', 'build', 'done'];

/** The batched topics call covers a phase of this many sections (server/routes/createProject.js). */
export const BATCH_MIN = 2;
export const BATCH_MAX = 10;
const batches = (sections) => sections >= BATCH_MIN && sections <= BATCH_MAX;

/**
 * Which stage a pipeline phase belongs to. An UNKNOWN phase keeps the stage the
 * run is in, so a new early step cannot throw the stepper back or forward.
 */
export function stageOf(phase, prev = 'think') {
    switch (phase) {
        case 'queued': return 'queued';
        case 'sizing':
        case 'sized':
        case 'thinking':
        case 'thinking_done': return 'think';
        // A short course is written in one call (courseShape.js).
        case 'writing_topics':
        case 'topics_written': return 'build';
        case 'init':
        case 'summary': return 'prepare';
        case 'generating_categories':
        case 'categories_generated': return 'outline';
        case 'generating_elements':
        case 'elements_generated':
        case 'generating_sub_elements':
        case 'sub_elements_batched':
        case 'sub_elements_generated':
        case 'finding_resources':
        case 'resources_saved': return 'build';
        case 'complete': return 'done';
        default: return prev;
    }
}

/**
 * The timed call a frame ANNOUNCES, or null. The route announces before
 * calling; without this the snapshot has no call in flight, the floor equals
 * the estimate, and the client's countdown stands still for the whole call.
 */
export function callAnnouncedBy(frame) {
    switch (frame?.phase) {
        case 'summary': return typeof frame.summary === 'string' ? null : 'summary';
        case 'generating_categories': return 'phases';
        case 'generating_elements': return 'sections';
        case 'generating_sub_elements': return frame.currentElement ? 'topics' : 'topics_batch';
        case 'finding_resources': return 'links';
        default: return null;
    }
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** The newest calls of a kind that say how long the next will take. */
const RECENT_CALLS = 20;
/**
 * Without a remembered time, this many calls of a kind are timed before a number
 * is shown that multiplies them: one quick topic promised 11 minutes of 17.
 */
const ENOUGH_CALLS = 3;
/** ...unless hardly any are left to multiply. */
const FEW_LEFT = 5;
/** A call this many times the middle one hung; it does not say the rest will. */
const HUNG = 3;
/**
 * How long a call of one kind takes: the mean of the newest ones, a call that
 * hung counted as `HUNG` times the middle one. The mean is multiplied by every
 * call still to make, so one topic of five minutes would add an hour.
 */
export function typicalMs(durations) {
    const recent = durations.slice(-RECENT_CALLS);
    if (recent.length < 3) return mean(recent);
    const most = HUNG * [...recent].sort((a, b) => a - b)[recent.length >> 1];
    return mean(recent.map(ms => Math.min(ms, most)));
}

/**
 * The calls still to make, per kind, and the topics still to write.
 *
 * `shape.phases` is null before the phase list exists, else one entry per
 * phase: `{ sections: null | [{ topics: null | number, done: number }], batchTried }`.
 * `ratios` are the means this run has observed; a null ratio means that part
 * of the shape cannot be estimated yet, and `complete` says so.
 */
export function remainingOps(shape, { curate }) {
    const ops = Object.fromEntries(CREATION_OPS.map(k => [k, 0]));
    if (!shape.phases) return { ops, topicsLeft: null, topicsKnown: 0, complete: false };

    const knownSections = shape.phases.filter(p => p.sections).map(p => p.sections.length);
    const knownTopics = shape.phases.flatMap(p => (p.sections || []).filter(s => s.topics != null).map(s => s.topics));
    const sectionsPerPhase = mean(knownSections);
    const topicsPerSection = mean(knownTopics);

    let topicsLeft = 0;
    let topicsKnown = 0;
    let complete = true;
    for (const phase of shape.phases) {
        if (!phase.sections) {
            ops.sections += 1;
            if (sectionsPerPhase == null || topicsPerSection == null) { complete = false; continue; }
            const s = Math.max(1, Math.round(sectionsPerPhase));
            if (batches(s)) ops.topics_batch += 1; else ops.topics += s;
            topicsLeft += sectionsPerPhase * topicsPerSection;
            continue;
        }
        const n = phase.sections.length;
        const batchPending = !phase.batchTried && batches(n);
        if (batchPending) ops.topics_batch += 1;
        for (const section of phase.sections) {
            if (section.topics == null) {
                if (!batchPending) ops.topics += 1;
                if (topicsPerSection == null) { complete = false; continue; }
                topicsLeft += topicsPerSection;
            } else {
                topicsKnown += section.topics;
                topicsLeft += Math.max(0, section.topics - section.done);
            }
        }
    }
    topicsLeft = Math.round(topicsLeft);
    if (curate) ops.links = topicsLeft;
    return { ops, topicsLeft: complete ? topicsLeft : null, topicsKnown, complete };
}

/**
 * Milliseconds for a set of remaining calls, or null when any kind that still
 * has calls to make has no average — never a guess filled in with zero.
 */
export function etaForOps(ops, averages) {
    let total = 0;
    for (const kind of CREATION_OPS) {
        const n = ops[kind] || 0;
        if (n <= 0) continue;
        const avg = averages[kind];
        if (!(avg > 0)) return null;
        total += n * avg;
    }
    return Math.round(total);
}

/**
 * One run's tracker. The create route drives it (`begin`/`end` around each
 * timed call, `*Planned` as the shape arrives, `topicDone` per leaf) and folds
 * `snapshot(now)` into every frame it sends.
 */
export function createCreationTracker({ seeds = {}, curate = true, carriedOn = false } = {}) {
    const durations = Object.fromEntries(CREATION_OPS.map(k => [k, []]));
    const shape = { phases: null };
    let current = null;            // { kind, startedAt }
    let stage = null;
    const stageTimes = {};         // stage → { start, end }
    let phaseIndex = null;
    let topicsDone = 0;
    let activeMs = 0;              // time spent working (not waiting for a slot)
    let activeSince = null;
    let pausedAt = null;           // since when the run waits for the learner
    let left = null;               // what the screen shows (timeLeft.js)
    let about = null;
    let share = 0;                 // of the topics, written; never goes back

    const averages = () => {
        const out = {};
        for (const kind of CREATION_OPS) {
            const mine = typicalMs(durations[kind]);
            out[kind] = mine ?? (seeds[kind] > 0 ? seeds[kind] : null);
        }
        return out;
    };

    const tracker = {
        /** Move to the stage this phase belongs to; stamps the stage clock. */
        phase(phaseName, at) {
            if (pausedAt != null) return stage;
            const next = stageOf(phaseName, stage ?? 'think');
            if (next === stage) return stage;
            if (stage && stageTimes[stage] && stageTimes[stage].end == null) stageTimes[stage].end = at;
            // A queued run's clock starts when it gets its slot, not when it was asked for.
            if (stage === 'queued' || stage == null) {
                if (next !== 'queued' && activeSince == null) activeSince = at;
            }
            if (next === 'queued') {
                if (activeSince != null) { activeMs += at - activeSince; activeSince = null; }
            }
            stage = next;
            if (!stageTimes[next]) stageTimes[next] = { start: at, end: next === 'done' ? at : null };
            return stage;
        },
        /** The run waits for the learner, and then for a slot: no work, and no part of its stage. */
        pause(at) {
            pausedAt = at;
            if (activeSince != null) { activeMs += at - activeSince; activeSince = null; }
            if (stageTimes[stage]) stageTimes[stage].end = at;
        },
        resume(at) {
            if (pausedAt == null) return;
            if (stageTimes[stage]) stageTimes[stage] = { start: stageTimes[stage].start + at - pausedAt, end: null };
            activeSince = at;
            pausedAt = null;
        },
        begin(kind, at) {
            current = { kind, startedAt: at };
        },
        /** Close the current call; returns its duration (ms) or null when it did not match. */
        end(kind, at) {
            if (!current || current.kind !== kind) return null;
            const ms = Math.max(0, at - current.startedAt);
            durations[kind].push(ms);
            current = null;
            return ms;
        },
        /** Drop the current call without timing it (an abort, a failure). */
        abandon() { current = null; },
        /**
         * Start the stage clocks over, keeping the queue wait: a short course
         * that fell back to phases must not keep the failed attempt's times.
         */
        restartStages() {
            for (const key of Object.keys(stageTimes)) if (key !== 'queued') delete stageTimes[key];
            stage = null;
            current = null;
            left = null;
        },
        phasesPlanned(n) {
            shape.phases = Array.from({ length: Math.max(0, n) }, () => ({ sections: null, batchTried: false }));
        },
        phaseStarted(i) { phaseIndex = i; },
        sectionsPlanned(i, n) {
            const p = shape.phases?.[i];
            if (p) p.sections = Array.from({ length: Math.max(0, n) }, () => ({ topics: null, done: 0 }));
        },
        batchTried(i) {
            const p = shape.phases?.[i];
            if (p) p.batchTried = true;
        },
        topicsPlanned(i, j, n) {
            const s = shape.phases?.[i]?.sections?.[j];
            if (s) s.topics = Math.max(0, n);
        },
        topicDone(i, j) {
            const s = shape.phases?.[i]?.sections?.[j];
            if (s) s.done = Math.min(s.topics ?? Infinity, s.done + 1);
            topicsDone += 1;
        },
        /**
         * Everything a frame carries about where the run is and what is left.
         *
         * `commit: false` is for a page that only asks. The number shown moves
         * when a frame goes out, for every page at once: moved by one page's
         * question, a rise and its reason would be over before the others hear.
         */
        snapshot(at, { commit = true } = {}) {
            const { ops, topicsLeft, topicsKnown, complete } = remainingOps(shape, { curate });
            const avg = averages();
            let etaMs = null;
            let etaFloorMs = null;
            if (shape.phases && complete && stage !== 'done') {
                const total = etaForOps(ops, avg);
                if (total != null) {
                    // The call in flight is one of the remaining ones: what is
                    // left of it is its average minus the time it has already
                    // run, never less than nothing — and the floor is the rest,
                    // which the client's countdown may not dip under.
                    const curAvg = current ? (avg[current.kind] ?? 0) : 0;
                    const inCurrent = current ? Math.min(curAvg, Math.max(0, at - current.startedAt)) : 0;
                    etaMs = Math.max(0, Math.round(total - inCurrent));
                    etaFloorMs = Math.max(0, Math.round(total - curAvg));
                }
            }
            const active = activeMs + (activeSince != null ? at - activeSince : 0);
            const topicsTotal = topicsLeft == null ? null : topicsDone + topicsLeft;
            const topicsExact = !!shape.phases && shape.phases.every(p => p.sections && p.sections.every(s => s.topics != null));
            if (commit) {
                const settled = left != null || CREATION_OPS.every(k => (ops[k] || 0) <= FEW_LEFT || seeds[k] > 0 || durations[k].length >= ENOUGH_CALLS);
                left = follow(left, { at, etaMs: settled ? etaMs : null, floorMs: etaFloorMs, topics: topicsTotal });
                about = aboutTopics(about, { total: topicsTotal, exact: topicsExact, done: topicsDone });
                if (about) share = Math.max(share, Math.min(1, topicsDone / Math.max(1, about.n)));
            }
            return {
                stage,
                stageTimes: JSON.parse(JSON.stringify(stageTimes)),
                phases: shape.phases ? shape.phases.length : null,
                phaseIndex,
                topicsDone,
                topicsKnown,
                // Written + still to write; an estimate while any part is unplanned.
                topicsTotal,
                topicsExact,
                // The number of topics to say: rounded and calm until it is exact.
                topicsAbout: about,
                linksOn: !!curate,
                etaMs,
                etaFloorMs,
                // What a person is shown: `leftAt(left, now)` and its reason.
                left,
                // Whether every average behind the estimate is this run's own.
                etaMeasured: etaMs != null && CREATION_OPS.every(k => (ops[k] || 0) === 0 || durations[k].length > 0),
                // How far the bar is. More topics than expected hold it; it never goes back.
                share: about ? share : null,
                activeMs: Math.round(active),
                paused: pausedAt != null,
                // A course begun by an earlier run: `activeMs` is not what it took.
                carriedOn,
                at,
            };
        },
    };
    return tracker;
}
