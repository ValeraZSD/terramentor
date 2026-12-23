package com.terramentor.app;

import java.io.UnsupportedEncodingException;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Names that arrive from outside, made safe to show and to save under. Never used to choose a folder. */
final class FileNames {

    private static final int LONGEST = 120;
    /** A file system counts bytes: 120 letters of some languages are more than it takes. */
    private static final int MOST_BYTES = 240;
    private static final Pattern FULL = Pattern.compile("filename\\*=UTF-8''([^;]+)", Pattern.CASE_INSENSITIVE);
    private static final Pattern PLAIN = Pattern.compile("filename=\"?([^\";]+)", Pattern.CASE_INSENSITIVE);

    /** The last part of the name without anything a file system, a list or a reader could trip over. */
    static String clean(String name, String fallback) {
        String text = name == null ? "" : name;
        text = text.substring(Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\')) + 1);
        StringBuilder kept = new StringBuilder();
        text.codePoints().forEach((c) -> {
            // Control and format characters: among them the ones that turn the reading direction and hide an ending.
            int type = Character.getType(c);
            boolean unseen = type == Character.CONTROL || type == Character.FORMAT || type == Character.SURROGATE || type == Character.PRIVATE_USE
                || type == Character.LINE_SEPARATOR || type == Character.PARAGRAPH_SEPARATOR || type == Character.UNASSIGNED;
            if (unseen) return;
            kept.appendCodePoint(":*?\"<>|".indexOf(c) >= 0 ? '_' : c);
        });
        String result = kept.toString().strip();
        while (result.startsWith(".")) result = result.substring(1).strip();
        if (result.isEmpty()) return fallback;
        if (fits(result)) return result;
        int dot = result.lastIndexOf('.');
        String ending = dot > 0 && result.length() - dot <= 10 ? result.substring(dot) : "";
        int cut = result.length() - ending.length();
        while (!fits(result.substring(0, cut) + ending)) cut = result.offsetByCodePoints(cut, -1);
        return result.substring(0, cut).strip() + ending;
    }

    private static boolean fits(String name) {
        return name.length() <= LONGEST && name.getBytes(StandardCharsets.UTF_8).length <= MOST_BYTES;
    }

    /** The name in a Content-Disposition header, or null. The one marked UTF-8 is the real one, the plain one its Latin rest. */
    static String fromDisposition(String header) {
        if (header == null) return null;
        Matcher full = FULL.matcher(header);
        if (full.find()) {
            try {
                return URLDecoder.decode(full.group(1).strip().replace("+", "%2B"), "UTF-8");
            } catch (UnsupportedEncodingException | IllegalArgumentException e) {
                // Not decodable: the plain name then.
            }
        }
        Matcher plain = PLAIN.matcher(header);
        return plain.find() ? plain.group(1).strip() : null;
    }

    private FileNames() {}
}
