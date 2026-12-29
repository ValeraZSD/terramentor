package com.terramentor.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import org.junit.Test;

public class DueCountTest {

    private static final long NOON = 1_800_000_000L;
    private static final long HOUR = 3600;
    private static final long DAY = 24 * HOUR;
    /** Where it is noon then, on Friday 15 January. */
    private static final ZoneId ZONE = ZoneOffset.ofHours(4);
    private static final LocalDate FRIDAY = LocalDate.of(2027, 1, 15);
    private static final long MIDNIGHT = NOON + 12 * HOUR;

    /** 3 owed at noon, 2 more at one, 5 more at six the next morning. */
    private final DueTimes due = DueTimes.of(NOON, 3, new long[] { NOON + HOUR, NOON + 18 * HOUR }, new long[] { 2, 5 }, NOON + 60 * DAY);
    private final DueTimes none = DueTimes.of(NOON, 0, new long[0], new long[0], NOON + 60 * DAY);

    private static DueCount at(DueCount.Account account, DueTimes due, long contact, long now) {
        return DueCount.at(account, due, contact, now, ZONE);
    }

    private static long nextChange(DueCount.Account account, DueTimes due, long contact, long now) {
        return DueCount.nextChange(account, due, contact, now, ZONE);
    }

    private static void says(DueCount.Words words, long cards, DueCount got) {
        assertEquals(words, got.words);
        assertEquals(cards, got.cards);
    }

    private static void says(DueCount.Words words, long topics, long cards, DueCount got) {
        says(words, cards, got);
        assertEquals(topics, got.topics);
    }

    @Test
    public void countsWhatIsOwedAndWhatCameDueSince() {
        says(DueCount.Words.COUNT, 3, at(DueCount.Account.IN, due, NOON, NOON));
        says(DueCount.Words.COUNT, 3, at(DueCount.Account.IN, due, NOON, NOON + HOUR - 1));
        says(DueCount.Words.COUNT, 5, at(DueCount.Account.IN, due, NOON, NOON + HOUR));
        says(DueCount.Words.COUNT, 10, at(DueCount.Account.IN, due, NOON, NOON + 20 * HOUR));
    }

    @Test
    public void nothingIsSaidOnlyWhenItIsKnown() {
        DueTimes later = DueTimes.of(NOON, 0, new long[] { NOON + HOUR }, new long[] { 1 }, NOON + DAY * 60);
        says(DueCount.Words.NOTHING, 0, at(DueCount.Account.IN, later, NOON, NOON));
        says(DueCount.Words.COUNT, 1, at(DueCount.Account.IN, later, NOON, NOON + HOUR));
        assertEquals(DueCount.Words.TIME, at(DueCount.Account.IN, null, 0, NOON).words);
        assertEquals(DueCount.Words.TIME, at(DueCount.Account.IN, later, NOON, NOON + 27 * HOUR).words);
        // A list cut short at its end says nothing about later.
        DueTimes cut = DueTimes.of(NOON, 0, new long[] { NOON + HOUR }, new long[] { 1 }, NOON + HOUR);
        assertEquals(DueCount.Words.TIME, at(DueCount.Account.IN, cut, NOON, NOON + 2 * HOUR).words);
    }

    @Test
    public void theNumberGoesAfter26HoursWithoutContact() {
        assertEquals(DueCount.Words.COUNT, at(DueCount.Account.IN, due, NOON, NOON + 26 * HOUR).words);
        assertEquals(DueCount.Words.TIME, at(DueCount.Account.IN, due, NOON, NOON + 26 * HOUR + 1).words);
        // A later contact keeps it, although the list itself is older.
        assertEquals(DueCount.Words.COUNT, at(DueCount.Account.IN, due, NOON + 25 * HOUR, NOON + 40 * HOUR).words);
        // A clock that was set back makes the age unknown.
        assertEquals(DueCount.Words.TIME, at(DueCount.Account.IN, due, NOON, NOON - 5 * HOUR).words);
    }

    @Test
    public void signedOutHidesEveryNumber() {
        says(DueCount.Words.SIGN_IN, 0, at(DueCount.Account.OUT, due, NOON, NOON));
        says(DueCount.Words.SIGN_IN_AGAIN, 0, at(DueCount.Account.ENDED, due, NOON, NOON));
    }

    @Test
    public void aReminderRingsOnlyForSomething() {
        assertTrue(at(DueCount.Account.IN, due, NOON, NOON).worthAReminder());
        assertTrue(at(DueCount.Account.IN, due, NOON, NOON + 3 * DAY).worthAReminder());
        assertFalse(at(DueCount.Account.IN, none, NOON, NOON).worthAReminder());
        assertFalse(at(DueCount.Account.IN, none, NOON, NOON + 3 * DAY).worthAReminder());
        assertFalse(at(DueCount.Account.IN, null, 0, NOON).worthAReminder());
        assertFalse(at(DueCount.Account.OUT, due, NOON, NOON).worthAReminder());
        assertTrue(at(DueCount.Account.ENDED, due, NOON, NOON).worthAReminder());
    }

    @Test
    public void theWidgetWakesForTheNextChangeOnly() {
        assertEquals(NOON + HOUR, nextChange(DueCount.Account.IN, due, NOON, NOON));
        assertEquals(NOON + 18 * HOUR, nextChange(DueCount.Account.IN, due, NOON, NOON + HOUR));
        assertEquals(NOON + 26 * HOUR + 1, nextChange(DueCount.Account.IN, due, NOON, NOON + 19 * HOUR));
        assertEquals(0, nextChange(DueCount.Account.IN, due, NOON, NOON + 30 * HOUR));
        assertEquals(0, nextChange(DueCount.Account.OUT, due, NOON, NOON));
    }

    @Test
    public void theTopicsAreThoseOfTheDayOnThePhone() {
        DueTimes planned = none.withTopics(FRIDAY, new long[] { 3, 5, 0 });
        says(DueCount.Words.COUNT, 3, 0, at(DueCount.Account.IN, planned, NOON, NOON));
        says(DueCount.Words.COUNT, 3, 0, at(DueCount.Account.IN, planned, NOON, MIDNIGHT - 1));
        says(DueCount.Words.COUNT, 5, 0, at(DueCount.Account.IN, planned, NOON, MIDNIGHT));
        says(DueCount.Words.NOTHING, 0, 0, at(DueCount.Account.IN, planned, NOON + 20 * HOUR, MIDNIGHT + DAY));
        says(DueCount.Words.COUNT, 3, 5, at(DueCount.Account.IN, due.withTopics(FRIDAY, new long[] { 3, 5, 0 }), NOON, NOON + HOUR));
        // The site can be a day ahead of the phone, and then it shows its first day there too.
        says(DueCount.Words.COUNT, 5, 0, at(DueCount.Account.IN, none.withTopics(FRIDAY.plusDays(1), new long[] { 5, 0, 0 }), NOON, NOON));
        // A site that says nothing about topics.
        says(DueCount.Words.COUNT, 0, 3, at(DueCount.Account.IN, due, NOON, NOON));
    }

    @Test
    public void aTapGoesToTheReviewOnlyWhenThereIsNothingElse() {
        assertTrue(at(DueCount.Account.IN, due, NOON, NOON).reviewsOnly());
        assertFalse(at(DueCount.Account.IN, due.withTopics(FRIDAY, new long[] { 1 }), NOON, NOON).reviewsOnly());
        assertFalse(at(DueCount.Account.IN, none, NOON, NOON).reviewsOnly());
        assertFalse(at(DueCount.Account.ENDED, due, NOON, NOON).reviewsOnly());
    }

    @Test
    public void anOldPlanStillRingsButGivesNoNumber() {
        DueTimes planned = none.withTopics(FRIDAY, new long[] { 0, 2, 4 });
        assertFalse(at(DueCount.Account.IN, planned, NOON, NOON).worthAReminder());
        assertTrue(at(DueCount.Account.IN, planned, NOON, MIDNIGHT).worthAReminder());
        DueCount old = at(DueCount.Account.IN, planned, NOON, NOON + 9 * DAY);
        assertEquals(DueCount.Words.TIME, old.words);
        assertTrue(old.worthAReminder());
        assertFalse(at(DueCount.Account.IN, none.withTopics(FRIDAY, new long[] { 3, 5, 0 }), NOON, NOON + 9 * DAY).worthAReminder());
        says(DueCount.Words.SIGN_IN, 0, 0, at(DueCount.Account.OUT, planned, NOON, MIDNIGHT));
        says(DueCount.Words.SIGN_IN_AGAIN, 0, 0, at(DueCount.Account.ENDED, planned, NOON, MIDNIGHT));
    }

    @Test
    public void theWidgetWakesAtMidnightWhenTheNextDayHasAnotherCount() {
        assertEquals(MIDNIGHT, nextChange(DueCount.Account.IN, none.withTopics(FRIDAY, new long[] { 3, 5, 0 }), NOON, NOON));
        assertEquals(NOON + HOUR, nextChange(DueCount.Account.IN, due.withTopics(FRIDAY, new long[] { 3, 5, 0 }), NOON, NOON));
        assertEquals(NOON + 26 * HOUR + 1, nextChange(DueCount.Account.IN, none.withTopics(FRIDAY, new long[] { 3, 3, 0 }), NOON, NOON));
        // The site answered late in the evening, so its numbers are still good after the second midnight.
        assertEquals(MIDNIGHT + DAY, nextChange(DueCount.Account.IN, none.withTopics(FRIDAY, new long[] { 3, 3, 5 }), MIDNIGHT - HOUR, MIDNIGHT - HOUR));
        // An hour is skipped here at two in the morning: midnight is still midnight.
        ZoneId amsterdam = ZoneId.of("Europe/Amsterdam");
        LocalDate day = LocalDate.of(2027, 3, 28);
        long morning = day.atTime(9, 0).atZone(amsterdam).toEpochSecond();
        DueTimes spring = DueTimes.of(morning, 0, new long[0], new long[0], morning + 60 * DAY).withTopics(day, new long[] { 1, 2, 3 });
        assertEquals(day.plusDays(1).atStartOfDay(amsterdam).toEpochSecond(), DueCount.nextChange(DueCount.Account.IN, spring, morning, morning, amsterdam));
    }

    @Test
    public void noMoreCardsThanTheDayAsksFor() {
        // 3 now and 5 from one o'clock; tomorrow is a day off, the day after asks for all.
        DueTimes planned = due.withPlan(FRIDAY, new long[] { 0, 0, 0 }, new long[] { 4, 0, -1 });
        says(DueCount.Words.COUNT, 3, at(DueCount.Account.IN, planned, NOON, NOON));
        says(DueCount.Words.COUNT, 4, at(DueCount.Account.IN, planned, NOON, NOON + HOUR));
        DueCount off = at(DueCount.Account.IN, planned, NOON, MIDNIGHT + 9 * HOUR);
        says(DueCount.Words.NOTHING, 0, off);
        assertFalse(off.worthAReminder());
        says(DueCount.Words.COUNT, 10, at(DueCount.Account.IN, planned, MIDNIGHT, MIDNIGHT + DAY));
        // Past the days it was told about, all of it.
        assertTrue(at(DueCount.Account.IN, planned, NOON, NOON + 9 * DAY).worthAReminder());
        assertEquals(MIDNIGHT, nextChange(DueCount.Account.IN, planned, NOON, NOON + HOUR));
        assertEquals(MIDNIGHT + DAY, nextChange(DueCount.Account.IN, planned, MIDNIGHT, MIDNIGHT + 7 * HOUR));
    }

    @Test
    public void aPlanTheSiteWouldNotSendIsRefused() {
        assertNull(due.withPlan(FRIDAY, new long[] { 1, 1 }, new long[] { 1 }));
        assertNull(due.withPlan(FRIDAY, new long[] { 1 }, new long[] { -2 }));
        assertNull(due.withPlan(FRIDAY, new long[] { 1 }, new long[] { 10_000_001 }));
        assertNull(due.withTopics(FRIDAY, new long[0]));
        assertNull(due.withTopics(FRIDAY, new long[] { 1, -1 }));
        assertNull(due.withTopics(FRIDAY, new long[] { 10_000_001 }));
        assertNull(due.withTopics(FRIDAY, new long[61]));
    }

    @Test
    public void aListTheSiteWouldNotSendIsRefused() {
        assertNull(DueTimes.of(NOON, -1, new long[0], new long[0], NOON));
        assertNull(DueTimes.of(NOON, 0, new long[] { NOON + 2, NOON + 1 }, new long[] { 1, 1 }, NOON + DAY));
        assertNull(DueTimes.of(NOON, 0, new long[] { NOON + 1 }, new long[] { 0 }, NOON + DAY));
        assertNull(DueTimes.of(NOON, 0, new long[4001], new long[4001], NOON + DAY));
        assertNull(DueTimes.of(NOON, 0, new long[0], new long[0], NOON - 1));
    }
}
