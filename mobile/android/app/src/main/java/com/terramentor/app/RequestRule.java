package com.terramentor.app;

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Set;

/**
 * Who answers a request of the web view, and where a page may go.
 *
 * The page's address is the site's own, so the app may answer only what it carries itself: the
 * files of the build it holds, and the client's screens as main pages. Everything else belongs to
 * the network. A screen answered for a call of the API would read as success.
 */
final class RequestRule {

    enum Answer {
        /** The web view sends it itself. */
        NETWORK,
        /** A file of the build, under the request's own path. */
        FILE,
        /** The client's page. */
        SCREEN,
        /** A path of the app's own code. */
        NATIVE,
        /** Not found, said by the app. */
        MISSING
    }

    enum Way {
        /** The web view may load it. */
        STAY,
        /** The phone's browser. */
        BROWSER,
        /** The phone's mail or telephone app. */
        APP,
        REFUSE
    }

    static final String NATIVE_ROOT = "/__app";
    private static final Set<String> NEVER_SCREENS = Set.of("api", "site", "assets", "__app");

    private final String site;
    private final List<String[]> screens = new ArrayList<>();
    private final Set<String> files;

    /**
     * @param site    the site's host, with a port when it is not 443
     * @param screens path patterns, one segment for each {@code :name}
     * @param files   the paths of the build's files
     */
    RequestRule(String site, Collection<String> screens, Set<String> files) {
        this.site = site;
        this.files = files;
        for (String pattern : screens) {
            String[] segments = segments(pattern);
            String first = segments.length == 0 ? "" : segments[0];
            if (!pattern.startsWith("/") || pattern.contains("*") || first.startsWith(":") || NEVER_SCREENS.contains(first)) {
                throw new IllegalArgumentException("not a screen of the client: " + pattern);
            }
            this.screens.add(segments);
        }
    }

    Answer answer(String method, String url, boolean mainFrame) {
        WebAddress address = WebAddress.parse(url);
        if (address.broken()) return Answer.MISSING;
        // The web view does not ask where a form may go, and its answer would take the client's place.
        if (mainFrame && !isRead(method)) return Answer.MISSING;
        if (!"https".equals(address.scheme) || !site.equals(address.authority)) return Answer.NETWORK;
        if (address.userInfo) return Answer.MISSING;

        String path = address.path;
        String loose = WebAddress.loosePath(path);
        if (under(loose, NATIVE_ROOT)) return path.startsWith(NATIVE_ROOT + "/") ? Answer.NATIVE : Answer.MISSING;
        if (loose.equals("/sw.js")) return Answer.MISSING;
        if (!isRead(method)) return Answer.NETWORK;
        if (files.contains(path)) return Answer.FILE;
        if (under(loose, "/assets")) return Answer.MISSING;
        return mainFrame && isScreen(path) ? Answer.SCREEN : Answer.NETWORK;
    }

    private static boolean isRead(String method) {
        return "GET".equals(method) || "HEAD".equals(method);
    }

    /** Where a page that wants to leave for {@code url} goes. */
    Way mainFrameWay(String url) {
        WebAddress address = WebAddress.parse(url);
        if (address.broken() || address.userInfo) return Way.REFUSE;
        if ("mailto".equals(address.scheme) || "tel".equals(address.scheme)) return Way.APP;
        if (!address.web()) return Way.REFUSE;
        if (!"https".equals(address.scheme) || !site.equals(address.authority)) return Way.BROWSER;
        if (isScreen(address.path)) return Way.STAY;
        return under(WebAddress.loosePath(address.path), NATIVE_ROOT) ? Way.REFUSE : Way.BROWSER;
    }

    /** A frame inside the page: the site's own addresses and documents made on the spot, nothing that opens another app. */
    Way subFrameWay(String url) {
        WebAddress address = WebAddress.parse(url);
        if (address.broken() || address.userInfo) return Way.REFUSE;
        if ("about".equals(address.scheme) || "blob".equals(address.scheme)) return Way.STAY;
        return "https".equals(address.scheme) && site.equals(address.authority) ? Way.STAY : Way.REFUSE;
    }

    /**
     * A path the page may ask native code to fetch with the session: the API and the site's own pages,
     * nothing else. The sign-in page is none of them: the site sends there whoever has no session.
     */
    static boolean isServerPath(String path) {
        if (path == null || !(path.startsWith("/api/") || path.startsWith("/site/")) || path.indexOf('#') >= 0) return false;
        WebAddress address = WebAddress.parse("https://host" + path);
        if (address.broken()) return false;
        String loose = WebAddress.loosePath(address.path);
        return loose.startsWith("/api/") || (loose.startsWith("/site/") && !under(loose, "/site/sign-in"));
    }

    /** Of those, the ones a file may be saved from. */
    static boolean isDownloadPath(String path) {
        if (!isServerPath(path)) return false;
        String loose = WebAddress.loosePath(WebAddress.parse("https://host" + path).path);
        return loose.startsWith("/api/") || loose.startsWith("/site/export/");
    }

    private boolean isScreen(String path) {
        String[] segments = segments(path.length() > 1 && path.endsWith("/") ? path.substring(0, path.length() - 1) : path);
        for (String[] pattern : screens) {
            if (matches(pattern, segments)) return true;
        }
        return false;
    }

    private static boolean matches(String[] pattern, String[] segments) {
        if (pattern.length != segments.length) return false;
        for (int i = 0; i < pattern.length; i++) {
            if (pattern[i].startsWith(":") ? !isValue(segments[i]) : !pattern[i].equals(segments[i])) return false;
        }
        return true;
    }

    /** One segment that stays one segment however often it is decoded. */
    private static boolean isValue(String segment) {
        String text = WebAddress.decodeAll(segment);
        if (text.isEmpty() || text.equals(".") || text.equals("..")) return false;
        return text.chars().noneMatch((c) -> c == '/' || c == '\\' || c < ' ' || c == 0x7f);
    }

    private static String[] segments(String path) {
        return path.equals("/") ? new String[0] : path.substring(1).split("/", -1);
    }

    private static boolean under(String path, String root) {
        return path.equals(root) || path.startsWith(root + "/");
    }
}
