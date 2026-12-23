package com.terramentor.app;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import androidx.browser.customtabs.CustomTabsIntent;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Locale;
import org.json.JSONException;
import org.json.JSONObject;

/** Signing in through the phone's browser: out with a hash, back with a code, and the code for a session. */
final class SignIn {

    /** What the site gave for the code. */
    static final class Session {

        final String accountId;
        final String email;
        final String cookie;
        final String value;
        final long life;

        private Session(JSONObject answer) throws JSONException {
            JSONObject account = answer.getJSONObject("account");
            accountId = account.getString("id");
            email = account.getString("email");
            cookie = answer.getString("cookie");
            value = answer.getString("session");
            life = answer.getLong("maxAge");
        }
    }

    /** How a sign-in that came back from the browser ended. */
    static final class Outcome {

        /** Null when there is none. */
        final Session session;
        /** Then why, in a word the page knows: offline, denied or failed. */
        final String failure;

        private Outcome(Session session, String failure) {
            this.session = session;
            this.failure = failure;
        }

        static Outcome failed(String code) {
            return new Outcome(null, code);
        }
    }

    /** The site gives a session for a code once, so it must not go to a screen that is no longer there. */
    static final Handover<Outcome> ENDED = new Handover<>();

    /** Opens the browser, on the page for a new account with `create`. False when the phone has none. */
    static boolean start(MainActivity activity, boolean create) {
        PendingSignIn pending = PendingSignIn.start(new SecureRandom(), System.currentTimeMillis());
        if (!keep(activity, pending)) return false;
        Uri.Builder page = Uri.parse(SiteClient.ORIGIN + "/connect").buildUpon()
            .appendQueryParameter("v", "1")
            .appendQueryParameter("kind", "app")
            .appendQueryParameter("app", activity.getPackageName())
            .appendQueryParameter("platform", "android")
            .appendQueryParameter("state", pending.state)
            .appendQueryParameter("challenge", pending.challenge())
            .appendQueryParameter("name", phoneName());
        if (create) page.appendQueryParameter("new", "1");
        try {
            // A browser without custom tabs opens the same request as an ordinary page.
            new CustomTabsIntent.Builder().setShowTitle(true).setShareState(CustomTabsIntent.SHARE_STATE_OFF).build().launchUrl(activity, page.build());
            return true;
        } catch (ActivityNotFoundException | SecurityException e) {
            drop(activity);
            return false;
        }
    }

    private static String phoneName() {
        String maker = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER;
        String model = Build.MODEL == null || Build.MODEL.isBlank() ? "Android" : Build.MODEL;
        boolean named = maker.isBlank() || model.toLowerCase(Locale.ROOT).startsWith(maker.toLowerCase(Locale.ROOT));
        String name = named ? model : maker.substring(0, 1).toUpperCase(Locale.ROOT) + maker.substring(1) + " " + model;
        return name.length() > 60 ? name.substring(0, 60) : name;
    }

    /** The browser came back. An answer that does not belong to the sign-in under way changes nothing and says nothing. */
    static void comeBack(Context context, Uri back) {
        if (back == null || !back.isHierarchical() || !"terramentor-app".equals(back.getScheme()) || !"signed-in".equals(back.getHost())) return;
        PendingSignIn pending = PendingSignIn.read(kept(context));
        String verifier = pending == null ? null : pending.take(back.getQueryParameter("state"), System.currentTimeMillis());
        if (verifier == null) return;
        drop(context);
        if (back.getQueryParameter("error") != null) {
            ENDED.put(Outcome.failed("denied"));
            return;
        }
        String code = back.getQueryParameter("code");
        if (code == null || !code.matches("[A-Za-z0-9_-]{43}")) {
            ENDED.put(Outcome.failed("failed"));
            return;
        }
        String app = context.getPackageName();
        Background.FILES.execute(() -> {
            Outcome outcome;
            try {
                outcome = new Outcome(claim(app, code, verifier), null);
            } catch (IOException e) {
                outcome = Outcome.failed("offline");
            } catch (JSONException | IllegalStateException e) {
                outcome = Outcome.failed("failed");
            }
            Outcome ended = outcome;
            Background.onScreen(() -> ENDED.put(ended));
        });
    }

    private static Session claim(String app, String code, String verifier) throws IOException, JSONException {
        String request = new JSONObject().put("code", code).put("verifier", verifier).put("platform", "android").put("app", app).toString();
        SiteClient.Answer answer;
        try {
            answer = SiteClient.post("/site/app/claim", null, request);
        } catch (IOException e) {
            // The network often drops the first request after another app was in front.
            answer = SiteClient.post("/site/app/claim", null, request);
        }
        if (answer.status != 200) throw new IllegalStateException("refused");
        return new Session(new JSONObject(answer.text));
    }

    // The secret half of a sign-in waits in a file no backup takes: the phone may close the app while the browser is open.

    private static File file(Context context) {
        return new File(context.getNoBackupFilesDir(), "sign-in");
    }

    private static boolean keep(Context context, PendingSignIn pending) {
        try (OutputStream out = new FileOutputStream(file(context))) {
            out.write(pending.write().getBytes(StandardCharsets.US_ASCII));
            return true;
        } catch (IOException e) {
            return false;
        }
    }

    private static String kept(Context context) {
        try (InputStream in = new FileInputStream(file(context))) {
            return new String(Streams.all(in, 1024), StandardCharsets.US_ASCII);
        } catch (IOException e) {
            return null;
        }
    }

    static void drop(Context context) {
        file(context).delete();
    }

    private SignIn() {}
}
