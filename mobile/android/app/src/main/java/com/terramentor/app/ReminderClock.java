package com.terramentor.app;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;

/** When the daily reminder rings: once a day at the chosen time of the place the phone is in. */
final class ReminderClock {

    /** Today's reminder is due now: at its time, or late on the same day. */
    final boolean ringNow;
    /** The next one after that, in milliseconds since 1970. */
    final long next;

    private ReminderClock(boolean ringNow, long next) {
        this.ringNow = ringNow;
        this.next = next;
    }

    /**
     * @param rangOn the day the last reminder rang, or null
     * @param since  when the learner chose this time: a time that had passed by then is tomorrow's
     */
    static ReminderClock at(long now, ZoneId zone, LocalTime time, LocalDate rangOn, long since) {
        LocalDate today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate();
        long moment = momentOn(today, time, zone);
        boolean rang = today.equals(rangOn);
        if (!rang && now < moment) return new ReminderClock(false, moment);
        return new ReminderClock(!rang && since <= moment, momentOn(today.plusDays(1), time, zone));
    }

    /** A time the clocks skip moves on by the skipped hour; one they repeat is the first of the two. */
    private static long momentOn(LocalDate day, LocalTime time, ZoneId zone) {
        return ZonedDateTime.of(day, time, zone).toInstant().toEpochMilli();
    }

    /** 'HH:MM', or null. */
    static LocalTime parse(String text) {
        if (text == null || !text.matches("([01][0-9]|2[0-3]):[0-5][0-9]")) return null;
        return LocalTime.parse(text);
    }
}
