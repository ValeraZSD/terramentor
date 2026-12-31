// server/ankiNotes.js — an Anki collection's notes become flashcards.
//
// This runs regexes over text somebody else wrote, so it runs in the reader's
// own process (`ankiCollectionProcess.js`), under its memory ceiling and time
// limit, never on the server's thread. `ankiImport.js` re-exports the helpers,
// and staging carries each card's links so the commit never parses deck text
// again.
//
// This module must never import `database.js` (the child would open the
// learner's library).

import { mapNoteFields } from './ankiFields.js';
import { templateSides } from './ankiTemplates.js';
import { sanitizeUrl } from './urlSafety.js';
import { splitAiWrittenTag } from './ankiAiTag.js';
import { readCoverNote, takeCredit } from './ankiCoverNotes.js';

/** Anki's field separator; schema 18 also joins deck levels with it. */
export const FIELD_SEP = '\x1f';

/** Why a note did not become a flashcard. Counted, never swallowed. */
export const SKIP_REASONS = {
    EMPTY: 'empty after formatting was removed',
    MEDIA_ONLY: 'only an image or audio clip, no text',
    NO_BACK: 'no answer side',
    UNSUPPORTED: 'unsupported note type',
    // Cards that ask for a covered part of a picture (ankiCoverImport.js).
    COVER_NONE: 'no cover left on the picture for this card to ask about',
    COVER_PICTURE: 'picture under the covers missing, or of a kind the app cannot show',
    COVER_FILE: 'covers file missing or unreadable',
    COVER_TWICE: 'a second card for the same cover',
    COVER_MANY: 'more covers on one picture than the app can hold',
    COVER_DECK: 'more covers in one deck than the app can hold',
    COVER_UNSEEN: 'picture left out, and the card asks about it',
};
/** Those of a covered part: a note about a picture has one card for each. */
export const COVER_REASONS = Object.keys(SKIP_REASONS).filter(k => k.startsWith('COVER_')).map(k => SKIP_REASONS[k]);

const ENTITIES = {
    '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"',
    '&#39;': "'", '&apos;': "'", '&mdash;': '—', '&ndash;': '–', '&hellip;': '…',
};

// Numeric character references in both bases (template fields carry `&#x27;`).
// `fromCodePoint`, because `fromCharCode` truncates astral characters.
function decodeNumericEntity(_, digits) {
    const code = digits[0].toLowerCase() === 'x'
        ? parseInt(digits.slice(1), 16)
        : Number(digits);
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return _;
    try { return String.fromCodePoint(code); } catch { return _; }
}

// One pass over the text: decoding entity by entity would turn a literal
// `&amp;lt;` into `&lt;` and then `<`.
const ENTITY_RE = /&(?:#(x[0-9a-f]+|\d+)|[a-z]+);/gi;
function decodeEntity(whole, digits) {
    return digits ? decodeNumericEntity(whole, digits) : (ENTITIES[whole] ?? whole);
}

function decodeEntities(str) {
    return String(str).replace(ENTITY_RE, decodeEntity);
}

/** Text that is already decoded, safe to pass through `decodeEntities` once more unchanged. */
const keepEntities = (str) => str.replace(/&/g, '&amp;');

const IMG_RE = /<img\b[^>]*>/gi;
const A_RE = /<a\b[^>]*>([\s\S]*?)<\/\s*a\s*>/gi;

/**
 * The label of a link, in the `[label](url)` convention: brackets and newlines
 * removed (they are its delimiters), empty → "Link".
 */
function linkLabel(inner) {
    const text = decodeEntities(String(inner ?? '').replace(/<[^>]+>/g, ' '))
        .replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim();
    return text || 'Link';
}

/**
 * The target, or null when it cannot safely become one. `sanitizeUrl` (as in the
 * course importer), because this lands in an `href`; `)` is percent-encoded so it
 * cannot end the convention's `(…)`.
 */
function linkTarget(href) {
    const checked = sanitizeUrl(href);
    if (!checked.ok || !checked.url) return null;
    return checked.url.replace(/\s/g, '%20').replace(/\)/g, '%29');
}

export function cardLinks(text) {
    return [...String(text ?? '').matchAll(/\[([^\]\n]*)\]\((https?:\/\/[^)\s]+)\)/g)]
        .map(m => ({ label: m[1].trim(), url: m[2] }));
}

/**
 * The links the card TEMPLATE writes, with the note's own fields filled in
 * (`parseTemplate` ignores references inside tags). Each field is URL-encoded from
 * its plain text, a link with an empty field is skipped, and `linkTarget` guards
 * the result.
 */
export function templateLinkLines(afmt, fieldNames, textOf) {
    const out = [];
    const raw = String(afmt ?? '').replace(/<!--[\s\S]*?-->/g, ' ');
    for (const m of raw.matchAll(A_RE)) {
        const href = attr(m[0], 'href');
        if (!href || /\{\{\s*FrontSide\s*\}\}/i.test(href)) continue;
        let missing = false;
        const filled = href.replace(/\{\{([^{}]*)\}\}/g, (_, body) => {
            const name = body.split(':').pop().trim();
            const i = fieldNames.findIndex(f => String(f).trim().toLowerCase() === name.toLowerCase());
            const text = i >= 0 ? String(textOf(i) ?? '') : '';
            const plain = text.replace(/\*\*/g, '').replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
            if (!plain) { missing = true; return ''; }
            return encodeURIComponent(plain);
        });
        if (missing) continue;
        const url = linkTarget(filled.replace(/ /g, '%20'));
        if (!url) continue;
        const label = linkLabel(m[1].replace(/\{\{[^{}]*\}\}/g, ' '));
        out.push(`[${label}](${url})`);
    }
    return out;
}

const CARD_TEXT = ['front', 'back', 'extra', 'extraFront'];

/** One card's links, deduplicated by URL, first label wins. */
export function linksOfCard(card) {
    const byUrl = new Map();
    for (const field of CARD_TEXT) {
        for (const link of cardLinks(card?.[field])) {
            if (!byUrl.has(link.url)) byUrl.set(link.url, link);
        }
    }
    return [...byUrl.values()];
}

/**
 * Which kind of resource a link is. The label comes first, since the host
 * cannot tell a video from an article. Unrecognised is an article.
 */
const VIDEO_HOST = /(^|\.)(youtube\.com|youtu\.be|vimeo\.com|bilibili\.com|dailymotion\.com)$/i;
export function linkResourceType({ label, url }) {
    if (/\b(video|watch|lecture|playlist)\b/i.test(label)) return 'video';
    try { if (VIDEO_HOST.test(new URL(url).hostname)) return 'video'; } catch { /* label decides */ }
    if (/\b(exercise|practice|quiz|problem)s?\b/i.test(label)) return 'practice';
    return 'article';
}

// Bounds on links turned into resources.
export const MAX_LINKS_PER_NODE = 60;
export const MAX_LINKS_TOTAL = 5000;

function attr(tag, name) {
    const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
    return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '') : '';
}

/**
 * Turn one Anki HTML field into plain card text and collect the media it references.
 * References are the filenames Anki wrote, resolved later against the media index
 * (ankiMedia.js); an unresolved name is counted, never guessed. The author's `alt` is
 * kept.
 */
export function stripAnkiHtml(html) {
    if (typeof html !== 'string') return { text: '', images: [], sounds: [] };
    // A style or script element's body is code, not card text: removing only the
    // tags would leave its CSS or JavaScript source on the card.
    let s = html.replace(/<\s*(style|script)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ');

    const images = (s.match(IMG_RE) || []).map(tag => ({
        kind: 'image', file: attr(tag, 'src'), alt: attr(tag, 'alt') || '',
    })).filter(r => r.file);
    const sounds = [...s.matchAll(/\[sound:([^\]]*)\]/gi)]
        .map(m => ({ kind: 'audio', file: decodeEntities(m[1]).trim(), alt: '' }))
        .filter(r => r.file);

    // **A clip belongs to the line it was written on** (`Adiós[sound:a.mp3]<br>…`).
    // Each `[sound:…]` becomes a sentinel that survives stripping; the final plain
    // line it lands on is recorded as `at`, so the renderer can put the clip beside
    // it. A clip alone on its line has no anchor (but see the one-line rule below).
    let soundIndex = 0;
    s = s.replace(/\[sound:([^\]]*)\]/gi, (_, f) => (decodeEntities(f).trim() ? `\u0002${soundIndex++}\u0002` : ' '));
    s = s.replace(IMG_RE, ' ');
    // A link is content. Kept as `[text](url)`, rendered by `src/utils/cardText.ts`;
    // `stripCardMarkup` reduces it to the label.
    s = s.replace(A_RE, (whole, inner) => {
        const url = linkTarget(attr(whole, 'href'));
        // An unusable target keeps the words: a label is still information.
        if (!url) return inner;
        // Label and target are already decoded and the whole-field decode below
        // would decode them again, so `&` goes back in as `&amp;`.
        return `[${keepEntities(linkLabel(inner))}](${keepEntities(url)})`;
    });
    // The bolded target word in an example sentence, kept as `**…**` for
    // `src/utils/cardText.ts` (not markdown: see that file).
    s = s.replace(/<\s*(b|strong)\b[^>]*>([\s\S]*?)<\s*\/\s*\1\s*>/gi,
        (_, _tag, inner) => (inner.trim() ? `**${inner.trim()}**` : ' '));
    // Anki wraps cloze answers in these when rendering; they are not content.
    s = s.replace(/<\/?(?:anki-mathjax|span|div|font)\b[^>]*>/gi, m => (/^<\/?div/i.test(m) ? '\n' : ''));
    s = s.replace(/<\s*br\s*\/?\s*>/gi, '\n');
    s = s.replace(/<\/\s*(?:p|li|tr|h[1-6])\s*>/gi, '\n');
    // Table cells on one row are separate words, not one run-together one.
    s = s.replace(/<\/\s*(?:td|th)\s*>\s*(?=<\s*(?:td|th)\b)/gi, ' ');
    s = s.replace(/<[^>]+>/g, '');

    s = decodeEntities(s);

    s = s.replace(/[ \t ]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    // Emphasis over the whole field (many decks bold the entire answer) marks nothing.
    const whole = /^\*\*([\s\S]+)\*\*$/.exec(s);
    if (whole && !whole[1].includes('**')) s = whole[1].trim();

    if (sounds.length) {
        const lines = [];
        for (const line of s.split('\n')) {
            const marks = [...line.matchAll(/\u0002(\d+)\u0002/g)];
            const clean = line.replace(/\u0002\d+\u0002/g, '').replace(/[ \t]+/g, ' ').trim();
            for (const m of marks) {
                const ref = sounds[Number(m[1])];
                if (ref && clean) ref.at = clean;
            }
            if (!clean && marks.length) continue;
            lines.push(clean);
        }
        // In a ONE-line field (`Adiós<br>[sound:…]`) an unanchored clip belongs
        // to that line; with several lines a guess could pick the wrong one.
        const textLines = lines.filter(Boolean);
        if (textLines.length === 1) {
            for (const ref of sounds) if (!ref.at) ref.at = textLines[0];
        }
        s = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    }
    return { text: s, images, sounds };
}

const CLOZE_RE = /\{\{c(\d+)::(.*?)(?:::(.*?))?\}\}/gs;

export function clozeOrdinals(text) {
    const found = new Set();
    for (const m of String(text ?? '').matchAll(CLOZE_RE)) found.add(Number(m[1]));
    return [...found].sort((a, b) => a - b);
}

/**
 * One cloze deletion becomes one flashcard: the target is blanked on the front and
 * revealed on the back; every OTHER deletion shows its answer on both, as in Anki.
 */
export function expandCloze(text, ordinal) {
    const render = (reveal) => String(text ?? '').replace(CLOZE_RE, (_, n, answer, hint) => {
        if (Number(n) !== ordinal) return answer;
        if (reveal) return answer;
        return hint ? `[${hint}]` : '[...]';
    });
    const answers = [];
    for (const m of String(text ?? '').matchAll(CLOZE_RE)) {
        if (Number(m[1]) === ordinal) answers.push(m[2]);
    }
    return { front: render(false), back: answers.join(', ') || render(true) };
}

/**
 * Pick question and answer fields for a non-cloze note when no template resolves: by
 * field NAMES (ankiFields.js), else by position. The UI offers a swap, since a
 * reversed pair is the only error this makes.
 */
function pickFrontBack(values, names = []) {
    const mapped = mapNoteFields(values, names);
    if (mapped) {
        return {
            front: { v: values[mapped.front], i: mapped.front },
            back: { v: values[mapped.back], i: mapped.back },
            extras: mapped.extras,
        };
    }

    // Media counts as content, so a picture-only question field is a question.
    const nonEmpty = values.map((v, i) => ({ v, i })).filter(x => hasContent(x.v));
    if (nonEmpty.length === 0) return null;
    if (nonEmpty.length === 1) return { front: nonEmpty[0], back: null, extras: [] };
    return { front: nonEmpty[0], back: nonEmpty[1], extras: [] };
}

const refsOf = (v) => [...(v?.images ?? []), ...(v?.sounds ?? [])];
const hasContent = (v) => !!(v?.text || refsOf(v).length);

/** A `due` that is the second a learning step ends, not a day number (Anki's own test). */
export const isStepEnd = (due) => Number(due) > 1_000_000_000;

/**
 * Every note of a collection (`readCollection`) as flashcards, with each
 * refusal counted under its reason and the media filenames the cards reference.
 *
 * A note that covers parts of a picture adds a row to `pictures` and one card
 * per cover, each naming its row; the drawing itself waits for the picture's
 * size (`finishCovers`, ankiCoverImport.js).
 */
export function notesToCards({ decks, noteTypes, cardTemplates, cardRows, noteRows, lastReviews }) {
    const cardsByNote = new Map();
    for (const row of cardRows) {
        // A card pulled into a filtered deck (custom study) is only on loan: its
        // `did` is the filtered deck and its `due` the position there, while
        // `odid` and `odue` keep the deck and the order the author gave it. A card
        // failed there has a running step: that timestamp is its real `due`.
        const c = Number(row.odid) > 0
            ? { ...row, did: row.odid, due: (Number(row.type) === 1 || Number(row.type) === 3) && isStepEnd(row.due) ? row.due : (row.odue ?? row.due) }
            : row;
        if (!cardsByNote.has(c.nid)) cardsByNote.set(c.nid, []);
        cardsByNote.get(c.nid).push(c);
    }

    const out = [];
    const skipped = [];
    let withImages = 0, withSounds = 0;
    const deckCounts = new Map();
    const typeCounts = new Map();
    // Only referenced files are extracted: decks carry orphans (Anki prunes
    // only on "Check Media").
    const wantedMedia = new Set();
    const pictures = [];
    const batches = new Map();   // the add-on's batch and picture -> its row in `pictures`

    for (const note of noteRows) {
        const model = noteTypes.get(Number(note.mid));
        const typeName = model?.name ?? 'Note';
        typeCounts.set(typeName, (typeCounts.get(typeName) ?? 0) + 1);

        const credited = String(note.flds ?? '').split(FIELD_SEP).map(v => takeCredit(v, stripAnkiHtml));
        const rawValues = credited.map(c => c.raw);
        const values = rawValues.map(stripAnkiHtml);
        credited.forEach(({ credit }, i) => { if (credit && values[i].images.length === 1) values[i].images[0].credit = credit; });
        // Our export writes a recording's credit beside the answer, whichever side its sound is on.
        const sounds = values.flatMap(v => v.sounds);
        const spoken = credited.find(c => c.credit);
        if (spoken && sounds.length === 1 && !values.some(v => v.images.length)) sounds[0].credit = spoken.credit;
        const notecards = cardsByNote.get(note.id) ?? [];
        // Our own export's `ai-written::<model>` is the card's claim, not a tag
        // to file the deck by (ankiAiTag.js).
        const { model: generatedBy, tags } = splitAiWrittenTag(String(note.tags ?? '').trim().split(/\s+/).filter(Boolean));

        // A card row as this app's schedule, or null for a card Anki has no row for.
        const schedOfRow = (c) => (c ? {
            // Anki's card id, to attach the deck's revlog later.
            ankiCardId: Number(c.id),
            interval: Math.max(0, Number(c.ivl) || 0),
            // Anki stores ease x1000; 0 means "never reviewed".
            ease: c.factor ? Number(c.factor) / 1000 : null,
            reps: Math.max(0, Number(c.reps) || 0),
            lapses: Math.max(0, Number(c.lapses) || 0),
            // Read as days of the learner's at commit (ankiDates.js).
            type: Number(c.type) || 0,
            due: Number(c.due),
            lastReview: lastReviews?.get(Number(c.id)) ?? null,
        } : null);

        const covered = readCoverNote({ raw: rawValues, values, model, templates: cardTemplates.get(Number(note.mid)) ?? [], clean: stripAnkiHtml });
        if (covered) {
            const skip = (reason) => skipped.push({ note: note.id, reason });
            const rows = notecards.map(c => Number(c.ord));
            const numbers = covered.number ? [covered.number]
                : [...new Set((covered.entries?.shapes ?? []).flatMap(s => s.numbers))].sort((a, b) => a - b);
            // A card whose cover was deleted stays in Anki, blank, until its "Empty Cards".
            // (The add-on makes one note, with one card, per cover.)
            const bare = covered.number ? [] : rows.filter(ord => !numbers.includes(ord + 1));
            for (const _ of bare) skip(SKIP_REASONS.COVER_NONE);
            if (!numbers.length) {
                if (!bare.length) skip(SKIP_REASONS.COVER_NONE);
                continue;
            }
            withImages++;
            if (covered.image) wantedMedia.add(covered.image.file);
            const key = covered.batch ? `${covered.batch} ${covered.image?.file}` : null;
            let picture = key ? batches.get(key) : undefined;
            if (picture === undefined) {
                picture = pictures.length;
                pictures.push({
                    form: covered.form, image: covered.image, guid: note.guid ?? null, noteId: Number(note.id), batch: covered.batch ?? null,
                    entries: covered.entries ?? null, hide: covered.hide ?? covered.entries.hide, masks: [], comments: 0, otherMedia: 0, credit: covered.credit ?? null,
                });
                if (key) batches.set(key, picture);
            }
            const row = pictures[picture];
            if (covered.batch) row.masks.push({ number: covered.number, noteId: Number(note.id), question: covered.question, original: covered.original });
            if (covered.comments) row.comments++;
            row.otherMedia += covered.otherMedia;
            for (const n of numbers) {
                // Only the card's own row is its schedule: a cover without one was never studied.
                const c = notecards.find(x => Number(x.ord) === (covered.number ? 0 : n - 1));
                const deck = decks.get(Number((c ?? notecards[0])?.did)) ?? 'Imported';
                deckCounts.set(deck, (deckCounts.get(deck) ?? 0) + 1);
                const words = covered.words?.get(n);
                out.push({
                    front: covered.heading, back: words?.name ?? '', extra: [words?.note, covered.note].filter(Boolean).join('\n'), deck, tags, generated_by: generatedBy, cloze: false,
                    noteType: typeName, images: 1, sched: schedOfRow(c),
                    order: c && Number(c.type) === 0 && Number.isFinite(Number(c.due)) ? Number(c.due) : null, noteId: Number(note.id),
                    media: { front: covered.image ? [covered.image] : [], back: [] },
                    picture, ask: n,
                });
            }
            continue;
        }

        const media = {
            i: values.reduce((n, v) => n + v.images.length, 0),
            s: values.reduce((n, v) => n + v.sounds.length, 0),
        };
        if (media.i) withImages++;
        if (media.s) withSounds++;
        for (const v of values) for (const r of refsOf(v)) wantedMedia.add(r.file);

        const deckOf = (ord) => {
            const c = notecards.find(x => x.ord === ord) ?? notecards[0];
            return decks.get(Number(c?.did)) ?? 'Imported';
        };
        // The new-card queue position, or null once studied (then `due` is a
        // date); null sorts by note id (`compareCards` in deckStructure.js).
        const orderOf = (ord) => {
            const c = notecards.find(x => x.ord === ord) ?? notecards[0];
            if (!c || Number(c.type) !== 0) return null;
            const due = Number(c.due);
            return Number.isFinite(due) ? due : null;
        };
        const schedOf = (ord) => {
            const c = notecards.find(x => x.ord === ord)
                ?? [...notecards].sort((a, b) => (b.reps ?? 0) - (a.reps ?? 0))[0];
            return schedOfRow(c);
        };

        const joined = rawValues.join(' ');
        const ordinals = clozeOrdinals(joined);

        // Media in fields that are neither question nor answer still belongs
        // to the note (vocabulary decks keep picture and audio in FURTHER
        // fields). It goes on the ANSWER side: on the question it could give
        // the answer away.
        const usedFields = new Set();
        const spare = () => values
            .filter((_, i) => !usedFields.has(i))
            .flatMap(refsOf);

        if (ordinals.length > 0) {
            const sourceIdx = rawValues.findIndex(v => clozeOrdinals(v).length);
            const source = sourceIdx >= 0 ? rawValues[sourceIdx] : joined;
            if (sourceIdx >= 0) usedFields.add(sourceIdx);

            const clozeTmpl = (cardTemplates.get(Number(note.mid)) ?? [])[0];
            const clozeSides = templateSides(
                clozeTmpl, model?.fields ?? [],
                (i) => hasContent(values[i]),
                (i) => values[i]?.text ?? '',
            );
            // Covers on a picture were read above (`readCoverNote`). What draws
            // on a canvas in another way has no text: expanded, its answer
            // would be a coordinate list.
            if (clozeSides?.unsupported || /image-occlusion:/i.test(source)) {
                skipped.push({ note: note.id, reason: SKIP_REASONS.UNSUPPORTED });
                continue;
            }
            // Everything the author printed under the answer (`templateSides`).
            // Kept OUT of `usedFields`, which only keeps the cloze sentence's
            // own media off the answer; a supporting line's media belongs there.
            const clozeExtra = (clozeSides?.extras ?? [])
                .filter(i => i !== sourceIdx)
                .map(i => values[i].text)
                .filter(Boolean).join('\n');

            const spareRefs = spare();
            for (const ord of ordinals) {
                const { front, back } = expandCloze(source, ord);
                const f = stripAnkiHtml(front), b = stripAnkiHtml(back);
                if (!f.text) { skipped.push({ note: note.id, reason: media.i ? SKIP_REASONS.MEDIA_ONLY : SKIP_REASONS.EMPTY }); continue; }
                if (!b.text) { skipped.push({ note: note.id, reason: SKIP_REASONS.NO_BACK }); continue; }
                const deck = deckOf(ord - 1);
                deckCounts.set(deck, (deckCounts.get(deck) ?? 0) + 1);
                out.push({
                    front: f.text, back: b.text, extra: clozeExtra, deck, tags, generated_by: generatedBy, cloze: true,
                    noteType: typeName, images: media.i, sched: schedOf(ord - 1),
                    order: orderOf(ord - 1), noteId: Number(note.id),
                    // The sentence's own media rides the front, so a listening
                    // prompt is heard before the reveal.
                    media: { front: refsOf(f), back: [...refsOf(b), ...spareRefs] },
                });
            }
            continue;
        }

        // ---- one card per CARD, not one card per note --------------------
        //
        // A note type may define several templates ("Basic (and reversed
        // card)" defines two). Ordinals come from the `cards` table, not the
        // template list: a row's existence IS Anki's evaluated condition, so
        // `{{#Add Reverse}}` never has to be interpreted here.
        const cardOrds = [...new Set(notecards.map(c => Number(c.ord)))]
            .filter(Number.isFinite).sort((a, b) => a - b);
        const templates = cardTemplates.get(Number(note.mid)) ?? [];
        let emitted = 0;

        for (const ord of (cardOrds.length ? cardOrds : [0])) {
            const tmpl = templates.find(t => t.ord === ord);
            const sides = templateSides(
                tmpl,
                model?.fields ?? [],
                (i) => hasContent(values[i]),
                (i) => values[i]?.text ?? '',
            );

            // A template that draws covers its own way has no text to extract.
            if (sides?.unsupported) {
                skipped.push({ note: note.id, reason: SKIP_REASONS.UNSUPPORTED });
                continue;
            }

            let front, back, extraIdx, frontExtraIdx = [];
            if (sides && !sides.cloze) {
                ({ front, back } = sides);
                extraIdx = sides.extras;
                // What the author put on the question beside the word. Only a
                // template knows; the fallback leaves it empty for the client.
                frontExtraIdx = sides.frontExtras ?? [];
            } else if (emitted === 0) {
                // No usable template: the name-based mapping, for the first
                // ordinal only (for ord 1 it would duplicate ord 0).
                const pair = pickFrontBack(values, model?.fields ?? []);
                if (!pair) {
                    skipped.push({ note: note.id, reason: media.i || media.s ? SKIP_REASONS.MEDIA_ONLY : SKIP_REASONS.EMPTY });
                    continue;
                }
                if (!pair.back) {
                    skipped.push({ note: note.id, reason: media.i ? SKIP_REASONS.MEDIA_ONLY : SKIP_REASONS.NO_BACK });
                    continue;
                }
                front = pair.front.i;
                back = pair.back.i;
                extraIdx = pair.extras ?? [];
            } else {
                // A card this cannot characterise is still counted, with a reason.
                skipped.push({ note: note.id, reason: SKIP_REASONS.UNSUPPORTED });
                continue;
            }

            // Media in any field but front and back rides the answer —
            // supporting lines (`extras`) included, since templates promote
            // media fields like `{{Picture}}` to extras; excluding them drops
            // every media file.
            const spareRefs = values.flatMap((v, i) => (i === front || i === back ? [] : refsOf(v)));

            // Supporting lines go in their own column, then the template's own
            // links (`templateLinkLines`).
            const templateLinks = (sides && !sides.cloze)
                ? templateLinkLines(tmpl?.afmt, model?.fields ?? [], (i) => values[i]?.text ?? '')
                : [];
            const extra = [...extraIdx.map(i => values[i].text), ...templateLinks].filter(Boolean).join('\n');
            // The question's supporting lines, verbatim and in template order.
            const extraFront = frontExtraIdx.map(i => values[i].text).filter(Boolean).join('\n');
            const deck = deckOf(ord);
            deckCounts.set(deck, (deckCounts.get(deck) ?? 0) + 1);
            out.push({
                front: values[front].text, back: values[back].text, extra, extraFront, deck, tags, generated_by: generatedBy, cloze: false,
                noteType: typeName, images: media.i, sched: schedOf(ord),
                order: orderOf(ord), noteId: Number(note.id),
                fieldNames: model?.fields ?? [],
                media: { front: refsOf(values[front]), back: [...refsOf(values[back]), ...spareRefs] },
            });
            emitted++;
        }
    }

    // The links each card carries, found here so the commit never runs these
    // patterns over the deck's text on the server's thread.
    for (const card of out) card.links = linksOfCard(card);
    return { cards: out, skipped, withImages, withSounds, deckCounts, typeCounts, wantedMedia: [...wantedMedia], pictures };
}
