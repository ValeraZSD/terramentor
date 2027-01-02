// Every row of the `settings` table, named once: who may write it, what a value must
// look like, and what it touches.
//
// `PUT /api/settings/:key` (server/routes/settings.js) takes only keys listed here as
// `client`, stores the value `validate` returns, and refuses the rest.
// tools/settings-registry-gates.mjs fails when the server names a row that is not
// here, or when the client writes one that is not `client`.
//
// Each entry:
//   writable 'client' the generic writer takes it; 'server' the app or a dedicated
//   route writes it and the generic writer refuses it.
//   sensitivity 'ui' how the app looks; 'learning' what is scheduled, served or
//   measured; 'ai' which model answers;
//                'network' where requests go (only from this computer or with the
//                password, `ownerPresent`);
//                'desktop' the computer's own behaviour (/api/desktop); 'internal'
//                bookkeeping no person sets.
//   validate value to the string to store; throws a SettingValueError. Only on
//   `client` rows.
//   apiOnly a `client` row no screen writes; the gate does not look for it in src/.
//
// Credentials are not here: `isSecretSettingKey` (server/auth.js) owns those names,
// and the writer refuses them first.

import { KeyedError, k } from './clientError.js';

/** A value the reader would not understand; the words are a message key. */
export class SettingValueError extends KeyedError {}

/**
 * What a validator takes, said as data: the assistant's description of a setting
 * (server/settingActions.js) reads the allowed values from here, so what it tells
 * the model and what the writer accepts are one rule.
 * @typedef {{ kind: 'text' | 'choice' | 'switch' | 'number' | 'fraction' | 'colour' | 'data' | 'address' | 'language' | 'list',
 *   values?: readonly string[], min?: number, max?: number }} Allows
 */
/** @typedef {((value: unknown) => string) & { allows: Allows }} Validate A value in, the string to store out; throws a SettingValueError. */
/** @typedef {'ui' | 'learning' | 'ai' | 'network' | 'desktop' | 'internal'} Sensitivity */
/** @typedef {{ writable: 'client' | 'server', sensitivity: Sensitivity, validate?: Validate, apiOnly?: boolean }} SettingSpecEntry */

/** @type {(key: string, params?: import('./clientError.js').KeyParams) => never} */
const refuse = (key, params) => { throw new SettingValueError(key, params); };

/**
 * A value arrives as JSON; a client sends strings, a script may send a number or a boolean.
 * @param {unknown} value
 */
const asText = (value) => {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (typeof value === 'boolean') return String(value);
    return refuse(k('The value must be text'));
};

// Control characters other than a line break or a tab have no business in a
// preference, and a NUL in a row is a trap for every later reader.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * A check and what it takes, as one validator.
 * @param {Allows} allows
 * @param {(value: unknown) => string} check
 * @returns {Validate}
 */
const taking = (allows, check) => Object.assign(check, { allows: Object.freeze(allows) });

/**
 * @param {number} max
 * @returns {Validate}
 */
const text = (max, { lines = false } = {}) => taking({ kind: 'text', max }, (value) => {
    // Word and some PDFs paste a vertical tab or a form feed where a line ends.
    const s = lines ? asText(value).replace(/[\u000b\u000c]/g, '\n') : asText(value);
    if (s.length > max) refuse(k('At most {{count}} characters'), { count: max });
    if (CONTROL.test(s) || (!lines && /[\r\n]/.test(s))) refuse(k('The value holds characters a setting cannot'));
    return s;
});

/**
 * @param {...string} allowed
 * @returns {Validate}
 */
const oneOf = (...allowed) => taking({ kind: isSwitch(allowed) ? 'switch' : 'choice', values: Object.freeze(allowed) }, (value) => {
    const s = asText(value);
    return allowed.includes(s) ? s : refuse(k('One of: {{values}}'), { values: allowed.map(a => a || '(empty)').join(', ') });
});
/**
 * Two rows spell on and off differently ('true'/'false', 'on'/'off'); both are one switch.
 * @param {readonly string[]} allowed
 */
function isSwitch(allowed) {
    return allowed.length === 2 && ((allowed.includes('true') && allowed.includes('false')) || (allowed.includes('on') && allowed.includes('off')));
}

const bool = oneOf('true', 'false');

/**
 * @param {number} min
 * @param {number} max
 * @returns {Validate}
 */
const int = (min, max) => taking({ kind: 'number', min, max }, (value) => {
    const s = asText(value).trim();
    if (!/^-?\d+$/.test(s)) refuse(k('A whole number'));
    const n = Number(s);
    return n >= min && n <= max ? String(n) : refuse(k('A whole number from {{min}} to {{max}}'), { min, max });
});

/** @type {Validate} */
const fraction = taking({ kind: 'fraction', min: 0, max: 1 }, (value) => {
    const s = asText(value).trim();
    const n = Number(s);
    return s !== '' && Number.isFinite(n) && n >= 0 && n <= 1 ? String(n) : refuse(k('A number from 0 to 1'));
});

/** @type {Validate} */
const hex = taking({ kind: 'colour' }, (value) => {
    const s = asText(value).trim();
    // Six digits: the readers (appIcon.js hex6) take nothing shorter, and the
    // colour field always writes six (utils/color.ts toHex).
    return /^#[0-9a-fA-F]{6}$/.test(s) ? s : refuse(k('A colour written #rrggbb'));
});

/**
 * @param {number} max
 * @param {(parsed: unknown) => boolean} isShape
 * @returns {Validate}
 */
const json = (max, isShape) => taking({ kind: 'data', max }, (value) => {
    const s = asText(value);
    if (s.length > max) refuse(k('At most {{count}} characters'), { count: max });
    let parsed;
    try { parsed = JSON.parse(s); } catch { refuse(k('Not valid JSON')); }
    return isShape(parsed) ? s : refuse(k('Not the expected shape'));
});
/** @param {unknown} v */
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} c */
const isHex6 = (c) => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c);
/** The page pattern's colour (pagePattern.ts `PatternColour`): which one is
 *  drawn, and the colour each choice keeps while another is picked.
 *  @param {unknown} v */
const isPatternColour = (v) => {
    if (!isPlainObject(v)) return false;
    const o = /** @type {Record<string, unknown>} */ (v);
    return Object.keys(o).every((key) => key === 'mode' || key === 'solid' || key === 'corners')
        && (o.mode === 'page' || o.mode === 'solid' || o.mode === 'gradient')
        && isHex6(o.solid) && Array.isArray(o.corners) && o.corners.length === 4 && o.corners.every(isHex6);
};

/** server/pagePhotoLooks.js PHOTO_LOOKS, written out here (gated equal in
 *  tools/page-photo-gates.mjs). */
const PHOTO_LOOK_IDS = ['original', 'soft', 'tinted', 'lines', 'waves', 'dots'];

/** Your photo (src/utils/pagePattern.ts PagePhoto): { id, look }, the id the
 *  upload returned (server/pagePhoto.js, or '' for none) and how it is drawn.
 *  @param {unknown} v */
const isPagePhoto = (v) => {
    if (!isPlainObject(v)) return false;
    const o = /** @type {Record<string, unknown>} */ (v);
    return Object.keys(o).every((key) => key === 'id' || key === 'look')
        && typeof o.id === 'string' && (o.id === '' || /^[a-f0-9]{64}$/.test(o.id))
        && PHOTO_LOOK_IDS.includes(/** @type {string} */ (o.look));
};

/** What may follow a design mark's five: nothing, its hex colour, its flips
 *  (1 left to right, 2 upside down, 3 both), or the colour then the flips.
 *  @param {unknown[]} tail */
const customMarkTail = (tail) => {
    const flips = (/** @type {unknown} */ n) => n === 1 || n === 2 || n === 3;
    if (tail.length === 0) return true;
    if (tail.length === 1) return isHex6(tail[0]) || flips(tail[0]);
    return tail.length === 2 && isHex6(tail[0]) && flips(tail[1]);
};

/** Your design (src/utils/pagePattern.ts storedCustomDesign): { v: 1, m: [...] },
 *  at most 60 marks, each [shape, x, y, size, turn], an optional hex colour
 *  and optional flips, inside the ranges clampCustomMark keeps. The shape is a
 *  name the client checks against its own list; here only its form.
 *  @param {unknown} v */
const isCustomDesign = (v) => {
    if (!isPlainObject(v)) return false;
    const o = /** @type {Record<string, unknown>} */ (v);
    /** @type {(n: unknown, min: number, max: number) => boolean} */
    const num = (n, min, max) => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;
    return Object.keys(o).every((key) => key === 'v' || key === 'm') && o.v === 1
        && Array.isArray(o.m) && o.m.length <= 60
        // After the five: the mark's own colour when it has one, then its
        // flips when it has any (1, 2 or 3; storedCustomDesign).
        && o.m.every((mark) => Array.isArray(mark) && mark.length >= 5 && mark.length <= 7
            && customMarkTail(mark.slice(5))
            && typeof mark[0] === 'string' && /^[a-z0-9-]{1,32}$/.test(mark[0])
            && num(mark[1], -0.1, 1.1) && num(mark[2], -0.1, 1.1) && num(mark[3], 0.02, 0.8) && num(mark[4], -180, 180));
};

/**
 * An address the app will send requests to: http or https, parseable, no
 * user name or password inside it (a credential in a URL travels in every log
 * line and every error that quotes it), at most 2048 characters. Stored as
 * typed (trimmed), because the readers already normalise a trailing slash or a
 * missing `/v1` (normalizeOpenAIBaseUrl).
 * @returns {Validate}
 */
const address = ({ allowEmpty = false } = {}) => taking({ kind: 'address' }, (value) => {
    const s = asText(value).trim();
    if (s === '' && allowEmpty) return '';
    if (s.length > 2048) refuse(k('That address is too long'));
    let u;
    try { u = new URL(s); } catch { refuse(k('Enter a full address starting with http:// or https://')); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') refuse(k('Enter a full address starting with http:// or https://'));
    if (u.username || u.password) refuse(k('Put the key in its own field, not inside the address'));
    return s;
});

const FEED_NUMBERS = {
    // The bounds Settings → Feed clamps to (FeedSettingsPanel.tsx NUMBER_BOUNDS).
    feed_focus_total: [1, 20],
    feed_focus_per_project: [1, 10],
    feed_due_per_day: [0, 500],
    feed_new_per_project: [0, 100],
    feed_recall_per_batch: [0, 10],
    feed_max_parts: [1, 5],
};

/**
 * @param {Sensitivity} sensitivity
 * @param {Validate} validate
 * @param {{ apiOnly?: boolean }} [extra]
 * @returns {SettingSpecEntry}
 */
const client = (sensitivity, validate, extra = {}) => ({ writable: 'client', sensitivity, validate, ...extra });
/**
 * @param {Sensitivity} sensitivity
 * @returns {SettingSpecEntry}
 */
const server = (sensitivity) => ({ writable: 'server', sensitivity });

const MODEL_ID = text(256);

/** @type {Record<string, SettingSpecEntry>} */
export const SETTINGS = {
    // 'system' follows the device's light or dark mode (src/store.ts resolveTheme).
    theme: client('ui', oneOf('light', 'dark', 'system')),
    theme_tint: client('ui', hex),
    // What the splash paints before the app loads (store.ts rememberPaintedSurfaces).
    theme_surfaces: client('ui', json(1024, isPlainObject)),
    accent_color: client('ui', hex),
    app_icon_style: client('ui', oneOf('full', 'simple')),
    app_icon_bg: client('ui', hex),
    app_icon_radius: client('ui', int(0, 50)),
    // The drawing behind a screen's content (src/utils/pagePattern.ts PAGE_PATTERN_IDS).
    page_pattern: client('ui', oneOf('none', 'leaves', 'forest', 'flowers', 'sea', 'night', 'school', 'animals', 'shapes', 'dots', 'custom', 'photo')),
    // Ten times the strength level, 10 to 100 (storedPatternStrength there).
    page_pattern_strength: client('ui', int(10, 100)),
    // Its size and spacing, as the percent of the default a slider level draws
    // (PATTERN_SIZE_PERCENT_RANGE and _SPACING there).
    page_pattern_size: client('ui', int(64, 477)),
    page_pattern_spacing: client('ui', int(90, 375)),
    // Its colour: { mode: page|solid|gradient, solid: hex, corners: [4 hex] } (clampPatternColour).
    page_pattern_colour: client('ui', json(256, isPatternColour)),
    // Your design, kept while another pattern is chosen (isCustomDesign).
    page_pattern_custom: client('ui', json(4096, isCustomDesign)),
    // Your photo and its look, kept while another pattern is chosen (isPagePhoto).
    page_pattern_photo: client('ui', json(256, isPagePhoto)),
    ui_scale: client('ui', int(80, 160)),
    ui_language: client('ui', taking({ kind: 'language' }, (value) => {
        const s = asText(value).trim();
        return s === '' || s === 'auto' || /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8}){0,3}$/.test(s) ? s : refuse(k('A language code such as en or pt-BR'));
    })),
    number_format: client('ui', text(16)),
    // Single-key shortcuts (src/utils/escapeKey.ts); 'false' turns them all off.
    key_shortcuts: client('ui', bool),
    // Settings → Accessibility (src/utils/accessibility.ts). 'system' follows
    // the device's own preference.
    motion: client('ui', oneOf('system', 'full', 'reduce')),
    contrast: client('ui', oneOf('system', 'standard', 'more')),
    letter_spacing: client('ui', oneOf('normal', 'wider', 'widest')),
    word_spacing: client('ui', oneOf('normal', 'wider', 'widest')),
    line_spacing: client('ui', oneOf('normal', 'wider', 'widest')),
    reading_line: client('ui', bool),
    read_aloud: client('ui', bool),
    // Percent of the voice's own rate.
    speech_rate: client('ui', int(50, 200)),
    card_audio_autoplay: client('ui', bool),
    // A press on an answer or a rating selects it; a second press confirms.
    confirm_answers: client('ui', bool),
    // No text under the body size (code keeps its own), every control at least 44px each way.
    larger_ui: client('ui', bool),
    // The bounds the store clamps the drag to (store.ts setSidebarWidth / setDetailPanelWidth).
    sidebarWidth: client('ui', int(200, 600)),
    detailPanelWidth: client('ui', int(300, 600)),
    atlas_color_mode: client('ui', oneOf('course', 'mastery')),
    atlas_surface: client('ui', oneOf('map', 'globe')),
    // The phone's bottom bar: each place's name under its icon (the default), or the icons alone.
    phone_nav_icons_only: client('ui', bool),
    atlas_viewer: client('ui', json(4096, isPlainObject)),
    welcome_done: client('ui', bool),
    // Today still has About you to ask for: written as the welcome ends ('true' when it was
    // skipped there), then 'false' once answered or put away. An older library has no row.
    about_you_ask: client('ui', bool),
    ai_setup_dismissed: client('ui', bool),
    // Today's line about an account, put away on this computer.
    account_offer_dismissed: client('ui', bool),
    // The library folder the notice was dismissed for, or '' to show it again.
    library_notice_dismissed: client('ui', text(4096)),
    // Which "move Terramentor into Applications" notice was dismissed (macOS:
    // server/appPlacement.js), or '' to show it again.
    app_placement_notice_dismissed: client('ui', oneOf('', 'translocated')),
    activity_log_enabled: client('ui', bool),

    user_profile: client('learning', text(20000, { lines: true })),
    // Whether the assistant may offer a sentence for About you (server/rememberOffers.js).
    remember_offers: client('learning', bool),
    mastery_gate_mode: client('learning', oneOf('off', 'advisory', 'enforced')),
    mastery_threshold: client('learning', fraction),
    mastery_check_pass: client('learning', fraction),
    mastery_check_size: client('learning', int(4, 30)),
    decay_days: client('learning', int(1, 365)),
    ...Object.fromEntries(Object.entries(FEED_NUMBERS).map(([k, [lo, hi]]) => [k, client('learning', int(lo, hi))])),
    feed_practice: client('learning', bool),
    feed_widgets: client('learning', bool),
    feed_prepare_check: client('learning', bool),
    feed_prepare_cards: client('learning', bool),
    feed_draw_ahead: client('learning', bool),
    creation_find_resources: client('learning', bool),
    // A course learned by sight gets photos from Wikimedia Commons (server/topicPhotos.js).
    creation_find_photos: client('learning', bool),
    // A lesson reads its topic's first two links (server/lessonSources.js).
    lesson_reads_links: client('learning', bool),
    // A practice drill's time per item: as written, double, triple or no clock
    // (src/components/drills/parseDrill.ts, DRILL_TIME_SCALES).
    drill_time_scale: client('learning', oneOf('1', '2', '3', 'off')),
    // Code answers in Python and JavaScript are run on the learner's device
    // (src/runner/) rather than judged by the model; 'off' hands them back to it.
    code_runner: client('learning', oneOf('on', 'off')),
    // A typed fill-in answer one or two letters off a long word is marked right,
    // with the spelling shown (server/answerFormats.js, spellingSlipOf). Off by default.
    forgive_spelling: client('learning', oneOf('on', 'off')),
    visual_kinds_off: client('learning', taking({ kind: 'list' }, (value) => {
        const s = text(1000)(value);
        return /^[a-z0-9_,-]*$/.test(s) ? s : refuse(k('A comma-separated list of visual kinds'));
    })),
    visual_tier: client('learning', oneOf('auto', 'basic', 'full')),
    pdf_math_recovery: client('learning', oneOf('auto', 'off')),
    pdf_recovery_vision: client('learning', oneOf('auto', 'always', 'never')),
    paper_vision: client('learning', oneOf('auto', 'always', 'never'), { apiOnly: true }),
    // The library-wide default; a project's own number has its own route.
    deck_new_per_day: client('learning', int(0, 9999), { apiOnly: true }),

    ai_enabled: client('ai', bool),
    ai_model: client('ai', MODEL_ID),
    ai_openai_model: client('ai', MODEL_ID),
    ai_reasoning_effort: client('ai', text(32)),
    ai_provider_sort: client('ai', oneOf('', 'price', 'throughput', 'latency')),
    ai_provider_order: client('ai', json(4096, (v) => Array.isArray(v) && v.every(x => typeof x === 'string'))),
    pdf_recovery_vision_model: client('ai', MODEL_ID),
    paper_vision_model: client('ai', MODEL_ID, { apiOnly: true }),
    atlas_naming_model: client('ai', MODEL_ID),
    ai_web_search: client('ai', oneOf('on', 'off')),

    ai_provider: client('network', oneOf('ollama', 'openai')),
    ai_openai_base_url: client('network', address()),
    ai_ollama_url: client('network', address()),
    searxng_url: client('network', address({ allowEmpty: true })),
    // Labs: the teacher that sees one shared window and hears the microphone,
    // sent live to the engine whose key is saved (server/live/). Off until the
    // learner turns it on, from this computer or with the password.
    labs_screen_teacher: client('network', oneOf('off', 'on')),
    // Whether an ended session leaves a record on this computer (server/live/record.js): what was
    // said, the marks, and the window as the teacher saw it at each reply. Off until turned on.
    labs_screen_teacher_record: client('network', oneOf('off', 'on')),
    // The most one session may cost, in USD, before it pauses and asks.
    labs_screen_teacher_limit: client('network', oneOf('0.25', '0.5', '1', '2', '5')),
    // Labs: talking with the tutor about a topic (server/talk/): the microphone goes live to the same
    // engine while a talk runs. And the most one talk may cost, in USD, before it pauses and asks.
    labs_talk: client('network', oneOf('off', 'on')),
    labs_talk_limit: client('network', oneOf('0.25', '0.5', '1', '2', '5')),
    // Embeddings are set through /api/embeddings/*, which re-indexes on a change.
    embedding_provider: server('network'),
    embedding_model: server('ai'),
    embedding_enabled: server('ai'),
    embedding_dim: server('internal'),
    embedding_space: server('internal'),

    // ---- The computer's own behaviour (/api/desktop/*, guarded there) ---------------
    desktop_keep_running: server('desktop'),
    desktop_window_mode: server('desktop'),
    desktop_autostart_window: server('desktop'),

    // ---- Updates (/api/updates/*; the answer is what the desktop updater acts on) ---
    update_latest: server('desktop'),
    update_last_check: server('desktop'),
    update_last_error: server('desktop'),
    update_answer_channel: server('desktop'),
    update_channel: server('desktop'),
    update_check: server('desktop'),
    update_check_asked: server('desktop'),

    bkt_params: server('learning'),
    bkt_params_meta: server('learning'),
    fsrs_params: server('learning'),
    fsrs_params_meta: server('learning'),
    // Days off, and the reviews shared out after days away (daysOff.js, catchUp.js).
    days_off: server('learning'),
    catch_up: server('learning'),
    onboarding_dismissed: server('ui'),
    placement_dismissed: server('learning'),
    celebrated_projects: server('ui'),
    reopened_projects: server('ui'),
    // Courses a whole-course photo run went through (topicPhotos.js).
    photos_looked_for: server('learning'),
    // Examples a busy photo archive gave no answer for, looked for later (topicPhotos.js).
    photos_owed: server('learning'),
    first_lesson_read_at: server('internal'),
    // Marked the old Inbox; deleted at startup (database.js), never written.
    inbox_project_id: server('internal'),
    node_roles_backfilled: server('internal'),
    study_time_since: server('internal'),
    // The zone the learner's page last sent (server/studyDay.js): which day
    // "today" is for work with no request. Kept from the request, never typed.
    time_zone: server('learning'),
    // Cached the old daily briefing; deleted at startup (database.js), never written.
    today_briefing: server('internal'),
    app_version: server('internal'),
    // The migration code and the schema the last finished start left (database.js).
    schema_code: server('internal'),
    schema_fingerprint: server('internal'),
    // The version whose start last changed the schema: an older one does not open it.
    schema_version: server('internal'),
    // The snapshot a start that has not finished migrating belongs to (database.js).
    migration_attempt: server('internal'),
    openai_address_migration_done: server('internal'),
};

/**
 * Rows named at run time from a fixed prefix (a project id, an operation).
 * All are written by the server or by a route of their own.
 */
/** @type {(SettingSpecEntry & { prefix: string, perProject?: boolean })[]} */
export const SETTING_FAMILIES = [
    // Per project, named by the project's uuid (server/projectSettings.js).
    { prefix: 'deck_new_per_day_', writable: 'server', sensitivity: 'learning', perProject: true },
    { prefix: 'teach_topics_', writable: 'server', sensitivity: 'learning', perProject: true },
    // The course's recall target (server/decks.js `getRetention`), 0.70-0.97.
    { prefix: 'desired_retention_', writable: 'server', sensitivity: 'learning', perProject: true },
    // A word-list deck's model work still to do (server/wordListDeck.js): the
    // words waiting for a translation or an example sentence. Cleared when done.
    { prefix: 'word_list_pending_', writable: 'server', sensitivity: 'learning', perProject: true },
    // Per kind of run: how long this computer's model took.
    { prefix: 'creation_avg_ms_', writable: 'server', sensitivity: 'internal' },
    { prefix: 'bulk_avg_ms_', writable: 'server', sensitivity: 'internal' },
];

/** Prefixes whose suffix is a project's uuid. */
export const PROJECT_SETTING_PREFIXES = SETTING_FAMILIES.filter(f => f.perProject).map(f => f.prefix);

/**
 * Which rows belong to the LIBRARY (the learner's choices about what is taught
 * and how; the same on every computer that opens it) and which to the DEVICE
 * (how this computer looks and behaves, what it can reach, its own bookkeeping).
 * A later sync carries library rows only. Every row above and every family is
 * in exactly one list (tools/sync-identity-gates.mjs), so a new row cannot
 * travel by default. Credentials (auth.js `isSecretSettingKey`) are in neither
 * and never leave the computer.
 *
 * A row that names a model or an address is DEVICE: what one computer can
 * reach (its Ollama, its models) is not what another can, and a library that
 * could re-point another computer's requests would hand it that computer's
 * keys. `theme` is device here; it could as well follow the learner.
 */
export const SETTING_SCOPES = Object.freeze({
    library: [
        'ui_language', 'number_format', 'key_shortcuts', 'welcome_done', 'about_you_ask',
        // What a person needs to use the app at all travels with them.
        'motion', 'contrast', 'letter_spacing', 'word_spacing', 'line_spacing', 'reading_line',
        'read_aloud', 'speech_rate', 'card_audio_autoplay', 'confirm_answers', 'larger_ui',
        'user_profile', 'remember_offers', 'mastery_gate_mode', 'mastery_threshold', 'mastery_check_pass', 'mastery_check_size',
        'decay_days', ...Object.keys(FEED_NUMBERS), 'feed_practice', 'feed_widgets', 'feed_prepare_check',
        'feed_prepare_cards', 'feed_draw_ahead', 'creation_find_resources', 'creation_find_photos', 'lesson_reads_links', 'drill_time_scale', 'code_runner', 'forgive_spelling',
        'visual_kinds_off', 'visual_tier', 'pdf_math_recovery', 'pdf_recovery_vision', 'paper_vision', 'deck_new_per_day',
        'ai_reasoning_effort', 'ai_provider_sort', 'ai_provider_order', 'ai_web_search',
        'bkt_params', 'bkt_params_meta', 'fsrs_params', 'fsrs_params_meta', 'days_off', 'catch_up',
        'onboarding_dismissed', 'first_lesson_read_at',
        'deck_new_per_day_', 'teach_topics_', 'desired_retention_',
    ],
    device: [
        'theme', 'theme_tint', 'theme_surfaces', 'accent_color', 'app_icon_style', 'app_icon_bg', 'app_icon_radius',
        'page_pattern', 'page_pattern_strength', 'page_pattern_size', 'page_pattern_spacing', 'page_pattern_colour', 'page_pattern_custom', 'page_pattern_photo',
        'ui_scale', 'sidebarWidth', 'detailPanelWidth', 'atlas_color_mode', 'atlas_surface', 'atlas_viewer', 'phone_nav_icons_only',
        'ai_setup_dismissed', 'account_offer_dismissed', 'library_notice_dismissed', 'app_placement_notice_dismissed', 'activity_log_enabled',
        'ai_enabled', 'ai_model', 'ai_openai_model', 'pdf_recovery_vision_model', 'paper_vision_model', 'atlas_naming_model',
        'ai_provider', 'ai_openai_base_url', 'ai_ollama_url', 'searxng_url', 'labs_screen_teacher', 'labs_screen_teacher_record', 'labs_screen_teacher_limit', 'labs_talk', 'labs_talk_limit',
        'embedding_provider', 'embedding_model', 'embedding_enabled', 'embedding_dim', 'embedding_space',
        'desktop_keep_running', 'desktop_window_mode', 'desktop_autostart_window',
        'update_latest', 'update_last_check', 'update_last_error', 'update_answer_channel', 'update_channel',
        'update_check', 'update_check_asked',
        'inbox_project_id', 'node_roles_backfilled', 'time_zone', 'today_briefing', 'app_version',
        'schema_code', 'schema_fingerprint', 'schema_version', 'migration_attempt',
        // Lists of integer project ids, which name other projects in another
        // copy: device until they hold uuids.
        'placement_dismissed', 'celebrated_projects', 'reopened_projects', 'photos_looked_for',
        // The day the clock started in THIS copy of the library.
        'study_time_since',
        'openai_address_migration_done',
        'creation_avg_ms_', 'bulk_avg_ms_',
        // Work THIS computer's model will do: a second copy must not do it too.
        'word_list_pending_', 'photos_owed',
    ],
});

/**
 * 'library', 'device', or null for a key no list names (a credential, or a row
 * nobody classed) — which a sync must treat as device: only 'library' travels.
 * @param {unknown} key
 */
export function settingScope(key) {
    if (typeof key !== 'string') return null;
    for (const scope of /** @type {const} */ (['library', 'device'])) {
        if (SETTING_SCOPES[scope].includes(key)) return scope;
    }
    const family = SETTING_FAMILIES.find(f => key.startsWith(f.prefix) && key.length > f.prefix.length);
    if (!family) return null;
    return SETTING_SCOPES.library.includes(family.prefix) ? 'library'
        : SETTING_SCOPES.device.includes(family.prefix) ? 'device' : null;
}

/**
 * The entry for `key`, or null for a name this table does not know.
 * @param {unknown} key
 */
export function settingSpec(key) {
    if (typeof key !== 'string') return null;
    if (Object.hasOwn(SETTINGS, key)) return SETTINGS[key];
    return SETTING_FAMILIES.find(f => key.startsWith(f.prefix) && key.length > f.prefix.length) ?? null;
}

/** The names the generic writer takes. */
export const CLIENT_SETTING_KEYS = Object.keys(SETTINGS).filter(k => SETTINGS[k].writable === 'client');
