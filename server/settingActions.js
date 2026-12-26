// The assistant's way from a setting it found to a setting it changed.
//
// A turn starts with three settings lookups: `find_setting` and `read_settings`
// (server/settingsTools.js) and `open_setting`, which reads ONE setting out in
// full: what it does, what changing it changes, what it is set to, what it takes
// and how it is changed (server/settingsGuide.js). Nothing that changes anything is
// listed. The tools that do are what `open_setting` brings with its answer
// (`reveal`, server/aiTools.js), so the model has read what a change means before
// it can ask for one, and the turns that change nothing carry no word about it.
//
//   change_setting       one row of a setting opened this turn
//   add_search_link, switch_search_link, remove_search_link
//
// What a change comes to is decided here, never by the model:
//
//   - at once, with Undo: looks (guide level 'apply'), a search link added or
//     switched, and only when server/askedFor.js finds it in what the learner typed;
//   - prepared, waiting for a press: everything else a guide lists, every removal,
//     and all of the above without that yes;
//   - never: the rest. `open_setting` gives the reason and the button to the row.
//
// The values are judged, written and undone by server/settingChanges.js. Each
// result starts with the outcome in capitals, so an answer cannot call a prepared
// change done without contradicting the line it was given.

import { askedFor } from './askedFor.js';
import { SETTABLE_KEYS, readSettable, settingMarkersIn } from './assistantSettings.js';
import { fillKey } from './clientError.js';
import { listProviders } from './searchProviders.js';
import { settingRefused } from './extension.js';
import { offeredEntries, settingEntry } from './settingsIndex.js';
import { changeableRow, settingGuide } from './settingsGuide.js';
import { searchSettings, settingNames } from './settingsSearch.js';
import { getSetting } from './settingsStore.js';
import { entryNow, flat, linksNamed, onDesktop, quoted, settingPath, uiLanguage } from './settingsTools.js';
import {
    applyChange, inWords, linkHost, proposeLinkAdd, proposeLinkRemove, proposeLinkSwitch, proposeSetting, recentChanges, saidInEnglish, takes,
} from './settingChanges.js';

/** @typedef {import('./settingChanges.js').SettingChange} SettingChange */
/** @typedef {import('./settingsIndex.js').SettingsIndexEntry} SettingsIndexEntry */

/** Changes one turn may make or prepare. */
export const MAX_CHANGES_PER_TURN = 6;
/** Other matches `open_setting` names beside the one it opened. */
const OTHERS = 3;
/** How many of their search links the tool list names, at most. */
const LINKS_NAMED = 20;

/** A change in one English line, for the model and for the check. */
export function changeLine(/** @type {SettingChange} */ change) {
    const name = `the search link "${flat(change.link?.name ?? '')}"`;
    if (change.what === 'link_add') return `add ${name}, which opens ${linkHost(change.link?.url)}`;
    if (change.what === 'link_switch') return `turn ${name} ${change.enabled ? 'on' : 'off'}`;
    if (change.what === 'link_remove') return `remove ${name}`;
    return `set "${change.label}" from ${saidInEnglish(change.from ?? {})} to ${saidInEnglish(change.to ?? {})}`;
}

/** The button a prepared change waits under. */
const PRESS = { setting: 'Apply', link_add: 'Add', link_switch: 'Apply', link_remove: 'Remove' };

/** What an earlier try at this turn already changed or prepared, for the prompt of the next one. */
export function changesDoneNote(/** @type {SettingChange[]} */ changes) {
    if (!changes.length) return '';
    return `ALREADY DONE IN THIS TURN, before you were asked again. Do not do any of it a second time; say what stands:\n${changes
        .map(c => `- ${c.state === 'applied' ? 'SAVED' : 'NOT CHANGED YET, it waits for their press'}: ${changeLine(c)}`).join('\n')}`;
}

/** What a turn that wrote no words did, as its line in the conversation's history. */
export function changesInHistory(/** @type {SettingChange[]} */ changes) {
    return changes.map(c => `${c.state === 'applied' ? 'Done' : 'Prepared, for you to press'}: ${changeLine(c)}.`).join('\n');
}

/**
 * Whether the settings an answer's `[[set:…]]` markers change may be applied as it
 * lands (server/chatTurn.js `holdSettings`).
 * @param {{ content: string, typed: string[], signal?: AbortSignal }} turn
 */
export async function markersAskedFor({ content, typed, signal }) {
    const markers = settingMarkersIn(content);
    if (!markers.length) return true;
    // With what each holds now: "bigger" and "put it back" ask for a direction.
    const now = readSettable(getSetting);
    return askedFor({ typed, said: markers.map(m => `set ${m.key.replace(/_/g, ' ')} from ${flat(String(now[m.key]))} to ${flat(m.value).slice(0, 60)}`).join('; '), signal });
}

const plainId = (text) => String(text ?? '').trim().toLowerCase().replace(/^\[*\s*(?:go:)?settings:/, '').replace(/\]+$/, '');
const asKey = (text) => plainId(text).replace(/[\s-]+/g, '_');

/** The entry an id, a row's name, a search link's name or a few words mean, with the other matches. */
function resolveEntry(words, lang) {
    const offered = offeredEntries({ desktop: onDesktop(), refused: settingRefused });
    const id = plainId(words);
    const exact = offered.find(e => e.id === id || e.id === id.replace(/[\s_]+/g, '-')) ?? offered.find(e => (e.keys ?? []).includes(asKey(words)));
    if (exact) return { entry: exact, others: [] };
    const hits = searchSettings(String(words ?? ''), { lang, limit: OTHERS + 1, desktop: onDesktop() }).map(h => settingEntry(h.id)).filter(e => e !== null);
    const links = linksNamed(words).length ? offered.find(e => e.id === 'search-links') : undefined;
    const entry = links ?? hits[0];
    return { entry, others: hits.filter(e => e !== entry).slice(0, OTHERS) };
}

const ago = (minutes) => (minutes < 1 ? 'just now' : minutes < 90 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`);

/** The assistant's own changes to a setting in the last day, for "put it back". */
function recentLine(entry, keys) {
    const recent = recentChanges(entry, keys).map(({ before, after, minutesAgo }) => {
        if (entry !== 'search-links') return `${ago(minutesAgo)} you changed ${Object.keys(after)[0]}, which was ${before.was ?? 'at its default'}`;
        const name = flat(after.name ?? '');
        if (after.manifest === null) return `${ago(minutesAgo)} ${name} was removed (Undo beside that change brings it back)`;
        return after.manifest ? `${ago(minutesAgo)} ${name} was added` : `${ago(minutesAgo)} ${name} was turned ${after.enabled ? 'on' : 'off'}`;
    });
    return recent.length ? `Your last changes here, newest first: ${recent.join('; ')}. To put one back, change it to what it was.` : '';
}

/** What a request already asked for is met with: a model that asks back leaves the learner to say it twice. */
const CALL_NOW = 'When they asked for it, call it now and never ask first whether to: an Undo or a press of theirs always follows.';

/** Their search links by name, so that "turn Google off" is known to mean one of them. */
function linkNames() {
    const links = listProviders({ kind: 'search_provider' });
    const named = links.slice(0, LINKS_NAMED).map(p => `${flat(String(p.name || p.label)).slice(0, 24)} (${p.enabled ? 'on' : 'off'})`).join(', ');
    return links.length > LINKS_NAMED ? `${named} and ${links.length - LINKS_NAMED} more` : named || 'none';
}

/** How an entry is changed, in the words its level allows. */
function howLines(/** @type {SettingsIndexEntry} */ entry, guide, spoken = false) {
    if (guide.readOnly) return [`You cannot change this one. ${guide.readOnly} Say why in a few words${spoken ? ', and where they find it' : ' and give them its button'}.`];
    if (guide.act === 'marker') {
        const keys = (entry.keys ?? []).filter(key => SETTABLE_KEYS.includes(key));
        if (spoken) return [`How to change it: call set_look with ${keys.join(' or ')} and its new value.`];
        const markers = keys.map(key => `[[set:${key}:VALUE]]`);
        return [`How to change it: write ${markers.join(' or ')} on a line of its own in your answer. The values it takes are in your instructions, under CHANGING A SETTING. The app applies it at once and shows Undo.`];
    }
    if (guide.act === 'break') {
        if (spoken) return ['How to add days: call prepare_days_off. Taking days out is done by them, on this page.'];
        return ['How to add days: write one ```break block, as your instructions say under DAYS OFF. The app shows what the days do, and they press Add days off. Taking days out is done by them, on this page.'];
    }
    if (guide.act === 'links') {
        const links = listProviders({ kind: 'search_provider' });
        return [
            `The links, each with the site it opens:\n${links.map(p => `- ${flat(String(p.name || p.label))}: ${p.enabled ? 'on' : 'off'}, ${linkHost(p.urlTemplate)}${p.builtin ? '' : ', added by them'}`).join('\n')}`,
            'How to change it: call add_search_link with a name and the site\'s own search address ({query} where the words go), switch_search_link to turn one on or off, or remove_search_link for one they added. ' + (spoken ? 'Each is only prepared and waits for their press.' : 'Adding and switching are saved at once when their own words asked for it; removing always waits for their press.'),
            CALL_NOW,
        ];
    }
    const rows = Object.keys(guide.rows ?? {}).map(key => `- ${key} ("${fillKey(guide.rows[key].label, {})}"): now ${inWords(key)}; takes ${takes(key)}`);
    const left = Object.entries(guide.leave ?? {}).map(([key, why]) => `- ${key}: not yours to change. ${why}`);
    return [
        `How to change it: call change_setting with one of these and its new value. ${guide.act === 'apply' && !spoken
            ? 'It is saved at once when their own words asked for it.'
            : 'It is only prepared: they see now and after, and press Apply.'} ${CALL_NOW}\n${[...rows, ...left].join('\n')}`,
    ];
}

/** `{ context, count, label, summary }`, the app's own words and not library text. */
const answer = (context, label, summary, more = {}) => ({ own: true, context, count: 1, label, summary, ...more });
/** Nothing came of it, so the same call may be made again: what it lacked may be there by then. */
const refuse = (why, label) => answer(`NOT CHANGED: ${why}`, label, 'not changed', { count: 0, again: true });

const ON_WORDS = /^(on|true|yes|enabled?|1)$/i;
const OFF_WORDS = /^(off|false|no|disabled?|0)$/i;

/** A name and an address from one line, whichever came first and whatever stands between them. */
function nameAndAddress(line) {
    const text = String(line ?? '').trim();
    const bar = text.match(/^<?(https?:\/\/[^\s|]+)>?\s+\|\s*(.+)$/i);
    if (bar) return { name: bar[2], url: bar[1] };
    const m = text.match(/^(.*?)["'`<]*(https?:\/\/.*)$/is);
    if (!m) {
        const cut = text.indexOf('|');
        return cut < 0 ? { name: '', url: text } : { name: text.slice(0, cut), url: text.slice(cut + 1) };
    }
    return { name: m[1].replace(/[\s|,:;=–—-]+$/, ''), url: m[2] };
}

/**
 * The settings tools a turn starts with, beyond the two readers: `open_setting`
 * alone. What it brings belongs to this turn: a change is taken only for what was
 * opened in it.
 * @param {{ typed: () => string[], acceptLanguage?: string, signal?: AbortSignal, spoken?: boolean, opened?: Map<string, import('./settingsGuide.js').GuideEntry> }} turn
 *   `typed`: what the learner typed in this turn and just before it (server/askedFor.js `typedMessages`)
 *   `spoken`: a talk (server/talk/lookups.js), where nothing is typed and no marker is written: every change waits
 *   for a press. `opened`: the entries read so far, for a caller whose turns belong together
 */
export function settingActionTools({ typed, acceptLanguage = '', signal, spoken = false, opened = new Map() }) {
    /** @type {SettingChange[]} */
    const made = [];
    let count = 0;

    // One address is one new link, whatever each call names it and before it has an id.
    const target = (/** @type {SettingChange} */ c) => JSON.stringify([c.what, c.key, c.after, c.what === 'link_add' ? null : c.link?.id, c.link?.url, c.enabled]);

    /** The change before this one. A round's calls run side by side, and each is judged against what the last one did. */
    let last = Promise.resolve();
    /** @type {typeof carryOutNow} */
    const carryOut = (...what) => {
        const mine = last.then(() => carryOutNow(...what));
        last = mine.then(() => {}, () => {});
        return mine;
    };

    /** Make the change or leave it waiting, and say which. */
    async function carryOutNow(/** @type {SettingChange} */ change, label, { atOnce, said = changeLine(change), link = null, why = '' }) {
        const line = changeLine(change);
        const saved = () => made.find(c => c.state === 'applied' && target(c) === target(change));
        const savedAlready = () => answer(`ALREADY SAVED: ${changeLine(saved() ?? change)}. It is done, with Undo under your answer.`, label, 'already saved');
        // A link stays added for the rest of the turn; a setting can be put there and back.
        if (change.what === 'link_add' && saved()) return savedAlready();
        if (made.some(c => c.state === 'waiting' && target(c) === target(change))) return answer(`ALREADY PREPARED: ${line}. It waits for their press under your answer.`, label, 'already prepared');
        if (count >= MAX_CHANGES_PER_TURN) return refuse(`one answer changes at most ${MAX_CHANGES_PER_TURN} things. Say what is done and what is left.`, label);
        count++;
        const yes = atOnce && await askedFor({ typed: typed(), said, link, signal });
        // Stopped while it was being judged: nothing is written for an answer nobody waits for.
        signal?.throwIfAborted();
        if (yes) {
            let done;
            try { done = applyChange(change); } catch (e) {
                if (!(Number(/** @type {any} */ (e)?.status) < 500)) throw e;
                // Asked for twice in one round: the first one made it.
                if (saved()) return savedAlready();
                return refuse(/** @type {Error} */ (e).message, label);
            }
            made.push(done);
            return answer(`SAVED: ${line}. It is done, with Undo under your answer. Say so in one short sentence.`, label, 'saved', { change: done });
        }
        made.push(change);
        const reason = why || (spoken ? ' In a talk every change waits for their press; a spoken yes does not do it.' : atOnce ? ' It was not saved at once because their own typed words do not plainly ask for exactly this.' : '');
        return answer(`NOT CHANGED YET: ${line}. It stands under your answer with "${PRESS[change.what]}" to press.${reason} Say in one short sentence what you prepared, beginning with "I prepared" in their language, so that it is still true after they press; the box says what to press. Never say it is done.`, label, 'waits for their press', { change });
    }

    const linkTitle = () => settingNames(settingEntry('search-links'), uiLanguage(acceptLanguage)).title;

    const changeSetting = {
        name: 'change_setting',
        minArg: 3,
        maxArg: 400,
        get arg() { return spoken ? 'the setting\'s row as open_setting named it, and its new value, as "row = value"' : `the setting's row and its new value, as "row = value". ${rowsOpen()}`; },
        why: spoken ? 'preparing a new value for a setting you opened with open_setting, when they asked for that change. Take the row and the value from what open_setting said' : 'changing a setting you opened with open_setting in this turn, when they asked for that change. The result says whether it is saved or waits for their press',
        get params() {
            return {
                properties: {
                    setting: { type: 'string', description: spoken ? 'the row to change, as open_setting named it' : `the row to change. ${rowsOpen()}` },
                    value: { type: 'string', description: 'its new value, one it takes' },
                },
                required: ['setting', 'value'],
            };
        },
        fromArgs(v) {
            const row = v.setting ?? v.key ?? v.row ?? v.name;
            return row == null || v.value == null ? '' : `${String(row).trim()} = ${String(v.value).trim()}`;
        },
        note: (q) => `Changing “${q}”`,
        async run(line) {
            const m = String(line).match(/^\s*([^=]+?)\s*=\s*(.*)$/s) ?? String(line).match(/^\s*([\w-]+)\s*(?::|→|->|\s)\s*(.+)$/s);
            if (!m) return refuse('say it as "row = value".', quoted(line));
            const key = asKey(m[1]);
            const rows = [...opened].flatMap(([id, guide]) => (guide.act === 'apply' || guide.act === 'ask' ? Object.entries(guide.rows ?? {}).map(([k, row]) => ({ id, key: k, row, alone: Object.keys(guide.rows ?? {}).length === 1 })) : []));
            const hit = rows.find(r => r.key === key) ?? rows.find(r => r.alone && asKey(r.id) === key) ?? rows.find(r => asKey(r.row.label) === key);
            if (!hit) {
                const known = changeableRow(key)?.entry ?? (settingGuide(key.replace(/_/g, '-')) ? key.replace(/_/g, '-') : '');
                return refuse(known ? `read it first: call open_setting with ${known}.` : `"${quoted(m[1])}" is not a setting you can change. ${rowsOpen()}`, quoted(m[1]));
            }
            const label = settingNames(settingEntry(hit.id), uiLanguage(acceptLanguage)).title;
            const { change, same, refused } = proposeSetting(hit.key, m[2]);
            if (same !== undefined) return answer(`ALREADY SO: "${hit.row.label}" is ${same}. Nothing to change.`, label, 'already so');
            if (!change) return refuse(refused ?? 'that value cannot be used.', label);
            const guide = settingGuide(hit.id);
            return carryOut(change, label, { atOnce: guide?.act === 'apply', said: `${changeLine(change)}. What it is: ${guide?.does}`,
                why: guide?.act === 'ask' ? ' This kind of change is always theirs to press.' : '' });
        },
    };
    function rowsOpen() {
        const keys = [...opened.values()].flatMap(g => (g.act === 'apply' || g.act === 'ask' ? Object.keys(g.rows ?? {}) : []));
        return keys.length ? `Opened in this turn: ${keys.join(', ')}` : 'None is open in this turn: call open_setting first.';
    }

    const addLink = {
        name: 'add_search_link',
        minArg: 8,
        maxArg: 640,
        arg: 'the site\'s name, a bar, and its search address with {query} where the words go, e.g. "PubChem | https://pubchem.ncbi.nlm.nih.gov/#query={query}"',
        why: 'adding a site to their search links when they asked for it. Give the site\'s own real search address; when you are not sure of it, say so instead of guessing',
        params: {
            properties: {
                name: { type: 'string', description: 'the site\'s name, at most 24 characters' },
                address: { type: 'string', description: 'its search address, https, with {query} where the words go' },
            },
            required: ['name', 'address'],
        },
        fromArgs(v) {
            const url = v.address ?? v.url ?? v.link;
            return url == null ? '' : `${String(v.name ?? '').trim()} | ${String(url).trim()}`;
        },
        note: (q) => `Adding the search link “${q}”`,
        async run(line) {
            const { name, url } = nameAndAddress(line);
            const { change, existing, refused } = proposeLinkAdd(name, url);
            if (existing) {
                return answer(`ALREADY THERE: "${flat(existing.name)}" is one of their search links, opens ${linkHost(existing.url)} and is ${existing.enabled ? 'on' : `off. To turn it on, call switch_search_link with "${flat(existing.name)} on"`}.${existing.same ? '' : ' The address you gave is another one and was not added: two links cannot share a name.'}`, flat(existing.name), 'already there');
            }
            if (!change?.link) return refuse(refused ?? 'that address cannot be a search link.', quoted(name) || linkTitle());
            return carryOut(change, change.link.name, { atOnce: true, link: { url: change.link.url } });
        },
    };

    const switchLink = {
        name: 'switch_search_link',
        minArg: 4,
        arg: 'a link\'s name and on or off, e.g. "Google off"',
        why: 'turning one of their search links on or off when they asked for it',
        params: {
            properties: {
                name: { type: 'string', description: 'the link\'s name, as open_setting listed it' },
                state: { type: 'string', enum: ['on', 'off'] },
            },
            required: ['name', 'state'],
        },
        fromArgs(v) {
            const state = v.state ?? v.enabled ?? v.on ?? v.value;
            return v.name == null || state == null ? '' : `${String(v.name).trim()} ${state === true ? 'on' : state === false ? 'off' : String(state).trim()}`;
        },
        note: (q) => `Switching the search link “${q}”`,
        async run(line) {
            const m = String(line).trim().match(/^(.*?)[\s:=,|]+(\S+)$/s);
            const on = m ? ON_WORDS.test(m[2]) : false;
            if (!m || (!on && !OFF_WORDS.test(m[2]))) return refuse('say the link\'s name and then on or off, e.g. "Google off".', quoted(line));
            const { change, same, refused } = proposeLinkSwitch(m[1], on);
            if (same !== undefined) return answer(`ALREADY SO: ${same}. Nothing to change.`, quoted(m[1]), 'already so');
            if (!change?.link) return refuse(refused ?? 'there is no such link.', quoted(m[1]));
            return carryOut(change, flat(change.link.name), { atOnce: true });
        },
    };

    const removeLink = {
        name: 'remove_search_link',
        minArg: 1,
        param: 'name',
        arg: 'the name of a link they added, as open_setting listed it',
        why: 'preparing the removal of a search link they added, when they asked for it. It always waits for their press',
        note: (q) => `Preparing to remove the search link “${q}”`,
        async run(line) {
            const { change, refused } = proposeLinkRemove(line);
            if (!change?.link) return refuse(refused ?? 'there is no such link.', quoted(line));
            return carryOut(change, flat(change.link.name), { atOnce: false, why: ' Removing one is always theirs to press.' });
        },
    };

    const bringing = { apply: [changeSetting], ask: [changeSetting], links: [addLink, switchLink, removeLink], marker: [] };

    // A talk declares its tools once, so there the ones it brings stand beside it from the start.
    return [...(spoken ? [changeSetting, addLink, switchLink, removeLink] : []), {
        name: 'open_setting',
        param: 'setting',
        arg: 'one setting: its id from find_setting, or a few words for it, e.g. "search links", "new cards a day", "web search"',
        get why() {
            return 'reading one setting in full: what it does, what changing it changes, what it is set to and how it is changed. Always the first step when they ask to change something about the app (add a search link, more reviews a day, turn something on or off): it brings the tool that makes the change, when there is one. '
                + `Their search links, the sites that open with a topic filled in, are ${linkNames()}. To turn one of these on or off, or to add or remove a site, open "search links"; your own web search is another setting`;
        },
        note: (q) => `Reading about the setting “${q}”`,
        // Named here so that a call made before the reading is told where to begin.
        brings: [changeSetting, addLink, switchLink, removeLink].map(t => t.name),
        async run(words) {
            const lang = uiLanguage(acceptLanguage);
            const { entry, others } = resolveEntry(words, lang);
            const guide = entry && settingGuide(entry.id);
            if (!entry || !guide) return answer(`No setting matches "${quoted(words)}". Try other words, or read_settings on a page.`, quoted(words), 'no setting found', { count: 0 });
            opened.set(entry.id, guide);
            const context = [
                `THE SETTING ${entry.id}: ${settingPath(entry, lang)}`,
                `What it does: ${guide.does}`,
                `What changing it changes: ${guide.changes}`,
                // The rows it can change are listed with their values below.
                ...(guide.rows || guide.act === 'links' ? [] : [`Now: ${entryNow(entry)}`]),
                ...howLines(entry, guide, spoken),
                recentLine(entry.id, entry.keys ?? []),
                others.length ? `Other settings these words match: ${others.map(e => `${e.id} (${settingNames(e, lang).title})`).join(', ')}.` : '',
                spoken ? '' : `Its button, on a line of its own at the end of your answer: [[go:settings:${entry.id}]]`,
            ].filter(Boolean).join('\n');
            return answer(context, settingNames(entry, lang).title, 'read', { reveal: bringing[guide.act ?? 'marker'] });
        },
    }];
}
