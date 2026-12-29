package com.terramentor.app;

import android.Manifest;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.LayerDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.Gravity;
import android.webkit.CookieManager;
import android.webkit.ServiceWorkerController;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.widget.Toast;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.SystemBarStyle;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.splashscreen.SplashScreen;
import androidx.webkit.WebStorageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import androidx.webkit.WebViewRenderProcess;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;
import java.io.IOException;
import java.lang.ref.WeakReference;
import java.net.CookieHandler;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import org.json.JSONException;
import org.json.JSONObject;

/** The app's one screen: the site's client in a web view, and what it needs from the phone around it. */
public class MainActivity extends BridgeActivity {

    private static final String REVIEW = "com.terramentor.app.REVIEW";
    private static final String TODAY = "com.terramentor.app.TODAY";
    private static final String PATH = "path";
    /** Today with the list of its topics open (PhoneGate.tsx). */
    private static final String TOPICS = "/?topics";
    private static final String SAVING = "saving";
    /** Behind the buttons of the navigation bar before Android 10, as the library has it when the phone decides. */
    private static final int LIGHT_SCRIM = Color.argb(0xe6, 0xff, 0xff, 0xff);
    private static final int DARK_SCRIM = Color.argb(0x80, 0x1b, 0x1b, 0x1b);
    private static final long CRASH_AGAIN_MS = 30_000;
    /**
     * With the app on the screen, a page of a build that never started before has this long to say that it
     * did. public/boot-guard.js gives it 15 seconds once its files are there and asks for 4 more; the rest
     * is for a slow phone that reads the files.
     */
    private static final int TRIAL_SECONDS = 30;
    /** A page that is left before this was not given a chance. */
    private static final int TRIED_SECONDS = 10;
    /** After the first page, which has the phone to itself until then. */
    private static final long LOOK_AFTER_MS = 5000;
    private static long lastCrash;
    /** Counted: an old activity may stop after the new one has started. */
    private static final AtomicInteger STARTED = new AtomicInteger();
    /** The one that is there now. Used on the screen's thread only. */
    private static WeakReference<MainActivity> screen = new WeakReference<>(null);

    private Builds builds;
    private final Runnable newerBuild = () -> Background.onScreen(this::buildArrived);
    /** The page needs a newer build to go on. */
    private boolean pageAsked;
    /** Null while there is no page: the phone's web view is missing or too old. */
    private ShellWebView web;
    /** The page's address, for a start after the phone closed the app. */
    private String at;
    private boolean screenUp;
    /** The camera, the phone's file picker or its save dialog is open for the page. */
    private boolean pageWaits;
    /** Counts the pages, so that a clock of an earlier one stops. */
    private int pages;
    private Runnable afterPage;
    private boolean wiping;
    private boolean startHistoryHere;
    private Runnable afterAsking;
    /** The file the phone's dialog is open for. */
    private FilesOut.Held saving;
    /** Null when the activity was made anew meanwhile, and with it the page that asked. */
    private Consumer<Uri> afterChoosing;

    private final ActivityResultLauncher<String> permission = registerForActivityResult(new ActivityResultContracts.RequestPermission(), (granted) -> {
        Runnable next = afterAsking;
        afterAsking = null;
        if (next != null) next.run();
    });

    private final ActivityResultLauncher<FilesOut.Held> document = registerForActivityResult(new SaveDocument(), (chosen) -> {
        FilesOut.Held held = saving;
        Consumer<Uri> next = afterChoosing;
        saving = null;
        afterChoosing = null;
        if (next != null) next.accept(chosen);
        else if (held != null) finishSaving(held, chosen);
    });

    private final Consumer<SignIn.Outcome> signInEnded = (outcome) -> {
        if (outcome.session != null) signedIn(outcome);
        else if (screenUp) tellSignInFailure();
    };

    private final OnBackPressedCallback back = new OnBackPressedCallback(false) {
        @Override
        public void handleOnBackPressed() {
            if (web != null && web.canGoBack()) web.goBack();
        }
    };

    /** To the review, or to Today's topics. */
    static PendingIntent openIntent(Context context, boolean review) {
        Intent intent = new Intent(review ? REVIEW : TODAY).setClass(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    @Override
    protected void onCreate(Bundle before) {
        // The window goes on with the same picture (drawLook), so the phone's start-up screen goes at once and without its own movement.
        SplashScreen.installSplashScreen(this).setOnExitAnimationListener((splash) -> {
            splash.remove();
            // Android 12 gives the bars back as the theme has them.
            drawBars();
        });
        drawBars();
        config = shellConfig();
        registerPlugin(NoServerPathPlugin.class);
        registerPlugin(PhonePlugin.class);
        super.onCreate(before);
        if (before != null) saving = FilesOut.Held.read(before.getStringArray(SAVING));
        if (web == null) {
            showUpdate();
            return;
        }
        getOnBackPressedDispatcher().addCallback(this, back);
        start(before);
    }

    private CapConfig shellConfig() {
        try {
            JSONObject off = new JSONObject().put("disabled", true);
            JSONObject bars = new JSONObject().put("initialViewportFitValueHint", "cover");
            return new CapConfig.Builder(this)
                .setAndroidScheme("https")
                .setHostname(BuildConfig.TM_HOST)
                .setAppendedUserAgentString(SiteClient.AGENT)
                .setPluginsConfiguration(new JSONObject().put("CapacitorCookies", off).put("CapacitorHttp", off).put("SystemBars", bars))
                .setResolveServiceWorkerRequests(false)
                .setUseLegacyBridge(false)
                .setDisplayFeaturesPolyfill(false)
                .setAllowMixedContent(false)
                .setZoomableWebView(false)
                .setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
                // It writes every call of the page with its data into the phone's log.
                .setLoggingEnabled(false)
                .create();
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    /** Called by {@link BridgeActivity#onCreate}. Without these two features the bridge would be open to every frame. */
    @Override
    protected void load() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
        super.load();
        // Capacitor gives every request of the app itself the page's cookies; this app chooses which one gets the session.
        CookieHandler.setDefault(null);
        ShellWebView view = (ShellWebView) bridge.getWebView();
        if (view.bridgeRefused()) return;

        builds = Builds.of(this);
        builds.onNewer(newerBuild);
        WebSettings settings = view.getSettings();
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        ServiceWorkerController workers = ServiceWorkerController.getInstance();
        workers.setServiceWorkerClient(new NoServiceWorker());
        workers.getServiceWorkerWebSettings().setAllowContentAccess(false);
        workers.getServiceWorkerWebSettings().setAllowFileAccess(false);

        ShellWebViewClient client = new ShellWebViewClient(bridge, this, builds);
        bridge.setWebViewClient(client);
        view.open(client);
        web = view;
        drawLook();
        // Capacitor has its own first look waiting, by the phone's mode.
        Background.onScreen(this::drawLook);
    }

    private void start(Bundle before) {
        screen = new WeakReference<>(this);
        PhoneState state = PhoneState.of(this);
        if (state.account() == DueCount.Account.IN) {
            // The cookie lives as long as the app is used: each start gives it its full life again.
            String session = SessionCookie.read(state.cookieName());
            if (session == null) state.ended();
            else SessionCookie.write(state.cookieName(), session, state.cookieLife());
        }
        FilesOut.clean(this, saving);

        String path = before == null ? null : before.getString(PATH);
        Intent intent = getIntent();
        boolean again = before != null || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0;
        if (!again && REVIEW.equals(intent.getAction())) path = "/review";
        if (!again && TODAY.equals(intent.getAction())) path = TOPICS;
        boolean lost = SharedFiles.of(this).lostOne();
        // The rest of a sign-out that was cut off comes before any page.
        if (state.mustWipe()) wipe(() -> open("/"));
        else open(path == null ? "/" : path);
        if (!again) take(intent);
        if (lost && (again || !Intent.ACTION_SEND.equals(intent.getAction()))) say(getApplicationContext(), R.string.share_lost);
        SignIn.ENDED.open(signInEnded);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        // Also called while the activity is being made, before there is a page.
        if (web == null) return;
        setIntent(intent);
        if (REVIEW.equals(intent.getAction())) {
            if (screenUp) tell("tm:review");
            else open("/review");
        } else if (TODAY.equals(intent.getAction())) {
            if (screenUp) tell("tm:today");
            else open(TOPICS);
        } else {
            take(intent);
        }
    }

    private void take(Intent intent) {
        if (Intent.ACTION_VIEW.equals(intent.getAction())) SignIn.comeBack(this, intent.getData());
        else if (Intent.ACTION_SEND.equals(intent.getAction())) takeFile(intent);
    }

    private void takeFile(Intent intent) {
        Context app = getApplicationContext();
        SharedFiles shared = SharedFiles.of(app);
        Turns.Turn turn = shared.turn();
        Background.FILES.execute(() -> {
            try {
                if (shared.take(intent, turn)) Background.onScreen(() -> onTheScreen((now) -> now.tell("tm:shared")));
            } catch (SharedPdf.Refused e) {
                Background.onScreen(() -> say(app, e.code.equals("too_big") ? R.string.share_too_big : R.string.share_not_pdf));
            } catch (IOException e) {
                Background.onScreen(() -> say(app, R.string.share_failed));
            }
        });
        Background.onScreenLater(() -> {
            if (shared.ends(turn)) say(app, R.string.share_failed);
        }, SharedFiles.LONGEST_MS);
    }

    /** For what was slow: the phone may have made the screen anew since it was asked for. */
    private static void onTheScreen(Consumer<MainActivity> errand) {
        MainActivity now = screen.get();
        if (now != null && !now.isDestroyed()) errand.accept(now);
    }

    /** The learner has the app on the screen. Asked from any thread. */
    static boolean inFront() {
        return STARTED.get() > 0;
    }

    @Override
    public void onStart() {
        super.onStart();
        STARTED.incrementAndGet();
        if (web == null) return;
        Reminders.takeDown(this);
        Context app = getApplicationContext();
        Background.STATE.execute(() -> Refresh.ifDue(app));
        Background.onScreenLater(() -> {
            if (inFront()) BuildDownload.ifDue(app, false);
        }, LOOK_AFTER_MS);
        tellNewer();
        outsideChanged();
    }

    @Override
    public void onResume() {
        super.onResume();
        pageWaits = false;
    }

    @Override
    public void startActivityForResult(Intent intent, int code, Bundle options) {
        super.startActivityForResult(intent, code, options);
        // A window without a result comes this way too, with a code below 0.
        if (code >= 0) pageWaits = true;
    }

    @Override
    public void onStop() {
        super.onStop();
        STARTED.decrementAndGet();
    }

    @Override
    public void onDestroy() {
        SignIn.ENDED.close(signInEnded);
        if (builds != null) builds.forget(newerBuild);
        super.onDestroy();
    }

    /** The widget and the reminder's alarm follow what the app now knows. */
    void outsideChanged() {
        Context app = getApplicationContext();
        Background.STATE.execute(() -> {
            Reminders.check(app, true);
            ReviewWidget.draw(app);
        });
    }

    @Override
    public void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (at != null) out.putString(PATH, at);
        if (saving != null) out.putStringArray(SAVING, saving.write());
    }

    // The look

    @Override
    public void onConfigurationChanged(Configuration changed) {
        super.onConfigurationChanged(changed);
        // Capacitor's turn is now waiting in the same line, and goes by the phone's mode.
        getWindow().getDecorView().post(this::drawLook);
    }

    /**
     * The page has a theme of its own, which the bars' icons and the colour behind it follow. The
     * activity's night mode stays the phone's: the web view tells the page that one as the phone's.
     *
     * Until a screen is up the start-up mark stands behind the page, where the phone's start-up screen had
     * it, and is seen until the page paints: it paints the same mark in the same place (src/index.css).
     */
    void drawLook() {
        if (web == null || isDestroyed()) return;
        drawBars();
        Configuration mode = new Configuration(getResources().getConfiguration());
        mode.uiMode = (mode.uiMode & ~Configuration.UI_MODE_NIGHT_MASK) | (isDark() ? Configuration.UI_MODE_NIGHT_YES : Configuration.UI_MODE_NIGHT_NO);
        Context look = createConfigurationContext(mode);
        int page = look.getColor(R.color.page);
        LayerDrawable behind = new LayerDrawable(screenUp
            ? new Drawable[] { new ColorDrawable(page) }
            : new Drawable[] { new ColorDrawable(page), look.getDrawable(R.drawable.ic_splash) });
        if (!screenUp) behind.setLayerGravity(1, Gravity.CENTER);
        getWindow().getDecorView().setBackground(behind);
        web.setBackgroundColor(screenUp ? page : Color.TRANSPARENT);
    }

    /** Asks {@link #isDark} again by itself when the phone's mode changes. */
    private void drawBars() {
        EdgeToEdge.enable(this,
            SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT, (resources) -> isDark()),
            SystemBarStyle.auto(LIGHT_SCRIM, DARK_SCRIM, (resources) -> isDark()));
    }

    private boolean isDark() {
        boolean phoneIsDark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        return web == null ? phoneIsDark : PhoneState.of(this).isDark(phoneIsDark);
    }

    // The page

    Builds builds() {
        return builds;
    }

    private void open(String path) {
        // A change of accounts waits for the empty page and for the data to go; what follows opens the next one.
        if (afterPage != null || wiping) return;
        screenGone();
        startHistoryHere = true;
        web.loadUrl(SiteClient.ORIGIN + path);
    }

    private void screenGone() {
        screenUp = false;
        drawLook();
    }

    /** Puts the page away first, so nothing of it runs while its data goes. */
    private void afterPage(Runnable next) {
        screenGone();
        afterPage = next;
        web.stopLoading();
        web.loadUrl("about:blank");
    }

    void pageStarted() {
        screenGone();
        pageAsked = false;
        pages++;
        // The empty page before a change of accounts says nothing, whatever its build.
        if (afterPage == null && builds.onTrial()) watch(pages, 0);
    }

    private void watch(int page, int seconds) {
        Background.onScreenLater(() -> {
            if (page != pages || screenUp || isDestroyed()) return;
            if (seconds == TRIAL_SECONDS) {
                if (builds.drop()) replacePage();
                return;
            }
            int seen = inFront() ? seconds + 1 : seconds;
            if (seen != seconds && seen == TRIED_SECONDS) builds.pageTried();
            watch(page, seen);
        }, 1000);
    }

    /** For a page that may hang: every page of the app would share its process. Without it {@link #pageDied} follows. */
    private void replacePage() {
        lastCrash = 0;
        WebViewRenderProcess process = WebViewFeature.isFeatureSupported(WebViewFeature.GET_WEB_VIEW_RENDERER) ? WebViewCompat.getWebViewRenderProcess(web) : null;
        if (process == null || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_VIEW_RENDERER_TERMINATE) || !process.terminate()) recreate();
    }

    void pageFinished(String url) {
        if (isDestroyed()) return;
        if ("about:blank".equals(url)) {
            Runnable next = afterPage;
            afterPage = null;
            if (next != null) next.run();
            return;
        }
        if (startHistoryHere) {
            startHistoryHere = false;
            web.clearHistory();
        }
        historyChanged(url);
    }

    void historyChanged(String url) {
        if (web == null) return;
        back.setEnabled(web.canGoBack());
        if (url != null && builds.open().list.rule.mainFrameWay(url) == RequestRule.Way.STAY) at = url.substring(SiteClient.ORIGIN.length());
    }

    /** The phone took the page's process: a new one, where the learner was. */
    void pageDied() {
        // The phone also takes a page's process for its memory, but not while the page is on the screen.
        if (inFront() && builds.pageDied()) lastCrash = 0;
        long now = SystemClock.uptimeMillis();
        boolean soon = lastCrash != 0 && now - lastCrash < CRASH_AGAIN_MS;
        lastCrash = now;
        // A page that dies as soon as it opens would do so for ever.
        if (soon) finish();
        else recreate();
    }

    /** Each page is told once whose it is. A session that ended by itself is not told: nothing of the account has to go. */
    void firstScreenUp(String buildId) {
        // The page before may still say it while its successor loads.
        if (web == null || screenUp || !builds.isOpen(buildId)) return;
        screenUp = true;
        drawLook();
        builds.started();
        PhoneState state = PhoneState.of(this);
        DueCount.Account account = state.account();
        if (account != DueCount.Account.ENDED) tell("tm:account", "accountId", account == DueCount.Account.IN ? state.accountId() : null);
        tellSignInFailure();
        buildArrived();
    }

    void pageAsksForBuild() {
        pageAsked = true;
        tellNewer();
    }

    private void buildArrived() {
        if (pageAsked) tellNewer();
    }

    /**
     * The page loads itself again when nothing is lost by it, and gets the newer build then ({@link Builds#forPage}).
     * It is told when the app comes to the front: in the middle of reading, the place on the screen would be lost.
     * Back from the camera or the file picker it is too early: what was chosen there comes to the page after that.
     */
    private void tellNewer() {
        if (screenUp && !pageWaits && builds.newer()) tell("tm:build");
    }

    private void tellSignInFailure() {
        SignIn.Outcome outcome = SignIn.ENDED.waiting();
        if (outcome == null || outcome.session != null) return;
        SignIn.ENDED.done(outcome);
        tell("tm:signin", "code", outcome.failure);
    }

    private void tell(String event) {
        tell(event, null, null);
    }

    private void tell(String event, String key, String value) {
        if (web == null || isDestroyed()) return;
        String detail = key == null ? "" : ", {detail: {" + key + ": " + (value == null ? "null" : JSONObject.quote(value)) + "}}";
        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('" + event + "'" + detail + "))", null);
    }

    private static void say(Context app, int text, Object... with) {
        Toast.makeText(app, app.getString(text, with), Toast.LENGTH_LONG).show();
    }

    // Accounts

    private void signedIn(SignIn.Outcome outcome) {
        SignIn.Session session = outcome.session;
        PhoneState state = PhoneState.of(this);
        Runnable enter = () -> {
            SignIn.ENDED.done(outcome);
            if (SessionCookie.write(session.cookie, session.value, session.life)) {
                state.signedIn(session.accountId, session.email, session.cookie, session.life);
                say(getApplicationContext(), R.string.signed_in_as, session.email);
            } else {
                SignIn.ENDED.put(SignIn.Outcome.failed("failed"));
            }
            outsideChanged();
            open("/");
        };
        afterPage(() -> {
            if (state.mustWipeFor(session.accountId)) wipe(enter);
            else enter.run();
        });
    }

    void signedOut() {
        PhoneState.of(this).signedOut();
        SignIn.drop(this);
        Reminders.takeDown(this);
        outsideChanged();
        // Without a screen, the next start or the next sign-in wipes.
        onTheScreen((now) -> {
            now.drawLook();
            now.afterPage(() -> now.wipe(() -> now.open("/")));
        });
    }

    /** Everything the page and the app kept for an account. Nothing of the page may run meanwhile. */
    private void wipe(Runnable next) {
        wiping = true;
        Runnable gone = () -> {
            wiping = false;
            PhoneState.of(this).wiped();
            if (!isDestroyed()) next.run();
        };
        SharedFiles.of(this).clear();
        FilesOut.wipe(this);
        web.clearCache(true);
        web.clearFormData();
        CookieManager.getInstance().removeAllCookies((removed) -> {
            CookieManager.getInstance().flush();
            WebStorage storage = WebStorage.getInstance();
            if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
                WebStorageCompat.deleteBrowsingData(storage, Background::onScreen, gone);
            } else {
                storage.deleteAllData();
                gone.run();
            }
        });
    }

    // What the plugin asks of the activity

    boolean mayAskForNotices() {
        return !Reminders.permitted(this)
            && (!PhoneState.of(this).asked() || shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS));
    }

    void askForNotices(Runnable next) {
        afterAsking = next;
        PhoneState.of(this).permissionAsked();
        permission.launch(Manifest.permission.POST_NOTIFICATIONS);
    }

    /** @param next gets the chosen document, or null */
    void chooseDocument(FilesOut.Held held, Consumer<Uri> next) {
        document.launch(held);
        saving = held;
        afterChoosing = next;
    }

    /** The page that asked is gone, so only a failure is worth a word. */
    private void finishSaving(FilesOut.Held held, Uri chosen) {
        Context app = getApplicationContext();
        Background.FILES.execute(() -> {
            try {
                if (chosen != null) FilesOut.save(app, held, chosen);
            } catch (IOException e) {
                Background.onScreen(() -> say(app, R.string.save_failed));
            } finally {
                held.drop();
            }
        });
    }

    // Without a web view to use

    private void showUpdate() {
        setContentView(R.layout.no_webview);
        PackageInfo webView = WebViewCompat.getCurrentWebViewPackage(this);
        String name = webView == null ? "com.google.android.webview" : webView.packageName;
        findViewById(R.id.update_button).setOnClickListener((button) -> {
            for (String store : new String[] { "market://details?id=", "https://play.google.com/store/apps/details?id=" }) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(store + name)));
                    return;
                } catch (ActivityNotFoundException e) {
                    // The next address then.
                }
            }
        });
    }
}
