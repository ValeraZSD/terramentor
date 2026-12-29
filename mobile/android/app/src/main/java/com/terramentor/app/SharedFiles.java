package com.terramentor.app;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * The PDF another app shared, one at a time, kept until the page has it or the account leaves: the phone
 * may end the app before the learner has answered what it is for. The page reads it at
 * /__app/shared/&lt;random&gt;, an address that works for one request and never as a document: the bytes come
 * from outside and share the site's address.
 */
final class SharedFiles {

    /** The other app may never finish: a copy that takes longer is given up. */
    static final long LONGEST_MS = 2 * 60 * 1000;
    private static final String ROOT = RequestRule.NATIVE_ROOT + "/shared/";
    private static final String COPYING = "copying";
    private static SharedFiles only;

    static final class Offer {

        final String id;
        final String name;
        final long size;
        final String url;

        private Offer(String id, String name, long size, String url) {
            this.id = id;
            this.name = name;
            this.size = size;
            this.url = url;
        }
    }

    private final ContentResolver apps;
    private final String ownPackage;
    private final File folder;
    /** The waiting file's id, name and size, and whether a copy is under way. */
    private final SharedPreferences kept;
    private final SecureRandom random = new SecureRandom();
    private final Turns turns = new Turns();
    /** The process ended before the copy did: nobody has told the learner. */
    private boolean lost;

    private String id;
    private String name;
    private long size;
    /** The one address that works now, or null. */
    private String address;

    static synchronized SharedFiles of(Context context) {
        if (only == null) {
            Context app = context.getApplicationContext();
            only = new SharedFiles(app.getContentResolver(), app.getPackageName(), new File(app.getCacheDir(), "shared"), app.getSharedPreferences("shared", Context.MODE_PRIVATE));
        }
        return only;
    }

    SharedFiles(ContentResolver apps, String ownPackage, File folder, SharedPreferences kept) {
        this.apps = apps;
        this.ownPackage = ownPackage;
        this.folder = folder;
        this.kept = kept;
        lost = kept.getBoolean(COPYING, false);
        String waiting = kept.getString("id", null);
        // The phone may clear the cache of its own accord.
        if (waiting != null && new File(folder, waiting).isFile()) {
            id = waiting;
            name = kept.getString("name", "");
            size = kept.getLong("size", 0);
        } else {
            forget();
        }
        // What was copied half way.
        File[] all = folder.listFiles();
        if (all != null) for (File file : all) if (!file.getName().equals(id)) file.delete();
    }

    /** For {@link #take}. A copy that is still under way ends here. */
    synchronized Turns.Turn turn() {
        Turns.Turn turn = turns.next();
        kept.edit().putBoolean(COPYING, true).apply();
        return turn;
    }

    /** {@link Turns.Turn#end}, and nothing is under way any more. */
    synchronized boolean ends(Turns.Turn turn) {
        if (!turn.end()) return false;
        kept.edit().remove(COPYING).apply();
        return true;
    }

    /** True once when a file was on its way in as the phone ended the app. Ask before the next {@link #turn}. */
    synchronized boolean lostOne() {
        if (!lost) return false;
        lost = false;
        kept.edit().remove(COPYING).apply();
        return true;
    }

    /**
     * Copies the file in and lets go of the one before it. False when somebody else ended the turn:
     * nothing was taken then, and there is nothing to say about it.
     */
    boolean take(Intent intent, Turns.Turn turn) throws SharedPdf.Refused, IOException {
        try {
            Uri from = streamOf(intent);
            if (from == null || !SharedPdf.mayRead(from.getScheme(), from.getAuthority(), ownPackage)) throw new SharedPdf.Refused("not_pdf");
            String next = randomText();
            File to = new File(folder, next);
            long length = copy(from, to, turn);
            String called = nameOf(from);
            synchronized (this) {
                if (!ends(turn)) {
                    to.delete();
                    return false;
                }
                keep(next, called, length);
                return true;
            }
        } catch (SharedPdf.Refused | IOException e) {
            if (ends(turn)) throw e;
            return false;
        }
    }

    /** The file is in the folder under its id. */
    synchronized void keep(String id, String name, long size) {
        forget();
        this.id = id;
        this.name = name;
        this.size = size;
        kept.edit().putString("id", id).putString("name", name).putLong("size", size).apply();
    }

    private long copy(Uri from, File to, Turns.Turn turn) throws SharedPdf.Refused, IOException {
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("no folder");
        boolean whole = false;
        try (InputStream in = apps.openInputStream(from); OutputStream out = new FileOutputStream(to)) {
            if (in == null) throw new IOException("no stream");
            turn.reads(in);
            long length = SharedPdf.copy(in, out, SharedPdf.LARGEST);
            whole = true;
            return length;
        } catch (RuntimeException e) {
            // The other app's provider may refuse or break in any way it likes.
            throw new IOException(e);
        } finally {
            if (!whole) to.delete();
        }
    }

    @SuppressWarnings("deprecation") // The typed form is broken on Android 13.
    private static Uri streamOf(Intent intent) {
        try {
            Object stream = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            return stream instanceof Uri uri ? uri : null;
        } catch (RuntimeException e) {
            return null;
        }
    }

    private String nameOf(Uri from) {
        try (Cursor row = apps.query(from, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (row != null && row.moveToFirst()) return SharedPdf.cleanName(row.getString(0));
        } catch (RuntimeException e) {
            // Named by the app instead.
        }
        return SharedPdf.cleanName(null);
    }

    /** The waiting file with a new address, or null. The address given before stops working. */
    synchronized Offer offer() {
        if (id == null) return null;
        address = ROOT + randomText();
        return new Offer(id, name, size, address);
    }

    synchronized void done(String which) {
        if (which != null && which.equals(id)) forget();
    }

    synchronized void clear() {
        turns.stop();
        lost = false;
        kept.edit().remove(COPYING).apply();
        forget();
        File[] left = folder.listFiles();
        if (left != null) for (File file : left) file.delete();
    }

    private void forget() {
        if (id != null) new File(folder, id).delete();
        id = null;
        address = null;
        kept.edit().remove("id").remove("name").remove("size").apply();
    }

    /** Called for every path under /__app/. */
    WebResourceResponse answer(WebResourceRequest request) {
        if (request.isForMainFrame() || !"GET".equals(request.getMethod()) || asDocument(request)) return ShellFiles.missing();
        File file;
        synchronized (this) {
            if (address == null || !address.equals(WebAddress.parse(request.getUrl().toString()).path)) return ShellFiles.missing();
            address = null;
            file = new File(folder, id);
        }
        Map<String, String> headers = new HashMap<>();
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put("Content-Security-Policy", "sandbox; default-src 'none'; frame-ancestors 'none'");
        headers.put("Cross-Origin-Resource-Policy", "same-origin");
        headers.put("Cache-Control", "no-store");
        try {
            return new WebResourceResponse("application/pdf", null, 200, "OK", headers, new FileInputStream(file));
        } catch (IOException e) {
            return ShellFiles.missing();
        }
    }

    private static boolean asDocument(WebResourceRequest request) {
        for (Map.Entry<String, String> header : request.getRequestHeaders().entrySet()) {
            String key = header.getKey().toLowerCase(Locale.ROOT);
            if (key.equals("upgrade-insecure-requests")) return true;
            if (key.equals("sec-fetch-dest") && !header.getValue().equals("empty")) return true;
        }
        return false;
    }

    private String randomText() {
        byte[] bytes = new byte[24];
        random.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }
}
