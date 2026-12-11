/**
 * ONE project in depth, for the assistant's `project_state` tool.
 *
 * The assistant's snapshot (`buildTodayBriefingContext`) is a triage summary:
 * the six most urgent projects, three topic titles per list, the other active
 * projects by name and id only (on a turn holding this tool), and no mastery or test scores at all. That is the right shape for "what
 * should I do today" and the wrong one for anything about a single course —
 * "am I ready for the exam", "what should I cut", "which topics are weak" — and
 * the assistant said so itself when asked what it needed: every control it
 * could be given acts on numbers it cannot see.
 *
 * READ-ONLY, like every tool a turn holds. The ids it prints are the ones the
 * assistant's markers (`[[open:…]]`, `[[check:…]]`, a card's topic line) need,
 * so a proposal can point at a topic that is not in the snapshot.
 */
import db from './database.js';
import { readProjectSetting } from './projectSettings.js';
import { calculatePace } from './scheduling.js';
import { deadlineInfo, LEAF_NODE, LEAF_STATUS, WORK_LEAF } from './today.js';
import { reviewDue } from './decks.js';
import { projectProgress } from './progress.js';
import { projectColourName } from './projectFields.js';
import { isReadyToProve } from './readyToProve.js';
import { getGateConfig } from './settingsStore.js';
import { studyToday } from './studyDay.js';
import { refreshTopicDates } from './topicDates.js';

/** Open topics listed with their dates and mastery: enough for a course
 *  section or two, short enough that a small model reads all of it. The next
 *  ones up to OPEN_TOPICS_NAMED by id and title only; the rest are counted. */
const OPEN_TOPICS_LISTED = 25;
const OPEN_TOPICS_NAMED = 200;
const RECENT_TESTS = 5;
/** Card reviews counted for the recent recall rate, and the most-forgotten cards named. */
const CARD_STATS_DAYS = 30;
const HARD_CARDS_LISTED = 5;
/** Forgotten this many times after being learned: Anki's leech line is 8, a pattern shows from 3. */
const HARD_CARD_LAPSES = 3;
const CARD_FRONT_CHARS = 80;
const CLOSED_TOPICS_LISTED = 10;
const SECTIONS_LISTED = 5;
/** A course's own sections: a long course has a few dozen. */
const OUTLINE_SECTIONS_LISTED = 40;

/** Candidates named when a query fits several projects equally. */
const AMBIGUOUS_LISTED = 8;
/** A candidate's name, and the query echoed back, are cut at this length. */
const NAME_CHARS = 120;

/**
 * The project a query names: an id, an exact name, a name that contains it,
 * or the name sharing the most whole words with it. Archived projects are found too — a
 * learner asking about one is asking about it.
 *
 * Where a step fits SEVERAL projects equally, none is picked: `project` is null
 * and `candidates` holds them, because the shortest-name tie-break read the
 * wrong one of two near-identical courses (two names differing only by "and"
 * against "&") with nothing to say it had chosen. The one exception is a tie
 * with exactly ONE active project in it — a restarted course beside its
 * archived predecessor — which that active one wins.
 *
 * Matching is done here rather than in SQL: SQLite's `lower()` and `LIKE` fold
 * ASCII only, so "математика" found "Математика" only by the word step.
 *
 * @returns {{project: object|null, candidates: object[]}}
 */
export function findProject(query) {
    const none = { project: null, candidates: [] };
    const q = String(query ?? '').trim().replace(/^projectId\s*/i, '');
    if (!q) return none;
    const cols = 'id, name, status, start_date, deadline, study_days';
    const decide = (rows) => {
        if (rows.length === 1) return { project: rows[0], candidates: [] };
        const active = rows.filter(p => (p.status || 'active') === 'active');
        if (active.length === 1) return { project: active[0], candidates: [] };
        // Active ones first, so a capped list keeps the ones most likely meant.
        return { project: null, candidates: [...active, ...rows.filter(p => !active.includes(p))] };
    };
    // An id first; a number that is no id may still be a name ("2026").
    if (/^\d+$/.test(q)) {
        const byId = db.prepare(`SELECT ${cols} FROM live_projects projects WHERE id = ?`).all(Number(q));
        if (byId.length) return decide(byId);
    }
    const all = db.prepare(`SELECT ${cols} FROM live_projects projects ORDER BY id`).all();
    const lq = q.toLowerCase();
    const exact = all.filter(p => String(p.name).toLowerCase() === lq);
    if (exact.length) return decide(exact);
    const containing = all.filter(p => String(p.name).toLowerCase().includes(lq));
    if (containing.length) return decide(containing);
    // Then WHOLE words in common: "driving theory" finds "Driving License
    // Prep". Not the library search, whose prefix matching would answer
    // "astrophysics" with "Wave physics" — a confident read of the wrong course.
    const words = (s) => new Set(String(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 2));
    const asked = words(q);
    let best = [], bestScore = 0;
    for (const p of all) {
        const score = [...words(p.name)].filter(w => asked.has(w)).length;
        if (score > bestScore) { best = [p]; bestScore = score; }
        else if (score === bestScore && score > 0) best.push(p);
    }
    return best.length ? decide(best) : none;
}

/** What a lookup says instead of picking one of several projects. */
export function ambiguousProjectText(query, candidates) {
    const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
    const named = candidates.slice(0, AMBIGUOUS_LISTED).map(p => `(projectId ${p.id}) ${cut(String(p.name), NAME_CHARS)}${p.status && p.status !== 'active' ? ` — ${p.status}` : ''}`);
    const more = candidates.length - named.length;
    return `"${cut(String(query), NAME_CHARS)}" fits ${candidates.length} projects equally, so none was read:\n${named.join('\n')}`
        + `${more > 0 ? `\n(and ${more} more — ask with more of the name to narrow it)` : ''}\n`
        + 'Ask again with the id of the one meant. If nothing in the conversation says which, ask the learner — never pick one.';
}

const pct = (x) => `${Math.round(Math.max(0, Math.min(1, Number(x) || 0)) * 100)}%`;

/**
 * How the project's cards are going, for triage: of the reviews in the last
 * CARD_STATS_DAYS days, how many were remembered (any rating but Again), and
 * the cards forgotten most often after they were learned (`lapses`), which are
 * the ones a rewrite or a split helps more than another review. Read from the
 * review log and the cards themselves; nothing here is estimated.
 */
function cardStatsLines(projectId) {
    const since = new Date(Date.now() - CARD_STATS_DAYS * 86400_000).toISOString();
    const recent = db.prepare(`
        SELECT COUNT(*) AS reviews, SUM(CASE WHEN rl.rating > 1 THEN 1 ELSE 0 END) AS remembered
        FROM review_log rl
        JOIN live_flashcards f ON f.id = rl.card_id
        JOIN live_nodes n ON n.id = f.node_id
        WHERE n.project_id = ? AND strftime('%Y-%m-%dT%H:%M:%SZ', rl.reviewed_at) >= ?
    `).get(projectId, since);
    const hard = db.prepare(`
        SELECT f.id, f.front, f.back, f.lapses, n.id AS nodeId
        FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
        WHERE n.project_id = ? AND f.lapses >= ${HARD_CARD_LAPSES}
        ORDER BY f.lapses DESC, f.id LIMIT ${HARD_CARDS_LISTED}
    `).all(projectId);
    const out = [];
    out.push(recent?.reviews
        ? `Card reviews in the last ${CARD_STATS_DAYS} days: ${recent.reviews}, remembered ${pct(recent.remembered / recent.reviews)} (any rating but Again).`
        : `No card reviews in the last ${CARD_STATS_DAYS} days.`);
    if (hard.length) {
        out.push(`Cards forgotten most often after being learned (cardId · front · times forgotten · topic nodeId):`);
        for (const c of hard) {
            const face = String(c.front || '').trim() || String(c.back || '').trim();
            // An imported deck's side is often HTML: the words, not the markup.
            const text = face.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
            out.push(`- ${c.id} · ${text.length > CARD_FRONT_CHARS ? `${text.slice(0, CARD_FRONT_CHARS - 1)}…` : text} · ${c.lapses} · ${c.nodeId}`);
        }
    }
    return out;
}

/** SQLite's CURRENT_TIMESTAMP and JS's ISO string, both to a UTC date. */
const dateOf = (s) => String(s || '').slice(0, 10);

/**
 * The whole state as plain text for the model. Null when there is no such project.
 * `markers: false` drops the closing line about the assistant's markers, for a
 * reader that has none (an outside agent over MCP, server/agentReads.js).
 */
export function projectStateText(projectId, { markers = true } = {}) {
    const p = db.prepare('SELECT id, name, status, start_date, deadline, study_days, icon, color, description FROM live_projects projects WHERE id = ?').get(projectId);
    if (!p) return null;
    const today = studyToday();

    refreshTopicDates({ today });
    const topics = db.prepare(`
        SELECT n.id, n.title, ${LEAF_STATUS} AS status, n.scheduled_end, nm.mastery_score AS mastery
        FROM plan_nodes n
        LEFT JOIN node_mastery nm ON nm.node_id = n.id
        WHERE n.project_id = ? AND ${WORK_LEAF}
    `).all(p.id);
    // Course order is the tree walked depth-first — `position` only orders
    // siblings, so sorting on it interleaves every section's first topic.
    const tree = db.prepare('SELECT id, parent_id, title, position FROM live_nodes nodes WHERE project_id = ? AND is_note = 0 ORDER BY position, id').all(p.id);
    // A topic's section, named on its line: asked for "the whole Sound
    // section", the model read a flat list and said the project had none.
    const byNode = new Map(tree.map(n => [n.id, n]));
    const sectionOf = (t) => { const parent = byNode.get(byNode.get(t.id)?.parent_id); return parent ? ` (in ${parent.title}, id ${parent.id})` : ''; };
    const kids = new Map();
    for (const n of tree) kids.set(n.parent_id, [...(kids.get(n.parent_id) || []), n.id]);
    const order = new Map();
    const walk = (parent) => { for (const id of kids.get(parent) || []) { order.set(id, order.size); walk(id); } };
    walk(null);
    topics.sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
    const open = topics.filter(t => t.status !== 'completed' && t.status !== 'skipped');

    const cards = db.prepare(`
        SELECT f.node_id,
               SUM(CASE WHEN ${reviewDue('f')} THEN 1 ELSE 0 END) AS due,
               SUM(CASE WHEN f.next_review IS NULL THEN 1 ELSE 0 END) AS unseen,
               COUNT(*) AS total
        FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
        WHERE n.project_id = ?
        GROUP BY f.node_id
    `).all(p.id);
    const cardsByNode = new Map(cards.map(c => [c.node_id, c]));
    const sum = (k) => cards.reduce((a, c) => a + (c[k] || 0), 0);

    const tests = db.prepare(`
        SELECT me.evidence_type AS type, me.score, me.total, me.created_at, n.id AS nodeId, n.title
        FROM mastery_evidence me JOIN live_nodes n ON n.id = me.node_id
        WHERE n.project_id = ? AND me.evidence_type IN ('quiz', 'mastery_check', 'paper')
        ORDER BY me.created_at DESC, me.id DESC LIMIT ${RECENT_TESTS}
    `).all(p.id);

    const newPerDay = Number.parseInt(readProjectSetting('deck_new_per_day_', p.id) ?? '', 10);

    // A deck's cards hang off its SECTIONS (the stages an import cut out of
    // card order), which are not topics — so a deck with no topics read as
    // "0 of 0 topics" and the assistant had nowhere to put a card.
    const sections = db.prepare(`
        SELECT n.id, n.title, (SELECT COUNT(*) FROM live_flashcards f WHERE f.node_id = n.id) AS cards
        FROM live_nodes n WHERE n.project_id = ? AND ${LEAF_NODE} AND NOT (${WORK_LEAF})
    `).all(p.id).sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
    const closed = topics.filter(t => t.status === 'completed' || t.status === 'skipped');

    const status = p.status || 'active';
    const lines = [`Project "${p.name}" (projectId ${p.id}) — ${status}.`];
    // What a proposed change to the course would replace (```project).
    const colourName = projectColourName(p.color);
    const description = String(p.description || '').trim();
    lines.push(`Looks: icon "${p.icon || 'folder'}", colour ${p.color}${colourName ? ` (${colourName})` : ''}. Description: ${description ? description.slice(0, 400) : '(none)'}`);
    if (status !== 'active') lines.push(`Not active: its cards do not come up in reviews and nothing in it is scheduled until the learner makes it active again.`);
    const progress = projectProgress(p.id);
    if (topics.length || !sections.length) lines.push(`Progress: ${pct(progress?.fraction)} (${closed.length} of ${topics.length} topics closed).`);
    if (p.start_date && p.deadline) {
        let pace = null;
        try { pace = calculatePace(p.id); } catch { /* an unreadable schedule is no pace, not a failure */ }
        if (pace?.hasSchedule) {
            // calculatePace's two progress figures are whole percents, not fractions.
            // Days behind only for a pace that IS behind: on_track allows a
            // small drift, and "on_track, 2 study days behind" read as a
            // contradiction (the screens say "On track" alone).
            const behind = (pace.paceStatus === 'falling_behind' || pace.paceStatus === 'critical') && pace.studyDaysBehind > 0;
            lines.push(`Pace: ${pace.paceStatus}${behind ? `, ${pace.studyDaysBehind} study day${pace.studyDaysBehind === 1 ? '' : 's'} behind` : ''} (the plan expects ${pct(pace.expectedProgress / 100)}, done ${pct(pace.actualProgress / 100)}).`);
        }
    }
    const d = deadlineInfo(p, today);
    if (d) lines.push(d.passed
        ? `Deadline ${d.deadline} has PASSED.`
        : `Deadline ${d.deadline}: ${d.daysLeft} days away, ${d.studyDaysLeft} study days left, today and the deadline day both counted.`);
    else lines.push('No deadline.');
    if (cards.length) {
        lines.push(`Cards: ${sum('total')} in all — ${sum('due')} due now, ${sum('unseen')} never seen${Number.isFinite(newPerDay) ? `; ${newPerDay} new cards a day (this project's own setting)` : ''}.`);
        lines.push(...cardStatsLines(p.id));
    }

    if (open.length) {
        const gate = getGateConfig();
        lines.push('', 'Open topics in course order (nodeId · title · status · planned end · mastery):');
        for (const t of open.slice(0, OPEN_TOPICS_LISTED)) {
            const c = cardsByNode.get(t.id);
            // A late topic the learner already knows is not work to catch up
            // on, it is a proof to take (server/readyToProve.js): the model
            // offers the check rather than telling them to study it again.
            const overdue = !(t.scheduled_end && t.scheduled_end < today) ? ''
                : isReadyToProve(t, today, gate) ? ' READY TO PROVE (past its planned end; its mastery check would pass now)'
                    : ' OVERDUE';
            const mastery = t.mastery != null ? `mastery ${pct(t.mastery)}` : 'no evidence yet';
            lines.push(`- ${t.id} · ${t.title}${sectionOf(t)} · ${t.status} · ${t.scheduled_end || 'unscheduled'}${overdue} · ${mastery}${c?.due ? ` · ${c.due} cards due` : ''}`);
        }
        // The rest by id and title only, so a change to the outline can name any
        // of them, and a long course still costs a few words a topic.
        const rest = open.slice(OPEN_TOPICS_LISTED, OPEN_TOPICS_NAMED);
        // The section's id too: two sections may each hold a "Practice".
        const inId = (t) => { const p = byNode.get(t.id)?.parent_id; return p != null && byNode.has(p) ? ` (in ${p})` : ''; };
        if (rest.length) lines.push(`More open topics (nodeId · title (in sectionId)): ${rest.map(t => `${t.id} · ${t.title}${inId(t)}`).join('; ')}`);
        if (open.length > OPEN_TOPICS_NAMED) lines.push(`(${open.length - OPEN_TOPICS_NAMED} more open topics not listed)`);
    } else if (topics.length) {
        lines.push('', 'Every topic is closed.');
    }
    if (closed.length) {
        // Closed topics still take cards, and a completed one can be retaken
        // (its check is then a retake: the topic stays completed).
        const recent = db.prepare(`
            SELECT id FROM live_nodes nodes WHERE project_id = ? AND status IN ('completed', 'skipped')
            ORDER BY COALESCE(completed_at, updated_at) DESC, id DESC LIMIT ${CLOSED_TOPICS_LISTED}
        `).all(p.id).map(r => r.id);
        const byId = new Map(closed.map(t => [t.id, t]));
        lines.push('', 'Closed topics, most recent first (nodeId · title · status · mastery):');
        for (const id of recent) {
            const t = byId.get(id);
            if (t) lines.push(`- ${t.id} · ${t.title}${sectionOf(t)} · ${t.status} · ${t.mastery != null ? `mastery ${pct(t.mastery)}` : 'no evidence'}`);
        }
        if (closed.length > recent.length) lines.push(`(${closed.length - recent.length} more closed topics not listed)`);
    }
    // The course's own sections, by id: an outline change ("add three topics to
    // Travel") names the section it goes into, and the topic lines above name
    // a section only by its title.
    const parts = tree.filter(n => kids.has(n.id) && (kids.get(n.id) || []).length && !sections.some(s => s.id === n.id))
        .sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
    if (markers && parts.length) {
        lines.push('', 'Sections of the course in order (nodeId · title · inside):');
        for (const s of parts.slice(0, OUTLINE_SECTIONS_LISTED)) {
            const up = byNode.get(s.parent_id);
            lines.push(`- ${s.id} · ${s.title}${up ? ` · in ${up.title}, id ${up.id}` : ' · top level'}`);
        }
        if (parts.length > OUTLINE_SECTIONS_LISTED) lines.push(`(${parts.length - OUTLINE_SECTIONS_LISTED} more sections not listed)`);
    }
    if (sections.length) {
        lines.push('', `Card sections — not topics: they take cards and nothing else; a new card goes on the LAST one (nodeId · title · cards):`);
        for (const s of sections.slice(-SECTIONS_LISTED)) lines.push(`- ${s.id} · ${s.title} · ${s.cards} cards`);
        if (sections.length > SECTIONS_LISTED) lines.push(`(${sections.length - SECTIONS_LISTED} earlier sections not listed)`);
    }

    if (tests.length) {
        const name = { quiz: 'quiz', mastery_check: 'mastery check', paper: 'paper exercise' };
        lines.push('', 'Most recent tests:');
        for (const t of tests) lines.push(`- ${dateOf(t.created_at)} ${name[t.type] || t.type} on "${t.title}" (nodeId ${t.nodeId}): ${Math.round(t.score)}/${t.total}`);
    }
    if (markers) lines.push('', 'Every id above is real. Use one only inside a marker ([[open:…]], [[check:…]], a card\'s topic line, an outline step), never in a sentence the learner reads.');
    return lines.join('\n');
}

/** When nothing matched: the projects that DO exist, so the model can ask again by id. */
export function projectListText(limit = 20) {
    const rows = db.prepare(`
        SELECT id, name FROM live_projects projects WHERE COALESCE(status, 'active') = 'active'
        ORDER BY position ASC, created_at ASC LIMIT ?
    `).all(limit);
    return rows.map(r => `(projectId ${r.id}) ${r.name}`).join('\n');
}
