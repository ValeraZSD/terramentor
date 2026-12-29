package com.terramentor.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import org.junit.Test;

public class SharedPdfTest {

    /** Hands out one byte at a time, as a slow provider may. */
    private static InputStream slowly(byte[] bytes) {
        return new ByteArrayInputStream(bytes) {
            @Override
            public synchronized int read(byte[] into, int from, int length) {
                return super.read(into, from, Math.min(length, 1));
            }
        };
    }

    private static byte[] bytes(String text) {
        return text.getBytes(StandardCharsets.ISO_8859_1);
    }

    private static String refusal(InputStream in, long largest) {
        return assertThrows(SharedPdf.Refused.class, () -> SharedPdf.copy(in, new ByteArrayOutputStream(), largest)).code;
    }

    @Test
    public void takesAWholePdf() throws Exception {
        byte[] pdf = bytes("%PDF-1.7\n" + "x".repeat(200_000));
        for (InputStream in : new InputStream[] { new ByteArrayInputStream(pdf), slowly(pdf) }) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            assertEquals(pdf.length, SharedPdf.copy(in, out, pdf.length));
            assertArrayEquals(pdf, out.toByteArray());
        }
    }

    @Test
    public void refusesWhatIsNotOneOrIsTooLarge() {
        for (String text : new String[] { "", "%PD", "<html>%PDF-1.7", " %PDF-1.7", "%pdf-1.7" }) {
            assertEquals(text, "not_pdf", refusal(new ByteArrayInputStream(bytes(text)), 100));
            assertEquals(text, "not_pdf", refusal(slowly(bytes(text)), 100));
        }
        assertEquals("too_big", refusal(new ByteArrayInputStream(bytes("%PDF-12345")), 9));
        assertEquals("too_big", refusal(slowly(bytes("%PDF-12345")), 9));
    }

    @Test
    public void readsOnlyAnotherAppsProvider() {
        String own = "com.terramentor.app";
        assertTrue(SharedPdf.mayRead("content", "com.android.providers.downloads.documents", own));
        assertTrue(SharedPdf.mayRead("content", "10@com.example.files", own));
        assertTrue(SharedPdf.mayRead("content", "com.terramentor.apple", own));
        assertFalse(SharedPdf.mayRead("content", "com.terramentor.app.fileprovider", own));
        assertFalse(SharedPdf.mayRead("content", "0@com.Terramentor.app.fileprovider", own));
        assertFalse(SharedPdf.mayRead("content", null, own));
        assertFalse(SharedPdf.mayRead("file", "", own));
        assertFalse(SharedPdf.mayRead(null, "com.example.files", own));
    }

    @Test
    public void aNameIsOnlyAName() {
        assertEquals("evil.pdf", SharedPdf.cleanName("../../files/client/evil.pdf"));
        assertEquals("evil.pdf", SharedPdf.cleanName("..\\..\\evil.pdf"));
        assertEquals("index.html.pdf", SharedPdf.cleanName("a/index.html"));
        assertEquals("Linear algebra (2).PDF", SharedPdf.cleanName("Linear algebra (2).PDF"));
        assertEquals("Матан.pdf", SharedPdf.cleanName("Матан.pdf"));
        assertEquals("fdp.exe.pdf", SharedPdf.cleanName("\u202Efdp.exe\u0000\n"));
        assertEquals("a_b.pdf", SharedPdf.cleanName("a:b.pdf"));
        for (String empty : new String[] { null, "", "..", "/", "\u200B", " . " }) assertEquals("document.pdf", SharedPdf.cleanName(empty));
        String cut = SharedPdf.cleanName("\uD83D\uDE00".repeat(300) + ".pdf");
        assertTrue(cut.length() <= 120 && cut.endsWith("\uD83D\uDE00.pdf"));
        // A file system counts bytes, and takes no more than 255.
        String thai = SharedPdf.cleanName("\u0E01".repeat(120) + ".pdf");
        assertTrue(thai.getBytes(StandardCharsets.UTF_8).length <= 240 && thai.endsWith("\u0E01.pdf"));
    }
}
