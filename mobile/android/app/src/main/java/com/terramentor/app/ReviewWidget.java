package com.terramentor.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;
import android.os.Bundle;
import android.util.SizeF;
import android.view.View;
import android.widget.RemoteViews;
import androidx.annotation.RequiresApi;
import java.util.Map;

/** The home-screen widget: how many cards are due. */
public class ReviewWidget extends AppWidgetProvider {

    private static final long LEAST_WAIT_MS = 15 * 60 * 1000;
    /** dp; `minWidth` in xml/review_widget.xml. */
    private static final float LEAST_WIDTH = 110;
    /** The heights in dp from which each look fits. Larger text needs more of it. */
    private static final float PLACED_FROM = 84;
    private static final float TALL_FROM = 160;

    @Override
    public void onUpdate(Context context, AppWidgetManager widgets, int[] ids) {
        draw(context);
    }

    /** From Android 12 on, the phone picks the look for a new size by itself. */
    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager widgets, int id, Bundle size) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) draw(context);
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
        int[] ids = widgets.getAppWidgetIds(name);
        if (ids.length == 0) return;

        PhoneState state = PhoneState.of(context);
        long now = System.currentTimeMillis();
        DueCount count = state.count(now / 1000);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) widgets.updateAppWidget(name, views(context, count));
        else for (int id : ids) widgets.updateAppWidget(id, views(context, count, widgets.getAppWidgetOptions(id)));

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
    @RequiresApi(Build.VERSION_CODES.S)
    private static RemoteViews views(Context context, DueCount count) {
        float text = context.getResources().getConfiguration().fontScale;
        return new RemoteViews(Map.of(
            new SizeF(LEAST_WIDTH, 0), view(context, R.layout.review_widget_low, count),
            new SizeF(LEAST_WIDTH, PLACED_FROM * text), view(context, R.layout.review_widget, count),
            new SizeF(LEAST_WIDTH, TALL_FROM * text), view(context, R.layout.review_widget_tall, count)));
    }

    /** Before Android 12: one look for the phone on its side and one for it upright, by the size the widget has now. */
    private static RemoteViews views(Context context, DueCount count, Bundle size) {
        float text = context.getResources().getConfiguration().fontScale;
        int onItsSide = size.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT);
        int upright = size.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, Math.round(PLACED_FROM * text));
        return new RemoteViews(view(context, layoutFor(onItsSide, text), count), view(context, layoutFor(upright, text), count));
    }

    /** The largest look that fits a height in dp. */
    static int layoutFor(int height, float text) {
        if (height >= TALL_FROM * text) return R.layout.review_widget_tall;
        return height >= PLACED_FROM * text ? R.layout.review_widget : R.layout.review_widget_low;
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
