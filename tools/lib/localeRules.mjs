// The per-language rules a translation follows: the language's English name,
// how it addresses the reader, and the form of address it rules out. Shared by
// tools/i18n-translate.mjs (a first pass) and tools/i18n-read.mjs (a reading).

export const LANGUAGE_NAMES = { de: 'German', es: 'Spanish', fr: 'French', it: 'Italian', ja: 'Japanese', nl: 'Dutch', pl: 'Polish', pt: 'Portuguese (European)', ru: 'Russian', uk: 'Ukrainian', zh: 'Chinese (Simplified)', ar: 'Arabic', tr: 'Turkish', ko: 'Korean', sv: 'Swedish', cs: 'Czech', hi: 'Hindi', id: 'Indonesian', vi: 'Vietnamese', fa: 'Persian (Farsi, as written in Iran)', th: 'Thai' };

/**
 * How this app addresses its reader, named per language rather than left to the
 * model. "Use the form your language uses for software" is not an instruction a
 * model can follow consistently across forty batches with no memory between
 * them: German came back 147 informal against 145 formal, i.e. a file that
 * greets the learner as a friend on one screen and as a stranger on the next.
 * The choice itself is per-language convention, not a global policy — French
 * and Russian software says vous/вы where Dutch and German say je/du — so it is
 * a table, and tools/i18n-audit.mjs measures whether a file kept to it.
 */
export const ADDRESS = {
    de: "Address the reader informally as 'du' (dein/dir/dich) and never as 'Sie' — this is a personal learning tool, and every other language here is informal too.",
    nl: "Address the reader informally as 'je/jouw', never 'u/uw'.",
    fr: "Address the reader formally as 'vous/votre', never 'tu' — French software convention.",
    es: "Address the reader informally as 'tú', never 'usted'.",
    it: "Address the reader informally as 'tu', never 'Lei'.",
    pt: "Address the reader as 'você', never 'tu' or 'o senhor'.",
    pl: "Address the reader informally (twój/możesz), never with 'Pan/Pani'.",
    ru: "Address the reader as 'вы' (lowercase, not capitalised), never 'ты'.",
    uk: "Address the reader as 'ви' (lowercase, not capitalised), never 'ти'.",
    ja: "Use polite です/ます throughout, never the plain form.",
    zh: "Use 你 rather than 您, and drop the pronoun where Chinese UI convention would.",
    // Arabic marks the reader's gender on every second-person verb and on the
    // imperative, so the rule is about forms, not a pronoun: written without
    // diacritics, the suffix ـك and a verbal noun read the same for anyone.
    ar: "Write Modern Standard Arabic without diacritics. Buttons and menu items are verbal nouns (حفظ، إلغاء، متابعة), never an imperative (احفظ / احفظي). In sentences avoid second-person present-tense verbs and imperatives: use يمكنك + a verbal noun, يرجى + a verbal noun, a passive (تم الحفظ) or a noun. Use Arabic punctuation (، ؛ ؟) and Western digits; never add Unicode direction marks.",
    tr: "Address the reader politely with 'siz' (-(n)ız/-(n)iz, imperative -(y)ın/-(y)in), never 'sen'. Buttons use the short form Turkish software uses (Kaydet, İptal, Sil). Never put a suffix after a {{placeholder}}: reword so the placeholder needs none ('Kurs: {{name}}').",
    ko: "Use the polite 해요체 throughout (sentences end in -요: '저장했어요', '카드를 복습할 수 있어요'), never 반말 and never the stiff 합니다체. Buttons and menu items are short nouns (저장, 취소, 삭제, 다음). Leave 'you' out, as Korean software does; never 당신 or 너.",
    hi: "Address the reader as आप with its plural verb forms (आप जोड़ सकते हैं), never तुम or तू. Where a past tense would name the reader's gender (आपने ... किया is fine; आप गए/गईं is not), use a passive or a noun instead. Use the English loanwords Hindi software uses (ऐप, फ़ाइल, लिंक, कार्ड, क्विज़) written in Devanagari; Latin letters only for product names.",
    id: "Address the reader as 'Anda' (capital A), never 'kamu', 'kau' or 'engkau'. Buttons use the short base form Indonesian software uses (Simpan, Batal, Hapus, Lanjut).",
    vi: "Address the reader as 'bạn', or leave the pronoun out as Vietnamese software does; never 'mày', 'cậu', 'quý khách' or 'quý vị'. Buttons are short (Lưu, Hủy, Xóa, Tiếp tục). Place tone marks the way most software does (Xóa, Hủy, hóa).",
    fa: "Address the reader as شما with plural verbs, never تو. Buttons and menu items are nouns or infinitives (ذخیره، لغو، حذف، ادامه). Use the Persian letters ی and ک, never the Arabic ي or ك; write the half-space (zero-width non-joiner) where Persian writes one (می\u200cتوانید، کارت\u200cها); Persian punctuation (، ؛ ؟ « »); Western digits (1, 2, 3); never add Unicode direction marks.",
    th: "Write polite, neutral Thai with no gendered particle: never ครับ, ค่ะ or คะ. Leave 'you' out as Thai software does; where a pronoun is needed use คุณ. Buttons are short (บันทึก, ยกเลิก, ลบ, ถัดไป). Thai puts no space between words: a space only between phrases or sentences, and where Thai software puts one around a {{placeholder}} or a Latin word.",
};

/** German's formal Sie/Ihr/Ihre/Ihnen anywhere but at the start of a sentence,
 *  a paragraph (after a blank line), a quotation, a list item or a sentence
 *  after a colon, where the same capitalised word is "they" or "their". A full
 *  stop after an abbreviation (z. B., d. h., bzw.) does not start a sentence;
 *  nor do a semicolon or a single line break, after which German goes on in
 *  lower case; “ closes a German quotation, so the word after it is inside the
 *  sentence. */
export const DE_FORMAL_INSIDE_SENTENCE = /(?<!(?:^|[!?:]|\n[ \t]*\n|(?<!(?<!\p{L})(?:\p{L}|bzw|ggf|ca|evtl|inkl|vgl|Nr))\.|["„«»(·•])\s*)(?<!\p{L})(Ihr(?:e[nmrs]?)?|Sie|Ihnen)(?!\p{L})/u;

/** The form of address ADDRESS rules out, so --register can find the drift. */
export const WRONG_REGISTER = {
    // German capitalises "sie" ("they") and "ihre" ("their") at a sentence
    // start, where they read exactly like the formal Sie and Ihre; only one
    // inside a sentence is the formal address.
    de: DE_FORMAL_INSIDE_SENTENCE,
    nl: /\b(u|uw)\b/,
    fr: /\b(tu|ton|tes|toi)\b/i,
    es: /\b(usted|ustedes)\b/i,
    it: /\b(Lei|Suo|Sua)\b/,
    pt: /\b(tu|teu|tua)\b/i,
    pl: /\b(Pan|Pani|Państwa|Państwo)\b/,
    ru: /(?<!\p{L})(ты|твой|твоя|твои|тебе|тебя|Вы|Вас|Вам|Ваш)(?!\p{L})/u,
    uk: /(?<!\p{L})(ти|твій|твоя|твої|тобі|тебе|Ви|Вас|Вам|Ваш)(?!\p{L})/u,
    // A feminine imperative or second-person verb (ـي / ـين on a verb the app
    // uses) is the gendered form the table rules out.
    ar: /(?<!\p{L})(اختاري|احفظي|افتحي|اضغطي|انقري|أدخلي|تستطيعين|تريدين|ستجدين|أنتِ)(?!\p{L})/u,
    tr: /(?<!\p{L})(sen|senin|sana|seni)(?!\p{L})/iu,
    // Korean: a pronoun Korean software never writes, or the 합니다체 ending.
    ko: /(당신|너는|너의|네가|너를|습니다|십시오|습니까)/u,
    // Devanagari vowel signs are marks, not letters, so the edge excludes both.
    hi: /(?<![\p{L}\p{M}])(तुम|तुम्हारा|तुम्हारी|तुम्हारे|तुम्हें|तू|तेरा|तेरी|तेरे)(?![\p{L}\p{M}])/u,
    id: /(?<!\p{L})(kamu|kau|engkau|dirimu|milikmu)(?!\p{L})/iu,
    vi: /(?<!\p{L})(mày|cậu|quý khách|quý vị)(?!\p{L})/iu,
    fa: /(?<![\p{L}\p{M}])(تو|برایت)(?![\p{L}\p{M}])/u,
    // Thai: the gendered particles. คะ starts คะแนน ("score"), so it counts
    // only where no letter follows.
    th: /(ครับ|ค่ะ|คะ(?![\p{L}\p{M}])|มึง)/u,
};
