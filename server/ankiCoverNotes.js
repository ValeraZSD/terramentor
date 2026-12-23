// server/ankiCoverNotes.js — which notes of a deck ask for a covered part of a
// picture, and what each of their fields is.
//
// Anki's own notes: fields are found by their `tag`, then by place, never by
// name (Anki translates the names). The older Image Occlusion Enhanced add-on
// has no tags and lets the learner rename fields: its note carries an id
// (`<batch>-<ao|oa|aa>-<n>`), so its fields are known by what is in them.
//
// Runs in the deck reader's own process (ankiCollectionProcess.js), over text
// somebody else wrote. The drawing is finished once the picture's size is
// known (ankiCoverImport.js).

import { holdsCovers, readCoverEntries, readPartWords } from './ankiCovers.js';

const OCCLUSION = 0, IMAGE = 1, HEADER = 2, BACK_EXTRA = 3, COMMENTS = 4;
const BATCH = /^([0-9a-f]{32})-(ao|oa|aa)-(\d{1,4})$/i;
const MASK_FILE = /-([QAO])\.svg$/i;
/** A template Anki draws covers with, the beta's included. */
const DRAWS_COVERS = /anki\.(?:imageOcclusion|setupImageCloze)|id=["']?image-occlusion-canvas/;
/** Our own export shows each card its line of the comments field (ankiExport.js). */
const SHOWS_PART_WORDS = /\{\{cloze-only:/;

const joined = (texts) => texts.filter(Boolean).join('\n');

/**
 * One note as `{ key, image, ask | numbers, heading, note, ... }`, or null when it is
 * no such note. `values` are the note's fields after `stripAnkiHtml`.
 */
export function readCoverNote({ raw, values, model, templates, clean }) {
    return enhancedNote(values) ?? nativeNote(raw, values, model, templates, clean);
}

function nativeNote(raw, values, model, templates, clean) {
    const tags = model?.tags ?? [];
    const field = (tag) => { const i = tags.indexOf(tag); return i >= 0 ? i : tag; };
    let at = field(OCCLUSION);
    if (!holdsCovers(raw[at])) {
        at = raw.findIndex(holdsCovers);
        if (at < 0) {
            const own = templates.some(t => DRAWS_COVERS.test(t.qfmt ?? ''));
            return own ? { form: 'anki', empty: true } : null;
        }
    }
    let image = field(IMAGE);
    if (!values[image]?.images.length || image === at) image = values.findIndex((v, i) => i !== at && v.images.length > 0);
    const heading = field(HEADER), extra = field(BACK_EXTRA), comments = field(COMMENTS);
    const text = (i) => (i === at || i === image ? '' : values[i]?.text ?? '');
    const own = templates.some(t => SHOWS_PART_WORDS.test(t.afmt ?? ''));
    const words = new Map();
    if (own) {
        for (const [n, { name, note }] of readPartWords(raw[comments])) {
            words.set(n, { name: clean(name).text.replace(/\s*\n\s*/g, ' '), note: clean(note).text });
        }
    }
    const beside = [heading, extra].filter(i => i !== at && i !== image).map(i => values[i]);
    return {
        form: 'anki',
        image: values[image]?.images[0] ?? null,
        entries: readCoverEntries(raw[at]),
        heading: text(heading), note: text(extra), words,
        comments: !own && !!values[comments]?.text,
        otherMedia: beside.reduce((n, v) => n + (v ? v.images.length + v.sounds.length : 0), 0) + Math.max(0, (values[image]?.images.length ?? 0) - 1),
    };
}

function enhancedNote(values) {
    const idAt = values.findIndex(v => BATCH.test(v.text));
    if (idAt < 0) return null;
    const maskOf = (v) => v.images.map(r => ({ file: r.file, side: MASK_FILE.exec(r.file)?.[1].toUpperCase() })).find(m => m.side);
    const masks = values.map(maskOf);
    if (!masks.some(Boolean)) return null;
    const [, batch, mode, n] = BATCH.exec(values[idAt].text);
    const question = masks.findIndex(m => m?.side === 'Q');
    const isPicture = (v, i) => i !== idAt && !masks[i] && v.images.length > 0;
    let image = question > 0 && isPicture(values[question - 1], question - 1) ? question - 1 : -1;
    if (image < 0) image = values.findIndex(isPicture);
    // Without a picture field the words before the question's mask are the heading.
    const split = image >= 0 ? image : question >= 0 ? question : idAt + 1;
    const words = values.map((v, i) => ({ v, i })).filter(({ i }) => i !== idAt && i !== image && !masks[i]);
    const name = (side) => masks.find(m => m?.side === side)?.file ?? null;
    return {
        form: 'enhanced',
        batch: `${batch}-${mode}`.toLowerCase(),
        image: values[image]?.images[0] ?? null,
        number: Number(n),
        hide: mode.toLowerCase() === 'oa' ? 'one' : 'all',
        question: name('Q'), original: name('O'),
        heading: joined(words.filter(({ i }) => i < split).map(({ v }) => v.text)),
        note: joined(words.filter(({ i }) => i > split).map(({ v }) => v.text)),
        otherMedia: words.reduce((sum, { v }) => sum + v.images.length + v.sounds.length, 0),
    };
}
