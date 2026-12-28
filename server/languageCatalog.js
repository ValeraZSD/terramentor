/**
 * The content languages a course can be written in. No database, so the browser
 * imports it too (via `learningLanguage.js`); `language.js` re-exports it.
 *
 * `scripts` lists the writing systems a lesson in this language may use. The
 * catalog is wider than `CLOSERS` on purpose: a language needs no closer regex
 * to be studied.
 */
export const LANGUAGES = [
    { code: 'en', name: 'English', endonym: 'English', scripts: [] },
    { code: 'nl', name: 'Dutch', endonym: 'Nederlands', scripts: [] },
    { code: 'de', name: 'German', endonym: 'Deutsch', scripts: [] },
    { code: 'fr', name: 'French', endonym: 'Français', scripts: [] },
    { code: 'es', name: 'Spanish', endonym: 'Español', scripts: [] },
    { code: 'it', name: 'Italian', endonym: 'Italiano', scripts: [] },
    { code: 'pt', name: 'Portuguese', endonym: 'Português', scripts: [] },
    { code: 'pl', name: 'Polish', endonym: 'Polski', scripts: [] },
    { code: 'ro', name: 'Romanian', endonym: 'Română', scripts: [] },
    { code: 'uk', name: 'Ukrainian', endonym: 'Українська', scripts: ['Cyrillic'] },
    { code: 'ru', name: 'Russian', endonym: 'Русский', scripts: ['Cyrillic'] },
    { code: 'cs', name: 'Czech', endonym: 'Čeština', scripts: [] },
    { code: 'sv', name: 'Swedish', endonym: 'Svenska', scripts: [] },
    { code: 'da', name: 'Danish', endonym: 'Dansk', scripts: [] },
    { code: 'nb', name: 'Norwegian', endonym: 'Norsk', scripts: [] },
    { code: 'fi', name: 'Finnish', endonym: 'Suomi', scripts: [] },
    { code: 'hu', name: 'Hungarian', endonym: 'Magyar', scripts: [] },
    { code: 'el', name: 'Greek', endonym: 'Ελληνικά', scripts: [] },
    { code: 'tr', name: 'Turkish', endonym: 'Türkçe', scripts: [] },
    { code: 'bg', name: 'Bulgarian', endonym: 'Български', scripts: ['Cyrillic'] },
    { code: 'sr', name: 'Serbian', endonym: 'Српски', scripts: ['Cyrillic'] },
    { code: 'ja', name: 'Japanese', endonym: '日本語', scripts: ['Kana', 'Han'] },
    // Chinese has two written forms, each its own course language: a prompt
    // names the script ("Chinese (简体中文)"), or a Taiwanese learner's lessons
    // come back in Simplified characters.
    { code: 'zh', name: 'Chinese', endonym: '简体中文', scripts: ['Han'] },
    { code: 'zh-Hant', name: 'Traditional Chinese', endonym: '繁體中文', scripts: ['Han'] },
    { code: 'ko', name: 'Korean', endonym: '한국어', scripts: ['Hangul'] },
    { code: 'ar', name: 'Arabic', endonym: 'العربية', scripts: ['Arabic'] },
    { code: 'he', name: 'Hebrew', endonym: 'עברית', scripts: ['Hebrew'] },
    { code: 'hi', name: 'Hindi', endonym: 'हिन्दी', scripts: ['Devanagari'] },
    { code: 'fa', name: 'Persian', endonym: 'فارسی', scripts: ['Arabic'] },
    { code: 'th', name: 'Thai', endonym: 'ไทย', scripts: ['Thai'] },
    { code: 'vi', name: 'Vietnamese', endonym: 'Tiếng Việt', scripts: [] },
    { code: 'id', name: 'Indonesian', endonym: 'Bahasa Indonesia', scripts: [] },
];

/**
 * The catalog's language for a name or code somebody wrote ("nl", "Dutch",
 * "Nederlands", "nl (Dutch)", "en-GB"), or null.
 * @param {unknown} raw
 */
export function readLanguage(raw) {
    const said = String(raw ?? '').trim().toLowerCase();
    if (!said) return null;
    const tries = [said, said.replace(/\s*\(.*$/, ''), said.replace(/^([a-z]{2})[-_].*$/, '$1')];
    for (const one of tries) {
        const code = one === 'no' ? 'nb' : one;
        const found = LANGUAGES.find(l => [l.code, l.name.toLowerCase(), l.endonym.toLowerCase()].includes(code));
        if (found) return found;
    }
    return null;
}
