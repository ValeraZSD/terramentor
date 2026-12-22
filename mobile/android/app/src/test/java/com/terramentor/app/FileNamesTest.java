package com.terramentor.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class FileNamesTest {

    @Test
    public void theHeadersRealNameWins() {
        assertEquals("Матан+1.pdf", FileNames.fromDisposition("attachment; filename=\"_.pdf\"; filename*=UTF-8''%D0%9C%D0%B0%D1%82%D0%B0%D0%BD+1.pdf"));
        assertEquals("a b.pdf", FileNames.fromDisposition("inline; filename=\"a b.pdf\""));
        assertEquals("_.pdf", FileNames.fromDisposition("attachment; filename=\"_.pdf\"; filename*=UTF-8''%ZZ"));
        assertNull(FileNames.fromDisposition("inline"));
        assertNull(FileNames.fromDisposition(null));
    }
}
