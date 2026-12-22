package com.terramentor.app;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.Base64;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.Map;
import java.util.TreeMap;

/** A build of a client as the publish tool lists it, and the site it lies on. */
final class MadeUpBuild {

    static final String SITE = "learn.example";
    private static final String POLICY = "\"Content-Security-Policy\":\"script-src 'self'\"";

    long number;
    long oldestShell = 100;
    final Map<String, String> files = new TreeMap<>();

    MadeUpBuild(long number, String... pathsAndTexts) {
        this.number = number;
        files.put("/index.html", "<p>page " + number);
        files.put("/sandbox.html", "<p>frame");
        for (int i = 0; i < pathsAndTexts.length; i += 2) files.put(pathsAndTexts[i], pathsAndTexts[i + 1]);
    }

    String text() {
        StringBuilder list = new StringBuilder();
        files.forEach((path, text) -> {
            int size = bytes(text).length;
            String type = path.endsWith(".html") ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8";
            list.append(list.length() == 0 ? "" : ",").append("\n\"").append(path).append("\":{\"size\":").append(size).append(",\"sha256\":\"")
                .append(sha(text)).append("\",\"type\":\"").append(type).append("\",\"wire\":").append(size).append("}");
        });
        return "{\"v\":1,\"number\":" + number + ",\"built\":\"2026-12-01T10:00:00.000Z\",\"oldestShell\":" + oldestShell
            + ",\"buildId\":\"id-" + number + "\",\"screens\":[\"/\",\"/project/:projectId\"],\"headers\":{\"page\":{" + POLICY + "},\"file\":{" + POLICY
            + "},\"/sandbox.html\":{" + POLICY + "}},\"files\":{" + list + "}}";
    }

    BuildList list() throws IOException {
        return new BuildList(bytes(text()), SITE);
    }

    byte[] signed(KeyPair key) {
        return sign(key, text());
    }

    static byte[] sign(KeyPair key, String list) {
        try {
            Signature signature = Signature.getInstance("SHA256withECDSA");
            signature.initSign(key.getPrivate());
            signature.update(bytes(list));
            ByteArrayOutputStream whole = new ByteArrayOutputStream();
            whole.writeBytes(Base64.getEncoder().encode(signature.sign()));
            whole.write('\n');
            whole.writeBytes(bytes(list));
            return whole.toByteArray();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    static KeyPair key() {
        try {
            KeyPairGenerator maker = KeyPairGenerator.getInstance("EC");
            maker.initialize(new ECGenParameterSpec("secp256r1"));
            return maker.generateKeyPair();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    static byte[] bytes(String text) {
        return text.getBytes(StandardCharsets.UTF_8);
    }

    static String sha(String text) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes(text)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    /** What the app carries: the assets folder of prepare.mjs. */
    ShellFiles.Assets asAssets() {
        return (name) -> {
            if (name.equals("app-shell.json")) return new ByteArrayInputStream(bytes(text()));
            String text = files.get(name.substring("client".length()));
            if (text == null) throw new IOException("no asset " + name);
            return new ByteArrayInputStream(bytes(text));
        };
    }

    /** The site's folder, answered by address. Counts what is asked of it. */
    static final class Site implements BuildDownload.Site {

        final Map<String, byte[]> answers = new HashMap<>();
        final Map<String, Integer> asked = new TreeMap<>();
        /** By address: what comes over the network where the answer is compressed. */
        final Map<String, InputStream> packed = new HashMap<>();

        Site with(MadeUpBuild build, KeyPair key) {
            answers.put("/site/app/build.json", build.signed(key));
            build.files.values().forEach((text) -> answers.put("/site/app/files/" + sha(text), bytes(text)));
            return this;
        }

        int filesAsked() {
            return asked.entrySet().stream().filter((e) -> e.getKey().contains("/files/")).mapToInt(Map.Entry::getValue).sum();
        }

        @Override
        public BuildDownload.Body open(String path, boolean gzip) throws IOException {
            asked.merge(path, 1, Integer::sum);
            if (gzip && packed.containsKey(path)) return new BuildDownload.Body(packed.get(path), true);
            byte[] answer = answers.get(path);
            if (answer == null) throw new IOException("404 " + path);
            return plain(new ByteArrayInputStream(answer));
        }

        static BuildDownload.Body plain(InputStream in) {
            return new BuildDownload.Body(in, false);
        }
    }
}
