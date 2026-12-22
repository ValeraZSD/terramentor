package com.terramentor.app;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * One build of the client, as mobile/tools/prepare.mjs and publish.mjs list it: its files, its
 * screens and the headers of each document. A list that is not as they write it is refused whole.
 */
final class BuildList {

    static final class Refused extends IOException {
        Refused(String why) {
            super(why);
        }
    }

    static final class Item {

        final long size;
        /** Bytes on the way over the network, where the file is compressed. */
        final long wire;
        final String sha256;
        final String type;

        private Item(long size, long wire, String sha256, String type) {
            this.size = size;
            this.wire = wire;
            this.sha256 = sha256;
            this.type = type;
        }
    }

    static final String PAGE = "/index.html";
    static final int LARGEST = 4 * 1024 * 1024;
    /** A client is about 400 files and 40 MB. */
    static final int MOST_FILES = 5000;
    static final long MOST_BYTES = 200_000_000;

    /** The same as in mobile/tools/prepare.mjs. */
    private static final Map<String, String> TYPES = Map.ofEntries(
        Map.entry(".html", "text/html; charset=utf-8"),
        Map.entry(".js", "text/javascript; charset=utf-8"),
        Map.entry(".css", "text/css; charset=utf-8"),
        Map.entry(".json", "application/json; charset=utf-8"),
        Map.entry(".webmanifest", "application/manifest+json; charset=utf-8"),
        Map.entry(".txt", "text/plain; charset=utf-8"),
        Map.entry(".svg", "image/svg+xml"),
        Map.entry(".png", "image/png"),
        Map.entry(".jpg", "image/jpeg"),
        Map.entry(".webp", "image/webp"),
        Map.entry(".gif", "image/gif"),
        Map.entry(".ico", "image/x-icon"),
        Map.entry(".woff", "font/woff"),
        Map.entry(".woff2", "font/woff2"),
        Map.entry(".ttf", "font/ttf"),
        Map.entry(".wasm", "application/wasm"),
        Map.entry(".zip", "application/zip"),
        Map.entry(".mp3", "audio/mpeg"),
        Map.entry(".wav", "audio/wav")
    );
    private static final String POLICY = "Content-Security-Policy";
    private static final Set<String> HEADERS = Set.of(POLICY, "Content-Security-Policy-Report-Only", "X-Content-Type-Options", "Referrer-Policy", "Cache-Control");
    private static final Pattern PLAIN_PATH = Pattern.compile("(?:/[A-Za-z0-9_-][A-Za-z0-9_.-]*)+");
    private static final Pattern SHA256 = Pattern.compile("[0-9a-f]{64}");
    private static final Pattern HEADER_VALUE = Pattern.compile("[ -~]+");

    /** Higher for the newer of two builds. */
    final long number;
    /** The lowest version code of the app this build works in. */
    final long oldestShell;
    final String buildId;
    final Map<String, Item> files = new HashMap<>();
    final RequestRule rule;
    private final Map<String, Map<String, String>> headers = new HashMap<>();

    BuildList(byte[] text, String site) throws Refused {
        try {
            JSONObject list = new JSONObject(new String(text, StandardCharsets.UTF_8));
            check(list.getInt("v") == 1, "version");
            number = list.getLong("number");
            oldestShell = list.getLong("oldestShell");
            check(number > 0, "number");
            buildId = list.getString("buildId");
            readFiles(list.getJSONObject("files"));
            readHeaders(list.getJSONObject("headers"));

            JSONArray screens = list.getJSONArray("screens");
            List<String> patterns = new ArrayList<>();
            for (int i = 0; i < screens.length(); i++) patterns.add(screens.getString(i));
            rule = new RequestRule(site, patterns, files.keySet());
        } catch (JSONException | IllegalArgumentException e) {
            throw new Refused(e.getMessage());
        }
    }

    private void readFiles(JSONObject list) throws JSONException, Refused {
        check(list.length() <= MOST_FILES, "too many files");
        long bytes = 0;
        for (Iterator<String> paths = list.keys(); paths.hasNext(); ) {
            String path = paths.next();
            check(PLAIN_PATH.matcher(path).matches(), "path " + path);
            JSONObject file = list.getJSONObject(path);
            long size = file.getLong("size");
            long wire = file.has("wire") ? file.getLong("wire") : size;
            check(size >= 0 && size <= MOST_BYTES && wire >= 0 && wire <= size, "size of " + path);
            bytes += size;
            check(bytes <= MOST_BYTES, "too large");
            String sha256 = file.getString("sha256");
            check(SHA256.matcher(sha256).matches(), "hash of " + path);
            String type = TYPES.get(path.substring(Math.max(path.lastIndexOf('.'), 0)));
            check(type != null && type.equals(file.getString("type")), "type of " + path);
            files.put(path, new Item(size, wire, sha256, type));
        }
        check(files.containsKey(PAGE), "no page");
    }

    private void readHeaders(JSONObject sets) throws JSONException, Refused {
        for (Iterator<String> names = sets.keys(); names.hasNext(); ) {
            String name = names.next();
            check(name.equals("page") || name.equals("file") || files.containsKey(name), "headers of " + name);
            JSONObject set = sets.getJSONObject(name);
            Map<String, String> read = new HashMap<>();
            for (Iterator<String> keys = set.keys(); keys.hasNext(); ) {
                String key = keys.next();
                String value = set.getString(key);
                check(HEADERS.contains(key) && HEADER_VALUE.matcher(value).matches(), "header " + key);
                read.put(key, value);
            }
            check(read.containsKey(POLICY), "no policy for " + name);
            headers.put(name, read);
        }
        for (String path : files.keySet()) check(headersOf(path) != null, "no headers for " + path);
    }

    /** A document other than the page has a policy of its own; null when it has none. */
    Map<String, String> headersOf(String path) {
        Map<String, String> own = headers.get(path.equals(PAGE) ? "page" : path);
        return own == null && !path.endsWith(".html") ? headers.get("file") : own;
    }

    private static void check(boolean right, String what) throws Refused {
        if (!right) throw new Refused(what);
    }
}
