/**
 * Which interface file a language tag asks for, the same on both sides: the
 * page (src/i18n `detectLanguage`), the server's own pages and setting names
 * (clientError.js, settingsSearch.js) and the course-language signals
 * (creationLanguage.js). No imports, so the browser loads it as it is;
 * `public/lang-boot.js` repeats the rule because it runs before any module.
 *
 * Its language part (`pt-BR` reads `pt`), except that Chinese has a file per
 * script: a tag that names the script decides (`zh-Hant-HK`, `zh-Hans-TW`),
 * else the region does. Taiwan, Hong Kong and Macau write Traditional
 * characters, so `zh-TW`, `zh-HK` and `zh-MO` read `zh-Hant`; `zh`, `zh-CN`
 * and `zh-SG` read `zh`. `iw`, the code older browsers still send for
 * Hebrew, reads `he`.
 *
 * @param {unknown} tag
 * @returns {string} a lower-case language code, or `zh-Hant`
 */
export function interfaceCodeOf(tag) {
    // What follows a one-letter subtag is an extension or private (`zh-Hans-x-hant`): no script, no region.
    const parts = String(tag || '').trim().toLowerCase().split(/[-_]/)
        .filter((p, i, all) => !all.slice(1, i + 1).some((q) => q.length === 1));
    const base = parts[0];
    if (base === 'iw') return 'he';
    if (base !== 'zh') return base;
    if (parts.includes('hant')) return 'zh-Hant';
    if (parts.includes('hans')) return 'zh';
    return parts.some((p) => p === 'tw' || p === 'hk' || p === 'mo') ? 'zh-Hant' : 'zh';
}
