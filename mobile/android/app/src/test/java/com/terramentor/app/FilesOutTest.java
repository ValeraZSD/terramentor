package com.terramentor.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.IOException;
import java.util.List;
import java.util.function.Predicate;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class FilesOutTest {

    private static final Predicate<String> SHOWN = RequestRule::isServerPath;
    private static final Predicate<String> SAVED = RequestRule::isDownloadPath;
    private static final String FROM = "/site/export/download?x=1";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private static void refused(String from, String to, Predicate<String> allowed) {
        assertEquals(to, "denied", assertThrows(to, FilesOut.Refused.class, () -> FilesOut.hop(from, to, allowed)).code);
    }

    @Test
    public void aRedirectStaysAmongTheFiles() throws Exception {
        for (Predicate<String> allowed : List.of(SHOWN, SAVED)) {
            assertEquals("/api/files/2", FilesOut.hop(FROM, "/api/files/2", allowed));
            assertEquals("/api/files/2?y=%2F", FilesOut.hop(FROM, SiteClient.ORIGIN + "/api/files/2?y=%2F", allowed));
            assertEquals("/site/export/other.zip", FilesOut.hop(FROM, "other.zip", allowed));
            assertEquals("/api/files/3", FilesOut.hop("/api/files/2", "3", allowed));
        }
        assertEquals("/site/privacy", FilesOut.hop(FROM, "/site/privacy", SHOWN));
        refused(FROM, "/site/privacy", SAVED);
    }

    /** With its session ended, the site leads to a page that answers with success. */
    @Test
    public void theSignInPageIsNeverTheFile() {
        for (String to : List.of("/site/sign-in", "/site/sign-in?back=%2Fapi%2Ffiles", "/site/sign-in/code", SiteClient.ORIGIN + "/site/sign-in", "../sign-in", "/site/%73ign-in", "/site//sign-in",
                "/site/x/../sign-in", "/SITE/Sign-In")) {
            refused(FROM, to, SHOWN);
            refused(FROM, to, SAVED);
        }
        refused("/api/files/2", "/site/sign-in", SHOWN);
    }

    @Test
    public void aRedirectNeverTakesTheSessionElsewhere() {
        for (String to : List.of("https://evil.example/api/x", "//evil.example/api/x", "http://" + BuildConfig.TM_HOST + "/api/x", SiteClient.ORIGIN + ".evil.example/api/x",
                "https://a@" + BuildConfig.TM_HOST + "/api/x", "file:///data/x", "/", "/projects", "/__app/shared/x", "/api/../__app/x", "/api/%2e%2e/connect", "a b")) {
            refused("/api/files/2", to, SHOWN);
            refused("/api/files/2", to, SAVED);
        }
    }

    private File held(String name) throws IOException {
        File place = new File(folder.getRoot(), name);
        assertTrue(place.mkdir());
        File file = new File(place, "file.pdf");
        assertTrue(file.createNewFile());
        return file;
    }

    @Test
    public void aFileThatWaitsForItsPlaceOutlivesTheScreen() throws IOException {
        File waiting = held("waiting");
        File old = held("old");
        FilesOut.Held again = FilesOut.Held.read(new String[] { waiting.getPath(), "Codes.txt", "text/plain" });
        assertEquals("Codes.txt", again.name);
        assertEquals("text/plain", again.type);
        FilesOut.Held twice = FilesOut.Held.read(again.write());
        FilesOut.wipe(folder.getRoot(), 0, twice);
        assertTrue(waiting.exists());
        assertFalse(old.exists());
        twice.drop();
        assertEquals(List.of(), List.of(folder.getRoot().list()));
        assertNull(FilesOut.Held.read(null));
    }

    @Test
    public void onlyWhatIsOldEnoughGoes() throws IOException {
        File old = held("old");
        File fresh = held("fresh");
        assertTrue(old.getParentFile().setLastModified(1_000_000));
        FilesOut.wipe(folder.getRoot(), 2_000_000, null);
        assertFalse(old.exists());
        assertTrue(fresh.exists());
        FilesOut.wipe(folder.getRoot(), 0, null);
        assertFalse(fresh.exists());
        // The phone has no such folder now.
        FilesOut.wipe(null, 0, null);
        FilesOut.wipe(new File(folder.getRoot(), "none"), 0, null);
    }
}
