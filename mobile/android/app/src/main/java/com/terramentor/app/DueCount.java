package com.terramentor.app;

/** What the widget and the reminder may say about reviews now. */
final class DueCount {

    enum Account { OUT, ENDED, IN }

    enum Words {
        /** Nobody has signed in. */
        SIGN_IN,
        /** The site ended the session. */
        SIGN_IN_AGAIN,
        /** {@link DueCount#count} reviews. */
        COUNT,
        NOTHING,
        /** Reviews, without a number: the last contact is too old for one. */
        TIME
    }

    static final long FRESH_SECONDS = 26 * 3600;
    /** A phone's clock may run this far behind the site's. */
    private static final long CLOCK_SLACK_SECONDS = 600;

    final Words words;
    final long count;

    private DueCount(Words words, long count) {
        this.words = words;
        this.count = count;
    }

    /**
     * @param due     the stored review times, or null
     * @param contact when the site last answered
     */
    static DueCount at(Account account, DueTimes due, long contact, long now) {
        if (account == Account.OUT) return new DueCount(Words.SIGN_IN, 0);
        if (account == Account.ENDED) return new DueCount(Words.SIGN_IN_AGAIN, 0);
        if (due == null) return new DueCount(Words.TIME, 0);
        long count = due.dueBy(now);
        boolean fresh = now - contact <= FRESH_SECONDS && contact - now <= CLOCK_SLACK_SECONDS && now <= due.until;
        if (!fresh) return new DueCount(Words.TIME, count);
        return count == 0 ? new DueCount(Words.NOTHING, 0) : new DueCount(Words.COUNT, count);
    }

    /** Whether a reminder has something to say. A stored list that holds nothing due is no reason to ring, however old. */
    boolean worthAReminder() {
        return words == Words.SIGN_IN_AGAIN || count > 0;
    }

    /** The next moment the words can change by themselves, or 0. */
    static long nextChange(Account account, DueTimes due, long contact, long now) {
        if (account != Account.IN || due == null) return 0;
        long next = due.nextAfter(now);
        for (long end : new long[] { contact + FRESH_SECONDS + 1, due.until + 1 }) {
            if (end > now && (next == 0 || end < next)) next = end;
        }
        return at(account, due, contact, now).words == Words.TIME ? 0 : next;
    }
}
