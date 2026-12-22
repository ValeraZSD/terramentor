package com.terramentor.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.KeyPair;
import java.security.PublicKey;
import java.util.List;
import java.util.stream.Stream;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.rules.Timeout;

/** Which build opens, and how the next one comes: a phone with build 10 inside its app, and a site. */
public class BuildsTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    /** A bad build that is not dropped would be chosen again without end. */
    @Rule
    public final Timeout bound = Timeout.seconds(30);

    private static final long PLENTY = Long.MAX_VALUE;
    private final KeyPair key = MadeUpBuild.key();
    private final MemoryPreferences kept = new MemoryPreferences();
    private final MadeUpBuild.Site site = new MadeUpBuild.Site();
    private MadeUpBuild inApp = new MadeUpBuild(10, "/assets/same.js", "same", "/assets/ten.js", "ten");
    private int appVersion = 100;
    private long time;
    private Builds builds;

    @Before
    public void firstStart() throws IOException {
        coldStart();
    }

    /** The phone starts the app anew: only what is stored is left. */
    private void coldStart() throws IOException {
        coldStart(List.of(key.getPublic()));
    }

    private void coldStart(List<PublicKey> keys) throws IOException {
        builds = new Builds(new File(folder.getRoot(), "builds"), kept, inApp.asAssets(), MadeUpBuild.SITE, appVersion, keys);
    }

    private static MadeUpBuild build(long number) {
        return new MadeUpBuild(number, "/assets/same.js", "same", "/assets/n" + number + ".js", "number " + number);
    }

    private boolean download() throws IOException {
        return BuildDownload.run(builds, site, false, PLENTY, () -> time);
    }

    private void published(long number) {
        site.answers.clear();
        site.with(build(number), key);
    }

    private long page() {
        return builds.forPage().list.number;
    }

    private void goodPage(long number) {
        assertEquals(number, page());
        builds.started();
    }

    private static String text(ShellFiles build, String path) throws IOException {
        try (InputStream in = build.open(path)) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private List<String> stored() throws IOException {
        File files = new File(folder.getRoot(), "builds/files");
        if (!files.isDirectory()) return List.of();
        try (Stream<java.nio.file.Path> all = Files.list(files.toPath())) {
            return all.map((path) -> path.getFileName().toString()).sorted().toList();
        }
    }

    private static List<String> hashes(String... texts) {
        return Stream.of(texts).map(MadeUpBuild::sha).sorted().toList();
    }

    // The way a build comes

    @Test
    public void theNextPageOpensTheNewBuildAndTheOpenOneKeepsItsOwn() throws Exception {
        goodPage(10);
        ShellFiles open = builds.open();
        published(11);
        assertFalse(builds.newer());
        assertTrue(download());

        assertTrue(builds.newer());
        assertEquals(open, builds.open());
        assertEquals("ten", text(builds.open(), "/assets/ten.js"));
        assertEquals("same", text(builds.open(), "/assets/same.js"));

        assertEquals(11, page());
        assertFalse(builds.newer());
        assertEquals("number 11", text(builds.open(), "/assets/n11.js"));
        assertEquals("same", text(builds.open(), "/assets/same.js"));
        assertEquals("<p>page 11", text(builds.open(), "/index.html"));
    }

    @Test
    public void onlyWhatThePhoneDoesNotHoldIsFetched() throws Exception {
        published(11);
        download();
        // The page and its one new file; the frame and the shared file lie in the app.
        assertEquals(2, site.filesAsked());
        assertEquals(hashes("<p>page 11", "number 11"), stored());
        download();
        coldStart();
        download();
        assertEquals(2, site.filesAsked());
    }

    @Test
    public void aDownloadCutAnywhereGoesOnLaterAndNothingHalfOpens() throws Exception {
        goodPage(10);
        published(11);
        site.with(new MadeUpBuild(11, "/assets/a.js", "aaaaaaaa", "/assets/b.js", "bbbbbbbb", "/assets/c.js", "cccccccc"), key);
        int all = 4 * 8 + 2;
        for (int cut = 0; cut < all; cut++) {
            int[] left = { cut };
            assertThrows("cut after " + cut, IOException.class, () -> BuildDownload.run(builds, (path) -> path.endsWith(".json") ? site.open(path) : new FilterInputStream(site.open(path)) {
                @Override
                public int read(byte[] to, int from, int length) throws IOException {
                    if (left[0] == 0) throw new IOException("the network is gone");
                    int read = in.read(to, from, Math.min(length, left[0]));
                    if (read > 0) left[0] -= read;
                    return read;
                }
            }, false, PLENTY, () -> time));
            coldStart();
            goodPage(10);
            for (String name : stored()) assertTrue(name, List.of(hashes("aaaaaaaa", "bbbbbbbb", "cccccccc", "<p>page 11").toArray()).contains(name));
            // Start again from nothing, or every later cut would find the first files in place.
            for (File file : new File(folder.getRoot(), "builds/files").listFiles()) assertTrue(file.delete());
        }
        assertTrue(download());
        goodPage(11);
    }

    @Test
    public void whatCameBeforeTheCutIsNotFetchedAgain() throws Exception {
        published(11);
        String lost = "/site/app/files/" + MadeUpBuild.sha("number 11");
        byte[] bytes = site.answers.remove(lost);
        assertThrows(IOException.class, this::download);
        assertEquals(10, page());
        site.answers.put(lost, bytes);
        coldStart();
        assertTrue(download());
        assertEquals(11, page());
        site.asked.forEach((path, times) -> assertTrue(path, path.endsWith(".json") || path.equals(lost) || times == 1));
    }

    @Test
    public void aFileThatIsNotTheSignedOneIsNeverKept() throws Exception {
        published(11);
        String path = "/site/app/files/" + MadeUpBuild.sha("number 11");
        for (String other : new String[] { "Number 11", "number 1", "number 11 and more", "" }) {
            site.answers.put(path, MadeUpBuild.bytes(other));
            assertThrows(other, IOException.class, this::download);
            assertFalse(stored().contains(MadeUpBuild.sha("number 11")));
            assertEquals(10, page());
        }
    }

    @Test
    public void anAnswerThatNeverEndsIsCutOff() {
        published(11);
        InputStream endless = new InputStream() {
            @Override
            public int read() {
                return 'x';
            }

            @Override
            public int read(byte[] to, int from, int length) {
                time += 10;
                return length;
            }
        };
        // Too long, whichever of the two it is.
        assertThrows(IOException.class, () -> BuildDownload.run(builds, (path) -> endless, false, PLENTY, () -> time));
        assertTrue("the list is cut by its size", time < BuildDownload.LONGEST_MS);
        time = 0;
        assertThrows(IOException.class, () -> BuildDownload.run(builds, (path) -> path.endsWith(".json") ? site.open(path) : endless, false, PLENTY, () -> time));
        assertTrue("a file is cut by its size", time < 100);

        // A byte now and then keeps every single wait short.
        long[] clock = { 0 };
        InputStream slow = new InputStream() {
            @Override
            public int read() {
                clock[0] += 5000;
                return ' ';
            }

            @Override
            public int read(byte[] to, int from, int length) {
                to[from] = (byte) read();
                return 1;
            }
        };
        assertThrows(IOException.class, () -> BuildDownload.run(builds, (path) -> slow, false, PLENTY, () -> clock[0]));
        assertTrue(clock[0] <= BuildDownload.LONGEST_MS + 5000);
    }

    @Test
    public void aFullPhoneAndAMeteredNetworkWait() throws Exception {
        published(11);
        long need = MadeUpBuild.bytes("<p>page 11number 11").length;
        assertThrows(IOException.class, () -> BuildDownload.run(builds, site, false, need + BuildDownload.SPARE - 1, () -> time));
        assertEquals(0, site.filesAsked());
        assertTrue(BuildDownload.run(builds, site, true, need + BuildDownload.SPARE, () -> time));

        MadeUpBuild large = new MadeUpBuild(12, "/assets/large.js", "x".repeat((int) BuildDownload.METERED + 1));
        site.with(large, key);
        int asked = site.filesAsked();
        assertFalse(BuildDownload.run(builds, site, true, PLENTY, () -> time));
        assertEquals(asked, site.filesAsked());
        assertEquals(11, page());
        assertTrue(download());
        assertEquals(12, page());
    }

    @Test
    public void aDiskThatFailsLeavesTheLastBuild() throws Exception {
        published(11);
        // A file where the folder belongs: nothing can be written there.
        assertTrue(new File(folder.getRoot(), "builds").delete() || !new File(folder.getRoot(), "builds").exists());
        assertTrue(new File(folder.getRoot(), "builds").createNewFile());
        assertThrows(IOException.class, this::download);
        coldStart();
        assertEquals(10, page());
        assertTrue(new File(folder.getRoot(), "builds").delete());
        assertTrue(download());
        assertEquals(11, page());
    }

    // What is refused

    @Test
    public void aListOfAnotherKeyChangesNothing() throws Exception {
        site.with(build(11), MadeUpBuild.key());
        assertThrows(BuildList.Refused.class, this::download);
        coldStart();
        assertEquals(10, page());
        assertEquals(0, site.filesAsked());
        // And a real one still gets in.
        published(11);
        assertTrue(download());
    }

    @Test
    public void anOlderListPlayedBackChangesNothing() throws Exception {
        published(12);
        download();
        goodPage(12);
        for (long older : new long[] { 1, 10, 11, 12 }) {
            published(older);
            assertTrue(download());
            coldStart();
            assertEquals(12, page());
        }
    }

    @Test
    public void aStoredListThatChangedIsNotOpened() throws Exception {
        published(11);
        download();
        File list = new File(folder.getRoot(), "builds/11");
        byte[] bytes = Files.readAllBytes(list.toPath());
        bytes[bytes.length - 5] ^= 1;
        Files.write(list.toPath(), bytes);
        coldStart();
        assertEquals(10, page());
    }

    @Test
    public void aStoredFileThatIsGoneIsFetchedAgain() throws Exception {
        published(11);
        download();
        assertTrue(new File(folder.getRoot(), "builds/files/" + MadeUpBuild.sha("number 11")).delete());
        coldStart();
        assertEquals(10, page());
        assertTrue(download());
        assertEquals(11, page());
    }

    @Test
    public void withoutAKeyNothingIsTaken() throws Exception {
        published(11);
        download();
        coldStart(List.of());
        assertFalse(builds.canGrow());
        assertEquals(10, page());
    }

    @Test
    public void aBuildForANewerAppWaitsForThatApp() throws Exception {
        MadeUpBuild next = build(11);
        next.oldestShell = 101;
        site.with(next, key);
        assertFalse(builds.appTooOld());
        assertTrue(download());
        assertTrue(builds.appTooOld());
        coldStart();
        assertTrue(builds.appTooOld());
        assertEquals(10, page());

        appVersion = 101;
        coldStart();
        assertFalse(builds.appTooOld());
        assertTrue(download());
        assertEquals(11, page());

        // Played back to a newer app, an old one says nothing.
        appVersion = 100;
        next.number = 9;
        coldStart();
        site.with(next, key);
        download();
        assertFalse(builds.appTooOld());
    }

    // Good or bad

    @Test
    public void aBuildThatSaidItStartedIsNoLongerOnTrial() throws Exception {
        published(11);
        download();
        assertEquals(11, page());
        assertTrue(builds.firstRun());
        assertTrue(builds.onTrial());
        builds.started();
        assertFalse(builds.onTrial());
        assertFalse(builds.drop());
        // The page that was the first keeps that name until the next one.
        assertTrue(builds.firstRun());
        for (int i = 0; i < 9; i++) assertEquals(11, page());
        assertFalse(builds.firstRun());
        coldStart();
        for (int i = 0; i < 9; i++) assertEquals(11, page());
        assertFalse(builds.pageDied());
    }

    @Test
    public void aBuildThatDoesNotStartIsDroppedForGood() throws Exception {
        goodPage(10);
        published(11);
        download();
        assertEquals(11, page());
        assertTrue(builds.drop());
        // The page on the screen may still say it: too late.
        builds.started();
        assertFalse(builds.newer());
        goodPage(10);
        assertFalse(builds.firstRun());
        for (int i = 0; i < 3; i++) {
            assertTrue(download());
            assertFalse(builds.newer());
            coldStart();
            assertEquals(10, page());
        }
        published(12);
        assertTrue(download());
        goodPage(12);
    }

    @Test
    public void theLastGoodBuildIsTheOneToGoBackTo() throws Exception {
        published(11);
        download();
        goodPage(11);
        published(12);
        download();
        coldStart();
        assertEquals(12, page());
        assertEquals(12, builds.open().list.number);
        // The clean-up before the next download must not take it.
        download();
        assertTrue(builds.drop());
        assertEquals(11, page());
        assertEquals("number 11", text(builds.open(), "/assets/n11.js"));
    }

    @Test
    public void openedAgainAndAgainWithoutAWordIsBadToo() throws Exception {
        published(11);
        download();
        for (int i = 0; i < Builds.OPENINGS; i++) {
            coldStart();
            assertEquals(11, page());
        }
        coldStart();
        assertEquals(10, page());
        download();
        assertEquals(10, page());
    }

    @Test
    public void aPageThatDiesTwiceIsBad() throws Exception {
        published(11);
        download();
        assertEquals(11, page());
        assertFalse(builds.pageDied());
        assertEquals(11, page());
        assertTrue(builds.pageDied());
        assertEquals(10, page());
        assertFalse(builds.pageDied());
        assertFalse(builds.pageDied());
    }

    @Test
    public void theBuildInsideTheAppHasNothingBelowIt() throws Exception {
        assertEquals(10, page());
        assertTrue(builds.firstRun());
        assertFalse(builds.onTrial());
        assertFalse(builds.drop());
        for (int i = 0; i < 9; i++) {
            coldStart();
            assertEquals(10, page());
            assertFalse(builds.pageDied());
        }
    }

    @Test
    public void twoBuildsBehindEachOther() throws Exception {
        published(11);
        download();
        assertEquals(11, page());
        // 12 comes while the page of 11 is still loading; then 11 says that it started.
        published(12);
        download();
        assertEquals("number 11", text(builds.open(), "/assets/n11.js"));
        builds.started();
        assertTrue(builds.newer());
        coldStart();
        download();
        assertEquals(12, page());
        assertTrue(builds.drop());
        assertEquals(11, page());
    }

    @Test
    public void aReadyBuildOpensThoughAnotherIsOnItsWay() throws Exception {
        published(11);
        download();
        published(12);
        site.answers.remove("/site/app/files/" + MadeUpBuild.sha("number 12"));
        assertThrows(IOException.class, this::download);
        assertTrue(builds.newer());
        coldStart();
        goodPage(11);
        published(12);
        download();
        goodPage(12);
    }

    @Test
    public void thePageIsToldOnceItCanOpenANewerBuild() throws Exception {
        int[] told = { 0 };
        builds.onNewer(() -> told[0]++);
        download11AndCount(told, 1);
        // Nothing new: nothing to tell once the page has it.
        goodPage(11);
        download();
        assertEquals(1, told[0]);
    }

    private void download11AndCount(int[] told, int times) throws IOException {
        published(11);
        byte[] page = site.answers.remove("/site/app/files/" + MadeUpBuild.sha("<p>page 11"));
        assertThrows(IOException.class, this::download);
        assertEquals(0, told[0]);
        site.answers.put("/site/app/files/" + MadeUpBuild.sha("<p>page 11"), page);
        download();
        assertEquals(times, told[0]);
    }

    // An app update in between

    @Test
    public void theNewerOfTheAppsBuildAndTheDownloadedOneWins() throws Exception {
        published(11);
        download();
        goodPage(11);
        inApp = build(12);
        coldStart();
        goodPage(12);
        // 11 is behind for good, also when it is played back.
        assertTrue(download());
        coldStart();
        assertEquals(12, page());
        assertEquals(List.of(), stored());

        published(13);
        download();
        goodPage(13);
        // The next app is older than what the phone already has.
        inApp = new MadeUpBuild(12, "/assets/same.js", "same", "/assets/x.js", "x");
        coldStart();
        assertEquals(13, page());
    }

    @Test
    public void anUpdatedAppWhoseBuildDoesNotStartGoesBackToTheLastGoodOne() throws Exception {
        published(11);
        download();
        goodPage(11);
        inApp = build(12);
        coldStart();
        assertEquals(12, page());
        download();
        assertTrue(builds.onTrial());
        assertTrue(builds.drop());
        assertEquals(11, page());
        coldStart();
        assertEquals(11, page());
        published(13);
        download();
        goodPage(13);
    }

    @Test
    public void filesTheOldAppCarriedAreFetchedWhenTheNewOneDoesNot() throws Exception {
        published(11);
        download();
        goodPage(11);
        // An older build with other files inside a newer app: "same.js" is gone with the old one.
        inApp = new MadeUpBuild(9, "/assets/nine.js", "nine");
        coldStart();
        assertEquals(9, page());
        assertTrue(download());
        assertEquals(11, page());
        assertEquals("same", text(builds.open(), "/assets/same.js"));
    }

    @Test
    public void aDownloadThatWaitedIsForgottenWhenTheAppBringsANewerOne() throws Exception {
        published(11);
        site.answers.remove("/site/app/files/" + MadeUpBuild.sha("number 11"));
        assertThrows(IOException.class, this::download);
        inApp = build(12);
        coldStart();
        site.asked.clear();
        assertTrue(download());
        assertEquals(0, site.filesAsked());
        goodPage(12);
    }

    // What is kept

    @Test
    public void oldBuildsGoAndTheLastGoodOneStays() throws Exception {
        for (long number = 11; number < 15; number++) {
            published(number);
            assertTrue(download());
            coldStart();
            goodPage(number);
        }
        published(15);
        download();
        assertEquals(hashes("<p>page 14", "number 14", "<p>page 15", "number 15"), stored());
        String[] lists = new File(folder.getRoot(), "builds").list((place, name) -> !name.equals("files"));
        assertEquals(List.of("14", "15"), Stream.of(lists).sorted().toList());
    }

    @Test
    public void anAnswerIsOneOfTheBuildsOwnFiles() throws Exception {
        assertNotNull(builds.open().open("/index.html"));
        assertThrows(IOException.class, () -> builds.open().open("/assets/n11.js"));
        assertThrows(IOException.class, () -> builds.open().open("/../app-shell.json"));
        assertNull(builds.open().list.files.get("/assets/n11.js"));
    }

    // When it looks

    @Test
    public void looksEveryFewHoursAndSoonerWhenItCameToNothing() {
        long now = 1_800_000_000_000L;
        long hour = 3_600_000;
        assertTrue(BuildDownload.nextAt(builds, now, false) <= now);
        builds.asked(now, false);
        assertEquals(now + hour, BuildDownload.nextAt(builds, now, false));
        builds.asked(now, true);
        assertEquals(now + 4 * hour, BuildDownload.nextAt(builds, now, false));
        // The page may ask for it sooner, but not all the time.
        assertEquals(now + hour / 6, BuildDownload.nextAt(builds, now, true));
        // A clock set back must not silence it.
        assertTrue(BuildDownload.nextAt(builds, now - 48 * hour, false) <= now - 48 * hour);
    }
}
