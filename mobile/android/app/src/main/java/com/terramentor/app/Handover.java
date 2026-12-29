package com.terramentor.app;

import java.util.function.Consumer;

/**
 * One result on its way to the screen. The phone may make the screen anew at any moment, so the
 * result waits here until a screen says it is done with it. Used on the screen's thread only.
 */
final class Handover<T> {

    private T waiting;
    private Consumer<T> screen;

    /** Takes the place of a result that still waits. */
    void put(T result) {
        waiting = result;
        if (screen != null) screen.accept(result);
    }

    T waiting() {
        return waiting;
    }

    /** The screen that is there now; it gets what waits. */
    void open(Consumer<T> screen) {
        this.screen = screen;
        if (waiting != null) screen.accept(waiting);
    }

    /** A screen that goes; the next one may already be there. */
    void close(Consumer<T> screen) {
        if (this.screen == screen) this.screen = null;
    }

    void done(T result) {
        if (waiting == result) waiting = null;
    }
}
