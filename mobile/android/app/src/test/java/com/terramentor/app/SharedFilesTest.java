package com.terramentor.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class SharedFilesTest {

    @Rule
    public final TemporaryFolder disk = new TemporaryFolder();

    private final MemoryPreferences kept = new MemoryPreferences();
    private SharedFiles files;

    /** The app's process, started. */
    private SharedFiles start() {
        return new SharedFiles(null, "com.terramentor.app", disk.getRoot(), kept);
    }

    private File file(String name) throws IOException {
        File file = new File(disk.getRoot(), name);
        Files.write(file.toPath(), new byte[] { 1, 2, 3 });
        return file;
    }

    @Before
    public void aFileWaits() throws IOException {
        files = start();
        file("one");
        files.keep("one", "Notes.pdf", 3);
    }

    @Test
    public void aFileOutlivesTheProcess() throws IOException {
        SharedFiles.Offer before = files.offer();
        File halfCopied = file("two");
        SharedFiles.Offer after = start().offer();
        assertEquals("one", after.id);
        assertEquals("Notes.pdf", after.name);
        assertEquals(3, after.size);
        assertNotEquals(before.url, after.url);
        assertFalse(halfCopied.exists());
    }

    @Test
    public void oneThatWasTakenDoesNotComeBack() {
        files.done("another");
        assertEquals("one", start().offer().id);
        files.done("one");
        assertNull(files.offer());
        assertNull(start().offer());
        assertEquals(0, disk.getRoot().list().length);
    }

    @Test
    public void theNextOneTakesItsPlace() throws IOException {
        file("two");
        files.keep("two", "Exam.pdf", 3);
        assertEquals("Exam.pdf", start().offer().name);
        assertEquals(1, disk.getRoot().list().length);
    }

    @Test
    public void oneThatIsStillBeingCopiedIsLeftAlone() throws IOException {
        File halfCopied = file("two");
        files.done("one");
        assertTrue(halfCopied.exists());
    }

    @Test
    public void oneThatTheProcessDidNotFinishIsToldOnce() throws IOException {
        assertFalse(files.lostOne());
        files.turn();
        file("two");
        // The one that waited stays, and may be answered while the next is still copied.
        files.done("one");
        assertFalse(files.lostOne());
        SharedFiles next = start();
        assertTrue(next.lostOne());
        assertFalse(next.lostOne());
        assertFalse(start().lostOne());
    }

    @Test
    public void oneThatEndedIsNotLost() {
        Turns.Turn older = files.turn();
        Turns.Turn turn = files.turn();
        assertFalse(files.ends(older));
        assertTrue(start().lostOne());
        turn = files.turn();
        assertTrue(files.ends(turn));
        assertFalse(files.ends(turn));
        assertFalse(start().lostOne());
        files.turn();
        files.clear();
        assertFalse(start().lostOne());
    }

    @Test
    public void anAccountThatLeavesTakesItAlong() {
        files.clear();
        assertNull(files.offer());
        assertNull(start().offer());
        assertEquals(0, disk.getRoot().list().length);
    }

    @Test
    public void oneThePhoneClearedAwayIsNotOffered() {
        assertTrue(new File(disk.getRoot(), "one").delete());
        assertNull(start().offer());
    }
}
