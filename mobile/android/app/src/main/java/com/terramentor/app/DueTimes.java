package com.terramentor.app;

/** The review times the site gave: what was owed at one moment, and when more comes due. Seconds since 1970. */
final class DueTimes {

    static final int MOST = 4000;
    private static final long MOST_CARDS = 10_000_000L;

    final long at;
    final long owed;
    final long[] when;
    final long[] many;
    /** Nothing is known past this moment. */
    final long until;

    private DueTimes(long at, long owed, long[] when, long[] many, long until) {
        this.at = at;
        this.owed = owed;
        this.when = when;
        this.many = many;
        this.until = until;
    }

    /** Null when the list is not one the site would send. */
    static DueTimes of(long at, long owed, long[] when, long[] many, long until) {
        if (at <= 0 || until < at || owed < 0 || owed > MOST_CARDS || when.length != many.length || when.length > MOST) return null;
        for (int i = 0; i < when.length; i++) {
            if (when[i] <= 0 || many[i] < 1 || many[i] > MOST_CARDS || (i > 0 && when[i] < when[i - 1])) return null;
        }
        return new DueTimes(at, owed, when.clone(), many.clone(), until);
    }

    long dueBy(long now) {
        long count = owed;
        for (int i = 0; i < when.length && when[i] <= now; i++) count += many[i];
        return count;
    }

    /** The next moment more comes due, or 0. */
    long nextAfter(long now) {
        for (long moment : when) {
            if (moment > now) return moment;
        }
        return 0;
    }
}
