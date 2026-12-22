package com.terramentor.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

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
        state.look(true);
        assertTrue(state.isDark(false));
        state.look(false);
        assertFalse(state.isDark(true));
        assertFalse(new PhoneState(kept).isDark(true));
        // It was the account's choice, and the page starts afresh without one.
        state.signedOut();
        assertTrue(state.isDark(true));
        assertFalse(state.isDark(false));
    }

    @Test
    public void aSignOutKeepsThatThePhoneWasAsked() {
        state.permissionAsked();
        state.signedOut();
        assertTrue(state.asked());
    }
}
