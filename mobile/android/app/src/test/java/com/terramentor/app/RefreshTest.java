package com.terramentor.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class RefreshTest {

    private static final long NOW = 1_800_000_000_000L;
    private static final long HOUR = 3_600_000;
    private final PhoneState state = new PhoneState(new MemoryPreferences());

    @Test
    public void asksOnceInTwentyHours() {
        assertTrue(Refresh.nextAt(state, NOW) <= NOW);
        state.attempted(NOW);
        assertEquals(NOW + 20 * HOUR, Refresh.nextAt(state, NOW));
        assertEquals(NOW + 20 * HOUR, Refresh.nextAt(state, NOW + 5 * HOUR));
        // A clock set back must not silence it until the old time comes round again.
        assertEquals(NOW - 48 * HOUR, Refresh.nextAt(state, NOW - 48 * HOUR));
    }

    @Test
    public void asksAgainAfterAnHourWhenNothingCameBack() {
        state.attempted(NOW);
        Refresh.failed(state, NOW);
        assertEquals(NOW + HOUR, Refresh.nextAt(state, NOW));
        // The next one worked.
        state.attempted(NOW + HOUR);
        assertEquals(NOW + 21 * HOUR, Refresh.nextAt(state, NOW + HOUR));
    }

    @Test
    public void aServerThatIsNotUpIsNoAnswer() {
        for (int status : new int[] { 200, 204, 401, 404 }) assertTrue(String.valueOf(status), Refresh.isAnswer(status));
        for (int status : new int[] { 429, 500, 502, 503, 504 }) assertFalse(String.valueOf(status), Refresh.isAnswer(status));
    }
}
