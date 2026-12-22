package com.terramentor.app;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.math.BigInteger;
import java.nio.file.Files;
import java.security.DigestOutputStream;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The builds of the client this phone has, and which of them a page opens: the one inside the app,
 * the last one that started ("good"), and the one that came after it ("next"). A fourth may be on
 * its way ("coming"), and becomes the next one when all its files are here.
 *
 * A build is on trial until its page says that it started ({@link #started}). One that does not is
 * dropped for the one before it. Its number stays behind "newest", the highest number this phone
 * ever took, so neither it nor any older one gets in again.
 *
 * A page keeps the build it was opened with; {@link #forPage} is the only place that changes it.
 */
final class Builds {

    /** Pages of one build on trial that may be opened without a word of any of them. */
    static final int OPENINGS = 3;
    static final int DEATHS = 2;
    private static final String FILES = "files";
    private static Builds only;

    /** Signed lists by number, and {@code files/} with the files the app itself does not carry, by hash. */
    private final File folder;
    private final SharedPreferences kept;
    private final String site;
    private final long shell;
    private final List<PublicKey> keys;
    private final ShellFiles.Assets assets;
    /** Hash to name, for the files inside the app. */
    private final Map<String, String> carried = new HashMap<>();
    private final ShellFiles inApp;
    private final Map<Long, BuildList> read = new HashMap<>();
    private volatile ShellFiles open;
    private boolean firstRun;
    private boolean dropped;
    private volatile Runnable onNewer = () -> {};

    static synchronized Builds of(Context context) {
        if (only == null) {
            Context app = context.getApplicationContext();
            only = new Builds(new File(app.getNoBackupFilesDir(), "builds"), app.getSharedPreferences("builds", Context.MODE_PRIVATE), app.getAssets()::open,
                BuildConfig.TM_HOST, BuildConfig.VERSION_CODE, SignedList.keys(BuildConfig.BUILD_KEYS));
        }
        return only;
    }

    Builds(File folder, SharedPreferences kept, ShellFiles.Assets assets, String site, long shell, List<PublicKey> keys) {
        this.folder = folder;
        this.kept = kept;
        this.assets = assets;
        this.site = site;
        this.shell = shell;
        this.keys = keys;
        BuildList list;
        try (InputStream in = assets.open("app-shell.json")) {
            list = new BuildList(Streams.all(in, BuildList.LARGEST), site);
        } catch (IOException e) {
            // The app's own build puts this list there; without it there is no app to show.
            throw new IllegalStateException("app-shell.json", e);
        }
        list.files.forEach((path, item) -> carried.put(item.sha256, "client" + path));
        inApp = new ShellFiles(list, this::bytes);
        // The app may have been updated since, and what it brings can be newer than what was on its way.
        if (list.number > newest()) kept.edit().putLong("newest", list.number).commit();
        if (next() <= list.number) kept.edit().remove("next").commit();
        if (coming() <= list.number) kept.edit().remove("coming").commit();
        open = choose();
        firstRun = open.list.number != good();
    }

    private long newest() {
        return kept.getLong("newest", 0);
    }

    private long good() {
        return kept.getLong("good", 0);
    }

    private long next() {
        return kept.getLong("next", 0);
    }

    private long coming() {
        return kept.getLong("coming", 0);
    }

    // The page's side

    /** The build of the page on the screen; before the first page, the one it will get. */
    ShellFiles open() {
        return open;
    }

    /** A new page: the newest build that is whole and has not failed. */
    synchronized ShellFiles forPage() {
        while (true) {
            open = choose();
            dropped = false;
            firstRun = open.list.number != good();
            if (!onTrial()) return open;
            long number = open.list.number;
            boolean again = kept.getLong("trial", 0) == number;
            int openings = (again ? kept.getInt("openings", 0) : 0) + 1;
            if (openings <= OPENINGS) {
                kept.edit().putLong("trial", number).putInt("openings", openings).putInt("deaths", again ? kept.getInt("deaths", 0) : 0).commit();
                return open;
            }
            drop();
        }
    }

    private ShellFiles choose() {
        ShellFiles best = inApp;
        ShellFiles good = whole(good());
        if (good != null && (good.list.number > best.list.number || kept.getLong("bad", 0) == best.list.number)) best = good;
        ShellFiles next = whole(next());
        return next != null && next.list.number > best.list.number ? next : best;
    }

    /** The open page's build never started before, and there is another one to go back to. */
    synchronized boolean onTrial() {
        long number = open.list.number;
        return !dropped && number != good() && (open != inApp || whole(good()) != null);
    }

    /** The page on the screen is the first of its build, or the first after others that did not start. */
    synchronized boolean firstRun() {
        return firstRun;
    }

    /** The open page works. */
    synchronized void started() {
        long number = open.list.number;
        if (dropped || number == good()) return;
        SharedPreferences.Editor edit = kept.edit().putLong("good", number);
        if (next() == number) edit.remove("next");
        edit.commit();
    }

    /** The open page's build did not start. True when the next page gets another one. */
    synchronized boolean drop() {
        if (!onTrial()) return false;
        SharedPreferences.Editor edit = kept.edit();
        if (open == inApp) edit.putLong("bad", open.list.number);
        else if (next() == open.list.number) edit.remove("next");
        edit.commit();
        dropped = true;
        return true;
    }

    /** The open page's process is gone. True when that was once too often for its build. */
    synchronized boolean pageDied() {
        if (!onTrial()) return false;
        int deaths = kept.getInt("deaths", 0) + 1;
        kept.edit().putInt("deaths", deaths).commit();
        return deaths >= DEATHS && drop();
    }

    /** Whether a new page would get a newer build than the open one has. */
    synchronized boolean newer() {
        return choose().list.number > open.list.number;
    }

    /** @param tell runs on any thread when a newer build became ready */
    void onNewer(Runnable tell) {
        onNewer = tell;
    }

    // The download's side

    boolean canGrow() {
        return !keys.isEmpty();
    }

    /** The site has a newer build that only a newer app can open. */
    boolean appTooOld() {
        return kept.getLong("needsShell", 0) > shell;
    }

    /** Takes a list from the site, if it is signed, newer than every one before it, and for this app. */
    synchronized void offer(byte[] whole) throws IOException {
        BuildList list = new BuildList(SignedList.open(whole, keys), site);
        if (list.number < newest()) return;
        boolean tooOld = list.number > newest() && list.oldestShell > shell;
        kept.edit().putLong("needsShell", tooOld ? list.oldestShell : 0).commit();
        if (tooOld || list.number == newest()) return;
        write(new File(folder, String.valueOf(list.number)), (out) -> out.write(whole));
        kept.edit().putLong("coming", list.number).putLong("newest", list.number).commit();
    }

    /**
     * The files that are still to be fetched, each once. Those of a build that was whole already are
     * missing when the app carried them and its update does not.
     */
    synchronized Collection<BuildList.Item> missing() {
        Map<String, BuildList.Item> missing = new LinkedHashMap<>();
        BuildList list = list(coming() != 0 ? coming() : next() != 0 ? next() : good());
        if (list != null) list.files.values().stream().filter((item) -> !has(item)).forEach((item) -> missing.put(item.sha256, item));
        return missing.values();
    }

    /** Keeps a file once all of it is there and is the one the list was signed for. */
    void take(BuildList.Item item, InputStream in) throws IOException {
        MessageDigest digest;
        try {
            digest = MessageDigest.getInstance("SHA-256");
        } catch (GeneralSecurityException e) {
            throw new IOException(e);
        }
        write(stored(item), (out) -> {
            Streams.copy(in, new DigestOutputStream(out, digest), item.size);
            if (!String.format("%064x", new BigInteger(1, digest.digest())).equals(item.sha256)) throw new BuildList.Refused("not the signed file");
        });
    }

    /** Nothing is missing any more: the next page may open it. */
    void arrived() {
        synchronized (this) {
            if (!missing().isEmpty()) return;
            if (coming() != 0) kept.edit().putLong("next", coming()).remove("coming").commit();
            if (!newer()) return;
        }
        onNewer.run();
    }

    /** What no page can open any more goes. */
    synchronized void clean() {
        Set<String> lists = new HashSet<>(List.of(FILES));
        Set<String> files = new HashSet<>();
        for (long number : new long[] { good(), next(), coming(), open.list.number }) {
            BuildList list = list(number);
            if (list == null) continue;
            lists.add(String.valueOf(number));
            list.files.values().forEach((item) -> files.add(item.sha256));
        }
        files.removeAll(carried.keySet());
        deleteOthers(folder, lists);
        deleteOthers(new File(folder, FILES), files);
    }

    private static void deleteOthers(File place, Set<String> wanted) {
        File[] all = place.listFiles((file) -> !wanted.contains(file.getName()));
        if (all != null) for (File file : all) file.delete();
    }

    /** Milliseconds since 1970: when the app last looked for a build. */
    long asked() {
        return kept.getLong("asked", 0);
    }

    /** Whether that look came to its end. */
    boolean askedWell() {
        return kept.getBoolean("askedWell", false);
    }

    void asked(long now, boolean well) {
        kept.edit().putLong("asked", now).putBoolean("askedWell", well).commit();
    }

    // What lies where

    private InputStream bytes(BuildList.Item item) throws IOException {
        String name = carried.get(item.sha256);
        return name != null ? assets.open(name) : new FileInputStream(stored(item));
    }

    private File stored(BuildList.Item item) {
        return new File(new File(folder, FILES), item.sha256);
    }

    private boolean has(BuildList.Item item) {
        File file = stored(item);
        return carried.containsKey(item.sha256) || (file.isFile() && file.length() == item.size);
    }

    private ShellFiles whole(long number) {
        BuildList list = list(number);
        return list == null || !list.files.values().stream().allMatch(this::has) ? null : new ShellFiles(list, this::bytes);
    }

    /** A downloaded build's list, checked again each time the app starts; null when there is none. */
    private BuildList list(long number) {
        if (number == 0 || number == inApp.list.number) return null;
        BuildList known = read.get(number);
        if (known != null) return known;
        try {
            BuildList list = new BuildList(SignedList.open(Files.readAllBytes(new File(folder, String.valueOf(number)).toPath()), keys), site);
            if (list.number != number) return null;
            read.put(number, list);
            return list;
        } catch (IOException e) {
            return null;
        }
    }

    private interface Body {
        void writeTo(OutputStream out) throws IOException;
    }

    /** All of it under its name, or nothing. */
    private static void write(File file, Body body) throws IOException {
        File part = new File(file.getPath() + ".part");
        Files.createDirectories(file.getParentFile().toPath());
        try {
            try (FileOutputStream out = new FileOutputStream(part)) {
                body.writeTo(out);
                // Before the name: a phone that loses its power must not keep an empty file under a good name.
                out.getFD().sync();
            }
            if (!part.renameTo(file)) throw new IOException("cannot keep " + file.getName());
        } finally {
            part.delete();
        }
    }
}
