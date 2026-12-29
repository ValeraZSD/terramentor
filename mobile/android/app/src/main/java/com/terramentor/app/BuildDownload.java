package com.terramentor.app;

import android.content.Context;
import android.net.ConnectivityManager;
import android.os.SystemClock;
import java.io.Closeable;
import java.io.DataInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Collection;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.LongSupplier;
import java.util.zip.Inflater;
import java.util.zip.InflaterInputStream;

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

    /** The site's side: the body of a GET that was answered with 200. */
    interface Site {
        /** @param gzip whether the answer may be compressed */
        Body open(String path, boolean gzip) throws IOException;
    }

    /** As it comes over the network. */
    static final class Body implements Closeable {

        final InputStream in;
        final boolean gzip;

        Body(InputStream in, boolean gzip) {
            this.in = in;
            this.gzip = gzip;
        }

        @Override
        public void close() throws IOException {
            in.close();
        }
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
                builds.asked(now, run(builds, SiteClient::file, metered, app.getNoBackupFilesDir().getUsableSpace(), SystemClock::elapsedRealtime));
            } catch (IOException | RuntimeException e) {
                // The build the phone has stays, and the next look goes on from here.
            } finally {
                RUNNING.set(false);
            }
        });
    }

    /**
     * @param clock milliseconds that only go forward
     * @return false when a build waits for a network that is not counted
     */
    static boolean run(Builds builds, Site site, boolean metered, long free, LongSupplier clock) throws IOException {
        long until = clock.getAsLong() + LONGEST_MS;
        builds.clean();
        // Not compressed: nothing is unpacked before its signature is checked.
        try (Body body = site.open("/site/app/build.json", false)) {
            builds.offer(Streams.all(new Bounded(body.in, BuildList.LARGEST, clock, until), BuildList.LARGEST));
        }
        Collection<BuildList.Item> missing = builds.missing();
        if (metered && missing.stream().mapToLong((item) -> item.wire).sum() > METERED) return false;
        if (!missing.isEmpty() && missing.stream().mapToLong((item) -> item.size).sum() + SPARE > free) throw new IOException("the phone is full");
        for (BuildList.Item item : missing) {
            try (Body body = site.open("/site/app/files/" + item.sha256, true)) {
                if (!body.gzip) {
                    builds.take(item, new Bounded(body.in, item.size, clock, until));
                    continue;
                }
                // A little more than was published: something on the way may pack it a little differently.
                Bounded packed = new Bounded(body.in, item.wire + item.wire / 50 + 1024, clock, until);
                Inflater inflater = new Inflater(true);
                try {
                    builds.take(item, unpacked(packed, inflater));
                } finally {
                    inflater.end();
                }
            }
        }
        builds.arrived();
        return true;
    }

    /**
     * What publish.mjs packed: one gzip member with a plain head. GZIPInputStream would go on to a next
     * member, and call itself for each empty one. Its checksum is not needed, the file has a signed hash.
     */
    private static InputStream unpacked(InputStream in, Inflater inflater) throws IOException {
        byte[] head = new byte[10];
        new DataInputStream(in).readFully(head);
        if (head[0] != 0x1f || head[1] != (byte) 0x8b || head[2] != 8 || head[3] != 0) throw new IOException("not packed as it was published");
        return new InflaterInputStream(in, inflater);
    }

    /**
     * Ends a body that is too long or takes too long. It lies under the unpacking, which reads on by
     * itself for as long as the packed bytes come to nothing.
     */
    private static final class Bounded extends FilterInputStream {

        private final LongSupplier clock;
        private final long until;
        private long left;

        Bounded(InputStream in, long most, LongSupplier clock, long until) {
            super(in);
            this.left = most;
            this.clock = clock;
            this.until = until;
        }

        @Override
        public int read(byte[] to, int from, int length) throws IOException {
            if (clock.getAsLong() >= until) throw new IOException("takes too long");
            int read = super.read(to, from, length);
            if (read > 0) left -= read;
            if (left < 0) throw new Streams.TooLong();
            return read;
        }
    }

    private BuildDownload() {}
}
