package com.terramentor.app;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.SharedPreferences;
import java.time.DateTimeException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * What the app remembers outside the page: whose reviews it counts, their times, and the reminder. The session itself is not here.
 * Written with `commit`: the phone may end the app right after an alarm or a sign-out, and a lost write would ring twice or keep an account.
 */
@SuppressLint("ApplySharedPref")
final class PhoneState {

    private static final String DEFAULT_TIME = "09:00";
    private static PhoneState only;

    private final SharedPreferences kept;

    static synchronized PhoneState of(Context context) {
        if (only == null) only = new PhoneState(context.getApplicationContext().getSharedPreferences("phone", Context.MODE_PRIVATE));
        return only;
    }

    PhoneState(SharedPreferences kept) {
        this.kept = kept;
    }

    // Who is signed in

    DueCount.Account account() {
        String state = kept.getString("account", "");
        return state.equals("in") ? DueCount.Account.IN : state.equals("ended") ? DueCount.Account.ENDED : DueCount.Account.OUT;
    }

    /** Also after the session ended, so another account is noticed. */
    String accountId() {
        return kept.getString("accountId", null);
    }

    String email() {
        return kept.getString("email", "");
    }

    String cookieName() {
        return kept.getString("cookie", null);
    }

    long cookieLife() {
        return kept.getLong("cookieLife", 0);
    }

    synchronized void signedIn(String accountId, String email, String cookie, long cookieLife) {
        SharedPreferences.Editor edit = kept.edit();
        if (!accountId.equals(accountId())) edit.remove("due").remove("contact").remove("attempt");
        edit.putString("account", "in").putString("accountId", accountId).putString("email", email).putString("cookie", cookie)
            .putLong("cookieLife", cookieLife).remove("endedTold").commit();
    }

    synchronized void ended() {
        if (account() == DueCount.Account.IN) kept.edit().putString("account", "ended").commit();
    }

    /**
     * Everything about the account goes. That the phone was asked for its permission stays: it is the
     * phone's own answer. What the page kept is still there until {@link #wiped}.
     */
    synchronized void signedOut() {
        boolean asked = asked();
        kept.edit().clear().putBoolean("asked", asked).putBoolean("wipe", true).commit();
    }

    /** An earlier sign-out was cut off before the page's data was gone. */
    boolean mustWipe() {
        return kept.getBoolean("wipe", false);
    }

    /** Whether the page's data is somebody else's than this account's. */
    boolean mustWipeFor(String nextAccountId) {
        String last = accountId();
        return mustWipe() || (last != null && !last.equals(nextAccountId));
    }

    void wiped() {
        kept.edit().remove("wipe").commit();
    }

    // Review times

    DueTimes due() {
        String text = kept.getString("due", null);
        if (text == null) return null;
        try {
            return readDue(new JSONObject(text));
        } catch (JSONException e) {
            return null;
        }
    }

    /** Seconds since 1970; when the site last told the review times. */
    long contact() {
        return kept.getLong("contact", 0);
    }

    /**
     * The page asked the site for this list, or the app did and the site answered now. False when it
     * is not one the site would send. The newer of two lists stays.
     */
    boolean keepDue(JSONObject list, long now) {
        return keepDue(list, 0, now);
    }

    synchronized boolean keepDue(JSONObject list, long answered, long now) {
        DueTimes next;
        try {
            next = readDue(list);
        } catch (JSONException e) {
            return false;
        }
        if (next == null) return false;
        DueTimes held = due();
        long last = contact() > now ? 0 : contact();
        SharedPreferences.Editor edit = kept.edit().putLong("contact", Math.max(last, Math.max(answered, next.at)));
        if (held == null || held.at > now || next.at >= held.at) edit.putString("due", list.toString());
        edit.commit();
        return true;
    }

    private static DueTimes readDue(JSONObject list) throws JSONException {
        if (list.getInt("v") != 1) return null;
        JSONArray due = list.getJSONArray("due");
        if (due.length() > DueTimes.MOST) return null;
        long[] when = new long[due.length()];
        long[] many = new long[due.length()];
        for (int i = 0; i < when.length; i++) {
            when[i] = due.getJSONArray(i).getLong(0);
            many[i] = due.getJSONArray(i).getLong(1);
        }
        try {
            DueTimes read = DueTimes.of(Instant.parse(list.getString("at")).getEpochSecond(), list.getLong("owed"), when, many, list.getLong("until"));
            if (read == null || !list.has("topics")) return read;
            JSONObject plan = list.getJSONObject("topics");
            JSONArray days = plan.getJSONArray("days");
            JSONArray most = plan.has("reviews") ? plan.getJSONArray("reviews") : new JSONArray();
            return read.withPlan(LocalDate.parse(plan.getString("from")), numbers(days), numbers(most));
        } catch (DateTimeException e) {
            return null;
        }
    }

    private static long[] numbers(JSONArray list) throws JSONException {
        long[] read = new long[Math.min(list.length(), DueTimes.MOST)];
        for (int i = 0; i < read.length; i++) read[i] = list.getLong(i);
        return read;
    }

    DueCount count(long now) {
        return DueCount.at(account(), due(), contact(), now, ZoneId.systemDefault());
    }

    /** The next moment that can change by itself, or 0. */
    long nextChange(long now) {
        return DueCount.nextChange(account(), due(), contact(), now, ZoneId.systemDefault());
    }

    /** Milliseconds; when the app last asked the site by itself, as {@link Refresh} counts it. */
    long attempt() {
        return kept.getLong("attempt", 0);
    }

    void attempted(long nowMs) {
        kept.edit().putLong("attempt", nowMs).commit();
    }

    // The page's look

    /** Whether the page is dark: what it said last, or the phone's own mode when it follows that or has not said anything. */
    boolean isDark(boolean phoneIsDark) {
        return kept.getBoolean("dark", phoneIsDark);
    }

    void look(boolean dark, boolean followsPhone) {
        SharedPreferences.Editor edit = kept.edit();
        (followsPhone ? edit.remove("dark") : edit.putBoolean("dark", dark)).apply();
    }

    // The reminder

    boolean reminderWanted() {
        return kept.getBoolean("reminder", false);
    }

    LocalTime reminderTime() {
        return ReminderClock.parse(kept.getString("time", DEFAULT_TIME));
    }

    synchronized void setReminder(boolean on, LocalTime time, long nowMs) {
        SharedPreferences.Editor edit = kept.edit();
        // A new choice starts afresh: today's time still rings if it lies ahead.
        if (on != reminderWanted() || !time.equals(reminderTime())) edit.putLong("since", nowMs).remove("rangOn");
        edit.putBoolean("reminder", on).putString("time", time.toString()).commit();
    }

    /** Milliseconds; never later than now, or a clock set back would silence the reminder until it caught up. */
    synchronized long reminderSince(long nowMs) {
        long since = kept.getLong("since", 0);
        if (since <= nowMs) return since;
        kept.edit().putLong("since", nowMs).commit();
        return nowMs;
    }

    LocalDate rangOn() {
        String day = kept.getString("rangOn", null);
        return day == null ? null : LocalDate.parse(day);
    }

    void rang(LocalDate day) {
        kept.edit().putString("rangOn", day.toString()).commit();
    }

    /** Whether the reminder already said that the session ended; once is enough. */
    boolean endedTold() {
        return kept.getBoolean("endedTold", false);
    }

    void tellEnded() {
        kept.edit().putBoolean("endedTold", true).commit();
    }

    boolean asked() {
        return kept.getBoolean("asked", false);
    }

    void permissionAsked() {
        kept.edit().putBoolean("asked", true).commit();
    }
}
