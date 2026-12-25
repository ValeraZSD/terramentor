package com.terramentor.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import org.junit.Test;

public class ReminderClockTest {

    private static final ZoneId AMSTERDAM = ZoneId.of("Europe/Amsterdam");
    private static final LocalTime SEVEN = LocalTime.of(19, 0);
    private static final long LONG_AGO = ms("2026-01-01T00:00:00Z");

    private static long ms(String instant) {
        return Instant.parse(instant).toEpochMilli();
    }

    private static void clock(boolean ringNow, String next, ReminderClock got) {
        assertEquals(ringNow, got.ringNow);
        assertEquals(Instant.parse(next), Instant.ofEpochMilli(got.next));
    }

    private static ReminderClock at(String now, LocalTime time, String rangOn) {
        return ReminderClock.at(ms(now), AMSTERDAM, time, rangOn == null ? null : LocalDate.parse(rangOn), LONG_AGO);
    }

    @Test
    public void ringsOnceADayAtItsTime() {
        clock(false, "2026-07-10T17:00:00Z", at("2026-07-10T08:00:00Z", SEVEN, "2026-07-09"));
        clock(true, "2026-07-11T17:00:00Z", at("2026-07-10T17:00:00Z", SEVEN, "2026-07-09"));
        clock(false, "2026-07-11T17:00:00Z", at("2026-07-10T17:00:01Z", SEVEN, "2026-07-10"));
    }

    @Test
    public void aMissedReminderComesLateOnTheSameDayOnly() {
        clock(true, "2026-07-11T17:00:00Z", at("2026-07-10T21:59:00Z", SEVEN, "2026-07-01"));
        // Off for a week, switched on after midnight: the missed days are gone.
        clock(false, "2026-07-10T17:00:00Z", at("2026-07-09T22:01:00Z", SEVEN, "2026-07-01"));
        // An alarm that the phone held back past midnight is yesterday's.
        clock(false, "2026-07-11T21:30:00Z", at("2026-07-10T22:15:00Z", LocalTime.of(23, 30), "2026-07-09"));
    }

    @Test
    public void aTimeChosenAfterItPassedIsTomorrows() {
        long now = ms("2026-07-10T18:00:00Z");
        clock(false, "2026-07-11T17:00:00Z", ReminderClock.at(now, AMSTERDAM, SEVEN, null, now));
        clock(false, "2026-07-10T18:30:00Z", ReminderClock.at(now, AMSTERDAM, LocalTime.of(20, 30), null, now));
    }

    @Test
    public void theClockChangesMoveItsMoment() {
        // Summer time starts on 29 March 2026 at 02:00 and ends on 25 October 2026 at 03:00.
        clock(false, "2026-03-29T17:00:00Z", at("2026-03-28T18:30:00Z", SEVEN, "2026-03-28"));
        clock(false, "2026-10-25T18:00:00Z", at("2026-10-24T17:30:00Z", SEVEN, "2026-10-24"));
        LocalTime halfPastTwo = LocalTime.of(2, 30);
        // 02:30 does not exist that day: 03:30 summer time.
        clock(false, "2026-03-29T01:30:00Z", at("2026-03-28T12:00:00Z", halfPastTwo, "2026-03-28"));
        // 02:30 comes twice: the first rings, the second does not.
        clock(false, "2026-10-25T00:30:00Z", at("2026-10-24T12:00:00Z", halfPastTwo, "2026-10-24"));
        clock(false, "2026-10-26T01:30:00Z", at("2026-10-25T01:30:00Z", halfPastTwo, "2026-10-25"));
    }

    @Test
    public void anotherZoneMeansItsOwnEvening() {
        long now = ms("2026-07-10T12:00:00Z");
        LocalDate yesterday = LocalDate.parse("2026-07-09");
        clock(false, "2026-07-10T23:00:00Z", ReminderClock.at(now, ZoneId.of("America/New_York"), SEVEN, yesterday, LONG_AGO));
        // Seven has passed in Tokyo and nothing has rung today.
        clock(true, "2026-07-11T10:00:00Z", ReminderClock.at(now, ZoneId.of("Asia/Tokyo"), SEVEN, yesterday, LONG_AGO));
    }

    @Test
    public void readsOnlyAClockTime() {
        assertEquals(LocalTime.of(7, 5), ReminderClock.parse("07:05"));
        for (String text : new String[] { null, "", "7:05", "24:00", "07:60", "07:05:00", "07:05 " }) assertNull(ReminderClock.parse(text));
    }
}
