package com.terramentor.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.net.HttpURLConnection;
import org.junit.Test;

public class SiteClientTest {

    /** Without a word about it the phone would unpack an answer by itself. */
    @Test
    public void asksForAFilePackedOnlyWhereItMayBe() throws Exception {
        assertEquals("gzip", SiteClient.fileRequest("/site/app/files/x", true).getRequestProperty("Accept-Encoding"));
        assertEquals("identity", SiteClient.fileRequest("/site/app/build.json", false).getRequestProperty("Accept-Encoding"));
        for (String encoding : new String[] { "gzip", "GZIP" }) assertTrue(SiteClient.isGzip(encoding));
        for (String encoding : new String[] { null, "identity", "br" }) assertFalse(SiteClient.isGzip(encoding));
    }

    /** Asked for a page, the site leads a request without a session to its sign-in page, which then reads as success. */
    @Test
    public void asksForJsonAndNotForAPage() throws Exception {
        for (String path : new String[] { "/api/documents/1/original", "/site/export/download" }) {
            HttpURLConnection request = SiteClient.open("GET", path, null, 1000);
            assertTrue(String.valueOf(request.getRequestProperty("Accept")).startsWith("application/json"));
            assertFalse(request.getRequestProperty("Accept").contains("html"));
            assertFalse(request.getInstanceFollowRedirects());
            assertEquals(SiteClient.ORIGIN + path, request.getURL().toString());
        }
    }
}
