// What each setting does, what changing it changes, and what the assistant may do
// about it. One entry per id of server/settingsIndex.js, no more and no fewer
// (tools/settings-search-gates.mjs): a setting added there with no line here fails.
//
// The assistant's `open_setting` (server/settingActions.js) reads it out in full. It
// is a file of its own, not more fields on the index, because the page bundles the
// index and none of this is drawn on a page. The values a row takes are NOT here:
// they come from the row's validator (`allows` in server/settingsSchema.js), so the
// description and the writer cannot disagree.
//
// Each entry:
//   does      what the setting is, for a model that has never seen the page
//   changes   what is different after it is changed, and what is not
//   act       what the assistant may do:
//             'marker'  it writes [[set:KEY:VALUE]] in its answer and the page applies
//                       it (server/assistantSettings.js SETTABLE_KEYS)
//             'apply'   change_setting saves it at once, with Undo in the chat, when
//                       the learner's own words asked for it
//             'ask'     change_setting only prepares it; the learner presses Apply
//             'links'   the search links' own tools
//             'break'   it writes a ```break block, which the learner presses to add
//   readOnly  instead of `act`: why the assistant never changes it. Said to the
//             model, and through it to the learner
//   rows      for 'apply' and 'ask': the `settings` rows change_setting takes, each
//             with the name the page gives it and the names of its values
//               label   a translation key
//               values  stored value → translation key; a number has none
//               offer   the values the assistant may choose, when not all of them
//               percent the page shows n/100 as a percent; 0 is refused (it reads
//                       as "never set")
//               times   the value is a multiple ("×2")
//               levels  the page shows a slider's level, 1 upwards, for these stored
//                       values (src/utils/pagePattern.ts); the assistant speaks levels too
//               words   what to call the values to the model, where "on" and "off"
//                       would read the wrong way round
//               lists   for a comma-separated row: what it is a list OF, said to the model
//   leave     the entry's rows change_setting does not take, each with why
//
// The level follows what a wrong change costs. What is only looked at and comes back
// with one press is 'marker' or 'apply'. What changes what is scheduled, taught,
// measured, sent or billed is 'ask'. Passwords, keys, other devices, where requests
// go, and files are never the assistant's.

import { k } from './clientError.js';

/**
 * @typedef {{ label: string, values?: Record<string, string>, offer?: string[], percent?: boolean, times?: boolean, lists?: string,
 *   levels?: readonly string[], words?: Record<string, string> }} GuideRow
 * @typedef {{ does: string, changes: string, act?: 'marker' | 'apply' | 'ask' | 'links' | 'break', readOnly?: string,
 *   rows?: Record<string, GuideRow>, leave?: Record<string, string> }} GuideEntry
 */

const ON_OFF = Object.freeze({ true: k("On"), false: k("Off"), on: k("On"), off: k("Off") });
/** @param {string} label @returns {GuideRow} */
const onOff = (label) => ({ label, values: ON_OFF });

const LOOKS_ONLY = 'Only how the app looks or reads aloud. Nothing about courses, cards or progress.';
const NEXT_BATCH = 'It applies to the next cards the feed prepares. Lessons and cards already written stay, and no record of what they know changes.';

/** @type {Record<string, GuideEntry>} */
export const SETTINGS_GUIDE = {
    // ---- General ------------------------------------------------------------
    theme: { act: 'marker', does: 'Light, dark, or following the computer.', changes: LOOKS_ONLY },
    'text-size': { act: 'marker', does: 'How large the whole interface is drawn, in percent.', changes: LOOKS_ONLY },
    'larger-ui': { act: 'marker', does: 'Small labels grow to normal text size and every button gets bigger and easier to hit.', changes: LOOKS_ONLY },
    colours: { act: 'marker', does: 'The accent colour (buttons, links, progress) and the colour of the page itself.', changes: LOOKS_ONLY },
    'app-icon': { act: 'apply', does: 'The app\'s own icon: the detailed or the simple drawing, its background colour, and how round its corners are.',
        changes: 'The icon in the app, the browser tab and, on a desktop install, the taskbar and shortcuts (Windows may take a while to redraw those).',
        rows: {
            app_icon_style: { label: k("App icon"), values: { full: k("Detailed"), simple: k("Simple") } },
            app_icon_bg: { label: k("Icon background") },
            app_icon_radius: { label: k("Corners") },
        } },
    background: { act: 'apply', does: 'A quiet drawing behind the page: a ready-made pattern, a design of their own, or their own photo.',
        changes: `${LOOKS_ONLY} It is not drawn while Contrast is Higher.`,
        rows: {
            page_pattern: { label: k("Background pattern or photo"),
                values: { none: k("No pattern"), leaves: k("Leaves"), forest: k("Forest"), flowers: k("Flowers"), sea: k("Sea"), night: k("Night sky"),
                    school: k("School"), animals: k("Animals"), shapes: k("Shapes"), dots: k("Dots"), custom: k("Your design"), photo: k("Your photo") },
                // A design is drawn and a photo is chosen on the page: neither is a word to pick.
                offer: ['none', 'leaves', 'forest', 'flowers', 'sea', 'night', 'school', 'animals', 'shapes', 'dots'] },
            page_pattern_strength: { label: k("Pattern strength"), levels: ['10', '20', '30', '40', '50', '60', '70', '80', '90', '100'] },
            page_pattern_size: { label: k("Pattern size"), levels: ['64', '80', '100', '125', '156', '195', '244', '305', '381', '477'] },
            page_pattern_spacing: { label: k("Pattern spacing"), levels: ['90', '100', '120', '140', '165', '195', '230', '270', '320', '375'] },
        } },
    'bottom-bar-names': { act: 'apply', does: 'Whether the phone\'s bottom bar shows each place\'s name under its icon.',
        changes: 'The bottom bar on a phone, nothing else.',
        rows: { phone_nav_icons_only: { label: k("Names in the bottom bar"), values: { true: k("Off"), false: k("On") },
            words: { true: 'icons only', false: 'names shown' } } } },
    language: { act: 'marker', does: 'The language of the app\'s own buttons and labels.', changes: 'The interface only. Courses, notes and cards keep their own language.' },
    numbers: { act: 'marker', does: 'How numbers are written: the decimal mark and the thousands separator.', changes: 'How numbers are shown on every screen, not what they are.' },

    // ---- Accessibility --------------------------------------------------------
    contrast: { act: 'marker', does: 'Darker text and stronger borders, or what the device prefers.', changes: LOOKS_ONLY },
    motion: { act: 'marker', does: 'Whether things on screen move: transitions and animations.', changes: LOOKS_ONLY },
    'letter-spacing': { act: 'marker', does: 'The space between letters in reading text.', changes: LOOKS_ONLY },
    'word-spacing': { act: 'marker', does: 'The space between words in reading text.', changes: LOOKS_ONLY },
    'line-spacing': { act: 'marker', does: 'The space between lines in reading text.', changes: LOOKS_ONLY },
    'reading-line': { act: 'marker', does: 'A band under the line the pointer is on, in lessons and notes.', changes: LOOKS_ONLY },
    'read-aloud': { act: 'marker', does: 'A speaker button on cards, questions, lessons and answers, using the computer\'s own voices.', changes: LOOKS_ONLY },
    'reading-speed': { act: 'marker', does: 'How fast read aloud speaks, in percent of the voice\'s own speed.', changes: LOOKS_ONLY },
    'card-audio': { act: 'marker', does: 'Whether a card\'s recording plays by itself when the card is shown.', changes: LOOKS_ONLY },
    'time-limits': { act: 'ask', does: 'How long a timed practice drill gives for each item: the written time, twice it, three times it, or no clock at all.',
        changes: 'Every timed drill from now on. Results already recorded stay as they are.',
        rows: { drill_time_scale: { label: k("Time limits"), times: true, values: { 1: k("Normal"), 2: k("×{{n}}"), 3: k("×{{n}}"), off: k("No clock") } } } },
    'confirm-answers': { act: 'marker', does: 'A first press only selects an answer or a rating; a second one grades it.', changes: 'How answers are pressed, not how they are graded.' },
    shortcuts: { act: 'marker', does: 'Whether single keys (no Ctrl or Cmd) do things in the app.', changes: 'Single-key shortcuts only. Shortcuts with Ctrl or Cmd keep working.' },

    // ---- Learning -------------------------------------------------------------
    proving: { act: 'ask', does: 'What it takes to call a topic done: marking it (Just track), being offered a check that may be skipped (Ask me), or passing the check (Require proof).',
        changes: 'What happens the next time a topic is finished. Topics already done stay done.',
        rows: { mastery_gate_mode: { label: k("Proving a topic"), values: { off: k("Just track"), advisory: k("Ask me"), enforced: k("Require proof") } } } },
    'mastery-numbers': { act: 'ask', does: 'The numbers behind a proven topic: the running estimate that proves it, the score that passes one check, how many questions a check asks, and after how many days without practice it starts to fade.',
        changes: 'How topics are judged from now on, and which proven topics count as fading. Answers already given are not regraded. The defaults suit most people.',
        rows: {
            mastery_threshold: { label: k("Mastery estimate to pass (%)"), percent: true },
            mastery_check_pass: { label: k("Mastery check score to pass (%)"), percent: true },
            mastery_check_size: { label: k("Questions in a mastery check") },
            decay_days: { label: k("Days before a proven topic fades") },
        } },
    'days-off': { act: 'break', does: 'Days without study that they set beforehand, such as a holiday. They hold for every course at once.',
        changes: 'No topic is planned on those days and reviews wait. The work moves to the days around them, and afterwards the cards that waited are shared out over several days. No deadline and no card\'s own schedule changes.' },
    'feed-topics': { act: 'ask', does: 'How many open topics the learning feed teaches side by side, and how many of those may come from one course.', changes: NEXT_BATCH,
        rows: { feed_focus_total: { label: k("Topics taught at once") }, feed_focus_per_project: { label: k("Topics taught at once from one course") } } },
    'feed-reviews': { act: 'ask', does: 'The most due flashcards the feed shows in one day.', changes: 'Due cards over this number wait for the next day. No card\'s own schedule changes.',
        rows: { feed_due_per_day: { label: k("Flashcard reviews per day") } } },
    'feed-new-cards': { act: 'ask', does: 'How many flashcards never seen before one course may bring in a day. A deck can have its own number, which wins.', changes: 'How fast new cards start. More new cards today means more reviews in the days after.',
        rows: { feed_new_per_project: { label: k("New flashcards per course per day") } } },
    'feed-recall': { act: 'ask', does: 'How many quick questions about topics proven a while ago each batch of the feed holds. 0 turns them off.', changes: NEXT_BATCH,
        rows: { feed_recall_per_batch: { label: k("Recall questions per batch") } } },
    'feed-parts': { act: 'ask', does: 'The most parts one topic\'s lesson is cut into. A small topic gets fewer.', changes: NEXT_BATCH,
        rows: { feed_max_parts: { label: k("Lesson parts per topic, at most") } } },
    'feed-paper': { act: 'ask', does: 'Whether the feed may add an exercise to work by hand on paper and photograph for marking. Many topics get none either way.', changes: NEXT_BATCH,
        rows: { feed_practice: onOff(k("Paper exercises")) } },
    'feed-draw-ahead': { act: 'ask', does: 'Whether animations and simulations are drawn before the lesson is opened.', changes: 'On, they are ready when the lesson is reached. Off, each is drawn when reached, and the model call for ones never reached is saved.',
        rows: { feed_draw_ahead: onOff(k("Draw a lesson's animations ahead of time")) } },
    'feed-widgets': { act: 'ask', does: 'Whether one hands-on widget per topic is built ahead of time, where it helps.', changes: 'On, it is ready when reached. Off saves the model call it costs.',
        rows: { feed_widgets: onOff(k("Build a topic's widget ahead of time")) } },
    'feed-prepare-check': { act: 'ask', does: 'Whether the questions of a topic\'s mastery check are written before it is opened.', changes: 'On, a check opens at once. Off, it is written while they wait.',
        rows: { feed_prepare_check: onOff(k("Write the mastery check ahead of time")) } },
    'feed-prepare-cards': { act: 'ask', does: 'Whether a few flashcards are written for each topic the feed teaches.', changes: 'On, new cards keep appearing in the feed. Off, cards come only from what they add or import. Cards already there stay.',
        rows: { feed_prepare_cards: onOff(k("Write flashcards ahead of time")) } },
    spelling: { act: 'ask', does: 'Whether a typed answer with one small slip in a longer word counts as right, with the right spelling shown.', changes: 'How typed answers are marked from now on. Better left off when spelling is what they are learning.',
        rows: { forgive_spelling: onOff(k("Forgive spelling slips")) } },
    'run-code': { act: 'ask', does: 'Whether Python and JavaScript answers are run on this device against the question\'s tests.', changes: 'Off, the AI judges code answers instead of the tests.',
        rows: { code_runner: onOff(k("Run code answers")) } },
    'fit-engine': { does: 'Tunes review timing and the mastery estimate to their own answer history.', changes: 'When cards come back and how fast an estimate moves.',
        readOnly: 'It is an analysis they start and compare on its own page before accepting, not a value to set.' },
    'learner-profile': { does: 'What they wrote about themselves, which every lesson and answer is pitched to.', changes: 'How the tutor explains things, from the next message on.',
        readOnly: 'The words are theirs. A sentence they said about themselves can be offered with the remember block; anything else they type on the page.' },
    'remember-offers': { act: 'ask', does: 'Whether the assistant may offer to add a sentence they said about themselves to About you. Nothing is added until they press Add.', changes: 'Off, no such line is offered in answers from now on. What About you already holds stays.',
        rows: { remember_offers: onOff(k("Let the assistant suggest additions")) } },

    // ---- AI & Models ----------------------------------------------------------
    'ai-enabled': { act: 'ask', does: 'The one switch for every AI feature: lessons, questions, checks and this assistant.', changes: 'Off, this conversation stops working too, and only the page can switch it on again. Saved courses, notes and flashcards still open.',
        rows: { ai_enabled: onOff(k("Use AI features")) } },
    'ai-connections': { does: 'The AI services and local model servers the app may use, each with its key or sign-in.', changes: 'Which services the app can send a lesson or a question to.',
        readOnly: 'A connection holds a key or a sign-in, and decides where their words are sent.' },
    'ai-model': { does: 'The model that writes lessons and answers, and how much it reasons first.', changes: 'The quality, speed and cost of everything the AI writes from then on.',
        readOnly: 'It is picked from the list the connected service offers, with prices, on its page; it decides what they are billed.' },
    'job-models': { does: 'Which model does each kind of work, and which one steps in when another fails.', changes: 'The cost and quality of each kind of work.',
        readOnly: 'Each model is picked from the connected service\'s list on the page, and decides what they are billed.' },
    visuals: { act: 'ask', does: 'Which kinds of picture the tutor may draw, and whether simulations, 3D models and widgets are left out for a small model (one not named 14B or larger).', changes: 'What new lessons and answers may contain. Anything already drawn stays.',
        rows: {
            visual_kinds_off: { label: k("Kinds of picture switched off"), lists: 'the kinds that are switched OFF. Give the whole new list, or none to switch every kind on',
                values: { mermaid: k("Diagrams"), 'vega-lite': k("Charts"), plot: k("Function graphs"), smiles: k("Molecules"), drill: k("Practice drills"), animation: k("Animations"), p5: k("Simulations"), scene3d: k("3D models"), widget: k("Interactive widgets") } },
            // The page's switch stands the other way round from the row: ON is 'auto'.
            visual_tier: { label: k("Leave out simulations, 3D models and widgets for small models"), values: { full: k("Off"), auto: k("On"), basic: k("On") }, offer: ['full', 'auto'],
                words: { full: 'offered to every model', auto: 'left out for small models', basic: 'left out for every model' } },
        } },
    'resource-hunting': { act: 'ask', does: 'Whether links are searched for every topic while a course is created, and whether a lesson reads its topic\'s first two links before it is written.', changes: 'Courses created and lessons written from now on. Both open web pages, so both take time.',
        rows: {
            creation_find_resources: onOff(k("Find resources for every topic during creation")),
            lesson_reads_links: onOff(k("Let lessons read their topic’s links")),
        } },
    photos: { act: 'ask', does: 'Whether a new course looks on Wikimedia Commons for freely licensed photos of topics learned by looking.', changes: 'Courses created from now on.',
        rows: { creation_find_photos: onOff(k("Find photos for topics learned by sight")) } },
    'pdf-math': { act: 'ask', does: 'What happens to PDF pages whose formulas were lost in the text: pdf_math_recovery switches re-reading them on or off, and pdf_recovery_vision says who re-reads them (a model that sees pictures when it can, always the model, or only local OCR).', changes: 'Documents added from now on. Pages sent to a model go to the connected AI service.',
        rows: {
            pdf_math_recovery: { label: k("PDF math recovery"), values: { auto: k("On"), off: k("Off") } },
            pdf_recovery_vision: { label: k("PDF math recovery"), values: { auto: k("Auto (recommended)"), always: k("Prefer vision model"), never: k("OCR only") } },
        },
        leave: { pdf_recovery_vision_model: 'A model is picked from the connected service\'s list on the page.' } },
    'atlas-names': { does: 'Which model names the regions of the atlas.', changes: 'Regions that have no name yet.', readOnly: 'A model is picked from the connected service\'s list on the page.' },
    'card-pictures': { does: 'Writes descriptions of the pictures on flashcards, for the AI and for screen readers.', changes: 'Which cards the tutor and a screen reader can read.', readOnly: 'It is a job they start on the page, with the number of pictures it will send to the model shown first.' },
    embeddings: { does: 'Searching files by meaning, and the map in the atlas, through an embedding model.', changes: 'Changing it re-reads the whole library.', readOnly: 'It can re-index every document, which takes long and may cost money; the page says how much first.' },
    'labs-screen-teacher': { does: 'An experiment: a teacher that sees one shared window and hears the microphone.', changes: 'Whether that screen exists in the app.', readOnly: 'It sends a picture of their screen and their voice to an outside service, so only they turn it on.' },
    'labs-screen-teacher-record': { does: 'Keeps what was said in a screen teacher session, the marks, and pictures of the shared window, on this computer only.', changes: 'Whether sessions from now on are kept. Records already kept stay until they delete them, under Past sessions.', readOnly: 'It keeps pictures of their screen, so only they turn it on or off.' },
    'labs-screen-teacher-limit': { does: 'The cost at which a screen teacher session pauses and asks before it goes on.', changes: 'How much one session may cost before it stops to ask.', readOnly: 'It limits what their own key is charged, so only they change it.' },
    'labs-talk': { does: 'An experiment: a spoken conversation with the tutor about a topic and its files, kept as text.', changes: 'Whether a topic and the assistant offer to start one.', readOnly: 'It sends their voice, the topic and parts of their files to an outside service that charges their key, so only they turn it on.' },
    'labs-talk-limit': { does: 'The cost at which a spoken talk pauses and asks before it goes on.', changes: 'How much one talk may cost before it stops to ask.', readOnly: 'It limits what their own key is charged, so only they change it.' },

    // ---- Account & sync -------------------------------------------------------
    'sync-account': { does: 'Keeps this library the same online and on every computer they connect, through a Terramentor server.', changes: 'Where the library is stored: the whole of it is also kept on that server.', readOnly: 'It signs them in and sends their library to a server, so only they connect or disconnect it.' },

    // ---- Web & research -------------------------------------------------------
    'web-answers': { act: 'ask', does: 'Whether an answer may search the web and read pages.', changes: 'On, the words of a search leave this computer, and each search is shown in the chat. Off, answers use only the model and their own library.',
        rows: { ai_web_search: onOff(k("Let answers use the web")) } },
    'advanced-search': { does: 'The address of a search server of their own, used for web answers.', changes: 'Where search words are sent.', readOnly: 'It decides where their searches go, so it is typed in on this computer or with the password.' },
    'search-links': { act: 'links', does: 'Links under a topic and a missed answer that open another site\'s search page with the topic already filled in: YouTube, Google, Wikipedia and any site they add. A link sends nothing until it is pressed, and the AI never reads what it opens.', changes: 'Which links are offered. Built-in links can be switched off but not removed; added ones can be removed.' },

    // ---- Devices & security ---------------------------------------------------
    'connect-phone': { does: 'Pairs a phone or another device with this library by a QR code.', changes: 'Which devices can open the library.', readOnly: 'It lets another device in, so only they do it.' },
    tailscale: { does: 'Reaching the library from outside the home network.', changes: 'From where the library can be opened.', readOnly: 'It opens the app to other devices, so only they do it.' },
    password: { does: 'The password that locks the app.', changes: 'Who can open the library.', readOnly: 'A password is never read or set by the assistant.' },
    'api-key': { does: 'A key that lets a script or another program use the library.', changes: 'Which programs can read and change the library.', readOnly: 'A key is never read or made by the assistant.' },

    // ---- Library & about ------------------------------------------------------
    'import-export': { does: 'Saves courses to a file, or brings a course file in.', changes: 'Adds courses to the library, or writes a copy of them.', readOnly: 'It is an action on files they choose, not a value to set.' },
    anki: { does: 'Brings an Anki deck in as flashcards.', changes: 'Adds a deck to the library.', readOnly: 'It is an action on a file they choose, not a value to set.' },
    'recently-deleted': { does: 'What was deleted lately, with a way to bring each back.', changes: 'Brings back what they choose.', readOnly: 'It is a list to choose from on the page, not a value to set.' },
    downloads: { does: 'The courses kept on the device they hold, so that they open there without a connection, and the room each takes.', changes: 'Removing one frees its room on that device. The course and every answer stay in the library.', readOnly: 'A download is on the device, not in the library, so they start and remove it there.' },
    'automatic-downloads': { does: 'Whether the app installed on this device (on a phone, from its Home Screen) downloads every active course by itself, so that they open there without a connection.', changes: 'Off, no more are downloaded by themselves. Those already on that device stay and are kept up to date. On again, every active course comes, those removed or stopped before too.', readOnly: 'It is about that one device and is kept on it, so it is switched there. A browser tab does not have it.' },
    'your-data': { does: 'The folder that holds the whole library.', changes: 'Nothing: it opens the folder.', readOnly: 'It opens a folder on their computer, and moving it is done by hand.' },
    'keep-running': { does: 'Whether the app stays in the tray when its window is closed.', changes: 'What closing the window does.', readOnly: 'It is about the computer itself, not the library, so it is switched on the page.' },
    autostart: { does: 'Whether the app starts when they sign in to the computer.', changes: 'What the computer starts.', readOnly: 'It changes what their computer starts, so it is switched on the page.' },
    'window-mode': { does: 'How the app\'s window opens: a plain window, maximised or full screen.', changes: 'The next time the app starts.', readOnly: 'It is about the computer itself, not the library, so it is set on the page.' },
    'activity-log': { act: 'ask', does: 'A local record of what the app did (never the words of a question), kept on this computer for finding faults.', changes: 'Off, nothing new is written. What is already recorded stays until it is cleared.',
        rows: { activity_log_enabled: onOff(k("Keep a local log")) } },
    // Kept by the phone app itself (`only: 'phone'`), so `open_setting` never opens these two.
    'daily-reminder': { does: 'A notification from the phone app on days with topics planned or cards to review.', changes: 'Whether this phone reminds them. Nothing about courses, cards or progress.', readOnly: 'The phone keeps it, not the library, so it is switched on the page, in the phone app.' },
    'reminder-time': { does: 'The time of day the daily reminder comes.', changes: 'When this phone reminds them.', readOnly: 'The phone keeps it, not the library, so it is set on the page, in the phone app.' },
    version: { does: 'Which version of the app this is.', changes: 'Nothing.', readOnly: 'There is nothing to set.' },
    updates: { does: 'Whether the app looks for a new version, and in which channel.', changes: 'Which version they are offered.', readOnly: 'It decides what software is installed on their computer, so only they set it.' },
    'install-count': { does: 'Whether the app shares anonymous statistics with the makers of Terramentor: that it is in use, since when, its version and the system, with no ID. What is shared is listed under it.', changes: 'Whether they are shared. Nothing else in the app.', readOnly: 'It decides what leaves their computer, so only they set it.' },
    'report-problem': { does: 'Opens a problem report, filled in for them to read before it is sent.', changes: 'Nothing in the app.', readOnly: 'It is an action, not a value. A report can be drafted for them with the report block.' },
    'source-code': { does: 'The app\'s source code and licence.', changes: 'Nothing.', readOnly: 'There is nothing to set.' },
    licences: { does: 'The open-source software the app is built from, with each licence.', changes: 'Nothing: it opens the list.', readOnly: 'There is nothing to set.' },
};

/** The guide for an entry's id, or null. */
export function settingGuide(id) {
    return Object.hasOwn(SETTINGS_GUIDE, id) ? SETTINGS_GUIDE[id] : null;
}

/**
 * The entry a `settings` row is changed through, with the row's own line, or null
 * for a row `change_setting` never takes.
 * @param {string} key
 */
export function changeableRow(key) {
    for (const [entry, guide] of Object.entries(SETTINGS_GUIDE)) {
        if ((guide.act === 'apply' || guide.act === 'ask') && guide.rows && Object.hasOwn(guide.rows, key)) {
            return { entry, act: guide.act, row: guide.rows[key] };
        }
    }
    return null;
}
