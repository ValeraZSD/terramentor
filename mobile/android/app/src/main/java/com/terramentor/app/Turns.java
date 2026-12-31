package com.terramentor.app;

import java.io.Closeable;
import java.io.IOException;

/** Copies from other apps, one at a time: the next one ends the one before it. */
final class Turns {

    /**
     * One copy. Whoever ends it first decides how it ended: the copy itself, a newer one, or the
     * clock. A read that never returns is ended by closing what it reads.
     */
    static final class Turn {

        private Closeable source;
        private boolean over;

        /** What the copy reads from here on. Closed at once when the turn ended while it was being opened. */
        void reads(Closeable source) throws IOException {
            synchronized (this) {
                if (!over) {
                    this.source = source;
                    return;
                }
            }
            source.close();
            throw new IOException("over");
        }

        /** True for the one call that ended it. */
        boolean end() {
            Closeable open;
            synchronized (this) {
                if (over) return false;
                over = true;
                open = source;
                source = null;
            }
            try {
                if (open != null) open.close();
            } catch (IOException | RuntimeException e) {
                // The other app's side is broken already.
            }
            return true;
        }
    }

    private Turn now;

    synchronized Turn next() {
        stop();
        now = new Turn();
        return now;
    }

    synchronized void stop() {
        if (now != null) now.end();
        now = null;
    }
}
