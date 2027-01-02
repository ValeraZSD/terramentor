// Every setting a person can find: where it lives, what it is called, the other
// words someone might type for it, and which stored rows say what it is set to.
//
// One table, read by both sides. The global search (server/settingsSearch.js,
// `/api/search`) ranks it; the search box (src/components/SearchBar.tsx) opens a
// result at `/settings#<page>/<id>`, where the row carrying the DOM id
// `setting-<id>` (src/utils/settingTarget.ts `settingTargetId`) is scrolled to,
// flashed and focused; the assistant's `find_setting` and `read_settings`
// (server/settingsTools.js) read it, and nothing else, to say where a setting is
// and what it holds. tools/settings-search-gates.mjs keeps it whole: every row of
// server/settingsSchema.js is named here or excluded with a reason, every entry's
// row is on the page the entry names, and every named row on a page has an entry.
//
// Each entry:
//   id      kebab-case; the row's DOM id is `setting-<id>`, the link `/settings#<page>/<id>`
//   page    the Settings section it is on (src/components/settings/sections.ts).
//           A row that moves to another page changes this one word.
//   group   the caption of the card the row sits in (a translation key)
//   label   the row's own name (a translation key, the one the page draws)
//   help    optional: the line the page draws under it (a translation key)
//   words   optional: other words for it, comma-separated, as ONE translation key, so
//           each language lists its own ("dark" finds the theme, "font" the text size).
//           A new word makes a new key: put it into every locale with the rest
//   terms   optional: names that are the same in every language (OpenRouter, Anki)
//   keys    the `settings` rows its value is read from. Never a credential: the gate
//           refuses any key `isSecretSettingKey` (server/auth.js) knows
//   reader  a fixed reader in server/settingsTools.js, for a state no row holds alone:
//           'connections' and 'model' (instead of rows), 'autostart' (the login item, then its row),
//           'sync' (whether it is on, never with whom)
//   secret  found, never read: a password, a key, a pairing code
//   sub     the page inside the section it is drawn on (SETTINGS_SUBPAGES), when it is
//           not on the section itself; its group is then that page's label
//   within  the entry whose row holds this one while it is not drawn (the model
//           picker waits for a connection); a jump falls back to it. A row a page
//           draws only sometimes (no keyboard, a tray-hosted app) needs one too
//   only    'desktop': on the desktop app's pages only; elsewhere it is not offered.
//           It is about the build, not about whether the row is drawn: see `within`.
//           'phone': kept and drawn by the phone app alone; the search box says it runs
//           there, and the assistant, which cannot tell, is not offered it
//   notIn   'phone': the phone app leaves the row out, so its search does too
//   needs   'keyboard': drawn only where there are keys to press; the search box
//           leaves it out elsewhere instead of landing on its `within` row.
//           'bottom-bar': drawn only where the phone's bottom bar is, likewise.
//           The `within` row is still where the assistant's link lands, as
//           the assistant does not know the screen it is read on.
//           'sync': on a page Settings itself leaves out where this copy cannot
//           connect (`sectionShown`, src/components/settings/sections.ts)
//   unlessRefused  settings rows: where the server refuses a write to any of them,
//           this row is not offered. Settings leaves it out too, except the record
//           row of a teacher that was on before (LabsPanel.tsx)
//   ownSignIn  true: one of the app's own ways in (a connected device, Tailscale, the
//           API key). Not offered where an extension signs people in itself
//   ownCopy  true: about a copy its own user runs. Not offered where an extension is
//           loaded: that copy is run for others, and Settings leaves the row out too
//
// `k()` marks a translation key for the extraction tools (tools/lib/i18nKeys.mjs);
// it is the identity at run time. This file imports nothing, so the page bundles it.

/** @param {string} key */
const k = (key) => key;

/** @typedef {'general' | 'sync' | 'accessibility' | 'learning' | 'ai' | 'web' | 'devices' | 'library'} SettingsPage */
/**
 * @typedef {{
 *   id: string, page: SettingsPage, sub?: keyof typeof SETTINGS_SUBPAGES, group: string, label: string, help?: string,
 *   words?: string, terms?: string[], keys?: string[], reader?: 'connections' | 'model' | 'autostart' | 'sync',
 *   secret?: boolean, within?: string, only?: 'desktop' | 'phone', notIn?: 'phone', needs?: 'keyboard' | 'bottom-bar' | 'sync',
 *   unlessRefused?: string[], ownSignIn?: true, ownCopy?: true,
 * }} SettingsIndexEntry
 */

/** The pages' own names, as the rail and the phone's list draw them (sections.ts). */
export const SETTINGS_PAGES = /** @type {const} */ ({
    general: k("General"),
    sync: k("Account & sync"),
    accessibility: k("Accessibility"),
    learning: k("Learning"),
    ai: k("AI & Models"),
    web: k("Web & research"),
    devices: k("Devices & security"),
    library: k("Library & about"),
});

/**
 * The pages inside a section, each an address of its own (`/settings#visuals`):
 * what is long or rare, one row down (`settings/SubPage.tsx`). An entry drawn on
 * one names it in `sub`, and `page` stays the section it is inside.
 */
export const SETTINGS_SUBPAGES = /** @type {const} */ ({
    shortcuts: { page: 'accessibility', label: k("Keyboard shortcuts") },
    feed: { page: 'learning', label: k("Your feed") },
    tuning: { page: 'learning', label: k("Fit the app to your answers") },
    jobs: { page: 'ai', label: k("Model jobs") },
    visuals: { page: 'ai', label: k("Visuals") },
    deleted: { page: 'library', label: k("Recently deleted") },
    downloads: { page: 'library', label: k("Downloads") },
    records: { page: 'library', label: k("Records & diagnostics") },
});

/** @type {SettingsIndexEntry[]} */
export const SETTINGS_INDEX = [
    // ---- General ------------------------------------------------------------
    { id: 'theme', page: 'general', group: k("Appearance"), label: k("Theme"),
        words: k("dark mode, light mode, dark screen, night mode, colour scheme, color, appearance"), keys: ['theme'] },
    { id: 'text-size', page: 'general', group: k("Appearance"), label: k("Text & interface size"),
        words: k("font size, bigger text, bigger writing, smaller text, zoom, scale, magnify"), keys: ['ui_scale'] },
    { id: 'larger-ui', page: 'general', group: k("Appearance"), label: k("Larger text and buttons"),
        words: k("bigger buttons, touch targets, large print, easier to tap"), keys: ['larger_ui'] },
    { id: 'colours', page: 'general', group: k("Appearance"), label: k("Colours"),
        words: k("accent colour, background colour, page colour, tint, color, highlight colour"), keys: ['accent_color', 'theme_tint'] },
    { id: 'app-icon', page: 'general', group: k("Appearance"), label: k("App icon"), within: 'colours',
        words: k("icon, logo, home screen icon, taskbar icon"), keys: ['app_icon_style', 'app_icon_bg', 'app_icon_radius'] },
    { id: 'background', page: 'general', group: k("Appearance"), label: k("Background pattern or photo"),
        words: k("pattern, wallpaper, backdrop, photo behind the page"), keys: ['page_pattern', 'page_pattern_strength', 'page_pattern_size', 'page_pattern_spacing'] },
    { id: 'bottom-bar-names', page: 'general', group: k("Appearance"), label: k("Names in the bottom bar"), needs: 'bottom-bar', within: 'larger-ui',
        words: k("bottom bar, navigation bar, tab bar, icons only, labels, phone menu"), keys: ['phone_nav_icons_only'] },
    { id: 'language', page: 'general', group: k("Language & region"), label: k("Interface language"),
        help: k("Lessons and questions follow each course's own language."),
        words: k("language, translation, locale, English"), keys: ['ui_language'] },
    { id: 'numbers', page: 'general', group: k("Language & region"), label: k("Numbers"),
        words: k("number format, decimal comma, decimal point, thousands separator, region"), keys: ['number_format'] },

    // ---- Accessibility --------------------------------------------------------
    { id: 'contrast', page: 'accessibility', group: k("Seeing"), label: k("Contrast"),
        words: k("high contrast, darker text, readability, low vision"), keys: ['contrast'] },
    { id: 'motion', page: 'accessibility', group: k("Seeing"), label: k("Motion"),
        words: k("reduce motion, animations, moving, dizziness"), keys: ['motion'] },
    { id: 'letter-spacing', page: 'accessibility', group: k("Reading and listening"), label: k("Letter spacing"),
        words: k("space between letters"), keys: ['letter_spacing'] },
    { id: 'word-spacing', page: 'accessibility', group: k("Reading and listening"), label: k("Word spacing"),
        words: k("space between words"), keys: ['word_spacing'] },
    { id: 'line-spacing', page: 'accessibility', group: k("Reading and listening"), label: k("Line spacing"),
        words: k("line height, space between lines"), keys: ['line_spacing'] },
    { id: 'reading-line', page: 'accessibility', group: k("Reading and listening"), label: k("Reading line"),
        words: k("reading ruler, reading guide, focus line"), keys: ['reading_line'] },
    { id: 'read-aloud', page: 'accessibility', group: k("Reading and listening"), label: k("Read aloud"),
        words: k("voice, speech, text to speech, speak, read out loud, narrator, listen"), terms: ['TTS'], keys: ['read_aloud'] },
    { id: 'reading-speed', page: 'accessibility', group: k("Reading and listening"), label: k("Reading speed"), within: 'read-aloud',
        words: k("voice speed, speech rate, talk faster, talk slower"), keys: ['speech_rate'] },
    { id: 'card-audio', page: 'accessibility', group: k("Reading and listening"), label: k("Play card recordings by themselves"),
        words: k("autoplay, sound, audio, card recordings"), keys: ['card_audio_autoplay'] },
    { id: 'time-limits', page: 'accessibility', group: k("Time and answers"), label: k("Time limits"),
        words: k("timer, clock, extra time, more time, time to answer, countdown"), keys: ['drill_time_scale'] },
    { id: 'confirm-answers', page: 'accessibility', group: k("Time and answers"), label: k("Confirm before grading"),
        words: k("accidental tap, misclick, press twice, confirm answer"), keys: ['confirm_answers'] },
    { id: 'shortcuts', page: 'accessibility', sub: 'shortcuts', group: k("Keyboard shortcuts"), label: k("Single-key shortcuts"), within: 'confirm-answers', needs: 'keyboard',
        words: k("hotkeys, keyboard, keys"), keys: ['key_shortcuts'] },

    // ---- Learning -------------------------------------------------------------
    { id: 'proving', page: 'learning', group: k("Proving a topic"), label: k("Proving a topic"),
        words: k("mastery gate, mastery check, quiz, exam, proof, test before moving on, just track, require proof"),
        keys: ['mastery_gate_mode'] },
    { id: 'mastery-numbers', page: 'learning', group: k("Proving a topic"), label: k("Fine-tune these numbers"), within: 'proving',
        words: k("pass mark, threshold, questions in a check, forgetting, decay"),
        keys: ['mastery_threshold', 'mastery_check_pass', 'mastery_check_size', 'decay_days'] },
    { id: 'days-off', page: 'learning', group: k("Days off"), label: k("Days off"),
        help: k("For all your courses. Nothing is planned, and reviews wait."),
        words: k("holiday, vacation, break, time off, away, busy week"), keys: ['days_off'] },
    { id: 'feed-topics', page: 'learning', sub: 'feed', group: k("Your feed"), label: k("Topics taught at once"),
        help: k("The open topics your feed goes round."),
        words: k("how many topics, at the same time, per course"), keys: ['feed_focus_total', 'feed_focus_per_project'] },
    { id: 'feed-reviews', page: 'learning', sub: 'feed', group: k("Your feed"), label: k("Flashcard reviews per day"),
        words: k("daily reviews, due cards, review limit, cards per day"), keys: ['feed_due_per_day'] },
    { id: 'feed-new-cards', page: 'learning', sub: 'feed', group: k("Your feed"), label: k("New flashcards per course per day"),
        words: k("new cards, daily limit, cards per day"), keys: ['feed_new_per_project'] },
    { id: 'feed-recall', page: 'learning', sub: 'feed', group: k("Your feed"), label: k("Recall questions per batch"),
        words: k("quick questions, old topics, revision"), keys: ['feed_recall_per_batch'] },
    { id: 'feed-parts', page: 'learning', sub: 'feed', group: k("Your feed"), label: k("Lesson parts per topic, at most"),
        words: k("lesson length, shorter lessons, longer lessons"), keys: ['feed_max_parts'] },
    { id: 'feed-paper', page: 'learning', sub: 'feed', group: k("Your feed"), label: k("Paper exercises"),
        words: k("handwriting, photograph your work, exercise by hand"), keys: ['feed_practice'] },
    { id: 'feed-draw-ahead', page: 'learning', sub: 'feed', group: k("Your feed"), label: k("Draw a lesson's animations ahead of time"),
        words: k("prepare animations, simulations ahead"), keys: ['feed_draw_ahead'] },
    { id: 'feed-widgets', page: 'learning', sub: 'feed', group: k("Your feed"), label: k("Build a topic's widget ahead of time"),
        words: k("prepare widgets, interactive widget ahead"), keys: ['feed_widgets'] },
    { id: 'feed-prepare-check', page: 'learning', sub: 'feed', group: k("Your feed"), label: k("Write the mastery check ahead of time"),
        words: k("prepare the test, check ready"), keys: ['feed_prepare_check'] },
    { id: 'feed-prepare-cards', page: 'learning', sub: 'feed', group: k("Your feed"), label: k("Write flashcards ahead of time"),
        words: k("prepare cards, automatic flashcards"), keys: ['feed_prepare_cards'] },
    { id: 'spelling', page: 'learning', group: k("Your answers"), label: k("Forgive spelling slips"),
        words: k("typos, spelling mistakes, misspelled answer"), keys: ['forgive_spelling'] },
    { id: 'run-code', page: 'learning', group: k("Your answers"), label: k("Run code answers"),
        words: k("programming, run code, code runner"), terms: ['Python', 'JavaScript'], keys: ['code_runner'] },
    { id: 'fit-engine', page: 'learning', sub: 'tuning', group: k("Fit the app to your answers"), label: k("Fit the app to your answers"),
        words: k("spaced repetition, scheduling, optimise, memory model"), terms: ['FSRS', 'BKT'] },
    { id: 'learner-profile', page: 'learning', group: k("Learner profile"), label: k("Learner profile"),
        words: k("about me, background, my level, profile, tell the tutor"), keys: ['user_profile'] },
    { id: 'remember-offers', page: 'learning', group: k("Learner profile"), label: k("Let the assistant suggest additions"),
        words: k("suggestions, remember this, facts about me, offer to add"), keys: ['remember_offers'] },

    // ---- AI & Models ----------------------------------------------------------
    { id: 'ai-enabled', page: 'ai', group: k("AI & Models"), label: k("Use AI features"),
        help: k("Switched off, the app still opens your saved courses, notes and flashcards."),
        words: k("turn off AI, disable AI, artificial intelligence"), keys: ['ai_enabled'] },
    { id: 'ai-connections', page: 'ai', group: k("Connections"), label: k("Connections"), within: 'ai-enabled',
        words: k("API key, provider, connect an AI, sign in, local model, model server"),
        terms: ['OpenRouter', 'ChatGPT', 'Anthropic', 'Claude', 'OpenAI', 'Google', 'Gemini', 'DeepSeek', 'Z.ai', 'Alibaba', 'Qwen', 'Moonshot', 'Kimi', 'Ollama', 'LM Studio'],
        reader: 'connections' },
    { id: 'ai-model', page: 'ai', group: k("Connections"), label: k("Model"), within: 'ai-connections',
        words: k("which model, choose a model, reasoning level, thinking"),
        keys: ['ai_model', 'ai_openai_model', 'ai_reasoning_effort', 'ai_provider_sort'], reader: 'model',
        unlessRefused: ['ai_provider'] },
    { id: 'job-models', page: 'ai', group: k("Which model does each job"), label: k("Which model does each job"), within: 'ai-connections',
        words: k("fallback model, backup model, model per task"), unlessRefused: ['ai_provider'] },
    { id: 'visuals', page: 'ai', sub: 'visuals', group: k("Visuals"), label: k("Visuals"),
        words: k("diagrams, charts, function graphs, molecules, animations, simulations, interactive widgets, drills"),
        keys: ['visual_kinds_off', 'visual_tier'] },
    { id: 'resource-hunting', page: 'ai', sub: 'jobs', group: k("Model jobs"), label: k("Resource hunting"),
        words: k("find resources, links, videos, reading list"), keys: ['creation_find_resources', 'lesson_reads_links'] },
    { id: 'photos', page: 'ai', sub: 'jobs', group: k("Model jobs"), label: k("Photos"),
        words: k("pictures, images for topics"), terms: ['Wikimedia Commons'], keys: ['creation_find_photos'] },
    { id: 'pdf-math', page: 'ai', sub: 'jobs', group: k("Model jobs"), label: k("PDF math recovery"),
        words: k("formulas, equations, scanned PDF, vision model"), keys: ['pdf_math_recovery', 'pdf_recovery_vision', 'pdf_recovery_vision_model'] },
    { id: 'atlas-names', page: 'ai', sub: 'jobs', group: k("Model jobs"), label: k("Atlas region names"),
        words: k("map, region names, naming model"), keys: ['atlas_naming_model'],
        unlessRefused: ['atlas_naming_model'] },
    { id: 'card-pictures', page: 'ai', sub: 'jobs', group: k("Model jobs"), label: k("Describe card pictures"),
        help: k("Describes photo questions, so the AI and screen readers can read them."),
        words: k("image descriptions, alt text, screen reader"), keys: ['paper_vision', 'paper_vision_model'] },
    { id: 'embeddings', page: 'ai', sub: 'jobs', group: k("Model jobs"), label: k("Vault semantic search"),
        help: k("Draws the atlas and searches your files by meaning. Keyword search works without it."),
        words: k("embeddings, embedding model, meaning search, vector search"), keys: ['embedding_enabled', 'embedding_provider', 'embedding_model'],
        unlessRefused: ['embedding_enabled'] },
    { id: 'labs-screen-teacher', page: 'ai', group: k("Labs"), label: k("Screen teacher"),
        words: k("share screen, microphone, live tutor, talk to the tutor"), terms: ['Gemini Live'], keys: ['labs_screen_teacher'], notIn: 'phone',
        unlessRefused: ['labs_screen_teacher'] },
    { id: 'labs-screen-teacher-record', page: 'ai', group: k("Labs"), label: k("Keep a record of each session"), within: 'labs-screen-teacher',
        words: k("recording, transcript, save the conversation, session history"), keys: ['labs_screen_teacher_record'], notIn: 'phone',
        unlessRefused: ['labs_screen_teacher', 'labs_screen_teacher_record'] },
    { id: 'labs-screen-teacher-limit', page: 'ai', group: k("Labs"), label: k("Spending limit for one session"), within: 'labs-screen-teacher',
        words: k("spending limit, screen teacher cost, price of a session"), keys: ['labs_screen_teacher_limit'], notIn: 'phone',
        unlessRefused: ['labs_screen_teacher', 'labs_screen_teacher_limit'] },
    { id: 'labs-talk', page: 'ai', group: k("Labs"), label: k("Talk with the tutor"),
        words: k("voice, speak, spoken conversation, microphone, oral practice"), terms: ['Gemini Live'], keys: ['labs_talk'], notIn: 'phone',
        unlessRefused: ['labs_talk'] },
    { id: 'labs-talk-limit', page: 'ai', group: k("Labs"), label: k("Spending limit for one talk"), within: 'labs-talk',
        words: k("spending limit, voice cost, price of a talk"), keys: ['labs_talk_limit'], notIn: 'phone',
        unlessRefused: ['labs_talk', 'labs_talk_limit'] },

    // ---- Account & sync -------------------------------------------------------
    { id: 'sync-account', page: 'sync', group: k("Sync"), label: k("Sync with my account"), only: 'desktop', needs: 'sync',
        words: k("cloud, online library, synchronise, another computer, same library everywhere, own server"), reader: 'sync' },

    // ---- Web & research -------------------------------------------------------
    { id: 'web-answers', page: 'web', group: k("Answering with the web"), label: k("Let answers use the web"),
        words: k("internet, web search, browse, online, look things up"), keys: ['ai_web_search'] },
    { id: 'advanced-search', page: 'web', group: k("Answering with the web"), label: k("Advanced search"), within: 'web-answers',
        words: k("own search engine, search server"), terms: ['SearXNG'], keys: ['searxng_url'] },
    { id: 'search-links', page: 'web', group: k("Search links"), label: k("Search links"),
        words: k("search engines, look up a word, add a search site"), terms: ['Google', 'Wikipedia', 'YouTube', 'DuckDuckGo', 'arXiv', 'Wolfram MathWorld'] },

    // ---- Devices & security ---------------------------------------------------
    { id: 'connect-phone', page: 'devices', group: k("Other devices"), label: k("Connect a phone"),
        words: k("QR code, mobile, tablet, pair, second device, scan code"), secret: true, ownSignIn: true },
    { id: 'tailscale', page: 'devices', group: k("Other devices"), label: k("Tailscale"), within: 'connect-phone',
        words: k("remote access, from anywhere, VPN"), terms: ['Tailscale'], secret: true, ownSignIn: true },
    { id: 'password', page: 'devices', group: k("Security"), label: k("Password"),
        words: k("password, lock, lock the app, keep others out, sign in, log in, protect, security"), secret: true },
    { id: 'api-key', page: 'devices', group: k("Security"), label: k("API key"),
        words: k("scripts, bots, token, automation"), within: 'password', secret: true, ownSignIn: true },

    // ---- Library & about ------------------------------------------------------
    { id: 'import-export', page: 'library', group: k("Backup and import"), label: k("Course files"),
        words: k("backup, back up my courses, save a copy, download, restore, move to another computer, file"), terms: ['.studyvault', 'JSON'] },
    { id: 'anki', page: 'library', group: k("Backup and import"), label: k("Import an Anki deck"),
        words: k("deck import, flashcards from another app"), terms: ['Anki', '.apkg'] },
    { id: 'recently-deleted', page: 'library', sub: 'deleted', group: k("Recently deleted"), label: k("Recently deleted"),
        words: k("trash, bin, undelete, restore deleted"), },
    { id: 'downloads', page: 'library', sub: 'downloads', group: k("Downloads"), label: k("Downloads"),
        words: k("offline, without internet, no connection, on this phone, storage, free up space, remove a download"), notIn: 'phone' },
    { id: 'automatic-downloads', page: 'library', sub: 'downloads', group: k("Downloads"), label: k("Automatic downloads"), within: 'downloads',
        help: k("Downloads every active course, except those you stop or remove."), words: k("download by itself, all courses, mobile data, offline"), notIn: 'phone' },
    { id: 'your-data', page: 'library', group: k("This computer"), label: k("Your data"), only: 'desktop',
        help: k("Back this folder up and you have backed up everything."),
        words: k("library folder, data location, where my files are, path") },
    { id: 'keep-running', page: 'library', group: k("This computer"), label: k("Keep running in the background"), only: 'desktop', within: 'your-data',
        words: k("tray, close to tray, background"), keys: ['desktop_keep_running'] },
    { id: 'autostart', page: 'library', group: k("This computer"), label: k("Start when I sign in"), only: 'desktop', within: 'your-data',
        words: k("start with the computer, autostart, launch at login"), keys: ['desktop_autostart_window'], reader: 'autostart' },
    { id: 'window-mode', page: 'library', group: k("This computer"), label: k("How the window opens"), only: 'desktop',
        words: k("full screen, maximised window"), keys: ['desktop_window_mode'] },
    { id: 'activity-log', page: 'library', sub: 'records', group: k("Records & diagnostics"), label: k("Keep a local log"),
        words: k("log, diagnostics, history of what happened"), keys: ['activity_log_enabled'] },
    { id: 'daily-reminder', page: 'library', group: k("This phone"), label: k("Daily reminder"), only: 'phone',
        help: k("On days with topics planned or cards to review."),
        words: k("notifications, remind me, study reminder, alarm") },
    { id: 'reminder-time', page: 'library', group: k("This phone"), label: k("Reminder time"), only: 'phone', within: 'daily-reminder',
        words: k("notifications, remind me, study reminder, alarm") },
    { id: 'version', page: 'library', group: k("About"), label: k("Version"),
        words: k("about, which version, copy details") },
    { id: 'updates', page: 'library', group: k("About"), label: k("Updates"),
        words: k("update, upgrade, new version, beta, release channel"), keys: ['update_check', 'update_channel'], notIn: 'phone',
        unlessRefused: ['update_check', 'update_channel'] },
    { id: 'install-count', page: 'library', group: k("About"), label: k("Share anonymous statistics"),
        words: k("statistics, telemetry, analytics, tracking, privacy, usage data, opt out"), notIn: 'phone', within: 'version', ownCopy: true },
    { id: 'report-problem', page: 'library', group: k("About"), label: k("Found a problem?"),
        words: k("bug, report a problem, feedback, issue, help"), },
    { id: 'source-code', page: 'library', group: k("About"), label: k("Source code"),
        words: k("open source, licence"), terms: ['GitHub'] },
    { id: 'licences', page: 'library', group: k("About"), label: k("Open-source software"),
        help: k("What the app is built from, with each licence."), words: k("open source, licence") },
];

/**
 * Rows of server/settingsSchema.js no entry reads, each with why. Rows the
 * schema marks `internal` (bookkeeping no person sets) need no line here.
 * @type {Record<string, string>}
 */
export const NOT_INDEXED_KEYS = {
    theme_surfaces: 'what the splash paints, copied from the theme',
    page_pattern_colour: 'drawing data of the background, not a choice to read out',
    page_pattern_custom: 'drawing data of the background, not a choice to read out',
    page_pattern_photo: 'the background photo itself',
    sidebarWidth: 'a panel dragged wider, not set in Settings',
    detailPanelWidth: 'a panel dragged wider, not set in Settings',
    atlas_color_mode: 'set on the Atlas screen',
    atlas_surface: 'set on the Atlas screen',
    atlas_viewer: 'set on the Atlas screen',
    welcome_done: 'a first-run screen seen',
    about_you_ask: 'whether Today still asks for About you',
    ai_setup_dismissed: 'a notice dismissed',
    account_offer_dismissed: 'a notice dismissed',
    library_notice_dismissed: 'a notice dismissed',
    app_placement_notice_dismissed: 'a notice dismissed',
    onboarding_dismissed: 'a notice dismissed',
    celebrated_projects: 'a celebration shown once',
    reopened_projects: 'a celebration shown once',
    placement_dismissed: 'a notice dismissed',
    catch_up: 'how reviews that piled up are shared out, set on Today',
    photos_looked_for: 'photo runs done, bookkeeping',
    photos_owed: 'photos still to look for, bookkeeping',
    time_zone: 'taken from the page, never typed',
    deck_new_per_day: 'API only, no screen writes it',
    ai_provider_order: 'kept with the model choice, a list of ids',
    ai_provider: 'read as part of the connection in use',
    ai_openai_base_url: 'an address, never read (it can hold a password)',
    ai_ollama_url: 'an address, never read (it can hold a password)',
    bkt_params: 'fitted numbers, shown on their own panel',
    bkt_params_meta: 'fitted numbers, shown on their own panel',
    fsrs_params: 'fitted numbers, shown on their own panel',
    fsrs_params_meta: 'fitted numbers, shown on their own panel',
    update_latest: 'what the update check found, bookkeeping',
    update_last_check: 'when the update check ran, bookkeeping',
    update_last_error: 'what the update check hit, bookkeeping',
    update_answer_channel: 'what the update check found, bookkeeping',
    update_check_asked: 'a question asked once',
};

/**
 * Rows a page draws that are not entries of their own, each with why
 * (matched on the row's label key).
 * @type {{ page: SettingsPage, label: string, why: string }[]}
 */
export const NOT_INDEXED_ROWS = [
    { page: 'devices', label: 'Sign out everywhere', why: 'a button under Password, which is the entry' },
    { page: 'devices', label: 'Remove password', why: 'a button under Password, which is the entry' },
    { page: 'library', label: 'Update channel', why: 'under Updates, which is the entry' },
    { page: 'library', label: 'Check for updates automatically', why: 'under Updates, which is the entry' },
    { page: 'ai', label: 'Leave out these three for small models', why: 'under the kinds on Visuals, which is the entry' },
    { page: 'library', label: 'When it starts with the computer', why: 'how Start when I sign in comes up, drawn under it; that row is the entry' },
    { page: 'library', label: 'Quit', why: 'a button that closes the app, not a setting' },
    { page: 'sync', label: 'Your library online', why: 'a link to the library online, drawn while sync is on; that switch is the entry' },
    { page: 'sync', label: "This computer's library", why: 'one answer to which library to keep, asked once' },
    { page: 'sync', label: 'The library in your account', why: 'one answer to which library to keep, asked once' },
    { page: 'sync', label: '{{count}} files only on this computer', why: 'what sync has left, not a setting' },
    { page: 'sync', label: '{{count}} files not on this computer yet', why: 'what sync has left, not a setting' },
    { page: 'sync', label: '{{count}} changes waiting to go up', why: 'what sync has left, not a setting' },
    { page: 'sync', label: 'Backup before syncing', why: 'where the last backup is, not a setting' },
    { page: 'sync', label: 'Could not load this list', why: 'a list that did not load, with Try again' },
    { page: 'sync', label: 'Remove a computer', why: 'a link to the page that lists the computers, drawn while sync is on; that switch is the entry' },
    { page: 'sync', label: 'Add another computer', why: 'how another computer joins, not a setting' },
];

/**
 * Files whose rows can carry a label worked out at run time and hold a state,
 * not a setting, each with why. A row there with a plain label is still an
 * entry or a line in `NOT_INDEXED_ROWS`.
 * @type {{ file: string, why: string }[]}
 */
export const STATE_ROW_FILES = [
    { file: 'src/components/settings/SyncSettings.tsx', why: 'where sync is now (offline, paused, up to date)' },
    { file: 'src/components/settings/SyncKeptList.tsx', why: 'the versions sync kept on this computer' },
    { file: 'src/components/settings/SyncComputers.tsx', why: 'the computers that sync, each by its name' },
];

/**
 * Group captions a page draws with no entry under them, each with why.
 * @type {{ page: SettingsPage, group: string, why: string }[]}
 */
export const NOT_INDEXED_GROUPS = [];

/**
 * The entry `id` names, or null.
 * @param {string} id
 */
export function settingEntry(id) {
    return SETTINGS_INDEX.find(e => e.id === id) ?? null;
}

/**
 * Where an entry opens: the page it is drawn on, then the row.
 * @param {SettingsIndexEntry} entry
 */
export function settingHref(entry) {
    return `/settings#${entry.sub ?? entry.page}/${entry.id}`;
}

/**
 * The entries a build offers: the desktop app's and the phone app's own rows only where they are drawn, and a row
 * Settings leaves out where the server refuses it (`unlessRefused`) only where it is taken. The app's own ways in
 * (`ownSignIn`) go where the deployment has accounts of its own, and the rows about a copy its own user runs
 * (`ownCopy`) where it is run for others.
 * @param {{ desktop?: boolean, phone?: boolean, refused?: (key: string) => boolean, accounts?: boolean, extended?: boolean }} [opts]  `refused`, `accounts`, `extended`: server/extension.js `offeredHere`
 */
export function offeredEntries({ desktop = false, phone = false, refused = () => false, accounts = false, extended = false } = {}) {
    return SETTINGS_INDEX.filter(e => (!e.only || (e.only === 'desktop' ? desktop : phone)) && !(phone && e.notIn === 'phone')
        && !e.unlessRefused?.some(refused) && !(accounts && e.ownSignIn) && !(extended && e.ownCopy));
}
