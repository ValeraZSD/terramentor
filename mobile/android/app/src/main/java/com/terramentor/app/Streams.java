package com.terramentor.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/** Reading to the end, up to a limit. */
final class Streams {

    static final class TooLong extends IOException {}

    static byte[] all(InputStream in, int largest) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        copy(in, out, largest);
        return out.toByteArray();
    }

    static long copy(InputStream in, OutputStream out, long largest) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        long size = 0;
        for (int read; (read = in.read(buffer)) >= 0; ) {
            size += read;
            if (size > largest) throw new TooLong();
            out.write(buffer, 0, read);
        }
        return size;
    }

    private Streams() {}
}
