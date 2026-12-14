// server/ankiFields.js — which field is the question, which is the answer, and
// what else on the note is worth keeping.
//
// Card templates (`ankiTemplates.js`) decide which fields land on which side.
// What remains is which of the back's fields is the answer, a concept Anki lacks.
// Position (first non-empty field is the question, the next the answer) is the
// fallback and fits a two-field Basic note. It is wrong for rich note types: it
// can answer a word with its reading, or, for a kana-only word, with the question
// itself.
//
// So field NAMES are matched against roles. They are plain text in both schemas
// and were written by a human to describe the field. Three things keep it safe:
//   1. Unknown names fall back to position.
//   2. Unrecognised fields are never printed on the card; only known-useful roles
//      are promoted.
//   3. The import preview shows real cards with a live Swap toggle, which catches
//      a bad role guess as it does a bad front/back guess.

/** What a field holds. UNKNOWN is a real answer, not a failure. */
export const ROLES = {
    TERM: 'term',
    READING: 'reading',
    MEANING: 'meaning',
    SENTENCE: 'sentence',
    SENTENCE_MEANING: 'sentence_meaning',
    SENTENCE_READING: 'sentence_reading',
    NOTES: 'notes',
    AUDIO: 'audio',
    PICTURE: 'picture',
    IGNORE: 'ignore',
    UNKNOWN: 'unknown',
};

// Order is load-bearing: the first pattern that matches wins, and several field
// names legitimately match more than one ("Sentence Meaning" is both).
const MEANINGISH = /(meaning|definition|translation|english|deutsch|espa|gloss|answer|back)/i;
const READINGISH = /(reading|furigana|kana|hiragana|katakana|romaji|pinyin|jyutping|pronunciation|transcription|phonetic)/i;
const SENTENCEISH = /(sentence|example|context|usage|phrase|quote)/i;

/**
 * The role of one field, from its name. Substring match, case-insensitive,
 * since real decks write "Meaning (EN)" and "Back Extra".
 */
export function fieldRole(name) {
    const n = String(name ?? '').trim();
    if (!n) return ROLES.UNKNOWN;

    // Media first: these are never card text, whatever else the name says.
    if (/(audio|sound|voice|tts|recording)/i.test(n)) return ROLES.AUDIO;
    if (/(picture|image|photo|diagram|screenshot|illustration)/i.test(n)) return ROLES.PICTURE;

    // Metadata a learner must never be shown. A Pitch Accent field is inline
    // styled HTML that strips to a bare "アマリ", which is worse than nothing;
    // Frequency is a rank; the rest are bookkeeping.
    if (/(pitch|accent|frequency|freq\b|rank|priority|\border\b|index|\bid\b|guid|uid|tags?|source|url|link|deck|created|modified|level|jlpt|hsk)/i.test(n)) {
        return ROLES.IGNORE;
    }

    // A sentence field, and then which PART of the sentence it holds. Checked
    // before the plain meaning/reading tests, or "Sentence Meaning" would be
    // read as the word's own meaning and answer the card with a translation of
    // an example the learner has not been shown.
    if (SENTENCEISH.test(n)) {
        if (MEANINGISH.test(n)) return ROLES.SENTENCE_MEANING;
        if (READINGISH.test(n)) return ROLES.SENTENCE_READING;
        return ROLES.SENTENCE;
    }

    if (MEANINGISH.test(n)) return ROLES.MEANING;
    if (READINGISH.test(n)) return ROLES.READING;
    if (/(note|comment|mnemonic|hint|explanation|remark)/i.test(n)) return ROLES.NOTES;
    if (/(word|expression|term|front|question|vocab|kanji|hanzi|character|prompt|target|headword|lemma)/i.test(n)) {
        return ROLES.TERM;
    }
    return ROLES.UNKNOWN;
}

/**
 * Does this text carry Anki's furigana notation, a kana reading in brackets
 * after a kanji? A looser test than the renderer's (`src/utils/cardText.ts`) on
 * purpose: it only decides which field to take.
 */
export function hasFurigana(text) {
    return /[㐀-䶿一-鿿々〆ヶ]\[[ぁ-ゟ゠-ヿ]{1,12}\]/.test(String(text ?? ''));
}

/** Same text, ignoring case and the whitespace HTML leaves behind. */
const sameText = (a, b) =>
    String(a ?? '').replace(/\s+/g, '').toLowerCase() ===
    String(b ?? '').replace(/\s+/g, '').toLowerCase();

/**
 * Choose the question, the answer, and the supporting lines for one note.
 *
 * `values` are the parsed fields (`{ text, images, sounds }` from
 * `stripAnkiHtml`), `names` the field names in the same order. Returns indices
 * so the caller keeps ownership of the media those fields carried.
 *
 * Returns null when nothing on the note can be a question.
 */
export function mapNoteFields(values, names = []) {
    const roles = values.map((_, i) => fieldRole(names[i]));
    const hasText = (i) => !!values[i]?.text;
    const hasMedia = (i) => !!(values[i]?.images?.length || values[i]?.sounds?.length);
    const usable = (i) => hasText(i) || hasMedia(i);

    const firstWith = (role, pred = hasText) =>
        values.findIndex((_, i) => roles[i] === role && pred(i));
    /** Every field with this role, in field order — a deck can legitimately
     *  ship two (a flat reading and a furigana one) and the choice between them
     *  is about their content, not their position. */
    const allWith = (role, pred = hasText) =>
        values.map((_, i) => i).filter(i => roles[i] === role && pred(i));

    let front = firstWith(ROLES.TERM, usable);
    if (front < 0) front = values.findIndex((_, i) => roles[i] === ROLES.UNKNOWN && usable(i));
    // Nothing named usefully: the original positional rule, unchanged.
    if (front < 0) front = values.findIndex((_, i) => usable(i));
    if (front < 0) return null;

    // A meaning is what a vocabulary card asks for. A reading is the answer
    // only when the note has no meaning, and never when it equals the question
    // (a kana-only word would answer itself).
    let back = firstWith(ROLES.MEANING);
    if (back < 0) {
        const reading = firstWith(ROLES.READING);
        if (reading >= 0 && !sameText(values[reading].text, values[front].text)) back = reading;
    }
    if (back < 0) {
        back = values.findIndex((_, i) =>
            i !== front && usable(i) && roles[i] !== ROLES.IGNORE &&
            roles[i] !== ROLES.AUDIO && roles[i] !== ROLES.PICTURE &&
            !sameText(values[i].text, values[front].text));
    }
    if (back < 0) return null;

    // Everything Anki's own template shows under the answer, in reading order. A
    // field of an unrecognised role is left off the card.
    const extras = [];
    const take = (i) => {
        if (i < 0 || i === front || i === back) return;
        if (!hasText(i)) return;
        if (extras.includes(i)) return;
        extras.push(i);
    };

    // The reading, only when it adds something: not when it is the answer, nor
    // when it repeats the question.
    //
    // A deck may ship two reading fields (flat kana and per-kanji furigana).
    // The per-kanji form is preferred: a whole-word ruby is wider than the word
    // and overhangs. Tested on content, never on the name.
    const readings = allWith(ROLES.READING);
    const rubyWord = readings.find(i => hasFurigana(values[i].text));
    const reading = rubyWord != null ? rubyWord : (readings[0] ?? -1);
    if (reading >= 0 && !sameText(values[reading].text, values[front].text)) take(reading);

    // The furigana sentence is preferred: its ruby renders above the kanji
    // (`src/utils/cardText.ts`), and for beginner decks the readings are the
    // value. Tested on content, never on the field's name: a "Sentence Furigana"
    // field with no brackets is just the sentence again, and the plainly-named
    // field is safer.
    const sentence = firstWith(ROLES.SENTENCE);
    const ruby = firstWith(ROLES.SENTENCE_READING);
    take(ruby >= 0 && hasFurigana(values[ruby].text) ? ruby
        : sentence >= 0 ? sentence
            : ruby);
    take(firstWith(ROLES.SENTENCE_MEANING));
    take(firstWith(ROLES.NOTES));

    return { front, back, extras, roles };
}
