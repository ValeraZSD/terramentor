// The boot guard: the first script index.html runs, before the app's own.
//
// Every other way the app recovers (a new build, a stale service worker, a
// failed chunk) is code inside the app, so it needs the app to have started.
// A page whose app never starts showed a blank window with nothing on it and
// nothing in any log: a service worker still holding the previous build's
// shell, a script that never loaded, a cache that hung (a desktop window left
// like that by an update stayed blank until its browser profile was wiped by
// hand). This watches for that from outside the app:
//
//   - no screen within DEADLINE_MS once every file has loaded (CAP_MS while
//     files are still coming), or a script or stylesheet of ours that failed
//     to load before the first screen: the page did not start;
//   - then it asks the server which build it has. Reachable: it reports the
//     failure (POST /api/boot-report, one line in the server log), and the
//     first time in this tab it drops the origin's service workers and caches
//     and reloads, so the next load comes from the server alone. After that,
//     with the server unreachable (offline, or a proxy's 5xx: the cached copy
//     is all there is, so nothing is dropped), or in a tab that cannot
//     remember it tried (its storage refused: it would reload forever), it
//     shows a line and a Reload button.
//     The phone app shows it at once: its files come from the app itself, so
//     a reload by itself would load the same ones;
//   - a page that does come up after a repair reports that it recovered; one
//     that comes up while the repair runs is left running, and told that its
//     service worker and saved pages are gone.
//
// The build id is stamped first in <head> (server/buildId.js), so it is
// already there when this runs; a page without one is the dev server's, and
// nothing is watched. Plain ES5 and a file, not
// inline: the page's CSP allows only scripts from the origin. Its first two
// strings are the app's own translations, copied, because i18n has not loaded
// yet; tools/window-start-gates.mjs keeps them equal to src/locales/*.json.
// The third (the courses and progress are safe) is the guard's own: no screen
// of the app says it, so it has no locale key, and the gate asks for it in
// every language the app has.
(function () {
    'use strict';
    var KEY = 'terramentor:boot-repair';
    var DEADLINE_MS = 15000;
    var CAP_MS = 45000;
    var PROBE_MS = 4000;
    var STEP_MS = 3000;
    var TEXT = {
        "ar": ["تحتاج هذه الشاشة إلى إعادة تحميل", "إعادة التحميل", "دوراتك وتقدّمك في أمان."],
        "cs": ["Tuto obrazovku je třeba znovu načíst", "Načíst znovu", "Vaše kurzy a pokrok jsou v bezpečí."],
        "de": ["Dieser Bildschirm muss neu geladen werden", "Neu laden", "Deine Kurse und dein Fortschritt sind sicher."],
        "en": ["This screen needs a reload", "Reload", "Your courses and progress are safe."],
        "es": ["Esta pantalla necesita recargarse", "Recargar", "Tus cursos y tu progreso están a salvo."],
        "fa": ["این صفحه نیاز به بارگذاری دوباره دارد", "بارگذاری مجدد", "دوره‌ها و پیشرفت شما در امان هستند."],
        "fr": ["Cet écran doit être rechargé", "Recharger", "Vos cours et votre progression sont en sécurité."],
        "he": ["המסך הזה צריך טעינה מחדש", "טעינה מחדש", "הקורסים וההתקדמות שלך שמורים."],
        "hi": ["इस स्क्रीन को रीलोड करना होगा", "रीलोड करें", "आपके कोर्स और प्रगति सुरक्षित हैं।"],
        "id": ["Layar ini perlu dimuat ulang", "Muat ulang", "Kursus dan progres Anda aman."],
        "it": ["Questa schermata richiede un ricaricamento", "Ricarica", "I tuoi corsi e i tuoi progressi sono al sicuro."],
        "ja": ["この画面には再読み込みが必要です", "再読み込み", "コースと進捗はそのまま残っています。"],
        "ko": ["화면을 새로 고쳐야 해요", "새로고침", "코스와 진행 기록은 안전하게 남아 있어요."],
        "nl": ["Dit scherm moet opnieuw geladen worden", "Herladen", "Je cursussen en voortgang zijn veilig."],
        "pl": ["Ten ekran wymaga odświeżenia", "Odśwież", "Twoje kursy i postępy są bezpieczne."],
        "pt": ["Este ecrã precisa de ser recarregado", "Recarregar", "Os seus cursos e o seu progresso estão a salvo."],
        "ro": ["Acest ecran trebuie reîncărcat", "Reîncărcare", "Cursurile și progresul dumneavoastră sunt în siguranță."],
        "ru": ["Этот экран нужно перезагрузить", "Перезагрузить", "Ваши курсы и прогресс в сохранности."],
        "sv": ["Den här skärmen behöver läsas in på nytt", "Ladda om", "Dina kurser och dina framsteg är i säkerhet."],
        "th": ["หน้าจอนี้ต้องโหลดใหม่", "โหลดใหม่", "คอร์สและความคืบหน้าของคุณยังปลอดภัย"],
        "tr": ["Bu ekranın yeniden yüklenmesi gerekiyor", "Yeniden yükle", "Kurslarınız ve ilerlemeniz güvende."],
        "uk": ["Цей екран потребує перезавантаження", "Перезавантажити", "Ваші курси й прогрес у безпеці."],
        "vi": ["Màn hình này cần được tải lại", "Tải lại", "Các khóa học và tiến độ của bạn vẫn an toàn."],
        "zh": ["此页面需要重新加载", "重新加载", "你的课程和进度都完好无损。"],
        "zh-Hant": ["此畫面需要重新載入", "重新載入", "你的課程和進度都完好無損。"]
    };

    var meta = document.querySelector('meta[name="build-id"]');
    var build = meta ? meta.getAttribute('content') : null;
    // The dev server's page carries no build id: not ours to watch.
    if (!build) return;

    var started = Date.now();
    // Whether this load follows a repair: a flag set during this load is
    // this load's own repair under way, not one that worked.
    var repairedBefore = tried();
    var failed = false;
    var stopped = false;
    var detail = '';
    var panel = null;

    function mounted() {
        var root = document.getElementById('root');
        return !!(root && root.firstElementChild);
    }
    function inPhoneApp() {
        var c = window.Capacitor;
        return !!(c && c.Plugins && c.Plugins.Phone);
    }
    function tried() {
        try { return sessionStorage.getItem(KEY) === '1'; } catch (e) { return false; }
    }
    /** True when the tab now holds `on`: a write refused or dropped is false. */
    function remember(on) {
        try { if (on) sessionStorage.setItem(KEY, '1'); else sessionStorage.removeItem(KEY); } catch (e) { return false; }
        return tried() === on;
    }
    function note(text) {
        if (!detail && text) detail = String(text).slice(0, 300);
    }
    /** The path of a URL on this origin, or null for anything else. */
    function ownPath(url) {
        var origin = location.origin + '/';
        return typeof url === 'string' && url.indexOf(origin) === 0 ? url.slice(origin.length - 1).split(/[?#]/)[0] : null;
    }
    function workerPath() {
        try {
            var c = navigator.serviceWorker && navigator.serviceWorker.controller;
            return c ? ownPath(c.scriptURL) : null;
        } catch (e) { return null; }
    }
    /** fn's promise, or null once ms have passed or it failed: nothing here may hang. */
    function step(fn, ms) {
        return new Promise(function (resolve) {
            var done = false;
            var timer = setTimeout(function () { finish(null); }, ms);
            function finish(value) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                resolve(value);
            }
            try { Promise.resolve(fn()).then(finish, function () { finish(null); }); } catch (e) { finish(null); }
        });
    }
    /** The server's build id ('' if it does not say), or null when it cannot be
     *  reached. A refusal means it is there: a locked app (a password, the
     *  desktop's owner proof) will not name its build to a page with no
     *  session. A 5xx is a proxy in front (tailscale serve, nginx) answering
     *  for a server that is not: dropping the caches then would reload onto
     *  the proxy's error page and lose the offline copy. */
    function probe() {
        return step(function () {
            return fetch('/api/build', { cache: 'no-store', credentials: 'same-origin' })
                .then(function (res) {
                    if (res.status >= 500) return null;
                    if (!res.ok) return '';
                    return res.json().then(function (body) { return String((body && body.buildId) || ''); }, function () { return ''; });
                });
        }, PROBE_MS);
    }
    function report(body) {
        try {
            var json = JSON.stringify(body);
            if (navigator.sendBeacon && navigator.sendBeacon('/api/boot-report', new Blob([json], { type: 'application/json' }))) return;
            fetch('/api/boot-report', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: json })
                .catch(function () { /* the server is gone too */ });
        } catch (e) { /* nothing to report with */ }
    }
    function repair() {
        var sw = navigator.serviceWorker;
        return step(function () {
            return sw && sw.getRegistrations
                ? sw.getRegistrations().then(function (list) { return Promise.all(list.map(function (r) { return r.unregister(); })); })
                : null;
        }, STEP_MS).then(function () {
            return step(function () {
                return typeof caches !== 'undefined'
                    ? caches.keys().then(function (keys) { return Promise.all(keys.filter(function (k) { return k !== 'terramentor-offline' && k !== 'terramentor-media'; }).map(function (k) { return caches.delete(k); })); })
                    : null;
            }, STEP_MS);
        });
    }
    /** The app came up while the repair ran (it can take seconds): it is left
     *  running, and told that its worker and its saved pages are gone, which
     *  it puts back itself (src/sw-register.ts). */
    function leaveRunning() {
        try { dispatchEvent(new Event('terramentor:repaired')); } catch (e) { /* the next load has them again */ }
    }
    function showPanel() {
        if (panel) return;
        // An update's film, or a reload's water, would lie over the one thing to press.
        try { if (window.terramentorMoment) window.terramentorMoment.drop(); } catch (e) { /* no film */ }
        try { if (window.terramentorReload) window.terramentorReload.drop(); } catch (e) { /* no water */ }
        // The page's own code first (zh-Hant has its own words), then its language part.
        var lang = document.documentElement.getAttribute('lang') || 'en';
        var words = TEXT[lang] || TEXT[lang.toLowerCase().split('-')[0]] || TEXT.en;
        panel = document.createElement('div');
        panel.setAttribute('data-boot-guard', '');
        panel.setAttribute('role', 'alert');
        // Style properties, not a style attribute: the CSP refuses inline styles.
        // The app's page colour and its primary button, read from the
        // stylesheet's variables when the stylesheet loaded; the system's
        // own colours when it did not (then the variables are not there).
        var root = document.documentElement;
        var styled = false;
        try { styled = !!getComputedStyle(root).getPropertyValue('--accent-rgb').trim(); } catch (e) { /* no styles */ }
        var dark = styled && root.classList.contains('dark');
        var accent = 'rgb(var(--accent-rgb, 3 105 161))';
        var s = panel.style;
        s.position = 'fixed';
        s.top = s.right = s.bottom = s.left = '0';
        s.zIndex = '2147483647';
        s.display = 'flex';
        s.flexDirection = 'column';
        s.alignItems = 'center';
        s.justifyContent = 'center';
        s.padding = '1.5rem';
        s.background = styled ? (dark ? 'rgb(var(--c-slate-900))' : 'rgb(var(--c-slate-100))') : 'Canvas';
        s.color = styled ? (dark ? 'rgb(var(--c-slate-100))' : 'rgb(var(--c-slate-800))') : 'CanvasText';
        s.font = '1.125rem/1.5 system-ui, sans-serif';
        s.textAlign = 'center';
        var line = document.createElement('p');
        line.textContent = words[0];
        line.style.margin = '0 0 0.25rem';
        // A blank window after an update reads as everything gone: say it is not.
        var safe = document.createElement('p');
        safe.textContent = words[2];
        safe.style.margin = '0 0 1.25rem';
        safe.style.fontSize = '1rem';
        var button = document.createElement('button');
        button.type = 'button';
        button.textContent = words[1];
        var b = button.style;
        b.font = '500 1rem/1.25 system-ui, sans-serif';
        b.minHeight = '2.75rem';
        b.padding = '0.5rem 1.25rem';
        b.cursor = 'pointer';
        b.background = accent;
        b.color = '#fff';
        b.border = '0';
        b.borderRadius = '0.5rem';
        b.boxShadow = '0 1px 2px rgb(0 0 0 / 0.05)';
        b.outlineOffset = '2px';
        // The app's focus ring, for a keyboard only (the page focuses the
        // button so Enter presses it; a mouse needs no ring).
        button.addEventListener('focus', function () {
            var keyboard = true;
            try { keyboard = button.matches(':focus-visible'); } catch (e) { /* an older browser: show it */ }
            b.outline = keyboard ? '2px solid ' + accent : 'none';
        });
        button.addEventListener('blur', function () { b.outline = 'none'; });
        button.addEventListener('pointerenter', function () { if (!button.disabled) b.background = 'rgb(var(--accent-rgb, 3 105 161) / 0.9)'; });
        button.addEventListener('pointerleave', function () { if (!button.disabled) b.background = accent; });
        button.addEventListener('click', function () {
            // The repair can take seconds: a press that changed nothing on
            // screen would read as a dead button. Switched off the way the
            // app switches a control off (src/components/ui/vocabulary.ts
            // DISABLED_FILL): a flat slate fill and slate text, its light
            // values built in for a page whose stylesheet did not load.
            button.disabled = true;
            b.background = dark ? 'rgb(var(--c-slate-700, 64 64 64))' : 'rgb(var(--c-slate-200, 231 231 231))';
            b.color = dark ? 'rgb(var(--c-slate-400, 162 162 162))' : 'rgb(var(--c-slate-600, 84 84 84))';
            b.boxShadow = 'none';
            b.cursor = 'default';
            // The server is asked again: the panel can stay up a long time,
            // and one that is gone now (offline) leaves the cached copy as
            // all there is, so nothing is dropped.
            var dropped = false;
            probe().then(function (serverBuild) {
                dropped = serverBuild !== null;
                return dropped ? repair() : null;
            }).then(function () {
                if (stopped || mounted()) { if (dropped) leaveRunning(); return; }
                location.reload();
            });
        });
        panel.appendChild(line);
        panel.appendChild(safe);
        panel.appendChild(button);
        // A script that never loads holds the parser in <head>: there may be no body.
        (document.body || document.documentElement).appendChild(panel);
        try { button.focus(); } catch (e) { /* focus is a nicety */ }
    }
    function stop() {
        stopped = true;
        clearInterval(timer);
    }
    function up() {
        if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
        panel = null;
        // Forgotten at once, also when this load's own repair is still
        // running: a reload before it ends must not read as one after it.
        if (repairedBefore || failed) remember(false);
        if (repairedBefore) report({ reason: 'recovered', waitedMs: Date.now() - started, page: build, worker: workerPath(), repaired: true });
        stop();
    }
    function fail(reason) {
        if (failed || stopped) return;
        failed = true;
        var waited = Date.now() - started;
        probe().then(function (serverBuild) {
            if (mounted()) return;
            var again = tried();
            var online = serverBuild !== null;
            if (online) report({ reason: reason, waitedMs: waited, page: build, server: serverBuild, worker: workerPath(), repaired: again, detail: detail });
            // Reload by itself only once it is sure the next load will know
            // it already tried.
            if (online && !again && !inPhoneApp() && remember(true)) {
                repair().then(function () {
                    if (stopped || mounted()) { remember(false); leaveRunning(); return; }
                    location.reload();
                });
            } else {
                showPanel();
            }
        });
    }
    function check() {
        if (stopped) return;
        if (mounted()) { up(); return; }
        if (failed) return;
        var waited = Date.now() - started;
        if (waited >= CAP_MS || (waited >= DEADLINE_MS && document.readyState === 'complete')) fail('timeout');
    }

    // A script or stylesheet of ours that fails before the first screen is a
    // page that will not start; anything else is kept as the report's detail.
    addEventListener('error', function (event) {
        var el = event && event.target;
        if (el && el.tagName) {
            var url = el.tagName === 'SCRIPT' ? el.src
                : el.tagName === 'LINK' && /\b(stylesheet|modulepreload)\b/i.test(el.rel || '') ? el.href : null;
            var path = ownPath(url);
            if (path && !mounted()) {
                note('could not load ' + path);
                fail('load-error');
            }
            return;
        }
        if (event && event.message) note(event.message);
    }, true);
    addEventListener('unhandledrejection', function (event) {
        var r = event && event.reason;
        note(r && r.message ? r.message : r);
    });
    var timer = setInterval(check, 500);
})();
