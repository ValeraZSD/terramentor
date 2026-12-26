/**
 * A sign stays on the line of the number or word it belongs to.
 *
 * Several languages write a space before "%", and French one before "?", "!",
 * ";", ":" and "»" and one after "«". Translators type an ordinary space, where
 * a line may break: on a phone a line then began with "%" or "?". The files in
 * `src/locales` keep what was typed, and it becomes a no-break space as they
 * are read, by the app and by the server. A "%" with a number after it is
 * Turkish and belongs to that one.
 * @param {string} text
 * @param {string} language
 * @returns {string}
 */
export function signsStay(text, language) {
    const kept = text.replace(/ %(?![\d{])/g, '\xa0%');
    return language === 'fr' ? kept.replace(/ (?=[?!;:»])/g, '\xa0').replace(/« /g, '«\xa0') : kept;
}
