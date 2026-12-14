// server/curriculumLabel.js — a topic's name with its position in ONE course
// stripped ("Module 9.5:", "7.3 —", "Phase 2:", "D3 —").
//
// Two layers need this and must agree, hence a no-import module:
//  - the ATLAS labels: the number spends width on what means nothing across
//    courses;
//  - the TOPIC EMBEDDINGS: numbering is boilerplate shared inside a course,
//    pulling same-course topics together and pushing apart the cross-course
//    twins.
//
// Conservative: if stripping leaves nothing usable the original title stands.

const KEYWORDS = '(?:module|phase|part|chapter|unit|lesson|week|day|section|domain|stage|step|topic|deel|hoofdstuk|les)';
const SPELLED = '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|een|twee|drie|vier|vijf|zes|zeven|acht|negen|tien|elf|twaalf)';
// What may follow a position label: a colon, a long dash, or a hyphen with a
// space on at least one side. A bare hyphen is a hyphenated name, not a
// separator: "3-Phase Power Systems" and "2-Factor Authentication" stay whole.
const SEPARATOR = '(?:\\s*[:–—]|\\s+-|-\\s)\\s*';

const NUMBERING = [
    // "Module 9.5: …", "Phase 2 — …", "Week 3: …", "Domain C1: …"
    // The word after the keyword must be a NUMBER or a one-letter label ("3",
    // "9.5", "C1", "A"), never an ordinary word: "Unit Tests: Writing Good
    // Ones" and "Day Trading - Risk" are names, not positions. A spelled-out
    // number counts from a closed list ("Chapter One", "Hoofdstuk een"). A Roman
    // numeral must be well formed and at most 39 (I, V, X only), in either case,
    // so "Unit CIVIC: War" and "Lesson MIX: Rhythm" are not read as numerals.
    new RegExp(`^${KEYWORDS}\\s+(?:\\d[\\w.]{0,7}|[A-Za-z]\\d{1,2}(?:\\.\\d+)*|[A-Za-z]|${SPELLED}|(?=[ivx])x{0,3}(?:ix|iv|v?i{0,3})\\.?)${SEPARATOR}`, 'i'),
    // The separator class excludes "." so "10.2 Highway Driving" is not split at
    // the dot.
    /^\d+(\.\d+)*(?:\s*[:)–—]|\s+-|-\s)\s*/,
    // "1. Introduction", "3.2. Foo" — a dot that ENDS the numbering.
    /^\d+(\.\d+)*\.\s+/,
    // "13.2 Coach Period" — bare dotted numbering, no separator. Requires the
    // dot, so a title that opens with a plain number ("12 Angry Men") is safe.
    /^\d+(\.\d+)+\s+/,
    // "D3 — …", "A2: …"
    new RegExp(`^[A-Z]\\d{1,2}${SEPARATOR}`),
];
const MIN_LABEL_CHARS = 3;

export function cleanRegionLabel(title) {
    let out = String(title || '').trim();
    // Twice: "Phase 2: 5.1 Use of the Road" carries two layers of numbering.
    for (let pass = 0; pass < 2; pass++) {
        const before = out;
        for (const re of NUMBERING) {
            const stripped = out.replace(re, '').trim();
            // Both conditions matter: `replace` returns the string UNCHANGED
            // when the pattern misses, and an unchanged string passes the
            // length check.
            if (stripped !== out && stripped.length >= MIN_LABEL_CHARS) { out = stripped; break; }
        }
        if (out === before) break;
    }
    return out.length >= MIN_LABEL_CHARS ? out : String(title || '').trim();
}
