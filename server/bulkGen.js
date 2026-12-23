/**
 * Bulk study-material generation: mastery checks and flashcards, many topics at once.
 *
 * It runs on its own serial promise chain, not the tasks.js FIFO, and checks
 * tasks.interactiveActive before every model call, so a tutor reply never queues
 * behind a batch.
 * Each topic's material is committed as soon as it is generated, so cancelling or a
 * model dying leaves everything done so far.
 * A failed topic is recorded with its reason and the run moves on; the result is a
 * report, not an exception.
 * Only one job runs at a time; a second request is refused.
 */
import db from './database.js';
import { getAISettings, withAnswerScope } from './ai.js';
import { generateMaterial } from './studyMaterial.js';
import { WORK_LEAF, WAITING_CONTAINER } from './today.js';
import { refreshTopicDates } from './topicDates.js';
import { MIN_GATE_QUESTIONS } from './mastery.js';
import * as tasks from './tasks.js';
import { readAverageMs, recordAverageMs } from './durationAverages.js';
import { KeyedError, publicBody } from './clientError.js';

/** How often a paused job re-checks for interactive work. */
const YIELD_POLL_MS = 5000;
/** A cap so a mis-click can't queue a thousand model calls. */
export const MAX_BULK_NODES = 60;

/**
 * The two kinds of material worth making ahead of time.
 *
 * `mastery_check` is a node's saved questions: the gate (`MasteryGateModal`)
 * reads every non-ghost question the node has and only generates when it finds
 * none, so generating them pre-loads the gate. The gate needs
 * `MIN_GATE_QUESTIONS` to count as an assessment at all.
 */
export const BULK_KINDS = ['mastery_check', 'flashcards'];

/** `quiz` from older clients means the same rows. */
export function normalizeKind(kind) {
    return kind === 'quiz' ? 'mastery_check' : kind;
}

/** Setting keys for the rolling average duration of a call, per kind. */
const AVG_SETTING = { mastery_check: 'bulk_avg_ms_mastery_check', flashcards: 'bulk_avg_ms_flashcards' };
/** Fallback until that kind has been timed here. */
const AVG_FALLBACK_MS = { mastery_check: 75000, flashcards: 35000 };

/**
 * Milliseconds a call of each kind takes on this machine, or a shipped guess for
 * a kind never run here.
 *
 * It seeds a live run's ETA before that run has timed a call. It is not served
 * to the dialog: a job that pauses for the tutor cannot keep a wall-clock
 * promise made before it starts.
 */
export function bulkEstimates() {
    const out = {};
    for (const kind of BULK_KINDS) {
        out[kind] = readAverageMs(AVG_SETTING[kind]) ?? AVG_FALLBACK_MS[kind];
    }
    return out;
}

/** Rolling average, weighted toward recent runs (`durationAverages.js`). */
function recordDuration(kind, ms) {
    recordAverageMs(AVG_SETTING[kind], ms);
}

/**
 * Does this topic still need work of this kind?
 *
 * Coverage is counted in questions, against `MIN_GATE_QUESTIONS` (the bar the gate
 * uses), not by whether a quiz row exists.
 */
export function needsKind(candidate, kind) {
    return kind === 'mastery_check'
        ? candidate.questions < MIN_GATE_QUESTIONS
        : candidate.flashcards === 0;
}

let job = null;
let chain = Promise.resolve();

/**
 * Leaves of a project that bulk generation may target, with what they already
 * have. Notes are excluded; completed topics are included, since they are good
 * material for revision cards.
 */
export function bulkCandidates(projectId) {
    refreshTopicDates();
    const rows = db.prepare(`
        SELECT n.id, n.title, n.status, n.parent_id, n.position, n.scheduled_end
        FROM plan_nodes n
        WHERE n.project_id = ? AND ${WORK_LEAF} AND NOT ${WAITING_CONTAINER}
        ORDER BY n.position ASC, n.id ASC
    `).all(projectId);

    const quizCounts = new Map(db.prepare(`
        SELECT q.node_id AS id, COUNT(*) AS c FROM live_quizzes q
        JOIN live_nodes n ON n.id = q.node_id WHERE n.project_id = ? GROUP BY q.node_id
    `).all(projectId).map(r => [r.id, r.c]));

    // Counts every non-ghost question the node owns, as the mastery check does.
    // Ghosts belong to other topics, so counting them would overstate coverage.
    const questionCounts = new Map(db.prepare(`
        SELECT q.node_id AS id, COUNT(*) AS c
        FROM live_quizzes q
        JOIN live_nodes n ON n.id = q.node_id
        JOIN json_each(q.questions) je
        WHERE n.project_id = ?
          AND COALESCE(json_extract(je.value, '$.isGhost'), 0) = 0
        GROUP BY q.node_id
    `).all(projectId).map(r => [r.id, r.c]));
    const cardCounts = new Map(db.prepare(`
        SELECT f.node_id AS id, COUNT(*) AS c FROM live_flashcards f
        JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ? AND f.photo_uuid IS NULL AND f.covers IS NULL /* cards that ask with a picture do not cover the topic's text */ GROUP BY f.node_id
    `).all(projectId).map(r => [r.id, r.c]));

    // The ancestor path ("Phase 2 › Recursion"), since leaf titles alone often
    // repeat.
    const titleById = new Map(db.prepare('SELECT id, title, parent_id FROM live_nodes nodes WHERE project_id = ?')
        .all(projectId).map(r => [r.id, r]));
    const pathOf = (node) => {
        const parts = [];
        let cur = titleById.get(node.parent_id);
        let guard = 0;
        while (cur && guard++ < 12) {
            parts.unshift(cur.title);
            cur = titleById.get(cur.parent_id);
        }
        return parts.join(' › ');
    };

    return rows.map(n => {
        const questions = questionCounts.get(n.id) || 0;
        return {
            nodeId: n.id,
            title: n.title,
            path: pathOf(n),
            /** Top-level section, so the picker can group by something a learner recognises. */
            section: pathOf(n).split(' › ')[0] || '',
            status: n.status,
            scheduledEnd: n.scheduled_end,
            quizzes: quizCounts.get(n.id) || 0,
            questions,
            /** Enough of its own questions to be a real assessment, not a taster. */
            gateReady: questions >= MIN_GATE_QUESTIONS,
            flashcards: cardCounts.get(n.id) || 0,
        };
    });
}

/** Public view of the running job — what the dialog and the dock render. */
export function bulkStatus() {
    if (!job) return null;
    return {
        id: job.id,
        projectId: job.projectId,
        kinds: job.kinds,
        total: job.total,
        done: job.done,
        failed: job.failures.length,
        skipped: job.skipped,
        current: job.current,
        waiting: job.waiting,
        etaMs: job.eta(),
        status: job.status,
        failures: job.failures.slice(0, 20),
        startedAt: job.startedAt,
        finishedAt: job.finishedAt,
    };
}

export function cancelBulk() {
    if (!job || job.status !== 'running') return false;
    job.cancelled = true;
    job.controller.abort();
    return true;
}

/** Pause while any task that is not bulk runs or waits. Resolves when it's our turn. */
async function waitForModel(j) {
    if (!tasks.interactiveActive(['bulk'])) return;
    j.waiting = true;
    j.handle?.update({ message: 'Paused until other work is done', messageKey: 'Paused until other work is done', percent: j.percent() });
    while (tasks.interactiveActive(['bulk']) && !j.cancelled) {
        await new Promise(r => setTimeout(r, YIELD_POLL_MS));
    }
    j.waiting = false;
}

/**
 * Start a bulk run. Returns the job status immediately — the work happens on
 * the chain. Throws only for a request that cannot be started at all (AI off,
 * a job already running, nothing to do).
 */
export function startBulk({ projectId, nodeIds, kinds, questionCount = 5, cardCount = 8, skipExisting = true }) {
    if (job && job.status === 'running') {
        const err = new KeyedError('A bulk generation is already running. Wait for it or cancel it first.');
        err.status = 409;
        throw err;
    }
    const settings = getAISettings();
    if (!settings.enabled || !settings.model) {
        const err = new KeyedError('AI is off or no model is selected.');
        err.status = 400;
        throw err;
    }
    const asked = (Array.isArray(kinds) ? kinds : []).map(normalizeKind);
    const wanted = BULK_KINDS.filter(k => asked.includes(k));
    if (!wanted.length) {
        const err = new KeyedError('Pick at least one of: mastery check, flashcards.');
        err.status = 400;
        throw err;
    }

    // Resolve ids against the project's real leaves, so a stale or foreign id
    // never queues work.
    const candidates = new Map(bulkCandidates(projectId).map(c => [c.nodeId, c]));
    const targets = [];
    let skipped = 0;
    for (const id of nodeIds.slice(0, MAX_BULK_NODES)) {
        const c = candidates.get(Number(id));
        if (!c) continue;
        const todo = wanted.filter(k => !skipExisting || needsKind(c, k));
        if (!todo.length) { skipped++; continue; }
        targets.push({ ...c, todo });
    }
    if (!targets.length) {
        const err = new Error(skipped
            ? 'Every topic you picked already has this material. Untick "Only what is missing" to add more.'
            : 'None of those topics could be found in this project.');
        err.status = 400;
        throw err;
    }

    const project = db.prepare('SELECT name, color FROM live_projects projects WHERE id = ?').get(projectId);
    const controller = new AbortController();
    job = {
        id: `bulk-${Date.now()}`,
        projectId,
        kinds: wanted,
        targets,
        // The floor is MIN_GATE_QUESTIONS: a smaller bank cannot be an
        // assessment.
        questionCount: Math.min(15, Math.max(MIN_GATE_QUESTIONS, Number(questionCount) || 10)),
        cardCount: Math.min(20, Math.max(3, Number(cardCount) || 8)),
        total: targets.reduce((n, t) => n + t.todo.length, 0),
        done: 0,
        skipped,
        failures: [],
        current: null,
        waiting: false,
        cancelled: false,
        status: 'running',
        controller,
        handle: null,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        durations: [],   // measured ms per finished call, this run
        percent() { return this.total ? Math.min(99, Math.round((this.done / this.total) * 100)) : 0; },
        /**
         * Milliseconds left, from this run's own timings once it has any, else
         * the stored average. Null when neither exists.
         */
        eta() {
            if (this.status !== 'running') return null;
            const remaining = this.targets
                .flatMap(t => t.todo)
                .slice(this.done)
                .reduce((sum, kind) => sum + (this.avgFor(kind) ?? 0), 0);
            return remaining > 0 ? Math.round(remaining) : null;
        },
        avgFor(kind) {
            const mine = this.durations.filter(d => d.kind === kind);
            if (mine.length) return mine.reduce((a, d) => a + d.ms, 0) / mine.length;
            return bulkEstimates()[kind] ?? null;
        },
    };
    job.handle = tasks.registerExternal({
        kind: 'bulk',
        label: `Study material · ${project?.name || 'project'}`,
        labelKey: project?.name ? 'Study material · {{project}}' : 'Study material',
        labelParams: project?.name ? { project: project.name } : null,
        // Started from the project dashboard's "Generate study material".
        origin: { surface: 'project', detail: 'bulk', projectId },
        projectId,
        projectName: project?.name || null,
        projectColor: project?.color || null,
        cancel: () => cancelBulk(),
    });

    chain = chain.then(() => withAnswerScope(() => runJob(job))).catch(err => {
        console.error('[Bulk] Unexpected chain error:', err?.message);
    });
    return bulkStatus();
}

async function runJob(j) {
    const decayDays = 14; // ghosts are never injected here — see below
    try {
        for (const target of j.targets) {
            for (const kind of target.todo) {
                if (j.cancelled) throw new Error('cancelled');
                await waitForModel(j);
                if (j.cancelled) throw new Error('cancelled');

                j.current = { nodeId: target.nodeId, title: target.title, kind };
                j.handle?.update({
                    percent: j.percent(),
                    message: `${j.done + 1}/${j.total} · ${target.title} — ${kind === 'mastery_check' ? 'mastery check' : 'flashcards'}`,
                    ...(kind === 'mastery_check'
                        ? { messageKey: '{{n}} of {{total}}: mastery check for “{{title}}”' }
                        : { messageKey: '{{n}} of {{total}}: flashcards for “{{title}}”' }),
                    params: { n: j.done + 1, total: j.total, title: target.title },
                    // This run's own timings, so the dock shows the dialog's ETA
                    // instead of one derived from percent.
                    etaMs: j.eta(),
                });

                const startedAt = Date.now();
                try {
                    // Shared with the feed's look-ahead (feedGen's `material`
                    // tier), so material from every path is the same rows, vetted
                    // the same way. It never injects ghosts.
                    await generateMaterial(target.nodeId, kind, {
                        questionCount: j.questionCount,
                        cardCount: j.cardCount,
                        decayDays,
                        signal: j.controller.signal,
                    });
                    j.durations.push({ kind, ms: Date.now() - startedAt });
                    recordDuration(kind, Date.now() - startedAt);
                    j.done++;
                } catch (err) {
                    if (j.cancelled) throw new Error('cancelled');
                    // Every card returned is already in the course: the topic
                    // counts as covered.
                    if (err?.alreadyCarded) {
                        j.done++;
                        console.log(`[Bulk] ${target.title} (${kind}): every card is already in this course`);
                        continue;
                    }
                    // One topic's failure is a line in the report; the next
                    // topic is an independent request.
                    j.failures.push({ nodeId: target.nodeId, title: target.title, kind, ...publicBody(err) });
                    j.done++;
                    console.warn(`[Bulk] ${target.title} (${kind}) failed: ${err.message}`);
                }
            }
        }
        j.status = 'done';
        j.handle?.finish();
    } catch (err) {
        if (j.cancelled) {
            j.status = 'cancelled';
            j.handle?.cancelled();
        } else {
            j.status = 'failed';
            j.handle?.fail(err.message, err);
        }
    } finally {
        j.current = null;
        j.finishedAt = new Date().toISOString();
    }
}
