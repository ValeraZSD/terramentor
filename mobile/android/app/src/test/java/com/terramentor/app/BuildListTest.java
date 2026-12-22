package com.terramentor.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.PublicKey;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import org.junit.Test;

public class BuildListTest {

    private final KeyPair key = MadeUpBuild.key();
    private final List<PublicKey> keys = List.of(key.getPublic());
    private final MadeUpBuild build = new MadeUpBuild(7, "/assets/a-1.js", "one");

    private void refused(String list) {
        assertThrows(list, BuildList.Refused.class, () -> new BuildList(MadeUpBuild.bytes(list), MadeUpBuild.SITE));
    }

    private void refusedWith(String from, String to) {
        String list = build.text();
        assertTrue(from, list.contains(from));
        refused(list.replace(from, to));
    }

    // The signature

    @Test
    public void readsWhatOneOfItsKeysSigned() throws Exception {
        KeyPair next = MadeUpBuild.key();
        byte[] list = MadeUpBuild.bytes(build.text());
        assertArrayEquals(list, SignedList.open(build.signed(key), keys));
        assertArrayEquals(list, SignedList.open(build.signed(next), List.of(key.getPublic(), next.getPublic())));
        assertThrows(BuildList.Refused.class, () -> SignedList.open(build.signed(next), keys));
        assertThrows(BuildList.Refused.class, () -> SignedList.open(build.signed(key), List.of()));
    }

    @Test
    public void noByteOfItMayChange() {
        byte[] whole = build.signed(key);
        int start = new String(whole, StandardCharsets.ISO_8859_1).indexOf('\n') + 1;
        for (int i = 0; i < whole.length; i += i < start + 40 ? 1 : 13) {
            byte[] changed = whole.clone();
            changed[i] ^= 1;
            // The last letter of the signature has bits that stand for nothing.
            if (i < start && isSame(changed, whole, start - 1)) continue;
            assertThrows("byte " + i, BuildList.Refused.class, () -> SignedList.open(changed, keys));
        }
        for (int length : new int[] { 0, 1, 50, 97, whole.length - 1 }) {
            assertThrows("cut at " + length, BuildList.Refused.class, () -> SignedList.open(Arrays.copyOf(whole, length), keys));
        }
        assertThrows("longer", BuildList.Refused.class, () -> SignedList.open(Arrays.copyOf(whole, whole.length + 1), keys));
        assertThrows("no signature", BuildList.Refused.class, () -> SignedList.open(MadeUpBuild.bytes("\n" + build.text()), keys));
        assertThrows("only the list", BuildList.Refused.class, () -> SignedList.open(MadeUpBuild.bytes(build.text()), keys));
    }

    private static boolean isSame(byte[] one, byte[] other, int length) {
        try {
            return Arrays.equals(Base64.getDecoder().decode(Arrays.copyOf(one, length)), Base64.getDecoder().decode(Arrays.copyOf(other, length)));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    @Test
    public void readsTheKeysOfTheBuildFile() {
        String text = Base64.getEncoder().encodeToString(key.getPublic().getEncoded());
        assertEquals(keys, SignedList.keys(text));
        assertEquals(2, SignedList.keys(text + " " + text).size());
        assertEquals(List.of(), SignedList.keys(""));
    }

    /** src/test/resources/published was written by mobile/tools/publish.mjs. */
    @Test
    public void readsWhatThePublishToolWrites() throws Exception {
        String pem = new String(resource("key.pem"), StandardCharsets.UTF_8);
        List<PublicKey> own = SignedList.keys(pem.replaceAll("-----[A-Z ]+-----|\\s", ""));
        BuildList list = new BuildList(SignedList.open(resource("build.json"), own), MadeUpBuild.SITE);
        assertEquals("0123456789abcdef", list.buildId);
        assertEquals(1_796_119_200L, list.number);
        assertTrue(list.files.containsKey("/assets/index-AbC1.js"));
        assertTrue(list.files.get("/assets/index-AbC1.js").wire < list.files.get("/assets/index-AbC1.js").size);
        assertTrue(list.headersOf("/index.html").get("Content-Security-Policy").contains("script-src 'self'"));
        assertEquals(RequestRule.Answer.SCREEN, list.rule.answer("GET", "https://" + MadeUpBuild.SITE + "/project/3", true));
    }

    private byte[] resource(String name) throws Exception {
        try (InputStream in = getClass().getResourceAsStream("/published/" + name)) {
            return in.readAllBytes();
        }
    }

    // The list

    @Test
    public void readsAList() throws Exception {
        BuildList list = build.list();
        assertEquals(7, list.number);
        assertEquals(100, list.oldestShell);
        assertEquals("id-7", list.buildId);
        assertEquals(3, list.files.size());
        assertEquals(MadeUpBuild.sha("one"), list.files.get("/assets/a-1.js").sha256);
        assertEquals(3, list.files.get("/assets/a-1.js").size);
        // The list inside the app has no size for the way over the network.
        String shipped = build.text().replaceAll(",\"wire\":\\d+", "");
        assertEquals(3, new BuildList(MadeUpBuild.bytes(shipped), MadeUpBuild.SITE).files.get("/assets/a-1.js").wire);
    }

    @Test
    public void everyPathIsPlainAndUnderTheClient() {
        for (String path : new String[] {
            "/../a-1.js", "/assets/../../a-1.js", "/assets/..", "assets/a-1.js", "//a-1.js", "/assets//a-1.js", "/.env.js", "/assets/.a.js", "/assets\\\\a.js",
            "/assets/a%2e.js", "/assets/a b.js", "/assets/a-1.js/", "C:/a.js", "/assets/a-1.js?x", "/assets/" + (char) 0xe9 + ".js", "",
        }) refusedWith("/assets/a-1.js", path);
    }

    @Test
    public void aFileIsWhatItsNameSaysAndNoMore() {
        refusedWith("text/javascript; charset=utf-8", "text/html; charset=utf-8");
        refusedWith("/assets/a-1.js", "/assets/a-1.xhtml");
        refusedWith("/assets/a-1.js", "/assets/a-1");
        String sha = MadeUpBuild.sha("one");
        for (String other : new String[] { "", "../" + sha.substring(3), sha.substring(1), sha + "0", sha.toUpperCase(), sha.replaceAll("^.", "/") }) refusedWith(sha, other);
        refusedWith("\"size\":3,", "\"size\":-1,");
        refusedWith("\"size\":3,", "\"size\":\"many\",");
        refusedWith("\"size\":3,", "");
        refusedWith("\"wire\":3", "\"wire\":-1");
        refusedWith("\"wire\":3", "\"wire\":4");
    }

    @Test
    public void noDocumentWithoutItsPolicy() {
        refusedWith(",\"/sandbox.html\":{\"Content-Security-Policy\":\"script-src 'self'\"}", "");
        refusedWith("\"page\":{\"Content-Security-Policy\":\"script-src 'self'\"}", "\"page\":{\"Referrer-Policy\":\"no-referrer\"}");
        refusedWith("\"page\":{\"Content-Security-Policy\":\"script-src 'self'\"}", "\"page\":{\"Content-Security-Policy\":\"\"}");
        refusedWith("\"file\":{\"Content-Security-Policy\":\"script-src 'self'\"}", "\"file\":{}");
        refusedWith("/assets/a-1.js\"", "/assets/a-1.html\"");
        refusedWith("/index.html", "/other.html");
    }

    @Test
    public void noClientWithoutItsPage() {
        build.files.remove("/index.html");
        refused(build.text());
    }

    @Test
    public void onlyHeadersItKnows() {
        refusedWith("\"page\":{", "\"page\":{\"Set-Cookie\":\"a=b\",");
        refusedWith("\"page\":{", "\"page\":{\"Access-Control-Allow-Origin\":\"*\",");
        refusedWith("\"page\":{\"Content-Security-Policy\":\"script-src 'self'", "\"page\":{\"Content-Security-Policy\":\"script-src 'self'\\r\\nSet-Cookie: a=b");
        refusedWith("\"/sandbox.html\":{\"Content", "\"/gone.html\":{\"Content-Security-Policy\":\"x\"},\"/sandbox.html\":{\"Content");
    }

    @Test
    public void onlyScreensThatCannotHideTheSite() {
        for (String screen : new String[] { "/api/x", "/site", "/:any", "/*", "x" }) refusedWith("\"/project/:projectId\"", "\"" + screen + "\"");
    }

    @Test
    public void noMoreThanAClientIs() {
        MadeUpBuild many = new MadeUpBuild(7);
        for (int i = 0; i <= BuildList.MOST_FILES; i++) many.files.put("/assets/a-" + i + ".js", "x");
        refused(many.text());
        refusedWith("\"size\":3,", "\"size\":" + (BuildList.MOST_BYTES + 1) + ",");
        MadeUpBuild two = new MadeUpBuild(7, "/assets/a.js", "one", "/assets/b.js", "two");
        refused(two.text().replace("\"size\":3,", "\"size\":" + (BuildList.MOST_BYTES - 1) + ","));
        // Two that would overflow the sum.
        refused(two.text().replace("\"size\":3,", "\"size\":" + Long.MAX_VALUE + ","));
    }

    @Test
    public void nothingElse() {
        refusedWith("\"v\":1", "\"v\":2");
        refusedWith("\"number\":7", "\"number\":0");
        refusedWith("\"number\":7,", "");
        refusedWith("\"oldestShell\":100,", "");
        refused("");
        refused("[]");
        refused("{}");
        refused(build.text() + "x");
    }
}
