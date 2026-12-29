// Would the page draw a prepared block as a box?
//
// An answer prepares a card, a change to an outline and the like in a fenced block, and
// the page reads its fields (src/utils/assistantWrites.ts) and draws nothing where one is
// missing. The server asks the same before it keeps such a block or says that it is there
// (server/changeClaims.js). The reading here is the page's, field by field; the two are
// held together by tools/setting-changes-gates.mjs, over whole blocks and broken ones.

import { projectName, topicTitle } from './projectFields.js';
import { SHORT_TOPICS } from './courseSize.js';
import { readLanguage } from './languageCatalog.js';

const id = (raw) => {
    const n = Number(String(raw ?? '').trim());
    return Number.isInteger(n) && n > 0 ? n : null;
};
const topicIds = (raw) => {
    const m = String(raw ?? '').match(/^(\d+)\s*:\s*(\d+)$/);
    return !!m && id(m[1]) !== null && id(m[2]) !== null;
};
const LINE = /^[ \t]*([A-Za-z][A-Za-z _-]{0,40}?)[ \t]*:[ \t]?(.*)$/;
const keyOf = (raw) => raw.trim().toLowerCase().replace(/[\s_]+/g, '-');

/** The block's fields, each free to run over the lines up to the next known key. */
function fieldsOf(text, aliases) {
    const seen = {};
    let current = null;
    for (const line of text.split('\n')) {
        const m = line.match(LINE);
        const word = m ? keyOf(m[1]) : '';
        const key = m && Object.hasOwn(aliases, word) ? aliases[word] : undefined;
        if (key && !(key in seen)) { current = key; seen[key] = [m[2]]; }
        else if (current) seen[current].push(line);
    }
    return Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, v.join('\n').trim()]));
}
const same = (...keys) => Object.fromEntries(keys.map(k => [k, k]));

const SIDE_MAX = 2000;
const CARD = same('topic', 'front', 'back', 'extra');
const TOPIC = { topic: 'topic', title: 'title', name: 'title' };
const LINK = { topic: 'topic', url: 'url', link: 'url', page: 'url', title: 'title', name: 'title' };
const PROJECT = {
    project: 'project', course: 'project', name: 'name', title: 'name', icon: 'icon', colour: 'color', color: 'color',
    description: 'description', goal: 'description', status: 'status',
    'new-cards-per-day': 'new_per_day', 'new-per-day': 'new_per_day', 'new-cards-a-day': 'new_per_day', 'new-cards': 'new_per_day', 'cards-per-day': 'new_per_day',
};
const COURSE = {
    name: 'name', title: 'name', goal: 'goal', description: 'goal', language: 'language', 'lessons-in': 'language', 'lessons-written-in': 'language',
    icon: 'icon', colour: 'color', color: 'color',
};
const SHORT = { name: 'name', title: 'name', from: 'from', source: 'from', icon: 'icon', topics: 'topics' };
const WORDS = {
    name: 'name', title: 'name', about: 'about', 'what-for': 'about', 'words-in': 'words', language: 'words', words: 'words',
    'meaning-in': 'meaning', 'meanings-in': 'meaning', count: 'count', 'how-many': 'count',
};
const DECK = {
    name: 'name', title: 'name', about: 'about', 'what-for': 'about', 'written-in': 'language', language: 'language', 'cards-in': 'language',
    photos: 'photos', photo: 'photos', pictures: 'photos', besides: 'besides', count: 'count', 'how-many': 'count',
};
const SAVE = {
    file: 'file', attachment: 'file', 'attachment-id': 'file', id: 'file', to: 'to', where: 'to', topic: 'to', into: 'to',
    title: 'title', name: 'title', description: 'description', 'what-it-shows': 'description',
};
const WRONG = { item: 'ref', ref: 'ref', reason: 'reason', note: 'note', why: 'note', rewrite: 'rewrite', 'write-a-new-one': 'rewrite', undo: 'undo' };
const ITEM_REF = /^(?:fi:\d{1,12}|q:[A-Za-z0-9-]{8,64}|photo:[A-Za-z0-9-]{8,64}|card:\d{1,12}|probe:\d{1,12}:\d{1,3}|drill:\d{1,12}:(?:f[0-9a-f]{8}|cards):(?:i[0-9a-f]{8}|c\d{1,12}))$/;

const REPORT_KINDS = {
    bug: 'bug', problem: 'bug', broken: 'bug', 'error': 'bug', content: 'content', 'ai-content': 'content', ai: 'content', wrong: 'content',
    idea: 'idea', request: 'idea', feature: 'idea', 'feature-request': 'idea',
};
const REPORT_FIELDS = { bug: ['what-happened', 'steps', 'extra'], content: ['content', 'correct', 'subject'], idea: ['problem', 'idea', 'workaround'] };
const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);

function report(text) {
    const said = text.split('\n').map(l => l.match(LINE)).find(m => m && keyOf(m[1]) === 'kind')?.[2];
    if (said === undefined) return false;
    const kind = own(REPORT_KINDS, keyOf(said)) ?? own(REPORT_KINDS, said.toLowerCase().split(/[^a-z]+/).find(Boolean) ?? '');
    if (!kind) return false;
    // `environment` ends the field before it and is never the answer's to fill in.
    const f = fieldsOf(text, same('kind', 'title', 'environment', ...REPORT_FIELDS[kind]));
    return ['title', ...REPORT_FIELDS[kind]].some(k => f[k]);
}

const OUTLINE_LINE = /^[ \t]*(?:[-*][ \t]+)?([A-Za-z][A-Za-z ]{0,20}?)[ \t]*:[ \t]*(.*)$/;
const VERBS = {
    course: 'course', project: 'course', section: 'add', 'new section': 'add', part: 'add', add: 'add', topic: 'add', 'new topic': 'add',
    move: 'move', describe: 'describe', description: 'describe', scope: 'describe', remove: 'remove', drop: 'remove', delete: 'remove', skip: 'remove',
};
const nodeId = (raw) => id(String(raw ?? '').trim().replace(/^#/, ''));
const parent = (raw) => ['new', 'new section', 'top', 'course', 'root', 'top level'].includes(raw.trim().toLowerCase()) || nodeId(raw) !== null;

/** Is this line a step the outline can take? */
function step(verb, rest) {
    const parts = rest.split('|').map(p => p.trim());
    if (verb === 'add') return parent(parts[0]) && !!parts[1];
    if (nodeId(parts[0]) === null) return false;
    if (verb === 'describe') return parts.slice(1).join(' | ').trim() !== '';
    if (verb === 'remove') return true;
    const m = (parts[1] ?? '').match(/^(?:(under|inside|into|in|to|before|after)\b\s*)?(.+)$/i);
    if (!m) return false;
    return /^(?:before|after)$/i.test(m[1] ?? '') ? nodeId(m[2]) !== null : parent(m[2]);
}

function outline(text) {
    let course = null, steps = 0;
    for (const line of text.split('\n')) {
        const m = line.match(OUTLINE_LINE);
        const verb = m && own(VERBS, m[1].trim().toLowerCase().replace(/\s+/g, ' '));
        if (!verb) continue;
        if (verb === 'course') course ??= id(m[2]);
        else if (step(verb, m[2])) steps++;
    }
    return course !== null && steps > 0;
}

const DRAWN = {
    card(text) {
        const f = fieldsOf(text, CARD);
        return topicIds(f.topic) && !!f.front && !!f.back && f.front.length <= SIDE_MAX && f.back.length <= SIDE_MAX;
    },
    report,
    project(text) {
        const f = fieldsOf(text, PROJECT);
        // A value no rule takes is drawn too, as one that was refused.
        return id(f.project) !== null && ['name', 'icon', 'color', 'description', 'status', 'new_per_day'].some(k => f[k]);
    },
    topic(text) {
        const f = fieldsOf(text, TOPIC);
        return topicIds(f.topic) && !!topicTitle(f.title ?? '');
    },
    outline,
    link(text) {
        const f = fieldsOf(text, LINK);
        return topicIds(f.topic) && !!f.url && !/\s/.test(f.url) && f.url.length <= 2000;
    },
    course(text) {
        const f = fieldsOf(text, COURSE);
        return !!projectName(f.name ?? '') || !!f.goal;
    },
    short(text) {
        const f = fieldsOf(text, SHORT);
        const topics = new Set((f.topics ?? '').split('\n').map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/\s+/g, ' ').trim().slice(0, 200)).filter(Boolean));
        return !!projectName(f.name ?? '') && !!f.from && topics.size >= SHORT_TOPICS[0];
    },
    deck: (text) => !!projectName(fieldsOf(text, DECK).name ?? ''),
    words(text) {
        const f = fieldsOf(text, WORDS);
        return !!projectName(f.name ?? '') && !!readLanguage(f.words);
    },
    save(text) {
        const f = fieldsOf(text, SAVE);
        return id((f.file ?? '').replace(/^#/, '')) !== null && (topicIds(f.to) || id(f.to) !== null);
    },
    wrong(text) {
        const f = fieldsOf(text, WRONG);
        if (f.undo !== undefined) return id(f.undo.replace(/^#/, '')) !== null;
        return ITEM_REF.test((f.ref ?? '').replace(/^\[|\]$/g, '').trim());
    },
    remember(text) {
        const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
        const line = lines.length === 1 ? lines[0].replace(/^(sentence|line)\s*:\s*/i, '').replace(/\s+/g, ' ') : '';
        return !!line && line.length <= 200;
    },
};

/** Does the page make a box of a block of this kind with these words in it? */
export const pageDraws = (kind, text) => own(DRAWN, kind)?.(text) ?? false;
