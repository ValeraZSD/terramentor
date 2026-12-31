// Where the learner is standing, for the assistant: the screen, the course, and
// when a topic is open, the topic's whole context (Overview, notes, subtopics,
// progress, what comes next), from whichever screen the question is asked on.
import db from './database.js';
import { buildNodeContext } from './ai.js';
import { LEAF_STATUS, WAITING_CONTAINER, WORK_LEAF } from './today.js';
import { getOrderedLeaves } from './promptContext.js';
import { estimateProven } from './mastery.js';
import { getGateConfig } from './settingsStore.js';
import { projectColourName } from './projectFields.js';
import { canonicalRef, isOpenMockRef, listReports, resolveTarget } from './itemReports.js';
import { shownKey } from './checkFeedback.js';
import { toleranceOf } from './typedNumber.js';

// Budgets for the parts that are not the topic's own context. It sits in front
// of the cross-project snapshot, so it has to stay a briefing, not a dump.
const PAGE_MATERIAL_CHARS = 1800;
const PAGE_LESSON_CHARS = 2500;
// The topic's written lesson, in the topic block: estimated tokens.
const PAGE_LESSONS_TOKENS = 2000;

/**
 * Which lesson parts the topic block reads beside the feed card open in front
 * of the learner: the parts before a lesson card (the card itself is quoted
 * whole below it), the parts up to a question's own part, and never a part
 * written ahead of the card. Parts are numbered from 1; a part sits at seq
 * 2i - 1 and its question at 2i, unless the row names its part. A second go
 * at a missed question (server/reask.js) that names no part reads up to the
 * last part reached. With no card, every written part.
 */
function lessonsBefore(feedItem) {
    if (!['lesson', 'question', 'reask'].includes(feedItem?.kind)) return Infinity;
    let partIndex = null;
    try { partIndex = JSON.parse(feedItem.meta || '{}')?.partIndex ?? null; } catch { /* the slot names the part then */ }
    // A reask row's slot is its miss, not a part.
    if (!Number.isInteger(partIndex)) partIndex = feedItem.kind === 'reask' ? lastPartReached(feedItem.node_id) : Math.ceil(feedItem.seq / 2);
    return feedItem.kind === 'lesson' ? partIndex : partIndex + 1;
}

/** The last lesson part of a topic the learner read or answered on; every part of a finished one. */
function lastPartReached(nodeId) {
    const r = db.prepare(`
        SELECT n.status, (SELECT MAX((f.seq + 1) / 2) FROM feed_items f
            WHERE f.node_id = n.id AND f.kind IN ('lesson', 'question') AND f.status = 'consumed') AS part
        FROM live_nodes n WHERE n.id = ?
    `).get(nodeId);
    return r?.status === 'completed' ? Infinity : r?.part ?? 0;
}
const PAGE_MISSES = 3;
const PAGE_MISS_CHARS = 220;
/** Enough of a course's description to rewrite it from. */
const PAGE_DESCRIPTION_CHARS = 1200;

/**
 * The learner's own material under a topic: its `is_note` children. Budgeted
 * across all of them so one long reading can't eat the allowance.
 */
function topicMaterial(nodeId) {
    const notes = db.prepare(`
        SELECT title, description FROM live_nodes nodes
        WHERE parent_id = ? AND is_note = 1
        ORDER BY position ASC LIMIT 4
    `).all(nodeId).filter(n => String(n.description || '').trim());
    if (!notes.length) return '';
    const per = Math.max(300, Math.floor(PAGE_MATERIAL_CHARS / notes.length));
    return notes.map(n => `- ${n.title}: ${String(n.description).trim().slice(0, per)}`).join('\n');
}

/**
 * What the learner recently got WRONG on this topic, read from the feed's
 * consumed questions (result = {correct, answer}), so it reflects what actually
 * happened.
 */
function recentMisses(nodeId) {
    let rows = [];
    try {
        rows = db.prepare(`
            SELECT content, result FROM feed_items
            WHERE node_id = ? AND kind IN ('question', 'reask') AND status = 'consumed' AND result IS NOT NULL
            ORDER BY consumed_at DESC LIMIT 12
        `).all(nodeId);
    } catch { return ''; }

    const out = [];
    for (const r of rows) {
        if (out.length >= PAGE_MISSES) break;
        let res = null;
        let q = null;
        try { res = JSON.parse(r.result); } catch { continue; }
        // A reported question counts neither way, here too.
        if (!res || res.correct !== false || res.reported) continue;
        try { q = JSON.parse(r.content); } catch { continue; }
        const stem = String(q?.question || '').replace(/```[\s\S]*?```/g, '[diagram]').trim();
        if (!stem) continue;
        // The key as the result screen showed it: a feed question stores it as
        // `correct_answer` (a sequence as its steps, a number with its unit);
        // `answer` only on a shape written before that.
        const key = q?.correct_answer != null ? shownKey(q) : q?.answer;
        const keyText = Array.isArray(key) ? key.join(' → ') : String(key ?? '');
        out.push(`- Asked: ${stem.slice(0, PAGE_MISS_CHARS)}`
            + (res.answer ? `\n  They answered: ${String(res.answer).slice(0, 120)}` : '')
            + (keyText.trim() ? `\n  Correct: ${keyText.slice(0, 120)}` : ''));
    }
    return out.join('\n');
}

/**
 * The nearest topic before this one in the course that is neither completed nor
 * proven by its answers, or ''. A course stores an order, never what depends on
 * what, so the line says "earlier" and leaves the link to the learner's
 * difficulty for the model to judge.
 */
function earlierUnproven(node) {
    const leaves = getOrderedLeaves(node.pid);
    const at = leaves.findIndex(l => l.id === node.id);
    const { threshold } = getGateConfig();
    const topic = db.prepare(`SELECT ${LEAF_STATUS} AS status FROM live_nodes n WHERE n.id = ? AND ${WORK_LEAF} AND NOT ${WAITING_CONTAINER}`);
    for (let i = at - 1; i >= 0; i--) {
        if (leaves[i].status === 'completed') continue;
        const row = topic.get(leaves[i].id);
        if (!row || estimateProven(leaves[i].id, threshold)) continue;
        return `Earlier in this course and not proven yet: "${leaves[i].title}" (nodeId ${leaves[i].id}, status ${row.status}). `
            + 'This is only the order of the course, not a known prerequisite: suggest it when their difficulty here comes from it, and otherwise leave it out.';
    }
    return '';
}

// Every item a results screen lists is described: the one on screen in full,
// the others shorter, all inside one budget.
const PAGE_ITEMS = 30;
const PAGE_ITEM_CHARS = 900;
const PAGE_ITEM_SHORT = 400;
const PAGE_ITEMS_BUDGET = 9000;
const PAGE_REPORTS = 6;

const clip = (s, n) => {
    const t = String(s ?? '').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/**
 * Is the item's key on the learner's screen? Only once the screen has said
 * right or wrong, or shows the key itself (`keyShown`). An answer alone is not
 * enough: a quiz or mastery check sends the learner's DRAFT as `answer` and
 * grades it at the end.
 */
const keyOnScreen = (shown) => !!shown && (typeof shown.correct === 'boolean' || shown.keyShown === true);

const WITHHELD = 'Answer key: not on their screen yet (they have not answered), so not given here';

/**
 * A sequence's items in a fixed order that is never the key. Sorting them is
 * not enough: numbered steps ("Step 1 …", "First …") sort into the key.
 */
function unkeyedOrder(items, seed) {
    const hash = (s) => {
        let x = 2166136261;
        for (const ch of s) x = Math.imul(x ^ ch.codePointAt(0), 16777619) >>> 0;
        return x;
    };
    const out = items.map((s, i) => ({ s, i, k: hash(`${seed}\u0000${s}`) })).sort((a, b) => a.k - b.k || a.i - b.i);
    if (out.length > 1 && out.every((o, i) => o.i === i)) out.push(out.shift());
    return out.map(o => o.s);
}

/**
 * One item as the server holds it, in a line the model can check a claim
 * against. The stem, the key and what the screen says of their answer are
 * always there; the options and the explanation take what room is left under
 * `max`.
 */
function itemLine(target, shown, max = PAGE_ITEM_CHARS) {
    const v = target.item || {};
    const key = keyOnScreen(shown);
    const short = max < PAGE_ITEM_CHARS;
    const lead = [], keyed = [], rest = [], after = [];
    if (target.kind === 'question' || target.kind === 'probe') {
        lead.push(`Question: ${clip(v.question, short ? 200 : 400)}`);
        if (Array.isArray(v.options) && v.options.length) rest.push(`Options: ${v.options.map((o, i) => `${String.fromCharCode(65 + i)}) ${clip(o, 80)}`).join(' | ')}`);
        // Stored in the right order, which is the key; shuffled on their screen.
        const items = Array.isArray(v.items) ? v.items.map(o => clip(o, 60)) : [];
        if (!key) {
            if (items.length) rest.push(`Items to put in order: ${unkeyedOrder(items, target.ref).join(' | ')}`);
            keyed.push(WITHHELD);
        } else {
            if (items.length) keyed.push(`Items in the right order: ${items.join(' → ')}`);
            if (v.correct_answer !== undefined) keyed.push(`Answer key: ${clip(typeof v.correct_answer === 'string' ? v.correct_answer : JSON.stringify(v.correct_answer), 200)}${v.unit ? ` ${v.unit}` : ''}${v.tolerance != null ? ` (±${toleranceOf(v.correct_answer, v.tolerance)})` : ''}`);
            if (v.explanation) after.push(`Explanation stored with it: ${clip(v.explanation, 300)}`);
        }
    } else if (target.kind === 'card') {
        // The words of a covered picture's card are a heading and the part's name, often neither.
        lead.push(v.covered ? `A picture with a part covered: "what is under it?"${v.front ? ` Heading: ${clip(v.front, 300)}` : ''}` : `Front: ${clip(v.front, 300)}`);
        if (v.covered && key && !v.back) keyed.push('The covered part has no name written on the card');
        else keyed.push(key ? `Back: ${clip(v.back, 300)}` : 'Back: not turned over yet, so not given here');
    } else if (target.kind === 'drill') {
        lead.push(`Prompt: ${clip(v.prompt, 200)}`);
        keyed.push(key ? `Answer key: ${clip(v.answer, 200)}` : WITHHELD);
    } else if (target.kind === 'lesson') {
        rest.push(`Lesson text: ${clip(v.text, 600)}`);
    } else if (target.kind === 'photo') {
        // "Which one is this?" asked of a topic's photo: the topic and the
        // example are the key until the learner picked.
        lead.push('A photo asked "which one is this?" among the course\'s topics');
        keyed.push(key ? `Answer key: ${clip(v.topic, 160)}; the example is ${clip(v.subject, 160)}${v.shows ? `. What to look at: ${clip(v.shows, 240)}` : ''}` : WITHHELD);
    } else if (target.kind === 'paper') {
        // The reference solution never leaves the server before the learner has worked it.
        rest.push(`Exercise brief: ${clip(v.brief, 400)}`);
    }
    const said = [];
    if (shown) {
        if (typeof shown.answer === 'string' && shown.answer.trim()) said.push(`Their answer, as their screen reports it: ${clip(shown.answer, 160)}`);
        if (typeof shown.correct === 'boolean') said.push(`Marked ${shown.correct ? 'right' : 'wrong'} on their screen`);
    }
    const layout = [
        ...lead.map(s => [s, true]), ...rest.map(s => [s, false]), ...keyed.map(s => [s, true]),
        ...said.map(s => [s, true]), ...after.map(s => [s, false]),
    ];
    let room = max - layout.filter(([, keep]) => keep).reduce((n, [s]) => n + s.length + 3, 0);
    return layout.map(([s, keep]) => {
        if (keep) return s;
        const fit = room < 40 ? null : s.length + 3 <= room ? s : `${s.slice(0, room - 4)}…`;
        if (fit) room -= fit.length + 3;
        return fit;
    }).filter(Boolean).join('\n  ');
}

/**
 * The items on the learner's screen and ones answered earlier in this sitting,
 * newest first. The client names each by ref and says what it showed; the
 * item's own text and key are read here, so a claim is checked against the key
 * the app holds.
 */
function screenItems(raw) {
    if (!Array.isArray(raw)) return '';
    const out = [];
    const seen = new Set();
    // The client marks the item the learner is on. A feed's unanswered cards
    // all mount at once and are listed unmarked, so none is called "on
    // screen now" by being the last to mount; a caller that marks nothing
    // means its first item.
    const list = raw.slice(0, PAGE_ITEMS);
    const marked = list.some(it => typeof it?.current === 'boolean');
    const found = [];
    for (const it of list) {
        const ref = typeof it?.ref === 'string' ? canonicalRef(it.ref) : null;
        if (!ref || seen.has(ref)) continue;
        seen.add(ref);
        let target = null;
        try { target = resolveTarget(ref); } catch { target = null; }
        if (target) found.push({ it, target });
    }
    // One question about the reports standing on all of them, not one per item.
    let standing = new Map();
    try { standing = new Map(listReports({ refs: found.map(f => f.target.ref) }).map(r => [r.ref, r])); } catch { /* listed without */ }
    let named = false;
    let used = 0;
    for (const [i, { it, target }] of found.entries()) {
        const now = !named && (marked ? it.current === true : i === 0);
        if (now) named = true;
        const r = standing.get(target.ref);
        // An open mock never shows right or wrong, whatever its screen claims.
        // Only the mock's own listing: the same question met in a quiz or the
        // feed keeps its key while a mock that holds it waits to be resumed.
        const shown = it.surface === 'mock' && isOpenMockRef(target.ref) ? { answer: it.answer } : it;
        const line = `- [${target.ref}] ${target.kind}${now ? ' — on screen now' : ''}${r ? ` — already reported (report ${r.id}, ${r.reason})` : ''}\n  ${itemLine(target, shown, now ? PAGE_ITEM_CHARS : PAGE_ITEM_SHORT)}`;
        if (out.length && used + line.length > PAGE_ITEMS_BUDGET) {
            out.push(`- and ${found.length - i} more on their screen, not listed here`);
            break;
        }
        out.push(line);
        used += line.length;
    }
    return out.join('\n');
}

/** Reports standing on the topic, so the assistant can say what is already reported, and undo one. */
function standingReports(nodeId) {
    let rows = [];
    try { rows = listReports({ nodeId, limit: PAGE_REPORTS }); } catch { return ''; }
    return rows.map(r => `- report ${r.id}: ${r.kind} [${r.ref}], ${r.reason}${r.note ? `, "${clip(r.note, 120)}"` : ''}${r.rewrite?.state ? `, new version ${r.rewrite.state}` : ''}`).join('\n');
}

/**
 * How the open course looks and stands, for an assistant asked to change it:
 * it proposes only the fields that change, so it has to know the others. The
 * colour is named when it is a palette colour, because that is the word the
 * assistant is given to write back.
 */
function projectLook(projectId) {
    const p = db.prepare('SELECT name, icon, color, description, status FROM live_projects projects WHERE id = ?').get(projectId);
    if (!p) return '';
    const colourName = projectColourName(p.color);
    const lines = [`Course "${p.name}" now: icon "${p.icon || 'folder'}", colour ${p.color}${colourName ? ` (${colourName})` : ''}, status ${p.status || 'active'}.`];
    const description = String(p.description || '').trim();
    lines.push(description ? `Its description: ${description.slice(0, PAGE_DESCRIPTION_CHARS)}` : 'It has no description.');
    return lines.join('\n');
}

/**
 * Describe the screen the learner is on.
 *
 * Takes ids, returns prose, and every name in it is read from the database
 * here. The client says *where* it is, never *what* is there, so injected text
 * cannot put a fabricated topic into context. `feedItemId` names a row, and the
 * row's own text is quoted.
 *
 * Returns { text, where, projectId, nodeId, quotes, items, card }; `where` is the same place in a line, without
 * what stands on it, for an assistant that is told of every move (server/talk/). The ids scope the vault search to the
 * topic's and its course's documents first. `quotes`: the text holds items from the
 * screen, a deck's or a course's words, on a page that may be no topic's; `items`: those items, as the text ends with them;
 * `card`: the lesson card being read, as it stands in the text.
 */
export function buildPageContext(context) {
    const empty = { text: '', where: '', projectId: null, nodeId: null, quotes: false, items: '', card: '' };
    if (!context || typeof context !== 'object') return empty;
    const view = typeof context.view === 'string' ? context.view : '';
    const nodeId = Number(context.nodeId);
    const projectId = Number(context.projectId);
    const feedItemId = Number(context.feedItemId);
    const lines = [];
    const where = [];
    let scopeProjectId = Number.isInteger(projectId) ? projectId : null;
    let scopeNodeId = null;

    // On the feed there is no "selected node" — the card in front of the reader
    // is the context, and the client reports it by row id.
    let focusNodeId = Number.isInteger(nodeId) ? nodeId : null;
    let feedItem = null;
    let card = '';
    if (!focusNodeId && Number.isInteger(feedItemId)) {
        feedItem = db.prepare('SELECT id, node_id, kind, seq, content, meta FROM feed_items WHERE id = ?').get(feedItemId);
        if (feedItem) focusNodeId = feedItem.node_id;
    }

    if (focusNodeId) {
        const node = db.prepare(`
            SELECT n.id, n.title, ${LEAF_STATUS} AS status, p.id AS pid, p.name AS pname
            FROM live_nodes n JOIN live_projects p ON p.id = n.project_id WHERE n.id = ?
        `).get(focusNodeId);
        if (node) {
            scopeProjectId = node.pid;
            scopeNodeId = node.id;
            where.push(`Open topic: "${node.title}" (projectId ${node.pid}, nodeId ${node.id}) in project "${node.pname}" — status ${node.status}.`);
            lines.push(...where);
            const look = projectLook(node.pid);
            if (look) lines.push(look);
            // The whole of what the topic's teaching is written from; the
            // written lesson gets a smaller share (`read_topic` opens the whole
            // topic).
            const known = buildNodeContext(node.id, { completedTopics: true, curriculumPosition: true, profile: false, goal: false, lessons: { tokens: PAGE_LESSONS_TOKENS, before: lessonsBefore(feedItem) } }).trim();
            if (known) lines.push(`What the app holds on this topic:\n${known}`);

            const material = topicMaterial(node.id);
            if (material) lines.push(`Material attached to this topic:\n${material}`);

            if (feedItem?.kind === 'lesson') {
                card = `The card they are reading right now (quote and build on THIS, do not re-teach it from scratch):\n${String(feedItem.content).slice(0, PAGE_LESSON_CHARS)}`;
                lines.push(card);
            } else if (feedItem?.kind === 'question' || feedItem?.kind === 'reask') {
                let q = null;
                try { q = JSON.parse(feedItem.content); } catch { /* keep going without it */ }
                if (q?.question) lines.push(`The question on their screen: ${String(q.question).slice(0, 600)}`);
            }

            const misses = recentMisses(node.id);
            if (misses) lines.push(`Recently answered WRONG on this topic:\n${misses}`);

            const earlier = earlierUnproven(node);
            if (earlier) lines.push(earlier);

            const reports = standingReports(node.id);
            if (reports) lines.push(`Items the learner reported as wrong on this topic (they count neither way; undo one by its report number):\n${reports}`);
        }
    } else if (Number.isInteger(projectId)) {
        const project = db.prepare('SELECT id, name, summary FROM live_projects projects WHERE id = ?').get(projectId);
        if (project) {
            where.push(`Open project: "${project.name}" (projectId ${project.id}).`);
            lines.push(...where);
            const look = projectLook(project.id);
            if (look) lines.push(look);
            if (project.summary) lines.push(`Its summary: ${String(project.summary).slice(0, 400)}`);
        }
    }

    const SCREENS = {
        today: 'the learning feed (the home page)',
        projects: 'the projects grid',
        settings: 'the settings screen',
        workspace: 'a project workspace',
    };
    if (Object.hasOwn(SCREENS, view)) { where.push(`Screen: ${SCREENS[view]}.`); lines.push(`Screen: ${SCREENS[view]}.`); }

    const items = screenItems(context.items);
    if (items) lines.push(`Items on their screen and ones they met earlier, newest first (the app's own copy of each; an item's key is given only once it is on their screen; refs in brackets):\n${items}`);
    const now = /^- (\[[^\]\n]+\] [^\n]*?) — on screen now/m.exec(items);
    if (now) where.push(`On screen now: ${now[1]}.`);
    return { text: lines.join('\n'), where: where.join(' '), projectId: scopeProjectId, nodeId: scopeNodeId, quotes: !!items, items, card };
}
