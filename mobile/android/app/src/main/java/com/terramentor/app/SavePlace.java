package com.terramentor.app;

import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/** The document a file is saved into: made for it by the phone's dialog, or one the person had and chose to write over. */
interface SavePlace {

    /** False when it holds something, and when that cannot be told. */
    boolean isEmpty();

    /** Lets go of what it held. */
    OutputStream open() throws IOException;

    void remove();

    /** The whole file, or an exception. A failure leaves no empty document under the name, and never removes one that held something. */
    static void fill(SavePlace place, File file) throws IOException {
        boolean made = place.isEmpty();
        boolean whole = false;
        try {
            try (InputStream in = new FileInputStream(file); OutputStream out = place.open()) {
                if (out == null) throw new IOException("no stream");
                Streams.copy(in, out, Long.MAX_VALUE);
            }
            whole = true;
        } catch (RuntimeException e) {
            // The app that keeps the document may refuse or break in any way it likes.
            throw new IOException(e);
        } finally {
            if (!whole && made) place.remove();
        }
    }

    static SavePlace of(ContentResolver documents, Uri document) {
        return new SavePlace() {
            @Override
            public boolean isEmpty() {
                try (Cursor row = documents.query(document, new String[] { OpenableColumns.SIZE }, null, null, null)) {
                    if (row != null && row.moveToFirst() && !row.isNull(0) && row.getLong(0) > 0) return false;
                } catch (RuntimeException e) {
                    // Its first byte tells.
                }
                // A size of nothing can also mean that it is not known.
                try (InputStream in = documents.openInputStream(document)) {
                    return in != null && in.read() < 0;
                } catch (IOException | RuntimeException e) {
                    return false;
                }
            }

            @Override
            public OutputStream open() throws IOException {
                // "w" alone would leave the rest of a longer file behind the new one.
                return documents.openOutputStream(document, "wt");
            }

            @Override
            public void remove() {
                try {
                    DocumentsContract.deleteDocument(documents, document);
                } catch (IOException | RuntimeException e) {
                    // The app that keeps it does not let go of it.
                }
            }
        };
    }
}
