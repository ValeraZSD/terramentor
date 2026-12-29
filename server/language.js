import db from './database.js';
import { LANGUAGES } from './languageCatalog.js';

/**
 * The project's declared content language.
 *
 * An unset language keeps inference: the authoring prompts tell the model to
 * follow the topic's language. A declared one gives the prompts an unambiguous
 * instruction and the text gates (`feedQuality.js`, the vision-refusal guard in
 * `paper.js`, written against English) something to check against.
 */

// Scripts that count as leakage in a lesson unless the declared language or the
// material uses them (`nodeScriptReference` in feedQuality.js). Greek is absent:
// λ, θ, Δ are ordinary notation.
export const SCRIPTS = [
    { name: 'Han', re: /[一-鿿㐀-䶿]/ },
    { name: 'Kana', re: /[぀-ヿ]/ },
    { name: 'Hangul', re: /[가-힯]/ },
    { name: 'Cyrillic', re: /[Ѐ-ӿ]/ },
    { name: 'Arabic', re: /[؀-ۿ]/ },
    { name: 'Hebrew', re: /[֐-׿]/ },
    { name: 'Devanagari', re: /[ऀ-ॿ]/ },
    { name: 'Thai', re: /[ก-๛]/ },
];

/**
 * Wrap alternatives in Unicode-aware word boundaries. `\b` follows ASCII `\w`:
 * it matches inside Cyrillic words and never before a letter like `ł`.
 */
const w = (src, flags = 'iu') => new RegExp(`(?<!\\p{L})(?:${src})(?!\\p{L})`, flags);

/**
 * A closing sentence that certifies the learner instead of teaching them.
 *
 * `closer` is anchored at the start of the final paragraph; `learnerRef` requires
 * that paragraph to be ABOUT the learner. Both must hit before anything is
 * deleted (`stripSelfCertifyingCloser`).
 *
 * `learnerRef` cannot be a pronoun list alone: Spanish, Italian, Portuguese,
 * Polish and Romanian are pro-drop ("Ahora puedes calcular…" has no pronoun), so
 * the verb forms are listed too.
 *
 * A language with no patterns is not a bug: the gate declines to strip rather
 * than guess, because deleting real teaching is worse than leaving a closer.
 *
 * `certify` (optional) is the same defect as a subordinate clause ("Mastering
 * this ensures you can…"), which the anchored `closer` cannot see. It is tested
 * unanchored, so `stripSelfCertifyingCloser` consults it only for a final
 * paragraph of at most CERTIFY_MAX_SENTENCES sentences. Absent = anchored check
 * only.
 */
const CLOSERS = {
    en: {
        closer: /^(?:\*\*)?(?:(?:you (?:can|are|will|should|now)|now you|by (?:understanding|the end)|having (?:read|learned|seen)|congratulations|in summary|to summari[sz]e)\b|with (?:this|that)[,\s])/i,
        learnerRef: /\b(?:you|your|you'll|you've|you're)\b/i,
        certify: /\b(?:ensure[sd]?|mean[s]?|allow[s]?|enable[s]?|equip[s]?|guarantee[s]?|prepare[s]?|leave[s]?|let[s]?|give[s]?)\s+(?:that\s+)?you\b|\byou (?:are|will be|should be)\s+(?:now\s+)?(?:able|equipped|ready|prepared|confident)\b|\b(?:master(?:ing|y)|practi[sc]ing|understanding this|knowing this)\b[^.]{0,80}\byou\b/i,
    },
    nl: {
        closer: /^(?:\*\*)?(?:nu (?:kun|kunt|ben|bent|weet|weet je)|je (?:kunt|kan|bent) nu|u (?:kunt|bent) nu|hiermee|met deze kennis|samengevat|kortom|gefeliciteerd)/i,
        learnerRef: w('je|jij|jouw|jullie|u|uw'),
        certify: /\b(?:zorgt ervoor dat|betekent dat|stelt|maakt het mogelijk dat)\s+(?:je|jij|u)\b|\b(?:je|jij|u)\s+(?:bent|ben)\s+nu\s+(?:in staat|klaar)\b|\bdoor\s+(?:dit|deze)[^.]{0,60}\b(?:kun je|kunt u|ben je|bent u)\b/i,
    },
    de: {
        // "Sie" (formal you) is capitalised; lowercase "sie" is she/they and is
        // far too common to treat as a second-person reference.
        closer: /^(?:\*\*)?(?:(?:jetzt|nun) (?:kannst|können|kennst|kennen|weißt|wissen|bist|sind)|damit (?:kannst|können|bist|sind)|du (?:kannst|hast) (?:jetzt|nun)|zusammenfassend|kurz gesagt|herzlichen glückwunsch|mit diesem wissen)/i,
        learnerRef: new RegExp(`(?<!\\p{L})(?:du|dich|dir|dein\\p{L}*|euch|euer)(?!\\p{L})|(?<!\\p{L})(?:Sie|Ihnen|Ihre\\p{L}*)(?!\\p{L})`, 'u'),
    },
    fr: {
        closer: /^(?:\*\*)?(?:(?:vous|tu) (?:pouvez|peux|êtes|es|savez|sais|avez|as) (?:maintenant|désormais)|(?:maintenant|désormais),? (?:vous|tu)|grâce à (?:cela|ceci|ce)|avec (?:cela|ceci)|en résumé|pour résumer|félicitations)/i,
        learnerRef: w('vous|votre|vos|tu|te|ton|ta|tes'),
    },
    es: {
        closer: /^(?:\*\*)?(?:(?:ahora|ya) (?:puedes|puede|pueden|sabes|sabe|eres|es|está[s]?)|con (?:esto|este conocimiento)|en resumen|para resumir|resumiendo|felicidades|enhorabuena)/i,
        learnerRef: w('tú|usted|ustedes|te|ti|tu|tus|vosotros|puedes|podrás|sabes|tienes|debes|estás|eres|conoces|verás|aprendiste'),
    },
    it: {
        closer: /^(?:\*\*)?(?:(?:ora|adesso) (?:puoi|può|sai|sa|sei|è|sei in grado)|con (?:questo|ciò)|in sintesi|riassumendo|per riassumere|complimenti)/i,
        learnerRef: w('tu|ti|tuo|tua|tuoi|tue|voi|puoi|potrai|sai|saprai|hai|devi|sei|conosci|vedrai|riuscirai'),
    },
    pt: {
        closer: /^(?:\*\*)?(?:(?:agora|já) (?:você|voce|podes|pode|pod[eu]m|sabes|sabe|é|és)|com (?:isso|este conhecimento)|em resumo|resumindo|parabéns)/i,
        learnerRef: w('você|voce|vocês|voces|tu|te|teu|tua|teus|tuas|podes|sabes|tens|deves|és|estás|consegues'),
    },
    pl: {
        closer: /^(?:\*\*)?(?:(?:teraz|już) (?:mo[żz]esz|potrafisz|wiesz|umiesz)|dzięki temu|podsumowując|w skrócie|gratulacje)/i,
        learnerRef: w('ty|ciebie|tobie|twój|twoja|twoje|twoim|twojej|mo[żz]esz|wiesz|potrafisz'),
    },
    ro: {
        closer: /^(?:\*\*)?(?:acum (?:po[țt]i|pute[țt]i|[șs]tii|[șs]ti[țt]i|e[șs]ti|sunte[țt]i)|cu (?:acestea|aceste cuno[șs]tin[țt]e)|în (?:concluzie|rezumat)|pe scurt|felicitări)/i,
        learnerRef: w('tu|tău|ta|tăi|tale|voi|vostru|voastră|po[țt]i|pute[țt]i|sunte[țt]i'),
    },
    uk: {
        closer: /^(?:\*\*)?(?:тепер (?:ви|ти)|(?:ви|ти) (?:можете|можеш|знаєте|знаєш)|завдяки цьому|підсумовуючи|отже,? (?:ви|ти)|вітаємо)/iu,
        learnerRef: w('ви|вам|вас|ваш\\p{L}*|ти|тобі|тво\\p{L}+|можете|знаєте'),
    },
    ru: {
        closer: /^(?:\*\*)?(?:теперь (?:вы|ты)|(?:вы|ты) (?:можете|можешь|знаете|знаешь)|благодаря этому|подводя итог|итак,? (?:вы|ты)|поздравляем)/iu,
        learnerRef: w('вы|вам|вас|ваш\\p{L}*|ты|тебе|тво\\p{L}+|можете|знаете'),
    },
};

/** Selectable content languages (`languageCatalog.js`, which the browser imports too). */
export { LANGUAGES };

const BY_CODE = new Map(LANGUAGES.map(l => [l.code, l]));
// Read in any case ("zh-hant", "ZH-Hant"); stored and compared as the catalog writes it.
const BY_LOWER = new Map(LANGUAGES.map(l => [l.code.toLowerCase(), l]));

export function isSupportedLanguage(code) {
    return typeof code === 'string' && (code === '' || BY_CODE.has(code));
}

export function getLanguage(code) {
    return BY_LOWER.get(String(code || '').toLowerCase()) || null;
}

/**
 * Resolved language for a project, or null when unset ("follow the material").
 *
 * Cached because it is read on every lesson, question and gate call. The cache
 * is cleared when a project is updated: the value is user-editable and a stale
 * one would keep authoring in the old language.
 */
const CACHE = new Map();

export function getProjectLanguage(projectId) {
    if (projectId == null) return null;
    if (CACHE.has(projectId)) return CACHE.get(projectId);
    let lang = null;
    try {
        const row = db.prepare('SELECT content_language, learning_language FROM live_projects projects WHERE id = ?').get(projectId);
        lang = withLearning(getLanguage(row?.content_language), getLanguage(row?.learning_language));
    } catch {
        lang = null;
    }
    CACHE.set(projectId, lang);
    return lang;
}

/**
 * The course language, carrying the language the course TEACHES as `learning`
 * (`projects.learning_language`, derived at creation, never filled by the
 * learner: server/learningLanguage.js). A copy: catalog entries are shared. An
 * unset course language stays unset, and learning the course's own language is
 * no learning.
 */
export function withLearning(lang, learning) {
    if (!lang || !learning || learning.code === lang.code) return lang;
    return { ...lang, learning };
}

/**
 * The language the learner reads the INTERFACE in (`ui_language` setting). Separate from
 * a project's `content_language`. Unset means English.
 */
export function getUiLanguage() {
    try {
        const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('ui_language');
        return getLanguage(row?.value) || null;
    } catch {
        return null;
    }
}

export function invalidateProjectLanguage(projectId) {
    if (projectId == null) CACHE.clear();
    else CACHE.delete(Number(projectId));
}

export function getNodeLanguage(nodeId) {
    try {
        const row = db.prepare('SELECT project_id FROM live_nodes nodes WHERE id = ?').get(nodeId);
        return getProjectLanguage(row?.project_id);
    } catch {
        return null;
    }
}

/**
 * The instruction handed to an authoring prompt: an order when the project
 * declares a language, else the "follow the material" hint.
 */
export function languageDirective(lang) {
    if (!lang) {
        return 'Write in the same language as the topic and its Overview, and stay in that language for every word — including inside visuals. A single word from another language is a defect.';
    }
    // A course that teaches another language: "every word in Russian … worked
    // examples" would translate the Dutch the lesson exists to teach.
    if (lang.learning) {
        const l = lang.learning;
        return `This course teaches ${l.name} (${l.endonym}) to a learner who reads ${lang.name} (${lang.endonym}). Write the explanation in ${lang.name}, regardless of what language these instructions are written in: headings, instructions, the reasoning of a worked example and the labels inside visuals. Every ${l.name} word, phrase, sentence and dialogue you teach or use as an example stays in ${l.name} exactly as a native speaker writes it${scriptClause(l)}. Never translate it into ${lang.name} in its place: its ${lang.name} meaning goes beside it. Do not write the explanation itself in ${l.name}, and never switch language part-way.`;
    }
    return `Write EVERY word in ${lang.name} (${lang.endonym}) — this project is studied in ${lang.name}, regardless of what language these instructions are written in. That includes headings, worked examples, labels inside visuals, and the explanation. Established technical terms and proper nouns keep their standard form in the field; everything else is ${lang.name}. Do not translate the topic title back into English, and never switch language part-way.`;
}

const SCRIPT_WORDS = { Kana: 'kana', Hangul: 'Hangul', Cyrillic: 'Cyrillic', Arabic: 'Arabic script', Hebrew: 'Hebrew script', Devanagari: 'Devanagari', Thai: 'Thai script' };

/** ", written in kana and kanji — never only in Latin letters …" for a language with its own script. */
function scriptClause(l) {
    if (!l.scripts?.length) return '';
    const words = l.scripts.map(s => (s === 'Han' ? (l.code === 'ja' ? 'kanji' : 'Chinese characters') : SCRIPT_WORDS[s] || s));
    return `, written in ${words.join(' and ')} — never only in Latin letters (a romanisation may go beside it)`;
}

/**
 * For the prompts that write TITLES and descriptions: what the learned language
 * does in a heading. '' for a course that teaches no language.
 */
export function learnedWordsRule(lang) {
    const l = lang?.learning;
    if (!l) return '';
    return ` This course teaches ${l.name} (${l.endonym}): a ${l.name} word, phrase or grammar form named in a title or description stays in ${l.name}.`;
}

/** Same directive, phrased for a grader/checker rather than an author. */
export function languageDirectiveForResponse(lang) {
    if (!lang) return 'Reply in the same language as the material you were given.';
    return `Reply in ${lang.name} (${lang.endonym}).`;
}

/** Scripts this language legitimately writes in — and the language it teaches. */
export function nativeScripts(lang) {
    return new Set([...(lang?.scripts || []), ...(lang?.learning?.scripts || [])]);
}

export function closerPatterns(lang) {
    return (lang && CLOSERS[lang.code]) || null;
}

/**
 * High-frequency English function words that detect a lesson that drifted back
 * into English. No other gate sees it: the text is in the SAME script, so the
 * script check passes it.
 *
 * Words that collide with other catalog languages are absent: "of"/"was"
 * (Dutch), "are" (Romanian), "but" (French), "will" (German), "is"
 * (Dutch/German), "in"/"to"/"no".
 */
const ENGLISH_MARKERS = new Set([
    'the', 'and', 'that', 'with', 'this', 'which', 'from', 'when', 'for', 'you',
    'your', 'they', 'have', 'has', 'been', 'not', 'can', 'would', 'should',
    'there', 'these', 'than', 'then', 'into', 'more', 'also', 'about', 'because',
    'between', 'each', 'other', 'through', 'first', 'both', 'such', 'only',
    'very', 'most', 'while', 'where', 'after', 'before', 'same', 'them', 'what',
]);

const MIN_DRIFT_WORDS = 60;
const DRIFT_RATIO = 0.08;

/**
 * Strip what is legitimately English in a non-English lesson (code,
 * identifiers, formulas, visual specs) so only prose is measured.
 */
function proseOnly(text) {
    return String(text || '')
        .replace(/^```[\s\S]*?^```/gm, ' ')   // fenced blocks: code, drills, visual specs
        .replace(/`[^`\n]*`/g, ' ')           // inline code
        .replace(/\$\$[\s\S]*?\$\$/g, ' ')    // display math
        .replace(/\$[^$\n]*\$/g, ' ')         // inline math
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'); // link targets, keep the label
}

/**
 * Fraction of prose word tokens that are English function words; 0 for a sample
 * too short to judge.
 */
export function englishDriftRatio(text) {
    const words = proseOnly(text).toLowerCase().match(/\p{L}+/gu) || [];
    if (words.length < MIN_DRIFT_WORDS) return 0;
    let hits = 0;
    for (const word of words) if (ENGLISH_MARKERS.has(word)) hits++;
    return hits / words.length;
}

/**
 * True when a lesson declared to be in `lang` reads as English instead. Not
 * asked of a course that TEACHES English: its examples are English sentences,
 * and the function words this counts are what they are made of.
 */
export function driftedToEnglish(text, lang) {
    if (!lang || lang.code === 'en' || lang.learning?.code === 'en') return false;
    return englishDriftRatio(text) >= DRIFT_RATIO;
}
