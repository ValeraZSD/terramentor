/**
 * In which language a NEW course is written, decided the same way on both
 * sides: the creation route runs it, and the New course dialog runs it too so
 * its "Automatic" option can say what Automatic will pick. No database, no
 * model (moved out of projectIdentity.js, which re-exports it).
 *
 * `content_language` arrives as '' whenever the learner leaves the form's
 * "Automatic" choice alone, and on a project that does not exist yet there is
 * no material to follow. A creation prompt with no language at all would give
 * a learner who reads the app and wrote the description in one language an
 * English Overview. `resolveCreationLanguage` turns the absence into a
 * definite answer: an explicit choice, else the LEARNER's language — what
 * they wrote, the app language, the browser's, their profile's — and the
 * files' only when their words name it or nothing at all says who they are.
 * Signals that disagree are left to the identity call (projectIdentity.js).
 * The caller persists the result, so every later pass (phases, lessons,
 * questions, cards) reads the same declaration.
 */
import { LANGUAGES } from './languageCatalog.js';
import { findLearningLanguage } from './learningLanguage.js';
import { interfaceCodeOf } from './interfaceCode.js';

// Keyed in lower case: a code is read in any case ("zh-hant"), answered as the catalog writes it.
const BY_CODE = new Map(LANGUAGES.map(l => [l.code.toLowerCase(), l]));

/**
 * The catalog entry for a code, or null — what `language.js` getLanguage returns, without its database.
 * @param {unknown} code
 */
export function catalogLanguage(code) {
    return BY_CODE.get(String(code || '').toLowerCase()) || null;
}

/** Common characters each written form of Chinese has and the other does not
 *  (这/這, 学/學 …), pair for pair: which ones a text uses says which form it is. */
const SIMPLIFIED_ONLY = /[这们个为时学习题对开关设选项发现进还书课让说过会点击复录载显经总从动问间无应么来国语实务样边头长门见风气电车马鸟鱼东华级读写译历线数体网机论统计图词汉医药业产义资组结构积软讯识护营环乐练测试验]/gu;
const TRADITIONAL_ONLY = /[這們個為時學習題對開關設選項發現進還書課讓說過會點擊復錄載顯經總從動問間無應麼來國語實務樣邊頭長門見風氣電車馬鳥魚東華級讀寫譯歷線數體網機論統計圖詞漢醫藥業產義資組結構積軟訊識護營環樂練測試驗]/gu;

/** Function words and diacritics that separate the Latin-script catalog
 *  languages well enough for a sentence. Short lists on purpose: the aim is to
 *  recognise "what language is this learner typing", not to classify a corpus,
 *  and an inconclusive answer simply defers to the interface language. */
const LATIN_WORDS = {
    en: 'the and to of for with is are want learn how from my about basics introduction this that your you can from into new course beginner',
    // "je" is French too, so a Dutch text full of "je" (you) is decided by
    // the words that are Dutch alone.
    nl: 'het een ik wil leren voor met niet naar mijn zijn deze dit ook graag nieuwe ben je jij hij zij wij van wat hoe maar dat bij uit geen waar omdat heeft hebben heb hebt zich elkaar wordt worden kunnen kunt zou moet nog op',
    de: 'der die das und ich will lernen wie nicht mit für ein eine mein zu ist sind auch über von den dem',
    fr: 'le la les des une et je veux apprendre pour avec pas mon ma est sont comment dans sur du au aux débutant',
    es: 'el los las una quiero aprender para con mi es son cómo como sobre del al que por',
    it: 'il gli una voglio imparare per con mio mia è sono come nel sulla della del che non',
    pt: 'os uma quero aprender para com meu minha é são como no na sobre do da que não você',
    pl: 'jest są chcę chce nauczyć uczyć się jak dla mój moja nie oraz podstawy',
    ro: 'și să cu pentru vreau învăț este sunt cum despre mea meu nu din',
    cs: 'chci se naučit jak pro je jsou není moje můj základy',
    sv: 'och att jag vill lära för med är inte ett hur om',
    da: 'og at jeg vil lære for med er ikke et hvordan om',
    tr: 've bir için ile ben istiyorum öğrenmek nasıl değil bu',
    id: 'saya ingin belajar dan yang untuk dengan ini itu tidak dari cara dasar bagaimana adalah tentang',
    // Vietnamese is decided mostly by its letters below; these are the
    // syllables a goal sentence is made of.
    vi: 'tôi muốn học và của cho với là không những các một này cách cơ bản về',
};
export const LATIN_SETS = Object.fromEntries(
    Object.entries(LATIN_WORDS).map(([code, words]) => [code, new Set(words.split(/\s+/))]),
);
/** Letters that all but name their language. Each occurrence is worth two words.
 *  @type {Record<string, RegExp>} */
const LATIN_LETTERS = {
    pl: /[ąęłńśźż]/g,
    ro: /[ășşțţ]/g,
    es: /[ñ¿¡]/g,
    de: /[ß]/g,
    fr: /[çœ]/g,
    pt: /[ãõ]/g,
    cs: /[ěřů]/g,
    tr: /[ğı]/g,
    // ơ ư, and the stacked tone-marked vowels (Latin Extended Additional,
    // U+1EA0 to U+1EF9) only Vietnamese writes. Not ă: Romanian writes it too;
    // not đ: Croatian, Bosnian and Serbian in Latin write it ("međunarodni").
    vi: /[ơưẠ-ỹ]/g,
};

/** @param {string} text @param {RegExp} re */
const count = (text, re) => (text.match(re) || []).length;

/**
 * The language a piece of text is written in, as a catalog code, or null when it
 * cannot be said with confidence ("Python", "Excel 2024", two words of anything).
 *
 * Non-Latin scripts decide on the script (Cyrillic splits Russian / Ukrainian /
 * Serbian on the letters only one of them has; an ambiguous Cyrillic text takes
 * the `hint` when that is itself a Cyrillic language, else Russian). Latin text
 * needs at least two function-word hits and a lead over the runner-up.
 *
 * @param {unknown} text @param {{ code: string } | null} [hint]
 * @returns {string | null}
 */
export function detectWrittenLanguage(text, hint = null) {
    // NFC: a decomposed "ế" (e + two marks) splits the word and misses the
    // Vietnamese letters below.
    const s = String(text || '').normalize('NFC').toLowerCase();
    const letters = s.match(/\p{L}/gu) || [];
    if (letters.length < 4) return null;

    // Letters only, as `letters` counts: Thai, Arabic or Devanagari digits
    // in an English title ("Math ๑๒๓๔") are no sign of the language.
    const n = {
        cyr: count(s, /(?=\p{L})[Ѐ-ӿ]/gu),
        kana: count(s, /(?=\p{L})[぀-ヿ]/gu),
        han: count(s, /(?=\p{L})[一-鿿㐀-䶿]/gu),
        hangul: count(s, /(?=\p{L})[가-힯]/gu),
        arabic: count(s, /(?=\p{L})[؀-ۿ]/gu),
        hebrew: count(s, /(?=\p{L})[֐-׿]/gu),
        deva: count(s, /(?=\p{L})[ऀ-ॿ]/gu),
        greek: count(s, /(?=\p{L})[Ͱ-Ͽ]/gu),
        thai: count(s, /(?=\p{L})[฀-๿]/gu),
    };
    const total = letters.length;
    const dominant = Object.entries(n).sort((a, b) => b[1] - a[1])[0];
    if (dominant[1] >= Math.max(2, total * 0.4)) {
        switch (dominant[0]) {
            case 'cyr': {
                if (/[іїєґ]/.test(s) && !/[ыэё]/.test(s)) return 'uk';
                if (/[ђћљњџ]/.test(s)) return 'sr';
                if (/[ыэё]/.test(s)) return 'ru';
                const h = hint?.code;
                return h === 'uk' || h === 'bg' || h === 'sr' ? h : 'ru';
            }
            case 'kana': return 'ja';
            case 'han': {
                if (n.kana > 0 || hint?.code === 'ja') return 'ja';
                // Simplified or Traditional by the characters only one writes;
                // a text with neither ("中文") takes the hint, as Cyrillic does.
                const simplified = count(s, SIMPLIFIED_ONLY);
                const traditional = count(s, TRADITIONAL_ONLY);
                if (simplified !== traditional) return traditional > simplified ? 'zh-Hant' : 'zh';
                return hint?.code === 'zh-Hant' ? 'zh-Hant' : 'zh';
            }
            case 'hangul': return 'ko';
            // Persian writes the Arabic script with letters of its own (پ چ ژ گ,
            // and its own forms of yeh and kaf), Arabic with ة ي ك ى. A text with
            // neither ("سلام بر همه") takes the hint, as Cyrillic does.
            case 'arabic': {
                const fa = count(s, /[پچژگیک]/g);
                const ar = count(s, /[ةيكى]/g);
                if (fa !== ar) return fa > ar ? 'fa' : 'ar';
                return hint?.code === 'fa' ? 'fa' : 'ar';
            }
            case 'hebrew': return 'he';
            case 'deva': return 'hi';
            case 'greek': return 'el';
            case 'thai': return 'th';
        }
    }

    const words = s.match(/\p{L}+/gu) || [];
    /** @type {[string, number][]} */
    const scores = [];
    // Slovak shares Czech's function words ("je", "pre") but writes ô ĺ ľ ŕ,
    // which Czech never does: such a text is not Czech, and Slovak is not in
    // the catalog to claim it.
    const slovak = /[ôĺľŕ]/u.test(s);
    for (const [code, set] of Object.entries(LATIN_SETS)) {
        if (code === 'cs' && slovak) continue;
        let score = 0;
        for (const w of words) if (set.has(w)) score += 1;
        const re = LATIN_LETTERS[code];
        if (re) score += 2 * count(s, re);
        if (score > 0) scores.push([code, score]);
    }
    scores.sort((a, b) => b[1] - a[1]);
    if (!scores.length || scores[0][1] < 2) return null;
    if (scores[1] && scores[0][1] - scores[1][1] < 1) return null;
    return scores[0][0];
}

/** The languages of an Accept-Language header that the catalog knows, most
 *  preferred first, each once. The dialog hands it `navigator.languages`, which
 *  is what the browser sends.
 *  @param {unknown} header */
export function languagesFromAcceptHeader(header) {
    const parts = String(header || '').split(',')
        .map(p => {
            const [tag, ...params] = p.trim().split(';');
            const q = params.map(x => x.trim()).find(x => x.startsWith('q='));
            return { tag: tag.trim().toLowerCase(), q: q ? Number(q.slice(2)) || 0 : 1 };
        })
        .filter(p => p.tag && p.tag !== '*')
        .sort((a, b) => b.q - a.q);
    /** @type {CatalogLanguage[]} */
    const out = [];
    for (const { tag } of parts) {
        // zh-TW and zh-Hant read Traditional Chinese, iw Hebrew (`interfaceCode.js`).
        const base = interfaceCodeOf(tag);
        const lang = catalogLanguage(base === 'no' ? 'nb' : base);
        if (lang && !out.includes(lang)) out.push(lang);
    }
    return out;
}

/**
 * The first language of an Accept-Language header that the catalog knows.
 * @param {unknown} header
 */
export function languageFromAcceptHeader(header) {
    return languagesFromAcceptHeader(header)[0] || null;
}

/**
 * The name as the LEARNER typed it, or '' when it is one of their files' own
 * titles: the dialog fills the Name field from a file, and a Dutch book's title
 * says which language the book is in, not which one its reader writes.
 * @param {unknown} name @param {unknown[]} [fileTitles]
 */
export function typedName(name, fileTitles = []) {
    /** @param {unknown} s */
    const norm = (s) => String(s || '').trim().toLowerCase();
    const n = norm(name);
    return n && fileTitles.some(t => norm(t) === n) ? '' : String(name || '');
}

/** How much of the profile is read for its language: enough for a paragraph. */
const PROFILE_SAMPLE_CHARS = 4000;

/**
 * The content language a NEW AI project is created in, with where it came from.
 *
 *   explicit  the learner picked one in the form
 *   written   the language the description (else the name) is written in
 *   interface the app's own language, which the learner reads for hours
 *   profile   the language the learner's profile is written in
 *   files     the language the learner's files are written in, when the
 *             learner's words name it, or nothing says who the learner is
 *   default   English
 *
 * The result is always a catalog language, so it can be stored and handed to
 * every prompt as-is. The files arrive as `sourceSample` (their text, on the
 * server) or as `filesLanguage` (a code the server already read off them, in
 * the dialog).
 *
 * `learning` is the code of the language the name or goal says the course
 * TEACHES (learningLanguage.js), or null. Such a course is not explained in
 * the language it teaches: "Learn Dutch" over a Dutch book would otherwise be
 * explained in the book's Dutch, and "I want to learn English…" typed in
 * English in the English being learned. So the written, profile and files'
 * signals skip it; the app's and the browser's may still be it, because the
 * learner reads the app in it.
 *
 * WHOSE LANGUAGE. A course on Automatic is explained in the learner's own
 * language, and four things say which that is, strongest first: what they
 * typed, the app language they CHOSE (`appLanguage`, null while it follows
 * the browser), their browser's (`browserLanguages`, its first one — heard
 * only while the app follows it, since choosing an app language says they
 * read it), and the language their profile is written in (`profile`,
 * Settings → About you) — last, because a profile is often written in
 * English by habit. Files say what is being studied, not who studies it, so
 * a textbook in one language read by a speaker of another is explained in the
 * reader's. A subject can be taken IN the files' language (a class or an exam
 * in it), but only the learner's own words can say so:
 * the files' language is a candidate only when the name or goal names it.
 * (A model asked to judge that from the files alone often chose the files'
 * language over the app language the learner had chosen.)
 *
 * When these name more than one language, `candidates` lists them strongest
 * first, each with the signals that named it, for the identity call to
 * choose from (projectIdentity.js), and `code` is the strongest, which is
 * what the course gets if no answer comes. One language: `candidates` is
 * empty and `code` is it. None at all: the files' language, else English.
 *
 * `uiLanguage` is the language the app is shown in (the chosen one, else the
 * browser's first). A caller that knows the two apart passes `appLanguage`
 * and `browserLanguages`; one that passes only `uiLanguage` gets it as the
 * app's language.
 *
 * @typedef {{ code: string, name: string, endonym: string, scripts: string[] }} CatalogLanguage
 * @typedef {'typed' | 'profile' | 'app' | 'browser' | 'files'} LanguageSignal
 * @typedef {'explicit' | 'written' | 'files' | 'interface' | 'profile' | 'default'} LanguageSource
 * @typedef {{ code: string, lang: CatalogLanguage, signals: LanguageSignal[] }} LanguageCandidate
 * @param {{ explicit?: string, name?: string, description?: string, sourceSample?: string,
 *     filesLanguage?: string | null, uiLanguage?: CatalogLanguage | null, learning?: string | null,
 *     appLanguage?: CatalogLanguage | null, browserLanguages?: CatalogLanguage[], profile?: string }} [options]
 * @returns {{ code: string, lang: CatalogLanguage,
 *     source: LanguageSource, candidates: LanguageCandidate[],
 *     signals: { typed: string|null, profile: string|null, app: string|null, browser: string[], files: string|null } }}
 */
export function resolveCreationLanguage({
    explicit = '', name = '', description = '', sourceSample = '', filesLanguage = null, uiLanguage = null, learning = null,
    appLanguage = undefined, browserLanguages = [], profile = '',
} = {}) {
    const app = appLanguage === undefined ? uiLanguage : appLanguage;
    const browser = (browserLanguages || []).filter(Boolean);
    const shown = uiLanguage || app || browser[0] || null;
    /** @param {string | null | undefined} code */
    const other = (code) => (code && code !== learning ? code : null);
    const typed = other(detectWrittenLanguage(description, shown)) || other(detectWrittenLanguage(name, shown));
    const files = sourceSample ? other(detectWrittenLanguage(sourceSample, shown)) : other(filesLanguage);
    const profileCode = other(detectWrittenLanguage(String(profile || '').slice(0, PROFILE_SAMPLE_CHARS), shown));
    const signals = { typed, profile: profileCode, app: app?.code || null, browser: browser.slice(0, 3).map(l => l.code), files };
    /** @param {string} code a catalog code @param {LanguageSource} source @param {LanguageCandidate[]} [candidates] */
    const answer = (code, source, candidates = []) => {
        const lang = /** @type {CatalogLanguage} */ (catalogLanguage(code));
        return { code: lang.code, lang, source, candidates, signals };
    };

    if (explicit && catalogLanguage(explicit)) return answer(explicit, 'explicit');

    /** @type {LanguageCandidate[]} */
    const ranked = [];
    // The browser speaks only while the app follows it: an app language the
    // learner chose says they read it, whatever the browser asks for.
    const browserCode = app ? null : browser[0]?.code;
    // The files' language, only when the learner's own words name it.
    const filesNamed = files && findLearningLanguage({ name, description }).mentioned.includes(files) ? files : null;
    /** @type {[LanguageSignal, string | null | undefined][]} */
    const heard = [['typed', typed], ['app', app?.code], ['browser', browserCode], ['profile', profileCode], ['files', filesNamed]];
    for (const [signal, code] of heard) {
        const lang = code ? catalogLanguage(code) : null;
        if (!code || !lang) continue;
        const had = ranked.find(c => c.code === code);
        if (had) had.signals.push(signal);
        else ranked.push({ code, lang, signals: [signal] });
    }
    const candidates = ranked.length > 1 ? ranked : [];
    const [top] = ranked;
    if (top) return answer(top.code, SOURCE_OF[top.signals[0]], candidates);
    if (files) return answer(files, 'files');
    return answer('en', 'default');
}
/** @type {Record<LanguageSignal, LanguageSource>} */
const SOURCE_OF = { typed: 'written', app: 'interface', browser: 'interface', profile: 'profile', files: 'files' };
