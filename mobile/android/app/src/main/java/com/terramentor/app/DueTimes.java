package com.terramentor.app;

import java.time.LocalDate;
import java.time.temporal.ChronoUnit;

/** What the site told about the days ahead: the reviews owed at one moment and when more comes due, in seconds since 1970, and how many topics each day has. */
final class DueTimes {

    static final int MOST = 4000;
    /** Of cards at one moment, and of topics on one day. */
    private static final long MOST_AT_ONCE = 10_000_000L;
    private static final int MOST_DAYS = 60;

    final long at;
    final long owed;
    final long[] when;
    final long[] many;
    /** Nothing is known past this moment. */
    final long until;
    /** The first day of the plan, or null when the site told none; {@link #topics} has a number for it and for each day after it. */
    private final LocalDate from;
    private final long[] topics;

    private DueTimes(long at, long owed, long[] when, long[] many, long until, LocalDate from, long[] topics) {
        this.at = at;
        this.owed = owed;
        this.when = when;
        this.many = many;
        this.until = until;
        this.from = from;
        this.topics = topics;
    }

    /** Null when the list is not one the site would send. */
    static DueTimes of(long at, long owed, long[] when, long[] many, long until) {
        if (at <= 0 || until < at || owed < 0 || owed > MOST_AT_ONCE || when.length != many.length || when.length > MOST) return null;
        for (int i = 0; i < when.length; i++) {
            if (when[i] <= 0 || many[i] < 1 || many[i] > MOST_AT_ONCE || (i > 0 && when[i] < when[i - 1])) return null;
        }
        return new DueTimes(at, owed, when.clone(), many.clone(), until, null, new long[0]);
    }

    /** The same with a plan. Null when it is not one the site would send. */
    DueTimes withTopics(LocalDate from, long[] topics) {
        if (topics.length == 0 || topics.length > MOST_DAYS) return null;
        for (long count : topics) {
            if (count < 0 || count > MOST_AT_ONCE) return null;
        }
        return new DueTimes(at, owed, when, many, until, from, topics.clone());
    }

    long dueBy(long now) {
        long count = owed;
        for (int i = 0; i < when.length && when[i] <= now; i++) count += many[i];
        return count;
    }

    /** Before the first day it is the first day's number, as on the site; after the last one the last day's, for what is not done stays planned. */
    long topicsOn(LocalDate day) {
        if (from == null) return 0;
        return topics[(int) Math.max(0, Math.min(ChronoUnit.DAYS.between(from, day), topics.length - 1))];
    }

    /** The next moment more comes due, or 0. */
    long nextAfter(long now) {
        for (long moment : when) {
            if (moment > now) return moment;
        }
        return 0;
    }
}
