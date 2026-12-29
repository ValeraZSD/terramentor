package com.terramentor.app;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Locale;

/** What the app takes from another app: one PDF of a bearable size, from another app's own provider. */
final class SharedPdf {

    static final long LARGEST = 200L * 1024 * 1024;
    private static final byte[] START = { '%', 'P', 'D', 'F', '-' };

    static final class Refused extends Exception {

        /** too_big or not_pdf. */
        final String code;

        Refused(String code) {
            super(code);
            this.code = code;
        }
    }

    /** Only content:// of somebody else: our own provider, or a file path, would hand the app its own private files. */
    static boolean mayRead(String scheme, String authority, String ownPackage) {
        if (!"content".equals(scheme) || authority == null) return false;
        // "10@authority" is the same provider in another profile of the phone.
        String provider = authority.substring(authority.lastIndexOf('@') + 1).toLowerCase(Locale.ROOT);
        String own = ownPackage.toLowerCase(Locale.ROOT);
        return !provider.isEmpty() && !provider.equals(own) && !provider.startsWith(own + ".");
    }

    static String cleanName(String name) {
        String clean = FileNames.clean(name, "document.pdf");
        return clean.toLowerCase(Locale.ROOT).endsWith(".pdf") ? clean : clean + ".pdf";
    }

    /** Copies the file and returns its size. Stops at the first sign that it is not one to take. */
    static long copy(InputStream in, OutputStream out, long largest) throws IOException, Refused {
        byte[] buffer = new byte[64 * 1024];
        int held = 0;
        while (held < START.length) {
            int read = in.read(buffer, held, buffer.length - held);
            if (read < 0) break;
            held += read;
        }
        for (int i = 0; i < START.length; i++) {
            if (i >= held || buffer[i] != START[i]) throw new Refused("not_pdf");
        }
        long size = 0;
        while (held >= 0) {
            size += held;
            if (size > largest) throw new Refused("too_big");
            out.write(buffer, 0, held);
            held = in.read(buffer);
        }
        return size;
    }

    private SharedPdf() {}
}
