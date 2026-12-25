package com.terramentor.app;

import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.util.Map;

/** The files of one build, as the web view gets them. They lie in the app or in {@link Builds}' folder. */
final class ShellFiles {

    /** The app's own assets, by name. */
    interface Assets {
        InputStream open(String name) throws IOException;
    }

    /** Where the bytes with a hash are. */
    interface Store {
        InputStream open(BuildList.Item item) throws IOException;
    }

    final BuildList list;
    private final Store store;

    ShellFiles(BuildList list, Store store) {
        this.list = list;
        this.store = store;
    }

    InputStream open(String path) throws IOException {
        BuildList.Item item = list.files.get(path);
        if (item == null) throw new FileNotFoundException(path);
        return store.open(item);
    }

    WebResourceResponse page(String method) {
        return file(BuildList.PAGE, method);
    }

    WebResourceResponse file(String path, String method) {
        String[] type = list.files.get(path).type.split(";\\s*charset=", 2);
        try {
            InputStream body = "HEAD".equals(method) ? empty() : open(path);
            return new WebResourceResponse(type[0], type.length > 1 ? type[1] : null, 200, "OK", list.headersOf(path), body);
        } catch (IOException e) {
            return missing();
        }
    }

    static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", Map.of("X-Content-Type-Options", "nosniff", "Cache-Control", "no-store"), empty());
    }

    private static InputStream empty() {
        return new ByteArrayInputStream(new byte[0]);
    }
}
