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
import androidx.annotation.PluralsRes;
import androidx.annotation.RequiresApi;
import java.util.Map;

/** The home-screen widget: how many topics today has, and how many cards are due. */
public class ReviewWidget extends AppWidgetProvider {

    private static final long LEAST_WAIT_MS = 15 * 60 * 1000;
    /** dp; `minWidth` in xml/review_widget.xml. */
    private static final float LEAST_WIDTH = 110;
    /** The sizes in dp from which two counts fit beside each other, above each other, and beside each other in large. Larger text needs more of both. */
    private static final float PLACED_WIDTH = 150;
    private static final float PLACED_HEIGHT = 84;
    private static final float TALL_HEIGHT = 176;
    private static final float LARGE_WIDTH = 220;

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
        long change = state.nextChange(now / 1000) * 1000;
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
            new SizeF(PLACED_WIDTH * text, PLACED_HEIGHT * text), view(context, R.layout.review_widget, count),
            new SizeF(LEAST_WIDTH * text, TALL_HEIGHT * text), view(context, R.layout.review_widget_tall, count),
            new SizeF(LARGE_WIDTH * text, TALL_HEIGHT * text), view(context, R.layout.review_widget_large, count)));
    }

    /** Before Android 12: one look for the phone on its side and one for it upright, by the size the widget has now. */
    private static RemoteViews views(Context context, DueCount count, Bundle size) {
        float text = context.getResources().getConfiguration().fontScale;
        // On its side the widget is as wide as it gets and as low; upright it is the other way round. A home screen that tells no size gets the size the widget is placed in.
        int wide = size.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, Math.round(PLACED_WIDTH * text));
        int narrow = size.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, Math.round(PLACED_WIDTH * text));
        int low = size.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT);
        int high = size.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, Math.round(PLACED_HEIGHT * text));
        return new RemoteViews(view(context, layoutFor(wide, low, text), count), view(context, layoutFor(narrow, high, text), count));
    }

    /** The largest look that fits a size in dp. */
    static int layoutFor(int width, int height, float text) {
        if (height >= TALL_HEIGHT * text && width >= LARGE_WIDTH * text) return R.layout.review_widget_large;
        if (height >= TALL_HEIGHT * text && width >= LEAST_WIDTH * text) return R.layout.review_widget_tall;
        return height >= PLACED_HEIGHT * text && width >= PLACED_WIDTH * text ? R.layout.review_widget : R.layout.review_widget_low;
    }

    private static RemoteViews view(Context context, int layout, DueCount count) {
        RemoteViews view = new RemoteViews(context.getPackageName(), layout);
        boolean numbers = count.words == DueCount.Words.COUNT && layout != R.layout.review_widget_low;
        view.setViewVisibility(R.id.widget_counts, numbers ? View.VISIBLE : View.GONE);
        view.setViewVisibility(R.id.widget_said, numbers ? View.GONE : View.VISIBLE);
        if (numbers) {
            column(context, view, R.id.widget_topics, R.id.widget_topics_number, R.id.widget_topics_unit, R.plurals.topics_unit, R.plurals.topics_today, count.topics);
            column(context, view, R.id.widget_cards, R.id.widget_cards_number, R.id.widget_cards_unit, R.plurals.cards_unit, R.plurals.due_count, count.cards);
            view.setOnClickPendingIntent(R.id.widget_topics, MainActivity.openIntent(context, false));
            view.setOnClickPendingIntent(R.id.widget_cards, MainActivity.openIntent(context, true));
        } else {
            view.setTextViewText(R.id.widget_words, Words.brief(context, count));
        }
        // Around the numbers, which have their own.
        view.setContentDescription(android.R.id.background, numbers ? context.getString(R.string.widget_label) : Words.brief(context, count));
        view.setOnClickPendingIntent(android.R.id.background, MainActivity.openIntent(context, count.reviewsOnly()));
        return view;
    }

    private static void column(Context context, RemoteViews view, int column, int number, int unit, @PluralsRes int units, @PluralsRes int sentence, long count) {
        view.setViewVisibility(column, count > 0 ? View.VISIBLE : View.GONE);
        if (count == 0) return;
        view.setTextViewText(number, Words.number(count));
        view.setTextViewText(unit, Words.many(context, units, count));
        view.setContentDescription(column, Words.many(context, sentence, count));
    }
}
