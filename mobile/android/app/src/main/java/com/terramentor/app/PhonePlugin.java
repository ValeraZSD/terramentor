package com.terramentor.app;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.time.LocalTime;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/**
 * What the page may ask of the app (src/phoneApp.ts). A refusal carries a code the page knows. No
 * answer holds the session, a sign-in code or its secret.
 */
@CapacitorPlugin(name = "Phone")
public class PhonePlugin extends Plugin {

    private interface Work {
        void run() throws FilesOut.Refused, IOException;
    }

    private final AtomicBoolean opening = new AtomicBoolean();
    private final AtomicBoolean saving = new AtomicBoolean();

    private MainActivity app() {
        return (MainActivity) getActivity();
    }

    private Context context() {
        return getContext().getApplicationContext();
    }

    /** Runs a method's work; whatever goes wrong in it is a refusal, never the end of the app. */
    private void answer(PluginCall call, Work work) {
        try {
            work.run();
        } catch (FilesOut.Refused e) {
            refuse(call, e.code);
        } catch (ActivityNotFoundException e) {
            refuse(call, "no_app");
        } catch (IOException | RuntimeException e) {
            refuse(call, "failed");
        }
    }

    private static void refuse(PluginCall call, String code) {
        call.reject(code, code);
    }

    @PluginMethod
    public void info(PluginCall call) {
        answer(call, () -> call.resolve(new JSObject()
            .put("platform", "android")
            .put("appVersion", BuildConfig.VERSION_NAME)
            .put("buildId", app().builds().open().list.buildId)
            .put("firstRunOfBuild", app().builds().firstRun())
            .put("appTooOld", app().builds().appTooOld())
            .put("host", BuildConfig.TM_HOST)));
    }

    /** The page says when, never what or where from. "tm:build" follows if there is a newer build, without waiting for the app to come back. */
    @PluginMethod
    public void lookForBuild(PluginCall call) {
        answer(call, () -> {
            Background.onScreen(() -> app().pageAsksForBuild());
            BuildDownload.ifDue(context(), true);
            call.resolve();
        });
    }

    @PluginMethod
    public void ready(PluginCall call) {
        String buildId = call.getString("buildId");
        Background.onScreen(() -> app().firstScreenUp(buildId));
        call.resolve();
    }

    @PluginMethod
    public void look(PluginCall call) {
        answer(call, () -> {
            Boolean dark = call.getBoolean("dark");
            if (dark == null) throw new FilesOut.Refused("failed");
            PhoneState.of(context()).look(dark, Boolean.TRUE.equals(call.getBoolean("followsPhone")));
            Background.onScreen(() -> app().drawLook());
            call.resolve();
        });
    }

    // The account

    @PluginMethod
    public void account(PluginCall call) {
        answer(call, () -> {
            PhoneState state = PhoneState.of(context());
            DueCount.Account account = state.account();
            JSObject result = new JSObject().put("state", account == DueCount.Account.IN ? "in" : account == DueCount.Account.ENDED ? "ended" : "out");
            if (account != DueCount.Account.OUT) result.put("email", state.email()).put("accountId", state.accountId());
            call.resolve(result);
        });
    }

    @PluginMethod
    public void signIn(PluginCall call) {
        Background.onScreen(() -> answer(call, () -> {
            if (!SignIn.start(app(), Boolean.TRUE.equals(call.getBoolean("create", false)))) throw new FilesOut.Refused("no_app");
            call.resolve(new JSObject().put("started", true));
        }));
    }

    @PluginMethod
    public void signOut(PluginCall call) {
        Background.FILES.execute(() -> answer(call, () -> {
            String cookie = PhoneState.of(context()).cookieName();
            String session = SessionCookie.read(cookie);
            if (session != null) {
                int status;
                try {
                    status = SiteClient.post("/site/app/sign-out", cookie + "=" + session, null).status;
                } catch (IOException e) {
                    // Wiped now, the session would live on at the site with nobody able to end it from here.
                    throw new FilesOut.Refused("offline");
                }
                if (status != 401 && (status < 200 || status >= 300)) throw new FilesOut.Refused("failed");
            }
            call.resolve();
            Background.onScreen(() -> app().signedOut());
        }));
    }

    @PluginMethod
    public void sessionEnded(PluginCall call) {
        answer(call, () -> {
            PhoneState state = PhoneState.of(context());
            if (state.account() == DueCount.Account.IN) {
                state.ended();
                SessionCookie.clear(state.cookieName());
                app().outsideChanged();
            }
            call.resolve();
        });
    }

    // Reviews due

    @PluginMethod
    public void setDue(PluginCall call) {
        answer(call, () -> {
            PhoneState state = PhoneState.of(context());
            JSObject due = call.getObject("due");
            if (due == null || state.account() != DueCount.Account.IN) throw new FilesOut.Refused("failed");
            if (!state.keepDue(due, System.currentTimeMillis() / 1000)) throw new FilesOut.Refused("failed");
            app().outsideChanged();
            call.resolve();
        });
    }

    @PluginMethod
    public void reminder(PluginCall call) {
        answer(call, () -> call.resolve(reminder()));
    }

    @PluginMethod
    public void setReminder(PluginCall call) {
        answer(call, () -> {
            LocalTime time = ReminderClock.parse(call.getString("time"));
            Boolean on = call.getBoolean("on");
            if (time == null || on == null) throw new FilesOut.Refused("failed");
            PhoneState.of(context()).setReminder(on, time, System.currentTimeMillis());
            if (on) Reminders.makeChannel(context());
            Background.onScreen(() -> answer(call, () -> {
                if (on && app().mayAskForNotices()) app().askForNotices(() -> answer(call, () -> reminderSet(call)));
                else reminderSet(call);
            }));
        });
    }

    private void reminderSet(PluginCall call) {
        app().outsideChanged();
        call.resolve(reminder());
    }

    /** On is what works: a reminder the phone holds back is off, and is on again once the phone lets it through. */
    private JSObject reminder() {
        PhoneState state = PhoneState.of(context());
        boolean allowed = Reminders.allowed(context());
        LocalTime time = state.reminderTime();
        return new JSObject()
            .put("on", allowed && state.reminderWanted())
            .put("time", time.toString())
            .put("permission", allowed ? "granted" : app().mayAskForNotices() ? "ask" : "denied");
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        Background.onScreen(() -> answer(call, () -> {
            app().startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context().getPackageName()));
            call.resolve();
        }));
    }

    // Files

    @PluginMethod
    public void shared(PluginCall call) {
        answer(call, () -> {
            SharedFiles.Offer offer = SharedFiles.of(context()).offer();
            Object file = offer == null ? JSONObject.NULL
                : new JSObject().put("id", offer.id).put("name", offer.name).put("size", offer.size).put("url", offer.url);
            call.resolve(new JSObject().put("file", file));
        });
    }

    @PluginMethod
    public void sharedDone(PluginCall call) {
        answer(call, () -> {
            SharedFiles.of(context()).done(call.getString("id"));
            call.resolve();
        });
    }

    @PluginMethod
    public void openFile(PluginCall call) {
        String path = call.getString("path");
        if (!RequestRule.isServerPath(path)) {
            refuse(call, "denied");
            return;
        }
        if (!opening.compareAndSet(false, true)) {
            refuse(call, "busy");
            return;
        }
        Background.FILES.execute(() -> answer(call, () -> {
            Intent show;
            try {
                show = FilesOut.show(context(), path, call.getString("name"));
            } catch (IOException e) {
                throw new FilesOut.Refused("offline");
            } finally {
                opening.set(false);
            }
            Background.onScreen(() -> answer(call, () -> {
                app().startActivity(show);
                call.resolve();
            }));
        }));
    }

    @PluginMethod
    public void saveFile(PluginCall call) {
        String path = call.getString("path");
        String base64 = call.getString("base64");
        if (path == null ? base64 == null : !RequestRule.isDownloadPath(path)) {
            refuse(call, path == null ? "failed" : "denied");
            return;
        }
        if (path == null && base64.length() > FilesOut.LARGEST_BASE64) {
            refuse(call, "too_big");
            return;
        }
        if (!saving.compareAndSet(false, true)) {
            refuse(call, "busy");
            return;
        }
        Background.FILES.execute(() -> saveStep(call, null, () -> {
            FilesOut.Held held = path == null
                ? FilesOut.hold(context(), call.getString("name"), call.getString("type"), base64)
                : fetchToSave(path, call.getString("name"));
            Background.onScreen(() -> saveStep(call, held, () -> app().chooseDocument(held, (place) ->
                Background.FILES.execute(() -> saveStep(call, held, () -> {
                    if (place != null) FilesOut.save(context(), held, place);
                    held.drop();
                    saving.set(false);
                    call.resolve(new JSObject().put("saved", place != null));
                })))));
        }));
    }

    private FilesOut.Held fetchToSave(String path, String name) throws FilesOut.Refused {
        try {
            return FilesOut.fetchToSave(context(), path, name);
        } catch (IOException e) {
            throw new FilesOut.Refused("offline");
        }
    }

    /** One step of a save; the last one, or the one that fails, makes room for the next save. */
    private void saveStep(PluginCall call, FilesOut.Held held, Work step) {
        answer(call, () -> {
            boolean done = false;
            try {
                step.run();
                done = true;
            } finally {
                if (!done) {
                    if (held != null) held.drop();
                    saving.set(false);
                }
            }
        });
    }

    @PluginMethod
    public void openOutside(PluginCall call) {
        String url = call.getString("url");
        WebAddress address = WebAddress.parse(url);
        if (address.broken() || !"https".equals(address.scheme) || address.userInfo) {
            refuse(call, "denied");
            return;
        }
        Background.onScreen(() -> answer(call, () -> {
            app().startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url).normalizeScheme()).addCategory(Intent.CATEGORY_BROWSABLE));
            call.resolve();
        }));
    }
}
