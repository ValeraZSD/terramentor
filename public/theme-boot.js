// Theme boot. The real theme lives in the server's settings table, which the
// store only reads AFTER the first paint, so without this the app starts light
// on every reload. That is not merely a flash: `VisualBlock` bakes the
// light/dark palette into an AI visual's SVG at render time, so a chart that
// rendered during that window stayed dark-on-dark until it was remounted. The
// store mirrors the resolved theme + accent here on every change; this replays
// it synchronously before anything renders. Server settings remain the source
// of truth and overwrite this cache a moment later.
//
// A file, not an inline <script> in index.html: a script-src policy without
// 'unsafe-inline' runs only scripts the app serves, and this one has to run
// before the first paint, so it is a plain (classic, blocking) script in the
// head. It is served from `public/` unhashed, with `no-cache` like index.html,
// so a new build's copy is picked up on the next load.
(function () {
    try {
        var root = document.documentElement;
        var mq = function (q) { return !!(window.matchMedia && window.matchMedia(q).matches); };
        var still = mq('(prefers-reduced-motion: reduce)');
        // For the few styles that differ inside the phone app (src/index.css),
        // and the mark that stands there until the first screen does
        // (`revealFirstScreen` in src/utils/screenSwap.ts takes it away).
        if (window.Capacitor) {
            root.setAttribute('data-phone-app', '');
            root.setAttribute('data-starting', '');
        }
        // Settings → Accessibility: motion and text spacing, as attributes
        // the stylesheet reads (`src/utils/accessibility.ts` writes this
        // cache and owns the attributes). Motion that follows the system is
        // resolved here, so an animation never starts on the first frame of
        // a load that should have none.
        // The system's answer lands first: it holds when the cache cannot be read.
        root.setAttribute('data-motion', still ? 'reduce' : 'full');
        try {
            var a = JSON.parse(localStorage.getItem('terramentor-a11y') || '{}');
            var motion = a.motion === 'reduce' || a.motion === 'full' ? a.motion
                : (still ? 'reduce' : 'full');
            still = motion === 'reduce';
            root.setAttribute('data-motion', motion);
            if (a.letterSpacing && a.letterSpacing !== 'normal') root.setAttribute('data-letter-spacing', a.letterSpacing);
            if (a.wordSpacing && a.wordSpacing !== 'normal') root.setAttribute('data-word-spacing', a.wordSpacing);
            if (a.lineSpacing && a.lineSpacing !== 'normal') root.setAttribute('data-line-spacing', a.lineSpacing);
            if (a.largerUi === true) root.setAttribute('data-larger-ui', '');
        } catch (e) { /* no cache: the stylesheet's defaults */ }
        // The app's first open in a browser tab starts from an empty page,
        // white or near-black, and eases from that to the page's own colour
        // (index.html's styles). A later load in the same tab (a reload, a
        // return from a sign-in), an installed app and the phone app, whose
        // splash is the page's colour, start on it: easing those would be a flash. The tab
        // keeps the mark; the referrer cannot say it, the server sends none.
        // A tab from before the mark existed still says "reload".
        try {
            var nav = performance.getEntriesByType('navigation')[0];
            var fresh = nav.type === 'navigate' && !sessionStorage.getItem('terramentor:opened');
            sessionStorage.setItem('terramentor:opened', '1');
            if (fresh && !still && !window.Capacitor && mq('(display-mode: browser)')) root.setAttribute('data-opening', '');
        } catch (e) { /* the tab cannot remember: no easing */ }
        var t = null;
        try { t = JSON.parse(localStorage.getItem('terramentor-theme')); } catch (e) { /* no storage, or a damaged cache */ }
        t = t || {};
        // A device's first visit: no mode is cached, and an app with no theme
        // chosen follows the system (store.ts), so a dark phone starts dark.
        // The surface is the untinted dark header.
        if (t.theme !== 'light' && t.theme !== 'dark') {
            var dark = mq('(prefers-color-scheme: dark)');
            t = { theme: dark ? 'dark' : 'light', themeSurface: dark ? '#292929' : '#ffffff', uiScale: t.uiScale, iconHref: t.iconHref };
        }
        // A theme that follows the system paints the mode the system asks
        // for on THIS load; the store cached both modes for that reason.
        if (t.themeChoice === 'system' && t.otherVars) {
            var wanted = mq('(prefers-color-scheme: dark)') ? 'dark' : 'light';
            if (wanted !== t.theme) {
                t.theme = wanted;
                t.themeVars = t.otherVars;
                t.themeSurface = t.otherSurface;
                if (t.otherAccentFgRgb) t.accentFgRgb = t.otherAccentFgRgb;
                t.pagePattern = t.otherPagePattern;
                t.pageVeilNarrow = t.otherPageVeilNarrow;
                t.pageVeilLane = t.otherPageVeilLane;
            }
        }
        if (t.theme) {
            root.classList.toggle('dark', t.theme === 'dark');
            root.setAttribute('data-theme', t.theme);
        }
        // The surfaces themselves. The theme is no longer four named
        // blocks in a stylesheet — it is twelve variables generated
        // from the mode and a tint (`src/utils/themeRamp.ts`), and this
        // script runs before any module is parsed, so it cannot call
        // the generator. The store caches the COMPUTED values here for
        // exactly that reason; without them the first paint is the
        // untinted ramp and the whole app re-colours a frame later.
        if (t.themeVars) {
            for (var name in t.themeVars) {
                if (name.indexOf('--c-') === 0) root.style.setProperty(name, t.themeVars[name]);
            }
        }
        // UI scale is on the root font size, so it must land before the
        // first paint too: applied afterwards it re-lays out the whole
        // app in front of the user on every load.
        if (t.uiScale) root.style.fontSize = ((16 * t.uiScale) / 100) + 'px';
        // The page pattern (Settings → General → Appearance → Background) is
        // drawn in the page's colour, so it is cached computed, like the
        // surfaces, and lands with them; `src/utils/pagePattern.ts` makes it.
        // Only the shapes the store writes: an inline SVG, or Your photo's
        // address on this server (`pagePhotoUrl`), and a plain name.
        var photoUrl = /^url\("(\/api\/page-photo\/[a-f0-9]{64}\/[a-z]+\?[a-z0-9=&-]*)"\)$/.exec(t.pagePattern || '');
        if (typeof t.pagePattern === 'string' && (photoUrl || /^url\("data:image\/svg\+xml,[^"]*"\)$/.test(t.pagePattern))
            && /^[a-z]+$/.test(t.pagePatternId)) {
            root.style.setProperty('--page-pattern', t.pagePattern);
            if (photoUrl) {
                // Strength: the share of the photo the page colour hides.
                if (typeof t.pagePhotoHide === 'number' && t.pagePhotoHide >= 0 && t.pagePhotoHide <= 1) {
                    root.style.setProperty('--page-photo-hide', String(t.pagePhotoHide));
                }
                // Asked for now, while the app's code loads, so the photo is
                // there when the first screen is (the browser keeps it for good).
                new Image().src = photoUrl[1];
            }
            if (typeof t.pageVeilNarrow === 'number' && t.pageVeilNarrow >= 0 && t.pageVeilNarrow <= 1) {
                root.style.setProperty('--page-veil-narrow', String(t.pageVeilNarrow));
            }
            // Size and Spacing: the tile's side in rem (store.ts `patternTileRem`).
            if (typeof t.pagePatternTileRem === 'number' && t.pagePatternTileRem >= 5 && t.pagePatternTileRem <= 400) {
                root.style.setProperty('--page-pattern-size', t.pagePatternTileRem + 'rem');
            }
            // A gradient and your design are one picture the canvas's size, not
            // a tile (an older cache says so only through the colour's mode).
            if (t.pagePatternWhole === true || (t.pagePatternColour && t.pagePatternColour.mode === 'gradient')) {
                root.style.setProperty('--page-pattern-box', '100% 100%');
                root.style.setProperty('--page-pattern-repeat', 'no-repeat');
                root.style.setProperty('--page-pattern-at', '0 0');
            }
            // The reading column's veil, heavier only under a chosen colour.
            if (typeof t.pageVeilLane === 'number' && t.pageVeilLane >= 0 && t.pageVeilLane <= 1) {
                root.style.setProperty('--page-veil-lane', String(t.pageVeilLane));
            }
            root.setAttribute('data-page-pattern', t.pagePatternId);
        }
        if (t.accentRgb) root.style.setProperty('--accent-rgb', t.accentRgb);
        if (t.accentFgRgb) root.style.setProperty('--accent-fg-rgb', t.accentFgRgb);
        // The phone's status bar / URL bar is painted from this, and it
        // was a fixed teal — so on three of the four themes the strip
        // above the app was a colour the app does not use anywhere. It
        // has to match the HEADER (the surface directly under it), not
        // the accent and not the canvas. Cached beside the variables
        // now, rather than looked up in a table of theme names that a
        // tint would have made wrong.
        var surface = t.themeSurface;
        var meta = document.querySelector('meta[name="theme-color"]');
        if (surface && meta) meta.setAttribute('content', surface);
        // The icon is a setting too (Settings → General → Appearance → Colours → Icon), and
        // the tab paints long before the store has read it: without this
        // line every load shows the shipped mark and then swaps to the
        // chosen one. Same cache, same reasoning as the theme above;
        // `src/utils/appIcon.ts` writes the value and owns the real tags.
        var ic = document.querySelector('link[rel="icon"][type="image/svg+xml"]');
        if (t.iconHref && ic) ic.setAttribute('href', t.iconHref);
    } catch (e) { /* private mode / corrupt cache — fall back to defaults */ }
})();
// An update is under way in this tab (src/utils/updateMoment.ts): its film
// goes on over this page, from before the first paint until the updated app is
// drawn behind it. The same for the water of a page reloaded from the update
// card (src/utils/reloadWater.ts); never both. Written, not appended: only a
// script the parser meets holds the first paint in every browser.
(function () {
    try {
        if (sessionStorage.getItem('terramentor:update-moment')) document.write('<script src="/update-moment.js"><\/script>');
        else if (sessionStorage.getItem('terramentor:reload-water')) document.write('<script src="/reload-water.js"><\/script>');
    } catch (e) { /* no storage: no film, and the page starts as always */ }
})();
