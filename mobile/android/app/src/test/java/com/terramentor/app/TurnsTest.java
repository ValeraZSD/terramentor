package com.terramentor.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Test;

public class TurnsTest {

    /** A PDF that begins and never ends, as another app may send. Only closing it wakes the reader. */
    private static final class Endless extends InputStream {

        final CountDownLatch reading = new CountDownLatch(1);
        final CountDownLatch closed = new CountDownLatch(1);
        private boolean begun;

        @Override
        public int read() {
            throw new UnsupportedOperationException();
        }

        @Override
        public int read(byte[] into, int from, int length) throws IOException {
            if (!begun) {
                begun = true;
                byte[] start = "%PDF-1.7".getBytes(StandardCharsets.US_ASCII);
                System.arraycopy(start, 0, into, from, start.length);
                return start.length;
            }
            reading.countDown();
            try {
                if (!closed.await(20, TimeUnit.SECONDS)) throw new AssertionError("nobody closed it");
            } catch (InterruptedException e) {
                throw new AssertionError(e);
            }
            throw new IOException("closed");
        }

        @Override
        public void close() {
            closed.countDown();
        }
    }

    private final Turns turns = new Turns();
    private final ExecutorService work = Executors.newCachedThreadPool();

    @After
    public void stop() {
        work.shutdownNow();
    }

    private Future<Long> copy(Turns.Turn turn, InputStream in) {
        return work.submit(() -> {
            turn.reads(in);
            return SharedPdf.copy(in, new ByteArrayOutputStream(), SharedPdf.LARGEST);
        });
    }

    private static void assertGivenUp(Future<Long> copy) {
        Exception e = assertThrows(java.util.concurrent.ExecutionException.class, () -> copy.get(10, TimeUnit.SECONDS));
        assertEquals(IOException.class, e.getCause().getClass());
    }

    @Test
    public void aNewShareEndsTheOneThatHangs() throws Exception {
        Turns.Turn first = turns.next();
        Endless endless = new Endless();
        Future<Long> hanging = copy(first, endless);
        assertTrue(endless.reading.await(10, TimeUnit.SECONDS));

        Turns.Turn second = turns.next();
        assertGivenUp(hanging);
        // The older copy has nothing to say and nothing to keep; the newer one is untouched.
        assertFalse(first.end());
        assertTrue(second.end());
    }

    @Test
    public void theClockEndsAShareOnce() throws Exception {
        Turns.Turn turn = turns.next();
        Endless endless = new Endless();
        Future<Long> hanging = copy(turn, endless);
        assertTrue(endless.reading.await(10, TimeUnit.SECONDS));
        assertTrue(turn.end());
        assertGivenUp(hanging);
        assertFalse(turn.end());
    }

    @Test
    public void theClockHasNothingToSayAboutAShareThatIsDone() {
        Turns.Turn turn = turns.next();
        assertTrue(turn.end());
        assertFalse(turn.end());
        turns.next();
    }

    /** The other app took its time to open the file. */
    @Test
    public void aFileThatOpensTooLateIsClosedUnread() {
        Turns.Turn turn = turns.next();
        turns.stop();
        Endless endless = new Endless();
        assertThrows(IOException.class, () -> turn.reads(endless));
        assertEquals(0, endless.closed.getCount());
        assertFalse(turn.end());
    }
}
