/**
 * Anki export: the exit door of ankiImport.js. Cards leave in the format the
 * rest of the world reads.
 *
 * WHAT IS EXPORTED: notes, cards, their scheduling state and their media. Not
 * BKT mastery, placement priors, feed history, quizzes or curriculum prose; Anki
 * has nowhere to put them. The curriculum leaves through `.studyvault` / the
 * JSON exporter.
 *
 * WHY SCHEMA 11, NOT 18. Schema 11 (`collection.anki2`, one `col` row of JSON
 * blobs) is read by every Anki version, including old AnkiDroid and AnkiMobile;
 * schema 18 only by 2.1.28+. Nothing here needs an 18-only feature. Zip entries
 * are uncompressed and the `media` index is legacy JSON for the same reason.
 *
 * NO NEW DEPENDENCIES. JSZip and better-sqlite3 are already here; an .apkg is a
 * zip holding a SQLite file, so no zstd writer or protobuf encoder is needed.
 */

import JSZip from 'jszip';
import Database from 'better-sqlite3';
import { createReadStream, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { aiWrittenTag } from './ankiAiTag.js';
import { parseStamp } from './stamp.js';
import { COVER_MODEL_ID, coverModel, coverNotes, coveredCard, creditWords } from './ankiCoverExport.js';
import { CREDIT_CLASS } from './ankiCoverNotes.js';
import { parseCovers } from './pictureCovers.js';
import { lineKey } from './speechMarks.js';

/** Schema version written into `col.ver`. See the header for why 11. */
export const SCHEMA_VERSION = 11;

/** Anki's deck-path separator in schema 11. (Schema 18 uses \x1f — trap 3.) */
export const DECK_SEP = '::';

/** Anki's field separator inside `notes.flds`. */
export const FIELD_SEP = '\x1f';

/** `cards.type` / `cards.queue`: 0 new, 1 learning, 2 review, 3 relearning. */
export const CARD_NEW = 0;
export const CARD_REVIEW = 2;

/**
 * Anki stores ease as an integer per-mille (2500 = 2.5). Our `ease_factor` is
 * the float, and Anki clamps at 1300 — a card that drifted below that in our
 * store would otherwise import as a card Anki itself considers impossible.
 */
export const EASE_SCALE = 1000;
export const MIN_EASE = 1300;
export const DEFAULT_EASE = 2500;

/** Anki refuses intervals beyond this many days (its own `maxIvl` default). */
export const MAX_INTERVAL_DAYS = 36500;

const DAY_MS = 86400000;

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };

/**
 * Our card columns are plain text: an imported deck is untrusted and the shared
 * sanitizer keeps other people's tags out of the DOM. Anki's fields are HTML,
 * so the conversion happens here, minimally: escape markup, turn `**bold**`
 * into `<b>` (the target word in an example sentence), and leave furigana
 * brackets alone (`好[す]き` is already Anki's ruby syntax).
 */
export function textToAnkiHtml(text) {
    let s = String(text ?? '');
    s = s.replace(/[&<>]/g, (c) => HTML_ESCAPES[c]);
    // Emphasis: non-greedy, no nesting, never spans a line break.
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
    s = s.replace(/\r\n|\r|\n/g, '<br>');
    return s;
}

/**
 * The reference direction, used by gates to assert a round trip. Not the
 * importer's `stripAnkiHtml`, which is lossy by design (it drops emphasis).
 */
export function ankiHtmlToText(html) {
    let s = String(html ?? '');
    s = s.replace(/<br\s*\/?>/gi, '\n');
    s = s.replace(/<\/?b>/gi, '**');
    s = s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    return s;
}

/**
 * Anki's note checksum: the first 8 hex digits of the SHA-1 of the sort field,
 * as an integer. It backs duplicate detection, and a wrong value only shows in
 * 'Find Duplicates'.
 */
export function fieldChecksum(text) {
    const stripped = String(text ?? '').replace(/<[^>]+>/g, '');
    return parseInt(createHash('sha1').update(stripped, 'utf8').digest('hex').slice(0, 8), 16);
}

/**
 * A deck name Anki can hold. `::` is structural, so a title containing it would
 * fork into subdecks; the schema-18 separator is a control byte and is
 * stripped. Empty segments are dropped because `A::::B` renders a nameless
 * parent.
 */
export function sanitizeDeckSegment(title) {
    return String(title ?? '')
        .replace(/\x1f/g, ' ')
        .replace(/::+/g, ' - ')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Join ancestry into a deck path, dropping segments that sanitize to nothing and
 * collapsing one that repeats its parent. An imported deck becomes a project and a root
 * node of the same name, which would nest a deck in a deck of the same name. Compared
 * after sanitizing and case-insensitively, since the two names come from different tables.
 */
export function deckPath(segments) {
    const clean = [];
    for (const raw of segments || []) {
        const seg = sanitizeDeckSegment(raw);
        if (!seg) continue;
        if (clean.length && clean[clean.length - 1].toLowerCase() === seg.toLowerCase()) continue;
        clean.push(seg);
    }
    return clean.length ? clean.join(DECK_SEP) : 'Terramentor';
}

/**
 * Media references become Anki's inline syntax: `<img src>` and `[sound:...]`.
 * Sounds come first, since the audio belongs to the words it follows (as
 * `CardMedia` plays clips above pictures). Filenames are the stored name, not
 * the content hash.
 */
export function mediaTags(entries, nameFor = ankiMediaName, shown = []) {
    const list = Array.isArray(entries) ? entries : [];
    const sounds = list.filter((m) => m?.kind === 'audio' && m?.name);
    const images = list.filter((m) => m?.kind !== 'audio' && m?.name);
    return [
        ...sounds.map((m) => `[sound:${nameFor(m)}]`),
        // `&` first: a name like `a&quot-1.png` must not decode into `a"-1.png`.
        ...images.map((m) => `<img${m.hash && shown.some((s) => s?.hash === m.hash) ? ' class="again"' : ''} src="${nameFor(m).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`),
    ].join('');
}

// What a media name may not contain on the way out: a path separator, a
// character Anki itself strips from media names (`\ / : * ? " < > |`), the
// brackets that delimit `[sound:…]`, the shell's quoting characters, and
// control bytes.
const MEDIA_NAME_UNSAFE = /[\\/:*?"<>|[\]`$;\u0000-\u001f\u007f]/g;
// The extension is what Anki picks a player by, so it survives every cut. Up
// to 32 characters (`.jpeg2000`, `.verylongext`); past that a dotted tail is
// part of the name, and `media-<hash8>` plus the extension still fit the limit.
const MEDIA_EXT = /\.[a-z0-9]{1,32}$/i;
// Anki shortens a media name past 120 UTF-8 bytes on import, which leaves the
// field naming a file that is no longer there; a file system's limit is 255.
const MEDIA_NAME_MAX_BYTES = 120;

const utf8Bytes = (s) => Buffer.byteLength(s, 'utf8');

/** `stem + suffix + ext`, the stem cut by code point until the whole fits. */
function fitMediaName(stem, suffix, ext) {
    const chars = Array.from(stem);
    while (chars.length && utf8Bytes(`${chars.join('')}${suffix}${ext}`) > MEDIA_NAME_MAX_BYTES) chars.pop();
    return `${chars.join('').trim() || 'media'}${suffix}${ext}`;
}

/**
 * The file name a stored media entry is exported under.
 *
 * The stored name came from an imported deck, so it is somebody else's text. It
 * goes into `[sound:…]`, `<img src>` (rendered as HTML) and the archive's media
 * map: a `]` would close the sound tag, a separator names a path. A plain name
 * passes unchanged. A cleaned name gets the first characters of its hash, so
 * two names that clean to the same string stay two files. A lone surrogate
 * becomes U+FFFD (the media map is JSON). A name that is only an extension
 * keeps it. A name past `MEDIA_NAME_MAX_BYTES` is shortened between code
 * points.
 */
export function ankiMediaName(entry) {
    const raw = String(entry?.name ?? '');
    const last = (raw.split(/[\\/]/).pop() ?? '').toWellFormed().replace(MEDIA_NAME_UNSAFE, '').replace(/[.\s]+$/, '');
    const ext = MEDIA_EXT.exec(last)?.[0] ?? '';
    const bare = last.slice(0, last.length - ext.length).replace(/^[.\s]+|[.\s]+$/g, '');
    if (bare && `${bare}${ext}` === raw && utf8Bytes(raw) <= MEDIA_NAME_MAX_BYTES) return raw;
    const tag = /^[a-f0-9]{8,}$/i.test(String(entry?.hash ?? '')) ? `-${String(entry.hash).slice(0, 8)}` : '';
    return fitMediaName(bare, tag, ext);
}

/**
 * One export's media names, each file under exactly one name.
 *
 * `ankiMediaName` looks at one entry, so two different blobs can still land on
 * one name: two decks' `cat.jpg`, or a cleaned `a?.png` → `a-12345678.png`
 * beside a deck that really named a file `a-12345678.png`. The archive keeps one
 * of them and the other card shows the wrong picture. This hands out names in
 * order, compares them case-blind (Windows and macOS file systems are), and
 * numbers a later claimant. The fields and the archive must use the SAME namer.
 */
export function exportMediaNamer() {
    const named = new Map();   // entry key → name
    const taken = new Set();   // lower-cased names handed out
    return (entry) => {
        const key = `${entry?.hash ?? ''}\u0000${entry?.name ?? ''}`;
        if (named.has(key)) return named.get(key);
        const base = ankiMediaName(entry);
        const ext = MEDIA_EXT.exec(base)?.[0] ?? '';
        let name = base;
        for (let n = 2; taken.has(name.toLowerCase()); n += 1) {
            name = fitMediaName(base.slice(0, base.length - ext.length), `-${n}`, ext);
        }
        taken.add(name.toLowerCase());
        named.set(key, name);
        return name;
    };
}

/** The card's media JSON column, parsed defensively (it is user/import data). */
export function parseCardMedia(raw) {
    if (!raw) return { front: [], back: [] };
    try {
        const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return {
            front: Array.isArray(v?.front) ? v.front : [],
            back: Array.isArray(v?.back) ? v.back : [],
        };
    } catch {
        return { front: [], back: [] };
    }
}

/**
 * Our three text columns become Anki's three fields.
 *
 * THE THIRD FIELD IS CALLED "Notes", NOT "Extra". Deck tools read field names to
 * decide what a field holds (`fieldRole` in ankiFields.js). "Extra" matches no
 * role, so it would be carried as an unlabelled string and dropped on re-import.
 */
export const FIELD_NAMES = ['Front', 'Back', 'Notes'];

export function noteFieldsForCard(card, { mediaName = ankiMediaName } = {}) {
    const media = parseCardMedia(card?.media);
    // A sound of a supporting line goes on that line: an import reads where it
    // stood, so in Back it would come home beside the answer.
    const lines = String(card?.extra ?? '').split(/\r\n|\r|\n/);
    const inNotes = new Set();
    const onLine = lines.map((line) => media.back.filter((m) => {
        const at = m?.kind === 'audio' && !inNotes.has(m) ? lineKey(m.at) : '';
        if (!at || at !== lineKey(line) || at === lineKey(card?.back)) return false;
        inNotes.add(m);
        return true;
    }));
    // Beside the answer: on the question an author's name could give it away.
    const credits = [...new Set([...media.front, ...media.back].map((m) => creditWords(m, textToAnkiHtml)).filter(Boolean))];
    return {
        Front: textToAnkiHtml(card?.front) + mediaTags(media.front, mediaName),
        Back: textToAnkiHtml(card?.back) + mediaTags(media.back.filter((m) => !inNotes.has(m)), mediaName, media.front)
            + credits.map((c) => `<div class="${CREDIT_CLASS}">${c}</div>`).join(''),
        Notes: lines.map((line, i) => textToAnkiHtml(line) + mediaTags(onLine[i], mediaName)).join('<br>'),
    };
}

// One formatter per zone: building one costs far more than using it.
const dateFormats = new Map();
function dateFormat(timeZone) {
    if (!dateFormats.has(timeZone)) {
        dateFormats.set(timeZone, new Intl.DateTimeFormat('en-US', {
            timeZone, calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: 'numeric', day: 'numeric',
        }));
    }
    return dateFormats.get(timeZone);
}

/**
 * The calendar date of an instant, as a whole day count (any clock change
 * ignored): in the learner's zone when it is named, else in this machine's.
 */
function localDayNumber(ms, timeZone) {
    if (timeZone) {
        const p = Object.fromEntries(dateFormat(timeZone).formatToParts(ms).map(x => [x.type, Number(x.value)]));
        return Date.UTC(p.year, p.month - 1, p.day) / DAY_MS;
    }
    const d = new Date(ms);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;
}

/**
 * Scheduling state, ours to Anki's. A mature card sent as new loses its
 * intervals; a new card sent as mature is never seen.
 *
 * We hold FSRS state and the SM-2 columns Anki speaks. Anki's own scheduler runs
 * the cards afterwards, so the SM-2 pair is sent: `ivl` is the interval earned,
 * `factor` its ease. FSRS parameters are not translated: Anki fits its own and
 * cannot interpret a foreign stability.
 *
 * `due` for a review card is in days since the collection was created, not a
 * timestamp.
 */
export function schedulingForCard(card, { crtSec, nowMs = Date.now(), newPos = 1, timeZone } = {}) {
    const reviewed = card?.last_reviewed && card?.next_review;
    const ivlRaw = Number(card?.last_interval);
    const ivl = Number.isFinite(ivlRaw) && ivlRaw > 0 ? Math.min(Math.round(ivlRaw), MAX_INTERVAL_DAYS) : 0;

    if (!reviewed || !ivl) {
        // Never studied here, so it is new there. `due` is the position in the
        // new-card queue — the same author-ordering the importer reads back.
        return {
            type: CARD_NEW, queue: CARD_NEW, due: newPos, ivl: 0,
            factor: 0, reps: Math.max(0, Number(card?.review_count) || 0),
            lapses: Math.max(0, Number(card?.lapses) || 0), left: 0,
        };
    }

    const dueMs = parseStamp(card.next_review);
    // Whole days from the collection's creation day, counted as calendar dates:
    // rounding hours moves an afternoon due to the next day, and a clock change
    // shifts a plain floor by one.
    const dueDay = localDayNumber(Number.isFinite(dueMs) ? dueMs : nowMs, timeZone) - localDayNumber(crtSec * 1000, timeZone);

    const easeRaw = Number(card?.ease_factor);
    const factor = Number.isFinite(easeRaw) && easeRaw > 0
        ? Math.max(MIN_EASE, Math.round(easeRaw * EASE_SCALE))
        : DEFAULT_EASE;

    return {
        type: CARD_REVIEW, queue: CARD_REVIEW,
        // A card that was due before the collection existed is due now, not
        // negative — Anki treats a negative `due` on a review card as garbage.
        due: Math.max(0, dueDay),
        ivl, factor,
        reps: Math.max(1, Number(card?.review_count) || 1),
        lapses: Math.max(0, Number(card?.lapses) || 0),
        left: 0,
    };
}

const CARD_CSS = `.card {
  font-family: -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 22px;
  text-align: center;
  color: #1e293b;
  background-color: #ffffff;
}
/* The question stands above the answer, with this picture in it. Kept for an import, which reads each side. */
img.again { display: none; }
.${CREDIT_CLASS} { font-size: 12px; opacity: .7; }
.extra { font-size: 16px; color: #475569; margin-top: 0.75em; }
.nightMode .card { color: #e2e8f0; background-color: #0f172a; }
.nightMode .extra { color: #94a3b8; }`;

/**
 * One note type with three fields, not one per source deck: a re-import gets its
 * cards back under a predictable name.
 *
 * `req` tells Anki which fields must be non-empty for the card to generate.
 * `[[0, 'any', [0]]]` means card 1 exists when Front has content. Get it wrong
 * and Anki generates zero cards from good notes.
 */
export function buildModel(id, name = 'Terramentor') {
    return {
        id, name, type: 0, mod: Math.floor(id / 1000), usn: -1, sortf: 0, did: 1,
        tmpls: [{
            name: 'Card 1', ord: 0,
            qfmt: '{{Front}}',
            afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}\n\n{{#Notes}}<div class="extra">{{Notes}}</div>{{/Notes}}',
            did: null, bqfmt: '', bafmt: '',
        }],
        flds: FIELD_NAMES.map((n, ord) => ({
            name: n, ord, sticky: false, rtl: false, font: 'Arial', size: 20, media: [],
        })),
        css: CARD_CSS,
        latexPre: '\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n',
        latexPost: '\\end{document}',
        req: [[0, 'any', [0]]],
        vers: [], tags: [],
    };
}

export function buildDeck(id, name) {
    return {
        id, name, mod: Math.floor(Date.now() / 1000), usn: -1,
        lrnToday: [0, 0], revToday: [0, 0], newToday: [0, 0], timeToday: [0, 0],
        collapsed: false, browserCollapsed: true, desc: '', dyn: 0,
        conf: 1, extendNew: 10, extendRev: 50,
    };
}

export function buildDeckConfig() {
    return {
        1: {
            id: 1, name: 'Default', mod: 0, usn: 0, maxTaken: 60, autoplay: true,
            timer: 0, replayq: true, dyn: false,
            new: { bury: false, delays: [1.0, 10.0], initialFactor: DEFAULT_EASE, ints: [1, 4, 0], order: 1, perDay: 20 },
            rev: { bury: false, ease4: 1.3, ivlFct: 1.0, maxIvl: MAX_INTERVAL_DAYS, perDay: 200, hardFactor: 1.2 },
            lapse: { delays: [10.0], leechAction: 1, leechFails: 8, minInt: 1, mult: 0.0 },
        },
    };
}

export function buildColConf(modelId) {
    return {
        nextPos: 1, estTimes: true, activeDecks: [1], sortType: 'noteFld',
        timeLim: 0, sortBackwards: false, addToCur: true, curDeck: 1,
        newBury: true, newSpread: 0, dueCounter: 0,
        curModel: String(modelId), collapseTime: 1200, schedVer: 2,
    };
}

const SCHEMA_SQL = `
CREATE TABLE col (
  id integer PRIMARY KEY, crt integer NOT NULL, mod integer NOT NULL,
  scm integer NOT NULL, ver integer NOT NULL, dty integer NOT NULL,
  usn integer NOT NULL, ls integer NOT NULL, conf text NOT NULL,
  models text NOT NULL, decks text NOT NULL, dconf text NOT NULL, tags text NOT NULL
);
CREATE TABLE notes (
  id integer PRIMARY KEY, guid text NOT NULL, mid integer NOT NULL,
  mod integer NOT NULL, usn integer NOT NULL, tags text NOT NULL,
  flds text NOT NULL, sfld integer NOT NULL, csum integer NOT NULL,
  flags integer NOT NULL, data text NOT NULL
);
CREATE TABLE cards (
  id integer PRIMARY KEY, nid integer NOT NULL, did integer NOT NULL,
  ord integer NOT NULL, mod integer NOT NULL, usn integer NOT NULL,
  type integer NOT NULL, queue integer NOT NULL, due integer NOT NULL,
  ivl integer NOT NULL, factor integer NOT NULL, reps integer NOT NULL,
  lapses integer NOT NULL, left integer NOT NULL, odue integer NOT NULL,
  odid integer NOT NULL, flags integer NOT NULL, data text NOT NULL
);
CREATE TABLE revlog (
  id integer PRIMARY KEY, cid integer NOT NULL, usn integer NOT NULL,
  ease integer NOT NULL, ivl integer NOT NULL, lastIvl integer NOT NULL,
  factor integer NOT NULL, time integer NOT NULL, type integer NOT NULL
);
CREATE TABLE graves (usn integer NOT NULL, oid integer NOT NULL, type integer NOT NULL);
CREATE INDEX ix_notes_usn ON notes (usn);
CREATE INDEX ix_cards_usn ON cards (usn);
CREATE INDEX ix_revlog_usn ON revlog (usn);
CREATE INDEX ix_cards_nid ON cards (nid);
CREATE INDEX ix_cards_sched ON cards (did, queue, due);
CREATE INDEX ix_revlog_cid ON revlog (cid);
CREATE INDEX ix_notes_csum ON notes (csum);
`;

/**
 * Build the collection SQLite file in a temp directory and return its bytes. It
 * goes to disk because better-sqlite3 cannot serialize to a buffer.
 */
export function buildCollectionBuffer({ decks, notes, crtSec, modelId }) {
    const dir = mkdtempSync(join(tmpdir(), 'mnem-apkg-'));
    const file = join(dir, 'collection.anki2');
    try {
        const out = new Database(file);
        out.pragma('journal_mode = delete'); // no -wal beside the file we are about to read
        out.exec(SCHEMA_SQL);

        const nowSec = Math.floor(Date.now() / 1000);
        const deckJson = {};
        for (const d of decks) deckJson[String(d.id)] = buildDeck(d.id, d.name);
        // Anki requires deck 1 ("Default") to exist even when nothing is in it.
        if (!deckJson['1']) deckJson['1'] = buildDeck(1, 'Default');

        const models = {};
        models[String(modelId)] = buildModel(modelId);
        if (notes.some(n => n.covered)) models[String(COVER_MODEL_ID)] = coverModel(models[String(modelId)]);

        out.prepare(`INSERT INTO col (id, crt, mod, scm, ver, dty, usn, ls, conf, models, decks, dconf, tags)
                     VALUES (1, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, '{}')`)
            .run(crtSec, nowSec * 1000, nowSec * 1000, SCHEMA_VERSION,
                JSON.stringify(buildColConf(modelId)), JSON.stringify(models),
                JSON.stringify(deckJson), JSON.stringify(buildDeckConfig()));

        const insNote = out.prepare(`INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data)
                                     VALUES (?, ?, ?, ?, -1, ?, ?, ?, ?, 0, '')`);
        const insCard = out.prepare(`INSERT INTO cards (id, nid, did, ord, mod, usn, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data)
                                     VALUES (?, ?, ?, ?, ?, -1, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, '')`);

        const write = out.transaction((rows) => {
            for (const n of rows) {
                // A covered picture's note (ankiCoverExport.js) has a card per cover.
                const fields = n.covered ? n.fields : FIELD_NAMES.map((k) => n.fields[k]);
                insNote.run(n.id, n.guid, n.covered ? COVER_MODEL_ID : modelId, nowSec, n.tags || '', fields.join(FIELD_SEP),
                    fields[0], fieldChecksum(fields[0]));
                for (const c of n.covered ? n.cards : [{ id: n.cardId, did: n.did, ord: 0, sched: n.sched }]) {
                    const s = c.sched;
                    insCard.run(c.id, n.id, c.did, c.ord, nowSec, s.type, s.queue, s.due,
                        s.ivl, s.factor, s.reps, s.lapses, s.left);
                }
            }
        });
        write(notes);
        out.close();
        return readFileSync(file);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

/**
 * Assemble the .apkg zip.
 *
 * `media` maps the numeric entry name Anki looks for to the real filename, and
 * the bytes go in under the NUMBER. Reversed, the archive imports cleanly and
 * shows a broken image on every card.
 */
export function buildApkgZip({ collection, mediaFiles = [] }) {
    const zip = new JSZip();
    zip.file('collection.anki2', collection);
    const index = {};
    mediaFiles.forEach((m, i) => {
        index[String(i)] = m.name;
        // `path` means read lazily; `data` is bytes already held. Media is often
        // far bigger than the collection, so holding it all as Buffers is the
        // memory problem.
        zip.file(String(i), m.path ? createReadStream(m.path) : m.data);
    });
    zip.file('media', JSON.stringify(index));
    return zip;
}

/**
 * Turn a list of our cards into the note/card rows an .apkg holds.
 *
 * Ids are milliseconds-since-epoch and must be unique: Anki uses the note id as
 * its creation time and the card id as a primary key, so a collision drops a
 * card silently. A counter guarantees that without relying on the clock ticking.
 *
 * `guid` is a fresh uuid per note. Anki dedupes on guid across imports, and our
 * ids are per-database integers with no global meaning, so deriving a guid from
 * one would invite a collision that overwrites an unrelated note. A covered
 * picture has a uuid of its own (`cover_set`), and its note is named by it.
 */
export function buildNoteRows(cards, { deckIdFor, crtSec, timeZone, baseId = Date.now(), mediaName, gone }) {
    const rows = [];
    let nextId = baseId;
    let newPos = 1;
    const covered = coverNotes(cards, { html: textToAnkiHtml, nameFor: mediaName ?? ankiMediaName, gone });
    // Anki's own spelling: space-separated, a space either side.
    const tagsOf = (list) => {
        const tags = [...new Set(list.map((c) => aiWrittenTag(c.generated_by)).filter(Boolean))];
        return tags.length ? ` ${tags.join(' ')} ` : '';
    };
    for (const card of cards) {
        const picture = covered.get(card);
        if (picture) {
            const id = nextId;
            rows.push({
                id, guid: picture.guid, covered: true, fields: picture.fields,
                tags: tagsOf(picture.cards.map((c) => c.card)),
                cards: picture.cards.map(({ card: own, n }, i) => {
                    const sched = schedulingForCard(own, { crtSec, newPos, timeZone });
                    if (sched.type === CARD_NEW) newPos += 1;
                    return { id: id + 1 + i, did: deckIdFor(own), ord: n - 1, sched };
                }),
            });
            nextId += 1 + picture.cards.length;
            continue;
        }
        // Another card of a picture above, or one whose picture is gone.
        if (card.cover_set && card.covers) continue;
        const fields = noteFieldsForCard(card, { mediaName });
        if (!fields.Front.trim()) continue; // `req` would generate no card anyway
        const sched = schedulingForCard(card, { crtSec, newPos, timeZone });
        if (sched.type === CARD_NEW) newPos += 1;
        const id = nextId;
        rows.push({
            id,
            cardId: id + 1,
            guid: randomUUID(),
            did: deckIdFor(card),
            tags: tagsOf([card]),
            fields,
            sched,
        });
        nextId += 2;
    }
    return rows;
}

/**
 * Anki's collection-creation timestamp: local midnight (its own rollover is
 * 4am, but midnight is what every `due` here is measured against and the two
 * only differ for a card due on the day of export).
 */
export function collectionCreationSec(now = new Date()) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.floor(d.getTime() / 1000);
}

/**
 * Build the deck path for every node in a project, once. A node's ancestry is
 * its deck path, so structure survives the trip. Notes (`is_note = 1`) are
 * skipped as segments: they are material attached to a topic, not a level of it
 * (the same definition as `LEAF_NODE` and `structuralChildren`).
 */
export function buildDeckPaths(rows, projectName) {
    const byId = new Map(rows.map((r) => [r.id, r]));
    const cache = new Map();
    const pathFor = (id) => {
        if (cache.has(id)) return cache.get(id);
        const node = byId.get(id);
        if (!node) return [projectName];
        const parent = node.parent_id != null ? pathFor(node.parent_id) : [projectName];
        // A note contributes no level of its own.
        const segs = node.is_note ? parent : [...parent, node.title];
        cache.set(id, segs);
        return segs;
    };
    const out = new Map();
    for (const r of rows) out.set(r.id, deckPath(pathFor(r.id)));
    return out;
}

/**
 * Build one project's .apkg as a JSZip ready to be generated.
 *
 * Media bytes come from the content-addressed store under their stored filename, so a clip used by
 * two cards ships once. A blob gone missing is reported, not silently omitted.
 *
 * `progress` off: every card leaves as a new one, for somebody else's Anki.
 *
 * Returns the ZIP rather than bytes: a large deck's archive can exceed the spare heap as one
 * Buffer. The endpoint streams it; `exportProjectApkg` buffers it for the gate suite.
 */
export async function buildProjectApkg(deps, projectId, { progress = true } = {}) {
    const { db, mediaStorage, day } = deps;
    const project = db.prepare('SELECT id, name FROM live_projects projects WHERE id = ?').get(projectId);
    if (!project) throw new Error(`No such project: ${projectId}`);

    const nodes = db.prepare('SELECT id, parent_id, title, is_note FROM live_nodes nodes WHERE project_id = ?').all(projectId);
    const paths = buildDeckPaths(nodes, project.name);

    const cards = db.prepare(`
        SELECT f.*, f.node_id AS node_id, n.uuid AS node_uuid
        FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
        WHERE n.project_id = ? AND f.photo_uuid IS NULL
        ORDER BY f.node_id, f.id
    `).all(projectId).map(card => (progress ? card : { ...card, last_reviewed: null, next_review: null, review_count: 0, lapses: 0 }));
    // Not the cards made from a course's photos (server/photoCards.js): their
    // front is the photo alone, and a deck named after the topic answers them.

    // Deck ids: Anki wants an integer per deck, and every ANCESTOR of a deck
    // path must exist as its own deck or the tree renders with gaps.
    const deckIds = new Map();
    let nextDeckId = Date.now();
    const ensureDeck = (name) => {
        if (deckIds.has(name)) return deckIds.get(name);
        const parts = name.split(DECK_SEP);
        for (let i = 1; i < parts.length; i += 1) ensureDeck(parts.slice(0, i).join(DECK_SEP));
        const id = nextDeckId;
        nextDeckId += 1;
        deckIds.set(name, id);
        return id;
    };
    for (const card of cards) ensureDeck(paths.get(card.node_id) || project.name);

    // The learner's own day when the caller knows it (`studyDay()`): the server
    // may run in another zone, and a card due this evening would leave a day late.
    const crtSec = day ? Math.floor(day.startMs / 1000) : collectionCreationSec();
    const mediaName = exportMediaNamer();
    const gone = new Map();
    // Withdrawn: the app took the card back (a course update, a reported card), or the topic it was in, whoever had deleted the card.
    for (const row of db.prepare(`
        WITH RECURSIVE taken(id) AS (
            SELECT id FROM nodes /* with deleted */ WHERE project_id = ? AND deleted_by = 'app'
            UNION SELECT c.id FROM nodes c /* with deleted */ JOIN taken ON c.parent_id = taken.id WHERE c.deleted_at IS NOT NULL)
        SELECT f.cover_set, f.covers, f.media, n.uuid AS node_uuid,
               f.deleted_by IS 'app' OR f.node_id IN (SELECT id FROM taken) AS withdrawn
        FROM flashcards f /* with deleted */ JOIN nodes n /* with deleted */ ON n.id = f.node_id
        WHERE n.project_id = ? AND f.cover_set IS NOT NULL AND f.id NOT IN (SELECT id FROM live_flashcards)
    `).all(projectId, projectId)) {
        const n = parseCovers(row.covers)?.ask;
        if (n) gone.set(row.cover_set, [...gone.get(row.cover_set) ?? [], { n, hash: coveredCard(row)?.picture.hash, node: row.node_uuid, withdrawn: !!row.withdrawn }]);
    }
    const rows = buildNoteRows(cards, {
        gone,
        crtSec,
        timeZone: day?.timeZone,
        deckIdFor: (c) => deckIds.get(paths.get(c.node_id) || project.name) || 1,
        mediaName,
    });

    // Media, deduped by the name it is exported under (the one the fields name).
    const seen = new Map();
    const missing = [];
    const reportMissing = (name) => { if (!missing.includes(name)) missing.push(name); };
    for (const card of cards) {
        const m = parseCardMedia(card.media);
        const picture = coveredCard(card)?.picture;
        for (const entry of picture ? [picture] : [...m.front, ...m.back]) {
            if (!entry?.name) continue;
            // A named entry with no blob still put a tag in its field.
            if (!entry.hash) { reportMissing(entry.name); continue; }
            const name = mediaName(entry);
            if (seen.has(name)) continue;
            // Record the path, not the bytes. `pathFor` throws on a blob the
            // registry knows but the disk no longer holds, which `missingMedia`
            // reports, so the existence check stays here.
            try {
                seen.set(name, { name, path: mediaStorage.pathFor(entry.hash) });
            } catch {
                reportMissing(entry.name);
            }
        }
    }

    const written = rows.reduce((n, r) => n + (r.covered ? r.cards.length : 1), 0);
    const collection = buildCollectionBuffer({
        decks: [...deckIds.entries()].map(([name, id]) => ({ id, name })),
        notes: rows,
        crtSec,
        modelId: Date.now(),
    });
    const zip = buildApkgZip({ collection, mediaFiles: [...seen.values()] });

    return {
        zip,
        stats: {
            project: project.name,
            notes: rows.length,
            // A covered picture is one note with a card per cover.
            cards: written,
            skipped: cards.length - written,
            // The ones that hold cards: a course around two topics is no third deck to look for.
            decks: new Set(cards.map(c => paths.get(c.node_id) || project.name)).size,
            mediaFiles: seen.size,
            missingMedia: missing,
        },
    };
}

/**
 * The buffered form. Kept for callers that genuinely want the bytes in hand —
 * the gate suite, which round-trips a fixture back through `parseApkg`.
 */
export async function exportProjectApkg(deps, projectId, options) {
    const { zip, stats } = await buildProjectApkg(deps, projectId, options);
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    return { buffer, stats };
}
