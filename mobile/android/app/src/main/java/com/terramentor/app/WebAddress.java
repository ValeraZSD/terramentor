package com.terramentor.app;

import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Locale;

/**
 * An address taken apart without repairing it. The rules that serve a file read {@link #path},
 * character for character as it arrived; the rules that forbid one read {@link #loosePath}, the
 * furthest anything on the way could take it to mean.
 */
final class WebAddress {

    /** Lower case, without the colon; null when the address is broken. */
    final String scheme;
    /** Host and port as written in lower case, without the scheme's own port. Null outside http(s). */
    final String authority;
    final boolean userInfo;
    /** Without query and fragment, still percent-encoded, at least "/". Null outside http(s). */
    final String path;

    private WebAddress(String scheme, String authority, boolean userInfo, String path) {
        this.scheme = scheme;
        this.authority = authority;
        this.userInfo = userInfo;
        this.path = path;
    }

    private static final WebAddress BROKEN = new WebAddress(null, null, false, null);

    boolean broken() {
        return scheme == null;
    }

    boolean web() {
        return "https".equals(scheme) || "http".equals(scheme);
    }

    static WebAddress parse(String url) {
        if (url == null) return BROKEN;
        int colon = url.indexOf(':');
        if (colon < 1) return BROKEN;
        String scheme = url.substring(0, colon).toLowerCase(Locale.ROOT);
        if (!scheme.matches("[a-z][a-z0-9+.-]*")) return BROKEN;
        if (!scheme.equals("https") && !scheme.equals("http")) return new WebAddress(scheme, null, false, null);

        if (!url.startsWith("//", colon + 1)) return BROKEN;
        int from = colon + 3;
        int query = firstOf(url, from, "?#");
        for (int i = from; i < query; i++) {
            char c = url.charAt(i);
            if (c <= ' ' || c == 0x7f || c == '\\') return BROKEN;
        }
        int slash = Math.min(firstOf(url, from, "/"), query);
        String authority = url.substring(from, slash).toLowerCase(Locale.ROOT);
        int at = authority.lastIndexOf('@');
        String host = authority.substring(at + 1);
        String ownPort = scheme.equals("https") ? ":443" : ":80";
        if (host.endsWith(ownPort)) host = host.substring(0, host.length() - ownPort.length());
        else if (host.endsWith(":")) host = host.substring(0, host.length() - 1);
        if (!host.matches("(\\[[0-9a-f:.]+]|[a-z0-9_.-]+)(:[0-9]{1,5})?")) return BROKEN;
        String path = slash == query ? "/" : url.substring(slash, query);
        return new WebAddress(scheme, host, at >= 0, path);
    }

    private static int firstOf(String text, int from, String any) {
        for (int i = from; i < text.length(); i++) {
            if (any.indexOf(text.charAt(i)) >= 0) return i;
        }
        return text.length();
    }

    /** Decoded until nothing changes, one kind of slash, no empty or dot segments, lower case. */
    static String loosePath(String path) {
        Deque<String> kept = new ArrayDeque<>();
        String[] segments = decodeAll(path).replace('\\', '/').split("/", -1);
        for (String segment : segments) {
            if (segment.isEmpty() || segment.equals(".")) continue;
            if (segment.equals("..")) kept.pollLast();
            else kept.addLast(segment);
        }
        return ("/" + String.join("/", kept)).toLowerCase(Locale.ROOT);
    }

    /** Decoded again and again, for an escape hidden in an escape. */
    static String decodeAll(String text) {
        String decoded = text;
        for (int i = 0; i < 4; i++) {
            String next = decode(decoded);
            if (next.equals(decoded)) break;
            decoded = next;
        }
        return decoded;
    }

    /** Percent-decoding that leaves a broken escape as it is. */
    private static String decode(String text) {
        if (text.indexOf('%') < 0) return text;
        byte[] in = text.getBytes(StandardCharsets.UTF_8);
        byte[] out = new byte[in.length];
        int length = 0;
        for (int i = 0; i < in.length; i++) {
            int high = in[i] == '%' && i + 2 < in.length ? Character.digit(in[i + 1], 16) : -1;
            int low = high >= 0 ? Character.digit(in[i + 2], 16) : -1;
            if (low >= 0) {
                out[length++] = (byte) (high * 16 + low);
                i += 2;
            } else {
                out[length++] = in[i];
            }
        }
        return new String(out, 0, length, StandardCharsets.UTF_8);
    }
}
