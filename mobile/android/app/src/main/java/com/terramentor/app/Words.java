package com.terramentor.app;

import android.content.Context;
import androidx.annotation.PluralsRes;

/** What a count is called, in the widget and in the reminder. */
final class Words {

    /** One line: the topics when there are any, for they are what the day is planned around. */
    static String of(Context context, DueCount count) {
        return switch (count.words) {
            case SIGN_IN -> context.getString(R.string.sign_in);
            case SIGN_IN_AGAIN -> context.getString(R.string.sign_in_again);
            case NOTHING -> context.getString(R.string.today_done);
            case TIME -> context.getString(R.string.today_time);
            case COUNT -> count.topics > 0 ? many(context, R.plurals.topics_today, count.topics) : many(context, R.plurals.due_count, count.cards);
        };
    }

    /** What {@link #of} leaves out, or null. */
    static String rest(Context context, DueCount count) {
        return both(count) ? many(context, R.plurals.due_count, count.cards) : null;
    }

    /** Everything, for the smallest widget. */
    static String brief(Context context, DueCount count) {
        if (!both(count)) return of(context, count);
        return many(context, R.plurals.topics_short, count.topics) + "\n" + many(context, R.plurals.cards_short, count.cards);
    }

    private static boolean both(DueCount count) {
        return count.words == DueCount.Words.COUNT && count.topics > 0 && count.cards > 0;
    }

    static String many(Context context, @PluralsRes int words, long count) {
        return context.getResources().getQuantityString(words, (int) Math.min(count, Integer.MAX_VALUE), number(count));
    }

    /** In the digits the site prints, whatever the phone's language. */
    static String number(long count) {
        return Long.toString(count);
    }

    private Words() {}
}
