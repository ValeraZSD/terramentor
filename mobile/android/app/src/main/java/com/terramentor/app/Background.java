package com.terramentor.app;

import android.os.Handler;
import android.os.Looper;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Where work runs when it is not the screen's. */
final class Background {

    /** One after another: what reads and changes the stored state of the reminder, the widget and the review times. */
    static final ExecutorService STATE = Executors.newSingleThreadExecutor();
    /** Downloads and copies, which may take long. */
    static final ExecutorService FILES = Executors.newCachedThreadPool();

    private static final Handler SCREEN = new Handler(Looper.getMainLooper());

    static void onScreen(Runnable work) {
        SCREEN.post(work);
    }

    static void onScreenLater(Runnable work, long delayMs) {
        SCREEN.postDelayed(work, delayMs);
    }

    private Background() {}
}
