package com.terramentor.app;

import android.content.Context;
import java.io.IOException;
import org.json.JSONException;
import org.json.JSONObject;

/** Asks the site for the review times without the page, at most once a day. */
final class Refresh {

    static final long EVERY_MS = 20 * 3600 * 1000L;
    /** After no answer, which is most often a phone that has just been switched on or is in flight mode. */
    static final long AGAIN_MS = 3600 * 1000L;

    /** Milliseconds since 1970: when the app may ask again. */
    static long nextAt(PhoneState state, long now) {
        long last = state.attempt();
        return last > now ? now : last + EVERY_MS;
    }

    /** The attempt made at {@code now} came to nothing. */
    static void failed(PhoneState state, long now) {
        state.attempted(now - EVERY_MS + AGAIN_MS);
    }

    /** The site itself spoke. The rest is a server that is starting, too busy or not there. */
    static boolean isAnswer(int status) {
        return status < 500 && status != 429;
    }

    /** Runs on {@link Background#STATE}. */
    static void ifDue(Context context) {
        PhoneState state = PhoneState.of(context);
        long now = System.currentTimeMillis();
        if (state.account() != DueCount.Account.IN || nextAt(state, now) > now) return;
        String cookie = state.cookieName();
        String session = SessionCookie.read(cookie);
        if (session == null) return;
        state.attempted(now);
        SiteClient.Answer answer;
        try {
            answer = SiteClient.get("/site/app/due.json", cookie + "=" + session);
        } catch (IOException e) {
            failed(state, now);
            return;
        }
        if (!isAnswer(answer.status)) {
            failed(state, now);
            return;
        }
        // The answer is about the session that asked, which may have been replaced meanwhile.
        if (!session.equals(SessionCookie.read(cookie))) return;
        if (answer.status == 401) {
            state.ended();
            SessionCookie.clear(cookie);
        } else if (answer.status == 200) {
            long seconds = System.currentTimeMillis() / 1000;
            try {
                state.keepDue(new JSONObject(answer.text), seconds, seconds);
            } catch (JSONException e) {
                // Not the list: what is stored stays.
            }
        }
    }

    private Refresh() {}
}
