package com.terramentor.app;

import android.content.Context;
import android.net.ConnectivityManager;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Collection;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.LongSupplier;

/** Fetches a newer build of the client from the site, for {@link Builds}. A download that is cut off goes on at the next look. */
final class BuildDownload {

    static final long EVERY_MS = 4 * 3600 * 1000L;
    /** After a look that came to nothing. */
    static final long AGAIN_MS = 3600 * 1000L;
    /** When the page asks for a look, which it may do at any time. */
    static final long ASKED_MS = 600 * 1000L;
    /** One look with its download. A site that sends a byte now and then would hold it for ever. */
    static final long LONGEST_MS = 600 * 1000L;
    /** Bytes that stay free on the phone. */
    static final long SPARE = 50_000_000;
    /** Bytes over a network the phone counts. From one build to the next it is about 5 million; a whole client is 15. */
    static final long METERED = 10_000_000;
    private static final AtomicBoolean RUNNING = new AtomicBoolean();

    /** The site's side: the body of a GET that was answered with 200, not compressed. */
    interface Site {
        InputStream open(String path) throws IOException;
    }

    /** Milliseconds since 1970: when the app may look again. */
    static long nextAt(Builds builds, long now, boolean pageAsks) {
        long last = builds.asked();
        return last > now ? now : last + (pageAsks ? ASKED_MS : builds.askedWell() ? EVERY_MS : AGAIN_MS);
    }

    static void ifDue(Context context, boolean pageAsks) {
        Context app = context.getApplicationContext();
        Builds builds = Builds.of(app);
        long now = System.currentTimeMillis();
        if (!builds.canGrow() || nextAt(builds, now, pageAsks) > now || !RUNNING.compareAndSet(false, true)) return;
        Background.FILES.execute(() -> {
            try {
                // Not well until it is: the phone may close the app in the middle of it.
                builds.asked(now, false);
                boolean metered = app.getSystemService(ConnectivityManager.class).isActiveNetworkMetered();
                builds.asked(now, run(builds, SiteClient::file, metered, app.getNoBackupFilesDir().getUsableSpace(), System::currentTimeMillis));
            } catch (IOException | RuntimeException e) {
                // The build the phone has stays, and the next look goes on from here.
            } finally {
                RUNNING.set(false);
            }
        });
    }

    /** @return false when a build waits for a network that is not counted */
    static boolean run(Builds builds, Site site, boolean metered, long free, LongSupplier clock) throws IOException {
        long until = clock.getAsLong() + LONGEST_MS;
        builds.clean();
        try (InputStream in = site.open("/site/app/build.json")) {
            builds.offer(Streams.all(new Timed(in, clock, until), BuildList.LARGEST));
        }
        Collection<BuildList.Item> missing = builds.missing();
        if (metered && missing.stream().mapToLong((item) -> item.wire).sum() > METERED) return false;
        if (!missing.isEmpty() && missing.stream().mapToLong((item) -> item.size).sum() + SPARE > free) throw new IOException("the phone is full");
        for (BuildList.Item item : missing) {
            try (InputStream in = site.open("/site/app/files/" + item.sha256)) {
                builds.take(item, new Timed(in, clock, until));
            }
        }
        builds.arrived();
        return true;
    }

    private static final class Timed extends FilterInputStream {

        private final LongSupplier clock;
        private final long until;

        Timed(InputStream in, LongSupplier clock, long until) {
            super(in);
            this.clock = clock;
            this.until = until;
        }

        @Override
        public int read(byte[] to, int from, int length) throws IOException {
            if (clock.getAsLong() >= until) throw new IOException("takes too long");
            return super.read(to, from, length);
        }
    }

    private BuildDownload() {}
}
