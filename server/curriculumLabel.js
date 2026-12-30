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

// The same for a title that is GIVEN its number beside it (the phases on the creation globe). The writer is shown
// "Phase 1: Foundations" and answers so in the course's language, so every language of the app is here.
const PART_WORDS = 'phase|part|section|chapter|module|unit|lesson|week|day|domain|stage|step|topic|level'
    + '|fase|deel|sectie|hoofdstuk|eenheid|les|stap|stadium|niveau' // nl
    + '|teil|abschnitt|kapitel|modul|einheit|stufe|etappe|schritt|woche|tag' // de
    + '|partie|chapitre|unité|étape|semaine|jour|leçon' // fr
    + '|parte|sección|capítulo|módulo|unidad|etapa|paso|semana|día|nivel|lección' // es
    + '|seção|secção|unidade|passo|dia|nível|lição' // pt
    + '|sezione|capitolo|modulo|unità|tappa|passaggio|settimana|giorno|livello|lezione' // it
    + '|faza|fază|partea|secțiunea|capitolul|modulul|unitatea|pasul|etapă|săptămâna|ziua|lecția' // ro
    + '|fas|del|avsnitt|enhet|steg|etapp|vecka|dag|nivå' // sv
    + '|tahap|bagian|bab|unit|langkah|minggu|hari|tingkat' // id
    + '|aşama|evre|bölüm|kısım|modül|ünite|adım|hafta|gün|faz|seviye' // tr
    + '|giai đoạn|phần|chương|mô-đun|học phần|đơn vị|bước|bài|tuần|ngày|mục' // vi
    + '|etap|część|sekcja|rozdział|moduł|jednostka|krok|tydzień|dzień|poziom|lekcja' // pl
    + '|fáze|část|sekce|oddíl|kapitola|jednotka|týden|den|úroveň|lekce' // cs
    + '|фаза|этап|часть|раздел|глава|модуль|блок|шаг|стадия|ступень|неделя|день|уровень|урок' // ru
    + '|етап|частина|розділ|крок|стадія|тиждень|рівень' // uk
    + '|(?:ال)?(?:مرحلة|جزء|قسم|فصل|وحدة|خطوة|أسبوع|يوم|مستوى|درس)|مرحله|فاز|بخش|قسمت|فصل|واحد|گام|هفته|روز|سطح' // ar, fa
    + '|(?:ה)?(?:שלב|חלק|פרק|יחידה|מודול|צעד|שבוע|יום|שיעור)' // he
    + '|चरण|भाग|खंड|खण्ड|अध्याय|मॉड्यूल|इकाई|सप्ताह|दिन|स्तर|पाठ' // hi
    + '|(?:ระยะ|ขั้น|ส่วน|ตอน|บท|หน่วย|ช่วง|สัปดาห์|วัน|ระดับ)(?:ที่)?|ขั้นตอนที่|เฟส|โมดูล' // th
    + '|フェーズ|ステップ|パート|ステージ|モジュール|ユニット|セクション|レベル|단계|파트|모듈|유닛|섹션|단원|阶段|階段|模块|模組|单元|單元|部分|步骤|步驟'; // ja, ko, zh
/** Words that stand after their number with nothing between: 第1段階, 1단계, 第一章. */
const COUNTED = '段階|フェーズ|ステップ|단계|阶段|階段|部分|单元|單元|模块|模組|章|節|节|部|編|篇|課|课|周|週|步|장|부|과|편|주차|주';
const HAN = '[一二三四五六七八九十]{1,3}';
const FIGURE = '\\p{Nd}+(?:\\.\\p{Nd}+)*';
const NTH = `(?:${SPELLED}|(?=[ivx])x{0,3}(?:ix|iv|v?i{0,3})|\\p{L}(?!\\s*[\\p{L}\\p{Nd}])|${HAN}`
    + '|(?:ال)?(?:أولى?|ثانية?|ثالثة?|رابعة?|خامسة?|سادسة?|سابعة?|ثامنة?|تاسعة?|عاشرة?)|اول|یکم|دوم|سوم|چهارم|پنجم|ششم|هفتم|هشتم|نهم|دهم' // ar, fa
    + '|ה?(?:ראשון|ראשונה|שני|שנייה|שלישי|שלישית|רביעי|רביעית|חמישי|חמישית))'; // he
/** "Day D" and "Den 2. Weltkrieg" (German: the second world war) are names. */
const NAMES = '(?!(?:day|dag|tag|jour|día|dia|giorno|ziua|dzień|den|день)\\s+\\p{L}(?![\\p{L}\\p{M}])|den\\s+\\p{Nd}+\\.\\s)';
const PLACE = `${NAMES}(?:(?:${PART_WORDS})(?:\\s*[#№-]?\\s*${FIGURE}\\p{L}?|\\s+${NTH}|${HAN})`
    + `|[第제]?\\s*(?:${FIGURE}|${HAN})\\s*(?:${COUNTED})`
    // "1. fáze", "1-й этап", "1re phase"
    + `|${FIGURE}(?:\\.|-?\\p{L}{1,3})?\\s*(?:${PART_WORDS}))`;
// The dash of "Week 1–2" and "Week 1 – 2: Waves" is the number's own; the one of "Phase 1 – 5 Senses" is not.
const RANGE = '[–—-]\\p{Nd}|\\s+[–—-]\\s*\\p{Nd}{1,2}(?:\\s*(?:[:：)|]|$)|\\s+[–—-]\\s|\\.\\s)';
// What parts a number from the name.
const AFTER = `(?!${RANGE})` + '(?:\\s*[:：–—|、]|\\s+-|-\\s|[.)]\\s)\\s*';
const PLACED = new RegExp(`^${PLACE}(?:${AFTER}|(?<=[第제].{1,6})\\s+)`, 'iu');
const SAYS_PLACE = new RegExp(`^${PLACE}(?!${RANGE}|[\\p{L}\\p{M}\\p{Nd}])`, 'iu');
const OWN_FIGURE = new RegExp(`^(\\p{Nd}+)${AFTER}`, 'u');

/** What a figure in any script counts to. */
const valueOf = (digits) => [...digits].reduce((n, c) => {
    // Every script has its ten digits in a row.
    let zero = c.codePointAt(0);
    while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1)) && c.codePointAt(0) - zero < 9) zero--;
    return n * 10 + c.codePointAt(0) - zero;
}, 0);

/**
 * The titles of a course's phases, in their order, each with its number before it once: "1 Motion" for
 * "Phase 1: Motion", "1. Motion" and "Motion". A bare figure is a number only when two titles or more of its
 * kind, with a word for the number or without, begin with their own, or the only one does: "1. Weltkrieg" and "1984: a novel" are names. A title with
 * no more than its number in it, or that says it in words of its own, stands as it is.
 * @param {string[]} titles
 * @returns {string[]}
 */
export function placedNames(titles) {
    const all = titles.map(t => String(t || '').normalize('NFC').trim());
    const worded = all.map(t => t.replace(PLACED, '').trim() || t);
    const own = worded.map((t, i) => valueOf(OWN_FIGURE.exec(t)?.[1] ?? '') === i + 1);
    const listed = [true, false].map(said => { const kind = own.filter((_, i) => (worded[i] !== all[i]) === said); const n = kind.filter(Boolean).length; return n > 1 || n * 2 > kind.length; });
    return worded.map((t, i) => {
        if (/^\p{Nd}+$/u.test(t) && valueOf(t) === i + 1) return t;
        const name = own[i] && listed[t !== all[i] ? 0 : 1] ? t.replace(OWN_FIGURE, '').trim() || t : t;
        // "Phase 1" says its place; "Del 1945 a hoy" (Spanish: from 1945) says a year.
        const says = name === all[i] ? SAYS_PLACE.exec(name)?.[0] : null, figure = says && /\p{Nd}+/u.exec(says)?.[0];
        return says && (!figure || valueOf(figure) === i + 1) ? name : `${i + 1}\u00a0${name}`;
    });
}
