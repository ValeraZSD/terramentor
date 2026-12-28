package com.terramentor.app;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;

/** What the widget and the reminder may say about today. */
final class DueCount {

    enum Account { OUT, ENDED, IN }

    enum Words {
        /** Nobody has signed in. */
        SIGN_IN,
        /** The site ended the session. */
        SIGN_IN_AGAIN,
        /** {@link DueCount#topics} and {@link DueCount#cards}; one of them can be 0. */
        COUNT,
        NOTHING,
        /** Something, without a number: the last contact is too old for one. */
        TIME
    }

    static final long FRESH_SECONDS = 26 * 3600;
    /** A phone's clock may run this far behind the site's. */
    private static final long CLOCK_SLACK_SECONDS = 600;

    final Words words;
    /** Planned for today. */
    final long topics;
    /** To review now. */
    final long cards;

    private DueCount(Words words, long topics, long cards) {
        this.words = words;
        this.topics = topics;
        this.cards = cards;
    }

    /**
     * @param due     what the site told, or null
     * @param contact when the site last answered
     * @param zone    the phone's: its day is the learner's
     */
    static DueCount at(Account account, DueTimes due, long contact, long now, ZoneId zone) {
        if (account == Account.OUT) return new DueCount(Words.SIGN_IN, 0, 0);
        if (account == Account.ENDED) return new DueCount(Words.SIGN_IN_AGAIN, 0, 0);
        if (due == null) return new DueCount(Words.TIME, 0, 0);
        LocalDate today = dayOf(now, zone);
        long topics = due.topicsOn(today);
        long cards = due.dueBy(now, today);
        boolean fresh = now - contact <= FRESH_SECONDS && contact - now <= CLOCK_SLACK_SECONDS && now <= due.until;
        Words words = !fresh ? Words.TIME : topics == 0 && cards == 0 ? Words.NOTHING : Words.COUNT;
        return new DueCount(words, topics, cards);
    }

    private static LocalDate dayOf(long now, ZoneId zone) {
        return Instant.ofEpochSecond(now).atZone(zone).toLocalDate();
    }

    /** Reviews are all there is: the learner is taken to them, and otherwise to Today. */
    boolean reviewsOnly() {
        return topics == 0 && cards > 0;
    }

    /** Whether a reminder has something to say. A stored list that holds nothing to do is no reason to ring, however old. */
    boolean worthAReminder() {
        return words == Words.SIGN_IN_AGAIN || topics > 0 || cards > 0;
    }

    /** The next moment the words can change by themselves, or 0. */
    static long nextChange(Account account, DueTimes due, long contact, long now, ZoneId zone) {
        if (account != Account.IN || due == null) return 0;
        long next = due.nextAfter(now);
        LocalDate today = dayOf(now, zone);
        // The numbers are good for 26 hours, so for two midnights at most.
        LocalDate other = today.plusDays(1);
        if (due.sameOn(other, today)) other = other.plusDays(1);
        long midnight = due.sameOn(other, today) ? 0 : other.atStartOfDay(zone).toEpochSecond();
        for (long end : new long[] { midnight, contact + FRESH_SECONDS + 1, due.until + 1 }) {
            if (end > now && (next == 0 || end < next)) next = end;
        }
        return at(account, due, contact, now, zone).words == Words.TIME ? 0 : next;
    }
}
