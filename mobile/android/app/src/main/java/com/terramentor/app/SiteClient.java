package com.terramentor.app;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.zip.GZIPInputStream;

/** Requests of the app itself to the site. Never follows a redirect; never called on the screen's thread. */
final class SiteClient {

    static final String AGENT = "TerramentorApp/" + BuildConfig.VERSION_NAME;
    static final String ORIGIN = "https://" + BuildConfig.TM_HOST;
    private static final int TIMEOUT_MS = 8000;
    private static final int LARGEST_ANSWER = 1024 * 1024;

    static final class Answer {

        final int status;
        final String text;

        private Answer(int status, String text) {
            this.status = status;
            this.text = text;
        }
    }

    static Answer get(String path, String cookie) throws IOException {
        return read(open("GET", path, cookie, TIMEOUT_MS));
    }

    /** @param json the body, or null for none */
    static Answer post(String path, String cookie, String json) throws IOException {
        HttpURLConnection connection = open("POST", path, cookie, TIMEOUT_MS);
        try {
            byte[] body = json == null ? new byte[0] : json.getBytes(StandardCharsets.UTF_8);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setDoOutput(true);
            // A fixed length is also what stops the phone from sending a request a second time by itself.
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(body);
            }
        } catch (IOException | RuntimeException e) {
            connection.disconnect();
            throw e;
        }
        return read(connection);
    }

    /** One of the files the site gives to everybody: no session goes along, and the body comes uncompressed. */
    static InputStream file(String path) throws IOException {
        HttpURLConnection connection = open("GET", path, null, TIMEOUT_MS);
        connection.setRequestProperty("Accept-Encoding", "gzip");
        int status = connection.getResponseCode();
        if (status != 200) {
            connection.disconnect();
            throw new IOException(path + ": " + status);
        }
        InputStream in = connection.getInputStream();
        return "gzip".equals(connection.getContentEncoding()) ? new GZIPInputStream(in) : in;
    }

    /** @param path a path of the site with its query */
    static HttpURLConnection open(String method, String path, String cookie, int readTimeoutMs) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(ORIGIN + path).openConnection();
        connection.setRequestMethod(method);
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setConnectTimeout(TIMEOUT_MS);
        connection.setReadTimeout(readTimeoutMs);
        String phone = System.getProperty("http.agent");
        connection.setRequestProperty("User-Agent", phone == null ? AGENT : phone + " " + AGENT);
        // Without JSON in it the site sends a request that has no session to its sign-in page and does not say so.
        connection.setRequestProperty("Accept", "application/json, */*");
        if (cookie != null) connection.setRequestProperty("Cookie", cookie);
        return connection;
    }

    private static Answer read(HttpURLConnection connection) throws IOException {
        try {
            int status = connection.getResponseCode();
            InputStream in = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            if (in == null) return new Answer(status, "");
            try (in) {
                return new Answer(status, new String(Streams.all(in, LARGEST_ANSWER), StandardCharsets.UTF_8));
            }
        } finally {
            connection.disconnect();
        }
    }

    private SiteClient() {}
}
