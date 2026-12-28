// A change to a setting or a search link that the assistant asks for: judged here,
// then made or only prepared, always on record, always able to go back.
//
// The model names a row and a value in words. Nothing of its text is trusted:
//
//   - which rows can be changed at all, and at which level, is
//     server/settingsGuide.js. A row that is not in a guide's `rows` is refused
//     whatever the model or a request says;
//   - the value is read by the kind the row's own validator takes and stored by
//     the settings' one writer (server/settingsWriter.js); a link's address goes
//     through server/searchProviders.js, the same as one typed in Settings;
//   - what is there now is compared before anything is replaced (`expect`), so a
//     value changed since the box was drawn is never overwritten unseen;
//   - every change made is a row of `assistant_edits` with what was there before,
//     and Undo restores from it, unless the setting was changed again since.
//
// Who may make a change AT ONCE is decided in server/settingActions.js (the
// learner's own typed words, server/askedFor.js). This module only does it.
//
// A change as the chat stores and draws it (on the lookup's action row):
//   { ref, what, state: 'applied' | 'waiting', edit?, … }
//     what 'setting'      entry, key, label, before (the stored row, null: never
//                         written), after, from and to (the two in words, below)
//     what 'link_add'     link { name, url }
//     what 'link_switch'  link { id, name, url }, enabled (what it becomes)
//     what 'link_remove'  link { id, name, url }
// A value in words is data the page translates: { k: key } · { n } · { n, unit:
// 'percent' } · { n, times: true } · { colour } · { list: [keys] } · { text }.

import crypto from 'node:crypto';
import db from './database.js';
import { VISUAL_KIND_IDS } from './ai.js';
import { EditError } from './assistantEdits.js';
import { pressedOn, readSettingsBefore } from './assistantSettings.js';
import { logActivity } from './activityLog.js';
import { fillKey, k } from './clientError.js';
import { getFeedSettings } from './feed.js';
import { oneLine, projectColour } from './projectFields.js';
import { providerIdFor } from './providerId.js';
import { deleteProvider, getProvider, KIND_SEARCH_PROVIDER, listProviders, PROVIDER_SURFACES, saveProvider, setProviderEnabled, validateManifest } from './searchProviders.js';
import { changeableRow } from './settingsGuide.js';
import { SETTINGS } from './settingsSchema.js';
import { getGateConfig, getSetting } from './settingsStore.js';
import { checkSetting, restoreSetting, writeSettingChecked } from './settingsWriter.js';
import { FEED_NAME, GATE_NAME, UNSET, flat } from './settingsTools.js';

/** @typedef {{ k?: string, n?: number, unit?: 'percent', times?: boolean, colour?: string, list?: string[], text?: string }} Said */
/** @typedef {{ id?: string, name: string, url: string }} ChangeLink */
/**
 * @typedef {{ ref: string, what: 'setting' | 'link_add' | 'link_switch' | 'link_remove', state: 'applied' | 'waiting', edit?: number,
 *   entry: string, key?: string, label?: string, before?: string | null, after?: string, from?: Said, to?: Said,
 *   link?: ChangeLink, enabled?: boolean }} SettingChange
 */

const ref = () => `set:${crypto.randomUUID()}`;
const nowIso = () => new Date().toISOString();
const raw = (key) => getSetting(key, null);

// ---- What a row holds, and how it is said ----------------------------------------

/**
 * What the app does with the row as it is: the stored value, or the default its own
 * reader falls back to when the row was never written.
 * @param {string} key
 * @returns {string}
 */
export function inEffect(key) {
    if (Object.hasOwn(FEED_NAME, key)) return String(getFeedSettings()[FEED_NAME[key]]);
    if (Object.hasOwn(GATE_NAME, key)) return String(getGateConfig()[GATE_NAME[key]]);
    const stored = raw(key);
    if (stored != null && (stored !== '' || SETTINGS[key]?.validate?.allows.kind === 'list')) return String(stored);
    // UNSET is a line for the model; its first word is the value.
    const word = String(UNSET[key] ?? '').split(/[,;: ]/)[0];
    const { kind, values = [] } = SETTINGS[key]?.validate?.allows ?? {};
    if (kind === 'switch') return values.find(v => ON.has(v) === ON.has(word)) ?? word;
    return parseValue(key, word).value ?? word;
}

const nearest = (levels, n) => levels.reduce((best, v, i) => (Math.abs(Number(v) - n) < Math.abs(Number(levels[best]) - n) ? i : best), 0);

/**
 * A stored value as the page would say it.
 * @param {string} key
 * @param {string} value
 * @returns {Said}
 */
export function sayValue(key, value) {
    const row = changeableRow(key)?.row;
    const kind = SETTINGS[key]?.validate?.allows.kind;
    const n = Number(value);
    if (kind === 'list') {
        const names = String(value).split(',').filter(v => row?.values?.[v]).map(v => /** @type {string} */ (row?.values?.[v]));
        return names.length ? { list: names } : { k: k("None") };
    }
    if (row?.values && Object.hasOwn(row.values, value)) {
        const name = row.values[value];
        return row.times && name.includes('{{n}}') ? { k: name, n, times: true } : { k: name };
    }
    if (kind === 'colour') return { colour: value };
    if (row?.levels && Number.isFinite(n)) return { n: nearest(row.levels, n) + 1 };
    if (row?.percent && Number.isFinite(n)) return { n: Math.round(n * 100), unit: 'percent' };
    if (kind === 'number' && Number.isFinite(n)) return { n };
    return { text: flat(String(value)).slice(0, 80) };
}

/** A value in words, in English, for the model. */
export function saidInEnglish(/** @type {Said} */ said) {
    if (said.list) return said.list.join(', ');
    if (said.k) return fillKey(said.k, { n: said.n });
    if (said.colour) return said.colour;
    if (said.unit === 'percent') return `${said.n}%`;
    return String(said.n ?? said.text ?? '');
}

// ---- A value in the model's words ------------------------------------------------

const ON = new Set(['on', 'true', 'yes', '1', 'enabled', 'enable']);
const OFF = new Set(['off', 'false', 'no', '0', 'disabled', 'disable']);
const plain = (text) => String(text ?? '').normalize('NFKC').trim().replace(/^["'“‘`]+|["'”’`.]+$/g, '').replace(/\s+/g, ' ').trim();

/** The values a changeable row may be given, each with its name: what `open_setting` lists. */
export function offeredValues(key) {
    const row = changeableRow(key)?.row;
    const { kind, values = [] } = SETTINGS[key]?.validate?.allows ?? { kind: 'text' };
    if (!row || (kind !== 'choice' && kind !== 'switch')) return [];
    return (row.offer ?? values).map(v => ({
        // One word for on and off, however the row spells it.
        word: row.words?.[v] ?? (kind === 'switch' ? (ON.has(v) ? 'on' : 'off') : v),
        value: v,
        name: saidInEnglish(sayValue(key, v)),
    }));
}

/** What a row holds now, in the words `takes` lists. */
export function inWords(key) {
    const now = inEffect(key);
    return offeredValues(key).find(o => o.value === now)?.word ?? saidInEnglish(sayValue(key, now));
}

/** What a row takes, in one phrase for the model. */
export function takes(key) {
    const row = changeableRow(key)?.row;
    const allows = SETTINGS[key]?.validate?.allows;
    if (!row || !allows) return '';
    if (allows.kind === 'choice' || allows.kind === 'switch') {
        return `one of: ${offeredValues(key).map(o => (o.name.toLowerCase() === o.word || row.words ? o.word : `${o.word} (${o.name})`)).join(', ')}`;
    }
    if (allows.kind === 'list') return `${row.lists}: ${Object.entries(row.values ?? {}).map(([v, name]) => `${v} (${name})`).join(', ')}`;
    if (allows.kind === 'colour') return 'a colour as #rrggbb';
    if (row.levels) return `a whole number from 1 to ${row.levels.length}`;
    if (row.percent) return 'a percentage from 1 to 100';
    return `a whole number from ${allows.min} to ${allows.max}`;
}

/**
 * The model's words for a value, as the row stores it: `{ value }`, or `{ refused }`
 * with what the row takes. What comes out has passed the row's own validator.
 * @param {string} key
 * @param {string} words
 * @returns {{ value?: string, refused?: string }}
 */
export function parseValue(key, words) {
    const row = changeableRow(key)?.row;
    const allows = SETTINGS[key]?.validate?.allows;
    if (!row || !allows) return { refused: 'That setting cannot be changed from here.' };
    const said = plain(words);
    const low = said.toLowerCase();
    const no = { refused: `"${flat(said).slice(0, 60)}" is not a value it takes. It takes ${takes(key)}.` };
    if (!said) return no;
    let value = null;
    if (allows.kind === 'choice' || allows.kind === 'switch') {
        const offered = offeredValues(key);
        const bare = low.replace(/^[x×]\s*(?=\d)|(?<=\d)\s*[x×]$/g, '');
        const hit = offered.find(o => o.word === low) ?? offered.find(o => o.value === (row.times ? bare : low))
            // "on", or the page's own name for it: never where those would read the
            // wrong way round (`words`).
            ?? (row.words ? undefined : offered.find(o => o.name.toLowerCase() === low)
                ?? offered.find(o => (o.word === 'on' && ON.has(low)) || (o.word === 'off' && OFF.has(low))));
        value = hit?.value ?? null;
    } else if (allows.kind === 'list') {
        const names = Object.entries(row.values ?? {});
        const parts = /^(none|nothing|empty|\(none\)|\[\])$/.test(low) ? [] : low.split(/\s*[,;]\s*/).filter(Boolean);
        const ids = parts.map(p => names.find(([id, name]) => id === p || name.toLowerCase() === p)?.[0]);
        if (ids.includes(undefined)) return no;
        value = VISUAL_KIND_IDS.filter(id => ids.includes(id)).join(',');
    } else if (allows.kind === 'colour') {
        value = projectColour(said);
    } else if (row.levels) {
        value = /^\d{1,3}$/.test(said) ? row.levels[Number(said) - 1] ?? null : null;
    } else if (row.percent) {
        const m = said.replace(',', '.').match(/^(\d{1,3}(?:\.\d+)?)\s*(%|percent)?$/i);
        // "0.8" is the stored fraction, "80" and "80%" what the page shows; a bare
        // "1" could be either end, so it is asked again.
        const n = m && said !== '1' ? (m[2] || Number(m[1]) > 1 ? Number(m[1]) / 100 : Number(m[1])) : NaN;
        // 0 is stored as "never set" (the page takes 1 to 100).
        value = n >= 0.01 && n <= 1 ? String(Math.round(n * 100) / 100) : null;
    } else if (allows.kind === 'number') {
        value = /^\d{1,6}$/.test(said) ? String(Number(said)) : null;
    }
    if (value === null) return no;
    try { return { value: checkSetting(key, value) }; } catch (e) {
        // Not theirs to set here (server/extension.js `settingRefusal`): the reason, not "a bad value".
        return Number(/** @type {any} */ (e)?.status) === 403 ? { refused: flat(/** @type {Error} */ (e).message) } : no;
    }
}

// ---- Proposing: what would change, judged, nothing written ------------------------

/** What a proposal came to: a change, the thing already being so, or why not. */
/** @typedef {{ change?: SettingChange, same?: string, refused?: string }} Proposal */

/** The change as the box draws it. */
function settingChange(key, after) {
    const known = changeableRow(key);
    if (!known) throw new EditError(400, k('The assistant cannot change that setting.'));
    return /** @type {SettingChange} */ ({
        ref: ref(), what: 'setting', state: 'waiting', entry: known.entry, key, label: known.row.label,
        before: raw(key), after, from: sayValue(key, inEffect(key)), to: sayValue(key, after),
    });
}

/**
 * @param {string} key
 * @param {string} words
 * @returns {Proposal}
 */
export function proposeSetting(key, words) {
    const { value, refused } = parseValue(key, words);
    if (value === undefined) return { refused };
    if (sameStored(key, inEffect(key), value)) return { same: saidInEnglish(sayValue(key, value)) };
    return { change: settingChange(key, value) };
}

/** Two stored values that mean the same. */
function sameStored(key, a, b) {
    if (a === b) return true;
    const kind = SETTINGS[key]?.validate?.allows.kind;
    if (kind === 'fraction' || kind === 'number') return Number(a) === Number(b);
    if (kind === 'list') return [...new Set(a.split(','))].sort().join() === [...new Set(b.split(','))].sort().join();
    if (kind === 'colour') return a.toLowerCase() === b.toLowerCase();
    return false;
}

const LINK_NAME_MAX = 24;
const nameOf = (p) => String(p.name || p.label);
const linkOf = (p) => ({ id: p.id, name: nameOf(p), url: p.urlTemplate });
const sameName = (a, b) => a.normalize('NFKC').toLowerCase() === b.normalize('NFKC').toLowerCase();

/** The host a link's address opens, as the browser would read it. */
export function linkHost(url) {
    try { return new URL(String(url).replace(/\{lang\}/g, 'en').replace(/\{query\}/g, 'x')).hostname; } catch { return ''; }
}

/**
 * An address in the model's words as a template: the usual ways to mark where the
 * words go become `{query}`, a host in another script is written as the browser
 * resolves it (so a look-alike letter shows), and nothing invisible is left in it.
 */
function linkTemplate(words) {
    let url = String(words ?? '').trim().replace(/^[<"'`]+|[>"'`]+$/g, '');
    if (/[\s\p{C}]/u.test(url)) return null;
    url = url.replace(/%7B(query|lang)%7D/gi, '{$1}').replace(/%s|\{(?:searchTerms|search|q|term|terms|topic)\}/gi, '{query}').replace(/\{(QUERY|LANG)\}/gi, (_, p) => `{${p.toLowerCase()}}`);
    const m = url.match(/^(https?:\/\/)([^/?#]*)(.*)$/i);
    if (!m) return url;
    // What a browser would take for a slash the reader takes for part of the site.
    if (url.includes('\\')) return null;
    let host = m[2];
    // eslint-disable-next-line no-control-regex
    if (/[^\x00-\x7f]/.test(host)) {
        try { host = new URL(`https://${host}`).host; } catch { return null; }
    }
    // eslint-disable-next-line no-control-regex
    return m[1].toLowerCase() + host + m[3].replace(/[^\x00-\x7f]/gu, c => encodeURIComponent(c));
}

const manifestOf = (name, url, id) => ({ id, kind: KIND_SEARCH_PROVIDER, label: name, name, icon: 'search', urlTemplate: url, surfaces: [...PROVIDER_SURFACES] });

/**
 * A search link to add. One already there under that name or address is not added
 * again: the answer names it.
 * @param {string} nameWords
 * @param {string} urlWords
 * @returns {Proposal & { existing?: { id: string, name: string, url: string, enabled: boolean, same: boolean } }} `same`: that very address
 */
export function proposeLinkAdd(nameWords, urlWords) {
    const url = linkTemplate(urlWords);
    if (!url) return { refused: 'That is not an address. Give the site\'s search address on one line, with {query} where the words go.' };
    // Their own characters only: a name that reorders or hides text is not a name.
    const name = oneLine(plain(nameWords).replace(/[\p{Cf}\p{Cc}]/gu, '') || linkHost(url).replace(/^www\./, ''), LINK_NAME_MAX);
    if (!name) return { refused: `Give it a name of at most ${LINK_NAME_MAX} characters.` };
    const all = listProviders({ kind: KIND_SEARCH_PROVIDER });
    const there = all.find(p => p.urlTemplate === url) ?? all.find(p => sameName(nameOf(p), name));
    if (there) return { existing: { ...linkOf(there), enabled: there.enabled, same: there.urlTemplate === url } };
    const judged = validateManifest(manifestOf(name, url, providerIdFor(name, all.map(p => p.id))));
    if (!judged.ok) return { refused: `${judged.error}. An address looks like https://example.org/search?q={query}.` };
    return { change: { ref: ref(), what: 'link_add', state: 'waiting', entry: 'search-links', link: { name, url: judged.manifest.urlTemplate } } };
}

/** The link a few words name: its id, its name or its label. Null when none or several do. */
export function findLink(words) {
    const said = plain(words);
    const all = listProviders({ kind: KIND_SEARCH_PROVIDER });
    return all.find(p => p.id === said.toLowerCase()) ?? all.find(p => sameName(nameOf(p), said) || sameName(p.label, said))
        ?? (said.length >= 3 && all.filter(p => nameOf(p).toLowerCase().includes(said.toLowerCase())).length === 1
            ? all.find(p => nameOf(p).toLowerCase().includes(said.toLowerCase())) : undefined) ?? null;
}

const noLink = (words) => ({ refused: `There is no search link called "${flat(plain(words)).slice(0, 60)}". The links are: ${listProviders({ kind: KIND_SEARCH_PROVIDER }).map(p => flat(nameOf(p))).join(', ')}.` });

/** @returns {Proposal} */
export function proposeLinkSwitch(words, enabled) {
    const link = findLink(words);
    if (!link) return noLink(words);
    if (link.enabled === enabled) return { same: `${flat(nameOf(link))} is ${enabled ? 'on' : 'off'}` };
    return { change: { ref: ref(), what: 'link_switch', state: 'waiting', entry: 'search-links', link: linkOf(link), enabled } };
}

/** @returns {Proposal} */
export function proposeLinkRemove(words) {
    const link = findLink(words);
    if (!link) return noLink(words);
    if (link.builtin) return { refused: `${flat(nameOf(link))} is built in: it can be switched off, not removed.` };
    return { change: { ref: ref(), what: 'link_remove', state: 'waiting', entry: 'search-links', link: linkOf(link) } };
}

// ---- Making a change, on record --------------------------------------------------

function record(kind, source, before, after) {
    return Number(db.prepare('INSERT INTO assistant_edits (kind, target_id, source, before, after, applied_at) VALUES (?, 0, ?, ?, ?, ?)')
        .run(kind, String(source).slice(0, 80), JSON.stringify(before), JSON.stringify(after), nowIso()).lastInsertRowid);
}

/** The same change against what is there now: what a box out of date redraws from. */
function fresh(change) {
    if (change.what === 'setting') return { ...settingChange(change.key, change.after), ref: change.ref };
    if (change.what === 'link_add') return change;
    const p = getProvider(change.link.id);
    return p ? { ...change, link: linkOf(p) } : null;
}

const stale = (change) => new EditError(409, k('This was changed after the assistant prepared it. Nothing was written.'), { change: fresh(change), gone: fresh(change) === null });

/**
 * Do it: judged again, compared with what the change says is there, written, and
 * recorded. Returns the change as applied, with its record's id.
 * @param {SettingChange} change
 * @returns {SettingChange}
 */
export function applyChange(change) {
    let edit = 0;
    if (change.what === 'setting') {
        const key = String(change.key);
        const known = changeableRow(key);
        const after = String(change.after ?? '');
        const kind = SETTINGS[key]?.validate?.allows.kind;
        // A row outside the guide, or a value the assistant is not offered (a
        // photo it cannot choose, a 0 that reads as unset), whoever sent it.
        if (!known || (known.row.offer && !known.row.offer.includes(after)) || (kind === 'fraction' && !(Number(after) >= 0.01))) {
            throw new EditError(400, k('The assistant cannot change that setting.'));
        }
        if (raw(key) !== (change.before ?? null)) throw stale(change);
        db.transaction(() => {
            const before = raw(key);
            // In words too: what a row never written meant is gone once it is written.
            const was = inWords(key);
            const stored = writeSettingChecked(key, after);
            edit = record('setting', change.ref, { [key]: before, was }, { [key]: stored });
        })();
    } else if (change.what === 'link_add') {
        const again = proposeLinkAdd(change.link?.name ?? '', change.link?.url ?? '');
        if (again.existing) throw new EditError(409, k('There is already a search link with this name or address.'), { change, gone: false, same: again.existing.same });
        if (!again.change?.link) throw new EditError(400, k('That address cannot be a search link.'));
        const { name, url } = again.change.link;
        const id = providerIdFor(name, listProviders().map(p => p.id));
        db.transaction(() => {
            const saved = saveProvider(manifestOf(name, url, id));
            if (!saved.ok) throw new EditError(400, saved.messageKey, {}, saved.params);
            edit = record('search_link', change.ref, { id, manifest: null }, { id, name, manifest: manifestOf(name, url, id), enabled: true });
        })();
        change = { ...change, link: { id, name, url } };
    } else if (change.what === 'link_switch' || change.what === 'link_remove') {
        const id = String(change.link?.id ?? '');
        const p = getProvider(id);
        if (!p || p.urlTemplate !== change.link?.url) throw stale({ ...change, link: { ...change.link, id } });
        const { enabled, builtin, ...manifest } = p;
        if (change.what === 'link_switch') {
            const next = change.enabled === true;
            if (enabled === next) throw stale(change);
            db.transaction(() => {
                setProviderEnabled(id, next);
                edit = record('search_link', change.ref, { id, enabled }, { id, name: nameOf(p), enabled: next });
            })();
        } else {
            if (builtin) throw new EditError(400, k('built-in providers can be disabled but not removed'));
            db.transaction(() => {
                deleteProvider(id);
                edit = record('search_link', change.ref, { id, manifest, enabled }, { id, name: nameOf(p), manifest: null });
            })();
        }
    } else throw new EditError(400, k('Unknown kind of change.'));
    // The row's name, never its value: the log is written to be handed to a stranger.
    logActivity({ area: 'assistant', event: change.what === 'setting' ? 'assistant.setting.applied' : `assistant.${change.what}.applied`, detail: change.what === 'setting' ? change.key : undefined });
    return { ...change, state: 'applied', edit };
}

const TEXT = (v, max) => (typeof v === 'string' && v.length <= max ? v : null);

/**
 * The learner's press on a prepared change (`POST /api/assistant/settings`): only
 * what a change can be is read from the request, and it is judged like any other.
 * @param {Record<string, any>} body
 * @returns {SettingChange}
 */
export function applyPressed(body) {
    const sent = body && typeof body === 'object' ? body : {};
    const source = TEXT(sent.ref, 80);
    if (!source || !/^set:[0-9a-f-]{36}$/.test(source)) throw new EditError(400, k('Unknown kind of change.'));
    if (sent.what === 'setting') {
        const key = TEXT(sent.key, 80) ?? '';
        const after = TEXT(sent.after, 1000);
        if (!changeableRow(key) || after === null) throw new EditError(400, k('The assistant cannot change that setting.'));
        return applyChange({ ...settingChange(key, after), ref: source, before: sent.before === null ? null : TEXT(sent.before, 20000) ?? undefined });
    }
    const link = sent.link && typeof sent.link === 'object' ? sent.link : {};
    const clean = { id: TEXT(link.id, 60) ?? undefined, name: TEXT(link.name, 80) ?? '', url: TEXT(link.url, 600) ?? '' };
    return applyChange({ ref: source, what: sent.what, state: 'waiting', entry: 'search-links', link: clean, enabled: sent.enabled === true });
}

/**
 * Apply was pressed on a setting an answer named and the server held back. The page sets
 * it, as its own control in Settings does; this keeps what the press replaced, so the next
 * turn can undo it, until Undo is pressed there. False when the message holds no such setting.
 */
export function notePressed(body) {
    const { messageId, key, was, undone } = body && typeof body === 'object' ? body : {};
    if (!Number.isInteger(messageId) || typeof key !== 'string' || !['string', 'number'].includes(typeof was)) return false;
    const stored = db.prepare("SELECT settings_before FROM chat_messages WHERE id = ? AND role = 'assistant'").get(messageId);
    const next = pressedOn(readSettingsBefore(stored?.settings_before), key, was, undone === true ? null : new Date().toISOString());
    if (next) db.prepare('UPDATE chat_messages SET settings_before = ? WHERE id = ?').run(JSON.stringify(next), messageId);
    return !!next;
}

/** What a recorded setting was before, as the box says it. Undefined where the row was never written. */
export function recordedFrom(rec) {
    const [key] = Object.keys(JSON.parse(rec.after));
    const was = JSON.parse(rec.before)[key];
    return was == null || !changeableRow(key) ? undefined : sayValue(key, was);
}

/**
 * Undo from the record, for `undoAssistantEdit`: what still holds the change goes
 * back; what was changed again since is kept, and says so.
 */
export function undoSettingEdit(rec) {
    const before = JSON.parse(rec.before);
    const after = JSON.parse(rec.after);
    let kept = false;
    let gone = false;
    db.transaction(() => {
        if (rec.kind === 'setting') {
            const [key] = Object.keys(after);
            if (raw(key) !== after[key]) kept = true;
            else restoreSetting(key, before[key]);
        } else {
            const p = getProvider(after.id);
            if (after.manifest === null) {
                // Removed: back under its id, unless something else has that id now.
                if (p) kept = true;
                else if (saveProvider(before.manifest).ok) setProviderEnabled(after.id, before.enabled);
                else gone = true;
            } else if (!p) gone = true;
            else if (after.manifest) {
                if (p.builtin || p.urlTemplate !== after.manifest.urlTemplate || p.name !== after.manifest.name) kept = true;
                else deleteProvider(after.id);
            } else if (p.enabled !== after.enabled) kept = true;
            else setProviderEnabled(after.id, before.enabled);
        }
        // How it ended stays on the record: a box drawn again after a reload says the same.
        const ended = gone ? { gone } : kept ? { kept } : null;
        db.prepare('UPDATE assistant_edits SET undone_at = ?, before = ? WHERE id = ?')
            .run(nowIso(), ended ? JSON.stringify({ ...before, ended }) : rec.before, rec.id);
    })();
    logActivity({ area: 'assistant', event: `assistant.${rec.kind}.undone` });
    if (gone) return { gone: true };
    return kept ? { restored: [], kept: ['value'] } : { restored: ['value'], kept: [] };
}

/** What the assistant changed about one setting in the last day, newest first, for "put it back". */
export function recentChanges(entry, keys) {
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const kind = entry === 'search-links' ? 'search_link' : 'setting';
    return db.prepare('SELECT before, after, applied_at FROM assistant_edits WHERE kind = ? AND undone_at IS NULL AND applied_at > ? ORDER BY id DESC LIMIT 20')
        .all(kind, since).map(r => ({ before: JSON.parse(r.before), after: JSON.parse(r.after), minutesAgo: Math.max(0, Math.round((Date.now() - Date.parse(r.applied_at)) / 60000)) }))
        .filter(r => kind === 'search_link' || keys.includes(Object.keys(r.after)[0])).slice(0, 3);
}
