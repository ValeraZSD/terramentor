// server/ankiTemplates.js — what the deck's AUTHOR said goes on each side.
//
// Schema 18 keeps templates in a `templates` table whose `config` is protobuf;
// `qfmt` and `afmt` are plain UTF-8 fields 1 and 2, read with a hand-rolled wire
// walker. Schema 11 keeps `models[].tmpls` as JSON. Where a template resolves it
// wins; name matching is the fallback (unreadable template, or only empty
// fields).
//
// Templates are NOT rendered. Card text is plain text on purpose: it is parsed
// for furigana and emphasis (`src/utils/cardText.ts`), fed to the tutor, read
// aloud, searched and sanitised, and an imported deck is untrusted (Image
// Occlusion's template ships a `<script>`). Every downstream feature keys on the
// extracted text. So only the STRUCTURE is read, which fields land on which side
// in which order, and presentation is the app's own.

import { fieldRole, ROLES } from './ankiFields.js';

// Only enough wire format to walk a message and pull two length-delimited
// strings. Unknown fields are skipped by wire type.

function readVarint(buf, pos) {
    let result = 0, shift = 0;
    for (;;) {
        if (pos >= buf.length) return null;
        const b = buf[pos++];
        result += (b & 0x7f) * 2 ** shift;
        if ((b & 0x80) === 0) break;
        shift += 7;
        // A tag or length beyond this is corrupt, not merely large.
        if (shift > 42) return null;
    }
    return { value: result, pos };
}

/**
 * `templates.config` → `{ qfmt, afmt }`.
 *
 * Field 1 is the question format and field 2 the answer format. Anything that
 * fails to decode yields `{}` — an absent template falls back to name matching.
 */
export function decodeTemplateConfig(blob) {
    const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob || []);
    const out = {};
    let pos = 0;
    while (pos < buf.length) {
        const tag = readVarint(buf, pos);
        if (!tag) break;
        pos = tag.pos;
        const field = Math.floor(tag.value / 8);
        const wire = tag.value % 8;
        if (wire === 2) {
            const len = readVarint(buf, pos);
            if (!len) break;
            pos = len.pos;
            if (pos + len.value > buf.length) break;
            const bytes = buf.subarray(pos, pos + len.value);
            pos += len.value;
            if (field === 1) out.qfmt = bytes.toString('utf8');
            else if (field === 2) out.afmt = bytes.toString('utf8');
        } else if (wire === 0) {
            const v = readVarint(buf, pos);
            if (!v) break;
            pos = v.pos;
        } else if (wire === 5) pos += 4;
        else if (wire === 1) pos += 8;
        else break; // groups (3/4) are not emitted by Anki; stop rather than guess.
    }
    return out;
}

/** Past a varint, whatever it holds: a 64-bit id takes ten bytes, more than a number here can say. */
function pastVarint(buf, pos) {
    for (let i = pos; i < pos + 10 && i < buf.length; i++) if (!(buf[i] & 0x80)) return i + 1;
    return null;
}

/** One whole-number field of a protobuf message, or null when it holds none. */
export function protobufNumber(blob, wanted) {
    const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob || []);
    for (let pos = 0; pos < buf.length;) {
        const tag = readVarint(buf, pos);
        if (!tag) return null;
        const field = Math.floor(tag.value / 8), wire = tag.value % 8;
        pos = tag.pos;
        if (wire === 0 && field !== wanted) {
            pos = pastVarint(buf, pos);
            if (pos === null) return null;
        } else if (wire === 0 || wire === 2) {
            const v = readVarint(buf, pos);
            if (!v) return null;
            if (wire === 0) return v.value;
            pos = v.pos + v.value;
        } else if (wire === 5) pos += 4;
        else if (wire === 1) pos += 8;
        else return null;
    }
    return null;
}

/**
 * Note type id → the card templates it defines, in ordinal order.
 *
 * Both schemas, same shape out. Schema 18's `templates` table is authoritative
 * when present; the legacy `col.models` JSON is the fallback, and a collection
 * with neither returns an empty map so every caller degrades to name matching.
 */
export function readCardTemplates(handle) {
    const out = new Map();
    const push = (ntid, tmpl) => {
        const list = out.get(ntid) ?? [];
        list.push(tmpl);
        out.set(ntid, list);
    };

    const hasTable = (name) => !!handle
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
        .get(name);

    if (hasTable('templates')) {
        try {
            for (const row of handle.prepare('SELECT ntid, ord, name, config FROM templates ORDER BY ntid, ord').all()) {
                const { qfmt = '', afmt = '' } = decodeTemplateConfig(row.config);
                push(Number(row.ntid), { ord: Number(row.ord), name: String(row.name ?? ''), qfmt, afmt });
            }
        } catch { /* fall through to the legacy blob */ }
        if (out.size) return out;
    }

    try {
        const parsed = JSON.parse(handle.prepare('SELECT models FROM col LIMIT 1').get()?.models || '{}');
        for (const [id, m] of Object.entries(parsed)) {
            const tmpls = Array.isArray(m?.tmpls) ? m.tmpls : [];
            tmpls.forEach((t, i) => push(Number(id), {
                ord: Number.isFinite(Number(t?.ord)) ? Number(t.ord) : i,
                name: String(t?.name ?? ''),
                qfmt: String(t?.qfmt ?? ''),
                afmt: String(t?.afmt ?? ''),
            }));
        }
    } catch { /* neither source — an empty map is a supported build */ }
    return out;
}

/**
 * Special replacements that name no field on the note. `FrontSide` opens most
 * answer templates; expanding it would print the question twice, and the app
 * already shows the question above the answer.
 */
const SPECIAL = new Set([
    'frontside', 'tags', 'deck', 'subdeck', 'card', 'type', 'cardflag',
    'flag', 'cardid', 'noteid',
]);

/**
 * Filters, in `{{filter:Field}}` form; several stack.
 *   - `type:` names the answer field even when written on the QUESTION template,
 *     so it is always an answer.
 *   - `cloze:` marks a cloze template. Deletions are expanded from the note text
 *     by `expandCloze`, so this is only a signal.
 */
const ANSWER_FILTERS = new Set(['type']);
const CLOZE_FILTERS = new Set(['cloze', 'cloze-only']);
// A hint is content the learner clicks to reveal. It belongs on the card, but
// never as the answer — it is a nudge toward one.
const HINT_FILTERS = new Set(['hint']);
// `tts` speaks a field that is, on every stock template, already printed
// elsewhere on the card. Reading it as another text reference duplicates a line.
const SPOKEN_FILTERS = new Set(['tts', 'tts-voices']);

/**
 * Pull the field references out of one template side.
 *
 * HTML comments come off FIRST and that is not tidiness. One vocabulary deck's
 * answer template carries its pitch-accent block commented out:
 *
 *     <!-- This part enables pitch accent.
 *     {{#Pitch Accent}}...{{Pitch Accent}}...{{/Pitch Accent}} -->
 *
 * A parser that reads references before stripping comments puts the deck's
 * inline-styled pitch markup — which flattens to a bare "アマリ" — onto 1,500
 * cards, as content the author had deliberately switched off.
 *
 * `{{#Field}}` / `{{^Field}}` / `{{/Field}}` are section markers, not content:
 * `{{#Add Reverse}}{{Back}}{{/Add Reverse}}` puts `Back` on the card and
 * `Add Reverse` nowhere. The conditions are not evaluated here at all, because
 * they do not need to be — Anki has already decided which cards exist, and the
 * `cards` table lists them. The existence of the row IS the evaluated condition.
 */
export function parseTemplate(fmt) {
    const raw = String(fmt ?? '').replace(/<!--[\s\S]*?-->/g, ' ');

    // Image occlusion draws its ANSWER from a script on a canvas, so there is no
    // text to extract. It is named directly because a veto on `<script>` alone is
    // too broad (a MathJax loader or autoplay snippet would cost a deck every
    // card). Anki writes it hyphenated in markup (`image-occlusion-canvas`) and
    // camel-cased in the call (`anki.imageOcclusion.setup()`), so both are
    // matched.
    const imageOcclusion = /image[-_]?occlusion/i.test(raw);

    // A reference inside a TAG (`href`, `src`) is not printed on the card, so only
    // the text between tags is scanned.
    const src = raw.replace(/<[^<>]*>/g, ' ');

    const refs = [];
    let cloze = false;

    for (const m of src.matchAll(/\{\{([^{}]*)\}\}/g)) {
        const body = m[1].trim();
        if (!body) continue;
        if (body.startsWith('#') || body.startsWith('^') || body.startsWith('/')) continue;
        if (body.startsWith('!')) continue; // comment replacement

        const parts = body.split(':');
        const name = parts.pop().trim();
        const filters = parts.map(p => p.trim().toLowerCase().split(/\s+/)[0]).filter(Boolean);

        if (!name) continue;
        if (filters.some(f => CLOZE_FILTERS.has(f))) { cloze = true; continue; }
        if (SPECIAL.has(name.toLowerCase())) continue;
        if (filters.some(f => SPOKEN_FILTERS.has(f))) continue;

        refs.push({
            name,
            answer: filters.some(f => ANSWER_FILTERS.has(f)),
            hint: filters.some(f => HINT_FILTERS.has(f)),
        });
    }
    return { refs, cloze, imageOcclusion };
}

/**
 * How good a field is as THE answer, lower being better. A meaning is what is
 * asked for; readings, examples and notes are context and belong in `extra`.
 * Unrecognised names sit in the middle, so on a deck this cannot read the
 * author's ordering decides.
 */
const ANSWER_RANK = {
    [ROLES.MEANING]: 0,
    [ROLES.SENTENCE_MEANING]: 1,
    [ROLES.TERM]: 2,
    [ROLES.UNKNOWN]: 2,
    [ROLES.NOTES]: 3,
    [ROLES.SENTENCE]: 4,
    [ROLES.READING]: 5,
    [ROLES.SENTENCE_READING]: 5,
    [ROLES.PICTURE]: 6,
    [ROLES.AUDIO]: 7,
    [ROLES.IGNORE]: 8,
};

function answerRank(name) {
    const r = ANSWER_RANK[fieldRole(name)];
    return r === undefined ? 2 : r;
}

/**
 * Two fields carry the same content when equal once ruby annotations, emphasis
 * markers and whitespace come off, as in `splitWordReading`'s comparison with
 * `stripCardMarkup`.
 */
export function variantKey(text) {
    return String(text ?? '')
        .replace(/\[[^\]]*\]/g, '')
        .replace(/\*\*/g, '')
        .replace(/\s+/g, '')
        .toLowerCase();
}

/** How much reading information a variant carries. More is better. */
const rubyCount = (text) => (String(text ?? '').match(/\[/g) || []).length;

/** The word's own reading sorts first; everything else keeps template order. */
const readingFirst = (name) => (fieldRole(name) === ROLES.READING ? 0 : 1);

/** First index of `name` in `fieldNames`, case- and space-insensitively. */
function indexOfField(fieldNames, name) {
    const want = String(name).trim().toLowerCase();
    for (let i = 0; i < fieldNames.length; i++) {
        if (String(fieldNames[i] ?? '').trim().toLowerCase() === want) return i;
    }
    return -1;
}

/**
 * One card template → which field indices land on the question, the answer and
 * the supporting lines, in the author's order.
 *
 * `hasContent(i)` counts media as content, so a picture-first card is not
 * refused.
 *
 * Returns `null` (use the name-based mapping) when the template cannot answer: no
 * field this note filled, or a question but no answer. A cloze template returns
 * `{ cloze: true }` with its supporting lines; image occlusion returns `{
 * unsupported: true }`.
 */
export function templateSides(tmpl, fieldNames, hasContent, textOf = null) {
    if (!tmpl) return null;
    const q = parseTemplate(tmpl.qfmt);
    const a = parseTemplate(tmpl.afmt);

    if (q.imageOcclusion || a.imageOcclusion) return { unsupported: true };

    const resolve = (refs) => {
        const seen = new Set();
        const out = [];
        for (const r of refs) {
            const i = indexOfField(fieldNames, r.name);
            if (i < 0 || seen.has(i) || !hasContent(i)) continue;
            seen.add(i);
            out.push({ i, hint: r.hint, answer: r.answer });
        }
        return out;
    };

    const qRefs = resolve(q.refs);
    const aRefs = resolve(a.refs);

    // A cloze note still has supporting lines. The two sides come from the note's
    // own text, but what the author printed under the answer is named only by the
    // template. Only the ANSWER template is read: a cloze question template hides
    // machinery fields in `display:none` divs.
    if (q.cloze || a.cloze) return { cloze: true, extras: aRefs.map(r => r.i) };

    // `{{type:Back}}` on the question side names the answer, not the prompt.
    const question = qRefs.filter(r => !r.answer && !r.hint);
    const typed = qRefs.filter(r => r.answer);
    const qHints = qRefs.filter(r => r.hint && !r.answer);

    if (!question.length) return null;
    const frontIdx = question[0].i;

    const onFront = new Set(question.map(r => r.i));
    // Answer candidates: everything on the back that is not the question. Stock
    // backs open with `{{FrontSide}}` (dropped above), and richer ones repeat
    // the prompt field as a heading.
    const answerPool = [...typed, ...aRefs.filter(r => !r.hint && !onFront.has(r.i))];
    if (!answerPool.length) return null;

    // The template does not say which field is the answer, and taking the first
    // is wrong: the back is ordered for reading, not grading. The TEMPLATE is
    // authoritative about membership and side; the field ROLES decide which one
    // is being asked for. Ties fall back to template order.
    const bestAnswer = answerPool.reduce((best, r) => (
        answerRank(fieldNames[r.i]) < answerRank(fieldNames[best.i]) ? r : best
    ), answerPool[0]);
    const backIdx = bestAnswer.i;

    const used = new Set([frontIdx, backIdx]);
    let extras = [];
    for (const r of [...question.slice(1), ...qHints, ...answerPool, ...aRefs.filter(r => r.hint)]) {
        if (used.has(r.i)) continue;
        used.add(r.i);
        extras.push(r.i);
    }

    // `extra` is one block, not two sides, so variants of the same content
    // (plain `Sentence` and `Sentence Furigana`) collapse to the one with the
    // most ruby annotations. `contextSentence` strips the readings back off for
    // the question side.
    if (typeof textOf === 'function') {
        // A supporting line that adds no reading over the question or answer is
        // dropped (a kana word whose `Word Reading` is the word itself). The test
        // is "adds no reading", not string equality: per-kanji furigana
        // normalises to the word but is the most useful line.
        const sides = [frontIdx, backIdx].map(i => ({ key: variantKey(textOf(i)), ruby: rubyCount(textOf(i)) }));
        extras = extras.filter(i => {
            const k = variantKey(textOf(i));
            if (!k) return true;
            return !sides.some(s => s.key === k && rubyCount(textOf(i)) <= s.ruby);
        });

        const byContent = new Map();
        for (const i of extras) {
            const key = variantKey(textOf(i));
            if (!key) { byContent.set(`#${i}`, i); continue; }
            const held = byContent.get(key);
            if (held === undefined || rubyCount(textOf(i)) > rubyCount(textOf(held))) byContent.set(key, i);
        }
        const keep = new Set(byContent.values());
        extras = extras.filter(i => keep.has(i));
    }

    // The word's own reading must be the FIRST supporting line: `splitWordReading`
    // (src/utils/cardText.ts) inspects only the first line of `extra`. Everything
    // else keeps the author's order.
    extras.sort((a, b) => readingFirst(fieldNames[a]) - readingFirst(fieldNames[b]));

    // What else the author put on the QUESTION, kept as a fact rather than
    // recovered later by matching the word against the sentence (which fails for
    // する/します). These indices stay in `extras` too, since a template may print
    // the same content on both faces.
    const frontExtras = question.slice(1).map(r => r.i).filter(i => i !== backIdx);

    return { front: frontIdx, back: backIdx, extras, frontExtras };
}
