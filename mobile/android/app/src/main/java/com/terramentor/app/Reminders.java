package com.terramentor.app;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import java.time.Instant;
import java.time.LocalTime;
import java.time.ZoneId;

/** The daily reminder: one inexact alarm, counted when it rings. */
final class Reminders {

    private static final String CHANNEL = "reviews";
    private static final int NOTICE = 1;

    /** Sets the next alarm, and rings when today's reminder is due. Runs on {@link Background#STATE}. */
    static void check(Context context, boolean appIsOpen) {
        PhoneState state = PhoneState.of(context);
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        PendingIntent alarm = AlarmReceiver.intent(context, AlarmReceiver.REMIND);
        if (!state.reminderWanted() || state.reminderTime() == null) {
            alarms.cancel(alarm);
            return;
        }
        long now = System.currentTimeMillis();
        ZoneId zone = ZoneId.systemDefault();
        ReminderClock clock = ReminderClock.at(now, zone, state.reminderTime(), state.rangOn(), state.reminderSince(now));
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, clock.next, alarm);
        if (!clock.ringNow) return;

        if (!appIsOpen) Refresh.ifDue(context);
        state.rang(Instant.ofEpochMilli(now).atZone(zone).toLocalDate());
        // With the app in front of the learner there is nothing to remind of.
        if (!appIsOpen) ring(context, state);
    }

    private static void ring(Context context, PhoneState state) {
        DueCount count = state.count(System.currentTimeMillis() / 1000);
        if (!count.worthAReminder() || !allowed(context)) return;
        boolean ended = count.words == DueCount.Words.SIGN_IN_AGAIN;
        if (ended) {
            if (state.endedTold()) return;
            state.tellEnded();
        }
        makeChannel(context);
        Notification notice = new NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(Words.of(context, count))
            .setContentText(ended ? context.getString(R.string.signed_out) : Words.rest(context, count))
            .setContentIntent(MainActivity.openIntent(context, count.reviewsOnly()))
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setAutoCancel(true)
            .build();
        try {
            NotificationManagerCompat.from(context).notify(NOTICE, notice);
        } catch (SecurityException e) {
            // The permission was taken away a moment ago.
        }
    }

    static void takeDown(Context context) {
        NotificationManagerCompat.from(context).cancel(NOTICE);
    }

    /** Made when it is first needed; from then on the phone lists it in its settings. */
    static void makeChannel(Context context) {
        NotificationChannel channel = new NotificationChannel(CHANNEL, context.getString(R.string.reminder_channel), NotificationManager.IMPORTANCE_DEFAULT);
        context.getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }

    /** The phone lets a reminder through. */
    static boolean allowed(Context context) {
        if (!permitted(context) || !NotificationManagerCompat.from(context).areNotificationsEnabled()) return false;
        NotificationChannel channel = context.getSystemService(NotificationManager.class).getNotificationChannel(CHANNEL);
        return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    static boolean permitted(Context context) {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
            || ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    private Reminders() {}
}
