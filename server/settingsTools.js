// The assistant's two settings lookups: `find_setting` (where a setting is, and
// what it is set to) and `read_settings` (what named settings or a whole page are
// set to). Both only READ. What a setting does and how it is changed is
// `open_setting`'s, which also brings the tools that change one
// (server/settingActions.js); this file never writes.
//
// WHAT MAY BE READ IS AN ALLOWLIST, never a denylist: the `keys` of the
// non-secret entries of server/settingsIndex.js, plus one fixed reader for the
// AI connections that names each connection's kind and model and nothing else.
// A row no entry names cannot be read here, so a credential added to the
// `settings` table tomorrow is unreadable without anyone remembering to hide it.
// `isSecretSettingKey` (server/auth.js) is checked again at the read as a
// second lock, and the gate (tools/settings-search-gates.mjs) seeds fake
// passwords, keys and tokens, calls both tools on everything, and fails on any
// of their text in the answer.

import db from './database.js';
import { isSecretSettingKey } from './auth.js';
import { readSettable } from './assistantSettings.js';
import { getAISettings } from './ai.js';
import { appIconFromSettings, ICON_SETTING_KEYS } from './iconArt.js';
import { isTrayHosted, loginItemState } from './desktop.js';
import { modelFixed, offeredHere, settingRefused } from './extension.js';
import { getFeedSettings } from './feed.js';
import { getGateConfig, getSetting } from './settingsStore.js';
import { listProviders } from './searchProviders.js';
import { SETTINGS_INDEX, SETTINGS_PAGES, offeredEntries, settingEntry } from './settingsIndex.js';
import { syncIsOn } from './syncChanges.js';
import { isMaster } from './syncMaster.js';
import { offersRemembering } from './rememberOffers.js';
import { languagesFromAcceptHeader } from './creationLanguage.js';
import { baseLanguage, searchSettings, settingNames } from './settingsSearch.js';

/** @typedef {import('./settingsIndex.js').SettingsIndexEntry} SettingsIndexEntry */

/** How long a free-text value (the learner profile) is quoted, at most. */
const TEXT_QUOTE = 400;
/** How many settings one `read_settings` call names, at most. */
const READ_MAX = 40;

/** Each row the feed reads, by the name `getFeedSettings` gives it. */
export const FEED_NAME = {
    feed_focus_total: 'focusTotal', feed_focus_per_project: 'focusPerProject', feed_due_per_day: 'dueReviewsPerDay',
    feed_new_per_project: 'newCardsPerProjectPerDay', feed_recall_per_batch: 'recallPerBatch', feed_max_parts: 'maxParts',
    feed_practice: 'practice', feed_widgets: 'widgets', feed_prepare_check: 'prepareCheck',
    feed_prepare_cards: 'prepareCards', feed_draw_ahead: 'drawAhead',
};
/** Each row of the mastery gate, by the name `getGateConfig` gives it. */
export const GATE_NAME = {
    mastery_gate_mode: 'mode', mastery_threshold: 'threshold', mastery_check_pass: 'checkPass',
    mastery_check_size: 'checkSize', decay_days: 'decayDays',
};
/** Rows holding an address: read only as set or not (a home server's name is the learner's own). */
const ADDRESS_KEYS = new Set(['searxng_url']);
/** Rows naming a model: free text a key can be pasted into by mistake. */
const isModelKey = (key) => /(^|_)model$/.test(key);
const ICON = appIconFromSettings({});
/**
 * What the app does while a row has never been written, as its own reader
 * decides it (named beside each group). An answer to "is it on?" needs this:
 * most libraries hold no row for most settings. The gate refuses a readable
 * row that has neither a reader above nor a line here.
 * @type {Record<string, string>}
 */
export const UNSET = Object.freeze({
    // ai.js getAISettings, getVisualTier, disabledVisualKinds
    ai_enabled: 'on', visual_tier: 'full', visual_kinds_off: 'none switched off by hand; visual_tier can still leave some out',
    // webContext.js
    ai_web_search: 'off',
    // store.ts applySettings
    forgive_spelling: 'off', code_runner: 'on', drill_time_scale: '1, the normal time', phone_nav_icons_only: 'off: the names are shown',
    // utils/pagePattern.ts, as the rows store it
    page_pattern: 'none', page_pattern_strength: '50', page_pattern_size: '100', page_pattern_spacing: '100',
    // iconArt.js
    [ICON_SETTING_KEYS.style]: ICON.style, [ICON_SETTING_KEYS.background]: ICON.background, [ICON_SETTING_KEYS.radius]: String(ICON.radius),
    // routes/createProject.js, topicPhotos.js, lessonSources.js
    creation_find_resources: 'on', creation_find_photos: 'on', lesson_reads_links: 'on',
    // pdfRecovery.js, paper.js, regionNaming.js
    pdf_math_recovery: 'auto', pdf_recovery_vision: 'auto', pdf_recovery_vision_model: 'none of its own: the chat model',
    paper_vision: 'auto', paper_vision_model: 'none of its own: the PDF recovery model, else the chat model',
    atlas_naming_model: 'none of its own: the model for small tasks',
    // embeddings.js getEmbeddingConfig
    embedding_enabled: 'on', embedding_provider: 'auto: follows the chat connection', embedding_model: 'none chosen: the app picks one',
    // desktop.js, activityLog.js, updatePoll.js, version.js, routes/live.js
    desktop_keep_running: 'off', desktop_autostart_window: 'hidden', desktop_window_mode: 'maximized',
    activity_log_enabled: 'on', update_check: 'off', update_channel: 'stable', labs_screen_teacher: 'off', labs_screen_teacher_record: 'off', labs_screen_teacher_limit: '1',
    labs_talk: 'off', labs_talk_limit: '1',
    // daysOff.js
    days_off: 'none set',
    searxng_url: 'no address set', user_profile: 'nothing written yet',
});
/** The connection kinds (server/aiConnections.js CONNECTION_KINDS) by the name the page shows. */
export const KIND_NAMES = {
    openrouter: 'OpenRouter', anthropic: 'Anthropic', openai: 'OpenAI API', gemini: 'Google', chatgpt: 'ChatGPT',
    deepseek: 'DeepSeek', zai: 'Z.ai', qwen: 'Alibaba', kimi: 'Moonshot AI', ollama: 'Ollama', custom: 'Another server',
};

/** Every row the lookups may read: the keys of the entries that are not secret. */
export const READABLE_KEYS = Object.freeze([...new Set(SETTINGS_INDEX.filter(e => !e.secret).flatMap(e => e.keys ?? []))]);

/**
 * A value as one line the model cannot mistake for the lookup's own lines: no
 * line breaks (a profile could otherwise draw a fake "- id:" entry) and no
 * `[[`, which would read as a marker.
 */
export const flat = (text) => text.replace(/\s+/g, ' ').replace(/\[(?=\[)/g, '[ ').replace(/\](?=\])/g, '] ').trim();
const show = (v) => (typeof v === 'boolean' ? (v ? 'on' : 'off') : flat(String(v)));

/**
 * A model's name as the model may read it: short, one word of the characters
 * model ids use, and not shaped like a key (a known key prefix, a long run
 * with no separator, a UUID, or capital groups like ABCD-EFGH-IJKL-MNOP). A key
 * pasted into the Model box by mistake is withheld. A heuristic: what passes
 * it is still only ever a name the learner typed into a model field.
 */
export function modelName(raw) {
    const name = String(raw ?? '').trim();
    if (!name) return '';
    const keyLike = /^(sk|pk|rk)[-_]|^AIza|^gh[pousr]_|^xox[a-z]-|[A-Za-z0-9_]{32,}/.test(name)
        || /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(name)
        || /^[A-Z0-9]{4,}(-[A-Z0-9]{4,}){3,}$/.test(name);
    return name.length <= 80 && /^[\w.:/@+-]+$/.test(name) && !keyLike ? name : '(a custom name, not read out)';
}

/**
 * One row's value as the app reads it, defaults filled in where the app's own
 * reader knows them. Refuses (returns null) any row outside the allowlist.
 * @param {string} key
 * @param {{ settable: Record<string, unknown>, feed: Record<string, unknown>, gate: Record<string, unknown> }} now
 */
function valueOf(key, now) {
    if (!READABLE_KEYS.includes(key) || isSecretSettingKey(key)) return null;
    // A tray icon keeps the app running whatever the switch holds, and the
    // page hides the switch then (desktop.js `keepRunning`).
    if (key === 'desktop_keep_running' && isTrayHosted()) return 'on: the tray icon keeps it running (no switch is shown)';
    // Its default is the deployment's (extension.js `rememberOffers`).
    if (key === 'remember_offers') return show(offersRemembering());
    if (Object.hasOwn(now.settable, key)) return show(now.settable[key]);
    if (Object.hasOwn(FEED_NAME, key)) return show(now.feed[FEED_NAME[key]]);
    if (Object.hasOwn(GATE_NAME, key)) return show(now.gate[GATE_NAME[key]]);
    const raw = getSetting(key, null);
    if (raw == null || raw === '') return Object.hasOwn(UNSET, key) ? `${UNSET[key]} (the app's default)` : 'not set';
    if (ADDRESS_KEYS.has(key)) return 'an address is set (not read out)';
    if (isModelKey(key)) return modelName(raw);
    const text = flat(String(raw));
    return text.length > TEXT_QUOTE ? `${text.slice(0, TEXT_QUOTE)}… (${text.length} characters in all)` : text;
}

/** The AI connections, by kind and model only: no key, no token, no address, no account. */
function connectionsText() {
    let rows = [];
    try { rows = db.prepare('SELECT kind, model FROM ai_connections ORDER BY id').all(); } catch { rows = []; }
    // The model the app calls: its own reader, so an `AI_MODEL` set for the
    // server wins here as it does there. Only the name is taken from it.
    const model = modelName(getAISettings().model ?? '');
    const saved = rows.map(r => `${Object.hasOwn(KIND_NAMES, r.kind) ? KIND_NAMES[r.kind] : 'a connection'}${modelName(r.model) ? ` (model ${modelName(r.model)})` : ''}`);
    return [
        modelFixed() ? 'this server sets the AI model itself: there is nothing to connect or choose'
            : saved.length ? `saved connections: ${saved.join('; ')}` : 'no connection saved',
        `main model in use: ${model || 'none chosen'}`,
    ].join(' · ');
}

/**
 * The model that answers, as the server picks it (the row of the provider in
 * use, or the environment's): a row left by the other provider is not it.
 */
function modelText() {
    const ai = getAISettings();
    return [
        `main model in use: ${modelName(ai.model ?? '') || 'none chosen'}`,
        `runs on: ${ai.provider === 'openai' ? 'the connected AI service or server' : 'Ollama'}`,
        `reasoning level: ${modelName(ai.reasoningEffort) || 'the model\'s own'}`,
        `which host is preferred: ${modelName(ai.providerSort) || 'no preference'}`,
    ].join(' · ');
}

/**
 * On or off only: whose library it is, and on which server, stays on the page.
 * A library other computers sync with has no account switch on that page, and
 * while sync is off the page is drawn at the computer itself and nowhere else.
 */
function syncText() {
    if (isMaster(db)) return 'putting this library online: not possible, because other computers sync with it';
    return syncIsOn(db) ? 'sync: on' : 'sync: off (it is turned on at the computer itself; a phone or another browser has no such page until then)';
}

/** What one entry is set to now, as one line. */
function entryValue(entry, now) {
    if (entry.secret) return 'private: never read out (a password, key or pairing code); say where it is and let them open it';
    if (entry.reader === 'connections') return connectionsText();
    if (entry.reader === 'model') return modelText();
    if (entry.reader === 'sync') return syncText();
    if (entry.reader === 'autostart') {
        const login = loginItemState();
        const starts = !login.supported ? 'not possible here' : login.on ? 'on' : 'off';
        return `starts at sign-in: ${starts} · how it opens then: desktop_autostart_window = ${valueOf('desktop_autostart_window', now)}`;
    }
    // A row may hold a setting this server keeps to itself beside ones it takes: the page draws only those.
    const keys = (entry.keys ?? []).filter(key => !settingRefused(key));
    if (!keys.length) return 'nothing to read: it is an action or a list on the page';
    return keys.map(key => `${key} = ${valueOf(key, now) ?? '(not readable)'}`).join(' · ');
}

function readNow() {
    return { settable: readSettable(getSetting), feed: getFeedSettings(), gate: getGateConfig() };
}

/** What one entry is set to now. */
export const entryNow = (entry) => entryValue(entry, readNow());

/** Where an entry is, in the interface's language: the words on the screen. */
export function settingPath(entry, lang) {
    const n = settingNames(entry, lang);
    return [n.settings, n.page, ...(n.group === n.title ? [] : [n.group]), n.title].join(' › ');
}

/** One entry as the model reads it: where, what it holds, and the marker that opens it. */
function entryLine(entry, now, lang, spoken = false) {
    return `- ${entry.id}: ${settingPath(entry, lang)}\n  now: ${entryValue(entry, now)}${spoken ? '' : `\n  opens with: [[go:settings:${entry.id}]]`}`;
}

/**
 * The interface's language. "auto" follows the browser that asked, as the page
 * itself does (src/i18n `detectLanguage`): the first of its languages the app
 * is translated into, else English. The computer's own only when no browser asked.
 */
export const uiLanguage = (acceptLanguage = '') => {
    const raw = String(getSetting('ui_language', '') || '');
    if (raw && raw !== 'auto') return baseLanguage(raw);
    if (acceptLanguage) return languagesFromAcceptHeader(acceptLanguage).map(l => l.code).find(c => baseLanguage(c) === c) ?? 'en';
    try { return baseLanguage(Intl.DateTimeFormat().resolvedOptions().locale); } catch { return 'en'; }
};

/** Whether this is the desktop app, whose own rows (`only: 'desktop'`) are offered. */
export const onDesktop = () => process.env.TERRAMENTOR_DESKTOP === '1';

/** The pages this copy draws a setting on: "Account & sync" is the desktop app's. */
const pagesHere = () => {
    const drawn = new Set(offeredEntries({ desktop: onDesktop(), ...offeredHere() }).map(e => e.page));
    return Object.entries(SETTINGS_PAGES).filter(([id]) => drawn.has(/** @type {import('./settingsIndex.js').SettingsPage} */ (id)));
};

/** The words the model sent, as one short line to quote back. */
export const quoted = (text) => flat(String(text ?? '')).slice(0, 80);

/** The search links these words name: "turn off PubChem" finds the link they called PubChem. */
export function linksNamed(words) {
    // A dot belongs to a name only inside it: "arxiv.org", not the "Google." that ends a sentence.
    const plain = (text) => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}.]+|\.+(?![\p{L}\p{N}])/gu, ' ').replace(/ +/g, ' ').trim();
    const said = ` ${plain(words)} `;
    return listProviders({ kind: 'search_provider' }).filter(p => [p.name, p.id].some(name => {
        const own = plain(name);
        return own.length >= 2 && said.includes(` ${own} `);
    }));
}

/** Said aloud, an answer writes no markers (server/talk/lookups.js). */
const SPOKEN_NOTE = 'To change one, or to say what it does, call open_setting with its id first.';
const OPEN_NOTE = 'To change one, or to say what it does, call open_setting with its id: it reads the setting in full and brings the way to change it. To give them a button to one, end your answer with its "opens with" marker on its own line (at most 2).';

/** `find_setting`: the settings a few words find, best first, each with where it lives and what it holds. */
export function findSetting(query, { acceptLanguage = '', spoken = false } = {}) {
    const lang = uiLanguage(acceptLanguage);
    const links = linksNamed(query);
    const hits = [...(links.length ? [{ id: 'search-links' }] : []),
        ...searchSettings(String(query || ''), { lang, limit: 5, desktop: onDesktop() }).filter(h => !links.length || h.id !== 'search-links')].slice(0, 5);
    if (!hits.length) {
        return {
            context: `No setting matches "${quoted(query)}". The pages are: ${pagesHere().map(([id, name]) => `${name} (${id})`).join(', ')}. Try other words, or read_settings on a page.`,
            count: 0,
            summary: 'no setting found',
        };
    }
    const now = readNow();
    const entries = hits.map(h => settingEntry(h.id)).filter(e => e !== null);
    return {
        context: `Settings matching "${quoted(query)}", best first (read from the app this turn):\n${entries.map(e => entryLine(e, now, lang, spoken)).join('\n')}${links.length ? `\n${links.map(p => flat(String(p.name || p.label))).join(', ')}: a search link, under search-links.` : ''}\n${spoken ? SPOKEN_NOTE : OPEN_NOTE}`,
        count: entries.length,
        summary: `${entries.length} setting${entries.length === 1 ? '' : 's'}`,
    };
}

/** What a `read_settings` row in the chat names: the pages and settings read, in the interface's language. */
function readLabel(parts, shown, lang) {
    const names = settingNames(shown[0], lang);
    if (!parts.length || parts.includes('all')) return names.settings;
    const read = parts.flatMap(p => {
        if (Object.hasOwn(SETTINGS_PAGES, p)) return shown.filter(e => e.page === p).slice(0, 1).map(e => settingNames(e, lang).page);
        return shown.filter(e => e.id === p).map(e => settingNames(e, lang).title);
    });
    const unique = [...new Set(read)];
    return unique.length > 3 ? `${unique.slice(0, 3).join(', ')}…` : unique.join(', ');
}

/** `read_settings`: named settings (ids from find_setting), a whole page, or all. */
export function readSettings(arg, { acceptLanguage = '', spoken = false } = {}) {
    const asked = String(arg || '').trim().toLowerCase();
    const parts = asked.split(/[\s,;]+/).filter(Boolean).slice(0, READ_MAX);
    // Only the rows this copy of the app draws: a desktop row read on the web
    // would give a button to nothing.
    const offered = offeredEntries({ desktop: onDesktop(), ...offeredHere() });
    /** @type {SettingsIndexEntry[]} */
    let entries;
    /** @type {string[]} */
    const unknown = [];
    if (!parts.length || parts.includes('all')) entries = offered;
    else {
        entries = [];
        for (const p of parts) {
            const page = Object.hasOwn(SETTINGS_PAGES, p) ? offered.filter(e => e.page === p) : null;
            const one = offered.find(e => e.id === p);
            if (!page && !one) unknown.push(quoted(p));
            for (const e of page ?? (one ? [one] : [])) if (!entries.includes(e)) entries.push(e);
        }
    }
    const notFound = unknown.length ? `\nNot a setting or page here: ${unknown.join(', ')}.` : '';
    if (!entries.length) {
        return {
            context: `"${quoted(arg)}" names no setting or page. Give ids from find_setting, or a page: ${pagesHere().map(([id]) => id).join(', ')}, or all.`,
            count: 0,
            summary: 'nothing to read',
        };
    }
    const now = readNow();
    const lang = uiLanguage(acceptLanguage);
    const shown = entries.slice(0, READ_MAX);
    const more = entries.length - shown.length;
    return {
        context: `Settings as they are right now (read from the app this turn):\n${shown.map(e => entryLine(e, now, lang, spoken)).join('\n')}${more > 0 ? `\n${more} more: ask for one page at a time.` : ''}${notFound}\n${spoken ? SPOKEN_NOTE : OPEN_NOTE}`,
        count: shown.length,
        label: readLabel(parts, shown, lang),
        summary: `${shown.length} setting${shown.length === 1 ? '' : 's'} read`,
    };
}

/** The assistant's settings lookups (server/chatTurn.js adds them to every turn). */
export function settingsTools({ acceptLanguage = '', spoken = false } = {}) {
    return [
        {
            name: 'find_setting',
            minArg: 2,
            param: 'words',
            arg: 'a few words for the setting, in any language, e.g. "dark mode", "font size", "read aloud", "OpenRouter"',
            why: 'where a setting of this app lives and what it is set to right now, whenever they ask how to change something about the app, where a setting is, or what something is set to. Never guess a menu path: look it up',
            note: (q) => `Looking for the setting “${q}”`,
            async run(query) { return { own: true, ...findSetting(query, { acceptLanguage, spoken }) }; },
        },
        {
            name: 'read_settings',
            minArg: 1,
            // A list of ids is long: READ_MAX of them, the longest about 20 letters.
            maxArg: 1000,
            param: 'settings',
            arg: 'setting ids from find_setting separated by commas, a page (general, sync, accessibility, learning, ai, web, devices, library), or all',
            why: 'what the app\'s settings are set to right now, for one page or several settings at once, when an answer depends on them ("why is my feed so short?", "is web search on?"). Passwords, keys and pairing codes are never read',
            note: (q) => `Reading settings “${q}”`,
            async run(query) { return { own: true, ...readSettings(query, { acceptLanguage, spoken }) }; },
        },
    ];
}
