package com.terramentor.app;

import android.content.Context;

/** What a count is called, in the widget and in the reminder. */
final class Words {

    static String of(Context context, DueCount count) {
        return switch (count.words) {
            case SIGN_IN -> context.getString(R.string.sign_in);
            case SIGN_IN_AGAIN -> context.getString(R.string.sign_in_again);
            case NOTHING -> context.getString(R.string.due_nothing);
            case TIME -> context.getString(R.string.due_time);
            case COUNT -> {
                int many = (int) Math.min(count.count, Integer.MAX_VALUE);
                yield context.getResources().getQuantityString(R.plurals.due_count, many, number(count));
            }
        };
    }

    /** In the digits the site prints, whatever the phone's language. */
    static String number(DueCount count) {
        return Long.toString(count.count);
    }

    private Words() {}
}
