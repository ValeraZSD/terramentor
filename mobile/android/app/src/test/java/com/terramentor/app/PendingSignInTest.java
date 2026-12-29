package com.terramentor.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.security.SecureRandom;
import org.junit.Test;

public class PendingSignInTest {

    private static final long NOW = 1_800_000_000_000L;
    private static final long MINUTE = 60_000;
    private final PendingSignIn pending = PendingSignIn.start(new SecureRandom(), NOW);

    /** The example of RFC 7636, appendix B. */
    @Test
    public void theChallengeIsTheOneOfTheStandard() {
        String verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        PendingSignIn known = PendingSignIn.read(verifier + "\n" + pending.state + "\n" + NOW);
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", known.challenge());
        assertEquals(verifier, known.take(pending.state, NOW));
    }

    @Test
    public void theRightAnswerWorksOnce() {
        assertNotNull(pending.take(pending.state, NOW + MINUTE));
        assertNull(pending.take(pending.state, NOW + MINUTE));
        assertFalse(pending.alive(NOW + MINUTE));
    }

    @Test
    public void aWrongAnswerGetsNothingAndEndsNothing() {
        PendingSignIn other = PendingSignIn.start(new SecureRandom(), NOW);
        assertNotEquals(other.state, pending.state);
        for (String state : new String[] { null, "", other.state, pending.state + "x", pending.state.substring(1) }) assertNull(pending.take(state, NOW));
        assertNotNull(pending.take(pending.state, NOW));
    }

    @Test
    public void itLivesHalfAnHour() {
        assertTrue(pending.alive(NOW + 30 * MINUTE));
        assertNull(pending.take(pending.state, NOW + 30 * MINUTE + 1));
        // A clock set back must not lengthen it.
        assertNull(pending.take(pending.state, NOW - 1));
    }

    @Test
    public void itSurvivesTheAppBeingClosed() {
        PendingSignIn again = PendingSignIn.read(pending.write());
        assertEquals(pending.challenge(), again.challenge());
        assertEquals(43, again.take(pending.state, NOW).length());
        for (String text : new String[] { null, "", "a\nb\n1", pending.write() + "\n", pending.write().replace(String.valueOf(NOW), "") }) assertNull(PendingSignIn.read(text));
    }
}
