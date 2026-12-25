package com.terramentor.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import org.junit.Test;

public class HandoverTest {

    private final Handover<String> handover = new Handover<>();
    private final List<String> first = new ArrayList<>();
    private final List<String> second = new ArrayList<>();
    private final Consumer<String> firstScreen = first::add;
    private final Consumer<String> secondScreen = second::add;

    @Test
    public void aResultWaitsForTheNextScreen() {
        handover.open(firstScreen);
        handover.close(firstScreen);
        handover.put("session");
        assertEquals(List.of(), first);
        handover.open(secondScreen);
        assertEquals(List.of("session"), second);
    }

    /** The screen went while it was still busy with the result. */
    @Test
    public void aResultNobodyFinishedGoesToTheNextScreenToo() {
        handover.open(firstScreen);
        handover.put("session");
        assertEquals(List.of("session"), first);
        handover.close(firstScreen);
        handover.open(secondScreen);
        assertEquals(List.of("session"), second);
        handover.done("session");
        assertNull(handover.waiting());
        handover.close(secondScreen);
        handover.open(firstScreen);
        assertEquals(List.of("session"), first);
    }

    @Test
    public void aScreenThatGoesLateDoesNotTakeTheNextOneWithIt() {
        handover.open(firstScreen);
        handover.open(secondScreen);
        handover.close(firstScreen);
        handover.put("session");
        assertEquals(List.of(), first);
        assertEquals(List.of("session"), second);
    }

    @Test
    public void onlyTheLastResultWaits() {
        String older = "offline";
        handover.put(older);
        handover.put("session");
        // Whoever was still at the older one ends nothing.
        handover.done(older);
        assertSame("session", handover.waiting());
        handover.open(firstScreen);
        assertEquals(List.of("session"), first);
    }
}
