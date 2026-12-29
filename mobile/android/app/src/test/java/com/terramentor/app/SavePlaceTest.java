package com.terramentor.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Arrays;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class SavePlaceTest {

    private static final byte[] BYTES = new byte[300_000];

    /** A document of another app. */
    private static class Document implements SavePlace {

        byte[] held;
        boolean removed;
        boolean opened;

        Document(int size) {
            held = new byte[size];
        }

        @Override
        public boolean isEmpty() {
            return held.length == 0;
        }

        @Override
        public OutputStream open() throws IOException {
            opened = true;
            held = new byte[0];
            return new ByteArrayOutputStream() {
                @Override
                public void close() throws IOException {
                    held = toByteArray();
                }
            };
        }

        @Override
        public void remove() {
            removed = true;
        }
    }

    /** What can go wrong in the app that keeps the document. */
    private enum Fault { NOT_OPENED, NO_STREAM, REFUSED, FULL, LOST_AT_THE_END }

    private static Document broken(int size, Fault fault) {
        return new Document(size) {
            @Override
            public OutputStream open() throws IOException {
                switch (fault) {
                    case NOT_OPENED -> throw new IOException("not opened");
                    case REFUSED -> throw new SecurityException("refused");
                    case NO_STREAM -> {
                        return null;
                    }
                    default -> super.open();
                }
                return new OutputStream() {
                    @Override
                    public void write(int one) {}

                    @Override
                    public void write(byte[] bytes, int from, int length) throws IOException {
                        if (fault == Fault.FULL) throw new IOException("full");
                    }

                    @Override
                    public void close() throws IOException {
                        if (fault == Fault.LOST_AT_THE_END) throw new IOException("lost");
                    }
                };
            }
        };
    }

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();
    private File file;

    @Before
    public void write() throws IOException {
        Arrays.fill(BYTES, (byte) 7);
        file = folder.newFile();
        try (OutputStream out = new FileOutputStream(file)) {
            out.write(BYTES);
        }
    }

    @Test
    public void aSavedFileStays() throws IOException {
        for (int size : new int[] { 0, 500_000 }) {
            Document document = new Document(size);
            SavePlace.fill(document, file);
            assertArrayEquals(BYTES, document.held);
            assertFalse(document.removed);
        }
    }

    @Test
    public void noEmptyDocumentIsLeftUnderTheName() {
        for (Fault fault : Fault.values()) {
            Document document = broken(0, fault);
            assertThrows(fault.name(), IOException.class, () -> SavePlace.fill(document, file));
            assertTrue(fault.name(), document.removed);
        }
    }

    /** The person chose to write over a file of their own. It may be damaged now, but it is not ours to delete. */
    @Test
    public void aDocumentThatHeldSomethingIsNeverRemoved() {
        for (Fault fault : Fault.values()) {
            Document document = broken(5, fault);
            assertThrows(fault.name(), IOException.class, () -> SavePlace.fill(document, file));
            assertFalse(fault.name(), document.removed);
        }
    }

    /** The phone may have cleared the app's cache behind its own dialog. */
    @Test
    public void nothingIsWrittenOverWhenTheFileIsGone() {
        assertTrue(file.delete());
        Document own = new Document(5);
        assertThrows(IOException.class, () -> SavePlace.fill(own, file));
        assertFalse(own.opened);
        assertEquals(5, own.held.length);
        Document made = new Document(0);
        assertThrows(IOException.class, () -> SavePlace.fill(made, file));
        assertTrue(made.removed);
    }
}
