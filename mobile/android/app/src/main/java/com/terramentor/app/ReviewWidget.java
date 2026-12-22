package com.terramentor.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;
import android.util.SizeF;
import android.view.View;
import android.widget.RemoteViews;
import java.util.Map;

/** The home-screen widget: how many cards are due. */
public class ReviewWidget extends AppWidgetProvider {

    private static final long LEAST_WAIT_MS = 15 * 60 * 1000;
    /** dp; `minWidth` in xml/review_widget.xml. */
    private static final float LEAST_WIDTH = 110;

    @Override
    public void onUpdate(Context context, AppWidgetManager widgets, int[] ids) {
        draw(context);
    }

    @Override
    public void onDisabled(Context context) {
        context.getSystemService(AlarmManager.class).cancel(AlarmReceiver.intent(context, AlarmReceiver.COUNT));
    }

    /** Draws every widget and sets the moment its words may change next. */
    static void draw(Context context) {
        AppWidgetManager widgets = AppWidgetManager.getInstance(context);
        // A phone without home-screen widgets has no manager for them.
        if (widgets == null) return;
        ComponentName name = new ComponentName(context, ReviewWidget.class);
        if (widgets.getAppWidgetIds(name).length == 0) return;

        PhoneState state = PhoneState.of(context);
        long now = System.currentTimeMillis();
        widgets.updateAppWidget(name, views(context, state.count(now / 1000)));

        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        PendingIntent alarm = AlarmReceiver.intent(context, AlarmReceiver.COUNT);
        if (state.account() != DueCount.Account.IN) {
            alarms.cancel(alarm);
            return;
        }
        long change = DueCount.nextChange(state.account(), state.due(), state.contact(), now / 1000) * 1000;
        long refresh = Refresh.nextAt(state, now);
        long next = Math.max(change == 0 ? refresh : Math.min(change, refresh), now + LEAST_WAIT_MS);
        // Without waking the phone: nobody reads a home screen that is off.
        alarms.set(AlarmManager.RTC, next, alarm);
    }

    /** One look for each size; the phone picks, also while the learner resizes it. */
    private static RemoteViews views(Context context, DueCount count) {
        RemoteViews low = view(context, R.layout.review_widget_low, count);
        RemoteViews placed = view(context, R.layout.review_widget, count);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return new RemoteViews(low, placed);
        // The heights from which each fits. Larger text needs more of it.
        float text = context.getResources().getConfiguration().fontScale;
        return new RemoteViews(Map.of(
            new SizeF(LEAST_WIDTH, 0), low,
            new SizeF(LEAST_WIDTH, 84 * text), placed,
            new SizeF(LEAST_WIDTH, 160 * text), view(context, R.layout.review_widget_tall, count)));
    }

    private static RemoteViews view(Context context, int layout, DueCount count) {
        RemoteViews view = new RemoteViews(context.getPackageName(), layout);
        boolean number = count.words == DueCount.Words.COUNT;
        view.setViewVisibility(R.id.widget_number, number ? View.VISIBLE : View.GONE);
        view.setViewVisibility(R.id.widget_unit, number ? View.VISIBLE : View.GONE);
        view.setViewVisibility(R.id.widget_words, number ? View.GONE : View.VISIBLE);
        if (number) view.setTextViewText(R.id.widget_number, Words.number(count));
        else view.setTextViewText(R.id.widget_words, Words.of(context, count));
        view.setContentDescription(android.R.id.background, Words.of(context, count));
        view.setOnClickPendingIntent(android.R.id.background, MainActivity.reviewIntent(context));
        return view;
    }
}
