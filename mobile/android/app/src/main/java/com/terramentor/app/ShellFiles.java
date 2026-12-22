package com.terramentor.app;

import android.content.res.AssetManager;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** The built client inside the app, as app-shell.json lists it (mobile/tools/prepare.mjs). */
final class ShellFiles {

    private static final String PAGE = "/index.html";
    private static final int LARGEST_LIST = 4 * 1024 * 1024;

    final String buildId;
    final RequestRule rule;
    private final AssetManager assets;
    private final Map<String, String> types = new HashMap<>();
    private final Map<String, Map<String, String>> headers = new HashMap<>();

    ShellFiles(AssetManager assets, String site) {
        this.assets = assets;
        try (InputStream in = assets.open("app-shell.json")) {
            JSONObject list = new JSONObject(new String(Streams.all(in, LARGEST_LIST), StandardCharsets.UTF_8));
            if (list.getInt("v") != 1) throw new JSONException("version");
            buildId = list.getString("buildId");

            JSONObject files = list.getJSONObject("files");
            for (Iterator<String> paths = files.keys(); paths.hasNext(); ) {
                String path = paths.next();
                types.put(path, files.getJSONObject(path).getString("type"));
            }
            JSONObject sets = list.getJSONObject("headers");
            for (Iterator<String> names = sets.keys(); names.hasNext(); ) {
                String name = names.next();
                JSONObject set = sets.getJSONObject(name);
                Map<String, String> read = new HashMap<>();
                for (Iterator<String> keys = set.keys(); keys.hasNext(); ) {
                    String key = keys.next();
                    read.put(key, set.getString(key));
                }
                headers.put(name, read);
            }
            if (!types.containsKey(PAGE)) throw new JSONException("no page");
            for (String path : types.keySet()) headersOf(path);

            JSONArray screens = list.getJSONArray("screens");
            List<String> patterns = new ArrayList<>();
            for (int i = 0; i < screens.length(); i++) patterns.add(screens.getString(i));
            rule = new RequestRule(site, patterns, types.keySet());
        } catch (IOException | JSONException e) {
            // The build puts this list there; without it there is no app to show.
            throw new IllegalStateException("app-shell.json", e);
        }
    }

    WebResourceResponse page(String method) {
        return file(PAGE, method);
    }

    WebResourceResponse file(String path, String method) {
        String[] type = types.get(path).split(";\\s*charset=", 2);
        try {
            InputStream body = "HEAD".equals(method) ? empty() : assets.open("client" + path);
            return new WebResourceResponse(type[0], type.length > 1 ? type[1] : null, 200, "OK", headersOf(path), body);
        } catch (IOException | JSONException e) {
            return missing();
        }
    }

    static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", Map.of("X-Content-Type-Options", "nosniff", "Cache-Control", "no-store"), empty());
    }

    private static InputStream empty() {
        return new ByteArrayInputStream(new byte[0]);
    }

    /** A document other than the page has a policy of its own or is not served. */
    private Map<String, String> headersOf(String path) throws JSONException {
        Map<String, String> own = headers.get(path.equals(PAGE) ? "page" : path);
        if (own == null && !path.endsWith(".html")) own = headers.get("file");
        if (own == null || !own.containsKey("Content-Security-Policy")) throw new JSONException("no headers for " + path);
        return own;
    }
}
