// Language boot. The interface language is applied once its locale file has
// loaded (`src/i18n/index.ts`), and the first render waits for it, so while the
// page loads the root is empty and the only language the page states is
// index.html's `lang`. A browser decides there whether to offer a translation:
// with `lang="en"` Edge offered to translate a Russian welcome screen "from
// English". This sets `lang` to the language the app is about to show, before
// anything loads, by the same rule `detectLanguage` uses: the language this
// device showed last, else the first of the browser's languages the app has,
// else English. `src/i18n/index.ts` still sets it again, and owns it after.
//
// A file, not an inline <script>, for the reason theme-boot.js gives: the
// script-src policy runs only scripts the app serves. The list below must name
// the same codes as LANGUAGES in src/i18n/index.ts (tools/i18n-gates.mjs).
// It sets `dir` too: the splash and the first frame of an Arabic, Persian or Hebrew interface
// are laid out right to left from the start, not flipped once React mounts.
// A browser tag maps to a file as `interfaceCodeOf` does: Chinese by script, else region.
(function () {
    var SUPPORTED = ['en', 'ar', 'cs', 'de', 'es', 'fa', 'fr', 'he', 'hi', 'id', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'ro', 'ru', 'sv', 'th', 'tr', 'uk', 'vi', 'zh', 'zh-Hant'];
    var RTL = ['ar', 'fa', 'he'];
    function codeOf(tag) {
        var parts = String(tag || '').trim().toLowerCase().split(/[-_]/);
        if (parts[0] === 'iw') return 'he';
        if (parts[0] !== 'zh') return parts[0];
        // An extension or private part (zh-Hans-x-hant) names no script and no region.
        for (var i = 1; i < parts.length; i++) if (parts[i].length === 1) parts.length = i;
        if (parts.indexOf('hant') >= 0) return 'zh-Hant';
        if (parts.indexOf('hans') >= 0) return 'zh';
        return parts.indexOf('tw') >= 0 || parts.indexOf('hk') >= 0 || parts.indexOf('mo') >= 0 ? 'zh-Hant' : 'zh';
    }
    try {
        var pick = null;
        var cached = null;
        try { cached = localStorage.getItem('terramentor-lang'); } catch (e) { /* private mode */ }
        if (cached && cached !== 'auto' && SUPPORTED.indexOf(cached) >= 0) pick = cached;
        if (!pick) {
            var tags = navigator.languages || [navigator.language];
            for (var i = 0; i < tags.length && !pick; i++) {
                var code = codeOf(tags[i]);
                if (SUPPORTED.indexOf(code) >= 0) pick = code;
            }
        }
        document.documentElement.lang = pick || 'en';
        document.documentElement.dir = RTL.indexOf(pick) >= 0 ? 'rtl' : 'ltr';
    } catch (e) { /* keep index.html's lang */ }
})();
