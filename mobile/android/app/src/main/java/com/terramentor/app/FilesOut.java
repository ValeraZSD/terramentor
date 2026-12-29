package com.terramentor.app;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Environment;
import android.webkit.MimeTypeMap;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.util.Base64;
import java.util.Locale;
import java.util.UUID;
import java.util.function.Predicate;

/** Files leaving the app: one of the site's shown by another app, one the page made saved on the phone. */
final class FilesOut {

    private static final long LARGEST_SHOWN = 200L * 1024 * 1024;
    private static final long LARGEST_SAVED = 2000L * 1024 * 1024;
    /** What the page hands over is a text in memory, so less of it. */
    static final int LARGEST_BASE64 = 64 * 1024 * 1024;
    private static final String PLAIN = "application/octet-stream";
    private static final String APP_PACKAGE = "application/vnd.android.package-archive";
    /** The site may have to wake a library before it answers. */
    private static final int WAIT_MS = 60_000;
    private static final long KEPT_MS = 24 * 3600 * 1000L;

    /** A refusal with a code the page knows. */
    static final class Refused extends Exception {

        final String code;

        Refused(String code) {
            super(code);
            this.code = code;
        }
    }

    /** A file on its way out, still in the app. */
    static final class Held {

        final File file;
        final String name;
        final String type;

        private Held(File file, String name, String type) {
            this.file = file;
            this.name = name;
            this.type = type;
        }

        void drop() {
            delete(file.getParentFile());
        }

        /** For the time the phone's dialog is open, in which it may close the app. */
        String[] write() {
            return new String[] { file.getPath(), name, type };
        }

        /** Null when nothing was written. */
        static Held read(String[] written) {
            return written == null || written.length != 3 ? null : new Held(new File(written[0]), written[1], written[2]);
        }
    }

    /** The request that shows a file of the site. */
    static Intent show(Context context, String path, String name) throws Refused, IOException {
        Held held = fetch(context, "open", path, RequestRule::isServerPath, name, LARGEST_SHOWN);
        if (held.type.equals(APP_PACKAGE)) {
            held.drop();
            throw new Refused("denied");
        }
        Uri address = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", held.file);
        return new Intent(Intent.ACTION_VIEW).setDataAndType(address, held.type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }

    /** A file of the site, whole before a place is asked for: a refusal then leaves no empty file behind. */
    static Held fetchToSave(Context context, String path, String name) throws Refused, IOException {
        return fetch(context, "save", path, RequestRule::isDownloadPath, name, LARGEST_SAVED);
    }

    private static Held fetch(Context context, String place, String path, Predicate<String> allowed, String name, long largest) throws Refused, IOException {
        File folder = newFolder(context, place);
        HttpURLConnection connection = null;
        boolean kept = false;
        try {
            connection = answer(path, allowed);
            if (connection.getContentLengthLong() > Math.min(largest, folder.getUsableSpace())) throw new Refused("too_big");
            String type = cleanType(connection.getContentType());
            String given = name != null && !name.isBlank() ? name : FileNames.fromDisposition(connection.getHeaderField("Content-Disposition"));
            File file = new File(folder, withEnding(FileNames.clean(given == null ? lastPart(path) : given, "file"), type));
            if (type.equals(PLAIN)) type = typeOf(file.getName());
            try (InputStream in = connection.getInputStream(); OutputStream out = new FileOutputStream(file)) {
                Streams.copy(in, out, largest);
            }
            kept = true;
            return new Held(file, file.getName(), type);
        } catch (Streams.TooLong e) {
            throw new Refused("too_big");
        } finally {
            if (connection != null) connection.disconnect();
            if (!kept) delete(folder);
        }
    }

    /** The site's answer to a path, after redirects that stay among the allowed ones. */
    private static HttpURLConnection answer(String path, Predicate<String> allowed) throws Refused, IOException {
        String next = path;
        if (!allowed.test(next)) throw new Refused("denied");
        for (int step = 0; step < 5; step++) {
            HttpURLConnection connection = SiteClient.open("GET", next, SessionCookie.headerFor(SiteClient.ORIGIN + next), WAIT_MS);
            int status = connection.getResponseCode();
            if (status == 200) return connection;
            String to = status >= 300 && status < 400 ? connection.getHeaderField("Location") : null;
            connection.disconnect();
            if (to == null) throw new Refused(status == 401 || status == 403 ? "denied" : "failed");
            next = hop(next, to, allowed);
        }
        throw new Refused("failed");
    }

    /** The path a redirect leads to. Whatever answers there is taken for the file, so it must be one the file could have been asked for at. */
    static String hop(String from, String to, Predicate<String> allowed) throws Refused {
        String whole;
        try {
            whole = URI.create(SiteClient.ORIGIN + from).resolve(to).toString();
        } catch (IllegalArgumentException e) {
            throw new Refused("denied");
        }
        String next = whole.startsWith(SiteClient.ORIGIN + "/") ? whole.substring(SiteClient.ORIGIN.length()) : null;
        if (!allowed.test(next)) throw new Refused("denied");
        return next;
    }

    private static String lastPart(String path) {
        String plain = path.split("\\?", 2)[0];
        return Uri.decode(plain.substring(plain.lastIndexOf('/') + 1));
    }

    private static String cleanType(String type) {
        String plain = type == null ? "" : type.split(";", 2)[0].strip().toLowerCase(Locale.ROOT);
        return plain.matches("[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*") ? plain : PLAIN;
    }

    private static String typeOf(String name) {
        String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT));
        return type == null ? PLAIN : type;
    }

    /** Some viewers go by the ending and not by the type. */
    private static String withEnding(String name, String type) {
        if (name.lastIndexOf('.') > 0) return name;
        String ending = MimeTypeMap.getSingleton().getExtensionFromMimeType(type);
        return ending == null ? name : name + "." + ending;
    }

    /** Puts what the page handed over into a file, to wait for a place. Throws IllegalArgumentException for a broken text. */
    static Held hold(Context context, String name, String type, String base64) throws IOException {
        File folder = newFolder(context, "save");
        File file = new File(folder, "file");
        boolean kept = false;
        try (OutputStream out = new FileOutputStream(file)) {
            int step = 256 * 1024;
            for (int from = 0; from < base64.length(); from += step) {
                out.write(Base64.getDecoder().decode(base64.substring(from, Math.min(from + step, base64.length()))));
            }
            kept = true;
            return new Held(file, FileNames.clean(name, "file"), cleanType(type));
        } finally {
            if (!kept) delete(folder);
        }
    }

    static void save(Context context, Held held, Uri place) throws IOException {
        SavePlace.fill(SavePlace.of(context.getContentResolver(), place), held.file);
    }

    /**
     * At a start: what no other app can still be reading.
     *
     * @param waiting the file the phone's dialog is still open for, or null
     */
    static void clean(Context context, Held waiting) {
        long yesterday = System.currentTimeMillis() - KEPT_MS;
        Background.FILES.execute(() -> {
            wipe(new File(context.getCacheDir(), "save"), 0, waiting);
            wipe(new File(context.getCacheDir(), "open"), yesterday, null);
            wipe(photos(context), yesterday, null);
        });
    }

    static void wipe(Context context) {
        wipe(new File(context.getCacheDir(), "save"), 0, null);
        wipe(new File(context.getCacheDir(), "open"), 0, null);
        wipe(photos(context), 0, null);
    }

    /** Where Capacitor puts a photo taken for an upload. Null while the phone's storage is away. */
    private static File photos(Context context) {
        return context.getExternalFilesDir(Environment.DIRECTORY_PICTURES);
    }

    /**
     * @param before milliseconds; only what is older, or 0 for all
     * @param kept   stays whatever its age, or null
     */
    static void wipe(File folder, long before, Held kept) {
        File[] files = folder == null ? null : folder.listFiles();
        if (files == null) return;
        for (File file : files) {
            if (kept != null && file.equals(kept.file.getParentFile())) continue;
            if (before == 0 || file.lastModified() < before) delete(file);
        }
    }

    private static void delete(File file) {
        File[] inside = file.listFiles();
        if (inside != null) for (File one : inside) delete(one);
        file.delete();
    }

    /** One folder a file, so each keeps its own name. */
    private static File newFolder(Context context, String place) throws IOException {
        File folder = new File(new File(context.getCacheDir(), place), UUID.randomUUID().toString());
        if (!folder.mkdirs()) throw new IOException("no folder");
        return folder;
    }

    private FilesOut() {}
}
