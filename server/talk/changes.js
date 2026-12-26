// What the tutor may prepare while it talks, and the learner presses.
//
// The typed assistant writes a prepared change into its answer as a block or a
// marker, and the page draws a box from it (src/utils/assistantWrites.ts). A
// spoken answer has no text of its own to carry one, so here the tutor calls a
// tool, the app checks what it asked for and writes the same block. From there
// on it is the typed assistant's path: the same box, the same press, the same
// undo. Nothing in this file writes to the library.
//
// What the page could not draw, or what names a course or topic that does not
// exist, is refused here in words the tutor can act on: it cannot see its own
// answer. No tool marks an answer, records progress or closes a topic.

import db from '../database.js';
import { catchUpView } from '../catchUp.js';
import { fillKey } from '../clientError.js';
import { checkDaysOff } from '../daysOff.js';
import { pageDraws } from '../drawnBlocks.js';
import { REPORT_NOTE_MAX, REPORT_REASONS, canonicalRef, getReport, resolveTarget } from '../itemReports.js';
import { OUTLINE_MAX_STEPS, planOutline } from '../outlineEdits.js';
import { NEW_PER_DAY_MAX, PROJECT_ICON_NAMES, PROJECT_PALETTE, newPerDay, projectColour, projectDescription, projectIconName, projectName, topicTitle } from '../projectFields.js';
import { SETTABLE_KEYS, readSettable, settingMarkersIn } from '../assistantSettings.js';
import { getSetting } from '../settingsStore.js';
import { studyToday } from '../studyDay.js';
import { LEAF_NODE } from '../today.js';

/**
 * A change as the session keeps it. `target`: what it changes, so a newer one replaces it;
 * `text`: the block or marker the page reads; `say`: the change in a few words, for the tutor;
 * `row`: a setting's change, which the page draws from the answer's look-ups instead of a block;
 * `course`, with `fields` or `steps`: what a course's box is made of, to put a newer one's with it.
 * @typedef {{ kind: string, target: string, text?: string, say: string, row?: Record<string, unknown>, course?: Course, fields?: Fields, steps?: Step[] }} Prepared
 * @typedef {{ id: number, name: string }} Course
 * @typedef {Map<string, { value: string | number, say: string }>} Fields
 * @typedef {{ op: any, line: string, say: string }} Step
 * @typedef {{ nodeId: number, projectId: number, items: string[], given: string }} Around
 *   `nodeId`, `projectId`: the talk's own; `items`: the refs of what stands on the learner's page;
 *   `given`: everything the learner said or typed and the files and pages that were read, to find an address in
 */

/** How many of a kind the page draws under one answer (the MAX_ values in src/utils/assistantWrites.ts). */
export const MOST = Object.freeze({ card: 3, project: 2, topic: 3, outline: 1, link: 3, course: 1, wrong: 1, break: 1, catchup: 1, look: 3, setting: 6 });

const text = (/** @type {string} */ description) => ({ type: 'string', description });
const TOPIC = text('The nodeId of the topic. Leave it out for the topic of this talk.');
const ABOUT = text('The nodeId of the topic the card is about, which may be another one than this talk is on: the page they have open, or a look-up, gives it. Leave it out only for the topic of this talk.');
const COURSE = text('The projectId of the course. Leave it out for the course of this talk.');
const PALETTE = PROJECT_PALETTE.map(c => c.name);
/** Finishing a course is the learner's own step, so it is not among these. */
const STATUSES = ['active', 'archived'];

/** @param {string} name @param {string} description @param {Record<string, unknown>} properties @param {string[]} [required] */
const tool = (name, description, properties, required = []) => ({ name, description, parameters: { type: 'object', properties, ...(required.length ? { required } : {}) } });

/** The tools a talk starts with. */
export function changeTools() {
    const catchUp = catchUpView();
    return [
        tool('prepare_card', 'Prepare a flashcard when they ask for one, or ask you to remember something for them. One call for each card they asked for, never the same question in other words.', {
            front: text('What they must answer or do, for someone who sees nothing but this: a question with one right answer that names what it is about ("Where in a chloroplast is ATP made?"), or an instruction and its item ("Translate into English: de baby"). Never a topic, a statement or a bare word.'), back: text('That answer alone. After a rule, one short example.'), topic: ABOUT,
        }, ['front', 'back']),
        tool('prepare_course_change', 'Prepare a change to a course: its name, icon, colour, description, how many new cards it brings a day, or putting it in the archive and back. Give only what changes.', {
            course: COURSE, name: text('The new name.'), icon: { type: 'string', enum: [...PROJECT_ICON_NAMES] }, colour: { type: 'string', enum: PALETTE },
            description: text('The new description, all of it.'), status: { type: 'string', enum: STATUSES }, new_cards_per_day: { type: 'integer' },
        }),
        tool('prepare_topic_title', 'Prepare a new title for a topic.', { topic: TOPIC, title: text('The new title.') }, ['title']),
        tool('prepare_outline', 'Prepare a change to what a course covers: new topics, a new section, moving a topic, what a topic covers, taking one out. Read the course with project_state first, for the ids.', {
            course: COURSE,
            steps: {
                type: 'array', description: `What to do, in order, at most ${OUTLINE_MAX_STEPS} steps.`,
                items: {
                    type: 'object',
                    properties: {
                        do: { type: 'string', enum: ['add', 'section', 'move', 'describe', 'remove'], description: 'add a topic, make a section, move a topic, say anew what a topic covers, or remove one.' },
                        topic: text('move, describe, remove: the nodeId of the topic or section.'),
                        section: text('add, section: the nodeId it goes under, "top" for the top level of the course, or "new" for the section made in the step before.'),
                        title: text('add, section: its title.'),
                        covers: text('add, describe: what the topic covers, in a sentence or two.'),
                        place: { type: 'string', enum: ['before', 'after', 'under'], description: 'move: where it goes.' },
                        of: text('move: the nodeId it goes before, after or under; "top" or "new" after "under".'),
                    },
                    required: ['do'],
                },
            },
        }, ['steps']),
        tool('prepare_days_off', 'Prepare days off from studying: nothing is planned on them.', {
            from: text('The first day, YYYY-MM-DD.'), to: text('The last day, YYYY-MM-DD. The same as the first for one day.'),
        }, ['from', 'to']),
        ...(catchUp ? [tool('prepare_catch_up', `Prepare another pace for the ${catchUp.total} reviews that wait after a break. The choices: ${catchUp.options.map((/** @type {{ days: number, perDay: number }} */ o) => `${o.days} days, about ${o.perDay} a day`).join('; ')}.`, {
            days: { type: 'integer', description: 'In how many days they want to catch up.' },
        }, ['days'])] : []),
        tool('prepare_new_course', 'Prepare a new course: the app opens its form filled in, and they go on from there.', {
            name: text('Its name.'), goal: text('What they want to learn or be able to do, in their words.'), language: text('The language of its lessons, if they said one.'),
        }, ['name', 'goal']),
        tool('prepare_link', 'Prepare saving a web page on a topic. Only an address they gave you or one written in their files.', {
            url: text('The full address.'), title: text('What the page is.'), topic: TOPIC,
        }, ['url']),
        tool('prepare_item_report', 'Prepare a report of a question, card or lesson on their page that is wrong or unclear, or taking such a report back. Call look_at_page first, for its ref.', {
            item: text('Its ref, as look_at_page gives it in brackets.'), reason: { type: 'string', enum: [...REPORT_REASONS] },
            note: text('What is wrong with it, in a sentence.'), rewrite: { type: 'boolean', description: 'They want a new one written.' },
            undo: { type: 'integer', description: 'Instead of all that: the number of a report to take back.' },
        }),
        tool('set_look', 'Prepare a change to how the app looks, reads aloud or answers to keys: light or dark, its colours, text size, language, contrast, motion, spacing. For any other setting call open_setting.', {
            setting: { type: 'string', enum: [...SETTABLE_KEYS] },
            value: text('theme: light, dark or system. theme_tint and accent_color: a colour name or #RRGGBB (theme_tint also none, warm, black). ui_scale: a percent from 80 to 160. speech_rate: a percent from 50 to 200. ui_language: a language or auto. number_format: 1,234.5 or 1.234,5 or 1 234,5 or auto. contrast: system, standard or more. motion: system, full or reduce. The spacings: normal, wider or widest. The rest: on or off.'),
        }, ['setting', 'value']),
    ];
}

/** No learner sees these words: they are for the tutor. @param {string} why */
const refused = (why) => ({ error: why });

/** Words inside a field open no block of their own and act as no marker. @param {unknown} v */
const plain = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')
    .replace(/\r\n?/g, '\n').replace(/`{3,}/g, '\'\'\'').replace(/\[\[(?=\s*[a-z])/gi, '[ [').trim();
const line = (/** @type {unknown} */ v) => plain(v).replace(/\s+/g, ' ');
/** A line of a longer text that reads like a field of its own ("extra: …") stays in the text. @param {unknown} v */
const lines = (v) => plain(v).split('\n').map((l, i) => (i && /^[ \t]*[a-z][a-z _-]{0,40}?[ \t]*:/i.test(l) ? `- ${l.trim()}` : l)).join('\n');
/** Said to the tutor and in the recap: short, and never a block. @param {string} s */
const named = (s) => { const one = line(s).replace(/["`]/g, '\''); return `"${one.length > 90 ? `${one.slice(0, 88)}…` : one}"`; };
const idOf = (/** @type {unknown} */ v) => { const m = /^#?(?:\d+\s*:\s*)?(\d{1,15})$/.exec(line(v)); return m && Number(m[1]) > 0 ? Number(m[1]) : null; };
const missing = (/** @type {unknown} */ v) => v === undefined || v === null || v === '';

/** @typedef {{ id: number, title: string, pid: number, leaf: number }} TopicRow */
/** @param {unknown} given @param {Around} around @returns {TopicRow | { error: string }} */
function topicOf(given, around) {
    const id = missing(given) ? around.nodeId : idOf(given);
    const row = id === null ? undefined : /** @type {TopicRow | undefined} */ (db.prepare(`SELECT n.id, n.title, n.project_id AS pid, (${LEAF_NODE}) AS leaf
        FROM live_nodes n JOIN live_projects p ON p.id = n.project_id WHERE n.id = ? AND n.is_note = 0`).get(id));
    return row ?? refused(`there is no topic ${named(line(given))}. Take its nodeId from project_state or find_in_library; never guess one`);
}
/** @param {unknown} given @param {Around} around @returns {{ id: number, name: string } | { error: string }} */
function courseOf(given, around) {
    const id = missing(given) ? around.projectId : idOf(given);
    const row = id === null ? undefined : /** @type {{ id: number, name: string } | undefined} */ (db.prepare('SELECT id, name FROM live_projects projects WHERE id = ?').get(id));
    return row ?? refused(`there is no course ${named(line(given))}. Take its projectId from project_state or find_in_library; never guess one`);
}

/** A block as the page reads it, or a refusal when it would draw nothing of it.
 *  @param {string} kind @param {string} target @param {[string, string | number][]} fields @param {string} say @returns {Prepared | { error: string }} */
function block(kind, target, fields, say) {
    const inner = fields.map(([k, v]) => `${k}: ${v}`).join('\n');
    // Days off and catching up have no reading there: their two values were checked here.
    if (kind !== 'break' && kind !== 'catchup' && !pageDraws(kind, inner)) return refused('the page cannot show that. Make it shorter and simpler');
    return { kind, target, text: `\`\`\`${kind}\n${inner}\n\`\`\``, say };
}

/** @param {any} a @param {Around} around */
function card(a, around) {
    const front = lines(a.front), back = lines(a.back);
    if (!front || !back) return refused('a card needs a front and a back');
    const topic = topicOf(a.topic, around);
    if ('error' in topic) return topic;
    if (!topic.leaf) return refused(`${named(topic.title)} is a section. A card goes on one of the topics in it: read the course with project_state`);
    return block('card', front.toLowerCase(), [['topic', `${topic.pid}:${topic.id}`], ['front', front], ['back', back]], `a card ${named(front)} on the topic ${named(topic.title)}`);
}

/** @param {any} a @param {Around} around */
function courseChange(a, around) {
    const course = courseOf(a.course, around);
    if ('error' in course) return course;
    /** @type {Fields} */
    const fields = new Map();
    /** @param {string} what @param {unknown} raw @param {(v: string) => string | number | null} rule @param {string} key @param {string} takes */
    const take = (what, raw, rule, key, takes) => {
        const v = key === 'description' ? lines(raw) : line(raw);
        if (!v) return '';
        const kept = rule(v);
        if (kept === null) return `${what} ${named(v)} cannot be used. ${takes}`;
        fields.set(key, { value: key === 'colour' ? v : kept, say: `${what} ${key === 'description' ? 'rewritten' : named(v)}` });
        return '';
    };
    const wrong = take('name', a.name, projectName, 'name', 'It is one short line')
        || take('icon', a.icon, projectIconName, 'icon', `It is one of: ${PROJECT_ICON_NAMES.join(', ')}`)
        || take('colour', a.colour ?? a.color, projectColour, 'colour', `It is one of: ${PALETTE.join(', ')}, or #RRGGBB`)
        || take('description', a.description, projectDescription, 'description', 'It is too long')
        || take('status', a.status, v => (STATUSES.includes(v.toLowerCase()) ? v.toLowerCase() : null), 'status', `It is one of: ${STATUSES.join(', ')}. Finishing a course is for them to do, on the course's own page`)
        || take('new cards per day', a.new_cards_per_day, newPerDay, 'new cards per day', `It is a whole number from 0 to ${NEW_PER_DAY_MAX}`);
    if (wrong) return refused(wrong);
    if (!fields.size) return refused('say what changes: name, icon, colour, description, status or new_cards_per_day');
    return courseBox(course, fields);
}

/** @param {Course} course @param {Fields} fields @returns {Prepared | { error: string }} */
function courseBox(course, fields) {
    const made = block('project', String(course.id), [['project', course.id], ...[...fields].map(([key, f]) => /** @type {[string, string | number]} */ ([key, f.value]))],
        `the course ${named(course.name)}: ${[...fields.values()].map(f => f.say).join(', ')}`);
    return 'error' in made ? made : { ...made, course, fields };
}

/** @param {any} a @param {Around} around */
function newTitle(a, around) {
    const topic = topicOf(a.topic, around);
    if ('error' in topic) return topic;
    const title = topicTitle(line(a.title));
    if (!title) return refused('title is missing or too long: it is one short line');
    if (title === topic.title) return refused('it already has that title');
    return block('topic', String(topic.id), [['topic', `${topic.pid}:${topic.id}`], ['title', title]], `the topic ${named(topic.title)} gets the title ${named(title)}`);
}

/** One step as the planner takes it and as the block says it. @param {any} s */
function outlineStep(s) {
    const cell = (/** @type {unknown} */ v) => line(v).replace(/\|/g, '/');
    /** @returns {number | 'new' | null | undefined} */
    const under = (/** @type {unknown} */ v) => { const w = line(v).toLowerCase(); return w === 'top' ? null : w === 'new' ? 'new' : idOf(v) ?? undefined; };
    const said = (/** @type {number | 'new' | null} */ p) => p ?? 'top';
    const what = line(s?.do).toLowerCase(), node = idOf(s?.topic), covers = cell(s?.covers), title = cell(s?.title);
    if (what === 'add' || what === 'section') {
        const parent = missing(s.section) && what === 'section' ? null : under(s.section);
        if (parent === undefined) return refused('section must be a nodeId, "top" or "new"');
        if (!title) return refused('title is missing');
        return what === 'add'
            ? { op: { op: 'add', parent, title, description: covers || null }, line: `add: ${said(parent)} | ${title}${covers ? ` | ${covers}` : ''}`, say: `new topic ${named(title)}` }
            : { op: { op: 'section', parent, title }, line: `section: ${said(parent)} | ${title}`, say: `new section ${named(title)}` };
    }
    if (!['move', 'describe', 'remove'].includes(what)) return refused('do must be add, section, move, describe or remove');
    if (node === null) return refused('topic must be a nodeId');
    if (what === 'remove') return { op: { op: 'remove', node }, line: `remove: ${node}`, say: 'taken out' };
    if (what === 'describe') return covers ? { op: { op: 'describe', node, description: covers }, line: `describe: ${node} | ${covers}`, say: 'covers something else' } : refused('covers is missing');
    const place = line(s.place).toLowerCase(), to = under(s.of);
    if (!['before', 'after', 'under'].includes(place)) return refused('place must be before, after or under');
    if (to === undefined || (place !== 'under' && typeof to !== 'number')) return refused('of must be a nodeId');
    return { op: { op: 'move', node, [place]: to }, line: `move: ${node} | ${place} ${said(to)}`, say: 'moved' };
}

/** @param {any} a @param {Around} around */
function outline(a, around) {
    const course = courseOf(a.course, around);
    if ('error' in course) return course;
    const given = Array.isArray(a.steps) ? a.steps : [];
    if (!given.length) return refused('steps is missing');
    /** @type {Step[]} */
    const steps = [];
    for (const [i, s] of given.entries()) {
        const step = outlineStep(s);
        if ('error' in step) return refused(`step ${i + 1}: ${step.error}`);
        steps.push(/** @type {Step} */ (step));
    }
    return outlineBox(course, steps);
}

/** @param {Course} course @param {Step[]} steps @returns {Prepared | { error: string }} */
function outlineBox(course, steps) {
    if (steps.length > OUTLINE_MAX_STEPS) return refused(`at most ${OUTLINE_MAX_STEPS} steps at a time`);
    // Judged against the course as it is, by the rules Apply goes by.
    const plan = /** @type {any[]} */ (planOutline(course.id, steps.map(s => s.op)).steps);
    const bad = plan.findIndex(p => !p.ok);
    if (bad >= 0) return refused(`step ${bad + 1}: ${fillKey(plan[bad].reason, plan[bad].params)} Read the course with project_state, then prepare all the steps again`);
    // Taking out a topic they have worked on closes it: that is theirs to do.
    const closes = plan.find(p => p.op === 'skip');
    if (closes) return refused(`${named(closes.title)} holds their own progress, so taking it out would close it. That is for them to do, on the course's own page`);
    const said = steps.map((s, i) => (plan[i].node ? `${named(plan[i].title)} ${s.say}` : s.say));
    const made = block('outline', String(course.id), [['course', `${course.id}\n${steps.map(s => s.line).join('\n')}`]],
        `the outline of ${named(course.name)}: ${said.slice(0, 4).join(', ')}${said.length > 4 ? ` and ${said.length - 4} more` : ''}`);
    return 'error' in made ? made : { ...made, course, steps };
}

/** The steps of two calls as one list. A step both hold stands once; the same thing done to the same topic is a second thought.
 *  @param {Step[]} old @param {Step[]} added */
function stepsOf(old, added) {
    const lines = old.map(s => s.line), more = added.map(s => s.line);
    /** @param {string[]} all @param {string[]} some */
    const holds = (all, some) => all.some((_, i) => some.every((l, j) => all[i + j] === l));
    if (holds(lines, more)) return old;
    if (holds(more, lines)) return added;
    const sections = lines.filter(l => l.startsWith('section:'));
    // "new" is the section made just before: a section named again is left out only where it still is that one.
    const known = (/** @type {Step} */ s) => lines.includes(s.line) && (s.op.op === 'section' ? s.line === sections.at(-1) : !/\bnew\b/.test(s.line.split('|')[0]));
    const again = (/** @type {Step} */ s) => added.some(n => n.op.node !== undefined && n.op.node === s.op.node && n.op.op === s.op.op);
    return [...old.filter(s => !again(s)), ...added.filter(s => again(s) || !known(s))];
}

/**
 * A change and a newer one to the same thing, as the one box the page draws: what was asked for in two
 * calls stands together, and only what both of them say is taken from the newer.
 * @param {Prepared} old @param {Prepared} made @returns {Prepared | { error: string }}
 */
export function together(old, made) {
    if (old.course && old.fields && made.fields) return courseBox(old.course, new Map([...old.fields, ...made.fields]));
    if (old.course && old.steps && made.steps) return outlineBox(old.course, stepsOf(old.steps, made.steps));
    return made;
}

/** Whether two changes are to the same thing. @param {Prepared} a @param {Prepared} b */
export function sameThing(a, b) {
    if (a.kind !== b.kind) return false;
    if (a.kind !== 'break') return a.target === b.target;
    // Days off that share a day: the same ones, said anew.
    const [from, to] = a.target.split(' '), [first, last] = b.target.split(' ');
    return from <= last && first <= to;
}

/** @param {any} a */
function daysOff(a) {
    const from = line(a.from), to = line(a.to) || from;
    checkDaysOff(from, to, studyToday());
    return block('break', `${from} ${to}`, [['from', from], ['to', to]], `days off from ${from} to ${to}`);
}

/** @param {any} a */
function catchUp(a) {
    const view = catchUpView();
    if (!view) return refused('nothing waits to be caught up with');
    const days = Number(a.days), choices = view.options.map((/** @type {{ days: number }} */ o) => o.days);
    if (!choices.includes(days)) return refused(`days must be one of: ${choices.join(', ')}`);
    if (days === view.days) return refused('that is the pace they have now');
    return block('catchup', '', [['days', days]], `catching up in ${days} days`);
}

/** @param {any} a */
function newCourse(a) {
    const name = projectName(line(a.name)), goal = lines(a.goal);
    if (!name) return refused('name is missing or too long: it is one short line');
    if (!goal) return refused('goal is missing: ask them what they want to be able to do');
    const language = line(a.language).slice(0, 40);
    return block('course', name.toLowerCase(), [['name', name], ['goal', goal], ...(language ? [/** @type {[string, string]} */ (['language', language])] : [])], `a new course ${named(name)}`);
}

/** Whether `text` holds this whole address, with or without what people leave out when they say one. @param {string} text @param {string} url */
function holdsAddress(text, url) {
    const bare = url.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '').replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
    // A word is no address, whatever is put before it.
    if (!url.replace(/^https?:\/\/(?:www\.)?/i, '').split(/[/?#]/)[0].includes('.')) return false;
    // Not a piece of a longer one: neither the end of another name nor a page with more behind it.
    return new RegExp(`(?<![\\p{L}\\p{N}_.@/-])(?:https?://)?(?:www\\.)?${bare}/?(?![\\p{L}\\p{N}_/%?#=&~+-]|[.:,;(@][\\p{L}\\p{N}(])`, 'iu').test(text);
}

/** @param {any} a @param {Around} around */
function link(a, around) {
    const topic = topicOf(a.topic, around);
    if ('error' in topic) return topic;
    const url = line(a.url);
    if (!/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(url)) return refused('url must be a full address beginning with https://');
    // An address the tutor made up would be opened as if it were real.
    if (!holdsAddress(around.given, url)) return refused('that address is in nothing they said, typed or gave you. Ask them to type or paste it here');
    const title = line(a.title).slice(0, 200);
    return block('link', `${topic.id} ${url}`, [['topic', `${topic.pid}:${topic.id}`], ['url', url], ...(title ? [/** @type {[string, string]} */ (['title', title])] : [])], `the page ${url} saved on the topic ${named(topic.title)}`);
}

/** @param {any} a @param {Around} around */
function itemReport(a, around) {
    const undo = missing(a.undo) ? null : idOf(a.undo);
    if (undo !== null) {
        const report = getReport(undo);
        if (!report || report.undoneAt || !around.items.includes(report.ref)) return refused('nothing on their page has a report with that number');
        return block('wrong', `undo ${undo}`, [['undo', undo]], 'taking their report back');
    }
    const ref = canonicalRef(line(a.item).replace(/^\[|\]$/g, ''));
    if (!ref || !around.items.includes(ref) || !resolveTarget(ref)) return refused('no such item is on their page. Call look_at_page and take the ref in brackets');
    const reason = line(a.reason).toLowerCase();
    if (!REPORT_REASONS.includes(reason)) return refused(`reason must be one of: ${REPORT_REASONS.join(', ')}`);
    const note = line(a.note).slice(0, REPORT_NOTE_MAX);
    return block('wrong', ref, [['item', ref], ['reason', reason], ...(note ? [/** @type {[string, string]} */ (['note', note])] : []), ...(a.rewrite === true ? [/** @type {[string, string]} */ (['rewrite', 'yes'])] : [])],
        `a report of the ${resolveTarget(ref)?.kind ?? 'item'} on their screen`);
}

/** @param {any} a @returns {Prepared | { error: string }} */
function look(a) {
    const key = line(a.setting).toLowerCase(), value = line(a.value).replace(/[[\]]/g, '');
    if (!SETTABLE_KEYS.includes(key)) return refused(`setting must be one of: ${SETTABLE_KEYS.join(', ')}. For another setting call open_setting`);
    const marker = `[[set:${key}:${value}]]`;
    if (settingMarkersIn(marker)[0]?.key !== key) return refused(`${key} does not take ${named(value)}: see the values this tool lists`);
    if (String(/** @type {Record<string, unknown>} */ (readSettable((/** @type {string} */ k, /** @type {any} */ d) => getSetting(k, d)))[key]).toLowerCase() === value.toLowerCase()) return refused(`it is ${value} already. Nothing to change`);
    return { kind: 'look', target: key, text: marker, say: `${key.replace(/_/g, ' ')}: ${value}` };
}

/** @type {Record<string, (args: any, around: Around) => Prepared | { error: string }>} */
const MAKERS = {
    prepare_card: card, prepare_course_change: courseChange, prepare_topic_title: newTitle, prepare_outline: outline, prepare_days_off: daysOff,
    prepare_catch_up: catchUp, prepare_new_course: newCourse, prepare_link: link, prepare_item_report: itemReport, set_look: look,
};
export const isChange = (/** @type {string} */ name) => Object.hasOwn(MAKERS, name);

/**
 * One change as the page will show it, or why there is none. It writes nothing.
 * @param {string} name @param {unknown} args @param {Around} around @returns {Prepared | { error: string }}
 */
export function prepareChange(name, args, around) {
    try {
        return MAKERS[name](args && typeof args === 'object' ? args : {}, around);
    } catch (err) {
        // The rules it is checked by say what is wrong in words; anything else is a fault of ours.
        const e = /** @type {any} */ (err);
        if (typeof e?.messageKey === 'string' || Number(e?.status) < 500) return refused(e.message);
        console.error(`[talk] ${name} failed:`, e?.message || e);
        return refused('it could not be prepared. Say so, and that they can do it in the app themselves');
    }
}

const WAITS = 'It stands on their screen with a button. In a talk nothing changes until they press it: a spoken yes does not do it, and you do not see whether they pressed.';
/** What the tutor is told of a change that now waits, or stands under one that does more. @param {Prepared} change @param {boolean} [less] */
export const preparedNote = (change, less = false) => `NOT CHANGED YET: ${change.say}. ${WAITS}${change.kind === 'card' ? ' The app checks it first, and may not offer it.' : ''} Say in one short sentence what you prepared and that ${change.kind === 'card' ? 'they can add it on the screen once the app has checked it' : 'they confirm it on the screen'}${less ? ', in the last box: an earlier box there does more than this' : ''}. Never say it is done.`;
/** @param {Prepared} change */
export const preparedAlready = (change) => `ALREADY PREPARED: ${change.say}. ${WAITS} Do not prepare it again.`;
/** Of what waits, in the talk so far. @param {string[]} says */
export const waitingWords = (says) => (says.length ? `(You prepared on their screen, for them to press: ${says.join('; ')}.)` : '');

const FENCE = /(^|\n)[ \t]*```[ \t]*([\w-]*)[^\n]*\n([\s\S]*?)(?:\n[ \t]*```[ \t]*(?=\n|$)|$)/g;
const WORDS = /** @type {Record<string, string>} */ ({ card: 'a card', project: 'a change to the course', topic: 'a new title', outline: 'a change to the outline', link: 'a page to save', course: 'a new course', short: 'a short course', wrong: 'a report', break: 'days off', catchup: 'another pace', report: 'a problem report', save: 'a file to save', remember: 'a line about them' });
/** An earlier answer as words: its boxes are named, and nothing in it reads as a block or a marker. @param {string} content */
export function asWords(content) {
    return content.replace(FENCE, (_all, /** @type {string} */ before, /** @type {string} */ kind, /** @type {string} */ inner) => {
        const what = Object.hasOwn(WORDS, kind.toLowerCase()) ? WORDS[kind.toLowerCase()] : '';
        if (!what) return `${before}${inner}`;
        const lead = /^[ \t]*(?:front|title|name|url|from)[ \t]*:[ \t]*(.+)$/im.exec(inner)?.[1];
        return `${before}${waitingWords([lead ? `${what} ${named(lead)}` : what])}`;
    })
        .replace(/\[\[\s*set\s*:\s*([^\]:]+):([^\]]+)\]\]/gi, (_all, /** @type {string} */ key, /** @type {string} */ value) => waitingWords([`${key.trim().replace(/_/g, ' ')}: ${value.trim()}`]))
        .replace(/\[\[[a-z][^\]\n]*\]\]/gi, '').replace(/`{3,}/g, '').trim();
}
