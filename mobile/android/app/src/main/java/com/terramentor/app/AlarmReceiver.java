package com.terramentor.app;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** The app's own alarms, and the moments after which the phone has forgotten them or tells the time or its words differently. */
public class AlarmReceiver extends BroadcastReceiver {

    static final String REMIND = "com.terramentor.app.REMIND";
    static final String COUNT = "com.terramentor.app.COUNT";

    static PendingIntent intent(Context context, String action) {
        Intent intent = new Intent(action).setClass(context, AlarmReceiver.class);
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction() == null ? "" : intent.getAction();
        switch (action) {
            case REMIND, COUNT, Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, Intent.ACTION_TIMEZONE_CHANGED, Intent.ACTION_TIME_CHANGED, Intent.ACTION_LOCALE_CHANGED -> {}
            default -> {
                return;
            }
        }
        PendingResult result = goAsync();
        Context app = context.getApplicationContext();
        Background.STATE.execute(() -> {
            try {
                if (action.equals(COUNT)) Refresh.ifDue(app);
                Reminders.check(app, MainActivity.inFront());
                ReviewWidget.draw(app);
            } finally {
                result.finish();
            }
        });
    }
}
