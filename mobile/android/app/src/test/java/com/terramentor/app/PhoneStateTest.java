package com.terramentor.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.time.Instant;
import java.time.LocalDate;
import org.json.JSONObject;
import org.junit.Test;

public class PhoneStateTest {

    private final MemoryPreferences kept = new MemoryPreferences();
    private final PhoneState state = new PhoneState(kept);

    private void signIn(String accountId) {
        state.signedIn(accountId, accountId + "@example.com", "__Host-s", 1000);
    }

    @Test
    public void aSignOutIsNotOverUntilThePagesDataIsGone() {
        assertFalse(state.mustWipe());
        signIn("a");
        assertFalse(state.mustWipe());
        state.signedOut();
        assertEquals(DueCount.Account.OUT, state.account());
        assertNull(state.accountId());
        assertTrue(state.mustWipe());
        // The app was closed before it could.
        assertTrue(new PhoneState(kept).mustWipe());
        state.wiped();
        assertFalse(state.mustWipe());
        assertFalse(new PhoneState(kept).mustWipe());
    }

    /** Nobody is named after a sign-out, so another account would not be noticed by its number. */
    @Test
    public void anotherAccountStartsWithoutTheDataOfTheLastOne() {
        assertFalse(state.mustWipeFor("a"));
        signIn("a");
        assertFalse(state.mustWipeFor("a"));
        assertTrue(state.mustWipeFor("b"));
        state.ended();
        assertFalse(state.mustWipeFor("a"));
        assertTrue(state.mustWipeFor("b"));
        state.signedOut();
        assertTrue(state.mustWipeFor("b"));
        assertTrue(state.mustWipeFor("a"));
        state.wiped();
        assertFalse(state.mustWipeFor("b"));
    }

    @Test
    public void thePagesLookCountsOnceItIsKnown() {
        assertFalse(state.isDark(false));
        assertTrue(state.isDark(true));
        state.look(true, false);
        assertTrue(state.isDark(false));
        state.look(false, false);
        assertFalse(state.isDark(true));
        assertFalse(new PhoneState(kept).isDark(true));
        // It was the account's choice, and the page starts afresh without one.
        state.signedOut();
        assertTrue(state.isDark(true));
        assertFalse(state.isDark(false));
    }

    @Test
    public void aPageThatFollowsThePhoneIsAsThePhoneIsAtTheNextStart() {
        state.look(false, false);
        state.look(true, true);
        assertTrue(state.isDark(true));
        assertFalse(state.isDark(false));
        assertFalse(new PhoneState(kept).isDark(false));
    }

    /** GET /api/due-times, with what a list from the site may hold for topics. */
    private boolean keep(String topics) throws Exception {
        long now = Instant.parse("2027-01-15T08:00:00Z").getEpochSecond();
        return state.keepDue(new JSONObject("{\"v\":1,\"at\":\"2027-01-15T08:00:00.000Z\",\"owed\":3,\"due\":[[1800003600,2]],\"until\":1805184000" + topics + "}"), now);
    }

    @Test
    public void readsHowManyTopicsEachDayHas() throws Exception {
        signIn("a");
        assertTrue(keep(",\"topics\":{\"from\":\"2027-01-15\",\"days\":[4,0,2]}"));
        DueTimes kept = state.due();
        assertEquals(4, kept.topicsOn(LocalDate.of(2027, 1, 15)));
        assertEquals(0, kept.topicsOn(LocalDate.of(2027, 1, 16)));
        assertEquals(2, kept.topicsOn(LocalDate.of(2027, 1, 17)));
        assertTrue(keep(",\"topics\":{\"from\":\"2027-01-15\",\"days\":[4,0],\"reviews\":[2,-1]}"));
        assertEquals(2, state.due().dueBy(1800003600, LocalDate.of(2027, 1, 15)));
        assertEquals(5, state.due().dueBy(1800003600, LocalDate.of(2027, 1, 16)));
        assertFalse(keep(",\"topics\":{\"from\":\"2027-01-15\",\"days\":[4,0],\"reviews\":[2]}"));
        // An older site says nothing about them.
        assertTrue(keep(""));
        assertEquals(0, state.due().topicsOn(LocalDate.of(2027, 1, 15)));
        for (String wrong : new String[] { "[\"a title\"]", "{\"from\":\"today\",\"days\":[1]}", "{\"from\":\"2027-01-15\"}", "{\"from\":\"2027-01-15\",\"days\":[-1]}", "{\"from\":\"2027-01-15\",\"days\":[\"a title\"]}" }) {
            assertFalse(wrong, keep(",\"topics\":" + wrong));
        }
    }

    @Test
    public void aSignOutKeepsThatThePhoneWasAsked() {
        state.permissionAsked();
        state.signedOut();
        assertTrue(state.asked());
    }
}
